package server

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"permtree/internal/acl"
	"permtree/internal/runner"
	"permtree/internal/syno"
)

// OwnerChange describes an ownership change.
type OwnerChange struct {
	Kind string `json:"kind"` // user | group
	Name string `json:"name"`
}

// Patch is a per-folder change used when restoring an imported backup.
type Patch struct {
	Path    string       `json:"path"`
	Mode    string       `json:"mode"` // merge | replace
	Entries []acl.Entry  `json:"entries"`
	Owner   *OwnerChange `json:"owner,omitempty"`
}

// PlanRequest asks the server to compute changes.
type PlanRequest struct {
	Targets    []string     `json:"targets"`
	Recursive  bool         `json:"recursive"`
	MaxDepth   int          `json:"maxDepth"`
	MaxNodes   int          `json:"maxNodes"`
	Mode       string       `json:"mode"` // merge | replace | copy | none
	Entries    []acl.Entry  `json:"entries"`
	Source     string       `json:"source"`
	Owner      *OwnerChange `json:"owner"`
	FixInherit bool         `json:"fixInherit"`
	ClearAll   bool         `json:"clearAll"`
	Patches    []Patch      `json:"patches"`
}

// PlanItem is the computed change for one folder.
type PlanItem struct {
	Path     string           `json:"path"`
	Before   []acl.Entry      `json:"before"`
	After    []acl.Entry      `json:"after"`
	Changes  []acl.Difference `json:"changes"`
	Commands []string         `json:"commands"`
	Note     string           `json:"note,omitempty"`
	Error    string           `json:"error,omitempty"`
}

// Plan is the reviewable result of a plan request.
type Plan struct {
	Items    []PlanItem `json:"items"`
	Commands []string   `json:"commands"`
	Warnings []string   `json:"warnings"`
	Count    int        `json:"count"`
}

type targetSpec struct {
	path       string
	mode       string
	entries    []acl.Entry
	owner      *OwnerChange
	fixInherit bool
	clearAll   bool
}

func normalizeEntries(in []acl.Entry) ([]acl.Entry, error) {
	out := make([]acl.Entry, 0, len(in))
	for _, e := range in {
		e.Kind = strings.ToLower(strings.TrimSpace(e.Kind))
		e.Name = strings.TrimSpace(e.Name)
		if e.Kind != "user" && e.Kind != "group" {
			return nil, fmt.Errorf("不支持的主体类型 %q（只支持 user / group）", e.Kind)
		}
		if e.Name == "" {
			return nil, fmt.Errorf("主体名称不能为空")
		}
		// A colon would break synoacltool's 5-part "user:name:rule:perms:inherit"
		// spec format, and control characters would survive shell quoting only
		// to be rejected later by handleApply's command whitelist — validate at
		// the source so plan and apply can never disagree.
		if strings.ContainsAny(e.Name, ":\x00\n\r\t") {
			return nil, fmt.Errorf("主体名称不能包含冒号或制表/换行等控制字符: %q", e.Name)
		}
		e.Perms = acl.NormalizePerms(e.Perms)
		e.Inherit = acl.NormalizeInherit(e.Inherit)
		e.Level = 0
		out = append(out, e)
	}
	return out, nil
}

// BuildPlan resolves targets, reads current ACLs and produces the commands.
// It validates every request path itself, so callers (HTTP handlers, backup
// import) never have to validate paths before calling.
func BuildPlan(ctx context.Context, be Backend, req PlanRequest) (*Plan, error) {
	plan := &Plan{Items: []PlanItem{}, Commands: []string{}, Warnings: []string{}}
	for _, t := range req.Targets {
		if !validPath(strings.TrimRight(t, "/")) {
			return nil, fmt.Errorf("路径无效: %s", t)
		}
	}
	if req.Source != "" && !validPath(strings.TrimRight(req.Source, "/")) {
		return nil, fmt.Errorf("来源路径无效: %s", req.Source)
	}
	for i := range req.Patches {
		req.Patches[i].Path = strings.TrimRight(strings.TrimSpace(req.Patches[i].Path), "/")
		if req.Patches[i].Path != "" && !validPath(req.Patches[i].Path) {
			return nil, fmt.Errorf("路径无效: %s", req.Patches[i].Path)
		}
	}
	if req.Owner != nil && req.Owner.Name != "" {
		if strings.ContainsAny(req.Owner.Name, ":\x00\n\r\t") {
			return nil, fmt.Errorf("所有者名称不能包含冒号或制表/换行等控制字符: %q", req.Owner.Name)
		}
	}
	if req.MaxNodes <= 0 {
		req.MaxNodes = 400
	}
	if req.MaxDepth <= 0 {
		req.MaxDepth = 64
	}

	globalEntries, err := normalizeEntries(req.Entries)
	if err != nil {
		return nil, err
	}

	mode := req.Mode
	if mode == "" {
		mode = "merge"
	}
	switch mode {
	case "merge", "replace", "copy", "none":
	default:
		return nil, fmt.Errorf("未知的写入模式 %q", mode)
	}
	if mode == "copy" {
		if req.Source == "" {
			return nil, fmt.Errorf("复制模式需要指定来源文件夹")
		}
		src, err := be.Info(ctx, req.Source)
		if err != nil {
			return nil, err
		}
		if src.Error != "" && len(src.Explicit()) == 0 {
			return nil, fmt.Errorf("无法读取来源 %s 的权限: %s", req.Source, src.Error)
		}
		globalEntries = src.Explicit()
		mode = "replace"
		if len(globalEntries) == 0 {
			plan.Warnings = append(plan.Warnings, fmt.Sprintf("来源 %s 没有显式权限条目，目标文件夹将只保留继承权限", req.Source))
		}
	}
	if mode != "none" && mode != "copy" && len(globalEntries) == 0 && len(req.Patches) == 0 {
		return nil, fmt.Errorf("没有可写入的权限条目")
	}

	var specs []targetSpec
	if len(req.Patches) > 0 {
		for _, p := range req.Patches {
			p.Path = strings.TrimRight(strings.TrimSpace(p.Path), "/")
			if p.Path == "" {
				continue
			}
			entries, err := normalizeEntries(p.Entries)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", p.Path, err)
			}
			m := p.Mode
			if m != "merge" && m != "none" {
				m = "replace"
			}
			if p.Owner != nil && p.Owner.Name != "" && strings.ContainsAny(p.Owner.Name, ":\x00\n\r\t") {
				return nil, fmt.Errorf("%s: 所有者名称不能包含冒号或制表/换行等控制字符: %q", p.Path, p.Owner.Name)
			}
			specs = append(specs, targetSpec{path: p.Path, mode: m, entries: entries, owner: p.Owner})
		}
	} else {
		if len(req.Targets) == 0 {
			return nil, fmt.Errorf("没有选择任何文件夹")
		}
		targets := dedupe(req.Targets)
		if req.Recursive {
			expanded := make([]string, 0, len(targets))
			for _, t := range dedupe(req.Targets) {
				dirs, err := be.Dirs(ctx, t, req.MaxDepth, req.MaxNodes+1)
				if err != nil {
					return nil, err
				}
				expanded = append(expanded, dirs...)
			}
			targets = dedupe(expanded)
		}
		if len(targets) == 0 {
			return nil, fmt.Errorf("没有解析到任何目标文件夹")
		}
		if len(targets) > req.MaxNodes {
			plan.Warnings = append(plan.Warnings, fmt.Sprintf("目标共 %d 个，超过上限，只处理前 %d 个", len(targets), req.MaxNodes))
			targets = targets[:req.MaxNodes]
		}
		for _, t := range targets {
			specs = append(specs, targetSpec{
				path: t, mode: mode, entries: globalEntries,
				owner: req.Owner, fixInherit: req.FixInherit, clearAll: req.ClearAll,
			})
		}
	}
	if len(specs) == 0 {
		return nil, fmt.Errorf("没有解析到任何目标文件夹")
	}

	paths := make([]string, 0, len(specs))
	for _, s := range specs {
		paths = append(paths, s.path)
	}
	infos, err := be.InfoMany(ctx, paths)
	if err != nil && len(infos) == 0 {
		return nil, err
	}

	for _, spec := range specs {
		info := infos[spec.path]
		if info == nil {
			plan.Items = append(plan.Items, PlanItem{Path: spec.path, Error: "无法读取当前权限"})
			continue
		}
		item := PlanItem{Path: spec.path, Before: info.Entries}
		if info.Error != "" && len(info.Entries) == 0 && !info.Support {
			item.Error = info.Error
			plan.Items = append(plan.Items, item)
			continue
		}

		after := make([]acl.Entry, 0, len(info.Entries)+len(spec.entries))
		for _, e := range info.Entries {
			if e.Level > 0 {
				after = append(after, e)
			}
		}
		switch spec.mode {
		case "replace":
			after = append(after, spec.entries...)
		case "merge":
			keep := map[string]bool{}
			for _, e := range spec.entries {
				keep[e.Key()] = true
			}
			for _, e := range info.Explicit() {
				if !keep[e.Key()] {
					after = append(after, e)
				}
			}
			after = append(after, spec.entries...)
		default:
			after = append(after, info.Explicit()...)
		}
		if spec.clearAll {
			after = after[:0]
			for _, e := range info.Entries {
				if e.Level > 0 {
					after = append(after, e)
				}
			}
		}
		item.After = after
		item.Changes = acl.DiffExplicit(info.Entries, after)

		var cmds []string
		switch {
		case spec.clearAll:
			cmds = append(cmds, "synoacltool -del "+runner.ShellQuote(spec.path))
		case spec.mode == "replace":
			cmds = append(cmds, "synoacltool -del "+runner.ShellQuote(spec.path))
			for _, e := range spec.entries {
				cmds = append(cmds, "synoacltool -add "+runner.ShellQuote(spec.path)+" "+runner.ShellQuote(e.Spec()))
			}
		case spec.mode == "merge":
			for _, e := range spec.entries {
				cmds = append(cmds, "synoacltool -add "+runner.ShellQuote(spec.path)+" "+runner.ShellQuote(e.Spec()))
			}
		}
		if spec.owner != nil && spec.owner.Name != "" {
			kind := spec.owner.Kind
			if kind != "group" {
				kind = "user"
			}
			cmds = append(cmds, "synoacltool -set-owner "+runner.ShellQuote(spec.path)+" "+kind+" "+runner.ShellQuote(spec.owner.Name))
			item.Note = appendNote(item.Note, "同时修改所有者")
		}
		if spec.fixInherit {
			cmds = append(cmds, "synoacltool -set-archive "+runner.ShellQuote(spec.path)+" is_inherit")
			cmds = append(cmds, "synoacltool -enforce-inherit "+runner.ShellQuote(spec.path))
			item.Note = appendNote(item.Note, "重新应用继承")
		}
		if len(item.Changes) == 0 && spec.owner == nil && !spec.fixInherit && !spec.clearAll {
			item.Note = appendNote(item.Note, "无变化，跳过")
			cmds = nil
		}
		item.Commands = cmds
		plan.Commands = append(plan.Commands, cmds...)
		plan.Items = append(plan.Items, item)
	}

	sort.SliceStable(plan.Items, func(i, j int) bool { return plan.Items[i].Path < plan.Items[j].Path })
	plan.Count = len(plan.Items)
	return plan, nil
}

func appendNote(a, b string) string {
	if a == "" {
		return b
	}
	return a + "；" + b
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = strings.TrimRight(strings.TrimSpace(s), "/")
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

// Backend is the set of NAS operations the HTTP layer needs.
type Backend interface {
	Shares(ctx context.Context) ([]syno.Share, error)
	Children(ctx context.Context, dir string) ([]syno.Node, error)
	Scan(ctx context.Context, root string, depth, max int, emit func(syno.Node) error) error
	Info(ctx context.Context, path string) (*acl.Info, error)
	InfoMany(ctx context.Context, paths []string) (map[string]*acl.Info, error)
	Dirs(ctx context.Context, root string, depth, max int) ([]string, error)
	Apply(ctx context.Context, cmds []string) ([]syno.ExecResult, error)
}

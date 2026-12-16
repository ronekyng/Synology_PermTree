// Package demo provides an in-memory backend so the UI can be evaluated
// without a NAS (mode=demo).
package demo

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"

	"permtree/internal/acl"
	"permtree/internal/syno"
)

type def struct {
	name     string
	explicit []acl.Entry
	children []def
}

type Backend struct {
	mu     sync.Mutex
	nodes  map[string]*syno.Node
	kids   map[string][]string
	shares []syno.Share
}

// New builds the demo tree.
func New() *Backend {
	b := &Backend{nodes: map[string]*syno.Node{}, kids: map[string][]string{}}
	b.shares = []syno.Share{
		{Path: "/volume1/团队共享", Name: "团队共享"},
		{Path: "/volume1/影音库", Name: "影音库"},
		{Path: "/volume1/备份", Name: "备份"},
	}
	trees := []def{
		{"团队共享", []acl.Entry{
			u("alice", true, "rwxpdDaARWcCo"), g("administrators", true, "rwxpdDaARWcCo"),
			g("users", true, "r-x---a-R-c--"), g("http", true, "r-x----------"),
		}, []def{
			{"设计部", []acl.Entry{u("bob", true, "rwxp--aARWc--"), g("designers", true, "rwxp--aARWc--")}, []def{
				{"海报", []acl.Entry{u("carol", false, "rwxpdDaARWcCo")}, []def{
					{"2024", nil, nil},
				}},
				{"源文件", nil, []def{{"旧版", nil, nil}}},
			}},
			{"市场部", []acl.Entry{g("marketing", true, "rwxp--aARWc--")}, []def{
				{"素材库", nil, nil},
			}},
			{"公共资料", nil, []def{
				{"2024年度报告", []acl.Entry{g("users", true, "r-x---a-R-c--")}, nil},
			}},
			{"归档", []acl.Entry{}, nil},
		}},
		{"影音库", []acl.Entry{
			g("administrators", true, "rwxpdDaARWcCo"), g("users", true, "r-x---a-R-c--"),
			g("video", true, "rwxp--aARWc--"),
			{Kind: "everyone", Name: "", Allow: true, Perms: "r-x---a-R-c--", Inherit: "fd--"},
		}, []def{
			{"电影", nil, []def{{"动作", nil, nil}, {"剧情", nil, nil}}},
			{"电视剧", nil, []def{{"国产", nil, nil}, {"美剧", nil, nil}}},
			{"家庭照片", []acl.Entry{u("dave", true, "rwxpdDaARWcCo"), g("users", false, "rwxpdDaARWcCo")}, nil},
		}},
		{"备份", []acl.Entry{
			g("administrators", true, "rwxpdDaARWcCo"), u("backup-bot", true, "rwxp--aARWc--"),
		}, []def{
			{"每日", nil, nil},
			{"每周", nil, nil},
		}},
	}
	for _, t := range trees {
		b.materialize("/volume1/"+t.name, t, nil)
	}
	// One folder simulates "Access deny" so the unreadable-permission hint can be previewed.
	if n, ok := b.nodes["/volume1/备份/每周"]; ok {
		n.ACL = &acl.Info{Path: n.Path, Entries: []acl.Entry{}, Error: "没有访问权限", ErrorCode: "denied"}
	}
	// Optional persistence (used by the CGI preview server): when the binary
	// runs as CGI there is no long-lived process, so keep demo state in a file.
	if p := os.Getenv("PERMTREE_DEMO_FILE"); p != "" {
		if data, err := os.ReadFile(p); err == nil {
			var snap snapshot
			if json.Unmarshal(data, &snap) == nil && len(snap.Nodes) > 0 {
				b.shares, b.nodes, b.kids = snap.Shares, snap.Nodes, snap.Kids
			}
		}
	}
	return b
}

type snapshot struct {
	Shares []syno.Share          `json:"shares"`
	Nodes  map[string]*syno.Node `json:"nodes"`
	Kids   map[string][]string   `json:"kids"`
}

func (b *Backend) save() {
	p := os.Getenv("PERMTREE_DEMO_FILE")
	if p == "" {
		return
	}
	data, err := json.Marshal(snapshot{Shares: b.shares, Nodes: b.nodes, Kids: b.kids})
	if err == nil {
		_ = os.WriteFile(p, data, 0o600)
	}
}

func u(name string, allow bool, perms string) acl.Entry {
	return acl.Entry{Kind: "user", Name: name, Allow: allow, Perms: perms, Inherit: "fd--", ID: idFor("user", name)}
}

func g(name string, allow bool, perms string) acl.Entry {
	return acl.Entry{Kind: "group", Name: name, Allow: allow, Perms: perms, Inherit: "fd--", ID: idFor("group", name)}
}

var demoIDs = map[string]int{
	"user:alice": 1024, "user:bob": 1025, "user:carol": 1026, "user:dave": 1027,
	"user:erin": 1028, "user:backup-bot": 1029,
	"group:administrators": 101, "group:users": 100, "group:http": 102,
	"group:designers": 103, "group:marketing": 104, "group:video": 105,
	// domain accounts (as reported by DSM as DOMAIN\name)
	`user:DES\lizongjie`: 56624243, `user:DES\wanghongna`: 56624252, `user:DES\jiangyongqing`: 56624253,
	`user:DES\liudan`: 56624264, `user:DES\duguangwei`: 56624269,
	`group:DES\项目管理员`: 56624218, `group:DES\院领导`: 56624307, `group:DES\综合管理部`: 56624220,
}

func idFor(kind, name string) int { return demoIDs[kind+":"+name] }

// Principals lists the demo users and groups (local + domain, the latter with
// enough entries to exercise the picker's incremental scrolling).
func (b *Backend) Principals(ctx context.Context) ([]syno.PrincipalInfo, error) {
	out := []syno.PrincipalInfo{}
	for k, id := range demoIDs {
		parts := strings.SplitN(k, ":", 2)
		origin := "local"
		if strings.Contains(parts[1], `\`) {
			origin = "domain"
		}
		out = append(out, syno.PrincipalInfo{Kind: parts[0], Name: parts[1], ID: id, Origin: origin})
	}
	for i := 1; i <= 120; i++ {
		out = append(out, syno.PrincipalInfo{
			Kind: "user", Name: fmt.Sprintf(`DES\staff%03d`, i),
			ID: 56630000 + i, Origin: "domain",
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Origin != out[j].Origin {
			return out[i].Origin < out[j].Origin
		}
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

// Resolve reports the demo ids of known principals.
func (b *Backend) Resolve(ctx context.Context, principals []syno.Principal) ([]syno.Resolved, error) {
	out := make([]syno.Resolved, len(principals))
	for i, p := range principals {
		kind := p.Kind
		if kind != "group" {
			kind = "user"
		}
		id := demoIDs[kind+":"+p.Name]
		out[i] = syno.Resolved{Kind: kind, Name: p.Name, Exists: id > 0, ID: id}
	}
	return out, nil
}

func (b *Backend) materialize(path string, d def, inherited []acl.Entry) {
	entries := make([]acl.Entry, 0, len(d.explicit)+len(inherited))
	for i, e := range d.explicit {
		e.Index = i
		e.Level = 0
		entries = append(entries, e)
	}
	for i, e := range inherited {
		e.Index = len(d.explicit) + i
		entries = append(entries, e)
	}
	info := &acl.Info{
		Path:       path,
		ACLVersion: "1",
		Archive:    []string{"has_ACL", "is_support_ACL"},
		Support:    true,
		Inheriting: len(inherited) > 0,
		Owner:      "alice",
		OwnerKind:  "user",
		OwnerID:    1024,
		OwnerGID:   100,
		Entries:    entries,
	}
	if len(inherited) > 0 {
		info.Archive = append(info.Archive, "is_inherit")
	}
	b.nodes[path] = &syno.Node{Path: path, Name: d.name, ACL: info}

	next := inherited
	if len(d.explicit) > 0 || len(inherited) == 0 {
		next = make([]acl.Entry, 0, len(d.explicit))
		for _, e := range d.explicit {
			if strings.Contains(e.Inherit, "f") || strings.Contains(e.Inherit, "d") {
				e.Level = 1
				next = append(next, e)
			}
		}
	}
	for _, c := range d.children {
		childPath := path + "/" + c.name
		b.kids[path] = append(b.kids[path], childPath)
		b.materialize(childPath, c, next)
	}
}

func (b *Backend) Shares(ctx context.Context) ([]syno.Share, error) {
	return b.shares, nil
}

func (b *Backend) Children(ctx context.Context, dir string) ([]syno.Node, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []syno.Node{}
	for _, p := range b.kids[dir] {
		if n, ok := b.nodes[p]; ok {
			out = append(out, *cloneNode(n))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (b *Backend) Info(ctx context.Context, path string) (*acl.Info, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n, ok := b.nodes[path]
	if !ok {
		return &acl.Info{Path: path, Entries: []acl.Entry{}, Error: "路径不存在", ErrorCode: "not_found"}, nil
	}
	return cloneInfo(n.ACL), nil
}

// Raw mimics synoacltool -get output for the diagnostics endpoint.
func (b *Backend) Raw(ctx context.Context, path string) (string, error) {
	info, _ := b.Info(ctx, path)
	if info.Error != "" && len(info.Entries) == 0 {
		return info.Error, nil
	}
	var sb strings.Builder
	sb.WriteString("ACL version: " + info.ACLVersion + "\n")
	sb.WriteString("Archive: " + strings.Join(info.Archive, ",") + "\n")
	sb.WriteString("Owner: [" + info.Owner + "(" + info.OwnerKind + ")]\n---------------------\n")
	for _, e := range info.Entries {
		sb.WriteString("[")
		sb.WriteString(itoa(e.Index))
		sb.WriteString("] " + e.Kind + ":" + e.Name + ":" + e.Rule() + ":" + e.Perms + ":" + e.Inherit + " (level:" + itoa(e.Level) + ")\n")
	}
	sb.WriteString("@@GETACE\n")
	for _, e := range info.Entries {
		sb.WriteString("[")
		sb.WriteString(itoa(e.Index))
		sb.WriteString("] " + e.Kind + ":" + itoa(e.ID) + ":" + e.Rule() + ":" + e.Perms + ":" + e.Inherit + " (level:" + itoa(e.Level) + ")\n")
	}
	sb.WriteString("@@STAT\n" + itoa(info.OwnerID) + " " + itoa(info.OwnerGID) + "\n")
	return sb.String(), nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}

func (b *Backend) InfoMany(ctx context.Context, paths []string) (map[string]*acl.Info, error) {
	out := map[string]*acl.Info{}
	for _, p := range paths {
		info, _ := b.Info(ctx, p)
		out[p] = info
	}
	return out, nil
}

func (b *Backend) Scan(ctx context.Context, root string, depth, max int, emit func(syno.Node) error) error {
	type item struct {
		path  string
		depth int
	}
	queue := []item{{root, 0}}
	count := 0
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if cur.depth > depth {
			continue
		}
		info, err := b.Info(ctx, cur.path)
		if err != nil {
			return err
		}
		name := cur.path
		if i := strings.LastIndex(cur.path, "/"); i >= 0 {
			name = cur.path[i+1:]
		}
		if err := emit(syno.Node{Path: cur.path, Name: name, ACL: info}); err != nil {
			return err
		}
		count++
		if count >= max {
			return nil
		}
		kids, _ := b.Children(ctx, cur.path)
		for _, k := range kids {
			queue = append(queue, item{k.Path, cur.depth + 1})
		}
	}
	return nil
}

func (b *Backend) Dirs(ctx context.Context, root string, depth, max int) ([]string, error) {
	var out []string
	err := b.Scan(ctx, root, depth, max, func(n syno.Node) error {
		out = append(out, n.Path)
		return nil
	})
	return out, err
}

func (b *Backend) Apply(ctx context.Context, cmds []string) ([]syno.ExecResult, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	results := make([]syno.ExecResult, 0, len(cmds))
	for _, cmd := range cmds {
		res := syno.ExecResult{Command: cmd, OK: true}
		args := splitArgs(cmd)
		if len(args) < 3 || args[0] != "synoacltool" {
			res.OK = false
			res.Output = "unsupported command"
			results = append(results, res)
			continue
		}
		n, ok := b.nodes[args[2]]
		if !ok {
			res.OK = false
			res.Output = "no such file or directory"
			results = append(results, res)
			continue
		}
		switch args[1] {
		case "-add":
			if len(args) < 4 {
				res.OK = false
				break
			}
			if e, ok := parseSpec(args[3]); ok {
				if e.ID == 0 {
					e.ID = idFor(e.Kind, e.Name)
				}
				replaceEntry(n.ACL, e)
				res.Output = "ACL added"
			}
		case "-del":
			n.ACL.Entries = n.ACL.Inherited()
			res.Output = "ACL deleted"
		case "-set-owner":
			if len(args) >= 5 {
				n.ACL.Owner = args[4]
				n.ACL.OwnerKind = args[3]
			}
			res.Output = "owner set"
		case "-set-archive":
			if len(args) >= 4 && args[3] == "is_inherit" {
				n.ACL.Inheriting = true
			}
			res.Output = "archive set"
		case "-enforce-inherit":
			res.Output = "inherit enforced"
		default:
			res.OK = false
			res.Output = "unsupported option"
		}
		results = append(results, res)
	}
	b.save()
	return results, nil
}

func replaceEntry(info *acl.Info, e acl.Entry) {
	kept := make([]acl.Entry, 0, len(info.Entries))
	for _, old := range info.Entries {
		if old.Level == 0 && old.Key() == e.Key() {
			continue
		}
		kept = append(kept, old)
	}
	e.Index = 0
	e.Level = 0
	kept = append([]acl.Entry{e}, kept...)
	for i := range kept {
		kept[i].Index = i
	}
	info.Entries = kept
}

func parseSpec(spec string) (acl.Entry, bool) {
	parts := strings.SplitN(spec, ":", 5)
	if len(parts) < 5 {
		return acl.Entry{}, false
	}
	return acl.Entry{
		Kind:    parts[0],
		Name:    parts[1],
		Allow:   parts[2] == "allow",
		Perms:   acl.NormalizePerms(parts[3]),
		Inherit: acl.NormalizeInherit(parts[4]),
	}, true
}

func splitArgs(cmd string) []string {
	var args []string
	var cur strings.Builder
	inSingle, inDouble := false, false
	for _, r := range cmd {
		switch {
		case r == '\'' && !inDouble:
			inSingle = !inSingle
		case r == '"' && !inSingle:
			inDouble = !inDouble
		case r == ' ' && !inSingle && !inDouble:
			if cur.Len() > 0 {
				args = append(args, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteRune(r)
		}
	}
	if cur.Len() > 0 {
		args = append(args, cur.String())
	}
	return args
}

func cloneInfo(i *acl.Info) *acl.Info {
	cp := *i
	cp.Entries = append([]acl.Entry{}, i.Entries...)
	cp.Archive = append([]string{}, i.Archive...)
	return &cp
}

func cloneNode(n *syno.Node) *syno.Node {
	return &syno.Node{Path: n.Path, Name: n.Name, ACL: cloneInfo(n.ACL)}
}

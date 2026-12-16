// Package acl parses and models the access control lists reported by
// Synology's synoacltool.
package acl

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// PermOrder is the fixed order of the 13 permission characters used by
// synoacltool (see synoacltool -h).
const PermOrder = "rwxpdDaARWcCo"

// InheritChars are the four characters of the inheritance field (f, d, i, n).
const InheritChars = "fdin"

// Perm describes one permission bit.
type Perm struct {
	Code  string `json:"code"`
	Key   string `json:"key"`
	Label string `json:"label"`
	Group string `json:"group"` // read | write | admin
}

// PermTable is the ordered permission table, mirrored by the web UI.
var PermTable = []Perm{
	{"r", "ReadData", "列出文件夹/读取数据", "read"},
	{"w", "WriteData", "创建文件/写入数据", "write"},
	{"x", "Execute", "遍历文件夹/执行文件", "exec"},
	{"p", "Append", "创建文件夹/追加数据", "write"},
	{"d", "Delete", "删除", "write"},
	{"D", "DeleteChild", "删除子文件夹和文件", "write"},
	{"a", "ReadAttr", "读取属性", "read"},
	{"A", "WriteAttr", "写入属性", "write"},
	{"R", "ReadXAttr", "读取扩展属性", "read"},
	{"W", "WriteXAttr", "写入扩展属性", "write"},
	{"c", "ReadACL", "读取权限", "admin"},
	{"C", "WriteACL", "更改权限", "admin"},
	{"o", "Chown", "取得所有权", "admin"},
}

// Preset is a named permission template offered by the UI.
type Preset struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Perms   string `json:"perms"`
	Inherit string `json:"inherit"`
	Deny    bool   `json:"deny"`
}

// Presets are the standard Synology access levels (plus a deny preset).
var Presets = []Preset{
	{"full", "完全控制", "rwxpdDaARWcCo", "fd--", false},
	{"rw", "读写", "rwxp--aARWc--", "fd--", false},
	{"ro", "只读", "r-x---a-R-c--", "fd--", false},
	{"list", "仅遍历", "r-x----------", "---n", false},
	{"deny", "拒绝访问", "rwxpdDaARWcCo", "fd--", true},
}

// Entry is a single access control entry.
type Entry struct {
	Index   int    `json:"index"`
	Kind    string `json:"kind"`         // user | group | everyone | owner | other
	Name    string `json:"name"`         // principal name ("" for everyone)
	Allow   bool   `json:"allow"`        // false => deny
	Perms   string `json:"perms"`        // 13 chars, e.g. rwxpdDaARWc--
	Inherit string `json:"inherit"`      // 4 chars, e.g. fd--
	Level   int    `json:"level"`        // 0 = set on this folder, >0 = inherited
	ID      int    `json:"id,omitempty"` // uid (user) or gid (group) from synoacltool -getace
}

// Explicit reports whether the entry was set on the folder itself.
func (e Entry) Explicit() bool { return e.Level == 0 }

// Key identifies the principal an entry applies to.
func (e Entry) Key() string { return e.Kind + ":" + e.Name }

// Principal is a human readable principal name.
func (e Entry) Principal() string {
	if e.Name == "" {
		return e.Kind
	}
	return e.Name
}

// Rule renders the entry as an "allow"/"deny" keyword.
func (e Entry) Rule() string {
	if e.Allow {
		return "allow"
	}
	return "deny"
}

// Spec renders the synoacltool argument for this entry, e.g.
// user:bob:allow:rwxp--aARWc--:fd--
func (e Entry) Spec() string {
	return fmt.Sprintf("%s:%s:%s:%s:%s", e.Kind, e.Name, e.Rule(), NormalizePerms(e.Perms), NormalizeInherit(e.Inherit))
}

// ParseIDs extracts numeric uids/gids from "synoacltool -getace" output
// (entries look like "[0] user:1026:allow:rwxp--aARWc--:fd-- (level:0)").
// The key is the entry index, which matches the order of "synoacltool -get".
func ParseIDs(raw string) map[int]int {
	out := map[int]int{}
	for _, line := range strings.Split(raw, "\n") {
		t := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if !strings.HasPrefix(t, "[") {
			continue
		}
		e, ok := parseEntry(t)
		if !ok || e.Name == "" || !isDigits(e.Name) {
			continue
		}
		out[e.Index] = atoiSafe(e.Name)
	}
	return out
}

// ApplyIDs attaches uid/gid values (from ParseIDs) to the matching entries.
func (i *Info) ApplyIDs(ids map[int]int) {
	for k := range i.Entries {
		if id, ok := ids[i.Entries[k].Index]; ok {
			i.Entries[k].ID = id
		}
	}
}

// Same is used for diffing: level, index and id are ignored.
func (e Entry) Same(o Entry) bool {
	return e.Kind == o.Kind && e.Name == o.Name && e.Allow == o.Allow &&
		NormalizePerms(e.Perms) == NormalizePerms(o.Perms) &&
		NormalizeInherit(e.Inherit) == NormalizeInherit(o.Inherit)
}

// Info is the parsed output of "synoacltool -get <path>".
type Info struct {
	Path         string   `json:"path"`
	ACLVersion   string   `json:"aclVersion"`
	Archive      []string `json:"archive"`
	Support      bool     `json:"support"`    // ACLs are supported on this folder
	Inheriting   bool     `json:"inheriting"` // is_inherit archive bit set
	Owner        string   `json:"owner"`
	OwnerKind    string   `json:"ownerKind"` // user | group
	OwnerUnknown bool     `json:"ownerUnknown"`
	OwnerID      int      `json:"ownerId,omitempty"`  // uid of the owner (os stat)
	OwnerGID     int      `json:"ownerGid,omitempty"` // primary gid of the owner
	Entries      []Entry  `json:"entries"`
	Error        string   `json:"error,omitempty"`
	ErrorCode    string   `json:"errorCode,omitempty"` // denied | linux_mode | no_acl | not_found | empty | unknown
}

// Explicit returns the entries set on the folder itself.
func (i *Info) Explicit() []Entry {
	out := make([]Entry, 0, len(i.Entries))
	for _, e := range i.Entries {
		if e.Level == 0 {
			out = append(out, e)
		}
	}
	return out
}

// Inherited returns the entries inherited from ancestors.
func (i *Info) Inherited() []Entry {
	out := make([]Entry, 0, len(i.Entries))
	for _, e := range i.Entries {
		if e.Level > 0 {
			out = append(out, e)
		}
	}
	return out
}

// Has reports whether the archive contains the given bit.
func (i *Info) Has(bit string) bool {
	for _, b := range i.Archive {
		if b == bit {
			return true
		}
	}
	return false
}

var levelRe = regexp.MustCompile(`\(level:\s*(\d+)\)`)

// Parse turns the raw synoacltool output into an Info value. It is tolerant:
// unknown lines are ignored instead of failing the whole parse.
func Parse(path, raw string) *Info {
	info := &Info{Path: path, Entries: []Entry{}}
	if strings.TrimSpace(raw) == "" {
		info.Error = "没有返回权限信息"
		info.ErrorCode = "empty"
		return info
	}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimRight(line, "\r")
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "---") {
			continue
		}
		lower := strings.ToLower(t)
		switch {
		case strings.HasPrefix(lower, "acl version:"):
			info.ACLVersion = strings.TrimSpace(t[len("acl version:"):])
		case strings.HasPrefix(lower, "archive:"):
			rest := strings.TrimSpace(t[len("archive:"):])
			for _, b := range strings.Split(rest, ",") {
				b = strings.TrimSpace(b)
				if b != "" && b != "None" {
					info.Archive = append(info.Archive, b)
				}
			}
		case strings.HasPrefix(lower, "owner:"):
			parseOwner(info, strings.TrimSpace(t[len("owner:"):]))
		case strings.HasPrefix(t, "["):
			if e, ok := parseEntry(t); ok {
				info.Entries = append(info.Entries, e)
			}
		case strings.Contains(lower, "linux mode"):
			info.Support = false
			setError(info, "linux_mode", "该文件夹未启用 Windows ACL")
		case strings.Contains(lower, "no such file"):
			setError(info, "not_found", "路径不存在")
		case strings.Contains(lower, "access deny"), strings.Contains(lower, "access denied"), strings.Contains(lower, "permission denied"):
			setError(info, "denied", "没有访问权限")
		}
	}
	if len(info.Entries) > 0 {
		info.Support = true
	}
	if info.Has("is_support_ACL") {
		info.Support = true
	}
	if info.ACLVersion == "No ACL" && len(info.Entries) == 0 {
		info.Support = false
		setError(info, "no_acl", "该文件夹没有 ACL")
	}
	// Surface unparsed output instead of silently showing an empty ACL list.
	if len(info.Entries) == 0 && !info.Support && info.Error == "" {
		if firstLine(raw) != "" {
			info.Error = "无法读取权限（synoacltool 返回了未识别的输出）"
			info.ErrorCode = "unknown"
		}
	}
	info.Inheriting = info.Has("is_inherit")
	sort.SliceStable(info.Entries, func(a, b int) bool {
		if info.Entries[a].Level != info.Entries[b].Level {
			return info.Entries[a].Level < info.Entries[b].Level
		}
		return info.Entries[a].Index < info.Entries[b].Index
	})
	return info
}

func parseOwner(info *Info, raw string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}
	if !strings.HasPrefix(raw, "[") {
		// e.g. "(user) not found"
		info.OwnerUnknown = true
		info.OwnerKind = strings.Trim(raw, "() ")
		return
	}
	inner := strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(raw, "["), "]"))
	if strings.HasSuffix(inner, "(user)") || strings.HasSuffix(inner, "(group)") {
		i := strings.LastIndex(inner, "(")
		info.OwnerKind = strings.Trim(inner[i:], "()")
		info.Owner = strings.TrimSpace(inner[:i])
		return
	}
	info.Owner = inner
	info.OwnerKind = "user"
}

func parseEntry(line string) (Entry, bool) {
	open := strings.Index(line, "]")
	if open < 0 {
		return Entry{}, false
	}
	idx := atoiSafe(strings.Trim(strings.TrimPrefix(line[:open], "["), " "))
	rest := strings.TrimSpace(line[open+1:])
	e := Entry{Index: idx, Level: 0}
	if m := levelRe.FindStringSubmatch(rest); m != nil {
		e.Level = atoiSafe(m[1])
		rest = strings.TrimSpace(levelRe.ReplaceAllString(rest, ""))
	}
	parts := strings.SplitN(rest, ":", 5)
	if len(parts) < 5 {
		return Entry{}, false
	}
	e.Kind = strings.TrimSpace(parts[0])
	e.Name = strings.TrimSpace(parts[1])
	e.Allow = strings.TrimSpace(parts[2]) == "allow"
	e.Perms = NormalizePerms(strings.TrimSpace(parts[3]))
	flags := strings.Fields(strings.TrimSpace(parts[4]))
	if len(flags) > 0 {
		e.Inherit = NormalizeInherit(flags[0])
	} else {
		e.Inherit = "----"
	}
	if e.Kind == "" {
		return Entry{}, false
	}
	return e, true
}

// NormalizePerms pads/truncates a permission string to 13 characters keeping
// character positions.
func NormalizePerms(s string) string {
	b := []byte(strings.Repeat("-", len(PermOrder)))
	for i := 0; i < len(s) && i < len(b); i++ {
		if strings.IndexByte(PermOrder, s[i]) >= 0 {
			b[i] = s[i]
		}
	}
	return string(b)
}

// NormalizeInherit pads/truncates an inheritance string to 4 characters.
func NormalizeInherit(s string) string {
	b := []byte("----")
	for i := 0; i < len(s) && i < len(b); i++ {
		if strings.ContainsRune(InheritChars, rune(s[i])) && !strings.ContainsRune(string(b), rune(s[i])) {
			b[i] = s[i]
		}
	}
	return string(b)
}

// Difference is one changed principal between two ACL states.
type Difference struct {
	Key    string `json:"key"`
	Kind   string `json:"kind"` // added | removed | changed
	Before *Entry `json:"before,omitempty"`
	After  *Entry `json:"after,omitempty"`
}

// DiffExplicit compares the explicitly set entries of two states.
func DiffExplicit(before, after []Entry) []Difference {
	b := map[string]Entry{}
	a := map[string]Entry{}
	order := []string{}
	seen := map[string]bool{}
	add := func(m map[string]Entry, e Entry) {
		if !seen[e.Key()] {
			seen[e.Key()] = true
			order = append(order, e.Key())
		}
		m[e.Key()] = e
	}
	for _, e := range before {
		if e.Explicit() {
			add(b, e)
		}
	}
	for _, e := range after {
		if e.Explicit() {
			add(a, e)
		}
	}
	var diffs []Difference
	for _, k := range order {
		be, inB := b[k]
		ae, inA := a[k]
		switch {
		case inB && !inA:
			cp := be
			diffs = append(diffs, Difference{Key: k, Kind: "removed", Before: &cp})
		case !inB && inA:
			cp := ae
			diffs = append(diffs, Difference{Key: k, Kind: "added", After: &cp})
		case inB && inA && !be.Same(ae):
			bc, ac := be, ae
			diffs = append(diffs, Difference{Key: k, Kind: "changed", Before: &bc, After: &ac})
		}
	}
	return diffs
}

// setError records the first error (the most specific one wins).
func setError(info *Info, code, msg string) {
	if info.ErrorCode != "" && info.Error != "" {
		return
	}
	info.ErrorCode = code
	info.Error = msg
}

// firstLine returns the first non-empty line of raw, trimmed for display.
func firstLine(raw string) string {
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "---") {
			continue
		}
		if len(line) > 200 {
			line = line[:200] + "…"
		}
		return line
	}
	return ""
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func atoiSafe(s string) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return n
		}
		n = n*10 + int(r-'0')
	}
	return n
}

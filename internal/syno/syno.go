// Package syno talks to a Synology NAS: it lists shared folders, walks
// directory trees and reads/writes Windows ACLs through synoacltool.
package syno

import (
	"context"
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"

	"permtree/internal/acl"
	"permtree/internal/runner"
)

// Node is one directory with its ACL.
type Node struct {
	Path string    `json:"path"`
	Name string    `json:"name"`
	ACL  *acl.Info `json:"acl"`
}

// Share is a shared folder at the top level of a volume.
type Share struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

// ExecResult is the outcome of one synoacltool command.
type ExecResult struct {
	Command string `json:"command"`
	Output  string `json:"output"`
	OK      bool   `json:"ok"`
}

// Client executes ACL operations through a runner.
type Client struct {
	Run  runner.Runner
	Mode string
}

const preamble = "export PATH=/usr/syno/bin:/usr/syno/sbin:$PATH\nACL=/usr/syno/bin/synoacltool\n[ -x \"$ACL\" ] || ACL=synoacltool\n"

func base(p string) string {
	p = strings.TrimSuffix(p, "/")
	if p == "" {
		return "/"
	}
	return path.Base(p)
}

// Shares lists the shared folders found under /volumeN.
func (c *Client) Shares(ctx context.Context) ([]Share, error) {
	script := preamble + `
for v in /volume[0-9]*; do
  [ -d "$v" ] || continue
  find "$v" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null | tr '\0' '\n' |
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    b=${p##*/}
    case "$b" in @*|'#'*|'$'*) continue;; esac
    printf '@@NODE %s\n' "$p"
    printf '@@END\n'
  done
done
printf '@@DONE\n'
exit 0
`
	var shares []Share
	err := c.Run.Stream(ctx, script, func(block string) {
		lines := strings.SplitN(block, "\n", 2)
		p := strings.TrimSpace(strings.TrimPrefix(lines[0], "@@NODE"))
		if p == "" {
			return
		}
		shares = append(shares, Share{Path: p, Name: base(p)})
	})
	sort.Slice(shares, func(i, j int) bool { return strings.ToLower(shares[i].Path) < strings.ToLower(shares[j].Path) })
	return shares, err
}

func treeScript(dir string, depth, max, mindepth int) string {
	var b strings.Builder
	b.WriteString("D=" + runner.ShellQuote(dir) + "\n")
	b.WriteString("if [ -d \"$D\" ]; then\n")
	fmt.Fprintf(&b, "find \"$D\" -mindepth %d -maxdepth %d -type d ! -name '@eaDir' ! -name '#recycle' ! -name '@tmp' -print0 2>/dev/null | tr '\\0' '\\n'", mindepth, depth)
	if max > 0 {
		fmt.Fprintf(&b, " | head -n %d", max)
	}
	b.WriteString(` | while IFS= read -r p; do
  [ -n "$p" ] || continue
  printf '@@NODE %s\n' "$p"
  "$ACL" -get "$p" 2>&1
  printf '@@GETACE\n'
  "$ACL" -getace "$p" 2>&1
  printf '@@STAT\n'
  stat -c '%u %g' "$p" 2>/dev/null
  printf '@@END\n'
done
fi
printf '@@DONE\n'
exit 0
`)
	return b.String()
}

// nodeBlock emits the same per-path block as treeScript for a single quoted path.
func nodeBlock(quotedPath string) string {
	return "printf '@@NODE %s\\n' " + quotedPath + "\n" +
		"\"$ACL\" -get " + quotedPath + " 2>&1\n" +
		"printf '@@GETACE\\n'\n" +
		"\"$ACL\" -getace " + quotedPath + " 2>&1\n" +
		"printf '@@STAT\\n'\n" +
		"stat -c '%u %g' " + quotedPath + " 2>/dev/null\n" +
		"printf '@@END\\n'\n"
}

// parseInfoBody merges the three sections of a block:
//
//	"synoacltool -get"     (names)
//	"synoacltool -getace"  (numeric uid/gid)
//	stat -c '%u %g'        (owner uid/gid)
func parseInfoBody(p, body string) *acl.Info {
	var mainRaw, aceRaw, statRaw strings.Builder
	section := 0
	for _, line := range strings.Split(body, "\n") {
		switch strings.TrimSpace(line) {
		case "@@GETACE":
			section = 1
			continue
		case "@@STAT":
			section = 2
			continue
		}
		switch section {
		case 0:
			mainRaw.WriteString(line)
			mainRaw.WriteByte('\n')
		case 1:
			aceRaw.WriteString(line)
			aceRaw.WriteByte('\n')
		default:
			statRaw.WriteString(line)
			statRaw.WriteByte('\n')
		}
	}
	info := acl.Parse(p, mainRaw.String())
	if ids := acl.ParseIDs(aceRaw.String()); len(ids) > 0 {
		info.ApplyIDs(ids)
	}
	if f := strings.Fields(statRaw.String()); len(f) >= 2 {
		info.OwnerID = atoi(f[0])
		info.OwnerGID = atoi(f[1])
	}
	return info
}

func atoi(s string) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

func parseNode(block string) (Node, bool) {
	lines := strings.SplitN(block, "\n", 2)
	if len(lines) == 0 || !strings.HasPrefix(lines[0], "@@NODE") {
		return Node{}, false
	}
	p := strings.TrimSpace(strings.TrimPrefix(lines[0], "@@NODE"))
	if p == "" {
		return Node{}, false
	}
	body := ""
	if len(lines) > 1 {
		body = lines[1]
	}
	return Node{Path: p, Name: base(p), ACL: parseInfoBody(p, body)}, true
}

// Children lists the direct sub folders of dir together with their ACLs.
func (c *Client) Children(ctx context.Context, dir string) ([]Node, error) {
	nodes := []Node{}
	err := c.Run.Stream(ctx, preamble+treeScript(dir, 1, 0, 1), func(block string) {
		if n, ok := parseNode(block); ok {
			nodes = append(nodes, n)
		}
	})
	sortNodes(nodes)
	return nodes, err
}

// Scan walks root up to depth levels and reports every folder it finds.
// If the consumer (emit) fails — typically because the HTTP client went
// away — the error is propagated and the remote find/synoacltool pipeline
// is cancelled instead of running to completion in the background.
func (c *Client) Scan(ctx context.Context, root string, depth, max int, emit func(Node) error) error {
	if depth <= 0 {
		depth = 1
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var emitErr error
	err := c.Run.Stream(ctx, preamble+treeScript(root, depth, max, 0), func(block string) {
		if emitErr != nil {
			return
		}
		n, ok := parseNode(block)
		if !ok {
			return
		}
		if e := emit(n); e != nil {
			emitErr = e
			cancel() // client is gone; stop the script
		}
	})
	if emitErr != nil {
		return emitErr
	}
	return err
}

// Dirs lists folders below root without reading their ACLs (fast).
func (c *Client) Dirs(ctx context.Context, root string, depth, max int) ([]string, error) {
	if depth <= 0 {
		depth = 1
	}
	var b strings.Builder
	b.WriteString("D=" + runner.ShellQuote(root) + "\n")
	fmt.Fprintf(&b, "find \"$D\" -mindepth 0 -maxdepth %d -type d ! -name '@eaDir' ! -name '#recycle' ! -name '@tmp' -print0 2>/dev/null | tr '\\0' '\\n'", depth)
	if max > 0 {
		fmt.Fprintf(&b, " | head -n %d", max)
	}
	b.WriteString(` | while IFS= read -r p; do
  [ -n "$p" ] || continue
  printf '@@NODE %s\n' "$p"
  printf '@@END\n'
done
printf '@@DONE\n'
exit 0
`)
	var dirs []string
	err := c.Run.Stream(ctx, b.String(), func(block string) {
		p := strings.TrimSpace(strings.TrimPrefix(strings.SplitN(block, "\n", 2)[0], "@@NODE"))
		if p != "" {
			dirs = append(dirs, p)
		}
	})
	return dirs, err
}

// Info reads the ACL of a single path.
func (c *Client) Info(ctx context.Context, p string) (*acl.Info, error) {
	script := preamble + nodeBlock(runner.ShellQuote(p)) + "exit 0\n"
	var info *acl.Info
	err := c.Run.Stream(ctx, script, func(block string) {
		if n, ok := parseNode(block); ok {
			info = n.ACL
		}
	})
	if err != nil {
		return nil, err
	}
	if info == nil {
		info = acl.Parse(p, "")
	}
	return info, nil
}

const infoBatch = 120

// Raw returns the unparsed block (get + getace + stat) for diagnostics.
func (c *Client) Raw(ctx context.Context, p string) (string, error) {
	script := preamble + nodeBlock(runner.ShellQuote(p)) + "exit 0\n"
	var out string
	err := c.Run.Stream(ctx, script, func(block string) {
		out = block
	})
	return out, err
}

// InfoMany reads the ACLs of many paths using batched shell calls.
func (c *Client) InfoMany(ctx context.Context, paths []string) (map[string]*acl.Info, error) {
	out := make(map[string]*acl.Info, len(paths))
	for start := 0; start < len(paths); start += infoBatch {
		end := start + infoBatch
		if end > len(paths) {
			end = len(paths)
		}
		batch := paths[start:end]
		var b strings.Builder
		b.WriteString(preamble)
		for i, p := range batch {
			fmt.Fprintf(&b, "printf '@@NODE %%d\\n' %d\nprintf 'PATH %%s\\n' %s\n", i, runner.ShellQuote(p))
			q := runner.ShellQuote(p)
			b.WriteString("\"$ACL\" -get " + q + " 2>&1\n")
			b.WriteString("printf '@@GETACE\\n'\n")
			b.WriteString("\"$ACL\" -getace " + q + " 2>&1\n")
			b.WriteString("printf '@@STAT\\n'\n")
			b.WriteString("stat -c '%u %g' " + q + " 2>/dev/null\n")
			b.WriteString("printf '@@END\\n'\n")
		}
		b.WriteString("exit 0\n")
		err := c.Run.Stream(ctx, b.String(), func(block string) {
			lines := strings.SplitN(block, "\n", 3)
			if len(lines) < 3 {
				return
			}
			p := strings.TrimSpace(strings.TrimPrefix(lines[1], "PATH"))
			out[p] = parseInfoBody(p, lines[2])
		})
		if err != nil {
			return out, err
		}
	}
	return out, nil
}

// Principal identifies a user or group by name.
type Principal struct {
	Kind string `json:"kind"` // user | group
	Name string `json:"name"`
}

// Resolved is the result of looking a principal up on the NAS.
type Resolved struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Exists bool   `json:"exists"`
	ID     int    `json:"id,omitempty"` // uid for users, gid for groups
}

// PrincipalInfo is one user or group known to the NAS.
type PrincipalInfo struct {
	Kind   string `json:"kind"` // user | group
	Name   string `json:"name"`
	ID     int    `json:"id,omitempty"`
	Origin string `json:"origin"` // local | domain
}

// Principals lists local accounts (/etc/passwd, /etc/group) separately from
// domain accounts (winbind via wbinfo; getent as fallback). Used to fill the
// editor's account picker.
func (c *Client) Principals(ctx context.Context) ([]PrincipalInfo, error) {
	script := preamble + `printf '@@NODE principals\n'
# domain (NetBIOS) name for DOMAIN\user formatting
DOM=$(awk -F= '/^[[:space:]]*workgroup[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' /etc/samba/smb.conf 2>/dev/null)
printf 'DOM\t%s\n' "$DOM"
# local accounts first
awk -F: '$3 >= 1000 {printf "UL\t%s\t%s\n", $1, $3}' /etc/passwd 2>/dev/null
awk -F: '$3 >= 100 {printf "GL\t%s\t%s\n", $1, $3}' /etc/group 2>/dev/null
# ad/domain accounts
if command -v wbinfo >/dev/null 2>&1; then
  wbinfo -u 2>/dev/null | while IFS= read -r n; do [ -n "$n" ] && printf 'UD\t%s\n' "$n"; done
  wbinfo -g 2>/dev/null | while IFS= read -r n; do [ -n "$n" ] && printf 'GD\t%s\n' "$n"; done
fi
# fallback / supplement: NSS view (winbind-backed on DSM)
if command -v getent >/dev/null 2>&1; then
  getent passwd 2>/dev/null | awk -F: '$3 >= 1000 {printf "UA\t%s\t%s\n", $1, $3}'
  getent group 2>/dev/null | awk -F: '$3 >= 100 {printf "GA\t%s\t%s\n", $1, $3}'
fi
printf '@@RC 0\n'
printf '@@END\n'
exit 0
`
	seen := map[string]bool{}
	out := []PrincipalInfo{}
	domain := ""
	err := c.Run.Stream(ctx, script, func(block string) {
		lines := strings.Split(block, "\n")
		if len(lines) > 0 && strings.HasPrefix(lines[0], "@@NODE") {
			lines = lines[1:]
		}
		// local first pass is not guaranteed to precede domain, so collect then classify
		var rows [][]string
		for _, line := range lines {
			f := strings.Split(strings.TrimRight(line, "\r"), "\t")
			if len(f) >= 2 && f[0] == "DOM" {
				domain = strings.TrimSpace(f[1])
				continue
			}
			if len(f) < 2 {
				continue
			}
			rows = append(rows, f)
		}
		localNames := map[string]bool{}
		for _, f := range rows {
			if (f[0] == "UL" || f[0] == "GL") && len(f) >= 2 {
				localNames[f[1]] = true
			}
		}
		for _, f := range rows {
			code := f[0]
			kind := "user"
			if code == "GL" || code == "GD" || code == "GA" {
				kind = "group"
			}
			name := strings.TrimSpace(f[1])
			if name == "" {
				continue
			}
			id := 0
			if len(f) >= 3 {
				id = atoi(f[2])
			}
			origin := "local"
			switch code {
			case "UD", "GD":
				origin = "domain"
			case "UA", "GA":
				if localNames[name] {
					continue // already listed as a local account
				}
				origin = "domain"
			}
			if origin == "domain" && !strings.Contains(name, "\\") && domain != "" {
				name = domain + "\\" + name
			}
			key := origin + ":" + kind + ":" + strings.ToLower(name)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, PrincipalInfo{Kind: kind, Name: name, ID: id, Origin: origin})
		}
	})
	sort.Slice(out, func(i, j int) bool {
		if out[i].Origin != out[j].Origin {
			return out[i].Origin < out[j].Origin
		}
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, err
}

// Resolve looks up the numeric ids of users and groups, so imports can check
// that a name still maps to the same principal.
func (c *Client) Resolve(ctx context.Context, principals []Principal) ([]Resolved, error) {
	out := make([]Resolved, len(principals))
	if len(principals) == 0 {
		return out, nil
	}
	var b strings.Builder
	b.WriteString(preamble)
	b.WriteString("printf '@@NODE result\\n'\n")
	for i, p := range principals {
		q := runner.ShellQuote(p.Name)
		if p.Kind == "group" {
			fmt.Fprintf(&b, "g=$(getent group %s 2>/dev/null | cut -d: -f3)\n", q)
			fmt.Fprintf(&b, "[ -z \"$g\" ] && g=$(awk -F: -v n=%s '$1==n{print $3; exit}' /etc/group 2>/dev/null)\n", q)
			fmt.Fprintf(&b, "printf 'G\\t%%s\\t%%s\\n' %d \"$g\"\n", i)
		} else {
			fmt.Fprintf(&b, "u=$(id -u %s 2>/dev/null)\n", q)
			fmt.Fprintf(&b, "printf 'U\\t%%s\\t%%s\\n' %d \"$u\"\n", i)
		}
		out[i] = Resolved{Kind: p.Kind, Name: p.Name}
		if p.Kind != "group" {
			out[i].Kind = "user"
		}
	}
	b.WriteString("printf '@@RC 0\\n'\nprintf '@@END\\n'\nexit 0\n")
	err := c.Run.Stream(ctx, b.String(), func(block string) {
		for _, line := range strings.Split(block, "\n")[1:] {
			f := strings.Split(strings.TrimRight(line, "\r"), "\t")
			if len(f) < 3 || !isNumeric(f[1]) || !isNumeric(f[2]) {
				continue
			}
			idx := atoi(f[1])
			if idx < 0 || idx >= len(out) {
				continue
			}
			out[idx].ID = atoi(f[2])
			out[idx].Exists = true
		}
	})
	return out, err
}

func isNumeric(s string) bool {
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

// Apply runs synoacltool commands one by one and reports each result.
func (c *Client) Apply(ctx context.Context, cmds []string) ([]ExecResult, error) {
	if len(cmds) == 0 {
		return nil, nil
	}
	var b strings.Builder
	b.WriteString("export PATH=/usr/syno/bin:/usr/syno/sbin:$PATH\n")
	for i, cmd := range cmds {
		fmt.Fprintf(&b, "printf '@@NODE %%d\\n' %d\n%s 2>&1\nprintf '@@RC %%d\\n' $?\nprintf '@@END\\n'\n", i, cmd)
	}
	b.WriteString("exit 0\n")
	results := make([]ExecResult, len(cmds))
	for i := range cmds {
		results[i] = ExecResult{Command: cmds[i]}
	}
	var parseErr error
	err := c.Run.Stream(ctx, b.String(), func(block string) {
		lines := strings.Split(block, "\n")
		idx := -1
		fmt.Sscanf(strings.TrimPrefix(lines[0], "@@NODE"), "%d", &idx)
		if idx < 0 || idx >= len(results) {
			return
		}
		rc := 0
		var out []string
		for _, l := range lines[1:] {
			if strings.HasPrefix(l, "@@RC ") {
				rc, _ = strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(l, "@@RC ")))
				continue
			}
			out = append(out, l)
		}
		results[idx].Output = strings.TrimSpace(strings.Join(out, "\n"))
		results[idx].OK = rc == 0
		if rc != 0 && parseErr == nil {
			parseErr = fmt.Errorf("%s 执行失败 (exit %d)", results[idx].Command, rc)
		}
	})
	if err != nil {
		return results, err
	}
	return results, parseErr
}

func sortNodes(nodes []Node) {
	sort.Slice(nodes, func(i, j int) bool {
		return strings.ToLower(nodes[i].Name) < strings.ToLower(nodes[j].Name)
	})
}

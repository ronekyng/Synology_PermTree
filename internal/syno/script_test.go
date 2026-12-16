package syno

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// bashPath converts a Windows path into the /c/... form MSYS bash understands.
func bashPath(p string) string {
	p = filepath.ToSlash(p)
	if len(p) > 1 && p[1] == ':' {
		return "/" + strings.ToLower(p[:1]) + p[2:]
	}
	return p
}

const fakeACL = `
synoacltool() {
  case "$2" in
    *denied*) echo "(synoacltool) permission denied" >&2; return 1 ;;
  esac
  printf 'ACL version: 1\n'
  printf 'Archive: has_ACL,is_support_ACL\n'
  printf 'Owner: [alice(user)]\n'
  printf -- '---------------------\n'
  if [ "$1" = "-getace" ]; then
    printf '[0] user:1024:allow:rwxpdDaARWcCo:fd-- (level:0)\n'
    printf '[1] group:100:allow:r-x---a-R-c--:fd-- (level:1)\n'
  else
    printf '[0] user:alice:allow:rwxpdDaARWcCo:fd-- (level:0)\n'
    printf '[1] group:users:allow:r-x---a-R-c--:fd-- (level:1)\n'
  fi
}
export -f synoacltool
`

func runBash(t *testing.T, script string) string {
	t.Helper()
	bash := ""
	for _, c := range []string{
		`C:\Program Files\Git\bin\bash.exe`,
		`C:\Program Files\Git\usr\bin\bash.exe`,
		"/bin/bash",
		"/usr/bin/bash",
	} {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			bash = c
			break
		}
	}
	if bash == "" {
		if p, err := exec.LookPath("bash"); err == nil && !strings.Contains(strings.ToLower(p), "system32") {
			bash = p
		}
	}
	if bash == "" {
		t.Skip("bash not available")
	}
	out, err := exec.Command(bash, "-c", fakeACL+script).CombinedOutput()
	if err != nil {
		t.Fatalf("script failed: %v\n%s", err, out)
	}
	return string(out)
}

// collectNodes parses the "@@NODE .../@@END" blocks produced by the scripts.
func collectNodes(t *testing.T, out string) []Node {
	t.Helper()
	var nodes []Node
	for _, chunk := range strings.Split(out, "@@END") {
		chunk = strings.TrimSpace(chunk)
		if chunk == "" {
			continue
		}
		if n, ok := parseNode(chunk); ok {
			nodes = append(nodes, n)
		}
	}
	return nodes
}

func TestTreeScriptListsChildren(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "a", "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "c"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "@eaDir"), 0o755); err != nil {
		t.Fatal(err)
	}

	out := runBash(t, preamble+treeScript(bashPath(dir), 1, 0, 1))
	nodes := collectNodes(t, out)
	if len(nodes) != 2 {
		t.Fatalf("expected 2 direct children, got %d:\n%s", len(nodes), out)
	}
	for _, n := range nodes {
		if n.ACL == nil || len(n.ACL.Entries) != 2 {
			t.Fatalf("node %s has no parsed ACL: %+v", n.Path, n.ACL)
		}
		if n.ACL.Owner != "alice" {
			t.Fatalf("node %s owner = %q", n.Path, n.ACL.Owner)
		}
		if len(n.ACL.Explicit()) != 1 || len(n.ACL.Inherited()) != 1 {
			t.Fatalf("node %s level split wrong", n.Path)
		}
		if n.ACL.Entries[0].ID != 1024 || n.ACL.Entries[1].ID != 100 {
			t.Fatalf("node %s ids not merged from -getace: %+v", n.Path, n.ACL.Entries)
		}
		if n.ACL.OwnerID == 0 && n.ACL.OwnerGID == 0 {
			t.Fatalf("node %s owner uid/gid missing", n.Path)
		}
	}
}

func TestTreeScriptKeepsSpacesInNames(t *testing.T) {
	dir := t.TempDir()
	name := "共享 文件夹 #1"
	if err := os.MkdirAll(filepath.Join(dir, name), 0o755); err != nil {
		t.Fatal(err)
	}
	out := runBash(t, preamble+treeScript(bashPath(dir), 1, 0, 1))
	nodes := collectNodes(t, out)
	if len(nodes) != 1 {
		t.Fatalf("expected 1 child, got %d:\n%s", len(nodes), out)
	}
	if nodes[0].Name != name {
		t.Fatalf("name mangled: %q", nodes[0].Name)
	}
}

func TestTreeScriptReportsPermissionDenied(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "denied"), 0o755); err != nil {
		t.Fatal(err)
	}
	out := runBash(t, preamble+treeScript(bashPath(dir), 1, 0, 1))
	nodes := collectNodes(t, out)
	if len(nodes) != 1 {
		t.Fatalf("expected 1 node, got %d:\n%s", len(nodes), out)
	}
	if nodes[0].ACL.Error == "" {
		t.Fatalf("expected an error message, got %+v", nodes[0].ACL)
	}
}

package runner

import (
	"crypto/ed25519"
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestScanBlocks(t *testing.T) {
	cases := []struct {
		name  string
		input string
		want  []string
	}{
		{
			name:  "single block",
			input: "@@NODE /volume1/share\nbody\n@@END\n",
			want:  []string{"@@NODE /volume1/share\nbody"},
		},
		{
			name:  "multiple blocks with noise between",
			input: "noise\n@@NODE a\n1\n@@END\nmore noise\n@@NODE b\n2\n@@END\n",
			want:  []string{"@@NODE a\n1", "@@NODE b\n2"},
		},
		{
			name:  "crlf line endings are trimmed",
			input: "@@NODE a\r\nx\r\n@@END\r\n",
			want:  []string{"@@NODE a\nx"},
		},
		{
			name:  "empty @@NODE body",
			input: "@@NODE a\n@@END\n",
			want:  []string{"@@NODE a"},
		},
		{
			name:  "stray @@END without @@NODE is ignored",
			input: "@@END\n@@NODE a\n1\n@@END\n",
			want:  []string{"@@NODE a\n1"},
		},
		{
			name:  "truncated trailing block (process killed) is still delivered",
			input: "@@NODE a\n1\n@@END\n@@NODE b\n2\n",
			want:  []string{"@@NODE a\n1", "@@NODE b\n2"},
		},
		{
			name:  "an unterminated block is dropped when a new @@NODE starts",
			input: "@@NODE a\n1\n@@NODE b\n2\n",
			want:  []string{"@@NODE b\n2"},
		},
		{
			name:  "body containing @@END-prefixed-looking lines stays inside",
			input: "@@NODE a\n@@ENDED extra\n@@END\n",
			want:  []string{"@@NODE a\n@@ENDED extra"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			if err := scanBlocks(strings.NewReader(tc.input), func(b string) {
				got = append(got, b)
			}); err != nil {
				t.Fatalf("scanBlocks: %v", err)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("got %d blocks %q, want %d %q", len(got), got, len(tc.want), tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Errorf("block %d = %q, want %q", i, got[i], tc.want[i])
				}
			}
		})
	}
}

func TestScanBlocksLongLine(t *testing.T) {
	// Exceeds bufio's default 64KB buffer; the scanner must be configured to
	// handle it (limit is 8MB).
	long := strings.Repeat("x", 512*1024)
	input := "@@NODE a\n" + long + "\n@@END\n"
	var got string
	if err := scanBlocks(strings.NewReader(input), func(b string) { got = b }); err != nil {
		t.Fatalf("scanBlocks: %v", err)
	}
	if !strings.Contains(got, long) {
		t.Fatal("long line was truncated")
	}
}

func TestShellQuote(t *testing.T) {
	cases := []struct{ in, want string }{
		{"/volume1/share", "'/volume1/share'"},
		{"it's", `'it'\''s'`},
		{"a;b|c&d<e>f`g$h", `'a;b|c&d<e>f` + "`" + `g$h'`},
		{"", "''"},
	}
	for _, tc := range cases {
		if got := ShellQuote(tc.in); got != tc.want {
			t.Errorf("ShellQuote(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func newHostKey(t *testing.T) (ssh.PublicKey, string) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	pub, err := ssh.NewPublicKey(priv.Public())
	if err != nil {
		t.Fatalf("new public key: %v", err)
	}
	return pub, ssh.FingerprintSHA256(pub)
}

func TestKnownHostsCallbackTOFU(t *testing.T) {
	key1, fp1 := newHostKey(t)
	key2, fp2 := newHostKey(t)

	dir := t.TempDir()
	path := filepath.Join(dir, "known_hosts")

	cb, err := knownHostsCallback(path)
	if err != nil {
		t.Fatalf("knownHostsCallback: %v", err)
	}

	// First contact: accepted and recorded.
	if err := cb("192.168.1.10:22", nil, key1); err != nil {
		t.Fatalf("first connect should be accepted, got %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("pin file not written: %v", err)
	}
	if !strings.Contains(string(data), "192.168.1.10:22 "+key1.Type()+" ") {
		t.Errorf("pin file does not contain the recorded key:\n%s", data)
	}

	// Second contact with the same key: accepted.
	if err := cb("192.168.1.10:22", nil, key1); err != nil {
		t.Fatalf("pinned key rejected: %v", err)
	}

	// A different key for the same host: rejected (possible MITM).
	err = cb("192.168.1.10:22", nil, key2)
	if err == nil {
		t.Fatal("changed host key must be rejected")
	}
	if !strings.Contains(err.Error(), "192.168.1.10") {
		t.Errorf("error should name the host, got: %v", err)
	}

	// The pin file must not have been modified by the rejected attempt.
	data2, _ := os.ReadFile(path)
	if string(data2) != string(data) {
		t.Errorf("rejected attempt modified the pin file:\nbefore=%q\nafter=%q", data, data2)
	}

	// A different host in the same file: still first contact for it.
	if err := cb("192.168.1.20:22", nil, key1); err != nil {
		t.Fatalf("new host should be accepted: %v", err)
	}
	if !strings.Contains(fp1, "SHA256:") || !strings.Contains(fp2, "SHA256:") {
		t.Error("fingerprints should use the SHA256 format")
	}
}

func TestKnownHostsCallbackRejectsBadFile(t *testing.T) {
	// A directory in place of the pin file: reads fail, connection must fail.
	dir := t.TempDir()
	cb, err := knownHostsCallback(dir)
	if err != nil {
		t.Fatalf("knownHostsCallback: %v", err)
	}
	key, _ := newHostKey(t)
	if err := cb("host:22", nil, key); err == nil {
		t.Fatal("expected error when the pin file cannot be read")
	}

	if _, err := knownHostsCallback(""); err == nil {
		t.Fatal("empty path must be rejected")
	}
}

func TestSSHHostKeyPolicy(t *testing.T) {
	s := &SSH{Password: "secret", InsecureHostKey: true}
	if _, err := s.hostKeyCallback(); err == nil {
		t.Fatal("password auth + -insecure-hostkey must be refused")
	}

	s = &SSH{Password: "secret"}
	if _, err := s.hostKeyCallback(); err == nil {
		t.Fatal("password auth without pin file must be refused")
	}

	s = &SSH{InsecureHostKey: true} // key auth only
	cb, err := s.hostKeyCallback()
	if err != nil {
		t.Fatalf("key auth + opt-in should be allowed: %v", err)
	}
	if cb == nil {
		t.Fatal("callback should not be nil")
	}
}

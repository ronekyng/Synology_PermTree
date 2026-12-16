package acl

import (
	"strings"
	"testing"
)

func TestParseInherited(t *testing.T) {
	raw := "ACL version: 1\n" +
		"Archive: is_inherit,is_support_ACL\n" +
		"Owner: [sc-syncthing(user)]\n" +
		"---------------------\n" +
		"\t [0] user:adam:deny:rwxpdDaARWcCo:fd-- (level:1)\n" +
		"\t [1] group:administrators:allow:rwxpdDaARWc--:fd-- (level:1)\n" +
		"\t [2] group:office:allow:r-x---a-R-c--:---n (level:2)\n"
	info := Parse("/volume1/x", raw)
	if !info.Support {
		t.Fatal("expected ACL support")
	}
	if !info.Inheriting {
		t.Fatal("expected inheritance flag")
	}
	if info.Owner != "sc-syncthing" || info.OwnerKind != "user" {
		t.Fatalf("owner parsed as %q/%q", info.Owner, info.OwnerKind)
	}
	if len(info.Entries) != 3 {
		t.Fatalf("expected 3 entries, got %d", len(info.Entries))
	}
	if info.Entries[0].Level != 1 || info.Entries[0].Allow {
		t.Fatalf("first entry wrong: %+v", info.Entries[0])
	}
	if info.Entries[2].Level != 2 || info.Entries[2].Inherit != "---n" {
		t.Fatalf("third entry wrong: %+v", info.Entries[2])
	}
	if len(info.Explicit()) != 0 || len(info.Inherited()) != 3 {
		t.Fatal("level split wrong")
	}
}

func TestParseExplicitAndEveryone(t *testing.T) {
	raw := "ACL version: 1\n" +
		"Archive: has_ACL,is_support_ACL\n" +
		"Owner: [alice(user)]\n" +
		"---------------------\n" +
		"[0] user:alice:allow:rwxpdDaARWcCo:fd-- (level:0)\n" +
		"[1] everyone::allow:r-x---a-R-c--:---n (level: 0)\n"
	info := Parse("/volume1/y", raw)
	if info.Inheriting {
		t.Fatal("should not be inheriting")
	}
	if len(info.Explicit()) != 2 {
		t.Fatalf("expected 2 explicit entries, got %d", len(info.Explicit()))
	}
	if info.Entries[1].Name != "" || info.Entries[1].Kind != "everyone" {
		t.Fatalf("everyone entry wrong: %+v", info.Entries[1])
	}
	if got := info.Entries[1].Spec(); got != "everyone::allow:r-x---a-R-c--:---n" {
		t.Fatalf("spec roundtrip: %s", got)
	}
}

func TestParseAccessDeny(t *testing.T) {
	info := Parse("/volume1/secret", "(synoacltool.c, 596)Access deny\n")
	if info.ErrorCode != "denied" {
		t.Fatalf("errorCode = %q, want denied", info.ErrorCode)
	}
	if info.Error != "没有访问权限" {
		t.Fatalf("error = %q", info.Error)
	}
	if info.Support {
		t.Fatal("denied folder should not be marked as supported")
	}
	// raw line must not leak into the friendly message
	if strings.Contains(info.Error, "synoacltool.c") {
		t.Fatalf("error leaks raw output: %q", info.Error)
	}
}

func TestParseUnknownOutput(t *testing.T) {
	info := Parse("/volume1/x", "something unexpected happened\n")
	if info.ErrorCode != "unknown" || info.Error == "" {
		t.Fatalf("expected unknown error, got %+v", info)
	}
	if strings.Contains(info.Error, "something unexpected") {
		t.Fatalf("raw output leaked into error: %q", info.Error)
	}
}

func TestParseLinuxMode(t *testing.T) {
	info := Parse("/volume1/z", "(synoacltool.c, 359)It's Linux mode\n")
	if info.Support {
		t.Fatal("linux mode should not support ACL")
	}
	if info.Error == "" {
		t.Fatal("expected an error message")
	}
}

func TestParseOwnerNotFound(t *testing.T) {
	raw := "ACL version: 1\nArchive: is_inherit,is_support_ACL\nOwner: (user) not found\n---------------------\n"
	info := Parse("/volume1/z", raw)
	if !info.OwnerUnknown {
		t.Fatal("expected unknown owner")
	}
}

func TestNormalize(t *testing.T) {
	if got := NormalizePerms("rwxp--aARWc--"); got != "rwxp--aARWc--" {
		t.Fatalf("perm passthrough: %q", got)
	}
	if got := NormalizePerms("r"); got != "r------------" {
		t.Fatalf("perm pad: %q", got)
	}
	if got := NormalizePerms("rwxp--aARWc--o"); got != "rwxp--aARWc--" {
		t.Fatalf("perm truncate: %q", got)
	}
	if got := NormalizeInherit("fd"); got != "fd--" {
		t.Fatalf("inherit pad: %q", got)
	}
	if got := NormalizeInherit("---n"); got != "---n" {
		t.Fatalf("inherit passthrough: %q", got)
	}
}

func TestDiffExplicit(t *testing.T) {
	before := []Entry{{Kind: "user", Name: "a", Allow: true, Perms: "rwxpdDaARWcCo", Inherit: "fd--"}}
	after := []Entry{
		{Kind: "user", Name: "a", Allow: true, Perms: "r-x---a-R-c--", Inherit: "fd--"},
		{Kind: "group", Name: "b", Allow: true, Perms: "r-x---a-R-c--", Inherit: "fd--"},
	}
	diffs := DiffExplicit(before, after)
	if len(diffs) != 2 {
		t.Fatalf("expected 2 diffs, got %d", len(diffs))
	}
	if diffs[0].Kind != "changed" || diffs[1].Kind != "added" {
		t.Fatalf("unexpected diff kinds: %+v", diffs)
	}
}

func TestParseIDs(t *testing.T) {
	raw := "ACL version: 1\n" +
		"Archive: has_ACL,is_support_ACL\n" +
		"Owner: [alice(user)]\n---------------------\n" +
		"[0] group:101:allow:rwxpdDaARWc--:fd-- (level:0)\n" +
		"[1] user:1029:allow:rwxpdDaARWc--:fd-- (level:0)\n" +
		"[2] user:1034:allow:r-x---a-R-c--:fd-- (level:1)\n" +
		"[3] everyone::allow:r-x---a-R-c--:---n (level:1)\n"
	ids := ParseIDs(raw)
	if len(ids) != 3 || ids[0] != 101 || ids[1] != 1029 || ids[2] != 1034 {
		t.Fatalf("ids = %v", ids)
	}
	info := Parse("/volume1/x", "ACL version: 1\nArchive: has_ACL,is_support_ACL\nOwner: [alice(user)]\n---\n"+
		"[0] group:administrators:allow:rwxpdDaARWc--:fd-- (level:0)\n"+
		"[1] user:bob:allow:r-x---a-R-c--:fd-- (level:1)\n")
	info.ApplyIDs(ids)
	if info.Entries[0].ID != 101 || info.Entries[1].ID != 1029 {
		t.Fatalf("ApplyIDs failed: %+v", info.Entries)
	}
	// IDs must not affect equality
	a := Entry{Kind: "user", Name: "bob", Allow: true, Perms: "r-x---a-R-c--", Inherit: "fd--", ID: 1}
	b := a
	b.ID = 2
	if !a.Same(b) {
		t.Fatal("ID must be ignored by Same")
	}
}

func TestPresetLengths(t *testing.T) {
	for _, p := range Presets {
		if len(p.Perms) != len(PermOrder) {
			t.Errorf("preset %s has %d perm chars, want %d", p.ID, len(p.Perms), len(PermOrder))
		}
		if len(p.Inherit) != 4 {
			t.Errorf("preset %s has inherit %q", p.ID, p.Inherit)
		}
	}
}

package server

import (
	"context"
	"fmt"
	"testing"

	"permtree/internal/acl"
	"permtree/internal/syno"
)

// fakeBackend serves canned ACL infos so BuildPlan can be tested without a NAS.
type fakeBackend struct {
	infos map[string]*acl.Info
}

func (f *fakeBackend) Shares(context.Context) ([]syno.Share, error) { return nil, nil }
func (f *fakeBackend) Children(context.Context, string) ([]syno.Node, error) {
	return nil, nil
}
func (f *fakeBackend) Scan(context.Context, string, int, int, func(syno.Node) error) error {
	return nil
}
func (f *fakeBackend) Dirs(_ context.Context, root string, _ int, _ int) ([]string, error) {
	return []string{root}, nil
}
func (f *fakeBackend) Apply(context.Context, []string) ([]syno.ExecResult, error) {
	return nil, nil
}
func (f *fakeBackend) Info(_ context.Context, p string) (*acl.Info, error) {
	if i, ok := f.infos[p]; ok {
		return i, nil
	}
	return &acl.Info{Path: p, Support: true}, nil
}
func (f *fakeBackend) InfoMany(_ context.Context, paths []string) (map[string]*acl.Info, error) {
	out := make(map[string]*acl.Info, len(paths))
	for _, p := range paths {
		out[p] = f.infos[p]
		if out[p] == nil {
			out[p] = &acl.Info{Path: p, Support: true}
		}
	}
	return out, nil
}

var (
	bobEntry   = acl.Entry{Kind: "user", Name: "bob", Allow: true, Perms: "rwxp--aARWc--", Inherit: "fd--"}
	aliceEntry = acl.Entry{Kind: "group", Name: "devs", Allow: true, Perms: "r-x---a-R-c--", Inherit: "fd--"}
)

// wantSpec is the synoacltool argument for a golden command.
func wantSpec(e acl.Entry) string { return e.Spec() }

func TestBuildPlanReplaceModeGolden(t *testing.T) {
	be := &fakeBackend{}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets: []string{"/volume1/share"},
		Mode:    "replace",
		Entries: []acl.Entry{bobEntry},
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	want := []string{
		"synoacltool -del '/volume1/share'",
		"synoacltool -add '/volume1/share' '" + wantSpec(bobEntry) + "'",
	}
	if len(plan.Commands) != len(want) {
		t.Fatalf("commands = %v, want %v", plan.Commands, want)
	}
	for i := range want {
		if plan.Commands[i] != want[i] {
			t.Errorf("command %d = %q, want %q", i, plan.Commands[i], want[i])
		}
	}
}

func TestBuildPlanMergeModeGolden(t *testing.T) {
	// The folder currently only has alice's entry; merging in bob must keep
	// alice and add exactly one command for bob.
	be := &fakeBackend{infos: map[string]*acl.Info{
		"/volume1/share": {Path: "/volume1/share", Support: true, Entries: []acl.Entry{aliceEntry}},
	}}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets: []string{"/volume1/share"},
		Mode:    "merge",
		Entries: []acl.Entry{bobEntry},
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	// merge keeps the existing entry that is not being touched, adds the new one
	want := []string{
		"synoacltool -add '/volume1/share' '" + wantSpec(bobEntry) + "'",
	}
	if len(plan.Commands) != len(want) {
		t.Fatalf("commands = %v, want %v", plan.Commands, want)
	}
	if plan.Commands[0] != want[0] {
		t.Errorf("command = %q, want %q", plan.Commands[0], want[0])
	}
}

func TestBuildPlanClearAllAndFixInheritGolden(t *testing.T) {
	be := &fakeBackend{}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets:    []string{"/volume1/share"},
		Mode:       "none",
		ClearAll:   true,
		FixInherit: true,
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	want := []string{
		"synoacltool -del '/volume1/share'",
		"synoacltool -set-archive '/volume1/share' is_inherit",
		"synoacltool -enforce-inherit '/volume1/share'",
	}
	for i := range want {
		if i >= len(plan.Commands) || plan.Commands[i] != want[i] {
			t.Fatalf("commands = %v, want %v", plan.Commands, want)
		}
	}
}

func TestBuildPlanOwnerChangeGolden(t *testing.T) {
	be := &fakeBackend{}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets: []string{"/volume1/share"},
		Mode:    "none",
		Owner:   &OwnerChange{Kind: "group", Name: "admins"},
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	want := "synoacltool -set-owner '/volume1/share' group 'admins'"
	if len(plan.Commands) != 1 || plan.Commands[0] != want {
		t.Fatalf("commands = %v, want [%s]", plan.Commands, want)
	}
}

func TestBuildPlanNoChangeSkips(t *testing.T) {
	be := &fakeBackend{infos: map[string]*acl.Info{
		"/volume1/share": {Path: "/volume1/share", Support: true, Entries: []acl.Entry{bobEntry}},
	}}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets: []string{"/volume1/share"},
		Mode:    "merge",
		Entries: []acl.Entry{bobEntry},
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	if len(plan.Commands) != 0 {
		t.Errorf("unchanged ACL should produce no commands, got %v", plan.Commands)
	}
}

func TestBuildPlanRecursiveDedupes(t *testing.T) {
	be := &fakeBackend{}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Targets:   []string{"/volume1/share", "/volume1/share/"},
		Mode:      "none",
		Owner:     &OwnerChange{Kind: "user", Name: "bob"},
		Recursive: true,
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	if plan.Count != 1 {
		t.Errorf("duplicated target should be deduped, got count %d", plan.Count)
	}
}

func TestBuildPlanRejectsInvalidPaths(t *testing.T) {
	cases := []struct {
		name string
		req  PlanRequest
	}{
		{"bad target", PlanRequest{Targets: []string{"/volume1/share/../../etc"}}},
		{"bad source", PlanRequest{Targets: []string{"/volume1/share"}, Source: "/a\nb", Mode: "copy"}},
		{"bad patch path", PlanRequest{Patches: []Patch{{Path: "/volume1/share/../../etc"}}}},
		{"bad patch owner", PlanRequest{Patches: []Patch{{Path: "/volume1/share", Owner: &OwnerChange{Kind: "user", Name: "a:bad"}}}}},
		{"bad owner name", PlanRequest{Targets: []string{"/volume1/share"}, Mode: "none", Owner: &OwnerChange{Name: "x\ny"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := BuildPlan(context.Background(), &fakeBackend{}, tc.req); err == nil {
				t.Fatal("expected error for invalid path")
			}
		})
	}
}

func TestNormalizeEntriesCharset(t *testing.T) {
	bad := []string{
		"a:b",    // colon breaks the 5-part spec
		"a\nb",   // rejected later by the apply whitelist
		"a\rb",   // ditto
		"a\tb",   // ditto
		"a\x00b", // NUL
	}
	for _, name := range bad {
		_, err := normalizeEntries([]acl.Entry{{Kind: "user", Name: name, Perms: "r-x---a-R-c--", Inherit: "fd--"}})
		if err == nil {
			t.Errorf("normalizeEntries accepted hostile name %q", name)
		}
	}
	_, err := normalizeEntries([]acl.Entry{{Kind: "user", Name: "o'brien", Perms: "r-x---a-R-c--", Inherit: "fd--"}})
	if err != nil {
		t.Errorf("legitimate name rejected: %v", err)
	}
	_, err = normalizeEntries([]acl.Entry{{Kind: "everyone", Name: "", Perms: "r-x---a-R-c--", Inherit: "fd--"}})
	if err == nil {
		t.Error("kind must be user|group")
	}
}

func TestBuildPlanPatchGolden(t *testing.T) {
	be := &fakeBackend{}
	plan, err := BuildPlan(context.Background(), be, PlanRequest{
		Patches: []Patch{
			{Path: "/volume1/share/a", Mode: "replace", Entries: []acl.Entry{bobEntry}},
			{Path: "/volume1/share/b", Mode: "merge", Entries: []acl.Entry{aliceEntry}},
		},
	})
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}
	want := []string{
		"synoacltool -del '/volume1/share/a'",
		"synoacltool -add '/volume1/share/a' '" + wantSpec(bobEntry) + "'",
		"synoacltool -add '/volume1/share/b' '" + wantSpec(aliceEntry) + "'",
	}
	if fmt.Sprint(plan.Commands) != fmt.Sprint(want) {
		t.Fatalf("commands = %v, want %v", plan.Commands, want)
	}
}

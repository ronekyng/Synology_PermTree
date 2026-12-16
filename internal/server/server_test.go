package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestAuthorized(t *testing.T) {
	const tok = "sekret"

	newReq := func(url string, remote string, header string) *http.Request {
		r := httptest.NewRequest("POST", url, nil)
		r.RemoteAddr = remote
		if header != "" {
			r.Header.Set("X-Token", header)
		}
		return r
	}

	cases := []struct {
		name   string
		opt    Options
		url    string
		remote string
		header string
		want   bool
	}{
		// token set: all three channels
		{name: "header token", opt: Options{Token: tok}, url: "/api/plan", remote: "203.0.113.5:1", header: tok, want: true},
		{name: "query token", opt: Options{Token: tok}, url: "/api/plan?t=" + tok, remote: "203.0.113.5:1", want: true},
		{name: "wrong header", opt: Options{Token: tok}, url: "/api/plan", remote: "203.0.113.5:1", header: "nope", want: false},
		{name: "wrong query", opt: Options{Token: tok}, url: "/api/plan?t=nope", remote: "203.0.113.5:1", want: false},
		{name: "missing token from public IP", opt: Options{Token: tok}, url: "/api/plan", remote: "203.0.113.5:1", want: false},
		// token empty: source address decides
		{name: "no token loopback", opt: Options{}, url: "/api/env", remote: "127.0.0.1:5", want: true},
		{name: "no token private", opt: Options{}, url: "/api/env", remote: "192.168.1.50:5", want: true},
		{name: "no token public", opt: Options{}, url: "/api/env", remote: "203.0.113.5:1", want: false},
		{name: "no token unparseable", opt: Options{}, url: "/api/env", remote: "not-an-addr", want: false},
		// TrustGateway (CGI): source must be local, token (if configured) on top
		{name: "gateway loopback", opt: Options{TrustGateway: true}, url: "/api/apply", remote: "127.0.0.1:5", want: true},
		{name: "gateway private", opt: Options{TrustGateway: true}, url: "/api/apply", remote: "192.168.1.50:5", want: true},
		{name: "gateway public remote refused", opt: Options{TrustGateway: true}, url: "/api/apply", remote: "203.0.113.5:1", want: false},
		{name: "gateway token ok", opt: Options{TrustGateway: true, Token: tok}, url: "/api/apply", remote: "127.0.0.1:5", header: tok, want: true},
		{name: "gateway token missing", opt: Options{TrustGateway: true, Token: tok}, url: "/api/apply", remote: "127.0.0.1:5", want: false},
		{name: "gateway token wrong", opt: Options{TrustGateway: true, Token: tok}, url: "/api/apply", remote: "127.0.0.1:5", header: "nope", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := &server{opt: tc.opt}
			r := newReq(tc.url, tc.remote, tc.header)
			if got := s.authorized(r); got != tc.want {
				t.Fatalf("authorized = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestMiddlewareRejectsUnauthorized(t *testing.T) {
	srv := New(Options{Token: "sekret", Assets: fsMap()})
	r := httptest.NewRequest("POST", "/api/apply", strings.NewReader(`{"commands":[]}`))
	r.RemoteAddr = "203.0.113.5:1"
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
}

// fsMap returns a minimal asset filesystem for handler tests.
func fsMap() fstest.MapFS {
	return fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}}
}

func TestMiddlewareBodyLimit(t *testing.T) {
	// /api/* bodies larger than the cap must be rejected instead of being
	// buffered fully in memory.
	srv := New(Options{Assets: fsMap()})
	big := strings.NewReader(`{"paths":["` + strings.Repeat("a", 40<<20) + `"]}`)
	r := httptest.NewRequest("POST", "/api/infos", big)
	r.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, r)
	if w.Code == http.StatusOK {
		t.Fatalf("oversized body should not be accepted, got status %d", w.Code)
	}
}

func TestValidPath(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"/volume1/share", true},
		{"/a", true},
		{"", false},
		{"/", false},
		{"volume1/share", false},
		{"/volume1/share/../../etc", false},
		{"/a\x00b", false},
		{"/a\nb", false},
		{"/a\rb", false},
	}
	for _, tc := range cases {
		if got := validPath(tc.in); got != tc.want {
			t.Errorf("validPath(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestCmdReWhitelist(t *testing.T) {
	valid := []string{
		`synoacltool -add '/volume1/share' 'user:bob:allow:r-x---a-R-c--:fd--'`,
		`synoacltool -del '/volume1/share'`,
		`synoacltool -set-owner '/volume1/share' user 'bob'`,
		`synoacltool -enforce-inherit '/volume1/share'`,
		`synoacltool -set-archive '/volume1/share' is_inherit`,
		`synoacltool -del-archive '/volume1/share' is_inherit`,
		`synoacltool -add '/volume1/it's' 'user:o'\''brien:allow:r-x---a-R-c--:fd--'`,
	}
	for _, c := range valid {
		if !cmdRe.MatchString(c) {
			t.Errorf("cmdRe rejected a legitimate command: %s", c)
		}
	}

	invalid := []string{
		"",                                      // empty
		"synoacltool",                           // no verb/arg
		"synoacltool -unknown '/volume1/share'", // verb not whitelisted
		"rm -rf /",                              // not synoacltool
		"synoacltool -del '/a'; rm -rf /",       // shell separator ;
		"synoacltool -del '/a' & rm -rf /",      // shell separator &
		"synoacltool -del '/a' | cat /etc/passwd", // pipe
		"synoacltool -del '/a' > /tmp/x",          // redirect
		"synoacltool -del '/a' < /etc/passwd",     // redirect
		"synoacltool -del '/a'`touch /tmp/pwn`",   // backtick
		"synoacltool -del '/a'$(touch /tmp/pwn)",  // command substitution
		"synoacltool -del '/a'${x}",               // parameter expansion
		"synoacltool -del '/a'\nrm -rf /",         // newline
		"synoacltool -del '/a'\rrm -rf /",         // carriage return
	}
	for _, c := range invalid {
		if cmdRe.MatchString(c) {
			t.Errorf("cmdRe accepted a hostile command: %q", c)
		}
	}
}

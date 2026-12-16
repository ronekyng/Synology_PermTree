package cgi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func run(t *testing.T, env []string, body string, h http.Handler) string {
	t.Helper()
	var out bytes.Buffer
	if err := Serve(h, strings.NewReader(body), &out, env); err != nil {
		t.Fatalf("serve: %v", err)
	}
	return out.String()
}

func TestRouteParamBecomesPath(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{
			"path":   r.URL.Path,
			"query":  r.URL.RawQuery,
			"method": r.Method,
		})
	})
	out := run(t, []string{
		"REQUEST_METHOD=GET",
		"QUERY_STRING=route=%2Fapi%2Fchildren%3Fpath%3D%2Fvolume1%2Fshare%26x%3D1",
		"REMOTE_ADDR=127.0.0.1",
	}, "", h)

	if !strings.HasPrefix(out, "Status: 200 OK\r\n") {
		t.Fatalf("missing status line: %q", out)
	}
	if !strings.Contains(out, "Content-Type: application/json") {
		t.Fatalf("missing header: %q", out)
	}
	body := out[strings.Index(out, "\r\n\r\n")+4:]
	var got map[string]string
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatalf("body %q: %v", body, err)
	}
	if got["path"] != "/api/children" {
		t.Fatalf("path = %q", got["path"])
	}
	if got["query"] != "path=/volume1/share&x=1" {
		t.Fatalf("query = %q", got["query"])
	}
}

func TestPathInfoWins(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.URL.Path)
	})
	out := run(t, []string{
		"REQUEST_METHOD=GET",
		"PATH_INFO=/api/info",
		"QUERY_STRING=path=%2Fvolume1",
	}, "", h)
	if !strings.HasSuffix(out, "/api/info") {
		t.Fatalf("body = %q", out)
	}
}

func TestPostBodyAndHeaders(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusCreated)
		io.WriteString(w, r.Method+"|"+r.Header.Get("X-Token")+"|"+string(b))
	})
	body := `{"commands":["synoacltool -del /volume1/x"]}`
	out := run(t, []string{
		"REQUEST_METHOD=POST",
		"PATH_INFO=/api/apply",
		"CONTENT_TYPE=application/json",
		"CONTENT_LENGTH=" + itoa(len(body)),
		"HTTP_X_TOKEN=secret",
	}, body, h)

	if !strings.HasPrefix(out, "Status: 201 Created\r\n") {
		t.Fatalf("status: %q", out)
	}
	if !strings.Contains(out, "POST|secret|"+body) {
		t.Fatalf("body: %q", out)
	}
}

func TestFlusherIsAvailable(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := w.(http.Flusher); !ok {
			t.Error("handler cannot stream")
			return
		}
		io.WriteString(w, "chunk")
		w.(http.Flusher).Flush()
	})
	out := run(t, []string{"REQUEST_METHOD=GET", "PATH_INFO=/api/scan"}, "", h)
	if !strings.HasSuffix(out, "chunk") {
		t.Fatalf("out = %q", out)
	}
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

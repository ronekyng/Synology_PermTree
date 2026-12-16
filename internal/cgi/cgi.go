// Package cgi lets the PermTree HTTP handler run as a CGI program, so DSM's
// own web server (port 5000/5001) can serve the API without a second port.
package cgi

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Serve translates one CGI invocation into an http.Request and writes the
// response in CGI format. environ is normally os.Environ().
func Serve(h http.Handler, stdin io.Reader, stdout io.Writer, environ []string) error {
	env := map[string]string{}
	for _, kv := range environ {
		if i := strings.IndexByte(kv, '='); i > 0 {
			env[kv[:i]] = kv[i+1:]
		}
	}
	get := func(k string) string { return env[k] }

	method := get("REQUEST_METHOD")
	if method == "" {
		method = http.MethodGet
	}

	rawQuery := get("QUERY_STRING")
	var route string
	if q, err := url.ParseQuery(rawQuery); err == nil && q.Get("route") != "" {
		route = q.Get("route")
		q.Del("route")
		rawQuery = q.Encode()
	}

	// DSM's CGI setup does not always provide PATH_INFO, so the UI passes the
	// API path as ?route=... . PATH_INFO wins when it exists.
	path := get("PATH_INFO")
	if path == "" {
		path = route
	}
	if path == "" {
		path = get("SCRIPT_NAME")
	}
	if path == "" {
		path = "/"
	}
	if i := strings.IndexByte(path, '?'); i >= 0 {
		if rawQuery != "" {
			rawQuery += "&"
		}
		rawQuery += path[i+1:]
		path = path[:i]
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}

	var body io.Reader = http.NoBody
	if n := get("CONTENT_LENGTH"); n != "" {
		if size, err := strconv.ParseInt(n, 10, 64); err == nil && size > 0 {
			body = io.LimitReader(stdin, size)
		}
	}

	req := &http.Request{
		Method:     method,
		URL:        &url.URL{Path: path, RawQuery: rawQuery},
		Proto:      "HTTP/1.1",
		ProtoMajor: 1,
		ProtoMinor: 1,
		Header:     http.Header{},
		Body:       io.NopCloser(body),
		Host:       get("HTTP_HOST"),
		RemoteAddr: get("REMOTE_ADDR"),
		RequestURI: path,
	}
	if rawQuery != "" {
		req.RequestURI += "?" + rawQuery
	}
	if ct := get("CONTENT_TYPE"); ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	for k, v := range env {
		if strings.HasPrefix(k, "HTTP_") {
			name := strings.ReplaceAll(strings.TrimPrefix(k, "HTTP_"), "_", "-")
			req.Header.Set(name, v)
		}
	}

	w := &responseWriter{w: bufio.NewWriterSize(stdout, 32*1024)}
	h.ServeHTTP(w, req)
	return w.w.Flush()
}

type responseWriter struct {
	w      *bufio.Writer
	header http.Header
	wrote  bool
}

func (w *responseWriter) Header() http.Header {
	if w.header == nil {
		w.header = http.Header{}
	}
	return w.header
}

func (w *responseWriter) WriteHeader(code int) {
	if w.wrote {
		return
	}
	w.wrote = true
	text := http.StatusText(code)
	if text == "" {
		text = "Status"
	}
	fmt.Fprintf(w.w, "Status: %d %s\r\n", code, text)
	_ = w.header.Write(w.w)
	io.WriteString(w.w, "\r\n")
	_ = w.w.Flush()
}

func (w *responseWriter) Write(p []byte) (int, error) {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.w.Write(p)
	_ = w.w.Flush() // keep streaming responses (scan) flowing
	return n, err
}

// Flush implements http.Flusher so long responses can stream.
func (w *responseWriter) Flush() {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	_ = w.w.Flush()
}

package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io/fs"
	"log"
	"net"
	"net/http"
	"regexp"
	"runtime/debug"
	"strings"
	"time"

	"permtree/internal/acl"
	"permtree/internal/syno"
)

// Options configures the HTTP layer.
type Options struct {
	Backend  Backend
	Mode     string // local | ssh | demo
	Target   string
	ReadOnly bool
	Token    string
	Assets   fs.FS
	Version  string
	// TrustGateway is set when DSM's own web server fronts the handler (CGI):
	// the request is already authenticated by DSM.
	TrustGateway bool
}

type server struct {
	opt Options
}

// New builds the HTTP handler with authentication and panic recovery.
func New(opt Options) http.Handler {
	s := &server{opt: opt}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/env", s.handleEnv)
	mux.HandleFunc("GET /api/meta", s.handleMeta)
	mux.HandleFunc("GET /api/shares", s.handleShares)
	mux.HandleFunc("GET /api/children", s.handleChildren)
	mux.HandleFunc("GET /api/info", s.handleInfo)
	mux.HandleFunc("POST /api/infos", s.handleInfos)
	mux.HandleFunc("GET /api/raw", s.handleRaw)
	mux.HandleFunc("POST /api/resolve", s.handleResolve)
	mux.HandleFunc("GET /api/principals", s.handlePrincipals)
	mux.HandleFunc("POST /api/scan", s.handleScan)
	mux.HandleFunc("POST /api/plan", s.handlePlan)
	mux.HandleFunc("POST /api/apply", s.handleApply)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	static := http.FileServer(http.FS(opt.Assets))
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Always revalidate static assets so an upgraded binary never serves
		// a stale page from the browser cache.
		w.Header().Set("Cache-Control", "no-cache")
		static.ServeHTTP(w, r)
	}))
	return s.middleware(mux)
}

func (s *server) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("panic: %v\n%s", rec, debug.Stack())
				http.Error(w, "internal error", http.StatusInternalServerError)
			}
		}()
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			// Cap request bodies uniformly: JSON endpoints otherwise read the
			// whole body into memory before validating anything.
			r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
			w.Header().Set("Cache-Control", "no-store")
		}
		if strings.HasPrefix(r.URL.Path, "/api/") && !s.authorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "需要访问令牌", "code": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) authorized(r *http.Request) bool {
	if s.opt.TrustGateway {
		// CGI mode: DSM's web server already authenticated the user, but the
		// request must still originate from the NAS itself (its nginx proxy
		// connects from a local address). This keeps a misconfigured DSM
		// (exposed privilege / altered nginx rules) from turning the suite
		// into an unauthenticated ACL write endpoint.
		if !isLocalOrLAN(r) {
			return false
		}
		// A -token set in CGI mode is enforced on top of DSM's login.
		if s.opt.Token == "" {
			return true
		}
	}
	if s.opt.Token == "" {
		return isLocalOrLAN(r)
	}
	// Token channels: the X-Token header (used by the web UI) and the ?t=
	// query parameter (used by the initial deep link). No cookie channel:
	// cookie-based auth would create a CSRF surface on every endpoint.
	tok := r.Header.Get("X-Token")
	if tok == "" {
		tok = r.URL.Query().Get("t")
	}
	return subtle.ConstantTimeCompare([]byte(tok), []byte(s.opt.Token)) == 1
}

func isLocalOrLAN(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

func (s *server) handleEnv(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"mode":         s.opt.Mode,
		"target":       s.opt.Target,
		"readonly":     s.opt.ReadOnly,
		"authRequired": s.opt.Token != "",
		"version":      s.opt.Version,
	})
}

func (s *server) handleMeta(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"perms":     acl.PermTable,
		"presets":   acl.Presets,
		"permOrder": acl.PermOrder,
	})
}

func (s *server) handleShares(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	shares, err := s.opt.Backend.Shares(ctx)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": shares})
}

func (s *server) handleChildren(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimRight(r.URL.Query().Get("path"), "/")
	if !validPath(p) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效"})
		return
	}
	ctx, cancel := timeoutCtx(r, 5*time.Minute)
	defer cancel()
	nodes, err := s.opt.Backend.Children(ctx, p)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": p, "children": nodes})
}

func (s *server) handleInfo(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimRight(r.URL.Query().Get("path"), "/")
	if !validPath(p) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效"})
		return
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	info, err := s.opt.Backend.Info(ctx, p)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, info)
}

type infosRequest struct {
	Paths []string `json:"paths"`
}

func (s *server) handleInfos(w http.ResponseWriter, r *http.Request) {
	var req infosRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式错误"})
		return
	}
	if len(req.Paths) > 2000 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "一次最多查询 2000 个路径"})
		return
	}
	for _, p := range req.Paths {
		if !validPath(strings.TrimRight(p, "/")) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效: " + p})
			return
		}
	}
	ctx, cancel := timeoutCtx(r, 10*time.Minute)
	defer cancel()
	infos, err := s.opt.Backend.InfoMany(ctx, req.Paths)
	if err != nil && len(infos) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"infos": infos})
}

// rawProvider is implemented by backends that can return the unparsed
// synoacltool output (used by the /api/raw diagnostics endpoint).
type rawProvider interface {
	Raw(ctx context.Context, path string) (string, error)
}

func (s *server) handleRaw(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimRight(r.URL.Query().Get("path"), "/")
	if !validPath(p) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效"})
		return
	}
	rp, ok := s.opt.Backend.(rawProvider)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]any{"error": "当前后端不支持原始输出"})
		return
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	out, err := rp.Raw(ctx, p)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error(), "output": out})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": p, "output": out})
}

type resolveRequest struct {
	Principals []syno.Principal `json:"principals"`
}

// resolver is implemented by backends that can look up uids/gids by name.
type resolver interface {
	Resolve(ctx context.Context, principals []syno.Principal) ([]syno.Resolved, error)
}

func (s *server) handleResolve(w http.ResponseWriter, r *http.Request) {
	var req resolveRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式错误"})
		return
	}
	if len(req.Principals) > 2000 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "一次最多查询 2000 个主体"})
		return
	}
	for i := range req.Principals {
		req.Principals[i].Kind = strings.ToLower(strings.TrimSpace(req.Principals[i].Kind))
		req.Principals[i].Name = strings.TrimSpace(req.Principals[i].Name)
		if req.Principals[i].Name == "" || strings.ContainsAny(req.Principals[i].Name, "\x00\n\r") {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "主体名称无效"})
			return
		}
	}
	res, ok := s.opt.Backend.(resolver)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]any{"error": "当前后端不支持主体解析"})
		return
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	resolved, err := res.Resolve(ctx, req.Principals)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": resolved})
}

type principalsProvider interface {
	Principals(ctx context.Context) ([]syno.PrincipalInfo, error)
}

type groupList struct {
	Users  []syno.PrincipalInfo `json:"users"`
	Groups []syno.PrincipalInfo `json:"groups"`
}

func (s *server) handlePrincipals(w http.ResponseWriter, r *http.Request) {
	pp, ok := s.opt.Backend.(principalsProvider)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]any{"error": "当前后端不支持账户列表"})
		return
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	list, err := pp.Principals(ctx)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	resp := struct {
		Local  groupList `json:"local"`
		Domain groupList `json:"domain"`
	}{
		Local:  groupList{Users: []syno.PrincipalInfo{}, Groups: []syno.PrincipalInfo{}},
		Domain: groupList{Users: []syno.PrincipalInfo{}, Groups: []syno.PrincipalInfo{}},
	}
	for _, p := range list {
		target := &resp.Local
		if p.Origin == "domain" {
			target = &resp.Domain
		}
		if p.Kind == "group" {
			target.Groups = append(target.Groups, p)
		} else {
			target.Users = append(target.Users, p)
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

type scanRequest struct {
	Path  string `json:"path"`
	Depth int    `json:"depth"`
	Max   int    `json:"max"`
}

func (s *server) handleScan(w http.ResponseWriter, r *http.Request) {
	var req scanRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式错误"})
		return
	}
	req.Path = strings.TrimRight(req.Path, "/")
	if !validPath(req.Path) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效"})
		return
	}
	if req.Depth <= 0 || req.Depth > 64 {
		req.Depth = 64
	}
	if req.Max <= 0 || req.Max > 20000 {
		req.Max = 20000
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "服务器不支持流式输出"})
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	// timeoutCtx derives from r.Context(), so a client disconnect still
	// cancels the scan AND the backend stops after the deadline.
	ctx, cancel := timeoutCtx(r, 60*time.Minute)
	defer cancel()

	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	count, failed := 0, 0
	start := time.Now()
	err := s.opt.Backend.Scan(ctx, req.Path, req.Depth, req.Max, func(n syno.Node) error {
		if e := enc.Encode(map[string]any{"node": n}); e != nil {
			failed++
			return e
		}
		count++
		flusher.Flush()
		return nil
	})
	if err != nil {
		_ = enc.Encode(map[string]any{"error": err.Error()})
	}
	_ = enc.Encode(map[string]any{
		"done":      true,
		"count":     count,
		"elapsedMs": time.Since(start).Milliseconds(),
	})
	flusher.Flush()
}

func (s *server) handlePlan(w http.ResponseWriter, r *http.Request) {
	var req PlanRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式错误: " + err.Error()})
		return
	}
	for _, t := range req.Targets {
		if !validPath(strings.TrimRight(t, "/")) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "路径无效: " + t})
			return
		}
	}
	if req.Source != "" && !validPath(strings.TrimRight(req.Source, "/")) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "来源路径无效"})
		return
	}
	ctx, cancel := timeoutCtx(r, 10*time.Minute)
	defer cancel()
	plan, err := BuildPlan(ctx, s.opt.Backend, req)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

var cmdRe = regexp.MustCompile("^synoacltool -(add|del|set-owner|enforce-inherit|set-archive|del-archive) [^;&|<>`$\\n\\r]+$")

type applyRequest struct {
	Commands []string `json:"commands"`
}

func (s *server) handleApply(w http.ResponseWriter, r *http.Request) {
	if s.opt.ReadOnly {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "当前为只读模式（-readonly），不能修改权限"})
		return
	}
	var req applyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式错误"})
		return
	}
	if len(req.Commands) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "没有要执行的命令"})
		return
	}
	if len(req.Commands) > 20000 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "命令数量过多"})
		return
	}
	for _, c := range req.Commands {
		if !cmdRe.MatchString(c) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "拒绝执行非法命令: " + c})
			return
		}
	}
	ctx, cancel := timeoutCtx(r, 60*time.Minute)
	defer cancel()
	results, err := s.opt.Backend.Apply(ctx, req.Commands)
	failed := 0
	for _, res := range results {
		if !res.OK {
			failed++
		}
	}
	resp := map[string]any{"results": results, "failed": failed, "total": len(results)}
	if err != nil {
		resp["error"] = err.Error()
	}
	status := http.StatusOK
	if failed > 0 {
		status = http.StatusMultiStatus
	}
	writeJSON(w, status, resp)
}

func validPath(p string) bool {
	if len(p) < 2 || !strings.HasPrefix(p, "/") {
		return false
	}
	if strings.Contains(p, "..") || strings.ContainsAny(p, "\x00\n\r") {
		return false
	}
	return true
}

func timeoutCtx(r *http.Request, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), d)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

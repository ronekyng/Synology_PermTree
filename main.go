package main

import (
	"context"
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"permtree/internal/cgi"
	"permtree/internal/demo"
	"permtree/internal/runner"
	"permtree/internal/server"
	"permtree/internal/syno"
)

//go:embed all:web
var webEmbed embed.FS

// version is overridden at build time via -ldflags "-X main.version=...".
// The single source of truth is the VERSION file in the repository root;
// the build scripts read it and inject it here.
var version = "dev"

func main() {
	var (
		mode       = flag.String("mode", "", "运行模式: local | ssh | demo（默认自动判断）")
		sshTarget  = flag.String("ssh", "", "SSH 连接，例如 admin@192.168.1.10:22")
		sshKey     = flag.String("key", "", "SSH 私钥文件路径")
		sshPass    = flag.String("password", "", "SSH 密码（建议改用 -password-file 或环境变量 PERMTREE_PASSWORD）")
		passFile   = flag.String("password-file", "", "从文件读取 SSH 密码")
		knownHosts = flag.String("known-hosts", "", "SSH host key 指纹文件（默认 <数据目录>/known_hosts；首次连接自动记录主机指纹）")
		insecureHK = flag.Bool("insecure-hostkey", false, "跳过 SSH host key 校验（危险！仅密钥认证时允许，密码认证会拒绝连接）")
		listen     = flag.String("listen", "127.0.0.1:8099", "HTTP 监听地址（-cgi 模式下忽略）")
		token      = flag.String("token", "", "访问令牌（留空则不加验证，仅允许本机/内网访问）")
		data       = flag.String("data", "", "数据目录（放 token / readonly；默认自动识别套件的 var 目录）")
		readonly   = flag.Bool("readonly", false, "只读模式：禁止任何权限修改")
		openUI     = flag.Bool("open", true, "启动后自动打开浏览器")
		cgiMode    = flag.Bool("cgi", false, "以 CGI 方式运行（由 DSM 的 Web 服务器调用，不监听端口）")
		showVer    = flag.Bool("version", false, "显示版本号")
	)
	flag.Parse()

	if *showVer {
		fmt.Println("permtree", version)
		return
	}

	log.SetFlags(log.Ltime)
	log.SetPrefix("[permtree] ")

	m := strings.ToLower(strings.TrimSpace(*mode))
	if m == "" {
		switch {
		case localACLTool() != "":
			m = "local"
		case *sshTarget != "":
			m = "ssh"
		default:
			m = "demo"
		}
	}

	pass := *sshPass
	if pass == "" {
		pass = os.Getenv("PERMTREE_PASSWORD")
	}
	if pass == "" && *passFile != "" {
		if b, err := os.ReadFile(*passFile); err == nil {
			pass = strings.TrimRight(string(b), "\r\n")
		} else {
			log.Fatalf("无法读取密码文件 %s: %v", *passFile, err)
		}
	}

	// Package settings written by postinst live next to the binary:
	//   /var/packages/permtree/target/bin/permtree
	//   /var/packages/permtree/var/{token,readonly}
	dataDir := *data
	if dataDir == "" {
		if exe, err := os.Executable(); err == nil {
			cand := filepath.Join(filepath.Dir(exe), "..", "..", "var")
			if st, err := os.Stat(cand); err == nil && st.IsDir() {
				dataDir = cand
			}
		}
	}
	kh := *knownHosts
	if kh == "" {
		if dataDir != "" {
			kh = filepath.Join(dataDir, "known_hosts")
		} else if home, err := os.UserHomeDir(); err == nil {
			kh = filepath.Join(home, ".permtree", "known_hosts")
		}
	}

	var backend server.Backend
	switch m {
	case "local":
		tool := localACLTool()
		if tool == "" {
			log.Fatalf("本机没有找到 synoacltool，无法使用 local 模式（这个模式只能在群晖 NAS 上运行）")
		}
		log.Printf("本机模式，synoacltool = %s", tool)
		backend = &syno.Client{Run: runner.NewLocal(), Mode: "local"}
	case "ssh":
		addr, user := parseSSHTarget(*sshTarget)
		if addr == "" {
			log.Fatalf("请用 -ssh user@host:port 指定 NAS 地址")
		}
		r := &runner.SSH{Addr: addr, User: user, Password: pass, KeyPath: *sshKey, Timeout: 25 * time.Second,
			KnownHosts: kh, InsecureHostKey: *insecureHK}
		backend = &syno.Client{Run: r, Mode: "ssh"}
		log.Printf("SSH 模式，目标 %s", r.Target())
	case "demo":
		log.Printf("演示模式（内存假数据，不会连接 NAS）")
		backend = demo.New()
	default:
		log.Fatalf("未知模式 %q", m)
	}

	if dataDir != "" {
		if !*readonly {
			if b, err := os.ReadFile(filepath.Join(dataDir, "readonly")); err == nil && strings.TrimSpace(string(b)) == "1" {
				*readonly = true
			}
		}
		if *token == "" {
			if b, err := os.ReadFile(filepath.Join(dataDir, "token")); err == nil {
				*token = strings.TrimSpace(string(b))
			}
		}
	}

	if *token == "" {
		*token = os.Getenv("PERMTREE_TOKEN")
	}
	if *token == "" {
		log.Printf("提示: 未设置访问令牌，服务只接受本机/内网地址访问；需要跨网段访问请用 -token 设置。")
	}

	sub, err := fs.Sub(webEmbed, "web")
	if err != nil {
		log.Fatalf("加载前端资源失败: %v", err)
	}

	handler := server.New(server.Options{
		Backend:      backend,
		Mode:         m,
		Target:       describeTarget(m, *sshTarget),
		ReadOnly:     *readonly,
		Token:        *token,
		Assets:       sub,
		Version:      version,
		TrustGateway: *cgiMode,
	})

	if *cgiMode {
		// DSM's web server authenticated the request already; no listener, no port.
		if err := cgi.Serve(handler, os.Stdin, os.Stdout, os.Environ()); err != nil {
			log.Printf("CGI 请求失败: %v", err)
			os.Exit(1)
		}
		return
	}

	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		log.Fatalf("监听 %s 失败: %v", *listen, err)
	}

	srv := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	// Print the URL without the token (log files / process listings are a
	// leakage surface); only the browser receives the ?t= link.
	base := "http://" + displayAddr(ln.Addr().String()) + "/"
	url := base
	if *token != "" {
		url += "?t=" + *token
	}
	log.Printf("界面地址: %s", base)
	if *openUI {
		openBrowser(url)
	}

	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	select {
	case <-sig:
		log.Printf("正在退出…")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	case err := <-errCh:
		if err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP 服务退出: %v", err)
		}
	}
}

func describeTarget(mode, ssh string) string {
	switch mode {
	case "demo":
		return "演示数据"
	case "ssh":
		return ssh
	default:
		host, _ := os.Hostname()
		return host
	}
}

func localACLTool() string {
	for _, p := range []string{"/usr/syno/bin/synoacltool", "/usr/syno/sbin/synoacltool"} {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	if p, err := exec.LookPath("synoacltool"); err == nil {
		return p
	}
	return ""
}

func parseSSHTarget(s string) (addr, user string) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", ""
	}
	if i := strings.LastIndex(s, "@"); i >= 0 {
		user = s[:i]
		s = s[i+1:]
	}
	if user == "" {
		user = "admin"
	}
	if !strings.Contains(s, ":") {
		s += ":22"
	}
	return s, user
}

func displayAddr(addr string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	if host == "0.0.0.0" || host == "::" || host == "" {
		host = firstLANIP()
	}
	return net.JoinHostPort(host, port)
}

func firstLANIP() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "localhost"
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := ifc.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok {
				ip := ipn.IP.To4()
				if ip != nil && ip.IsPrivate() {
					return ip.String()
				}
			}
		}
	}
	return "localhost"
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		log.Printf("无法自动打开浏览器，请手动访问: %s", url)
	}
}

// Package runner executes POSIX shell snippets either locally (when the
// program runs on the NAS) or over SSH (when it runs on a workstation).
package runner

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// Runner runs shell scripts and streams back blocks delimited by
// "@@NODE ..." / "@@END" marker lines.
type Runner interface {
	Stream(ctx context.Context, script string, onBlock func(string)) error
	Close() error
	Target() string
}

// Collect runs a script and returns every block concatenated.
func Collect(ctx context.Context, r Runner, script string) (string, error) {
	var b strings.Builder
	err := r.Stream(ctx, script, func(block string) {
		b.WriteString(block)
		b.WriteByte('\n')
	})
	return b.String(), err
}

// ShellQuote quotes a string for a POSIX shell. It is the single quoting
// implementation used by the runner and by syno/server when building commands.
func ShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func scanBlocks(r io.Reader, cb func(string)) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 32*1024), 8*1024*1024)
	var cur []string
	in := false
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if strings.HasPrefix(line, "@@NODE") {
			cur = []string{line}
			in = true
			continue
		}
		if line == "@@END" {
			if in {
				cb(strings.Join(cur, "\n"))
			}
			in = false
			cur = cur[:0]
			continue
		}
		if in {
			cur = append(cur, line)
		}
	}
	if in && len(cur) > 0 {
		cb(strings.Join(cur, "\n"))
	}
	return sc.Err()
}

// Local executes scripts on the machine this program runs on (NAS mode).
type Local struct {
	Shell string
}

// NewLocal returns a Runner that runs commands through /bin/sh.
func NewLocal() *Local { return &Local{Shell: "/bin/sh"} }

func (l *Local) Target() string { return "local" }

func (l *Local) Close() error { return nil }

func (l *Local) Stream(ctx context.Context, script string, onBlock func(string)) error {
	sh := l.Shell
	if sh == "" {
		sh = "/bin/sh"
	}
	cmd := exec.CommandContext(ctx, sh, "-c", script)
	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw
	errCh := make(chan error, 1)
	go func() {
		err := cmd.Run()
		pw.CloseWithError(err)
		errCh <- err
	}()
	scanErr := scanBlocks(pr, onBlock)
	_, _ = io.Copy(io.Discard, pr)
	runErr := <-errCh
	if runErr != nil {
		return runErr
	}
	return scanErr
}

// SSH executes scripts through an SSH connection to the NAS.
type SSH struct {
	Addr     string
	User     string
	Password string
	KeyPath  string
	Timeout  time.Duration
	// KnownHosts is the path of the host key pin file. When set, the server
	// key must match a recorded fingerprint; the first connection records
	// the key automatically (trust on first use). See knownHostsCallback.
	KnownHosts string
	// InsecureHostKey skips host key verification entirely. It is refused
	// together with password authentication (see hostKeyCallback).
	InsecureHostKey bool

	mu     sync.Mutex
	client *ssh.Client
}

// Target returns user@addr.
func (s *SSH) Target() string { return s.User + "@" + s.Addr }

func (s *SSH) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.client != nil {
		err := s.client.Close()
		s.client = nil
		return err
	}
	return nil
}

func (s *SSH) authMethods() []ssh.AuthMethod {
	var methods []ssh.AuthMethod
	if s.KeyPath != "" {
		if data, err := os.ReadFile(s.KeyPath); err == nil {
			signer, err := ssh.ParsePrivateKey(data)
			if err != nil && s.Password != "" && strings.Contains(strings.ToLower(err.Error()), "passphrase") {
				signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(s.Password))
			}
			if err == nil {
				methods = append(methods, ssh.PublicKeys(signer))
			} else {
				fmt.Fprintf(os.Stderr, "警告: 无法读取私钥 %s: %v\n", s.KeyPath, err)
			}
		} else {
			fmt.Fprintf(os.Stderr, "警告: 无法打开私钥 %s: %v\n", s.KeyPath, err)
		}
	}
	if s.Password != "" {
		methods = append(methods, ssh.Password(s.Password))
		methods = append(methods, ssh.KeyboardInteractive(func(_, _ string, questions []string, echos []bool) ([]string, error) {
			answers := make([]string, len(questions))
			for i := range questions {
				answers[i] = s.Password
			}
			return answers, nil
		}))
	}
	return methods
}

// hostKeyCallback resolves the host key verification policy:
//
//   - default: strict pinning via the -known-hosts file (TOFU);
//   - InsecureHostKey: skip verification, but only for key-based auth.
//     Password authentication must never run against an unverified host,
//     because the password (and every ACL command) would be exposed to a
//     man in the middle.
func (s *SSH) hostKeyCallback() (ssh.HostKeyCallback, error) {
	if s.InsecureHostKey {
		if s.Password != "" {
			return nil, errors.New("拒绝连接：密码认证不允许跳过 SSH host key 校验（请去掉 -insecure-hostkey 使用指纹固定，或仅用 -key 密钥认证）")
		}
		return ssh.InsecureIgnoreHostKey(), nil
	}
	if s.KnownHosts == "" {
		return nil, errors.New("拒绝连接：未指定 SSH host key 指纹文件（-known-hosts）。首次连接会自动记录主机指纹；确要跳过校验请用 -insecure-hostkey（仅密钥认证可用）")
	}
	return knownHostsCallback(s.KnownHosts)
}

// knownHostsCallback returns a "trust on first use" host key verifier backed
// by a pin file. Every non-comment line of the file is
// "host:port keytype base64key". A matching line accepts the key, a different
// key for a known host is rejected (possible MITM), and the first connection
// appends the key to the file (created with 0600 permissions).
func knownHostsCallback(path string) (ssh.HostKeyCallback, error) {
	if path == "" {
		return nil, errors.New("host key 指纹文件路径为空")
	}
	return func(hostname string, _ net.Addr, key ssh.PublicKey) error {
		host, port := hostname, "22"
		if h, p, err := net.SplitHostPort(hostname); err == nil {
			host, port = h, p
		}
		b64 := base64.StdEncoding.EncodeToString(key.Marshal())
		fp := ssh.FingerprintSHA256(key)
		want := key.Type() + " " + b64

		data, err := os.ReadFile(path)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("无法读取 SSH host key 指纹文件 %s: %w", path, err)
		}
		for _, l := range strings.Split(string(data), "\n") {
			fields := strings.Fields(strings.TrimSpace(l))
			if len(fields) < 3 || strings.HasPrefix(fields[0], "#") {
				continue
			}
			if fields[0] != host+":"+port {
				continue
			}
			if strings.Join(fields[1:], " ") == want {
				return nil
			}
			return fmt.Errorf("SSH host key 校验失败：%s 的主机指纹 (sha256:%s) 与 %s 中记录的不一致，可能存在中间人攻击。如确认是 NAS 更换了主机密钥，请删除 %s 中该主机对应的行后重试",
				host, fp, path, path)
		}

		// First contact: record the fingerprint and accept.
		if dir := filepath.Dir(path); dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return fmt.Errorf("无法创建 host key 指纹目录 %s: %w", dir, err)
			}
		}
		f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return fmt.Errorf("无法写入 host key 指纹文件 %s: %w", path, err)
		}
		defer f.Close()
		fmt.Fprintf(f, "# %s first seen %s sha256:%s\n%s %s\n", host, time.Now().UTC().Format("2006-01-02"), fp, host+":"+port, want)
		log.Printf("已记录 %s 的 SSH 主机指纹 (sha256:%s) 到 %s", host, fp, path)
		return nil
	}, nil
}

func (s *SSH) connect(ctx context.Context) (*ssh.Client, error) {
	if s.Addr == "" || s.User == "" {
		return nil, errors.New("SSH 地址或用户名未设置")
	}
	auths := s.authMethods()
	if len(auths) == 0 {
		return nil, errors.New("没有可用的认证方式：请用 -key 指定私钥，或用 -password / -password-file 提供密码")
	}
	hkc, err := s.hostKeyCallback()
	if err != nil {
		return nil, err
	}
	timeout := s.Timeout
	if timeout <= 0 {
		timeout = 25 * time.Second
	}
	cfg := &ssh.ClientConfig{
		User:            s.User,
		Auth:            auths,
		HostKeyCallback: hkc,
		Timeout:         timeout,
	}
	dialer := &netDialer{timeout: timeout}
	cl, err := dialer.dial(ctx, "tcp", s.Addr, cfg)
	if err != nil {
		return nil, fmt.Errorf("SSH 连接 %s 失败: %w", s.Addr, err)
	}
	return cl, nil
}

type netDialer struct{ timeout time.Duration }

func (d *netDialer) dial(ctx context.Context, network, addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
	type result struct {
		cl  *ssh.Client
		err error
	}
	ch := make(chan result, 1)
	go func() {
		cl, err := ssh.Dial(network, addr, cfg)
		ch <- result{cl, err}
	}()
	select {
	case r := <-ch:
		return r.cl, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(d.timeout + 10*time.Second):
		return nil, errors.New("连接超时")
	}
}

func (s *SSH) get(ctx context.Context) (*ssh.Client, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.client != nil {
		return s.client, nil
	}
	cl, err := s.connect(ctx)
	if err != nil {
		return nil, err
	}
	s.client = cl
	return cl, nil
}

func (s *SSH) reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.client != nil {
		_ = s.client.Close()
		s.client = nil
	}
}

func (s *SSH) Stream(ctx context.Context, script string, onBlock func(string)) error {
	cl, err := s.get(ctx)
	if err != nil {
		return err
	}
	sess, err := cl.NewSession()
	if err != nil {
		// stale connection, retry once with a fresh one
		s.reset()
		cl, err = s.get(ctx)
		if err != nil {
			return err
		}
		sess, err = cl.NewSession()
		if err != nil {
			return err
		}
	}
	defer sess.Close()

	pr, pw := io.Pipe()
	sess.Stdout = pw
	sess.Stderr = pw

	done := make(chan struct{})
	go func() {
		err := sess.Run(script)
		pw.CloseWithError(err)
		close(done)
	}()
	go func() {
		select {
		case <-ctx.Done():
			_ = sess.Close()
		case <-done:
		}
	}()

	scanErr := scanBlocks(pr, onBlock)
	_, _ = io.Copy(io.Discard, pr)
	<-done
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if scanErr != nil && !errors.Is(scanErr, io.EOF) {
		return scanErr
	}
	return nil
}

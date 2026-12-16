# 开发与构建

## 环境要求

- Go 1.23 及以上
- Node.js（构建时生成图标，运行前端与套件结构测试）
- Windows 使用 PowerShell；Linux / macOS 使用 POSIX shell

后端是单个 Go 二进制，无运行时依赖；前端为 `web/` 下的纯静态页面，通过 `go:embed` 内嵌进二进制。

## 构建

### Windows

```powershell
.\build.ps1                  # 构建本机可执行文件及三个架构的 .spk
.\build.ps1 -SkipTests       # 跳过 gofmt / 单元测试 / 套件结构校验
.\build.ps1 -NoSpk           # 只构建本机可执行文件
.\build.ps1 -Arch x86_64     # 只打包指定架构
.\build.ps1 -Version 1.0.1   # 覆盖 VERSION 文件中的版本号
.\build.ps1 -RunAsRoot       # 生成以 root 运行的套件变体（DSM 7 可能拒绝安装）
```

默认优先使用仓库内 `.toolchain/go/bin/go.exe`，不存在时使用 PATH 中的 `go`。

### Linux / macOS

```bash
./build.sh            # 构建 build/permtree 及三个架构的 .spk
./build.sh --no-spk   # 只构建本机可执行文件
```

可通过环境变量 `GO`、`ARCHS`（默认 `x86_64 armv8 armv7`）、`SKIP_FMT=1` 调整行为。

### 产物

- `build/permtree.exe`（Windows）或 `build/permtree`（Linux / macOS）
- `dist/permtree-<版本>-<架构>.spk`：`x86_64`、`armv8`、`armv7`
- `dist/mkspk.exe` 或 `dist/mkspk`：SPK 打包工具

版本号的唯一来源是仓库根目录的 `VERSION` 文件。构建脚本通过 `-ldflags "-X main.version=..."` 注入版本号，并替换 `spk/INFO.tmpl` 中的 `__VERSION__`、`__ARCH__`、`__MAINTAINER__` 占位符。

## 测试

```bash
go test ./...
node tests/shell.test.mjs        # DSM ExtJS 窗口外壳（ExtJS mock）
node tests/i18n.test.mjs         # 多语言词典与语言选择逻辑
node tests/verify-spk.mjs dist/*.spk   # 校验已生成的套件包结构
```

端到端测试需要先启动服务：

```bash
# HTTP 接口冒烟测试
permtree -mode demo -listen 127.0.0.1:8099
node tests/smoke.mjs

# 只读保护
permtree -mode demo -readonly -listen 127.0.0.1:8100
node tests/readonly.mjs

# CGI 模式端到端测试
node tools/cgi-server.mjs 8300 build/permtree.exe
node tests/cgi-e2e.mjs
```

## 本地模拟 DSM 托管

不依赖 NAS 即可模拟套件模式（静态页面 `ui/www` + `api.cgi` 通过 CGI 调用二进制）：

```bash
node tools/cgi-server.mjs 8300 build/permtree.exe
# 浏览器打开 http://127.0.0.1:8300/webman/3rdparty/permtree/www/index.html
```

## 代码结构

```text
main.go                  启动、模式选择、参数解析（HTTP / CGI）
internal/cgi             CGI 与 http.Handler 适配层
internal/acl             synoacltool 输出解析、权限模型、差异计算
internal/runner          命令执行层（本机 / SSH，流式分块读取）
internal/syno            共享文件夹枚举、目录遍历、ACL 读写
internal/server          HTTP API、变更计划
internal/demo            内存演示数据
web/                     前端静态页面（构建时内嵌并复制到 ui/www/）
spk/                     套件元数据、生命周期脚本、安装向导与 DSM 桌面窗口外壳
spk/ui/api.cgi           套件 CGI 入口，exec 套件二进制 -cgi
tools/mkspk              SPK 打包器（tar / tar.gz）
tools/                   本地 CGI 模拟、静态服务、图标生成脚本
tests/                   前端 / 套件结构 / 端到端测试脚本
docs/                    文档
```

## 命名约定

| 名称 | 用途 |
| --- | --- |
| `PermTree` | 产品名、界面显示名、套件 `displayname`、DSM 菜单与窗口标题、文档中的名称 |
| `permtree` | 包 ID、命令与二进制名、安装路径、`PERMTREE_*` 环境变量、产物文件名、`~/.permtree`、`permtree-backup` 备份格式等技术标识 |
| `sc-permtree` | DSM 为套件自动创建的系统内部用户 |

界面标题、菜单名和文档中统一使用 `PermTree`；“群晖共享文件夹 ACL 权限树”等仅作为功能描述，不用作产品名称。

## 套件工作原理

- `spk/ui/config.tmpl` 与 `spk/ui/app.js` 定义 DSM ExtJS 的 `SYNO.SDS.PermTree.Application` 与 `MainWindow` 类。
- 窗口内嵌的 iframe 指向 DSM Web 服务器托管的 `ui/www/index.html`。
- 页面调用同目录的 `ui/api.cgi`，该脚本以 `-cgi` 参数执行套件二进制完成请求处理，因此不监听端口；HTTPS 的 DSM 页面也不会出现混合内容问题。
- 套件以 `conf/privilege` 中指定的内部用户 `sc-permtree` 运行（`-RunAsRoot` 变体除外）。DSM 7 不允许未签名套件以 root 运行。
- 套件模式下 DSM 默认只让管理员看到主菜单入口（`spk/ui/config.tmpl` 未设置 `allUsers`）。

## 发布与第三方套件源

- 发布新版本：更新 `VERSION`，运行构建脚本，将 `dist/permtree-<版本>-<架构>.spk` 上传到 GitHub Releases。
- 各架构分别打包：`x86_64`、`armv8`、`armv7`。仅脚本类套件可使用 `arch="noarch"`。
- SPK 结构、`INFO`、`conf/privilege` 和向导文件按 DSM 7 规范生成，可放入自建套件源；若提交到 SynoCommunity，需要改为 spksrc 构建框架。
- 第三方套件源需要用自己的证书签名 SPK，DSM 会校验签名；未签名套件只能手动安装。
- `spk/INFO.tmpl` 中的维护者信息目前由构建脚本固定填充为 `PermTree`。如需以其他身份发布，修改 `spk/INFO.tmpl` 与构建脚本中的替换逻辑。
- 图标由 `tools/make-icons.mjs` 生成（`spk/PACKAGE_ICON*.PNG`、`spk/ui/images/`），这些文件不纳入版本控制。

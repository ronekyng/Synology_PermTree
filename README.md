# PermTree

[简体中文](#简体中文) | [English](#english)

---

## 简体中文

群晖共享文件夹的 Windows ACL 权限树管理工具。

PermTree 以树形视图展示共享文件夹及其所有子文件夹的 ACL，支持批量修改权限、导出/导入 JSON 备份，并在执行修改前预览每一项变更。

界面语言：简体中文、繁體中文、English、Français、Русский、Español、العربية（RTL）。

### 功能

- **树形浏览**：显示共享文件夹和子文件夹的所有者、权限概览（允许 / 拒绝）及来源（显式 / 继承）。提供两种视图：
  - 紧凑视图：每个文件夹一行，权限以标签汇总（显式条目与继承条目样式区分）。
  - 明细视图：按用户/组逐行展开，显示权限级别、应用范围（此文件夹 / 子文件夹 / 文件）、继承层级，可隐藏继承行。
- **过滤**：按“有显式权限”“包含拒绝条目”“继承已关闭”“无 ACL”筛选文件夹。
- **递归扫描**：一次扫描整个共享文件夹，可设置扫描深度，显示实时进度。
- **批量设置**：勾选多个文件夹后套用权限模板（完全控制、读写、只读、仅遍历、拒绝访问），或从其他文件夹复制权限。权限编辑器按管理 / 读取 / 写入 / 执行分类提供复选框；用户和组列表来自 NAS（含本地账户与域账户），生成预览前会校验名称是否存在。
- **变更预览**：所有写操作先生成差异和目标 `synoacltool` 命令列表，确认后才执行。
- **导出 / 导入 JSON**：备份包含每个文件夹的 ACL、用户名及 uid/gid。导入前计算差异，并检查主体是否存在于目标 NAS、uid/gid 是否变化（变化的给出警告，不存在的条目自动跳过），再选择要恢复的内容。
- **单条删除**：在详情面板中删除指定的显式 ACE。
- **只读模式**：开启后禁止任何权限修改。

### 界面语言

- 套件模式跟随当前登录 DSM 账号的界面语言（`chs`、`cht`、`enu`、`fre`、`rus`、`spn`、`ara`），其他语言使用英文；不显示语言切换入口。
- 独立程序模式根据浏览器语言选择，右上角可切换 7 种语言并记住选择。

### 快速开始

#### 套件模式（推荐）

1. 在 GitHub Releases 页面下载对应架构的 `.spk`：`x86_64`、`armv8` 或 `armv7`。也可以从源码构建，见 [开发与构建](docs/DEVELOPMENT.md)。
2. 打开 DSM → 套件中心 → 手动安装。当前构建未签名，安装时需勾选确认。
3. 安装向导中可选择只读模式。
4. 授权：控制面板 → 共享文件夹 → 选择共享文件夹 → 编辑 → 权限 → 用户类型选择“系统内部用户” → 勾选 `sc-permtree` → 选择“完全控制” → 保存。需要对哪些共享文件夹进行管理，就为哪些共享文件夹授权。
5. 从 DSM 主菜单打开“PermTree”。

说明：

- 套件要求 DSM 7.0 或更高版本，以内部用户 `sc-permtree` 运行，不使用 root。
- 套件不监听端口，界面和接口由 DSM Web 服务器提供，登录状态由 DSM 校验。
- 未授权的共享文件夹会显示“权限不足”。

#### 独立程序模式

独立程序可通过 SSH 连接 NAS。先在 DSM 启用 SSH：控制面板 → 终端机和 SNMP → 启用 SSH 功能。可执行文件需自行构建（见 [开发与构建](docs/DEVELOPMENT.md)）。

```bash
# 密码认证（密码也可通过环境变量 PERMTREE_PASSWORD 提供）
permtree -mode ssh -ssh admin@192.168.1.10:22 -password-file pass.txt

# 密钥认证
permtree -mode ssh -ssh admin@192.168.1.10 -key ~/.ssh/id_ed25519

# 只读模式，仅监听本机
permtree -mode ssh -ssh admin@192.168.1.10 -readonly -listen 127.0.0.1:8099
```

启动后自动打开 `http://127.0.0.1:8099/`，加 `-open=false` 可关闭。直接在 NAS 本机运行时自动使用 `local` 模式。

#### 演示模式

没有 NAS 时可使用内存演示数据查看界面：

```bash
permtree -mode demo
```

### 命令行参数

| 参数 | 说明 |
| --- | --- |
| `-mode local\|ssh\|demo` | 运行模式。省略时自动判断：本机存在 `synoacltool` 用 `local`；否则指定了 `-ssh` 用 `ssh`；否则用 `demo` |
| `-ssh user@host:port` | SSH 目标，端口默认 `22`，用户名默认 `admin` |
| `-key <文件>` | SSH 私钥文件 |
| `-password` / `-password-file` | SSH 密码，也可使用环境变量 `PERMTREE_PASSWORD` |
| `-known-hosts <文件>` | SSH 主机指纹文件。默认 `<数据目录>/known_hosts`（独立程序为 `~/.permtree/known_hosts`）；首次连接自动记录，指纹变化时拒绝连接 |
| `-insecure-hostkey` | 跳过 SSH 主机指纹校验（危险；密码认证会被拒绝，仅密钥认证可用） |
| `-listen <地址>` | HTTP 监听地址，默认 `127.0.0.1:8099`；`-cgi` 模式下忽略 |
| `-token <令牌>` | 访问令牌，也可使用环境变量 `PERMTREE_TOKEN`；留空时仅允许本机及内网访问 |
| `-data <目录>` | 数据目录（读取 `readonly`、`token`）；套件模式自动识别为 `var/` |
| `-readonly` | 禁止所有写操作（套件模式由 `var/readonly` 控制） |
| `-cgi` | 以 CGI 方式运行，由 DSM Web 服务器调用 |
| `-open=false` | 不自动打开浏览器 |
| `-version` | 显示版本号 |

### 安全与注意事项

- 修改 ACL 是高风险操作，建议先导出 JSON 备份。
- 套件模式下 DSM 主菜单入口默认仅管理员可见；实际能操作的范围受套件用户 `sc-permtree` 的文件权限限制。
- 独立程序模式未设置 `-token` 时只接受本机及内网地址；不要把监听端口映射到公网。
- 所有写操作先生成变更计划，确认后才执行；`/api/apply` 只接受以 `synoacltool` 开头的白名单命令，并拒绝包含 shell 元字符的参数。
- 权限修改通过“先删除全部显式条目，再逐条添加”实现完全替换；中途失败会留下不完整状态，操作前请备份。

### 卸载与更新

- **卸载**：套件中心 → PermTree → 卸载。会移除程序与 `ui/`，保留 `var/` 下的设置（如只读模式），不会修改任何共享文件夹的 ACL。
- **更新**：在套件中心手动安装新版 `.spk` 即可，支持静默升级并保留 `var/`；界面资源带版本号，不会使用旧的缓存页面。

### 故障排查

| 现象 | 排查 |
| --- | --- |
| 套件提示“权限不足” | 按安装步骤为对应共享文件夹授权 `sc-permtree`（完全控制） |
| 部分子文件夹无法读取 | 该子文件夹可能关闭了继承或缺少套件用户权限；可为其授权或在应用中恢复继承 |
| 打不开界面 | 确认从 DSM 主菜单进入；独立程序模式检查 `-listen` 地址与防火墙 |
| 提示需要访问令牌 | 服务端设置了 `-token`；在地址栏使用 `?t=令牌`，或按弹出的输入框填写令牌 |
| SSH 连接失败 | 确认 DSM 已启用 SSH，账号、密码或密钥正确 |
| SSH 提示主机指纹校验失败 | NAS 主机密钥已变更（如重装系统）或存在中间人风险；确认无误后删除指纹文件中对应主机的记录再重试 |
| 扫描速度慢或中断 | 扫描深度过大时先扫描共享文件夹顶层，再逐层展开 |
| 应用权限后部分条目没有变化 | 继承由上级目录控制，可勾选“重新应用继承”或检查上级目录的 ACL |

### 已知限制

- 只列出目录，不列出文件。
- 读取任意子目录的 ACL 需要具备相应权限（套件用户需在 DSM 中授权）。
- 权限修改为完全替换模式，中途失败会留下不完整状态；操作前请导出备份。

### 更多文档

- [HTTP API 与备份格式](docs/API.md)
- [ACL 权限位参考](docs/ACL.md)
- [开发与构建](docs/DEVELOPMENT.md)

### License

MIT

---

## English

Tree view and batch editor for Windows ACL permissions on Synology shared folders.

PermTree displays the ACL of a shared folder and all of its subfolders as a tree, supports batch permission changes and JSON backup export/import, and previews every change before it is applied.

UI languages: 简体中文, 繁體中文, English, Français, Русский, Español, العربية (RTL).

### Features

- **Tree browsing**: shows the owner, permission summary (allowed / denied), and source (explicit / inherited) of shared folders and subfolders. Two views are available:
  - Compact view: one row per folder, with permissions summarized as labels (explicit and inherited entries are styled differently).
  - Detail view: one row per user/group, showing permission level, scope (this folder / subfolders / files), and inheritance level; inherited rows can be hidden.
- **Filtering**: filter folders by "has explicit permissions", "contains deny entries", "inheritance disabled", and "no ACL".
- **Recursive scan**: scan an entire shared folder at once with a configurable depth limit and live progress.
- **Batch changes**: select multiple folders and apply a permission template (Full control, Read/Write, Read-only, Traverse-only, No access), or copy permissions from another folder. The permission editor groups checkboxes by management / read / write / execute; users and groups come from the NAS (local and domain accounts), and names are validated before a preview is generated.
- **Change preview**: every write operation first generates a diff and the target `synoacltool` command list; nothing runs until you confirm.
- **JSON export / import**: backups include each folder's ACL, user/group names, and uid/gid. Before import, PermTree computes the differences and checks whether each principal still exists on the target NAS and whether its uid/gid has changed (changed IDs trigger a warning; missing principals are skipped automatically); you then choose what to restore.
- **Single-entry deletion**: remove a specific explicit ACE from the detail panel.
- **Read-only mode**: disables all permission changes when enabled.

### Interface language

- Package mode follows the DSM UI language of the logged-in account (`chs`, `cht`, `enu`, `fre`, `rus`, `spn`, `ara`); other languages fall back to English, and no language switcher is shown.
- Standalone mode picks the language from the browser; a selector in the top-right corner offers all 7 languages and remembers the choice.

### Quick start

#### Package mode (recommended)

1. Download the `.spk` for your architecture from GitHub Releases: `x86_64`, `armv8`, or `armv7`. You can also build from source; see [Development](docs/DEVELOPMENT.md).
2. Open DSM → Package Center → Manual Install. Current builds are unsigned, so you must confirm the warning during installation.
3. Read-only mode can be enabled in the installation wizard.
4. Grant access: Control Panel → Shared Folder → select a shared folder → Edit → Permissions → User type: "System internal user" → tick `sc-permtree` → choose "Full control" → Save. Grant access for every shared folder you want to manage.
5. Open "PermTree" from the DSM main menu.

Notes:

- Requires DSM 7.0 or later. The package runs as the internal user `sc-permtree`, not root.
- The package does not listen on any port; the UI and API are served by DSM's web server and login is verified by DSM.
- Shared folders without authorization show "Permission denied".

#### Standalone mode

The standalone executable can connect to a NAS over SSH. First enable SSH in DSM: Control Panel → Terminal & SNMP → Enable SSH service. Build the executable from source first (see [Development](docs/DEVELOPMENT.md)).

```bash
# Password authentication (the password can also be provided via PERMTREE_PASSWORD)
permtree -mode ssh -ssh admin@192.168.1.10:22 -password-file pass.txt

# Key authentication
permtree -mode ssh -ssh admin@192.168.1.10 -key ~/.ssh/id_ed25519

# Read-only mode, localhost listener only
permtree -mode ssh -ssh admin@192.168.1.10 -readonly -listen 127.0.0.1:8099
```

PermTree opens `http://127.0.0.1:8099/` on startup; pass `-open=false` to disable that. When run directly on the NAS, it selects `local` mode automatically.

#### Demo mode

With no NAS available, the UI runs on in-memory demo data:

```bash
permtree -mode demo
```

### Command-line flags

| Flag | Description |
| --- | --- |
| `-mode local\|ssh\|demo` | Run mode. When omitted: `local` if `synoacltool` exists on this host; otherwise `ssh` if `-ssh` was given; otherwise `demo` |
| `-ssh user@host:port` | SSH target; port defaults to `22`, user defaults to `admin` |
| `-key <file>` | SSH private key file |
| `-password` / `-password-file` | SSH password; `PERMTREE_PASSWORD` is also supported |
| `-known-hosts <file>` | SSH host key fingerprint store. Defaults to `<data dir>/known_hosts` (standalone: `~/.permtree/known_hosts`); the first connection records the fingerprint, and a changed fingerprint is rejected |
| `-insecure-hostkey` | Skip SSH host key verification (dangerous; password authentication is rejected, key authentication only) |
| `-listen <address>` | HTTP listen address, default `127.0.0.1:8099`; ignored in `-cgi` mode |
| `-token <token>` | Access token; `PERMTREE_TOKEN` is also supported. When empty, only local and LAN clients are accepted |
| `-data <dir>` | Data directory (reads `readonly`, `token`); package mode detects `var/` automatically |
| `-readonly` | Disable all write operations (in package mode this is controlled by `var/readonly`) |
| `-cgi` | Run in CGI mode, invoked by DSM's web server |
| `-open=false` | Do not open the browser automatically |
| `-version` | Print the version |

### Security notes

- Changing ACLs is high-risk; export a JSON backup first.
- In package mode the DSM main menu entry is visible to administrators only by default; what it can actually change is limited by the file permissions of `sc-permtree`.
- In standalone mode, when `-token` is not set only local and LAN addresses are accepted; do not expose the listening port to the public internet.
- Every write operation generates a change plan and waits for confirmation; `/api/apply` only accepts whitelisted commands starting with `synoacltool` and rejects arguments containing shell metacharacters.
- Permission changes replace all explicit entries by deleting them and adding the new ones one by one; a failure midway leaves an incomplete state, so always back up first.

### Uninstall and update

- **Uninstall**: Package Center → PermTree → Uninstall. Removes the program and `ui/` but keeps settings under `var/` (such as read-only mode); it does not modify the ACL of any shared folder.
- **Update**: install the new `.spk` manually in Package Center; silent upgrades are supported and `var/` is preserved. Asset URLs are versioned, so stale cached pages are not served.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| Package reports "Permission denied" | Grant `sc-permtree` (Full control) on the affected shared folder as described in the installation steps |
| Only some subfolders are unreadable | Those subfolders may have inheritance disabled or lack package user access; grant access on them or restore inheritance in the app |
| The UI does not open | Make sure you opened it from the DSM main menu; in standalone mode check the `-listen` address and firewall |
| Prompted for an access token | The server was started with `-token`; open the URL with `?t=<token>` or enter the token in the dialog |
| SSH connection fails | Confirm SSH is enabled in DSM and the account, password, or key is correct |
| SSH host key verification fails | The NAS host key changed (for example after reinstalling DSM) or there is a man-in-the-middle risk; after confirming it is expected, remove the host's line from the known-hosts file and retry |
| Scan is slow or interrupted | With a large depth, scan the top level of the shared folder first, then expand level by level |
| Some entries do not change after applying | Inheritance is controlled by parent folders; tick "Re-apply inheritance" or check the parent folder's ACL |

### Known limitations

- Only folders are listed; files are not shown.
- Reading the ACL of an arbitrary subfolder requires sufficient permissions (in package mode, grant them to `sc-permtree` in DSM).
- Permission changes are full replacements; a failure midway leaves an incomplete state, so export a backup beforehand.

### Documentation

- [HTTP API and backup format](docs/API.md) (in Chinese)
- [ACL permission bits reference](docs/ACL.md) (in Chinese)
- [Development and build](docs/DEVELOPMENT.md) (in Chinese)

### License

MIT

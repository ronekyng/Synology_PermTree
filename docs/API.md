# HTTP API 与备份格式

## 认证与访问控制

- **独立程序模式**：未设置 `-token` 时只接受本机及内网地址（回环、私有地址、链路本地地址）的请求。设置 `-token` 后，所有 `/api/*` 请求必须携带令牌：
  - 请求头 `X-Token: <令牌>`
  - 或查询参数 `?t=<令牌>`（用于首次打开的链接）
- **套件（CGI）模式**：请求由 DSM Web 服务器转发并已完成登录校验，接口仍要求来源地址为 NAS 本机或内网。若同时配置了 `-token`，会额外校验令牌。
- **只读模式**：`-readonly`（或套件 `var/readonly` 为 `1`）下，`/api/apply` 返回 `403`，不执行任何写操作。
- **请求体上限**：`/api/*` 统一为 32 MB，其中 `/api/resolve` 为 1 MB。

## 接口列表

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/env` | 运行模式、目标、只读状态、是否需要令牌、版本号 |
| GET | `/api/meta` | 权限位表、权限模板、权限位顺序 |
| GET | `/api/shares` | 共享文件夹列表 |
| GET | `/api/children?path=` | 指定路径的子文件夹及其 ACL |
| GET | `/api/info?path=` | 单个路径的 ACL |
| POST | `/api/infos` | 批量查询多个路径的 ACL |
| POST | `/api/resolve` | 按名称查询用户/组的 uid/gid 是否存在（导入校验） |
| GET | `/api/raw?path=` | 返回指定路径的 `synoacltool` 原始输出（诊断用） |
| GET | `/api/principals` | NAS 上的本地及域用户与组列表 |
| POST | `/api/scan` | 递归扫描，以 NDJSON 流式返回结果 |
| POST | `/api/plan` | 生成变更计划（差异与待执行命令），不修改任何权限 |
| POST | `/api/apply` | 执行变更计划中的命令 |
| GET | `/api/health` | 健康检查，返回 `{"ok": true}` |

### `/api/apply` 命令校验

服务端只接受符合以下格式的命令，且参数中不得包含 `;`、`&`、`|`、`<`、`>`、反引号、`$` 或换行符：

```text
synoacltool -(add|del|set-owner|enforce-inherit|set-archive|del-archive) <参数...>
```

校验失败时整个请求被拒绝。

## 备份文件格式

```json
{
  "format": "permtree-backup",
  "version": 1,
  "createdAt": "2026-12-14T09:30:00.000Z",
  "source": { "mode": "ssh", "target": "admin@192.168.1.10:22" },
  "share": "/volume1/团队共享",
  "nodes": [
    {
      "path": "/volume1/团队共享/设计部",
      "owner": "alice",
      "ownerKind": "user",
      "ownerId": 1024,
      "ownerGid": 100,
      "inheriting": true,
      "archive": ["has_ACL", "is_support_ACL", "is_inherit"],
      "entries": [
        {
          "kind": "user",
          "name": "bob",
          "allow": true,
          "perms": "rwxp--aARWc--",
          "inherit": "fd--",
          "level": 0,
          "id": 1025
        }
      ]
    }
  ]
}
```

字段说明：

- `level: 0`：在该文件夹上显式设置的条目；`level >= 1`：从上级目录继承的条目，导入时不会写回。
- `id`：`synoacltool -getace` 读到的用户或组的数字 ID；`ownerId` / `ownerGid` 来自 `stat`。
- `id` 不参与权限判断，仅用于导入校验：同名但 uid/gid 已变化（例如用户删除后重建），或目标 NAS 上已不存在的主体，会在导入预览中标记出来，对应条目自动跳过。

/*
 * PermTree — bilingual UI support (简体中文 / English).
 *
 * The source strings in the page and in app.js are Simplified Chinese.
 * When the selected language is not zh, every text node / title / placeholder
 * is mapped through the dictionary below (exact match first, then patterns),
 * and source-level helpers call tr() for composed strings.
 *
 * A MutationObserver keeps translating nodes that are rendered later, so the
 * rest of the app does not need to know about languages at all.
 */
(function () {
  'use strict';

  var STORE_KEY = 'permtree_lang';

  var EN = {
    /* ---- document / static page ---- */
    'PermTree · 群晖文件夹权限树': 'PermTree · Synology folder permissions',
    '只读': 'Read-only',
    '重新读取共享文件夹': 'Reload shared folders',
    '刷新': 'Refresh',
    '导出 JSON': 'Export JSON',
    '导入 JSON': 'Import JSON',
    '切换主题': 'Toggle theme',
    '切换语言': 'Switch language',
    '共享文件夹': 'Shared folders',
    '重新读取': 'Reload',
    '加载中…': 'Loading…',
    '过滤': 'Filters',
    '有显式权限': 'Has explicit permissions',
    '含拒绝条目': 'Has deny entries',
    '继承已关闭': 'Inheritance off',
    '没有 ACL / 读取失败': 'No ACL / read failed',
    '明细模式：隐藏继承行': 'Detail view: hide inherited rows',
    '递归加载': 'Recursive scan',
    '深度': 'Depth',
    '扫描整棵树': 'Scan whole tree',
    '统计': 'Statistics',
    '已加载文件夹': 'Folders loaded',
    '显式条目': 'Explicit entries',
    '拒绝条目': 'Deny entries',
    '搜索文件夹路径、用户或组…': 'Search folder path, user or group…',
    '展开全部': 'Expand all',
    '折叠全部': 'Collapse all',
    '每个文件夹一行，权限用标签汇总': 'One row per folder, permissions summarized as chips',
    '紧凑': 'Compact',
    '每个文件夹下面按用户/组逐行列出权限': 'One row per user/group under each folder',
    '明细': 'Detail',
    '项已选': 'selected',
    '设置权限': 'Set permissions',
    '恢复继承': 'Restore inheritance',
    '清除显式权限': 'Clear explicit permissions',
    '取消选择': 'Clear selection',
    '名称': 'Name',
    '所有者': 'Owner',
    '权限概览': 'Permissions',
    '状态': 'Status',
    '先从左边选一个共享文件夹': 'Pick a shared folder on the left',
    '点击文件夹会展开子目录并在每一行直接显示权限，不需要像 File Station 那样逐个右键。':
      'Click a folder to expand it; permissions are shown inline in every row — no right-click → Properties like File Station.',
    '空文件夹会显示为一行': 'Empty folders show up as a single row',

    /* ---- permissions (same wording as DSM File Station) ---- */
    '读取权限': 'Read permissions',
    '更改权限': 'Change permissions',
    '取得所有权': 'Take ownership',
    '列出文件夹/读取数据': 'List folder/read data',
    '读取属性': 'Read attributes',
    '读取扩展属性': 'Read extended attributes',
    '创建文件/写入数据': 'Create files/write data',
    '创建文件夹/追加数据': 'Create folders/append data',
    '写入属性': 'Write attributes',
    '写入扩展属性': 'Write extended attributes',
    '删除子文件夹和文件': 'Delete subfolders and files',
    '删除': 'Delete',
    '遍历文件夹/执行文件': 'Traverse folder/execute file',
    '管理': 'Administration',
    '读取': 'Read',
    '写入': 'Write',
    '执行': 'Execute',

    /* ---- levels / rules / states ---- */
    '完全控制': 'Full control',
    '读写': 'Read/Write',
    '仅遍历': 'Traverse only',
    '拒绝访问': 'Deny access',
    '自定义': 'Custom',
    '允许': 'Allow',
    '拒绝': 'Deny',
    '允许 / 拒绝': 'Allow / Deny',
    '所有人': 'Everyone',
    '用户': 'User',
    '群组': 'Group',
    '已认证用户': 'Authenticated users',
    '系统': 'System',
    '未知': 'Unknown',
    '显式': 'Explicit',
    '继承开启': 'Inheriting',
    '继承开启：同时继承上级目录的权限': 'Inheritance on: also inherits permissions from parent folders',
    '继承已关闭：只使用本层显式权限': 'Inheritance off: only explicit entries on this folder apply',
    '读取失败': 'Read failed',

    /* ---- "applies to" ---- */
    '应用于': 'Applies to',
    '应用于：': 'Applies to: ',
    '权限：': 'Permissions: ',
    '仅此文件夹': 'This folder only',
    '子文件夹': 'Subfolders',
    '文件': 'Files',
    '子文件夹、文件': 'Subfolders, files',
    '仅对子项生效': 'Children only',
    '仅对子项生效（子文件夹）': 'Children only (subfolders)',
    '仅对子项生效（文件）': 'Children only (files)',
    '仅对子项生效（子文件夹、文件）': 'Children only (subfolders, files)',
    '只对子项生效，本文件夹自身不添加这条权限': 'Apply to children only; this folder itself does not get the entry',

    /* ---- table headers / drawer ---- */
    '名称/主体': 'Name/Principal',
    '所有者/规则': 'Owner/Rule',
    '权限': 'Permissions',
    '状态/应用于': 'Status/Applies',
    '类型': 'Type',
    '条目': 'Entries',
    '继承状态': 'Inheritance',
    'ACL 支持': 'ACL support',
    'ACL 标记': 'ACL flags',
    '提示': 'Hint',
    '关闭': 'Close',
    '无': 'None',
    '无权限': 'No permissions',
    '无权限条目': 'No entries',
    '未知（账户可能已删除）': 'Unknown (account may be deleted)',
    '未启用 / 不可用': 'Not enabled / unavailable',
    '（没有子文件夹）': '(No subfolders)',
    '读取中…': 'Loading…',
    '没有显式权限，全部继承自上级目录。': 'No explicit permissions; everything is inherited from parent folders.',
    '没有继承条目。': 'No inherited entries.',
    '继承开启（同时继承上级目录的权限）': 'Inheriting (also inherits permissions from parent folders)',
    '继承已关闭（只使用本层显式权限）': 'Not inheriting (only explicit entries on this folder apply)',
    '删除这条显式权限': 'Delete this explicit entry',
    '查看详情': 'View details',
    '展开 / 折叠': 'Expand / collapse',
    '所有者：': 'Owner: ',
    '选择': 'Select',

    /* ---- editor ---- */
    '主体类型': 'Principal type',
    '常用权限模板': 'Permission preset',
    '常用权限：自定义': 'Preset: Custom',
    '删除这个条目': 'Remove this entry',
    '添加 / 更新（保留其他条目）': 'Add / update (keep other entries)',
    '完全替换（先清空显式条目）': 'Replace all (clear explicit entries first)',
    '留空则不修改所有者': 'Leave empty to keep the current owner',
    '写入方式': 'Write mode',
    '包含所有子文件夹': 'Include all subfolders',
    '权限条目': 'Permission entries',
    '+ 添加条目': '+ Add entry',
    '所有者（可选）': 'Owner (optional)',
    '目标文件夹': 'Target folders',
    '取消': 'Cancel',
    '确定': 'OK',
    '预览变更': 'Preview changes',
    '包含目标的所有子文件夹': 'Include all subfolders of the targets',

    /* ---- dialogs ---- */
    '变更预览': 'Change preview',
    '变更条目': 'Changed entries',
    '命令': 'Commands',
    '新增': 'Added',
    '移除': 'Removed',
    '修改': 'Changed',
    '{n} 项变更': '{n} change(s)',
    '{n} 个文件夹无变化，已跳过': '{n} folder(s) unchanged, skipped',
    '确认无误后再执行；命令逐条以 synoacltool 运行': 'Review before applying; commands run through synoacltool one by one',
    '执行': 'Apply',
    '执行中…': 'Applying…',
    '没有需要执行的命令': 'Nothing to apply',
    '执行结果': 'Result',
    '刷新并关闭': 'Refresh & close',
    '复制权限': 'Copy permissions',
    '预览恢复': 'Preview restore',
    '从备份恢复': 'Restore from backup',
    '同时恢复所有者（谨慎）': 'Also restore owner (use with care)',
    '文件夹': 'Folder',
    '差异': 'Differences',
    '当前不存在': 'Not present now',
    '备份与当前权限完全一致，无需恢复。': 'The backup matches the current permissions; nothing to restore.',

    /* ---- token login ---- */
    '需要访问令牌': 'Access token required',
    '需要令牌': 'Token required',
    '令牌': 'Token',
    '请输入访问令牌': 'Enter access token',
    '服务端启用了访问令牌（-token）。请输入令牌后继续。': 'The server has an access token enabled (-token). Enter it to continue.',

    /* ---- errors / hints ---- */
    '没有访问权限': 'No access',
    '该文件夹未启用 Windows ACL': 'Windows ACL is not enabled on this folder',
    '路径不存在': 'Path does not exist',
    '无法读取权限': 'Unable to read permissions',
    '没有返回权限信息': 'No permission information was returned',
    '该文件夹没有 ACL': 'This folder has no ACL',
    '无法读取权限（synoacltool 返回了未识别的输出）': 'Unable to read permissions (unrecognised synoacltool output)',
    '套件以系统内部用户 sc-permtree 的身份读取权限，需要先在 DSM 里给它授权：':
      'The package reads permissions as the system internal user sc-permtree. Grant it access in DSM first:',
    '控制面板 → 共享文件夹 → 选择共享文件夹 → 编辑 → 权限 → 用户类型选「系统内部用户」→ 勾选 sc-permtree → 选择「完全控制」→ 确定。':
      'Control Panel → Shared Folder → select the shared folder → Edit → Permissions → User type: "System internal user" → tick sc-permtree → choose "Full control" → OK.',
    '如果只是个别子文件夹读不到，通常是它关闭了继承：到这个子文件夹的权限设置里单独授权，或恢复继承。':
      'If only a few subfolders are unreadable, they probably have inheritance disabled: grant sc-permtree on that subfolder or restore inheritance.',
    '可在 控制面板 → 共享文件夹 → 操作 → 转换为 Windows ACL，然后再重新读取。':
      'Use Control Panel → Shared Folder → Action → Convert to Windows ACL, then reload.',
    '文件夹可能已被移动或删除，请刷新后重试。': 'The folder may have been moved or deleted; refresh and try again.',
    '请确认 sc-permtree 对该文件夹有访问权限；如果刚授权，点下面的「重新读取」。':
      'Make sure sc-permtree can access this folder; if you just granted access, click "Reload" below.',
    '不是有效的 JSON 文件': 'Not a valid JSON file',
    '文件格式不是 PermTree 备份': 'This file is not a PermTree backup',
    '备份里没有文件夹': 'The backup contains no folders',
    '还没有加载任何文件夹': 'No folders loaded yet',
    '请先选择目标文件夹': 'Select target folders first',
    '请先选择一个共享文件夹': 'Select a shared folder first',
    '请先在树里勾选要套用权限的目标文件夹': 'Tick the target folders in the tree first',
    '请至少填写一个有效的用户或组': 'Enter at least one valid user or group',
    '没有勾选任何文件夹': 'No folders selected',
    '没有找到共享文件夹': 'No shared folders found',
    '来源文件夹没有显式权限可复制': 'The source folder has no explicit permissions to copy',
    '本机 NAS': 'Local NAS',
    'SSH 远程': 'SSH remote',
    '演示模式': 'Demo mode',
    '完成': 'Done',

    /* ---- templates (source-level tr calls with {params}) ---- */
    '继承·第{n}层': 'Inherited · level {n}',
    '{n} 条显式 · {n2} 条继承': '{n} explicit · {n2} inherited',
    '显式权限（{n} 条）': 'Explicit permissions ({n})',
    '继承的权限（{n} 条）': 'Inherited permissions ({n})',
    '{name}（{meta}） · {level} · {type}\n应用于：{apply}\n权限：{perms}':
      '{name} ({meta}) · {level} · {type}\nApplies to: {apply}\nPermissions: {perms}',
    '{owner}（{kind}{id}）': '{owner} ({kind}{id})',
    '（{n}）': ' ({n})',
    '… 另有 {n} 个': '… and {n} more',
    '将对 {n} 个文件夹修改权限，执行前会显示变更预览。':
      'Permissions will be changed on {n} folder(s); a preview is shown before applying.',
    '来源 {src} 的 {n} 条显式权限：': 'Explicit permissions of {src} ({n}):',
    '将把来源的显式权限“完全替换”到 {n} 个目标文件夹（先清空目标的显式条目）。':
      'The source explicit permissions will replace all explicit entries on {n} target folder(s).',
    '共 {a} 个文件夹，{b} 条命令；{c} 个会发生变化。': '{a} folder(s), {b} command(s); {c} will change.',
    '查看 {n} 条命令': 'Show {n} command(s)',
    '执行（{n} 条命令）': 'Apply ({n} commands)',
    '已完成：{ok} 条成功，{f} 条失败': 'Done: {ok} succeeded, {f} failed',
    '执行完成但返回错误：{e}': 'Finished with an error: {e}',
    '已扫描 {n} 个文件夹…': 'Scanned {n} folders…',
    '完成：{n} 个文件夹，用时 {s}s': 'Done: {n} folders in {s}s',
    '已导出 {n} 个文件夹': 'Exported {n} folders',
    '备份时间 {t} · 共 {n} 个文件夹，其中 {m} 个与当前不同。':
      'Backup time {t} · {n} folder(s), {m} differ from the current state.',
    '找不到{kind} {name}，恢复时会跳过这一条': 'Cannot find {kind} {name}; this entry will be skipped',
    '{name} 的 {field} 变了（备份 {a} → 当前 {b}）': '{name}: {field} changed (backup {a} → current {b})',
    '复制此权限到选中项': 'Copy this ACL to selected',
    '复制此权限到选中项{n}': 'Copy this ACL to selected{n}',
    '（NAS 上共 {n} 个）': ' ({n} on NAS)',
    '（本地 {local} · 域 {domain}）': ' ({local} local · {domain} domain)',
    '（可输入或从下拉选择）': ' (type or pick from the list)',
    '（来自已加载的权限）': ' (from loaded ACLs)',
    '本地用户': 'Local users',
    '域用户': 'Domain users',
    '本地群组': 'Local groups',
    '域群组': 'Domain groups',
    '没有匹配的账户': 'No matching accounts',
    '、': ', ',
    'ACL 位 ': 'ACL bit ',
    '输入用户名': 'Username',
    '输入组名': 'Group name',
    '群组': 'Group',

    /* ---- backend messages (surfaced in toasts / previews) ---- */
    '路径无效': 'Invalid path',
    '请求格式错误': 'Bad request',
    '一次最多查询 2000 个路径': 'At most 2000 paths per request',
    '当前后端不支持原始输出': 'The current backend does not support raw output',
    '一次最多查询 2000 个主体': 'At most 2000 principals per request',
    '主体名称无效': 'Invalid principal name',
    '当前后端不支持主体解析': 'The current backend does not support principal lookup',
    '当前后端不支持账户列表': 'The current backend does not support account listing',
    '服务器不支持流式输出': 'The server does not support streaming',
    '来源路径无效': 'Invalid source path',
    '当前为只读模式（-readonly），不能修改权限': 'Read-only mode (-readonly): permissions cannot be changed',
    '没有要执行的命令': 'No commands to run',
    '命令数量过多': 'Too many commands',
    '主体名称不能为空': 'Principal name cannot be empty',
    '复制模式需要指定来源文件夹': 'Copy mode needs a source folder',
    '来源 {src} 没有显式权限条目，目标文件夹将只保留继承权限':
      'Source {src} has no explicit entries; targets will keep inherited permissions only',
    '没有可写入的权限条目': 'No permission entries to write',
    '没有选择任何文件夹': 'No folders selected',
    '没有解析到任何目标文件夹': 'No target folders resolved',
    '目标共 {n} 个，超过上限，只处理前 {m} 个': '{n} targets exceed the limit; processing the first {m}',
    '无法读取当前权限': 'Unable to read current permissions',
    '同时修改所有者': 'Owner is changed as well',
    '重新应用继承': 'Inheritance re-applied',
    '无变化，跳过': 'No change, skipped',
    '不支持的主体类型': 'Unsupported principal type',
    '未知的写入模式': 'Unknown write mode',
    '无法读取来源': 'Unable to read source'
  };

  // Template keys that are only reached through the patterns below.
  EN['请求失败 (HTTP {n})'] = 'Request failed (HTTP {n})';
  EN['读取子文件夹失败: {e}'] = 'Failed to read subfolders: {e}';
  EN['读取当前权限失败: {e}'] = 'Failed to read current permissions: {e}';
  EN['初始化失败: {e}'] = 'Initialization failed: {e}';
  EN['扫描出错：{e}'] = 'Scan error: {e}';
  EN['扫描失败：{e}'] = 'Scan failed: {e}';
  EN['NAS 上找不到这些用户/组：{list}'] = 'Not found on this NAS: {list}';
  EN['无法读取来源 {src} 的权限: {e}'] = 'Unable to read permissions of source {src}: {e}';
  EN['路径无效: {p}'] = 'Invalid path: {p}';
  EN['请求格式错误: {e}'] = 'Bad request: {e}';
  EN['拒绝执行非法命令: {c}'] = 'Refused to run an invalid command: {c}';
  EN['不支持的主体类型 "{k}"（只支持 user / group）'] = 'Unsupported principal type "{k}" (only user / group)';
  EN['未知的写入模式 "{m}"'] = 'Unknown write mode "{m}"';

  function translateList(s) {
    return String(s).split('、').map(function (x) { return tr(x.trim()); }).filter(Boolean).join(tr('、'));
  }

  // Patterns match the Simplified-Chinese source text and rebuild the message
  // through tr(), so every language gets its own template.
  var PATTERNS = [
    [/^请求失败 \(HTTP (\d+)\)$/, function (m) { return tr('请求失败 (HTTP {n})', { n: m[1] }); }],
    [/^读取子文件夹失败: ([\s\S]*)$/, function (m) { return tr('读取子文件夹失败: {e}', { e: m[1] }); }],
    [/^读取当前权限失败: ([\s\S]*)$/, function (m) { return tr('读取当前权限失败: {e}', { e: m[1] }); }],
    [/^初始化失败: ([\s\S]*)$/, function (m) { return tr('初始化失败: {e}', { e: m[1] }); }],
    [/^扫描出错：([\s\S]*)$/, function (m) { return tr('扫描出错：{e}', { e: m[1] }); }],
    [/^扫描失败：([\s\S]*)$/, function (m) { return tr('扫描失败：{e}', { e: m[1] }); }],
    [/^NAS 上找不到这些用户\/组：([\s\S]*)$/, function (m) { return tr('NAS 上找不到这些用户/组：{list}', { list: translateList(m[1]) }); }],
    [/^执行完成但返回错误：([\s\S]*)$/, function (m) { return tr('执行完成但返回错误：{e}', { e: m[1] }); }],
    [/^已扫描 (\d+) 个文件夹…$/, function (m) { return tr('已扫描 {n} 个文件夹…', { n: m[1] }); }],
    [/^完成：(\d+) 个文件夹，用时 ([\d.]+)s$/, function (m) { return tr('完成：{n} 个文件夹，用时 {s}s', { n: m[1], s: m[2] }); }],
    [/^已导出 (\d+) 个文件夹$/, function (m) { return tr('已导出 {n} 个文件夹', { n: m[1] }); }],
    [/^用户 · UID (\d+)$/, function (m) { return tr('用户') + ' · UID ' + m[1]; }],
    [/^群组 · GID (\d+)$/, function (m) { return tr('群组') + ' · GID ' + m[1]; }],
    [/^继承·第(\d+)层$/, function (m) { return tr('继承·第{n}层', { n: m[1] }); }],
    [/^所有者：(.+)$/, function (m) { return tr('所有者：') + m[1]; }],
    [/^权限：(.+)$/, function (m) { return tr('权限：') + translateList(m[1]); }],
    [/^应用于：(.+)$/, function (m) { return tr('应用于：') + tr(m[1]); }],
    [/^(\d+) 条显式 · (\d+) 条继承$/, function (m) { return tr('{n} 条显式 · {n2} 条继承', { n: m[1], n2: m[2] }); }],
    [/^显式权限（(\d+) 条）$/, function (m) { return tr('显式权限（{n} 条）', { n: m[1] }); }],
    [/^继承的权限（(\d+) 条）$/, function (m) { return tr('继承的权限（{n} 条）', { n: m[1] }); }],
    [/^复制此权限到选中项（(\d+)）$/, function (m) { return tr('复制此权限到选中项{n}', { n: tr('（{n}）', { n: m[1] }) }); }],
    [/^… 另有 (\d+) 个$/, function (m) { return tr('… 另有 {n} 个', { n: m[1] }); }],
    [/^将对 (\d+) 个文件夹修改权限，执行前会显示变更预览。$/, function (m) { return tr('将对 {n} 个文件夹修改权限，执行前会显示变更预览。', { n: m[1] }); }],
    [/^来源 (.+) 的 (\d+) 条显式权限：$/, function (m) { return tr('来源 {src} 的 {n} 条显式权限：', { src: m[1], n: m[2] }); }],
    [/^将把来源的显式权限“完全替换”到 (\d+) 个目标文件夹（先清空目标的显式条目）。$/, function (m) { return tr('将把来源的显式权限“完全替换”到 {n} 个目标文件夹（先清空目标的显式条目）。', { n: m[1] }); }],
    [/^共 (\d+) 个文件夹，(\d+) 条命令；(\d+) 个会发生变化。$/, function (m) { return tr('共 {a} 个文件夹，{b} 条命令；{c} 个会发生变化。', { a: m[1], b: m[2], c: m[3] }); }],
    [/^查看 (\d+) 条命令$/, function (m) { return tr('查看 {n} 条命令', { n: m[1] }); }],
    [/^执行（(\d+) 条命令）$/, function (m) { return tr('执行（{n} 条命令）', { n: m[1] }); }],
    [/^已完成：(\d+) 条成功，(\d+) 条失败$/, function (m) { return tr('已完成：{ok} 条成功，{f} 条失败', { ok: m[1], f: m[2] }); }],
    [/^备份时间 (.+) · 共 (\d+) 个文件夹，其中 (\d+) 个与当前不同。$/, function (m) { return tr('备份时间 {t} · 共 {n} 个文件夹，其中 {m} 个与当前不同。', { t: m[1], n: m[2], m: m[3] }); }],
    [/^找不到(群组|用户) (.+)，恢复时会跳过这一条$/, function (m) { return tr('找不到{kind} {name}，恢复时会跳过这一条', { kind: tr(m[1]), name: m[2] }); }],
    [/^(.+) 的 (gid|uid) 变了（备份 (\d+) → 当前 (\d+)）$/, function (m) { return tr('{name} 的 {field} 变了（备份 {a} → 当前 {b}）', { name: m[1], field: m[2], a: m[3], b: m[4] }); }],
    [/^不支持的主体类型 "(.+)"（只支持 user \/ group）$/, function (m) { return tr('不支持的主体类型 "{k}"（只支持 user / group）', { k: m[1] }); }],
    [/^未知的写入模式 "(.+)"$/, function (m) { return tr('未知的写入模式 "{m}"', { m: m[1] }); }],
    [/^无法读取来源 (.+) 的权限: ([\s\S]*)$/, function (m) { return tr('无法读取来源 {src} 的权限: {e}', { src: m[1], e: tr(m[2]) }); }],
    [/^来源 (.+) 没有显式权限条目，目标文件夹将只保留继承权限$/, function (m) { return tr('来源 {src} 没有显式权限条目，目标文件夹将只保留继承权限', { src: m[1] }); }],
    [/^目标共 (\d+) 个，超过上限，只处理前 (\d+) 个$/, function (m) { return tr('目标共 {n} 个，超过上限，只处理前 {m} 个', { n: m[1], m: m[2] }); }],
    [/^路径无效: (.+)$/, function (m) { return tr('路径无效: {p}', { p: m[1] }); }],
    [/^请求格式错误: ([\s\S]*)$/, function (m) { return tr('请求格式错误: {e}', { e: m[1] }); }],
    [/^拒绝执行非法命令: ([\s\S]*)$/, function (m) { return tr('拒绝执行非法命令: {c}', { c: m[1] }); }]
  ];

  var DICTS = window.PT_I18N_DICTS || {};
  DICTS.en = EN;
  window.PT_I18N_DICTS = DICTS;

  var HTML_LANG = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en', fr: 'fr', ru: 'ru', es: 'es', ar: 'ar' };

  // DSM language codes (chs/cht/enu/fre/rus/spn/ara...) and plain codes -> supported language.
  // Unsupported languages fall back to English.
  function normalizeLang(code) {
    code = String(code || '').trim().toLowerCase().replace(/_/g, '-');
    if (!code) return null;
    if (code === 'chs' || code === 'zh' || code === 'zh-cn' || code === 'zh-sg' || code === 'zh-hans') return 'zh-Hans';
    if (code === 'cht' || code === 'zh-tw' || code === 'zh-hk' || code === 'zh-mo' || code === 'zh-hant') return 'zh-Hant';
    if (code === 'enu' || code === 'eng' || code === 'en' || code.indexOf('en-') === 0) return 'en';
    if (code === 'fre' || code === 'fra' || code === 'fr' || code.indexOf('fr-') === 0) return 'fr';
    if (code === 'rus' || code === 'ru' || code.indexOf('ru-') === 0) return 'ru';
    if (code === 'spn' || code === 'spa' || code === 'es' || code.indexOf('es-') === 0) return 'es';
    if (code === 'ara' || code === 'arb' || code === 'ar' || code.indexOf('ar-') === 0) return 'ar';
    return null;
  }

  var LANG_NAMES = [
    ['zh-Hans', '简体中文'],
    ['zh-Hant', '繁體中文'],
    ['en', 'English'],
    ['fr', 'Français'],
    ['ru', 'Русский'],
    ['es', 'Español'],
    ['ar', 'العربية']
  ];

  // 套件模式：DSM 外壳把当前账号的 DSM 界面语言带进来（?lang=chs|cht|enu|fre|rus|spn|ara...）。
  // 带了这个参数就完全以 DSM 为准，不读浏览器语言、不读 localStorage，也不显示语言选择器。
  var dsmParam = null;
  try { dsmParam = new URLSearchParams(location.search).get('lang'); } catch (e) { /* ignore */ }
  var fromDSM = !!dsmParam;

  function getLang() {
    if (fromDSM) return normalizeLang(dsmParam) || 'en';
    // 独立版（不在 DSM 里）：先看用户手动选择，再按浏览器语言偏好顺序取第一个受支持的，否则英语
    var saved = null;
    try { saved = localStorage.getItem(STORE_KEY); } catch (e) { /* ignore */ }
    if (saved) {
      var s = normalizeLang(saved);
      if (s) return s;
    }
    var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || 'en'];
    for (var i = 0; i < list.length; i++) {
      var n = normalizeLang(list[i]);
      if (n) return n;
    }
    return 'en';
  }

  var lang = getLang();

  function setLang(code) {
    if (fromDSM) return; // 套件模式不允许在界面里改语言
    var n = normalizeLang(code);
    if (!n) return;
    try { localStorage.setItem(STORE_KEY, n); } catch (e) { /* ignore */ }
    location.reload();
  }

  // 独立版才显示语言选择器；套件模式（?lang=...）强制隐藏
  function setupLangSelect() {
    var sel = document.getElementById('langSelect');
    if (!sel) return;
    if (fromDSM) {
      sel.classList.add('hidden');
      if (sel.parentNode) sel.parentNode.removeChild(sel);
      return;
    }
    sel.textContent = '';
    for (var i = 0; i < LANG_NAMES.length; i++) {
      var opt = document.createElement('option');
      opt.value = LANG_NAMES[i][0];
      opt.textContent = LANG_NAMES[i][1];
      if (LANG_NAMES[i][0] === lang) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.classList.remove('hidden');
    sel.addEventListener('change', function () { setLang(sel.value); });
  }

  function dictLookup(text) {
    var d = DICTS[lang];
    if (d && Object.prototype.hasOwnProperty.call(d, text)) return d[text];
    if (lang !== 'en' && Object.prototype.hasOwnProperty.call(EN, text)) return EN[text];
    return text;
  }

  function tr(text, params) {
    var out = lang === 'zh-Hans' ? text : dictLookup(text);
    if (params) {
      out = out.replace(/\{(\w+)\}/g, function (m, k) {
        return params[k] !== undefined && params[k] !== null ? String(params[k]) : m;
      });
    }
    return out;
  }

  // Translate a complete string (used for text nodes and attribute values).
  function translateString(input) {
    if (lang === 'zh-Hans' || !input) return input;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(input);
    var lead = m[1], core = m[2], trail = m[3];
    if (!core || !/[\u4e00-\u9fff]/.test(core)) return input;
    var mapped = dictLookup(core);
    if (mapped !== core) return lead + mapped + trail;
    for (var i = 0; i < PATTERNS.length; i++) {
      var hit = PATTERNS[i][0].exec(core);
      if (hit) return lead + PATTERNS[i][1](hit) + trail;
    }
    return input;
  }

  var ATTRS = ['title', 'placeholder', 'aria-label'];

  function translateNode(node) {
    if (lang === 'zh-Hans' || !node) return;
    if (node.nodeType === 3) { // text
      var v = node.nodeValue;
      if (v && /[\u4e00-\u9fff]/.test(v)) {
        var nv = translateString(v);
        if (nv !== v) node.nodeValue = nv;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || node.tagName === 'DATALIST') return;
    var i;
    for (i = 0; i < ATTRS.length; i++) {
      var a = node.getAttribute && node.getAttribute(ATTRS[i]);
      if (a && /[\u4e00-\u9fff]/.test(a)) {
        var na = translateString(a);
        if (na !== a) node.setAttribute(ATTRS[i], na);
      }
    }
    if (node.tagName === 'OPTION' || node.tagName === 'OPTGROUP') {
      var label = node.getAttribute && node.getAttribute('label');
      if (label) {
        var nl = translateString(label);
        if (nl !== label) node.setAttribute('label', nl);
      }
    }
    if (node.shadowRoot) translateDom(node.shadowRoot);
    for (var c = node.firstChild; c; c = c.nextSibling) translateNode(c);
  }

  function translateDom(root) {
    if (lang === 'zh-Hans' || !root) return;
    if (root.nodeType === 3 || root.nodeType === 1) translateNode(root);
    if (root.nodeType === 11 || root.nodeType === 9) { // fragment / document
      for (var c = root.firstChild; c; c = c.nextSibling) translateNode(c);
    }
  }

  function startObserver() {
    if (lang === 'zh-Hans' || typeof MutationObserver === 'undefined') return;
    var obs = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var mu = mutations[i];
        if (mu.type === 'childList') {
          for (var j = 0; j < mu.addedNodes.length; j++) translateNode(mu.addedNodes[j]);
        } else if (mu.type === 'characterData') {
          translateNode(mu.target);
        } else if (mu.type === 'attributes') {
          translateNode(mu.target);
        }
      }
    });
    obs.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS.concat(['label'])
    });
  }

  function init() {
    document.documentElement.lang = HTML_LANG[lang] || lang;
    document.documentElement.dir = (lang === 'ar') ? 'rtl' : 'ltr';
    if (lang !== 'zh-Hans') {
      if (document.body) translateDom(document.body);
      document.title = tr(document.title);
    }
    setupLangSelect();
    startObserver();
  }

  window.PT_I18N = {
    lang: lang, fromDSM: fromDSM, tr: tr, translateDom: translateDom,
    normalizeLang: normalizeLang, setLang: setLang, patterns: PATTERNS
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
/* PermTree front-end: tree of shared folders with inline ACL summary. */
(() => {
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
  }
  for (const kid of kids.flat(9)) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

const tr = (s, p) => window.PT_I18N.tr(s, p);

const PERM_ORDER = 'rwxpdDaARWcCo';
const PERM_GROUP = { r: 'read', w: 'write', x: 'exec', p: 'write', d: 'write', D: 'write', a: 'read', A: 'write', R: 'read', W: 'write', c: 'admin', C: 'admin', o: 'admin' };
const PERM_LABEL = {
  c: '读取权限', C: '更改权限', o: '取得所有权',
  r: '列出文件夹/读取数据', a: '读取属性', R: '读取扩展属性',
  w: '创建文件/写入数据', p: '创建文件夹/追加数据', A: '写入属性', W: '写入扩展属性',
  D: '删除子文件夹和文件', d: '删除',
  x: '遍历文件夹/执行文件',
};

const S = {
  env: null,
  meta: { presets: [] },
  shares: [],
  nodes: new Map(),       // path -> {path, name, acl, children: []|undefined, kidsLoaded: bool}
  roots: [],
  activeShare: null,
  expanded: new Set(),
  loading: new Set(),
  selected: new Set(),
  filters: { explicit: false, deny: false, noInherit: false, noAcl: false, search: '' },
  view: localStorage.getItem('permtree_view') || 'compact',
  principals: { local: { users: [], groups: [] }, domain: { users: [], groups: [] }, loaded: false, loading: false },
  token: '',
  scanning: false,
  detailPath: null,
};

/* ---------------- helpers ---------------- */

function dirname(p) {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}
function basename(p) {
  return p.slice(p.lastIndexOf('/') + 1) || p;
}
function depthOf(p) {
  return p.split('/').filter(Boolean).length;
}
function permLevel(e) {
  if (!e.allow) return 'deny';
  const p = e.perms || '';
  if (p.includes('o') && p.includes('C')) return 'full';
  if (/[wpdD]/.test(p)) return 'rw';
  return 'ro';
}
function levelLabel(e) {
  switch (permLevel(e)) {
    case 'full': return tr('完全控制');
    case 'rw': return tr('读写');
    case 'ro': return tr('只读');
    default: return tr('拒绝访问');
  }
}
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ---------------- API ---------------- */

// When the page is served by DSM itself (/webman/3rdparty/permtree/www/), the
// API lives in api.cgi next to it. In standalone mode the Go server serves
// /api/* directly.
const API_CGI = (() => {
  const m = location.pathname.match(/^(.*\/3rdparty\/[^/]+)\//);
  return m ? m[1] + '/api.cgi' : '';
})();

function apiURL(path) {
  return API_CGI ? API_CGI + '?route=' + encodeURIComponent(path) : path;
}

async function api(path, { method = 'GET', body, allowFail = false } = {}) {
  const headers = {};
  if (S.token) headers['X-Token'] = S.token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(apiURL(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (res.status === 401) {
    askToken();
    throw new Error('需要访问令牌');
  }
  if (!res.ok && !allowFail) {
    throw new Error((data && data.error) || `请求失败 (HTTP ${res.status})`);
  }
  return data;
}

function askToken() {
  if (document.getElementById('tokenModal')) return;
  const input = h('input', { class: 'input', type: 'password', placeholder: '请输入访问令牌', autofocus: true });
  const body = h('div', {},
    h('p', { class: 'muted small' }, '服务端启用了访问令牌（-token）。请输入令牌后继续。'),
    h('div', { class: 'field' }, input));
  const overlay = modal({
    title: '需要令牌', small: true, body,
    footer: [h('button', {
      class: 'btn primary', onclick: () => {
        S.token = input.value.trim();
        localStorage.setItem('permtree_token', S.token);
        overlay.remove();
        boot();
      },
    }, '确定')],
  });
  overlay.id = 'tokenModal';
  input.focus();
}

/* ---------------- node store ---------------- */

function upsertNode(raw) {
  const path = raw.path;
  const prev = S.nodes.get(path);
  const node = {
    path,
    name: raw.name || basename(path),
    acl: raw.acl || (prev && prev.acl) || null,
    children: prev ? prev.children : undefined,
    kidsLoaded: prev ? prev.kidsLoaded : false,
  };
  S.nodes.set(path, node);
  return node;
}

async function loadInfo(path) {
  const info = await api('/api/info?path=' + encodeURIComponent(path));
  const node = S.nodes.get(path);
  if (node) node.acl = info;
  else upsertNode({ path, name: basename(path), acl: info });
  return info;
}

async function ensureChildren(path) {
  const node = S.nodes.get(path);
  if (!node || node.kidsLoaded) return;
  if (S.loading.has(path)) return;
  S.loading.add(path);
  render();
  try {
    const res = await api('/api/children?path=' + encodeURIComponent(path));
    const kids = (res.children || []).map((c) => {
      const n = upsertNode(c);
      n.kidsLoaded = n.kidsLoaded || false;
      return n;
    });
    node.children = kids.map((k) => k.path);
    node.kidsLoaded = true;
  } catch (e) {
    toast('读取子文件夹失败: ' + e.message, 4000);
    node.children = node.children || [];
  } finally {
    S.loading.delete(path);
    render();
  }
}

/* ---------------- rendering ---------------- */

function activeFilter() {
  const f = S.filters;
  return !!(f.explicit || f.deny || f.noInherit || f.noAcl || f.search.trim());
}

function matches(n) {
  const acl = n.acl || {};
  const es = acl.entries || [];
  const f = S.filters;
  if (f.explicit && !es.some((e) => e.level === 0)) return false;
  if (f.deny && !es.some((e) => !e.allow)) return false;
  if (f.noInherit && acl.inheriting) return false;
  if (f.noAcl && !(acl.error || acl.support === false)) return false;
  const q = f.search.trim().toLowerCase();
  if (q) {
    const hay = [n.path, acl.owner, acl.ownerKind].concat(es.map((e) => e.name + ' ' + e.kind)).join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function visibleSet() {
  if (!activeFilter()) return null;
  const keep = new Set();
  for (const [p, n] of S.nodes) {
    if (!matches(n)) continue;
    keep.add(p);
    let cur = dirname(p);
    while (cur && cur !== '/') {
      keep.add(cur);
      cur = dirname(cur);
    }
  }
  return keep;
}

/* ---------------- 统一用语与展示 ---------------- */

function isEveryone(e) {
  return e.kind === 'everyone' || (e.kind === 'group' && !e.name);
}

function principalKindLabel(e) {
  if (isEveryone(e)) return tr('所有人');
  switch (e.kind) {
    case 'user': return tr('用户');
    case 'group': return tr('群组');
    case 'owner': return tr('所有者');
    case 'authenticated_user': return tr('已认证用户');
    case 'system': return tr('系统');
    default: return e.kind || tr('未知');
  }
}

function principalName(e) {
  if (isEveryone(e)) return tr('所有人');
  return e.name || principalKindLabel(e);
}

function principalSub(e) {
  if (isEveryone(e) || !e.id) return '';
  return (e.kind === 'group' ? 'GID ' : 'UID ') + e.id;
}

// "用户 · UID 1024" / "群组 · GID 101" / "所有人"
function principalMeta(e) {
  const kind = principalKindLabel(e);
  const sub = principalSub(e);
  return sub ? kind + ' · ' + sub : kind;
}

function principalIcon(e) {
  if (e.kind === 'user') return '👤';
  return '👥';
}

// 把 13 位权限串拆成中文权限标签（与权限编辑器、File Station 同一套用语）
function permTags(perms) {
  const p = String(perms || '');
  const out = [];
  for (const c of PERM_ORDER) {
    if (!p.includes(c)) continue;
    out.push({ code: c, label: tr(PERM_LABEL[c] || c), group: PERM_GROUP[c] });
  }
  return out;
}

function permTagsEl(perms) {
  const tags = permTags(perms);
  const wrap = h('div', { class: 'ptags' });
  if (!tags.length) { wrap.append(h('span', { class: 'muted small' }, tr('无权限'))); return wrap; }
  for (const t of tags) wrap.append(h('span', { class: 'ptag ' + t.group, title: tr('ACL 位 ') + t.code }, t.label));
  return wrap;
}

// "应用于" 说明，与编辑器里的三个勾选项一一对应
function inheritText(flags) {
  const s = String(flags || '');
  const f = s.includes('f'), d = s.includes('d'), i = s.includes('i');
  if (!f && !d) return tr('仅此文件夹');
  const scope = [d ? '子文件夹' : '', f ? '文件' : ''].filter(Boolean).join('、');
  return tr(i ? '仅对子项生效（' + scope + '）' : scope);
}

const PERM_PRESET_BADGES = [
  ['rwxpdDaARWcCo', 'full', '完全控制'],
  ['rwxp--aARWc--', 'rw', '读写'],
  ['r-x---a-R-c--', 'ro', '只读'],
  ['r-x----------', 'list', '仅遍历'],
];

// 权限级别（对齐 File Station 权限列表里的“权限”列：完全控制/读取/写入/自定义）
function entryBadge(e) {
  if (!e.allow) return { cls: 'deny', label: tr('拒绝访问') };
  const p = String(e.perms || '');
  for (const [perm, cls, label] of PERM_PRESET_BADGES) if (p === perm) return { cls, label: tr(label) };
  return { cls: 'custom', label: tr('自定义') };
}

function levelText(e) {
  return e.level > 0 ? tr('继承·第{n}层', { n: e.level }) : tr('显式');
}

function chipFor(e) {
  const cls = ['chip', permLevel(e)];
  if (e.level > 0) cls.push('inh');
  const names = permTags(e.perms).map((t) => t.label).join(tr('、')) || tr('无');
  const title = tr('{name}（{meta}） · {level} · {type}\n应用于：{apply}\n权限：{perms}', {
    name: principalName(e), meta: principalMeta(e), level: levelLabel(e), type: levelText(e),
    apply: inheritText(e.inherit), perms: names,
  });
  return h('span', { class: cls.join(' '), title },
    h('span', { class: 'k' }, principalIcon(e)), principalName(e));
}

function statePill(acl, entries) {
  if (acl.error && !entries.length) {
    return h('span', { class: 'state-pill' }, h('i', { class: 'dot err' }), tr('读取失败'));
  }
  return h('span', {
    class: 'state-pill',
    title: acl.inheriting ? tr('继承开启：同时继承上级目录的权限') : tr('继承已关闭：只使用本层显式权限'),
  }, h('i', { class: 'dot ' + (acl.inheriting ? 'ok' : 'off') }), acl.inheriting ? tr('继承开启') : tr('继承已关闭'));
}

// 无法读取时的友好提示：按错误类型给出原因和下一步
function accessHint(acl) {
  const code = acl.errorCode || '';
  if (code === 'denied') {
    return {
      title: '没有访问权限',
      intro: '套件以系统内部用户 sc-permtree 的身份读取权限，需要先在 DSM 里给它授权：',
      steps: [
        '控制面板 → 共享文件夹 → 选择共享文件夹 → 编辑 → 权限 → 用户类型选「系统内部用户」→ 勾选 sc-permtree → 选择「完全控制」→ 确定。',
        '如果只是个别子文件夹读不到，通常是它关闭了继承：到这个子文件夹的权限设置里单独授权，或恢复继承。',
      ],
    };
  }
  if (code === 'linux_mode' || code === 'no_acl') {
    return {
      title: '该文件夹未启用 Windows ACL',
      steps: ['可在 控制面板 → 共享文件夹 → 操作 → 转换为 Windows ACL，然后再重新读取。'],
    };
  }
  if (code === 'not_found') {
    return { title: '路径不存在', steps: ['文件夹可能已被移动或删除，请刷新后重试。'] };
  }
  return {
    title: acl.error || '无法读取权限',
    steps: ['请确认 sc-permtree 对该文件夹有访问权限；如果刚授权，点下面的「重新读取」。'],
  };
}

function hintBox(acl, path) {
  const info = accessHint(acl);
  const steps = info.steps || [];
  const numbered = steps.length > 1 || !!info.intro;
  return h('div', { class: 'hint-box' },
    h('div', { class: 'hint-title' }, '⚠ ' + tr(info.title)),
    info.intro ? h('div', { class: 'hint-step' }, tr(info.intro)) : null,
    steps.map((s, i) => h('div', { class: 'hint-step' }, (numbered ? (i + 1) + '. ' : '') + tr(s))),
    h('div', { class: 'hint-actions' },
      h('button', {
        class: 'btn ghost small', type: 'button',
        onclick: (ev) => { ev.stopPropagation(); retryPath(path); },
      }, '重新读取')));
}

async function retryPath(path) {
  const node = S.nodes.get(path);
  if (!node) return;
  node.kidsLoaded = false;
  try { await loadInfo(path); } catch (e) { toast(e.message, 4000); }
  await ensureChildren(path);
  render();
  if (S.detailPath === path) openDetail(path);
}

function deleteEntryButton(e, path, explicit) {
  return h('button', {
    class: 'iconbtn', title: '删除这条显式权限',
    onclick: (ev) => {
      ev.stopPropagation();
      const remain = explicit.filter((x) => x !== e);
      openPatchPlan([{
        path, mode: 'replace',
        entries: remain.map((x) => ({ kind: x.kind, name: x.name, allow: x.allow, perms: x.perms, inherit: x.inherit })),
      }]);
    },
  }, '✕');
}

function aclEntryRow(e, depth, path, explicit) {
  const row = h('div', { class: 'row acerow' + (e.level > 0 ? ' inh' : '') });
  row.append(h('div', { class: 'c-sel' }));
  const sub = principalSub(e);
  row.append(h('div', { class: 'c-name', style: `padding-inline-start:${depth * 16 + 34}px`, title: principalName(e) + '（' + principalMeta(e) + '）' },
    h('span', { class: 'nicon' }, principalIcon(e)),
    h('span', { class: 'nname' }, principalName(e)),
    sub ? h('span', { class: 'principal-kind' }, sub) : null));
  row.append(h('div', { class: 'c-owner' },
    h('span', { class: 'rule ' + (e.allow ? 'allow' : 'deny') }, e.allow ? '允许' : '拒绝')));
  const badge = entryBadge(e);
  const permNames = permTags(e.perms).map((t) => t.label).join(tr('、')) || tr('无');
  row.append(h('div', { class: 'c-perms' },
    h('span', { class: 'level-badge ' + badge.cls, title: tr('权限：') + permNames }, badge.label)));
  row.append(h('div', { class: 'c-apply', title: tr('应用于：') + inheritText(e.inherit) }, inheritText(e.inherit)));
  row.append(h('div', { class: 'c-type' },
    h('span', { class: 'type-tag' + (e.level > 0 ? ' inh' : '') }, levelText(e))));
  const act = h('div', { class: 'c-act' });
  if (e.level === 0) act.append(deleteEntryButton(e, path, explicit));
  row.append(act);
  row.addEventListener('click', () => openDetail(path));
  return row;
}

// 表头：紧凑视图与明细视图各一套列
const HEAD_COMPACT = [
  ['c-sel', ''], ['c-name', '名称'], ['c-owner', '所有者'], ['c-perms', '权限概览'], ['c-state', '状态'], ['c-act', ''],
];
const HEAD_DETAIL = [
  ['c-sel', ''], ['c-name', '名称/主体'], ['c-owner', '所有者/规则'], ['c-perms', '权限'],
  ['c-apply', '状态/应用于'], ['c-type', '类型'], ['c-act', ''],
];

function renderHead() {
  const head = $('#treeHead');
  head.textContent = '';
  head.className = 'row head' + (S.view === 'detail' ? ' detail' : '');
  const cols = S.view === 'detail' ? HEAD_DETAIL : HEAD_COMPACT;
  for (const [cls, label] of cols) head.append(h('div', { class: cls }, label));
}

function fitChips(box) {
  const chips = Array.from(box.children);
  if (chips.length < 2 || !chips[0].classList.contains('chip')) return;
  const more = h('span', { class: 'chip more gone' });
  box.append(more);
  const fits = () => box.scrollWidth <= box.clientWidth + 1;
  let hidden = 0;
  for (let i = chips.length - 1; i >= 0; i--) {
    if (fits()) break;
    chips[i].classList.add('gone');
    hidden++;
    more.classList.remove('gone');
    more.textContent = '+' + hidden;
    more.title = chips.slice(i).map((c) => c.textContent).join('、');
  }
  if (hidden === 0) more.remove();
}

function render() {
  const tree = $('#tree');
  const vis = visibleSet();
  const scrollTop = document.querySelector('.content').scrollTop;
  renderHead();
  tree.textContent = '';
  tree.className = 'tree' + (S.view === 'detail' ? ' detail-view' : '');
  const frag = document.createDocumentFragment();

  const roots = S.roots.length ? S.roots : [];
  for (const r of roots) {
    const n = S.nodes.get(r);
    if (!n) continue;
    renderNode(n, 0, frag, vis);
  }
  tree.append(frag);
  for (const box of tree.querySelectorAll('.row:not(.acerow) .c-perms')) fitChips(box);
  $$('#viewToggle button').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view));
  $('#empty').classList.toggle('hidden', roots.length > 0);
  $('#treeHead').classList.toggle('hidden', roots.length === 0);
  document.querySelector('.content').scrollTop = scrollTop;
  updateStats();
  updateSelBar();
}

function renderNode(node, depth, frag, vis) {
  if (vis && !vis.has(node.path)) return;
  const detail = S.view === 'detail';
  const kids = node.children || [];
  const isOpen = S.expanded.has(node.path) || (vis && kids.length > 0);
  const hasKidsHint = kids.length > 0 || !node.kidsLoaded;
  const acl = node.acl || {};
  const entries = acl.entries || [];
  const explicit = entries.filter((e) => e.level === 0);
  const inherited = entries.filter((e) => e.level > 0);

  const row = h('div', {
    class: 'row' + (S.selected.has(node.path) ? ' selected' : ''),
    dataset: { path: node.path },
  });

  const cb = h('input', { type: 'checkbox', class: 'rowcb', 'aria-label': '选择' });
  cb.checked = S.selected.has(node.path);
  cb.addEventListener('click', (ev) => ev.stopPropagation());
  cb.addEventListener('change', () => {
    if (cb.checked) S.selected.add(node.path); else S.selected.delete(node.path);
    row.classList.toggle('selected', cb.checked);
    updateSelBar();
  });
  row.append(h('div', { class: 'c-sel' }, cb));

  const twisty = h('button', {
    class: 'twisty' + (isOpen ? ' open' : '') + (hasKidsHint ? '' : ' leaf'),
    title: '展开 / 折叠',
  }, '▶');
  twisty.addEventListener('click', (ev) => { ev.stopPropagation(); toggleNode(node.path); });

  const nameWrap = h('div', { class: 'c-name', style: `padding-inline-start:${depth * 16}px` },
    twisty,
    h('span', { class: 'nicon' }, acl.error ? '⚠️' : '📁'),
    h('span', { class: 'nname', title: node.path }, node.name));
  if (depth === 0) nameWrap.append(h('span', { class: 'npath' }, node.path));
  nameWrap.querySelector('.nname').addEventListener('click', (ev) => {
    ev.stopPropagation();
    openDetail(node.path);
  });
  row.append(nameWrap);

  row.append(h('div', { class: 'c-owner', title: acl.owner ? '所有者：' + acl.owner : '' },
    acl.owner || (acl.ownerUnknown ? '未知' : '—')));

  const shown = explicit.concat(inherited);
  const permsCell = h('div', { class: 'c-perms' });
  if (detail) {
    permsCell.append(h('span', { class: 'muted small' },
      shown.length ? `${explicit.length} 条显式 · ${inherited.length} 条继承` : (acl.error ? acl.error : '无权限条目')));
    row.append(permsCell);
    row.append(h('div', { class: 'c-apply' }, statePill(acl, entries)));
    row.append(h('div', { class: 'c-type' }));
  } else {
    shown.forEach((e) => permsCell.append(chipFor(e)));
    if (!shown.length) permsCell.append(h('span', { class: 'muted small' }, acl.error ? acl.error : '无权限条目'));
    row.append(permsCell);
    row.append(h('div', { class: 'c-state' }, statePill(acl, entries)));
  }

  const act = h('div', { class: 'c-act' }, h('div', { class: 'rowbtns' },
    h('button', { class: 'iconbtn', title: '查看详情', onclick: (ev) => { ev.stopPropagation(); openDetail(node.path); } }, '👁'),
    h('button', {
      class: 'iconbtn', title: '设置权限',
      onclick: (ev) => { ev.stopPropagation(); openPermEditor([node.path], node.path); },
    }, '✎')));
  row.append(act);

  row.addEventListener('click', () => openDetail(node.path));
  frag.append(row);

  if (detail && shown.length) {
    const rows = S.filters.hideInherited ? explicit : shown;
    for (const e of rows) frag.append(aclEntryRow(e, depth, node.path, explicit));
  }

  if (S.loading.has(node.path)) {
    frag.append(h('div', { class: 'childnote', style: `padding-inline-start:${depth * 16 + 40}px` }, '读取中…'));
    return;
  }
  if (isOpen) {
    const unreadable = !!acl.error || (acl.support === false && entries.length === 0);
    if (unreadable) {
      frag.append(h('div', { class: 'hint-row', style: `padding-inline-start:${depth * 16 + 34}px` }, hintBox(acl, node.path)));
    } else if (kids.length === 0 && !S.loading.has(node.path) && node.kidsLoaded) {
      frag.append(h('div', { class: 'childnote', style: `padding-inline-start:${depth * 16 + 40}px` }, '（没有子文件夹）'));
    }
    for (const kp of kids) {
      const k = S.nodes.get(kp);
      if (k) renderNode(k, depth + 1, frag, vis);
    }
  }
}

async function toggleNode(path) {
  if (S.expanded.has(path)) S.expanded.delete(path);
  else {
    S.expanded.add(path);
    await ensureChildren(path);
  }
  render();
}

function updateStats() {
  let nodes = 0, explicit = 0, deny = 0, noInh = 0;
  for (const n of S.nodes.values()) {
    nodes++;
    const acl = n.acl || {};
    const es = acl.entries || [];
    explicit += es.filter((e) => e.level === 0).length;
    deny += es.filter((e) => !e.allow).length;
    if (acl.entries && acl.inheriting === false) noInh++;
  }
  $('#statNodes').textContent = nodes;
  $('#statExplicit').textContent = explicit;
  $('#statDeny').textContent = deny;
  $('#statNoInherit').textContent = noInh;
}

function updateSelBar() {
  const n = S.selected.size;
  $('#selActions').classList.toggle('hidden', n === 0);
  $('#selCount').textContent = n;
}

/* ---------------- shares ---------------- */

async function loadShares() {
  const box = $('#shareList');
  box.textContent = '';
  box.append(h('div', { class: 'muted small' }, '加载中…'));
  try {
    const res = await api('/api/shares');
    S.shares = res.shares || [];
    box.textContent = '';
    if (!S.shares.length) {
      box.append(h('div', { class: 'muted small' }, '没有找到共享文件夹'));
      return;
    }
    for (const s of S.shares) {
      const b = h('button', { class: 'share-item', dataset: { path: s.path } },
        h('span', { class: 'ico' }, '🗂'), h('span', {}, s.name));
      b.addEventListener('click', () => openShare(s.path));
      box.append(b);
    }
    markActiveShare();
  } catch (e) {
    box.textContent = '';
    box.append(h('div', { class: 'error-box' }, e.message));
  }
}

function markActiveShare() {
  $$('.share-item').forEach((el) => el.classList.toggle('active', el.dataset.path === S.activeShare));
}

async function openShare(path) {
  S.activeShare = path;
  markActiveShare();
  S.roots = [path];
  S.expanded.add(path);
  if (!S.nodes.has(path)) {
    try {
      await loadInfo(path);
    } catch (e) {
      toast(e.message, 4000);
    }
  }
  await ensureChildren(path);
  render();
}

/* ---------------- detail drawer ---------------- */

function openDetail(path) {
  const node = S.nodes.get(path);
  if (!node) return;
  S.detailPath = path;
  const acl = node.acl || {};
  const entries = acl.entries || [];
  const explicit = entries.filter((e) => e.level === 0);
  const inherited = entries.filter((e) => e.level > 0);
  const drawer = $('#drawer');
  drawer.textContent = '';

  const ro = !!(S.env && S.env.readonly);
  const actions = h('div', { class: 'drawer-actions' },
    h('button', { class: 'btn primary small', disabled: ro, onclick: () => openPermEditor([path], path) }, '设置权限'),
    h('button', {
      class: 'btn ghost small', disabled: ro,
      onclick: () => {
        const targets = [...S.selected].filter((p) => p !== path);
        if (!targets.length) { toast('请先在树里勾选要套用权限的目标文件夹'); return; }
        openCopyPerm(path, targets);
      },
    }, `复制此权限到选中项${S.selected.size > 1 ? `（${S.selected.size - (S.selected.has(path) ? 1 : 0)}）` : ''}`),
    h('button', { class: 'btn ghost small', disabled: ro, onclick: () => runSimplePlan([path], { mode: 'none', fixInherit: true }) }, '恢复继承'),
    h('button', { class: 'btn ghost small danger', disabled: ro, onclick: () => runSimplePlan([path], { mode: 'none', clearAll: true }) }, '清除显式权限'));

  const head = h('div', { class: 'drawer-head' },
    h('div', { class: 'drawer-title' },
      h('div', {},
        h('h2', {}, node.name),
        h('div', { class: 'drawer-path' }, path)),
      h('button', {
        class: 'btn ghost small drawer-close', title: '关闭',
        onclick: () => { drawer.classList.add('hidden'); S.detailPath = null; },
      }, '✕')));

  const ownerKindLabel = acl.ownerKind === 'group' ? '群组' : '用户';
  const ownerText = acl.owner
    ? tr('{owner}（{kind}{id}）', { owner: acl.owner, kind: tr(ownerKindLabel), id: acl.ownerId ? ' · UID ' + acl.ownerId : '' })
    : (acl.ownerUnknown ? '未知（账户可能已删除）' : '—');
  const meta = h('div', { class: 'meta-grid' },
    h('div', { class: 'k' }, '所有者'), h('div', {}, ownerText),
    h('div', { class: 'k' }, '继承状态'),
    h('div', {}, acl.inheriting ? '继承开启（同时继承上级目录的权限）' : '继承已关闭（只使用本层显式权限）'),
    h('div', { class: 'k' }, 'ACL 支持'), h('div', {}, acl.support === false ? '未启用 / 不可用' : 'Windows ACL'),
    h('div', { class: 'k' }, '条目'), h('div', {}, `${explicit.length} 条显式 · ${inherited.length} 条继承`));
  if (acl.archive && acl.archive.length) {
    meta.append(h('div', { class: 'k' }, 'ACL 标记'), h('div', { class: 'inherit-tag' }, acl.archive.join(', ')));
  }
  if (acl.error) {
    meta.append(h('div', { class: 'k' }, '提示'), h('div', {}, hintBox(acl, path)));
  }

  const body = h('div', { class: 'drawer-body' }, meta);

  body.append(h('div', { class: 'section-title' }, `显式权限（${explicit.length} 条）`));
  body.append(explicit.length ? aceTable(explicit, true, path) : h('div', { class: 'muted small' }, '没有显式权限，全部继承自上级目录。'));

  body.append(h('div', { class: 'section-title' }, `继承的权限（${inherited.length} 条）`));
  body.append(inherited.length ? aceTable(inherited, false, path) : h('div', { class: 'muted small' }, '没有继承条目。'));

  body.append(actions);
  drawer.append(head, body);
  drawer.classList.remove('hidden');
  drawer.setAttribute('aria-hidden', 'false');
}

function aceTable(list, allowDelete, path) {
  const wrap = h('div', { class: 'ace-list' });
  for (const e of list) {
    const del = allowDelete
      ? h('button', {
        class: 'iconbtn ace-del', title: '删除这条显式权限',
        onclick: () => {
          const remain = list.filter((x) => x !== e);
          openPatchPlan([{
            path, mode: 'replace',
            entries: remain.map((x) => ({ kind: x.kind, name: x.name, allow: x.allow, perms: x.perms, inherit: x.inherit })),
          }]);
        },
      }, '✕')
      : h('span', { class: 'type-tag' + (e.level > 0 ? ' inh' : '') }, levelText(e));
    wrap.append(h('div', { class: 'ace-item' + (e.level > 0 ? ' inh' : '') },
      h('div', { class: 'ace-top' },
        h('span', { class: 'ace-who' },
          h('span', { class: 'pk' }, principalIcon(e)),
          principalName(e)),
        h('span', { class: 'rule ' + (e.allow ? 'allow' : 'deny') }, e.allow ? '允许' : '拒绝'),
        h('span', { class: 'spacer' }),
        del),
      h('div', { class: 'ace-meta' },
        h('span', {}, principalMeta(e)),
        h('span', {}, tr('应用于：') + inheritText(e.inherit)),
        e.level === 0 ? h('span', {}, '显式') : null),
      h('div', { class: 'ace-perms' }, permTagsEl(e.perms))));
  }
  return wrap;
}

/* ---------------- permission editor ---------------- */

function knownPrincipals() {
  const users = new Map(), groups = new Map();
  for (const n of S.nodes.values()) {
    for (const e of (n.acl && n.acl.entries) || []) {
      const m = e.kind === 'group' ? groups : users;
      m.set(e.name, (m.get(e.name) || 0) + 1);
    }
  }
  return { users: [...users.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]).filter(Boolean),
           groups: [...groups.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]).filter(Boolean) };
}

async function loadPrincipals() {
  if (S.principals.loaded || S.principals.loading) return;
  S.principals.loading = true;
  try {
    const res = await api('/api/principals');
    S.principals.local = res.local || { users: [], groups: [] };
    S.principals.domain = res.domain || { users: [], groups: [] };
    S.principals.loaded = true;
  } catch (e) {
    // NAS 账户列表拿不到时，退回到“ACL 里见过的名字”
  } finally {
    S.principals.loading = false;
  }
}

// 账号分组：本地 / 域（AD）分开，ACL 里见过但枚举没拿到的名字作为兜底追加。
function principalGroups(kind) {
  const k = kind === 'group' ? 'groups' : 'users';
  const local = (S.principals.local && S.principals.local[k]) || [];
  const domain = (S.principals.domain && S.principals.domain[k]) || [];
  const seen = new Set();
  const out = [];
  const addGroup = (key, label, items) => {
    const list = [];
    for (const it of items) {
      const name = String((it && it.name) || '').trim();
      const lower = name.toLowerCase();
      if (!name || seen.has(lower)) continue;
      seen.add(lower);
      list.push({ name, id: it.id || 0 });
    }
    if (list.length) out.push({ key, label, items: list });
  };
  addGroup('local', tr(kind === 'group' ? '本地群组' : '本地用户'), local);
  addGroup('domain', tr(kind === 'group' ? '域群组' : '域用户'), domain);
  const known = knownPrincipals();
  const fromAcl = (kind === 'group' ? known.groups : known.users).map((name) => ({ name, id: 0 }));
  const localAcl = [], domainAcl = [];
  for (const it of fromAcl) (it.name.includes('\\') ? domainAcl : localAcl).push(it);
  const extra = tr('（来自已加载的权限）');
  addGroup('local', tr(kind === 'group' ? '本地群组' : '本地用户') + extra, localAcl);
  addGroup('domain', tr(kind === 'group' ? '域群组' : '域用户') + extra, domainAcl);
  return out;
}

function principalCount(kind) {
  let local = 0, domain = 0;
  for (const g of principalGroups(kind)) {
    if (g.key === 'domain') domain += g.items.length; else local += g.items.length;
  }
  return { local, domain };
}

function placeholderFor(kind) {
  const c = principalCount(kind);
  const base = tr(kind === 'group' ? '输入组名' : '输入用户名');
  if (!c.local && !c.domain) return base + tr('（可输入或从下拉选择）');
  return base + tr('（本地 {local} · 域 {domain}）', { local: c.local, domain: c.domain });
}

const PICKER_PAGE = 40;

// Live pickers (see attachPrincipalPicker); modal() destroys the pickers
// that belong to a modal when it closes.
const livePickers = new Set();

// 可搜索的下拉选择器：按 本地 / 域 分组、输入即过滤、滚动到底再渲染下一批（不限制总条数）。
// 菜单挂在 body 上并用 fixed 定位，避免被弹窗的滚动容器裁掉。
// 返回 { close, destroy, input }；destroy() 注销全部全局监听器并移除菜单。
function attachPrincipalPicker(input, getKind, onPick) {
  const menu = h('div', { class: 'picker-menu hidden', role: 'listbox' });
  document.body.append(menu);
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');

  const st = { open: false, flat: [], rendered: 0 };

  const buildFlat = (filter) => {
    const q = String(filter || '').trim().toLowerCase();
    const flat = [];
    for (const g of principalGroups(getKind())) {
      const items = q ? g.items.filter((it) => it.name.toLowerCase().includes(q)) : g.items;
      if (!items.length) continue;
      flat.push({ header: g.label, count: items.length });
      for (const it of items) flat.push({ item: it, group: g.key });
    }
    st.flat = flat;
    st.rendered = 0;
  };

  const renderMore = () => {
    const end = Math.min(st.flat.length, st.rendered + PICKER_PAGE);
    const frag = document.createDocumentFragment();
    for (let i = st.rendered; i < end; i++) {
      const row = st.flat[i];
      if (row.header) {
        frag.append(h('div', { class: 'picker-head' }, row.header + ' (' + row.count + ')'));
      } else {
        const el = h('div', { class: 'picker-item' + (row.item.name === input.value ? ' sel' : ''), role: 'option' },
          h('span', { class: 'picker-name' }, row.item.name),
          row.item.id ? h('span', { class: 'picker-id' }, '#' + row.item.id) : null);
        el.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(row.item.name); });
        frag.append(el);
      }
    }
    menu.append(frag);
    st.rendered = end;
  };

  const position = () => {
    const r = input.getBoundingClientRect();
    menu.style.left = Math.max(8, r.left) + 'px';
    menu.style.width = Math.max(220, r.width) + 'px';
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    if (below < 180 && above > below) {
      menu.style.top = 'auto';
      menu.style.bottom = Math.max(8, window.innerHeight - r.top + 4) + 'px';
      menu.style.maxHeight = Math.min(300, above) + 'px';
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = (r.bottom + 4) + 'px';
      menu.style.maxHeight = Math.min(300, Math.max(120, below)) + 'px';
    }
  };

  const openMenu = (filter) => {
    st.open = true;
    buildFlat(filter);
    menu.textContent = '';
    menu.classList.remove('hidden');
    renderMore();
    if (!st.flat.length) menu.append(h('div', { class: 'picker-empty' }, tr('没有匹配的账户')));
    position();
    menu.scrollTop = 0;
  };

  const closeMenu = () => {
    if (!st.open) return;
    st.open = false;
    menu.classList.add('hidden');
  };

  const pick = (name) => {
    input.value = name;
    st.suppress = true;
    closeMenu();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (onPick) onPick(name);
  };

  menu.addEventListener('scroll', () => {
    if (st.rendered >= st.flat.length) return;
    if (menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 30) renderMore();
  });
  input.addEventListener('focus', () => openMenu(''));
  input.addEventListener('click', () => { if (!st.open) openMenu(''); });
  input.addEventListener('input', () => {
    if (st.suppress) { st.suppress = false; return; }
    openMenu(input.value);
  });
  input.addEventListener('blur', () => setTimeout(closeMenu, 120));
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { closeMenu(); ev.stopPropagation(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!st.open) openMenu(input.value);
      ev.preventDefault();
      let items = Array.from(menu.querySelectorAll('.picker-item'));
      if (!items.length) return;
      let idx = items.findIndex((el) => el.classList.contains('active'));
      if (idx >= 0) items[idx].classList.remove('active');
      idx = ev.key === 'ArrowDown' ? idx + 1 : idx - 1;
      if (idx >= items.length && st.rendered < st.flat.length) {
        renderMore();
        items = Array.from(menu.querySelectorAll('.picker-item'));
      }
      if (idx < 0) idx = 0;
      if (idx >= items.length) idx = items.length - 1;
      items[idx].classList.add('active');
      items[idx].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (ev.key === 'Enter' && st.open) {
      const items = Array.from(menu.querySelectorAll('.picker-item'));
      const active = items.find((el) => el.classList.contains('active'));
      const only = items.length === 1 && input.value.trim() ? items[0] : null;
      const target = active || only;
      if (target) { ev.preventDefault(); pick(target.querySelector('.picker-name').textContent); }
    }
  });
  const onDocMousedown = (ev) => {
    if (ev.target !== input && !menu.contains(ev.target)) closeMenu();
  };
  const onWinClick = (ev) => {
    if (ev.target !== input && !menu.contains(ev.target)) closeMenu();
  };
  const reposition = () => { if (st.open) position(); };
  document.addEventListener('mousedown', onDocMousedown);
  window.addEventListener('click', onWinClick);
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  const destroy = () => {
    document.removeEventListener('mousedown', onDocMousedown);
    window.removeEventListener('click', onWinClick);
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
    menu.remove();
    livePickers.delete(api);
  };
  const api = { close: closeMenu, destroy, input };
  livePickers.add(api);
  return api;
}

const PERM_SECTIONS = [
  { id: 'admin', title: '管理', codes: ['c', 'C', 'o'] },
  { id: 'exec', title: '执行', codes: ['x'] },
  { id: 'read', title: '读取', codes: ['r', 'a', 'R'], wide: true },
  { id: 'write', title: '写入', codes: ['w', 'p', 'A', 'W', 'D', 'd'], wide: true },
];

// "应用于" flags: f = 文件, d = 子文件夹, i = 仅对子项生效, n = 不向下传播（仅此文件夹）。
function parseInherit(s) {
  const has = (c) => String(s || '').includes(c);
  const f = has('f');
  const d = has('d');
  return { f, d, i: (f || d) && has('i') };
}

function buildInherit(f, d, i) {
  if (!f && !d) return '---n';
  return (f ? 'f' : '-') + (d ? 'd' : '-') + (i ? 'i' : '-') + '-';
}

function entryRow(values, onChange) {
  const v = Object.assign({ kind: 'user', name: '', allow: true, perms: 'r-x---a-R-c--', inherit: 'fd--' }, values);

  const kindSel = h('select', { class: 'input', title: '主体类型' },
    h('option', { value: 'user' }, '用户'), h('option', { value: 'group' }, '群组'));
  kindSel.value = v.kind;
  const nameInp = h('input', { class: 'input', placeholder: placeholderFor(v.kind), value: v.name });
  attachPrincipalPicker(nameInp, () => kindSel.value);
  const ruleSel = h('select', { class: 'input', title: '允许 / 拒绝' },
    h('option', { value: 'allow' }, '允许'), h('option', { value: 'deny' }, '拒绝'));
  ruleSel.value = v.allow ? 'allow' : 'deny';
  const presetSel = h('select', { class: 'input', title: '常用权限模板' });
  presetSel.append(h('option', { value: '' }, '常用权限：自定义'));
  for (const p of S.meta.presets || []) presetSel.append(h('option', { value: p.id }, p.label));

  const delBtn = h('button', { class: 'iconbtn', type: 'button', title: '删除这个条目' }, '✕');
  const head = h('div', { class: 'entry-head' }, kindSel, nameInp, ruleSel, presetSel, delBtn);

  // ---- 权限：按 管理 / 读取 / 写入 / 执行 分组的复选框（对齐 File Station 权限编辑器的分类） ----
  const permSet = new Set(String(v.perms || '').split('').filter((c) => PERM_ORDER.includes(c)));
  const permBoxes = [];
  const groupsBox = h('div', { class: 'perm-groups' });
  for (const sec of PERM_SECTIONS) {
    const body = h('div', { class: 'pg-body' });
    for (const code of sec.codes) {
      const cb = h('input', { type: 'checkbox' });
      cb.checked = permSet.has(code);
      cb.addEventListener('change', () => {
        if (cb.checked) permSet.add(code); else permSet.delete(code);
        presetSel.value = '';
        sync();
      });
      permBoxes.push(cb);
      body.append(h('label', { class: 'perm-check' }, cb, h('span', {}, PERM_LABEL[code] || code)));
    }
    groupsBox.append(h('div', { class: 'perm-group ' + sec.id + (sec.wide ? ' wide' : '') },
      h('div', { class: 'pg-title' }, sec.title), body));
  }

  // ---- 应用于（继承范围） ----
  const st = parseInherit(v.inherit);
  const cbSub = h('input', { type: 'checkbox' }); cbSub.checked = st.d;
  const cbFile = h('input', { type: 'checkbox' }); cbFile.checked = st.f;
  const cbOnly = h('input', { type: 'checkbox' }); cbOnly.checked = st.i;
  const applyNote = h('span', { class: 'apply-note' });
  const applyRow = h('div', { class: 'entry-apply' },
    h('span', { class: 'apply-title' }, '应用于'),
    h('label', { class: 'perm-check' }, cbSub, h('span', {}, '子文件夹')),
    h('label', { class: 'perm-check' }, cbFile, h('span', {}, '文件')),
    h('label', { class: 'perm-check', title: '只对子项生效，本文件夹自身不添加这条权限' }, cbOnly, h('span', {}, '仅对子项生效')),
    applyNote);

  const updateApplyUI = () => {
    const any = cbSub.checked || cbFile.checked;
    cbOnly.disabled = !any;
    if (!any) cbOnly.checked = false;
    applyNote.textContent = inheritText(buildInherit(cbSub.checked, cbFile.checked, cbOnly.checked));
  };
  const onUserApply = () => { updateApplyUI(); presetSel.value = ''; sync(); };
  cbSub.addEventListener('change', onUserApply);
  cbFile.addEventListener('change', onUserApply);
  cbOnly.addEventListener('change', onUserApply);

  const wrap = h('div', { class: 'entry-editor' }, head, applyRow, groupsBox);
  delBtn.addEventListener('click', () => { wrap.remove(); onChange && onChange(); });

  function currentPerms() {
    return PERM_ORDER.split('').map((c) => (permSet.has(c) ? c : '-')).join('');
  }
  function showPerms(perms) {
    permSet.clear();
    for (const c of String(perms || '')) if (PERM_ORDER.includes(c)) permSet.add(c);
    let k = 0;
    for (const sec of PERM_SECTIONS) {
      for (const code of sec.codes) {
        permBoxes[k].checked = permSet.has(code);
        k++;
      }
    }
  }
  function showInherit(inherit) {
    const s = parseInherit(inherit);
    cbSub.checked = s.d;
    cbFile.checked = s.f;
    cbOnly.checked = s.i;
    updateApplyUI();
  }

  function sync() {
    v.kind = kindSel.value;
    v.name = nameInp.value.trim();
    v.allow = ruleSel.value === 'allow';
    v.perms = currentPerms();
    v.inherit = buildInherit(cbSub.checked, cbFile.checked, cbOnly.checked);
    onChange && onChange();
  }

  kindSel.addEventListener('change', () => {
    nameInp.placeholder = placeholderFor(kindSel.value);
    sync();
  });
  nameInp.addEventListener('input', sync);
  ruleSel.addEventListener('change', sync);

  presetSel.addEventListener('change', () => {
    const p = (S.meta.presets || []).find((x) => x.id === presetSel.value);
    if (!p) return;
    showPerms(p.perms);
    ruleSel.value = p.deny ? 'deny' : 'allow';
    showInherit(p.inherit);
    sync();
  });

  updateApplyUI();

  wrap._get = () => {
    sync();
    return { kind: v.kind, name: v.name, allow: v.allow, perms: v.perms, inherit: v.inherit };
  };
  return wrap;
}

async function openPermEditor(targets, defaultPath) {
  targets = [...new Set(targets)].filter(Boolean);
  if (!targets.length) { toast('请先选择目标文件夹'); return; }
  await loadPrincipals();
  const state = { entries: [], mode: 'merge', recursive: false };
  const rowsBox = h('div', {});

  const addRow = (vals) => {
    const row = entryRow(vals, () => { });
    rowsBox.append(row);
    state.entries.push(row);
  };

  const modeSel = h('select', { class: 'input' },
    h('option', { value: 'merge' }, '添加 / 更新（保留其他条目）'),
    h('option', { value: 'replace' }, '完全替换（先清空显式条目）'));
  const recursive = h('input', { type: 'checkbox' });
  const ownerKind = h('select', { class: 'input' },
    h('option', { value: 'user' }, '用户'), h('option', { value: 'group' }, '群组'));
  const ownerName = h('input', { class: 'input', placeholder: '留空则不修改所有者' });
  attachPrincipalPicker(ownerName, () => ownerKind.value);

  addRow({});

  const targetList = h('div', { class: 'muted small', style: 'max-height:90px;overflow:auto;margin-bottom:10px' },
    targets.slice(0, 20).map((t) => h('div', { class: 'drawer-path' }, t)),
    targets.length > 20 ? h('div', {}, `… 另有 ${targets.length - 20} 个`) : null);

  const body = h('div', {},
    h('div', { class: 'warn-box' }, `将对 ${targets.length} 个文件夹修改权限，执行前会显示变更预览。`),
    h('div', { class: 'field' }, h('label', {}, '目标文件夹'), targetList),
    h('div', { class: 'field-row', style: 'margin-bottom:12px' },
      h('label', { class: 'tiny muted', style: 'flex:none' }, '写入方式'), modeSel,
      h('label', { class: 'check', style: 'margin-inline-start:12px' }, recursive, '包含所有子文件夹')),
    h('div', { class: 'section-title' }, '权限条目'),
    rowsBox,
    h('button', { class: 'btn ghost small', onclick: () => addRow({}) }, '+ 添加条目'),
    h('div', { class: 'section-title' }, '所有者（可选）'),
    h('div', { class: 'field-row' }, ownerKind, ownerName));

  const modalEl = modal({
    title: '设置权限',
    sub: defaultPath || '',
    body,
    footer: [
      h('button', { class: 'btn ghost', onclick: () => modalEl.remove() }, '取消'),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          const entries = state.entries.map((r) => r._get()).filter((e) => e.name);
          if (!entries.length) { toast('请至少填写一个有效的用户或组'); return; }
          const req = {
            targets,
            recursive: recursive.checked,
            mode: modeSel.value,
            entries,
          };
          if (ownerName.value.trim()) {
            req.owner = { kind: ownerKind.value, name: ownerName.value.trim() };
          }
          // 名字不在 NAS 账户列表里时先拦一下，免得 synoacltool 报 "No such user"
          const known = new Set();
          for (const pool of [S.principals.local, S.principals.domain]) {
            for (const k of ['users', 'groups']) {
              for (const x of (pool && pool[k]) || []) known.add(String(x.name).toLowerCase());
            }
          }
          const wanted = entries.map((e) => e.name);
          if (req.owner) wanted.push(req.owner.name);
          if (known.size) {
            const unknown = [...new Set(wanted.filter((n) => !known.has(n.toLowerCase())))];
            if (unknown.length) { toast('NAS 上找不到这些用户/组：' + unknown.join('、'), 5000); return; }
          }
          try {
            const plan = await api('/api/plan', { method: 'POST', body: req });
            modalEl.remove();
            showPlan(plan);
          } catch (e) {
            toast(e.message, 5000);
          }
        },
      }, '预览变更'),
    ],
  });
}

function openCopyPerm(source, targets) {
  const src = S.nodes.get(source);
  const entries = ((src && src.acl && src.acl.entries) || []).filter((e) => e.level === 0);
  if (!entries.length) { toast('来源文件夹没有显式权限可复制'); return; }
  const preview = h('div', { class: 'muted small' },
    h('div', { style: 'margin-bottom:6px' }, `来源 ${source} 的 ${entries.length} 条显式权限：`),
    entries.map((e) => h('div', {}, `${e.kind === 'group' ? '👥' : '👤'} ${e.name} · ${levelLabel(e)} · ${e.perms}`)));
  const recursive = h('input', { type: 'checkbox' });
  const body = h('div', {},
    h('div', { class: 'warn-box' }, `将把来源的显式权限“完全替换”到 ${targets.length} 个目标文件夹（先清空目标的显式条目）。`),
    preview,
    h('div', { class: 'field', style: 'margin-top:14px' },
      h('label', { class: 'check' }, recursive, '包含目标的所有子文件夹')));
  const modalEl = modal({
    title: '复制权限', sub: source, body,
    footer: [
      h('button', { class: 'btn ghost', onclick: () => modalEl.remove() }, '取消'),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          try {
            const plan = await api('/api/plan', {
              method: 'POST',
              body: { targets, recursive: recursive.checked, mode: 'copy', source },
            });
            modalEl.remove();
            showPlan(plan);
          } catch (e) { toast(e.message, 5000); }
        },
      }, '预览变更'),
    ],
  });
}

function runSimplePlan(targets, extra) {
  const body = Object.assign({ targets }, extra);
  api('/api/plan', { method: 'POST', body })
    .then((plan) => showPlan(plan))
    .catch((e) => toast(e.message, 5000));
}

function openPatchPlan(patches) {
  api('/api/plan', { method: 'POST', body: { patches } })
    .then((plan) => showPlan(plan))
    .catch((e) => toast(e.message, 5000));
}

/* ---------------- plan preview & apply ---------------- */

// notes from the planner are joined with "；" (e.g. "同时修改所有者；重新应用继承")
function planNoteText(note) {
  return String(note || '').split('；').map((s) => tr(s.trim())).filter(Boolean).join('; ');
}

// 一条变更的主体信息：图标 + 名称 + UID/GID + 允许/拒绝 + 权限级别 + 应用于
// 与明细行、详情抽屉使用同一套元素与用语。
function changeEntry(e, before, removed) {
  const wrap = h('div', { class: 'chg-entry' + (removed ? ' removed' : '') });
  const names = permTags(e.perms).map((t) => t.label).join(tr('、')) || tr('无');

  wrap.append(h('span', { class: 'chg-who', title: principalName(e) + '（' + principalMeta(e) + '）' },
    h('span', { class: 'nicon' }, principalIcon(e)),
    h('span', { class: 'chg-name' }, principalName(e)),
    principalSub(e) ? h('span', { class: 'principal-kind' }, principalSub(e)) : null));

  const ruleEl = (x) => h('span', { class: 'rule ' + (x.allow ? 'allow' : 'deny') }, x.allow ? tr('允许') : tr('拒绝'));
  if (before && before.allow !== e.allow) {
    wrap.append(h('span', { class: 'chg-pair' }, ruleEl(before), h('span', { class: 'chg-arrow' }, '→'), ruleEl(e)));
  } else {
    wrap.append(ruleEl(e));
  }

  const badgeEl = (x) => {
    const b = entryBadge(x);
    return h('span', { class: 'level-badge ' + b.cls, title: tr('权限：') + (permTags(x.perms).map((t) => t.label).join(tr('、')) || tr('无')) }, b.label);
  };
  if (before && before.perms !== e.perms) {
    wrap.append(h('span', { class: 'chg-pair' }, badgeEl(before), h('span', { class: 'chg-arrow' }, '→'), badgeEl(e)));
  } else {
    wrap.append(h('span', { title: tr('权限：') + names }, badgeEl(e)));
  }

  const applyOf = (x) => inheritText(x.inherit);
  if (before && applyOf(before) !== applyOf(e)) {
    wrap.append(h('span', { class: 'chg-apply' }, tr('应用于：') + applyOf(before) + ' → ' + applyOf(e)));
  } else {
    wrap.append(h('span', { class: 'chg-apply' }, tr('应用于：') + applyOf(e)));
  }
  return wrap;
}

function changeLine(ch) {
  const line = h('div', { class: 'chg-line ' + ch.kind });
  if (ch.kind === 'added') {
    line.append(h('span', { class: 'chg-sign added', title: tr('新增') }, '+'), changeEntry(ch.after, null, false));
  } else if (ch.kind === 'removed') {
    line.append(h('span', { class: 'chg-sign removed', title: tr('移除') }, '−'), changeEntry(ch.before, null, true));
  } else {
    line.append(h('span', { class: 'chg-sign changed', title: tr('修改') }, '~'), changeEntry(ch.after, ch.before, false));
  }
  return line;
}

function showPlan(plan) {
  const items = plan.items || [];
  const changed = items.filter((it) => it.error || (it.changes || []).length || (it.commands || []).length);
  const skipped = items.filter((it) => !changed.includes(it));
  const changeCount = items.reduce((n, it) => n + (it.changes || []).length, 0);

  const body = h('div', {});
  for (const w of plan.warnings || []) body.append(h('div', { class: 'warn-box' }, w));

  body.append(h('div', { class: 'plan-summary' },
    h('span', { class: 'sum-item' }, tr('文件夹'), h('b', {}, String(items.length))),
    h('span', { class: 'sum-item' }, tr('变更条目'), h('b', {}, String(changeCount))),
    h('span', { class: 'sum-item' }, tr('命令'), h('b', {}, String((plan.commands || []).length)))));

  for (const item of changed) {
    const children = item.changes || [];
    const box = h('div', { class: 'plan-item' },
      h('div', { class: 'plan-head' },
        h('span', { class: 'plan-folder' }, item.error ? '⚠️' : '📁'),
        h('span', { class: 'plan-name' }, basename(item.path)),
        h('span', { class: 'plan-path' }, item.path),
        children.length ? h('span', { class: 'type-tag' }, tr('{n} 项变更', { n: children.length })) : null));
    if (item.error) box.append(h('div', { class: 'error-box' }, tr(item.error)));
    if (item.note) box.append(h('div', { class: 'plan-note' }, planNoteText(item.note)));
    for (const ch of children) box.append(changeLine(ch));
    if (item.commands && item.commands.length) {
      box.append(h('details', { class: 'plan-cmd' },
        h('summary', {}, tr('查看 {n} 条命令', { n: item.commands.length })),
        h('pre', {}, item.commands.join('\n'))));
    }
    body.append(box);
  }

  if (!changed.length && !plan.warnings.length) {
    body.append(h('div', { class: 'warn-box' }, tr('没有需要执行的命令')));
  }

  if (skipped.length) {
    body.append(h('details', { class: 'plan-skip' },
      h('summary', {}, tr('{n} 个文件夹无变化，已跳过', { n: skipped.length })),
      h('div', { class: 'plan-skip-list' }, skipped.map((it) => h('div', { class: 'drawer-path' }, it.path)))));
  }

  const execBtn = h('button', {
    class: 'btn primary', disabled: !(plan.commands || []).length,
    onclick: async () => {
      execBtn.disabled = true;
      execBtn.textContent = tr('执行中…');
      try {
        const res = await api('/api/apply', { method: 'POST', body: { commands: plan.commands }, allowFail: true });
        modalEl.remove();
        showApplyResult(plan, res);
      } catch (e) {
        execBtn.disabled = false;
        execBtn.textContent = tr('执行');
        toast(e.message, 6000);
      }
    },
  }, (plan.commands || []).length ? tr('执行（{n} 条命令）', { n: plan.commands.length }) : tr('没有需要执行的命令'));

  const modalEl = modal({
    title: tr('变更预览'),
    sub: tr('确认无误后再执行；命令逐条以 synoacltool 运行'),
    body,
    footer: [h('button', { class: 'btn ghost', onclick: () => modalEl.remove() }, tr('取消')), execBtn],
  });
}

function showApplyResult(plan, res) {
  const results = res.results || [];
  const failed = results.filter((r) => !r.ok);
  const body = h('div', {},
    h('div', { class: failed.length ? 'error-box' : 'warn-box' },
      res.error
        ? tr('执行完成但返回错误：{e}', { e: tr(res.error) })
        : tr('已完成：{ok} 条成功，{f} 条失败', { ok: results.length - failed.length, f: failed.length })),
    h('div', { class: 'results' },
      results.map((r) => h('div', { class: 'res-item' + (r.ok ? '' : ' fail') },
        `${r.ok ? '✓' : '✗'} ${r.command}`,
        r.output ? h('div', { class: 'muted' }, r.output) : null))));
  const modalEl = modal({
    title: tr('执行结果'), body,
    footer: [h('button', {
      class: 'btn primary',
      onclick: () => { modalEl.remove(); refreshPaths((plan.items || []).map((i) => i.path)); },
    }, tr('刷新并关闭'))],
  });
}

async function refreshPaths(paths) {
  for (const p of paths) {
    try {
      await loadInfo(p);
      const node = S.nodes.get(p);
      if (node && node.kidsLoaded) {
        const res = await api('/api/children?path=' + encodeURIComponent(p));
        node.children = (res.children || []).map((c) => upsertNode(c).path);
      }
    } catch (e) { /* 忽略单个失败 */ }
  }
  render();
  if (S.detailPath && paths.includes(S.detailPath)) openDetail(S.detailPath);
}

/* ---------------- scan ---------------- */

async function scanTree() {
  if (S.scanning) return;
  const root = S.activeShare || (S.roots[0] || '');
  if (!root) { toast('请先选择一个共享文件夹'); return; }
  const depth = Math.max(1, Math.min(64, parseInt($('#scanDepth').value || '6', 10)));
  S.scanning = true;
  $('#btnScan').disabled = true;
  const status = $('#scanStatus');
  let count = 0;
  const t0 = performance.now();
  status.textContent = '扫描中…';
  try {
    const res = await fetch(apiURL('/api/scan'), {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, S.token ? { 'X-Token': S.token } : {}),
      body: JSON.stringify({ path: root, depth, max: 20000 }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'HTTP ' + res.status);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.node) {
          const n = upsertNode(msg.node);
          const parent = dirname(n.path);
          const pn = S.nodes.get(parent);
          const d = depthOf(n.path) - depthOf(root);
          if (pn) {
            pn.children = pn.children || [];
            if (!pn.children.includes(n.path)) pn.children.push(n.path);
            pn.kidsLoaded = true;
          }
          n.kidsLoaded = d < depth;
          count++;
          if (count % 20 === 0) {
            status.textContent = `已扫描 ${count} 个文件夹…`;
            updateStats();
          }
        } else if (msg.done) {
          status.textContent = `完成：${msg.count} 个文件夹，用时 ${(msg.elapsedMs / 1000).toFixed(1)}s`;
        } else if (msg.error) {
          status.textContent = '扫描出错：' + msg.error;
        }
      }
    }
    // 展开第一层
    S.roots = [root];
    S.expanded.add(root);
    render();
    if (!status.textContent.startsWith('完成')) {
      status.textContent = `完成：${count} 个文件夹，用时 ${((performance.now() - t0) / 1000).toFixed(1)}s`;
    }
  } catch (e) {
    status.textContent = '扫描失败：' + e.message;
  } finally {
    S.scanning = false;
    $('#btnScan').disabled = false;
  }
}

/* ---------------- export / import ---------------- */

function exportJSON() {
  if (!S.nodes.size) { toast('还没有加载任何文件夹'); return; }
  const nodes = [];
  for (const n of S.nodes.values()) {
    const acl = n.acl;
    if (!acl) continue;
    nodes.push({
      path: n.path,
      owner: acl.owner,
      ownerKind: acl.ownerKind,
      ownerId: acl.ownerId || 0,
      ownerGid: acl.ownerGid || 0,
      inheriting: !!acl.inheriting,
      support: !!acl.support,
      archive: acl.archive || [],
      entries: (acl.entries || []).map((e) => ({
        kind: e.kind, name: e.name, allow: e.allow, perms: e.perms, inherit: e.inherit, level: e.level,
        id: e.id || 0,
      })),
    });
  }
  nodes.sort((a, b) => a.path.localeCompare(b.path));
  const doc = {
    format: 'permtree-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    source: { mode: S.env && S.env.mode, target: S.env && S.env.target },
    share: S.activeShare,
    nodes,
  };
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.download = `permtree-${(S.activeShare || 'tree').split('/').pop()}-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`已导出 ${nodes.length} 个文件夹`);
}

async function importJSON(file) {
  let doc;
  try {
    doc = JSON.parse(await file.text());
  } catch (e) {
    toast('不是有效的 JSON 文件'); return;
  }
  if (!doc || doc.format !== 'permtree-backup' || !Array.isArray(doc.nodes)) {
    toast('文件格式不是 PermTree 备份'); return;
  }
  const paths = doc.nodes.map((n) => n.path).filter(Boolean);
  if (!paths.length) { toast('备份里没有文件夹'); return; }

  let infos = {};
  try {
    const res = await api('/api/infos', { method: 'POST', body: { paths } });
    infos = res.infos || {};
  } catch (e) { toast('读取当前权限失败: ' + e.message, 5000); return; }

  const keys = new Map(); // "kind:name" -> {kind, name, id} from the backup
  for (const n of doc.nodes) {
    for (const e of n.entries || []) {
      if (e.level === 0 && e.name) {
        const k = e.kind + ':' + e.name;
        if (!keys.has(k)) keys.set(k, { kind: e.kind, name: e.name, id: e.id || 0 });
      }
    }
  }
  // Ask the NAS which principals still exist and whether their uid/gid changed.
  const resolved = new Map();
  if (keys.size) {
    try {
      const list = [...keys.values()];
      const res = await api('/api/resolve', { method: 'POST', body: { principals: list.map((x) => ({ kind: x.kind, name: x.name })) } });
      (res.results || []).forEach((r, i) => {
        const src = list[i];
        resolved.set(src.kind + ':' + src.name, { exists: !!r.exists, id: r.id || 0, backupId: src.id });
      });
    } catch (e) { /* 后端不支持解析时跳过校验 */ }
  }

  const rows = [];
  for (const n of doc.nodes) {
    const cur = infos[n.path];
    const wantAll = (n.entries || []).filter((e) => e.level === 0)
      .map((e) => ({ kind: e.kind, name: e.name, allow: e.allow, perms: e.perms, inherit: e.inherit }));
    const have = ((cur && cur.entries) || []).filter((e) => e.level === 0);
    const issues = [];
    const skip = new Set();
    for (const e of n.entries || []) {
      if (e.level !== 0 || !e.name) continue;
      const k = e.kind + ':' + e.name;
      const r = resolved.get(k);
      if (!r) continue;
      if (!r.exists) {
        issues.push(`找不到${e.kind === 'group' ? '群组' : '用户'} ${e.name}，恢复时会跳过这一条`);
        skip.add(k);
      } else if (r.backupId && r.id && r.backupId !== r.id) {
        issues.push(`${e.name} 的 ${e.kind === 'group' ? 'gid' : 'uid'} 变了（备份 ${r.backupId} → 当前 ${r.id}）`);
      }
    }
    const want = wantAll.filter((e) => !skip.has(e.kind + ':' + e.name));
    const diffs = diffEntries(have, want);
    rows.push({ path: n.path, want, have, diffs, issues, exists: !!cur && !cur.error, owner: n.owner });
  }
  showImport(rows, doc);
}

function keyOf(e) { return e.kind + ':' + e.name; }

function diffEntries(have, want) {
  const hm = new Map(have.map((e) => [keyOf(e), e]));
  const wm = new Map(want.map((e) => [keyOf(e), e]));
  const out = [];
  for (const [k, e] of wm) {
    const old = hm.get(k);
    if (!old) out.push({ kind: 'added', after: e });
    else if (old.allow !== e.allow || old.perms !== e.perms || old.inherit !== e.inherit) out.push({ kind: 'changed', before: old, after: e });
  }
  for (const [k, e] of hm) if (!wm.has(k)) out.push({ kind: 'removed', before: e });
  return out;
}

function showImport(rows, doc) {
  const changed = rows.filter((r) => r.diffs.length || !r.exists || (r.issues && r.issues.length));
  const body = h('div', {});
  body.append(h('div', { class: 'muted small', style: 'margin-bottom:10px' },
    `备份时间 ${doc.createdAt || '未知'} · 共 ${rows.length} 个文件夹，其中 ${changed.length} 个与当前不同。`));
  if (!changed.length) {
    body.append(h('div', { class: 'warn-box' }, '备份与当前权限完全一致，无需恢复。'));
  }
  const table = h('table', { class: 'import-table' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, '文件夹'), h('th', {}, '差异'))));
  const tbody = h('tbody', {});
  const checks = [];
  for (const r of rows) {
    if (!r.diffs.length && r.exists && !(r.issues && r.issues.length)) continue;
    const cb = h('input', { type: 'checkbox' });
    cb.checked = r.exists && r.want.length > 0 && !(r.issues && r.issues.length);
    cb.disabled = !r.exists;
    checks.push({ cb, r });
    tbody.append(h('tr', {},
      h('td', {}, cb),
      h('td', { class: 'path' }, r.path, r.exists ? null : h('div', { class: 'muted small' }, '当前不存在')),
      h('td', {},
        (r.issues || []).map((msg) => h('div', { class: 'import-issue' }, '⚠ ' + msg)),
        r.exists
          ? r.diffs.map((d) => h('div', { class: 'change-line' },
            h('span', { class: 'change-sign ' + d.kind }, d.kind === 'added' ? '+' : d.kind === 'removed' ? '−' : '~'),
            h('span', { class: 'small' }, `${d.kind === 'removed' ? d.before.name : d.after.name} · ${levelLabel(d.kind === 'removed' ? d.before : d.after)}`)))
          : h('span', { class: 'muted small' }, '—'))));
  }
  table.append(tbody);
  body.append(table);

  const restoreOwner = h('input', { type: 'checkbox' });

  const modalEl = modal({
    title: '从备份恢复', sub: doc.source ? `${doc.source.mode} · ${doc.source.target}` : '',
    body: h('div', {}, body,
      h('div', { class: 'field', style: 'margin-top:12px' }, h('label', { class: 'check' }, restoreOwner, '同时恢复所有者（谨慎）'))),
    footer: [
      h('button', { class: 'btn ghost', onclick: () => modalEl.remove() }, '取消'),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          const patches = checks.filter((c) => c.cb.checked && c.r.want.length).map((c) => {
            const p = { path: c.r.path, mode: 'replace', entries: c.r.want };
            if (restoreOwner.checked && c.r.owner) p.owner = { kind: 'user', name: c.r.owner };
            return p;
          });
          if (!patches.length) { toast('没有勾选任何文件夹'); return; }
          try {
            const plan = await api('/api/plan', { method: 'POST', body: { patches } });
            modalEl.remove();
            showPlan(plan);
          } catch (e) { toast(e.message, 5000); }
        },
      }, '预览恢复'),
    ],
  });
}

/* ---------------- modal ---------------- */

// Stack of open overlays so Escape only closes the topmost modal.
const modalStack = [];

function modal({ title, sub, body, footer, small }) {
  const overlay = h('div', { class: 'overlay' });
  const esc = (ev) => {
    if (ev.key !== 'Escape') return;
    if (modalStack[modalStack.length - 1] !== overlay) return; // topmost only
    ev.preventDefault();
    close();
  };
  const close = () => {
    if (overlay.__closed) return;
    overlay.__closed = true;
    const i = modalStack.indexOf(overlay);
    if (i >= 0) modalStack.splice(i, 1);
    document.removeEventListener('keydown', esc);
    // Destroy pickers attached to inputs inside this modal: their listeners
    // live on document/window, so they cannot die with the element alone.
    // Inputs detached earlier (e.g. a deleted entry row) count too.
    for (const p of [...livePickers]) {
      if (overlay.contains(p.input) || !p.input.isConnected) p.destroy();
    }
    origRemove();
  };
  const box = h('div', { class: 'modal' + (small ? ' small' : '') },
    h('div', { class: 'modal-head' },
      h('div', {}, h('h2', {}, title), sub ? h('div', { class: 'sub' }, sub) : null),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn ghost small', onclick: close }, '✕')),
    h('div', { class: 'modal-body' }, body),
    footer && footer.length ? h('div', { class: 'modal-foot' }, footer) : null);
  overlay.append(box);
  overlay.addEventListener('mousedown', (ev) => { if (ev.target === overlay) close(); });
  document.addEventListener('keydown', esc);
  modalStack.push(overlay);
  // Route every removal path (✕, mask, Escape, and any caller doing
  // overlay.remove()) through close() so cleanups always run.
  const origRemove = overlay.remove.bind(overlay);
  overlay.remove = () => close();
  $('#modalRoot').append(overlay);
  return overlay;
}

/* ---------------- boot ---------------- */

function bindUI() {
  $('#btnRefresh').addEventListener('click', () => { S.nodes.clear(); S.expanded.clear(); S.selected.clear(); S.roots = []; loadShares(); render(); });
  $('#btnLoadShares').addEventListener('click', loadShares);
  $('#btnExport').addEventListener('click', exportJSON);
  $('#fileImport').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (f) importJSON(f);
    ev.target.value = '';
  });
  $('#btnTheme').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('permtree_theme', next);
  });
  $('#search').addEventListener('input', (ev) => { S.filters.search = ev.target.value; render(); });
  $('#fExplicit').addEventListener('change', (ev) => { S.filters.explicit = ev.target.checked; render(); });
  $('#fDeny').addEventListener('change', (ev) => { S.filters.deny = ev.target.checked; render(); });
  $('#fNoInherit').addEventListener('change', (ev) => { S.filters.noInherit = ev.target.checked; render(); });
  $('#fNoAcl').addEventListener('change', (ev) => { S.filters.noAcl = ev.target.checked; render(); });
  $('#fHideInherited').addEventListener('change', (ev) => { S.filters.hideInherited = ev.target.checked; render(); });
  $('#btnExpandAll').addEventListener('click', async () => {
    for (const p of [...S.nodes.keys()]) S.expanded.add(p);
    const pending = [...S.nodes.keys()].filter((p) => !S.nodes.get(p).kidsLoaded);
    for (const p of pending.slice(0, 200)) await ensureChildren(p);
    render();
  });
  $('#btnCollapseAll').addEventListener('click', () => { S.expanded.clear(); render(); });
  $('#btnScan').addEventListener('click', scanTree);
  $$('#viewToggle button').forEach((b) => b.addEventListener('click', () => {
    S.view = b.dataset.view;
    localStorage.setItem('permtree_view', S.view);
    render();
  }));
  $('#btnClearSel').addEventListener('click', () => { S.selected.clear(); render(); });
  $('#btnSetPerm').addEventListener('click', () => openPermEditor([...S.selected]));
  $('#btnRestoreInherit').addEventListener('click', () => runSimplePlan([...S.selected], { mode: 'none', fixInherit: true }));
  $('#btnClearExplicit').addEventListener('click', () => runSimplePlan([...S.selected], { mode: 'none', clearAll: true }));
}

async function boot() {
  try {
    const [env, meta] = await Promise.all([api('/api/env'), api('/api/meta')]);
    S.env = env;
    S.meta = meta;
    const modeText = { local: '本机 NAS', ssh: 'SSH 远程', demo: '演示模式' }[env.mode] || env.mode;
    $('#modeBadge').textContent = modeText;
    $('#targetLabel').textContent = env.target || '';
    $('#roBadge').classList.toggle('hidden', !env.readonly);
    loadPrincipals(); // 预取 NAS 账户列表（给权限编辑器下拉用）
    await loadShares();
  } catch (e) {
    if (!String(e.message).includes('令牌')) toast('初始化失败: ' + e.message, 6000);
  }
}

function init() {
  const saved = localStorage.getItem('permtree_theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  const url = new URL(location.href);
  const t = url.searchParams.get('t');
  if (t) {
    S.token = t;
    localStorage.setItem('permtree_token', t);
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  } else {
    S.token = localStorage.getItem('permtree_token') || '';
  }
  bindUI();
  boot();
  // small scripting hook (also handy for automated tests)
  window.PermTree = { importJSON, exportJSON, scanTree, state: S };
}

init();
})();

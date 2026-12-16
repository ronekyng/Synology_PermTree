// Smoke test for the PermTree HTTP API (run with: node tests/smoke.mjs)
const base = process.env.BASE || 'http://127.0.0.1:8099';

async function j(path, opts) {
  const res = await fetch(base + path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}

const share = '/volume1/团队共享';

const env = await j('/api/env');
console.log('env:', env.mode, env.target);

const shares = await j('/api/shares');
console.log('shares:', shares.shares.map((s) => s.name).join(' | '));

const kids = await j('/api/children?path=' + encodeURIComponent(share));
console.log('children:', kids.children.map((c) => `${c.name}(${c.acl.entries.length})`).join(' | '));

const target = share + '/设计部';
const plan = await j('/api/plan', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    targets: [target],
    mode: 'merge',
    entries: [{ kind: 'user', name: 'carol', allow: true, perms: 'rwxp--aARWc--', inherit: 'fd--' }],
  }),
});
console.log('plan items:', plan.count, 'commands:', plan.commands.length);
for (const item of plan.items) {
  console.log(' ', item.path, JSON.stringify(item.changes.map((c) => c.kind + ':' + (c.after || c.before).name)));
}
console.log('cmd:', plan.commands.join(' ; '));

const applied = await j('/api/apply', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands: plan.commands }),
});
console.log('apply:', applied.total, 'failed:', applied.failed);

const info = await j('/api/info?path=' + encodeURIComponent(target));
console.log('after:', info.entries.filter((e) => e.level === 0).map((e) => e.name + ':' + e.perms).join(' | '));

// streaming scan of a share
const res = await fetch(base + '/api/scan', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: share, depth: 6, max: 500 }),
});
const text = await res.text();
const lines = text.trim().split('\n').filter(Boolean);
const nodes = lines.map((l) => JSON.parse(l)).filter((m) => m.node);
console.log('scan nodes:', nodes.length, 'last:', lines[lines.length - 1]);

// invalid command must be rejected
const bad = await fetch(base + '/api/apply', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands: ['synoacltool -del /volume1/x; rm -rf /'] }),
});
console.log('guard status:', bad.status);

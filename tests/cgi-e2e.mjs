// End-to-end check through the CGI bridge (tools/cgi-server.mjs).
//   node tests/cgi-e2e.mjs [base]
const base = process.argv[2] || 'http://127.0.0.1:8300/webman/3rdparty/permtree';

async function api(path, opts = {}) {
  const url = base + '/api.cgi?route=' + encodeURIComponent(path);
  const res = await fetch(url, {
    ...opts,
    headers: opts.body ? { 'content-type': 'application/json' } : {},
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${text.slice(0, 200)}`);
  if (opts.raw) return text;
  return JSON.parse(text);
}

const env = await api('/api/env');
console.log('env:', env.mode, env.target);

const shares = await api('/api/shares');
console.log('shares:', shares.shares.map((s) => s.name).join(' | '));

const target = '/volume1/团队共享/设计部';
const before = await api('/api/info?path=' + encodeURIComponent(target));
console.log('before:', before.entries.filter((e) => e.level === 0).map((e) => e.name).join(', '));

const plan = await api('/api/plan', {
  method: 'POST',
  body: JSON.stringify({
    targets: [target],
    mode: 'merge',
    entries: [{ kind: 'user', name: 'erin', allow: true, perms: 'r-x---a-R-c--', inherit: 'fd--' }],
  }),
});
console.log('plan commands:', plan.commands.length);

const applied = plan.commands.length
  ? await api('/api/apply', { method: 'POST', body: JSON.stringify({ commands: plan.commands }) })
  : { total: 0, failed: 0 };
console.log('apply:', applied.total, 'failed:', applied.failed);

// a new CGI process must see the persisted change
const after = await api('/api/info?path=' + encodeURIComponent(target));
const names = after.entries.filter((e) => e.level === 0).map((e) => e.name);
console.log('after:', names.join(', '));
if (!names.includes('erin')) throw new Error('state did not persist across CGI requests');

// scan streams NDJSON
const scan = await api('/api/scan', {
  method: 'POST',
  raw: true,
  body: JSON.stringify({ path: '/volume1/团队共享', depth: 6, max: 500 }),
});
const lines = String(scan).trim().split('\n').map((l) => JSON.parse(l));
const nodes = lines.filter((m) => m.node).length;
console.log('scan nodes:', nodes, 'done:', lines[lines.length - 1].done);

// guard still rejects injection
const bad = await fetch(base + '/api.cgi?route=' + encodeURIComponent('/api/apply'), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands: ['synoacltool -del /volume1/x; rm -rf /'] }),
});
console.log('guard status:', bad.status);
if (bad.status !== 400) throw new Error('command guard failed');

console.log('cgi-e2e: ok');

// ids (uid/gid) are read from synoacltool -getace and exported
const withIds = await api('/api/info?path=' + encodeURIComponent(target));
const bob = withIds.entries.find((e) => e.name === 'bob' && e.level === 0);
console.log('bob id:', bob && bob.id, 'ownerId:', withIds.ownerId, withIds.ownerGid);
if (!bob || bob.id !== 1025) throw new Error('entry id missing');
if (!withIds.ownerId) throw new Error('owner id missing');

// principal resolution: known ids, changed ids, unknown names
const res = await api('/api/resolve', {
  method: 'POST',
  body: JSON.stringify({ principals: [
    { kind: 'user', name: 'bob' },
    { kind: 'group', name: 'designers' },
    { kind: 'user', name: 'ghost' },
  ] }),
});
console.log('resolve:', JSON.stringify(res.results));
if (res.results[0].id !== 1025 || !res.results[0].exists) throw new Error('resolve bob failed');
if (res.results[1].id !== 103 || !res.results[1].exists) throw new Error('resolve group failed');
if (res.results[2].exists) throw new Error('ghost must not exist');

// raw block contains get + getace + stat sections
const raw = await api('/api/raw?path=' + encodeURIComponent(target));
if (!raw.output.includes('@@GETACE') || !raw.output.includes('user:1025')) throw new Error('raw block missing getace');
console.log('raw ok, len', raw.output.length);

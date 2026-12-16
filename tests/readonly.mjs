// readonly guard check: node tests/readonly.mjs [base]
const base = process.argv[2] || 'http://127.0.0.1:8100';
const res = await fetch(base + '/api/apply', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands: ["synoacltool -del '/volume1/x'"] }),
});
console.log('readonly apply ->', res.status, (await res.text()).slice(0, 120));
const env = await (await fetch(base + '/api/env')).json();
console.log('env readonly =', env.readonly);

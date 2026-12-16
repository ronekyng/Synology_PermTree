// Checks spk/ui/app.js (the DSM ExtJS shell) against a faithful mock of DSM's
// Ext.define shim (ext-base.js: wrapper class + Ext.extend + prototype.constructor).
// Run: node tests/shell.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../spk/ui/app.js', import.meta.url), 'utf8');
const configTemplate = readFileSync(new URL('../spk/ui/config.tmpl', import.meta.url), 'utf8');
const config = JSON.parse(configTemplate.replace(/^\uFEFF/, '').replace('__SHELL_JS__', 'app-0.0.0.js'));

// Mirrors DSM's scripts/ext-3/adapter/ext/ext-base.js: Ext.extend + Ext.define.
function loadShell(sessionLang) {
  const root = { location: { protocol: 'http:', hostname: 'nas.local' } };
  const lookup = (p) => p.split('.').reduce((o, k) => (o ? o[k] : undefined), root);
  const ensure = (p) => {
    let cur = root;
    for (const key of p.split('.')) { cur[key] = cur[key] || {}; cur = cur[key]; }
    return cur;
  };

  const Base = function () {};
  Base.prototype.constructor = Base;

  // Ext.extend(subclass, superclass, overrides): subclass.superclass is the parent *prototype*
  function extend(subclass, superclass, overrides) {
    const F = function () {};
    F.prototype = superclass.prototype;
    subclass.prototype = new F();
    subclass.prototype.constructor = subclass;
    subclass.superclass = superclass.prototype;
    Object.assign(subclass.prototype, overrides || {});
  }

  // Ext.define(name, def): creates function aa(){ this.constructor.apply(this, arguments) }
  function define(name, def) {
    const short = name.slice(name.lastIndexOf('.') + 1);
    const holder = ensure(name.slice(0, name.lastIndexOf('.')));
    const ab = function aa() { this.constructor.apply(this, arguments); };
    ab.$isClass = true;
    let parent = def.extend;
    if (typeof parent === 'string') parent = lookup(parent);
    if (!parent) parent = Base;
    const overrides = Object.assign({}, def);
    delete overrides.extend;
    extend(ab, parent, overrides);
    if (ab.prototype.constructor === ab) delete ab.prototype.constructor;
    ab.prototype.self = ab;
    holder[short] = ab;
    return ab;
  }

  root.Ext = { global: root, namespace: ensure, apply: (t, s) => Object.assign(t, s), define };

  // DSM's own base classes are created the same way
  define('SYNO.SDS.AppInstance', {
    constructor: function (cfg) { this.instanceConfig = cfg || {}; },
  });
  define('SYNO.SDS.AppWindow', {
    constructor: function (cfg) { this.windowConfig = cfg; },
  });
  // DSM's desktop loads a session script which sets SYNO.SDS.Session.lang (chs/cht/enu/...)
  root.SYNO.SDS.Session = { lang: sessionLang || 'enu' };

  vm.createContext(root);
  vm.runInContext(source, root, { filename: 'app.js' });
  return root;
}

// 0. the shell must stay compatible with DSM's ExtJS shim
assert.ok(!/this\.callParent\s*\(/.test(source), 'must not rely on callParent (fn.caller)');
assert.ok(!/^\s*['"]use strict['"]/m.test(source), "no strict mode (breaks the shim's fn.caller)");
assert.ok(source.includes('Ext.define('), 'classes are declared with Ext.define');
assert.ok(source.includes('superclass.constructor'), 'parents are called through superclass.constructor');

// 1. config and code agree on class names
const mod = config['app-0.0.0.js'];
assert.ok(mod, 'ui/config must define the shell module');
assert.equal(mod['SYNO.SDS.PermTree.Application'].appWindow, 'SYNO.SDS.PermTree.MainWindow');
assert.deepEqual(mod['SYNO.SDS.PermTree.Application'].depend, ['SYNO.SDS.PermTree.MainWindow']);
assert.equal(mod['SYNO.SDS.PermTree.MainWindow'].type, 'lib');
assert.equal(mod['SYNO.SDS.PermTree.Application'].title, 'PermTree');
assert.equal(mod['SYNO.SDS.PermTree.MainWindow'].title, 'PermTree');

// 2. classes are defined, instantiate without recursion and embed the DSM-served page
{
  const root = loadShell();
  const NS = root.SYNO.SDS.PermTree;
  assert.equal(typeof NS.Application, 'function', 'Application class defined');
  assert.equal(typeof NS.MainWindow, 'function', 'MainWindow class defined');
  assert.equal(NS.Application.superclass, root.SYNO.SDS.AppInstance.prototype);
  assert.equal(NS.Application.prototype.appWindowName, 'SYNO.SDS.PermTree.MainWindow');
  assert.equal(NS.MainWindow.superclass, root.SYNO.SDS.AppWindow.prototype);

  const app = new NS.Application({ session: 1 });
  assert.ok(app.instanceConfig, 'AppInstance constructor ran');
  assert.equal(app.appWindowName, 'SYNO.SDS.PermTree.MainWindow');

  const win = new NS.MainWindow({ appInstance: app });
  const cfg = win.windowConfig;
  assert.ok(cfg, 'AppWindow constructor ran');
  assert.equal(cfg.layout, 'fit');
  assert.equal(cfg.resizable, true);
  assert.equal(cfg.maximizable, true);
  assert.equal(cfg.minimizable, true);
  assert.equal(cfg.width, 1180);
  assert.equal(win.appInstance, app);
  assert.match(cfg.html, /<iframe src="webman\/3rdparty\/permtree\/www\/index\.html\?_ts=\d+&lang=enu"/);
  assert.ok(!/:\d{2,5}\//.test(cfg.html), 'iframe must not point at a port');
}

// 3. the iframe URL carries the DSM UI language (the page follows DSM, not the browser)
{
  for (const [dsmLang, expected] of [['chs', 'chs'], ['cht', 'cht'], ['enu', 'enu'], ['fre', 'fre']]) {
    const root = loadShell(dsmLang);
    const cfg = new root.SYNO.SDS.PermTree.MainWindow({ appInstance: {} }).windowConfig;
    assert.ok(cfg.html.includes('&lang=' + expected + '"'), `iframe lang for ${dsmLang}: ${cfg.html}`);
    assert.equal(root.SYNO.SDS.PermTree.Utils.getDsmLang(), dsmLang);
  }
}

console.log('shell.test: ok');

// Verifies the produced .spk files: tar layout, INFO, payload modes, ELF arch.
// usage: node tests/verify-spk.mjs dist/permtree-1.0.0-x86_64.spk ...
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

function untar(buf, label) {
  const out = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const hdr = buf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const str = (a, b) => hdr.subarray(a, b).toString('utf8').replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const mode = parseInt(str(100, 108) || '0', 8);
    const size = parseInt(str(124, 136) || '0', 8);
    const type = String.fromCharCode(hdr[156] || 48);
    const data = buf.subarray(off + 512, off + 512 + size);
    const full = prefix ? `${prefix}/${name}` : name;
    out.push({ name: full, mode, size, type, data });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (!out.length) throw new Error(`${label}: not a tar archive`);
  return out;
}

const ELF_MACHINE = { 0x3e: 'x86_64', 0xb7: 'armv8', 0x28: 'armv7' };

function check(entry) {
  const problems = [];
  const add = (m) => problems.push(m);

  const buf = readFileSync(entry.file);
  const outer = untar(buf, entry.file);
  const names = outer.map((e) => e.name);
  for (const required of ['INFO', 'package.tgz', 'scripts/start-stop-status', 'conf/privilege', 'WIZARD_UIFILES/install_uifile', 'WIZARD_UIFILES/install_uifile_chs']) {
    if (!names.includes(required)) add(`missing ${required}`);
  }
  for (const e of outer) {
    if (e.name.startsWith('scripts/') && (e.mode & 0o111) === 0) add(`${e.name} is not executable`);
    if (/\.(sh|txt)$|^scripts\/|^INFO$|uifile|privilege/.test(e.name) && e.data.includes(0x0d)) {
      add(`${e.name} contains CRLF (breaks /bin/sh)`);
    }
  }

  const infoEntry = outer.find((e) => e.name === 'INFO');
  if (infoEntry) {
    const info = infoEntry.data.toString('utf8');
    if (info.charCodeAt(0) === 0xfeff) add('INFO has a BOM');
    if (info.includes('\uFFFD')) add('INFO contains invalid UTF-8');
    if (!/^displayname="PermTree"$/m.test(info)) add('INFO displayname must be "PermTree"');
    if (!/^package="permtree"$/m.test(info)) add('INFO package must be "permtree"');
    const kv = {};
    for (const line of info.split('\n')) {
      const m = line.match(/^([a-z_]+)="(.*)"$/);
      if (m) kv[m[1]] = m[2];
    }
    for (const key of ['package', 'version', 'os_min_ver', 'arch', 'description', 'maintainer']) {
      if (!kv[key]) add(`INFO missing ${key}`);
    }
    if (kv.arch && kv.arch !== entry.arch) add(`INFO arch=${kv.arch}, expected ${entry.arch}`);
    entry.info = kv;
  }

  const pkg = outer.find((e) => e.name === 'package.tgz');
  if (pkg) {
    const inner = untar(gunzipSync(pkg.data), 'package.tgz');
    const bin = inner.find((e) => e.name === 'bin/permtree');
    if (!bin) add('payload missing bin/permtree');
    else {
      if ((bin.mode & 0o111) === 0) add('bin/permtree is not executable');
      const magic = bin.data.subarray(0, 4).toString('hex');
      if (magic !== '7f454c46') add(`bin/permtree is not an ELF binary (${magic})`);
      else {
        const machine = bin.data.readUInt16LE(18);
        if (ELF_MACHINE[machine] !== entry.arch) add(`ELF machine ${ELF_MACHINE[machine] || machine}, expected ${entry.arch}`);
      }
    }
    entry.payload = inner.map((e) => `${e.name}(${e.mode.toString(8)})`).join(' ');

    // DSM desktop ExtJS app (ui/config + versioned shell + ui/www + ui/api.cgi)
    const uiConfig = inner.find((e) => e.name === 'ui/config');
    let shellName = '';
    if (!uiConfig) add('payload missing ui/config (desktop app)');
    else {
      try {
        const cfg = JSON.parse(uiConfig.data.toString('utf8'));
        const keys = Object.keys(cfg);
        shellName = keys[0] || '';
        if (!/^app-.+\.js$/.test(shellName)) add(`ui/config module key must be a versioned app-<ver>.js, got ${shellName}`);
        const mod = cfg[shellName];
        const app = mod && mod['SYNO.SDS.PermTree.Application'];
        const win = mod && mod['SYNO.SDS.PermTree.MainWindow'];
        if (!mod) add('ui/config must define the shell module');
        else {
          if (!app || app.type !== 'app') add('ui/config missing SYNO.SDS.PermTree.Application (type app)');
          else {
            if (app.title !== 'PermTree') add('ui/config Application title must be "PermTree"');
            if (app.appWindow !== 'SYNO.SDS.PermTree.MainWindow') add('appWindow must be SYNO.SDS.PermTree.MainWindow');
            if (!app.icon) add('application entry missing icon');
            if (!Array.isArray(app.depend) || !app.depend.includes('SYNO.SDS.PermTree.MainWindow')) add('application entry must depend on MainWindow');
          }
          if (!win || win.type !== 'lib') add('ui/config missing SYNO.SDS.PermTree.MainWindow (type lib)');
          else if (win.title !== 'PermTree') add('ui/config MainWindow title must be "PermTree"');
        }
        if (uiConfig.data.includes('__SHELL_JS__')) add('ui/config still contains the __SHELL_JS__ placeholder');
      } catch (e) {
        add(`ui/config is not valid JSON: ${e.message}`);
      }
    }
    if (entry.info) {
      if (entry.info.dsmappname !== 'SYNO.SDS.PermTree.Application') add(`INFO dsmappname=${entry.info.dsmappname}, expected SYNO.SDS.PermTree.Application`);
      if (entry.info.dsmuidir !== 'ui') add(`INFO dsmuidir=${entry.info.dsmuidir}, expected ui`);
      for (const portKey of ['adminport', 'adminprotocol', 'adminurl']) {
        if (entry.info[portKey]) add(`INFO must not open a port (found ${portKey})`);
      }
    }
    const shell = shellName ? inner.find((e) => e.name === `ui/${shellName}`) : null;
    if (!shell) add(`payload missing ui/${shellName || 'app-<ver>.js'} (ExtJS shell)`);
    else {
      const src = shell.data.toString('utf8');
      for (const needle of ['SYNO.SDS.AppInstance', 'SYNO.SDS.AppWindow', "'.MainWindow'", 'SYNO.SDS.PermTree.Utils', 'Ext.define(']) {
        if (!src.includes(needle)) add(`ui/${shellName} does not reference ${needle}`);
      }
      if (/this\.callParent\s*\(/.test(src)) add('shell uses callParent (breaks under strict mode / minification)');
      if (/^\s*['"]use strict['"]/m.test(src)) add('shell enables strict mode (breaks ExtJS class resolution)');
      if (!src.includes('webman/3rdparty/permtree/www/index.html')) add('shell iframe must point at webman/3rdparty/permtree/www/index.html');
      if (src.includes('8099')) add('shell still references a port');
    }
    if (inner.find((e) => e.name === 'ui/app.js')) add('stale ui/app.js found (use the versioned shell only)');
    for (const f of ['ui/www/index.html', 'ui/www/app.js', 'ui/www/i18n.js', 'ui/www/style.css',
      'ui/www/lang/zh-Hant.js', 'ui/www/lang/fr.js', 'ui/www/lang/ru.js', 'ui/www/lang/es.js', 'ui/www/lang/ar.js']) {
      if (!inner.find((e) => e.name === f)) add(`payload missing ${f}`);
    }
    const wwwIndex = inner.find((e) => e.name === 'ui/www/index.html');
    if (wwwIndex && wwwIndex.data.includes('__VERSION__')) add('ui/www/index.html still contains __VERSION__');
    const cgi = inner.find((e) => e.name === 'ui/api.cgi');
    if (!cgi) add('payload missing ui/api.cgi');
    else if ((cgi.mode & 0o111) === 0) add('ui/api.cgi is not executable');
    for (const size of [16, 24, 32, 48, 64, 72, 256]) {
      const icon = inner.find((e) => e.name === `ui/images/icon_${size}.png`);
      if (!icon) add(`payload missing ui/images/icon_${size}.png`);
      else if (icon.data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') add(`icon_${size}.png is not a PNG`);
    }
  }
  return problems;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node tests/verify-spk.mjs <file.spk>...');
  process.exit(2);
}
let bad = 0;
for (const file of files) {
  const arch = (file.match(/-(x86_64|armv8|armv7)(?:-root)?\.spk$/) || [])[1] || 'x86_64';
  const problems = check({ file, arch });
  if (problems.length) {
    bad++;
    console.log(`✗ ${file}`);
    for (const p of problems) console.log('   -', p);
  } else {
    console.log(`✓ ${file}`);
  }
}
process.exit(bad ? 1 : 0);

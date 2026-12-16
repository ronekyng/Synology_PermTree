// Checks the dictionaries shipped in web/lang/*.js and the language selection in web/i18n.js.
// Run: node tests/i18n.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const LANGS = ['zh-Hant', 'fr', 'ru', 'es', 'ar'];
const SIMPLIFIED_ONLY = '权读设删这个为应继显让户组账务夹级类态览择换关闭开启动实际风与从单变图们么无发对开导层属页项规则仅会话统认证隶属于设计访问';

function makeContext(search = '', opts = {}) {
  const noop = () => {};
  const store = {};
  if (opts.saved) store.permtree_lang = opts.saved;
  const el = {
    addEventListener: noop, getAttribute: () => null, setAttribute: noop,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    querySelectorAll: () => [], append: noop, appendChild: noop, style: {}, firstChild: null, nextSibling: null,
    nodeType: 1, tagName: 'DIV',
  };
  const langSel = {
    hidden: true, removed: false, options: [], value: '', listeners: {},
    classList: { add() { langSel.hidden = true; }, remove() { langSel.hidden = false; } },
    set textContent(v) { langSel.options = []; },
    appendChild(opt) { langSel.options.push(opt); },
    addEventListener(ev, fn) { langSel.listeners[ev] = fn; },
    parentNode: { removeChild() { langSel.removed = true; } },
  };
  const ctx = {
    document: {
      readyState: 'complete', documentElement: { lang: '', dir: '' }, body: el, title: '',
      getElementById: (id) => (id === 'langSelect' && opts.withSelect ? langSel : null),
      addEventListener: noop,
      createElement: (tag) => (tag === 'option' ? { value: '', textContent: '', selected: false } : el),
      createTextNode: () => ({ nodeType: 3, nodeValue: '' }), querySelectorAll: () => [],
    },
    navigator: {
      language: (opts.browserLangs || ['zh-CN'])[0],
      languages: opts.browserLangs || ['zh-CN'],
    },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
    location: {
      search, href: 'http://nas/webman/3rdparty/permtree/www/index.html' + search,
      reload() { ctx.reloaded = true; },
    },
    URLSearchParams, console, store, langSel,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['zh-Hant', 'fr', 'ru', 'es', 'ar']) {
    vm.runInContext(readFileSync(new URL(`../web/lang/${f}.js`, import.meta.url), 'utf8'), ctx, { filename: `${f}.js` });
  }
  vm.runInContext(readFileSync(new URL('../web/i18n.js', import.meta.url), 'utf8'), ctx, { filename: 'i18n.js' });
  return ctx;
}

// 1. coverage: every EN key exists in every language
const base = makeContext('');
const dicts = base.PT_I18N_DICTS;
const enKeys = Object.keys(dicts.en);
assert.ok(enKeys.length > 240, `EN keys: ${enKeys.length}`);
for (const l of LANGS) {
  const d = dicts[l];
  assert.ok(d, `dictionary ${l} loaded`);
  const missing = enKeys.filter((k) => !Object.prototype.hasOwnProperty.call(d, k));
  assert.equal(missing.length, 0, `${l} missing ${missing.length} keys: ${missing.slice(0, 8).join(' | ')}`);
  const empty = enKeys.filter((k) => !String(d[k] || '').trim());
  assert.equal(empty.length, 0, `${l} has empty values: ${empty.slice(0, 5).join(' | ')}`);
  const extra = Object.keys(d).filter((k) => !Object.prototype.hasOwnProperty.call(dicts.en, k));
  assert.equal(extra.length, 0, `${l} has ${extra.length} keys that are not in EN: ${extra.slice(0, 5).join(' | ')}`);
  // placeholders must survive translation
  for (const k of enKeys) {
    const want = [...k.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    const got = [...String(d[k]).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    assert.equal(got, want, `${l} placeholders mismatch for "${k}": ${got} vs ${want}`);
  }
}
// 2. non-CJK languages must not contain Chinese characters
for (const l of ['fr', 'ru', 'es', 'ar']) {
  const bad = enKeys.filter((k) => /[\u4e00-\u9fff]/.test(dicts[l][k]));
  assert.equal(bad.length, 0, `${l} still contains CJK: ${bad.slice(0, 5).join(' | ')}`);
}
// 3. Traditional Chinese should not contain common simplified-only characters
{
  const bad = [];
  for (const k of enKeys) {
    const v = dicts['zh-Hant'][k].replace(/\{[^}]*\}/g, '');
    for (const ch of v) if (SIMPLIFIED_ONLY.includes(ch)) bad.push(`${k} → ${ch} in "${v}"`);
  }
  assert.equal(bad.length, 0, `zh-Hant simplified chars: ${bad.slice(0, 8).join(' ; ')}`);
}

// 4. DSM language code mapping + unsupported → English
const cases = [['chs', 'zh-Hans'], ['cht', 'zh-Hant'], ['enu', 'en'], ['fre', 'fr'], ['rus', 'ru'], ['spn', 'es'], ['ara', 'ar'], ['ger', 'en'], ['jpn', 'en']];
for (const [code, want] of cases) {
  const ctx = makeContext(code ? `?lang=${code}` : '');
  assert.equal(ctx.PT_I18N.lang, want, `lang=${code} → ${ctx.PT_I18N.lang}, want ${want}`);
}
// 5. templates + placeholders per language
const samples = { 'zh-Hans': '只读', en: 'Read-only', fr: 'Lecture seule', ru: 'Только чтение', es: 'Solo lectura', ar: 'للقراءة فقط', 'zh-Hant': '唯讀' };
for (const [code, want] of [['chs', 'zh-Hans'], ['enu', 'en'], ['fre', 'fr'], ['rus', 'ru'], ['spn', 'es'], ['ara', 'ar'], ['cht', 'zh-Hant']]) {
  const ctx = makeContext(`?lang=${code}`);
  assert.equal(ctx.PT_I18N.tr('只读'), want in samples ? samples[want] : ctx.PT_I18N.tr('只读'));
  const tpl = ctx.PT_I18N.tr('{n} 项变更', { n: 3 });
  assert.ok(tpl.includes('3') && !tpl.includes('{n}'), `${code} template: ${tpl}`);
  const pat = ctx.PT_I18N.patterns.find((p) => p[0].test('请求失败 (HTTP 500)'));
  const out = pat[1](pat[0].exec('请求失败 (HTTP 500)'));
  assert.ok(out.includes('500') && !/[\u4e00-\u9fff]/.test(code === 'chs' || code === 'cht' ? '' : out), `${code} pattern: ${out}`);
}
// 6. Arabic switches the document direction; others stay ltr
{
  const ar = makeContext('?lang=ara');
  assert.equal(ar.document.documentElement.dir, 'rtl');
  assert.equal(ar.document.documentElement.lang, 'ar');
  const fr = makeContext('?lang=fre');
  assert.equal(fr.document.documentElement.dir, 'ltr');
  assert.equal(fr.document.documentElement.lang, 'fr');
}
// 7. standalone (no ?lang): picks the first supported browser language, unsupported → English
{
  const ctx = makeContext('');
  assert.equal(ctx.PT_I18N.lang, 'zh-Hans', 'zh-CN browser → zh-Hans');
  const fr = makeContext('', { browserLangs: ['de-DE', 'fr-FR', 'en-US'] });
  assert.equal(fr.PT_I18N.lang, 'fr', 'browser list picks first supported language (fr)');
  const de = makeContext('', { browserLangs: ['de-DE'] });
  assert.equal(de.PT_I18N.lang, 'en', 'unsupported browser language → en');
}
// 8. language selector: shown in standalone, forced hidden/removed in package (DSM) mode
{
  // package mode: ?lang= present → selector is removed, localStorage is ignored
  const dsm = makeContext('?lang=fre', { saved: 'ru', withSelect: true });
  assert.equal(dsm.PT_I18N.fromDSM, true);
  assert.equal(dsm.PT_I18N.lang, 'fr', 'DSM language wins over saved localStorage');
  assert.equal(dsm.langSel.removed, true, 'selector must be removed in package mode');
  assert.equal(dsm.langSel.options.length, 0, 'no options built in package mode');
  dsm.PT_I18N.setLang('es');
  assert.equal(dsm.store.permtree_lang, 'ru', 'setLang must be a no-op in package mode');
  assert.ok(!dsm.reloaded, 'no reload from setLang in package mode');

  // standalone: selector is populated with 7 languages, current one selected
  const sa = makeContext('', { saved: 'ar', withSelect: true });
  assert.equal(sa.PT_I18N.fromDSM, false);
  assert.equal(sa.PT_I18N.lang, 'ar');
  assert.equal(sa.langSel.removed, false);
  assert.equal(sa.langSel.hidden, false, 'selector visible in standalone mode');
  assert.deepEqual(sa.langSel.options.map((o) => o.value), ['zh-Hans', 'zh-Hant', 'en', 'fr', 'ru', 'es', 'ar']);
  assert.equal(sa.langSel.options.find((o) => o.selected).value, 'ar');

  // choosing a language persists it and reloads
  sa.langSel.value = 'es';
  sa.langSel.listeners.change();
  assert.equal(sa.store.permtree_lang, 'es');
  assert.ok(sa.reloaded, 'reload after choosing a language');
  const sa2 = makeContext('', { saved: 'es', withSelect: true });
  assert.equal(sa2.PT_I18N.lang, 'es');
}
console.log('i18n.test: ok (' + enKeys.length + ' keys × ' + (LANGS.length + 1) + ' languages + source)');

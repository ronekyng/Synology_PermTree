/*
 * PermTree — DSM desktop shell.
 *
 * DSM loads this file because ui/config declares it as the module defining the
 * classes below. The window is a normal DSM AppWindow; its content is an iframe
 * served by DSM itself (ui/www), which talks to ui/api.cgi. No extra port.
 *
 * Runtime notes (learned the hard way on DSM 7):
 *  - DSM's ExtJS ships an Ext 4 style shim (Ext.define) on top of Ext 3. A class
 *    created by it is a wrapper: function aa(){ this.constructor.apply(this, arguments) }.
 *    Calling a parent class as Parent.apply(this, args) therefore re-enters the
 *    child constructor (this.constructor) and overflows the stack. The parent's
 *    real constructor is reached through Cls.superclass.constructor, as in every
 *    DSM 3rd-party package.
 *  - Its callParent resolves the parent through fn.caller, which strict mode
 *    turns into null, so this file must not use 'use strict'.
 */
(function () {

  var NS = 'SYNO.SDS.PermTree';

  Ext.namespace(NS);
  Ext.namespace(NS + '.Utils');

  Ext.apply(SYNO.SDS.PermTree.Utils, {
    // DSM 界面语言（例如 chs / cht / enu / ...），跟着当前 DSM 账号的语言走。
    // 主来源：DSM 桌面加载的 SYNO.SDS.Session.lang；
    // 兜底：DSM 取界面文案时请求的 ...&lang=xxx 资源地址。
    getDsmLang: function () {
      try {
        if (typeof SYNO !== 'undefined' && SYNO.SDS && SYNO.SDS.Session && SYNO.SDS.Session.lang) {
          return String(SYNO.SDS.Session.lang);
        }
      } catch (e) { /* ignore */ }
      try {
        if (typeof performance !== 'undefined' && performance.getEntriesByType) {
          var res = performance.getEntriesByType('resource');
          for (var i = 0; i < res.length; i++) {
            var m = /[?&]lang=([A-Za-z_]+)/.exec(res[i].name || '');
            if (m) return m[1];
          }
        }
      } catch (e2) { /* ignore */ }
      return '';
    },
    getMainHtml: function () {
      // Relative to the DSM web root; served from the package's ui folder.
      var src = 'webman/3rdparty/permtree/www/index.html?_ts=' + new Date().getTime();
      var lang = SYNO.SDS.PermTree.Utils.getDsmLang();
      if (lang) src += '&lang=' + encodeURIComponent(lang);
      return '<iframe src="' + src + '" title="PermTree" ' +
        'style="width:100%;height:100%;border:0;margin:0;padding:0;display:block"></iframe>';
    }
  });

  Ext.define(NS + '.Application', {
    extend: 'SYNO.SDS.AppInstance',
    appWindowName: NS + '.MainWindow',
    constructor: function () {
      SYNO.SDS.PermTree.Application.superclass.constructor.apply(this, arguments);
    }
  });

  Ext.define(NS + '.MainWindow', {
    extend: 'SYNO.SDS.AppWindow',
    constructor: function (config) {
      config = config || {};
      this.appInstance = config.appInstance;
      SYNO.SDS.PermTree.MainWindow.superclass.constructor.call(this, Ext.apply({
        layout: 'fit',
        resizable: true,
        maximizable: true,
        minimizable: true,
        width: 1180,
        height: 780,
        html: SYNO.SDS.PermTree.Utils.getMainHtml()
      }, config));
    }
  });
})();

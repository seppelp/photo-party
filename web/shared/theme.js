// Hell/Dunkel/Auto – synchron im <head> geladen (vor den Stylesheets), damit nichts aufblitzt.
// Die Wahl liegt in localStorage "pp-theme"; data-theme enthält immer den aufgelösten Modus.
// data-force-theme am <html> erzwingt einen Modus (Diashow: dark).
(function () {
  var KEY = 'pp-theme', root = document.documentElement;
  var forced = root.getAttribute('data-force-theme');
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  function pref() { try { return localStorage.getItem(KEY) || 'auto'; } catch (e) { return 'auto'; } }
  function apply() {
    var p = pref(), mode = forced || (p === 'auto' ? (mq.matches ? 'dark' : 'light') : p);
    root.setAttribute('data-theme', mode);
    root.setAttribute('data-theme-pref', forced ? mode : p);
    var b = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < b.length; i++) b[i].setAttribute('aria-checked', String(b[i].getAttribute('data-theme-set') === p));
    document.dispatchEvent(new CustomEvent('themechange', { detail: { mode: mode, pref: p } }));
  }
  window.setThemePref = function (p) {
    try { if (p === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, p); } catch (e) { /* privat */ }
    apply();
  };
  if (mq.addEventListener) mq.addEventListener('change', apply); else if (mq.addListener) mq.addListener(apply);
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-theme-set],[data-theme-cycle]');
    if (!t) return;
    if (t.hasAttribute('data-theme-set')) { window.setThemePref(t.getAttribute('data-theme-set')); return; }
    var order = ['light', 'dark', 'auto'];
    window.setThemePref(order[(order.indexOf(pref()) + 1) % 3]);
  });
  document.addEventListener('DOMContentLoaded', apply);
  apply();
})();

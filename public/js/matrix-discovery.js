/* E5-01 cross-site matrix link language sync (links only; no popups, overlays or DOM injection) */
(function () {
  'use strict';
  var SUPPORTED = { en: 1, zh: 1, ja: 1, es: 1, fr: 1, de: 1 };
  function normLang(v) {
    if (!v) return '';
    var l = String(v).trim().slice(0, 2).toLowerCase();
    return SUPPORTED[l] ? l : '';
  }
  function currentLang() {
    try {
      if (window.i18n && typeof window.i18n.getLang === 'function') {
        var il = normLang(window.i18n.getLang());
        if (il) return il;
      }
    } catch (e) {}
    try {
      var q = normLang(new URLSearchParams(window.location.search).get('lang'));
      if (q) return q;
    } catch (e) {}
    return normLang(document.documentElement.getAttribute('lang')) || 'en';
  }
  function syncLinks(evtLang) {
    var nodes = document.querySelectorAll('a[data-mx-link]');
    if (!nodes.length) return;
    var lang = normLang(evtLang) || currentLang();
    for (var i = 0; i < nodes.length; i++) {
      var a = nodes[i];
      try {
        var u = new URL(a.getAttribute('href'), window.location.origin);
        if (u.searchParams.get('lang') === lang) continue;
        u.searchParams.set('lang', lang);
        a.setAttribute('href', u.toString());
      } catch (e) {}
    }
  }
  window.__mxSyncLinks = syncLinks;
  syncLinks();
  window.addEventListener('i18n:ready', function (e) { syncLinks(e && e.detail && e.detail.lang); });
  window.addEventListener('i18n:change', function (e) { syncLinks(e && e.detail && e.detail.lang); });
  if (typeof MutationObserver === 'function' && document.documentElement) {
    var obs = new MutationObserver(function () { syncLinks(); });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(function () { try { obs.disconnect(); } catch (e) {} }, 8000);
  }
})();

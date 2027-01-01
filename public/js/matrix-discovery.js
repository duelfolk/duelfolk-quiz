/* E5-01 cross-site matrix link language sync: maps sister cards to localized DuelFolk portal category hubs */
(function () {
  'use strict';
  var SUPPORTED = { en: 1, zh: 1, ja: 1, es: 1, fr: 1, de: 1 };
  var CAT_SLUG = { math: 'math', board: 'board', memory: 'memory', recall: 'quiz' };
  var PORTAL_ORIGIN = 'https://duelfolk.com';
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
  function portalHref(key, lang) {
    var slug = CAT_SLUG[key];
    if (!slug) return '';
    return lang === 'en' ? PORTAL_ORIGIN + '/' + slug + '/' : PORTAL_ORIGIN + '/' + lang + '/' + slug + '/';
  }
  function syncLinks(evtLang) {
    var nodes = document.querySelectorAll('a[data-mx-link]');
    if (!nodes.length) return;
    var lang = normLang(evtLang) || currentLang();
    for (var i = 0; i < nodes.length; i++) {
      var a = nodes[i];
      try {
        var target = portalHref(a.getAttribute('data-mx-link'), lang);
        if (target && a.getAttribute('href') !== target) a.setAttribute('href', target);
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

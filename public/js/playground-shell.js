/* Memory Playground shell — self-contained 6-locale DICT, lobby selection & directory filter */
(function () {
  'use strict';

  var DICT = {
    en: {
      play_now: "Play now"
    },
    zh: {
      play_now: "立即开玩"
    },
    ja: {
      play_now: "今すぐプレイ"
    },
    es: {
      play_now: "Jugar ahora"
    },
    fr: {
      play_now: "Jouer"
    },
    de: {
      play_now: "Jetzt spielen"
    }
  };
  var SLUGS = ['knowledge-duel'];
  var lastLang = '';
  var lastThemeFix = 0;

  function normLang(l) {
    l = String(l || '').toLowerCase().trim();
    if (l.indexOf('zh') === 0) return 'zh';
    var base = l.split('-')[0];
    return DICT[base] ? base : 'en';
  }

  function curLang() {
    var l = '';
    try {
      var q = new URLSearchParams(location.search).get('lang');
      if (q) return normLang(q);
    } catch (e) {}
    var m = /^\/(zh-hant|zh|ja|es|fr|de)(?:\/|$)/i.exec(location.pathname || '');
    if (m) return normLang(m[1]);
    try {
      if (window.i18n && window.i18n.getLang) l = window.i18n.getLang();
    } catch (e) {}
    if (!l) l = document.documentElement.getAttribute('lang') || '';
    return normLang(l);
  }

  function t(key) {
    var d = DICT[curLang()] || DICT.en;
    return d[key] || DICT.en[key] || key;
  }

  function applyPgDict() {
    var nodes = document.querySelectorAll('[data-pg-text]');
    for (var i = 0; i < nodes.length; i++) {
      var k = nodes[i].getAttribute('data-pg-text');
      if (k) nodes[i].textContent = t(k);
    }
    var phs = document.querySelectorAll('[data-pg-ph]');
    for (var j = 0; j < phs.length; j++) {
      var pk = phs[j].getAttribute('data-pg-ph');
      if (pk) phs[j].setAttribute('placeholder', t(pk));
    }
    var sBtn = document.querySelector('.js-focus-search');
    if (sBtn) {
      sBtn.setAttribute('aria-label', t('search_aria'));
      sBtn.setAttribute('title', t('search_aria'));
    }
    var rBtn = document.querySelector('.js-random');
    if (rBtn) {
      rBtn.setAttribute('aria-label', t('random_aria'));
      rBtn.setAttribute('title', t('random_aria'));
    }
  }

  function keepLightTheme() {
    if (!document.body || !document.body.classList.contains('pg-shell')) return;
    if (document.documentElement.hasAttribute('data-theme')) {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  var selectedCard = null;

  function syncStartBar() {
    var startBtn = document.getElementById('pgLobbyStartBtn');
    if (!startBtn) return;
    if (!selectedCard || !selectedCard.isConnected) selectedCard = document.querySelector('.mode-grid .mode-card.is-selected') || document.querySelector('.mode-grid .mode-card');
    if (!selectedCard) return;
    var nameEl = document.getElementById('pgStartName');
    var chipEl = document.getElementById('pgStartChip');
    var swatch = document.getElementById('pgStartSwatch');
    var cardName = selectedCard.querySelector('.mc-name');
    var cardChipKeyNode = selectedCard.querySelector('.mc-chip [data-pg-text]');
    if (nameEl && cardName) {
      nameEl.textContent = (cardName.textContent || cardName.innerText || '').trim();
      var key = cardName.getAttribute('data-i18n');
      if (key && cardName.textContent.trim() !== nameEl.textContent.trim()) {
        // cardName is the source of truth (already translated by i18n engine)
      }
    }
    if (chipEl) {
      if (cardChipKeyNode) {
        var ck = cardChipKeyNode.getAttribute('data-pg-text');
        if (ck) {
          chipEl.setAttribute('data-pg-text', ck);
          chipEl.textContent = t(ck);
        }
      } else {
        chipEl.textContent = '';
      }
    }
    if (swatch) swatch.style.background = selectedCard.getAttribute('data-color') || '#ffe169';
    var href = selectedCard.getAttribute('href');
    if (href) startBtn.setAttribute('href', href);
    startBtn.setAttribute('data-mode', selectedCard.getAttribute('data-mode') || '');
  }

  function selectCard(card) {
    var cards = document.querySelectorAll('.mode-grid .mode-card');
    for (var i = 0; i < cards.length; i++) cards[i].classList.toggle('is-selected', cards[i] === card);
    selectedCard = card;
    syncStartBar();
  }

  function initLobbyCards() {
    var startBtn = document.getElementById('pgLobbyStartBtn');
    if (!startBtn) return;
    var cards = document.querySelectorAll('.mode-grid .mode-card');
    for (var i = 0; i < cards.length; i++) {
      (function (card) {
        if (card.classList.contains('is-selected')) selectedCard = card;
        card.addEventListener('click', function (e) {
          if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          selectCard(card);
        });
      })(cards[i]);
    }
    if (!selectedCard) selectedCard = cards[0] || null;
    syncStartBar();
    var diff = document.getElementById('lobbyDiff');
    if (diff) {
      diff.addEventListener('click', function () {
        setTimeout(syncStartBar, 30);
        setTimeout(syncStartBar, 150);
      });
    }
    // wireDifficulty() rewrites card hrefs asynchronously after i18n ready / boot
    setTimeout(syncStartBar, 200);
    setTimeout(syncStartBar, 700);
    setTimeout(syncStartBar, 1600);
  }

  var activeFilter = 'all';

  function applyDirectoryFilter() {
    var grid = document.getElementById('pgAllGamesGrid');
    if (!grid) return;
    var input = document.getElementById('pgSearchInput');
    var q = ((input && input.value) || '').trim().toLowerCase();
    var tiles = grid.querySelectorAll('.game-tile');
    var shown = 0;
    for (var i = 0; i < tiles.length; i++) {
      var el = tiles[i];
      var tags = (el.getAttribute('data-tags') || '').split(/\s+/);
      var kw = (el.getAttribute('data-kw') || '') + ' ' + (el.textContent || '');
      var okTag = activeFilter === 'all' || tags.indexOf(activeFilter) !== -1;
      var okQ = !q || kw.toLowerCase().indexOf(q) !== -1;
      var show = okTag && okQ;
      el.hidden = !show;
      el.style.display = show ? '' : 'none';
      if (show) shown++;
    }
    var empty = document.getElementById('pgEmptyState');
    if (empty) empty.style.display = shown === 0 ? '' : 'none';
  }

  function setFilter(f) {
    activeFilter = f;
    var tabs = document.querySelectorAll('.ftab[data-filter]');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute('aria-selected', tabs[i].getAttribute('data-filter') === f ? 'true' : 'false');
    }
    applyDirectoryFilter();
  }

  function initDirectory() {
    var tabs = document.querySelectorAll('.ftab[data-filter]');
    for (var i = 0; i < tabs.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () { setFilter(btn.getAttribute('data-filter') || 'all'); });
      })(tabs[i]);
    }
    var input = document.getElementById('pgSearchInput');
    if (input) input.addEventListener('input', applyDirectoryFilter);
    var reset = document.getElementById('pgResetFilters');
    if (reset) {
      reset.addEventListener('click', function () {
        if (input) input.value = '';
        setFilter('all');
      });
    }
  }

  function initNavActions() {
    var searchBtns = document.querySelectorAll('.js-focus-search');
    for (var i = 0; i < searchBtns.length; i++) {
      searchBtns[i].addEventListener('click', function () {
        var input = document.getElementById('pgSearchInput');
        var section = document.getElementById('all-games');
        if (section && section.scrollIntoView) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (input) setTimeout(function () { input.focus({ preventScroll: true }); }, 350);
      });
    }
    var randBtns = document.querySelectorAll('.js-random');
    for (var j = 0; j < randBtns.length; j++) {
      randBtns[j].addEventListener('click', function () {
        var slug = SLUGS[Math.floor(Math.random() * SLUGS.length)];
        var lang = curLang();
        location.href = '/games/' + slug + '/lobby/' + (lang !== 'en' ? '?lang=' + lang : '');
      });
    }
    var railBtns = document.querySelectorAll('.rail-btn[data-rail-target]');
    for (var k = 0; k < railBtns.length; k++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          var target = document.getElementById(btn.getAttribute('data-rail-target') || '');
          if (!target) return;
          var dir = btn.getAttribute('data-dir') === 'prev' ? -1 : 1;
          target.scrollBy({ left: dir * Math.max(220, target.clientWidth * 0.72), behavior: 'smooth' });
        });
      })(railBtns[k]);
    }
  }

  function refreshAll() {
    applyPgDict();
    syncStartBar();
    lastLang = curLang();
  }

  function boot() {
    keepLightTheme();
    applyPgDict();
    lastLang = curLang();
    initNavActions();
    initDirectory();
    initLobbyCards();
    setTimeout(keepLightTheme, 500);
    setTimeout(keepLightTheme, 1500);
  }

  try {
    new MutationObserver(function () {
      var now = Date.now();
      if (now - lastThemeFix > 250) { lastThemeFix = now; keepLightTheme(); }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  } catch (e) {}

  setInterval(function () {
    keepLightTheme();
    if (curLang() !== lastLang) refreshAll();
  }, 900);

  window.addEventListener('i18n:ready', function () { setTimeout(refreshAll, 50); setTimeout(refreshAll, 600); });
  window.addEventListener('i18n:change', function () { setTimeout(refreshAll, 50); });
  window.addEventListener('language-changed', function () { setTimeout(refreshAll, 50); });
  window.addEventListener('langchange', function () { setTimeout(refreshAll, 50); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

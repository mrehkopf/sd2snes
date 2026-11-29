/*
 * app.js: what makes the skin editor (../editor.js, which does all the
 * editing) an app: the panel's tabs, keyboard shortcuts, the notes in the
 * status bar, the window title, and installing (manifest.json; sw.js keeps
 * the files for when there is no network).
 */
(function () {
  'use strict';
  var UI_KEY = 'sd2snes-skineditor-app-ui';   // this viewer's tab and help switch
  function $(id) { return document.getElementById(id); }
  function load() {
    try {
      return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {};
    } catch (e) {
      return {};
    }
  }
  function keep(k, v) {
    var d = load();
    d[k] = v;
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(d));
    } catch (e) {
      // no storage: the app starts with the first tab next time
    }
  }

  // ---------------------------------------------------------------------
  // tabs

  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tabbar [role=tab]'));
  function showTab(id) {
    if (!tabs.some(function (t) { return t.id === id; })) {
      id = tabs[0].id;
    }
    tabs.forEach(function (t) {
      var on = t.id === id;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
    keep('tab', id);
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { showTab(t.id); });
    t.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) {
        var n = tabs[(i + d + tabs.length) % tabs.length];
        showTab(n.id);
        n.focus();
      }
    });
  });
  showTab(load().tab);
  // the gradient strip belongs to the gradient's tab
  $('grad-strip').addEventListener('pointerdown', function () { showTab('tab-grad'); });

  // ---------------------------------------------------------------------
  // the explanations in the panels

  function setHelp(on) {
    document.body.classList.toggle('show-help', on);
    $('help-toggle').setAttribute('aria-pressed', on);
    keep('help', on);
  }
  $('help-toggle').addEventListener('click', function () {
    setHelp(!document.body.classList.contains('show-help'));
  });
  setHelp(!!load().help);

  // ---------------------------------------------------------------------
  // keyboard: Ctrl+O open, Ctrl+S save, 1-4 tabs, hold B for the built-in look

  function typing(e) {
    var t = e.target;
    return t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) &&
      !/^(checkbox|radio|range|button)$/.test(t.type));
  }
  var cmp = $('compare');
  var held = null;              // the code of the key held for the built-in look
  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key === 'o' || e.key === 'O')) {
      e.preventDefault();
      $('open').click();
    } else if (mod && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      $('download').click();
    } else if (!mod && !e.altKey && !typing(e)) {
      if (/^[1-4]$/.test(e.key) && !e.repeat) {
        showTab(tabs[+e.key - 1].id);
      } else if ((e.key === 'b' || e.key === 'B') && !held) {
        held = e.code || 'b';
        cmp.classList.add('held');
        cmp.dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
      }
    }
  });
  function release() {
    if (held) {
      held = null;
      cmp.classList.remove('held');
      cmp.dispatchEvent(new MouseEvent('mouseup'));
    }
  }
  document.addEventListener('keyup', function (e) {
    if (held && (e.code || 'b') === held) {
      release();
    }
  });
  window.addEventListener('blur', release);

  // ---------------------------------------------------------------------
  // status bar: the notes of the last opened skin behind a button (shown at
  // once when one is a warning); the window title has the file name

  var pop = $('notes-pop'), list = $('file-notes'), toggle = $('notes-toggle');
  function showNotes(on) {
    pop.hidden = !on;
    toggle.setAttribute('aria-expanded', on);
  }
  toggle.addEventListener('click', function () { showNotes(pop.hidden); });
  document.addEventListener('pointerdown', function (e) {
    if (!pop.hidden && !pop.contains(e.target) && e.target !== toggle) {
      showNotes(false);
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !pop.hidden) {
      showNotes(false);
    }
  });
  new MutationObserver(function () {
    var items = list.querySelectorAll('li');
    var warn = list.querySelector('li.warn');
    toggle.hidden = !items.length;
    toggle.classList.toggle('warn', !!warn);
    toggle.textContent = !items.length ? '' : items.length === 1 ? items[0].textContent :
      items.length + ' notes' + (warn ? ' (' + list.querySelectorAll('li.warn').length + ' to check)' : '');
    toggle.title = items.length ? 'Show the notes on the opened file' : '';
    showNotes(!!warn);
  }).observe(list, { childList: true });

  function title() {
    var name = $('file-name').value.trim();
    document.title = (name ? name + ' – ' : '') + 'Skin Editor';
  }
  document.addEventListener('skineditor:update', title);
  $('file-name').addEventListener('input', title);
  title();

  // ---------------------------------------------------------------------
  // installing; the service worker answers from its copies of the files
  // when there is no network (network first, so an update shows at once)

  var installEvent = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installEvent = e;
    $('install').hidden = false;
  });
  $('install').addEventListener('click', function () {
    if (installEvent) {
      installEvent.prompt();
      installEvent = null;
      $('install').hidden = true;
    }
  });
  window.addEventListener('appinstalled', function () { $('install').hidden = true; });

  // put the files this page loaded into the cache now: the service worker
  // only sees the requests after it took over
  function fillCache() {
    if (!window.caches) {
      return;
    }
    var urls = [new URL('./', location.href).href, new URL('index.html', location.href).href,
                new URL('manifest.json', location.href).href];
    performance.getEntriesByType('resource').forEach(function (r) {
      var u = new URL(r.name);
      if (u.origin === location.origin) {
        urls.push(u.href);
      }
    });
    fetch('manifest.json').then(function (r) { return r.json(); }).then(function (m) {
      (m.icons || []).forEach(function (i) { urls.push(new URL(i.src, location.href).href); });
    }).catch(function () { /* the icons come when they are used */ }).then(function () {
      return caches.open('sd2snes-skineditor-app');
    }).then(function (c) {
      urls.filter(function (u, i) { return urls.indexOf(u) === i; }).forEach(function (u) {
        c.add(u).catch(function () { /* stays uncached */ });
      });
    }).catch(function () { /* no cache storage */ });
  }
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').then(fillCache).catch(function () {
      // not on https or localhost: the editor works, but can't be installed
    });
  }
})();

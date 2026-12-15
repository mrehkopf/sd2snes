/*
 * app.js: what makes the skin editor (../editor.js, which does all the
 * editing, and undo) an app: the panel's tabs, opening and saving files in
 * place, keyboard shortcuts, the notes in the status bar, the window title,
 * and installing (manifest.json; sw.js keeps the files for when there is no
 * network).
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
    if (window.SkinEditor) {
      window.SkinEditor.redraw();       // the frame around the selected sprites
    }
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { showTab(t.id); });
    t.addEventListener('keydown', function (e) {
      var d = /^(ArrowRight|ArrowDown)$/.test(e.key) ? 1 : /^(ArrowLeft|ArrowUp)$/.test(e.key) ? -1 : 0;
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        var edge = tabs[e.key === 'Home' ? 0 : tabs.length - 1];
        showTab(edge.id); edge.focus(); return;
      }
      if (d) {
        e.preventDefault();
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
  // files: where the browser can write files (Chrome, Edge), Open keeps the
  // file and Save writes to it; elsewhere, Open reads a file and Save
  // downloads it. The file of the document is kept (IndexedDB) for the next
  // start; the installed app also opens .skin files given to it (file_handlers
  // in manifest.json).

  var ED = window.SkinEditor;
  function canWrite() { return !!(window.showOpenFilePicker && window.showSaveFilePicker); }
  var TYPES = [{ description: 'Menu skins', accept: { 'application/octet-stream': ['.skin'] } }];
  var OPEN_TYPES = [{ description: 'Menu skins, skin editor projects, old menus (menu.bin, m3nu.bin) and themes (.thm)',
                      accept: { 'application/octet-stream': ['.skin', '.skinproj', '.bin', '.thm'] } }];
  var PROJECT_TYPES = [{ description: 'Skin editor projects', accept: { 'application/octet-stream': ['.skinproj'] } }];
  var busy = false;

  function report(text) {
    var ul = $('file-notes');
    ul.innerHTML = '';
    var li = document.createElement('li');
    li.className = 'warn';
    li.textContent = text;
    ul.appendChild(li);
  }
  function aborted(e) { return e && e.name === 'AbortError'; }

  // the handles of the last documents, by document ID
  function handles(mode, fn) {
    return new Promise(function (resolve) {
      var rq;
      try {
        rq = indexedDB.open('sd2snes-skineditor-app', 1);
      } catch (e) {
        resolve(null);
        return;
      }
      rq.onupgradeneeded = function () { rq.result.createObjectStore('files'); };
      rq.onerror = function () { resolve(null); };
      rq.onsuccess = function () {
        var db = rq.result;
        try {
          var tx = db.transaction('files', mode);
          var r = fn(tx.objectStore('files'));
          tx.oncomplete = function () { db.close(); resolve(r && r.result); };
          tx.onerror = tx.onabort = function () { db.close(); resolve(null); };
        } catch (e) {
          db.close();
          resolve(null);
        }
      };
    });
  }
  function keepHandle() {
    var doc = ED.doc();
    if (!doc.handle) {
      return;
    }
    handles('readwrite', function (st) {
      st.put({ handle: doc.handle, time: Date.now() }, doc.id);
      // the last 20 documents are enough
      var keys = st.getAllKeys();
      var all = st.getAll();
      all.onsuccess = function () {
        var recs = all.result.map(function (r, i) { return { key: keys.result[i], time: r.time }; });
        recs.sort(function (a, b) { return b.time - a.time; });
        recs.slice(20).forEach(function (r) { st.delete(r.key); });
      };
    });
  }
  var looked = {};              // documents whose file was looked for
  function findHandle() {
    var doc = ED.doc();
    if (!canWrite() || doc.handle || looked[doc.id]) {
      return;
    }
    looked[doc.id] = true;
    handles('readonly', function (st) { return st.get(doc.id); }).then(function (r) {
      if (r && r.handle && ED.doc() === doc) {
        doc.handle = r.handle;
        fileButtons();
      }
    });
  }

  function openHandle(h) {
    return h.getFile().then(function (f) {
      return f.arrayBuffer().then(function (buf) {
        if (ED.open(new Uint8Array(buf), f.name, canWrite() ? h : null)) {
          keepHandle();
        }
      });
    });
  }
  function openFile() {
    if (busy) {
      return;
    }
    if (!canWrite()) {
      $('open-file').click();       // editor.js reads it
      return;
    }
    busy = true;
    window.showOpenFilePicker({ types: OPEN_TYPES, id: 'skins' }).then(function (hs) {
      return openHandle(hs[0]);
    }).catch(function (e) {
      if (!aborted(e)) {
        report('Could not open file: ' + e.message);
      }
    }).then(function () { busy = false; });
  }

  function writable(h) {
    var o = { mode: 'readwrite' };
    return h.queryPermission(o).then(function (p) {
      return p === 'granted' || h.requestPermission(o).then(function (q) { return q === 'granted'; });
    });
  }
  // save: to the document's file if it has one with this name, else asking
  // where (as: always asking)
  function saveFile(as) {
    if (busy) {
      return;
    }
    var bytes = ED.bytes();
    var name = ED.name();
    if (!canWrite()) {
      ED.download();
      ED.saved(bytes);
      return;
    }
    var doc = ED.doc();
    var h = !as && doc.handle && doc.handle.name === name ? doc.handle : null;
    busy = true;
    (h ? writable(h).then(function (ok) {
      if (!ok) {
        throw new Error('the browser wasn\'t allowed to write ' + name + '.');
      }
      return h;
    }) : window.showSaveFilePicker({ suggestedName: name, types: TYPES, id: 'skins' })).then(function (fh) {
      return fh.createWritable().then(function (w) {
        return w.write(bytes).then(function () { return w.close(); });
      }).then(function () {
        if (ED.doc() === doc) {
          doc.handle = fh;
          if (fh.name !== $('file-name').value) {
            ED.setName(fh.name);
          }
          ED.saved(bytes);
          keepHandle();
        }
      });
    }).catch(function (e) {
      if (!aborted(e)) {
        report('The skin wasn\'t saved: ' + e.message);
      }
    }).then(function () {
      busy = false;
      fileButtons();
    });
  }

  // the project file (the skin with its pictures, to go on editing it):
  // to the file it was opened from or last saved to, while the skin keeps
  // its name (ED.projectName); else asking where
  function saveProject() {
    if (busy) {
      return;
    }
    if (!canWrite()) {
      ED.downloadProject();
      return;
    }
    var bytes = ED.project();
    var name = ED.projectName();
    var doc = ED.doc();
    var h = doc.projHandle && doc.projHandle.name === name ? doc.projHandle : null;
    busy = true;
    (h ? writable(h).then(function (ok) {
      if (!ok) {
        throw new Error('the browser wasn\'t allowed to write ' + name + '.');
      }
      return h;
    }) : window.showSaveFilePicker({ suggestedName: name, types: PROJECT_TYPES, id: 'skins' })).then(function (fh) {
      return fh.createWritable().then(function (w) {
        return w.write(bytes).then(function () { return w.close(); });
      }).then(function () {
        if (ED.doc() === doc) {
          doc.projHandle = fh;
          ED.projectSaved(fh.name);
        }
        ED.note('Saved the project to ' + fh.name + '. Open it to go on editing this skin.');
      });
    }).catch(function (e) {
      if (!aborted(e)) {
        report('The project wasn\'t saved: ' + e.message);
      }
    }).then(function () {
      busy = false;
      fileButtons();
    });
  }

  function fileButtons() {
    var doc = ED.doc();
    var name = ED.name();
    var inPlace = canWrite() && doc.handle && doc.handle.name === name;
    $('file-save').title = !canWrite() ? 'Download the skin file (Ctrl+S); copy it to /sd2snes/skins/ on the SD card' :
      inPlace ? 'Save to ' + doc.handle.name + ' (Ctrl+S)' : 'Save the skin file: choose where (Ctrl+S)';
    $('file-saveas').hidden = !canWrite();
    var pname = ED.projectName();
    $('file-saveproj').title = 'Save the project: the skin with its pictures and settings, to go on editing it later' +
      (!canWrite() ? ' (downloads ' + pname + ')' : doc.projHandle && doc.projHandle.name === pname ? ' (to ' + pname + ')' : '');
  }

  $('file-open').addEventListener('click', openFile);
  $('file-save').addEventListener('click', function () { saveFile(false); });
  $('file-saveas').addEventListener('click', function () { saveFile(true); });
  $('file-saveproj').addEventListener('click', saveProject);
  $('file-name').addEventListener('input', fileButtons);
  $('new').addEventListener('click', fileButtons);
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(function (params) {
      if (params.files && params.files.length) {
        openHandle(params.files[0]).catch(function (e) {
          report('Could not open file: ' + e.message);
        });
      }
    });
  }
  findHandle();
  fileButtons();

  // ---------------------------------------------------------------------
  // keyboard: Ctrl+O open, Ctrl+S save (Ctrl+Shift+S: save as), 1-4 tabs,
  // hold B for the built-in look; Ctrl+Z / Ctrl+Y are in editor.js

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
      openFile();
    } else if (mod && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      saveFile(e.shiftKey);
    } else if (!mod && !e.altKey && !typing(e)) {
      if (/^[1-7]$/.test(e.key) && !e.repeat) {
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
    toggle.title = items.length ? 'File details' : '';
    showNotes(!!warn);
  }).observe(list, { childList: true });

  // the window title: the file name, with a dot while it has changes that
  // aren't saved (also beside the file name)
  var changed = false;
  function title() {
    var name = $('file-name').value.trim();
    document.title = (changed ? '● ' : '') + (name ? name + ' – ' : '') + 'Skin Editor';
    $('changed-mark').hidden = !changed;
    $('document-status').textContent = changed ? 'Unsaved changes' : 'Ready';
  }
  document.addEventListener('skineditor:update', function (e) {
    changed = !!(e.detail && e.detail.changed);
    title();
    fileButtons();
    findHandle();               // a document brought back by Undo
  });
  $('file-name').addEventListener('input', title);
  title();

  // the toolbar: the editor's name beside the icon only while everything
  // fits in one row; where even the icon alone doesn't make it fit, the
  // toolbar takes a second row (narrow windows wrap it anyway, app.css)
  var toolbar = document.querySelector('.toolbar');
  function fitToolbar() {
    toolbar.classList.remove('compact', 'wrap');
    if (toolbar.scrollWidth > toolbar.clientWidth) {
      toolbar.classList.add('compact');
      if (toolbar.scrollWidth > toolbar.clientWidth) {
        toolbar.classList.add('wrap');
      }
    }
  }
  new ResizeObserver(fitToolbar).observe(toolbar);
  new MutationObserver(fitToolbar).observe(toolbar, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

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

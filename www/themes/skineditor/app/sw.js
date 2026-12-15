/*
 * sw.js: the skin editor app's service worker. Every request goes to the
 * network first, so a changed file shows at once; the answer is kept, and
 * without network (or after 4 seconds without an answer) the kept copy
 * answers instead. app.js puts the files of the first visit into the cache.
 * Its scope is the app folder (the page one folder up only forwards to it).
 */
'use strict';
var CACHE = 'sd2snes-skineditor-app';
var WAIT = 4000;

self.addEventListener('install', function () {
  self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

function respond(req) {
  return caches.open(CACHE).then(function (cache) {
    function kept() {
      return cache.match(req, { ignoreSearch: true });
    }
    // no-cache: the browser's cache would answer by itself for a while
    // (servers rarely say how long a file stays fresh); this way it asks
    // the server, which answers "not modified" when nothing changed
    var net = fetch(req, { cache: 'no-cache' }).then(function (res) {
      if (res.ok && res.type === 'basic') {
        cache.put(req, res.clone());
      }
      return res;
    });
    net.catch(function () { /* handled below */ });
    var late = new Promise(function (resolve) { setTimeout(resolve, WAIT); }).then(function () {
      return kept().then(function (c) { return c || net; });
    });
    return Promise.race([net, late]).catch(function () {
      return kept().then(function (c) { return c || Response.error(); });
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) {
    return;
  }
  e.respondWith(respond(req));
});

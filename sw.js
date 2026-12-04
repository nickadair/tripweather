// TripWeather service worker: shows a friendly offline page when the site
// can't be reached. Everything else (maps, forecasts, the site itself) goes
// straight to the network as normal, so deploys show up immediately.
// Bump VERSION when offline.html or its icon changes.
var VERSION = "tw-offline-v1";
var OFFLINE_FILES = ["offline.html", "img/app/icon-192.png"];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) { return cache.addAll(OFFLINE_FILES); })
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  // Page loads: try the network; if it fails, show the offline page.
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(function () {
      return caches.match("offline.html");
    }));
    return;
  }
  // The offline page's own icon, when offline.
  if (new URL(req.url).pathname.endsWith("/img/app/icon-192.png")) {
    event.respondWith(fetch(req).catch(function () { return caches.match("img/app/icon-192.png"); }));
  }
  // Anything else: not handled here, the browser fetches it normally.
});

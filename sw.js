/* שומר את כל קבצי האפליקציה במכשיר כדי שתעבוד ללא אינטרנט. */
var CACHE = 'gimbal-tracker-v8';
var FILES = ['./', './index.html', './app.js', './protocol.js', './tracker.js', './control.js', './native-shim.js', './person.js', './vendor/tf-core.min.js', './vendor/tf-backend-cpu.min.js', './vendor/tf-backend-webgl.min.js', './vendor/tf-converter.min.js', './models/movenet-multipose.json', './models/movenet-multipose.bin', './manifest.json', './icon-192.png', './icon-512.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  /* מחזיר מיד מהמכשיר (עובד ללא אינטרנט), ומעדכן ברקע כשיש אינטרנט */
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
    var net = fetch(e.request).then(function (r) {
      if (r && r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
      return r;
    }).catch(function () { return hit || caches.match('./index.html'); });
    return hit || net;
  }));
});

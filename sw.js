const CACHE = 'article-writer-v17';
const SHELL = ['./', './index.html', './app.js', './styles.css', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
// מוחק רק מטמונים ישנים של האפליקציה הזו. אפליקציות אחרות באותה כתובת (sofer770.github.io) משתפות את אותו אחסון.
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('article-writer-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// קבצי האפליקציה: קודם מהרשת (כדי לקבל עדכונים), ובלי רשת מהמטמון
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
  );
});

// לחיצה על הבועה פותחת את המאמר
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { id, page } = e.notification.data || {};
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) { await c.focus(); if (id) c.postMessage({ open: id, page }); return; }
    }
    await self.clients.openWindow('./' + (id ? `?open=${id}&page=${page || 'article'}` : ''));
  })());
});

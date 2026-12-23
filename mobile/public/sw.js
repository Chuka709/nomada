// Аппын бүрхүүлийг сүлжээгүй нээнэ. Өгөгдөл (`/m/api`), нэвтрэлт (`/m/auth`) энд ХЭЗЭЭ Ч кэшлэгдэхгүй.
// VERSION, FILES-ийг build бөглөнө (scripts/export-web.mjs): агуулга өөрчлөгдвөл шинэ кэш.
const VERSION = '__VERSION__';
const FILES = self.__FILES__;
const CACHE = `nomada-driver-${VERSION}`;
const SHELL = '/m/index.html';

// `skipWaiting` байхгүй: нээлттэй апп хуучин хэсгүүдээ (хожуу ачаалагддаг JS) хуучин кэшээс авсаар байна. Шинэ кэш бүх
// цонх хаагдсаны дараа идэвхжинэ; сүлжээтэй үед хуудас өөрөө шууд шинэ хувилбараараа нээгдэнэ.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith('nomada-driver-') && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith('/m/')) return;
  if (url.pathname.startsWith('/m/api/') || url.pathname.startsWith('/m/auth/')) return;
  if (request.mode === 'navigate') {
    // Шинэ хувилбарыг сүлжээнээс; 4 секундэд ирэхгүй бол хадгалснаас.
    event.respondWith(
      fetch(request, { signal: AbortSignal.timeout(4000) })
        .then((res) => (res.ok ? res : Promise.reject(new Error(String(res.status)))))
        .catch(async () => (await caches.match(SHELL)) ?? Response.error()),
    );
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
});

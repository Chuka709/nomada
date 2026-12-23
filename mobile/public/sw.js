// Аппын бүрхүүлийг сүлжээгүй нээнэ. Өгөгдөл (`/m/api`), нэвтрэлт (`/m/auth`; суурилуулагчийнх `/m/install/…`) энд ХЭЗЭЭ Ч кэшлэгдэхгүй.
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
  if (/^\/m\/(install\/)?(api|auth)\//.test(url.pathname)) return;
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

// Push (ADR-0022 §7). Ирэх зүйл нь зөвхөн төрөл: түгжээтэй дэлгэцэд нэр, хаяг, мессежийн бичвэр хэзээ ч гарахгүй.
const NOTES = {
  message: { title: 'Шинэ мессеж', body: 'Диспетчер танд бичсэн байна', path: '/m/chat' },
  route: { title: 'Маршрут шинэчлэгдлээ', body: 'Ажлын жагсаалтаа шалгана уу', path: '/m/home' },
};
const OTHER = { title: 'Nomada', body: 'Шинэ мэдээлэл ирлээ', path: '/m/home' };

self.addEventListener('push', (event) => {
  let kind;
  try {
    kind = event.data.json().kind;
  } catch {
    // Хоосон ирсэн ч харуулна: iOS чимээгүй push-ийн дараа бүртгэлийг цуцалдаг.
  }
  const known = Object.hasOwn(NOTES, kind);
  const note = known ? NOTES[kind] : OTHER;
  event.waitUntil(
    self.registration.showNotification(note.title, {
      body: note.body,
      // Ижил төрлийнх нэг л мэдэгдэл болно, гэхдээ дахин дуугарна.
      tag: known ? kind : 'other',
      renotify: true,
      lang: 'mn',
      icon: '/m/icons/icon-192.png',
      badge: '/m/icons/badge-96.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const kind = event.notification.tag;
  const { path } = Object.hasOwn(NOTES, kind) ? NOTES[kind] : OTHER;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const app = windows.find((w) => new URL(w.url).pathname.startsWith('/m/'));
      if (!app) return self.clients.openWindow(path);
      // Фокуслаж чадаагүй ч дэлгэцээ сольсон байна.
      await app.focus().catch(() => undefined);
      app.postMessage({ open: Object.hasOwn(NOTES, kind) ? kind : 'route' });
    }),
  );
});

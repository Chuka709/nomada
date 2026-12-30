// Аппын бүрхүүлийг сүлжээгүй нээнэ. Өгөгдөл (`/m/api`), нэвтрэлт (`/m/auth`; суурилуулагчийнх `/m/install/…`) энд ХЭЗЭЭ Ч кэшлэгдэхгүй.
// VERSION, FILES-ийг build бөглөнө (scripts/export-web.mjs): агуулга өөрчлөгдвөл шинэ кэш.
const VERSION = '__VERSION__';
const FILES = self.__FILES__;
const CACHE = `nomada-driver-${VERSION}`;
const SHELL = '/m/index.html';

// Өөрөө `skipWaiting` хийхгүй: нээлттэй апп хуучин хэсгүүдээ (хожуу ачаалагддаг JS) хуучин кэшээс авсаар байна. Шинэ кэш бүх
// цонх хаагдсаны дараа, эсвэл хэрэглэгч «Шинэчлэх» дарахад (`capabilities/update.web.ts`) идэвхжинэ.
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

self.addEventListener('message', (event) => {
  const { type, scripts, alone } = event.data ?? {};
  if (type === 'covers') event.ports[0]?.postMessage(scripts.every((s) => FILES.includes(s)));
  if (type === 'activate')
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
        // `alone`: асуугаагүй солих нь өөр цонхны хуучин хэсгийг устгахгүй.
        const apps = windows.filter((w) => new URL(w.url).pathname.startsWith('/m/'));
        if (!alone || apps.length < 2) return self.skipWaiting();
      }),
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
const PATHS = { message: '/m/chat', route: '/m/home' };
const NOTES = {
  mn: {
    message: ['Шинэ мессеж', 'Диспетчер танд бичсэн байна'],
    route: ['Маршрут шинэчлэгдлээ', 'Ажлын жагсаалтаа шалгана уу'],
    other: ['Nomada', 'Шинэ мэдээлэл ирлээ'],
  },
  en: {
    message: ['New message', 'Your dispatcher wrote to you'],
    route: ['Route updated', 'Check your work list'],
    other: ['Nomada', 'You have an update'],
  },
  ru: {
    message: ['Новое сообщение', 'Вам написал диспетчер'],
    route: ['Маршрут обновлён', 'Проверьте список работ'],
    other: ['Nomada', 'Есть новая информация'],
  },
};
/** Аппын сонгосон хэл (`src/capabilities/language.web.ts`). Уншигдаагүй ч мэдэгдэл заавал гарна. */
const language = async () => {
  try {
    const lang = await (await caches.match('/m/language'))?.text();
    return Object.hasOwn(NOTES, lang) ? lang : 'mn';
  } catch {
    return 'mn';
  }
};

self.addEventListener('push', (event) => {
  let kind;
  try {
    kind = event.data.json().kind;
  } catch {
    // Хоосон ирсэн ч харуулна: iOS чимээгүй push-ийн дараа бүртгэлийг цуцалдаг.
  }
  const tag = Object.hasOwn(PATHS, kind) ? kind : 'other';
  event.waitUntil(
    language().then((lang) => {
      const [title, body] = NOTES[lang][tag];
      return self.registration.showNotification(title, {
        body,
        // Ижил төрлийнх нэг л мэдэгдэл болно, гэхдээ дахин дуугарна.
        tag,
        renotify: true,
        lang,
        icon: '/m/icons/icon-192.png',
        badge: '/m/icons/badge-96.png',
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const kind = event.notification.tag;
  const known = Object.hasOwn(PATHS, kind);
  const path = known ? PATHS[kind] : '/m/home';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const app = windows.find((w) => new URL(w.url).pathname.startsWith('/m/'));
      if (!app) return self.clients.openWindow(path);
      // Фокуслаж чадаагүй ч дэлгэцээ сольсон байна.
      await app.focus().catch(() => undefined);
      app.postMessage({ open: known ? kind : 'route' });
    }),
  );
});

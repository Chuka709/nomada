// Анхааруулгын push (M02): Nomada хаалттай байхад ч хөтөч энэ файлыг сэрээж мэдэгдэл харуулна. Зөвхөн `/alert-push/` хүрээнд
// бүртгэгдэнэ: хуудас, хүсэлт, кэшэд огт оролцохгүй, жолоочийн аппын `/m/sw.js`-тэй давхцахгүй.

// `/m/` нь жолооч, суурилуулагчийн апп.
const isStaff = (w) => !new URL(w.url).pathname.startsWith('/m/');
const staffWindows = async () =>
  (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(isStaff);
// Safari харагдахгүй push-ийн дараа зөвшөөрлийг цуцалдаг тул хуудас нээлттэй байсан ч харуулна.
const mustShow = /^((?!chrome|chromium|android).)*safari/i.test(self.navigator.userAgent);
const text = (v, fallback) => (typeof v === 'string' && v !== '' ? v : fallback);

async function show(data) {
  // Харагдаж буй хуудсанд апп доторх цонх гарна.
  if (!mustShow && data.test !== true && (await staffWindows()).some((w) => w.visibilityState === 'visible')) return;
  await self.registration.showNotification(text(data.title, 'Шинэ анхааруулга'), {
    body: text(data.body, ''),
    // Далд хуудас ижил tag-аар түрүүлж харуулсан бол чимээгүй солигдоно: хоёр удаа гарахгүй.
    tag: text(data.tag, 'nomada'),
    lang: text(data.lang, 'mn'),
    icon: '/apple-icon.png',
    requireInteraction: data.severity === 'critical',
    data: { path: text(data.path, '/alerts') },
  });
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json() ?? {};
  } catch {
    // Уншигдаагүй ч харуулна: хөтөч push бүрд мэдэгдэл шаарддаг.
  }
  event.waitUntil(show(data));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = event.notification.data?.path;
  // Зөвхөн манай хуудас.
  const path = typeof raw === 'string' && /^\/(?![/\\])/.test(raw) ? raw : '/alerts';
  event.waitUntil(
    staffWindows().then(async (windows) => {
      // `/` нь нэвтрэх хуудас: тэнд сонсох хүнгүй.
      const inside = windows.filter((w) => new URL(w.url).pathname !== '/');
      const app = inside.find((w) => w.visibilityState === 'visible') ?? inside[0];
      if (!app) return self.clients.openWindow(path);
      await app.focus().catch(() => undefined);
      app.postMessage({ open: path });
    }),
  );
});

// Утасны сонгосон хэл. Энэ файл өөр юу ч импортлохгүй: бичвэрүүд ачаалагдах үедээ шууд уншина.
const KEY = 'nomada.language';

export function savedLanguage(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
/** Апп хаалттай үед ирэх мэдэгдлийн хэл: service worker localStorage уншиж чаддаггүй (`public/sw.js`). */
export async function tellWorker(language: string): Promise<void> {
  if (!('caches' in window)) return;
  await (await caches.open('nomada-language')).put('/m/language', new Response(language));
}
export async function changeLanguage(language: string): Promise<void> {
  window.localStorage.setItem(KEY, language);
  await tellWorker(language).catch(() => undefined);
  window.location.reload();
}
export function markPage(language: string, title: string): void {
  document.documentElement.lang = language;
  document.title = title;
}

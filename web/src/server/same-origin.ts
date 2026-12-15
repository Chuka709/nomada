// Төлөв өөрчлөх хүсэлт (POST) зөвхөн өөрийн сайтаас: SameSite=Lax cookie-д нэмэлт CSRF хамгаалалт.
import 'server-only';

export function isSameOrigin(headers: Headers, appUrl: string): boolean {
  const origin = headers.get('origin');
  if (origin) return origin === new URL(appUrl).origin;
  // Origin-гүй хуучин хөтчүүд: Fetch Metadata.
  return headers.get('sec-fetch-site') === 'same-origin';
}

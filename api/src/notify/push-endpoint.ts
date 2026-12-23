// Жолоочийн хөтчөөс ирсэн push хаяг (ADR-0022 §7). Бид энэ хаяг руу өөрсдөө холбогддог тул зөвхөн хөтчүүдийн албан ёсны
// үйлчилгээ: дотоод сүлжээ, гадны сервер рүү хандуулахгүй (docs/05 API7). Жагсаалт docs/05-ын egress-тэй ижил.
import type { UrlPolicy } from './net-guard';

const HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge (Android), Samsung Internet
  /^([a-z0-9-]+\.)+push\.apple\.com$/, // Safari, iOS PWA
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)+notify\.windows\.com$/, // Edge (Windows)
];

export function isPushEndpoint(raw: string, p: UrlPolicy): boolean {
  if (raw.length > 1000) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username !== '' || u.password !== '') return false;
  if (p.allowLocal && u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
  return u.protocol === 'https:' && u.port === '' && HOSTS.some((h) => h.test(u.hostname));
}

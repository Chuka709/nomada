// Хуудасны CSP (docs/05): хуудсанд орж ирсэн гадны скрипт, маягт, холболт ажиллахгүй. Скрипт бүр манай хаягаас, эсвэл
// хүсэлт бүрд шинэ nonce-той. Next нонсыг хүсэлтийн `content-security-policy` толгойноос өөрөө уншиж скриптдээ тавьдаг.
// Жолоочийн апп (`/m/`) статик тул nonce-гүй, тусдаа бодлоготой (`next.config.ts`).
import { type NextRequest, NextResponse } from 'next/server';

export interface CspSources {
  /** Хуудаснаас fetch, WebSocket хийх гадны хаяг: газрын зураг, бодит цаг. */
  connect?: readonly string[];
  /** «Гарах» маягт Keycloak руу чиглүүлдэг; хөтөч чиглүүлсэн хаягийг ч шалгана. */
  form?: readonly string[];
  /** `next dev`: React алдааны мөрийг `eval`-аар сэргээж, хэв маягийг `<style>`-аар оруулдаг. */
  dev?: boolean;
}

export function contentSecurityPolicy(nonce: string, { connect = [], form = [], dev = false }: CspSources): string {
  const list = (...values: string[]): string => [...new Set(values)].join(' ');
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}`,
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    // React-ийн `style={…}` серверээс атрибут болж ирдэг. `<style>`, гадны CSS хориотой хэвээр.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src ${list("'self'", ...connect)}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    `form-action ${list("'self'", ...form)}`,
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Хүсэлтэд ч, хариунд ч тавина: Next nonce-г хүсэлтээс, хөтөч бодлогыг хариунаас уншина. */
export function withCsp(req: NextRequest, sources: CspSources): NextResponse {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const policy = contentSecurityPolicy(nonce, sources);
  const headers = new Headers(req.headers);
  headers.set('content-security-policy', policy);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('content-security-policy', policy);
  return res;
}

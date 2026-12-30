// Хэв маягийг tile серверээс татна: timeout-тай (CLAUDE.md: гадагш дуудлага бүр timeout-той), HTTP статус ба
// хэлбэрийг шалгана — 404-ийн HTML эсвэл эвдэрсэн JSON MapLibre-д очиж ойлгомжгүй алдаа өгөхөөс сэргийлнэ.
import { t } from '@/i18n/t';
import type { StyleSpecification } from 'maplibre-gl';
import { prepareStyle } from './prepare-style';

export const STYLE_TIMEOUT_MS = 10_000;

export class MapStyleError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'MapStyleError';
  }
}

function isStyle(v: unknown): v is StyleSpecification {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return o['version'] === 8 && typeof o['sources'] === 'object' && o['sources'] !== null && Array.isArray(o['layers']);
}

export async function loadMapStyle(
  base: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = STYLE_TIMEOUT_MS,
): Promise<StyleSpecification> {
  const url = new URL('style/mongolia.json', base.endsWith('/') ? base : `${base}/`).toString();
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-cache' });
  } catch (err) {
    throw new MapStyleError(t('Газрын зургийн сервер хариу өгсөнгүй ({0})', url), { cause: err });
  }
  if (!res.ok) throw new MapStyleError(t('Газрын зургийн хэв маяг: HTTP {0} ({1})', res.status, url));
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new MapStyleError(t('Газрын зургийн хэв маяг JSON биш'), { cause: err });
  }
  if (!isStyle(body)) throw new MapStyleError(t('Газрын зургийн хэв маяг MapLibre v8 хэлбэрийн биш'));
  return prepareStyle(body, base);
}

// Админ API-ийн дуудлага (BFF: `/api/v1/*` → админ API). Token браузерт байхгүй, cookie автоматаар явна.
import { z } from 'zod';
import { toLogin } from '@/shell/to-login';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TIMEOUT_MS = 15_000;
const Problem = z.union([
  z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
  z.object({ detail: z.string() }).transform((x) => x.detail),
]);

function messageOf(status: number, body: unknown): string {
  if (status === 401) return 'Нэвтрэлтийн хугацаа дууссан';
  if (status === 403) return 'Энэ үйлдлийг хийх эрх танд алга';
  const r = Problem.safeParse(body);
  if (r.success) return r.data.slice(0, 300);
  return status >= 500 ? 'Сервер хариу өгсөнгүй. Дахин оролдоно уу' : `Алдаа ${String(status)}`;
}

export async function call<T extends z.ZodType>(
  schema: T,
  path: string,
  init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown } = {},
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<T>> {
  // Бичих хүсэлтийн хариу ирээгүй бол хийгдсэн байж болно: шууд давтвал хоёр харилцагч, хоёр ажил үүснэ.
  const lost =
    (init.method ?? 'GET') === 'GET'
      ? 'Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'
      : 'Хариу ирсэнгүй. Хийгдсэн эсэхийг хуудсаа шинэчилж шалгаад дахин оролдоно уу';
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${path}`, {
      method: init.method ?? 'GET',
      ...(init.body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(lost, 0);
  }
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 502 || res.status === 504) throw new ApiError(lost, res.status);
  if (!res.ok) throw new ApiError(messageOf(res.status, body), res.status);
  const r = schema.safeParse(body);
  if (!r.success) throw new ApiError('Хариуны хэлбэр буруу', 0);
  return r.data;
}

/** Алдааг харуулах бичвэр болгоно; нэвтрэлт дууссан бол нэвтрэх хуудас руу. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) toLogin();
    return err.message;
  }
  console.error(err);
  return 'Алдаа гарлаа. Хуудсыг дахин ачаална уу';
}

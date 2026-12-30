// BFF-ийн өөрийн алдаа. Админ вэб ч ашигладаг тул вэбийн бүтэн орчуулгын файлыг (ADR-0031) татахгүй.
import type { Language } from '@/i18n/t';

const TEXT = {
  foreign: ['Өөр сайтаас ирсэн хүсэлт', 'The request came from another site', 'Запрос пришёл с другого сайта'],
  no_path: ['Ийм зам алга', 'There is no such address', 'Такого адреса нет'],
  sign_in: ['Нэвтрэх шаардлагатай', 'You need to sign in', 'Нужно войти'],
  session_over: [
    'Session дууссан, дахин нэвтэрнэ үү',
    'Your session has ended. Sign in again',
    'Сеанс завершён. Войдите снова',
  ],
  auth_down: [
    'Нэвтрэлтийн сервер түр хариу өгөхгүй байна',
    'The sign-in server is temporarily not responding',
    'Сервер входа временно не отвечает',
  ],
  too_large: ['Хүсэлт хэт том', 'The request is too large', 'Слишком большой запрос'],
  timeout: ['API хариу өгсөнгүй', 'The server did not respond', 'Сервер не ответил'],
  unreachable: ['API-д холбогдож чадсангүй', 'Could not reach the server', 'Не удалось связаться с сервером'],
} as const;
const AT = { mn: 0, en: 1, ru: 2 } as const;
export type ProxyText = keyof typeof TEXT;
export const proxyText = (key: ProxyText, lang: Language = 'mn'): string => TEXT[key][AT[lang]];

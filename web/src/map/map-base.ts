// Next.js зөвхөн `process.env.NEXT_PUBLIC_X` (цэгтэй) хэлбэрийг build-д шингээнэ — [''] биш.
export const MAP_BASE = process.env.NEXT_PUBLIC_MAP_BASE ?? 'http://localhost:8082/';

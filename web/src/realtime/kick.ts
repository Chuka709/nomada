// Сервер холболтыг шинэ токентой дахин нээлгэнэ (`api/src/realtime/realtime-kick.ts`): хэрэглэгчийн нэг төхөөрөмжийг гаргахад
// бүх холболт нь тасарна. Зөв төхөөрөмж шинэ токен авна, гаргасанд нь API 401 өгнө.
export const RENEW_CODE = 4500;

interface Client {
  setToken(token: string): void;
  connect(): void;
}

/** `true` — дахин холбогдож байна; `false` — өөр шалтгаанаар салсан. */
export function reconnectIfAsked(client: Client, code: number): boolean {
  if (code !== RENEW_CODE) return false;
  // Хоосон токен: сан `getToken`-ийг дуудна.
  client.setToken('');
  client.connect();
  return true;
}

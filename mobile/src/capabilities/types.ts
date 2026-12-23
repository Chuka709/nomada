// Платформоос хамаарах бүх зүйл энд (ADR-0017 §2). Дэлгэцүүд зөвхөн энэ гэрээг мэднэ: PWA-д `index.web.ts`, store-ийн
// хувилбарт `index.ts`. Платформын салаа (`Platform.OS`) дэлгэцэд бичихгүй.
export type InstallHint = 'prompt' | 'ios' | null;

export interface Capabilities {
  /** Аппын API-ийн үндсэн хаяг. */
  apiBase: string;
  /** Нэвтрэх урсгал руу шилжинэ. `login` — урьдчилж бөглөх нэр. */
  signIn(login: string | null): void;
  /** Энэ төхөөрөмжийн нэвтрэлтийг дуусгана. */
  signOut(): Promise<void>;
  /** Нээсэн холбоосны нэг удаагийн token. */
  inviteToken(): string | null;
  /** Ашигласан token-ийг хаяг, түүхээс арилгана. */
  clearInvite(): void;
  /** Нэвтрэлт бүтэлгүйтээд буцаж ирсэн. */
  signInFailed(): boolean;
  /** Сүүлд нэвтэрсэн нэр: нууц биш, зөвхөн бөглөхөд. */
  lastLogin: { get(): string | null; set(login: string): void };
  /** Нүүр дэлгэцэд нэмэх боломж. Өөрчлөгдөхөд `listener` дуудагдана; буцаасан функц нь салгана. */
  onInstallHint(listener: (hint: InstallHint) => void): () => void;
  install(): Promise<void>;
  /** Сүлжээгүй нээгдэх бэлтгэл (service worker). */
  start(): void;
}

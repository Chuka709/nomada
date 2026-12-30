// Платформоос хамаарах бүх зүйл энд (ADR-0017 §2). Дэлгэцүүд зөвхөн энэ гэрээг мэднэ: PWA-д `index.web.ts`, store-ийн
// хувилбарт `index.ts`. Платформын салаа (`Platform.OS`) дэлгэцэд бичихгүй.
export type InstallHint = 'prompt' | 'ios' | null;

/** Нэг апп, хоёр тусдаа нэвтрэлт (ADR-0023): жолооч `/m/`, суурилуулагч `/m/install/`. */
export type Mode = 'driver' | 'installer';

export type MapApp = 'google' | '2gis' | 'waze';

/** Төхөөрөмж дээрх жижиг сан (вэбд IndexedDB). Blob хадгалж болно. */
export interface Store {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  /** Уншаад бичихийг нэг мөр хийнэ: өөр цонх завсраар нь орохгүй. `change` синхрон. */
  update(key: string, change: (old: unknown) => unknown): Promise<void>;
  remove(keys: readonly string[]): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

export type PushPermission = 'unsupported' | 'ask' | 'denied' | 'granted';
export type PushKind = 'message' | 'route';
export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
}
export interface Push {
  /** `unsupported` — хөтөч дэмжихгүй, эсвэл iPhone-д нүүр дэлгэцэд нэмээгүй. */
  permission(): PushPermission;
  /** Шаардлагатай бол зөвшөөрөл асууна (товч дарснаас шууд дуудна). Зөвшөөрөөгүй бол `null`. `fresh` — шинэ хаяг. */
  subscribe(publicKey: string, fresh: boolean): Promise<PushDevice | null>;
  unsubscribe(): Promise<void>;
  /** Самбарт байгаа мэдэгдлийг арилгана. */
  clear(kind: PushKind): Promise<void>;
  /** Аппыг нээлттэй байхад мэдэгдэл дарсан. */
  onOpen(listener: (kind: PushKind) => void): () => void;
}

export interface Capabilities {
  push: Push;
  store: Store;
  newId(): string;
  /** Өөр цонхонд ажиллаж байвал `run`-ийг дуудахгүй. */
  exclusive(name: string, run: () => Promise<void>): Promise<void>;
  /** Сүлжээ сэргэх, апп нүүрэнд гарах. Буцаасан функц нь салгана. */
  onWake(listener: () => void): () => void;
  /** Апп нүүрэнд харагдаж байна. */
  visible(): boolean;
  /** `any` — камер, эсвэл зургийн сан. Багасгасан JPEG; болиулбал `null`. Уншигдахгүй бол алдаа. */
  takePhoto(from?: 'camera' | 'any'): Promise<Blob | null>;
  /** Зургаас бусад файл сонгоно; болиулбал `null`. */
  pickFile(accept: string): Promise<File | null>;
  /** Серверийн файлыг утсанд татна. */
  saveFile(url: string, name: string): void;
  imageUri(image: Blob): string;
  releaseUri(uri: string): void;
  /** Зөвхөн цэгийн координат дамжина (ADR-0022 §4). */
  openMap(app: MapApp, to: { lat: number; lon: number }): void;
  call(phone: string): void;
  /** Санах ойд хуулна. Хөтөч зөвшөөрөөгүй бол алдаа. */
  copy(text: string): Promise<void>;
  /** Жолоочийн API-ийн үндсэн хаяг. */
  apiBase: string;
  installApiBase: string;
  /** Нэвтрэх урсгал руу шилжинэ. `login` — урьдчилж бөглөх нэр. */
  signIn(login: string | null, mode?: Mode): void;
  /** Энэ төхөөрөмжийн нэвтрэлтийг дуусгана. */
  signOut(mode?: Mode): Promise<void>;
  /** Нээсэн холбоосны нэг удаагийн token. */
  inviteToken(): string | null;
  /** Ашигласан token-ийг хаяг, түүхээс арилгана. */
  clearInvite(): void;
  /** Нэвтрэлт бүтэлгүйтээд буцаж ирсэн. */
  signInFailed(): boolean;
  /** Сүүлд нэвтэрсэн нэр: нууц биш, зөвхөн бөглөхөд. */
  lastLogin: { get(mode?: Mode): string | null; set(login: string, mode?: Mode): void };
  /** Сүүлд ашигласан горим: нүүр дэлгэцээс нээхэд зөв нэвтрэх хуудас гарна. */
  lastMode: { get(): Mode; set(mode: Mode): void };
  /** Нэвтэрч ирэх хүртэл хадгалах ажлын холбоос. Зөвхөн энэ цонхонд, хаяг болон серверт гарахгүй. `take` — авмагц устгана. */
  pendingInvite: { set(token: string): void; take(): string | null };
  /** Нүүр дэлгэцэд нэмэх боломж. Өөрчлөгдөхөд `listener` дуудагдана; буцаасан функц нь салгана. */
  onInstallHint(listener: (hint: InstallHint) => void): () => void;
  install(): Promise<void>;
  /** Шинэ хувилбар татагдаж бэлэн болсон эсэх. Өөрчлөгдөхөд `listener` дуудагдана; буцаасан функц нь салгана. */
  onUpdate(listener: (ready: boolean) => void): () => void;
  /** Шинэ хувилбарыг татаж, аппыг дахин нээнэ. Татаж чадаагүй бол алдаа. */
  update(): Promise<void>;
  /** Сүлжээгүй нээгдэх бэлтгэл (service worker). */
  start(): void;
}

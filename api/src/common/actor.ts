import { AsyncLocalStorage } from 'node:async_hooks';

// Үйлдлийн бүртгэлийн «хэн» (M09): guard нэвтэрсэн хүнийг тэмдэглэнэ, DatabaseService transaction бүрт сан руу дамжуулна.
// Controller бүр дамжуулах шаардлагагүй тул мартагдахгүй.

export interface Actor {
  kind: 'user' | 'api_key' | 'installer' | 'support';
  id: string;
  name?: string;
}

const storage = new AsyncLocalStorage<{ actor?: string }>();

/** Нэг HTTP хүсэлтийн хүрээ. */
export const actorScope = (next: () => void): void => {
  storage.run({}, next);
};
export function setActor(actor: Actor): void {
  const store = storage.getStore();
  if (!store) throw new Error('actorScope-гүй хүсэлт');
  store.actor = JSON.stringify(actor);
}
/** Хүсэлтээс гадуур (дэвсгэр ажил) — undefined. */
export const currentActor = (): string | undefined => storage.getStore()?.actor;

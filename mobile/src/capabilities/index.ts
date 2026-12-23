// iOS, Android. Store-ийн хувилбарт (M10) хэрэгжинэ: системийн хөтчөөр нэвтрэх, Keychain/Keystore. Одоогоор вэб build л
// түгээгдэнэ (ADR-0017); энд дуудагдвал чимээгүй буруу ажиллахын оронд шууд алдаа өгнө.
import type { Capabilities } from './types';

export type { InstallHint } from './types';

const later = (): never => {
  throw new Error('Store-ийн хувилбар хараахан бэлэн биш (ADR-0017)');
};

export const capabilities: Capabilities = {
  apiBase: '',
  signIn: later,
  signOut: later,
  inviteToken: () => null,
  clearInvite: () => undefined,
  signInFailed: () => false,
  lastLogin: { get: () => null, set: () => undefined },
  onInstallHint: () => () => undefined,
  install: later,
  start: () => undefined,
};

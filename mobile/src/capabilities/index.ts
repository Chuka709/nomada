// iOS, Android. Store-ийн хувилбарт (M10) хэрэгжинэ: системийн хөтчөөр нэвтрэх, Keychain/Keystore. Одоогоор вэб build л
// түгээгдэнэ (ADR-0017); энд дуудагдвал чимээгүй буруу ажиллахын оронд шууд алдаа өгнө.
import type { Capabilities } from './types';

export { Scanner } from './Scanner';
export { SignaturePad } from './SignaturePad';
export type { InstallHint, MapApp, Mode, PushDevice, PushPermission, Store } from './types';

const later = (): never => {
  throw new Error('Store-ийн хувилбар хараахан бэлэн биш (ADR-0017)');
};

export const capabilities: Capabilities = {
  store: {
    get: later,
    set: later,
    update: later,
    remove: later,
    keys: later,
  },
  push: {
    permission: () => 'unsupported',
    subscribe: later,
    unsubscribe: () => Promise.resolve(),
    clear: () => Promise.resolve(),
    onOpen: () => () => undefined,
  },
  newId: later,
  exclusive: later,
  onWake: () => () => undefined,
  visible: () => true,
  takePhoto: later,
  pickFile: later,
  saveFile: later,
  imageUri: later,
  releaseUri: () => undefined,
  openMap: later,
  call: later,
  copy: later,
  apiBase: '',
  installApiBase: '',
  signIn: later,
  signOut: later,
  inviteToken: () => null,
  clearInvite: () => undefined,
  signInFailed: () => false,
  lastLogin: { get: () => null, set: () => undefined },
  lastMode: { get: () => 'driver', set: () => undefined },
  pendingInvite: { set: later, take: () => null },
  onInstallHint: () => () => undefined,
  install: later,
  onUpdate: () => () => undefined,
  update: later,
  start: () => undefined,
};

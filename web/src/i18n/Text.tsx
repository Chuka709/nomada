'use client';
// Server Component дотор: `<Text k={t('Шинэ мэдээ')} />`. Серверт `t` түлхүүрээ буцаана, орчуулга хөтчид (ADR-0031 §5).
import { translate } from './t';

export const Text = ({ k }: { k: string }) => translate(globalThis.__nomada_i18n, k, []);

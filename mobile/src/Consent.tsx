// Мэдээлэл цуглуулах танилцуулга: зөвшөөрөөгүй бол ажлын жагсаалт харагдахгүй.
import { useState } from 'react';
import { View } from 'react-native';
import { errorText } from '@/api';
import { LanguagePicker } from '@/LanguagePicker';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';
import { language, t } from '@/i18n/t';

export interface Terms {
  version: string;
  sections: readonly { title: string; text: string }[];
}

export function Consent({
  version,
  terms,
  give,
  onDone,
}: {
  /** Серверийн шаардаж буй хувилбар. */
  version: string;
  terms: Terms;
  give: (version: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Сервер шинэ эх бичвэр шаардаж байхад хуучныг харуулж зөвшөөрүүлэхгүй.
  if (version !== terms.version) {
    return (
      <Screen>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>{t('Аппаа шинэчилнэ үү')}</Title>
          <T tone="muted">{t('Шинэ хувилбар гарсан байна. Аппаа хаагаад дахин нээнэ үү.')}</T>
        </View>
      </Screen>
    );
  }
  return (
    <Screen
      footer={
        <>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button
            label={t('Ойлголоо, зөвшөөрч байна')}
            busy={busy}
            onPress={() => {
              setBusy(true);
              give(version).then(onDone, (err: unknown) => {
                setError(errorText(err));
                setBusy(false);
              });
            }}
          />
        </>
      }
    >
      <LanguagePicker />
      <Title>{t('Таны мэдээллийн тухай')}</Title>
      {terms.sections.map((s) => (
        <View key={s.title} style={{ gap: 4 }}>
          <T size="lead">{s.title}</T>
          <T tone="muted">{s.text}</T>
        </View>
      ))}
      {language === 'mn' ? null : (
        <T size="small" tone="muted">
          {t('Энэ бол орчуулга. Маргаан гарвал монгол эхийг баримтална.')}
        </T>
      )}
    </Screen>
  );
}

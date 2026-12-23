// Мэдээлэл цуглуулах танилцуулга: зөвшөөрөөгүй бол ажлын жагсаалт харагдахгүй.
import { useState } from 'react';
import { View } from 'react-native';
import { ApiError, giveConsent } from '@/api';
import { CONSENT, CONSENT_VERSION } from '@/consent';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';

export function Consent({ version, onDone }: { version: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Сервер шинэ эх бичвэр шаардаж байхад хуучныг харуулж зөвшөөрүүлэхгүй.
  if (version !== CONSENT_VERSION) {
    return (
      <Screen>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>Аппаа шинэчилнэ үү</Title>
          <T tone="muted">Шинэ хувилбар гарсан байна. Аппаа хаагаад дахин нээнэ үү.</T>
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
            label="Ойлголоо, зөвшөөрч байна"
            busy={busy}
            onPress={() => {
              setBusy(true);
              giveConsent(version).then(onDone, (err: unknown) => {
                setError(err instanceof ApiError ? err.message : 'Алдаа гарлаа. Дахин оролдоно уу');
                setBusy(false);
              });
            }}
          />
        </>
      }
    >
      <Title>Таны мэдээллийн тухай</Title>
      {CONSENT.map((s) => (
        <View key={s.title} style={{ gap: 4 }}>
          <T size="lead">{s.title}</T>
          <T tone="muted">{s.text}</T>
        </View>
      ))}
    </Screen>
  );
}

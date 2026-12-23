import { useState } from 'react';
import { View } from 'react-native';
import { capabilities } from '@/capabilities';
import { Mark } from '@/Mark';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';

export default function Login() {
  const [failed] = useState(() => capabilities.signInFailed());
  const [busy, setBusy] = useState(false);
  return (
    <Screen
      footer={
        <Button
          label="Нэвтрэх"
          busy={busy}
          onPress={() => {
            setBusy(true);
            capabilities.signIn(capabilities.lastLogin.get());
          }}
        />
      }
    >
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Mark size={56} />
        <Title>Сайн байна уу</Title>
        <T tone="muted">
          Утасны дугаар, PIN-ээрээ нэвтэрнэ. Анх удаа бол диспетчерээсээ авсан холбоос, QR-ыг нээгээрэй.
        </T>
        {failed ? <ErrorNote>Нэвтэрч чадсангүй. Дахин оролдоно уу.</ErrorNote> : null}
      </View>
    </Screen>
  );
}

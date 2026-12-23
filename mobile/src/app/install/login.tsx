import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { capabilities } from '@/capabilities';
import { Mark } from '@/Mark';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';

export default function InstallerLogin() {
  const [failed] = useState(() => capabilities.signInFailed());
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <Screen
      footer={
        <>
          <Button
            label="Нэвтрэх"
            busy={busy}
            onPress={() => {
              setBusy(true);
              capabilities.signIn(capabilities.lastLogin.get('installer'), 'installer');
            }}
          />
          <Button
            label="Би жолооч"
            kind="secondary"
            onPress={() => {
              capabilities.lastMode.set('driver');
              router.replace('/login');
            }}
          />
        </>
      }
    >
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Mark size={56} />
        <Title>Суурилуулагчийн нэвтрэлт</Title>
        <T tone="muted">
          Утасны дугаар, PIN-ээрээ нэвтэрнэ. Анх удаа, эсвэл PIN-ээ мартсан бол ажил өгсөн хүнээсээ холбоос аваарай.
        </T>
        {failed ? <ErrorNote>Нэвтэрч чадсангүй. Дахин оролдоно уу.</ErrorNote> : null}
      </View>
    </Screen>
  );
}

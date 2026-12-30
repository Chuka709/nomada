import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { capabilities } from '@/capabilities';
import { LanguagePicker } from '@/LanguagePicker';
import { Mark } from '@/Mark';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';
import { t } from '@/i18n/t';

export default function InstallerLogin() {
  const [failed] = useState(() => capabilities.signInFailed());
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <Screen
      footer={
        <>
          <Button
            label={t('Нэвтрэх')}
            busy={busy}
            onPress={() => {
              setBusy(true);
              capabilities.signIn(capabilities.lastLogin.get('installer'), 'installer');
            }}
          />
          <Button
            label={t('Би жолооч')}
            kind="secondary"
            onPress={() => {
              capabilities.lastMode.set('driver');
              router.replace('/login');
            }}
          />
        </>
      }
    >
      <LanguagePicker />
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Mark size={56} />
        <Title>{t('Суурилуулагчийн нэвтрэлт')}</Title>
        <T tone="muted">
          {t(
            'Утасны дугаар, PIN-ээрээ нэвтэрнэ. Анх удаа, эсвэл PIN-ээ мартсан бол ажил өгсөн хүнээсээ холбоос аваарай.',
          )}
        </T>
        {failed ? <ErrorNote>{t('Нэвтэрч чадсангүй. Дахин оролдоно уу.')}</ErrorNote> : null}
      </View>
    </Screen>
  );
}

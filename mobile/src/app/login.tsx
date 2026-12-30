import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { capabilities } from '@/capabilities';
import { LanguagePicker } from '@/LanguagePicker';
import { Mark } from '@/Mark';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';
import { t } from '@/i18n/t';

export default function Login() {
  const [failed] = useState(() => capabilities.signInFailed());
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  // Нүүр дэлгэцийн дүрс үргэлж жолоочийн хуудсыг нээдэг: суурилуулагчийг өөрийнх рүү нь.
  const [installer] = useState(() => !failed && capabilities.lastMode.get() === 'installer');
  if (installer) return <Redirect href="/install/jobs" />;
  return (
    <Screen
      footer={
        <>
          <Button
            label={t('Нэвтрэх')}
            busy={busy}
            onPress={() => {
              setBusy(true);
              capabilities.signIn(capabilities.lastLogin.get());
            }}
          />
          <Button
            label={t('Би суурилуулагч')}
            kind="secondary"
            onPress={() => {
              router.replace('/install/login');
            }}
          />
        </>
      }
    >
      <LanguagePicker />
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Mark size={56} />
        <Title>{t('Сайн байна уу')}</Title>
        <T tone="muted">
          {t('Утасны дугаар, PIN-ээрээ нэвтэрнэ. Анх удаа бол диспетчерээсээ авсан холбоос, QR-ыг нээгээрэй.')}
        </T>
        {failed ? <ErrorNote>{t('Нэвтэрч чадсангүй. Дахин оролдоно уу.')}</ErrorNote> : null}
      </View>
    </Screen>
  );
}

// Нэвтэрсэн жолоочийн дэлгэцүүдийн нийтлэг хаалга: ачаалах, эрх, танилцуулга.
import { Stack } from 'expo-router';
import { View } from 'react-native';
import { giveConsent } from '@/api';
import { ChatProvider } from '@/chat';
import { Consent } from '@/Consent';
import { CONSENT, CONSENT_VERSION } from '@/consent';
import { PushProvider } from '@/push';
import { usePalette } from '@/theme';
import { Button, Loading, Screen, T, Title } from '@/ui';
import { useWorkState, WorkProvider } from '@/work';
import { t } from '@/i18n/t';

export default function DriverLayout() {
  return (
    <WorkProvider>
      <Gate />
    </WorkProvider>
  );
}

const TERMS = { version: CONSENT_VERSION, sections: CONSENT };
const TITLE = { offline: t('Холбогдож чадсангүй'), blocked: t('Эрх хаалттай') } as const;

function Gate() {
  const { state, sync } = useWorkState();
  const c = usePalette();
  const { error, profile } = state;
  const retry = () => {
    void sync();
  };
  // Эрх хаагдсан бол хадгалсан харилцагчийн мэдээллийг ч харуулахгүй.
  if (error && (!profile || error.kind === 'blocked')) {
    return (
      <Screen footer={<Button label={t('Дахин оролдох')} onPress={retry} />}>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>{error.kind === 'offline' || error.kind === 'blocked' ? TITLE[error.kind] : t('Түр саатлаа')}</Title>
          <T tone="muted">{error.message}</T>
          {state.items.length > 0 ? (
            <T tone="muted">{t('Илгээгдээгүй {0} үйлдэл утсанд хадгалагдсан хэвээр.', state.items.length)}</T>
          ) : null}
        </View>
      </Screen>
    );
  }
  if (!profile) return <Loading />;
  if (!profile.consent.accepted_at) {
    return <Consent version={profile.consent.version} terms={TERMS} give={giveConsent} onDone={retry} />;
  }
  return (
    <ChatProvider key={profile.id} driver={profile.id}>
      <PushProvider driver={profile.id}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.surface } }} />
      </PushProvider>
    </ChatProvider>
  );
}

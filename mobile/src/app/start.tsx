// Диспетчерийн өгсөн нэг удаагийн холбоос: PIN тавих.
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { activate, ApiError, checkInvite, errorText, type Invite } from '@/api';
import { capabilities } from '@/capabilities';
import { ChoosePin } from '@/ChoosePin';
import { Button, Loading, Screen, T, Title } from '@/ui';
import { t } from '@/i18n/t';

export default function Start() {
  const [token] = useState(() => capabilities.inviteToken());
  const [attempt, setAttempt] = useState(0);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [failure, setFailure] = useState<{ text: string; retry: boolean } | null>(null);
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    checkInvite(token).then(
      (i) => {
        if (!cancelled) setInvite(i);
      },
      (err: unknown) => {
        if (!cancelled) setFailure({ text: errorText(err), retry: !(err instanceof ApiError && err.kind === 'gone') });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const signIn = () => {
    capabilities.signIn(capabilities.lastLogin.get());
  };
  if (ready) {
    return (
      <Screen footer={<Button label={t('Нэвтрэх')} onPress={signIn} />}>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>{t('PIN бэлэн боллоо')}</Title>
          <T>
            {t('Нэвтрэх нэр:')} <T style={{ fontWeight: '600' }}>{ready}</T>
          </T>
          <T tone="muted">{t('PIN-ээ хэнд ч бүү хэлээрэй. Диспетчер ч асуухгүй.')}</T>
        </View>
      </Screen>
    );
  }
  if (!token || failure) {
    return (
      <Screen
        footer={
          <>
            {failure?.retry ? (
              <Button
                label={t('Дахин оролдох')}
                onPress={() => {
                  setFailure(null);
                  setAttempt((n) => n + 1);
                }}
              />
            ) : null}
            <Button label={t('PIN-тэй бол нэвтрэх')} kind="secondary" onPress={signIn} />
          </>
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>{t('Холбоос нээгдсэнгүй')}</Title>
          <T tone="muted">{failure?.text ?? t('Холбоос бүрэн биш байна. QR-ыг дахин уншуулна уу.')}</T>
        </View>
      </Screen>
    );
  }
  if (!invite) return <Loading />;
  return (
    <ChoosePin
      invite={invite}
      submitPin={(pin) => activate(token, pin)}
      onDone={(login) => {
        capabilities.lastLogin.set(login);
        capabilities.clearInvite();
        setReady(login);
      }}
      onGone={(text) => {
        setFailure({ text, retry: false });
      }}
    />
  );
}

// Диспетчерийн өгсөн нэг удаагийн холбоос: PIN тавих.
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { activate, ApiError, checkInvite, errorText, type Invite } from '@/api';
import { capabilities } from '@/capabilities';
import { ChoosePin } from '@/ChoosePin';
import { Button, Loading, Screen, T, Title } from '@/ui';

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
      <Screen footer={<Button label="Нэвтрэх" onPress={signIn} />}>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>PIN бэлэн боллоо</Title>
          <T>
            Нэвтрэх нэр: <T style={{ fontWeight: '600' }}>{ready}</T>
          </T>
          <T tone="muted">PIN-ээ хэнд ч бүү хэлээрэй. Диспетчер ч асуухгүй.</T>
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
                label="Дахин оролдох"
                onPress={() => {
                  setFailure(null);
                  setAttempt((n) => n + 1);
                }}
              />
            ) : null}
            <Button label="PIN-тэй бол нэвтрэх" kind="secondary" onPress={signIn} />
          </>
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>Холбоос нээгдсэнгүй</Title>
          <T tone="muted">{failure?.text ?? 'Холбоос бүрэн биш байна. QR-ыг дахин уншуулна уу.'}</T>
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

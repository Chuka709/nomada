// Ажлын нэг удаагийн холбоос: анх удаа бол PIN тавина, бүртгэлтэй бол нэвтэрч ажлаа авна (ADR-0023 §2).
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { ChoosePin } from '@/ChoosePin';
import { acceptJob, activate, checkInvite, type InstallerInvite } from '@/install/api';
import { LanguagePicker } from '@/LanguagePicker';
import { Button, ErrorNote, Loading, Screen, T, Title } from '@/ui';
import { t } from '@/i18n/t';

export default function InstallerStart() {
  const [token] = useState(() => capabilities.inviteToken());
  const [attempt, setAttempt] = useState(0);
  const [invite, setInvite] = useState<InstallerInvite | null>(null);
  const [failure, setFailure] = useState<{ text: string; retry: boolean } | null>(null);
  const [ready, setReady] = useState<string | null>(null);
  const router = useRouter();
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

  if (ready) {
    return (
      <Screen
        footer={
          <Button
            label={t('Нэвтрэх')}
            onPress={() => {
              capabilities.signIn(ready, 'installer');
            }}
          />
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>{t('PIN бэлэн боллоо')}</Title>
          <T>
            {t('Нэвтрэх нэр:')} <T style={{ fontWeight: '600' }}>{ready}</T>
          </T>
          <T tone="muted">{t('PIN-ээ хэнд ч бүү хэлээрэй. Ажил өгсөн хүн ч асуухгүй.')}</T>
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
            <Button
              label={t('Миний ажлууд')}
              kind="secondary"
              onPress={() => {
                router.replace('/install/jobs');
              }}
            />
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
  if (invite.mode === 'sign_in') return <Accept invite={invite} token={token} />;
  return (
    <ChoosePin
      invite={invite}
      submitPin={(pin) => activate(token, pin)}
      onDone={(login) => {
        capabilities.lastLogin.set(login, 'installer');
        capabilities.clearInvite();
        setReady(login);
      }}
      onGone={(text) => {
        setFailure({ text, retry: false });
      }}
    />
  );
}

function Accept({ invite, token }: { invite: InstallerInvite; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Энэ утсанд өөр хүн нэвтэрсэн: ажил өгсөн дугаараар солиж нэвтэрнэ.
  const [other, setOther] = useState(false);
  const router = useRouter();
  const signIn = () => {
    // Нэвтэрч ирмэгц жагсаалтын дэлгэц ажлыг хүлээж авна.
    capabilities.pendingInvite.set(token);
    capabilities.signIn(invite.login, 'installer');
  };
  const swap = () => {
    setBusy(true);
    setError(null);
    capabilities.signOut('installer').then(signIn, () => {
      setError(t('Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу'));
      setBusy(false);
    });
  };
  const accept = () => {
    setBusy(true);
    setError(null);
    acceptJob(token).then(
      () => {
        capabilities.clearInvite();
        router.replace('/install/jobs');
      },
      (err: unknown) => {
        if (err instanceof ApiError && (err.kind === 'signed_out' || err.kind === 'blocked')) {
          signIn();
          return;
        }
        setOther(err instanceof ApiError && err.kind === 'rejected');
        setError(errorText(err));
        setBusy(false);
      },
    );
  };
  return (
    <Screen
      footer={
        <>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          {other ? (
            <Button label={t('{0}-оор нэвтрэх', invite.login)} busy={busy} onPress={swap} />
          ) : (
            <Button label={t('Ажлыг хүлээж авах')} busy={busy} onPress={accept} />
          )}
        </>
      }
    >
      <LanguagePicker />
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <T size="small" tone="muted">
          {invite.organization}
        </T>
        <Title>{t('{0}, танд шинэ ажил ирлээ', invite.name)}</Title>
        <T tone="muted">{t('{0} дугаар бүртгэлтэй байна. Нэвтрээгүй бол өөрийн PIN-ээр нэвтэрнэ.', invite.login)}</T>
      </View>
    </Screen>
  );
}

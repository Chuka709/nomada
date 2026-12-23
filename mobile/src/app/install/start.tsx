// Ажлын нэг удаагийн холбоос: анх удаа бол PIN тавина, бүртгэлтэй бол нэвтэрч ажлаа авна (ADR-0023 §2).
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { ChoosePin } from '@/ChoosePin';
import { acceptJob, activate, checkInvite, type InstallerInvite } from '@/install/api';
import { Button, ErrorNote, Loading, Screen, T, Title } from '@/ui';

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
            label="Нэвтрэх"
            onPress={() => {
              capabilities.signIn(ready, 'installer');
            }}
          />
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>PIN бэлэн боллоо</Title>
          <T>
            Нэвтрэх нэр: <T style={{ fontWeight: '600' }}>{ready}</T>
          </T>
          <T tone="muted">PIN-ээ хэнд ч бүү хэлээрэй. Ажил өгсөн хүн ч асуухгүй.</T>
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
            <Button
              label="Миний ажлууд"
              kind="secondary"
              onPress={() => {
                router.replace('/install/jobs');
              }}
            />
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
      setError('Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу');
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
            <Button label={`${invite.login}-оор нэвтрэх`} busy={busy} onPress={swap} />
          ) : (
            <Button label="Ажлыг хүлээж авах" busy={busy} onPress={accept} />
          )}
        </>
      }
    >
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <T size="small" tone="muted">
          {invite.organization}
        </T>
        <Title>{invite.name}, танд шинэ ажил ирлээ</Title>
        <T tone="muted">
          <T style={{ fontWeight: '600' }}>{invite.login}</T> дугаар бүртгэлтэй байна. Нэвтрээгүй бол өөрийн PIN-ээр
          нэвтэрнэ.
        </T>
      </View>
    </Screen>
  );
}

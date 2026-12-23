// Нэвтэрсэн жолоочийн нүүр. Өнөөдрийн маршрут ADR-0022-ийн 2-р PR-т энд орно.
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { ApiError, getProfile, giveConsent, type Profile } from '@/api';
import { capabilities, type InstallHint } from '@/capabilities';
import { CONSENT, CONSENT_VERSION } from '@/consent';
import { dayTitle } from '@/dates';
import { Button, Card, ErrorNote, Loading, Screen, T, Title } from '@/ui';

const asError = (err: unknown): ApiError =>
  err instanceof ApiError ? err : new ApiError('server', 'Алдаа гарлаа. Дахин оролдоно уу');

export default function Home() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    getProfile().then(
      (p) => {
        if (cancelled) return;
        capabilities.lastLogin.set(p.login);
        setProfile(p);
        setError(null);
      },
      (err: unknown) => {
        if (cancelled) return;
        const e = asError(err);
        if (e.kind === 'signed_out') router.replace('/login');
        else setError(e);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, router]);
  const reload = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  if (error) {
    return (
      <Screen
        footer={
          <>
            <Button label="Дахин оролдох" onPress={reload} />
            {error.kind === 'blocked' ? <SignOut /> : null}
          </>
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>
            {error.kind === 'offline'
              ? 'Холбогдож чадсангүй'
              : error.kind === 'blocked'
                ? 'Эрх хаалттай'
                : 'Түр саатлаа'}
          </Title>
          <T tone="muted">{error.message}</T>
        </View>
      </Screen>
    );
  }
  if (!profile) return <Loading />;
  if (!profile.consent.accepted_at) return <Consent version={profile.consent.version} onDone={reload} />;
  return <Today profile={profile} />;
}

function Today({ profile }: { profile: Profile }) {
  const { unit } = profile;
  return (
    <Screen footer={<SignOut />}>
      <View>
        <T size="small" tone="muted">
          {dayTitle(new Date(), profile.timezone)}
        </T>
        <Title>Өнөөдөр</Title>
      </View>
      <Card>
        {unit ? (
          <>
            <T size="small" tone="muted">
              Таны машин
            </T>
            <T size="lead">{[unit.name, unit.plate_number].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ')}</T>
          </>
        ) : (
          <>
            <T size="lead">Машин оноогоогүй байна</T>
            <T size="small" tone="muted">
              Диспетчер машин оноомогц энд харагдана.
            </T>
          </>
        )}
      </Card>
      <InstallCard />
      <View style={{ gap: 4, marginTop: 'auto' }}>
        <T size="lead">{profile.name}</T>
        <T size="small" tone="muted">
          {profile.login} · {profile.organization}
        </T>
      </View>
    </Screen>
  );
}

function InstallCard() {
  const [hint, setHint] = useState<InstallHint>(null);
  useEffect(() => capabilities.onInstallHint(setHint), []);
  if (!hint) return null;
  return (
    <Card>
      <T size="lead">Нүүр дэлгэцэд нэмэх</T>
      <T size="small" tone="muted">
        {hint === 'ios'
          ? 'Safari-ийн «Share» товчийг дараад «Add to Home Screen»-ийг сонгоно. Дараа нь апп шиг нэг дараад нээнэ.'
          : 'Дараагийн удаа апп шиг нэг дараад нээнэ.'}
      </T>
      {hint === 'prompt' ? (
        <View style={{ marginTop: 8 }}>
          <Button label="Нэмэх" kind="secondary" onPress={() => void capabilities.install()} />
        </View>
      ) : null}
    </Card>
  );
}

function SignOut() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed ? <ErrorNote>Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.</ErrorNote> : null}
      <Button
        label="Гарах"
        kind="secondary"
        busy={busy}
        onPress={() => {
          setBusy(true);
          capabilities
            .signOut()
            .then(
              () => {
                router.replace('/login');
              },
              () => {
                setFailed(true);
              },
            )
            .finally(() => {
              setBusy(false);
            });
        }}
      />
    </>
  );
}

function Consent({ version, onDone }: { version: string; onDone: () => void }) {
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
                setError(asError(err).message);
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

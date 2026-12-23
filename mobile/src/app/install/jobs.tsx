// Суурилуулагчийн ажлууд, бүх байгууллагаас (ADR-0023 §3).
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { Consent } from '@/Consent';
import { acceptJob, getProfile, giveConsent, type InstallerJob, type InstallerProfile, listJobs } from '@/install/api';
import { CONSENT, CONSENT_VERSION } from '@/install/consent';
import { deadlineText } from '@/install/text';
import { InstallCard } from '@/InstallCard';
import { usePalette } from '@/theme';
import { Button, Card, ErrorNote, Loading, Screen, T, Title } from '@/ui';

const TERMS = { version: CONSENT_VERSION, sections: CONSENT };
interface Loaded {
  profile: InstallerProfile;
  jobs: InstallerJob[];
  at: number;
}

export default function InstallerJobs() {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const router = useRouter();
  const refresh = useCallback(async () => {
    try {
      const pending = capabilities.pendingInvite.take();
      if (pending) {
        try {
          await acceptJob(pending);
        } catch (err) {
          // Сүлжээ тасарсан бол холбоосыг хаяхгүй: дараагийн ачаалалтад дахин оролдоно.
          if (err instanceof ApiError && (err.kind === 'offline' || err.kind === 'server')) {
            capabilities.pendingInvite.set(pending);
            throw err;
          }
          setRefused(errorText(err));
        }
      }
      const profile = await getProfile();
      const jobs = profile.consent.accepted_at ? await listJobs() : [];
      capabilities.lastLogin.set(profile.login, 'installer');
      capabilities.lastMode.set('installer');
      setData({ profile, jobs, at: Date.now() });
      setError(null);
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError('server', errorText(err));
      if (e.kind === 'signed_out') {
        router.replace('/install/login');
        return;
      }
      // Эрх хаагдсан бол машины мэдээлэл дэлгэцэд үлдэхгүй.
      if (e.kind === 'blocked') setData(null);
      setError(e);
    }
  }, [router]);
  // Нэг нэгээр: зэрэг ачаалбал хуучин жагсаалт хожуу ирж шинийг дарна. Дундуур нь ирсэн хүсэлт (танилцуулга зөвшөөрсөн,
  // апп сэргэсэн) алдагдахгүй: дуусмагц дахин ачаална.
  const running = useRef(false);
  const again = useRef(false);
  const load = useCallback(async () => {
    again.current = true;
    if (running.current) return;
    running.current = true;
    while (again.current) {
      again.current = false;
      await refresh();
    }
    running.current = false;
  }, [refresh]);
  useEffect(() => {
    void load();
    return capabilities.onWake(() => void load());
  }, [load]);

  if (!data) {
    if (!error) return <Loading />;
    return (
      <Screen
        footer={
          error.kind === 'blocked' ? (
            <SignOut label="Дахин нэвтрэх" kind="primary" />
          ) : (
            <Button label="Дахин оролдох" onPress={() => void load()} />
          )
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>
            {error.kind === 'offline'
              ? 'Холбогдож чадсангүй'
              : error.kind === 'blocked'
                ? 'Дахин нэвтрэх хэрэгтэй'
                : 'Түр саатлаа'}
          </Title>
          <T tone="muted">{error.message}</T>
        </View>
      </Screen>
    );
  }
  const { profile, jobs, at } = data;
  if (!profile.consent.accepted_at) {
    return (
      <Consent
        version={profile.consent.version}
        terms={TERMS}
        give={giveConsent}
        onDone={() => {
          void load();
        }}
      />
    );
  }
  return (
    <Screen>
      <View style={{ gap: 4 }}>
        <Title>Миний ажлууд</Title>
        <T tone="muted">{profile.login}</T>
      </View>
      {error ? <ErrorNote>{error.message}</ErrorNote> : null}
      {refused ? <ErrorNote>Шинэ ажлыг авч чадсангүй. {refused}</ErrorNote> : null}
      {jobs.length === 0 ? (
        <Card>
          <T size="lead">Нээлттэй ажил алга</T>
          <T size="small" tone="muted">
            Ажил өгсөн хүн тань холбоос эсвэл QR илгээнэ. Нээмэгц энд гарч ирнэ.
          </T>
        </Card>
      ) : (
        jobs.map((j) => <Job key={j.id} job={j} now={at} />)
      )}
      <InstallCard />
      <View style={{ marginTop: 'auto' }}>
        <SignOut label="Гарах" kind="secondary" />
      </View>
    </Screen>
  );
}

function Job({ job, now }: { job: InstallerJob; now: number }) {
  const c = usePalette();
  return (
    <View role="region" aria-label={job.organization} style={{ gap: 8 }}>
      <View style={{ gap: 2 }}>
        <T size="lead" role="heading" aria-level={2}>
          {job.organization}
        </T>
        <T size="small" tone="muted">
          {deadlineText(job, now)}
        </T>
      </View>
      {job.note ? <T>{job.note}</T> : null}
      <View role="list" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10 }}>
        {job.units.map((u, i) => (
          <View
            key={u.id}
            role="listitem"
            style={{
              minHeight: 56,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderTopWidth: i === 0 ? 0 : 1,
              borderColor: c.border,
            }}
          >
            <View style={{ flex: 1 }}>
              <T style={{ fontWeight: '600' }}>{u.name}</T>
              {u.plate_number && u.plate_number !== u.name ? (
                <T size="small" tone="muted">
                  {u.plate_number}
                </T>
              ) : null}
            </View>
            <T size="small" tone={u.has_device ? 'brand' : 'muted'}>
              {u.has_device ? 'Төхөөрөмжтэй' : 'Төхөөрөмжгүй'}
            </T>
          </View>
        ))}
        {job.new_unit_limit > 0 ? (
          <View
            role="listitem"
            style={{ padding: 16, borderTopWidth: job.units.length > 0 ? 1 : 0, borderColor: c.border }}
          >
            <T size="small" tone="muted">
              Бүртгэлгүй машин {job.new_unit_limit} хүртэл нэмж болно
            </T>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function SignOut({ label, kind }: { label: string; kind: 'primary' | 'secondary' }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const router = useRouter();
  return (
    <View style={{ gap: 12 }}>
      {failed ? <ErrorNote>Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.</ErrorNote> : null}
      <Button
        label={label}
        kind={kind}
        busy={busy}
        onPress={() => {
          setBusy(true);
          setFailed(false);
          capabilities.signOut('installer').then(
            () => {
              router.replace('/install/login');
            },
            () => {
              setFailed(true);
              setBusy(false);
            },
          );
        }}
      />
    </View>
  );
}

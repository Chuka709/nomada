// Суурилуулагчийн ажлууд, бүх байгууллагаас (ADR-0023 §3).
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { Consent } from '@/Consent';
import { acceptJob, getProfile, giveConsent, type InstallerJob, type InstallerProfile, listJobs } from '@/install/api';
import { CONSENT, CONSENT_VERSION } from '@/install/consent';
import { deadlineText } from '@/install/text';
import { dropPending, usePending } from '@/install/photos';
import { InstallCard } from '@/InstallCard';
import { UpdateCard } from '@/Update';
import { usePalette } from '@/theme';
import { Button, Card, ErrorNote, Loading, Screen, T, Title } from '@/ui';
import { LanguageSetting } from '@/LanguagePicker';
import { t } from '@/i18n/t';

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
  useFocusEffect(
    useCallback(() => {
      void load();
      return capabilities.onWake(() => void load());
    }, [load]),
  );

  if (!data) {
    if (!error) return <Loading />;
    return (
      <Screen
        footer={
          error.kind === 'blocked' ? (
            <SignOut label={t('Дахин нэвтрэх')} kind="primary" />
          ) : (
            <Button label={t('Дахин оролдох')} onPress={() => void load()} />
          )
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>
            {error.kind === 'offline'
              ? t('Холбогдож чадсангүй')
              : error.kind === 'blocked'
                ? t('Дахин нэвтрэх хэрэгтэй')
                : t('Түр саатлаа')}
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
        <Title>{t('Миний ажлууд')}</Title>
        <T tone="muted">{profile.login}</T>
      </View>
      {error ? <ErrorNote>{error.message}</ErrorNote> : null}
      {refused ? <ErrorNote>{t('Шинэ ажлыг авч чадсангүй. {0}', refused)}</ErrorNote> : null}
      {jobs.length === 0 ? (
        <Card>
          <T size="lead">{t('Нээлттэй ажил алга')}</T>
          <T size="small" tone="muted">
            {t('Ажил өгсөн хүн тань холбоос эсвэл QR илгээнэ. Нээмэгц энд гарч ирнэ.')}
          </T>
        </Card>
      ) : (
        jobs.map((j) => <Job key={j.id} job={j} now={at} />)
      )}
      <Stuck jobs={jobs} />
      <UpdateCard />
      <InstallCard />
      <LanguageSetting />
      <View style={{ marginTop: 'auto' }}>
        <SignOut label={t('Гарах')} kind="secondary" />
      </View>
    </Screen>
  );
}

/** Хаагдсан ажил, ажлаас хасагдсан машины илгээгдээгүй зураг (машиных нь хуудас нээгдэхгүй): чимээгүй устгахгүй, өөрөө шийднэ. */
function Stuck({ jobs }: { jobs: InstallerJob[] }) {
  const lost =
    usePending()?.filter(
      (p) => p.problem !== null && !jobs.some((j) => j.id === p.job && j.units.some((u) => u.id === p.unit)),
    ) ?? [];
  if (lost.length === 0) return null;
  return (
    <Card tone="warning">
      <T style={{ fontWeight: '600' }}>{t('{0} зураг илгээгдсэнгүй', lost.length)}</T>
      <T size="small">
        {t(
          'Ажил хаагдсан эсвэл машин нь хасагдсан тул хүлээж авахгүй. Хэрэгтэй бол ажил өгсөн хүндээ хэлж ажлыг дахин авна уу.',
        )}
      </T>
      <Button
        kind="secondary"
        label={t('Утаснаас устгах')}
        onPress={() => {
          for (const p of lost) void dropPending(p.id);
        }}
      />
    </Card>
  );
}

const STATE = {
  todo: [t('Хийгээгүй'), 'muted'],
  installed: [t('Дуусгаагүй'), 'warning'],
  finished: [t('Дууссан'), 'brand'],
} as const;

function Job({ job, now }: { job: InstallerJob; now: number }) {
  const c = usePalette();
  const router = useRouter();
  const spare = job.new_unit_limit - job.added_units;
  const allDone = job.units.length > 0 && job.units.every((u) => u.state === 'finished');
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
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10 }}>
        {job.units.map((u, i) => {
          const [state, tone] = STATE[u.state];
          return (
            <Pressable
              key={u.id}
              role="link"
              onPress={() => {
                router.push({ pathname: '/install/unit/[job]/[unit]', params: { job: job.id, unit: u.id } });
              }}
              style={({ pressed }) => ({
                minHeight: 60,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderTopWidth: i === 0 ? 0 : 1,
                borderColor: c.border,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <View style={{ flex: 1 }}>
                <T style={{ fontWeight: '600' }}>{u.name}</T>
                {u.plate_number && u.plate_number !== u.name ? (
                  <T size="small" tone="muted">
                    {u.plate_number}
                  </T>
                ) : null}
              </View>
              <T size="small" tone={tone}>
                {u.state === 'todo' && u.has_device ? t('Төхөөрөмжтэй') : state}
              </T>
              <T tone="muted" aria-hidden>
                ›
              </T>
            </Pressable>
          );
        })}
        {job.units.length === 0 ? (
          <View style={{ padding: 16 }}>
            <T tone="muted">{t('Машин нэмээгүй байна.')}</T>
          </View>
        ) : null}
      </View>
      {spare > 0 ? (
        <Button
          kind="secondary"
          label={t('Шинэ машин нэмэх · {0} үлдсэн', spare)}
          onPress={() => {
            router.push({ pathname: '/install/new/[job]', params: { job: job.id } });
          }}
        />
      ) : null}
      <Button
        kind={allDone ? 'primary' : 'secondary'}
        label={t('Ажлыг дуусгах')}
        onPress={() => {
          router.push({ pathname: '/install/finish/[job]', params: { job: job.id } });
        }}
      />
    </View>
  );
}

function SignOut({ label, kind }: { label: string; kind: 'primary' | 'secondary' }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const router = useRouter();
  return (
    <View style={{ gap: 12 }}>
      {failed ? <ErrorNote>{t('Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.')}</ErrorNote> : null}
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

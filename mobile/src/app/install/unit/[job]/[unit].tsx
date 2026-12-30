// Нэг машин: төхөөрөмж, шууд шалгалт, зураг, дуусгах (ADR-0023 §3–4).
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { capabilities } from '@/capabilities';
import {
  finishUnit,
  type InstallerUnit,
  type PhotoKind,
  photoUrl,
  removeDevice,
  removePhoto,
  setIgnition,
} from '@/install/api';
import { checkRows, HINT_AFTER_MIN, HINTS, type Tone, waitedMin } from '@/install/checks';
import { addPhoto, dropPending, flushPhotos, usePending } from '@/install/photos';
import { PhotoTiles, type Tile } from '@/install/PhotoTiles';
import { spaced } from '@/install/serial';
import { useUnit } from '@/install/use-unit';
import { usePalette } from '@/theme';
import { Button, Card, ErrorNote, Input, Loading, Row, Screen, T } from '@/ui';
import { t as tr } from '@/i18n/t';

const JOBS: Href = '/install/jobs';
const MAX_PHOTOS = 10;
const KINDS: readonly { kind: PhotoKind; title: string; hint: string }[] = [
  { kind: 'placement', title: tr('Байрлал'), hint: tr('Төхөөрөмж хаана суусныг харуулна. Заавал') },
  { kind: 'wiring', title: tr('Холболт#утас'), hint: tr('Тэжээл, асаалтын утас') },
  { kind: 'plate', title: tr('Улсын дугаар'), hint: tr('Машинтай нь хамт') },
];
const noteKey = (job: string, unit: string): string => `install/note/${job}/${unit}`;

const INCOMPLETE = tr('Шалгалт дутуу байна. Шалтгааныг тайлбарт бичнэ үү');

export default function UnitWork() {
  const { job, unit: id } = useLocalSearchParams<{ job: string; unit: string }>();
  const state = useUnit(job, id);
  const { unit, error, load } = state;
  if (!unit) {
    if (!error) return <Loading />;
    const gone = error.code === 'not_found';
    return (
      <Screen back={tr('Машин')} fallback={JOBS}>
        <ErrorNote>{gone ? tr('Энэ ажил хаагдсан эсвэл машин жагсаалтаас хасагдсан байна') : error.message}</ErrorNote>
        {gone ? null : <Button label={tr('Дахин оролдох')} onPress={() => void load()} />}
      </Screen>
    );
  }
  return <Work job={job} unit={unit} error={error} load={load} change={state.change} />;
}

type Busy = 'finish' | 'detach' | 'ignition' | PhotoKind | null;

function Work({
  job,
  unit,
  error,
  load,
  change,
}: {
  job: string;
  unit: InstallerUnit;
  error: ApiError | null;
  load: () => Promise<void>;
  change: ReturnType<typeof useUnit>['change'];
}) {
  const router = useRouter();
  const refresh = useCallback(() => void load(), [load]);
  const pending = usePending(refresh);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [detaching, setDetaching] = useState(false);
  useEffect(() => {
    let live = true;
    const use = (raw: unknown) => {
      if (live) setNote((n) => n ?? (typeof raw === 'string' ? raw : (unit.note ?? '')));
    };
    capabilities.store.get(noteKey(job, unit.id)).then(use, use);
    return () => {
      live = false;
    };
  }, [job, unit.id, unit.note]);

  const { device, checks } = unit;
  const mine = device?.mine === true;
  const local = (pending ?? []).filter((p) => p.job === job && p.unit === unit.id);
  const tiles = (kind: PhotoKind): Tile[] => [
    ...unit.photos.filter((p) => p.kind === kind).map((p) => ({ id: p.id, uri: photoUrl(job, unit.id, p.id) })),
    // Илгээгдсэн ч утаснаас хараахан арилаагүй агшинд давхар харуулахгүй.
    ...local
      .filter((p) => p.kind === kind && !unit.photos.some((s) => s.id === p.id))
      .map((p) => ({ id: p.id, pending: p })),
  ];
  const count = KINDS.reduce((n, k) => n + tiles(k.kind).length, 0);
  const deviceForm: Href = { pathname: '/install/device/[job]/[unit]', params: { job, unit: unit.id } };

  const attempt = async (what: Exclude<Busy, null>, run: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    try {
      await run();
      return true;
    } catch (err) {
      setProblem(errorText(err));
      // Бүртгэл өөр талаас өөрчлөгдсөн бол одоогийнхыг нь харуулна.
      void load();
      return false;
    } finally {
      setBusy(null);
    }
  };
  const shoot = (kind: PhotoKind) =>
    attempt(kind, async () => {
      let image: Blob | null;
      try {
        image = await capabilities.takePhoto();
        if (!image) return;
        await addPhoto(job, unit.id, kind, image);
      } catch {
        throw new ApiError('rejected', tr('Зургийг хадгалж чадсангүй. Дахин авна уу'));
      }
      void flushPhotos();
    });
  const drop = (t: Tile, kind: PhotoKind) =>
    attempt(kind, async () => {
      if (t.pending) await dropPending(t.id);
      else await removePhoto(job, unit.id, t.id);
      await load();
    });
  const finish = () =>
    attempt('finish', async () => {
      const text = note?.trim() ?? '';
      if (tiles('placement').length === 0) throw new ApiError('rejected', tr('Төхөөрөмжийн байрлалын зураг авна уу'));
      if (checks && !checks.complete && !text) throw new ApiError('rejected', INCOMPLETE);
      await flushPhotos();
      await change(() => finishUnit(job, unit.id, text || null));
      await capabilities.store.remove([noteKey(job, unit.id)]).catch(() => undefined);
      if (router.canGoBack()) router.back();
      else router.replace(JOBS);
    });

  const plate = unit.plate_number ?? unit.name;
  return (
    <Screen
      back={plate}
      fallback={JOBS}
      footer={
        <>
          {/* Шалгалт энэ хооронд бүрэн болсон бол шаардлага хүчингүй. */}
          {problem && !(problem === INCOMPLETE && checks?.complete) ? <ErrorNote>{problem}</ErrorNote> : null}
          {mine ? (
            unit.finished_at ? null : (
              <Button label={tr('Машиныг дуусгах')} busy={busy === 'finish'} onPress={() => void finish()} />
            )
          ) : unit.active ? (
            <Button
              label={device ? tr('Төхөөрөмж солих') : tr('Төхөөрөмж холбох')}
              onPress={() => {
                router.push(deviceForm);
              }}
            />
          ) : null}
        </>
      }
    >
      {error ? <ErrorNote>{error.message}</ErrorNote> : null}
      {unit.finished_at ? (
        <Card>
          <T size="lead">{tr('Дууссан')}</T>
          <T size="small" tone="muted">
            {tr('Төхөөрөмж, зураг, асаалтыг өөрчилбөл дахин дуусгана.')}
          </T>
        </Card>
      ) : null}
      {unit.active ? null : (
        <Card tone="warning">
          <T>{tr('Энэ машиныг түр зогсоосон байна. Ажил өгсөн хүндээ хэлнэ үү.')}</T>
        </Card>
      )}
      {unit.name === plate ? null : <T tone="muted">{unit.name}</T>}

      <Section title={tr('Төхөөрөмж')}>
        {device ? (
          <View style={{ gap: 2 }}>
            <T selectable style={styles.serial}>
              {spaced(device.identifier)}
            </T>
            <T size="small" tone="muted">
              {[device.model, device.sim_phone ? `SIM ${device.sim_phone}` : null].filter(Boolean).join(' · ')}
            </T>
            {mine ? null : <T size="small">{tr('Өмнө нь бүртгэсэн төхөөрөмж. Солих бол шинийг нь уншуулна.')}</T>}
            {device.replaced ? (
              <T size="small" tone="muted">
                {tr(
                  '{0} {1}-ийг салгасан',
                  device.replaced.model ?? tr('Өмнөх төхөөрөмж'),
                  spaced(device.replaced.identifier),
                )}
              </T>
            ) : null}
          </View>
        ) : (
          <T tone="muted">{tr('Одоогоор төхөөрөмжгүй.')}</T>
        )}
        {mine && device.model_id ? (
          <Button
            kind="secondary"
            label={tr('Тохируулах заавар')}
            onPress={() => {
              router.push({
                pathname: '/install/setup/[model]',
                params: {
                  model: device.model_id ?? '',
                  job,
                  unit: unit.id,
                  ...(device.sim_phone ? { phone: device.sim_phone } : {}),
                },
              });
            }}
          />
        ) : null}
        {mine ? (
          detaching ? (
            <View style={{ gap: 12 }}>
              <T>{tr('Энэ төхөөрөмжийг машинаас салгах уу? Шалгалт эхнээсээ эхэлнэ.')}</T>
              <Row>
                <Button
                  grow={1}
                  kind="secondary"
                  label={tr('Болих')}
                  onPress={() => {
                    setDetaching(false);
                  }}
                />
                <Button
                  grow={1}
                  label={tr('Салгах')}
                  busy={busy === 'detach'}
                  onPress={() => {
                    void attempt('detach', () => change(() => removeDevice(job, unit.id))).then(() => {
                      setDetaching(false);
                    });
                  }}
                />
              </Row>
            </View>
          ) : (
            <Row>
              <Button
                grow={1}
                kind="secondary"
                label={tr('Солих')}
                onPress={() => {
                  router.push(deviceForm);
                }}
              />
              <Button
                grow={1}
                kind="secondary"
                label={tr('Салгах')}
                onPress={() => {
                  setDetaching(true);
                }}
              />
            </Row>
          )
        ) : null}
      </Section>

      {mine ? (
        <>
          <Section title={tr('Шалгалт')}>
            {checks ? (
              <>
                <View role="list">
                  {checkRows(checks).map((r) => (
                    <View key={r.key} role="listitem" style={styles.check}>
                      <State tone={r.tone} />
                      <View style={{ flex: 1 }}>
                        <T style={{ fontWeight: '600' }}>{r.title}</T>
                        <T size="small" tone="muted">
                          {r.text}
                        </T>
                      </View>
                    </View>
                  ))}
                </View>
                {checks.connection.status === 'waiting' && waitedMin(checks) >= HINT_AFTER_MIN ? (
                  <Card tone="warning">
                    <T style={{ fontWeight: '600' }}>
                      {tr('{0} минут хүлээлээ. Дараахыг шалгаарай', waitedMin(checks))}
                    </T>
                    {HINTS.map((h) => (
                      <T key={h} size="small">
                        {h}
                      </T>
                    ))}
                  </Card>
                ) : null}
                {checks.ignition.status === 'ok' ? null : (
                  <Button
                    kind="secondary"
                    busy={busy === 'ignition'}
                    label={
                      checks.ignition.status === 'not_wired'
                        ? tr('Асаалтын утас холбосон')
                        : tr('Асаалтын утас холбоогүй')
                    }
                    onPress={() =>
                      void attempt('ignition', () =>
                        change(() => setIgnition(job, unit.id, checks.ignition.status === 'not_wired')),
                      )
                    }
                  />
                )}
              </>
            ) : (
              <T tone="muted">{tr('Шалгалт түр уншигдахгүй байна. Автоматаар дахин оролдоно.')}</T>
            )}
          </Section>
        </>
      ) : null}

      {/* Төхөөрөмжөө салгасан ч авсан зургаа харж, хасах боломжтой байна. */}
      {mine || count > 0 ? (
        <Section title={tr('Зураг')}>
          {KINDS.map((k) => (
            <PhotoTiles
              key={k.kind}
              title={k.title}
              hint={k.hint}
              tiles={tiles(k.kind)}
              busy={busy !== null}
              onAdd={mine && count < MAX_PHOTOS ? () => void shoot(k.kind) : null}
              onRemove={(t) => void drop(t, k.kind)}
            />
          ))}
        </Section>
      ) : null}

      {mine ? (
        <>
          {note === null ? null : (
            <Input
              label={checks?.complete ? tr('Тайлбар (заавал биш)') : tr('Тайлбар: юу дутуу, яагаад')}
              value={note}
              maxLength={1000}
              multiline
              onChangeText={(v) => {
                setNote(v);
                setProblem(null);
                void capabilities.store.set(noteKey(job, unit.id), v).catch(() => undefined);
              }}
            />
          )}
        </>
      ) : null}
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View role="region" aria-label={title} style={{ gap: 12 }}>
      <T size="lead" role="heading" aria-level={2}>
        {title}
      </T>
      {children}
    </View>
  );
}

const MARK: Record<Tone, { sign: string; label: string }> = {
  ok: { sign: '✓', label: tr('Болсон') },
  waiting: { sign: '…', label: tr('Хүлээж байна') },
  none: { sign: '–', label: tr('Хамаарахгүй') },
};
function State({ tone }: { tone: Tone }) {
  const c = usePalette();
  const { sign, label } = MARK[tone];
  const ok = tone === 'ok';
  return (
    <View
      role="img"
      aria-label={label}
      style={[
        styles.state,
        ok ? { backgroundColor: c.brandFill } : { borderWidth: 1.5, borderColor: c.borderStrong },
        tone === 'none' && { borderStyle: 'dashed' },
      ]}
    >
      <T size="small" style={{ color: ok ? c.onBrand : c.muted, fontWeight: '600', lineHeight: 18 }} aria-hidden>
        {sign}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  serial: { fontSize: 20, lineHeight: 28, fontWeight: '600', fontVariant: ['tabular-nums'] },
  check: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  state: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});

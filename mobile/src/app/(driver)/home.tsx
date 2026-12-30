// Жолоочийн ажил: өчигдөр, өнөөдөр, маргаашийн маршрут (ADR-0022 §4).
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { MyRoute, MyStop } from '@/api';
import { clock, dayTitle, windowText } from '@/dates';
import { DriverTabs } from '@/DriverTabs';
import { InstallCard } from '@/InstallCard';
import { UpdateCard } from '@/Update';
import { unitLabel } from '@/my-unit';
import { PushOffer } from '@/push';
import { currentStop, onlyPickup, routeStep, stopDone, stopTitle, summary } from '@/progress';
import { isOpen } from '@/queue';
import { SyncNote } from '@/SyncNote';
import { usePalette } from '@/theme';
import { Button, Card, Row, Screen, Segmented, T, Title } from '@/ui';
import { useWork } from '@/work';
import { t } from '@/i18n/t';

const DAYS = [
  { key: -1, label: t('Өчигдөр') },
  { key: 0, label: t('Өнөөдөр') },
  { key: 1, label: t('Маргааш') },
];
const DAY_MS = 86_400_000;

export default function Home() {
  const { profile, routes, now } = useWork();
  const [day, setDay] = useState(0);
  const router = useRouter();
  const { unit, timezone, can_choose_unit: canChoose } = profile;
  const choose = () => {
    router.push('/unit');
  };
  const list = (routes ?? []).filter((r) => r.day === day);
  // Нэг өдөр хэд хэдэн маршрут байвал дуусаагүй эхнийх нь доод товчинд гарна.
  const next = day === 1 ? undefined : list.find((r) => routeStep(r) !== null);
  return (
    <Screen
      tabs={<DriverTabs active="home" />}
      footer={next ? <NextStep route={next} several={list.length > 1} /> : undefined}
    >
      <View>
        <T size="small" tone="muted">
          {dayTitle(new Date(now + day * DAY_MS), timezone)}
        </T>
        <Title>{DAYS.find((d) => d.key === day)?.label ?? ''}</Title>
      </View>
      <SyncNote />
      <Segmented label={t('Өдөр')} value={day} options={DAYS} onChange={setDay} />
      {unit ? (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <T size="small" tone="muted">
                {t('Таны машин')}
              </T>
              <T size="lead">{unitLabel(unit)}</T>
            </View>
            {canChoose ? <Button label={t('Солих')} kind="secondary" onPress={choose} /> : null}
          </View>
        </Card>
      ) : (
        <Card>
          <T size="lead">{canChoose ? t('Аль машинд явах вэ?') : t('Машин оноогоогүй байна')}</T>
          <T size="small" tone="muted">
            {canChoose
              ? t('Машинаа сонговол маршрут энд харагдана.')
              : t('Диспетчер машин оноомогц ажил энд харагдана.')}
          </T>
          {canChoose ? (
            <View style={{ marginTop: 12 }}>
              <Button label={t('Машинаа сонгох')} onPress={choose} />
            </View>
          ) : null}
        </Card>
      )}
      {unit && routes !== null && list.length === 0 ? (
        <View style={{ gap: 4, paddingVertical: 24 }}>
          <T size="lead">{day === 0 ? t('Өнөөдөр маршрут алга') : t('Маршрут алга')}</T>
          <T tone="muted">{t('Диспетчер маршрут оноомогц энд гарч ирнэ.')}</T>
        </View>
      ) : null}
      {list.map((r) => (
        <RouteList key={r.id} route={r} timezone={timezone} />
      ))}
      <PushOffer />
      <UpdateCard />
      <InstallCard />
    </Screen>
  );
}

function NextStep({ route, several }: { route: MyRoute; several: boolean }) {
  const { tap, profile } = useWork();
  const [busy, setBusy] = useState(false);
  const step = routeStep(route);
  if (!step) return null;
  const time = clock(route.start_at, profile.timezone);
  const label = `${step === 'accept' ? t('Хүлээн авах') : t('Замд гарах')}${several ? ` · ${time}` : ''}`;
  return (
    <Button
      label={label}
      busy={busy}
      onPress={() => {
        setBusy(true);
        void tap({ kind: step, route_id: route.id, label: `${label}, ${route.date}` }).finally(() => {
          setBusy(false);
        });
      }}
    />
  );
}

function RouteList({ route, timezone }: { route: MyRoute; timezone: string }) {
  const c = usePalette();
  const done = route.stops.filter(stopDone).length;
  const total = route.stops.length;
  const current = currentStop(route);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 6 }}>
        <T size="small" tone="muted">
          <T style={{ fontWeight: '600' }}>
            {done} / {total}
          </T>{' '}
          {t('цэг', total)} ·{' '}
          {route.started_at
            ? t('{0}-д гарсан', clock(route.started_at, timezone))
            : t('{0}-д эхэлнэ', clock(route.start_at, timezone))}
        </T>
        <View
          role="progressbar"
          aria-label={t('Дууссан цэг')}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          style={{ height: 6, borderRadius: 3, backgroundColor: c.sunken }}
        >
          <View
            style={{
              height: 6,
              borderRadius: 3,
              width: `${total ? (done / total) * 100 : 0}%`,
              backgroundColor: c.brand,
            }}
          />
        </View>
      </View>
      {route.note ? (
        <Card>
          <T size="small">{route.note}</T>
        </Card>
      ) : null}
      <View role="list">
        {route.stops.map((s, i) => (
          <StopRow
            key={s.id}
            route={route}
            stop={s}
            n={i + 1}
            current={s.id === current?.id}
            last={i === total - 1}
            timezone={timezone}
          />
        ))}
      </View>
    </View>
  );
}

function StopRow({
  route,
  stop,
  n,
  current,
  last,
  timezone,
}: {
  route: MyRoute;
  stop: MyStop;
  n: number;
  current: boolean;
  last: boolean;
  timezone: string;
}) {
  const c = usePalette();
  const router = useRouter();
  const { tap } = useWork();
  const done = stopDone(stop);
  const failed = done && stop.orders.some((o) => o.status === 'failed');
  const name = stopTitle(stop);
  const drops = stop.orders.filter((o) => o.action === 'dropoff' && isOpen(o.status));
  const eta = stop.eta_arrive_at ?? stop.plan_arrive_at;
  const [first] = stop.orders;
  const time = done
    ? stop.arrived_at && clock(stop.arrived_at, timezone)
    : stop.arrived_at
      ? t('{0}-д ирсэн', clock(stop.arrived_at, timezone))
      : (eta && `~${clock(eta, timezone)}`) || (first && windowText(first.from, first.to, timezone));
  const open = () => {
    router.push(`/stop/${stop.id}`);
  };
  return (
    <View role="listitem" style={styles.row}>
      <View style={{ width: 28, alignItems: 'center' }}>
        <View
          style={[
            styles.line,
            { backgroundColor: c.border },
            n === 1 && { top: 24 },
            last && { bottom: undefined, height: 24 },
          ]}
        />
        <View
          style={[
            styles.circle,
            {
              backgroundColor: done ? c.brandFill : current ? c.ink : c.surface,
              borderColor: done ? c.brandFill : current ? c.ink : c.borderStrong,
            },
          ]}
        >
          <T
            size="small"
            style={{ fontWeight: '600', lineHeight: 18, color: done ? c.onBrand : current ? c.surface : c.ink }}
          >
            {done ? '✓' : n}
          </T>
        </View>
      </View>
      <View style={[{ flex: 1 }, current && [styles.current, { backgroundColor: c.brandTint }]]}>
        <Pressable role="link" aria-label={`${n}. ${name}`} onPress={open} style={styles.press}>
          <T style={{ fontWeight: done ? '400' : '600' }} tone={done ? 'muted' : 'ink'} numberOfLines={2}>
            {name}
          </T>
          {name === stop.address || done ? null : (
            <T size="small" numberOfLines={2}>
              {stop.address}
            </T>
          )}
          <T size="small" tone="muted">
            {[summary(stop), time].filter(Boolean).join(' · ')}
          </T>
          {stop.orders.every((o) => o.status === 'cancelled') ? (
            <T size="small" tone="danger">
              {t('Цуцалсан')}
            </T>
          ) : null}
          {failed ? (
            <T size="small" tone="danger">
              {t('Хүргэж чадаагүй захиалгатай')}
            </T>
          ) : null}
          {stop.orders.some((o) => o.review) ? (
            <T size="small" tone="warning">
              {t('Диспетчер шалгаж байна')}
            </T>
          ) : null}
        </Pressable>
        {current ? (
          <Row>
            <Button
              label={stop.arrived_at === null ? t('Навигац') : t('Мэдээлэл')}
              kind="secondary"
              grow={1}
              onPress={open}
            />
            {stop.arrived_at === null ? (
              <Button
                label={t('Ирлээ')}
                grow={1.4}
                onPress={() => {
                  void tap({ kind: 'arrive', route_id: route.id, stop_id: stop.id, label: t('Ирсэн: {0}', name) });
                }}
              />
            ) : onlyPickup(stop) ? (
              <Button
                label={t('Ачаад явлаа')}
                grow={1.4}
                onPress={() => {
                  void tap({ kind: 'depart', route_id: route.id, stop_id: stop.id, label: t('Явсан: {0}', name) });
                }}
              />
            ) : (
              <Button
                label={t('Хүргэх')}
                grow={1.4}
                onPress={() => {
                  const [only] = drops;
                  // Ганц захиалгатай бол шууд баталгааны маягт руу.
                  if (only && drops.length === 1 && !only.review) router.push(`/deliver/${only.id}`);
                  else open();
                }}
              />
            )}
          </Row>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 12 },
  line: { position: 'absolute', top: 0, bottom: 0, width: 2 },
  circle: {
    marginTop: 10,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  press: { minHeight: 48, paddingVertical: 10, justifyContent: 'center' },
  current: { borderRadius: 12, paddingHorizontal: 12, paddingBottom: 12, marginVertical: 2 },
});

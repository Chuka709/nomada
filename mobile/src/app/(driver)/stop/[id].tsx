import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';
import type { MyOrder } from '@/api';
import { capabilities } from '@/capabilities';
import { clock, windowText } from '@/dates';
import { MapButtons } from '@/MapButtons';
import { onlyPickup, STATUS, stopTitle } from '@/progress';
import { isOpen } from '@/queue';
import { SyncNote } from '@/SyncNote';
import { Button, Card, Row, Screen, T } from '@/ui';
import { useWork } from '@/work';
import { t } from '@/i18n/t';

const amount = (o: MyOrder): string =>
  [o.goods, o.weight_kg !== null && t('{0} кг', o.weight_kg), o.volume_m3 !== null && t('{0} м³', o.volume_m3)]
    .filter(Boolean)
    .join(' · ');
/** «99112233, 88001122» → тус бүр. */
const phones = (raw: string | null): string[] =>
  (raw ?? '').split(/[,;/]/).flatMap((x) => (x.replace(/\D/g, '').length >= 6 ? [x.trim()] : []));

export default function Stop() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { routes, profile, tap } = useWork();
  const router = useRouter();
  const tz = profile.timezone;
  const route = routes?.find((r) => r.stops.some((s) => s.id === id));
  const stop = route?.stops.find((s) => s.id === id);
  if (!route || !stop) {
    return (
      <Screen back={t('Цэг')}>
        <T tone="muted">{routes ? t('Энэ цэг маршрутаас хасагдсан байна.') : t('Ачаалж байна…')}</T>
      </Screen>
    );
  }
  const name = stopTitle(stop);
  const working = route.day < 1 && route.started_at !== null;
  const visit = (kind: 'arrive' | 'depart') => {
    void tap({
      kind,
      route_id: route.id,
      stop_id: stop.id,
      label: `${kind === 'arrive' ? t('Ирсэн') : t('Явсан')}: ${name}`,
    });
  };
  const hasOpen = stop.orders.some((o) => isOpen(o.status));
  return (
    <Screen
      back={name}
      footer={
        !working || !hasOpen ? undefined : stop.arrived_at === null ? (
          <Button
            label={t('Ирлээ')}
            onPress={() => {
              visit('arrive');
            }}
          />
        ) : stop.departed_at === null && onlyPickup(stop) ? (
          <Button
            label={t('Ачаад явлаа')}
            onPress={() => {
              visit('depart');
            }}
          />
        ) : undefined
      }
    >
      <SyncNote />
      <View style={{ gap: 4 }}>
        <T>{stop.address}</T>
        <T size="small" tone="muted">
          {stop.arrived_at
            ? stop.departed_at
              ? t('{0}-д ирсэн, {1}-д явсан', clock(stop.arrived_at, tz), clock(stop.departed_at, tz))
              : t('{0}-д ирсэн', clock(stop.arrived_at, tz))
            : hasOpen && (stop.eta_arrive_at ?? stop.plan_arrive_at)
              ? t('Ойролцоогоор {0}-д хүрнэ', clock(stop.eta_arrive_at ?? stop.plan_arrive_at ?? '', tz))
              : hasOpen
                ? t('Ирэх цаг тооцоогүй')
                : ''}
        </T>
      </View>
      <MapButtons to={stop.location} />
      {route.started_at === null && route.day < 1 ? (
        <Card>
          <T size="small">{t('Хүргэлтээ тэмдэглэхийн тулд эхлээд «Замд гарах» дарна уу.')}</T>
        </Card>
      ) : null}
      {stop.orders.map((o) => (
        <Card key={`${o.id}${o.action}`}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
            <T size="small" tone="muted">
              {o.action === 'pickup' ? t('Ачих') : t('Хүргэх')} · № {o.number}
            </T>
            <T size="small" tone={o.status === 'failed' ? 'danger' : o.status === 'delivered' ? 'brand' : 'muted'}>
              {STATUS[o.status]}
            </T>
          </View>
          {o.customer ? <T size="lead">{o.customer}</T> : null}
          {amount(o) ? <T>{amount(o)}</T> : null}
          {windowText(o.from, o.to, tz) ? (
            <T size="small" tone="muted">
              {t('Хугацаа: {0}', windowText(o.from, o.to, tz) ?? '')}
            </T>
          ) : null}
          {o.note ? <T size="small">{o.note}</T> : null}
          {o.review ? (
            <T size="small" tone="warning">
              {t('Таны тэмдэглэснийг диспетчер шалгаж байна')}
            </T>
          ) : null}
          <View style={{ gap: 8, marginTop: 8 }}>
            {phones(o.phone).map((p) => (
              <Button
                key={p}
                label={t('Залгах {0}', p)}
                kind="secondary"
                onPress={() => {
                  capabilities.call(p);
                }}
              />
            ))}
            <Button
              label={t('Диспетчерт бичих')}
              kind="secondary"
              onPress={() => {
                router.push(`/chat?order=${o.id}`);
              }}
            />
            {working && o.action === 'dropoff' && isOpen(o.status) && !o.review ? (
              <Row>
                <Button
                  label={t('Чадсангүй')}
                  kind="secondary"
                  grow={1}
                  onPress={() => {
                    router.push(`/fail/${o.id}`);
                  }}
                />
                <Button
                  label={t('Хүргэлээ')}
                  grow={1.4}
                  onPress={() => {
                    router.push(`/deliver/${o.id}`);
                  }}
                />
              </Row>
            ) : null}
          </View>
        </Card>
      ))}
    </Screen>
  );
}

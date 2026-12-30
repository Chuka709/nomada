// Машинаа сонгох: диспетчерийн зөвшөөрсөн машинууд. Өөр жолоочтойг нь авахдаа баталгаажуулна.
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ApiError, errorText, leaveUnit, listUnits, type MyUnit, takeUnit } from '@/api';
import { matchUnits, unitLabel } from '@/my-unit';
import { usePalette } from '@/theme';
import { Button, Card, ErrorNote, Input, Screen, T } from '@/ui';
import { useWork } from '@/work';
import { t } from '@/i18n/t';

const SEARCH_FROM = 8;

export default function ChooseUnit() {
  const { sync } = useWork();
  const router = useRouter();
  const [units, setUnits] = useState<MyUnit[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'take' | 'leave' | null>(null);
  const load = useCallback(
    () =>
      listUnits().then(setUnits, (err: unknown) => {
        setError(errorText(err));
      }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const unit = units?.find((u) => u.id === picked);
  const current = units?.find((u) => u.current);
  const run = (kind: 'take' | 'leave', work: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    // Илгээгдээгүй үйлдэл эхлээд хуучин машин дээрээ бүртгэгдэнэ.
    sync()
      .then(work)
      .then(
        async () => {
          await sync();
          if (router.canGoBack()) router.back();
          else router.replace('/home');
        },
        async (err: unknown) => {
          // Сонгож байх хооронд өөр хүн суусан: шинэ төлөвийг харуулж, дахин асууна.
          if (err instanceof ApiError && err.code === 'occupied') await load();
          else setError(errorText(err));
          setBusy(null);
        },
      )
      .catch((err: unknown) => {
        setError(errorText(err));
        setBusy(null);
      });
  };
  return (
    <Screen
      back={t('Машинаа сонгох')}
      footer={
        unit && !unit.current ? (
          <Button
            label={unit.occupied ? t('Тийм, би явж байна') : t('Энэ машинд суух')}
            busy={busy === 'take'}
            onPress={() => {
              run('take', () => takeUnit(unit.id, unit.occupied));
            }}
          />
        ) : undefined
      }
    >
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {units === null && !error ? <T tone="muted">{t('Ачаалж байна…')}</T> : null}
      {units === null && error ? (
        <Button
          label={t('Дахин оролдох')}
          kind="secondary"
          onPress={() => {
            setError(null);
            void load();
          }}
        />
      ) : null}
      {units?.length === 0 ? <T tone="muted">{t('Сонгох машин алга. Диспетчертээ хандана уу.')}</T> : null}
      {units && units.length > SEARCH_FROM ? (
        <Input label={t('Нэр, улсын дугаар')} value={q} onChangeText={setQ} autoCorrect={false} />
      ) : null}
      {units && units.length > 0 ? (
        <View role="radiogroup" aria-label={t('Машин')} style={{ gap: 8 }}>
          {matchUnits(units, q).map((u) => (
            <UnitRow
              key={u.id}
              unit={u}
              on={u.id === picked || (picked === null && u.current)}
              onPick={() => {
                setPicked(u.id);
                setError(null);
              }}
            />
          ))}
          {matchUnits(units, q).length === 0 ? <T tone="muted">{t('Ийм машин алга')}</T> : null}
        </View>
      ) : null}
      {unit?.occupied ? (
        <Card tone="warning">
          <T style={{ fontWeight: '600' }}>{t('{0} машинд өөр жолооч бүртгэлтэй байна', unit.name)}</T>
          <T size="small">{t('Та суувал тэр жолооч машинаас буусан болно.')}</T>
        </Card>
      ) : null}
      {current ? (
        <View style={{ marginTop: 'auto', paddingTop: 16 }}>
          <Button
            label={t('Машинаас буух')}
            kind="secondary"
            busy={busy === 'leave'}
            onPress={() => {
              run('leave', leaveUnit);
            }}
          />
        </View>
      ) : null}
    </Screen>
  );
}

function UnitRow({ unit, on, onPick }: { unit: MyUnit; on: boolean; onPick: () => void }) {
  const c = usePalette();
  const note = unit.current ? t('Таны машин') : unit.occupied ? t('Өөр жолоочтой') : null;
  return (
    <Pressable
      role="radio"
      aria-checked={on}
      onPress={onPick}
      style={[styles.row, { borderColor: on ? c.brand : c.border, backgroundColor: on ? c.brandTint : c.surface }]}
    >
      <T style={{ flex: 1, fontWeight: '600' }}>{unitLabel(unit)}</T>
      {note ? (
        <T size="small" tone={unit.current ? 'brand' : 'muted'}>
          {note}
        </T>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
  },
});

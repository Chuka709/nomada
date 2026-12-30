// Бүртгэлгүй машин нэмэх (ADR-0023 §3): менежерийн зөвшөөрсөн тоонд.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { errorText } from '@/api';
import { addUnit } from '@/install/api';
import { Choice } from '@/install/Choice';
import { Button, ErrorNote, Input, Screen, T } from '@/ui';
import { t } from '@/i18n/t';

const TYPES = [
  { key: 'car', label: t('Суудлын') },
  { key: 'truck', label: t('Ачааны') },
  { key: 'bus', label: t('Автобус') },
  { key: 'special', label: t('Тусгай техник') },
  { key: 'trailer', label: t('Чиргүүл') },
  { key: 'motorcycle', label: t('Мотоцикл') },
  { key: 'other', label: t('Бусад') },
] as const;

export default function NewUnit() {
  const { job } = useLocalSearchParams<{ job: string }>();
  const router = useRouter();
  const [plate, setPlate] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]['key']>('car');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    if (!plate.trim()) {
      setProblem(t('Улсын дугаар оруулна уу'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const unit = await addUnit(job, plate.trim(), type);
      router.replace({ pathname: '/install/unit/[job]/[unit]', params: { job, unit } });
    } catch (err) {
      setProblem(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Screen
      back={t('Шинэ машин')}
      fallback="/install/jobs"
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          <Button label={t('Бүртгэх')} busy={busy} onPress={() => void save()} />
        </>
      }
    >
      <T tone="muted">{t('Жагсаалтад байхгүй машиныг л нэмнэ.')}</T>
      <Input
        label={t('Улсын дугаар')}
        value={plate}
        maxLength={20}
        autoComplete="off"
        autoCapitalize="characters"
        onChangeText={setPlate}
      />
      <Choice label={t('Төрөл')} value={type} options={TYPES} onChange={setType} />
    </Screen>
  );
}

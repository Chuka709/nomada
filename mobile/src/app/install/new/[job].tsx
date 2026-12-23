// Бүртгэлгүй машин нэмэх (ADR-0023 §3): менежерийн зөвшөөрсөн тоонд.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { errorText } from '@/api';
import { addUnit } from '@/install/api';
import { Choice } from '@/install/Choice';
import { Button, ErrorNote, Input, Screen, T } from '@/ui';

const TYPES = [
  { key: 'car', label: 'Суудлын' },
  { key: 'truck', label: 'Ачааны' },
  { key: 'bus', label: 'Автобус' },
  { key: 'special', label: 'Тусгай техник' },
  { key: 'trailer', label: 'Чиргүүл' },
  { key: 'motorcycle', label: 'Мотоцикл' },
  { key: 'other', label: 'Бусад' },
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
      setProblem('Улсын дугаар оруулна уу');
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
      back="Шинэ машин"
      fallback="/install/jobs"
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          <Button label="Бүртгэх" busy={busy} onPress={() => void save()} />
        </>
      }
    >
      <T tone="muted">Жагсаалтад байхгүй машиныг л нэмнэ.</T>
      <Input
        label="Улсын дугаар"
        value={plate}
        maxLength={20}
        autoComplete="off"
        autoCapitalize="characters"
        onChangeText={setPlate}
      />
      <Choice label="Төрөл" value={type} options={TYPES} onChange={setType} />
    </Screen>
  );
}

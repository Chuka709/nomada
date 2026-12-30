// Ажлыг дуусгах: эрх тэр даруй хаагдах тул юу дутууг эхлээд харуулна.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { errorText } from '@/api';
import { finishJob, type InstallerJob, listJobs } from '@/install/api';
import { flushPhotos, listPending, usePending } from '@/install/photos';
import { Button, Card, ErrorNote, Input, Loading, Screen, T } from '@/ui';
import { t } from '@/i18n/t';

export default function FinishJob() {
  const { job: id } = useLocalSearchParams<{ job: string }>();
  const router = useRouter();
  const pending = usePending()?.filter((p) => p.job === id) ?? [];
  const [job, setJob] = useState<InstallerJob | 'gone' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    listJobs().then(
      (jobs) => {
        setJob(jobs.find((j) => j.id === id) ?? 'gone');
        setProblem(null);
      },
      (err: unknown) => {
        setProblem(errorText(err));
      },
    );
  }, [id]);
  useEffect(load, [load]);
  if (!job && !problem) return <Loading />;
  if (!job || job === 'gone') {
    return (
      <Screen back={t('Ажлыг дуусгах')} fallback="/install/jobs">
        {job ? <T>{t('Энэ ажил аль хэдийн хаагдсан байна.')}</T> : <ErrorNote>{problem}</ErrorNote>}
        {job ? null : <Button label={t('Дахин оролдох')} onPress={load} />}
      </Screen>
    );
  }
  const left = job.units.filter((u) => u.state !== 'finished');
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (left.length > 0 && !note.trim()) {
        setProblem(t('Дуусаагүй машины шалтгааныг тайлбарт бичнэ үү'));
        return;
      }
      await flushPhotos();
      const waiting = (await listPending()).filter((p) => p.job === id).length;
      if (waiting > 0) {
        setProblem(
          t(
            '{0} зураг илгээгдээгүй байна. Сүлжээтэй газар дахин оролдох эсвэл машины хуудас, ажлын жагсаалтаас хасна уу',
            waiting,
          ),
        );
        return;
      }
      await finishJob(id, note.trim() || null);
      router.dismissTo('/install/jobs');
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen
      back={t('Ажлыг дуусгах')}
      fallback="/install/jobs"
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          <Button label={t('Ажлыг дуусгах')} busy={busy} onPress={() => void save()} />
        </>
      }
    >
      <View style={{ gap: 4 }}>
        <T size="lead">{job.organization}</T>
        <T tone="muted">{t('Дуусгасны дараа энэ ажлын машинуудыг дахин харахгүй, засахгүй.')}</T>
      </View>
      {left.length > 0 ? (
        <Card tone="warning">
          <T style={{ fontWeight: '600' }}>{t('{0} машин дуусаагүй байна', left.length)}</T>
          <T size="small">{left.map((u) => u.plate_number ?? u.name).join(', ')}</T>
        </Card>
      ) : (
        <T>{job.units.length === 0 ? t('Машин нэмээгүй байна.') : t('{0} машин бүгд дууссан.', job.units.length)}</T>
      )}
      {pending.length > 0 ? <T tone="warning">{t('{0} зураг илгээгдэхийг хүлээж байна.', pending.length)}</T> : null}
      <Input
        label={left.length > 0 ? t('Тайлбар: яагаад дуусаагүй') : t('Тайлбар (заавал биш)')}
        value={note}
        maxLength={1000}
        multiline
        onChangeText={setNote}
      />
    </Screen>
  );
}

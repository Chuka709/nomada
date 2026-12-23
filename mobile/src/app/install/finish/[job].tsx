// Ажлыг дуусгах: эрх тэр даруй хаагдах тул юу дутууг эхлээд харуулна.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { errorText } from '@/api';
import { finishJob, type InstallerJob, listJobs } from '@/install/api';
import { flushPhotos, listPending, usePending } from '@/install/photos';
import { Button, Card, ErrorNote, Input, Loading, Screen, T } from '@/ui';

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
      <Screen back="Ажлыг дуусгах" fallback="/install/jobs">
        {job ? <T>Энэ ажил аль хэдийн хаагдсан байна.</T> : <ErrorNote>{problem}</ErrorNote>}
        {job ? null : <Button label="Дахин оролдох" onPress={load} />}
      </Screen>
    );
  }
  const left = job.units.filter((u) => u.state !== 'finished');
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (left.length > 0 && !note.trim()) {
        setProblem('Дуусаагүй машины шалтгааныг тайлбарт бичнэ үү');
        return;
      }
      await flushPhotos();
      const waiting = (await listPending()).filter((p) => p.job === id).length;
      if (waiting > 0) {
        setProblem(
          `${waiting} зураг илгээгдээгүй байна. Сүлжээтэй газар дахин оролдох эсвэл машины хуудас, ажлын жагсаалтаас хасна уу`,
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
      back="Ажлыг дуусгах"
      fallback="/install/jobs"
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          <Button label="Ажлыг дуусгах" busy={busy} onPress={() => void save()} />
        </>
      }
    >
      <View style={{ gap: 4 }}>
        <T size="lead">{job.organization}</T>
        <T tone="muted">Дуусгасны дараа энэ ажлын машинуудыг дахин харахгүй, засахгүй.</T>
      </View>
      {left.length > 0 ? (
        <Card tone="warning">
          <T style={{ fontWeight: '600' }}>{left.length} машин дуусаагүй байна</T>
          <T size="small">{left.map((u) => u.plate_number ?? u.name).join(', ')}</T>
        </Card>
      ) : (
        <T>{job.units.length === 0 ? 'Машин нэмээгүй байна.' : `${job.units.length} машин бүгд дууссан.`}</T>
      )}
      {pending.length > 0 ? <T tone="warning">{pending.length} зураг илгээгдэхийг хүлээж байна.</T> : null}
      <Input
        label={left.length > 0 ? 'Тайлбар: яагаад дуусаагүй' : 'Тайлбар (заавал биш)'}
        value={note}
        maxLength={1000}
        multiline
        onChangeText={setNote}
      />
    </Screen>
  );
}

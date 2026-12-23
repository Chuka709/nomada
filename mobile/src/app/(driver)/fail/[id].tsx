import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { type Reason, REASONS } from '@/progress';
import { isOpen } from '@/queue';
import { usePalette } from '@/theme';
import { Button, ErrorNote, Input, Screen, T } from '@/ui';
import { findOrder, useWork } from '@/work';

export default function Fail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { routes, act } = useWork();
  const router = useRouter();
  const c = usePalette();
  const [reason, setReason] = useState<Reason | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const found = findOrder(routes, id);
  if (!found || !isOpen(found.order.status)) {
    return (
      <Screen back="Хүргэж чадсангүй">
        <T tone="muted">Энэ захиалга дууссан эсвэл маршрутаас хасагдсан байна.</T>
      </Screen>
    );
  }
  const { number } = found.order;
  const save = async () => {
    if (!reason) {
      setError('Шалтгаанаа сонгоно уу');
      return;
    }
    if (reason === 'other' && note.trim() === '') {
      setError('«Бусад» шалтгааныг тайлбарлана уу');
      return;
    }
    setBusy(true);
    try {
      await act({
        kind: 'fail',
        order_id: id,
        reason,
        note: note.trim() || null,
        label: `Амжилтгүй № ${number}: ${REASONS[reason].toLowerCase()}`,
      });
      if (router.canGoBack()) router.back();
      else router.replace('/home');
    } catch {
      setError('Утсанд хадгалж чадсангүй. Дахин оролдоно уу');
      setBusy(false);
    }
  };
  return (
    <Screen
      back={`№ ${number} · Хүргэж чадсангүй`}
      footer={
        <>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button label="Амжилтгүй гэж тэмдэглэх" busy={busy} onPress={() => void save()} />
        </>
      }
    >
      <View role="radiogroup" aria-label="Шалтгаан" style={{ gap: 8 }}>
        {(Object.entries(REASONS) as [Reason, string][]).map(([k, label]) => {
          const on = reason === k;
          return (
            <Pressable
              key={k}
              role="radio"
              aria-checked={on}
              onPress={() => {
                setReason(k);
                setError(null);
              }}
              style={{
                minHeight: 52,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingHorizontal: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: on ? c.brand : c.border,
                backgroundColor: on ? c.brandTint : c.surface,
              }}
            >
              <View
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  borderWidth: on ? 6 : 2,
                  borderColor: on ? c.brand : c.borderStrong,
                }}
              />
              <T>{label}</T>
            </Pressable>
          );
        })}
      </View>
      <Input
        label={reason === 'other' ? 'Тайлбар' : 'Тайлбар (заавал биш)'}
        value={note}
        maxLength={1000}
        multiline
        onChangeText={setNote}
      />
    </Screen>
  );
}

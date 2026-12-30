// Хүргэлтийн баталгаа: хүн, зураг, гарын үсгийн дор хаяж нэг. Зураг, бичвэр шууд утсанд хадгалагдана: камер нээгдэхэд
// утас хуудсыг хаасан ч дахин нээхэд үргэлжилнэ.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { z } from 'zod';
import { capabilities, SignaturePad } from '@/capabilities';
import { stopTitle } from '@/progress';
import { fileKey, isOpen } from '@/queue';
import { usePalette } from '@/theme';
import { Button, ErrorNote, Input, Loading, Screen, T } from '@/ui';
import { draftKey, findOrder, useWork } from '@/work';
import { t } from '@/i18n/t';

const MAX_PHOTOS = 5;
const Draft = z.object({ recipient: z.string(), note: z.string(), photos: z.array(z.string()) });
type Draft = z.infer<typeof Draft>;
const EMPTY: Draft = { recipient: '', note: '', photos: [] };

export default function Deliver() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { routes } = useWork();
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    let cancelled = false;
    capabilities.store.get(draftKey(id)).then(
      (raw) => {
        const d = Draft.safeParse(raw);
        if (!cancelled) setDraft(d.success ? d.data : EMPTY);
      },
      () => {
        if (!cancelled) setDraft(EMPTY);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id]);
  const found = findOrder(routes, id);
  if (!found || !isOpen(found.order.status)) {
    return (
      <Screen back={t('Хүргэлт')}>
        <T tone="muted">{t('Энэ захиалга дууссан эсвэл маршрутаас хасагдсан байна.')}</T>
      </Screen>
    );
  }
  if (!draft) return <Loading />;
  return <Form id={id} number={found.order.number} name={stopTitle(found.stop)} initial={draft} />;
}

function Form({ id, number, name, initial }: { id: string; number: number; name: string; initial: Draft }) {
  const { act } = useWork();
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [signature, setSignature] = useState<(() => Promise<Blob>) | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<'photo' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = (d: Draft) => {
    setDraft(d);
    // Ноорог нь тав тухын зүйл: бичигдэхгүй бол илгээх үед алдаа нь гарна.
    void capabilities.store.set(draftKey(id), d).catch(() => undefined);
  };
  const add = async () => {
    setBusy('photo');
    setError(null);
    try {
      const image = await capabilities.takePhoto();
      if (!image) return;
      const file = capabilities.newId();
      await capabilities.store.set(fileKey(file), image);
      change({ ...draft, photos: [...draft.photos, file] });
    } catch {
      setError(t('Зургийг хадгалж чадсангүй. Дахин авна уу'));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    const recipient = draft.recipient.trim() || null;
    if (!recipient && draft.photos.length === 0 && !signature) {
      setError(t('Хүлээн авсан хүний нэр, зураг, гарын үсгийн аль нэгийг оруулна уу'));
      return;
    }
    setBusy('save');
    setError(null);
    try {
      let sign: string | null = null;
      if (signature) {
        sign = capabilities.newId();
        await capabilities.store.set(fileKey(sign), await signature());
      }
      await act({
        kind: 'deliver',
        order_id: id,
        label: t('Хүргэсэн № {0}: {1}', number, name),
        proof: { recipient, note: draft.note.trim() || null, photos: draft.photos, signature: sign },
      });
      await capabilities.store.remove([draftKey(id)]);
      if (router.canGoBack()) router.back();
      else router.replace('/home');
    } catch {
      setError(t('Утсанд хадгалж чадсангүй. Санах ойгоо шалгаад дахин оролдоно уу'));
      setBusy(null);
    }
  };
  return (
    <Screen
      back={t('№ {0} · Хүргэлт', number)}
      footer={
        <>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button label={t('Хүргэснээр тэмдэглэх')} busy={busy === 'save'} onPress={() => void save()} />
        </>
      }
    >
      <T tone="muted">{name}</T>
      <Input
        label={t('Хүлээн авсан хүн')}
        value={draft.recipient}
        maxLength={200}
        autoComplete="off"
        onChangeText={(recipient) => {
          change({ ...draft, recipient });
        }}
      />
      <View style={{ gap: 8 }} role="group" aria-label={t('Зураг')}>
        <T size="small" tone="muted">
          {t('Зураг · {0}/{1}', draft.photos.length, MAX_PHOTOS)}
        </T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {draft.photos.map((p, i) => (
            <Thumb
              key={p}
              id={p}
              n={i + 1}
              onRemove={() => {
                change({ ...draft, photos: draft.photos.filter((x) => x !== p) });
                void capabilities.store.remove([fileKey(p)]).catch(() => undefined);
              }}
            />
          ))}
          {draft.photos.length < MAX_PHOTOS ? <AddPhoto busy={busy === 'photo'} onPress={() => void add()} /> : null}
        </View>
      </View>
      <View>
        {/* Өндөр тогтмол: эхний зураасаар «Арилгах» гарахад талбар хуруун доор шилжихгүй. */}
        <View style={styles.signHead}>
          <T size="small" tone="muted">
            {t('Гарын үсэг')}
          </T>
          {signature ? (
            <Pressable
              role="button"
              style={styles.clear}
              onPress={() => {
                setSignature(null);
                setRound(round + 1);
              }}
            >
              <T size="small" tone="brand">
                {t('Арилгах')}
              </T>
            </Pressable>
          ) : null}
        </View>
        <Pad
          key={round}
          onChange={(get) => {
            setSignature(() => get);
          }}
        />
      </View>
      <Input
        label={t('Тайлбар (заавал биш)')}
        value={draft.note}
        maxLength={1000}
        multiline
        onChangeText={(note) => {
          change({ ...draft, note });
        }}
      />
    </Screen>
  );
}

function Pad({ onChange }: { onChange: (get: (() => Promise<Blob>) | null) => void }) {
  const c = usePalette();
  return (
    <View style={{ borderWidth: 1, borderColor: c.borderStrong, borderRadius: 11 }}>
      <SignaturePad onChange={onChange} />
    </View>
  );
}

function AddPhoto({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const c = usePalette();
  return (
    <Pressable
      role="button"
      aria-label={t('Зураг нэмэх')}
      disabled={busy}
      onPress={onPress}
      style={[styles.tile, styles.add, { borderColor: c.borderStrong, opacity: busy ? 0.5 : 1 }]}
    >
      <T size="title" tone="muted" aria-hidden>
        +
      </T>
    </Pressable>
  );
}

function Thumb({ id, n, onRemove }: { id: string; n: number; onRemove: () => void }) {
  const c = usePalette();
  const [uri, setUri] = useState<string | null>(null);
  const made = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void capabilities.store.get(fileKey(id)).then((image) => {
      if (cancelled || !(image instanceof Blob)) return;
      made.current = capabilities.imageUri(image);
      setUri(made.current);
    });
    return () => {
      cancelled = true;
      if (made.current) capabilities.releaseUri(made.current);
    };
  }, [id]);
  return (
    <View style={[styles.tile, { backgroundColor: c.sunken }]}>
      {uri ? <Image source={{ uri }} style={styles.image} alt={t('Зураг {0}', n)} /> : null}
      <Pressable role="button" aria-label={t('Зураг {0}-г хасах', n)} onPress={onRemove} style={styles.remove}>
        <View style={[styles.cross, { backgroundColor: c.ink }]}>
          <T size="small" style={{ color: c.surface, lineHeight: 18 }} aria-hidden>
            ✕
          </T>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  signHead: { height: 48, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tile: { width: 96, height: 96, borderRadius: 10 },
  add: { borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  image: { width: 96, height: 96, borderRadius: 10 },
  remove: { position: 'absolute', top: 0, right: 0, width: 48, height: 48, alignItems: 'flex-end', padding: 6 },
  cross: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  clear: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 8 },
});

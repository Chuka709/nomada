// Диспетчертэй бичилцэх. Мессеж утсанд шууд хадгалагдаж, сүлжээ ормогц илгээгдэнэ.
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, TextInput, View } from 'react-native';
import { chatPhotoUrl } from '@/api';
import { capabilities } from '@/capabilities';
import { useChat } from '@/chat';
import { chatDraftKey, toLines } from '@/chat-list';
import { clock } from '@/dates';
import { DriverTabs } from '@/DriverTabs';
import { fileKey, type MessageItem } from '@/queue';
import { FONT, usePalette } from '@/theme';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';
import { useWork } from '@/work';

const MAX = 2000;
const NEAR_PX = 80;

export default function ChatScreen() {
  const { order } = useLocalSearchParams<{ order?: string }>();
  const { profile, routes, items, error: workError, now, act, resend, discard } = useWork();
  const { thread, error, seen, loadOlder } = useChat();
  const router = useRouter();
  const c = usePalette();
  const tz = profile.timezone;
  const [text, setText] = useState('');
  const [detached, setDetached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const place = useRef({ atEnd: true, height: 0, y: 0, keep: false });

  const attached =
    order === undefined || detached
      ? null
      : (routes?.flatMap((r) => r.stops.flatMap((s) => s.orders)).find((o) => o.id === order) ?? null);

  const draft = chatDraftKey(profile.id);
  useEffect(() => {
    let cancelled = false;
    void capabilities.store
      .get(draft)
      .then((d) => {
        if (!cancelled && typeof d === 'string') setText((now) => (now === '' ? d : now));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [draft]);
  const write = (value: string) => {
    setText(value);
    void capabilities.store.set(draft, value).catch(() => undefined);
  };

  // Дэлгэц нээлттэй, хамгийн доор байхад л уншсанд тооцно. `thread` өөрчлөгдөх бүрд дахин.
  useFocusEffect(
    useCallback(() => {
      const check = () => {
        if (thread && place.current.atEnd) seen();
      };
      check();
      return capabilities.onWake(check);
    }, [thread, seen]),
  );

  const known = new Set(thread?.messages.map((m) => m.id));
  const waiting = items.filter((i): i is MessageItem => i.kind === 'message' && !known.has(i.id));
  const lines = toLines(thread?.messages ?? [], now, tz);
  const lastOwn = thread?.messages.findLast((m) => m.sender === 'driver');

  const post = async (body: string | null, photo: string | null) => {
    place.current.atEnd = true;
    await act({
      kind: 'message',
      body,
      photo,
      order: attached ? { id: attached.id, number: attached.number } : null,
      label: body ? `Мессеж: ${body.slice(0, 60)}` : 'Чатын зураг',
    });
    setDetached(true);
  };
  const failed = () => {
    setProblem('Утсанд хадгалж чадсангүй. Санах ойгоо шалгаад дахин оролдоно уу');
  };
  const send = () => {
    const body = text.trim();
    if (body === '' || busy) return;
    setProblem(null);
    setBusy(true);
    post(body, null)
      .then(() => {
        write('');
      }, failed)
      .finally(() => {
        setBusy(false);
      });
  };
  const photo = async () => {
    setProblem(null);
    let image: Blob | null;
    try {
      image = await capabilities.takePhoto('any');
    } catch {
      setProblem('Зургийг уншиж чадсангүй. Өөр зураг сонгоно уу');
      return;
    }
    if (!image) return;
    const file = capabilities.newId();
    try {
      await capabilities.store.set(fileKey(file), image);
      await post(null, file);
    } catch {
      failed();
    }
  };
  const more = () => {
    setOlder(true);
    setProblem(null);
    place.current.keep = true;
    loadOlder()
      .catch(() => {
        place.current.keep = false;
        setProblem('Өмнөх мессежийг ачаалж чадсангүй. Сүлжээгээ шалгана уу');
      })
      .finally(() => {
        setOlder(false);
      });
  };

  return (
    <Screen
      fixed
      tabs={<DriverTabs active="chat" />}
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          {attached ? (
            <View style={[styles.attached, { backgroundColor: c.brandTint }]}>
              <T size="small" tone="brand" style={{ flex: 1, fontWeight: '600' }}>
                Захиалга № {attached.number}
              </T>
              <Pressable
                role="button"
                aria-label="Захиалгыг салгах"
                style={styles.detach}
                onPress={() => {
                  setDetached(true);
                }}
              >
                <T tone="brand" aria-hidden>
                  ✕
                </T>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.composer}>
            <Pressable
              role="button"
              onPress={() => void photo()}
              style={({ pressed }) => [styles.photo, { borderColor: c.borderStrong, opacity: pressed ? 0.7 : 1 }]}
            >
              <T size="small" style={{ fontWeight: '600' }}>
                Зураг
              </T>
            </Pressable>
            <TextInput
              aria-label="Мессеж"
              placeholder="Мессеж бичих"
              placeholderTextColor={c.muted}
              value={text}
              maxLength={MAX}
              multiline
              rows={Math.min(4, Math.max(1, text.split('\n').length, Math.ceil(text.length / 20)))}
              onChangeText={write}
              style={[styles.input, { borderColor: c.borderStrong, color: c.ink, outlineColor: c.brand }]}
            />
            <Pressable
              role="button"
              aria-disabled={text.trim() === '' || busy}
              disabled={text.trim() === '' || busy}
              onPress={send}
              style={({ pressed }) => [
                styles.send,
                { backgroundColor: c.brandFill, opacity: text.trim() === '' ? 0.45 : pressed ? 0.8 : 1 },
              ]}
            >
              <T size="small" style={{ color: c.onBrand, fontWeight: '600' }}>
                Илгээх
              </T>
            </Pressable>
          </View>
        </>
      }
    >
      <View style={styles.head}>
        <Title>Диспетчер</Title>
        <T size="small" tone="muted">
          {error?.kind === 'offline' || workError?.kind === 'offline'
            ? 'Сүлжээгүй. Бичсэн мессеж сүлжээ ормогц очно.'
            : error
              ? error.message
              : profile.organization}
        </T>
      </View>
      <ScrollView
        ref={scroller}
        role="log"
        aria-label="Мессежүүд"
        style={{ flex: 1 }}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={100}
        onScroll={({ nativeEvent: e }) => {
          const p = place.current;
          p.y = e.contentOffset.y;
          const was = p.atEnd;
          p.atEnd = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < NEAR_PX;
          if (p.atEnd && !was) seen();
        }}
        onContentSizeChange={(_, height) => {
          const p = place.current;
          if (p.keep && height > p.height) {
            // Дээр нь нэмэгдэхэд харж байсан газар нь үлдэнэ.
            scroller.current?.scrollTo({ y: p.y + height - p.height, animated: false });
            p.keep = false;
          } else if (p.atEnd) scroller.current?.scrollToEnd({ animated: false });
          p.height = height;
        }}
        onLayout={() => {
          if (place.current.atEnd) scroller.current?.scrollToEnd({ animated: false });
        }}
      >
        {thread?.older ? <Button label="Өмнөх мессеж" kind="secondary" busy={older} onPress={more} /> : null}
        {lines.length + waiting.length === 0 ? (
          <T tone="muted" style={{ textAlign: 'center', marginVertical: 'auto' }}>
            {thread || !error
              ? thread
                ? 'Диспетчертээ эндээс бичээрэй. Сүлжээгүй үед бичсэн ч дараа нь очно.'
                : 'Ачаалж байна…'
              : 'Мессежийг ачаалж чадсангүй.'}
          </T>
        ) : null}
        {lines.map((l) => {
          const m = l.message;
          return (
            <View key={m.id} style={{ gap: 4, marginTop: l.first ? 10 : 0 }}>
              {l.day ? (
                <T size="small" tone="muted" style={{ textAlign: 'center', marginVertical: 6 }}>
                  {l.day}
                </T>
              ) : null}
              <Bubble
                own={m.sender === 'driver'}
                author={l.first ? m.author : null}
                body={m.body}
                order={m.order?.number ?? null}
                uri={m.photo ? chatPhotoUrl(m.id) : null}
                onPhoto={() => {
                  router.push(`/photo/${m.id}`);
                }}
                meta={
                  l.sameNext && m !== lastOwn
                    ? null
                    : m === lastOwn
                      ? `${l.time} · ${m.seq <= (thread?.read.staff ?? 0) ? 'Уншсан' : 'Илгээсэн'}`
                      : l.time
                }
              />
            </View>
          );
        })}
        {waiting.map((i) => (
          <View key={i.id} style={{ gap: 4, marginTop: 6 }}>
            <Pending
              item={i}
              meta={`${clock(i.occurred_at, tz)} · ${i.problem ? 'Илгээгдсэнгүй' : 'Хүлээгдэж байна'}`}
            />
            {i.problem ? (
              <View style={{ alignItems: 'flex-end' }}>
                <T size="small" tone="danger">
                  {i.problem}
                </T>
                <View style={{ flexDirection: 'row', gap: 16 }}>
                  <TextButton label="Устгах" onPress={() => void discard(i.id).catch(failed)} />
                  <TextButton label="Дахин илгээх" onPress={() => void resend().catch(failed)} />
                </View>
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}

const TextButton = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <Pressable role="button" onPress={onPress} style={{ minHeight: 48, justifyContent: 'center' }}>
    <T size="small" tone="brand" style={{ fontWeight: '600' }}>
      {label}
    </T>
  </Pressable>
);

/** Илгээгдээгүй зураг утсан дээрх хуулбараасаа харагдана. */
function Pending({ item, meta }: { item: MessageItem; meta: string }) {
  const [uri, setUri] = useState<string | null>(null);
  const { photo } = item;
  useEffect(() => {
    if (!photo) return;
    let made: string | null = null;
    let cancelled = false;
    void capabilities.store
      .get(fileKey(photo))
      .then((image) => {
        if (cancelled || !(image instanceof Blob)) return;
        made = capabilities.imageUri(image);
        setUri(made);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (made) capabilities.releaseUri(made);
    };
  }, [photo]);
  return (
    <Bubble
      own
      waiting
      author={null}
      body={item.body ?? (uri ? null : 'Зураг')}
      order={item.order?.number ?? null}
      uri={uri}
      meta={meta}
    />
  );
}

function Bubble({
  own,
  waiting = false,
  author,
  body,
  order,
  uri,
  meta,
  onPhoto,
}: {
  own: boolean;
  waiting?: boolean;
  author: string | null;
  body: string | null;
  order: number | null;
  uri: string | null;
  meta: string | null;
  onPhoto?: () => void;
}) {
  const c = usePalette();
  return (
    <View style={{ alignItems: own ? 'flex-end' : 'flex-start', gap: 2 }}>
      {author ? (
        <T size="small" tone="muted">
          {author}
        </T>
      ) : null}
      <View
        style={[
          styles.bubble,
          { backgroundColor: own ? c.brandTint : c.sunken, opacity: waiting ? 0.75 : 1 },
          uri ? { padding: 4 } : null,
        ]}
      >
        {uri ? (
          <Pressable role="button" aria-label="Зураг томруулах" disabled={!onPhoto} onPress={onPhoto}>
            <Image source={{ uri }} style={[styles.image, { backgroundColor: c.border }]} alt="Чатын зураг" />
          </Pressable>
        ) : null}
        {body ? <T selectable>{body}</T> : null}
        {order === null ? null : (
          <T size="small" tone="brand" style={{ fontWeight: '600', ...(uri ? { padding: 6 } : {}) }}>
            Захиалга № {order}
          </T>
        )}
      </View>
      {meta ? (
        <T size="small" tone="muted" style={{ fontSize: 13 }}>
          {meta}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12, gap: 2 },
  list: { flexGrow: 1, justifyContent: 'flex-end', gap: 6, paddingHorizontal: 20, paddingBottom: 12 },
  bubble: { maxWidth: '84%', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, gap: 2 },
  image: { width: 220, height: 165, borderRadius: 10 },
  attached: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, paddingLeft: 14 },
  detach: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  photo: { minHeight: 48, paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, justifyContent: 'center' },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderRadius: 10,
    fontFamily: FONT,
    fontSize: 16,
    lineHeight: 24,
  },
  send: { minHeight: 48, paddingHorizontal: 16, borderRadius: 10, justifyContent: 'center' },
});

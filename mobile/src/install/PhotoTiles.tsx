// Нэг төрлийн зургууд: илгээсэн нь серверээс, илгээгдээгүй нь утаснаас.
import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { capabilities } from '@/capabilities';
import { usePalette } from '@/theme';
import { T } from '@/ui';
import type { PendingPhoto } from './photos';
import { t as tr } from '@/i18n/t';

export interface Tile {
  id: string;
  uri?: string;
  pending?: PendingPhoto;
}

export function PhotoTiles({
  title,
  hint,
  tiles,
  busy,
  onAdd,
  onRemove,
}: {
  title: string;
  hint: string;
  tiles: readonly Tile[];
  busy: boolean;
  onAdd: (() => void) | null;
  onRemove: (t: Tile) => void;
}) {
  const c = usePalette();
  const problems = new Set(tiles.flatMap((t) => (t.pending?.problem ? [t.pending.problem] : [])));
  return (
    <View role="group" aria-label={title} style={{ gap: 8 }}>
      <View>
        <T style={{ fontWeight: '600' }}>{title}</T>
        <T size="small" tone="muted">
          {hint}
        </T>
      </View>
      <View style={styles.row}>
        {tiles.map((t, i) => (
          <Thumb
            key={t.id}
            tile={t}
            label={`${title} ${i + 1}`}
            onRemove={() => {
              onRemove(t);
            }}
          />
        ))}
        {onAdd ? (
          <Pressable
            role="button"
            aria-label={tr('{0}: зураг авах', title)}
            disabled={busy}
            onPress={onAdd}
            style={[styles.tile, styles.add, { borderColor: c.borderStrong, opacity: busy ? 0.5 : 1 }]}
          >
            <T size="title" tone="muted" aria-hidden>
              +
            </T>
          </Pressable>
        ) : null}
      </View>
      {[...problems].map((p) => (
        <T key={p} size="small" tone="danger" role="alert">
          {tr('Илгээгдсэнгүй: {0}', p)}
        </T>
      ))}
    </View>
  );
}

function Thumb({ tile, label, onRemove }: { tile: Tile; label: string; onRemove: () => void }) {
  const c = usePalette();
  const [local, setLocal] = useState<string | null>(null);
  const image = tile.pending?.image;
  useEffect(() => {
    if (!image) return;
    const uri = capabilities.imageUri(image);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- гадны нөөц (blob URL): нээж, хаахтай нь хамт
    setLocal(uri);
    return () => {
      capabilities.releaseUri(uri);
    };
  }, [image]);
  const uri = tile.uri ?? local;
  const failed = tile.pending?.problem != null;
  return (
    <View style={[styles.tile, { backgroundColor: c.sunken }]}>
      {uri ? <Image source={{ uri }} style={styles.image} alt={label} /> : null}
      {tile.pending ? (
        <View style={[styles.badge, { backgroundColor: failed ? c.dangerTint : c.warningTint }]}>
          <T size="small" tone={failed ? 'danger' : 'warning'} style={styles.badgeText}>
            {failed ? tr('Алдаа') : tr('Хүлээгдэж байна')}
          </T>
        </View>
      ) : null}
      <Pressable role="button" aria-label={tr('{0}-г хасах', label)} onPress={onRemove} style={styles.remove}>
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
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { width: 96, height: 96, borderRadius: 10, overflow: 'hidden' },
  add: { borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  image: { width: 96, height: 96 },
  badge: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', paddingVertical: 2 },
  badgeText: { fontSize: 11, lineHeight: 16, fontWeight: '600' },
  remove: { position: 'absolute', top: 0, right: 0, width: 48, height: 48, alignItems: 'flex-end', padding: 6 },
  cross: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});

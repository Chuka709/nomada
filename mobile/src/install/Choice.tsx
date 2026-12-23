import { Pressable, StyleSheet, View } from 'react-native';
import { usePalette } from '@/theme';
import { T } from '@/ui';

/** Мөр дамжин эвхэгддэг сонголтууд, нэгийг нь. */
export function Choice<K extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: K | null;
  options: readonly { key: K; label: string }[];
  onChange: (key: K) => void;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: 8 }}>
      <T size="small" tone="muted">
        {label}
      </T>
      <View role="radiogroup" aria-label={label} style={styles.row}>
        {options.map((o) => {
          const on = o.key === value;
          return (
            <Pressable
              key={o.key}
              role="radio"
              aria-checked={on}
              onPress={() => {
                onChange(o.key);
              }}
              style={[styles.item, { borderColor: on ? c.brand : c.border }, on && { backgroundColor: c.brandTint }]}
            >
              <T size="small" tone={on ? 'brand' : 'ink'} style={{ fontWeight: on ? '600' : '400' }}>
                {o.label}
              </T>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1, borderRadius: 10 },
});

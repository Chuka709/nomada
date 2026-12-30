import { RANGES } from './usage-text';

export function RangePicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <div className="nm-segmented" role="group" aria-label="Хугацаа">
      {RANGES.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={value === d}
          onClick={() => {
            onChange(d);
          }}
        >
          {d} хоног
        </button>
      ))}
    </div>
  );
}

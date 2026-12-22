'use client';
// Файлаас импортлох самбар (M01): KML, KMZ, GeoJSON → газрын зурагт урьдчилан харах → сонгосныг бүртгэх.
import type { Map as MlMap } from 'maplibre-gl';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SizeField } from './fields';
import { BatchRejected, type Geofence, KIND_LABEL, type Kind, MAX_RADIUS, MAX_WIDTH } from './geofence-api';
import type { GeofenceGroup } from './geofence-groups-api';
import { attachGeofenceLayer, type GeofenceLayer } from './geofence-layer';
import { boundsOf, DEFAULT_WIDTH, formatLength, geofenceBounds } from './geometry';
import { type Candidate, chunks, ImportError, readImportFile } from './import-file';

/** Радиус, өргөн нь эцэслэсэн мөр. */
export type Resolved = Candidate & { radius_m: number; width_m: number };
export interface ImportTarget<T> {
  /** Энэ хуудсанд бүртгэдэг хэлбэрүүд. */
  kinds: readonly Kind[];
  /** Файлд өнгө заагаагүй үед. */
  color: string;
  /** Бусад хэлбэр файлд байвал харуулах заавар. */
  other: string;
  /** `group` — бүгдийг нь оруулах бүлэг. */
  body: (c: Resolved, group: string | null) => unknown;
  send: (items: unknown[]) => Promise<T[]>;
}

interface Row {
  id: string;
  c: Candidate;
  /** Ижил нэр эсвэл кодтой бүртгэл байгаа. */
  duplicate: boolean;
}
interface Done {
  added: number;
  failed: { name: string; reason: string }[];
  /** Дундаа зогссон шалтгаан. */
  stopped: string | null;
}

const VISIBLE = 200;
const DEFAULT_POINT_RADIUS = 100;
const key = (s: string): string => s.trim().toLowerCase();

const Problems = ({ title, list }: { title: ReactNode; list: readonly { name: string; reason: string }[] }) => (
  <details className="geo-import__skipped">
    <summary>{title}</summary>
    <ul>
      {list.slice(0, VISIBLE).map((s, i) => (
        <li key={i}>
          {s.name} <span className="nm-muted">— {s.reason}</span>
        </li>
      ))}
    </ul>
  </details>
);

export default function ImportPanel<T>({
  target,
  existing,
  groups,
  map,
  onError,
  onAdded,
  onClose,
}: {
  target: ImportTarget<T>;
  existing: readonly { name: string; external_id?: string | null | undefined }[];
  groups: readonly GeofenceGroup[];
  map: MlMap | null;
  onError: (err: unknown) => string;
  onAdded: (items: T[]) => void;
  /** `reload` — дундаа тасарсан: сервер бичсэн эсэх нь тодорхойгүй тул жагсаалтыг дахин татна. */
  onClose: (reload: boolean) => void;
}) {
  const id = useId();
  const [file, setFile] = useState<{
    name: string;
    rows: Row[];
    skipped: { name: string; reason: string }[];
    other: number;
  } | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [radius, setRadius] = useState(DEFAULT_POINT_RADIUS);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [group, setGroup] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const layer = useRef<GeofenceLayer | null>(null);

  const read = async (f: File): Promise<void> => {
    setError(null);
    setReading(true);
    try {
      const parsed = await readImportFile(f);
      const names = new Set(existing.map((e) => key(e.name)));
      const codes = new Set(existing.flatMap((e) => e.external_id ?? []));
      const usable = parsed.items.filter((c) => target.kinds.includes(c.kind));
      const rows = usable.map((c, i): Row => ({
        id: `import-${String(i)}`,
        c,
        duplicate: names.has(key(c.name)) || (c.external_id !== null && codes.has(c.external_id)),
      }));
      const other = parsed.items.length - usable.length;
      if (rows.length === 0) {
        setError(
          other > 0
            ? `Файлд энд бүртгэх зүйл алга. ${target.other}`
            : parsed.skipped.length > 0
              ? `Файлын ${String(parsed.skipped.length)} объектыг уншиж чадсангүй: ${parsed.skipped[0]?.reason ?? ''}`
              : 'Файлд байршилтай объект алга',
        );
        return;
      }
      setFile({ name: f.name, rows, skipped: parsed.skipped, other });
      setOff(new Set(rows.filter((r) => r.duplicate).map((r) => r.id)));
    } catch (err) {
      setError(err instanceof ImportError ? err.message : 'Файлыг уншиж чадсангүй');
    } finally {
      setReading(false);
    }
  };

  const resolve = (c: Candidate): Resolved => ({ ...c, radius_m: c.radius_m ?? radius, width_m: c.width_m ?? width });
  const overlays = useMemo(
    () =>
      (file?.rows ?? []).map(({ id: rowId, c }): Geofence => ({
        id: rowId,
        name: c.name,
        kind: c.kind,
        geometry: c.geometry,
        color: c.color ?? target.color,
        radius_m: c.radius_m ?? radius,
        width_m: c.width_m ?? width,
      })),
    [file, radius, width, target.color],
  );
  useEffect(() => {
    if (!map) return;
    const l = attachGeofenceLayer(map, { prefix: 'import', dots: true });
    layer.current = l;
    return () => {
      layer.current = null;
      l.detach();
    };
  }, [map]);
  useEffect(() => {
    layer.current?.setData(done ? [] : overlays.filter((o) => !off.has(o.id)));
  }, [map, overlays, off, done]);
  // Файл нээхэд бүгдийг багтаана.
  const fitted = useRef<unknown>(null);
  useEffect(() => {
    if (!map || !file || fitted.current === file) return;
    fitted.current = file;
    const all = boundsOf(overlays.flatMap((o) => geofenceBounds(o) ?? []));
    if (all) map.fitBounds(all, { padding: 60, maxZoom: 15, duration: 600 });
  }, [map, file, overlays]);

  const selected = file?.rows.filter((r) => !off.has(r.id)) ?? [];
  const busy = progress !== null;

  const submit = async (): Promise<void> => {
    setProgress(0);
    const bodies = selected.map((r) => target.body(resolve(r.c), group || null));
    const result: Done = { added: 0, failed: [], stopped: null };
    let sent = 0;
    try {
      for (const chunk of chunks(bodies)) {
        let left = chunk;
        // Буруу мөрүүдийг хасаж үлдсэнийг дахин илгээнэ. Багц бүр цөөрөх тул давталт дуусна.
        while (left.length > 0) {
          const now = left;
          try {
            const items = await target.send(now.map((i) => bodies[i]));
            onAdded(items);
            result.added += items.length;
            left = [];
          } catch (err) {
            if (!(err instanceof BatchRejected)) throw err;
            const bad = new Map(err.rows.map((r) => [r.index, r.message]));
            left = now.filter((_, i) => !bad.has(i));
            if (left.length === now.length) throw err;
            bad.forEach((reason, i) => {
              const row = selected[now[i] ?? -1];
              if (row) result.failed.push({ name: row.c.name, reason: reason.replace(/^\w+: /, '') });
            });
          }
        }
        sent += chunk.length;
        setProgress(sent);
      }
    } catch (err) {
      result.stopped = onError(err);
    }
    setProgress(null);
    setDone(result);
  };

  const has = (k: Kind, field: 'radius_m' | 'width_m'): boolean =>
    selected.some((r) => r.c.kind === k && r.c[field] === null);
  const duplicates = file?.rows.filter((r) => r.duplicate).length ?? 0;

  return (
    <div className="geo__form">
      <header className="geo__head">
        <h1>Файлаас импортлох</h1>
      </header>
      <div className="geo__fields">
        {done ? (
          <div role="status" className="geo-import__done">
            <p className="nm-strong">{done.added > 0 ? `${String(done.added)} нэмэгдлээ` : 'Юу ч нэмэгдсэнгүй'}</p>
            {done.stopped && (
              <p className="nm-field__error" role="alert">
                {done.stopped}. Үлдсэн {selected.length - done.added - done.failed.length} мөр нэмэгдээгүй. Файлаа дахин
                сонговол нэмэгдсэн нь давхардсан гэж тэмдэглэгдэнэ.
              </p>
            )}
            {done.failed.length > 0 && (
              <Problems title={`${String(done.failed.length)} мөр буруу`} list={done.failed} />
            )}
          </div>
        ) : (
          <>
            <div className="nm-field">
              <span className="nm-field__label">KML, KMZ эсвэл GeoJSON файл</span>
              {/* Хөтчийн өөрийн «Choose File» бичгийг нууж, товчийг монголоор. Фокус, гар input дээрээ хэвээр. */}
              <input
                id={`${id}-file`}
                type="file"
                className="geo-import__file"
                accept=".kml,.kmz,.geojson,.json"
                disabled={busy || reading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  // Засаад ижил нэрээр хадгалсан файлыг дахин сонгож болно.
                  e.target.value = '';
                  if (!f) return;
                  setFile(null);
                  void read(f);
                }}
              />
              <label className="geo-import__pick" htmlFor={`${id}-file`}>
                <span className="nm-btn nm-btn--secondary">{file ? 'Өөр файл' : 'Файл сонгох'}</span>
                {file && <span className="geo-import__name">{file.name}</span>}
              </label>
              {!file && !error && (
                <span className="nm-field__hint">
                  {reading
                    ? 'Уншиж байна…'
                    : 'Google Earth, Wialon зэргээс гаргасан файл. Нэмэхээс өмнө зураг дээр харна.'}
                </span>
              )}
              {error && (
                <span className="nm-field__error" role="alert">
                  {error}
                </span>
              )}
            </div>
            {file && (
              <>
                {has('circle', 'radius_m') && (
                  <SizeField label="Цэгүүдийн радиус (м)" value={radius} max={MAX_RADIUS} onChange={setRadius} />
                )}
                {has('corridor', 'width_m') && (
                  <SizeField label="Замуудын өргөн (м)" value={width} max={MAX_WIDTH} onChange={setWidth} />
                )}
                {groups.length > 0 && (
                  <div className="nm-field">
                    <label className="nm-field__label" htmlFor={`${id}-group`}>
                      Бүлэгт оруулах
                    </label>
                    <select
                      id={`${id}-group`}
                      className="nm-select"
                      value={group}
                      disabled={busy}
                      onChange={(e) => {
                        setGroup(e.target.value);
                      }}
                    >
                      <option value="">Бүлэггүй</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className="geo-import__all">
                    <input
                      type="checkbox"
                      checked={selected.length === file.rows.length}
                      ref={(el) => {
                        if (el) el.indeterminate = selected.length > 0 && selected.length < file.rows.length;
                      }}
                      disabled={busy}
                      onChange={(e) => {
                        setOff(e.target.checked ? new Set() : new Set(file.rows.map((r) => r.id)));
                      }}
                    />
                    <span className="nm-strong nm-num">
                      {file.rows.length}-аас {selected.length} сонгосон
                    </span>
                  </label>
                  {duplicates > 0 && (
                    <p className="nm-field__hint">{duplicates} нь ижил нэр эсвэл кодтой бүртгэлтэй тул сонгоогүй.</p>
                  )}
                  <ul className="geo-import__rows">
                    {file.rows.slice(0, VISIBLE).map(({ id: rowId, c, duplicate }) => (
                      <li key={rowId}>
                        <label>
                          <input
                            type="checkbox"
                            checked={!off.has(rowId)}
                            disabled={busy}
                            onChange={(e) => {
                              const next = new Set(off);
                              if (e.target.checked) next.delete(rowId);
                              else next.add(rowId);
                              setOff(next);
                            }}
                          />
                          <span
                            className="geo__dot"
                            style={{ background: c.color ?? target.color }}
                            aria-hidden="true"
                          />
                          <span className="geo__name">{c.name}</span>
                          <span className="geo__meta nm-num">
                            {target.kinds.length > 1
                              ? KIND_LABEL[c.kind]
                              : `радиус ${formatLength(c.radius_m ?? radius)}`}
                            {duplicate && ' · бүртгэлтэй'}
                            {c.simplifiedFrom !== null && ` · ${String(c.simplifiedFrom)} цэгээс хялбарчилсан`}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {file.rows.length > VISIBLE && (
                    <p className="nm-field__hint">
                      Эхний {VISIBLE} мөрийг харуулав. Үлдсэн {file.rows.length - VISIBLE} нь мөн орно, бүртгэлтэй нь
                      орохгүй.
                    </p>
                  )}
                </div>
                {file.other > 0 && (
                  <p className="nm-field__hint">
                    {file.other} объект энд тохирохгүй. {target.other}
                  </p>
                )}
                {file.skipped.length > 0 && (
                  <Problems title={`${String(file.skipped.length)} объектыг уншиж чадсангүй`} list={file.skipped} />
                )}
              </>
            )}
          </>
        )}
      </div>
      <footer className="geo__foot">
        {done ? (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            onClick={() => {
              onClose(done.stopped !== null);
            }}
          >
            Хаах
          </button>
        ) : (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={busy}
              onClick={() => {
                onClose(false);
              }}
            >
              Болих
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-num"
              disabled={busy || selected.length === 0}
              onClick={() => {
                void submit();
              }}
            >
              {busy
                ? `${String(progress)}/${String(selected.length)}…`
                : `Нэмэх${selected.length > 0 ? ` (${String(selected.length)})` : ''}`}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}

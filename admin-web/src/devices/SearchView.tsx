'use client';
// Утсаар «GPS ажиллахгүй байна» гэхэд IMEI эсвэл SIM-ийн дугаараар аль харилцагчийн аль машин болохыг олно.
import Link from 'next/link';
import { useState } from 'react';
import { errorText } from '@/lib/api';
import { dayText } from '@/tenants/tenant-text';
import { DeviceNav } from './DeviceNav';
import { cleanQuery, type FoundDevice, MIN_LENGTH, searchDevices, type SearchResult, unitNote } from './search';

export function SearchView() {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<(SearchResult & { query: string }) | null>(null);

  const search = async (): Promise<void> => {
    const query = q.trim();
    if (cleanQuery(query).length < MIN_LENGTH) {
      setFound(null);
      setError(`Дугаарын сүүлийн ${String(MIN_LENGTH)}-өөс дээш оронг бичнэ үү`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setFound({ ...(await searchDevices(query)), query });
    } catch (err) {
      setFound(null);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ad-page">
      <DeviceNav current="/devices/search" />
      <header className="ad-head">
        <div>
          <h1>Төхөөрөмж хайх</h1>
          <p className="nm-muted">Бүх харилцагчаас, салгасан төхөөрөмжийг оруулаад хайна. Хайлт бүр бүртгэгдэнэ.</p>
        </div>
      </header>
      <form
        className="ad-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void search();
        }}
      >
        <input
          type="search"
          className="nm-input nm-num"
          placeholder="IMEI, SIM-ийн утас эсвэл ICCID"
          aria-label="IMEI, SIM-ийн утас эсвэл ICCID"
          aria-describedby="device-search-hint"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        <button type="submit" className="nm-btn nm-btn--primary" aria-disabled={busy}>
          {busy ? 'Хайж байна…' : 'Хайх'}
        </button>
      </form>
      <p id="device-search-hint" className="nm-muted">
        Бүтэн дугаар эсвэл сүүлийн {MIN_LENGTH}-өөс дээш орон.
      </p>
      {error && (
        <p className="ad-warn" role="alert">
          {error}
        </p>
      )}
      <p className="nm-sr" role="status">
        {found ? `${String(found.items.length)} төхөөрөмж олдлоо` : ''}
      </p>
      {found && <Result found={found} />}
    </div>
  );
}

function Result({ found }: { found: SearchResult & { query: string } }) {
  if (found.items.length === 0)
    return (
      <div className="nm-empty">
        <p>«{found.query}» дугаартай төхөөрөмж бүртгэлгүй</p>
        <p className="nm-muted">
          Серверт холбогдож байгаа бол <Link href="/devices">Танигдаагүй төхөөрөмж</Link> хэсэгт харагдана.
        </p>
      </div>
    );
  return (
    <>
      <div className="ad-table ad-table--tall">
        <table className="nm-table">
          <thead>
            <tr>
              <th>Төхөөрөмж</th>
              <th>SIM</th>
              <th>Машин</th>
              <th>Харилцагч</th>
              <th>Байдал</th>
            </tr>
          </thead>
          <tbody>
            {found.items.map((d) => (
              <Row key={d.id} d={d} />
            ))}
          </tbody>
        </table>
      </div>
      {found.truncated && (
        <p className="nm-muted">Эхний {found.items.length} нь харагдаж байна. Илүү олон орон бичиж нарийсгана уу.</p>
      )}
    </>
  );
}

function Row({ d }: { d: FoundDevice }) {
  const note = unitNote(d);
  return (
    <tr>
      <td>
        <span className="nm-mono">{d.device_identifier}</span>
        <span className="nm-muted">{d.model ?? d.protocol}</span>
      </td>
      <td>
        {(d.sim_phone ?? d.sim_iccid) ? (
          <>
            {d.sim_phone && <span className="nm-num">{d.sim_phone}</span>}
            {d.sim_operator && <span className="nm-muted">{d.sim_operator}</span>}
            {d.sim_iccid && <span className="nm-mono nm-muted">{d.sim_iccid}</span>}
          </>
        ) : (
          <span className="nm-muted">Бүртгээгүй</span>
        )}
      </td>
      <td>
        <span>{d.unit_name}</span>
        {d.plate_number && d.plate_number !== d.unit_name && <span className="nm-muted">{d.plate_number}</span>}
      </td>
      <td>
        <Link className="ad-link" href={`/tenants/${d.tenant_id}`}>
          {d.tenant_name}
        </Link>
      </td>
      <td>
        {d.removed_at === null ? (
          <>
            <span>Ашиглаж байгаа</span>
            <span className="nm-muted nm-num">суурилуулсан {dayText(d.installed_at)}</span>
          </>
        ) : (
          <>
            <span className="nm-muted">Салгасан</span>
            <span className="nm-muted nm-num">
              {dayText(d.installed_at)} – {dayText(d.removed_at)}
            </span>
          </>
        )}
        {note && <span className="ad-warn">{note}</span>}
      </td>
    </tr>
  );
}

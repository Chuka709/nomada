'use client';

// Тохиргоо → Анхааруулгын дүрэм (M02, ADR-0019): жагсаалт, асаах/унтраах, архивлах; маягт нь RuleEditor.
import { useCallback, useEffect, useId, useState } from 'react';
import { canEditGeofences, GeofencesError } from '@/geofences/geofence-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { RecomputeDialog } from './RecomputeDialog';
import { RuleEditor } from './RuleEditor';
import { costText } from './rule-load';
import { missingSensors, ruleText, SEVERITY_LABEL, toInput, toLogic } from './rule-form';
import {
  type AlertRule,
  archiveRule,
  listRules,
  listRuleSensors,
  type RuleLoad,
  type RuleSensor,
  updateRule,
} from './rules-api';
import { RuleLoadMeter } from './RuleLoadMeter';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'blocked'; block: TenantBlock }
  | { state: 'ready'; rules: AlertRule[]; total: RuleLoad | null };

function scopeText({ scope }: AlertRule): string {
  if (scope.all) return 'Бүх машин';
  return (
    [
      scope.group_ids.length > 0 ? `${String(scope.group_ids.length)} бүлэг` : '',
      scope.unit_ids.length > 0 ? `${String(scope.unit_ids.length)} машин` : '',
    ]
      .filter(Boolean)
      .join(', ') || 'Машин алга'
  );
}

export default function RulesSettings({ template = null }: { template?: string | null }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  /** null: ачаалагдаагүй эсвэл хэрэггүй; дутууг анхааруулахгүй. */
  const [sensors, setSensors] = useState<RuleSensor[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState<AlertRule | 'new' | null>(null);
  /** Өөр хуудаснаас загвартай ирсэн: эхний нээлтэд л хэрэглэнэ. */
  const [start, setStart] = useState(template);
  const [archiving, setArchiving] = useState<AlertRule | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; recompute?: AlertRule } | null>(null);
  const [recomputing, setRecomputing] = useState<AlertRule | null>(null);

  const handle = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setLoad({ state: 'blocked', block: err.block });
      return '';
    }
    if (err instanceof GeofencesError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return 'Алдаа гарлаа. Дахин оролдоно уу';
  }, []);
  const refresh = useCallback(
    () =>
      listRules().then(
        ({ data: rules, load: total }) => {
          setLoad({ state: 'ready', rules, total });
          if (!rules.some((r) => r.conditions.some((c) => c.type === 'sensor'))) return;
          // Нэгж, дутуу мэдрэгчийг харуулах нэмэлт: ирэхгүй бол жагсаалт хэвээр ажиллана.
          listRuleSensors().then(setSensors, () => {
            setSensors(null);
          });
        },
        (err: unknown) => {
          const message = handle(err);
          setLoad((l) => (l.state === 'blocked' ? l : { state: 'error', message }));
        },
      ),
    [handle],
  );
  useEffect(() => {
    void refresh();
    void canEditGeofences().then((ok) => {
      setCanEdit(ok);
      if (ok && template !== null) {
        setEditing('new');
        // Хуудсыг дахин ачаалахад маягт өөрөө дахин нээгдэхгүй.
        window.history.replaceState(null, '', window.location.pathname);
      }
    });
  }, [refresh, template]);

  const saved = (text: string, recompute?: AlertRule) => {
    setEditing(null);
    setStart(null);
    setArchiving(null);
    setNotice(recompute ? { text, recompute } : { text });
    void refresh();
  };
  const toggle = async (r: AlertRule) => {
    setBusy(r.id);
    try {
      await updateRule(r, { enabled: !r.enabled });
      setNotice({ text: `«${r.name}» дүрмийг ${r.enabled ? 'унтраалаа' : 'асаалаа'}` });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    await refresh();
    setBusy(null);
  };

  if (editing !== null && load.state !== 'blocked') {
    return (
      <RuleEditor
        rule={editing === 'new' ? null : editing}
        template={editing === 'new' ? start : null}
        onClose={() => {
          setEditing(null);
          setStart(null);
          // «Өөр хүн өөрчилсөн» (409) гарсан бол дараагийн засвар шинэ хувилбараас эхэлнэ.
          void refresh();
        }}
        onSaved={(r) => {
          // Нэр, түвшин солиход өнгөрсөн анхааруулга өөрчлөгдөхгүй: нөхцөл нь өөрчлөгдсөн үед л санал болгоно.
          const logic = (x: AlertRule): string => JSON.stringify(toLogic(toInput(x)));
          const offer = r.enabled && (editing === 'new' || logic(editing) !== logic(r));
          saved(
            editing === 'new' ? `«${r.name}» дүрэм нэмэгдлээ` : `«${r.name}» дүрмийг хадгаллаа`,
            offer ? r : undefined,
          );
        }}
        onError={handle}
      />
    );
  }

  const rules = load.state === 'ready' ? load.rules : [];
  return (
    <section className="settings-main" aria-labelledby="ar-title">
      <header className="settings-main__head">
        <div>
          <h1 id="ar-title">Анхааруулгын дүрэм</h1>
          <p className="nm-muted">
            Ямар үед, аль машинд анхааруулга гарахыг тохируулна. Дүрэм хадгалахын өмнө сүүлийн 7 хоногийн түүхээр туршиж
            болно.
          </p>
        </div>
        {canEdit && load.state === 'ready' && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              setNotice(null);
              setEditing('new');
            }}
          >
            Дүрэм нэмэх
          </button>
        )}
      </header>

      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
        {notice?.recompute && (
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--sm"
            onClick={() => {
              setRecomputing(notice.recompute ?? null);
              setNotice(null);
            }}
          >
            Өнгөрсөн хугацаанд дахин тооцох
          </button>
        )}
      </p>

      {load.state === 'blocked' && <TenantBlockedNotice block={load.block} />}
      {load.state === 'loading' && <p className="nm-muted">Ачаалж байна…</p>}
      {load.state === 'error' && (
        <div className="nm-empty" role="alert">
          <p>{load.message}</p>
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
            Дахин оролдох
          </button>
        </div>
      )}
      {load.state === 'ready' && rules.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">Дүрэм алга</p>
          <p className="nm-muted">
            {canEdit
              ? '«Дүрэм нэмэх» дарж бэлэн загвараас эхэлнэ үү: хурд хэтрэх, геозонд орох, удаан зогсох…'
              : 'Байгууллагын эзэн эсвэл паркийн менежер дүрэм үүсгэж болно.'}
          </p>
        </div>
      )}
      {load.state === 'ready' && load.total && rules.length > 0 && <RuleLoadMeter load={load.total} />}
      {rules.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>Дүрэм</th>
                <th>Хамрах машин</th>
                <th>Түвшин</th>
                <th>Төлөв</th>
                {canEdit && (
                  <th>
                    <span className="nm-sr">Үйлдэл</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className={r.enabled ? undefined : 'is-off'}>
                  <td>
                    <span className="nm-strong">{r.name}</span>
                    <span className="nm-muted ar-table__text">{ruleText(r, sensors ?? [])}</span>
                    {sensors !== null && r.enabled && missingSensors(r, sensors).length > 0 && (
                      <span className="ar-table__warn">
                        «{missingSensors(r, sensors).join('», «')}» мэдрэгчтэй машин алга. Нэр нь солигдсон эсэхийг
                        шалгана уу
                      </span>
                    )}
                  </td>
                  <td>
                    {scopeText(r)}
                    {r.cost !== null && <span className="nm-muted ar-table__text">Ачаалал {costText(r.cost)}</span>}
                  </td>
                  <td>
                    <span className={`ar-sev is-${r.severity}`}>{SEVERITY_LABEL[r.severity]}</span>
                  </td>
                  <td>
                    {r.can_edit ? (
                      <button
                        type="button"
                        role="switch"
                        className="ar-switch"
                        aria-checked={r.enabled}
                        aria-label={`«${r.name}» дүрэм`}
                        disabled={busy !== null}
                        onClick={() => void toggle(r)}
                      >
                        <span aria-hidden="true" />
                        {r.enabled ? 'Асаалттай' : 'Унтраалттай'}
                      </button>
                    ) : r.enabled ? (
                      'Асаалттай'
                    ) : (
                      'Унтраалттай'
                    )}
                  </td>
                  {canEdit && (
                    <td className="is-num uf-table__actions">
                      {r.can_edit ? (
                        <>
                          <button
                            type="button"
                            className="nm-btn nm-btn--ghost nm-btn--sm"
                            onClick={() => {
                              setNotice(null);
                              setEditing(r);
                            }}
                          >
                            Засах
                          </button>
                          {r.enabled && (
                            <button
                              type="button"
                              className="nm-btn nm-btn--ghost nm-btn--sm"
                              title="Өнгөрсөн хугацаанд дахин тооцох"
                              onClick={() => {
                                setNotice(null);
                                setRecomputing(r);
                              }}
                            >
                              Дахин тооцох
                            </button>
                          )}
                          <button
                            type="button"
                            className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                            onClick={() => {
                              setNotice(null);
                              setArchiving(r);
                            }}
                          >
                            Архивлах
                          </button>
                        </>
                      ) : (
                        <span className="nm-muted">Зөвхөн харах</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {recomputing && (
        <RecomputeDialog
          rule={recomputing}
          onClose={() => {
            setRecomputing(null);
          }}
          onError={handle}
        />
      )}
      {archiving && (
        <ArchiveDialog
          rule={archiving}
          onClose={() => {
            setArchiving(null);
          }}
          onDone={() => {
            saved(`«${archiving.name}» дүрмийг архивлалаа`);
          }}
          onError={handle}
        />
      )}
    </section>
  );
}

function ArchiveDialog({
  rule,
  onClose,
  onDone,
  onError,
}: {
  rule: AlertRule;
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          «{rule.name}» дүрмийг архивлах уу?
        </h2>
        <p className="nm-muted">
          Жагсаалтаас хасагдаж, дахин анхааруулга гаргахгүй. Буцаах боломжгүй. Түр зогсоох бол дүрмээ унтраана уу.
        </p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          Болих
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            archiveRule(rule.id).then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Архивлаж байна…' : 'Архивлах'}
        </button>
      </div>
    </dialog>
  );
}

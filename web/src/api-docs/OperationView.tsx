import { Code } from './Code';
import { CodeTabs, type CodeWords, Copy } from './CodeTabs';
import { EXAMPLES } from './examples';
import { Paragraphs, Rich } from './Rich';
import { samplesOf } from './samples';
import type { Field, Operation } from './spec';
import type { Say } from './text';

export const codeWords = (say: Say): CodeWords => ({
  copy: say('Хуулах'),
  copied: say('Хуулсан'),
  failed: say('Хуулж чадсангүй'),
});

export function OperationView({ op, base, say }: { op: Operation; base: string; say: Say }) {
  const example = EXAMPLES[op.id];
  if (!example) throw new Error(`${op.id}: жишээ алга`);
  const response = example.response === undefined ? null : JSON.stringify(example.response, null, 2);
  const words = codeWords(say);
  return (
    <article className="dv-op">
      <div className="dv-op__text">
        <h1>{say(op.title)}</h1>
        <p className="dv-path">
          <b className="dv-verb">{op.method}</b> <code>/v1{op.path}</code>
        </p>
        <p className="nm-muted">
          <Rich text={say('Түлхүүрт шаардах эрх: `{0}`', op.scope)} />
        </p>
        {op.text !== null && <Paragraphs text={say(op.text)} />}
        {op.params.length > 0 && (
          <section>
            <h2>{say('Параметр')}</h2>
            <Fields fields={op.params} say={say} input />
          </section>
        )}
        {op.body.length > 0 && (
          <section>
            <h2>{say('Илгээх бие (JSON)')}</h2>
            <Fields fields={op.body} say={say} input />
          </section>
        )}
        {op.result.length > 0 && (
          <section>
            <h2>{say('Хариу')}</h2>
            <Fields fields={op.result} say={say} />
          </section>
        )}
        {op.media.length > 0 && (
          <section>
            <h2>{op.result.length > 0 ? say('Өөр хэлбэрээр авах') : say('Хариу')}</h2>
            {op.result.length > 0 && (
              <p>
                <Rich text={say('`Accept` толгойд өгнө.')} />
              </p>
            )}
            <ul className="dv-list">
              {op.media.map((m) => (
                <li key={m.type}>
                  <code>{m.type}</code>
                  {m.text !== null && (
                    <>
                      {' — '}
                      <Rich text={say(m.text)} />
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h2>{say('Хариуны код')}</h2>
          <dl className="dv-codes">
            {op.responses.map((r) => (
              <div key={r.status}>
                <dt>{r.status}</dt>
                <dd>
                  <Rich text={say(r.text)} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <div className="dv-op__code">
        <CodeTabs
          title={say('Хүсэлт')}
          samples={samplesOf(base, { method: op.method, path: op.path, ...example })}
          words={words}
        />
        {response !== null && (
          <figure className="dv-panel">
            <figcaption>
              <span className="dv-panel__title">{say('Хариу')}</span>
              <Copy code={response} words={words} />
            </figcaption>
            <Code code={response} />
          </figure>
        )}
      </div>
    </article>
  );
}

function Fields({ fields, say, input = false }: { fields: readonly Field[]; say: Say; input?: boolean }) {
  return (
    <ul className="dv-fields">
      {fields.map((f) => (
        <li key={f.name}>
          <p className="dv-field">
            <code>{f.name}</code>
            <span>
              {f.type}
              {f.nullable && ' | null'}
            </span>
            {input && f.required && <b>{say('заавал')}</b>}
            {!input && !f.required && <span>{say('байхгүй байж болно')}</span>}
            {f.range !== null && <span>{f.chars ? say('{0} тэмдэгт', f.range) : f.range}</span>}
            {f.initial !== null && <span>{say('анхдагч {0}', f.initial)}</span>}
          </p>
          {f.text !== null && (
            <p>
              <Rich text={say(f.text)} />
            </p>
          )}
          {f.values.length > 0 && (
            <p className="dv-values">
              {f.values.map((v) => (
                <code key={v}>{v}</code>
              ))}
            </p>
          )}
          {f.children.length > 0 && (
            <details>
              <summary>{say('{0} талбар', f.children.length)}</summary>
              <Fields fields={f.children} say={say} input={input} />
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

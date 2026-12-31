// «Эхлэх заавар»: түлхүүр авахаас өдөр тутмын синк хүртэл. Тоо, хугацаа нь api/src/auth, api/src/notify-ийнх.
import type { ReactNode } from 'react';
import { Code } from './Code';
import { CodeTabs } from './CodeTabs';
import { EXAMPLES } from './examples';
import { codeWords } from './OperationView';
import { Rich } from './Rich';
import { samplesOf } from './samples';
import { OPERATIONS } from './spec';
import type { Say } from './text';
import { pagingSamples, syncSamples } from './recipes';

const SCOPES: Record<string, string> = {
  'units:read': 'Машин, бүлэг',
  'states:read': 'Машины сүүлийн байршил, төлөв',
  'tracks:read': 'Явсан зам',
  'trips:read': 'Аялал, зогсоол',
  'events:read': 'Анхааруулга',
  'drivers:read': 'Жолооч (хувь хүний мэдээлэл), төлөвт `driver_id`',
  'geofences:read': 'Геозон, геозоны бүлэг унших',
  'geofences:write': 'Геозон үүсгэх, засах, устгах',
  'orders:read': 'Захиалга унших',
  'orders:write': 'Захиалга үүсгэх, засах, цуцлах',
};
export const ABOUT = 'GPS байршил, аялал, анхааруулга, захиалгыг өөрийн системтэй холбох заавар';
export const PROBLEM = {
  type: 'about:blank',
  title: 'Forbidden',
  status: 403,
  detail: 'Түлхүүрт trips:read эрх алга',
  code: 'api_key_scope',
  trace_id: '0b0f2c5e-6a53-4c0e-9a56-1d9b7f3c2a10',
};

export function Guide({ base, say }: { base: string; say: Say }) {
  const words = codeWords(say);
  const first = EXAMPLES['listUnits'];
  const scopes = [...new Set(OPERATIONS.map((o) => o.scope))];
  return (
    <article className="dv-guide">
      <h1>{say('Nomada API')}</h1>
      <p className="dv-lead">
        {say(
          'Машины байршил, явсан зам, аялал, анхааруулгыг өөрийн системд аваарай. Захиалгаа Nomada руу илгээгээрэй.',
        )}
      </p>

      <h2 id="start">{say('Эхний хүсэлт')}</h2>
      <ol className="dv-steps">
        <li>
          <Rich
            text={say(
              'Байгууллагын эзэн [Тохиргоо → API түлхүүр](/settings/api-keys) хуудсанд түлхүүр үүсгэнэ. Танай системд хэрэгтэй эрхийг л сонгоорой.',
            )}
          />
        </li>
        <li>
          <Rich
            text={say(
              'Түлхүүр нэг л удаа харагдана. Серверийнхээ орчны хувьсагчид `NOMADA_KEY` нэрээр хадгал. Вэб хуудас, гар утасны аппын кодод бүү бич: хэн ч уншиж чадна.',
            )}
          />
        </li>
        <li>
          <Rich text={say('Хүсэлт бүрт түлхүүрээ `X-API-Key` толгойд өгнө.')} />
        </li>
      </ol>
      <CodeTabs
        title={say('Машины жагсаалт')}
        samples={samplesOf(base, { method: 'GET', path: '/units', query: { limit: 2 } })}
        words={words}
      />
      {first?.response !== undefined && (
        <details className="dv-more">
          <summary>{say('Ирэх хариу')}</summary>
          <Code code={JSON.stringify(first.response, null, 2)} />
        </details>
      )}

      <h2 id="keys">{say('Түлхүүрийн эрх')}</h2>
      <Table head={[say('Эрх'), say('Юунд хүрэх')]}>
        {scopes.map((s) => (
          <tr key={s}>
            <td>
              <code>{s}</code>
            </td>
            <td>{say(SCOPES[s] ?? s)}</td>
          </tr>
        ))}
      </Table>
      <ul className="dv-list">
        <li>
          {say('Түлхүүрийг машины бүлгээр хязгаарлаж болно. Бусад машин жагсаалтад гарахгүй, шууд асуухад 404 ирнэ.')}
        </li>
        <li>{say('Геозон байгууллагад нийтлэг тул бүлгээр хязгаарлагдахгүй.')}</li>
        <li>{say('IP хаягийн жагсаалт өгвөл өөр хаягаас ажиллахгүй.')}</li>
        <li>{say('Түлхүүрийг солиход хуучин нь 7 хоног зэрэг ажиллана: системээ зогсоолгүй шилжинэ.')}</li>
        <li>{say('90 хоног ашиглаагүй түлхүүр ажиллахаа болино.')}</li>
      </ul>

      <h2 id="format">{say('Өгөгдлийн хэлбэр')}</h2>
      <ul className="dv-list">
        <li>
          <Rich text={say('Цаг бүгд UTC, ISO 8601: `2026-12-01T00:00:00Z`.')} />
        </li>
        <li>
          <Rich text={say('Нэгж нь талбарын нэрэнд бий: `speed_kmh`, `distance_km`, `duration_s`.')} />
        </li>
        <li>
          <Rich
            text={say(
              'Машин, геозон, захиалга `external_id`-тай: танай системийн кодыг хадгалж, түүгээр нь хайна. Манай `id`-г хадгалах шаардлагагүй.',
            )}
          />
        </li>
        <li>{say('Шинэ талбар, шинэ төрлийн утга нэмэгдэж болно. Танихгүйгээ алдаа гэж үзэлгүй алгасаарай.')}</li>
      </ul>

      <h2 id="paging">{say('Хуудаслалт')}</h2>
      <p>
        <Rich
          text={say(
            'Жагсаалтын хариунд `next_cursor` ирнэ. Түүнийг `after`-аар буцааж өгч дараагийн хуудсыг авна. `null` ирвэл дууссан. Хуудас `limit`-ээс цөөн, бүр хоосон ч байж болох тул мөрийн тоогоор бүү шалга.',
          )}
        />
      </p>
      <CodeTabs title={say('Бүх машины төлөв')} samples={pagingSamples(base)} words={words} />

      <h2 id="sync">{say('Аяллыг өдөр бүр татах')}</h2>
      <p>
        <Rich
          text={say(
            'Холболтгүй газар явсан машин өгөгдлөө хожуу илгээдэг. Тиймээс өдөр бүр сүүлийн 48 цагийг дахин аваад `id`-аар нь шинэчил: хожуу ирсэн аялал алдагдахгүй, давхардахгүй.',
          )}
        />
      </p>
      <ul className="dv-list">
        <li>
          <Rich
            text={say(
              '`open_start: true` эсвэл `end_at: null` бол аялал цонхны захад тасарсан байна. Бүтэн нь дараагийн таталтад ирнэ, одоо бүү хадгал.',
            )}
          />
        </li>
        <li>
          <Rich
            text={say(
              'Хожуу ирсэн өгөгдөл аяллыг хувааж, нийлүүлж болно. Өмнө авсан, энэ удаа ирээгүй `id`-г тухайн 48 цагаас хас.',
            )}
          />
        </li>
      </ul>
      <CodeTabs title={say('Өдөр тутмын таталт')} samples={syncSamples(base)} words={words} />

      <h2 id="errors">{say('Алдаа')}</h2>
      <p>
        <Rich
          text={say(
            'Алдаа бүр ижил хэлбэртэй (RFC 9457). Программдаа `code`-оор ялгаарай: `detail` нь хүнд зориулсан, `Accept-Language`-ийн хэлээр (`mn`, `en`, `ru`) ирж, өөрчлөгдөж болно. Дэмжлэгт хандахдаа `trace_id`-г өгөөрэй.',
          )}
        />
      </p>
      <Code code={JSON.stringify({ ...PROBLEM, detail: say(PROBLEM.detail) }, null, 2)} />
      <Table head={[say('Код'), say('Юу болсон, яах вэ')]}>
        {(
          [
            ['400, 422', 'Параметр эсвэл бие буруу. `errors`-д талбар бүрийн шалтгаан бий. Засалгүй дахин бүү илгээ.'],
            ['401', 'Түлхүүр буруу, цуцлагдсан, хугацаа нь дууссан, эсвэл 90 хоног ашиглагдаагүй.'],
            [
              '403',
              '`api_key_scope`: түлхүүрт эрх дутуу. `api_key_ip`: IP хаяг жагсаалтад байхгүй. `api_key_not_supported`: энэ үйлдэл түлхүүрт хаалттай.',
            ],
            ['404', 'Байхгүй, эсвэл түлхүүрт харагдахгүй. Аль нь болохыг ялгаж хэлдэггүй.'],
            ['409', 'Одоогийн төлөвт энэ үйлдлийг хийх боломжгүй, эсвэл `external_id` давхардсан.'],
            ['429', 'Хурдны хязгаар. `Retry-After` секунд хүлээгээд дахин илгээ.'],
            ['5xx', 'Манай талын түр алдаа. Хүлээх хугацаагаа уртасгаж дахин оролдоорой: 1, 2, 4, 8 секунд.'],
          ] as const
        ).map(([code, text]) => (
          <tr key={code}>
            <td className="dv-nowrap">{code}</td>
            <td>
              <Rich text={say(text)} />
            </td>
          </tr>
        ))}
      </Table>

      <h2 id="limits">{say('Хурдны хязгаар')}</h2>
      <Table head={[say('10 секундэд'), say('Нэг түлхүүр'), say('Байгууллагын бүх түлхүүр')]}>
        <tr>
          <td>{say('Бүх хүсэлт')}</td>
          <td className="is-num">100</td>
          <td className="is-num">200</td>
        </tr>
        <tr>
          <td>{say('Үүнээс зам, аялал, хаягтай төлөв')}</td>
          <td className="is-num">20</td>
          <td className="is-num">40</td>
        </tr>
      </Table>
      <p>
        <Rich
          text={say(
            'Хариу бүрт `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` толгой ирнэ. Замын түүхэд өдрийн хязгаар ч бий: хэтэрвэл 429, `history_quota`.',
          )}
        />
      </p>
      <p>
        <Rich
          text={say(
            'Байрлалыг 10 секундээс ойр асуух хэрэггүй. Нэг [сүүлийн төлөвийн хүсэлт](/developers/list-states) 1000 хүртэл машин буцаана. Анхааруулга, захиалгын өөрчлөлтийг асуулгүй [webhook](/developers/webhooks)-оор ав.',
          )}
        />
      </p>

      <h2 id="openapi">{say('OpenAPI файл')}</h2>
      <p>
        {say('Postman, Insomnia-д оруулах, эсвэл өөрийн хэлний клиент кодыг үүсгэхэд ашиглаарай.')}{' '}
        <a href="/developers/openapi.json" download="nomada-openapi.json">
          {say('Файлыг татах')}
        </a>
      </p>
    </article>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="dv-scroll">
      <table className="nm-table dv-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

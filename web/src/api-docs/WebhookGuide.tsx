// Webhook-ийн заавар. Агуулга, хугацаа нь api/src/notify ба `app.finish_delivery`-ийнх.
import { Code } from './Code';
import { CodeTabs } from './CodeTabs';
import { Table } from './Guide';
import { codeWords } from './OperationView';
import { Rich } from './Rich';
import type { Sample } from './samples';
import type { Say } from './text';

const EVENTS: [string, string][] = [
  ['alert.triggered', 'Анхааруулга гарлаа'],
  ['alert.resolved', 'Анхааруулга дууслаа'],
  ['order.status_changed', 'Захиалгын төлөв өөрчлөгдлөө'],
  ['order.arrived', 'Машин ачих, буулгах цэгт ирлээ'],
  ['order.delivered', 'Захиалга хүргэгдлээ'],
  ['webhook.test', 'Та «Туршилт илгээх» товч дарлаа'],
];
export const ALERT_EVENT = {
  event_id: '6f0d7f8e-2f0b-4d0e-8f3b-5b7f4f1f2a01',
  type: 'alert.triggered',
  occurred_at: '2026-12-22T06:05:00.000Z',
  sequence: 1797919501234567,
  late: false,
  alert: {
    id: '0c6c1a52-54a3-4a8e-9f1a-1f3b7f0a9d10',
    rule_id: '3b1f7a6e-0d3c-4b7e-8a55-7a0f6f2f4c11',
    rule_name: 'Хурд',
    severity: 'warning',
    started_at: '2026-12-22T06:04:30.000Z',
    fired_at: '2026-12-22T06:05:00.000Z',
    ended_at: null,
    max_speed_kmh: 96,
    sensors: [],
    message: null,
  },
  unit: { id: '2f8c4c1e-7a52-4c4e-9a0e-0d6f1b2a3c12', name: 'Машин 001', plate_number: '1234УБА' },
};

export const verifySamples: Sample[] = [
  {
    id: 'ts',
    name: 'TypeScript',
    code: `import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export function isGenuine(secret: string, header: string, body: Buffer): boolean {
  const parts = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!parts) return false;
  const [, t, signature] = parts;
  // Older than 5 minutes: somebody may be replaying a captured request
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret).update(\`\${t}.\`).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

const secret = process.env.NOMADA_WEBHOOK_SECRET;
if (!secret) throw new Error('NOMADA_WEBHOOK_SECRET is not set');

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks); // the raw bytes, before JSON.parse
  const header = String(req.headers['x-signature']);
  if (!isGenuine(secret, header, body)) {
    res.writeHead(401).end();
    return;
  }
  const event = JSON.parse(body.toString('utf8'));
  // Save the event under event.event_id first, then answer
  console.log(event.type, event.event_id);
  res.writeHead(204).end();
}).listen(8080);`,
  },
  {
    id: 'python',
    name: 'Python',
    code: `import hashlib
import hmac
import json
import os
import re
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

def is_genuine(secret: str, header: str, body: bytes) -> bool:
    parts = re.fullmatch(r"t=(\\d+),v1=([0-9a-f]{64})", header)
    if parts is None:
        return False
    t, signature = parts.groups()
    # Older than 5 minutes: somebody may be replaying a captured request
    if abs(time.time() - int(t)) > 300:
        return False
    expected = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)

SECRET = os.environ["NOMADA_WEBHOOK_SECRET"]

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))  # the raw bytes, before json.loads
        header = self.headers.get("X-Signature", "")
        if not is_genuine(SECRET, header, body):
            self.send_response(401)
            self.end_headers()
            return
        event = json.loads(body)
        # Save the event under event["event_id"] first, then answer
        print(event["type"], event["event_id"])
        self.send_response(204)
        self.end_headers()

if __name__ == "__main__":
    HTTPServer(("", 8080), Handler).serve_forever()`,
  },
];

export function WebhookGuide({ say }: { say: Say }) {
  return (
    <article className="dv-guide">
      <h1>Webhook</h1>
      <p className="dv-lead">
        {say('Үйл явдал болмогц Nomada таны серверт мэдэгдэнэ. Дахин дахин асуух шаардлагагүй.')}
      </p>

      <h2 id="start">{say('Холбох')}</h2>
      <ol className="dv-steps">
        <li>
          <Rich
            text={say(
              '[Тохиргоо → Webhook](/settings/webhooks) хуудсанд серверийнхээ HTTPS хаягийг өгч, авах үйл явдлаа сонгоно.',
            )}
          />
        </li>
        <li>
          <Rich
            text={say(
              'Нууц түлхүүр нэг удаа харагдана. Серверийнхээ орчны хувьсагчид `NOMADA_WEBHOOK_SECRET` нэрээр хадгал.',
            )}
          />
        </li>
        <li>{say('«Туршилт илгээх» дарж холболтоо шалгана. Илгээлт бүрийн хариу мөн хуудсанд харагдана.')}</li>
      </ol>

      <h2 id="events">{say('Үйл явдал')}</h2>
      <Table head={[say('Төрөл'), say('Хэзээ ирэх')]}>
        {EVENTS.map(([type, text]) => (
          <tr key={type}>
            <td>
              <code>{type}</code>
            </td>
            <td>{say(text)}</td>
          </tr>
        ))}
      </Table>
      <p>{say('Анхааруулгын мэдээ ингэж ирнэ:')}</p>
      <Code code={JSON.stringify(ALERT_EVENT, null, 2)} />
      <ul className="dv-list">
        <li>
          <Rich text={say('`event_id` нь `X-Event-Id` толгойд ч ирнэ. Дахин илгээхэд өөрчлөгдөхгүй.')} />
        </li>
        <li>
          <Rich text={say('`late: true` бол машин холболтгүй байж байгаад хожуу илгээсэн өгөгдлөөс үүссэн.')} />
        </li>
        <li>
          <Rich text={say('Байршил хэрэгтэй бол webhook-ийн тохиргоонд асаана: `alert.location` нэмэгдэнэ.')} />
        </li>
        <li>
          <Rich
            text={say(
              'Захиалгын мэдээнд харилцагчийн нэр, утас, хаяг ордоггүй. Хэрэгтэй бол [захиалгыг](/developers/get-order) түлхүүрээр уншина.',
            )}
          />
        </li>
      </ul>

      <h2 id="signature">{say('Гарын үсэг шалгах')}</h2>
      <p>
        <Rich
          text={say(
            'Хаягийг тань мэдсэн хэн ч хуурамч мэдээ илгээж чадна. `X-Signature` толгой нь мэдээ Nomada-гаас ирснийг баталдаг: `t=<секунд>,v1=<HMAC-SHA256>`. Гарын үсгийг `t`, цэг, ирсэн биеийг яг байтаар нь залгаад бодно.',
          )}
        />
      </p>
      <CodeTabs title={say('Хүлээн авагч')} samples={verifySamples} words={codeWords(say)} />

      <h2 id="delivery">{say('Хүргэлт')}</h2>
      <ul className="dv-list">
        <li>
          {say('10 секундийн дотор 2xx хариу өгөөрэй. Удаан ажлыг хариугаа өгсний дараа хий. Redirect дагахгүй.')}
        </li>
        <li>
          {say('Хүрээгүй бол завсраа уртасгаж 24 цаг дахин оролдоно. Дараа нь жагсаалтаас гараар дахин илгээж болно.')}
        </li>
        <li>
          <Rich
            text={say(
              'Нэг мэдээ хоёр удаа, эсвэл дараалал нь солигдож ирж болно. Давхардлыг `event_id`-аар, дарааллыг `sequence`-ээр ялга.',
            )}
          />
        </li>
        <li>{say('3 хоног дараалан хүрэхгүй бол webhook унтарч, байгууллагын эзэнд и-мэйл очно.')}</li>
      </ul>
    </article>
  );
}

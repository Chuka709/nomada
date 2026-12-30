// Бэлэн хэрэглэх кодууд. Тайлбар нь англи: код гурван хэлний уншигчид ижил харагдана.
import type { Sample } from './samples';

const curlLoop = (base: string, path: string, setup: string, query: string): string => `${setup}after=""
while :; do
  page=$(curl -sf --retry 5 "${base}/v1${path}?${query}&after=$after" \\
    -H "X-API-Key: $NOMADA_KEY") || exit 1
  echo "$page" | jq -c '.data[]'
  after=$(echo "$page" | jq -r '.next_cursor // empty')
  [ -n "$after" ] || break
done`;

/** `after=`-ийг хоосноор илгээж болохгүй тул эхний хуудсанд оруулахгүй. */
const guarded = (code: string): string => code.replace('&after=$after"', '${after:+&after=$after}"');

export const pagingSamples = (base: string): Sample[] => [
  { id: 'curl', name: 'curl', code: guarded(curlLoop(base, '/states', '', 'limit=1000')) },
  {
    id: 'ts',
    name: 'TypeScript',
    code: `async function* pages(path: string, query: Record<string, string>) {
  let after: string | null = null;
  for (;;) {
    const search = new URLSearchParams({ ...query, ...(after && { after }) });
    const res: Response = await fetch(\`${base}/v1\${path}?\${search}\`, {
      headers: { 'X-API-Key': process.env.NOMADA_KEY ?? '' },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 429) {
      // Too fast: wait as long as the server asks, then repeat the same page
      await new Promise((done) => setTimeout(done, Number(res.headers.get('retry-after') ?? 10) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(\`\${res.status} \${await res.text()}\`);
    const page = await res.json();
    yield* page.data;
    after = page.next_cursor;
    if (!after) return;
  }
}

for await (const state of pages('/states', { limit: '1000' })) {
  console.log(state.unit_id, state.position?.lat, state.position?.lon);
}`,
  },
  {
    id: 'python',
    name: 'Python',
    code: `import os
import time
import requests

session = requests.Session()
session.headers["X-API-Key"] = os.environ["NOMADA_KEY"]

def pages(path, **query):
    while True:
        res = session.get(f"${base}/v1{path}", params=query, timeout=30)
        if res.status_code == 429:
            # Too fast: wait as long as the server asks, then repeat the same page
            time.sleep(int(res.headers.get("Retry-After", 10)))
            continue
        res.raise_for_status()
        page = res.json()
        yield from page["data"]
        if page["next_cursor"] is None:
            return
        query["after"] = page["next_cursor"]

for state in pages("/states", limit=1000):
    position = state["position"] or {}
    print(state["unit_id"], position.get("lat"), position.get("lon"))`,
  },
];

export const syncSamples = (base: string): Sample[] => [
  {
    id: 'curl',
    name: 'curl',
    code: guarded(
      curlLoop(
        base,
        '/trips',
        `from=$(date -u -d '48 hours ago' +%Y-%m-%dT%H:%M:%SZ)
to=$(date -u +%Y-%m-%dT%H:%M:%SZ)
`,
        'from=$from&to=$to&kind=trip&limit=1000',
      ),
    ).replace(".data[]'", ".data[] | select(.open_start | not) | select(.end_at)'"),
  },
  {
    id: 'ts',
    name: 'TypeScript',
    code: `// pages() is the function from "Paging" above
const to = new Date();
const from = new Date(to.getTime() - 48 * 3_600_000);
const query = { from: from.toISOString(), to: to.toISOString(), kind: 'trip', limit: '1000' };

const trips = new Map();
for await (const trip of pages('/trips', query)) {
  if (!trip.open_start && trip.end_at) trips.set(trip.id, trip);
}
// In one transaction: delete your trips that started after "from", then insert these
console.log(trips.size);`,
  },
  {
    id: 'python',
    name: 'Python',
    code: `# pages() is the function from "Paging" above
from datetime import datetime, timedelta, timezone

to = datetime.now(timezone.utc)
since = to - timedelta(hours=48)
query = {"from": since.isoformat(), "to": to.isoformat(), "kind": "trip", "limit": 1000}

trips = {
    trip["id"]: trip
    for trip in pages("/trips", **query)
    if not trip["open_start"] and trip["end_at"]
}
# In one transaction: delete your trips that started after "since", then insert these
print(len(trips))`,
  },
];

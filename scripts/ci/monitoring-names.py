"""Хэмжүүрийн нэр кодоос алга болбол дүрэм чимээгүй унтардаг: Prometheus алдаа заахгүй. Үүнийг энд барина."""
import json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
MON = ROOT / 'infra/monitoring'
PREFIX = r'(?:gateway|stream|relay|api|notify|reports|dispatch|purge|canary|backup|status|platform|slo)'
METRIC = re.compile(rf'(?<![\w:.$"/-]){PREFIX}[_:][a-z0-9_:]+')

rules = {p.name: p.read_text(encoding='utf-8') for p in MON.glob('*.rules.yaml')}
recorded = {m for t in rules.values() for m in re.findall(r"record: '?([\w:]+)", t)}
alerts = {a for t in rules.values() for a in re.findall(r'alert: (\w+)', t)}
exprs = {}
for name, text in rules.items():
    # Тайлбар, шошго, annotation-г биш, зөвхөн expr-ийг.
    body = re.sub(r'#.*', '', text)
    body = re.sub(r'(?m)^\s*(?:summary|description|runbook|labels|- name|for):.*$', '', body)
    exprs[name] = re.sub(r'"[^"\n]*"', '""', body)
for p in MON.glob('grafana/*.json'):
    exprs[p.name] = '\n'.join(re.sub(r'"[^"]*"', '""', t['expr']) for x in json.loads(p.read_text(encoding='utf-8'))['panels'] for t in x.get('targets', []))

SOURCES = ['api/src', 'gateway/src/main', 'stream/src/main', 'tools/simulator/src/main', 'infra/backup', 'scripts/dr']
code = '\n'.join(f.read_text(encoding='utf-8', errors='replace') for s in SOURCES for f in (ROOT / s).rglob('*') if f.is_file() and f.suffix in {'.ts', '.java', '.sh', '.py', '.mjs', ''})
# Micrometer: `gateway.kafka.failures` → `gateway_kafka_failures_total`.
code_names = set(re.findall(r'[a-z][a-z0-9_]+', re.sub(r'(?<=[a-z0-9])\.(?=[a-z])', '_', code)))

def known(metric):
    if metric in recorded:
        return True
    base = metric
    for suffix in ('', '_bucket', '_count', '_sum', '_total', '_seconds', '_records', '_bytes'):
        if suffix and base.endswith(suffix):
            base = base[: -len(suffix)]
        if base in code_names:
            return True
    return False

bad = [f'{f}: `{m}` хэмжүүр кодод алга' for f, t in exprs.items() for m in sorted(set(METRIC.findall(t))) if not known(m)]
books = '\n'.join(p.read_text(encoding='utf-8') for p in (ROOT / 'infra/runbooks').glob('*.md'))
bad += [f'{a}: infra/runbooks-д заавар алга' for a in sorted(alerts) if a not in books and a != 'Watchdog']
used = sum(len(set(METRIC.findall(t))) for t in exprs.values())
print('\n'.join(bad) or f'{used} хэмжүүр, {len(alerts)} анхааруулга: бүгд кодтой, заавартай')
sys.exit(bool(bad))

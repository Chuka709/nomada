#!/usr/bin/env python3
"""make dev-load — төхөөрөмж → gateway → Kafka → stream → ClickHouse/Valkey/Centrifugo бүтэн замын ачааллын тест.

Өөрийн gateway-г тусдаа порт (15027) дээр, stream-ийг хамт асааж, дуусмагц зогсооно. Алхам бүр шинэ хиймэл tenant,
шинэ IMEI-тэй. Анхдагч 5027 порт руу хэзээ ч илгээхгүй: тэнд өөр программ сонсож байж болно.

Хэрэглээ: ./scripts/dev/load.py [--steps='1000@10 5000@10 20000@10'] [--duration=45] [--mode=normal|storm|blackbox]
  N@S         N төхөөрөмж, S секунд тутам нэг бичлэг
  --share     storm/blackbox-д тасрах төхөөрөмжийн хэсэг (0–1)
  --outage    blackbox: сүлжээгүй байх секунд
Шалгуур: алдагдалгүй (ACK авсан бичлэг бүр ClickHouse-д), docs/15-ын хугацааны төсөв. Туршилтын мөр ClickHouse, Kafka-д үлдэнэ (санамсаргүй tenant-тай, хаана ч харагдахгүй); бүртгэл, Valkey-ийн төлөвийг цэвэрлэнэ.
Гарах код: 0 бүгд давсан, 1 үгүй.
JVM тохиргоо харьцуулах: GATEWAY_OPTS, STREAM_OPTS орчны хувьсагч (gradle-ийн скрипт build.gradle.kts-ийнхийн араас нэмнэ).
Kafka, ClickHouse, Valkey, Centrifugo асаалттай байх ёстой (make dev-up-telemetry && make dev-seed).
"""
import argparse, base64, json, os, random, re, resource, signal, socket, subprocess, sys, tempfile, threading, time, urllib.request, uuid

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
GW = f'{ROOT}/gateway/build/install/gateway/bin/gateway'
STREAM = f'{ROOT}/stream/build/install/stream/bin/stream'
SIM = f'{ROOT}/tools/simulator/build/install/simulator/bin/simulator'
COMPOSE = ['docker', 'compose', '-f', f'{ROOT}/infra/local/compose.yaml']
PORT, GW_METRICS, ST_METRICS = 15027, 9400, 9401
SERVICES = ['kafka', 'clickhouse', 'valkey', 'centrifugo']
# docs/15: gateway-ийн ACK 150 мс; stream-ийн хугацаа gateway хүлээн авснаас хуримтлагдсан.
BUDGET = {'ack': 150, 'process': 450, 'valkey': 550, 'centrifugo': 550}
HIST = {
    'ack': (GW_METRICS, 'gateway_ack_latency_seconds', ''),
    'process': (ST_METRICS, 'stream_process_latency_seconds', ''),
    'valkey': (ST_METRICS, 'stream_publish_latency_seconds', 'sink="valkey"'),
    'centrifugo': (ST_METRICS, 'stream_publish_latency_seconds', 'sink="centrifugo"'),
}


def die(msg):
    sys.exit(f'  [АЛДАА] {msg}')


def http(url, data=None, headers=None, timeout=10):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode()


def ch(sql):
    auth = f"{os.environ.get('CH_USER', 'gps')}:{os.environ.get('CH_PASSWORD', 'gps_local')}"
    return http(os.environ.get('CH_URL', 'http://localhost:8123/'), sql.encode(),
                {'Authorization': 'Basic ' + base64.b64encode(auth.encode()).decode()}, 30).strip()


def port_open(port):
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(('127.0.0.1', port)) == 0


def buckets():
    """Histogram бүрийн {дээд хязгаар: хуримтлагдсан тоо}."""
    pages = {p: http(f'http://127.0.0.1:{p}/metrics') for p in (GW_METRICS, ST_METRICS)}
    out = {}
    for key, (port, name, label) in HIST.items():
        rows = re.findall(rf'^{name}_bucket\{{([^}}]*)\}} (\S+)$', pages[port], re.M)
        out[key] = {float(re.search(r'le="([^"]+)"', lab).group(1).replace('+Inf', 'inf')): float(v)
                    for lab, v in rows if label in lab}
    return out


def records():
    page = http(f'http://127.0.0.1:{GW_METRICS}/metrics')
    return float(re.search(r'^gateway_records_total\S* (\S+)$', page, re.M).group(1)), time.time()


def quantile(before, after, q):
    """Хоёр хэмжилтийн хоорондох бичлэгийн q квантиль, мс (bucket-ийн дээд хязгаар)."""
    delta = sorted((le, v - before.get(le, 0)) for le, v in after.items())
    total = delta[-1][1] if delta else 0
    if total <= 0:
        return None
    return next(le for le, v in delta if v >= q * total) * 1000


class Usage(threading.Thread):
    """Процесс, контейнерын CPU (нийт секунд) ба санах ойн оргил."""

    def __init__(self, procs):
        super().__init__(daemon=True)
        self.procs, self.peak, self.done = procs, {}, threading.Event()
        self.start_cpu, self.t0 = self.cpu(), time.time()

    def cpu(self):
        tick = os.sysconf('SC_CLK_TCK')
        out = {}
        for n, pid in self.procs.items():
            f = open(f'/proc/{pid}/stat').read().rsplit(')', 1)[1].split()
            out[n] = (int(f[11]) + int(f[12])) / tick
        for s in SERVICES:
            r = subprocess.run(COMPOSE + ['exec', '-T', s, 'cat', '/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/memory.stat'],
                               stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30).stdout
            out[s] = int(re.search(r'usage_usec (\d+)', r).group(1)) / 1e6
            self.note(s, int(re.search(r'^anon (\d+)', r, re.M).group(1)))
        return out

    def note(self, name, size):
        self.peak[name] = max(self.peak.get(name, 0), size)

    def run(self):
        while not self.done.wait(2):
            for n, pid in self.procs.items():
                # Pss: ZGC нэг хуудсыг олон хаягт буулгадаг тул Rss хэд дахин илүү харуулна.
                try:
                    self.note(n, int(re.search(r'^Pss:\s+(\d+)', open(f'/proc/{pid}/smaps_rollup').read(), re.M).group(1)) * 1024)
                except OSError:
                    return

    def finish(self):
        self.done.set()
        self.join()
        wall, end = time.time() - self.t0, self.cpu()
        return {n: {'cores': round((end[n] - self.start_cpu[n]) / wall, 2), 'mb': self.peak.get(n, 0) // 2**20} for n in end}


def start(cmd, log, ready):
    p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        if p.poll() is not None:
            die(f'{os.path.basename(cmd[0])} унтарлаа — {log.name}')
        if ready():
            return p
        time.sleep(0.5)
    p.terminate()
    die(f'{os.path.basename(cmd[0])} 60 секундэд бэлэн болсонгүй — {log.name}')


def valkey(cmd):
    return subprocess.run(COMPOSE + ['exec', '-T', 'valkey', 'sh', '-c', cmd], stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, timeout=120).stdout


def check_valkey(devices):
    """Local Valkey дүүрвэл (allkeys-lru) жинхэнэ demo машинуудын сүүлийн төлөв шахагдаж алга болно."""
    info = dict(x.split(':', 1) for x in valkey('valkey-cli info memory').split() if ':' in x)
    limit, need = int(info['maxmemory']), int(info['used_memory']) + devices * 1_500
    if limit and need > limit * 0.9:
        die(f"Valkey-ийн зай хүрэхгүй: {need >> 20} MB хэрэгтэй, дээд хязгаар {limit >> 20} MB — алхмын төхөөрөмжийг цөөлнө үү")


def forget(tenant):
    valkey(f"valkey-cli --scan --count 5000 --pattern '*{{{tenant}}}*' | xargs -r -n 1000 valkey-cli unlink")


def metric_ready(port):
    def f():
        try:
            return 'process_uptime' in http(f'http://127.0.0.1:{port}/metrics', timeout=2)
        except OSError:
            return False
    return f


def step(n, interval, a, procs, out):
    tenant, base = str(uuid.uuid4()), 400_000_000 + random.randrange(900) * 100_000
    reg = [GW, 'register', f'--count={n}', f'--tenant={tenant}', f'--imei-base={base}']
    subprocess.run(reg, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True, timeout=120)
    time.sleep(3 + n / 10_000)
    # Тогтвортой үеийг хэмжинэ: бүгд холбогдож, 8 сек өнгөрсний дараа. Тасралтын горимд бүхэлд нь.
    settle = n // a.ramp + 8 if a.mode == 'normal' else 0
    report = f'{out}/{a.mode}-{n}-{interval}.json'
    ips = ','.join(f'127.0.0.{i}' for i in range(2, 3 + (n - 1) // 25_000))
    cmd = [SIM, 'run', '--protocol=teltonika', f'--mode={a.mode}', '--host=127.0.0.1', f'--port={PORT}', f'--count={n}',
           f'--interval={interval}s', f'--duration={settle + a.duration}s', f'--imei-base={base}', f'--ramp={a.ramp}',
           f'--source-ips={ips}', f'--report={report}', '--drain-timeout=60s']
    if a.mode != 'normal':
        cmd += [f'--at={a.at}s', f'--share={a.share}']
    if a.mode == 'blackbox':
        cmd += [f'--outage={a.outage}s']
    sim_proc = usage = None
    try:
        with open(report + '.log', 'w') as log:
            sim_proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        time.sleep(settle)
        before, usage, (count0, at0) = buckets(), Usage(procs), records()
        usage.start()
        time.sleep(a.duration * 0.8)
        count1, at1 = records()
        code = sim_proc.wait(a.duration + 180)
        if not os.path.exists(report):
            die(f'симулятор тайлан гаргасангүй (код {code}) — {report}.log')
        sim, t0 = json.load(open(report)), time.time()
        rows = -1
        while time.time() - t0 < a.catchup:
            rows = int(ch(f"SELECT uniqExact(unit_id, device_time) FROM gps.positions WHERE tenant_id = '{tenant}'"))
            if rows >= sim['acked']:
                break
            time.sleep(1)
        catch = time.time() - t0
        used, after = usage.finish(), buckets()
    finally:
        if usage:
            usage.done.set()
        if sim_proc and sim_proc.poll() is None:
            sim_proc.kill()
        subprocess.run(reg + ['--delete'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=120)
        time.sleep(2)  # Valkey, Centrifugo sink-ийн үлдэгдэл багц
        forget(tenant)
    lat = {k: {q: quantile(before[k], after[k], q) for q in (0.5, 0.99)} for k in HIST}
    bad = []
    if code or not sim['lossless']:
        bad.append(f"симулятор алдагдалтай (код {code})")
    if rows < sim['acked']:
        bad.append(f"ClickHouse {rows} < ACK {sim['acked']}")
    if a.mode == 'normal':  # тасралтын дараа хар хайрцаг хоослох үед төсөв хамаарахгүй
        bad += [f'{k} p99 {v[0.99]:.0f} мс > {BUDGET[k]}' for k, v in lat.items() if (v[0.99] or 0) > BUDGET[k]]
    return {'devices': n, 'interval': interval, 'mode': a.mode, 'rate': round((count1 - count0) / (at1 - at0)),
            'sim': sim, 'rows': rows, 'catchup_s': round(catch, 1), 'latency_ms': lat, 'usage': used, 'bad': bad}


def ms(v):
    return '—' if v is None else f'{v:.0f}'


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--steps', default='1000@10 5000@10 20000@10')
    p.add_argument('--duration', type=int, default=45)
    p.add_argument('--mode', choices=['normal', 'storm', 'blackbox'], default='normal')
    p.add_argument('--share', type=float, default=1)
    p.add_argument('--at', type=int, default=25)
    p.add_argument('--outage', type=int, default=30)
    p.add_argument('--ramp', type=int, default=2000)
    p.add_argument('--catchup', type=int, default=120)
    p.add_argument('--stream-args', default='', help="stream-ийн сонголт, жишээ: '--threads=4'")
    p.add_argument('--out', default=None, help='тайлангийн хавтас (анхдагч: түр хавтас)')
    a = p.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))  # finally ажиллаж, асаасан процессоо зогсооно
    try:
        steps = [tuple(int(x) for x in s.split('@')) for s in a.steps.split()]
        assert steps and all(len(s) == 2 and 0 < s[0] <= 100_000 and s[1] > 0 for s in steps)
    except (ValueError, AssertionError):
        die(f"--steps буруу: '{a.steps}' (жишээ: '1000@10 5000@10')")
    for port, what in ((PORT, 'тестийн порт'), (GW_METRICS, 'gateway-ийн метрик'), (ST_METRICS, 'stream-ийн метрик')):
        if port_open(port):
            die(f'{port} ({what}) эзлэгдсэн — make dev-gateway, make dev-stream ажиллаж байвал эхлээд зогсооно уу')
    up = subprocess.run(COMPOSE + ['ps', '--status', 'running', '--services'], stdin=subprocess.DEVNULL, capture_output=True, text=True).stdout.split()
    if set(SERVICES) - set(up):
        die(f"асаагүй: {', '.join(sorted(set(SERVICES) - set(up)))} — make dev-up-telemetry && make dev-seed")
    check_valkey(max(n for n, _ in steps))
    for d in ('gateway', 'stream', 'tools/simulator'):
        subprocess.run(['./gradlew', '-q', 'installDist'], cwd=f'{ROOT}/{d}', stdin=subprocess.DEVNULL, check=True)
    hard = resource.getrlimit(resource.RLIMIT_NOFILE)[1]
    resource.setrlimit(resource.RLIMIT_NOFILE, (hard, hard))

    out = a.out or tempfile.mkdtemp(prefix='nomada-load-')
    os.makedirs(out, exist_ok=True)
    others = [f'--{x}-port=0' for x in ('gt06', 'wialon', 'h02', 'gps103', 'ruptela', 'meitrack', 'fifotrack')]
    procs, results = [], []
    try:
        procs.append(start([GW, 'run', '--host=127.0.0.1', f'--teltonika-port={PORT}', '--metrics-host=127.0.0.1', *others],
                           open(f'{out}/gateway.log', 'w'), lambda: port_open(PORT)))
        procs.append(start([STREAM, '--metrics-host=127.0.0.1', *a.stream_args.split()], open(f'{out}/stream.log', 'w'), metric_ready(ST_METRICS)))
        for _ in range(60):  # Kafka Streams-ийн хуваарилалт
            if 'REBALANCING → RUNNING' in open(f'{out}/stream.log', encoding='utf8').read():
                break
            time.sleep(1)
        else:
            die(f'Kafka Streams 60 секундэд RUNNING болсонгүй — {out}/stream.log')
        # JIT халаалт: шинэ JVM-ийн эхний секундүүд хэмжилтийг гажуудуулна. Үр дүнг хаяна.
        warm = argparse.Namespace(**{**vars(a), 'mode': 'normal', 'duration': 10})
        step(3000, 2, warm, {'gateway': procs[0].pid, 'stream': procs[1].pid}, out)
        for n, interval in steps:
            print(f'  [..]   {a.mode}: {n} төхөөрөмж, {interval} сек тутам', flush=True)
            r = step(n, interval, a, {'gateway': procs[0].pid, 'stream': procs[1].pid}, out)
            results.append(r)
            print(f"  [{'OK' if not r['bad'] else 'АНХААР'}]   {r['rate']} бичлэг/сек {'; '.join(r['bad'])}", flush=True)
    finally:
        for x in reversed(procs):
            x.terminate()
        for x in reversed(procs):
            try:
                x.wait(30)
            except subprocess.TimeoutExpired:
                x.kill()
        json.dump(results, open(f'{out}/results.json', 'w'), indent=1)

    print('\n| Төхөөрөмж | Горим | Бичлэг/сек | ACK p99 | Stream p99 | Valkey p99 | Centrifugo p99 | Дахин холбогдсон | Хар хайрцаг хоосолсон | Гүйцсэн | Дүгнэлт |')
    print('|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|')
    for r in results:
        s, l = r['sim'], r['latency_ms']
        back = [f'{x / 1000:.1f} с' if x >= 0 else '—' for x in (s['reconnect_ms'], s['flush_ms'])]
        print(f"| {r['devices']} | {r['mode']} | {r['rate']} | " + ' | '.join(f'{ms(l[k][0.99])} мс' for k in HIST)
              + f" | {back[0]} | {back[1]} | {r['catchup_s']} с | {'; '.join(r['bad']) or 'OK'} |")
    names = list(results[0]['usage']) if results else []
    print('\n| Төхөөрөмж | ' + ' | '.join(names) + ' |\n|---:|' + '---|' * len(names))
    for r in results:
        print(f"| {r['devices']} | " + ' | '.join(f"{u['cores']} цөм, {u['mb']} MB" for u in r['usage'].values()) + ' |')
    print(f'\nТайлан: {out}')
    sys.exit(1 if any(r['bad'] for r in results) else 0)


if __name__ == '__main__':
    main()

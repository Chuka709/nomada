#!/usr/bin/env python3
"""make dev-tee — бодит GPS-ийн туршилт: ажиллаж буй Traccar-ийн логоос Teltonika-гийн түүхий байтыг local gateway руу дамжуулна.

Traccar-ийг зөвхөн уншина: контейнер, тохиргоо, порт, төхөөрөмжид хүрэхгүй. Төхөөрөмжийн холболт бүр тусдаа TCP холболт
болно; gateway-ийн хариуг төхөөрөмж рүү буцаахгүй, зөвхөн шалгана. Gateway эсвэл Kafka унасан бол хүлээж, баталгаажаагүй
фреймээс үргэлжлүүлнэ. Байрлалаа state файлд хадгалдаг тул унтраагаад дахин асаахад алгасахгүй.
Төлөвлөгөө: docs/phases/phase-1-rollout.md, А-1.

Хэрэглээ: ./scripts/dev/traccar-tee.py [--port=15027] [--once]
  --container  Traccar-ийн контейнер (анхдагч gps-wialon-traccar-1), эсвэл --dir=<логийн хавтас>
  --state      байрлалын файл; устгавал байгаа логийг эхнээс нь дахин илгээнэ (давхардлыг stream арилгана)
  --once       логийн төгсгөлд хүрээд зогсоно
Төхөөрөмж Nomada-д бүртгэлтэй байх ёстой: бүртгэлгүйг gateway татгалзаж, админ вэбийн «Танигдаагүй төхөөрөмж»-д гарна.
Гарах код (--once): 0 бүгд баталгаажсан, 1 татгалзсан эсвэл алгассан фреймтэй.
"""
import argparse, collections, fcntl, json, os, re, signal, socket, subprocess, sys, time

LOG = 'tracker-server.log'
LINE = re.compile(rb'^\S+ \S+\s+INFO: \[(T[0-9a-f]+)(?:: teltonika < [^\]]*\] (.+)|\] disconnected)$')
CHUNK = 1024 * 1024
MAX_FRAME = 64 * 1024
# Команд, мессежийн хариу: сервер баталгаа буцаадаггүй.
NO_ACK_CODECS = {0x0C, 0x0D, 0x0E, 0x0F}


def crc16(data):
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = crc >> 1 ^ (0xA001 if crc & 1 else 0)
    return crc


def printable(data):
    return all(32 <= b < 127 or b in b'\r\n' for b in data)


def payload_bytes(text):
    """Traccar бүх байт нь хэвлэгддэг бол hex биш, текстээр бичдэг: тасарсан фреймийн ганц байт «f» гэж гарна.

    «ab» нь 0xAB уу, 'a','b' уу гэдэг логоос мэдэгдэхгүй: hex гэж үзнэ, буруу бол CRC-ийн шалгалтад «эвдэрсэн» гэж тоологдоно.
    """
    if len(text) % 2 == 0 and re.fullmatch(rb'[0-9a-f]+', text):
        data = bytes.fromhex(text.decode())
        if not printable(data):
            return data
    return text.replace(b'\\r', b'\r').replace(b'\\n', b'\n')


def split_frames(buf):
    """(бүтэн фреймүүд, үлдсэн байт). Traccar уншсан хэсгээрээ бичдэг тул фрейм мөр дамжиж болно."""
    frames = []
    while buf:
        if buf[0] == 0xFF:  # keepalive
            buf = buf[1:]
            continue
        if len(buf) < 4:
            break
        if buf[:4] == b'\0\0\0\0':
            if len(buf) < 8:
                break
            size = 12 + int.from_bytes(buf[4:8], 'big')
        else:
            size = 2 + int.from_bytes(buf[:2], 'big')
        if size > MAX_FRAME:
            raise ValueError(f'фреймийн урт {size}')
        if len(buf) < size:
            break
        frames.append(buf[:size])
        buf = buf[size:]
    return frames, buf


class DirSource:
    """Логийн хавтас. Файлыг inode-оор нь таньдаг: шөнө бүр нэр нь солигдоно."""

    def __init__(self, path):
        self.path = path

    def files(self):
        """[(inode, хэмжээ, нэр)], хуучнаас шинэ рүү."""
        out = []
        for name in os.listdir(self.path):
            if name.startswith(LOG):
                st = os.stat(os.path.join(self.path, name))
                out.append((st.st_ino, st.st_size, name))
        return in_order(out)

    def read(self, name, inode, offset):
        """None: жагсаалт авснаас хойш нэр нь өөр файлд шилжсэн."""
        with open(os.path.join(self.path, name), 'rb') as f:
            if os.fstat(f.fileno()).st_ino != inode:
                return None
            f.seek(offset)
            return f.read(CHUNK)


class DockerSource:
    """Контейнер доторх лог. Богино `docker exec` бүр өөрөө дуусна: контейнерт процесс үлдээхгүй."""

    def __init__(self, container, path):
        self.container, self.path = container, path

    def _sh(self, script, *args):
        return subprocess.run(['docker', 'exec', self.container, 'sh', '-c', script, 'sh', *args],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=True).stdout

    def files(self):
        out = self._sh(f'cd "$1" && stat -c "%i %s %n" {LOG}*', self.path).decode()
        return in_order([(int(i), int(s), n) for i, s, n in (x.split(' ', 2) for x in out.splitlines())])

    def read(self, name, inode, offset):
        # Нээсэн файлынхаа inode-ыг шалгана: эхний мөр нь inode, үлдсэн нь агуулга.
        out = self._sh('exec 3<"$1" && stat -Lc %i /proc/self/fd/3 && tail -c "+$2" <&3 | head -c "$3"',
                       f'{self.path}/{name}', str(offset + 1), str(CHUNK))
        found, _, data = out.partition(b'\n')
        return data if int(found) == inode else None


def in_order(files):
    # tracker-server.log.20261228 < … < tracker-server.log
    return sorted(files, key=lambda f: (f[2] == LOG, f[2]))


class Rejected(Exception):
    pass


class Session:
    """Төхөөрөмжийн нэг холболт. Gateway талынх нь тасарсан бол дараагийн фреймд нэвтрэлтээ давтаж сэргээнэ."""

    def __init__(self, login=b'', buf=b''):
        self.login, self.buf, self.sock = login, buf, None

    def close(self):
        if self.sock:
            self.sock.close()
        self.sock = None

    def _exact(self, n):
        out = b''
        while len(out) < n:
            part = self.sock.recv(n - len(out))
            if not part:
                raise ConnectionError('gateway хариугүй хаасан')
            out += part
        return out

    def open(self, addr, timeout):
        if self.sock:
            return
        self.sock = socket.create_connection(addr, timeout)
        self.sock.sendall(self.login)
        if self._exact(1) != b'\x01':
            raise Rejected('бүртгэлгүй эсвэл идэвхгүй')

    def send(self, frame, addr, timeout):
        """Баталгаажсан бичлэгийн тоо."""
        self.open(addr, timeout)
        self.sock.sendall(frame)
        if frame[8] in NO_ACK_CODECS:
            return 0
        return int.from_bytes(self._exact(4), 'big')


class Tee:
    def __init__(self, source, addr, state, timeout=15, log=print, sleep=time.sleep):
        self.source, self.addr, self.state_path, self.timeout, self.log, self.sleep = source, addr, state, timeout, log, sleep
        self.inode, self.offset, self.sessions = None, 0, {}
        self.n = collections.Counter()
        self.stopping = False
        try:
            with open(state) as f:
                s = json.load(f)
            self.inode, self.offset = s['inode'], s['offset']
            self.sessions = {k: Session(bytes.fromhex(a), bytes.fromhex(b)) for k, (a, b) in s['sessions'].items()}
        except FileNotFoundError:
            pass

    def save(self):
        # IMEI агуулна: зөвхөн эзэнд уншигдана.
        tmp = f'{self.state_path}.tmp'
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
            json.dump({'inode': self.inode, 'offset': self.offset,
                       'sessions': {k: [s.login.hex(), s.buf.hex()] for k, s in self.sessions.items()}}, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.state_path)

    def step(self):
        """Дараагийн хэсгийг дамжуулна. Шинэ мөр байгаагүй бол False."""
        files = self.source.files()
        if not files:
            return False
        at = next((i for i, f in enumerate(files) if f[0] == self.inode), None)
        if at is None and self.inode is not None:  # Жагсааж байх агшинд нэр солигдсон байж болно.
            files = self.source.files()
            at = next((i for i, f in enumerate(files) if f[0] == self.inode), None)
        if at is None or files[at][1] < self.offset:
            if self.inode is not None:
                self.log('Өмнөх лог алга болсон: байгаа хамгийн хуучин файлаас үргэлжлүүлнэ')
                self.n['лог алдагдсан'] += 1
            at = 0
            self.inode, self.offset = files[0][0], 0
        _, size, name = files[at]
        if self.offset < size:
            data = self.source.read(name, self.inode, self.offset)
            if data is None:
                return True
            end = data.rfind(b'\n') + 1
            if end == 0 and len(data) == CHUNK:
                raise ValueError(f'{name}: {CHUNK} байтаас урт мөр')
            if end:
                self.lines(data[:end])
                return True
        if at + 1 < len(files):  # Файл солигдсон, энэ нь дууссан.
            self.inode, self.offset = files[at + 1][0], 0
            self.save()
            return True
        return False

    def lines(self, data):
        for line in data.splitlines(keepends=True):
            if self.stopping:
                break
            m = LINE.match(line.rstrip(b'\r\n'))
            if m and not self.line(m.group(1).decode(), m.group(2)):
                break  # Зогсож байна: энэ мөрийг дараа нь эхнээс нь.
            self.offset += len(line)
        self.save()

    def line(self, key, payload):
        if payload is None:
            s = self.sessions.pop(key, None)
            if s:
                s.close()
            return True
        s = self.sessions.setdefault(key, Session())
        try:
            frames, rest = split_frames(s.buf + payload_bytes(payload))
        except ValueError as e:
            self.log(f'Фреймийн хил эвдэрсэн ({e}): холболтыг алгаслаа')
            self.n['эвдэрсэн'] += 1
            self.sessions.pop(key).close()
            return True
        for frame in frames:
            if frame[:4] != b'\0\0\0\0':
                s.close()
                s.login = frame
            elif not self.deliver(s, frame):
                return False
        s.buf = rest
        return True

    def deliver(self, s, frame):
        """False: зогсоох дохио ирсэн, фрейм баталгаажаагүй."""
        if not s.login:
            self.n['нэвтрэлтгүй'] += 1  # Логийн эхлэл холболтын дундуур таарсан.
            return True
        intact = crc16(frame[8:-4]) == int.from_bytes(frame[-4:], 'big')
        who = f'…{s.login[-4:].decode("ascii", "replace")}'
        wait = 1
        while True:
            try:
                acked = s.send(frame, self.addr, self.timeout)
                records = 0 if frame[8] in NO_ACK_CODECS else frame[9]
                self.n['фрейм'] += 1
                self.n['бичлэг'] += acked
                if acked != records:
                    self.n['дутуу'] += 1
                    self.log(f'{who}: {records} бичлэгээс {acked} баталгаажсан')
                return True
            except Rejected as e:
                s.close()
                if not self.n[f'татгалзсан {who}']:
                    self.log(f'{who}: gateway татгалзсан ({e})')
                self.n[f'татгалзсан {who}'] += 1
                self.n['татгалзсан'] += 1
                return True
            except OSError as e:
                s.close()
                if not intact:  # Gateway CRC буруу фреймийг хадгалаад хаадаг: давтах хэрэггүй.
                    self.n['эвдэрсэн'] += 1
                    self.log(f'{who}: CRC буруу фрейм')
                    return True
                self.log(f'{who}: {e}; {wait} сек дараа дахин')
                self.n['дахин'] += 1
                self.pause(wait)
                wait = min(wait * 2, 30)
                if self.stopping:
                    return False

    def pause(self, seconds):
        # Python дохионы дараа sleep-ээ үргэлжлүүлдэг: зогсоох дохиог секундэд нэг шалгана.
        for _ in range(max(1, round(seconds))):
            if self.stopping:
                return
            self.sleep(1)

    @property
    def clean(self):
        return not any(self.n[k] for k in ('татгалзсан', 'эвдэрсэн', 'дутуу', 'нэвтрэлтгүй', 'лог алдагдсан'))

    def summary(self):
        return ', '.join(f'{k}: {v}' for k, v in self.n.items() if v and '…' not in k) or 'шинэ өгөгдөл алга'


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--container', default='gps-wialon-traccar-1')
    ap.add_argument('--log-dir', default='/opt/traccar/logs')
    ap.add_argument('--dir')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=15027)
    ap.add_argument('--state', default=os.path.expanduser('~/.cache/nomada-tee/state.json'))
    ap.add_argument('--poll', type=float, default=5, help='сек')
    ap.add_argument('--once', action='store_true')
    a = ap.parse_args()
    # Traccar өөрөө сонсдог порт руу илгээвэл өгөгдөл эргэлдэнэ.
    if a.port == 5027:
        ap.error('5027 дээр Traccar сонсож байж болно: gateway-г өөр порт дээр асаана уу')
    os.makedirs(os.path.dirname(os.path.abspath(a.state)), mode=0o700, exist_ok=True)

    lock = open(f'{a.state}.lock', 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit('Өөр traccar-tee энэ төлөвөөр ажиллаж байна')

    def log(text):
        print(f'{time.strftime("%H:%M:%S")} {text}', flush=True)

    tee = Tee(DirSource(a.dir) if a.dir else DockerSource(a.container, a.log_dir), (a.host, a.port), a.state, log=log)

    def stop(*_):
        tee.stopping = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    shown, at = None, 0.0
    while not tee.stopping:
        try:
            more = tee.step()
        except (subprocess.SubprocessError, OSError) as e:
            err = getattr(e, 'stderr', None) or b''
            log(f'Логийг уншиж чадсангүй: {err.decode("utf-8", "replace").strip() or e}')
            if a.once:
                sys.exit(1)
            more = False
        if not more and a.once:
            break
        if time.monotonic() - at > 60 and tee.summary() != shown:
            shown, at = tee.summary(), time.monotonic()
            log(shown)
        if not more:
            time.sleep(a.poll)
    log(tee.summary())
    sys.exit(0 if tee.clean or not a.once else 1)


if __name__ == '__main__':
    main()

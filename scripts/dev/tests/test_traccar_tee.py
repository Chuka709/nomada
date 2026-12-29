"""traccar-tee: логоос фрейм угсрах, баталгаа хүлээх, тасалдал, файл солигдох, үргэлжлүүлэх. IMEI бүгд хиймэл."""
import importlib.util, os, socket, stat, tempfile, threading, unittest

PATH = os.path.join(os.path.dirname(__file__), '..', 'traccar-tee.py')
spec = importlib.util.spec_from_file_location('traccar_tee', PATH)
tee = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tee)

IMEI = '000000000000017'
LOGIN = b'\x00\x0f' + IMEI.encode()


def avl(n, body=b'\x01\x02\x03'):
    data = bytes([8, n]) + body + bytes([n])
    return bytes(4) + len(data).to_bytes(4, 'big') + data + tee.crc16(data).to_bytes(4, 'big')


def rx(key, data):
    text = data.decode().replace('\r', '\\r').replace('\n', '\\n') if tee.printable(data) else data.hex()
    return f'2026-12-29 09:01:32  INFO: [{key}: teltonika < 192.0.2.1] {text}\n'


class Gateway:
    """Teltonika сервер: нэвтрэлт, CRC зөв фреймийг баталгаажуулна. `drop` тоогоор фреймийг хариугүй хаана."""

    def __init__(self, known=(IMEI,), drop=0):
        self.known, self.drop, self.got, self.logins = known, drop, [], 0
        self.srv = socket.create_server(('127.0.0.1', 0))
        self.addr = self.srv.getsockname()
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                c, _ = self.srv.accept()
            except OSError:
                return
            threading.Thread(target=self.serve, args=(c,), daemon=True).start()

    def serve(self, c):
        with c, c.makefile('rb') as f:
            imei = f.read(int.from_bytes(f.read(2), 'big')).decode()
            self.logins += 1
            c.sendall(b'\x01' if imei in self.known else b'\x00')
            if imei not in self.known:
                return
            while head := f.read(8):
                rest = f.read(int.from_bytes(head[4:], 'big') + 4)
                if self.drop:
                    self.drop -= 1
                    return
                if tee.crc16(rest[:-4]) != int.from_bytes(rest[-4:], 'big'):
                    return
                self.got.append(head + rest)
                c.sendall(rest[1].to_bytes(4, 'big'))


class TeeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.logs, self.state = os.path.join(tmp.name, 'logs'), os.path.join(tmp.name, 'state.json')
        os.mkdir(self.logs)
        self.out = []

    def write(self, *lines, name=tee.LOG):
        with open(os.path.join(self.logs, name), 'a') as f:
            f.write(''.join(lines))

    def gateway(self, **kw):
        g = Gateway(**kw)
        self.addCleanup(g.srv.close)
        return g

    def tee(self, addr, sleep=lambda s: None):
        t = tee.Tee(tee.DirSource(self.logs), addr, self.state, timeout=2, log=self.out.append, sleep=sleep)
        self.addCleanup(lambda: [s.close() for s in t.sessions.values()])
        return t

    def drain(self, t):
        while t.step():
            pass

    def test_frames(self):
        a, b = avl(1), avl(2)
        self.assertEqual(tee.split_frames(b'\xff' + LOGIN + a + b[:9]), ([LOGIN, a], b[:9]))
        self.assertEqual(tee.split_frames(b'\0\0'), ([], b'\0\0'))
        with self.assertRaises(ValueError):
            tee.split_frames(b'\0\0\0\0\x7f\xff\xff\xff')

    def test_printable_pieces_are_logged_as_text(self):
        for data in (b'f', b'3031', b'a\r\n', b'\x01f', LOGIN):
            text = rx('Taa', data).split('] ')[1].rstrip('\n').encode()
            self.assertEqual(tee.payload_bytes(text), data)

    def test_two_devices_interleaved_and_split(self):
        g = self.gateway(known=(IMEI, '000000000000025'))
        a, b = avl(1, b'a'), avl(3, b'b')
        self.write(rx('Taa', LOGIN), rx('Tbb', b'\x00\x0f000000000000025'), rx('Taa', a[:7]), 'бусад мөр\n', rx('Tbb', b), rx('Taa', a[7:]),
                   '2026-12-29 09:01:32  INFO: [Taa: teltonika > 192.0.2.1] 00000001\n', '2026-12-29 09:06:42  INFO: [Taa] disconnected\n',
                   '2026-12-29 09:06:42  INFO: [Tcc: gps103 < 192.0.2.9] 474554\n')
        t = self.tee(g.addr)
        self.drain(t)
        self.assertEqual(g.got, [b, a])
        self.assertEqual((t.n['фрейм'], t.n['бичлэг'], t.clean), (2, 4, True))
        self.assertEqual(list(t.sessions), ['Tbb'])

    def test_retries_until_acked(self):
        g = self.gateway(drop=2)
        self.write(rx('Taa', LOGIN), rx('Taa', avl(1)))
        t = self.tee(g.addr)
        self.drain(t)
        self.assertEqual((g.got, g.logins, t.n['дахин'], t.clean), ([avl(1)], 3, 2, True))

    def test_stop_while_gateway_down_resumes(self):
        with socket.create_server(('127.0.0.1', 0)) as s:
            closed = s.getsockname()
        self.write(rx('Taa', LOGIN), rx('Taa', avl(1)), rx('Taa', avl(2)))
        t = self.tee(closed)
        t.sleep = lambda s: setattr(t, 'stopping', True)
        t.step()
        self.assertEqual(stat.S_IMODE(os.stat(self.state).st_mode), 0o600)
        g = self.gateway()
        self.drain(self.tee(g.addr))
        self.assertEqual(g.got, [avl(1), avl(2)])

    def test_resume_mid_session_across_rotation(self):
        g = self.gateway()
        self.write(rx('Taa', LOGIN), rx('Taa', avl(1)), rx('Taa', avl(2))[:-5])
        self.drain(self.tee(g.addr))
        self.assertEqual(g.got, [avl(1)])
        self.write(rx('Taa', avl(2))[-5:])
        os.rename(os.path.join(self.logs, tee.LOG), os.path.join(self.logs, tee.LOG + '.20261229'))
        self.write(rx('Taa', avl(3)))
        t = self.tee(g.addr)
        self.drain(t)
        self.assertEqual((g.got, t.clean), ([avl(1), avl(2), avl(3)], True))

    def test_rotation_between_listing_and_reading(self):
        g = self.gateway()
        self.write(rx('Taa', LOGIN), rx('Taa', avl(1)))
        t = self.tee(g.addr)
        self.drain(t)
        self.write(rx('Taa', avl(2)))
        stale, live = t.source.files(), t.source.files
        log = os.path.join(self.logs, tee.LOG)
        os.rename(log, log + '.20261229')
        self.write('x' * 5000 + '\n', rx('Taa', avl(3)))
        t.source.files = lambda: stale
        self.assertTrue(t.step())
        t.source.files = live
        self.drain(t)
        self.assertEqual((g.got, t.clean), ([avl(1), avl(2), avl(3)], True))

    def test_bad_frames_do_not_block(self):
        g = self.gateway()
        bad = avl(1)[:-1] + b'\x00'
        self.write(rx('Tdd', avl(1)), rx('Tee', b'\x00\x0f000000000000033'), rx('Tee', avl(1)), rx('Taa', LOGIN), rx('Taa', bad), rx('Taa', avl(2)))
        t = self.tee(g.addr)
        self.drain(t)
        self.assertEqual(g.got, [avl(2)])
        self.assertEqual((t.n['нэвтрэлтгүй'], t.n['татгалзсан'], t.n['эвдэрсэн'], t.clean), (1, 1, 1, False))
        self.assertNotIn('000000000000033', ' '.join(self.out))

    def test_lost_log_is_reported(self):
        g = self.gateway()
        self.write(rx('Taa', LOGIN), rx('Taa', avl(1)))
        self.drain(self.tee(g.addr))
        self.write('x\n', name='keep-inode-busy')
        with open(os.path.join(self.logs, tee.LOG), 'w') as f:
            f.write(rx('Tbb', LOGIN))
        t = self.tee(g.addr)
        self.drain(t)
        self.assertEqual((t.n['лог алдагдсан'], t.clean), (1, False))


if __name__ == '__main__':
    unittest.main()

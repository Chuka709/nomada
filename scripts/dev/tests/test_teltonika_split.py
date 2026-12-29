"""teltonika-split: хоёр серверийн баталгаа, тасалдал, бүртгэлгүй төхөөрөмж, команд. IMEI бүгд хиймэл."""
import asyncio, contextlib, importlib.util, io, os, unittest

PATH = os.path.join(os.path.dirname(__file__), '..', 'teltonika-split.py')
spec = importlib.util.spec_from_file_location('teltonika_split', PATH)
split = importlib.util.module_from_spec(spec)
spec.loader.exec_module(split)

LOGIN = b'\x00\x0f000000000000017'


def frame(codec, n):
    data = bytes([codec, n, 1, 2, 3, n])
    return bytes(4) + len(data).to_bytes(4, 'big') + data + bytes(4)


class Server:
    def __init__(self, known=True, ack=None, command=None):
        self.known, self.ack, self.command, self.got = known, ack, command, []

    async def start(self):
        self.srv = await asyncio.start_server(self.serve, '127.0.0.1', 0)
        return self.srv.sockets[0].getsockname()

    async def serve(self, r, w):
        try:
            await r.readexactly(17)
            w.write(b'\x01' if self.known else b'\x00')
            while self.known:
                raw, f = await split.read_frame(r)
                self.got.append(raw)
                if f and f[8] not in split.NO_ACK_CODECS:
                    if self.ack == 'close':
                        break
                    w.write((f[9] if self.ack is None else self.ack).to_bytes(4, 'big'))
                    if self.command:
                        w.write(self.command)
        except (asyncio.IncompleteReadError, OSError):
            pass
        finally:
            w.close()


class SplitTest(unittest.TestCase):
    def play(self, nomada, other, *sends, down=False, give_up=1800):
        """Төхөөрөмж: нэвтэрч, фреймүүдийг илгээгээд ирсэн бүх байтыг буцаана."""
        async def go():
            a, b = await nomada.start(), await other.start()
            if down:
                nomada.srv.close()
                await nomada.srv.wait_closed()
            s = split.Splitter(a, b, timeout=2, give_up=give_up)
            srv = await asyncio.start_server(s.handle, '127.0.0.1', 0)
            r, w = await asyncio.open_connection(*srv.sockets[0].getsockname())
            w.write(LOGIN)
            out = b''
            for data in (b'', *sends):
                w.write(data)
                with contextlib.suppress(asyncio.TimeoutError):
                    out += await asyncio.wait_for(r.read(4096), 0.4)
            w.close()
            await asyncio.sleep(0.1)
            srv.close()
            return out
        self.log = io.StringIO()
        with contextlib.redirect_stdout(self.log):
            return asyncio.run(go())

    def test_both_get_same_bytes_and_device_gets_one_ack(self):
        a, b = Server(), Server()
        self.assertEqual(self.play(a, b, b'\xff' + frame(8, 3), frame(0x8E, 2)), b'\x01\0\0\0\x03\0\0\0\x02')
        self.assertEqual(a.got, [b'\xff', frame(8, 3), frame(0x8E, 2)])
        self.assertEqual(a.got, b.got)
        self.assertNotIn('000000000000017', self.log.getvalue())

    def test_no_ack_when_either_side_fails(self):
        for a, b in ((Server(ack='close'), Server()), (Server(), Server(ack='close')), (Server(ack=1), Server()), (Server(ack=0), Server())):
            self.assertEqual(self.play(a, b, frame(8, 3), b''), b'\x01')

    def test_nomada_down_keeps_records_on_device(self):
        b = Server()
        self.assertEqual(self.play(Server(), b, frame(8, 3), down=True), b'')
        self.assertEqual(b.got, [])

    def test_long_outage_lets_other_continue(self):
        b = Server()
        self.assertEqual(self.play(Server(), b, frame(8, 3), down=True, give_up=0), b'\x01\0\0\0\x03')
        self.assertEqual(b.got, [frame(8, 3)])
        self.assertIn('nomada алгассан', self.log.getvalue())

    def test_silent_nomada_is_skipped_then_retried(self):
        async def go():
            a, b = Server(ack='close'), Server()
            s = split.Splitter(await a.start(), await b.start(), timeout=1, give_up=0)
            srv = await asyncio.start_server(s.handle, '127.0.0.1', 0)

            async def device():
                r, w = await asyncio.open_connection(*srv.sockets[0].getsockname())
                w.write(LOGIN + frame(8, 3))
                out = b''
                with contextlib.suppress(asyncio.TimeoutError):
                    while len(out) < 5:
                        part = await asyncio.wait_for(r.read(9), 0.5)
                        if not part:
                            break
                        out += part
                w.close()
                await asyncio.sleep(0.1)
                return out
            first, second = await device(), await device()
            a.ack = None  # Nomada сэргэсэн, дахин оролдох хугацаа болоогүй ч холболт ердийнхөөрөө.
            third = await device()
            srv.close()
            return first, second, third, len(a.got), s.failing_since
        with contextlib.redirect_stdout(io.StringIO()):
            first, second, third, got, failing = asyncio.run(go())
        self.assertEqual((first, second, third), (b'\x01', b'\x01\0\0\0\x03', b'\x01\0\0\0\x03'))
        self.assertEqual((got, failing), (2, None))

    def test_unregistered_goes_to_other_only(self):
        a, b = Server(known=False), Server()
        self.assertEqual(self.play(a, b, frame(8, 3)), b'\x01\0\0\0\x03')
        self.assertEqual((a.got, b.got), ([], [frame(8, 3)]))

    def test_command_answer_returns_to_sender_only(self):
        a, b = Server(command=frame(0x0C, 1)), Server()
        out = self.play(a, b, frame(8, 1), frame(0x0C, 1))
        self.assertIn(frame(0x0C, 1), out)
        self.assertIn(b'\0\0\0\x01', out)
        self.assertEqual((a.got, b.got), ([frame(8, 1), frame(0x0C, 1)], [frame(8, 1)]))

    def test_port_scanner_never_reaches_servers(self):
        async def go():
            s = split.Splitter(('127.0.0.1', 1), ('127.0.0.1', 1))
            srv = await asyncio.start_server(s.handle, '127.0.0.1', 0)
            r, w = await asyncio.open_connection(*srv.sockets[0].getsockname())
            w.write(b'GET / HTTP/1.1\r\n\r\n')
            with contextlib.suppress(ConnectionError):
                self.assertEqual(await asyncio.wait_for(r.read(), 2), b'')
            srv.close()
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            asyncio.run(go())
        self.assertEqual(log.getvalue(), '')


if __name__ == '__main__':
    unittest.main()

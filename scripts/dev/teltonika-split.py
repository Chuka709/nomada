#!/usr/bin/env python3
"""Бодит GPS-ийн туршилт: Teltonika төхөөрөмжийн нэг холболтыг Nomada, Traccar хоёрт зэрэг өгнө.

Төхөөрөмж → энэ програм (5027) → Nomada gateway + ажиллаж буй Traccar. Төхөөрөмж, router-ийн тохиргоо өөрчлөгдөхгүй.
Хоёр сервер ижил тооны бичлэг баталгаажуулсны дараа л төхөөрөмжид баталгаа буцаана; эс бөгөөс холболтыг хааж, төхөөрөмж
санах ойгоосоо дахин илгээнэ. Nomada --give-up хугацаанаас удаан хариугүй бол Traccar-ийг зогсоохгүйн тулд түр зөвхөн
түүн рүү дамжуулна (лог: «nomada алгассан» — энэ үеийн цэг Nomada-д орохгүй). Nomada-д бүртгэлгүй төхөөрөмжийг зөвхөн Traccar руу дамжуулна.
Төлөвлөгөө: docs/phases/phase-1-rollout.md, А-2.

Хэрэглээ: teltonika-split.py --nomada=HOST:PORT --other=HOST:PORT [--listen=0.0.0.0:5027]
Лог: нэг мөр нэг үйл явдал, JSON; IMEI-ийн сүүлийн 4 орон л бичигдэнэ.
"""
import argparse, asyncio, json, signal, time

MAX_FRAME = 64 * 1024
RETRY_AFTER = 300  # сек
# Команд, мессежийн хариу: сервер баталгаа буцаадаггүй.
NO_ACK_CODECS = {0x0C, 0x0D, 0x0E, 0x0F}


def log(event, **kw):
    now = time.time()
    at = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(now)) + f'.{int(now % 1 * 1000):03d}Z'
    print(json.dumps({'at': at, 'event': event, **kw}, ensure_ascii=False), flush=True)


class Upstream:
    """Нэг сервер рүү чиглэсэн холболт. Баталгаа ба командыг нэг урсгалаас ялгана."""

    def __init__(self, name, reader, writer):
        self.name, self.reader, self.writer = name, reader, writer
        self.acks = asyncio.Queue()

    @classmethod
    async def open(cls, name, addr, login, timeout):
        """(холболт, зөвшөөрсөн эсэх)"""
        reader, writer = await asyncio.wait_for(asyncio.open_connection(*addr), timeout)
        try:
            writer.write(login)
            await writer.drain()
            answer = await asyncio.wait_for(reader.read(1), timeout)
        except BaseException:
            writer.close()
            raise
        # Бүртгэлгүй бол Nomada 0x00 буцаана эсвэл хаана.
        return cls(name, reader, writer), answer == b'\x01'

    async def pump(self, on_command):
        """Серверээс ирснийг уншина. Холболт хаагдвал дуусна."""
        while True:
            head = await self.reader.readexactly(4)
            if head != b'\0\0\0\0':
                self.acks.put_nowait(int.from_bytes(head, 'big'))
                continue
            # 0 бичлэгийн баталгаа эсвэл командын фреймийн эхлэл: команд бол үргэлжлэл нь хамт ирнэ.
            try:
                size = await asyncio.wait_for(self.reader.readexactly(4), 1)
            except asyncio.TimeoutError:
                self.acks.put_nowait(0)
                continue
            n = int.from_bytes(size, 'big')
            if n > MAX_FRAME:
                raise ValueError(f'{self.name}: командын урт {n}')
            await on_command(self, head + size + await self.reader.readexactly(n + 4))

    def close(self):
        self.writer.close()


async def read_frame(reader):
    """(дамжуулах байт, фрейм). Keepalive (0xFF) бол фрейм нь None."""
    first = await reader.readexactly(1)
    if first == b'\xff':
        return first, None
    head = first + await reader.readexactly(7)
    size = int.from_bytes(head[4:], 'big')
    if head[:4] != b'\0\0\0\0' or not 0 < size <= MAX_FRAME:
        raise ValueError('фреймийн эхлэл буруу')
    frame = head + await reader.readexactly(size + 4)
    return frame, frame


class Splitter:
    def __init__(self, nomada, other, timeout=20, idle=900, give_up=1800):
        self.nomada, self.other, self.timeout, self.idle, self.give_up = nomada, other, timeout, idle, give_up
        self.failing_since = None

    def nomada_failed(self):
        """Nomada эхний алдаанаас хойш --give-up хугацаанд нэг ч удаа баталгаажуулаагүй эсэх."""
        now = time.monotonic()
        self.failing_since = self.failing_since or now
        return now - self.failing_since >= self.give_up

    def blame(self, up):
        if up.name == 'nomada':
            self.nomada_failed()

    async def handle(self, reader, writer):
        ups, tasks, who, reason = [], [], None, 'төхөөрөмж хаасан'
        started, frames, records = time.monotonic(), 0, 0
        try:
            size = await asyncio.wait_for(reader.readexactly(2), self.timeout)
            if size != b'\x00\x0f':
                return  # Teltonika биш: порт хайгч.
            imei = await asyncio.wait_for(reader.readexactly(15), self.timeout)
            if not imei.isdigit():
                return
            who = f'…{imei[-4:].decode()}'
            login = size + imei

            opened = await asyncio.gather(
                Upstream.open('nomada', self.nomada, login, self.timeout),
                Upstream.open('traccar', self.other, login, self.timeout),
                return_exceptions=True)
            refused = isinstance(opened[0], BaseException)
            # Холбогдоод баталгаа өгөхгүй байсан ч (Kafka унасан) удаан бол мөн адил алгасна.
            if (refused or self.failing_since is not None) and self.nomada_failed():
                log('nomada алгассан', device=who, reason=str(opened[0]) if refused else 'баталгаа өгөхгүй байна')
                if not refused:
                    opened[0][0].close()
                    self.failing_since += RETRY_AFTER  # Энэ хугацааны дараа Nomada-г дахин оролдоно.
                opened[0] = None, False
            ups = [o[0] for o in opened if not isinstance(o, BaseException) and o[0]]
            for name, o in zip(('nomada', 'traccar'), opened):
                if isinstance(o, BaseException):
                    raise ConnectionError(f'{name} холбогдсонгүй: {o or type(o).__name__}')
            (nomada, known), (other, accepted) = opened
            if not accepted:
                writer.write(b'\x00')
                reason = 'traccar татгалзсан'
                return
            if not known:
                if nomada:
                    nomada.close()
                ups = [other]
            log('холбогдсон', device=who, nomada=known)
            writer.write(b'\x01')
            await writer.drain()

            commander, waiting = None, False

            async def on_command(up, frame):
                nonlocal commander
                commander = up
                log('команд', device=who, source=up.name)
                writer.write(frame)
                await writer.drain()

            async def uplink():
                nonlocal frames, records, waiting
                while True:
                    raw, frame = await asyncio.wait_for(read_frame(reader), self.idle)
                    ack = frame is not None and frame[8] not in NO_ACK_CODECS
                    # Командын хариуг команд өгсөн серверт л буцаана.
                    targets = ups if ack or frame is None or commander is None else [commander]
                    t = time.monotonic()
                    waiting = ack
                    for up in targets:
                        up.writer.write(raw)
                    for up in targets:
                        await asyncio.wait_for(up.writer.drain(), self.timeout)
                    if not ack:
                        continue
                    counts = []
                    for up in ups:
                        try:
                            counts.append(await asyncio.wait_for(up.acks.get(), self.timeout))
                        except asyncio.TimeoutError:
                            self.blame(up)
                            raise ConnectionError(f'{up.name} баталгаажуулсангүй') from None
                    got = dict(zip((up.name for up in ups), counts))
                    ok = all(c == frame[9] for c in counts)
                    log('фрейм', device=who, records=frame[9], ms=round((time.monotonic() - t) * 1000), ok=ok, **got)
                    if not ok:
                        if got.get('nomada', frame[9]) != frame[9]:
                            self.blame(nomada)
                        raise ConnectionError(f'{frame[9]} бичлэгээс {got} баталгаажсан')
                    if known:
                        self.failing_since = None
                    writer.write(counts[0].to_bytes(4, 'big'))
                    await writer.drain()
                    waiting = False
                    frames += 1
                    records += counts[0]

            async def guarded(up):
                try:
                    await up.pump(on_command)
                except asyncio.IncompleteReadError:
                    if waiting:
                        self.blame(up)
                    raise ConnectionError(f'{up.name} хаасан') from None

            tasks = [asyncio.ensure_future(uplink()), *(asyncio.ensure_future(guarded(up)) for up in ups)]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                t.result()
        except asyncio.IncompleteReadError:
            pass
        except asyncio.TimeoutError:
            reason = 'хугацаа хэтэрсэн'
        except (OSError, ValueError) as e:
            reason = str(e)
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            for up in ups:
                up.close()
            writer.close()
            if who:
                log('салсан', device=who, reason=reason, frames=frames, records=records,
                    seconds=round(time.monotonic() - started))


def address(text):
    host, _, port = text.rpartition(':')
    return host, int(port)


async def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--listen', type=address, default=('0.0.0.0', 5027))
    ap.add_argument('--nomada', type=address, required=True)
    ap.add_argument('--other', type=address, required=True)
    ap.add_argument('--give-up', type=float, default=1800, help='сек')
    a = ap.parse_args()
    server = await asyncio.start_server(Splitter(a.nomada, a.other, give_up=a.give_up).handle, *a.listen)
    stop = asyncio.Event()
    for s in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(s, stop.set)
    log('бэлэн', port=a.listen[1])
    await stop.wait()
    server.close()
    log('зогссон')


if __name__ == '__main__':
    asyncio.run(main())

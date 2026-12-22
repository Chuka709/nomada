"""Нэвтрэх хуудасны бөмбөрцгийг (SVG) үүсгэнэ. Ажиллуулах: python globe_svg.py countries-50m.json <гаралтын хавтас>
Эх өгөгдөл: world-atlas 2.0.2 (Natural Earth, public domain)."""
import json, math, sys, pathlib

SIZE, R = 1400, 640
LON0, LAT0 = math.radians(98), math.radians(40)

topo = json.load(open(sys.argv[1], encoding='utf8'))
sx, sy = topo['transform']['scale']
ox, oy = topo['transform']['translate']
arcs = []
for a in topo['arcs']:
    x = y = 0
    o = []
    for dx, dy in a:
        x += dx
        y += dy
        o.append((x * sx + ox, y * sy + oy))
    arcs.append(o)


def project(lon, lat):
    l, b = math.radians(lon) - LON0, math.radians(lat)
    c = math.sin(LAT0) * math.sin(b) + math.cos(LAT0) * math.cos(b) * math.cos(l)
    x = math.cos(b) * math.sin(l)
    y = math.cos(LAT0) * math.sin(b) - math.sin(LAT0) * math.cos(b) * math.cos(l)
    if c < 0:  # ар талын цэгийг ирмэг дээр буулгана
        q = math.hypot(x, y) or 1
        x, y = x / q, y / q
    return SIZE / 2 + x * R, SIZE / 2 - y * R, c


def simplify(p, eps):
    if len(p) < 3:
        return p
    keep, stack = {0, len(p) - 1}, [(0, len(p) - 1)]
    while stack:
        i, j = stack.pop()
        (ax, ay), (bx, by) = p[i], p[j]
        d = math.hypot(bx - ax, by - ay)
        best, k = eps, None
        for m in range(i + 1, j):
            px, py = p[m]
            e = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / d if d > 1e-6 else math.hypot(px - ax, py - ay)
            if e > best:
                best, k = e, m
        if k is not None:
            keep.add(k)
            stack += [(i, k), (k, j)]
    return [p[i] for i in sorted(keep)]


def d(points):
    """Харьцангуй координатаар бичиж файлыг багасгана (0.1 нэгжийн нарийвчлал)."""
    q = [(round(x * 10), round(y * 10)) for x, y in points]
    f = lambda v: f'{v / 10:g}'
    s = f'M{f(q[0][0])} {f(q[0][1])}l'
    s += ' '.join(f'{f(b[0] - a[0])} {f(b[1] - a[1])}' for a, b in zip(q, q[1:]))
    return s.replace(' -', '-')


def rings(g):
    for poly in g['arcs'] if g['type'] == 'MultiPolygon' else [g['arcs']]:
        for r in poly:
            o = []
            for i in r:
                a = arcs[i] if i >= 0 else arcs[~i][::-1]
                o += a if not o else a[1:]
            yield o


def country(g, eps):
    s = ''
    for r in rings(g):
        p = [project(*c) for c in r]
        if all(c < 0 for *_, c in p):
            continue
        xy = [(x, y) for x, y, _ in p]
        area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(xy, xy[1:]))) / 2
        if area < 5:
            continue
        # Цагирагийн эхлэл, төгсгөл нэг цэг тул хоёр хувааж хялбаршуулна.
        h = len(xy) // 2
        xy = simplify(xy[: h + 1], eps)[:-1] + simplify(xy[h:], eps)
        if len(xy) > 3:
            s += d(xy[:-1]) + 'z'
    return s


geo = topo['objects']['countries']['geometries']
land = ''.join(country(g, 0.55) for g in geo if g.get('id') not in ('010', '496'))
mongolia = ''.join(country(g, 0.3) for g in geo if g.get('id') == '496')

grid = ''
for line in [[(lon, lat) for lat in range(-80, 81, 4)] for lon in range(-180, 180, 15)] + [
    [(lon, lat) for lon in range(-180, 181, 4)] for lat in range(-75, 76, 15)
]:
    seg = []
    for c in line + [None]:
        p = project(*c) if c else (0, 0, -1)
        if p[2] >= 0:
            seg.append(p[:2])
        else:
            if len(seg) > 1:
                grid += d(simplify(seg, 0.3))
            seg = []

UB = (106.92, 47.92)
# Газрын замын чиглэл: боомтоор дамжин гарах бодит хотууд.
ROUTES = [
    [UB, (108.3, 46.3), (110.1, 44.9), (111.9, 43.7), (113.1, 41.0), (114.9, 40.8), (116.4, 39.9), (117.7, 39.0)],
    [UB, (105.9, 49.5), (106.5, 50.35), (107.6, 51.8), (104.3, 52.3), (92.9, 56.0), (82.9, 55.0), (73.4, 55.0), (60.6, 56.8), (49.1, 55.8), (37.6, 55.75)],
    [UB, (102.8, 46.3), (96.3, 46.4), (91.6, 48.0), (91.4, 46.1), (87.6, 43.8), (80.3, 44.2), (76.9, 43.24), (69.3, 41.3)],
    [UB, (110.7, 47.3), (114.5, 48.1), (118.0, 47.5), (122.1, 46.1), (125.3, 43.9), (123.4, 41.8), (121.6, 38.9)],
]
PORTS = [(111.9, 43.7), (106.5, 50.35), (91.35, 46.1), (118.6, 47.3)]


def curve(route):
    p = [project(*c)[:2] for c in route]
    q = [p[0], *p, p[-1]]
    o = []
    for i in range(1, len(q) - 2):  # Catmull-Rom
        for k in range(8):
            t = k / 8
            o.append(tuple(0.5 * (2 * q[i][n] + (q[i + 1][n] - q[i - 1][n]) * t + (2 * q[i - 1][n] - 5 * q[i][n] + 4 * q[i + 1][n] - q[i + 2][n]) * t * t + (3 * q[i][n] - q[i - 1][n] - 3 * q[i + 1][n] + q[i + 2][n]) * t**3) for n in (0, 1)))
    return d(simplify(o + [p[-1]], 0.15))


# Шөнийн гэрэл: томоохон хотууд (уртраг, өргөрөг, том эсэх).
CITIES = '''116.4 39.9 2|121.5 31.2 2|113.3 23.1 2|114.1 22.5 2|104.1 30.7 2|106.5 29.6 2|114.3 30.6 2|108.9 34.3 2|117.2 39.1 2|123.4 41.8 1|126.6 45.8 1
125.3 43.9 1|118.8 32.1 1|120.2 30.3 1|117 36.7 1|120.4 36.1 1|113.6 34.8 1|113 28.2 1|102.7 25 1|87.6 43.8 1|103.8 36.1 1|111.7 40.8 1|109.8 40.6 0|106.3 38.5 0|101.8 36.6 0|91.1 29.7 0|119.3 26.1 1|108.4 22.8 1
121.6 25 2|127 37.55 2|129 35.2 1|125.75 39 1|139.7 35.7 2|135.5 34.7 2|136.9 35.2 1|130.4 33.6 1|141.35 43.05 1|131.9 43.1 1|135.1 48.5 0|113.5 52 0|107.6 51.8 0|104.3 52.3 1|92.9 56 1|82.9 55 1|83.8 53.3 0|73.4 55 1|60.6 56.8 1|61.4 55.2 1|56 54.7 1|50.2 53.2 1|49.1 55.8 1|44 56.3 1|37.6 55.75 2|30.3 59.9 2|44.5 48.7 0|39.7 47.2 1
76.9 43.24 1|71.4 51.2 1|74.6 42.9 0|69.3 41.3 1|68.8 38.6 0|58.4 37.95 0|73.1 49.8 0|69.2 34.5 1|73 33.7 1|74.3 31.5 2|67 24.9 2|77.2 28.6 2|72.9 19.1 2|88.4 22.6 2|77.6 13 2|80.3 13.1 1|78.5 17.4 1|72.6 23 1|80.9 26.8 1|85.3 27.7 1|90.4 23.8 2
96.2 16.8 1|100.5 13.75 2|105.8 21 1|106.7 10.8 2|104.9 11.6 0|102.6 18 0|101.7 3.1 1|103.8 1.35 1|106.8 -6.2 2|112.7 -7.3 1|121 14.6 2|51.4 35.7 2|59.6 36.3 1|51.7 32.7 1|44.4 33.3 2|46.7 24.7 1|55.3 25.2 1|49.9 40.4 1|44.8 41.7 0|44.5 40.2 0|32.9 39.9 1|29 41 2|35.5 33.9 0'''


def lights():
    s = ''
    for c in CITIES.replace('\n', '|').split('|'):
        lon, lat, z = map(float, c.split())
        x, y, depth = project(lon, lat)
        if depth > 0.12:
            r = (1.3, 2, 3)[int(z)]
            s += f'<circle cx="{x:.0f}" cy="{y:.0f}" r="{r}"/>'
    return s


THEMES = {
    'light': dict(sea='#07463f', land='#2f8a7d', edge='#0b5a50', glow='#17695e', shade='#04332d', mn='#ffffff', port='#0b6b61', lights=''),
    'dark': dict(sea='#0f2a26', land='#1f4a43', edge='#12322d', glow='#1a3f39', shade='#081412', mn='#dcebe4', port='#1d7a6d',
                 lights=f'<g fill="#f5cf7e" opacity=".85">{lights()}</g>'),
}
C = SIZE / 2
ux, uy, _ = project(*UB)
curves = [curve(r) for r in ROUTES]
ends = [project(*r[-1])[:2] for r in ROUTES]
out = pathlib.Path(sys.argv[2])
for name, t in THEMES.items():
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}">
<!-- infra/keycloak/tools/globe_svg.py үүсгэсэн. Гараар бүү зас. Эх өгөгдөл: Natural Earth (public domain). -->
<style>
.r{{stroke-dasharray:1;animation:r 1.8s cubic-bezier(.6,0,.2,1)}}
.e{{animation:e .4s 1.6s backwards}}
.p{{transform-origin:{ux:.1f}px {uy:.1f}px;animation:p 2.8s ease-out infinite}}
@keyframes r{{from{{stroke-dashoffset:1}}}}
@keyframes e{{from{{opacity:0}}}}
@keyframes p{{0%{{transform:scale(.4);opacity:.7}}80%,to{{transform:scale(1.3);opacity:0}}}}
@media (prefers-reduced-motion:reduce){{.r,.e,.p{{animation:none}}.p{{opacity:.25}}}}
</style>
<defs><radialGradient id="g"><stop offset=".88" stop-color="{t['glow']}"/><stop offset="1" stop-color="{t['glow']}" stop-opacity="0"/></radialGradient>
<radialGradient id="s" cx=".42" cy=".36" r=".66"><stop offset=".55" stop-color="{t['shade']}" stop-opacity="0"/><stop offset="1" stop-color="{t['shade']}" stop-opacity=".7"/></radialGradient></defs>
<circle cx="{C:g}" cy="{C:g}" r="{SIZE / 2:g}" fill="url(#g)"/><circle cx="{C:g}" cy="{C:g}" r="{R}" fill="{t['sea']}"/>
<path d="{land}" fill="{t['land']}" stroke="{t['edge']}" stroke-width="1" stroke-linejoin="round"/>
<path d="{grid}" fill="none" stroke="#fff" stroke-width=".8" opacity=".12"/>
<circle cx="{C:g}" cy="{C:g}" r="{R}" fill="url(#s)"/>{t['lights']}
<path d="{mongolia}" fill="{t['mn']}"/>
<g fill="none" stroke-linecap="round" stroke-linejoin="round">'''
    svg += ''.join(f'<path d="{c}" stroke="#f0a02c" stroke-width="3.4" pathLength="1" class="r"/>' for c in curves) + '</g><g class="e">'
    svg += ''.join(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5.5" fill="#fff"/>' for x, y in ends)
    svg += ''.join(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4.5" fill="#fff" stroke="{t["port"]}" stroke-width="2.2"/>' for x, y, _ in (project(*p) for p in PORTS)) + '</g>'
    svg += f'<circle class="p" cx="{ux:.1f}" cy="{uy:.1f}" r="26" fill="#f5b642"/><circle cx="{ux:.1f}" cy="{uy:.1f}" r="9" fill="#e08a1e" stroke="#fff" stroke-width="3"/></svg>\n'
    (out / f'globe-{name}.svg').write_bytes(svg.encode())
    print(name, len(svg), [round(v) for v in project(104, 47)[:2]])

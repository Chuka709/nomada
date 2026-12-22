import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// Webhook-оор дотоод сүлжээ рүү хандуулахаас (SSRF, docs/05 API7) хамгаална. Хаягийг холбогдох мөчид нь шалгаж,
// шалгасан хаяг руугаа л холбогдоно: DNS-ийн хариу дундуур нь солигдсон ч (rebinding) тойрч чадахгүй.

const V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, үүлний metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3], // multicast, нөөц, broadcast
] as const) {
  V4.addSubnet(net, bits, 'ipv4');
}
// IPv6: зөвхөн нийтийн 2000::/3, түүнээс IPv4 агуулдаг болон баримтын муж хасагдана.
const V6_PUBLIC = new BlockList();
V6_PUBLIC.addSubnet('2000::', 3, 'ipv6');
const V6 = new BlockList();
for (const [net, bits] of [
  ['2001::', 23], // Teredo, ORCHID …
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4
  ['3fff::', 20],
] as const) {
  V6.addSubnet(net, bits, 'ipv6');
}

export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !V4.check(ip, 'ipv4');
  if (family === 6) return V6_PUBLIC.check(ip, 'ipv6') && !V6.check(ip, 'ipv6');
  return false;
}
const isLoopback = (ip: string): boolean => ip === '::1' || (isIP(ip) === 4 && ip.startsWith('127.'));

export class ForbiddenAddressError extends Error {
  readonly code = 'EFORBIDDENADDRESS';
  constructor() {
    super('дотоод сүлжээний хаяг');
    this.name = 'ForbiddenAddressError';
  }
}

export interface UrlPolicy {
  /** Зөвхөн local хөгжүүлэлт, тест: loopback хаяг руу http/https. */
  allowLocal: boolean;
}

const allowed = (ip: string, p: UrlPolicy): boolean => isPublicIp(ip) || (p.allowLocal && isLoopback(ip));

/** Хаягийн алдаа, эсвэл null. DNS асуухгүй: нэрийн шалгалт холбогдох үед (`guardedLookup`). */
export function webhookUrlProblem(raw: string, p: UrlPolicy): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'url: хаяг буруу';
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = isLoopback(host) || host === 'localhost';
  if (u.protocol !== 'https:' && !(p.allowLocal && local && u.protocol === 'http:')) return 'url: https:// байх ёстой';
  if (u.username !== '' || u.password !== '') return 'url: хаягт нэр, нууц үг бичихгүй';
  if (p.allowLocal && local) return null;
  if (isIP(host) !== 0) return isPublicIp(host) ? null : 'url: дотоод сүлжээний хаяг болохгүй';
  // Цэггүй нэр (localhost, intranet) болон дотоод төгсгөлүүд.
  if (!host.includes('.') || /\.(local|localhost|internal|intranet|lan|home|corp|arpa)\.?$/i.test(host)) {
    return 'url: дотоод сүлжээний хаяг болохгүй';
  }
  return null;
}

type Resolve = (host: string, cb: (err: NodeJS.ErrnoException | null, list: LookupAddress[]) => void) => void;
const resolveAll: Resolve = (host, cb) => {
  dnsLookup(host, { all: true, order: 'verbatim' }, cb);
};

/** `https.request`-ийн `lookup`: нэг ч дотоод хаяг буцвал бүхэлд нь татгалзана. */
export function guardedLookup(p: UrlPolicy, resolve: Resolve = resolveAll): LookupFunction {
  return (host, options, cb) => {
    resolve(host, (err, list) => {
      if (err) {
        cb(err, '', 0);
        return;
      }
      const [first] = list;
      if (!first) {
        cb(new Error('хаяг олдсонгүй'), '', 0);
      } else if (!list.every((a) => allowed(a.address, p))) {
        cb(new ForbiddenAddressError(), '', 0);
      } else if (options.all) {
        cb(null, list);
      } else {
        cb(null, first.address, first.family);
      }
    });
  };
}

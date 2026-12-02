import { BlockList, isIP } from 'node:net';

/** IPv4 escrito como IPv6 ("::ffff:1.2.3.4") conta como IPv4: senão o mesmo cliente teria duas identidades. */
export const normIp = (ip: string) => (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip);

export function subnetOf(ip: string): string {
  if (isIP(ip) === 4) return `${ip.split('.').slice(0, 3).join('.')}.0/24`;
  const [l = '', r] = ip.split('%')[0]!.split('::');
  const left = l ? l.split(':') : [];
  const right = r ? r.split(':') : [];
  const full = r === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${full.slice(0, 4).map((x) => parseInt(x || '0', 16).toString(16)).join(':')}::/64`;
}

export class IpSet {
  private exact = new Set<string>();
  private nets = new BlockList();
  private hasNets = false;
  constructor(targets: string[] = []) {
    for (const t of targets) {
      const [a, b] = t.split('/');
      if (b === undefined) this.exact.add(normIp(a!));
      else {
        this.nets.addSubnet(a!, Number(b), isIP(a!) === 4 ? 'ipv4' : 'ipv6');
        this.hasNets = true;
      }
    }
  }
  has(ip: string) {
    return this.exact.has(ip) || (this.hasNets && isIP(ip) !== 0 && this.nets.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6'));
  }
}

/** Janela deslizante aproximada (dois baldes), só memória, com teto de chaves. */
export class SlidingWindow {
  private m = new Map<string, { w: number; c: number; p: number }>();
  constructor(private max = 50_000) {}
  hit(key: string, windowMs: number, now = Date.now()): number {
    const w = Math.floor(now / windowMs);
    let e = this.m.get(key);
    if (!e) {
      if (this.m.size >= this.max)
        for (const k of this.m.keys()) {
          this.m.delete(k);
          if (this.m.size < this.max * 0.9) break;
        }
      this.m.set(key, (e = { w, c: 0, p: 0 }));
    } else if (e.w !== w) {
      e.p = e.w === w - 1 ? e.c : 0;
      e.c = 0;
      e.w = w;
    }
    e.c++;
    return e.c + Math.floor(e.p * (1 - (now % windowMs) / windowMs));
  }
}

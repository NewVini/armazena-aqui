import type { CSSProperties } from 'react';

/** Ornamentos circulares da página: brilhos, anéis, anéis tracejados que giram e anéis pontilhados. */
type Kind = 'orb' | 'ring' | 'dash' | 'dots' | 'dot';
type Anim = 'float' | 'spin' | 'spin-r' | 'pulse';
interface Shape { k: Kind; s: number; l?: string; r?: string; t?: string; b?: string; o?: number; a?: Anim; d?: number }

const SETS: Record<string, Shape[]> = {
  hero: [
    { k: 'ring', s: 620, r: '-180px', t: '-220px', o: 0.5, a: 'pulse' },
    { k: 'dash', s: 460, r: '-110px', t: '-140px', o: 0.6, a: 'spin' },
    { k: 'dots', s: 320, l: '-110px', b: '-90px', o: 0.55, a: 'spin-r' },
    { k: 'dot', s: 10, l: '46%', t: '18%', o: 0.9, a: 'float' },
    { k: 'dot', s: 6, l: '8%', t: '62%', o: 0.7, a: 'float', d: 2 },
  ],
  risks: [
    { k: 'orb', s: 420, r: '-160px', t: '-120px', o: 0.35, a: 'float' },
    { k: 'ring', s: 260, l: '-120px', b: '-60px', o: 0.6 },
    { k: 'dot', s: 8, r: '22%', b: '14%', o: 0.8, a: 'float', d: 1.5 },
  ],
  how: [
    { k: 'orb', s: 620, r: '2%', t: '8%', o: 0.42, a: 'pulse' },
    { k: 'dash', s: 560, r: '4%', t: '6%', o: 0.55, a: 'spin' },
    { k: 'dots', s: 280, l: '-90px', t: '-60px', o: 0.5, a: 'spin-r' },
    { k: 'ring', s: 760, r: '-6%', t: '-2%', o: 0.35 },
  ],
  compare: [
    { k: 'ring', s: 340, r: '-140px', b: '-120px', o: 0.6, a: 'pulse' },
    { k: 'orb', s: 300, l: '-130px', t: '-80px', o: 0.3, a: 'float', d: 3 },
  ],
  calc: [
    { k: 'orb', s: 520, l: '-160px', b: '-220px', o: 0.4, a: 'pulse' },
    { k: 'dash', s: 380, r: '-120px', t: '-120px', o: 0.5, a: 'spin-r' },
    { k: 'dot', s: 9, l: '42%', t: '16%', o: 0.8, a: 'float' },
  ],
  features: [
    { k: 'dots', s: 300, r: '-90px', t: '-70px', o: 0.5, a: 'spin' },
    { k: 'ring', s: 240, l: '-110px', b: '-40px', o: 0.55 },
  ],
  security: [
    { k: 'ring', s: 560, r: '-200px', t: '-200px', o: 0.4, a: 'pulse' },
    { k: 'dash', s: 400, r: '-130px', t: '-130px', o: 0.45, a: 'spin' },
    { k: 'dots', s: 260, l: '-80px', b: '-80px', o: 0.4, a: 'spin-r' },
  ],
  pricing: [
    { k: 'orb', s: 560, l: '50%', t: '18%', o: 0.35, a: 'pulse' },
    { k: 'dash', s: 520, l: '50%', t: '14%', o: 0.45, a: 'spin' },
  ],
  faq: [
    { k: 'ring', s: 300, l: '-150px', t: '30%', o: 0.5, a: 'pulse' },
    { k: 'dot', s: 8, l: '12%', t: '20%', o: 0.8, a: 'float' },
  ],
  final: [
    { k: 'ring', s: 420, r: '-120px', t: '-200px', o: 0.5, a: 'pulse' },
    { k: 'dash', s: 300, r: '-60px', t: '-140px', o: 0.5, a: 'spin' },
    { k: 'dots', s: 220, l: '-60px', b: '-110px', o: 0.45, a: 'spin-r' },
  ],
};

export function Orbs({ set, tone }: { set: keyof typeof SETS; tone?: 'on-p' }) {
  return (
    <div className={`lp-orbs${tone ? ` ${tone}` : ''}`} aria-hidden="true">
      {SETS[set]!.map((sh, i) => (
        <i
          key={i}
          className={`o-${sh.k}${sh.a ? ` a-${sh.a}` : ''}${sh.l === '50%' ? ' cx' : ''}`}
          style={{ '--s': `${sh.s}px`, '--o': sh.o ?? 1, '--d': `${sh.d ?? 0}s`, left: sh.l, right: sh.r, top: sh.t, bottom: sh.b } as CSSProperties}
        />
      ))}
    </div>
  );
}

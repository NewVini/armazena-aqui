import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { Orbs } from './Orbs';

const STEPS: Array<[IconName, string, string]> = [
  ['shield', 'Consulte o IMEI', 'Na base nacional de aparelhos impedidos. Se houver registro de roubo, furto ou perda, a compra é bloqueada e a consulta fica guardada com protocolo.'],
  ['doc', 'Gere o contrato', 'Dados do vendedor e do aparelho entram sozinhos no contrato, com a sua marca. iPhone ou Android.'],
  ['face', 'O vendedor assina com selfie', 'Pelo celular dele, sem instalar nada. Você fica com o PDF e as provas: selfie, IP, horário e aparelho usado.'],
];
const AUTO_MS = 4200;

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * "Como funciona" em movimento. No computador, o celular fica fixo enquanto os passos rolam e cada passo
 * troca a tela e o ângulo do aparelho. No celular, os passos avançam sozinhos (e por toque).
 */
export function HowItWorks({ cta, onCta }: { cta: string; onCta?: () => void }) {
  const [active, setActive] = useState(0);
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 981px)').matches);
  const [inView, setInView] = useState(false);
  const pausedUntil = useRef(0);
  const stepRefs = useRef<Array<HTMLLIElement | null>>([]);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 981px)');
    const on = () => setDesktop(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Computador: o passo que cruza o meio da tela é o ativo.
  useEffect(() => {
    if (!desktop || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && setActive(Number((e.target as HTMLElement).dataset.step))),
      { rootMargin: '-48% 0px -48% 0px' },
    );
    stepRefs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [desktop]);

  // Celular: avança sozinho enquanto a seção está na tela.
  useEffect(() => {
    if (desktop || !inView || reducedMotion()) return;
    const t = window.setInterval(() => {
      if (Date.now() > pausedUntil.current) setActive((a) => (a + 1) % STEPS.length);
    }, AUTO_MS);
    return () => window.clearInterval(t);
  }, [desktop, inView]);

  const pick = (i: number) => {
    pausedUntil.current = Date.now() + 9000;
    setActive(i);
    if (desktop) stepRefs.current[i]?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
  };

  return (
    <section className="lp-sec lp-alt lp-how-sec" id="como-funciona" ref={sectionRef}>
      <Orbs set="how" />
      <div className="lp-in lp-how">
        <div className="lp-how-copy">
          <div className="lp-how-head" data-reveal>
            <span className="lp-kicker">Como funciona</span>
            <h2>Três passos no balcão, em poucos minutos</h2>
          </div>
          <ol className="lp-steps" style={{ '--prog': `${(active / (STEPS.length - 1)) * 100}%` } as CSSProperties}>
            {STEPS.map(([icon, t, d], i) => (
              <li key={t} ref={(el) => { stepRefs.current[i] = el; }} data-step={i} className={i === active ? 'on' : i < active ? 'done' : undefined}>
                <button type="button" className="lp-step-n" aria-label={`Ver passo ${i + 1}: ${t}`} aria-pressed={i === active} onClick={() => pick(i)}>{i < active ? <Icon name="check" /> : i + 1}</button>
                <div>
                  <h3><Icon name={icon} />{t}</h3>
                  <p>{d}</p>
                </div>
              </li>
            ))}
          </ol>
          {onCta && <button className="lp-btn primary big" style={{ marginTop: 28 }} onClick={onCta}>{cta}<Icon name="arrow" /></button>}
        </div>
        <div className="lp-how-stage">
          <Phone3D step={active} />
          {!desktop && (
            <div className="lp-dots" role="tablist" aria-label="Passos">
              {STEPS.map(([, t], i) => <button key={t} role="tab" aria-selected={i === active} aria-label={t} onClick={() => pick(i)} />)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const CHIPS: Array<[IconName, string]> = [['shield', 'IMEI sem restrição'], ['doc', 'Contrato gerado'], ['face', 'Selfie conferida']];

/** iPhone em 3D (camadas com espessura), que gira conforme o passo e inclina com o mouse. */
function Phone3D({ step }: { step: number }) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scene = sceneRef.current;
    const body = bodyRef.current;
    if (!scene || !body || reducedMotion() || !window.matchMedia('(pointer: fine)').matches) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      const r = scene.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        body.style.setProperty('--ty', `${(x * 16).toFixed(2)}deg`);
        body.style.setProperty('--tx', `${(-y * 10).toFixed(2)}deg`);
      });
    };
    const leave = () => {
      body.style.setProperty('--ty', '0deg');
      body.style.setProperty('--tx', '0deg');
    };
    scene.addEventListener('pointermove', move);
    scene.addEventListener('pointerleave', leave);
    return () => {
      scene.removeEventListener('pointermove', move);
      scene.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className="p3d-scene" ref={sceneRef} aria-hidden="true">
      <div className={`p3d s${step}`} ref={bodyRef}>
        <div className="p3d-float">
          {Array.from({ length: 14 }, (_, i) => <i key={i} className="p3d-l" style={{ transform: `translateZ(${-i - 1}px)` }} />)}
          <div className="p3d-front">
            <div className="p3d-screen">
              <span className="p3d-island" />
              <div key={step} className="scr">
                {step === 0 && <ScreenImei />}
                {step === 1 && <ScreenContract />}
                {step === 2 && <ScreenSelfie />}
              </div>
            </div>
          </div>
          <span className="p3d-glare" />
          {CHIPS.map(([icon, t], i) => (
            <span key={t} className={`p3d-chip c${i}${i === step ? ' on' : ''}`}><Icon name={icon} />{t}</span>
          ))}
        </div>
      </div>
      <span className="p3d-shadow" />
    </div>
  );
}

function ScrHead({ title }: { title: string }) {
  return <div className="scr-h"><span className="lp-mark sm">CS</span><b>{title}</b></div>;
}

function ScreenImei() {
  return (
    <>
      <ScrHead title="Consulta IMEI" />
      <div className="scr-field"><span className="scr-type">35 820347 619520 4</span><i className="scr-caret" /></div>
      <p className="scr-src">Base nacional de aparelhos impedidos</p>
      <div className="scr-bar"><i /></div>
      <div className="scr-ok r1"><span className="scr-badge"><Icon name="check" /></span><div><b>Sem restrição</b><small>Protocolo ABR-2026-41873</small></div></div>
      <dl className="scr-dl r2"><dt>Roubo</dt><dd>não consta</dd><dt>Furto</dt><dd>não consta</dd><dt>Extravio</dt><dd>não consta</dd></dl>
    </>
  );
}

/** Padrão de QR ilustrativo (21×21): módulos pseudoaleatórios fixos e os três quadrados de canto. */
const QN = 21;
const inFinder = (x: number, y: number) => (x < 8 && y < 8) || (x >= QN - 8 && y < 8) || (x < 8 && y >= QN - 8);
const QR: Array<[number, number]> = [];
for (let y = 0; y < QN; y++) for (let x = 0; x < QN; x++) {
  const r = Math.sin((x * 31 + y * 17 + 7) * 12.9898) * 43758.5453;
  if (!inFinder(x, y) && r - Math.floor(r) > 0.52) QR.push([x, y]);
}
const FINDERS: Array<[number, number]> = [[0, 0], [QN - 7, 0], [0, QN - 7]];
function ScreenContract() {
  const rows: Array<[string, string]> = [['Vendedor', 'Carlos Souza'], ['Aparelho', 'iPhone 13 · 128 GB'], ['Valor', 'R$ 2.150,00'], ['Pagamento', 'Pix']];
  return (
    <>
      <ScrHead title="Contrato de compra" />
      <p className="scr-num">CS-2026-00041</p>
      <div className="scr-doc">
        {rows.map(([k, v], i) => <div key={k} className="scr-row" style={{ '--i': i } as CSSProperties}><span>{k}</span><b>{v}</b></div>)}
        <div className="scr-lines" style={{ '--i': 4 } as CSSProperties}><i /><i /><i className="s" /></div>
      </div>
      <div className="scr-send r3">
        <svg viewBox={`0 0 ${QN} ${QN}`} className="scr-qr" shapeRendering="crispEdges">
          {QR.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />)}
          {FINDERS.map(([x, y]) => (
            <g key={`${x}-${y}`}>
              <rect x={x} y={y} width="7" height="7" />
              <rect x={x + 1} y={y + 1} width="5" height="5" fill="#fff" />
              <rect x={x + 2} y={y + 2} width="3" height="3" />
            </g>
          ))}
        </svg>
        <div><b>Pronto para assinar</b><small>Link enviado ao vendedor</small></div>
      </div>
    </>
  );
}

function ScreenSelfie() {
  return (
    <>
      <ScrHead title="Assinatura" />
      <p className="scr-hint">Olhe para a câmera</p>
      <div className="scr-cam">
        <span className="scr-ring" />
        <span className="scr-face" />
        <i className="scr-scan" />
      </div>
      <div className="scr-ok r4"><span className="scr-badge"><Icon name="check" /></span><div><b>Contrato assinado</b><small>Selfie conferida · 98,7% de semelhança</small></div></div>
      <p className="scr-seal r5"><Icon name="lock" />IP, horário e aparelho selados</p>
    </>
  );
}

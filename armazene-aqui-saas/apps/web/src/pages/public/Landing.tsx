import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type InputHTMLAttributes } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import '@fontsource-variable/bricolage-grotesque';
import '../../styles/landing.css';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { brl, digits, isValidCnpj, maskCnpj, maskPhone, onColor } from '../../lib/format';
import { Icon, type IconName } from '../../components/Icon';

type PlanId = 'ESSENCIAL' | 'PRO' | 'REDE';
interface Plan { id: PlanId; name: string; price: number; description: string; features: string[]; highlight: boolean }
interface Testimonial { name: string; role: string; text: string }
interface Site {
  showPricing: boolean;
  signupEnabled: boolean;
  trialDays: number;
  defaultPlan: PlanId;
  colors: { primary: string; dark: string; background: string };
  headline: string;
  subheadline: string;
  whatsapp?: string;
  testimonials?: Testimonial[];
  plans: Plan[];
}

const FALLBACK: Site = {
  showPricing: false,
  signupEnabled: true,
  trialDays: 14,
  defaultPlan: 'ESSENCIAL',
  colors: { primary: '#FF7A00', dark: '#0E1726', background: '#F6F7F9' },
  headline: 'Proteja sua loja em cada celular usado que você compra',
  subheadline: 'Consulte o IMEI na base nacional, gere o contrato e colete a assinatura do vendedor com selfie em poucos minutos.',
  plans: [],
};
const CACHE = 'cs-site';
const readCache = (): Site | null => {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? 'null') as Site | null;
  } catch {
    return null;
  }
};

const PAINS: Array<[IconName, string, string]> = [
  ['alert', 'Aparelho apreendido', 'Se o celular tinha registro de roubo, a polícia leva o aparelho e o dinheiro que você pagou não volta.'],
  ['doc', 'Processo por receptação', 'Comprar aparelho de origem ilícita, mesmo sem saber, pode virar processo pelo art. 180 do Código Penal. Sem documentos, fica difícil mostrar que a loja agiu de boa-fé.'],
  ['users', 'Vendedor que some', 'Sem contrato assinado, é a palavra dele contra a sua. Foto do RG no WhatsApp e recibo de papel não provam quem vendeu.'],
];
const STEPS: Array<[IconName, string, string]> = [
  ['shield', 'Consulte o IMEI', 'Na base nacional de aparelhos impedidos. Se houver registro de roubo, furto ou perda, a compra é bloqueada e a consulta fica guardada com protocolo.'],
  ['doc', 'Gere o contrato', 'Dados do vendedor e do aparelho entram sozinhos no contrato, com a sua marca. iPhone ou Android.'],
  ['face', 'O vendedor assina com selfie', 'Pelo celular dele, sem instalar nada. Você fica com o PDF e as provas: selfie, IP, horário e aparelho usado.'],
];
const COMPARE: Array<[string, string]> = [
  ['Foto do RG mandada no WhatsApp', 'Dados do vendedor cifrados e guardados com a compra'],
  ['Recibo de papel ou nada', 'Contrato com cláusulas de procedência, em PDF'],
  ['"Confia, não é roubado"', 'IMEI consultado na base nacional, com protocolo'],
  ['Nenhuma prova de quem vendeu', 'Selfie, IP, horário e aparelho selados no contrato'],
  ['Estoque no caderno ou na planilha', 'Cada aparelho com IMEI, condição e situação'],
];
const FEATURES: Array<[IconName, string, string]> = [
  ['phone', 'Estoque organizado', 'Cada aparelho com IMEI, condição, bateria e situação: em análise, em estoque ou vendido.'],
  ['users', 'Histórico de vendedores', 'Quem já vendeu para a loja volta com os dados preenchidos ao digitar o CPF.'],
  ['tag', 'Tabela de preços', 'Valor sugerido por modelo, capacidade, condição e bateria. Edite e acrescente aparelhos.'],
  ['wallet', 'Pagamento do jeito real', 'Pix, cartão, dinheiro, troca ou crédito na loja, inclusive dividido em mais de uma forma.'],
  ['key', 'Equipe com permissões', 'Proprietário, gerente e atendente, cada um vendo só o que precisa.'],
  ['palette', 'Com a sua marca', 'Logo e cores da loja no painel, no contrato e na tela que o vendedor vê.'],
];
const SECURITY: Array<[IconName, string, string]> = [
  ['lock', 'Criptografia AES-256', 'CPF, RG, telefone, endereço e selfies são cifrados antes de serem gravados.'],
  ['store', 'Cada loja isolada', 'O próprio banco de dados impede que uma loja veja os dados de outra.'],
  ['clock', 'Auditoria permanente', 'Todo acesso a dados sensíveis fica registrado e o registro não pode ser apagado.'],
  ['check', 'Prova da assinatura', 'IP, horário, aparelho e selfie ficam selados no contrato com código de integridade.'],
];

function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const L = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * L((n >> 16) & 255) + 0.7152 * L((n >> 8) & 255) + 0.0722 * L(n & 255);
}
const money = (n: number) => brl(n).replace(',00', '');

export default function Landing({ focusSignup = false }: { focusSignup?: boolean }) {
  const [site, setSite] = useState<Site>(() => readCache() ?? FALLBACK);
  const [loaded, setLoaded] = useState(false);
  const [plan, setPlan] = useState<PlanId | null>(null);
  const [formVisible, setFormVisible] = useState(true);
  const { user } = useAuth();
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<Site>('/api/public/site', { auth: false })
      .then((s) => {
        setSite(s);
        try {
          localStorage.setItem(CACHE, JSON.stringify(s));
        } catch {
          /* navegação privada */
        }
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Contrato Salvo · Contrato e consulta de IMEI para compra de celular usado';
    const meta = document.querySelector('meta[name=theme-color]');
    const prevColor = meta?.getAttribute('content');
    meta?.setAttribute('content', site.colors.dark);
    return () => {
      document.title = prevTitle;
      if (prevColor) meta?.setAttribute('content', prevColor);
    };
  }, [site.colors.dark]);

  useEffect(() => {
    if (focusSignup) formRef.current?.scrollIntoView({ block: 'start' });
  }, [focusSignup]);

  // Barra fixa de cadastro no celular: aparece quando o formulário sai da tela.
  useEffect(() => {
    const el = formRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setFormVisible(!!e?.isIntersecting), { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const vars = useMemo(() => {
    const c = site.colors;
    const lightBg = luminance(c.background) > 0.4;
    return {
      '--p': c.primary,
      '--on-p': onColor(c.primary),
      '--d': c.dark,
      '--on-d': onColor(c.dark),
      '--bg': c.background,
      '--ink': lightBg ? '#121722' : '#eef1f6',
      '--muted': lightBg ? '#5a6272' : '#a5adbb',
      '--card': lightBg ? '#ffffff' : `color-mix(in srgb, ${c.background} 88%, #ffffff)`,
    } as CSSProperties;
  }, [site.colors]);

  const goSignup = (p?: PlanId) => {
    if (p) setPlan(p);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => formRef.current?.querySelector<HTMLInputElement>('input:not([tabindex="-1"])')?.focus({ preventScroll: true }), 450);
  };

  const pricing = site.showPricing && site.plans.length > 0;
  const price = pricing ? Math.min(...site.plans.map((p) => p.price)) : null;
  const trial = site.trialDays > 0 ? site.trialDays : 0;
  const testimonials = site.testimonials ?? [];
  const wa = site.whatsapp ? `https://wa.me/55${site.whatsapp}?text=${encodeURIComponent('Olá! Quero saber mais sobre o Contrato Salvo.')}` : null;
  const cta = trial ? `Testar ${trial} dias grátis` : 'Criar conta';
  const canSignup = site.signupEnabled && !user;

  return (
    <div className="lp" style={vars}>
      <header className="lp-nav">
        <div className="lp-in lp-nav-in">
          <Link to="/" className="lp-logo" aria-label="Contrato Salvo, início"><span className="lp-mark">CS</span>Contrato Salvo</Link>
          <nav className="lp-links" aria-label="Seções">
            <a href="#riscos">Riscos</a>
            <a href="#como-funciona">Como funciona</a>
            {pricing && <a href="#planos">Preço</a>}
            <a href="#duvidas">Dúvidas</a>
          </nav>
          <div className="lp-nav-cta">
            {user ? <Link className="lp-btn ghost" to="/">Ir para o painel</Link> : <Link className="lp-btn ghost" to="/login">Entrar</Link>}
            {canSignup && <button className="lp-btn primary sm-hide" onClick={() => goSignup()}>{cta}</button>}
          </div>
        </div>
      </header>

      <section className="lp-hero">
        <div className="lp-in lp-hero-in">
          <div className="lp-hero-copy">
            <span className="lp-eyebrow">Para lojas que compram celular usado</span>
            <h1>{site.headline}</h1>
            <p className="lp-sub">{site.subheadline}</p>
            <ul className="lp-checks">
              <li><Icon name="check" />IMEI consultado na base nacional de aparelhos impedidos</li>
              <li><Icon name="check" />Contrato assinado pelo vendedor com selfie</li>
              <li><Icon name="check" />Provas guardadas: IP, horário, aparelho e PDF</li>
            </ul>
            <div className="lp-offer">
              {price != null && <span><b>{money(price)}</b>/mês</span>}
              {trial > 0 && <span>{trial} dias grátis</span>}
              <span>Sem cartão de crédito</span>
              <span>Cancele quando quiser</span>
            </div>
          </div>
          <div className="lp-form-wrap" ref={formRef} id="cadastro">
            <SignupCard site={site} loaded={loaded} plan={plan ?? site.defaultPlan} setPlan={setPlan} />
          </div>
        </div>
        <div className="lp-in">
          <ul className="lp-trust" aria-label="Garantias">
            <li><Icon name="shield" />Base nacional de IMEI</li>
            <li><Icon name="face" />Assinatura com selfie</li>
            <li><Icon name="lock" />Dados cifrados (AES-256)</li>
            <li><Icon name="doc" />Pensado para a LGPD</li>
            <li><Icon name="phone" />iPhone e Android</li>
          </ul>
        </div>
      </section>

      <section className="lp-sec" id="riscos">
        <div className="lp-in">
          <span className="lp-kicker">O risco de toda compra</span>
          <h2>Sem documentação, o prejuízo é da loja</h2>
          <p className="lp-lead">Quem compra celular usado no balcão corre os mesmos riscos todos os dias. Basta um aparelho com problema para apagar o lucro do mês.</p>
          <div className="lp-pains">
            {PAINS.map(([icon, t, d]) => (
              <article key={t} className="lp-pain"><span className="lp-pain-ico"><Icon name={icon} /></span><h3>{t}</h3><p>{d}</p></article>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-sec lp-alt" id="como-funciona">
        <div className="lp-in lp-how">
          <div>
            <span className="lp-kicker">Como funciona</span>
            <h2>Três passos no balcão, em poucos minutos</h2>
            <ol className="lp-steps">
              {STEPS.map(([icon, t, d], i) => (
                <li key={t}>
                  <span className="lp-step-n" aria-hidden="true">{i + 1}</span>
                  <div><h3><Icon name={icon} />{t}</h3><p>{d}</p></div>
                </li>
              ))}
            </ol>
            {canSignup && <button className="lp-btn primary big" style={{ marginTop: 28 }} onClick={() => goSignup()}>{cta}<Icon name="arrow" /></button>}
          </div>
          <PhoneMock />
        </div>
      </section>

      <section className="lp-sec">
        <div className="lp-in">
          <span className="lp-kicker">Antes e depois</span>
          <h2>A diferença entre comprar e comprar com prova</h2>
          <div className="lp-compare" role="table" aria-label="Comparação">
            <div className="lp-cmp-h" role="row"><span role="columnheader">Como a maioria compra hoje</span><span role="columnheader">Com o Contrato Salvo</span></div>
            {COMPARE.map(([a, b]) => (
              <div className="lp-cmp-r" role="row" key={a}>
                <span role="cell" className="no"><Icon name="x" />{a}</span>
                <span role="cell" className="yes"><Icon name="check" />{b}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <RiskCalculator price={price} trial={trial} onCta={canSignup ? () => goSignup() : undefined} cta={cta} />

      <section className="lp-sec">
        <div className="lp-in">
          <span className="lp-kicker">No dia a dia da loja</span>
          <h2>Tudo o que entra na loja fica documentado</h2>
          <div className="lp-grid3">
            {FEATURES.map(([icon, t, d]) => (
              <article key={t} className="lp-feat"><span className="lp-ico"><Icon name={icon} /></span><h3>{t}</h3><p>{d}</p></article>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-sec lp-dark" id="seguranca">
        <div className="lp-in">
          <span className="lp-kicker">Segurança</span>
          <h2>Os dados dos seus clientes protegidos</h2>
          <p className="lp-lead">Você guarda documentos e fotos de quem vende para a loja. A plataforma foi construída para que esses dados não vazem, nem por fora nem por dentro.</p>
          <div className="lp-grid4">
            {SECURITY.map(([icon, t, d]) => (
              <article key={t} className="lp-sec-item"><Icon name={icon} /><h3>{t}</h3><p>{d}</p></article>
            ))}
          </div>
        </div>
      </section>

      {testimonials.length > 0 && (
        <section className="lp-sec">
          <div className="lp-in">
            <span className="lp-kicker">Quem usa</span>
            <h2>O que dizem os lojistas</h2>
            <div className="lp-quotes">
              {testimonials.map((t) => (
                <figure key={t.name + t.text.slice(0, 12)} className="lp-quote">
                  <blockquote>“{t.text}”</blockquote>
                  <figcaption><b>{t.name}</b>{t.role && <span>{t.role}</span>}</figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>
      )}

      {pricing && (
        <section className="lp-sec lp-alt" id="planos">
          <div className="lp-in">
            <span className="lp-kicker">Preço</span>
            <h2>{site.plans.length === 1 ? 'Um plano com tudo incluído' : 'Escolha o plano da sua loja'}</h2>
            {trial > 0 && <p className="lp-lead">{site.plans.length === 1 ? `Comece com ${trial} dias grátis. Depois, cobrança mensal sem fidelidade.` : `Todos começam com ${trial} dias grátis. Você só paga se continuar.`}</p>}
            <div className="lp-plans">
              {site.plans.map((p) => (
                <article key={p.id} className={`lp-plan${p.highlight ? ' hl' : ''}`}>
                  {p.highlight && site.plans.length > 1 && <span className="lp-tag">Mais escolhido</span>}
                  <h3>{p.name}</h3>
                  <p className="lp-plan-d">{p.description}</p>
                  <p className="lp-price"><b>{money(p.price)}</b><span>/mês</span></p>
                  {p.price > 0 && <p className="lp-perday">Menos de {money(Math.ceil((p.price / 30) * 100) / 100)} por dia</p>}
                  <ul>{p.features.map((f) => <li key={f}><Icon name="check" />{f}</li>)}</ul>
                  {canSignup && <button className={`lp-btn ${p.highlight || site.plans.length === 1 ? 'primary' : 'outline'} wide big`} onClick={() => goSignup(p.id)}>{trial ? `Testar ${trial} dias grátis` : `Começar com o ${p.name}`}</button>}
                  <p className="lp-guarantee"><Icon name="shield" />{trial ? 'Sem cartão para testar. ' : ''}Cancele quando quiser, sem multa.</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="lp-sec" id="duvidas">
        <div className="lp-in lp-faq">
          <div>
            <span className="lp-kicker">Dúvidas</span>
            <h2>Perguntas frequentes</h2>
            {wa && <a className="lp-btn outline" style={{ marginTop: 20 }} href={wa} target="_blank" rel="noopener noreferrer"><Icon name="phone" />Falar no WhatsApp</a>}
          </div>
          <div className="lp-qa">
            {trial > 0 && <details><summary>Preciso de cartão de crédito para testar?</summary><p>Não. Você usa todos os recursos por {trial} dias sem cadastrar cartão. Só assina se quiser continuar.</p></details>}
            <details><summary>Funciona para Android também?</summary><p>Sim. iPhone, Samsung, Motorola, Xiaomi e qualquer outra marca. O contrato muda a cláusula de desvinculação de conta conforme o aparelho.</p></details>
            <details><summary>Como o vendedor assina?</summary><p>Pelo celular dele. Ele lê um QR Code ou abre um link, confere o contrato e assina com uma selfie. Não precisa instalar nada.</p></details>
            <details><summary>Como é feita a consulta do IMEI?</summary><p>Na base nacional de aparelhos impedidos, mantida sob regulação da Anatel. O resultado e o protocolo ficam registrados na compra e aparecem no contrato.</p></details>
            <details><summary>O contrato serve como prova?</summary><p>Ele registra quem assinou, quando, de qual aparelho e com qual rosto, e guarda um código que mostra se o texto foi alterado depois. Isso ajuda a demonstrar a boa-fé da loja. Vale revisar o modelo de contrato com o advogado da loja.</p></details>
            <details><summary>Posso usar com a minha equipe?</summary><p>Sim. Cadastre gerentes e atendentes, cada um com o próprio login e as permissões do perfil.</p></details>
            <details><summary>Onde ficam os dados?</summary><p>Em servidores com criptografia, backup diário e acesso restrito. CPF, RG, telefone, endereço e selfies são cifrados antes de serem gravados.</p></details>
          </div>
        </div>
      </section>

      {canSignup && (
        <section className="lp-final">
          <div className="lp-in lp-final-in">
            <div>
              <h2>Sua próxima compra já pode sair documentada</h2>
              <p>{trial ? `${trial} dias grátis, sem cartão. ` : ''}Leva menos de um minuto para criar a conta.</p>
            </div>
            <button className="lp-btn on-primary big" onClick={() => goSignup()}>{cta}<Icon name="arrow" /></button>
          </div>
        </section>
      )}

      <footer className="lp-foot">
        <div className="lp-in lp-foot-in">
          <span className="lp-logo"><span className="lp-mark">CS</span>Contrato Salvo</span>
          <span>© {new Date().getFullYear()} Contrato Salvo</span>
          {wa && <a href={wa} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
          <Link to="/login">Entrar</Link>
        </div>
      </footer>

      {canSignup && !formVisible && (
        <div className="lp-sticky" role="region" aria-label="Criar conta">
          <span>{price != null ? <><b>{money(price)}</b>/mês{trial ? ` · ${trial} dias grátis` : ''}</> : trial ? <><b>{trial} dias grátis</b> · sem cartão</> : 'Crie sua conta'}</span>
          <button className="lp-btn primary" onClick={() => goSignup()}>{trial ? 'Testar grátis' : 'Criar conta'}</button>
        </div>
      )}
      {wa && <a className={`lp-wa${canSignup && !formVisible ? ' up' : ''}`} href={wa} target="_blank" rel="noopener noreferrer" aria-label="Falar no WhatsApp"><WhatsappIcon /></a>}
    </div>
  );
}

/** Quanto a loja movimenta sem documentação e quanto custa documentar cada aparelho. */
function RiskCalculator({ price, trial, onCta, cta }: { price: number | null; trial: number; onCta?: () => void; cta: string }) {
  const [qty, setQty] = useState(20);
  const [avg, setAvg] = useState(1500);
  const exposed = qty * avg;
  const perDevice = price != null && qty > 0 ? price / qty : null;
  return (
    <section className="lp-sec lp-calc-sec">
      <div className="lp-in lp-calc">
        <div>
          <span className="lp-kicker">Faça a conta</span>
          <h2>Quanto passa pelo seu balcão sem documento?</h2>
          <div className="lp-range">
            <label htmlFor="calc-qty">Aparelhos comprados por mês <b>{qty}</b></label>
            <input id="calc-qty" type="range" min={1} max={200} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
          </div>
          <div className="lp-range">
            <label htmlFor="calc-avg">Valor médio pago por aparelho <b>{money(avg)}</b></label>
            <input id="calc-avg" type="range" min={200} max={8000} step={100} value={avg} onChange={(e) => setAvg(Number(e.target.value))} />
          </div>
        </div>
        <div className="lp-calc-out" aria-live="polite">
          <div><span>Você compra por mês</span><b>{money(exposed)}</b><small>em aparelhos usados</small></div>
          <div><span>Um único aparelho apreendido</span><b>−{money(avg)}</b><small>de prejuízo, sem contar o desgaste de um processo</small></div>
          {perDevice != null && <div className="hl"><span>Documentar cada compra custa</span><b>{perDevice < 0.01 ? 'menos de R$ 0,01' : brl(perDevice)}</b><small>por aparelho, com o plano de {money(price!)}/mês</small></div>}
          {onCta && <button className="lp-btn primary wide big" onClick={onCta}>{cta}</button>}
          {trial > 0 && <p className="lp-calc-note">Teste {trial} dias sem pagar nada.</p>}
        </div>
      </div>
    </section>
  );
}

function SignupCard({ site, loaded, plan, setPlan }: { site: Site; loaded: boolean; plan: PlanId; setPlan: (p: PlanId) => void }) {
  const { login } = useAuth();
  const nav = useNavigate();
  const t0 = useRef(Date.now());
  const [step, setStep] = useState<1 | 2>(1);
  const [f, setF] = useState({ name: '', phone: '', email: '', password: '', storeName: '', cnpj: '', city: '', website: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof f, string>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const trial = site.trialDays > 0 ? site.trialDays : 0;
  const up = (k: keyof typeof f, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  if (!site.signupEnabled && loaded) {
    return (
      <div className="lp-card">
        <h2>Cadastro fechado no momento</h2>
        <p className="lp-card-sub">Estamos com as vagas preenchidas. Volte em breve.</p>
        <Link className="lp-btn outline wide" to="/login">Já tenho conta</Link>
      </div>
    );
  }

  const check1 = () => {
    const e: typeof errors = {};
    if (f.name.trim().length < 3) e.name = 'Informe seu nome';
    if (digits(f.phone).length < 10) e.phone = 'WhatsApp com DDD';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'E-mail inválido';
    if (f.password.length < 10 || !/[a-zA-Z]/.test(f.password) || !/\d/.test(f.password)) e.password = 'Mínimo de 10 caracteres, com letras e números';
    setErrors(e);
    return !Object.keys(e).length;
  };
  const check2 = () => {
    const e: typeof errors = {};
    if (f.storeName.trim().length < 3) e.storeName = 'Informe o nome da loja';
    if (!isValidCnpj(f.cnpj)) e.cnpj = 'CNPJ inválido';
    if (f.city.trim().length < 2) e.city = 'Informe a cidade';
    setErrors(e);
    return !Object.keys(e).length;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setError('');
    if (step === 1) {
      if (check1()) {
        setStep(2);
        window.setTimeout(() => document.getElementById('su-storeName')?.focus(), 50);
      }
      return;
    }
    if (!check2()) return;
    setBusy(true);
    try {
      await api('/api/public/signup', {
        auth: false,
        body: { ...f, email: f.email.trim(), plan: site.showPricing ? plan : undefined, elapsedMs: Date.now() - t0.current },
      });
      await login(f.email.trim(), f.password);
      nav('/', { replace: true, state: { welcome: true } });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Não foi possível criar a conta. Verifique sua conexão.';
      setError(msg);
      if (/e-mail/i.test(msg)) setStep(1);
      setBusy(false);
    }
  };

  const field = (k: keyof typeof f, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className={`lp-f${props.className ? ` ${props.className}` : ''}`}>
      <label htmlFor={`su-${k}`}>{label}</label>
      <input id={`su-${k}`} value={f[k]} aria-invalid={!!errors[k] || undefined} aria-describedby={errors[k] ? `su-${k}-e` : undefined} {...props} className={undefined} onChange={(e) => up(k, k === 'cnpj' ? maskCnpj(e.target.value) : k === 'phone' ? maskPhone(e.target.value) : e.target.value)} />
      {errors[k] && <span className="lp-err" id={`su-${k}-e`}>{errors[k]}</span>}
    </div>
  );

  return (
    <form className="lp-card" onSubmit={submit} noValidate>
      <div className="lp-progress" aria-label={`Passo ${step} de 2`}>
        <span className={step >= 1 ? 'on' : undefined} /><span className={step >= 2 ? 'on' : undefined} />
        <small>Passo {step} de 2</small>
      </div>
      <h2>{step === 1 ? 'Comece seu teste grátis' : 'Agora, os dados da loja'}</h2>
      <p className="lp-card-sub">{step === 1 ? `Leva menos de um minuto.${trial ? ` ${trial} dias grátis, sem cartão.` : ''}` : 'Eles aparecem no contrato como comprador. Você pode mudar depois.'}</p>
      {step === 1 ? (
        <div className="lp-fields">
          {field('name', 'Seu nome', { autoComplete: 'name', className: 'span' })}
          {field('phone', 'WhatsApp', { inputMode: 'tel', autoComplete: 'tel-national', placeholder: '(85) 99999-0000' })}
          {field('email', 'E-mail', { type: 'email', autoComplete: 'email' })}
          <div className="lp-f span">
            <label htmlFor="su-password">Crie uma senha</label>
            <div className="lp-pass">
              <input id="su-password" type={showPass ? 'text' : 'password'} autoComplete="new-password" value={f.password} aria-invalid={!!errors.password || undefined} aria-describedby="su-password-h" onChange={(e) => up('password', e.target.value)} />
              <button type="button" onClick={() => setShowPass((s) => !s)} aria-pressed={showPass}>{showPass ? 'Ocultar' : 'Mostrar'}</button>
            </div>
            <span className={errors.password ? 'lp-err' : 'lp-hint'} id="su-password-h">{errors.password ?? 'Mínimo de 10 caracteres, com letras e números.'}</span>
          </div>
        </div>
      ) : (
        <div className="lp-fields">
          {field('storeName', 'Nome da loja', { autoComplete: 'organization', placeholder: 'Ex.: iPoint Seminovos', className: 'span' })}
          {field('cnpj', 'CNPJ', { inputMode: 'numeric', placeholder: '00.000.000/0000-00' })}
          {field('city', 'Cidade/UF', { autoComplete: 'address-level2', placeholder: 'Fortaleza/CE' })}
          {site.showPricing && site.plans.length > 1 && (
            <fieldset className="lp-plan-pick span">
              <legend>Plano</legend>
              {site.plans.map((p) => (
                <label key={p.id} className={plan === p.id ? 'on' : undefined}>
                  <input type="radio" name="plan" value={p.id} checked={plan === p.id} onChange={() => setPlan(p.id)} />
                  <b>{p.name}</b><span>{money(p.price)}/mês</span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
      )}
      <div className="lp-hp" aria-hidden="true">
        <label htmlFor="su-website">Site</label>
        <input id="su-website" name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => up('website', e.target.value)} />
      </div>
      {error && <p className="lp-alert" role="alert">{error}</p>}
      <div className="lp-actions">
        {step === 2 && <button type="button" className="lp-btn outline" onClick={() => setStep(1)}>Voltar</button>}
        <button type="submit" className="lp-btn primary big grow" disabled={busy}>
          {busy ? 'Criando sua conta…' : step === 1 ? 'Continuar' : trial ? `Começar ${trial} dias grátis` : 'Criar conta'}
          {!busy && <Icon name="arrow" />}
        </button>
      </div>
      <p className="lp-legal">{trial ? 'Sem cartão de crédito. ' : ''}Ao criar a conta você concorda com o uso dos seus dados para operar a plataforma, conforme a LGPD.</p>
    </form>
  );
}

/** Tela de assinatura que o vendedor vê no celular (ilustração em HTML/CSS). */
function PhoneMock() {
  return (
    <div className="lp-phone-wrap" aria-hidden="true">
      <div className="lp-phone">
        <div className="lp-screen">
          <div className="lp-ph-top"><span className="lp-mark sm">CS</span><b>iPoint Seminovos</b></div>
          <p className="lp-ph-label">Contrato de compra</p>
          <p className="lp-ph-num">CS-2026-00041</p>
          <div className="lp-ph-doc"><i /><i /><i className="s" /><i /><i className="s" /></div>
          <dl className="lp-ph-dl"><dt>Aparelho</dt><dd>iPhone 13 · 128 GB</dd><dt>Valor</dt><dd>R$ 2.150,00</dd></dl>
          <div className="lp-ph-face"><span /></div>
          <div className="lp-ph-btn">Assinar com selfie</div>
        </div>
      </div>
      <span className="lp-chip c1"><Icon name="shield" />IMEI sem restrição</span>
      <span className="lp-chip c2"><Icon name="face" />Selfie conferida</span>
    </div>
  );
}

function WhatsappIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1c-.2.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 2.9 2.9 0 0 0-.9 2.2 5 5 0 0 0 1.1 2.7 11.4 11.4 0 0 0 4.4 3.9c1.6.7 2.3.8 3.1.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3z" />
    </svg>
  );
}

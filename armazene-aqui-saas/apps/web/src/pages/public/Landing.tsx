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
interface Site {
  showPricing: boolean;
  signupEnabled: boolean;
  trialDays: number;
  defaultPlan: PlanId;
  colors: { primary: string; dark: string; background: string };
  headline: string;
  subheadline: string;
  plans: Plan[];
}

const FALLBACK: Site = {
  showPricing: false,
  signupEnabled: true,
  trialDays: 14,
  defaultPlan: 'PRO',
  colors: { primary: '#FF7A00', dark: '#0E1726', background: '#F6F7F9' },
  headline: 'Compre iPhone usado com contrato, IMEI e selfie',
  subheadline: 'Consulte o IMEI, gere o contrato de compra e colete a assinatura do vendedor com selfie, tudo pelo celular.',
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

const STEPS: Array<[IconName, string, string]> = [
  ['shield', 'Consulte o IMEI', 'Digite o IMEI e veja na hora se o aparelho tem restrição por roubo, furto ou perda. A consulta fica registrada com protocolo.'],
  ['doc', 'Gere o contrato', 'Preencha os dados do vendedor e do aparelho. O contrato sai pronto, com a sua marca e o preço sugerido pela sua tabela.'],
  ['face', 'O vendedor assina com selfie', 'Ele recebe um link no celular, confere o contrato e assina tirando uma selfie. Você fica com o PDF e as provas da assinatura.'],
];
const FEATURES: Array<[IconName, string, string]> = [
  ['phone', 'Estoque organizado', 'Cada aparelho com IMEI, condição, bateria e situação: em análise, em estoque ou vendido.'],
  ['users', 'Histórico de vendedores', 'Quem já vendeu para a loja, quantas vezes e quais aparelhos, com busca por CPF.'],
  ['palette', 'Com a sua marca', 'Logo e cores da loja no painel, no contrato e na tela que o vendedor vê.'],
  ['key', 'Equipe com permissões', 'Proprietário, gerente e atendente, cada um vendo só o que precisa.'],
  ['chart', 'Relatórios da compra', 'Compras por mês, ticket médio, margem estimada e resultado por atendente.'],
  ['edit', 'Contrato do seu jeito', 'Edite as cláusulas e use campos automáticos como nome, CPF, IMEI e valor.'],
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

export default function Landing({ focusSignup = false }: { focusSignup?: boolean }) {
  const [site, setSite] = useState<Site>(() => readCache() ?? FALLBACK);
  const [loaded, setLoaded] = useState(false);
  const [plan, setPlan] = useState<PlanId | null>(null);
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
    document.title = 'Contrato Salvo · Compra de seminovos com contrato e selfie';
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
  return (
    <div className="lp" style={vars}>
      <header className="lp-nav">
        <div className="lp-in lp-nav-in">
          <Link to="/" className="lp-logo" aria-label="Contrato Salvo, início"><span className="lp-mark">CS</span>Contrato Salvo</Link>
          <nav className="lp-links" aria-label="Seções">
            <a href="#como-funciona">Como funciona</a>
            <a href="#seguranca">Segurança</a>
            {pricing && <a href="#planos">Planos</a>}
            <a href="#duvidas">Dúvidas</a>
          </nav>
          <div className="lp-nav-cta">
            {user ? <Link className="lp-btn ghost" to="/">Ir para o painel</Link> : <Link className="lp-btn ghost" to="/login">Entrar</Link>}
            {site.signupEnabled && !user && <button className="lp-btn primary sm-hide" onClick={() => goSignup()}>Criar conta grátis</button>}
          </div>
        </div>
      </header>

      <section className="lp-hero">
        <div className="lp-in lp-hero-in">
          <div className="lp-hero-copy">
            <span className="lp-eyebrow">Para lojas de iPhone seminovo</span>
            <h1>{site.headline}</h1>
            <p className="lp-sub">{site.subheadline}</p>
            <ul className="lp-checks">
              <li><Icon name="check" />Consulta de IMEI com protocolo</li>
              <li><Icon name="check" />Assinatura do vendedor com selfie</li>
              <li><Icon name="check" />Contrato em PDF com prova de IP e horário</li>
            </ul>
            {site.trialDays > 0 && site.signupEnabled && <p className="lp-trial">{site.trialDays} dias grátis. Sem cartão de crédito.</p>}
          </div>
          <div className="lp-form-wrap" ref={formRef} id="cadastro">
            <SignupCard site={site} loaded={loaded} plan={plan ?? site.defaultPlan} setPlan={setPlan} />
          </div>
        </div>
      </section>

      <section className="lp-sec" id="como-funciona">
        <div className="lp-in lp-how">
          <div>
            <span className="lp-kicker">Como funciona</span>
            <h2>Da consulta à assinatura em poucos minutos</h2>
            <ol className="lp-steps">
              {STEPS.map(([icon, t, d], i) => (
                <li key={t}>
                  <span className="lp-step-n" aria-hidden="true">{i + 1}</span>
                  <div><h3><Icon name={icon} />{t}</h3><p>{d}</p></div>
                </li>
              ))}
            </ol>
          </div>
          <PhoneMock />
        </div>
      </section>

      <section className="lp-sec lp-alt">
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

      {pricing && (
        <section className="lp-sec" id="planos">
          <div className="lp-in">
            <span className="lp-kicker">Planos</span>
            <h2>{site.plans.length === 1 ? 'Um plano com tudo incluído' : 'Escolha o plano da sua loja'}</h2>
            {site.trialDays > 0 && <p className="lp-lead">{site.plans.length === 1 ? `Comece com ${site.trialDays} dias grátis. Depois, cobrança mensal sem fidelidade.` : `Todos começam com ${site.trialDays} dias grátis. Você só paga se continuar.`}</p>}
            <div className="lp-plans">
              {site.plans.map((p) => (
                <article key={p.id} className={`lp-plan${p.highlight ? ' hl' : ''}`}>
                  {p.highlight && site.plans.length > 1 && <span className="lp-tag">Mais escolhido</span>}
                  <h3>{p.name}</h3>
                  <p className="lp-plan-d">{p.description}</p>
                  <p className="lp-price"><b>{brl(p.price).replace(',00', '')}</b><span>/mês</span></p>
                  <ul>{p.features.map((f) => <li key={f}><Icon name="check" />{f}</li>)}</ul>
                  {site.signupEnabled && <button className={`lp-btn ${p.highlight ? 'primary' : 'outline'} wide`} onClick={() => goSignup(p.id)}>Começar com o {p.name}</button>}
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="lp-sec lp-alt" id="duvidas">
        <div className="lp-in lp-faq">
          <div><span className="lp-kicker">Dúvidas</span><h2>Perguntas frequentes</h2></div>
          <div className="lp-qa">
            {site.trialDays > 0 && <details><summary>Preciso de cartão de crédito para testar?</summary><p>Não. Você usa por {site.trialDays} dias sem cadastrar cartão.</p></details>}
            <details><summary>Como o vendedor assina?</summary><p>Pelo celular. Ele recebe um link, lê o contrato e assina com uma selfie. Não precisa instalar nada.</p></details>
            <details><summary>O que o contrato comprova?</summary><p>Quem assinou, quando, de qual aparelho e com qual rosto. O PDF guarda um código de integridade que mostra se o texto foi alterado depois. Vale revisar o modelo de contrato com o advogado da loja.</p></details>
            <details><summary>Posso usar com a minha equipe?</summary><p>Sim. Cadastre gerentes e atendentes, cada um com o próprio login e as permissões do perfil.</p></details>
            <details><summary>Onde ficam os dados?</summary><p>Em servidores com criptografia, backup diário e acesso restrito. Dados pessoais são cifrados antes de serem gravados.</p></details>
          </div>
        </div>
      </section>

      {site.signupEnabled && !user && (
        <section className="lp-final">
          <div className="lp-in lp-final-in">
            <h2>Comece hoje a documentar cada compra</h2>
            <button className="lp-btn on-primary" onClick={() => goSignup()}>Criar conta grátis<Icon name="arrow" /></button>
          </div>
        </section>
      )}

      <footer className="lp-foot">
        <div className="lp-in lp-foot-in">
          <span className="lp-logo"><span className="lp-mark">CS</span>Contrato Salvo</span>
          <span>© {new Date().getFullYear()} Contrato Salvo</span>
          <Link to="/login">Entrar</Link>
        </div>
      </footer>
    </div>
  );
}

function SignupCard({ site, loaded, plan, setPlan }: { site: Site; loaded: boolean; plan: PlanId; setPlan: (p: PlanId) => void }) {
  const { login } = useAuth();
  const nav = useNavigate();
  const t0 = useRef(Date.now());
  const [f, setF] = useState({ storeName: '', cnpj: '', city: '', name: '', phone: '', email: '', password: '', website: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof f, string>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPass, setShowPass] = useState(false);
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

  const validate = () => {
    const e: typeof errors = {};
    if (f.storeName.trim().length < 3) e.storeName = 'Informe o nome da loja';
    if (!isValidCnpj(f.cnpj)) e.cnpj = 'CNPJ inválido';
    if (f.city.trim().length < 2) e.city = 'Informe a cidade';
    if (f.name.trim().length < 3) e.name = 'Informe seu nome';
    if (digits(f.phone).length < 10) e.phone = 'WhatsApp com DDD';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'E-mail inválido';
    if (f.password.length < 10 || !/[a-zA-Z]/.test(f.password) || !/\d/.test(f.password)) e.password = 'Mínimo de 10 caracteres, com letras e números';
    setErrors(e);
    return !Object.keys(e).length;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setError('');
    if (!validate()) return;
    setBusy(true);
    try {
      await api('/api/public/signup', {
        auth: false,
        body: { ...f, email: f.email.trim(), plan: site.showPricing ? plan : undefined, elapsedMs: Date.now() - t0.current },
      });
      await login(f.email.trim(), f.password);
      nav('/', { replace: true, state: { welcome: true } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível criar a conta. Verifique sua conexão.');
      setBusy(false);
    }
  };

  const field = (k: keyof typeof f, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className={`lp-f${props.className ? ` ${props.className}` : ''}`}>
      <label htmlFor={`su-${k}`}>{label}</label>
      <input id={`su-${k}`} value={f[k]} aria-invalid={!!errors[k] || undefined} aria-describedby={errors[k] ? `su-${k}-e` : undefined} {...props} className={undefined} onChange={(e) => up(k, props.inputMode === 'numeric' && k === 'cnpj' ? maskCnpj(e.target.value) : k === 'phone' ? maskPhone(e.target.value) : e.target.value)} />
      {errors[k] && <span className="lp-err" id={`su-${k}-e`}>{errors[k]}</span>}
    </div>
  );

  return (
    <form className="lp-card" onSubmit={submit} noValidate>
      <h2>Crie a conta da sua loja</h2>
      <p className="lp-card-sub">Leva menos de um minuto. Você já entra no painel em seguida.</p>
      <div className="lp-fields">
        {field('storeName', 'Nome da loja', { autoComplete: 'organization', placeholder: 'Ex.: iPoint Seminovos', className: 'span' })}
        {field('cnpj', 'CNPJ', { inputMode: 'numeric', placeholder: '00.000.000/0000-00' })}
        {field('city', 'Cidade/UF', { autoComplete: 'address-level2', placeholder: 'Fortaleza/CE' })}
        {field('name', 'Seu nome', { autoComplete: 'name' })}
        {field('phone', 'WhatsApp', { inputMode: 'tel', autoComplete: 'tel-national', placeholder: '(85) 99999-0000' })}
        {field('email', 'E-mail', { type: 'email', autoComplete: 'email', className: 'span' })}
        <div className="lp-f span">
          <label htmlFor="su-password">Crie uma senha</label>
          <div className="lp-pass">
            <input id="su-password" type={showPass ? 'text' : 'password'} autoComplete="new-password" value={f.password} aria-invalid={!!errors.password || undefined} aria-describedby="su-password-h" onChange={(e) => up('password', e.target.value)} />
            <button type="button" onClick={() => setShowPass((s) => !s)} aria-pressed={showPass}>{showPass ? 'Ocultar' : 'Mostrar'}</button>
          </div>
          <span className={errors.password ? 'lp-err' : 'lp-hint'} id="su-password-h">{errors.password ?? 'Mínimo de 10 caracteres, com letras e números.'}</span>
        </div>
      </div>
      {site.showPricing && site.plans.length > 1 && (
        <fieldset className="lp-plan-pick">
          <legend>Plano</legend>
          {site.plans.map((p) => (
            <label key={p.id} className={plan === p.id ? 'on' : undefined}>
              <input type="radio" name="plan" value={p.id} checked={plan === p.id} onChange={() => setPlan(p.id)} />
              <b>{p.name}</b><span>{brl(p.price).replace(',00', '')}/mês</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="lp-hp" aria-hidden="true">
        <label htmlFor="su-website">Site</label>
        <input id="su-website" name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => up('website', e.target.value)} />
      </div>
      {error && <p className="lp-alert" role="alert">{error}</p>}
      <button type="submit" className="lp-btn primary wide big" disabled={busy}>{busy ? 'Criando sua conta…' : site.trialDays > 0 ? `Começar ${site.trialDays} dias grátis` : 'Criar conta'}</button>
      <p className="lp-legal">Ao criar a conta você concorda com o uso dos seus dados para operar a plataforma, conforme a LGPD.</p>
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

import { useEffect, useState, type CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { brl, onColor } from '../../lib/format';
import { Button, Card, PageHead, SelectField, Spinner, TextArea, TextField, Toggle, useToast } from '../../components/ui';

type PlanId = 'ESSENCIAL' | 'PRO' | 'REDE';
interface Plan { id: PlanId; name: string; price: number; description: string; features: string[]; highlight: boolean; enabled: boolean }
interface Site {
  showPricing: boolean;
  signupEnabled: boolean;
  trialDays: number;
  defaultPlan: PlanId;
  colors: { primary: string; dark: string; background: string };
  headline: string;
  subheadline: string;
  whatsapp: string;
  testimonials: Array<{ name: string; role: string; text: string }>;
  plans: Plan[];
}

const COLORS: Array<[keyof Site['colors'], string, string]> = [
  ['primary', 'Cor principal', 'Botões, destaques e o selo dos planos.'],
  ['dark', 'Fundo do topo', 'Topo da página, seção de segurança e rodapé.'],
  ['background', 'Fundo da página', 'Fundo das seções claras.'],
];
const PRESETS: Array<[string, Site['colors']]> = [
  ['Laranja e grafite', { primary: '#FF7A00', dark: '#0E1726', background: '#F6F7F9' }],
  ['Azul', { primary: '#2563EB', dark: '#0B1530', background: '#F5F7FB' }],
  ['Verde', { primary: '#16A34A', dark: '#0C1F17', background: '#F4F8F5' }],
  ['Roxo', { primary: '#7C3AED', dark: '#160F2E', background: '#F7F5FC' }],
];

export default function SitePage() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-site'], queryFn: () => api<{ site: Site; signups30d: number }>('/api/admin/site') });
  const [f, setF] = useState<Site | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data) setF(q.data.site);
  }, [q.data]);

  if (!f || !q.data) return <Spinner />;
  const dirty = JSON.stringify(f) !== JSON.stringify(q.data.site);
  const colorsOk = Object.values(f.colors).every((h) => /^#[0-9a-fA-F]{6}$/.test(h));
  const set = <K extends keyof Site>(k: K, v: Site[K]) => setF({ ...f, [k]: v });
  const setPlan = (i: number, p: Partial<Plan>) => set('plans', f.plans.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const save = async () => {
    setBusy(true);
    try {
      await api('/api/admin/site', { method: 'PUT', body: { ...f, testimonials: f.testimonials.filter((t) => t.name.trim() && t.text.trim()), plans: f.plans.map((p) => ({ ...p, features: p.features.map((x) => x.trim()).filter(Boolean) })) } });
      toast('Página atualizada. Já está no ar.');
      await qc.invalidateQueries({ queryKey: ['admin-site'] });
    } catch (e) {
      toast(e instanceof ApiError ? (e.details ? 'Confira os campos: há algum valor inválido.' : e.message) : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };

  const c = f.colors;
  const preview = { '--p': c.primary, '--on-p': onColor(c.primary), '--d': c.dark, '--on-d': onColor(c.dark), '--bg': c.background } as CSSProperties;

  return (
    <>
      <PageHead
        title="Site e cadastro"
        sub={`Página de apresentação e cadastro de novas lojas. ${q.data.signups30d} loja(s) se cadastraram pelo site nos últimos 30 dias.`}
        actions={
          <>
            <a className="btn" href="/site" target="_blank" rel="noopener">Ver página</a>
            <Button variant="primary" icon="check" loading={busy} disabled={!dirty || !colorsOk} onClick={save}>{!colorsOk ? 'Cor incompleta' : dirty ? 'Salvar e publicar' : 'Salvo'}</Button>
          </>
        }
      />
      <div className="grid gm">
        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title="Cadastro">
            <Toggle label="Cadastro pelo site aberto" hint="Desligado, a página continua no ar, mas o formulário avisa que o cadastro está fechado." checked={f.signupEnabled} onChange={(v) => set('signupEnabled', v)} />
            <Toggle label="Mostrar preços" hint="Desligado, a seção de planos e a escolha de plano somem da página." checked={f.showPricing} onChange={(v) => set('showPricing', v)} />
            <div className="fgrid" style={{ marginTop: 12 }}>
              <TextField label="Dias de teste grátis" type="number" min={0} max={60} value={f.trialDays} onChange={(e) => set('trialDays', Math.max(0, Math.min(60, Number(e.target.value) || 0)))} hint="0 desliga o período de teste." />
              <SelectField label="Plano de quem não escolhe" value={f.defaultPlan} onChange={(e) => set('defaultPlan', e.target.value as PlanId)} hint="Usado quando os preços estão ocultos.">
                {f.plans.filter((p) => p.enabled).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SelectField>
            </div>
          </Card>

          <Card title="Textos do topo">
            <div className="fgrid">
              <TextField label="Título" span maxLength={120} value={f.headline} onChange={(e) => set('headline', e.target.value)} hint={`${f.headline.length}/120`} />
              <div className="field span">
                <label className="label" htmlFor="site-sub">Subtítulo</label>
                <TextArea id="site-sub" rows={3} maxLength={300} value={f.subheadline} onChange={(e) => set('subheadline', e.target.value)} />
                <div className="hint">{f.subheadline.length}/300</div>
              </div>
            </div>
          </Card>

          <Card title="Contato e depoimentos">
            <TextField label="WhatsApp de vendas" inputMode="tel" placeholder="85999990000" value={f.whatsapp} onChange={(e) => set('whatsapp', e.target.value.replace(/\D/g, '').slice(0, 13))} hint={f.whatsapp ? 'Aparece como botão flutuante e nas dúvidas da página.' : 'Vazio, o botão de WhatsApp não aparece.'} />
            <div className="sep" />
            <div className="label">Depoimentos de clientes</div>
            <p className="hint" style={{ marginTop: 0 }}>Use só depoimentos reais, com autorização do cliente. Sem depoimentos, a seção fica escondida.</p>
            {f.testimonials.map((t, i) => (
              <div key={i} className="plan-ed" style={{ marginTop: 10 }}>
                <div className="fgrid">
                  <TextField label="Nome" maxLength={60} value={t.name} onChange={(e) => set('testimonials', f.testimonials.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  <TextField label="Loja e cidade" maxLength={80} value={t.role} onChange={(e) => set('testimonials', f.testimonials.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} />
                  <div className="field span">
                    <label className="label" htmlFor={`dep-${i}`}>Depoimento</label>
                    <TextArea id={`dep-${i}`} rows={3} maxLength={280} value={t.text} onChange={(e) => set('testimonials', f.testimonials.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                  </div>
                </div>
                <Button size="sm" variant="ghost" icon="x" onClick={() => set('testimonials', f.testimonials.filter((_, j) => j !== i))}>Remover depoimento</Button>
              </div>
            ))}
            {f.testimonials.length < 6 && <Button size="sm" icon="plus" style={{ marginTop: 10 }} onClick={() => set('testimonials', [...f.testimonials, { name: '', role: '', text: '' }])}>Adicionar depoimento</Button>}
          </Card>

          <Card title="Planos" action={!f.showPricing && <span className="muted" style={{ fontSize: 13 }}>Ocultos na página</span>}>
            <div className="plans-ed">
              {f.plans.map((p, i) => (
                <div key={p.id} className="plan-ed">
                  <div className="fgrid">
                    <TextField label="Nome" value={p.name} maxLength={30} onChange={(e) => setPlan(i, { name: e.target.value })} />
                    <TextField label="Preço por mês (R$)" type="number" min={0} step="1" value={p.price} onChange={(e) => setPlan(i, { price: Math.max(0, Number(e.target.value) || 0) })} hint={brl(p.price)} />
                    <TextField label="Descrição curta" span maxLength={120} value={p.description} onChange={(e) => setPlan(i, { description: e.target.value })} />
                    <div className="field span">
                      <label className="label" htmlFor={`feat-${p.id}`}>Itens do plano (um por linha)</label>
                      <TextArea id={`feat-${p.id}`} rows={4} value={p.features.join('\n')} onChange={(e) => setPlan(i, { features: e.target.value.split('\n').slice(0, 10) })} />
                    </div>
                  </div>
                  <Toggle label="Plano ativo" hint="Desligado, o plano some da página e do cadastro." checked={p.enabled} onChange={(v) => setPlan(i, { enabled: v, ...(v ? {} : { highlight: false }) })} />
                  <Toggle label="Destacar como mais escolhido" checked={p.highlight} onChange={(v) => set('plans', f.plans.map((x, j) => ({ ...x, highlight: j === i ? v : v ? false : x.highlight })))} />
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="sticky grid" style={{ alignContent: 'start' }}>
          <Card title="Cores">
            <div className="sw" style={{ marginBottom: 14 }}>
              {PRESETS.map(([l, p]) => (
                <button key={l} className="swb" title={l} aria-label={`Combinação ${l}`} aria-pressed={p.primary === c.primary && p.dark === c.dark && p.background === c.background} style={{ background: `linear-gradient(135deg, ${p.dark} 0 50%, ${p.primary} 50% 100%)` }} onClick={() => set('colors', p)} />
              ))}
            </div>
            {COLORS.map(([k, label, hint]) => (
              <div key={k} className="color-row">
                <input type="color" aria-label={label} value={c[k]} onChange={(e) => set('colors', { ...c, [k]: e.target.value.toUpperCase() })} />
                <div style={{ flex: 1 }}><b>{label}</b><div className="hint" style={{ marginTop: 0 }}>{hint}</div></div>
                <input className="input mono hex" aria-label={`${label} em hexadecimal`} value={c[k]} maxLength={7} onChange={(e) => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && set('colors', { ...c, [k]: e.target.value.toUpperCase() })} />
              </div>
            ))}
          </Card>
          <Card title="Prévia">
            <div className="site-prev" style={preview}>
              <div className="sp-top">
                <div className="sp-nav"><span className="sp-mark">CS</span><span>Contrato Salvo</span><i /></div>
                <b className="sp-h">{f.headline || 'Título da página'}</b>
                <span className="sp-s">{f.subheadline.slice(0, 90)}{f.subheadline.length > 90 ? '…' : ''}</span>
                <span className="sp-btn">{f.signupEnabled ? (f.trialDays ? `Começar ${f.trialDays} dias grátis` : 'Criar conta') : 'Cadastro fechado'}</span>
              </div>
              <div className="sp-body">
                {f.showPricing ? f.plans.filter((p) => p.enabled).map((p) => <span key={p.id} className={p.highlight ? 'hl' : undefined}><b>{p.name}</b>{brl(p.price).replace(',00', '')}</span>) : <em>Preços ocultos</em>}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { api, ApiError } from '../lib/api';
import { useBranding } from '../lib/branding';
import { brl, CONDITION_LABEL, digits, fDateTime, isValidCpf, maskCep, maskCpf, maskPhone, PAYMENT_LABEL, storage } from '../lib/format';
import { Icon } from '../components/Icon';
import { Alert, Badge, Button, Card, Field, PageHead, SelectField, Spinner, TextArea, TextField, copyText, useToast } from '../components/ui';

/* ---------- tipos ---------- */
interface Catalog {
  models: Array<{ name: string; basePrice: number; storages: number[]; colors: string[] }>;
  storageFactors: number[];
  conditions: Record<'A' | 'B' | 'C' | 'D', { label: string; factor: number }>;
}
interface ImeiResult { id: string; imei: string; status: 'REGULAR' | 'BLOCKED' | 'INVALID' | 'UNAVAILABLE'; reason: string; protocol: string | null; model: string | null; checkedAt: string }
interface CreateResult { purchase: { id: string; code: number }; contract: { id: string; number: string; expiresAt: string }; signUrl: string }
type Cond = 'A' | 'B' | 'C' | 'D';

interface Draft {
  imei: string; check: ImeiResult | null;
  model: string; storageGb: number; color: string; batteryHealth: number; condition: Cond;
  accessories: { box: boolean; cable: boolean; invoice: boolean }; notes: string;
  price: number; priceTouched: boolean;
  seller: { cpf: string; name: string; rg: string; phone: string; email: string; cep: string; address: string; city: string };
  paymentMethod: 'PIX' | 'TRANSFER' | 'CASH';
  templateId: string; customText: string | null;
}

const STEPS = ['Aparelho', 'Vendedor', 'Contrato', 'Assinatura', 'Concluído'];

function suggest(cat: Catalog, d: Pick<Draft, 'model' | 'storageGb' | 'condition' | 'batteryHealth'>) {
  const m = cat.models.find((x) => x.name === d.model);
  if (!m) return 0;
  const si = Math.max(0, m.storages.indexOf(d.storageGb));
  let v = m.basePrice * (cat.storageFactors[si] ?? 1) * cat.conditions[d.condition].factor;
  if (d.batteryHealth < 80) v *= 0.9;
  else if (d.batteryHealth >= 95) v *= 1.04;
  return Math.round(v / 50) * 50;
}

/** Mesma regra de preenchimento do servidor, só para pré-visualizar. O texto oficial é gerado na API. */
function preview(body: string, d: Draft, company: { legalName: string; cnpj: string; address: string; city: string }) {
  const acc = [d.accessories.box && 'caixa original', d.accessories.cable && 'cabo', d.accessories.invoice && 'nota fiscal'].filter(Boolean).join(', ') || 'nenhum acessório';
  const ctx: Record<string, string> = {
    numero_contrato: '(gerado ao enviar)', data: new Date().toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }),
    loja_razao: company.legalName, loja_cnpj: company.cnpj, loja_endereco: company.address, loja_cidade: company.city,
    vendedor_nome: d.seller.name, vendedor_cpf: maskCpf(d.seller.cpf), vendedor_rg: d.seller.rg, vendedor_endereco: [d.seller.address, d.seller.city].filter(Boolean).join(', '),
    vendedor_telefone: d.seller.phone, vendedor_email: d.seller.email,
    aparelho_modelo: d.model, aparelho_capacidade: storage(d.storageGb), aparelho_cor: d.color, aparelho_imei: d.check?.imei ?? d.imei,
    aparelho_bateria: `${d.batteryHealth}%`, aparelho_condicao: CONDITION_LABEL[d.condition] ?? '', aparelho_acessorios: acc,
    valor: brl(d.price), forma_pagamento: PAYMENT_LABEL[d.paymentMethod] ?? '', status_imei: 'sem restrição', protocolo_consulta: d.check?.protocol ?? '—',
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, k: string) => ctx[k] || '________');
}

const emptyDraft = (): Draft => ({
  imei: '', check: null, model: 'iPhone 13', storageGb: 128, color: 'Meia-noite', batteryHealth: 88, condition: 'B',
  accessories: { box: false, cable: true, invoice: false }, notes: '', price: 0, priceTouched: false,
  seller: { cpf: '', name: '', rg: '', phone: '', email: '', cep: '', address: '', city: '' }, paymentMethod: 'PIX', templateId: '', customText: null,
});

export default function NewPurchase() {
  const [step, setStep] = useState(1);
  const [d, setD] = useState<Draft>(emptyDraft);
  const [created, setCreated] = useState<CreateResult | null>(null);
  const cat = useQuery({ queryKey: ['catalog'], queryFn: () => api<Catalog>('/api/catalog/models'), staleTime: 5 * 60_000 });
  const set = useCallback((patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch })), []);
  const restart = () => { setD(emptyDraft()); setCreated(null); setStep(1); };

  if (!cat.data) return <Spinner />;
  return (
    <>
      <PageHead title="Nova compra" sub="Consulta do IMEI, dados do vendedor, contrato automático e assinatura com validação facial." actions={step > 1 && step < 4 ? <Button onClick={restart}>Recomeçar</Button> : undefined} />
      <ol className="steps" style={{ listStyle: 'none', padding: 0, margin: '0 0 18px' }}>
        {STEPS.map((l, i) => (
          <li key={l} className={`step${step === i + 1 ? ' on' : step > i + 1 ? ' done' : ''}`} aria-current={step === i + 1 ? 'step' : undefined}>
            <span className="n">{step > i + 1 ? <Icon name="check" /> : i + 1}</span>{l}
          </li>
        ))}
      </ol>
      {step === 1 && <StepDevice cat={cat.data} d={d} set={set} onNext={() => setStep(2)} />}
      {step === 2 && <StepSeller d={d} set={set} onBack={() => setStep(1)} onNext={() => setStep(3)} />}
      {step === 3 && <StepContract d={d} set={set} onBack={() => setStep(2)} onCreated={(r) => { setCreated(r); setStep(4); }} />}
      {step === 4 && created && <StepSign created={created} onDone={() => setStep(5)} />}
      {step === 5 && created && (
        <Card className="auth-card" >
          <div style={{ textAlign: 'center' }}>
            <div className="okc"><Icon name="check" /></div>
            <h2 style={{ fontSize: 24 }}>Compra registrada</h2>
            <p className="muted">{d.model} {storage(d.storageGb)} de {d.seller.name} por {brl(d.price)}. Código AQ{created.purchase.code}.</p>
            <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
              <Link className="btn" to="/contratos"><Icon name="doc" />Ver contratos</Link>
              <Button variant="primary" icon="plus" onClick={restart}>Nova compra</Button>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}

/* ---------- Etapa 1: aparelho ---------- */
function StepDevice({ cat, d, set, onNext }: { cat: Catalog; d: Draft; set: (p: Partial<Draft>) => void; onNext: () => void }) {
  const toast = useToast();
  const model = cat.models.find((m) => m.name === d.model) ?? cat.models[0]!;
  const sug = suggest(cat, d);
  useEffect(() => {
    if (!d.priceTouched && d.price !== sug) set({ price: sug });
  }, [sug, d.priceTouched, d.price, set]);

  const check = useMutation({
    mutationFn: () => api<ImeiResult>('/api/imei/check', { body: { imei: d.imei } }),
    onSuccess: (r) => {
      const patch: Partial<Draft> = { check: r };
      const m = r.model ? cat.models.find((x) => x.name === r.model) : undefined;
      if (m) { Object.assign(patch, { model: m.name, storageGb: m.storages[0], color: m.colors[0] }); toast(`Modelo identificado: ${m.name}`); }
      set(patch);
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Falha na consulta', true),
  });

  const valid = d.check && d.check.imei === digits(d.imei) && d.check.status === 'REGULAR';
  const a = d.check && d.check.imei === digits(d.imei) ? d.check : null;

  return (
    <div className="grid gm">
      <Card title="Identificação do aparelho">
        <Field label="IMEI" htmlFor="imei" hint="Peça ao cliente para discar *#06#.">
          <div className="row">
            <input id="imei" className="input" inputMode="numeric" maxLength={15} autoComplete="off" placeholder="15 dígitos" value={d.imei} onChange={(e) => set({ imei: digits(e.target.value).slice(0, 15) })} onKeyDown={(e) => e.key === 'Enter' && d.imei.length === 15 && check.mutate()} />
            <Button variant="primary" icon="shield" loading={check.isPending} disabled={d.imei.length !== 15} onClick={() => check.mutate()}>Consultar IMEI</Button>
          </div>
        </Field>
        {a?.status === 'REGULAR' && <Alert tone="ok" icon="shield" title="IMEI sem restrição na base de aparelhos impedidos">Protocolo {a.protocol} · {fDateTime(a.checkedAt)}</Alert>}
        {a?.status === 'BLOCKED' && <Alert tone="bad" icon="alert" title={`IMEI com restrição: ${a.reason}`}>Não prossiga com a compra. Protocolo {a.protocol}.</Alert>}
        {a && (a.status === 'INVALID' || a.status === 'UNAVAILABLE') && <Alert tone="warn" icon="alert" title={a.reason} />}

        <div className="fgrid" style={{ marginTop: 16 }}>
          <SelectField label="Modelo" value={d.model} onChange={(e) => { const m = cat.models.find((x) => x.name === e.target.value)!; set({ model: m.name, storageGb: m.storages[0]!, color: m.colors[0]! }); }}>
            {cat.models.map((m) => <option key={m.name}>{m.name}</option>)}
          </SelectField>
          <SelectField label="Capacidade" value={d.storageGb} onChange={(e) => set({ storageGb: Number(e.target.value) })}>
            {model.storages.map((s) => <option key={s} value={s}>{storage(s)}</option>)}
          </SelectField>
          <SelectField label="Cor" value={d.color} onChange={(e) => set({ color: e.target.value })}>
            {model.colors.map((c) => <option key={c}>{c}</option>)}
          </SelectField>
          <TextField label="Saúde da bateria (%)" type="number" min={50} max={100} value={d.batteryHealth} onChange={(e) => set({ batteryHealth: Math.min(100, Number(e.target.value) || 0) })} />
          <Field label="Condição" span>
            <div className="chips" role="radiogroup" aria-label="Condição">
              {(Object.keys(cat.conditions) as Cond[]).map((k) => (
                <button key={k} type="button" className="chip" role="radio" aria-checked={d.condition === k} onClick={() => set({ condition: k })}>{cat.conditions[k].label}</button>
              ))}
            </div>
          </Field>
          <Field label="Acessórios entregues" span>
            <div className="chips">
              {([['box', 'Caixa original'], ['cable', 'Cabo'], ['invoice', 'Nota fiscal']] as const).map(([k, l]) => (
                <label key={k} className={`chip${d.accessories[k] ? ' on' : ''}`}>
                  <input type="checkbox" checked={d.accessories[k]} onChange={(e) => set({ accessories: { ...d.accessories, [k]: e.target.checked } })} />{l}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Observações técnicas" span>
            <TextArea rows={2} maxLength={500} placeholder="Ex.: tela trocada, Face ID ok, marcas na lateral" value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      </Card>

      <Card title="Avaliação" className="sticky">
        <div className="sug"><span>Valor sugerido pela tabela</span><b>{brl(sug)}</b><small>{d.model} {storage(d.storageGb)} · {CONDITION_LABEL[d.condition]} · bateria {d.batteryHealth}%</small></div>
        <TextField label="Valor da compra (R$)" type="number" min={0} step={50} value={d.price} onChange={(e) => set({ price: Number(e.target.value), priceTouched: true })} />
        <button className="link" onClick={() => set({ priceTouched: false })}>Usar valor sugerido</button>
        <div className="ck">
          <div><span className={`dot${a ? ' y' : ''}`}>{a && <Icon name="check" />}</span>IMEI consultado</div>
          <div><span className={`dot${valid ? ' y' : ''}`}>{valid && <Icon name="check" />}</span>Sem restrição de roubo, furto ou extravio</div>
        </div>
        <Button variant="primary" wide disabled={!valid || !(d.price > 0)} onClick={onNext}>Continuar <Icon name="arrow" /></Button>
        {!valid && <p className="hint">Consulte um IMEI sem restrição para continuar.</p>}
      </Card>
    </div>
  );
}

/* ---------- Etapa 2: vendedor ---------- */
function StepSeller({ d, set, onBack, onNext }: { d: Draft; set: (p: Partial<Draft>) => void; onBack: () => void; onNext: () => void }) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [known, setKnown] = useState<number | null>(null);
  const s = d.seller;
  const upd = (k: keyof Draft['seller'], v: string) => set({ seller: { ...s, [k]: v } });

  useEffect(() => {
    const cpf = digits(s.cpf);
    if (!isValidCpf(cpf)) { setKnown(null); return; }
    const ctrl = new AbortController();
    api<{ name: string; rg: string | null; phone: string; email: string | null; cep: string | null; address: string; city: string; previousPurchases: number }>(`/api/sellers/by-cpf/${cpf}`, { signal: ctrl.signal })
      .then((r) => {
        setKnown(r.previousPurchases);
        set({ seller: { cpf: s.cpf, name: r.name, rg: r.rg ?? '', phone: r.phone, email: r.email ?? '', cep: r.cep ?? '', address: r.address, city: r.city } });
        toast('Vendedor encontrado: dados preenchidos');
      })
      .catch(() => setKnown(null));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.cpf]);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!isValidCpf(s.cpf)) e.cpf = 'CPF inválido';
    if (s.name.trim().split(/\s+/).length < 2) e.name = 'Informe o nome completo';
    if (digits(s.phone).length < 10) e.phone = 'Informe um celular válido';
    if (s.email && !/^\S+@\S+\.\S+$/.test(s.email)) e.email = 'E-mail inválido';
    if (s.address.trim().length < 5) e.address = 'Informe o endereço';
    if (s.city.trim().length < 2) e.city = 'Informe a cidade';
    setErrors(e);
    return !Object.keys(e).length;
  };

  return (
    <div className="grid gm">
      <Card title="Dados do vendedor">
        <div className="fgrid">
          <TextField label="CPF" inputMode="numeric" placeholder="000.000.000-00" value={s.cpf} error={errors.cpf} onChange={(e) => upd('cpf', maskCpf(e.target.value))} />
          <TextField label="Nome completo" autoComplete="name" value={s.name} error={errors.name} onChange={(e) => upd('name', e.target.value)} />
          <TextField label="RG" value={s.rg} onChange={(e) => upd('rg', e.target.value.slice(0, 20))} />
          <TextField label="Celular (WhatsApp)" inputMode="tel" value={s.phone} error={errors.phone} onChange={(e) => upd('phone', maskPhone(e.target.value))} />
          <TextField label="E-mail" type="email" value={s.email} error={errors.email} onChange={(e) => upd('email', e.target.value)} />
          <TextField label="CEP" inputMode="numeric" value={s.cep} onChange={(e) => upd('cep', maskCep(e.target.value))} />
          <TextField label="Endereço" span value={s.address} error={errors.address} onChange={(e) => upd('address', e.target.value)} />
          <TextField label="Cidade/UF" value={s.city} error={errors.city} onChange={(e) => upd('city', e.target.value)} />
          <SelectField label="Forma de pagamento" value={d.paymentMethod} onChange={(e) => set({ paymentMethod: e.target.value as Draft['paymentMethod'] })}>
            {Object.entries(PAYMENT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </SelectField>
        </div>
        {known !== null && <Alert tone="ok" icon="users" title="Vendedor já cadastrado na base">{known} venda(s) anterior(es). Confira se os dados continuam corretos.</Alert>}
        <p className="hint">Os dados pessoais são cifrados antes de serem gravados e só aparecem completos para a equipe da loja.</p>
      </Card>
      <Card title="Resumo" className="sticky">
        <dl className="dl">
          <dt>Aparelho</dt><dd>{d.model} {storage(d.storageGb)}</dd>
          <dt>Cor</dt><dd>{d.color}</dd>
          <dt>IMEI</dt><dd className="mono">{d.check?.imei}</dd>
          <dt>Situação</dt><dd><Badge tone="ok">Regular</Badge></dd>
          <dt>Valor</dt><dd>{brl(d.price)}</dd>
        </dl>
        <div className="sep" />
        <div className="row">
          <Button icon="back" onClick={onBack}>Voltar</Button>
          <Button variant="primary" style={{ flex: 1 }} onClick={() => validate() && onNext()}>Gerar contrato <Icon name="arrow" /></Button>
        </div>
      </Card>
    </div>
  );
}

/* ---------- Etapa 3: contrato ---------- */
function StepContract({ d, set, onBack, onCreated }: { d: Draft; set: (p: Partial<Draft>) => void; onBack: () => void; onCreated: (r: CreateResult) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { company } = useBranding();
  const [editing, setEditing] = useState(false);
  const list = useQuery({ queryKey: ['templates'], queryFn: () => api<Array<{ id: string; name: string; isDefault: boolean }>>('/api/templates') });
  const templateId = d.templateId || list.data?.find((t) => t.isDefault)?.id || list.data?.[0]?.id || '';
  const tpl = useQuery({ queryKey: ['template', templateId], queryFn: () => api<{ body: string }>(`/api/templates/${templateId}`), enabled: !!templateId });
  const text = useMemo(() => d.customText ?? (tpl.data ? preview(tpl.data.body, d, company) : ''), [d, tpl.data, company]);

  const create = useMutation({
    mutationFn: () =>
      api<CreateResult>('/api/purchases', {
        body: {
          imeiCheckId: d.check!.id,
          device: { model: d.model, storageGb: d.storageGb, color: d.color, batteryHealth: d.batteryHealth, condition: d.condition, accessories: d.accessories, notes: d.notes || undefined },
          price: d.price,
          paymentMethod: d.paymentMethod,
          seller: { ...d.seller, cpf: digits(d.seller.cpf), rg: d.seller.rg || undefined, cep: d.seller.cep || undefined },
          templateId,
          customText: d.customText ?? undefined,
        },
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['contracts'] });
      toast(`Contrato ${r.contract.number} pronto para assinatura`);
      onCreated(r);
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Erro ao gerar o contrato', true),
  });

  return (
    <div className="grid gm">
      <Card title="Contrato preenchido automaticamente" action={<Button size="sm" icon="edit" onClick={() => { if (!editing && d.customText == null) set({ customText: text }); setEditing(!editing); }}>{editing ? 'Ver documento' : 'Editar este contrato'}</Button>}>
        {tpl.isLoading ? <Spinner /> : editing ? (
          <>
            <TextArea rows={26} value={text} onChange={(e) => set({ customText: e.target.value })} aria-label="Texto do contrato" />
            <p className="hint">A edição vale só para este contrato. Para mudar todos, use Modelos de contrato.</p>
          </>
        ) : <div className="paper">{text}</div>}
      </Card>
      <Card title="Envio para assinatura" className="sticky">
        <SelectField label="Modelo" value={templateId} onChange={(e) => set({ templateId: e.target.value, customText: null })}>
          {list.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </SelectField>
        <dl className="dl">
          <dt>Vendedor</dt><dd>{d.seller.name}</dd><dt>CPF</dt><dd>{d.seller.cpf}</dd><dt>Aparelho</dt><dd>{d.model}</dd><dt>Valor</dt><dd>{brl(d.price)}</dd>
        </dl>
        {d.customText != null && <p className="hint">Texto editado manualmente (fica registrado na auditoria).</p>}
        <div className="sep" />
        <p className="hint" style={{ marginTop: 0 }}>Ao gerar, o cliente lê o QR Code, revisa o contrato e assina com validação facial.</p>
        <div className="row">
          <Button icon="back" onClick={onBack}>Voltar</Button>
          <Button variant="primary" icon="qr" style={{ flex: 1 }} loading={create.isPending} disabled={!templateId} onClick={() => create.mutate()}>Gerar QR Code</Button>
        </div>
      </Card>
    </div>
  );
}

/* ---------- Etapa 4: assinatura ---------- */
function StepSign({ created, onDone }: { created: CreateResult; onDone: () => void }) {
  const toast = useToast();
  const st = useQuery({
    queryKey: ['contract', created.contract.id],
    queryFn: () => api<{ status: string; viewedAt: string | null; signedAt: string | null; faceScore: number | null }>(`/api/contracts/${created.contract.id}`),
    refetchInterval: (q) => (q.state.data?.status === 'SIGNED' ? false : 3000),
  });
  const s = st.data;
  const signed = s?.status === 'SIGNED';
  return (
    <div className="grid gm">
      <Card>
        <div className="qrbox">
          <h3>{signed ? 'Contrato assinado' : 'Peça para o cliente ler o QR Code'}</h3>
          {!signed && <QRCodeSVG value={created.signUrl} size={240} level="M" marginSize={2} />}
          {signed && <div className="okc"><Icon name="check" /></div>}
          <p className="hint" style={{ margin: 0 }}>{signed ? `Assinado em ${fDateTime(s!.signedAt!)}` : `O link expira em ${fDateTime(created.contract.expiresAt)}. Ele não fica salvo: para reenviar depois, gere um novo em Contratos.`}</p>
          {!signed && (
            <>
              <div className="linkbox mono">{created.signUrl}</div>
              <div className="row" style={{ justifyContent: 'center' }}>
                <Button size="sm" icon="copy" onClick={() => copyText(created.signUrl, toast, 'Link copiado')}>Copiar link</Button>
                <a className="btn sm" href={created.signUrl} target="_blank" rel="noreferrer noopener">Abrir neste aparelho</a>
              </div>
            </>
          )}
        </div>
      </Card>
      <Card title={`Andamento · ${created.contract.number}`}>
        <div className="ck">
          <div><span className="dot y"><Icon name="check" /></span>Contrato gerado</div>
          <div><span className={`dot${s?.viewedAt ? ' y' : ''}`}>{s?.viewedAt && <Icon name="check" />}</span>Link aberto pelo cliente</div>
          <div><span className={`dot${signed ? ' y' : ''}`}>{signed && <Icon name="check" />}</span>Validação facial e prova de vida</div>
          <div><span className={`dot${signed ? ' y' : ''}`}>{signed && <Icon name="check" />}</span>Assinatura registrada</div>
        </div>
        {signed ? (
          <>
            <dl className="dl"><dt>Similaridade facial</dt><dd>{((s?.faceScore ?? 0) * 100).toFixed(1).replace('.', ',')}%</dd></dl>
            <div className="sep" />
            <Button variant="primary" wide onClick={onDone}>Concluir compra <Icon name="arrow" /></Button>
          </>
        ) : <p className="hint">Esta tela atualiza sozinha. Você pode sair: o contrato fica em Contratos, aguardando assinatura.</p>}
      </Card>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { api, ApiError } from '../lib/api';
import { useBranding } from '../lib/branding';
import { brl, CONDITION_LABEL, digits, documentPhrase, fDateTime, isValidCpf, linkedAccount, maskCep, maskCpf, maskPhone, parseStorage, PAYMENT_LABEL, paymentsText, storage, type PaymentLine } from '../lib/format';
import { Icon } from '../components/Icon';
import { ImeiVerify, type ImeiResult } from '../components/ImeiVerify';
import { SellerDocumentsInput, type ArchivedDoc, type UploadedDoc } from '../components/SellerDocuments';
import { Alert, Badge, Button, Card, Field, PageHead, SelectField, Spinner, TextArea, TextField, copyText, useToast } from '../components/ui';

/* ---------- tipos ---------- */
interface CatalogModel { name: string; brand: string; basePrice: number; storages: number[]; colors: string[] }
interface Catalog {
  models: CatalogModel[];
  brands: string[];
  commonStorages: number[];
  storageFactors: number[];
  conditions: Record<'A' | 'B' | 'C' | 'D', { label: string; factor: number }>;
}
interface CreateResult { purchase: { id: string; code: number }; contract: { id: string; number: string; expiresAt: string }; signUrl: string }
type Cond = 'A' | 'B' | 'C' | 'D';

interface Draft {
  imei: string; check: ImeiResult | null;
  brand: string; model: string; storageText: string; color: string; batteryHealth: number; condition: Cond;
  accessories: { box: boolean; cable: boolean; invoice: boolean }; notes: string;
  price: number; priceTouched: boolean;
  payments: PaymentLine[];
  seller: { cpf: string; name: string; rg: string; phone: string; email: string; cep: string; address: string; city: string };
  documents: UploadedDoc[]; archivedDocs: ArchivedDoc[];
  entityId: string;
  templateId: string; customText: string | null;
}

const STEPS = ['Aparelho', 'Vendedor', 'Contrato', 'Assinatura', 'Concluído'];
const OTHER_BRAND = 'Outra';

const findModel = (cat: Catalog, name: string) => cat.models.find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
const storageIdx = (list: number[], gb: number) => {
  const s = [...list].sort((a, b) => a - b);
  const e = s.indexOf(gb);
  if (e >= 0) return e;
  let i = 0;
  s.forEach((x, j) => { if (x <= gb) i = j; });
  return i;
};
function suggest(cat: Catalog, d: Draft) {
  const m = findModel(cat, d.model);
  const gb = parseStorage(d.storageText);
  if (!m || !gb) return 0;
  let v = m.basePrice * (cat.storageFactors[storageIdx(m.storages, gb)] ?? 1) * cat.conditions[d.condition].factor;
  if (d.batteryHealth < 80) v *= 0.9;
  else if (d.batteryHealth >= 95) v *= 1.04;
  return Math.round(v / 50) * 50;
}
/** Com uma só forma, o valor dela acompanha o valor da compra. */
const effectivePayments = (d: Draft): PaymentLine[] => (d.payments.length === 1 ? [{ ...d.payments[0]!, amount: d.price }] : d.payments);

/** Mesma regra de preenchimento do servidor, só para pré-visualizar. O texto oficial é gerado na API. */
function preview(body: string, d: Draft, company: { legalName: string; cnpj: string; address: string; city: string }) {
  const acc = [d.accessories.box && 'caixa original', d.accessories.cable && 'cabo', d.accessories.invoice && 'nota fiscal'].filter(Boolean).join(', ') || 'nenhum acessório';
  const ctx: Record<string, string> = {
    numero_contrato: '(gerado ao enviar)', data: new Date().toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }),
    loja_razao: company.legalName, loja_cnpj: company.cnpj, loja_documento: documentPhrase(company.cnpj), loja_endereco: company.address, loja_cidade: company.city,
    vendedor_nome: d.seller.name, vendedor_cpf: maskCpf(d.seller.cpf), vendedor_rg: d.seller.rg, vendedor_endereco: [d.seller.address, d.seller.city].filter(Boolean).join(', '),
    vendedor_telefone: d.seller.phone, vendedor_email: d.seller.email,
    aparelho_marca: d.brand, aparelho_modelo: d.model, conta_vinculada: linkedAccount(d.brand),
    aparelho_capacidade: storage(parseStorage(d.storageText)), aparelho_cor: d.color, aparelho_imei: d.check?.imei ?? d.imei,
    aparelho_bateria: `${d.batteryHealth}%`, aparelho_condicao: CONDITION_LABEL[d.condition] ?? '', aparelho_acessorios: acc,
    valor: brl(d.price), forma_pagamento: paymentsText(effectivePayments(d)), status_imei: 'sem restrição', protocolo_consulta: d.check?.protocol ?? '—',
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, k: string) => ctx[k] || '________');
}

const emptyDraft = (): Draft => ({
  imei: '', check: null, brand: 'Apple', model: '', storageText: '', color: '', batteryHealth: 88, condition: 'B',
  accessories: { box: false, cable: true, invoice: false }, notes: '', price: 0, priceTouched: false,
  payments: [{ method: 'PIX', amount: 0 }],
  seller: { cpf: '', name: '', rg: '', phone: '', email: '', cep: '', address: '', city: '' }, documents: [], archivedDocs: [], entityId: '', templateId: '', customText: null,
});

export default function NewPurchase() {
  const [step, setStep] = useState(1);
  const [d, setD] = useState<Draft>(emptyDraft);
  const [created, setCreated] = useState<CreateResult | null>(null);
  const cat = useQuery({ queryKey: ['catalog'], queryFn: () => api<Catalog>('/api/catalog/models'), staleTime: 60_000 });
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
        <Card className="auth-card">
          <div style={{ textAlign: 'center' }}>
            <div className="okc"><Icon name="check" /></div>
            <h2 style={{ fontSize: 24 }}>Compra registrada</h2>
            <p className="muted">{d.model} {storage(parseStorage(d.storageText))} de {d.seller.name} por {brl(d.price)}. Código AQ{created.purchase.code}.</p>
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
  const known = findModel(cat, d.model);
  const brandList = cat.brands.filter((b) => b !== OTHER_BRAND);
  const customBrand = !brandList.includes(d.brand);
  const brandModels = cat.models.filter((m) => (customBrand ? !brandList.includes(m.brand) : m.brand === d.brand));
  const storages = known?.storages.length ? known.storages : cat.commonStorages;
  const gb = parseStorage(d.storageText);
  const sug = suggest(cat, d);
  useEffect(() => {
    if (!d.priceTouched && sug && d.price !== sug) set({ price: sug });
  }, [sug, d.priceTouched, d.price, set]);

  const pays = effectivePayments(d);
  const paid = pays.reduce((a, p) => a + (p.amount || 0), 0);
  const diff = Math.round((d.price - paid) * 100) / 100;
  const payOk = d.payments.length === 1 ? true : diff === 0 && pays.every((p) => p.amount > 0);
  const otherOk = pays.every((p) => p.method !== 'OTHER' || (p.label ?? '').trim().length >= 2);
  const imeiOk = !!d.check && d.check.imei === digits(d.imei) && d.check.status === 'REGULAR';
  const deviceOk = d.model.trim().length >= 2 && gb > 0 && d.brand.trim().length >= 2;
  const setPay = (i: number, p: Partial<PaymentLine>) => set({ payments: d.payments.map((x, j) => (j === i ? { ...x, ...p } : x)) });

  return (
    <div className="grid gm">
      <Card title="Identificação do aparelho">
        <ImeiVerify imei={d.imei} onImei={(v) => set({ imei: v })} result={d.check} onResult={(r) => set({ check: r, ...(r.model && !d.model ? { model: r.model } : {}) })} />

        <div className="fgrid" style={{ marginTop: 16 }}>
          <Field label="Marca" span>
            <div className="chips" role="radiogroup" aria-label="Marca">
              {brandList.map((b) => (
                <button key={b} type="button" className="chip" role="radio" aria-checked={d.brand === b} onClick={() => set({ brand: b, model: d.brand === b ? d.model : '', color: '' })}>{b}</button>
              ))}
              <button type="button" className="chip" role="radio" aria-checked={customBrand} onClick={() => set({ brand: customBrand ? d.brand : '', model: '', color: '' })}>Outra</button>
            </div>
          </Field>
          {customBrand && <TextField label="Nome da marca" placeholder="Ex.: Asus, LG, Nokia" maxLength={30} value={d.brand} onChange={(e) => set({ brand: e.target.value })} />}
          <Field label="Modelo" htmlFor="pm-model" hint={known ? 'Na sua tabela de preços' : d.model ? 'Fora da tabela: informe o valor da compra' : 'Digite ou escolha da lista'}>
            <input id="pm-model" className="input" list="pm-models" autoComplete="off" maxLength={80} placeholder={d.brand === 'Apple' ? 'Ex.: iPhone 13' : 'Ex.: Galaxy S23'} value={d.model}
              onChange={(e) => { const v = e.target.value; const m = findModel(cat, v); set({ model: v, ...(m ? { brand: m.brand, storageText: m.storages[0] ? storage(m.storages[0]) : d.storageText } : {}) }); }} />
            <datalist id="pm-models">{brandModels.map((m) => <option key={m.name} value={m.name} />)}</datalist>
          </Field>
          <Field label="Capacidade" htmlFor="pm-storage" hint={d.storageText && !gb ? 'Use o formato 128 GB ou 1 TB' : undefined}>
            <input id="pm-storage" className="input" list="pm-storages" autoComplete="off" placeholder="Ex.: 128 GB" value={d.storageText} aria-invalid={(!!d.storageText && !gb) || undefined} onChange={(e) => set({ storageText: e.target.value })} />
            <datalist id="pm-storages">{storages.map((s) => <option key={s} value={storage(s)} />)}</datalist>
          </Field>
          <Field label="Cor" htmlFor="pm-color">
            <input id="pm-color" className="input" list="pm-colors" autoComplete="off" maxLength={40} placeholder="Ex.: Preto" value={d.color} onChange={(e) => set({ color: e.target.value })} />
            <datalist id="pm-colors">{(known?.colors ?? []).map((c) => <option key={c} value={c} />)}</datalist>
          </Field>
          <TextField label="Saúde da bateria (%)" type="number" min={0} max={100} value={d.batteryHealth} onChange={(e) => set({ batteryHealth: Math.min(100, Number(e.target.value) || 0) })} />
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

      <Card title="Avaliação e pagamento" className="sticky">
        {sug ? (
          <div className="sug"><span>Valor sugerido pela tabela</span><b>{brl(sug)}</b><small>{d.model} {storage(gb)} · {CONDITION_LABEL[d.condition]} · bateria {d.batteryHealth}%</small></div>
        ) : (
          <p className="hint" style={{ marginTop: 0 }}>{d.model ? 'Modelo fora da sua tabela de preços: informe o valor da compra.' : 'Escolha o modelo para ver o valor sugerido.'}</p>
        )}
        <TextField label="Valor da compra (R$)" type="number" min={0} step={50} value={d.price || ''} onChange={(e) => set({ price: Number(e.target.value), priceTouched: true })} />
        {!!sug && <button className="link" onClick={() => set({ priceTouched: false })}>Usar valor sugerido</button>}

        <div className="pay">
          <div className="label" style={{ marginTop: 14 }}>Forma de pagamento</div>
          {d.payments.map((p, i) => (
            <div className="pay-row" key={i}>
              <select className="select" aria-label={`Forma de pagamento ${i + 1}`} value={p.method} onChange={(e) => setPay(i, { method: e.target.value, label: e.target.value === 'OTHER' ? p.label ?? '' : undefined })}>
                {Object.entries(PAYMENT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              {d.payments.length > 1 && <input className="input" type="number" min={0} step="0.01" aria-label={`Valor da forma ${i + 1}`} placeholder="R$" value={p.amount || ''} onChange={(e) => setPay(i, { amount: Number(e.target.value) })} />}
              {d.payments.length > 1 && <button className="x" aria-label={`Remover forma ${i + 1}`} onClick={() => set({ payments: d.payments.filter((_, j) => j !== i) })}><Icon name="x" /></button>}
              {p.method === 'OTHER' && <input className="input pay-other" placeholder="Qual? Ex.: vale, boleto" maxLength={40} aria-label="Descrição da forma de pagamento" value={p.label ?? ''} onChange={(e) => setPay(i, { label: e.target.value })} />}
            </div>
          ))}
          {d.payments.length < 6 && (
            <button className="link" onClick={() => set({ payments: d.payments.length === 1 ? [{ ...d.payments[0]!, amount: d.price }, { method: 'CASH', amount: 0 }] : [...d.payments, { method: 'CASH', amount: Math.max(0, diff) }] })}>
              + Adicionar outra forma de pagamento
            </button>
          )}
          {d.payments.length > 1 && <p className={`hint${diff ? ' err' : ''}`}>{diff > 0 ? `Falta distribuir ${brl(diff)}` : diff < 0 ? `Passou ${brl(-diff)} do valor da compra` : `Total confere: ${brl(paid)}`}</p>}
        </div>

        <div className="ck">
          <div><span className={`dot${d.check ? ' y' : ''}`}>{d.check && <Icon name="check" />}</span>IMEI consultado</div>
          <div><span className={`dot${imeiOk ? ' y' : ''}`}>{imeiOk && <Icon name="check" />}</span>Sem restrição de roubo, furto ou extravio</div>
        </div>
        <Button variant="primary" wide disabled={!imeiOk || !deviceOk || !(d.price > 0) || !payOk || !otherOk} onClick={onNext}>Continuar <Icon name="arrow" /></Button>
        {!imeiOk ? <p className="hint">Consulte um IMEI sem restrição para continuar.</p> : !deviceOk ? <p className="hint">Informe marca, modelo e capacidade.</p> : !payOk ? <p className="hint">A soma das formas de pagamento precisa bater com o valor.</p> : null}
      </Card>
    </div>
  );
}

/* ---------- Etapa 2: vendedor ---------- */
function StepSeller({ d, set, onBack, onNext }: { d: Draft; set: (p: Partial<Draft>) => void; onBack: () => void; onNext: () => void }) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [known, setKnown] = useState<number | null>(null);
  const [cepBusy, setCepBusy] = useState(false);
  const lastCep = useRef('');
  const requireDoc = useBranding().settings?.requireSellerDocument ?? false;
  const s = d.seller;
  const upd = (k: keyof Draft['seller'], v: string) => set({ seller: { ...s, [k]: v } });

  // CPF completo: busca na base da loja (todos os dados) ou no provedor de CPF, se a plataforma tiver (nome).
  useEffect(() => {
    const cpf = digits(s.cpf);
    if (!isValidCpf(cpf)) { setKnown(null); return; }
    const ctrl = new AbortController();
    type R = { source: 'store'; name: string; rg: string | null; phone: string; email: string | null; cep: string | null; address: string; city: string; previousPurchases: number; documents?: ArchivedDoc[] } | { source: 'provider'; name: string };
    api<R>(`/api/sellers/by-cpf/${cpf}`, { signal: ctrl.signal })
      .then((r) => {
        if (r.source === 'store') {
          setKnown(r.previousPurchases);
          set({ seller: { cpf: s.cpf, name: r.name, rg: r.rg ?? '', phone: r.phone, email: r.email ?? '', cep: r.cep ?? '', address: r.address, city: r.city }, archivedDocs: r.documents ?? [] });
          toast('Vendedor encontrado: dados preenchidos');
        } else {
          setKnown(null);
          set({ seller: { ...s, name: s.name || r.name }, archivedDocs: [] });
          toast('Nome preenchido pela consulta de CPF');
        }
      })
      .catch(() => { setKnown(null); set({ archivedDocs: [] }); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.cpf]);

  // CEP completo: preenche rua, bairro e cidade.
  useEffect(() => {
    const cep = digits(s.cep);
    if (cep.length !== 8 || cep === lastCep.current) return;
    lastCep.current = cep;
    setCepBusy(true);
    api<{ street: string; district: string; cityUf: string }>(`/api/sellers/cep/${cep}`)
      .then((r) => {
        const keep = !!d.seller.address.trim();
        const head = r.street ? `${r.street}, ` : '';
        set({ seller: { ...d.seller, address: keep ? d.seller.address : `${head}${r.district ? ` - ${r.district}` : ''}`, city: r.cityUf } });
        toast('Endereço preenchido pelo CEP. Digite o número.');
        // Cursor logo depois da rua, onde entra o número.
        if (!keep) requestAnimationFrame(() => { const el = document.querySelector<HTMLInputElement>('[data-addr]'); el?.focus(); el?.setSelectionRange(head.length, head.length); });
      })
      .catch(() => toast('CEP não encontrado', true))
      .finally(() => setCepBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.cep]);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!isValidCpf(s.cpf)) e.cpf = 'CPF inválido';
    if (s.name.trim().split(/\s+/).length < 2) e.name = 'Informe o nome completo';
    if (digits(s.phone).length < 10) e.phone = 'Informe um celular válido';
    if (s.email && !/^\S+@\S+\.\S+$/.test(s.email)) e.email = 'E-mail inválido';
    if (s.address.replace(/[,\s]+$/, '').trim().length < 5) e.address = 'Informe o endereço';
    else if (/,\s*-\s/.test(s.address) || /,\s*$/.test(s.address)) e.address = 'Falta o número';
    if (s.city.trim().length < 2) e.city = 'Informe a cidade';
    if (requireDoc && !d.documents.length && !d.archivedDocs.length) e.documents = 'Envie a foto do RG ou da CNH do vendedor';
    setErrors(e);
    return !Object.keys(e).length;
  };

  return (
    <div className="grid gm">
      <Card title="Dados do vendedor">
        <div className="fgrid">
          <TextField label="CPF" inputMode="numeric" placeholder="000.000.000-00" value={s.cpf} error={errors.cpf} hint="Vendedor que já vendeu para a loja tem os dados preenchidos." onChange={(e) => upd('cpf', maskCpf(e.target.value))} />
          <TextField label="Nome completo" autoComplete="name" value={s.name} error={errors.name} onChange={(e) => upd('name', e.target.value)} />
          <TextField label="RG" value={s.rg} onChange={(e) => upd('rg', e.target.value.slice(0, 20))} />
          <TextField label="Celular (WhatsApp)" inputMode="tel" value={s.phone} error={errors.phone} onChange={(e) => upd('phone', maskPhone(e.target.value))} />
          <TextField label="E-mail" type="email" value={s.email} error={errors.email} onChange={(e) => upd('email', e.target.value)} />
          <TextField label="CEP" inputMode="numeric" value={s.cep} hint={cepBusy ? 'Buscando endereço…' : 'Preenche rua, bairro e cidade.'} onChange={(e) => upd('cep', maskCep(e.target.value))} />
          <TextField label="Endereço" span data-addr="1" value={s.address} error={errors.address} placeholder="Rua, número e bairro" onChange={(e) => upd('address', e.target.value)} />
          <TextField label="Cidade/UF" value={s.city} error={errors.city} onChange={(e) => upd('city', e.target.value)} />
        </div>
        <div className="sep" />
        <SellerDocumentsInput docs={d.documents} onChange={(docs) => { set({ documents: docs }); if (errors.documents) setErrors((x) => ({ ...x, documents: '' })); }} archived={d.archivedDocs} required={requireDoc} error={errors.documents || undefined} />
        {known !== null && <Alert tone="ok" icon="users" title="Vendedor já cadastrado na base">{known} venda(s) anterior(es). Confira se os dados continuam corretos.</Alert>}
        <p className="hint">Os dados pessoais são cifrados antes de serem gravados e só aparecem completos para a equipe da loja.</p>
      </Card>
      <Card title="Resumo" className="sticky">
        <dl className="dl">
          <dt>Aparelho</dt><dd>{d.brand} {d.model} {storage(parseStorage(d.storageText))}</dd>
          {d.color && <><dt>Cor</dt><dd>{d.color}</dd></>}
          <dt>IMEI</dt><dd className="mono">{d.check?.imei}</dd>
          <dt>Situação</dt><dd><Badge tone="ok">Regular</Badge></dd>
          <dt>Valor</dt><dd>{brl(d.price)}</dd>
          <dt>Pagamento</dt><dd>{paymentsText(effectivePayments(d))}</dd>
          <dt>Documento</dt><dd>{d.documents.length ? `${d.documents.length} arquivo(s) enviado(s)` : d.archivedDocs.length ? 'Já arquivado' : requireDoc ? 'Pendente' : 'Não enviado'}</dd>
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
  const { company, entities = [] } = useBranding();
  const [editing, setEditing] = useState(false);
  const chosen = entities.find((e) => e.id === d.entityId);
  const buyer = chosen ? { legalName: chosen.legalName, cnpj: chosen.document, address: chosen.address, city: chosen.city } : company;
  const list = useQuery({ queryKey: ['templates'], queryFn: () => api<Array<{ id: string; name: string; isDefault: boolean }>>('/api/templates') });
  const shared = useQuery({ queryKey: ['templates', 'platform'], queryFn: () => api<Array<{ id: string; name: string; description: string }>>('/api/templates/platform') });
  // "p:" na frente = modelo pronto da plataforma; sem prefixo = modelo da própria loja.
  const templateId = d.templateId || list.data?.find((t) => t.isDefault)?.id || list.data?.[0]?.id || '';
  const tpl = useQuery({ queryKey: ['template', templateId], queryFn: () => api<{ body: string }>(templateId.startsWith('p:') ? `/api/templates/platform/${templateId.slice(2)}` : `/api/templates/${templateId}`), enabled: !!templateId });
  const text = useMemo(() => d.customText ?? (tpl.data ? preview(tpl.data.body, d, buyer) : ''), [d, tpl.data, buyer]);

  const create = useMutation({
    mutationFn: () =>
      api<CreateResult>('/api/purchases', {
        body: {
          imeiCheckId: d.check!.id,
          device: { brand: d.brand.trim(), model: d.model.trim(), storageGb: parseStorage(d.storageText), color: d.color.trim(), batteryHealth: d.batteryHealth, condition: d.condition, accessories: d.accessories, notes: d.notes || undefined },
          price: d.price,
          payments: effectivePayments(d).map((p) => ({ method: p.method, amount: p.amount, ...(p.method === 'OTHER' ? { label: (p.label ?? '').trim() } : {}) })),
          seller: { ...d.seller, address: d.seller.address.replace(/[,\s]+$/, ''), cpf: digits(d.seller.cpf), rg: d.seller.rg || undefined, cep: d.seller.cep || undefined },
          ...(templateId.startsWith('p:') ? { platformTemplateId: templateId.slice(2) } : { templateId }),
          customText: d.customText ?? undefined,
          documentIds: d.documents.length ? d.documents.map((x) => x.id) : undefined,
          entityId: chosen ? chosen.id : undefined,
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
        {!list.data || (templateId && !tpl.data && !tpl.isError && d.customText == null) ? <Spinner /> : editing ? (
          <>
            <TextArea rows={26} value={text} onChange={(e) => set({ customText: e.target.value })} aria-label="Texto do contrato" />
            <p className="hint">A edição vale só para este contrato. Para mudar todos, use Modelos de contrato.</p>
          </>
        ) : <div className="paper">{text}</div>}
      </Card>
      <Card title="Envio para assinatura" className="sticky">
        <SelectField label="Modelo" value={templateId} onChange={(e) => set({ templateId: e.target.value, customText: null })}>
          <optgroup label="Da sua loja">{list.data?.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isDefault ? ' (padrão)' : ''}</option>)}</optgroup>
          {!!shared.data?.length && <optgroup label="Modelos prontos">{shared.data.map((t) => <option key={t.id} value={`p:${t.id}`}>{t.name}</option>)}</optgroup>}
        </SelectField>
        {tpl.isError && <p className="hint err">Este modelo não está mais disponível. Escolha outro.</p>}
        {entities.length > 0 && (
          <SelectField label="Comprador no contrato" value={d.entityId} onChange={(e) => set({ entityId: e.target.value, customText: null })} hint="Qual CNPJ ou CPF da loja compra este aparelho.">
            <option value="">{company.legalName} · {company.cnpj}</option>
            {entities.map((e) => <option key={e.id} value={e.id}>{e.legalName} · {e.document}</option>)}
          </SelectField>
        )}
        <dl className="dl">
          <dt>Vendedor</dt><dd>{d.seller.name}</dd><dt>CPF</dt><dd>{d.seller.cpf}</dd><dt>Aparelho</dt><dd>{d.brand} {d.model}</dd><dt>Valor</dt><dd>{brl(d.price)}</dd>
        </dl>
        {d.customText != null && <p className="hint">Texto editado manualmente (fica registrado na auditoria).</p>}
        <div className="sep" />
        <p className="hint" style={{ marginTop: 0 }}>Ao gerar, o cliente lê o QR Code, revisa o contrato e assina com validação facial.</p>
        <div className="row">
          <Button icon="back" onClick={onBack}>Voltar</Button>
          <Button variant="primary" icon="qr" style={{ flex: 1 }} loading={create.isPending} disabled={!templateId || (tpl.isError && d.customText == null)} onClick={() => create.mutate()}>Gerar QR Code</Button>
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

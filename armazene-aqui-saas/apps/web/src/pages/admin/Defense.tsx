import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { fDateTime } from '../../lib/format';
import { Alert, Badge, Button, Card, DataTable, Kpi, Modal, PageHead, SelectField, Spinner, TextField, Toggle, useToast } from '../../components/ui';

type Mode = 'off' | 'observe' | 'block';
interface Rule { id: string; name: string; mode: Mode; action: 'block' | 'ban'; when: { methods?: string[]; pathStarts?: string; pathContains?: string; uaContains?: string; target?: string; bodyContains?: string }; until: string | null }
interface Strike { count: number; windowMin: number }
interface Config {
  modules: Record<'waf' | 'limits' | 'autoBlock' | 'overload', boolean>;
  families: Record<string, Mode>;
  limits: { mode: Mode; ipPerMin: number; subnetPerMin: number; accountPerMin: number; heavyPerMin: number };
  sizes: { maxUrl: number; maxParams: number; maxJsonDepth: number };
  autoBlock: { mode: Mode; trap: Strike; scanner: Strike; injection: Strike; limits: Strike; ladderHours: number[] };
  overload: { mode: Mode; anonymousMs: number; everyoneMs: number };
  login: { accountMaxFails: number; accountLockMin: number; ipMaxFails: number; ipBlockMin: number };
  identity: { mfaOwner: boolean; mfaManager: boolean; mfaAttendant: boolean };
  traps: string[];
  protectedIps: Array<{ target: string; note: string; until: string | null }>;
  exceptions: Array<{ family: string; pathStarts: string; note: string; until: string }>;
  customRules: Rule[];
}
interface Data {
  config: Config;
  families: Record<string, string>;
  meta: { version: number; error: string | null; safeMode: boolean };
  last: { version: number; author: string; reason: string; activatedAt: string; revertAt: string | null; confirmedAt: string | null; revertedAt: string | null } | null;
  stats: { wafMs: { avg: number; p99: number; samples: number }; loopLagMs: number; droppedEvents: number; minutes: Array<{ minute: number; req: number; block: number; observe: number }> };
  level: 'normal' | 'atencao' | 'ataque' | 'critico';
  events24h: number;
  byFamily: Array<{ family: string; mode: string; count: number }>;
  topIps: Array<{ ip: string; count: number }>;
  blocks: Array<{ target: string; reason: string; by: string; auto: boolean; createdAt: string; until: string | null }>;
  myIp: string;
}
interface Ev { id: string; at: string; ip: string; family: string; label: string; rule: string; mode: string; method: string; path: string; ua: string | null }

const MODES: Record<Mode, string> = { off: 'Desligada', observe: 'Observação', block: 'Bloqueio' };
const LEVEL = {
  normal: ['ok', 'Tudo normal. As defesas estão ativas e não há ataque em andamento.'],
  atencao: ['warn', 'Atenção: há tentativas acima do comum. Veja os IPs abaixo.'],
  ataque: ['bad', 'Ataque em andamento. Confira os IPs mais ativos e passe as regras atingidas para bloqueio.'],
  critico: ['bad', 'Ataque forte agora. Passe regras e limites para bloqueio e bloqueie as faixas mais ativas.'],
} as const;
const until = (d: string | null) => (d ? `até ${fDateTime(d)}` : 'permanente');
const errText = (e: unknown) => (e instanceof ApiError ? (e.code === 'VALIDATION' ? 'Há um valor fora do permitido. Confira os campos.' : e.message) : 'Não foi possível concluir.');

export default function Defense() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['defense'], queryFn: () => api<Data>('/api/admin/defense'), refetchInterval: 10_000 });
  const [f, setF] = useState<Config | null>(null);
  const [base, setBase] = useState(-1);
  const [modal, setModal] = useState<'save' | 'block' | 'versions' | 'test' | null>(null);
  const [rule, setRule] = useState<Rule | null>(null);
  const [ip, setIp] = useState<string | null>(null);
  const d = q.data;
  const dirty = !!f && !!d && JSON.stringify(f) !== JSON.stringify(d.config);
  useEffect(() => {
    // Atualiza o formulário quando a versão ativa muda, sem apagar o que está sendo editado.
    if (d && d.meta.version !== base && (!f || !dirty || base === -1)) {
      setF(d.config);
      setBase(d.meta.version);
    }
  }, [d, base, f, dirty]);

  if (q.isError) return <Alert tone="bad" icon="alert" title="Não foi possível carregar as defesas" />;
  if (!d || !f) return <Spinner />;
  const reload = () => qc.invalidateQueries({ queryKey: ['defense'] });
  const set = <K extends keyof Config>(k: K, v: Config[K]) => setF({ ...f, [k]: v });
  const count = (fam: string) => d.byFamily.filter((x) => x.family === fam).reduce((n, x) => n + x.count, 0);
  const [tone, sentence] = LEVEL[d.level];
  const peak = Math.max(1, ...d.stats.minutes.map((m) => m.req));
  const pending = d.last?.revertAt && !d.last.confirmedAt && !d.last.revertedAt ? d.last : null;
  const num = (label: string, value: number, min: number, max: number, on: (n: number) => void, hint?: string) => (
    <TextField label={label} type="number" min={min} max={max} value={value} hint={hint ?? `De ${min} a ${max}.`} onChange={(e) => on(Number(e.target.value))} />
  );
  const mode = (label: string, value: Mode, on: (m: Mode) => void) => (
    <SelectField label={label} value={value} onChange={(e) => on(e.target.value as Mode)}>{(Object.keys(MODES) as Mode[]).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}</SelectField>
  );
  const blockAll = () => set('families', Object.fromEntries(Object.entries(f.families).map(([k, v]) => [k, v === 'observe' ? 'block' : v])) as Config['families']);

  return (
    <div className="def">
      <PageHead
        title="Defesas"
        sub="Firewall, limites e respostas. Toda mudança vira uma versão, vai para a auditoria e pode ser desfeita."
        actions={<><Button onClick={() => setModal('test')}>Testar requisição</Button><Button onClick={() => setModal('versions')}>Versões</Button><Button variant="primary" icon="check" disabled={!dirty} onClick={() => setModal('save')}>{dirty ? 'Revisar e salvar' : `Versão ${d.meta.version}`}</Button></>}
      />
      {d.meta.safeMode && <Alert tone="warn" icon="alert" title="Modo de emergência ligado no servidor">Tudo está só em observação e nenhum IP fica bloqueado (SECURITY_SAFE_MODE).</Alert>}
      {d.meta.error && <Alert tone="warn" icon="alert" title="Usando a última configuração boa">A leitura do banco falhou: {d.meta.error}</Alert>}
      {pending && (
        <Alert tone="warn" icon="clock" title={`Versão ${pending.version} em teste: volta sozinha ${fDateTime(pending.revertAt!)}`}>
          Se o sistema está funcionando bem, confirme para manter. <Button size="sm" variant="primary" onClick={async () => { try { await api('/api/admin/defense/confirm', { body: { version: pending.version } }); toast('Mudança confirmada'); } catch (e) { toast(errText(e), true); } reload(); }}>Confirmar mudança</Button>
        </Alert>
      )}
      <Alert tone={tone} icon={tone === 'ok' ? 'shield' : 'alert'} title={sentence} />
      <div className="def-kpis">
        <Kpi icon="shield" label="Ataques vistos em 24 h" value={d.events24h} />
        <Kpi icon="ban" label="IPs e faixas bloqueados" value={d.blocks.length} />
        <Kpi icon="clock" label="Tempo do firewall (média)" value={`${d.stats.wafMs.avg.toFixed(3)} ms`} delta={<span className="hint">99%: {d.stats.wafMs.p99.toFixed(3)} ms</span>} />
        <Kpi icon="chart" label="Atraso do servidor" value={`${d.stats.loopLagMs.toFixed(1)} ms`} delta={<span className="hint">{d.stats.droppedEvents} eventos amostrados</span>} />
      </div>
      <Card title="Requisições por minuto (última hora)">
        <div className="def-chart" role="img" aria-label="Requisições por minuto na última hora">
          {d.stats.minutes.map((m) => (
            <span key={m.minute} title={`${new Date(m.minute).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}: ${m.req} requisições, ${m.observe} suspeitas, ${m.block} barradas`}>
              <i style={{ height: `${(m.req / peak) * 100}%` }} /><i className="w" style={{ height: `${(Math.min(m.observe, peak) / peak) * 100}%` }} /><i className="b" style={{ height: `${(Math.min(m.block, peak) / peak) * 100}%` }} />
            </span>
          ))}
        </div>
        <p className="hint">Cinza: todas. Amarelo: suspeitas em observação. Vermelho: barradas.</p>
      </Card>

      <Card title="Regras do firewall" action={<Button size="sm" onClick={blockAll}>Passar observação para bloqueio</Button>}>
        <p className="hint" style={{ marginTop: 0 }}>Em observação a regra só registra “teria bloqueado”. Confira se os números são ataques de verdade antes de passar para bloqueio.</p>
        <div className="def-fams">
          {Object.entries(d.families).map(([k, label]) => (
            <div key={k} className="def-fam">
              <div><b>{label}</b><span className="hint">{count(k)} em 24 h</span></div>
              <select aria-label={`Modo: ${label}`} className={`select m-${f.families[k]}`} value={f.families[k]} onChange={(e) => set('families', { ...f.families, [k]: e.target.value as Mode })}>{(Object.keys(MODES) as Mode[]).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}</select>
            </div>
          ))}
        </div>
      </Card>

      <div className="def-cols">
        <Card title="Limites por minuto">
          {mode('Modo', f.limits.mode, (m) => set('limits', { ...f.limits, mode: m }))}
          {num('Por IP', f.limits.ipPerMin, 60, 10000, (n) => set('limits', { ...f.limits, ipPerMin: n }))}
          {num('Por sub-rede (/24 ou /64)', f.limits.subnetPerMin, 200, 50000, (n) => set('limits', { ...f.limits, subnetPerMin: n }))}
          {num('Por conta', f.limits.accountPerMin, 60, 10000, (n) => set('limits', { ...f.limits, accountPerMin: n }))}
          {num('Rotas pesadas (PDF, relatórios, envio)', f.limits.heavyPerMin, 5, 500, (n) => set('limits', { ...f.limits, heavyPerMin: n }))}
        </Card>
        <Card title="Bloqueio automático de IP">
          {mode('Modo', f.autoBlock.mode, (m) => set('autoBlock', { ...f.autoBlock, mode: m }))}
          {(['trap', 'scanner', 'injection', 'limits'] as const).map((k) => (
            <div key={k} className="def-two">
              {num({ trap: 'Iscas: vezes', scanner: 'Ferramentas: vezes', injection: 'Invasão: vezes', limits: 'Excesso: vezes' }[k], f.autoBlock[k].count, 1, 1000, (n) => set('autoBlock', { ...f.autoBlock, [k]: { ...f.autoBlock[k], count: n } }), ' ')}
              {num('em minutos', f.autoBlock[k].windowMin, 1, 1440, (n) => set('autoBlock', { ...f.autoBlock, [k]: { ...f.autoBlock[k], windowMin: n } }), ' ')}
            </div>
          ))}
          <TextField label="Horas de bloqueio a cada reincidência" hint="Ex.: 1, 24, 168, 720" defaultValue={f.autoBlock.ladderHours.join(', ')} key={base} onBlur={(e) => set('autoBlock', { ...f.autoBlock, ladderHours: e.target.value.split(',').map((x) => Math.round(Number(x))).filter((x) => x > 0) })} />
        </Card>
        <Card title="Login">
          {num('Erros que travam a conta', f.login.accountMaxFails, 3, 50, (n) => set('login', { ...f.login, accountMaxFails: n }))}
          {num('Minutos de trava', f.login.accountLockMin, 1, 1440, (n) => set('login', { ...f.login, accountLockMin: n }))}
          {num('Erros por hora que bloqueiam o IP', f.login.ipMaxFails, 5, 200, (n) => set('login', { ...f.login, ipMaxFails: n }))}
          {num('Minutos de bloqueio do IP', f.login.ipBlockMin, 5, 10080, (n) => set('login', { ...f.login, ipBlockMin: n }))}
        </Card>
        <Card title="Verificação em duas etapas obrigatória">
          <p className="hint" style={{ marginTop: 0 }}>Quem ainda não cadastrou escaneia o QR code ao entrar. Admin da plataforma é sempre obrigatório.</p>
          <Toggle label="Proprietários" checked={f.identity.mfaOwner} onChange={(v) => set('identity', { ...f.identity, mfaOwner: v })} />
          <Toggle label="Gerentes" checked={f.identity.mfaManager} onChange={(v) => set('identity', { ...f.identity, mfaManager: v })} />
          <Toggle label="Atendentes" checked={f.identity.mfaAttendant} onChange={(v) => set('identity', { ...f.identity, mfaAttendant: v })} />
        </Card>
        <Card title="Sobrecarga e tamanhos">
          {mode('Sobrecarga', f.overload.mode, (m) => set('overload', { ...f.overload, mode: m }))}
          {num('Recusar anônimos com atraso acima de (ms)', f.overload.anonymousMs, 50, 2000, (n) => set('overload', { ...f.overload, anonymousMs: n }))}
          {num('Recusar todos acima de (ms)', f.overload.everyoneMs, 200, 5000, (n) => set('overload', { ...f.overload, everyoneMs: n }))}
          {num('Tamanho máximo do endereço', f.sizes.maxUrl, 512, 8192, (n) => set('sizes', { ...f.sizes, maxUrl: n }))}
          {num('Parâmetros por endereço', f.sizes.maxParams, 10, 500, (n) => set('sizes', { ...f.sizes, maxParams: n }))}
          {num('Profundidade do JSON', f.sizes.maxJsonDepth, 4, 50, (n) => set('sizes', { ...f.sizes, maxJsonDepth: n }))}
        </Card>
        <Card title="Módulos e listas">
          {([['waf', 'Firewall de aplicação'], ['limits', 'Limites'], ['autoBlock', 'Bloqueio automático'], ['overload', 'Proteção de sobrecarga']] as const).map(([k, l]) => <Toggle key={k} label={l} checked={f.modules[k]} onChange={(v) => set('modules', { ...f.modules, [k]: v })} />)}
          <ListField label="Iscas extras (uma por linha)" hint="Ex.: /backup-2024. Quem pedir cai na regra de iscas." value={f.traps} stamp={base} onChange={(v) => set('traps', v)} />
          <ListField label="IPs protegidos (uma por linha: IP motivo)" hint={`Nunca são bloqueados sozinhos. Seu IP agora: ${d.myIp}`} value={f.protectedIps.map((p) => `${p.target} ${p.note}`)} stamp={base} onChange={(v) => set('protectedIps', v.map((l) => { const [t = '', ...n] = l.split(/\s+/); return { target: t, note: n.join(' ') || 'equipe', until: f.protectedIps.find((p) => p.target === t)?.until ?? null }; }))} />
          <ListField label="Exceções (uma por linha: família /api/caminho motivo)" hint={`Valem 30 dias. Famílias: ${Object.keys(d.families).join(', ')}`} value={f.exceptions.map((x) => `${x.family} ${x.pathStarts} ${x.note}`)} stamp={base} onChange={(v) => set('exceptions', v.map((l) => { const [fam = '', p = '', ...n] = l.split(/\s+/); return { family: fam, pathStarts: p, note: n.join(' ') || 'falso positivo', until: f.exceptions.find((x) => x.family === fam && x.pathStarts === p)?.until ?? new Date(Date.now() + 30 * 86_400_000).toISOString() }; }))} />
        </Card>
      </div>

      <Card title="Regras próprias e patch virtual" action={<Button size="sm" icon="plus" onClick={() => setRule({ id: `regra-${Date.now().toString(36)}`, name: '', mode: 'observe', action: 'block', when: {}, until: null })}>Nova regra</Button>}>
        {f.customRules.length === 0 ? <p className="hint">Nenhuma. Use para fechar um caminho na hora enquanto o código é corrigido.</p> : (
          <DataTable rows={f.customRules} columns={[
            { key: 'n', label: 'Regra', render: (r) => <b>{r.name}</b> },
            { key: 'w', label: 'Quando', render: (r) => <span className="hint">{Object.entries(r.when).filter(([, v]) => v).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</span> },
            { key: 'm', label: 'Modo', render: (r) => <Badge tone={r.mode === 'block' ? 'bad' : r.mode === 'observe' ? 'warn' : 'neutral'}>{MODES[r.mode]}</Badge> },
            { key: 'a', label: 'Ação', render: (r) => <div className="row" style={{ flexWrap: 'nowrap' }}><Button size="sm" onClick={() => setRule(r)}>Editar</Button><Button size="sm" onClick={() => set('customRules', f.customRules.filter((x) => x.id !== r.id))}>Remover</Button></div> },
          ]} />
        )}
      </Card>

      <Card title="Bloqueados agora" action={<Button size="sm" icon="ban" onClick={() => setModal('block')}>Bloquear IP ou faixa</Button>}>
        {d.blocks.length === 0 ? <p className="hint">Ninguém bloqueado.</p> : (
          <DataTable rows={d.blocks.map((b) => ({ ...b, id: b.target + b.createdAt }))} columns={[
            { key: 't', label: 'IP ou faixa', render: (b) => <button className="link" onClick={() => setIp(b.target.split('/')[0]!)}>{b.target}</button> },
            { key: 'r', label: 'Motivo', render: (b) => b.reason },
            { key: 'b', label: 'Por', render: (b) => b.by },
            { key: 'u', label: 'Prazo', render: (b) => until(b.until) },
            { key: 'a', label: 'Ação', render: (b) => <Button size="sm" onClick={async () => { try { await api('/api/admin/defense/blocks/remove', { body: { target: b.target } }); toast('Liberado'); } catch (e) { toast(errText(e), true); } reload(); }}>Liberar</Button> },
          ]} />
        )}
        {d.topIps.length > 0 && <><div className="sep" /><b>Mais ativos em 24 h</b><div className="chips" style={{ marginTop: 8 }}>{d.topIps.map((t) => <button key={t.ip} className="chip" onClick={() => setIp(t.ip)}>{t.ip} <b>{t.count}</b></button>)}</div></>}
      </Card>

      <Diary families={d.families} onIp={setIp} />
      {modal === 'save' && <SaveModal data={d} next={f} onClose={() => setModal(null)} onSaved={(v) => { setModal(null); setBase(v); toast(`Versão ${v} no ar`); reload(); }} />}
      {modal === 'block' && <BlockModal onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'versions' && <Versions current={d.meta.version} config={f} onImport={(c) => { setF(c); setModal(null); toast('Importado. Revise e salve.'); }} onClose={() => setModal(null)} onDone={() => { setModal(null); setBase(-1); setF(null); reload(); }} />}
      {modal === 'test' && <TestModal onClose={() => setModal(null)} />}
      {rule && <RuleModal rule={rule} onClose={() => setRule(null)} onSave={(r) => { set('customRules', [...f.customRules.filter((x) => x.id !== r.id), r]); setRule(null); }} />}
      {ip && <IpModal ip={ip} onClose={() => setIp(null)} onBlock={() => { setIp(null); reload(); }} />}
    </div>
  );
}

function ListField({ label, hint, value, stamp, onChange }: { label: string; hint: string; value: string[]; stamp: number; onChange: (v: string[]) => void }) {
  return (
    <label className="def-list">
      <b>{label}</b>
      <textarea className="textarea" rows={3} key={stamp} defaultValue={value.join('\n')} onBlur={(e) => onChange(e.target.value.split('\n').map((x) => x.trim()).filter(Boolean))} />
      <span className="hint">{hint}</span>
    </label>
  );
}

/** Motivo + (se a mudança for crítica) código novo do app autenticador. */
function Confirmable({ title, children, onClose, run, cta, extra }: { title: string; children?: ReactNode; onClose: () => void; run: (reason: string, code?: string) => Promise<void>; cta: string; extra?: ReactNode }) {
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      await run(reason, code || undefined);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STEP_UP') setStep((e.details as { why?: string[] })?.why ?? []);
      setErr(errText(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={reason.trim().length < 5 || (!!step && code.length !== 6)} onClick={go}>{cta}</Button></>}>
      {children}
      <TextField label="Motivo" maxLength={300} placeholder="Ex.: falso positivo confirmado na busca" value={reason} onChange={(e) => setReason(e.target.value)} />
      {extra}
      {step && <><Alert tone="warn" icon="key" title="Mudança crítica: confirme com o app">{step.join(', ')}</Alert><TextField label="Código de 6 dígitos" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></>}
      {err && <Alert tone="bad" icon="alert" title={err} />}
    </Modal>
  );
}

function flat(a: unknown, b: unknown, p = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => flat(a[k], b[k], p ? `${p}.${k}` : k));
  return [`${p}: ${JSON.stringify(a)?.slice(0, 80)} → ${JSON.stringify(b)?.slice(0, 80)}`];
}

function SaveModal({ data, next, onClose, onSaved }: { data: Data; next: Config; onClose: () => void; onSaved: (v: number) => void }) {
  const [test, setTest] = useState('5');
  return (
    <Confirmable
      title="Revisar e salvar" cta="Salvar versão" onClose={onClose}
      run={async (reason, code) => onSaved((await api<{ version: number }>('/api/admin/defense/config', { method: 'PUT', body: { config: next, reason, code, baseVersion: data.meta.version, testMinutes: Number(test) || undefined } })).version)}
      extra={<SelectField label="Teste com reversão" value={test} onChange={(e) => setTest(e.target.value)} hint="Sem confirmação nesse prazo, volta sozinho à versão anterior."><option value="2">2 minutos</option><option value="5">5 minutos</option><option value="10">10 minutos</option><option value="0">Sem teste (vale direto)</option></SelectField>}
    >
      <ul className="def-diff">{flat(data.config, next).map((x) => <li key={x}>{x}</li>)}</ul>
    </Confirmable>
  );
}

function BlockModal({ onClose, onDone, target: t0 = '' }: { onClose: () => void; onDone: () => void; target?: string }) {
  const [target, setTarget] = useState(t0);
  const [hours, setHours] = useState('24');
  return (
    <Confirmable title="Bloquear IP ou faixa" cta="Bloquear" onClose={onClose} run={async (reason) => { await api('/api/admin/defense/blocks', { body: { target, hours: Number(hours) || null, reason } }); onDone(); }}
      extra={<SelectField label="Prazo" value={hours} onChange={(e) => setHours(e.target.value)}><option value="1">1 hora</option><option value="24">24 horas</option><option value="168">7 dias</option><option value="720">30 dias</option><option value="0">Permanente</option></SelectField>}>
      <TextField label="IP ou faixa" placeholder="203.0.113.7 ou 203.0.113.0/24" value={target} onChange={(e) => setTarget(e.target.value.trim())} />
    </Confirmable>
  );
}

function Versions({ current, config, onClose, onDone, onImport }: { current: number; config: Config; onClose: () => void; onDone: () => void; onImport: (c: Config) => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['defense', 'versions'], queryFn: () => api<Array<{ version: number; author: string; reason: string; activatedAt: string; revertedAt: string | null }>>('/api/admin/defense/versions') });
  const [pick, setPick] = useState<number | null>(null);
  const diff = useQuery({ queryKey: ['defense', 'v', pick], enabled: pick !== null, queryFn: () => api<{ changes: Array<{ path: string; before: unknown; after: unknown }> }>(`/api/admin/defense/versions/${pick}`) });
  const exportJson = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
    a.download = `defesas-v${current}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  if (pick !== null)
    return (
      <Confirmable title={`Voltar à versão ${pick || 'padrão de fábrica'}`} cta="Voltar a esta versão" onClose={() => setPick(null)} run={async (reason, code) => { await api('/api/admin/defense/rollback', { body: { version: pick, reason, code } }); toast('Versão restaurada'); onDone(); }}>
        <ul className="def-diff">{diff.data?.changes.map((c) => <li key={c.path}>{c.path}: {JSON.stringify(c.before)?.slice(0, 80)} → {JSON.stringify(c.after)?.slice(0, 80)}</li>) ?? <li>Carregando…</li>}</ul>
      </Confirmable>
    );
  return (
    <Modal title="Versões" wide onClose={onClose} footer={<><Button icon="download" onClick={exportJson}>Exportar JSON</Button><label className="btn">Importar JSON<input type="file" accept="application/json" hidden onChange={async (e) => { try { onImport(JSON.parse(await e.target.files![0]!.text()) as Config); } catch { toast('Arquivo inválido', true); } }} /></label></>}>
      {!q.data ? <Spinner /> : (
        <DataTable rows={[...q.data, { version: 0, author: 'Sistema', reason: 'Padrão de fábrica', activatedAt: '', revertedAt: null }].map((v) => ({ ...v, id: String(v.version) }))} columns={[
          { key: 'v', label: 'Versão', render: (v) => <b>{v.version || 'Padrão'}</b> },
          { key: 'a', label: 'Autor', render: (v) => v.author },
          { key: 'r', label: 'Motivo', render: (v) => <>{v.reason}{v.revertedAt && <Badge tone="warn">revertida</Badge>}</> },
          { key: 'd', label: 'Quando', render: (v) => (v.activatedAt ? fDateTime(v.activatedAt) : '—') },
          { key: 'x', label: 'Ação', render: (v) => (v.version === current ? <Badge tone="ok">Ativa</Badge> : <Button size="sm" onClick={() => setPick(v.version)}>Comparar e voltar</Button>) },
        ]} />
      )}
    </Modal>
  );
}

function TestModal({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState("/api/sellers?q=' or 1=1--");
  const [ua, setUa] = useState('Mozilla/5.0');
  const [body, setBody] = useState('');
  const [res, setRes] = useState<{ family: string | null; label?: string; rule?: string; mode?: Mode } | null>(null);
  const [err, setErr] = useState('');
  return (
    <Modal title="Testar requisição" onClose={onClose} footer={<Button variant="primary" onClick={async () => { setErr(''); try { setRes(await api('/api/admin/defense/test', { body: { url, userAgent: ua, body } })); } catch (e) { setErr(errText(e)); } }}>Testar</Button>}>
      <TextField label="Endereço" value={url} onChange={(e) => setUrl(e.target.value)} />
      <TextField label="Navegador (User-Agent)" value={ua} onChange={(e) => setUa(e.target.value)} />
      <TextField label="Corpo (opcional)" value={body} onChange={(e) => setBody(e.target.value)} />
      {res && (res.family ? <Alert tone="bad" icon="alert" title={`Detectado: ${res.label}`}>Regra: {res.rule}. Modo atual: {MODES[res.mode!]}.</Alert> : <Alert tone="ok" icon="check" title="Passaria: nenhuma regra detectou" />)}
      {err && <Alert tone="bad" icon="alert" title={err} />}
    </Modal>
  );
}

function RuleModal({ rule, onClose, onSave }: { rule: Rule; onClose: () => void; onSave: (r: Rule) => void }) {
  const [r, setR] = useState(rule);
  const [sim, setSim] = useState<{ total: number; hits: number; sample: Array<{ method: string; path: string; ip: string }> } | null>(null);
  const [err, setErr] = useState('');
  const w = (k: keyof Rule['when'], v: string) => setR({ ...r, when: { ...r.when, [k]: v || undefined } });
  const check = async () => {
    setErr('');
    try {
      setSim(await api('/api/admin/defense/simulate', { body: { rule: r } }));
    } catch (e) {
      setErr(e instanceof ApiError && e.code === 'VALIDATION' ? 'Preencha o nome (3 letras ou mais) e ao menos uma condição específica.' : errText(e));
    }
  };
  return (
    <Modal title="Regra própria" onClose={onClose} footer={<><Button onClick={check}>Ver quem seria atingido</Button><Button variant="primary" disabled={!sim} onClick={() => onSave(r)}>Usar regra</Button></>}>
      <TextField label="Nome" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} />
      <TextField label="Caminho começa com" placeholder="/api/reports" value={r.when.pathStarts ?? ''} onChange={(e) => w('pathStarts', e.target.value)} />
      <TextField label="Caminho contém" value={r.when.pathContains ?? ''} onChange={(e) => w('pathContains', e.target.value)} />
      <TextField label="User-Agent contém" value={r.when.uaContains ?? ''} onChange={(e) => w('uaContains', e.target.value)} />
      <TextField label="IP ou faixa" value={r.when.target ?? ''} onChange={(e) => w('target', e.target.value.trim())} />
      <TextField label="Corpo contém" value={r.when.bodyContains ?? ''} onChange={(e) => w('bodyContains', e.target.value)} />
      <div className="def-two">
        <SelectField label="Modo" value={r.mode} onChange={(e) => setR({ ...r, mode: e.target.value as Mode })}>{(Object.keys(MODES) as Mode[]).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}</SelectField>
        <SelectField label="Ação" value={r.action} onChange={(e) => setR({ ...r, action: e.target.value as Rule['action'] })}><option value="block">Recusar</option><option value="ban">Recusar e bloquear o IP</option></SelectField>
      </div>
      {sim && <Alert tone={sim.hits ? 'warn' : 'ok'} icon="search" title={`${sim.hits} das últimas ${sim.total} requisições reais seriam atingidas`}>{sim.sample.map((s, i) => <div key={i} className="hint">{s.method} {s.path} ({s.ip})</div>)}</Alert>}
      {err && <Alert tone="bad" icon="alert" title={err} />}
    </Modal>
  );
}

function IpModal({ ip, onClose, onBlock }: { ip: string; onClose: () => void; onBlock: () => void }) {
  const [block, setBlock] = useState(false);
  const q = useQuery({ queryKey: ['defense', 'ip', ip], queryFn: () => api<{ protected: boolean; first: string | null; last: string | null; byFamily: Array<{ label: string; mode: string; count: number }>; history: Array<{ reason: string; createdAt: string; until: string | null; removedAt: string | null }>; people: Array<{ name: string; tenant: string }> }>(`/api/admin/defense/ip/${encodeURIComponent(ip)}`) });
  if (block) return <BlockModal target={ip} onClose={onClose} onDone={onBlock} />;
  return (
    <Modal title={`Ficha do IP ${ip}`} onClose={onClose} footer={<Button variant="danger" onClick={() => setBlock(true)}>Bloquear</Button>}>
      {!q.data ? <Spinner /> : (
        <>
          {q.data.protected && <Badge tone="ok">Protegido</Badge>}
          <p>{q.data.first ? `Visto de ${fDateTime(q.data.first)} a ${fDateTime(q.data.last!)}.` : 'Nenhum evento guardado.'}</p>
          {q.data.people.length > 0 && <Alert tone="warn" icon="users" title="Pessoas que já entraram por este IP">{q.data.people.map((p) => `${p.name} (${p.tenant})`).join(', ')}</Alert>}
          <ul>{q.data.byFamily.map((x) => <li key={x.label + x.mode}>{x.label}: {x.count} ({x.mode === 'block' ? 'barrado' : 'observado'})</li>)}</ul>
          {q.data.history.length > 0 && <><b>Bloqueios</b><ul>{q.data.history.map((h) => <li key={h.createdAt}>{fDateTime(h.createdAt)}: {h.reason}, {h.removedAt ? 'liberado' : until(h.until)}</li>)}</ul></>}
        </>
      )}
    </Modal>
  );
}

function Diary({ families, onIp }: { families: Record<string, string>; onIp: (ip: string) => void }) {
  const [family, setFamily] = useState('');
  const [m, setM] = useState('');
  const q = useQuery({ queryKey: ['defense', 'events', family, m], refetchInterval: 15_000, queryFn: () => api<{ items: Ev[] }>(`/api/admin/defense/events?${new URLSearchParams({ ...(family && { family }), ...(m && { mode: m }) })}`) });
  const csv = () => {
    const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([['quando;ip;tipo;regra;modo;metodo;caminho;navegador', ...(q.data?.items ?? []).map((e) => [e.at, e.ip, e.label, e.rule, e.mode, e.method, e.path, e.ua].map(cell).join(';'))].join('\n')], { type: 'text/csv' }));
    a.download = 'diario-defesas.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <Card title="Diário" action={<Button size="sm" icon="download" onClick={csv}>CSV</Button>}>
      <div className="row">
        <select className="select" aria-label="Tipo" value={family} onChange={(e) => setFamily(e.target.value)}><option value="">Todos os tipos</option>{Object.entries({ ...families, limits: 'Limites', blocked: 'IP bloqueado', custom: 'Regra própria', autoblock: 'Bloqueio automático', overload: 'Sobrecarga' }).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="select" aria-label="Modo" value={m} onChange={(e) => setM(e.target.value)}><option value="">Todos os modos</option><option value="block">Barrados</option><option value="observe">Observados</option></select>
      </div>
      {!q.data ? <Spinner /> : q.data.items.length === 0 ? <p className="hint">Nada registrado.</p> : (
        <DataTable rows={q.data.items} columns={[
          { key: 'a', label: 'Quando', render: (e) => fDateTime(e.at) },
          { key: 'i', label: 'IP', render: (e) => <button className="link" onClick={() => onIp(e.ip)}>{e.ip}</button> },
          { key: 't', label: 'O que foi', render: (e) => <>{e.label}<span className="t2">{e.rule}</span></> },
          { key: 'p', label: 'Onde', render: (e) => <code style={{ wordBreak: 'break-all' }}>{e.method} {e.path}</code> },
          { key: 'm', label: 'Resultado', render: (e) => <Badge tone={e.mode === 'block' ? 'bad' : 'warn'}>{e.mode === 'block' ? 'Barrado' : 'Teria bloqueado'}</Badge> },
        ]} />
      )}
    </Card>
  );
}

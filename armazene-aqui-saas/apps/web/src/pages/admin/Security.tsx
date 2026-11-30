import { useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { fDateTime, ROLE_LABEL } from '../../lib/format';
import { Alert, Badge, Button, Card, Confirm, DataTable, Empty, Kpi, Modal, PageHead, SelectField, Spinner, TextField, useToast } from '../../components/ui';
import { useAuth } from '../../lib/auth';

type Status = 'pass' | 'warn' | 'fail';
interface Overview {
  generatedAt: string;
  days: number;
  me: { ip: string };
  posture: { score: number; checks: Array<{ id: string; group: string; label: string; status: Status; detail: string }> };
  kpis: Record<'failedLogins' | 'okLogins' | 'lockedAccounts' | 'reuseDetected' | 'autoBlocked' | 'rateLimited' | 'blockedHits' | 'blockedNow' | 'activeSessions' | 'sessionUsers' | 'piiAccess' | 'faceRejected' | 'imeiBlocked' | 'unknownEmail', number>;
  series: Array<{ day: string; failed: number; ok: number; limited: number }>;
  topIps: Array<{ ip: string; failed: number; limited: number; lastAt: string | null; blocked: boolean }>;
  targeted: Array<{ userId: string; name: string; email: string; tenant: string; failed: number }>;
  blocked: Array<{ ip: string; reason: string; by: string; auto: boolean; at: string; expiresInSec: number }>;
  sessions: Array<{ userId: string; name: string; email: string; role: string | null; tenant: string; count: number; lastIp: string | null; lastUa: string | null; lastAt: string | null }>;
  encryption: { activeKey: string; keyVersions: string[]; fields: Array<{ field: string; total: number; invalid: number; byVersion: Record<string, number> }>; selfies: { sampled: number; plain: number } };
}
interface Ev { id: string; at: string; action: string; severity: 'high' | 'medium' | 'low'; ip: string | null; actor: string; tenant: string; entityId: string | null; meta: Record<string, unknown> | null }

const STATUS: Record<Status, { label: string; tone: 'ok' | 'warn' | 'bad' }> = { pass: { label: 'Protegido', tone: 'ok' }, warn: { label: 'Atenção', tone: 'warn' }, fail: { label: 'Falha', tone: 'bad' } };
const SEV: Record<Ev['severity'], { label: string; tone: 'bad' | 'warn' | 'neutral' }> = { high: { label: 'Alta', tone: 'bad' }, medium: { label: 'Média', tone: 'warn' }, low: { label: 'Info', tone: 'neutral' } };
const ACTION: Record<string, string> = {
  'auth.login': 'Login',
  'auth.login_failed': 'Login com erro',
  'auth.account_locked': 'Conta travada por excesso de tentativas',
  'auth.refresh_reuse_detected': 'Possível roubo de sessão (token reutilizado)',
  'auth.password_changed': 'Senha alterada',
  'security.ip_auto_blocked': 'IP bloqueado automaticamente',
  'security.ip_blocked': 'IP bloqueado manualmente',
  'security.ip_unblocked': 'IP desbloqueado',
  'security.sessions_revoked': 'Sessões encerradas',
  'seller.pii_viewed': 'Dados completos de vendedor vistos',
  'contract.selfie_viewed': 'Selfie de contrato vista',
  'contract.pdf_downloaded': 'PDF de contrato baixado',
  'purchase.exported': 'Exportação de aparelhos (CSV)',
  'contract.face_rejected': 'Biometria facial recusada',
  'imei.blocked_detected': 'IMEI com restrição detectado',
  'user.created': 'Usuário criado',
  'user.updated': 'Usuário alterado',
  'tenant.created': 'Loja criada',
  'tenant.updated': 'Loja alterada',
};
const FILTERS = [['alerts', 'Alertas'], ['auth', 'Login'], ['defense', 'Defesas'], ['data', 'Dados sensíveis'], ['risk', 'Fraude'], ['admin', 'Administração'], ['all', 'Tudo']] as const;
const REASON: Record<string, string> = { unknown_email: 'e-mail inexistente', bad_password: 'senha errada', inactive: 'conta inativa ou loja suspensa' };

const n = (v: number) => v.toLocaleString('pt-BR');
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
const left = (s: number) => (s >= 86_400 ? `${Math.round(s / 86_400)} d` : s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`);
function device(ua: string | null) {
  if (!ua) return '—';
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python|Go-http|axios/i.test(ua) ? 'Script/automação' : 'Outro';
  const o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} · ${o}` : b;
}
function detail(e: Ev) {
  const m = e.meta ?? {};
  switch (e.action) {
    case 'auth.login_failed':
      return [m.email, REASON[String(m.reason)], m.ua && device(String(m.ua))].filter(Boolean).join(' · ');
    case 'auth.account_locked':
      return `${m.email ?? ''} · travada por ${m.minutes ?? 15} min`;
    case 'security.ip_auto_blocked':
    case 'security.ip_blocked':
      return `${e.entityId} · ${m.reason ?? ''}${m.hours ? ` · ${m.hours} h` : m.minutes ? ` · ${m.minutes} min` : ''}`;
    case 'security.ip_unblocked':
      return String(e.entityId ?? '');
    case 'security.sessions_revoked':
      return `${m.sessions ?? 0} sessão(ões) encerrada(s)`;
    case 'auth.refresh_reuse_detected':
      return 'Todas as sessões desse usuário foram encerradas na hora';
    case 'tenant.updated':
      return Object.entries(m).map(([k, v]) => `${k === 'plan' ? 'plano' : k === 'status' ? 'status' : k}: ${String(v)}`).join(' · ');
    default:
      return Object.keys(m).length ? Object.entries(m).slice(0, 3).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ') : '';
  }
}

export default function Security() {
  const toast = useToast();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [days, setDays] = useState(7);
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('alerts');
  const [blockIp, setBlockIp] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<Overview['sessions'][number] | null>(null);

  const q = useQuery({
    queryKey: ['security', days],
    queryFn: () => api<Overview>(`/api/admin/security/overview?days=${days}`),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  const ev = useInfiniteQuery({
    queryKey: ['security-events', filter],
    queryFn: ({ pageParam }) => api<{ items: Ev[]; nextBefore: string | null }>(`/api/admin/security/events?${new URLSearchParams({ filter, limit: '15', ...(pageParam && { before: pageParam }) })}`),
    initialPageParam: '' as string,
    getNextPageParam: (p) => p.nextBefore ?? undefined,
    refetchInterval: 30_000,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['security'] });
    void qc.invalidateQueries({ queryKey: ['security-events'] });
  };
  const unblock = async (ip: string) => {
    try {
      await api(`/api/admin/security/blocked-ips/${encodeURIComponent(ip)}`, { method: 'DELETE' });
      toast(`IP ${ip} desbloqueado`);
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    }
  };

  const d = q.data;
  if (!d) return q.isError ? <Alert tone="bad" icon="alert" title="Não foi possível carregar a central de segurança" /> : <Spinner />;
  const k = d.kpis;
  const fails = d.posture.checks.filter((c) => c.status === 'fail');
  const warns = d.posture.checks.filter((c) => c.status === 'warn');
  const groups = [...new Set(d.posture.checks.map((c) => c.group))];
  const max = Math.max(1, ...d.series.map((s) => s.failed + s.limited));
  const tone = d.posture.score >= 90 ? 'var(--ok)' : d.posture.score >= 70 ? 'var(--warn)' : 'var(--bad)';

  return (
    <>
      <PageHead
        title="Segurança"
        sub={`Barreiras de proteção, ataques detectados e resposta a incidentes. Atualizado às ${new Date(d.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`}
        actions={
          <>
            <select className="select" aria-label="Período" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ width: 'auto' }}>
              <option value={1}>Últimas 24 h</option><option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option>
            </select>
            <Button icon="refresh" onClick={refresh} loading={q.isFetching && !q.isLoading}>Atualizar</Button>
          </>
        }
      />

      {fails.length > 0 && <Alert tone="bad" icon="alert" title={`${fails.length} barreira(s) com falha`}>{fails.map((f) => f.label).join(' · ')}</Alert>}
      {k.reuseDetected > 0 && <Alert tone="bad" icon="alert" title={`${k.reuseDetected} possível(is) roubo(s) de sessão no período`}>Um token de sessão já trocado foi reapresentado. As sessões do usuário foram encerradas automaticamente; confira os eventos abaixo.</Alert>}

      <div className="sec-top mt">
        <Card className="score-card">
          <div className="score">
            <div className="gauge" style={{ ['--p' as string]: d.posture.score, ['--c' as string]: tone }} role="img" aria-label={`Postura de segurança: ${d.posture.score} de 100`}>
              <div><b>{d.posture.score}</b><small className="muted">de 100</small></div>
            </div>
            <div>
              <h3 style={{ fontSize: 16 }}>Postura de segurança</h3>
              <p className="muted" style={{ margin: '6px 0 10px', fontSize: 14 }}>Verificada agora no banco, no storage e na configuração.</p>
              <div className="row" style={{ gap: 6 }}>
                <Badge tone="ok">{d.posture.checks.length - fails.length - warns.length} protegidas</Badge>
                {warns.length > 0 && <Badge tone="warn">{warns.length} atenção</Badge>}
                {fails.length > 0 && <Badge tone="bad">{fails.length} falha</Badge>}
              </div>
            </div>
          </div>
        </Card>
        <div className="grid sec-kpis">
          <Kpi icon="shield" label="Ataques barrados" value={n(k.rateLimited + k.blockedHits)} delta={<div className="delta">{n(k.rateLimited)} por limite · {n(k.blockedHits)} por bloqueio</div>} />
          <Kpi icon="key" label="Logins com erro" value={n(k.failedLogins)} delta={<div className="delta">{n(k.unknownEmail)} com e-mail inexistente</div>} />
          <Kpi icon="lock" label="Contas travadas" value={n(k.lockedAccounts)} delta={<div className="delta">{n(k.autoBlocked)} IP(s) bloqueado(s) automaticamente</div>} />
          <Kpi icon="ban" label="IPs bloqueados agora" value={n(k.blockedNow)} delta={<div className="delta">{n(k.reuseDetected)} roubo(s) de sessão detectado(s)</div>} />
          <Kpi icon="users" label="Sessões ativas" value={n(k.activeSessions)} delta={<div className="delta">{n(k.sessionUsers)} usuário(s) · {n(k.okLogins)} logins no período</div>} />
          <Kpi icon="doc" label="Acessos a dados sensíveis" value={n(k.piiAccess)} delta={<div className="delta">CPF completo, selfie, PDF e exportação</div>} />
        </div>
      </div>

      <div className="grid gm mt">
        <Card title="Barreiras de proteção">
          {groups.map((g) => (
            <div key={g} className="chk-g">
              <div className="nav-g" style={{ padding: '10px 0 2px' }}>{g}</div>
              <div className="list checks">
                {d.posture.checks.filter((c) => c.group === g).map((c) => (
                  <div className="li" key={c.id}>
                    <span className={`sdot ${c.status}`} aria-hidden="true" />
                    <div className="tx"><b>{c.label}</b><span className="t2">{c.detail}</span></div>
                    <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </Card>
        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title="Tentativas suspeitas por dia">
            <div className="sbars" role="list" aria-label="Logins com erro e requisições barradas por dia">
              {d.series.map((s) => (
                <div className="sbc" role="listitem" key={s.day} aria-label={`${dayLabel(s.day)}: ${s.failed} logins com erro, ${s.limited} barradas`}>
                  <span className="bv">{s.failed + s.limited || ''}</span>
                  <div className="sbt">
                    <div className="sb lim" style={{ height: `${(s.limited / max) * 100}%` }} />
                    <div className="sb fail" style={{ height: `${(s.failed / max) * 100}%` }} />
                  </div>
                  <span className="bl">{days === 30 && d.series.length > 14 && Number(s.day.slice(8)) % 3 !== 1 ? '' : dayLabel(s.day)}</span>
                </div>
              ))}
            </div>
            <div className="leg" style={{ display: 'flex', gap: 14, marginTop: 10, fontSize: 13 }}>
              <span><i className="lg fail" />Login com erro</span><span><i className="lg lim" />Barrada (limite ou bloqueio)</span>
            </div>
          </Card>
          <Card title="Criptografia dos dados" action={<Badge tone="brand">Chave ativa {d.encryption.activeKey}</Badge>}>
            {!d.encryption.fields.length ? <Empty>Nenhum dado pessoal guardado ainda.</Empty> : (
              <div className="list">
                {d.encryption.fields.map((f) => (
                  <div className="li" key={f.field}>
                    <div className="tx"><b>{f.field}</b><span className="t2">{n(f.total)} valor(es) · AES-256-GCM · {Object.entries(f.byVersion).map(([v, c]) => `${v}: ${n(c)}`).join(', ')}</span></div>
                    <Badge tone={f.invalid ? 'bad' : 'ok'}>{f.invalid ? `${f.invalid} em claro` : 'Cifrado'}</Badge>
                  </div>
                ))}
                <div className="li">
                  <div className="tx"><b>Selfies no storage</b><span className="t2">{d.encryption.selfies.sampled ? `${d.encryption.selfies.sampled} mais recentes conferidas` : 'Nenhuma ainda'}</span></div>
                  <Badge tone={d.encryption.selfies.plain ? 'bad' : 'ok'}>{d.encryption.selfies.plain ? 'Legível' : 'Cifrado'}</Badge>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      <div className="grid gm mt">
        <Card title="IPs suspeitos" action={<Button size="sm" icon="ban" onClick={() => setBlockIp('')}>Bloquear IP</Button>}>
          <DataTable
            rows={d.topIps.map((r) => ({ ...r, id: r.ip }))}
            empty="Nenhuma tentativa suspeita no período."
            columns={[
              { key: 'ip', label: 'IP', render: (r) => <><b className="mono">{r.ip}</b>{r.ip === d.me.ip && <span className="t2">você</span>}</> },
              { key: 'f', label: 'Logins com erro', num: true, render: (r) => n(r.failed) },
              { key: 'l', label: 'Barradas', num: true, render: (r) => n(r.limited) },
              { key: 't', label: 'Última', render: (r) => (r.lastAt ? fDateTime(r.lastAt) : '—') },
              { key: 'a', label: 'Ação', render: (r) => (r.blocked ? <Button size="sm" onClick={() => unblock(r.ip)}>Desbloquear</Button> : r.ip === d.me.ip ? <span className="muted">—</span> : <Button size="sm" variant="danger" onClick={() => setBlockIp(r.ip)}>Bloquear</Button>) },
            ]}
          />
        </Card>
        <Card title="IPs bloqueados">
          {!d.blocked.length ? <Empty>Nenhum IP bloqueado agora.</Empty> : (
            <div className="list">
              {d.blocked.map((b) => (
                <div className="li" key={b.ip}>
                  <div className="tx">
                    <b className="mono">{b.ip}</b> {b.auto ? <Badge tone="warn">Automático</Badge> : <Badge>Manual</Badge>}
                    <span className="t2">{b.reason} · por {b.by} · {fDateTime(b.at)} · libera em {left(b.expiresInSec)}</span>
                  </div>
                  <Button size="sm" onClick={() => unblock(b.ip)}>Desbloquear</Button>
                </div>
              ))}
            </div>
          )}
          {d.targeted.length > 0 && (
            <>
              <div className="sep" />
              <h3 style={{ fontSize: 16, marginBottom: 6 }}>Contas mais visadas</h3>
              <div className="list">
                {d.targeted.map((t) => (
                  <div className="li" key={t.userId}>
                    <div className="tx"><b>{t.name}</b><span className="t2">{t.email} · {t.tenant}</span></div>
                    <span className="num"><b>{n(t.failed)}</b> erro(s)</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>

      <Card title="Sessões ativas" className="mt">
        <DataTable
          rows={d.sessions.map((s) => ({ ...s, id: s.userId }))}
          empty="Nenhuma sessão ativa."
          columns={[
            { key: 'u', label: 'Usuário', render: (s) => <><b>{s.name}</b><span className="t2">{s.email}</span></> },
            { key: 'l', label: 'Loja', render: (s) => <>{s.tenant}<span className="t2">{ROLE_LABEL[s.role ?? ''] ?? ''}</span></> },
            { key: 'c', label: 'Sessões', num: true, render: (s) => s.count },
            { key: 'd', label: 'Último acesso', render: (s) => <>{device(s.lastUa)}<span className="t2 mono">{s.lastIp ?? '—'}{s.lastAt ? ` · ${fDateTime(s.lastAt)}` : ''}</span></> },
            { key: 'a', label: 'Ação', render: (s) => <Button size="sm" variant="danger" onClick={() => setRevoke(s)}>Encerrar sessões</Button> },
          ]}
        />
      </Card>

      <Card title="Eventos de segurança" className="mt">
        <div className="chips" role="group" aria-label="Filtrar eventos" style={{ marginBottom: 8 }}>
          {FILTERS.map(([v, l]) => <button key={v} className="chip" aria-pressed={filter === v} onClick={() => setFilter(v)}>{l}</button>)}
        </div>
        {!ev.data ? <Spinner /> : !ev.data.pages[0]?.items.length ? <Empty>Nenhum evento neste filtro.</Empty> : (
          <div className="evs">
            {ev.data.pages.flatMap((p) => p.items).map((e) => (
              <div className="ev" key={e.id}>
                <Badge tone={SEV[e.severity].tone}>{SEV[e.severity].label}</Badge>
                <div className="tx">
                  <b>{ACTION[e.action] ?? e.action}</b>
                  <span className="t2">{[e.actor, e.tenant, detail(e)].filter(Boolean).join(' · ')}</span>
                </div>
                <div className="when"><span>{fDateTime(e.at)}</span><span className="t2 mono">{e.ip ?? ''}</span></div>
              </div>
            ))}
            {ev.hasNextPage && <Button size="sm" style={{ marginTop: 12 }} loading={ev.isFetchingNextPage} onClick={() => void ev.fetchNextPage()}>Carregar mais</Button>}
          </div>
        )}
      </Card>

      {blockIp !== null && <BlockModal initialIp={blockIp} myIp={d.me.ip} onClose={() => setBlockIp(null)} onDone={() => { setBlockIp(null); refresh(); }} />}
      {revoke && (
        <Confirm
          title="Encerrar sessões"
          danger
          confirmLabel="Encerrar agora"
          message={revoke.userId === user?.id
            ? 'Isso encerra todas as suas sessões, inclusive esta. Você vai precisar entrar de novo.'
            : `${revoke.name} sai de todos os aparelhos na hora e precisa entrar de novo. Use se suspeitar que a conta foi invadida (e peça a troca da senha).`}
          onClose={() => setRevoke(null)}
          onConfirm={async () => {
            try {
              const r = await api<{ sessions: number }>(`/api/admin/security/users/${revoke.userId}/revoke-sessions`, { method: 'POST' });
              toast(`${r.sessions} sessão(ões) encerrada(s)`);
              refresh();
            } catch (e) {
              toast(e instanceof ApiError ? e.message : 'Erro', true);
            }
          }}
        />
      )}
    </>
  );
}

function BlockModal({ initialIp, myIp, onClose, onDone }: { initialIp: string; myIp: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [ip, setIp] = useState(initialIp);
  const [hours, setHours] = useState('24');
  const [reason, setReason] = useState(initialIp ? 'Tentativas suspeitas de login' : '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/api/admin/security/blocked-ips', { body: { ip: ip.trim(), hours: Number(hours), reason: reason.trim() } });
      toast(`IP ${ip.trim()} bloqueado`);
      onDone();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Bloquear IP" onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="danger" loading={busy} disabled={!ip.trim() || reason.trim().length < 3} onClick={submit}>Bloquear</Button></>}>
      <div className="fgrid">
        <TextField label="Endereço IP" span value={ip} onChange={(e) => setIp(e.target.value)} placeholder="Ex.: 203.0.113.45" hint={`Seu IP agora: ${myIp} (não pode ser bloqueado).`} />
        <SelectField label="Duração" value={hours} onChange={(e) => setHours(e.target.value)}>
          <option value="1">1 hora</option><option value="24">24 horas</option><option value="168">7 dias</option><option value="720">30 dias</option><option value="2160">90 dias</option>
        </SelectField>
        <TextField label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <p className="hint">O IP recebe "acesso bloqueado" em todas as telas e na API, inclusive no link de assinatura.</p>
    </Modal>
  );
}

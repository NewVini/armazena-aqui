import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { brl } from '../../lib/format';
import { Alert, Badge, Button, Card, Field, PageHead, Spinner, TextField, Toggle, copyText, useToast } from '../../components/ui';

type SecretKey = 'imeiToken' | 'cpfToken' | 'mpAccessToken' | 'mpWebhookSecret';
interface Config {
  imei: { mode: 'manual' | 'api' | 'mock'; apiUrl: string };
  cpf: { enabled: boolean; urlTemplate: string };
  mercadoPago: { enabled: boolean; price: number; reason: string };
}
interface View { config: Config; secrets: Record<SecretKey, { set: boolean; hint: string | null }>; webhookUrl: string }

const IMEI_MODES: Array<[Config['imei']['mode'], string, string]> = [
  ['manual', 'Base nacional (guiada)', 'O atendente abre a consulta oficial da Anatel/ABR Telecom e registra o resultado. Funciona sem contratar nada.'],
  ['api', 'Provedor contratado (automático)', 'A consulta é feita direto pela API do provedor. Precisa de endereço e token.'],
  ['mock', 'Simulação (só para testes)', 'Responde "sem restrição" para quase tudo. Não use com clientes reais.'],
];

function SecretField({ label, k, view, value, onChange, hint }: { label: string; k: SecretKey; view: View; value: string | undefined; onChange: (v: string | undefined) => void; hint?: string }) {
  const s = view.secrets[k];
  return (
    <Field label={label} htmlFor={`sec-${k}`} hint={value === '' ? 'Será apagado ao salvar.' : hint}>
      <div className="row">
        <input id={`sec-${k}`} className="input" type="password" autoComplete="off" placeholder={s.set ? `Definido (${s.hint}). Digite para trocar.` : 'Não definido'} value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)} />
        {s.set && value === undefined && <Button size="sm" variant="ghost" onClick={() => onChange('')}>Apagar</Button>}
      </div>
    </Field>
  );
}

export default function Integrations() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-integrations'], queryFn: () => api<View>('/api/admin/integrations') });
  const [c, setC] = useState<Config | null>(null);
  const [secrets, setSecrets] = useState<Partial<Record<SecretKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string; test?: boolean } | null>(null);
  useEffect(() => {
    if (q.data) setC(q.data.config);
  }, [q.data]);
  if (!q.data || !c) return <Spinner />;
  const v = q.data;
  const dirty = JSON.stringify(c) !== JSON.stringify(v.config) || Object.values(secrets).some((x) => x !== undefined);
  const sec = (k: SecretKey) => (val: string | undefined) => setSecrets((s) => ({ ...s, [k]: val }));

  const save = async () => {
    setBusy(true);
    try {
      await api('/api/admin/integrations', { method: 'PUT', body: { config: c, secrets } });
      setSecrets({});
      toast('Integrações salvas');
      await qc.invalidateQueries({ queryKey: ['admin-integrations'] });
      await qc.invalidateQueries({ queryKey: ['imei-provider'] });
    } catch (e) {
      toast(e instanceof ApiError ? (e.details ? 'Confira os campos: há algum valor inválido.' : e.message) : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };
  const testMp = async () => {
    setTest(null);
    try {
      setTest(await api('/api/admin/integrations/test-mercadopago', { method: 'POST' }));
    } catch {
      setTest({ ok: false, message: 'Não foi possível testar' });
    }
  };
  const mpReady = v.secrets.mpAccessToken.set;

  return (
    <>
      <PageHead title="Integrações" sub="Cobrança das lojas, consulta de IMEI e consulta de CPF. Tokens ficam cifrados e nunca aparecem de novo nesta tela." actions={<Button variant="primary" icon="check" loading={busy} disabled={!dirty} onClick={save}>{dirty ? 'Salvar' : 'Salvo'}</Button>} />
      <div className="grid gm">
        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title="Cobrança: Mercado Pago" action={c.mercadoPago.enabled && mpReady ? <Badge tone="ok">Ativa</Badge> : <Badge>Desligada</Badge>}>
            <Toggle label="Cobrar as lojas pelo Mercado Pago" hint="A loja assina em Configurações → Assinatura e paga com cartão ou saldo do Mercado Pago. A cobrança se repete todo mês." checked={c.mercadoPago.enabled} onChange={(x) => setC({ ...c, mercadoPago: { ...c.mercadoPago, enabled: x } })} />
            <div className="fgrid" style={{ marginTop: 12 }}>
              <TextField label="Valor mensal (R$)" type="number" min={1} step="0.01" value={c.mercadoPago.price} onChange={(e) => setC({ ...c, mercadoPago: { ...c.mercadoPago, price: Number(e.target.value) || 0 } })} hint={brl(c.mercadoPago.price)} />
              <TextField label="Descrição na fatura" maxLength={80} value={c.mercadoPago.reason} onChange={(e) => setC({ ...c, mercadoPago: { ...c.mercadoPago, reason: e.target.value } })} />
              <div className="span"><SecretField label="Access Token (produção)" k="mpAccessToken" view={v} value={secrets.mpAccessToken} onChange={sec('mpAccessToken')} hint="Mercado Pago → Suas integrações → Credenciais de produção. Começa com APP_USR-." /></div>
              <div className="span"><SecretField label="Chave secreta do webhook" k="mpWebhookSecret" view={v} value={secrets.mpWebhookSecret} onChange={sec('mpWebhookSecret')} hint="Suas integrações → Webhooks → Assinatura secreta. Confere que o aviso veio mesmo do Mercado Pago." /></div>
            </div>
            <Field label="Endereço do webhook (cole no Mercado Pago, evento Planos e assinaturas)">
              <div className="row"><code className="linkbox mono" style={{ flex: 1, margin: 0 }}>{v.webhookUrl}</code><Button size="sm" icon="copy" onClick={() => copyText(v.webhookUrl, toast, 'Endereço copiado')}>Copiar</Button></div>
            </Field>
            <div className="row" style={{ marginTop: 12 }}>
              <Button size="sm" icon="refresh" disabled={!mpReady} onClick={testMp}>Testar conexão</Button>
              {!mpReady && <span className="hint" style={{ margin: 0 }}>Salve o token para testar.</span>}
            </div>
            {test && <Alert tone={test.ok ? (test.test ? 'warn' : 'ok') : 'bad'} icon={test.ok ? 'check' : 'alert'} title={test.message}>{test.ok && test.test ? 'Token de teste: nenhuma cobrança real será feita.' : undefined}</Alert>}
          </Card>

          <Card title="Consulta de IMEI">
            <div className="list">
              {IMEI_MODES.map(([k, l, d]) => (
                <label key={k} className="li radio-li">
                  <input type="radio" name="imei-mode" checked={c.imei.mode === k} onChange={() => setC({ ...c, imei: { ...c.imei, mode: k } })} />
                  <div className="tx"><b>{l}</b><span className="t2">{d}</span></div>
                </label>
              ))}
            </div>
            {c.imei.mode === 'api' && (
              <div className="fgrid" style={{ marginTop: 10 }}>
                <TextField label="Endereço da API do provedor" span placeholder="https://api.provedor.com.br/imei" value={c.imei.apiUrl} onChange={(e) => setC({ ...c, imei: { ...c.imei, apiUrl: e.target.value } })} hint='Recebe POST {"imei"} e responde {"status": "regular" | "blocked", "reason", "protocol", "model"}.' />
                <div className="span"><SecretField label="Token do provedor" k="imeiToken" view={v} value={secrets.imeiToken} onChange={sec('imeiToken')} /></div>
              </div>
            )}
          </Card>

          <Card title="Consulta de CPF (preenche o nome do vendedor)">
            <Toggle label="Buscar o nome pelo CPF" hint="Usado quando o vendedor ainda não está na base da loja. Exige um provedor pago de consulta de CPF." checked={c.cpf.enabled} onChange={(x) => setC({ ...c, cpf: { ...c.cpf, enabled: x } })} />
            {c.cpf.enabled && (
              <div className="fgrid" style={{ marginTop: 12 }}>
                <TextField label="Endereço do provedor" span placeholder="https://api.provedor.com.br/{token}/cpf/{cpf}" value={c.cpf.urlTemplate} onChange={(e) => setC({ ...c, cpf: { ...c.cpf, urlTemplate: e.target.value } })} hint="Use {cpf} no lugar do número e {token} se o provedor pedir o token na URL. Sem {token}, ele vai no cabeçalho Authorization." />
                <div className="span"><SecretField label="Token do provedor" k="cpfToken" view={v} value={secrets.cpfToken} onChange={sec('cpfToken')} /></div>
              </div>
            )}
          </Card>
        </div>

        <Card title="Como funciona" className="sticky">
          <dl className="dl" style={{ gridTemplateColumns: '1fr' }}>
            <dt>Cobrança</dt><dd style={{ textAlign: 'left', fontWeight: 400 }}>A loja clica em "Assinar" e paga no Mercado Pago. Cada aviso do Mercado Pago é conferido direto na API dele: assinatura autorizada ativa a loja; pagamento recusado ou pausado deixa a loja como inadimplente.</dd>
            <dt>IMEI</dt><dd style={{ textAlign: 'left', fontWeight: 400 }}>No modo guiado, o resultado fica registrado com o nome do atendente e vai para o contrato. A compra continua bloqueada se o aparelho tiver restrição.</dd>
            <dt>CPF</dt><dd style={{ textAlign: 'left', fontWeight: 400 }}>Mesmo sem provedor, o CPF de quem já vendeu para a loja preenche todos os dados, e o CEP preenche o endereço.</dd>
          </dl>
        </Card>
      </div>
    </>
  );
}

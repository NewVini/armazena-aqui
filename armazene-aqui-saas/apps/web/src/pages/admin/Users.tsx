import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fDateTime, initials, ROLE_LABEL } from '../../lib/format';
import { Alert, Badge, Button, Card, Confirm, DataTable, Modal, PageHead, SelectField, Spinner, TextField, copyText, useToast } from '../../components/ui';

interface U { id: string; name: string; email: string; role: string; active: boolean; lastLoginAt: string | null; purchases: number; mfa: boolean }

export default function Users() {
  const { user, can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['users'], queryFn: () => api<U[]>('/api/users') });
  const [invite, setInvite] = useState(false);
  const [temp, setTemp] = useState<{ email: string; pass: string } | null>(null);

  const [reset, setReset] = useState<U | null>(null);
  const toggle = async (u: U) => {
    try {
      await api(`/api/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } });
      toast(u.active ? 'Acesso desativado na hora' : 'Acesso reativado');
      qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    }
  };

  return (
    <>
      <PageHead title="Usuários" sub="Quem acessa a loja e com qual permissão." actions={<Button variant="primary" icon="plus" onClick={() => setInvite(true)}>Adicionar usuário</Button>} />
      <Card>
        {!q.data ? <Spinner /> : (
          <DataTable
            rows={q.data}
            columns={[
              { key: 'n', label: 'Nome', render: (u) => <div className="row" style={{ flexWrap: 'nowrap' }}><span className="av" style={{ width: 34, height: 34, fontSize: 12.5 }}>{initials(u.name)}</span><span><b>{u.name}</b><span className="t2">{u.email}</span></span></div> },
              { key: 'r', label: 'Perfil', render: (u) => ROLE_LABEL[u.role] },
              { key: 'p', label: 'Compras feitas', num: true, render: (u) => u.purchases },
              { key: 'l', label: 'Último acesso', render: (u) => (u.lastLoginAt ? fDateTime(u.lastLoginAt) : 'Nunca') },
              { key: 's', label: 'Status', render: (u) => <Badge tone={u.active ? 'ok' : 'neutral'}>{u.active ? 'Ativo' : 'Inativo'}</Badge> },
              { key: 'm', label: '2 etapas', render: (u) => <Badge tone={u.mfa ? 'ok' : 'neutral'}>{u.mfa ? 'Ativa' : 'Não'}</Badge> },
              { key: 'a', label: 'Ação', render: (u) => (u.id === user?.id ? <span className="hint">Você</span> : <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><Button size="sm" onClick={() => toggle(u)}>{u.active ? 'Desativar' : 'Reativar'}</Button>{u.mfa && <Button size="sm" onClick={() => setReset(u)}>Redefinir 2 etapas</Button>}</div>) },
            ]}
          />
        )}
        <div className="sep" />
        <div className="grid g3">
          {[['Proprietário', 'Tudo da loja, inclusive usuários e dados da empresa.'], ['Gerente', 'Compras, contratos, modelos, preços, relatórios, marca e usuários.'], ['Atendente', 'Faz compras, consulta IMEI e acompanha contratos. Não altera modelos nem preços.']].map(([r, d]) => (
            <div key={r}><b>{r}</b><p className="hint" style={{ margin: '4px 0 0' }}>{d}</p></div>
          ))}
        </div>
      </Card>
      {reset && (
        <Confirm
          title="Redefinir verificação em duas etapas"
          message={`${reset.name} perdeu o celular e os códigos de recuperação? A pessoa passa a entrar só com a senha e deve ativar de novo. As sessões abertas dela são encerradas.`}
          confirmLabel="Redefinir"
          danger
          onClose={() => setReset(null)}
          onConfirm={async () => {
            try {
              await api(`/api/users/${reset.id}/reset-2fa`, { method: 'POST' });
              toast('Verificação em duas etapas redefinida');
              qc.invalidateQueries({ queryKey: ['users'] });
            } catch (e) {
              toast(e instanceof ApiError ? e.message : 'Não foi possível redefinir', true);
            }
            setReset(null);
          }}
        />
      )}
      {invite && <InviteModal canOwner={can('OWNER')} onClose={() => setInvite(false)} onCreated={(email, pass) => { setInvite(false); setTemp({ email, pass }); qc.invalidateQueries({ queryKey: ['users'] }); }} />}
      {temp && (
        <Modal title="Usuário criado" onClose={() => setTemp(null)} footer={<Button variant="primary" onClick={() => setTemp(null)}>Entendi</Button>}>
          <Alert tone="warn" icon="key" title="Senha temporária exibida uma única vez">Entregue por um canal seguro. No primeiro acesso, a pessoa precisa criar uma senha própria.</Alert>
          <dl className="dl" style={{ marginTop: 16 }}><dt>E-mail</dt><dd>{temp.email}</dd><dt>Senha temporária</dt><dd className="mono">{temp.pass}</dd></dl>
          <Button size="sm" icon="copy" style={{ marginTop: 12 }} onClick={() => copyText(temp.pass, toast, 'Senha copiada')}>Copiar senha</Button>
        </Modal>
      )}
    </>
  );
}

function InviteModal({ canOwner, onClose, onCreated }: { canOwner: boolean; onClose: () => void; onCreated: (email: string, pass: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', email: '', role: 'ATTENDANT' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ user: { email: string }; temporaryPassword: string }>('/api/users', { body: f });
      onCreated(r.user.email, r.temporaryPassword);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Adicionar usuário" onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} onClick={submit}>Adicionar</Button></>}>
      <TextField label="Nome" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <TextField label="E-mail" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <SelectField label="Perfil" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
        <option value="ATTENDANT">Atendente</option>
        <option value="MANAGER">Gerente</option>
        {canOwner && <option value="OWNER">Proprietário</option>}
      </SelectField>
    </Modal>
  );
}

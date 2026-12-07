import { useState, type FormEvent } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, type IconName } from './Icon';
import { useAuth } from '../lib/auth';
import { useBranding } from '../lib/branding';
import { api } from '../lib/api';
import { initials, ROLE_LABEL } from '../lib/format';

type Item = { to: string; label: string; icon: IconName; min?: 'MANAGER' | 'OWNER' | 'PLATFORM_ADMIN'; tenant?: boolean };
const NAV: Array<[string, Item[]]> = [
  ['Operação', [
    { to: '/', label: 'Início', icon: 'home', tenant: true },
    { to: '/compras/nova', label: 'Nova compra', icon: 'plus', tenant: true },
    { to: '/contratos', label: 'Contratos', icon: 'doc', tenant: true },
    { to: '/imei', label: 'Consulta IMEI', icon: 'shield', tenant: true },
  ]],
  ['Base de dados', [
    { to: '/aparelhos', label: 'Aparelhos', icon: 'phone', tenant: true },
    { to: '/vendedores', label: 'Vendedores', icon: 'users', tenant: true },
    { to: '/relatorios', label: 'Relatórios e BI', icon: 'chart', tenant: true },
  ]],
  ['Configurações', [
    { to: '/modelos', label: 'Modelos de contrato', icon: 'edit', tenant: true },
    { to: '/precos', label: 'Tabela de preços', icon: 'tag', tenant: true, min: 'MANAGER' },
    { to: '/config/marca', label: 'Marca e aparência', icon: 'palette', tenant: true, min: 'MANAGER' },
    { to: '/config/usuarios', label: 'Usuários', icon: 'key', tenant: true, min: 'MANAGER' },
    { to: '/config/assinatura', label: 'Assinatura', icon: 'wallet', tenant: true, min: 'OWNER' },
  ]],
  ['Plataforma', [
    { to: '/plataforma/painel', label: 'Painel', icon: 'chart', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/lojas', label: 'Lojas (SaaS)', icon: 'store', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/contratos', label: 'Contratos', icon: 'doc', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/site', label: 'Site e cadastro', icon: 'palette', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/integracoes', label: 'Integrações', icon: 'refresh', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/seguranca', label: 'Segurança', icon: 'lock', min: 'PLATFORM_ADMIN' },
    { to: '/plataforma/defesas', label: 'Defesas', icon: 'shield', min: 'PLATFORM_ADMIN' },
  ]],
];

export function Layout() {
  const { user, can, logout } = useAuth();
  const brand = useBranding();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState('');
  const hasTenant = !!user?.tenantId;

  const pending = useQuery({
    queryKey: ['contracts', 'pending-count'],
    queryFn: () => api<{ counts: Record<string, number> }>('/api/contracts?pageSize=1'),
    enabled: hasTenant,
    refetchInterval: 60_000,
    select: (d) => d.counts.PENDING ?? 0,
  });

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    nav(`/aparelhos?q=${encodeURIComponent(q)}`);
  };

  return (
    <div className={`app${open ? ' nav-open' : ''}`} onClick={(e) => open && e.target === e.currentTarget && setOpen(false)}>
      <aside className="side" aria-label="Menu principal">
        <div className="logo">
          <span className="mark">{brand.logoUrl ? <img src={brand.logoUrl} alt="" /> : initials(brand.displayName)}</span>
          <span>{brand.displayName}</span>
        </div>
        <nav className="nav">
          {NAV.map(([group, items]) => {
            const visible = items.filter((i) => (!i.tenant || hasTenant) && (!i.min || can(i.min)));
            if (!visible.length) return null;
            return (
              <div key={group}>
                <div className="nav-g">{group}</div>
                {visible.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.to === '/'} onClick={() => setOpen(false)}>
                    <Icon name={i.icon} />{i.label}
                    {i.to === '/contratos' && !!pending.data && <span className="cnt">{pending.data}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="side-foot hint">{brand.company.plan ? `Plano ${brand.company.plan.toLowerCase()}` : 'Painel da plataforma'}</div>
      </aside>
      <div>
        <header className="top">
          <button className="x hamb" aria-label="Abrir menu" onClick={() => setOpen(true)}><Icon name="menu" /></button>
          {hasTenant && (
            <form className="search" role="search" onSubmit={onSearch}>
              <Icon name="search" />
              <input className="input" type="search" placeholder="Buscar IMEI, CPF, nome ou código" aria-label="Busca geral" value={q} onChange={(e) => setQ(e.target.value)} />
            </form>
          )}
          <div className="who">
            <span className="nm" style={{ textAlign: 'right' }}><b>{user?.name}</b><small>{ROLE_LABEL[user?.role ?? '']}</small></span>
            <button className="av" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>{initials(user?.name ?? '')}</button>
          </div>
          {menu && (
            <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
              <button role="menuitem" onClick={() => { setMenu(false); nav('/senha'); }}><Icon name="key" />Trocar senha</button>
              {(user?.role === 'PLATFORM_ADMIN' || user?.mfa || user?.mfaRequired) && <button role="menuitem" onClick={() => { setMenu(false); nav('/conta/seguranca'); }}><Icon name="shield" />Verificação em duas etapas</button>}
              <button role="menuitem" onClick={() => void logout()}><Icon name="logout" />Sair</button>
            </div>
          )}
        </header>
        <main className="main" id="conteudo">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

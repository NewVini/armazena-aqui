import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { BrandingProvider } from './lib/branding';
import { PlatformThemeProvider, usePublicSite } from './lib/theme';
import { MfaGate } from './components/TwoFactor';
import { TermsGate } from './components/TermsGate';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';

// Cada tela é carregada sob demanda (code splitting): o primeiro carregamento fica leve.
const Login = lazy(() => import('./pages/Login'));
const ChangePassword = lazy(() => import('./pages/ChangePassword'));
const AccountSecurity = lazy(() => import('./pages/AccountSecurity'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const NewPurchase = lazy(() => import('./pages/NewPurchase'));
const Contracts = lazy(() => import('./pages/Contracts'));
const Devices = lazy(() => import('./pages/Devices'));
const Sellers = lazy(() => import('./pages/Sellers'));
const ImeiCheck = lazy(() => import('./pages/ImeiCheck'));
const Reports = lazy(() => import('./pages/Reports'));
const Templates = lazy(() => import('./pages/Templates'));
const Pricing = lazy(() => import('./pages/Pricing'));
const BrandingPage = lazy(() => import('./pages/admin/BrandingPage'));
const Users = lazy(() => import('./pages/admin/Users'));
const Tenants = lazy(() => import('./pages/admin/Tenants'));
const Security = lazy(() => import('./pages/admin/Security'));
const PlatformPanel = lazy(() => import('./pages/admin/Panel'));
const ContractTemplates = lazy(() => import('./pages/admin/ContractTemplates'));
const Defense = lazy(() => import('./pages/admin/Defense'));
const SitePage = lazy(() => import('./pages/admin/Site'));
const Integrations = lazy(() => import('./pages/admin/Integrations'));
const Billing = lazy(() => import('./pages/admin/Billing'));
const Landing = lazy(() => import('./pages/public/Landing'));
const Legal = lazy(() => import('./pages/public/Legal'));
const Sign = lazy(() => import('./pages/public/Sign'));

function Protected({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  const legalVersion = usePublicSite().data?.legalVersion;
  const loc = useLocation();
  if (!ready) return <Spinner />;
  // Visitante na raiz vê a página de apresentação e cadastro; nas demais rotas, vai para o login.
  if (!user) return loc.pathname === '/' ? <Landing /> : <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (user.mustChangePassword && loc.pathname !== '/senha') return <Navigate to="/senha" replace />;
  // Termos e Política em versão nova: aceite antes de usar o painel.
  if (legalVersion && user.termsVersion !== legalVersion && !user.mustChangePassword) return <TermsGate version={legalVersion} />;
  // Perfil com 2FA obrigatório: o servidor recusa tudo sem ele; aqui a pessoa escaneia antes de seguir.
  if (user.mfaRequired && !user.mfa && !user.mustChangePassword) return <MfaGate />;
  return <>{children}</>;
}

/** Telas da plataforma: quem está numa conta de loja vê por que não abre e pode trocar de conta (volta para cá depois). */
function AdminOnly() {
  const { user, logout } = useAuth();
  if (user?.role === 'PLATFORM_ADMIN') return <Outlet />;
  return (
    <div className="card" style={{ maxWidth: 520, margin: '24px auto' }}>
      <h1 style={{ fontSize: 22, margin: '0 0 8px' }}>Tela só do administrador</h1>
      <p style={{ marginTop: 0 }}>Você entrou como <b>{user?.name}</b> ({user?.email}), que é uma conta de loja. Para abrir esta tela, saia e entre com a conta de administrador da plataforma.</p>
      <div className="row"><button className="btn primary" onClick={() => void logout()}>Sair e entrar como admin</button><Link className="btn" to="/">Voltar para a loja</Link></div>
    </div>
  );
}

function Home() {
  const { user } = useAuth();
  return user?.tenantId ? <Dashboard /> : <Navigate to="/plataforma/painel" replace />;
}

export function App() {
  return (
    <PlatformThemeProvider>
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/assinar/:token" element={<Sign />} />
        <Route path="/cadastro" element={<Landing focusSignup />} />
        <Route path="/site" element={<Landing />} />
        <Route path="/termos" element={<Legal kind="termos" />} />
        <Route path="/privacidade" element={<Legal kind="privacidade" />} />
        <Route
          element={
            <Protected>
              <BrandingProvider>
                <Layout />
              </BrandingProvider>
            </Protected>
          }
        >
          <Route index element={<Home />} />
          <Route path="senha" element={<ChangePassword />} />
          <Route path="conta/seguranca" element={<AccountSecurity />} />
          <Route path="compras/nova" element={<NewPurchase />} />
          <Route path="contratos" element={<Contracts />} />
          <Route path="aparelhos" element={<Devices />} />
          <Route path="vendedores" element={<Sellers />} />
          <Route path="imei" element={<ImeiCheck />} />
          <Route path="relatorios" element={<Reports />} />
          <Route path="modelos" element={<Templates />} />
          <Route path="precos" element={<Pricing />} />
          <Route path="config/marca" element={<BrandingPage />} />
          <Route path="config/usuarios" element={<Users />} />
          <Route element={<AdminOnly />}>
            <Route path="plataforma/lojas" element={<Tenants />} />
            <Route path="plataforma/seguranca" element={<Security />} />
            <Route path="plataforma/painel" element={<PlatformPanel />} />
            <Route path="plataforma/contratos" element={<ContractTemplates />} />
            <Route path="plataforma/defesas" element={<Defense />} />
            <Route path="plataforma/site" element={<SitePage />} />
            <Route path="plataforma/integracoes" element={<Integrations />} />
          </Route>
          <Route path="config/assinatura" element={<Billing />} />
          <Route path="*" element={<p className="empty">Página não encontrada.</p>} />
        </Route>
      </Routes>
    </Suspense>
    </PlatformThemeProvider>
  );
}

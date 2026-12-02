import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { usePublicSite, type Legal as LegalData } from '../../lib/theme';
import { openCookieSettings } from '../../lib/consent';
import { CookieConsent } from '../../components/CookieConsent';

const fmtDate = (v: string) => new Date(`${v}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });

/** Termos de Uso e Política de Privacidade. Texto-base: revisar com o jurídico antes de considerar definitivo. */
export default function Legal({ kind }: { kind: 'termos' | 'privacidade' }) {
  const q = usePublicSite();
  const legal: LegalData = q.data?.legal ?? { company: 'Contrato Salvo', document: '', address: '', email: '', dpoName: '', dpoEmail: '', forumCity: '' };
  const version = q.data?.legalVersion ?? '';
  const title = kind === 'termos' ? 'Termos de Uso' : 'Política de Privacidade';

  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · Contrato Salvo`;
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    return () => {
      document.title = prev;
    };
  }, [title]);

  return (
    <div className="legal">
      <header className="legal-nav">
        <div className="legal-in legal-nav-in">
          <Link to="/" className="logo" style={{ padding: 0 }}><span className="mark">CS</span><span>Contrato Salvo</span></Link>
          <nav>
            <Link to="/termos" aria-current={kind === 'termos' ? 'page' : undefined}>Termos de Uso</Link>
            <Link to="/privacidade" aria-current={kind === 'privacidade' ? 'page' : undefined}>Privacidade</Link>
            <Link className="btn sm" to="/login">Entrar</Link>
          </nav>
        </div>
      </header>
      <main className="legal-in legal-doc">
        <p className="legal-kicker">LGPD · Lei nº 13.709/2018</p>
        <h1>{title}</h1>
        <p className="legal-meta">Versão {version || 'atual'}{version ? ` · vigente desde ${fmtDate(version)}` : ''}</p>
        {kind === 'termos' ? <Terms l={legal} /> : <Privacy l={legal} />}
      </main>
      <footer className="legal-foot">
        <div className="legal-in legal-foot-in">
          <span>© {new Date().getFullYear()} {legal.company || 'Contrato Salvo'}</span>
          <Link to="/termos">Termos de Uso</Link>
          <Link to="/privacidade">Política de Privacidade</Link>
          <button className="link" onClick={openCookieSettings}>Preferências de cookies</button>
        </div>
      </footer>
      <CookieConsent />
    </div>
  );
}

function Who({ l }: { l: LegalData }) {
  return (
    <>
      <b>{l.company || 'Contrato Salvo'}</b>
      {l.document && <>, inscrita no {l.document.replace(/\D/g, '').length === 11 ? 'CPF' : 'CNPJ'} sob o nº {l.document}</>}
      {l.address && <>, com endereço em {l.address}</>}
    </>
  );
}
const contact = (l: LegalData) => l.dpoEmail || l.email;
function Mail({ v, fallback }: { v: string; fallback: string }) {
  return v ? <a href={`mailto:${v}`}>{v}</a> : <>{fallback}</>;
}
function S({ id, n, t, children }: { id: string; n: number; t: string; children: ReactNode }) {
  return <section id={id}><h2>{n}. {t}</h2>{children}</section>;
}

function Privacy({ l }: { l: LegalData }) {
  return (
    <>
      <p className="legal-lead">Esta Política explica quais dados pessoais o Contrato Salvo trata, por que, com quem compartilha, por quanto tempo guarda e como você exerce seus direitos. Ela vale para o site, para o painel das lojas e para a tela em que o vendedor de um aparelho assina o contrato.</p>
      <nav className="legal-toc" aria-label="Nesta página">
        {['Quem somos', 'Dados que tratamos', 'Para que usamos e base legal', 'Biometria e documentos', 'Compartilhamento', 'Armazenamento e transferência', 'Por quanto tempo guardamos', 'Segurança', 'Seus direitos', 'Encarregado (DPO)', 'Cookies', 'Menores de idade', 'Incidentes', 'Alterações'].map((t, i) => (
          <a key={t} href={`#p${i + 1}`}>{i + 1}. {t}</a>
        ))}
      </nav>

      <S id="p1" n={1} t="Quem somos e nosso papel">
        <p>O Contrato Salvo é uma plataforma de <Who l={l} />, usada por lojas para consultar o IMEI de aparelhos usados, gerar contratos de compra e colher a assinatura do vendedor com selfie.</p>
        <ul>
          <li><b>Somos controladores</b> dos dados das lojas e das pessoas que usam o painel (cadastro, acesso, cobrança) e dos visitantes do site.</li>
          <li><b>Somos operadores</b> dos dados dos vendedores de aparelhos: a loja que compra o aparelho é a controladora desses dados e decide como usá-los. Tratamos esses dados só para prestar o serviço à loja, conforme as instruções dela e esta Política.</li>
        </ul>
      </S>

      <S id="p2" n={2} t="Dados que tratamos">
        <h3>Lojas e usuários do painel</h3>
        <p>Nome, e-mail, WhatsApp, CPF ou CNPJ, razão social, endereço, cidade, perfil de acesso, senha (guardada só em forma irreversível), registros de acesso (IP, data, hora e navegador) e dados da assinatura do plano. Os dados de cartão são informados direto ao Mercado Pago; não os recebemos nem guardamos.</p>
        <h3>Vendedores de aparelhos (dados tratados em nome da loja)</h3>
        <p>Nome, CPF, RG, telefone, e-mail, endereço, foto ou PDF do documento de identidade (RG ou CNH), selfie e o resultado da comparação facial, assinatura eletrônica, IP, aparelho, data e hora da assinatura, e os dados do aparelho vendido (marca, modelo, IMEI, estado e valor).</p>
        <h3>Visitantes do site</h3>
        <p>Os dados informados no cadastro e as escolhas de cookies (seção 11).</p>
      </S>

      <S id="p3" n={3} t="Para que usamos e com qual base legal">
        <div className="legal-table">
          <table>
            <thead><tr><th>Finalidade</th><th>Base legal (LGPD)</th></tr></thead>
            <tbody>
              <tr><td>Criar e manter a conta da loja, prestar o serviço contratado e dar suporte</td><td>Execução de contrato (art. 7º, V)</td></tr>
              <tr><td>Cobrar a assinatura e emitir comprovantes</td><td>Execução de contrato (art. 7º, V) e obrigação legal (art. 7º, II)</td></tr>
              <tr><td>Guardar registros de acesso pelo prazo do Marco Civil da Internet</td><td>Obrigação legal (art. 7º, II; Lei nº 12.965/2014, art. 15)</td></tr>
              <tr><td>Gerar o contrato de compra, consultar o IMEI e guardar as provas da assinatura</td><td>Execução de contrato e exercício regular de direitos (art. 7º, V e VI)</td></tr>
              <tr><td>Conferir a identidade do vendedor com selfie e documento</td><td>Prevenção à fraude e segurança do titular (art. 11, II, g) e, quando aplicável, consentimento (art. 11, I)</td></tr>
              <tr><td>Proteger a plataforma contra acessos indevidos e fraudes</td><td>Legítimo interesse (art. 7º, IX) e prevenção à fraude (art. 11, II, g)</td></tr>
              <tr><td>Enviar avisos sobre a conta e novidades do serviço</td><td>Execução de contrato e legítimo interesse (art. 7º, V e IX)</td></tr>
              <tr><td>Lembrar preferências do site no seu navegador</td><td>Consentimento (art. 7º, I)</td></tr>
            </tbody>
          </table>
        </div>
      </S>

      <S id="p4" n={4} t="Biometria facial e documentos de identidade">
        <p>A selfie e a comparação facial são <b>dados pessoais sensíveis</b>. Usamos esses dados apenas para confirmar que quem assina é o dono do documento e para provar a assinatura, nunca para outra finalidade. Antes de assinar, o vendedor lê o contrato e marca a concordância com o uso da imagem para essa validação.</p>
        <p>A validação facial pode ser feita de forma automatizada. O vendedor pode pedir a revisão dessa decisão (art. 20 da LGPD) à loja ou ao nosso encarregado.</p>
        <p>Fotos e PDFs de documentos e selfies são regravados sem metadados (como localização) e guardados cifrados. Só a equipe autorizada da loja que fez a compra consegue abri-los, e cada abertura fica registrada.</p>
      </S>

      <S id="p5" n={5} t="Com quem compartilhamos">
        <p>Não vendemos dados pessoais. Compartilhamos apenas o necessário com:</p>
        <ul>
          <li><b>Provedores de infraestrutura</b> (servidores, armazenamento e cópias de segurança), que só guardam os dados para nós.</li>
          <li><b>Serviços de consulta de IMEI e de validação facial</b>, quando contratados, com os dados mínimos para a consulta.</li>
          <li><b>Mercado Pago</b>, para processar o pagamento da assinatura da loja.</li>
          <li><b>Autoridades públicas</b>, quando houver obrigação legal ou ordem judicial.</li>
        </ul>
        <p>Os dados dos vendedores ficam disponíveis para a loja que comprou o aparelho, que é a controladora deles. Cada loja vê apenas os próprios dados.</p>
      </S>

      <S id="p6" n={6} t="Armazenamento e transferência internacional">
        <p>Os dados ficam em servidores contratados pela plataforma. Se algum fornecedor guardar ou processar dados fora do Brasil, faremos isso apenas nas hipóteses do art. 33 da LGPD, com garantias contratuais de proteção equivalentes às desta Política.</p>
      </S>

      <S id="p7" n={7} t="Por quanto tempo guardamos">
        <ul>
          <li><b>Conta da loja e dos usuários:</b> enquanto a conta existir e, depois, pelo prazo necessário para cumprir obrigações legais e defender direitos.</li>
          <li><b>Contratos, provas de assinatura, selfies e documentos:</b> pelo prazo que a loja precisar para comprovar a compra, inclusive em eventual processo (o prazo geral de prescrição do Código Civil é de até 10 anos). A loja pode pedir a exclusão antes, quando a lei permitir.</li>
          <li><b>Registros de acesso:</b> no mínimo 6 meses, como exige o Marco Civil da Internet.</li>
          <li><b>Documentos enviados em compras não concluídas:</b> apagados automaticamente em até 24 horas.</li>
          <li><b>Cópias de segurança:</b> renovadas diariamente e mantidas por até 14 dias.</li>
        </ul>
        <p>Terminado o prazo, os dados são eliminados ou anonimizados.</p>
      </S>

      <S id="p8" n={8} t="Como protegemos os dados">
        <ul>
          <li>CPF, RG, telefone, e-mail, endereço, textos dos contratos, selfies e documentos são cifrados (AES-256) antes de serem gravados.</li>
          <li>O banco de dados isola cada loja: uma loja não consegue ver dados de outra.</li>
          <li>Senhas são guardadas com Argon2id; o acesso é por perfil (proprietário, gerente, atendente) e há bloqueio contra tentativas repetidas.</li>
          <li>Conexão sempre criptografada (HTTPS), registro de auditoria que não pode ser apagado e testes de segurança periódicos.</li>
        </ul>
      </S>

      <S id="p9" n={9} t="Seus direitos como titular">
        <p>Pela LGPD (art. 18) você pode pedir: confirmação de que tratamos seus dados; acesso a eles; correção de dados incompletos ou errados; anonimização, bloqueio ou eliminação de dados desnecessários ou tratados em desacordo com a lei; portabilidade; informação sobre com quem compartilhamos; informação sobre a possibilidade de não consentir; revogação do consentimento; oposição a tratamentos; e revisão de decisões automatizadas.</p>
        <p><b>Se você vendeu um aparelho a uma loja</b>, fale primeiro com a loja, que é a controladora dos seus dados. Também ajudamos pelo contato do encarregado abaixo e encaminhamos o pedido à loja.</p>
        <p>Respondemos em até 15 dias. Você também pode reclamar à Autoridade Nacional de Proteção de Dados (ANPD).</p>
      </S>

      <S id="p10" n={10} t="Encarregado pelo tratamento de dados (DPO)">
        <p>{l.dpoName ? <><b>{l.dpoName}</b> · </> : null}E-mail: <Mail v={contact(l)} fallback="pelo canal de contato informado no site" /></p>
      </S>

      <S id="cookies" n={11} t="Cookies e armazenamento no navegador">
        <p>Usamos apenas o que é necessário para o site e o painel funcionarem e, com a sua permissão, para lembrar preferências. Não usamos cookies de publicidade nem de estatística no momento.</p>
        <div className="legal-table">
          <table>
            <thead><tr><th>Item</th><th>Tipo</th><th>Para que serve</th><th>Duração</th></tr></thead>
            <tbody>
              <tr><td>aq_rt</td><td>Necessário (cookie)</td><td>Mantém você conectado ao painel com segurança</td><td>Até 14 dias ou até sair</td></tr>
              <tr><td>cs-cookies</td><td>Necessário (armazenamento local)</td><td>Guarda a sua escolha sobre cookies</td><td>Até você apagar</td></tr>
              <tr><td>cs-site</td><td>Preferências (armazenamento local)</td><td>Guarda a aparência e os textos da página para abrir mais rápido</td><td>Até você apagar ou recusar</td></tr>
            </tbody>
          </table>
        </div>
        <p>Você muda sua escolha quando quiser em <button className="link" onClick={openCookieSettings}>Preferências de cookies</button> ou apagando os dados do site no seu navegador.</p>
      </S>

      <S id="p12" n={12} t="Menores de idade">
        <p>O painel é destinado a lojas e a maiores de 18 anos. A compra de aparelho de menor de idade deve seguir a legislação aplicável, com a participação do responsável legal, sob responsabilidade da loja.</p>
      </S>

      <S id="p13" n={13} t="Incidentes de segurança">
        <p>Se ocorrer um incidente que possa trazer risco ou dano relevante, avisamos as lojas afetadas, os titulares e a ANPD nos prazos e na forma do art. 48 da LGPD.</p>
      </S>

      <S id="p14" n={14} t="Alterações desta Política">
        <p>Podemos atualizar esta Política. Quando a mudança for relevante, avisamos no painel e pedimos um novo aceite. A versão e a data ficam no topo desta página.</p>
      </S>
    </>
  );
}

function Terms({ l }: { l: LegalData }) {
  const forum = l.forumCity ? `de ${l.forumCity}` : 'do domicílio da empresa responsável pela plataforma';
  return (
    <>
      <p className="legal-lead">Estes Termos regulam o uso do Contrato Salvo por lojas e seus usuários. Ao criar uma conta ou usar o painel, você concorda com eles e com a <Link to="/privacidade">Política de Privacidade</Link>.</p>

      <S id="t1" n={1} t="Quem oferece o serviço">
        <p>O Contrato Salvo é oferecido por <Who l={l} />. Contato: <Mail v={l.email} fallback="pelo canal de contato informado no site" />.</p>
      </S>

      <S id="t2" n={2} t="O que é o serviço">
        <p>Uma plataforma on-line para lojas que compram celulares usados: consulta de IMEI, cadastro de vendedores e aparelhos, geração de contrato de compra, assinatura eletrônica do vendedor com selfie, armazenamento das provas, estoque e relatórios.</p>
      </S>

      <S id="t3" n={3} t="Conta e acesso">
        <ul>
          <li>Os dados do cadastro precisam ser verdadeiros e atualizados. A loja pode se cadastrar com CPF ou CNPJ.</li>
          <li>O proprietário da conta responde pelos usuários que cadastra e pelos perfis que atribui. Logins e senhas são pessoais e não devem ser compartilhados.</li>
          <li>Suspeitou de uso indevido, troque a senha e avise o suporte.</li>
        </ul>
      </S>

      <S id="t4" n={4} t="Teste grátis, planos e pagamento">
        <ul>
          <li>Novas lojas podem ter um período de teste grátis, informado no site, sem cobrança.</li>
          <li>Depois do teste, o uso continua mediante assinatura mensal, cobrada de forma recorrente pelo Mercado Pago, no valor vigente informado no site e no painel.</li>
          <li>Não há fidelidade: a loja pode cancelar a qualquer momento, e a cobrança seguinte não acontece. Valores já pagos não são devolvidos proporcionalmente, salvo quando a lei exigir.</li>
          <li>Sem pagamento, o acesso pode ser limitado ou suspenso até a regularização. Avisamos antes de qualquer mudança de preço.</li>
        </ul>
      </S>

      <S id="t5" n={5} t="Responsabilidades da loja">
        <ul>
          <li>A loja é a <b>controladora</b> dos dados dos vendedores de aparelhos e responde por ter base legal para tratá-los, inclusive para colher selfie e documento, e por atender aos pedidos desses titulares.</li>
          <li>A loja decide se compra cada aparelho. A consulta de IMEI mostra o que consta na base consultada naquele momento e não garante, sozinha, a procedência do aparelho. Cabe à loja tomar os cuidados para não adquirir produto de origem ilícita.</li>
          <li>O modelo de contrato pode ser editado pela loja, que responde pelo seu conteúdo. Recomendamos a revisão por um advogado.</li>
          <li>É proibido usar a plataforma para fins ilícitos, para enganar vendedores ou terceiros, ou para tentar acessar dados de outras lojas.</li>
        </ul>
      </S>

      <S id="t6" n={6} t="Assinatura eletrônica e provas">
        <p>O vendedor assina por meio eletrônico, com aceite expresso e selfie. A plataforma registra data, hora, IP, aparelho, imagem e um código de integridade do texto, que permite verificar se o contrato foi alterado depois. A assinatura eletrônica é admitida pela legislação brasileira (MP nº 2.200-2/2001, art. 10, § 2º, e Lei nº 14.063/2020), e o conjunto de provas ajuda a loja a demonstrar a compra e a sua boa-fé.</p>
      </S>

      <S id="t7" n={7} t="Nossas responsabilidades">
        <ul>
          <li>Manter a plataforma disponível e segura, com cópias de segurança diárias, buscando corrigir falhas o quanto antes.</li>
          <li>Tratar os dados dos vendedores apenas para prestar o serviço à loja, conforme a <Link to="/privacidade">Política de Privacidade</Link>, guardando sigilo e adotando as medidas de segurança descritas nela.</li>
          <li>Avisar a loja sobre incidentes de segurança que a afetem.</li>
        </ul>
      </S>

      <S id="t8" n={8} t="Limites de responsabilidade">
        <p>Não respondemos por decisões de compra da loja, pelo conteúdo de contratos editados por ela, por informações falsas dadas por vendedores ou por indisponibilidade de serviços de terceiros (como bases de IMEI e meios de pagamento). Nada nestes Termos exclui responsabilidades que a lei não permita afastar.</p>
      </S>

      <S id="t9" n={9} t="Propriedade intelectual">
        <p>A plataforma, sua marca e seu código pertencem aos seus titulares. A loja mantém a propriedade dos dados que cadastra e da própria marca exibida no painel e nos contratos.</p>
      </S>

      <S id="t10" n={10} t="Suspensão, encerramento e seus dados">
        <p>Podemos suspender contas que violem estes Termos ou a lei. Ao encerrar a conta, a loja pode pedir a exportação dos seus dados. Os dados são guardados ou eliminados conforme os prazos da Política de Privacidade.</p>
      </S>

      <S id="t11" n={11} t="Alterações dos Termos">
        <p>Podemos atualizar estes Termos. Mudanças relevantes são avisadas no painel e exigem novo aceite. A versão e a data ficam no topo desta página.</p>
      </S>

      <S id="t12" n={12} t="Lei e foro">
        <p>Estes Termos seguem a lei brasileira. Fica eleito o foro da comarca {forum}, salvo quando a lei garantir outro foro.</p>
      </S>
    </>
  );
}

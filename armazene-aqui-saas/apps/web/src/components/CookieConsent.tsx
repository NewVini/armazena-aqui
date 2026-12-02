import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { readConsent, saveConsent } from '../lib/consent';

const CATS: Array<{ key: 'necessary' | 'preferences' | 'statistics' | 'marketing'; title: string; text: string; fixed?: boolean; unused?: boolean }> = [
  { key: 'necessary', title: 'Necessários', text: 'Mantêm você conectado com segurança (cookie de sessão) e guardam esta escolha. Sem eles o sistema não funciona.', fixed: true },
  { key: 'preferences', title: 'Preferências', text: 'Guardam neste navegador a aparência e os textos da página para ela abrir mais rápido na próxima visita.' },
  { key: 'statistics', title: 'Estatística', text: 'Medem visitas e uso do site. Não usamos no momento.', unused: true },
  { key: 'marketing', title: 'Publicidade', text: 'Medem anúncios e mostram ofertas em outros sites. Não usamos no momento.', unused: true },
];

/** Aviso de cookies (LGPD): nada além do necessário é guardado sem a sua escolha. */
export function CookieConsent() {
  const [open, setOpen] = useState(() => !readConsent());
  const [custom, setCustom] = useState(false);
  const [prefs, setPrefs] = useState(() => readConsent()?.preferences ?? false);

  useEffect(() => {
    const reopen = () => { setPrefs(readConsent()?.preferences ?? false); setCustom(true); setOpen(true); };
    window.addEventListener('cs-open-cookies', reopen);
    return () => window.removeEventListener('cs-open-cookies', reopen);
  }, []);

  if (!open) return null;
  const done = (preferences: boolean) => {
    saveConsent({ preferences, statistics: false, marketing: false });
    setOpen(false);
    setCustom(false);
  };

  return (
    <div className={`cookie${custom ? ' wide' : ''}`} role="dialog" aria-modal="false" aria-labelledby="cookie-t">
      <b id="cookie-t">Cookies e privacidade</b>
      {!custom ? (
        <>
          <p>Usamos cookies necessários para o site funcionar e, se você permitir, para lembrar suas preferências. Não usamos cookies de publicidade. Saiba mais na <Link to="/privacidade#cookies">Política de Privacidade</Link>.</p>
          <div className="cookie-a">
            <button className="btn sm" onClick={() => setCustom(true)}>Personalizar</button>
            <button className="btn sm" onClick={() => done(false)}>Só os necessários</button>
            <button className="btn sm primary" onClick={() => done(true)}>Aceitar todos</button>
          </div>
        </>
      ) : (
        <>
          <ul className="cookie-l">
            {CATS.map((c) => (
              <li key={c.key}>
                <div><b>{c.title}</b>{c.fixed && <span className="badge ok">Sempre ativos</span>}{c.unused && <span className="badge">Não usamos</span>}<p>{c.text}</p></div>
                <button
                  type="button"
                  role="switch"
                  className="tg"
                  aria-label={c.title}
                  aria-checked={c.fixed ? true : c.key === 'preferences' ? prefs : false}
                  disabled={c.fixed || c.unused}
                  onClick={() => c.key === 'preferences' && setPrefs((p) => !p)}
                ><span /></button>
              </li>
            ))}
          </ul>
          <div className="cookie-a">
            <button className="btn sm" onClick={() => done(false)}>Recusar opcionais</button>
            <button className="btn sm primary" onClick={() => done(prefs)}>Salvar escolhas</button>
          </div>
        </>
      )}
    </div>
  );
}

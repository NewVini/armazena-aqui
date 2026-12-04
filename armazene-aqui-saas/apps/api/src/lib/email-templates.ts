/**
 * Modelos de e-mail. HTML em tabelas com estilo na linha (é o que Gmail, Outlook e celular exibem igual),
 * sem imagens externas (não são bloqueadas e não rastreiam ninguém) e sempre com versão em texto puro.
 */
import type { Mail } from './mail.js';

const BRAND = '#FF7A00';
const INK = '#171A21';
const MUTED = '#5F6775';
const LINE = '#E4E6EB';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
/** "04/12/2026 às 18:48" no horário de Brasília. */
export const brTime = (d: Date) => {
  const p = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('day')}/${g('month')}/${g('year')} às ${g('hour')}:${g('minute')}`;
};
/** "Chrome no Windows": o suficiente para a pessoa reconhecer o pedido, sem guardar mais nada. */
export function device(ua?: string | null) {
  if (!ua) return 'navegador desconhecido';
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'navegador';
  const s = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return s ? `${b} no ${s}` : b;
}

function layout(o: { preheader: string; title: string; body: string; footer: string }) {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:#F3F4F7;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(o.preheader)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F4F7"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td style="padding:0 4px 18px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td width="36" height="36" align="center" valign="middle" style="width:36px;height:36px;background:${BRAND};border-radius:10px;color:#FFFFFF;font:800 15px Arial,Helvetica,sans-serif">CS</td>
<td style="padding-left:10px;font:700 17px Arial,Helvetica,sans-serif;color:${INK}">Contrato Salvo</td></tr></table></td></tr>
<tr><td style="background:#FFFFFF;border:1px solid ${LINE};border-radius:16px;padding:32px 28px;font:16px/1.55 Arial,Helvetica,sans-serif;color:${INK}">
<h1 style="margin:0 0 14px;font:800 23px/1.25 Arial,Helvetica,sans-serif;color:${INK}">${esc(o.title)}</h1>
${o.body}
</td></tr>
<tr><td style="padding:18px 8px 0;font:12.5px/1.55 Arial,Helvetica,sans-serif;color:${MUTED}">${o.footer}<br>Contrato Salvo · contratosalvo.com · Este é um e-mail automático, não precisa responder.</td></tr>
</table></td></tr></table></body></html>`;
}

const p = (html: string, extra = '') => `<p style="margin:0 0 14px${extra}">${html}</p>`;
const details = (rows: Array<[string, string]>) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0;border-top:1px solid ${LINE}">${rows.map(([k, v]) => `<tr><td style="padding:9px 0 0;font:13px Arial,Helvetica,sans-serif;color:${MUTED};width:110px;vertical-align:top">${esc(k)}</td><td style="padding:9px 0 0;font:13px Arial,Helvetica,sans-serif;color:${INK}">${esc(v)}</td></tr>`).join('')}</table>`;

export function resetPasswordEmail(o: { name: string; link: string; minutes: number; when: Date; ip?: string | null; ua?: string | null }): Mail {
  const hi = firstName(o.name);
  const where = [device(o.ua), o.ip ? `IP ${o.ip}` : ''].filter(Boolean).join(' · ');
  const button = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0"><tr><td align="center" bgcolor="${BRAND}" style="border-radius:12px">
<a href="${esc(o.link)}" target="_blank" style="display:inline-block;padding:14px 28px;font:700 16px Arial,Helvetica,sans-serif;color:#FFFFFF;text-decoration:none;border-radius:12px">Criar nova senha</a></td></tr></table>`;
  const html = layout({
    preheader: `Use o link em até ${o.minutes} minutos para criar uma nova senha.`,
    title: 'Redefinir sua senha',
    body:
      p(`Olá${hi ? `, ${esc(hi)}` : ''}. Recebemos um pedido para criar uma nova senha da sua conta no Contrato Salvo.`) +
      p('Clique no botão abaixo para escolher a nova senha:', ';margin-bottom:0') +
      button +
      p(`O link vale por <b>${o.minutes} minutos</b> e só pode ser usado uma vez. Se você usa verificação em duas etapas, ela continua valendo depois da troca.`) +
      p(`<b>Não foi você?</b> Ignore este e-mail: sua senha continua a mesma e ninguém consegue trocá-la sem este link.`, `;padding:12px 14px;background:#FFF4EA;border-radius:10px;font-size:14.5px`) +
      p(`Se o botão não funcionar, copie e cole no navegador:<br><a href="${esc(o.link)}" target="_blank" style="color:${BRAND};word-break:break-all;font-size:13px">${esc(o.link)}</a>`, ';font-size:13px;color:' + MUTED) +
      details([['Pedido em', brTime(o.when)], ['Origem', where]]),
    footer: 'Você recebeu esta mensagem porque alguém pediu para redefinir a senha desta conta.',
  });
  const text = `Redefinir sua senha - Contrato Salvo

Olá${hi ? `, ${hi}` : ''}. Recebemos um pedido para criar uma nova senha da sua conta no Contrato Salvo.

Crie a nova senha neste link (vale por ${o.minutes} minutos e só pode ser usado uma vez):
${o.link}

Não foi você? Ignore este e-mail: sua senha continua a mesma.

Pedido em: ${brTime(o.when)}
Origem: ${where}

Contrato Salvo · contratosalvo.com · e-mail automático, não precisa responder.`;
  return { subject: 'Redefina sua senha do Contrato Salvo', html, text };
}

export function passwordChangedEmail(o: { name: string; when: Date; ip?: string | null; ua?: string | null; loginUrl: string; forgotUrl: string }): Mail {
  const hi = firstName(o.name);
  const where = [device(o.ua), o.ip ? `IP ${o.ip}` : ''].filter(Boolean).join(' · ');
  const html = layout({
    preheader: 'A senha da sua conta foi alterada agora.',
    title: 'Sua senha foi alterada',
    body:
      p(`Olá${hi ? `, ${esc(hi)}` : ''}. A senha da sua conta no Contrato Salvo acabou de ser alterada, e as sessões abertas em outros aparelhos foram encerradas.`) +
      p(`Foi você? Então está tudo certo: <a href="${esc(o.loginUrl)}" style="color:${BRAND}">entre com a nova senha</a>.`) +
      p(`<b>Não foi você?</b> <a href="${esc(o.forgotUrl)}" style="color:${BRAND}">Redefina a senha agora</a> e avise o responsável pela sua loja.`, `;padding:12px 14px;background:#FFF4EA;border-radius:10px;font-size:14.5px`) +
      details([['Alterada em', brTime(o.when)], ['Origem', where]]),
    footer: 'Aviso de segurança enviado sempre que a senha da conta muda.',
  });
  const text = `Sua senha foi alterada - Contrato Salvo

Olá${hi ? `, ${hi}` : ''}. A senha da sua conta acabou de ser alterada, e as sessões em outros aparelhos foram encerradas.

Não foi você? Redefina a senha agora: ${o.forgotUrl}

Alterada em: ${brTime(o.when)}
Origem: ${where}`;
  return { subject: 'Sua senha do Contrato Salvo foi alterada', html, text };
}

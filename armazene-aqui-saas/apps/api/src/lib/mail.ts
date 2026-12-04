/** Envio de e-mail pelo SMTP configurado no .env do servidor (a senha nunca fica no código nem no git). */
import nodemailer, { type Transporter } from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

export interface Mail { subject: string; html: string; text: string }

let transport: Transporter | null = null;
export const mailEnabled = () => !!env.SMTP_HOST;

function get() {
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: { minVersion: 'TLSv1.2' },
  });
  return transport;
}

export async function sendMail(to: string, m: Mail) {
  if (!mailEnabled()) throw new Error('SMTP não configurado');
  const domain = env.MAIL_FROM.match(/@([^>\s]+)/)?.[1] ?? 'localhost';
  await get().sendMail({ from: env.MAIL_FROM, to, subject: m.subject, html: m.html, text: m.text, messageId: `<${randomUUID()}@${domain}>`, headers: { 'Auto-Submitted': 'auto-generated' } });
}

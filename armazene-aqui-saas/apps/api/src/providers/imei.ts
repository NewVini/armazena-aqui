/**
 * Consulta de IMEI em base de aparelhos impedidos.
 * A integração real depende de convênio/provedor contratado (base de impedidos
 * mantida pelas operadoras sob regulação da Anatel). Implemente HttpImeiProvider
 * conforme o contrato do provedor escolhido. Política: falha FECHADA — se a
 * consulta não puder ser feita, a compra não avança (status UNAVAILABLE).
 */
import { createHash } from 'node:crypto';
import { imeiMode } from '../lib/platform.js';
import { isValidImei } from '../lib/imei.js';

export type ImeiStatus = 'REGULAR' | 'BLOCKED' | 'INVALID' | 'UNAVAILABLE';

export interface ImeiResult {
  status: ImeiStatus;
  reason: string;
  protocol: string | null;
  model: string | null;
  provider: string;
}

export interface ImeiProvider {
  readonly name: string;
  check(imei: string): Promise<ImeiResult>;
}

/** Simulação determinística para desenvolvimento e testes. */
class MockImeiProvider implements ImeiProvider {
  readonly name = 'mock';
  async check(imei: string): Promise<ImeiResult> {
    if (!isValidImei(imei)) return { status: 'INVALID', reason: 'IMEI inválido', protocol: null, model: null, provider: this.name };
    const h = createHash('sha256').update('aq-mock:' + imei).digest();
    const protocol = `MOCK-${new Date().getFullYear()}-${h.readUInt32BE(4).toString().padStart(10, '0')}`;
    if (h[0]! % 9 === 0) {
      const reason = ['Roubo', 'Furto', 'Extravio'][h[1]! % 3]!;
      return { status: 'BLOCKED', reason, protocol, model: null, provider: this.name };
    }
    return { status: 'REGULAR', reason: 'Sem restrição', protocol, model: null, provider: this.name };
  }
}

/** Adaptador HTTP genérico. Ajuste o mapeamento ao contrato do seu provedor. */
class HttpImeiProvider implements ImeiProvider {
  readonly name = 'http';
  constructor(
    private url: string,
    private token: string,
  ) {}
  async check(imei: string): Promise<ImeiResult> {
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ imei }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { status?: string; reason?: string; protocol?: string; model?: string };
      const map: Record<string, ImeiStatus> = { regular: 'REGULAR', blocked: 'BLOCKED', bloqueado: 'BLOCKED', invalid: 'INVALID' };
      const status = map[String(data.status ?? '').toLowerCase()] ?? 'UNAVAILABLE';
      return {
        status,
        reason: String(data.reason ?? (status === 'REGULAR' ? 'Sem restrição' : 'Consulta inconclusiva')).slice(0, 200),
        protocol: data.protocol ? String(data.protocol).slice(0, 80) : null,
        model: data.model ? String(data.model).slice(0, 80) : null,
        provider: this.name,
      };
    } catch {
      return { status: 'UNAVAILABLE', reason: 'Serviço de consulta indisponível. Tente novamente.', protocol: null, model: null, provider: this.name };
    }
  }
}

const mock = new MockImeiProvider();

/**
 * Provedor efetivo, conforme o admin configurou em Integrações:
 * "api" (provedor contratado), "mock" (simulação para testes) ou null no modo manual
 * (o atendente consulta a base nacional e registra o resultado).
 */
export async function resolveImeiProvider(): Promise<ImeiProvider | null> {
  const m = await imeiMode();
  if (m.mode === 'api' && m.token) return new HttpImeiProvider(m.apiUrl, m.token);
  if (m.mode === 'mock') return mock;
  return null;
}

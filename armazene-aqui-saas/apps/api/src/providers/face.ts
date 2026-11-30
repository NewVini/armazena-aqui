/**
 * Validação facial e prova de vida.
 * Em produção, use um provedor especializado (SDK no navegador para prova de vida
 * ativa/passiva + API de verificação no servidor). O SDK costuma devolver um
 * "sessionId"; o servidor confirma o resultado direto com o provedor — nunca
 * confie em um "aprovado" vindo do navegador.
 */
import { env } from '../config/env.js';

export interface FaceResult {
  livenessPassed: boolean;
  score: number; // 0..1
  provider: string;
  reference: string | null;
  reason?: string;
}

export interface FaceProvider {
  readonly name: string;
  verify(input: { selfie: Buffer; sessionId?: string | null; contractId: string }): Promise<FaceResult>;
}

class MockFaceProvider implements FaceProvider {
  readonly name = 'mock';
  async verify({ selfie }: { selfie: Buffer }): Promise<FaceResult> {
    const ok = selfie.length > 8_000;
    return {
      livenessPassed: ok,
      score: ok ? 0.95 + Math.random() * 0.04 : 0.2,
      provider: this.name,
      reference: null,
      reason: ok ? undefined : 'Imagem insuficiente para validação',
    };
  }
}

class HttpFaceProvider implements FaceProvider {
  readonly name = 'http';
  constructor(
    private url: string,
    private token: string,
  ) {}
  async verify({ selfie, sessionId, contractId }: { selfie: Buffer; sessionId?: string | null; contractId: string }): Promise<FaceResult> {
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ image: selfie.toString('base64'), sessionId, externalId: contractId }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = (await res.json()) as { liveness?: boolean; score?: number; id?: string; reason?: string };
      return { livenessPassed: d.liveness === true, score: Number(d.score ?? 0), provider: this.name, reference: d.id ?? null, reason: d.reason };
    } catch {
      return { livenessPassed: false, score: 0, provider: this.name, reference: null, reason: 'Serviço de biometria indisponível' };
    }
  }
}

export const faceProvider: FaceProvider =
  env.FACE_PROVIDER === 'http' && env.FACE_PROVIDER_URL && env.FACE_PROVIDER_TOKEN
    ? new HttpFaceProvider(env.FACE_PROVIDER_URL, env.FACE_PROVIDER_TOKEN)
    : new MockFaceProvider();

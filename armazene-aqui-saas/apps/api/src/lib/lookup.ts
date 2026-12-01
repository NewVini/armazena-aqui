/** Preenchimento automático: endereço pelo CEP (ViaCEP, gratuito) e nome pelo CPF (provedor contratado, opcional). */
import { cached } from './redis.js';
import { getIntegrations, getSecret } from './platform.js';

export interface CepResult { street: string; district: string; city: string; uf: string; address: string; cityUf: string }

export async function lookupCep(cep: string): Promise<CepResult | null> {
  return cached(`cep:${cep}`, 30 * 86_400, async () => {
    try {
      const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(5_000) });
      if (!r.ok) return null;
      const j = (await r.json()) as { erro?: boolean | string; logradouro?: string; bairro?: string; localidade?: string; uf?: string };
      if (j.erro || !j.localidade) return null;
      const street = j.logradouro ?? '';
      const district = j.bairro ?? '';
      return { street, district, city: j.localidade, uf: j.uf ?? '', address: [street, district].filter(Boolean).join(', '), cityUf: `${j.localidade}/${j.uf ?? ''}` };
    } catch {
      return null;
    }
  });
}

const pick = (o: Record<string, unknown>, keys: string[]): string | null => {
  for (const k of Object.keys(o)) if (keys.includes(k.toLowerCase()) && typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim();
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Array.isArray(v)) {
    const found = pick(v as Record<string, unknown>, keys);
    if (found) return found;
  }
  return null;
};

/**
 * Nome pelo CPF num provedor configurado pelo admin (ex.: https://api.provedor.com/{token}/cpf/{cpf}).
 * Aceita respostas com "nome"/"name" em qualquer nível. Sem provedor configurado, devolve null.
 */
export async function lookupCpf(cpf: string): Promise<{ name: string; birthDate: string | null } | null> {
  const cfg = (await getIntegrations()).cpf;
  if (!cfg.enabled || !cfg.urlTemplate) return null;
  const token = (await getSecret('cpfToken')) ?? '';
  const url = cfg.urlTemplate.replace('{cpf}', cpf).replace('{token}', encodeURIComponent(token));
  try {
    const r = await fetch(url, {
      headers: { accept: 'application/json', ...(token && !cfg.urlTemplate.includes('{token}') ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as Record<string, unknown>;
    const name = pick(j, ['nome', 'name', 'nome_completo', 'nomecompleto', 'full_name']);
    if (!name) return null;
    return { name: name.slice(0, 120), birthDate: pick(j, ['nascimento', 'data_nascimento', 'datanascimento', 'birthdate', 'birth_date']) };
  } catch {
    return null;
  }
}

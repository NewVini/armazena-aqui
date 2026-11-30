/**
 * Dados iniciais: admin da plataforma + loja de demonstração com compras e contratos.
 * Uso: npm run db:seed  (usa DATABASE_URL_SYSTEM; idempotente pelo slug da loja)
 */
import argon2 from 'argon2';
import { randomInt } from 'node:crypto';
import { withSystem, disconnectDb } from '../src/lib/db.js';
import { vault } from '../src/lib/vault.js';
import { sha256Hex } from '../src/lib/crypto.js';
import { CATALOG, suggestPrice, type Condition } from '../src/lib/pricing.js';
import { withCheckDigit } from '../src/lib/imei.js';
import { cpfHint } from '../src/lib/cpf.js';
import { DEFAULT_TEMPLATE_BODY, DEFAULT_TEMPLATE_NAME } from '../src/lib/default-template.js';
import { ARGON } from '../src/modules/auth.routes.js';
import { buildContext, contractNumber, renderContract } from '../src/services/contract.service.js';
import { redis } from '../src/lib/redis.js';

const pick = <T>(a: T[]) => a[randomInt(a.length)]!;
const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Larissa', 'Marcos', 'Natália', 'Paula', 'Rafael', 'Thiago', 'Vanessa', 'Lucas', 'Mariana', 'Pedro'];
const LAST = ['Silva', 'Souza', 'Oliveira', 'Lima', 'Costa', 'Pereira', 'Almeida', 'Rocha', 'Barbosa', 'Carvalho', 'Gomes', 'Martins', 'Cavalcante', 'Holanda'];
function cpf(): string {
  const n = Array.from({ length: 9 }, () => randomInt(10));
  const dv = (arr: number[]) => ((arr.reduce((s, d, i) => s + d * (arr.length + 1 - i), 0) * 10) % 11) % 10;
  const d1 = dv(n);
  return [...n, d1, dv([...n, d1])].join('');
}

const adminPass = process.env.SEED_ADMIN_PASSWORD ?? 'Admin@' + randomInt(1e6, 9e6);
const ownerPass = process.env.SEED_OWNER_PASSWORD ?? 'Loja@' + randomInt(1e6, 9e6);

await withSystem(async (tx) => {
  if (await tx.tenant.findUnique({ where: { slug: 'demo-aldeota' } })) {
    console.log('Seed já aplicado.');
    return;
  }
  await tx.user.upsert({
    where: { email: 'admin@armazeneaqui.com.br' },
    create: { name: 'Equipe Plataforma', email: 'admin@armazeneaqui.com.br', role: 'PLATFORM_ADMIN', passwordHash: await argon2.hash(adminPass, ARGON) },
    update: {},
  });
  const t = await tx.tenant.create({
    data: {
      name: 'Contrato Salvo – Aldeota', slug: 'demo-aldeota', legalName: 'Contrato Salvo Comércio de Eletrônicos Ltda.', cnpj: '12.345.678/0001-90',
      address: 'Av. Dom Luís, 1200 – Aldeota, Fortaleza/CE', city: 'Fortaleza/CE', plan: 'PRO', status: 'ACTIVE',
      branding: { create: { displayName: 'Contrato Salvo' } },
      counter: { create: {} },
      templates: { create: { name: DEFAULT_TEMPLATE_NAME, body: DEFAULT_TEMPLATE_BODY, isDefault: true } },
      prices: { create: CATALOG.map((m) => ({ model: m.name, basePrice: m.basePrice })) },
    },
    include: { templates: true },
  });
  const owner = await tx.user.create({ data: { tenantId: t.id, name: 'Ana Souza', email: 'ana@demo.armazeneaqui.com.br', role: 'OWNER', passwordHash: await argon2.hash(ownerPass, ARGON) } });
  const att = await tx.user.create({ data: { tenantId: t.id, name: 'Bruno Lima', email: 'bruno@demo.armazeneaqui.com.br', role: 'ATTENDANT', passwordHash: await argon2.hash(ownerPass, ARGON) } });
  const tpl = t.templates[0]!;

  for (let i = 1; i <= 40; i++) {
    const created = new Date(Date.now() - Math.floor(170 * Math.random() ** 1.3) * 86_400_000);
    const m = CATALOG[Math.min(CATALOG.length - 1, 6 + randomInt(14))]!;
    const storage = pick(m.storages.slice(0, 3));
    const cond = pick(['A', 'B', 'B', 'C'] as Condition[]);
    const battery = 80 + randomInt(20);
    const imei = withCheckDigit('35' + String(randomInt(1e6)).padStart(6, '0') + String(randomInt(1e6)).padStart(6, '0'));
    const doc = cpf();
    const name = `${pick(FIRST)} ${pick(LAST)} ${pick(LAST)}`;
    const phone = `(85) 9${randomInt(1000, 9999)}-${randomInt(1000, 9999)}`;
    const address = `Rua ${pick(['Silva Paulet', 'Tibúrcio Cavalcante', 'Barbosa de Freitas'])}, ${randomInt(10, 1999)}`;
    const seller = await tx.seller.create({
      data: {
        tenantId: t.id, name, cpfHash: vault.cpfIndex(t.id, doc), cpfHint: cpfHint(doc), cpfEnc: vault.enc(t.id, 'seller.cpf', doc),
        phoneEnc: vault.enc(t.id, 'seller.phone', phone), addressEnc: vault.enc(t.id, 'seller.address', address), city: 'Fortaleza/CE', consentAt: created,
      },
    });
    const userId = i % 3 ? att.id : owner.id;
    const check = await tx.imeiCheck.create({ data: { tenantId: t.id, imei, status: 'REGULAR', reason: 'Sem restrição', protocol: `MOCK-${i}`, provider: 'mock', userId, createdAt: created } });
    const price = suggestPrice(m, storage, cond, battery);
    const p = await tx.purchase.create({
      data: {
        tenantId: t.id, code: 1000 + i, model: m.name, storageGb: storage, color: pick(m.colors), imei, batteryHealth: battery, condition: cond,
        accessories: { box: Math.random() < 0.4, cable: true, invoice: false }, price, paymentMethod: pick(['PIX', 'PIX', 'TRANSFER', 'CASH'] as const),
        status: i > 37 ? 'AWAITING_SIGNATURE' : pick(['IN_STOCK', 'SOLD', 'SOLD', 'IN_REVIEW'] as const), sellerId: seller.id, userId, imeiCheckId: check.id, createdAt: created,
      },
    });
    const number = contractNumber(i, created);
    const text = renderContract(tpl.body, buildContext(t, p, { name, cpf: doc, rg: null, phone, email: null, address, city: 'Fortaleza/CE' }, { status: 'REGULAR', protocol: check.protocol }, number, created));
    const signed = i <= 37;
    const signedAt = signed ? new Date(created.getTime() + randomInt(2, 25) * 60_000) : null;
    const textSha256 = sha256Hex(text);
    await tx.contract.create({
      data: {
        tenantId: t.id, number, purchaseId: p.id, templateId: tpl.id, templateVersion: 1, textEnc: vault.enc(t.id, 'contract.text', text), textSha256,
        status: signed ? 'SIGNED' : 'PENDING', signTokenHash: sha256Hex('seed-' + i + '-' + randomInt(1e9)), signTokenExpiresAt: new Date(Date.now() + 86_400_000),
        signedAt, faceScore: signed ? 0.95 + Math.random() * 0.04 : null,
        // Contrato de demonstração: sem selfie nem IP reais. A evidência é selada com o marcador "demo"
        // para o painel de segurança não confundir com assinatura sem evidência.
        livenessPassed: signed ? true : null, faceProvider: signed ? 'demo' : null,
        evidenceSha256: signedAt ? sha256Hex([textSha256, 'demo', signedAt.toISOString()].join('|')) : null,
        createdById: userId, createdAt: created,
      },
    });
  }
  await tx.tenantCounter.update({ where: { tenantId: t.id }, data: { purchaseSeq: 40, contractSeq: 40 } });
  console.log('\nSeed concluído. Guarde estas senhas (exibidas só agora):');
  console.log(`  Admin da plataforma: admin@armazeneaqui.com.br / ${adminPass}`);
  console.log(`  Dona da loja demo:   ana@demo.armazeneaqui.com.br / ${ownerPass}`);
  console.log(`  Atendente:           bruno@demo.armazeneaqui.com.br / ${ownerPass}\n`);
}, 120_000);

await disconnectDb();
await redis.quit();

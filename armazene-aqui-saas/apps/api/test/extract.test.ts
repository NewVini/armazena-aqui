import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { docxText, extractContract, joinWrapped, readZipEntry, tidy } from '../src/lib/extract.ts';
import { missingEssentials } from '../src/lib/template.ts';

/** Zip mínimo com um arquivo só (como um .docx por dentro). */
function zip(name: string, content: Buffer, declared = content.length) {
  const data = deflateRawSync(content);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(declared, 24);
  cd.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, cd, n, end]);
}
const P = (t: string) => `<w:p><w:pPr><w:b/></w:pPr>${t}</w:p>`;
const T = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const docx = (inner: string) => zip('word/document.xml', Buffer.from(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document><w:body>${inner}</w:body></w:document>`));

test('Word: parágrafos, variável partida em pedaços, entidades e texto apagado', async () => {
  const r = await extractContract(docx(P(T('CONTRATO DE COMPRA &amp; VENDA')) + P(T('Eu, {{vendedor') + T('_nome}}, vendo &#233; o aparelho &e;.')) + P('<w:del><w:r><w:delText>APAGADO</w:delText></w:r></w:del>' + T('Cláusula 1ª – Do objeto do contrato.'))));
  assert.equal(r.kind, 'docx');
  assert.ok(r.text.startsWith('CONTRATO DE COMPRA & VENDA\nEu, {{vendedor_nome}}, vendo é'));
  assert.ok(!r.text.includes('APAGADO') && !r.text.includes('root:'), 'sem texto apagado e sem entidade externa (XXE)');
});
test('Word: avisa numeração automática e não duplica caixa de texto', () => {
  const r = docxText(`<w:p><w:numPr></w:numPr>${T('um')}</w:p><mc:AlternateContent><mc:Choice><w:p>${T('caixa')}</w:p></mc:Choice><mc:Fallback><w:p>${T('caixa')}</w:p></mc:Fallback></mc:AlternateContent>`);
  assert.equal(r.lists, true);
  assert.equal(r.text.match(/caixa/g)?.length, 1);
});
test('bomba de zip, zip que não é Word e arquivo corrompido são recusados', async () => {
  assert.throws(() => readZipEntry(zip('word/document.xml', Buffer.alloc(2_000_000, 65)), 'word/document.xml', 1_000_000));
  await assert.rejects(extractContract(zip('word/document.xml', Buffer.alloc(9 * 1024 * 1024, 65))), /Word/);
  await assert.rejects(extractContract(zip('x.exe', Buffer.from('oi'))), /não é um Word/);
  await assert.rejects(extractContract(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(80, 1)])), /Word/);
  await assert.rejects(extractContract(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0])), /\.doc\)/);
  await assert.rejects(extractContract(Buffer.from('MZ\0\0executavel')), /Formato não aceito/);
});
test('PDF com texto é lido; PDF quebrado ou sem texto é recusado com explicação', async () => {
  const make = (f: (d: PDFKit.PDFDocument) => void) => new Promise<Buffer>((res) => { const d = new PDFDocument(); const c: Buffer[] = []; d.on('data', (x: Buffer) => c.push(x)); d.on('end', () => res(Buffer.concat(c))); f(d); d.end(); });
  const r = await extractContract(await make((d) => d.text('Página 1 de 4\nCONTRATO DE COMPRA E VENDA\n\nO vendedor {{vendedor_nome}} declara ser o legítimo proprietário do aparelho descrito neste instrumento e recebe o valor ajustado.')));
  assert.equal(r.kind, 'pdf');
  assert.ok(!/Página 1/.test(r.text), 'numeração de página não vem');
  assert.match(r.text, /\{\{vendedor_nome\}\} declara ser o legítimo proprietário/);
  await assert.rejects(extractContract(await make((d) => d.rect(0, 0, 50, 50).fill('red'))), /escaneada/);
  await assert.rejects(extractContract(Buffer.from('%PDF-1.7 quebrado')), /Não foi possível ler/);
});
test('texto puro em UTF-8 e no formato antigo do Windows', async () => {
  const s = 'CONTRATO DE COMPRA\r\n\r\n\r\n\r\nCláusula primeira: o vendedor declara ser o dono do aparelho.  ';
  assert.equal((await extractContract(Buffer.from(s))).text, 'CONTRATO DE COMPRA\n\nCláusula primeira: o vendedor declara ser o dono do aparelho.');
  assert.match((await extractContract(Buffer.from(s, 'latin1'))).text, /Cláusula/);
  await assert.rejects(extractContract(Buffer.from('curto')), /suficiente/);
});
test('junta linha quebrada do PDF sem colar títulos', () => {
  assert.equal(joinWrapped(['CLÁUSULA PRIMEIRA', 'O vendedor declara, sob as penas da lei, ser o', 'legítimo proprietário.', 'CLÁUSULA SEGUNDA']), 'CLÁUSULA PRIMEIRA\nO vendedor declara, sob as penas da lei, ser o legítimo proprietário.\nCLÁUSULA SEGUNDA');
  assert.equal(tidy('a\u0000b c'), 'ab c');
});
test('variáveis essenciais para publicar', () => {
  assert.deepEqual(missingEssentials('{{vendedor_nome}} {{ vendedor_cpf }} {{aparelho_modelo}}'), ['aparelho_imei', 'valor']);
  assert.deepEqual(missingEssentials('{{vendedor_nome}}{{vendedor_cpf}}{{aparelho_modelo}}{{aparelho_imei}}{{valor}}'), []);
});

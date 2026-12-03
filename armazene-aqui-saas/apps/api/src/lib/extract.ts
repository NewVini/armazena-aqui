/**
 * Texto de um arquivo de contrato (Word .docx, PDF ou .txt) para virar modelo.
 * O tipo vem dos bytes, nunca do nome. O .docx é lido sem interpretar XML externo (sem XXE) e com
 * teto de descompactação (bomba de zip); PDF com limite de páginas e de tempo.
 */
import { inflateRawSync } from 'node:zlib';
import { badRequest } from './errors.js';

export type FileKind = 'docx' | 'pdf' | 'txt';
export const MIME: Record<FileKind, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
};
const MAX_XML = 8 * 1024 * 1024;
const MAX_PAGES = 40;

export function readZipEntry(buf: Buffer, name: string, max = MAX_XML): Buffer | null {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = Math.min(buf.readUInt16LE(eocd + 10), 2000);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nl) === name) {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data.length > max ? null : data;
      return method === 8 ? inflateRawSync(data, { maxOutputLength: max }) : null;
    }
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return null;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (m, d: string, h: string, n: string) => {
  const cp = d ? Number(d) : h ? parseInt(h, 16) : 0;
  return n ? ENT[n.toLowerCase()]! : cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
});

export function docxText(xml: string): { text: string; lists: boolean } {
  // Caixas de texto vêm duplicadas (versão antiga no Fallback): fica só uma.
  for (let i = xml.indexOf('<mc:Fallback'); i >= 0; i = xml.indexOf('<mc:Fallback', i)) {
    const e = xml.indexOf('</mc:Fallback>', i);
    if (e < 0) break;
    xml = xml.slice(0, i) + xml.slice(e + 14);
  }
  let out = '';
  let lists = false;
  for (const m of xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br(?: [^>]*)?\/>|<\/w:p>|<w:p(?: [^>]*)?\/>|<w:numPr>|<\/w:tc>/g)) {
    if (m[1] !== undefined) out += decode(m[1]);
    else if (m[0] === '<w:tab/>') out += '\t';
    else if (m[0] === '<w:numPr>') lists = true;
    else if (m[0] === '</w:tc>') out = `${out.replace(/\n+$/, '')}  `;
    else out += '\n';
  }
  return { text: out, lists };
}

export const tidy = (s: string) =>
  s.replace(/\r\n?/g, '\n').replace(/ /g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f﻿]/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

/** Junta as linhas quebradas pela largura da página do PDF, preservando títulos e parágrafos. */
export function joinWrapped(lines: string[]): string {
  const out: string[] = [];
  for (const raw of lines) {
    const l = raw.trim();
    const prev = out[out.length - 1];
    if (prev && l && !/[.:;!?]$/.test(prev) && /^[a-zà-ú0-9(“"]/.test(l) && prev.length > 40) out[out.length - 1] = `${prev} ${l}`;
    else out.push(l);
  }
  return out.join('\n');
}

async function pdfText(buf: Buffer): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(buf), { stopAtErrors: true });
  try {
    if (doc.numPages > MAX_PAGES) throw badRequest(`PDF com páginas demais (máximo ${MAX_PAGES}).`);
    const lines: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      let cur = '';
      for (const it of items) {
        if (!('str' in it)) continue;
        cur += it.str;
        if (it.hasEOL) { lines.push(cur); cur = ''; }
      }
      lines.push(cur);
    }
    return joinWrapped(lines.filter((l) => !/^\s*(?:p[áa]gina|p[áa]g\.?)\s*\d{1,3}(?:\s*(?:de|\/)\s*\d{1,3})?\s*$/i.test(l)));
  } finally {
    await doc.loadingTask.destroy();
  }
}

export async function extractContract(buf: Buffer): Promise<{ kind: FileKind; text: string; warnings: string[] }> {
  const warnings: string[] = [];
  const bad = (m: string) => badRequest(m);
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    let xml: Buffer | null;
    try {
      xml = readZipEntry(buf, 'word/document.xml');
    } catch {
      throw bad('Não foi possível abrir este arquivo do Word. Salve de novo como .docx e envie.');
    }
    if (!xml) throw bad('Este arquivo não é um Word (.docx). Envie .docx, PDF ou .txt.');
    const { text, lists } = docxText(xml.toString('utf8'));
    if (lists) warnings.push('O Word usa numeração automática, que não vem junto com o texto. Confira os números das cláusulas.');
    return { kind: 'docx', text: check(tidy(text)), warnings };
  }
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    let text: string;
    try {
      text = await Promise.race([pdfText(buf), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('tempo')), 15_000).unref())]);
    } catch (e) {
      if (e && typeof e === 'object' && 'statusCode' in e) throw e;
      throw bad('Não foi possível ler este PDF. Se ele tiver senha, remova a senha, ou envie o contrato em Word.');
    }
    warnings.push('Texto lido de um PDF: confira as quebras de linha e a acentuação.');
    const t = tidy(text);
    if (t.length < 50) throw bad('Este PDF parece ser uma imagem escaneada (sem texto). Envie o contrato em Word ou um PDF com texto.');
    return { kind: 'pdf', text: t, warnings };
  }
  if (buf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw bad('Formato antigo do Word (.doc). Abra no Word, salve como .docx e envie.');
  if (buf.includes(0)) throw bad('Formato não aceito. Envie .docx, PDF ou .txt.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('windows-1252').decode(buf);
  }
  return { kind: 'txt', text: check(tidy(text)), warnings };

  function check(t: string) {
    if (t.length < 50) throw bad('O arquivo não tem texto suficiente para um contrato.');
    return t;
  }
}

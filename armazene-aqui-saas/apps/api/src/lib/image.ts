import sharp from 'sharp';
import { badRequest } from './errors.js';

const MAGIC: Array<[string, (b: Buffer) => boolean]> = [
  ['jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['webp', (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'],
  ['heic', (b) => b.subarray(4, 12).toString().startsWith('ftyphei') || b.subarray(4, 12).toString().startsWith('ftypmif')],
];

/** Confere o tipo real pelo conteúdo (não confia no Content-Type enviado). */
export function sniffImage(buf: Buffer): string {
  const hit = MAGIC.find(([, test]) => test(buf));
  if (!hit) throw badRequest('Arquivo não é uma imagem JPEG, PNG, WEBP ou HEIC');
  return hit[0];
}

/**
 * Normaliza a selfie: corrige rotação, remove metadados (EXIF/GPS), limita a 720px e recodifica em JPEG.
 * Recodificar também neutraliza conteúdo malicioso embutido no arquivo.
 */
export async function sanitizeSelfie(buf: Buffer): Promise<Buffer> {
  sniffImage(buf);
  const img = sharp(buf, { limitInputPixels: 40_000_000, failOn: 'error' }).rotate();
  const meta = await img.metadata();
  if ((meta.width ?? 0) < 240 || (meta.height ?? 0) < 240) throw badRequest('Selfie com resolução muito baixa');
  return img.resize(720, 720, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

export async function sanitizeLogo(buf: Buffer): Promise<Buffer> {
  sniffImage(buf);
  return sharp(buf, { limitInputPixels: 20_000_000 })
    .resize(256, 256, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * Documento de identidade: imagem é recodificada (sem EXIF/GPS, até 2000 px) e PDF (CNH digital) é aceito
 * só se for PDF de verdade e pequeno. Nada é guardado sem passar por aqui.
 */
export async function sanitizeDocument(buf: Buffer): Promise<{ data: Buffer; mime: 'image/jpeg' | 'application/pdf' }> {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    if (buf.length > 5 * 1024 * 1024) throw badRequest('PDF grande demais (máximo 5 MB)');
    return { data: buf, mime: 'application/pdf' };
  }
  sniffImage(buf);
  const img = sharp(buf, { limitInputPixels: 50_000_000, failOn: 'error' }).rotate();
  const meta = await img.metadata();
  if ((meta.width ?? 0) < 300 || (meta.height ?? 0) < 200) throw badRequest('Foto com resolução muito baixa. Aproxime o documento.');
  const data = await img.resize(2000, 2000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  return { data, mime: 'image/jpeg' };
}

/** Catálogo de modelos e regra de sugestão de preço de compra. */
export interface CatalogModel {
  name: string;
  basePrice: number;
  storages: number[];
  colors: string[];
}

export const CATALOG: CatalogModel[] = [
  ['iPhone 11', 1100, [64, 128, 256], ['Preto', 'Branco', 'Roxo', 'Verde', 'Vermelho', 'Amarelo']],
  ['iPhone 11 Pro', 1350, [64, 256, 512], ['Grafite', 'Prateado', 'Dourado', 'Verde-meia-noite']],
  ['iPhone 11 Pro Max', 1550, [64, 256, 512], ['Grafite', 'Prateado', 'Dourado', 'Verde-meia-noite']],
  ['iPhone 12', 1500, [64, 128, 256], ['Preto', 'Branco', 'Azul', 'Verde', 'Roxo', 'Vermelho']],
  ['iPhone 12 Pro', 1900, [128, 256, 512], ['Grafite', 'Prateado', 'Dourado', 'Azul-Pacífico']],
  ['iPhone 12 Pro Max', 2150, [128, 256, 512], ['Grafite', 'Prateado', 'Dourado', 'Azul-Pacífico']],
  ['iPhone 13', 2000, [128, 256, 512], ['Meia-noite', 'Estelar', 'Azul', 'Rosa', 'Verde', 'Vermelho']],
  ['iPhone 13 Pro', 2500, [128, 256, 512, 1024], ['Grafite', 'Prateado', 'Dourado', 'Azul-Sierra', 'Verde-alpino']],
  ['iPhone 13 Pro Max', 2800, [128, 256, 512, 1024], ['Grafite', 'Prateado', 'Dourado', 'Azul-Sierra', 'Verde-alpino']],
  ['iPhone 14', 2400, [128, 256, 512], ['Meia-noite', 'Estelar', 'Azul', 'Roxo', 'Amarelo', 'Vermelho']],
  ['iPhone 14 Plus', 2600, [128, 256, 512], ['Meia-noite', 'Estelar', 'Azul', 'Roxo', 'Amarelo', 'Vermelho']],
  ['iPhone 14 Pro', 3100, [128, 256, 512, 1024], ['Preto-espacial', 'Prateado', 'Dourado', 'Roxo-profundo']],
  ['iPhone 14 Pro Max', 3500, [128, 256, 512, 1024], ['Preto-espacial', 'Prateado', 'Dourado', 'Roxo-profundo']],
  ['iPhone 15', 3000, [128, 256, 512], ['Preto', 'Azul', 'Verde', 'Amarelo', 'Rosa']],
  ['iPhone 15 Plus', 3300, [128, 256, 512], ['Preto', 'Azul', 'Verde', 'Amarelo', 'Rosa']],
  ['iPhone 15 Pro', 3900, [128, 256, 512, 1024], ['Titânio natural', 'Titânio azul', 'Titânio branco', 'Titânio preto']],
  ['iPhone 15 Pro Max', 4400, [256, 512, 1024], ['Titânio natural', 'Titânio azul', 'Titânio branco', 'Titânio preto']],
  ['iPhone 16e', 3000, [128, 256, 512], ['Preto', 'Branco']],
  ['iPhone 16', 3700, [128, 256, 512], ['Preto', 'Branco', 'Rosa', 'Verde-acinzentado', 'Ultramarino']],
  ['iPhone 16 Plus', 4000, [128, 256, 512], ['Preto', 'Branco', 'Rosa', 'Verde-acinzentado', 'Ultramarino']],
  ['iPhone 16 Pro', 4800, [128, 256, 512, 1024], ['Titânio-deserto', 'Titânio natural', 'Titânio branco', 'Titânio preto']],
  ['iPhone 16 Pro Max', 5400, [256, 512, 1024], ['Titânio-deserto', 'Titânio natural', 'Titânio branco', 'Titânio preto']],
  ['iPhone 17', 4800, [256, 512], ['Preto', 'Branco', 'Azul-névoa', 'Lavanda', 'Sálvia']],
  ['iPhone Air', 5400, [256, 512, 1024], ['Preto-espacial', 'Branco-nuvem', 'Dourado-claro', 'Azul-céu']],
  ['iPhone 17 Pro', 6400, [256, 512, 1024], ['Prateado', 'Laranja-cósmico', 'Azul-profundo']],
  ['iPhone 17 Pro Max', 7200, [256, 512, 1024, 2048], ['Prateado', 'Laranja-cósmico', 'Azul-profundo']],
].map(([name, basePrice, storages, colors]) => ({
  name: name as string,
  basePrice: basePrice as number,
  storages: storages as number[],
  colors: colors as string[],
}));

export const STORAGE_FACTORS = [1, 1.1, 1.22, 1.36, 1.5];
export const CONDITIONS = {
  A: { label: 'Excelente', factor: 1 },
  B: { label: 'Bom', factor: 0.88 },
  C: { label: 'Marcas de uso', factor: 0.74 },
  D: { label: 'Com defeito', factor: 0.5 },
} as const;
export type Condition = keyof typeof CONDITIONS;

export const findModel = (name: string) => CATALOG.find((m) => m.name === name);

export const BRANDS = ['Apple', 'Samsung', 'Motorola', 'Xiaomi', 'Realme', 'Outra'] as const;
export const COMMON_STORAGES = [32, 64, 128, 256, 512, 1024, 2048];

/** Posição da capacidade na lista do modelo; capacidade digitada fora da lista usa a maior que não a ultrapassa. */
export function storageIndex(storages: number[], storageGb: number) {
  const sorted = [...storages].sort((a, b) => a - b);
  const exact = sorted.indexOf(storageGb);
  if (exact >= 0) return exact;
  let i = 0;
  sorted.forEach((s, j) => { if (s <= storageGb) i = j; });
  return i;
}

export function suggestPrice(model: Pick<CatalogModel, 'storages' | 'basePrice'>, storageGb: number, condition: Condition, battery: number, basePrice?: number): number {
  const si = storageIndex(model.storages, storageGb);
  let v = (basePrice ?? model.basePrice) * (STORAGE_FACTORS[si] ?? 1) * CONDITIONS[condition].factor;
  if (battery < 80) v *= 0.9;
  else if (battery >= 95) v *= 1.04;
  return Math.round(v / 50) * 50;
}

export const storageLabel = (gb: number) => (gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`);

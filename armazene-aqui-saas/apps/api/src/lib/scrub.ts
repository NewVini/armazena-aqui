const SAFE_QS = new Set(['page', 'pageSize', 'status', 'days', 'filter', 'sort', 'dir', 'limit', 'before', 'userId', 'model']);
/**
 * Tira dados sensíveis da URL antes do log (LGPD): token do link de assinatura, CPF no caminho
 * e valores de busca (q pode ser CPF, nome, IMEI ou telefone). Só parâmetros técnicos ficam visíveis.
 */
export const scrubUrl = (url: string) => {
  const i = url.indexOf('?');
  const path = (i < 0 ? url : url.slice(0, i)).replace(/\/public\/sign\/[^/]+/, '/public/sign/:token').replace(/\/by-cpf\/[^/]+/, '/by-cpf/:cpf');
  if (i < 0) return path;
  const qs = url
    .slice(i + 1)
    .split('&')
    .map((kv) => {
      const k = kv.split('=')[0] ?? '';
      return SAFE_QS.has(k) ? kv : `${k.slice(0, 40)}=[filtrado]`;
    })
    .join('&');
  return `${path}?${qs}`;
};

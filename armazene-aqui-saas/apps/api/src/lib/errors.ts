export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', msg, details);
export const unauthorized = (msg = 'Não autenticado') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'Sem permissão para esta ação') => new AppError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Registro não encontrado') => new AppError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string) => new AppError(409, 'CONFLICT', msg);
export const gone = (msg: string) => new AppError(410, 'GONE', msg);
export const tooMany = (msg = 'Muitas tentativas. Aguarde um pouco.') => new AppError(429, 'RATE_LIMIT', msg);
export const unprocessable =(msg: string, details?: unknown) => new AppError(422, 'UNPROCESSABLE', msg, details);

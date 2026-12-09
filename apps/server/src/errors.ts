export class AppError extends Error {
  code: string;
  status: number;
  contextual?: boolean;
  constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status; }
}
export function publicError(error: unknown) {
  return error instanceof AppError ? { code: error.code, message: error.message } : { code: 'INTERNAL_ERROR', message: '处理失败，请稍后重试' };
}
export async function resource<T>(promise: Promise<T>) {
  try { return { status: 'ready' as const, data: await promise }; }
  catch (error) { return { status: 'error' as const, error: publicError(error) }; }
}

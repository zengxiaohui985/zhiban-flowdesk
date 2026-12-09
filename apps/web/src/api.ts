import type { ApiResponse } from '@zhiban/contracts';
export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
async function decodeError(response: Response): Promise<never> {
  let value: { error?: { code: string; message: string } } = {};
  try { value = await response.json(); } catch { /* Never display a raw upstream body. */ }
  throw new ApiError(value.error?.code || 'NETWORK', value.error?.message || '无法连接本地工作台，请确认服务已启动');
}
export async function api<T>(path: string, body?: unknown, options: { signal?: AbortSignal; method?: string } = {}): Promise<T> {
  const response = await fetch('/api' + path, { method: options.method || (body === undefined ? 'GET' : 'POST'), headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: options.signal, cache: 'no-store' });
  if (!response.ok) return decodeError(response);
  const value = await response.json() as ApiResponse<T>;
  if (!value.ok) throw new ApiError(value.error.code, value.error.message);
  return value.data;
}
export async function binary(path: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch('/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, cache: 'no-store' });
  if (!response.ok) return decodeError(response);
  return response.blob();
}
export const errorMessage = (error: unknown) => error instanceof ApiError ? error.message : '连接中断，请稍后重试';
export function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename.replace(/[\x00-\x1f/\\]/g, '_'); document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

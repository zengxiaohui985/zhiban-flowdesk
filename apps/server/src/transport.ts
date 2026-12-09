import type { Endpoint } from './config.ts';
import { AppError } from './errors.ts';
export type Fetcher = typeof fetch;
export type BodyMode = 'json' | 'form' | 'multipart';
export async function post(endpoint: Endpoint, body: unknown, signal?: AbortSignal, fetcher: Fetcher = fetch, mode: boolean | BodyMode = false) {
  if (endpoint.configurationError) throw new AppError('CONNECTION_REQUIRED', endpoint.configurationError, 409);
  const bodyMode: BodyMode = mode === true ? 'form' : mode === false ? 'json' : mode;
  const label = (endpoint.interfaceName || '外部接口') + (endpoint.environmentName ? `（${endpoint.environmentName}）` : '');
  const headers = new Headers(endpoint.headers);
  let payload: BodyInit;
  if (bodyMode === 'multipart') {
    headers.delete('Content-Type');
    const formData = new FormData();
    for (const [key, value] of Object.entries((body || {}) as Record<string, string>)) formData.append(key, value);
    payload = formData;
  } else if (bodyMode === 'form') {
    headers.set('Content-Type', 'application/x-www-form-urlencoded');
    payload = new URLSearchParams(body as Record<string, string>);
  } else {
    headers.set('Content-Type', 'application/json');
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  try {
    const response = await fetcher(endpoint.url, { method: 'POST', headers, body: payload, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), redirect: 'error' });
    if (!response.ok) {
      const reason = response.status === 401 || response.status === 403 ? '账号、密钥或访问权限被拒绝' : response.status === 404 ? '接口地址未找到，请检查当前环境的地址' : response.status >= 500 ? '外部服务处理失败' : '外部服务拒绝本次请求';
      throw new AppError('UPSTREAM_HTTP', `${label}失败：HTTP ${response.status}，${reason}`, 502);
    }
    return response;
  } catch (error) {
    if (error instanceof AppError) throw error;
    const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
    const reason = code === 'ENOTFOUND' ? '域名无法解析，请检查地址和网络' : code === 'ECONNREFUSED' ? '连接被拒绝，请检查端口和网络' : code.includes('CERT') || code.includes('TLS') ? '证书校验失败，请检查服务证书' : '连接失败或超时，请检查地址、网络及 VPN';
    throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '查询已取消' : `${label}：${reason}${code ? `（${code}）` : ''}`, 502);
  }
}
export async function bytes(response: Response, limit: number) {
  if (Number(response.headers.get('content-length') || 0) > limit) throw new AppError('RESPONSE_TOO_LARGE', '返回内容过大，暂时无法处理', 502);
  const reader = response.body?.getReader();
  if (!reader) throw new AppError('EMPTY_RESPONSE', '外部服务未返回内容', 502);
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > limit) throw new AppError('RESPONSE_TOO_LARGE', '返回内容过大，暂时无法处理', 502); chunks.push(value); }
  } catch (error) { await reader.cancel().catch(() => {}); if (error instanceof AppError) throw error; throw new AppError('READ_FAILED', '返回内容接收失败，请重试', 502); }
  const data = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; } return data;
}
export async function jsonResponse(response: Response) {
  try { return JSON.parse(new TextDecoder().decode(await bytes(response, 8 * 1024 * 1024))) as unknown; }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError('RESPONSE_FORMAT', '外部服务返回的数据格式不正确', 502); }
}
export async function fileResponse(response: Response) {
  const data = await bytes(response, 25 * 1024 * 1024);
  const prefix = new TextDecoder().decode(data.slice(0, 256)).trimStart();
  if (!data.length || /^[{[<]/.test(prefix)) throw new AppError('FILE_RESPONSE', '文件服务未返回可用文件，请重新查询', 502);
  let type = 'application/octet-stream';
  if (prefix.startsWith('%PDF-')) type = 'application/pdf';
  else if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) type = 'image/jpeg';
  else if (data.slice(0, 8).every((value, index) => value === [137, 80, 78, 71, 13, 10, 26, 10][index]) && data.length >= 8) type = 'image/png';
  else if (prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a')) type = 'image/gif';
  else if (prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP') type = 'image/webp';
  if (type === 'application/octet-stream' && /^(text\/|application\/(?:json|xml|problem\+json))/i.test(response.headers.get('content-type') || '')) throw new AppError('FILE_RESPONSE', '文件服务未返回可用文件，请重新查询', 502);
  return { data, type };
}

import type { WandaInvokeInput, WandaInvokeResult } from '@zhiban/contracts';
import { WANDA_GATEWAY_PATH } from './connections.ts';
import { AppError } from './errors.ts';
import { computeGatewaySignature } from './service.ts';
import { bytes, type Fetcher } from './transport.ts';

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

export function cleanWandaAppKey(raw: string): string {
  return raw.replace(/[-－—–\s]+/g, '');
}

function resolveTargetUrl(customUrl: string, baseUrl: string, env: 'test' | 'production'): URL {
  const custom = customUrl.trim();
  if (custom) {
    try {
      return new URL(custom);
    } catch {
      throw new AppError('INVALID_INPUT', '自定义网关地址格式不正确，请填写完整的 http(s):// 地址', 400);
    }
  }
  const base = baseUrl.trim();
  if (!base) {
    throw new AppError(
      'CONNECTION_REQUIRED',
      `尚未配置万达中台${env === 'production' ? '生产' : '测试'}环境网关地址，请先前往「工作台配置 → 连接配置」填写，或展开填写自定义网关地址`,
      409,
    );
  }
  const cleanBase = base.replace(/\/+$/, '');
  const full = /\/clientgateway\/?$/i.test(cleanBase) ? `${cleanBase.replace(/\/+$/, '')}/` : `${cleanBase}${WANDA_GATEWAY_PATH}`;
  try {
    return new URL(full);
  } catch {
    throw new AppError('CONNECTION_REQUIRED', '连接配置中的万达中台网关地址格式不正确', 409);
  }
}

function extractFilename(disposition: string | null, contentType: string): string {
  if (disposition) {
    const utf8Match = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      } catch {
        return utf8Match[1].trim().replace(/^["']|["']$/g, '');
      }
    }
    const plainMatch = disposition.match(/filename\s*=\s*"?([^";]+)"?/i);
    if (plainMatch?.[1]) return plainMatch[1].trim();
  }
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const extMap: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'application/zip': '.zip',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/msword': '.doc',
  };
  return `gateway-file${extMap[mime] || '.bin'}`;
}

function isBinaryResponse(contentType: string, disposition: string | null): boolean {
  if (disposition && /attachment|filename/i.test(disposition)) return true;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (!mime) return false;
  if (mime.startsWith('image/') || mime.startsWith('audio/') || mime.startsWith('video/')) return true;
  if (
    mime === 'application/pdf' ||
    mime === 'application/octet-stream' ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed' ||
    mime === 'application/msword' ||
    mime === 'application/vnd.ms-excel' ||
    mime.startsWith('application/vnd.')
  ) {
    return true;
  }
  return false;
}

export async function invokeWandaGateway(
  input: WandaInvokeInput,
  gatewayEnv: { baseUrl: string; headers: Record<string, string>; signTime: string },
  signal?: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<WandaInvokeResult> {
  const url = resolveTargetUrl(input.customUrl, gatewayEnv.baseUrl, input.env);
  const appid = input.appid.trim();
  const apiname = input.apiname.trim();
  const cleanedKey = cleanWandaAppKey(input.appkey);
  const keyLen = Buffer.byteLength(cleanedKey, 'utf8');
  if (![16, 24, 32].includes(keyLen)) {
    throw new AppError('INVALID_INPUT', `appkey 去除横杠后长度为 ${keyLen} 字节，需为 16、24 或 32 字节`, 400);
  }

  const signature = computeGatewaySignature(appid, apiname, cleanedKey, gatewayEnv.signTime);

  for (const item of input.queryParams || []) {
    if (item.enabled === false) continue;
    const key = item.key.trim();
    if (!key) continue;
    url.searchParams.append(key, item.value);
  }

  const headers: Record<string, string> = { ...(gatewayEnv.headers || {}) };
  for (const item of input.headers || []) {
    if (item.enabled === false) continue;
    const key = item.key.trim();
    if (!key) continue;
    headers[key] = item.value;
  }
  // 万达中台网关仅注入 appid / apiname / signature，不额外注入 signTime
  headers.appid = appid;
  headers.apiname = apiname;
  headers.signature = signature;

  const hasContentType = Object.keys(headers).some(k => k.toLowerCase() === 'content-type');
  let body: string | undefined;
  let bodyPreview = '';

  if (input.method === 'POST') {
    if (input.bodyType === 'json') {
      const rawJson = input.bodyJson.trim();
      if (rawJson) {
        try {
          JSON.parse(rawJson);
        } catch {
          throw new AppError('INVALID_INPUT', 'Body 中的 JSON 格式不正确，请检查后再发送', 400);
        }
      }
      if (!hasContentType) headers['Content-Type'] = 'application/json; charset=utf-8';
      body = rawJson || '{}';
      bodyPreview = body.slice(0, 4000);
    } else if (input.bodyType === 'form') {
      const form = new URLSearchParams();
      for (const item of input.formParams || []) {
        if (item.enabled === false) continue;
        const key = item.key.trim();
        if (!key) continue;
        form.append(key, item.value);
      }
      if (!hasContentType) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
      body = form.toString();
      bodyPreview = body.slice(0, 4000);
    }
  }

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetcher(url.toString(), {
      method: input.method,
      headers,
      body,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
    });
  } catch (error) {
    if (signal?.aborted) throw new AppError('ABORTED', '已取消本次请求', 499);
    const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
    throw new AppError('UPSTREAM_NETWORK', `万达中台请求失败或超时${code ? `（${code}）` : ''}，请检查网络与网关地址`, 502);
  }

  const elapsedMs = Date.now() - startedAt;
  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const disposition = response.headers.get('content-disposition');
  const rawBytes = await bytes(response, MAX_RESPONSE_BYTES);
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  const requestSnapshot = {
    url: url.toString(),
    method: input.method,
    headers,
    bodyPreview,
  };

  if (isBinaryResponse(contentType, disposition)) {
    return {
      status: response.status,
      statusText: response.statusText || '',
      elapsedMs,
      contentType,
      size: rawBytes.byteLength,
      kind: 'binary',
      filename: extractFilename(disposition, contentType),
      bodyBase64: Buffer.from(rawBytes).toString('base64'),
      responseHeaders,
      requestSnapshot,
    };
  }

  const text = new TextDecoder().decode(rawBytes);
  const trimmed = text.trim();
  let kind: 'json' | 'text' = 'text';
  let bodyText = text;
  if (contentType.toLowerCase().includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      bodyText = JSON.stringify(parsed, null, 2);
      kind = 'json';
    } catch {
      kind = 'text';
    }
  }

  return {
    status: response.status,
    statusText: response.statusText || '',
    elapsedMs,
    contentType,
    size: rawBytes.byteLength,
    kind,
    bodyText,
    responseHeaders,
    requestSnapshot,
  };
}

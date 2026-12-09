import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { CryptoActionInput, CryptoDecryptResult, CryptoEncoding, CryptoMode, CryptoSmartHit, CryptoSmartResult } from '@zhiban/contracts';
import { AppError } from './errors.ts';

export const DEFAULT_SM4_IV = '0000000000000000';
const AES_SALTED_PREFIX = 'U2FsdGVkX1';
const SALTED_MAGIC = Buffer.from('Salted__', 'ascii');
const HEX_RE = /[0-9a-fA-F]{32,}/g;
const B64_RE = /[A-Za-z0-9+/=]{24,}/g;
const HASH_RE = /###\(([0-9a-fA-F]+)\)###/g;
const DEFAULT_MAX_CANDIDATES = 5000;

function normalize16Bytes(value: string): Buffer {
  const raw = Buffer.from(value, 'utf8');
  if (raw.length === 16) return raw;
  const out = Buffer.alloc(16, 0);
  raw.copy(out, 0, 0, Math.min(raw.length, 16));
  return out;
}

/** OpenSSL EVP_BytesToKey (MD5, 1 iteration) — matches CryptoJS.AES passphrase mode */
function evpBytesToKey(passphrase: Buffer, salt: Buffer): { key: Buffer; iv: Buffer } {
  const d1 = createHash('md5').update(passphrase).update(salt).digest();
  const d2 = createHash('md5').update(d1).update(passphrase).update(salt).digest();
  const d3 = createHash('md5').update(d2).update(passphrase).update(salt).digest();
  return { key: Buffer.concat([d1, d2]), iv: d3 };
}

export function encryptAES(plaintext: string, passphrase: string): string {
  const salt = randomBytes(8);
  const { key, iv } = evpBytesToKey(Buffer.from(passphrase, 'utf8'), salt);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([SALTED_MAGIC, salt, encrypted]).toString('base64');
}

export function decryptAES(ciphertext: string, passphrase: string): string {
  const raw = Buffer.from(ciphertext.trim(), 'base64');
  if (raw.length < 32 || !raw.subarray(0, 8).equals(SALTED_MAGIC)) {
    throw new AppError('CRYPTO_FAILED', 'AES 解密失败或密文格式不正确');
  }
  const salt = raw.subarray(8, 16);
  const body = raw.subarray(16);
  if (body.length === 0 || body.length % 16 !== 0) {
    throw new AppError('CRYPTO_FAILED', 'AES 密文长度不合法');
  }
  const { key, iv } = evpBytesToKey(Buffer.from(passphrase, 'utf8'), salt);
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    const buf = Buffer.concat([decipher.update(body), decipher.final()]);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (!text) throw new Error('empty');
    return text;
  } catch {
    throw new AppError('CRYPTO_FAILED', 'AES 解密失败或密钥不匹配');
  }
}

export function encryptSM4(plaintext: string, keyStr: string, mode: CryptoMode = 'ecb', encoding: CryptoEncoding = 'hex', ivStr?: string): string {
  const key = normalize16Bytes(keyStr);
  const cipher = mode === 'cbc'
    ? createCipheriv('sm4-cbc', key, normalize16Bytes(ivStr || DEFAULT_SM4_IV))
    : createCipheriv('sm4-ecb', key, null);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return encoding === 'base64' ? encrypted.toString('base64') : encrypted.toString('hex');
}

export function decryptSM4(ciphertext: string, keyStr: string, mode: CryptoMode = 'ecb', encoding: CryptoEncoding = 'hex', ivStr?: string): string {
  const trimmed = ciphertext.trim();
  const body = encoding === 'base64' ? Buffer.from(trimmed, 'base64') : Buffer.from(trimmed, 'hex');
  if (body.length === 0 || body.length % 16 !== 0) {
    throw new AppError('CRYPTO_FAILED', 'SM4 密文长度不是 16 字节整数倍');
  }
  const key = normalize16Bytes(keyStr);
  try {
    const decipher = mode === 'cbc'
      ? createDecipheriv('sm4-cbc', key, normalize16Bytes(ivStr || DEFAULT_SM4_IV))
      : createDecipheriv('sm4-ecb', key, null);
    const buf = Buffer.concat([decipher.update(body), decipher.final()]);
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new AppError('CRYPTO_FAILED', `SM4-${mode.toUpperCase()} 解密失败或密钥不匹配`);
  }
}

export function encryptText(input: CryptoActionInput): { output: string; algorithm: string } {
  if (input.algorithm === 'aes') {
    return { output: encryptAES(input.text, input.key), algorithm: 'AES' };
  }
  const output = encryptSM4(input.text, input.key, input.mode, input.encoding, input.iv);
  const label = `SM4-${input.mode.toUpperCase()}${input.encoding === 'base64' ? ' (Base64)' : ''}`;
  return { output, algorithm: label };
}

function isBlockAlignedHex(s: string): boolean {
  return s.length >= 32 && s.length % 32 === 0 && /^[0-9a-fA-F]+$/.test(s);
}

function isPlausibleBase64(s: string): boolean {
  return s.length >= 24 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
}

function trimCandidate(raw: string): { value: string; offset: number } | null {
  const saltedIdx = raw.indexOf(AES_SALTED_PREFIX);
  if (saltedIdx >= 0) {
    const value = raw.slice(saltedIdx);
    return isPlausibleBase64(value) ? { value, offset: saltedIdx } : null;
  }
  const labelMatch = raw.match(/^[A-Za-z0-9_]+=+/);
  if (labelMatch) {
    const value = raw.slice(labelMatch[0].length);
    return isPlausibleBase64(value) ? { value, offset: labelMatch[0].length } : null;
  }
  return isPlausibleBase64(raw) ? { value: raw, offset: 0 } : null;
}

export function isReadable(text: string): boolean {
  if (!text || !text.length) return false;
  let printable = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) return false;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) printable++;
  }
  return printable / text.length >= 0.8;
}

function tryDecryptCandidate(candidate: string, key: string, iv: string): { algorithm: string; plaintext: string } | null {
  // 1. ###(...)### 包裹模式
  const hashMatch = candidate.match(/^#{2,}\((.+)\)#{2,}$/);
  if (hashMatch) {
    const inner = hashMatch[1].trim();
    if (isBlockAlignedHex(inner)) {
      for (const mode of ['ecb', 'cbc'] as const) {
        try {
          const plain = decryptSM4(inner, key, mode, 'hex', iv);
          if (plain && isReadable(plain)) return { algorithm: `SM4-${mode.toUpperCase()}`, plaintext: plain };
        } catch { /* skip */ }
      }
    }
    return { algorithm: 'HASH-UNWRAP', plaintext: inner };
  }

  // 2. AES Salted 指纹
  if (candidate.startsWith(AES_SALTED_PREFIX)) {
    try {
      const plain = decryptAES(candidate, key);
      if (plain && isReadable(plain)) return { algorithm: 'AES', plaintext: plain };
    } catch { /* skip */ }
    return null;
  }

  // 3. 块对齐 Hex -> SM4-ECB -> SM4-CBC
  if (isBlockAlignedHex(candidate)) {
    for (const mode of ['ecb', 'cbc'] as const) {
      try {
        const plain = decryptSM4(candidate, key, mode, 'hex', iv);
        if (plain && isReadable(plain)) return { algorithm: `SM4-${mode.toUpperCase()}`, plaintext: plain };
      } catch { /* skip */ }
    }
    return null;
  }

  // 4. Base64 -> SM4-ECB (Base64) -> SM4-CBC (Base64) -> AES
  if (isPlausibleBase64(candidate)) {
    for (const mode of ['ecb', 'cbc'] as const) {
      try {
        const plain = decryptSM4(candidate, key, mode, 'base64', iv);
        if (plain && isReadable(plain)) return { algorithm: `SM4-${mode.toUpperCase()}-B64`, plaintext: plain };
      } catch { /* skip */ }
    }
    try {
      const plain = decryptAES(candidate, key);
      if (plain && isReadable(plain)) return { algorithm: 'AES', plaintext: plain };
    } catch { /* skip */ }
  }
  return null;
}

function extractCandidates(text: string, maxCandidates = DEFAULT_MAX_CANDIDATES) {
  const list: { value: string; index: number }[] = [];
  let m: RegExpExecArray | null;

  HEX_RE.lastIndex = 0;
  while ((m = HEX_RE.exec(text)) !== null) {
    if (isBlockAlignedHex(m[0])) list.push({ value: m[0], index: m.index });
  }

  B64_RE.lastIndex = 0;
  while ((m = B64_RE.exec(text)) !== null) {
    const seg = m[0];
    if (/^[0-9a-fA-F]+$/.test(seg)) continue;
    const trimmed = trimCandidate(seg);
    if (trimmed) list.push({ value: trimmed.value, index: m.index + trimmed.offset });
  }

  HASH_RE.lastIndex = 0;
  while ((m = HASH_RE.exec(text)) !== null) {
    list.push({ value: m[0], index: m.index });
  }

  list.sort((a, b) => a.index - b.index || b.value.length - a.value.length);
  const deduped: { value: string; index: number }[] = [];
  for (const cand of list) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.index === cand.index && (cand.value.startsWith(prev.value) || prev.value.startsWith(cand.value))) {
      if (cand.value.length > prev.value.length) deduped[deduped.length - 1] = cand;
      continue;
    }
    deduped.push(cand);
  }
  return { candidates: deduped.slice(0, maxCandidates), truncated: deduped.length > maxCandidates };
}

function restoreText(text: string, hits: CryptoSmartHit[]): string {
  if (!hits.length) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.index < cursor) continue;
    parts.push(text.slice(cursor, h.index), h.plaintext);
    cursor = h.index + h.value.length;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

export function smartDecryptText(text: string, key: string, iv?: string): CryptoSmartResult {
  const effectiveIv = iv?.trim() || DEFAULT_SM4_IV;
  const { candidates, truncated } = extractCandidates(text, DEFAULT_MAX_CANDIDATES);
  const hits: CryptoSmartHit[] = [];
  for (const c of candidates) {
    const result = tryDecryptCandidate(c.value, key, effectiveIv);
    if (result) hits.push({ value: c.value, index: c.index, algorithm: result.algorithm, plaintext: result.plaintext });
  }
  hits.sort((a, b) => a.index - b.index || b.value.length - a.value.length);
  const nonOverlapping: CryptoSmartHit[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.index < cursor) continue;
    nonOverlapping.push(h);
    cursor = h.index + h.value.length;
  }
  return { hits: nonOverlapping, restored: restoreText(text, nonOverlapping), scanned: candidates.length, truncated };
}

export function decryptText(input: CryptoActionInput): CryptoDecryptResult {
  const trimmed = input.text.trim();
  // 先尝试按用户选定的算法+模式+编码整段解密
  try {
    const output = input.algorithm === 'aes'
      ? decryptAES(trimmed, input.key)
      : decryptSM4(trimmed, input.key, input.mode, input.encoding, input.iv);
    if (output && isReadable(output)) {
      const label = input.algorithm === 'aes'
        ? 'AES'
        : `SM4-${input.mode.toUpperCase()}${input.encoding === 'base64' ? ' (Base64)' : ''}`;
      return { kind: 'plain', output, algorithm: label };
    }
  } catch { /* 整段失败，自动回落到智能识别 */ }

  const smart = smartDecryptText(input.text, input.key, input.iv);
  if (smart.hits.length > 0) return { kind: 'smart', ...smart };
  throw new AppError('CRYPTO_FAILED', '解密失败，请检查算法、模式、编码或密钥是否正确');
}

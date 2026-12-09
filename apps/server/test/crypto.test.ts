import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptAES, decryptAES, encryptSM4, decryptSM4, smartDecryptText, decryptText } from '../src/crypto-engine.ts';

test('AES Salted encryption matches CryptoJS U2FsdGVkX1 format and round-trips', () => {
  const cipher = encryptAES('上海市浦东新区示例路1号', 'my-passphrase');
  assert(cipher.startsWith('U2FsdGVkX1'));
  assert.equal(decryptAES(cipher, 'my-passphrase'), '上海市浦东新区示例路1号');
  assert.throws(() => decryptAES(cipher, 'wrong-passphrase'));
});

test('SM4 ECB/CBC supports both Hex and Base64 and matches SM4Util vector', () => {
  const b64 = encryptSM4('362330199508113495', '1qaz2wsx3edc4rfv', 'ecb', 'base64');
  assert.equal(b64, 'zX6xXfL3CFhTRVFTSdxK7Red/PH82mvKmICAbqSxVWQ=');
  assert.equal(decryptSM4(b64, '1qaz2wsx3edc4rfv', 'ecb', 'base64'), '362330199508113495');

  const hex = encryptSM4('张三-测试明文', '1qaz2wsx3edc4rfv', 'ecb', 'hex');
  assert.equal(hex.length % 32, 0);
  assert.equal(decryptSM4(hex, '1qaz2wsx3edc4rfv', 'ecb', 'hex'), '张三-测试明文');

  const cbcHex = encryptSM4('CBC测试数据', '1qaz2wsx3edc4rfv', 'cbc', 'hex', '1234567890abcdef');
  assert.equal(decryptSM4(cbcHex, '1qaz2wsx3edc4rfv', 'cbc', 'hex', '1234567890abcdef'), 'CBC测试数据');
});

test('smartDecrypt restores mixed logs containing SM4 Hex, SM4 Base64, ###(hex)###, and AES Salted in place', () => {
  const key = '1qaz2wsx3edc4rfv';
  const sm4Hex = encryptSM4('13800138000', key, 'ecb', 'hex');
  const sm4B64 = encryptSM4('362330199508113495', key, 'ecb', 'base64');
  const aesSalted = encryptAES('上海市黄浦区', key);
  const log = `INFO phone=###(${sm4Hex})### idCard=${sm4B64} addr=${aesSalted} plain=###(310101199001010011)###`;

  const result = smartDecryptText(log, key);
  assert.equal(result.hits.length, 4);
  assert.equal(result.restored, 'INFO phone=13800138000 idCard=362330199508113495 addr=上海市黄浦区 plain=310101199001010011');

  // decryptText falls back to smart decrypt automatically on mixed logs
  const fallback = decryptText({ text: log, key, algorithm: 'sm4', mode: 'ecb', encoding: 'hex' });
  assert.equal(fallback.kind, 'smart');
  if (fallback.kind === 'smart') {
    assert.equal(fallback.restored, result.restored);
  }
});

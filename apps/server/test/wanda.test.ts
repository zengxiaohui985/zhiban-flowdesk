import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanWandaAppKey, invokeWandaGateway } from '../src/wanda.ts';
import { computeGatewaySignature } from '../src/service.ts';
import { createStore } from '../src/store.ts';
import type { Fetcher } from '../src/transport.ts';

test('cleanWandaAppKey removes half-width, full-width, em dashes and spaces', () => {
  assert.equal(cleanWandaAppKey('1234-5678－90ab—cdef 1234'), '1234567890abcdef1234');
});

test('invokeWandaGateway strips dashes, injects appid/apiname/signature without signTime, and parses JSON', async () => {
  let seenUrl = '';
  let seenHeaders: Record<string, string> = {};
  let seenBody = '';
  const fetcher = (async (url: string, init: RequestInit) => {
    seenUrl = url;
    seenHeaders = Object.fromEntries(new Headers(init.headers).entries());
    seenBody = String(init.body || '');
    return new Response(JSON.stringify({ code: 200, data: { ok: true } }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }) as Fetcher;

  const res = await invokeWandaGateway(
    {
      env: 'test',
      customUrl: '',
      method: 'POST',
      appid: 'app-001',
      apiname: 'api.person.query',
      appkey: '1234-5678-90ab-cdef',
      bodyType: 'json',
      bodyJson: '{"xm":"张三"}',
      queryParams: [{ key: 'v', value: '1', enabled: true }],
      formParams: [],
      headers: [{ key: 'X-Custom', value: 'yes', enabled: true }],
    },
    { baseUrl: 'https://gw.example.invalid', headers: {}, signTime: '1700000000' },
    undefined,
    fetcher,
  );

  assert.equal(seenUrl, 'https://gw.example.invalid/clientgateway/?v=1');
  assert.equal(seenHeaders.appid, 'app-001');
  assert.equal(seenHeaders.apiname, 'api.person.query');
  assert.equal(seenHeaders.signature, computeGatewaySignature('app-001', 'api.person.query', '1234567890abcdef', '1700000000'));
  assert.equal(seenHeaders.signtime, undefined);
  assert.equal(seenHeaders['x-custom'], 'yes');
  assert.equal(seenBody, '{"xm":"张三"}');
  assert.equal(res.kind, 'json');
  assert.equal(res.status, 200);
  assert(res.bodyText?.includes('"ok": true'));
});

test('invokeWandaGateway detects binary file stream and extracts filename', async () => {
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  const fetcher = (async () =>
    new Response(pdfBytes, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': "attachment; filename*=UTF-8''%E8%AF%81%E6%98%8E.pdf",
      },
    })) as Fetcher;

  const res = await invokeWandaGateway(
    {
      env: 'production',
      customUrl: 'https://gw.example.invalid/clientgateway/',
      method: 'POST',
      appid: 'app-002',
      apiname: 'api.file.download',
      appkey: '1234567890abcdef',
      bodyType: 'form',
      bodyJson: '',
      queryParams: [],
      formParams: [{ key: 'id', value: '99', enabled: true }],
      headers: [],
    },
    { baseUrl: '', headers: {}, signTime: '1700000000' },
    undefined,
    fetcher,
  );

  assert.equal(res.kind, 'binary');
  assert.equal(res.filename, '证明.pdf');
  assert.equal(res.size, pdfBytes.byteLength);
  assert.equal(res.bodyBase64, Buffer.from(pdfBytes).toString('base64'));
});

test('store persists, updates, and deletes wanda presets with cleaned appkey', () => {
  const store = createStore(':memory:');
  try {
    const saved = store.saveWandaPreset({
      name: '医保参保查询',
      env: 'test',
      customUrl: '',
      method: 'POST',
      appid: 'test-a1',
      apiname: 'yb.query.test',
      appkey: '1234-5678-90ab-cdef',
      envCreds: {
        test: { appid: 'test-a1', apiname: 'yb.query.test', appkey: '1234-5678-90ab-cdef' },
        production: { appid: 'prod-a1', apiname: 'yb.query.prod', appkey: 'abcd-ef01-2345-6789' },
      },
      bodyType: 'json',
      bodyJson: '{}',
      queryParams: [],
      formParams: [],
      headers: [],
    });
    assert.equal(saved.appkey, '1234567890abcdef');
    assert.equal(saved.envCreds.test.appid, 'test-a1');
    assert.equal(saved.envCreds.production.appid, 'prod-a1');
    assert.equal(saved.envCreds.production.appkey, 'abcdef0123456789');
    assert.equal(store.listWandaPresets().length, 1);

    const updated = store.saveWandaPreset({ ...saved, name: '医保参保查询V2' }, saved.id);
    assert.equal(updated.id, saved.id);
    assert.equal(store.listWandaPresets()[0]?.name, '医保参保查询V2');

    store.removeWandaPreset(saved.id);
    assert.equal(store.listWandaPresets().length, 0);
  } finally {
    store.close();
  }
});

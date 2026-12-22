import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../src/service.ts';
import { createStore } from '../src/store.ts';
import { createApp } from '../src/app.ts';
import { connectionSchema } from '../src/config.ts';
import { sampleDefaults, sampleService } from '../src/samples.ts';
import { fileResponse } from '../src/transport.ts';
import { AppError } from '../src/errors.ts';
import type { Fetcher } from '../src/transport.ts';

const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const success = (data: unknown) => ({ isSuccess: true, code: '200', data });
const endpoint = (path: string) => ({ url: 'https://unit.invalid/' + path, headers: {} });
function config() { return connectionSchema.parse({ cases: { token: { ...endpoint('token'), body: { clientId: 'unit-client', clientSecret: 'unit-secret' } }, base: endpoint('base'), materials: endpoint('materials'), list: endpoint('list'), download: endpoint('download') }, certificates: { login: { ...endpoint('login'), body: { account: 'unit-account', password: 'unit-password' } }, query: { ...endpoint('cert-query'), fixedBody: { businessCode: 'request-purpose', orgName: '' } }, original: { ...endpoint('original'), fixedBody: { businessCode: 'original-purpose' } }, thumbnail: { ...endpoint('thumbnail'), fixedBody: { businessCode: 'thumbnail-purpose' } }, personalHolderType: '居民身份证', enterpriseHolderType: null, allCategories: null } }); }
function mockFetch(callback: (path: string, init: RequestInit) => Response | Promise<Response>): Fetcher { return (async (url: string | URL | Request, init: RequestInit = {}) => callback(new URL(String(url)).pathname.slice(1), init)) as Fetcher; }

test('user samples retain real shapes, duplicate materials, independent holder structures and missing files', async () => {
  const service = createService('sample');
  const detail = await service.caseQuery(sampleDefaults.applyNo);
  assert.equal(detail.records.status, 'ready'); assert.equal(detail.materials.status, 'ready');
  if (detail.records.status !== 'ready' || detail.materials.status !== 'ready') return;
  assert.equal(detail.records.data.length, 1); assert.equal(detail.materials.data.length, 7);
  assert.equal(new Set(detail.materials.data.map(row => row.stuffId)).size, 7);
  const book = await service.book({ targetNo: sampleDefaults.targetNo, pageNo: 1, pageSize: 50 });
  assert.deepEqual([book.apply.length, book.totalCount, book.totalPage], [10, 31, 4]);
  assert.equal(book.apply[9].applyNo, sampleDefaults.applyNo);
  await assert.rejects(() => service.book({ targetNo: sampleDefaults.targetNo, pageNo: 2, pageSize: 50 }), (error: AppError) => error.code === 'SAMPLE_UNAVAILABLE');
  const result = await service.certificates({ holderCode: sampleDefaults.holderCode, holderKind: 'person', catMainCode: sampleDefaults.catMainCode });
  assert.equal(result.certificates.length, 1);
  const original = await service.original(result.queryId, result.certificates[0].certUuid);
  const extension = original.EXTENDDATA as { CZRK: { DJSX: unknown[] }[]; ZZBD: unknown[] };
  assert.equal(extension.CZRK.length, 4); assert.equal(extension.ZZBD.length, 1); assert(extension.CZRK.every(row => row.DJSX.length === 1));
  assert.equal(original.SOPTPIC, '');
  await assert.rejects(() => service.thumbnail(result.queryId, result.certificates[0].certUuid), (error: AppError) => error.code === 'SAMPLE_FILE_MISSING');
});

test('case query acquires one token, maps accessToken, preserves successful materials on detail failure', async () => {
  const calls: { path: string; body: unknown }[] = [];
  const fetcher = mockFetch((path, init) => {
    calls.push({ path, body: path === 'token' ? Object.fromEntries(new URLSearchParams(String(init.body))) : JSON.parse(String(init.body)) });
    if (path === 'token') return json({ access_token: 'unit-token', expires_in: 3600 });
    if (path === 'base') return new Response('not available', { status: 503 });
    if (path === 'materials') return json(success([{ stuffId: 'unit-file', stuffName: '材料', filename: 'a.pdf' }]));
    throw new Error('Unexpected request');
  });
  const service = createService('live', config(), fetcher);
  const result = await service.caseQuery('unit-case');
  assert.equal(result.records.status, 'error'); assert.equal(result.materials.status, 'ready');
  assert.equal(calls.filter(row => row.path === 'token').length, 1);
  assert.deepEqual(calls.find(row => row.path === 'materials')?.body, { applyNo: 'unit-case', accessToken: 'unit-token' });
  assert.deepEqual(calls[0].body, { clientId: 'unit-client', clientSecret: 'unit-secret' });
  await service.caseMaterials('unit-case');
  assert.equal(calls.filter(row => row.path === 'base').length, 1, 'a materials retry must not replay the detail query');
});

test('book passes targetNo and pagination exactly; malformed success does not become empty data', async () => {
  let requestBody: unknown;
  const service = createService('live', config(), mockFetch((path, init) => {
    if (path === 'token') return json({ access_token: 'unit-token' });
    requestBody = JSON.parse(String(init.body));
    return json(success({ totalCount: 0, totalPage: 0, apply: [] }));
  }));
  await service.book({ targetNo: 'unit-person', pageNo: 3, pageSize: 20 });
  assert.deepEqual(requestBody, { targetNo: 'unit-person', pageNo: 3, pageSize: 20, accessToken: 'unit-token' });
  const broken = createService('live', config(), mockFetch(path => json(path === 'token' ? { access_token: 'unit-token' } : success([]))));
  await assert.rejects(() => broken.book({ targetNo: 'unit-person', pageNo: 1, pageSize: 10 }), (error: AppError) => error.code === 'RESPONSE_SCHEMA');
});

test('certificate sessions are per query, certUuid is scoped, request purpose is never copied from result', async () => {
  let loginCount = 0;
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const service = createService('live', config(), mockFetch((path, init) => {
    const body = JSON.parse(String(init.body)); calls.push({ path, body });
    if (path === 'login') return json({ sessionId: 'unit-session-' + ++loginCount });
    if (path === 'cert-query') return json([{ certUuid: body.sessionId + '-cert', catMainCode: 'unit-type', certCode: 'unit-number', businessCode: 'response-title' }]);
    if (path === 'original') return json({ HOLDERNAME: 'unit-holder' });
    if (path === 'thumbnail') return new Response('%PDF-1.4\n unit file');
    throw new Error('Unexpected request');
  }));
  const input = { holderCode: 'unit-holder', holderKind: 'person' as const, catMainCode: 'unit-type' };
  const a = await service.certificates(input), b = await service.certificates(input);
  assert.notEqual(a.queryId, b.queryId);
  await service.original(a.queryId, a.certificates[0].certUuid);
  await service.thumbnail(b.queryId, b.certificates[0].certUuid);
  assert.deepEqual(calls.find(row => row.path === 'original')?.body, { businessCode: 'original-purpose', sessionId: 'unit-session-1', certUuid: 'unit-session-1-cert' });
  assert.equal(calls.find(row => row.path === 'thumbnail')?.body.sessionId, 'unit-session-2');
  assert.equal(calls.find(row => row.path === 'cert-query')?.body.businessCode, 'request-purpose');
  const before = calls.length;
  await assert.rejects(() => service.original(a.queryId, b.certificates[0].certUuid), (error: AppError) => error.code === 'CERT_NOT_IN_QUERY');
  assert.equal(calls.length, before);
});

test('unknown enterprise and all-category rules do not make speculative requests', async () => {
  let calls = 0; const service = createService('live', config(), mockFetch(() => { calls++; return json({}); }));
  await assert.rejects(() => service.certificates({ holderCode: 'unit-company', holderKind: 'organization', catMainCode: 'unit-type' }), (error: AppError) => error.code === 'HOLDER_TYPE_PENDING');
  await assert.rejects(() => service.certificates({ holderCode: 'unit-person', holderKind: 'person' }), (error: AppError) => error.code === 'ALL_CATEGORIES_PENDING');
  assert.equal(calls, 0);
});

test('binary errors and login HTML are rejected rather than downloaded as files', async () => {
  for (const body of ['{"code":"expired"}', '<!doctype html><title>login</title>', 'service error', '']) await assert.rejects(() => fileResponse(new Response(body)), (error: AppError) => error.code === 'FILE_RESPONSE');
  const pdf = await fileResponse(new Response('%PDF-1.4\nunit')); assert.equal(pdf.type, 'application/pdf');
  const png = await fileResponse(new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]))); assert.equal(png.type, 'image/png');
});

test('certificate dictionary persists, preserves leading zero, rejects duplicates and does not resurrect deleted seeds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiban-db-')), file = join(dir, 'test.sqlite');
  try {
    const a = createStore(file); a.save({ name: 'unit-type', code: '0000123' }, 'unit-type'); a.remove('identity'); a.close();
    const b = createStore(file); assert.equal(b.list().find(row => row.id === 'unit-type')?.code, '0000123'); assert(!b.list().some(row => row.id === 'identity'));
    assert.throws(() => b.save({ name: 'duplicate', code: '0000123' }), (error: AppError) => error.code === 'DUPLICATE_CODE'); b.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('local API validates input, exposes no secrets, and rejects foreign origins', async () => {
  const store = createStore(':memory:');
  try {
    const app = createApp({ mode: 'sample', store, service: createService('sample') });
    const bootstrap = await app.request('http://localhost/api/bootstrap'); const value = await bootstrap.json();
    assert(value.ok); assert.equal(value.data.mode, 'sample'); assert(!/password|clientSecret|sessionId|cookie/i.test(JSON.stringify(value)));
    const invalid = await app.request('http://localhost/api/cases/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetNo: '', pageNo: -1 }) }); assert.equal(invalid.status, 400);
    const foreign = await app.request('http://localhost/api/cert-codes', { headers: { Origin: 'https://unit.invalid' } }); assert.equal(foreign.status, 403);
    const create = await app.request('http://localhost/api/cert-codes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '  unit  ', code: ' 0009 ' }) }); const added = await create.json(); assert.equal(added.data.code, '0009'); assert.equal(added.data.name, 'unit');
    const accRes = await app.request('http://localhost/api/login-accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '测试人员', userId: 'unit-uid-1', userType: 'smzy' }) });
    assert.equal(accRes.status, 201);
    const acc = await accRes.json();
    assert.equal(acc.data.userId, 'unit-uid-1');
    const dupAcc = await app.request('http://localhost/api/login-accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '重复', userId: 'unit-uid-1', userType: 'qykj' }) });
    assert.equal(dupAcc.status, 409);
    assert.equal((await app.request('http://localhost/private/connections.json')).status, 404);
  } finally { store.close(); }
});

test('login helper fetches token from fixed auth host and builds test/production SSO URLs', async () => {
  const seen: string[] = [];
  const fetcher = (async (url: string) => {
    seen.push(url);
    if (url.includes('bad-user')) return new Response('<html>error</html>');
    return new Response('unit-access-token-123\n');
  }) as Fetcher;
  const service = createService('live', undefined, fetcher);
  const testRes = await service.loginToken({ userId: 'uid-person', userType: 'smzy', env: 'test' });
  assert.equal(seen[0], 'https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=uid-person');
  assert.equal(testRes.token, 'unit-access-token-123');
  assert.equal(testRes.loginUrl, 'https://zwdtyjschange.sh.gov.cn/smzy/shspace/loginsso/in?access_token=unit-access-token-123');

  const prodRes = await service.loginToken({ userId: 'uid-corp', userType: 'qykj', env: 'production' });
  assert.equal(prodRes.loginUrl, 'https://zwdt.sh.gov.cn/qykj/shspace/loginsso/in?access_token=unit-access-token-123');

  await assert.rejects(() => service.loginToken({ userId: 'bad-user', userType: 'smzy', env: 'test' }), (err: AppError) => err.code === 'RESPONSE_FORMAT');
});

test('birth compare logs in via userId SSO cookie jar and fetches born apply data', async () => {
  const seen: { url: string; cookie: string | null; body: string | null }[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    seen.push({ url, cookie: headers.get('cookie'), body: init.body ? String(init.body) : null });
    if (url.startsWith('https://zwdtuser.sh.gov.cn/')) return new Response('sso-token-xyz');
    if (url.includes('/smzy/shspace/loginsso/in')) {
      return new Response('', {
        status: 302,
        headers: {
          Location: '/smzy/home',
          'Set-Cookie': 'SESSION=unit-session-cookie; Path=/smzy/; HttpOnly',
        },
      });
    }
    if (url.endsWith('/smzy/home')) return new Response('ok', { status: 200 });
    if (url.endsWith('/smzy/onething-born-sh/middle/v1/born/apply/data')) {
      return json({
        code: '200',
        data: {
          applyNo: 'L000111260004T0',
          main: { applyNo: 'L000111260004T0', babyName: '小宝' },
          items: [{ itemCode: '3120W4175000', baseInfo: { subApplyNo: 'SUB001' } }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + url);
  }) as Fetcher;

  const service = createService('live', undefined, fetcher);
  const res = await service.birthCompareCase({ applyNo: 'L000111260004T0', userId: 'uid-mother', env: 'test' });
  assert.equal(res.applyNo, 'L000111260004T0');
  assert.equal((res.caseData.main as { babyName: string }).babyName, '小宝');
  const dataCall = seen.find(item => item.url.endsWith('/born/apply/data'))!;
  assert.equal(dataCall.url, 'https://zwdtyjschange.sh.gov.cn/smzy/onething-born-sh/middle/v1/born/apply/data');
  assert.equal(dataCall.cookie, 'SESSION=unit-session-cookie');
  assert.deepEqual(JSON.parse(dataCall.body!), { applyNo: 'L000111260004T0' });
});


test('birthMockComplete always targets test origin and generates valid ResultCertNo for 0105105000-01-99', async () => {
  const seenUrls: string[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    assert.equal(init.method, 'GET');
    seenUrls.push(url);
    return json({ code: 0, message: 'ok' });
  }) as Fetcher;

  const service = createService('live', undefined, fetcher);

  const r1 = await service.birthMockComplete({
    itemCode: '3120W4175000',
    itemName: '出生医学证明签发',
    subApplyNo: 'SUB-001',
    status: '办结',
  });
  const u1 = new URL(seenUrls[0]);
  assert.equal(u1.origin, 'https://zwdtyjschange.sh.gov.cn');
  assert.equal(u1.pathname, '/smzy/shspacelife/villageYbsl/changestatus');
  assert.equal(u1.searchParams.get('applyNo'), 'SUB-001');
  assert.equal(u1.searchParams.get('status'), '办结');
  assert.equal(u1.searchParams.get('itemCode'), '3120W4175000');
  assert.equal(u1.searchParams.get('ResultCertNo'), null);
  assert.equal(r1.resultCertNo, undefined);

  const r2 = await service.birthMockComplete({
    itemCode: '0105105000-01-99',
    itemName: '申报出生登记',
    subApplyNo: 'SUB-002',
    status: '办结',
  });
  const u2 = new URL(seenUrls[1]);
  const certNo = u2.searchParams.get('ResultCertNo') || '';
  assert.match(certNo, /^3101132026\d{7}[\dX]$/);
  assert.equal(r2.resultCertNo, certNo);
});


test('birth case cache stores up to 20 latest entries isolated by env, applyNo, and userId', () => {
  const store = createStore(':memory:');
  try {
    for (let i = 1; i <= 25; i++) {
      store.saveBirthCaseCache({
        env: 'test',
        targetOrigin: 'https://zwdtyjschange.sh.gov.cn',
        applyNo: `CASE-${String(i).padStart(2, '0')}`,
        userId: 'uid-1',
        caseData: { main: { babyName: `宝宝${i}` }, items: [] },
      });
    }
    // Latest 20 kept; oldest 5 evicted
    assert.equal(store.getBirthCaseCache('test', 'CASE-01', 'uid-1'), null);
    assert.equal(store.getBirthCaseCache('test', 'CASE-05', 'uid-1'), null);
    const hit = store.getBirthCaseCache('test', 'CASE-25', 'uid-1');
    assert(hit);
    assert.equal(hit.fromCache, true);
    assert.equal((hit.caseData.main as { babyName: string }).babyName, '宝宝25');
    // Different env or userId does not hit
    assert.equal(store.getBirthCaseCache('production', 'CASE-25', 'uid-1'), null);
    assert.equal(store.getBirthCaseCache('test', 'CASE-25', 'uid-2'), null);
  } finally {
    store.close();
  }
});

test('birthMaterialDownload logs in via userId SSO cookie jar and streams binary material', async () => {
  const calls: Array<{ url: string; method: string; cookie: string | null }> = [];
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%demo-material\n');
  const service = createService('live', undefined, async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method || 'GET', cookie: headers.get('cookie') });
    if (url.includes('/uc/oauth2.0/authorize.do')) {
      return new Response('tok_mat_123', { status: 200 });
    }
    if (url.includes('/smzy/shspace/loginsso/in')) {
      return new Response(null, {
        status: 302,
        headers: {
          'set-cookie': 'SESSION=sess-mat-xyz; Path=/smzy/; HttpOnly',
          location: 'https://zwdtyjschange.sh.gov.cn/smzy/home',
        },
      });
    }
    if (url.includes('/smzy/home')) {
      return new Response('ok', { status: 200 });
    }
    if (url.includes('/smzy/onething-born-sh/api/v1/born/common/materials/download')) {
      return new Response(pdfBytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }
    return new Response('not found', { status: 404 });
  });

  const file = await service.birthMaterialDownload({
    env: 'test',
    userId: 'uid-mat-1',
    fileId: 'FILE_12345',
    fileName: '登记表.pdf',
    preview: true,
  });
  assert.equal(file.type, 'application/pdf');
  assert.deepEqual(Array.from(file.data), Array.from(pdfBytes));
  const dlCall = calls.find(c => c.url.includes('/api/v1/born/common/materials/download'));
  assert(dlCall);
  assert.equal(dlCall.method, 'GET');
  assert.match(dlCall.url, /fileId=FILE_12345/);
  assert.match(dlCall.url, /fileName=%E7%99%BB%E8%AE%B0%E8%A1%A8\.pdf/);
  assert.equal(dlCall.cookie, 'SESSION=sess-mat-xyz');
});

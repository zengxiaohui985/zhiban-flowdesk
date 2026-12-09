import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectionStore, systemPaths } from '../src/connections.ts';
import { createService, computeGatewaySignature, sha1Hex, sha256Hex, sm4EncryptBase64 } from '../src/service.ts';
import { post } from '../src/transport.ts';
import type { ConnectionInput, ConnectionSystem } from '@zhiban/contracts';
import type { Fetcher } from '../src/transport.ts';
import type { AppError } from '../src/errors.ts';

const json = (data: unknown) => new Response(JSON.stringify(data));
const profile = (name: string, system: ConnectionSystem = 'cases'): ConnectionInput => ({
  name,
  system,
  environment: 'test',
  enabled: true,
  baseUrl: `https://${name}.invalid`,
  credentials: system === 'cases' ? { clientId: name, clientSecret: ' unit secret ' } : { account: name, password: ' unit password ' },
  headers: {},
  purpose: {},
  personalHolderType: '居民身份证',
  enterpriseHolderType: '',
  allCategories: null,
});

function temporary() {
  const dir = mkdtempSync(join(tmpdir(), 'zhiban-connections-'));
  return { dir, file: join(dir, 'settings.json'), legacy: join(dir, 'legacy.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('legacy sample definitions are disabled, secrets not activated, baseUrl extracted safely', () => {
  const t = temporary();
  try {
    const cases = Object.fromEntries(
      ['token', 'base', 'materials', 'list', 'download'].map(key => [
        key,
        { url: `http://unit.invalid:8000//${key}`, headers: { Cookie: 'unit-sensitive-cookie', Accept: '*/*' }, body: { clientId: 'unit-example-id', clientSecret: 'unit-example-secret' } },
      ]),
    );
    writeFileSync(t.legacy, JSON.stringify({ cases }));
    const store = createConnectionStore(t.file, t.legacy), summary = store.summary();
    assert.equal(summary.profiles.length, 1);
    assert.equal(summary.profiles[0].enabled, false);
    assert.equal(summary.profiles[0].importedExample, true);
    assert(!summary.profiles[0].credentials.clientId);
    assert(!readFileSync(t.file, 'utf8').includes('unit-example-secret'));
    assert(!readFileSync(t.file, 'utf8').includes('unit-sensitive-cookie'));
    assert.equal(summary.profiles[0].baseUrl, 'http://unit.invalid:8000');
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    assert(readFileSync(t.legacy, 'utf8').includes('unit-example-secret'), 'source file is preserved');
  } finally {
    t.cleanup();
  }
});

test('credentials persist privately without echo, preserve exact secret bytes, and update without restart', () => {
  const t = temporary();
  try {
    const store = createConnectionStore(t.file, t.legacy);
    const input = profile('unit-a');
    input.headers = { Cookie: 'unit-private-cookie' };
    const summary = store.save(input);
    const id = summary.profiles[0].id;
    assert(summary.profiles[0].credentials.clientSecret);
    assert(!JSON.stringify(summary).includes('unit secret'));
    assert(!JSON.stringify(summary).includes('unit-private-cookie'));
    assert.equal(summary.active.cases, id, 'first enabled profile auto-activates');
    assert.equal(store.resolve().cases.base.url, `https://unit-a.invalid${systemPaths.cases.base}`);
    assert.equal(store.resolve().cases.base.authBinding?.endpoint.body.clientSecret, ' unit secret ');

    store.save({ ...input, name: 'updated', credentials: {}, headers: {} }, id);
    assert.equal(store.resolve().cases.base.environmentName, 'updated');
    assert.equal(store.resolve().cases.base.authBinding?.endpoint.headers.Cookie, 'unit-private-cookie');

    store.save({ ...input, name: 'cleared', credentials: {}, headers: { Cookie: '' } }, id);
    assert.equal(store.resolve().cases.base.authBinding?.endpoint.headers.Cookie, undefined);

    const reopened = createConnectionStore(t.file, t.legacy);
    assert.equal(reopened.summary().active.cases, id);
    assert.throws(() => store.remove(id), (error: AppError) => error.code === 'CONNECTION_IN_USE');
    store.setActive('cases', '');
    store.remove(id);
    assert.equal(store.summary().profiles.length, 0);
  } finally {
    t.cleanup();
  }
});

test('case system uses fixed endpoint paths and switches environment cleanly', async () => {
  const t = temporary();
  try {
    const store = createConnectionStore(t.file, t.legacy);
    store.save(profile('case-a'));
    const summary = store.save(profile('case-b'));
    const b = summary.profiles.find(row => row.name === 'case-b')!.id;
    store.setActive('cases', b);
    const seen: { host: string; pathname: string; body: Record<string, unknown> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      const isToken = u.pathname === systemPaths.cases.token;
      const body = isToken ? Object.fromEntries(new URLSearchParams(String(init.body))) : JSON.parse(String(init.body));
      seen.push({ host: u.hostname, pathname: u.pathname, body });
      if (isToken) return json({ access_token: u.hostname + '-token' });
      return json({ isSuccess: true, code: '200', data: u.pathname === systemPaths.cases.base ? [{ applyNo: 'unit-case', itemName: 'unit-item' }] : [] });
    }) as Fetcher;
    const result = await createService('live', () => store.resolve(), fetcher).caseQuery('unit-case');
    assert.equal(result.records.status, 'ready');
    assert.equal(result.materials.status, 'ready');
    assert.equal(seen.filter(row => row.pathname === systemPaths.cases.token).length, 1);
    for (const row of seen) assert.equal(row.host, 'case-b.invalid');
    for (const row of seen.filter(row => row.pathname !== systemPaths.cases.token)) {
      assert.equal(row.body.accessToken, 'case-b.invalid-token');
    }
  } finally {
    t.cleanup();
  }
});

test('certificate system retains configuration snapshot for query even after environment switches', async () => {
  const t = temporary();
  try {
    const store = createConnectionStore(t.file, t.legacy);
    const first = store.save(profile('cert-a', 'certificates'));
    const a = first.profiles[0].id;
    const second = store.save(profile('cert-b', 'certificates'));
    const b = second.profiles.find(row => row.name === 'cert-b')!.id;
    assert.equal(second.active.certificates, a);

    const seen: { host: string; pathname: string; body: Record<string, unknown> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      const body = JSON.parse(String(init.body));
      seen.push({ host: u.hostname, pathname: u.pathname, body });
      if (u.pathname === systemPaths.certificates.login) return json({ sessionId: u.hostname + '-session' });
      if (u.pathname === systemPaths.certificates.query) return json([{ certUuid: 'unit-cert', catMainCode: 'unit-type', certCode: 'unit-code' }]);
      if (u.pathname === systemPaths.certificates.original) return json({ HOLDERNAME: 'unit-person' });
      return new Response('%PDF-1.4 unit-file');
    }) as Fetcher;

    const service = createService('live', () => store.resolve(), fetcher);
    const result = await service.certificates({ holderCode: 'unit-holder', holderKind: 'person', catMainCode: 'unit-type' });
    store.setActive('certificates', b);
    await service.original(result.queryId, 'unit-cert');
    await service.thumbnail(result.queryId, 'unit-cert');
    assert.equal(seen.filter(row => row.pathname === systemPaths.certificates.login).length, 1);
    assert(seen.every(row => row.host === 'cert-a.invalid'));
  } finally {
    t.cleanup();
  }
});

test('HTTP error identifies interface, selected environment, and status without echoing upstream response', async () => {
  const fetcher = (async () => new Response('unit-private-upstream-data', { status: 404 })) as Fetcher;
  await assert.rejects(
    () => post({ url: 'https://unit.invalid/token', headers: {}, fixedBody: {}, interfaceName: '获取办件 Token', environmentName: '测试' }, {}, undefined, fetcher),
    (error: AppError) => error.message.includes('获取办件 Token（测试）') && error.message.includes('HTTP 404') && !error.message.includes('unit-private-upstream-data'),
  );
});

test('hukou verify combines shared Wanda Gateway URL with feature test/prod 3-elements and extra params', async () => {
  const t = temporary();
  try {
    const store = createConnectionStore(t.file, t.legacy);
    store.saveGateway({
      test: { baseUrl: 'https://gw-test.invalid', headers: { Cookie: 'unit-test-cookie' }, signTime: '1627535689' },
      production: { baseUrl: 'https://gw-prod.invalid', headers: { Cookie: 'unit-prod-cookie' }, signTime: '1627535689' },
    });
    store.saveGatewayFeature('hukou', {
      envs: {
        test: {
          credentials: { appid: 'test-appid', apiid: 'test-apiid', gatewayKey: '0123456789abcdef0123456789abcdef' },
          extraParams: [
            { location: 'form', key: 'appkey', value: 'unit-test-appkey' },
            { location: 'query', key: 'region', value: 'sh' },
            { location: 'header', key: 'X-Custom-Tag', value: 'unit-tag' },
          ],
        },
        production: {
          credentials: { appid: 'prod-appid', apiid: 'prod-apiid', gatewayKey: 'fedcba9876543210fedcba9876543210' },
          extraParams: [{ location: 'form', key: 'serviceCode', value: 'prod-service' }],
        },
      },
    });
    assert.equal(store.summary().gatewayFeatures.hukou.activeEnv, 'test');

    const responses = [
      { code: '0', message: 'success', data: [{ xm: '张三', zjhm: '310101199001010011', hh: '1001', sfsh: '是', sfbzyssl: '是', sfsq: '否', sfdw: '否', sfxs: '否' }] },
      { code: '0', message: 'success', data: [{ xm: '李四', zjhm: '310101199001010022', hh: '1002', sfsh: '是', sfbzyssl: '否', sfsq: '否', sfdw: '否', sfxs: '否' }] },
      { code: '0', message: 'success', data: [] },
    ];
    let index = 0;
    const seen: { url: string; headers: Headers; form: Record<string, string> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const form: Record<string, string> = {};
      assert(init.body instanceof FormData, 'hukou body must be multipart FormData');
      for (const [k, v] of init.body.entries()) form[k] = String(v);
      seen.push({ url, headers, form });
      return json(responses[index++]);
    }) as Fetcher;

    const service = createService('live', () => store.resolve(), fetcher);
    const family = await service.hukouVerify({ xm: '张三', zjhm: '310101199001010011' });
    assert.equal(family.category, 'shanghai_family');
    assert.equal(family.label, '上海家庭户');
    assert.equal(seen[0].url, 'https://gw-test.invalid/clientgateway/?region=sh');
    assert.equal(seen[0].headers.get('appid'), 'test-appid');
    assert.equal(seen[0].headers.get('apiname'), 'test-apiid');
    assert.equal(seen[0].headers.get('signature'), computeGatewaySignature('test-appid', 'test-apiid', '0123456789abcdef0123456789abcdef', '1627535689'));
    assert.equal(seen[0].headers.get('cookie'), 'unit-test-cookie');
    assert.equal(seen[0].headers.get('x-custom-tag'), 'unit-tag');
    assert.equal(seen[0].form.appkey, 'unit-test-appkey');
    assert.equal(seen[0].form.xm, '张三');

    // Switch to production env and verify it uses prod gateway URL + prod 3-elements
    store.setGatewayFeatureEnv('hukou', 'production');
    const collective = await service.hukouVerify({ xm: '李四', zjhm: '310101199001010022' });
    assert.equal(collective.category, 'shanghai_collective');
    assert.equal(collective.label, '上海集体户');
    assert.equal(seen[1].url, 'https://gw-prod.invalid/clientgateway/');
    assert.equal(seen[1].headers.get('appid'), 'prod-appid');
    assert.equal(seen[1].headers.get('apiname'), 'prod-apiid');
    assert.equal(seen[1].headers.get('signature'), computeGatewaySignature('prod-appid', 'prod-apiid', 'fedcba9876543210fedcba9876543210', '1627535689'));
    assert.equal(seen[1].headers.get('cookie'), 'unit-prod-cookie');
    assert.equal(seen[1].form.serviceCode, 'prod-service');

    const nonShanghai = await service.hukouVerify({ xm: '王五', zjhm: '320323199301010033' });
    assert.equal(nonShanghai.category, 'non_shanghai');
    assert.equal(nonShanghai.label, '非上海户籍');
    assert.equal(nonShanghai.items.length, 0);
  } finally {
    t.cleanup();
  }
});

test('person, marriage (SM4 + SHA1), and delivery (SHA256 signVerify) follow Wanda Gateway third-party protocols', async () => {
  const t = temporary();
  try {
    const store = createConnectionStore(t.file, t.legacy);
    store.saveGateway({
      test: { baseUrl: 'https://gw-test.invalid', headers: {}, signTime: '1627535689' },
      production: { baseUrl: 'https://gw-prod.invalid', headers: {}, signTime: '' },
    });
    store.saveGatewayFeature('person', {
      envs: {
        test: { credentials: { appid: 'p-app', apiid: 'p-api', gatewayKey: '0123456789abcdef0123456789abcdef' }, extraParams: [] },
        production: { credentials: {}, extraParams: [] },
      },
    });
    store.saveGatewayFeature('marriage', {
      envs: {
        test: {
          credentials: {
            appid: 'm-app',
            apiid: 'm-api',
            gatewayKey: '0123456789abcdef0123456789abcdef',
            appkey: 'wed-appkey',
            serviceCode: 'wed-svc',
            appSecret: 'wed-secret',
            encSecret: '1qaz2wsx3edc4rfv',
          },
          extraParams: [],
        },
        production: { credentials: {}, extraParams: [] },
      },
    });
    store.saveGatewayFeature('delivery', {
      envs: {
        test: {
          credentials: {
            appid: 'd-app',
            apiid: 'd-api',
            gatewayKey: '0123456789abcdef0123456789abcdef',
            cxjg: 'ORG01',
            cxgh: 'OP01',
            sk: 'delivery-secret',
          },
          extraParams: [],
        },
        production: { credentials: {}, extraParams: [] },
      },
    });

    const seen: { headers: Headers; body: unknown }[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      seen.push({ headers, body: init.body });
      const apiname = headers.get('apiname');
      if (apiname === 'p-api') return json({ data: { gender: '女', birth: '1995-08-11', location: '上海市', allAddress: '上海市示例路1号' } });
      if (apiname === 'm-api') return json({ code: '0', data: { hyzkhdjgbm: '11', hyzkbgsj: '2022-05-20 10:00:00' } });
      if (apiname === 'd-api') {
        return json({
          zt: '0',
          jbxxObj: [
            {
              id: 'case-1',
              xm: '张女士',
              fenmianXX: { fmrq: '2026-11-01 08:30:00', jgname: '示例医院' },
              weichanXXs: [
                { birthorder: '1', xb: '1', zk: '1' },
                { birthorder: '2', xb: '2', zk: '1' },
              ],
            },
          ],
        });
      }
      throw new Error('Unexpected apiname: ' + apiname);
    }) as Fetcher;

    const service = createService('live', () => store.resolve(), fetcher);

    // 1. Person basic
    const person = await service.personBasic({ name: '张女士', idCard: '310101199508110022' });
    assert.equal(person.found, true);
    assert.equal(person.data?.location, '上海市');
    assert.deepEqual(JSON.parse(String(seen[0].body)), { idCard: '310101199508110022', name: '张女士' });

    // 2. Marriage verify (SM4 + SHA1)
    const marriage = await service.marriageVerify({
      manName: '男方',
      manCardId: '362330199508113495',
      womanName: '女方',
      womanCardId: '310101199508110022',
    });
    assert.equal(marriage.matched, true);
    assert.equal(marriage.marriageDate, '2022-05-20 00:00:00');
    const marriageForm: Record<string, string> = {};
    for (const [k, v] of (seen[1].body as FormData).entries()) marriageForm[k] = String(v);
    assert.equal(marriageForm.NFZJHM, sm4EncryptBase64('362330199508113495', '1qaz2wsx3edc4rfv'));
    assert.equal(marriageForm.NFZJHM, 'zX6xXfL3CFhTRVFTSdxK7Red/PH82mvKmICAbqSxVWQ=');
    assert.equal(marriageForm.NFZJLX, '10');
    assert.equal(marriageForm.NVZJLX, '10');
    assert.equal(marriageForm.HYZKLX, '20');
    assert.equal(marriageForm.signature, sha1Hex('wed-appkey' + 'wed-secret' + marriageForm.timestamp));

    // 3. Delivery query (JSON + SHA256 signVerify)
    const delivery = await service.deliveryQuery({ zjhm: '310101199508110022' });
    assert.equal(delivery.records.length, 1);
    assert.equal((delivery.records[0].weichanXXs as unknown[]).length, 2);
    const rawDeliveryBody = String(seen[2].body);
    assert.deepEqual(JSON.parse(rawDeliveryBody), { cxjg: 'ORG01', cxgh: 'OP01', zjlx: '01', zjhm: '310101199508110022', sk: 'delivery-secret' });
    const ts = seen[2].headers.get('timestamp') || '';
    assert.equal(seen[2].headers.get('signverify'), sha256Hex(`body=${rawDeliveryBody}&sk=delivery-secret&timeStamp=${ts}`));
  } finally {
    t.cleanup();
  }
});

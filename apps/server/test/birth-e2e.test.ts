import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.ts';
import { createService } from '../src/service.ts';
import { createApp } from '../src/app.ts';
import { buildSaveBornPayload } from '../src/birth-e2e.ts';
import { buildHandwritingStrokes } from '../src/birth-e2e/index.ts';
import type { BirthE2ePair } from '@zhiban/contracts';

describe('birth-e2e', () => {
  const stores: Array<ReturnType<typeof createStore>> = [];
  afterEach(() => {
    while (stores.length) stores.pop()?.close();
  });

  function setup() {
    const store = createStore(':memory:');
    stores.push(store);
    const service = createService('sample');
    const app = createApp({ mode: 'sample', store, service, birthE2eStepDelayMs: 0 });
    return { store, app };
  }

  async function req(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
    return app.request(`http://127.0.0.1:4175${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
  }

  it('persists pairs and config and supports CRUD', async () => {
    const { app } = setup();
    const createRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: '浦东测试账号对',
        regionTag: '浦东新区',
        motherName: '张敏',
        motherUserId: 'uid-mother-01',
        motherIdCard: '310115199501011234',
        motherPhone: '13800138000',
        fatherName: '李强',
        fatherUserId: 'uid-father-01',
        fatherIdCard: '310115199402021234',
        fatherPhone: '13900139000',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { ok: true; data: BirthE2ePair };
    assert.equal(created.data.name, '浦东测试账号对');

    const cfgRes = await req(app, '/api/birth-e2e/config', {
      method: 'POST',
      body: JSON.stringify({
        engineDir: '/tmp/sh_bron',
        recordingName: 'mother_apply_v1',
        headed: true,
        pauseOnFail: false,
        sendMail: false,
        autoResetInTest: true,
        allowProdSubmit: false,
        templatePath: '',
        templateJson: '',
        overrides: { babyName: '李小宝', syfs: '顺产' },
      }),
    });
    assert.equal(cfgRes.status, 200);
    const bootRes = await req(app, '/api/birth-e2e/bootstrap');
    const boot = (await bootRes.json()) as { ok: true; data: { pairs: BirthE2ePair[]; config: { headed: boolean; overrides: { babyName: string } } } };
    assert.equal(boot.data.pairs.length, 1);
    assert.equal(boot.data.config.headed, true);
    assert.equal(boot.data.config.overrides.babyName, '李小宝');
  });

  it('blocks deleteBron in production environment and allows test environment', async () => {
    const { app } = setup();
    const prodRes = await req(app, '/api/birth-e2e/reset', {
      method: 'POST',
      body: JSON.stringify({ env: 'production', userId: 'uid-mother-01' }),
    });
    assert.equal(prodRes.status, 403);
    const prodJson = (await prodRes.json()) as { ok: false; error: { code: string } };
    assert.equal(prodJson.error.code, 'PROD_RESET_BLOCKED');

    const testRes = await req(app, '/api/birth-e2e/reset', {
      method: 'POST',
      body: JSON.stringify({ env: 'test', userId: 'uid-mother-01' }),
    });
    assert.equal(testRes.status, 200);
    const testJson = (await testRes.json()) as { ok: true; data: { ok: boolean } };
    assert.equal(testJson.data.ok, true);
  });

  it('runs a full sample fast-mode workflow and persists result', async () => {
    const { app } = setup();
    const pairRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: '默认测试对',
        motherName: '王芳',
        motherUserId: 'uid-m-2',
        fatherName: '赵伟',
        fatherIdCard: '310101199001011234',
        fatherPhone: '13811112222',
      }),
    });
    const pair = ((await pairRes.json()) as { ok: true; data: BirthE2ePair }).data;

    const startRes = await req(app, '/api/birth-e2e/start', {
      method: 'POST',
      body: JSON.stringify({ env: 'test', mode: 'fast', pairId: pair.id }),
    });
    assert.equal(startRes.status, 201);
    const started = ((await startRes.json()) as { ok: true; data: { id: string } }).data;

    // Wait briefly for instant async sample flow to finish
    let finalRun: { status: string; applyNo: string; stages: Array<{ status: string }> } | null = null;
    for (let i = 0; i < 20; i++) {
      const r = await req(app, `/api/birth-e2e/runs/${started.id}`);
      const json = (await r.json()) as { ok: true; data: { status: string; applyNo: string; stages: Array<{ status: string }> } };
      finalRun = json.data;
      if (finalRun.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.ok(finalRun);
    assert.equal(finalRun.status, 'pass');
    assert.match(finalRun.applyNo, /^L310115/);
    assert.equal(finalRun.stages.length, 4);

    const delRes = await req(app, `/api/birth-e2e/runs/${started.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('substitutes parent identity, overrides, and unique gjbm in buildSaveBornPayload', () => {
    const tpl = {
      paramsJson: {
        gjbm: 'OLDGJBM_100',
        fieldList: [
          { id: 'csyxzm^MQXM', value: '旧母亲' },
          { id: 'csyxzm^FQXM', value: '旧父亲' },
          { id: 'csyxzm^XSEXM', value: '旧宝宝' },
          { id: 'csyxzm^gjbm', value: 'OLDGJBM_100' },
          { id: 'syyxzm^gjbm', value: '' },
        ],
        commonField: [{ id: 'MQSFZH', value: '000' }],
      },
    };
    const pair: BirthE2ePair = {
      id: 'p1',
      name: '测试对',
      regionTag: '浦东',
      motherName: '林晓',
      motherUserId: 'u1',
      motherIdCard: '310115199601019999',
      motherPhone: '13800001111',
      fatherName: '陈明',
      fatherUserId: 'u2',
      fatherIdCard: '310115199501018888',
      fatherPhone: '13900002222',
      updatedAt: Date.now(),
    };
    const { body, gjbm, replacedCount } = buildSaveBornPayload(tpl, pair, {
      babyName: '陈新宝',
      syfs: '',
      bankName: '',
      bankCardNo: '',
      receiverName: '',
      receiverPhone: '',
      receiverAddress: '',
      gjbmPrefix: 'ZHIBAN',
    });
    const pj = body.paramsJson as { gjbm: string; fieldList: Array<{ id: string; value: string }>; commonField: Array<{ id: string; value: string }> };
    assert.ok(gjbm.startsWith('ZHIBAN_'));
    assert.equal(pj.gjbm, gjbm);
    assert.equal(pj.fieldList.find(f => f.id === 'csyxzm^MQXM')?.value, '林晓');
    assert.equal(pj.fieldList.find(f => f.id === 'csyxzm^FQXM')?.value, '陈明');
    assert.equal(pj.fieldList.find(f => f.id === 'csyxzm^XSEXM')?.value, '陈新宝');
    assert.equal(pj.fieldList.find(f => f.id === 'csyxzm^gjbm')?.value, gjbm);
    assert.equal(pj.fieldList.find(f => f.id === 'syyxzm^gjbm')?.value, '');
    assert.equal(pj.commonField[0].value, '310115199601019999');
    assert.ok(replacedCount >= 4);
  });

  it('generates multi-stroke rotated & horizontal handwriting trajectories with fallback', () => {
    const portraitPad = { x: 40, y: 120, w: 300, h: 560 };
    const zhumin = buildHandwritingStrokes('朱敏（个人）', portraitPad);
    // 朱(6) + 敏(11) = 17 strokes
    assert.ok(zhumin.length >= 15, `expected >= 15 strokes for 朱敏, got ${zhumin.length}`);
    for (const stroke of zhumin) {
      assert.ok(stroke.length >= 2);
      for (const pt of stroke) {
        assert.ok(pt.x >= 2 && pt.x <= 400);
        assert.ok(pt.y >= 2 && pt.y <= 842);
      }
    }

    const landscapePad = { x: 20, y: 200, w: 360, h: 200 };
    const yuhao = buildHandwritingStrokes('余昊', landscapePad);
    assert.ok(yuhao.length >= 12, `expected >= 12 strokes for 余昊, got ${yuhao.length}`);

    const fallback = buildHandwritingStrokes('', portraitPad);
    assert.equal(fallback.length, 1);
    assert.ok(fallback[0].length >= 4);
  });

  it('streams run progress over SSE and closes cleanly when finished', async () => {
    const store = createStore(':memory:');
    stores.push(store);
    const service = createService('sample');
    const app = createApp({ mode: 'sample', store, service, birthE2eStepDelayMs: 5 });

    const pairRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'SSE测试对',
        motherName: '朱敏',
        motherUserId: 'uid-m-sse',
        fatherName: '余昊',
        fatherIdCard: '310101199001011234',
        fatherPhone: '13811112222',
      }),
    });
    const pair = ((await pairRes.json()) as { ok: true; data: BirthE2ePair }).data;

    const startRes = await req(app, '/api/birth-e2e/start', {
      method: 'POST',
      body: JSON.stringify({ env: 'test', mode: 'fast', pairId: pair.id }),
    });
    const started = ((await startRes.json()) as { ok: true; data: { id: string } }).data;

    const sseRes = await req(app, `/api/birth-e2e/runs/${started.id}/events`);
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const bodyText = await sseRes.text();
    assert.ok(bodyText.includes('event: run'));
    assert.ok(bodyText.includes('"status":"pass"'));
  });
});

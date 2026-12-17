import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.ts';
import { createService } from '../src/service.ts';
import { createApp } from '../src/app.ts';
import { makeInitialStages } from '../src/birth-e2e.ts';
import { buildHandwritingStrokes, isTraceableBusinessApiUrl, resolveGuideAnswer } from '../src/birth-e2e/index.ts';
import {
  DEFAULT_BIRTH_E2E_FILL_DATA,
  getMissingBirthE2eFillFields,
  getMissingBirthE2eRequirements,
  inferMotherHukou,
  isBirthE2eMatterLocked,
  normalizeBirthE2eEnabledStages,
  normalizeBirthE2eSelectedMatters,
  toggleBirthE2eMatter,
  type BirthE2eApiTrace,
  type BirthE2eConfig,
  type BirthE2ePair,
  type BirthE2eRun,
} from '@zhiban/contracts';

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

  it('persists pairs with fillData and slimmed config and supports CRUD', async () => {
    const { app } = setup();
    const createRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: '浦东测试账号',
        regionTag: '浦东新区',
        motherName: '张敏',
        motherUserId: 'uid-mother-01',
        motherIdCard: '310115199501011234',
        motherPhone: '13800138000',
        fatherName: '李强',
        fatherUserId: 'uid-father-01',
        fatherIdCard: '310115199402021234',
        fatherPhone: '13900139000',
        fillData: {
          ...DEFAULT_BIRTH_E2E_FILL_DATA,
          motherOccupation: '产品经理',
          bankName: '招商银行',
          customFields: [{ label: '补充备注', value: '双上海测试' }],
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { ok: true; data: BirthE2ePair };
    assert.equal(created.data.name, '浦东测试账号');
    assert.equal(created.data.fillData.motherOccupation, '产品经理');
    assert.equal(created.data.fillData.bankName, '招商银行');
    assert.equal(created.data.fillData.customFields[0]?.label, '补充备注');

    const cfgRes = await req(app, '/api/birth-e2e/config', {
      method: 'POST',
      body: JSON.stringify({
        engineDir: '',
        headed: true,
        pauseOnFail: false,
        sendMail: false,
        autoResetInTest: true,
        allowProdSubmit: false,
      }),
    });
    assert.equal(cfgRes.status, 200);
    const bootRes = await req(app, '/api/birth-e2e/bootstrap');
    const boot = (await bootRes.json()) as { ok: true; data: { pairs: BirthE2ePair[]; config: BirthE2eConfig } };
    assert.equal(boot.data.pairs.length, 1);
    assert.equal(boot.data.config.headed, true);
    assert.equal(boot.data.pairs[0].fillData.motherOccupation, '产品经理');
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

  it('runs a 3-stage sample workflow with dynamic enabledStages and records raw traces', async () => {
    const { app } = setup();
    const pairRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: '默认测试账号',
        motherName: '王芳',
        motherUserId: 'uid-m-2',
        motherIdCard: '310101199201011234',
        fatherName: '赵伟',
        fatherUserId: 'uid-f-2',
        fatherIdCard: '310101199001011234',
        fatherPhone: '13811112222',
      }),
    });
    const pair = ((await pairRes.json()) as { ok: true; data: BirthE2ePair }).data;

    // 仅开启 01 父亲填报 + 02 母亲填报，不执行 03 父亲签章
    const startRes = await req(app, '/api/birth-e2e/start', {
      method: 'POST',
      body: JSON.stringify({
        env: 'test',
        pairId: pair.id,
        enabledStages: ['mother_submit', 'father_auth'],
      }),
    });
    assert.equal(startRes.status, 201);
    const started = ((await startRes.json()) as { ok: true; data: BirthE2eRun }).data;
    assert.deepEqual(started.enabledStages, ['father_auth', 'mother_submit']);

    let finalRun: BirthE2eRun | null = null;
    for (let i = 0; i < 20; i++) {
      const r = await req(app, `/api/birth-e2e/runs/${started.id}`);
      const json = (await r.json()) as { ok: true; data: BirthE2eRun };
      finalRun = json.data;
      if (finalRun.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.ok(finalRun);
    assert.equal(finalRun.status, 'pass');
    assert.match(finalRun.applyNo, /^L310115/);
    assert.equal(finalRun.stages.length, 3);
    assert.deepEqual(
      finalRun.stages.map(s => [s.key, s.title, s.status]),
      [
        ['father_auth', '父亲填报', 'pass'],
        ['mother_submit', '母亲填报', 'pass'],
        ['father_sign', '父亲签章', 'skip'],
      ],
    );
    assert.deepEqual(
      finalRun.stages[0].steps.map(s => s.title),
      ['登录', '填写母亲信息', '撤销授权', '材料上传', '信息填报'],
    );
    assert.ok((finalRun.traceCount ?? 0) >= 2);

    const tracesRes = await req(app, `/api/birth-e2e/runs/${started.id}/traces`);
    assert.equal(tracesRes.status, 200);
    const traces = ((await tracesRes.json()) as { ok: true; data: BirthE2eApiTrace[] }).data;
    assert.ok(traces.length >= 2);
    assert.ok(traces.every(t => isTraceableBusinessApiUrl(t.url)));
    assert.ok(traces.some(t => t.path.includes('saveBornData')));

    const delRes = await req(app, `/api/birth-e2e/runs/${started.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const afterDelTraces = ((await (await req(app, `/api/birth-e2e/runs/${started.id}/traces`)).json()) as {
      ok: true;
      data: BirthE2eApiTrace[];
    }).data;
    assert.equal(afterDelTraces.length, 0);
  });

  it('retains only recent 20 runs and cascades deletion to api traces', () => {
    const { store } = setup();
    const baseTime = Date.now() - 100_000;
    for (let i = 1; i <= 25; i++) {
      const runId = `run-${String(i).padStart(2, '0')}`;
      store.saveBirthE2eRun({
        id: runId,
        env: 'test',
        mode: 'ui',
        pairId: 'p1',
        pairName: '测试账号',
        motherName: '张敏',
        motherUserId: 'u1',
        fatherName: '李强',
        gjbm: `TEST_${i}`,
        status: 'pass',
        startedAt: baseTime + i * 1000,
        finishedAt: baseTime + i * 1000 + 500,
        durationMs: 500,
        applyNo: `L31011500${i}`,
        failSummary: '',
        stages: [],
        logs: [],
      });
      store.addBirthE2eTrace({
        id: `trace-${i}`,
        runId,
        seq: 1,
        ts: baseTime + i * 1000,
        stage: 'mother_submit',
        method: 'POST',
        url: 'https://example.test/api/saveBornData',
        path: '/api/saveBornData',
        status: 200,
        ok: true,
        durationMs: 42,
        reqHeaders: { 'Content-Type': 'application/json', Authorization: 'Bearer raw-unmasked-token' },
        reqBody: JSON.stringify({ hugePayload: 'x'.repeat(20_000), idCard: '310115199501011234' }),
        resHeaders: { 'content-type': 'application/json' },
        resBody: JSON.stringify({ code: '200', data: { applyNo: `L31011500${i}` } }),
        isSaveBornData: true,
      });
    }

    const runs = store.listBirthE2eRuns(50);
    assert.equal(runs.length, 20);
    assert.equal(store.getBirthE2eRun('run-01'), null);
    assert.equal(store.listBirthE2eTraces('run-01').length, 0);
    const latestTraces = store.listBirthE2eTraces('run-25');
    assert.equal(latestTraces.length, 1);
    assert.ok(latestTraces[0].reqBody.length > 20_000, 'reqBody must not be truncated');
    assert.ok(latestTraces[0].reqBody.includes('310115199501011234'), 'reqBody must not be masked');
    assert.equal(latestTraces[0].reqHeaders.Authorization, 'Bearer raw-unmasked-token');
  });

  it('generates multi-stroke rotated & horizontal handwriting trajectories with fallback', () => {
    const portraitPad = { x: 40, y: 120, w: 300, h: 560 };
    const zhumin = buildHandwritingStrokes('朱敏（个人）', portraitPad);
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
        name: 'SSE测试账号',
        motherName: '朱敏',
        motherUserId: 'uid-m-sse',
        fatherName: '余昊',
        fatherUserId: 'uid-f-sse',
        fatherIdCard: '310101199001011234',
        fatherPhone: '13811112222',
      }),
    });
    const pair = ((await pairRes.json()) as { ok: true; data: BirthE2ePair }).data;

    const startRes = await req(app, '/api/birth-e2e/start', {
      method: 'POST',
      body: JSON.stringify({ env: 'test', pairId: pair.id, enabledStages: ['mother_submit'] }),
    });
    const started = ((await startRes.json()) as { ok: true; data: { id: string } }).data;

    const sseRes = await req(app, `/api/birth-e2e/runs/${started.id}/events`);
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const bodyText = await sseRes.text();
    assert.ok(bodyText.includes('event: run'));
    assert.ok(bodyText.includes('"status":"pass"'));
  });

  it('filters API traces strictly to /api/v1/born and /shspace/ybsl/', () => {
    assert.equal(isTraceableBusinessApiUrl('/smzy/onething-born-sh/api/v1/born/mother/saveBornData'), true);
    assert.equal(isTraceableBusinessApiUrl('/smzy/onething-born-sh/api/v1/born/common/household-type'), true);
    assert.equal(isTraceableBusinessApiUrl('/smzy/shspace/ybsl/jsLinkage'), true);
    assert.equal(isTraceableBusinessApiUrl('/smzy/api/sh/cspReport'), false);
    assert.equal(isTraceableBusinessApiUrl('/smzy/onething-born-sh/api/getYcfInfo'), false);
    assert.equal(isTraceableBusinessApiUrl('/static/app.js'), false);
  });

  it('enforces motherHukou matter locks and non-Shanghai cascade rules', () => {
    assert.equal(inferMotherHukou('浦东新区'), 'shanghai');
    assert.equal(inferMotherHukou('外省市户籍'), 'non_shanghai');
    assert.equal(inferMotherHukou('浦东新区', 'non_shanghai'), 'non_shanghai');

    assert.equal(isBirthE2eMatterLocked('birth_cert', 'shanghai'), true);
    assert.equal(isBirthE2eMatterLocked('social_card', 'shanghai'), true);
    assert.equal(isBirthE2eMatterLocked('medical_insurance', 'shanghai'), true);
    assert.equal(isBirthE2eMatterLocked('medical_booklet', 'shanghai'), true);
    assert.equal(isBirthE2eMatterLocked('childcare_subsidy', 'shanghai'), false);
    assert.deepEqual(normalizeBirthE2eSelectedMatters('shanghai', []), ['social_card', 'medical_insurance', 'medical_booklet']);

    const lockedAttempt = toggleBirthE2eMatter('shanghai', ['social_card', 'medical_insurance', 'medical_booklet'], 'social_card');
    assert.equal(lockedAttempt.action, 'locked');

    assert.equal(isBirthE2eMatterLocked('social_card', 'non_shanghai'), false);
    assert.equal(isBirthE2eMatterLocked('birth_cert', 'non_shanghai'), true);

    const down = toggleBirthE2eMatter(
      'non_shanghai',
      ['social_card', 'medical_insurance', 'medical_booklet', 'childcare_subsidy', 'maternity_insurance'],
      'social_card',
    );
    assert.equal(down.action, 'unchecked');
    assert.deepEqual(down.next, ['maternity_insurance']);
    assert.deepEqual(down.cascaded.sort(), ['childcare_subsidy', 'medical_booklet', 'medical_insurance']);

    const up = toggleBirthE2eMatter('non_shanghai', [], 'medical_booklet');
    assert.equal(up.action, 'checked');
    assert.deepEqual(up.next, ['social_card', 'medical_insurance', 'medical_booklet']);
    assert.deepEqual(up.cascaded.sort(), ['medical_insurance', 'social_card']);

    const upSubsidy = toggleBirthE2eMatter('non_shanghai', [], 'childcare_subsidy');
    assert.equal(upSubsidy.action, 'checked');
    assert.deepEqual(upSubsidy.next, ['social_card', 'childcare_subsidy']);
    assert.deepEqual(upSubsidy.cascaded, ['social_card']);
    assert.deepEqual(normalizeBirthE2eSelectedMatters('non_shanghai', ['childcare_subsidy']), []);
  });

  it('resolves Q1-Q8 guide answers strictly from selectedMatters', () => {
    const selected = ['social_card', 'childcare_subsidy'] as const;
    assert.equal(resolveGuideAnswer('您是否需要办理新版社保卡？（单选）', selected)?.answer, '需要');
    assert.equal(resolveGuideAnswer('您是否需要办理城乡居保参保？（单选）', selected)?.answer, '不需要');
    assert.equal(resolveGuideAnswer('您是否需要办理就医记录册？（单选）', selected)?.answer, '不需要');
    assert.equal(resolveGuideAnswer('您是否需要办理“生育保险待遇申领”事项吗？', selected)?.answer, '不需要');
    assert.equal(resolveGuideAnswer('新生儿是否为父母共同生育的第一个子女，且父母双方均无收养行为？（单选）', selected)?.answer, '是');
    assert.equal(resolveGuideAnswer('是否需要办理育儿补贴申领？（单选）', selected)?.answer, '是');
    assert.equal(resolveGuideAnswer('您是否需要办理“少儿住院互助基金”事项？（单选）', selected)?.answer, '不需要');
    assert.equal(resolveGuideAnswer('小孩出生超过50天，线上办理可能不成功，是否还要继续办理？（单选）', selected)?.answer, '不需要');

    assert.equal(resolveGuideAnswer('新生儿是否为父母共同生育的第一个子女，且父母双方均无收养行为？', [])?.answer, '否');
    assert.equal(resolveGuideAnswer('是否需要办理育儿补贴申领？', [])?.answer, '否');
    assert.equal(resolveGuideAnswer('您是否需要办理“少儿住院互助基金”事项？', ['children_fund'])?.answer, '需要');
    assert.equal(resolveGuideAnswer('小孩出生超过50天，线上办理可能不成功，是否还要继续办理？', ['children_fund'])?.answer, '需要');
  });

  it('builds 3 stages with dynamic module toggles and scopes requirements by enabledStages', () => {
    const { store } = setup();
    assert.equal(store.getBirthE2eConfig().autoResetInTest, false);

    assert.deepEqual(normalizeBirthE2eEnabledStages(['father_sign', 'mother_submit']), ['mother_submit', 'father_sign']);

    const stages0203 = makeInitialStages('test', ['mother_submit', 'father_sign']);
    assert.deepEqual(
      stages0203.map(s => [s.key, s.status]),
      [
        ['father_auth', 'skip'],
        ['mother_submit', 'pending'],
        ['father_sign', 'pending'],
      ],
    );
    assert.deepEqual(
      stages0203[0].steps.map(s => s.title),
      ['登录', '填写母亲信息', '撤销授权', '材料上传', '信息填报'],
    );

    const fullSteps = makeInitialStages('test').find(s => s.key === 'mother_submit')!.steps;
    assert.ok(fullSteps.every(s => !/^Tab\s*\d+/i.test(s.title)));
    const fullIds = fullSteps.map(s => s.id);
    assert.ok(fullIds.includes('form_tab3'));
    assert.ok(fullIds.includes('form_tab4'));
    assert.ok(fullIds.includes('form_tab5'));
    assert.ok(fullIds.includes('form_tab6'));

    const minimalIds = makeInitialStages('test', ['mother_submit'], []).find(s => s.key === 'mother_submit')!.steps.map(s => s.id);
    assert.equal(minimalIds.includes('form_tab3'), false);
    assert.equal(minimalIds.includes('form_tab4'), false);
    assert.equal(minimalIds.includes('form_tab5'), false);
    assert.equal(minimalIds.includes('form_tab6'), false);
    assert.ok(minimalIds.includes('form_tab1') && minimalIds.includes('form_tab7') && minimalIds.includes('form_tab8'));

    const partialIds = makeInitialStages('test', ['mother_submit'], ['social_card', 'children_fund'])
      .find(s => s.key === 'mother_submit')!
      .steps.map(s => s.id);
    assert.equal(partialIds.includes('form_tab3'), true);
    assert.equal(partialIds.includes('form_tab4'), false);
    assert.equal(partialIds.includes('form_tab5'), false);
    assert.equal(partialIds.includes('form_tab6'), true);

    const missingNone = getMissingBirthE2eFillFields({}, []).map(f => f.key);
    assert.equal(missingNone.includes('socialSecurityBank'), false);
    assert.equal(missingNone.includes('bankName'), false);
    assert.equal(missingNone.includes('bankCardNo'), false);

    // 仅开启父亲签章：只要求 fatherUserId
    assert.deepEqual(
      getMissingBirthE2eRequirements({ fatherUserId: '', motherIdCard: '', fillData: DEFAULT_BIRTH_E2E_FILL_DATA }, ['father_sign']),
      ['父亲 userId'],
    );
    assert.deepEqual(
      getMissingBirthE2eRequirements({ fatherUserId: 'f1', motherIdCard: '', fillData: DEFAULT_BIRTH_E2E_FILL_DATA }, ['father_sign']),
      [],
    );

    // 仅开启父亲填报：只要求 fatherUserId + motherIdCard + 可用地址，不要求银行卡
    assert.deepEqual(
      getMissingBirthE2eRequirements(
        {
          fatherUserId: 'f1',
          motherIdCard: '310115199501011234',
          fillData: { ...DEFAULT_BIRTH_E2E_FILL_DATA, receiverAddress: '上海市浦东新区测试路1号' },
        },
        ['father_auth'],
      ),
      [],
    );
  });

  it('persists motherHukou on pairs and normalizes selectedMatters on start', async () => {
    const { app } = setup();
    const pairRes = await req(app, '/api/birth-e2e/pairs', {
      method: 'POST',
      body: JSON.stringify({
        name: '非上海测试账号',
        motherHukou: 'non_shanghai',
        motherName: '刘芳',
        motherUserId: 'uid-m-ext',
        fatherName: '周明',
        fatherUserId: 'uid-f-ext',
        fatherIdCard: '310101199001011234',
        fatherPhone: '13811112222',
      }),
    });
    assert.equal(pairRes.status, 201);
    const pair = ((await pairRes.json()) as { ok: true; data: BirthE2ePair }).data;
    assert.equal(pair.motherHukou, 'non_shanghai');

    const startRes = await req(app, '/api/birth-e2e/start', {
      method: 'POST',
      body: JSON.stringify({
        env: 'test',
        pairId: pair.id,
        enabledStages: ['mother_submit'],
        selectedMatters: ['medical_booklet', 'children_fund'],
      }),
    });
    assert.equal(startRes.status, 201);
    const run = ((await startRes.json()) as { ok: true; data: BirthE2eRun }).data;
    assert.equal(run.motherHukou, 'non_shanghai');
    assert.deepEqual(run.enabledStages, ['mother_submit']);
    assert.deepEqual(run.selectedMatters, ['children_fund']);
    const motherSteps = run.stages.find(s => s.key === 'mother_submit')!.steps.map(s => s.id);
    assert.equal(motherSteps.includes('form_tab3'), false);
    assert.equal(motherSteps.includes('form_tab5'), false);
    assert.equal(motherSteps.includes('form_tab6'), true);
  });

  it('uploads, serves, and clears configurable material image without requiring gjbmPrefix', async () => {
    const { app } = setup();
    const requiredKeys = getMissingBirthE2eFillFields({}).map(f => f.key);
    assert.equal(requiredKeys.includes('gjbmPrefix'), false);

    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadRes = await req(app, '/api/birth-e2e/material-image', {
      method: 'POST',
      body: JSON.stringify({ filename: 'test.png', dataUrl: tinyPng }),
    });
    assert.equal(uploadRes.status, 200);
    const uploadedCfg = ((await uploadRes.json()) as { ok: true; data: BirthE2eConfig }).data;
    assert.ok(uploadedCfg.materialImagePath.endsWith('birth-e2e-material.png'));

    const previewRes = await req(app, '/api/birth-e2e/material-image');
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get('content-type'), 'image/png');

    const delRes = await req(app, '/api/birth-e2e/material-image', { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const clearedCfg = ((await delRes.json()) as { ok: true; data: BirthE2eConfig }).data;
    assert.equal(clearedCfg.materialImagePath, '');

    const missingRes = await req(app, '/api/birth-e2e/material-image');
    assert.equal(missingRes.status, 404);
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectionStore } from '../src/connections.ts';
import {
  listSkills,
  resolveSceneSkills,
  readSkill,
  createSkill,
  saveSkill,
  removeSkill,
  testAiModel,
  prefilterDiffField,
  analyzeFullCaseDiff,
} from '../src/ai.ts';
import type { Fetcher } from '../src/transport.ts';
import type { AppError } from '../src/errors.ts';

test('AI model config persists API key privately without echo and supports default switching', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiban-ai-model-'));
  try {
    const store = createConnectionStore(join(dir, 'env.json'), join(dir, 'legacy.json'));
    const s1 = store.saveAiModel({
      name: 'DeepSeek',
      baseUrl: 'https://api.example.invalid/v1/',
      model: 'deepseek-chat',
      apiKey: 'sk-unit-secret',
      temperature: 0.1,
    });
    assert.equal(s1.models.length, 1);
    assert.equal(s1.models[0].baseUrl, 'https://api.example.invalid/v1');
    assert.equal(s1.models[0].hasApiKey, true);
    assert(!JSON.stringify(s1).includes('sk-unit-secret'));
    assert.equal(s1.activeModelId, s1.models[0].id);

    const id = s1.models[0].id;
    store.saveAiModel(
      { name: 'DeepSeek-Updated', baseUrl: 'https://api.example.invalid/v1', model: 'deepseek-chat', apiKey: '', temperature: 0.2 },
      id,
    );
    assert.equal(store.resolveAiModel().apiKey, 'sk-unit-secret');
    assert.equal(store.resolveAiModel().name, 'DeepSeek-Updated');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('multi-skill manager supports scene binding, enabled toggle, CRUD and blocks path traversal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiban-skills-'));
  try {
    const s1 = createSkill(
      { id: 'birth-base', scene: 'birth-case-compare', enabled: true, content: '# 基础比对规则\n检查核心差异' },
      dir,
    );
    const s2 = createSkill(
      { id: 'birth-yibao', scene: 'birth-case-compare', enabled: false, content: '# 医保补充规则\n检查医保差异' },
      dir,
    );
    createSkill({ id: 'sql-review', scene: 'general', enabled: true, content: '# SQL 审查规则\n- 禁止全表更新' }, dir);

    assert.equal(s1.scene, 'birth-case-compare');
    assert.equal(s1.enabled, true);
    assert.equal(s2.enabled, false);
    assert.equal(listSkills(dir).length, 3);
    assert.deepEqual(
      resolveSceneSkills('birth-case-compare', dir).map(s => s.id),
      ['birth-base'],
    );

    // Enable second birth skill via partial update
    const toggled = saveSkill('birth-yibao', { enabled: true }, dir);
    assert.equal(toggled.enabled, true);
    assert.equal(toggled.name, '医保补充规则');
    assert.deepEqual(
      resolveSceneSkills('birth-case-compare', dir).map(s => s.id),
      ['birth-base', 'birth-yibao'],
    );

    // Duplicate & path traversal rejected
    assert.throws(
      () => createSkill({ id: 'sql-review', scene: 'general', enabled: true, content: '# dup' }, dir),
      (err: AppError) => err.code === 'DUPLICATE_SKILL',
    );
    assert.throws(() => readSkill('../etc', dir), (err: AppError) => err.code === 'INVALID_INPUT');

    removeSkill('sql-review', dir);
    assert.equal(listSkills(dir).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prefilterDiffField classifies deterministic diffs by value shape and leaves semantic diffs for LLM', () => {
  const idNormal = prefilterDiffField({
    scopeKey: 'main',
    key: 'motherCardNo',
    label: '母亲身份证号',
    left: '310101199001010022',
    right: '310101199102020044',
  });
  assert.equal(idNormal?.level, 'normal');

  const emptyDiff = prefilterDiffField({
    scopeKey: 'main',
    key: 'motherCardNo',
    label: '母亲身份证号',
    left: '310101199001010022',
    right: '—',
  });
  assert.equal(emptyDiff?.level, 'abnormal');

  const codeVsCn = prefilterDiffField({
    scopeKey: 'sub:01',
    key: 'itemFormJson.nation',
    label: '民族',
    left: '01',
    right: '汉族',
  });
  assert.equal(codeVsCn?.level, 'abnormal');

  const divNormal = prefilterDiffField({
    scopeKey: 'sub:01',
    key: 'itemFormJson.areaCode',
    label: '区划编码',
    left: '310104',
    right: '310115',
  });
  assert.equal(divNormal?.level, 'normal');

  // 户籍区与居住区 12 位 vs 6 位统一由程序判为不一致
  const hjqMismatch = prefilterDiffField({
    scopeKey: 'sub:yibao',
    key: 'fieldData.hjq',
    label: '户籍区',
    left: '310113000000',
    right: '652801',
  });
  const jzqMismatch = prefilterDiffField({
    scopeKey: 'sub:yibao',
    key: 'fieldData.jzq',
    label: '居住区',
    left: '310113000000',
    right: '652801',
  });
  assert.equal(hjqMismatch?.level, 'abnormal');
  assert.equal(jzqMismatch?.level, 'abnormal');

  // 仅省市区 vs 门牌详址直接判不一致；医院名不误判
  const addrMismatch = prefilterDiffField({
    scopeKey: 'sub:yibao',
    key: 'fieldData.hjdz',
    label: '户籍地地址',
    left: '上海市宝山区',
    right: '新疆维吾尔自治区南京路102栋12单元602室',
  });
  assert.equal(addrMismatch?.level, 'abnormal');

  const cnNormal = prefilterDiffField({
    scopeKey: 'sub:01',
    key: 'itemFormJson.hospital',
    label: '分娩医院',
    left: '上海市第一妇婴保健院',
    right: '上海市宝山区妇幼保健所',
  });
  assert.equal(cnNormal?.level, 'normal');

  // 单字姓名疑似截断，交由 AI 复核
  const semantic = prefilterDiffField({
    scopeKey: 'sub:01',
    key: 'fieldData.xm',
    label: '新生儿姓名',
    left: '余禹泽',
    right: '余',
  });
  assert.equal(semantic, null);

  // 套打 JSON 忽略 sdate / ssigndata / syear / smonth
  const formPrintIgnored = prefilterDiffField({
    scopeKey: 'sub:01',
    key: 'baseInfo.formPrint',
    label: '基本信息·套打JSON',
    left: JSON.stringify({ sdate: '10', ssigndata: '2026-12-10', syear: '2026', smonth: '12', xm: '余禹泽' }),
    right: JSON.stringify({ sdate: '9', ssigndata: '', syear: '2025', smonth: '11', xm: '小乙' }),
  });
  assert.equal(formPrintIgnored?.level, 'normal');
});

test('analyzeFullCaseDiff merges enabled scene skills and skips LLM when no model or no enabled skills', async () => {
  const model = {
    id: 'm1',
    name: 'UnitModel',
    baseUrl: 'https://api.example.invalid/v1',
    model: 'unit-llm',
    apiKey: 'sk-test',
    temperature: 0.1,
  };
  const skills = [
    {
      id: 'birth-case-compare',
      name: '基础规则',
      scene: 'birth-case-compare' as const,
      enabled: true,
      summary: '基础规则',
      path: 'skills/birth-case-compare/SKILL.md',
      content: '# 基础规则',
    },
    {
      id: 'birth-yibao',
      name: '医保规则',
      scene: 'birth-case-compare' as const,
      enabled: true,
      summary: '医保规则',
      path: 'skills/birth-yibao/SKILL.md',
      content: '# 医保规则',
    },
  ];

  let sentSystemPrompt = '';
  let sentBatch: unknown[] = [];
  let calls = 0;
  const fetcher = (async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, 'https://api.example.invalid/v1/chat/completions');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer sk-test');
    const body = JSON.parse(String(init.body));
    if (body.messages[0].content === '请只回复 OK') {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    }
    sentSystemPrompt = body.messages[0].content;
    sentBatch = JSON.parse(body.messages[1].content);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: '待定字段中未发现异常',
                items: [
                  {
                    cid: 'sub:01::fieldData.xm',
                    level: 'abnormal',
                    reason: '右办件新生儿姓名仅一字，疑似截断',
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
  }) as Fetcher;

  const ping = await testAiModel(model, undefined, fetcher);
  assert.equal(ping.reply, 'OK');

  const input = {
    scene: 'birth-case-compare' as const,
    fields: [
      { scopeKey: 'main', scopeLabel: '主表信息', key: 'motherCardNo', label: '母亲身份证号', left: '310101199001010022', right: '—' },
      { scopeKey: 'main', scopeLabel: '主表信息', key: 'babyName', label: '婴儿姓名', left: '小甲', right: '小乙' },
      { scopeKey: 'sub:01', scopeLabel: '出生医学证明', key: 'fieldData.xm', label: '新生儿姓名', left: '余禹泽', right: '余' },
    ],
  };

  const res = await analyzeFullCaseDiff(model, skills, input, undefined, fetcher);
  assert.equal(calls, 2);
  assert.equal(sentBatch.length, 1);
  assert(sentSystemPrompt.includes('基础规则') && sentSystemPrompt.includes('医保规则'));
  assert.deepEqual(res.skillIds, ['birth-case-compare', 'birth-yibao']);
  assert.equal(res.stats.totalDiffs, 3);
  assert.equal(res.stats.ruleDecided, 2);
  assert.equal(res.stats.aiDecided, 1);

  // No enabled skills -> skip LLM cleanly
  const noSkills = await analyzeFullCaseDiff(model, [], input, undefined, fetcher);
  assert.equal(calls, 2);
  assert.equal(noSkills.stats.ruleDecided, 2);
  assert.equal(noSkills.stats.aiDecided, 0);
  assert.equal(noSkills.stats.warning, 0);
  assert.equal(noSkills.stats.abnormal, 2);

  // No model configured -> skip LLM cleanly
  const noModel = await analyzeFullCaseDiff(null, skills, input, undefined, fetcher);
  assert.equal(calls, 2);
  assert.equal(noModel.stats.ruleDecided, 2);
  assert.equal(noModel.stats.warning, 0);
  assert.equal(noModel.stats.abnormal, 2);
});

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  prefilterDiffField,
  type AiCompareFullInput,
  type AiCompareFullResult,
  type AiCompareItemResult,
  type AiCompareLevel,
  type AiSkillInfo,
  type AiSkillScene,
} from '@zhiban/contracts';
export { prefilterDiffField };
import type { AiModelProfile } from './connections.ts';
import type { Fetcher } from './transport.ts';
import { bytes } from './transport.ts';
import { root } from './config.ts';
import { AppError } from './errors.ts';

const defaultSkillsDir = resolve(root, 'skills');
const validSkillId = /^[a-z0-9-]+$/;
const validScenes = new Set<AiSkillScene>(['birth-case-compare', 'general']);

function parseSkillFile(id: string, raw: string): { scene: AiSkillScene; enabled: boolean; body: string } {
  const defaultScene: AiSkillScene = id === 'birth-case-compare' ? 'birth-case-compare' : 'general';
  let scene: AiSkillScene = defaultScene;
  let enabled = true;
  let body = raw;
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n*/);
  if (match) {
    body = raw.slice(match[0].length);
    for (const line of match[1].split(/\r?\n/)) {
      const sep = line.indexOf(':');
      if (sep < 0) continue;
      const k = line.slice(0, sep).trim();
      const v = line.slice(sep + 1).trim();
      if (k === 'scene' && validScenes.has(v as AiSkillScene)) scene = v as AiSkillScene;
      if (k === 'enabled') enabled = v !== 'false';
    }
  }
  return { scene, enabled, body };
}

function serializeSkillFile(scene: AiSkillScene, enabled: boolean, body: string): string {
  const cleanBody = body.trim();
  return `---\nscene: ${scene}\nenabled: ${enabled}\n---\n\n${cleanBody}\n`;
}

function extractSkillTitle(body: string, fallback: string): string {
  const line = body.split(/\r?\n/).find(l => l.trim().startsWith('#'));
  return line ? line.replace(/^#+\s*/, '').trim() || fallback : fallback;
}

function extractSkillSummary(body: string): string {
  const lines = body.split(/\r?\n/);
  for (const raw of lines) {
    const t = raw.trim();
    if (!t || t.startsWith('#') || t === '---') continue;
    const cleaned = t.replace(/^[-*>\d.]+\s*/, '').replace(/[`*_]/g, '').trim();
    if (cleaned) return cleaned.length > 90 ? `${cleaned.slice(0, 90)}…` : cleaned;
  }
  return '暂无规则说明';
}

function toSkillInfo(id: string, raw: string): AiSkillInfo {
  const { scene, enabled, body } = parseSkillFile(id, raw);
  return {
    id,
    name: extractSkillTitle(body, id),
    scene,
    enabled,
    summary: extractSkillSummary(body),
    path: `skills/${id}/SKILL.md`,
    content: body,
  };
}

export function listSkills(dir = defaultSkillsDir): AiSkillInfo[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const list: AiSkillInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !validSkillId.test(entry.name)) continue;
    const file = join(dir, entry.name, 'SKILL.md');
    if (!existsSync(file)) continue;
    list.push(toSkillInfo(entry.name, readFileSync(file, 'utf8')));
  }
  return list.sort((a, b) => a.id.localeCompare(b.id));
}

export function resolveSceneSkills(scene: AiSkillScene, dir = defaultSkillsDir): AiSkillInfo[] {
  return listSkills(dir).filter(s => s.scene === scene && s.enabled);
}

export function readSkill(id: string, dir = defaultSkillsDir): AiSkillInfo {
  if (!validSkillId.test(id)) throw new AppError('INVALID_INPUT', '无效的规则标识');
  const file = join(dir, id, 'SKILL.md');
  if (!existsSync(file)) throw new AppError('NOT_FOUND', `未找到规则：${id}`, 404);
  return toSkillInfo(id, readFileSync(file, 'utf8'));
}

export function createSkill(
  input: { id: string; scene?: AiSkillScene; enabled?: boolean; content: string },
  dir = defaultSkillsDir,
): AiSkillInfo {
  if (!validSkillId.test(input.id)) throw new AppError('INVALID_INPUT', '规则标识仅支持小写字母、数字和连字符');
  const folder = join(dir, input.id);
  const file = join(folder, 'SKILL.md');
  if (existsSync(file)) throw new AppError('DUPLICATE_SKILL', `规则「${input.id}」已存在`, 409);
  mkdirSync(folder, { recursive: true });
  const scene: AiSkillScene = input.scene ?? 'general';
  const enabled = input.enabled ?? true;
  writeFileSync(file, serializeSkillFile(scene, enabled, input.content), 'utf8');
  return readSkill(input.id, dir);
}

export function saveSkill(
  id: string,
  patch: { scene?: AiSkillScene; enabled?: boolean; content?: string },
  dir = defaultSkillsDir,
): AiSkillInfo {
  const existing = readSkill(id, dir);
  const nextScene = patch.scene ?? existing.scene;
  const nextEnabled = patch.enabled ?? existing.enabled;
  const nextBody = patch.content !== undefined ? patch.content : existing.content;
  const file = join(dir, id, 'SKILL.md');
  writeFileSync(file, serializeSkillFile(nextScene, nextEnabled, nextBody), 'utf8');
  return readSkill(id, dir);
}

export function removeSkill(id: string, dir = defaultSkillsDir) {
  if (!validSkillId.test(id)) throw new AppError('INVALID_INPUT', '无效的规则标识');
  const folder = join(dir, id);
  if (!existsSync(folder)) throw new AppError('NOT_FOUND', `未找到规则：${id}`, 404);
  rmSync(folder, { recursive: true, force: true });
}

function buildCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

async function callOpenAiChat(
  model: AiModelProfile,
  messages: { role: 'system' | 'user'; content: string }[],
  options: { maxTokens?: number; signal?: AbortSignal } = {},
  fetcher: Fetcher = fetch,
): Promise<string> {
  const url = buildCompletionsUrl(model.baseUrl);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
  const body: Record<string, unknown> = {
    model: model.model,
    temperature: model.temperature,
    messages,
  };
  if (options.maxTokens) body.max_tokens = options.maxTokens;

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
      redirect: 'error',
    });
  } catch (error) {
    const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
    throw new AppError(
      'AI_NETWORK',
      options.signal?.aborted ? 'AI 分析已取消' : `模型「${model.name}」连接失败或超时${code ? `（${code}）` : ''}，请检查 Base URL 和网络`,
      502,
    );
  }
  if (!response.ok) {
    let detail = '';
    try {
      const errText = new TextDecoder().decode(await bytes(response, 8192));
      const errJson = JSON.parse(errText) as { error?: { message?: string }; base_resp?: { status_msg?: string }; message?: string };
      detail = String(errJson.error?.message || errJson.base_resp?.status_msg || errJson.message || '').trim().slice(0, 160);
    } catch {
      // ignore non-json error body
    }
    console.log(`[ai-http-error] model=${model.model} status=${response.status} detail=${detail || 'none'}`);
    const reason =
      response.status === 401 || response.status === 403
        ? 'API Key 无效或无权限'
        : response.status === 404
          ? '接口地址或 Model ID 不存在'
          : detail
            ? `HTTP ${response.status}（${detail}）`
            : `HTTP ${response.status}`;
    throw new AppError('AI_HTTP', `模型「${model.name}」调用失败：${reason}`, 502);
  }
  const raw = JSON.parse(new TextDecoder().decode(await bytes(response, 4 * 1024 * 1024))) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = raw.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new AppError('AI_RESPONSE', `模型「${model.name}」未返回有效内容`, 502);
  }
  return content.trim();
}

export async function testAiModel(model: AiModelProfile, signal?: AbortSignal, fetcher: Fetcher = fetch) {
  const reply = await callOpenAiChat(model, [{ role: 'user', content: '请只回复 OK' }], { maxTokens: 16, signal }, fetcher);
  return { ok: true, modelName: model.name, reply: reply.slice(0, 80) };
}

function stripJsonFence(text: string): string {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const match = withoutThink.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (match) return match[1].trim();
  const start = withoutThink.indexOf('{');
  const end = withoutThink.lastIndexOf('}');
  return start >= 0 && end > start ? withoutThink.slice(start, end + 1) : withoutThink;
}

// ---------- 第一阶段：程序确定性预筛规则（复用 @zhiban/contracts 的 prefilterDiffField） ----------

/**
 * 全事项两阶段比对：
 * 1) 程序先确定性预筛全部字面差异字段
 * 2) 仅将程序无法确定的字段打包交给大模型，并注入当前场景下全部已启用的 SKILL.md 规则
 */
export async function analyzeFullCaseDiff(
  model: AiModelProfile | null,
  skills: AiSkillInfo[],
  input: AiCompareFullInput,
  signal?: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<AiCompareFullResult> {
  const decided: AiCompareItemResult[] = [];
  const uncertain: (AiCompareFullInput['fields'][number] & { cid: string })[] = [];

  for (let i = 0; i < input.fields.length; i++) {
    const f = input.fields[i];
    const hit = prefilterDiffField(f);
    if (hit) {
      decided.push({ scopeKey: f.scopeKey, key: f.key, level: hit.level, reason: hit.reason, source: 'rule' });
    } else {
      uncertain.push({ ...f, cid: `${f.scopeKey}::${f.key}` });
    }
  }

  const ruleDecided = decided.length;
  let aiDecidedCount = 0;
  let aiSummary = '';

  if (uncertain.length > 0 && model && skills.length > 0) {
    const startedAt = Date.now();
    const capped = uncertain.slice(0, 250);
    // 15 条以内只发 1 次请求；超过 15 条按均分分片，避免出现 25+1 的多余尾片
    const chunkCount = capped.length <= 15 ? 1 : Math.ceil(capped.length / 12);
    const perChunk = Math.ceil(capped.length / chunkCount);
    const chunks: (typeof capped)[] = [];
    for (let i = 0; i < capped.length; i += perChunk) {
      chunks.push(capped.slice(i, i + perChunk));
    }

    console.log(
      `[ai-compare] start total=${input.fields.length} rule=${ruleDecided} uncertain=${capped.length} chunks=${chunks.length} model=${model.model} skills=[${skills.map(s => s.id).join(',')}] keys=[${capped.slice(0, 20).map(i => i.key).join(',')}]`,
    );

    const mergedRules =
      skills.length === 1
        ? skills[0].content
        : skills.map((s, idx) => `## 规则 ${idx + 1}：${s.name}（${s.id}）\n\n${s.content}`).join('\n\n---\n\n');
    const systemPrompt = `${mergedRules}

说明：以下字段已经过程序预筛，均为需结合业务语义判断的待定字段。请简洁快速判定，直接输出合法 JSON（不要输出多余解释）：
{"summary":"一句话结论","items":[{"cid":"原cid","level":"abnormal|warning|normal","reason":"15~30字中文理由"}]}`;

    const validLevels = new Set<AiCompareLevel>(['abnormal', 'warning', 'normal']);
    const aiByCid = new Map<string, { level: AiCompareLevel; reason: string }>();
    const summaries: string[] = [];

    const runChunk = async (chunk: typeof capped, idx: number) => {
      const t0 = Date.now();
      const userPrompt = JSON.stringify(
        chunk.map(item => ({
          cid: item.cid,
          scope: item.scopeLabel,
          label: item.label,
          left: item.left.slice(0, 120),
          right: item.right.slice(0, 120),
        })),
      );
      const rawText = await callOpenAiChat(
        model,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        { signal },
        fetcher,
      );
      let parsed: { summary?: unknown; items?: unknown };
      try {
        parsed = JSON.parse(stripJsonFence(rawText)) as { summary?: unknown; items?: unknown };
      } catch {
        throw new AppError('AI_PARSE', `模型「${model.name}」返回的内容不是合法 JSON，请重试或更换模型`, 502);
      }
      const rows = Array.isArray(parsed.items) ? parsed.items : [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const rec = row as Record<string, unknown>;
        const cid = typeof rec.cid === 'string' ? rec.cid : '';
        const level = validLevels.has(rec.level as AiCompareLevel) ? (rec.level as AiCompareLevel) : 'warning';
        const reason = typeof rec.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : 'AI 建议人工核对';
        if (cid) aiByCid.set(cid, { level, reason });
      }
      if (typeof parsed.summary === 'string' && parsed.summary.trim()) summaries.push(parsed.summary.trim());
      console.log(`[ai-compare] chunk ${idx + 1}/${chunks.length} done elapsed=${Date.now() - t0}ms items=${rows.length}`);
    };

    // 最多 3 路并发执行分片
    const CONCURRENCY = 3;
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, async () => {
      while (nextIdx < chunks.length) {
        const current = nextIdx++;
        await runChunk(chunks[current], current);
      }
    });
    await Promise.all(workers);

    for (const item of uncertain) {
      const judged = aiByCid.get(item.cid);
      if (judged) {
        decided.push({ scopeKey: item.scopeKey, key: item.key, level: judged.level, reason: judged.reason, source: 'ai' });
        aiDecidedCount++;
      } else {
        decided.push({ scopeKey: item.scopeKey, key: item.key, level: 'warning', reason: '待人工核对', source: 'rule' });
      }
    }
    if (summaries.length === 1) aiSummary = summaries[0];
    console.log(`[ai-compare] done elapsed=${Date.now() - startedAt}ms aiDecided=${aiDecidedCount}`);
  } else if (uncertain.length > 0 && (!model || skills.length === 0)) {
    const fallbackReason = !model ? '未配置 AI 模型，需人工核对' : '当前场景未启用 AI 规则，需人工核对';
    for (const item of uncertain) {
      decided.push({ scopeKey: item.scopeKey, key: item.key, level: 'warning', reason: fallbackReason, source: 'rule' });
    }
  }

  const abnormal = decided.filter(i => i.level === 'abnormal').length;
  const warning = decided.filter(i => i.level === 'warning').length;
  const normal = decided.filter(i => i.level === 'normal').length;

  const summary =
    aiSummary ||
    (input.fields.length === 0
      ? '两个办件全部字段完全一致，无任何差异。'
      : !model && uncertain.length > 0
        ? `程序已预筛 ${ruleDecided} 项；未配置默认 AI 模型，其余 ${uncertain.length} 项标记为待核对。`
        : skills.length === 0 && uncertain.length > 0
          ? `程序已预筛 ${ruleDecided} 项；当前场景未启用 AI 规则，其余 ${uncertain.length} 项标记为待核对。`
          : `全事项共比对 ${decided.length} 处字面差异，发现 ${abnormal} 处异常差异、${warning} 处需核对。`);

  return {
    modelName: model && skills.length > 0 ? model.name : null,
    scene: input.scene,
    skillIds: skills.map(s => s.id),
    summary,
    stats: { totalDiffs: decided.length, ruleDecided, aiDecided: aiDecidedCount, abnormal, warning, normal },
    items: decided,
  };
}

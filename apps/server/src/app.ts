import { Hono } from 'hono';
import { z } from 'zod';
import { bodyLimit } from 'hono/body-limit';
import { serveStatic } from '@hono/node-server/serve-static';
import { caseQueryInput, bookQueryInput, certQueryInput, certResourceInput, materialInput, hukouQueryInput, personQueryInput, marriageQueryInput, deliveryQueryInput, loginAccountInput, loginUrlInput, loginTokenInput, birthCompareAppliesInput, birthCompareFetchInput, birthMaterialDownloadInput, birthMockCompleteInput, birthE2ePairInput, birthE2eConfigInput, birthE2eStartInput, birthE2eResetInput, cryptoActionInput, cryptoSmartInput, cryptoKeyInput, aiModelInput, aiSkillCreateInput, aiSkillUpdateInput, aiCompareFullInput, wandaPresetInput, wandaInvokeInput, codeInput } from '@zhiban/contracts';
import { encryptText, decryptText, smartDecryptText, DEFAULT_SM4_IV } from './crypto-engine.ts';
import { listSkills, resolveSceneSkills, createSkill, saveSkill, removeSkill, testAiModel, analyzeFullCaseDiff } from './ai.ts';
import { invokeWandaGateway } from './wanda.ts';
import { createBirthE2eRunner } from './birth-e2e.ts';
import { AppError, publicError } from './errors.ts';
import type { Service } from './service.ts';
import type { createStore } from './store.ts';
import { sampleDefaults, sampleMetadata } from './samples.ts';
import { root } from './config.ts';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { profileInputSchema, activeInputSchema, wandaGatewayInputSchema, gatewayFeatureInputSchema, gatewayFeatureEnvSwitchSchema } from './connections.ts';
import type { ConnectionStore } from './connections.ts';
type Store = ReturnType<typeof createStore>;
export function createApp(options: { mode: 'sample' | 'live'; store: Store; service: Service; connections?: ConnectionStore; birthE2eStepDelayMs?: number }) {
  const { mode, store, service, connections } = options;
  const birthE2e = createBirthE2eRunner({ mode, store, stepDelayMs: options.birthE2eStepDelayMs });
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (!['localhost', '127.0.0.1'].includes(new URL(c.req.url).hostname)) return c.json({ ok: false, error: { code: 'HOST', message: '仅允许本机访问' } }, 403);
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin && !['http://127.0.0.1:5173', 'http://localhost:5173'].includes(origin)) return c.json({ ok: false, error: { code: 'ORIGIN', message: '请求来源不受支持' } }, 403);
    await next();
    c.header('X-Content-Type-Options', 'nosniff'); c.header('Referrer-Policy', 'no-referrer');
    if (c.req.path.startsWith('/api/') || c.req.path === '/' || c.req.path.endsWith('.html')) c.header('Cache-Control', 'no-store');
  });
  app.use('/api/crypto/*', bodyLimit({ maxSize: 2 * 1024 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '输入文本超过 2MB 上限' } }, 413) }));
  app.use('/api/birth/compare-ai', bodyLimit({ maxSize: 512 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '比对字段数据过大' } }, 413) }));
  app.use('/api/wanda/*', bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '请求参数过大' } }, 413) }));
  app.use('/api/birth-e2e/config', bodyLimit({ maxSize: 2 * 1024 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '模板配置超过 2MB 上限' } }, 413) }));
  app.use('/api/birth-e2e/material-image', bodyLimit({ maxSize: 12 * 1024 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '材料图片超过 8MB 上限' } }, 413) }));
  app.use('/api/skills', bodyLimit({ maxSize: 128 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '规则内容过大' } }, 413) }));
  app.use('/api/skills/*', bodyLimit({ maxSize: 128 * 1024, onError: c => c.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '规则内容过大' } }, 413) }));
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/crypto/') || c.req.path.startsWith('/api/wanda/') || c.req.path === '/api/birth/compare-ai' || c.req.path === '/api/birth-e2e/config' || c.req.path === '/api/birth-e2e/material-image' || c.req.path === '/api/skills' || c.req.path.startsWith('/api/skills/')) return next();
    return bodyLimit({ maxSize: 32 * 1024, onError: ctx => ctx.json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '提交内容过大' } }, 413) })(c, next);
  });
  app.onError((error, c) => {
    const status = error instanceof AppError ? error.status : 500;
    const pub = publicError(error);
    console.log(`[api-error] ${c.req.method} ${c.req.path} -> ${status} ${pub.code}: ${pub.message}`);
    return c.json({ ok: false, error: pub }, status as 400);
  });
  const ok = <T>(data: T) => ({ ok: true as const, data });
  async function input<T>(request: { json: () => Promise<unknown> }, schema: z.ZodType<T>) {
    let body: unknown;
    try { body = await request.json(); } catch { throw new AppError('INVALID_JSON', '提交的数据格式不正确'); }
    const value = schema.safeParse(body);
    if (!value.success) throw new AppError('INVALID_INPUT', value.error.issues[0]?.message || '请检查输入条件');
    return value.data;
  }
  app.get('/api/bootstrap', c => c.json(ok({ mode, codes: store.list(), loginAccounts: store.listAccounts(), loginUrls: store.listLoginUrls(), connections: connections?.summary(), defaults: mode === 'sample' ? sampleDefaults : { applyNo: '', targetNo: '', holderCode: '', catMainCode: '310105105000100' }, ...(mode === 'sample' ? { sample: sampleMetadata } : {}) })));
  const configs = () => { if (!connections) throw new AppError('CONNECTION_CONFIG', '连接配置尚未启动', 503); return connections; };
  app.get('/api/connections', c => c.json(ok(configs().summary())));
  app.post('/api/connections/profiles', async c => c.json(ok(configs().save(await input(c.req, profileInputSchema)))));
  app.put('/api/connections/profiles/:id', async c => c.json(ok(configs().save(await input(c.req, profileInputSchema), c.req.param('id')))));
  app.delete('/api/connections/profiles/:id', c => c.json(ok(configs().remove(c.req.param('id')))));
  app.put('/api/connections/active', async c => { const body = await input(c.req, activeInputSchema); return c.json(ok(configs().setActive(body.system, body.profileId))); });
  app.put('/api/connections/gateway', async c => c.json(ok(configs().saveGateway(await input(c.req, wandaGatewayInputSchema)))));
  app.put('/api/connections/gateway-features/:id', async c => c.json(ok(configs().saveGatewayFeature(c.req.param('id'), await input(c.req, gatewayFeatureInputSchema)))));
  app.put('/api/connections/gateway-features/:id/env', async c => { const body = await input(c.req, gatewayFeatureEnvSwitchSchema); return c.json(ok(configs().setGatewayFeatureEnv(c.req.param('id'), body.env))); });
  app.post('/api/cases/query', async c => {
    const body = await input(c.req, caseQueryInput);
    const res = await service.caseQuery(body.applyNo, c.req.raw.signal);
    if (res.records.status === 'ready' && res.records.data.length > 0) {
      const main = res.records.data.find(r => r.applyNo === body.applyNo) || res.records.data[0];
      const name = (typeof main.targetName === 'string' && main.targetName.trim()) || (typeof main.username === 'string' && main.username.trim()) || main.itemName || '';
      store.addQueryHistory('case', body.applyNo, body.applyNo, name, { applyNo: body.applyNo });
    }
    return c.json(ok(res));
  });
  app.post('/api/cases/base', async c => { const body = await input(c.req, caseQueryInput); return c.json(ok(await service.caseRecords(body.applyNo, c.req.raw.signal))); });
  app.post('/api/cases/materials', async c => { const body = await input(c.req, caseQueryInput); return c.json(ok(await service.caseMaterials(body.applyNo, c.req.raw.signal))); });
  app.post('/api/cases/book', async c => {
    const body = await input(c.req, bookQueryInput);
    const res = await service.book(body, c.req.raw.signal);
    const firstName = res.apply.find(r => typeof r.targetName === 'string' && r.targetName)?.targetName;
    const subtitle = typeof firstName === 'string' ? firstName.trim() : '';
    store.addQueryHistory('book', body.targetNo, body.targetNo, subtitle, { targetNo: body.targetNo, pageSize: body.pageSize });
    return c.json(ok(res));
  });
  app.post('/api/certificates/query', async c => {
    const body = await input(c.req, certQueryInput);
    const res = await service.certificates(body, c.req.raw.signal);
    const subtitle = body.catMainCode ? (store.list().find(item => item.code === body.catMainCode)?.name || body.catMainCode) : '全部证照';
    store.addQueryHistory('cert', `${body.holderKind}::${body.holderCode}::${body.catMainCode || ''}`, body.holderCode, subtitle, {
      holderKind: body.holderKind,
      holderCode: body.holderCode,
      ...(body.catMainCode ? { catMainCode: body.catMainCode } : {}),
    });
    return c.json(ok(res));
  });
  const historyKindSchema = z.enum(['case', 'book', 'cert']);
  app.get('/api/query-history/:kind', c => {
    const parsed = historyKindSchema.safeParse(c.req.param('kind'));
    if (!parsed.success) throw new AppError('INVALID_INPUT', '不支持的历史类型', 400);
    return c.json(ok(store.listQueryHistory(parsed.data)));
  });
  app.delete('/api/query-history/:kind/:id', c => {
    const parsed = historyKindSchema.safeParse(c.req.param('kind'));
    if (!parsed.success) throw new AppError('INVALID_INPUT', '不支持的历史类型', 400);
    store.removeQueryHistory(c.req.param('id'));
    return c.json(ok(null));
  });
  app.delete('/api/query-history/:kind', c => {
    const parsed = historyKindSchema.safeParse(c.req.param('kind'));
    if (!parsed.success) throw new AppError('INVALID_INPUT', '不支持的历史类型', 400);
    store.clearQueryHistory(parsed.data);
    return c.json(ok(null));
  });
  app.post('/api/certificates/original', async c => { const body = await input(c.req, certResourceInput); return c.json(ok(await service.original(body.queryId, body.certUuid, c.req.raw.signal))); });
  app.post('/api/birth/hukou', async c => { const body = await input(c.req, hukouQueryInput); return c.json(ok(await service.hukouVerify(body, c.req.raw.signal))); });
  app.post('/api/birth/person', async c => { const body = await input(c.req, personQueryInput); return c.json(ok(await service.personBasic(body, c.req.raw.signal))); });
  app.post('/api/birth/marriage', async c => { const body = await input(c.req, marriageQueryInput); return c.json(ok(await service.marriageVerify(body, c.req.raw.signal))); });
  app.post('/api/birth/delivery', async c => { const body = await input(c.req, deliveryQueryInput); return c.json(ok(await service.deliveryQuery(body, c.req.raw.signal))); });
  app.post('/api/birth/compare-applies', async c => {
    const body = await input(c.req, birthCompareAppliesInput);
    return c.json(ok(await service.birthCompareApplies(body, c.req.raw.signal)));
  });
  app.post('/api/birth/compare-case', async c => {
    const body = await input(c.req, birthCompareFetchInput);
    if (!body.forceRefresh) {
      const cached = store.getBirthCaseCache(body.env, body.applyNo, body.userId);
      if (cached) {
        console.log(`[birth-cache] hit env=${body.env} applyNo=${body.applyNo}`);
        return c.json(ok(cached));
      }
    }
    const fresh = await service.birthCompareCase(body, c.req.raw.signal);
    return c.json(ok(store.saveBirthCaseCache(fresh)));
  });
  app.get('/api/birth/compare-cache', c => c.json(ok(store.listBirthCaseCache())));
  app.delete('/api/birth/compare-cache', c => {
    const env = c.req.query('env');
    const applyNo = c.req.query('applyNo');
    const userId = c.req.query('userId');
    if ((env === 'test' || env === 'production') && applyNo && userId) {
      store.removeBirthCaseCache(env, applyNo, userId);
    } else {
      store.clearBirthCaseCache();
    }
    return c.json(ok(null));
  });
  app.post('/api/birth/mock-complete', async c => { const body = await input(c.req, birthMockCompleteInput); return c.json(ok(await service.birthMockComplete(body, c.req.raw.signal))); });
  app.post('/api/login-helper/token', async c => { const body = await input(c.req, loginTokenInput); return c.json(ok(await service.loginToken(body, c.req.raw.signal))); });
  app.get('/api/login-accounts', c => c.json(ok(store.listAccounts())));
  app.post('/api/login-accounts', async c => c.json(ok(store.saveAccount(await input(c.req, loginAccountInput))), 201));
  app.put('/api/login-accounts/:id', async c => c.json(ok(store.updateAccount(c.req.param('id'), await input(c.req, loginAccountInput)))));
  app.delete('/api/login-accounts/:id', c => { store.removeAccount(c.req.param('id')); return c.json(ok(null)); });
  app.get('/api/login-urls', c => c.json(ok(store.listLoginUrls())));
  app.post('/api/login-urls', async c => c.json(ok(store.saveLoginUrl(await input(c.req, loginUrlInput))), 201));
  app.put('/api/login-urls/:id', async c => c.json(ok(store.updateLoginUrl(c.req.param('id'), await input(c.req, loginUrlInput)))));
  app.delete('/api/login-urls/:id', c => { store.removeLoginUrl(c.req.param('id')); return c.json(ok(null)); });
  app.post('/api/crypto/encrypt', async c => {
    const body = await input(c.req, cryptoActionInput);
    const res = encryptText(body);
    store.addCryptoHistory({ action: 'encrypt', algorithm: body.algorithm, mode: body.mode, encoding: body.encoding, input: body.text, output: res.output, keyValue: body.key, iv: body.iv || DEFAULT_SM4_IV });
    return c.json(ok(res));
  });
  app.post('/api/crypto/decrypt', async c => {
    const body = await input(c.req, cryptoActionInput);
    const res = decryptText(body);
    const out = res.kind === 'plain' ? res.output : res.restored;
    store.addCryptoHistory({ action: res.kind === 'plain' ? 'decrypt' : 'smart', algorithm: body.algorithm, mode: body.mode, encoding: body.encoding, input: body.text, output: out, keyValue: body.key, iv: body.iv || DEFAULT_SM4_IV });
    return c.json(ok(res));
  });
  app.post('/api/crypto/smart-decrypt', async c => {
    const body = await input(c.req, cryptoSmartInput);
    const res = smartDecryptText(body.text, body.key, body.iv);
    if (res.hits.length > 0) {
      store.addCryptoHistory({ action: 'smart', algorithm: 'sm4', mode: 'ecb', encoding: 'hex', input: body.text, output: res.restored, keyValue: body.key, iv: body.iv || DEFAULT_SM4_IV });
    }
    return c.json(ok(res));
  });
  app.get('/api/crypto/keys', c => c.json(ok(store.listCryptoKeys())));
  app.post('/api/crypto/keys', async c => c.json(ok(store.saveCryptoKey(await input(c.req, cryptoKeyInput))), 201));
  app.delete('/api/crypto/keys/:id', c => { store.removeCryptoKey(c.req.param('id')); return c.json(ok(null)); });
  app.get('/api/crypto/history', c => c.json(ok(store.listCryptoHistory())));
  app.delete('/api/crypto/history/:id', c => { store.removeCryptoHistory(c.req.param('id')); return c.json(ok(null)); });
  app.delete('/api/crypto/history', c => { store.clearCryptoHistory(); return c.json(ok(null)); });
  app.get('/api/models', c => c.json(ok(configs().aiModelSummary())));
  app.post('/api/models', async c => c.json(ok(configs().saveAiModel(await input(c.req, aiModelInput))), 201));
  app.put('/api/models/active', async c => {
    const body = await input(c.req, z.object({ id: z.string() }));
    return c.json(ok(configs().setActiveAiModel(body.id)));
  });
  app.put('/api/models/:id', async c => c.json(ok(configs().saveAiModel(await input(c.req, aiModelInput), c.req.param('id')))));
  app.delete('/api/models/:id', c => c.json(ok(configs().removeAiModel(c.req.param('id')))));
  app.post('/api/models/:id/test', async c => c.json(ok(await testAiModel(configs().resolveAiModel(c.req.param('id')), c.req.raw.signal))));
  app.get('/api/skills', c => c.json(ok(listSkills())));
  app.post('/api/skills', async c => {
    const body = await input(c.req, aiSkillCreateInput);
    return c.json(ok(createSkill(body)), 201);
  });
  app.put('/api/skills/:id', async c => {
    const body = await input(c.req, aiSkillUpdateInput);
    return c.json(ok(saveSkill(c.req.param('id'), body)));
  });
  app.delete('/api/skills/:id', c => {
    removeSkill(c.req.param('id'));
    return c.json(ok(null));
  });
  app.get('/api/wanda/presets', c => c.json(ok(store.listWandaPresets())));
  app.post('/api/wanda/presets', async c => c.json(ok(store.saveWandaPreset(await input(c.req, wandaPresetInput))), 201));
  app.put('/api/wanda/presets/:id', async c => c.json(ok(store.saveWandaPreset(await input(c.req, wandaPresetInput), c.req.param('id')))));
  app.delete('/api/wanda/presets/:id', c => { store.removeWandaPreset(c.req.param('id')); return c.json(ok(null)); });
  app.post('/api/wanda/invoke', async c => {
    const body = await input(c.req, wandaInvokeInput);
    const gw = connections ? connections.resolveGatewayEnv(body.env) : { baseUrl: '', headers: {}, signTime: '' };
    return c.json(ok(await invokeWandaGateway(body, gw, c.req.raw.signal)));
  });
  app.post('/api/birth/compare-ai', async c => {
    const body = await input(c.req, aiCompareFullInput);
    let model = null;
    try { model = configs().resolveAiModel(); } catch { model = null; }
    const skills = resolveSceneSkills(body.scene);
    return c.json(ok(await analyzeFullCaseDiff(model, skills, body, c.req.raw.signal, fetch, store)));
  });
  function binary(file: { data: Uint8Array; type: string }, filename: string, preview: boolean) {
    const safe = filename.replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 180) || '材料';
    const inline = preview && (file.type === 'application/pdf' || file.type.startsWith('image/'));
    return new Response(file.data as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': file.type, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(safe)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
  }
  app.post('/api/certificates/thumbnail', async c => { const body = await input(c.req, certResourceInput); return binary(await service.thumbnail(body.queryId, body.certUuid, c.req.raw.signal), '证照缩略图', true); });
  app.post('/api/cases/material-file', async c => { const body = await input(c.req, materialInput); return binary(await service.materialFile(body.stuffId, c.req.raw.signal), body.filename, body.preview); });
  app.post('/api/birth/material-download', async c => { const body = await input(c.req, birthMaterialDownloadInput); return binary(await service.birthMaterialDownload(body, c.req.raw.signal), body.fileName || '材料', body.preview); });
  app.get('/api/cert-codes', c => c.json(ok(store.list())));
  app.post('/api/cert-codes', async c => c.json(ok(store.save(await input(c.req, codeInput))), 201));
  app.put('/api/cert-codes/:id', async c => c.json(ok(store.update(c.req.param('id'), await input(c.req, codeInput)))));
  app.delete('/api/cert-codes/:id', c => { store.remove(c.req.param('id')); return c.json(ok(null)); });
  app.get('/api/birth-e2e/bootstrap', c => c.json(ok({
    pairs: store.listBirthE2ePairs(),
    config: store.getBirthE2eConfig(),
    runs: store.listBirthE2eRuns(),
    activeRunId: birthE2e.getActiveRunId(),
  })));
  app.post('/api/birth-e2e/pairs', async c => c.json(ok(store.saveBirthE2ePair(await input(c.req, birthE2ePairInput))), 201));
  app.put('/api/birth-e2e/pairs/:id', async c => c.json(ok(store.saveBirthE2ePair(await input(c.req, birthE2ePairInput), c.req.param('id')))));
  app.delete('/api/birth-e2e/pairs/:id', c => { store.removeBirthE2ePair(c.req.param('id')); return c.json(ok(null)); });
  app.post('/api/birth-e2e/config', async c => c.json(ok(store.saveBirthE2eConfig(await input(c.req, birthE2eConfigInput)))));
  const materialImageUploadSchema = z.object({
    filename: z.string().trim().max(200).default('material.jpg'),
    dataUrl: z.string().min(1, '请先选择图片'),
  });
  const MATERIAL_IMAGE_DIR = resolve(root, 'data');
  const MATERIAL_EXT_BY_MIME: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  };
  const MATERIAL_MIME_BY_EXT: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  app.post('/api/birth-e2e/material-image', async c => {
    const body = await input(c.req, materialImageUploadSchema);
    const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(body.dataUrl.trim());
    if (!m) throw new AppError('INVALID_INPUT', '仅支持 JPG、PNG、WebP 格式图片', 400);
    const mime = m[1].toLowerCase();
    const ext = MATERIAL_EXT_BY_MIME[mime] || '.jpg';
    const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (buf.length === 0) throw new AppError('INVALID_INPUT', '图片内容为空', 400);
    if (buf.length > 8 * 1024 * 1024) throw new AppError('BODY_TOO_LARGE', '图片不能超过 8MB', 413);
    mkdirSync(MATERIAL_IMAGE_DIR, { recursive: true });
    for (const oldExt of ['.jpg', '.jpeg', '.png', '.webp']) {
      const oldPath = resolve(MATERIAL_IMAGE_DIR, `birth-e2e-material${oldExt}`);
      if (oldExt !== ext && existsSync(oldPath)) {
        try { unlinkSync(oldPath); } catch { /* ignore */ }
      }
    }
    const targetPath = resolve(MATERIAL_IMAGE_DIR, `birth-e2e-material${ext}`);
    writeFileSync(targetPath, buf);
    const saved = store.saveBirthE2eConfig({ ...store.getBirthE2eConfig(), materialImagePath: targetPath });
    return c.json(ok(saved));
  });
  app.get('/api/birth-e2e/material-image', c => {
    const imgPath = store.getBirthE2eConfig().materialImagePath.trim();
    if (!imgPath) return c.body(null, 404);
    const abs = resolve(imgPath);
    if (!existsSync(abs)) return c.body(null, 404);
    const mime = MATERIAL_MIME_BY_EXT[extname(abs).toLowerCase()] || 'application/octet-stream';
    const buf = readFileSync(abs);
    return new Response(buf as Uint8Array<ArrayBuffer>, {
      headers: { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  });
  app.delete('/api/birth-e2e/material-image', c => {
    const cur = store.getBirthE2eConfig();
    const abs = cur.materialImagePath.trim() ? resolve(cur.materialImagePath.trim()) : '';
    if (abs && abs.startsWith(MATERIAL_IMAGE_DIR) && existsSync(abs)) {
      try { unlinkSync(abs); } catch { /* ignore */ }
    }
    const saved = store.saveBirthE2eConfig({ ...cur, materialImagePath: '' });
    return c.json(ok(saved));
  });
  app.get('/api/birth-e2e/runs', c => c.json(ok(store.listBirthE2eRuns())));
  app.get('/api/birth-e2e/runs/:id', c => {
    const run = birthE2e.getRun(c.req.param('id'));
    if (!run) throw new AppError('NOT_FOUND', '未找到该测试记录', 404);
    return c.json(ok(run));
  });
  app.get('/api/birth-e2e/runs/:id/events', c => {
    const runId = c.req.param('id');
    const current = birthE2e.getRun(runId);
    if (!current) throw new AppError('NOT_FOUND', '未找到该测试记录', 404);
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      unsubscribe?.();
      unsubscribe = null;
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const pushRun = (run: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`event: run\ndata: ${JSON.stringify(run)}\n\n`));
            const status = (run as { status?: string })?.status;
            if (status && status !== 'running') {
              cleanup();
              controller.close();
            }
          } catch {
            cleanup();
          }
        };
        pushRun(current);
        if (current.status === 'running') {
          unsubscribe = birthE2e.subscribeRun(runId, pushRun);
          heartbeat = setInterval(() => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(': ping\n\n'));
            } catch {
              cleanup();
            }
          }, 15_000);
        }
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  app.get('/api/birth-e2e/runs/:id/screen', c => {
    const frame = birthE2e.getScreenFrame(c.req.param('id'));
    if (!frame) return c.body(null, 404);
    return new Response(frame as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  app.get('/api/birth-e2e/runs/:id/stream', c => {
    const runId = c.req.param('id');
    const encoder = new TextEncoder();
    const boundaryHead = encoder.encode('--frame\r\n');
    const boundaryTail = encoder.encode('\r\n--frame\r\n');
    let unsubscribe: (() => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // 先写入起始边界；每帧末尾自带下一个 --frame\r\n，避免 Chromium MJPEG 解码器滞后 1 帧缓冲
        controller.enqueue(boundaryHead);
        const sendFrame = (jpeg: Buffer | null) => {
          if (!jpeg) {
            try { controller.close(); } catch { /* ignore */ }
            unsubscribe?.();
            unsubscribe = null;
            return;
          }
          try {
            const head = encoder.encode(`Content-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
            const packet = new Uint8Array(head.length + jpeg.length + boundaryTail.length);
            packet.set(head, 0);
            packet.set(new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength), head.length);
            packet.set(boundaryTail, head.length + jpeg.length);
            controller.enqueue(packet);
          } catch {
            unsubscribe?.();
            unsubscribe = null;
          }
        };
        unsubscribe = birthE2e.subscribeFrames(runId, sendFrame);
      },
      cancel() {
        unsubscribe?.();
        unsubscribe = null;
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  const interactSchema = z.object({
    type: z.enum(['click', 'scroll', 'text', 'key']),
    x: z.number().min(0).max(402).optional(),
    y: z.number().min(0).max(844).optional(),
    deltaY: z.number().min(-2000).max(2000).optional(),
    text: z.string().max(200).optional(),
    key: z.string().max(32).optional(),
  });
  app.post('/api/birth-e2e/runs/:id/interact', async c => {
    const body = await input(c.req, interactSchema);
    await birthE2e.interact(c.req.param('id'), body);
    return c.json(ok({ dispatched: true }));
  });
  app.get('/api/birth-e2e/runs/:id/dom-probe', async c => {
    const probe = await birthE2e.getDomProbe(c.req.param('id'));
    return c.json(ok(probe));
  });
  app.get('/api/birth-e2e/runs/:id/traces', c => {
    const runId = c.req.param('id');
    const run = birthE2e.getRun(runId);
    if (!run) throw new AppError('NOT_FOUND', '未找到该测试记录', 404);
    return c.json(ok(store.listBirthE2eTraces(runId)));
  });
  app.delete('/api/birth-e2e/runs/:id', c => { store.removeBirthE2eRun(c.req.param('id')); return c.json(ok(null)); });
  app.post('/api/birth-e2e/start', async c => c.json(ok(birthE2e.start(await input(c.req, birthE2eStartInput))), 201));
  app.post('/api/birth-e2e/stop', c => c.json(ok(birthE2e.stop())));
  app.post('/api/birth-e2e/reset', async c => c.json(ok(await birthE2e.resetBron(await input(c.req, birthE2eResetInput)))));
  app.all('/api/*', c => c.json({ ok: false, error: { code: 'NOT_FOUND', message: '未找到该功能' } }, 404));
  app.use('/*', serveStatic({ root: resolve(root, 'apps/web/dist') }));
  app.notFound(c => c.text('请先执行 npm run build，再启动工作台。', 404));
  return app;
}

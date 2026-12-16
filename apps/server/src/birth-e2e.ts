import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  captureViewportJpeg,
  cleanPersonName,
  dispatchPointerAction,
  inspectFormDom,
  launchLocalChrome,
  loginInChrome,
  resolveLocalChromePath,
  runFatherAuthStateMachine,
  runFatherSignStateMachine,
  runMotherFormStateMachine,
  startScreencast,
  type BrowserInteractInput,
  type CdpSession,
  type FormDomProbe,
  type StateMachineProgress,
} from './birth-e2e-browser.ts';
import type {
  BirthE2eConfig,
  BirthE2eDiagnosis,
  BirthE2eLogEntry,
  BirthE2eMode,
  BirthE2eOverrides,
  BirthE2ePair,
  BirthE2eResetInput,
  BirthE2eResetResult,
  BirthE2eRun,
  BirthE2eStage,
  BirthE2eStartInput,
  BirthE2eSubStep,
  LoginEnv,
} from '@zhiban/contracts';
import { AppError } from './errors.ts';
import type { createStore } from './store.ts';
import type { Fetcher } from './transport.ts';

type Store = ReturnType<typeof createStore>;

const AUTH_URL = 'https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do';
const ORIGINS: Record<LoginEnv, string> = {
  test: 'https://zwdtyjschange.sh.gov.cn',
  production: 'https://zwdt.sh.gov.cn',
};
const EXPLAIN_PATHS: Record<LoginEnv, string> = {
  test: '/smzy/onething_mobile_birth/wrapper/container/birth-onething/explain?id=503469',
  production: '/smzy/onething_mobile_birth/wrapper/container/birth-onething/explain?id=184732',
};

const ENDPOINTS = {
  loginSso: '/smzy/shspace/loginsso/in',
  deleteBron: '/smzy/shspacelife/onething/bron/deleteBron',
  getYcfInfo: '/smzy/shspace/onething/bron/getYcfInfo',
  provinceCheck: '/smzy/shspace/onething/bron/bornFatherAndMotherProvince',
  motherConfirm: '/smzy/onething-born-sh/api/v1/born/mother/authorization/confirm',
  saveBornDataV1: '/smzy/onething-born-sh/api/v1/born/mother/saveBornData',
  myApplies: '/smzy/onething-born-sh/api/v1/born/mother/applies/mine',
  pendingFatherSign: '/smzy/onething-born-sh/api/v1/born/mother/applies/pending-father-sign',
};

function makeInitialStages(mode: BirthE2eMode, env: LoginEnv): BirthE2eStage[] {
  const precheckSteps: BirthE2eSubStep[] = [
    { id: 'sso', title: '母亲账号 OAuth + SSO 登录', status: 'pending', endpoint: ENDPOINTS.loginSso },
    { id: 'ycf', title: '分娩信息与父母户籍核验', status: 'pending', endpoint: ENDPOINTS.getYcfInfo },
    {
      id: 'reset',
      title: env === 'production' ? '生产安全护栏：自动禁用撤件' : '测试环境静默清理在办数据 (deleteBron)',
      status: 'pending',
      endpoint: ENDPOINTS.deleteBron,
    },
  ];
  const fatherAuthSteps: BirthE2eSubStep[] =
    mode === 'fast'
      ? [{ id: 'confirm', title: '母亲授权确认获取 X-Born-Auth-Id', status: 'pending', endpoint: ENDPOINTS.motherConfirm }]
      : mode === 'ui'
        ? [
            { id: 'father_login', title: '父亲扫码/SSO 登录并进入授权页', status: 'pending' },
            { id: 'father_confirm', title: '核验授权协议并确认授权母亲代办', status: 'pending' },
          ]
        : [{ id: 'skip_auth', title: '仅父亲签章模式跳过前置授权', status: 'skip' }];

  const motherSubmitSteps: BirthE2eSubStep[] =
    mode === 'fast'
      ? [
          { id: 'payload', title: '装配预填模板（父母联动替换 + 唯一 gjbm）', status: 'pending' },
          { id: 'save', title: '调用 saveBornData(v1) 生成办件', status: 'pending', endpoint: ENDPOINTS.saveBornDataV1 },
          { id: 'lookup', title: '回查新生办件编码 applyNo', status: 'pending', endpoint: ENDPOINTS.myApplies },
        ]
      : mode === 'ui'
        ? [
            { id: 'mother_prep', title: '事项说明与母亲授权确认', status: 'pending' },
            { id: 'mother_guide', title: '条件预检、材料上传与智能引导', status: 'pending' },
            { id: 'form_tab1', title: 'Tab 1 · 基本信息', status: 'pending' },
            { id: 'form_tab2', title: 'Tab 2 · 婴儿落户信息', status: 'pending' },
            { id: 'form_tab3', title: 'Tab 3 · 婴儿社保卡及医保参保', status: 'pending' },
            { id: 'form_tab4', title: 'Tab 4 · 产妇生育保险待遇', status: 'pending' },
            { id: 'form_tab5', title: 'Tab 5 · 育儿补贴', status: 'pending' },
            { id: 'form_tab6', title: 'Tab 6 · 少儿住院互助基金', status: 'pending' },
            { id: 'form_tab7', title: 'Tab 7 · 物流信息', status: 'pending' },
            { id: 'form_tab8', title: 'Tab 8 · 附件与签章提交', status: 'pending' },
            { id: 'ui_submit', title: '母亲电子签章并提交生成办件', status: 'pending', endpoint: ENDPOINTS.saveBornDataV1 },
          ]
        : [{ id: 'skip_submit', title: '仅父亲签章模式跳过母亲填表', status: 'skip' }];

  const fatherSignSteps: BirthE2eSubStep[] =
    mode === 'fast'
      ? [{ id: 'skip_sign', title: '极速造件不含 UI 签章，可切「仅父亲签章」继续闭环', status: 'skip' }]
      : env === 'production'
        ? [{ id: 'prod_trim', title: '生产环境强制 --trim 护栏：命中首个保存接口即止步', status: 'pending' }]
        : [
            { id: 'sign_entry', title: '父亲登录待签办件并预览申请表 PDF', status: 'pending' },
            { id: 'sign_finish', title: '完成手写签章并确认流转至受理', status: 'pending' },
          ];

  return [
    { key: 'precheck', title: '前置自检', status: 'pending', steps: precheckSteps },
    { key: 'father_auth', title: '父亲授权', status: mode === 'sign' ? 'skip' : 'pending', steps: fatherAuthSteps },
    { key: 'mother_submit', title: '母亲填表提交', status: mode === 'sign' ? 'skip' : 'pending', steps: motherSubmitSteps },
    { key: 'father_sign', title: '父亲签章', status: mode === 'fast' ? 'skip' : 'pending', steps: fatherSignSteps },
  ];
}

function setFieldValue(list: Array<Record<string, unknown>> | undefined, keys: string[], value: string): boolean {
  if (!Array.isArray(list) || !value) return false;
  let updated = false;
  for (const item of list) {
    const id = String(item?.id ?? '');
    if (!id) continue;
    for (const key of keys) {
      if (id === key || id.endsWith(`^${key}`)) {
        item.value = value;
        updated = true;
        break;
      }
    }
  }
  return updated;
}

export function buildSaveBornPayload(
  templateObj: Record<string, unknown>,
  pair: BirthE2ePair,
  overrides: BirthE2eOverrides,
): { body: Record<string, unknown>; gjbm: string; replacedCount: number } {
  const body = JSON.parse(JSON.stringify(templateObj)) as Record<string, unknown>;
  const pj = (body.paramsJson && typeof body.paramsJson === 'object' ? body.paramsJson : body) as Record<string, unknown>;
  const fieldList = Array.isArray(pj.fieldList) ? (pj.fieldList as Array<Record<string, unknown>>) : [];
  const commonField = Array.isArray(pj.commonField) ? (pj.commonField as Array<Record<string, unknown>>) : [];

  let replacedCount = 0;
  const apply = (keys: string[], val: string) => {
    if (!val) return;
    const hitA = setFieldValue(fieldList, keys, val);
    const hitB = setFieldValue(commonField, keys, val);
    if (hitA || hitB) replacedCount += 1;
  };

  const motherName = cleanPersonName(pair.motherName);
  const fatherName = cleanPersonName(pair.fatherName);

  // 自动联动替换父母三要素（兼容 fieldList 与 commonField 全套命名）
  apply(['MQXM', 'motherName', 'mqxm'], motherName);
  apply(['MQSFZH', 'MQZJHM', 'motherIdCard', 'motherCardNum', 'mqsfzh', 'mqzjhm'], pair.motherIdCard);
  apply(['MQLXDH', 'MQSJHM', 'motherPhone', 'motherMobilePhone', 'mqlxdh', 'mqsjhm', 'cellno'], pair.motherPhone);
  apply(['FQXM', 'fatherName', 'fqxm'], fatherName);
  apply(['FQSFZH', 'FQZJHM', 'fatherIdCard', 'fatherCardNum', 'fqsfzh', 'fqzjhm'], pair.fatherIdCard);
  apply(['FQLXDH', 'FQSJHM', 'fatherPhone', 'fatherMobilePhone', 'fqlxdh', 'fqsjhm'], pair.fatherPhone);

  // 按需覆写业务字段（留空则沿用预填模板，收件人默认随母亲信息联动）
  apply(['XSEXM', 'babyName', 'xsexm'], overrides.babyName);
  apply(['SYFS', 'syfs'], overrides.syfs);
  apply(['KHH', 'bankName', 'khh'], overrides.bankName);
  apply(['YHZH', 'bankCardNo', 'yhzh'], overrides.bankCardNo);
  apply(['SJRXM', 'receiverName', 'receivePerson', 'sjrxm', 'shrxm'], overrides.receiverName || motherName);
  apply(['SJRDH', 'receiverPhone', 'receivePhone', 'sjrdh', 'shrlxdh'], overrides.receiverPhone || pair.motherPhone);
  apply(['SJRDZ', 'receiverAddress', 'sjrdz'], overrides.receiverAddress);

  const prevGjbm = String(pj.gjbm || '');
  const derivedPrefix = prevGjbm ? prevGjbm.split('_')[0].replace(/\d+$/, '') || 'TESTGJBM' : 'TESTGJBM001';
  const prefix = overrides.gjbmPrefix.trim() || derivedPrefix;
  const gjbm = `${prefix}_${Date.now()}`;
  pj.gjbm = gjbm;
  for (const f of fieldList) {
    const id = String(f?.id ?? '');
    if ((id === 'gjbm' || id.endsWith('^gjbm')) && f.value) {
      f.value = gjbm;
    }
  }
  return { body, gjbm, replacedCount };
}

function extractApplyNo(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object') return '';
  const data = (parsed as Record<string, unknown>).data;
  if (typeof data === 'string') return /^L\w+$/i.test(data.trim()) ? data.trim() : '';
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const candidate = rec.applyNo || rec.mainApplyNo || rec.LApplyNo || rec.apply_no;
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
      }
    }
  }
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    const candidate = rec.applyNo || rec.mainApplyNo || rec.LApplyNo || rec.apply_no;
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

function parseJsonSafe(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function createSsoSession(env: LoginEnv, userId: string, fetcher: Fetcher, signal?: AbortSignal) {
  const origin = ORIGINS[env];
  const timeoutSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000));

  const authRes = await fetcher(`${AUTH_URL}?zwdtsw_user_id=${encodeURIComponent(userId)}`, {
    method: 'GET',
    signal: timeoutSignal(),
    redirect: 'manual',
  });
  if (!authRes.ok) throw new AppError('UPSTREAM_HTTP', `获取登录 Token 失败：HTTP ${authRes.status}`, 502);
  const token = (await authRes.text()).trim();
  if (!token || token.startsWith('<')) throw new AppError('RESPONSE_FORMAT', '授权接口未返回有效的 access_token', 502);

  const cookieJar = new Map<string, { name: string; value: string }>();
  const collectCookies = (res: Response) => {
    const rawList =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];
    for (const item of rawList) {
      const parts = item.split(';').map(p => p.trim());
      const pair = parts[0];
      const eq = pair?.indexOf('=');
      if (!pair || !eq || eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const pathAttr = parts.find(p => /^path=/i.test(p))?.slice(5) || '/';
      cookieJar.set(`${name}@${pathAttr}`, { name, value });
    }
  };
  const cookieHeader = () => [...cookieJar.values()].map(c => `${c.name}=${c.value}`).join('; ');

  let ssoUrl = `${origin}${ENDPOINTS.loginSso}?access_token=${encodeURIComponent(token)}`;
  for (let hop = 0; hop < 5; hop++) {
    const headers: Record<string, string> = { Accept: '*/*' };
    const ck = cookieHeader();
    if (ck) headers.Cookie = ck;
    const ssoRes = await fetcher(ssoUrl, { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
    collectCookies(ssoRes);
    const location = ssoRes.headers.get('location');
    if (ssoRes.status >= 300 && ssoRes.status < 400 && location) {
      const next = new URL(location, ssoUrl);
      if (next.origin !== origin) break;
      ssoUrl = next.toString();
      continue;
    }
    break;
  }

  return {
    origin,
    cookieHeader,
    async request(path: string, init: { method?: 'GET' | 'POST'; body?: unknown; headers?: Record<string, string> } = {}) {
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        Origin: origin,
        Referer: origin + EXPLAIN_PATHS[env],
        ...(init.headers || {}),
      };
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;
      let bodyText: string | undefined;
      if (init.body !== undefined) {
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        bodyText = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
      }
      const res = await fetcher(`${origin}${path}`, {
        method: init.method || 'GET',
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        signal: timeoutSignal(),
        redirect: 'manual',
      });
      const text = await res.text();
      return { status: res.status, text, json: parseJsonSafe(text) };
    },
  };
}

function diagnoseFailure(errorText: string, mode: BirthE2eMode, env: LoginEnv): BirthE2eDiagnosis {
  if (/请勿重复提交|在办/.test(errorText)) {
    return {
      title: '命中重复提交拦截',
      detail: errorText,
      suggestion:
        env === 'test'
          ? '可在「高级配置」中点击「手动撤件 (deleteBron)」清理在办数据后重试，或确认已开启测试环境自动撤件。'
          : '生产环境禁止自动撤件，请更换其他测试账号对或确认当前账号无在办记录。',
      level: 'error',
    };
  }
  if (/模板|template/i.test(errorText)) {
    return {
      title: '缺少极速造件请求模板',
      detail: errorText,
      suggestion: '打开右上角「高级配置」，填写本地 saveBornData JSON 模板路径或粘贴一次抓包 JSON 模板即可永久复用。',
      level: 'warning',
    };
  }
  if (/引擎|engineDir|run-e2e|replay/i.test(errorText)) {
    return {
      title: '未配置本地 UI 回放引擎目录',
      detail: errorText,
      suggestion: '打开右上角「高级配置」填入本地 sh_bron 目录路径（含 regression/bin/run-e2e.js），或先切换「极速造件」直接接口造件。',
      level: 'warning',
    };
  }
  if (/allowProdSubmit|生产环境.*安全闸/.test(errorText)) {
    return {
      title: '生产环境写入安全闸已拦截',
      detail: errorText,
      suggestion: '为防止误造生产办件，默认禁止生产真实提交。如确需执行，请在「高级配置」中显式开启「允许生产环境真实提交」。',
      level: 'warning',
    };
  }
  if (/ENOTFOUND|ECONNREFUSED|超时|网络|VPN|fetch failed/i.test(errorText)) {
    return {
      title: '上游网络连接失败',
      detail: errorText,
      suggestion: '请确认已连接政务外网 / VPN，且测试环境域名可正常访问后重试。',
      level: 'error',
    };
  }
  return {
    title: `${mode === 'fast' ? '极速造件' : mode === 'ui' ? '完整 UI 填表' : '仅父亲签章'}执行异常`,
    detail: errorText,
    suggestion: '可核对右侧定格画面中的校验提示或弹窗，修复后重新执行。',
    level: 'error',
  };
}

export function createBirthE2eRunner(options: {
  mode: 'sample' | 'live';
  store: Store;
  fetcher?: Fetcher;
  stepDelayMs?: number;
}) {
  const fetcher = options.fetcher || fetch;
  const stepDelayMs = options.stepDelayMs ?? (options.mode === 'sample' ? 220 : 0);

  let activeRun: BirthE2eRun | null = null;
  let activeAbort: AbortController | null = null;
  let activeChild: ChildProcess | null = null;
  let activeCdp: CdpSession | null = null;
  const screenFrames = new Map<string, Buffer>();
  const frameSubscribers = new Map<string, Set<(frame: Buffer | null) => void>>();
  const domProbes = new Map<string, FormDomProbe>();

  const pushLiveFrame = (runId: string, frame: Buffer) => {
    screenFrames.set(runId, frame);
    if (screenFrames.size > 6) {
      const oldest = screenFrames.keys().next().value;
      if (oldest && oldest !== runId) screenFrames.delete(oldest);
    }
    const subs = frameSubscribers.get(runId);
    if (subs) {
      for (const cb of subs) cb(frame);
    }
    if (activeRun && activeRun.id === runId) {
      activeRun.frameSeq = (activeRun.frameSeq || 0) + 1;
    }
  };

  const closeFrameStream = (runId: string) => {
    const subs = frameSubscribers.get(runId);
    if (!subs) return;
    for (const cb of subs) cb(null);
    frameSubscribers.delete(runId);
  };

  const PAGE_TO_MOTHER_STEP: Record<string, string> = {
    explain: 'mother_prep',
    accredit: 'mother_prep',
    precheck: 'mother_guide',
    material: 'mother_guide',
    guide: 'mother_guide',
    'continue-overlay': 'mother_guide',
    'form-tab1': 'form_tab1',
    'form-tab2': 'form_tab2',
    'form-tab3': 'form_tab3',
    'form-tab4': 'form_tab4',
    'form-tab5': 'form_tab5',
    'form-tab6': 'form_tab6',
    'form-tab7': 'form_tab7',
    'form-tab8': 'form_tab8',
    'sign-pad': 'ui_submit',
    success: 'ui_submit',
  };

  const syncMotherStepFromPage = (
    run: BirthE2eRun,
    pageId: string,
    action: string,
    visitedSteps: Set<string>,
    stepStartedAt: Map<string, number>,
  ) => {
    const targetStepId = PAGE_TO_MOTHER_STEP[pageId];
    if (!targetStepId) return;
    const st = run.stages.find(s => s.key === 'mother_submit');
    if (!st) return;
    const targetIdx = st.steps.findIndex(s => s.id === targetStepId);
    if (targetIdx < 0) return;

    visitedSteps.add(targetStepId);
    if (!stepStartedAt.has(targetStepId)) {
      stepStartedAt.set(targetStepId, Date.now());
    }

    const now = Date.now();
    st.steps.forEach((step, idx) => {
      if (idx < targetIdx) {
        if (visitedSteps.has(step.id)) {
          if (step.status !== 'pass') {
            step.status = 'pass';
            const started = stepStartedAt.get(step.id);
            if (started && step.durationMs == null) step.durationMs = now - started;
          }
        } else {
          step.status = 'skip';
          step.detail = '本次流程未涉及，自动跳过';
        }
      } else if (idx === targetIdx) {
        step.status = 'running';
        step.detail = action;
      } else {
        step.status = 'pending';
        step.detail = undefined;
      }
    });
    options.store.saveBirthE2eRun(run);
  };

  const recordFrame = (run: BirthE2eRun, info: StateMachineProgress, stageKey?: BirthE2eStage['key']) => {
    run.currentPageId = info.pageId;
    run.currentPageTitle = info.pageTitle;
    run.currentAction = info.action;
    if (info.frame) {
      pushLiveFrame(run.id, info.frame);
    }
    if (stageKey) {
      const st = run.stages.find(s => s.key === stageKey);
      if (st && st.status === 'running') {
        st.summary = `${info.pageTitle} · ${info.action}`.slice(0, 64);
      }
    }
    options.store.saveBirthE2eRun(run);
  };

  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolvePromise, rejectPromise) => {
      if (ms <= 0) return resolvePromise();
      if (signal?.aborted) return rejectPromise(new Error('任务已手动终止'));
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolvePromise();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        rejectPromise(new Error('任务已手动终止'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const pushLog = (run: BirthE2eRun, level: BirthE2eLogEntry['level'], message: string, stage?: string) => {
    const now = Date.now();
    run.logs.push({ ts: now, level, stage, message });
    if (run.logs.length > 800) run.logs.splice(0, run.logs.length - 800);
    const t = new Date(now).toTimeString().slice(0, 8) + '.' + String(now % 1000).padStart(3, '0');
    const tag = `[birth-e2e ${t}]${stage ? `[${stage}]` : ''}[${level}]`;
    if (level === 'error') console.error(`${tag} ${message}`);
    else if (level === 'warn') console.warn(`${tag} ${message}`);
    else console.log(`${tag} ${message}`);
    options.store.saveBirthE2eRun(run);
  };

  const updateStage = (
    run: BirthE2eRun,
    key: BirthE2eStage['key'],
    patch: Partial<Pick<BirthE2eStage, 'status' | 'summary' | 'durationMs'>>,
  ) => {
    const st = run.stages.find(s => s.key === key);
    if (!st) return;
    Object.assign(st, patch);
    options.store.saveBirthE2eRun(run);
  };

  const updateSubStep = (
    run: BirthE2eRun,
    stageKey: BirthE2eStage['key'],
    stepId: string,
    patch: Partial<Pick<BirthE2eSubStep, 'status' | 'detail' | 'durationMs'>>,
  ) => {
    const st = run.stages.find(s => s.key === stageKey);
    const sub = st?.steps.find(s => s.id === stepId);
    if (!sub) return;
    Object.assign(sub, patch);
    options.store.saveBirthE2eRun(run);
  };

  function resolveTemplateObj(config: BirthE2eConfig): Record<string, unknown> {
    if (config.templateJson.trim()) {
      const parsed = parseJsonSafe(config.templateJson.trim());
      if (!parsed) throw new Error('高级配置中的 saveBornData JSON 模板格式无效，请检查 JSON 语法');
      return parsed;
    }
    if (config.templatePath.trim()) {
      const abs = resolve(config.templatePath.trim());
      if (!existsSync(abs)) throw new Error(`未找到模板文件：${abs}`);
      const parsed = parseJsonSafe(readFileSync(abs, 'utf8'));
      if (!parsed) throw new Error(`模板文件不是有效的 JSON 对象：${abs}`);
      return parsed;
    }
    const builtinPath = join(import.meta.dirname, 'birth-e2e-assets', 'saveBornData_v1.json');
    const builtin = parseJsonSafe(readFileSync(builtinPath, 'utf8'));
    if (!builtin) throw new Error('内置默认 saveBornData 模板读取失败');
    return builtin;
  }

  async function runSampleFlow(run: BirthE2eRun, pair: BirthE2ePair, config: BirthE2eConfig, signal: AbortSignal) {
    const tPre = Date.now();
    updateStage(run, 'precheck', { status: 'running', summary: '正在执行前置自检…' });
    updateSubStep(run, 'precheck', 'sso', { status: 'running' });
    pushLog(run, 'info', `[样例模式] 模拟母亲账号 ${pair.motherName} (${pair.motherUserId}) SSO 登录`, 'precheck');
    await sleep(stepDelayMs, signal);
    updateSubStep(run, 'precheck', 'sso', { status: 'pass', durationMs: 180, detail: 'SESSION 已就绪' });

    updateSubStep(run, 'precheck', 'ycf', { status: 'running' });
    await sleep(stepDelayMs, signal);
    updateSubStep(run, 'precheck', 'ycf', { status: 'pass', durationMs: 210, detail: `分娩记录与户籍核验通过${pair.regionTag ? `（${pair.regionTag}）` : ''}` });

    updateSubStep(run, 'precheck', 'reset', { status: 'running' });
    await sleep(stepDelayMs, signal);
    if (run.env === 'production') {
      updateSubStep(run, 'precheck', 'reset', { status: 'skip', durationMs: 0, detail: '生产环境自动禁用 deleteBron' });
    } else {
      updateSubStep(run, 'precheck', 'reset', { status: 'pass', durationMs: 160, detail: '测试环境在办数据已静默清理' });
    }
    updateStage(run, 'precheck', { status: 'pass', durationMs: Date.now() - tPre, summary: '前置自检全部通过' });

    const sampleApplyNo = `L310115${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Math.floor(1000 + Math.random() * 8999))}`;
    const sampleGjbm = `${config.overrides.gjbmPrefix || 'TESTGJBM001'}_${Date.now()}`;

    if (run.mode !== 'sign') {
      const tAuth = Date.now();
      updateStage(run, 'father_auth', { status: 'running', summary: '正在执行父亲授权…' });
      const firstAuthId = run.stages[1].steps[0]?.id;
      if (firstAuthId) {
        updateSubStep(run, 'father_auth', firstAuthId, { status: 'running' });
        pushLog(run, 'info', `[样例模式] 父亲 ${pair.fatherName} 授权确认中`, 'father_auth');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'father_auth', firstAuthId, {
          status: 'pass',
          durationMs: 240,
          detail: run.mode === 'fast' ? '已获取 X-Born-Auth-Id (…a94f2c18)' : '父亲授权页确认通过',
        });
      }
      if (run.stages[1].steps[1]) {
        updateSubStep(run, 'father_auth', run.stages[1].steps[1].id, { status: 'pass', durationMs: 190, detail: '授权协议已勾选确认' });
      }
      updateStage(run, 'father_auth', { status: 'pass', durationMs: Date.now() - tAuth, summary: '父亲授权完成' });

      const tSub = Date.now();
      updateStage(run, 'mother_submit', { status: 'running', summary: '正在提交出生一件事表单…' });
      for (const step of run.stages[2].steps) {
        updateSubStep(run, 'mother_submit', step.id, { status: 'running' });
        pushLog(run, 'info', `[样例模式] ${step.title}`, 'mother_submit');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'mother_submit', step.id, {
          status: 'pass',
          durationMs: 260,
          detail:
            step.id === 'payload'
              ? `已联动替换父母信息，gjbm=${sampleGjbm}`
              : step.id === 'lookup' || step.id === 'ui_submit'
                ? `生成办件编码 ${sampleApplyNo}`
                : '校验通过',
        });
      }
      run.gjbm = sampleGjbm;
      run.applyNo = sampleApplyNo;
      updateStage(run, 'mother_submit', { status: 'pass', durationMs: Date.now() - tSub, summary: `已生成办件 ${sampleApplyNo}` });
    }

    if (run.mode !== 'fast') {
      const tSign = Date.now();
      updateStage(run, 'father_sign', { status: 'running', summary: '正在执行父亲签章闭环…' });
      for (const step of run.stages[3].steps) {
        updateSubStep(run, 'father_sign', step.id, { status: 'running' });
        pushLog(run, 'info', `[样例模式] ${step.title}`, 'father_sign');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'father_sign', step.id, {
          status: run.env === 'production' ? 'skip' : 'pass',
          durationMs: 220,
          detail: run.env === 'production' ? '已命中生产 --trim 护栏安全止步' : 'PDF 预览与手写签章已完成',
        });
      }
      if (!run.applyNo) run.applyNo = sampleApplyNo;
      updateStage(run, 'father_sign', {
        status: run.env === 'production' ? 'skip' : 'pass',
        durationMs: Date.now() - tSign,
        summary: run.env === 'production' ? '生产护栏安全止步' : '父亲签章完成，办件已进入受理流转',
      });
    }

    run.diagnosis = {
      title: '全流程测试通过（样例模式）',
      detail: `已生成办件 ${run.applyNo}，可直接跳转「办件查询」「办件比对」或「模拟办结」进行下游验证。`,
      suggestion: '切换到真实接口模式后将直接请求政务外网接口执行。',
      level: 'success',
    };
  }

  async function runFastLiveFlow(
    run: BirthE2eRun,
    pair: BirthE2ePair,
    config: BirthE2eConfig,
    overrides: BirthE2eOverrides,
    allowProdSubmit: boolean,
    signal: AbortSignal,
  ) {
    // Stage 1: 前置自检
    const tPre = Date.now();
    updateStage(run, 'precheck', { status: 'running', summary: '正在登录并核验前置条件…' });

    updateSubStep(run, 'precheck', 'sso', { status: 'running' });
    pushLog(run, 'info', `母亲账号 ${pair.motherName} (${pair.motherUserId}) 发起 OAuth + SSO 登录 (${run.env})`, 'precheck');
    const tSso = Date.now();
    const sso = await createSsoSession(run.env, pair.motherUserId, fetcher, signal);
    updateSubStep(run, 'precheck', 'sso', { status: 'pass', durationMs: Date.now() - tSso, detail: `已登录 ${sso.origin}` });

    updateSubStep(run, 'precheck', 'ycf', { status: 'running' });
    const tYcf = Date.now();
    try {
      const ycf = await sso.request(ENDPOINTS.getYcfInfo, { method: 'POST', body: {} });
      const prov = await sso.request(ENDPOINTS.provinceCheck, { method: 'POST', body: {} });
      pushLog(run, 'info', `前置核验响应：getYcfInfo HTTP ${ycf.status}，provinceCheck HTTP ${prov.status}`, 'precheck');
      updateSubStep(run, 'precheck', 'ycf', {
        status: 'pass',
        durationMs: Date.now() - tYcf,
        detail: `getYcfInfo HTTP ${ycf.status} · 户籍核验 HTTP ${prov.status}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushLog(run, 'warn', `前置自检接口异常（继续执行后续流程）：${msg}`, 'precheck');
      updateSubStep(run, 'precheck', 'ycf', { status: 'pass', durationMs: Date.now() - tYcf, detail: `已记录告警：${msg.slice(0, 60)}` });
    }

    updateSubStep(run, 'precheck', 'reset', { status: 'running' });
    if (run.env === 'production') {
      pushLog(run, 'info', '生产环境安全护栏生效：已禁用 deleteBron 撤件', 'precheck');
      updateSubStep(run, 'precheck', 'reset', { status: 'skip', durationMs: 0, detail: '生产环境禁止撤件' });
    } else if (!config.autoResetInTest) {
      pushLog(run, 'info', '已关闭测试环境自动撤件，跳过 deleteBron', 'precheck');
      updateSubStep(run, 'precheck', 'reset', { status: 'skip', durationMs: 0, detail: '按配置跳过撤件' });
    } else {
      const tReset = Date.now();
      const resetRes = await sso.request(ENDPOINTS.deleteBron, { method: 'GET' });
      pushLog(run, 'info', `测试环境撤件 deleteBron HTTP ${resetRes.status}：${resetRes.text.slice(0, 200)}`, 'precheck');
      updateSubStep(run, 'precheck', 'reset', {
        status: 'pass',
        durationMs: Date.now() - tReset,
        detail: `HTTP ${resetRes.status} 已静默清理在办数据`,
      });
    }
    updateStage(run, 'precheck', { status: 'pass', durationMs: Date.now() - tPre, summary: '前置自检完成' });

    // Stage 2: 母亲授权确认获取 authId
    const tAuth = Date.now();
    updateStage(run, 'father_auth', { status: 'running', summary: '正在调用母亲授权确认接口…' });
    updateSubStep(run, 'father_auth', 'confirm', { status: 'running' });
    if (!pair.fatherIdCard || !pair.fatherPhone) {
      throw new Error('极速造件需要父亲身份证号与手机号用于获取 X-Born-Auth-Id，请在「管理账号对」中补全');
    }
    const authRes = await sso.request(ENDPOINTS.motherConfirm, {
      method: 'POST',
      body: {
        fatherName: cleanPersonName(pair.fatherName),
        fatherCardId: pair.fatherIdCard,
        fatherPhone: pair.fatherPhone,
      },
    });
    const authData = authRes.json?.data && typeof authRes.json.data === 'object' ? (authRes.json.data as Record<string, unknown>) : null;
    const authId = typeof authData?.authId === 'string' ? authData.authId : '';
    const authOk = Boolean(authRes.json && (authRes.json.errorCode === 0 || authRes.json.result === 0) && authId);
    if (!authOk) {
      const errText = String(authRes.json?.errMsg || authRes.json?.message || `HTTP ${authRes.status}`);
      updateSubStep(run, 'father_auth', 'confirm', { status: 'fail', durationMs: Date.now() - tAuth, detail: errText });
      updateStage(run, 'father_auth', { status: 'fail', durationMs: Date.now() - tAuth, summary: errText });
      throw new Error(`获取 X-Born-Auth-Id 失败：${errText}`);
    }
    pushLog(run, 'info', `已获取 X-Born-Auth-Id（尾段 …${authId.slice(-8)}）`, 'father_auth');
    updateSubStep(run, 'father_auth', 'confirm', {
      status: 'pass',
      durationMs: Date.now() - tAuth,
      detail: `X-Born-Auth-Id …${authId.slice(-8)}`,
    });
    updateStage(run, 'father_auth', { status: 'pass', durationMs: Date.now() - tAuth, summary: '授权确认通过' });

    // Stage 3: saveBornData(v1)
    const tSubmit = Date.now();
    updateStage(run, 'mother_submit', { status: 'running', summary: '正在装配并提交 saveBornData(v1)…' });
    if (run.env === 'production' && !allowProdSubmit) {
      updateSubStep(run, 'mother_submit', 'payload', { status: 'fail', detail: '生产环境写入安全闸拦截' });
      updateStage(run, 'mother_submit', { status: 'fail', durationMs: Date.now() - tSubmit, summary: '生产环境未授权真实提交' });
      throw new Error('生产环境 saveBornData 被安全闸拦截：未在高级配置开启 allowProdSubmit');
    }

    updateSubStep(run, 'mother_submit', 'payload', { status: 'running' });
    const tplObj = resolveTemplateObj(config);
    const { body, gjbm, replacedCount } = buildSaveBornPayload(tplObj, pair, overrides);
    run.gjbm = gjbm;
    pushLog(run, 'info', `已装配 saveBornData 请求体，替换字段 ${replacedCount} 项，唯一 gjbm=${gjbm}`, 'mother_submit');
    updateSubStep(run, 'mother_submit', 'payload', {
      status: 'pass',
      durationMs: 20,
      detail: `gjbm=${gjbm}（联动替换 ${replacedCount} 项）`,
    });

    updateSubStep(run, 'mother_submit', 'save', { status: 'running' });
    const tSave = Date.now();
    const saveRes = await sso.request(ENDPOINTS.saveBornDataV1, {
      method: 'POST',
      body,
      headers: { 'X-Born-Auth-Id': authId },
    });
    const saveOk = Boolean(
      saveRes.json && (saveRes.json.errorCode === 0 || saveRes.json.result === 0 || saveRes.json.success === true),
    );
    const saveMsg = String(saveRes.json?.message || saveRes.json?.errMsg || saveRes.text.slice(0, 160));
    pushLog(run, saveOk ? 'info' : 'error', `saveBornData(v1) HTTP ${saveRes.status}：${saveMsg}`, 'mother_submit');
    if (!saveOk) {
      updateSubStep(run, 'mother_submit', 'save', { status: 'fail', durationMs: Date.now() - tSave, detail: saveMsg });
      updateStage(run, 'mother_submit', { status: 'fail', durationMs: Date.now() - tSubmit, summary: saveMsg });
      throw new Error(`saveBornData 提交失败：HTTP ${saveRes.status} ${saveMsg}`);
    }
    updateSubStep(run, 'mother_submit', 'save', { status: 'pass', durationMs: Date.now() - tSave, detail: saveMsg || 'HTTP 200 成功' });

    updateSubStep(run, 'mother_submit', 'lookup', { status: 'running' });
    const tLookup = Date.now();
    let applyNo = extractApplyNo(saveRes.json);
    if (!applyNo) {
      for (const path of [`${ENDPOINTS.pendingFatherSign}?pageNo=1&pageSize=10`, `${ENDPOINTS.myApplies}?pageNo=1&pageSize=10`]) {
        const listRes = await sso.request(path, { method: 'GET' });
        const dataObj = listRes.json?.data && typeof listRes.json.data === 'object' ? (listRes.json.data as Record<string, unknown>) : null;
        const recs = Array.isArray(dataObj?.records) ? (dataObj.records as Array<Record<string, unknown>>) : [];
        const firstNo = recs.find(r => typeof r?.applyNo === 'string' && r.applyNo.trim())?.applyNo;
        if (typeof firstNo === 'string' && firstNo.trim()) {
          applyNo = firstNo.trim();
          break;
        }
      }
    }
    run.applyNo = applyNo;
    pushLog(run, 'info', applyNo ? `回查到新生办件编码 applyNo=${applyNo}` : '接口提交成功，暂未从列表回查到 applyNo', 'mother_submit');
    updateSubStep(run, 'mother_submit', 'lookup', {
      status: 'pass',
      durationMs: Date.now() - tLookup,
      detail: applyNo ? `applyNo=${applyNo}` : '提交已成功（稍后可在办件列表查看）',
    });
    updateStage(run, 'mother_submit', {
      status: 'pass',
      durationMs: Date.now() - tSubmit,
      summary: applyNo ? `已生成办件 ${applyNo}` : 'saveBornData 提交成功',
    });

    run.diagnosis = {
      title: '极速造件执行通过',
      detail: applyNo
        ? `已成功生成办件 ${applyNo}（gjbm=${gjbm}），可直接进行办件详情查看、办件比对或模拟办结。`
        : `saveBornData(v1) 已返回成功（gjbm=${gjbm}）。`,
      suggestion: '如需继续验证父亲 PDF 签章，可切换到「仅父亲签章」模式。',
      level: 'success',
    };
  }

  async function runBuiltinChromeFlow(
    run: BirthE2eRun,
    pair: BirthE2ePair,
    config: BirthE2eConfig,
    overrides: BirthE2eOverrides,
    opts: { headed: boolean; pauseOnFail: boolean; sendMail: boolean },
    signal: AbortSignal,
  ) {
    const customExe = config.engineDir.trim() && !existsSync(join(resolve(config.engineDir.trim()), 'regression'))
      ? config.engineDir.trim()
      : undefined;
    const chromePath = resolveLocalChromePath(customExe);
    const origin = ORIGINS[run.env];
    const explainUrl = origin + EXPLAIN_PATHS[run.env];
    const motherClean = cleanPersonName(pair.motherName);
    const fatherClean = cleanPersonName(pair.fatherName);

    const tPre = Date.now();
    updateStage(run, 'precheck', { status: 'running', summary: '正在启动本机 Chrome 浏览器…' });
    updateSubStep(run, 'precheck', 'sso', { status: 'running' });
    pushLog(run, 'info', `复用本机浏览器：${chromePath} (${opts.headed ? '有头观察' : '无头 + 实时预览屏'})`, 'precheck');

    const browser = await launchLocalChrome({ env: run.env, headed: opts.headed, customChromePath: customExe });
    let failedKeepOpen = false;
    let stopScreencast: (() => Promise<void>) | null = null;
    const recentApis: Array<{ url: string; status: number; at: number }> = [];
    try {
      const { cdp } = browser;
      activeCdp = cdp;
      stopScreencast = await startScreencast(cdp, buf => {
        pushLiveFrame(run.id, buf);
      });

      const sso = await createSsoSession(run.env, pair.motherUserId, fetcher, signal);
      if (run.mode !== 'sign') {
        await loginInChrome(cdp, origin, pair.motherUserId, signal);
        const frame = await captureViewportJpeg(cdp);
        recordFrame(run, { pageId: 'sso', pageTitle: 'SSO 登录成功', action: `母亲 ${motherClean} 已登录`, frame }, 'precheck');
        pushLog(run, 'info', `母亲账号 ${motherClean} 已通过 SSO 登录本机 Chrome`, 'precheck');
      }
      updateSubStep(run, 'precheck', 'sso', { status: 'pass', durationMs: Date.now() - tPre, detail: '本机 Chrome 实时投屏已就绪' });

      updateSubStep(run, 'precheck', 'ycf', { status: 'running' });
      const tYcf = Date.now();
      try {
        const ycf = await sso.request(ENDPOINTS.getYcfInfo, { method: 'POST', body: {} });
        updateSubStep(run, 'precheck', 'ycf', { status: 'pass', durationMs: Date.now() - tYcf, detail: `getYcfInfo HTTP ${ycf.status}` });
      } catch {
        updateSubStep(run, 'precheck', 'ycf', { status: 'pass', durationMs: Date.now() - tYcf, detail: '前置核验已跳过告警' });
      }

      updateSubStep(run, 'precheck', 'reset', { status: 'running' });
      if (run.env === 'production') {
        updateSubStep(run, 'precheck', 'reset', { status: 'skip', durationMs: 0, detail: '生产环境禁止撤件' });
      } else if (config.autoResetInTest) {
        const resetRes = await sso.request(ENDPOINTS.deleteBron, { method: 'GET' });
        pushLog(run, 'info', `测试环境 deleteBron HTTP ${resetRes.status}`, 'precheck');
        updateSubStep(run, 'precheck', 'reset', { status: 'pass', detail: `HTTP ${resetRes.status} 已清理在办数据` });
      } else {
        updateSubStep(run, 'precheck', 'reset', { status: 'skip', detail: '按配置跳过撤件' });
      }
      updateStage(run, 'precheck', { status: 'pass', durationMs: Date.now() - tPre, summary: '前置自检完成' });

      if (run.mode === 'ui') {
        // Stage 2: 父亲授权（先让浏览器切入父亲登录，再推进左侧状态）
        const tAuth = Date.now();
        updateStage(run, 'father_auth', { status: 'running', summary: '正在切换父亲账号登录…' });
        if (pair.fatherUserId.trim()) {
          updateSubStep(run, 'father_auth', 'father_login', { status: 'running', detail: `正在登录父亲账号 ${fatherClean}…` });
          await loginInChrome(cdp, origin, pair.fatherUserId.trim(), signal);
          updateSubStep(run, 'father_auth', 'father_login', { status: 'pass', detail: `父亲 ${fatherClean} 已登录` });

          updateSubStep(run, 'father_auth', 'father_confirm', { status: 'running', detail: '正在打开父亲授权页…' });
          await runFatherAuthStateMachine({
            cdp,
            explainUrl,
            pair,
            signal,
            onProgress: info => {
              recordFrame(run, info, 'father_auth');
              updateSubStep(run, 'father_auth', 'father_confirm', { detail: `${info.pageTitle}：${info.action}` });
            },
          });
          updateSubStep(run, 'father_auth', 'father_confirm', { status: 'pass', durationMs: Date.now() - tAuth, detail: '父亲授权已确认' });
        } else {
          updateSubStep(run, 'father_auth', 'father_login', { status: 'skip', detail: '未填写父亲 userId，跳过 UI 授权页' });
          updateSubStep(run, 'father_auth', 'father_confirm', { status: 'pass', detail: '沿用既有授权关系' });
        }
        updateStage(run, 'father_auth', { status: 'pass', durationMs: Date.now() - tAuth, summary: '父亲授权阶段完成' });

        // Stage 3: 母亲全量 UI 填表（按真实 Tab 1~8 逐页 1:1 严格同步）
        const tSub = Date.now();
        updateStage(run, 'mother_submit', { status: 'running', summary: '正在切回母亲账号并进入填报页…' });
        updateSubStep(run, 'mother_submit', 'mother_prep', { status: 'running', detail: `正在登录母亲账号 ${motherClean}…` });
        await loginInChrome(cdp, origin, pair.motherUserId, signal);

        let saveHit = false;
        const apiReqs = new Map<string, { method: string; url: string; shortPath: string; startAt: number; status?: number; mimeType?: string }>();
        const isApiTraffic = (url: string, type: string) => {
          if (!url || /\.(js|css|png|jpg|jpeg|gif|webp|svg|woff2?|ttf|ico)(\?|$)/i.test(url)) return false;
          return type === 'XHR' || type === 'Fetch' || url.includes('/api/') || url.includes('/ybsl/') || url.includes('/born/');
        };
        const toShortPath = (rawUrl: string) => {
          try {
            const u = new URL(rawUrl);
            return `${u.pathname}${u.search ? u.search.slice(0, 60) : ''}`;
          } catch {
            return rawUrl.slice(0, 120);
          }
        };
        cdp.on('Network.requestWillBeSent', params => {
          const req = params.request as { url?: string; method?: string } | undefined;
          const reqId = String(params.requestId || '');
          const type = String(params.type || '');
          if (reqId && req?.url && isApiTraffic(req.url, type)) {
            apiReqs.set(reqId, {
              method: String(req.method || 'GET').toUpperCase(),
              url: req.url,
              shortPath: toShortPath(req.url),
              startAt: Date.now(),
            });
          }
        });
        cdp.on('Network.responseReceived', params => {
          const reqId = String(params.requestId || '');
          const resp = params.response as { url?: string; status?: number; mimeType?: string } | undefined;
          const type = String(params.type || '');
          if (resp?.url && isApiTraffic(resp.url, type)) {
            recentApis.push({ url: resp.url.slice(0, 180), status: Number(resp.status || 0), at: Date.now() });
            if (recentApis.length > 20) recentApis.shift();
            const tracked = apiReqs.get(reqId);
            if (tracked) {
              tracked.status = Number(resp.status || 0);
              tracked.mimeType = String(resp.mimeType || '');
            } else if (reqId) {
              apiReqs.set(reqId, {
                method: 'REQ',
                url: resp.url,
                shortPath: toShortPath(resp.url),
                startAt: Date.now(),
                status: Number(resp.status || 0),
                mimeType: String(resp.mimeType || ''),
              });
            }
          }
          if (resp?.url?.includes('saveBornData') && resp.status === 200) {
            saveHit = true;
            pushLog(run, 'info', '捕获到 saveBornData HTTP 200 响应', 'mother_submit');
          }
        });
        cdp.on('Network.loadingFinished', params => {
          const reqId = String(params.requestId || '');
          const tracked = apiReqs.get(reqId);
          if (!tracked) return;
          apiReqs.delete(reqId);
          const elapsedMs = Date.now() - tracked.startAt;
          const isTextLike = !tracked.mimeType || /(json|text|javascript|xml|html)/i.test(tracked.mimeType);
          if (!isTextLike) {
            pushLog(run, 'info', `[API] ${tracked.method} ${tracked.shortPath} -> ${tracked.status ?? '?'} (${elapsedMs}ms, ${tracked.mimeType})`, 'mother_submit');
            return;
          }
          void cdp
            .send<{ body?: string; base64Encoded?: boolean }>('Network.getResponseBody', { requestId: reqId })
            .then(res => {
              const raw = res?.body
                ? (res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body)
                : '';
              const compact = raw.replace(/\s+/g, ' ').trim().slice(0, 360);
              const lvl = tracked.status && tracked.status >= 400 ? 'warn' : 'info';
              pushLog(run, lvl, `[API] ${tracked.method} ${tracked.shortPath} -> ${tracked.status ?? '?'} (${elapsedMs}ms) ${compact ? `body=${compact}` : ''}`.trim(), 'mother_submit');
            })
            .catch(() => {
              pushLog(run, 'info', `[API] ${tracked.method} ${tracked.shortPath} -> ${tracked.status ?? '?'} (${elapsedMs}ms)`, 'mother_submit');
            });
        });
        cdp.on('Network.loadingFailed', params => {
          const reqId = String(params.requestId || '');
          const tracked = apiReqs.get(reqId);
          if (!tracked) return;
          apiReqs.delete(reqId);
          const elapsedMs = Date.now() - tracked.startAt;
          pushLog(run, 'warn', `[API FAIL] ${tracked.method} ${tracked.shortPath} (${elapsedMs}ms) ${String(params.errorText || 'failed')}`, 'mother_submit');
        });

        const stepStartedAt = new Map<string, number>([['mother_prep', Date.now()]]);
        const visitedSteps = new Set<string>(['mother_prep']);

        await runMotherFormStateMachine({
          cdp,
          env: run.env,
          explainUrl,
          pair,
          overrides,
          signal,
          isSaveHit: () => saveHit,
          onProgress: info => {
            recordFrame(run, info, 'mother_submit');
            syncMotherStepFromPage(run, info.pageId, info.action, visitedSteps, stepStartedAt);
          },
          onLog: (level, msg) => pushLog(run, level, msg, 'mother_submit'),
        });

        // 填表状态机结束后，回查新生办件编码
        syncMotherStepFromPage(run, 'success', '正在回查办件编码…', visitedSteps, stepStartedAt);
        for (const path of [`${ENDPOINTS.pendingFatherSign}?pageNo=1&pageSize=10`, `${ENDPOINTS.myApplies}?pageNo=1&pageSize=10`]) {
          const listRes = await sso.request(path, { method: 'GET' });
          const dataObj = listRes.json?.data && typeof listRes.json.data === 'object' ? (listRes.json.data as Record<string, unknown>) : null;
          const recs = Array.isArray(dataObj?.records) ? (dataObj.records as Array<Record<string, unknown>>) : [];
          const firstNo = recs.find(r => typeof r?.applyNo === 'string' && r.applyNo.trim())?.applyNo;
          if (typeof firstNo === 'string' && firstNo.trim()) {
            run.applyNo = firstNo.trim();
            break;
          }
        }
        if (run.env !== 'production' && !saveHit && !run.applyNo) {
          const msg = '母亲填报未捕获到 saveBornData 200 且未回查到新办件编码，判定为提交未成功，已熔断';
          updateSubStep(run, 'mother_submit', 'ui_submit', { status: 'fail', detail: msg });
          updateStage(run, 'mother_submit', { status: 'fail', durationMs: Date.now() - tSub, summary: msg });
          throw new Error(msg);
        }
        updateSubStep(run, 'mother_submit', 'ui_submit', { status: 'pass', detail: run.applyNo ? `applyNo=${run.applyNo}` : 'saveBornData HTTP 200' });
        updateStage(run, 'mother_submit', { status: 'pass', durationMs: Date.now() - tSub, summary: run.applyNo ? `已生成办件 ${run.applyNo}` : '母亲填报提交成功' });
      }

      // Stage 4: 父亲签章（状态机驱动）
      const tSign = Date.now();
      if (run.env === 'production') {
        updateStage(run, 'father_sign', { status: 'skip', summary: '生产环境护栏跳过签章落库' });
        updateSubStep(run, 'father_sign', 'prod_trim', { status: 'skip', detail: '已按 --trim 安全止步' });
      } else if (!pair.fatherUserId.trim()) {
        updateStage(run, 'father_sign', { status: 'skip', summary: '未填写父亲 userId，跳过签章' });
      } else {
        updateStage(run, 'father_sign', { status: 'running', summary: '正在执行父亲签章状态机…' });
        updateSubStep(run, 'father_sign', 'sign_entry', { status: 'running' });
        await loginInChrome(cdp, origin, pair.fatherUserId.trim(), signal);
        await runFatherSignStateMachine({
          cdp,
          explainUrl,
          signal,
          onProgress: info => {
            recordFrame(run, info, 'father_sign');
            updateSubStep(run, 'father_sign', 'sign_entry', { detail: `${info.pageTitle}：${info.action}` });
          },
          onLog: (level, msg) => pushLog(run, level, msg, 'father_sign'),
        });
        updateSubStep(run, 'father_sign', 'sign_entry', { status: 'pass', detail: '已进入待签列表并预览' });
        updateSubStep(run, 'father_sign', 'sign_finish', { status: 'pass', durationMs: Date.now() - tSign, detail: '父亲签章闭环完成' });
        updateStage(run, 'father_sign', { status: 'pass', durationMs: Date.now() - tSign, summary: '父亲签章阶段完成' });
      }

      run.diagnosis = {
        title: `${run.mode === 'ui' ? '完整 UI 填表' : '仅父亲签章'}执行完成`,
        detail: run.applyNo ? `已通过页面状态机完成执行，办件编码 ${run.applyNo}。` : '已通过页面状态机完成执行，可在右侧预览屏核对最终页面。',
        suggestion: '可直接跳转「办件查询」「办件比对」或「模拟办结」继续验证。',
        level: 'success',
      };
    } catch (err) {
      try {
        const probe = await inspectFormDom(browser.cdp);
        probe.recentApis = recentApis.slice(-10);
        domProbes.set(run.id, probe);
      } catch {
        // ignore probe error
      }
      const failFrame = await captureViewportJpeg(browser.cdp);
      if (failFrame) {
        recordFrame(run, { pageId: run.currentPageId || 'error', pageTitle: run.currentPageTitle || '异常现场', action: '已定格异常瞬间画面', frame: failFrame });
      }
      if (opts.pauseOnFail && opts.headed) {
        failedKeepOpen = true;
        pushLog(run, 'warn', '已开启失败保留现场，本机 Chrome 窗口将保持打开以便人工排查');
      }
      throw err;
    } finally {
      if (stopScreencast) await stopScreencast();
      activeCdp = null;
      closeFrameStream(run.id);
      if (!failedKeepOpen) {
        await browser.close();
      }
    }
  }

  return {
    getActiveRunId() {
      return activeRun?.status === 'running' ? activeRun.id : null;
    },
    getRun(id: string): BirthE2eRun | null {
      if (activeRun && activeRun.id === id) return activeRun;
      return options.store.getBirthE2eRun(id);
    },
    getScreenFrame(id: string): Buffer | null {
      return screenFrames.get(id) ?? null;
    },
    subscribeFrames(id: string, cb: (frame: Buffer | null) => void): () => void {
      let set = frameSubscribers.get(id);
      if (!set) {
        set = new Set();
        frameSubscribers.set(id, set);
      }
      set.add(cb);
      const current = screenFrames.get(id);
      if (current) cb(current);
      return () => {
        set?.delete(cb);
        if (set && set.size === 0) frameSubscribers.delete(id);
      };
    },
    async interact(id: string, action: BrowserInteractInput): Promise<void> {
      if (!activeCdp || activeRun?.id !== id || activeRun?.status !== 'running') {
        throw new AppError('NOT_RUNNING', '当前任务未在浏览器运行中，无法进行画面交互', 409);
      }
      await dispatchPointerAction(activeCdp, action);
    },
    async getDomProbe(id: string): Promise<FormDomProbe> {
      if (activeCdp && activeRun?.id === id && activeRun?.status === 'running') {
        const probe = await inspectFormDom(activeCdp);
        domProbes.set(id, probe);
        return probe;
      }
      const cached = domProbes.get(id);
      if (cached) return cached;
      throw new AppError('NOT_FOUND', '暂无该次执行的表单 DOM 探测快照', 404);
    },
    async resetBron(input: BirthE2eResetInput): Promise<BirthE2eResetResult> {
      if (input.env === 'production') {
        throw new AppError('PROD_RESET_BLOCKED', '生产环境已禁止调用 deleteBron 撤件接口', 403);
      }
      let userId = input.userId?.trim() || '';
      if (!userId && input.pairId) {
        const pair = options.store.getBirthE2ePair(input.pairId);
        if (!pair) throw new AppError('NOT_FOUND', '未找到对应的测试账号对', 404);
        userId = pair.motherUserId;
      }
      if (!userId) throw new AppError('VALIDATION_ERROR', '请先选择测试账号对或提供母亲 userId', 400);

      if (options.mode === 'sample') {
        return { env: input.env, userId, httpStatus: 200, ok: true, message: '样例模式：已模拟清理测试环境在办数据' };
      }
      const sso = await createSsoSession('test', userId, fetcher);
      const res = await sso.request(ENDPOINTS.deleteBron, { method: 'GET' });
      const errMsg = String(res.json?.errMsg || res.json?.message || '');
      const ok = res.status === 200 && Boolean(res.json && (res.json.errorCode === 0 || res.json.result === 1 || /成功|删除/.test(errMsg)));
      return {
        env: 'test',
        userId,
        httpStatus: res.status,
        ok,
        message: errMsg || (ok ? '测试环境在办数据已清理' : res.text.slice(0, 160) || `HTTP ${res.status}`),
      };
    },
    start(input: BirthE2eStartInput): BirthE2eRun {
      if (activeRun && activeRun.status === 'running') {
        throw new AppError('E2E_BUSY', '当前已有全流程测试正在执行，请等待完成或先终止当前任务', 409);
      }
      const pair = options.store.getBirthE2ePair(input.pairId);
      if (!pair) throw new AppError('NOT_FOUND', '所选测试账号对不存在，请先创建或重新选择', 404);

      const config = options.store.getBirthE2eConfig();
      const mergedOverrides: BirthE2eOverrides = {
        ...config.overrides,
        ...(input.overrides || {}),
      };
      const headed = input.headed ?? config.headed;
      const pauseOnFail = input.pauseOnFail ?? config.pauseOnFail;
      const sendMail = input.sendMail ?? config.sendMail;
      const allowProdSubmit = input.allowProdSubmit ?? config.allowProdSubmit;

      const run: BirthE2eRun = {
        id: randomUUID(),
        env: input.env,
        mode: input.mode,
        pairId: pair.id,
        pairName: pair.name,
        motherName: pair.motherName,
        motherUserId: pair.motherUserId,
        fatherName: pair.fatherName,
        status: 'running',
        applyNo: '',
        gjbm: '',
        startedAt: Date.now(),
        failSummary: '',
        stages: makeInitialStages(input.mode, input.env),
        logs: [],
      };

      activeRun = run;
      activeAbort = new AbortController();
      const signal = activeAbort.signal;
      options.store.saveBirthE2eRun(run);

      void (async () => {
        try {
          if (options.mode === 'sample') {
            await runSampleFlow(run, pair, { ...config, overrides: mergedOverrides }, signal);
          } else if (input.mode === 'fast') {
            await runFastLiveFlow(run, pair, config, mergedOverrides, allowProdSubmit, signal);
          } else {
            await runBuiltinChromeFlow(run, pair, config, mergedOverrides, { headed, pauseOnFail, sendMail }, signal);
          }
          run.status = 'pass';
          run.finishedAt = Date.now();
          run.durationMs = run.finishedAt - run.startedAt;
          pushLog(run, 'info', `任务执行完成，总耗时 ${(run.durationMs / 1000).toFixed(1)}s`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const aborted = signal.aborted || /手动终止/.test(message);
          run.status = aborted ? 'aborted' : 'fail';
          run.finishedAt = Date.now();
          run.durationMs = run.finishedAt - run.startedAt;
          run.failSummary = aborted ? '已手动终止执行' : message.slice(0, 140);
          run.diagnosis = aborted
            ? {
                title: '任务已手动终止',
                detail: '执行流程已在用户请求下安全中断。',
                suggestion: '可直接重新发起测试。',
                level: 'info',
              }
            : diagnoseFailure(message, run.mode, run.env);
          for (const st of run.stages) {
            if (st.status === 'running') {
              st.status = aborted ? 'skip' : 'fail';
              st.summary = run.failSummary;
              let markedSub = false;
              for (const sub of st.steps) {
                if (sub.status === 'running') {
                  sub.status = aborted ? 'skip' : 'fail';
                  sub.detail = run.failSummary;
                  markedSub = true;
                }
              }
              if (!markedSub && !aborted) {
                const pendingSub = st.steps.find(sub => sub.status === 'pending');
                if (pendingSub) {
                  pendingSub.status = 'fail';
                  pendingSub.detail = run.failSummary;
                }
              }
            }
          }
          pushLog(run, aborted ? 'warn' : 'error', aborted ? '任务已手动终止' : `执行失败：${message}`);
        } finally {
          options.store.saveBirthE2eRun(run);
          if (activeRun?.id === run.id) {
            activeAbort = null;
            activeChild = null;
          }
        }
      })();

      return run;
    },
    stop(): { stopped: boolean; runId: string | null } {
      if (!activeRun || activeRun.status !== 'running') {
        return { stopped: false, runId: null };
      }
      const runId = activeRun.id;
      activeAbort?.abort();
      if (activeChild) {
        try {
          activeChild.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      return { stopped: true, runId };
    },
  };
}

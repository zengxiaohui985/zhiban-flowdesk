import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Request, Response as PwResponse } from 'playwright-core';
import {
  acquireBrowserSession,
  cleanPersonName,
  inspectFormDom,
  isApiTrafficUrl,
  isTraceableBusinessApiUrl,
  resolveLocalChromePath,
  runFatherAuthStateMachine,
  runFatherSignStateMachine,
  runMotherFormStateMachine,
  toShortApiPath,
  type BrowserInteractInput,
  type BrowserRunSession,
  type FormDomProbe,
  type StateMachineProgress,
} from './birth-e2e/index.ts';
import {
  ALL_BIRTH_E2E_MODULES,
  DEFAULT_BIRTH_E2E_SELECTED_MATTERS,
  getMissingBirthE2eRequirements,
  normalizeBirthE2eEnabledStages,
  normalizeBirthE2eSelectedMatters,
  type BirthE2eApiTrace,
  type BirthE2eConfig,
  type BirthE2eDiagnosis,
  type BirthE2eLogEntry,
  type BirthE2eMatterKey,
  type BirthE2eModuleKey,
  type BirthE2ePair,
  type BirthE2eResetInput,
  type BirthE2eResetResult,
  type BirthE2eRun,
  type BirthE2eStage,
  type BirthE2eStageKey,
  type BirthE2eStartInput,
  type BirthE2eSubStep,
  type LoginEnv,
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
  saveBornDataV1: '/smzy/onething-born-sh/api/v1/born/mother/saveBornData',
  myApplies: '/smzy/onething-born-sh/api/v1/born/mother/applies/mine',
  pendingFatherSign: '/smzy/onething-born-sh/api/v1/born/mother/applies/pending-father-sign',
};

const BINARY_MIME_RE = /^(application\/pdf|image\/|audio\/|video\/|application\/octet-stream|application\/zip)/i;

export function makeInitialStages(
  env: LoginEnv,
  enabledStages?: readonly BirthE2eModuleKey[],
  selectedMatters?: readonly BirthE2eMatterKey[],
): BirthE2eStage[] {
  const enabledSet = new Set<BirthE2eModuleKey>(normalizeBirthE2eEnabledStages(enabledStages));
  const selectedSet = new Set<BirthE2eMatterKey>(selectedMatters ?? DEFAULT_BIRTH_E2E_SELECTED_MATTERS);
  const hasTab3 =
    selectedSet.has('social_card') || selectedSet.has('medical_insurance') || selectedSet.has('medical_booklet');

  const fatherAuthEnabled = enabledSet.has('father_auth');
  const motherSubmitEnabled = enabledSet.has('mother_submit');
  const fatherSignEnabled = enabledSet.has('father_sign');

  const fatherAuthStatus: BirthE2eSubStep['status'] = fatherAuthEnabled ? 'pending' : 'skip';
  const fatherAuthSteps: BirthE2eSubStep[] = [
    { id: 'father_login', title: '登录', status: fatherAuthStatus },
    { id: 'father_accredit', title: '填写母亲信息', status: fatherAuthStatus },
    { id: 'father_revoke', title: '撤销授权', status: fatherAuthStatus },
    { id: 'father_material', title: '材料上传', status: fatherAuthStatus },
    { id: 'father_form', title: '信息填报', status: fatherAuthStatus },
  ];

  const motherStatus: BirthE2eSubStep['status'] = motherSubmitEnabled ? 'pending' : 'skip';
  const motherSubmitSteps: BirthE2eSubStep[] = [
    { id: 'mother_prep', title: '事项说明与母亲授权确认', status: motherStatus },
    { id: 'mother_guide', title: '条件预检、材料上传与智能引导', status: motherStatus },
    { id: 'form_tab1', title: '基本信息', status: motherStatus },
    { id: 'form_tab2', title: '婴儿落户信息', status: motherStatus },
    ...(hasTab3 ? [{ id: 'form_tab3', title: '婴儿社保卡及医保参保', status: motherStatus }] : []),
    ...(selectedSet.has('maternity_insurance')
      ? [{ id: 'form_tab4', title: '产妇生育保险待遇', status: motherStatus }]
      : []),
    ...(selectedSet.has('childcare_subsidy') ? [{ id: 'form_tab5', title: '育儿补贴', status: motherStatus }] : []),
    ...(selectedSet.has('children_fund')
      ? [{ id: 'form_tab6', title: '少儿住院互助基金', status: motherStatus }]
      : []),
    { id: 'form_tab7', title: '物流信息', status: motherStatus },
    { id: 'form_tab8', title: '附件与签章提交', status: motherStatus },
    { id: 'ui_submit', title: '母亲电子签章并提交生成办件', status: motherStatus, endpoint: ENDPOINTS.saveBornDataV1 },
  ];

  const fatherSignSteps: BirthE2eSubStep[] = !fatherSignEnabled
    ? [
        { id: 'sign_entry', title: '父亲登录待签办件并预览申请表 PDF', status: 'skip' },
        { id: 'sign_finish', title: '完成手写签章并确认流转至受理', status: 'skip' },
      ]
    : env === 'production'
      ? [{ id: 'prod_trim', title: '生产环境强制 --trim 护栏：命中首个保存接口即止步', status: 'pending' }]
      : [
          { id: 'sign_entry', title: '父亲登录待签办件并预览申请表 PDF', status: 'pending' },
          { id: 'sign_finish', title: '完成手写签章并确认流转至受理', status: 'pending' },
        ];

  return [
    {
      key: 'father_auth',
      title: '父亲填报',
      status: fatherAuthEnabled ? 'pending' : 'skip',
      ...(fatherAuthEnabled ? {} : { summary: '未启用，已跳过' }),
      steps: fatherAuthSteps,
    },
    {
      key: 'mother_submit',
      title: '母亲填报',
      status: motherSubmitEnabled ? 'pending' : 'skip',
      ...(motherSubmitEnabled ? {} : { summary: '未启用，已跳过' }),
      steps: motherSubmitSteps,
    },
    {
      key: 'father_sign',
      title: '父亲签章',
      status: fatherSignEnabled ? 'pending' : 'skip',
      ...(fatherSignEnabled ? {} : { summary: '未启用，已跳过' }),
      steps: fatherSignSteps,
    },
  ];
}

function parseJsonSafe(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

type TraceRecorder = (input: Omit<BirthE2eApiTrace, 'id' | 'runId' | 'seq'>) => void;

async function createSsoSession(
  env: LoginEnv,
  userId: string,
  fetcher: Fetcher,
  signal?: AbortSignal,
  onTrace?: TraceRecorder,
  getStage?: () => BirthE2eStageKey | 'other',
) {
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
      const method = init.method || 'GET';
      const url = `${origin}${path}`;
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        Origin: origin,
        Referer: origin + EXPLAIN_PATHS[env],
        ...(init.headers || {}),
      };
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;
      let bodyText = '';
      if (init.body !== undefined) {
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        bodyText = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
      }
      const startAt = Date.now();
      try {
        const res = await fetcher(url, {
          method,
          headers,
          ...(init.body !== undefined ? { body: bodyText } : {}),
          signal: timeoutSignal(),
          redirect: 'manual',
        });
        const text = await res.text();
        const json = parseJsonSafe(text);
        const durationMs = Date.now() - startAt;
        const bizBad = Boolean(
          json &&
            ((json.errorCode !== undefined && json.errorCode !== 0 && json.errorCode !== '0' && json.errorCode !== 200) ||
              (json.result !== undefined && json.result !== 0 && json.result !== '0' && json.result !== 1)),
        );
        onTrace?.({
          ts: startAt,
          stage: getStage ? getStage() : 'other',
          method,
          url,
          path: toShortApiPath(url),
          status: res.status,
          ok: res.status >= 200 && res.status < 400 && !bizBad,
          durationMs,
          reqHeaders: { ...headers },
          reqBody: bodyText,
          resHeaders: headersToObject(res.headers),
          resBody: text,
          isSaveBornData: path.includes('saveBornData'),
        });
        return { status: res.status, text, json };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        onTrace?.({
          ts: startAt,
          stage: getStage ? getStage() : 'other',
          method,
          url,
          path: toShortApiPath(url),
          status: 0,
          ok: false,
          durationMs: Date.now() - startAt,
          reqHeaders: { ...headers },
          reqBody: bodyText,
          resHeaders: {},
          resBody: '',
          errorText: msg,
          isSaveBornData: path.includes('saveBornData'),
        });
        throw err;
      }
    },
  };
}

function diagnoseFailure(errorText: string, env: LoginEnv): BirthE2eDiagnosis {
  if (/请勿重复提交|在办/.test(errorText)) {
    return {
      title: '命中重复提交拦截',
      detail: errorText,
      suggestion:
        env === 'test'
          ? '可在「系统配置」中点击「手动撤件 (deleteBron)」清理在办数据后重试，或确认已开启测试环境自动撤件。'
          : '生产环境禁止自动撤件，请更换其他验证账号或确认当前账号无在办记录。',
      level: 'error',
    };
  }
  if (/缺少必填|MISSING_FILL_DATA/.test(errorText)) {
    return {
      title: '验证账号信息不完整',
      detail: errorText,
      suggestion: '返回首页点击该验证账号卡片右上角的编辑图标，补全缺失字段后再重新运行。',
      level: 'warning',
    };
  }
  if (/材料上传图片|材料图片/.test(errorText)) {
    return {
      title: '未配置材料上传图片',
      detail: errorText,
      suggestion: '打开右上角「系统配置」，在「材料上传图片」中上传一张图片或填写本机图片路径后重试。',
      level: 'warning',
    };
  }
  if (/Chrome|Edge|浏览器/.test(errorText)) {
    return {
      title: '未找到本机浏览器可执行文件',
      detail: errorText,
      suggestion: '请确认已安装 Google Chrome，或在右上角「系统配置」中手动填写 Chrome 可执行文件路径。',
      level: 'warning',
    };
  }
  if (/allowProdSubmit|生产环境.*安全闸/.test(errorText)) {
    return {
      title: '生产环境写入安全闸已拦截',
      detail: errorText,
      suggestion: '为防止误造生产办件，默认禁止生产真实提交。如确需执行，请在「系统配置」中显式开启「允许生产环境真实提交」。',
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
    title: '全流程测试执行异常',
    detail: errorText,
    suggestion: '可切换到「接口明细」排查完整原始出入参，或核对右侧定格画面中的校验提示。',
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
  let activeSession: BrowserRunSession | null = null;
  const screenFrames = new Map<string, Buffer>();
  const frameSubscribers = new Map<string, Set<(frame: Buffer | null) => void>>();
  const runSubscribers = new Map<string, Set<(run: BirthE2eRun) => void>>();
  const domProbes = new Map<string, FormDomProbe>();

  const notifyRun = (run: BirthE2eRun) => {
    const subs = runSubscribers.get(run.id);
    if (!subs) return;
    for (const cb of subs) {
      try {
        cb(run);
      } catch {
        // ignore subscriber error
      }
    }
  };

  const persistRun = (run: BirthE2eRun) => {
    options.store.saveBirthE2eRun(run);
    notifyRun(run);
  };

  const makeTraceRecorder = (run: BirthE2eRun): TraceRecorder => {
    let seq = 0;
    return input => {
      if (!isTraceableBusinessApiUrl(input.url)) return;
      seq += 1;
      const trace: BirthE2eApiTrace = {
        id: randomUUID(),
        runId: run.id,
        seq,
        ...input,
      };
      try {
        options.store.addBirthE2eTrace(trace);
        run.traceCount = seq;
        notifyRun(run);
      } catch {
        // ignore if run was deleted concurrently
      }
    };
  };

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

  const PAGE_TO_FATHER_STEP: Record<string, string> = {
    explain: 'father_login',
    accredit: 'father_accredit',
    'father-auth-view': 'father_revoke',
    'father-auth-material': 'father_material',
    'father-auth-form': 'father_form',
    success: 'father_form',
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

  const syncFatherStepFromPage = (
    run: BirthE2eRun,
    pageId: string,
    action: string,
    tracker: { visited: Set<string>; startedAt: Map<string, number>; maxIdx: number },
  ) => {
    const targetStepId = PAGE_TO_FATHER_STEP[pageId];
    if (!targetStepId) return;
    const st = run.stages.find(s => s.key === 'father_auth');
    if (!st) return;
    const targetIdx = st.steps.findIndex(s => s.id === targetStepId);
    if (targetIdx < 0) return;

    const now = Date.now();
    // 撤回后会短暂回到 explain / accredit 重进流程，不回退已完成步骤状态
    if (targetIdx < tracker.maxIdx) {
      const currentStep = st.steps[tracker.maxIdx];
      if (currentStep) currentStep.detail = action;
      persistRun(run);
      return;
    }

    tracker.maxIdx = targetIdx;
    tracker.visited.add(targetStepId);
    if (!tracker.startedAt.has(targetStepId)) {
      tracker.startedAt.set(targetStepId, now);
    }

    st.steps.forEach((step, idx) => {
      if (idx < targetIdx) {
        if (tracker.visited.has(step.id)) {
          if (step.status !== 'pass') {
            step.status = 'pass';
            const started = tracker.startedAt.get(step.id);
            if (started && step.durationMs == null) step.durationMs = now - started;
          }
        } else {
          step.status = 'skip';
          step.detail = step.id === 'father_revoke' ? '无已有授权记录，已跳过' : '本次流程未涉及，自动跳过';
        }
      } else if (idx === targetIdx) {
        step.status = 'running';
        step.detail = action;
      } else {
        step.status = 'pending';
        step.detail = undefined;
      }
    });
    persistRun(run);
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
    persistRun(run);
  };

  const recordFrame = (run: BirthE2eRun, info: StateMachineProgress, stageKey?: BirthE2eStageKey) => {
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
    persistRun(run);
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
    persistRun(run);
  };

  const updateStage = (
    run: BirthE2eRun,
    key: BirthE2eStageKey,
    patch: Partial<Pick<BirthE2eStage, 'status' | 'summary' | 'durationMs'>>,
  ) => {
    const st = run.stages.find(s => s.key === key);
    if (!st) return;
    Object.assign(st, patch);
    persistRun(run);
  };

  const updateSubStep = (
    run: BirthE2eRun,
    stageKey: BirthE2eStageKey,
    stepId: string,
    patch: Partial<Pick<BirthE2eSubStep, 'status' | 'detail' | 'durationMs'>>,
  ) => {
    const st = run.stages.find(s => s.key === stageKey);
    const sub = st?.steps.find(s => s.id === stepId);
    if (!sub) return;
    Object.assign(sub, patch);
    persistRun(run);
  };

  async function runSampleFlow(run: BirthE2eRun, pair: BirthE2ePair, signal: AbortSignal) {
    const recordTrace = makeTraceRecorder(run);
    const origin = ORIGINS[run.env];
    const enabled = new Set<BirthE2eModuleKey>(run.enabledStages ?? ALL_BIRTH_E2E_MODULES);
    const sampleApplyNo = `L310115${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${String(Math.floor(1000 + Math.random() * 8999))}`;
    const sampleGjbm = String(Date.now());

    if (enabled.has('father_auth')) {
      const tAuth = Date.now();
      updateStage(run, 'father_auth', { status: 'running', summary: '正在执行父亲填报…' });
      const fatherStage = run.stages.find(s => s.key === 'father_auth');
      for (const step of fatherStage?.steps || []) {
        if (step.id === 'father_revoke') {
          updateSubStep(run, 'father_auth', step.id, { status: 'skip', durationMs: 0, detail: '无已有授权记录，已跳过' });
          continue;
        }
        updateSubStep(run, 'father_auth', step.id, { status: 'running' });
        pushLog(run, 'info', `[样例模式] 父亲 ${pair.fatherName} · ${step.title}`, 'father_auth');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'father_auth', step.id, { status: 'pass', durationMs: 180, detail: `${step.title}完成` });
      }
      recordTrace({
        ts: Date.now(),
        stage: 'father_auth',
        method: 'GET',
        url: `${origin}/smzy/onething-born-sh/api/v1/born/father/authorization/record`,
        path: '/api/v1/born/father/authorization/record',
        status: 200,
        ok: true,
        durationMs: 180,
        reqHeaders: { Accept: 'application/json' },
        reqBody: '',
        resHeaders: { 'Content-Type': 'application/json' },
        resBody: JSON.stringify({ errorCode: 0, result: 0, data: null }),
      });
      updateStage(run, 'father_auth', { status: 'pass', durationMs: Date.now() - tAuth, summary: '父亲填报完成' });
    }

    if (enabled.has('mother_submit')) {
      const tSub = Date.now();
      updateStage(run, 'mother_submit', { status: 'running', summary: '正在执行母亲填报…' });
      const motherStage = run.stages.find(s => s.key === 'mother_submit');
      for (const step of motherStage?.steps || []) {
        updateSubStep(run, 'mother_submit', step.id, { status: 'running' });
        pushLog(run, 'info', `[样例模式] ${step.title}`, 'mother_submit');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'mother_submit', step.id, {
          status: 'pass',
          durationMs: 220,
          detail: step.id === 'ui_submit' ? `生成办件编码 ${sampleApplyNo}` : '校验通过',
        });
      }
      recordTrace({
        ts: Date.now(),
        stage: 'mother_submit',
        method: 'POST',
        url: `${origin}${ENDPOINTS.saveBornDataV1}`,
        path: ENDPOINTS.saveBornDataV1,
        status: 200,
        ok: true,
        durationMs: 520,
        reqHeaders: { 'Content-Type': 'application/json' },
        reqBody: JSON.stringify({ gjbm: sampleGjbm, motherName: pair.motherName, fatherName: pair.fatherName }),
        resHeaders: { 'Content-Type': 'application/json' },
        resBody: JSON.stringify({ errorCode: 0, result: 0, message: '提交成功', data: { applyNo: sampleApplyNo } }),
        isSaveBornData: true,
      });
      run.gjbm = sampleGjbm;
      run.applyNo = sampleApplyNo;
      updateStage(run, 'mother_submit', { status: 'pass', durationMs: Date.now() - tSub, summary: `已生成办件 ${sampleApplyNo}` });
    }

    if (enabled.has('father_sign')) {
      const tSign = Date.now();
      updateStage(run, 'father_sign', { status: 'running', summary: '正在执行父亲签章…' });
      const signStage = run.stages.find(s => s.key === 'father_sign');
      for (const step of signStage?.steps || []) {
        updateSubStep(run, 'father_sign', step.id, { status: 'running' });
        pushLog(run, 'info', `[样例模式] ${step.title}`, 'father_sign');
        await sleep(stepDelayMs, signal);
        updateSubStep(run, 'father_sign', step.id, {
          status: run.env === 'production' ? 'skip' : 'pass',
          durationMs: 220,
          detail: run.env === 'production' ? '已命中生产 --trim 护栏安全止步' : 'PDF 预览与手写签章已完成',
        });
      }
      updateStage(run, 'father_sign', {
        status: run.env === 'production' ? 'skip' : 'pass',
        durationMs: Date.now() - tSign,
        summary: run.env === 'production' ? '生产护栏安全止步' : '父亲签章完成，办件已进入受理流转',
      });
    }

    run.diagnosis = {
      title: '全流程测试通过（样例模式）',
      detail: run.applyNo
        ? `已生成办件 ${run.applyNo}，可直接跳转「办件查询」「办件比对」「模拟办结」或查看全量「接口明细」。`
        : '所选验证模块已全部执行通过（样例模式）。',
      suggestion: '切换到真实接口模式后将直接驱动本机浏览器执行。',
      level: 'success',
    };
  }

  async function runBuiltinChromeFlow(
    run: BirthE2eRun,
    pair: BirthE2ePair,
    config: BirthE2eConfig,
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
    const recordTrace = makeTraceRecorder(run);
    const enabled = new Set<BirthE2eModuleKey>(run.enabledStages ?? ALL_BIRTH_E2E_MODULES);
    let currentStage: BirthE2eStageKey = (run.enabledStages?.[0] ?? 'father_auth');
    let saveHit = false;

    pushLog(run, 'info', `复用本机浏览器（Playwright 常驻池）：${chromePath} (${opts.headed ? '有头观察' : '无头 + 实时预览屏'})`, currentStage);

    const session = await acquireBrowserSession({ env: run.env, headed: opts.headed, customChromePath: customExe });
    let failedKeepOpen = false;
    let stopScreencast: (() => Promise<void>) | null = null;
    const recentApis: Array<{ url: string; status: number; at: number }> = [];

    // 全周期挂载 Playwright 接口监听：100% 原始记录，不截断、不脱敏
    const reqMetaMap = new Map<Request, { startedAt: number; stage: BirthE2eStageKey }>();
    const onPageReq = (req: Request) => {
      if (isApiTrafficUrl(req.url(), req.resourceType())) {
        reqMetaMap.set(req, { startedAt: Date.now(), stage: currentStage });
      }
    };
    const onPageResp = (resp: PwResponse) => {
      const req = resp.request();
      const url = resp.url();
      if (!isApiTrafficUrl(url, req.resourceType())) return;
      const meta = reqMetaMap.get(req);
      const startedAt = meta?.startedAt ?? Date.now();
      const stage = meta?.stage ?? currentStage;
      reqMetaMap.delete(req);
      const status = resp.status();
      const elapsedMs = Date.now() - startedAt;
      const shortPath = toShortApiPath(url);
      const isSave = url.includes('saveBornData');

      recentApis.push({ url: url.slice(0, 180), status, at: Date.now() });
      if (recentApis.length > 20) recentApis.shift();

      if (isSave && status === 200) {
        saveHit = true;
        pushLog(run, 'info', '捕获到 saveBornData HTTP 200 响应', stage);
      }

      const resHeaders = resp.headers();
      const ct = resHeaders['content-type'] || '';
      const isBinary = BINARY_MIME_RE.test(ct);

      void (async () => {
        let reqHeaders: Record<string, string> = {};
        try {
          reqHeaders = await req.allHeaders();
        } catch {
          reqHeaders = req.headers();
        }
        const reqBody = req.postData() ?? '';
        let resBody = '';
        if (isBinary) {
          try {
            const buf = await resp.body();
            resBody = `[binary content: ${ct}, ${buf.length} bytes]`;
          } catch {
            resBody = `[binary content: ${ct}]`;
          }
        } else {
          try {
            resBody = await resp.text();
          } catch {
            resBody = '';
          }
        }

        const parsedRes = !isBinary && resBody ? parseJsonSafe(resBody) : null;
        const bizBad = Boolean(
          parsedRes &&
            ((parsedRes.errorCode !== undefined &&
              parsedRes.errorCode !== 0 &&
              parsedRes.errorCode !== '0' &&
              parsedRes.errorCode !== 200) ||
              (parsedRes.result !== undefined && parsedRes.result !== 0 && parsedRes.result !== '0' && parsedRes.result !== 1)),
        );

        recordTrace({
          ts: startedAt,
          stage,
          method: req.method(),
          url,
          path: shortPath,
          status,
          ok: status >= 200 && status < 400 && !bizBad,
          durationMs: elapsedMs,
          reqHeaders,
          reqBody,
          resHeaders,
          resBody,
          isSaveBornData: isSave,
        });

        const logPreview = isBinary ? resBody : resBody.replace(/\s+/g, ' ').trim().slice(0, 320);
        const lvl = status >= 400 || bizBad ? 'warn' : 'info';
        pushLog(run, lvl, `[API] ${req.method()} ${shortPath} -> ${status} (${elapsedMs}ms) ${logPreview ? `body=${logPreview}` : ''}`.trim(), stage);
      })();
    };
    const onPageFail = (req: Request) => {
      const meta = reqMetaMap.get(req);
      if (!meta) return;
      reqMetaMap.delete(req);
      const elapsedMs = Date.now() - meta.startedAt;
      const errText = req.failure()?.errorText || 'network failed';
      const url = req.url();
      const shortPath = toShortApiPath(url);
      recordTrace({
        ts: meta.startedAt,
        stage: meta.stage,
        method: req.method(),
        url,
        path: shortPath,
        status: 0,
        ok: false,
        durationMs: elapsedMs,
        reqHeaders: req.headers(),
        reqBody: req.postData() ?? '',
        resHeaders: {},
        resBody: '',
        errorText: errText,
        isSaveBornData: url.includes('saveBornData'),
      });
      pushLog(run, 'warn', `[API FAIL] ${req.method()} ${shortPath} (${elapsedMs}ms) ${errText}`, meta.stage);
    };

    session.page.on('request', onPageReq);
    session.page.on('response', onPageResp);
    session.page.on('requestfailed', onPageFail);

    try {
      activeSession = session;
      stopScreencast = await session.startScreencast(buf => {
        pushLiveFrame(run.id, buf);
      });

      // Stage 1: 父亲填报
      if (enabled.has('father_auth')) {
        currentStage = 'father_auth';
        const tAuth = Date.now();
        updateStage(run, 'father_auth', { status: 'running', summary: `正在登录父亲账号 ${fatherClean}…` });
        updateSubStep(run, 'father_auth', 'father_login', { status: 'running', detail: `正在登录父亲账号 ${fatherClean}…` });

        const fatherTracker = {
          visited: new Set<string>(['father_login']),
          startedAt: new Map<string, number>([['father_login', Date.now()]]),
          maxIdx: 0,
        };

        await session.loginWithUserId(origin, pair.fatherUserId.trim(), signal);
        const loginFrame = await session.captureJpeg();
        recordFrame(run, { pageId: 'explain', pageTitle: '父亲登录成功', action: `父亲 ${fatherClean} 已登录`, frame: loginFrame }, 'father_auth');

        await runFatherAuthStateMachine({
          session,
          env: run.env,
          explainUrl,
          pair,
          materialImagePath: config.materialImagePath,
          signal,
          onProgress: info => {
            recordFrame(run, info, 'father_auth');
            syncFatherStepFromPage(run, info.pageId, info.action, fatherTracker);
          },
          onLog: (level, msg) => pushLog(run, level, msg, 'father_auth'),
        });

        const now = Date.now();
        const fatherStage = run.stages.find(s => s.key === 'father_auth');
        if (fatherStage) {
          for (const step of fatherStage.steps) {
            if (step.status === 'running') {
              step.status = 'pass';
              const started = fatherTracker.startedAt.get(step.id);
              if (started && step.durationMs == null) step.durationMs = now - started;
            } else if (step.status === 'pending') {
              step.status = 'skip';
              step.detail = run.env === 'production' ? '生产环境保留既有授权，已跳过' : '本次流程未涉及，自动跳过';
            }
          }
        }
        updateStage(run, 'father_auth', { status: 'pass', durationMs: Date.now() - tAuth, summary: '父亲填报完成' });
        await sleep(350, signal);
      }

      // Stage 2: 母亲填报
      if (enabled.has('mother_submit')) {
        currentStage = 'mother_submit';
        const tSub = Date.now();
        updateStage(run, 'mother_submit', { status: 'running', summary: `正在登录母亲账号 ${motherClean}…` });
        updateSubStep(run, 'mother_submit', 'mother_prep', { status: 'running', detail: `正在登录母亲账号 ${motherClean}…` });

        const sso = await createSsoSession(run.env, pair.motherUserId, fetcher, signal, recordTrace, () => currentStage);
        if (run.env === 'test' && config.autoResetInTest) {
          const resetRes = await sso.request(ENDPOINTS.deleteBron, { method: 'GET' });
          pushLog(run, 'info', `测试环境运行前静默撤件 deleteBron HTTP ${resetRes.status}`, 'mother_submit');
        }

        await session.loginWithUserId(origin, pair.motherUserId, signal);
        const stepStartedAt = new Map<string, number>([['mother_prep', Date.now()]]);
        const visitedSteps = new Set<string>(['mother_prep']);

        await runMotherFormStateMachine({
          session,
          env: run.env,
          explainUrl,
          pair,
          selectedMatters: run.selectedMatters,
          materialImagePath: config.materialImagePath,
          signal,
          isSaveHit: () => saveHit,
          onProgress: info => {
            recordFrame(run, info, 'mother_submit');
            syncMotherStepFromPage(run, info.pageId, info.action, visitedSteps, stepStartedAt);
          },
          onLog: (level, msg) => pushLog(run, level, msg, 'mother_submit'),
        });

        // 回查新生办件编码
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

      // Stage 3: 父亲签章
      if (enabled.has('father_sign')) {
        currentStage = 'father_sign';
        const tSign = Date.now();
        if (run.env === 'production') {
          updateStage(run, 'father_sign', { status: 'skip', summary: '生产环境护栏跳过签章落库' });
          updateSubStep(run, 'father_sign', 'prod_trim', { status: 'skip', detail: '已按 --trim 安全止步' });
        } else {
          updateStage(run, 'father_sign', { status: 'running', summary: '正在执行父亲签章…' });
          updateSubStep(run, 'father_sign', 'sign_entry', { status: 'running', detail: `正在登录父亲账号 ${fatherClean}…` });
          await session.loginWithUserId(origin, pair.fatherUserId.trim(), signal);
          await runFatherSignStateMachine({
            session,
            explainUrl,
            fatherName: pair.fatherName,
            signal,
            onProgress: info => {
              recordFrame(run, info, 'father_sign');
              updateSubStep(run, 'father_sign', 'sign_entry', { detail: `${info.pageTitle}：${info.action}` });
            },
            onLog: (level, msg) => pushLog(run, level, msg, 'father_sign'),
          });
          updateSubStep(run, 'father_sign', 'sign_entry', { status: 'pass', detail: '已进入待签列表并预览' });
          updateSubStep(run, 'father_sign', 'sign_finish', { status: 'pass', durationMs: Date.now() - tSign, detail: '父亲签章闭环完成' });
          updateStage(run, 'father_sign', { status: 'pass', durationMs: Date.now() - tSign, summary: '父亲签章完成' });
        }
      }

      run.diagnosis = {
        title: '全流程测试执行完成',
        detail: run.applyNo ? `已完成所选模块验证，办件编码 ${run.applyNo}。` : '已完成所选模块验证，可在右侧预览屏核对最终页面。',
        suggestion: '可直接查看「接口明细」核对完整出入参，或跳转「办件查询」「办件比对」「模拟办结」继续验证。',
        level: 'success',
      };
    } catch (err) {
      try {
        const probe = await inspectFormDom(session.page);
        probe.recentApis = recentApis.slice(-10);
        domProbes.set(run.id, probe);
      } catch {
        // ignore probe error
      }
      const failFrame = await session.captureJpeg();
      if (failFrame) {
        recordFrame(run, { pageId: run.currentPageId || 'error', pageTitle: run.currentPageTitle || '异常现场', action: '已定格异常瞬间画面', frame: failFrame });
      }
      if (opts.pauseOnFail && opts.headed) {
        failedKeepOpen = true;
        pushLog(run, 'warn', '已开启失败保留现场，本机 Chrome 窗口将保持打开以便人工排查');
      }
      throw err;
    } finally {
      session.page.off('request', onPageReq);
      session.page.off('response', onPageResp);
      session.page.off('requestfailed', onPageFail);
      if (stopScreencast) await stopScreencast();
      activeSession = null;
      closeFrameStream(run.id);
      await session.close({ keepOpen: failedKeepOpen });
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
    subscribeRun(id: string, cb: (run: BirthE2eRun) => void): () => void {
      let set = runSubscribers.get(id);
      if (!set) {
        set = new Set();
        runSubscribers.set(id, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set && set.size === 0) runSubscribers.delete(id);
      };
    },
    async interact(id: string, action: BrowserInteractInput): Promise<void> {
      if (!activeSession || activeRun?.id !== id || activeRun?.status !== 'running') {
        throw new AppError('NOT_RUNNING', '当前任务未在浏览器运行中，无法进行画面交互', 409);
      }
      await activeSession.interact(action);
    },
    async getDomProbe(id: string): Promise<FormDomProbe> {
      if (activeSession && activeRun?.id === id && activeRun?.status === 'running') {
        const probe = await inspectFormDom(activeSession.page);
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
        if (!pair) throw new AppError('NOT_FOUND', '未找到对应的验证账号', 404);
        userId = pair.motherUserId;
      }
      if (!userId) throw new AppError('VALIDATION_ERROR', '请先选择验证账号或提供母亲 userId', 400);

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
      if (!pair) throw new AppError('NOT_FOUND', '所选验证账号不存在，请先创建或重新选择', 404);

      const enabledStages = normalizeBirthE2eEnabledStages(input.enabledStages);
      const hasMotherSubmit = enabledStages.includes('mother_submit');
      const selectedMatters = hasMotherSubmit
        ? normalizeBirthE2eSelectedMatters(pair.motherHukou, input.selectedMatters)
        : undefined;

      if (options.mode === 'live') {
        const missing = getMissingBirthE2eRequirements(pair, enabledStages, selectedMatters);
        if (missing.length > 0) {
          throw new AppError(
            'MISSING_FILL_DATA',
            `验证账号「${pair.name}」缺少必填项：${missing.join('、')}，请先补全后再启动`,
            400,
          );
        }
      }

      const config = options.store.getBirthE2eConfig();
      const headed = input.headed ?? config.headed;
      const pauseOnFail = input.pauseOnFail ?? config.pauseOnFail;
      const sendMail = input.sendMail ?? config.sendMail;

      const run: BirthE2eRun = {
        id: randomUUID(),
        env: input.env,
        mode: 'ui',
        pairId: pair.id,
        pairName: pair.name,
        motherName: pair.motherName,
        motherUserId: pair.motherUserId,
        fatherName: pair.fatherName,
        motherHukou: pair.motherHukou,
        enabledStages,
        selectedMatters,
        status: 'running',
        applyNo: '',
        gjbm: '',
        startedAt: Date.now(),
        failSummary: '',
        traceCount: 0,
        stages: makeInitialStages(input.env, enabledStages, selectedMatters),
        logs: [],
      };

      activeRun = run;
      activeAbort = new AbortController();
      const signal = activeAbort.signal;
      persistRun(run);

      void (async () => {
        try {
          if (options.mode === 'sample') {
            await runSampleFlow(run, pair, signal);
          } else {
            await runBuiltinChromeFlow(run, pair, config, { headed, pauseOnFail, sendMail }, signal);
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
            : diagnoseFailure(message, run.env);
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
          persistRun(run);
          if (activeRun?.id === run.id) {
            activeAbort = null;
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
      if (activeSession) {
        const s = activeSession;
        activeSession = null;
        void s.close().catch(() => {});
      }
      return { stopped: true, runId };
    },
  };
}

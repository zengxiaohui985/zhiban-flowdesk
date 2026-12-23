import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page, type Request, type Response } from 'playwright-core';
import type { LoginEnv } from '@zhiban/contracts';
import { IPHONE17_UA, VIEWPORT, isApiTrafficUrl, toShortApiPath } from './rules.ts';

const CHROME_CANDIDATES_MAC = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/Chromium',
  '/Applications/Arc.app/Contents/MacOS/Arc',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];

const CHROME_CANDIDATES_WIN = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

const CHROME_CANDIDATES_LINUX = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
];

export function resolveLocalChromePath(customPath?: string): string {
  const candidates: string[] = [];
  if (customPath?.trim()) candidates.push(customPath.trim());
  if (process.env.CHROME_PATH?.trim()) candidates.push(process.env.CHROME_PATH.trim());
  if (process.platform === 'darwin') candidates.push(...CHROME_CANDIDATES_MAC);
  else if (process.platform === 'win32') candidates.push(...CHROME_CANDIDATES_WIN);
  else candidates.push(...CHROME_CANDIDATES_LINUX);

  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  throw new Error(
    '未在本机找到 Chrome / Edge 浏览器（已检查常见安装目录）。请安装 Google Chrome 或在高级配置中指定可执行文件路径。',
  );
}

export async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal.aborted) throw new Error('任务已手动终止');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('任务已手动终止'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function waitUntil<T>(
  predicate: () => Promise<T | false | null | undefined>,
  options: { signal: AbortSignal; timeoutMs: number; intervalMs?: number },
): Promise<T | null> {
  const { signal, timeoutMs, intervalMs = 150 } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = await predicate();
    if (hit) return hit;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepWithAbort(Math.min(intervalMs, remaining), signal);
  }
  return null;
}

export type BrowserInteractInput = {
  type: 'click' | 'scroll' | 'text' | 'key';
  x?: number;
  y?: number;
  deltaY?: number;
  text?: string;
  key?: string;
};

export type FailedBusinessApi = {
  method: string;
  path: string;
  status: number;
  at: number;
};

export type BrowserRunSession = {
  page: Page;
  context: BrowserContext;
  cdp: CDPSession;
  captureJpeg: () => Promise<Buffer | null>;
  startScreencast: (onFrame: (jpeg: Buffer) => void) => Promise<() => Promise<void>>;
  interact: (input: BrowserInteractInput) => Promise<void>;
  touchTap: (x: number, y: number, signal: AbortSignal) => Promise<void>;
  navigateAndWait: (url: string, signal: AbortSignal, waitMs?: number) => Promise<void>;
  loginWithUserId: (origin: string, userId: string, signal: AbortSignal) => Promise<void>;
  runActionAndWaitForApis: <T>(options: {
    signal: AbortSignal;
    trigger: () => Promise<T>;
    urlPatterns?: string[];
    maxWaitMs: number;
    settleMs?: number;
    noApiGraceMs?: number;
  }) => Promise<{ result: T; seenCount: number; elapsedMs: number }>;
  waitForBusinessApisIdle: (options: {
    signal: AbortSignal;
    settleMs?: number;
    maxWaitMs?: number;
    waitLoadingToast?: boolean;
  }) => Promise<{ waitedMs: number; drainedCount: number }>;
  getRecentFailedApis: (sinceMs?: number) => FailedBusinessApi[];
  close: (opts?: { keepOpen?: boolean }) => Promise<void>;
};

let pooledBrowser: Browser | null = null;
let pooledKey = '';

async function ensurePooledBrowser(options: {
  env: LoginEnv;
  headed: boolean;
  customChromePath?: string;
}): Promise<Browser> {
  const executablePath = resolveLocalChromePath(options.customChromePath);
  const key = `${options.headed ? 'headed' : 'headless'}::${executablePath}`;
  if (pooledBrowser && pooledBrowser.isConnected() && pooledKey === key) {
    return pooledBrowser;
  }
  if (pooledBrowser) {
    try {
      await pooledBrowser.close();
    } catch {
      // ignore
    }
    pooledBrowser = null;
  }
  const args = [
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=430,920',
    '--disable-blink-features=AutomationControlled',
  ];
  pooledBrowser = await chromium.launch({
    executablePath,
    headless: !options.headed,
    args,
  });
  pooledKey = key;
  pooledBrowser.once('disconnected', () => {
    if (pooledKey === key) {
      pooledBrowser = null;
      pooledKey = '';
    }
  });
  return pooledBrowser;
}

process.once('beforeExit', () => {
  if (pooledBrowser) {
    void pooledBrowser.close().catch(() => {});
    pooledBrowser = null;
  }
});

export async function acquireBrowserSession(options: {
  env: LoginEnv;
  headed: boolean;
  customChromePath?: string;
}): Promise<BrowserRunSession> {
  const browser = await ensurePooledBrowser(options);
  const context = await browser.newContext({
    viewport: { width: VIEWPORT.width, height: VIEWPORT.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: IPHONE17_UA,
    ignoreHTTPSErrors: options.env === 'test',
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  // 会话级在途业务接口追踪：捕获跨动作/级联链式触发的异步接口（如 jsLinkage -> area/query）
  const sessionInFlight = new Set<Request>();
  const sessionFailedApis: FailedBusinessApi[] = [];
  let sessionLastApiDoneAt = Date.now();
  const recordFailedApi = (method: string, url: string, status: number) => {
    sessionFailedApis.push({
      method: method.toUpperCase(),
      path: toShortApiPath(url),
      status,
      at: Date.now(),
    });
    if (sessionFailedApis.length > 15) {
      sessionFailedApis.splice(0, sessionFailedApis.length - 15);
    }
  };
  const onSessionReq = (req: Request) => {
    if (isApiTrafficUrl(req.url(), req.resourceType())) {
      sessionInFlight.add(req);
    }
  };
  const onSessionResp = (resp: Response) => {
    const req = resp.request();
    if (!isApiTrafficUrl(resp.url(), req.resourceType())) return;
    if (resp.status() >= 400) {
      recordFailedApi(req.method(), resp.url(), resp.status());
    }
  };
  const onSessionDone = (req: Request) => {
    if (sessionInFlight.delete(req)) {
      sessionLastApiDoneAt = Date.now();
    }
  };
  const onSessionFailed = (req: Request) => {
    if (sessionInFlight.delete(req)) {
      sessionLastApiDoneAt = Date.now();
      recordFailedApi(req.method(), req.url(), 0);
    }
  };
  page.on('request', onSessionReq);
  page.on('response', onSessionResp);
  page.on('requestfinished', onSessionDone);
  page.on('requestfailed', onSessionFailed);

  const captureJpeg = async (): Promise<Buffer | null> => {
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 68 });
      return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    } catch {
      return null;
    }
  };

  const startScreencast = async (onFrame: (jpeg: Buffer) => void): Promise<() => Promise<void>> => {
    let stopped = false;
    const handler = (params: { data?: string; sessionId?: number }) => {
      if (typeof params.sessionId === 'number' && !stopped) {
        void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      }
      if (params.data && !stopped) {
        try {
          onFrame(Buffer.from(params.data, 'base64'));
        } catch {
          // ignore
        }
      }
    };
    cdp.on('Page.screencastFrame', handler);
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 68,
      maxWidth: VIEWPORT.width,
      maxHeight: VIEWPORT.height,
      everyNthFrame: 1,
    });
    return async () => {
      stopped = true;
      cdp.off('Page.screencastFrame', handler);
      try {
        await cdp.send('Page.stopScreencast');
      } catch {
        // ignore
      }
    };
  };

  const interact = async (input: BrowserInteractInput): Promise<void> => {
    const x = Math.max(0, Math.min(VIEWPORT.width, Math.round(input.x ?? VIEWPORT.width / 2)));
    const y = Math.max(0, Math.min(VIEWPORT.height, Math.round(input.y ?? VIEWPORT.height / 2)));
    if (input.type === 'click') {
      await page.mouse.click(x, y);
      return;
    }
    if (input.type === 'scroll') {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, Math.round(input.deltaY ?? 240));
      return;
    }
    if (input.type === 'text' && input.text) {
      await page.keyboard.insertText(input.text);
      return;
    }
    if (input.type === 'key' && input.key) {
      await page.keyboard.press(input.key);
    }
  };

  const touchTap = async (x: number, y: number, signal: AbortSignal): Promise<void> => {
    if (signal.aborted) throw new Error('任务已手动终止');
    const tx = Math.max(0, Math.min(VIEWPORT.width, Math.round(x)));
    const ty = Math.max(0, Math.min(VIEWPORT.height, Math.round(y)));
    await page.touchscreen.tap(tx, ty);
  };

  const hasVisibleLoadingToast = async (): Promise<boolean> => {
    try {
      return await page.evaluate(() => {
        const isVis = (el: Element | null): el is HTMLElement => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
        };
        return Array.from(document.querySelectorAll('.van-toast--loading')).some(isVis);
      });
    } catch {
      return false;
    }
  };

  const waitForBusinessApisIdle = async (opts: {
    signal: AbortSignal;
    settleMs?: number;
    maxWaitMs?: number;
    waitLoadingToast?: boolean;
  }): Promise<{ waitedMs: number; drainedCount: number }> => {
    const { signal, settleMs = 450, maxWaitMs = 10_000, waitLoadingToast = true } = opts;
    const startAt = Date.now();
    let drainedCount = 0;
    const initialSize = sessionInFlight.size;

    // 即使当前 sessionInFlight 为 0，只要距离上一个接口结束还不足 settleMs，
    // 或者页面仍在显示加载 Toast，就必须继续等待，避免 Vue watcher 链式级联接口被抢跑。
    const isAlreadySettled =
      sessionInFlight.size === 0 &&
      Date.now() - sessionLastApiDoneAt >= settleMs &&
      (!waitLoadingToast || !(await hasVisibleLoadingToast()));
    if (isAlreadySettled) {
      return { waitedMs: 0, drainedCount: 0 };
    }

    while (Date.now() - startAt < maxWaitMs) {
      await sleepWithAbort(100, signal);
      if (sessionInFlight.size === 0 && Date.now() - sessionLastApiDoneAt >= settleMs) {
        if (!waitLoadingToast || !(await hasVisibleLoadingToast())) {
          drainedCount = Math.max(initialSize, 1);
          break;
        }
      }
    }
    return { waitedMs: Date.now() - startAt, drainedCount };
  };

  const navigateAndWait = async (url: string, signal: AbortSignal, waitMs = 1200): Promise<void> => {
    if (signal.aborted) throw new Error('任务已手动终止');
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    } catch (err) {
      if (signal.aborted) throw new Error('任务已手动终止');
      throw err;
    }
    await sleepWithAbort(Math.min(waitMs, 700), signal);
    await waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 12_000 });
    const remaining = waitMs - 700;
    if (remaining > 0) {
      await sleepWithAbort(Math.min(remaining, 500), signal);
    }
  };

  const loginWithUserId = async (origin: string, userId: string, signal: AbortSignal): Promise<void> => {
    const authRes = await fetch(
      `https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(userId)}`,
      { signal },
    );
    if (!authRes.ok) throw new Error(`获取登录 Token 失败：HTTP ${authRes.status}`);
    const token = (await authRes.text()).trim();
    if (!token || token.startsWith('<')) throw new Error('授权接口未返回有效的 access_token');
    const ssoUrl = `${origin}/smzy/shspace/loginsso/in?access_token=${encodeURIComponent(token)}`;
    await navigateAndWait(ssoUrl, signal, 1400);
  };

  const getRecentFailedApis = (sinceMs = 120_000): FailedBusinessApi[] => {
    const cutoff = Date.now() - sinceMs;
    return sessionFailedApis.filter(item => item.at >= cutoff);
  };

  const runActionAndWaitForApis = async <T>(opts: {
    signal: AbortSignal;
    trigger: () => Promise<T>;
    urlPatterns?: string[];
    maxWaitMs: number;
    settleMs?: number;
    noApiGraceMs?: number;
  }): Promise<{ result: T; seenCount: number; elapsedMs: number }> => {
    const { signal, trigger, urlPatterns, maxWaitMs, settleMs = 350, noApiGraceMs = 600 } = opts;
    const inFlight = new Set<Request>();
    let seenCount = 0;
    let lastFinishedAt = 0;

    const isMatch = (req: Request) => {
      const url = req.url();
      if (!isApiTrafficUrl(url, req.resourceType())) return false;
      if (urlPatterns && urlPatterns.length > 0) {
        return urlPatterns.some(p => url.includes(p));
      }
      return true;
    };

    const onReq = (req: Request) => {
      if (isMatch(req)) {
        seenCount += 1;
        inFlight.add(req);
      }
    };
    const onDone = (req: Request) => {
      if (inFlight.delete(req)) {
        lastFinishedAt = Date.now();
      }
    };

    page.on('request', onReq);
    page.on('requestfinished', onDone);
    page.on('requestfailed', onDone);

    const startAt = Date.now();
    try {
      const result = await trigger();
      while (Date.now() - startAt < maxWaitMs) {
        await sleepWithAbort(100, signal);
        const now = Date.now();
        const allSessionIdle = sessionInFlight.size === 0 && now - sessionLastApiDoneAt >= Math.min(settleMs, 350);
        if (seenCount > 0 && inFlight.size === 0 && lastFinishedAt > 0 && now - lastFinishedAt >= settleMs && allSessionIdle) {
          break;
        }
        if (seenCount === 0 && now - startAt >= noApiGraceMs && allSessionIdle) {
          break;
        }
      }
      return { result, seenCount, elapsedMs: Date.now() - startAt };
    } finally {
      page.off('request', onReq);
      page.off('requestfinished', onDone);
      page.off('requestfailed', onDone);
    }
  };

  return {
    page,
    context,
    cdp,
    captureJpeg,
    startScreencast,
    interact,
    touchTap,
    navigateAndWait,
    loginWithUserId,
    runActionAndWaitForApis,
    waitForBusinessApisIdle,
    getRecentFailedApis,
    async close(closeOpts?: { keepOpen?: boolean }) {
      if (closeOpts?.keepOpen) return;
      page.off('request', onSessionReq);
      page.off('response', onSessionResp);
      page.off('requestfinished', onSessionDone);
      page.off('requestfailed', onSessionFailed);
      try {
        await cdp.detach();
      } catch {
        // ignore
      }
      try {
        await context.close();
      } catch {
        // ignore
      }
    },
  };
}

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { BirthE2eOverrides, BirthE2ePair, LoginEnv } from '@zhiban/contracts';

const CHROME_CANDIDATES_MAC = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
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

export function cleanPersonName(raw?: string): string {
  return String(raw || '')
    .replace(/[（(]\s*(个人|法人|测试|正式|生产)\s*[）)]/g, '')
    .trim();
}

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
    `未在本机找到 Chrome / Edge 浏览器（已检查常见安装目录）。请安装 Google Chrome 或在高级配置中指定可执行文件路径。`,
  );
}

const IPHONE17_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

export class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', ev => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
          method?: string;
          params?: Record<string, unknown>;
        };
        if (typeof msg.id === 'number') {
          const item = this.pending.get(msg.id);
          if (!item) return;
          this.pending.delete(msg.id);
          if (msg.error) item.reject(new Error(msg.error.message || 'CDP 调用失败'));
          else item.resolve(msg.result);
        } else if (msg.method) {
          const list = this.listeners.get(msg.method);
          if (list) for (const fn of list) fn(msg.params || {});
        }
      } catch {
        // ignore malformed frames
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接本机 Chrome CDP 超时')), 10_000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('连接本机 Chrome CDP 失败'));
        },
        { once: true },
      );
    });
    return new CdpSession(ws);
  }

  on(method: string, fn: (params: Record<string, unknown>) => void): () => void {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
    return () => {
      const list = this.listeners.get(method);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, 25_000);
      this.pending.set(id, {
        resolve: v => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || '页面脚本执行异常');
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export type LocalChromeInstance = {
  cdp: CdpSession;
  close: () => Promise<void>;
};

export async function launchLocalChrome(options: {
  env: LoginEnv;
  headed: boolean;
  customChromePath?: string;
}): Promise<LocalChromeInstance> {
  const chromePath = resolveLocalChromePath(options.customChromePath);
  const userDataDir = mkdtempSync(join(tmpdir(), 'zhiban-chrome-'));
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=430,920',
    '--disable-blink-features=AutomationControlled',
  ];
  if (!options.headed) args.push('--headless=new');
  if (options.env === 'test') args.push('--ignore-certificate-errors');

  const proc: ChildProcess = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsBrowserUrl = await new Promise<string>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => reject(new Error('启动本机 Chrome 超时，未获取到调试端口')), 15_000);
    proc.stderr?.on('data', chunk => {
      stderrBuf += String(chunk);
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`本机 Chrome 启动即退出（code=${code ?? 'unknown'}）`));
    });
  });

  const baseHttp = wsBrowserUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const targets = (await (await fetch(`${baseHttp}/json/list`)).json()) as Array<{
    type: string;
    webSocketDebuggerUrl?: string;
  }>;
  let pageWsUrl = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  if (!pageWsUrl) {
    const created = (await (await fetch(`${baseHttp}/json/new?about:blank`, { method: 'PUT' })).json()) as {
      webSocketDebuggerUrl?: string;
    };
    pageWsUrl = created.webSocketDebuggerUrl;
  }
  if (!pageWsUrl) throw new Error('未能获取 Chrome 页面调试通道');

  const cdp = await CdpSession.connect(pageWsUrl);
  await cdp.send('Page.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 402,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: IPHONE17_UA });

  return {
    cdp,
    async close() {
      cdp.close();
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise(r => setTimeout(r, 250));
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

export async function sleepWithAbort(ms: number, signal: AbortSignal) {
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

export async function captureViewportJpeg(cdp: CdpSession): Promise<Buffer | null> {
  try {
    const res = await cdp.send<{ data?: string }>('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 68,
    });
    return res?.data ? Buffer.from(res.data, 'base64') : null;
  } catch {
    return null;
  }
}

export async function startScreencast(
  cdp: CdpSession,
  onFrame: (jpeg: Buffer) => void,
): Promise<() => Promise<void>> {
  let stopped = false;
  cdp.on('Page.screencastFrame', params => {
    const data = typeof params.data === 'string' ? params.data : '';
    const sessionId = typeof params.sessionId === 'number' ? params.sessionId : undefined;
    if (sessionId !== undefined && !stopped) {
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    }
    if (data && !stopped) {
      try {
        onFrame(Buffer.from(data, 'base64'));
      } catch {
        // ignore decode error
      }
    }
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 68,
    maxWidth: 402,
    maxHeight: 844,
    everyNthFrame: 1,
  });
  return async () => {
    stopped = true;
    try {
      await cdp.send('Page.stopScreencast');
    } catch {
      // ignore
    }
  };
}

export type BrowserInteractInput = {
  type: 'click' | 'scroll' | 'text' | 'key';
  x?: number;
  y?: number;
  deltaY?: number;
  text?: string;
  key?: string;
};

export async function dispatchPointerAction(cdp: CdpSession, input: BrowserInteractInput): Promise<void> {
  const x = Math.max(0, Math.min(402, Math.round(input.x ?? 201)));
  const y = Math.max(0, Math.min(844, Math.round(input.y ?? 422)));
  if (input.type === 'click') {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    return;
  }
  if (input.type === 'scroll') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY: Math.round(input.deltaY ?? 240),
    });
    return;
  }
  if (input.type === 'text' && input.text) {
    await cdp.send('Input.insertText', { text: input.text });
    return;
  }
  if (input.type === 'key' && input.key) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: input.key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: input.key });
  }
}

async function dispatchTouchTap(cdp: CdpSession, x: number, y: number, signal: AbortSignal): Promise<void> {
  const tx = Math.max(0, Math.min(402, Math.round(x)));
  const ty = Math.max(0, Math.min(844, Math.round(y)));
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: tx, y: ty, radiusX: 1, radiusY: 1, force: 1, id: 1 }],
  });
  await sleepWithAbort(45, signal);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function hasVisiblePickerPopup(cdp: CdpSession): Promise<boolean> {
  return cdp.eval<boolean>(`(() => {
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
    };
    const zOf = el => { const n = Number(getComputedStyle(el).zIndex); return Number.isFinite(n) ? n : 0; };
    const named = Array.from(document.querySelectorAll('.van-popup--bottom, .van-popup, .van-picker, .van-cascader, .van-action-sheet, .tb-select-search-mobile__popup, [class*="popup"], [class*="drawer"], [class*="sheet"]'))
      .some(el => isVis(el) && !el.classList.contains('van-dialog') && !el.classList.contains('van-overlay') && !el.classList.contains('van-toast') && el.getBoundingClientRect().height >= 80);
    if (named) return true;
    return Array.from(document.querySelectorAll('div, section')).some(el => {
      if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) return false;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.position === 'fixed' && zOf(el) >= 50 && r.height >= 140 && r.width >= 240;
    });
  })()`);
}

export type FormDomProbe = {
  url: string;
  capturedAt: number;
  activeTabs: Array<{ text: string; className: string; bg: string; rect: { x: number; y: number; w: number; h: number } }>;
  fields?: Array<{
    label: string;
    value: string;
    placeholder: string;
    readOnly: boolean;
    error: string;
  }>;
  pickers: Array<{
    label: string;
    text: string;
    tag: string;
    className: string;
    parentClass: string;
    grandParentClass: string;
    outerHtmlSample: string;
    rect: { x: number; y: number; w: number; h: number };
  }>;
  popups: Array<{
    tag: string;
    className: string;
    textSample: string;
    outerHtmlSample: string;
  }>;
  toasts?: string[];
  buttons: Array<{ text: string; tag: string; className: string; disabled: boolean }>;
  pageTextSample?: string;
  recentApis?: Array<{ url: string; status: number; at: number }>;
};

export async function inspectFormDom(cdp: CdpSession): Promise<FormDomProbe> {
  const res = await cdp.eval<FormDomProbe>(`(() => {
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const cls = el => (typeof el?.className === 'string' ? el.className.trim() : '');
    const pickRect = el => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const activeTabs = Array.from(document.querySelectorAll('div, span, li, a, button'))
      .filter(el => {
        if (!isVis(el)) return false;
        const r = el.getBoundingClientRect();
        const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
        return r.top < 145 && r.width >= 48 && r.width <= 170 && r.height >= 22 && r.height <= 90 && t.length > 0 && t.length <= 24;
      })
      .slice(0, 12)
      .map(el => ({
        text: (el.innerText || '').replace(/\\s+/g, ' ').trim(),
        className: cls(el),
        bg: getComputedStyle(el).backgroundColor,
        rect: pickRect(el),
      }));

    const pickers = Array.from(document.querySelectorAll('input, span, div, p'))
      .filter(el => {
        if (!isVis(el)) return false;
        if (el.tagName !== 'INPUT' && el.children.length > 1) return false;
        const val = (el.value || el.innerText || '').trim();
        const ph = el.getAttribute?.('placeholder') || '';
        return /^请选择/.test(val) || (!val && /请选择/.test(ph));
      })
      .slice(0, 20)
      .map(el => {
        let label = '';
        let cur = el.parentElement;
        for (let d = 0; cur && d < 5; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && t.length > 3 && t.length <= 80) { label = t; break; }
        }
        const host = el.parentElement?.parentElement || el.parentElement || el;
        return {
          label,
          text: (el.value || el.innerText || el.getAttribute?.('placeholder') || '').trim(),
          tag: el.tagName,
          className: cls(el),
          parentClass: cls(el.parentElement),
          grandParentClass: cls(el.parentElement?.parentElement),
          outerHtmlSample: (host.outerHTML || '').slice(0, 320),
          rect: pickRect(el),
        };
      });

    const popups = Array.from(document.querySelectorAll('.van-popup, .van-dialog, .van-picker, .van-cascader, .van-action-sheet, [role="dialog"], [class*="popup"], [class*="picker"], [class*="modal"]'))
      .filter(isVis)
      .slice(0, 6)
      .map(el => ({
        tag: el.tagName,
        className: cls(el),
        textSample: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
        outerHtmlSample: (el.outerHTML || '').slice(0, 360),
      }));

    const fields = Array.from(document.querySelectorAll('.van-field, .van-cell'))
      .filter(el => isVis(el) && el.querySelector('input, textarea, .van-field__error-message'))
      .slice(0, 25)
      .map(el => {
        const inp = el.querySelector('input, textarea');
        const labelEl = el.querySelector('.van-field__label, .van-cell__title, label');
        const errEl = el.querySelector('.van-field__error-message, [class*="error"]');
        return {
          label: (labelEl?.innerText || '').replace(/\\s+/g, ' ').trim(),
          value: String(inp?.value || '').trim(),
          placeholder: inp?.getAttribute?.('placeholder') || '',
          readOnly: Boolean(inp?.readOnly),
          error: (errEl?.innerText || '').replace(/\\s+/g, ' ').trim(),
        };
      })
      .filter(f => f.label || f.error || f.placeholder);

    const toasts = Array.from(document.querySelectorAll('.van-toast, .van-notify, .van-field__error-message'))
      .filter(isVis)
      .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 6);

    const buttons = Array.from(document.querySelectorAll('button, [role="button"], .van-button, span, div, a'))
      .filter(el => {
        if (!isVis(el)) return false;
        if (el.tagName === 'BUTTON' || el.classList.contains('van-button') || el.getAttribute('role') === 'button') return true;
        if (el.children.length > 0) return false;
        const t = (el.innerText || '').replace(/\\s+/g, '').trim();
        return /(核对银行账号|银行卡核验|去签章|去签名|电子签章|手写签名|查看样证|核对样证|关闭样证|确认无误|我已核对|提交|确认提交)/.test(t) && t.length <= 16;
      })
      .slice(0, 15)
      .map(el => ({
        text: (el.innerText || '').replace(/\\s+/g, ' ').trim(),
        tag: el.tagName,
        className: cls(el),
        disabled: Boolean(el.disabled),
      }));

    const pageTextSample = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 600);

    return { url: location.href || '', capturedAt: Date.now(), activeTabs, fields, pickers, popups, toasts, buttons, pageTextSample };
  })()`);
  return res || { url: '', capturedAt: Date.now(), activeTabs: [], fields: [], pickers: [], popups: [], toasts: [], buttons: [], pageTextSample: '' };
}

export async function navigateAndWait(cdp: CdpSession, url: string, signal: AbortSignal, waitMs = 1800) {
  await cdp.send('Page.navigate', { url });
  await sleepWithAbort(waitMs, signal);
}

export async function loginInChrome(
  cdp: CdpSession,
  origin: string,
  userId: string,
  signal: AbortSignal,
) {
  const authRes = await fetch(`https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(userId)}`, {
    signal,
  });
  if (!authRes.ok) throw new Error(`获取登录 Token 失败：HTTP ${authRes.status}`);
  const token = (await authRes.text()).trim();
  if (!token || token.startsWith('<')) throw new Error('授权接口未返回有效的 access_token');
  const ssoUrl = `${origin}/smzy/shspace/loginsso/in?access_token=${encodeURIComponent(token)}`;
  await navigateAndWait(cdp, ssoUrl, signal, 2000);
}

export type DetectedPageState = {
  pageId: string;
  pageTitle: string;
  url: string;
  hasDialog: boolean;
  dialogText: string;
  hasCanvas: boolean;
};

export async function detectPageState(cdp: CdpSession): Promise<DetectedPageState> {
  const state = await cdp.eval<DetectedPageState>(`(() => {
    const url = location.href || '';
    const text = (document.body?.innerText || '').slice(0, 1500);
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    };

    const dialogEl = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
    const hasDialog = Boolean(dialogEl);
    const dialogText = dialogEl ? (dialogEl.innerText || '').trim().slice(0, 120) : '';
    const hasCanvas = Array.from(document.querySelectorAll('canvas')).some(el => {
      if (!isVis(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 150 && r.height >= 80;
    });

    let pageId = 'unknown';
    let pageTitle = document.title || '加载中';

    if (/birth-onething\\/success/i.test(url) || /提交成功|申报成功/.test(text)) {
      pageId = 'success';
      pageTitle = '提交成功';
    } else if (/birth-Book/i.test(url)) {
      if (hasCanvas) {
        pageId = 'sign-pad';
        pageTitle = '手写签名板';
      } else if (/签章材料|预览/.test(text) && Array.from(document.querySelectorAll('button')).some(b => isVis(b) && /^签章$/.test((b.innerText || '').trim()))) {
        pageId = 'pdf-preview';
        pageTitle = '签章材料 PDF 预览';
      } else if (/签章成功|签署成功/.test(dialogText || text)) {
        pageId = 'sign-success';
        pageTitle = '签章成功';
      } else {
        pageId = 'book-list';
        pageTitle = '待签章办件列表';
      }
    } else if (/birth-onething\\/explain/i.test(url)) {
      pageId = 'explain';
      pageTitle = '事项说明';
    } else if (/birth-onething\\/accredit|authorization/i.test(url)) {
      pageId = 'accredit';
      pageTitle = url.includes('gender=father') ? '父亲授权页' : '母亲授权确认';
    } else if (/birth-onething\\/precheck/i.test(url)) {
      pageId = 'precheck';
      pageTitle = '条件预检';
    } else if (/birth-onething\\/material/i.test(url)) {
      pageId = 'material';
      pageTitle = '母亲上传材料';
    } else if (/birth-onething\\/guide/i.test(url)) {
      pageId = 'guide';
      pageTitle = '智能引导与填报须知';
    } else if (/birth-onething\\/child/i.test(url) || Array.from(document.querySelectorAll('button')).some(b => isVis(b) && (b.innerText || '').includes('继续办理'))) {
      pageId = 'continue-overlay';
      pageTitle = '选择婴儿 / 继续办理';
    } else if (/birth-onething\\/birth-form/i.test(url)) {
      if (hasCanvas) {
        pageId = 'sign-pad';
        pageTitle = '母亲电子签章';
      } else {
        // 1. 优先匹配真实组件类名 .tb-scene-form__tab-item.actived，其次兜底其他激活类
        const tabKeywords = /基本信息|落户|社保卡|医保参保|生育保险|育儿补贴|互助基金|少儿住院|物流|邮寄|附件|签章/;
        const exactSceneTab = Array.from(document.querySelectorAll('.tb-scene-form__tab-item.actived'))
          .filter(isVis)
          .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim())
          .filter(t => t && tabKeywords.test(t));
        const topActiveByClass = exactSceneTab.length > 0
          ? exactSceneTab
          : Array.from(
              document.querySelectorAll('.van-tab--active, .active, .actived, .is-active, .current, [aria-selected="true"], .step-active, .tab-active'),
            )
              .filter(el => {
                if (!isVis(el)) return false;
                const cls = typeof el.className === 'string' ? el.className : '';
                if (/inactive|unactive|disabled/i.test(cls)) return false;
                const r = el.getBoundingClientRect();
                return r.top < 145 && r.left >= -4 && r.right <= window.innerWidth + 4 && r.height > 16 && r.height < 110 && r.width < 200;
              })
              .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim())
              .filter(t => t && t.length <= 24 && tabKeywords.test(t));

        // 视觉兜底：顶部步骤胶囊中，激活态带有非透明、非白色的底色（如金色/米色）
        const isColoredBg = bg => {
          if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return false;
          const m = bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
          if (!m) return false;
          const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]), a = m[4] === undefined ? 1 : Number(m[4]);
          if (a < 0.2) return false;
          if (r > 242 && g > 242 && b > 242) return false;
          return true;
        };
        const topActiveByStyle = Array.from(document.querySelectorAll('div, span, li, a, button'))
          .filter(el => {
            if (!isVis(el)) return false;
            const r = el.getBoundingClientRect();
            if (r.top >= 145 || r.left < -4 || r.right > window.innerWidth + 4 || r.width < 48 || r.width > 165 || r.height < 22 || r.height > 90) return false;
            const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!t || t.length > 24 || !tabKeywords.test(t)) return false;
            return isColoredBg(getComputedStyle(el).backgroundColor);
          })
          .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim());

        // .tb-scene-form__tab-item.actived 会保留所有已走过的步骤，最后一个才是当前激活 Tab
        const activeTab = (exactSceneTab.length > 0 ? exactSceneTab[exactSceneTab.length - 1] : (topActiveByClass[0] || topActiveByStyle[0] || '')).trim();

        // 2. 提取表单主体区（y >= 130）与底部按钮，用于无高亮命中时的语义兜底
        const bodyFieldsText = Array.from(document.querySelectorAll('.van-cell, .van-field, label, .form-item, h1, h2, h3, h4, p, div'))
          .filter(el => {
            if (!isVis(el) || el.children.length > 3) return false;
            const r = el.getBoundingClientRect();
            return r.top >= 130 && r.bottom <= window.innerHeight - 50;
          })
          .map(el => (el.innerText || '').trim())
          .filter(Boolean)
          .join(' ')
          .slice(0, 800);

        const visibleBtnTexts = Array.from(document.querySelectorAll('button, [role="button"], .van-button'))
          .filter(isVis)
          .map(b => (b.innerText || '').replace(/\\s+/g, '').trim());
        const hasNextBtn = visibleBtnTexts.some(t => t === '下一步');
        const hasFinalBtn = visibleBtnTexts.some(t => /^(去签章|提交|确认提交|查看样证|关闭样证)$/.test(t));

        const matchTab = src => {
          if (/基本信息/.test(src)) return ['form-tab1', '基本信息'];
          if (/落户/.test(src)) return ['form-tab2', '婴儿落户信息'];
          if (/社保卡|医保参保/.test(src)) return ['form-tab3', '社保卡及医保参保'];
          if (/生育保险/.test(src)) return ['form-tab4', '产妇生育保险待遇'];
          if (/育儿补贴/.test(src)) return ['form-tab5', '育儿补贴'];
          if (/互助基金|少儿住院/.test(src)) return ['form-tab6', '少儿住院互助基金'];
          if (/物流|邮寄/.test(src)) return ['form-tab7', '物流信息'];
          if (/附件|签章/.test(src)) return ['form-tab8', '附件与签章提交'];
          return null;
        };

        const matched = activeTab ? matchTab(activeTab) : null;
        if (matched) {
          [pageId, pageTitle] = matched;
        } else if (hasFinalBtn && !hasNextBtn) {
          pageId = 'form-tab8'; pageTitle = '附件与签章提交';
        } else if (/产妇户籍|产妇职业|产妇民族|产妇文化程度/.test(bodyFieldsText)) {
          pageId = 'form-tab1'; pageTitle = '基本信息';
        } else if (/婴儿姓名|新生儿姓名|落户地址|落户公安/.test(bodyFieldsText)) {
          pageId = 'form-tab2'; pageTitle = '婴儿落户信息';
        } else if (/社保卡|医保参保|参保登记/.test(bodyFieldsText)) {
          pageId = 'form-tab3'; pageTitle = '社保卡及医保参保';
        } else if (/核对银行账号|收款银行|开户银行|生育保险/.test(bodyFieldsText)) {
          pageId = 'form-tab4'; pageTitle = '产妇生育保险待遇';
        } else if (/育儿补贴/.test(bodyFieldsText)) {
          pageId = 'form-tab5'; pageTitle = '育儿补贴';
        } else if (/互助基金|少儿住院|参保学年/.test(bodyFieldsText)) {
          pageId = 'form-tab6'; pageTitle = '少儿住院互助基金';
        } else if (/收件人|收件地址|寄递|物流/.test(bodyFieldsText)) {
          pageId = 'form-tab7'; pageTitle = '物流信息';
        } else {
          pageId = 'form-tab1'; pageTitle = '基本信息';
        }
      }
    }

    return { pageId, pageTitle, url, hasDialog, dialogText, hasCanvas };
  })()`);
  return state || { pageId: 'unknown', pageTitle: '页面加载中', url: '', hasDialog: false, dialogText: '', hasCanvas: false };
}

const ERROR_DIALOG_RE = /抱歉|加载失败|请求失败|提交失败|操作失败|失败|异常|错误|拦截|不可办理|不符合|校验未通过|系统繁忙|网络繁忙|请稍后再试|线上帮办|重复提交|无法办理/;
const SUCCESS_DIALOG_RE = /签章成功|签署成功|提交成功|申报成功|授权成功|核验通过/;

export function isErrorDialogText(text?: string): boolean {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (SUCCESS_DIALOG_RE.test(clean)) return false;
  return ERROR_DIALOG_RE.test(clean);
}

function formatDialogText(text?: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

async function dismissInfoDialogs(cdp: CdpSession): Promise<string | null> {
  return cdp.eval<string | null>(`(() => {
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    const dialog = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
    if (!dialog) return null;
    const text = (dialog.innerText || '').replace(/\s+/g, ' ').trim();
    if (/抱歉|加载失败|失败|异常|错误|拦截|不可办理|不符合|校验未通过|系统繁忙|请稍后再试|线上帮办/.test(text) && !/成功|通过/.test(text)) {
      return null;
    }
    const btns = Array.from(dialog.querySelectorAll('button, .van-dialog__confirm, .van-button')).filter(isVis);
    const target = btns.find(b => /^(确定|我知道了|我已知悉|同意|关闭|好的|确认)$/.test((b.innerText || '').trim()));
    if (target) {
      target.click();
      return (target.innerText || '').trim();
    }
    return null;
  })()`);
}

async function clickButtonByText(cdp: CdpSession, texts: string[]): Promise<string | null> {
  return cdp.eval<string | null>(`(() => {
    const targets = ${JSON.stringify(texts)};
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const els = Array.from(document.querySelectorAll('button, [role="button"], .van-button, .list-btn, .btn, .bank-verify-btn, [class*="-btn"], [class*="btn-"], a')).filter(isVis);
    for (const kw of targets) {
      const cleanKw = kw.replace(/\\s+/g, '');
      const exact = els.find(el => !el.disabled && (el.innerText || el.textContent || '').replace(/\\s+/g, '') === cleanKw);
      if (exact) {
        exact.scrollIntoView({ block: 'center', behavior: 'instant' });
        exact.click();
        return kw;
      }
    }
    const leafEls = Array.from(document.querySelectorAll('div, span')).filter(el => isVis(el) && el.children.length === 0);
    for (const kw of targets) {
      const cleanKw = kw.replace(/\\s+/g, '');
      const exactLeaf = leafEls.find(el => (el.innerText || el.textContent || '').replace(/\\s+/g, '') === cleanKw);
      if (exactLeaf) {
        exactLeaf.scrollIntoView({ block: 'center', behavior: 'instant' });
        exactLeaf.click();
        return kw;
      }
    }
    for (const kw of targets) {
      const loose = els.find(el => !el.disabled && (el.innerText || el.textContent || '').includes(kw));
      if (loose) {
        loose.scrollIntoView({ block: 'center', behavior: 'instant' });
        loose.click();
        return kw;
      }
    }
    return null;
  })()`);
}

async function fillInputByLabel(
  cdp: CdpSession,
  keywords: string[],
  value: string,
  onlyEmpty = false,
): Promise<boolean> {
  if (!value) return false;
  return cdp.eval<boolean>(`(() => {
    const keywords = ${JSON.stringify(keywords)};
    const val = ${JSON.stringify(value)};
    const onlyEmpty = ${JSON.stringify(onlyEmpty)};
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    const setNative = (input, v) => {
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, v);
      else input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const findLabelText = input => {
      const ph = input.getAttribute('placeholder') || '';
      let cur = input.parentElement;
      for (let depth = 0; cur && depth < 5; depth++, cur = cur.parentElement) {
        const txt = (cur.innerText || '').replace(/\\s+/g, ' ').trim();
        if (txt && txt.length <= 120) return txt + ' ' + ph;
      }
      return ph;
    };
    const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea')).filter(el => isVis(el) && !el.readOnly && !el.disabled);
    for (const input of inputs) {
      if (onlyEmpty && String(input.value || '').trim()) continue;
      const labelText = findLabelText(input);
      if (keywords.some(k => labelText.includes(k))) {
        input.scrollIntoView({ block: 'center', behavior: 'instant' });
        setNative(input, val);
        return true;
      }
    }
    return false;
  })()`);
}

async function checkVisibleAgreements(cdp: CdpSession): Promise<number> {
  return cdp.eval<number>(`(() => {
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    let count = 0;
    const boxes = Array.from(document.querySelectorAll('.form__agree, .van-checkbox, [role="checkbox"], input[type="checkbox"]')).filter(isVis);
    for (const box of boxes) {
      const checked = box.getAttribute('aria-checked') === 'true' || box.classList.contains('van-checkbox--checked') || Boolean(box.querySelector('.van-checkbox__icon--checked')) || (box.tagName === 'INPUT' && box.checked);
      if (!checked) {
        box.scrollIntoView({ block: 'center', behavior: 'instant' });
        box.click();
        count++;
      }
    }
    return count;
  })()`);
}

async function uploadMaterialFile(cdp: CdpSession, absPath: string): Promise<boolean> {
  if (!existsSync(absPath)) return false;
  try {
    const doc = await cdp.send<{ root?: { nodeId?: number } }>('DOM.getDocument', { depth: -1 });
    if (!doc?.root?.nodeId) return false;
    const q = await cdp.send<{ nodeId?: number }>('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: 'input[type="file"]',
    });
    if (!q?.nodeId) return false;
    await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [absPath] });
    return true;
  } catch {
    return false;
  }
}

async function runActionAndWaitForApis<T>(options: {
  cdp: CdpSession;
  signal: AbortSignal;
  trigger: () => Promise<T>;
  urlPatterns?: string[];
  maxWaitMs: number;
  settleMs?: number;
  noApiGraceMs?: number;
}): Promise<{ result: T; seenCount: number; elapsedMs: number }> {
  const { cdp, signal, trigger, urlPatterns, maxWaitMs, settleMs = 400, noApiGraceMs = 700 } = options;
  const inFlight = new Set<string>();
  let seenCount = 0;
  let lastFinishedAt = 0;

  const isMatch = (url: string, type: string) => {
    if (!url || /\.(js|css|png|jpg|jpeg|svg|woff2?|ico)(\?|$)/i.test(url)) return false;
    if (/(accessLog|bury|track|monitor|analytics|metrics|beacon|reportLog|behaviorLog)/i.test(url)) return false;
    if (urlPatterns && urlPatterns.length > 0) {
      return urlPatterns.some(p => url.includes(p));
    }
    return type === 'XHR' || type === 'Fetch' || url.includes('/api/') || url.includes('/born/');
  };

  const offReq = cdp.on('Network.requestWillBeSent', params => {
    const req = params.request as { url?: string } | undefined;
    const reqId = String(params.requestId || '');
    const type = String(params.type || '');
    if (reqId && req?.url && isMatch(req.url, type)) {
      seenCount += 1;
      inFlight.add(reqId);
    }
  });
  const offDone = cdp.on('Network.loadingFinished', params => {
    const reqId = String(params.requestId || '');
    if (reqId && inFlight.delete(reqId)) {
      lastFinishedAt = Date.now();
    }
  });
  const offFail = cdp.on('Network.loadingFailed', params => {
    const reqId = String(params.requestId || '');
    if (reqId && inFlight.delete(reqId)) {
      lastFinishedAt = Date.now();
    }
  });

  const startAt = Date.now();
  try {
    const result = await trigger();
    while (Date.now() - startAt < maxWaitMs) {
      await sleepWithAbort(120, signal);
      const now = Date.now();
      if (seenCount > 0 && inFlight.size === 0 && lastFinishedAt > 0 && now - lastFinishedAt >= settleMs) {
        break;
      }
      if (seenCount === 0 && now - startAt >= noApiGraceMs) {
        break;
      }
    }
    return { result, seenCount, elapsedMs: Date.now() - startAt };
  } finally {
    offReq();
    offDone();
    offFail();
  }
}

async function fillEmptyPickersAndInputs(
  cdp: CdpSession,
  signal: AbortSignal,
  defaults: Record<string, string>,
  onAction?: (text: string) => Promise<void>,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
): Promise<number> {
  let filled = 0;

  // 1. 全量扫描当前 Tab 下所有未填的普通文本框（不受当前滚动视口限制，自动 scrollIntoView 后填入）
  for (const [labelKw, val] of Object.entries(defaults)) {
    if (val) {
      const ok = await fillInputByLabel(cdp, [labelKw], val, true);
      if (ok) {
        filled += 1;
        if (onAction) await onAction(`已填写「${labelKw}」`);
      }
    }
  }

  // 2. 兜底填充剩余带 * 或「请输入」的空白必填文本框
  const extraLabels = await cdp.eval<string[]>(`(() => {
    const isRendered = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const setNative = (input, v) => {
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, v);
      else input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const done = [];
    const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea'))
      .filter(el => isRendered(el) && !el.readOnly && !el.disabled && !String(el.value || '').trim());
    for (const input of inputs) {
      let cur = input.parentElement;
      let ctx = '';
      for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
        const t = (cur.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t && t.length <= 120) { ctx = t; break; }
      }
      const ph = input.getAttribute('placeholder') || '';
      if (!ctx.includes('*') && !/请输入/.test(ph)) continue;
      let fallback = '测试填写';
      if (/手机|电话/.test(ctx)) fallback = '13800138000';
      else if (/邮编/.test(ctx)) fallback = '200000';
      else if (/门牌|室|号/.test(ctx)) fallback = '68号101室';
      else if (/单位/.test(ctx)) fallback = '上海测试单位';
      else if (/职业/.test(ctx)) fallback = '专业技术人员';
      input.scrollIntoView({ block: 'center', behavior: 'instant' });
      setNative(input, fallback);
      done.push(ctx.replace(/\\*/g, '').trim().slice(0, 16) || '必填项');
    }
    return done;
  })()`);
  if (Array.isArray(extraLabels) && extraLabels.length > 0) {
    filled += extraLabels.length;
    if (onAction) await onAction(`已补全文本框：${extraLabels.slice(0, 2).join('、')}`);
  }

  // 3. 兜底勾选未选中的单选组（van-radio-group）
  const radioFilled = await cdp.eval<number>(`(() => {
    const isRendered = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    let count = 0;
    const groups = Array.from(document.querySelectorAll('.van-radio-group')).filter(isRendered);
    for (const g of groups) {
      if (g.querySelector('.van-radio__icon--checked, [aria-checked="true"]')) continue;
      const first = Array.from(g.querySelectorAll('.van-radio')).find(isRendered);
      if (first) {
        first.scrollIntoView({ block: 'center', behavior: 'instant' });
        first.click();
        count += 1;
      }
    }
    return count;
  })()`);
  filled += radioFilled || 0;

  // 4. 按 DOM 顺序逐个处理 Vant 只读下拉选择器（如 产妇文化程度 → 配偶文化程度 → 现居地址区 → 现居地址街道）
  // 关键：通过 scrollIntoView 滚到可视区中心 + 单次 CDP 真实坐标点击（避免双 click 误关弹窗）
  const triedPickerLabels = new Set<string>();
  for (let round = 0; round < 16; round++) {
    const nextPicker = await cdp.eval<{ found: boolean; label: string; x: number; y: number }>(`(() => {
      const tried = new Set(${JSON.stringify([...triedPickerLabels])});
      const isRendered = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const getLabel = el => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const inputs = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
        .filter(el => isRendered(el) && !el.disabled && !String(el.value || '').trim());
      const target = inputs.find(el => !tried.has(getLabel(el)));
      if (!target) return { found: false, label: '', x: 0, y: 0 };
      const label = getLabel(target);
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = target.getBoundingClientRect();
      return {
        found: true,
        label,
        x: Math.round(r.left + Math.min(r.width * 0.5, 160)),
        y: Math.round(r.top + r.height * 0.5),
      };
    })()`);

    if (!nextPicker?.found) break;
    triedPickerLabels.add(nextPicker.label);
    if (onAction) await onAction(`正在选择「${nextPicker.label}」`);

    await sleepWithAbort(180, signal);
    // 重新读取滚动稳定后的坐标，发起单次真实 CDP 鼠标点击
    const coords = await cdp.eval<{ x: number; y: number } | null>(`(() => {
      const targetLabel = ${JSON.stringify(nextPicker.label)};
      const isRendered = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const getLabel = el => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const el = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
        .find(item => isRendered(item) && !String(item.value || '').trim() && getLabel(item) === targetLabel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(r.width * 0.5, 160)), y: Math.round(r.top + r.height * 0.5) };
    })()`);

    const clickX = coords?.x ?? nextPicker.x;
    const clickY = coords?.y ?? nextPicker.y;
    const openRun = await runActionAndWaitForApis({
      cdp,
      signal,
      trigger: () => dispatchPointerAction(cdp, { type: 'click', x: clickX, y: clickY }),
      maxWaitMs: 8_000,
      settleMs: 380,
      noApiGraceMs: 580,
    });
    if (onLog) onLog('info', `[Picker] 点击「${nextPicker.label}」(${clickX},${clickY})，接口 ${openRun.seenCount} 个(${openRun.elapsedMs}ms)`);

    // 严格逐级打开（每一步之间必检 hasVisiblePickerPopup，绝不连点误关浮层）：
    // Step 2: 移动端真实 Touch Tap（部分 H5 组件仅监听 touchstart/touchend）
    let popupOpened = await hasVisiblePickerPopup(cdp);
    if (!popupOpened) {
      const touchRun = await runActionAndWaitForApis({
        cdp,
        signal,
        trigger: () => dispatchTouchTap(cdp, clickX, clickY, signal),
        maxWaitMs: 6_000,
        settleMs: 380,
        noApiGraceMs: 520,
      });
      popupOpened = await hasVisiblePickerPopup(cdp);
      if (onLog) onLog('info', `[Picker] 「${nextPicker.label}」TouchTap(${clickX},${clickY})，接口 ${touchRun.seenCount} 个(${touchRun.elapsedMs}ms)，浮层=${popupOpened}`);
    }

    // Step 3: 单击右侧箭头图标（仅在存在右侧图标时点一次，不附加 cell.click 避免重复切换）
    if (!popupOpened) {
      const iconPos = await cdp.eval<{ x: number; y: number } | null>(`(() => {
        const targetLabel = ${JSON.stringify(nextPicker.label)};
        const getLabel = el => {
          let cur = el.parentElement;
          for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
            const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
            if (t && t !== '请选择' && t.length <= 60) return t;
          }
          return '下拉项';
        };
        const inp = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
          .find(item => !String(item.value || '').trim() && getLabel(item) === targetLabel);
        if (!inp) return null;
        const cell = inp.closest('.van-cell, .van-field');
        const icon = cell?.querySelector('.van-field__right-icon, .van-cell__right-icon, .van-icon');
        if (!icon) return null;
        const r = icon.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return null;
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (iconPos) {
        const iconRun = await runActionAndWaitForApis({
          cdp,
          signal,
          trigger: () => dispatchPointerAction(cdp, { type: 'click', x: iconPos.x, y: iconPos.y }),
          maxWaitMs: 6_000,
          settleMs: 380,
          noApiGraceMs: 520,
        });
        popupOpened = await hasVisiblePickerPopup(cdp);
        if (onLog) onLog('info', `[Picker] 「${nextPicker.label}」点击右侧图标(${iconPos.x},${iconPos.y})，接口 ${iconRun.seenCount} 个(${iconRun.elapsedMs}ms)，浮层=${popupOpened}`);
      }
    }

    // Step 4: Vue 2 组件实例直连（tb-select-mobile.__vue__ 透视 + 直接调用打开方法或切换显隐标志）
    if (!popupOpened) {
      const vueOpenRun = await runActionAndWaitForApis({
        cdp,
        signal,
        trigger: () =>
          cdp.eval<{ acted: string; summary: string }>(`(() => {
            const targetLabel = ${JSON.stringify(nextPicker.label)};
            const getLabel = el => {
              let cur = el.parentElement;
              for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
                const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
                if (t && t !== '请选择' && t.length <= 60) return t;
              }
              return '下拉项';
            };
            const inp = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
              .find(item => !String(item.value || '').trim() && getLabel(item) === targetLabel);
            if (!inp) return { acted: 'none', summary: 'input-not-found' };

            const vms = [];
            const seen = new Set();
            const pushVm = (vm, tag) => {
              if (!vm || seen.has(vm)) return;
              seen.add(vm);
              vms.push({ vm, tag });
            };
            let cur = inp;
            for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
              if (cur.__vue__) pushVm(cur.__vue__, cur.tagName + '.' + String(cur.className || '').trim().split(/\\s+/)[0]);
            }
            const host = inp.closest('.tb-select-mobile, [class*="select-mobile"], .van-field');
            if (host?.__vue__?.$children) {
              for (const ch of host.__vue__.$children.slice(0, 6)) {
                pushVm(ch, 'child:' + (ch.$options?.name || ch.$options?._componentTag || 'anon'));
              }
            }

            const summaries = [];
            for (const { vm, tag } of vms.slice(0, 6)) {
              const name = vm.$options?.name || vm.$options?._componentTag || tag;
              const dataObj = vm._data || {};
              const propsObj = vm._props || {};
              const disabled = Boolean(propsObj.disabled ?? dataObj.disabled ?? vm.disabled);
              const readonly = Boolean(propsObj.readonly ?? dataObj.readonly ?? vm.readonly);
              const arrKeys = ['columns', 'options', 'list', 'dataList', 'pickerList', 'selectList', 'data', 'items']
                .filter(k => Array.isArray(vm[k]))
                .map(k => k + ':' + vm[k].length);
              const boolKeys = Object.keys(dataObj)
                .filter(k => typeof dataObj[k] === 'boolean' && /show|open|visib|pop|pick|expand/i.test(k))
                .map(k => k + '=' + dataObj[k]);
              const fnKeys = Object.keys(vm.$options?.methods || {})
                .filter(k => /click|open|show|toggle|focus|pop|pick|select/i.test(k))
                .slice(0, 6);
              summaries.push(name + '(dis=' + disabled + ',ro=' + readonly + (arrKeys.length ? ',arr=[' + arrKeys.join(',') + ']' : '') + (boolKeys.length ? ',bool=[' + boolKeys.join(',') + ']' : '') + (fnKeys.length ? ',fn=[' + fnKeys.join(',') + ']' : '') + ')');
            }

            // 优先在 tb-select-mobile / 最外层组件上调用显式打开方法，其次将 show/visible 布尔态置为 true
            const ordered = [...vms].reverse();
            const methodPriority = ['handleClick', 'onClick', 'onClickInput', 'openPicker', 'openPopup', 'showPopup', 'handleOpen', 'togglePopup', 'toggle', 'handleFocus'];
            for (const { vm, tag } of ordered) {
              const name = vm.$options?.name || vm.$options?._componentTag || tag;
              const methods = vm.$options?.methods || {};
              for (const m of methodPriority) {
                if (typeof vm[m] === 'function' && (m in methods || typeof vm[m] === 'function')) {
                  try {
                    vm[m]({ stopPropagation() {}, preventDefault() {}, target: inp });
                    return { acted: name + '.' + m + '()', summary: summaries.join(' | ') };
                  } catch {
                    // continue
                  }
                }
              }
            }
            for (const { vm, tag } of ordered) {
              const name = vm.$options?.name || vm.$options?._componentTag || tag;
              const dataObj = vm._data || {};
              const showKey = Object.keys(dataObj).find(
                k => typeof dataObj[k] === 'boolean' && dataObj[k] === false && /^(show|showPicker|showPopup|visible|popupShow|popupVisible|isShow|pickerShow|dialogVisible|open)$/i.test(k),
              );
              if (showKey) {
                vm[showKey] = true;
                return { acted: name + '.' + showKey + '=true', summary: summaries.join(' | ') };
              }
            }
            return { acted: 'none', summary: summaries.join(' | ') };
          })()`),
        maxWaitMs: 6_000,
        settleMs: 380,
        noApiGraceMs: 580,
      });
      popupOpened = await hasVisiblePickerPopup(cdp);
      if (onLog) {
        onLog(
          'info',
          `[Picker][Vue] 「${nextPicker.label}」acted=${vueOpenRun.result?.acted || 'none'}，接口 ${vueOpenRun.seenCount} 个(${vueOpenRun.elapsedMs}ms)，浮层=${popupOpened} | ${vueOpenRun.result?.summary || ''}`,
        );
      }
    }

    // 在弹出的 Vant Picker / Cascader / Search-Select / ActionSheet 中完成真实坐标点选与确认（最多 16 步，按接口返回驱动）
    let lastPickerNote = 'no-popup';
    for (let level = 0; level < 16; level++) {
      const action = await cdp.eval<{ kind: 'none' | 'wait' | 'confirm' | 'cascader' | 'option'; x: number; y: number; note?: string } | null>(`(() => {
        const level = ${level};
        const isVis = el => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
        };
        const center = el => {
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        };
        const zOf = el => {
          const n = Number(getComputedStyle(el).zIndex);
          return Number.isFinite(n) ? n : 0;
        };
        const namedPopups = Array.from(document.querySelectorAll('.van-popup--bottom, .van-popup, .van-picker, .van-cascader, .van-action-sheet, .tb-select-search-mobile__popup, [class*="popup"], [class*="drawer"], [class*="sheet"]'))
          .filter(el => {
            if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) return false;
            const cls = typeof el.className === 'string' ? el.className : '';
            if (/(van-popup|van-picker|van-cascader|van-action-sheet|tb-select-search-mobile__popup)/.test(cls)) return true;
            const r = el.getBoundingClientRect();
            const pos = getComputedStyle(el).position;
            return (pos === 'fixed' || pos === 'absolute') && r.height >= 100 && r.width >= 200;
          });
        const fixedPopups = namedPopups.length > 0 ? [] : Array.from(document.querySelectorAll('div, section')).filter(el => {
          if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) return false;
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.position === 'fixed' && zOf(el) >= 50 && r.height >= 140 && r.width >= 240;
        });
        const popups = namedPopups.length > 0 ? namedPopups : fixedPopups;
        const popup = popups.sort((a, b) => zOf(b) - zOf(a))[0];
        if (!popup) return { kind: 'none', x: 0, y: 0, note: 'no-popup' };

        const popupCls = (typeof popup.className === 'string' ? popup.className : '').slice(0, 60);
        const popupSample = (popup.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80);

        const confirmBtn = Array.from(popup.querySelectorAll('.van-picker__confirm, .van-nav-bar__right .van-nav-bar__text, .van-nav-bar__right, button, span, div, a'))
          .find(el => {
            if (!isVis(el)) return false;
            const txt = (el.innerText || '').replace(/\\s+/g, '').trim();
            if (!/^(确认|确定|完成)$/.test(txt)) return false;
            if (el.classList.contains('van-picker__confirm') || el.classList.contains('van-nav-bar__right')) return true;
            return el.children.length === 0;
          });

        // 1) 滚轮选择器（van-picker / 多列联动）：先确认不在 loading 且选项已加载，若当前项是「请选择」则先点真实项，再点「确认 / 完成」
        const wheelCols = Array.from(popup.querySelectorAll('.van-picker-column')).filter(isVis);
        const hasWheel = wheelCols.length > 0 || Boolean(popup.querySelector('.van-picker__columns'));
        if (hasWheel) {
          const wheelLoading = Array.from(popup.querySelectorAll('.van-picker__loading, .van-loading')).some(isVis);
          const allItems = wheelCols.flatMap(col => Array.from(col.querySelectorAll('.van-picker-column__item')));
          if (wheelLoading || allItems.length === 0) {
            return { kind: 'wait', x: 0, y: 0, note: 'wheel-loading' };
          }
          for (const col of wheelCols) {
            const sel = col.querySelector('.van-picker-column__item--selected');
            const selText = (sel?.innerText || '').trim();
            if (!selText || /^(请选择|暂不选择)$/.test(selText)) {
              const realOpt = Array.from(col.querySelectorAll('.van-picker-column__item')).find(el => {
                const t = (el.innerText || '').trim();
                return t && !/^(请选择|暂不选择)$/.test(t) && isVis(el);
              });
              if (realOpt) {
                return { kind: 'option', ...center(realOpt), note: 'wheel-select-real' };
              }
            }
          }
          if (confirmBtn) {
            return { kind: 'confirm', ...center(confirmBtn), note: 'wheel-confirm' };
          }
        }

        // 2) 搜索列表选择器（tb-select-search-mobile__popup / popup__search-list）：先确保选中一项，再点右上角「完成」
        const searchItems = Array.from(popup.querySelectorAll('.searchdata__item, .popup__search-item')).filter(isVis);
        if (searchItems.length > 0) {
          const selectedItem = searchItems.find(el => el.classList.contains('selected') || el.classList.contains('active'));
          if (selectedItem && confirmBtn) {
            return { kind: 'confirm', ...center(confirmBtn), note: 'search-confirm' };
          }
          return { kind: 'option', ...center(searchItems[0]), note: 'search-pick' };
        }

        // 3) 级联选择器（van-cascader / tb-addr-cascade-mobile__popup）：
        //    若当前可视面板已存在已选高亮项（.van-cascader__option--selected），说明上一级刚点完正等待切到下一级，返回 wait 避免重复点击；
        //    否则滚到居中后点选（优先选「上海市」），点完后按 CDP Network 等待 /born/region/query 返回
        const cascaderRoot = popup.classList.contains('van-cascader') ? popup : popup.querySelector('.van-cascader');
        if (cascaderRoot) {
          const panes = Array.from(cascaderRoot.querySelectorAll('.van-tab__pane, .van-cascader__options')).filter(el => {
            if (!isVis(el)) return false;
            const r = el.getBoundingClientRect();
            return r.left >= -10 && r.right <= window.innerWidth + 10;
          });
          const activePane = panes[panes.length - 1] || cascaderRoot;
          const activePaneOpts = Array.from(activePane.querySelectorAll('.van-cascader__option')).filter(el => {
            if (!isVis(el)) return false;
            const r = el.getBoundingClientRect();
            const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            return Boolean(t) && r.left >= -10 && r.right <= window.innerWidth + 10;
          });
          if (activePaneOpts.length > 0) {
            const alreadySelectedInPane = activePaneOpts.some(el => el.classList.contains('van-cascader__option--selected'));
            if (alreadySelectedInPane) {
              return { kind: 'wait', x: 0, y: 0, note: 'cascader-sliding' };
            }
            const preferred = activePaneOpts.find(el => (el.innerText || '').trim() === '上海市') || activePaneOpts[0];
            preferred.scrollIntoView({ block: 'center', behavior: 'instant' });
            return { kind: 'cascader', ...center(preferred), note: 'cascader-pick' };
          }
          // 级联弹窗仍在打开但下一级选项正在由 /born/region/query 异步加载，继续等待而不提前退出
          return { kind: 'wait', x: 0, y: 0, note: 'cascader-loading' };
        }

        // 4) 其他列表选择器：若非级联且已点选过一轮且存在「完成/确认」，则直接确认关闭
        if (!cascaderRoot && level >= 1 && confirmBtn) {
          return { kind: 'confirm', ...center(confirmBtn), note: 'list-confirm' };
        }
        const opt = Array.from(popup.querySelectorAll('.van-cascader__option, .van-action-sheet__item, .van-cell, li, [role="option"]'))
          .find(el => {
            if (!isVis(el) || el.classList.contains('van-field')) return false;
            const r = el.getBoundingClientRect();
            if (r.left < -2 || r.right > window.innerWidth + 2) return false;
            const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            return t && !/^(请选择|取消|关闭|清空|确认|确定|完成)$/.test(t);
          });
        if (opt) {
          return { kind: 'option', ...center(opt), note: 'list-pick' };
        }

        if (confirmBtn) {
          return { kind: 'confirm', ...center(confirmBtn), note: 'fallback-confirm' };
        }
        return { kind: 'none', x: 0, y: 0, note: 'unmatched:' + popupCls + '|' + popupSample };
      })()`);

      if (action?.note) lastPickerNote = action.note;
      if (!action || action.kind === 'none') break;
      if (action.kind === 'wait') {
        await sleepWithAbort(450, signal);
        continue;
      }
      if (action.kind === 'cascader') {
        await runActionAndWaitForApis({
          cdp,
          signal,
          trigger: () => dispatchPointerAction(cdp, { type: 'click', x: action.x, y: action.y }),
          urlPatterns: ['/born/region/query', '/region/', '/born/'],
          maxWaitMs: 12_000,
          settleMs: 420,
          noApiGraceMs: 620,
        });
      } else {
        await runActionAndWaitForApis({
          cdp,
          signal,
          trigger: () => dispatchPointerAction(cdp, { type: 'click', x: action.x, y: action.y }),
          maxWaitMs: 6_000,
          settleMs: 380,
          noApiGraceMs: 450,
        });
      }
      if (action.kind === 'confirm') break;
    }

    // 兜底：若弹窗意外仍未关闭，主动点击关闭图标以免遮罩挡住下一个字段
    await cdp.eval(`(() => {
      const closeBtn = document.querySelector('.van-cascader__close-icon, .van-popup__close-icon');
      if (closeBtn) {
        const r = closeBtn.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) closeBtn.click();
      }
    })()`);
    await sleepWithAbort(220, signal);

    // 核验该字段的 input.value 是否真的已经填上非空值
    const selectedValue = await cdp.eval<string>(`(() => {
      const targetLabel = ${JSON.stringify(nextPicker.label)};
      const getLabel = el => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const el = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
        .find(item => getLabel(item) === targetLabel);
      return String(el?.value || '').trim();
    })()`);

    if (selectedValue) {
      filled += 1;
      if (onLog) onLog('info', `[Picker] 已选择「${nextPicker.label}」= ${selectedValue}（${lastPickerNote}）`);
      if (onAction) await onAction(`已选择「${nextPicker.label}」= ${selectedValue}`);
    } else {
      let extraDiag = '';
      if (lastPickerNote === 'no-popup') {
        extraDiag = await cdp.eval<string>(`(() => {
          const targetLabel = ${JSON.stringify(nextPicker.label)};
          const getLabel = el => {
            let cur = el.parentElement;
            for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
              const t = (cur.innerText || '').replace(/\\s+/g, ' ').replace(/\\*/g, '').trim();
              if (t && t !== '请选择' && t.length <= 60) return t;
            }
            return '下拉项';
          };
          const inp = Array.from(document.querySelectorAll('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'))
            .find(item => getLabel(item) === targetLabel);
          const chain = [];
          let cur = inp;
          for (let i = 0; cur && i < 5; i++, cur = cur.parentElement) {
            chain.push(cur.tagName + (cur.className ? '.' + String(cur.className).trim().replace(/\\s+/g, '.') : ''));
          }
          const hit = document.elementFromPoint(${clickX}, ${clickY});
          const atPoint = hit ? hit.tagName + (hit.className ? '.' + String(hit.className).trim().replace(/\\s+/g, '.') : '') : 'null';
          const host = inp?.closest('.tb-select-mobile, .van-cell');
          const hostHtml = host ? host.outerHTML.replace(/\\s+/g, ' ').slice(0, 320) : '';
          const fixed = Array.from(document.querySelectorAll('div, section')).filter(el => {
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return s.position === 'fixed' && s.display !== 'none' && s.visibility !== 'hidden' && r.width > 30 && r.height > 30;
          }).slice(0, 6).map(el => String(el.className || '').trim().slice(0, 40) + '(z=' + getComputedStyle(el).zIndex + ',' + Math.round(el.getBoundingClientRect().height) + 'px)');
          return ' atPoint=' + atPoint + ' chain=[' + chain.join(' <- ') + '] fixed=[' + fixed.join(', ') + '] html=' + hostHtml;
        })()`);
      }
      const warnMsg = `[Picker] 未选出「${nextPicker.label}」（${lastPickerNote}）${extraDiag}`;
      if (onLog) onLog('warn', warnMsg);
      if (onAction) await onAction(`未选出「${nextPicker.label}」（${lastPickerNote}）`);
    }
  }

  return filled;
}

async function drawSignatureOnCanvas(cdp: CdpSession, signal: AbortSignal): Promise<boolean> {
  const rect = await cdp.eval<{ x: number; y: number; w: number; h: number } | null>(`(() => {
    const isVis = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width >= 100 && r.height >= 80 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
    };
    const preferred = Array.from(document.querySelectorAll('.tb-seal-mobile canvas')).filter(el => isVis(el) && el.id !== 'canvas_copy');
    const all = preferred.length > 0 ? preferred : Array.from(document.querySelectorAll('canvas')).filter(isVis);
    const best = all.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0];
    if (!best) return null;
    const r = best.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  if (!rect) return false;

  const clampX = (v: number) => Math.max(2, Math.min(400, Math.round(v)));
  const clampY = (v: number) => Math.max(2, Math.min(842, Math.round(v)));
  const points = [
    { x: clampX(rect.x + rect.w * 0.35), y: clampY(rect.y + rect.h * 0.25) },
    { x: clampX(rect.x + rect.w * 0.52), y: clampY(rect.y + rect.h * 0.36) },
    { x: clampX(rect.x + rect.w * 0.42), y: clampY(rect.y + rect.h * 0.48) },
    { x: clampX(rect.x + rect.w * 0.62), y: clampY(rect.y + rect.h * 0.58) },
    { x: clampX(rect.x + rect.w * 0.48), y: clampY(rect.y + rect.h * 0.70) },
    { x: clampX(rect.x + rect.w * 0.66), y: clampY(rect.y + rect.h * 0.78) },
  ];

  // 1) 移动端真实触控笔画（tb-seal-mobile 签名画布监听 touchstart/touchmove/touchend）
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: points[0].x, y: points[0].y, radiusX: 2, radiusY: 2, force: 1, id: 1 }],
  });
  for (let i = 1; i < points.length; i++) {
    await sleepWithAbort(35, signal);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: points[i].x, y: points[i].y, radiusX: 2, radiusY: 2, force: 1, id: 1 }],
    });
  }
  await sleepWithAbort(35, signal);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleepWithAbort(180, signal);

  // 2) 若签名板「提交」按钮仍置灰，补充一次鼠标拖拽兼容桌面监听画布
  const stillDisabled = await cdp.eval<boolean>(`(() => {
    const btn = Array.from(document.querySelectorAll('.tb-seal-mobile button, .van-popup button'))
      .find(b => /^(提交|确定|确认签章)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()));
    return Boolean(btn && (btn.disabled || btn.classList.contains('van-button--disabled')));
  })()`);
  if (stillDisabled) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, button: 'left', clickCount: 1 });
    for (let i = 1; i < points.length; i++) {
      await sleepWithAbort(35, signal);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[i].x, y: points[i].y, button: 'left' });
    }
    await sleepWithAbort(35, signal);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points[points.length - 1].x, y: points[points.length - 1].y, button: 'left', clickCount: 1 });
  }
  return true;
}

export type StateMachineProgress = {
  pageId: string;
  pageTitle: string;
  action: string;
  frame?: Buffer | null;
};

type ProgressCb = (info: StateMachineProgress) => void;

async function emitProgress(cdp: CdpSession, pageId: string, pageTitle: string, action: string, onProgress: ProgressCb) {
  const frame = await captureViewportJpeg(cdp);
  onProgress({ pageId, pageTitle, action, frame });
}

export async function runFatherAuthStateMachine(options: {
  cdp: CdpSession;
  explainUrl: string;
  pair: BirthE2ePair;
  signal: AbortSignal;
  onProgress: ProgressCb;
}) {
  const { cdp, explainUrl, pair, signal, onProgress } = options;
  const motherName = cleanPersonName(pair.motherName);
  await navigateAndWait(cdp, explainUrl, signal, 1800);
  await emitProgress(cdp, 'explain', '事项说明（父亲授权）', '已打开事项说明页', onProgress);

  let submittedAuth = false;
  for (let tick = 0; tick < 10; tick++) {
    const state = await detectPageState(cdp);
    if (state.hasDialog) {
      if (isErrorDialogText(state.dialogText)) {
        const dlg = formatDialogText(state.dialogText);
        await emitProgress(cdp, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(`[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`);
      }
      const dismissed = await dismissInfoDialogs(cdp);
      if (dismissed) {
        await emitProgress(cdp, state.pageId, state.pageTitle, `自动关闭提示弹窗（${dismissed}）`, onProgress);
        await sleepWithAbort(500, signal);
        continue;
      }
    }
    if (state.pageId === 'explain') {
      await clickButtonByText(cdp, ['立即办理']);
      await emitProgress(cdp, 'explain', '事项说明（父亲授权）', '已点击「立即办理」', onProgress);
      await sleepWithAbort(1400, signal);
      continue;
    }
    if (state.pageId === 'accredit') {
      await fillInputByLabel(cdp, ['母亲姓名', '姓名'], motherName);
      await fillInputByLabel(cdp, ['身份证', '证件号码'], pair.motherIdCard);
      await checkVisibleAgreements(cdp);
      await sleepWithAbort(500, signal);
      const clicked = await clickButtonByText(cdp, ['下一步', '确认授权']);
      if (clicked) submittedAuth = true;
      await emitProgress(cdp, 'accredit', '父亲授权页', `已填写母亲信息（${motherName}）并提交授权`, onProgress);
      await sleepWithAbort(1600, signal);
      continue;
    }
    if (submittedAuth && state.pageId !== 'unknown') {
      await emitProgress(cdp, state.pageId, state.pageTitle, '父亲授权确认完成', onProgress);
      return;
    }
    await sleepWithAbort(800, signal);
  }
  const last = await detectPageState(cdp);
  await emitProgress(cdp, last.pageId, last.pageTitle, '父亲授权超时未完成，已熔断', onProgress);
  throw new Error(`[父亲授权] 超时未进入授权完成态（当前停留：${last.pageTitle} / ${last.pageId}）`);
}

export async function runMotherFormStateMachine(options: {
  cdp: CdpSession;
  env: LoginEnv;
  explainUrl: string;
  pair: BirthE2ePair;
  overrides: BirthE2eOverrides;
  signal: AbortSignal;
  isSaveHit: () => boolean;
  onProgress: ProgressCb;
  onLog: (level: 'info' | 'warn', msg: string) => void;
}) {
  const { cdp, env, explainUrl, pair, overrides, signal, isSaveHit, onProgress, onLog } = options;
  const fatherName = cleanPersonName(pair.fatherName);
  const sampleUploadPath = join(import.meta.dirname, 'birth-e2e-assets', 'sample-upload.jpg');
  const givenNameFirst = ['子', '沐', '思', '明', '安', '语', '嘉', '星', '知', '清', '景', '舒', '奕', '乐', '云', '林', '若', '辰', '锦', '承'];
  const givenNameSecond = ['涵', '宸', '瑶', '轩', '然', '桐', '佑', '辰', '行', '禾', '澄', '月', '安', '舒', '溪', '阳', '宁', '远', '谦', '畅'];
  const runBabyGivenName =
    givenNameFirst[Math.floor(Math.random() * givenNameFirst.length)] +
    givenNameSecond[Math.floor(Math.random() * givenNameSecond.length)];

  await navigateAndWait(cdp, explainUrl, signal, 1800);
  await emitProgress(cdp, 'explain', '事项说明', '已进入出生一件事解读页', onProgress);

  const pageRetries = new Map<string, number>();
  let lastReportedPageId = '';
  let tab8ClickedPlus = false;
  let tab8ViewedDetail = false;
  let tab8AgreedCustom = false;
  let motherSignDone = false;

  for (let tick = 0; tick < 65; tick++) {
    if (env === 'production' && isSaveHit()) {
      onLog('info', '生产环境 --trim 安全护栏生效：已命中首个 saveBornData 200，立即止步');
      await emitProgress(cdp, 'form-tab8', '附件与签章提交', '命中生产安全护栏自动止步', onProgress);
      return;
    }

    const state = await detectPageState(cdp);
    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);

    if (state.pageId !== 'unknown' && state.pageId !== lastReportedPageId) {
      lastReportedPageId = state.pageId;
      await emitProgress(cdp, state.pageId, state.pageTitle, `已进入「${state.pageTitle}」`, onProgress);
    }

    if (state.pageId === 'success') {
      await emitProgress(cdp, 'success', '提交成功', '母亲填报已提交成功', onProgress);
      return;
    }

    if (state.hasDialog) {
      const dlg = formatDialogText(state.dialogText);
      const isValidationDialog = /请将|填写完整|必填|不能为空|请选择/.test(dlg);
      if (isErrorDialogText(state.dialogText)) {
        const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
        onLog('warn', msg);
        await emitProgress(cdp, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(msg);
      }
      if (isValidationDialog && retries >= 2) {
        const msg = `[${state.pageTitle}] 表单校验拦截：「${dlg}」`;
        onLog('warn', msg);
        await emitProgress(cdp, state.pageId, state.pageTitle, `校验拦截熔断：${dlg}`, onProgress);
        throw new Error(msg);
      }
      const dismissed = await dismissInfoDialogs(cdp);
      if (dismissed) {
        onLog('info', `[${state.pageTitle}] 关闭提示弹窗（${dismissed}）：${dlg}`);
        await emitProgress(cdp, state.pageId, state.pageTitle, `关闭弹窗（${dismissed}）`, onProgress);
        await sleepWithAbort(600, signal);
        continue;
      }
    }

    if (retries > 4 && state.pageId !== 'unknown') {
      const msg = `在「${state.pageTitle}」(${state.pageId}) 连续 4 轮未推进，可能存在必填项未通过或页面卡住，已熔断`;
      onLog('warn', msg);
      await emitProgress(cdp, state.pageId, state.pageTitle, msg, onProgress);
      throw new Error(msg);
    }

    if (state.pageId === 'explain') {
      await clickButtonByText(cdp, ['立即办理']);
      onLog('info', '[事项说明] 点击「立即办理」');
      await emitProgress(cdp, 'explain', '事项说明', '点击「立即办理」', onProgress);
      await sleepWithAbort(1400, signal);
      continue;
    }

    if (state.pageId === 'accredit') {
      await checkVisibleAgreements(cdp);
      await fillInputByLabel(cdp, ['父亲姓名', '配偶姓名'], fatherName);
      await fillInputByLabel(cdp, ['身份证', '证件号码'], pair.fatherIdCard);
      await fillInputByLabel(cdp, ['联系电话', '手机号'], pair.fatherPhone);
      await sleepWithAbort(450, signal);
      await clickButtonByText(cdp, ['下一步']);
      onLog('info', `[母亲授权确认] 已填入父亲信息（${fatherName}）并点击下一步`);
      await emitProgress(cdp, 'accredit', '母亲授权确认', `填入父亲三要素（${fatherName}）并推进`, onProgress);
      await sleepWithAbort(1500, signal);
      continue;
    }

    if (state.pageId === 'precheck') {
      await clickButtonByText(cdp, ['下一步']);
      onLog('info', '[条件预检] 点击下一步');
      await emitProgress(cdp, 'precheck', '条件预检', '预检通过，点击下一步', onProgress);
      await sleepWithAbort(1400, signal);
      continue;
    }

    if (state.pageId === 'material') {
      const uploaded = await uploadMaterialFile(cdp, sampleUploadPath);
      await sleepWithAbort(1000, signal);
      await clickButtonByText(cdp, ['下一步']);
      onLog('info', `[母亲上传材料] ${uploaded ? '已上传样例图' : '沿用已有材料'}并点击下一步`);
      await emitProgress(cdp, 'material', '母亲上传材料', uploaded ? '上传样例图并点击下一步' : '点击下一步', onProgress);
      await sleepWithAbort(1400, signal);
      continue;
    }

    if (state.pageId === 'guide') {
      await cdp.eval(`(() => {
        const isVis = el => el && el.getBoundingClientRect().height > 4;
        const radios = Array.from(document.querySelectorAll('.van-radio, [role="radio"], label')).filter(isVis);
        for (const r of radios) {
          const t = (r.innerText || '').trim();
          if (t === '需要' || t === '是') r.click();
        }
      })()`);
      await checkVisibleAgreements(cdp);
      await sleepWithAbort(350, signal);
      await clickButtonByText(cdp, ['同意', '下一步']);
      await sleepWithAbort(400, signal);
      await clickButtonByText(cdp, ['下一步']);
      onLog('info', '[智能引导与填报须知] 已勾选办理选项与须知并推进');
      await emitProgress(cdp, 'guide', '智能引导与填报须知', '已勾选办理选项并推进', onProgress);
      await sleepWithAbort(1400, signal);
      continue;
    }

    if (state.pageId === 'continue-overlay') {
      await checkVisibleAgreements(cdp);
      await sleepWithAbort(300, signal);
      await clickButtonByText(cdp, ['继续办理', '下一步']);
      onLog('info', '[选择婴儿 / 继续办理] 已确认并点击继续办理');
      await emitProgress(cdp, 'continue-overlay', '选择婴儿 / 继续办理', '点击「继续办理」', onProgress);
      await sleepWithAbort(1500, signal);
      continue;
    }

    if (state.pageId.startsWith('form-tab')) {
      const motherClean = cleanPersonName(pair.motherName);
      const fatherSurname = fatherName ? fatherName.slice(0, 1) : '';
      const motherSurname = motherClean ? motherClean.slice(0, 1) : '';
      let babyNameValue = overrides.babyName?.trim() || '';
      if (!babyNameValue) {
        const settleType = await cdp.eval<string>(`(() => {
          const cells = Array.from(document.querySelectorAll('.van-cell, .van-field'));
          const target = cells.find(c => (c.innerText || '').includes('婴儿落户类型'));
          if (!target) return '';
          const inp = target.querySelector('input');
          return String(inp?.value || target.innerText || '').trim();
        })()`);
        const surname = /随母/.test(settleType) ? (motherSurname || fatherSurname) : (fatherSurname || motherSurname);
        babyNameValue = `${surname || '张'}${runBabyGivenName}`;
      }
      if (state.pageId === 'form-tab2' && !overrides.babyName?.trim()) {
        const expectedSurname = babyNameValue.slice(0, 1);
        const currentBabyName = await cdp.eval<string>(`(() => {
          const cells = Array.from(document.querySelectorAll('.van-cell, .van-field'));
          const target = cells.find(c => (c.innerText || '').includes('婴儿姓名'));
          const inp = target?.querySelector('input');
          return String(inp?.value || '').trim();
        })()`);
        if (
          !currentBabyName ||
          currentBabyName === '测试宝宝' ||
          currentBabyName.endsWith('宝宝') ||
          (expectedSurname && !currentBabyName.startsWith(expectedSurname))
        ) {
          await fillInputByLabel(cdp, ['婴儿姓名', '新生儿姓名'], babyNameValue, false);
          await emitProgress(cdp, state.pageId, state.pageTitle, `已按随父/随母姓随机生成「婴儿姓名」= ${babyNameValue}`, onProgress);
        }
      }
      const defaults: Record<string, string> = {
        产妇职业: '测试产妇职业',
        产妇工作单位: '上海测试单位',
        配偶职业: '测试配偶职业',
        配偶工作单位: '上海测试单位',
        现居地址门牌号: '68号',
        婴儿姓名: babyNameValue,
        银行账号: overrides.bankCardNo || '6222021001001234567',
        开户行: overrides.bankName || '',
        收件人: overrides.receiverName || cleanPersonName(pair.motherName),
        收件手机: overrides.receiverPhone || pair.motherPhone,
        收件地址: overrides.receiverAddress || '上海市浦东新区测试路88号',
      };

      if (state.pageId === 'form-tab8') {
        // 0) 若页面正在显示可见的 Loading Toast（且尚未弹出 PDF 预览/去签章浮层），先等待不乱点
        const loadingText = await cdp.eval<string>(`(() => {
          const isVis = el => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
          };
          const hasPreview = Array.from(document.querySelectorAll('.tb-preview-mobile, #pdf-container')).some(isVis);
          if (hasPreview) return '';
          const toast = Array.from(document.querySelectorAll('.van-toast--loading')).find(isVis);
          if (!toast) return '';
          return (toast.innerText || '正在加载中').replace(/\\s+/g, ' ').trim() || '正在加载中';
        })()`);
        if (loadingText) {
          pageRetries.set('form-tab8', Math.max(1, retries - 1));
          await emitProgress(cdp, 'form-tab8', '附件与签章提交', `${loadingText}，耐心等待中…`, onProgress);
          await sleepWithAbort(1200, signal);
          continue;
        }

        // 0.5) 签章完成后的已签 PDF 预览弹窗或样证详情弹窗（.tb-upload-mobile__preview-pdf / .van-popup）直接点「返回/关闭」回到 Tab 8 提交页
        if (motherSignDone) {
          const closedSignedPreview = await cdp.eval<string | null>(`(() => {
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const popup = Array.from(document.querySelectorAll('.tb-upload-mobile__preview-pdf, .van-popup--center, .van-popup')).find(
              el => isVis(el) && !el.classList.contains('van-dialog') && !el.classList.contains('van-toast'),
            );
            if (!popup) return null;
            const retBtn = Array.from(popup.querySelectorAll('button, .van-button')).find(
              b => isVis(b) && !b.disabled && /^(返回|关闭|关闭样证|我已核对|确认无误|确定|完成)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()),
            );
            if (retBtn) {
              const label = (retBtn.innerText || '').replace(/\\s+/g, '').trim();
              retBtn.click();
              return label;
            }
            const closeIcon = Array.from(document.querySelectorAll('.van-popup__close-icon')).find(isVis);
            if (closeIcon) {
              closeIcon.click();
              return '关闭图标';
            }
            return null;
          })()`);
          if (closedSignedPreview) {
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 关闭预览/样证弹窗（${closedSignedPreview}）`);
            await emitProgress(cdp, 'form-tab8', '附件与签章提交', `已关闭预览/样证弹窗（${closedSignedPreview}）`, onProgress);
            await sleepWithAbort(800, signal);
            continue;
          }
        }

        // 0.6) 尚未签章且登记表 PDF 预览弹窗已打开（.tb-preview-mobile），优先点击「去签章 / 去签名 / 确认签署」
        if (!motherSignDone) {
          const previewSignBtn = await cdp.eval<string | null>(`(() => {
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const popup = Array.from(document.querySelectorAll('.van-popup--center, .tb-preview-mobile, .van-popup')).find(
              el => isVis(el) && (el.classList.contains('tb-preview-mobile') || Boolean(el.querySelector('.tb-preview-mobile, #pdf-container'))),
            );
            if (!popup) return null;
            const btns = Array.from(popup.querySelectorAll('button, .van-button, [role="button"]')).filter(isVis);
            const target = btns.find(b => !b.disabled && /^(去签章|去签名|电子签章|手写签名|确认签署|关闭样证|我已核对|确认无误)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()));
            if (!target) return null;
            const label = (target.innerText || '').replace(/\\s+/g, '').trim();
            target.click();
            return label;
          })()`);
          if (previewSignBtn) {
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 登记表预览弹窗已就绪，点击「${previewSignBtn}」`);
            await emitProgress(cdp, 'form-tab8', '附件与签章提交', `登记表预览已生成，点击「${previewSignBtn}」`, onProgress);
            await sleepWithAbort(1400, signal);
            continue;
          }
        }

        const closedModal = await clickButtonByText(cdp, ['关闭样证', '我已核对', '确认无误', '关闭']);
        if (closedModal) {
          pageRetries.set('form-tab8', 1);
          await emitProgress(cdp, 'form-tab8', '附件与签章提交', `已确认「${closedModal}」`, onProgress);
          await sleepWithAbort(600, signal);
        }

        // 1) 若存在「《出生一件事办理登记表》请点击“+”号，生成表单并进行核对」，先点「+」并耐心等待生成完成（最长 60s）
        if (!tab8ClickedPlus) {
          const plusPos = await cdp.eval<{ found: boolean; x: number; y: number } | null>(`(() => {
            const bodyText = document.body?.innerText || '';
            if (!/生成表单|办理登记表/.test(bodyText)) return { found: false, x: 0, y: 0 };
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const candidates = Array.from(
              document.querySelectorAll('.van-icon-plus, .van-uploader__upload, [class*="plus"], [class*="add"], [class*="upload"]'),
            ).filter(el => {
              if (!isVis(el)) return false;
              const r = el.getBoundingClientRect();
              return r.width >= 16 && r.width <= 160 && r.height >= 16 && r.height <= 160;
            });
            const hintEl = Array.from(document.querySelectorAll('div, p, span')).find(
              el => isVis(el) && el.children.length <= 2 && /请点击.*生成表单|出生一件事办理登记表/.test(el.innerText || ''),
            );
            let target = candidates[0] || null;
            if (hintEl && candidates.length > 1) {
              const hr = hintEl.getBoundingClientRect();
              target = candidates.sort((a, b) => {
                const ra = a.getBoundingClientRect();
                const rb = b.getBoundingClientRect();
                return Math.abs(ra.top - hr.top) - Math.abs(rb.top - hr.top);
              })[0];
            }
            if (!target && hintEl) {
              const card = hintEl.closest('div')?.parentElement || hintEl.parentElement;
              const icon = card ? Array.from(card.querySelectorAll('i, svg, img, span, div')).find(el => {
                if (!isVis(el)) return false;
                const r = el.getBoundingClientRect();
                const t = (el.innerText || '').trim();
                return (t === '+' || t === '＋' || el.tagName === 'I' || el.tagName === 'SVG' || el.tagName === 'IMG') && r.width >= 16 && r.width <= 140 && r.height >= 16 && r.height <= 140;
              }) : null;
              target = icon || null;
            }
            if (!target) return { found: false, x: 0, y: 0 };
            target.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = target.getBoundingClientRect();
            return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          })()`);
          if (plusPos?.found) {
            tab8ClickedPlus = true;
            pageRetries.set('form-tab8', 1);
            await sleepWithAbort(180, signal);

            // 精准监听套打生成接口 POST /api/v1/born/mother/print（同时兼容兜底在途业务接口）
            const PRINT_API_PATH = '/api/v1/born/mother/print';
            let printReqId = '';
            let printFinishedAt = 0;
            let printBodyChecked = false;
            let printFailedMsg = '';
            let printSuccessSummary = '';

            const inFlight = new Map<string, string>();
            let seenApiCount = 0;
            let lastApiFinishedAt = 0;
            let failedApiMsg = '';

            const toShortApi = (rawUrl: string) => {
              try {
                const u = new URL(rawUrl);
                const parts = u.pathname.split('/').filter(Boolean);
                return '/' + parts.slice(-2).join('/');
              } catch {
                return rawUrl.slice(-40);
              }
            };
            const isIgnoredAuxApi = (url: string) =>
              /(accessLog|bury|track|monitor|analytics|metrics|beacon|reportLog|behaviorLog)/i.test(url);
            const isTrackedApi = (url: string, type: string) => {
              if (!url || /\.(js|css|png|jpg|jpeg|svg|woff2?|ico)(\?|$)/i.test(url)) return false;
              if (isIgnoredAuxApi(url)) return false;
              return type === 'XHR' || type === 'Fetch' || url.includes('/api/') || url.includes('onething') || url.includes('born');
            };
            const offReq = cdp.on('Network.requestWillBeSent', params => {
              const req = params.request as { url?: string } | undefined;
              const reqId = String(params.requestId || '');
              const type = String(params.type || '');
              if (reqId && req?.url && isTrackedApi(req.url, type)) {
                seenApiCount += 1;
                inFlight.set(reqId, toShortApi(req.url));
                if (req.url.includes(PRINT_API_PATH)) {
                  printReqId = reqId;
                  printFinishedAt = 0;
                  printBodyChecked = false;
                }
              }
            });
            const offResp = cdp.on('Network.responseReceived', params => {
              const reqId = String(params.requestId || '');
              const resp = params.response as { url?: string; status?: number } | undefined;
              if (reqId && inFlight.has(reqId) && resp && typeof resp.status === 'number' && resp.status >= 400) {
                const err = `${inFlight.get(reqId)} 返回 HTTP ${resp.status}`;
                if (reqId === printReqId) {
                  printFailedMsg = err;
                } else if (resp.url && /\/born\/|\/onething-born/.test(resp.url)) {
                  failedApiMsg = err;
                } else {
                  onLog('warn', `[附件与签章提交] 忽略非业务辅助接口异常：${err}`);
                }
              }
            });
            const offDone = cdp.on('Network.loadingFinished', params => {
              const reqId = String(params.requestId || '');
              if (reqId && inFlight.delete(reqId)) {
                const now = Date.now();
                lastApiFinishedAt = now;
                if (reqId === printReqId) {
                  printFinishedAt = now;
                }
              }
            });
            const offFail = cdp.on('Network.loadingFailed', params => {
              const reqId = String(params.requestId || '');
              if (reqId && inFlight.has(reqId)) {
                const err = `${inFlight.get(reqId)} 请求失败（${String(params.errorText || 'network error')}）`;
                if (reqId === printReqId) printFailedMsg = err;
                else failedApiMsg = err;
                inFlight.delete(reqId);
                const now = Date.now();
                lastApiFinishedAt = now;
                if (reqId === printReqId) printFinishedAt = now;
              }
            });

            try {
              await dispatchPointerAction(cdp, { type: 'click', x: plusPos.x, y: plusPos.y });
              onLog('info', `[附件与签章提交] 已点击「+」，正在监听套打接口 ${PRINT_API_PATH}`);
              await emitProgress(cdp, 'form-tab8', '附件与签章提交', '已点击「+」，监听 /born/mother/print 套打接口…', onProgress);

              const waitStart = Date.now();
              let lastReportedSec = -1;
              // 只要检测到 /born/mother/print 发出，耐心等待其返回（最长 60s）；未发出则 4.5s 提前退出
              while (Date.now() - waitStart < (printReqId ? 60_000 : 35_000)) {
                await sleepWithAbort(500, signal);
                const elapsedMs = Date.now() - waitStart;
                const elapsedSec = Math.round(elapsedMs / 1000);

                if (printFailedMsg || failedApiMsg) {
                  const errText = printFailedMsg || failedApiMsg;
                  const msg = `[附件与签章提交] 套打生成接口异常：${errText}`;
                  onLog('warn', msg);
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', `接口异常熔断：${errText}`, onProgress);
                  throw new Error(msg);
                }

                // 1) 精准命中 /api/v1/born/mother/print 完成：读取响应体校验 errorCode/result 与 data.files[].success
                if (printReqId && printFinishedAt > 0 && !printBodyChecked) {
                  printBodyChecked = true;
                  try {
                    const bodyRes = await cdp.send<{ body?: string; base64Encoded?: boolean }>('Network.getResponseBody', {
                      requestId: printReqId,
                    });
                    const rawText = bodyRes?.body
                      ? (bodyRes.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes.body)
                      : '';
                    if (rawText) {
                      const json = JSON.parse(rawText) as {
                        errorCode?: number | string;
                        result?: number | string;
                        message?: string;
                        errMsg?: string | null;
                        data?: {
                          files?: Array<{ templateId?: string; fileId?: string; fileName?: string; success?: boolean; message?: string }>;
                        };
                      };
                      const codeBad =
                        json.errorCode !== undefined &&
                        json.errorCode !== 0 &&
                        json.errorCode !== '0' &&
                        json.errorCode !== 200;
                      const resultBad =
                        json.result !== undefined && json.result !== 0 && json.result !== '0';
                      if (codeBad || resultBad) {
                        const reason = json.errMsg || json.message || `errorCode=${json.errorCode}, result=${json.result}`;
                        throw new Error(`[附件与签章提交] /born/mother/print 返回业务错误：${reason}`);
                      }
                      const files = Array.isArray(json.data?.files) ? json.data.files : [];
                      const failedFile = files.find(f => f && f.success === false);
                      if (failedFile) {
                        const name = failedFile.fileName || failedFile.templateId || '套打文件';
                        throw new Error(`[附件与签章提交] 套打文件「${name}」生成失败：${failedFile.message || 'success=false'}`);
                      }
                      const names = files.map(f => f.fileName || f.templateId).filter(Boolean).slice(0, 2).join('、');
                      printSuccessSummary = names || `共 ${files.length} 份文件`;
                    }
                  } catch (bodyErr) {
                    if (bodyErr instanceof Error && bodyErr.message.startsWith('[附件与签章提交]')) {
                      onLog('warn', bodyErr.message);
                      await emitProgress(cdp, 'form-tab8', '附件与签章提交', bodyErr.message, onProgress);
                      throw bodyErr;
                    }
                    // 非 JSON 或读取响应体失败时，继续按 HTTP 200 放行
                  }
                }

                if (printReqId && printFinishedAt > 0 && Date.now() - printFinishedAt >= 600) {
                  const detail = printSuccessSummary
                    ? `套打生成成功（${printSuccessSummary}，耗时 ${elapsedSec}s）`
                    : `套打接口已返回（耗时 ${elapsedSec}s）`;
                  onLog('info', `[附件与签章提交] ${detail}`);
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', detail, onProgress);
                  break;
                }

                // 2) 若未命中 print 但有其他接口全部返回，留 600ms 渲染后退出
                if (!printReqId && seenApiCount > 0 && inFlight.size === 0 && lastApiFinishedAt > 0 && Date.now() - lastApiFinishedAt >= 600) {
                  onLog('info', `[附件与签章提交] 登记表相关接口已全部返回（共 ${seenApiCount} 个，耗时 ${elapsedSec}s）`);
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', `登记表接口已返回（耗时 ${elapsedSec}s）`, onProgress);
                  break;
                }

                // 3) 若点击 4.5 秒内未触发任何接口，提前结束等待继续推进
                if (seenApiCount === 0 && elapsedMs >= 4_500) {
                  onLog('info', '[附件与签章提交] 未检测到挂起接口，结束等待继续推进');
                  break;
                }

                // 同步检查是否已出现错误弹窗或签章/预览界面
                const genState = await cdp.eval<{
                  hasErrorDialog: boolean;
                  dialogText: string;
                  hasPreviewOrModal: boolean;
                  hasCanvas: boolean;
                  submitUnlocked: boolean;
                } | null>(`(() => {
                  const isVis = el => {
                    if (!el) return false;
                    const r = el.getBoundingClientRect();
                    const s = getComputedStyle(el);
                    return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
                  };
                  const dialogEl = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
                  const dialogText = dialogEl ? (dialogEl.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : '';
                  const hasCanvas = Array.from(document.querySelectorAll('canvas')).some(el => {
                    if (!isVis(el)) return false;
                    const r = el.getBoundingClientRect();
                    return r.width >= 150 && r.height >= 80;
                  });
                  const hasPreviewOrModal = Array.from(document.querySelectorAll('button, .van-button, div, span')).some(el => {
                    if (!isVis(el) || el.children.length > 0) return false;
                    return /^(关闭样证|我已核对|确认无误|去签章|去签名|确认签署|关闭)$/.test((el.innerText || '').replace(/\\s+/g, '').trim());
                  });
                  const submitBtn = Array.from(document.querySelectorAll('button, .van-button')).find(el =>
                    /^(提交|确认提交)$/.test((el.innerText || '').replace(/\\s+/g, '').trim()),
                  );
                  const submitUnlocked = Boolean(
                    submitBtn && !submitBtn.disabled && !submitBtn.classList.contains('birth-submit--disabled') && !submitBtn.classList.contains('van-button--disabled'),
                  );
                  return { hasErrorDialog: Boolean(dialogEl), dialogText, hasPreviewOrModal, hasCanvas, submitUnlocked };
                })()`);

                if (genState?.hasErrorDialog && isErrorDialogText(genState.dialogText)) {
                  const msg = `[附件与签章提交] 生成登记表弹出异常提示：「${genState.dialogText}」`;
                  onLog('warn', msg);
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', `生成异常熔断：${genState.dialogText}`, onProgress);
                  throw new Error(msg);
                }
                if (!printReqId && (genState?.hasCanvas || genState?.hasPreviewOrModal || genState?.submitUnlocked)) {
                  onLog('info', `[附件与签章提交] 页面已就绪（耗时 ${elapsedSec}s）`);
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', `登记表已就绪（耗时 ${elapsedSec}s）`, onProgress);
                  break;
                }

                if (elapsedSec >= 2 && elapsedSec !== lastReportedSec && elapsedSec % 2 === 0) {
                  lastReportedSec = elapsedSec;
                  const label = printReqId
                    ? `等待套打接口 /mother/print 返回（已耗时 ${elapsedSec}s）`
                    : (() => {
                        const activeApi = Array.from(inFlight.values())[0];
                        return activeApi
                          ? `等待接口 ${activeApi} 返回（已耗时 ${elapsedSec}s）`
                          : `等待登记表生成（已耗时 ${elapsedSec}s）`;
                      })();
                  await emitProgress(cdp, 'form-tab8', '附件与签章提交', label, onProgress);
                }
              }
            } finally {
              offReq();
              offResp();
              offDone();
              offFail();
            }
            continue;
          }
        }

        // 2) 勾选「我已知悉，同意授权后台自动完成材料签署」等确认框
        const checkedCount = await checkVisibleAgreements(cdp);
        if (checkedCount > 0) {
          pageRetries.set('form-tab8', 1);
          onLog('info', `[附件与签章提交] checkVisibleAgreements 已勾选 ${checkedCount} 项`);
          await emitProgress(cdp, 'form-tab8', '附件与签章提交', `已勾选 ${checkedCount} 项承诺/确认框`, onProgress);
          await sleepWithAbort(500, signal);
        } else if (!tab8AgreedCustom) {
          const agreeInfo = await cdp.eval<{
            found: boolean;
            x: number;
            y: number;
            targetDesc: string;
            rowHtml: string;
          } | null>(`(() => {
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const matches = Array.from(document.querySelectorAll('div, span, p, label'))
              .filter(item => isVis(item) && /我已知悉.*同意授权/.test((item.innerText || '').trim()));
            const textEl = matches.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
            if (!textEl) return { found: false, x: 0, y: 0, targetDesc: 'none', rowHtml: '' };
            const row = textEl.parentElement || textEl;
            const icon = Array.from(row.querySelectorAll('input[type="checkbox"], .van-checkbox, .van-checkbox__icon, .van-icon, i, img, svg, [class*="check"], [class*="agree"], [class*="icon"]'))
              .find(el => isVis(el) && el.getBoundingClientRect().width <= 48 && el.getBoundingClientRect().height <= 48);
            const clickTarget = icon || textEl;
            clickTarget.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = clickTarget.getBoundingClientRect();
            const x = icon ? Math.round(r.left + r.width / 2) : Math.round(r.left + 12);
            const y = Math.round(r.top + r.height / 2);
            return {
              found: true,
              x,
              y,
              targetDesc: clickTarget.tagName + '.' + String(clickTarget.className || '').trim().replace(/\\s+/g, '.'),
              rowHtml: (row.outerHTML || '').replace(/\\s+/g, ' ').slice(0, 260),
            };
          })()`);
          if (agreeInfo?.found) {
            tab8AgreedCustom = true;
            pageRetries.set('form-tab8', 1);
            await sleepWithAbort(150, signal);
            await dispatchPointerAction(cdp, { type: 'click', x: agreeInfo.x, y: agreeInfo.y });
            await sleepWithAbort(450, signal);
            let stillDisabled = await cdp.eval<boolean>(`(() => {
              const btn = Array.from(document.querySelectorAll('button, .van-button')).find(el => /^(提交|确认提交)$/.test((el.innerText || '').replace(/\\s+/g, '').trim()));
              return Boolean(btn && (btn.disabled || btn.classList.contains('birth-submit--disabled') || btn.classList.contains('van-button--disabled')));
            })()`);
            if (stillDisabled) {
              await dispatchTouchTap(cdp, agreeInfo.x, agreeInfo.y, signal);
              await sleepWithAbort(450, signal);
              stillDisabled = await cdp.eval<boolean>(`(() => {
                const btn = Array.from(document.querySelectorAll('button, .van-button')).find(el => /^(提交|确认提交)$/.test((el.innerText || '').replace(/\\s+/g, '').trim()));
                return Boolean(btn && (btn.disabled || btn.classList.contains('birth-submit--disabled') || btn.classList.contains('van-button--disabled')));
              })()`);
            }
            onLog(
              'info',
              `[附件与签章提交] 点击同意授权(${agreeInfo.x},${agreeInfo.y}) target=${agreeInfo.targetDesc} submitDisabled=${stillDisabled} html=${agreeInfo.rowHtml}`,
            );
            await emitProgress(cdp, 'form-tab8', '附件与签章提交', '已勾选「我已知悉，同意授权后台自动完成材料签署」', onProgress);
          }
        }

        // 2.5) 提交前必须先点击一次「出生医学证明样证 · 查看详情」完成样证核对，否则提交会弹「请仔细核对样证」拦截
        if (motherSignDone && !tab8ViewedDetail) {
          const detailClicked = await clickButtonByText(cdp, ['查看详情', '查看样证', '核对样证']);
          if (detailClicked) {
            tab8ViewedDetail = true;
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 提交前先点击「${detailClicked}」核对出生医学证明样证`);
            await emitProgress(cdp, 'form-tab8', '附件与签章提交', `先点击「${detailClicked}」核对样证`, onProgress);
            await sleepWithAbort(1200, signal);
            continue;
          }
        }

        // 3) 若提交按钮仍置灰，依次尝试「去签章 / 去签名 / 查看详情」等前置核对动作；绝不盲点置灰按钮
        const submitDisabled = await cdp.eval<boolean>(`(() => {
          const btn = Array.from(document.querySelectorAll('button, .van-button')).find(el => /^(提交|确认提交)$/.test((el.innerText || '').replace(/\\s+/g, '').trim()));
          if (!btn) return false;
          return Boolean(btn.disabled) || btn.classList.contains('birth-submit--disabled') || btn.classList.contains('van-button--disabled');
        })()`);
        if (submitDisabled) {
          const preTargets = ['去签章', '去签名', '电子签章', '手写签名', '查看样证', '核对样证'];
          if (!tab8ViewedDetail) preTargets.push('查看详情');
          const preAction = await clickButtonByText(cdp, preTargets);
          if (preAction) {
            if (preAction === '查看详情') tab8ViewedDetail = true;
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 提交按钮置灰，先点击「${preAction}」`);
            await emitProgress(cdp, 'form-tab8', '附件与签章提交', `点击前置操作「${preAction}」`, onProgress);
            await sleepWithAbort(1400, signal);
            continue;
          }
          await emitProgress(cdp, 'form-tab8', '附件与签章提交', '等待提交按钮解锁…', onProgress);
          await sleepWithAbort(2000, signal);
          continue;
        }
        const submitRun = await runActionAndWaitForApis({
          cdp,
          signal,
          trigger: () => clickButtonByText(cdp, ['提交', '提 交', '确认提交']),
          maxWaitMs: 30_000,
          settleMs: 900,
          noApiGraceMs: 2_000,
        });
        const submitted = submitRun.result;
        onLog('info', `[附件与签章提交] ${submitted ? `点击「${submitted}」，接口 ${submitRun.seenCount} 个(${submitRun.elapsedMs}ms)` : '等待提交按钮解锁'}`);
        await emitProgress(cdp, 'form-tab8', '附件与签章提交', submitted ? `点击「${submitted}」` : '提交按钮尚未解锁', onProgress);
        continue;
      }

      const filledCount = await fillEmptyPickersAndInputs(
        cdp,
        signal,
        defaults,
        async actionText => {
          await emitProgress(cdp, state.pageId, state.pageTitle, actionText, onProgress);
        },
        onLog,
      );
      if (filledCount > 0 && retries < 3) {
        pageRetries.set(state.pageId, 1);
      }
      if (state.pageId === 'form-tab4' || state.pageId === 'form-tab5') {
        const verifyRun = await runActionAndWaitForApis({
          cdp,
          signal,
          trigger: () => clickButtonByText(cdp, ['核对银行账号', '银行卡核验']),
          urlPatterns: ['bank-card/verify', '/born/mother/bank', '/api/'],
          maxWaitMs: 12_000,
          settleMs: 500,
          noApiGraceMs: 1_200,
        });
        const verified = verifyRun.result;
        if (verified) {
          const sec = (verifyRun.elapsedMs / 1000).toFixed(1);
          onLog('info', `[${state.pageTitle}] 已点击「${verified}」并等待核验接口返回（${sec}s）`);
          await emitProgress(cdp, state.pageId, state.pageTitle, `「${verified}」核验完成（${sec}s）`, onProgress);
          const postVerifyState = await detectPageState(cdp);
          if (postVerifyState.hasDialog && !isErrorDialogText(postVerifyState.dialogText)) {
            const dismissed = await dismissInfoDialogs(cdp);
            if (dismissed) {
              await emitProgress(cdp, state.pageId, state.pageTitle, `银行卡核验提示已确认（${dismissed}）`, onProgress);
              await sleepWithAbort(400, signal);
            }
          }
        }
      }
      if (state.pageId === 'form-tab6') {
        await checkVisibleAgreements(cdp);
      }
      const nextRun = await runActionAndWaitForApis({
        cdp,
        signal,
        trigger: () => clickButtonByText(cdp, ['下一步']),
        maxWaitMs: 8_000,
        settleMs: 450,
        noApiGraceMs: 1_000,
      });
      const nextClicked = nextRun.result;
      onLog('info', `[${state.pageTitle}] 已实填 ${filledCount} 项空白字段${nextClicked ? '，点击下一步' : ''}`);
      await emitProgress(
        cdp,
        state.pageId,
        state.pageTitle,
        nextClicked
          ? (filledCount > 0 ? `已填报 ${filledCount} 项并点击「下一步」` : '点击「下一步」校验并推进')
          : `已检查本页（填报 ${filledCount} 项）`,
        onProgress,
      );
      continue;
    }

    if (state.pageId === 'sign-pad') {
      const drawn = await drawSignatureOnCanvas(cdp, signal);
      await sleepWithAbort(350, signal);
      const signRun = await runActionAndWaitForApis({
        cdp,
        signal,
        trigger: () =>
          cdp.eval<string | null>(`(() => {
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const scope = document.querySelector('.tb-seal-mobile') || document;
            const btns = Array.from(scope.querySelectorAll('button, .van-button')).filter(isVis);
            const target = btns.find(
              b => !b.disabled && !b.classList.contains('van-button--disabled') && /^(提交|确定|确认签章)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()),
            );
            if (!target) return null;
            const label = (target.innerText || '').replace(/\\s+/g, '').trim();
            target.click();
            return label;
          })()`),
        maxWaitMs: 60_000,
        settleMs: 1_000,
        noApiGraceMs: 2_000,
      });
      const clicked = signRun.result || (await clickButtonByText(cdp, ['提 交', '确定', '确认签章']));
      if (signRun.seenCount > 0) {
        motherSignDone = true;
        pageRetries.set('sign-pad', 1);
      }
      onLog('info', `[母亲电子签章] 画布绘制=${drawn}，点击「${clicked || '未解锁'}」，接口 ${signRun.seenCount} 个(${signRun.elapsedMs}ms)`);
      await emitProgress(cdp, 'sign-pad', '母亲电子签章', clicked ? `已完成手写签名并提交（耗时 ${(signRun.elapsedMs / 1000).toFixed(1)}s）` : '已完成手写签名，等待提交按钮解锁', onProgress);
      continue;
    }

    await sleepWithAbort(800, signal);
  }

  const last = await detectPageState(cdp);
  if (isSaveHit() || last.pageId === 'success') return;
  const msg = `[母亲填报] 超过最大步数仍未到达提交成功页（当前停留：${last.pageTitle} / ${last.pageId}），已熔断`;
  await emitProgress(cdp, last.pageId, last.pageTitle, msg, onProgress);
  throw new Error(msg);
}

export async function runFatherSignStateMachine(options: {
  cdp: CdpSession;
  explainUrl: string;
  signal: AbortSignal;
  onProgress: ProgressCb;
  onLog: (level: 'info' | 'warn', msg: string) => void;
}) {
  const { cdp, explainUrl, signal, onProgress, onLog } = options;
  await navigateAndWait(cdp, explainUrl, signal, 1800);
  await emitProgress(cdp, 'explain', '事项说明（父亲签章）', '已打开签章入口页', onProgress);

  const pageRetries = new Map<string, number>();
  for (let tick = 0; tick < 15; tick++) {
    const state = await detectPageState(cdp);
    if (state.hasDialog && isErrorDialogText(state.dialogText)) {
      const dlg = formatDialogText(state.dialogText);
      const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
      onLog('warn', msg);
      await emitProgress(cdp, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
      throw new Error(msg);
    }
    if (
      state.pageId === 'sign-success' ||
      state.pageId === 'success' ||
      /签章成功|签署成功|办件提交成功/.test(state.dialogText)
    ) {
      await dismissInfoDialogs(cdp);
      onLog('info', '[父亲签章] 签章成功弹窗已确认（数据正式提交）');
      await emitProgress(cdp, 'sign-success', '签章成功', '父亲签章闭环完成，数据正式提交', onProgress);
      return;
    }
    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);
    if (retries > 4 && state.pageId !== 'unknown') {
      const msg = `[父亲签章] 在「${state.pageTitle}」(${state.pageId}) 停留超过 4 轮未推进，已熔断`;
      onLog('warn', msg);
      await emitProgress(cdp, state.pageId, state.pageTitle, msg, onProgress);
      throw new Error(msg);
    }
    if (state.pageId === 'explain') {
      await clickButtonByText(cdp, ['签章办件']);
      onLog('info', '[事项说明] 点击「签章办件」');
      await emitProgress(cdp, 'explain', '事项说明（父亲签章）', '点击「签章办件」', onProgress);
      await sleepWithAbort(1500, signal);
      continue;
    }
    if (state.pageId === 'book-list') {
      const clicked = await clickButtonByText(cdp, ['去签名', '去签章']);
      if (!clicked) {
        const msg = '[待签章办件列表] 未发现待签办件「去签名」按钮，已熔断';
        onLog('warn', msg);
        await emitProgress(cdp, 'book-list', '待签章办件列表', msg, onProgress);
        throw new Error(msg);
      }
      onLog('info', `[待签章办件列表] 点击「${clicked}」`);
      await emitProgress(cdp, 'book-list', '待签章办件列表', `点击「${clicked}」进入签章`, onProgress);
      await sleepWithAbort(1500, signal);
      continue;
    }
    if (state.pageId === 'pdf-preview') {
      await clickButtonByText(cdp, ['签章', '确认签章']);
      onLog('info', '[签章材料 PDF 预览] 点击「签章」');
      await emitProgress(cdp, 'pdf-preview', '签章材料 PDF 预览', '预览确认后点击「签章」', onProgress);
      await sleepWithAbort(1200, signal);
      continue;
    }
    if (state.pageId === 'sign-pad') {
      const drawn = await drawSignatureOnCanvas(cdp, signal);
      await sleepWithAbort(350, signal);
      const signRun = await runActionAndWaitForApis({
        cdp,
        signal,
        trigger: () =>
          cdp.eval<string | null>(`(() => {
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const scope = document.querySelector('.tb-seal-mobile') || document;
            const btns = Array.from(scope.querySelectorAll('button, .van-button')).filter(isVis);
            const target = btns.find(
              b => !b.disabled && !b.classList.contains('van-button--disabled') && /^(提交|确定|确认签章)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()),
            );
            if (!target) return null;
            const label = (target.innerText || '').replace(/\\s+/g, '').trim();
            target.click();
            return label;
          })()`),
        maxWaitMs: 45_000,
        settleMs: 900,
        noApiGraceMs: 2_000,
      });
      const clicked = signRun.result || (await clickButtonByText(cdp, ['提 交', '提交', '确认签章']));
      onLog('info', `[手写签名板] 画布绘制=${drawn}，点击「${clicked || '未解锁'}」，接口 ${signRun.seenCount} 个(${signRun.elapsedMs}ms)`);
      await emitProgress(cdp, 'sign-pad', '手写签名板', clicked ? `自动完成手写签名并点击「${clicked}」` : '自动完成手写签名', onProgress);
      continue;
    }
    await sleepWithAbort(800, signal);
  }
  const last = await detectPageState(cdp);
  const msg = `[父亲签章] 未到达「签章成功」页面（当前停留：${last.pageTitle} / ${last.pageId}），已熔断`;
  await emitProgress(cdp, last.pageId, last.pageTitle, msg, onProgress);
  throw new Error(msg);
}

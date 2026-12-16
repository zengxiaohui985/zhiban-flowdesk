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

  on(method: string, fn: (params: Record<string, unknown>) => void) {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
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
        const activeTab = Array.from(document.querySelectorAll('.van-tab--active, .active, [aria-selected="true"], .step-active, .tab-active'))
          .filter(isVis)
          .map(el => (el.innerText || '').trim())
          .join(' ');
        const probe = activeTab + ' ' + text.slice(0, 400);
        if (/附件|签章|样证|去签章/.test(probe)) { pageId = 'form-tab8'; pageTitle = '附件与签章提交'; }
        else if (/物流|邮寄|收件人/.test(probe)) { pageId = 'form-tab7'; pageTitle = '物流信息'; }
        else if (/互助基金|少儿住院|学年/.test(probe)) { pageId = 'form-tab6'; pageTitle = '少儿住院互助基金'; }
        else if (/育儿补贴/.test(probe)) { pageId = 'form-tab5'; pageTitle = '育儿补贴'; }
        else if (/生育保险|核对银行账号|收款银行/.test(probe)) { pageId = 'form-tab4'; pageTitle = '产妇生育保险待遇'; }
        else if (/社保卡|医保参保/.test(probe)) { pageId = 'form-tab3'; pageTitle = '社保卡及医保参保'; }
        else if (/落户|婴儿姓名/.test(probe)) { pageId = 'form-tab2'; pageTitle = '婴儿落户信息'; }
        else { pageId = 'form-tab1'; pageTitle = '基本信息'; }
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
    const els = Array.from(document.querySelectorAll('button, [role="button"], .van-button, .list-btn, .btn, a')).filter(isVis);
    for (const kw of targets) {
      const exact = els.find(el => !el.disabled && (el.innerText || el.textContent || '').replace(/\\s+/g, '') === kw.replace(/\\s+/g, ''));
      if (exact) {
        exact.scrollIntoView({ block: 'center', behavior: 'instant' });
        exact.click();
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

async function fillInputByLabel(cdp: CdpSession, keywords: string[], value: string): Promise<boolean> {
  if (!value) return false;
  return cdp.eval<boolean>(`(() => {
    const keywords = ${JSON.stringify(keywords)};
    const val = ${JSON.stringify(value)};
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
    const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea')).filter(el => isVis(el) && !el.readOnly && !el.disabled);
    for (const input of inputs) {
      const ph = input.getAttribute('placeholder') || '';
      const field = input.closest('.van-cell, .van-field, .tb-form-field-mobile, .form-item, label, div');
      const labelText = (field?.innerText || '') + ' ' + ph;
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

async function fillEmptyPickersAndInputs(
  cdp: CdpSession,
  signal: AbortSignal,
  defaults: Record<string, string>,
): Promise<number> {
  // 1. 先按语义填充可见空白文本输入框
  let filled = 0;
  for (const [labelKw, val] of Object.entries(defaults)) {
    if (val) {
      const ok = await fillInputByLabel(cdp, [labelKw], val);
      if (ok) filled += 1;
    }
  }

  // 2. 尝试依次点击「请选择」类型的 Vant 选择器并点「完成 / 确定」
  for (let round = 0; round < 6; round++) {
    const opened = await cdp.eval<boolean>(`(() => {
      const isVis = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      };
      const candidates = Array.from(document.querySelectorAll('input[readonly], .van-field__control, .van-cell--clickable')).filter(isVis);
      const emptyPicker = candidates.find(el => {
        const val = (el.value || el.innerText || '').trim();
        const ph = el.getAttribute?.('placeholder') || '';
        return (!val && /请选择/.test(ph)) || /^请选择/.test(val);
      });
      if (!emptyPicker) return false;
      emptyPicker.scrollIntoView({ block: 'center', behavior: 'instant' });
      emptyPicker.click();
      return true;
    })()`);
    if (!opened) break;
    await sleepWithAbort(450, signal);

    // 若弹出级联列表，优先点第一项可选项，再点「完成 / 确定」
    await cdp.eval(`(() => {
      const isVis = el => el && el.getBoundingClientRect().height > 4;
      const popup = Array.from(document.querySelectorAll('.van-popup--bottom, .van-cascader, .van-picker')).find(isVis);
      if (!popup) return;
      const opt = Array.from(popup.querySelectorAll('.van-cascader__option, .van-picker-column__item')).find(isVis);
      if (opt) opt.click();
      const confirm = Array.from(popup.querySelectorAll('button, .van-picker__confirm')).find(b => isVis(b) && /完成|确定|确认/.test((b.innerText || '').trim()));
      if (confirm) confirm.click();
    })()`);
    filled += 1;
    await sleepWithAbort(350, signal);
  }
  return filled;
}

async function drawSignatureOnCanvas(cdp: CdpSession, signal: AbortSignal): Promise<boolean> {
  const rect = await cdp.eval<{ x: number; y: number; w: number; h: number } | null>(`(() => {
    const c = Array.from(document.querySelectorAll('canvas')).find(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 150 && r.height >= 80;
    });
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  if (!rect) return false;

  const startX = Math.round(rect.x + rect.w * 0.22);
  const startY = Math.round(rect.y + rect.h * 0.52);
  const midX = Math.round(rect.x + rect.w * 0.52);
  const midY = Math.round(rect.y + rect.h * 0.38);
  const endX = Math.round(rect.x + rect.w * 0.78);
  const endY = Math.round(rect.y + rect.h * 0.58);

  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1 });
  await sleepWithAbort(60, signal);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: midX, y: midY, button: 'left' });
  await sleepWithAbort(60, signal);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: endY, button: 'left' });
  await sleepWithAbort(60, signal);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 });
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

  await navigateAndWait(cdp, explainUrl, signal, 1800);
  await emitProgress(cdp, 'explain', '事项说明', '已进入出生一件事解读页', onProgress);

  const pageRetries = new Map<string, number>();

  for (let tick = 0; tick < 45; tick++) {
    if (env === 'production' && isSaveHit()) {
      onLog('info', '生产环境 --trim 安全护栏生效：已命中首个 saveBornData 200，立即止步');
      await emitProgress(cdp, 'form-tab8', '附件与签章提交', '命中生产安全护栏自动止步', onProgress);
      return;
    }

    const state = await detectPageState(cdp);
    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);

    if (state.pageId === 'success') {
      await emitProgress(cdp, 'success', '提交成功', '母亲填报已提交成功', onProgress);
      return;
    }

    if (state.hasDialog) {
      if (isErrorDialogText(state.dialogText)) {
        const dlg = formatDialogText(state.dialogText);
        const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
        onLog('warn', msg);
        await emitProgress(cdp, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(msg);
      }
      const dismissed = await dismissInfoDialogs(cdp);
      if (dismissed) {
        onLog('info', `[${state.pageTitle}] 自动关闭提示弹窗：${dismissed}`);
        await emitProgress(cdp, state.pageId, state.pageTitle, `自动关闭弹窗（${dismissed}）`, onProgress);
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
      const defaults: Record<string, string> = {
        产妇职业: '测试产妇职业',
        产妇工作单位: '上海测试单位',
        配偶职业: '测试配偶职业',
        配偶工作单位: '上海测试单位',
        现居地址门牌号: '68号',
        婴儿姓名: overrides.babyName || '测试宝宝',
        银行账号: overrides.bankCardNo || '6222021001001234567',
        开户行: overrides.bankName || '',
        收件人: overrides.receiverName || cleanPersonName(pair.motherName),
        收件手机: overrides.receiverPhone || pair.motherPhone,
        收件地址: overrides.receiverAddress || '上海市浦东新区测试路88号',
      };

      if (state.pageId === 'form-tab8') {
        await clickButtonByText(cdp, ['关闭', '关闭样证']);
        await sleepWithAbort(300, signal);
        const signed = await clickButtonByText(cdp, ['去签章']);
        if (signed) {
          await emitProgress(cdp, 'form-tab8', '附件与签章提交', '点击「去签章」', onProgress);
          await sleepWithAbort(1200, signal);
          continue;
        }
        await checkVisibleAgreements(cdp);
        await sleepWithAbort(350, signal);
        const submitted = await clickButtonByText(cdp, ['提交', '提 交', '确认提交']);
        onLog('info', `[附件与签章提交] ${submitted ? `点击「${submitted}」` : '等待提交按钮'}`);
        await emitProgress(cdp, 'form-tab8', '附件与签章提交', submitted ? `点击「${submitted}」` : '核验提交状态', onProgress);
        await sleepWithAbort(1800, signal);
        continue;
      }

      await fillEmptyPickersAndInputs(cdp, signal, defaults);
      if (state.pageId === 'form-tab4') {
        await clickButtonByText(cdp, ['核对银行账号']);
        await sleepWithAbort(900, signal);
      }
      if (state.pageId === 'form-tab6') {
        await checkVisibleAgreements(cdp);
      }
      const nextClicked = await clickButtonByText(cdp, ['下一步']);
      onLog('info', `[${state.pageTitle}] 自动填报完成${nextClicked ? '，点击下一步' : ''}`);
      await emitProgress(cdp, state.pageId, state.pageTitle, nextClicked ? '填报完成，进入下一页' : '正在处理本页表单', onProgress);
      await sleepWithAbort(1200, signal);
      continue;
    }

    if (state.pageId === 'sign-pad') {
      await drawSignatureOnCanvas(cdp, signal);
      await sleepWithAbort(400, signal);
      await clickButtonByText(cdp, ['提 交', '提交', '确定']);
      await sleepWithAbort(800, signal);
      await clickButtonByText(cdp, ['返回']);
      onLog('info', '[母亲电子签章] 已完成手写签名并提交');
      await emitProgress(cdp, 'sign-pad', '母亲电子签章', '已完成手写签名', onProgress);
      await sleepWithAbort(1200, signal);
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
    if (state.pageId === 'sign-success') {
      await dismissInfoDialogs(cdp);
      onLog('info', '[父亲签章] 签章成功弹窗已确认');
      await emitProgress(cdp, 'sign-success', '签章成功', '父亲签章闭环完成', onProgress);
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
      await drawSignatureOnCanvas(cdp, signal);
      await sleepWithAbort(450, signal);
      await clickButtonByText(cdp, ['提 交', '提交', '确认签章']);
      onLog('info', '[手写签名板] 已自动绘制签名并提交');
      await emitProgress(cdp, 'sign-pad', '手写签名板', '自动完成手写签名并提交', onProgress);
      await sleepWithAbort(1600, signal);
      continue;
    }
    await sleepWithAbort(800, signal);
  }
  const last = await detectPageState(cdp);
  const msg = `[父亲签章] 未到达「签章成功」页面（当前停留：${last.pageTitle} / ${last.pageId}），已熔断`;
  await emitProgress(cdp, last.pageId, last.pageTitle, msg, onProgress);
  throw new Error(msg);
}

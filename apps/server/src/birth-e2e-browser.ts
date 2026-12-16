import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { BirthE2ePair, LoginEnv } from '@zhiban/contracts';

export type RecordingAction = {
  seq?: number;
  kind: 'click' | 'input' | string;
  url?: string;
  target?: {
    tag?: string;
    type?: string;
    semantic?: { text?: string; role?: string; type?: string };
    css?: string;
    hint?: string;
  };
  value?: string;
};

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
    `未在本机找到 Chrome / Edge 浏览器（已检查常见安装目录）。请安装 Google Chrome 或在环境变量 CHROME_PATH 中指定可执行文件路径。`,
  );
}

const IPHONE17_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

class CdpSession {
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
      }, 30_000);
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
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 402,
    height: 844,
    deviceScaleFactor: 3,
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
      await new Promise(r => setTimeout(r, 300));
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

export async function navigateAndWait(cdp: CdpSession, url: string, signal: AbortSignal, waitMs = 2000) {
  await cdp.send('Page.navigate', { url });
  await sleepWithAbort(waitMs, signal);
}

export async function loginInChrome(
  cdp: CdpSession,
  env: LoginEnv,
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
  await navigateAndWait(cdp, ssoUrl, signal, 2500);
}

export async function executeRecordedAction(
  cdp: CdpSession,
  action: RecordingAction,
  pair: BirthE2ePair,
  signal: AbortSignal,
): Promise<{ executed: boolean; note: string }> {
  const hintText = action.target?.semantic?.text?.trim() || '';
  const css = action.target?.css?.trim() || '';

  // 动态替换录制中的父母三要素
  let value = action.value ?? '';
  if (action.kind === 'input' && value) {
    if (/父亲姓名/.test(hintText)) value = pair.fatherName || value;
    else if (/母亲姓名/.test(hintText)) value = pair.motherName || value;
    else if (/身份证/.test(hintText)) {
      if (action.url?.includes('gender=father')) value = pair.motherIdCard || value;
      else value = pair.fatherIdCard || value;
    } else if (/手机|电话/.test(hintText)) {
      if (action.url?.includes('gender=father')) value = pair.motherPhone || value;
      else value = pair.fatherPhone || value;
    }
  }

  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error('任务已手动终止');
    const res = await cdp.eval<{ ok: boolean; note: string }>(`(() => {
      const kind = ${JSON.stringify(action.kind)};
      const hint = ${JSON.stringify(hintText)};
      const css = ${JSON.stringify(css)};
      const val = ${JSON.stringify(value)};

      const isVisible = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      let target = null;
      if (css) {
        try {
          const el = document.querySelector(css);
          if (isVisible(el)) target = el;
        } catch {}
      }
      if (!target && hint) {
        const all = Array.from(document.querySelectorAll('button, [role="button"], [role="checkbox"], .van-checkbox, .list-btn, input, textarea, div.form__agree, div.tb-form-field-mobile, label'));
        target = all.find(el => isVisible(el) && (el.innerText || el.textContent || el.getAttribute('placeholder') || '').includes(hint.slice(0, 12)));
      }
      if (!target) return { ok: false, note: '等待元素就绪' };

      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      if (kind === 'input') {
        const input = target.matches('input,textarea') ? target : target.querySelector('input,textarea');
        if (!input) return { ok: false, note: '未定位到输入框' };
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(input, val);
        else input.value = val;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
        return { ok: true, note: '已输入 ' + (hint || css) };
      }
      target.click();
      return { ok: true, note: '已点击 ' + (hint || css) };
    })()`);

    if (res?.ok) {
      await sleepWithAbort(450, signal);
      return { executed: true, note: res.note };
    }
    await sleepWithAbort(450, signal);
  }
  return { executed: false, note: `未命中元素: ${hintText || css}` };
}

export function loadBuiltinRecording(name: 'mother_recording.json' | 'father_recording.json'): RecordingAction[] {
  const p = join(import.meta.dirname, 'birth-e2e-assets', name);
  const parsed = JSON.parse(readFileSync(p, 'utf8')) as { actions?: RecordingAction[] };
  return parsed.actions || [];
}

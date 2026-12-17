import type { Page } from 'playwright-core';
import type { BrowserRunSession } from './browser-pool.ts';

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

export type DetectedPageState = {
  pageId: string;
  pageTitle: string;
  url: string;
  hasDialog: boolean;
  dialogText: string;
  hasCanvas: boolean;
};

export type StateMachineProgress = {
  pageId: string;
  pageTitle: string;
  action: string;
  frame?: Buffer | null;
};

export type ProgressCb = (info: StateMachineProgress) => void;

export async function emitProgress(
  session: BrowserRunSession,
  pageId: string,
  pageTitle: string,
  action: string,
  onProgress: ProgressCb,
): Promise<void> {
  const frame = await session.captureJpeg();
  onProgress({ pageId, pageTitle, action, frame });
}

export async function inspectFormDom(page: Page): Promise<FormDomProbe> {
  try {
    return await page.evaluate(() => {
      const isVis = (el: Element | null): el is HTMLElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const cls = (el: Element | null) => (typeof el?.className === 'string' ? el.className.trim() : '');
      const pickRect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      };
      const activeTabs = Array.from(document.querySelectorAll('div, span, li, a, button'))
        .filter(el => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          return r.top < 145 && r.width >= 48 && r.width <= 170 && r.height >= 22 && r.height <= 90 && t.length > 0 && t.length <= 24;
        })
        .slice(0, 12)
        .map(el => ({
          text: ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim(),
          className: cls(el),
          bg: getComputedStyle(el).backgroundColor,
          rect: pickRect(el),
        }));

      const pickers = Array.from(document.querySelectorAll('input, span, div, p'))
        .filter(el => {
          if (!isVis(el)) return false;
          if (el.tagName !== 'INPUT' && el.children.length > 1) return false;
          const val = ((el as HTMLInputElement).value || (el as HTMLElement).innerText || '').trim();
          const ph = el.getAttribute('placeholder') || '';
          return /^请选择/.test(val) || (!val && /请选择/.test(ph));
        })
        .slice(0, 20)
        .map(el => {
          let label = '';
          let cur = el.parentElement;
          for (let d = 0; cur && d < 5; d++, cur = cur.parentElement) {
            const t = (cur.innerText || '').replace(/\s+/g, ' ').trim();
            if (t && t.length > 3 && t.length <= 80) {
              label = t;
              break;
            }
          }
          const host = el.parentElement?.parentElement || el.parentElement || el;
          return {
            label,
            text: ((el as HTMLInputElement).value || (el as HTMLElement).innerText || el.getAttribute('placeholder') || '').trim(),
            tag: el.tagName,
            className: cls(el),
            parentClass: cls(el.parentElement),
            grandParentClass: cls(el.parentElement?.parentElement || null),
            outerHtmlSample: (host.outerHTML || '').slice(0, 320),
            rect: pickRect(el),
          };
        });

      const popups = Array.from(
        document.querySelectorAll(
          '.van-popup, .van-dialog, .van-picker, .van-cascader, .van-action-sheet, [role="dialog"], [class*="popup"], [class*="picker"], [class*="modal"]',
        ),
      )
        .filter(isVis)
        .slice(0, 6)
        .map(el => ({
          tag: el.tagName,
          className: cls(el),
          textSample: ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          outerHtmlSample: (el.outerHTML || '').slice(0, 360),
        }));

      const fields = Array.from(document.querySelectorAll('.van-field, .van-cell'))
        .filter(el => isVis(el) && el.querySelector('input, textarea, .van-field__error-message'))
        .slice(0, 25)
        .map(el => {
          const inp = el.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
          const labelEl = el.querySelector<HTMLElement>('.van-field__label, .van-cell__title, label');
          const errEl = el.querySelector<HTMLElement>('.van-field__error-message, [class*="error"]');
          return {
            label: (labelEl?.innerText || '').replace(/\s+/g, ' ').trim(),
            value: String(inp?.value || '').trim(),
            placeholder: inp?.getAttribute('placeholder') || '',
            readOnly: Boolean(inp?.readOnly),
            error: (errEl?.innerText || '').replace(/\s+/g, ' ').trim(),
          };
        })
        .filter(f => f.label || f.error || f.placeholder);

      const toasts = Array.from(document.querySelectorAll('.van-toast, .van-notify, .van-field__error-message'))
        .filter(isVis)
        .map(el => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 6);

      const buttons = Array.from(document.querySelectorAll('button, [role="button"], .van-button, span, div, a'))
        .filter(el => {
          if (!isVis(el)) return false;
          if (el.tagName === 'BUTTON' || el.classList.contains('van-button') || el.getAttribute('role') === 'button') return true;
          if (el.children.length > 0) return false;
          const t = ((el as HTMLElement).innerText || '').replace(/\s+/g, '').trim();
          return (
            /(核对银行账号|银行卡核验|去签章|去签名|电子签章|手写签名|查看样证|核对样证|关闭样证|确认无误|我已核对|提交|确认提交)/.test(t) &&
            t.length <= 16
          );
        })
        .slice(0, 15)
        .map(el => ({
          text: ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim(),
          tag: el.tagName,
          className: cls(el),
          disabled: Boolean((el as HTMLButtonElement).disabled),
        }));

      const pageTextSample = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      return { url: location.href || '', capturedAt: Date.now(), activeTabs, fields, pickers, popups, toasts, buttons, pageTextSample };
    });
  } catch {
    return { url: '', capturedAt: Date.now(), activeTabs: [], fields: [], pickers: [], popups: [], toasts: [], buttons: [], pageTextSample: '' };
  }
}

export async function detectPageState(page: Page): Promise<DetectedPageState> {
  try {
    return await page.evaluate(() => {
      const url = location.href || '';
      const text = (document.body?.innerText || '').slice(0, 1500);
      const isVis = (el: Element | null): el is HTMLElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none';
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

      if (/birth-onething\/success/i.test(url) || /提交成功|申报成功/.test(text)) {
        pageId = 'success';
        pageTitle = '提交成功';
      } else if (/birth-Book/i.test(url)) {
        if (hasCanvas) {
          pageId = 'sign-pad';
          pageTitle = '手写签名板';
        } else if (
          /签章材料|预览/.test(text) &&
          Array.from(document.querySelectorAll('button')).some(b => isVis(b) && /^签章$/.test((b.innerText || '').trim()))
        ) {
          pageId = 'pdf-preview';
          pageTitle = '签章材料 PDF 预览';
        } else if (/签章成功|签署成功/.test(dialogText || text)) {
          pageId = 'sign-success';
          pageTitle = '签章成功';
        } else {
          pageId = 'book-list';
          pageTitle = '待签章办件列表';
        }
      } else if (/birth-onething\/explain/i.test(url)) {
        pageId = 'explain';
        pageTitle = '事项说明';
      } else if (/birth-onething\/accredit|authorization/i.test(url)) {
        pageId = 'accredit';
        pageTitle = url.includes('gender=father') ? '父亲授权页' : '母亲授权确认';
      } else if (/birth-onething\/precheck/i.test(url)) {
        pageId = 'precheck';
        pageTitle = '条件预检';
      } else if (/birth-onething\/material/i.test(url)) {
        pageId = 'material';
        pageTitle = '母亲上传材料';
      } else if (/birth-onething\/guide/i.test(url)) {
        pageId = 'guide';
        pageTitle = '智能引导与填报须知';
      } else if (
        /birth-onething\/child/i.test(url) ||
        Array.from(document.querySelectorAll('button')).some(b => isVis(b) && (b.innerText || '').includes('继续办理'))
      ) {
        pageId = 'continue-overlay';
        pageTitle = '选择婴儿 / 继续办理';
      } else if (/birth-onething\/birth-form/i.test(url)) {
        if (url.includes('gender=father')) {
          const visibleBtnTexts = Array.from(document.querySelectorAll('button, [role="button"], .van-button'))
            .filter(isVis)
            .map(b => (b.innerText || '').replace(/\s+/g, '').trim());
          const hasRevokeBtn = visibleBtnTexts.some(t => t === '撤回' || t === '重新填写');
          const hasNextBtn = visibleBtnTexts.some(t => t === '下一步');
          const hasSubmitBtn = visibleBtnTexts.some(t => t === '提交' || t === '确认提交');
          if (hasRevokeBtn) {
            pageId = 'father-auth-view';
            pageTitle = '父亲授权记录';
          } else if (/父亲户口簿|父亲身份证|父亲结婚证/.test(text) && hasNextBtn) {
            pageId = 'father-auth-material';
            pageTitle = '父亲材料上传';
          } else if (hasSubmitBtn || /请确认并填写新生儿父亲信息|父亲户籍地址|父亲民族/.test(text)) {
            pageId = 'father-auth-form';
            pageTitle = '父亲信息填报';
          } else {
            pageId = 'father-auth-material';
            pageTitle = '父亲授权表单';
          }
        } else if (hasCanvas) {
          pageId = 'sign-pad';
          pageTitle = '母亲电子签章';
        } else {
          const tabKeywords = /基本信息|落户|社保卡|医保参保|生育保险|育儿补贴|互助基金|少儿住院|物流|邮寄|附件|签章/;
          const exactSceneTab = Array.from(document.querySelectorAll('.tb-scene-form__tab-item.actived'))
            .filter(isVis)
            .map(el => (el.innerText || '').replace(/\s+/g, ' ').trim())
            .filter(t => t && tabKeywords.test(t));

          const topActiveByClass =
            exactSceneTab.length > 0
              ? exactSceneTab
              : Array.from(
                  document.querySelectorAll(
                    '.van-tab--active, .active, .actived, .is-active, .current, [aria-selected="true"], .step-active, .tab-active',
                  ),
                )
                  .filter(el => {
                    if (!isVis(el)) return false;
                    const cls = typeof el.className === 'string' ? el.className : '';
                    if (/inactive|unactive|disabled/i.test(cls)) return false;
                    const r = el.getBoundingClientRect();
                    return r.top < 145 && r.left >= -4 && r.right <= window.innerWidth + 4 && r.height > 16 && r.height < 110 && r.width < 200;
                  })
                  .map(el => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
                  .filter(t => t && t.length <= 24 && tabKeywords.test(t));

          const isColoredBg = (bg: string) => {
            if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return false;
            const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return false;
            const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]), a = m[4] === undefined ? 1 : Number(m[4]);
            if (a < 0.2) return false;
            return !(r > 242 && g > 242 && b > 242);
          };

          const topActiveByStyle = Array.from(document.querySelectorAll('div, span, li, a, button'))
            .filter(el => {
              if (!isVis(el)) return false;
              const r = el.getBoundingClientRect();
              if (r.top >= 145 || r.left < -4 || r.right > window.innerWidth + 4 || r.width < 48 || r.width > 165 || r.height < 22 || r.height > 90) {
                return false;
              }
              const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
              return Boolean(t && t.length <= 24 && tabKeywords.test(t) && isColoredBg(getComputedStyle(el).backgroundColor));
            })
            .map(el => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim());

          const activeTab = (
            exactSceneTab.length > 0 ? exactSceneTab[exactSceneTab.length - 1] : topActiveByClass[0] || topActiveByStyle[0] || ''
          ).trim();

          const bodyFieldsText = Array.from(document.querySelectorAll('.van-cell, .van-field, label, .form-item, h1, h2, h3, h4, p, div'))
            .filter(el => {
              if (!isVis(el) || el.children.length > 3) return false;
              const r = el.getBoundingClientRect();
              return r.top >= 130 && r.bottom <= window.innerHeight - 50;
            })
            .map(el => ((el as HTMLElement).innerText || '').trim())
            .filter(Boolean)
            .join(' ')
            .slice(0, 800);

          const visibleBtnTexts = Array.from(document.querySelectorAll('button, [role="button"], .van-button'))
            .filter(isVis)
            .map(b => (b.innerText || '').replace(/\s+/g, '').trim());
          const hasNextBtn = visibleBtnTexts.some(t => t === '下一步');
          const hasFinalBtn = visibleBtnTexts.some(t => /^(去签章|提交|确认提交|查看样证|关闭样证)$/.test(t));

          const matchTab = (src: string): [string, string] | null => {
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
    });
  } catch {
    return { pageId: 'unknown', pageTitle: '页面加载中', url: '', hasDialog: false, dialogText: '', hasCanvas: false };
  }
}

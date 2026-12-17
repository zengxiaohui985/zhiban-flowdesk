import type { Page } from 'playwright-core';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { fillInputByLabel } from './form-common.ts';

export async function hasVisiblePickerPopup(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
    };
    const zOf = (el: Element) => {
      const n = Number(getComputedStyle(el).zIndex);
      return Number.isFinite(n) ? n : 0;
    };
    const named = Array.from(
      document.querySelectorAll(
        '.van-popup--bottom, .van-popup, .van-picker, .van-cascader, .van-action-sheet, .tb-select-search-mobile__popup, [class*="popup"], [class*="drawer"], [class*="sheet"]',
      ),
    ).some(
      el =>
        isVis(el) &&
        !el.classList.contains('van-dialog') &&
        !el.classList.contains('van-overlay') &&
        !el.classList.contains('van-toast') &&
        el.getBoundingClientRect().height >= 80,
    );
    if (named) return true;
    return Array.from(document.querySelectorAll('div, section')).some(el => {
      if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) {
        return false;
      }
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.position === 'fixed' && zOf(el) >= 50 && r.height >= 140 && r.width >= 240;
    });
  });
}

async function openPickerStaged(
  session: BrowserRunSession,
  label: string,
  clickX: number,
  clickY: number,
  signal: AbortSignal,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
): Promise<boolean> {
  const { page } = session;

  const openRun = await session.runActionAndWaitForApis({
    signal,
    trigger: () => session.interact({ type: 'click', x: clickX, y: clickY }),
    maxWaitMs: 8_000,
    settleMs: 350,
    noApiGraceMs: 520,
  });
  if (onLog) onLog('info', `[Picker] 点击「${label}」(${clickX},${clickY})，接口 ${openRun.seenCount} 个(${openRun.elapsedMs}ms)`);

  let popupOpened = await hasVisiblePickerPopup(page);
  if (popupOpened) return true;

  // Step 2: 移动端真实 Touch Tap（部分 H5 组件仅监听 touchstart/touchend）
  const touchRun = await session.runActionAndWaitForApis({
    signal,
    trigger: () => session.touchTap(clickX, clickY, signal),
    maxWaitMs: 6_000,
    settleMs: 350,
    noApiGraceMs: 480,
  });
  popupOpened = await hasVisiblePickerPopup(page);
  if (onLog) onLog('info', `[Picker] 「${label}」TouchTap(${clickX},${clickY})，接口 ${touchRun.seenCount} 个(${touchRun.elapsedMs}ms)，浮层=${popupOpened}`);
  if (popupOpened) return true;

  // Step 3: 单击右侧箭头图标
  const iconPos = await page.evaluate(targetLabel => {
    const getLabel = (el: Element) => {
      let cur = el.parentElement;
      for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
        const t = (cur.innerText || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
        if (t && t !== '请选择' && t.length <= 60) return t;
      }
      return '下拉项';
    };
    const inp = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'),
    ).find(item => !String(item.value || '').trim() && getLabel(item) === targetLabel);
    if (!inp) return null;
    const cell = inp.closest('.van-cell, .van-field');
    const icon = cell?.querySelector('.van-field__right-icon, .van-cell__right-icon, .van-icon');
    if (!icon) return null;
    const r = icon.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, label);

  if (iconPos) {
    const iconRun = await session.runActionAndWaitForApis({
      signal,
      trigger: () => session.interact({ type: 'click', x: iconPos.x, y: iconPos.y }),
      maxWaitMs: 6_000,
      settleMs: 350,
      noApiGraceMs: 480,
    });
    popupOpened = await hasVisiblePickerPopup(page);
    if (onLog) onLog('info', `[Picker] 「${label}」点击右侧图标(${iconPos.x},${iconPos.y})，接口 ${iconRun.seenCount} 个(${iconRun.elapsedMs}ms)，浮层=${popupOpened}`);
    if (popupOpened) return true;
  }

  // Step 4: Vue 2 组件实例直连（tb-select-mobile.__vue__ 兜底打开）
  const vueOpenRun = await session.runActionAndWaitForApis({
    signal,
    trigger: () =>
      page.evaluate(targetLabel => {
        const getLabel = (el: Element) => {
          let cur = el.parentElement;
          for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
            const t = (cur.innerText || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
            if (t && t !== '请选择' && t.length <= 60) return t;
          }
          return '下拉项';
        };
        const inp = Array.from(
          document.querySelectorAll<HTMLInputElement>('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'),
        ).find(item => !String(item.value || '').trim() && getLabel(item) === targetLabel);
        if (!inp) return { acted: 'none' };

        type VueLike = Record<string, unknown> & {
          $options?: { name?: string; _componentTag?: string; methods?: Record<string, unknown> };
          _data?: Record<string, unknown>;
          $children?: VueLike[];
        };
        const vms: Array<{ vm: VueLike; tag: string }> = [];
        const seen = new Set<VueLike>();
        const pushVm = (vm: VueLike | undefined, tag: string) => {
          if (!vm || seen.has(vm)) return;
          seen.add(vm);
          vms.push({ vm, tag });
        };
        let cur: (Element & { __vue__?: VueLike }) | null = inp;
        for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
          if (cur.__vue__) pushVm(cur.__vue__, `${cur.tagName}.${String(cur.className || '').trim().split(/\s+/)[0]}`);
        }
        const host = inp.closest('.tb-select-mobile, [class*="select-mobile"], .van-field') as (Element & { __vue__?: VueLike }) | null;
        if (host?.__vue__?.$children) {
          for (const ch of host.__vue__.$children.slice(0, 6)) {
            pushVm(ch, `child:${ch.$options?.name || ch.$options?._componentTag || 'anon'}`);
          }
        }
        const ordered = [...vms].reverse();
        const methodPriority = ['handleClick', 'onClick', 'onClickInput', 'openPicker', 'openPopup', 'showPopup', 'handleOpen', 'togglePopup', 'toggle', 'handleFocus'];
        for (const { vm, tag } of ordered) {
          const name = vm.$options?.name || vm.$options?._componentTag || tag;
          for (const m of methodPriority) {
            if (typeof vm[m] === 'function') {
              try {
                (vm[m] as (ev: unknown) => void)({ stopPropagation() {}, preventDefault() {}, target: inp });
                return { acted: `${name}.${m}()` };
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
            return { acted: `${name}.${showKey}=true` };
          }
        }
        return { acted: 'none' };
      }, label),
    maxWaitMs: 6_000,
    settleMs: 350,
    noApiGraceMs: 520,
  });
  popupOpened = await hasVisiblePickerPopup(page);
  if (onLog) onLog('info', `[Picker][Vue] 「${label}」acted=${vueOpenRun.result?.acted || 'none'}，浮层=${popupOpened}`);
  return popupOpened;
}

async function selectInsidePopup(session: BrowserRunSession, signal: AbortSignal): Promise<string> {
  const { page } = session;
  let lastNote = 'no-popup';

  for (let level = 0; level < 16; level++) {
    const action = await page.evaluate(lvl => {
      const isVis = (el: Element | null): el is HTMLElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
      };
      const center = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      };
      const zOf = (el: Element) => {
        const n = Number(getComputedStyle(el).zIndex);
        return Number.isFinite(n) ? n : 0;
      };
      const namedPopups = Array.from(
        document.querySelectorAll(
          '.van-popup--bottom, .van-popup, .van-picker, .van-cascader, .van-action-sheet, .tb-select-search-mobile__popup, [class*="popup"], [class*="drawer"], [class*="sheet"]',
        ),
      ).filter(el => {
        if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) {
          return false;
        }
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/(van-popup|van-picker|van-cascader|van-action-sheet|tb-select-search-mobile__popup)/.test(cls)) return true;
        const r = el.getBoundingClientRect();
        const pos = getComputedStyle(el).position;
        return (pos === 'fixed' || pos === 'absolute') && r.height >= 100 && r.width >= 200;
      });
      const fixedPopups =
        namedPopups.length > 0
          ? []
          : Array.from(document.querySelectorAll('div, section')).filter(el => {
              if (!isVis(el) || el.classList.contains('van-dialog') || el.classList.contains('van-overlay') || el.classList.contains('van-toast')) {
                return false;
              }
              const s = getComputedStyle(el);
              const r = el.getBoundingClientRect();
              return s.position === 'fixed' && zOf(el) >= 50 && r.height >= 140 && r.width >= 240;
            });
      const popup = (namedPopups.length > 0 ? namedPopups : fixedPopups).sort((a, b) => zOf(b) - zOf(a))[0];
      if (!popup) return { kind: 'none' as const, x: 0, y: 0, note: 'no-popup' };

      const confirmBtn = Array.from(
        popup.querySelectorAll('.van-picker__confirm, .van-nav-bar__right .van-nav-bar__text, .van-nav-bar__right, button, span, div, a'),
      ).find(el => {
        if (!isVis(el)) return false;
        const txt = (el.innerText || '').replace(/\s+/g, '').trim();
        if (!/^(确认|确定|完成)$/.test(txt)) return false;
        if (el.classList.contains('van-picker__confirm') || el.classList.contains('van-nav-bar__right')) return true;
        return el.children.length === 0;
      });

      // 1) 滚轮选择器（van-picker）
      const wheelCols = Array.from(popup.querySelectorAll('.van-picker-column')).filter(isVis);
      if (wheelCols.length > 0 || Boolean(popup.querySelector('.van-picker__columns'))) {
        const wheelLoading = Array.from(popup.querySelectorAll('.van-picker__loading, .van-loading')).some(isVis);
        const allItems = wheelCols.flatMap(col => Array.from(col.querySelectorAll('.van-picker-column__item')));
        if (wheelLoading || allItems.length === 0) return { kind: 'wait' as const, x: 0, y: 0, note: 'wheel-loading' };
        for (const col of wheelCols) {
          const sel = col.querySelector<HTMLElement>('.van-picker-column__item--selected');
          const selText = (sel?.innerText || '').trim();
          if (!selText || /^(请选择|暂不选择)$/.test(selText)) {
            const realOpt = Array.from(col.querySelectorAll<HTMLElement>('.van-picker-column__item')).find(el => {
              const t = (el.innerText || '').trim();
              return t && !/^(请选择|暂不选择)$/.test(t) && isVis(el);
            });
            if (realOpt) return { kind: 'option' as const, ...center(realOpt), note: 'wheel-select-real' };
          }
        }
        if (confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'wheel-confirm' };
      }

      // 2) 搜索列表选择器
      const searchItems = Array.from(popup.querySelectorAll('.searchdata__item, .popup__search-item')).filter(isVis);
      if (searchItems.length > 0) {
        const selectedItem = searchItems.find(el => el.classList.contains('selected') || el.classList.contains('active'));
        if (selectedItem && confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'search-confirm' };
        return { kind: 'option' as const, ...center(searchItems[0]), note: 'search-pick' };
      }

      // 3) 级联选择器（van-cascader）
      const cascaderRoot = popup.classList.contains('van-cascader') ? popup : popup.querySelector('.van-cascader');
      if (cascaderRoot) {
        const panes = Array.from(cascaderRoot.querySelectorAll('.van-tab__pane, .van-cascader__options')).filter(el => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          return r.left >= -10 && r.right <= window.innerWidth + 10;
        });
        const activePane = panes[panes.length - 1] || cascaderRoot;
        const activePaneOpts = Array.from(activePane.querySelectorAll<HTMLElement>('.van-cascader__option')).filter(el => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          return Boolean(t) && r.left >= -10 && r.right <= window.innerWidth + 10;
        });
        if (activePaneOpts.length > 0) {
          if (activePaneOpts.some(el => el.classList.contains('van-cascader__option--selected'))) {
            return { kind: 'wait' as const, x: 0, y: 0, note: 'cascader-sliding' };
          }
          const preferred = activePaneOpts.find(el => (el.innerText || '').trim() === '上海市') || activePaneOpts[0];
          preferred.scrollIntoView({ block: 'center', behavior: 'instant' });
          return { kind: 'cascader' as const, ...center(preferred), note: 'cascader-pick' };
        }
        return { kind: 'wait' as const, x: 0, y: 0, note: 'cascader-loading' };
      }

      // 4) 其他列表选择器
      if (!cascaderRoot && lvl >= 1 && confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'list-confirm' };
      const opt = Array.from(popup.querySelectorAll<HTMLElement>('.van-cascader__option, .van-action-sheet__item, .van-cell, li, [role="option"]')).find(el => {
        if (!isVis(el) || el.classList.contains('van-field')) return false;
        const r = el.getBoundingClientRect();
        if (r.left < -2 || r.right > window.innerWidth + 2) return false;
        const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
        return Boolean(t && !/^(请选择|取消|关闭|清空|确认|确定|完成)$/.test(t));
      });
      if (opt) return { kind: 'option' as const, ...center(opt), note: 'list-pick' };
      if (confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'fallback-confirm' };
      return { kind: 'none' as const, x: 0, y: 0, note: 'unmatched' };
    }, level);

    if (action?.note) lastNote = action.note;
    if (!action || action.kind === 'none') break;
    if (action.kind === 'wait') {
      await sleepWithAbort(360, signal);
      continue;
    }
    if (action.kind === 'cascader') {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => session.interact({ type: 'click', x: action.x, y: action.y }),
        urlPatterns: ['/born/region/query', '/region/', '/born/'],
        maxWaitMs: 12_000,
        settleMs: 380,
        noApiGraceMs: 560,
      });
    } else {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => session.interact({ type: 'click', x: action.x, y: action.y }),
        maxWaitMs: 6_000,
        settleMs: 340,
        noApiGraceMs: 420,
      });
    }
    if (action.kind === 'confirm') break;
  }

  // 兜底关闭残留浮层
  await page.evaluate(() => {
    const closeBtn = document.querySelector<HTMLElement>('.van-cascader__close-icon, .van-popup__close-icon');
    if (closeBtn) {
      const r = closeBtn.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) closeBtn.click();
    }
  });
  await sleepWithAbort(180, signal);
  return lastNote;
}

export async function fillEmptyPickersAndInputs(
  session: BrowserRunSession,
  signal: AbortSignal,
  defaults: Record<string, string>,
  onAction?: (text: string) => Promise<void>,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
): Promise<number> {
  const { page } = session;
  let filled = 0;

  // 1. 填写已知默认值的空白普通文本框
  for (const [labelKw, val] of Object.entries(defaults)) {
    if (val) {
      const ok = await fillInputByLabel(page, [labelKw], val, true);
      if (ok) {
        filled += 1;
        if (onAction) await onAction(`已填写「${labelKw}」`);
      }
    }
  }

  // 2. 兜底填充剩余带 * 或「请输入」的空白必填文本框
  const extraLabels = await page.evaluate(() => {
    const isRendered = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const setNative = (input: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, v);
      else input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const done: string[] = [];
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea',
      ),
    ).filter(el => isRendered(el) && !el.readOnly && !el.disabled && !String(el.value || '').trim());

    for (const input of inputs) {
      let cur = input.parentElement;
      let ctx = '';
      for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
        const t = (cur.innerText || '').replace(/\s+/g, ' ').trim();
        if (t && t.length <= 120) {
          ctx = t;
          break;
        }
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
      done.push(ctx.replace(/\*/g, '').trim().slice(0, 16) || '必填项');
    }
    return done;
  });
  if (extraLabels.length > 0) {
    filled += extraLabels.length;
    if (onAction) await onAction(`已补全文本框：${extraLabels.slice(0, 2).join('、')}`);
  }

  // 3. 兜底勾选未选中的单选组
  const radioFilled = await page.evaluate(() => {
    const isRendered = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    let count = 0;
    for (const g of Array.from(document.querySelectorAll('.van-radio-group')).filter(isRendered)) {
      if (g.querySelector('.van-radio__icon--checked, [aria-checked="true"]')) continue;
      const first = Array.from(g.querySelectorAll<HTMLElement>('.van-radio')).find(isRendered);
      if (first) {
        first.scrollIntoView({ block: 'center', behavior: 'instant' });
        first.click();
        count += 1;
      }
    }
    return count;
  });
  filled += radioFilled;

  // 4. 逐个处理 Vant 只读下拉选择器
  const triedLabels = new Set<string>();
  for (let round = 0; round < 16; round++) {
    const nextPicker = await page.evaluate(triedList => {
      const tried = new Set(triedList);
      const isRendered = (el: Element | null): el is HTMLInputElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const getLabel = (el: Element) => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const inputs = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'),
      ).filter(el => isRendered(el) && !el.disabled && !String(el.value || '').trim());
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
    }, [...triedLabels]);

    if (!nextPicker.found) break;
    triedLabels.add(nextPicker.label);
    if (onAction) await onAction(`正在选择「${nextPicker.label}」`);

    await sleepWithAbort(150, signal);
    const coords = await page.evaluate(targetLabel => {
      const isRendered = (el: Element | null): el is HTMLInputElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const getLabel = (el: Element) => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const el = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'),
      ).find(item => isRendered(item) && !String(item.value || '').trim() && getLabel(item) === targetLabel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(r.width * 0.5, 160)), y: Math.round(r.top + r.height * 0.5) };
    }, nextPicker.label);

    const clickX = coords?.x ?? nextPicker.x;
    const clickY = coords?.y ?? nextPicker.y;
    await openPickerStaged(session, nextPicker.label, clickX, clickY, signal, onLog);
    const lastPickerNote = await selectInsidePopup(session, signal);

    const selectedValue = await page.evaluate(targetLabel => {
      const getLabel = (el: Element) => {
        let cur = el.parentElement;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const t = (cur.innerText || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
          if (t && t !== '请选择' && t.length <= 60) return t;
        }
        return '下拉项';
      };
      const el = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[readonly].van-field__control, input[readonly][placeholder*="请选择"]'),
      ).find(item => getLabel(item) === targetLabel);
      return String(el?.value || '').trim();
    }, nextPicker.label);

    if (selectedValue) {
      filled += 1;
      if (onLog) onLog('info', `[Picker] 已选择「${nextPicker.label}」= ${selectedValue}（${lastPickerNote}）`);
      if (onAction) await onAction(`已选择「${nextPicker.label}」= ${selectedValue}`);
    } else {
      if (onLog) onLog('warn', `[Picker] 未选出「${nextPicker.label}」（${lastPickerNote}）`);
      if (onAction) await onAction(`未选出「${nextPicker.label}」（${lastPickerNote}）`);
    }
  }

  return filled;
}

import type { Page } from 'playwright-core';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import type { FillPlan } from '../rules.ts';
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

async function selectInsidePopup(
  session: BrowserRunSession,
  signal: AbortSignal,
  preferredValue?: string,
  regionPath: string[] = [],
): Promise<string> {
  const { page } = session;
  let lastNote = 'no-popup';
  let cascaderStep = 0;
  let searchTyped = false;

  if (preferredValue) {
    const searchRun = await session.runActionAndWaitForApis({
      signal,
      trigger: () =>
        page.evaluate(val => {
          const isVis = (el: Element | null): el is HTMLInputElement => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
          };
          const popups = Array.from(
            document.querySelectorAll('.van-popup--bottom, .van-popup, .tb-select-search-mobile__popup, [class*="popup"]'),
          ).filter(isVis);
          const popup = popups[popups.length - 1];
          if (!popup) return false;
          const searchInput = Array.from(popup.querySelectorAll<HTMLInputElement>('input[type="search"], .van-search__content input, input[placeholder*="搜索"], input[placeholder*="关键字"]')).find(
            el => isVis(el) && !el.readOnly && !el.disabled,
          );
          if (!searchInput) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(searchInput, val);
          else searchInput.value = val;
          searchInput.dispatchEvent(new Event('input', { bubbles: true }));
          searchInput.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, preferredValue),
      maxWaitMs: 8_000,
      settleMs: 450,
      noApiGraceMs: 550,
    });
    if (searchRun.result) {
      searchTyped = true;
    }
  }

  let consecutiveWaits = 0;
  for (let level = 0; level < 16; level++) {
    const action = await page.evaluate(
      ({ lvl, pref, regTarget }) => {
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
        const isTextMatch = (itemRaw: string, target?: string): boolean => {
          if (!target) return false;
          const t = target.replace(/\s+/g, '').trim();
          const item = itemRaw.replace(/\s+/g, '').trim();
          if (!t || !item) return false;
          if (item === t || item.includes(t)) return true;
          if (item.length >= 2 && t.includes(item)) return true;
          if (t.includes('随父') && item.includes('随父')) return true;
          if (t.includes('随母') && item.includes('随母')) return true;
          return false;
        };
        const matchText = (items: HTMLElement[], target?: string): HTMLElement | undefined => {
          if (!target) return undefined;
          const t = target.replace(/\s+/g, '').trim();
          if (!t) return undefined;
          return (
            items.find(el => (el.innerText || '').replace(/\s+/g, '').trim() === t) ||
            items.find(el => (el.innerText || '').replace(/\s+/g, '').includes(t)) ||
            items.find(el => isTextMatch(el.innerText || '', t))
          );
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

        const wheelCols = Array.from(popup.querySelectorAll('.van-picker-column')).filter(isVis);
        if (wheelCols.length > 0 || Boolean(popup.querySelector('.van-picker__columns'))) {
          const wheelLoading = Array.from(popup.querySelectorAll('.van-picker__loading, .van-loading')).some(isVis);
          const allItems = wheelCols.flatMap(col => Array.from(col.querySelectorAll('.van-picker-column__item')));
          const hasEmptyCol = wheelCols.length > 1 && wheelCols.some(col => col.querySelectorAll('.van-picker-column__item').length === 0);
          if (wheelLoading || allItems.length === 0 || (lvl < 4 && hasEmptyCol)) {
            return { kind: 'wait' as const, x: 0, y: 0, note: 'wheel-loading' };
          }
          for (const col of wheelCols) {
            const colItems = Array.from(col.querySelectorAll<HTMLElement>('.van-picker-column__item')).filter(isVis);
            const sel = col.querySelector<HTMLElement>('.van-picker-column__item--selected');
            const selText = (sel?.innerText || '').trim();
            if (pref && lvl < 3 && !isTextMatch(selText, pref)) {
              const matched = matchText(colItems, pref);
              if (matched && matched !== sel) {
                return { kind: 'option' as const, ...center(matched), note: `wheel-pref:${pref}` };
              }
            }
            if ((!selText || /^(请选择|暂不选择)$/.test(selText)) && lvl < 3) {
              const realOpt = colItems.find(el => {
                const t = (el.innerText || '').trim();
                return t && !/^(请选择|暂不选择)$/.test(t);
              });
              if (realOpt && realOpt !== sel) return { kind: 'option' as const, ...center(realOpt), note: 'wheel-select-real' };
            }
          }
          if (confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'wheel-confirm' };
        }

        const searchItems = Array.from(popup.querySelectorAll<HTMLElement>('.searchdata__item, .popup__search-item')).filter(isVis);
        if (searchItems.length > 0) {
          const selectedItem = searchItems.find(el => el.classList.contains('selected') || el.classList.contains('active'));
          if (selectedItem && confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'search-confirm' };
          const matched = matchText(searchItems, pref);
          const chosen = matched || searchItems[0];
          chosen.scrollIntoView({ block: 'center', behavior: 'instant' });
          return { kind: 'option' as const, ...center(chosen), note: matched ? `search-pref:${pref}` : 'search-pick' };
        }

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
            const preferred =
              matchText(activePaneOpts, regTarget) ||
              matchText(activePaneOpts, pref) ||
              activePaneOpts.find(el => (el.innerText || '').trim() === '上海市') ||
              activePaneOpts[0];
            preferred.scrollIntoView({ block: 'center', behavior: 'instant' });
            return {
              kind: 'cascader' as const,
              ...center(preferred),
              note: regTarget ? `cascader-path:${regTarget}` : 'cascader-pick',
            };
          }
          return { kind: 'wait' as const, x: 0, y: 0, note: 'cascader-loading' };
        }

        if (!cascaderRoot && lvl >= 1 && confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'list-confirm' };
        const listOpts = Array.from(popup.querySelectorAll<HTMLElement>('.van-cascader__option, .van-action-sheet__item, .van-cell, li, [role="option"]')).filter(el => {
          if (!isVis(el) || el.classList.contains('van-field')) return false;
          const r = el.getBoundingClientRect();
          if (r.left < -2 || r.right > window.innerWidth + 2) return false;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          return Boolean(t && !/^(请选择|取消|关闭|清空|确认|确定|完成)$/.test(t));
        });
        const opt = matchText(listOpts, pref) || listOpts[0];
        if (opt) {
          opt.scrollIntoView({ block: 'center', behavior: 'instant' });
          return { kind: 'option' as const, ...center(opt), note: pref ? `list-pref:${pref}` : 'list-pick' };
        }
        if (confirmBtn) return { kind: 'confirm' as const, ...center(confirmBtn), note: 'fallback-confirm' };
        return { kind: 'none' as const, x: 0, y: 0, note: 'unmatched' };
      },
      { lvl: level, pref: preferredValue || '', regTarget: regionPath[cascaderStep] || '' },
    );

    if (action?.note) lastNote = searchTyped ? `${action.note}+search` : action.note;
    if (!action || action.kind === 'none') break;
    if (action.kind === 'wait') {
      consecutiveWaits += 1;
      const idle = await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 8_000 });
      if (idle.waitedMs < 300) {
        await sleepWithAbort(450, signal);
      }
      if (consecutiveWaits >= 8) break;
      continue;
    }
    consecutiveWaits = 0;
    if (action.kind === 'cascader') {
      cascaderStep += 1;
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => session.interact({ type: 'click', x: action.x, y: action.y }),
        maxWaitMs: 12_000,
        settleMs: 550,
        noApiGraceMs: 750,
      });
    } else if (action.kind === 'confirm') {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => session.interact({ type: 'click', x: action.x, y: action.y }),
        maxWaitMs: 10_000,
        settleMs: 650,
        noApiGraceMs: 700,
      });
    } else {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => session.interact({ type: 'click', x: action.x, y: action.y }),
        maxWaitMs: 8_000,
        settleMs: 450,
        noApiGraceMs: 550,
      });
    }
    if (action.kind === 'confirm') break;
  }

  // 兜底关闭残留浮层（含 van-picker 超时未选出时的「取消」按钮），并等待选值后可能由 Vue watcher 延迟触发的级联接口全部静默
  const closedPopup = await page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
    };
    const cancelOrClose = Array.from(
      document.querySelectorAll<HTMLElement>('.van-picker__cancel, .van-cascader__close-icon, .van-popup__close-icon'),
    ).find(isVis);
    if (cancelOrClose) {
      cancelOrClose.click();
      return true;
    }
    return false;
  });
  await sleepWithAbort(closedPopup ? 300 : 200, signal);
  await session.waitForBusinessApisIdle({ signal, settleMs: 500, maxWaitMs: 10_000 });
  return lastNote;
}

export async function fillEmptyPickersAndInputs(
  session: BrowserRunSession,
  signal: AbortSignal,
  plan: FillPlan,
  onAction?: (text: string) => Promise<void>,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
): Promise<number> {
  const { page } = session;
  let filled = 0;

  for (const item of plan.textFields) {
    const ok = await fillInputByLabel(page, item.keywords, item.value, true);
    if (ok) {
      filled += 1;
      if (onAction) await onAction(`已填写「${item.label}」`);
    }
  }

  const radioRun = await session.runActionAndWaitForApis({
    signal,
    trigger: () =>
      page.evaluate(prefs => {
        const isRendered = (el: Element | null): el is HTMLElement => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
        };
        let count = 0;
        for (const g of Array.from(document.querySelectorAll('.van-radio-group')).filter(isRendered)) {
          let cur: HTMLElement | null = g.parentElement;
          let ctx = '';
          for (let d = 0; cur && d < 5; d++, cur = cur.parentElement) {
            const t = (cur.innerText || '').replace(/\s+/g, ' ').trim();
            if (t && t.length <= 120) {
              ctx = t;
              break;
            }
          }
          const radios = Array.from(g.querySelectorAll<HTMLElement>('.van-radio')).filter(isRendered);
          const matchedPref = prefs.find(p => p.keywords.some(k => ctx.includes(k)));
          if (matchedPref) {
            const targetRadio = radios.find(r => (r.innerText || '').replace(/\s+/g, '').includes(matchedPref.value));
            if (targetRadio) {
              const already = Boolean(targetRadio.querySelector('.van-radio__icon--checked, [aria-checked="true"]'));
              if (!already) {
                targetRadio.scrollIntoView({ block: 'center', behavior: 'instant' });
                targetRadio.click();
                count += 1;
              }
              continue;
            }
          }
          if (g.querySelector('.van-radio__icon--checked, [aria-checked="true"]')) continue;
          if (radios[0]) {
            radios[0].scrollIntoView({ block: 'center', behavior: 'instant' });
            radios[0].click();
            count += 1;
          }
        }
        return count;
      }, plan.radioPrefs),
    maxWaitMs: 8_000,
    settleMs: 500,
    noApiGraceMs: 450,
  });
  filled += radioRun.result;

  // 最多执行 2 轮扫描：首轮遇到因父级级联接口尚未返回而导致的空列表（wheel-loading）时，等接口静默后再补选一次
  for (let pass = 0; pass < 2; pass++) {
    const triedLabels = new Set<string>();
    let failedInPass = 0;

    for (let round = 0; round < 16; round++) {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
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
      const matchedPref = plan.pickerPrefs.find(p => p.keywords.some(k => nextPicker.label.includes(k)));
      const isRegionPicker = /现居|居住地|行政区划|省市区/.test(nextPicker.label);
      await openPickerStaged(session, nextPicker.label, clickX, clickY, signal, onLog);
      const lastPickerNote = await selectInsidePopup(
        session,
        signal,
        matchedPref?.value,
        isRegionPicker ? plan.regionPath : [],
      );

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
        failedInPass += 1;
        const failedApis = /loading/.test(lastPickerNote) ? session.getRecentFailedApis(120_000) : [];
        const apiHint =
          failedApis.length > 0
            ? `；关联上游异常接口：${failedApis
                .slice(-2)
                .map(a => `${a.method} ${a.path} -> HTTP ${a.status || 'ERR'}`)
                .join('，')}`
            : '';
        if (onLog) onLog('warn', `[Picker] 未选出「${nextPicker.label}」（${lastPickerNote}${apiHint}）`);
        if (onAction) await onAction(`未选出「${nextPicker.label}」（${lastPickerNote}${apiHint}）`);
      }
    }

    if (failedInPass === 0) break;
    if (pass === 0) {
      if (onLog) onLog('info', `[Picker] 本轮有 ${failedInPass} 个下拉项尚未选出，等待级联接口静默后重试一次`);
      await session.waitForBusinessApisIdle({ signal, settleMs: 600, maxWaitMs: 10_000 });
      await sleepWithAbort(600, signal);
    }
  }

  // 下拉选值完成后（可能由 jsLinkage 动态显隐或级联回填），再补扫一次空白文本项
  await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 8_000 });
  for (const item of plan.textFields) {
    const ok = await fillInputByLabel(page, item.keywords, item.value, true);
    if (ok) {
      filled += 1;
      if (onAction) await onAction(`已补填「${item.label}」`);
    }
  }

  // 外省市户籍等场景下，选择省/市/区后上游 jsLinkage 会将「产妇户籍地址 / 配偶户籍地址」仅自动回填为“省市区”前缀，
  // 导致缺少详细门牌号被表单校验拦截（如「请填写详细地址」）。此处统一检测并复用现有门牌号/完整地址兜底补全。
  const detailFallback = String(plan.addressDetailFallback || '').trim();
  const fullFallback = String(plan.fullAddressFallback || '').trim();
  if (detailFallback || fullFallback || plan.textFields.length > 0) {
    const addressOverrides = plan.textFields
      .filter(f => f.keywords.some(k => /^(产妇户籍地址|配偶户籍地址|现居地址)$/.test(k)))
      .map(f => ({ keywords: f.keywords, value: f.value }));

    const completed = await page.evaluate(
      ({ detail, full, overrides }) => {
        const isVis = (el: Element | null): el is HTMLElement => {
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
        const cleanLabel = (raw: string) => raw.replace(/\*/g, '').replace(/\s+/g, '').trim();
        const getFieldLabel = (input: Element): string => {
          const cell = input.closest('.van-field, .van-cell');
          const labelEl = cell?.querySelector('.van-field__label, .van-cell__title');
          if (labelEl) {
            const t = cleanLabel(labelEl.textContent || '');
            if (t) return t;
          }
          let cur = input.parentElement;
          for (let d = 0; cur && d < 5; d++, cur = cur.parentElement) {
            const t = cleanLabel(cur.innerText || '');
            if (t && t.length <= 40) return t;
          }
          return '';
        };
        const getFieldError = (input: Element): string => {
          const cell = input.closest('.van-field, .van-cell');
          const errEl = cell?.querySelector('.van-field__error-message');
          return (errEl?.textContent || '').replace(/\s+/g, ' ').trim();
        };

        const allInputs = Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
            'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea',
          ),
        ).filter(isVis);

        const valueByLabel = new Map<string, string>();
        for (const inp of allInputs) {
          const lbl = getFieldLabel(inp);
          if (lbl && !valueByLabel.has(lbl)) {
            valueByLabel.set(lbl, String(inp.value || '').trim());
          }
        }

        const groups: Array<{ target: string; parts: string[] }> = [
          { target: '产妇户籍地址', parts: ['产妇户籍地址省', '产妇户籍地址市', '产妇户籍地址区'] },
          { target: '配偶户籍地址', parts: ['配偶户籍地址省', '配偶户籍地址市', '配偶户籍地址区'] },
          { target: '现居地址', parts: ['现居地址省', '现居地址市', '现居地址区', '现居地址街道'] },
        ];

        const results: Array<{ label: string; before: string; after: string }> = [];
        for (const group of groups) {
          const targetInput = allInputs.find(
            inp => !inp.readOnly && !inp.disabled && getFieldLabel(inp) === group.target,
          );
          if (!targetInput) continue;

          const curVal = String(targetInput.value || '').trim();
          const curClean = curVal.replace(/\s+/g, '');
          const errText = getFieldError(targetInput);
          const partVals = group.parts.map(p => (valueByLabel.get(p) || '').trim()).filter(Boolean);
          const rawPrefix = partVals.join('');
          const dedupPrefix = partVals
            .filter((v, idx) => idx === 0 || v !== partVals[idx - 1])
            .join('');
          const prefixCandidates = [rawPrefix, dedupPrefix].filter(Boolean);

          const isEmpty = !curClean;
          const isPrefixOnly = Boolean(
            curClean && prefixCandidates.some(p => curClean === p.replace(/\s+/g, '')),
          );
          const hasAddrError = /请填写详细地址|详细地址|准确填写完整/.test(errText);

          if (!isEmpty && !isPrefixOnly && !hasAddrError) continue;

          const override = overrides.find(o => o.keywords.includes(group.target));
          let nextVal = '';
          if (override && override.value && override.value !== curVal) {
            nextVal = override.value;
          } else if (isPrefixOnly || hasAddrError) {
            if (detail && !curClean.includes(detail.replace(/\s+/g, ''))) {
              nextVal = `${curVal}${detail}`;
            } else if (full && full !== curVal) {
              nextVal = full;
            }
          } else if (isEmpty) {
            const bestPrefix = dedupPrefix || rawPrefix;
            if (bestPrefix && detail) {
              nextVal = `${bestPrefix}${detail}`;
            } else if (full) {
              nextVal = full;
            }
          }

          if (nextVal && nextVal !== curVal) {
            targetInput.scrollIntoView({ block: 'center', behavior: 'instant' });
            setNative(targetInput, nextVal);
            results.push({ label: group.target, before: curVal, after: nextVal });
          }
        }
        return results;
      },
      { detail: detailFallback, full: fullFallback, overrides: addressOverrides },
    );

    for (const item of completed) {
      filled += 1;
      if (onLog) {
        onLog(
          'info',
          `[地址补全] 「${item.label}」${item.before ? `由「${item.before}」` : '为空，'}补全为「${item.after}」`,
        );
      }
      if (onAction) await onAction(`已补全「${item.label}」`);
    }
  }

  return filled;
}

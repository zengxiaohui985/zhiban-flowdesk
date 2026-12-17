import { existsSync } from 'node:fs';
import type { Page } from 'playwright-core';

export async function dismissInfoDialogs(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    const dialog = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
    if (!dialog) return null;
    const text = (dialog.innerText || '').replace(/\s+/g, ' ').trim();
    if (
      /抱歉|加载失败|失败|异常|错误|拦截|不可办理|不符合|校验未通过|系统繁忙|请稍后再试|线上帮办/.test(text) &&
      !/成功|通过/.test(text)
    ) {
      return null;
    }
    const btns = Array.from(dialog.querySelectorAll<HTMLElement>('button, .van-dialog__confirm, .van-button')).filter(isVis);
    const target = btns.find(b => /^(确定|我知道了|我已知悉|同意|关闭|好的|确认)$/.test((b.innerText || '').trim()));
    if (target) {
      target.click();
      return (target.innerText || '').trim();
    }
    return null;
  });
}

export async function clickButtonByText(page: Page, texts: string[]): Promise<string | null> {
  return page.evaluate(targets => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const els = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, [role="button"], .van-button, .list-btn, .btn, .bank-verify-btn, [class*="-btn"], [class*="btn-"], a',
      ),
    ).filter(isVis);

    for (const kw of targets) {
      const cleanKw = kw.replace(/\s+/g, '');
      const exact = els.find(
        el => !(el as HTMLButtonElement).disabled && (el.innerText || el.textContent || '').replace(/\s+/g, '') === cleanKw,
      );
      if (exact) {
        exact.scrollIntoView({ block: 'center', behavior: 'instant' });
        exact.click();
        return kw;
      }
    }
    const leafEls = Array.from(document.querySelectorAll<HTMLElement>('div, span')).filter(el => isVis(el) && el.children.length === 0);
    for (const kw of targets) {
      const cleanKw = kw.replace(/\s+/g, '');
      const exactLeaf = leafEls.find(el => (el.innerText || el.textContent || '').replace(/\s+/g, '') === cleanKw);
      if (exactLeaf) {
        exactLeaf.scrollIntoView({ block: 'center', behavior: 'instant' });
        exactLeaf.click();
        return kw;
      }
    }
    for (const kw of targets) {
      const loose = els.find(el => !(el as HTMLButtonElement).disabled && (el.innerText || el.textContent || '').includes(kw));
      if (loose) {
        loose.scrollIntoView({ block: 'center', behavior: 'instant' });
        loose.click();
        return kw;
      }
    }
    return null;
  }, texts);
}

export async function fillInputByLabel(
  page: Page,
  keywords: string[],
  value: string,
  onlyEmpty = false,
): Promise<boolean> {
  if (!value) return false;
  return page.evaluate(
    ({ kws, val, emptyOnly }) => {
      const isVis = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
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
      const findLabelText = (input: Element) => {
        const ph = input.getAttribute('placeholder') || '';
        let cur = input.parentElement;
        for (let depth = 0; cur && depth < 5; depth++, cur = cur.parentElement) {
          const txt = (cur.innerText || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length <= 120) return `${txt} ${ph}`;
        }
        return ph;
      };
      const inputs = Array.from(
        document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea',
        ),
      ).filter(el => isVis(el) && !el.readOnly && !el.disabled);

      for (const input of inputs) {
        if (emptyOnly && String(input.value || '').trim()) continue;
        const labelText = findLabelText(input);
        if (kws.some(k => labelText.includes(k))) {
          input.scrollIntoView({ block: 'center', behavior: 'instant' });
          setNative(input, val);
          return true;
        }
      }
      return false;
    },
    { kws: keywords, val: value, emptyOnly: onlyEmpty },
  );
}

export async function checkVisibleAgreements(page: Page): Promise<number> {
  return page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    let count = 0;
    const boxes = Array.from(
      document.querySelectorAll<HTMLElement>('.form__agree, .van-checkbox, [role="checkbox"], input[type="checkbox"]'),
    ).filter(isVis);
    for (const box of boxes) {
      const checked =
        box.getAttribute('aria-checked') === 'true' ||
        box.classList.contains('van-checkbox--checked') ||
        Boolean(box.querySelector('.van-checkbox__icon--checked')) ||
        (box.tagName === 'INPUT' && (box as HTMLInputElement).checked);
      if (!checked) {
        box.scrollIntoView({ block: 'center', behavior: 'instant' });
        box.click();
        count++;
      }
    }
    return count;
  });
}

export async function uploadMaterialFile(page: Page, absPath: string): Promise<boolean> {
  if (!existsSync(absPath)) return false;
  try {
    const input = page.locator('input[type="file"]').first();
    if ((await input.count()) === 0) return false;
    await input.setInputFiles(absPath);
    return true;
  } catch {
    return false;
  }
}

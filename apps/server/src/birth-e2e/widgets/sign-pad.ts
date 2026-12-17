import { createRequire } from 'node:module';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { VIEWPORT, cleanPersonName } from '../rules.ts';

const require = createRequire(import.meta.url);

type HanziCharData = {
  medians?: number[][][];
};

type Point = { x: number; y: number };

const charStrokeCache = new Map<string, number[][][] | null>();

function loadCharMedians(ch: string): number[][][] | null {
  if (charStrokeCache.has(ch)) return charStrokeCache.get(ch) ?? null;
  try {
    const data = require(`hanzi-writer-data/${ch}.json`) as HanziCharData;
    const medians = Array.isArray(data?.medians) && data.medians.length > 0 ? data.medians : null;
    charStrokeCache.set(ch, medians);
    return medians;
  } catch {
    charStrokeCache.set(ch, null);
    return null;
  }
}

function clampPoint(x: number, y: number): Point {
  return {
    x: Math.max(2, Math.min(VIEWPORT.width - 2, Math.round(x))),
    y: Math.max(2, Math.min(VIEWPORT.height - 2, Math.round(y))),
  };
}

/**
 * 将姓名汉字标准笔顺（hanzi-writer-data）映射为签名板画布坐标：
 * - 自动识别上海出生一件事横屏画板（在竖屏中顺时针旋转 90° 竖排）
 * - 自动对每个笔画做轻微自然手写抖动
 * - 生僻字或空名自动兜底为流畅连笔签名
 */
export function buildHandwritingStrokes(
  signerName: string,
  rect: { x: number; y: number; w: number; h: number },
): Point[][] {
  const clean = cleanPersonName(signerName).replace(/\s+/g, '');
  const chars = [...clean].slice(0, 4);
  const isPortraitRotated = rect.h > rect.w * 1.15;

  const strokes: Point[][] = [];
  if (chars.length > 0) {
    const charEntries = chars.map(ch => ({ ch, medians: loadCharMedians(ch) }));
    const hasAnyMedians = charEntries.some(e => e.medians && e.medians.length > 0);

    if (hasAnyMedians) {
      const n = charEntries.length;
      if (isPortraitRotated) {
        const usableH = rect.h * 0.72;
        const boxSize = Math.min(rect.w * 0.58, (usableH / n) * 0.9);
        const gap = boxSize * 0.14;
        const totalH = n * boxSize + (n - 1) * gap;
        const startY = rect.y + (rect.h - totalH) / 2;
        const boxLeft = rect.x + (rect.w - boxSize) / 2;

        charEntries.forEach(({ medians }, idx) => {
          if (!medians) return;
          const boxTop = startY + idx * (boxSize + gap);
          for (const median of medians) {
            if (!Array.isArray(median) || median.length < 2) continue;
            const stroke: Point[] = [];
            for (const pt of median) {
              const nx = Math.max(0, Math.min(1, Number(pt[0]) / 1024));
              // MakeMeAHanzi Y 轴向上，范围约 [-124, 900]
              const ny = Math.max(0, Math.min(1, (900 - Number(pt[1])) / 1024));
              const jitterX = (Math.random() - 0.5) * 2.4;
              const jitterY = (Math.random() - 0.5) * 2.4;
              // 顺时针旋转 90°：字顶朝右、字左朝上，与画板背景水印方向完全一致
              const px = boxLeft + (1 - ny) * boxSize + jitterX;
              const py = boxTop + nx * boxSize + jitterY;
              stroke.push(clampPoint(px, py));
            }
            if (stroke.length >= 2) strokes.push(stroke);
          }
        });
      } else {
        const usableW = rect.w * 0.76;
        const boxSize = Math.min(rect.h * 0.62, (usableW / n) * 0.9);
        const gap = boxSize * 0.14;
        const totalW = n * boxSize + (n - 1) * gap;
        const startX = rect.x + (rect.w - totalW) / 2;
        const boxTop = rect.y + (rect.h - boxSize) / 2;

        charEntries.forEach(({ medians }, idx) => {
          if (!medians) return;
          const boxLeft = startX + idx * (boxSize + gap);
          for (const median of medians) {
            if (!Array.isArray(median) || median.length < 2) continue;
            const stroke: Point[] = [];
            for (const pt of median) {
              const nx = Math.max(0, Math.min(1, Number(pt[0]) / 1024));
              const ny = Math.max(0, Math.min(1, (900 - Number(pt[1])) / 1024));
              const jitterX = (Math.random() - 0.5) * 2.4;
              const jitterY = (Math.random() - 0.5) * 2.4;
              stroke.push(clampPoint(boxLeft + nx * boxSize + jitterX, boxTop + ny * boxSize + jitterY));
            }
            if (stroke.length >= 2) strokes.push(stroke);
          }
        });
      }
    }
  }

  if (strokes.length > 0) return strokes;

  // 兜底流畅连笔轨迹
  return [
    [
      clampPoint(rect.x + rect.w * 0.35, rect.y + rect.h * 0.25),
      clampPoint(rect.x + rect.w * 0.52, rect.y + rect.h * 0.36),
      clampPoint(rect.x + rect.w * 0.42, rect.y + rect.h * 0.48),
      clampPoint(rect.x + rect.w * 0.62, rect.y + rect.h * 0.58),
      clampPoint(rect.x + rect.w * 0.48, rect.y + rect.h * 0.70),
      clampPoint(rect.x + rect.w * 0.66, rect.y + rect.h * 0.78),
    ],
  ];
}

async function dispatchTouchStroke(session: BrowserRunSession, stroke: Point[], signal: AbortSignal): Promise<void> {
  if (stroke.length < 2) return;
  const { cdp } = session;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: stroke[0].x, y: stroke[0].y, radiusX: 2, radiusY: 2, force: 1, id: 1 }],
  });
  for (let i = 1; i < stroke.length; i++) {
    await sleepWithAbort(18, signal);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: stroke[i].x, y: stroke[i].y, radiusX: 2, radiusY: 2, force: 1, id: 1 }],
    });
  }
  await sleepWithAbort(16, signal);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

export async function drawSignatureOnCanvas(
  session: BrowserRunSession,
  signal: AbortSignal,
  signerName = '',
): Promise<{ drawn: boolean; strokeCount: number; usedHanzi: boolean }> {
  const { page } = session;
  const rect = await page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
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
  });
  if (!rect) return { drawn: false, strokeCount: 0, usedHanzi: false };

  const strokes = buildHandwritingStrokes(signerName, rect);
  const usedHanzi = strokes.length > 1;

  for (const stroke of strokes) {
    await dispatchTouchStroke(session, stroke, signal);
    await sleepWithAbort(28, signal);
  }
  await sleepWithAbort(160, signal);

  // 若签名板「提交」按钮仍置灰，补充一次鼠标拖拽兼容桌面监听画布
  const stillDisabled = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.tb-seal-mobile button, .van-popup button')).find(b =>
      /^(提交|确定|确认签章)$/.test((b.innerText || '').replace(/\s+/g, '').trim()),
    );
    return Boolean(btn && (btn.disabled || btn.classList.contains('van-button--disabled')));
  });
  if (stillDisabled && strokes[0]) {
    const s = strokes[0];
    await page.mouse.move(s[0].x, s[0].y);
    await page.mouse.down();
    for (let i = 1; i < s.length; i++) {
      await sleepWithAbort(25, signal);
      await page.mouse.move(s[i].x, s[i].y);
    }
    await page.mouse.up();
  }

  return { drawn: true, strokeCount: strokes.length, usedHanzi };
}

export async function clickSignPadSubmit(session: BrowserRunSession): Promise<string | null> {
  return session.page.evaluate(() => {
    const isVis = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const scope = document.querySelector('.tb-seal-mobile') || document;
    const btns = Array.from(scope.querySelectorAll<HTMLButtonElement>('button, .van-button')).filter(isVis);
    const target = btns.find(
      b =>
        !b.disabled &&
        !b.classList.contains('van-button--disabled') &&
        /^(提交|确定|确认签章)$/.test((b.innerText || '').replace(/\s+/g, '').trim()),
    );
    if (!target) return null;
    const label = (target.innerText || '').replace(/\s+/g, '').trim();
    target.click();
    return label;
  });
}

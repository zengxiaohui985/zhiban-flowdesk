import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BirthE2ePair, LoginEnv } from '@zhiban/contracts';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { detectPageState, emitProgress, type ProgressCb } from '../dom-helper.ts';
import { cleanPersonName, formatDialogText, isErrorDialogText, splitRegionPath, type FillPlan } from '../rules.ts';
import { checkVisibleAgreements, clickButtonByText, dismissInfoDialogs, fillInputByLabel } from '../widgets/form-common.ts';
import { fillEmptyPickersAndInputs } from '../widgets/vant-picker.ts';

const PAGE_STEP_PAUSE_MS = 900;

function buildFatherAddress(pair: BirthE2ePair): string {
  const fd = pair.fillData;
  const region = splitRegionPath(fd?.addressRegionPath).join('');
  const door = String(fd?.addressDoorNo || '').trim();
  const combined = `${region}${door}`.trim();
  if (combined) return combined;
  return String(fd?.receiverAddress || '').trim();
}

function buildFatherAuthFillPlan(pair: BirthE2ePair): FillPlan {
  const fatherAddr = buildFatherAddress(pair);
  const textFields: FillPlan['textFields'] = [];
  if (pair.fatherPhone.trim()) {
    textFields.push({ keywords: ['联系电话', '手机号'], value: pair.fatherPhone.trim(), label: '联系电话' });
  }
  if (fatherAddr) {
    textFields.push({ keywords: ['现居住地址', '现居地址'], value: fatherAddr, label: '现居住地址' });
    textFields.push({ keywords: ['父亲户籍地址', '户籍地址'], value: fatherAddr, label: '父亲户籍地址' });
  }
  return {
    textFields,
    pickerPrefs: [{ keywords: ['父亲民族', '民族'], value: '汉族', label: '父亲民族' }],
    radioPrefs: [],
    regionPath: splitRegionPath(pair.fillData?.addressRegionPath),
  };
}

async function clickDialogConfirm(
  session: BrowserRunSession,
  signal: AbortSignal,
): Promise<string | null> {
  const res = await session.runActionAndWaitForApis({
    signal,
    trigger: () =>
      session.page.evaluate(() => {
        const isVis = (el: Element | null): el is HTMLElement => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
        };
        const dialog = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
        if (!dialog) return null;
        const btns = Array.from(dialog.querySelectorAll<HTMLElement>('button, .van-dialog__confirm, .van-button')).filter(isVis);
        const target = btns.find(b => /^(确认|确定|我知道了|好的)$/.test((b.innerText || '').replace(/\s+/g, '').trim()));
        if (!target) return null;
        const label = (target.innerText || '').replace(/\s+/g, '').trim();
        target.click();
        return label;
      }),
    maxWaitMs: 8_000,
    settleMs: 450,
    noApiGraceMs: 1_000,
  });
  return res.result;
}

async function uploadMissingFatherMaterials(options: {
  session: BrowserRunSession;
  materialPath: string;
  signal: AbortSignal;
  onProgress: ProgressCb;
  onLog?: (level: 'info' | 'warn', msg: string) => void;
}): Promise<number> {
  const { session, materialPath, signal, onProgress, onLog } = options;
  const { page } = session;

  // 逐一检查页面上每个上传控件对应的材料卡片是否已有预览图，缺失则上传
  const slots = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    return inputs.map((inp, index) => {
      let card: HTMLElement | null = inp.closest('.van-uploader') as HTMLElement | null;
      let label = `材料 ${index + 1}`;
      let cur: HTMLElement | null = inp.parentElement;
      for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
        const txt = (cur.innerText || '').replace(/\s+/g, ' ').trim();
        const m = txt.match(/父亲户口簿|父亲身份证|父亲结婚证/);
        if (m) {
          label = m[0];
          card = cur;
          break;
        }
      }
      const scope = card || inp.parentElement;
      const hasPreview = Boolean(
        scope &&
          (scope.querySelector('.van-uploader__preview, .van-uploader__preview-image') ||
            Array.from(scope.querySelectorAll<HTMLImageElement>('img')).some(img => {
              const r = img.getBoundingClientRect();
              return r.width >= 30 && r.height >= 30;
            })),
      );
      return { index, label, hasPreview };
    });
  });

  const missingSlots = slots.filter(s => !s.hasPreview);
  if (missingSlots.length === 0) {
    return 0;
  }

  if (!materialPath || !existsSync(materialPath)) {
    const reason = materialPath
      ? `配置的材料上传图片不存在：${materialPath}，请在「系统配置」中重新上传或修改路径`
      : `父亲授权材料缺失（${missingSlots.map(s => s.label).join('、')}），请先在「系统配置」中上传材料上传图片`;
    onLog?.('warn', `[父亲材料上传] ${reason}`);
    await emitProgress(session, 'father-auth-material', '父亲材料上传', reason, onProgress);
    throw new Error(reason);
  }

  let uploadedCount = 0;
  for (const slot of missingSlots) {
    const uploadRun = await session.runActionAndWaitForApis({
      signal,
      trigger: async () => {
        const locator = page.locator('input[type="file"]').nth(slot.index);
        if ((await locator.count()) === 0) return false;
        await locator.setInputFiles(materialPath);
        return true;
      },
      maxWaitMs: 15_000,
      settleMs: 500,
      noApiGraceMs: 1_000,
    });
    if (uploadRun.result) {
      uploadedCount += 1;
      onLog?.('info', `[父亲材料上传] 已上传「${slot.label}」`);
      await emitProgress(session, 'father-auth-material', '父亲材料上传', `已上传「${slot.label}」`, onProgress);
    }
  }

  return uploadedCount;
}

export async function runFatherAuthStateMachine(options: {
  session: BrowserRunSession;
  env: LoginEnv;
  explainUrl: string;
  pair: BirthE2ePair;
  materialImagePath?: string;
  signal: AbortSignal;
  onProgress: ProgressCb;
  onLog?: (level: 'info' | 'warn', msg: string) => void;
}): Promise<void> {
  const { session, env, explainUrl, pair, signal, onProgress, onLog } = options;
  const { page } = session;
  const motherName = cleanPersonName(pair.motherName);
  const configuredMaterialPath = options.materialImagePath?.trim() ? resolve(options.materialImagePath.trim()) : '';

  await session.navigateAndWait(explainUrl, signal, 1400);
  await emitProgress(session, 'explain', '事项说明（父亲授权）', '已打开事项说明页', onProgress);

  let revokedOnce = false;
  const pageRetries = new Map<string, number>();

  for (let tick = 0; tick < 30; tick++) {
    const state = await detectPageState(page);

    if (state.hasDialog) {
      const dlg = formatDialogText(state.dialogText);
      if (isErrorDialogText(state.dialogText)) {
        const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
        onLog?.('warn', msg);
        await emitProgress(session, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(msg);
      }
      if (/是否确认撤回|是否确认撤销|撤销成功|撤回成功/.test(dlg)) {
        const clicked = await clickDialogConfirm(session, signal);
        onLog?.('info', `[父亲授权] 弹窗「${dlg}」已点击「${clicked || '确认'}」`);
        await emitProgress(session, state.pageId, state.pageTitle, `弹窗已确认（${dlg.slice(0, 24)}）`, onProgress);
        await sleepWithAbort(450, signal);
        continue;
      }
      const dismissed = await dismissInfoDialogs(page);
      if (dismissed) {
        onLog?.('info', `[父亲授权] 自动关闭提示弹窗（${dismissed}）：${dlg}`);
        await emitProgress(session, state.pageId, state.pageTitle, `自动关闭提示弹窗（${dismissed}）`, onProgress);
        await sleepWithAbort(450, signal);
        continue;
      }
    }

    if (state.pageId === 'success') {
      onLog?.('info', '[父亲授权] 已到达提交成功页，父亲授权完成');
      await emitProgress(session, 'success', '提交成功（父亲授权）', '父亲授权提交成功', onProgress);
      return;
    }

    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);
    if (retries > 4 && state.pageId !== 'unknown') {
      const msg = `[父亲授权] 在「${state.pageTitle}」(${state.pageId}) 连续 4 轮未推进，已熔断`;
      onLog?.('warn', msg);
      await emitProgress(session, state.pageId, state.pageTitle, msg, onProgress);
      throw new Error(msg);
    }

    if (state.pageId === 'explain') {
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['立即办理']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      onLog?.('info', '[事项说明（父亲授权）] 点击「立即办理」');
      await emitProgress(session, 'explain', '事项说明（父亲授权）', '已点击「立即办理」', onProgress);
      continue;
    }

    if (state.pageId === 'accredit') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
      await emitProgress(
        session,
        'accredit',
        '父亲授权页',
        revokedOnce ? `已撤回旧记录，正在重新填写母亲信息（${motherName}）…` : `正在填写母亲信息（${motherName}）…`,
        onProgress,
      );
      await fillInputByLabel(page, ['母亲姓名', '姓名'], motherName);
      await fillInputByLabel(page, ['母亲身份证号码', '身份证', '证件号码'], pair.motherIdCard);
      const checked = await checkVisibleAgreements(page);
      if (checked === 0) {
        // 兼容自定义圆形勾选框（我已知悉，同意授权调用证照等信息。）
        await page.evaluate(() => {
          const isVis = (el: Element | null): el is HTMLElement => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
          };
          const textEl = Array.from(document.querySelectorAll<HTMLElement>('div, span, p, label')).find(
            el => isVis(el) && /我已知悉.*同意授权/.test((el.innerText || '').trim()),
          );
          if (!textEl) return;
          const row = textEl.parentElement || textEl;
          const icon = Array.from(
            row.querySelectorAll<HTMLElement>('input[type="checkbox"], input[type="radio"], .van-checkbox, .van-radio, [class*="check"], [class*="radio"], i, svg'),
          ).find(el => isVis(el) && el.getBoundingClientRect().width <= 40);
          (icon || textEl).click();
        });
      }
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步', '确认授权']),
        maxWaitMs: 10_000,
        settleMs: 450,
        noApiGraceMs: 1_200,
      });
      onLog?.('info', `[父亲授权页] 已填写母亲信息（${motherName}）并点击下一步`);
      await emitProgress(session, 'accredit', '父亲授权页', `已填写母亲信息（${motherName}）并推进`, onProgress);
      continue;
    }

    if (state.pageId === 'father-auth-view') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
      await emitProgress(session, 'father-auth-view', '父亲授权记录', '检测到已有授权记录，准备撤回…', onProgress);
      if (env === 'production') {
        onLog?.('info', '[父亲授权记录] 生产环境禁止自动撤回，保留既有父亲授权并继续');
        await emitProgress(session, 'father-auth-view', '父亲授权记录', '生产环境保留既有授权记录', onProgress);
        return;
      }
      if (revokedOnce) {
        const msg = '[父亲授权记录] 已执行过一次撤回，但仍停留在已有授权记录页，已熔断';
        onLog?.('warn', msg);
        await emitProgress(session, 'father-auth-view', '父亲授权记录', msg, onProgress);
        throw new Error(msg);
      }
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      const clickedRevoke = await clickButtonByText(page, ['撤回']);
      if (!clickedRevoke) {
        await sleepWithAbort(500, signal);
        continue;
      }
      onLog?.('info', '[父亲授权记录] 检测到已有授权记录，点击「撤回」');
      await emitProgress(session, 'father-auth-view', '父亲授权记录', '检测到已有记录，点击「撤回」', onProgress);

      // 等待「是否确认撤回」弹窗并点击「确认」
      await sleepWithAbort(450, signal);
      const confirmedRevoke = await clickDialogConfirm(session, signal);
      if (confirmedRevoke) {
        onLog?.('info', `[父亲授权记录] 「是否确认撤回」弹窗点击「${confirmedRevoke}」`);
        await emitProgress(session, 'father-auth-view', '父亲授权记录', '已确认撤回，等待撤销结果…', onProgress);
      }

      // 等待二次「撤销成功 / 撤回成功」弹窗并再次点击「确认」
      for (let wait = 0; wait < 8; wait++) {
        await sleepWithAbort(450, signal);
        const st2 = await detectPageState(page);
        if (st2.hasDialog) {
          if (isErrorDialogText(st2.dialogText)) {
            const dlg = formatDialogText(st2.dialogText);
            throw new Error(`[父亲授权撤回] 弹出异常提示：「${dlg}」`);
          }
          const ok2 = await clickDialogConfirm(session, signal);
          onLog?.('info', `[父亲授权记录] 撤回结果弹窗点击「${ok2 || '确认'}」`);
          await emitProgress(session, 'father-auth-view', '父亲授权记录', '撤回成功，准备重新填写授权', onProgress);
          break;
        }
        if (st2.pageId === 'explain') break;
      }

      revokedOnce = true;
      pageRetries.clear();
      await sleepWithAbort(600, signal);
      continue;
    }

    if (state.pageId === 'father-auth-material') {
      await emitProgress(session, 'father-auth-material', '父亲材料上传', '正在核验父亲授权材料…', onProgress);
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
      const uploadedCount = await uploadMissingFatherMaterials({
        session,
        materialPath: configuredMaterialPath,
        signal,
        onProgress,
        onLog,
      });
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 8_000,
        settleMs: 450,
        noApiGraceMs: 1_000,
      });
      const detail = uploadedCount > 0 ? `已补传 ${uploadedCount} 份材料并点击「下一步」` : '三份材料均已就绪，点击「下一步」';
      onLog?.('info', `[父亲材料上传] ${detail}`);
      await emitProgress(session, 'father-auth-material', '父亲材料上传', detail, onProgress);
      continue;
    }

    if (state.pageId === 'father-auth-form') {
      await emitProgress(session, 'father-auth-form', '父亲信息填报', '正在核验并补填父亲表单信息…', onProgress);
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
      const fillPlan = buildFatherAuthFillPlan(pair);
      const filledCount = await fillEmptyPickersAndInputs(
        session,
        signal,
        fillPlan,
        async actionText => {
          await emitProgress(session, 'father-auth-form', '父亲信息填报', actionText, onProgress);
        },
        onLog,
      );
      if (filledCount > 0 && retries < 3) {
        pageRetries.set('father-auth-form', 1);
      }
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      const submitRun = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['提交', '确认提交']),
        maxWaitMs: 15_000,
        settleMs: 600,
        noApiGraceMs: 1_500,
      });
      onLog?.('info', `[父亲信息填报] 已补填 ${filledCount} 项空白字段并点击「${submitRun.result || '提交'}」`);
      await emitProgress(
        session,
        'father-auth-form',
        '父亲信息填报',
        filledCount > 0 ? `已补填 ${filledCount} 项并点击「提交」` : '点击「提交」',
        onProgress,
      );
      continue;
    }

    await sleepWithAbort(600, signal);
  }

  const last = await detectPageState(page);
  await emitProgress(session, last.pageId, last.pageTitle, '父亲授权超时未完成，已熔断', onProgress);
  throw new Error(`[父亲授权] 超时未到达授权提交成功页（当前停留：${last.pageTitle} / ${last.pageId}）`);
}

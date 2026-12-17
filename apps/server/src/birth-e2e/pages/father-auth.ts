import type { BirthE2ePair } from '@zhiban/contracts';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { detectPageState, emitProgress, type ProgressCb } from '../dom-helper.ts';
import { cleanPersonName, formatDialogText, isErrorDialogText } from '../rules.ts';
import { checkVisibleAgreements, clickButtonByText, dismissInfoDialogs, fillInputByLabel } from '../widgets/form-common.ts';

export async function runFatherAuthStateMachine(options: {
  session: BrowserRunSession;
  explainUrl: string;
  pair: BirthE2ePair;
  signal: AbortSignal;
  onProgress: ProgressCb;
}): Promise<void> {
  const { session, explainUrl, pair, signal, onProgress } = options;
  const { page } = session;
  const motherName = cleanPersonName(pair.motherName);

  await session.navigateAndWait(explainUrl, signal, 1400);
  await emitProgress(session, 'explain', '事项说明（父亲授权）', '已打开事项说明页', onProgress);

  let submittedAuth = false;
  for (let tick = 0; tick < 10; tick++) {
    const state = await detectPageState(page);
    if (state.hasDialog) {
      if (isErrorDialogText(state.dialogText)) {
        const dlg = formatDialogText(state.dialogText);
        await emitProgress(session, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(`[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`);
      }
      const dismissed = await dismissInfoDialogs(page);
      if (dismissed) {
        await emitProgress(session, state.pageId, state.pageTitle, `自动关闭提示弹窗（${dismissed}）`, onProgress);
        await sleepWithAbort(450, signal);
        continue;
      }
    }

    if (state.pageId === 'explain') {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['立即办理']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      await emitProgress(session, 'explain', '事项说明（父亲授权）', '已点击「立即办理」', onProgress);
      continue;
    }

    if (state.pageId === 'accredit') {
      await fillInputByLabel(page, ['母亲姓名', '姓名'], motherName);
      await fillInputByLabel(page, ['身份证', '证件号码'], pair.motherIdCard);
      await checkVisibleAgreements(page);
      await sleepWithAbort(350, signal);
      const res = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步', '确认授权']),
        maxWaitMs: 8_000,
        settleMs: 400,
        noApiGraceMs: 1_200,
      });
      if (res.result) submittedAuth = true;
      await emitProgress(session, 'accredit', '父亲授权页', `已填写母亲信息（${motherName}）并提交授权`, onProgress);
      continue;
    }

    if (submittedAuth && state.pageId !== 'unknown') {
      await emitProgress(session, state.pageId, state.pageTitle, '父亲授权确认完成', onProgress);
      return;
    }

    await sleepWithAbort(600, signal);
  }

  const last = await detectPageState(page);
  await emitProgress(session, last.pageId, last.pageTitle, '父亲授权超时未完成，已熔断', onProgress);
  throw new Error(`[父亲授权] 超时未进入授权完成态（当前停留：${last.pageTitle} / ${last.pageId}）`);
}

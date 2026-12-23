import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { detectPageState, emitProgress, type ProgressCb } from '../dom-helper.ts';
import { cleanPersonName, formatDialogText, isErrorDialogText } from '../rules.ts';
import { clickButtonByText, dismissInfoDialogs } from '../widgets/form-common.ts';
import { clickSignPadSubmit, drawSignatureOnCanvas } from '../widgets/sign-pad.ts';

export async function runFatherSignStateMachine(options: {
  session: BrowserRunSession;
  explainUrl: string;
  fatherName?: string;
  signal: AbortSignal;
  onProgress: ProgressCb;
  onLog: (level: 'info' | 'warn', msg: string) => void;
}): Promise<void> {
  const { session, explainUrl, fatherName = '', signal, onProgress, onLog } = options;
  const { page } = session;
  const signerName = cleanPersonName(fatherName);

  await session.navigateAndWait(explainUrl, signal, 1400);
  await emitProgress(session, 'explain', '事项说明（父亲签章）', '已打开签章入口页', onProgress);

  const pageRetries = new Map<string, number>();
  for (let tick = 0; tick < 15; tick++) {
    const state = await detectPageState(page);
    if (state.hasDialog && isErrorDialogText(state.dialogText)) {
      const dlg = formatDialogText(state.dialogText);
      const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
      onLog('warn', msg);
      await emitProgress(session, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
      throw new Error(msg);
    }
    if (
      state.pageId === 'sign-success' ||
      state.pageId === 'success' ||
      /签章成功|签署成功|办件提交成功/.test(state.dialogText)
    ) {
      await dismissInfoDialogs(page);
      onLog('info', '[父亲签章] 签章成功弹窗已确认（数据正式提交）');
      await emitProgress(session, 'sign-success', '签章成功', '父亲签章闭环完成，数据正式提交', onProgress);
      return;
    }

    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);
    if (retries > 4 && state.pageId !== 'unknown') {
      const msg = `[父亲签章] 在「${state.pageTitle}」(${state.pageId}) 停留超过 4 轮未推进，已熔断`;
      onLog('warn', msg);
      await emitProgress(session, state.pageId, state.pageTitle, msg, onProgress);
      throw new Error(msg);
    }

    if (state.pageId === 'explain') {
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['签章办件']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_200,
      });
      onLog('info', '[事项说明] 点击「签章办件」');
      await emitProgress(session, 'explain', '事项说明（父亲签章）', '点击「签章办件」', onProgress);
      continue;
    }

    if (state.pageId === 'book-list') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 500, maxWaitMs: 12_000 });
      const res = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['去签名', '去签章']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_200,
      });
      if (!res.result) {
        if (retries < 2) {
          onLog('info', '[待签章办件列表] 暂未渲染「去签名」按钮，等待接口与页面加载后重试');
          await sleepWithAbort(1000, signal);
          continue;
        }
        const msg = '[待签章办件列表] 未发现待签办件「去签名」按钮，已熔断';
        onLog('warn', msg);
        await emitProgress(session, 'book-list', '待签章办件列表', msg, onProgress);
        throw new Error(msg);
      }
      onLog('info', `[待签章办件列表] 点击「${res.result}」`);
      await emitProgress(session, 'book-list', '待签章办件列表', `点击「${res.result}」进入签章`, onProgress);
      continue;
    }

    if (state.pageId === 'pdf-preview') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 12_000 });
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['签章', '确认签章']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      onLog('info', '[签章材料 PDF 预览] 点击「签章」');
      await emitProgress(session, 'pdf-preview', '签章材料 PDF 预览', '预览确认后点击「签章」', onProgress);
      continue;
    }

    if (state.pageId === 'sign-pad') {
      const signRes = await drawSignatureOnCanvas(session, signal, signerName);
      await sleepWithAbort(300, signal);
      const signRun = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickSignPadSubmit(session),
        maxWaitMs: 45_000,
        settleMs: 900,
        noApiGraceMs: 2_000,
      });
      const clicked = signRun.result || (await clickButtonByText(page, ['提 交', '提交', '确认签章']));
      const sigDesc = signRes.usedHanzi && signerName ? `仿手写临摹「${signerName}」(${signRes.strokeCount}笔)` : '手写签名';
      onLog('info', `[手写签名板] ${sigDesc} 绘制=${signRes.drawn}，点击「${clicked || '未解锁'}」，接口 ${signRun.seenCount} 个(${signRun.elapsedMs}ms)`);
      await emitProgress(
        session,
        'sign-pad',
        '手写签名板',
        clicked ? `已完成${sigDesc}并点击「${clicked}」` : `已完成${sigDesc}`,
        onProgress,
      );
      continue;
    }

    await sleepWithAbort(600, signal);
  }

  const last = await detectPageState(page);
  const msg = `[父亲签章] 未到达「签章成功」页面（当前停留：${last.pageTitle} / ${last.pageId}），已熔断`;
  await emitProgress(session, last.pageId, last.pageTitle, msg, onProgress);
  throw new Error(msg);
}

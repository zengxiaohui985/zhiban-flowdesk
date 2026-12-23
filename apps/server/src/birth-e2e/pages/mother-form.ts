import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Request, Response } from 'playwright-core';
import { DEFAULT_BIRTH_E2E_SELECTED_MATTERS, type BirthE2eMatterKey, type BirthE2ePair, type LoginEnv } from '@zhiban/contracts';
import { sleepWithAbort, type BrowserRunSession } from '../browser-pool.ts';
import { detectPageState, emitProgress, type ProgressCb } from '../dom-helper.ts';
import {
  BIRTH_GUIDE_RULES,
  IGNORED_AUX_API_RE,
  PRINT_API_PATH,
  STATIC_ASSET_RE,
  buildFillPlan,
  cleanPersonName,
  formatDialogText,
  isErrorDialogText,
  pickRandomBabyGivenName,
} from '../rules.ts';
import {
  checkVisibleAgreements,
  clickButtonByText,
  dismissInfoDialogs,
  fillInputByLabel,
  uploadMaterialFile,
} from '../widgets/form-common.ts';
import { clickSignPadSubmit, drawSignatureOnCanvas } from '../widgets/sign-pad.ts';
import { fillEmptyPickersAndInputs } from '../widgets/vant-picker.ts';

// 页面切换前的默认温和停顿，方便右侧手机预览屏看清已填/已勾选结果
const PAGE_STEP_PAUSE_MS = 900;

function toShortPathTail(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    return '/' + parts.slice(-2).join('/');
  } catch {
    return rawUrl.slice(-40);
  }
}

function isTrackedPrintLoopApi(url: string, resourceType: string): boolean {
  if (!url || STATIC_ASSET_RE.test(url) || IGNORED_AUX_API_RE.test(url)) return false;
  const rt = resourceType.toLowerCase();
  return rt === 'xhr' || rt === 'fetch' || url.includes('/api/') || url.includes('onething') || url.includes('born');
}

async function clickPlusAndWaitPrintApi(options: {
  session: BrowserRunSession;
  plusPos: { x: number; y: number };
  signal: AbortSignal;
  onProgress: ProgressCb;
  onLog: (level: 'info' | 'warn', msg: string) => void;
}): Promise<void> {
  const { session, plusPos, signal, onProgress, onLog } = options;
  const { page } = session;

  let printReq: Request | null = null;
  let printFinishedAt = 0;
  let printFailedMsg = '';
  let printSuccessSummary = '';

  const inFlight = new Map<Request, string>();
  let seenApiCount = 0;
  let lastApiFinishedAt = 0;
  let failedApiMsg = '';

  const onRequest = (req: Request) => {
    const url = req.url();
    if (!isTrackedPrintLoopApi(url, req.resourceType())) return;
    seenApiCount += 1;
    inFlight.set(req, toShortPathTail(url));
    if (url.includes(PRINT_API_PATH)) {
      printReq = req;
      printFinishedAt = 0;
      printFailedMsg = '';
      printSuccessSummary = '';
    }
  };

  const onResponse = (resp: Response) => {
    const req = resp.request();
    const url = resp.url();
    if (!inFlight.has(req)) return;
    const status = resp.status();
    if (status >= 400) {
      const err = `${inFlight.get(req)} 返回 HTTP ${status}`;
      if (req === printReq) printFailedMsg = err;
      else if (/\/born\/|\/onething-born/.test(url)) failedApiMsg = err;
      else onLog('warn', `[附件与签章提交] 忽略非业务辅助接口异常：${err}`);
      return;
    }
    if (req === printReq) {
      void resp
        .text()
        .then(rawText => {
          if (!rawText) return;
          const json = JSON.parse(rawText) as {
            errorCode?: number | string;
            result?: number | string;
            message?: string;
            errMsg?: string | null;
            data?: {
              files?: Array<{ templateId?: string; fileId?: string; fileName?: string; success?: boolean; message?: string }>;
            };
          };
          const codeBad =
            json.errorCode !== undefined &&
            json.errorCode !== 0 &&
            json.errorCode !== '0' &&
            json.errorCode !== 200;
          const resultBad = json.result !== undefined && json.result !== 0 && json.result !== '0';
          if (codeBad || resultBad) {
            const reason = json.errMsg || json.message || `errorCode=${json.errorCode}, result=${json.result}`;
            printFailedMsg = `/born/mother/print 返回业务错误：${reason}`;
            return;
          }
          const files = Array.isArray(json.data?.files) ? json.data.files : [];
          const failedFile = files.find(f => f && f.success === false);
          if (failedFile) {
            const name = failedFile.fileName || failedFile.templateId || '套打文件';
            printFailedMsg = `套打文件「${name}」生成失败：${failedFile.message || 'success=false'}`;
            return;
          }
          const names = files.map(f => f.fileName || f.templateId).filter(Boolean).slice(0, 2).join('、');
          printSuccessSummary = names || `共 ${files.length} 份文件`;
        })
        .catch(() => {
          // 非 JSON 响应按 HTTP 200 放行
        });
    }
  };

  const onFinished = (req: Request) => {
    if (!inFlight.delete(req)) return;
    const now = Date.now();
    lastApiFinishedAt = now;
    if (req === printReq) printFinishedAt = now;
  };

  const onFailed = (req: Request) => {
    if (!inFlight.has(req)) return;
    const err = `${inFlight.get(req)} 请求失败（${req.failure()?.errorText || 'network error'}）`;
    if (req === printReq) printFailedMsg = err;
    else failedApiMsg = err;
    inFlight.delete(req);
    const now = Date.now();
    lastApiFinishedAt = now;
    if (req === printReq) printFinishedAt = now;
  };

  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);

  try {
    await session.interact({ type: 'click', x: plusPos.x, y: plusPos.y });
    onLog('info', `[附件与签章提交] 已点击「+」，正在监听套打接口 ${PRINT_API_PATH}`);
    await emitProgress(session, 'form-tab8', '附件与签章提交', '已点击「+」，监听 /born/mother/print 套打接口…', onProgress);

    const waitStart = Date.now();
    let lastReportedSec = -1;
    while (Date.now() - waitStart < (printReq ? 60_000 : 35_000)) {
      await sleepWithAbort(450, signal);
      const elapsedMs = Date.now() - waitStart;
      const elapsedSec = Math.round(elapsedMs / 1000);

      if (printFailedMsg || failedApiMsg) {
        const errText = printFailedMsg || failedApiMsg;
        const msg = `[附件与签章提交] 套打生成接口异常：${errText}`;
        onLog('warn', msg);
        await emitProgress(session, 'form-tab8', '附件与签章提交', `接口异常熔断：${errText}`, onProgress);
        throw new Error(msg);
      }

      if (printReq && printFinishedAt > 0 && Date.now() - printFinishedAt >= 600) {
        const detail = printSuccessSummary
          ? `套打生成成功（${printSuccessSummary}，耗时 ${elapsedSec}s）`
          : `套打接口已返回（耗时 ${elapsedSec}s）`;
        onLog('info', `[附件与签章提交] ${detail}`);
        await emitProgress(session, 'form-tab8', '附件与签章提交', detail, onProgress);
        break;
      }

      if (!printReq && seenApiCount > 0 && inFlight.size === 0 && lastApiFinishedAt > 0 && Date.now() - lastApiFinishedAt >= 600) {
        onLog('info', `[附件与签章提交] 登记表相关接口已全部返回（共 ${seenApiCount} 个，耗时 ${elapsedSec}s）`);
        await emitProgress(session, 'form-tab8', '附件与签章提交', `登记表接口已返回（耗时 ${elapsedSec}s）`, onProgress);
        break;
      }

      if (seenApiCount === 0 && elapsedMs >= 4_500) {
        onLog('info', '[附件与签章提交] 未检测到挂起接口，结束等待继续推进');
        break;
      }

      const genState = await page.evaluate(() => {
        const isVis = (el: Element | null): el is HTMLElement => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
        };
        const dialogEl = Array.from(document.querySelectorAll('.van-dialog, .van-popup--center, [role="dialog"]')).find(isVis);
        const dialogText = dialogEl ? (dialogEl.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        const hasCanvas = Array.from(document.querySelectorAll('canvas')).some(el => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 150 && r.height >= 80;
        });
        const hasPreviewOrModal = Array.from(document.querySelectorAll<HTMLElement>('button, .van-button, div, span')).some(el => {
          if (!isVis(el) || el.children.length > 0) return false;
          return /^(关闭样证|我已核对|确认无误|去签章|去签名|确认签署|关闭)$/.test((el.innerText || '').replace(/\s+/g, '').trim());
        });
        const submitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button, .van-button')).find(el =>
          /^(提交|确认提交)$/.test((el.innerText || '').replace(/\s+/g, '').trim()),
        );
        const submitUnlocked = Boolean(
          submitBtn && !submitBtn.disabled && !submitBtn.classList.contains('birth-submit--disabled') && !submitBtn.classList.contains('van-button--disabled'),
        );
        return { hasErrorDialog: Boolean(dialogEl), dialogText, hasPreviewOrModal, hasCanvas, submitUnlocked };
      });

      if (genState.hasErrorDialog && isErrorDialogText(genState.dialogText)) {
        const msg = `[附件与签章提交] 生成登记表弹出异常提示：「${genState.dialogText}」`;
        onLog('warn', msg);
        await emitProgress(session, 'form-tab8', '附件与签章提交', `生成异常熔断：${genState.dialogText}`, onProgress);
        throw new Error(msg);
      }
      if (!printReq && (genState.hasCanvas || genState.hasPreviewOrModal || genState.submitUnlocked)) {
        onLog('info', `[附件与签章提交] 页面已就绪（耗时 ${elapsedSec}s）`);
        await emitProgress(session, 'form-tab8', '附件与签章提交', `登记表已就绪（耗时 ${elapsedSec}s）`, onProgress);
        break;
      }

      if (elapsedSec >= 2 && elapsedSec !== lastReportedSec && elapsedSec % 2 === 0) {
        lastReportedSec = elapsedSec;
        const label = printReq
          ? `等待套打接口 /mother/print 返回（已耗时 ${elapsedSec}s）`
          : (() => {
              const activeApi = Array.from(inFlight.values())[0];
              return activeApi ? `等待接口 ${activeApi} 返回（已耗时 ${elapsedSec}s）` : `等待登记表生成（已耗时 ${elapsedSec}s）`;
            })();
        await emitProgress(session, 'form-tab8', '附件与签章提交', label, onProgress);
      }
    }
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfinished', onFinished);
    page.off('requestfailed', onFailed);
  }
}

export async function runMotherFormStateMachine(options: {
  session: BrowserRunSession;
  env: LoginEnv;
  explainUrl: string;
  pair: BirthE2ePair;
  selectedMatters?: readonly BirthE2eMatterKey[];
  materialImagePath?: string;
  signal: AbortSignal;
  isSaveHit: () => boolean;
  onProgress: ProgressCb;
  onLog: (level: 'info' | 'warn', msg: string) => void;
}): Promise<void> {
  const { session, env, explainUrl, pair, signal, isSaveHit, onProgress, onLog } = options;
  const selectedMatterSet = new Set<BirthE2eMatterKey>(options.selectedMatters ?? DEFAULT_BIRTH_E2E_SELECTED_MATTERS);
  const { page } = session;
  const motherClean = cleanPersonName(pair.motherName);
  const fatherClean = cleanPersonName(pair.fatherName);
  const configuredMaterialPath = options.materialImagePath?.trim() ? resolve(options.materialImagePath.trim()) : '';
  const runBabyGivenName = pickRandomBabyGivenName();

  await session.navigateAndWait(explainUrl, signal, 1400);
  await emitProgress(session, 'explain', '事项说明', '已进入出生一件事解读页', onProgress);

  const pageRetries = new Map<string, number>();
  let lastReportedPageId = '';
  let tab8ClickedPlus = false;
  let tab8ViewedDetail = false;
  let tab8AgreedCustom = false;
  let motherSignDone = false;

  for (let tick = 0; tick < 65; tick++) {
    if (env === 'production' && isSaveHit()) {
      onLog('info', '生产环境 --trim 安全护栏生效：已命中首个 saveBornData 200，立即止步');
      await emitProgress(session, 'form-tab8', '附件与签章提交', '命中生产安全护栏自动止步', onProgress);
      return;
    }

    const state = await detectPageState(page);
    const retries = (pageRetries.get(state.pageId) || 0) + 1;
    pageRetries.set(state.pageId, retries);

    if (state.pageId !== 'unknown' && state.pageId !== lastReportedPageId) {
      lastReportedPageId = state.pageId;
      await emitProgress(session, state.pageId, state.pageTitle, `已进入「${state.pageTitle}」`, onProgress);
    }

    if (state.pageId === 'success') {
      await emitProgress(session, 'success', '提交成功', '母亲填报已提交成功', onProgress);
      return;
    }

    if (state.hasDialog) {
      const dlg = formatDialogText(state.dialogText);
      const isValidationDialog = /请将|填写完整|必填|不能为空|请选择/.test(dlg);
      if (isErrorDialogText(state.dialogText)) {
        const msg = `[${state.pageTitle}] 页面弹出异常提示：「${dlg}」`;
        onLog('warn', msg);
        await emitProgress(session, state.pageId, state.pageTitle, `错误弹窗熔断：${dlg}`, onProgress);
        throw new Error(msg);
      }
      if (isValidationDialog && retries >= 2) {
        const failedApis = session.getRecentFailedApis(120_000);
        const apiHint =
          failedApis.length > 0
            ? `（关联上游接口异常：${failedApis
                .slice(-2)
                .map(a => `${a.method} ${a.path} -> HTTP ${a.status || 'ERR'}`)
                .join('，')}）`
            : '';
        const msg = `[${state.pageTitle}] 表单校验拦截：「${dlg}」${apiHint}`;
        onLog('warn', msg);
        await emitProgress(session, state.pageId, state.pageTitle, `校验拦截熔断：${dlg}${apiHint}`, onProgress);
        throw new Error(msg);
      }
      const dismissed = await dismissInfoDialogs(page);
      if (dismissed) {
        onLog('info', `[${state.pageTitle}] 关闭提示弹窗（${dismissed}）：${dlg}`);
        await emitProgress(session, state.pageId, state.pageTitle, `关闭弹窗（${dismissed}）`, onProgress);
        await sleepWithAbort(450, signal);
        continue;
      }
    }

    if (retries > 4 && state.pageId !== 'unknown') {
      const msg = `在「${state.pageTitle}」(${state.pageId}) 连续 4 轮未推进，可能存在必填项未通过或页面卡住，已熔断`;
      onLog('warn', msg);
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
      onLog('info', '[事项说明] 点击「立即办理」');
      await emitProgress(session, 'explain', '事项说明', '点击「立即办理」', onProgress);
      continue;
    }

    if (state.pageId === 'accredit') {
      await checkVisibleAgreements(page);
      await fillInputByLabel(page, ['父亲姓名', '配偶姓名'], fatherClean);
      await fillInputByLabel(page, ['身份证', '证件号码'], pair.fatherIdCard);
      await fillInputByLabel(page, ['联系电话', '手机号'], pair.fatherPhone);
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 8_000,
        settleMs: 400,
        noApiGraceMs: 1_200,
      });
      onLog('info', `[母亲授权确认] 已填入父亲信息（${fatherClean}）并点击下一步`);
      await emitProgress(session, 'accredit', '母亲授权确认', `填入父亲三要素（${fatherClean}）并推进`, onProgress);
      continue;
    }

    if (state.pageId === 'precheck') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 12_000 });
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      onLog('info', '[条件预检] 点击下一步');
      await emitProgress(session, 'precheck', '条件预检', '预检通过，点击下一步', onProgress);
      continue;
    }

    if (state.pageId === 'material') {
      // 材料复用接口（certificate-reuse）常耗时 3~5 秒，先等业务接口静默再检查是否已有复用预览图
      await session.waitForBusinessApisIdle({ signal, settleMs: 500, maxWaitMs: 15_000 });
      const hasFileInput = (await page.locator('input[type="file"]').count()) > 0;
      const hasExistingPreview = hasFileInput
        ? await page.evaluate(() => Boolean(document.querySelector('.van-uploader__preview, .van-uploader__preview-image')))
        : false;
      let uploaded = false;
      if (hasFileInput) {
        if (configuredMaterialPath && existsSync(configuredMaterialPath)) {
          const uploadRun = await session.runActionAndWaitForApis({
            signal,
            trigger: () => uploadMaterialFile(page, configuredMaterialPath),
            maxWaitMs: 15_000,
            settleMs: 500,
            noApiGraceMs: 900,
          });
          uploaded = uploadRun.result;
        } else if (!hasExistingPreview) {
          const reason = configuredMaterialPath
            ? `配置的材料上传图片不存在：${configuredMaterialPath}，请在「系统配置」中重新上传或修改路径`
            : '当前页面需要上传材料图片，请先在「系统配置」中上传材料图片或填写本地图片路径';
          onLog('warn', `[母亲上传材料] ${reason}`);
          await emitProgress(session, 'material', '母亲上传材料', reason, onProgress);
          throw new Error(reason);
        }
      }
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      onLog('info', `[母亲上传材料] ${uploaded ? '已上传配置的材料图片' : '沿用已有材料'}并点击下一步`);
      await emitProgress(session, 'material', '母亲上传材料', uploaded ? '上传材料图片并点击下一步' : '点击下一步', onProgress);
      continue;
    }

    if (state.pageId === 'guide') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 12_000 });
      const serializedRules = BIRTH_GUIDE_RULES.map(rule => ({
        id: rule.id,
        pattern: rule.questionPattern.source,
        answer: selectedMatterSet.has(rule.matterKey) ? rule.whenSelected : rule.whenUnselected,
      }));
      const appliedSummary: string[] = [];
      for (let round = 0; round < 3; round++) {
        const roundRun = await session.runActionAndWaitForApis({
          signal,
          trigger: () =>
            page.evaluate(rules => {
              const isVis = (el: Element | null): el is HTMLElement => {
                if (!el) return false;
                const r = el.getBoundingClientRect();
                const s = getComputedStyle(el);
                return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
              };
              const isRadioDisabled = (el: HTMLElement): boolean => {
                if (el.classList.contains('van-radio--disabled') || el.getAttribute('aria-disabled') === 'true') return true;
                const inp = el.querySelector<HTMLInputElement>('input[type="radio"]');
                return Boolean(inp?.disabled);
              };
              const isRadioChecked = (el: HTMLElement): boolean => {
                if (el.getAttribute('aria-checked') === 'true') return true;
                if (el.querySelector('.van-radio__icon--checked')) return true;
                const inp = el.querySelector<HTMLInputElement>('input[type="radio"]');
                return Boolean(inp?.checked);
              };
              const groups = Array.from(document.querySelectorAll<HTMLElement>('.van-radio-group, [role="radiogroup"]')).filter(isVis);
              const clicked: string[] = [];
              const skippedLocked: string[] = [];
              for (const group of groups) {
                const radios = Array.from(group.querySelectorAll<HTMLElement>('.van-radio, [role="radio"]')).filter(isVis);
                if (radios.length === 0) continue;
                let card: HTMLElement | null = group.parentElement;
                let stem = '';
                for (let depth = 0; depth < 4 && card; depth++) {
                  const subGroups = card.querySelectorAll('.van-radio-group, [role="radiogroup"]');
                  if (subGroups.length > 1) break;
                  const txt = (card.innerText || '').replace(/\s+/g, ' ').trim();
                  if (/[？?]|（单选）|\(单选\)/.test(txt)) {
                    stem = txt;
                    break;
                  }
                  card = card.parentElement;
                }
                if (!stem) continue;
                const matched = rules.find(r => new RegExp(r.pattern).test(stem));
                if (!matched) continue;
                if (radios.every(isRadioDisabled)) {
                  skippedLocked.push(matched.id);
                  continue;
                }
                const target = radios.find(r => (r.innerText || '').replace(/\s+/g, '').trim() === matched.answer);
                if (!target || isRadioDisabled(target)) continue;
                if (!isRadioChecked(target)) {
                  target.scrollIntoView({ block: 'center', behavior: 'instant' });
                  target.click();
                  clicked.push(`${matched.id}=${matched.answer}`);
                }
              }
              return { clicked, skippedLocked };
            }, serializedRules),
          maxWaitMs: 8_000,
          settleMs: 400,
          noApiGraceMs: 450,
        });
        if (roundRun.result.clicked.length > 0) {
          appliedSummary.push(...roundRun.result.clicked);
        } else {
          break;
        }
      }
      await checkVisibleAgreements(page);
      await sleepWithAbort(350, signal);
      await clickButtonByText(page, ['同意']);
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      const summaryText = appliedSummary.length > 0 ? `已按配置作答（${appliedSummary.join('，')}）并推进` : '已确认引导选项与须知并推进';
      onLog('info', `[智能引导与填报须知] ${summaryText}`);
      await emitProgress(session, 'guide', '智能引导与填报须知', summaryText, onProgress);
      continue;
    }

    if (state.pageId === 'continue-overlay') {
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 12_000 });
      await checkVisibleAgreements(page);
      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['继续办理', '下一步']),
        maxWaitMs: 6_000,
        settleMs: 350,
        noApiGraceMs: 1_000,
      });
      onLog('info', '[选择婴儿 / 继续办理] 已确认并点击继续办理');
      await emitProgress(session, 'continue-overlay', '选择婴儿 / 继续办理', '点击「继续办理」', onProgress);
      continue;
    }

    if (state.pageId.startsWith('form-tab')) {
      const fatherSurname = fatherClean ? fatherClean.slice(0, 1) : '';
      const motherSurname = motherClean ? motherClean.slice(0, 1) : '';
      const pageSettleType = await page.evaluate(() => {
        const cells = Array.from(document.querySelectorAll<HTMLElement>('.van-cell, .van-field'));
        const target = cells.find(c => (c.innerText || '').includes('婴儿落户类型'));
        if (!target) return '';
        const inp = target.querySelector<HTMLInputElement>('input');
        return String(inp?.value || target.innerText || '').trim();
      });
      const effectiveSettle = pair.fillData?.settleType || pageSettleType;
      const surname = /随母/.test(effectiveSettle) ? motherSurname || fatherSurname : fatherSurname || motherSurname;
      const babyNameValue = `${surname || '张'}${runBabyGivenName}`;

      if (state.pageId === 'form-tab2') {
        const expectedSurname = babyNameValue.slice(0, 1);
        const currentBabyName = await page.evaluate(() => {
          const cells = Array.from(document.querySelectorAll<HTMLElement>('.van-cell, .van-field'));
          const target = cells.find(c => (c.innerText || '').includes('婴儿姓名'));
          const inp = target?.querySelector<HTMLInputElement>('input');
          return String(inp?.value || '').trim();
        });
        if (
          !currentBabyName ||
          currentBabyName === '测试宝宝' ||
          currentBabyName.endsWith('宝宝') ||
          (expectedSurname && !currentBabyName.startsWith(expectedSurname))
        ) {
          await fillInputByLabel(page, ['婴儿姓名', '新生儿姓名'], babyNameValue, false);
          await emitProgress(session, state.pageId, state.pageTitle, `已按随父/随母姓随机生成「婴儿姓名」= ${babyNameValue}`, onProgress);
        }
      }

      const fillPlan = buildFillPlan(pair, babyNameValue);

      if (state.pageId === 'form-tab8') {
        // 0) Loading Toast 展示期间先等待（除非 PDF 预览弹窗已出现）
        const loadingText = await page.evaluate(() => {
          const isVis = (el: Element | null): el is HTMLElement => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) > 0.05;
          };
          const hasPreview = Array.from(document.querySelectorAll('.tb-preview-mobile, #pdf-container')).some(isVis);
          if (hasPreview) return '';
          const toast = Array.from(document.querySelectorAll<HTMLElement>('.van-toast--loading')).find(isVis);
          if (!toast) return '';
          return (toast.innerText || '正在加载中').replace(/\s+/g, ' ').trim() || '正在加载中';
        });
        if (loadingText) {
          pageRetries.set('form-tab8', Math.max(1, retries - 1));
          await emitProgress(session, 'form-tab8', '附件与签章提交', `${loadingText}，耐心等待中…`, onProgress);
          await sleepWithAbort(1000, signal);
          continue;
        }

        // 0.5) 签章完成后的已签 PDF 预览弹窗或样证详情弹窗直接点「返回/关闭」回到 Tab 8 提交页
        if (motherSignDone) {
          const closedSignedPreview = await page.evaluate(() => {
            const isVis = (el: Element | null): el is HTMLElement => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const popup = Array.from(document.querySelectorAll('.tb-upload-mobile__preview-pdf, .van-popup--center, .van-popup')).find(
              el => isVis(el) && !el.classList.contains('van-dialog') && !el.classList.contains('van-toast'),
            );
            if (!popup) return null;
            const retBtn = Array.from(popup.querySelectorAll<HTMLButtonElement>('button, .van-button')).find(
              b =>
                isVis(b) &&
                !b.disabled &&
                /^(返回|关闭|关闭样证|我已核对|确认无误|确定|完成)$/.test((b.innerText || '').replace(/\s+/g, '').trim()),
            );
            if (retBtn) {
              const label = (retBtn.innerText || '').replace(/\s+/g, '').trim();
              retBtn.click();
              return label;
            }
            const closeIcon = Array.from(document.querySelectorAll<HTMLElement>('.van-popup__close-icon')).find(isVis);
            if (closeIcon) {
              closeIcon.click();
              return '关闭图标';
            }
            return null;
          });
          if (closedSignedPreview) {
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 关闭预览/样证弹窗（${closedSignedPreview}）`);
            await emitProgress(session, 'form-tab8', '附件与签章提交', `已关闭预览/样证弹窗（${closedSignedPreview}）`, onProgress);
            await sleepWithAbort(650, signal);
            continue;
          }
        }

        // 0.6) 尚未签章且登记表 PDF 预览弹窗已打开，优先点击「去签章 / 去签名 / 确认签署」
        if (!motherSignDone) {
          const previewSignBtn = await page.evaluate(() => {
            const isVis = (el: Element | null): el is HTMLElement => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const popup = Array.from(document.querySelectorAll('.van-popup--center, .tb-preview-mobile, .van-popup')).find(
              el => isVis(el) && (el.classList.contains('tb-preview-mobile') || Boolean(el.querySelector('.tb-preview-mobile, #pdf-container'))),
            );
            if (!popup) return null;
            const btns = Array.from(popup.querySelectorAll<HTMLButtonElement>('button, .van-button, [role="button"]')).filter(isVis);
            const target = btns.find(
              b =>
                !b.disabled &&
                /^(去签章|去签名|电子签章|手写签名|确认签署|关闭样证|我已核对|确认无误)$/.test((b.innerText || '').replace(/\s+/g, '').trim()),
            );
            if (!target) return null;
            const label = (target.innerText || '').replace(/\s+/g, '').trim();
            target.click();
            return label;
          });
          if (previewSignBtn) {
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 登记表预览弹窗已就绪，点击「${previewSignBtn}」`);
            await emitProgress(session, 'form-tab8', '附件与签章提交', `登记表预览已生成，点击「${previewSignBtn}」`, onProgress);
            await sleepWithAbort(1200, signal);
            continue;
          }
        }

        const closedModal = await clickButtonByText(page, ['关闭样证', '我已核对', '确认无误', '关闭']);
        if (closedModal) {
          pageRetries.set('form-tab8', 1);
          await emitProgress(session, 'form-tab8', '附件与签章提交', `已确认「${closedModal}」`, onProgress);
          await sleepWithAbort(500, signal);
        }

        // 1) 点击「+」号生成《出生一件事办理登记表》并监听 POST /api/v1/born/mother/print
        if (!tab8ClickedPlus) {
          const plusPos = await page.evaluate(() => {
            const bodyText = document.body?.innerText || '';
            if (!/生成表单|办理登记表/.test(bodyText)) return { found: false, x: 0, y: 0 };
            const isVis = (el: Element | null): el is HTMLElement => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const candidates = Array.from(
              document.querySelectorAll<HTMLElement>('.van-icon-plus, .van-uploader__upload, [class*="plus"], [class*="add"], [class*="upload"]'),
            ).filter(el => {
              if (!isVis(el)) return false;
              const r = el.getBoundingClientRect();
              return r.width >= 16 && r.width <= 160 && r.height >= 16 && r.height <= 160;
            });
            const hintEl = Array.from(document.querySelectorAll<HTMLElement>('div, p, span')).find(
              el => isVis(el) && el.children.length <= 2 && /请点击.*生成表单|出生一件事办理登记表/.test(el.innerText || ''),
            );
            let target: HTMLElement | null = candidates[0] || null;
            if (hintEl && candidates.length > 1) {
              const hr = hintEl.getBoundingClientRect();
              target = candidates.sort((a, b) => Math.abs(a.getBoundingClientRect().top - hr.top) - Math.abs(b.getBoundingClientRect().top - hr.top))[0];
            }
            if (!target && hintEl) {
              const card = hintEl.closest('div')?.parentElement || hintEl.parentElement;
              const icon = card
                ? Array.from(card.querySelectorAll<HTMLElement>('i, svg, img, span, div')).find(el => {
                    if (!isVis(el)) return false;
                    const r = el.getBoundingClientRect();
                    const t = (el.innerText || '').trim();
                    return (
                      (t === '+' || t === '＋' || el.tagName === 'I' || el.tagName === 'SVG' || el.tagName === 'IMG') &&
                      r.width >= 16 &&
                      r.width <= 140 &&
                      r.height >= 16 &&
                      r.height <= 140
                    );
                  })
                : null;
              target = icon || null;
            }
            if (!target) return { found: false, x: 0, y: 0 };
            target.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = target.getBoundingClientRect();
            return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          });
          if (plusPos.found) {
            tab8ClickedPlus = true;
            pageRetries.set('form-tab8', 1);
            await sleepWithAbort(160, signal);
            await clickPlusAndWaitPrintApi({ session, plusPos, signal, onProgress, onLog });
            continue;
          }
        }

        // 2) 勾选「我已知悉，同意授权后台自动完成材料签署」等确认框
        const checkedCount = await checkVisibleAgreements(page);
        if (checkedCount > 0) {
          pageRetries.set('form-tab8', 1);
          onLog('info', `[附件与签章提交] checkVisibleAgreements 已勾选 ${checkedCount} 项`);
          await emitProgress(session, 'form-tab8', '附件与签章提交', `已勾选 ${checkedCount} 项承诺/确认框`, onProgress);
          await sleepWithAbort(450, signal);
        } else if (!tab8AgreedCustom) {
          const agreeInfo = await page.evaluate(() => {
            const isVis = (el: Element | null): el is HTMLElement => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 4 && r.height > 4 && s.display !== 'none' && s.visibility !== 'hidden';
            };
            const matches = Array.from(document.querySelectorAll<HTMLElement>('div, span, p, label')).filter(
              item => isVis(item) && /我已知悉.*同意授权/.test((item.innerText || '').trim()),
            );
            const textEl = matches.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
            if (!textEl) return { found: false, x: 0, y: 0, targetDesc: 'none' };
            const row = textEl.parentElement || textEl;
            const icon = Array.from(
              row.querySelectorAll<HTMLElement>(
                'input[type="checkbox"], .van-checkbox, .van-checkbox__icon, .van-icon, i, img, svg, [class*="check"], [class*="agree"], [class*="icon"]',
              ),
            ).find(el => isVis(el) && el.getBoundingClientRect().width <= 48 && el.getBoundingClientRect().height <= 48);
            const clickTarget = icon || textEl;
            clickTarget.scrollIntoView({ block: 'center', behavior: 'instant' });
            const r = clickTarget.getBoundingClientRect();
            return {
              found: true,
              x: icon ? Math.round(r.left + r.width / 2) : Math.round(r.left + 12),
              y: Math.round(r.top + r.height / 2),
              targetDesc: `${clickTarget.tagName}.${String(clickTarget.className || '').trim().replace(/\s+/g, '.')}`,
            };
          });
          if (agreeInfo.found) {
            tab8AgreedCustom = true;
            pageRetries.set('form-tab8', 1);
            await sleepWithAbort(140, signal);
            await session.interact({ type: 'click', x: agreeInfo.x, y: agreeInfo.y });
            await sleepWithAbort(400, signal);
            const checkSubmitDisabled = () =>
              page.evaluate(() => {
                const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button, .van-button')).find(el =>
                  /^(提交|确认提交)$/.test((el.innerText || '').replace(/\s+/g, '').trim()),
                );
                return Boolean(btn && (btn.disabled || btn.classList.contains('birth-submit--disabled') || btn.classList.contains('van-button--disabled')));
              });
            let stillDisabled = await checkSubmitDisabled();
            if (stillDisabled) {
              await session.touchTap(agreeInfo.x, agreeInfo.y, signal);
              await sleepWithAbort(400, signal);
              stillDisabled = await checkSubmitDisabled();
            }
            onLog('info', `[附件与签章提交] 点击同意授权(${agreeInfo.x},${agreeInfo.y}) target=${agreeInfo.targetDesc} submitDisabled=${stillDisabled}`);
            await emitProgress(session, 'form-tab8', '附件与签章提交', '已勾选「我已知悉，同意授权后台自动完成材料签署」', onProgress);
          }
        }

        // 2.5) 提交前必须先点击一次「出生医学证明样证 · 查看详情」完成样证核对
        if (motherSignDone && !tab8ViewedDetail) {
          const detailClicked = await clickButtonByText(page, ['查看详情', '查看样证', '核对样证']);
          if (detailClicked) {
            tab8ViewedDetail = true;
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 提交前先点击「${detailClicked}」核对出生医学证明样证`);
            await emitProgress(session, 'form-tab8', '附件与签章提交', `先点击「${detailClicked}」核对样证`, onProgress);
            await sleepWithAbort(1000, signal);
            continue;
          }
        }

        // 3) 若提交按钮仍置灰，依次尝试前置动作，绝不盲点置灰按钮
        const submitDisabled = await page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button, .van-button')).find(el =>
            /^(提交|确认提交)$/.test((el.innerText || '').replace(/\s+/g, '').trim()),
          );
          if (!btn) return false;
          return Boolean(btn.disabled) || btn.classList.contains('birth-submit--disabled') || btn.classList.contains('van-button--disabled');
        });
        if (submitDisabled) {
          const preTargets = ['去签章', '去签名', '电子签章', '手写签名', '查看样证', '核对样证'];
          if (!tab8ViewedDetail) preTargets.push('查看详情');
          const preAction = await clickButtonByText(page, preTargets);
          if (preAction) {
            if (preAction === '查看详情') tab8ViewedDetail = true;
            pageRetries.set('form-tab8', 1);
            onLog('info', `[附件与签章提交] 提交按钮置灰，先点击「${preAction}」`);
            await emitProgress(session, 'form-tab8', '附件与签章提交', `点击前置操作「${preAction}」`, onProgress);
            await sleepWithAbort(1200, signal);
            continue;
          }
          await emitProgress(session, 'form-tab8', '附件与签章提交', '等待提交按钮解锁…', onProgress);
          await sleepWithAbort(1600, signal);
          continue;
        }

        const submitRun = await session.runActionAndWaitForApis({
          signal,
          trigger: () => clickButtonByText(page, ['提交', '提 交', '确认提交']),
          maxWaitMs: 30_000,
          settleMs: 900,
          noApiGraceMs: 2_000,
        });
        const submitted = submitRun.result;
        onLog('info', `[附件与签章提交] ${submitted ? `点击「${submitted}」，接口 ${submitRun.seenCount} 个(${submitRun.elapsedMs}ms)` : '等待提交按钮解锁'}`);
        await emitProgress(session, 'form-tab8', '附件与签章提交', submitted ? `点击「${submitted}」` : '提交按钮尚未解锁', onProgress);
        continue;
      }

      // 进入新 Tab 后先等待页面挂载触发的级联/字典接口全部返回再开始填报
      await session.waitForBusinessApisIdle({ signal, settleMs: 450, maxWaitMs: 10_000 });
      const filledCount = await fillEmptyPickersAndInputs(
        session,
        signal,
        fillPlan,
        async actionText => {
          await emitProgress(session, state.pageId, state.pageTitle, actionText, onProgress);
        },
        onLog,
      );
      if (filledCount > 0 && retries < 3) {
        pageRetries.set(state.pageId, 1);
      }

      if (state.pageId === 'form-tab4' || state.pageId === 'form-tab5') {
        const verifyRun = await session.runActionAndWaitForApis({
          signal,
          trigger: () => clickButtonByText(page, ['核对银行账号', '银行卡核验']),
          urlPatterns: ['bank-card/verify', '/born/mother/bank', '/api/'],
          maxWaitMs: 12_000,
          settleMs: 450,
          noApiGraceMs: 1_100,
        });
        if (verifyRun.result) {
          const sec = (verifyRun.elapsedMs / 1000).toFixed(1);
          onLog('info', `[${state.pageTitle}] 已点击「${verifyRun.result}」并等待核验接口返回（${sec}s）`);
          await emitProgress(session, state.pageId, state.pageTitle, `「${verifyRun.result}」核验完成（${sec}s）`, onProgress);
          const postVerifyState = await detectPageState(page);
          if (postVerifyState.hasDialog && !isErrorDialogText(postVerifyState.dialogText)) {
            const dismissed = await dismissInfoDialogs(page);
            if (dismissed) {
              await emitProgress(session, state.pageId, state.pageTitle, `银行卡核验提示已确认（${dismissed}）`, onProgress);
              await sleepWithAbort(350, signal);
            }
          }
        }
      }

      if (state.pageId === 'form-tab6') {
        await checkVisibleAgreements(page);
      }

      await sleepWithAbort(PAGE_STEP_PAUSE_MS, signal);
      const nextRun = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickButtonByText(page, ['下一步']),
        maxWaitMs: 8_000,
        settleMs: 400,
        noApiGraceMs: 900,
      });
      const nextClicked = nextRun.result;
      onLog('info', `[${state.pageTitle}] 已实填 ${filledCount} 项空白字段${nextClicked ? '，点击下一步' : ''}`);
      await emitProgress(
        session,
        state.pageId,
        state.pageTitle,
        nextClicked
          ? filledCount > 0
            ? `已填报 ${filledCount} 项并点击「下一步」`
            : '点击「下一步」校验并推进'
          : `已检查本页（填报 ${filledCount} 项）`,
        onProgress,
      );
      continue;
    }

    if (state.pageId === 'sign-pad') {
      const signRes = await drawSignatureOnCanvas(session, signal, motherClean);
      await sleepWithAbort(300, signal);
      const signRun = await session.runActionAndWaitForApis({
        signal,
        trigger: () => clickSignPadSubmit(session),
        maxWaitMs: 60_000,
        settleMs: 1_000,
        noApiGraceMs: 2_000,
      });
      const clicked = signRun.result || (await clickButtonByText(page, ['提 交', '确定', '确认签章']));
      if (signRun.seenCount > 0) {
        motherSignDone = true;
        pageRetries.set('sign-pad', 1);
      }
      const sigDesc = signRes.usedHanzi && motherClean ? `仿手写临摹「${motherClean}」(${signRes.strokeCount}笔)` : '手写签名';
      onLog('info', `[母亲电子签章] ${sigDesc} 绘制=${signRes.drawn}，点击「${clicked || '未解锁'}」，接口 ${signRun.seenCount} 个(${signRun.elapsedMs}ms)`);
      await emitProgress(
        session,
        'sign-pad',
        '母亲电子签章',
        clicked ? `已完成${sigDesc}并提交（耗时 ${(signRun.elapsedMs / 1000).toFixed(1)}s）` : `已完成${sigDesc}，等待提交按钮解锁`,
        onProgress,
      );
      continue;
    }

    await sleepWithAbort(600, signal);
  }

  const last = await detectPageState(page);
  if (isSaveHit() || last.pageId === 'success') return;
  const msg = `[母亲填报] 超过最大步数仍未到达提交成功页（当前停留：${last.pageTitle} / ${last.pageId}），已熔断`;
  await emitProgress(session, last.pageId, last.pageTitle, msg, onProgress);
  throw new Error(msg);
}

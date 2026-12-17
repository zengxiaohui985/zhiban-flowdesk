import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AimOutlined,
  ApiOutlined,
  ArrowLeftOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  CloseCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  DiffOutlined,
  DownOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FileSearchOutlined,
  FormOutlined,
  HighlightOutlined,
  LoadingOutlined,
  LockOutlined,
  MinusCircleOutlined,
  MobileOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SafetyOutlined,
  SettingOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  App as AntApp,
  Button,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import {
  ALL_BIRTH_E2E_MODULES,
  BIRTH_E2E_ALL_MATTERS,
  BIRTH_E2E_REQUIRED_FILL_FIELDS,
  DEFAULT_BIRTH_E2E_SELECTED_MATTERS,
  getMissingBirthE2eFillFields,
  getMissingBirthE2eRequirements,
  inferMotherHukou,
  isBirthE2eMatterLocked,
  normalizeBirthE2eEnabledStages,
  normalizeBirthE2eSelectedMatters,
  toggleBirthE2eMatter,
  type BirthE2eApiTrace,
  type BirthE2eBootstrap,
  type BirthE2eConfig,
  type BirthE2eMatterKey,
  type BirthE2eMode,
  type BirthE2eModuleKey,
  type BirthE2ePair,
  type BirthE2ePairInput,
  type BirthE2eResetResult,
  type BirthE2eRun,
  type BirthE2eStage,
  type BirthE2eStepStatus,
  type BirthE2eSubStep,
  type LoginAccount,
  type LoginEnv,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';
import { BirthE2ePairModal } from './birth-e2e-pair-modal.tsx';
import { BirthE2eTracesPanel } from './birth-e2e-traces.tsx';

type PageView = 'setup' | 'monitor' | 'finish';
type MonitorTab = 'progress' | 'traces';

const LEGACY_MODE_LABELS: Record<BirthE2eMode, string> = {
  ui: '全流程',
  fast: '极速造件',
  sign: '仅父亲签章',
};

const MODULE_META: Array<{
  key: BirthE2eModuleKey;
  code: string;
  title: string;
  color: string;
  iconTone: 'is-purple' | 'is-blue' | 'is-cyan';
}> = [
  { key: 'father_auth', code: '01', title: '父亲填报', color: 'purple', iconTone: 'is-purple' },
  { key: 'mother_submit', code: '02', title: '母亲填报', color: 'blue', iconTone: 'is-blue' },
  { key: 'father_sign', code: '03', title: '父亲签章', color: 'cyan', iconTone: 'is-cyan' },
];

const MODULE_LABEL_MAP: Record<BirthE2eModuleKey, string> = {
  father_auth: '父亲填报',
  mother_submit: '母亲填报',
  father_sign: '父亲签章',
};

const MODULE_COLOR_MAP: Record<BirthE2eModuleKey, string> = {
  father_auth: 'purple',
  mother_submit: 'blue',
  father_sign: 'cyan',
};

function formatTime(ts?: number) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDuration(ms?: number) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function cleanAccountName(name: string) {
  return name.replace(/[（(]\s*(?:个人|法人)\s*[）)]/g, '').trim();
}

function StepIcon({ status }: { status: BirthE2eStepStatus }) {
  if (status === 'pass') return <CheckCircleFilled style={{ color: '#248a3d' }} />;
  if (status === 'fail') return <CloseCircleFilled style={{ color: '#d70015' }} />;
  if (status === 'running') return <LoadingOutlined style={{ color: '#007aff' }} />;
  if (status === 'skip') return <MinusCircleOutlined style={{ color: '#868e9c' }} />;
  return <span className="e2e-dot-pending" />;
}

function RunStatusTag({ status }: { status: BirthE2eRun['status'] }) {
  if (status === 'running') return <Tag color="processing" icon={<LoadingOutlined />}>执行中</Tag>;
  if (status === 'pass') return <Tag color="success">通过</Tag>;
  if (status === 'aborted') return <Tag color="default">已终止</Tag>;
  return <Tag color="error">失败已熔断</Tag>;
}

function StageStatusTag({ status }: { status: BirthE2eStepStatus }) {
  if (status === 'running') return <Tag color="processing">执行中</Tag>;
  if (status === 'pass') return <Tag color="success">已通过</Tag>;
  if (status === 'fail') return <Tag color="error">已熔断失败</Tag>;
  if (status === 'skip') return <Tag color="default">已跳过</Tag>;
  return <Tag color="default">待执行</Tag>;
}

function pickFocusStageKey(run: BirthE2eRun): BirthE2eStage['key'] {
  const active = run.stages.find(s => s.status === 'fail' || s.status === 'running');
  if (active) return active.key;
  const lastDone = [...run.stages].reverse().find(s => s.status === 'pass');
  if (lastDone) return lastDone.key;
  const firstEnabled = run.stages.find(s => s.status !== 'skip');
  return firstEnabled?.key || run.stages[0]?.key || 'father_auth';
}

function findFailedContext(run: BirthE2eRun): { stage: BirthE2eStage | null; step: BirthE2eSubStep | null } {
  for (const stage of run.stages) {
    const failedStep = stage.steps.find(s => s.status === 'fail');
    if (failedStep) return { stage, step: failedStep };
  }
  const failedStage = run.stages.find(s => s.status === 'fail') || null;
  return { stage: failedStage, step: null };
}

function formatRunModulesSummary(run: BirthE2eRun): string {
  if (run.enabledStages && run.enabledStages.length > 0) {
    if (run.enabledStages.length === ALL_BIRTH_E2E_MODULES.length) return '全流程';
    return run.enabledStages.map(k => MODULE_LABEL_MAP[k] || k).join(' + ');
  }
  return LEGACY_MODE_LABELS[run.mode] || '全流程';
}

export function BirthE2ePage({
  accounts,
  onNavigate,
}: {
  accounts: LoginAccount[];
  onNavigate: (page: string) => void;
}) {
  const { message } = AntApp.useApp();
  const [view, setView] = useState<PageView>('setup');
  const [monitorTab, setMonitorTab] = useState<MonitorTab>('progress');
  const [env, setEnv] = useState<LoginEnv>('test');
  const [prodConfirmOpen, setProdConfirmOpen] = useState(false);
  const [enabledStages, setEnabledStages] = useState<BirthE2eModuleKey[]>([...ALL_BIRTH_E2E_MODULES]);
  const [pairs, setPairs] = useState<BirthE2ePair[]>([]);
  const [selectedPairId, setSelectedPairId] = useState<string>('');
  const [selectedMatters, setSelectedMatters] = useState<BirthE2eMatterKey[]>([...DEFAULT_BIRTH_E2E_SELECTED_MATTERS]);
  const [config, setConfig] = useState<BirthE2eConfig | null>(null);
  const [runs, setRuns] = useState<BirthE2eRun[]>([]);
  const [historyCollapsed, setHistoryCollapsed] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const [inspectedRun, setInspectedRun] = useState<BirthE2eRun | null>(null);
  const [traces, setTraces] = useState<BirthE2eApiTrace[]>([]);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [selectedStageKey, setSelectedStageKey] = useState<BirthE2eStage['key']>('father_auth');
  const [manualStagePinned, setManualStagePinned] = useState(false);
  const [autoFollowNode, setAutoFollowNode] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState('');
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);

  // Drawers & modals
  const [configOpen, setConfigOpen] = useState(false);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [editingPair, setEditingPair] = useState<BirthE2ePair | null>(null);
  const [pairSaving, setPairSaving] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [materialImgBusy, setMaterialImgBusy] = useState(false);
  const [materialImgVer, setMaterialImgVer] = useState(0);

  const [configForm] = Form.useForm<BirthE2eConfig>();
  const materialFileInputRef = useRef<HTMLInputElement | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const autoJumpToFinishRef = useRef<string | null>(null);

  const loadTraces = useCallback(async (runId: string) => {
    setTracesLoading(true);
    try {
      const list = await api<BirthE2eApiTrace[]>(`/birth-e2e/runs/${runId}/traces`);
      setTraces(list);
    } catch {
      // ignore transient trace read errors
    } finally {
      setTracesLoading(false);
    }
  }, []);

  async function loadBootstrap() {
    setError('');
    try {
      const data = await api<BirthE2eBootstrap>('/birth-e2e/bootstrap');
      setPairs(data.pairs);
      setConfig(data.config);
      setRuns(data.runs);
      setActiveRunId(data.activeRunId);
      setSelectedPairId(old => (old && data.pairs.some(p => p.id === old) ? old : data.pairs[0]?.id || ''));
      if (data.activeRunId) {
        setInspectedRunId(data.activeRunId);
        const found = data.runs.find(r => r.id === data.activeRunId) || null;
        if (found) {
          setInspectedRun(found);
          setSelectedStageKey(pickFocusStageKey(found));
          setManualStagePinned(false);
          setAutoFollowNode(true);
          setMonitorTab('progress');
          autoJumpToFinishRef.current = found.id;
          setView('monitor');
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadBootstrap();
    return () => {
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
  }, []);

  // Subscribe to active/inspected run updates over SSE
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    const targetId = activeRunId || (inspectedRun?.status === 'running' ? inspectedRun.id : null);
    if (!targetId) return;

    const applyRunUpdate = (latest: BirthE2eRun) => {
      setRuns(old => {
        const exists = old.some(r => r.id === latest.id);
        return exists ? old.map(r => (r.id === latest.id ? latest : r)) : [latest, ...old];
      });
      if (inspectedRunId === latest.id) {
        setInspectedRun(latest);
      }
      if (latest.status !== 'running') {
        setActiveRunId(null);
        if (autoJumpToFinishRef.current === latest.id) {
          autoJumpToFinishRef.current = null;
          setInspectedRunId(latest.id);
          setInspectedRun(latest);
          setView('finish');
        }
      }
    };

    let fallbackTimer: number | null = null;
    const stopFallback = () => {
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    };
    const fetchLatestOnce = async () => {
      try {
        const latest = await api<BirthE2eRun>(`/birth-e2e/runs/${targetId}`);
        applyRunUpdate(latest);
        if (latest.status !== 'running') {
          stopFallback();
        }
      } catch {
        // ignore transient errors
      }
    };

    const es = new EventSource(`/api/birth-e2e/runs/${targetId}/events`);
    eventSourceRef.current = es;
    es.addEventListener('run', ev => {
      stopFallback();
      try {
        const latest = JSON.parse((ev as MessageEvent).data) as BirthE2eRun;
        applyRunUpdate(latest);
        if (latest.status !== 'running') {
          es.close();
          if (eventSourceRef.current === es) eventSourceRef.current = null;
        }
      } catch {
        // ignore malformed SSE payload
      }
    });
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && eventSourceRef.current === es) {
        eventSourceRef.current = null;
      }
      if (fallbackTimer === null) {
        void fetchLatestOnce();
        fallbackTimer = window.setInterval(() => void fetchLatestOnce(), 800);
      }
    };

    return () => {
      stopFallback();
      es.close();
      if (eventSourceRef.current === es) eventSourceRef.current = null;
    };
  }, [activeRunId, inspectedRunId, inspectedRun?.status]);

  // Fetch traces when entering traces tab or when traceCount increments while viewing traces
  useEffect(() => {
    if (view === 'monitor' && monitorTab === 'traces' && inspectedRunId) {
      void loadTraces(inspectedRunId);
    }
  }, [view, monitorTab, inspectedRunId, inspectedRun?.traceCount, loadTraces]);

  // Auto-follow active/failed stage unless manually pinned
  useEffect(() => {
    if (!inspectedRun) return;
    if (!manualStagePinned || inspectedRun.status === 'fail') {
      const nextKey = pickFocusStageKey(inspectedRun);
      setSelectedStageKey(prev => {
        if (prev !== nextKey) setAutoFollowNode(true);
        return nextKey;
      });
    }
  }, [
    inspectedRun?.id,
    inspectedRun?.status,
    inspectedRun?.stages.map(s => `${s.key}:${s.status}`).join(','),
    manualStagePinned,
  ]);

  const isRunning = Boolean(activeRunId);
  const selectedPair = useMemo(() => pairs.find(p => p.id === selectedPairId) || null, [pairs, selectedPairId]);
  const selectedPairHukou = useMemo(
    () => (selectedPair ? inferMotherHukou(selectedPair.regionTag, selectedPair.motherHukou) : 'shanghai'),
    [selectedPair],
  );

  useEffect(() => {
    setSelectedMatters(prev => normalizeBirthE2eSelectedMatters(selectedPairHukou, prev));
  }, [selectedPairHukou]);

  const enabledStageSet = useMemo(() => new Set<BirthE2eModuleKey>(enabledStages), [enabledStages]);
  const isAllModulesSelected = enabledStages.length === ALL_BIRTH_E2E_MODULES.length;
  const hasMotherModule = enabledStageSet.has('mother_submit');

  const selectedPairMissing = useMemo(
    () =>
      selectedPair
        ? getMissingBirthE2eRequirements(selectedPair, enabledStages, hasMotherModule ? selectedMatters : undefined)
        : [],
    [selectedPair, enabledStages, hasMotherModule, selectedMatters],
  );

  const selectedMatterSet = useMemo(() => new Set<BirthE2eMatterKey>(selectedMatters), [selectedMatters]);
  const selectedDisplayMatterCount = useMemo(
    () => BIRTH_E2E_ALL_MATTERS.filter(m => m.alwaysLocked || selectedMatterSet.has(m.key as BirthE2eMatterKey)).length,
    [selectedMatterSet],
  );

  function handleToggleModule(key: BirthE2eModuleKey) {
    if (isRunning) return;
    if (enabledStageSet.has(key)) {
      if (enabledStages.length <= 1) {
        message.info('请至少保留一个验证模块');
        return;
      }
      setEnabledStages(prev => normalizeBirthE2eEnabledStages(prev.filter(k => k !== key)));
    } else {
      setEnabledStages(prev => normalizeBirthE2eEnabledStages([...prev, key]));
    }
  }

  function handleSelectAllModules() {
    if (isRunning) return;
    setEnabledStages([...ALL_BIRTH_E2E_MODULES]);
  }

  function handleToggleMatter(key: BirthE2eMatterKey) {
    if (isRunning) return;
    const res = toggleBirthE2eMatter(selectedPairHukou, selectedMatters, key);
    if (res.action === 'locked') return;
    setSelectedMatters(res.next);
    if (res.cascaded.length > 0) {
      const labels = res.cascaded
        .map(k => BIRTH_E2E_ALL_MATTERS.find(m => m.key === k)?.label || k)
        .join('、');
      message.info(res.action === 'checked' ? `已联动勾选：${labels}` : `已联动取消：${labels}`);
    }
  }

  function handleSelectAllMatters() {
    if (isRunning) return;
    setSelectedMatters(normalizeBirthE2eSelectedMatters(selectedPairHukou, DEFAULT_BIRTH_E2E_SELECTED_MATTERS));
  }

  function handleClearOptionalMatters() {
    if (isRunning) return;
    setSelectedMatters(normalizeBirthE2eSelectedMatters(selectedPairHukou, []));
  }

  function handleSelectEnv(nextEnv: LoginEnv) {
    if (isRunning || nextEnv === env) return;
    if (nextEnv === 'production') {
      setProdConfirmOpen(true);
      return;
    }
    setEnv('test');
  }

  async function startRun(params?: {
    env: LoginEnv;
    pairId: string;
    enabledStages?: BirthE2eModuleKey[];
    selectedMatters?: BirthE2eMatterKey[];
  }) {
    const targetEnv = params?.env ?? env;
    const targetPairId = params?.pairId ?? selectedPairId;
    const targetStages = normalizeBirthE2eEnabledStages(params?.enabledStages ?? enabledStages);
    const targetMatters = targetStages.includes('mother_submit')
      ? (params?.selectedMatters ?? selectedMatters)
      : undefined;

    if (!targetPairId) {
      message.warning('请先创建并选择一个验证账号');
      setEditingPair(null);
      setPairModalOpen(true);
      return;
    }
    setBusyAction(true);
    setError('');
    try {
      const run = await api<BirthE2eRun>('/birth-e2e/start', {
        env: targetEnv,
        mode: 'ui',
        pairId: targetPairId,
        enabledStages: targetStages,
        ...(targetMatters ? { selectedMatters: targetMatters } : {}),
      });
      setRuns(old => [run, ...old.filter(r => r.id !== run.id)]);
      setActiveRunId(run.id);
      setInspectedRunId(run.id);
      setInspectedRun(run);
      setTraces([]);
      setSelectedStageKey(pickFocusStageKey(run));
      setManualStagePinned(false);
      setAutoFollowNode(true);
      setMonitorTab('progress');
      autoJumpToFinishRef.current = run.id;
      setView('monitor');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStop() {
    setBusyAction(true);
    try {
      await api('/birth-e2e/stop', {});
      message.info('已发送终止信号');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function triggerReset(targetEnv: LoginEnv, targetPairId: string) {
    if (targetEnv === 'production') {
      message.warning('生产环境已禁止调用撤件接口');
      return;
    }
    if (!targetPairId) {
      message.warning('请先选择一个验证账号');
      return;
    }
    setResetBusy(true);
    try {
      const res = await api<BirthE2eResetResult>('/birth-e2e/reset', { env: targetEnv, pairId: targetPairId });
      if (res.ok) message.success(`撤件成功：${res.message}`);
      else message.info(`撤件返回 (HTTP ${res.httpStatus})：${res.message}`);
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setResetBusy(false);
    }
  }

  async function openRunDetail(run: BirthE2eRun, preferredView?: PageView, preferredTab: MonitorTab = 'progress') {
    setInspectedRunId(run.id);
    setInspectedRun(run);
    setTraces([]);
    setSelectedStageKey(pickFocusStageKey(run));
    setManualStagePinned(false);
    setAutoFollowNode(true);
    setMonitorTab(preferredTab);
    const nextView: PageView = preferredView ?? (run.status === 'running' ? 'monitor' : 'finish');
    if (run.status === 'running') {
      autoJumpToFinishRef.current = run.id;
    } else {
      autoJumpToFinishRef.current = null;
    }
    setView(nextView);
    try {
      const full = await api<BirthE2eRun>(`/birth-e2e/runs/${run.id}`);
      setInspectedRun(full);
      setSelectedStageKey(pickFocusStageKey(full));
    } catch {
      // keep cached row
    }
    if (nextView === 'monitor' && preferredTab === 'traces') {
      void loadTraces(run.id);
    }
  }

  async function deleteRun(id: string) {
    try {
      await api(`/birth-e2e/runs/${id}`, undefined, { method: 'DELETE' });
      setRuns(old => old.filter(r => r.id !== id));
      if (inspectedRunId === id) {
        setInspectedRunId(null);
        setInspectedRun(null);
        setTraces([]);
        setView('setup');
      }
      message.success('已删除该条测试记录及关联接口明细');
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  function openConfigDrawer() {
    if (config) configForm.setFieldsValue(config);
    setConfigOpen(true);
  }

  async function saveConfigDrawer() {
    try {
      const values = await configForm.validateFields();
      const saved = await api<BirthE2eConfig>('/birth-e2e/config', { ...(config || {}), ...values });
      setConfig(saved);
      setMaterialImgVer(v => v + 1);
      setConfigOpen(false);
      message.success('系统配置已保存');
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(errorMessage(err));
    }
  }

  async function handleMaterialImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      message.error('图片大小不能超过 8MB');
      return;
    }
    setMaterialImgBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      const saved = await api<BirthE2eConfig>('/birth-e2e/material-image', { filename: file.name, dataUrl });
      setConfig(saved);
      configForm.setFieldValue('materialImagePath', saved.materialImagePath);
      setMaterialImgVer(v => v + 1);
      message.success('材料上传图片已保存');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setMaterialImgBusy(false);
    }
  }

  async function handleClearMaterialImage() {
    setMaterialImgBusy(true);
    try {
      const saved = await api<BirthE2eConfig>('/birth-e2e/material-image', undefined, { method: 'DELETE' });
      setConfig(saved);
      configForm.setFieldValue('materialImagePath', '');
      setMaterialImgVer(v => v + 1);
      message.success('已清除材料上传图片');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setMaterialImgBusy(false);
    }
  }

  async function handleSavePair(values: BirthE2ePairInput) {
    setPairSaving(true);
    try {
      const saved = editingPair
        ? await api<BirthE2ePair>(`/birth-e2e/pairs/${editingPair.id}`, values, { method: 'PUT' })
        : await api<BirthE2ePair>('/birth-e2e/pairs', values);
      setPairs(old => (editingPair ? old.map(p => (p.id === saved.id ? saved : p)) : [saved, ...old]));
      setSelectedPairId(saved.id);
      setEditingPair(saved);
      message.success(editingPair ? '验证账号与预填数据已保存' : '验证账号已添加');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setPairSaving(false);
    }
  }

  async function handleRemovePair(id: string) {
    try {
      await api(`/birth-e2e/pairs/${id}`, undefined, { method: 'DELETE' });
      setPairs(old => {
        const next = old.filter(p => p.id !== id);
        if (selectedPairId === id) setSelectedPairId(next[0]?.id || '');
        return next;
      });
      if (editingPair?.id === id) setEditingPair(null);
      message.success('已删除验证账号');
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  function copyText(text: string, label: string) {
    void navigator.clipboard?.writeText(text);
    message.success(`已复制${label}`);
  }

  async function handleCopyDomProbe(runId: string) {
    setProbeBusy(true);
    try {
      const probe = await api<unknown>(`/birth-e2e/runs/${runId}/dom-probe`);
      void navigator.clipboard?.writeText(JSON.stringify(probe, null, 2));
      message.success('已复制当前页真实表单 DOM 结构');
    } catch (err) {
      message.warning(errorMessage(err));
    } finally {
      setProbeBusy(false);
    }
  }

  function handlePhoneClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!inspectedRun || inspectedRun.status !== 'running') return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const x = Math.round(relX * 402);
    const y = Math.round(relY * 844);
    setTapRipple({ x: relX * 100, y: relY * 100, id: Date.now() });
    window.setTimeout(() => setTapRipple(null), 380);
    void api(`/birth-e2e/runs/${inspectedRun.id}/interact`, { type: 'click', x, y }).catch(() => {});
  }

  function handlePhoneWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (!inspectedRun || inspectedRun.status !== 'running') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.width ? Math.round(((e.clientX - rect.left) / rect.width) * 402) : 201;
    const y = rect.height ? Math.round(((e.clientY - rect.top) / rect.height) * 844) : 422;
    void api(`/birth-e2e/runs/${inspectedRun.id}/interact`, { type: 'scroll', x, y, deltaY: Math.round(e.deltaY) }).catch(() => {});
  }

  const focusedStage = useMemo(() => {
    if (!inspectedRun) return null;
    return inspectedRun.stages.find(s => s.key === selectedStageKey) || inspectedRun.stages[0] || null;
  }, [inspectedRun, selectedStageKey]);

  const focusedStageIndex = useMemo(() => {
    if (!inspectedRun || !focusedStage) return 1;
    const idx = inspectedRun.stages.findIndex(s => s.key === focusedStage.key);
    return idx >= 0 ? idx + 1 : 1;
  }, [inspectedRun, focusedStage]);

  const vflowRef = useRef<HTMLDivElement | null>(null);

  const activeFocusStep = useMemo(() => {
    if (!focusedStage) return null;
    return (
      focusedStage.steps.find(s => s.status === 'running') ||
      focusedStage.steps.find(s => s.status === 'fail') ||
      null
    );
  }, [focusedStage]);

  function scrollActiveNodeToCenter(behavior: ScrollBehavior = 'smooth') {
    const container = vflowRef.current;
    if (!container || !activeFocusStep) return;
    const target = container.querySelector<HTMLElement>(`[data-step-id="${activeFocusStep.id}"]`);
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const currentOffset = targetRect.top - containerRect.top + container.scrollTop;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const desired = Math.max(
      0,
      Math.min(maxScroll, currentOffset - (container.clientHeight - targetRect.height) / 2),
    );
    container.scrollTo({ top: desired, behavior });
  }

  useEffect(() => {
    if (view !== 'monitor' || monitorTab !== 'progress' || !autoFollowNode || !inspectedRun || !focusedStage || !activeFocusStep) return;
    const rafId = window.requestAnimationFrame(() => {
      scrollActiveNodeToCenter('smooth');
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    view,
    monitorTab,
    autoFollowNode,
    inspectedRun?.id,
    focusedStage?.key,
    activeFocusStep?.id,
    activeFocusStep?.status,
  ]);

  const showPhonePreview = Boolean(inspectedRun && (inspectedRun.mode !== 'fast' || Boolean(inspectedRun.frameSeq)));
  const failedCtx = useMemo(() => (inspectedRun ? findFailedContext(inspectedRun) : { stage: null, step: null }), [inspectedRun]);
  const traceCount = inspectedRun?.traceCount ?? traces.length;

  const moduleHint = useMemo(() => {
    if (env === 'production') return null;
    if (hasMotherModule && !enabledStageSet.has('father_auth')) {
      return '未开启父亲填报，请确认当前父亲已完成授权';
    }
    if (!hasMotherModule && enabledStageSet.has('father_sign') && !enabledStageSet.has('father_auth')) {
      return '将直接进入父亲待签列表签署最近一条待签办件';
    }
    return null;
  }, [env, hasMotherModule, enabledStageSet]);

  function copyErrorSnapshot(run: BirthE2eRun, stage: BirthE2eStage | null, step: BirthE2eSubStep | null) {
    copyText(
      [
        `阶段：${stage?.title || '—'}`,
        `节点：${step?.title || '—'}`,
        `页面：${run.currentPageTitle || '—'} (${run.currentPageId || '—'})`,
        `错误：${step?.detail || run.failSummary || run.diagnosis?.detail || '—'}`,
      ].join('\n'),
      '错误现场',
    );
  }

  return (
    <>
      {error && <ErrorState message={error} retry={loadBootstrap} />}

      {/* ================= 页面 1：卡片化配置发射台 ================= */}
      {view === 'setup' && (
        <>
          <div className="page-title">
            <h1>全流程测试</h1>
            <Space size={8}>
              {isRunning && inspectedRun && (
                <Button
                  type="primary"
                  icon={<LoadingOutlined />}
                  onClick={() => setView('monitor')}
                >
                  查看执行中
                </Button>
              )}
              <Button
                icon={<SettingOutlined aria-hidden />}
                aria-label="系统配置"
                onClick={openConfigDrawer}
              >
                系统配置
              </Button>
            </Space>
          </div>

          <div className="e2e-hero-panel">
            {/* 1. 验证环境（2 卡片） */}
            <div className="e2e-setup-section">
              <div className="e2e-setup-section-head">
                <span className="e2e-setup-step-badge">01</span>
                <strong>验证环境</strong>
              </div>
              <div className="e2e-env-cards">
                <button
                  type="button"
                  disabled={isRunning}
                  className={`e2e-choice-card is-env-test ${env === 'test' ? 'is-selected' : ''}`}
                  onClick={() => handleSelectEnv('test')}
                >
                  <div className="e2e-choice-card-top">
                    <span className="e2e-choice-icon is-blue">
                      <ExperimentOutlined />
                    </span>
                    <div className="e2e-choice-title-wrap">
                      <strong>测试环境</strong>
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>默认</Tag>
                    </div>
                    {env === 'test' && <CheckCircleFilled className="e2e-choice-check" />}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={isRunning}
                  className={`e2e-choice-card is-env-prod ${env === 'production' ? 'is-selected' : ''}`}
                  onClick={() => handleSelectEnv('production')}
                >
                  <div className="e2e-choice-card-top">
                    <span className="e2e-choice-icon is-amber">
                      <SafetyOutlined />
                    </span>
                    <div className="e2e-choice-title-wrap">
                      <strong>生产环境</strong>
                      <Tag color="warning" style={{ marginInlineEnd: 0 }}>安全护栏</Tag>
                    </div>
                    {env === 'production' && <CheckCircleFilled className="e2e-choice-check is-amber" />}
                  </div>
                </button>
              </div>
            </div>

            {/* 2. 验证模块（3 枚可多选卡片 + 1 个全流程快捷键） */}
            <div className="e2e-setup-section">
              <div className="e2e-setup-section-head">
                <span className="e2e-setup-step-badge">02</span>
                <strong>验证模块</strong>
                <span className="muted">
                  已选 {enabledStages.length} / {ALL_BIRTH_E2E_MODULES.length}
                </span>
                <div className="e2e-matter-actions">
                  <Button
                    size="small"
                    type={isAllModulesSelected ? 'text' : 'link'}
                    disabled={isRunning || isAllModulesSelected}
                    onClick={handleSelectAllModules}
                  >
                    全流程
                  </Button>
                </div>
              </div>
              <div className="e2e-mode-cards">
                {MODULE_META.map(item => {
                  const selected = enabledStageSet.has(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={isRunning}
                      className={`e2e-choice-card ${selected ? 'is-selected' : ''}`}
                      onClick={() => handleToggleModule(item.key)}
                    >
                      <div className="e2e-choice-card-top">
                        <span className={`e2e-choice-icon ${item.iconTone}`}>
                          {item.key === 'father_auth' ? (
                            <FormOutlined />
                          ) : item.key === 'mother_submit' ? (
                            <MobileOutlined />
                          ) : (
                            <HighlightOutlined />
                          )}
                        </span>
                        <div className="e2e-choice-title-wrap">
                          <strong>{item.code} {item.title}</strong>
                        </div>
                        {selected && <CheckCircleFilled className="e2e-choice-check" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. 验证账号（卡片网格） */}
            <div className="e2e-setup-section">
              <div className="e2e-setup-section-head">
                <span className="e2e-setup-step-badge">03</span>
                <strong>验证账号</strong>
              </div>
              <div className="e2e-pair-cards">
                {pairs.map(pair => {
                  const selected = selectedPairId === pair.id;
                  const missing = getMissingBirthE2eFillFields(pair.fillData);
                  const totalReq = BIRTH_E2E_REQUIRED_FILL_FIELDS.length;
                  return (
                    <div
                      key={pair.id}
                      role="button"
                      tabIndex={0}
                      className={`e2e-pair-card ${selected ? 'is-selected' : ''}`}
                      onClick={() => !isRunning && setSelectedPairId(pair.id)}
                      onKeyDown={e => {
                        if (!isRunning && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          setSelectedPairId(pair.id);
                        }
                      }}
                    >
                      <div className="e2e-pair-card-head">
                        <div className="e2e-pair-card-title">
                          <strong>{pair.name}</strong>
                          {pair.regionTag && <Tag style={{ marginInlineEnd: 0 }}>{pair.regionTag}</Tag>}
                        </div>
                        <Space size={4} onClick={e => e.stopPropagation()}>
                          <Tooltip title="编辑验证账号与表单预填数据">
                            <Button
                              type="text"
                              size="small"
                              icon={<EditOutlined />}
                              disabled={isRunning}
                              onClick={() => {
                                setEditingPair(pair);
                                setPairModalOpen(true);
                              }}
                            />
                          </Tooltip>
                          {selected && <CheckCircleFilled className="e2e-choice-check" />}
                        </Space>
                      </div>

                      <div className="e2e-pair-card-people">
                        <span>母：{cleanAccountName(pair.motherName)}</span>
                        <span className="muted">·</span>
                        <span>父：{cleanAccountName(pair.fatherName)}</span>
                      </div>

                      <div className="e2e-pair-card-foot">
                        {missing.length === 0 ? (
                          <Tag color="success" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                            预填齐备 ({totalReq}/{totalReq})
                          </Tag>
                        ) : (
                          <Tooltip title={`缺失：${missing.map(m => m.label).join('、')}`}>
                            <Tag color="warning" icon={<ExclamationCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                              缺 {missing.length} 项预填
                            </Tag>
                          </Tooltip>
                        )}
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {pair.fillData?.settleType || '随父落户'}
                        </span>
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  disabled={isRunning}
                  className="e2e-pair-add-card"
                  onClick={() => {
                    setEditingPair(null);
                    setPairModalOpen(true);
                  }}
                >
                  <PlusOutlined style={{ fontSize: 18 }} />
                  <strong>新增验证账号</strong>
                </button>
              </div>
            </div>

            {/* 4. 办理事项（仅开启「02 母亲填报」时展示） */}
            {hasMotherModule && (
              <div className="e2e-setup-section">
                <div className="e2e-setup-section-head">
                  <span className="e2e-setup-step-badge">04</span>
                  <strong>办理事项</strong>
                  <Tag color={selectedPairHukou === 'shanghai' ? 'blue' : 'cyan'} style={{ marginInlineEnd: 0 }}>
                    {selectedPairHukou === 'shanghai' ? '母亲：上海户籍' : '母亲：非上海户籍'}
                  </Tag>
                  <span className="muted">
                    已选 {selectedDisplayMatterCount} / {BIRTH_E2E_ALL_MATTERS.length} 项
                  </span>
                  <div className="e2e-matter-actions">
                    <Button size="small" type="text" disabled={isRunning} onClick={handleSelectAllMatters}>
                      全选
                    </Button>
                    <Button size="small" type="text" disabled={isRunning} onClick={handleClearOptionalMatters}>
                      取消可选
                    </Button>
                  </div>
                </div>
                <div className="e2e-matter-grid">
                  {BIRTH_E2E_ALL_MATTERS.map(item => {
                    const locked = isBirthE2eMatterLocked(item.key, selectedPairHukou);
                    const checked = locked || selectedMatterSet.has(item.key as BirthE2eMatterKey);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        disabled={isRunning || locked}
                        className={`e2e-matter-card ${checked ? 'is-selected' : ''} ${locked ? 'is-locked' : ''}`}
                        onClick={() => !locked && handleToggleMatter(item.key as BirthE2eMatterKey)}
                      >
                        <span className={`e2e-matter-check ${checked ? 'is-checked' : ''}`}>
                          {checked ? '✓' : ''}
                        </span>
                        <span className="e2e-matter-name">{item.label}</span>
                        {locked && <LockOutlined className="e2e-matter-lock" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 底部发射汇总栏 */}
            <div className={`e2e-launch-summary-bar ${env === 'production' ? 'is-prod' : ''}`}>
              <div className="e2e-launch-summary-info">
                <div className="e2e-launch-summary-title">
                  <Tag color={env === 'production' ? 'warning' : 'blue'} style={{ marginInlineEnd: 0 }}>
                    {env === 'production' ? '生产环境' : '测试环境'}
                  </Tag>
                  {isAllModulesSelected ? (
                    <Tag color="purple" style={{ marginInlineEnd: 0 }}>全流程</Tag>
                  ) : (
                    enabledStages.map(k => (
                      <Tag key={k} color={MODULE_COLOR_MAP[k]} style={{ marginInlineEnd: 0 }}>
                        {MODULE_LABEL_MAP[k]}
                      </Tag>
                    ))
                  )}
                  {hasMotherModule && (
                    <Tag style={{ marginInlineEnd: 0 }}>
                      办理 {selectedDisplayMatterCount} / {BIRTH_E2E_ALL_MATTERS.length} 项
                    </Tag>
                  )}
                  <strong>
                    {selectedPair
                      ? `${selectedPair.name}（${cleanAccountName(selectedPair.motherName)} / ${cleanAccountName(selectedPair.fatherName)}）`
                      : '请选择验证账号'}
                  </strong>
                </div>
                {(env === 'production' || (selectedPair && selectedPairMissing.length > 0) || moduleHint) && (
                  <div className="e2e-launch-summary-sub">
                    {env === 'production' ? (
                      <span>
                        <SafetyOutlined style={{ color: '#b25000', marginRight: 5 }} />
                        生产护栏：禁止撤件，命中首个保存即止步
                      </span>
                    ) : selectedPair && selectedPairMissing.length > 0 ? (
                      <span style={{ color: '#b25000' }}>
                        <WarningOutlined style={{ marginRight: 5 }} />
                        当前模块缺 {selectedPairMissing.length} 项必填（{selectedPairMissing.slice(0, 3).join('、')}
                        {selectedPairMissing.length > 3 ? '等' : ''}），
                        <button
                          type="button"
                          className="e2e-inline-link"
                          onClick={() => {
                            setEditingPair(selectedPair);
                            setPairModalOpen(true);
                          }}
                        >
                          去补全
                        </button>
                      </span>
                    ) : (
                      <span className="muted">{moduleHint}</span>
                    )}
                  </div>
                )}
              </div>

              <div className="e2e-launch-summary-action">
                {isRunning ? (
                  <Button
                    danger
                    type="primary"
                    size="large"
                    icon={<StopOutlined aria-hidden />}
                    loading={busyAction}
                    onClick={() => void handleStop()}
                  >
                    终止执行
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    size="large"
                    icon={<PlayCircleOutlined aria-hidden />}
                    loading={busyAction}
                    onClick={() => void startRun()}
                  >
                    开始测试
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* 近期测试记录（紧凑可折叠） */}
          <Section
            title={
              <Space size={8}>
                <button
                  type="button"
                  className="e2e-collapse-toggle"
                  onClick={() => setHistoryCollapsed(v => !v)}
                >
                  {historyCollapsed ? <RightOutlined /> : <DownOutlined />}
                  <span>近期测试记录</span>
                </button>
                <span className="muted">{runs.length} 条</span>
              </Space>
            }
            extra={
              <Space size={6}>
                <Button size="small" type="text" onClick={() => setHistoryCollapsed(v => !v)}>
                  {historyCollapsed ? '展开' : '收起'}
                </Button>
                <Button size="small" icon={<ReloadOutlined aria-hidden />} loading={loading} onClick={() => void loadBootstrap()}>
                  刷新
                </Button>
              </Space>
            }
          >
            {!historyCollapsed && (
              <Table
                size="small"
                rowKey="id"
                loading={loading}
                dataSource={runs}
                pagination={{ pageSize: 8, hideOnSinglePage: true }}
                locale={{
                  emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无测试记录" />,
                }}
                columns={[
                  {
                    title: '开始时间',
                    dataIndex: 'startedAt',
                    width: 138,
                    render: (ts: number) => <span className="mono">{formatTime(ts)}</span>,
                  },
                  {
                    title: '环境',
                    dataIndex: 'env',
                    width: 72,
                    render: (e: LoginEnv) => (
                      <Tag color={e === 'production' ? 'warning' : 'blue'}>{e === 'production' ? '生产' : '测试'}</Tag>
                    ),
                  },
                  {
                    title: '验证模块',
                    width: 168,
                    render: (_, row: BirthE2eRun) => {
                      if (row.enabledStages && row.enabledStages.length > 0) {
                        if (row.enabledStages.length === ALL_BIRTH_E2E_MODULES.length) {
                          return <Tag color="purple">全流程</Tag>;
                        }
                        return (
                          <Space size={4} wrap>
                            {row.enabledStages.map(k => (
                              <Tag key={k} color={MODULE_COLOR_MAP[k]} style={{ marginInlineEnd: 0 }}>
                                {MODULE_LABEL_MAP[k]}
                              </Tag>
                            ))}
                          </Space>
                        );
                      }
                      return <Tag color="purple">{LEGACY_MODE_LABELS[row.mode] || '全流程'}</Tag>;
                    },
                  },
                  {
                    title: '验证账号',
                    dataIndex: 'pairName',
                    width: 168,
                    render: (name: string, row: BirthE2eRun) => (
                      <div>
                        <div style={{ fontWeight: 500 }}>{name}</div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {cleanAccountName(row.motherName)} / {cleanAccountName(row.fatherName)}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: '结果与摘要',
                    render: (_, row: BirthE2eRun) => (
                      <Space size={6} wrap>
                        <RunStatusTag status={row.status} />
                        {row.failSummary ? (
                          <span style={{ color: '#d70015', fontSize: 12.5 }}>{row.failSummary}</span>
                        ) : row.applyNo ? (
                          <span className="muted" style={{ fontSize: 12.5 }}>已生成新办件</span>
                        ) : null}
                      </Space>
                    ),
                  },
                  {
                    title: '办件编码',
                    dataIndex: 'applyNo',
                    width: 192,
                    render: (applyNo: string) =>
                      applyNo ? (
                        <Space size={4}>
                          <span className="mono">{applyNo}</span>
                          <Button
                            type="text"
                            size="small"
                            icon={<CopyOutlined aria-hidden />}
                            onClick={() => copyText(applyNo, '办件编码')}
                          />
                        </Space>
                      ) : (
                        <span className="muted">—</span>
                      ),
                  },
                  {
                    title: '耗时',
                    dataIndex: 'durationMs',
                    width: 72,
                    render: (ms?: number) => <span className="mono muted">{formatDuration(ms)}</span>,
                  },
                  {
                    title: '操作',
                    width: 190,
                    render: (_, row: BirthE2eRun) => (
                      <Space size={4}>
                        <Button type="link" size="small" onClick={() => void openRunDetail(row)}>
                          {row.status === 'running' ? '监控' : '结果页'}
                        </Button>
                        <Button
                          type="link"
                          size="small"
                          onClick={() => void openRunDetail(row, 'monitor', 'traces')}
                        >
                          接口({row.traceCount ?? 0})
                        </Button>
                        {row.status !== 'running' && (
                          <Popconfirm title="确认删除这条测试记录？" onConfirm={() => void deleteRun(row.id)}>
                            <Button type="text" size="small" danger icon={<DeleteOutlined aria-hidden />} />
                          </Popconfirm>
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </Section>
        </>
      )}

      {/* ================= 页面 2：执行监控与接口明细页 ================= */}
      {view === 'monitor' && inspectedRun && (
        <div className="e2e-focus-wrap">
          <div className="e2e-monitor-bar">
            <Space size={8}>
              {inspectedRun.status !== 'running' ? (
                <Button
                  size="small"
                  icon={<ArrowLeftOutlined aria-hidden />}
                  onClick={() => setView('finish')}
                >
                  返回结束页
                </Button>
              ) : (
                <Button
                  size="small"
                  icon={<ArrowLeftOutlined aria-hidden />}
                  onClick={() => setView('setup')}
                >
                  返回配置
                </Button>
              )}
              {inspectedRun.status !== 'running' && (
                <Button size="small" type="text" onClick={() => setView('setup')}>
                  配置页
                </Button>
              )}
            </Space>

            <Segmented
              value={monitorTab}
              onChange={v => {
                const next = v as MonitorTab;
                setMonitorTab(next);
                if (next === 'traces' && inspectedRunId) {
                  void loadTraces(inspectedRunId);
                }
              }}
              options={[
                { label: '执行进度', value: 'progress' },
                { label: `接口明细 (${traceCount})`, value: 'traces' },
              ]}
            />

            <Space size={8}>
              {inspectedRun.status === 'running' ? (
                <Button
                  danger
                  size="small"
                  icon={<StopOutlined aria-hidden />}
                  loading={busyAction}
                  onClick={() => void handleStop()}
                >
                  终止执行
                </Button>
              ) : (
                <Button type="primary" size="small" onClick={() => setView('finish')}>
                  查看结束汇总
                </Button>
              )}
            </Space>
          </div>

          {monitorTab === 'traces' ? (
            <BirthE2eTracesPanel
              traces={traces}
              loading={tracesLoading}
              onRefresh={() => inspectedRunId && void loadTraces(inspectedRunId)}
            />
          ) : (
            <div className={`e2e-workspace-grid ${showPhonePreview ? '' : 'is-single'}`}>
              <div className="e2e-left-col">
                <div className="e2e-stage-bar">
                  {inspectedRun.stages.map((stage, idx) => {
                    const isSelected = focusedStage?.key === stage.key;
                    return (
                      <button
                        key={stage.key}
                        type="button"
                        className={`e2e-stage-tab is-${stage.status} ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => {
                          setSelectedStageKey(stage.key);
                          setManualStagePinned(true);
                          setAutoFollowNode(true);
                        }}
                      >
                        <div className="e2e-stage-tab-top">
                          <div className="e2e-stage-tab-left">
                            <StepIcon status={stage.status} />
                            <span className="e2e-step-index">0{idx + 1}</span>
                            <strong className="e2e-stage-tab-name">{stage.title}</strong>
                          </div>
                          {stage.durationMs != null && (
                            <span className="e2e-stage-tab-dur mono">{formatDuration(stage.durationMs)}</span>
                          )}
                        </div>
                        <div className="e2e-stage-tab-sub">
                          {stage.summary || (stage.status === 'skip' ? '已跳过' : '等待执行')}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {focusedStage && (
                  <section className="e2e-focus-stage-card">
                    <div className="e2e-focus-stage-head">
                      <Space size={8}>
                        <StepIcon status={focusedStage.status} />
                        <h2 className="e2e-focus-stage-title">
                          0{focusedStageIndex} · {focusedStage.title}
                        </h2>
                        <StageStatusTag status={focusedStage.status} />
                      </Space>
                      <span className="mono muted">{formatDuration(focusedStage.durationMs)}</span>
                    </div>

                    <div className="e2e-vflow-shell">
                      <div
                        ref={vflowRef}
                        className="e2e-vflow"
                        onWheel={() => {
                          if (activeFocusStep) setAutoFollowNode(false);
                        }}
                        onTouchMove={() => {
                          if (activeFocusStep) setAutoFollowNode(false);
                        }}
                      >
                        {focusedStage.steps.map((sub, idx) => {
                          const isLiveStep = sub.status === 'running' && inspectedRun.currentPageTitle;
                          const isFailedStep = sub.status === 'fail';
                          return (
                            <div key={sub.id} data-step-id={sub.id} className={`e2e-vnode is-${sub.status}`}>
                              <div className="e2e-vnode-rail">
                                <div className={`e2e-vnode-marker is-${sub.status}`}>
                                  {sub.status === 'pass' ? (
                                    '✓'
                                  ) : sub.status === 'fail' ? (
                                    '✕'
                                  ) : sub.status === 'running' ? (
                                    <LoadingOutlined style={{ fontSize: 12 }} />
                                  ) : sub.status === 'skip' ? (
                                    '–'
                                  ) : (
                                    idx + 1
                                  )}
                                </div>
                                <div className="e2e-vnode-line" />
                              </div>

                              <div className={`e2e-vnode-card is-${sub.status}`}>
                                <div className="e2e-vnode-head">
                                  <div className="e2e-vnode-title-wrap">
                                    <span className="e2e-vnode-title">{sub.title}</span>
                                    {sub.endpoint && <code className="e2e-endpoint mono">{sub.endpoint}</code>}
                                  </div>
                                  {sub.durationMs != null && (
                                    <span className="mono muted" style={{ fontSize: 12 }}>
                                      {formatDuration(sub.durationMs)}
                                    </span>
                                  )}
                                </div>

                                {sub.detail && !isFailedStep && (
                                  <div className="e2e-vnode-detail">{sub.detail}</div>
                                )}

                                {isLiveStep && (
                                  <div className="e2e-live-banner">
                                    <span className="e2e-live-dot is-running" />
                                    <span className="e2e-live-page">{inspectedRun.currentPageTitle}</span>
                                    {inspectedRun.currentAction && (
                                      <span className="muted e2e-live-action">{inspectedRun.currentAction}</span>
                                    )}
                                  </div>
                                )}

                                {isFailedStep && (
                                  <div className="e2e-vnode-error-box">
                                    <div className="e2e-vnode-error-title">
                                      {inspectedRun.diagnosis?.title || '节点执行异常，流程已熔断'}
                                    </div>
                                    <div className="e2e-vnode-error-desc">
                                      {sub.detail || inspectedRun.failSummary || inspectedRun.diagnosis?.detail}
                                    </div>
                                    {inspectedRun.diagnosis?.suggestion && (
                                      <div className="e2e-vnode-error-tip">{inspectedRun.diagnosis.suggestion}</div>
                                    )}
                                    <div className="e2e-vnode-error-actions">
                                      <Space size={8} wrap>
                                        <Button
                                          size="small"
                                          icon={<CopyOutlined aria-hidden />}
                                          onClick={() => copyErrorSnapshot(inspectedRun, focusedStage, sub)}
                                        >
                                          复制错误现场
                                        </Button>
                                        <Button
                                          size="small"
                                          icon={<ApiOutlined aria-hidden />}
                                          onClick={() => {
                                            setMonitorTab('traces');
                                            void loadTraces(inspectedRun.id);
                                          }}
                                        >
                                          查看接口明细
                                        </Button>
                                        <Button
                                          size="small"
                                          loading={probeBusy}
                                          onClick={() => void handleCopyDomProbe(inspectedRun.id)}
                                        >
                                          复制表单 DOM
                                        </Button>
                                      </Space>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {!autoFollowNode && activeFocusStep && (
                        <button
                          type="button"
                          className="e2e-recenter-pill"
                          onClick={() => {
                            setAutoFollowNode(true);
                            scrollActiveNodeToCenter('smooth');
                          }}
                        >
                          <AimOutlined />
                          <span>定位当前节点</span>
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </div>

              {showPhonePreview && (
                <aside className="e2e-preview-col">
                  <div className="e2e-phone-card">
                    <div className="e2e-phone-head">
                      <span className={`e2e-live-dot is-${inspectedRun.status}`} />
                      <strong className="e2e-phone-title">
                        {inspectedRun.currentPageTitle || (inspectedRun.status === 'running' ? '实时连接中…' : '页面实时画面')}
                      </strong>
                      {inspectedRun.currentPageId && (
                        <Tag className="mono" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                          {inspectedRun.currentPageId}
                        </Tag>
                      )}
                    </div>
                    <div className="e2e-phone-viewport">
                      {inspectedRun.status === 'running' ? (
                        <div
                          className="e2e-phone-screen-box is-interactive"
                          onClick={handlePhoneClick}
                          onWheel={handlePhoneWheel}
                          title="实时投屏：可直接点击或滚轮接管操作"
                        >
                          <img
                            className="e2e-phone-img"
                            src={`/api/birth-e2e/runs/${inspectedRun.id}/stream`}
                            alt={inspectedRun.currentPageTitle || '实时投屏画面'}
                            draggable={false}
                          />
                          {tapRipple && (
                            <span
                              key={tapRipple.id}
                              className="e2e-tap-ripple"
                              style={{ left: `${tapRipple.x}%`, top: `${tapRipple.y}%` }}
                            />
                          )}
                        </div>
                      ) : inspectedRun.frameSeq && inspectedRun.frameSeq > 0 ? (
                        <div className="e2e-phone-screen-box">
                          <img
                            className="e2e-phone-img"
                            src={`/api/birth-e2e/runs/${inspectedRun.id}/screen?seq=${inspectedRun.frameSeq}`}
                            alt={inspectedRun.currentPageTitle || '定格画面'}
                            draggable={false}
                          />
                        </div>
                      ) : (
                        <div className="e2e-phone-placeholder">
                          <span>暂无页面画面快照</span>
                        </div>
                      )}
                    </div>
                    <div className={`e2e-phone-foot ${inspectedRun.status === 'fail' ? 'is-fail' : ''}`}>
                      <span className="e2e-phone-foot-text">
                        {inspectedRun.currentAction || (inspectedRun.status === 'running' ? '实时投屏中 · 可直接点击接管' : '执行已结束')}
                      </span>
                      <Button
                        size="small"
                        type="text"
                        loading={probeBusy}
                        onClick={() => void handleCopyDomProbe(inspectedRun.id)}
                      >
                        探测 DOM
                      </Button>
                    </div>
                  </div>
                </aside>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================= 页面 3：结束汇总页 ================= */}
      {view === 'finish' && inspectedRun && (
        <div className="e2e-finish-wrap">
          <div className="e2e-monitor-bar">
            <Button
              size="small"
              icon={<ArrowLeftOutlined aria-hidden />}
              onClick={() => setView('setup')}
            >
              返回配置页
            </Button>
            <Space size={8}>
              <Button
                size="small"
                icon={<ApiOutlined aria-hidden />}
                onClick={() => {
                  setMonitorTab('traces');
                  setView('monitor');
                  void loadTraces(inspectedRun.id);
                }}
              >
                接口明细 ({inspectedRun.traceCount ?? 0})
              </Button>
              <Button
                size="small"
                icon={<EyeOutlined aria-hidden />}
                onClick={() => {
                  setSelectedStageKey(pickFocusStageKey(inspectedRun));
                  setManualStagePinned(false);
                  setAutoFollowNode(true);
                  setMonitorTab('progress');
                  setView('monitor');
                }}
              >
                查看执行细节
              </Button>
              <Button
                type="primary"
                size="small"
                icon={<PlayCircleOutlined aria-hidden />}
                loading={busyAction}
                onClick={() =>
                  void startRun({
                    env: inspectedRun.env,
                    pairId: inspectedRun.pairId || selectedPairId,
                    enabledStages: inspectedRun.enabledStages,
                    selectedMatters: inspectedRun.selectedMatters,
                  })
                }
              >
                再测一次
              </Button>
            </Space>
          </div>

          <section className={`e2e-finish-hero is-${inspectedRun.status}`}>
            <div className={`e2e-finish-icon is-${inspectedRun.status}`}>
              {inspectedRun.status === 'pass' ? (
                <CheckCircleFilled />
              ) : inspectedRun.status === 'aborted' ? (
                <StopOutlined />
              ) : (
                <CloseCircleFilled />
              )}
            </div>

            <div className="e2e-finish-hero-body">
              <h1 className="e2e-finish-title">
                {inspectedRun.status === 'pass'
                  ? '全流程测试完成'
                  : inspectedRun.status === 'aborted'
                    ? '测试已手动终止'
                    : '流程执行异常已熔断'}
              </h1>
              <p className="e2e-finish-sub">
                <span>{inspectedRun.env === 'production' ? '生产环境' : '测试环境'}</span>
                <span>·</span>
                <span>{formatRunModulesSummary(inspectedRun)}</span>
                <span>·</span>
                <span>
                  {inspectedRun.pairName}（{cleanAccountName(inspectedRun.motherName)} / {cleanAccountName(inspectedRun.fatherName)}）
                </span>
                <span>·</span>
                <span className="mono">总耗时 {formatDuration(inspectedRun.durationMs)}</span>
              </p>

              {inspectedRun.status === 'fail' && (
                <div className="e2e-finish-error-panel">
                  <div className="e2e-vnode-error-title">
                    {failedCtx.stage ? `${failedCtx.stage.title}` : '异常阶段'}
                    {failedCtx.step ? ` · ${failedCtx.step.title}` : ''}
                  </div>
                  <div className="e2e-vnode-error-desc">
                    {failedCtx.step?.detail || inspectedRun.failSummary || inspectedRun.diagnosis?.detail || '流程执行未通过，请查看执行细节核对画面。'}
                  </div>
                  {inspectedRun.diagnosis?.suggestion && (
                    <div className="e2e-vnode-error-tip">{inspectedRun.diagnosis.suggestion}</div>
                  )}
                  <Space size={8} wrap style={{ marginTop: 4 }}>
                    <Button
                      size="small"
                      icon={<CopyOutlined aria-hidden />}
                      onClick={() => copyErrorSnapshot(inspectedRun, failedCtx.stage, failedCtx.step)}
                    >
                      复制错误现场
                    </Button>
                    <Button
                      size="small"
                      icon={<ApiOutlined aria-hidden />}
                      onClick={() => {
                        setMonitorTab('traces');
                        setView('monitor');
                        void loadTraces(inspectedRun.id);
                      }}
                    >
                      查看接口明细 ({inspectedRun.traceCount ?? 0})
                    </Button>
                    <Button
                      size="small"
                      loading={probeBusy}
                      onClick={() => void handleCopyDomProbe(inspectedRun.id)}
                    >
                      复制表单 DOM
                    </Button>
                    <Button
                      size="small"
                      icon={<EyeOutlined aria-hidden />}
                      onClick={() => {
                        setSelectedStageKey(pickFocusStageKey(inspectedRun));
                        setManualStagePinned(false);
                        setAutoFollowNode(true);
                        setMonitorTab('progress');
                        setView('monitor');
                      }}
                    >
                      查看异常定格画面
                    </Button>
                  </Space>
                </div>
              )}
            </div>
          </section>

          {/* 办件编码卡 */}
          {inspectedRun.applyNo && (
            <section className="e2e-finish-case-card">
              <div>
                <div className="e2e-finish-case-label">办件编码</div>
                <div className="e2e-finish-case-no mono">{inspectedRun.applyNo}</div>
              </div>
              <Button
                type="primary"
                size="large"
                icon={<CopyOutlined aria-hidden />}
                onClick={() => copyText(inspectedRun.applyNo, '办件编码')}
              >
                复制办件编码
              </Button>
            </section>
          )}

          {/* 阶段执行总览 */}
          <div className="e2e-finish-section">
            <div className="e2e-finish-section-head">
              <h3>阶段执行总览</h3>
            </div>
            <div className="e2e-stage-bar">
              {inspectedRun.stages.map((stage, idx) => (
                <button
                  key={stage.key}
                  type="button"
                  className={`e2e-stage-tab is-${stage.status}`}
                  onClick={() => {
                    setSelectedStageKey(stage.key);
                    setManualStagePinned(true);
                    setAutoFollowNode(true);
                    setMonitorTab('progress');
                    setView('monitor');
                  }}
                >
                  <div className="e2e-stage-tab-top">
                    <div className="e2e-stage-tab-left">
                      <StepIcon status={stage.status} />
                      <span className="e2e-step-index">0{idx + 1}</span>
                      <strong className="e2e-stage-tab-name">{stage.title}</strong>
                    </div>
                    {stage.durationMs != null && (
                      <span className="e2e-stage-tab-dur mono">{formatDuration(stage.durationMs)}</span>
                    )}
                  </div>
                  <div className="e2e-stage-tab-sub">
                    {stage.summary || (stage.status === 'skip' ? '已跳过' : '未执行')}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 后续快捷操作 */}
          <div className="e2e-finish-section">
            <div className="e2e-finish-section-head">
              <h3>后续操作</h3>
            </div>
            <div className="e2e-finish-actions">
              <button
                type="button"
                className="e2e-action-card"
                onClick={() => {
                  setMonitorTab('traces');
                  setView('monitor');
                  void loadTraces(inspectedRun.id);
                }}
              >
                <div className="e2e-action-card-icon is-cyan">
                  <ApiOutlined />
                </div>
                <div className="e2e-action-card-body">
                  <strong>接口明细 ({inspectedRun.traceCount ?? 0})</strong>
                </div>
                <RightOutlined className="e2e-action-card-arrow" />
              </button>

              {inspectedRun.env === 'test' && (
                <button
                  type="button"
                  className="e2e-action-card"
                  onClick={() => onNavigate('birth-complete')}
                >
                  <div className="e2e-action-card-icon is-green">
                    <ThunderboltOutlined />
                  </div>
                  <div className="e2e-action-card-body">
                    <strong>模拟办结</strong>
                  </div>
                  <RightOutlined className="e2e-action-card-arrow" />
                </button>
              )}

              <button
                type="button"
                className="e2e-action-card"
                onClick={() => onNavigate('cases')}
              >
                <div className="e2e-action-card-icon is-blue">
                  <FileSearchOutlined />
                </div>
                <div className="e2e-action-card-body">
                  <strong>查办件</strong>
                </div>
                <RightOutlined className="e2e-action-card-arrow" />
              </button>

              <button
                type="button"
                className="e2e-action-card"
                onClick={() => onNavigate('birth-compare')}
              >
                <div className="e2e-action-card-icon is-purple">
                  <DiffOutlined />
                </div>
                <div className="e2e-action-card-body">
                  <strong>办件比对</strong>
                </div>
                <RightOutlined className="e2e-action-card-arrow" />
              </button>

              {inspectedRun.env === 'test' && (
                <button
                  type="button"
                  className="e2e-action-card"
                  disabled={resetBusy}
                  onClick={() => void triggerReset(inspectedRun.env, inspectedRun.pairId || selectedPairId)}
                >
                  <div className="e2e-action-card-icon is-amber">
                    {resetBusy ? <LoadingOutlined /> : <ReloadOutlined />}
                  </div>
                  <div className="e2e-action-card-body">
                    <strong>撤件重置</strong>
                  </div>
                  <RightOutlined className="e2e-action-card-arrow" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 生产环境二次确认弹窗 */}
      <Modal
        title={
          <Space>
            <WarningOutlined style={{ color: '#d46b08' }} />
            <span>确认切换至生产环境？</span>
          </Space>
        }
        open={prodConfirmOpen}
        okText="确认切换生产环境"
        cancelText="保持测试环境"
        okButtonProps={{ danger: true }}
        onOk={() => {
          setEnv('production');
          setProdConfirmOpen(false);
          message.warning('已切换至生产环境，安全护栏已自动启用');
        }}
        onCancel={() => setProdConfirmOpen(false)}
      >
        <ul className="e2e-prod-confirm-list">
          <li>禁止撤件（<code className="mono">deleteBron</code> 已硬拦截）</li>
          <li>默认演练止步（命中首个保存即停止）</li>
          <li>仅使用授权验证账号，避免影响真实办件</li>
        </ul>
      </Modal>

      {/* 系统配置 Drawer */}
      <Drawer
        title="系统配置"
        open={configOpen}
        width={520}
        onClose={() => setConfigOpen(false)}
        extra={
          <Button type="primary" onClick={() => void saveConfigDrawer()}>
            保存配置
          </Button>
        }
      >
        <Form form={configForm} layout="vertical" size="middle">
          <Divider titlePlacement="left" style={{ marginTop: 0 }}>材料上传图片</Divider>
          <input
            ref={materialFileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            style={{ display: 'none' }}
            onChange={e => void handleMaterialImageSelect(e)}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            {config?.materialImagePath ? (
              <img
                src={`/api/birth-e2e/material-image?v=${materialImgVer}`}
                alt="材料上传图片预览"
                style={{
                  width: 56,
                  height: 56,
                  objectFit: 'cover',
                  borderRadius: 8,
                  border: '1px solid #e5e7eb',
                  background: '#f8fafc',
                }}
              />
            ) : (
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: 8,
                  border: '1px dashed #d1d5db',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 11,
                  color: '#868e9c',
                }}
              >
                未配置
              </div>
            )}
            <Space orientation="vertical" size={4}>
              <Space size={8}>
                <Button
                  size="small"
                  icon={<UploadOutlined aria-hidden />}
                  loading={materialImgBusy}
                  onClick={() => materialFileInputRef.current?.click()}
                >
                  {config?.materialImagePath ? '更换图片' : '上传图片'}
                </Button>
                {config?.materialImagePath && (
                  <Button
                    size="small"
                    danger
                    loading={materialImgBusy}
                    onClick={() => void handleClearMaterialImage()}
                  >
                    清除
                  </Button>
                )}
              </Space>
              <span className="muted" style={{ fontSize: 12 }}>
                支持 JPG / PNG / WebP（8MB 以内），用于材料上传步骤
              </span>
            </Space>
          </div>
          <Form.Item name="materialImagePath" label="本地图片路径">
            <Input placeholder="上传图片后自动填充，也可手动填写本机绝对路径" allowClear />
          </Form.Item>

          <Divider titlePlacement="left">浏览器与安全开关</Divider>
          <Form.Item name="engineDir" label="Chrome / Edge 路径">
            <Input placeholder="留空自动探测本机浏览器" allowClear />
          </Form.Item>

          <div className="e2e-switch-list">
            <Form.Item name="autoResetInTest" label="测试环境运行前自动静默撤件 (deleteBron)" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="headed" label="有头浏览器观察 (--headed)" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="pauseOnFail" label="失败暂停保留浏览器现场 (--pause-on-fail)" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="sendMail" label="完成后发送邮件报告 (--mail)" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="allowProdSubmit" label="允许生产环境真实提交 saveBornData（高风险）" valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>

          <Divider titlePlacement="left">测试环境维护工具</Divider>
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Button
              icon={<ThunderboltOutlined aria-hidden />}
              disabled={env === 'production' || !selectedPair}
              loading={resetBusy}
              onClick={() => void triggerReset(env, selectedPairId)}
            >
              手动触发撤件重置 (deleteBron)
            </Button>
            <span className="muted" style={{ fontSize: 12 }}>
              {env === 'production'
                ? '当前为生产环境，撤件接口已被安全护栏禁用。'
                : selectedPair
                  ? `将清理母亲「${selectedPair.motherName}」在测试环境的在办婴儿数据。`
                  : '请先在主界面选择一个验证账号。'}
            </span>
          </Space>
        </Form>
      </Drawer>

      {/* 验证账号与表单预填数据 Modal */}
      <BirthE2ePairModal
        open={pairModalOpen}
        pairs={pairs}
        accounts={accounts}
        editingPair={editingPair}
        saving={pairSaving}
        onSelectEdit={pair => setEditingPair(pair)}
        onStartNew={() => setEditingPair(null)}
        onSave={handleSavePair}
        onRemove={handleRemovePair}
        onClose={() => setPairModalOpen(false)}
      />
    </>
  );
}

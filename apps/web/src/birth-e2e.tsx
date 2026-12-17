import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AimOutlined,
  ArrowLeftOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  DiffOutlined,
  EditOutlined,
  EyeOutlined,
  FileSearchOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SafetyOutlined,
  SettingOutlined,
  StopOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  Alert,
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
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type {
  BirthE2eBootstrap,
  BirthE2eConfig,
  BirthE2eMode,
  BirthE2ePair,
  BirthE2ePairInput,
  BirthE2eResetResult,
  BirthE2eRun,
  BirthE2eStage,
  BirthE2eSubStep,
  BirthE2eStepStatus,
  LoginAccount,
  LoginEnv,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

type PageView = 'setup' | 'monitor' | 'finish';

const MODE_LABELS: Record<BirthE2eMode, string> = {
  ui: '全流程模拟',
  fast: '极速造件',
  sign: '仅父亲签章',
};

const MODE_COLORS: Record<BirthE2eMode, string> = {
  ui: 'purple',
  fast: 'blue',
  sign: 'cyan',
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
  return lastDone?.key || run.stages[0]?.key || 'precheck';
}

function findFailedContext(run: BirthE2eRun): { stage: BirthE2eStage | null; step: BirthE2eSubStep | null } {
  for (const stage of run.stages) {
    const failedStep = stage.steps.find(s => s.status === 'fail');
    if (failedStep) return { stage, step: failedStep };
  }
  const failedStage = run.stages.find(s => s.status === 'fail') || null;
  return { stage: failedStage, step: null };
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
  const [env, setEnv] = useState<LoginEnv>('test');
  const [mode, setMode] = useState<BirthE2eMode>('ui');
  const [pairs, setPairs] = useState<BirthE2ePair[]>([]);
  const [selectedPairId, setSelectedPairId] = useState<string>('');
  const [config, setConfig] = useState<BirthE2eConfig | null>(null);
  const [runs, setRuns] = useState<BirthE2eRun[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const [inspectedRun, setInspectedRun] = useState<BirthE2eRun | null>(null);
  const [selectedStageKey, setSelectedStageKey] = useState<BirthE2eStage['key']>('precheck');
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
  const [resetBusy, setResetBusy] = useState(false);

  const [configForm] = Form.useForm<BirthE2eConfig>();
  const [pairForm] = Form.useForm<BirthE2ePairInput>();
  const eventSourceRef = useRef<EventSource | null>(null);
  const autoJumpToFinishRef = useRef<string | null>(null);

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

  // Subscribe to active/inspected run updates over SSE (replaces 400ms polling)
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

  // Auto-follow the active / failed stage unless user clicked a specific stage manually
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

  const hasOverrides = useMemo(() => {
    if (!config) return false;
    return Object.values(config.overrides || {}).some(v => String(v || '').trim().length > 0);
  }, [config]);

  async function startRun(params?: { env: LoginEnv; mode: BirthE2eMode; pairId: string }) {
    const targetEnv = params?.env ?? env;
    const targetMode = params?.mode ?? mode;
    const targetPairId = params?.pairId ?? selectedPairId;

    if (!targetPairId) {
      message.warning('请先创建并选择一个测试账号对');
      setPairModalOpen(true);
      return;
    }
    setBusyAction(true);
    setError('');
    try {
      const run = await api<BirthE2eRun>('/birth-e2e/start', {
        env: targetEnv,
        mode: targetMode,
        pairId: targetPairId,
      });
      setRuns(old => [run, ...old.filter(r => r.id !== run.id)]);
      setActiveRunId(run.id);
      setInspectedRunId(run.id);
      setInspectedRun(run);
      setSelectedStageKey(pickFocusStageKey(run));
      setManualStagePinned(false);
      setAutoFollowNode(true);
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
      message.warning('请先选择一个测试账号对');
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

  async function openRunDetail(run: BirthE2eRun, preferredView?: PageView) {
    setInspectedRunId(run.id);
    setInspectedRun(run);
    setSelectedStageKey(pickFocusStageKey(run));
    setManualStagePinned(false);
    setAutoFollowNode(true);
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
  }

  async function deleteRun(id: string) {
    try {
      await api(`/birth-e2e/runs/${id}`, undefined, { method: 'DELETE' });
      setRuns(old => old.filter(r => r.id !== id));
      if (inspectedRunId === id) {
        setInspectedRunId(null);
        setInspectedRun(null);
        setView('setup');
      }
      message.success('已删除该条测试记录');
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
      const saved = await api<BirthE2eConfig>('/birth-e2e/config', values);
      setConfig(saved);
      setConfigOpen(false);
      message.success('高级配置已保存');
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(errorMessage(err));
    }
  }

  function openNewPairForm() {
    setEditingPair(null);
    pairForm.resetFields();
    pairForm.setFieldsValue({
      name: '',
      regionTag: '',
      motherName: '',
      motherUserId: '',
      motherIdCard: '',
      motherPhone: '',
      fatherName: '',
      fatherUserId: '',
      fatherIdCard: '',
      fatherPhone: '',
    });
  }

  function openEditPairForm(pair: BirthE2ePair) {
    setEditingPair(pair);
    pairForm.setFieldsValue(pair);
  }

  async function savePair() {
    try {
      const values = await pairForm.validateFields();
      const saved = editingPair
        ? await api<BirthE2ePair>(`/birth-e2e/pairs/${editingPair.id}`, values, { method: 'PUT' })
        : await api<BirthE2ePair>('/birth-e2e/pairs', values);
      setPairs(old => (editingPair ? old.map(p => (p.id === saved.id ? saved : p)) : [saved, ...old]));
      setSelectedPairId(saved.id);
      openNewPairForm();
      message.success(editingPair ? '账号对已更新' : '账号对已添加');
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(errorMessage(err));
    }
  }

  async function removePair(id: string) {
    try {
      await api(`/birth-e2e/pairs/${id}`, undefined, { method: 'DELETE' });
      setPairs(old => {
        const next = old.filter(p => p.id !== id);
        if (selectedPairId === id) setSelectedPairId(next[0]?.id || '');
        return next;
      });
      if (editingPair?.id === id) openNewPairForm();
      message.success('已删除账号对');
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

  // Keep the active/failed node centered in the viewport whenever it changes
  useEffect(() => {
    if (view !== 'monitor' || !autoFollowNode || !inspectedRun || !focusedStage || !activeFocusStep) return;
    const rafId = window.requestAnimationFrame(() => {
      scrollActiveNodeToCenter('smooth');
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    view,
    autoFollowNode,
    inspectedRun?.id,
    focusedStage?.key,
    activeFocusStep?.id,
    activeFocusStep?.status,
  ]);

  const showPhonePreview = Boolean(inspectedRun && (inspectedRun.mode !== 'fast' || Boolean(inspectedRun.frameSeq)));

  const failedCtx = useMemo(() => (inspectedRun ? findFailedContext(inspectedRun) : { stage: null, step: null }), [inspectedRun]);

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

      {/* ================= 页面 1：配置选择页 ================= */}
      {view === 'setup' && (
        <>
          <div className="page-title">
            <div>
              <h1>全流程测试</h1>
              <p>选择目标环境、执行方式与测试账号对，点击开始进入执行监控</p>
            </div>
            <Space size={8}>
              {isRunning && inspectedRun && (
                <Button
                  type="primary"
                  ghost
                  icon={<LoadingOutlined />}
                  onClick={() => setView('monitor')}
                >
                  查看正在进行的测试
                </Button>
              )}
              <Tooltip title="高级配置与字段覆写">
                <Button
                  icon={<SettingOutlined aria-hidden />}
                  aria-label="高级配置"
                  onClick={openConfigDrawer}
                >
                  高级配置
                </Button>
              </Tooltip>
            </Space>
          </div>

          <div className="e2e-setup-card">
            <div className="e2e-setup-grid">
              <div className="e2e-field-block">
                <span className="e2e-field-label">目标环境</span>
                <Segmented
                  className="env-segmented"
                  value={env}
                  disabled={isRunning}
                  onChange={value => setEnv(value as LoginEnv)}
                  options={[
                    { label: '测试环境', value: 'test' },
                    { label: '生产环境', value: 'production' },
                  ]}
                />
              </div>

              <div className="e2e-field-block">
                <span className="e2e-field-label">执行方式</span>
                <Segmented
                  value={mode}
                  disabled={isRunning}
                  onChange={v => setMode(v as BirthE2eMode)}
                  options={[
                    { label: '全流程模拟', value: 'ui' },
                    { label: '极速造件', value: 'fast' },
                    { label: '仅父亲签章', value: 'sign' },
                  ]}
                />
              </div>
            </div>

            <div className="e2e-launch-row" style={{ marginTop: 16 }}>
              <div className="e2e-field-pair">
                <span className="e2e-field-label">测试账号对</span>
                <Space.Compact style={{ width: '100%' }}>
                  <Select
                    style={{ flex: 1, minWidth: 260 }}
                    size="large"
                    placeholder="请选择夫妻测试账号对"
                    value={selectedPairId || undefined}
                    disabled={isRunning}
                    onChange={setSelectedPairId}
                    notFoundContent="暂无账号对，请点击右侧「管理」添加"
                    options={pairs.map(p => ({
                      value: p.id,
                      label: (
                        <span className="e2e-pair-option">
                          <strong>{p.name}</strong>
                          <span className="muted">
                            母:{p.motherName} · 父:{p.fatherName}
                          </span>
                          {p.regionTag && <Tag style={{ marginInlineStart: 4 }}>{p.regionTag}</Tag>}
                        </span>
                      ),
                    }))}
                  />
                  <Button
                    size="large"
                    icon={<TeamOutlined aria-hidden />}
                    disabled={isRunning}
                    onClick={() => {
                      openNewPairForm();
                      setPairModalOpen(true);
                    }}
                  >
                    管理
                  </Button>
                </Space.Compact>
              </div>

              <div className="e2e-field-action">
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

            <div className="e2e-guardrail-bar">
              <SafetyOutlined style={{ color: env === 'production' ? '#b25000' : '#007aff' }} />
              {env === 'production' ? (
                <span>
                  <strong>生产安全护栏</strong>：已禁止撤件 (deleteBron)，全流程模拟强制 <code className="mono">--trim</code> 命中首个保存接口即止步
                </span>
              ) : (
                <span>
                  测试环境默认静默前置自检与清理在办数据 · 父母三要素与填表模板已预填
                  {hasOverrides && <Tag color="blue" style={{ marginLeft: 8 }}>已启用字段覆写</Tag>}
                </span>
              )}
            </div>
          </div>

          <Section
            title={
              <Space>
                <span>近期测试记录</span>
                <span className="muted">共 {runs.length} 条</span>
              </Space>
            }
            extra={
              <Button size="small" icon={<ReloadOutlined aria-hidden />} loading={loading} onClick={() => void loadBootstrap()}>
                刷新
              </Button>
            }
          >
            <Table
              size="small"
              rowKey="id"
              loading={loading}
              dataSource={runs}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="还没有全流程测试记录，选择上方账号对后点击「开始测试」即可发起"
                  />
                ),
              }}
              columns={[
                {
                  title: '开始时间',
                  dataIndex: 'startedAt',
                  width: 140,
                  render: (ts: number) => <span className="mono">{formatTime(ts)}</span>,
                },
                {
                  title: '环境',
                  dataIndex: 'env',
                  width: 78,
                  render: (e: LoginEnv) => <Tag color={e === 'production' ? 'green' : 'blue'}>{e === 'production' ? '生产' : '测试'}</Tag>,
                },
                {
                  title: '方式',
                  dataIndex: 'mode',
                  width: 112,
                  render: (m: BirthE2eMode) => <Tag color={MODE_COLORS[m]}>{MODE_LABELS[m]}</Tag>,
                },
                {
                  title: '测试账号对',
                  dataIndex: 'pairName',
                  width: 170,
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
                  width: 200,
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
                  width: 76,
                  render: (ms?: number) => <span className="mono muted">{formatDuration(ms)}</span>,
                },
                {
                  title: '操作',
                  width: 160,
                  render: (_, row: BirthE2eRun) => (
                    <Space size={4}>
                      <Button type="link" size="small" onClick={() => void openRunDetail(row)}>
                        {row.status === 'running' ? '查看监控' : '结果页'}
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
          </Section>
        </>
      )}

      {/* ================= 页面 2：纯净执行监控页 ================= */}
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
                <Button
                  size="small"
                  type="text"
                  onClick={() => setView('setup')}
                >
                  配置页
                </Button>
              )}
            </Space>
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
                <Button
                  type="primary"
                  size="small"
                  onClick={() => setView('finish')}
                >
                  查看结束汇总
                </Button>
              )}
            </Space>
          </div>

          <div className={`e2e-workspace-grid ${showPhonePreview ? '' : 'is-single'}`}>
            <div className="e2e-left-col">
              {/* 顶部 4 阶段节点条 */}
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

              {/* 当前聚焦阶段垂直子节点流（当前执行节点始终居中可见） */}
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

            {/* 右侧：CDP 实时投屏 + 可点击接管 */}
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
                icon={<EyeOutlined aria-hidden />}
                onClick={() => {
                  setSelectedStageKey(pickFocusStageKey(inspectedRun));
                  setManualStagePinned(false);
                  setAutoFollowNode(true);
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
                    mode: inspectedRun.mode,
                    pairId: inspectedRun.pairId || selectedPairId,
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
                <span>{MODE_LABELS[inspectedRun.mode]}</span>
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
                      loading={probeBusy}
                      onClick={() => void handleCopyDomProbe(inspectedRun.id)}
                    >
                      复制表单 DOM
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<EyeOutlined aria-hidden />}
                      onClick={() => {
                        setSelectedStageKey(pickFocusStageKey(inspectedRun));
                        setManualStagePinned(false);
                        setAutoFollowNode(true);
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
                ghost
                icon={<CopyOutlined aria-hidden />}
                onClick={() => copyText(inspectedRun.applyNo, '办件编码')}
              >
                复制办件编码
              </Button>
            </section>
          )}

          {/* 4 阶段耗时总览（点击可直达对应阶段明细） */}
          <div className="e2e-finish-section">
            <div className="e2e-finish-section-head">
              <h3>阶段执行总览</h3>
              <span className="muted">点击任意阶段可查看详细节点记录</span>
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

          {/* 后续快捷操作（直接跳转，不自动携带 applyNo） */}
          <div className="e2e-finish-section">
            <div className="e2e-finish-section-head">
              <h3>后续操作</h3>
            </div>
            <div className="e2e-finish-actions">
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
                    <span>前往模拟办结页推进联办审批</span>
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
                  <span>前往办件库查询详情与材料</span>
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
                  <span>与其他办件核对字段及材料差异</span>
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
                    <span>清理测试环境在办数据以便下轮复测</span>
                  </div>
                  <RightOutlined className="e2e-action-card-arrow" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 高级配置 Drawer */}
      <Drawer
        title="高级配置与字段覆写"
        open={configOpen}
        width={540}
        onClose={() => setConfigOpen(false)}
        extra={
          <Button type="primary" onClick={() => void saveConfigDrawer()}>
            保存配置
          </Button>
        }
      >
        <Form form={configForm} layout="vertical" size="middle">
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            title="父母姓名、身份证、手机号会自动随所选「测试账号对」联动替换；下方业务字段留空时全部沿用预填模板。"
          />

          <Divider titlePlacement="left" style={{ marginTop: 4 }}>常用填表字段按需覆写</Divider>
          <div className="e2e-form-grid">
            <Form.Item name={['overrides', 'babyName']} label="新生儿姓名 (XSEXM)">
              <Input placeholder="留空沿用模板默认" allowClear />
            </Form.Item>
            <Form.Item name={['overrides', 'syfs']} label="生育方式 (SYFS)">
              <Input placeholder="如：顺产 / 剖宫产（留空默认）" allowClear />
            </Form.Item>
            <Form.Item name={['overrides', 'bankName']} label="医保开户行 (KHH)">
              <Input placeholder="留空沿用模板默认" allowClear />
            </Form.Item>
            <Form.Item name={['overrides', 'bankCardNo']} label="医保银行卡号 (YHZH)">
              <Input placeholder="留空沿用模板默认" allowClear />
            </Form.Item>
            <Form.Item name={['overrides', 'receiverName']} label="物流收件人">
              <Input placeholder="留空沿用模板默认" allowClear />
            </Form.Item>
            <Form.Item name={['overrides', 'receiverPhone']} label="收件手机号">
              <Input placeholder="留空沿用模板默认" allowClear />
            </Form.Item>
          </div>
          <Form.Item name={['overrides', 'receiverAddress']} label="物流收件地址">
            <Input placeholder="留空沿用模板默认" allowClear />
          </Form.Item>
          <Form.Item name={['overrides', 'gjbmPrefix']} label="gjbm 自动唯一前缀">
            <Input placeholder="默认 TESTGJBM001（每次自动拼接时间戳防重）" allowClear />
          </Form.Item>

          <Divider titlePlacement="left">内置模板与本机浏览器（均已默认就绪）</Divider>
          <Form.Item
            name="templatePath"
            label="自定义 saveBornData JSON 模板路径（可选）"
            extra="留空默认使用工作台内置全量模板（139 业务字段 + 62 公共字段）；如需覆盖可填写本地 JSON 路径。"
          >
            <Input placeholder="留空使用内置模板" allowClear />
          </Form.Item>
          <Form.Item name="templateJson" label="或直接粘贴覆盖 JSON 模板（可选）">
            <Input.TextArea rows={3} placeholder="留空使用内置模板" className="mono" />
          </Form.Item>
          <Form.Item
            name="engineDir"
            label="本机 Chrome / Edge 可执行路径（可选）"
            extra="留空自动探测本机 Google Chrome / Microsoft Edge；无需安装任何外部依赖或脚本。"
          >
            <Input placeholder="留空自动探测 /Applications/Google Chrome.app/..." allowClear />
          </Form.Item>
          <Form.Item name="recordingName" label="UI 录制流名称">
            <Input placeholder="mother_apply_v1" allowClear />
          </Form.Item>

          <Divider titlePlacement="left">调试与安全选项</Divider>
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
                  : '请先在主界面选择一个测试账号对。'}
            </span>
          </Space>
        </Form>
      </Drawer>

      {/* 测试账号对管理 Modal */}
      <Modal
        title="测试账号对管理"
        open={pairModalOpen}
        width={820}
        footer={null}
        onCancel={() => setPairModalOpen(false)}
        destroyOnHidden
      >
        <div className="e2e-pair-modal-grid">
          <div className="e2e-pair-list">
            <div className="e2e-pair-list-head">
              <strong>已保存账号对 ({pairs.length})</strong>
              <Button size="small" type="link" icon={<PlusOutlined />} onClick={openNewPairForm}>
                新建
              </Button>
            </div>
            {pairs.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无账号对" />
            ) : (
              pairs.map(item => (
                <div
                  key={item.id}
                  className={`e2e-pair-item ${editingPair?.id === item.id ? 'is-active' : ''}`}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{item.name}</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      母：{item.motherName} · 父：{item.fatherName}
                    </div>
                  </div>
                  <Space size={2}>
                    <Button type="text" size="small" icon={<EditOutlined />} onClick={() => openEditPairForm(item)} />
                    <Popconfirm title="确认删除该账号对？" onConfirm={() => void removePair(item.id)}>
                      <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                </div>
              ))
            )}
          </div>

          <div className="e2e-pair-form-wrap">
            <div style={{ fontWeight: 600, marginBottom: 10 }}>
              {editingPair ? `编辑：${editingPair.name}` : '新建夫妻测试账号对'}
            </div>
            <Form form={pairForm} layout="vertical" size="small">
              <div className="e2e-form-grid">
                <Form.Item name="name" label="账号对名称" rules={[{ required: true, message: '请填写名称' }]}>
                  <Input placeholder="如：浦东双上海户籍测试对" />
                </Form.Item>
                <Form.Item name="regionTag" label="户籍/区县标签">
                  <Input placeholder="如：浦东新区" />
                </Form.Item>
              </div>

              {accounts.length > 0 && (
                <div className="e2e-form-grid">
                  <Form.Item label="从快捷登录导入母亲">
                    <Select
                      placeholder="选择已有账号自动填入"
                      allowClear
                      showSearch={{ optionFilterProp: 'label' }}
                      onChange={id => {
                        const acc = accounts.find(a => a.id === id);
                        if (acc) pairForm.setFieldsValue({ motherName: cleanAccountName(acc.name), motherUserId: acc.userId });
                      }}
                      options={accounts.map(a => ({ value: a.id, label: `${a.name} · ${a.userId}` }))}
                    />
                  </Form.Item>
                  <Form.Item label="从快捷登录导入父亲">
                    <Select
                      placeholder="选择已有账号自动填入"
                      allowClear
                      showSearch={{ optionFilterProp: 'label' }}
                      onChange={id => {
                        const acc = accounts.find(a => a.id === id);
                        if (acc) pairForm.setFieldsValue({ fatherName: cleanAccountName(acc.name), fatherUserId: acc.userId });
                      }}
                      options={accounts.map(a => ({ value: a.id, label: `${a.name} · ${a.userId}` }))}
                    />
                  </Form.Item>
                </div>
              )}

              <div className="e2e-form-grid">
                <Form.Item name="motherName" label="母亲姓名" rules={[{ required: true, message: '请填写母亲姓名' }]}>
                  <Input />
                </Form.Item>
                <Form.Item name="motherUserId" label="母亲 userId" rules={[{ required: true, message: '请填写母亲 userId' }]}>
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="motherIdCard" label="母亲身份证号">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="motherPhone" label="母亲手机号">
                  <Input className="mono" />
                </Form.Item>
              </div>

              <div className="e2e-form-grid">
                <Form.Item name="fatherName" label="父亲姓名" rules={[{ required: true, message: '请填写父亲姓名' }]}>
                  <Input />
                </Form.Item>
                <Form.Item name="fatherUserId" label="父亲 userId">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="fatherIdCard" label="父亲身份证号（极速造件必填）">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="fatherPhone" label="父亲手机号（极速造件必填）">
                  <Input className="mono" />
                </Form.Item>
              </div>

              <Space>
                <Button type="primary" onClick={() => void savePair()}>
                  {editingPair ? '保存修改' : '添加账号对'}
                </Button>
                {editingPair && <Button onClick={openNewPairForm}>取消编辑</Button>}
              </Space>
            </Form>
          </div>
        </div>
      </Modal>
    </>
  );
}

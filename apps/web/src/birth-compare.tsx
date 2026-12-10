import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftOutlined, DeleteOutlined, DiffOutlined, FileTextOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, AutoComplete, Badge, Button, Empty, Form, Input, Modal, Segmented, Select, Space, Spin, Table, Tabs, Tag } from 'antd';
import { prefilterDiffField, type AiCompareFullResult, type AiCompareItemResult, type BirthCompareApplyItem, type BirthCompareCaseResult, type DataRecord, type LoginAccount, type LoginEnv } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';
import {
  BASE_INFO_FIELD_MAP,
  FIELD_DATA_MAP,
  ITEM_CODE_ORDER,
  ITEM_NAME_MAP,
  MAIN_FIELD_MAP,
} from './birth-compare-fields.ts';

const ITEM_CODE_ALIAS: Record<string, string> = {
  '3120W4175000CS': '3120W4175000',
  '312036025000': '11310000MB2F30661Y231203608300001',
  '11310000MB2F30661Y231203607600002': '11310000MB2F30661Y231203608300001',
  '11310000MB2F30661Y231203606800002': '11310000MB2F30661Y231203608300001',
};

export function normalizeItemCode(code: string): string {
  return ITEM_CODE_ALIAS[code] || code;
}

const MAIN_IGNORED_COMPARE_KEYS = new Set(['insertTime', 'commitFlag', 'commitTime']);
const BASE_INFO_IGNORED_COMPARE_KEYS = new Set([
  'status',
  'insertTime',
  'commitFlag',
  'commitTime',
  'updateTime',
  'refusalCause',
  'changFlag',
]);

type LoadedCase = BirthCompareCaseResult & { localId: string };
type BornItem = {
  itemCode: string;
  baseInfo?: DataRecord | null;
  fieldData?: DataRecord | null;
  materialList?: DataRecord[] | null;
};

type FieldDef = { key: string; label: string; isJson?: boolean };

function displayVal(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function getItems(caseData: DataRecord): BornItem[] {
  return Array.isArray(caseData.items) ? (caseData.items as BornItem[]) : [];
}

function getMain(caseData: DataRecord): DataRecord {
  return caseData.main && typeof caseData.main === 'object' && !Array.isArray(caseData.main)
    ? (caseData.main as DataRecord)
    : {};
}

function JsonDiffModal({
  open,
  title,
  leftRaw,
  rightRaw,
  onClose,
}: {
  open: boolean;
  title: string;
  leftRaw: unknown;
  rightRaw: unknown;
  onClose: () => void;
}) {
  const rows = useMemo(() => {
    const parseObj = (val: unknown): Record<string, unknown> => {
      if (val && typeof val === 'object' && !Array.isArray(val)) return val as Record<string, unknown>;
      if (typeof val === 'string' && val.trim()) {
        try {
          const parsed = JSON.parse(val);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
          return { value: parsed };
        } catch {
          return { raw: val };
        }
      }
      return {};
    };
    const leftObj = parseObj(leftRaw);
    const rightObj = parseObj(rightRaw);
    const keys = [...new Set([...Object.keys(leftObj), ...Object.keys(rightObj)])];
    return keys.map(key => {
      const left = displayVal(leftObj[key]);
      const right = displayVal(rightObj[key]);
      if (left === right) return { key, left, right, level: 'normal' as const, reason: '' };
      const judged = prefilterDiffField({ scopeKey: 'json', key, label: key, left, right });
      if (!judged) return { key, left, right, level: 'warning' as const, reason: '格式或口径需人工核对' };
      return { key, left, right, level: judged.level, reason: judged.reason };
    });
  }, [leftRaw, rightRaw]);

  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const visibleRows = onlyAbnormal ? rows.filter(r => r.level !== 'normal') : rows;

  return (
    <Modal
      title={
        <Space wrap>
          <span>{title}</span>
          <Segmented
            size="small"
            value={onlyAbnormal ? 'abnormal' : 'all'}
            onChange={v => setOnlyAbnormal(v === 'abnormal')}
            options={[
              { label: `全部（${rows.length}）`, value: 'all' },
              { label: `仅看异常（${rows.filter(r => r.level !== 'normal').length}）`, value: 'abnormal' },
            ]}
          />
        </Space>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={920}
      destroyOnHidden
    >
      {visibleRows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={onlyAbnormal ? '未发现异常字段' : '两侧均无数据'} />
      ) : (
        <Table
          size="small"
          bordered
          pagination={false}
          rowKey="key"
          dataSource={visibleRows}
          rowClassName={row => (row.level === 'abnormal' ? 'compare-abnormal-row' : row.level === 'warning' ? 'compare-diff-row' : '')}
          scroll={{ x: 760, y: 520 }}
          columns={[
            {
              title: '字段名',
              dataIndex: 'key',
              width: 240,
              render: (v, row) => (
                <div>
                  <span className="mono">{v}</span>
                  {row.level === 'abnormal' && <Tag color="red" style={{ marginLeft: 6, fontSize: 10 }}>异常</Tag>}
                  {row.level === 'warning' && <Tag color="orange" style={{ marginLeft: 6, fontSize: 10 }}>需核对</Tag>}
                  {row.level !== 'normal' && row.reason && <div className="compare-ai-reason">{row.reason}</div>}
                </div>
              ),
            },
            { title: '左办件值', dataIndex: 'left', render: v => <span className="compare-cell-val">{v}</span> },
            { title: '右办件值', dataIndex: 'right', render: v => <span className="compare-cell-val">{v}</span> },
          ]}
        />
      )}
    </Modal>
  );
}

type FilterMode = 'all' | 'diff' | 'ai-abnormal';

function buildFieldRows(
  fields: FieldDef[],
  leftData: DataRecord | null | undefined,
  rightData: DataRecord | null | undefined,
  ignoredKeys?: Set<string>,
) {
  const known = new Set(fields.map(f => f.key));
  const extraKeys = [...new Set([...Object.keys(leftData || {}), ...Object.keys(rightData || {})])].filter(
    k => !known.has(k) && k !== 'uuid',
  );
  const allFields: FieldDef[] = [...fields, ...extraKeys.map(k => ({ key: k, label: k }))];
  return allFields.map(f => {
    const leftRaw = leftData?.[f.key];
    const rightRaw = rightData?.[f.key];
    const left = displayVal(leftRaw);
    const right = displayVal(rightRaw);
    const ignored = Boolean(ignoredKeys?.has(f.key));
    return {
      key: f.key,
      label: f.label,
      isJson: !!f.isJson,
      leftRaw,
      rightRaw,
      left,
      right,
      ignored,
      diff: ignored ? false : left !== right,
    };
  });
}

function DiffTable({
  fields,
  leftData,
  rightData,
  filterMode,
  aiMap,
  keyPrefix = '',
  ignoredKeys,
  onOpenJson,
}: {
  fields: FieldDef[];
  leftData: DataRecord | null | undefined;
  rightData: DataRecord | null | undefined;
  filterMode: FilterMode;
  aiMap?: Record<string, AiCompareItemResult>;
  keyPrefix?: string;
  ignoredKeys?: Set<string>;
  onOpenJson: (title: string, left: unknown, right: unknown) => void;
}) {
  const rows = useMemo(() => {
    const mapped = buildFieldRows(fields, leftData, rightData, ignoredKeys).map(row => ({
      ...row,
      ai: row.ignored ? undefined : aiMap?.[keyPrefix + row.key],
    }));
    if (filterMode === 'diff') return mapped.filter(row => row.diff);
    if (filterMode === 'ai-abnormal') return mapped.filter(row => row.ai && (row.ai.level === 'abnormal' || row.ai.level === 'warning'));
    return mapped;
  }, [fields, leftData, rightData, filterMode, aiMap, keyPrefix, ignoredKeys]);

  return (
    <Table
      size="small"
      bordered
      pagination={false}
      rowKey="key"
      dataSource={rows}
      rowClassName={row => {
        if (row.ai?.level === 'abnormal') return 'compare-abnormal-row';
        if (row.ai?.level === 'warning') return 'compare-diff-row';
        if (row.ai?.level === 'normal') return '';
        return row.diff ? 'compare-diff-row' : '';
      }}
      locale={{
        emptyText:
          filterMode === 'ai-abnormal'
            ? 'AI 未发现异常或需核对字段'
            : filterMode === 'diff'
              ? '当前视图没有差异字段'
              : '暂无字段数据',
      }}
      scroll={{ x: 760 }}
      columns={[
        {
          title: '字段名',
          dataIndex: 'label',
          width: 250,
          render: (label, row) => (
            <div>
              <span title={row.key} style={{ fontWeight: 500 }}>
                {label}
              </span>
              {row.ai ? (
                row.ai.level === 'abnormal' ? (
                  <Tag color="red" style={{ marginLeft: 6, fontSize: 10 }}>异常</Tag>
                ) : row.ai.level === 'warning' ? (
                  <Tag color="orange" style={{ marginLeft: 6, fontSize: 10 }}>需核对</Tag>
                ) : null
              ) : row.diff ? (
                <Tag color="orange" style={{ marginLeft: 6, fontSize: 10 }}>差异</Tag>
              ) : null}
              {row.ai && (row.ai.level === 'abnormal' || row.ai.level === 'warning') && row.ai.source === 'ai' && (
                <Tag bordered={false} color="purple" style={{ marginLeft: 4, fontSize: 10 }}>AI</Tag>
              )}
              {row.ai && row.ai.level !== 'normal' && row.ai.reason && (
                <div className="compare-ai-reason">{row.ai.reason}</div>
              )}
            </div>
          ),
        },
        {
          title: '左办件值',
          render: (_, row) =>
            row.isJson ? (
              row.leftRaw != null || row.rightRaw != null ? (
                <Button size="small" type="link" onClick={() => onOpenJson(`${row.label}（${row.key}）JSON 对比`, row.leftRaw, row.rightRaw)}>
                  查看 JSON 对比
                </Button>
              ) : (
                <span className="muted">—</span>
              )
            ) : (
              <span className="compare-cell-val">{row.left}</span>
            ),
        },
        {
          title: '右办件值',
          render: (_, row) =>
            row.isJson ? (
              row.leftRaw != null || row.rightRaw != null ? (
                <span className="muted">{row.diff ? '两侧 JSON 存在差异' : '两侧 JSON 一致'}</span>
              ) : (
                <span className="muted">—</span>
              )
            ) : (
              <span className="compare-cell-val">{row.right}</span>
            ),
        },
      ]}
    />
  );
}

export function BirthComparePage({ accounts }: { accounts: LoginAccount[] }) {
  const [cases, setCases] = useState<LoadedCase[]>([]);
  const [leftId, setLeftId] = useState<string>('');
  const [rightId, setRightId] = useState<string>('');

  // 添加办件弹窗
  const [modalOpen, setModalOpen] = useState(false);
  const [accountPick, setAccountPick] = useState<string>(accounts[0]?.id || '__custom__');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form] = Form.useForm<{ env: LoginEnv; applyNo: string; userId: string }>();
  const pending = useRef<AbortController | null>(null);

  // 比对视图状态：idle（卡片选择） | loading（全事项比对中） | ready（展示比对结果）
  const [viewStage, setViewStage] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [selectedNav, setSelectedNav] = useState('main');
  const [activeSubTab, setActiveSubTab] = useState('baseInfo');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [fullResult, setFullResult] = useState<AiCompareFullResult | null>(null);
  const [compareError, setCompareError] = useState('');
  const comparePending = useRef<AbortController | null>(null);
  const [jsonModal, setJsonModal] = useState<{ open: boolean; title: string; left: unknown; right: unknown }>({
    open: false,
    title: '',
    left: null,
    right: null,
  });

  function openAddModal() {
    setError('');
    const defaultAcc = accounts[0];
    const defaultUserId = defaultAcc?.userId || '';
    setAccountPick(defaultAcc ? defaultAcc.id : '__custom__');
    form.resetFields();
    form.setFieldsValue({
      env: 'test',
      applyNo: '',
      userId: defaultUserId,
    });
    setModalOpen(true);
    if (defaultUserId) void loadRemoteApplies('test', defaultUserId, true);
    else setRemoteApplies([]);
  }

  const [refreshingId, setRefreshingId] = useState('');
  const [cachedHistory, setCachedHistory] = useState<BirthCompareCaseResult[]>([]);
  const [remoteApplies, setRemoteApplies] = useState<BirthCompareApplyItem[]>([]);
  const [appliesBusy, setAppliesBusy] = useState(false);
  const appliesPending = useRef<AbortController | null>(null);
  const lastAppliesKey = useRef('');

  async function loadCachedHistory() {
    try {
      setCachedHistory(await api<BirthCompareCaseResult[]>('/birth/compare-cache'));
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadCachedHistory();
    return () => appliesPending.current?.abort();
  }, []);

  async function loadRemoteApplies(env: LoginEnv, userId: string, force = false) {
    const trimmedUserId = userId.trim();
    if (!trimmedUserId) {
      setRemoteApplies([]);
      lastAppliesKey.current = '';
      return;
    }
    const key = `${env}::${trimmedUserId}`;
    if (!force && lastAppliesKey.current === key) return;
    lastAppliesKey.current = key;
    appliesPending.current?.abort();
    const controller = new AbortController();
    appliesPending.current = controller;
    setAppliesBusy(true);
    try {
      const list = await api<BirthCompareApplyItem[]>('/birth/compare-applies', { env, userId: trimmedUserId }, { signal: controller.signal });
      if (!controller.signal.aborted) setRemoteApplies(list);
    } catch {
      if (!controller.signal.aborted) setRemoteApplies([]);
    } finally {
      if (!controller.signal.aborted) setAppliesBusy(false);
    }
  }

  async function fetchAndAddCase(values: { env: LoginEnv; applyNo: string; userId: string }) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const res = await api<BirthCompareCaseResult>('/birth/compare-case', values, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const item: LoadedCase = { ...res, localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
      setCases(old => {
        const next = [...old.slice(0, 1), item];
        if (!leftId || old.length === 0) setLeftId(item.localId);
        else setRightId(item.localId);
        return next;
      });
      setModalOpen(false);
      void loadCachedHistory();
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }



  async function refreshCase(item: LoadedCase) {
    setRefreshingId(item.localId);
    try {
      const res = await api<BirthCompareCaseResult>('/birth/compare-case', {
        env: item.env,
        applyNo: item.applyNo,
        userId: item.userId,
        forceRefresh: true,
      });
      setCases(old => old.map(c => (c.localId === item.localId ? { ...res, localId: item.localId } : c)));
      void loadCachedHistory();
    } catch {
      // keep existing card data on error
    } finally {
      setRefreshingId('');
    }
  }

  async function handleAddCase() {
    try {
      const values = await form.validateFields();
      await fetchAndAddCase(values);
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      setError(errorMessage(err));
    }
  }

  function removeCase(localId: string) {
    setCases(old => {
      const next = old.filter(item => item.localId !== localId);
      if (leftId === localId) setLeftId(next.find(x => x.localId !== rightId)?.localId || '');
      if (rightId === localId) setRightId(next.find(x => x.localId !== leftId)?.localId || '');
      if (next.length < 2) {
        setViewStage('idle');
        setFullResult(null);
      }
      return next;
    });
  }

  const leftCase = cases.find(c => c.localId === leftId) || cases[0] || null;
  const rightCase = cases.find(c => c.localId === rightId && c.localId !== leftCase?.localId) || cases.find(c => c.localId !== leftCase?.localId) || null;

  const navItems = useMemo(() => {
    if (!leftCase || !rightCase) return [];
    const present = new Set<string>();
    const extraCodes: string[] = [];
    for (const c of [leftCase, rightCase]) {
      for (const item of getItems(c.caseData)) {
        const norm = normalizeItemCode(item.itemCode);
        present.add(norm);
        if (!ITEM_CODE_ORDER.includes(norm) && !extraCodes.includes(norm)) extraCodes.push(norm);
      }
    }
    return [
      { key: 'main', label: '主表信息', disabled: false },
      ...[...ITEM_CODE_ORDER, ...extraCodes].map(code => ({
        key: code,
        label: ITEM_NAME_MAP[code] || code,
        disabled: !present.has(code),
      })),
    ];
  }, [leftCase, rightCase]);

  const leftItem = useMemo(() => {
    if (!leftCase || selectedNav === 'main') return null;
    return getItems(leftCase.caseData).find(i => normalizeItemCode(i.itemCode) === selectedNav) || null;
  }, [leftCase, selectedNav]);

  const rightItem = useMemo(() => {
    if (!rightCase || selectedNav === 'main') return null;
    return getItems(rightCase.caseData).find(i => normalizeItemCode(i.itemCode) === selectedNav) || null;
  }, [rightCase, selectedNav]);

  const mainFields = useMemo<FieldDef[]>(
    () => Object.entries(MAIN_FIELD_MAP).map(([key, label]) => ({ key, label })),
    [],
  );

  const baseInfoFields = useMemo<FieldDef[]>(
    () => Object.entries(BASE_INFO_FIELD_MAP).map(([key, label]) => ({ key, label, isJson: key === 'formPrint' })),
    [],
  );

  const fieldDataFields = useMemo<FieldDef[]>(() => {
    if (selectedNav === 'main') return [];
    const map = FIELD_DATA_MAP[selectedNav] || {};
    return Object.entries(map)
      .filter(([key]) => key !== 'uuid')
      .map(([key, label]) => ({ key, label, isJson: key === 'display' }));
  }, [selectedNav]);

  const materialRows = useMemo(() => {
    const leftList = Array.isArray(leftItem?.materialList) ? leftItem.materialList : [];
    const rightList = Array.isArray(rightItem?.materialList) ? rightItem.materialList : [];
    const groupByCode = (list: DataRecord[]) => {
      const map = new Map<string, DataRecord[]>();
      for (const m of list) {
        const code = String(m?.stuffCode || '');
        if (!map.has(code)) map.set(code, []);
        map.get(code)!.push(m);
      }
      return map;
    };
    const fileExt = (name: unknown) => {
      const s = String(name ?? '').trim().toLowerCase();
      const idx = s.lastIndexOf('.');
      return idx > 0 ? s.slice(idx) : '';
    };
    const hasVal = (v: unknown) => {
      const s = displayVal(v);
      return Boolean(s && s !== '—');
    };
    const leftByCode = groupByCode(leftList);
    const rightByCode = groupByCode(rightList);
    const allCodes = [...new Set([...leftByCode.keys(), ...rightByCode.keys()])];
    const rows: {
      key: string;
      stuffCode: string;
      left: DataRecord | null;
      right: DataRecord | null;
      abnormal: boolean;
      reason: string;
    }[] = [];
    for (const code of allCodes) {
      const l = leftByCode.get(code) || [];
      const r = rightByCode.get(code) || [];
      const len = Math.max(l.length, r.length);
      for (let i = 0; i < len; i++) {
        const left = l[i] || null;
        const right = r[i] || null;
        let abnormal = false;
        let reason = '';
        if (!left || !right) {
          abnormal = true;
          reason = !left ? '左办件缺少该材料' : '右办件缺少该材料';
        } else if (displayVal(left.stuffName) !== displayVal(right.stuffName)) {
          abnormal = true;
          reason = '材料名称不一致';
        } else if (hasVal(left.fileId) !== hasVal(right.fileId) || hasVal(left.fileName) !== hasVal(right.fileName)) {
          abnormal = true;
          reason = '一侧缺少文件或文件ID';
        } else if (fileExt(left.fileName) !== fileExt(right.fileName)) {
          abnormal = true;
          reason = `文件格式不一致（${fileExt(left.fileName) || '无后缀'} vs ${fileExt(right.fileName) || '无后缀'}）`;
        } else if (displayVal(left.idCardType) !== displayVal(right.idCardType)) {
          abnormal = true;
          reason = '证件类型不一致';
        }
        rows.push({ key: `${code}_${i}`, stuffCode: code || '—', left, right, abnormal, reason });
      }
    }
    return filterMode === 'diff' || filterMode === 'ai-abnormal' ? rows.filter(r => r.abnormal) : rows;
  }, [leftItem, rightItem, filterMode]);

  const scopeAiMap = useMemo(() => {
    if (!fullResult) return undefined;
    const map: Record<string, AiCompareItemResult> = {};
    for (const item of fullResult.items) {
      if (item.scopeKey === selectedNav) map[item.key] = item;
    }
    return map;
  }, [fullResult, selectedNav]);

  const abnormalCountByScope = useMemo(() => {
    const counts: Record<string, number> = {};
    if (!fullResult) return counts;
    for (const item of fullResult.items) {
      if (item.level === 'abnormal') counts[item.scopeKey] = (counts[item.scopeKey] || 0) + 1;
    }
    return counts;
  }, [fullResult]);

  async function startFullCompare() {
    if (!leftCase || !rightCase) return;
    comparePending.current?.abort();
    const controller = new AbortController();
    comparePending.current = controller;
    setViewStage('loading');
    setCompareError('');
    setFullResult(null);
    setSelectedNav('main');
    setActiveSubTab('baseInfo');
    setFilterMode('all');

    try {
      const allFields: { scopeKey: string; scopeLabel: string; key: string; label: string; left: string; right: string }[] = [];
      // 1. 主表（排除系统非业务字段）
      for (const row of buildFieldRows(mainFields, getMain(leftCase.caseData), getMain(rightCase.caseData), MAIN_IGNORED_COMPARE_KEYS)) {
        if (row.diff) {
          allFields.push({
            scopeKey: 'main',
            scopeLabel: '主表信息',
            key: row.key,
            label: row.label,
            left: row.left.slice(0, 1000),
            right: row.right.slice(0, 1000),
          });
        }
      }
      // 2. 全部子事项（基本信息 + 字段信息）
      for (const nav of navItems) {
        if (nav.key === 'main' || nav.disabled) continue;
        const lItem = getItems(leftCase.caseData).find(i => normalizeItemCode(i.itemCode) === nav.key) || null;
        const rItem = getItems(rightCase.caseData).find(i => normalizeItemCode(i.itemCode) === nav.key) || null;
        for (const row of buildFieldRows(baseInfoFields, lItem?.baseInfo, rItem?.baseInfo, BASE_INFO_IGNORED_COMPARE_KEYS)) {
          if (row.diff) {
            allFields.push({
              scopeKey: nav.key,
              scopeLabel: nav.label,
              key: `baseInfo.${row.key}`,
              label: `基本信息·${row.label}`,
              left: row.left.slice(0, row.isJson ? 4000 : 1000),
              right: row.right.slice(0, row.isJson ? 4000 : 1000),
            });
          }
        }
        const fMap = FIELD_DATA_MAP[nav.key] || {};
        const fDefs: FieldDef[] = Object.entries(fMap)
          .filter(([k]) => k !== 'uuid')
          .map(([k, label]) => ({ key: k, label, isJson: k === 'display' }));
        for (const row of buildFieldRows(fDefs, lItem?.fieldData, rItem?.fieldData)) {
          if (row.diff) {
            allFields.push({
              scopeKey: nav.key,
              scopeLabel: nav.label,
              key: `fieldData.${row.key}`,
              label: `字段·${row.label}`,
              left: row.left.slice(0, row.isJson ? 4000 : 1000),
              right: row.right.slice(0, row.isJson ? 4000 : 1000),
            });
          }
        }
      }

      const res = await api<AiCompareFullResult>(
        '/birth/compare-ai',
        { scene: 'birth-case-compare', fields: allFields.slice(0, 2000) },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setFullResult(res);
      setViewStage('ready');
    } catch (err) {
      if (controller.signal.aborted) return;
      setCompareError(errorMessage(err));
      setViewStage('ready');
    }
  }

  const openJson = (title: string, left: unknown, right: unknown) => setJsonModal({ open: true, title, left, right });

  return (
    <>
      <div className="page-title">
        <div>
          <h1>办件比对</h1>
        </div>
        {viewStage !== 'idle' && (
          <Button
            icon={<ArrowLeftOutlined aria-hidden />}
            onClick={() => {
              comparePending.current?.abort();
              setViewStage('idle');
            }}
          >
            返回办件卡片
          </Button>
        )}
      </div>

      {viewStage === 'idle' ? (
        <div className="results-stack">
          <Section
            title={
              <Space>
                <span>待比对办件</span>
                <span className="muted">已添加 {cases.length} / 2 个</span>
              </Space>
            }
          >
            <div className={`compare-cards-row ${cases.length === 2 ? 'compare-cards-pair' : ''}`}>
              {cases.map((item, idx) => {
                const main = getMain(item.caseData);
                const itemsCount = getItems(item.caseData).length;
                const isLeft = idx === 0;
                const isRight = idx === 1;
                const card = (
                  <div key={item.localId} className="compare-case-card compare-case-card-selected">
                    <div className="compare-case-card-head">
                      <Space size={6}>
                        <Tag color={item.env === 'production' ? 'green' : 'blue'}>
                          {item.env === 'production' ? '正式' : '测试'}
                        </Tag>
                        {isLeft && <Tag color="geekblue">左办件</Tag>}
                        {isRight && <Tag color="purple">右办件</Tag>}
                        {item.fromCache && <Tag>缓存</Tag>}
                      </Space>
                      <Space size={2}>
                        <Button
                          type="text"
                          size="small"
                          loading={refreshingId === item.localId}
                          icon={<ReloadOutlined aria-hidden />}
                          aria-label="强制重新拉取"
                          title="跳过缓存重新拉取最新数据"
                          onClick={() => void refreshCase(item)}
                        />
                        <Button
                          type="text"
                          size="small"
                          danger
                          icon={<DeleteOutlined aria-hidden />}
                          aria-label="移除办件"
                          onClick={() => removeCase(item.localId)}
                        />
                      </Space>
                    </div>
                    <div className="compare-case-no mono">{item.applyNo}</div>
                    <div className="compare-case-meta">
                      <div>婴儿：{displayVal(main.babyName)}</div>
                      <div>母亲：{displayVal(main.motherName)} · 父亲：{displayVal(main.fatherName)}</div>
                      <div>子事项：{itemsCount} 项</div>
                    </div>
                  </div>
                );
                if (cases.length === 2 && idx === 0 && leftCase && rightCase) {
                  return (
                    <div key="pair-left-and-action" style={{ display: 'contents' }}>
                      {card}
                      <div className="compare-center-action">
                        <Button
                          type="primary"
                          size="large"
                          icon={<DiffOutlined aria-hidden />}
                          onClick={() => void startFullCompare()}
                        >
                          开始比对
                        </Button>
                      </div>
                    </div>
                  );
                }
                return card;
              })}

              {cases.length < 2 && (
                <button type="button" className="compare-add-card" onClick={openAddModal}>
                  <PlusOutlined className="compare-add-icon" />
                  <span>添加办件</span>
                  <small>输入办件编码与 userId 自动获取</small>
                </button>
              )}
            </div>
          </Section>
        </div>
      ) : viewStage === 'loading' ? (
        <div className="query-loading" style={{ minHeight: 360 }}>
          <Spin size="large" />
          <div style={{ marginTop: 12, color: '#5e6f86', fontSize: 13 }}>比对中</div>
        </div>
      ) : leftCase && rightCase ? (
        <div className="results-stack">
          <Section
            title={
              <Space wrap size={16}>
                <span>
                  <Tag color="geekblue">左办件</Tag>
                  <span className="mono">{leftCase.applyNo}</span>
                  <Tag color={leftCase.env === 'production' ? 'green' : 'blue'} style={{ marginLeft: 6 }}>
                    {leftCase.env === 'production' ? '正式' : '测试'}
                  </Tag>
                </span>
                <span className="muted">VS</span>
                <span>
                  <Tag color="purple">右办件</Tag>
                  <span className="mono">{rightCase.applyNo}</span>
                  <Tag color={rightCase.env === 'production' ? 'green' : 'blue'} style={{ marginLeft: 6 }}>
                    {rightCase.env === 'production' ? '正式' : '测试'}
                  </Tag>
                </span>
              </Space>
            }
            extra={
              <Space wrap>
                <Segmented
                  size="small"
                  value={filterMode}
                  onChange={v => setFilterMode(v as FilterMode)}
                  options={[
                    { label: '全部', value: 'all' },
                    { label: '字面差异', value: 'diff' },
                    { label: '仅看异常', value: 'ai-abnormal', disabled: !fullResult },
                  ]}
                />
                <Button size="small" icon={<ReloadOutlined aria-hidden />} onClick={() => void startFullCompare()}>
                  重新比对
                </Button>
              </Space>
            }
          >
            {compareError && (
              <div style={{ marginBottom: 14 }}>
                <ErrorState message={`AI 语义分析未完成（已保留字面比对）：${compareError}`} retry={() => void startFullCompare()} />
              </div>
            )}
            {fullResult && (
              <Alert
                type={fullResult.stats.abnormal > 0 ? 'error' : fullResult.stats.warning > 0 ? 'warning' : 'success'}
                showIcon
                style={{ marginBottom: 14 }}
                title={
                  <Space wrap>
                    <span>{fullResult.summary}</span>
                    {fullResult.stats.abnormal > 0 && <Tag color="red">异常 {fullResult.stats.abnormal}</Tag>}
                    {fullResult.stats.warning > 0 && <Tag color="orange">需核对 {fullResult.stats.warning}</Tag>}
                    <span className="muted">
                      （程序预筛 {fullResult.stats.ruleDecided} 项{fullResult.modelName && fullResult.stats.aiDecided > 0 ? ` · ${fullResult.modelName} 复核 ${fullResult.stats.aiDecided} 项` : ''}）
                    </span>
                  </Space>
                }
              />
            )}
            <div className="compare-layout">
              <aside className="compare-nav">
                {navItems.map(item => {
                  const abCount = abnormalCountByScope[item.key] || 0;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={item.disabled}
                      className={`compare-nav-item ${selectedNav === item.key ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedNav(item.key);
                        setActiveSubTab('baseInfo');
                      }}
                    >
                      {item.key === 'main' && <FileTextOutlined aria-hidden />}
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                      {abCount > 0 && <Badge count={abCount} size="small" />}
                    </button>
                  );
                })}
              </aside>
              <div className="compare-content">
                {selectedNav === 'main' ? (
                  <DiffTable
                    fields={mainFields}
                    leftData={getMain(leftCase.caseData)}
                    rightData={getMain(rightCase.caseData)}
                    filterMode={filterMode}
                    aiMap={scopeAiMap}
                    ignoredKeys={MAIN_IGNORED_COMPARE_KEYS}
                    onOpenJson={openJson}
                  />
                ) : (
                  <Tabs
                    activeKey={activeSubTab}
                    onChange={setActiveSubTab}
                    items={[
                      {
                        key: 'baseInfo',
                        label: '基本信息',
                        children: (
                          <DiffTable
                            fields={baseInfoFields}
                            leftData={leftItem?.baseInfo}
                            rightData={rightItem?.baseInfo}
                            filterMode={filterMode}
                            aiMap={scopeAiMap}
                            keyPrefix="baseInfo."
                            ignoredKeys={BASE_INFO_IGNORED_COMPARE_KEYS}
                            onOpenJson={openJson}
                          />
                        ),
                      },
                      {
                        key: 'fieldData',
                        label: '字段信息',
                        children: (
                          <DiffTable
                            fields={fieldDataFields}
                            leftData={leftItem?.fieldData}
                            rightData={rightItem?.fieldData}
                            filterMode={filterMode}
                            aiMap={scopeAiMap}
                            keyPrefix="fieldData."
                            onOpenJson={openJson}
                          />
                        ),
                      },
                      {
                        key: 'material',
                        label: '材料信息',
                        children: (
                          <Table
                            size="small"
                            bordered
                            pagination={false}
                            rowKey="key"
                            dataSource={materialRows}
                            rowClassName={row => (row.abnormal ? 'compare-abnormal-row' : '')}
                            locale={{ emptyText: filterMode === 'all' ? '暂无材料数据' : '当前事项材料无异常' }}
                            scroll={{ x: 760 }}
                            columns={[
                              {
                                title: '材料编码',
                                dataIndex: 'stuffCode',
                                width: 190,
                                render: (v, row) => (
                                  <div>
                                    <span className="mono">{v}</span>
                                    {row.abnormal && (
                                      <Tag color="red" style={{ marginLeft: 6, fontSize: 10 }}>异常</Tag>
                                    )}
                                    {row.abnormal && row.reason && (
                                      <div className="compare-ai-reason">{row.reason}</div>
                                    )}
                                  </div>
                                ),
                              },
                              {
                                title: '左办件',
                                render: (_, row) =>
                                  row.left ? (
                                    <div className="compare-material-cell">
                                      <div>{displayVal(row.left.stuffName)}</div>
                                      <div className="muted">{displayVal(row.left.fileName)}</div>
                                      <div className="muted">文件ID：{displayVal(row.left.fileId)}</div>
                                      <div className="muted">证件类型：{displayVal(row.left.idCardType)}</div>
                                    </div>
                                  ) : (
                                    <span className="muted">—</span>
                                  ),
                              },
                              {
                                title: '右办件',
                                render: (_, row) =>
                                  row.right ? (
                                    <div className="compare-material-cell">
                                      <div>{displayVal(row.right.stuffName)}</div>
                                      <div className="muted">{displayVal(row.right.fileName)}</div>
                                      <div className="muted">文件ID：{displayVal(row.right.fileId)}</div>
                                      <div className="muted">证件类型：{displayVal(row.right.idCardType)}</div>
                                    </div>
                                  ) : (
                                    <span className="muted">—</span>
                                  ),
                              },
                            ]}
                          />
                        ),
                      },
                    ]}
                  />
                )}
              </div>
            </div>
          </Section>
        </div>
      ) : null}

      <Modal
        title="添加办件"
        open={modalOpen}
        onCancel={() => {
          pending.current?.abort();
          setBusy(false);
          setModalOpen(false);
        }}
        onOk={() => void handleAddCase()}
        okText="获取办件数据"
        cancelText="取消"
        confirmLoading={busy}
        maskClosable={!busy}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="code-form">
          <Form.Item name="env" label="环境" rules={[{ required: true }]}>
            <Segmented
              onChange={value => {
                const nextEnv = value as LoginEnv;
                const uid = String(form.getFieldValue('userId') || '');
                void loadRemoteApplies(nextEnv, uid, true);
              }}
              options={[
                { label: '测试环境', value: 'test' },
                { label: '正式环境', value: 'production' },
              ]}
            />
          </Form.Item>
          {accounts.length > 0 && (
            <Form.Item label="快捷选择常用账号">
              <Select
                showSearch={{ optionFilterProp: 'searchText' }}
                value={accountPick}
                onChange={value => {
                  setAccountPick(value);
                  const env = (form.getFieldValue('env') || 'test') as LoginEnv;
                  if (value === '__custom__') {
                    form.setFieldValue('userId', '');
                    setRemoteApplies([]);
                    lastAppliesKey.current = '';
                  } else {
                    const acc = accounts.find(a => a.id === value);
                    if (acc) {
                      form.setFieldValue('userId', acc.userId);
                      void loadRemoteApplies(env, acc.userId, true);
                    }
                  }
                }}
                options={[
                  { value: '__custom__', label: '自定义输入 userId', searchText: '自定义 custom' },
                  ...accounts.map(acc => ({
                    value: acc.id,
                    label: `${acc.name} · ${acc.userId}`,
                    searchText: `${acc.name} ${acc.userId}`,
                  })),
                ]}
              />
            </Form.Item>
          )}
          <Form.Item
            name="userId"
            label="用户 ID"
            rules={[{ required: true, whitespace: true, message: '请输入 userId' }]}
          >
            <Input
              placeholder="请输入用户 ID"
              allowClear
              autoComplete="off"
              onChange={() => setAccountPick('__custom__')}
              onBlur={e => {
                const env = (form.getFieldValue('env') || 'test') as LoginEnv;
                void loadRemoteApplies(env, e.target.value);
              }}
            />
          </Form.Item>
          <Form.Item
            name="applyNo"
            label="办件编码"
            rules={[{ required: true, whitespace: true, message: '请输入办件编码' }]}
          >
            <AutoComplete
              popupMatchSelectWidth={380}
              onFocus={() => {
                const env = (form.getFieldValue('env') || 'test') as LoginEnv;
                const uid = String(form.getFieldValue('userId') || '');
                void loadRemoteApplies(env, uid);
              }}
              onSelect={value => {
                const selectedApplyNo = String(value || '').trim();
                const env = (form.getFieldValue('env') || 'test') as LoginEnv;
                const uid = String(form.getFieldValue('userId') || '').trim();
                if (selectedApplyNo && uid) {
                  void fetchAndAddCase({ env, userId: uid, applyNo: selectedApplyNo });
                }
              }}
              filterOption={(inputValue, option) => {
                const q = inputValue.trim().toLowerCase();
                if (!q) return true;
                return String(option?.value || '').toLowerCase().includes(q);
              }}
              options={(() => {
                const env = (form.getFieldValue('env') || 'test') as LoginEnv;
                const seen = new Set<string>();
                const list: string[] = [];
                for (const item of remoteApplies) {
                  if (!seen.has(item.applyNo)) {
                    seen.add(item.applyNo);
                    list.push(item.applyNo);
                  }
                }
                for (const cached of cachedHistory) {
                  if (cached.env === env && !seen.has(cached.applyNo)) {
                    seen.add(cached.applyNo);
                    list.push(cached.applyNo);
                  }
                }
                return list.map(code => ({
                  key: code,
                  value: code,
                  label: <span className="mono">{code}</span>,
                }));
              })()}
            >
              <Input
                placeholder={appliesBusy ? '正在获取办件列表…' : '请输入或选择办件编码'}
                allowClear
                autoComplete="off"
              />
            </AutoComplete>
          </Form.Item>
          {error && <ErrorState message={error} />}
        </Form>
      </Modal>

      <JsonDiffModal
        open={jsonModal.open}
        title={jsonModal.title}
        leftRaw={jsonModal.left}
        rightRaw={jsonModal.right}
        onClose={() => setJsonModal(old => ({ ...old, open: false }))}
      />
    </>
  );
}

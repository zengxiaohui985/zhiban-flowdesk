import { useMemo, useRef, useState } from 'react';
import { ArrowLeftOutlined, DeleteOutlined, DiffOutlined, FileTextOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Empty, Form, Input, Modal, Segmented, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import type { BirthCompareCaseResult, DataRecord, LoginAccount, LoginEnv } from '@zhiban/contracts';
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

function normalizeItemCode(code: string): string {
  return ITEM_CODE_ALIAS[code] || code;
}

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
      return { key, left, right, diff: left !== right };
    });
  }, [leftRaw, rightRaw]);

  return (
    <Modal title={title} open={open} onCancel={onClose} footer={null} width={920} destroyOnHidden>
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="两侧均无数据" />
      ) : (
        <Table
          size="small"
          bordered
          pagination={false}
          rowKey="key"
          dataSource={rows}
          rowClassName={row => (row.diff ? 'compare-diff-row' : '')}
          scroll={{ x: 760, y: 520 }}
          columns={[
            { title: '字段名', dataIndex: 'key', width: 220, render: v => <span className="mono">{v}</span> },
            { title: '左办件值', dataIndex: 'left', render: v => <span className="compare-cell-val">{v}</span> },
            { title: '右办件值', dataIndex: 'right', render: v => <span className="compare-cell-val">{v}</span> },
          ]}
        />
      )}
    </Modal>
  );
}

function DiffTable({
  fields,
  leftData,
  rightData,
  onlyDiff,
  onOpenJson,
}: {
  fields: FieldDef[];
  leftData: DataRecord | null | undefined;
  rightData: DataRecord | null | undefined;
  onlyDiff: boolean;
  onOpenJson: (title: string, left: unknown, right: unknown) => void;
}) {
  const rows = useMemo(() => {
    const known = new Set(fields.map(f => f.key));
    const extraKeys = [...new Set([...Object.keys(leftData || {}), ...Object.keys(rightData || {})])].filter(
      k => !known.has(k) && k !== 'uuid',
    );
    const allFields: FieldDef[] = [
      ...fields,
      ...extraKeys.map(k => ({ key: k, label: k })),
    ];
    const mapped = allFields.map(f => {
      const leftRaw = leftData?.[f.key];
      const rightRaw = rightData?.[f.key];
      const left = displayVal(leftRaw);
      const right = displayVal(rightRaw);
      return {
        key: f.key,
        label: f.label,
        isJson: !!f.isJson,
        leftRaw,
        rightRaw,
        left,
        right,
        diff: left !== right,
      };
    });
    return onlyDiff ? mapped.filter(row => row.diff) : mapped;
  }, [fields, leftData, rightData, onlyDiff]);

  return (
    <Table
      size="small"
      bordered
      pagination={false}
      rowKey="key"
      dataSource={rows}
      rowClassName={row => (row.diff ? 'compare-diff-row' : '')}
      locale={{ emptyText: onlyDiff ? '当前视图没有差异字段' : '暂无字段数据' }}
      scroll={{ x: 760 }}
      columns={[
        {
          title: '字段名',
          dataIndex: 'label',
          width: 210,
          render: (label, row) => (
            <span title={row.key} style={{ fontWeight: 500 }}>
              {label}
              {row.diff && <Tag color="orange" style={{ marginLeft: 6, fontSize: 10 }}>差异</Tag>}
            </span>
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
  const [comparing, setComparing] = useState(false);

  // 添加办件弹窗
  const [modalOpen, setModalOpen] = useState(false);
  const [accountPick, setAccountPick] = useState<string>(accounts[0]?.id || '__custom__');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form] = Form.useForm<{ env: LoginEnv; applyNo: string; userId: string }>();
  const pending = useRef<AbortController | null>(null);

  // 比对视图状态
  const [selectedNav, setSelectedNav] = useState('main');
  const [activeSubTab, setActiveSubTab] = useState('baseInfo');
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [jsonModal, setJsonModal] = useState<{ open: boolean; title: string; left: unknown; right: unknown }>({
    open: false,
    title: '',
    left: null,
    right: null,
  });

  function openAddModal() {
    setError('');
    const defaultAcc = accounts[0];
    setAccountPick(defaultAcc ? defaultAcc.id : '__custom__');
    form.resetFields();
    form.setFieldsValue({
      env: 'test',
      applyNo: '',
      userId: defaultAcc?.userId || '',
    });
    setModalOpen(true);
  }

  async function handleAddCase() {
    try {
      const values = await form.validateFields();
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      setBusy(true);
      setError('');
      const res = await api<BirthCompareCaseResult>('/birth/compare-case', values, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const item: LoadedCase = { ...res, localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
      setCases(old => {
        const next = [...old, item];
        if (!leftId) setLeftId(item.localId);
        else if (!rightId) setRightId(item.localId);
        return next;
      });
      setModalOpen(false);
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function removeCase(localId: string) {
    setCases(old => {
      const next = old.filter(item => item.localId !== localId);
      if (leftId === localId) setLeftId(next.find(x => x.localId !== rightId)?.localId || '');
      if (rightId === localId) setRightId(next.find(x => x.localId !== leftId)?.localId || '');
      if (next.length < 2) setComparing(false);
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
    const leftByCode = groupByCode(leftList);
    const rightByCode = groupByCode(rightList);
    const allCodes = [...new Set([...leftByCode.keys(), ...rightByCode.keys()])];
    const rows: { key: string; stuffCode: string; left: DataRecord | null; right: DataRecord | null; diff: boolean }[] = [];
    for (const code of allCodes) {
      const l = leftByCode.get(code) || [];
      const r = rightByCode.get(code) || [];
      const len = Math.max(l.length, r.length);
      for (let i = 0; i < len; i++) {
        const left = l[i] || null;
        const right = r[i] || null;
        const diff =
          displayVal(left?.stuffName) !== displayVal(right?.stuffName) ||
          displayVal(left?.fileName) !== displayVal(right?.fileName) ||
          displayVal(left?.fileId) !== displayVal(right?.fileId);
        rows.push({ key: `${code}_${i}`, stuffCode: code || '—', left, right, diff });
      }
    }
    return onlyDiff ? rows.filter(r => r.diff) : rows;
  }, [leftItem, rightItem, onlyDiff]);

  const openJson = (title: string, left: unknown, right: unknown) => setJsonModal({ open: true, title, left, right });

  return (
    <>
      <div className="page-title">
        <div>
          <h1>办件比对</h1>
          <p>按办件编码与登录账号自动拉取两个办件详细数据，逐项比对主表、子事项字段与材料</p>
        </div>
        {comparing && (
          <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={() => setComparing(false)}>
            返回办件卡片
          </Button>
        )}
      </div>

      {!comparing ? (
        <div className="results-stack">
          <Section
            title={
              <Space>
                <span>待比对办件</span>
                <span className="muted">已添加 {cases.length} 个（至少 2 个后可开始比对）</span>
              </Space>
            }
          >
            <div className="compare-cards-row">
              {cases.map(item => {
                const main = getMain(item.caseData);
                const itemsCount = getItems(item.caseData).length;
                const isLeft = leftCase?.localId === item.localId;
                const isRight = rightCase?.localId === item.localId;
                return (
                  <div key={item.localId} className={`compare-case-card ${isLeft || isRight ? 'compare-case-card-selected' : ''}`}>
                    <div className="compare-case-card-head">
                      <Space size={6}>
                        <Tag color={item.env === 'production' ? 'green' : 'blue'}>
                          {item.env === 'production' ? '正式' : '测试'}
                        </Tag>
                        {isLeft && <Tag color="geekblue">左办件</Tag>}
                        {isRight && <Tag color="purple">右办件</Tag>}
                      </Space>
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        aria-label="移除办件"
                        onClick={() => removeCase(item.localId)}
                      />
                    </div>
                    <div className="compare-case-no mono">{item.applyNo}</div>
                    <div className="compare-case-meta">
                      <div>婴儿：{displayVal(main.babyName)}</div>
                      <div>母亲：{displayVal(main.motherName)} · 父亲：{displayVal(main.fatherName)}</div>
                      <div>子事项：{itemsCount} 项</div>
                    </div>
                    {cases.length > 2 && (
                      <Space size={6} style={{ marginTop: 10 }}>
                        <Button size="small" type={isLeft ? 'primary' : 'default'} onClick={() => setLeftId(item.localId)}>
                          设为左
                        </Button>
                        <Button size="small" type={isRight ? 'primary' : 'default'} onClick={() => setRightId(item.localId)}>
                          设为右
                        </Button>
                      </Space>
                    )}
                  </div>
                );
              })}

              {/* 右边始终存在一个 ➕ 卡片 */}
              <button type="button" className="compare-add-card" onClick={openAddModal}>
                <PlusOutlined className="compare-add-icon" />
                <span>添加办件</span>
                <small>输入办件编码与 userId 自动获取</small>
              </button>
            </div>
          </Section>

          {cases.length >= 2 && leftCase && rightCase && (
            <div className="compare-start-bar">
              <Space wrap size={16}>
                <span className="muted">
                  即将比对：<strong className="mono">{leftCase.applyNo}</strong>（{leftCase.env === 'production' ? '正式' : '测试'}）
                  {' vs '}
                  <strong className="mono">{rightCase.applyNo}</strong>（{rightCase.env === 'production' ? '正式' : '测试'}）
                </span>
                <Button
                  type="primary"
                  size="large"
                  icon={<DiffOutlined aria-hidden />}
                  onClick={() => {
                    setSelectedNav('main');
                    setActiveSubTab('baseInfo');
                    setComparing(true);
                  }}
                >
                  开始比对
                </Button>
              </Space>
            </div>
          )}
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
              <Space>
                <span className="muted">仅看差异</span>
                <Switch size="small" checked={onlyDiff} onChange={setOnlyDiff} />
              </Space>
            }
          >
            <div className="compare-layout">
              <aside className="compare-nav">
                {navItems.map(item => (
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
                    <span>{item.label}</span>
                  </button>
                ))}
              </aside>
              <div className="compare-content">
                {selectedNav === 'main' ? (
                  <DiffTable
                    fields={mainFields}
                    leftData={getMain(leftCase.caseData)}
                    rightData={getMain(rightCase.caseData)}
                    onlyDiff={onlyDiff}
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
                            onlyDiff={onlyDiff}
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
                            onlyDiff={onlyDiff}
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
                            rowClassName={row => (row.diff ? 'compare-diff-row' : '')}
                            locale={{ emptyText: onlyDiff ? '当前事项材料无差异' : '暂无材料数据' }}
                            scroll={{ x: 760 }}
                            columns={[
                              { title: '材料编码', dataIndex: 'stuffCode', width: 160, render: v => <span className="mono">{v}</span> },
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
              options={[
                { label: '测试环境（zwdtyjschange.sh.gov.cn）', value: 'test' },
                { label: '正式环境（zwdt.sh.gov.cn）', value: 'production' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="applyNo"
            label="办件编码"
            rules={[{ required: true, whitespace: true, message: '请输入办件编码' }]}
          >
            <Input placeholder="例如：L000111260004T0" allowClear autoComplete="off" />
          </Form.Item>
          {accounts.length > 0 && (
            <Form.Item label="快捷选择常用账号">
              <Select
                showSearch
                optionFilterProp="searchText"
                value={accountPick}
                onChange={value => {
                  setAccountPick(value);
                  if (value === '__custom__') {
                    form.setFieldValue('userId', '');
                  } else {
                    const acc = accounts.find(a => a.id === value);
                    if (acc) form.setFieldValue('userId', acc.userId);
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
            label="userId（用于自动登录获取办件详细）"
            rules={[{ required: true, whitespace: true, message: '请输入 userId' }]}
          >
            <Input
              placeholder="请输入 zwdtsw_user_id"
              allowClear
              autoComplete="off"
              onChange={() => setAccountPick('__custom__')}
            />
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

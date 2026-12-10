import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircleOutlined, PlusOutlined, ReloadOutlined, SwapOutlined } from '@ant-design/icons';
import { AutoComplete, Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, message } from 'antd';
import type { BirthCompareApplyItem, BirthCompareCaseResult, BirthMockCompleteResult, DataRecord, LoginAccount } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';
import { ITEM_NAME_MAP } from './birth-compare-fields.ts';
import { normalizeItemCode } from './birth-compare.tsx';

const IGNORED_ITEM_CODES = new Set(['own-use-code1', 'own-use-code2']);

type BornItem = {
  itemCode: string;
  baseInfo?: DataRecord | null;
};

type ItemRow = {
  key: string;
  itemCode: string;
  itemName: string;
  subApplyNo: string;
  status: string;
};

function displayVal(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  return String(value);
}

export function BirthCompletePage({ accounts }: { accounts: LoginAccount[] }) {
  const [loaded, setLoaded] = useState<BirthCompareCaseResult | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [accountPick, setAccountPick] = useState<string>(accounts[0]?.id || '__custom__');
  const [fetching, setFetching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [completingKey, setCompletingKey] = useState('');
  const [completingAll, setCompletingAll] = useState(false);
  const [doneResults, setDoneResults] = useState<Record<string, BirthMockCompleteResult>>({});
  const [form] = Form.useForm<{ applyNo: string; userId: string }>();
  const pending = useRef<AbortController | null>(null);
  const [cachedHistory, setCachedHistory] = useState<BirthCompareCaseResult[]>([]);
  const [remoteApplies, setRemoteApplies] = useState<BirthCompareApplyItem[]>([]);
  const [appliesBusy, setAppliesBusy] = useState(false);
  const appliesPending = useRef<AbortController | null>(null);
  const lastAppliesUserId = useRef('');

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

  async function loadRemoteApplies(userId: string, force = false) {
    const trimmedUserId = userId.trim();
    if (!trimmedUserId) {
      setRemoteApplies([]);
      lastAppliesUserId.current = '';
      return;
    }
    if (!force && lastAppliesUserId.current === trimmedUserId) return;
    lastAppliesUserId.current = trimmedUserId;
    appliesPending.current?.abort();
    const controller = new AbortController();
    appliesPending.current = controller;
    setAppliesBusy(true);
    try {
      const list = await api<BirthCompareApplyItem[]>('/birth/compare-applies', { env: 'test', userId: trimmedUserId }, { signal: controller.signal });
      if (!controller.signal.aborted) setRemoteApplies(list);
    } catch {
      if (!controller.signal.aborted) setRemoteApplies([]);
    } finally {
      if (!controller.signal.aborted) setAppliesBusy(false);
    }
  }

  function openModal() {
    setFetchError('');
    const defaultAcc = accounts[0];
    const targetUserId = loaded?.userId || defaultAcc?.userId || '';
    const matchedAcc = accounts.find(a => a.userId === targetUserId);
    setAccountPick(matchedAcc ? matchedAcc.id : '__custom__');
    form.resetFields();
    form.setFieldsValue({
      applyNo: loaded?.applyNo || '',
      userId: targetUserId,
    });
    setModalOpen(true);
    if (targetUserId) void loadRemoteApplies(targetUserId, true);
    else setRemoteApplies([]);
  }

  async function fetchCase(applyNo: string, userId: string, isRefresh = false) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    if (isRefresh) setRefreshing(true);
    else setFetching(true);
    setFetchError('');
    try {
      const res = await api<BirthCompareCaseResult>(
        '/birth/compare-case',
        { env: 'test', applyNo, userId, forceRefresh: isRefresh },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setLoaded(res);
      if (!isRefresh) setDoneResults({});
      setModalOpen(false);
      void loadCachedHistory();
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = errorMessage(err);
      if (isRefresh) message.error(msg);
      else setFetchError(msg);
    } finally {
      if (isRefresh) setRefreshing(false);
      else setFetching(false);
    }
  }

  async function handleModalOk() {
    try {
      const values = await form.validateFields();
      await fetchCase(values.applyNo.trim(), values.userId.trim(), false);
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
    }
  }

  const itemRows = useMemo<ItemRow[]>(() => {
    if (!loaded) return [];
    const items = Array.isArray(loaded.caseData.items) ? (loaded.caseData.items as BornItem[]) : [];
    return items
      .filter(item => {
        const raw = typeof item?.itemCode === 'string' ? item.itemCode.trim() : '';
        return Boolean(raw) && !IGNORED_ITEM_CODES.has(raw);
      })
      .map((item, idx) => {
        const code = normalizeItemCode(item.itemCode.trim());
        const base = item.baseInfo && typeof item.baseInfo === 'object' ? item.baseInfo : {};
        return {
          key: `${code}_${idx}`,
          itemCode: code,
          itemName: ITEM_NAME_MAP[code] || code,
          subApplyNo: typeof base.subApplyNo === 'string' ? base.subApplyNo.trim() : '',
          status: displayVal(base.status),
        };
      });
  }, [loaded]);

  async function handleCompleteOne(row: ItemRow) {
    if (!row.subApplyNo) {
      message.warning(`事项「${row.itemName}」缺少子办件号，无法办结`);
      return;
    }
    setCompletingKey(row.key);
    try {
      const res = await api<BirthMockCompleteResult>('/birth/mock-complete', {
        itemCode: row.itemCode,
        itemName: row.itemName,
        subApplyNo: row.subApplyNo,
        status: '办结',
      });
      setDoneResults(old => ({ ...old, [row.key]: res }));
      message.success(
        `「${row.itemName}」模拟办结已触发${res.resultCertNo ? `（生成证件号：${res.resultCertNo}）` : ''}`,
      );
      if (loaded) await fetchCase(loaded.applyNo, loaded.userId, true);
    } catch (err) {
      message.error(`「${row.itemName}」办结失败：${errorMessage(err)}`);
    } finally {
      setCompletingKey('');
    }
  }

  async function handleCompleteAll() {
    const targets = itemRows.filter(r => r.subApplyNo && r.status !== '办结');
    if (!targets.length) {
      message.info('当前办件下没有待办结的事项');
      return;
    }
    setCompletingAll(true);
    let okCount = 0;
    let failCount = 0;
    for (const row of targets) {
      setCompletingKey(row.key);
      try {
        const res = await api<BirthMockCompleteResult>('/birth/mock-complete', {
          itemCode: row.itemCode,
          itemName: row.itemName,
          subApplyNo: row.subApplyNo,
          status: '办结',
        });
        setDoneResults(old => ({ ...old, [row.key]: res }));
        okCount++;
      } catch (err) {
        failCount++;
        message.error(`「${row.itemName}」办结失败：${errorMessage(err)}`);
      }
    }
    setCompletingKey('');
    setCompletingAll(false);
    if (okCount > 0) {
      message.success(`一键办结完成：成功 ${okCount} 项${failCount > 0 ? `，失败 ${failCount} 项` : ''}`);
      if (loaded) await fetchCase(loaded.applyNo, loaded.userId, true);
    }
  }

  const mainInfo = loaded && loaded.caseData.main && typeof loaded.caseData.main === 'object' ? (loaded.caseData.main as DataRecord) : {};
  const pendingCount = itemRows.filter(r => r.subApplyNo && r.status !== '办结').length;

  return (
    <>
      <div className="page-title">
        <div>
          <h1>模拟办结</h1>
        </div>
        <Space>
          <Tag color="blue" bordered={false}>仅测试环境</Tag>
          {loaded && (
            <Button icon={<SwapOutlined aria-hidden />} onClick={openModal}>
              切换办件
            </Button>
          )}
        </Space>
      </div>

      {!loaded ? (
        <Section title="选择测试办件">
          <div className="complete-empty-wrap">
            <button type="button" className="compare-add-card" onClick={openModal}>
              <PlusOutlined className="compare-add-icon" />
              <span>选择办件</span>
              <small>输入测试办件编码与用户 ID</small>
            </button>
          </div>
        </Section>
      ) : (
        <Section
          title={
            <Space size={8}>
              <span>办件事项列表</span>
              <span className="section-count">共 {itemRows.length} 项</span>
            </Space>
          }
          extra={
            <Space>
              <Button
                size="small"
                icon={<ReloadOutlined aria-hidden />}
                loading={refreshing}
                disabled={completingAll}
                onClick={() => void fetchCase(loaded.applyNo, loaded.userId, true)}
              >
                刷新状态
              </Button>
              <Popconfirm
                title={`一键模拟办结其余 ${pendingCount} 个未办结事项？`}
                description="将依次调用测试环境模拟办结接口（申报出生登记将自动生成测试证件号）"
                okText="确认办结"
                cancelText="取消"
                disabled={pendingCount === 0 || completingAll}
                onConfirm={() => void handleCompleteAll()}
              >
                <Button
                  type="primary"
                  size="small"
                  icon={<CheckCircleOutlined aria-hidden />}
                  loading={completingAll}
                  disabled={pendingCount === 0}
                >
                  一键全部办结{pendingCount > 0 ? `（${pendingCount}）` : ''}
                </Button>
              </Popconfirm>
            </Space>
          }
        >
          <div className="complete-summary-bar">
            <div className="complete-summary-meta">
              <span>办件编码：<strong className="mono">{loaded.applyNo}</strong></span>
              <Tag color="blue" bordered={false}>测试环境</Tag>
              {loaded.fromCache && <Tag bordered={false}>缓存</Tag>}
              {mainInfo.babyName ? <span className="muted">婴儿：{displayVal(mainInfo.babyName)}</span> : null}
              {mainInfo.motherName ? <span className="muted">母亲：{displayVal(mainInfo.motherName)}</span> : null}
            </div>
            <span className="muted">
              {pendingCount > 0 ? `待办结 ${pendingCount} 项` : '全部事项已办结'}
            </span>
          </div>
          <Table
            size="middle"
            pagination={false}
            rowKey="key"
            dataSource={itemRows}
            locale={{ emptyText: '该办件下未查询到已办理事项' }}
            scroll={{ x: 760 }}
            columns={[
              {
                title: '事项编码',
                dataIndex: 'itemCode',
                width: 240,
                render: v => <span className="mono">{v}</span>,
              },
              {
                title: '事项名称',
                dataIndex: 'itemName',
                render: (name, row) => (
                  <div>
                    <strong>{name}</strong>
                    {row.itemCode === '0105105000-01-99' && (
                      <Tag color="cyan" style={{ marginLeft: 8, fontSize: 10 }}>自动生成证件号</Tag>
                    )}
                    {doneResults[row.key]?.resultCertNo && (
                      <div className="muted mono" style={{ marginTop: 2 }}>
                        已生成证件号：{doneResults[row.key].resultCertNo}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                title: '子办件号',
                dataIndex: 'subApplyNo',
                width: 200,
                render: v => <span className="mono">{v || '—'}</span>,
              },
              {
                title: '当前状态',
                dataIndex: 'status',
                width: 120,
                render: v => (
                  <Tag bordered={false} color={v === '办结' ? 'green' : v === '—' ? 'default' : 'blue'}>
                    {v}
                  </Tag>
                ),
              },
              {
                title: '操作',
                width: 120,
                align: 'center',
                render: (_, row) => (
                  <Button
                    type={row.status === '办结' ? 'text' : 'primary'}
                    ghost={row.status !== '办结'}
                    size="small"
                    loading={completingKey === row.key}
                    disabled={!row.subApplyNo || (completingAll && completingKey !== row.key)}
                    onClick={() => void handleCompleteOne(row)}
                  >
                    {row.status === '办结' ? '再次办结' : '办结'}
                  </Button>
                ),
              },
            ]}
          />
        </Section>
      )}

      <Modal
        title="获取测试办件"
        open={modalOpen}
        onCancel={() => {
          pending.current?.abort();
          setFetching(false);
          setModalOpen(false);
        }}
        onOk={() => void handleModalOk()}
        okText="获取事项列表"
        cancelText="取消"
        confirmLoading={fetching}
        maskClosable={!fetching}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="code-form">
          <Form.Item label="执行环境">
            <Tag color="blue">测试环境</Tag>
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
                    setRemoteApplies([]);
                    lastAppliesUserId.current = '';
                  } else {
                    const acc = accounts.find(a => a.id === value);
                    if (acc) {
                      form.setFieldValue('userId', acc.userId);
                      void loadRemoteApplies(acc.userId, true);
                    }
                  }
                }}
                options={[
                  { value: '__custom__', label: '自定义输入 userId', searchText: '自定义 custom' },
                  ...accounts.map(acc => ({
                    value: acc.id,
                    label: `${acc.name}（${acc.userId}）`,
                    searchText: `${acc.name} ${acc.userId}`,
                  })),
                ]}
              />
            </Form.Item>
          )}
          <Form.Item
            name="userId"
            label="用户 ID"
            rules={[{ required: true, whitespace: true, message: '请填写 userId' }]}
          >
            <Input
              placeholder="请输入用户 ID"
              allowClear
              autoComplete="off"
              onChange={() => setAccountPick('__custom__')}
              onBlur={e => void loadRemoteApplies(e.target.value)}
            />
          </Form.Item>
          <Form.Item
            name="applyNo"
            label="办件编码"
            rules={[{ required: true, whitespace: true, message: '请填写办件编码' }]}
          >
            <AutoComplete
              popupMatchSelectWidth={380}
              onFocus={() => void loadRemoteApplies(String(form.getFieldValue('userId') || ''))}
              onSelect={value => {
                const selectedApplyNo = String(value || '').trim();
                const uid = String(form.getFieldValue('userId') || '').trim();
                if (selectedApplyNo && uid) {
                  void fetchCase(selectedApplyNo, uid, false);
                }
              }}
              filterOption={(inputValue, option) => {
                const q = inputValue.trim().toLowerCase();
                if (!q) return true;
                return String(option?.value || '').toLowerCase().includes(q);
              }}
              options={(() => {
                const seen = new Set<string>();
                const list: string[] = [];
                for (const item of remoteApplies) {
                  if (!seen.has(item.applyNo)) {
                    seen.add(item.applyNo);
                    list.push(item.applyNo);
                  }
                }
                for (const cached of cachedHistory) {
                  if (cached.env === 'test' && !seen.has(cached.applyNo)) {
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
          {fetchError && <ErrorState message={fetchError} />}
        </Form>
      </Modal>
    </>
  );
}

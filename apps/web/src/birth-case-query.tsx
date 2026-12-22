import { useEffect, useMemo, useRef, useState } from 'react';
import { CopyOutlined, DownloadOutlined, EyeOutlined, PlusOutlined, SwapOutlined } from '@ant-design/icons';
import { AutoComplete, Button, Checkbox, Form, Input, Modal, Segmented, Select, Space, Table, Tag, message } from 'antd';
import type {
  BirthCompareApplyItem,
  BirthCompareCaseResult,
  DataRecord,
  LoginAccount,
  LoginEnv,
} from '@zhiban/contracts';
import { api, binary, errorMessage, saveFile } from './api.ts';
import { ErrorState, FieldValue, FilePreview, Section } from './components.tsx';
import {
  BASE_INFO_FIELD_MAP,
  FIELD_DATA_MAP,
  ITEM_CODE_ORDER,
  ITEM_NAME_MAP,
  MAIN_FIELD_MAP,
} from './birth-compare-fields.ts';
import { normalizeItemCode } from './birth-compare.tsx';

const PLACEHOLDER_ITEM_CODES = new Set(['own-use-code1', 'own-use-code2']);

type RawBornMaterial = {
  id?: string;
  stuffCode?: string;
  stuffName?: string;
  fileId?: string;
  fileName?: string;
  signatureStatus?: string;
  commitTime?: string;
};

type RawBornItem = {
  itemCode?: string;
  itemName?: string;
  subApplyNo?: string;
  baseInfo?: DataRecord | null;
  fieldData?: DataRecord | null;
  materialList?: RawBornMaterial[] | null;
};

type ParsedMaterial = {
  key: string;
  itemName?: string;
  stuffCode: string;
  stuffName: string;
  fileId: string;
  fileName: string;
};

type ParsedItem = {
  key: string;
  itemCode: string;
  itemName: string;
  status: string;
  baseInfo: DataRecord;
  fieldData: DataRecord;
  materials: ParsedMaterial[];
};

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

function statusColor(status: string): string {
  if (/办结|完成/.test(status)) return 'green';
  if (/退回|驳回|失败|不通过/.test(status)) return 'red';
  if (/待/.test(status)) return 'orange';
  return 'blue';
}

async function copyText(text: string, tip: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.success(tip);
  } catch {
    message.error('复制失败，请手动选中复制');
  }
}

function parseMaterialList(list: RawBornMaterial[] | null | undefined, prefix: string, itemName?: string): ParsedMaterial[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(m => m && typeof m === 'object')
    .map((m, idx) => ({
      key: `${prefix}_${m.fileId || m.id || idx}_${idx}`,
      ...(itemName ? { itemName } : {}),
      stuffCode: String(m.stuffCode || '').trim(),
      stuffName: String(m.stuffName || m.fileName || '未命名材料').trim(),
      fileId: String(m.fileId || '').trim(),
      fileName: String(m.fileName || m.stuffName || '材料').trim(),
    }));
}

function sortItemRank(code: string): number {
  const idx = ITEM_CODE_ORDER.indexOf(code);
  return idx >= 0 ? idx : 999;
}

export function BirthCaseQueryPage({ accounts }: { accounts: LoginAccount[] }) {
  const [loaded, setLoaded] = useState<BirthCompareCaseResult | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalEnv, setModalEnv] = useState<LoginEnv>('test');
  const [accountPick, setAccountPick] = useState<string>(accounts[0]?.id || '__custom__');
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [form] = Form.useForm<{ applyNo: string; userId: string }>();

  const [cachedHistory, setCachedHistory] = useState<BirthCompareCaseResult[]>([]);
  const [remoteApplies, setRemoteApplies] = useState<BirthCompareApplyItem[]>([]);
  const [appliesBusy, setAppliesBusy] = useState(false);

  const [selectedNavKey, setSelectedNavKey] = useState<string>('main');
  const [fieldKeyword, setFieldKeyword] = useState('');
  const [hideEmpty, setHideEmpty] = useState(false);
  const [fileBusyKey, setFileBusyKey] = useState('');
  const [preview, setPreview] = useState<{ blob: Blob; name: string } | null>(null);

  const pending = useRef<AbortController | null>(null);
  const appliesPending = useRef<AbortController | null>(null);
  const filePending = useRef<AbortController | null>(null);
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
    return () => {
      pending.current?.abort();
      appliesPending.current?.abort();
      filePending.current?.abort();
    };
  }, []);

  async function loadRemoteApplies(targetEnv: LoginEnv, userId: string, force = false) {
    const trimmedUserId = userId.trim();
    const key = `${targetEnv}:${trimmedUserId}`;
    if (!trimmedUserId) {
      setRemoteApplies([]);
      lastAppliesKey.current = '';
      return;
    }
    if (!force && lastAppliesKey.current === key) return;
    lastAppliesKey.current = key;
    appliesPending.current?.abort();
    const controller = new AbortController();
    appliesPending.current = controller;
    setAppliesBusy(true);
    try {
      const list = await api<BirthCompareApplyItem[]>(
        '/birth/compare-applies',
        { env: targetEnv, userId: trimmedUserId },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setRemoteApplies(list);
    } catch {
      if (!controller.signal.aborted) setRemoteApplies([]);
    } finally {
      if (!controller.signal.aborted) setAppliesBusy(false);
    }
  }

  function openModal() {
    setFetchError('');
    const targetEnv: LoginEnv = loaded?.env || modalEnv || 'test';
    const defaultAcc = accounts[0];
    const targetUserId = loaded?.userId || defaultAcc?.userId || '';
    const matchedAcc = accounts.find(a => a.userId === targetUserId);
    setModalEnv(targetEnv);
    setAccountPick(matchedAcc ? matchedAcc.id : '__custom__');
    form.resetFields();
    form.setFieldsValue({
      applyNo: loaded?.applyNo || '',
      userId: targetUserId,
    });
    setModalOpen(true);
    if (targetUserId) void loadRemoteApplies(targetEnv, targetUserId, true);
    else setRemoteApplies([]);
  }

  async function fetchCase(targetEnv: LoginEnv, code: string, userId: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setFetching(true);
    setFetchError('');
    try {
      const res = await api<BirthCompareCaseResult>(
        '/birth/compare-case',
        { env: targetEnv, applyNo: code, userId, forceRefresh: false },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setLoaded(res);
      setModalOpen(false);
      setFieldKeyword('');
      setHideEmpty(false);
      setSelectedNavKey('main');
      void loadCachedHistory();
    } catch (err) {
      if (!controller.signal.aborted) setFetchError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setFetching(false);
    }
  }

  async function handleModalOk() {
    try {
      const values = await form.validateFields();
      await fetchCase(modalEnv, values.applyNo.trim(), values.userId.trim());
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
    }
  }

  const parsed = useMemo(() => {
    if (!loaded) return null;
    const rawMain = loaded.caseData.main && typeof loaded.caseData.main === 'object' ? (loaded.caseData.main as DataRecord) : {};
    const rawItems = Array.isArray(loaded.caseData.items) ? (loaded.caseData.items as RawBornItem[]) : [];
    const items: ParsedItem[] = rawItems
      .filter(it => {
        const rawCode = typeof it?.itemCode === 'string' ? it.itemCode.trim() : '';
        if (!rawCode) return false;
        const mats = Array.isArray(it.materialList) ? it.materialList : [];
        if (PLACEHOLDER_ITEM_CODES.has(rawCode) && mats.length === 0) return false;
        return true;
      })
      .map((it, idx) => {
        const code = normalizeItemCode(String(it.itemCode || '').trim());
        const itemName = ITEM_NAME_MAP[code] || String(it.itemName || code).trim();
        const baseInfo = it.baseInfo && typeof it.baseInfo === 'object' ? it.baseInfo : {};
        const fieldData = it.fieldData && typeof it.fieldData === 'object' ? it.fieldData : {};
        const status = typeof baseInfo.status === 'string' && baseInfo.status.trim() ? baseInfo.status.trim() : '';
        return {
          key: `${code}_${idx}`,
          itemCode: code,
          itemName,
          status,
          baseInfo,
          fieldData,
          materials: parseMaterialList(it.materialList, code, itemName),
        };
      })
      .sort((a, b) => sortItemRank(a.itemCode) - sortItemRank(b.itemCode));

    const orphanMaterials = parseMaterialList(
      loaded.caseData.orphanMaterialList as RawBornMaterial[] | undefined,
      'orphan',
      '公共材料',
    );
    const allMaterials = [...items.flatMap(it => it.materials), ...orphanMaterials];

    return { main: rawMain, items, orphanMaterials, allMaterials };
  }, [loaded]);

  async function openMaterial(mat: ParsedMaterial, previewMode: boolean) {
    if (!loaded) return;
    if (!mat.fileId) {
      message.warning('该材料缺少 fileId，无法下载');
      return;
    }
    filePending.current?.abort();
    const controller = new AbortController();
    filePending.current = controller;
    const busyId = `${mat.key}:${previewMode ? 'preview' : 'download'}`;
    setFileBusyKey(busyId);
    try {
      const blob = await binary(
        '/birth/material-download',
        {
          env: loaded.env,
          userId: loaded.userId,
          fileId: mat.fileId,
          fileName: mat.fileName,
          preview: previewMode,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (previewMode) {
        setPreview({ blob, name: mat.fileName });
      } else {
        saveFile(blob, mat.fileName);
      }
    } catch (err) {
      if (!controller.signal.aborted) message.error(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setFileBusyKey('');
    }
  }

  const selectedItem = useMemo(
    () => (parsed ? parsed.items.find(it => it.key === selectedNavKey) || null : null),
    [parsed, selectedNavKey],
  );

  function renderFieldGrid(record: DataRecord, labelMap: Record<string, string>, filter?: { keyword: string; hideEmpty: boolean }) {
    const entries = Object.entries(record || {});
    const kw = (filter?.keyword || '').trim().toLowerCase();
    const visible = entries.filter(([key, val]) => {
      if (filter?.hideEmpty && isEmptyValue(val)) return false;
      if (!kw) return true;
      const label = labelMap[key] || '';
      const valStr = isEmptyValue(val) ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val);
      return key.toLowerCase().includes(kw) || label.toLowerCase().includes(kw) || valStr.toLowerCase().includes(kw);
    });
    if (visible.length === 0) return <span className="muted">暂无数据</span>;
    return (
      <dl className="data-grid">
        {visible.map(([key, value]) => {
          const label = labelMap[key];
          return (
            <div key={key}>
              <dt>
                <span>{label || key}</span>
                {label && <span className="bcq-dt-key mono">{key}</span>}
              </dt>
              <dd className={isEmptyValue(value) ? 'muted' : ''}>
                {isEmptyValue(value) ? '—' : <FieldValue value={value} label={key} />}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }

  function renderMaterialsTable(list: ParsedMaterial[], showItemCol: boolean) {
    if (!list.length) return <span className="muted">暂无材料</span>;
    return (
      <Table<ParsedMaterial>
        size="small"
        rowKey="key"
        pagination={false}
        dataSource={list}
        columns={[
          ...(showItemCol
            ? [{ title: '所属事项', dataIndex: 'itemName', width: 170 }]
            : []),
          { title: '材料名称', dataIndex: 'stuffName' },
          { title: '文件名称', dataIndex: 'fileName', render: (v: string) => <span className="muted">{v}</span> },
          {
            title: '操作',
            width: 140,
            render: (_, row) => (
              <Space size={4}>
                <Button
                  type="link"
                  size="small"
                  icon={<EyeOutlined aria-hidden />}
                  loading={fileBusyKey === `${row.key}:preview`}
                  disabled={!row.fileId || Boolean(fileBusyKey)}
                  onClick={() => void openMaterial(row, true)}
                >
                  预览
                </Button>
                <Button
                  type="link"
                  size="small"
                  icon={<DownloadOutlined aria-hidden />}
                  loading={fileBusyKey === `${row.key}:download`}
                  disabled={!row.fileId || Boolean(fileBusyKey)}
                  onClick={() => void openMaterial(row, false)}
                >
                  下载
                </Button>
              </Space>
            ),
          },
        ]}
      />
    );
  }

  return (
    <>
      <div className="page-title">
        <h1>办件查询</h1>
        {loaded && (
          <Button icon={<SwapOutlined aria-hidden />} onClick={openModal}>
            切换办件
          </Button>
        )}
      </div>

      {!loaded ? (
        <Section title="选择办件">
          <div className="complete-empty-wrap">
            <button type="button" className="compare-add-card" onClick={openModal}>
              <PlusOutlined className="compare-add-icon" />
              <span>选择办件</span>
              <small>输入办件编码与用户 ID</small>
            </button>
          </div>
        </Section>
      ) : parsed ? (
        <div className="bcq-split">
          <aside className="bcq-nav-card">
            <div className="bcq-nav-head">
              <button
                type="button"
                className="bcq-apply-copy mono"
                title="点击复制办件编码"
                onClick={() => void copyText(loaded.applyNo, '已复制办件编码')}
              >
                {loaded.applyNo}
              </button>
              <span className="muted" style={{ fontSize: 12 }}>{parsed.items.length} 项</span>
            </div>
            <div className="bcq-nav-list">
              <button
                type="button"
                className={`bcq-nav-btn ${selectedNavKey === 'main' ? 'is-active' : ''}`}
                onClick={() => {
                  setSelectedNavKey('main');
                  setFieldKeyword('');
                }}
              >
                <span className="bcq-nav-name">主表信息</span>
              </button>
              {parsed.items.map(it => (
                <button
                  key={it.key}
                  type="button"
                  className={`bcq-nav-btn ${selectedNavKey === it.key ? 'is-active' : ''}`}
                  onClick={() => {
                    setSelectedNavKey(it.key);
                    setFieldKeyword('');
                  }}
                >
                  <span className="bcq-nav-name" title={it.itemName}>{it.itemName}</span>
                  {it.status && (
                    <Tag color={statusColor(it.status)} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {it.status}
                    </Tag>
                  )}
                </button>
              ))}
              {parsed.orphanMaterials.length > 0 && (
                <button
                  type="button"
                  className={`bcq-nav-btn ${selectedNavKey === 'orphan' ? 'is-active' : ''}`}
                  onClick={() => setSelectedNavKey('orphan')}
                >
                  <span className="bcq-nav-name">其他公共材料</span>
                  <span className="muted" style={{ fontSize: 11 }}>{parsed.orphanMaterials.length}</span>
                </button>
              )}
            </div>
          </aside>

          <div className="bcq-detail-col">
            {selectedNavKey === 'main' || (!selectedItem && selectedNavKey !== 'orphan') ? (
              <Section
                title={
                  <Space size={8}>
                    <span>基本信息</span>
                    <span className="section-count">{Object.keys(parsed.main).length} 项</span>
                  </Space>
                }
                extra={
                  <Button
                    size="small"
                    icon={<CopyOutlined aria-hidden />}
                    onClick={() => void copyText(JSON.stringify(parsed.main, null, 2), '已复制主表 JSON')}
                  >
                    复制 JSON
                  </Button>
                }
              >
                {renderFieldGrid(parsed.main, MAIN_FIELD_MAP)}
              </Section>
            ) : selectedNavKey === 'orphan' ? (
              <Section
                title={
                  <Space size={8}>
                    <span>其他公共材料</span>
                    <span className="section-count">{parsed.orphanMaterials.length} 份</span>
                  </Space>
                }
              >
                {renderMaterialsTable(parsed.orphanMaterials, false)}
              </Section>
            ) : selectedItem ? (
              <>
                <Section
                  title={
                    <Space size={8}>
                      <span>基本信息</span>
                      {selectedItem.status && (
                        <Tag color={statusColor(selectedItem.status)} style={{ marginInlineEnd: 0 }}>
                          {selectedItem.status}
                        </Tag>
                      )}
                    </Space>
                  }
                >
                  {renderFieldGrid(selectedItem.baseInfo, BASE_INFO_FIELD_MAP)}
                </Section>

                <Section
                  title={
                    <Space size={8}>
                      <span>办件数据</span>
                      <span className="section-count">{Object.keys(selectedItem.fieldData).length} 项</span>
                    </Space>
                  }
                  extra={
                    Object.keys(selectedItem.fieldData).length > 0 ? (
                      <Space wrap size={10}>
                        <Checkbox checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)}>
                          隐藏空值
                        </Checkbox>
                        <Input.Search
                          allowClear
                          size="small"
                          placeholder="筛选字段或值"
                          value={fieldKeyword}
                          onChange={e => setFieldKeyword(e.target.value)}
                          style={{ width: 190 }}
                        />
                        <Button
                          size="small"
                          icon={<CopyOutlined aria-hidden />}
                          onClick={() => void copyText(JSON.stringify(selectedItem.fieldData, null, 2), '已复制办件数据 JSON')}
                        >
                          复制 JSON
                        </Button>
                      </Space>
                    ) : undefined
                  }
                >
                  {renderFieldGrid(selectedItem.fieldData, FIELD_DATA_MAP[selectedItem.itemCode] || {}, {
                    keyword: fieldKeyword,
                    hideEmpty,
                  })}
                </Section>

                <Section
                  title={
                    <Space size={8}>
                      <span>材料</span>
                      <span className="section-count">{selectedItem.materials.length} 份</span>
                    </Space>
                  }
                >
                  {renderMaterialsTable(selectedItem.materials, false)}
                </Section>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <Modal
        title="获取办件"
        open={modalOpen}
        onCancel={() => {
          pending.current?.abort();
          setFetching(false);
          setModalOpen(false);
        }}
        onOk={() => void handleModalOk()}
        okText="查询办件"
        cancelText="取消"
        confirmLoading={fetching}
        maskClosable={!fetching}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="code-form">
          <Form.Item label="执行环境">
            <Segmented
              value={modalEnv}
              onChange={v => {
                const nextEnv = v as LoginEnv;
                setModalEnv(nextEnv);
                setFetchError('');
                const uid = String(form.getFieldValue('userId') || '').trim();
                if (uid) void loadRemoteApplies(nextEnv, uid, true);
              }}
              options={[
                { label: '测试环境', value: 'test' },
                { label: '生产环境', value: 'production' },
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
                  if (value === '__custom__') {
                    form.setFieldValue('userId', '');
                    setRemoteApplies([]);
                    lastAppliesKey.current = '';
                  } else {
                    const acc = accounts.find(a => a.id === value);
                    if (acc) {
                      form.setFieldValue('userId', acc.userId);
                      void loadRemoteApplies(modalEnv, acc.userId, true);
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
              onBlur={e => void loadRemoteApplies(modalEnv, e.target.value)}
            />
          </Form.Item>
          <Form.Item
            name="applyNo"
            label="办件编码"
            rules={[{ required: true, whitespace: true, message: '请填写办件编码' }]}
          >
            <AutoComplete
              popupMatchSelectWidth={380}
              onFocus={() => void loadRemoteApplies(modalEnv, String(form.getFieldValue('userId') || ''))}
              onSelect={value => {
                const selectedApplyNo = String(value || '').trim();
                const uid = String(form.getFieldValue('userId') || '').trim();
                if (selectedApplyNo && uid) {
                  void fetchCase(modalEnv, selectedApplyNo, uid);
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
                  if (cached.env === modalEnv && !seen.has(cached.applyNo)) {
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

      <FilePreview file={preview} close={() => setPreview(null)} />
    </>
  );
}

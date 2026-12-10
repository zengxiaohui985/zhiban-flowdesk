import { useEffect, useRef, useState } from 'react';
import { ArrowLeftOutlined, CopyOutlined, DownloadOutlined, EyeOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Checkbox, Form, Input, Select, Space, Spin, Table, Tag, message } from 'antd';
import type { Bootstrap, BookData, BookInput, CaseRecord, CaseResult, Material, QueryHistoryItem, Resource, ConnectionSettings } from '@zhiban/contracts';
import { ConnectionToolbar } from './connections.tsx';
import { api, binary, errorMessage, saveFile } from './api.ts';
import { DataGrid, ErrorState, FieldValue, FilePreview, HistoryInput, InitialState, Section, shown } from './components.tsx';

const CASE_INFO_FIELDS = [
  'applyNo',
  'itemCode',
  'itemName',
  'userId',
  'targetName',
  'licenseType',
  'licenseNo',
  'mobile',
  'opTime',
  'sbTime',
] as const;

function statusColor(status: unknown): string {
  const text = String(status || '');
  if (/办结|完成/.test(text)) return 'green';
  if (/退回|驳回|失败|不通过/.test(text)) return 'red';
  if (/待/.test(text)) return 'orange';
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

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

function DynamicInfoSection({ info }: { info: unknown }) {
  const [keyword, setKeyword] = useState('');
  const [hideEmpty, setHideEmpty] = useState(false);

  const isPlainObj = !!info && typeof info === 'object' && !Array.isArray(info);
  const allEntries = isPlainObj ? Object.entries(info as Record<string, unknown>) : [];
  const trimmed = keyword.trim().toLowerCase();
  const filteredEntries = allEntries.filter(([key, value]) => {
    if (hideEmpty && isEmptyValue(value)) return false;
    if (!trimmed) return true;
    const valStr = isEmptyValue(value) ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return key.toLowerCase().includes(trimmed) || valStr.toLowerCase().includes(trimmed);
  });

  return (
    <Section
      title={
        <Space size={8}>
          <span>申报信息</span>
          {allEntries.length > 0 && (
            <span className="section-count">
              {filteredEntries.length === allEntries.length
                ? `共 ${allEntries.length} 项`
                : `${filteredEntries.length} / ${allEntries.length} 项`}
            </span>
          )}
        </Space>
      }
      extra={
        allEntries.length > 0 ? (
          <Space wrap size={10}>
            <Checkbox checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)}>
              隐藏空值
            </Checkbox>
            <Input.Search
              allowClear
              size="small"
              placeholder="筛选 key 或值"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              style={{ width: 200 }}
            />
            <Button
              size="small"
              icon={<CopyOutlined aria-hidden />}
              onClick={() => void copyText(JSON.stringify(info, null, 2), '已复制申报信息 JSON')}
            >
              复制 JSON
            </Button>
          </Space>
        ) : undefined
      }
    >
      {!isPlainObj ? (
        info ? <FieldValue value={info} label="info" /> : <span className="muted">暂无申报信息</span>
      ) : allEntries.length === 0 ? (
        <span className="muted">暂无申报信息</span>
      ) : filteredEntries.length === 0 ? (
        <span className="muted">未匹配到字段</span>
      ) : (
        <dl className="data-grid">
          {filteredEntries.map(([key, value]) => (
            <div key={key}>
              <dt className="mono">{key}</dt>
              <dd className={isEmptyValue(value) ? 'muted' : ''}>
                {isEmptyValue(value) ? '—' : <FieldValue value={value} label={key} />}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Section>
  );
}

export function CasePage({ bootstrap, applyNo, back, onConnectionsChange }: { bootstrap: Bootstrap; applyNo?: string; back?: () => void; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<{ applyNo: string }>();
  const [result, setResult] = useState<CaseResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fileBusy, setFileBusy] = useState('');
  const [fileError, setFileError] = useState('');
  const [preview, setPreview] = useState<{ blob: Blob; name: string } | null>(null);
  const [materialCache, setMaterialCache] = useState<Record<string, Resource<Material[]>>>({});
  const [materialsBusy, setMaterialsBusy] = useState(false);
  const [history, setHistory] = useState<QueryHistoryItem[]>([]);

  async function loadHistory() {
    try {
      setHistory(await api<QueryHistoryItem[]>('/query-history/case'));
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadHistory();
  }, []);
  const pending = useRef<AbortController | null>(null);
  const filePending = useRef<AbortController | null>(null);
  const materialPending = useRef<AbortController | null>(null);
  const previousRevision = useRef(bootstrap.connections?.revision);

  useEffect(() => () => {
    pending.current?.abort();
    filePending.current?.abort();
    materialPending.current?.abort();
  }, []);

  async function search(values: { applyNo: string }) {
    const code = values.applyNo.trim();
    if (!code) return;
    pending.current?.abort();
    filePending.current?.abort();
    materialPending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    setFileError('');
    setFileBusy('');
    setMaterialCache({});
    setMaterialsBusy(false);
    try {
      const data = await api<CaseResult>('/cases/query', { applyNo: code }, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setResult(data);
        void loadHistory();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function jumpToApplyNo(targetApplyNo: string) {
    form.setFieldsValue({ applyNo: targetApplyNo });
    void search({ applyNo: targetApplyNo });
  }

  useEffect(() => {
    if (applyNo) {
      form.setFieldsValue({ applyNo });
      void search({ applyNo });
    }
  }, [applyNo]);

  function clear() {
    pending.current?.abort();
    filePending.current?.abort();
    materialPending.current?.abort();
    setResult(null);
    setError('');
    setFileError('');
    setBusy(false);
    setFileBusy('');
    setMaterialCache({});
    setMaterialsBusy(false);
    setPreview(null);
  }

  useEffect(() => {
    if (previousRevision.current !== bootstrap.connections?.revision) {
      previousRevision.current = bootstrap.connections?.revision;
      clear();
    }
  }, [bootstrap.connections?.revision]);

  async function retryBase() {
    if (!result) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const data = await api<CaseRecord[]>('/cases/base', { applyNo: result.applyNo }, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setResult(old => old && ({ ...old, records: { status: 'ready', data } }));
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setResult(old => old && ({ ...old, records: { status: 'error', error: { code: 'RETRY_FAILED', message: errorMessage(err) } } }));
      }
    }
  }

  async function loadMaterials(targetApplyNo: string) {
    materialPending.current?.abort();
    const controller = new AbortController();
    materialPending.current = controller;
    setMaterialsBusy(true);
    try {
      const data = await api<Material[]>('/cases/materials', { applyNo: targetApplyNo }, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setMaterialCache(old => ({ ...old, [targetApplyNo]: { status: 'ready', data } }));
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setMaterialCache(old => ({ ...old, [targetApplyNo]: { status: 'error', error: { code: 'MATERIAL_FAILED', message: errorMessage(err) } } }));
      }
    } finally {
      if (!controller.signal.aborted) setMaterialsBusy(false);
    }
  }

  async function file(material: Material, action: 'preview' | 'download') {
    filePending.current?.abort();
    const controller = new AbortController();
    filePending.current = controller;
    setFileBusy(material.stuffId + action);
    setFileError('');
    try {
      const blob = await binary('/cases/material-file', { stuffId: material.stuffId, filename: material.filename, preview: action === 'preview' }, controller.signal);
      if (controller.signal.aborted) return;
      if (action === 'preview') setPreview({ blob, name: material.filename });
      else saveFile(blob, material.filename);
    } catch (err) {
      if (!controller.signal.aborted) setFileError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setFileBusy('');
    }
  }

  const records = result?.records.status === 'ready' ? result.records.data : [];
  const mainRecord = records.find(row => row.applyNo === result?.applyNo) || records[0];
  const isJoint = !!mainRecord && (
    mainRecord.type === '综合'
      ? true
      : mainRecord.type === '单部门'
        ? false
        : (/^L/i.test(mainRecord.applyNo) || records.length > 1)
  );
  const subRecords = isJoint ? records.filter(row => row !== mainRecord) : [];
  const parentApplyNo = !isJoint && typeof mainRecord?.parentApplyNo === 'string' && mainRecord.parentApplyNo.trim()
    ? mainRecord.parentApplyNo.trim()
    : '';
  const caseTypeLabel = isJoint ? '联办件' : (parentApplyNo || mainRecord?.subApply === '1') ? '子办件' : '单事项';
  const materialApplyNo = !isJoint ? (mainRecord?.applyNo || result?.applyNo) : undefined;
  const materials = materialApplyNo
    ? materialCache[materialApplyNo] || (result?.applyNo === materialApplyNo ? result.materials : undefined)
    : undefined;

  return (
    <>
      <div className="page-title">
        <div>
          <h1>办件查询</h1>
        </div>
        {back && (
          <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={back}>
            返回办件本
          </Button>
        )}
      </div>

      <ConnectionToolbar system="cases" settings={bootstrap.connections} change={onConnectionsChange} />

      <div className="query-card">
        <Form
          form={form}
          layout="vertical"
          onFinish={search}
          onValuesChange={clear}
          initialValues={{ applyNo: applyNo || bootstrap.defaults.applyNo }}
        >
          <Form.Item label="办件编码" name="applyNo" rules={[{ required: true, whitespace: true, message: '请输入办件编码' }]}>
            <HistoryInput
              placeholder="请输入办件编码"
              items={history}
              onPick={item => {
                const code = typeof item.params.applyNo === 'string' ? item.params.applyNo : item.title;
                jumpToApplyNo(code);
              }}
              onRemove={id => {
                void api('/query-history/case/' + id, undefined, { method: 'DELETE' }).then(() => setHistory(old => old.filter(h => h.id !== id))).catch(() => {});
              }}
            />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>
              查询
            </Button>
            {busy && (
              <Button type="text" onClick={() => { pending.current?.abort(); setBusy(false); }}>
                取消
              </Button>
            )}
          </Form.Item>
        </Form>
      </div>

      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && <div className="query-loading"><Spin description="正在查询办件信息" /></div>}
      {!result && !busy && !error && <InitialState text="输入办件编码，查看办件信息、申报信息与材料" />}

      {result && (
        <div className="results-stack">
          {/* 1. 办件信息（固定 10 个核心字段） */}
          {result.records.status === 'error' ? (
            <ErrorState message={result.records.error.message} retry={() => void retryBase()} />
          ) : !mainRecord ? (
            <Section title="办件信息">
              <InitialState text="未查询到办件" />
            </Section>
          ) : (
            <Section
              title={
                <Space size={8}>
                  <span>办件信息</span>
                  <Tag bordered={false} color={isJoint ? 'blue' : 'default'}>
                    {caseTypeLabel}
                  </Tag>
                  <Tag bordered={false} color={statusColor(mainRecord.displayStatus || mainRecord.status)}>
                    {shown(mainRecord.displayStatus || mainRecord.status)}
                  </Tag>
                </Space>
              }
              extra={
                parentApplyNo ? (
                  <Button size="small" onClick={() => jumpToApplyNo(parentApplyNo)}>
                    查看所属联办件
                  </Button>
                ) : undefined
              }
            >
              <DataGrid entries={CASE_INFO_FIELDS.map(key => [key, mainRecord[key]])} />
            </Section>
          )}

          {/* 2. 联办件 -> 子办件列表 */}
          {mainRecord && isJoint && (
            <Section
              title={
                <Space size={8}>
                  <span>子办件列表</span>
                  <span className="section-count">共 {subRecords.length} 项</span>
                </Space>
              }
            >
              <Table<CaseRecord>
                rowKey={(row, idx) => row.applyNo + idx}
                size="middle"
                pagination={false}
                dataSource={subRecords}
                scroll={{ x: 860 }}
                locale={{ emptyText: '暂无子办件' }}
                columns={[
                  { title: '事项', dataIndex: 'itemName', render: shown },
                  {
                    title: '办件编码',
                    dataIndex: 'applyNo',
                    width: 200,
                    render: (value: string) => (
                      <Space size={4}>
                        <span className="mono">{value}</span>
                        <Button
                          type="text"
                          size="small"
                          icon={<CopyOutlined aria-hidden />}
                          aria-label="复制办件编码"
                          onClick={() => void copyText(value, '已复制办件编码')}
                        />
                      </Space>
                    ),
                  },
                  {
                    title: '事项编码',
                    dataIndex: 'itemCode',
                    width: 240,
                    render: value => <span className="mono">{shown(value)}</span>,
                  },
                  {
                    title: '状态',
                    width: 110,
                    render: (_, row) => {
                      const text = shown(row.displayStatus || row.status);
                      return <Tag bordered={false} color={statusColor(text)}>{text}</Tag>;
                    },
                  },
                  {
                    title: '操作',
                    width: 80,
                    render: (_, row) => (
                      <Button type="link" size="small" onClick={() => jumpToApplyNo(row.applyNo)}>
                        查看
                      </Button>
                    ),
                  },
                ]}
              />
            </Section>
          )}

          {/* 3. 申报信息（动态 key/value 直接展示） */}
          {mainRecord && <DynamicInfoSection key={mainRecord.applyNo} info={mainRecord.info} />}

          {/* 4. 子办件 -> 办件材料 */}
          {mainRecord && !isJoint && (
            <Section
              title={
                <Space size={8}>
                  <span>办件材料</span>
                  {materials?.status === 'ready' && (
                    <span className="section-count">{materials.data.length} 个文件</span>
                  )}
                </Space>
              }
            >
              {!materials || materialsBusy ? (
                <div className="resource-loading"><Spin description="正在获取材料" /></div>
              ) : materials.status === 'error' ? (
                <ErrorState message={materials.error.message} retry={() => materialApplyNo && void loadMaterials(materialApplyNo)} />
              ) : (
                <>
                  {bootstrap.mode === 'sample' && <p className="sample-file-note">案例未附文件内容，暂不可预览或下载</p>}
                  {fileError && <ErrorState message={fileError} />}
                  <Table<Material>
                    rowKey="stuffId"
                    size="middle"
                    pagination={false}
                    dataSource={materials.data}
                    scroll={{ x: 900 }}
                    locale={{ emptyText: '暂无材料' }}
                    columns={[
                      { title: '材料名称', dataIndex: 'stuffName', width: 220 },
                      { title: '文件名称', dataIndex: 'filename', width: 190, render: value => <span className="file-name">{value}</span> },
                      { title: '状态', dataIndex: 'status', width: 80, render: value => <Tag bordered={false}>{shown(value)}</Tag> },
                      { title: '操作时间', dataIndex: 'opTime', width: 180, render: shown },
                      { title: '意见', dataIndex: 'suggestion', width: 120, render: shown },
                      {
                        title: '操作',
                        width: 150,
                        render: (_, material) => (
                          <Space>
                            <Button
                              size="small"
                              type="link"
                              icon={<EyeOutlined aria-hidden />}
                              disabled={bootstrap.mode === 'sample' || (!!fileBusy && fileBusy !== material.stuffId + 'preview')}
                              loading={fileBusy === material.stuffId + 'preview'}
                              onClick={() => file(material, 'preview')}
                            >
                              预览
                            </Button>
                            <Button
                              size="small"
                              type="link"
                              icon={<DownloadOutlined aria-hidden />}
                              disabled={bootstrap.mode === 'sample' || (!!fileBusy && fileBusy !== material.stuffId + 'download')}
                              loading={fileBusy === material.stuffId + 'download'}
                              onClick={() => file(material, 'download')}
                            >
                              下载
                            </Button>
                          </Space>
                        ),
                      },
                    ]}
                  />
                </>
              )}
            </Section>
          )}
        </div>
      )}

      <FilePreview file={preview} close={() => setPreview(null)} />
    </>
  );
}

export function BookPage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<{ targetNo: string }>();
  const [result, setResult] = useState<BookData | null>(null);
  const [lastInput, setLastInput] = useState<BookInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<string | null>(null);
  const [history, setHistory] = useState<QueryHistoryItem[]>([]);
  const pending = useRef<AbortController | null>(null);

  async function loadHistory() {
    try {
      setHistory(await api<QueryHistoryItem[]>('/query-history/book'));
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadHistory();
  }, []);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    pending.current?.abort();
    setBusy(false);
    setResult(null);
    setLastInput(null);
    setError('');
  }, [bootstrap.connections?.revision]);

  async function search(input: BookInput) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const value = await api<BookData>('/cases/book', input, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setResult(value);
        setLastInput(input);
        void loadHistory();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (detail) return <CasePage bootstrap={bootstrap} applyNo={detail} back={() => setDetail(null)} onConnectionsChange={onConnectionsChange} />;

  return (
    <>
      <div className="page-title">
        <div>
          <h1>办件本</h1>
        </div>
      </div>
      <ConnectionToolbar system="cases" settings={bootstrap.connections} change={onConnectionsChange} />
      <div className="query-card">
        <Form
          form={form}
          layout="vertical"
          initialValues={{ targetNo: bootstrap.defaults.targetNo }}
          onFinish={values => search({ ...values, pageNo: 1, pageSize: bootstrap.sample?.pageSize || 10 })}
          onValuesChange={() => {
            pending.current?.abort();
            setBusy(false);
            setResult(null);
            setLastInput(null);
            setError('');
          }}
        >
          <Form.Item name="targetNo" label="身份证号 / 统一社会信用代码" rules={[{ required: true, whitespace: true, message: '请输入身份证号或统一社会信用代码' }]}>
            <HistoryInput
              placeholder="请输入身份证号或统一社会信用代码"
              items={history}
              onPick={item => {
                const targetNo = typeof item.params.targetNo === 'string' ? item.params.targetNo : item.title;
                const pageSize = typeof item.params.pageSize === 'number' ? item.params.pageSize : (bootstrap.sample?.pageSize || 10);
                form.setFieldsValue({ targetNo });
                void search({ targetNo, pageNo: 1, pageSize });
              }}
              onRemove={id => {
                void api('/query-history/book/' + id, undefined, { method: 'DELETE' }).then(() => setHistory(old => old.filter(h => h.id !== id))).catch(() => {});
              }}
            />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>
              查询
            </Button>
          </Form.Item>
        </Form>
      </div>
      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && <div className="query-loading"><Spin description="正在查询办件" /></div>}
      {result && (
        <Section title="办件列表" extra={<span className="muted">共 {result.totalCount} 条</span>}>
          <Table<CaseRecord>
            rowKey={(row, index) => (row.applyId as string) || row.applyNo + index}
            size="middle"
            pagination={false}
            scroll={{ x: 1060 }}
            dataSource={result.apply}
            locale={{ emptyText: '未查询到办件' }}
            columns={[
              { title: '办件编码', dataIndex: 'applyNo', width: 170, render: value => <span className="mono">{value}</span> },
              { title: '事项名称', dataIndex: 'itemName', width: 240 },
              { title: '办理对象', dataIndex: 'targetName', width: 145, render: shown },
              { title: '状态', width: 100, render: (_, row) => <Tag bordered={false} color={statusColor(row.displayStatus || row.status)}>{shown(row.displayStatus || row.status)}</Tag> },
              { title: '办理部门', dataIndex: 'opDepartName', width: 200, render: shown },
              { title: '申报时间', dataIndex: 'sbTime', width: 180, render: shown },
              {
                title: '操作',
                width: 80,
                render: (_, row) => (
                  <Button
                    type="link"
                    size="small"
                    disabled={!!bootstrap.sample && !bootstrap.sample.detailApplyNos.includes(row.applyNo)}
                    title={bootstrap.sample && !bootstrap.sample.detailApplyNos.includes(row.applyNo) ? '未提供这条办件的详情案例' : undefined}
                    onClick={() => setDetail(row.applyNo)}
                  >
                    查看
                  </Button>
                ),
              },
            ]}
          />
          <div className="book-pagination">
            <span className="muted">本页 {result.apply.length} 条{bootstrap.mode === 'sample' ? ' · 案例仅提供此页' : ''}</span>
            <Space wrap>
              <Select
                aria-label="每页条数"
                disabled={bootstrap.mode === 'sample'}
                value={lastInput?.pageSize}
                options={[10, 20, 50].map(value => ({ value, label: `${value} 条 / 页` }))}
                onChange={pageSize => lastInput && search({ ...lastInput, pageNo: 1, pageSize })}
              />
              <Button disabled={bootstrap.mode === 'sample' || !lastInput || lastInput.pageNo <= 1} onClick={() => lastInput && search({ ...lastInput, pageNo: lastInput.pageNo - 1 })}>
                上一页
              </Button>
              <span>第 {lastInput?.pageNo} / {result.totalPage} 页</span>
              <Button disabled={bootstrap.mode === 'sample' || !lastInput || lastInput.pageNo >= result.totalPage} onClick={() => lastInput && search({ ...lastInput, pageNo: lastInput.pageNo + 1 })}>
                下一页
              </Button>
            </Space>
          </div>
        </Section>
      )}
      {!result && !busy && !error && <InitialState text="输入身份证号或信用代码，查看相关办件" />}
    </>
  );
}

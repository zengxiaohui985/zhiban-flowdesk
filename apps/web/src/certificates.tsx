import { useEffect, useRef, useState } from 'react';
import { SearchOutlined, ZoomInOutlined } from '@ant-design/icons';
import { Button, Collapse, Form, Select, Space, Spin, Table, Tabs, Tag } from 'antd';
import type { Bootstrap, Certificate, CertInput, CertResult, DataRecord, QueryHistoryItem, ConnectionSettings } from '@zhiban/contracts';
import { ConnectionToolbar } from './connections.tsx';
import { api, ApiError, binary, errorMessage } from './api.ts';
import { DataGrid, DataView, ErrorState, FilePreview, HistoryInput, InitialState, OriginalView, Section, shown } from './components.tsx';
type Loaded<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string; code?: string };
type CertificateResources = { original?: Loaded<DataRecord>; thumbnail?: Loaded<{ blob: Blob; url: string }> };
export function CertificatePage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<CertInput>();
  const [result, setResult] = useState<CertResult | null>(null), [selected, setSelected] = useState(''), [resources, setResources] = useState<Record<string, CertificateResources>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [preview, setPreview] = useState<{ blob: Blob; name: string } | null>(null);
  const [history, setHistory] = useState<QueryHistoryItem[]>([]);
  const queryPending = useRef<AbortController | null>(null), resourcePending = useRef<AbortController | null>(null), urls = useRef(new Set<string>());
  async function loadHistory() {
    try { setHistory(await api<QueryHistoryItem[]>('/query-history/cert')); } catch { /* ignore */ }
  }
  useEffect(() => { void loadHistory(); }, []);
  const title = (record: Certificate) => bootstrap.codes.find(type => type.code === record.catMainCode)?.name || `未维护类型 · ${record.catMainCode}`;
  const cleanup = () => { for (const url of urls.current) URL.revokeObjectURL(url); urls.current.clear(); };
  useEffect(() => () => { queryPending.current?.abort(); resourcePending.current?.abort(); cleanup(); }, []);
  function clear() { queryPending.current?.abort(); resourcePending.current?.abort(); cleanup(); setResult(null); setResources({}); setSelected(''); setError(''); setBusy(false); setPreview(null); }
  useEffect(() => { clear(); }, [bootstrap.connections?.revision]);
  async function search(input: CertInput) {
    clear(); const controller = new AbortController(); queryPending.current = controller; setBusy(true);
    try { const value = await api<CertResult>('/certificates/query', input, { signal: controller.signal }); if (!controller.signal.aborted) { setResult(value); setSelected(value.certificates[0]?.certUuid || ''); void loadHistory(); } }
    catch (error) { if (!controller.signal.aborted) setError(errorMessage(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function load(kind: 'original' | 'thumbnail', queryId: string, certUuid: string, controller: AbortController) {
    setResources(old => ({ ...old, [certUuid]: { ...old[certUuid], [kind]: { status: 'loading' } } }));
    try {
      let data: DataRecord | { blob: Blob; url: string };
      if (kind === 'original') data = await api<DataRecord>('/certificates/original', { queryId, certUuid }, { signal: controller.signal });
      else { const blob = await binary('/certificates/thumbnail', { queryId, certUuid }, controller.signal); if (controller.signal.aborted) return; const url = URL.createObjectURL(blob); urls.current.add(url); data = { blob, url }; }
      if (!controller.signal.aborted) setResources(old => ({ ...old, [certUuid]: { ...old[certUuid], [kind]: { status: 'ready', data } } }));
    } catch (error) {
      if (!controller.signal.aborted) setResources(old => ({ ...old, [certUuid]: { ...old[certUuid], [kind]: { status: 'error', message: errorMessage(error), code: error instanceof ApiError ? error.code : undefined } } }));
    }
  }
  useEffect(() => {
    resourcePending.current?.abort();
    if (!result || !selected) return;
    const controller = new AbortController(); resourcePending.current = controller;
    for (const kind of ['original', 'thumbnail'] as const) if (!resources[selected]?.[kind] || resources[selected][kind]?.status === 'loading') void load(kind, result.queryId, selected, controller);
    return () => controller.abort();
  }, [result?.queryId, selected]);
  function retry(kind: 'original' | 'thumbnail') { if (result && selected) { const controller = resourcePending.current && !resourcePending.current.signal.aborted ? resourcePending.current : new AbortController(); resourcePending.current = controller; void load(kind, result.queryId, selected, controller); } }
  const cert = result?.certificates.find(record => record.certUuid === selected), current = resources[selected];
  const basicKeys = ['certCode', 'catMainCode', 'certUuid', 'makeDepart', 'makeDay', 'validStartDay', 'validEndDay', 'status', 'holderNames', 'holderCodes', 'fileType'];
  const original = current?.original, thumbnail = current?.thumbnail;
  const originalView = original?.status === 'ready' ? <OriginalView value={original.data} /> : original?.status === 'error' ? <ErrorState message={original.message} retry={() => retry('original')} /> : <div className="resource-loading"><Spin description="正在获取照面信息" /></div>;
  return <><div className="page-title"><div><h1>证照查询</h1></div></div>
    <ConnectionToolbar system="certificates" settings={bootstrap.connections} change={onConnectionsChange} />
    <div className="query-card"><Form form={form} layout="vertical" onFinish={search} onValuesChange={clear} initialValues={{ holderKind: 'person', holderCode: bootstrap.defaults.holderCode, catMainCode: bootstrap.codes.some(type => type.code === bootstrap.defaults.catMainCode) ? bootstrap.defaults.catMainCode : undefined }}>
      <Form.Item name="holderKind" label="主体类型" className="type-field"><Select options={[{ value: 'person', label: '个人' }, { value: 'organization', label: '企业' }]} /></Form.Item>
      <Form.Item name="holderCode" label="身份证号 / 统一社会信用代码" rules={[{ required: true, whitespace: true, message: '请输入身份证号或统一社会信用代码' }]}>
        <HistoryInput
          placeholder="请输入身份证号或统一社会信用代码"
          items={history}
          onPick={item => {
            const next: CertInput = {
              holderKind: item.params.holderKind === 'organization' ? 'organization' : 'person',
              holderCode: typeof item.params.holderCode === 'string' ? item.params.holderCode : item.title,
              catMainCode: typeof item.params.catMainCode === 'string' ? item.params.catMainCode : undefined,
            };
            form.setFieldsValue(next);
            void search(next);
          }}
          onRemove={id => {
            void api('/query-history/cert/' + id, undefined, { method: 'DELETE' }).then(() => setHistory(old => old.filter(h => h.id !== id))).catch(() => {});
          }}
        />
      </Form.Item>
      <Form.Item name="catMainCode" label="证照类型" className="category-field"><Select placeholder="全部证照" allowClear options={bootstrap.codes.filter(type => type.code).map(type => ({ value: type.code!, label: type.name }))} /></Form.Item>
      <Form.Item><Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>查询</Button>{busy && <Button type="text" onClick={clear}>取消</Button>}</Form.Item>
    </Form></div>
    {error && <ErrorState message={error} retry={() => form.submit()} />}{busy && <div className="query-loading"><Spin description="正在查询证照" /></div>}
    {!result && !busy && !error && <InitialState text="输入身份证号或信用代码，查询相关证照" />}
    {result && <div className="results-stack"><Section title={<Space>证照列表<span className="section-count">{result.certificates.length} 份</span></Space>}>
      <Table<Certificate> rowKey="certUuid" size="middle" pagination={false} scroll={{ x: 820 }} dataSource={result.certificates} rowClassName={row => row.certUuid === selected ? 'selected-row' : ''} locale={{ emptyText: '未查询到证照' }} columns={[
        { title: '证照名称', width: 150, render: (_, row) => title(row) }, { title: '证照编号', dataIndex: 'certCode', width: 210, render: value => <span className="mono">{value}</span> },
        { title: '状态', dataIndex: 'status', width: 90, render: value => <Tag>{shown(value)}</Tag> }, { title: '签发机关', dataIndex: 'makeDepart', width: 180, render: shown }, { title: '签发日期', dataIndex: 'makeDay', width: 120, render: shown },
        { title: '操作', width: 90, render: (_, row) => <Button type="link" size="small" onClick={() => setSelected(row.certUuid)}>{row.certUuid === selected ? '已选中' : '查看'}</Button> },
      ]} />
    </Section>
      {cert && <Section title={title(cert)}><div className="certificate-layout"><div className="certificate-content"><Tabs defaultActiveKey="original" key={cert.certUuid} items={[
        { key: 'original', label: '照面信息', children: originalView },
        { key: 'base', label: '基础信息', children: <><DataGrid entries={basicKeys.filter(key => Object.hasOwn(cert, key)).map(key => [key, cert[key]])} /><Collapse ghost className="more-data" items={[{ key: 'more', label: '其他基础信息', children: <DataView value={Object.fromEntries(Object.entries(cert).filter(([key]) => !basicKeys.includes(key)))} /> }]} /></> },
      ]} /></div><aside className="thumbnail"><h3>缩略图</h3>
        {thumbnail?.status === 'ready' ? <button className="thumbnail-button" onClick={() => setPreview({ blob: thumbnail.data.blob, name: title(cert) })} aria-label="放大证照缩略图">{thumbnail.data.blob.type.startsWith('image/') ? <img src={thumbnail.data.url} alt={`${title(cert)}缩略图`} /> : <span className="pdf-thumbnail">查看证照文件</span>}<span><ZoomInOutlined aria-hidden /> 放大查看</span></button> : thumbnail?.status === 'error' ? thumbnail.code === 'SAMPLE_FILE_MISSING' ? <div className="missing-file">案例未附缩略图</div> : <div className="missing-file"><p>{thumbnail.message}</p><Button size="small" onClick={() => retry('thumbnail')}>重试</Button></div> : <div className="missing-file"><Spin size="small" /></div>}
      </aside></div></Section>}
    </div>}
    <FilePreview file={preview} close={() => setPreview(null)} />
  </>;
}

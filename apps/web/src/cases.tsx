import { useEffect, useRef, useState } from 'react';
import { ArrowLeftOutlined, DownloadOutlined, EyeOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Collapse, Form, Input, Select, Space, Spin, Table, Tag } from 'antd';
import type { Bootstrap, BookData, BookInput, CaseRecord, CaseResult, Material, Resource, ConnectionSettings } from '@zhiban/contracts';
import { ConnectionToolbar } from './connections.tsx';
import { api, binary, errorMessage, saveFile } from './api.ts';
import { ApplicationData, DataView, DataGrid, ErrorState, FilePreview, InitialState, Section, shown } from './components.tsx';

export function CasePage({ bootstrap, applyNo, back, onConnectionsChange }: { bootstrap: Bootstrap; applyNo?: string; back?: () => void; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<{ applyNo: string }>();
  const [result, setResult] = useState<CaseResult | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [selected, setSelected] = useState(0);
  const [fileBusy, setFileBusy] = useState(''), [fileError, setFileError] = useState(''), [preview, setPreview] = useState<{ blob: Blob; name: string } | null>(null);
  const [materialCache, setMaterialCache] = useState<Record<string, Resource<Material[]>>>({}), [materialsBusy, setMaterialsBusy] = useState(false);
  const pending = useRef<AbortController | null>(null), filePending = useRef<AbortController | null>(null), materialPending = useRef<AbortController | null>(null);
  const previousRevision = useRef(bootstrap.connections?.revision);
  useEffect(() => () => { pending.current?.abort(); filePending.current?.abort(); materialPending.current?.abort(); }, []);
  async function search(values: { applyNo: string }) {
    pending.current?.abort(); filePending.current?.abort(); materialPending.current?.abort(); const controller = new AbortController(); pending.current = controller;
    setBusy(true); setResult(null); setError(''); setFileError(''); setFileBusy(''); setMaterialCache({}); setMaterialsBusy(false); setSelected(0);
    try { const data = await api<CaseResult>('/cases/query', values, { signal: controller.signal }); if (!controller.signal.aborted) setResult(data); }
    catch (error) { if (!controller.signal.aborted) setError(errorMessage(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  useEffect(() => { if (applyNo) void search({ applyNo }); }, [applyNo]);
  function clear() { pending.current?.abort(); filePending.current?.abort(); materialPending.current?.abort(); setResult(null); setError(''); setFileError(''); setBusy(false); setFileBusy(''); setMaterialCache({}); setMaterialsBusy(false); setPreview(null); }
  useEffect(() => { if (previousRevision.current !== bootstrap.connections?.revision) { previousRevision.current = bootstrap.connections?.revision; clear(); } }, [bootstrap.connections?.revision]);
  async function retryBase() {
    if (!result) return; pending.current?.abort(); const controller = new AbortController(); pending.current = controller;
    try { const data = await api<CaseRecord[]>('/cases/base', { applyNo: result.applyNo }, { signal: controller.signal }); if (!controller.signal.aborted) { setSelected(0); setResult(old => old && ({ ...old, records: { status: 'ready', data } })); } }
    catch (error) { if (!controller.signal.aborted) setResult(old => old && ({ ...old, records: { status: 'error', error: { code: 'RETRY_FAILED', message: errorMessage(error) } } })); }
  }
  async function loadMaterials(applyNo: string) {
    materialPending.current?.abort(); const controller = new AbortController(); materialPending.current = controller; setMaterialsBusy(true);
    try { const data = await api<Material[]>('/cases/materials', { applyNo }, { signal: controller.signal }); if (!controller.signal.aborted) setMaterialCache(old => ({ ...old, [applyNo]: { status: 'ready', data } })); }
    catch (error) { if (!controller.signal.aborted) setMaterialCache(old => ({ ...old, [applyNo]: { status: 'error', error: { code: 'MATERIAL_FAILED', message: errorMessage(error) } } })); }
    finally { if (!controller.signal.aborted) setMaterialsBusy(false); }
  }
  async function file(material: Material, action: 'preview' | 'download') {
    filePending.current?.abort(); const controller = new AbortController(); filePending.current = controller; setFileBusy(material.stuffId + action); setFileError('');
    try { const blob = await binary('/cases/material-file', { stuffId: material.stuffId, filename: material.filename, preview: action === 'preview' }, controller.signal); if (controller.signal.aborted) return; if (action === 'preview') setPreview({ blob, name: material.filename }); else saveFile(blob, material.filename); }
    catch (error) { if (!controller.signal.aborted) setFileError(errorMessage(error)); }
    finally { if (!controller.signal.aborted) setFileBusy(''); }
  }
  const records = result?.records.status === 'ready' ? result.records.data : [], record = records[selected];
  const materialApplyNo = record?.applyNo || result?.applyNo;
  const materials = materialApplyNo ? materialCache[materialApplyNo] || (result?.applyNo === materialApplyNo ? result.materials : undefined) : undefined;
  useEffect(() => {
    materialPending.current?.abort(); setMaterialsBusy(false);
    if (record && result && record.applyNo !== result.applyNo && !materialCache[record.applyNo]) void loadMaterials(record.applyNo);
    return () => materialPending.current?.abort();
  }, [materialApplyNo, result?.applyNo]);
  const known = ['applyNo', 'itemName', 'targetName', 'targetLicenseNo', 'username', 'licenseNo', 'displayStatus', 'status', 'opDepartName', 'sbTime', 'opTime', 'info'];
  return <>
    <div className="page-title"><div><h1>办件查询</h1><p>查询办件信息与相关材料</p></div>{back && <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={back}>返回办件本</Button>}</div>
    <ConnectionToolbar system="cases" settings={bootstrap.connections} change={onConnectionsChange} />
    <div className="query-card"><Form form={form} layout="vertical" onFinish={search} onValuesChange={clear} initialValues={{ applyNo: applyNo || bootstrap.defaults.applyNo }}><Form.Item label="办件编码" name="applyNo" rules={[{ required: true, whitespace: true, message: '请输入办件编码' }]}><Input placeholder="请输入办件编码" autoComplete="off" allowClear /></Form.Item><Form.Item><Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>查询</Button>{busy && <Button type="text" onClick={() => { pending.current?.abort(); setBusy(false); }}>取消</Button>}</Form.Item></Form></div>
    {error && <ErrorState message={error} retry={() => form.submit()} />}
    {busy && <div className="query-loading"><Spin description="正在查询办件信息与材料" /></div>}
    {!result && !busy && !error && <InitialState text="输入办件编码后，查看办件信息与材料" />}
    {result && <div className="results-stack">
      {result.records.status === 'error' ? <ErrorState message={result.records.error.message} retry={() => void retryBase()} /> : !record ? <Section title="办件信息"><InitialState text="未查询到办件" /></Section> : <Section title={<Space><span>办件信息</span><Tag>{shown(record.displayStatus || record.status)}</Tag></Space>} extra={records.length > 1 ? <Select aria-label="选择办件记录" value={selected} onChange={index => { filePending.current?.abort(); setFileBusy(''); setFileError(''); setSelected(index); }} options={records.map((row, index) => ({ value: index, label: row.itemName + ' · ' + row.applyNo }))} /> : undefined}>
        <DataGrid entries={known.filter(key => key !== 'info').map(key => [key, record[key]])} />
        <Collapse ghost className="more-data" items={[{ key: 'more', label: '其他办件信息', children: <DataView value={Object.fromEntries(Object.entries(record).filter(([key]) => !known.includes(key)))} /> }]} />
      </Section>}
      <Section title="办件材料" extra={materials?.status === 'ready' ? <span className="muted">{materials.data.length} 个文件</span> : undefined}>
        {!materials || materialsBusy ? <div className="resource-loading"><Spin description="正在获取材料" /></div> : materials.status === 'error' ? <ErrorState message={materials.error.message} retry={() => materialApplyNo && void loadMaterials(materialApplyNo)} /> : <>
          {bootstrap.mode === 'sample' && <p className="sample-file-note">案例未附文件内容，暂不可预览或下载</p>}{fileError && <ErrorState message={fileError} />}
          <Table<Material> rowKey="stuffId" size="middle" pagination={false} dataSource={materials.data} scroll={{ x: 900 }} locale={{ emptyText: '暂无材料' }} columns={[
            { title: '材料名称', dataIndex: 'stuffName', width: 220 }, { title: '文件名称', dataIndex: 'filename', width: 190, render: value => <span className="file-name">{value}</span> },
            { title: '状态', dataIndex: 'status', width: 80, render: value => <Tag>{shown(value)}</Tag> }, { title: '操作时间', dataIndex: 'opTime', width: 180, render: shown }, { title: '意见', dataIndex: 'suggestion', width: 120, render: shown },
            { title: '操作', width: 150, render: (_, material) => <Space><Button size="small" type="link" icon={<EyeOutlined aria-hidden />} disabled={bootstrap.mode === 'sample' || !!fileBusy && fileBusy !== material.stuffId + 'preview'} loading={fileBusy === material.stuffId + 'preview'} onClick={() => file(material, 'preview')}>预览</Button><Button size="small" type="link" icon={<DownloadOutlined aria-hidden />} disabled={bootstrap.mode === 'sample' || !!fileBusy && fileBusy !== material.stuffId + 'download'} loading={fileBusy === material.stuffId + 'download'} onClick={() => file(material, 'download')}>下载</Button></Space> },
          ]} />
        </>}
      </Section>
      {record && <Section title="申报信息"><ApplicationData value={record.info} /></Section>}
    </div>}
    <FilePreview file={preview} close={() => setPreview(null)} />
  </>;
}

export function BookPage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<{ targetNo: string }>();
  const [result, setResult] = useState<BookData | null>(null), [lastInput, setLastInput] = useState<BookInput | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [detail, setDetail] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => { pending.current?.abort(); setBusy(false); setResult(null); setLastInput(null); setError(''); }, [bootstrap.connections?.revision]);
  async function search(input: BookInput) {
    pending.current?.abort(); const controller = new AbortController(); pending.current = controller; setBusy(true); setError(''); setResult(null);
    try { const value = await api<BookData>('/cases/book', input, { signal: controller.signal }); if (!controller.signal.aborted) { setResult(value); setLastInput(input); } }
    catch (error) { if (!controller.signal.aborted) setError(errorMessage(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  if (detail) return <CasePage bootstrap={bootstrap} applyNo={detail} back={() => setDetail(null)} onConnectionsChange={onConnectionsChange} />;
  return <><div className="page-title"><div><h1>办件本</h1><p>按办理对象查询相关办件</p></div></div>
    <ConnectionToolbar system="cases" settings={bootstrap.connections} change={onConnectionsChange} />
    <div className="query-card"><Form form={form} layout="vertical" initialValues={{ targetNo: bootstrap.defaults.targetNo }} onFinish={values => search({ ...values, pageNo: 1, pageSize: bootstrap.sample?.pageSize || 10 })} onValuesChange={() => { pending.current?.abort(); setBusy(false); setResult(null); setLastInput(null); setError(''); }}><Form.Item name="targetNo" label="身份证号 / 统一社会信用代码" rules={[{ required: true, whitespace: true, message: '请输入身份证号或统一社会信用代码' }]}><Input placeholder="请输入身份证号或统一社会信用代码" allowClear autoComplete="off" /></Form.Item><Form.Item><Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>查询</Button></Form.Item></Form></div>
    {error && <ErrorState message={error} retry={() => form.submit()} />}
    {busy && <div className="query-loading"><Spin description="正在查询办件" /></div>}
    {result && <Section title="办件列表" extra={<span className="muted">共 {result.totalCount} 条</span>}><Table<CaseRecord> rowKey={(row, index) => row.applyId as string || row.applyNo + index} size="middle" pagination={false} scroll={{ x: 1060 }} dataSource={result.apply} locale={{ emptyText: '未查询到办件' }} columns={[
      { title: '办件编码', dataIndex: 'applyNo', width: 170, render: value => <span className="mono">{value}</span> }, { title: '事项名称', dataIndex: 'itemName', width: 240 }, { title: '办理对象', dataIndex: 'targetName', width: 145, render: shown },
      { title: '状态', width: 100, render: (_, row) => <Tag>{shown(row.displayStatus || row.status)}</Tag> }, { title: '办理部门', dataIndex: 'opDepartName', width: 200, render: shown }, { title: '申报时间', dataIndex: 'sbTime', width: 180, render: shown },
      { title: '操作', width: 80, render: (_, row) => <Button type="link" size="small" disabled={!!bootstrap.sample && !bootstrap.sample.detailApplyNos.includes(row.applyNo)} title={bootstrap.sample && !bootstrap.sample.detailApplyNos.includes(row.applyNo) ? '未提供这条办件的详情案例' : undefined} onClick={() => setDetail(row.applyNo)}>查看</Button> },
    ]} />
      <div className="book-pagination"><span className="muted">本页 {result.apply.length} 条{bootstrap.mode === 'sample' ? ' · 案例仅提供此页' : ''}</span><Space wrap><Select aria-label="每页条数" disabled={bootstrap.mode === 'sample'} value={lastInput?.pageSize} options={[10, 20, 50].map(value => ({ value, label: `${value} 条 / 页` }))} onChange={pageSize => lastInput && search({ ...lastInput, pageNo: 1, pageSize })} /><Button disabled={bootstrap.mode === 'sample' || !lastInput || lastInput.pageNo <= 1} onClick={() => lastInput && search({ ...lastInput, pageNo: lastInput.pageNo - 1 })}>上一页</Button><span>第 {lastInput?.pageNo} / {result.totalPage} 页</span><Button disabled={bootstrap.mode === 'sample' || !lastInput || lastInput.pageNo >= result.totalPage} onClick={() => lastInput && search({ ...lastInput, pageNo: lastInput.pageNo + 1 })}>下一页</Button></Space></div>
    </Section>}
    {!result && !busy && !error && <InitialState text="输入身份证号或信用代码，查看相关办件" />}
  </>;
}

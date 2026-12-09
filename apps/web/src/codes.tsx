import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { Button, Form, Input, Modal, Popconfirm, Space, Table, Tag } from 'antd';
import type { CertCode, CodeInput } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';
export function CodesPage({ codes, update }: { codes: CertCode[]; update: (codes: CertCode[]) => void }) {
  const [editing, setEditing] = useState<CertCode | 'new' | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [pageError, setPageError] = useState('');
  const [form] = Form.useForm<CodeInput>();
  function open(value: CertCode | 'new') { setEditing(value); setError(''); form.resetFields(); form.setFieldsValue(value === 'new' ? { name: '', code: '' } : { name: value.name, code: value.code || '' }); }
  async function save(input: CodeInput) {
    if (!editing) return; setBusy(true); setError('');
    try { const value = await api<CertCode>('/cert-codes' + (editing === 'new' ? '' : '/' + editing.id), input, { method: editing === 'new' ? 'POST' : 'PUT' }); update(editing === 'new' ? [...codes, value] : codes.map(row => row.id === value.id ? value : row)); setEditing(null); }
    catch (error) { setError(errorMessage(error)); } finally { setBusy(false); }
  }
  async function remove(id: string) { try { await api('/cert-codes/' + id, undefined, { method: 'DELETE' }); update(codes.filter(row => row.id !== id)); setPageError(''); } catch (error) { setPageError(errorMessage(error)); } }
  return <><div className="page-title"><div><h1>证照编码管理</h1><p>维护证照名称与查询编码</p></div><Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => open('new')}>新增编码</Button></div>
    {pageError && <ErrorState message={pageError} />}
    <Section title="证照编码" extra={<span className="muted">{codes.length} 项</span>}><Table<CertCode> rowKey="id" pagination={false} size="middle" dataSource={codes} scroll={{ x: 650 }} columns={[
      { title: '证照名称', dataIndex: 'name', width: 180 }, { title: 'catMainCode', dataIndex: 'code', width: 270, render: value => value ? <span className="code-pill">{value}</span> : <span className="muted">待补充</span> },
      { title: '配置状态', dataIndex: 'code', width: 140, render: value => <Tag color={value ? 'blue' : undefined}>{value ? '已配置' : '待补充编码'}</Tag> },
      { title: '操作', width: 160, render: (_, row) => <Space><Button type="link" size="small" onClick={() => open(row)}>编辑</Button><Popconfirm title={`删除“${row.name}”？`} description="删除后将不再出现在证照类型选项中" okText="删除" cancelText="取消" onConfirm={() => remove(row.id)}><Button type="link" danger size="small">删除</Button></Popconfirm></Space> },
    ]} /></Section>
    <Modal title={editing === 'new' ? '新增证照编码' : '编辑证照编码'} open={!!editing} onCancel={() => !busy && setEditing(null)} onOk={() => form.submit()} okText="保存" cancelText="取消" confirmLoading={busy} maskClosable={!busy} closable={!busy}>
      <Form form={form} layout="vertical" onFinish={save} className="code-form"><Form.Item label="证照名称" name="name" rules={[{ required: true, whitespace: true, message: '请填写证照名称' }]}><Input maxLength={50} autoComplete="off" /></Form.Item><Form.Item label="catMainCode" name="code" rules={[{ required: true, whitespace: true, message: '请填写证照编码' }]}><Input maxLength={100} autoComplete="off" placeholder="按字符串保存，保留前导零" /></Form.Item>{error && <ErrorState message={error} />}</Form>
    </Modal>
  </>;
}

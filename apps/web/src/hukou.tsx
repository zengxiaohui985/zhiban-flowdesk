import { useEffect, useRef, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Collapse, Form, Input, Space, Spin, Tag } from 'antd';
import type { Bootstrap, ConnectionSettings, HukouCategory, HukouInput, HukouResult } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { GatewayFeatureToolbar } from './connections.tsx';
import { DataGrid, DataView, ErrorState, InitialState, Section } from './components.tsx';

const categoryColor: Record<HukouCategory, string> = {
  shanghai_family: 'green',
  shanghai_collective: 'blue',
  non_shanghai: 'default',
  other: 'orange',
};

const categoryAlertType: Record<HukouCategory, 'success' | 'info' | 'warning'> = {
  shanghai_family: 'success',
  shanghai_collective: 'info',
  non_shanghai: 'warning',
  other: 'warning',
};

const primaryFields = ['xm', 'zjhm', 'hh', 'sfsh', 'sfbzyssl', 'sfsq', 'sfdw', 'sfxs'];

export function HukouPage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<HukouInput>();
  const [result, setResult] = useState<HukouResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const previousRevision = useRef(bootstrap.connections?.revision);

  useEffect(() => () => pending.current?.abort(), []);

  function clear() {
    pending.current?.abort();
    setResult(null);
    setError('');
    setBusy(false);
  }

  useEffect(() => {
    if (previousRevision.current !== bootstrap.connections?.revision) {
      previousRevision.current = bootstrap.connections?.revision;
      clear();
    }
  }, [bootstrap.connections?.revision]);

  async function search(values: HukouInput) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await api<HukouResult>('/birth/hukou', values, { signal: controller.signal });
      if (!controller.signal.aborted) setResult(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>户籍核验</h1>
          <p>按姓名与身份证号核验上海户别类型（家庭户 / 集体户 / 非上海户籍）</p>
        </div>
      </div>

      <GatewayFeatureToolbar featureId="hukou" settings={bootstrap.connections} change={onConnectionsChange} />

      <div className="query-card">
        <Form form={form} layout="vertical" onFinish={search} onValuesChange={clear}>
          <Form.Item
            name="xm"
            label="姓名"
            rules={[{ required: true, whitespace: true, message: '请输入姓名' }]}
            style={{ flexBasis: 200 }}
          >
            <Input placeholder="请输入姓名" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="zjhm"
            label="身份证号"
            rules={[{ required: true, whitespace: true, message: '请输入身份证号' }]}
          >
            <Input placeholder="请输入身份证号" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>
              核验
            </Button>
            {busy && (
              <Button type="text" onClick={clear}>
                取消
              </Button>
            )}
          </Form.Item>
        </Form>
      </div>

      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && (
        <div className="query-loading">
          <Spin description="正在核验户籍信息" />
        </div>
      )}
      {!result && !busy && !error && <InitialState text="输入姓名和身份证号后，查看户别核验结论与详细字段" />}

      {result && (
        <div className="results-stack">
          <Alert
            type={categoryAlertType[result.category]}
            showIcon
            title={
              <Space>
                <span>核验结论：</span>
                <Tag color={categoryColor[result.category]}>{result.label}</Tag>
                <span className="muted">
                  {result.items.length === 0
                    ? '未查询到上海户籍记录，判定为非上海户籍'
                    : `共返回 ${result.items.length} 条记录`}
                </span>
              </Space>
            }
          />

          {result.items.map((item, index) => {
            const rest = Object.fromEntries(
              Object.entries(item.record).filter(([key]) => !primaryFields.includes(key)),
            );
            return (
              <Section
                key={String(item.record.transwarp_id || index)}
                title={
                  <Space>
                    <span>{result.items.length > 1 ? `户籍记录 ${index + 1}` : '户籍详情'}</span>
                    <Tag color={categoryColor[item.category]}>{item.label}</Tag>
                  </Space>
                }
              >
                <DataGrid entries={primaryFields.filter(key => Object.hasOwn(item.record, key)).map(key => [key, item.record[key]])} />
                {Object.keys(rest).length > 0 && (
                  <Collapse
                    ghost
                    className="more-data"
                    items={[{ key: 'more', label: '其他字段', children: <DataView value={rest} /> }]}
                  />
                )}
              </Section>
            );
          })}
        </div>
      )}
    </>
  );
}

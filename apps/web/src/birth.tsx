import { useEffect, useRef, useState } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Collapse, Form, Input, Space, Spin, Tag } from 'antd';
import type {
  Bootstrap,
  ConnectionSettings,
  DataRecord,
  DeliveryInput,
  DeliveryResult,
  MarriageInput,
  MarriageResult,
  PersonInput,
  PersonResult,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { GatewayFeatureToolbar } from './connections.tsx';
import { DataGrid, DataView, ErrorState, InitialState, Section, shown } from './components.tsx';

const personPrimaryFields = [
  'gender',
  'birth',
  'age',
  'ethnicity',
  'typeOfHK',
  'location',
  'province',
  'city',
  'allAddress',
  'allAddressJZ',
  'makeDepartHJ',
  'jwhHJ',
];

export function PersonBasicPage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<PersonInput>();
  const [result, setResult] = useState<PersonResult | null>(null);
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

  async function search(values: PersonInput) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await api<PersonResult>('/birth/person', values, { signal: controller.signal });
      if (!controller.signal.aborted) setResult(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const data = result?.data;
  const rest = data ? Object.fromEntries(Object.entries(data).filter(([key]) => !personPrimaryFields.includes(key))) : {};

  return (
    <>
      <div className="page-title">
        <div>
          <h1>人员基本信息</h1>
          <p>按姓名与身份证号查询上海人员基础信息</p>
        </div>
      </div>

      <GatewayFeatureToolbar featureId="person" settings={bootstrap.connections} change={onConnectionsChange} />

      <div className="query-card">
        <Form form={form} layout="vertical" onFinish={search} onValuesChange={clear}>
          <Form.Item name="name" label="姓名" rules={[{ required: true, whitespace: true, message: '请输入姓名' }]} style={{ flexBasis: 200 }}>
            <Input placeholder="请输入姓名" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item name="idCard" label="身份证号" rules={[{ required: true, whitespace: true, message: '请输入身份证号' }]}>
            <Input placeholder="请输入身份证号" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>查询</Button>
            {busy && <Button type="text" onClick={clear}>取消</Button>}
          </Form.Item>
        </Form>
      </div>

      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && <div className="query-loading"><Spin description="正在查询人员基本信息" /></div>}
      {!result && !busy && !error && <InitialState text="输入姓名和身份证号后，查看人员基础信息" />}

      {result && (
        <div className="results-stack">
          {!result.found || !data ? (
            <Section title="人员基本信息">
              <InitialState text="未查询到上海人员基本信息" />
            </Section>
          ) : (
            <Section
              title={
                <Space>
                  <span>人员基本信息</span>
                  <Tag color="blue">{result.name}</Tag>
                </Space>
              }
            >
              <DataGrid entries={personPrimaryFields.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])} />
              {Object.keys(rest).length > 0 && (
                <Collapse ghost className="more-data" items={[{ key: 'more', label: '其他字段', children: <DataView value={rest} /> }]} />
              )}
            </Section>
          )}
        </div>
      )}
    </>
  );
}

export function MarriagePage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<MarriageInput>();
  const [result, setResult] = useState<MarriageResult | null>(null);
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

  async function search(values: MarriageInput) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await api<MarriageResult>('/birth/marriage', values, { signal: controller.signal });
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
          <h1>婚姻核验</h1>
          <p>输入男女双方姓名与身份证号，自动 SM4 加密证件号并核验上海婚姻登记及结婚时间</p>
        </div>
      </div>

      <GatewayFeatureToolbar featureId="marriage" settings={bootstrap.connections} change={onConnectionsChange} />

      <div className="query-card">
        <Form form={form} layout="vertical" onFinish={search} onValuesChange={clear}>
          <Form.Item name="manName" label="男方姓名" rules={[{ required: true, whitespace: true, message: '请输入男方姓名' }]} style={{ flexBasis: 180 }}>
            <Input placeholder="男方姓名" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item name="manCardId" label="男方身份证号" rules={[{ required: true, whitespace: true, message: '请输入男方身份证号' }]} style={{ flexBasis: 260 }}>
            <Input placeholder="男方身份证号" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item name="womanName" label="女方姓名" rules={[{ required: true, whitespace: true, message: '请输入女方姓名' }]} style={{ flexBasis: 180 }}>
            <Input placeholder="女方姓名" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item name="womanCardId" label="女方身份证号" rules={[{ required: true, whitespace: true, message: '请输入女方身份证号' }]} style={{ flexBasis: 260 }}>
            <Input placeholder="女方身份证号" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>核验</Button>
            {busy && <Button type="text" onClick={clear}>取消</Button>}
          </Form.Item>
        </Form>
      </div>

      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && <div className="query-loading"><Spin description="正在核验婚姻登记信息" /></div>}
      {!result && !busy && !error && <InitialState text="输入男女双方姓名和身份证号后，查看婚姻核验结果与结婚时间" />}

      {result && (
        <div className="results-stack">
          <Alert
            type={result.matched ? 'success' : 'warning'}
            showIcon
            title={
              <Space wrap>
                <span>核验结论：</span>
                <Tag color={result.matched ? 'green' : 'orange'}>{result.label}</Tag>
                {result.marriageDate && (
                  <span>
                    结婚时间：<strong>{result.marriageDate}</strong>
                  </span>
                )}
              </Space>
            }
          />
          {result.data && (
            <Section title="婚姻核验明细">
              <DataGrid
                entries={[
                  ['manName', result.manName],
                  ['womanName', result.womanName],
                  ['marriageDate', result.marriageDate],
                  ...Object.entries(result.data),
                ]}
              />
            </Section>
          )}
        </div>
      )}
    </>
  );
}

const motherPrimaryFields = ['xm', 'zjhm', 'csrq', 'sjhm', 'zfxm', 'zfzjhm', 'yc', 'cc', 'syfs', 'rsjj', 'jazt', 'addressHuji', 'addressJuzhu'];
const fenmianPrimaryFields = ['fmrq', 'jgname', 'qxname', 'zyh', 'fmcc', 'fmfsdfl', 'fmfs', 'ts', 'tsnum', 'jczxm', 'fmddcode', 'fmdd'];
const newbornPrimaryFields = ['birthorder', 'xb', 'csrq', 'tz', 'tc', 'fmyz', 'fmyz_yst', 'fmyz_days', 'apgar1', 'apgar2', 'apgar3', 'csqx', 'zk', 'csyxzmbh', 'gjbm'];

export function DeliveryPage({ bootstrap, onConnectionsChange }: { bootstrap: Bootstrap; onConnectionsChange?: (settings: ConnectionSettings) => void }) {
  const [form] = Form.useForm<DeliveryInput>();
  const [result, setResult] = useState<DeliveryResult | null>(null);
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

  async function search(values: DeliveryInput) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await api<DeliveryResult>('/birth/delivery', values, { signal: controller.signal });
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
          <h1>分娩信息</h1>
          <p>按母亲身份证号查询全部分娩记录与新生儿信息（保留多条记录及全部新生儿）</p>
        </div>
      </div>

      <GatewayFeatureToolbar featureId="delivery" settings={bootstrap.connections} change={onConnectionsChange} />

      <div className="query-card">
        <Form form={form} layout="vertical" onFinish={search} onValuesChange={clear}>
          <Form.Item name="xm" label="母亲姓名（选填）" style={{ flexBasis: 200 }}>
            <Input placeholder="选填，查询以身份证号为准" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item name="zjhm" label="母亲身份证号" rules={[{ required: true, whitespace: true, message: '请输入母亲身份证号' }]}>
            <Input placeholder="请输入母亲身份证号" allowClear autoComplete="off" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />} loading={busy}>查询</Button>
            {busy && <Button type="text" onClick={clear}>取消</Button>}
          </Form.Item>
        </Form>
      </div>

      {error && <ErrorState message={error} retry={() => form.submit()} />}
      {busy && <div className="query-loading"><Spin description="正在查询分娩信息" /></div>}
      {!result && !busy && !error && <InitialState text="输入母亲身份证号后，查看孕产妇信息、分娩信息及全部新生儿信息" />}

      {result && (
        <div className="results-stack">
          {!result.records.length ? (
            <Section title="分娩记录">
              <InitialState text="未查询到分娩记录" />
            </Section>
          ) : (
            result.records.map((record, index) => {
              const fenmian = record.fenmianXX && typeof record.fenmianXX === 'object' && !Array.isArray(record.fenmianXX)
                ? (record.fenmianXX as DataRecord)
                : null;
              const newborns = Array.isArray(record.weichanXXs)
                ? (record.weichanXXs.filter(item => item && typeof item === 'object' && !Array.isArray(item)) as DataRecord[])
                : [];
              const motherRest = Object.fromEntries(
                Object.entries(record).filter(([key]) => !motherPrimaryFields.includes(key) && key !== 'fenmianXX' && key !== 'weichanXXs'),
              );
              const fenmianRest = fenmian
                ? Object.fromEntries(Object.entries(fenmian).filter(([key]) => !fenmianPrimaryFields.includes(key)))
                : {};
              return (
                <Section
                  key={String(record.id || index)}
                  title={
                    <Space wrap>
                      <span>{result.records.length > 1 ? `分娩记录 ${index + 1}` : '分娩记录'}</span>
                      {typeof record.xm === 'string' && record.xm && <Tag color="blue">{record.xm}</Tag>}
                      {typeof fenmian?.fmrq === 'string' && fenmian.fmrq && <span className="muted">分娩日期：{fenmian.fmrq}</span>}
                    </Space>
                  }
                  extra={<span className="muted">新生儿 {newborns.length} 名</span>}
                >
                  <div className="structured-data">
                    <div>
                      <h3 style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>产妇与孕情信息</h3>
                      <DataGrid entries={motherPrimaryFields.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]])} />
                      {Object.keys(motherRest).length > 0 && (
                        <Collapse ghost className="more-data" items={[{ key: 'mother-more', label: '更多孕情字段', children: <DataView value={motherRest} /> }]} />
                      )}
                    </div>

                    <section className="nested-data">
                      <h3>分娩信息（fenmianXX）</h3>
                      {fenmian ? (
                        <>
                          <DataGrid entries={fenmianPrimaryFields.filter(key => Object.hasOwn(fenmian, key)).map(key => [key, fenmian[key]])} />
                          {Object.keys(fenmianRest).length > 0 && (
                            <Collapse ghost className="more-data" items={[{ key: 'fm-more', label: '更多分娩字段', children: <DataView value={fenmianRest} /> }]} />
                          )}
                        </>
                      ) : (
                        <span className="muted">暂无分娩信息</span>
                      )}
                    </section>

                    <section className="nested-data">
                      <h3>
                        新生儿信息（weichanXXs）
                        <span className="section-count">{newborns.length} 条</span>
                      </h3>
                      {newborns.length ? (
                        <Collapse
                          className="records-collapse"
                          defaultActiveKey={newborns.map((_, idx) => String(idx))}
                          items={newborns.map((nb, idx) => {
                            const nbRest = Object.fromEntries(Object.entries(nb).filter(([key]) => !newbornPrimaryFields.includes(key)));
                            return {
                              key: String(idx),
                              label: `新生儿 ${idx + 1}${nb.birthorder ? ` · 胎序 ${shown(nb.birthorder)}` : ''}${nb.csrq ? ` · ${shown(nb.csrq)}` : ''}`,
                              children: (
                                <>
                                  <DataGrid entries={newbornPrimaryFields.filter(key => Object.hasOwn(nb, key)).map(key => [key, nb[key]])} />
                                  {Object.keys(nbRest).length > 0 && (
                                    <Collapse ghost className="more-data" items={[{ key: 'nb-more', label: '更多新生儿字段', children: <DataView value={nbRest} /> }]} />
                                  )}
                                </>
                              ),
                            };
                          })}
                        />
                      ) : (
                        <span className="muted">暂无新生儿记录</span>
                      )}
                    </section>
                  </div>
                </Section>
              );
            })
          )}
        </div>
      )}
    </>
  );
}

import { useRef, useState } from 'react';
import { CopyOutlined, KeyOutlined, LinkOutlined, LoginOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Table, Tag, message } from 'antd';
import type { LoginAccount, LoginAccountInput, LoginEnv, LoginTokenResult, LoginUrl, LoginUrlInput, LoginUrlScope, LoginUserType } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

const userTypeLabel: Record<LoginUserType, string> = { smzy: '个人', qykj: '法人' };
const userTypeColor: Record<LoginUserType, string> = { smzy: 'blue', qykj: 'purple' };
const urlScopeLabel: Record<LoginUrlScope, string> = { smzy: '个人', qykj: '法人', both: '个人 / 法人' };
const urlScopeColor: Record<LoginUrlScope, string> = { smzy: 'blue', qykj: 'purple', both: 'cyan' };

async function copyText(text: string, tip: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.success(tip);
  } catch {
    message.error('复制失败，请手动选中复制');
  }
}

export function LoginHelperPage({ accounts, urls = [] }: { accounts: LoginAccount[]; urls?: LoginUrl[] }) {
  const [env, setEnv] = useState<LoginEnv>('test');
  const [selectedId, setSelectedId] = useState<string>(accounts[0]?.id || '__custom__');
  const [selectedUrlId, setSelectedUrlId] = useState<string>('');
  const [customUserId, setCustomUserId] = useState('');
  const [customUserType, setCustomUserType] = useState<LoginUserType>('smzy');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<LoginTokenResult | null>(null);
  const pending = useRef<AbortController | null>(null);

  const selectedAccount = accounts.find(item => item.id === selectedId) || null;
  const isCustom = !selectedAccount;
  const currentUserType: LoginUserType = isCustom ? customUserType : selectedAccount.userType;
  const envUrls = urls.filter(item => item.env === env && (item.userType === 'both' || item.userType === currentUserType));
  const selectedUrl = envUrls.find(item => item.id === selectedUrlId) || null;

  async function run(openTab: boolean) {
    const userId = (isCustom ? customUserId : selectedAccount.userId).trim();
    const userType: LoginUserType = isCustom ? customUserType : selectedAccount.userType;
    if (!userId) {
      setError('请选择常用账号或输入 userId');
      return;
    }
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const data = await api<LoginTokenResult>('/login-helper/token', { userId, userType, env, ...(selectedUrl ? { targetUrl: selectedUrl.url } : {}) }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult(data);
      if (openTab) {
        window.open(data.loginUrl, '_blank', 'noopener,noreferrer');
      } else {
        message.success('已生成 access_token');
      }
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
          <h1>快捷登录</h1>
        </div>
        <Space wrap size={10}>
          <Segmented
            className="env-segmented"
            value={env}
            onChange={value => { setEnv(value as LoginEnv); setSelectedUrlId(''); setResult(null); }}
            options={[
              { label: '测试环境', value: 'test' },
              { label: '生产环境', value: 'production' },
            ]}
          />
          <Button onClick={() => { location.hash = 'login-urls'; }}>地址管理</Button>
          <Button onClick={() => { location.hash = 'login-accounts'; }}>账号管理</Button>
        </Space>
      </div>

      <div className="results-stack">
        <Section title="生成 Token 与免登">
          <div style={{ display: 'grid', gap: 16 }}>
            <div className="configuration-grid" style={{ gap: '16px 18px' }}>
              <div>
                <div className="muted" style={{ marginBottom: 8 }}>选择账号</div>
                <Select
                  style={{ width: '100%' }}
                  showSearch={{ optionFilterProp: 'searchText' }}
                  value={isCustom ? '__custom__' : selectedAccount.id}
                  onChange={value => { setSelectedId(value); setError(''); setResult(null); }}
                  options={[
                    { value: '__custom__', label: '自定义输入用户 ID', searchText: '自定义 custom' },
                    ...accounts.map(acc => ({
                      value: acc.id,
                      label: `${acc.name} · ${acc.userType === 'smzy' ? '个人' : '法人'} · ${acc.userId}`,
                      searchText: `${acc.name} ${acc.userId} ${acc.userType}`,
                    })),
                  ]}
                />
              </div>

              <div>
                <div className="muted" style={{ marginBottom: 8 }}>跳转地址（选填）</div>
                <Select
                  style={{ width: '100%' }}
                  allowClear
                  showSearch={{ optionFilterProp: 'searchText' }}
                  placeholder={envUrls.length ? '不选则默认跳转首页' : '当前环境与身份下暂无已维护地址'}
                  value={selectedUrl ? selectedUrl.id : undefined}
                  onChange={value => { setSelectedUrlId(value || ''); setResult(null); }}
                  options={envUrls.map(item => ({
                    value: item.id,
                    label: item.name,
                    searchText: `${item.name} ${item.url}`,
                  }))}
                />
              </div>
            </div>

            {isCustom ? (
              <div className="configuration-grid" style={{ gap: '16px 18px' }}>
                <div>
                  <div className="muted" style={{ marginBottom: 6 }}>用户 ID</div>
                  <Input
                    value={customUserId}
                    onChange={e => { setCustomUserId(e.target.value); setError(''); }}
                    placeholder="请输入用户 ID"
                    allowClear
                    autoComplete="off"
                  />
                </div>
                <div>
                  <div className="muted" style={{ marginBottom: 6 }}>身份类型</div>
                  <Select
                    style={{ width: '100%' }}
                    value={customUserType}
                    onChange={value => setCustomUserType(value)}
                    options={[
                      { value: 'smzy', label: '个人' },
                      { value: 'qykj', label: '法人' },
                    ]}
                  />
                </div>
              </div>
            ) : (
              <div className="gateway-target-banner" style={{ marginBottom: 0 }}>
                <Space wrap>
                  <strong>{selectedAccount.name}</strong>
                  <Tag color={userTypeColor[selectedAccount.userType]}>{userTypeLabel[selectedAccount.userType]}</Tag>
                </Space>
                <span className="mono">{selectedAccount.userId}</span>
              </div>
            )}

            <Space wrap>
              <Button type="primary" icon={<LoginOutlined aria-hidden />} loading={busy} onClick={() => void run(true)}>
                一键登录
              </Button>
              <Button icon={<KeyOutlined aria-hidden />} loading={busy} onClick={() => void run(false)}>
                仅生成 Token
              </Button>
            </Space>

            {error && <ErrorState message={error} />}
          </div>
        </Section>

        {result && (
          <Section
            title={
              <Space>
                <span>本次生成结果</span>
                <Tag color={result.env === 'production' ? 'green' : 'blue'}>
                  {result.env === 'production' ? '生产环境' : '测试环境'}
                </Tag>
                <Tag color={userTypeColor[result.userType]}>{userTypeLabel[result.userType]}</Tag>
              </Space>
            }
          >
            <div style={{ display: 'grid', gap: 14 }}>
              <div>
                <div className="muted" style={{ marginBottom: 6 }}>access_token</div>
                <Space wrap align="start">
                  <span className="code-pill">{result.token}</span>
                  <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={() => void copyText(result.token, '已复制 access_token')}>
                    复制 Token
                  </Button>
                </Space>
              </div>
              <div>
                <div className="muted" style={{ marginBottom: 6 }}>免登链接</div>
                <Space wrap align="start">
                  <span className="code-pill">{result.loginUrl}</span>
                  <Button size="small" type="primary" icon={<LinkOutlined aria-hidden />} onClick={() => window.open(result.loginUrl, '_blank', 'noopener,noreferrer')}>
                    打开链接
                  </Button>
                  <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={() => void copyText(result.loginUrl, '已复制免登链接')}>
                    复制链接
                  </Button>
                </Space>
              </div>
              <Alert
                type="info"
                showIcon
                title="若浏览器已登录其他账号导致冲突，可复制链接在无痕窗口打开"
              />
            </div>
          </Section>
        )}
      </div>
    </>
  );
}

export function LoginAccountsPage({ accounts, update }: { accounts: LoginAccount[]; update: (accounts: LoginAccount[]) => void }) {
  const [editing, setEditing] = useState<LoginAccount | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [loginBusy, setLoginBusy] = useState('');
  const [error, setError] = useState('');
  const [pageError, setPageError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [form] = Form.useForm<LoginAccountInput>();

  function open(value: LoginAccount | 'new') {
    setEditing(value);
    setError('');
    form.resetFields();
    form.setFieldsValue(value === 'new' ? { name: '', userId: '', userType: 'smzy' } : { name: value.name, userId: value.userId, userType: value.userType });
  }

  async function save(input: LoginAccountInput) {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      const value = await api<LoginAccount>('/login-accounts' + (editing === 'new' ? '' : '/' + editing.id), input, {
        method: editing === 'new' ? 'POST' : 'PUT',
      });
      update(editing === 'new' ? [...accounts, value] : accounts.map(row => (row.id === value.id ? value : row)));
      setEditing(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await api('/login-accounts/' + id, undefined, { method: 'DELETE' });
      update(accounts.filter(row => row.id !== id));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  async function quickLogin(account: LoginAccount, env: LoginEnv) {
    const key = account.id + env;
    setLoginBusy(key);
    setPageError('');
    try {
      const data = await api<LoginTokenResult>('/login-helper/token', { userId: account.userId, userType: account.userType, env });
      window.open(data.loginUrl, '_blank', 'noopener,noreferrer');
      message.success(`已为「${account.name}」打开${env === 'production' ? '生产' : '测试'}环境登录`);
    } catch (err) {
      setPageError(errorMessage(err));
    } finally {
      setLoginBusy('');
    }
  }

  const trimmed = keyword.trim().toLowerCase();
  const filtered = trimmed
    ? accounts.filter(item => item.name.toLowerCase().includes(trimmed) || item.userId.toLowerCase().includes(trimmed))
    : accounts;

  return (
    <>
      <div className="page-title">
        <div>
          <h1>账号管理</h1>
        </div>
        <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => open('new')}>
          新增账号
        </Button>
      </div>

      {pageError && <ErrorState message={pageError} />}

      <Section
        title={
          <Space>
            <span>常用账号</span>
            <span className="muted">{filtered.length} / {accounts.length} 项</span>
          </Space>
        }
        extra={
          <Input.Search
            allowClear
            size="small"
            placeholder="按姓名或用户 ID 搜索"
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            style={{ width: 220 }}
          />
        }
      >
        <Table<LoginAccount>
          rowKey="id"
          pagination={false}
          size="middle"
          dataSource={filtered}
          scroll={{ x: 820 }}
          locale={{ emptyText: accounts.length ? '未匹配到账号' : '暂无常用账号，点击右上角新增' }}
          columns={[
            { title: '姓名', dataIndex: 'name', width: 170 },
            {
              title: 'userId',
              dataIndex: 'userId',
              render: value => (
                <Space size={6}>
                  <span className="code-pill">{value}</span>
                  <Button type="text" size="small" icon={<CopyOutlined aria-hidden />} aria-label="复制 userId" onClick={() => void copyText(value, '已复制 userId')} />
                </Space>
              ),
            },
            {
              title: '身份类型',
              dataIndex: 'userType',
              width: 130,
              render: (value: LoginUserType) => <Tag color={userTypeColor[value]}>{userTypeLabel[value]}</Tag>,
            },
            {
              title: '操作',
              width: 260,
              render: (_, row) => (
                <Space>
                  <Button type="link" size="small" loading={loginBusy === row.id + 'test'} onClick={() => void quickLogin(row, 'test')}>
                    测试登录
                  </Button>
                  <Button type="link" size="small" loading={loginBusy === row.id + 'production'} onClick={() => void quickLogin(row, 'production')}>
                    生产登录
                  </Button>
                  <Button type="link" size="small" onClick={() => open(row)}>
                    编辑
                  </Button>
                  <Popconfirm title={`删除账号“${row.name}”？`} okText="删除" cancelText="取消" onConfirm={() => void remove(row.id)}>
                    <Button type="link" danger size="small">
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Section>

      <Modal
        title={editing === 'new' ? '新增登录账号' : '编辑登录账号'}
        open={!!editing}
        onCancel={() => !busy && setEditing(null)}
        onOk={() => form.submit()}
        okText="保存"
        cancelText="取消"
        confirmLoading={busy}
        maskClosable={!busy}
        closable={!busy}
      >
        <Form form={form} layout="vertical" onFinish={save} className="code-form">
          <Form.Item label="姓名" name="name" rules={[{ required: true, whitespace: true, message: '请填写姓名' }]}>
            <Input maxLength={60} autoComplete="off" placeholder="例如：张三（个人）" />
          </Form.Item>
          <Form.Item label="userId" name="userId" rules={[{ required: true, whitespace: true, message: '请填写 userId' }]}>
            <Input maxLength={120} autoComplete="off" placeholder="请输入用户 ID" />
          </Form.Item>
          <Form.Item label="身份类型" name="userType" rules={[{ required: true, message: '请选择身份类型' }]}>
            <Select
              options={[
                { value: 'smzy', label: '个人' },
                { value: 'qykj', label: '法人' },
              ]}
            />
          </Form.Item>
          {error && <ErrorState message={error} />}
        </Form>
      </Modal>
    </>
  );
}

export function LoginUrlsPage({ urls = [], update }: { urls?: LoginUrl[]; update: (urls: LoginUrl[]) => void }) {
  const [editing, setEditing] = useState<LoginUrl | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pageError, setPageError] = useState('');
  const [envFilter, setEnvFilter] = useState<'all' | LoginEnv>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | LoginUrlScope>('all');
  const [keyword, setKeyword] = useState('');
  const [form] = Form.useForm<LoginUrlInput>();

  function open(value: LoginUrl | 'new') {
    setEditing(value);
    setError('');
    form.resetFields();
    form.setFieldsValue(
      value === 'new'
        ? {
            name: '',
            env: envFilter === 'production' ? 'production' : 'test',
            userType: scopeFilter === 'all' ? 'both' : scopeFilter,
            url: '',
          }
        : { name: value.name, env: value.env, userType: value.userType ?? 'both', url: value.url },
    );
  }

  async function save(input: LoginUrlInput) {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      const value = await api<LoginUrl>('/login-urls' + (editing === 'new' ? '' : '/' + editing.id), input, {
        method: editing === 'new' ? 'POST' : 'PUT',
      });
      update(editing === 'new' ? [...urls, value] : urls.map(row => (row.id === value.id ? value : row)));
      setEditing(null);
      message.success('地址已保存');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await api('/login-urls/' + id, undefined, { method: 'DELETE' });
      update(urls.filter(row => row.id !== id));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  const trimmed = keyword.trim().toLowerCase();
  const filtered = urls.filter(item => {
    if (envFilter !== 'all' && item.env !== envFilter) return false;
    if (scopeFilter !== 'all' && (item.userType ?? 'both') !== scopeFilter) return false;
    if (!trimmed) return true;
    return item.name.toLowerCase().includes(trimmed) || item.url.toLowerCase().includes(trimmed);
  });

  return (
    <>
      <div className="page-title">
        <div>
          <h1>地址管理</h1>
        </div>
        <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => open('new')}>
          新增地址
        </Button>
      </div>

      {pageError && <ErrorState message={pageError} />}

      <Section
        title={
          <Space>
            <span>常用地址</span>
            <span className="muted">{filtered.length} / {urls.length} 项</span>
          </Space>
        }
        extra={
          <Space wrap>
            <Segmented
              size="small"
              value={envFilter}
              onChange={value => setEnvFilter(value as 'all' | LoginEnv)}
              options={[
                { label: '全部', value: 'all' },
                { label: '测试环境', value: 'test' },
                { label: '生产环境', value: 'production' },
              ]}
            />
            <Select
              size="small"
              style={{ width: 132 }}
              value={scopeFilter}
              onChange={value => setScopeFilter(value)}
              options={[
                { label: '全部事项标识', value: 'all' },
                { label: '个人', value: 'smzy' },
                { label: '法人', value: 'qykj' },
                { label: '个人 / 法人', value: 'both' },
              ]}
            />
            <Input.Search
              allowClear
              size="small"
              placeholder="按名称或地址搜索"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              style={{ width: 220 }}
            />
          </Space>
        }
      >
        <Table<LoginUrl>
          rowKey="id"
          pagination={false}
          size="middle"
          dataSource={filtered}
          scroll={{ x: 820 }}
          locale={{ emptyText: urls.length ? '未匹配到地址' : '暂无地址，点击右上角新增' }}
          columns={[
            { title: '地址名称', dataIndex: 'name', width: 180 },
            {
              title: '环境',
              dataIndex: 'env',
              width: 100,
              render: (value: LoginEnv) => (
                <Tag bordered={false} color={value === 'production' ? 'green' : 'blue'}>
                  {value === 'production' ? '生产环境' : '测试环境'}
                </Tag>
              ),
            },
            {
              title: '事项标识',
              dataIndex: 'userType',
              width: 130,
              render: (value: LoginUrlScope = 'both') => (
                <Tag bordered={false} color={urlScopeColor[value] || 'cyan'}>
                  {urlScopeLabel[value] || '个人 / 法人'}
                </Tag>
              ),
            },
            {
              title: '目标地址',
              dataIndex: 'url',
              render: (value: string) => (
                <Space size={6} align="start">
                  <span className="code-pill">{value}</span>
                  <Button type="text" size="small" icon={<CopyOutlined aria-hidden />} aria-label="复制地址" onClick={() => void copyText(value, '已复制目标地址')} />
                </Space>
              ),
            },
            {
              title: '操作',
              width: 190,
              render: (_, row) => (
                <Space>
                  <Button type="link" size="small" onClick={() => window.open(row.url, '_blank', 'noopener,noreferrer')}>
                    访问
                  </Button>
                  <Button type="link" size="small" onClick={() => open(row)}>
                    编辑
                  </Button>
                  <Popconfirm title={`删除地址“${row.name}”？`} okText="删除" cancelText="取消" onConfirm={() => void remove(row.id)}>
                    <Button type="link" danger size="small">
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Section>

      <Modal
        title={editing === 'new' ? '新增地址' : '编辑地址'}
        open={!!editing}
        onCancel={() => !busy && setEditing(null)}
        onOk={() => form.submit()}
        okText="保存"
        cancelText="取消"
        confirmLoading={busy}
        maskClosable={!busy}
        closable={!busy}
      >
        <Form form={form} layout="vertical" onFinish={save} className="code-form">
          <Form.Item label="地址名称" name="name" rules={[{ required: true, whitespace: true, message: '请填写地址名称' }]}>
            <Input maxLength={80} autoComplete="off" placeholder="例如：出生一件事" />
          </Form.Item>
          <Form.Item label="环境" name="env" rules={[{ required: true, message: '请选择环境' }]}>
            <Segmented
              className="env-segmented"
              options={[
                { label: '测试环境', value: 'test' },
                { label: '生产环境', value: 'production' },
              ]}
            />
          </Form.Item>
          <Form.Item label="事项标识" name="userType" rules={[{ required: true, message: '请选择事项标识' }]}>
            <Segmented
              options={[
                { label: '个人', value: 'smzy' },
                { label: '法人', value: 'qykj' },
                { label: '个人 / 法人', value: 'both' },
              ]}
            />
          </Form.Item>
          <Form.Item
            label="目标地址"
            name="url"
            rules={[
              { required: true, whitespace: true, message: '请填写目标地址' },
              { pattern: /^https?:\/\//i, message: '地址需以 http:// 或 https:// 开头' },
            ]}
          >
            <Input.TextArea rows={3} maxLength={2000} autoComplete="off" placeholder="https://..." />
          </Form.Item>
          {error && <ErrorState message={error} />}
        </Form>
      </Modal>
    </>
  );
}

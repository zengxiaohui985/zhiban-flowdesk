import { useRef, useState } from 'react';
import { CopyOutlined, KeyOutlined, LinkOutlined, LoginOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Table, Tag, message } from 'antd';
import type { LoginAccount, LoginAccountInput, LoginEnv, LoginTokenResult, LoginUserType } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

const userTypeLabel: Record<LoginUserType, string> = { smzy: '个人（smzy）', qykj: '法人（qykj）' };
const userTypeColor: Record<LoginUserType, string> = { smzy: 'blue', qykj: 'purple' };

async function copyText(text: string, tip: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.success(tip);
  } catch {
    message.error('复制失败，请手动选中复制');
  }
}

export function LoginHelperPage({ accounts }: { accounts: LoginAccount[] }) {
  const [env, setEnv] = useState<LoginEnv>('test');
  const [selectedId, setSelectedId] = useState<string>(accounts[0]?.id || '__custom__');
  const [customUserId, setCustomUserId] = useState('');
  const [customUserType, setCustomUserType] = useState<LoginUserType>('smzy');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<LoginTokenResult | null>(null);
  const pending = useRef<AbortController | null>(null);

  const selectedAccount = accounts.find(item => item.id === selectedId) || null;
  const isCustom = !selectedAccount;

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
      const data = await api<LoginTokenResult>('/login-helper/token', { userId, userType, env }, { signal: controller.signal });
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
          <p>选择目标环境与登录账号，自动调用授权接口生成 token 并拼接免登地址</p>
        </div>
        <Button onClick={() => { location.hash = 'login-accounts'; }}>管理常用账号</Button>
      </div>

      <div className="results-stack">
        <Section title="生成 Token 与免登">
          <div style={{ display: 'grid', gap: 18, maxWidth: 760 }}>
            <div>
              <div className="muted" style={{ marginBottom: 8 }}>目标环境</div>
              <Segmented
                value={env}
                onChange={value => { setEnv(value as LoginEnv); setResult(null); }}
                options={[
                  { label: '测试环境（zwdtyjschange.sh.gov.cn）', value: 'test' },
                  { label: '正式环境（zwdt.sh.gov.cn）', value: 'production' },
                ]}
              />
            </div>

            <div>
              <div className="muted" style={{ marginBottom: 8 }}>选择账号</div>
              <Select
                style={{ width: '100%' }}
                showSearch
                optionFilterProp="searchText"
                value={isCustom ? '__custom__' : selectedAccount.id}
                onChange={value => { setSelectedId(value); setError(''); setResult(null); }}
                options={[
                  { value: '__custom__', label: '自定义输入 userId', searchText: '自定义 custom' },
                  ...accounts.map(acc => ({
                    value: acc.id,
                    label: `${acc.name} · ${acc.userType === 'smzy' ? '个人' : '法人'} · ${acc.userId}`,
                    searchText: `${acc.name} ${acc.userId} ${acc.userType}`,
                  })),
                ]}
              />
            </div>

            {isCustom ? (
              <div className="configuration-grid">
                <div>
                  <div className="muted" style={{ marginBottom: 6 }}>userId</div>
                  <Input
                    value={customUserId}
                    onChange={e => { setCustomUserId(e.target.value); setError(''); }}
                    placeholder="请输入 userId"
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
                      { value: 'smzy', label: '个人（smzy）' },
                      { value: 'qykj', label: '法人（qykj）' },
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
                一键登录（新标签页打开）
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
                  {result.env === 'production' ? '正式环境' : '测试环境'}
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
                title="授权接口固定为 https://zwdtuser.sh.gov.cn。若目标站点浏览器已登录其他账号导致会话冲突，可点击「复制链接」在无痕窗口打开。"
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
      message.success(`已为「${account.name}」打开${env === 'production' ? '正式' : '测试'}环境登录`);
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
          <p>维护常用登录账号的姓名、userId 与身份类型，保存在本机数据库</p>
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
            placeholder="按姓名或 userId 搜索"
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
                    正式登录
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
            <Input maxLength={120} autoComplete="off" placeholder="请输入完整的 zwdtsw_user_id" />
          </Form.Item>
          <Form.Item label="身份类型" name="userType" rules={[{ required: true, message: '请选择身份类型' }]}>
            <Select
              options={[
                { value: 'smzy', label: '个人（smzy）' },
                { value: 'qykj', label: '法人（qykj）' },
              ]}
            />
          </Form.Item>
          {error && <ErrorState message={error} />}
        </Form>
      </Modal>
    </>
  );
}

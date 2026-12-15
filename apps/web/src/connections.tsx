import { useState } from 'react';
import { Alert, Button, Collapse, Drawer, Form, Input, Popconfirm, Segmented, Select, Space, Switch, Table, Tabs, Tag, Tooltip, message } from 'antd';
import { CheckCircleOutlined, DeleteOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons';
import { birthFeatureDefinitions, systemDefinitions } from '@zhiban/contracts';
import type {
  BirthFeatureId,
  ConnectionInput,
  ConnectionSettings,
  ConnectionSystem,
  DynamicParam,
  GatewayEnv,
  GatewayFeatureInput,
  PublicConnection,
  WandaGatewayInput,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

const featureExtraCredFields: Record<BirthFeatureId, readonly [string, string, string][]> = {
  hukou: [
    ['appkey', 'appkey', 'household.params.appkey（可选）'],
    ['appSecret', 'appSecret', 'household.params.appSecret（可选）'],
    ['serviceCode', 'serviceCode', 'household.params.serviceCode（可选）'],
  ],
  person: [],
  marriage: [
    ['appkey', 'appkey', 'marriage.wed.appkey'],
    ['serviceCode', 'serviceCode', 'marriage.wed.servicecode'],
    ['appSecret', 'appSecret', 'marriage.wed.appsec'],
    ['encSecret', 'encSecret', '16 字节 SM4 密钥（marriage.wed.encSecret）'],
  ],
  delivery: [
    ['cxjg', 'cxjg', '查询机构编码（delivery.organization.code）'],
    ['cxgh', 'cxgh', '查询工号（delivery.operator.code）'],
    ['sk', 'sk', '分娩签名密钥（delivery.secret.key）'],
  ],
};

const envLabels = { test: '测试', production: '生产', custom: '自定义' };
const purposeFields = [
  ['orgName', 'orgName', '机构名称，默认空'],
  ['username', 'username', '操作人，默认空'],
  ['itemName', 'itemName', '事项名称，默认空'],
  ['itemCode', 'itemCode', '事项编码，默认空'],
  ['businessCode', 'businessCode', '业务编码，默认空'],
] as const;

type Change = (settings: ConnectionSettings) => void;

export function ConnectionToolbar({ system, settings, change }: { system: ConnectionSystem; settings?: ConnectionSettings; change?: Change }) {
  const [busy, setBusy] = useState(false);
  if (!settings || !change) return null;

  const label = system === 'cases' ? '办件库环境' : '证照库环境';
  const profiles = settings.profiles.filter(profile => profile.system === system);
  const enabledProfiles = profiles.filter(profile => profile.enabled);
  const activeId = settings.active[system] || '';
  const activeProfile = profiles.find(profile => profile.id === activeId);
  const ready = !!(activeProfile && activeProfile.enabled);

  const canUseStandardEnvLabels =
    enabledProfiles.length > 0 &&
    enabledProfiles.length <= 2 &&
    enabledProfiles.every(p => p.environment === 'test' || p.environment === 'production') &&
    new Set(enabledProfiles.map(p => p.environment)).size === enabledProfiles.length;

  const orderedProfiles = canUseStandardEnvLabels
    ? [...enabledProfiles].sort((a, b) => (a.environment === 'test' ? -1 : b.environment === 'test' ? 1 : 0))
    : enabledProfiles;

  async function switchEnv(profileId: string) {
    setBusy(true);
    try {
      change!(await api<ConnectionSettings>('/connections/active', { system, profileId }, { method: 'PUT' }));
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="env-header-control">
      {enabledProfiles.length > 0 ? (
        enabledProfiles.length <= 2 ? (
          <Segmented
            className="env-segmented"
            disabled={busy}
            value={ready ? activeId : undefined}
            options={orderedProfiles.map(profile => ({
              value: profile.id,
              label: canUseStandardEnvLabels
                ? profile.environment === 'production'
                  ? '生产环境'
                  : '测试环境'
                : profile.name,
            }))}
            onChange={value => void switchEnv(String(value))}
          />
        ) : (
          <Select
            className="env-quick-select"
            aria-label={label}
            loading={busy}
            value={ready ? activeId : undefined}
            placeholder="请选择环境"
            options={enabledProfiles.map(profile => ({
              value: profile.id,
              label: profile.name,
            }))}
            onChange={value => void switchEnv(value)}
          />
        )
      ) : (
        <Tag color="orange" style={{ margin: 0 }}>未配置环境</Tag>
      )}
      <Tooltip title={ready ? `管理${label}配置` : '尚未配置可用环境，点击配置地址和凭据'}>
        <Button
          type={ready ? 'default' : 'primary'}
          icon={<SettingOutlined aria-hidden />}
          aria-label={ready ? '管理环境' : '配置地址和凭据'}
          onClick={() => { location.hash = 'connections'; }}
        />
      </Tooltip>
    </div>
  );
}

export function GatewayFeatureToolbar({ featureId, settings, change }: { featureId: BirthFeatureId; settings?: ConnectionSettings; change?: Change }) {
  const [busy, setBusy] = useState(false);
  if (!settings || !change) return null;

  const def = birthFeatureDefinitions.find(item => item.id === featureId)!;
  const feature = settings.gatewayFeatures[featureId];
  const env: GatewayEnv = feature?.activeEnv || 'test';
  const gwUrl = settings.gateway[env]?.baseUrl || '';
  const featureReady = !!feature?.envs[env]?.ready;
  const ready = !!gwUrl && featureReady;
  const pendingTip = !gwUrl
    ? `万达中台（${env === 'production' ? '生产' : '测试'}）域名未配置`
    : `${env === 'production' ? '生产' : '测试'}环境三要素待配置`;

  async function switchEnv(nextEnv: GatewayEnv) {
    setBusy(true);
    try {
      change!(await api<ConnectionSettings>(`/connections/gateway-features/${featureId}/env`, { env: nextEnv }, { method: 'PUT' }));
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="env-header-control">
      {!ready && (
        <Tooltip title={pendingTip}>
          <Tag color="orange" style={{ margin: 0 }}>待配置</Tag>
        </Tooltip>
      )}
      <Segmented
        className="env-segmented"
        disabled={busy}
        value={env}
        options={[
          { label: '测试环境', value: 'test' },
          { label: '生产环境', value: 'production' },
        ]}
        onChange={value => void switchEnv(value as GatewayEnv)}
      />
      <Tooltip title={ready ? `管理${def.name}配置（${gwUrl}/clientgateway/）` : `${pendingTip}，点击配置`}>
        <Button
          type={ready ? 'default' : 'primary'}
          icon={<SettingOutlined aria-hidden />}
          aria-label={ready ? '管理配置' : '配置地址和三要素'}
          onClick={() => { location.hash = 'connections'; }}
        />
      </Tooltip>
    </div>
  );
}

function parseHeadersJson(value: unknown): Record<string, string> {
  const text = String(value || '').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || Object.values(parsed).some(item => typeof item !== 'string')) {
      throw new Error();
    }
    return parsed as Record<string, string>;
  } catch {
    throw new Error('附加请求头须为 JSON 对象，字段值使用字符串');
  }
}

export function ConnectionsPage({ settings, change }: { settings: ConnectionSettings; change: Change }) {
  // 独立系统（办件库 / 证照库）编辑状态
  const [editing, setEditing] = useState<{ mode: 'new'; system: ConnectionSystem } | { mode: 'edit'; profile: PublicConnection } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pageError, setPageError] = useState('');
  const [form] = Form.useForm();

  // 万达中台地址抽屉状态
  const [gwOpen, setGwOpen] = useState(false);
  const [gwBusy, setGwBusy] = useState(false);
  const [gwError, setGwError] = useState('');
  const [gwForm] = Form.useForm();

  // 出生一件事单功能三要素抽屉状态
  const [editingFeatureId, setEditingFeatureId] = useState<BirthFeatureId | null>(null);
  const [featureTab, setFeatureTab] = useState<GatewayEnv>('test');
  const [featureBusy, setFeatureBusy] = useState(false);
  const [featureError, setFeatureError] = useState('');
  const [featureForm] = Form.useForm();

  const currentSystem: ConnectionSystem = editing ? (editing.mode === 'new' ? editing.system : editing.profile.system) : 'cases';
  const editingProfile = editing?.mode === 'edit' ? editing.profile : null;

  // --- 万达中台地址 ---
  function openGatewayDrawer() {
    setGwError('');
    gwForm.resetFields();
    gwForm.setFieldsValue({
      test: {
        baseUrl: settings.gateway.test.baseUrl,
        headersJson: Object.keys(settings.gateway.test.headers).length ? JSON.stringify(settings.gateway.test.headers, null, 2) : '',
        signTime: settings.gateway.test.signTime || '',
      },
      production: {
        baseUrl: settings.gateway.production.baseUrl,
        headersJson: Object.keys(settings.gateway.production.headers).length ? JSON.stringify(settings.gateway.production.headers, null, 2) : '',
        signTime: settings.gateway.production.signTime || '',
      },
    });
    setGwOpen(true);
  }

  async function saveGateway() {
    setGwBusy(true);
    setGwError('');
    try {
      const values = gwForm.getFieldsValue(true);
      const input: WandaGatewayInput = {
        test: {
          baseUrl: values.test?.baseUrl || '',
          headers: parseHeadersJson(values.test?.headersJson),
          signTime: values.test?.signTime || '',
        },
        production: {
          baseUrl: values.production?.baseUrl || '',
          headers: parseHeadersJson(values.production?.headersJson),
          signTime: values.production?.signTime || '',
        },
      };
      change(await api<ConnectionSettings>('/connections/gateway', input, { method: 'PUT' }));
      setGwOpen(false);
    } catch (err) {
      setGwError(err instanceof Error && err.name === 'Error' ? err.message : errorMessage(err));
    } finally {
      setGwBusy(false);
    }
  }

  // --- 出生一件事功能三要素 ---
  function openFeatureDrawer(id: BirthFeatureId) {
    const feature = settings.gatewayFeatures[id];
    setFeatureError('');
    setFeatureTab(feature?.activeEnv || 'test');
    featureForm.resetFields();
    const defaultHukouParams: DynamicParam[] = [
      { location: 'form', key: 'appkey', value: '' },
      { location: 'form', key: 'serviceCode', value: '' },
      { location: 'form', key: 'timestamp', value: '' },
      { location: 'form', key: 'signature', value: '' },
    ];
    const paramsFor = (env: GatewayEnv) => {
      const existing = feature?.envs[env]?.extraParams || [];
      if (existing.length) return existing.map(item => ({ ...item }));
      return id === 'hukou' ? defaultHukouParams.map(item => ({ ...item })) : [];
    };
    featureForm.setFieldsValue({
      test: { credentials: {}, clearCredentials: false, extraParamsList: paramsFor('test') },
      production: { credentials: {}, clearCredentials: false, extraParamsList: paramsFor('production') },
    });
    setEditingFeatureId(id);
  }

  async function saveFeature() {
    if (!editingFeatureId) return;
    setFeatureBusy(true);
    setFeatureError('');
    try {
      const values = featureForm.getFieldsValue(true);
      const buildEnv = (env: GatewayEnv) => {
        const raw = values[env] || {};
        const extraParams: DynamicParam[] = ((raw.extraParamsList || []) as Partial<DynamicParam>[])
          .map(row => ({
            location: (row?.location === 'query' || row?.location === 'header' ? row.location : 'form') as DynamicParam['location'],
            key: String(row?.key || '').trim(),
            value: String(row?.value ?? ''),
          }))
          .filter(item => !!item.key && item.value !== '');
        return {
          credentials: raw.credentials || {},
          clearCredentials: !!raw.clearCredentials,
          extraParams,
        };
      };
      const input: GatewayFeatureInput = { envs: { test: buildEnv('test'), production: buildEnv('production') } };
      change(await api<ConnectionSettings>(`/connections/gateway-features/${editingFeatureId}`, input, { method: 'PUT' }));
      setEditingFeatureId(null);
    } catch (err) {
      setFeatureError(errorMessage(err));
    } finally {
      setFeatureBusy(false);
    }
  }

  async function switchFeatureEnv(id: BirthFeatureId, env: GatewayEnv) {
    try {
      change(await api<ConnectionSettings>(`/connections/gateway-features/${id}/env`, { env }, { method: 'PUT' }));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  // --- 独立系统（办件库 / 证照库） ---
  function openNew(system: ConnectionSystem) {
    setError('');
    form.resetFields();
    form.setFieldsValue({
      name: '',
      environment: 'test',
      baseUrl: '',
      enabled: true,
      credentials: {},
      clearCredentials: false,
      headersJson: '',
      purpose: Object.fromEntries(purposeFields.map(([key]) => [key, ''])),
      personalHolderType: '居民身份证',
      enterpriseHolderType: '',
      allCategories: undefined,
    });
    setEditing({ mode: 'new', system });
  }

  function openEdit(profile: PublicConnection) {
    setError('');
    form.resetFields();
    form.setFieldsValue({
      name: profile.name,
      environment: profile.environment,
      baseUrl: profile.baseUrl,
      enabled: profile.enabled,
      credentials: {},
      clearCredentials: false,
      headersJson: Object.keys(profile.headers).length ? JSON.stringify(profile.headers, null, 2) : '',
      purpose: Object.fromEntries(purposeFields.map(([key]) => [key, profile.purpose[key] || ''])),
      personalHolderType: profile.personalHolderType || '居民身份证',
      enterpriseHolderType: profile.enterpriseHolderType || '',
      allCategories: profile.allCategories || undefined,
    });
    setEditing({ mode: 'edit', profile });
  }

  async function saveProfile() {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      await form.validateFields();
      const values = form.getFieldsValue(true);
      const headers = parseHeadersJson(values.headersJson);
      const input: ConnectionInput = {
        name: values.name,
        system: currentSystem,
        environment: values.environment,
        enabled: !!values.enabled,
        baseUrl: values.baseUrl || '',
        credentials: values.credentials || {},
        clearCredentials: !!values.clearCredentials,
        headers,
        purpose: currentSystem === 'certificates' ? values.purpose || {} : {},
        personalHolderType: values.personalHolderType || '居民身份证',
        enterpriseHolderType: values.enterpriseHolderType || '',
        allCategories: values.allCategories || null,
      };
      const path = editing.mode === 'new' ? '/connections/profiles' : `/connections/profiles/${editing.profile.id}`;
      const value = await api<ConnectionSettings>(path, input, { method: editing.mode === 'new' ? 'POST' : 'PUT' });
      change(value);
      setEditing(null);
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      setError(err instanceof Error && err.name === 'Error' ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function activateProfile(system: ConnectionSystem, profileId: string) {
    try {
      change(await api<ConnectionSettings>('/connections/active', { system, profileId }, { method: 'PUT' }));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  async function removeProfile(id: string) {
    try {
      change(await api<ConnectionSettings>('/connections/profiles/' + id, undefined, { method: 'DELETE' }));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  const creds =
    currentSystem === 'cases'
      ? [
          ['clientId', 'clientId', '办件应用标识'],
          ['clientSecret', 'clientSecret', '办件密钥'],
        ]
      : [
          ['account', 'account', '证照登录账号'],
          ['password', 'password', '证照登录密码'],
        ];

  const editingFeatureDef = editingFeatureId ? birthFeatureDefinitions.find(item => item.id === editingFeatureId) : null;
  const editingFeatureData = editingFeatureId ? settings.gatewayFeatures[editingFeatureId] : null;

  return (
    <>
      <div className="page-title">
        <div>
          <h1>连接配置</h1>
        </div>
      </div>

      {settings.profiles.some(profile => profile.importedExample) && (
        <Alert
          type="info"
          showIcon
          title="导入的示例资料默认未启用。编辑填写实际的服务地址与凭据并启用后，即可直接用于查询。"
        />
      )}
      {pageError && <ErrorState message={pageError} />}

      <div className="results-stack">
        {/* 1. 万达中台地址（全局公用） */}
        <Section
          title={
            <Space>
              <span>统一网关地址</span>
            </Space>
          }
          extra={
            <Button type="primary" size="small" onClick={openGatewayDrawer}>
              编辑中台地址
            </Button>
          }
        >
          <div className="gateway-grid">
            {(['test', 'production'] as const).map(env => {
              const item = settings.gateway[env];
              const isProd = env === 'production';
              return (
                <div key={env} className="gateway-card">
                  <div className="gateway-card-head">
                    <span className="gateway-card-title">
                      <span className={`env-dot ${isProd ? 'env-dot-prod' : 'env-dot-test'}`} />
                      {isProd ? '生产环境' : '测试环境'}
                    </span>
                    <Tag color={item.baseUrl ? (isProd ? 'green' : 'blue') : 'default'}>{item.baseUrl ? '已配置' : '待配置'}</Tag>
                  </div>
                  <div className="mono">{item.baseUrl || '未填写中台域名'}</div>
                  <div className="muted">
                    固定路径：<span className="mono">/clientgateway/</span>
                    {item.protectedHeaders.length > 0 ? ` · 已保护请求头：${item.protectedHeaders.join('、')}` : ''}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>

        {/* 2. 出生一件事模块（一行对应一个功能按钮） */}
        <Section
          title={
            <Space>
              <span>出生一件事 · 接口三要素</span>
            </Space>
          }
        >
          <Table
            rowKey="id"
            pagination={false}
            scroll={{ x: 860 }}
            dataSource={[...birthFeatureDefinitions]}
            columns={[
              {
                title: '功能模块',
                width: 170,
                render: (_, def) => (
                  <Space size={6}>
                    <span style={{ fontWeight: 500 }}>{def.name}</span>
                    {!def.implemented && <Tag>待接入</Tag>}
                  </Space>
                ),
              },
              {
                title: '当前生效环境',
                width: 140,
                render: (_, def) => {
                  const feature = settings.gatewayFeatures[def.id];
                  return (
                    <Segmented
                      size="small"
                      value={feature?.activeEnv || 'test'}
                      options={[
                        { label: '测试', value: 'test' },
                        { label: '生产', value: 'production' },
                      ]}
                      onChange={value => void switchFeatureEnv(def.id, value as GatewayEnv)}
                    />
                  );
                },
              },
              {
                title: '实际请求组合预览',
                render: (_, def) => {
                  const feature = settings.gatewayFeatures[def.id];
                  const env: GatewayEnv = feature?.activeEnv || 'test';
                  const gwUrl = settings.gateway[env]?.baseUrl || '';
                  const fEnv = feature?.envs[env];
                  const ready = !!gwUrl && !!fEnv?.ready;
                  return (
                    <div>
                      <div className="mono">{gwUrl ? `${gwUrl}/clientgateway/` : '未配中台地址'}</div>
                      <div className={ready ? 'gateway-ready-text' : 'connection-pending'} style={{ marginTop: 3 }}>
                        {ready
                          ? `使用「${env === 'production' ? '生产' : '测试'}」三要素${fEnv.extraParams.length ? ` + ${fEnv.extraParams.length} 项附加参数` : ''}`
                          : !gwUrl
                            ? '请先在上方配置该环境网关地址'
                            : `「${env === 'production' ? '生产' : '测试'}」三要素待补全`}
                      </div>
                    </div>
                  );
                },
              },
              {
                title: '三要素状态',
                width: 120,
                render: (_, def) => {
                  const feature = settings.gatewayFeatures[def.id];
                  const testOk = !!feature?.envs.test.ready;
                  const prodOk = !!feature?.envs.production.ready;
                  return (
                    <div className="feature-status-stack">
                      <div>测试：<span className={testOk ? 'gateway-ready-text' : 'muted'}>{testOk ? '已配置' : '待配置'}</span></div>
                      <div>生产：<span className={prodOk ? 'gateway-ready-text' : 'muted'}>{prodOk ? '已配置' : '待配置'}</span></div>
                    </div>
                  );
                },
              },
              {
                title: '操作',
                width: 110,
                render: (_, def) => (
                  <Button type="link" size="small" onClick={() => openFeatureDrawer(def.id)}>
                    配置三要素
                  </Button>
                ),
              },
            ]}
          />
        </Section>

        {/* 3. 办件库 & 证照库 */}
        {systemDefinitions.map(sys => {
          const rows = settings.profiles.filter(profile => profile.system === sys.id);
          const activeId = settings.active[sys.id];
          return (
            <Section
              key={sys.id}
              title={
                <Space>
                  <span>{sys.name}</span>
                </Space>
              }
              extra={
                <Button type="primary" size="small" icon={<PlusOutlined aria-hidden />} onClick={() => openNew(sys.id)}>
                  新增环境
                </Button>
              }
            >
              <Table<PublicConnection>
                rowKey="id"
                dataSource={rows}
                pagination={false}
                scroll={{ x: 760 }}
                locale={{ emptyText: `暂无${sys.name}环境，点击右上角新增` }}
                columns={[
                  {
                    title: '环境名称',
                    dataIndex: 'name',
                    width: 220,
                    render: (name, row) => (
                      <Space size={6}>
                        <span>{name}</span>
                        {activeId === row.id && row.enabled && (
                          <Tag color="green" icon={<CheckCircleOutlined />}>
                            当前使用
                          </Tag>
                        )}
                      </Space>
                    ),
                  },
                  {
                    title: '环境类型',
                    dataIndex: 'environment',
                    width: 90,
                    render: value => envLabels[value as keyof typeof envLabels],
                  },
                  {
                    title: '服务地址',
                    dataIndex: 'baseUrl',
                    render: value => (value ? <span className="mono">{value}</span> : <span className="muted">未填写</span>),
                  },
                  {
                    title: '状态',
                    width: 115,
                    render: (_, row) => (
                      <Tag color={row.enabled ? 'blue' : 'orange'}>
                        {row.enabled ? '已启用' : row.importedExample ? '示例 · 待配置' : '未启用'}
                      </Tag>
                    ),
                  },
                  {
                    title: '操作',
                    width: 210,
                    render: (_, row) => {
                      const isActive = activeId === row.id;
                      return (
                        <Space>
                          <Button
                            type="link"
                            size="small"
                            disabled={!row.enabled || isActive}
                            onClick={() => void activateProfile(sys.id, row.id)}
                          >
                            {isActive && row.enabled ? '已生效' : '设为当前'}
                          </Button>
                          <Button type="link" size="small" onClick={() => openEdit(row)}>
                            编辑
                          </Button>
                          <Popconfirm
                            title={`删除环境“${row.name}”？`}
                            okText="删除"
                            cancelText="取消"
                            disabled={isActive}
                            onConfirm={() => void removeProfile(row.id)}
                          >
                            <Button type="link" size="small" danger disabled={isActive} title={isActive ? '请先切换其他环境后再删除' : undefined}>
                              删除
                            </Button>
                          </Popconfirm>
                        </Space>
                      );
                    },
                  },
                ]}
              />
            </Section>
          );
        })}
      </div>

      {/* 抽屉 1：编辑万达中台地址 */}
      <Drawer
        title="编辑万达中台地址"
        open={gwOpen}
        onClose={() => !gwBusy && setGwOpen(false)}
        size={560}
        extra={
          <Space>
            <Button disabled={gwBusy} onClick={() => setGwOpen(false)}>取消</Button>
            <Button type="primary" loading={gwBusy} onClick={() => void saveGateway()}>保存地址</Button>
          </Space>
        }
      >
        <Form form={gwForm} layout="vertical">
          {(['test', 'production'] as const).map(env => {
            const isProd = env === 'production';
            const protectedList = settings.gateway[env].protectedHeaders;
            return (
              <div key={env} className="gateway-edit-group">
                <div className="gateway-card-title" style={{ marginBottom: 14 }}>
                  <span className={`env-dot ${isProd ? 'env-dot-prod' : 'env-dot-test'}`} />
                  {isProd ? '生产环境' : '测试环境'}
                </div>
                <Form.Item name={[env, 'baseUrl']} label="中台域名 / IP">
                  <Input autoComplete="off" placeholder={isProd ? 'https://ywopen.sh.gov.cn' : 'https://测试中台域名'} />
                </Form.Item>
                <Form.Item
                  name={[env, 'headersJson']}
                  label="公共请求头（JSON，选填，如 Cookie）"
                  extra={
                    protectedList.length
                      ? `已在本机保护敏感头：${protectedList.join('、')}（留空保留，填入同名空值可清除）`
                      : '留空不发送'
                  }
                >
                  <Input.TextArea autoComplete="off" rows={3} spellCheck={false} placeholder='{"Cookie": "..."}' />
                </Form.Item>
                <Form.Item name={[env, 'signTime']} label="固定签名时间（可选）">
                  <Input autoComplete="off" placeholder="留空自动生成" />
                </Form.Item>
              </div>
            );
          })}
          {gwError && <ErrorState message={gwError} />}
        </Form>
      </Drawer>

      {/* 抽屉 2：配置出生一件事某功能的三要素与动态参数 */}
      <Drawer
        title={editingFeatureDef ? `出生一件事 · ${editingFeatureDef.name}配置` : ''}
        open={!!editingFeatureId}
        onClose={() => !featureBusy && setEditingFeatureId(null)}
        size={620}
        extra={
          <Space>
            <Button disabled={featureBusy} onClick={() => setEditingFeatureId(null)}>取消</Button>
            <Button type="primary" loading={featureBusy} onClick={() => void saveFeature()}>保存配置</Button>
          </Space>
        }
      >
        <Form form={featureForm} layout="vertical">
          <Tabs
            activeKey={featureTab}
            onChange={key => setFeatureTab(key as GatewayEnv)}
            items={(['test', 'production'] as const).map(env => {
              const gwUrl = settings.gateway[env].baseUrl;
              const savedCreds = editingFeatureData?.envs[env]?.credentials || {};
              const hasAnyCred = Object.values(savedCreds).some(Boolean);
              const extraCredFields = editingFeatureId ? featureExtraCredFields[editingFeatureId] : [];
              return {
                key: env,
                label: env === 'production' ? '生产环境' : '测试环境',
                forceRender: true,
                children: (
                  <>
                    <div className="gateway-target-banner">
                      <span className="muted">将自动请求</span>
                      <span className="mono">{gwUrl ? `${gwUrl}/clientgateway/` : '（尚未配置该环境中台域名）'}</span>
                    </div>
                    <Form.Item name={[env, 'credentials', 'appid']} label="appid">
                      <Input.Password
                        autoComplete="new-password"
                        placeholder={savedCreds.appid ? '已保存在本机；留空不修改' : '请填写 appid'}
                      />
                    </Form.Item>
                    <Form.Item name={[env, 'credentials', 'apiid']} label="apiid">
                      <Input.Password
                        autoComplete="new-password"
                        placeholder={savedCreds.apiid ? '已保存在本机；留空不修改' : '请填写 apiid'}
                      />
                    </Form.Item>
                    <Form.Item name={[env, 'credentials', 'gatewayKey']} label="appkey">
                      <Input.Password
                        autoComplete="new-password"
                        placeholder={savedCreds.gatewayKey ? '已保存在本机；留空不修改' : '请填写加密密钥'}
                      />
                    </Form.Item>
                    {extraCredFields.map(([key, label, placeholder]) => (
                      <Form.Item key={key} name={[env, 'credentials', key]} label={label}>
                        <Input.Password
                          autoComplete="new-password"
                          placeholder={savedCreds[key] ? '已保存在本机；留空不修改' : placeholder}
                        />
                      </Form.Item>
                    ))}
                    {hasAnyCred && (
                      <Form.Item name={[env, 'clearCredentials']} label="清除该环境已保存的全部密钥参数" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                    )}

                    <div className="dynamic-params-block">
                      <div className="dynamic-params-head">
                        <span>动态附加参数（除业务输入外，按需增删并选择 Form / Query / Header）</span>
                      </div>
                      <Form.List name={[env, 'extraParamsList']}>
                        {(fields, { add, remove }) => (
                          <>
                            {fields.map(({ key, name, ...restField }) => (
                              <div key={key} className="kv-row">
                                <Form.Item {...restField} name={[name, 'location']} className="kv-loc">
                                  <Select
                                    options={[
                                      { value: 'form', label: 'Form' },
                                      { value: 'query', label: 'Query' },
                                      { value: 'header', label: 'Header' },
                                    ]}
                                  />
                                </Form.Item>
                                <Form.Item {...restField} name={[name, 'key']} className="kv-key">
                                  <Input placeholder="参数名" autoComplete="off" />
                                </Form.Item>
                                <Form.Item {...restField} name={[name, 'value']} className="kv-val">
                                  <Input placeholder="参数值（留空不发送）" autoComplete="off" />
                                </Form.Item>
                                <Button
                                  type="text"
                                  danger
                                  icon={<DeleteOutlined aria-hidden />}
                                  aria-label="删除参数"
                                  onClick={() => remove(name)}
                                />
                              </div>
                            ))}
                            <Button
                              type="dashed"
                              size="small"
                              icon={<PlusOutlined aria-hidden />}
                              onClick={() => add({ location: 'form', key: '', value: '' })}
                            >
                              添加参数
                            </Button>
                          </>
                        )}
                      </Form.List>
                    </div>
                  </>
                ),
              };
            })}
          />
          {featureError && <ErrorState message={featureError} />}
        </Form>
      </Drawer>

      {/* 抽屉 3：编辑独立系统（办件库 / 证照库） */}
      <Drawer
        title={editing ? `${editing.mode === 'new' ? '新增' : '编辑'}${currentSystem === 'cases' ? '办件库' : '证照库'}环境` : ''}
        open={!!editing}
        onClose={() => !busy && setEditing(null)}
        size={560}
        extra={
          <Space>
            <Button disabled={busy} onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" loading={busy} onClick={() => void saveProfile()}>保存</Button>
          </Space>
        }
      >
        <Form form={form} layout="vertical">
          <div className="configuration-grid">
            <Form.Item name="name" label="环境名称" rules={[{ required: true, whitespace: true, message: '请填写环境名称' }]}>
              <Input placeholder={currentSystem === 'cases' ? '例如：办件测试、办件生产' : '例如：证照测试、证照生产'} />
            </Form.Item>
            <Form.Item name="environment" label="环境类型">
              <Select options={Object.entries(envLabels).map(([value, label]) => ({ value, label }))} />
            </Form.Item>
          </div>

          <Form.Item
            name="baseUrl"
            label="服务地址"
          >
            <Input autoComplete="off" placeholder="https://服务域名:端口" />
          </Form.Item>

          {creds.map(([key, label, hint]) => (
            <Form.Item key={key} name={['credentials', key]} label={label}>
              <Input.Password
                autoComplete="new-password"
                placeholder={editingProfile?.credentials[key] ? '已保存在本机；留空不修改' : `请输入${hint}`}
              />
            </Form.Item>
          ))}

          {editingProfile && Object.values(editingProfile.credentials).some(Boolean) && (
            <Form.Item name="clearCredentials" label="清除已保存的凭据" valuePropName="checked">
              <Switch />
            </Form.Item>
          )}

          <Form.Item name="enabled" label="启用此环境" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="未启用" />
          </Form.Item>

          <Collapse
            ghost
            className="more-data"
            items={[
              {
                key: 'advanced',
                label: '高级选项',
                forceRender: true,
                children: (
                  <>
                    {currentSystem === 'certificates' && (
                      <>
                        <div className="configuration-grid">
                          <Form.Item name="personalHolderType" label="个人 holderType">
                            <Input placeholder="居民身份证" />
                          </Form.Item>
                          <Form.Item name="enterpriseHolderType" label="企业 holderType">
                            <Input placeholder="按服务要求填写" />
                          </Form.Item>
                        </div>
                        <Form.Item name="allCategories" label="查询全部证照时 catMainCode 处理">
                          <Select
                            allowClear
                            placeholder="未配置（查询时需指定证照类型）"
                            options={[
                              { value: 'omit', label: '省略该字段' },
                              { value: 'empty', label: '传空字符串' },
                            ]}
                          />
                        </Form.Item>
                        <p className="configuration-note">固定用途字段（可选）：</p>
                        <div className="configuration-grid">
                          {purposeFields.map(([key, label, placeholder]) => (
                            <Form.Item key={key} name={['purpose', key]} label={label}>
                              <Input autoComplete="off" placeholder={placeholder} />
                            </Form.Item>
                          ))}
                        </div>
                      </>
                    )}
                    <Form.Item
                      name="headersJson"
                      label="附加请求头（JSON，选填）"
                      extra={
                        editingProfile?.protectedHeaders.length
                          ? `已在本机保护敏感请求头：${editingProfile.protectedHeaders.join('、')}（留空保留，填入同名空值可清除）`
                          : '仅在服务端要求额外 Cookie 或自定义 Header 时填写'
                      }
                    >
                      <Input.TextArea autoComplete="off" rows={4} spellCheck={false} placeholder='{"Cookie": "..."}' />
                    </Form.Item>
                  </>
                ),
              },
            ]}
          />
          {error && <ErrorState message={error} />}
        </Form>
      </Drawer>
    </>
  );
}

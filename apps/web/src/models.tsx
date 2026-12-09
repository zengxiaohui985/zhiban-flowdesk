import { useEffect, useState } from 'react';
import { ApiOutlined, CheckCircleOutlined, DeleteOutlined, FileTextOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Spin, Switch, Table, Tag, message } from 'antd';
import { aiSkillSceneDefinitions, type AiModelInput, type AiModelSettings, type AiSkillInfo, type AiSkillScene, type PublicAiModel } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

export function ModelsPage() {
  const [settings, setSettings] = useState<AiModelSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');
  const [editing, setEditing] = useState<PublicAiModel | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState('');
  const [formError, setFormError] = useState('');
  const [form] = Form.useForm<AiModelInput>();

  async function load() {
    setLoading(true);
    setPageError('');
    try {
      setSettings(await api<AiModelSettings>('/models'));
    } catch (err) {
      setPageError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function openNew() {
    setFormError('');
    form.resetFields();
    form.setFieldsValue({ name: '', baseUrl: '', model: '', apiKey: '', clearApiKey: false, temperature: 0.1 });
    setEditing('new');
  }

  function openEdit(row: PublicAiModel) {
    setFormError('');
    form.resetFields();
    form.setFieldsValue({
      name: row.name,
      baseUrl: row.baseUrl,
      model: row.model,
      apiKey: '',
      clearApiKey: false,
      temperature: row.temperature,
    });
    setEditing(row);
  }

  async function save() {
    if (!editing) return;
    setBusy(true);
    setFormError('');
    try {
      const values = await form.validateFields();
      const path = editing === 'new' ? '/models' : `/models/${editing.id}`;
      const next = await api<AiModelSettings>(path, values, { method: editing === 'new' ? 'POST' : 'PUT' });
      setSettings(next);
      setEditing(null);
      message.success('模型配置已保存');
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function activate(id: string) {
    try {
      setSettings(await api<AiModelSettings>('/models/active', { id }, { method: 'PUT' }));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  async function remove(id: string) {
    try {
      setSettings(await api<AiModelSettings>(`/models/${id}`, undefined, { method: 'DELETE' }));
      setPageError('');
    } catch (err) {
      setPageError(errorMessage(err));
    }
  }

  async function testModel(row: PublicAiModel) {
    setTestingId(row.id);
    setPageError('');
    try {
      const res = await api<{ ok: boolean; reply: string }>(`/models/${row.id}/test`, {});
      message.success(`「${row.name}」连通成功（回复：${res.reply}）`);
    } catch (err) {
      setPageError(errorMessage(err));
    } finally {
      setTestingId('');
    }
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>模型配置</h1>
          <p>配置 OpenAI 兼容协议的大模型（支持 DeepSeek、通义千问、智谱、Ollama、OpenAI 等），供 AI 语义比对等能力调用</p>
        </div>
        <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={openNew}>
          新增模型
        </Button>
      </div>

      {pageError && <ErrorState message={pageError} retry={() => void load()} />}
      {loading && !settings ? (
        <div className="query-loading"><Spin description="正在加载模型配置" /></div>
      ) : (
        <Section title="已配置模型">
          <Table<PublicAiModel>
            rowKey="id"
            pagination={false}
            dataSource={settings?.models || []}
            scroll={{ x: 780 }}
            locale={{ emptyText: '暂未配置 AI 模型，点击右上角「新增模型」' }}
            columns={[
              {
                title: '名称',
                dataIndex: 'name',
                width: 210,
                render: (name, row) => (
                  <Space size={6}>
                    <span>{name}</span>
                    {settings?.activeModelId === row.id && (
                      <Tag color="green" icon={<CheckCircleOutlined />}>默认</Tag>
                    )}
                  </Space>
                ),
              },
              { title: 'Base URL', dataIndex: 'baseUrl', render: v => <span className="mono">{v}</span> },
              { title: 'Model ID', dataIndex: 'model', width: 180, render: v => <span className="code-pill">{v}</span> },
              {
                title: 'API Key',
                dataIndex: 'hasApiKey',
                width: 95,
                render: has => <Tag color={has ? 'blue' : 'default'}>{has ? '已保存' : '未填写'}</Tag>,
              },
              {
                title: '操作',
                width: 260,
                render: (_, row) => {
                  const isDefault = settings?.activeModelId === row.id;
                  return (
                    <Space>
                      <Button type="link" size="small" disabled={isDefault} onClick={() => void activate(row.id)}>
                        {isDefault ? '已默认' : '设为默认'}
                      </Button>
                      <Button type="link" size="small" icon={<ApiOutlined aria-hidden />} loading={testingId === row.id} onClick={() => void testModel(row)}>
                        测试
                      </Button>
                      <Button type="link" size="small" onClick={() => openEdit(row)}>
                        编辑
                      </Button>
                      <Popconfirm title={`删除模型“${row.name}”？`} okText="删除" cancelText="取消" onConfirm={() => void remove(row.id)}>
                        <Button type="link" size="small" danger>删除</Button>
                      </Popconfirm>
                    </Space>
                  );
                },
              },
            ]}
          />
        </Section>
      )}

      <Drawer
        title={editing === 'new' ? '新增 OpenAI 兼容模型' : '编辑模型配置'}
        open={!!editing}
        onClose={() => !busy && setEditing(null)}
        size={520}
        extra={
          <Space>
            <Button disabled={busy} onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" loading={busy} onClick={() => void save()}>保存</Button>
          </Space>
        }
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="模型名称" rules={[{ required: true, whitespace: true, message: '请填写模型名称' }]}>
            <Input placeholder="例如：DeepSeek-V3、通义千问-Plus、本地 Ollama" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="baseUrl"
            label="Base URL（OpenAI 兼容地址）"
            extra="自动拼接 /chat/completions（若已包含则原样使用）"
            rules={[{ required: true, whitespace: true, message: '请填写 Base URL' }]}
          >
            <Input placeholder="例如：https://api.deepseek.com/v1" autoComplete="off" />
          </Form.Item>
          <Form.Item name="model" label="Model ID" rules={[{ required: true, whitespace: true, message: '请填写 Model ID' }]}>
            <Input placeholder="例如：deepseek-chat、qwen-plus、gpt-4o-mini" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="apiKey"
            label="API Key（本机私密保存，不回显）"
            extra="本地 Ollama 等免鉴权服务可留空"
          >
            <Input.Password
              autoComplete="new-password"
              placeholder={editing && editing !== 'new' && editing.hasApiKey ? '已保存在本机；留空不修改' : '请输入 API Key'}
            />
          </Form.Item>
          {editing && editing !== 'new' && editing.hasApiKey && (
            <Form.Item name="clearApiKey" label="清除已保存的 API Key" valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
          <Form.Item name="temperature" label="温度（Temperature）" extra="语义比对建议使用 0.0 ~ 0.2 保持结果稳定">
            <InputNumber min={0} max={2} step={0.1} style={{ width: 140 }} />
          </Form.Item>
          {formError && <ErrorState message={formError} />}
        </Form>
      </Drawer>
    </>
  );
}

const SCENE_LABELS: Record<AiSkillScene, string> = Object.fromEntries(
  aiSkillSceneDefinitions.map(d => [d.id, d.name]),
) as Record<AiSkillScene, string>;

export function SkillsPage() {
  const [skills, setSkills] = useState<AiSkillInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // 详情/编辑弹窗
  const [editing, setEditing] = useState<AiSkillInfo | null>(null);
  const [editScene, setEditScene] = useState<AiSkillScene>('general');
  const [editEnabled, setEditEnabled] = useState(true);
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);

  // 新增弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createForm] = Form.useForm<{ id: string; title: string; scene: AiSkillScene; enabled: boolean; content: string }>();

  async function load() {
    setLoading(true);
    setError('');
    try {
      setSkills(await api<AiSkillInfo[]>('/skills'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function openDetail(skill: AiSkillInfo) {
    setEditing(skill);
    setEditScene(skill.scene);
    setEditEnabled(skill.enabled);
    setEditContent(skill.content);
  }

  const editDirty = editing
    ? editScene !== editing.scene || editEnabled !== editing.enabled || editContent !== editing.content
    : false;

  async function saveDetail() {
    if (!editing) return;
    setSaving(true);
    try {
      const updated = await api<AiSkillInfo>(
        `/skills/${editing.id}`,
        { scene: editScene, enabled: editEnabled, content: editContent },
        { method: 'PUT' },
      );
      setSkills(old => old.map(s => (s.id === updated.id ? updated : s)));
      setEditing(null);
      message.success(`规则「${updated.name}」已保存`);
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(skill: AiSkillInfo, checked: boolean) {
    try {
      const updated = await api<AiSkillInfo>(`/skills/${skill.id}`, { enabled: checked }, { method: 'PUT' });
      setSkills(old => old.map(s => (s.id === updated.id ? updated : s)));
      message.success(checked ? `已启用「${updated.name}」` : `已停用「${updated.name}」`);
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  async function handleCreate() {
    try {
      const values = await createForm.validateFields();
      setCreateBusy(true);
      const md = values.content.trim().startsWith('#')
        ? values.content.trim()
        : `# ${values.title.trim()}\n\n${values.content.trim()}`;
      const created = await api<AiSkillInfo>(
        '/skills',
        { id: values.id.trim(), scene: values.scene, enabled: values.enabled, content: md },
        { method: 'POST' },
      );
      setCreateOpen(false);
      message.success(`规则「${created.name}」已创建`);
      await load();
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(errorMessage(err));
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await api(`/skills/${id}`, undefined, { method: 'DELETE' });
      setEditing(null);
      message.success('规则已删除');
      await load();
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>规则管理（Skills）</h1>
          <p>按业务场景管理 AI 规则（skills/*/SKILL.md）；绑定场景并启用后，对应业务功能自动加载，无需修改业务页面</p>
        </div>
        <Button
          type="primary"
          icon={<PlusOutlined aria-hidden />}
          onClick={() => {
            createForm.resetFields();
            createForm.setFieldsValue({
              id: '',
              title: '',
              scene: 'birth-case-compare',
              enabled: true,
              content: '## 判定规则\n\n请在此编写该场景的 AI 分析规则与约束。',
            });
            setCreateOpen(true);
          }}
        >
          新增规则
        </Button>
      </div>

      {error && <ErrorState message={error} retry={() => void load()} />}
      {loading ? (
        <div className="query-loading"><Spin description="正在读取规则列表" /></div>
      ) : !skills.length ? (
        <Alert type="info" showIcon title="暂无规则，点击右上角「新增规则」创建" />
      ) : (
        <div className="skills-grid">
          {skills.map(skill => (
                <div
                  key={skill.id}
                  role="button"
                  tabIndex={0}
                  className={`skill-card ${skill.enabled ? '' : 'disabled'}`}
                  onClick={() => openDetail(skill)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openDetail(skill);
                    }
                  }}
                >
                  <div className="skill-card-head">
                    <div className="skill-card-identity">
                      <div className="skill-card-icon">
                        <FileTextOutlined aria-hidden />
                      </div>
                      <div className="skill-card-heading">
                        <strong className="skill-card-title">{skill.name}</strong>
                        <span className="skill-card-id">{skill.id}</span>
                      </div>
                    </div>
                    <span onClick={e => e.stopPropagation()}>
                      <Switch
                        size="small"
                        checked={skill.enabled}
                        onChange={checked => void toggleEnabled(skill, checked)}
                      />
                    </span>
                  </div>
                  <p className="skill-card-summary">{skill.summary}</p>
                  <div className="skill-card-foot">
                    <span className={`skill-scene-pill ${skill.scene === 'general' ? 'general' : ''}`}>
                      {SCENE_LABELS[skill.scene]}
                    </span>
                    <span className={`skill-status-badge ${skill.enabled ? '' : 'off'}`}>
                      {skill.enabled ? '已启用' : '已停用'}
                    </span>
                  </div>
                </div>
          ))}
        </div>
      )}

      {/* 规则详情与编辑弹窗 */}
      <Modal
        title={
          editing ? (
            <Space wrap>
              <span>{editing.name}</span>
              <span className="code-pill">{editing.path}</span>
              {editDirty && <Tag color="orange">未保存</Tag>}
            </Space>
          ) : (
            '规则详情'
          )
        }
        open={Boolean(editing)}
        onCancel={() => !saving && setEditing(null)}
        width={780}
        destroyOnHidden
        footer={
          editing ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Popconfirm
                title={`删除规则“${editing.name}”？`}
                description="将同步删除对应的 skills/ 目录下的 SKILL.md 文件"
                okText="删除"
                cancelText="取消"
                onConfirm={() => void handleDelete(editing.id)}
              >
                <Button danger icon={<DeleteOutlined aria-hidden />}>删除规则</Button>
              </Popconfirm>
              <Space>
                <Button onClick={() => setEditing(null)}>取消</Button>
                <Button type="primary" icon={<SaveOutlined aria-hidden />} loading={saving} disabled={!editDirty} onClick={() => void saveDetail()}>
                  保存
                </Button>
              </Space>
            </div>
          ) : null
        }
      >
        {editing && (
          <div style={{ display: 'grid', gap: 14, paddingTop: 4 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
              <Space>
                <span className="muted">适用场景：</span>
                <Select
                  style={{ width: 220 }}
                  value={editScene}
                  onChange={v => setEditScene(v)}
                  options={aiSkillSceneDefinitions.map(d => ({ label: d.name, value: d.id }))}
                />
              </Space>
              <Space>
                <span className="muted">启用状态：</span>
                <Switch checked={editEnabled} onChange={setEditEnabled} checkedChildren="启用" unCheckedChildren="停用" />
              </Space>
            </div>
            <Input.TextArea
              value={editContent}
              onChange={e => setEditContent(e.target.value)}
              rows={17}
              spellCheck={false}
              className="crypto-textarea"
            />
          </div>
        )}
      </Modal>

      {/* 新增规则弹窗 */}
      <Modal
        title="新增 AI 规则（Skill）"
        open={createOpen}
        onCancel={() => !createBusy && setCreateOpen(false)}
        onOk={() => void handleCreate()}
        okText="创建"
        cancelText="取消"
        confirmLoading={createBusy}
        width={680}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" className="code-form">
          <div className="configuration-grid">
            <Form.Item
              name="id"
              label="规则标识（目录名）"
              rules={[
                { required: true, message: '请填写规则标识' },
                { pattern: /^[a-z0-9-]+$/, message: '仅支持小写字母、数字和连字符' },
              ]}
            >
              <Input placeholder="例如：birth-yibao-rule、sql-helper" autoComplete="off" />
            </Form.Item>
            <Form.Item name="title" label="规则名称" rules={[{ required: true, whitespace: true, message: '请填写规则名称' }]}>
              <Input placeholder="例如：出生办件 · 医保专项补充规则" autoComplete="off" />
            </Form.Item>
          </div>
          <div className="configuration-grid">
            <Form.Item name="scene" label="适用场景" rules={[{ required: true }]}>
              <Select options={aiSkillSceneDefinitions.map(d => ({ label: d.name, value: d.id }))} />
            </Form.Item>
            <Form.Item name="enabled" label="立即启用" valuePropName="checked">
              <Switch checkedChildren="启用" unCheckedChildren="停用" />
            </Form.Item>
          </div>
          <Form.Item name="content" label="规则内容（Markdown）" rules={[{ required: true, whitespace: true, message: '请填写规则内容' }]}>
            <Input.TextArea rows={10} spellCheck={false} className="crypto-textarea" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

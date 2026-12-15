import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileOutlined,
  FormatPainterOutlined,
  PlusOutlined,
  SaveOutlined,
  SendOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Empty,
  Input,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  message,
} from 'antd';
import type {
  GatewayEnv,
  PublicWandaGateway,
  WandaCreds,
  WandaEnvCreds,
  WandaInvokeResult,
  WandaKvItem,
  WandaPresetInput,
  WandaPresetItem,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState } from './components.tsx';

type EditorState = Omit<WandaPresetInput, 'envCreds'> & { id: string | null; envCreds: WandaEnvCreds };

function cleanAppKey(raw: string): string {
  return raw.replace(/[-－—–\s]+/g, '');
}

function emptyCreds(): WandaCreds {
  return { appid: '', apiname: '', appkey: '' };
}

function emptyEditor(): EditorState {
  return {
    id: null,
    name: '',
    env: 'test',
    customUrl: '',
    method: 'POST',
    appid: '',
    apiname: '',
    appkey: '',
    envCreds: { test: emptyCreds(), production: emptyCreds() },
    bodyType: 'json',
    bodyJson: '',
    queryParams: [],
    formParams: [],
    headers: [],
  };
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: contentType.split(';')[0].trim() || 'application/octet-stream' });
}

function KvEditor({
  rows,
  onChange,
  keyPlaceholder = '参数名',
  valuePlaceholder = '参数值',
  hint,
}: {
  rows: WandaKvItem[];
  onChange: (next: WandaKvItem[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  hint?: string;
}) {
  const update = (idx: number, patch: Partial<WandaKvItem>) => {
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };
  const remove = (idx: number) => {
    onChange(rows.filter((_, i) => i !== idx));
  };
  const add = () => {
    onChange([...rows, { key: '', value: '', enabled: true }]);
  };

  return (
    <div className="wanda-kv-wrap">
      {hint && <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{hint}</div>}
      {rows.length > 0 && (
        <div className="wanda-kv-list">
          {rows.map((row, idx) => (
            <div key={idx} className="wanda-kv-row">
              <Checkbox checked={row.enabled !== false} onChange={e => update(idx, { enabled: e.target.checked })} />
              <Input
                size="small"
                value={row.key}
                placeholder={keyPlaceholder}
                onChange={e => update(idx, { key: e.target.value })}
              />
              <Input
                size="small"
                value={row.value}
                placeholder={valuePlaceholder}
                onChange={e => update(idx, { value: e.target.value })}
              />
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined aria-hidden />}
                onClick={() => remove(idx)}
              />
            </div>
          ))}
        </div>
      )}
      <Button
        size="small"
        type="dashed"
        icon={<PlusOutlined aria-hidden />}
        onClick={add}
        style={{ marginTop: rows.length > 0 ? 8 : 0 }}
      >
        添加参数
      </Button>
    </div>
  );
}

export function WandaTesterPage({ gateway }: { gateway?: PublicWandaGateway }) {
  const [presets, setPresets] = useState<WandaPresetItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<EditorState>(emptyEditor);
  const [paramTab, setParamTab] = useState<'body' | 'query' | 'header'>('body');
  const [respTab, setRespTab] = useState<'body' | 'request'>('body');

  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [invokeError, setInvokeError] = useState('');
  const [result, setResult] = useState<WandaInvokeResult | null>(null);
  const [blobUrl, setBlobUrl] = useState<string>('');
  const pendingRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void loadPresets();
  }, []);

  useEffect(() => {
    if (result?.kind === 'binary' && result.bodyBase64) {
      const url = URL.createObjectURL(base64ToBlob(result.bodyBase64, result.contentType));
      setBlobUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setBlobUrl('');
  }, [result]);

  async function loadPresets() {
    setListLoading(true);
    try {
      const list = await api<WandaPresetItem[]>('/wanda/presets', undefined, { method: 'GET' });
      setPresets(list);
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setListLoading(false);
    }
  }

  function selectPreset(item: WandaPresetItem) {
    const envCreds: WandaEnvCreds = item.envCreds || {
      test: item.env === 'test' ? { appid: item.appid, apiname: item.apiname, appkey: item.appkey } : emptyCreds(),
      production: item.env === 'production' ? { appid: item.appid, apiname: item.apiname, appkey: item.appkey } : emptyCreds(),
    };
    setEditor({
      id: item.id,
      name: item.name,
      env: item.env,
      customUrl: item.customUrl,
      method: item.method,
      appid: envCreds[item.env].appid,
      apiname: envCreds[item.env].apiname,
      appkey: envCreds[item.env].appkey,
      envCreds: { test: { ...envCreds.test }, production: { ...envCreds.production } },
      bodyType: item.bodyType,
      bodyJson: item.bodyJson,
      queryParams: item.queryParams || [],
      formParams: item.formParams || [],
      headers: item.headers || [],
    });
    setParamTab('body');
    setRespTab('body');
    setInvokeError('');
    setResult(null);
  }

  function createNew() {
    setEditor(emptyEditor());
    setParamTab('body');
    setRespTab('body');
    setInvokeError('');
    setResult(null);
  }

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return presets;
    return presets.filter(
      p =>
        p.name.toLowerCase().includes(q) ||
        p.apiname.toLowerCase().includes(q) ||
        p.appid.toLowerCase().includes(q) ||
        (p.envCreds?.test.apiname || '').toLowerCase().includes(q) ||
        (p.envCreds?.production.apiname || '').toLowerCase().includes(q),
    );
  }, [presets, search]);

  const curCreds = editor.envCreds[editor.env];
  function updateCurCreds(patch: Partial<WandaCreds>) {
    setEditor(prev => ({
      ...prev,
      envCreds: {
        ...prev.envCreds,
        [prev.env]: { ...prev.envCreds[prev.env], ...patch },
      },
    }));
  }

  const cleanedKey = cleanAppKey(curCreds.appkey);
  const keyHadDashes = curCreds.appkey !== cleanedKey;
  const keyByteLen = useMemo(() => new TextEncoder().encode(cleanedKey).length, [cleanedKey]);
  const keyLenValid = keyByteLen === 0 || [16, 24, 32].includes(keyByteLen);
  const configuredBaseUrl = gateway?.[editor.env]?.baseUrl || '';

  async function handleSave(asNew = false) {
    const name = editor.name.trim() || curCreds.apiname.trim() || editor.envCreds.test.apiname.trim() || editor.envCreds.production.apiname.trim();
    if (!name) {
      message.warning('请先填写接口名称或 apiname');
      return;
    }
    setSaving(true);
    try {
      const nextEnvCreds: WandaEnvCreds = {
        test: {
          appid: editor.envCreds.test.appid.trim(),
          apiname: editor.envCreds.test.apiname.trim(),
          appkey: cleanAppKey(editor.envCreds.test.appkey),
        },
        production: {
          appid: editor.envCreds.production.appid.trim(),
          apiname: editor.envCreds.production.apiname.trim(),
          appkey: cleanAppKey(editor.envCreds.production.appkey),
        },
      };
      const activeCreds = nextEnvCreds[editor.env];
      const payload: WandaPresetInput = {
        name,
        env: editor.env,
        customUrl: '',
        method: editor.method,
        appid: activeCreds.appid,
        apiname: activeCreds.apiname,
        appkey: activeCreds.appkey,
        envCreds: nextEnvCreds,
        bodyType: editor.bodyType,
        bodyJson: editor.bodyJson,
        queryParams: editor.queryParams.filter(r => r.key.trim() || r.value.trim()),
        formParams: editor.formParams.filter(r => r.key.trim() || r.value.trim()),
        headers: editor.headers.filter(r => r.key.trim() || r.value.trim()),
      };
      const saved =
        editor.id && !asNew
          ? await api<WandaPresetItem>(`/wanda/presets/${encodeURIComponent(editor.id)}`, payload, { method: 'PUT' })
          : await api<WandaPresetItem>('/wanda/presets', payload);
      setEditor(prev => ({ ...prev, id: saved.id, name: saved.name, envCreds: saved.envCreds }));
      await loadPresets();
      message.success(editor.id && !asNew ? '已保存' : '已另存为新接口');
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await api(`/wanda/presets/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' });
      setPresets(prev => prev.filter(p => p.id !== id));
      if (editor.id === id) createNew();
      message.success('已删除');
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  async function handleSend() {
    if (!curCreds.appid.trim() || !curCreds.apiname.trim() || !cleanedKey) {
      message.warning(`请完整填写${editor.env === 'production' ? '生产' : '测试'}环境的 appid、apiname 和 appkey`);
      return;
    }
    if (![16, 24, 32].includes(keyByteLen)) {
      message.warning(`appkey 去除横杠后长度为 ${keyByteLen} 位，须为 16、24 或 32 位`);
      return;
    }
    pendingRef.current?.abort();
    const controller = new AbortController();
    pendingRef.current = controller;
    setSending(true);
    setInvokeError('');
    setResult(null);
    setRespTab('body');
    try {
      const res = await api<WandaInvokeResult>(
        '/wanda/invoke',
        {
          env: editor.env,
          customUrl: '',
          method: editor.method,
          appid: curCreds.appid.trim(),
          apiname: curCreds.apiname.trim(),
          appkey: cleanedKey,
          bodyType: editor.method === 'GET' ? 'none' : editor.bodyType,
          bodyJson: editor.bodyJson,
          queryParams: editor.queryParams,
          formParams: editor.formParams,
          headers: editor.headers,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setResult(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      setInvokeError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setSending(false);
    }
  }

  function formatBodyJson() {
    const raw = editor.bodyJson.trim();
    if (!raw) return;
    try {
      const formatted = JSON.stringify(JSON.parse(raw), null, 2);
      setEditor(prev => ({ ...prev, bodyJson: formatted, bodyType: 'json' }));
    } catch {
      message.error('当前 JSON 格式不正确，无法格式化');
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      message.success('已复制');
    } catch {
      message.error('复制失败，请手动选中复制');
    }
  }

  const queryCount = editor.queryParams.filter(r => r.enabled !== false && r.key.trim()).length;
  const formCount = editor.formParams.filter(r => r.enabled !== false && r.key.trim()).length;
  const headerCount = editor.headers.filter(r => r.enabled !== false && r.key.trim()).length;
  const hasBody =
    editor.method === 'POST' &&
    ((editor.bodyType === 'json' && Boolean(editor.bodyJson.trim())) || (editor.bodyType === 'form' && formCount > 0));
  const mime = (result?.contentType || '').split(';')[0].trim().toLowerCase();

  return (
    <>
      <div className="page-title">
        <div>
          <h1>中台接口验证</h1>
        </div>
      </div>

      <div className="wanda-shell">
        <aside className="wanda-sidebar">
          <div className="wanda-sidebar-head">
            <Input
              size="small"
              allowClear
              placeholder="搜索接口"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <Tooltip title="新建接口">
              <Button size="small" type="primary" icon={<PlusOutlined aria-hidden />} onClick={createNew} />
            </Tooltip>
          </div>

          <div className="wanda-preset-list">
            {listLoading ? (
              <div style={{ padding: 24, textAlign: 'center' }}><Spin size="small" /></div>
            ) : filteredPresets.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={search ? '无匹配接口' : '暂无已保存接口'} />
            ) : (
              filteredPresets.map(item => {
                const active = editor.id === item.id;
                return (
                  <div
                    key={item.id}
                    className={`wanda-preset-item ${active ? 'active' : ''}`}
                    onClick={() => selectPreset(item)}
                  >
                    <div className="wanda-preset-top">
                      <span className="wanda-preset-name" title={item.name}>{item.name}</span>
                      <Space size={3}>
                        {(item.envCreds?.test.appid || item.envCreds?.test.apiname) && (
                          <Tag bordered={false} color="blue" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>测试</Tag>
                        )}
                        {(item.envCreds?.production.appid || item.envCreds?.production.apiname) && (
                          <Tag bordered={false} color="green" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>生产</Tag>
                        )}
                      </Space>
                    </div>
                    <div className="wanda-preset-sub">
                      <span className="mono" title={item.apiname || item.envCreds?.test.apiname || item.envCreds?.production.apiname}>{item.apiname || item.envCreds?.test.apiname || item.envCreds?.production.apiname || '未填 apiname'}</span>
                      <Popconfirm
                        title="确定删除这条接口配置？"
                        okText="删除"
                        cancelText="取消"
                        onConfirm={e => {
                          e?.stopPropagation();
                          void handleDelete(item.id);
                        }}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          className="wanda-preset-del"
                          icon={<DeleteOutlined aria-hidden />}
                          onClick={e => e.stopPropagation()}
                        />
                      </Popconfirm>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <div className="wanda-workspace">
          {/* 1. 轻量名称与保存条 */}
          <div className="wanda-name-bar">
            <Input
              variant="borderless"
              placeholder="未命名接口（填写名称便于永久保存）"
              value={editor.name}
              onChange={e => setEditor(prev => ({ ...prev, name: e.target.value }))}
              className="wanda-name-input"
            />
            <Space size={6}>
              <Button size="small" icon={<SaveOutlined aria-hidden />} loading={saving} onClick={() => void handleSave(false)}>
                保存
              </Button>
              {editor.id && (
                <Button size="small" loading={saving} onClick={() => void handleSave(true)}>
                  另存为
                </Button>
              )}
            </Space>
          </div>

          {/* 2. 环境、请求方式与三要素 */}
          <div className="wanda-request-section">
            <div className="wanda-request-bar">
              <Segmented
                className="env-segmented"
                value={editor.env}
                onChange={v => setEditor(prev => ({ ...prev, env: v as GatewayEnv }))}
                options={[
                  { label: '测试环境', value: 'test' },
                  { label: '生产环境', value: 'production' },
                ]}
              />
              <Select
                value={editor.method}
                onChange={v => setEditor(prev => ({ ...prev, method: v }))}
                style={{ width: 88 }}
                options={[
                  { label: 'POST', value: 'POST' },
                  { label: 'GET', value: 'GET' },
                ]}
              />
              {!configuredBaseUrl && (
                <span style={{ fontSize: 12, color: '#d97706' }}>
                  当前环境尚未在「连接配置」中填写万达中台地址
                </span>
              )}
            </div>

            <div className="wanda-creds-stack">
              <div className="wanda-cred-row">
                <span className="wanda-cred-label">appid</span>
                <Input
                  className="mono"
                  placeholder="应用标识"
                  value={curCreds.appid}
                  onChange={e => updateCurCreds({ appid: e.target.value })}
                />
              </div>
              <div className="wanda-cred-row">
                <span className="wanda-cred-label">apiname</span>
                <Input
                  className="mono"
                  placeholder="接口名称"
                  value={curCreds.apiname}
                  onChange={e => updateCurCreds({ apiname: e.target.value })}
                />
              </div>
              <div className="wanda-cred-row">
                <span className="wanda-cred-label">appkey</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    className="mono"
                    placeholder="签名密钥（自动去横杠）"
                    value={curCreds.appkey}
                    status={!keyLenValid ? 'warning' : undefined}
                    onChange={e => updateCurCreds({ appkey: e.target.value })}
                  />
                  {(keyHadDashes || !keyLenValid) && (
                    <div className="wanda-key-hint" style={{ color: keyLenValid ? '#007aff' : '#d97706' }}>
                      {keyHadDashes ? `已自动去横杠 · ${keyByteLen} 位` : `当前 ${keyByteLen} 位，须为 16 / 24 / 32 位`}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 3. 入参区（精简为 3 个页签） */}
            <Tabs
              size="small"
              activeKey={paramTab}
              onChange={k => setParamTab(k as typeof paramTab)}
              items={[
                {
                  key: 'body',
                  label: (
                    <Space size={4}>
                      <span>Body</span>
                      {hasBody && <Badge status="processing" />}
                    </Space>
                  ),
                  children:
                    editor.method === 'GET' ? (
                      <div className="muted" style={{ fontSize: 12, padding: '8px 0' }}>
                        GET 请求不发送 Body，请切换到 Query 或 Header 填写参数
                      </div>
                    ) : (
                      <div>
                        <div className="wanda-body-toolbar">
                          <Radio.Group
                            size="small"
                            value={editor.bodyType}
                            onChange={e => setEditor(prev => ({ ...prev, bodyType: e.target.value }))}
                            options={[
                              { label: 'JSON', value: 'json' },
                              { label: 'Form 表单', value: 'form' },
                              { label: '无', value: 'none' },
                            ]}
                          />
                          {editor.bodyType === 'json' && (
                            <Space size={4}>
                              <Button size="small" type="text" icon={<FormatPainterOutlined aria-hidden />} onClick={formatBodyJson}>
                                格式化
                              </Button>
                              {editor.bodyJson && (
                                <Button size="small" type="text" onClick={() => setEditor(prev => ({ ...prev, bodyJson: '' }))}>
                                  清空
                                </Button>
                              )}
                            </Space>
                          )}
                        </div>

                        {editor.bodyType === 'json' ? (
                          <Input.TextArea
                            className="mono"
                            autoSize={{ minRows: 5, maxRows: 12 }}
                            placeholder='例如：{"zjhm": "310101199001010011", "xm": "张三"}（留空默认发送 {}）'
                            value={editor.bodyJson}
                            onChange={e => setEditor(prev => ({ ...prev, bodyJson: e.target.value }))}
                          />
                        ) : editor.bodyType === 'form' ? (
                          <KvEditor
                            rows={editor.formParams}
                            onChange={rows => setEditor(prev => ({ ...prev, formParams: rows }))}
                          />
                        ) : (
                          <div className="muted" style={{ fontSize: 12, padding: '8px 0' }}>本次请求不发送请求体</div>
                        )}
                      </div>
                    ),
                },
                {
                  key: 'query',
                  label: (
                    <Space size={4}>
                      <span>Query</span>
                      {queryCount > 0 && <Badge count={queryCount} size="small" />}
                    </Space>
                  ),
                  children: (
                    <KvEditor
                      rows={editor.queryParams}
                      onChange={rows => setEditor(prev => ({ ...prev, queryParams: rows }))}
                    />
                  ),
                },
                {
                  key: 'header',
                  label: (
                    <Space size={4}>
                      <span>Header</span>
                      {headerCount > 0 && <Badge count={headerCount} size="small" />}
                    </Space>
                  ),
                  children: (
                    <KvEditor
                      rows={editor.headers}
                      onChange={rows => setEditor(prev => ({ ...prev, headers: rows }))}
                      keyPlaceholder="请求头名"
                      valuePlaceholder="请求头值"
                      hint="appid、apiname、signature 已自动生成注入，无需重复填写"
                    />
                  ),
                },
              ]}
            />
            <div className="wanda-submit-bar">
              <Button
                type="primary"
                icon={<SendOutlined aria-hidden />}
                loading={sending}
                onClick={() => void handleSend()}
              >
                发送验证
              </Button>
            </div>
          </div>

          {/* 4. 响应区（页签化，去掉折叠框套娃） */}
          <div className="wanda-response-section">
            <Tabs
              size="small"
              activeKey={respTab}
              onChange={k => setRespTab(k as typeof respTab)}
              tabBarExtraContent={
                result ? (
                  <Space size={6} wrap>
                    <Tag color={result.status >= 200 && result.status < 300 ? 'green' : 'red'} style={{ margin: 0 }}>
                      {result.status} {result.statusText}
                    </Tag>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {result.elapsedMs} ms · {formatBytes(result.size)}
                    </span>
                    {result.kind !== 'binary' && result.bodyText && (
                      <Button size="small" type="text" icon={<CopyOutlined aria-hidden />} onClick={() => void copyText(result.bodyText || '')}>
                        复制
                      </Button>
                    )}
                    {result.kind === 'binary' && blobUrl && (
                      <Button
                        size="small"
                        type="primary"
                        icon={<DownloadOutlined aria-hidden />}
                        href={blobUrl}
                        download={result.filename || 'gateway-file'}
                      >
                        下载文件
                      </Button>
                    )}
                  </Space>
                ) : null
              }
              items={[
                {
                  key: 'body',
                  label: '响应内容',
                  children: sending ? (
                    <div style={{ padding: '32px 0', textAlign: 'center' }}>
                      <Spin />
                      <div className="muted" style={{ marginTop: 10 }}>正在调用万达中台接口…</div>
                    </div>
                  ) : invokeError ? (
                    <ErrorState message={invokeError} retry={() => void handleSend()} />
                  ) : !result ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="填写三要素与入参后点击「发送验证」" />
                  ) : result.kind === 'binary' ? (
                    <div className="wanda-binary-box">
                      <Alert
                        type="info"
                        showIcon
                        icon={<FileOutlined />}
                        title={`文件流：${result.filename || '未知文件'}（${mime || 'application/octet-stream'}，${formatBytes(result.size)}）`}
                      />
                      {mime.startsWith('image/') && blobUrl && (
                        <div className="wanda-binary-preview">
                          <img src={blobUrl} alt={result.filename || 'preview'} style={{ maxWidth: '100%', maxHeight: 460 }} />
                        </div>
                      )}
                      {mime === 'application/pdf' && blobUrl && (
                        <div className="wanda-binary-preview">
                          <iframe src={blobUrl} title={result.filename || 'PDF 预览'} style={{ width: '100%', height: 520, border: 0 }} />
                        </div>
                      )}
                    </div>
                  ) : (
                    <pre className="wanda-response-pre mono">{result.bodyText || '（空响应）'}</pre>
                  ),
                },
                {
                  key: 'request',
                  label: '请求详情',
                  disabled: !result,
                  children: result ? (
                    <div className="wanda-snapshot">
                      <div>
                        <strong>请求地址：</strong>
                        <span className="mono">{result.requestSnapshot.method} {result.requestSnapshot.url}</span>
                      </div>
                      <div style={{ marginTop: 10 }}><strong>请求头（含自动签名）：</strong></div>
                      <pre className="wanda-snapshot-pre mono">{JSON.stringify(result.requestSnapshot.headers, null, 2)}</pre>
                      {result.requestSnapshot.bodyPreview && (
                        <>
                          <div style={{ marginTop: 10 }}><strong>请求体：</strong></div>
                          <pre className="wanda-snapshot-pre mono">{result.requestSnapshot.bodyPreview}</pre>
                        </>
                      )}
                    </div>
                  ) : null,
                },
              ]}
            />
          </div>
        </div>
      </div>
    </>
  );
}

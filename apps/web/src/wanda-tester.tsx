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
  Collapse,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  message,
} from 'antd';
import type {
  GatewayEnv,
  PublicWandaGateway,
  WandaInvokeResult,
  WandaKvItem,
  WandaPresetInput,
  WandaPresetItem,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

type EditorState = WandaPresetInput & { id: string | null };

function cleanAppKey(raw: string): string {
  return raw.replace(/[-－—–\s]+/g, '');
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
      <Button size="small" type="dashed" icon={<PlusOutlined aria-hidden />} onClick={add} style={{ marginTop: rows.length > 0 ? 8 : 0 }}>
        添加一行
      </Button>
    </div>
  );
}

export function WandaTesterPage({ gateway }: { gateway?: PublicWandaGateway }) {
  const [presets, setPresets] = useState<WandaPresetItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<EditorState>(emptyEditor);
  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [paramTab, setParamTab] = useState<'body' | 'form' | 'query' | 'header'>('body');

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
    setEditor({
      id: item.id,
      name: item.name,
      env: item.env,
      customUrl: item.customUrl,
      method: item.method,
      appid: item.appid,
      apiname: item.apiname,
      appkey: item.appkey,
      bodyType: item.bodyType,
      bodyJson: item.bodyJson,
      queryParams: item.queryParams || [],
      formParams: item.formParams || [],
      headers: item.headers || [],
    });
    setShowCustomUrl(Boolean(item.customUrl));
    setParamTab(item.bodyType === 'form' ? 'form' : 'body');
    setInvokeError('');
    setResult(null);
  }

  function createNew() {
    setEditor(emptyEditor());
    setShowCustomUrl(false);
    setParamTab('body');
    setInvokeError('');
    setResult(null);
  }

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return presets;
    return presets.filter(
      p => p.name.toLowerCase().includes(q) || p.apiname.toLowerCase().includes(q) || p.appid.toLowerCase().includes(q),
    );
  }, [presets, search]);

  const cleanedKey = cleanAppKey(editor.appkey);
  const keyHadDashes = editor.appkey !== cleanedKey;
  const keyByteLen = useMemo(() => new TextEncoder().encode(cleanedKey).length, [cleanedKey]);
  const keyLenValid = keyByteLen === 0 || [16, 24, 32].includes(keyByteLen);

  const configuredBaseUrl = gateway?.[editor.env]?.baseUrl || '';

  async function handleSave(asNew = false) {
    const name = editor.name.trim() || editor.apiname.trim();
    if (!name) {
      message.warning('请先填写接口名称或 apiname');
      return;
    }
    setSaving(true);
    try {
      const payload: WandaPresetInput = {
        name,
        env: editor.env,
        customUrl: showCustomUrl ? editor.customUrl.trim() : '',
        method: editor.method,
        appid: editor.appid.trim(),
        apiname: editor.apiname.trim(),
        appkey: cleanedKey,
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
      setEditor(prev => ({ ...prev, id: saved.id, name: saved.name, appkey: saved.appkey }));
      await loadPresets();
      message.success(editor.id && !asNew ? '已更新保存' : '已永久保存');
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
    if (!editor.appid.trim() || !editor.apiname.trim() || !cleanedKey) {
      message.warning('请完整填写 appid、apiname 和 appkey');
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
    try {
      const res = await api<WandaInvokeResult>(
        '/wanda/invoke',
        {
          env: editor.env,
          customUrl: showCustomUrl ? editor.customUrl.trim() : '',
          method: editor.method,
          appid: editor.appid.trim(),
          apiname: editor.apiname.trim(),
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
      message.error('当前 Body 不是合法 JSON，无法格式化');
    }
  }

  async function copyText(text: string, label = '已复制') {
    try {
      await navigator.clipboard.writeText(text);
      message.success(label);
    } catch {
      message.error('复制失败，请手动选中复制');
    }
  }

  const queryCount = editor.queryParams.filter(r => r.enabled !== false && r.key.trim()).length;
  const formCount = editor.formParams.filter(r => r.enabled !== false && r.key.trim()).length;
  const headerCount = editor.headers.filter(r => r.enabled !== false && r.key.trim()).length;
  const mime = (result?.contentType || '').split(';')[0].trim().toLowerCase();

  return (
    <>
      <div className="page-title">
        <div>
          <h1>中台接口验证</h1>
          <p className="muted">填写万达中台三要素和入参即可发起验证，自动去横杠计算签名，支持永久保存常用接口</p>
        </div>
      </div>

      <div className="wanda-layout">
        <aside className="wanda-sidebar">
          <div className="wanda-sidebar-head">
            <Input
              size="small"
              allowClear
              placeholder="搜索已保存接口"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <Button size="small" type="primary" icon={<PlusOutlined aria-hidden />} onClick={createNew}>
              新建
            </Button>
          </div>
          <div className="wanda-preset-list">
            {listLoading ? (
              <div style={{ padding: 24, textAlign: 'center' }}><Spin size="small" /></div>
            ) : filteredPresets.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={search ? '无匹配接口' : '暂无保存的接口'} />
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
                      <Tag color={item.env === 'production' ? 'green' : 'blue'} style={{ margin: 0, fontSize: 10 }}>
                        {item.env === 'production' ? '生产' : '测试'}
                      </Tag>
                    </div>
                    <div className="wanda-preset-sub">
                      <span className="mono" title={item.apiname}>{item.apiname || '未填 apiname'}</span>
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

        <div className="wanda-main">
          <Section
            title={
              <Input
                variant="borderless"
                placeholder="输入接口名称（方便永久保存，例如：医保参保查询）"
                value={editor.name}
                onChange={e => setEditor(prev => ({ ...prev, name: e.target.value }))}
                style={{ fontWeight: 600, fontSize: 15, paddingLeft: 0, maxWidth: 420 }}
              />
            }
            extra={
              <Space>
                <Button icon={<SaveOutlined aria-hidden />} loading={saving} onClick={() => void handleSave(false)}>
                  {editor.id ? '保存修改' : '永久保存'}
                </Button>
                {editor.id && (
                  <Button loading={saving} onClick={() => void handleSave(true)}>
                    另存为
                  </Button>
                )}
                <Button
                  type="primary"
                  icon={<SendOutlined aria-hidden />}
                  loading={sending}
                  onClick={() => void handleSend()}
                >
                  发送验证
                </Button>
              </Space>
            }
          >
            <div className="wanda-env-row">
              <Space wrap>
                <Segmented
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
                  style={{ width: 92 }}
                  options={[
                    { label: 'POST', value: 'POST' },
                    { label: 'GET', value: 'GET' },
                  ]}
                />
                <span className="muted" style={{ fontSize: 12 }}>
                  {showCustomUrl
                    ? '使用下方自定义地址'
                    : configuredBaseUrl
                      ? `网关：${configuredBaseUrl}`
                      : '当前环境未在连接配置中填写网关地址'}
                </span>
              </Space>
              <Button type="link" size="small" onClick={() => setShowCustomUrl(v => !v)}>
                {showCustomUrl ? '使用连接配置地址' : '自定义网关地址'}
              </Button>
            </div>

            {showCustomUrl && (
              <Input
                style={{ marginBottom: 12 }}
                placeholder="例如：https://xxx.sh.gov.cn/clientgateway/"
                value={editor.customUrl}
                onChange={e => setEditor(prev => ({ ...prev, customUrl: e.target.value }))}
              />
            )}

            <div className="wanda-creds-grid">
              <div>
                <div className="wanda-field-label">appid</div>
                <Input
                  placeholder="应用标识 appid"
                  value={editor.appid}
                  onChange={e => setEditor(prev => ({ ...prev, appid: e.target.value }))}
                />
              </div>
              <div>
                <div className="wanda-field-label">apiname</div>
                <Input
                  placeholder="接口名称 apiname"
                  value={editor.apiname}
                  onChange={e => setEditor(prev => ({ ...prev, apiname: e.target.value }))}
                />
              </div>
              <div>
                <div className="wanda-field-label">appkey</div>
                <Input.Password
                  placeholder="签名密钥（自动去除横杠）"
                  value={editor.appkey}
                  status={!keyLenValid ? 'warning' : undefined}
                  onChange={e => setEditor(prev => ({ ...prev, appkey: e.target.value }))}
                />
                {(keyHadDashes || !keyLenValid) && (
                  <div className="wanda-key-hint" style={{ color: keyLenValid ? '#255fd0' : '#d97706' }}>
                    {keyHadDashes ? `已自动去除横杠 · 有效长度 ${keyByteLen} 位` : `当前 ${keyByteLen} 位，签名密钥须为 16 / 24 / 32 位`}
                  </div>
                )}
              </div>
            </div>

            <Tabs
              activeKey={paramTab}
              onChange={k => setParamTab(k as typeof paramTab)}
              tabBarExtraContent={
                editor.method === 'POST' ? (
                  <Space size={6}>
                    <span className="muted" style={{ fontSize: 12 }}>请求体：</span>
                    <Segmented
                      size="small"
                      value={editor.bodyType}
                      onChange={v => {
                        const next = v as EditorState['bodyType'];
                        setEditor(prev => ({ ...prev, bodyType: next }));
                        if (next === 'json') setParamTab('body');
                        if (next === 'form') setParamTab('form');
                      }}
                      options={[
                        { label: 'JSON', value: 'json' },
                        { label: 'Form', value: 'form' },
                        { label: '无', value: 'none' },
                      ]}
                    />
                  </Space>
                ) : (
                  <span className="muted" style={{ fontSize: 12 }}>GET 请求仅发送 Query 与 Header</span>
                )
              }
              items={[
                {
                  key: 'body',
                  label: (
                    <Space size={4}>
                      <span>Body (JSON)</span>
                      {editor.method === 'POST' && editor.bodyType === 'json' && editor.bodyJson.trim() ? <Badge status="processing" /> : null}
                    </Space>
                  ),
                  children: (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                        <span className="muted" style={{ fontSize: 12 }}>直接粘贴 JSON 请求报文（空内容默认发送 {'{}'}）</span>
                        <Space size={4}>
                          <Button size="small" icon={<FormatPainterOutlined aria-hidden />} onClick={formatBodyJson}>
                            格式化
                          </Button>
                          {editor.bodyJson && (
                            <Button size="small" onClick={() => setEditor(prev => ({ ...prev, bodyJson: '' }))}>
                              清空
                            </Button>
                          )}
                        </Space>
                      </div>
                      <Input.TextArea
                        className="mono"
                        autoSize={{ minRows: 5, maxRows: 14 }}
                        placeholder='例如：{"zjhm": "310101199001010011", "xm": "张三"}'
                        value={editor.bodyJson}
                        onChange={e => setEditor(prev => ({ ...prev, bodyJson: e.target.value, bodyType: 'json' }))}
                      />
                    </div>
                  ),
                },
                {
                  key: 'form',
                  label: (
                    <Space size={4}>
                      <span>Form</span>
                      {formCount > 0 && <Badge count={formCount} size="small" />}
                    </Space>
                  ),
                  children: (
                    <KvEditor
                      rows={editor.formParams}
                      onChange={rows => setEditor(prev => ({ ...prev, formParams: rows, bodyType: 'form' }))}
                      hint="以 application/x-www-form-urlencoded 表单形式发送（勾选生效）"
                    />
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
                      hint="拼接在网关 URL 后的查询参数"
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
                      hint="appid、apiname、signature 已由系统自动生成注入，无需重复填写"
                    />
                  ),
                },
              ]}
            />
          </Section>

          <Section
            title="响应结果"
            extra={
              result && (
                <Space wrap>
                  <Tag color={result.status >= 200 && result.status < 300 ? 'green' : 'red'}>
                    HTTP {result.status} {result.statusText}
                  </Tag>
                  <Tag>{result.elapsedMs} ms</Tag>
                  <Tag>{formatBytes(result.size)}</Tag>
                  {result.kind !== 'binary' && result.bodyText && (
                    <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={() => void copyText(result.bodyText || '')}>
                      复制结果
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
              )
            }
          >
            {sending ? (
              <div style={{ padding: '36px 0', textAlign: 'center' }}>
                <Spin />
                <div className="muted" style={{ marginTop: 10 }}>正在调用万达中台接口…</div>
              </div>
            ) : invokeError ? (
              <ErrorState message={invokeError} retry={() => void handleSend()} />
            ) : !result ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="填写三要素与入参后，点击「发送验证」查看返回结果" />
            ) : (
              <div className="wanda-result-stack">
                {result.kind === 'binary' ? (
                  <div className="wanda-binary-box">
                    <Alert
                      type="info"
                      showIcon
                      icon={<FileOutlined />}
                      title={`返回文件流：${result.filename || '未知文件'}（${mime || 'application/octet-stream'}，${formatBytes(result.size)}）`}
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
                )}

                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'snapshot',
                      label: '查看实际请求详情（含自动计算的 signature，便于排查）',
                      children: (
                        <div className="wanda-snapshot">
                          <div><strong>请求地址：</strong><span className="mono">{result.requestSnapshot.method} {result.requestSnapshot.url}</span></div>
                          <div style={{ marginTop: 8 }}><strong>请求头：</strong></div>
                          <pre className="wanda-snapshot-pre mono">{JSON.stringify(result.requestSnapshot.headers, null, 2)}</pre>
                          {result.requestSnapshot.bodyPreview && (
                            <>
                              <div style={{ marginTop: 8 }}><strong>请求体：</strong></div>
                              <pre className="wanda-snapshot-pre mono">{result.requestSnapshot.bodyPreview}</pre>
                            </>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

import { useEffect, useMemo, useState } from 'react';
import {
  ClearOutlined,
  CopyOutlined,
  DeleteOutlined,
  KeyOutlined,
  LockOutlined,
  SaveOutlined,
  ThunderboltOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { Button, Collapse, Empty, Input, Modal, Popconfirm, Select, Space, Tag, message } from 'antd';
import type {
  CryptoAlgorithm,
  CryptoDecryptResult,
  CryptoEncoding,
  CryptoHistoryItem,
  CryptoKeyItem,
  CryptoMode,
  CryptoSmartHit,
  CryptoSmartResult,
} from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { ErrorState, Section } from './components.tsx';

const RENDER_LIMIT = 512 * 1024;
const DETAIL_LIMIT = 200;

async function copyText(text: string, tip = '已复制到剪贴板') {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    message.success(tip);
  } catch {
    message.error('复制失败，请手动复制');
  }
}

function RestoredView({ originalText, hits }: { originalText: string; hits: CryptoSmartHit[] }) {
  const nodes = useMemo(() => {
    const truncated = originalText.length > RENDER_LIMIT;
    const text = truncated ? originalText.slice(0, RENDER_LIMIT) : originalText;
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    hits.forEach((h, idx) => {
      if (h.index < cursor) return;
      if (truncated && h.index >= RENDER_LIMIT) return;
      if (h.index > cursor) parts.push(text.slice(cursor, h.index));
      const previewOrig = h.value.length > 80 ? h.value.slice(0, 80) + '…' : h.value;
      parts.push(
        <mark key={`${h.index}-${idx}`} className="crypto-hit" title={`${h.algorithm} · 原密文：${previewOrig}`}>
          {h.plaintext}
        </mark>,
      );
      cursor = h.index + h.value.length;
    });
    if (truncated) {
      parts.push('\n\n… …（结果超过 512KB，仅预览前 512KB，完整内容请点右上角「复制结果」）');
    } else if (cursor < text.length) {
      parts.push(text.slice(cursor));
    }
    return parts;
  }, [originalText, hits]);

  return <pre className="crypto-output-pre">{nodes}</pre>;
}

export function CryptoPage() {
  const [algorithm, setAlgorithm] = useState<CryptoAlgorithm>('sm4');
  const [mode, setMode] = useState<CryptoMode>('ecb');
  const [encoding, setEncoding] = useState<CryptoEncoding>('hex');
  const [iv, setIv] = useState('0000000000000000');
  const [keyValue, setKeyValue] = useState('');
  const [text, setText] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outputPlain, setOutputPlain] = useState('');
  const [outputMeta, setOutputMeta] = useState('');
  const [smartHits, setSmartHits] = useState<CryptoSmartHit[] | null>(null);
  const [smartOriginal, setSmartOriginal] = useState('');

  // 密钥管理 & 历史记录（本机 SQLite）
  const [keys, setKeys] = useState<CryptoKeyItem[]>([]);
  const [history, setHistory] = useState<CryptoHistoryItem[]>([]);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveKeyName, setSaveKeyName] = useState('');
  const [keysModalOpen, setKeysModalOpen] = useState(false);

  async function loadSaved() {
    try {
      const [k, h] = await Promise.all([api<CryptoKeyItem[]>('/crypto/keys'), api<CryptoHistoryItem[]>('/crypto/history')]);
      setKeys(k);
      setHistory(h);
    } catch { /* ignore initial load error */ }
  }

  useEffect(() => {
    void loadSaved();
  }, []);

  async function refreshHistory() {
    try {
      setHistory(await api<CryptoHistoryItem[]>('/crypto/history'));
    } catch { /* ignore */ }
  }

  function clearAll() {
    setText('');
    setOutputPlain('');
    setOutputMeta('');
    setSmartHits(null);
    setSmartOriginal('');
    setError('');
  }

  async function handleEncrypt() {
    if (!keyValue.trim()) return setError('请输入密钥');
    if (!text) return setError('请输入要加密的文本');
    setBusy(true);
    setError('');
    try {
      const res = await api<{ output: string; algorithm: string }>('/crypto/encrypt', {
        text,
        key: keyValue.trim(),
        algorithm,
        mode,
        encoding,
        iv: iv.trim() || undefined,
      });
      setOutputPlain(res.output);
      setOutputMeta(`${res.algorithm} · ${res.output.length.toLocaleString()} 字符`);
      setSmartHits(null);
      setSmartOriginal('');
      void refreshHistory();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDecrypt() {
    if (!keyValue.trim()) return setError('请输入密钥');
    if (!text.trim()) return setError('请输入要解密的文本');
    setBusy(true);
    setError('');
    try {
      const res = await api<CryptoDecryptResult>('/crypto/decrypt', {
        text,
        key: keyValue.trim(),
        algorithm,
        mode,
        encoding,
        iv: iv.trim() || undefined,
      });
      if (res.kind === 'plain') {
        setOutputPlain(res.output);
        setOutputMeta(`${res.algorithm} · ${res.output.length.toLocaleString()} 字符`);
        setSmartHits(null);
        setSmartOriginal('');
      } else {
        applySmartResult(text, res);
      }
      void refreshHistory();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function applySmartResult(source: string, res: CryptoSmartResult) {
    setOutputPlain(res.restored);
    setSmartHits(res.hits);
    setSmartOriginal(source);
    if (res.hits.length === 0) {
      setOutputMeta(`扫描 ${res.scanned} 段候选，未命中可解密内容（请检查密钥）`);
    } else {
      const counts: Record<string, number> = {};
      for (const h of res.hits) counts[h.algorithm] = (counts[h.algorithm] || 0) + 1;
      const summary = Object.entries(counts)
        .map(([k, v]) => `${k}×${v}`)
        .join(' · ');
      setOutputMeta(`命中 ${res.hits.length} 段 · ${summary}${res.truncated ? '（已达 5000 段上限）' : ''}`);
    }
  }

  async function handleSmartDecrypt() {
    if (!keyValue.trim()) return setError('请先输入密钥，智能识别使用当前密钥进行尝试');
    if (!text) return setError('请先粘贴需要识别的日志或文本');
    setBusy(true);
    setError('');
    try {
      const res = await api<CryptoSmartResult>('/crypto/smart-decrypt', {
        text,
        key: keyValue.trim(),
        iv: iv.trim() || undefined,
      });
      applySmartResult(text, res);
      if (res.hits.length > 0) void refreshHistory();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveKey() {
    if (!saveKeyName.trim()) return message.warning('请填写密钥名称');
    try {
      const saved = await api<CryptoKeyItem>('/crypto/keys', {
        name: saveKeyName.trim(),
        algorithm,
        mode,
        encoding,
        keyValue: keyValue.trim(),
        iv: algorithm === 'sm4' && mode === 'cbc' ? iv.trim() || '0000000000000000' : '',
      });
      setKeys(old => [saved, ...old]);
      setSaveModalOpen(false);
      setSaveKeyName('');
      message.success(`密钥「${saved.name}」已保存`);
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  async function handleRemoveKey(id: string) {
    try {
      await api(`/crypto/keys/${id}`, undefined, { method: 'DELETE' });
      setKeys(old => old.filter(item => item.id !== id));
    } catch (err) {
      message.error(errorMessage(err));
    }
  }

  async function handleRemoveHistory(id: string) {
    try {
      await api(`/crypto/history/${id}`, undefined, { method: 'DELETE' });
      setHistory(old => old.filter(item => item.id !== id));
    } catch { /* ignore */ }
  }

  async function handleClearHistory() {
    try {
      await api('/crypto/history', undefined, { method: 'DELETE' });
      setHistory([]);
    } catch { /* ignore */ }
  }

  return (
    <>
      <div className="page-title">
        <div>
          <h1>加解密</h1>
          <p>支持 SM4（ECB / CBC，Hex 与 Base64）与 AES 加解密，以及长日志智能识别密文并原位高亮还原</p>
        </div>
      </div>

      <div className="results-stack">
        {/* 参数与密钥条 */}
        <Section title="算法与密钥">
          <div className="crypto-controls">
            <div className="crypto-field" style={{ width: 120 }}>
              <label>算法</label>
              <Select
                value={algorithm}
                onChange={setAlgorithm}
                options={[
                  { value: 'sm4', label: 'SM4（国密）' },
                  { value: 'aes', label: 'AES' },
                ]}
              />
            </div>

            {algorithm === 'sm4' && (
              <>
                <div className="crypto-field" style={{ width: 100 }}>
                  <label>模式</label>
                  <Select
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'ecb', label: 'ECB' },
                      { value: 'cbc', label: 'CBC' },
                    ]}
                  />
                </div>
                <div className="crypto-field" style={{ width: 110 }}>
                  <label>密文格式</label>
                  <Select
                    value={encoding}
                    onChange={setEncoding}
                    options={[
                      { value: 'hex', label: 'Hex' },
                      { value: 'base64', label: 'Base64' },
                    ]}
                  />
                </div>
              </>
            )}

            {algorithm === 'sm4' && mode === 'cbc' && (
              <div className="crypto-field" style={{ width: 200 }}>
                <label>IV（16 位）</label>
                <Input value={iv} onChange={e => setIv(e.target.value)} placeholder="0000000000000000" autoComplete="off" />
              </div>
            )}

            <div className="crypto-field" style={{ flex: '1 1 260px' }}>
              <label>密钥</label>
              <Input.Password
                value={keyValue}
                onChange={e => { setKeyValue(e.target.value); setError(''); }}
                placeholder="请输入密钥"
                autoComplete="new-password"
              />
            </div>

            <Space wrap style={{ paddingTop: 22 }}>
              <Button
                icon={<SaveOutlined aria-hidden />}
                onClick={() => {
                  if (!keyValue.trim()) return message.warning('请先输入密钥');
                  setSaveKeyName('');
                  setSaveModalOpen(true);
                }}
              >
                保存密钥
              </Button>
              <Button icon={<KeyOutlined aria-hidden />} onClick={() => setKeysModalOpen(true)}>
                已存密钥（{keys.length}）
              </Button>
            </Space>
          </div>

          <div className="crypto-action-bar">
            <Space wrap>
              <Button type="primary" icon={<ThunderboltOutlined aria-hidden />} loading={busy} onClick={() => void handleSmartDecrypt()}>
                智能识别解密
              </Button>
              <Button icon={<LockOutlined aria-hidden />} loading={busy} onClick={() => void handleEncrypt()}>
                加密
              </Button>
              <Button icon={<UnlockOutlined aria-hidden />} loading={busy} onClick={() => void handleDecrypt()}>
                解密
              </Button>
              <Button icon={<ClearOutlined aria-hidden />} onClick={clearAll}>
                清空
              </Button>
            </Space>
            <span className="muted">智能识别支持 HEX、Base64（SM4 / AES）及 ###(hex)### 自动原位还原</span>
          </div>

          {error && <div style={{ marginTop: 14 }}><ErrorState message={error} /></div>}
        </Section>

        {/* 左右双栏：输入与结果 */}
        <div className="crypto-panes">
          <Section
            title="输入文本"
            extra={<span className="muted">{text.length ? `${text.length.toLocaleString()} 字符` : '支持粘贴长日志或报文'}</span>}
          >
            <Input.TextArea
              value={text}
              onChange={e => { setText(e.target.value); setError(''); }}
              rows={14}
              spellCheck={false}
              className="crypto-textarea"
              placeholder="粘贴明文、密文或混排日志（例如包含多个 SM4 / AES / ###(hex)### 密文段的 JSON 或日志）..."
            />
          </Section>

          <Section
            title="输出结果"
            extra={
              <Space>
                {outputMeta && <span className="muted">{outputMeta}</span>}
                <Button size="small" icon={<CopyOutlined aria-hidden />} disabled={!outputPlain} onClick={() => void copyText(outputPlain, '已复制完整结果')}>
                  复制结果
                </Button>
              </Space>
            }
          >
            {!outputPlain ? (
              <div className="crypto-empty">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点击「智能识别解密」「加密」或「解密」查看结果" />
              </div>
            ) : smartHits && smartHits.length > 0 ? (
              <RestoredView originalText={smartOriginal} hits={smartHits} />
            ) : (
              <pre className="crypto-output-pre">{outputPlain}</pre>
            )}
          </Section>
        </div>

        {/* 识别明细（仅智能识别命中时展示） */}
        {smartHits && smartHits.length > 0 && (
          <Section title={`识别明细（共 ${smartHits.length} 段）`}>
            <div className="crypto-detail-list">
              {smartHits.slice(0, DETAIL_LIMIT).map((hit, idx) => (
                <div key={`${hit.index}-${idx}`} className="crypto-detail-item">
                  <Tag color="green">#{idx + 1} {hit.algorithm}</Tag>
                  <span className="crypto-detail-plain" title={hit.plaintext}>{hit.plaintext}</span>
                  <Button size="small" type="link" icon={<CopyOutlined aria-hidden />} onClick={() => void copyText(hit.plaintext, `已复制第 ${idx + 1} 段明文`)}>
                    复制
                  </Button>
                </div>
              ))}
              {smartHits.length > DETAIL_LIMIT && (
                <div className="muted" style={{ paddingTop: 6 }}>
                  … 其余 {smartHits.length - DETAIL_LIMIT} 段未逐条展示（不影响上方完整还原文本）
                </div>
              )}
            </div>
          </Section>
        )}

        {/* 最近历史记录 */}
        <Section
          title={`最近历史（${history.length} 条）`}
          extra={
            history.length > 0 && (
              <Popconfirm title="清空全部历史记录？" okText="清空" cancelText="取消" onConfirm={() => void handleClearHistory()}>
                <Button size="small" type="link" danger>清空历史</Button>
              </Popconfirm>
            )
          }
        >
          <Collapse
            ghost
            defaultActiveKey={history.length ? ['history'] : []}
            items={[
              {
                key: 'history',
                label: '点击历史记录可一键回填输入与密钥',
                children: !history.length ? (
                  <span className="muted">暂无历史记录</span>
                ) : (
                  <div className="crypto-history-list">
                    {history.slice(0, 10).map(item => (
                      <div
                        key={item.id}
                        className="crypto-history-item"
                        onClick={() => {
                          setText(item.input);
                          if (item.algorithm === 'aes' || item.algorithm === 'sm4') setAlgorithm(item.algorithm);
                          if (item.mode === 'ecb' || item.mode === 'cbc') setMode(item.mode);
                          if (item.encoding === 'hex' || item.encoding === 'base64') setEncoding(item.encoding);
                          if (item.iv) setIv(item.iv);
                          if (item.keyValue) setKeyValue(item.keyValue);
                          setOutputPlain('');
                          setSmartHits(null);
                          setError('');
                        }}
                      >
                        <Tag color={item.action === 'encrypt' ? 'blue' : item.action === 'smart' ? 'green' : 'purple'}>
                          {item.action === 'encrypt' ? '加密' : item.action === 'smart' ? '智能解密' : '解密'}
                        </Tag>
                        <span className="mono muted">{item.algorithm.toUpperCase()}{item.algorithm === 'sm4' ? `-${item.mode.toUpperCase()}` : ''}</span>
                        <span className="crypto-history-snippet">{item.input}</span>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined aria-hidden />}
                          aria-label="删除历史"
                          onClick={e => {
                            e.stopPropagation();
                            void handleRemoveHistory(item.id);
                          }}
                        />
                      </div>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        </Section>
      </div>

      {/* 保存密钥弹窗 */}
      <Modal
        title="保存常用密钥"
        open={saveModalOpen}
        onCancel={() => setSaveModalOpen(false)}
        onOk={() => void handleSaveKey()}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <div style={{ paddingTop: 12 }}>
          <Input
            value={saveKeyName}
            onChange={e => setSaveKeyName(e.target.value)}
            placeholder="请输入密钥名称，例如：测试日志 SM4 密钥"
            maxLength={60}
            autoFocus
            onPressEnter={() => void handleSaveKey()}
          />
          <p className="muted" style={{ marginTop: 10 }}>
            将连同当前算法（{algorithm.toUpperCase()}{algorithm === 'sm4' ? `-${mode.toUpperCase()} / ${encoding}` : ''}）一起保存在本机数据库。
          </p>
        </div>
      </Modal>

      {/* 已存密钥弹窗 */}
      <Modal
        title="已保存的常用密钥"
        open={keysModalOpen}
        onCancel={() => setKeysModalOpen(false)}
        footer={null}
        width={620}
        destroyOnHidden
      >
        {!keys.length ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已保存的密钥" />
        ) : (
          <div className="crypto-key-list">
            {keys.map(item => (
              <div key={item.id} className="crypto-key-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Space size={6}>
                    <strong>{item.name}</strong>
                    <Tag>{item.algorithm.toUpperCase()}{item.algorithm === 'sm4' ? `-${item.mode.toUpperCase()} · ${item.encoding}` : ''}</Tag>
                  </Space>
                  <div className="mono muted" style={{ marginTop: 4 }}>
                    {item.keyValue}{item.iv ? ` · IV: ${item.iv}` : ''}
                  </div>
                </div>
                <Space>
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => {
                      setAlgorithm(item.algorithm);
                      setMode(item.mode);
                      setEncoding(item.encoding);
                      setKeyValue(item.keyValue);
                      if (item.iv) setIv(item.iv);
                      setKeysModalOpen(false);
                      message.success(`已载入密钥「${item.name}」`);
                    }}
                  >
                    选用
                  </Button>
                  <Popconfirm title={`删除密钥“${item.name}”？`} okText="删除" cancelText="取消" onConfirm={() => void handleRemoveKey(item.id)}>
                    <Button size="small" danger type="link">删除</Button>
                  </Popconfirm>
                </Space>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}

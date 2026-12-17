import { useMemo, useState } from 'react';
import {
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { App as AntApp, Button, Empty, Input, Segmented, Space, Switch, Tag, Tooltip } from 'antd';
import type { BirthE2eApiTrace } from '@zhiban/contracts';

const STAGE_LABELS: Record<BirthE2eApiTrace['stage'], string> = {
  precheck: '前置自检',
  father_auth: '父亲填报',
  mother_submit: '母亲填报',
  father_sign: '父亲签章',
  other: '其他',
};

function formatTraceTime(ts: number) {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function formatBytes(str: string) {
  const bytes = new TextEncoder().encode(str || '').length;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function tryPrettyJson(raw: string, pretty: boolean): string {
  if (!raw) return '（空）';
  if (!pretty) return raw;
  const trimmed = raw.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return raw;
    }
  }
  return raw;
}

function buildCurlCommand(trace: BirthE2eApiTrace): string {
  const lines = [`curl -X ${trace.method} '${trace.url.replace(/'/g, "'\\''")}'`];
  for (const [k, v] of Object.entries(trace.reqHeaders || {})) {
    lines.push(`  -H '${k}: ${String(v).replace(/'/g, "'\\''")}'`);
  }
  if (trace.reqBody) {
    lines.push(`  --data-raw '${trace.reqBody.replace(/'/g, "'\\''")}'`);
  }
  return lines.join(' \\\n');
}

function HighlightText({ text, keyword }: { text: string; keyword: string }) {
  const q = keyword.trim();
  if (!q || !text) return <>{text}</>;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const parts: Array<{ str: string; hit: boolean }> = [];
  let cursor = 0;
  let hits = 0;
  while (cursor < text.length && hits < 200) {
    const idx = lowerText.indexOf(lowerQ, cursor);
    if (idx === -1) break;
    if (idx > cursor) parts.push({ str: text.slice(cursor, idx), hit: false });
    parts.push({ str: text.slice(idx, idx + q.length), hit: true });
    cursor = idx + q.length;
    hits += 1;
  }
  if (cursor < text.length) parts.push({ str: text.slice(cursor), hit: false });
  return (
    <>
      {parts.map((part, i) =>
        part.hit ? (
          <mark key={i} className="e2e-trace-mark">
            {part.str}
          </mark>
        ) : (
          <span key={i}>{part.str}</span>
        ),
      )}
    </>
  );
}

export function BirthE2eTracesPanel({
  traces,
  loading,
  onRefresh,
}: {
  traces: BirthE2eApiTrace[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const { message } = AntApp.useApp();
  const [keyword, setKeyword] = useState('');
  const [onlyError, setOnlyError] = useState(false);
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [prettyMode, setPrettyMode] = useState(true);
  const [showHeadersMap, setShowHeadersMap] = useState<Record<string, boolean>>({});

  const errorCount = useMemo(() => traces.filter(t => !t.ok).length, [traces]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return traces.filter(t => {
      if (onlyError && t.ok) return false;
      if (stageFilter !== 'all' && t.stage !== stageFilter) return false;
      if (!q) return true;
      const hay = [
        t.method,
        t.path,
        t.url,
        t.errorText || '',
        t.reqBody,
        t.resBody,
        JSON.stringify(t.reqHeaders || {}),
        JSON.stringify(t.resHeaders || {}),
      ]
        .join('\n')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [traces, keyword, onlyError, stageFilter]);

  function copyRaw(text: string, label: string) {
    void navigator.clipboard?.writeText(text);
    message.success(`已复制${label}`);
  }

  return (
    <div className="e2e-traces-shell">
      <div className="e2e-traces-toolbar">
        <Input
          allowClear
          prefix={<SearchOutlined style={{ color: '#868e9c' }} />}
          placeholder="搜索路径、请求体或响应体"
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
          style={{ flex: '1 1 300px', maxWidth: 420 }}
        />

        <Segmented
          size="small"
          value={stageFilter}
          onChange={v => setStageFilter(String(v))}
          options={[
            { label: `全部 (${traces.length})`, value: 'all' },
            { label: '父亲填报', value: 'father_auth' },
            { label: '母亲填报', value: 'mother_submit' },
            { label: '父亲签章', value: 'father_sign' },
          ]}
        />

        <Space size={10} style={{ marginLeft: 'auto' }}>
          <label className="e2e-traces-switch-label">
            <Switch size="small" checked={onlyError} onChange={setOnlyError} />
            <span>
              仅看异常
              {errorCount > 0 && <Tag color="error" style={{ marginInlineStart: 4 }}>{errorCount}</Tag>}
            </span>
          </label>

          <Tooltip title="切换 JSON 格式化或原始字符串视图">
            <Button
              size="small"
              icon={<CodeOutlined />}
              type={prettyMode ? 'default' : 'primary'}
              onClick={() => setPrettyMode(v => !v)}
            >
              {prettyMode ? '格式化 JSON' : '原始文本'}
            </Button>
          </Tooltip>

          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>
            刷新
          </Button>
        </Space>
      </div>



      {filtered.length === 0 ? (
        <div className="e2e-traces-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={traces.length === 0 ? '本次运行暂未采集到业务接口记录' : '没有匹配当前筛选条件的接口记录'}
          />
        </div>
      ) : (
        <div className="e2e-traces-list">
          {filtered.map(trace => {
            const isOpen = expandedId === trace.id;
            const isError = !trace.ok;
            const showHeaders = Boolean(showHeadersMap[trace.id]);
            const reqText = tryPrettyJson(trace.reqBody, prettyMode);
            const resText = tryPrettyJson(trace.resBody, prettyMode);

            return (
              <div key={trace.id} className={`e2e-trace-row ${isError ? 'is-error' : ''} ${isOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="e2e-trace-summary"
                  onClick={() => setExpandedId(prev => (prev === trace.id ? null : trace.id))}
                >
                  <span className="e2e-trace-chevron">{isOpen ? <DownOutlined /> : <RightOutlined />}</span>
                  <span className="e2e-trace-seq mono">#{trace.seq}</span>
                  <Tag
                    className="mono"
                    color={trace.method === 'POST' ? 'blue' : trace.method === 'GET' ? 'green' : 'default'}
                    style={{ marginInlineEnd: 0, minWidth: 48, textAlign: 'center' }}
                  >
                    {trace.method}
                  </Tag>
                  <Tag
                    className="mono"
                    color={isError ? 'error' : trace.status >= 200 && trace.status < 300 ? 'success' : 'warning'}
                    style={{ marginInlineEnd: 0, minWidth: 44, textAlign: 'center' }}
                  >
                    {trace.status || 'ERR'}
                  </Tag>

                  <div className="e2e-trace-path-wrap">
                    <span className="e2e-trace-path mono">
                      <HighlightText text={trace.path} keyword={keyword} />
                    </span>
                    {isError && trace.errorText && (
                      <span className="e2e-trace-err-hint">
                        <WarningOutlined /> {trace.errorText}
                      </span>
                    )}
                  </div>

                  <div className="e2e-trace-right-meta">
                    <Tag style={{ marginInlineEnd: 0 }}>{STAGE_LABELS[trace.stage] || trace.stage}</Tag>
                    <span className="mono muted">{trace.durationMs}ms</span>
                    <span className="mono muted">{formatBytes(trace.resBody)}</span>
                    <span className="mono muted">{formatTraceTime(trace.ts)}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="e2e-trace-detail">
                    <div className="e2e-trace-detail-bar">
                      <div className="e2e-trace-full-url mono" title={trace.url}>
                        {trace.url}
                      </div>
                      <Space size={6} wrap>
                        <Button
                          size="small"
                          onClick={() =>
                            setShowHeadersMap(old => ({ ...old, [trace.id]: !old[trace.id] }))
                          }
                        >
                          {showHeaders ? '隐藏 Headers' : '查看完整 Headers'}
                        </Button>
                        <Button
                          size="small"
                          icon={<CopyOutlined />}
                          onClick={() => copyRaw(buildCurlCommand(trace), ' cURL 命令')}
                        >
                          复制 cURL
                        </Button>
                      </Space>
                    </div>

                    {showHeaders && (
                      <div className="e2e-trace-panes" style={{ marginBottom: 10 }}>
                        <div className="e2e-trace-pane">
                          <div className="e2e-trace-pane-head">
                            <strong>Request Headers ({Object.keys(trace.reqHeaders || {}).length})</strong>
                            <Button
                              type="text"
                              size="small"
                              icon={<CopyOutlined />}
                              onClick={() => copyRaw(JSON.stringify(trace.reqHeaders || {}, null, 2), '请求头')}
                            >
                              复制
                            </Button>
                          </div>
                          <pre className="e2e-trace-pre is-compact mono">
                            <HighlightText text={JSON.stringify(trace.reqHeaders || {}, null, 2)} keyword={keyword} />
                          </pre>
                        </div>

                        <div className="e2e-trace-pane">
                          <div className="e2e-trace-pane-head">
                            <strong>Response Headers ({Object.keys(trace.resHeaders || {}).length})</strong>
                            <Button
                              type="text"
                              size="small"
                              icon={<CopyOutlined />}
                              onClick={() => copyRaw(JSON.stringify(trace.resHeaders || {}, null, 2), '响应头')}
                            >
                              复制
                            </Button>
                          </div>
                          <pre className="e2e-trace-pre is-compact mono">
                            <HighlightText text={JSON.stringify(trace.resHeaders || {}, null, 2)} keyword={keyword} />
                          </pre>
                        </div>
                      </div>
                    )}

                    <div className="e2e-trace-panes">
                      <div className="e2e-trace-pane">
                        <div className="e2e-trace-pane-head">
                          <Space size={6}>
                            <strong>请求体 Request Body</strong>
                            <span className="mono muted">{formatBytes(trace.reqBody)}</span>
                          </Space>
                          <Button
                            type="text"
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() => copyRaw(trace.reqBody || '', '原始请求体')}
                          >
                            复制原文
                          </Button>
                        </div>
                        <pre className="e2e-trace-pre mono">
                          <HighlightText text={reqText} keyword={keyword} />
                        </pre>
                      </div>

                      <div className="e2e-trace-pane">
                        <div className="e2e-trace-pane-head">
                          <Space size={6}>
                            <strong>响应体 Response Body</strong>
                            <span className="mono muted">{formatBytes(trace.resBody)}</span>
                          </Space>
                          <Button
                            type="text"
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() => copyRaw(trace.resBody || '', '原始响应体')}
                          >
                            复制原文
                          </Button>
                        </div>
                        <pre className="e2e-trace-pre mono">
                          <HighlightText text={resText} keyword={keyword} />
                        </pre>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

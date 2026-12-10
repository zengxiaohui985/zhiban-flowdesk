import { useEffect, useMemo, useState } from 'react';
import { DeleteOutlined } from '@ant-design/icons';
import { Alert, AutoComplete, Button, Card, Collapse, Empty, Input, Modal, Space, Table, Tabs, message } from 'antd';
import type { ReactNode } from 'react';
import type { DataRecord, QueryHistoryItem } from '@zhiban/contracts';
import { labels } from './labels.ts';
import { saveFile } from './api.ts';
export const labelOf = (key: string) => labels[key] || key;
export const shown = (value: unknown): string => value === null || value === undefined || value === '' ? '未提供' : typeof value === 'object' ? JSON.stringify(value) : String(value);

const LONG_TEXT_LIMIT = 120;
const PREVIEW_LENGTH = 72;

function detectBase64ImageSrc(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length < 64) return null;
  if (/^data:image\/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) return trimmed.replace(/\s+/g, '');
  const compact = trimmed.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(compact)) return null;
  if (compact.startsWith('/9j/')) return `data:image/jpeg;base64,${compact}`;
  if (compact.startsWith('iVBORw0KGgo')) return `data:image/png;base64,${compact}`;
  if (compact.startsWith('R0lGODlh') || compact.startsWith('R0lGODdh')) return `data:image/gif;base64,${compact}`;
  if (compact.startsWith('UklGR')) return `data:image/webp;base64,${compact}`;
  return null;
}

export function FieldValue({ value, label }: { value: unknown; label?: string }) {
  const [open, setOpen] = useState<'text' | 'image' | null>(null);
  const text = shown(value);
  if (text.length <= LONG_TEXT_LIMIT) return <>{text}</>;
  const imageSrc = typeof value === 'string' ? detectBase64ImageSrc(value) : null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      message.success('已复制完整内容');
    } catch {
      message.error('复制失败，请手动展开后复制');
    }
  }
  return (
    <span className="long-value">
      <span className="long-value-preview">{text.slice(0, PREVIEW_LENGTH)}…</span>
      <span className="long-value-meta">共 {text.length.toLocaleString()} 字符</span>
      <Space size={6} className="long-value-actions">
        {imageSrc && <Button type="link" size="small" onClick={() => setOpen('image')}>查看图片</Button>}
        <Button type="link" size="small" onClick={() => setOpen('text')}>查看全文</Button>
        <Button type="link" size="small" onClick={() => void copy()}>复制</Button>
      </Space>
      <Modal
        title={label ? `${label}（共 ${text.length.toLocaleString()} 字符）` : `完整内容（共 ${text.length.toLocaleString()} 字符）`}
        open={open !== null}
        onCancel={() => setOpen(null)}
        width={760}
        destroyOnHidden
        footer={
          <Space>
            {imageSrc && open === 'text' && <Button onClick={() => setOpen('image')}>切换图片预览</Button>}
            {imageSrc && open === 'image' && <Button onClick={() => setOpen('text')}>查看原始文本</Button>}
            <Button onClick={() => void copy()}>复制全文</Button>
            <Button type="primary" onClick={() => setOpen(null)}>关闭</Button>
          </Space>
        }
      >
        {open === 'image' && imageSrc ? (
          <img src={imageSrc} alt={label || '字段图片'} className="file-image" />
        ) : (
          <pre className="long-value-modal-text">{text}</pre>
        )}
      </Modal>
    </span>
  );
}

export function DataGrid({ entries }: { entries: [string, unknown][] }) {
  return <dl className="data-grid">{entries.map(([key, value], index) => <div key={key + index}><dt>{labelOf(key)}</dt><dd className={value === null || value === '' || value === undefined ? 'muted' : ''}><FieldValue value={value} label={labelOf(key)} /></dd></div>)}</dl>;
}
export function DataView({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (!value || typeof value !== 'object') return <span className="data-value"><FieldValue value={value} /></span>;
  if (depth > 8) return <pre className="raw-data">{JSON.stringify(value, null, 2)}</pre>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="muted">暂无记录</span>;
    const objects = value.every(item => item && typeof item === 'object' && !Array.isArray(item));
    const keys = objects ? [...new Set(value.flatMap(item => Object.keys(item)))] : [];
    if (objects && keys.length <= 5 && value.every(item => Object.values(item).every(v => v === null || typeof v !== 'object'))) {
      return <Table size="small" pagination={false} rowKey={(_, index) => String(index)} dataSource={value} scroll={{ x: 'max-content' }} columns={keys.map(key => ({ title: labelOf(key), dataIndex: key, render: v => <FieldValue value={v} label={labelOf(key)} /> }))} />;
    }
    return <Collapse className="records-collapse" defaultActiveKey={['0']} items={value.map((item, index) => ({ key: String(index), label: `${index + 1} · ${item?.XM || item?.name || '记录'}`, children: <DataView value={item} depth={depth + 1} /> }))} />;
  }
  const data = value as DataRecord;
  if (Object.hasOwn(data, 'XM') && Object.hasOwn(data, 'SFZJBH')) {
    const fields = ['XM', 'SFZJBH', 'CSRQ', 'XB', 'HZHYHZGX'];
    return <><DataGrid entries={fields.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])} /><Collapse ghost className="more-data" items={[{ key: 'more', label: '更多成员信息', children: <DataView value={Object.fromEntries(Object.entries(data).filter(([key]) => !fields.includes(key)))} depth={depth + 1} /> }]} /></>;
  }
  const primitive = Object.entries(data).filter(([, v]) => v === null || typeof v !== 'object');
  const nested = Object.entries(data).filter(([, v]) => v !== null && typeof v === 'object');
  if (!primitive.length && !nested.length) return <span className="muted">暂无数据</span>;
  return <div className="structured-data">{primitive.length > 0 && <DataGrid entries={primitive} />}{nested.map(([key, v]) => <section key={key} className="nested-data"><h3>{labelOf(key)}{Array.isArray(v) ? <span className="section-count">{v.length} 条</span> : null}</h3><DataView value={v} depth={depth + 1} /></section>)}</div>;
}
export function Section({ title, extra, children }: { title: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return <Card className="section-card" title={title} extra={extra} size="small">{children}</Card>;
}
export function InitialState({ text }: { text: string }) { return <div className="initial-state"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} /></div>; }
export function ErrorState({ message, retry }: { message: string; retry?: () => void }) { return <Alert type="error" showIcon title={message} action={retry ? <Button size="small" onClick={retry}>重试</Button> : undefined} />; }
export function OriginalView({ value }: { value: DataRecord }) {
  const keys = ['HOLDERNAME', 'HOLDERCODE', 'CERTCODE', 'MAKEDEPART', 'MAKEDAY', 'VALIDSTARTDAY', 'VALIDENDDAY', 'SADDR'];
  const rest = Object.fromEntries(Object.entries(value).filter(([key, v]) => !keys.includes(key) && (v === null || typeof v !== 'object')));
  const nested = Object.fromEntries(Object.entries(value).filter(([, v]) => v && typeof v === 'object'));
  return <><DataGrid entries={keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])} />{Object.keys(rest).length > 0 && <Collapse ghost className="more-data" items={[{ key: 'more', label: '其他照面信息', children: <DataView value={rest} /> }]} />}<DataView value={nested} /></>;
}
export function ApplicationData({ value }: { value: unknown }) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return <DataView value={value} />;
  const entries = Object.entries(value);
  const groups: [string, (key: string) => boolean][] = [['母亲信息', key => /^mother/i.test(key)], ['父亲信息', key => /^father/i.test(key)], ['新生儿与分娩', key => /^(NEONATAL|GENDER|TIME_OF_BIRTH|GESTATIONAL|BIRTH_|FETAL|DEFORMITY|CSQX|MEDICAL_|FMFS|HOSPITAL_|Apgar)/.test(key)], ['地址与收件', key => /^(ADDRESS|SHR_|LIVE_XZQHDM)/.test(key)]];
  const used = new Set<string>();
  const items = groups.map(([label, match], index) => { const subset = entries.filter(([key]) => match(key)); subset.forEach(([key]) => used.add(key)); return { key: String(index), label, children: <DataView value={Object.fromEntries(subset)} />, disabled: !subset.length }; });
  items.push({ key: 'other', label: '其他字段', children: <DataView value={Object.fromEntries(entries.filter(([key]) => !used.has(key)))} />, disabled: false });
  return <Tabs items={items} />;
}
function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function HistoryInput({
  value,
  onChange,
  placeholder,
  items,
  onPick,
  onRemove,
}: {
  value?: string;
  onChange?: (val: string) => void;
  placeholder: string;
  items: QueryHistoryItem[];
  onPick: (item: QueryHistoryItem) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <AutoComplete
      value={value}
      onChange={val => onChange?.(val)}
      onSelect={(_, option) => {
        const hit = (option as { historyItem?: QueryHistoryItem }).historyItem;
        if (hit) onPick(hit);
      }}
      popupMatchSelectWidth={460}
      filterOption={(inputValue, option) => {
        const q = inputValue.trim().toLowerCase();
        if (!q) return true;
        const text = ((option as { searchText?: string }).searchText || '').toLowerCase();
        return text.includes(q);
      }}
      options={items.map(item => ({
        key: item.id,
        value: item.title,
        searchText: `${item.title} ${item.subtitle}`,
        historyItem: item,
        label: (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
            <span className="mono" style={{ fontWeight: 500, flexShrink: 0 }}>{item.title}</span>
            <span className="muted" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.subtitle}
            </span>
            <span className="muted" style={{ flexShrink: 0, fontSize: 11 }}>{formatShortTime(item.createdAt)}</span>
            <Button
              type="text"
              size="small"
              danger
              icon={<DeleteOutlined aria-hidden />}
              aria-label="删除历史"
              onMouseDown={e => e.preventDefault()}
              onClick={e => {
                e.stopPropagation();
                onRemove(item.id);
              }}
            />
          </div>
        ),
      }))}
    >
      <Input placeholder={placeholder} autoComplete="off" allowClear />
    </AutoComplete>
  );
}

export function FilePreview({ file, close }: { file: { blob: Blob; name: string } | null; close: () => void }) {
  const url = useMemo(() => file ? URL.createObjectURL(file.blob) : undefined, [file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const supported = file?.blob.type === 'application/pdf' || file?.blob.type.startsWith('image/');
  return <Modal title={file?.name} open={!!file} onCancel={close} width={900} footer={<Space><Button onClick={close}>关闭</Button><Button type="primary" onClick={() => file && saveFile(file.blob, file.name)}>下载</Button></Space>} destroyOnHidden>
    {file && (supported ? file.blob.type === 'application/pdf' ? <iframe title={file.name} src={url} className="file-pdf" /> : <img src={url} alt={file.name} className="file-image" /> : <Alert type="info" title="暂不支持预览此格式，请下载查看" />)}
  </Modal>;
}

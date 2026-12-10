import type { AiCompareLevel } from './index.ts';

const TECH_ID_KEYS = new Set(['uuid', 'applyNo', 'subApplyNo', 'itemUuid']);
export const FORM_PRINT_IGNORED_KEYS = new Set(['sdate', 'ssigndata', 'syear', 'smonth']);
const NEGATIVE_STATUS_RE = /(失败|拒绝|驳回|退回|异常|未通过|错误|无效|不通过)/;
const MASKED_RE = /\*{3,}/;
const HAS_CN_RE = /[\u4e00-\u9fa5]/;
const REGION_ADDR_RE = /(省|市|区|县|自治州|自治区|盟|旗|镇|乡|街道)$/;
const DETAIL_ADDR_RE = /(路|街|巷|弄|号|室|村|栋|幢|座|单元|楼|组|小区)/;

const ID_CARD_RE = /^\d{17}[\dXx]$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const TEL_RE = /^0\d{2,3}-\d{7,8}$/;
const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const URL_RE = /^https?:\/\/\S+$/i;
const DATE_RE = /^\d{4}-\d{1,2}-\d{1,2}$/;
const DATE_SLASH_RE = /^\d{4}\/\d{1,2}\/\d{1,2}$/;
const DATE8_RE = /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/;
const DATETIME_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;
const EPOCH_MS_RE = /^1[5-9]\d{11}$/;
const PURE_DIGITS_RE = /^\d+$/;
const DECIMAL_RE = /^\d+\.\d+$/;
const PURE_CODE_RE = /^[0-9A-Za-z_-]{1,12}$/;
const ALNUM_CODE_RE = /^[0-9A-Za-z_-]{4,40}$/;
const PURE_CN_TEXT_RE = /^[\u4e00-\u9fa5·（）()、\-—，。；： ]+$/;

export type ValueShape =
  | 'empty'
  | 'json:obj'
  | 'json:arr'
  | 'idcard:18'
  | 'phone:11'
  | 'tel'
  | 'uuid'
  | 'url'
  | 'date:ymd'
  | 'date:ymd_slash'
  | 'date:ymd8'
  | 'datetime'
  | 'epoch:13'
  | 'decimal'
  | 'addr:detail'
  | 'addr:region'
  | 'cn:1'
  | 'cn:text'
  | 'cn_mixed'
  | `digits:${number}`
  | `alnum:${number}`
  | 'text';

const DATE_SHAPES = new Set<ValueShape>(['date:ymd', 'date:ymd_slash', 'date:ymd8', 'datetime', 'epoch:13']);
const SAFE_SAME_SHAPES = new Set<ValueShape>([
  'idcard:18',
  'phone:11',
  'tel',
  'uuid',
  'url',
  'date:ymd',
  'date:ymd_slash',
  'date:ymd8',
  'datetime',
  'epoch:13',
  'decimal',
  'addr:detail',
  'addr:region',
  'cn:text',
]);

function toFlatString(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

/**
 * 提取单个值的脱敏结构签名（Shape），不依赖任何业务字段名。
 */
export function extractValueShape(raw: string): ValueShape {
  const s = raw.trim();
  if (!s || s === '—' || s === 'null' || s === 'undefined') return 'empty';
  if (s.startsWith('{') && s.endsWith('}')) return 'json:obj';
  if (s.startsWith('[') && s.endsWith(']')) return 'json:arr';
  if (ID_CARD_RE.test(s)) return 'idcard:18';
  if (PHONE_RE.test(s)) return 'phone:11';
  if (TEL_RE.test(s)) return 'tel';
  if (UUID_RE.test(s)) return 'uuid';
  if (URL_RE.test(s)) return 'url';
  if (DATE_RE.test(s)) return 'date:ymd';
  if (DATE_SLASH_RE.test(s)) return 'date:ymd_slash';
  if (DATE8_RE.test(s)) return 'date:ymd8';
  if (DATETIME_RE.test(s)) return 'datetime';
  if (EPOCH_MS_RE.test(s)) return 'epoch:13';
  if (PURE_DIGITS_RE.test(s)) return `digits:${s.length}`;
  if (DECIMAL_RE.test(s)) return 'decimal';
  if (ALNUM_CODE_RE.test(s)) return `alnum:${s.length}`;
  if (HAS_CN_RE.test(s)) {
    if (s.length >= 4) {
      if (REGION_ADDR_RE.test(s) && !/\d/.test(s)) return 'addr:region';
      if (DETAIL_ADDR_RE.test(s)) return 'addr:detail';
    }
    if (PURE_CN_TEXT_RE.test(s)) {
      const pureLen = s.replace(/\s+/g, '').length;
      if (pureLen === 1) return 'cn:1';
      return 'cn:text';
    }
    return 'cn_mixed';
  }
  return 'text';
}

/** 生成对称模式对，左右办件互换时命中同一条缓存 */
export function buildShapePair(leftShape: ValueShape, rightShape: ValueShape): string {
  return leftShape <= rightShape ? `${leftShape}|${rightShape}` : `${rightShape}|${leftShape}`;
}

function digitsLen(shape: ValueShape): number | null {
  return shape.startsWith('digits:') ? Number(shape.slice(7)) : null;
}

function alnumLen(shape: ValueShape): number | null {
  return shape.startsWith('alnum:') ? Number(shape.slice(6)) : null;
}

/**
 * 第一层：纯值模式确定性预筛（前后端共用，不依赖业务字段名白名单）
 * - 仅返回 normal 或 abnormal（不再使用 warning）
 * - 返回 null 表示程序无法确定，交由第二层模式缓存与第三层 AI 复核
 */
export function prefilterDiffField(
  field: {
    scopeKey: string;
    key: string;
    label: string;
    left: string;
    right: string;
  },
  depth = 0,
): { level: AiCompareLevel; reason: string } | null {
  const left = field.left.trim();
  const right = field.right.trim();
  const rawKey = field.key.includes('.') ? field.key.split('.').pop()! : field.key;

  if (left === right) return { level: 'normal', reason: '' };

  const leftShape = extractValueShape(left);
  const rightShape = extractValueShape(right);

  // 1. 一侧有值、另一侧为空 -> 异常
  if ((leftShape === 'empty') !== (rightShape === 'empty')) {
    return {
      level: 'abnormal',
      reason: leftShape === 'empty' ? '左办件为空、右办件有值，疑似缺失' : '左办件有值、右办件为空，疑似缺失',
    };
  }

  // 2. 仅一侧出现负面状态词 -> 异常
  const lNeg = NEGATIVE_STATUS_RE.test(left);
  const rNeg = NEGATIVE_STATUS_RE.test(right);
  if (lNeg !== rNeg) {
    return {
      level: 'abnormal',
      reason: lNeg ? '左办件包含失败或异常状态' : '右办件包含失败或异常状态',
    };
  }

  // 3. 仅一侧出现脱敏星号 -> 异常
  const lMask = MASKED_RE.test(left);
  const rMask = MASKED_RE.test(right);
  if (lMask !== rMask) {
    return {
      level: 'abnormal',
      reason: lMask ? '左办件数据被脱敏、右办件为明文，口径不一致' : '右办件数据被脱敏、左办件为明文，口径不一致',
    };
  }

  // 4. 两侧均为日期/时间但格式或精度不一致 -> 异常
  if (DATE_SHAPES.has(leftShape) && DATE_SHAPES.has(rightShape) && leftShape !== rightShape) {
    return { level: 'abnormal', reason: '两侧日期时间精度或格式不统一' };
  }

  // 5. 地址粒度不一致（一侧仅有省市区、另一侧有具体门牌详址）-> 异常
  if (
    (leftShape === 'addr:region' && rightShape === 'addr:detail') ||
    (leftShape === 'addr:detail' && rightShape === 'addr:region')
  ) {
    return {
      level: 'abnormal',
      reason:
        leftShape === 'addr:region'
          ? '左办件仅有行政区划、缺少详址门牌，两侧粒度不一致'
          : '右办件仅有行政区划、缺少详址门牌，两侧粒度不一致',
    };
  }

  // 6. 短文本编码 vs 中文口径冲突 -> 异常
  if (left.length <= 24 && right.length <= 24) {
    const lPureCode = PURE_CODE_RE.test(left) && !HAS_CN_RE.test(left);
    const rPureCode = PURE_CODE_RE.test(right) && !HAS_CN_RE.test(right);
    const lHasCn = HAS_CN_RE.test(left);
    const rHasCn = HAS_CN_RE.test(right);
    if ((lPureCode && rHasCn) || (rPureCode && lHasCn)) {
      return { level: 'abnormal', reason: '一侧为编码/数字、另一侧为中文，字段口径不一致' };
    }
  }

  // 7. 顶层 JSON 对象递归检查（全正常放行，有异常或不确定标异常）
  if (depth === 0 && leftShape === 'json:obj' && rightShape === 'json:obj') {
    try {
      const lObj = JSON.parse(left) as unknown;
      const rObj = JSON.parse(right) as unknown;
      if (lObj && rObj && typeof lObj === 'object' && typeof rObj === 'object' && !Array.isArray(lObj) && !Array.isArray(rObj)) {
        const lRec = lObj as Record<string, unknown>;
        const rRec = rObj as Record<string, unknown>;
        const keys = [...new Set([...Object.keys(lRec), ...Object.keys(rRec)])];
        let abnormalCount = 0;
        for (const k of keys) {
          if (rawKey === 'formPrint' && FORM_PRINT_IGNORED_KEYS.has(k)) continue;
          const lv = toFlatString(lRec[k]);
          const rv = toFlatString(rRec[k]);
          if (lv === rv) continue;
          const res = prefilterDiffField({ scopeKey: field.scopeKey, key: k, label: k, left: lv, right: rv }, depth + 1);
          if (!res || res.level !== 'normal') abnormalCount++;
        }
        if (abnormalCount > 0) {
          return { level: 'abnormal', reason: `JSON 内含 ${abnormalCount} 处不一致字段，请点开查看` };
        }
        return { level: 'normal', reason: '' };
      }
    } catch {
      // fall through
    }
  }
  if (rawKey === 'display' || leftShape === 'json:obj' || rightShape === 'json:obj' || leftShape === 'json:arr' || rightShape === 'json:arr') {
    return { level: 'abnormal', reason: '复合 JSON 结构存在差异，请点开 JSON 对比查看' };
  }

  // 8. ≥6 位纯数字编码但位数不一致（排除 15~21 位银行卡号）-> 异常
  const lDigits = digitsLen(leftShape);
  const rDigits = digitsLen(rightShape);
  if (lDigits !== null && rDigits !== null) {
    const bothBankCard = lDigits >= 15 && lDigits <= 21 && rDigits >= 15 && rDigits <= 21;
    if (bothBankCard) return { level: 'normal', reason: '' };
    if (lDigits >= 6 && rDigits >= 6 && lDigits !== rDigits) {
      return { level: 'abnormal', reason: `两侧数字编码位数不一致（${lDigits}位 vs ${rDigits}位）` };
    }
  }

  // 9. 仅 4 个纯技术主键放行
  if (TECH_ID_KEYS.has(rawKey)) {
    return { level: 'normal', reason: '' };
  }

  // 10. 纯值同构放行（完全不依赖业务字段名）
  if (leftShape === rightShape && SAFE_SAME_SHAPES.has(leftShape)) {
    return { level: 'normal', reason: '' };
  }

  // 等长纯数字（>= 4 位，如 6 位区划/邮编、9 位街道码），或 3~5 位常规数值度量（如体重 980 vs 3200）
  if (lDigits !== null && rDigits !== null) {
    if (lDigits === rDigits && lDigits >= 4) return { level: 'normal', reason: '' };
    if (lDigits >= 3 && lDigits <= 5 && rDigits >= 3 && rDigits <= 5) return { level: 'normal', reason: '' };
  }

  // 同构字母数字编号（等长，或均 >= 8 位混合编码）
  const lAlnum = alnumLen(leftShape);
  const rAlnum = alnumLen(rightShape);
  if (lAlnum !== null && rAlnum !== null && (lAlnum === rAlnum || (lAlnum >= 8 && rAlnum >= 8))) {
    return { level: 'normal', reason: '' };
  }

  // 其余情况（如单字姓名、1~2 位短代码、带怪数字的非标地址等）交由第二层缓存与第三层 AI
  return null;
}

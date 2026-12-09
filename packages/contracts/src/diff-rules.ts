import type { AiCompareLevel } from './index.ts';

const ID_CARD_RE = /^\d{17}[\dXx]$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const TEL_RE = /^(\d{3,4}-?)?\d{7,8}$/;
const CN_NAME_RE = /^[\u4e00-\u9fa5·]{2,15}$/;
const PURE_CN_TEXT_RE = /^[\u4e00-\u9fa5·（）()、\-—，。；： ]{2,100}$/;
const PURE_CODE_RE = /^[0-9A-Za-z_-]{1,12}$/;
const ALNUM_CODE_RE = /^[0-9A-Za-z_-]{4,40}$/;
const PURE_DIGITS_RE = /^\d+$/;
const HAS_CN_RE = /[\u4e00-\u9fa5]/;
const DATE_RE = /^\d{4}-\d{1,2}-\d{1,2}$/;
const DATE_SLASH_RE = /^\d{4}\/\d{1,2}\/\d{1,2}$/;
const DATE8_RE = /^\d{8}$/;
const DATETIME_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;
const EPOCH_MS_RE = /^1[5-9]\d{11}$/;
const URL_RE = /^https?:\/\/\S+$/i;
const BANK_CARD_RE = /^\d{15,21}$/;
const AREA_CODE_RE = /^\d{6,12}$/;
const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const PURE_NUM_RE = /^\d+(\.\d+)?$/;
const SEX_VALS = new Set(['男', '女', '男性', '女性']);
const NEGATIVE_STATUS_RE = /(失败|拒绝|驳回|退回|异常|未通过|错误|无效|不通过)/;
const ADDR_CHAR_RE = /(省|市|区|县|路|街|弄|号|室|村|镇|道)/;

const ID_CARD_FIELD_RE = /(cardNo|cardNum|idCard|ID_NUMBER|zjhm|sfzh|idno|Zjhm|IdCard)$/i;
const PHONE_FIELD_RE = /(phone|mobile|CONTECT_NUM|sjhm|lxdh|Lxdh|cellno|tel|sblxhd)$/i;
const NAME_FIELD_RE = /(name|Name|NAME|xm|Xm|fullname)$/;
const SYSTEM_ID_KEYS = new Set([
  'uuid',
  'applyNo',
  'subApplyNo',
  'itemUuid',
  'motherUserId',
  'gjbm',
  'ywdjh',
  'jytgm',
  'HOSPITAL_NUM',
  'zyh',
  'yid',
  'cardNumber',
  'yhzh',
]);
const AREA_FIELD_RE = /(xzqh|xzqhdm|hjjd|hjq|hjregion|areaCode|regionCode|district)/i;
const TIME_FIELD_RE = /(Time|time|DATE|Date|csrq|fmrq|birthday|ZQYYSJ|sclcsj|zjqsrq|zjjzrq)$/;
const MEASURE_LABEL_RE = /(体重|身长|身高|孕周|年龄|邮编|邮政编码|胎次|产次|活产|孕次|周数|天数)/;
const ADDRESS_LABEL_RE = /(地址|住址|户籍地|居住地|详址|邮寄地址|收件地址)/;

function isEmptyVal(val: string): boolean {
  const t = val.trim();
  return !t || t === '—' || t === 'null' || t === 'undefined';
}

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
 * 确定性程序预筛规则（前后端共用）：
 * - 返回 { level, reason } 表示程序直接判定（不发给大模型）
 * - 返回 null 表示程序无法确定，需交由大模型语义复核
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
  const leftEmpty = isEmptyVal(left);
  const rightEmpty = isEmptyVal(right);
  const rawKey = field.key.includes('.') ? field.key.split('.').pop()! : field.key;

  if (left === right) return { level: 'normal', reason: '' };

  // 1. 一侧有值、另一侧为空 -> 异常
  if (leftEmpty !== rightEmpty) {
    return {
      level: 'abnormal',
      reason: leftEmpty ? '左办件为空、右办件有值，疑似缺失' : '左办件有值、右办件为空，疑似缺失',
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

  // 3. 身份证号（按值形态或字段名识别）
  const lId = ID_CARD_RE.test(left);
  const rId = ID_CARD_RE.test(right);
  if (lId && rId) return { level: 'normal', reason: '' };
  if (ID_CARD_FIELD_RE.test(rawKey) || field.label.includes('身份证') || field.label.includes('证件号码')) {
    if (lId !== rId) return { level: 'abnormal', reason: lId ? '右办件证件号格式异常或被脱敏' : '左办件证件号格式异常或被脱敏' };
  }

  // 4. 手机号/固话
  const lPhone = PHONE_RE.test(left);
  const rPhone = PHONE_RE.test(right);
  if ((lPhone && rPhone) || (TEL_RE.test(left) && TEL_RE.test(right))) {
    return { level: 'normal', reason: '' };
  }
  if (PHONE_FIELD_RE.test(rawKey) || field.label.includes('手机') || field.label.includes('联系电话')) {
    if (lPhone !== rPhone) return { level: 'abnormal', reason: lPhone ? '右办件手机号格式异常' : '左办件手机号格式异常' };
  }

  // 5. 日期/时间
  const lDate = DATE_RE.test(left);
  const rDate = DATE_RE.test(right);
  const lDateSlash = DATE_SLASH_RE.test(left);
  const rDateSlash = DATE_SLASH_RE.test(right);
  const lDate8 = DATE8_RE.test(left);
  const rDate8 = DATE8_RE.test(right);
  const lDt = DATETIME_RE.test(left);
  const rDt = DATETIME_RE.test(right);
  if ((lDate && rDate) || (lDateSlash && rDateSlash) || (lDate8 && rDate8) || (lDt && rDt) || (EPOCH_MS_RE.test(left) && EPOCH_MS_RE.test(right))) {
    return { level: 'normal', reason: '' };
  }
  if (
    (TIME_FIELD_RE.test(rawKey) || field.label.includes('时间') || field.label.includes('日期')) &&
    (lDate || lDateSlash || lDate8 || lDt) &&
    (rDate || rDateSlash || rDate8 || rDt)
  ) {
    return { level: 'abnormal', reason: '两侧日期时间精度或格式不统一' };
  }

  // 6. JSON 复合结构字段（如 formPrint / display）：递归检查内部键值对，全正常则不标异常
  if (
    depth === 0 &&
    ((left.startsWith('{') && left.endsWith('}')) && (right.startsWith('{') && right.endsWith('}')))
  ) {
    try {
      const lObj = JSON.parse(left) as unknown;
      const rObj = JSON.parse(right) as unknown;
      if (lObj && rObj && typeof lObj === 'object' && typeof rObj === 'object' && !Array.isArray(lObj) && !Array.isArray(rObj)) {
        const lRec = lObj as Record<string, unknown>;
        const rRec = rObj as Record<string, unknown>;
        const keys = [...new Set([...Object.keys(lRec), ...Object.keys(rRec)])];
        let abnormalCount = 0;
        let warningCount = 0;
        for (const k of keys) {
          const lv = toFlatString(lRec[k]);
          const rv = toFlatString(rRec[k]);
          if (lv === rv) continue;
          const res = prefilterDiffField({ scopeKey: field.scopeKey, key: k, label: k, left: lv, right: rv }, depth + 1);
          if (!res || res.level === 'warning') warningCount++;
          else if (res.level === 'abnormal') abnormalCount++;
        }
        if (abnormalCount > 0) {
          return { level: 'abnormal', reason: `JSON 内含 ${abnormalCount} 处异常字段，请点开查看` };
        }
        if (warningCount > 0) {
          return { level: 'warning', reason: `JSON 内含 ${warningCount} 处待核对字段，请点开查看` };
        }
        return { level: 'normal', reason: '' };
      }
    } catch {
      // fall through
    }
  }
  if (
    rawKey === 'display' ||
    ((left.startsWith('{') && left.endsWith('}')) && (right.startsWith('{') && right.endsWith('}'))) ||
    ((left.startsWith('[') && left.endsWith(']')) && (right.startsWith('[') && right.endsWith(']')))
  ) {
    return { level: 'warning', reason: '复合 JSON 结构存在差异，建议点开 JSON 对比查看' };
  }

  // 7. 编码 vs 中文口径冲突
  const shortEnough = left.length <= 24 && right.length <= 24;
  if (shortEnough) {
    const leftPureCode = PURE_CODE_RE.test(left) && !HAS_CN_RE.test(left);
    const rightPureCode = PURE_CODE_RE.test(right) && !HAS_CN_RE.test(right);
    const leftHasCn = HAS_CN_RE.test(left);
    const rightHasCn = HAS_CN_RE.test(right);
    if ((leftPureCode && rightHasCn) || (rightPureCode && leftHasCn)) {
      return { level: 'abnormal', reason: '一侧为编码/数字、另一侧为中文，字段口径不一致' };
    }
  }

  // 8. 系统流水编号 / UUID / URL
  if (SYSTEM_ID_KEYS.has(rawKey) || (UUID_RE.test(left) && UUID_RE.test(right)) || (URL_RE.test(left) && URL_RE.test(right))) {
    return { level: 'normal', reason: '' };
  }

  // 9. 性别 / 中文姓名 / 同规则纯中文文本
  if (SEX_VALS.has(left) && SEX_VALS.has(right)) {
    return { level: 'normal', reason: '' };
  }
  if (NAME_FIELD_RE.test(rawKey) && CN_NAME_RE.test(left) && CN_NAME_RE.test(right)) {
    return { level: 'normal', reason: '' };
  }
  if (PURE_CN_TEXT_RE.test(left) && PURE_CN_TEXT_RE.test(right)) {
    return { level: 'normal', reason: '' };
  }

  // 10. 同规则数字编码 / 银行卡号 / 区划码
  if (
    (PURE_DIGITS_RE.test(left) && PURE_DIGITS_RE.test(right) && left.length === right.length) ||
    (BANK_CARD_RE.test(left) && BANK_CARD_RE.test(right)) ||
    (AREA_FIELD_RE.test(rawKey) && AREA_CODE_RE.test(left) && AREA_CODE_RE.test(right))
  ) {
    return { level: 'normal', reason: '' };
  }

  // 11. 同规则字母数字编号
  if (
    ALNUM_CODE_RE.test(left) &&
    ALNUM_CODE_RE.test(right) &&
    (left.length === right.length || (left.length >= 8 && right.length >= 8 && !PURE_DIGITS_RE.test(left) && !PURE_DIGITS_RE.test(right)))
  ) {
    return { level: 'normal', reason: '' };
  }

  // 12. 数值度量字段
  if (
    PURE_NUM_RE.test(left) &&
    PURE_NUM_RE.test(right) &&
    (MEASURE_LABEL_RE.test(field.label) || left.includes('.') || right.includes('.') || (left.length <= 5 && right.length <= 5))
  ) {
    return { level: 'normal', reason: '' };
  }

  // 13. 中文地址（含省市区路弄号等特征）
  if (
    HAS_CN_RE.test(left) &&
    HAS_CN_RE.test(right) &&
    left.length >= 6 &&
    right.length >= 6 &&
    (ADDRESS_LABEL_RE.test(field.label) || (ADDR_CHAR_RE.test(left) && ADDR_CHAR_RE.test(right)))
  ) {
    return { level: 'normal', reason: '' };
  }

  return null;
}

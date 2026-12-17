import type { BirthE2eOverrides, BirthE2ePair } from '@zhiban/contracts';

export const VIEWPORT = { width: 402, height: 844 } as const;

export const IPHONE17_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

export const PRINT_API_PATH = '/api/v1/born/mother/print';

export const ERROR_DIALOG_RE =
  /抱歉|加载失败|请求失败|提交失败|操作失败|失败|异常|错误|拦截|不可办理|不符合|校验未通过|系统繁忙|网络繁忙|请稍后再试|线上帮办|重复提交|无法办理/;

export const SUCCESS_DIALOG_RE = /签章成功|签署成功|提交成功|申报成功|授权成功|核验通过/;

export const IGNORED_AUX_API_RE =
  /(accessLog|bury|track|monitor|analytics|metrics|beacon|reportLog|behaviorLog)/i;

export const STATIC_ASSET_RE =
  /\.(js|css|png|jpg|jpeg|gif|webp|svg|woff2?|ttf|ico)(\?|$)/i;

export const BABY_GIVEN_FIRST = [
  '子', '沐', '思', '明', '安', '语', '嘉', '星', '知', '清',
  '景', '舒', '奕', '乐', '云', '林', '若', '辰', '锦', '承',
] as const;

export const BABY_GIVEN_SECOND = [
  '涵', '宸', '瑶', '轩', '然', '桐', '佑', '辰', '行', '禾',
  '澄', '月', '安', '舒', '溪', '阳', '宁', '远', '谦', '畅',
] as const;

export function cleanPersonName(raw?: string): string {
  return String(raw || '')
    .replace(/[（(]\s*(个人|法人|测试|正式|生产)\s*[）)]/g, '')
    .trim();
}

export function isErrorDialogText(text?: string): boolean {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (SUCCESS_DIALOG_RE.test(clean)) return false;
  return ERROR_DIALOG_RE.test(clean);
}

export function formatDialogText(text?: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

export function isApiTrafficUrl(url: string, resourceType?: string): boolean {
  if (!url || STATIC_ASSET_RE.test(url)) return false;
  if (IGNORED_AUX_API_RE.test(url)) return false;
  const rt = (resourceType || '').toLowerCase();
  return rt === 'xhr' || rt === 'fetch' || url.includes('/api/') || url.includes('/ybsl/') || url.includes('/born/');
}

export function toShortApiPath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.pathname}${u.search ? u.search.slice(0, 60) : ''}`;
  } catch {
    return rawUrl.slice(0, 120);
  }
}

export function pickRandomBabyGivenName(): string {
  const a = BABY_GIVEN_FIRST[Math.floor(Math.random() * BABY_GIVEN_FIRST.length)];
  const b = BABY_GIVEN_SECOND[Math.floor(Math.random() * BABY_GIVEN_SECOND.length)];
  return `${a}${b}`;
}

export function buildTabDefaults(
  pair: BirthE2ePair,
  overrides: BirthE2eOverrides,
  babyNameValue: string,
): Record<string, string> {
  return {
    产妇职业: '测试产妇职业',
    产妇工作单位: '上海测试单位',
    配偶职业: '测试配偶职业',
    配偶工作单位: '上海测试单位',
    现居地址门牌号: '68号',
    婴儿姓名: babyNameValue,
    银行账号: overrides.bankCardNo || '6222021001001234567',
    开户行: overrides.bankName || '',
    收件人: overrides.receiverName || cleanPersonName(pair.motherName),
    收件手机: overrides.receiverPhone || pair.motherPhone,
    收件地址: overrides.receiverAddress || '上海市浦东新区测试路88号',
  };
}

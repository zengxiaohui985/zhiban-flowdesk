import { resolveBirthE2eEducation, type BirthE2eMatterKey, type BirthE2ePair } from '@zhiban/contracts';

export const VIEWPORT = { width: 402, height: 844 } as const;

export const IPHONE17_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

export const PRINT_API_PATH = '/api/v1/born/mother/print';

export const ERROR_DIALOG_RE =
  /抱歉|加载失败|请求失败|提交失败|操作失败|失败|异常|错误|拦截|不可办理|不符合|校验未通过|系统繁忙|网络繁忙|请稍后再试|线上帮办|重复提交|无法办理/;

export const SUCCESS_DIALOG_RE = /签章成功|签署成功|提交成功|申报成功|授权成功|撤销成功|撤回成功|核验通过/;

export const IGNORED_AUX_API_RE =
  /(accessLog|bury|track|monitor|analytics|metrics|beacon|reportLog|behaviorLog|cspReport|logCollection|getOfflineEventList)/i;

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

export const TRACE_API_PATH_PATTERNS = ['/api/v1/born', '/shspace/ybsl/'] as const;

export function isApiTrafficUrl(url: string, resourceType?: string): boolean {
  if (!url || STATIC_ASSET_RE.test(url)) return false;
  if (IGNORED_AUX_API_RE.test(url)) return false;
  const rt = (resourceType || '').toLowerCase();
  return rt === 'xhr' || rt === 'fetch' || url.includes('/api/') || url.includes('/ybsl/') || url.includes('/born/');
}

export function isTraceableBusinessApiUrl(url: string): boolean {
  if (!url || STATIC_ASSET_RE.test(url)) return false;
  return TRACE_API_PATH_PATTERNS.some(pattern => url.includes(pattern));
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

export type FillMatcher = {
  keywords: string[];
  value: string;
  label: string;
};

export type FillPlan = {
  textFields: FillMatcher[];
  pickerPrefs: FillMatcher[];
  radioPrefs: FillMatcher[];
  regionPath: string[];
  /** 用于省/市/区联动仅回填前缀时的详细门牌地址复用兜底（源自 fillData.addressDoorNo） */
  addressDetailFallback?: string;
  /** 用于地址输入框完全空白且无省市区前缀时的完整地址复用兜底 */
  fullAddressFallback?: string;
};

export function splitRegionPath(raw?: string): string[] {
  return String(raw || '')
    .split(/[,，/\->]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

export function buildFillPlan(pair: BirthE2ePair, babyNameValue: string): FillPlan {
  const fd = pair.fillData || ({} as BirthE2ePair['fillData']);
  const motherClean = cleanPersonName(pair.motherName);

  const textFields: FillMatcher[] = [];
  const pickerPrefs: FillMatcher[] = [];
  const radioPrefs: FillMatcher[] = [];

  const addText = (keywords: string[], value: string | undefined, label: string) => {
    const v = String(value || '').trim();
    if (v) textFields.push({ keywords, value: v, label });
  };
  const addPicker = (keywords: string[], value: string | undefined, label: string) => {
    const v = String(value || '').trim();
    if (v) pickerPrefs.push({ keywords, value: v, label });
  };
  const addRadio = (keywords: string[], value: string | undefined, label: string) => {
    const v = String(value || '').trim();
    if (v) radioPrefs.push({ keywords, value: v, label });
  };

  // 1. 固定业务字段（零硬编码假数据兜底，全部源自夫妻 fillData + 身份联动）
  addText(['产妇工作单位', '母亲工作单位'], fd.motherCompany, '产妇工作单位');
  addText(['配偶工作单位', '父亲工作单位'], fd.fatherCompany, '配偶工作单位');
  addText(['产妇职业', '母亲职业'], fd.motherOccupation, '产妇职业');
  addText(['配偶职业', '父亲职业'], fd.fatherOccupation, '配偶职业');
  addText(['现居地址门牌号', '现居住地门牌号', '详细门牌号', '门牌号'], fd.addressDoorNo, '现居地址门牌号');
  addText(['现居地邮编', '居住地邮编', '邮政编码', '邮编'], fd.addressPostcode, '现居地邮编');
  addText(['婴儿姓名', '新生儿姓名'], babyNameValue, '婴儿姓名');
  addText(['银行账号', '银行卡号', '收款账号'], fd.bankCardNo, '银行账号');
  addText(['开户行', '收款银行'], fd.bankName, '开户行');
  addText(['收件人姓名', '收件人'], fd.receiverName || motherClean, '收件人');
  addText(['收件手机', '收件人手机', '收件联系电话'], fd.receiverPhone || pair.motherPhone, '收件手机');
  addText(['收件详细地址', '收件地址', '邮寄地址'], fd.receiverAddress, '收件地址');

  // 2. 下拉选择器与单选组偏好
  const motherEduLabel = resolveBirthE2eEducation(fd.motherEducation)?.label || fd.motherEducation;
  const fatherEduLabel = resolveBirthE2eEducation(fd.fatherEducation)?.label || fd.fatherEducation;
  addPicker(['产妇文化程度', '母亲文化程度', '产妇教育程度'], motherEduLabel, '产妇文化程度');
  addPicker(['配偶文化程度', '父亲文化程度', '配偶教育程度', '父亲教育程度'], fatherEduLabel, '配偶文化程度');
  addPicker(['婴儿落户类型', '落户类型'], fd.settleType, '落户类型');
  addPicker(['社保卡服务银行', '服务银行'], fd.socialSecurityBank, '社保卡服务银行');
  addPicker(['受理区县', '受理网点', '社保卡受理'], fd.acceptDistrict, '受理区县/网点');
  addPicker(['生育方式', '生产方式', '分娩方式'], fd.syfs, '生育方式');
  addPicker(['开户行', '收款银行', '银行名称'], fd.bankName, '开户行');
  addPicker(['领取方式'], fd.receiveMethod, '领取方式');

  addRadio(['婴儿落户类型', '落户类型'], fd.settleType, '落户类型');
  addRadio(['生育方式', '生产方式', '分娩方式'], fd.syfs, '生育方式');
  addRadio(['领取方式'], fd.receiveMethod, '领取方式');

  // 3. 自定义扩展字段（页面中文标签 -> 值，同时加入文本、下拉与单选匹配器）
  for (const cf of fd.customFields || []) {
    const kw = String(cf.label || '').trim();
    const val = String(cf.value || '').trim();
    if (!kw || !val) continue;
    addText([kw], val, kw);
    addPicker([kw], val, kw);
    addRadio([kw], val, kw);
  }

  // 按最长关键字优先排序，避免短词误命中长标签
  const byLongestKw = (a: FillMatcher, b: FillMatcher) =>
    Math.max(...b.keywords.map(k => k.length)) - Math.max(...a.keywords.map(k => k.length));
  textFields.sort(byLongestKw);
  pickerPrefs.sort(byLongestKw);
  radioPrefs.sort(byLongestKw);

  const regionPath = splitRegionPath(fd.addressRegionPath);
  const doorNo = String(fd.addressDoorNo || '').trim();
  const receiverAddr = String(fd.receiverAddress || '').trim();
  const addressDetailFallback = doorNo || receiverAddr;
  const fullAddressFallback = `${regionPath.join('')}${doorNo}`.trim() || receiverAddr;

  return {
    textFields,
    pickerPrefs,
    radioPrefs,
    regionPath,
    addressDetailFallback: addressDetailFallback || undefined,
    fullAddressFallback: fullAddressFallback || undefined,
  };
}

export type BirthGuideRule = {
  id: 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q5' | 'Q6' | 'Q7' | 'Q8';
  matterKey: BirthE2eMatterKey;
  questionPattern: RegExp;
  whenSelected: string;
  whenUnselected: string;
};

export const BIRTH_GUIDE_RULES: readonly BirthGuideRule[] = [
  {
    id: 'Q1',
    matterKey: 'social_card',
    questionPattern: /新版社保卡/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
  {
    id: 'Q2',
    matterKey: 'medical_insurance',
    questionPattern: /城乡居保参保|城乡居民/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
  {
    id: 'Q3',
    matterKey: 'medical_booklet',
    questionPattern: /就医记录册|就医记录手册/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
  {
    id: 'Q4',
    matterKey: 'maternity_insurance',
    questionPattern: /生育保险待遇申领/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
  {
    id: 'Q5',
    matterKey: 'childcare_subsidy',
    questionPattern: /共同生育的第一个子女|无收养行为/,
    whenSelected: '是',
    whenUnselected: '否',
  },
  {
    id: 'Q6',
    matterKey: 'childcare_subsidy',
    questionPattern: /育儿补贴申领/,
    whenSelected: '是',
    whenUnselected: '否',
  },
  {
    id: 'Q7',
    matterKey: 'children_fund',
    questionPattern: /少儿住院互助基金/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
  {
    id: 'Q8',
    matterKey: 'children_fund',
    questionPattern: /超过\s*50\s*天|继续办理/,
    whenSelected: '需要',
    whenUnselected: '不需要',
  },
];

export function resolveGuideAnswer(
  questionText: string,
  selectedMatters: ReadonlySet<BirthE2eMatterKey> | readonly BirthE2eMatterKey[],
): { ruleId: BirthGuideRule['id']; matterKey: BirthE2eMatterKey; answer: string } | null {
  const text = String(questionText || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const set = selectedMatters instanceof Set ? selectedMatters : new Set<BirthE2eMatterKey>(selectedMatters);
  for (const rule of BIRTH_GUIDE_RULES) {
    if (rule.questionPattern.test(text)) {
      const isSelected = set.has(rule.matterKey);
      return {
        ruleId: rule.id,
        matterKey: rule.matterKey,
        answer: isSelected ? rule.whenSelected : rule.whenUnselected,
      };
    }
  }
  return null;
}

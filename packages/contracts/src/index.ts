import { z } from 'zod';

export const textInput = z.string().trim().min(1, '请填写查询条件').max(150);
export const caseQueryInput = z.object({ applyNo: textInput });
export const bookQueryInput = z.object({ targetNo: textInput, pageNo: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(50) });
export const certQueryInput = z.object({ holderCode: textInput, holderKind: z.enum(['person', 'organization']).default('person'), catMainCode: z.string().trim().max(100).optional() });
export const certResourceInput = z.object({ queryId: textInput, certUuid: textInput });
export const materialInput = z.object({ stuffId: textInput, filename: z.string().max(240).default('材料'), preview: z.boolean().default(false) });
export const hukouQueryInput = z.object({ xm: z.string().trim().min(1, '请输入姓名').max(60), zjhm: z.string().trim().min(1, '请输入身份证号').max(40) });
export const personQueryInput = z.object({ name: z.string().trim().min(1, '请输入姓名').max(60), idCard: z.string().trim().min(1, '请输入身份证号').max(40) });
export const marriageQueryInput = z.object({
  manName: z.string().trim().min(1, '请输入男方姓名').max(60),
  manCardId: z.string().trim().min(1, '请输入男方身份证号').max(40),
  womanName: z.string().trim().min(1, '请输入女方姓名').max(60),
  womanCardId: z.string().trim().min(1, '请输入女方身份证号').max(40),
});
export const deliveryQueryInput = z.object({
  zjhm: z.string().trim().min(1, '请输入母亲身份证号').max(40),
  xm: z.string().trim().max(60).optional(),
});
export const loginUserType = z.enum(['smzy', 'qykj']);
export const loginEnv = z.enum(['test', 'production']);
export const loginAccountInput = z.object({
  name: z.string().trim().min(1, '请填写姓名').max(60),
  userId: z.string().trim().min(1, '请填写 userId').max(120),
  userType: loginUserType,
});
export const loginUrlScope = z.enum(['smzy', 'qykj', 'both']);
export const loginUrlInput = z.object({
  name: z.string().trim().min(1, '请填写地址名称').max(80),
  env: loginEnv,
  userType: loginUrlScope.default('both'),
  url: z
    .string()
    .trim()
    .min(1, '请填写目标地址')
    .max(2000)
    .refine(v => /^https?:\/\//i.test(v), '地址需以 http:// 或 https:// 开头'),
});
export const loginTokenInput = z.object({
  userId: z.string().trim().min(1, '请填写 userId').max(120),
  userType: loginUserType,
  env: loginEnv,
  targetUrl: z
    .string()
    .trim()
    .max(2000)
    .refine(v => !v || /^https?:\/\//i.test(v), '跳转地址需以 http:// 或 https:// 开头')
    .optional(),
});
export const birthCompareAppliesInput = z.object({
  userId: z.string().trim().min(1, '请填写 userId').max(120),
  env: loginEnv,
});
export const birthCompareFetchInput = z.object({
  applyNo: z.string().trim().min(1, '请填写办件编码').max(120),
  userId: z.string().trim().min(1, '请填写 userId').max(120),
  env: loginEnv,
  forceRefresh: z.boolean().optional(),
});
export const birthMockCompleteInput = z.object({
  itemName: z.string().trim().min(1, '缺少事项名称').max(120),
  subApplyNo: z.string().trim().min(1, '缺少子办件号').max(80),
  itemCode: z.string().trim().min(1, '缺少事项编码').max(80),
  status: z.string().trim().min(1).max(30).default('办结'),
  resultCertNo: z.string().trim().max(32).optional(),
});
export const birthMaterialDownloadInput = z.object({
  env: loginEnv,
  userId: z.string().trim().min(1, '请提供登录用户 ID').max(120),
  fileId: z.string().trim().min(1, '缺少文件标识 fileId').max(200),
  fileName: z.string().trim().max(240).optional(),
  preview: z.boolean().default(false),
});
export const cryptoAlgorithm = z.enum(['aes', 'sm4']);
export const cryptoMode = z.enum(['ecb', 'cbc']);
export const cryptoEncoding = z.enum(['hex', 'base64']);
export const cryptoActionInput = z.object({
  text: z.string().min(1, '请输入文本'),
  key: z.string().min(1, '请输入密钥').max(256),
  algorithm: cryptoAlgorithm.default('sm4'),
  mode: cryptoMode.default('ecb'),
  encoding: cryptoEncoding.default('hex'),
  iv: z.string().max(64).optional(),
});
export const cryptoSmartInput = z.object({
  text: z.string().min(1, '请输入需要识别的文本'),
  key: z.string().min(1, '请先输入密钥').max(256),
  iv: z.string().max(64).optional(),
});
export const cryptoKeyInput = z.object({
  name: z.string().trim().min(1, '请填写密钥名称').max(60),
  algorithm: cryptoAlgorithm,
  mode: cryptoMode.default('ecb'),
  encoding: cryptoEncoding.default('hex'),
  keyValue: z.string().min(1, '请填写密钥').max(256),
  iv: z.string().max(64).optional(),
});
export const aiModelInput = z.object({
  name: z.string().trim().min(1, '请填写模型名称').max(60),
  baseUrl: z.string().trim().min(1, '请填写 Base URL').max(512),
  model: z.string().trim().min(1, '请填写 Model ID').max(120),
  apiKey: z.string().max(512).optional(),
  clearApiKey: z.boolean().optional(),
  temperature: z.number().min(0).max(2).default(0.1),
});
export const aiSkillSceneDefinitions = [
  { id: 'birth-case-compare', name: '出生一件事 · 办件比对' },
  { id: 'general', name: '通用 / 暂不绑定' },
] as const;
export const aiSkillScene = z.enum(['birth-case-compare', 'general']);
export type AiSkillScene = z.infer<typeof aiSkillScene>;
export const aiSkillCreateInput = z.object({
  id: z.string().trim().regex(/^[a-z0-9-]+$/, '规则标识仅支持小写字母、数字和连字符').min(2).max(60),
  scene: aiSkillScene.default('general'),
  enabled: z.boolean().default(true),
  content: z.string().trim().min(1, '规则内容不能为空').max(64 * 1024),
});
export const aiSkillUpdateInput = z.object({
  scene: aiSkillScene.optional(),
  enabled: z.boolean().optional(),
  content: z.string().trim().min(1, '规则内容不能为空').max(64 * 1024).optional(),
});
export const aiCompareDiffField = z.object({
  scopeKey: z.string().min(1).max(120),
  scopeLabel: z.string().min(1).max(120),
  key: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
  left: z.string().max(4000),
  right: z.string().max(4000),
});
export const aiCompareFullInput = z.object({
  scene: aiSkillScene.default('birth-case-compare'),
  fields: z.array(aiCompareDiffField).max(2000),
  forceRefresh: z.boolean().optional(),
});
export const wandaKvItem = z.object({
  key: z.string().max(200),
  value: z.string().max(20000),
  enabled: z.boolean().default(true),
});
export const wandaCredsSchema = z.object({
  appid: z.string().trim().max(200).default(''),
  apiname: z.string().trim().max(200).default(''),
  appkey: z.string().max(200).default(''),
});
export const wandaPresetInput = z.object({
  name: z.string().trim().min(1, '请填写接口名称').max(80),
  env: z.enum(['test', 'production']).default('test'),
  customUrl: z.string().trim().max(2048).default(''),
  method: z.enum(['POST', 'GET']).default('POST'),
  appid: z.string().trim().max(200).default(''),
  apiname: z.string().trim().max(200).default(''),
  appkey: z.string().max(200).default(''),
  envCreds: z.object({ test: wandaCredsSchema, production: wandaCredsSchema }).optional(),
  bodyType: z.enum(['none', 'json', 'form']).default('json'),
  bodyJson: z.string().max(200_000).default(''),
  queryParams: z.array(wandaKvItem).max(100).default([]),
  formParams: z.array(wandaKvItem).max(100).default([]),
  headers: z.array(wandaKvItem).max(100).default([]),
});
export const wandaInvokeInput = z.object({
  env: z.enum(['test', 'production']).default('test'),
  customUrl: z.string().trim().max(2048).default(''),
  method: z.enum(['POST', 'GET']).default('POST'),
  appid: z.string().trim().min(1, '请填写 appid').max(200),
  apiname: z.string().trim().min(1, '请填写 apiname').max(200),
  appkey: z.string().trim().min(1, '请填写 appkey').max(200),
  bodyType: z.enum(['none', 'json', 'form']).default('json'),
  bodyJson: z.string().max(200_000).default(''),
  queryParams: z.array(wandaKvItem).max(100).default([]),
  formParams: z.array(wandaKvItem).max(100).default([]),
  headers: z.array(wandaKvItem).max(100).default([]),
});
export const codeInput = z.object({ name: z.string().trim().min(1, '请填写证照名称').max(50), code: z.string().trim().min(1, '请填写证照编码').max(100) });
export const recordSchema = z.record(z.string(), z.unknown());
export const caseRecordSchema = z.object({ applyNo: z.string(), itemName: z.string() }).passthrough();
export const materialSchema = z.object({ stuffId: z.string(), stuffName: z.string(), filename: z.string() }).passthrough();
export const bookDataSchema = z.object({ totalPage: z.number().int().nonnegative(), totalCount: z.number().int().nonnegative(), apply: z.array(caseRecordSchema) }).passthrough();
export const certificateSchema = z.object({ certUuid: z.string(), catMainCode: z.string(), certCode: z.string() }).passthrough();
export const hukouRecordSchema = z.object({
  xm: z.string().optional(),
  zjhm: z.string().optional(),
  hh: z.string().optional(),
  sfsh: z.string().optional(),
  sfsq: z.string().optional(),
  sfdw: z.string().optional(),
  sfxs: z.string().optional(),
  sfbzyssl: z.string().optional(),
  transwarp_id: z.string().optional(),
  dsjzx_taskid: z.union([z.number(), z.string()]).optional(),
}).passthrough();
export type DataRecord = Record<string, unknown>;
export type CaseRecord = z.infer<typeof caseRecordSchema>;
export type Material = z.infer<typeof materialSchema>;
export type BookData = z.infer<typeof bookDataSchema>;
export type Certificate = z.infer<typeof certificateSchema>;
export type HukouRecord = z.infer<typeof hukouRecordSchema>;
export type BookInput = z.infer<typeof bookQueryInput>;
export type CertInput = z.infer<typeof certQueryInput>;
export type HukouInput = z.infer<typeof hukouQueryInput>;
export type PersonInput = z.infer<typeof personQueryInput>;
export type MarriageInput = z.infer<typeof marriageQueryInput>;
export type DeliveryInput = z.infer<typeof deliveryQueryInput>;
export type LoginUserType = z.infer<typeof loginUserType>;
export type LoginEnv = z.infer<typeof loginEnv>;
export type LoginAccountInput = z.infer<typeof loginAccountInput>;
export type LoginUrlScope = z.infer<typeof loginUrlScope>;
export type LoginUrlInput = z.infer<typeof loginUrlInput>;
export type LoginTokenInput = z.infer<typeof loginTokenInput>;
export type BirthCompareAppliesInput = z.infer<typeof birthCompareAppliesInput>;
export type BirthCompareApplyItem = { applyNo: string; insertTime?: string };
export type BirthCompareFetchInput = z.infer<typeof birthCompareFetchInput>;
export type BirthMockCompleteInput = z.infer<typeof birthMockCompleteInput>;
export type BirthMaterialDownloadInput = z.infer<typeof birthMaterialDownloadInput>;
export type LoginAccount = { id: string; name: string; userId: string; userType: LoginUserType };
export type LoginUrl = { id: string; name: string; env: LoginEnv; userType: LoginUrlScope; url: string };
export type LoginTokenResult = { env: LoginEnv; targetOrigin: string; userId: string; userType: LoginUserType; token: string; loginUrl: string; callbackUrl?: string };
export type BirthCompareCaseResult = {
  env: LoginEnv;
  targetOrigin: string;
  applyNo: string;
  userId: string;
  caseData: DataRecord;
  fromCache?: boolean;
  cachedAt?: number;
};
export type BirthMockCompleteResult = {
  itemCode: string;
  itemName: string;
  subApplyNo: string;
  status: string;
  resultCertNo?: string;
  upstreamStatus: number;
  message: string;
};
export type CryptoAlgorithm = z.infer<typeof cryptoAlgorithm>;
export type CryptoMode = z.infer<typeof cryptoMode>;
export type CryptoEncoding = z.infer<typeof cryptoEncoding>;
export type CryptoActionInput = z.infer<typeof cryptoActionInput>;
export type CryptoSmartInput = z.infer<typeof cryptoSmartInput>;
export type CryptoKeyInput = z.infer<typeof cryptoKeyInput>;
export type CryptoKeyItem = { id: string; name: string; algorithm: CryptoAlgorithm; mode: CryptoMode; encoding: CryptoEncoding; keyValue: string; iv: string };
export type QueryHistoryKind = 'case' | 'book' | 'cert';
export type QueryHistoryItem = {
  id: string;
  kind: QueryHistoryKind;
  title: string;
  subtitle: string;
  params: Record<string, unknown>;
  createdAt: number;
};
export type CryptoHistoryItem = { id: string; action: 'encrypt' | 'decrypt' | 'smart'; algorithm: string; mode: string; encoding: string; input: string; output: string; keyValue: string; iv: string; createdAt: number };
export type CryptoSmartHit = { value: string; index: number; algorithm: string; plaintext: string };
export type CryptoSmartResult = { hits: CryptoSmartHit[]; restored: string; scanned: number; truncated: boolean };
export type CryptoDecryptResult = { kind: 'plain'; output: string; algorithm: string } | ({ kind: 'smart' } & CryptoSmartResult);
export type AiModelInput = z.infer<typeof aiModelInput>;
export type PublicAiModel = { id: string; name: string; baseUrl: string; model: string; hasApiKey: boolean; temperature: number };
export type AiModelSettings = { models: PublicAiModel[]; activeModelId: string };
export type AiSkillInfo = {
  id: string;
  name: string;
  scene: AiSkillScene;
  enabled: boolean;
  summary: string;
  path: string;
  content: string;
};
export type AiCompareLevel = 'abnormal' | 'warning' | 'normal';
export type AiCompareSource = 'rule' | 'ai';
export type AiCompareItemResult = { scopeKey: string; key: string; level: AiCompareLevel; reason: string; source: AiCompareSource };
export type AiCompareFullInput = z.infer<typeof aiCompareFullInput>;
export type AiCompareFullResult = {
  modelName: string | null;
  scene: AiSkillScene;
  skillIds: string[];
  summary: string;
  stats: { totalDiffs: number; ruleDecided: number; aiDecided: number; cacheHit?: number; abnormal: number; warning: number; normal: number };
  items: AiCompareItemResult[];
};
export type WandaKvItem = z.infer<typeof wandaKvItem>;
export type WandaCreds = z.infer<typeof wandaCredsSchema>;
export type WandaEnvCreds = { test: WandaCreds; production: WandaCreds };
export type WandaPresetInput = z.infer<typeof wandaPresetInput>;
export type WandaPresetItem = Omit<WandaPresetInput, 'envCreds'> & { id: string; envCreds: WandaEnvCreds; updatedAt: number };
export type WandaInvokeInput = z.infer<typeof wandaInvokeInput>;
export type WandaInvokeResult = {
  status: number;
  statusText: string;
  elapsedMs: number;
  contentType: string;
  size: number;
  kind: 'json' | 'text' | 'binary';
  filename?: string;
  bodyText?: string;
  bodyBase64?: string;
  responseHeaders: Record<string, string>;
  requestSnapshot: {
    url: string;
    method: 'POST' | 'GET';
    headers: Record<string, string>;
    bodyPreview: string;
  };
};
export type CodeInput = z.infer<typeof codeInput>;
export type CertCode = { id: string; name: string; code: string | null };
export type Resource<T> = { status: 'ready'; data: T } | { status: 'error'; error: { code: string; message: string } };
export type CaseResult = { applyNo: string; records: Resource<CaseRecord[]>; materials: Resource<Material[]> };
export type CertResult = { queryId: string; certificates: Certificate[] };
export type HukouCategory = 'shanghai_family' | 'shanghai_collective' | 'non_shanghai' | 'other';
export type HukouRecordResult = { category: HukouCategory; label: string; record: HukouRecord };
export type HukouResult = { xm: string; zjhm: string; category: HukouCategory; label: string; items: HukouRecordResult[] };
export type PersonResult = { name: string; idCard: string; found: boolean; data: DataRecord | null };
export type MarriageResult = {
  manName: string;
  womanName: string;
  matched: boolean;
  label: string;
  marriageDate: string | null;
  data: DataRecord | null;
};
export type DeliveryResult = { zjhm: string; xm?: string; records: DataRecord[] };
export type Bootstrap = { mode: 'sample' | 'live'; codes: CertCode[]; loginAccounts: LoginAccount[]; loginUrls: LoginUrl[]; connections?: ConnectionSettings; defaults: { applyNo: string; targetNo: string; holderCode: string; catMainCode: string }; sample?: { detailApplyNos: string[]; pageSize: number } };
export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export const systemDefinitions = [
  { id: 'cases', name: '办件库', description: '办件查询、办件本、材料下载' },
  { id: 'certificates', name: '证照库', description: '证照查询、照面信息、缩略图' },
] as const;
export type ConnectionSystem = typeof systemDefinitions[number]['id'];
export const birthFeatureDefinitions = [
  { id: 'hukou', name: '户籍核验', description: '输入姓名 + 身份证，判别上海家庭户 / 集体户 / 非上海户籍', implemented: true },
  { id: 'person', name: '人员基本信息', description: '输入姓名 + 身份证查询上海人员基础信息', implemented: true },
  { id: 'marriage', name: '婚姻核验', description: '输入男女双方姓名与身份证核验上海婚姻登记与结婚时间', implemented: true },
  { id: 'delivery', name: '分娩信息', description: '输入母亲身份证号查询分娩记录与全部新生儿信息', implemented: true },
] as const;
export type BirthFeatureId = typeof birthFeatureDefinitions[number]['id'];
export type GatewayEnv = 'test' | 'production';
export type DynamicParamLocation = 'form' | 'query' | 'header';
export type DynamicParam = { key: string; value: string; location: DynamicParamLocation };
export type PublicGatewayEnv = {
  baseUrl: string;
  headers: Record<string, string>;
  protectedHeaders: string[];
  signTime: string;
};
export type PublicWandaGateway = {
  test: PublicGatewayEnv;
  production: PublicGatewayEnv;
};
export type GatewayEnvInput = {
  baseUrl: string;
  headers?: Record<string, string>;
  signTime?: string;
};
export type WandaGatewayInput = {
  test: GatewayEnvInput;
  production: GatewayEnvInput;
};
export type PublicGatewayFeatureEnv = {
  credentials: Record<string, boolean>;
  extraParams: DynamicParam[];
  ready: boolean;
};
export type PublicGatewayFeature = {
  id: BirthFeatureId;
  activeEnv: GatewayEnv;
  envs: {
    test: PublicGatewayFeatureEnv;
    production: PublicGatewayFeatureEnv;
  };
};
export type GatewayFeatureEnvInput = {
  credentials: Record<string, string | undefined>;
  clearCredentials?: boolean;
  extraParams: DynamicParam[];
};
export type GatewayFeatureInput = {
  envs: {
    test: GatewayFeatureEnvInput;
    production: GatewayFeatureEnvInput;
  };
};
export type PublicConnection = {
  id: string;
  name: string;
  system: ConnectionSystem;
  environment: 'test' | 'production' | 'custom';
  enabled: boolean;
  importedExample: boolean;
  baseUrl: string;
  credentials: Record<string, boolean>;
  headers: Record<string, string>;
  protectedHeaders: string[];
  purpose: Record<string, string>;
  personalHolderType: string;
  enterpriseHolderType: string;
  allCategories: 'omit' | 'empty' | null;
};
export type ConnectionSettings = {
  revision: string;
  profiles: PublicConnection[];
  active: Partial<Record<ConnectionSystem, string>>;
  gateway: PublicWandaGateway;
  gatewayFeatures: Record<BirthFeatureId, PublicGatewayFeature>;
};
export type ConnectionInput = {
  name: string;
  system: ConnectionSystem;
  environment: 'test' | 'production' | 'custom';
  enabled: boolean;
  baseUrl: string;
  credentials: Record<string, string>;
  clearCredentials?: boolean;
  headers?: Record<string, string>;
  purpose?: Record<string, string>;
  personalHolderType?: string;
  enterpriseHolderType?: string;
  allCategories?: 'omit' | 'empty' | null;
};
export const birthE2eMode = z.enum(['fast', 'ui', 'sign']);
export const birthE2eModuleKey = z.enum(['father_auth', 'mother_submit', 'father_sign']);
export type BirthE2eModuleKey = z.infer<typeof birthE2eModuleKey>;
export const ALL_BIRTH_E2E_MODULES: readonly BirthE2eModuleKey[] = [
  'father_auth',
  'mother_submit',
  'father_sign',
] as const;
export function normalizeBirthE2eEnabledStages(
  stages?: ReadonlyArray<BirthE2eModuleKey>,
): BirthE2eModuleKey[] {
  if (!stages || stages.length === 0) return [...ALL_BIRTH_E2E_MODULES];
  const set = new Set<BirthE2eModuleKey>(stages);
  const ordered = ALL_BIRTH_E2E_MODULES.filter(k => set.has(k));
  return ordered.length > 0 ? ordered : [...ALL_BIRTH_E2E_MODULES];
}
export const birthE2eStatus = z.enum(['running', 'pass', 'fail', 'aborted']);
export const birthE2eStepStatus = z.enum(['pending', 'running', 'pass', 'fail', 'skip']);
export const birthE2eMotherHukou = z.enum(['shanghai', 'non_shanghai']);
export type BirthE2eMotherHukou = z.infer<typeof birthE2eMotherHukou>;
export const birthE2eMatterKey = z.enum([
  'social_card',
  'medical_insurance',
  'medical_booklet',
  'maternity_insurance',
  'childcare_subsidy',
  'children_fund',
]);
export type BirthE2eMatterKey = z.infer<typeof birthE2eMatterKey>;
export type BirthE2eDisplayMatterKey =
  | 'birth_cert'
  | 'maternity_cert'
  | 'vaccine_query'
  | 'parenting_guide'
  | 'birth_register'
  | BirthE2eMatterKey;
export type BirthE2eMatterDefinition = {
  key: BirthE2eDisplayMatterKey;
  label: string;
  alwaysLocked: boolean;
  lockedWhen: readonly BirthE2eMotherHukou[];
  requires: readonly BirthE2eMatterKey[];
};
export const BIRTH_E2E_ALL_MATTERS: readonly BirthE2eMatterDefinition[] = [
  { key: 'birth_cert', label: '出生医学证明申领', alwaysLocked: true, lockedWhen: ['shanghai', 'non_shanghai'], requires: [] },
  { key: 'maternity_cert', label: '生育医学证明申领', alwaysLocked: true, lockedWhen: ['shanghai', 'non_shanghai'], requires: [] },
  { key: 'vaccine_query', label: '预防接种记录查询', alwaysLocked: true, lockedWhen: ['shanghai', 'non_shanghai'], requires: [] },
  { key: 'parenting_guide', label: '科学育儿指导服务登记', alwaysLocked: true, lockedWhen: ['shanghai', 'non_shanghai'], requires: [] },
  { key: 'birth_register', label: '申报出生登记', alwaysLocked: true, lockedWhen: ['shanghai', 'non_shanghai'], requires: [] },
  { key: 'social_card', label: '新版社保卡', alwaysLocked: false, lockedWhen: ['shanghai'], requires: [] },
  { key: 'medical_insurance', label: '城乡居保参保', alwaysLocked: false, lockedWhen: ['shanghai'], requires: ['social_card'] },
  { key: 'medical_booklet', label: '就医记录册', alwaysLocked: false, lockedWhen: ['shanghai'], requires: ['medical_insurance'] },
  { key: 'maternity_insurance', label: '生育保险待遇申领', alwaysLocked: false, lockedWhen: [], requires: [] },
  { key: 'childcare_subsidy', label: '育儿补贴申领', alwaysLocked: false, lockedWhen: [], requires: ['social_card'] },
  { key: 'children_fund', label: '少儿住院互助基金', alwaysLocked: false, lockedWhen: [], requires: [] },
] as const;
export const DEFAULT_BIRTH_E2E_SELECTED_MATTERS: readonly BirthE2eMatterKey[] = [
  'social_card',
  'medical_insurance',
  'medical_booklet',
  'maternity_insurance',
  'childcare_subsidy',
  'children_fund',
];
export function inferMotherHukou(regionTag?: string, explicit?: string): BirthE2eMotherHukou {
  if (explicit === 'shanghai' || explicit === 'non_shanghai') return explicit;
  return /外省|非上海|外地/.test(String(regionTag || '')) ? 'non_shanghai' : 'shanghai';
}
export function isBirthE2eMatterLocked(key: BirthE2eDisplayMatterKey, hukou: BirthE2eMotherHukou): boolean {
  const def = BIRTH_E2E_ALL_MATTERS.find(m => m.key === key);
  if (!def) return false;
  return def.alwaysLocked || def.lockedWhen.includes(hukou);
}
export function normalizeBirthE2eSelectedMatters(
  hukou: BirthE2eMotherHukou,
  selected?: ReadonlyArray<BirthE2eMatterKey>,
): BirthE2eMatterKey[] {
  const set = new Set<BirthE2eMatterKey>(
    selected === undefined
      ? DEFAULT_BIRTH_E2E_SELECTED_MATTERS
      : selected.filter((k): k is BirthE2eMatterKey => (DEFAULT_BIRTH_E2E_SELECTED_MATTERS as readonly string[]).includes(k)),
  );
  if (hukou === 'shanghai') {
    set.add('social_card');
    set.add('medical_insurance');
    set.add('medical_booklet');
  } else {
    if (!set.has('social_card')) {
      set.delete('medical_insurance');
      set.delete('medical_booklet');
      set.delete('childcare_subsidy');
    }
    if (!set.has('medical_insurance')) {
      set.delete('medical_booklet');
    }
  }
  return DEFAULT_BIRTH_E2E_SELECTED_MATTERS.filter(k => set.has(k));
}
export function toggleBirthE2eMatter(
  hukou: BirthE2eMotherHukou,
  current: ReadonlyArray<BirthE2eMatterKey>,
  key: BirthE2eMatterKey,
): { next: BirthE2eMatterKey[]; cascaded: BirthE2eMatterKey[]; action: 'checked' | 'unchecked' | 'locked' } {
  const normalized = normalizeBirthE2eSelectedMatters(hukou, current);
  if (isBirthE2eMatterLocked(key, hukou)) {
    return { next: normalized, cascaded: [], action: 'locked' };
  }
  const set = new Set<BirthE2eMatterKey>(normalized);
  const cascaded: BirthE2eMatterKey[] = [];
  if (set.has(key)) {
    set.delete(key);
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of BIRTH_E2E_ALL_MATTERS) {
        if (m.alwaysLocked) continue;
        const mKey = m.key as BirthE2eMatterKey;
        if (set.has(mKey) && m.requires.some(req => !set.has(req))) {
          set.delete(mKey);
          cascaded.push(mKey);
          changed = true;
        }
      }
    }
    return { next: normalizeBirthE2eSelectedMatters(hukou, [...set]), cascaded, action: 'unchecked' };
  }
  set.add(key);
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of BIRTH_E2E_ALL_MATTERS) {
      if (m.alwaysLocked) continue;
      const mKey = m.key as BirthE2eMatterKey;
      if (set.has(mKey)) {
        for (const req of m.requires) {
          if (!set.has(req)) {
            set.add(req);
            cascaded.push(req);
            changed = true;
          }
        }
      }
    }
  }
  return { next: normalizeBirthE2eSelectedMatters(hukou, [...set]), cascaded, action: 'checked' };
}
export const birthE2eCustomFieldInput = z.object({
  label: z.string().trim().max(80).default(''),
  value: z.string().trim().max(300).default(''),
});
export const birthE2eFillDataInput = z.object({
  motherOccupation: z.string().trim().max(80).default(''),
  motherCompany: z.string().trim().max(160).default(''),
  motherEducation: z.string().trim().max(120).default(''),
  fatherOccupation: z.string().trim().max(80).default(''),
  fatherCompany: z.string().trim().max(160).default(''),
  fatherEducation: z.string().trim().max(120).default(''),
  addressRegionPath: z.string().trim().max(160).default(''),
  addressDoorNo: z.string().trim().max(120).default(''),
  addressPostcode: z.string().trim().max(20).default(''),
  settleType: z.string().trim().max(40).default(''),
  socialSecurityBank: z.string().trim().max(120).default(''),
  acceptDistrict: z.string().trim().max(120).default(''),
  syfs: z.string().trim().max(40).default(''),
  bankName: z.string().trim().max(120).default(''),
  bankCardNo: z.string().trim().max(64).default(''),
  receiveMethod: z.string().trim().max(40).default(''),
  receiverName: z.string().trim().max(60).default(''),
  receiverPhone: z.string().trim().max(32).default(''),
  receiverAddress: z.string().trim().max(240).default(''),
  gjbmPrefix: z.string().trim().max(40).default(''),
  customFields: z.array(birthE2eCustomFieldInput).max(50).default([]),
});
export const DEFAULT_BIRTH_E2E_FILL_DATA = {
  motherOccupation: '',
  motherCompany: '',
  motherEducation: '',
  fatherOccupation: '',
  fatherCompany: '',
  fatherEducation: '',
  addressRegionPath: '',
  addressDoorNo: '',
  addressPostcode: '',
  settleType: '',
  socialSecurityBank: '',
  acceptDistrict: '',
  syfs: '',
  bankName: '',
  bankCardNo: '',
  receiveMethod: '',
  receiverName: '',
  receiverPhone: '',
  receiverAddress: '',
  gjbmPrefix: '',
  customFields: [] as Array<{ label: string; value: string }>,
};
export const birthE2ePairInput = z.object({
  name: z.string().trim().min(1, '请填写验证账号名称').max(80),
  regionTag: z.string().trim().max(60).default(''),
  motherHukou: birthE2eMotherHukou.optional(),
  motherName: z.string().trim().min(1, '请填写母亲姓名').max(60),
  motherUserId: z.string().trim().min(1, '请填写母亲 userId').max(120),
  motherIdCard: z.string().trim().max(40).default(''),
  motherPhone: z.string().trim().max(32).default(''),
  fatherName: z.string().trim().min(1, '请填写父亲姓名').max(60),
  fatherUserId: z.string().trim().max(120).default(''),
  fatherIdCard: z.string().trim().max(40).default(''),
  fatherPhone: z.string().trim().max(32).default(''),
  fillData: birthE2eFillDataInput.default(DEFAULT_BIRTH_E2E_FILL_DATA),
});
export const birthE2eConfigInput = z.object({
  engineDir: z.string().trim().max(500).default(''),
  headed: z.boolean().default(false),
  pauseOnFail: z.boolean().default(false),
  sendMail: z.boolean().default(false),
  autoResetInTest: z.boolean().default(false),
  allowProdSubmit: z.boolean().default(false),
  materialImagePath: z.string().trim().max(500).default(''),
  templatePath: z.string().trim().max(500).default(''),
  templateJson: z.string().max(2_000_000).default(''),
  templateUpdatedAt: z.number().optional(),
  templateSourceApplyNo: z.string().trim().max(80).optional(),
});
export const birthE2eStartInput = z.object({
  env: loginEnv,
  mode: birthE2eMode.default('ui'),
  pairId: z.string().trim().min(1, '请选择验证账号').max(120),
  enabledStages: z.array(birthE2eModuleKey).min(1, '请至少选择一个验证模块').max(3).optional(),
  selectedMatters: z.array(birthE2eMatterKey).max(12).optional(),
  headed: z.boolean().optional(),
  pauseOnFail: z.boolean().optional(),
  sendMail: z.boolean().optional(),
  allowProdSubmit: z.boolean().optional(),
});
export const birthE2eResetInput = z.object({
  env: loginEnv,
  pairId: z.string().trim().max(120).optional(),
  userId: z.string().trim().max(120).optional(),
});
export type BirthE2eMode = z.infer<typeof birthE2eMode>;
export type BirthE2eStatus = z.infer<typeof birthE2eStatus>;
export type BirthE2eStepStatus = z.infer<typeof birthE2eStepStatus>;
export type BirthE2eCustomField = z.infer<typeof birthE2eCustomFieldInput>;
export type BirthE2eFillData = z.infer<typeof birthE2eFillDataInput>;
export type BirthE2ePairInput = z.infer<typeof birthE2ePairInput>;
export type BirthE2ePair = Omit<BirthE2ePairInput, 'motherHukou'> & {
  id: string;
  motherHukou: BirthE2eMotherHukou;
  updatedAt: number;
};
export type BirthE2eConfigInput = z.infer<typeof birthE2eConfigInput>;
export type BirthE2eConfig = BirthE2eConfigInput;
export type BirthE2eStartInput = z.infer<typeof birthE2eStartInput>;
export type BirthE2eResetInput = z.infer<typeof birthE2eResetInput>;
export type BirthE2eStageKey = 'precheck' | 'father_auth' | 'mother_submit' | 'father_sign';
export type BirthE2eSubStep = {
  id: string;
  title: string;
  status: BirthE2eStepStatus;
  detail?: string;
  durationMs?: number;
  endpoint?: string;
};
export type BirthE2eStage = {
  key: BirthE2eStageKey;
  title: string;
  status: BirthE2eStepStatus;
  summary?: string;
  durationMs?: number;
  steps: BirthE2eSubStep[];
};
export type BirthE2eLogEntry = {
  ts: number;
  level: 'info' | 'warn' | 'error';
  stage?: string;
  message: string;
};
export type BirthE2eDiagnosis = {
  title: string;
  detail: string;
  suggestion: string;
  level: 'info' | 'success' | 'warning' | 'error';
};
export type BirthE2eApiTrace = {
  id: string;
  runId: string;
  seq: number;
  ts: number;
  stage: BirthE2eStageKey | 'other';
  method: string;
  url: string;
  path: string;
  status: number;
  ok: boolean;
  durationMs: number;
  reqHeaders: Record<string, string>;
  reqBody: string;
  resHeaders: Record<string, string>;
  resBody: string;
  errorText?: string;
  isSaveBornData?: boolean;
};
export type BirthE2eRun = {
  id: string;
  env: LoginEnv;
  mode: BirthE2eMode;
  pairId: string;
  pairName: string;
  motherName: string;
  motherUserId: string;
  fatherName: string;
  motherHukou?: BirthE2eMotherHukou;
  enabledStages?: BirthE2eModuleKey[];
  selectedMatters?: BirthE2eMatterKey[];
  status: BirthE2eStatus;
  applyNo: string;
  gjbm: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  failSummary: string;
  currentPageId?: string;
  currentPageTitle?: string;
  currentAction?: string;
  frameSeq?: number;
  traceCount?: number;
  diagnosis?: BirthE2eDiagnosis;
  stages: BirthE2eStage[];
  logs: BirthE2eLogEntry[];
};
export type BirthE2eBootstrap = {
  pairs: BirthE2ePair[];
  config: BirthE2eConfig;
  runs: BirthE2eRun[];
  activeRunId: string | null;
};
export type BirthE2eResetResult = {
  env: LoginEnv;
  userId: string;
  httpStatus: number;
  ok: boolean;
  message: string;
};
export type BirthE2eRequiredFillField = {
  key: keyof Omit<BirthE2eFillData, 'customFields'>;
  label: string;
  requiredForMatters?: readonly BirthE2eMatterKey[];
};
export const BIRTH_E2E_REQUIRED_FILL_FIELDS: ReadonlyArray<BirthE2eRequiredFillField> = [
  { key: 'motherOccupation', label: '产妇职业' },
  { key: 'motherCompany', label: '产妇工作单位' },
  { key: 'fatherOccupation', label: '配偶职业' },
  { key: 'fatherCompany', label: '配偶工作单位' },
  { key: 'addressRegionPath', label: '现居地址级联路径' },
  { key: 'addressDoorNo', label: '现居地址门牌号' },
  { key: 'addressPostcode', label: '现居地邮编' },
  { key: 'socialSecurityBank', label: '社保卡服务银行', requiredForMatters: ['social_card', 'medical_insurance', 'medical_booklet'] },
  { key: 'bankName', label: '收款开户行', requiredForMatters: ['maternity_insurance', 'childcare_subsidy'] },
  { key: 'bankCardNo', label: '收款银行卡号', requiredForMatters: ['maternity_insurance', 'childcare_subsidy'] },
  { key: 'receiverAddress', label: '物流收件详细地址' },
];
export const BIRTH_E2E_EDUCATION_OPTIONS = [
  { label: '研究生', code: '1', payloadValue: '{"name":"研究生","value":"1"}' },
  { label: '大学本科', code: '2', payloadValue: '{"name":"大学本科","value":"2"}' },
  { label: '大学专科及专科学校', code: '3', payloadValue: '{"name":"大学专科及专科学校","value":"3"}' },
  { label: '中专及中技', code: '4', payloadValue: '{"name":"中专及中技","value":"4"}' },
  { label: '技工学校', code: '5', payloadValue: '{"name":"技工学校","value":"5"}' },
  { label: '高中', code: '6', payloadValue: '{"name":"高中","value":"6"}' },
  { label: '初中及以下', code: '7', payloadValue: '{"name":"初中及以下","value":"7"}' },
] as const;
export type BirthE2eEducationOption = (typeof BIRTH_E2E_EDUCATION_OPTIONS)[number];
export function resolveBirthE2eEducation(raw?: string): BirthE2eEducationOption | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  let candidateName = text;
  let candidateCode = text;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { name?: unknown; value?: unknown };
      if (typeof parsed.name === 'string') candidateName = parsed.name.trim();
      if (typeof parsed.value === 'string' || typeof parsed.value === 'number') candidateCode = String(parsed.value).trim();
    } catch {
      // fallback to raw text matching
    }
  }
  const exact = BIRTH_E2E_EDUCATION_OPTIONS.find(
    o => o.label === candidateName || o.code === candidateCode || o.payloadValue === text,
  );
  if (exact) return exact;
  if (/硕士|博士|研究/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[0];
  if (/本科/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[1];
  if (/大专|专科/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[2];
  if (/中专|中技/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[3];
  if (/技工|技校/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[4];
  if (/高中/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[5];
  if (/初中|小学|以下/.test(candidateName)) return BIRTH_E2E_EDUCATION_OPTIONS[6];
  return null;
}
export function getRequiredBirthE2eFillFields(
  selectedMatters?: ReadonlyArray<BirthE2eMatterKey>,
): Array<BirthE2eRequiredFillField> {
  if (!selectedMatters) return [...BIRTH_E2E_REQUIRED_FILL_FIELDS];
  const selectedSet = new Set<BirthE2eMatterKey>(selectedMatters);
  return BIRTH_E2E_REQUIRED_FILL_FIELDS.filter(
    item => !item.requiredForMatters || item.requiredForMatters.some(k => selectedSet.has(k)),
  );
}
export function getMissingBirthE2eFillFields(
  fillData?: Partial<BirthE2eFillData>,
  selectedMatters?: ReadonlyArray<BirthE2eMatterKey>,
): Array<BirthE2eRequiredFillField> {
  const fd = fillData || {};
  return getRequiredBirthE2eFillFields(selectedMatters).filter(item => !String(fd[item.key] || '').trim());
}
export function getMissingBirthE2eRequirements(
  pair: Pick<BirthE2ePair, 'fatherUserId' | 'motherIdCard' | 'fillData'>,
  enabledStages: ReadonlyArray<BirthE2eModuleKey>,
  selectedMatters?: ReadonlyArray<BirthE2eMatterKey>,
): string[] {
  const enabled = new Set<BirthE2eModuleKey>(normalizeBirthE2eEnabledStages(enabledStages));
  const missing: string[] = [];
  const add = (label: string) => {
    if (!missing.includes(label)) missing.push(label);
  };
  if (enabled.has('father_auth')) {
    if (!String(pair.fatherUserId || '').trim()) add('父亲 userId');
    if (!String(pair.motherIdCard || '').trim()) add('母亲身份证号');
    const fd = pair.fillData || {};
    const hasAddress = Boolean(
      (String(fd.addressRegionPath || '').trim() && String(fd.addressDoorNo || '').trim()) ||
        String(fd.receiverAddress || '').trim(),
    );
    if (!hasAddress) add('父亲可用地址（现居地址或收件地址）');
  }
  if (enabled.has('mother_submit')) {
    for (const item of getMissingBirthE2eFillFields(pair.fillData, selectedMatters)) {
      add(item.label);
    }
  }
  if (enabled.has('father_sign')) {
    if (!String(pair.fatherUserId || '').trim()) add('父亲 userId');
  }
  return missing;
}
export { buildShapePair, extractValueShape, prefilterDiffField, type ValueShape } from './diff-rules.ts';

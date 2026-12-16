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
export const birthE2eStatus = z.enum(['running', 'pass', 'fail', 'aborted']);
export const birthE2eStepStatus = z.enum(['pending', 'running', 'pass', 'fail', 'skip']);
export const birthE2eOverridesInput = z.object({
  babyName: z.string().trim().max(60).default(''),
  syfs: z.string().trim().max(40).default(''),
  bankName: z.string().trim().max(120).default(''),
  bankCardNo: z.string().trim().max(64).default(''),
  receiverName: z.string().trim().max(60).default(''),
  receiverPhone: z.string().trim().max(32).default(''),
  receiverAddress: z.string().trim().max(240).default(''),
  gjbmPrefix: z.string().trim().max(40).default(''),
});
export const birthE2ePairInput = z.object({
  name: z.string().trim().min(1, '请填写账号对名称').max(80),
  regionTag: z.string().trim().max(60).default(''),
  motherName: z.string().trim().min(1, '请填写母亲姓名').max(60),
  motherUserId: z.string().trim().min(1, '请填写母亲 userId').max(120),
  motherIdCard: z.string().trim().max(40).default(''),
  motherPhone: z.string().trim().max(32).default(''),
  fatherName: z.string().trim().min(1, '请填写父亲姓名').max(60),
  fatherUserId: z.string().trim().max(120).default(''),
  fatherIdCard: z.string().trim().max(40).default(''),
  fatherPhone: z.string().trim().max(32).default(''),
});
export const birthE2eConfigInput = z.object({
  engineDir: z.string().trim().max(500).default(''),
  recordingName: z.string().trim().max(120).default('mother_apply_v1'),
  headed: z.boolean().default(false),
  pauseOnFail: z.boolean().default(false),
  sendMail: z.boolean().default(false),
  autoResetInTest: z.boolean().default(true),
  allowProdSubmit: z.boolean().default(false),
  templatePath: z.string().trim().max(500).default(''),
  templateJson: z.string().max(1_500_000).default(''),
  overrides: birthE2eOverridesInput.default({
    babyName: '',
    syfs: '',
    bankName: '',
    bankCardNo: '',
    receiverName: '',
    receiverPhone: '',
    receiverAddress: '',
    gjbmPrefix: '',
  }),
});
export const birthE2eStartInput = z.object({
  env: loginEnv,
  mode: birthE2eMode,
  pairId: z.string().trim().min(1, '请选择测试账号对').max(120),
  headed: z.boolean().optional(),
  pauseOnFail: z.boolean().optional(),
  sendMail: z.boolean().optional(),
  allowProdSubmit: z.boolean().optional(),
  overrides: birthE2eOverridesInput.partial().optional(),
});
export const birthE2eResetInput = z.object({
  env: loginEnv,
  pairId: z.string().trim().max(120).optional(),
  userId: z.string().trim().max(120).optional(),
});
export type BirthE2eMode = z.infer<typeof birthE2eMode>;
export type BirthE2eStatus = z.infer<typeof birthE2eStatus>;
export type BirthE2eStepStatus = z.infer<typeof birthE2eStepStatus>;
export type BirthE2eOverrides = z.infer<typeof birthE2eOverridesInput>;
export type BirthE2ePairInput = z.infer<typeof birthE2ePairInput>;
export type BirthE2ePair = BirthE2ePairInput & { id: string; updatedAt: number };
export type BirthE2eConfigInput = z.infer<typeof birthE2eConfigInput>;
export type BirthE2eConfig = BirthE2eConfigInput;
export type BirthE2eStartInput = z.infer<typeof birthE2eStartInput>;
export type BirthE2eResetInput = z.infer<typeof birthE2eResetInput>;
export type BirthE2eSubStep = {
  id: string;
  title: string;
  status: BirthE2eStepStatus;
  detail?: string;
  durationMs?: number;
  endpoint?: string;
};
export type BirthE2eStage = {
  key: 'precheck' | 'father_auth' | 'mother_submit' | 'father_sign';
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
export type BirthE2eRun = {
  id: string;
  env: LoginEnv;
  mode: BirthE2eMode;
  pairId: string;
  pairName: string;
  motherName: string;
  motherUserId: string;
  fatherName: string;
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
export { buildShapePair, extractValueShape, prefilterDiffField, type ValueShape } from './diff-rules.ts';

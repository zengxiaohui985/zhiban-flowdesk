import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { birthFeatureDefinitions } from '@zhiban/contracts';
import type {
  AiModelInput,
  AiModelSettings,
  BirthFeatureId,
  ConnectionInput,
  ConnectionSettings,
  ConnectionSystem,
  GatewayEnv,
  GatewayFeatureInput,
  PublicAiModel,
  PublicConnection,
  PublicGatewayEnv,
  PublicGatewayFeature,
  PublicGatewayFeatureEnv,
  WandaGatewayInput,
} from '@zhiban/contracts';
import type { Connections, Endpoint, RuntimeConnections } from './config.ts';
import { root } from './config.ts';
import { AppError } from './errors.ts';

const sensitiveHeader = /cookie|authorization|signature|secret|token|api[-_]?key|appkey/i;

export const systemPaths: Record<ConnectionSystem, Record<string, string>> = {
  cases: {
    token: '/ac-product-api/oauth2/getToken',
    base: '/ac-product-api/uapply/getApplyBase',
    materials: '/ac-product-api/uapply/getApplyStuff',
    list: '/ac-product-api/uapply/getApplyList',
    download: '/ac-product-api/uapply/downloadStuff',
  },
  certificates: {
    login: '/zzk/cert/usage/login.do',
    query: '/zzk/cert/usage/queryCertBaseData.do',
    original: '/zzk/cert/usage/getCertOriginalData.do',
    thumbnail: '/zzk/cert/usage/getCertThumbnail.do',
  },
};

export const WANDA_GATEWAY_PATH = '/clientgateway/';

export const endpointNames: Record<string, string> = {
  token: '获取办件 Token',
  base: '办件信息',
  materials: '办件材料',
  list: '办件本',
  download: '材料下载',
  login: '获取证照会话',
  query: '证照查询',
  original: '照面信息',
  thumbnail: '证照缩略图',
  hukou: '户籍核验',
  person: '人员基本信息',
  marriage: '婚姻核验',
  delivery: '分娩信息',
};

export const purposeKeys = ['orgName', 'username', 'itemName', 'itemCode', 'businessCode'] as const;
const defaultPurpose = (): Record<string, string> => Object.fromEntries(purposeKeys.map(key => [key, '']));

const dynamicParamSchema = z.object({
  key: z.string(),
  value: z.string(),
  location: z.enum(['form', 'query', 'header']).default('form'),
});

const gatewayEnvSchema = z.object({
  baseUrl: z.string().max(2048).default(''),
  headers: z.record(z.string(), z.string()).default({}),
  signTime: z.string().max(40).default(''),
});

const wandaGatewaySchema = z.object({
  test: gatewayEnvSchema.default({ baseUrl: '', headers: {}, signTime: '' }),
  production: gatewayEnvSchema.default({ baseUrl: '', headers: {}, signTime: '' }),
});

const gatewayFeatureEnvSchema = z.object({
  credentials: z.record(z.string(), z.string()).default({}),
  extraParams: z.array(dynamicParamSchema).default([]),
});

const gatewayFeatureSchema = z.object({
  activeEnv: z.enum(['test', 'production']).default('test'),
  envs: z.object({
    test: gatewayFeatureEnvSchema.default({ credentials: {}, extraParams: [] }),
    production: gatewayFeatureEnvSchema.default({ credentials: {}, extraParams: [] }),
  }),
});

const profileSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1, '请填写环境名称').max(60),
  system: z.enum(['cases', 'certificates']),
  environment: z.enum(['test', 'production', 'custom']),
  enabled: z.boolean(),
  importedExample: z.boolean().default(false),
  baseUrl: z.string().max(2048).default(''),
  credentials: z.record(z.string(), z.string()).default({}),
  headers: z.record(z.string(), z.string()).default({}),
  purpose: z.record(z.string(), z.string()).default({}),
  personalHolderType: z.string().default('居民身份证'),
  enterpriseHolderType: z.string().default(''),
  allCategories: z.enum(['omit', 'empty']).nullable().default(null),
});

const aiModelSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().max(512),
  model: z.string().trim().min(1).max(120),
  apiKey: z.string().max(512).default(''),
  temperature: z.number().min(0).max(2).default(0.1),
});

const fileSchema = z.object({
  version: z.literal(4),
  revision: z.string(),
  profiles: z.array(profileSchema),
  active: z.object({ cases: z.string().optional(), certificates: z.string().optional() }).default({}),
  gateway: wandaGatewaySchema,
  gatewayFeatures: z.record(z.string(), gatewayFeatureSchema),
  aiModels: z.array(aiModelSchema).default([]),
  activeModelId: z.string().default(''),
});

type Profile = z.infer<typeof profileSchema>;
export type AiModelProfile = z.infer<typeof aiModelSchema>;
type GatewayEnvData = z.infer<typeof gatewayEnvSchema>;
type GatewayFeatureData = z.infer<typeof gatewayFeatureSchema>;
type GatewayFeatureEnvData = z.infer<typeof gatewayFeatureEnvSchema>;
type FileData = z.infer<typeof fileSchema>;

export const profileInputSchema = profileSchema
  .omit({ id: true, importedExample: true })
  .extend({ clearCredentials: z.boolean().optional() });

export const activeInputSchema = z.object({
  system: z.enum(['cases', 'certificates']),
  profileId: z.string(),
});

export const wandaGatewayInputSchema = z.object({
  test: z.object({ baseUrl: z.string().max(2048).default(''), headers: z.record(z.string(), z.string()).optional(), signTime: z.string().max(40).optional() }),
  production: z.object({ baseUrl: z.string().max(2048).default(''), headers: z.record(z.string(), z.string()).optional(), signTime: z.string().max(40).optional() }),
});

const gatewayFeatureEnvInputSchema = z.object({
  credentials: z.record(z.string(), z.string().optional()).default({}),
  clearCredentials: z.boolean().optional(),
  extraParams: z.array(dynamicParamSchema).default([]),
});

export const gatewayFeatureInputSchema = z.object({
  envs: z.object({
    test: gatewayFeatureEnvInputSchema,
    production: gatewayFeatureEnvInputSchema,
  }),
});

export const gatewayFeatureEnvSwitchSchema = z.object({
  env: z.enum(['test', 'production']),
});

const credentialKeys = (system: ConnectionSystem) =>
  system === 'cases' ? ['clientId', 'clientSecret'] : ['account', 'password'];

const validFeatureIds = new Set<string>(birthFeatureDefinitions.map(item => item.id));

const featureCredentialKeys: Record<BirthFeatureId, readonly string[]> = {
  hukou: ['appid', 'apiid', 'gatewayKey', 'appkey', 'appSecret', 'serviceCode'],
  person: ['appid', 'apiid', 'gatewayKey'],
  marriage: ['appid', 'apiid', 'gatewayKey', 'appkey', 'serviceCode', 'appSecret', 'encSecret'],
  delivery: ['appid', 'apiid', 'gatewayKey', 'cxjg', 'cxgh', 'sk'],
};

const featureRequiredKeys: Record<BirthFeatureId, readonly string[]> = {
  hukou: ['appid', 'apiid', 'gatewayKey'],
  person: ['appid', 'apiid', 'gatewayKey'],
  marriage: ['appid', 'apiid', 'gatewayKey', 'appkey', 'serviceCode', 'appSecret', 'encSecret'],
  delivery: ['appid', 'apiid', 'gatewayKey', 'cxjg', 'cxgh', 'sk'],
};

function emptyGateway(): FileData['gateway'] {
  return {
    test: { baseUrl: '', headers: {}, signTime: '' },
    production: { baseUrl: '', headers: {}, signTime: '' },
  };
}

function emptyFeature(): GatewayFeatureData {
  return {
    activeEnv: 'test',
    envs: {
      test: { credentials: {}, extraParams: [] },
      production: { credentials: {}, extraParams: [] },
    },
  };
}

function ensureAllFeatures(features?: Record<string, GatewayFeatureData>): Record<string, GatewayFeatureData> {
  const result: Record<string, GatewayFeatureData> = {};
  for (const def of birthFeatureDefinitions) {
    result[def.id] = features?.[def.id] ? gatewayFeatureSchema.parse(features[def.id]) : emptyFeature();
  }
  return result;
}

export function normalizeBaseUrl(value: string) {
  if (!value.trim()) return '';
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    const cleanPath = url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    return url.origin + cleanPath;
  } catch {
    throw new AppError('ENDPOINT_URL', '服务地址须为完整的 HTTP / HTTPS 域名或 IP 地址，不能包含账号密码或查询参数');
  }
}

function extractOrigin(url: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  try {
    const parsed = new URL(url.trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function filterNonSensitiveHeaders(headers: Record<string, string>) {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !sensitiveHeader.test(name)));
}

function mergeHeaders(oldHeaders: Record<string, string> | undefined, inputHeaders: Record<string, string> | undefined) {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(oldHeaders || {})) {
    if (sensitiveHeader.test(name)) result[name] = value;
  }
  for (const [rawName, value] of Object.entries(inputHeaders || {})) {
    const name = rawName.trim();
    if (!name) continue;
    if (sensitiveHeader.test(name) && !value) delete result[name];
    else result[name] = value;
  }
  return result;
}

function migrateV3ToV4(raw: Record<string, unknown>): FileData {
  const rawProfiles = Array.isArray(raw.profiles) ? (raw.profiles as Record<string, unknown>[]) : [];
  const rawActive = (raw.active && typeof raw.active === 'object' ? raw.active : {}) as Record<string, string>;
  const profiles: Profile[] = [];
  const gateway = emptyGateway();
  const gatewayFeatures = ensureAllFeatures();

  for (const item of rawProfiles) {
    if (item.system === 'hukou') {
      const env: GatewayEnv = item.environment === 'production' ? 'production' : 'test';
      const baseUrl = typeof item.baseUrl === 'string' ? item.baseUrl : '';
      if (baseUrl && !gateway[env].baseUrl) gateway[env].baseUrl = baseUrl;
      if (item.headers && typeof item.headers === 'object') {
        Object.assign(gateway[env].headers, item.headers as Record<string, string>);
      }
      const creds = (item.credentials && typeof item.credentials === 'object' ? item.credentials : {}) as Record<string, string>;
      if (creds.signTime) gateway[env].signTime = creds.signTime;
      const extraParams = Array.isArray(item.extraParams)
        ? item.extraParams
        : item.formParams && typeof item.formParams === 'object'
          ? Object.entries(item.formParams as Record<string, string>).map(([key, value]) => ({ location: 'form' as const, key, value: String(value ?? '') }))
          : [];
      gatewayFeatures.hukou.envs[env] = gatewayFeatureEnvSchema.parse({
        credentials: {
          ...(creds.appid ? { appid: creds.appid } : {}),
          ...(creds.apiid || creds.apiname ? { apiid: creds.apiid || creds.apiname } : {}),
          ...(creds.gatewayKey ? { gatewayKey: creds.gatewayKey } : {}),
        },
        extraParams,
      });
      if (rawActive.hukou && rawActive.hukou === item.id) {
        gatewayFeatures.hukou.activeEnv = env;
      }
      continue;
    }
    profiles.push(profileSchema.parse(item));
  }

  const active: Partial<Record<ConnectionSystem, string>> = {};
  if (rawActive.cases && profiles.some(p => p.id === rawActive.cases && p.system === 'cases')) active.cases = rawActive.cases;
  if (rawActive.certificates && profiles.some(p => p.id === rawActive.certificates && p.system === 'certificates')) active.certificates = rawActive.certificates;

  return { version: 4, revision: randomUUID(), profiles, active, gateway, gatewayFeatures, aiModels: [], activeModelId: '' };
}

function migrateV2ToV4(raw: Record<string, unknown>): FileData {
  const rawProfiles = Array.isArray(raw.profiles) ? (raw.profiles as Record<string, unknown>[]) : [];
  const rawBindings = (raw.bindings && typeof raw.bindings === 'object' ? raw.bindings : {}) as Record<string, string>;
  const profiles: Profile[] = [];
  for (const item of rawProfiles) {
    const system = item.system === 'certificates' ? 'certificates' : 'cases';
    const endpoints = (item.endpoints && typeof item.endpoints === 'object' ? item.endpoints : {}) as Record<
      string,
      { url?: string; headers?: Record<string, string>; fixedBody?: Record<string, unknown> }
    >;
    let baseUrl = '';
    const headers: Record<string, string> = {};
    const purpose: Record<string, string> = {};
    for (const ep of Object.values(endpoints)) {
      if (!baseUrl && ep?.url) baseUrl = extractOrigin(ep.url);
      if (ep?.headers) Object.assign(headers, ep.headers);
      if (system === 'certificates' && ep?.fixedBody) {
        for (const [k, v] of Object.entries(ep.fixedBody)) {
          if (typeof v === 'string' && !purpose[k]) purpose[k] = v;
        }
      }
    }
    profiles.push(
      profileSchema.parse({
        id: typeof item.id === 'string' ? item.id : randomUUID(),
        name: typeof item.name === 'string' && item.name.trim() ? item.name : system === 'cases' ? '办件环境' : '证照环境',
        system,
        environment: item.environment === 'test' || item.environment === 'production' ? item.environment : 'custom',
        enabled: !!item.enabled,
        importedExample: !!item.importedExample,
        baseUrl,
        credentials: item.credentials && typeof item.credentials === 'object' ? item.credentials : {},
        headers,
        purpose,
        personalHolderType: typeof item.personalHolderType === 'string' ? item.personalHolderType : '居民身份证',
        enterpriseHolderType: typeof item.enterpriseHolderType === 'string' ? item.enterpriseHolderType : '',
        allCategories: item.allCategories === 'omit' || item.allCategories === 'empty' ? item.allCategories : null,
      }),
    );
  }
  const active: Partial<Record<ConnectionSystem, string>> = {};
  const caseId = rawBindings['cases.base'] || rawBindings['cases.list'] || rawBindings['cases.materials'] || rawBindings['cases.download'];
  const certId = rawBindings['certificates.query'] || rawBindings['certificates.original'] || rawBindings['certificates.thumbnail'];
  if (caseId && profiles.some(p => p.id === caseId && p.system === 'cases')) active.cases = caseId;
  if (certId && profiles.some(p => p.id === certId && p.system === 'certificates')) active.certificates = certId;
  return { version: 4, revision: randomUUID(), profiles, active, gateway: emptyGateway(), gatewayFeatures: ensureAllFeatures(), aiModels: [], activeModelId: '' };
}

function importLegacy(path: string): FileData {
  const profiles: Profile[] = [];
  const active: Partial<Record<ConnectionSystem, string>> = {};
  if (existsSync(path)) {
    let old: Connections;
    try {
      old = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw new AppError('CONNECTION_CONFIG', '旧连接配置无法读取，请检查本机配置文件', 503);
    }
    for (const system of ['cases', 'certificates'] as const) {
      if (!old[system]) continue;
      const id = 'imported-' + system;
      const entries = Object.values(old[system] as unknown as Record<string, { url?: string; headers?: Record<string, string> }>);
      let baseUrl = '';
      const headers: Record<string, string> = {};
      for (const ep of entries) {
        if (!baseUrl && ep?.url) baseUrl = extractOrigin(ep.url);
        if (ep?.headers) Object.assign(headers, filterNonSensitiveHeaders(ep.headers));
      }
      profiles.push(
        profileSchema.parse({
          id,
          name: system === 'cases' ? '办件资料示例（待配置）' : '证照资料示例（待配置）',
          system,
          environment: 'custom',
          enabled: false,
          importedExample: true,
          baseUrl,
          credentials: {},
          headers,
          purpose: system === 'certificates' ? defaultPurpose() : {},
          personalHolderType: '居民身份证',
          enterpriseHolderType: '',
          allCategories: null,
        }),
      );
      active[system] = id;
    }
  }
  return { version: 4, revision: randomUUID(), profiles, active, gateway: emptyGateway(), gatewayFeatures: ensureAllFeatures(), aiModels: [], activeModelId: '' };
}

export function createConnectionStore(
  path = process.env.ZHIBAN_ENVIRONMENTS || resolve(root, 'private/environments.json'),
  legacyPath = process.env.ZHIBAN_CONNECTIONS || resolve(root, 'private/connections.json'),
) {
  let needsPersist = false;
  let data: FileData;
  if (existsSync(path)) {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (raw.version === 2) {
      data = migrateV2ToV4(raw);
      needsPersist = true;
    } else if (raw.version === 3) {
      data = migrateV3ToV4(raw);
      needsPersist = true;
    } else {
      const parsed = fileSchema.parse(raw);
      data = { ...parsed, gatewayFeatures: ensureAllFeatures(parsed.gatewayFeatures) };
    }
  } else {
    data = importLegacy(legacyPath);
    needsPersist = true;
  }

  function persist(next: FileData) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temp = path + '.tmp';
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
    data = next;
  }
  if (needsPersist) persist(data);

  function publicProfile(profile: Profile): PublicConnection {
    return {
      id: profile.id,
      name: profile.name,
      system: profile.system,
      environment: profile.environment,
      enabled: profile.enabled,
      importedExample: profile.importedExample,
      baseUrl: profile.baseUrl,
      credentials: Object.fromEntries(credentialKeys(profile.system).map(key => [key, !!profile.credentials[key]])),
      headers: filterNonSensitiveHeaders(profile.headers),
      protectedHeaders: Object.keys(profile.headers).filter(name => sensitiveHeader.test(name)),
      purpose: { ...profile.purpose },
      personalHolderType: profile.personalHolderType,
      enterpriseHolderType: profile.enterpriseHolderType,
      allCategories: profile.allCategories,
    };
  }

  function publicGatewayEnv(env: GatewayEnvData): PublicGatewayEnv {
    return {
      baseUrl: env.baseUrl,
      headers: filterNonSensitiveHeaders(env.headers),
      protectedHeaders: Object.keys(env.headers).filter(name => sensitiveHeader.test(name)),
      signTime: env.signTime || '',
    };
  }

  function publicFeatureEnv(featureId: BirthFeatureId, env: GatewayFeatureEnvData): PublicGatewayFeatureEnv {
    const keys = featureCredentialKeys[featureId];
    const credentials = Object.fromEntries(keys.map(key => [key, !!env.credentials[key]]));
    const ready = featureRequiredKeys[featureId].every(key => !!env.credentials[key]);
    return {
      credentials,
      extraParams: env.extraParams.map(item => ({ ...item })),
      ready,
    };
  }

  function summary(): ConnectionSettings {
    const gatewayFeatures = Object.fromEntries(
      birthFeatureDefinitions.map(def => {
        const item = data.gatewayFeatures[def.id] || emptyFeature();
        const pub: PublicGatewayFeature = {
          id: def.id,
          activeEnv: item.activeEnv,
          envs: {
            test: publicFeatureEnv(def.id, item.envs.test),
            production: publicFeatureEnv(def.id, item.envs.production),
          },
        };
        return [def.id, pub];
      }),
    ) as Record<BirthFeatureId, PublicGatewayFeature>;
    return {
      revision: data.revision,
      profiles: data.profiles.map(publicProfile),
      active: { ...data.active },
      gateway: {
        test: publicGatewayEnv(data.gateway.test),
        production: publicGatewayEnv(data.gateway.production),
      },
      gatewayFeatures,
    };
  }

  function buildEndpoint(system: ConnectionSystem, key: string, profile: Profile | undefined): Endpoint {
    const systemLabel = system === 'cases' ? '办件库' : '证照库';
    const error = !profile
      ? `${systemLabel}尚未选择环境，请打开连接配置`
      : !profile.enabled
        ? `${systemLabel}的环境“${profile.name}”尚未启用，请填写服务地址和凭据`
        : undefined;
    const baseUrl = profile?.baseUrl || '';
    const authKey = system === 'cases' ? 'token' : 'login';
    const url = baseUrl ? baseUrl + systemPaths[system][key] : '';
    const authUrl = baseUrl ? baseUrl + systemPaths[system][authKey] : '';
    const fixedBody = system === 'certificates' ? { ...defaultPurpose(), ...profile?.purpose } : {};
    return {
      url,
      headers: { ...profile?.headers },
      fixedBody,
      interfaceName: endpointNames[key],
      environmentName: profile?.name,
      configurationError: error,
      authBinding: {
        id: profile?.id || system,
        endpoint: {
          url: authUrl,
          headers: { ...profile?.headers },
          fixedBody: {},
          body: { ...profile?.credentials },
          interfaceName: endpointNames[authKey],
          environmentName: profile?.name,
        },
      },
    };
  }

  function buildGatewayFeatureEndpoint(featureId: BirthFeatureId): Endpoint {
    const feature = data.gatewayFeatures[featureId] || emptyFeature();
    const env = feature.activeEnv;
    const envLabel = env === 'production' ? '正式' : '测试';
    const gw = data.gateway[env];
    const fEnv = feature.envs[env];
    const featureLabel = endpointNames[featureId] || featureId;
    const missing = featureRequiredKeys[featureId].filter(key => !fEnv.credentials[key]);
    let error: string | undefined;
    if (!gw.baseUrl) {
      error = `万达中台（${envLabel}环境）尚未配置域名，请打开连接配置`;
    } else if (missing.length > 0) {
      error = `${featureLabel}（${envLabel}环境）缺少必需配置项（${missing.join('、')}），请打开连接配置`;
    }
    return {
      url: gw.baseUrl ? gw.baseUrl + WANDA_GATEWAY_PATH : '',
      headers: { ...gw.headers },
      fixedBody: {},
      credentials: { ...fEnv.credentials, ...(gw.signTime ? { signTime: gw.signTime } : {}) },
      extraParams: fEnv.extraParams.map(item => ({ ...item })),
      interfaceName: featureLabel,
      environmentName: envLabel,
      configurationError: error,
    };
  }

  return {
    summary,
    save(input: ConnectionInput, id: string = randomUUID()) {
      const old = data.profiles.find(profile => profile.id === id);
      if (old && old.system !== input.system) {
        throw new AppError('SYSTEM_CHANGE', '已有环境不能更换所属系统，请新建环境');
      }
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const credentials: Record<string, string> = input.clearCredentials ? {} : { ...old?.credentials };
      for (const key of credentialKeys(input.system)) {
        if (input.credentials[key]?.length) credentials[key] = input.credentials[key];
      }
      const headers = mergeHeaders(old?.headers, input.headers);
      const purpose = input.system === 'certificates' ? { ...defaultPurpose(), ...old?.purpose, ...input.purpose } : {};
      if (input.enabled) {
        if (!baseUrl) throw new AppError('ENDPOINT_REQUIRED', '请填写服务地址（域名或 IP）');
        for (const key of credentialKeys(input.system)) {
          if (!credentials[key]) throw new AppError('CREDENTIAL_REQUIRED', `请填写真实的 ${key}`);
        }
      }
      const profile = profileSchema.parse({
        ...input,
        id,
        baseUrl,
        credentials,
        headers,
        purpose,
        importedExample: !!old?.importedExample && !input.enabled,
      });
      const profiles = old ? data.profiles.map(item => (item.id === id ? profile : item)) : [...data.profiles, profile];
      const active = { ...data.active };
      const currentActive = profiles.find(item => item.id === active[profile.system] && item.system === profile.system);
      if (profile.enabled && (!currentActive || !currentActive.enabled)) {
        active[profile.system] = profile.id;
      }
      persist({ ...data, version: 4, revision: randomUUID(), profiles, active });
      return summary();
    },
    remove(id: string) {
      const target = data.profiles.find(profile => profile.id === id);
      if (target && data.active[target.system] === id) {
        throw new AppError('CONNECTION_IN_USE', '此环境正在使用中，请先切换当前环境后再删除', 409);
      }
      persist({ ...data, revision: randomUUID(), profiles: data.profiles.filter(profile => profile.id !== id) });
      return summary();
    },
    setActive(system: ConnectionSystem, profileId: string) {
      if (profileId && !data.profiles.some(item => item.id === profileId && item.system === system)) {
        throw new AppError('BINDING_INVALID', '所选环境不属于该系统');
      }
      const active = { ...data.active };
      if (profileId) active[system] = profileId;
      else delete active[system];
      persist({ ...data, revision: randomUUID(), active });
      return summary();
    },
    saveGateway(input: WandaGatewayInput) {
      const nextGateway: FileData['gateway'] = {
        test: {
          baseUrl: normalizeBaseUrl(input.test.baseUrl),
          headers: mergeHeaders(data.gateway.test.headers, input.test.headers),
          signTime: input.test.signTime?.trim() || '',
        },
        production: {
          baseUrl: normalizeBaseUrl(input.production.baseUrl),
          headers: mergeHeaders(data.gateway.production.headers, input.production.headers),
          signTime: input.production.signTime?.trim() || '',
        },
      };
      persist({ ...data, revision: randomUUID(), gateway: nextGateway });
      return summary();
    },
    saveGatewayFeature(featureId: string, input: GatewayFeatureInput) {
      if (!validFeatureIds.has(featureId)) throw new AppError('NOT_FOUND', '未找到该功能模块配置', 404);
      const id = featureId as BirthFeatureId;
      const old = data.gatewayFeatures[id] || emptyFeature();
      const allowedKeys = featureCredentialKeys[id];
      const nextEnvs = { test: old.envs.test, production: old.envs.production };
      for (const env of ['test', 'production'] as const) {
        const envInput = input.envs[env];
        const prevCreds = envInput.clearCredentials ? {} : { ...old.envs[env].credentials };
        for (const key of allowedKeys) {
          const val = envInput.credentials[key];
          if (val?.length) prevCreds[key] = val;
        }
        if (prevCreds.gatewayKey) {
          const len = Buffer.byteLength(prevCreds.gatewayKey, 'utf8');
          if (![16, 24, 32].includes(len)) {
            throw new AppError('CREDENTIAL_REQUIRED', `${env === 'production' ? '正式' : '测试'}环境的加密密钥（appkey）长度须为 16、24 或 32 字节`);
          }
        }
        if (prevCreds.encSecret) {
          const len = Buffer.byteLength(prevCreds.encSecret, 'utf8');
          if (len !== 16) {
            throw new AppError('CREDENTIAL_REQUIRED', `${env === 'production' ? '正式' : '测试'}环境的 SM4 加密密钥（encSecret）长度须为 16 字节`);
          }
        }
        const extraParams = (envInput.extraParams || [])
          .map(item => ({ key: item.key.trim(), value: String(item.value ?? ''), location: item.location || ('form' as const) }))
          .filter(item => !!item.key);
        nextEnvs[env] = { credentials: prevCreds, extraParams };
      }
      persist({
        ...data,
        revision: randomUUID(),
        gatewayFeatures: {
          ...data.gatewayFeatures,
          [id]: { ...old, envs: nextEnvs },
        },
      });
      return summary();
    },
    setGatewayFeatureEnv(featureId: string, env: GatewayEnv) {
      if (!validFeatureIds.has(featureId)) throw new AppError('NOT_FOUND', '未找到该功能模块配置', 404);
      const old = data.gatewayFeatures[featureId] || emptyFeature();
      persist({
        ...data,
        revision: randomUUID(),
        gatewayFeatures: {
          ...data.gatewayFeatures,
          [featureId]: { ...old, activeEnv: env },
        },
      });
      return summary();
    },
    aiModelSummary(): AiModelSettings {
      const models: PublicAiModel[] = data.aiModels.map(m => ({
        id: m.id,
        name: m.name,
        baseUrl: m.baseUrl,
        model: m.model,
        hasApiKey: !!m.apiKey,
        temperature: m.temperature,
      }));
      return { models, activeModelId: data.activeModelId };
    },
    saveAiModel(input: AiModelInput, id: string = randomUUID()): AiModelSettings {
      const old = data.aiModels.find(m => m.id === id);
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      if (!baseUrl) throw new AppError('ENDPOINT_URL', '请填写完整的模型 Base URL');
      const apiKey = input.clearApiKey ? '' : input.apiKey?.length ? input.apiKey : old?.apiKey || '';
      const nextModel = aiModelSchema.parse({
        id,
        name: input.name,
        baseUrl,
        model: input.model,
        apiKey,
        temperature: input.temperature ?? 0.1,
      });
      const aiModels = old ? data.aiModels.map(m => (m.id === id ? nextModel : m)) : [...data.aiModels, nextModel];
      const activeModelId = data.activeModelId && aiModels.some(m => m.id === data.activeModelId) ? data.activeModelId : nextModel.id;
      persist({ ...data, revision: randomUUID(), aiModels, activeModelId });
      return this.aiModelSummary();
    },
    removeAiModel(id: string): AiModelSettings {
      const aiModels = data.aiModels.filter(m => m.id !== id);
      const activeModelId = data.activeModelId === id ? aiModels[0]?.id || '' : data.activeModelId;
      persist({ ...data, revision: randomUUID(), aiModels, activeModelId });
      return this.aiModelSummary();
    },
    setActiveAiModel(id: string): AiModelSettings {
      if (id && !data.aiModels.some(m => m.id === id)) throw new AppError('NOT_FOUND', '未找到该模型配置', 404);
      persist({ ...data, revision: randomUUID(), activeModelId: id });
      return this.aiModelSummary();
    },
    resolveAiModel(id?: string): AiModelProfile {
      const targetId = id || data.activeModelId;
      const found = data.aiModels.find(m => m.id === targetId) || data.aiModels[0];
      if (!found) throw new AppError('AI_MODEL_REQUIRED', '尚未配置 AI 模型，请先打开「工作台配置 → 模型配置」添加模型', 409);
      return { ...found };
    },
    resolveGatewayEnv(env: GatewayEnv): { baseUrl: string; headers: Record<string, string>; signTime: string } {
      const target = data.gateway[env] || { baseUrl: '', headers: {}, signTime: '' };
      return { baseUrl: target.baseUrl || '', headers: { ...(target.headers || {}) }, signTime: target.signTime || '' };
    },
    resolve(): RuntimeConnections {
      const caseProfile = data.profiles.find(p => p.id === data.active.cases && p.system === 'cases');
      const certProfile = data.profiles.find(p => p.id === data.active.certificates && p.system === 'certificates');
      const base = buildEndpoint('cases', 'base', caseProfile);
      const query = buildEndpoint('certificates', 'query', certProfile);
      return {
        cases: {
          token: base.authBinding!.endpoint,
          base,
          materials: buildEndpoint('cases', 'materials', caseProfile),
          list: buildEndpoint('cases', 'list', caseProfile),
          download: buildEndpoint('cases', 'download', caseProfile),
        },
        certificates: {
          login: query.authBinding!.endpoint,
          query,
          original: buildEndpoint('certificates', 'original', certProfile),
          thumbnail: buildEndpoint('certificates', 'thumbnail', certProfile),
          personalHolderType: certProfile?.personalHolderType || '居民身份证',
          enterpriseHolderType: certProfile?.enterpriseHolderType || null,
          allCategories: certProfile?.allCategories || null,
        },
        birth: {
          hukou: buildGatewayFeatureEndpoint('hukou'),
          person: buildGatewayFeatureEndpoint('person'),
          marriage: buildGatewayFeatureEndpoint('marriage'),
          delivery: buildGatewayFeatureEndpoint('delivery'),
        },
      };
    },
  };
}

export type ConnectionStore = ReturnType<typeof createConnectionStore>;

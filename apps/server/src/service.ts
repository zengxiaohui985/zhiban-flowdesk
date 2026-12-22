import { createCipheriv, createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { caseRecordSchema, materialSchema, bookDataSchema, certificateSchema, recordSchema, hukouRecordSchema } from '@zhiban/contracts';
import type {
  BirthCompareAppliesInput,
  BirthCompareApplyItem,
  BirthCompareCaseResult,
  BirthCompareFetchInput,
  BirthMaterialDownloadInput,
  BirthMockCompleteInput,
  BirthMockCompleteResult,
  BookInput,
  CertInput,
  CaseResult,
  Certificate,
  DataRecord,
  DeliveryInput,
  DeliveryResult,
  HukouInput,
  HukouRecord,
  HukouCategory,
  HukouResult,
  LoginTokenInput,
  LoginTokenResult,
  MarriageInput,
  MarriageResult,
  PersonInput,
  PersonResult,
} from '@zhiban/contracts';
import type { RuntimeConnections, Endpoint, AuthEndpoint } from './config.ts';
import { AppError, resource } from './errors.ts';
import { post, bytes, jsonResponse, fileResponse } from './transport.ts';
import type { Fetcher } from './transport.ts';
import { sampleService } from './samples.ts';

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError('RESPONSE_SCHEMA', '外部服务返回的数据结构不符合预期', 502);
  return result.data;
}
function businessObject(value: unknown) {
  const data = parse(recordSchema, value);
  if (data.isSuccess === false || data.success === false || data.error || data.errorMsg || data.errorMessage) throw new AppError('BUSINESS_FAILED', '外部服务未能完成本次查询', 502);
  return data;
}
function envelope<T>(schema: z.ZodType<T>, value: unknown) {
  const data = businessObject(value);
  if (data.isSuccess !== true || data.code !== '200') throw new AppError('BUSINESS_FAILED', '外部服务未能完成本次查询', 502);
  return parse(schema, data.data);
}
export function classifyHukouRecord(record: HukouRecord): { category: HukouCategory; label: string } {
  if (record.sfsh === '是' && record.sfbzyssl === '是') return { category: 'shanghai_family', label: '上海家庭户' };
  if (record.sfsh === '是' && record.sfbzyssl === '否') return { category: 'shanghai_collective', label: '上海集体户' };
  return { category: 'other', label: '其他状态（请核对字段）' };
}
export function computeGatewaySignature(appid: string, apiname: string, keyStr: string, signTime?: string) {
  const key = Buffer.from(keyStr, 'utf8');
  const algo = key.length === 16 ? 'aes-128-ecb' : key.length === 24 ? 'aes-192-ecb' : key.length === 32 ? 'aes-256-ecb' : null;
  if (!algo) throw new AppError('CONNECTION_REQUIRED', '网关自动签名密钥长度须为 16、24 或 32 字节', 400);
  const effectiveTime = signTime && signTime.trim() ? signTime.trim() : String(Math.floor(Date.now() / 1000));
  const cipher = createCipheriv(algo, key, null);
  return Buffer.concat([cipher.update(appid + apiname + effectiveTime, 'utf8'), cipher.final()]).toString('base64');
}
export function sha1Hex(text: string) {
  return createHash('sha1').update(text, 'utf8').digest('hex');
}
export function sha256Hex(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
export function sm4EncryptBase64(plain: string, keyStr: string) {
  const key = Buffer.from(keyStr, 'utf8');
  if (key.length !== 16) throw new AppError('CONNECTION_REQUIRED', 'SM4 加密密钥长度须为 16 字节', 400);
  const cipher = createCipheriv('sm4-ecb', key, null);
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}
function prepareGatewayRequest(endpoint: Endpoint) {
  const creds = endpoint.credentials || {};
  const appid = creds.appid || '';
  const apiid = creds.apiid || creds.apiname || '';
  const headerSignature = computeGatewaySignature(appid, apiid, creds.gatewayKey || '', creds.signTime);
  const targetUrl = new URL(endpoint.url);
  const headers: Record<string, string> = { ...endpoint.headers };
  const extraBody: Record<string, string> = {};
  for (const item of endpoint.extraParams || []) {
    const key = item.key.trim();
    if (!key) continue;
    if (item.location === 'query') targetUrl.searchParams.set(key, item.value);
    else if (item.location === 'header') headers[key] = item.value;
    else extraBody[key] = item.value;
  }
  headers.appid = appid;
  headers.apiname = apiid;
  headers.signature = headerSignature;
  return { creds, requestEndpoint: { ...endpoint, url: targetUrl.toString(), headers }, extraBody };
}
async function inContext<T>(endpoint: Endpoint, action: () => Promise<T>) {
  try { return await action(); }
  catch (error) {
    if (!(error instanceof AppError) || error.contextual || error.code.startsWith('UPSTREAM_') || error.code === 'CONNECTION_REQUIRED') throw error;
    const wrapped = new AppError(error.code, `${endpoint.interfaceName || '外部接口'}${endpoint.environmentName ? `（${endpoint.environmentName}）` : ''}：${error.message}`, error.status);
    wrapped.contextual = true; throw wrapped;
  }
}
type Session = { config?: RuntimeConnections['certificates']; logins: Map<string, Promise<string>>; certUuids: Set<string>; expiresAt: number };
export function createService(mode: 'sample' | 'live', config?: RuntimeConnections | (() => RuntimeConnections), fetcher: Fetcher = fetch) {
  const queries = new Map<string, Session>();
  const connections = () => { if (!config) throw new AppError('CONNECTION_CONFIG', '本机接口配置未准备好，请打开连接配置', 503); return typeof config === 'function' ? config() : config; };
  function configured(endpoint: Endpoint) { if (endpoint.configurationError) throw new AppError('CONNECTION_REQUIRED', endpoint.configurationError, 409); }
  async function token(signal?: AbortSignal, business?: Endpoint, cache?: Map<string, Promise<string>>) {
    if (business) configured(business);
    const endpoint = business?.authBinding?.endpoint || connections().cases.token;
    const key = business?.authBinding?.id || 'legacy';
    if (cache?.has(key)) return cache.get(key)!;
    const promise = inContext({ ...endpoint, interfaceName: (endpoint as Endpoint).interfaceName || '获取办件 Token' }, async () => { const value = businessObject(await jsonResponse(await post(endpoint, endpoint.body, signal, fetcher, true))); return parse(z.string().min(1), value.access_token); });
    cache?.set(key, promise); return promise;
  }
  async function login(endpoint: AuthEndpoint, signal?: AbortSignal) {
    return inContext({ ...endpoint, interfaceName: (endpoint as Endpoint).interfaceName || '获取证照会话' }, async () => { const value = businessObject(await jsonResponse(await post(endpoint, endpoint.body, signal, fetcher))); return parse(z.string().min(1), value.sessionId); });
  }
  async function sessionLogin(context: Session, endpoint: Endpoint, signal?: AbortSignal) {
    configured(endpoint);
    const key = endpoint.authBinding?.id || 'legacy';
    if (!context.logins.has(key)) context.logins.set(key, login(endpoint.authBinding?.endpoint || context.config!.login, signal));
    return context.logins.get(key)!;
  }
  function session(queryId: string, certUuid: string) {
    const item = queries.get(queryId);
    if (!item || item.expiresAt < Date.now()) { queries.delete(queryId); throw new AppError('QUERY_EXPIRED', '本次查询已过期，请重新查询证照', 409); }
    if (!item.certUuids.has(certUuid)) throw new AppError('CERT_NOT_IN_QUERY', '所选证照不属于本次查询', 400);
    return item;
  }
  return {
    async caseRecords(applyNo: string, signal?: AbortSignal) {
      if (mode === 'sample') { const result = await sampleService.caseQuery(applyNo); return result.records.status === 'ready' ? result.records.data : []; }
      const cfg = connections().cases, accessToken = await token(signal, cfg.base);
      return inContext(cfg.base, async () => envelope(caseRecordSchema.array(), await jsonResponse(await post(cfg.base, { accessToken, applyNo }, signal, fetcher))));
    },
    async caseMaterials(applyNo: string, signal?: AbortSignal) {
      if (mode === 'sample') { const result = await sampleService.caseQuery(applyNo); return result.materials.status === 'ready' ? result.materials.data : []; }
      const cfg = connections().cases, accessToken = await token(signal, cfg.materials);
      return inContext(cfg.materials, async () => envelope(materialSchema.array(), await jsonResponse(await post(cfg.materials, { accessToken, applyNo }, signal, fetcher))));
    },
    async caseQuery(applyNo: string, signal?: AbortSignal): Promise<CaseResult> {
      if (mode === 'sample') return sampleService.caseQuery(applyNo);
      const cfg = connections().cases, tokens = new Map<string, Promise<string>>();
      const records = await resource(inContext(cfg.base, () => token(signal, cfg.base, tokens).then(accessToken => post(cfg.base, { accessToken, applyNo }, signal, fetcher)).then(jsonResponse).then(value => envelope(caseRecordSchema.array(), value))));
      const mainRecord = records.status === 'ready' ? (records.data.find(r => r.applyNo === applyNo) || records.data[0]) : undefined;
      const isJoint = mainRecord
        ? (mainRecord.type === '综合' ? true : mainRecord.type === '单部门' ? false : (/^L/i.test(mainRecord.applyNo) || (records.status === 'ready' && records.data.length > 1)))
        : /^L/i.test(applyNo.trim());
      const materials = isJoint
        ? { status: 'ready' as const, data: [] }
        : await resource(inContext(cfg.materials, () => token(signal, cfg.materials, tokens).then(accessToken => post(cfg.materials, { accessToken, applyNo }, signal, fetcher)).then(jsonResponse).then(value => envelope(materialSchema.array(), value))));
      return { applyNo, records, materials };
    },
    async book(input: BookInput, signal?: AbortSignal) {
      if (mode === 'sample') return sampleService.book(input);
      const cfg = connections().cases, accessToken = await token(signal, cfg.list);
      return inContext(cfg.list, async () => envelope(bookDataSchema, await jsonResponse(await post(cfg.list, { ...input, accessToken }, signal, fetcher))));
    },
    async certificates(input: CertInput, signal?: AbortSignal) {
      let records: Certificate[], sessionId: string | undefined, cfg: RuntimeConnections['certificates'] | undefined;
      if (mode === 'sample') records = await sampleService.certificates(input);
      else {
        cfg = connections().certificates;
        configured(cfg.query);
        const holderType = input.holderKind === 'person' ? cfg.personalHolderType : cfg.enterpriseHolderType;
        if (!holderType) throw new AppError('HOLDER_TYPE_PENDING', '企业证照查询的主体类型尚未配置');
        if (!input.catMainCode && !cfg.allCategories) throw new AppError('ALL_CATEGORIES_PENDING', '全部证照查询规则尚待确认，请先选择证照类型');
        sessionId = await login(cfg.query.authBinding?.endpoint || cfg.login, signal);
        const body: Record<string, unknown> = { ...cfg.query.fixedBody, holderType, holderCode: input.holderCode, sessionId };
        if (input.catMainCode || cfg.allCategories === 'empty') body.catMainCode = input.catMainCode || '';
        records = await inContext(cfg.query, async () => parse(certificateSchema.array(), await jsonResponse(await post(cfg!.query, body, signal, fetcher))));
      }
      for (const [key, value] of queries) if (value.expiresAt < Date.now()) queries.delete(key);
      if (queries.size >= 100) queries.delete(queries.keys().next().value!);
      const queryId = randomUUID(); queries.set(queryId, { config: cfg, logins: new Map(sessionId ? [[cfg?.query.authBinding?.id || 'legacy', Promise.resolve(sessionId)]] : []), certUuids: new Set(records.map(record => record.certUuid)), expiresAt: Date.now() + 15 * 60_000 });
      return { queryId, certificates: records };
    },
    async original(queryId: string, certUuid: string, signal?: AbortSignal) {
      const context = session(queryId, certUuid);
      if (mode === 'sample') return sampleService.original(certUuid);
      const cfg = context.config!, sessionId = await sessionLogin(context, cfg.original, signal);
      const result = await inContext(cfg.original, async () => businessObject(await jsonResponse(await post(cfg.original, { ...cfg.original.fixedBody, sessionId, certUuid }, signal, fetcher))));
      if (!Object.keys(result).length) throw new AppError('RESPONSE_SCHEMA', '外部服务未返回照面信息', 502);
      return result;
    },
    async thumbnail(queryId: string, certUuid: string, signal?: AbortSignal) {
      const context = session(queryId, certUuid);
      if (mode === 'sample') return sampleService.thumbnail();
      const cfg = context.config!, sessionId = await sessionLogin(context, cfg.thumbnail, signal);
      return inContext(cfg.thumbnail, async () => fileResponse(await post(cfg.thumbnail, { ...cfg.thumbnail.fixedBody, sessionId, certUuid }, signal, fetcher)));
    },
    async materialFile(stuffId: string, signal?: AbortSignal) {
      if (mode === 'sample') return sampleService.materialFile();
      const cfg = connections().cases, accessToken = await token(signal, cfg.download);
      return inContext(cfg.download, async () => fileResponse(await post(cfg.download, { accessToken, stuffId }, signal, fetcher)));
    },
    async hukouVerify(input: HukouInput, signal?: AbortSignal): Promise<HukouResult> {
      if (mode === 'sample') throw new AppError('SAMPLE_UNAVAILABLE', '当前案例模式未包含户籍核验样例，请使用真实接口模式', 404);
      const endpoint = connections().birth?.hukou;
      if (!endpoint) throw new AppError('CONNECTION_REQUIRED', '户籍核验尚未配置环境，请打开连接配置', 409);
      configured(endpoint);
      const { creds, requestEndpoint, extraBody } = prepareGatewayRequest(endpoint);
      const formBody: Record<string, string> = { ...extraBody };
      if (creds.appkey) formBody.appkey = creds.appkey;
      if (creds.serviceCode) formBody.serviceCode = creds.serviceCode;
      if (creds.appSecret && formBody.appkey) {
        const ts = String(Date.now());
        formBody.timestamp = ts;
        formBody.signature = sha1Hex(formBody.appkey + creds.appSecret + ts);
      }
      formBody.xm = input.xm;
      formBody.zjhm = input.zjhm;
      const raw = await inContext(endpoint, async () => {
        const value = parse(recordSchema, await jsonResponse(await post(requestEndpoint, formBody, signal, fetcher, 'multipart')));
        if (String(value.code) !== '0') throw new AppError('BUSINESS_FAILED', '外部服务未能完成本次户籍核验', 502);
        if (value.data === null || value.data === undefined) return [] as HukouRecord[];
        return parse(hukouRecordSchema.array(), value.data);
      });
      if (!raw.length) {
        return { xm: input.xm, zjhm: input.zjhm, category: 'non_shanghai', label: '非上海户籍', items: [] };
      }
      const items = raw.map(record => ({ ...classifyHukouRecord(record), record }));
      return { xm: input.xm, zjhm: input.zjhm, category: items[0].category, label: items[0].label, items };
    },
    async personBasic(input: PersonInput, signal?: AbortSignal): Promise<PersonResult> {
      if (mode === 'sample') throw new AppError('SAMPLE_UNAVAILABLE', '当前案例模式未包含人员基本信息样例，请使用真实接口模式', 404);
      const endpoint = connections().birth?.person;
      if (!endpoint) throw new AppError('CONNECTION_REQUIRED', '人员基本信息尚未配置环境，请打开连接配置', 409);
      configured(endpoint);
      const { requestEndpoint, extraBody } = prepareGatewayRequest(endpoint);
      const payload = { ...extraBody, idCard: input.idCard, name: input.name };
      const data = await inContext(endpoint, async () => {
        const value = parse(recordSchema, await jsonResponse(await post(requestEndpoint, payload, signal, fetcher, 'json')));
        if (value.data === null || value.data === undefined) return null;
        if (typeof value.data === 'object' && !Array.isArray(value.data)) return value.data as DataRecord;
        throw new AppError('RESPONSE_SCHEMA', '外部服务返回的数据结构不符合预期', 502);
      });
      const hasData = !!data && Object.keys(data).length > 0;
      return { name: input.name, idCard: input.idCard, found: hasData, data: hasData ? data : null };
    },
    async marriageVerify(input: MarriageInput, signal?: AbortSignal): Promise<MarriageResult> {
      if (mode === 'sample') throw new AppError('SAMPLE_UNAVAILABLE', '当前案例模式未包含婚姻核验样例，请使用真实接口模式', 404);
      const endpoint = connections().birth?.marriage;
      if (!endpoint) throw new AppError('CONNECTION_REQUIRED', '婚姻核验尚未配置环境，请打开连接配置', 409);
      configured(endpoint);
      const { creds, requestEndpoint, extraBody } = prepareGatewayRequest(endpoint);
      const timestamp = String(Date.now());
      const appkey = creds.appkey || extraBody.appkey || '';
      const serviceCode = creds.serviceCode || extraBody.serviceCode || '';
      const appSecret = creds.appSecret || '';
      const encSecret = creds.encSecret || '';
      const formBody: Record<string, string> = {
        ...extraBody,
        appkey,
        serviceCode,
        timestamp,
        signature: sha1Hex(appkey + appSecret + timestamp),
        NFXM: input.manName,
        NFZJHM: sm4EncryptBase64(input.manCardId, encSecret),
        NFZJLX: '10',
        NVXM: input.womanName,
        NVZJHM: sm4EncryptBase64(input.womanCardId, encSecret),
        NVZJLX: '10',
        HYZKLX: '20',
      };
      const responseObj = await inContext(endpoint, async () => {
        const value = parse(recordSchema, await jsonResponse(await post(requestEndpoint, formBody, signal, fetcher, 'multipart')));
        if (String(value.code) !== '0') throw new AppError('BUSINESS_FAILED', '外部服务未能完成本次婚姻核验', 502);
        return value;
      });
      const data = responseObj.data && typeof responseObj.data === 'object' && !Array.isArray(responseObj.data)
        ? (responseObj.data as DataRecord)
        : null;
      const matched = !!data && String(data.hyzkhdjgbm) === '11';
      const rawTime = typeof data?.hyzkbgsj === 'string' ? data.hyzkbgsj.trim() : '';
      const marriageDate = matched && rawTime.length >= 10 ? `${rawTime.slice(0, 10)} 00:00:00` : rawTime || null;
      return {
        manName: input.manName,
        womanName: input.womanName,
        matched,
        label: matched ? '上海婚姻登记核验通过' : '未匹配到上海民政婚姻登记信息',
        marriageDate: matched ? marriageDate : null,
        data,
      };
    },
    async deliveryQuery(input: DeliveryInput, signal?: AbortSignal): Promise<DeliveryResult> {
      if (mode === 'sample') throw new AppError('SAMPLE_UNAVAILABLE', '当前案例模式未包含分娩信息样例，请使用真实接口模式', 404);
      const endpoint = connections().birth?.delivery;
      if (!endpoint) throw new AppError('CONNECTION_REQUIRED', '分娩信息尚未配置环境，请打开连接配置', 409);
      configured(endpoint);
      const { creds, requestEndpoint, extraBody } = prepareGatewayRequest(endpoint);
      const sk = creds.sk || '';
      const payloadObj: Record<string, string> = {
        ...extraBody,
        cxjg: creds.cxjg || '',
        cxgh: creds.cxgh || '',
        zjlx: '01',
        zjhm: input.zjhm,
        sk,
      };
      const requestBody = JSON.stringify(payloadObj);
      const timestamp = String(Date.now());
      const signVerify = sha256Hex(`body=${requestBody}&sk=${sk}&timeStamp=${timestamp}`);
      const signedEndpoint: Endpoint = {
        ...requestEndpoint,
        headers: {
          ...requestEndpoint.headers,
          signVerify,
          timeStamp: timestamp,
        },
      };
      const records = await inContext(endpoint, async () => {
        const value = parse(recordSchema, await jsonResponse(await post(signedEndpoint, requestBody, signal, fetcher, 'json')));
        if (String(value.zt) !== '0') throw new AppError('BUSINESS_FAILED', '外部服务未能完成本次分娩信息查询', 502);
        if (value.jbxxObj === null || value.jbxxObj === undefined) return [] as DataRecord[];
        return parse(recordSchema.array(), value.jbxxObj);
      });
      return { zjhm: input.zjhm, xm: input.xm, records };
    },
    async loginToken(input: LoginTokenInput, signal?: AbortSignal): Promise<LoginTokenResult> {
      const targetOrigin = input.env === 'production' ? 'https://zwdt.sh.gov.cn' : 'https://zwdtyjschange.sh.gov.cn';
      const authUrl = `https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(input.userId)}`;
      let response: Response;
      try {
        response = await fetcher(authUrl, {
          method: 'GET',
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
          redirect: 'error',
        });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        const reason = code === 'ENOTFOUND' ? '域名无法解析，请检查网络' : code === 'ECONNREFUSED' ? '连接被拒绝' : '连接失败或超时，请检查网络及 VPN';
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `获取登录 Token：${reason}${code ? `（${code}）` : ''}`, 502);
      }
      if (!response.ok) {
        throw new AppError('UPSTREAM_HTTP', `获取登录 Token 失败：HTTP ${response.status}`, 502);
      }
      const token = new TextDecoder().decode(await bytes(response, 64 * 1024)).trim();
      if (!token || token.startsWith('<')) {
        throw new AppError('RESPONSE_FORMAT', '授权接口未返回有效的 access_token', 502);
      }
      const rawTargetUrl = input.targetUrl?.trim() || undefined;
      let callbackUrl = rawTargetUrl;
      if (rawTargetUrl) {
        try {
          const parsed = new URL(rawTargetUrl);
          if (/^\/(smzy|qykj)(\/|$)/.test(parsed.pathname)) {
            parsed.pathname = parsed.pathname.replace(/^\/(smzy|qykj)(?=\/|$)/, `/${input.userType}`);
            callbackUrl = parsed.toString();
          }
        } catch {
          callbackUrl = rawTargetUrl;
        }
      }
      const loginUrl = `${targetOrigin}/${input.userType}/shspace/loginsso/in?access_token=${encodeURIComponent(token)}${callbackUrl ? `&callback=${encodeURIComponent(callbackUrl)}` : ''}`;
      return { env: input.env, targetOrigin, userId: input.userId, userType: input.userType, token, loginUrl, ...(callbackUrl ? { callbackUrl } : {}) };
    },
    async birthCompareApplies(input: BirthCompareAppliesInput, signal?: AbortSignal): Promise<BirthCompareApplyItem[]> {
      if (mode === 'sample') return [];
      const targetOrigin = input.env === 'production' ? 'https://zwdt.sh.gov.cn' : 'https://zwdtyjschange.sh.gov.cn';
      const envLabel = input.env === 'production' ? '正式' : '测试';
      const timeoutSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000));

      const authUrl = `https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(input.userId)}`;
      let authRes: Response;
      try {
        authRes = await fetcher(authUrl, { method: 'GET', signal: timeoutSignal(), redirect: 'manual' });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `获取登录 Token 失败${code ? `（${code}）` : ''}，请检查网络及 VPN`, 502);
      }
      if (!authRes.ok) throw new AppError('UPSTREAM_HTTP', `获取登录 Token 失败：HTTP ${authRes.status}`, 502);
      const token = new TextDecoder().decode(await bytes(authRes, 64 * 1024)).trim();
      if (!token || token.startsWith('<')) throw new AppError('RESPONSE_FORMAT', '授权接口未返回有效的 access_token', 502);

      const cookieJar = new Map<string, { name: string; value: string }>();
      const collectCookies = (res: Response) => {
        const rawList = typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : []);
        for (const item of rawList) {
          const parts = item.split(';').map(p => p.trim());
          const pair = parts[0];
          const eq = pair?.indexOf('=');
          if (!pair || !eq || eq <= 0) continue;
          const name = pair.slice(0, eq).trim();
          const value = pair.slice(eq + 1).trim();
          const pathAttr = parts.find(p => /^path=/i.test(p))?.slice(5) || '/';
          cookieJar.set(`${name}@${pathAttr}`, { name, value });
        }
      };
      const cookieHeader = () => [...cookieJar.values()].map(c => `${c.name}=${c.value}`).join('; ');

      let ssoUrl = `${targetOrigin}/smzy/shspace/loginsso/in?access_token=${encodeURIComponent(token)}`;
      for (let hop = 0; hop < 5; hop++) {
        let ssoRes: Response;
        try {
          const headers: Record<string, string> = { Accept: '*/*' };
          const ck = cookieHeader();
          if (ck) headers.Cookie = ck;
          ssoRes = await fetcher(ssoUrl, { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
        } catch (error) {
          const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
          const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
          throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `SSO 登录（${envLabel}）失败${code ? `（${code}）` : ''}`, 502);
        }
        collectCookies(ssoRes);
        const location = ssoRes.headers.get('location');
        if (ssoRes.status >= 300 && ssoRes.status < 400 && location) {
          const next = new URL(location, ssoUrl);
          if (next.origin !== targetOrigin) break;
          ssoUrl = next.toString();
          continue;
        }
        break;
      }

      const headers: Record<string, string> = { Accept: '*/*' };
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;

      const endpoints = [
        `${targetOrigin}/smzy/onething-born-sh/api/v1/born/mother/applies/mine?pageNo=1&pageSize=999`,
        `${targetOrigin}/smzy/onething-born-sh/api/v1/born/mother/applies/pending-father-sign?pageNo=1&pageSize=999`,
      ];

      const results = await Promise.allSettled(
        endpoints.map(async url => {
          const res = await fetcher(url, { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
          if (res.status >= 300 && res.status < 400) {
            throw new AppError('UPSTREAM_AUTH', `获取办件列表（${envLabel}）被重定向（HTTP ${res.status}）`, 502);
          }
          if (!res.ok) throw new AppError('UPSTREAM_HTTP', `获取办件列表（${envLabel}）失败：HTTP ${res.status}`, 502);
          const raw = parse(recordSchema, await jsonResponse(res));
          if (Number(raw.errorCode) !== 0 && raw.result !== 0) {
            throw new AppError('BUSINESS_FAILED', String(raw.errMsg || raw.message || '获取办件列表失败'), 502);
          }
          const dataObj = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? (raw.data as Record<string, unknown>) : null;
          const recs = Array.isArray(dataObj?.records) ? dataObj.records : [];
          return recs
            .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).applyNo === 'string')
            .map(item => ({
              applyNo: String(item.applyNo).trim(),
              ...(typeof item.insertTime === 'string' && item.insertTime.trim() ? { insertTime: item.insertTime.trim() } : {}),
            }))
            .filter(item => !!item.applyNo);
        }),
      );

      const merged = new Map<string, BirthCompareApplyItem>();
      let anySuccess = false;
      let firstErr: unknown = null;
      for (const r of results) {
        if (r.status === 'fulfilled') {
          anySuccess = true;
          for (const item of r.value) {
            const prev = merged.get(item.applyNo);
            if (!prev || ((item.insertTime || '') > (prev.insertTime || ''))) {
              merged.set(item.applyNo, item);
            }
          }
        } else if (!firstErr) {
          firstErr = r.reason;
        }
      }
      if (!anySuccess && firstErr) throw firstErr;
      return [...merged.values()].sort((a, b) => (b.insertTime || '').localeCompare(a.insertTime || ''));
    },
    async birthCompareCase(input: BirthCompareFetchInput, signal?: AbortSignal): Promise<BirthCompareCaseResult> {
      const targetOrigin = input.env === 'production' ? 'https://zwdt.sh.gov.cn' : 'https://zwdtyjschange.sh.gov.cn';
      const envLabel = input.env === 'production' ? '正式' : '测试';
      const timeoutSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000));

      // 1. 获取登录 access_token
      const authUrl = `https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(input.userId)}`;
      let authRes: Response;
      try {
        authRes = await fetcher(authUrl, { method: 'GET', signal: timeoutSignal(), redirect: 'manual' });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        console.log(`[birth-compare] step1 authorize network error code=${code || 'unknown'}`);
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `步骤1 获取登录 Token 失败${code ? `（${code}）` : ''}，请检查网络及 VPN`, 502);
      }
      console.log(`[birth-compare] step1 authorize status=${authRes.status} location=${authRes.headers.get('location') ? new URL(authRes.headers.get('location')!, authUrl).pathname : 'none'}`);
      if (!authRes.ok) throw new AppError('UPSTREAM_HTTP', `步骤1 获取登录 Token 失败：HTTP ${authRes.status}`, 502);
      const token = new TextDecoder().decode(await bytes(authRes, 64 * 1024)).trim();
      console.log(`[birth-compare] step1 tokenLen=${token.length}`);
      if (!token || token.startsWith('<')) throw new AppError('RESPONSE_FORMAT', '步骤1 授权接口未返回有效的 access_token', 502);

      // 2. SSO 登录并收集全部 Cookie（按 name@path 保留多路径同名 SESSION）
      const cookieJar = new Map<string, { name: string; value: string }>();
      const collectCookies = (res: Response) => {
        const rawList = typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : []);
        const names: string[] = [];
        for (const item of rawList) {
          const parts = item.split(';').map(p => p.trim());
          const pair = parts[0];
          const eq = pair?.indexOf('=');
          if (!pair || !eq || eq <= 0) continue;
          const name = pair.slice(0, eq).trim();
          const value = pair.slice(eq + 1).trim();
          const pathAttr = parts.find(p => /^path=/i.test(p))?.slice(5) || '/';
          cookieJar.set(`${name}@${pathAttr}`, { name, value });
          names.push(`${name}(${pathAttr})`);
        }
        return names;
      };
      const cookieHeader = () => [...cookieJar.values()].map(c => `${c.name}=${c.value}`).join('; ');

      let ssoUrl = `${targetOrigin}/smzy/shspace/loginsso/in?access_token=${encodeURIComponent(token)}`;
      for (let hop = 0; hop < 5; hop++) {
        let ssoRes: Response;
        try {
          const headers: Record<string, string> = { Accept: '*/*' };
          const ck = cookieHeader();
          if (ck) headers.Cookie = ck;
          ssoRes = await fetcher(ssoUrl, { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
        } catch (error) {
          const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
          const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
          console.log(`[birth-compare] step2 sso hop=${hop} network error code=${code || 'unknown'}`);
          throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `步骤2 SSO 登录（${envLabel}）失败${code ? `（${code}）` : ''}`, 502);
        }
        const got = collectCookies(ssoRes);
        const location = ssoRes.headers.get('location');
        const locSafe = location ? (() => { try { const u = new URL(location, ssoUrl); return u.origin + u.pathname; } catch { return 'invalid'; } })() : 'none';
        console.log(`[birth-compare] step2 sso hop=${hop} status=${ssoRes.status} setCookies=[${got.join(',')}] location=${locSafe}`);
        if (ssoRes.status >= 300 && ssoRes.status < 400 && location) {
          const next = new URL(location, ssoUrl);
          if (next.origin !== targetOrigin) break;
          ssoUrl = next.toString();
          continue;
        }
        break;
      }

      // 3. 调用办件详细数据接口
      const dataUrl = `${targetOrigin}/smzy/onething-born-sh/middle/v1/born/apply/data`;
      const headers: Record<string, string> = {
        Accept: '*/*',
        'Content-Type': 'application/json',
      };
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;
      let dataRes: Response;
      try {
        dataRes = await fetcher(dataUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ applyNo: input.applyNo }),
          signal: timeoutSignal(),
          redirect: 'manual',
        });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        console.log(`[birth-compare] step3 apply/data network error code=${code || 'unknown'}`);
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `步骤3 查询办件详细（${envLabel}）失败${code ? `（${code}）` : ''}`, 502);
      }
      const dataLoc = dataRes.headers.get('location');
      console.log(`[birth-compare] step3 apply/data status=${dataRes.status} contentType=${dataRes.headers.get('content-type') || 'none'} cookiesSent=${cookieJar.size} location=${dataLoc ? dataLoc.split('?')[0] : 'none'}`);
      if (dataRes.status >= 300 && dataRes.status < 400) {
        throw new AppError('UPSTREAM_AUTH', `步骤3 查询办件详细（${envLabel}）被重定向（HTTP ${dataRes.status}），登录会话未生效`, 502);
      }
      if (!dataRes.ok) {
        throw new AppError('UPSTREAM_HTTP', `步骤3 查询办件详细（${envLabel}）失败：HTTP ${dataRes.status}`, 502);
      }
      const raw = parse(recordSchema, await jsonResponse(dataRes));
      const errCode = raw.errorCode ?? raw.code;
      const errText =
        (typeof raw.errMsg === 'string' && raw.errMsg.trim()) ||
        (typeof raw.message === 'string' && raw.message.trim()) ||
        (typeof raw.msg === 'string' && raw.msg.trim()) ||
        '';
      console.log(
        `[birth-compare] step3 response keys=[${Object.keys(raw).join(',')}] errorCode=${String(errCode ?? '')} result=${String(raw.result ?? '')} errText=${errText} hasData=${raw.data !== undefined && raw.data !== null}`,
      );
      if (
        raw.success === false ||
        raw.result === false ||
        (errCode !== undefined && !['0', '200', '0000', ''].includes(String(errCode)))
      ) {
        throw new AppError(
          'BUSINESS_FAILED',
          `步骤3 查询办件详细（${envLabel}）失败（errorCode=${String(errCode ?? '未知')}）：${errText || '接口返回业务失败'}`,
          502,
        );
      }
      let caseData: DataRecord = raw;
      if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
        const inner = raw.data as DataRecord;
        if (inner.applyNo || inner.main || inner.items) caseData = inner;
      } else if (raw.data === null && !raw.main && !raw.items) {
        throw new AppError(
          'EMPTY_RESULT',
          `步骤3 查询办件详细（${envLabel}）返回空数据（errorCode=${String(errCode ?? '')}${errText ? `，${errText}` : ''}），请核对办件编码、环境或账号权限`,
          404,
        );
      }
      return { env: input.env, targetOrigin, applyNo: input.applyNo, userId: input.userId, caseData };
    },
    async birthMockComplete(input: BirthMockCompleteInput, signal?: AbortSignal): Promise<BirthMockCompleteResult> {
      // 模拟办结严格仅允许测试环境，禁止调用正式环境
      const testOrigin = 'https://zwdtyjschange.sh.gov.cn';
      const url = new URL('/smzy/shspacelife/villageYbsl/changestatus', testOrigin);
      url.searchParams.set('itemName', input.itemName);
      url.searchParams.set('applyNo', input.subApplyNo);
      url.searchParams.set('status', input.status || '办结');
      url.searchParams.set('itemCode', input.itemCode);

      let resultCertNo: string | undefined;
      if (input.itemCode === '0105105000-01-99') {
        resultCertNo = input.resultCertNo?.trim() || generateTestIdCard();
        url.searchParams.set('ResultCertNo', resultCertNo);
      }

      const timeoutSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000);
      let res: Response;
      try {
        res = await fetcher(url.toString(), {
          method: 'GET',
          headers: { Accept: '*/*', 'User-Agent': 'PostmanRuntime-ApipostRuntime/1.1.0' },
          signal: timeoutSignal,
        });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        console.log(`[birth-complete] network error itemCode=${input.itemCode} code=${code || 'unknown'}`);
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `模拟办结请求失败${code ? `（${code}）` : ''}`, 502);
      }
      const rawText = new TextDecoder().decode(await bytes(res, 64 * 1024)).trim();
      console.log(`[birth-complete] itemCode=${input.itemCode} status=${res.status} bodyLen=${rawText.length}`);
      if (!res.ok) {
        throw new AppError('UPSTREAM_HTTP', `模拟办结失败：HTTP ${res.status}`, 502);
      }
      let message = '已触发测试环境模拟办结';
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText) as Record<string, unknown>;
          const msg =
            (typeof parsed.message === 'string' && parsed.message.trim()) ||
            (typeof parsed.msg === 'string' && parsed.msg.trim()) ||
            (typeof parsed.errMsg === 'string' && parsed.errMsg.trim()) ||
            '';
          if (msg) message = msg.slice(0, 120);
        } catch {
          if (!rawText.startsWith('<')) message = rawText.slice(0, 120);
        }
      }
      return {
        itemCode: input.itemCode,
        itemName: input.itemName,
        subApplyNo: input.subApplyNo,
        status: input.status || '办结',
        ...(resultCertNo ? { resultCertNo } : {}),
        upstreamStatus: res.status,
        message,
      };
    },
    async birthMaterialDownload(input: BirthMaterialDownloadInput, signal?: AbortSignal): Promise<{ data: Uint8Array; type: string }> {
      if (mode === 'sample') throw new AppError('SAMPLE_FILE_MISSING', '案例模式未附材料文件', 404);
      const targetOrigin = input.env === 'production' ? 'https://zwdt.sh.gov.cn' : 'https://zwdtyjschange.sh.gov.cn';
      const envLabel = input.env === 'production' ? '正式' : '测试';
      const timeoutSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000));

      // 1. 获取登录 access_token
      const authUrl = `https://zwdtuser.sh.gov.cn/uc/oauth2.0/authorize.do?zwdtsw_user_id=${encodeURIComponent(input.userId)}`;
      let authRes: Response;
      try {
        authRes = await fetcher(authUrl, { method: 'GET', signal: timeoutSignal(), redirect: 'manual' });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `获取登录 Token 失败${code ? `（${code}）` : ''}，请检查网络及 VPN`, 502);
      }
      if (!authRes.ok) throw new AppError('UPSTREAM_HTTP', `获取登录 Token 失败：HTTP ${authRes.status}`, 502);
      const token = new TextDecoder().decode(await bytes(authRes, 64 * 1024)).trim();
      if (!token || token.startsWith('<')) throw new AppError('RESPONSE_FORMAT', '授权接口未返回有效的 access_token', 502);

      // 2. SSO 登录收集 Cookie
      const cookieJar = new Map<string, { name: string; value: string }>();
      const collectCookies = (res: Response) => {
        const rawList = typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : []);
        for (const item of rawList) {
          const parts = item.split(';').map(p => p.trim());
          const pair = parts[0];
          const eq = pair?.indexOf('=');
          if (!pair || !eq || eq <= 0) continue;
          const name = pair.slice(0, eq).trim();
          const value = pair.slice(eq + 1).trim();
          const pathAttr = parts.find(p => /^path=/i.test(p))?.slice(5) || '/';
          cookieJar.set(`${name}@${pathAttr}`, { name, value });
        }
      };
      const cookieHeader = () => [...cookieJar.values()].map(c => `${c.name}=${c.value}`).join('; ');

      let ssoUrl = `${targetOrigin}/smzy/shspace/loginsso/in?access_token=${encodeURIComponent(token)}`;
      for (let hop = 0; hop < 5; hop++) {
        let ssoRes: Response;
        try {
          const headers: Record<string, string> = { Accept: '*/*' };
          const ck = cookieHeader();
          if (ck) headers.Cookie = ck;
          ssoRes = await fetcher(ssoUrl, { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
        } catch (error) {
          const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
          const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
          throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `SSO 登录（${envLabel}）失败${code ? `（${code}）` : ''}`, 502);
        }
        collectCookies(ssoRes);
        const location = ssoRes.headers.get('location');
        if (ssoRes.status >= 300 && ssoRes.status < 400 && location) {
          const next = new URL(location, ssoUrl);
          if (next.origin !== targetOrigin) break;
          ssoUrl = next.toString();
          continue;
        }
        break;
      }

      // 3. 调用公共材料下载接口
      const dlUrl = new URL('/smzy/onething-born-sh/api/v1/born/common/materials/download', targetOrigin);
      dlUrl.searchParams.set('fileId', input.fileId);
      if (input.fileName?.trim()) dlUrl.searchParams.set('fileName', input.fileName.trim());
      const headers: Record<string, string> = {
        Accept: '*/*',
        'Content-Type': 'application/json',
      };
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;

      let dlRes: Response;
      try {
        dlRes = await fetcher(dlUrl.toString(), { method: 'GET', headers, signal: timeoutSignal(), redirect: 'manual' });
      } catch (error) {
        const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
        const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
        throw new AppError('UPSTREAM_NETWORK', signal?.aborted ? '请求已取消' : `下载材料（${envLabel}）失败${code ? `（${code}）` : ''}`, 502);
      }
      if (dlRes.status >= 300 && dlRes.status < 400) {
        throw new AppError('UPSTREAM_AUTH', `下载材料（${envLabel}）被重定向（HTTP ${dlRes.status}），登录会话未生效`, 502);
      }
      if (!dlRes.ok) {
        throw new AppError('UPSTREAM_HTTP', `下载材料（${envLabel}）失败：HTTP ${dlRes.status}`, 502);
      }
      return fileResponse(dlRes);
    },
  };
}
function generateTestIdCard(): string {
  const year = '2026';
  const month = String(Math.floor(Math.random() * 12) + 1).padStart(2, '0');
  const daysInMonth = month === '02' ? 28 : ['04', '06', '09', '11'].includes(month) ? 30 : 31;
  const day = String(Math.floor(Math.random() * daysInMonth) + 1).padStart(2, '0');
  const seq = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  const id17 = `310113${year}${month}${day}${seq}`;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkMap = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += parseInt(id17[i], 10) * weights[i];
  return id17 + checkMap[sum % 11];
}
export type Service = ReturnType<typeof createService>;

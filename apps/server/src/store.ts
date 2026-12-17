import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from './errors.ts';
import { DEFAULT_BIRTH_E2E_FILL_DATA, inferMotherHukou, type AiCompareLevel, type BirthCompareCaseResult, type BirthE2eApiTrace, type BirthE2eConfig, type BirthE2eFillData, type BirthE2ePair, type BirthE2ePairInput, type BirthE2eRun, type CertCode, type CodeInput, type CryptoHistoryItem, type CryptoKeyInput, type CryptoKeyItem, type LoginAccount, type LoginAccountInput, type LoginEnv, type LoginUrl, type LoginUrlInput, type QueryHistoryItem, type QueryHistoryKind, type WandaCreds, type WandaEnvCreds, type WandaKvItem, type WandaPresetInput, type WandaPresetItem } from '@zhiban/contracts';

export const DEFAULT_BIRTH_E2E_CONFIG: BirthE2eConfig = {
  engineDir: '',
  headed: false,
  pauseOnFail: false,
  sendMail: false,
  autoResetInTest: false,
  allowProdSubmit: false,
  materialImagePath: '',
  templatePath: '',
  templateJson: '',
};

function parseFillData(raw?: string): BirthE2eFillData {
  if (!raw) return structuredClone(DEFAULT_BIRTH_E2E_FILL_DATA);
  try {
    const parsed = JSON.parse(raw) as Partial<BirthE2eFillData>;
    return {
      ...DEFAULT_BIRTH_E2E_FILL_DATA,
      ...parsed,
      customFields: Array.isArray(parsed.customFields)
        ? parsed.customFields
            .filter(item => item && typeof item === 'object')
            .map(item => ({ label: String(item.label ?? '').trim(), value: String(item.value ?? '').trim() }))
            .filter(item => item.label || item.value)
        : [],
    };
  } catch {
    return structuredClone(DEFAULT_BIRTH_E2E_FILL_DATA);
  }
}

export function createStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS cert_codes (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE); CREATE TABLE IF NOT EXISTS login_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id TEXT NOT NULL UNIQUE, user_type TEXT NOT NULL); CREATE TABLE IF NOT EXISTS login_urls (id TEXT PRIMARY KEY, name TEXT NOT NULL, env TEXT NOT NULL, user_type TEXT NOT NULL DEFAULT 'both', url TEXT NOT NULL); CREATE TABLE IF NOT EXISTS crypto_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, algorithm TEXT NOT NULL, mode TEXT NOT NULL, encoding TEXT NOT NULL, key_value TEXT NOT NULL, iv TEXT NOT NULL); CREATE TABLE IF NOT EXISTS crypto_history (id TEXT PRIMARY KEY, action TEXT NOT NULL, algorithm TEXT NOT NULL, mode TEXT NOT NULL, encoding TEXT NOT NULL, input_text TEXT NOT NULL, output_text TEXT NOT NULL, key_value TEXT NOT NULL, iv TEXT NOT NULL, created_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS birth_case_cache (cache_key TEXT PRIMARY KEY, env TEXT NOT NULL, apply_no TEXT NOT NULL, user_id TEXT NOT NULL, target_origin TEXT NOT NULL, payload TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS query_history (id TEXT PRIMARY KEY, kind TEXT NOT NULL, dedupe_key TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT NOT NULL, params TEXT NOT NULL, created_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS ai_diff_cache (scope_key TEXT NOT NULL, field_key TEXT NOT NULL, shape_pair TEXT NOT NULL, skill_hash TEXT NOT NULL, model_id TEXT NOT NULL, level TEXT NOT NULL, reason TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (scope_key, field_key, shape_pair, skill_hash, model_id)); CREATE TABLE IF NOT EXISTS wanda_presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, env TEXT NOT NULL, custom_url TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT 'POST', appid TEXT NOT NULL DEFAULT '', apiname TEXT NOT NULL DEFAULT '', appkey TEXT NOT NULL DEFAULT '', body_type TEXT NOT NULL DEFAULT 'json', body_json TEXT NOT NULL DEFAULT '', query_params TEXT NOT NULL DEFAULT '[]', form_params TEXT NOT NULL DEFAULT '[]', headers TEXT NOT NULL DEFAULT '[]', env_creds TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS birth_e2e_pairs (id TEXT PRIMARY KEY, name TEXT NOT NULL, region_tag TEXT NOT NULL DEFAULT '', mother_name TEXT NOT NULL, mother_user_id TEXT NOT NULL, mother_id_card TEXT NOT NULL DEFAULT '', mother_phone TEXT NOT NULL DEFAULT '', father_name TEXT NOT NULL, father_user_id TEXT NOT NULL DEFAULT '', father_id_card TEXT NOT NULL DEFAULT '', father_phone TEXT NOT NULL DEFAULT '', fill_data_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS birth_e2e_runs (id TEXT PRIMARY KEY, env TEXT NOT NULL, mode TEXT NOT NULL, pair_id TEXT NOT NULL, status TEXT NOT NULL, apply_no TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL, finished_at INTEGER, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS birth_e2e_api_traces (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL, stage TEXT NOT NULL DEFAULT 'other', method TEXT NOT NULL, url TEXT NOT NULL, path TEXT NOT NULL, status INTEGER NOT NULL, ok INTEGER NOT NULL, duration_ms INTEGER NOT NULL, req_headers TEXT NOT NULL DEFAULT '{}', req_body TEXT NOT NULL DEFAULT '', res_headers TEXT NOT NULL DEFAULT '{}', res_body TEXT NOT NULL DEFAULT '', error_text TEXT NOT NULL DEFAULT '', is_save_born_data INTEGER NOT NULL DEFAULT 0, FOREIGN KEY (run_id) REFERENCES birth_e2e_runs(id) ON DELETE CASCADE); CREATE INDEX IF NOT EXISTS idx_birth_e2e_traces_run_seq ON birth_e2e_api_traces(run_id, seq); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  if (!db.prepare("SELECT value FROM meta WHERE key='codes_seeded'").get()) {
    db.exec('BEGIN');
    try {
      const insert = db.prepare('INSERT INTO cert_codes (id,name,code) VALUES (?,?,?)');
      insert.run('household', '户口簿', '310105105000100'); insert.run('identity', '身份证', null); insert.run('marriage', '结婚证', null);
      db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run('codes_seeded', '1'); db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const list = () => db.prepare('SELECT id,name,code FROM cert_codes ORDER BY rowid').all() as CertCode[];
  const listAccounts = () => db.prepare('SELECT id,name,user_id AS userId,user_type AS userType FROM login_accounts ORDER BY rowid').all() as LoginAccount[];
  const loginUrlCols = db.prepare('PRAGMA table_info(login_urls)').all() as Array<{ name: string }>;
  if (!loginUrlCols.some(col => col.name === 'user_type')) {
    db.exec("ALTER TABLE login_urls ADD COLUMN user_type TEXT NOT NULL DEFAULT 'both'");
  }
  const wandaCols = db.prepare('PRAGMA table_info(wanda_presets)').all() as Array<{ name: string }>;
  if (!wandaCols.some(col => col.name === 'env_creds')) {
    db.exec("ALTER TABLE wanda_presets ADD COLUMN env_creds TEXT NOT NULL DEFAULT ''");
  }
  const pairCols = db.prepare('PRAGMA table_info(birth_e2e_pairs)').all() as Array<{ name: string }>;
  if (!pairCols.some(col => col.name === 'fill_data_json')) {
    db.exec("ALTER TABLE birth_e2e_pairs ADD COLUMN fill_data_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!pairCols.some(col => col.name === 'mother_hukou')) {
    db.exec("ALTER TABLE birth_e2e_pairs ADD COLUMN mother_hukou TEXT NOT NULL DEFAULT ''");
  }
  const listLoginUrls = () => db.prepare('SELECT id,name,env,user_type AS userType,url FROM login_urls ORDER BY rowid').all() as LoginUrl[];
  return {
    list,
    save(input: CodeInput, id: string = randomUUID()) {
      const duplicate = db.prepare('SELECT id FROM cert_codes WHERE code=? AND id<>?').get(input.code, id);
      if (duplicate) throw new AppError('DUPLICATE_CODE', '该证照编码已存在', 409);
      db.prepare('INSERT INTO cert_codes (id,name,code) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,code=excluded.code').run(id, input.name, input.code);
      return { id, ...input };
    },
    update(id: string, input: CodeInput) { if (!list().some(row => row.id === id)) throw new AppError('NOT_FOUND', '该编码已被删除', 404); return this.save(input, id); },
    remove(id: string) { if (!db.prepare('DELETE FROM cert_codes WHERE id=?').run(id).changes) throw new AppError('NOT_FOUND', '该编码已被删除', 404); },
    listAccounts,
    saveAccount(input: LoginAccountInput, id: string = randomUUID()): LoginAccount {
      const duplicate = db.prepare('SELECT id FROM login_accounts WHERE user_id=? AND id<>?').get(input.userId, id);
      if (duplicate) throw new AppError('DUPLICATE_ACCOUNT', '该 userId 已存在', 409);
      db.prepare('INSERT INTO login_accounts (id,name,user_id,user_type) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,user_id=excluded.user_id,user_type=excluded.user_type').run(id, input.name, input.userId, input.userType);
      return { id, ...input };
    },
    updateAccount(id: string, input: LoginAccountInput): LoginAccount {
      if (!listAccounts().some(row => row.id === id)) throw new AppError('NOT_FOUND', '该账号已被删除', 404);
      return this.saveAccount(input, id);
    },
    removeAccount(id: string) {
      if (!db.prepare('DELETE FROM login_accounts WHERE id=?').run(id).changes) throw new AppError('NOT_FOUND', '该账号已被删除', 404);
    },
    listLoginUrls,
    saveLoginUrl(input: LoginUrlInput, id: string = randomUUID()): LoginUrl {
      db.prepare('INSERT INTO login_urls (id,name,env,user_type,url) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,env=excluded.env,user_type=excluded.user_type,url=excluded.url').run(id, input.name, input.env, input.userType, input.url);
      return { id, ...input };
    },
    updateLoginUrl(id: string, input: LoginUrlInput): LoginUrl {
      if (!listLoginUrls().some(row => row.id === id)) throw new AppError('NOT_FOUND', '该地址已被删除', 404);
      return this.saveLoginUrl(input, id);
    },
    removeLoginUrl(id: string) {
      if (!db.prepare('DELETE FROM login_urls WHERE id=?').run(id).changes) throw new AppError('NOT_FOUND', '该地址已被删除', 404);
    },
    listCryptoKeys(): CryptoKeyItem[] {
      return db.prepare('SELECT id,name,algorithm,mode,encoding,key_value AS keyValue,iv FROM crypto_keys ORDER BY rowid DESC').all() as CryptoKeyItem[];
    },
    saveCryptoKey(input: CryptoKeyInput, id: string = randomUUID()): CryptoKeyItem {
      const iv = input.iv?.trim() || '';
      db.prepare('INSERT INTO crypto_keys (id,name,algorithm,mode,encoding,key_value,iv) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,algorithm=excluded.algorithm,mode=excluded.mode,encoding=excluded.encoding,key_value=excluded.key_value,iv=excluded.iv').run(id, input.name, input.algorithm, input.mode, input.encoding, input.keyValue, iv);
      return { id, name: input.name, algorithm: input.algorithm, mode: input.mode, encoding: input.encoding, keyValue: input.keyValue, iv };
    },
    removeCryptoKey(id: string) {
      if (!db.prepare('DELETE FROM crypto_keys WHERE id=?').run(id).changes) throw new AppError('NOT_FOUND', '该密钥已被删除', 404);
    },
    listCryptoHistory(): CryptoHistoryItem[] {
      return db.prepare('SELECT id,action,algorithm,mode,encoding,input_text AS input,output_text AS output,key_value AS keyValue,iv,created_at AS createdAt FROM crypto_history ORDER BY created_at DESC LIMIT 20').all() as CryptoHistoryItem[];
    },
    addCryptoHistory(item: Omit<CryptoHistoryItem, 'id' | 'createdAt'>): CryptoHistoryItem {
      const id = randomUUID();
      const createdAt = Date.now();
      db.prepare('INSERT INTO crypto_history (id,action,algorithm,mode,encoding,input_text,output_text,key_value,iv,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(
        id,
        item.action,
        item.algorithm,
        item.mode,
        item.encoding,
        item.input.slice(0, 2000),
        item.output.slice(0, 2000),
        item.keyValue.slice(0, 128),
        item.iv.slice(0, 64),
        createdAt,
      );
      db.prepare('DELETE FROM crypto_history WHERE id NOT IN (SELECT id FROM crypto_history ORDER BY created_at DESC LIMIT 30)').run();
      return { id, ...item, input: item.input.slice(0, 2000), output: item.output.slice(0, 2000), createdAt };
    },
    removeCryptoHistory(id: string) {
      db.prepare('DELETE FROM crypto_history WHERE id=?').run(id);
    },
    clearCryptoHistory() {
      db.prepare('DELETE FROM crypto_history').run();
    },
    getBirthCaseCache(env: LoginEnv, applyNo: string, userId: string): BirthCompareCaseResult | null {
      const cacheKey = `${env}::${applyNo}::${userId}`;
      const row = db
        .prepare('SELECT env, apply_no AS applyNo, user_id AS userId, target_origin AS targetOrigin, payload, updated_at AS updatedAt FROM birth_case_cache WHERE cache_key=?')
        .get(cacheKey) as { env: LoginEnv; applyNo: string; userId: string; targetOrigin: string; payload: string; updatedAt: number } | undefined;
      if (!row) return null;
      const now = Date.now();
      db.prepare('UPDATE birth_case_cache SET updated_at=? WHERE cache_key=?').run(now, cacheKey);
      try {
        return {
          env: row.env,
          targetOrigin: row.targetOrigin,
          applyNo: row.applyNo,
          userId: row.userId,
          caseData: JSON.parse(row.payload),
          fromCache: true,
          cachedAt: row.updatedAt,
        };
      } catch {
        db.prepare('DELETE FROM birth_case_cache WHERE cache_key=?').run(cacheKey);
        return null;
      }
    },
    saveBirthCaseCache(result: BirthCompareCaseResult): BirthCompareCaseResult {
      const cacheKey = `${result.env}::${result.applyNo}::${result.userId}`;
      const now = Date.now();
      db.prepare(
        'INSERT INTO birth_case_cache (cache_key, env, apply_no, user_id, target_origin, payload, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET target_origin=excluded.target_origin, payload=excluded.payload, updated_at=excluded.updated_at',
      ).run(cacheKey, result.env, result.applyNo, result.userId, result.targetOrigin, JSON.stringify(result.caseData), now);
      db.prepare('DELETE FROM birth_case_cache WHERE cache_key NOT IN (SELECT cache_key FROM birth_case_cache ORDER BY updated_at DESC, rowid DESC LIMIT 20)').run();
      return { ...result, fromCache: false, cachedAt: now };
    },
    listBirthCaseCache(): BirthCompareCaseResult[] {
      const rows = db
        .prepare('SELECT cache_key AS cacheKey, env, apply_no AS applyNo, user_id AS userId, target_origin AS targetOrigin, payload, updated_at AS updatedAt FROM birth_case_cache ORDER BY updated_at DESC, rowid DESC LIMIT 20')
        .all() as Array<{ cacheKey: string; env: LoginEnv; applyNo: string; userId: string; targetOrigin: string; payload: string; updatedAt: number }>;
      const items: BirthCompareCaseResult[] = [];
      for (const row of rows) {
        try {
          items.push({
            env: row.env,
            targetOrigin: row.targetOrigin,
            applyNo: row.applyNo,
            userId: row.userId,
            caseData: JSON.parse(row.payload),
            fromCache: true,
            cachedAt: row.updatedAt,
          });
        } catch {
          db.prepare('DELETE FROM birth_case_cache WHERE cache_key=?').run(row.cacheKey);
        }
      }
      return items;
    },
    removeBirthCaseCache(env: LoginEnv, applyNo: string, userId: string) {
      db.prepare('DELETE FROM birth_case_cache WHERE cache_key=?').run(`${env}::${applyNo}::${userId}`);
    },
    clearBirthCaseCache() {
      db.prepare('DELETE FROM birth_case_cache').run();
    },
    listQueryHistory(kind: QueryHistoryKind): QueryHistoryItem[] {
      const rows = db
        .prepare('SELECT id, kind, title, subtitle, params, created_at AS createdAt FROM query_history WHERE kind=? ORDER BY created_at DESC, rowid DESC LIMIT 20')
        .all(kind) as Array<{ id: string; kind: QueryHistoryKind; title: string; subtitle: string; params: string; createdAt: number }>;
      const items: QueryHistoryItem[] = [];
      for (const row of rows) {
        try {
          items.push({ id: row.id, kind: row.kind, title: row.title, subtitle: row.subtitle, params: JSON.parse(row.params), createdAt: row.createdAt });
        } catch {
          db.prepare('DELETE FROM query_history WHERE id=?').run(row.id);
        }
      }
      return items;
    },
    addQueryHistory(kind: QueryHistoryKind, dedupeKey: string, title: string, subtitle: string, params: Record<string, unknown>): QueryHistoryItem {
      const id = randomUUID();
      const createdAt = Date.now();
      db.prepare('DELETE FROM query_history WHERE kind=? AND dedupe_key=?').run(kind, dedupeKey);
      db.prepare('INSERT INTO query_history (id, kind, dedupe_key, title, subtitle, params, created_at) VALUES (?,?,?,?,?,?,?)').run(
        id,
        kind,
        dedupeKey,
        title.slice(0, 200),
        subtitle.slice(0, 300),
        JSON.stringify(params),
        createdAt,
      );
      db.prepare('DELETE FROM query_history WHERE kind=? AND id NOT IN (SELECT id FROM query_history WHERE kind=? ORDER BY created_at DESC, rowid DESC LIMIT 20)').run(kind, kind);
      return { id, kind, title: title.slice(0, 200), subtitle: subtitle.slice(0, 300), params, createdAt };
    },
    removeQueryHistory(id: string) {
      db.prepare('DELETE FROM query_history WHERE id=?').run(id);
    },
    clearQueryHistory(kind: QueryHistoryKind) {
      db.prepare('DELETE FROM query_history WHERE kind=?').run(kind);
    },
    getAiDiffCache(key: { scopeKey: string; fieldKey: string; shapePair: string; skillHash: string; modelId: string }): { level: AiCompareLevel; reason: string } | null {
      const row = db
        .prepare('SELECT level, reason FROM ai_diff_cache WHERE scope_key=? AND field_key=? AND shape_pair=? AND skill_hash=? AND model_id=?')
        .get(key.scopeKey, key.fieldKey, key.shapePair, key.skillHash, key.modelId) as { level: AiCompareLevel; reason: string } | undefined;
      return row ?? null;
    },
    saveAiDiffCache(row: { scopeKey: string; fieldKey: string; shapePair: string; skillHash: string; modelId: string; level: AiCompareLevel; reason: string }) {
      db.prepare(
        'INSERT INTO ai_diff_cache (scope_key, field_key, shape_pair, skill_hash, model_id, level, reason, updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(scope_key, field_key, shape_pair, skill_hash, model_id) DO UPDATE SET level=excluded.level, reason=excluded.reason, updated_at=excluded.updated_at',
      ).run(row.scopeKey, row.fieldKey, row.shapePair, row.skillHash, row.modelId, row.level, row.reason, Date.now());
    },
    listWandaPresets(): WandaPresetItem[] {
      const rows = db
        .prepare('SELECT id, name, env, custom_url AS customUrl, method, appid, apiname, appkey, body_type AS bodyType, body_json AS bodyJson, query_params AS queryParams, form_params AS formParams, headers, env_creds AS envCreds, updated_at AS updatedAt FROM wanda_presets ORDER BY updated_at DESC, rowid DESC')
        .all() as Array<{
          id: string; name: string; env: 'test' | 'production'; customUrl: string; method: 'POST' | 'GET';
          appid: string; apiname: string; appkey: string; bodyType: 'none' | 'json' | 'form'; bodyJson: string;
          queryParams: string; formParams: string; headers: string; envCreds: string; updatedAt: number;
        }>;
      const parseList = (raw: string): WandaKvItem[] => {
        try {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      };
      const emptyCreds = (): WandaCreds => ({ appid: '', apiname: '', appkey: '' });
      const parseEnvCreds = (r: { env: 'test' | 'production'; appid: string; apiname: string; appkey: string; envCreds: string }): WandaEnvCreds => {
        if (r.envCreds) {
          try {
            const p = JSON.parse(r.envCreds) as Partial<WandaEnvCreds>;
            return {
              test: { appid: String(p.test?.appid ?? ''), apiname: String(p.test?.apiname ?? ''), appkey: String(p.test?.appkey ?? '') },
              production: { appid: String(p.production?.appid ?? ''), apiname: String(p.production?.apiname ?? ''), appkey: String(p.production?.appkey ?? '') },
            };
          } catch {
            // fallback to legacy single-env columns
          }
        }
        return {
          test: r.env === 'test' ? { appid: r.appid, apiname: r.apiname, appkey: r.appkey } : emptyCreds(),
          production: r.env === 'production' ? { appid: r.appid, apiname: r.apiname, appkey: r.appkey } : emptyCreds(),
        };
      };
      return rows.map(r => {
        const envCreds = parseEnvCreds(r);
        const cur = envCreds[r.env];
        return {
          id: r.id,
          name: r.name,
          env: r.env,
          customUrl: r.customUrl,
          method: r.method,
          appid: cur.appid,
          apiname: cur.apiname,
          appkey: cur.appkey,
          envCreds,
          bodyType: r.bodyType,
          bodyJson: r.bodyJson,
          queryParams: parseList(r.queryParams),
          formParams: parseList(r.formParams),
          headers: parseList(r.headers),
          updatedAt: r.updatedAt,
        };
      });
    },
    saveWandaPreset(input: WandaPresetInput, id: string = randomUUID()): WandaPresetItem {
      const updatedAt = Date.now();
      const cleanCreds = (c?: Partial<WandaCreds>): WandaCreds => ({
        appid: String(c?.appid ?? '').trim(),
        apiname: String(c?.apiname ?? '').trim(),
        appkey: String(c?.appkey ?? '').replace(/[-－—–\s]+/g, ''),
      });
      const envCreds: WandaEnvCreds = input.envCreds
        ? { test: cleanCreds(input.envCreds.test), production: cleanCreds(input.envCreds.production) }
        : {
            test: input.env === 'test' ? cleanCreds(input) : { appid: '', apiname: '', appkey: '' },
            production: input.env === 'production' ? cleanCreds(input) : { appid: '', apiname: '', appkey: '' },
          };
      const cur = envCreds[input.env];
      db.prepare(
        'INSERT INTO wanda_presets (id, name, env, custom_url, method, appid, apiname, appkey, body_type, body_json, query_params, form_params, headers, env_creds, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, env=excluded.env, custom_url=excluded.custom_url, method=excluded.method, appid=excluded.appid, apiname=excluded.apiname, appkey=excluded.appkey, body_type=excluded.body_type, body_json=excluded.body_json, query_params=excluded.query_params, form_params=excluded.form_params, headers=excluded.headers, env_creds=excluded.env_creds, updated_at=excluded.updated_at',
      ).run(
        id,
        input.name,
        input.env,
        input.customUrl,
        input.method,
        cur.appid,
        cur.apiname,
        cur.appkey,
        input.bodyType,
        input.bodyJson,
        JSON.stringify(input.queryParams),
        JSON.stringify(input.formParams),
        JSON.stringify(input.headers),
        JSON.stringify(envCreds),
        updatedAt,
      );
      return {
        ...input,
        appid: cur.appid,
        apiname: cur.apiname,
        appkey: cur.appkey,
        envCreds,
        id,
        updatedAt,
      };
    },
    removeWandaPreset(id: string) {
      if (!db.prepare('DELETE FROM wanda_presets WHERE id=?').run(id).changes) {
        throw new AppError('NOT_FOUND', '该接口配置已被删除', 404);
      }
    },
    listBirthE2ePairs(): BirthE2ePair[] {
      const rows = db
        .prepare(
          'SELECT id, name, region_tag AS regionTag, mother_hukou AS motherHukou, mother_name AS motherName, mother_user_id AS motherUserId, mother_id_card AS motherIdCard, mother_phone AS motherPhone, father_name AS fatherName, father_user_id AS fatherUserId, father_id_card AS fatherIdCard, father_phone AS fatherPhone, fill_data_json AS fillDataJson, updated_at AS updatedAt FROM birth_e2e_pairs ORDER BY updated_at DESC, rowid DESC',
        )
        .all() as Array<Omit<BirthE2ePair, 'fillData' | 'motherHukou'> & { motherHukou?: string; fillDataJson?: string }>;
      return rows.map(({ fillDataJson, motherHukou, ...rest }) => ({
        ...rest,
        motherHukou: inferMotherHukou(rest.regionTag, motherHukou),
        fillData: parseFillData(fillDataJson),
      }));
    },
    getBirthE2ePair(id: string): BirthE2ePair | null {
      const row = db
        .prepare(
          'SELECT id, name, region_tag AS regionTag, mother_hukou AS motherHukou, mother_name AS motherName, mother_user_id AS motherUserId, mother_id_card AS motherIdCard, mother_phone AS motherPhone, father_name AS fatherName, father_user_id AS fatherUserId, father_id_card AS fatherIdCard, father_phone AS fatherPhone, fill_data_json AS fillDataJson, updated_at AS updatedAt FROM birth_e2e_pairs WHERE id=?',
        )
        .get(id) as (Omit<BirthE2ePair, 'fillData' | 'motherHukou'> & { motherHukou?: string; fillDataJson?: string }) | undefined;
      if (!row) return null;
      const { fillDataJson, motherHukou, ...rest } = row;
      return {
        ...rest,
        motherHukou: inferMotherHukou(rest.regionTag, motherHukou),
        fillData: parseFillData(fillDataJson),
      };
    },
    saveBirthE2ePair(input: BirthE2ePairInput, id: string = randomUUID()): BirthE2ePair {
      const updatedAt = Date.now();
      const motherHukou = inferMotherHukou(input.regionTag, input.motherHukou);
      const fillData = parseFillData(JSON.stringify(input.fillData || DEFAULT_BIRTH_E2E_FILL_DATA));
      db.prepare(
        'INSERT INTO birth_e2e_pairs (id, name, region_tag, mother_hukou, mother_name, mother_user_id, mother_id_card, mother_phone, father_name, father_user_id, father_id_card, father_phone, fill_data_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, region_tag=excluded.region_tag, mother_hukou=excluded.mother_hukou, mother_name=excluded.mother_name, mother_user_id=excluded.mother_user_id, mother_id_card=excluded.mother_id_card, mother_phone=excluded.mother_phone, father_name=excluded.father_name, father_user_id=excluded.father_user_id, father_id_card=excluded.father_id_card, father_phone=excluded.father_phone, fill_data_json=excluded.fill_data_json, updated_at=excluded.updated_at',
      ).run(
        id,
        input.name,
        input.regionTag,
        motherHukou,
        input.motherName,
        input.motherUserId,
        input.motherIdCard,
        input.motherPhone,
        input.fatherName,
        input.fatherUserId,
        input.fatherIdCard,
        input.fatherPhone,
        JSON.stringify(fillData),
        updatedAt,
      );
      return { ...input, motherHukou, fillData, id, updatedAt };
    },
    removeBirthE2ePair(id: string) {
      if (!db.prepare('DELETE FROM birth_e2e_pairs WHERE id=?').run(id).changes) {
        throw new AppError('NOT_FOUND', '该验证账号已被删除', 404);
      }
    },
    getBirthE2eConfig(): BirthE2eConfig {
      const row = db.prepare("SELECT value FROM meta WHERE key='birth_e2e_config'").get() as { value: string } | undefined;
      if (!row?.value) return structuredClone(DEFAULT_BIRTH_E2E_CONFIG);
      try {
        const parsed = JSON.parse(row.value) as Partial<BirthE2eConfig>;
        return {
          engineDir: String(parsed.engineDir ?? ''),
          headed: Boolean(parsed.headed),
          pauseOnFail: Boolean(parsed.pauseOnFail),
          sendMail: Boolean(parsed.sendMail),
          autoResetInTest: parsed.autoResetInTest ?? false,
          allowProdSubmit: Boolean(parsed.allowProdSubmit),
          materialImagePath: String(parsed.materialImagePath ?? ''),
          templatePath: String(parsed.templatePath ?? ''),
          templateJson: String(parsed.templateJson ?? ''),
          ...(parsed.templateUpdatedAt ? { templateUpdatedAt: Number(parsed.templateUpdatedAt) } : {}),
          ...(parsed.templateSourceApplyNo ? { templateSourceApplyNo: String(parsed.templateSourceApplyNo) } : {}),
        };
      } catch {
        return structuredClone(DEFAULT_BIRTH_E2E_CONFIG);
      }
    },
    saveBirthE2eConfig(config: BirthE2eConfig): BirthE2eConfig {
      const merged: BirthE2eConfig = {
        engineDir: String(config.engineDir ?? ''),
        headed: Boolean(config.headed),
        pauseOnFail: Boolean(config.pauseOnFail),
        sendMail: Boolean(config.sendMail),
        autoResetInTest: config.autoResetInTest ?? false,
        allowProdSubmit: Boolean(config.allowProdSubmit),
        materialImagePath: String(config.materialImagePath ?? ''),
        templatePath: String(config.templatePath ?? ''),
        templateJson: String(config.templateJson ?? ''),
        ...(config.templateUpdatedAt ? { templateUpdatedAt: Number(config.templateUpdatedAt) } : {}),
        ...(config.templateSourceApplyNo ? { templateSourceApplyNo: String(config.templateSourceApplyNo) } : {}),
      };
      db.prepare("INSERT INTO meta (key,value) VALUES ('birth_e2e_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(merged));
      return merged;
    },
    listBirthE2eRuns(limit = 20): BirthE2eRun[] {
      const rows = db
        .prepare('SELECT r.id, r.payload, (SELECT COUNT(1) FROM birth_e2e_api_traces t WHERE t.run_id = r.id) AS traceCount FROM birth_e2e_runs r ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?')
        .all(limit) as Array<{ id: string; payload: string; traceCount: number }>;
      const items: BirthE2eRun[] = [];
      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.payload) as BirthE2eRun;
          parsed.traceCount = row.traceCount;
          items.push(parsed);
        } catch {
          db.prepare('DELETE FROM birth_e2e_runs WHERE id=?').run(row.id);
        }
      }
      return items;
    },
    getBirthE2eRun(id: string): BirthE2eRun | null {
      const row = db
        .prepare('SELECT r.payload, (SELECT COUNT(1) FROM birth_e2e_api_traces t WHERE t.run_id = r.id) AS traceCount FROM birth_e2e_runs r WHERE r.id=?')
        .get(id) as { payload: string; traceCount: number } | undefined;
      if (!row) return null;
      try {
        const parsed = JSON.parse(row.payload) as BirthE2eRun;
        parsed.traceCount = row.traceCount;
        return parsed;
      } catch {
        db.prepare('DELETE FROM birth_e2e_runs WHERE id=?').run(id);
        return null;
      }
    },
    saveBirthE2eRun(run: BirthE2eRun): BirthE2eRun {
      db.prepare(
        'INSERT INTO birth_e2e_runs (id, env, mode, pair_id, status, apply_no, started_at, finished_at, payload) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, apply_no=excluded.apply_no, finished_at=excluded.finished_at, payload=excluded.payload',
      ).run(run.id, run.env, run.mode, run.pairId, run.status, run.applyNo || '', run.startedAt, run.finishedAt ?? null, JSON.stringify(run));
      db.prepare('DELETE FROM birth_e2e_runs WHERE id NOT IN (SELECT id FROM birth_e2e_runs ORDER BY started_at DESC, rowid DESC LIMIT 20)').run();
      return run;
    },
    removeBirthE2eRun(id: string) {
      if (!db.prepare('DELETE FROM birth_e2e_runs WHERE id=?').run(id).changes) {
        throw new AppError('NOT_FOUND', '该测试记录已被删除', 404);
      }
    },
    addBirthE2eTrace(trace: BirthE2eApiTrace): BirthE2eApiTrace {
      db.prepare(
        'INSERT INTO birth_e2e_api_traces (id, run_id, seq, ts, stage, method, url, path, status, ok, duration_ms, req_headers, req_body, res_headers, res_body, error_text, is_save_born_data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        trace.id,
        trace.runId,
        trace.seq,
        trace.ts,
        trace.stage,
        trace.method,
        trace.url,
        trace.path,
        trace.status,
        trace.ok ? 1 : 0,
        trace.durationMs,
        JSON.stringify(trace.reqHeaders || {}),
        trace.reqBody ?? '',
        JSON.stringify(trace.resHeaders || {}),
        trace.resBody ?? '',
        trace.errorText ?? '',
        trace.isSaveBornData ? 1 : 0,
      );
      return trace;
    },
    listBirthE2eTraces(runId: string): BirthE2eApiTrace[] {
      const rows = db
        .prepare(
          'SELECT id, run_id AS runId, seq, ts, stage, method, url, path, status, ok, duration_ms AS durationMs, req_headers AS reqHeaders, req_body AS reqBody, res_headers AS resHeaders, res_body AS resBody, error_text AS errorText, is_save_born_data AS isSaveBornData FROM birth_e2e_api_traces WHERE run_id=? ORDER BY seq ASC, ts ASC',
        )
        .all(runId) as Array<{
          id: string; runId: string; seq: number; ts: number; stage: BirthE2eApiTrace['stage'];
          method: string; url: string; path: string; status: number; ok: number; durationMs: number;
          reqHeaders: string; reqBody: string; resHeaders: string; resBody: string; errorText: string; isSaveBornData: number;
        }>;
      const parseObj = (raw: string): Record<string, string> => {
        try {
          const p = JSON.parse(raw);
          return p && typeof p === 'object' ? (p as Record<string, string>) : {};
        } catch {
          return {};
        }
      };
      return rows.map(r => ({
        id: r.id,
        runId: r.runId,
        seq: r.seq,
        ts: r.ts,
        stage: r.stage,
        method: r.method,
        url: r.url,
        path: r.path,
        status: r.status,
        ok: Boolean(r.ok),
        durationMs: r.durationMs,
        reqHeaders: parseObj(r.reqHeaders),
        reqBody: r.reqBody,
        resHeaders: parseObj(r.resHeaders),
        resBody: r.resBody,
        ...(r.errorText ? { errorText: r.errorText } : {}),
        isSaveBornData: Boolean(r.isSaveBornData),
      }));
    },
    getBirthE2eTrace(traceId: string): BirthE2eApiTrace | null {
      const r = db
        .prepare(
          'SELECT id, run_id AS runId, seq, ts, stage, method, url, path, status, ok, duration_ms AS durationMs, req_headers AS reqHeaders, req_body AS reqBody, res_headers AS resHeaders, res_body AS resBody, error_text AS errorText, is_save_born_data AS isSaveBornData FROM birth_e2e_api_traces WHERE id=?',
        )
        .get(traceId) as {
          id: string; runId: string; seq: number; ts: number; stage: BirthE2eApiTrace['stage'];
          method: string; url: string; path: string; status: number; ok: number; durationMs: number;
          reqHeaders: string; reqBody: string; resHeaders: string; resBody: string; errorText: string; isSaveBornData: number;
        } | undefined;
      if (!r) return null;
      const parseObj = (raw: string): Record<string, string> => {
        try {
          const p = JSON.parse(raw);
          return p && typeof p === 'object' ? (p as Record<string, string>) : {};
        } catch {
          return {};
        }
      };
      return {
        id: r.id,
        runId: r.runId,
        seq: r.seq,
        ts: r.ts,
        stage: r.stage,
        method: r.method,
        url: r.url,
        path: r.path,
        status: r.status,
        ok: Boolean(r.ok),
        durationMs: r.durationMs,
        reqHeaders: parseObj(r.reqHeaders),
        reqBody: r.reqBody,
        resHeaders: parseObj(r.resHeaders),
        resBody: r.resBody,
        ...(r.errorText ? { errorText: r.errorText } : {}),
        isSaveBornData: Boolean(r.isSaveBornData),
      };
    },
    close() { db.close(); },
  };
}

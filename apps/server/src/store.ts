import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from './errors.ts';
import type { CertCode, CodeInput, LoginAccount, LoginAccountInput } from '@zhiban/contracts';

export function createStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS cert_codes (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE); CREATE TABLE IF NOT EXISTS login_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id TEXT NOT NULL UNIQUE, user_type TEXT NOT NULL); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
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
    close() { db.close(); },
  };
}

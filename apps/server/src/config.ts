import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { DynamicParam } from '@zhiban/contracts';
import { AppError } from './errors.ts';
export const root = fileURLToPath(new URL('../../../', import.meta.url));
const endpoint = z.object({ url: z.url().refine(value => ['http:', 'https:'].includes(new URL(value).protocol)), headers: z.record(z.string(), z.string()).default({}), fixedBody: z.record(z.string(), z.unknown()).default({}) });
const authEndpoint = endpoint.extend({ body: z.record(z.string(), z.string()) });
export const connectionSchema = z.object({
  cases: z.object({ token: authEndpoint, base: endpoint, materials: endpoint, list: endpoint, download: endpoint }),
  certificates: z.object({ login: authEndpoint, query: endpoint, original: endpoint, thumbnail: endpoint, personalHolderType: z.string().min(1), enterpriseHolderType: z.string().nullable().default(null), allCategories: z.enum(['omit', 'empty']).nullable().default(null) }),
});
export type Connections = z.infer<typeof connectionSchema>;
export type AuthEndpoint = z.infer<typeof authEndpoint>;
export type Endpoint = z.infer<typeof endpoint> & { interfaceName?: string; environmentName?: string; configurationError?: string; credentials?: Record<string, string>; extraParams?: DynamicParam[]; authBinding?: { id: string; endpoint: AuthEndpoint & { interfaceName?: string; environmentName?: string } } };
export type RuntimeConnections = {
  cases: Omit<Connections['cases'], 'base' | 'materials' | 'list' | 'download'> & Record<'base' | 'materials' | 'list' | 'download', Endpoint>;
  certificates: Omit<Connections['certificates'], 'query' | 'original' | 'thumbnail'> & Record<'query' | 'original' | 'thumbnail', Endpoint>;
  birth?: { hukou: Endpoint; person: Endpoint; marriage: Endpoint; delivery: Endpoint };
};
export function readConnections(path = process.env.ZHIBAN_CONNECTIONS || resolve(root, 'private/connections.json')) {
  try { return connectionSchema.parse(JSON.parse(readFileSync(path, 'utf8'))); }
  catch { throw new AppError('CONNECTION_CONFIG', '本机接口配置未准备好，请先导入连接配置', 503); }
}

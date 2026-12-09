import { readFileSync, mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = process.argv[2] || resolve(homedir(), 'person/智办工作台.md');
const destination = process.env.ZHIBAN_CONNECTIONS || resolve(root, 'private/connections.json');
if (existsSync(destination) && !process.argv.includes('--replace')) { console.log('已有本机连接配置，未覆盖。更新时添加 --replace。'); process.exit(0); }
const document = readFileSync(source, 'utf8');
const blocks = document.split(/(?=curl --request POST)/).filter(block => block.startsWith('curl'));
function request(path) {
  const block = blocks.find(value => value.match(/--url\s+([^\s\\]+)/)?.[1].includes(path));
  if (!block) throw new Error('接口定义不完整：' + path);
  const url = block.match(/--url\s+([^\s\\]+)/)[1].replace(/^['"]|['"]$/g, '');
  const headers = Object.fromEntries([...block.matchAll(/--header\s+'([^']*)'/g)].map(match => { const p = match[1].indexOf(':'); return [match[1].slice(0, p), match[1].slice(p + 1).trim()]; }).filter(([key]) => !['connection', 'accept-encoding', 'content-length', 'host'].includes(key.toLowerCase())));
  const data = block.match(/--data\s+'([\s\S]*?)'/)?.[1];
  const body = data?.trim().startsWith('{') ? JSON.parse(data) : Object.fromEntries([...block.matchAll(/--data\s+([^\s=]+)=([^\s\\]+)/g)].map(match => [match[1], match[2]]));
  return { url, headers, body };
}
const token = request('/oauth2/getToken'), login = request('/usage/login.do');
const endpoint = path => { const { url, headers } = request(path); return { url, headers }; };
const certEndpoint = path => { const req = request(path); const keys = ['orgName', 'username', 'itemName', 'itemCode', 'businessCode']; return { url: req.url, headers: req.headers, fixedBody: Object.fromEntries(keys.map(key => [key, req.body[key] ?? ''])) }; };
const config = {
  cases: { token: { ...endpoint('/oauth2/getToken'), body: { clientId: token.body.clientId, clientSecret: token.body.clientSecret } }, base: endpoint('/uapply/getApplyBase'), materials: endpoint('/uapply/getApplyStuff'), list: endpoint('/uapply/getApplyList'), download: endpoint('/uapply/downloadStuff') },
  certificates: { login: { ...endpoint('/usage/login.do'), body: { account: login.body.account, password: login.body.password } }, query: certEndpoint('/usage/queryCertBaseData.do'), original: certEndpoint('/usage/getCertOriginalData.do'), thumbnail: certEndpoint('/usage/getCertThumbnail.do'), personalHolderType: '居民身份证', enterpriseHolderType: null, allCategories: null },
};
mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
writeFileSync(destination, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 }); chmodSync(destination, 0o600);
console.log('已提取 9 个接口的本机连接配置；未导入个人查询条件、业务返回或历史会话，未调用接口。');

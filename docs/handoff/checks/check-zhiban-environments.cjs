const {chromium}=require('/Users/zengxiaohui/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const{spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const root='/Users/zengxiaohui/person/project/zhiban-flowdesk',temp=fs.mkdtempSync(path.join(os.tmpdir(),'zhiban-env-ui-'));
 const child=spawn(process.execPath,['apps/server/src/index.ts','--sample'],{cwd:root,env:{...process.env,ZHIBAN_PORT:'4176',ZHIBAN_ENVIRONMENTS:path.join(temp,'settings.json'),ZHIBAN_CONNECTIONS:path.join(temp,'no-source.json'),ZHIBAN_DB:path.join(temp,'test.sqlite')},stdio:['ignore','pipe','pipe']});let browser;
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('local QA server did not start')),8000);child.stdout.on('data',data=>{if(String(data).includes('已启动')){clearTimeout(timer);resolve()}});child.on('exit',()=>reject(new Error('local QA server exited')))});
  browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[],external=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith('http://127.0.0.1:4176/'))external.push(r.url())});
  await page.goto('http://127.0.0.1:4176/#connections');await page.getByRole('button',{name:'新增环境连接',exact:true}).click();
  await page.getByLabel('连接名称',{exact:true}).fill('UI环境测试');await page.getByLabel('clientId（办件应用标识）',{exact:true}).fill('unit-id');await page.getByLabel('clientSecret（办件密钥）',{exact:true}).fill('unit-secret');await page.getByLabel('启用此连接',{exact:true}).click();
  await page.getByRole('tab',{name:'接口地址',exact:true}).click();await page.getByLabel('服务基础地址',{exact:true}).fill('https://unit.invalid:8443/');await page.getByRole('button',{name:'生成接口地址',exact:true}).click();
  assert.equal(await page.getByLabel('获取办件 Token',{exact:true}).inputValue(),'https://unit.invalid:8443/ac-product-api/oauth2/getToken');
  await page.getByRole('button',{name:'保存连接',exact:true}).click();await page.locator('.ant-drawer-open').waitFor({state:'hidden'});await page.getByText('UI环境测试',{exact:true}).waitFor();
  await page.reload();const row=page.getByRole('row').filter({hasText:'UI环境测试'});await row.getByRole('button',{name:'编辑',exact:true}).click();
  assert.equal(await page.getByLabel('clientSecret（办件密钥）',{exact:true}).inputValue(),'');assert((await page.getByLabel('clientSecret（办件密钥）',{exact:true}).getAttribute('placeholder')).includes('已保存'));await page.getByRole('button',{name:'取消',exact:true}).click();
  const publicConfig=(await(await page.request.get('http://127.0.0.1:4176/api/connections')).json()).data;assert(!JSON.stringify(publicConfig).includes('unit-secret'));
  await page.getByLabel('办件信息环境',{exact:true}).click();await page.locator('.ant-select-item-option-content').filter({hasText:'UI环境测试'}).click();await page.waitForTimeout(100);
  const stored=(await(await page.request.get('http://127.0.0.1:4176/api/connections')).json()).data;assert.equal(stored.bindings['cases.base'],stored.profiles[0].id);
  await page.locator('.sidebar .ant-menu-item').filter({hasText:'办件查询'}).click();await page.getByRole('button',{name:'接口环境',exact:true}).click();await page.getByText('本功能的接口环境',{exact:true}).waitFor();assert.equal(await page.getByLabel('办件信息环境',{exact:true}).count(),1);await page.keyboard.press('Escape');
  await page.setViewportSize({width:375,height:950});await page.locator('.sidebar .ant-menu-item').filter({hasText:'连接配置'}).click();const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(size.scroll<=size.width+1,JSON.stringify(size));
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log(JSON.stringify({passed:['environment creation and address generation','credential persistence without echo','interface environment binding','function-specific environment drawer','375px layout'],externalBusinessRequests:0,errors}));
 }finally{if(browser)await browser.close();child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));fs.rmSync(temp,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exit(1)});

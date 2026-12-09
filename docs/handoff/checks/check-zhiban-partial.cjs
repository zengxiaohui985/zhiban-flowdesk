const {chromium}=require('/Users/zengxiaohui/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1080}}), calls=[];page.on('request',r=>{if(r.url().includes('/api/')&&r.method()==='POST')calls.push(new URL(r.url()).pathname)});
  await page.route('**/api/cases/query',async route=>{const response=await route.fetch();const value=await response.json();value.data.records={status:'error',error:{code:'UNIT_FAILURE',message:'测试详情失败'}};await route.fulfill({json:value})});
  await page.goto('http://127.0.0.1:4175/');await page.getByRole('button',{name:'查询',exact:true}).click();await page.getByText('测试详情失败',{exact:true}).waitFor();
  assert.equal(await page.locator('tbody tr[data-row-key]').count(),7);await page.getByRole('button',{name:'重试',exact:true}).click();await page.getByText('出生医学证明(查询)',{exact:true}).waitFor();assert.equal(await page.locator('tbody tr[data-row-key]').count(),7);
  assert.equal(calls.filter(p=>p==='/api/cases/query').length,1);assert.equal(calls.filter(p=>p==='/api/cases/base').length,1);assert.equal(calls.filter(p=>p==='/api/cases/materials').length,0);
  await page.unroute('**/api/cases/query');
  await page.route('**/api/cases/query',async route=>{const response=await route.fetch();const value=await response.json();value.data.materials={status:'error',error:{code:'UNIT_FAILURE',message:'测试材料失败'}};await route.fulfill({json:value})});
  await page.getByRole('button',{name:'查询',exact:true}).click();await page.getByText('测试材料失败',{exact:true}).waitFor();assert.equal(await page.getByText('出生医学证明(查询)',{exact:true}).count(),1);await page.getByRole('button',{name:'重试',exact:true}).click();await page.getByText('案例未附文件内容，暂不可预览或下载',{exact:true}).waitFor();assert.equal(calls.filter(p=>p==='/api/cases/query').length,2);assert.equal(calls.filter(p=>p==='/api/cases/base').length,1);assert.equal(calls.filter(p=>p==='/api/cases/materials').length,1);
  let originalFailure=true;await page.route('**/api/certificates/original',async route=>{if(originalFailure){originalFailure=false;await route.fulfill({status:502,json:{ok:false,error:{code:'UNIT_FAILURE',message:'测试照面失败'}}})}else await route.continue()});
  await page.locator('.sidebar .ant-menu-item').filter({hasText:'证照查询'}).click();await page.getByRole('button',{name:'查询',exact:true}).click();await page.getByText('测试照面失败',{exact:true}).waitFor();assert.equal(await page.locator('tbody tr[data-row-key]').count(),1);await page.getByRole('button',{name:'重试',exact:true}).click();await page.getByRole('heading',{name:/^常住人口/}).waitFor();
  assert.equal(calls.filter(p=>p==='/api/certificates/query').length,1);assert.equal(calls.filter(p=>p==='/api/certificates/original').length,2);assert.equal(calls.filter(p=>p==='/api/certificates/thumbnail').length,1);
  for(const name of ['办件本','证照查询','证照编码管理']){await page.setViewportSize({width:375,height:950});await page.locator('.sidebar .ant-menu-item').filter({hasText:name}).click();if(name!=='证照编码管理'){await page.getByRole('button',{name:'查询',exact:true}).click();await page.waitForTimeout(150)}const size=await page.evaluate(()=>({w:innerWidth,s:document.documentElement.scrollWidth}));assert(size.s<=size.w+1,name+JSON.stringify(size));}
  console.log(JSON.stringify({passed:['detail retry does not replay materials','material retry preserves detail','original retry does not repeat list or thumbnail','all four pages fit 375px'],requests:calls.length}));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});

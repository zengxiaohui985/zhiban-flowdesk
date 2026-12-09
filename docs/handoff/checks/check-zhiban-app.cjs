const { chromium } = require('/Users/zengxiaohui/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert = require('node:assert/strict');
(async () => {
 const browser = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1080}}), errors=[],external=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith('http://127.0.0.1:4175/'))external.push(r.url())});
  const button=n=>page.getByRole('button',{name:n,exact:true});const nav=n=>page.locator('.sidebar .ant-menu-item').filter({hasText:n}).click();
  const query=async()=>{await Promise.all([page.waitForResponse(r=>r.url().includes('/api/')&&r.request().method()==='POST'),button('查询').click()]);await page.waitForTimeout(150)};
  await page.goto('http://127.0.0.1:4175/');await page.getByRole('heading',{name:'办件查询',exact:true}).waitFor();
  assert.equal(await page.getByLabel('办件编码').inputValue(),'SAMPLE-APPLY-001');
  await query();await page.getByText('出生医学证明(查询)',{exact:true}).waitFor();
  let card=page.locator('.section-card').filter({has:page.getByText('办件材料',{exact:true})});assert.equal(await card.locator('tbody tr[data-row-key]').count(),7);assert.equal(await card.locator('button:enabled').count(),0);
  await page.screenshot({path:'/private/tmp/zhiban-app-case.png',fullPage:true});
  await nav('办件本');await query();assert.equal(await page.locator('tbody tr[data-row-key]').count(),10);assert.equal(await button('查看').filter({visible:true}).count(),10);
  const enabled=page.locator('button').filter({hasText:/^查看$/}).and(page.locator(':enabled'));assert.equal(await enabled.count(),1);await enabled.click();await page.getByRole('heading',{name:'办件查询',exact:true}).waitFor();await page.getByText('出生医学证明(查询)',{exact:true}).waitFor();
  await button('返回办件本').click();assert.equal(await page.getByLabel('身份证号 / 统一社会信用代码',{exact:true}).inputValue(),'SAMPLE-ID-001');assert.equal(await page.locator('tbody tr[data-row-key]').count(),10);
  await page.screenshot({path:'/private/tmp/zhiban-app-book.png',fullPage:true});
  await nav('证照查询');await query();await page.getByText('案例未附缩略图',{exact:true}).waitFor();assert.equal(await page.locator('.records-collapse > .ant-collapse-item').count(),4);assert((await page.locator('.certificate-layout').textContent()).includes('户主'));
  await page.screenshot({path:'/private/tmp/zhiban-app-certificate.png',fullPage:true});
  await page.getByRole('tab',{name:'基础信息',exact:true}).click();assert((await page.locator('.certificate-content').textContent()).includes('SAMPLE-ID-008^SAMPLE-ID-009^SAMPLE-ID-010^SAMPLE-ID-011'));
  await nav('证照编码管理');await button('新增编码').click();await page.getByLabel('证照名称',{exact:true}).fill('UI回归测试');await page.getByLabel('catMainCode',{exact:true}).fill('000000-UI-TEST');await button('保存').click();await page.getByText('UI回归测试',{exact:true}).waitFor();
  await page.reload();await page.getByText('UI回归测试',{exact:true}).waitFor();
  const row=page.getByRole('row').filter({hasText:'UI回归测试'});await row.getByRole('button',{name:'编辑',exact:true}).click();await page.getByLabel('catMainCode',{exact:true}).fill('310105105000100');await button('保存').click();await page.getByText('该证照编码已存在',{exact:true}).waitFor();await button('取消').click();
  await row.getByRole('button',{name:'删除',exact:true}).click();await page.locator('.ant-popconfirm').getByRole('button',{name:'删除',exact:true}).click();await page.getByText('UI回归测试',{exact:true}).waitFor({state:'hidden'});
  await page.screenshot({path:'/private/tmp/zhiban-app-codes.png',fullPage:true});
  await nav('办件查询');await page.getByLabel('办件编码').fill('UNKNOWN-SAMPLE');await query();await page.getByText('当前案例未包含这组查询结果',{exact:true}).waitFor();assert.equal(await page.getByText('出生医学证明(查询)',{exact:true}).count(),0);
  await page.getByLabel('办件编码').fill('SAMPLE-APPLY-001');await query();await page.getByText('出生医学证明(查询)',{exact:true}).waitFor();
  await page.setViewportSize({width:375,height:950});await page.emulateMedia({reducedMotion:'reduce'});await page.waitForTimeout(100);const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(dimensions.scroll<=dimensions.width+1,JSON.stringify(dimensions));
  await page.screenshot({path:'/private/tmp/zhiban-app-mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({passed:['case detail and 7 materials','book 10 rows with matching detail and return state','certificate 1 record and 4 members','independent holder structures','persistent code CRUD, leading zero and duplicate validation','unknown sample is not false empty','375px responsive layout'],errors,externalRequests:external.length,dimensions}));
 } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1)});

const modules = [
  { name: '办件库', items: [['case-query', '办件查询'], ['case-book', '办件本']] },
  { name: '证照库', items: [['cert-query', '证照查询'], ['cert-codes', '证照编码管理']] },
  { name: '出生一件事', items: [['hukou', '户籍核验'], ['person', '人员基本信息'], ['marriage', '婚姻核验'], ['delivery', '分娩信息']] },
];
const pages = Object.fromEntries(modules.flatMap(group => group.items.map(([id, title]) => [id, { title, module: group.name }])));
const state = {
  active: 'case-query', sequence: 0, busy: false, result: null, deliveryRecord: 0,
  drafts: {}, editingCode: null, deletingCode: null,
  codes: [
    { id: 'identity', name: '身份证', code: 'DEMO-ID' },
    { id: 'marriage', name: '结婚证', code: 'DEMO-MARRIAGE' },
    { id: 'household', name: '户口簿', code: 'DEMO-HOUSEHOLD' },
  ],
};
const page = document.getElementById('page');
const navigation = document.getElementById('navigation');
const codeDialog = document.getElementById('code-dialog');
const deleteDialog = document.getElementById('delete-dialog');
const fileDialog = document.getElementById('file-dialog');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const display = value => value === '' || value === null || value === undefined ? '未提供' : String(value);
const dataGrid = entries => `<dl class="data-grid">${entries.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(display(value))}</dd></div>`).join('')}</dl>`;
const panel = (title, body, extra = '') => `<section class="panel"><div class="panel-heading"><h2>${title}</h2>${extra}</div>${body}</section>`;
const field = (name, label, value, short = false) => `<label class="field${short ? ' short' : ''}">${label}<input name="${name}" value="${esc(value)}" autocomplete="off" required></label>`;
const status = label => `<span class="status">${esc(label)}</span>`;
const announce = text => { document.getElementById('announcement').textContent = text; };

function draft(id = state.active) {
  if (!state.drafts[id]) {
    state.drafts[id] = id === 'case-query' ? { applyNo: 'DEMO-CASE-001' }
      : id === 'case-book' ? { holderCode: 'DEMO-ID-001' }
      : id === 'cert-query' ? { holderCode: 'DEMO-ID-001', catId: '' }
      : id === 'marriage' ? { maleName: '演示男方', maleId: 'DEMO-MALE-001', femaleName: '演示女方', femaleId: 'DEMO-FEMALE-001' }
      : { name: '演示人员', idCard: 'DEMO-ID-001' };
  }
  return state.drafts[id];
}

function readDraft() {
  const form = document.getElementById('query-form');
  if (form) state.drafts[state.active] = Object.fromEntries(new FormData(form));
}

function renderNavigation() {
  navigation.innerHTML = modules.map(group => `<div class="nav-group"><div class="nav-heading">${group.name}</div>${group.items.map(([id, title]) => `<button type="button" class="nav-item" data-page="${id}" ${state.active === id ? 'aria-current="page"' : ''}>${title}</button>`).join('')}</div>`).join('');
  document.getElementById('breadcrumb').textContent = `${pages[state.active].module} / ${pages[state.active].title}`;
}

function renderForm() {
  const d = draft();
  let inputs;
  if (state.active === 'case-query') inputs = field('applyNo', '办件编码', d.applyNo);
  else if (state.active === 'case-book') inputs = field('holderCode', '身份证号 / 统一社会信用代码', d.holderCode);
  else if (state.active === 'cert-query') inputs = field('holderCode', '身份证号 / 统一社会信用代码', d.holderCode) + `<label class="field short">证照类型<select name="catId"><option value="">全部证照</option>${state.codes.map(item => `<option value="${esc(item.id)}" ${item.id === d.catId ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>`;
  else if (state.active === 'marriage') inputs = field('maleName', '男方姓名', d.maleName) + field('maleId', '男方身份证号', d.maleId) + field('femaleName', '女方姓名', d.femaleName) + field('femaleId', '女方身份证号', d.femaleId);
  else inputs = field('name', '姓名', d.name, true) + field('idCard', '身份证号', d.idCard);
  return `<form id="query-form" class="query-form${state.active === 'marriage' ? ' marriage' : ''}">${inputs}<button type="submit" class="button primary" id="query-button">查询</button></form>`;
}

function renderPage() {
  renderNavigation();
  const codes = state.active === 'cert-codes';
  page.innerHTML = `<div class="page-heading"><h1>${pages[state.active].title}</h1>${codes ? '<button type="button" class="button primary" data-action="add-code">新增编码</button>' : ''}</div>${codes ? '' : renderForm()}<div id="results" class="result-stack"></div>`;
  renderResults();
}

function caseData(applyNo) {
  return { applyNo, itemName: '演示业务事项', applicant: '演示申请人', status: '办理中', department: '演示受理部门', receivedAt: '2026-11-01 09:20', files: [
    { id: 'demo-material-1', name: '申请材料', source: '办件材料' },
    { id: 'demo-material-2', name: '身份证明', source: '办件材料' },
    { id: 'demo-material-3', name: '关联证明', source: '办件材料' },
  ] };
}

function deliveryData(inputs) {
  const mother = { xm: inputs.name, zjhm: inputs.idCard, csrq: '1995-01-01', sjhm: '示例联系方式', address_huji: '演示户籍地址', address_juzhu: '演示居住地址', zfxm: '演示配偶', zfzjhm: 'DEMO-SPOUSE-001', mcyj: '2026-02-01', sg: 160, yqtz: 52, yc: 2, cc: 1 };
  return [
    { ...mother, fenmianXX: { fmrq: '2026-11-01 09:20', fmcc: 1, fmfsdfl: '3', fmfs: '31', jgname: '演示医疗机构', zyh: 'DEMO-INPATIENT-001', qxname: '演示行政区', ts: '示例代码' }, weichanXXs: [
      { birthorder: '1', xb: '示例代码', csrq: '2026-11-01 09:20', tz: 3200, tc: 50, apgar1: 9, apgar2: 10, apgar3: 10, fmyz: 39, fmyz_days: 273, csyxzmbh: '', gjbm: 'DEMO-NEWBORN-001' },
      { birthorder: '2', xb: '示例代码', csrq: '2026-11-01 09:25', tz: 3100, tc: 49, apgar1: 9, apgar2: 10, apgar3: 10, fmyz: 39, fmyz_days: 273, csyxzmbh: '', gjbm: 'DEMO-NEWBORN-002' },
    ] },
    { ...mother, yc: 1, cc: 0, fenmianXX: { fmrq: '2024-03-01 10:30', fmcc: 1, fmfsdfl: '示例代码', fmfs: '示例代码', jgname: '另一演示医疗机构', zyh: 'DEMO-INPATIENT-002', qxname: '演示行政区', ts: '示例代码' }, weichanXXs: [
      { birthorder: '1', xb: '示例代码', csrq: '2024-03-01 10:30', tz: 3300, tc: 51, apgar1: 9, apgar2: 10, apgar3: 10, fmyz: 40, fmyz_days: 280, csyxzmbh: 'DEMO-BIRTH-CERT-002', gjbm: 'DEMO-NEWBORN-003' },
    ] },
  ];
}

function createResult(inputs) {
  if (state.active === 'case-query') return { inputs, data: caseData(inputs.applyNo) };
  if (state.active === 'case-book') return { inputs, data: [caseData('DEMO-CASE-001'), { ...caseData('DEMO-CASE-002'), status: '已受理' }, { ...caseData('DEMO-CASE-003'), status: '已办结' }].map(record => ({ ...record, holderCode: inputs.holderCode })) };
  if (state.active === 'cert-query') {
    const categories = inputs.catId ? state.codes.filter(item => item.id === inputs.catId) : state.codes;
    return { inputs, data: categories.map((item, i) => ({ ...item, certUuid: `DEMO-CERT-UUID-${i + 1}`, certNo: `DEMO-CERT-${i + 1}`, holderName: '演示持有人', holderCode: inputs.holderCode, issuer: '演示签发机构', issueDate: '2026-01-01' })) };
  }
  if (state.active === 'delivery') return { inputs, data: deliveryData(inputs) };
  return { inputs, data: {} };
}

function renderCase(result) {
  const d = result.data;
  return panel('办件数据', dataGrid([['办件编码', d.applyNo], ['事项名称', d.itemName], ['申请人', d.applicant], ['办理状态', d.status], ['受理部门', d.department], ['收件时间', d.receivedAt]]))
    + panel('办件材料', `<div class="table-wrap"><table class="data-table"><thead><tr><th>材料名称</th><th>来源</th><th>操作</th></tr></thead><tbody>${d.files.map(file => `<tr><td>${file.name}</td><td>${file.source}</td><td><div class="actions"><button type="button" class="text-button" data-preview="material" data-title="${file.name}">预览</button><button type="button" class="text-button" data-download-material="${file.name}">下载</button></div></td></tr>`).join('')}</tbody></table></div>`);
}

function renderBook(result) {
  return panel('办件列表', `<div class="table-wrap"><table class="data-table"><thead><tr><th>办件编码</th><th>事项名称</th><th>申请人</th><th>办理状态</th><th>收件时间</th><th>操作</th></tr></thead><tbody>${result.data.map(r => `<tr><td class="code-cell">${r.applyNo}</td><td>${r.itemName}</td><td>${r.applicant}</td><td>${status(r.status)}</td><td class="nowrap">${r.receivedAt}</td><td><button type="button" class="text-button" data-case="${r.applyNo}">查看</button></td></tr>`).join('')}</tbody></table></div>`, `<span class="muted">${esc(result.inputs.holderCode)}</span>`);
}

function renderCertificates(result) {
  if (!result.data.length) return panel('证照信息', '<div class="empty">暂无证照</div>');
  return result.data.map(cert => panel(esc(cert.name), `<div class="certificate"><div>${dataGrid([['持有人', cert.holderName], ['证件号码', cert.holderCode], ['证照编号', cert.certNo], ['签发机关', cert.issuer], ['签发日期', cert.issueDate], ['证照编码', cert.code]])}</div><button type="button" class="certificate-image" data-preview="certificate" data-title="${esc(cert.name)}" aria-label="查看${esc(cert.name)}缩略图"><img src="./assets/certificate-demo.svg" alt="${esc(cert.name)}示例缩略图"></button></div>`)).join('');
}

function renderCodes() {
  return panel('证照编码', state.codes.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>证照名称</th><th>catMainCode</th><th>操作</th></tr></thead><tbody>${state.codes.map(item => `<tr><td>${esc(item.name)}</td><td class="code-cell">${esc(item.code)}</td><td><div class="actions"><button type="button" class="text-button" data-edit-code="${esc(item.id)}">编辑</button><button type="button" class="text-button danger" data-delete-code="${esc(item.id)}">删除</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">暂无证照编码</div>');
}

function renderPerson(result) {
  const d = result.inputs;
  return panel('人员基本信息', dataGrid([['姓名', d.name], ['身份证号', d.idCard], ['出生日期', '1995-01-01'], ['民族', '示例民族'], ['联系电话', '示例联系方式'], ['户籍地址', '演示户籍地址'], ['居住地址', '演示居住地址'], ['人员状态', '示例状态']]));
}

function renderDelivery(result) {
  const records = result.data;
  const record = records[state.deliveryRecord];
  if (!record) return panel('分娩信息', '<div class="empty">暂无分娩记录</div>');
  const f = record.fenmianXX;
  return `<div class="record-selector" aria-label="选择分娩记录">${records.map((r, i) => `<button type="button" class="record-button" data-record="${i}" aria-pressed="${i === state.deliveryRecord}">记录 ${i + 1} · ${esc(r.fenmianXX.fmrq.split(' ')[0])}</button>`).join('')}</div>`
    + panel('产妇信息', dataGrid([['姓名', record.xm], ['身份证号', record.zjhm], ['出生日期', record.csrq], ['联系电话', record.sjhm], ['户籍地址', record.address_huji], ['居住地址', record.address_juzhu]]))
    + `<div class="two-columns">${panel('孕产信息', dataGrid([['末次月经', record.mcyj], ['身高（cm）', record.sg], ['孕前体重（kg）', record.yqtz], ['孕次', record.yc], ['产次', record.cc]]))}${panel('配偶信息', dataGrid([['姓名', record.zfxm], ['身份证号', record.zfzjhm]]))}</div>`
    + panel('分娩记录', dataGrid([['分娩时间', f.fmrq], ['分娩机构', f.jgname], ['住院号', f.zyh], ['机构所在区', f.qxname], ['分娩方式代码', f.fmfs], ['分娩方式大类代码', f.fmfsdfl], ['fmcc', f.fmcc], ['ts', f.ts]]))
    + panel(`新生儿信息<span class="count">${record.weichanXXs.length} 条</span>`, `<div class="newborns">${record.weichanXXs.map((child, i) => `<section class="newborn"><h3>新生儿 ${i + 1}</h3>${dataGrid([['出生顺序', child.birthorder], ['出生时间', child.csrq], ['性别代码', child.xb], ['出生体重（g）', child.tz], ['出生身长（cm）', child.tc], ['分娩孕周', child.fmyz], ['fmyz_days', child.fmyz_days], ['Apgar 1 / 2 / 3', `${child.apgar1} / ${child.apgar2} / ${child.apgar3}`], ['出生医学证明编号', child.csyxzmbh], ['gjbm', child.gjbm]])}</section>`).join('')}</div>`);
}

function renderResults() {
  const results = document.getElementById('results');
  if (state.active === 'cert-codes') { results.innerHTML = renderCodes(); return; }
  const r = state.result;
  if (!r) { results.innerHTML = '<div class="empty">请输入条件查询</div>'; return; }
  if (state.active === 'case-query') results.innerHTML = renderCase(r);
  else if (state.active === 'case-book') results.innerHTML = renderBook(r);
  else if (state.active === 'cert-query') results.innerHTML = renderCertificates(r);
  else if (state.active === 'person') results.innerHTML = renderPerson(r);
  else if (state.active === 'delivery') results.innerHTML = renderDelivery(r);
  else if (state.active === 'hukou') results.innerHTML = panel('户籍信息', dataGrid([['姓名', r.inputs.name], ['身份证号', r.inputs.idCard], ['户别类型', '家庭户（示例）'], ['户籍地址', '演示户籍地址'], ['核验结果', '信息一致（示例）']]));
  else if (state.active === 'marriage') results.innerHTML = panel('婚姻核验结果', dataGrid([['男方姓名', r.inputs.maleName], ['男方身份证号', r.inputs.maleId], ['女方姓名', r.inputs.femaleName], ['女方身份证号', r.inputs.femaleId], ['核验结果', '信息一致（示例）'], ['结婚时间', '2024-06-01']]));
}

function selectPage(id) {
  readDraft(); state.sequence++; state.busy = false; state.active = id; state.result = null; state.deliveryRecord = 0; renderPage();
}

function clearResult() {
  state.sequence++; state.result = null; state.busy = false;
  const button = document.getElementById('query-button');
  if (button) { button.disabled = false; button.textContent = '查询'; }
  renderResults();
}

async function query() {
  if (state.busy) return;
  const form = document.getElementById('query-form');
  if (!form.reportValidity()) return;
  readDraft();
  const inputs = { ...draft() };
  const sequence = ++state.sequence;
  const active = state.active;
  state.busy = true; state.result = null; state.deliveryRecord = 0;
  renderResults();
  const button = document.getElementById('query-button');
  button.disabled = true; button.textContent = '查询中…';
  await new Promise(resolve => setTimeout(resolve, 280));
  if (state.sequence !== sequence || state.active !== active) return;
  state.result = createResult(inputs); state.busy = false;
  button.disabled = false; button.textContent = '查询'; renderResults(); announce('查询完成');
}

function invalidateCategory(id) {
  const queryDraft = state.drafts['cert-query'];
  if (queryDraft?.catId === id) queryDraft.catId = '';
}

function editCode(id = null) {
  state.editingCode = id;
  const item = id ? state.codes.find(row => row.id === id) : { name: '', code: '' };
  const form = document.getElementById('code-form');
  form.elements.name.value = item.name;
  form.elements.code.value = item.code;
  document.getElementById('code-dialog-title').textContent = id ? '编辑证照编码' : '新增证照编码';
  document.getElementById('code-error').hidden = true;
  codeDialog.showModal();
}

document.addEventListener('input', event => {
  if (event.target.closest('#query-form')) { readDraft(); clearResult(); }
});
document.addEventListener('change', event => {
  if (event.target.closest('#query-form')) { readDraft(); clearResult(); }
});
document.addEventListener('submit', event => {
  if (event.target.id === 'query-form') { event.preventDefault(); query(); }
  if (event.target.id === 'code-form') {
    event.preventDefault();
    const form = event.target;
    const name = form.elements.name.value.trim();
    const code = form.elements.code.value.trim();
    if (!name || !code || state.codes.some(row => row.id !== state.editingCode && row.code === code)) {
      const error = document.getElementById('code-error'); error.hidden = false; error.textContent = !name || !code ? '请填写名称和编码' : '该编码已存在'; return;
    }
    if (state.editingCode) {
      const item = state.codes.find(row => row.id === state.editingCode);
      if (item.code !== code) invalidateCategory(item.id);
      Object.assign(item, { name, code });
    } else state.codes.push({ id: `category-${++state.sequence}`, name, code });
    codeDialog.close(); renderResults(); announce('证照编码已保存');
  }
});
document.addEventListener('click', event => {
  const control = event.target.closest('button');
  if (!control || control.disabled) return;
  if (control.dataset.page) { selectPage(control.dataset.page); return; }
  if (control.dataset.case) { selectPage('case-query'); state.drafts['case-query'] = { applyNo: control.dataset.case }; renderPage(); query(); return; }
  if (control.dataset.preview) {
    document.getElementById('file-title').textContent = control.dataset.title;
    document.getElementById('file-image').src = `./assets/${control.dataset.preview === 'certificate' ? 'certificate' : 'material'}-demo.svg`;
    fileDialog.showModal(); return;
  }
  if (control.dataset.downloadMaterial) {
    const name = control.dataset.downloadMaterial;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 660"><rect width="560" height="660" fill="#fff"/><text x="280" y="100" text-anchor="middle" font-size="24" fill="#22324c">${esc(name)}</text><text x="280" y="330" text-anchor="middle" font-size="18" fill="#64748b">虚构示例 · 无真实业务数据</text></svg>`;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const link = document.createElement('a'); link.href = url; link.download = `${name}-示例.svg`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    announce('示例材料已下载'); return;
  }
  if (control.dataset.editCode) { editCode(control.dataset.editCode); return; }
  if (control.dataset.deleteCode) {
    state.deletingCode = control.dataset.deleteCode;
    const item = state.codes.find(row => row.id === state.deletingCode);
    document.getElementById('delete-description').textContent = `删除“${item.name}”及其编码？`;
    deleteDialog.showModal(); return;
  }
  if (control.dataset.record !== undefined) { state.deliveryRecord = Number(control.dataset.record); renderResults(); return; }
  switch (control.dataset.action) {
    case 'add-code': editCode(); break;
    case 'close-code': codeDialog.close(); break;
    case 'cancel-delete': deleteDialog.close(); break;
    case 'confirm-delete': invalidateCategory(state.deletingCode); state.codes = state.codes.filter(row => row.id !== state.deletingCode); deleteDialog.close(); renderResults(); announce('证照编码已删除'); break;
    case 'close-file': fileDialog.close(); break;
  }
});

state.result = createResult(draft());
renderPage();

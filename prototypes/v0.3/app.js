const modules = [
  { name: '办件库', items: [['case-query', '办件查询'], ['case-book', '办件本']] },
  { name: '证照库', items: [['cert-query', '证照查询'], ['cert-codes', '证照编码管理']] },
  { name: '出生一件事', items: [['hukou', '户籍核验'], ['person', '人员基本信息'], ['marriage', '婚姻核验'], ['delivery', '分娩信息']] },
];
const pages = Object.fromEntries(modules.flatMap(group => group.items.map(([id, title]) => [id, { title, module: group.name }])));
const state = {
  active: 'case-query', sequence: 0, busy: false, result: null, deliveryRecord: 0,
  drafts: {}, editingCode: null, deletingCode: null,
  caseRecord: 0, bookPage: 1, bookPageSize: window.CaseFixtures.defaults.pageSize, bookReturn: null,
  certSelected: 0, certTab: 'original',
  codes: [
    { id: 'identity', name: '身份证', code: '' },
    { id: 'marriage', name: '结婚证', code: '' },
    { id: 'household', name: '户口簿', code: '310105105000100' },
  ],
};
const page = document.getElementById('page');
const navigation = document.getElementById('navigation');
const codeDialog = document.getElementById('code-dialog');
const deleteDialog = document.getElementById('delete-dialog');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const display = value => value === '' || value === null || value === undefined ? '未提供' : String(value);
const dataGrid = entries => `<dl class="data-grid">${entries.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(display(value))}</dd></div>`).join('')}</dl>`;
const panel = (title, body, extra = '') => `<section class="panel"><div class="panel-heading"><h2>${title}</h2>${extra}</div>${body}</section>`;
const field = (name, label, value, short = false) => `<label class="field${short ? ' short' : ''}">${label}<input name="${name}" value="${esc(value)}" autocomplete="off" required></label>`;
const status = label => `<span class="status">${esc(label)}</span>`;
const announce = text => { document.getElementById('announcement').textContent = text; };

function draft(id = state.active) {
  if (!state.drafts[id]) {
    state.drafts[id] = id === 'case-query' ? { applyNo: window.CaseFixtures.defaults.applyNo }
      : id === 'case-book' ? { holderCode: window.CaseFixtures.defaults.targetNo }
      : id === 'cert-query' ? { holderCode: window.CertificateFixtures.defaults.holderCode, catId: 'household' }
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
  document.getElementById('data-source').textContent = pages[state.active].module === '出生一件事' ? '原型 · 示例数据' : '原型 · 脱敏案例';
}

function renderForm() {
  const d = draft();
  let inputs;
  if (state.active === 'case-query') inputs = field('applyNo', '办件编码', d.applyNo);
  else if (state.active === 'case-book') inputs = field('holderCode', '身份证号 / 统一社会信用代码', d.holderCode);
  else if (state.active === 'cert-query') inputs = field('holderCode', '身份证号 / 统一社会信用代码', d.holderCode) + `<label class="field short">证照类型<select name="catId" aria-label="证照类型"><option value="">全部证照</option>${state.codes.filter(item => item.code).map(item => `<option value="${esc(item.id)}" ${item.id === d.catId ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>`;
  else if (state.active === 'marriage') inputs = field('maleName', '男方姓名', d.maleName) + field('maleId', '男方身份证号', d.maleId) + field('femaleName', '女方姓名', d.femaleName) + field('femaleId', '女方身份证号', d.femaleId);
  else inputs = field('name', '姓名', d.name, true) + field('idCard', '身份证号', d.idCard);
  return `<form id="query-form" class="query-form${state.active === 'marriage' ? ' marriage' : ''}">${inputs}<button type="submit" class="button primary" id="query-button">查询</button></form>`;
}

function renderPage() {
  renderNavigation();
  const codes = state.active === 'cert-codes';
  page.innerHTML = `<div class="page-heading"><h1>${pages[state.active].title}</h1>${codes ? '<button type="button" class="button primary" data-action="add-code">新增编码</button>' : state.active === 'case-query' && state.bookReturn ? '<button type="button" class="button" data-action="back-book">返回办件本</button>' : ''}</div>${codes ? '' : renderForm()}<div id="results" class="result-stack"></div>`;
  renderResults();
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
  if (state.active === 'case-query') return { inputs, response: window.CaseFixtures.query(inputs.applyNo), materials: {} };
  if (state.active === 'case-book') return { inputs, response: window.CaseFixtures.list({ targetNo: inputs.holderCode, pageNo: state.bookPage, pageSize: state.bookPageSize }) };
  if (state.active === 'cert-query') {
    const category = state.codes.find(item => item.id === inputs.catId);
    const data = window.CertificateFixtures.query({ holderCode: inputs.holderCode, catMainCode: category?.code });
    return { inputs, data, resources: {} };
  }
  if (state.active === 'delivery') return { inputs, data: deliveryData(inputs) };
  return { inputs, data: {} };
}

const fieldLabels = {
  applyNo: '办件编码', applyId: '办件标识', itemName: '事项名称', itemCode: '事项编码',
  targetName: '办理对象', targetLicenseNo: '办理对象证件号', licenseNo: '申请人证件号', username: '申请人', mobile: '联系电话',
  status: '业务状态', displayStatus: '展示状态', opDepartName: '办理部门', opTime: '操作时间', sbTime: '申报时间',
  parentApplyNo: '父办件编码', resultExplain: '办理说明', extInfo: '扩展信息',
  HOLDERNAME: '持有人姓名', HOLDERCODE: '持有人证件号码', CERTCODE: '证照编号', MAKEDEPART: '签发机关', MAKEDAY: '签发日期',
  VALIDSTARTDAY: '有效期起', VALIDENDDAY: '有效期止', SADDR: '地址', HOLDERTYPE: '持有人类型',
  XM: '姓名', SFZJBH: '身份证号', CSRQ: '出生日期', XB: '性别', MZ: '民族',
  EXTENDDATA: '扩展信息', CZRK: '常住人口', ZZBD: '住址变动', DJSX: '登记事项',
  HZHYHZGX: '与户主关系', BDHDZZ: '变动后地址', BDRQ: '变动日期',
  MOTHER_NAME: '母亲姓名', MOTHER_ID_NUMBER: '母亲证件号码', FATHER_NAME: '父亲姓名', FATHER_ID_NUMBER: '父亲证件号码',
  NEONATAL_NAME: '新生儿姓名', TIME_OF_BIRTH: '出生时间', ADDRESS_LIVE: '居住地址',
  MOTHER_AGE: '母亲年龄', MOTHER_DATE_OF_BIRTH: '母亲出生日期', MOTHER_NATIONAITY: '母亲国籍代码', MOTHER_ETHNIC_GROUP: '母亲民族代码',
  Mother_Address: '母亲地址', MOTHER_ID_TYPE: '母亲证件类型代码', MOTHER_ID_TYPE_OTHER: '母亲其他证件类型', MOTHER_WOKING_UNIT: '母亲工作单位', MOTHER_EDUCATION: '母亲文化程度代码', MOTHER_OCCUPATION: '母亲职业代码', MOTHER_CONTECT_NUM: '母亲联系电话',
  FATHER_AGE: '父亲年龄', FATHER_DATE_OF_BIRTH: '父亲出生日期', FATHER_NATIONAITY: '父亲国籍代码', FATHER_ETHNIC_GROUP: '父亲民族代码',
  Father_Address: '父亲地址', FATHER_ID_TYPE: '父亲证件类型代码', FATHER_ID_TYPE_OTHER: '父亲其他证件类型', FATHER_WOKING_UNIT: '父亲工作单位', FATHER_EDUCATION: '父亲文化程度代码', FATHER_OCCUPATION: '父亲职业代码', FATHER_CONTECT_NUM: '父亲联系电话',
  GENDER: '新生儿性别代码', GESTATIONAL_AGE: '孕周', GESTATIONAL_DAYS: '孕天数', BIRTH_WEIGHT: '出生体重', BIRTH_LENGTH: '出生身长', BIRTH_SEQEUNCE: '出生顺序',
  MEDICAL_INSTITUTIONS: '医疗机构代码', MEDICAL_INSTITUTIONS_NAME: '医疗机构名称', HOSPITAL_NUM: '住院号', BIRTH_ATTENDANTS: '接生人员',
  SHR_NAME: '收件人姓名', SHR_PHONE: '收件人电话', SHR_XXDZ: '收件详细地址', SHR_ZIP: '收件邮编',
  holderList: '持有人明细', holderCodes: '持有人证件号', holderNames: '持有人姓名', certLabel: '证照标签', businessCode: 'businessCode', catFormatCode: '证照版式编码', updateTime: '更新时间戳',
};
const labelOf = key => fieldLabels[key] || key;
const neutralStatus = value => `<span class="neutral-tag">${esc(display(value))}</span>`;
function renderStructured(value, depth = 0) {
  if (value === null || value === undefined || value === '') return '<span class="muted">未提供</span>';
  if (depth > 5) return `<pre>${esc(JSON.stringify(value, null, 2))}</pre>`;
  if (Array.isArray(value)) {
    if (!value.length) return '<span class="muted">暂无记录</span>';
    if (value.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
      const keys = [...new Set(value.flatMap(item => Object.keys(item)))];
      if (keys.length <= 5 && value.every(item => Object.values(item).every(v => v === null || typeof v !== 'object'))) {
        return `<div class="table-wrap"><table class="data-table"><thead><tr>${keys.map(k => `<th>${esc(labelOf(k))}</th>`).join('')}</tr></thead><tbody>${value.map(item => `<tr>${keys.map(k => `<td>${esc(display(item[k]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      }
    }
    return value.map((item, index) => `<details class="object-record" ${index === 0 ? 'open' : ''}><summary>第 ${index + 1} 条${item && typeof item === 'object' && item.XM ? ` · ${esc(item.XM)}` : ''}</summary>${renderStructured(item, depth + 1)}</details>`).join('');
  }
  if (typeof value !== 'object') return esc(display(value));
  if (Object.hasOwn(value, 'XM') && Object.hasOwn(value, 'SFZJBH')) {
    const preferred = ['XM', 'SFZJBH', 'CSRQ', 'XB', 'HZHYHZGX'];
    const core = preferred.filter(key => Object.hasOwn(value, key)).map(key => [labelOf(key), value[key]]);
    const remaining = Object.fromEntries(Object.entries(value).filter(([key]) => !preferred.includes(key)));
    return dataGrid(core) + `<details class="detail-fold"><summary>更多成员信息</summary>${renderStructured(remaining, depth + 1)}</details>`;
  }
  const primitive = Object.entries(value).filter(([, v]) => v === null || typeof v !== 'object');
  const nested = Object.entries(value).filter(([, v]) => v && typeof v === 'object');
  if (!primitive.length && !nested.length) return '<span class="muted">暂无数据</span>';
  return `<div class="structured">${primitive.length ? dataGrid(primitive.map(([key, v]) => [labelOf(key), v])) : ''}${nested.map(([key, v]) => `<section><h3>${esc(labelOf(key))}${Array.isArray(v) ? `（${v.length} 条）` : ''}</h3>${renderStructured(v, depth + 1)}</section>`).join('')}</div>`;
}

function renderCase(result) {
  const records = result.response.data;
  if (!records.length) return panel('办件数据', '<div class="empty">该编码未提供办件详情案例</div>');
  const d = records[state.caseRecord] || records[0];
  const materialResponse = result.materials[d.applyNo] || (result.materials[d.applyNo] = window.CaseFixtures.materials(d.applyNo));
  const files = materialResponse.data;
  const knownKeys = new Set(['applyNo', 'itemName', 'targetName', 'targetLicenseNo', 'username', 'licenseNo', 'status', 'displayStatus', 'opDepartName', 'sbTime', 'opTime', 'info']);
  const more = Object.fromEntries(Object.entries(d).filter(([key]) => !knownKeys.has(key)));
  return (records.length > 1 ? `<label class="record-picker">办件记录<select id="case-record" aria-label="办件记录">${records.map((r, i) => `<option value="${i}" ${i === state.caseRecord ? 'selected' : ''}>${esc(r.applyNo)} · ${esc(r.itemName)}</option>`).join('')}</select></label>` : '')
    + panel('办件数据', dataGrid([['办件编码', d.applyNo], ['事项名称', d.itemName], ['办理对象', d.targetName], ['办理对象证件号', d.targetLicenseNo], ['申请人', d.username], ['申请人证件号', d.licenseNo], ['展示状态', d.displayStatus], ['业务状态', d.status], ['办理部门', d.opDepartName], ['申报时间', d.sbTime], ['操作时间', d.opTime]]) + `<details class="detail-fold"><summary>其他办件数据</summary>${renderStructured(more)}</details>`)
    + panel('办件材料', files.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>材料名称</th><th>文件名称</th><th>状态</th><th>操作时间</th><th>意见</th><th>操作</th></tr></thead><tbody>${files.map(file => `<tr><td class="material-name">${esc(file.stuffName)}</td><td class="file-name">${esc(file.filename)}</td><td>${esc(display(file.status))}</td><td class="nowrap">${esc(display(file.opTime))}</td><td>${esc(display(file.suggestion))}</td><td><div class="actions"><button type="button" class="text-button" data-stuff-id="${esc(file.stuffId)}" title="案例未附文件" disabled>预览</button><button type="button" class="text-button" data-stuff-id="${esc(file.stuffId)}" title="案例未附文件" disabled>下载</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">暂无材料案例</div>', `<span class="muted">${files.length} 个文件 · 案例未附文件</span>`)
    + panel('申报信息', renderStructured(d.info || {}));
}

function renderBook(result) {
  const d = result.response.data;
  if (!d.apply.length) return panel('办件列表', '<div class="empty">该查询条件未提供办件本案例</div>');
  const currentPage = result.pageNo || state.bookPage;
  const availableDetails = window.CaseFixtures.metadata.availableDetailApplyNos;
  return panel('办件列表', `<div class="table-wrap"><table class="data-table"><thead><tr><th>办件编码</th><th>事项名称</th><th>办理对象</th><th>状态</th><th>办理部门</th><th>申报时间</th><th>操作</th></tr></thead><tbody>${d.apply.map(r => `<tr><td class="code-cell">${esc(r.applyNo)}</td><td>${esc(r.itemName)}</td><td>${esc(r.targetName)}</td><td>${neutralStatus(r.displayStatus || r.status)}</td><td>${esc(display(r.opDepartName))}</td><td class="nowrap">${esc(display(r.sbTime))}</td><td><button type="button" class="text-button" data-case="${esc(r.applyNo)}" ${availableDetails.includes(r.applyNo) ? '' : 'disabled title="未提供此办件详情案例"'}>查看</button></td></tr>`).join('')}</tbody></table></div><div class="pager"><span>本页 ${d.apply.length} 条 / 共 ${d.totalCount} 条</span><div class="pager-controls"><label>每页 <select id="book-page-size" aria-label="每页条数" disabled title="案例仅提供一组分页请求">${[10, 20, 50].map(n => `<option value="${n}" ${state.bookPageSize === n ? 'selected' : ''}>${n} 条</option>`).join('')}</select></label><button type="button" class="button" disabled>上一页</button><span>第 ${currentPage} / ${d.totalPage} 页</span><button type="button" class="button" disabled title="案例未提供后续页">下一页</button></div></div>`, `<span class="query-context">${esc(result.inputs.holderCode)}</span>`);
}

function certTitle(cert) { return state.codes.find(item => item.code && item.code === cert.catMainCode)?.name || `未维护类型 · ${cert.catMainCode}`; }
function certResources(result, cert) {
  const resource = result.resources[cert.certUuid] || (result.resources[cert.certUuid] = {});
  if (!resource.original) {
    try {
      resource.original = { status: 'ready', data: window.CertificateFixtures.original(cert.certUuid) };
    } catch {
      resource.original = { status: 'error' };
    }
  }
  if (!resource.thumbnail) resource.thumbnail = { status: 'unprovided' };
  return resource;
}
function renderOriginal(original) {
  const preferred = ['HOLDERNAME', 'HOLDERCODE', 'CERTCODE', 'MAKEDEPART', 'MAKEDAY', 'VALIDSTARTDAY', 'VALIDENDDAY', 'SADDR'];
  const core = preferred.filter(key => Object.hasOwn(original, key)).map(key => [labelOf(key), original[key]]);
  const remaining = Object.fromEntries(Object.entries(original).filter(([key, value]) => !preferred.includes(key) && (value === null || typeof value !== 'object')));
  const nested = Object.fromEntries(Object.entries(original).filter(([, value]) => value && typeof value === 'object'));
  return `<div class="structured">${core.length ? dataGrid(core) : ''}${Object.keys(remaining).length ? `<details class="detail-fold"><summary>其他照面信息</summary>${renderStructured(remaining)}</details>` : ''}${renderStructured(nested)}</div>`;
}
function renderCertificates(result) {
  if (!result.data.length) return panel('证照信息', '<div class="empty">该查询条件未提供证照案例</div>');
  const cert = result.data[state.certSelected] || result.data[0];
  const resource = certResources(result, cert);
  const shown = new Set(['catMainCode', 'certCode', 'certUuid', 'makeDepart', 'makeDay', 'validStartDay', 'validEndDay', 'status', 'holderNames', 'holderCodes', 'fileType', 'holderList']);
  const remaining = Object.fromEntries(Object.entries(cert).filter(([key]) => !shown.has(key)));
  const basic = dataGrid([['证照类型', certTitle(cert)], ['证照编号', cert.certCode], ['证照类型编码', cert.catMainCode], ['证照标识', cert.certUuid], ['签发机关', cert.makeDepart], ['签发日期', cert.makeDay], ['有效期起', cert.validStartDay], ['有效期止', cert.validEndDay], ['证照状态', cert.status], ['持有人名称', cert.holderNames], ['持有人证件号', cert.holderCodes], ['文件类型', cert.fileType]]) + `<details class="detail-fold"><summary>其他基础信息</summary>${renderStructured(remaining)}</details><details class="detail-fold"><summary>持有人明细（${cert.holderList?.length || 0} 条）</summary>${renderStructured(cert.holderList || [])}</details>`;
  const originalView = resource.original.status === 'error' ? '<div class="inline-error">照面信息获取失败，基础信息仍可查看。<button type="button" class="text-button" data-action="retry-original">重新获取照面</button></div>' : renderOriginal(resource.original.data);
  const thumbnail = '<div class="empty missing-file">案例未附缩略图</div>';
  const list = `<div class="table-wrap"><table class="data-table cert-list"><thead><tr><th>证照名称</th><th>证照编号</th><th>状态</th><th>签发机关</th><th>签发日期</th><th>操作</th></tr></thead><tbody>${result.data.map((item, index) => `<tr class="${index === state.certSelected ? 'is-selected' : ''}"><td>${esc(certTitle(item))}</td><td class="code-cell">${esc(item.certCode)}</td><td>${neutralStatus(item.status)}</td><td>${esc(item.makeDepart)}</td><td>${esc(item.makeDay)}</td><td><button type="button" class="text-button" data-select-cert="${index}">${index === state.certSelected ? '已选中' : '查看'}</button></td></tr>`).join('')}</tbody></table></div>`;
  return panel(`证照列表<span class="count">${result.data.length} 份</span>`, list)
    + panel(esc(certTitle(cert)), `<div class="detail-tabs" role="tablist" aria-label="证照详情"><button type="button" class="detail-tab" role="tab" id="cert-tab-original" aria-controls="cert-detail-content" aria-selected="${state.certTab === 'original'}" data-cert-tab="original">照面信息</button><button type="button" class="detail-tab" role="tab" id="cert-tab-base" aria-controls="cert-detail-content" aria-selected="${state.certTab === 'base'}" data-cert-tab="base">基础信息</button></div><div class="certificate-detail"><div id="cert-detail-content" role="tabpanel" aria-labelledby="cert-tab-${state.certTab}">${state.certTab === 'base' ? basic : originalView}</div><aside class="thumbnail-block"><h3>缩略图</h3>${thumbnail}</aside></div>`);
}

function renderCodes() {
  return panel('证照编码', state.codes.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>证照名称</th><th>catMainCode</th><th>配置状态</th><th>操作</th></tr></thead><tbody>${state.codes.map(item => `<tr><td>${esc(item.name)}</td><td class="code-cell">${item.code ? esc(item.code) : '待补充'}</td><td class="code-state">${item.code ? '已配置' : '待补充编码'}</td><td><div class="actions"><button type="button" class="text-button" data-edit-code="${esc(item.id)}">编辑</button><button type="button" class="text-button danger" data-delete-code="${esc(item.id)}">删除</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">暂无证照编码</div>');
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
  readDraft(); state.sequence++; state.busy = false; state.active = id; state.result = null; state.deliveryRecord = 0; state.caseRecord = 0; state.certSelected = 0; state.certTab = 'original'; state.bookReturn = null; renderPage();
}

function clearResult() {
  state.sequence++; state.result = null; state.busy = false;
  const button = document.getElementById('query-button');
  if (button) { button.disabled = false; button.textContent = '查询'; }
  renderResults();
}

async function query({ pageNo = 1 } = {}) {
  if (state.busy) return;
  const form = document.getElementById('query-form');
  if (!form.reportValidity()) return;
  readDraft();
  const inputs = { ...draft() };
  const sequence = ++state.sequence;
  const active = state.active;
  if (active === 'case-book') state.bookPage = pageNo;
  state.busy = true; state.result = null; state.deliveryRecord = 0; state.caseRecord = 0; state.certSelected = 0; state.certTab = 'original';
  renderResults();
  const button = document.getElementById('query-button');
  button.disabled = true; button.textContent = '查询中…';
  await new Promise(resolve => setTimeout(resolve, 280));
  if (state.sequence !== sequence || state.active !== active) return;
  state.result = createResult(inputs); state.busy = false;
  if (active === 'case-book') state.result.pageNo = pageNo;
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
  if (event.target.id === 'book-page-size') { state.bookPageSize = Number(event.target.value); query(); }
  if (event.target.id === 'case-record') { state.caseRecord = Number(event.target.value); renderResults(); }
});
document.addEventListener('keydown', event => {
  if (!event.target.matches('.detail-tab') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  state.certTab = event.key === 'Home' ? 'original' : event.key === 'End' ? 'base' : state.certTab === 'original' ? 'base' : 'original';
  renderResults(); document.getElementById(`cert-tab-${state.certTab}`).focus();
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
  if (control.dataset.case) {
    const snapshot = state.active === 'case-book' ? { result: JSON.parse(JSON.stringify(state.result)), pageNo: state.bookPage, pageSize: state.bookPageSize } : null;
    selectPage('case-query'); state.bookReturn = snapshot; state.drafts['case-query'] = { applyNo: control.dataset.case }; renderPage(); query(); return;
  }
  if (control.dataset.selectCert !== undefined) { state.certSelected = Number(control.dataset.selectCert); renderResults(); return; }
  if (control.dataset.certTab) { state.certTab = control.dataset.certTab; renderResults(); return; }
  if (control.dataset.editCode) { editCode(control.dataset.editCode); return; }
  if (control.dataset.deleteCode) {
    state.deletingCode = control.dataset.deleteCode;
    const item = state.codes.find(row => row.id === state.deletingCode);
    document.getElementById('delete-description').textContent = `删除“${item.name}”及其编码？`;
    deleteDialog.showModal(); return;
  }
  if (control.dataset.record !== undefined) { state.deliveryRecord = Number(control.dataset.record); renderResults(); return; }
  switch (control.dataset.action) {
    case 'back-book': {
      const snapshot = state.bookReturn;
      if (!snapshot) break;
      readDraft(); state.sequence++; state.busy = false; state.active = 'case-book'; state.result = snapshot.result;
      state.drafts['case-book'] = { ...snapshot.result.inputs }; state.bookPage = snapshot.pageNo; state.bookPageSize = snapshot.pageSize;
      state.bookReturn = null; renderPage(); break;
    }
    case 'retry-original': {
      const cert = state.result.data[state.certSelected];
      delete state.result.resources[cert.certUuid].original; renderResults(); break;
    }
    case 'add-code': editCode(); break;
    case 'close-code': codeDialog.close(); break;
    case 'cancel-delete': deleteDialog.close(); break;
    case 'confirm-delete': invalidateCategory(state.deletingCode); state.codes = state.codes.filter(row => row.id !== state.deletingCode); deleteDialog.close(); renderResults(); announce('证照编码已删除'); break;
  }
});

state.result = createResult(draft());
renderPage();

import { useEffect } from 'react';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  MinusCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { Button, Divider, Empty, Form, Input, Modal, Popconfirm, Select, Space, Tag } from 'antd';
import {
  BIRTH_E2E_EDUCATION_OPTIONS,
  BIRTH_E2E_REQUIRED_FILL_FIELDS,
  DEFAULT_BIRTH_E2E_FILL_DATA,
  getMissingBirthE2eFillFields,
  resolveBirthE2eEducation,
  type BirthE2ePair,
  type BirthE2ePairInput,
  type LoginAccount,
} from '@zhiban/contracts';

function cleanAccountName(name: string) {
  return name.replace(/[（(]\s*(?:个人|法人)\s*[）)]/g, '').trim();
}

export function BirthE2ePairModal({
  open,
  pairs,
  accounts,
  editingPair,
  saving,
  onSelectEdit,
  onStartNew,
  onSave,
  onRemove,
  onClose,
}: {
  open: boolean;
  pairs: BirthE2ePair[];
  accounts: LoginAccount[];
  editingPair: BirthE2ePair | null;
  saving: boolean;
  onSelectEdit: (pair: BirthE2ePair) => void;
  onStartNew: () => void;
  onSave: (values: BirthE2ePairInput) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [form] = Form.useForm<BirthE2ePairInput>();

  useEffect(() => {
    if (!open) return;
    if (editingPair) {
      const rawFill = editingPair.fillData || DEFAULT_BIRTH_E2E_FILL_DATA;
      form.setFieldsValue({
        ...editingPair,
        fillData: {
          ...DEFAULT_BIRTH_E2E_FILL_DATA,
          ...rawFill,
          motherEducation: resolveBirthE2eEducation(rawFill.motherEducation)?.label || rawFill.motherEducation || '',
          fatherEducation: resolveBirthE2eEducation(rawFill.fatherEducation)?.label || rawFill.fatherEducation || '',
          customFields: rawFill.customFields || [],
        },
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        name: '',
        regionTag: '',
        motherHukou: 'shanghai',
        motherName: '',
        motherUserId: '',
        motherIdCard: '',
        motherPhone: '',
        fatherName: '',
        fatherUserId: '',
        fatherIdCard: '',
        fatherPhone: '',
        fillData: { ...DEFAULT_BIRTH_E2E_FILL_DATA, customFields: [] },
      });
    }
  }, [open, editingPair, form]);

  async function handleSubmit() {
    try {
      const values = await form.validateFields();
      await onSave(values);
    } catch {
      // validation error highlighted inline
    }
  }

  return (
    <Modal
      title="验证账号与表单预填数据"
      open={open}
      width={1040}
      footer={null}
      onCancel={onClose}
      destroyOnHidden
      styles={{ body: { paddingTop: 12 } }}
    >
      <div className="e2e-pair-modal-grid is-wide">
        {/* 左侧验证账号列表 */}
        <div className="e2e-pair-list">
          <div className="e2e-pair-list-head">
            <strong>已保存验证账号 ({pairs.length})</strong>
            <Button size="small" type="link" icon={<PlusOutlined />} onClick={onStartNew}>
              新建
            </Button>
          </div>
          {pairs.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无验证账号" />
          ) : (
            <div className="e2e-pair-list-scroll">
              {pairs.map(item => {
                const missing = getMissingBirthE2eFillFields(item.fillData);
                const total = BIRTH_E2E_REQUIRED_FILL_FIELDS.length;
                return (
                  <div
                    key={item.id}
                    className={`e2e-pair-item ${editingPair?.id === item.id ? 'is-active' : ''}`}
                    onClick={() => onSelectEdit(item)}
                    style={{ cursor: 'pointer' }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{item.name}</div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        母：{item.motherName} · 父：{item.fatherName}
                      </div>
                      <div style={{ marginTop: 4 }}>
                        {missing.length === 0 ? (
                          <Tag color="success" icon={<CheckCircleOutlined />} style={{ fontSize: 11 }}>
                            预填齐备 ({total}/{total})
                          </Tag>
                        ) : (
                          <Tag color="warning" icon={<ExclamationCircleOutlined />} style={{ fontSize: 11 }}>
                            缺 {missing.length} 项必填
                          </Tag>
                        )}
                      </div>
                    </div>
                    <Space size={2} onClick={e => e.stopPropagation()}>
                      <Button type="text" size="small" icon={<EditOutlined />} onClick={() => onSelectEdit(item)} />
                      <Popconfirm title="确认删除该验证账号？" onConfirm={() => void onRemove(item.id)}>
                        <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </Space>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 右侧业务域分组表单 */}
        <div className="e2e-pair-form-wrap">
          <div className="e2e-pair-form-header">
            <strong>{editingPair ? `编辑：${editingPair.name}` : '新建验证账号'}</strong>
            <Space>
              {editingPair && <Button size="small" onClick={onStartNew}>新建其他</Button>}
              <Button type="primary" size="small" loading={saving} onClick={() => void handleSubmit()}>
                {editingPair ? '保存修改' : '添加验证账号'}
              </Button>
            </Space>
          </div>

          <div className="e2e-pair-form-scroll">
            <Form form={form} layout="vertical" size="small">
              {/* 1. 基础身份信息 */}
              <Divider titlePlacement="left" style={{ marginTop: 4 }}>1. 基础身份信息</Divider>
              <div className="e2e-form-grid">
                <Form.Item name="name" label="验证账号名称" rules={[{ required: true, message: '请填写名称' }]}>
                  <Input placeholder="如：双上海户籍（浦东）" />
                </Form.Item>
                <Form.Item name="motherHukou" label="母亲户籍" rules={[{ required: true, message: '请选择母亲户籍' }]}>
                  <Select
                    options={[
                      { label: '上海户籍', value: 'shanghai' },
                      { label: '非上海户籍', value: 'non_shanghai' },
                    ]}
                  />
                </Form.Item>
                <Form.Item name="regionTag" label="区县/场景标签">
                  <Input placeholder="如：浦东新区" />
                </Form.Item>
              </div>

              {accounts.length > 0 && (
                <div className="e2e-form-grid">
                  <Form.Item label="从快捷登录导入母亲">
                    <Select
                      placeholder="选择已有账号自动填入"
                      allowClear
                      showSearch={{ optionFilterProp: 'label' }}
                      onChange={id => {
                        const acc = accounts.find(a => a.id === id);
                        if (acc) form.setFieldsValue({ motherName: cleanAccountName(acc.name), motherUserId: acc.userId });
                      }}
                      options={accounts.map(a => ({ value: a.id, label: `${a.name} · ${a.userId}` }))}
                    />
                  </Form.Item>
                  <Form.Item label="从快捷登录导入父亲">
                    <Select
                      placeholder="选择已有账号自动填入"
                      allowClear
                      showSearch={{ optionFilterProp: 'label' }}
                      onChange={id => {
                        const acc = accounts.find(a => a.id === id);
                        if (acc) form.setFieldsValue({ fatherName: cleanAccountName(acc.name), fatherUserId: acc.userId });
                      }}
                      options={accounts.map(a => ({ value: a.id, label: `${a.name} · ${a.userId}` }))}
                    />
                  </Form.Item>
                </div>
              )}

              <div className="e2e-form-grid">
                <Form.Item name="motherName" label="母亲姓名" rules={[{ required: true, message: '请填写母亲姓名' }]}>
                  <Input />
                </Form.Item>
                <Form.Item name="motherUserId" label="母亲 userId" rules={[{ required: true, message: '请填写母亲 userId' }]}>
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="motherIdCard" label="母亲身份证号">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="motherPhone" label="母亲手机号">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="fatherName" label="父亲姓名" rules={[{ required: true, message: '请填写父亲姓名' }]}>
                  <Input />
                </Form.Item>
                <Form.Item name="fatherUserId" label="父亲 userId">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="fatherIdCard" label="父亲身份证号">
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="fatherPhone" label="父亲手机号">
                  <Input className="mono" />
                </Form.Item>
              </div>

              {/* 2. 父母职业与现居地 */}
              <Divider titlePlacement="left">2. 父母职业与现居地</Divider>
              <div className="e2e-form-grid">
                <Form.Item name={['fillData', 'motherOccupation']} label="产妇职业 *">
                  <Input placeholder="如：软件工程师 / 职员" />
                </Form.Item>
                <Form.Item name={['fillData', 'motherCompany']} label="产妇工作单位 *">
                  <Input placeholder="如：上海某某科技有限公司" />
                </Form.Item>
                <Form.Item name={['fillData', 'motherEducation']} label="产妇文化程度（选填）">
                  <Select
                    allowClear
                    placeholder="请选择文化程度"
                    options={BIRTH_E2E_EDUCATION_OPTIONS.map(o => ({ label: o.label, value: o.label }))}
                  />
                </Form.Item>
                <Form.Item name={['fillData', 'fatherOccupation']} label="配偶职业 *">
                  <Input placeholder="如：软件工程师 / 职员" />
                </Form.Item>
                <Form.Item name={['fillData', 'fatherCompany']} label="配偶工作单位 *">
                  <Input placeholder="如：上海某某科技有限公司" />
                </Form.Item>
                <Form.Item name={['fillData', 'fatherEducation']} label="配偶文化程度（选填）">
                  <Select
                    allowClear
                    placeholder="请选择文化程度"
                    options={BIRTH_E2E_EDUCATION_OPTIONS.map(o => ({ label: o.label, value: o.label }))}
                  />
                </Form.Item>
                <Form.Item name={['fillData', 'addressRegionPath']} label="现居地址级联路径 *">
                  <Input placeholder="上海市/浦东新区/张江镇" />
                </Form.Item>
                <Form.Item name={['fillData', 'addressDoorNo']} label="现居地址门牌号 *">
                  <Input placeholder="如：祖冲之路888号1栋101室" />
                </Form.Item>
                <Form.Item name={['fillData', 'addressPostcode']} label="现居地邮编 *">
                  <Input className="mono" placeholder="如：201203" />
                </Form.Item>
              </div>

              {/* 3. 落户与社保医保 */}
              <Divider titlePlacement="left">3. 落户与社保医保</Divider>
              <div className="e2e-form-grid">
                <Form.Item name={['fillData', 'settleType']} label="落户方式（决定婴儿自动取姓）">
                  <Select
                    allowClear
                    placeholder="默认随父落户"
                    options={[
                      { label: '随父落户（婴儿随父姓）', value: '随父落户' },
                      { label: '随母落户（婴儿随母姓）', value: '随母落户' },
                    ]}
                  />
                </Form.Item>
                <Form.Item name={['fillData', 'socialSecurityBank']} label="社保卡服务银行 *">
                  <Input placeholder="如：中国工商银行" />
                </Form.Item>
                <Form.Item name={['fillData', 'acceptDistrict']} label="受理区县（选填）">
                  <Input placeholder="如：浦东新区" />
                </Form.Item>
              </div>

              {/* 4. 生育待遇与收款银行 */}
              <Divider titlePlacement="left">4. 生育待遇与收款银行</Divider>
              <div className="e2e-form-grid">
                <Form.Item name={['fillData', 'syfs']} label="生育方式（选填）">
                  <Input placeholder="如：顺产 / 剖宫产" />
                </Form.Item>
                <Form.Item name={['fillData', 'bankName']} label="收款开户行 *">
                  <Input placeholder="如：中国工商银行" />
                </Form.Item>
                <Form.Item name={['fillData', 'bankCardNo']} label="收款银行卡号 *">
                  <Input className="mono" placeholder="请输入16~19位银行卡号" />
                </Form.Item>
              </div>

              {/* 5. 证照物流 */}
              <Divider titlePlacement="left">5. 证照物流</Divider>
              <div className="e2e-form-grid">
                <Form.Item name={['fillData', 'receiveMethod']} label="证照领取方式（选填）">
                  <Input placeholder="如：物流寄递 / 现场领取" />
                </Form.Item>
                <Form.Item name={['fillData', 'receiverName']} label="物流收件人（留空默认母亲）">
                  <Input placeholder="留空自动使用母亲姓名" />
                </Form.Item>
                <Form.Item name={['fillData', 'receiverPhone']} label="收件手机号（留空默认母亲）">
                  <Input className="mono" placeholder="留空自动使用母亲手机号" />
                </Form.Item>
              </div>
              <Form.Item name={['fillData', 'receiverAddress']} label="物流收件详细地址 *">
                <Input placeholder="如：上海市浦东新区祖冲之路888号1栋101室" />
              </Form.Item>

              {/* 6. 自定义扩展字段 */}
              <Divider titlePlacement="left">6. 自定义扩展字段</Divider>
              <Form.List name={['fillData', 'customFields']}>
                {(fields, { add, remove }) => (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {fields.map(({ key, name, ...restField }) => (
                      <div key={key} className="e2e-custom-field-row">
                        <Form.Item
                          {...restField}
                          name={[name, 'label']}
                          rules={[{ required: true, message: '请输入页面中文标签' }]}
                          style={{ marginBottom: 0, flex: '0 0 220px' }}
                        >
                          <Input placeholder="页面中文标签（如：社区卫生中心）" />
                        </Form.Item>
                        <Form.Item
                          {...restField}
                          name={[name, 'value']}
                          rules={[{ required: true, message: '请输入填入值' }]}
                          style={{ marginBottom: 0, flex: 1 }}
                        >
                          <Input placeholder="期望填入或选中的值" />
                        </Form.Item>
                        <Button
                          type="text"
                          danger
                          icon={<MinusCircleOutlined />}
                          onClick={() => remove(name)}
                        />
                      </div>
                    ))}
                    <Button
                      type="dashed"
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() => add({ label: '', value: '' })}
                      style={{ alignSelf: 'flex-start' }}
                    >
                      新增自定义扩展字段
                    </Button>
                  </div>
                )}
              </Form.List>

              <div style={{ marginTop: 18, paddingTop: 12, borderTop: '1px solid var(--hairline-soft)', display: 'flex', gap: 8 }}>
                <Button type="primary" loading={saving} onClick={() => void handleSubmit()}>
                  {editingPair ? '保存修改' : '添加验证账号'}
                </Button>
                <Button onClick={onClose}>关闭</Button>
              </div>
            </Form>
          </div>
        </div>
      </div>
    </Modal>
  );
}

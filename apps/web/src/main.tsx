import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApp, Breadcrumb, ConfigProvider, Menu, Spin, Tag } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {
  AppstoreOutlined,
  BookOutlined,
  CheckCircleOutlined,
  DatabaseOutlined,
  DiffOutlined,
  FileSearchOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  HeartOutlined,
  IdcardOutlined,
  KeyOutlined,
  LinkOutlined,
  LockOutlined,
  ExperimentOutlined,
  ReadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TeamOutlined,
  ApiOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { Bootstrap, ConnectionSettings } from '@zhiban/contracts';
import { api, errorMessage } from './api.ts';
import { CasePage, BookPage } from './cases.tsx';
import { CertificatePage } from './certificates.tsx';
import { CodesPage } from './codes.tsx';
import { ConnectionsPage } from './connections.tsx';
import { HukouPage } from './hukou.tsx';
import { PersonBasicPage, MarriagePage, DeliveryPage } from './birth.tsx';
import { BirthCaseQueryPage } from './birth-case-query.tsx';
import { BirthComparePage } from './birth-compare.tsx';
import { BirthCompletePage } from './birth-complete.tsx';
import { BirthE2ePage } from './birth-e2e.tsx';
import { LoginHelperPage, LoginAccountsPage, LoginUrlsPage } from './login-helper.tsx';
import { CryptoPage } from './crypto.tsx';
import { WandaTesterPage } from './wanda-tester.tsx';
import { ModelsPage, SkillsPage } from './models.tsx';
import { ErrorState } from './components.tsx';
import './styles.css';

const navigation = [
  {
    key: 'mod-cases',
    icon: <FolderOpenOutlined />,
    label: '办件库',
    children: [
      { key: 'cases', icon: <FileSearchOutlined />, label: '办件查询' },
      { key: 'book', icon: <BookOutlined />, label: '办件本' },
    ],
  },
  {
    key: 'mod-certificates',
    icon: <IdcardOutlined />,
    label: '证照库',
    children: [
      { key: 'certificates', icon: <IdcardOutlined />, label: '证照查询' },
      { key: 'codes', icon: <DatabaseOutlined />, label: '证照编码管理' },
    ],
  },
  {
    key: 'mod-birth',
    icon: <AppstoreOutlined />,
    label: '出生一件事',
    children: [
      { key: 'hukou', icon: <SafetyCertificateOutlined />, label: '户籍核验' },
      { key: 'person', icon: <TeamOutlined />, label: '人员基本信息' },
      { key: 'marriage', icon: <HeartOutlined />, label: '婚姻核验' },
      { key: 'delivery', icon: <ReadOutlined />, label: '分娩信息' },
      { key: 'birth-case-query', icon: <FileSearchOutlined />, label: '办件查询' },
      { key: 'birth-compare', icon: <DiffOutlined />, label: '办件比对' },
      { key: 'birth-complete', icon: <CheckCircleOutlined />, label: '模拟办结' },
      { key: 'birth-e2e', icon: <ExperimentOutlined />, label: '全流程测试' },
    ],
  },
  {
    key: 'mod-login',
    icon: <KeyOutlined />,
    label: '登录助手',
    children: [
      { key: 'login-helper', icon: <KeyOutlined />, label: '快捷登录' },
      { key: 'login-accounts', icon: <UserOutlined />, label: '账号管理' },
      { key: 'login-urls', icon: <LinkOutlined />, label: '地址管理' },
    ],
  },
  {
    key: 'mod-tools',
    icon: <ToolOutlined />,
    label: '常用工具',
    children: [
      { key: 'crypto', icon: <LockOutlined />, label: '加解密' },
      { key: 'wanda-tester', icon: <ApiOutlined />, label: '中台接口验证' },
    ],
  },
  {
    key: 'mod-settings',
    icon: <SettingOutlined />,
    label: '工作台配置',
    children: [
      { key: 'connections', icon: <SettingOutlined />, label: '连接配置' },
      { key: 'models', icon: <RobotOutlined />, label: '模型配置' },
      { key: 'skills', icon: <FileTextOutlined />, label: '规则管理' },
    ],
  },
];

const parentModuleOf: Record<string, string> = {
  cases: 'mod-cases',
  book: 'mod-cases',
  certificates: 'mod-certificates',
  codes: 'mod-certificates',
  hukou: 'mod-birth',
  person: 'mod-birth',
  marriage: 'mod-birth',
  delivery: 'mod-birth',
  'birth-case-query': 'mod-birth',
  'birth-compare': 'mod-birth',
  'birth-complete': 'mod-birth',
  'birth-e2e': 'mod-birth',
  'login-helper': 'mod-login',
  'login-accounts': 'mod-login',
  'login-urls': 'mod-login',
  crypto: 'mod-tools',
  'wanda-tester': 'mod-tools',
  connections: 'mod-settings',
  models: 'mod-settings',
  skills: 'mod-settings',
};

const allModuleKeys = navigation.map(item => item.key);
const titles: Record<string, [string, string]> = {
  cases: ['办件库', '办件查询'],
  book: ['办件库', '办件本'],
  certificates: ['证照库', '证照查询'],
  codes: ['证照库', '证照编码管理'],
  hukou: ['出生一件事', '户籍核验'],
  person: ['出生一件事', '人员基本信息'],
  marriage: ['出生一件事', '婚姻核验'],
  delivery: ['出生一件事', '分娩信息'],
  'birth-case-query': ['出生一件事', '办件查询'],
  'birth-compare': ['出生一件事', '办件比对'],
  'birth-complete': ['出生一件事', '模拟办结'],
  'birth-e2e': ['出生一件事', '全流程测试'],
  'login-helper': ['登录助手', '快捷登录'],
  'login-accounts': ['登录助手', '账号管理'],
  'login-urls': ['登录助手', '地址管理'],
  crypto: ['常用工具', '加解密'],
  'wanda-tester': ['常用工具', '中台接口验证'],
  connections: ['工作台配置', '连接配置'],
  models: ['工作台配置', '模型配置'],
  skills: ['工作台配置', '规则管理'],
};
const activePage = () => (Object.hasOwn(titles, location.hash.slice(1)) ? location.hash.slice(1) : 'cases');

function Workbench() {
  const [active, setActive] = useState(activePage);
  const [openKeys, setOpenKeys] = useState<string[]>(() => {
    const parent = parentModuleOf[activePage()];
    return parent ? [parent] : [allModuleKeys[0]];
  });
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');

  async function initialize() {
    setError('');
    try {
      setBootstrap(await api<Bootstrap>('/bootstrap'));
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  const changeConnections = (connections: ConnectionSettings) => setBootstrap(old => old && { ...old, connections });

  useEffect(() => {
    void initialize();
    const changed = () => {
      const next = activePage();
      setActive(next);
      const parent = parentModuleOf[next];
      if (parent) setOpenKeys(old => (old.includes(parent) ? old : [...old, parent]));
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  return (
    <div className="workbench">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">智</span>
          <div>
            <strong>智办工作台</strong>
          </div>
        </div>
        <Menu
          mode="inline"
          items={navigation}
          selectedKeys={[active]}
          openKeys={openKeys}
          onOpenChange={keys => setOpenKeys(keys)}
          onClick={({ key }) => {
            location.hash = key;
            setActive(key);
          }}
        />
        <div className="sidebar-foot">
          <span className="online-dot" />
          本地运行
          <span>v0.1</span>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <Breadcrumb items={titles[active].map(title => ({ title }))} />
          {bootstrap?.mode === 'sample' && (
            <Tag className="mode-tag" color="default">
              脱敏案例
            </Tag>
          )}
        </header>
        <main className="page" key={active}>
          {error ? (
            <ErrorState message={error} retry={initialize} />
          ) : !bootstrap ? (
            <div className="query-loading">
              <Spin description="正在打开工作台" />
            </div>
          ) : active === 'connections' ? (
            <ConnectionsPage settings={bootstrap.connections!} change={changeConnections} />
          ) : active === 'models' ? (
            <ModelsPage />
          ) : active === 'skills' ? (
            <SkillsPage />
          ) : active === 'cases' ? (
            <CasePage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'book' ? (
            <BookPage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'certificates' ? (
            <CertificatePage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'hukou' ? (
            <HukouPage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'person' ? (
            <PersonBasicPage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'marriage' ? (
            <MarriagePage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'delivery' ? (
            <DeliveryPage bootstrap={bootstrap} onConnectionsChange={changeConnections} />
          ) : active === 'birth-compare' ? (
            <BirthComparePage accounts={bootstrap.loginAccounts} />
          ) : active === 'birth-complete' ? (
            <BirthCompletePage accounts={bootstrap.loginAccounts} />
          ) : active === 'birth-case-query' ? (
            <BirthCaseQueryPage accounts={bootstrap.loginAccounts} />
          ) : active === 'birth-e2e' ? (
            <BirthE2ePage accounts={bootstrap.loginAccounts} onNavigate={key => { location.hash = key; setActive(key); }} />
          ) : active === 'login-helper' ? (
            <LoginHelperPage accounts={bootstrap.loginAccounts} urls={bootstrap.loginUrls ?? []} />
          ) : active === 'login-accounts' ? (
            <LoginAccountsPage accounts={bootstrap.loginAccounts} update={loginAccounts => setBootstrap({ ...bootstrap, loginAccounts })} />
          ) : active === 'login-urls' ? (
            <LoginUrlsPage urls={bootstrap.loginUrls ?? []} update={loginUrls => setBootstrap({ ...bootstrap, loginUrls })} />
          ) : active === 'crypto' ? (
            <CryptoPage />
          ) : active === 'wanda-tester' ? (
            <WandaTesterPage gateway={bootstrap.connections?.gateway} />
          ) : (
            <CodesPage codes={bootstrap.codes} update={codes => setBootstrap({ ...bootstrap, codes })} />
          )}
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ConfigProvider
    locale={zhCN}
    button={{ autoInsertSpace: false }}
    theme={{
      token: {
        colorPrimary: '#007aff',
        colorInfo: '#007aff',
        colorSuccess: '#248a3d',
        colorWarning: '#b25000',
        colorError: '#d70015',
        borderRadius: 10,
        borderRadiusLG: 16,
        borderRadiusSM: 7,
        controlHeight: 36,
        fontFamily: '-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
        colorText: '#1d1d1f',
        colorTextSecondary: '#515866',
        colorTextTertiary: '#868e9c',
        colorBorder: 'rgba(15, 23, 42, 0.11)',
        colorBorderSecondary: 'rgba(15, 23, 42, 0.075)',
        colorBgContainer: 'rgba(255, 255, 255, 0.76)',
        colorBgElevated: 'rgba(255, 255, 255, 0.90)',
        colorBgLayout: 'transparent',
        boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04), 0 10px 28px -8px rgba(15, 23, 42, 0.08)',
        boxShadowSecondary: '0 16px 40px -8px rgba(15, 23, 42, 0.16), 0 2px 10px rgba(15, 23, 42, 0.06)',
        fontSize: 13.5,
      },
      components: {
        Menu: {
          itemHeight: 36,
          itemBorderRadius: 9,
          itemSelectedBg: 'rgba(0, 122, 255, 0.11)',
          itemSelectedColor: '#007aff',
          itemHoverBg: 'rgba(255, 255, 255, 0.56)',
          itemMarginInline: 10,
          activeBarBorderWidth: 0,
        },
        Card: {
          headerFontSizeSM: 14.5,
          borderRadiusLG: 16,
          colorBgContainer: 'rgba(255, 255, 255, 0.72)',
        },
        Table: {
          headerBg: 'rgba(246, 248, 252, 0.72)',
          headerColor: '#868e9c',
          headerSplitColor: 'transparent',
          rowHoverBg: 'rgba(0, 122, 255, 0.038)',
          borderColor: 'rgba(15, 23, 42, 0.065)',
          colorBgContainer: 'rgba(255, 255, 255, 0.54)',
        },
        Tag: {
          defaultBg: 'rgba(15, 23, 42, 0.06)',
          defaultColor: '#515866',
          borderRadiusSM: 6,
        },
        Segmented: {
          trackBg: 'rgba(15, 23, 42, 0.06)',
          itemSelectedBg: 'rgba(255, 255, 255, 0.94)',
          itemSelectedColor: '#1d1d1f',
          borderRadius: 9,
          borderRadiusSM: 7,
        },
        Modal: {
          contentBg: 'rgba(255, 255, 255, 0.88)',
          headerBg: 'transparent',
          borderRadiusLG: 18,
        },
        Drawer: {
          colorBgElevated: 'rgba(255, 255, 255, 0.88)',
        },
        Input: {
          colorBgContainer: 'rgba(255, 255, 255, 0.78)',
          activeBorderColor: '#007aff',
          hoverBorderColor: 'rgba(0, 122, 255, 0.45)',
          activeShadow: '0 0 0 3.5px rgba(0, 122, 255, 0.16)',
        },
        Select: {
          colorBgContainer: 'rgba(255, 255, 255, 0.78)',
          optionSelectedBg: 'rgba(0, 122, 255, 0.11)',
        },
        Button: {
          primaryShadow: '0 2px 8px rgba(0, 122, 255, 0.28)',
          defaultBg: 'rgba(255, 255, 255, 0.84)',
          defaultBorderColor: 'rgba(15, 23, 42, 0.10)',
        },
      },
    }}
  >
    <AntApp>
      <Workbench />
    </AntApp>
  </ConfigProvider>,
);

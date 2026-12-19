import { useLayoutEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router';
import { DoorOpen, House, Languages, Moon, Radio, Settings, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHub, type Hub, type Inventory } from './api/hub';
import { Connections, Summary, Warning } from './components/Status';
import { Rooms, RoomDetail } from './features/rooms/Rooms';
import { Nodes } from './features/nodes/Nodes';

const pages = [
  { path: '/', key: 'home', icon: House },
  { path: '/rooms', key: 'rooms', icon: DoorOpen },
  { path: '/nodes', key: 'nodes', icon: Radio },
  { path: '/settings', key: 'settings', icon: Settings },
];

/** Render the persistent navigation. @param props Hub state. @returns Sidebar or mobile tabs. */
function Navigation({ hub }: { hub: Hub }) {
  const { t } = useTranslation();
  return (
    <aside>
      <Link to="/" className="brand" dir="ltr">
        <img src="/aura.svg" alt="" />
        AURA
      </Link>
      <nav aria-label={t('navigation')}>
        {pages.map(({ path, key, icon: Icon }) => (
          <NavLink key={key} to={path}>
            <Icon size={21} />
            {t(key)}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-hub">
        <span>
          <i className={`dot ${hub.status}`} />
          {t('hub')}
        </span>
        <small>{t(hub.status)}</small>
      </div>
    </aside>
  );
}

/** Change application language and document direction. @returns Bilingual switch. */
function Language() {
  const { t, i18n } = useTranslation();
  return (
    <div className="switch" role="group" aria-label={t('language')} dir="ltr">
      <Languages size={17} />
      {['en', 'he'].map((lng) => (
        <button
          key={lng}
          lang={lng}
          aria-pressed={i18n.language === lng}
          onClick={() => void i18n.changeLanguage(lng)}
        >
          {lng === 'en' ? 'EN' : 'עברית'}
        </button>
      ))}
    </div>
  );
}

/** Render inventory only after both API collections load. @param props Queries and page. @returns Content or loading state. */
function InventoryPage({ hub, page }: { hub: Hub; page: 'home' | 'rooms' | 'nodes' | 'detail' }) {
  const { t } = useTranslation();
  if (!hub.rooms.data || !hub.nodes.data) {
    return hub.nodes.isError || hub.rooms.isError ? null : <p role="status">{t('loading')}</p>;
  }
  const inventory: Inventory = {
    nodes: hub.nodes.data,
    rooms: hub.rooms.data,
    live: hub.status === 'healthy' && !hub.nodes.isError,
  };
  if (page === 'detail') return <RoomDetail inventory={inventory} />;
  if (page === 'rooms') return <Rooms inventory={inventory} />;
  if (page === 'nodes') return <Nodes inventory={inventory} />;
  return (
    <div className="overview-grid">
      <Rooms inventory={inventory} />
      <Nodes inventory={inventory} preview />
    </div>
  );
}

/** Load the user's appearance and keep the active route synchronized with the hub. @returns Application shell. */
export function App() {
  const hub = useHub();
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [light, setLight] = useState(() => localStorage.getItem('aura.theme') === 'light');
  const toggle = () => setLight(!light);
  const title =
    pathname === '/'
      ? 'overview'
      : (pages.find((p) => pathname === p.path || pathname.startsWith(`${p.path}/`))?.key ??
        'notFound');
  useLayoutEffect(() => {
    const theme = light ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('aura.theme', theme);
  }, [light]);

  return (
    <>
      <Navigation hub={hub} />
      <main>
        <header>
          <h1>{t(title)}</h1>
          {title !== 'settings' && (
            <div className="flex items-center gap-2">
              <Language />
              <button
                className="icon-button"
                onClick={toggle}
                aria-label={t(light ? 'dark' : 'light')}
              >
                {light ? <Moon /> : <Sun />}
              </button>
            </div>
          )}
        </header>
        <Warning hub={hub} />
        <Routes>
          <Route
            path="/"
            element={
              <>
                <Summary hub={hub} />
                <InventoryPage hub={hub} page="home" />
              </>
            }
          />
          <Route path="/rooms" element={<InventoryPage hub={hub} page="rooms" />} />
          <Route path="/rooms/:id" element={<InventoryPage hub={hub} page="detail" />} />
          <Route path="/nodes" element={<InventoryPage hub={hub} page="nodes" />} />
          <Route
            path="/settings"
            element={
              <>
                <section className="panel settings">
                  <div>
                    <h2>{t('language')}</h2>
                    <Language />
                  </div>
                  <div>
                    <h2>{t('appearance')}</h2>
                    <div className="switch">
                      <button aria-pressed={!light} onClick={() => setLight(false)}>
                        {t('dark')}
                      </button>
                      <button aria-pressed={light} onClick={() => setLight(true)}>
                        {t('light')}
                      </button>
                    </div>
                  </div>
                </section>
                <section className="panel settings">
                  <div>
                    <h2>{t('system')}</h2>
                    <Connections hub={hub} />
                  </div>
                  <div>
                    {t('version')}
                    <bdi>{hub.health.data?.version ?? '—'}</bdi>
                  </div>
                </section>
              </>
            }
          />
          <Route
            path="*"
            element={
              <Link className="text-button" to="/">
                {t('home')}
              </Link>
            }
          />
        </Routes>
      </main>
    </>
  );
}

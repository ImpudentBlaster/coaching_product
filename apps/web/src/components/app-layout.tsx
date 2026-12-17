import { NavigationSymbol } from './navigation-symbol';
import { EditorDialog } from './editor-dialog';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../features/auth/auth-context';
import { apiRequest } from '../lib/api';

/**
 * Navigation items are keyed by a stable id. `permission` names the helper
 * (sub-coach) grant that reveals the item; items without one are owner-only
 * unless `always` is set. Hidden links are presentation only: API guards remain
 * authoritative.
 */
type NavItem = { id: string; label: string; short?: string; to: string; icon: string; permission?: string; always?: boolean; mobile?: boolean };
type NavGroup = { id: string; label: string; short?: string; icon: string; items: NavItem[]; direct?: boolean };
type Role = 'COACH' | 'CLIENT' | 'PLATFORM_ADMIN';

const coachNavigation: NavGroup[] = [
  { id: 'home', label: 'Dashboard', short: 'Home', icon: '⌂', direct: true, items: [{ id: 'dashboard', label: 'Dashboard', to: '/coach', icon: '⌂', permission: 'dashboard', mobile: true }] },
  { id: 'inbox', label: 'Inbox', icon: 'inbox', items: [
    { id: 'checkins', label: 'Check-ins', to: '/coach/studio?tab=checkins', icon: '✓', permission: 'checkins', mobile: true },
    { id: 'feedback', label: 'Client feedback', to: '/coach/studio?tab=clients', icon: '✦', permission: 'feedback' },
  ] },
  { id: 'people', label: 'People', icon: 'people', items: [
    { id: 'clients', label: 'Clients', to: '/coach?tab=clients', icon: '♙', permission: 'clients', mobile: true },
    { id: 'leads', label: 'Leads', to: '/coach/leads', icon: 'intake', permission: 'leads' },
    { id: 'feed', label: 'Community feed', to: '/coach/feed', icon: '✦', permission: 'feed' },
    { id: 'team', label: 'Sub-coaches', to: '/coach/team', icon: '♙' },
  ] },
  { id: 'plans', label: 'Plans', icon: 'plans', items: [
    { id: 'programs', label: 'Training programs', short: 'Programs', to: '/coach/studio?tab=programs', icon: '▤', permission: 'workouts', mobile: true },
    { id: 'workouts', label: 'Workouts', to: '/coach/studio?tab=workouts', icon: '◫', permission: 'workouts' },
    { id: 'nutrition-plans', label: 'Nutrition plans', to: '/coach/studio?tab=nutrition&section=plans', icon: '▤', permission: 'nutrition' },
    { id: 'nutrition-days', label: 'Nutrition days', to: '/coach/studio?tab=nutrition&section=days', icon: '▦', permission: 'nutrition' },
    { id: 'meals', label: 'Meals', to: '/coach/studio?tab=nutrition&section=meals', icon: '◒', permission: 'nutrition' },
    { id: 'supplements', label: 'Supplements', to: '/coach/studio?tab=nutrition&section=supplements', icon: '▤', permission: 'nutrition' },
  ] },
  { id: 'intake', label: 'Intake', icon: 'intake', items: [
    { id: 'lead-forms', label: 'Lead forms', to: '/coach/leads?tab=forms', icon: '▤', permission: 'leads' },
    { id: 'invitations', label: 'Invitations', to: '/coach?tab=invitations', icon: '＋', permission: 'invitations' },
  ] },
  { id: 'content', label: 'Content', icon: 'content', items: [
    { id: 'exercises', label: 'Exercise library', to: '/coach/studio?tab=exercises', icon: '⌁', permission: 'exercises' },
    { id: 'foods', label: 'Food library', to: '/coach/studio?tab=nutrition&section=foods', icon: '⌁', permission: 'nutrition' },
  ] },
  { id: 'revenue', label: 'Revenue', icon: 'revenue', items: [
    { id: 'packages', label: 'Packages', to: '/coach/packages', icon: '◇', permission: 'packages' },
  ] },
];
const coachAccount: NavItem[] = [{ id: 'settings', label: 'Settings', to: '/coach?tab=profile', icon: '⚙', always: true }];

const clientNavigation: NavGroup[] = [
  { id: 'today', label: 'Today', short: 'Today', icon: '⌂', direct: true, items: [{ id: 'today', label: 'Today', to: '/client', icon: '⌂', mobile: true }] },
  { id: 'coaching', label: 'My coaching', short: 'Coaching', icon: '◫', items: [
    { id: 'feed', label: 'Community feed', to: '/client/feed', icon: '✦', mobile: true },
    { id: 'program', label: 'My plan', to: '/client/hub?tab=program', icon: '▤', mobile: true },
    { id: 'nutrition', label: 'Nutrition', to: '/client/hub?tab=nutrition', icon: '◒', mobile: true },
    { id: 'supplements', label: 'Supplements', to: '/client/hub?tab=supplements', icon: '▤' },
    { id: 'progress', label: 'Progress', to: '/client/hub?tab=progress', icon: '↗' },
    { id: 'checkins', label: 'Check-ins', to: '/client/hub?tab=checkins', icon: '✓' },
    { id: 'feedback', label: 'Coach messages', to: '/client/hub?tab=feedback', icon: '✦' },
  ] },
];
const clientAccount: NavItem[] = [
  { id: 'profile', label: 'My profile', to: '/client/onboarding', icon: '♙' },
  { id: 'membership', label: 'Membership', to: '/client/hub?tab=subscription', icon: '◇' },
];

const adminNavigation: NavGroup[] = [
  { id: 'dashboard', label: 'Dashboard', short: 'Home', icon: '⌂', direct: true, items: [{ id: 'dashboard', label: 'Dashboard', to: '/admin', icon: '⌂', mobile: true }] },
  { id: 'approvals', label: 'Coach approvals', short: 'Approvals', icon: '✓', direct: true, items: [{ id: 'approvals', label: 'Coach approvals', to: '/admin?status=PENDING_REVIEW', icon: '✓', mobile: true }] },
  { id: 'coaches', label: 'All coaches', short: 'Coaches', icon: 'people', direct: true, items: [{ id: 'coaches', label: 'All coaches', to: '/admin?status=ALL', icon: 'people', mobile: true }] },
  { id: 'audit', label: 'Security audit', short: 'Audit', icon: 'shield', direct: true, items: [{ id: 'audit', label: 'Security audit', to: '/admin?view=audit', icon: 'shield', mobile: true }] },
];

function isCurrent(pathname: string, search: string, to: string) {
  const [targetPath, targetSearch = ''] = to.split('?');
  if (to === '/coach?tab=clients' && pathname.startsWith('/coach/clients/')) return true;
  if (pathname !== targetPath) return false;
  const current = new URLSearchParams(search);
  const target = new URLSearchParams(targetSearch);
  if (current.get('tab') === 'nutrition' && !current.has('section')) current.set('section', 'plans');
  return targetSearch ? [...target].every(([key, value]) => current.get(key) === value) : search === '';
}

/** Closes a popover on outside pointer, Escape or focus leaving its container. */
function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: (restoreFocus: boolean) => void) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) close(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(true); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [ref, open, close]);
}

function RailGroup({ group, open, onOpen, onClose, current }: { group: NavGroup; open: boolean; onOpen: () => void; onClose: () => void; current: (item: NavItem) => boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const flyoutId = useId();
  const active = group.items.some(current);
  const close = useCallback((restoreFocus: boolean) => { onClose(); if (restoreFocus) button.current?.focus(); }, [onClose]);
  useDismiss(ref, open, close);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return <div className="rail-group" ref={ref}
    onPointerEnter={event => { if (event.pointerType === 'touch') return; window.clearTimeout(timer.current); onOpen(); }}
    onPointerLeave={event => { if (event.pointerType === 'touch') return; timer.current = window.setTimeout(onClose, 160); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onClose(); }}>
    <button ref={button} type="button" className={`rail-item${active ? ' active' : ''}`} aria-expanded={open} aria-controls={flyoutId}
      onClick={() => { if (open) onClose(); else onOpen(); }}
      onKeyDown={event => { if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); onOpen(); requestAnimationFrame(() => ref.current?.querySelector<HTMLAnchorElement>('.rail-flyout a')?.focus()); } }}>
      <span className="rail-icon" aria-hidden="true"><NavigationSymbol symbol={group.icon}/></span>
      <span className="rail-label">{group.short ?? group.label}</span>
    </button>
    {open && <div className="rail-flyout" id={flyoutId} role="group" aria-label={group.label}>
      <p className="rail-flyout-title" aria-hidden="true">{group.label}</p>
      {group.items.map(item => <Link key={item.id} to={item.to} className={current(item) ? 'active' : undefined} aria-current={current(item) ? 'page' : undefined} onClick={onClose}>
        <span className="rail-flyout-icon" aria-hidden="true"><NavigationSymbol symbol={item.icon}/></span>{item.label}
      </Link>)}
    </div>}
  </div>;
}

function Rail({ groups, role }: { groups: NavGroup[]; role: Role }) {
  const location = useLocation();
  const [open, setOpen] = useState<string | null>(null);
  const current = useCallback((item: NavItem) => isCurrent(location.pathname, location.search, item.to), [location.pathname, location.search]);
  const close = useCallback(() => setOpen(null), []);
  useEffect(() => { setOpen(null); }, [location.pathname, location.search]);
  return <aside className="app-rail">
    <Link className="rail-brand" aria-label="Forme home" to={homeFor(role)}><span className="brand-mark" aria-hidden="true">F</span></Link>
    <nav className="rail-nav" aria-label={`${role.toLowerCase()} navigation`}>
      {groups.map(group => {
        if (group.direct) {
          const item = group.items[0]!;
          return <Link key={group.id} to={item.to} aria-label={item.label} title={item.label} aria-current={current(item) ? 'page' : undefined} className={`rail-item${current(item) ? ' active' : ''}`}>
            <span className="rail-icon" aria-hidden="true"><NavigationSymbol symbol={group.icon}/></span><span className="rail-label" aria-hidden="true">{group.short ?? group.label}</span>
          </Link>;
        }
        return <RailGroup key={group.id} group={group} current={current} open={open === group.id} onOpen={() => setOpen(group.id)} onClose={close}/>;
      })}
    </nav>
  </aside>;
}

function homeFor(role: Role) { return role === 'COACH' ? '/coach' : role === 'CLIENT' ? '/client' : '/admin'; }

function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Real pending coach work from the dashboard API; nothing is shown if it cannot load. */
function PendingWork() {
  const location = useLocation();
  const [count, setCount] = useState<number>();
  useEffect(() => {
    let active = true;
    const load = () => void apiRequest<{ overview: { pendingClients: number; onboardingReviews: number; checkinReviews: number } }>(`/coach/dashboard?date=${localDate()}`)
      .then(result => { if (active) setCount(result.overview.pendingClients + result.overview.onboardingReviews + result.overview.checkinReviews); })
      .catch(() => { if (active) setCount(undefined); });
    load();
    const onUpdate = (event: Event) => { const detail = (event as CustomEvent<number>).detail; if (typeof detail === 'number') setCount(detail); };
    window.addEventListener('focus', load);
    window.addEventListener('forme:pending-work', onUpdate);
    return () => { active = false; window.removeEventListener('focus', load); window.removeEventListener('forme:pending-work', onUpdate); };
  }, []);
  if (count === undefined) return null;
  const label = count === 0 ? 'Nothing waiting for review' : `${count} ${count === 1 ? 'item needs' : 'items need'} your review`;
  return <Link className={`topbar-icon-button pending-work${location.pathname === '/coach' ? ' active' : ''}`} to="/coach#up-next" aria-label={label} title={label}>
    <NavigationSymbol symbol="bell"/>{count > 0 && <span className="pending-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
  </Link>;
}

function AccountMenu({ name, role, items, onLogout }: { name: string; role: Role; items: NavItem[]; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  const menuId = useId();
  const close = useCallback((restoreFocus: boolean) => { setOpen(false); if (restoreFocus) button.current?.focus(); }, []);
  useDismiss(ref, open, close);
  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);
  const roleLabel = role === 'PLATFORM_ADMIN' ? 'Platform admin' : role === 'COACH' ? 'Coach' : 'Client';
  return <div className="account-menu" ref={ref}>
    <button ref={button} type="button" className="account-trigger" aria-expanded={open} aria-controls={menuId} aria-label={`Account: ${name}`} onClick={() => setOpen(value => !value)}>
      <span className="avatar" aria-hidden="true">{name.charAt(0).toUpperCase()}</span><span className="account-trigger-name">{name}</span>
    </button>
    {open && <div className="account-popover" id={menuId}>
      <div className="account-popover-head"><strong>{name}</strong><span>{roleLabel}</span></div>
      {items.map(item => <Link key={item.id} to={item.to} aria-current={isCurrent(location.pathname, location.search, item.to) ? 'page' : undefined}>{item.label}</Link>)}
      <button type="button" onClick={() => { setOpen(false); onLogout(); }}>Sign out</button>
    </div>}
  </div>;
}

function JumpTo({ groups, extra }: { groups: NavGroup[]; extra: NavItem[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const entries = useMemo(() => [...groups.flatMap(group => group.items.map(item => ({ item, group: group.direct ? '' : group.label }))), ...extra.map(item => ({ item, group: 'Account' }))], [groups, extra]);
  const results = entries.filter(({ item, group }) => `${item.label} ${group}`.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setQuery(''); setOpen(true); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  function go(to: string) { setOpen(false); void navigate(to); }
  return <>
    <button type="button" className="jump-trigger" aria-label="Jump to a page" aria-keyshortcuts="Control+K" onClick={() => { setQuery(''); setOpen(true); }}>
      <NavigationSymbol symbol="search"/><span>Jump to a page…</span><kbd aria-hidden="true">Ctrl K</kbd>
    </button>
    {open && <EditorDialog title="Jump to a page" trackChanges={false} onClose={() => setOpen(false)}>
      <div className="jump-dialog">
        <label className="sr-only" htmlFor="jump-query">Page name</label>
        <input id="jump-query" autoFocus placeholder="Search pages" value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && results[0]) { event.preventDefault(); go(results[0].item.to); } if (event.key === 'ArrowDown') { event.preventDefault(); event.currentTarget.closest('.jump-dialog')?.querySelector<HTMLAnchorElement>('a')?.focus(); } }}/>
        {results.length === 0 ? <p className="jump-empty">No pages match “{query}”.</p> : <ul className="jump-results" aria-label="Pages">
          {results.map(({ item, group }) => <li key={`${group}-${item.id}`}><Link to={item.to} onClick={() => setOpen(false)}
            onKeyDown={event => { const sibling = event.key === 'ArrowDown' ? event.currentTarget.parentElement?.nextElementSibling : event.key === 'ArrowUp' ? event.currentTarget.parentElement?.previousElementSibling : null; if (sibling) { event.preventDefault(); sibling.querySelector('a')?.focus(); } }}>
            <span className="jump-icon" aria-hidden="true"><NavigationSymbol symbol={item.icon}/></span><span>{item.label}</span>{group && <small>{group}</small>}
          </Link></li>)}
        </ul>}
      </div>
    </EditorDialog>}
  </>;
}

function Breadcrumb({ groups, extra }: { groups: NavGroup[]; extra: NavItem[] }) {
  const location = useLocation();
  for (const group of groups) {
    const item = group.items.find(entry => isCurrent(location.pathname, location.search, entry.to));
    if (item) return <p className="topbar-crumb">{!group.direct && <><span>{group.label}</span><span aria-hidden="true">/</span></>}<strong>{item.label}</strong></p>;
  }
  const item = extra.find(entry => isCurrent(location.pathname, location.search, entry.to));
  return item ? <p className="topbar-crumb"><strong>{item.label}</strong></p> : <p className="topbar-crumb" />;
}

function MobileNav({ groups, extra, onLogout }: { groups: NavGroup[]; extra: NavItem[]; onLogout: () => void }) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const all = groups.flatMap(group => group.items);
  const flagged = all.filter(item => item.mobile).slice(0, 4);
  const items = flagged.length > 0 ? flagged : all.slice(0, 4);
  const sections = [...groups.filter(group => !group.direct), ...(extra.length ? [{ id: 'account', label: 'Account', icon: '♙', items: extra }] : [])];
  const direct = groups.filter(group => group.direct).flatMap(group => group.items);
  return <><nav className="mobile-nav" aria-label="Mobile navigation">
    {items.map(item => { const active = isCurrent(location.pathname, location.search, item.to); return <Link aria-current={active ? 'page' : undefined} className={active ? 'active' : ''} key={item.id} to={item.to}><span aria-hidden="true"><NavigationSymbol symbol={item.icon}/></span><small>{item.short ?? item.label}</small></Link>; })}
    <button onClick={() => setOpen(true)} aria-label="Open all navigation"><span aria-hidden="true">☰</span><small>Menu</small></button>
  </nav>
  {open && <EditorDialog title="Navigation" trackChanges={false} onClose={() => setOpen(false)}><nav className="mobile-full-menu" aria-label="All pages">
    {direct.length > 0 && <section>{direct.map(item => <Link key={item.id} to={item.to} onClick={() => setOpen(false)} aria-current={isCurrent(location.pathname, location.search, item.to) ? 'page' : undefined}>{item.label}</Link>)}</section>}
    {sections.map(group => <section key={group.id}><h3>{group.label}</h3>{group.items.map(item => <Link key={item.id} to={item.to} onClick={() => setOpen(false)} aria-current={isCurrent(location.pathname, location.search, item.to) ? 'page' : undefined}>{item.label}</Link>)}</section>)}
    <button className="secondary" onClick={() => { setOpen(false); onLogout(); }}>Sign out</button>
  </nav></EditorDialog>}</>;
}

function PublicShell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen"><header className="site-header"><div className="header-main"><Link className="brand" to="/">Forme<span>.</span></Link><nav className="public-nav"><Link to="/login">Sign in</Link><Link className="primary link-button" to="/register/coach">Become a coach</Link></nav></div></header><main className="mx-auto max-w-6xl px-6 py-10">{children}</main></div>;
}

function visibleFor(item: NavItem, teamCoachId: string | undefined, permissions: string[] | undefined) {
  if (!teamCoachId) return true;
  if (item.always) return true;
  return Boolean(item.permission && permissions?.includes(`${item.permission}:read`));
}

export function AppLayout() {
  const { user, logout, switchBack } = useAuth();
  const navigate = useNavigate();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  async function returnToCoach() {
    setSwitching(true); setSwitchError('');
    try { await switchBack(); void navigate('/coach?tab=clients', { replace: true }); }
    catch (cause) { setSwitchError(cause instanceof Error ? cause.message : 'Unable to return to your coach account.'); }
    finally { setSwitching(false); }
  }
  if (!user) return <PublicShell><Outlet /></PublicShell>;
  const role: Role = user.role;
  const filter = (items: NavItem[]) => items.filter(item => visibleFor(item, user.teamCoachId, user.permissions));
  const groups = role === 'COACH'
    ? coachNavigation.map(group => ({ ...group, items: filter(group.items) })).filter(group => group.items.length > 0)
    : role === 'CLIENT' ? clientNavigation : adminNavigation;
  const account = role === 'COACH' ? filter(coachAccount) : role === 'CLIENT' ? clientAccount : [];
  const showPending = role === 'COACH' && user.approvalStatus === 'APPROVED' && (!user.teamCoachId || Boolean(user.permissions?.includes('dashboard:read')));
  const signOut = () => void logout();
  return <div className="app-shell">
    <Rail groups={groups} role={role}/>
    <header className="app-topbar">
      <Link className="brand topbar-brand" to={homeFor(role)}>Forme<span>.</span></Link>
      <Breadcrumb groups={groups} extra={account}/>
      <div className="topbar-actions">
        <JumpTo groups={groups} extra={account}/>
        {showPending && <PendingWork/>}
        <AccountMenu name={user.displayName} role={role} items={account} onLogout={signOut}/>
      </div>
    </header>
    <main className="app-content">
      {role === 'CLIENT' && user.canSwitchBack && <div className="client-view-return"><button type="button" disabled={switching} onClick={() => void returnToCoach()}>{switching ? 'Switching back…' : 'Viewing as client, click to switch back'}</button>{switchError && <p role="alert">{switchError}</p>}</div>}
      <Outlet />
    </main>
    <MobileNav groups={groups} extra={account} onLogout={signOut}/>
  </div>;
}

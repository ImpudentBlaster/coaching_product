import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppLayout } from './app-layout';

const authState = vi.hoisted(() => ({ user: { displayName: 'Alex', role: 'COACH', approvalStatus: 'APPROVED', canSwitchBack: false, teamCoachId: undefined as string | undefined, permissions: [] as string[] }, switchBack: vi.fn().mockResolvedValue({}) }));
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('../features/auth/auth-context', () => ({
  useAuth: () => ({ ...authState, logout: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('../lib/api', () => api);

beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); }; HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); }; api.apiRequest.mockResolvedValue({ overview: { pendingClients: 1, onboardingReviews: 2, checkinReviews: 0 } }); });
afterEach(() => { cleanup(); api.apiRequest.mockReset(); authState.user.role = 'COACH'; authState.user.canSwitchBack = false; authState.user.teamCoachId = undefined; authState.user.permissions = []; });

function setup(path = '/coach/studio?tab=workouts') {
  render(<MemoryRouter initialEntries={[path]}><AppLayout /></MemoryRouter>);
  const nav = within(screen.getByRole('navigation', { name: 'coach navigation' }));
  return { nav };
}

it('groups coach destinations into rail categories with one flyout open at a time', () => {
  const { nav } = setup();
  for (const name of ['Inbox', 'People', 'Plans', 'Intake', 'Content', 'Revenue']) expect(nav.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
  expect(nav.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
  expect(nav.queryByRole('link', { name: 'Workouts' })).not.toBeInTheDocument();
  expect(nav.getByRole('button', { name: 'Plans' })).toHaveClass('active');

  fireEvent.click(nav.getByRole('button', { name: 'Plans' }));
  expect(nav.getByRole('button', { name: 'Plans' })).toHaveAttribute('aria-expanded', 'true');
  expect(nav.getByRole('link', { name: 'Workouts' })).toHaveAttribute('aria-current', 'page');

  fireEvent.click(nav.getByRole('button', { name: 'Content' }));
  expect(nav.queryByRole('link', { name: 'Workouts' })).not.toBeInTheDocument();
  expect(nav.getByRole('link', { name: 'Food library' })).toHaveAttribute('href', '/coach/studio?tab=nutrition&section=foods');
});

it('closes a flyout with Escape and returns focus to its category', () => {
  const { nav } = setup();
  const people = nav.getByRole('button', { name: 'People' });
  fireEvent.click(people);
  expect(nav.getByRole('link', { name: 'Clients' })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(nav.queryByRole('link', { name: 'Clients' })).not.toBeInTheDocument();
  expect(people).toHaveFocus();
});

it('opens a flyout on hover and closes it when the pointer moves outside', () => {
  const { nav } = setup();
  fireEvent.pointerEnter(nav.getByRole('button', { name: 'Inbox' }).parentElement!, { pointerType: 'mouse' });
  expect(nav.getByRole('link', { name: 'Check-ins' })).toBeInTheDocument();
  fireEvent.pointerDown(document.body);
  expect(nav.queryByRole('link', { name: 'Check-ins' })).not.toBeInTheDocument();
});

it('shows coaching modules for helpers while keeping team management owner-only', () => {
  authState.user.teamCoachId = 'owner';
  authState.user.permissions = ['nutrition:read', 'workouts:read', 'exercises:read', 'clients:read', 'dashboard:read', 'checkins:read', 'feed:read', 'packages:read'];
  const { nav } = setup();
  fireEvent.click(nav.getByRole('button', { name: 'People' }));
  expect(nav.getByRole('link', { name: 'Clients' })).toBeInTheDocument();
  expect(nav.getByRole('link', { name: 'Community feed' })).toBeInTheDocument();
  expect(nav.queryByRole('link', { name: 'Sub-coaches' })).not.toBeInTheDocument();
  fireEvent.click(nav.getByRole('button', { name: 'Plans' }));
  for (const name of ['Training programs', 'Workouts', 'Nutrition plans', 'Nutrition days', 'Meals', 'Supplements']) expect(nav.getByRole('link', { name })).toBeInTheDocument();
  expect(nav.queryByRole('button', { name: 'Intake' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Account: Alex' }));
  expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
});

it('shows real pending work from the dashboard API in the top bar', async () => {
  setup();
  expect(await screen.findByRole('link', { name: '3 items need your review' })).toHaveAttribute('href', '/coach#up-next');
});

it('hides the pending indicator for helpers without dashboard access', () => {
  authState.user.teamCoachId = 'owner';
  authState.user.permissions = ['workouts:read'];
  setup();
  expect(api.apiRequest).not.toHaveBeenCalled();
});

it('jumps only to pages the user can see', () => {
  authState.user.teamCoachId = 'owner';
  authState.user.permissions = ['workouts:read'];
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Jump to a page' }));
  const results = within(screen.getByRole('list', { name: 'Pages' }));
  expect(results.getByRole('link', { name: /Workouts/ })).toBeInTheDocument();
  expect(results.queryByRole('link', { name: /Clients/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Page name'), { target: { value: 'zzz' } });
  expect(screen.getByText('No pages match “zzz”.')).toBeInTheDocument();
});

it('shows the breadcrumb for the current route', () => {
  setup('/coach?tab=invitations');
  expect(screen.getByText('Intake', { selector: '.topbar-crumb span' })).toBeInTheDocument();
  expect(screen.getByText('Invitations', { selector: '.topbar-crumb strong' })).toBeInTheDocument();
});

it('shows the return button only for a coach-created client session', () => {
  authState.user.role = 'CLIENT';
  const view = render(<MemoryRouter><AppLayout /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: /Viewing as client/ })).not.toBeInTheDocument();
  authState.user.canSwitchBack = true;
  view.rerender(<MemoryRouter><AppLayout /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Viewing as client/ }));
  expect(authState.switchBack).toHaveBeenCalledTimes(1);
  expect(api.apiRequest).not.toHaveBeenCalled();
});

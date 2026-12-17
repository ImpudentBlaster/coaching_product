import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, type Lead, type LeadForm } from '../../lib/api';
import { useAuth } from '../auth/auth-context';
import { LeadsPage } from './leads-page';

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn() }));
vi.mock('../auth/auth-context', () => ({ useAuth: vi.fn() }));

const lead = (overrides: Partial<Lead>): Lead => ({ id: 'l1', formId: 'f1', formName: 'Website form', source: 'FORM', fullName: 'Pat Lee', email: 'pat@example.test', phone: null, goal: 'Lose fat', message: '', status: 'NEW', notes: '', invitationId: null, statusChangedAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...overrides });
const leads = [lead({}), lead({ id: 'l2', fullName: 'Sam Ortiz', email: 'sam@example.test', status: 'CONTACTED', formId: null, formName: null, source: 'MANUAL' })];
const counts = { NEW: 1, CONTACTED: 1, QUALIFIED: 0, CONVERTED: 0, LOST: 0 };
const coach = { id: 'coach', role: 'COACH' as const, approvalStatus: 'APPROVED' as const, displayName: 'Alex', email: 'coach@example.test', businessName: 'Coaching', createdAt: '2026-01-01' };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.mocked(useAuth).mockReturnValue({ ready: true, user: coach, login: vi.fn(), logout: vi.fn(), updateProfile: vi.fn(), switchBack: vi.fn(), switchToClient: vi.fn() });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const renderPage = (path = '/coach/leads') => render(<MemoryRouter initialEntries={[path]}><LeadsPage/></MemoryRouter>);

it('lists leads with status counts and filters by status', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ leads, counts });
  renderPage();
  expect(await screen.findByText('Pat Lee')).toBeInTheDocument();
  expect(screen.getByText('Added manually')).toBeInTheDocument();
  const filters = within(screen.getByRole('group', { name: 'Filter leads by status' }));
  fireEvent.click(filters.getByRole('button', { name: /Contacted/ }));
  expect(filters.getByRole('button', { name: /Contacted/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Pat Lee')).not.toBeInTheDocument();
  expect(screen.getByText('Sam Ortiz')).toBeInTheDocument();
});

it('updates a lead and invites it as a client, showing the single-use link', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === '/coach/leads') return { leads, counts };
    if (path === '/coach/leads/l1' && init?.method === 'PATCH') return { lead: lead({ status: 'QUALIFIED', notes: 'Strong fit' }) };
    if (path === '/coach/leads/l1/convert') return { lead: lead({ status: 'CONVERTED', invitationId: 'inv' }), invitation: { invitationId: 'inv', token: 'tok' }, delivery: { status: 'not_configured' } };
    throw new Error(`Unexpected ${path}`);
  });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Open lead Pat Lee' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Pat Lee' }));
  expect(dialog.getByText('Lose fat')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: /Lead status/ }));
  fireEvent.click(await screen.findByRole('option', { name: 'Qualified' }));
  fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'Strong fit' } });
  expect(dialog.getByRole('button', { name: 'Invite as client' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/coach/leads/l1', { method: 'PATCH', body: JSON.stringify({ status: 'QUALIFIED', notes: 'Strong fit' }) }));
  const refreshed = within(await screen.findByRole('dialog', { name: 'Pat Lee' }));
  await waitFor(() => expect(refreshed.getByRole('button', { name: 'Invite as client' })).toBeEnabled());
  fireEvent.click(refreshed.getByRole('button', { name: 'Invite as client' }));
  const link = await screen.findByLabelText('Invitation link');
  expect(link).toHaveValue(`${window.location.origin}/register/client?invite=tok`);
  expect(screen.getByText(/Email isn’t configured/)).toBeInTheDocument();
});

it('hides write actions from helpers who can only read leads', async () => {
  vi.mocked(useAuth).mockReturnValue({ ready: true, user: { ...coach, teamCoachId: 'owner', permissions: ['leads:read'] }, login: vi.fn(), logout: vi.fn(), updateProfile: vi.fn(), switchBack: vi.fn(), switchToClient: vi.fn() });
  vi.mocked(apiRequest).mockResolvedValue({ leads, counts });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Open lead Pat Lee' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Pat Lee' }));
  expect(dialog.queryByRole('button', { name: 'Invite as client' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add lead' })).not.toBeInTheDocument();
});

it('creates a lead form and lists forms with their share links', async () => {
  const form: LeadForm = { id: 'f1', publicId: 'abcdefghijklmnopqrstuvwx', name: 'Website form', headline: 'Start coaching', description: '', askPhone: false, askGoal: true, confirmationMessage: 'Thanks!', archivedAt: null, createdAt: '2026-12-01', updatedAt: '2026-12-01', leadCount: 3, newCount: 1 };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === '/coach/lead-forms' && init?.method === 'POST') return { form };
    if (path === '/coach/lead-forms') return { forms: [form] };
    throw new Error(`Unexpected ${path}`);
  });
  renderPage('/coach/leads?tab=forms');
  expect(await screen.findByText('Website form')).toBeInTheDocument();
  expect(screen.getByText('Live')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy link for Website form' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New lead form' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'New lead form' }));
  fireEvent.change(dialog.getByLabelText(/Form name/), { target: { value: 'Instagram' } });
  fireEvent.change(dialog.getByLabelText('Headline'), { target: { value: 'Join my programme' } });
  fireEvent.click(dialog.getByLabelText('Ask for a phone number'));
  fireEvent.click(dialog.getByRole('button', { name: 'Create form' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/coach/lead-forms', expect.objectContaining({ method: 'POST' })));
  const body = JSON.parse(String(vi.mocked(apiRequest).mock.calls.find(call => call[1]?.method === 'POST')?.[1]?.body)) as Record<string, unknown>;
  expect(body).toMatchObject({ name: 'Instagram', headline: 'Join my programme', askPhone: true, askGoal: true });
});

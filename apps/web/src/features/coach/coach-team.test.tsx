import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CoachTeam } from './coach-team';
import { apiRequest } from '../../lib/api';
const { session } = vi.hoisted(() => ({ session: { user: { id: 'owner', role: 'COACH', approvalStatus: 'APPROVED', teamCoachId: undefined as string | undefined }, ready: true } }));
vi.mock('../../lib/api', () => ({ apiRequest: vi.fn() }));
vi.mock('../auth/auth-context', () => ({ useAuth: () => session }));
beforeEach(() => {
  session.user.teamCoachId = undefined;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('creates a helper with coaching access and a client privacy notice', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ members: [], permissions: ['nutrition:read', 'nutrition:write', 'workouts:read'] });
  render(<MemoryRouter><CoachTeam /></MemoryRouter>);
  await screen.findByText('No sub-coaches yet. Add a helper to share your workload.');
  fireEvent.click(screen.getByRole('button', { name: 'Add sub-coach' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Taylor helper' } });
  fireEvent.change(dialog.getByLabelText('Email'), { target: { value: 'helper@example.test' } });
  fireEvent.change(dialog.getByLabelText('Password'), { target: { value: 'test-only-long-password' } });
  expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(dialog.getByText(/Client contact details, date of birth, and personal information are hidden/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Save sub-coach' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/coach/team', { method: 'POST', body: JSON.stringify({ displayName: 'Taylor helper', email: 'helper@example.test', status: 'ACTIVE', password: 'test-only-long-password' }) }));
});

it('lets the owner suspend a helper without resetting the password', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ members: [{ id: 'helper', displayName: 'Taylor', email: 'helper@example.test', status: 'ACTIVE', permissions: ['nutrition:read'] }] });
  render(<MemoryRouter><CoachTeam /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Status'), { target: { value: 'SUSPENDED' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save sub-coach' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/coach/team/helper', { method: 'PUT', body: JSON.stringify({ displayName: 'Taylor', email: 'helper@example.test', status: 'SUSPENDED' }) }));
});

it('does not fetch team management data for a helper', () => {
  session.user.teamCoachId = 'owner';
  render(<MemoryRouter><CoachTeam /></MemoryRouter>);
  expect(apiRequest).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Add sub-coach' })).not.toBeInTheDocument();
});

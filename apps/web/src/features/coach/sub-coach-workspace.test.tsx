import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CoachMvpPage } from './coach-mvp-page';
import { apiRequest, type ClientRelationship } from '../../lib/api';

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn() }));
const { user } = vi.hoisted(() => ({ user: { id: 'helper', role: 'COACH', approvalStatus: 'APPROVED', teamCoachId: 'owner', permissions: ['nutrition:read', 'nutrition:write', 'workouts:read', 'workouts:write', 'exercises:read', 'clients:assign'] } }));
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ ready: true, user }) }));
vi.mock('./nutrition-studio', () => ({ NutritionStudio: ({ clients }: { clients: ClientRelationship[] }) => <p>Assignment clients: {clients.map(client => client.client.displayName).join(', ')}</p> }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('loads nutrition assignment options without accessing client management or check-ins', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === '/coach/assignment-clients') return { relationships: [{ clientId: 'client', status: 'APPROVED', client: { displayName: 'Taylor' } }] };
    if (path === '/coach/workout-templates') return { templates: [] };
    if (path === '/coach/programs') return { programs: [] };
    if (path === '/exercises?limit=50') return { items: [] };
    throw new Error(`Unexpected request: ${path}`);
  });
  render(<MemoryRouter initialEntries={['/coach/studio?tab=nutrition']}><CoachMvpPage /></MemoryRouter>);
  await screen.findByText('Assignment clients: Taylor');
  await waitFor(() => expect(screen.queryByText('Loading workspace…')).not.toBeInTheDocument());
  expect(apiRequest).not.toHaveBeenCalledWith('/coach/clients');
  expect(apiRequest).not.toHaveBeenCalledWith('/coach/checkins');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PublicLeadFormPage } from './public-lead-form';

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const renderPage = () => render(<MemoryRouter initialEntries={['/f/public123']}><Routes><Route path="/f/:publicId" element={<PublicLeadFormPage/>}/></Routes></MemoryRouter>);

it('shows the coach form, asks only enabled questions and confirms submission', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path === '/public/lead-forms/public123'
    ? { form: { headline: 'Start your coaching', description: 'Tell me about you', askPhone: false, askGoal: true, coachName: 'Coach Casey', businessName: 'Casey Strength' } }
    : { message: 'Thanks! I will be in touch.' });
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Start your coaching' })).toBeInTheDocument();
  expect(screen.getByText('Casey Strength')).toBeInTheDocument();
  expect(screen.queryByLabelText(/Phone/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Pat Lee' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'pat@example.test' } });
  fireEvent.change(screen.getByLabelText(/main goal/), { target: { value: 'Get stronger' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Thanks! I will be in touch.')).toBeInTheDocument();
  await waitFor(() => expect(apiRequest).toHaveBeenLastCalledWith('/public/lead-forms/public123/submissions', { method: 'POST', body: JSON.stringify({ fullName: 'Pat Lee', email: 'pat@example.test', message: '', website: '', goal: 'Get stronger' }) }));
});

it('explains when a form is no longer available', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('This form is no longer available.'));
  renderPage();
  expect(await screen.findByRole('alert')).toHaveTextContent('This form is no longer available.');
});

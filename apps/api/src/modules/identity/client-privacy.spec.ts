import { describe, expect, it } from 'vitest';
import { redactClientPersonalDetails, redactCheckinPersonalAnswers } from './client-privacy.js';
import { currentSubCoachPermissions, effectiveTeamPermissions } from './team-access.js';

describe('helper client privacy', () => {
  it('redacts nested contact/identity fields and credentials without removing coaching data', () => {
    const original = { email: 'private@example.test', data: [{ phone: 'secret', birthDate: '1990-01-01', personalDetails: 'private identity', age: 36, weight: 72, injuries: 'Coaching note', message: 'Coaching feedback', snapshot: { token: 'secret-link', email: 'nested@example.test' } }] };
    expect(redactClientPersonalDetails(original)).toEqual({ email: '', data: [{ phone: null, birthDate: null, personalDetails: '', age: null, weight: 72, injuries: 'Coaching note', message: 'Coaching feedback', snapshot: { email: '' } }] });
    expect(original.email).toBe('private@example.test');
  });
  it('upgrades the previous default helper profile and preserves deliberate restrictions', () => {
    const previous = ['nutrition', 'workouts', 'exercises'].flatMap(resource => ['read', 'write', 'delete'].map(action => `${resource}:${action}`)).concat('clients:assign');
    expect(effectiveTeamPermissions(previous)).toEqual(currentSubCoachPermissions);
    expect(effectiveTeamPermissions(['nutrition:read'])).toEqual(['nutrition:read']);
    expect(effectiveTeamPermissions([])).toEqual([]);
  });
  it('hides custom contact answers and history while keeping coaching metrics', () => {
    const form = { fields: [{ id: 'q1', label: 'Contact phone' }, { id: 'q2', label: 'Body weight' }] };
    expect(redactClientPersonalDetails({ form, data: { q1: 'private number', q2: 72 }, flags: [{ id: 'q1', value: 'private number' }] })).toEqual({ form, data: { q1: null, q2: 72 }, flags: [] });
    expect(redactCheckinPersonalAnswers({ answers: { q1: 'private number', q2: 72 } }, form)).toEqual({ answers: { q1: null, q2: 72 } });
  });
});

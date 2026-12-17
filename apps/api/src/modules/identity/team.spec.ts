import 'dotenv/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../config/environment.js';
import { issueAccessToken } from './auth.js';
import { createTeamRouter } from './team.js';
import { teamPermissions, currentSubCoachPermissions, effectiveTeamPermissions, permissionFor } from './team-access.js';
import { createMvpRouter } from '../mvp/router.js';
import { createIdentityRouter } from './router.js';
import { PostgresIdentityStore } from './postgres-store.js';
import { createFeedRouter } from '../mvp/feed.js';

describe('team permission routing', () => {
  it('maps every feature and denies unknown or owner-only routes', () => {
    expect(permissionFor('/api/v1/coach/nutrition-library/supplements/abc/assign', 'POST')).toBe('nutrition:write');
    expect(permissionFor('/coach/clients/abc/profile/plans/program/def', 'DELETE')).toBe('workouts:delete');
    expect(permissionFor('/coach/clients/abc/profile/plans/nutrition/def', 'DELETE')).toBe('nutrition:delete');
    expect(permissionFor('/coach/programs/abc/assign', 'POST')).toBe('workouts:write');
    expect(permissionFor('/coach/team', 'POST')).toBeNull();
    expect(permissionFor('/auth/switch-client/abc', 'POST')).toBeNull();
    expect(permissionFor('/admin/coaches', 'GET')).toBeNull();
    expect(permissionFor('/coach/new-feature', 'GET')).toBeNull();
    expect(effectiveTeamPermissions(teamPermissions)).toEqual(expect.arrayContaining(['nutrition:write', 'workouts:write', 'clients:assign']));
    expect(effectiveTeamPermissions(teamPermissions)).toContain('clients:read');
    expect(effectiveTeamPermissions(teamPermissions)).toContain('feed:write');
  });
});

describe.skipIf(!process.env.DATABASE_URL)('coach team authorization', () => {
  const schema = `team_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` });
  const connection = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost/unused');
  connection.searchParams.set('options', `-c search_path=${schema},public`);
  const identity = new PostgresIdentityStore(connection.toString());
  const env = validateEnvironment({ DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost/unused', JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), NODE_ENV: 'test' });
  const coach = randomUUID(), other = randomUUID(), client = randomUUID();
  const token = (id: string) => `Bearer ${issueAccessToken(env, { id, role: 'COACH' })}`;
  const app = express(); app.use(express.json());
  app.use('/api/v1/coach/team', createTeamRouter(env, pool));
  app.use('/api/v1/feed', createFeedRouter(env, pool));
  app.use('/api/v1', createIdentityRouter(env, identity));
  app.use('/api/v1', createMvpRouter(env, pool));
  let helper = '';
  const details = { displayName: 'Nutrition helper', email: `${randomUUID()}@example.test`, password: randomBytes(24).toString('hex'), status: 'ACTIVE' };
  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    const directory = new URL('../../../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()) await pool.query(await readFile(new URL(file, directory), 'utf8'));
    for (const id of [coach, other]) {
      await pool.query("INSERT INTO users(id,email,password_hash,role,account_status) VALUES($1,$2,'unused-test-hash','COACH','APPROVED')", [id, `${id}@example.test`]);
      await pool.query("INSERT INTO coach_profiles(user_id,display_name,business_name) VALUES($1,'Owner','Test coaching')", [id]);
    }
    await pool.query("INSERT INTO users(id,email,password_hash,role,account_status) VALUES($1,$2,'unused-test-hash','CLIENT','APPROVED')", [client, `${client}@example.test`]);
    await pool.query("INSERT INTO client_profiles(user_id,display_name) VALUES($1,'Client')", [client]);
    await pool.query("INSERT INTO coach_clients(coach_id,client_id,status) VALUES($1,$2,'APPROVED')", [coach, client]);
  }, 30000);
  afterAll(async () => { await identity.close(); await pool.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end(); });
  it('creates an owner-managed account, hashes credentials and validates permissions', async () => {
    expect((await request(app).post('/api/v1/coach/team').send(details)).status).toBe(401);
    expect((await request(app).post('/api/v1/coach/team').set('Authorization', token(coach)).send({ ...details, permissions: ['invented:write'] })).status).toBe(400);
    const created = await request(app).post('/api/v1/coach/team').set('Authorization', token(coach)).send(details);
    expect(created.status).toBe(201);
    helper = (created.body as { id: string }).id;
    const stored = (await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id=$1', [helper])).rows[0]!;
    expect(stored.password_hash).toMatch(/^\$argon2/);
    expect((await pool.query<{ permissions: string[] }>('SELECT permissions FROM coach_team_members WHERE user_id=$1', [helper])).rows[0]?.permissions).toEqual(currentSubCoachPermissions);
    const login = await request(app).post('/api/v1/auth/login').send({ email: details.email, password: details.password });
    expect(login.status).toBe(200);
    expect((login.body as { user: { teamCoachId: string } }).user.teamCoachId).toBe(coach);
    expect(JSON.stringify(login.body)).not.toContain('passwordHash');
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', token(helper));
    expect((me.body as { user: { id: string } }).user.id).toBe(helper);
    const list = await request(app).get('/api/v1/coach/team').set('Authorization', token(coach));
    expect((list.body as { members: unknown[] }).members).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('password');
    expect((await request(app).get('/api/v1/coach/team').set('Authorization', token(helper))).status).toBe(403);
    expect((await request(app).put(`/api/v1/coach/team/${helper}`).set('Authorization', token(other)).send(details)).status).toBe(404);
  });
  it('restores all coaching operations while protecting personal details in nested responses and edits', async () => {
    const setup = { firstName: 'Client', lastName: 'Example', email: `${client}@example.test`, birthDate: '1990-03-05', phone: 'PRIVATE_PHONE_987', weightUnit: 'KG', exerciseUnit: 'KG', programId: null, nutritionPlanId: null, membership: null, checkin: null };
    expect((await request(app).put(`/api/v1/coach/client-setup/${client}`).set('Authorization', token(coach)).send({ data: setup, revision: 0 })).status).toBe(200);
    await pool.query("INSERT INTO onboarding_submissions(coach_id,client_id,status,data,submitted_snapshot) VALUES($1,$2,'SUBMITTED',$3,$3)", [coach, client, { personalDetails: 'PRIVATE_IDENTITY_NOTE', age: 36, weight: 74, injuries: 'Coaching injury history', fitnessGoal: 'Improve strength' }]);
    await pool.query("INSERT INTO progress_entries(client_id,measurement_date,body_weight) VALUES($1,'2026-10-22',73)", [client]);
    await pool.query("INSERT INTO feedback_messages(coach_id,client_id,author_user_id,context,message) VALUES($1,$2,$2,'GENERAL','Coaching feedback remains visible')", [coach, client]);
    for (const path of ['/coach/clients', `/coach/clients/${client}/profile`, `/coach/clients/${client}/onboarding`, `/coach/client-setup/${client}`, '/coach/dashboard', '/coach/assignment-clients', '/coach/checkins', '/coach/invitations', '/coach/packages', '/feed/posts', `/feedback?clientId=${client}`]) {
      const result = await request(app).get(`/api/v1${path}`).set('Authorization', token(helper));
      expect(result.status, path).toBe(200);
      const serialized = JSON.stringify(result.body);
      for (const secret of [setup.email, setup.phone, setup.birthDate, 'PRIVATE_IDENTITY_NOTE']) expect(serialized, path).not.toContain(secret);
    }
    const profile = await request(app).get(`/api/v1/coach/clients/${client}/profile`).set('Authorization', token(helper));
    expect((profile.body as { profile: { onboarding: { data: { age: number | null; weight: number; injuries: string } }; progress: unknown[] } }).profile.onboarding.data).toMatchObject({ age: null, weight: 74, injuries: 'Coaching injury history' });
    expect((profile.body as { profile: { progress: unknown[] } }).profile.progress).toHaveLength(1);
    const ownerProfile = await request(app).get(`/api/v1/coach/clients/${client}/profile`).set('Authorization', token(coach));
    expect(JSON.stringify(ownerProfile.body)).toContain(setup.email);
    expect(JSON.stringify(ownerProfile.body)).toContain('PRIVATE_IDENTITY_NOTE');
    const current = await request(app).get(`/api/v1/coach/client-setup/${client}`).set('Authorization', token(helper));
    const redacted = current.body as { data: Record<string, unknown>; revision: number };
    expect((await request(app).put(`/api/v1/coach/client-setup/${client}`).set('Authorization', token(helper)).send({ data: { ...redacted.data, phone: 'overwrite attempt', birthDate: '2000-01-01', email: 'attacker@example.test', weightUnit: 'LB' }, revision: redacted.revision })).status).toBe(200);
    const stored = (await pool.query<{ data: Record<string, unknown> }>('SELECT data FROM client_setup WHERE coach_id=$1 AND client_id=$2', [coach, client])).rows[0]!.data;
    expect(stored).toMatchObject({ email: setup.email, phone: setup.phone, birthDate: setup.birthDate, weightUnit: 'LB' });
    expect((await request(app).get('/api/v1/coach/assignment-clients').set('Authorization', token(other))).body).toEqual({ relationships: [] });
    expect((await request(app).post(`/api/v1/auth/switch-client/${client}`).set('Authorization', token(helper))).status).toBe(403);
    expect((await request(app).post(`/api/v1/coach/clients/${client}/password-reset`).set('Authorization', token(helper))).status).toBe(403);
    expect((await request(app).get('/api/v1/coach/team').set('Authorization', token(helper))).status).toBe(403);
  });  it('creates and assigns owner training programs and keeps exercise ownership with the owner', async () => {
    const exercise = await request(app).post('/api/v1/exercises').set('Authorization', token(helper)).send({ name: 'Helper exercise', bodyPart: 'legs', equipment: 'body weight', target: 'quads', instructions: ['Perform controlled repetitions.'] });
    expect(exercise.status).toBe(201);
    const exerciseId = (exercise.body as { exercise: { id: string } }).exercise.id;
    expect((await pool.query<{ owner_coach_id: string }>('SELECT owner_coach_id FROM exercises WHERE external_id=$1', [exerciseId])).rows[0]?.owner_coach_id).toBe(coach);
    const workout = await request(app).post('/api/v1/coach/workout-templates').set('Authorization', token(helper)).send({ name: 'Helper workout', exercises: [{ exerciseId, sets: 3, repetitions: 10 }] });
    expect(workout.status).toBe(201);
    const templateId = (workout.body as { template: { id: string } }).template.id;
    expect((await request(app).put(`/api/v1/coach/workout-templates/${templateId}`).set('Authorization', token(helper)).send({ name: 'Edited helper workout', exercises: [{ exerciseId, sets: 4, repetitions: 8 }] })).status).toBe(200);
    const program = await request(app).post('/api/v1/coach/programs').set('Authorization', token(helper)).send({ name: 'Helper program', days: [{ templateId, dayLabel: 'Day one' }] });
    expect(program.status).toBe(201);
    const programId = (program.body as { program: { id: string } }).program.id;
    expect((await request(app).put(`/api/v1/coach/programs/${programId}`).set('Authorization', token(helper)).send({ name: 'Edited helper program', days: [{ templateId, dayLabel: 'Updated day' }] })).status).toBe(200);
    expect((await request(app).post(`/api/v1/coach/programs/${programId}/publish`).set('Authorization', token(helper))).status).toBe(200);
    expect((await request(app).post(`/api/v1/coach/programs/${programId}/assign`).set('Authorization', token(helper)).send({ clientId: client })).status).toBe(201);
    expect((await request(app).delete(`/api/v1/coach/programs/${programId}`).set('Authorization', token(other))).status).toBe(404);
    expect((await request(app).delete(`/api/v1/coach/programs/${programId}`).set('Authorization', token(helper))).status).toBe(204);
    expect((await pool.query<{ actor_user_id: string }>("SELECT actor_user_id FROM audit_events WHERE action='PROGRAM_ASSIGNED' AND metadata->>'programId'=$1", [programId])).rows[0]?.actor_user_id).toBe(helper);
  });
  it('manages invitations without exposing registration credentials or replacing hidden contacts', async () => {
    const setup = { firstName: 'New', lastName: 'Client', email: `${randomUUID()}@example.test`, phone: 'PRIVATE_INVITE_PHONE', birthDate: '1990-01-02', weightUnit: 'KG', exerciseUnit: 'KG', programId: null, nutritionPlanId: null, membership: null, checkin: null };
    const created = await request(app).post('/api/v1/coach/client-setup').set('Authorization', token(helper)).send(setup);
    expect(created.status).toBe(201);
    expect((created.body as { invitation: { token?: string } }).invitation.token).toBeUndefined();
    const invitationId = (created.body as { invitation: { id: string } }).invitation.id;
    const current = await request(app).get(`/api/v1/coach/client-setup/invitations/${invitationId}`).set('Authorization', token(helper));
    expect(current.status).toBe(200);
    expect(JSON.stringify(current.body)).not.toContain(setup.email);
    const loaded = current.body as { data: Record<string, unknown>; revision: number };
    expect((await request(app).put(`/api/v1/coach/client-setup/invitations/${invitationId}`).set('Authorization', token(helper)).send({ data: { ...loaded.data, phone: null, email: 'replacement@example.test', birthDate: null }, revision: loaded.revision })).status).toBe(200);
    const stored = (await pool.query<{ setup: Record<string, unknown> }>('SELECT setup FROM client_invitations WHERE id=$1', [invitationId])).rows[0]!.setup;
    expect(stored).toMatchObject({ email: setup.email, phone: setup.phone, birthDate: setup.birthDate });
  });
  it('allows helpers to moderate community posts as coaches', async () => {
    const clientToken = `Bearer ${issueAccessToken(env, { id: client, role: 'CLIENT' })}`;
    const created = await request(app).post('/api/v1/feed/posts').set('Authorization', clientToken).send({ body: 'Client coaching update' });
    expect(created.status).toBe(201);
    const postId = (created.body as { id: string }).id;
    const timeline = await request(app).get('/api/v1/feed/posts').set('Authorization', token(helper));
    expect((timeline.body as { items: { id: string; canDelete: boolean }[] }).items.find(item => item.id === postId)?.canDelete).toBe(true);
    expect((await request(app).delete(`/api/v1/feed/posts/${postId}`).set('Authorization', token(helper))).status).toBe(204);
  });
  it('shares the owner library, supports assignment and records the real helper as actor', async () => {
    const food = await request(app).post('/api/v1/coach/nutrition-library/foods').set('Authorization', token(helper)).send({ name: 'Helper oats', notes: '', servingSize: 100, unit: 'g', nutrients: { calories: 100, protein: 5, carbs: 20, fat: 2 } });
    expect(food.status).toBe(201);
    const savedFood = (food.body as { entry: { id: string; version: number } }).entry;
    expect((await request(app).put(`/api/v1/coach/nutrition-library/foods/${savedFood.id}`).set('Authorization', token(helper)).send({ name: 'Helper oats', notes: 'Edited by helper', servingSize: 100, unit: 'g', nutrients: { calories: 100, protein: 5, carbs: 20, fat: 2 }, version: savedFood.version })).status).toBe(200);
    const library = await request(app).get('/api/v1/coach/nutrition-library').set('Authorization', token(coach));
    expect(JSON.stringify(library.body)).toContain('Helper oats');
    const foreign = await request(app).get('/api/v1/coach/nutrition-library').set('Authorization', token(other));
    expect(JSON.stringify(foreign.body)).not.toContain('Helper oats');
    const event = await pool.query<{ actor_user_id: string }>("SELECT actor_user_id FROM audit_events WHERE action='NUTRITION_CREATED'");
    expect(event.rows[0]?.actor_user_id).toBe(helper);
    const supplements = await request(app).post('/api/v1/coach/nutrition-library/supplements').set('Authorization', token(helper)).send({ name: 'Helper supplements', notes: '', supplements: [{ name: 'Test supplement', timing: 'Morning', dosage: 'One', link: '' }] });
    expect(supplements.status).toBe(201);
    const id = (supplements.body as { entry: { id: string } }).entry.id;
    expect((await request(app).post(`/api/v1/coach/nutrition-library/supplements/${id}/assign`).set('Authorization', token(helper)).send({ clientId: client })).status).toBe(201);
  });
  it('applies permission reductions to existing tokens and prevents indirect bypasses', async () => {
    const existing = token(helper);
    expect((await request(app).put(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach)).send({ ...details, permissions: ['nutrition:read'] })).status).toBe(200);
    expect((await request(app).get('/api/v1/coach/nutrition-library').set('Authorization', existing)).status).toBe(200);
    expect((await request(app).post('/api/v1/coach/nutrition-library/foods').set('Authorization', existing).send({})).status).toBe(403);
    expect((await request(app).get('/api/v1/coach/programs').set('Authorization', existing)).status).toBe(403);
    expect((await request(app).post('/api/v1/coach/client-setup').set('Authorization', existing).send({})).status).toBe(403);
    expect((await request(app).get('/api/v1/coach/future-feature').set('Authorization', existing)).status).toBe(404);
    expect((await request(app).put(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach)).send({ ...details, status: 'SUSPENDED' })).status).toBe(200);
    expect((await request(app).get('/api/v1/coach/nutrition-library').set('Authorization', existing)).status).toBe(403);
    await request(app).put(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach)).send({ ...details, permissions: currentSubCoachPermissions });
  });
  it('rolls back team mutations when auditing fails and permanently revokes removed helpers', async () => {
    await pool.query("ALTER TABLE audit_events ADD CONSTRAINT fail_team CHECK(action<>'TEAM_MEMBER_REMOVED') NOT VALID");
    try {
      expect((await request(app).delete(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach))).status).toBe(500);
      expect((await pool.query<{ status: string }>('SELECT status FROM coach_team_members WHERE user_id=$1', [helper])).rows[0]?.status).toBe('ACTIVE');
    } finally { await pool.query('ALTER TABLE audit_events DROP CONSTRAINT fail_team'); }
    expect((await request(app).delete(`/api/v1/coach/team/${helper}`).set('Authorization', token(other))).status).toBe(404);
    expect((await request(app).delete(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach))).status).toBe(204);
    expect((await request(app).get('/api/v1/coach/nutrition-library').set('Authorization', token(helper))).status).toBe(403);
    expect((await request(app).put(`/api/v1/coach/team/${helper}`).set('Authorization', token(coach)).send(details)).status).toBe(404);
  });
});

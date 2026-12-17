import 'dotenv/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../config/environment.js';
import { issueAccessToken } from '../identity/auth.js';
import { permissionFor } from '../identity/team-access.js';
import { createMvpRouter } from './router.js';

type Lead = { id: string; status: string; email: string; fullName: string; goal: string; source: string; formName: string | null; invitationId: string | null };
type LeadForm = { id: string; publicId: string; leadCount: number; newCount: number };

it('maps lead routes to the leads team permission', () => {
  expect(permissionFor('/api/v1/coach/leads', 'GET')).toBe('leads:read');
  expect(permissionFor('/api/v1/coach/leads/abc/convert', 'POST')).toBe('leads:write');
  expect(permissionFor('/api/v1/coach/lead-forms/abc', 'DELETE')).toBe('leads:delete');
  expect(permissionFor('/api/v1/public/lead-forms/abc', 'GET')).toBeNull();
});

describe.skipIf(!process.env.DATABASE_URL)('leads', () => {
  const schema = `leads_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` });
  const env = validateEnvironment({ DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost/unused', JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), NODE_ENV: 'test' });
  const coach = randomUUID(), other = randomUUID();
  const token = (id: string) => `Bearer ${issueAccessToken(env, { id, role: 'COACH' })}`;
  const app = express(); app.use(express.json()); app.use(createMvpRouter(env, pool));
  let form: LeadForm;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    for (const file of ['001_identity_approvals.sql', '015_coach_team.sql', '019_leads.sql']) await pool.query(await readFile(new URL(`../../../db/migrations/${file}`, import.meta.url), 'utf8'));
    for (const id of [coach, other]) {
      await pool.query("INSERT INTO users(id,email,password_hash,role,account_status) VALUES($1,$2,'unused-test-hash','COACH','APPROVED')", [id, `${id}@example.test`]);
      await pool.query("INSERT INTO coach_profiles(user_id,display_name,business_name) VALUES($1,'Coach Casey','Casey Strength')", [id]);
    }
  }, 30000);
  afterAll(async () => { await pool.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end(); });

  it('creates a lead form with an unguessable public link that shows only public details', async () => {
    const created = await request(app).post('/coach/lead-forms').set('Authorization', token(coach))
      .send({ name: 'Website form', headline: 'Start your coaching', description: 'Tell me about you', askPhone: true });
    expect(created.status).toBe(201);
    form = (created.body as { form: LeadForm }).form;
    expect(form.publicId).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const publicView = await request(app).get(`/public/lead-forms/${form.publicId}`);
    expect(publicView.status).toBe(200);
    expect(publicView.body).toEqual({ form: { headline: 'Start your coaching', description: 'Tell me about you', askPhone: true, askGoal: true, coachName: 'Coach Casey', businessName: 'Casey Strength' } });
    expect((await request(app).get('/public/lead-forms/not-a-real-form-id-000')).status).toBe(404);
  });

  it('captures public submissions, merges repeats into one open lead and drops honeypot posts', async () => {
    const submit = (body: Record<string, unknown>) => request(app).post(`/public/lead-forms/${form.publicId}/submissions`).send(body);
    expect((await submit({ fullName: 'Pat Lee', email: 'Pat@Example.test', phone: '+1 555 0100', goal: 'Lose fat' })).status).toBe(201);
    const again = await submit({ fullName: 'Pat Lee', email: 'pat@example.test', goal: '' });
    expect(again.status).toBe(201);
    expect(again.body).toEqual({ message: 'Thanks! Your coach will be in touch soon.' });
    expect((await submit({ fullName: 'Spam Bot', email: 'bot@example.test', website: 'http://spam.test' })).status).toBe(201);
    expect((await submit({ fullName: 'X', email: 'not-an-email' })).status).toBe(400);

    const list = await request(app).get('/coach/leads').set('Authorization', token(coach));
    const body = list.body as { leads: Lead[]; counts: Record<string, number> };
    expect(body.leads).toHaveLength(1);
    expect(body.leads[0]).toMatchObject({ fullName: 'Pat Lee', email: 'pat@example.test', goal: 'Lose fat', source: 'FORM', formName: 'Website form', status: 'NEW' });
    expect(body.counts).toMatchObject({ NEW: 1, CONTACTED: 0 });
    const audits = await pool.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_type='LEAD' ORDER BY created_at");
    expect(audits.rows.map(row => row.action)).toEqual(['LEAD_SUBMITTED', 'LEAD_RESUBMITTED']);
  });

  it('keeps leads and forms private to their coach', async () => {
    expect((await request(app).get('/coach/leads').set('Authorization', token(other))).body).toMatchObject({ leads: [] });
    const lead = ((await request(app).get('/coach/leads').set('Authorization', token(coach))).body as { leads: Lead[] }).leads[0]!;
    expect((await request(app).patch(`/coach/leads/${lead.id}`).set('Authorization', token(other)).send({ status: 'LOST' })).status).toBe(404);
    expect((await request(app).post(`/coach/leads/${lead.id}/convert`).set('Authorization', token(other))).status).toBe(404);
    expect((await request(app).delete(`/coach/lead-forms/${form.id}`).set('Authorization', token(other))).status).toBe(404);
  });

  it('adds manual leads but rejects a second open lead for the same email', async () => {
    const created = await request(app).post('/coach/leads').set('Authorization', token(coach)).send({ fullName: 'Sam Ortiz', email: 'sam@example.test', notes: 'Met at the gym' });
    expect(created.status).toBe(201);
    expect((created.body as { lead: Lead }).lead).toMatchObject({ source: 'MANUAL', formName: null, status: 'NEW' });
    const duplicate = await request(app).post('/coach/leads').set('Authorization', token(coach)).send({ fullName: 'Pat Again', email: 'pat@example.test' });
    expect(duplicate.status).toBe(409);
  });

  it('moves a lead through the pipeline and converts it into a client invitation atomically', async () => {
    const lead = ((await request(app).get('/coach/leads?status=NEW').set('Authorization', token(coach))).body as { leads: Lead[] }).leads.find(item => item.email === 'pat@example.test')!;
    const contacted = await request(app).patch(`/coach/leads/${lead.id}`).set('Authorization', token(coach)).send({ status: 'CONTACTED', notes: 'Called Tuesday' });
    expect(contacted.status).toBe(200);
    expect((contacted.body as { lead: Lead & { notes: string } }).lead).toMatchObject({ status: 'CONTACTED', notes: 'Called Tuesday' });
    expect((await request(app).patch(`/coach/leads/${lead.id}`).set('Authorization', token(coach)).send({ status: 'CONVERTED' })).status).toBe(400);

    const converted = await request(app).post(`/coach/leads/${lead.id}/convert`).set('Authorization', token(coach));
    expect(converted.status).toBe(201);
    const result = converted.body as { lead: Lead; invitation: { invitationId: string; token: string }; delivery: { status: string } };
    expect(result.lead.status).toBe('CONVERTED');
    expect(result.lead.invitationId).toBe(result.invitation.invitationId);
    expect(result.delivery.status).toBe('not_configured');
    const invitation = await pool.query<{ email: string; coach_id: string }>('SELECT email::text,coach_id FROM client_invitations WHERE id=$1', [result.invitation.invitationId]);
    expect(invitation.rows[0]).toEqual({ email: 'pat@example.test', coach_id: coach });
    const audits = await pool.query<{ action: string }>('SELECT action FROM audit_events WHERE entity_id=ANY($1::uuid[]) ORDER BY action', [[lead.id, result.invitation.invitationId]]);
    expect(audits.rows.map(row => row.action)).toEqual(expect.arrayContaining(['CLIENT_INVITATION_CREATED', 'LEAD_CONVERTED', 'LEAD_STATUS_CHANGED']));

    expect((await request(app).post(`/coach/leads/${lead.id}/convert`).set('Authorization', token(coach))).status).toBe(409);
    expect((await request(app).patch(`/coach/leads/${lead.id}`).set('Authorization', token(coach)).send({ status: 'NEW' })).status).toBe(409);
    // The converted lead no longer blocks a new open lead with the same email.
    expect((await request(app).post('/coach/leads').set('Authorization', token(coach)).send({ fullName: 'Pat Lee', email: 'pat@example.test' })).status).toBe(201);
  });

  it('reports per-form counts and hides archived forms from the public', async () => {
    const forms = ((await request(app).get('/coach/lead-forms').set('Authorization', token(coach))).body as { forms: LeadForm[] }).forms;
    expect(forms[0]).toMatchObject({ id: form.id, leadCount: 1, newCount: 0 });
    expect((await request(app).delete(`/coach/lead-forms/${form.id}`).set('Authorization', token(coach))).status).toBe(204);
    expect((await request(app).get(`/public/lead-forms/${form.publicId}`)).status).toBe(404);
    expect((await request(app).post(`/public/lead-forms/${form.publicId}/submissions`).send({ fullName: 'Late Lead', email: 'late@example.test' })).status).toBe(404);
    expect((await request(app).put(`/coach/lead-forms/${form.id}`).set('Authorization', token(coach)).send({ name: 'Edited', headline: 'Edited headline' })).status).toBe(404);
    expect((await request(app).post(`/coach/lead-forms/${form.id}/restore`).set('Authorization', token(coach))).status).toBe(204);
    expect((await request(app).get(`/public/lead-forms/${form.publicId}`)).status).toBe(200);
  });
});

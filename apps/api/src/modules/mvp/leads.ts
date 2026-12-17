import { createHash, randomBytes } from 'node:crypto';
import { Router, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { Environment } from '../../config/environment.js';
import type { AuthenticatedRequest } from '../identity/auth.js';
import { ClientMailer } from '../identity/mailer.js';

const uuid = z.string().uuid();
const openStatuses = ['NEW', 'CONTACTED', 'QUALIFIED'] as const;
const leadStatuses = [...openStatuses, 'CONVERTED', 'LOST'] as const;
type LeadStatus = typeof leadStatuses[number];

const formSchema = z.object({
  name: z.string().trim().min(2).max(120),
  headline: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).default(''),
  askPhone: z.boolean().default(false),
  askGoal: z.boolean().default(true),
  confirmationMessage: z.string().trim().min(2).max(500).default('Thanks! Your coach will be in touch soon.'),
}).strict();

const contact = {
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().trim().min(3).max(40).regex(/^[0-9+().\-\s]+$/, 'Enter a valid phone number').optional().or(z.literal('')).transform(value => value || null),
  goal: z.string().trim().max(1000).default(''),
  message: z.string().trim().max(2000).default(''),
};
// `website` is a honeypot: people never see it, simple bots fill it in.
const submissionSchema = z.object({ ...contact, website: z.string().max(200).optional() }).strict();
const manualLeadSchema = z.object({ ...contact, notes: z.string().trim().max(4000).default('') }).strict();
const updateSchema = z.object({ status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'LOST']).optional(), notes: z.string().trim().max(4000).optional() })
  .strict().refine(value => value.status !== undefined || value.notes !== undefined, 'Provide a status or notes');

const formColumns = `f.id,f.public_id "publicId",f.name,f.headline,f.description,f.ask_phone "askPhone",f.ask_goal "askGoal",
  f.confirmation_message "confirmationMessage",f.archived_at "archivedAt",f.created_at "createdAt",f.updated_at "updatedAt"`;
const leadColumns = `l.id,l.form_id "formId",f.name "formName",l.source,l.full_name "fullName",l.email::text email,l.phone,l.goal,l.message,
  l.status,l.notes,l.invitation_id "invitationId",l.status_changed_at "statusChangedAt",l.created_at "createdAt",l.updated_at "updatedAt"`;

async function transaction<T>(pool: Pool, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const result = await work(c); await c.query('COMMIT'); return result; }
  catch (error) { await c.query('ROLLBACK'); throw error; }
  finally { c.release(); }
}
function audit(c: PoolClient, actorId: string | null, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}) {
  return c.query('INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)', [actorId, action, entityType, entityId, JSON.stringify(metadata)]);
}
function invalid(response: Response, error: z.ZodError) {
  return response.status(400).json({ code: 'VALIDATION_ERROR', message: error.issues[0]?.message ?? 'Invalid request', issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
}
function isUnique(error: unknown) { return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505'; }
function param(request: AuthenticatedRequest, name: string) { const value = request.params[name]; return typeof value === 'string' ? value : ''; }
function actor(request: AuthenticatedRequest) { return request.auth!.actorId ?? request.auth!.userId; }

/** Unauthenticated endpoints behind a coach's shareable lead form link. */
export function createPublicLeadFormRouter(pool: Pool): Router {
  const router = Router();
  const readLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });
  const submitLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { code: 'RATE_LIMITED', message: 'Too many submissions. Please try again later.' } });
  const liveForm = `SELECT ${formColumns},cp.display_name "coachName",cp.business_name "businessName",f.coach_id
    FROM lead_forms f JOIN users u ON u.id=f.coach_id JOIN coach_profiles cp ON cp.user_id=f.coach_id
    WHERE f.public_id=$1 AND f.archived_at IS NULL AND u.role='COACH' AND u.account_status='APPROVED'`;

  router.get('/:publicId', readLimiter, async (request, response) => {
    const row = (await pool.query<{ headline: string; description: string; askPhone: boolean; askGoal: boolean; coachName: string; businessName: string | null }>(liveForm, [request.params.publicId])).rows[0];
    if (!row) return response.status(404).json({ code: 'NOT_FOUND', message: 'This form is no longer available.' });
    return response.json({ form: { headline: row.headline, description: row.description, askPhone: row.askPhone, askGoal: row.askGoal, coachName: row.coachName, businessName: row.businessName } });
  });

  router.post('/:publicId/submissions', submitLimiter, async (request, response) => {
    const form = (await pool.query<{ id: string; coach_id: string; askPhone: boolean; askGoal: boolean; confirmationMessage: string }>(liveForm, [request.params.publicId])).rows[0];
    if (!form) return response.status(404).json({ code: 'NOT_FOUND', message: 'This form is no longer available.' });
    const parsed = submissionSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const data = parsed.data;
    // Same response either way, so bots and repeat visitors learn nothing.
    const accepted = () => response.status(201).json({ message: form.confirmationMessage });
    if (data.website) return accepted();
    await transaction(pool, async c => {
      const lead = (await c.query<{ id: string; inserted: boolean }>(`INSERT INTO leads(coach_id,form_id,source,full_name,email,phone,goal,message)
        VALUES($1,$2,'FORM',$3,$4,$5,$6,$7)
        ON CONFLICT (coach_id,email) WHERE status IN ('NEW','CONTACTED','QUALIFIED')
        DO UPDATE SET full_name=excluded.full_name,phone=COALESCE(excluded.phone,leads.phone),
          goal=CASE WHEN excluded.goal='' THEN leads.goal ELSE excluded.goal END,
          message=CASE WHEN excluded.message='' THEN leads.message ELSE excluded.message END,updated_at=now()
        RETURNING id,(xmax=0) inserted`,
        [form.coach_id, form.id, data.fullName, data.email, form.askPhone ? data.phone : null, form.askGoal ? data.goal : '', data.message])).rows[0]!;
      await audit(c, null, lead.inserted ? 'LEAD_SUBMITTED' : 'LEAD_RESUBMITTED', 'LEAD', lead.id, { formId: form.id });
    });
    return accepted();
  });
  return router;
}

/** Coach (and permitted helper) management of lead forms. */
export function createLeadFormsRouter(pool: Pool): Router {
  const router = Router();
  router.get('/', async (request: AuthenticatedRequest, response) => {
    const result = await pool.query(`SELECT ${formColumns},
        (SELECT count(*)::int FROM leads l WHERE l.form_id=f.id) "leadCount",
        (SELECT count(*)::int FROM leads l WHERE l.form_id=f.id AND l.status='NEW') "newCount"
      FROM lead_forms f WHERE f.coach_id=$1 ORDER BY f.archived_at NULLS FIRST,f.created_at DESC`, [request.auth!.userId]);
    response.json({ forms: result.rows });
  });
  router.post('/', async (request: AuthenticatedRequest, response) => {
    const parsed = formSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const d = parsed.data;
    const form = await transaction(pool, async c => {
      const row = (await c.query(`INSERT INTO lead_forms(coach_id,public_id,name,headline,description,ask_phone,ask_goal,confirmation_message)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [request.auth!.userId, randomBytes(18).toString('base64url'), d.name, d.headline, d.description, d.askPhone, d.askGoal, d.confirmationMessage])).rows[0] as { id: string };
      await audit(c, actor(request), 'LEAD_FORM_CREATED', 'LEAD_FORM', row.id);
      return (await c.query(`SELECT ${formColumns},0 "leadCount",0 "newCount" FROM lead_forms f WHERE f.id=$1`, [row.id])).rows[0] as Record<string, unknown>;
    });
    return response.status(201).json({ form });
  });
  router.put('/:id', async (request: AuthenticatedRequest, response) => {
    if (!uuid.safeParse(param(request, 'id')).success) return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead form not found' });
    const parsed = formSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const d = parsed.data;
    const form = await transaction(pool, async c => {
      const row = (await c.query(`UPDATE lead_forms SET name=$3,headline=$4,description=$5,ask_phone=$6,ask_goal=$7,confirmation_message=$8,updated_at=now()
        WHERE id=$1 AND coach_id=$2 AND archived_at IS NULL RETURNING id`, [param(request, 'id'), request.auth!.userId, d.name, d.headline, d.description, d.askPhone, d.askGoal, d.confirmationMessage])).rows[0] as { id: string } | undefined;
      if (!row) return undefined;
      await audit(c, actor(request), 'LEAD_FORM_UPDATED', 'LEAD_FORM', row.id);
      return (await c.query(`SELECT ${formColumns},(SELECT count(*)::int FROM leads l WHERE l.form_id=f.id) "leadCount",(SELECT count(*)::int FROM leads l WHERE l.form_id=f.id AND l.status='NEW') "newCount" FROM lead_forms f WHERE f.id=$1`, [row.id])).rows[0] as Record<string, unknown>;
    });
    return form ? response.json({ form }) : response.status(404).json({ code: 'NOT_FOUND', message: 'Lead form not found' });
  });
  const setArchived = (archive: boolean) => async (request: AuthenticatedRequest, response: Response) => {
    if (!uuid.safeParse(param(request, 'id')).success) return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead form not found' });
    const changed = await transaction(pool, async c => {
      const row = (await c.query<{ id: string }>(`UPDATE lead_forms SET archived_at=${archive ? 'now()' : 'NULL'},updated_at=now()
        WHERE id=$1 AND coach_id=$2 AND archived_at IS ${archive ? 'NULL' : 'NOT NULL'} RETURNING id`, [param(request, 'id'), request.auth!.userId])).rows[0];
      if (row) await audit(c, actor(request), archive ? 'LEAD_FORM_ARCHIVED' : 'LEAD_FORM_RESTORED', 'LEAD_FORM', row.id);
      return Boolean(row);
    });
    return changed ? response.status(204).send() : response.status(404).json({ code: 'NOT_FOUND', message: 'Lead form not found' });
  };
  router.delete('/:id', setArchived(true));
  router.post('/:id/restore', setArchived(false));
  return router;
}

/** Coach (and permitted helper) lead pipeline. */
export function createLeadsRouter(pool: Pool, environment: Environment): Router {
  const router = Router();
  const mailer = new ClientMailer(environment);
  const selectLead = (c: Pool | PoolClient, id: string, coachId: string) =>
    c.query(`SELECT ${leadColumns} FROM leads l LEFT JOIN lead_forms f ON f.id=l.form_id WHERE l.id=$1 AND l.coach_id=$2`, [id, coachId]).then(result => result.rows[0] as Record<string, unknown> | undefined);

  router.get('/', async (request: AuthenticatedRequest, response) => {
    const status = z.enum(leadStatuses).optional().safeParse(request.query.status || undefined);
    if (!status.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Unknown lead status' });
    const [leads, counts] = await Promise.all([
      pool.query(`SELECT ${leadColumns} FROM leads l LEFT JOIN lead_forms f ON f.id=l.form_id
        WHERE l.coach_id=$1 AND ($2::lead_status IS NULL OR l.status=$2) ORDER BY l.created_at DESC,l.id LIMIT 500`, [request.auth!.userId, status.data ?? null]),
      pool.query<{ status: LeadStatus; count: number }>('SELECT status,count(*)::int count FROM leads WHERE coach_id=$1 GROUP BY status', [request.auth!.userId]),
    ]);
    const byStatus = Object.fromEntries(leadStatuses.map(value => [value, 0])) as Record<LeadStatus, number>;
    for (const row of counts.rows) byStatus[row.status] = row.count;
    return response.json({ leads: leads.rows, counts: byStatus });
  });

  router.post('/', async (request: AuthenticatedRequest, response) => {
    const parsed = manualLeadSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const d = parsed.data;
    try {
      const lead = await transaction(pool, async c => {
        const row = (await c.query<{ id: string }>(`INSERT INTO leads(coach_id,source,full_name,email,phone,goal,message,notes) VALUES($1,'MANUAL',$2,$3,$4,$5,$6,$7) RETURNING id`,
          [request.auth!.userId, d.fullName, d.email, d.phone, d.goal, d.message, d.notes])).rows[0]!;
        await audit(c, actor(request), 'LEAD_CREATED', 'LEAD', row.id);
        return selectLead(c, row.id, request.auth!.userId);
      });
      return response.status(201).json({ lead });
    } catch (error) {
      if (isUnique(error)) return response.status(409).json({ code: 'LEAD_EXISTS', message: 'An open lead with this email already exists.' });
      throw error;
    }
  });

  router.patch('/:id', async (request: AuthenticatedRequest, response) => {
    if (!uuid.safeParse(param(request, 'id')).success) return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead not found' });
    const parsed = updateSchema.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    try {
      const result = await transaction(pool, async c => {
        const current = (await c.query<{ status: LeadStatus }>('SELECT status FROM leads WHERE id=$1 AND coach_id=$2 FOR UPDATE', [param(request, 'id'), request.auth!.userId])).rows[0];
        if (!current) return 'NOT_FOUND' as const;
        const nextStatus = parsed.data.status;
        if (nextStatus && nextStatus !== current.status && current.status === 'CONVERTED') return 'CONVERTED' as const;
        await c.query(`UPDATE leads SET status=COALESCE($3::lead_status,status),notes=COALESCE($4,notes),
            status_changed_at=CASE WHEN $3::lead_status IS NOT NULL AND $3::lead_status<>status THEN now() ELSE status_changed_at END,updated_at=now()
          WHERE id=$1 AND coach_id=$2`, [param(request, 'id'), request.auth!.userId, nextStatus ?? null, parsed.data.notes ?? null]);
        if (nextStatus && nextStatus !== current.status) await audit(c, actor(request), 'LEAD_STATUS_CHANGED', 'LEAD', param(request, 'id'), { previousStatus: current.status, newStatus: nextStatus });
        if (parsed.data.notes !== undefined) await audit(c, actor(request), 'LEAD_NOTES_UPDATED', 'LEAD', param(request, 'id'));
        return selectLead(c, param(request, 'id'), request.auth!.userId);
      });
      if (result === 'NOT_FOUND') return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead not found' });
      if (result === 'CONVERTED') return response.status(409).json({ code: 'LEAD_CONVERTED', message: 'A converted lead’s status cannot be changed.' });
      return response.json({ lead: result });
    } catch (error) {
      // Reopening a lost lead while another open lead has the same email.
      if (isUnique(error)) return response.status(409).json({ code: 'LEAD_EXISTS', message: 'Another open lead already uses this email.' });
      throw error;
    }
  });

  router.post('/:id/convert', async (request: AuthenticatedRequest, response) => {
    if (!uuid.safeParse(param(request, 'id')).success) return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead not found' });
    const coachId = request.auth!.userId;
    const result = await transaction(pool, async c => {
      const coach = await c.query("SELECT 1 FROM users WHERE id=$1 AND role='COACH' AND account_status='APPROVED'", [coachId]);
      if (!coach.rowCount) return 'COACH_NOT_APPROVED' as const;
      const lead = (await c.query<{ id: string; email: string; status: LeadStatus }>('SELECT id,email::text,status FROM leads WHERE id=$1 AND coach_id=$2 FOR UPDATE', [param(request, 'id'), coachId])).rows[0];
      if (!lead) return 'NOT_FOUND' as const;
      if (!(openStatuses as readonly string[]).includes(lead.status)) return 'NOT_OPEN' as const;
      // Same token scheme as PostgresIdentityStore.createClientInvitation.
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + 7 * 86_400_000);
      const invitation = (await c.query<{ id: string }>('INSERT INTO client_invitations(coach_id,email,token_hash,expires_at) VALUES($1,$2,$3,$4) RETURNING id',
        [coachId, lead.email, createHash('sha256').update(token).digest('hex'), expiresAt])).rows[0]!;
      await c.query("UPDATE leads SET status='CONVERTED',invitation_id=$3,status_changed_at=now(),updated_at=now() WHERE id=$1 AND coach_id=$2", [lead.id, coachId, invitation.id]);
      await audit(c, actor(request), 'CLIENT_INVITATION_CREATED', 'INVITATION', invitation.id, { leadId: lead.id });
      await audit(c, actor(request), 'LEAD_CONVERTED', 'LEAD', lead.id, { previousStatus: lead.status, invitationId: invitation.id });
      return { email: lead.email, invitation: { invitationId: invitation.id, token, expiresAt: expiresAt.toISOString() } };
    });
    if (result === 'COACH_NOT_APPROVED') return response.status(403).json({ code: 'COACH_NOT_APPROVED', message: 'Coach approval is required' });
    if (result === 'NOT_FOUND') return response.status(404).json({ code: 'NOT_FOUND', message: 'Lead not found' });
    if (result === 'NOT_OPEN') return response.status(409).json({ code: 'LEAD_NOT_OPEN', message: 'Only new, contacted or qualified leads can be invited.' });
    // Delivery uses the existing, optional invitation mailer after the commit.
    const delivery = await mailer.send(result.email, 'registration', result.invitation.token);
    return response.status(201).json({ lead: await selectLead(pool, param(request, 'id'), coachId), invitation: result.invitation, delivery });
  });
  return router;
}

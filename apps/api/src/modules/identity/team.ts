import argon2 from 'argon2';
import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Environment } from '../../config/environment.js';
import { authenticate } from './auth.js';
import { currentSubCoachPermissions, effectiveTeamPermissions } from './team-access.js';

const fields = z.object({
  displayName: z.string().trim().min(2).max(100),
  email: z.string().email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(12).max(128).optional(),
  permissions: z.array(z.string().refine(value => currentSubCoachPermissions.includes(value))).max(currentSubCoachPermissions.length).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE'),
}).strict();

export function createTeamRouter(environment: Environment, pool: Pool): Router {
  const router = Router();
  router.use(authenticate(environment, pool));
  router.use(async (request, response, next) => {
    if (request.auth?.teamCoachId) { response.status(403).json({ message: 'Only the workspace owner can manage sub-coaches.' }); return; }
    const owner = await pool.query("SELECT id FROM users WHERE id=$1 AND role='COACH' AND account_status='APPROVED'", [request.auth!.userId]);
    if (!owner.rowCount) { response.status(403).json({ message: 'An approved coach account is required.' }); return; }
    next();
  });
  router.get('/', async (request, response) => {
    const result = await pool.query<{ id: string; email: string; displayName: string; status: string; permissions: string[] }>(`SELECT t.user_id id,u.email,p.display_name "displayName",t.status,t.permissions FROM coach_team_members t JOIN users u ON u.id=t.user_id JOIN coach_profiles p ON p.user_id=t.user_id WHERE t.coach_id=$1 AND t.status<>'REMOVED' ORDER BY t.created_at`, [request.auth!.userId]);
    response.json({ members: result.rows.map(member => ({ ...member, permissions: effectiveTeamPermissions(member.permissions) })), permissions: currentSubCoachPermissions });
  });
  for (const method of ['post', 'put', 'delete'] as const) router[method](method === 'post' ? '/' : '/:id', async (request, response) => {
    const memberId = 'id' in request.params ? request.params.id : undefined;
    const parsed = method === 'delete' ? null : fields.safeParse(request.body);
    if (parsed && !parsed.success) return response.status(400).json({ message: 'Check the sub-coach details and permissions.' });
    const input = parsed?.success ? parsed.data : null;
    if (method === 'post' && !input?.password) return response.status(400).json({ message: 'Set a password of at least 12 characters.' });
    if (method !== 'post' && !z.string().uuid().safeParse(memberId).success) return response.status(400).json({ message: 'Invalid sub-coach.' });
    const hash = input?.password ? await argon2.hash(input.password) : null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize owner changes and prevent suspended owners from mutating a team.
      const owner = await client.query("SELECT id FROM users WHERE id=$1 AND role='COACH' AND account_status='APPROVED' FOR UPDATE", [request.auth!.userId]);
      if (!owner.rowCount) { await client.query('ROLLBACK'); return response.status(403).json({ message: 'Approved owner required.' }); }
      let id: string;
      let permissions = input?.permissions ?? currentSubCoachPermissions;
      if (method === 'post' && input) {
        id = (await client.query<{ id: string }>("INSERT INTO users(email,password_hash,role,account_status) VALUES($1,$2,'COACH',$3) RETURNING id", [input.email, hash, input.status === 'ACTIVE' ? 'APPROVED' : 'SUSPENDED'])).rows[0]!.id;
        await client.query('INSERT INTO coach_profiles(user_id,display_name,business_name) SELECT $1,$2,business_name FROM coach_profiles WHERE user_id=$3', [id, input.displayName, request.auth!.userId]);
        await client.query('INSERT INTO coach_team_members(user_id,coach_id,permissions,status) VALUES($1,$2,$3,$4)', [id, request.auth!.userId, [...new Set(permissions)], input.status]);
      } else {
        const member = await client.query<{ user_id: string; permissions: string[] }>("SELECT user_id,permissions FROM coach_team_members WHERE user_id=$1 AND coach_id=$2 AND status<>'REMOVED' FOR UPDATE", [memberId, request.auth!.userId]);
        if (!member.rows[0]) { await client.query('ROLLBACK'); return response.status(404).json({ message: 'Sub-coach not found.' }); }
        id = member.rows[0].user_id;
        permissions = input?.permissions ?? effectiveTeamPermissions(member.rows[0].permissions);
        if (method === 'delete') {
          await client.query("UPDATE coach_team_members SET status='REMOVED',permissions='{}',updated_at=now() WHERE user_id=$1", [id]);
          await client.query("UPDATE users SET account_status='SUSPENDED',updated_at=now() WHERE id=$1", [id]);
        } else if (input) {
          await client.query('UPDATE users SET email=$1,password_hash=COALESCE($2,password_hash),account_status=$3,updated_at=now() WHERE id=$4', [input.email, hash, input.status === 'ACTIVE' ? 'APPROVED' : 'SUSPENDED', id]);
          await client.query('UPDATE coach_profiles SET display_name=$1,updated_at=now() WHERE user_id=$2', [input.displayName, id]);
          await client.query('UPDATE coach_team_members SET permissions=$1,status=$2,updated_at=now() WHERE user_id=$3', [[...new Set(permissions)], input.status, id]);
        }
        await client.query('UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      }
      await client.query("INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,'COACH_TEAM_MEMBER',$3,$4)", [request.auth!.userId, method === 'post' ? 'TEAM_MEMBER_CREATED' : method === 'delete' ? 'TEAM_MEMBER_REMOVED' : 'TEAM_MEMBER_UPDATED', id, JSON.stringify({ permissions: method === 'delete' ? [] : [...new Set(permissions)], status: input?.status ?? 'REMOVED' })]);
      await client.query('COMMIT');
      return method === 'delete' ? response.status(204).send() : response.status(method === 'post' ? 201 : 200).json({ id });
    } catch (error) {
      await client.query('ROLLBACK');
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') return response.status(409).json({ message: 'An account already uses this email.' });
      throw error;
    } finally { client.release(); }
  });
  return router;
}

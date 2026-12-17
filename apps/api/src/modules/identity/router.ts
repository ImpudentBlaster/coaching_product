import argon2 from 'argon2';
import { Router, type NextFunction, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Environment } from '../../config/environment.js';
import { authenticate, issueAccessToken, requireRole, type AuthenticatedRequest } from './auth.js';
import { DemoIdentityStore, toPublicUser } from './demo-store.js';
import { PostgresIdentityStore } from './postgres-store.js';
import type { ApprovalStatus, PublicUser } from './types.js';
import { ClientAccess, ClientAccessError } from './client-access.js';
import { ClientMailer } from './mailer.js';
import { effectiveTeamPermissions } from './team-access.js';

const coachRegistrationSchema = z.object({
  email: z.string().email(), password: z.string().min(12).max(128),
  displayName: z.string().trim().min(2).max(100), businessName: z.string().trim().min(2).max(120),
});
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(128) });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const invitationSchema = z.object({ email: z.string().email() });
const clientRegistrationSchema = z.object({ token: z.string().min(20), password: z.string().min(12).max(128), displayName: z.string().trim().min(2).max(100) });
const passwordResetSchema = z.object({ token: z.string().min(20), newPassword: z.string().min(12).max(128) });
const profileSchema = z.object({ displayName: z.string().trim().min(2).max(100), businessName: z.string().trim().min(2).max(120).optional() });

type IdentityStore = DemoIdentityStore | PostgresIdentityStore;
export function createIdentityRouter(environment: Environment, store: IdentityStore): Router {
  const router = Router();
  async function sessionUser(user: PublicUser) {
    const publicUser: PublicUser = { id: user.id, email: user.email, role: user.role, displayName: user.displayName, businessName: user.businessName, approvalStatus: user.approvalStatus, createdAt: user.createdAt };
    if (!(store instanceof PostgresIdentityStore)) return publicUser;
    const member = (await store.pool.query<{ coach_id: string; permissions: string[] }>('SELECT coach_id,permissions FROM coach_team_members WHERE user_id=$1', [user.id])).rows[0];
    return member ? { ...publicUser, teamCoachId: member.coach_id, permissions: effectiveTeamPermissions(member.permissions) } : publicUser;
  }
  async function teamSessionAllowed(user: PublicUser) {
    if (!(store instanceof PostgresIdentityStore)) return true;
    const membership = (await store.pool.query<{ status: string; account_status: string }>('SELECT t.status,u.account_status FROM coach_team_members t JOIN users u ON u.id=t.coach_id WHERE t.user_id=$1', [user.id])).rows[0];
    return !membership || (membership.status === 'ACTIVE' && membership.account_status === 'APPROVED' && user.approvalStatus === 'APPROVED');
  }
  const mailer = new ClientMailer(environment);
  const clientAccess = store instanceof PostgresIdentityStore ? new ClientAccess(store.pool) : null;
  const jwtAuth = authenticate(environment, store instanceof PostgresIdentityStore ? store.pool : undefined);
  const auth = (request: AuthenticatedRequest, response: Response, next: NextFunction): void => {
    jwtAuth(request, response, () => {
      void (async () => {
        const user = request.auth ? await store.findById(request.auth.userId) : undefined;
        if (!user) { response.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required' }); return; }
        request.auth = { ...request.auth, userId: user.id, role: user.role, approvalStatus: user.approvalStatus };
        next();
      })().catch(next);
    });
  };
  const authLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

  router.post('/auth/coach/register', authLimiter, async (request, response) => {
    const parsed = coachRegistrationSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Check the submitted fields', details: parsed.error.flatten().fieldErrors });
    try {
      const user = await store.registerCoach(parsed.data);
      return response.status(201).json({ user });
    } catch (error) {
      if (error instanceof Error && error.message === 'EMAIL_EXISTS') return response.status(409).json({ code: 'EMAIL_EXISTS', message: 'An account already exists for this email' });
      throw error;
    }
  });

  router.post('/auth/login', authLimiter, async (request, response) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return response.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    const user = await store.findByEmail(parsed.data.email);
    if (!user || !(await argon2.verify(user.passwordHash, parsed.data.password))) return response.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    if (!await teamSessionAllowed(user)) return response.status(403).json({ message: 'Your team access is inactive. Contact your coach.' });
    if (user.role === 'CLIENT' && ['SUSPENDED','REJECTED'].includes(user.approvalStatus)) return response.status(403).json({ message: 'This client account is no longer available. Contact your coach.' });
    const refresh = await store.createRefreshSession(user.id); setRefreshCookie(response, refresh.token, environment);
    return response.json({ accessToken: issueAccessToken(environment, { ...user, sessionFamilyId: refresh.session.familyId }), user: await sessionUser(user) });
  });

  router.post('/auth/refresh', async (request, response) => {
    const token = getRefreshCookie(request);
    if (!token) return response.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required' });
    try { const rotated = await store.rotateRefreshSession(token); setRefreshCookie(response, rotated.token, environment); return response.json({ accessToken: issueAccessToken(environment, { ...rotated.user, sessionFamilyId: 'familyId' in rotated ? String(rotated.familyId) : undefined }), user: { ...await sessionUser(rotated.user), canSwitchBack: clientAccess ? await clientAccess.canSwitchBack(rotated.token) : false } }); }
    catch (error) {
      if (!(error instanceof Error) || !['INVALID_REFRESH', 'REFRESH_REUSE'].includes(error.message)) throw error;
      clearRefreshCookie(response, environment); return response.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required' });
    }
  });

  router.post('/auth/logout', async (request, response) => { const token = getRefreshCookie(request); if (token) await store.revokeRefreshToken(token); clearRefreshCookie(response, environment); return response.status(204).send(); });
  router.post('/auth/logout-all', auth, async (request: AuthenticatedRequest, response) => { if (request.auth) await store.revokeAllSessions(request.auth.userId); clearRefreshCookie(response, environment); return response.status(204).send(); });

  router.post('/auth/password-reset', authLimiter, async (request, response) => {
    const parsed = passwordResetSchema.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Check the submitted fields' });
    try { await store.usePasswordReset(parsed.data.token, parsed.data.newPassword); clearRefreshCookie(response, environment); return response.status(204).send(); }
    catch (error) { if (error instanceof Error && error.message === 'INVALID_RESET') return response.status(410).json({ code: 'INVALID_RESET', message: 'This reset code is invalid, expired, or already used' }); throw error; }
  });

  router.post('/auth/client/invitation', authLimiter, async (request,response)=>{
    response.set('Cache-Control','no-store');
    const parsed=z.object({token:z.string().min(20).max(256)}).strict().safeParse(request.body);
    if(!parsed.success)return response.status(400).json({message:'This invitation link is incomplete.'});
    try{return response.json({invitation:await store.previewClientInvitation(parsed.data.token)});}
    catch(error){
      if(error instanceof Error&&error.message==='INVITATION_USED')return response.status(410).json({message:'This invitation has already been used. Sign in with the account you created.'});
      if(error instanceof Error&&['INVALID_INVITATION','COACH_NOT_APPROVED'].includes(error.message))return response.status(410).json({message:'This invitation is invalid, expired, or no longer available. Ask your coach for a new link.'});
      throw error;
    }
  });
  router.post('/auth/client/register', authLimiter, async (request, response) => {
    const parsed = clientRegistrationSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Check the submitted fields', details: parsed.error.flatten().fieldErrors });
    try {
      const result = await store.registerClient(parsed.data);
      return response.status(201).json(result);
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_INVITATION') return response.status(410).json({ code: 'INVALID_INVITATION', message: 'This invitation is invalid, expired, or already used' });
      if (error instanceof Error && error.message === 'EMAIL_EXISTS') return response.status(409).json({ code: 'EMAIL_EXISTS', message: 'An account already exists for this email' });
      throw error;
    }
  });

  router.get('/auth/me', auth, async (request: AuthenticatedRequest, response) => {
    const user = request.auth ? await store.findById(request.auth.userId) : undefined;
    if (!user) return response.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required' });
    return response.json({ user: await sessionUser(user) });
  });

  router.patch('/auth/me', auth, async (request: AuthenticatedRequest, response) => {
    const parsed = profileSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Check the submitted fields', details: parsed.error.flatten().fieldErrors });
    const user = await store.updateProfile(request.auth?.userId ?? '', parsed.data.displayName, parsed.data.businessName);
    return response.json({ user: await sessionUser(user) });
  });

  router.get('/admin/overview', auth, requireRole('PLATFORM_ADMIN'), async (_request, response) => response.json({ overview: await store.getAdminOverview() }));
  router.get('/admin/audit-events', auth, requireRole('PLATFORM_ADMIN'), async (_request, response) => response.json({ events: await store.listAuditEvents() }));

  router.get('/admin/coaches', auth, requireRole('PLATFORM_ADMIN'), async (request, response) => {
    const rawStatus = typeof request.query.status === 'string' ? request.query.status : undefined;
    const status = rawStatus && ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'].includes(rawStatus) ? rawStatus as ApprovalStatus : undefined;
    return response.json({ coaches: await store.listCoaches(status) });
  });

  router.post('/admin/coaches/:coachId/approve', auth, requireRole('PLATFORM_ADMIN'), (request: AuthenticatedRequest, response) => transition(request, response, store, 'APPROVED', null));
  router.post('/admin/coaches/:coachId/reject', auth, requireRole('PLATFORM_ADMIN'), (request: AuthenticatedRequest, response) => {
    const parsed = reasonSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'A rejection reason is required' });
    return transition(request, response, store, 'REJECTED', parsed.data.reason);
  });
  router.post('/admin/coaches/:coachId/suspend', auth, requireRole('PLATFORM_ADMIN'), (request: AuthenticatedRequest, response) => {
    const parsed = reasonSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'A suspension reason is required' });
    return transition(request, response, store, 'SUSPENDED', parsed.data.reason);
  });
  router.post('/admin/coaches/:coachId/reopen', auth, requireRole('PLATFORM_ADMIN'), (request: AuthenticatedRequest, response) => transition(request, response, store, 'PENDING_REVIEW', null));
  router.post('/admin/users/:userId/password-reset', auth, requireRole('PLATFORM_ADMIN'), async (request: AuthenticatedRequest, response) => {
    const rawId = request.params.userId; const userId = typeof rawId === 'string' ? rawId : '';
    try { return response.status(201).json({ reset: await store.createPasswordReset(request.auth?.userId ?? '', userId) }); }
    catch { return response.status(404).json({ code: 'NOT_FOUND', message: 'User not found' }); }
  });

  router.post('/coach/invitations', auth, requireRole('COACH'), async (request: AuthenticatedRequest, response) => {
    const parsed = invitationSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Enter a valid client email' });
    try {
      const invitation = await (store instanceof PostgresIdentityStore ? store.createClientInvitation(request.auth!.userId, parsed.data.email, request.auth!.actorId) : store.createClientInvitation(request.auth!.userId, parsed.data.email));
      const delivery = await mailer.send(parsed.data.email, 'registration', invitation.token);
      return response.status(201).json({ invitation, delivery });
    } catch (error) {
      if (error instanceof Error && error.message === 'COACH_NOT_APPROVED') return response.status(403).json({ code: 'COACH_NOT_APPROVED', message: 'Coach approval is required' });
      throw error;
    }
  });
  router.get('/coach/invitations', auth, requireRole('COACH'), async (request: AuthenticatedRequest, response) => response.json({ invitations: await store.listInvitations(request.auth?.userId ?? '') }));
  router.delete('/coach/invitations/:invitationId', auth, requireRole('COACH'), async (request: AuthenticatedRequest, response) => {
    try { const rawId=request.params.invitationId; const invitationId=typeof rawId==='string'?rawId:''; return response.json({ invitation: await (store instanceof PostgresIdentityStore ? store.revokeInvitation(request.auth!.userId, invitationId, request.auth!.actorId) : store.revokeInvitation(request.auth!.userId, invitationId)) }); }
    catch (error) { if (error instanceof Error && ['INVITATION_NOT_FOUND','INVALID_INVITATION_TRANSITION'].includes(error.message)) return response.status(409).json({ code: 'INVALID_INVITATION_TRANSITION', message: 'This invitation cannot be revoked' }); throw error; }
  });

  router.get('/coach/clients', auth, requireRole('COACH'), async (request: AuthenticatedRequest, response) => {
    try { return response.json({ relationships: await store.listCoachClients(request.auth?.userId ?? '') }); }
    catch (error) { if (error instanceof Error && error.message === 'COACH_NOT_APPROVED') return response.status(403).json({ code: 'COACH_NOT_APPROVED', message: 'Coach approval is required' }); throw error; }
  });

  router.post('/coach/clients/:relationshipId/approve', auth, requireRole('COACH'), (request: AuthenticatedRequest, response) => transitionClient(request, response, store, 'APPROVED', null));
  router.post('/coach/clients/:relationshipId/reject', auth, requireRole('COACH'), (request: AuthenticatedRequest, response) => {
    const parsed = reasonSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'VALIDATION_ERROR', message: 'A rejection reason is required' });
    return transitionClient(request, response, store, 'REJECTED', parsed.data.reason);
  });

  router.get('/client/workspace', auth, requireRole('CLIENT'), async (request: AuthenticatedRequest, response) => response.json(await store.getClientWorkspace(request.auth?.userId ?? '')));

  router.post('/auth/switch-back', authLimiter, auth, requireRole('CLIENT'), async (request, response) => {
    if (!clientAccess) return response.status(403).json({ message: 'No coach session to return to.' });
    const switched = await clientAccess.switchBack(request.auth!.userId, getRefreshCookie(request) ?? '');
    const user = await store.findById(switched.coachId);
    if (!user) throw new Error('Coach not found after switch');
    setRefreshCookie(response, switched.token, environment);
    response.set('Cache-Control', 'no-store');
    return response.json({ accessToken: issueAccessToken(environment, { ...user, sessionFamilyId: switched.familyId }), user: await sessionUser(user) });
  });
  router.post('/auth/switch-client/:clientId', authLimiter, auth, requireRole('COACH'), async (request, response) => {
    if (!clientAccess) return response.status(503).json({ message: 'Client switching requires PostgreSQL mode.' });
    const clientId = z.string().uuid().parse(request.params.clientId);
    const switched = await clientAccess.switchClient(request.auth!.userId, clientId, getRefreshCookie(request) ?? '');
    const user = await store.findById(clientId);
    if (!user) throw new Error('Client not found after switch');
    setRefreshCookie(response, switched.token, environment);
    response.set('Cache-Control', 'no-store');
    return response.json({ accessToken: issueAccessToken(environment, { ...user, sessionFamilyId: switched.familyId }), user: { ...toPublicUser(user), canSwitchBack: true } });
  });
  router.delete('/coach/clients/:clientId', auth, requireRole('COACH'), async (request, response) => {
    if (!clientAccess) return response.status(503).json({ message: 'Client deletion requires PostgreSQL mode.' });
    await clientAccess.remove(request.auth!.userId, z.string().uuid().parse(request.params.clientId), request.auth!.actorId ?? request.auth!.userId);
    return response.status(204).send();
  });
  router.post('/coach/clients/:clientId/password-reset', authLimiter, auth, requireRole('COACH'), async (request, response) => {
    if (!clientAccess || !environment.SMTP_HOST || !environment.MAIL_FROM) return response.status(503).json({ message: 'Configure SMTP and MAIL_FROM before sending password reset emails.' });
    const reset = await clientAccess.reset(request.auth!.userId, z.string().uuid().parse(request.params.clientId));
    const delivery = await mailer.send(reset.email, 'reset', reset.token);
    return response.status(delivery.status === 'sent' ? 200 : 502).json({ delivery, message: delivery.status === 'sent' ? 'Password reset email sent.' : 'Email could not be sent. Please retry.' });
  });
  router.post('/coach/clients/:clientId/registration-mail', authLimiter, auth, requireRole('COACH'), async (request, response) => {
    if (!clientAccess || !environment.SMTP_HOST || !environment.MAIL_FROM) return response.status(503).json({ message: 'Configure SMTP and MAIL_FROM before sending registration emails.' });
    const client = await clientAccess.resendRegistered(request.auth!.userId, z.string().uuid().parse(request.params.clientId), request.auth!.actorId ?? request.auth!.userId);
    const delivery = await mailer.send(client.email, 'welcome');
    return response.status(delivery.status === 'sent' ? 200 : 502).json({ delivery, message: delivery.status === 'sent' ? 'Registration reminder sent.' : 'Email could not be sent. Please retry.' });
  });
  router.post('/coach/invitations/:invitationId/registration-mail', authLimiter, auth, requireRole('COACH'), async (request, response) => {
    if (!clientAccess || !environment.SMTP_HOST || !environment.MAIL_FROM) return response.status(503).json({ message: 'Configure SMTP and MAIL_FROM before sending registration emails.' });
    const invitation = await clientAccess.resendInvitation(request.auth!.userId, z.string().uuid().parse(request.params.invitationId), request.auth!.actorId ?? request.auth!.userId);
    const delivery = await mailer.send(invitation.email, 'registration', invitation.token);
    return response.status(delivery.status === 'sent' ? 200 : 502).json({ delivery, message: delivery.status === 'sent' ? 'Registration email sent. Earlier registration links are now invalid.' : 'Email could not be sent. Please retry.' });
  });
  router.use((error: unknown, _request: AuthenticatedRequest, response: Response, next: NextFunction) => {
    if (error instanceof ClientAccessError) { response.status(error.status).json({ message: error.message }); return; }
    if (error instanceof z.ZodError) { response.status(400).json({ message: 'Check the submitted fields.' }); return; }
    next(error);
  });

  return router;
}

function getRefreshCookie(request: AuthenticatedRequest): string | undefined {
  const cookies = request.cookies as Record<string, unknown> | undefined; const value = cookies?.refresh_token; return typeof value === 'string' ? value : undefined;
}
function setRefreshCookie(response: Response, token: string, environment: Environment): void { response.cookie('refresh_token', token, { httpOnly: true, secure: environment.NODE_ENV === 'production', sameSite: 'lax', path: '/api/v1/auth', maxAge: 30 * 24 * 60 * 60 * 1000 }); }
function clearRefreshCookie(response: Response, environment: Environment): void { response.clearCookie('refresh_token', { httpOnly: true, secure: environment.NODE_ENV === 'production', sameSite: 'lax', path: '/api/v1/auth' }); }

async function transitionClient(request: AuthenticatedRequest, response: Response, store: IdentityStore, target: 'APPROVED' | 'REJECTED', reason: string | null) {
  try {
    const rawId = request.params.relationshipId; const relationshipId = typeof rawId === 'string' ? rawId : '';
    return response.json({ relationship: await store.transitionClient({ relationshipId, coachId: request.auth?.userId ?? '', actorId: request.auth?.actorId ?? request.auth?.userId ?? '', target, reason }) });
  } catch (error) {
    if (error instanceof Error && error.message === 'CLIENT_NOT_FOUND') return response.status(404).json({ code: 'NOT_FOUND', message: 'Client not found' });
    if (error instanceof Error && error.message === 'INVALID_TRANSITION') return response.status(409).json({ code: 'INVALID_TRANSITION', message: 'This approval action is not allowed' });
    if (error instanceof Error && error.message === 'COACH_NOT_APPROVED') return response.status(403).json({ code: 'COACH_NOT_APPROVED', message: 'Coach approval is required' });
    throw error;
  }
}

async function transition(request: AuthenticatedRequest, response: Response, store: IdentityStore, target: ApprovalStatus, reason: string | null) {
  try {
    const rawCoachId = request.params.coachId;
    const coachId = typeof rawCoachId === 'string' ? rawCoachId : '';
    const coach = await store.transitionCoach({ coachId, actorId: request.auth?.actorId ?? request.auth?.userId ?? '', target, reason });
    return response.json({ coach });
  } catch (error) {
    if (error instanceof Error && error.message === 'COACH_NOT_FOUND') return response.status(404).json({ code: 'NOT_FOUND', message: 'Coach not found' });
    if (error instanceof Error && error.message === 'INVALID_TRANSITION') return response.status(409).json({ code: 'INVALID_TRANSITION', message: 'This approval action is not allowed' });
    throw error;
  }
}

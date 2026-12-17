import type { Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';
import { protectHelperResponse } from './client-privacy.js';

export const teamResources = ['dashboard', 'clients', 'invitations', 'nutrition', 'workouts', 'exercises', 'checkins', 'feedback', 'packages', 'subscriptions', 'feed', 'leads'] as const;
export const teamPermissions = teamResources.flatMap(resource => ['read', 'write', 'delete'].map(action => `${resource}:${action}`));
export const currentSubCoachPermissions = teamPermissions.concat('clients:assign');
const previousTrainingPreset = teamPermissions.filter(permission => /^(nutrition|workouts|exercises):/.test(permission)).concat('clients:assign');
export function effectiveTeamPermissions(permissions: string[]): string[] {
  if (permissions.length === previousTrainingPreset.length && previousTrainingPreset.every(permission => permissions.includes(permission))) return [...currentSubCoachPermissions];
  const effective = permissions.filter(permission => currentSubCoachPermissions.includes(permission));
  // Older full-access helpers used clients:read for assignment selectors.
  if (permissions.includes('clients:read') && effective.some(permission => /^(nutrition|workouts):/.test(permission)) && !effective.includes('clients:assign')) effective.push('clients:assign');
  return effective;
}

export function permissionFor(path: string, method: string): string | null {
  const clean = path.replace(/^\/api\/v1/, '');
  if (clean === '/coach/assignment-clients' && ['GET', 'HEAD'].includes(method)) return 'clients:assign';
  if (/^\/coach\/clients\/[^/]+\/password-reset\/?$/.test(clean)) return null;
  let resource: string | undefined;
  if (/^\/coach\/(dashboard|mvp-overview)(\/|$)/.test(clean)) resource = 'dashboard';
  else if (/^\/coach\/clients\/[^/]+\/.*(?:nutrition|supplement)/.test(clean)) resource = 'nutrition';
  else if (/^\/coach\/clients\/[^/]+\/.*(?:program|workout)/.test(clean)) resource = 'workouts';
  else if (/^\/coach\/(clients|client-setup)(\/|$)/.test(clean)) resource = 'clients';
  else if (/^\/coach\/invitations(\/|$)/.test(clean)) resource = 'invitations';
  else if (/^\/coach\/nutrition(?:-library)?(\/|$)/.test(clean)) resource = 'nutrition';
  else if (/^\/coach\/(programs|workout-templates|workouts)(\/|$)/.test(clean)) resource = 'workouts';
  else if (/^\/(exercises|exercise-media)(\/|$)/.test(clean)) resource = 'exercises';
  else if (/^\/coach\/checkins(\/|$)/.test(clean)) resource = 'checkins';
  else if (/^\/feedback(\/|$)/.test(clean)) resource = 'feedback';
  else if (/^\/coach\/packages(\/|$)/.test(clean)) resource = 'packages';
  else if (/^\/coach\/(leads|lead-forms)(\/|$)/.test(clean)) resource = 'leads';
  else if (/^\/coach\/subscription(\/|$)/.test(clean)) resource = 'subscriptions';
  else if (/^\/feed(\/|$)/.test(clean)) resource = 'feed';
  return resource ? `${resource}:${['GET','HEAD'].includes(method) ? 'read' : method === 'DELETE' ? 'delete' : 'write'}` : null;
}

export async function resolveTeamAccess(pool: Pool, request: Request, response: Response, next: NextFunction): Promise<void> {
  const actorId = request.auth!.userId;
  const member = (await pool.query<{ coach_id: string; permissions: string[]; status: string; account_status: string; member_status: string }>(`SELECT t.coach_id,t.permissions,t.status,u.account_status,m.account_status member_status FROM coach_team_members t JOIN users u ON u.id=t.coach_id JOIN users m ON m.id=t.user_id WHERE t.user_id=$1`, [actorId])).rows[0];
  if (!member) { next(); return; }
  if (member.status !== 'ACTIVE' || member.account_status !== 'APPROVED' || member.member_status !== 'APPROVED') { response.status(403).json({ message: 'Your team access is inactive. Contact your coach.' }); return; }
  const path = request.originalUrl.split('?')[0]!;
  request.auth!.actorId = actorId;
  request.auth!.teamCoachId = member.coach_id;
  const permissions = effectiveTeamPermissions(member.permissions);
  request.auth!.permissions = permissions;
  if (/^\/api\/v1\/auth\/(me|logout|logout-all)$/.test(path)) { next(); return; }
  protectHelperResponse(response);
  const permission = permissionFor(path, request.method);
  if (!permission || !permissions.includes(permission)) { response.status(403).json({ message: 'Your coach has not granted permission for this action.' }); return; }
  const body: unknown = request.body;
  if (permission === 'packages:write' && body && typeof body === 'object' && 'archived' in body && body.archived === true && !permissions.includes('packages:delete')) {
    response.status(403).json({ message: 'Package delete permission is required to archive a package.' }); return;
  }
  // Converting a lead issues a client invitation.
  if (/^\/api\/v1\/coach\/leads\/[^/]+\/convert\/?$/.test(path) && !permissions.includes('invitations:write')) {
    response.status(403).json({ message: 'Inviting a lead requires invitation write permission.' }); return;
  }
  // Client setup writes can change assignments and subscriptions together.
  if (/\/coach\/client-setup(?:\/|$)/.test(path) && !['GET','HEAD'].includes(request.method) && !['workouts:write','nutrition:write','subscriptions:write','checkins:write','packages:write'].every(value => permissions.includes(value))) {
    response.status(403).json({ message: 'Client setup requires workout, nutrition, membership, check-in, and package write permissions.' }); return;
  }
  request.auth!.userId = member.coach_id;
  next();
}

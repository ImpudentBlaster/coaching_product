import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';

export function createCoachOverviewRouter(pool: Pool): Router {
  const router = Router();
  router.get('/', async (request, response) => {
    const date = z.iso.date().optional().safeParse(request.query.date);
    if (!date.success) return response.status(400).json({ message: 'Use a valid dashboard date (YYYY-MM-DD).' });
    // One statement gives counts and lists the same snapshot. Every client record
    // is scoped to this coach's currently approved relationships and accounts.
    const result = await pool.query<{ overview: unknown }>(`
      WITH active_clients AS (
        SELECT cc.client_id, COALESCE(cp.display_name,'Client') AS name,u.email::text email,cc.created_at joined_at
        FROM coach_clients cc JOIN users u ON u.id=cc.client_id
        LEFT JOIN client_profiles cp ON cp.user_id=cc.client_id
        WHERE cc.coach_id=$1 AND cc.status='APPROVED' AND u.account_status='APPROVED'
      ), onboarding AS (
        SELECT o.client_id, a.name, o.submitted_at
        FROM onboarding_submissions o JOIN active_clients a ON a.client_id=o.client_id
        WHERE o.coach_id=$1 AND o.status='SUBMITTED'
      ), checkin_reviews AS (
        SELECT s.id,s.client_id,a.name,s.submitted_at,
          COALESCE(to_jsonb(c)->'form_snapshot'->>'name','Check-in') form_name
        FROM checkin_submissions s JOIN active_clients a ON a.client_id=s.client_id
        LEFT JOIN checkin_assignments c ON c.id=s.assignment_id AND c.coach_id=$1
        WHERE s.coach_id=$1 AND s.status='SUBMITTED'
      ), pending_clients AS (
        SELECT cc.id,cc.client_id,COALESCE(cp.display_name,'Client') AS name,cc.created_at
        FROM coach_clients cc JOIN users u ON u.id=cc.client_id
        LEFT JOIN client_profiles cp ON cp.user_id=cc.client_id
        WHERE cc.coach_id=$1 AND cc.status='PENDING_REVIEW' AND u.account_status='PENDING_REVIEW'
      ), due AS (
        SELECT c.id,c.client_id,a.name,c.due_date
        FROM checkin_assignments c JOIN active_clients a ON a.client_id=c.client_id
        LEFT JOIN checkin_submissions s ON s.assignment_id=c.id
        WHERE c.coach_id=$1 AND c.due_date<=COALESCE($2::date,CURRENT_DATE)
          AND (s.status IS NULL OR s.status='DRAFT')
      ), completed AS (
        SELECT w.id,w.client_id,a.name,w.completed_at,w.workout_snapshot
        FROM workout_sessions w JOIN active_clients a ON a.client_id=w.client_id
        WHERE w.coach_id=$1 AND w.status='COMPLETED' AND w.completed_at IS NOT NULL
      ), latest_clients AS (
        SELECT a.*,COALESCE(p.data->>'name',sub.plan_name) package_name,sub.status membership_status
        FROM active_clients a LEFT JOIN client_setup cs ON cs.client_id=a.client_id AND cs.coach_id=$1
        LEFT JOIN coaching_packages p ON p.id=cs.package_id AND p.coach_id=$1
        LEFT JOIN subscriptions sub ON sub.client_id=a.client_id AND sub.coach_id=$1
        ORDER BY a.joined_at DESC,a.client_id LIMIT 5
      ), latest_checkins AS (
        SELECT s.id,s.client_id,a.name,s.submitted_at,s.status,c.due_date,
          COALESCE(to_jsonb(c)->'form_snapshot'->>'name','Check-in') form_name
        FROM checkin_submissions s JOIN active_clients a ON a.client_id=s.client_id
        JOIN checkin_assignments c ON c.id=s.assignment_id AND c.coach_id=$1
        WHERE s.coach_id=$1 AND s.status IN ('SUBMITTED','REVIEWED') AND s.submitted_at IS NOT NULL
        ORDER BY s.submitted_at DESC,s.id LIMIT 5
      ), latest_messages AS (
        SELECT f.id,f.client_id,a.name,f.message,f.context,f.created_at,
          CASE WHEN f.author_user_id=$1 THEN 'You' ELSE a.name END author
        FROM feedback_messages f JOIN active_clients a ON a.client_id=f.client_id
        WHERE f.coach_id=$1 AND f.author_user_id=f.client_id ORDER BY f.created_at DESC,f.id LIMIT 5
      ), activity AS (
        SELECT 'workout:'||id AS id,client_id,name,'WORKOUT' AS kind,
          COALESCE(workout_snapshot->>'name','Workout') AS title,completed_at AS happened_at FROM completed
        UNION ALL
        SELECT 'onboarding:'||o.id,o.client_id,a.name,'ONBOARDING','Initial questionnaire',o.submitted_at
        FROM onboarding_submissions o JOIN active_clients a ON a.client_id=o.client_id
        WHERE o.coach_id=$1 AND o.status IN ('SUBMITTED','REVIEWED') AND o.submitted_at IS NOT NULL
        UNION ALL
        SELECT 'checkin:'||s.id,s.client_id,a.name,'CHECKIN','Check-in',s.submitted_at
        FROM checkin_submissions s JOIN active_clients a ON a.client_id=s.client_id
        WHERE s.coach_id=$1 AND s.status IN ('SUBMITTED','REVIEWED') AND s.submitted_at IS NOT NULL
      )
      SELECT json_build_object(
        'activeClients',(SELECT count(*)::int FROM active_clients),
        'pendingClients',(SELECT count(*)::int FROM pending_clients),
        'onboardingReviews',(SELECT count(*)::int FROM onboarding),
        'checkinReviews',(SELECT count(*)::int FROM checkin_reviews),
        'dueToday',(SELECT count(*)::int FROM due WHERE due_date=COALESCE($2::date,CURRENT_DATE)),
        'overdue',(SELECT count(*)::int FROM due WHERE due_date<COALESCE($2::date,CURRENT_DATE)),
        'completedWorkouts7d',(SELECT count(*)::int FROM completed WHERE completed_at>=now()-interval '7 days' AND completed_at<=now()),
        'latestClients',COALESCE((SELECT json_agg(json_build_object('clientId',client_id,'clientName',name,'email',email,'packageName',package_name,'membershipStatus',membership_status,'joinedAt',joined_at) ORDER BY joined_at DESC,client_id) FROM latest_clients),'[]'::json),
        'latestCheckins',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'formName',form_name,'submittedAt',submitted_at,'dueDate',due_date::text,'status',status) ORDER BY submitted_at DESC,id) FROM latest_checkins),'[]'::json),
        'latestMessages',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'author',author,'message',left(message,300),'context',context,'createdAt',created_at) ORDER BY created_at DESC,id) FROM latest_messages),'[]'::json),
        'onboarding',COALESCE((SELECT json_agg(json_build_object('clientId',client_id,'clientName',name,'submittedAt',submitted_at) ORDER BY submitted_at,client_id)
          FROM (SELECT * FROM onboarding ORDER BY submitted_at,client_id LIMIT 5) items),'[]'::json),
        'pendingClientItems',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'requestedAt',created_at) ORDER BY created_at,id)
          FROM (SELECT * FROM pending_clients ORDER BY created_at,id LIMIT 5) items),'[]'::json),
        'checkinReviewItems',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'formName',form_name,'submittedAt',submitted_at) ORDER BY submitted_at,id)
          FROM (SELECT * FROM checkin_reviews ORDER BY submitted_at,id LIMIT 5) items),'[]'::json),
        'dueCheckins',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'dueDate',due_date::text) ORDER BY due_date,id)
          FROM (SELECT * FROM due ORDER BY due_date,id LIMIT 5) items),'[]'::json),
        'activity',COALESCE((SELECT json_agg(json_build_object('id',id,'clientId',client_id,'clientName',name,'kind',kind,'title',title,'happenedAt',happened_at) ORDER BY happened_at DESC,id)
          FROM (SELECT * FROM activity ORDER BY happened_at DESC,id LIMIT 6) items),'[]'::json)
      ) overview`, [request.auth!.userId, date.data ?? null]);
    return response.json(result.rows[0]);
  });
  return router;
}

import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';

const fields=z.object({waterLitres:z.number().positive().max(20).nullable(),cardio:z.string().max(4000),goal:z.string().trim().max(150),targetDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v).nullable(),goalNotes:z.string().max(4000),countdown:z.boolean(),coachNotes:z.string().max(4000)}).strict().partial();
export function createGuidanceRouter(pool:Pool,coach:boolean):Router {
  const router=Router({mergeParams:true});
  router.use(async(req,res,next)=>{
    const clientId=coach?req.params.clientId:req.auth!.userId;
    if(!z.string().uuid().safeParse(clientId).success)return res.status(404).json({message:'Client not found'});
    const result=await pool.query<{coach_id:string;client_id:string}>(`SELECT cc.coach_id,cc.client_id FROM coach_clients cc JOIN users u ON u.id=cc.client_id JOIN users owner ON owner.id=cc.coach_id WHERE cc.client_id=$1 AND cc.status='APPROVED' AND u.account_status='APPROVED' AND owner.account_status='APPROVED' AND ($2::uuid IS NULL OR cc.coach_id=$2)`,[clientId,coach?req.auth!.userId:null]);
    if(!result.rows[0])return res.status(404).json({message:'Approved client not found'});
    res.locals.guidancePair=result.rows[0];next();
  });
  router.get('/',async(_req,res)=>{
    const pair=res.locals.guidancePair as {coach_id:string;client_id:string};
    const result=await pool.query<{data:Record<string,unknown>}>('SELECT data FROM client_guidance WHERE coach_id=$1 AND client_id=$2',[pair.coach_id,pair.client_id]);
    const data={...result.rows[0]?.data};if(!coach)delete data.coachNotes;
    return res.json({guidance:data});
  });
  if(coach)router.patch('/',async(req,res)=>{
    const parsed=fields.safeParse(req.body);if(!parsed.success)return res.status(400).json({message:'Check the guidance fields'});
    const pair=res.locals.guidancePair as {coach_id:string;client_id:string};
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      const access=await c.query("SELECT cc.id FROM coach_clients cc JOIN users u ON u.id=cc.client_id WHERE cc.coach_id=$1 AND cc.client_id=$2 AND cc.status='APPROVED' AND u.account_status='APPROVED' FOR UPDATE OF cc",[pair.coach_id,pair.client_id]);
      if(!access.rowCount){await c.query('ROLLBACK');return res.status(404).json({message:'Approved client not found'});}
      await c.query(`INSERT INTO client_guidance(coach_id,client_id,data) VALUES($1,$2,$3) ON CONFLICT(coach_id,client_id) DO UPDATE SET data=client_guidance.data || excluded.data,updated_at=now()`,[pair.coach_id,pair.client_id,JSON.stringify(parsed.data)]);
      await c.query("INSERT INTO audit_events(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,'CLIENT_GUIDANCE_UPDATED','CLIENT',$2,$3)",[req.auth!.actorId??req.auth!.userId,pair.client_id,JSON.stringify({fields:Object.keys(parsed.data)})]);
      await c.query('COMMIT');return res.status(204).send();
    }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
  });
  return router;
}

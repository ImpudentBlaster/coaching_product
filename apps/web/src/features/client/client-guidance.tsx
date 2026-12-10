import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { formatDate } from '../../lib/dates';
import type { Guidance } from '../coach/client-quick-actions';
import '../coach/client-quick-actions.css';

export function ClientGuidance(){
  const [data,setData]=useState<Guidance>();const [error,setError]=useState('');const [attempt,setAttempt]=useState(0);const [now,setNow]=useState(Date.now());
  useEffect(()=>{let active=true;setError('');void apiRequest<{guidance:Guidance}>('/client/guidance').then(r=>{if(active)setData(r.guidance);}).catch(()=>{if(active)setError('Unable to load your coaching guidance.');});return()=>{active=false;};},[attempt]);
  useEffect(()=>{if(!data?.countdown||!data.targetDate)return;const timer=setInterval(()=>setNow(Date.now()),30000);return()=>clearInterval(timer);},[data?.countdown,data?.targetDate]);
  if(error)return <section className="card"><p role="alert">{error}</p><button className="secondary" onClick={()=>setAttempt(n=>n+1)}>Retry guidance</button></section>;
  if(!data)return <p role="status">Loading coaching guidance…</p>;
  const remaining=data.targetDate?Math.max(0,new Date(`${data.targetDate}T00:00:00`).getTime()-now):0;
  const minutes=Math.floor(remaining/60000);
  if(!data.goal&&!data.cardio&&!data.waterLitres)return null;
  return <div className="client-guidance-grid">{data.goal&&<section className="card"><h2>Goal</h2><h3>{data.goal}</h3>{data.targetDate&&<p>{formatDate(data.targetDate)}</p>}<p>{data.goalNotes}</p>{data.countdown&&data.targetDate&&<div aria-label="Goal countdown">{remaining>0?<div className="goal-countdown">{[[Math.floor(minutes/1440),'Days'],[Math.floor(minutes/60)%24,'Hours'],[minutes%60,'Minutes']].map(([value,label])=><span key={label}><strong>{value}</strong>{label}</span>)}</div>:<p>Target date reached</p>}</div>}</section>}{data.cardio&&<section className="card"><h2>Cardio</h2><p>{data.cardio}</p></section>}{data.waterLitres&&<section className="card"><h2>Water goal</h2><p><strong>{data.waterLitres} L</strong> per day</p></section>}</div>;
}

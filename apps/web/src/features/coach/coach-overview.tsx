import { formatDate } from '../../lib/dates';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../lib/api';
import { ClientWizard } from './client-wizard';
import { DashboardLatest } from './dashboard-latest';
import './coach-overview.css';

export type CoachOverviewData = {
  activeClients: number; pendingClients: number; onboardingReviews: number;
  checkinReviews: number; dueToday: number; overdue: number; completedWorkouts7d: number;
  onboarding: Array<{clientId:string;clientName:string;submittedAt:string}>;
  pendingClientItems?: Array<{id:string;clientId:string;clientName:string;requestedAt:string}>;
  checkinReviewItems?: Array<{id:string;clientId:string;clientName:string;formName:string;submittedAt:string}>;
  dueCheckins: Array<{id:string;clientId:string;clientName:string;dueDate:string}>;
  activity: Array<{id:string;clientId:string;clientName:string;kind:'WORKOUT'|'ONBOARDING'|'CHECKIN';title:string;happenedAt:string}>;
  latestClients?: Array<{clientId:string;clientName:string;email:string;packageName:string|null;membershipStatus:string|null;joinedAt:string}>;
  latestCheckins?: Array<{id:string;clientId:string;clientName:string;formName:string;dueDate:string;submittedAt:string;status:string}>;
  latestMessages?: Array<{id:string;clientId:string;clientName:string;author:string;message:string;context:string;createdAt:string}>;
};

type QueueKind = 'checkin' | 'onboarding' | 'access';
type QueueItem = { key: string; kind: QueueKind; clientName: string; detail: string; since: string; to: string; action: string };
const filters: Array<{ id: QueueKind | 'all'; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'checkin', label: 'Check-ins' }, { id: 'onboarding', label: 'Onboarding' }, { id: 'access', label: 'Access' },
];
const kindLabel: Record<QueueKind, string> = { checkin: 'Check-in', onboarding: 'Onboarding', access: 'Access request' };

function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function waitingFor(value: string) {
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000);
  return days <= 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`;
}
function initials(name: string) { return name.split(' ').filter(Boolean).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase(); }

function buildQueue(data: CoachOverviewData): QueueItem[] {
  const items: QueueItem[] = [
    ...(data.checkinReviewItems ?? []).map(item => ({ key: `checkin:${item.id}`, kind: 'checkin' as const, clientName: item.clientName, detail: item.formName, since: item.submittedAt, to: `/coach/clients/${item.clientId}?tab=checkins`, action: `Review check-in from ${item.clientName}` })),
    ...data.onboarding.map(item => ({ key: `onboarding:${item.clientId}`, kind: 'onboarding' as const, clientName: item.clientName, detail: 'Initial questionnaire', since: item.submittedAt, to: `/coach/clients/${item.clientId}?tab=questionnaire`, action: `Review onboarding for ${item.clientName}` })),
    ...(data.pendingClientItems ?? []).map(item => ({ key: `access:${item.id}`, kind: 'access' as const, clientName: item.clientName, detail: 'Wants to join your coaching', since: item.requestedAt, to: '/coach?tab=clients', action: `Review access for ${item.clientName}` })),
  ];
  return items.sort((a, b) => a.since.localeCompare(b.since));
}

function UpNext({ data }: { data: CoachOverviewData }) {
  const [filter, setFilter] = useState<QueueKind | 'all'>('all');
  const totals: Record<QueueKind, number> = { checkin: data.checkinReviews, onboarding: data.onboardingReviews, access: data.pendingClients };
  const total = totals.checkin + totals.onboarding + totals.access;
  const queue = buildQueue(data).filter(item => filter === 'all' || item.kind === filter);
  const kinds = (filter === 'all' ? ['checkin', 'onboarding', 'access'] as const : [filter]);
  const shown = (kind: QueueKind) => buildQueue(data).filter(item => item.kind === kind).length;
  const remainder = kinds.map(kind => ({ kind, hidden: totals[kind] - shown(kind) })).filter(entry => entry.hidden > 0);
  const moreLink: Record<QueueKind, { to: string; text: (count: number) => string }> = {
    checkin: { to: '/coach/studio?tab=checkins', text: count => `${count} ${count === 1 ? 'check-in' : 'check-ins'} ready for review` },
    onboarding: { to: '/coach?tab=clients', text: count => `${count} more ${count === 1 ? 'questionnaire' : 'questionnaires'} to review` },
    access: { to: '/coach?tab=clients', text: count => `${count} ${count === 1 ? 'client needs' : 'clients need'} approval` },
  };
  return <section className="card up-next" id="up-next" aria-labelledby="up-next-title">
    <header className="up-next-head">
      <div><p className="eyebrow">Your next actions</p><h2 id="up-next-title">Up next</h2></div>
      <span className="overview-count" aria-label={`${total} waiting`}>{total}</span>
    </header>
    <div className="up-next-filters" role="group" aria-label="Filter up next">
      {filters.map(entry => { const count = entry.id === 'all' ? total : totals[entry.id]; return <button key={entry.id} type="button" aria-pressed={filter === entry.id} onClick={() => setFilter(entry.id)}>{entry.label}<span>{count}</span></button>; })}
    </div>
    {total === 0 ? <div className="overview-empty"><h3>You’re all caught up</h3><p>Check-ins to review, onboarding questionnaires and client access requests will appear here.</p></div>
      : queue.length === 0 && remainder.length === 0 ? <div className="overview-empty"><h3>Nothing waiting here</h3><p>Choose another filter to see the rest of your queue.</p></div>
      : <ul className="up-next-list">
        {queue.map(item => <li key={item.key} className="up-next-row">
          <span className="up-next-avatar" aria-hidden="true">{initials(item.clientName)}</span>
          <div className="up-next-main"><strong>{item.clientName}</strong><p><span className={`up-next-kind ${item.kind}`}>{kindLabel[item.kind]}</span>{item.detail}</p></div>
          <span className="up-next-age" title={formatDate(item.since)}>Waiting {waitingFor(item.since)}</span>
          <Link className="secondary" aria-label={item.action} to={item.to}>Review</Link>
        </li>)}
        {remainder.map(({ kind, hidden }) => <li key={`more-${kind}`} className="up-next-more"><Link to={moreLink[kind].to}>{shown(kind) > 0 ? `+ ${moreLink[kind].text(hidden)}` : moreLink[kind].text(hidden)} <span aria-hidden="true">→</span></Link></li>)}
      </ul>}
  </section>;
}

export function CoachOverview({name}:{name:string}) {
  const [data,setData] = useState<CoachOverviewData>();
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const [attempt,setAttempt] = useState(0);
  const [adding,setAdding] = useState(false);
  const today = localDate();
  const activity = data?.activity.filter(item => item.kind !== 'WORKOUT') ?? [];
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    void apiRequest<{overview:CoachOverviewData}>(`/coach/dashboard?date=${today}`).then(result=>{
      if(!active)return;
      setData(result.overview);
      window.dispatchEvent(new CustomEvent('forme:pending-work',{detail:result.overview.pendingClients+result.overview.onboardingReviews+result.overview.checkinReviews}));
    }).catch((error:unknown)=>{if(active)setError(error instanceof Error?error.message:'Unable to load dashboard.');})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[attempt,today]);
  if(adding)return <ClientWizard onClose={()=>setAdding(false)} onSaved={async()=>{setAttempt(value=>value+1);}}/>;
  return <section className="coach-overview">
    <header className="dashboard-head"><div><p className="eyebrow">Coach dashboard</p><h1>Your coaching overview</h1><p className="lede">Welcome, {name}. Here’s what needs you next.</p></div><div className="actions"><button className="secondary" disabled={loading} onClick={()=>setAttempt(value=>value+1)}>Refresh</button><button className="primary" onClick={()=>setAdding(true)}>Add client</button></div></header>
    {error?<div className="card overview-error" role="alert"><h2>Unable to load dashboard</h2><p>{error}</p><button className="secondary" onClick={()=>setAttempt(value=>value+1)}>Try again</button></div>
      :loading?<div className="overview-loading" role="status"><p>Loading your coaching overview…</p><div className="overview-workspace"><div className="card skeleton up-next-skeleton"/><div className="card skeleton"/></div></div>
      :data&&<>
        <div className="overview-workspace">
          <UpNext data={data}/>
          <aside className="overview-aside" aria-label="Coaching summary">
            <section className="card overview-panel"><header><div><p className="eyebrow">Client follow-through</p><h2>Due check-ins</h2></div><Link to="/coach/studio?tab=checkins">Manage →</Link></header>
              <div className="overview-stats">
                <Stat label="Check-ins due today" value={data.dueToday} to="/coach/studio?tab=checkins"/>
                <Stat label="Overdue check-ins" value={data.overdue} to="/coach/studio?tab=checkins" tone={data.overdue>0?'late':undefined}/>
              </div>
              {data.dueCheckins.length===0?<div className="overview-empty"><h3>No check-ins outstanding</h3><p>Unsubmitted check-ins appear here when they’re due.</p></div>
                :<><p className="overview-note">Awaiting client submission · oldest first</p><ul className="overview-due-list">{data.dueCheckins.map(item=><li key={item.id}><Link to={`/coach/clients/${item.clientId}?tab=checkins`}>{item.clientName}</Link><span className={`overview-due-tag ${item.dueDate<today?'late':''}`}>{item.dueDate<today?`Overdue · ${formatDate(item.dueDate)}`:'Due today'}</span></li>)}</ul>
                {data.dueToday+data.overdue>data.dueCheckins.length&&<p className="overview-note">Showing 5 of {data.dueToday+data.overdue} outstanding check-ins.</p>}</>}
            </section>
            <section className="card overview-panel"><header><div><p className="eyebrow">Roster</p><h2>Clients</h2></div></header>
              <div className="overview-stats">
                <Stat label="Active clients" value={data.activeClients} to="/coach?tab=clients"/>
                <Stat label="Awaiting approval" value={data.pendingClients} to="/coach?tab=clients"/>
              </div>
              <Link className="overview-panel-link" to="/coach?tab=clients">Manage clients →</Link>
            </section>
          </aside>
        </div>
        <DashboardLatest data={data}/>
        <section className="card overview-panel overview-activity"><header><div><p className="eyebrow">Across your clients</p><h2>Recent activity</h2></div><Link to="/coach/studio?tab=checkins">View check-ins →</Link></header>
          {activity.length===0?<div className="overview-empty"><h3>Your clients’ activity starts here</h3><p>Submitted questionnaires and check-ins will appear as clients get started.</p></div>:activity.map(item=><div className="overview-task" key={item.id}><span className="overview-task-icon" aria-hidden="true">✓</span><div><strong>{item.clientName}</strong><p>Submitted · {item.title}</p></div><time dateTime={item.happenedAt}>{formatDate(item.happenedAt)}</time></div>)}
        </section>
      </>}
  </section>;
}
function Stat({label,value,to,tone}:{label:string;value:number;to:string;tone?:'late'|undefined}) {
  return <Link className={`overview-stat${tone?` ${tone}`:''}`} to={to}><strong>{value}</strong><span>{label}</span></Link>;
}

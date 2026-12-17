import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { ActionMenu } from '../../components/action-menu';
import { Collection } from '../../components/collection';
import { EditorDialog } from '../../components/editor-dialog';
import { SelectControl } from '../../components/form-controls';
import { apiRequest, type Lead, type LeadForm, type LeadStatus } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/dates';
import { notify } from '../../lib/notify';
import { useAuth } from '../auth/auth-context';
import './leads.css';

const statusLabel: Record<LeadStatus, string> = { NEW: 'New', CONTACTED: 'Contacted', QUALIFIED: 'Qualified', CONVERTED: 'Invited', LOST: 'Lost' };
const statusOrder: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST'];
const openStatuses: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED'];
type Counts = Record<LeadStatus, number>;
type Delivery = { status: 'sent' | 'not_configured' | 'failed' };

function errorMessage(cause: unknown, fallback: string) { return cause instanceof Error ? cause.message : fallback; }
function publicFormUrl(publicId: string) { return `${window.location.origin}/f/${encodeURIComponent(publicId)}`; }
function copy(text: string, success: string) {
  void navigator.clipboard.writeText(text).then(() => notify.success(success)).catch(() => notify.error('Unable to copy. Select and copy the link manually.'));
}

export function LeadsPage() {
  const { user, ready } = useAuth();
  const [params] = useSearchParams();
  if (!ready) return <p role="status">Loading session…</p>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'COACH' || user.approvalStatus !== 'APPROVED') return <Navigate to="/" replace />;
  const can = (action: 'read' | 'write' | 'delete') => !user.teamCoachId || Boolean(user.permissions?.includes(`leads:${action}`));
  if (!can('read')) return <p>Your coach has not granted access to leads.</p>;
  const canInvite = !user.teamCoachId || Boolean(user.permissions?.includes('invitations:write'));
  return params.get('tab') === 'forms' ? <LeadFormsView canWrite={can('write')} canDelete={can('delete')}/> : <LeadsView canWrite={can('write')} canInvite={canInvite}/>;
}

function LeadsView({ canWrite, canInvite }: { canWrite: boolean; canInvite: boolean }) {
  const [params, setParams] = useSearchParams();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [counts, setCounts] = useState<Counts>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const filter = (statusOrder as string[]).includes(params.get('status') ?? '') ? params.get('status') as LeadStatus : null;
  const openId = params.get('lead');
  const open = leads.find(lead => lead.id === openId) ?? null;
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest<{ leads: Lead[]; counts: Counts }>('/coach/leads');
      setLeads(result.leads); setCounts(result.counts);
    } catch (cause) { setError(errorMessage(cause, 'Unable to load leads.')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  function setParam(key: string, value: string | null) {
    setParams(current => { const next = new URLSearchParams(current); if (value) next.set(key, value); else next.delete(key); return next; });
  }
  // Update in place rather than refetching, so an open lead's dialog keeps
  // matching what the server returned for it.
  function replace(next: Lead) {
    const previous = leads.find(item => item.id === next.id);
    setLeads(current => current.map(item => item.id === next.id ? next : item));
    if (previous && previous.status !== next.status) setCounts(current => current && { ...current, [previous.status]: current[previous.status] - 1, [next.status]: current[next.status] + 1 });
  }
  const visible = filter ? leads.filter(lead => lead.status === filter) : leads;
  const total = leads.length;
  return <section className="leads-page">
    <header className="dashboard-head"><div><p className="eyebrow">People</p><h1>Leads</h1><p className="lede">Prospects from your lead forms and the people you add yourself. Invite them when they’re ready to start.</p></div>
      <div className="actions"><Link className="secondary link-button" to="/coach/leads?tab=forms">Lead forms</Link>{canWrite && <button className="primary" onClick={() => setAdding(true)}>Add lead</button>}</div></header>
    <div className="lead-status-filters" role="group" aria-label="Filter leads by status">
      <button type="button" aria-pressed={filter === null} onClick={() => setParam('status', null)}>All<span>{total}</span></button>
      {statusOrder.map(status => <button key={status} type="button" aria-pressed={filter === status} onClick={() => setParam('status', status)}>{statusLabel[status]}<span>{counts?.[status] ?? 0}</span></button>)}
    </div>
    <Collection title="Leads" loading={loading} error={error} onRetry={() => void load()} searchPlaceholder="Search leads…"
      emptyState={filter ? { title: `No ${statusLabel[filter].toLowerCase()} leads`, description: 'Choose another status to see the rest of your leads.' } : { title: 'No leads yet', description: 'Create a lead form and share its link, or add a lead yourself.' }}>
      {visible.map(lead => <article className="lead-row" key={lead.id} data-search={`${lead.fullName} ${lead.email} ${lead.formName ?? 'Added manually'} ${statusLabel[lead.status]}`}>
        <span className="lead-avatar" aria-hidden="true">{lead.fullName.split(' ').filter(Boolean).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase()}</span>
        <div className="lead-main"><strong>{lead.fullName}</strong><span>{lead.email || 'Contact hidden'}</span></div>
        <span className="lead-source">{lead.formName ?? 'Added manually'}</span>
        <time className="lead-date" dateTime={lead.createdAt}>{formatDate(lead.createdAt)}</time>
        <span className={`lead-status ${lead.status.toLowerCase()}`}>{statusLabel[lead.status]}</span>
        <button type="button" className="secondary" aria-label={`Open lead ${lead.fullName}`} onClick={() => setParam('lead', lead.id)}>Open</button>
      </article>)}
    </Collection>
    {adding && <AddLeadDialog onClose={() => setAdding(false)} onSaved={lead => { setAdding(false); setLeads(current => [lead, ...current]); void load(); }}/>}
    {open && <LeadDialog key={open.id} lead={open} canWrite={canWrite} canInvite={canInvite} onClose={() => setParam('lead', null)} onSaved={replace}/>}
  </section>;
}

function AddLeadDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (lead: Lead) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const result = await apiRequest<{ lead: Lead }>('/coach/leads', { method: 'POST', body: JSON.stringify({
        fullName: String(data.get('fullName') ?? ''), email: String(data.get('email') ?? ''), phone: String(data.get('phone') ?? ''),
        goal: String(data.get('goal') ?? ''), notes: String(data.get('notes') ?? ''),
      }) });
      notify.success('Lead added.');
      onSaved(result.lead);
    } catch (cause) { setError(errorMessage(cause, 'Unable to add lead.')); }
    finally { setBusy(false); }
  }
  return <EditorDialog title="Add a lead" busy={busy} onClose={onClose}>
    <form className="lead-form-fields" onSubmit={event => void submit(event)}>
      {error && <p className="error" role="alert">{error}</p>}
      <label>Full name<input name="fullName" required minLength={2} maxLength={120}/></label>
      <label>Email<input name="email" type="email" required maxLength={254}/></label>
      <label>Phone <small>Optional</small><input name="phone" type="tel" maxLength={40}/></label>
      <label>Goal <small>Optional</small><textarea name="goal" maxLength={1000}/></label>
      <label>Notes <small>Only visible to your team</small><textarea name="notes" maxLength={4000}/></label>
      <button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add lead'}</button>
    </form>
  </EditorDialog>;
}

function LeadDialog({ lead, canWrite, canInvite, onClose, onSaved }: { lead: Lead; canWrite: boolean; canInvite: boolean; onClose: () => void; onSaved: (lead: Lead) => void }) {
  const [status, setStatus] = useState(lead.status);
  const [notes, setNotes] = useState(lead.notes);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [invite, setInvite] = useState<{ link: string; delivery: Delivery['status'] } | null>(null);
  const open = openStatuses.includes(lead.status);
  const dirty = status !== lead.status || notes !== lead.notes;
  async function save() {
    setBusy('save'); setError('');
    try {
      const body: { status?: LeadStatus; notes?: string } = {};
      if (status !== lead.status) body.status = status;
      if (notes !== lead.notes) body.notes = notes;
      const result = await apiRequest<{ lead: Lead }>(`/coach/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      notify.success('Lead updated.');
      onSaved(result.lead);
    } catch (cause) { setError(errorMessage(cause, 'Unable to update lead.')); }
    finally { setBusy(''); }
  }
  async function convert() {
    setBusy('convert'); setError('');
    try {
      const result = await apiRequest<{ lead: Lead; invitation: { token?: string }; delivery: Delivery }>(`/coach/leads/${lead.id}/convert`, { method: 'POST' });
      setInvite({ link: result.invitation.token ? `${window.location.origin}/register/client?invite=${encodeURIComponent(result.invitation.token)}` : '', delivery: result.delivery.status });
      notify.success(result.delivery.status === 'sent' ? 'Invitation emailed.' : 'Invitation created.');
      onSaved(result.lead);
    } catch (cause) { setError(errorMessage(cause, 'Unable to invite this lead.')); }
    finally { setBusy(''); }
  }
  return <EditorDialog title={lead.fullName} variant="drawer" busy={Boolean(busy)} trackChanges={false} onClose={onClose}>
    <div className="lead-detail">
      {error && <p className="error" role="alert">{error}</p>}
      <dl className="lead-facts">
        <div><dt>Email</dt><dd>{lead.email || 'Hidden'}</dd></div>
        {lead.phone !== null && <div><dt>Phone</dt><dd>{lead.phone || 'Hidden'}</dd></div>}
        <div><dt>Source</dt><dd>{lead.formName ?? 'Added manually'}</dd></div>
        <div><dt>Received</dt><dd>{formatDateTime(lead.createdAt)}</dd></div>
      </dl>
      {lead.goal && <section><h3>Goal</h3><p className="lead-text">{lead.goal}</p></section>}
      {lead.message && <section><h3>Message</h3><p className="lead-text">{lead.message}</p></section>}
      {lead.status === 'CONVERTED'
        ? <div className="lead-converted" role="status"><strong>Invited as a client</strong><p>An invitation was created {formatDateTime(lead.statusChangedAt)}. Track it under <Link to="/coach?tab=invitations">Invitations</Link>.</p></div>
        : <>
          <label>Status<SelectControl aria-label="Lead status" value={status} disabled={!canWrite} onChange={event => setStatus(event.target.value as LeadStatus)}>
            {(['NEW', 'CONTACTED', 'QUALIFIED', 'LOST'] as const).map(value => <option key={value} value={value}>{statusLabel[value]}</option>)}
          </SelectControl></label>
        </>}
      <label>Notes<textarea value={notes} disabled={!canWrite} maxLength={4000} onChange={event => setNotes(event.target.value)} placeholder="Calls, follow-ups, what they’re looking for…"/></label>
      {canWrite && <div className="lead-detail-actions">
        <button type="button" className="secondary" disabled={!dirty || Boolean(busy)} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
        {open && canInvite && <button type="button" className="primary" disabled={Boolean(busy) || dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => void convert()}>{busy === 'convert' ? 'Inviting…' : 'Invite as client'}</button>}
      </div>}
      {invite && <div className="invite-result">
        <strong>{invite.delivery === 'sent' ? 'Registration email sent' : 'Invitation ready'}</strong>
        {invite.delivery === 'failed' && <p>Email delivery failed. Share the link instead.</p>}
        {invite.delivery === 'not_configured' && <p>Email isn’t configured. Share this single-use link with the lead.</p>}
        {invite.link && <><input aria-label="Invitation link" readOnly value={invite.link}/><button type="button" className="secondary" onClick={() => copy(invite.link, 'Link copied.')}>Copy link</button></>}
      </div>}
    </div>
  </EditorDialog>;
}

type FormDraft = { name: string; headline: string; description: string; askPhone: boolean; askGoal: boolean; confirmationMessage: string };
const blankForm: FormDraft = { name: '', headline: '', description: '', askPhone: false, askGoal: true, confirmationMessage: 'Thanks! Your coach will be in touch soon.' };

function LeadFormsView({ canWrite, canDelete }: { canWrite: boolean; canDelete: boolean }) {
  const [forms, setForms] = useState<LeadForm[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<LeadForm | null | undefined>();
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setForms((await apiRequest<{ forms: LeadForm[] }>('/coach/lead-forms')).forms); }
    catch (cause) { setError(errorMessage(cause, 'Unable to load lead forms.')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function setArchived(form: LeadForm, archive: boolean) {
    setBusy(form.id);
    try {
      await apiRequest(archive ? `/coach/lead-forms/${form.id}` : `/coach/lead-forms/${form.id}/restore`, { method: archive ? 'DELETE' : 'POST' });
      notify.success(archive ? 'Form archived. Its link no longer accepts submissions.' : 'Form restored.');
      await load();
    } catch (cause) { notify.error(errorMessage(cause, 'Unable to update form.')); }
    finally { setBusy(''); }
  }
  return <section className="leads-page">
    <header className="dashboard-head"><div><p className="eyebrow">Intake</p><h1>Lead forms</h1><p className="lede">Share a form link on your website or social profiles. Submissions arrive in Leads.</p></div>
      <div className="actions"><Link className="secondary link-button" to="/coach/leads">View leads</Link>{canWrite && <button className="primary" onClick={() => setEditing(null)}>New lead form</button>}</div></header>
    <Collection title="Lead forms" loading={loading} error={error} onRetry={() => void load()} countLabel={forms.length === 1 ? 'form' : 'forms'}
      emptyState={{ title: 'No lead forms yet', description: 'Create a form, then share its link to start collecting leads.' }}>
      {forms.map(form => <article className="lead-form-row" key={form.id} data-search={`${form.name} ${form.headline}`}>
        <div className="lead-main"><strong>{form.name}</strong><span>{form.headline}</span></div>
        <span className="lead-form-count"><strong>{form.leadCount}</strong> {form.leadCount === 1 ? 'lead' : 'leads'}{form.newCount > 0 && <em> · {form.newCount} new</em>}</span>
        <span className={`lead-status ${form.archivedAt ? 'lost' : 'live'}`}>{form.archivedAt ? 'Archived' : 'Live'}</span>
        {!form.archivedAt && <button type="button" className="secondary" aria-label={`Copy link for ${form.name}`} onClick={() => copy(publicFormUrl(form.publicId), 'Form link copied.')}>Copy link</button>}
        <ActionMenu name={form.name} disabled={busy === form.id} items={[
          ...(!form.archivedAt ? [{ label: 'Open form', onSelect: () => window.open(publicFormUrl(form.publicId), '_blank', 'noopener') }] : []),
          ...(canWrite && !form.archivedAt ? [{ label: 'Edit', onSelect: () => setEditing(form) }] : []),
          ...(canDelete && !form.archivedAt ? [{ label: 'Archive', danger: true, onSelect: () => void setArchived(form, true) }] : []),
          ...(canWrite && form.archivedAt ? [{ label: 'Restore', onSelect: () => void setArchived(form, false) }] : []),
        ]}/>
      </article>)}
    </Collection>
    {editing !== undefined && <LeadFormDialog form={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); void load(); }}/>}
  </section>;
}

function LeadFormDialog({ form, onClose, onSaved }: { form: LeadForm | null; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<FormDraft>(form ? { name: form.name, headline: form.headline, description: form.description, askPhone: form.askPhone, askGoal: form.askGoal, confirmationMessage: form.confirmationMessage } : blankForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof FormDraft>(key: K, value: FormDraft[K]) => setDraft(current => ({ ...current, [key]: value }));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await apiRequest(form ? `/coach/lead-forms/${form.id}` : '/coach/lead-forms', { method: form ? 'PUT' : 'POST', body: JSON.stringify(draft) });
      notify.success(form ? 'Lead form saved.' : 'Lead form created. Copy its link to start sharing.');
      onSaved();
    } catch (cause) { setError(errorMessage(cause, 'Unable to save lead form.')); }
    finally { setBusy(false); }
  }
  return <EditorDialog title={form ? 'Edit lead form' : 'New lead form'} busy={busy} onClose={onClose}>
    <form className="lead-form-fields" onSubmit={event => void submit(event)}>
      {error && <p className="error" role="alert">{error}</p>}
      <label>Form name <small>Only you see this</small><input value={draft.name} required minLength={2} maxLength={120} onChange={event => set('name', event.target.value)} placeholder="Instagram bio link"/></label>
      <label>Headline<input value={draft.headline} required minLength={2} maxLength={160} onChange={event => set('headline', event.target.value)} placeholder="Start your coaching journey"/></label>
      <label>Introduction <small>Optional</small><textarea value={draft.description} maxLength={2000} onChange={event => set('description', event.target.value)}/></label>
      <fieldset><legend>Questions</legend>
        <p className="lead-fieldset-note">Name and email are always asked. A message box is always available.</p>
        <label className="lead-check"><input type="checkbox" checked={draft.askGoal} onChange={event => set('askGoal', event.target.checked)}/>Ask for their main goal</label>
        <label className="lead-check"><input type="checkbox" checked={draft.askPhone} onChange={event => set('askPhone', event.target.checked)}/>Ask for a phone number</label>
      </fieldset>
      <label>Confirmation message<textarea value={draft.confirmationMessage} required minLength={2} maxLength={500} onChange={event => set('confirmationMessage', event.target.value)}/></label>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : form ? 'Save form' : 'Create form'}</button>
    </form>
  </EditorDialog>;
}

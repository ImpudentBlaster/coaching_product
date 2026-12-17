import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { apiRequest } from '../../lib/api';
import { EditorDialog, Notice } from '../../components/editor-dialog';
import { useAuth } from '../auth/auth-context';
import { Collection } from '../../components/collection';
import './coach-team.css';

type Member = { id: string; displayName: string; email: string; status: 'ACTIVE' | 'SUSPENDED'; permissions: string[] };
export function CoachTeam() {
  const { user, ready } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [editing, setEditing] = useState<Member | null | undefined>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const formId = useId();
  const load = useCallback(async () => {
    setLoading(true);
    try { const result = await apiRequest<{ members: Member[]; permissions: string[] }>('/coach/team'); setMembers(result.members); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load sub-coaches.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (user?.role === 'COACH' && !user.teamCoachId) void load(); }, [load, user]);
  if (!ready) return <p role="status">Loading session…</p>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'COACH' || user.teamCoachId || user.approvalStatus !== 'APPROVED') return <Navigate to="/" replace />;
  function edit(member: Member | null) { setEditing(member); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const password = String(form.get('password') ?? '');
      await apiRequest(editing ? `/coach/team/${editing.id}` : '/coach/team', { method: editing ? 'PUT' : 'POST', body: JSON.stringify({ displayName: form.get('displayName'), email: form.get('email'), status: form.get('status'), ...(password ? { password } : {}) }) });
      setEditing(undefined); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save sub-coach.'); }
    finally { setBusy(false); }
  }
  async function remove(member: Member) {
    if (!window.confirm(`Remove ${member.displayName}'s access to your workspace?`)) return;
    setBusy(true);
    try { await apiRequest(`/coach/team/${member.id}`, { method: 'DELETE' }); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to remove sub-coach.'); }
    finally { setBusy(false); }
  }
  return <section className="coach-home coach-team"><div className="dashboard-head"><div><p className="eyebrow">Your team</p><h1>Sub-coaches</h1><p className="lede">A helping hand for your coaching workspace. Client personal details stay private.</p></div><button className="primary" disabled={loading || busy} onClick={() => edit(null)}>Add sub-coach</button></div>
    <Collection title="Team members" columns={['Name', 'Email', 'Status', 'Access', 'Actions']} loading={loading} error={editing === undefined ? error : ''} onRetry={() => void load()} countLabel={members.length === 1 ? 'sub-coach' : 'sub-coaches'} searchPlaceholder="Search by name or email…" {...(!members.length ? { emptyState: { title: 'Build your coaching team', description: 'No sub-coaches yet. Add a helper to share your workload.' } } : {})}>
      {members.map(member => <tr key={member.id} data-search={`${member.displayName} ${member.email} ${member.status}`}>
        <td><div className="team-member"><span className="avatar" aria-hidden="true">{member.displayName.charAt(0).toUpperCase()}</span><strong>{member.displayName}</strong></div></td>
        <td><span className="team-email">{member.email}</span></td>
        <td><span className={`status ${member.status === 'ACTIVE' ? 'approved' : 'suspended'}`}>{member.status === 'ACTIVE' ? 'Active' : 'Suspended'}</span></td>
        <td><div className="team-access"><strong>Coaching workspace</strong><small>Client personal details hidden</small></div></td>
        <td><div className="team-row-actions"><button className="secondary" disabled={busy} onClick={() => edit(member)}>Edit</button><button className="danger" disabled={busy} onClick={() => void remove(member)}>Remove</button></div></td>
      </tr>)}
    </Collection>
    {editing !== undefined && <EditorDialog title={editing ? 'Edit sub-coach' : 'Add sub-coach'} busy={busy} onClose={() => setEditing(undefined)} footerContent={close => <div className="team-editor-actions"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button><button type="submit" form={formId} className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save sub-coach'}</button></div>}>
      <form id={formId} className="team-editor" onSubmit={event => void save(event)}>
        <Notice message={error} error onClear={() => setError('')} />
        <div className="team-editor-intro"><h3>Account details</h3><p>{editing ? 'Update your helper’s profile and workspace access.' : 'Create a sign-in for someone on your coaching team.'}</p></div>
        <fieldset className="team-editor-fields" disabled={busy}><legend className="sr-only">Sub-coach account</legend>
          <label>Name<input name="displayName" autoComplete="name" required minLength={2} maxLength={100} defaultValue={editing?.displayName} placeholder="Full name" /></label>
          <label>Email<input name="email" type="email" autoComplete="email" required defaultValue={editing?.email} placeholder="name@example.com" /></label>
          <label>{editing ? 'New password (optional)' : 'Password'}<input name="password" aria-label={editing ? 'New password (optional)' : 'Password'} type="password" autoComplete="new-password" required={!editing} minLength={12} maxLength={128} aria-describedby={`${formId}-password-help`} /><small id={`${formId}-password-help`}>{editing ? 'Leave blank to keep the current password.' : 'Use at least 12 characters. Share sign-in details directly.'}</small></label>
          <label>Status<select name="status" aria-label="Status" defaultValue={editing?.status ?? 'ACTIVE'} aria-describedby={`${formId}-status-help`}><option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option></select><small id={`${formId}-status-help`}>Suspending a helper pauses their workspace access.</small></label>
        </fieldset>
        <aside className="team-privacy" aria-label="Helper access and privacy"><span className="team-privacy-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/></svg></span><div><h3>Coaching access. Client privacy.</h3><p>Helpers can manage clients, plans, check-ins, feedback, packages, and community.</p><p>Client contact details, date of birth, and personal information are hidden.</p></div></aside>
        <p className="team-session-note">Only you can manage the team. Account changes end existing sessions.</p>
      </form>
    </EditorDialog>}
  </section>;
}

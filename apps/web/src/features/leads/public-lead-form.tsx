import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { apiRequest, type PublicLeadForm } from '../../lib/api';
import './leads.css';

/** Public, unauthenticated form a coach shares to collect leads. */
export function PublicLeadFormPage() {
  const { publicId = '' } = useParams();
  const [form, setForm] = useState<PublicLeadForm>();
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  useEffect(() => {
    let active = true;
    apiRequest<{ form: PublicLeadForm }>(`/public/lead-forms/${encodeURIComponent(publicId)}`)
      .then(result => { if (active) setForm(result.form); })
      .catch((cause: unknown) => { if (active) setLoadError(cause instanceof Error ? cause.message : 'This form is unavailable.'); });
    return () => { active = false; };
  }, [publicId]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '');
    setBusy(true); setError('');
    try {
      const result = await apiRequest<{ message: string }>(`/public/lead-forms/${encodeURIComponent(publicId)}/submissions`, { method: 'POST', body: JSON.stringify({
        fullName: value('fullName'), email: value('email'), message: value('message'), website: value('website'),
        ...(form?.askPhone ? { phone: value('phone') } : {}), ...(form?.askGoal ? { goal: value('goal') } : {}),
      }) });
      setDone(result.message);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to send your details. Please try again.'); }
    finally { setBusy(false); }
  }
  return <main className="public-lead">
    <div className="public-lead-card">
      {loadError ? <div role="alert"><h1>Form unavailable</h1><p>{loadError}</p></div>
        : !form ? <p role="status">Loading…</p>
        : done ? <div role="status" className="public-lead-done"><span aria-hidden="true">✓</span><h1>Thanks for reaching out</h1><p>{done}</p></div>
        : <>
          <p className="public-lead-coach">{form.businessName ?? form.coachName}</p>
          <h1>{form.headline}</h1>
          {form.description && <p className="public-lead-intro">{form.description}</p>}
          <form onSubmit={event => void submit(event)}>
            {error && <p className="error" role="alert">{error}</p>}
            <label>Full name<input name="fullName" autoComplete="name" required minLength={2} maxLength={120}/></label>
            <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254}/></label>
            {form.askPhone && <label>Phone <small>Optional</small><input name="phone" type="tel" autoComplete="tel" maxLength={40}/></label>}
            {form.askGoal && <label>What’s your main goal? <small>Optional</small><textarea name="goal" maxLength={1000}/></label>}
            <label>Anything else? <small>Optional</small><textarea name="message" maxLength={2000}/></label>
            {/* Hidden from people; automated spam fills it in. */}
            <div className="public-lead-trap" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off"/></label></div>
            <button className="primary" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
            <p className="public-lead-privacy">Your details go only to {form.coachName}.</p>
          </form>
        </>}
    </div>
  </main>;
}

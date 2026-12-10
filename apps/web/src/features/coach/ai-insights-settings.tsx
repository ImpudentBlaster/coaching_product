import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';

type Settings = { configured: boolean; model: string; updatedAt: string | null; available: boolean };
const models = [
  { id: 'gpt-4o-mini', label: 'GPT-4o mini · faster and lower cost' },
  { id: 'gpt-4o', label: 'GPT-4o · higher capability' },
] as const;
export function AiInsightsSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function load() { const result = await apiRequest<Settings>('/coach/ai-insights/settings'); setSettings(result); setModel(models.some(option => option.id === result.model) ? result.model : 'gpt-4o-mini'); }
  useEffect(() => { void load().catch(cause => setError(cause instanceof Error ? cause.message : 'Unable to load AI settings.')); }, []);
  async function save(event: FormEvent) { event.preventDefault(); if (busy || !apiKey.trim()) return; setBusy(true); setError(''); setMessage(''); try { await apiRequest('/coach/ai-insights/settings', { method: 'PUT', body: JSON.stringify({ apiKey, model }) }); setApiKey(''); await load(); setMessage('AI provider key saved securely.'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save the key.'); } finally { setBusy(false); } }
  async function remove() { if (busy) return; setBusy(true); setError(''); try { await apiRequest('/coach/ai-insights/settings', { method: 'DELETE' }); await load(); setMessage('AI provider key removed.'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to remove the key.'); } finally { setBusy(false); } }
  return <section className="card profile-card ai-settings-card"><div className="ai-settings-intro"><p className="eyebrow">Private coaching tools</p><h2>AI progress insights</h2><p>Configure the OpenAI API key used to prepare progress reflections for clients, based on submitted check-ins and measurements.</p></div>
    <div className="ai-settings-controls">
      {!settings ? <p role="status">Loading AI settings…</p> : !settings.available ? <p role="status">AI insights are not enabled on this server. The server administrator must configure AI_SETTINGS_ENCRYPTION_KEY.</p> : <>
        <p role="status">{settings.configured ? `Key configured · model ${settings.model}` : 'No provider key configured.'}</p>
        <form onSubmit={save}>
          <label>{settings.configured ? 'Replace OpenAI API key' : 'OpenAI API key'}<input type="password" autoComplete="new-password" value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder="Paste key; it is never shown again" minLength={20} maxLength={500} required /></label>
          <label>Model<select value={model} onChange={event => setModel(event.target.value)} required>{models.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <div className="ai-settings-actions"><button className="primary" disabled={busy || !apiKey.trim()}>{busy ? 'Saving…' : settings.configured ? 'Replace key' : 'Save key'}</button>{settings.configured && <button type="button" className="secondary" disabled={busy} onClick={() => void remove()}>Remove key</button>}</div>
        </form>
      </>}
      {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
    </div>
  </section>;
}

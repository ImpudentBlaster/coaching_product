import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

type Insight = { id: string; insight: string; createdAt: string };

export function ClientAiInsights() {
  const [insights, setInsights] = useState<Insight[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      const result = await apiRequest<{ insights: Insight[] }>('/client/ai-insights');
      const loaded = Array.isArray(result.insights) ? result.insights : [];
      console.info('[ai-insights] client dashboard loaded insights', { count: loaded.length });
      setInsights(loaded);
    } catch (cause) {
      console.warn('[ai-insights] client dashboard could not load insights', { reason: cause instanceof Error ? cause.message : 'unknown' });
      setError(cause instanceof Error ? cause.message : 'Unable to load progress insights.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <section className="card client-ai-insights" aria-labelledby="client-ai-insights-title">
    <div><p className="eyebrow">From your coaching team</p><h2 id="client-ai-insights-title">Progress insights</h2></div>
    <p className="client-ai-insights-intro">Personalized reflections based on your submitted check-ins and progress measurements.</p>
    {error && <p role="alert">{error}<button className="secondary" type="button" onClick={() => void load()}>Try again</button></p>}
    {!error && insights.length === 0 && <p>Your coach’s progress insights will appear here when they’re available.</p>}
    {insights.map(item => <article className="client-ai-insight" key={item.id}><p>{item.insight}</p><small>Generated {new Date(item.createdAt).toLocaleString()}</small></article>)}
  </section>;
}

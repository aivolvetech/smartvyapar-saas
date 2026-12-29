import { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';

type ApiClient = ReturnType<typeof createApiClient>;
type DrawerTab = 'ai' | 'tours' | 'help' | 'practice';

export function VyaparAiDrawer({
  open,
  onClose,
  tenantId,
  api,
  currentRoute,
  organizationId,
  onNavigate
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  api: ApiClient;
  currentRoute: string;
  organizationId?: string;
  onNavigate: (route: string) => void;
}) {
  const [tab, setTab] = useState<DrawerTab>('ai');
  const [language, setLanguage] = useState<'en' | 'hi' | 'hinglish'>('en');
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiReply, setAiReply] = useState<{
    answer: string;
    steps: string[];
    navigationLinks: Array<{ label: string; route: string }>;
    completionPercent: number;
  } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [tours, setTours] = useState<Array<{ key: string; title: string; route: string; steps: Array<{ title: string; explanation: string }> }>>([]);
  const [activeTourKey, setActiveTourKey] = useState<string | null>(null);
  const [tourStepIdx, setTourStepIdx] = useState(0);
  const [helpQuery, setHelpQuery] = useState('');
  const [helpTopics, setHelpTopics] = useState<Array<{ key: string; title: string; summary: string; route: string; implemented: boolean }>>([]);
  const [practice, setPractice] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (!open) return;
    if (tab === 'tours' && tours.length === 0) {
      void api.getM11Tours(tenantId).then((res) => setTours(res as typeof tours)).catch(() => undefined);
    } else if (tab === 'help') {
      void api.getM11Help(tenantId, helpQuery || undefined).then((res) => setHelpTopics(res as typeof helpTopics)).catch(() => undefined);
    } else if (tab === 'practice' && !practice) {
      void api.getM11Practice(tenantId).then((res) => setPractice(res)).catch(() => undefined);
    }
  }, [open, tab, tenantId, api, tours.length, helpQuery, practice]);

  if (!open) return null;

  async function submitQuestion(qText?: string) {
    const prompt = (qText ?? question).trim();
    if (!prompt) return;
    setBusy(true);
    setAiError(null);
    try {
      const res = await api.askVyaparAi(tenantId, {
        question: prompt,
        language,
        routeContext: currentRoute,
        organizationId: organizationId || null
      });
      setAiReply(res as typeof aiReply);
      if (!qText) setQuestion('');
    } catch (err: unknown) {
      setAiError(err instanceof Error ? err.message : 'Unable to reach Vyapar AI Assistant.');
    } finally {
      setBusy(false);
    }
  }

  const activeTour = tours.find((t) => t.key === activeTourKey) ?? null;
  const activeStep = activeTour?.steps[tourStepIdx] ?? null;

  return (
    <aside
      aria-label="Vyapar AI Assistant"
      style={{
        position: 'fixed',
        top: '56px',
        right: 0,
        bottom: 0,
        width: 'min(420px, 100vw)',
        background: 'var(--bg-elevated, #ffffff)',
        borderLeft: '1px solid var(--border-subtle, #e2e8f0)',
        boxShadow: '-8px 0 24px rgba(15, 23, 42, 0.08)',
        zIndex: 60,
        display: 'flex',
        flexDirection: 'column',
        padding: '16px',
        gap: '12px',
        overflowY: 'auto'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <strong style={{ fontSize: '15px' }}>Vyapar AI Assistant</strong>
          <div style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)' }}>Route: {currentRoute}</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close Vyapar AI Assistant">Close</button>
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        {(['ai', 'tours', 'help', 'practice'] as DrawerTab[]).map((t) => (
          <button
            key={t}
            type="button"
            className={tab === t ? 'primary' : ''}
            onClick={() => setTab(t)}
          >
            {t === 'ai' ? 'Assistant' : t === 'tours' ? 'Tours' : t === 'help' ? 'Help Center' : 'Practice Mode'}
          </button>
        ))}
      </div>

      {tab === 'ai' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <label style={{ fontSize: '12px' }}>
            Language
            <select value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'hi' | 'hinglish')}>
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">हिन्दी (Hindi)</option>
            </select>
          </label>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {[
              'How do I start using Smart Vyapar?',
              'Which master data should I import first?',
              'Why is my product import failing?'
            ].map((sample) => (
              <button key={sample} type="button" onClick={() => void submitQuestion(sample)} style={{ fontSize: '11px' }}>
                {sample}
              </button>
            ))}
          </div>
          <textarea
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask in English, Hindi, or Hinglish..."
          />
          <button type="button" className="primary" disabled={busy || !question.trim()} onClick={() => void submitQuestion()}>
            {busy ? 'Thinking…' : 'Ask Vyapar AI'}
          </button>
          {aiError && <p style={{ color: '#b91c1c', fontSize: '12px' }}>{aiError}</p>}
          {aiReply && (
            <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '10px', fontSize: '13px' }}>
              <p style={{ marginTop: 0 }}><strong>{aiReply.answer}</strong></p>
              <ol style={{ paddingLeft: '18px' }}>
                {aiReply.steps.map((s, idx) => <li key={idx}>{s}</li>)}
              </ol>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
                {aiReply.navigationLinks.map((l) => (
                  <button key={l.route} type="button" onClick={() => onNavigate(l.route)}>Open {l.label}</button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'tours' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {activeTour && activeStep ? (
            <div style={{ border: '2px solid #0369a1', borderRadius: '6px', padding: '10px' }}>
              <strong>{activeTour.title} (Step {tourStepIdx + 1}/{activeTour.steps.length})</strong>
              <p><strong>{activeStep.title}:</strong> {activeStep.explanation}</p>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button type="button" disabled={tourStepIdx === 0} onClick={() => setTourStepIdx((i) => i - 1)}>Back</button>
                {tourStepIdx + 1 < activeTour.steps.length ? (
                  <button type="button" className="primary" onClick={() => setTourStepIdx((i) => i + 1)}>Next</button>
                ) : (
                  <button type="button" className="primary" onClick={() => setActiveTourKey(null)}>Finish</button>
                )}
                <button type="button" onClick={() => setActiveTourKey(null)}>Exit</button>
              </div>
            </div>
          ) : (
            tours.map((tour) => (
              <div key={tour.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
                <span style={{ fontSize: '13px' }}>{tour.title}</span>
                <button type="button" onClick={() => { onNavigate(tour.route); setActiveTourKey(tour.key); setTourStepIdx(0); }}>Start</button>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'help' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <input value={helpQuery} onChange={(e) => setHelpQuery(e.target.value)} placeholder="Search help topics..." />
          {helpTopics.map((topic) => (
            <div key={topic.key} style={{ borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <strong>{topic.title}</strong>
                {!topic.implemented && <span style={{ fontSize: '10px', color: '#b45309' }}>Not in Phase 1</span>}
              </div>
              <p style={{ fontSize: '12px', margin: '4px 0' }}>{topic.summary}</p>
              <button type="button" onClick={() => onNavigate(topic.route)}>Go to screen</button>
            </div>
          ))}
        </div>
      )}

      {tab === 'practice' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ background: '#fef3c7', border: '1px solid #f59e0b', padding: '8px', borderRadius: '6px', fontSize: '12px' }}>
            <strong>ISOLATED PRACTICE MODE</strong> — Synthetic demo dataset (`DEMO001`–`DEMO005`). Zero impact on live stock or accounting.
          </div>
          <button type="button" onClick={() => void api.resetM11Practice(tenantId).then((r) => setPractice(r))}>Reset Demo Workspace</button>
          {practice && (
            <pre style={{ fontSize: '11px', background: '#f8fafc', padding: '8px', borderRadius: '4px', overflowX: 'auto' }}>
              {JSON.stringify({
                resetCount: practice.reset_count,
                completedExercises: practice.completed_exercises_json
              }, null, 2)}
            </pre>
          )}
        </div>
      )}
    </aside>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
type Tab = 'ai' | 'tours' | 'help' | 'practice';
type Tour = {
  key: string;
  title: string;
  route: string;
  steps: Array<{ targetSelector: string; title: string; explanation: string }>;
};
type Reply = {
  answer?: string;
  summary?: string;
  steps?: string[];
  nextSteps?: string[];
  navigationLinks?: Array<{ label: string; route: string }>;
  providerMode?: string;
};
type Practice = {
  demo_dataset_json: {
    products: Array<{ code: string; name: string; price: string }>;
    customers: Array<{ name: string }>;
    suppliers: Array<{ name: string }>;
    warehouse: { name: string };
    exercises: string[];
  };
  completed_exercises_json: string[];
};
const exercises: Record<string, string> = {
  import_five_products:
    'Review the five products and their unit prices. Explain why each needs a unique code.',
  import_three_customers:
    'Review the three customers. Explain how customer codes prevent duplicates.',
  import_two_suppliers: 'Review both suppliers and choose one for a sample purchase.',
  configure_warehouse: 'Identify the sample godown and explain why stock belongs to a warehouse.',
  create_opening_stock:
    'Imagine counting 10 Demo Biscuit units. Explain why opening stock requires a physical count.',
  create_purchase_order: 'Plan an order for 5 Demo Juice units. An order does not receive stock.',
  receive_goods:
    'Explain how a goods receipt adds stock once. Its matched invoice must not add stock again.',
  create_sales_invoice:
    'Plan a sale of 2 Demo Biscuit units. A delivery-backed invoice must not deduct stock twice.',
  receive_payment: 'Explain why a typed payment reference is not verified bank settlement.',
  review_reports: 'Identify which stock and accounting reports to review after the business day.'
};
export function VyaparAiDrawer({
  open,
  onClose,
  tenantId,
  api,
  currentRoute,
  organizationId,
  onNavigate,
  requestedView,
  onOpenExpanded
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  api: ReturnType<typeof createApiClient>;
  currentRoute: string;
  organizationId?: string;
  onNavigate: (route: string) => void;
  requestedView?: { tab: Tab; tourKey?: string; nonce: number };
  onOpenExpanded?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('ai');
  const [language, setLanguage] = useState<'en' | 'hi' | 'hinglish'>('en');
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<Reply | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [tours, setTours] = useState<Tour[]>([]);
  const [activeTour, setActiveTour] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetFound, setTargetFound] = useState(false);
  const [help, setHelp] = useState<
    Array<{ key: string; title: string; summary: string; route: string; implemented: boolean }>
  >([]);
  const [query, setQuery] = useState('');
  const [practice, setPractice] = useState<Practice | null>(null);
  const [exercise, setExercise] = useState('');
  const [understood, setUnderstood] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const context = `${tenantId}:${organizationId ?? ''}:${currentRoute}`;
  const currentContext = useRef(context);
  currentContext.current = context;
  const tour = tours.find((item) => item.key === activeTour);
  const step = tour?.steps[stepIndex];
  useEffect(() => {
    if (requestedView) {
      setTab(requestedView.tab);
      if (requestedView.tourKey) {
        setActiveTour(requestedView.tourKey);
        setStepIndex(0);
      }
    }
  }, [requestedView]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [open, onClose]);
  useEffect(() => {
    setReply(null);
    setError('');
  }, [context]);
  useEffect(() => {
    if (!open || tab === 'ai') return;
    let active = true;
    setLoading(true);
    setError('');
    const work =
      tab === 'tours'
        ? api.getM11Tours(tenantId)
        : tab === 'help'
          ? api.getM11Help(tenantId, query || undefined)
          : api.getM11Practice(tenantId);
    void work
      .then((value) => {
        if (!active) return;
        if (tab === 'tours') setTours(value as unknown as Tour[]);
        else if (tab === 'help') setHelp(value as typeof help);
        else setPractice(value as unknown as Practice);
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : 'Guidance unavailable. Check connection and access.'
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, tenantId, api, query, retry]);
  useEffect(() => {
    if (!open || tab !== 'tours' || !step) return;
    const selector =
      step.targetSelector === '.onboarding-import-toolbar'
        ? '#smart-import-center input[type="file"]'
        : step.targetSelector === '.setup-content'
          ? '.setup-shell'
          : step.targetSelector;
    const allowed = [
      '.rdms-topbar',
      '.rdms-sidebar',
      '.onboarding-hero',
      '.onboarding-readiness',
      '.data-panel',
      '.rdms-content',
      '.setup-shell',
      '#smart-import-center input[type="file"]'
    ];
    let target: HTMLElement | null = null;
    const find = () => {
      if (!allowed.includes(selector)) return;
      const candidate = document.querySelector<HTMLElement>(selector);
      if (!candidate || !candidate.getClientRects().length) {
        setTargetFound(false);
        return;
      }
      if (target !== candidate) {
        target?.classList.remove('m11-tour-target');
        target = candidate;
        target.classList.add('m11-tour-target');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      setTargetFound(true);
    };
    setTargetFound(false);
    find();
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      target?.classList.remove('m11-tour-target');
    };
  }, [open, tab, step, currentRoute]);
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Request unavailable. Check connection, permissions or quota.'
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function ask(prompt: string) {
    if (!prompt.trim()) return;
    const snapshot = context;
    void run(async () => {
      setReply(null);
      const response = await api.askVyaparAi(tenantId, {
        question: prompt.trim(),
        language,
        routeContext: currentRoute,
        organizationId: organizationId || null
      });
      if (currentContext.current === snapshot) {
        setReply(response as unknown as Reply);
        setQuestion('');
      }
    });
  }
  if (!open) return null;
  return (
    <aside className="m11-drawer" aria-label="Vyapar AI Assistant">
      <div className="panel-heading">
        <strong>Vyapar AI Assistant</strong>
        {onOpenExpanded && <button type="button" onClick={onOpenExpanded}>Expand workspace</button>}
        <button ref={closeRef} type="button" onClick={onClose}>
          Collapse assistant
        </button>
      </div>
      <p className="field-hint">
        Guidance for your current workspace. You control every business action.
      </p>
      <nav aria-label="Assistant sections" className="actions">
        {(['ai', 'tours', 'help', 'practice'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === tab}
            onClick={() => setTab(value)}
          >
            {value === 'ai'
              ? 'Assistant'
              : value === 'help'
                ? 'Help center'
                : value === 'tours'
                  ? 'Tours'
                  : 'Practice'}
          </button>
        ))}
      </nav>
      {!navigator.onLine && <p role="status">You appear offline. Reconnect to load guidance.</p>}
      {loading && <p role="status">Loading…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" disabled={busy} onClick={() => setRetry((value) => value + 1)}>
            Retry loading
          </button>
        </div>
      )}
      {tab === 'ai' && (
        <>
          <label>
            Language
            <select
              value={language}
              disabled={busy}
              onChange={(event) => setLanguage(event.target.value as typeof language)}
            >
              <option value="en">English</option>
              <option value="hi">हिन्दी</option>
              <option value="hinglish">Hinglish</option>
            </select>
          </label>
          <div className="actions">
            {[
              'How do I start using Smart Vyapar?',
              'Which master data should I import first?',
              'Why is my product import failing?'
            ].map((prompt) => (
              <button key={prompt} type="button" disabled={busy} onClick={() => ask(prompt)}>
                {prompt}
              </button>
            ))}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              ask(question);
            }}
          >
            <label>
              Your question
              <textarea
                value={question}
                maxLength={1000}
                rows={3}
                disabled={busy}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </label>
            <button className="primary" disabled={busy || !question.trim()}>
              {busy ? 'Getting guidance…' : 'Ask Vyapar AI'}
            </button>
          </form>
          {!reply && !busy && <p>Ask about setup, imports or your current screen.</p>}
          {reply && (() => {
            const replySteps = Array.isArray(reply.steps)
              ? reply.steps
              : Array.isArray(reply.nextSteps)
                ? reply.nextSteps
                : [];
            const replyLinks = Array.isArray(reply.navigationLinks) ? reply.navigationLinks : [];
            const replyText = reply.answer || reply.summary || 'Vyapar AI returned no summary.';
            const replyProvider = reply.providerMode ?? 'DETERMINISTIC';
            return (
              <section aria-live="polite">
                <p className="field-hint">
                  {replyProvider === 'DETERMINISTIC'
                    ? 'Built-in guidance · no external provider used'
                    : `Server-reported provider: ${replyProvider}`}
                </p>
                <p>{replyText}</p>
                {replySteps.length > 0 && (
                  <ol>
                    {replySteps.map((text, index) => (
                      <li key={index}>{text}</li>
                    ))}
                  </ol>
                )}
                {replyLinks.length > 0 && (
                  <div className="actions">
                    {replyLinks.map((link) => (
                      <button key={link.route} type="button" onClick={() => onNavigate(link.route)}>
                        {link.label}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            );
          })()}
        </>
      )}
      {tab === 'tours' && (
        <>
          {tour && step ? (
            <section aria-live="polite">
              <h4>{tour.title}</h4>
              <p>
                Step {stepIndex + 1} / {tour.steps.length}
              </p>
              <strong>{step.title}</strong>
              <p>{step.explanation}</p>
              <p>
                {targetFound
                  ? 'The relevant area is highlighted. Perform actions yourself.'
                  : 'This area is unavailable or outside your access. Open the screen, skip, or exit.'}
              </p>
              <div className="actions">
                <button type="button" onClick={() => onNavigate(tour.route)}>
                  Open tour screen
                </button>
                <button
                  type="button"
                  disabled={stepIndex === 0}
                  onClick={() => setStepIndex((value) => value - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() =>
                    stepIndex + 1 < tour.steps.length
                      ? setStepIndex((value) => value + 1)
                      : setActiveTour(null)
                  }
                >
                  {stepIndex + 1 < tour.steps.length ? 'Next' : 'Finish'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    stepIndex + 1 < tour.steps.length
                      ? setStepIndex((value) => value + 1)
                      : setActiveTour(null)
                  }
                >
                  Skip
                </button>
                <button type="button" onClick={() => setActiveTour(null)}>
                  Exit tour
                </button>
              </div>
              <p className="field-hint">Collapsing preserves your tour position in this session.</p>
            </section>
          ) : (
            <>
              {!loading && !tours.length && !error && <p>No tutorials available.</p>}
              {tours.map((item) => (
                <div key={item.key} className="m11-tour-row">
                  <span>{item.title}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTour(item.key);
                      setStepIndex(0);
                      onNavigate(item.route);
                    }}
                  >
                    Start
                  </button>
                </div>
              ))}
            </>
          )}
        </>
      )}
      {tab === 'help' && (
        <>
          <label>
            Search help
            <input value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {!loading && !help.length && !error && <p>No matching help topics.</p>}
          {help.map((topic) => (
            <article key={topic.key}>
              <h4>{topic.title}</h4>
              <p>{topic.summary}</p>
              {topic.implemented ? (
                <button type="button" onClick={() => onNavigate(topic.route)}>
                  Open screen
                </button>
              ) : (
                <p>Unavailable in this release.</p>
              )}
            </article>
          ))}
        </>
      )}
      {tab === 'practice' && (
        <>
          <p className="status-pill">
            Practice only · synthetic records · no live stock, sales or accounting posting
          </p>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => {
              if (window.confirm('Reset all practice progress? Live business data is unaffected.'))
                void run(async () => {
                  setPractice((await api.resetM11Practice(tenantId)) as unknown as Practice);
                  setExercise('');
                  setUnderstood(false);
                });
            }}
          >
            Reset practice workspace
          </button>
          {practice && (
            <>
              <h4>Sample catalog</h4>
              <div className="data-panel">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Product</th>
                      <th>Price ₹</th>
                    </tr>
                  </thead>
                  <tbody>
                    {practice.demo_dataset_json.products.map((product) => (
                      <tr key={product.code}>
                        <td>{product.code}</td>
                        <td>{product.name}</td>
                        <td>{product.price}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Customers:{' '}
                {practice.demo_dataset_json.customers.map((item) => item.name).join(', ')}
              </p>
              <p>
                Suppliers:{' '}
                {practice.demo_dataset_json.suppliers.map((item) => item.name).join(', ')}
              </p>
              <p>Warehouse: {practice.demo_dataset_json.warehouse.name}</p>
              <label>
                Practice exercise
                <select
                  value={exercise}
                  disabled={busy}
                  onChange={(event) => {
                    setExercise(event.target.value);
                    setUnderstood(false);
                  }}
                >
                  <option value="">Choose an exercise</option>
                  {practice.demo_dataset_json.exercises.map((key) => (
                    <option key={key} value={key}>
                      {key.replaceAll('_', ' ')}
                      {practice.completed_exercises_json.includes(key) ? ' ✓' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {exercise && (
                <>
                  <p>{exercises[exercise] ?? 'Review this concept using the synthetic records.'}</p>
                  <label>
                    <input
                      type="checkbox"
                      checked={understood}
                      disabled={busy}
                      onChange={(event) => setUnderstood(event.target.checked)}
                    />{' '}
                    I completed this conceptual exercise using demo records.
                  </label>
                  <button
                    type="button"
                    disabled={
                      busy || !understood || practice.completed_exercises_json.includes(exercise)
                    }
                    onClick={() =>
                      void run(async () => {
                        setPractice(
                          (await api.recordM11PracticeExercise(tenantId, {
                            exerciseKey: exercise,
                            samplePayload: { simulated: true, kind: 'concept_review' }
                          })) as unknown as Practice
                        );
                        setUnderstood(false);
                      })
                    }
                  >
                    Save practice completion
                  </button>
                </>
              )}
              <p>
                {practice.completed_exercises_json.length} /{' '}
                {practice.demo_dataset_json.exercises.length} exercises saved. These learning
                activities are not business transactions.
              </p>
            </>
          )}
        </>
      )}
    </aside>
  );
}

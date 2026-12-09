'use client';

import { useEffect, useRef, useState } from 'react';
import {
  defaultErpPreparation, erpRules, erpScopes, reviewComponents, type ErpPreparation, type ErpReview, type ErpTool, type Proposal, type Selection,
} from '../../unfol/erp-review';

const api = (process.env.NEXT_PUBLIC_NEST_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
const reviewEndpoint = `${api}/unfol/erp-reviews`;
const toolsEndpoint = `${api}/unfol/erp-tools`;
const reviewUrl = (id: string) => `${reviewEndpoint}/${encodeURIComponent(id)}`;
const assigneeNames = new Map([['ana', 'Ana'], ['luis', 'Luis'], ['marta', 'Marta']]);
const assigneeName = (id: string) => assigneeNames.get(id) ?? id;

const scopeLabels: Record<ErpPreparation['scope'], string> = {
  pending: 'Pedidos pendientes al iniciar',
  overdueToday: 'Pedidos atrasados hoy',
};
const ruleLabels: Record<ErpPreparation['rule'], string> = {
  preferCurrentEligible: 'Conservar al responsable actual si es elegible',
  leastLoadedEligible: 'Preferir al responsable elegible con menor carga',
};

type Props = Record<string, unknown>;
type Context = { props: Props; writeBinding(prop: string, value: unknown): void; emit(event: string): void };
type RuntimeModule = {
  createUnfol(registry: {
    components: Record<string, { mount(context: Context): { element: Element; update?(props: Props): void } }>;
    actions: Record<string, (args: Props) => void>;
  }): {
    mount(element: Element, spec: unknown, mount: { data: { proposals: Proposal[] }; state: { selections: Selection[] } }): {
      unmount(): void;
    };
  };
};

async function requestErp<T = ErpReview>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method, signal, cache: 'no-store',
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? 'No se pudo abrir la revisión.');
  return data;
}

function reviewRegistry() {
  return {
    Stack: {
      ...reviewComponents.Stack,
      mount() {
        const element = document.createElement('div');
        element.className = 'erp-review-form';
        return { element };
      },
    },
    AssignmentPicker: {
      ...reviewComponents.AssignmentPicker,
      mount({ props, writeBinding, emit }: Context) {
        const list = document.createElement('ul');
        const proposals = props.proposals as Proposal[];
        let values = props.selections as Selection[];
        const controls = proposals.map(({ orderId, eligibleAssigneeIds, proposedAssigneeId }) => {
          const row = document.createElement('li');
          const name = document.createElement('strong');
          name.textContent = orderId;
          const suggestion = document.createElement('span');
          suggestion.textContent = `Propuesta: ${assigneeName(proposedAssigneeId)}`;
          const select = document.createElement('select');
          select.setAttribute('aria-label', `Responsable de ${orderId}`);
          for (const person of eligibleAssigneeIds) select.add(new Option(assigneeName(person), person));
          select.addEventListener('change', () => {
            writeBinding('selections', values.map((item) =>
              item.orderId === orderId ? { ...item, assigneeId: select.value } : item,
            ));
            emit('change');
          });
          row.append(name, suggestion, select);
          list.append(row);
          return { orderId, select };
        });
        const update = (next: Props) => {
          values = next.selections as Selection[];
          for (const control of controls) {
            control.select.value = values.find((item) => item.orderId === control.orderId)?.assigneeId ?? '';
          }
        };
        update(props);
        return { element: list, update };
      },
    },
    Button: {
      ...reviewComponents.Button,
      mount({ props, emit }: Context) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'erp-review-button';
        element.textContent = String(props.text);
        element.addEventListener('click', () => emit('press'));
        return { element };
      },
    },
  };
}

function ReviewForm({ review, onDecided }: { review: ErpReview; onDecided: (result: ErpReview) => void }) {
  const target = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('Cargando la revisión…');
  const [error, setError] = useState('');
  const [deciding, setDeciding] = useState(false);

  useEffect(() => {
    const container = target.current;
    if (!container) return;
    setDeciding(false);
    const controller = new AbortController();
    let view: { unmount(): void } | undefined;
    let revision = review.revision;
    let writes = Promise.resolve();
    let latestEdit = 0;
    let saved = true;
    let closing = false;

    const showError = (error: unknown) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'No se pudo guardar.');
    };
    const actions: Record<string, (args: Props) => void> = {
      'review.saveDraft': ({ selections }) => {
        if (closing) return;
        const edit = ++latestEdit;
        saved = false;
        setError('');
        setMessage('Guardando borrador…');
        writes = writes.then(async () => {
          if (controller.signal.aborted) return;
          const result = await requestErp(reviewUrl(review.id), 'PATCH', { revision, selections }, controller.signal);
          revision = result.revision;
          if (edit === latestEdit && !controller.signal.aborted) {
            saved = true;
            setMessage('Borrador guardado');
          }
        }).catch((error) => {
          if (edit !== latestEdit || controller.signal.aborted) return;
          setMessage('');
          showError(error);
        });
      },
      'review.confirm': ({ selections }) => { void decide('confirmed', selections); },
      'review.dismiss': () => { void decide('dismissed'); },
    };

    async function decide(status: 'confirmed' | 'dismissed', selections?: unknown) {
      if (closing) return;
      closing = true;
      setDeciding(true);
      setError('');
      await writes;
      if (controller.signal.aborted) return;
      if (status === 'confirmed' && !saved) {
        setError('El último borrador sigue pendiente de guardar. Modifica la selección o recarga antes de confirmar.');
        closing = false;
        setDeciding(false);
        return;
      }
      setMessage(status === 'confirmed' ? 'Aplicando la decisión aprobada…' : 'Descartando la revisión…');
      try {
        const result = await requestErp(`${reviewUrl(review.id)}/decision`, 'POST', {
          status, revision, ...(status === 'confirmed' ? { selections } : {}),
        }, controller.signal);
        if (!controller.signal.aborted) onDecided(result);
      } catch (error) {
        if (!controller.signal.aborted) {
          setMessage('');
          showError(error);
          closing = false;
          setDeciding(false);
        }
      }
    }

    const runtimeUrl = `${api}/unfol/runtime.mjs`;
    void (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ runtimeUrl) as Promise<RuntimeModule>)
      .then((runtime) => {
        if (controller.signal.aborted) return;
        view = runtime.createUnfol({ components: reviewRegistry(), actions }).mount(container, review.spec, {
          state: { selections: review.selections }, data: { proposals: review.proposals },
        });
        setMessage('Borrador guardado');
      })
      .catch((error) => {
        if (!controller.signal.aborted) setMessage('');
        showError(error);
      });
    return () => {
      controller.abort();
      view?.unmount();
    };
  }, [review, onDecided]);

  return (
    <>
      <fieldset disabled={deciding} aria-label="Revisar responsables"><div ref={target} /></fieldset>
      <p role="status">{message}</p>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function SaveAsTool({ reviewId, prepare }: { reviewId: string; prepare: ErpPreparation }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(prepare.scope === 'overdueToday' ? 'Reasignar pedidos atrasados' : 'Reasignar pedidos pendientes');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<ErpTool>();
  const [error, setError] = useState('');

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      setSaved(await requestErp<ErpTool>(`${reviewUrl(reviewId)}/save-as-tool`, 'POST', { name, prepare }));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo guardar la herramienta.');
    } finally {
      setSaving(false);
    }
  }

  if (saved) return <p role="status">Herramienta guardada: {saved.name} · Versión {saved.version}</p>;
  if (!editing) return <button className="erp-review-button" onClick={() => setEditing(true)}>Guardar como herramienta</button>;

  return (
    <form className="erp-tool-save" aria-label="Definición de la herramienta" onSubmit={publish}>
      <label htmlFor="erp-tool-name">Nombre de la herramienta</label>
      <input id="erp-tool-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required />
      <dl>
        <dt>Filtro</dt><dd>{scopeLabels[prepare.scope]}</dd>
        <dt>Regla</dt><dd>{ruleLabels[prepare.rule]}</dd>
        <dt>Aplicación</dt><dd>Permitir correcciones y exigir confirmación antes de reasignar.</dd>
        <dt>Vista</dt><dd>Revisión de pedidos · Versión 1</dd>
      </dl>
      <p>El filtro y la regla se aplicarán a los pedidos de cada ejecución. Las correcciones de este borrador se quedan en esta revisión.</p>
      {error && <p role="alert">{error}</p>}
      <button className="erp-review-button" disabled={saving || !name.trim()}>{saving ? 'Guardando…' : 'Publicar herramienta'}</button>
    </form>
  );
}

export function ErpReviewDemo() {
  const [review, setReview] = useState<ErpReview>();
  const [tools, setTools] = useState<ErpTool[]>([]);
  const [openai, setOpenai] = useState<string>();
  const [prompt, setPrompt] = useState('Prepara una revisión para reasignar los pedidos pendientes.');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [prepare, setPrepare] = useState(defaultErpPreparation);
  const [loseResponse, setLoseResponse] = useState(true);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('review');
    const controller = new AbortController();
    const load = id
      ? requestErp(reviewUrl(id), 'GET', undefined, controller.signal).then(setReview)
      : Promise.all([
        requestErp<ErpTool[]>(toolsEndpoint, 'GET', undefined, controller.signal).then(setTools),
        requestErp<{ id: string; model?: string }[]>(`${api}/models`, 'GET', undefined, controller.signal)
          .then((models) => setOpenai(models.find(({ id }) => id === 'openai')?.model)),
      ]);
    void load
      .catch((error) => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  const runningReviewId = review?.runStatus === 'running' ? review.id : undefined;
  useEffect(() => {
    if (!runningReviewId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll(id: string) {
      try {
        const result = await requestErp(reviewUrl(id), 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setReview(result);
        setError('');
        if (result.runStatus !== 'running') return;
      } catch {
        if (controller.signal.aborted) return;
        setError('No se pudo consultar el estado de esta ejecución. Reintentando…');
      }
      timer = setTimeout(() => void poll(id), 1000);
    }
    timer = setTimeout(() => void poll(runningReviewId), 350);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [runningReviewId]);

  async function start(options: { empty?: boolean; toolId?: string; mode?: 'openai' } = {}) {
    setBusy(true);
    setError('');
    try {
      const { empty = false, toolId, mode } = options;
      const created = toolId
        ? await requestErp(`${toolsEndpoint}/${encodeURIComponent(toolId)}/runs`, 'POST', { loseResponse })
        : await requestErp(reviewEndpoint, 'POST', { empty, loseResponse, prepare, ...(mode ? { mode, prompt } : {}) });
      showReview(created);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo iniciar la revisión.');
    } finally {
      setBusy(false);
    }
  }

  function showReview(next: ErpReview) {
    const url = new URL(window.location.href);
    url.searchParams.set('review', next.id);
    window.history.replaceState(null, '', url);
    setReview(next);
  }

  async function retryConflicts(current: ErpReview) {
    setBusy(true);
    setError('');
    try {
      showReview(await requestErp(`${reviewUrl(current.id)}/retry-conflicts`, 'POST'));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo abrir la revisión de los pedidos en conflicto.');
    } finally {
      setBusy(false);
    }
  }

  async function retryDecision(current: ErpReview) {
    setBusy(true);
    setError('');
    try {
      setReview(await requestErp(`${reviewUrl(current.id)}/decision`, 'POST', {
        revision: current.revision,
        ...(current.status === 'confirmed'
          ? { status: 'confirmed', selections: current.selections }
          : { status: 'dismissed' }),
      }));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo recuperar la decisión.');
    } finally {
      setBusy(false);
    }
  }

  const pending = review?.status === 'pending';
  const permissionDenied = review?.outcome?.permissionDenied;
  const hasConflicts = review?.outcome?.assignments.some(({ status }) => status === 'conflict');
  const retriedOrders = review?.erp.requests.filter(({ attempts }) => attempts > 1).map(({ orderId }) => orderId) ?? [];
  return (
    <main className="erp-review-page">
      <a href="/?agent=sales-dashboard">Volver al chat de Fevex</a>
      <h1>Reasignación de pedidos</h1>
      <p>Simulación del ERP. Cada revisión empieza con sus propios pedidos de ejemplo.</p>
      <section className="unfol-dashboard" aria-label="Revisión de pedidos">
        {busy && <p role="status">Cargando…</p>}
        {error && <p role="alert">{error}</p>}
        {!review && !busy && (
          <div className="erp-review-start">
            <fieldset className="erp-review-preparation">
              <legend>Preparar una revisión nueva</legend>
              <label htmlFor="erp-scope">Filtro de pedidos</label>
              <select id="erp-scope" value={prepare.scope} onChange={(event) => {
                const scope = erpScopes.find((value) => value === event.target.value);
                if (scope) setPrepare({ ...prepare, scope });
              }}>
                {erpScopes.map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}
              </select>
              <label htmlFor="erp-rule">Regla de reparto</label>
              <select id="erp-rule" value={prepare.rule} onChange={(event) => {
                const rule = erpRules.find((value) => value === event.target.value);
                if (rule) setPrepare({ ...prepare, rule });
              }}>
                {erpRules.map((rule) => <option key={rule} value={rule}>{ruleLabels[rule]}</option>)}
              </select>
            </fieldset>
            <label><input type="checkbox" checked={loseResponse} onChange={(event) => setLoseResponse(event.target.checked)} /> Simular pérdida de respuesta tras guardar en el ERP</label>
            {openai && (
              <form className="erp-tool-save" onSubmit={(event) => { event.preventDefault(); void start({ mode: 'openai' }); }}>
                <h2>Agente de Fevex con OpenAI</h2>
                <p>{openai} consulta el ERP simulado y prepara la vista de Unfol. Tras confirmar, un agente consulta el resultado.</p>
                <label htmlFor="erp-agent-prompt">Instrucción para preparar la revisión</label>
                <input id="erp-agent-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={600} required />
                <button className="erp-review-button" disabled={!prompt.trim()}>Revisar con OpenAI</button>
              </form>
            )}
            <div>
              <h2>Simulación sin modelo</h2>
              <p>Prueba la revisión con una vista de ejemplo o verifica el caso sin pedidos.</p>
              <div className="erp-review-actions">
                <button className="erp-review-button" onClick={() => void start()}>Revisar pedidos pendientes</button>
                <button className="erp-review-button" onClick={() => void start({ empty: true })}>Probar sin pedidos pendientes</button>
              </div>
            </div>
          </div>
        )}
        {!review && !!tools.length && (
          <nav className="erp-tool-menu" aria-label="Herramientas guardadas">
            <h2>Herramientas guardadas</h2>
            <p>Cada ejecución consulta pedidos nuevos y reutiliza la vista guardada sin llamar a un modelo.</p>
            <ul>
              {tools.map((tool) => (
                <li key={tool.id}>
                  <button className="erp-review-button" disabled={busy} onClick={() => void start({ toolId: tool.id })}>
                    Ejecutar {tool.name}
                  </button>
                  <span>{scopeLabels[tool.definition.prepare.scope]} · {ruleLabels[tool.definition.prepare.rule]} · Versión {tool.version}</span>
                </li>
              ))}
            </ul>
          </nav>
        )}
        {review && (
          <>
            <h2>{review.status === 'pending' ? 'Revisión pendiente'
              : review.status === 'dismissed' ? 'Revisión descartada'
              : review.status === 'empty' ? 'Sin pedidos pendientes'
              : permissionDenied ? 'Revisión detenida por falta de permiso'
              : hasConflicts ? 'Revisión con pedidos en conflicto'
              : 'Revisión confirmada'}</h2>
            {review.retryOf && <a href={`/erp-review?review=${encodeURIComponent(review.retryOf)}`}>Ver revisión anterior</a>}
            {review.tool && <p>{review.tool.name} · Versión {review.tool.version}</p>}
            <p>{scopeLabels[review.prepare.scope]} · {ruleLabels[review.prepare.rule]}</p>
            {review.agent && <p>OpenAI · {review.agent.model}{review.agent.consulted ? ' · ERP consultado' : ''}</p>}
            {pending && review.runStatus === 'paused' && Boolean(review.spec) && (
              <ReviewForm key={review.id} review={review} onDecided={setReview} />
            )}
            {review.runStatus === 'running' && (
              <p role="status">{pending ? 'El agente está preparando la revisión…' : 'Consultando el resultado del ERP…'}</p>
            )}
            {pending && review.runStatus === 'failed' && (
              <p role="alert">No se pudo preparar la revisión con OpenAI. Vuelve a las opciones para iniciar otra ejecución.</p>
            )}
            {!pending && review.runStatus !== 'running' && !review.outcome && (
              <div>
                <p>La decisión está guardada. La ejecución sigue pendiente de verificación.</p>
                <button className="erp-review-button" disabled={busy} onClick={() => void retryDecision(review)}>Verificar decisión</button>
              </div>
            )}
            {permissionDenied && <p role="alert">El permiso de reasignación cambió durante la ejecución. Consulta las asignaciones registradas antes del cambio.</p>}
            {!!review.outcome?.assignments.length && (
              <ul className="erp-review-results" aria-label="Resultado de las reasignaciones">
                {review.outcome.assignments.map((item) => {
                  if (item.status === 'conflict') {
                    const current = review.erp.orders.find(({ orderId }) => orderId === item.orderId);
                    return <li key={item.orderId}>
                      {item.orderId} · Cambió en el ERP
                      {current && ` · Responsable actual ${assigneeName(current.assigneeId)} · Versión ${current.version}`}
                    </li>;
                  }
                  return <li key={item.orderId}>{item.orderId} · {assigneeName(item.assigneeId)} · {item.status === 'applied'
                    ? 'Reasignado' : 'Sin cambios'}</li>;
                })}
              </ul>
            )}
            {hasConflicts && (
              <button className="erp-review-button" disabled={busy} onClick={() => void retryConflicts(review)}>
                Revisar pedidos en conflicto
              </button>
            )}
            {review.outcome?.verification?.status === 'verified' && (
              <div><h3>Verificación del agente</h3><p>{review.outcome.verification.summary}</p></div>
            )}
            {review.outcome?.verification?.status === 'unavailable' && (
              <p>El ERP registró la decisión. El agente no pudo resumir el resultado.</p>
            )}
            {!!retriedOrders.length && <p>Resultado recuperado tras reintentar en el ERP: {retriedOrders.join(', ')}.</p>}
            <p>Reasignaciones registradas en el ERP: <strong>{review.erp.writes.length}</strong></p>
            {review.status === 'confirmed' && review.runStatus === 'completed' && !permissionDenied && <SaveAsTool key={review.id} reviewId={review.id} prepare={review.prepare} />}
            <a href="/erp-review">Volver a las opciones de revisión</a>
          </>
        )}
      </section>
    </main>
  );
}

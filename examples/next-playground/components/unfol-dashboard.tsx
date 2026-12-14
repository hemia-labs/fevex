'use client';

import { useEffect, useRef, useState } from 'react';
import { createFevexHttpClient } from '@fevex/core/http/client';
import { dataCollections } from '../../unfol/data-views';
import type { JsonValue } from '@fevex/core';
import {
  isMonth, isSalesData, salesCapability,
  type DashboardReference, type SalesData,
} from '../../unfol/sales';

type Props = Record<string, unknown>;
type MountContext = { props: Props; writeBinding(prop: string, value: unknown): void; emit(event: string): void };
type Component = { element: Element; update?(props: Props): void; unmount?(): void };
type View = { readonly active: boolean; updateData(data: SalesData): void; unmount(): void };
type LoadMonth = (args: Props, view: View) => void;
type RuntimeModule = {
  createUnfol(registry: {
    components: Record<string, { mount(context: MountContext): Component }>;
    actions: Record<string, LoadMonth>;
  }): { mount(target: Element, spec: unknown, options: { state: { month: string }; data: SalesData }): View };
};
type ChatTurn = {
  runId: string;
  prompt: string;
  answer: JsonValue;
  status?: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  dashboards: DashboardReference[];
};

const money = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
const formatMoney = (amount: number) => `${money.format(amount)} MXN`;
const salesDate = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const sessionPath = (apiUrl: string, sessionId: string) => `${apiUrl}/unfol/chat/${encodeURIComponent(sessionId)}`;

export async function loadDashboardHistory(apiUrl: string, sessionId: string, signal: AbortSignal): Promise<ChatTurn[]> {
  return fetchJson(sessionPath(apiUrl, sessionId), { signal });
}

async function fetchJson<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function createComponents() {
  const contracts = salesCapability.components;
  return {
    Stack: {
      ...contracts.Stack,
      mount() {
        const element = document.createElement('div');
        element.className = 'unfol-dashboard-body';
        return { element };
      },
    },
    Heading: {
      ...contracts.Heading,
      mount({ props }: MountContext) {
        const element = document.createElement('h2');
        const update = ({ text }: Props) => { element.textContent = typeof text === 'string' ? text : ''; };
        update(props);
        return { element, update };
      },
    },
    MonthPicker: {
      ...contracts.MonthPicker,
      mount({ props, writeBinding, emit }: MountContext) {
        const element = document.createElement('label');
        element.textContent = 'Mes';
        const input = document.createElement('input');
        input.type = 'month';
        input.required = true;
        element.append(input);
        const update = ({ value }: Props) => { input.value = isMonth(value) ? value : ''; };
        update(props);
        const onChange = () => {
          if (!isMonth(input.value)) return;
          writeBinding('value', input.value);
          emit('change');
        };
        input.addEventListener('change', onChange);
        return { element, update, unmount: () => input.removeEventListener('change', onChange) };
      },
    },
    SalesTotal: {
      ...contracts.SalesTotal,
      mount({ props }: MountContext) {
        const element = document.createElement('p');
        element.className = 'unfol-sales-total';
        const amount = document.createElement('strong');
        element.append('Total de ventas', amount);
        const update = (next: Props) => {
          amount.textContent = typeof next.amount === 'number' ? formatMoney(next.amount) : '—';
        };
        update(props);
        return { element, update };
      },
    },
    DailySalesChart: {
      ...contracts.DailySalesChart,
      mount({ props }: MountContext) {
        const element = document.createElement('figure');
        const caption = document.createElement('figcaption');
        caption.textContent = 'Ventas por día';
        const list = document.createElement('ul');
        list.className = 'unfol-sales-chart';
        element.append(caption, list);
        const update = ({ points }: Props) => {
          const daily = (Array.isArray(points) ? points : []) as SalesData['daily'];
          const largest = daily.reduce((max, point) => Math.max(max, Math.abs(point.amount)), 1);
          list.replaceChildren(...daily.map(({ date, amount }) => {
            const row = document.createElement('li');
            const label = document.createElement('time');
            label.dateTime = date;
            label.textContent = salesDate.format(new Date(date));
            const track = document.createElement('span');
            const bar = document.createElement('span');
            track.className = 'unfol-sales-track';
            track.setAttribute('aria-hidden', 'true');
            bar.style.width = `${Math.abs(amount) / largest * 100}%`;
            track.append(bar);
            const value = document.createElement('span');
            value.textContent = formatMoney(amount);
            row.append(label, track, value);
            return row;
          }));
        };
        update(props);
        return { element, update };
      },
    },
  };
}

type DashboardProps = { apiUrl: string; sessionId: string; card: DashboardReference };

export function UnfolDashboard(props: DashboardProps) {
  return props.card.kind === 'data' ? <DataView {...props} /> : <SalesDashboard {...props} />;
}

function SalesDashboard({ apiUrl, sessionId, card }: DashboardProps) {
  const target = useRef<HTMLDivElement>(null);
  const retry = useRef<() => void>(() => {});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const container = target.current;
    if (!container) return;
    const lifetime = new AbortController();
    const path = sessionPath(apiUrl, sessionId);
    const client = createFevexHttpClient({
      baseUrl: apiUrl,
      fetch: (input, init) => fetch(input, { ...init, signal: lifetime.signal, cache: 'no-store' }),
    });
    let pending: AbortController | undefined;
    let mounted: View | undefined;
    let savedMonth = card.lastLoadedMonth;
    let writes = Promise.resolve();
    const mountUrl = `${apiUrl}/unfol/runtime.mjs`;

    async function sales(signal: AbortSignal, month?: string) {
      const query = month ? `?month=${encodeURIComponent(month)}` : '';
      const result = await fetchJson<Partial<SalesData> & { month?: unknown }>(`${path}/sales${query}`, { signal });
      const effectiveMonth = result?.month;
      if (!isMonth(effectiveMonth) || (month !== undefined && effectiveMonth !== month) || !isSalesData(result, effectiveMonth)) {
        throw new Error('Invalid sales response');
      }
      return { month: effectiveMonth, data: { total: result.total, daily: result.daily } };
    }

    // Keep successful writes ordered even if the user changes months while a PATCH is pending.
    async function saveMonth(month: string, isCurrent: () => boolean) {
      const write = writes.then(async () => {
        if (!isCurrent() || savedMonth === month) return;
        await fetchJson(
          `${path}/runs/${encodeURIComponent(card.runId)}/dashboards/${encodeURIComponent(card.toolCallId)}`,
          { method: 'PATCH', body: JSON.stringify({ month }), headers: { 'content-type': 'application/json' }, signal: lifetime.signal },
        );
        savedMonth = month;
      });
      writes = write.catch(() => {});
      await write;
    }

    const loadMonth = ({ month }: Props, view: View) => {
      if (!isMonth(month)) return;
      pending?.abort();
      const request = new AbortController();
      pending = request;
      const current = () => view.active && !lifetime.signal.aborted && !request.signal.aborted;
      retry.current = () => loadMonth({ month }, view);
      setError('');
      setLoading(true);
      void (async () => {
        try {
          const result = await sales(request.signal, month);
          if (!current()) return;
          view.updateData(result.data);
          await saveMonth(month, current);
        } catch {
          if (current()) setError('No se pudieron cargar o guardar las ventas del mes.');
        } finally {
          if (current()) setLoading(false);
        }
      })();
    };

    async function mount(): Promise<void> {
      setLoading(true);
      setError('');
      try {
        const [runtime, spec, result] = await Promise.all([
          import(/* webpackIgnore: true */ /* turbopackIgnore: true */ mountUrl) as Promise<RuntimeModule>,
          client.getArtifact(card.artifactId).then((response) => response.json()),
          sales(lifetime.signal, savedMonth ?? undefined),
        ]);
        if (lifetime.signal.aborted) return;
        mounted = runtime.createUnfol({
          components: createComponents(), actions: { 'sales.loadMonth': loadMonth },
        }).mount(container!, spec, { state: { month: result.month }, data: result.data });
        await saveMonth(result.month, () => !!mounted?.active && !pending && !lifetime.signal.aborted);
      } catch {
        if (!lifetime.signal.aborted) setError('No se pudo abrir o guardar el dashboard.');
      } finally {
        if (!lifetime.signal.aborted && !pending) setLoading(false);
      }
    }

    retry.current = () => { void mount(); };
    // React may clean up its first development effect before the card ever mounts.
    queueMicrotask(() => { if (!lifetime.signal.aborted) void mount(); });
    return () => {
      lifetime.abort();
      pending?.abort();
      mounted?.unmount();
    };
  }, [apiUrl, sessionId, card.runId, card.toolCallId, card.artifactId, card.lastLoadedMonth]);

  return (
    <section aria-label="Dashboard de ventas" className="unfol-dashboard" data-artifact-id={card.artifactId}>
      <div ref={target} />
      {loading && <p role="status">Cargando ventas…</p>}
      {error && <div role="alert">{error} <button type="button" onClick={() => retry.current()}>Reintentar</button></div>}
    </section>
  );
}

type MountedDataView = { updateSpec(spec: unknown): void; unmount(): void };

type DataRuntime = {
  createUnfol(registry: { catalog: object; components: object; queries: unknown }): {
    mount(target: Element, spec: unknown): MountedDataView;
  };
  createStarterCatalog(host: { collections: typeof dataCollections }): object;
  createStarterComponents(): object;
  createQueryHost(
    handlers: Record<string, never>,
    execute: (query: { name: string }, context: { signal: AbortSignal }) => Promise<unknown>,
  ): unknown;
};

function DataView({ apiUrl, sessionId, card }: DashboardProps) {
  const target = useRef<HTMLDivElement>(null);
  const mounted = useRef<MountedDataView | undefined>(undefined);
  const statuses = useRef(new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [mountError, setMountError] = useState('');
  const [queryStatus, setQueryStatus] = useState({ pending: false, error: '' });

  useEffect(() => () => {
    mounted.current?.unmount();
    mounted.current = undefined;
    statuses.current.clear();
  }, [apiUrl, sessionId]);

  useEffect(() => {
    const container = target.current;
    if (!container) return;
    const lifetime = new AbortController();
    const url = `${sessionPath(apiUrl, sessionId)}/query`;
    const client = createFevexHttpClient({
      baseUrl: apiUrl,
      fetch: (input, init) => fetch(input, { ...init, signal: lifetime.signal, cache: 'no-store' }),
    });

    function status(name: string, value: string) {
      statuses.current.set(name, value);
      const values = [...statuses.current.values()];
      setQueryStatus({ pending: values.includes('loading'), error: values.find(state => state !== 'loading' && state !== '') ?? '' });
    }

    async function load(container: HTMLElement) {
      setLoading(true);
      setMountError('');
      try {
        const mountUrl = `${apiUrl}/unfol/runtime.mjs`;
        const [runtime, spec] = await Promise.all([
          import(/* webpackIgnore: true */ /* turbopackIgnore: true */ mountUrl) as Promise<DataRuntime>,
          client.getArtifact(card.artifactId).then(response => response.json()),
        ]);
        if (lifetime.signal.aborted) return;
        statuses.current.clear();
        setQueryStatus({ pending: false, error: '' });
        if (mounted.current) {
          mounted.current.updateSpec(spec);
          return;
        }
        const catalog = runtime.createStarterCatalog({ collections: dataCollections });
        const queries = runtime.createQueryHost({}, async (query, { signal }) => {
          status(query.name, 'loading');
          try {
            const rows = await fetchJson<unknown[]>(url, {
              method: 'POST', body: JSON.stringify(query), headers: { 'content-type': 'application/json' }, signal,
            });
            if (!signal.aborted) status(query.name, '');
            return rows;
          } catch (error) {
            if (!signal.aborted) {
              const code = error instanceof Error ? error.message : '';
              const message = code === 'HTTP 401' || code === 'HTTP 403'
                ? 'Tu sesión no tiene acceso a esta colección.'
                : code === 'HTTP 429' ? 'Hay demasiadas solicitudes. Espera un momento y cambia el filtro.'
                  : 'No se pudieron cargar los datos de la vista.';
              status(query.name, message);
            }
            throw error;
          }
        });
        mounted.current = runtime.createUnfol({ catalog, components: runtime.createStarterComponents(), queries }).mount(container, spec);
      } catch {
        if (!lifetime.signal.aborted) setMountError(mounted.current ? 'No se pudo aplicar la revisión.' : 'No se pudo abrir la vista.');
      } finally {
        if (!lifetime.signal.aborted) setLoading(false);
      }
    }

    queueMicrotask(() => { if (!lifetime.signal.aborted) void load(container); });
    return () => lifetime.abort();
  }, [apiUrl, sessionId, card.artifactId, attempt]);

  return (
    <section aria-label="Vista de datos" className="unfol-dashboard unfol-data-view" data-artifact-id={card.artifactId} data-revision={card.revision}>
      <div ref={target} />
      {loading || queryStatus.pending ? <p role="status">Cargando vista…</p> : null}
      {mountError || queryStatus.error ? (
        <div role="alert">
          {mountError || queryStatus.error}{' '}
          <button type="button" onClick={() => setAttempt(value => value + 1)}>Reintentar</button>
        </div>
      ) : null}
    </section>
  );
}

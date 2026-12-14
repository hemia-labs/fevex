'use client';

import { memo, useEffect, useRef, useState } from 'react';
import type { JsonValue, RunRecord } from '@fevex/core';
import { Spinner } from '@/components/ui/spinner';
import { casaNopalName } from '../../unfol/casa-nopal';
import { inventoryFilterState, type InventoryFilters } from '../../unfol/casa-nopal-inventory';

type View = { update(spec: JsonValue): void; unmount(): void };
type RememberedFilters = Partial<Pick<InventoryFilters, 'branch' | 'product'>>;
type BrowserModule = { mount(element: HTMLElement, onError: (error: unknown) => void, options: {
  remembered?: RememberedFilters;
  onFiltersChange(filters: RememberedFilters): void;
}): View };

export async function loadCasaNopalHistory(apiUrl: string, sessionId: string, signal: AbortSignal): Promise<{
  spec?: JsonValue;
  turns: {
    runId: string;
    prompt: string;
    answer: string;
    spec?: JsonValue;
    status?: RunRecord['status'];
    startedAt?: string;
    completedAt?: string;
  }[];
}> {
  const response = await fetch(`${apiUrl}/unfol/casa-nopal/chat/${encodeURIComponent(sessionId)}`, { signal, cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`No se pudo abrir la conversación de Casa Nopal (HTTP ${response.status}).`);
  }
  return response.json();
}

export const CasaNopalView = memo(function CasaNopalView({ apiUrl, sessionId, spec, draft, running, rememberFilters }: {
  apiUrl: string;
  sessionId?: string;
  spec?: JsonValue;
  draft: string;
  running: boolean;
  rememberFilters: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const rememberFiltersRef = useRef(rememberFilters);
  const [view, setView] = useState<View>();
  const [error, setError] = useState('');
  const hasSpec = spec !== undefined;

  useEffect(() => {
    rememberFiltersRef.current = rememberFilters;
  }, [rememberFilters]);

  useEffect(() => {
    if (!hasSpec) return;
    let disposed = false;
    let mounted: View | undefined;
    const url = `${apiUrl}/unfol/casa-nopal.mjs`;
    void (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as Promise<BrowserModule>)
      .then(({ mount }) => {
        if (disposed || !container.current) return;
        const current = new URL(window.location.href);
        const remembered = rememberFiltersRef.current ? inventoryFilterState({
          branch: current.searchParams.get('branch'),
          product: current.searchParams.get('product'),
        }) : undefined;
        mounted = mount(container.current, () => setError('Unfol no pudo mostrar esta revisión.'), {
          remembered,
          onFiltersChange({ branch, product }) {
            if (disposed || !sessionId || !rememberFiltersRef.current) return;
            const url = new URL(window.location.href);
            if (url.searchParams.get('agent') !== casaNopalName || url.searchParams.get('chat') !== sessionId) return;
            if (branch) url.searchParams.set('branch', branch);
            if (product) url.searchParams.set('product', product);
            window.history.replaceState(null, '', url);
          },
        });
        setView(mounted);
      }).catch(() => {
        if (!disposed) setError('No se pudo cargar el visor de Casa Nopal.');
      });
    return () => {
      disposed = true;
      const previous = mounted;
      if (previous) queueMicrotask(() => previous.unmount());
    };
  }, [apiUrl, hasSpec, sessionId]);

  useEffect(() => {
    if (view && spec !== undefined) {
      setError('');
      view.update(spec);
    }
  }, [spec, view]);

  if (!hasSpec && !running) return null;
  const specification = running ? draft : hasSpec ? JSON.stringify(spec, null, 2) : '';
  return (
    <section aria-label={hasSpec ? 'Vista de inventario' : 'Respuesta de Casa Nopal'} className="mt-3 grid min-w-0 gap-3 rounded-xl border border-border bg-background p-3 sm:p-5">
      {running && <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" className="size-4" /> Procesando tu mensaje
      </div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {hasSpec && <div ref={container} className="casa-nopal min-w-0" aria-busy={!view && !error} />}
      {(hasSpec || running) && <details className="min-w-0 text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
          {running ? 'Ver respuesta del modelo en vivo' : 'Ver especificación'}
        </summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-border bg-muted/30 p-2">{specification || 'Esperando al modelo…'}</pre>
      </details>}
    </section>
  );
});

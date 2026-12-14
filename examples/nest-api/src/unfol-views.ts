import { BadRequestException } from '@nestjs/common';
import { defineAgent, defineTool, type ModelGateway } from '@fevex/core';
import type { ArtifactCatalog } from '@fevex/core/artifacts';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  composeViewToolName, dataCollections, dataViewExamples, dataViewFilename, dataViewsAgentName,
} from '../../unfol/data-views';
import { dataViewRevision } from '../../unfol/sales';
import { completeUnfolJson, createViewResult } from './unfol';
import { sampleRows } from './unfol-data';

export const dataViewsAgent = defineAgent({
  name: dataViewsAgentName,
  instructions: 'Ayuda a explorar ventas, inventario y tickets de soporte. Por cada petición para crear o editar una vista llama una vez a compose_view con la petición original. Informa si la vista se creó o actualizó, o muestra el error de la herramienta. No inventes cifras.',
  tools: [composeViewToolName],
  inputSchema: z.string().trim().min(1),
});

export const dataViewsCatalogEntry = {
  name: dataViewsAgentName,
  label: 'Crear vistas',
  description: 'Explora ventas, inventario y tickets con tablas, gráficas y filtros.',
  instructions: 'Escribe qué quieres ver. Después, pide cambios en el mismo chat.',
  examples: dataViewExamples,
};

type Prepared = { prompt: string; schema: object };
const viewEdit = z.strictObject({
  baseRevision: z.number().int().nonnegative(),
  operations: z.array(z.unknown()),
  queries: z.array(z.unknown()).optional(),
  state: z.record(z.string(), z.unknown()).optional(),
});
const revisionProposal = z.union([
  viewEdit,
  z.strictObject({ newView: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), code: z.literal('MISSING_CAPABILITY'), message: z.string() }),
]);
type Generated = { ok: true; spec: unknown } | Extract<z.infer<typeof createViewResult>, { ok: false }>;
type Request = { prompt: string; schemaVersion: '1.2'; catalog: object; dataShape: object };
type CollectionQuery = { collection: string; filters?: { value: unknown }[] };
type PackedViews = {
  createStarterCatalog(host: { collections: typeof dataCollections }): object;
  createGenerator(complete: (request: Request, repair: unknown, context?: Prepared) => Promise<unknown>):
    (request: Request) => Promise<Generated>;
  prepareViewEdit(request: Request & { spec: unknown; baseRevision: number }): {
    prompt: string; schema: { $schema: string; $defs: object; [key: string]: unknown };
  };
  createViewEditor(spec: unknown, validate: (next: unknown) => void): {
    apply(edit: z.infer<typeof viewEdit>):
      | { ok: true; spec: unknown }
      | { ok: false; diagnostic: { message: string } };
  };
  validateSavedView(spec: unknown, request: Request): Generated;
  validateSpec(input: unknown):
    | { ok: true; spec: { queries?: ({ query: string } | CollectionQuery)[] } }
    | { ok: false };
  planViewQueries(spec: object, registered: undefined, state: object, data: object, collections: typeof dataCollections): unknown;
  executeInMemoryQuery(query: CollectionQuery, rows: readonly Record<string, unknown>[]): unknown;
  completeWithCodex(contract: Prepared, signal?: AbortSignal): Promise<string>;
};

function loadViews(directory: string) {
  return import(pathToFileURL(resolve(directory, 'generator.mjs')).href) as Promise<PackedViews>;
}

async function reviseView(
  sdk: PackedViews, request: Request, current: unknown, revision: number, model: ModelGateway, signal?: AbortSignal,
): Promise<Generated | { newView: true }> {
  const edit = sdk.prepareViewEdit({ ...request, spec: current, baseRevision: revision });
  const { $schema, $defs, ...patch } = edit.schema;
  const response = await completeUnfolJson(model, [
    'Interpreta la petición como una revisión de la vista actual si es un seguimiento. Devuelve el lote de edición descrito por el esquema.',
    'Conserva los bindings y filtros existentes para cambios de agrupación o presentación. Los valores del state en el documento son defaults. La selección efectiva vive en el runtime.',
    'Omite state si no hace falta cambiar su declaración. Usa los mismos ID y bindings en bloques compatibles. Actualiza los títulos afectados en español de México.',
    'Si la persona pide una vista independiente, responde {"newView":true}. Si faltan datos o componentes para cumplir un cambio, responde {"ok":false,"code":"MISSING_CAPABILITY","message":"…"} en español.',
  ].join('\n'), {
    prompt: edit.prompt,
    schema: { $schema, $defs, anyOf: [
      patch,
      { type: 'object', properties: { newView: { const: true } }, required: ['newView'], additionalProperties: false },
      { type: 'object', properties: { ok: { const: false }, code: { const: 'MISSING_CAPABILITY' }, message: { type: 'string' } },
        required: ['ok', 'code', 'message'], additionalProperties: false },
    ] },
  }, signal);
  const proposal = revisionProposal.safeParse(typeof response === 'string' ? JSON.parse(response) : response);
  if (!proposal.success) return { ok: false, code: 'INVALID_SPEC', message: 'El modelo devolvió una revisión inválida.' };
  const result = proposal.data;
  if ('newView' in result || 'ok' in result) return result;
  if (result.baseRevision !== revision) {
    return { ok: false, code: 'INVALID_SPEC', message: 'La revisión corresponde a otra versión de la vista.' };
  }
  const editor = sdk.createViewEditor(current, next => {
    const checked = sdk.validateSavedView(next, request);
    if (!checked.ok) throw new Error(checked.message);
  });
  // The SDK editor starts at zero for this snapshot. The saved revision was checked above.
  const applied = editor.apply({ ...result, baseRevision: 0 });
  return applied.ok ? applied : { ok: false, code: 'INVALID_SPEC', message: applied.diagnostic.message };
}

export function composeDataViewTool(
  directory: string, model: ModelGateway, catalog: ArtifactCatalog, sessionForRun: (runId: string) => Promise<string | undefined>,
) {
  // The demo is a single Nest process. Serialize publication per chat while inference is pending.
  const activeSessions = new Set<string>();
  return defineTool({
    name: composeViewToolName,
    description: 'Crea una vista nueva sobre las colecciones de muestra o revisa la vista activa tras una petición de seguimiento.',
    inputSchema: z.strictObject({ prompt: z.string().trim().min(1).max(8000) }),
    outputSchema: createViewResult,
    async execute({ prompt }, context): Promise<z.infer<typeof createViewResult>> {
      const sessionId = await sessionForRun(context.runId);
      const actorId = context.context?.identity?.actor.id;
      const tenantId = context.context?.attributes?.tenantId;
      if (!sessionId || !actorId || typeof tenantId !== 'string' || !context.artifacts) {
        return { ok: false, code: 'ARTIFACT_WRITE_ERROR', message: 'No se pudo abrir la sesión de vistas.' };
      }
      if (activeSessions.has(sessionId)) {
        return { ok: false, code: 'INVALID_SPEC', message: 'Hay una petición en curso en este chat. Espera a que termine.' };
      }
      activeSessions.add(sessionId);
      try {
        const sdk = await loadViews(directory);
        const request: Request = { prompt, schemaVersion: '1.2', catalog: sdk.createStarterCatalog({ collections: dataCollections }), dataShape: {} };
        const recent = (await catalog.list({ sessionId, actorId, mimeType: 'application/json' }, { tenantId, signal: context.signal }))
          .find(({ descriptor }) => descriptor.filename === dataViewFilename);
        const latest = recent?.descriptor;
        if (latest && recent.runId === context.runId) {
          return { ok: true, artifactId: latest.artifactId, ...(dataViewRevision(latest).revision > 0 && { revised: true as const }) };
        }
        let metadata: { viewId: string; revision: number } | undefined;
        let result: Generated | { newView: true } = { newView: true };
        if (latest) {
          const artifact = await context.artifacts.get(latest.artifactId);
          if (!artifact) return { ok: false, code: 'INVALID_SPEC', message: 'No se pudo leer la última vista de este chat.' };
          const version = dataViewRevision(latest);
          const current = JSON.parse(new TextDecoder().decode(artifact.bytes));
          result = await reviseView(sdk, request, current, version.revision, model, context.signal);
          if (!('newView' in result) && result.ok) metadata = { ...version, revision: version.revision + 1 };
        }
        if ('newView' in result) {
          const generate = sdk.createGenerator(async (_request, _repair, prepared) => {
            if (!prepared) throw new Error('Unfol did not prepare the composition contract.');
            return completeUnfolJson(model, [
              'Compón una vista nueva a partir de la petición de la persona. Devuelve el objeto JSON con la especificación Unfol 1.2.',
              'Escribe los controles y títulos en español de México. Usa el catálogo y el esquema preparados.',
              'Obtén los datos mediante consultas declarativas. Nunca incluyas cifras inventadas ni datos de ejemplo en los componentes.',
            ].join('\n'), prepared, context.signal);
          });
          result = await generate(request);
        }
        if (!result.ok) return result;
        try {
          const descriptor = await context.artifacts.put({
            filename: dataViewFilename,
            mimeType: 'application/json',
            bytes: new TextEncoder().encode(JSON.stringify(result.spec)),
            ...(metadata && { metadata }),
          });
          return { ok: true, artifactId: descriptor.artifactId, ...(metadata && { revised: true as const }) };
        } catch {
          return { ok: false, code: 'ARTIFACT_WRITE_ERROR', message: 'No se pudo guardar la vista.' };
        }
      } catch {
        return { ok: false, code: 'MODEL_ERROR', message: 'No se pudo completar la petición de vista.' };
      } finally {
        activeSessions.delete(sessionId);
      }
    },
  });
}

/** Sample rows are executable only through the session-authorized server route. */
export async function queryDataView(directory: string, input: unknown) {
  const { validateSpec, planViewQueries, executeInMemoryQuery } = await loadViews(directory);
  const checked = validateSpec({ schemaVersion: '1.2', queries: [input], root: { type: 'Stack' } });
  if (!checked.ok) throw new BadRequestException('La consulta tiene un formato inválido.');
  const query = checked.spec.queries?.[0];
  if (!query || !('collection' in query) || !Object.hasOwn(sampleRows, query.collection) ||
      query.filters?.some(({ value }) => typeof value === 'object')) {
    throw new BadRequestException('La consulta debe usar una colección y filtros resueltos.');
  }
  try {
    planViewQueries(checked.spec, undefined, {}, {}, dataCollections);
  } catch {
    throw new BadRequestException('La consulta no coincide con el catálogo de datos.');
  }
  return executeInMemoryQuery(query, sampleRows[query.collection as keyof typeof sampleRows]);
}

/** Local composition uses the signed-in Codex CLI through the same Fevex tool. */
export function createCodexDataViewModel(directory: string): ModelGateway {
  return {
    metadata: { provider: 'codex', model: 'Codex CLI local' },
    async *stream({ messages, signal, outputSchema, tools }) {
      if (outputSchema) {
        const { completeWithCodex } = await loadViews(directory);
        const source = messages.map(({ content }) => content).join('\n');
        // The prepared contract already contains the per-view JSON Schema in the user message.
        const answer = await completeWithCodex({ prompt: source, schema: outputSchema }, signal);
        if (Buffer.byteLength(answer) > 64 * 1024) throw new Error('La respuesta de Codex supera los 64 KiB.');
        const output = JSON.parse(answer);
        yield { type: 'output.delta', delta: JSON.stringify(output) };
        yield { type: 'completed', result: { output } };
        return;
      }
      if (!tools?.some(({ name }) => name === composeViewToolName)) {
        throw new Error('Selecciona el agente Crear vistas para usar Codex CLI local.');
      }
      const last = messages.at(-1);
      if (last?.role === 'tool') {
        const result = createViewResult.parse(JSON.parse(last.content));
        const output = !result.ok ? result.message : result.revised ? 'Actualicé tu vista.' : 'Tu vista está lista.';
        yield { type: 'output.delta', delta: output };
        yield { type: 'completed', result: { output } };
      } else {
        const prompt = [...messages].reverse().find(({ role }) => role === 'user')?.content ?? '';
        yield { type: 'completed', result: { toolCalls: [{ id: 'compose-data-view', name: composeViewToolName, input: { prompt } }] } };
      }
    },
  };
}

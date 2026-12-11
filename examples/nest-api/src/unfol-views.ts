import { BadRequestException } from '@nestjs/common';
import { defineAgent, defineTool, type ModelGateway } from '@fevex/core';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  composeViewToolName, dataCollections, dataViewExamples, dataViewFilename, dataViewsAgentName,
} from '../../unfol/data-views';
import { completeUnfolJson, createViewResult } from './unfol';
import { sampleRows } from './unfol-data';

export const dataViewsAgent = defineAgent({
  name: dataViewsAgentName,
  instructions: 'Ayuda a explorar ventas, inventario y tickets de soporte. Por cada petición de vista llama una vez a compose_view con la petición original. Informa si la vista está lista o muestra el error de la herramienta. No inventes cifras.',
  tools: [composeViewToolName],
  inputSchema: z.string().trim().min(1),
});

export const dataViewsCatalogEntry = {
  name: dataViewsAgentName,
  label: 'Crear vistas',
  description: 'Explora ventas, inventario y tickets con tablas, gráficas y filtros.',
  instructions: 'Escribe qué quieres ver y cómo quieres explorarlo.',
  examples: dataViewExamples,
};

type Prepared = { prompt: string; schema: object };
type Generated = { ok: true; spec: unknown } | Extract<z.infer<typeof createViewResult>, { ok: false }>;
type Request = { prompt: string; schemaVersion: '1.2'; catalog: object; dataShape: object };
type CollectionQuery = { collection: string; filters?: { value: unknown }[] };
type PackedViews = {
  createStarterCatalog(host: { collections: typeof dataCollections }): object;
  createGenerator(complete: (request: Request, repair: unknown, context?: Prepared) => Promise<unknown>):
    (request: Request) => Promise<Generated>;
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

export function composeDataViewTool(directory: string, model: ModelGateway) {
  return defineTool({
    name: composeViewToolName,
    description: 'Crea y guarda una vista nueva a partir de una petición libre sobre las colecciones de muestra. Devuelve el artefacto para mostrar en el chat.',
    inputSchema: z.strictObject({ prompt: z.string().trim().min(1).max(8000) }),
    outputSchema: createViewResult,
    async execute({ prompt }, context): Promise<z.infer<typeof createViewResult>> {
      let result: Generated;
      try {
        const { createStarterCatalog, createGenerator } = await loadViews(directory);
        const catalog = createStarterCatalog({ collections: dataCollections });
        const generate = createGenerator(async (_request, _repair, prepared) => {
          if (!prepared) throw new Error('Unfol did not prepare the composition contract.');
          return completeUnfolJson(model, [
            'Compón una vista nueva a partir de la petición de la persona. Devuelve el objeto JSON con la especificación Unfol 1.2.',
            'Escribe los controles y títulos en español de México. Usa el catálogo y el esquema preparados.',
            'Obtén los datos mediante consultas declarativas. Nunca incluyas cifras inventadas ni datos de ejemplo en los componentes.',
          ].join('\n'), prepared, context.signal);
        });
        result = await generate({ prompt, schemaVersion: '1.2', catalog, dataShape: {} });
      } catch {
        return { ok: false, code: 'MODEL_ERROR', message: 'No se pudo cargar el generador de vistas.' };
      }
      if (!result.ok) return result;
      try {
        if (!context.artifacts) throw new Error('Artifact store not configured');
        const descriptor = await context.artifacts.put({
          filename: dataViewFilename,
          mimeType: 'application/json',
          bytes: new TextEncoder().encode(JSON.stringify(result.spec)),
        });
        return { ok: true, artifactId: descriptor.artifactId };
      } catch {
        return { ok: false, code: 'ARTIFACT_WRITE_ERROR', message: 'No se pudo guardar la vista.' };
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
        const output = JSON.parse(await completeWithCodex({ prompt: source, schema: outputSchema }, signal));
        yield { type: 'completed', result: { output } };
        return;
      }
      if (!tools?.some(({ name }) => name === composeViewToolName)) {
        throw new Error('Selecciona el agente Crear vistas para usar Codex CLI local.');
      }
      const last = messages.at(-1);
      if (last?.role === 'tool') {
        const result = createViewResult.parse(JSON.parse(last.content));
        const output = result.ok ? 'Tu vista está lista.' : result.message;
        yield { type: 'completed', result: { output } };
      } else {
        const prompt = [...messages].reverse().find(({ role }) => role === 'user')?.content ?? '';
        yield { type: 'completed', result: { toolCalls: [{ id: 'compose-data-view', name: composeViewToolName, input: { prompt } }] } };
      }
    },
  };
}

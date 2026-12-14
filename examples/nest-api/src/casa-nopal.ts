import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineAgent, defineWorkflow, type JsonValue } from '@fevex/core';
import { z } from 'zod';
import {
  casaNopalContextTurns, casaNopalData, casaNopalExample, casaNopalName, casaNopalViewId,
} from '../../unfol/casa-nopal';
import { inventoryDataShape } from '../../unfol/casa-nopal-inventory';
import { loadUnfolGenerator } from './unfol';

export const casaNopalWorkflowCatalog = {
  name: casaNopalName,
  label: 'Casa Nopal',
  description: 'Consulta el inventario de Centro, Norte y Sur y crea vistas interactivas desde el chat.',
  instructions: 'Puedes preguntar por el inventario o pedir una vista y cambiarla con mensajes de seguimiento.',
  examples: [casaNopalExample],
};

const jsonObject = z.record(z.string(), z.json());
const turn = z.strictObject({
  prompt: z.string().trim().min(1).max(4000),
  previousSpec: jsonObject.optional(),
  conversation: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']), content: z.string().max(4000),
  })).max(casaNopalContextTurns).optional(),
});
const response = z.union([
  z.strictObject({ reply: z.string().trim().min(1).max(4000) }),
  z.strictObject({ spec: jsonObject }),
]);

const inventoryAgentName = 'casa-nopal-view-model';

// Codex CLI returns JSON without token usage. Limit its output by bytes in the gateway.
export function inventoryModelAgent(localCodex: boolean) {
  return defineAgent({
    name: inventoryAgentName,
    inputSchema: jsonObject,
    outputSchema: jsonObject,
    limits: localCodex ? { maxSteps: 1 } : { maxOutputTokens: 6000 },
    instructions: `You are the Casa Nopal inventory assistant. Read the latest user prompt and recent conversation to decide whether to answer, ask a question or change the interface. Return exactly one JSON object, either {"reply":"<message>"} or {"spec":{...}}.

Use reply for greetings, questions that can be answered in chat, and requests needing clarification. Answer factual inventory questions using the supplied data. The presence of previousSpec only describes the current view. It does not imply a request to change it. Generate or revise a spec when the user's intent calls for an interactive view or a change to the current view. A follow-up can refer to an offer or request from the recent conversation. If a requested capability is unavailable, use reply to explain what is supported. Write visible copy in Spanish (es-MX).

For a view, put the complete Unfol document in spec with schemaVersion "1.2", id "${casaNopalViewId}", optional state, and root. Choose the layout and compose any suitable components from the active catalog and viewSchema. Give every node a stable, unique id. Use previousSpec as the current layout, keep unaffected nodes, IDs and state defaults, and reorder children to move them. When its catalog version differs, rebuild the same intent with supported components and bindings. If there is a correction, repair the rejected proposal using the validation error.

Read business data from the host through bind. Inventory rows and columns are data.inventory.rows and data.inventory.columns. Bind metric values to data.inventory.metrics.products, .lowStock or .units. A container can repeat a template over data.inventory.products with key "id". Use item.name, item.stock, item.status and item.replenishment in the template. Choose the components that fit the user's layout and omit redundant blocks.

Interactive controls use the catalog's editable properties and events. For a selector that accepts labeled options, bind its options to data.inventory.branchOptions or data.inventory.productOptions. Bind its value to state.branch or state.product and initialize these to "all" unless a selection is specified. Wire its change event to inventory.setBranch or inventory.setProduct, respectively. For example: "on":{"change":{"action":"inventory.setProduct","args":{"product":{"from":"state.product"}}}}. For a low-stock toggle, initialize state.onlyLow to a boolean, bind its checked value, and wire its change event to inventory.setOnlyLow with the onlyLow argument from state.onlyLow. These actions refresh the same bound rows, products and metrics together. For direct chat instructions, set the corresponding state defaults. To hide one product, set state.excludeProduct to its id from the provided inventory. State holds literal values directly. Put each component property in props or bind.`,
  });
}

type GenerateRequest = {
  prompt: string;
  schemaVersion: '1.2';
  catalog: Record<string, JsonValue>;
  dataShape: typeof inventoryDataShape;
};

export function casaNopalWorkflow(unfolDirectory: string) {
  const catalogPath = join(unfolDirectory, 'casa-nopal-catalog.json');
  const catalog = existsSync(catalogPath) ? jsonObject.parse(JSON.parse(readFileSync(catalogPath, 'utf8'))) : undefined;
  return defineWorkflow({
    name: casaNopalName,
    version: '2',
    inputSchema: turn,
    async run(step, { prompt, previousSpec, conversation }: z.infer<typeof turn>) {
      const request: GenerateRequest | undefined = catalog && { prompt, schemaVersion: '1.2', catalog, dataShape: inventoryDataShape };
      const generator = request && await loadUnfolGenerator<GenerateRequest>(unfolDirectory);
      const viewSchema = request && generator?.prepareGeneration(request).schema;
      let proposal: unknown;
      async function attempt(stepId: string, message?: string) {
        try {
          const { output } = await step.agent(stepId, inventoryAgentName, { input: {
            prompt, ...request, inventory: casaNopalData,
            ...(viewSchema ? { viewSchema } : {}),
            ...(previousSpec ? { previousSpec } : {}),
            ...(conversation?.length ? { conversation } : {}),
            ...(message ? { correction: { message, rejectedProposal: proposal } } : {}),
          } });
          proposal = output;
        } catch {
          return { ok: false, code: 'MODEL_ERROR', message: 'El modelo no pudo responder.' } as const;
        }
        const parsed = response.safeParse(proposal);
        if (!parsed.success) {
          return { ok: false, code: 'INVALID_SPEC', message: 'Return exactly one of reply or spec.' } as const;
        }
        if ('reply' in parsed.data) return { ok: true, output: { answer: parsed.data.reply } } as const;

        if (!generator || !request) throw new Error('Ejecuta scripts/prepare-casa-nopal.mjs para registrar el catálogo de vistas.');
        const { spec: proposedSpec } = parsed.data;
        const result = await generator.createGenerator(async () => proposedSpec)(request);
        if (!result.ok) return result;
        const spec = jsonObject.parse(result.spec);
        if (spec.id !== casaNopalViewId) {
          return { ok: false, code: 'INVALID_SPEC', message: `Use id "${casaNopalViewId}".` } as const;
        }
        return { ok: true, output: { spec } } as const;
      }

      let result = await attempt('respond-to-inventory-request');
      if (!result.ok && result.code === 'INVALID_SPEC') {
        result = await attempt('repair-inventory-response', result.message);
      }
      if (!result.ok) {
        throw new Error(result.code === 'MODEL_ERROR'
          ? 'El modelo no pudo responder. Vuelve a intentarlo o cambia de modelo.'
          : result.message);
      }
      return result.output;
    },
  });
}

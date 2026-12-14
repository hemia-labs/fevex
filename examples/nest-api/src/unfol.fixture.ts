import type { ModelGateway, ToolCall } from '@fevex/core';
import { erpCreateReviewTool, erpGetAssignmentsTool, erpListPendingTool, simulatedReviewSpec } from '../../unfol/erp-review';
import { inventoryModelAgent } from './casa-nopal';
import { casaNopalViewId } from '../../unfol/casa-nopal';
import { composeViewToolName } from '../../unfol/data-views';
import { requiredSalesNodes } from '../../unfol/sales';

function inventoryProposal(revision: boolean) {
  function selector(key: string, label: string, action: string) {
    const value = `state.${key}`;
    return {
      id: key, type: 'Select', props: { label },
      bind: { value, options: `data.inventory.${key}Options` },
      on: { change: { action, args: { [key]: { from: value } } } },
    };
  }
  return {
    schemaVersion: '1.2', id: casaNopalViewId, state: { branch: 'all', product: 'all' },
    root: {
      id: 'inventory', type: 'Stack', children: [
        selector('branch', 'Sucursal', 'inventory.setBranch'),
        ...(revision ? [selector('product', 'Producto', 'inventory.setProduct')] : []),
        { id: 'count', type: 'Metric', props: { label: 'Bajo mínimo' }, bind: { value: 'data.inventory.metrics.lowStock' } },
        { id: 'table', type: 'Table', props: { label: 'Inventario' },
          bind: { rows: 'data.inventory.rows', columns: 'data.inventory.columns' } },
      ],
    },
  };
}

type Call = 'createView' | 'generate' | 'agentModel' | 'generatorModel';

export class UnfolFixture {
  readonly accountMonth = '2026-03';
  readonly salesMonths: string[] = [];
  readonly calls: Record<Call, number> = { createView: 0, generate: 0, agentModel: 0, generatorModel: 0 };
  readonly spec = {
    schemaVersion: '1.0',
    state: { month: this.accountMonth },
    root: {
      type: 'Stack',
      children: [
        { type: 'Heading', props: { text: 'Ventas mensuales' } },
        ...requiredSalesNodes.slice(2),
      ],
    },
  };
  erpModelCalls = 0;
  dataViewModelCalls = 0;
  aprilAmount = 250;
  locked = false;
  private generationGate?: { promise: Promise<void>; release: () => void };

  setGenerationPaused(paused: boolean) {
    if (!paused) {
      this.generationGate?.release();
      this.generationGate = undefined;
    } else if (!this.generationGate) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.generationGate = { promise, release: resolve };
    }
  }

  record(call: Call) {
    this.calls[call]++;
    if (this.locked) throw new Error(`Unexpected ${call} after the initial turn.`);
  }

  agent(): ModelGateway {
    const fixture = this;
    return {
      async *stream({ messages, tools }) {
        if (!tools?.length && messages[0]?.content === inventoryModelAgent(false).instructions) {
          const input = JSON.parse(messages.at(-1)!.content);
          const output = input.prompt === 'Hola'
            ? { reply: '¿Qué quieres consultar del inventario?' }
            : { spec: inventoryProposal(Boolean(input.previousSpec)) };
          yield { type: 'output.delta', delta: JSON.stringify(output) };
          yield { type: 'completed', result: { output, usage: { outputTokens: 300 } } };
          return;
        }
        const dataView = tools?.some(({ name }) => name === composeViewToolName);
        if (dataView) fixture.dataViewModelCalls++;
        else fixture.record('agentModel');
        const last = messages.at(-1);
        if (last?.role === 'tool' || (!dataView && messages.some((message) => message.role === 'tool'))) {
          const result = dataView && last?.role === 'tool' ? JSON.parse(last.content) : undefined;
          const output = result ? (result.ok ? (result.revised ? 'Actualicé tu vista.' : 'Tu vista está lista.') : result.message)
            : 'Tu dashboard de ventas está listo.';
          yield { type: 'output.delta', delta: output };
          yield { type: 'completed', result: { output } };
          return;
        }
        yield { type: 'completed', result: { toolCalls: [{
          id: 'sales-view-call', name: dataView ? composeViewToolName : 'create_view',
          input: { prompt: [...messages].reverse().find((message) => message.role === 'user')?.content ?? '' },
        }] } };
      },
    };
  }

  collectionGenerator(): ModelGateway {
    const fixture = this;
    return {
      async *stream({ messages }) {
        fixture.dataViewModelCalls++;
        const source = JSON.parse(messages.at(-1)?.content ?? '{}').prompt ?? '';
        const prompt = source.split('User request: ').at(-1);
        const revision = source.match(/^Current revision: (\d+)$/m)?.[1];
        if (revision !== undefined) {
          if (prompt.includes('vista independiente')) {
            yield { type: 'completed', result: { output: { newView: true } } };
            return;
          }
          const current = JSON.parse(source.split('\n').find((line: string) => line.startsWith('Current view: ')).slice('Current view: '.length));
          const invalid = prompt.includes('Suma los nombres');
          const baseRevision = Number(revision);
          const output = {
            baseRevision,
            queries: current.queries.map((query: Record<string, unknown>) => ({
              ...query,
              groupBy: [{ field: baseRevision === 0 ? 'month' : 'product', as: 'label' }],
              ...(invalid && { measures: [{ op: 'sum', field: 'product', as: 'value' }] }),
            })),
            operations: [{
              op: 'replace', id: current.root.id,
              node: { ...current.root, props: { title: baseRevision === 0 ? 'Ventas por mes' : 'Ventas por producto' } },
            }],
          };
          yield { type: 'completed', result: { output } };
          return;
        }
        const inventory = prompt.includes('almacén');
        const tickets = prompt.includes('tickets');
        const collection = inventory ? 'inventory' : tickets ? 'tickets' : 'sales';
        const field = inventory ? 'warehouse' : tickets ? 'team' : 'branch';
        const options = inventory ? ['Central', 'Poniente'] : tickets ? ['Soporte', 'Operaciones'] : ['Norte', 'Centro'];
        const filterLabel = inventory ? 'Almacén' : tickets ? 'Equipo' : 'Sucursal';
        const title = inventory ? 'Existencias por categoría' : tickets ? 'Tickets abiertos por prioridad' : 'Productos con más ventas';
        const visual = {
          id: 'chart', type: 'BarChart', props: { label: title, unit: inventory ? 'piezas' : tickets ? 'tickets' : 'MXN' },
          bind: { rows: 'data.summary' },
        };
        const table = {
          id: 'table', type: 'Table', props: { label: title, columns: ['label', 'value'] }, bind: { rows: 'data.summary' },
        };
        const output = {
          schemaVersion: '1.2', id: 'sample-view', state: { selected: options[0] },
          queries: [{
            name: 'summary', collection,
            filters: [{ field, op: 'eq', value: { from: 'state.selected' } },
              ...(tickets ? [{ field: 'status', op: 'eq', value: 'Abierto' }] : [])],
            groupBy: [{ field: inventory ? 'category' : tickets ? 'priority' : 'product', as: 'label' }],
            measures: [tickets ? { op: 'count', as: 'value' } : { op: 'sum', field: inventory ? 'onHand' : 'amount', as: 'value' }],
            orderBy: [{ field: 'value', direction: 'desc' }],
            ...(collection === 'sales' && { limit: 5 }),
          }],
          root: {
            id: 'root', type: 'Section', props: { title }, children: [
              { id: 'filter', type: 'Filter', props: { label: filterLabel, options }, bind: { value: 'state.selected' } },
              ...(!inventory ? [visual] : []),
              ...(!tickets ? [table] : []),
            ],
          },
        };
        yield { type: 'completed', result: { output } };
      },
    };
  }

  erpModel(): ModelGateway {
    const fixture = this;
    return {
      metadata: { provider: 'openai', model: 'erp-fixture' },
      async *stream({ messages, tools, outputSchema }) {
        fixture.erpModelCalls++;
        if (fixture.locked) throw new Error('Unexpected ERP model call.');
        if (outputSchema) {
          yield { type: 'completed', result: { output: simulatedReviewSpec } };
          return;
        }
        const used = (id: string) => messages.some((message) => message.role === 'tool' && message.toolCallId === id);
        const verifier = tools?.some(({ name }) => name === erpGetAssignmentsTool);
        let call: ToolCall | undefined;
        if (verifier) {
          if (!used('erp-verify')) call = { id: 'erp-verify', name: erpGetAssignmentsTool, input: {} };
        } else if (!used('erp-read')) {
          call = { id: 'erp-read', name: erpListPendingTool, input: {} };
        } else if (!used('erp-view')) {
          const result = messages.find((message) => message.role === 'tool' && message.toolCallId === 'erp-read');
          if (result && JSON.parse(result.content).proposals?.length) {
            call = { id: 'erp-view', name: erpCreateReviewTool, input: { prompt: 'Prepara la revisión.' } };
          }
        }
        if (call) {
          yield { type: 'completed', result: { toolCalls: [call] } };
          return;
        }
        const output = verifier ? 'Resultado del ERP verificado.' : 'La revisión espera tu confirmación.';
        yield { type: 'output.delta', delta: output };
        yield { type: 'completed', result: { output } };
      },
    };
  }

  generator(): ModelGateway {
    const fixture = this;
    return {
      async *stream() {
        fixture.record('generatorModel');
        await fixture.generationGate?.promise;
        yield { type: 'completed', result: { output: fixture.spec } };
      },
    };
  }
}

import type { ModelGateway, ToolCall } from '@fevex/core';
import { erpCreateReviewTool, erpGetAssignmentsTool, erpListPendingTool, simulatedReviewSpec } from '../../unfol/erp-review';
import { requiredSalesNodes } from '../../unfol/sales';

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
      async *stream({ messages }) {
        fixture.record('agentModel');
        if (messages.some((message) => message.role === 'tool')) {
          const output = 'Tu dashboard de ventas está listo.';
          yield { type: 'output.delta', delta: output };
          yield { type: 'completed', result: { output } };
          return;
        }
        yield { type: 'completed', result: { toolCalls: [{
          id: 'sales-view-call', name: 'create_view',
          input: { prompt: [...messages].reverse().find((message) => message.role === 'user')?.content ?? '' },
        }] } };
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

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFevex, type JsonValue, type RunRecord } from '@fevex/core';
import { fakeModel } from '@fevex/core/testing';
import { casaNopalAnswer, casaNopalName } from '../../unfol/casa-nopal';
import { inventoryData, inventoryFilterState } from '../../unfol/casa-nopal-inventory';
import { DemoAuthorization, resolveDemoContext } from './authorization';
import { inventoryModelAgent, casaNopalWorkflow } from './casa-nopal';
import { createCodexDataViewModel } from './unfol-views';
import { UnfolChat } from './unfol';

test('Casa Nopal restores each view in its own turn, with session ownership', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'casa-nopal-history-'));
  try {
    const db = join(directory, 'chat.sqlite');
    const ownerFile = join(directory, 'owners.json');
    const authorization = new DemoAuthorization(ownerFile);
    const chat = new UnfolChat(db, authorization);
    const sessionId = 'inventory-session';
    const spec = { id: 'casa-nopal-inventory', schemaVersion: '1.2', root: { type: 'Stack' } };
    const revision = { ...spec, root: { type: 'ProductCards' } };
    const common = {
      kind: 'workflow' as const, workflowName: casaNopalName, sessionId, revision: 1,
      createdAt: '2026-12-09T20:00:00.000Z', updatedAt: '2026-12-09T20:00:01.000Z',
    };
    const records = new Map<string, RunRecord<JsonValue>>([
      ['first', { ...common, id: 'first', status: 'completed', output: { spec } }],
      ['second', { ...common, id: 'second', status: 'completed', output: { answer: 'Hay 2 unidades en Centro.' } }],
      ['third', { ...common, id: 'third', status: 'completed', output: { spec: revision } }],
      ['fourth', { ...common, id: 'fourth', status: 'failed', error: 'Invalid spec' }],
      ['fifth', { ...common, id: 'fifth', status: 'running' }],
    ]);
    const alice = 'Bearer alice-token';
    for (const run of records.values()) {
      authorization.claim(run, resolveDemoContext(alice));
      chat.recordTurn(run, { prompt: `Prompt ${run.id}` });
    }

    const reloaded = new UnfolChat(db, new DemoAuthorization(ownerFile));
    const fevex = { getRun: async (runId: string) => records.get(runId) };
    await expect(reloaded.casaNopalHistory(fevex, sessionId, 'Bearer bob-token')).rejects.toThrow('Forbidden');
    const history = await reloaded.casaNopalHistory(fevex, sessionId, alice);
    expect(history.spec).toEqual(revision);
    expect(history.turns.map(({ spec }) => spec)).toEqual([spec, undefined, revision, undefined, undefined]);
    expect(history.turns.map(({ prompt, status, answer }) => [prompt, status, answer])).toEqual([
      ['Prompt first', 'completed', casaNopalAnswer(false)],
      ['Prompt second', 'completed', 'Hay 2 unidades en Centro.'],
      ['Prompt third', 'completed', casaNopalAnswer(true)],
      ['Prompt fourth', 'failed', 'Invalid spec'],
      ['Prompt fifth', 'running', ''],
    ]);
    expect(history.turns.at(-1)?.completedAt).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a streamed model reply completes the chat turn without loading or emitting a view', async () => {
  const reply = '¡Hola! ¿En qué te ayudo con el inventario?';
  const fevex = createFevex({
    agents: [inventoryModelAgent(false)],
    workflows: [casaNopalWorkflow('/no-generator-required-for-a-reply')],
    models: { default: fakeModel({ output: { reply }, usage: { outputTokens: 16 } }) },
  });
  try {
    const turn = await fevex.runWorkflow(casaNopalName, { input: { prompt: 'hola' } });
    expect(turn.output).toEqual({ answer: reply });
    expect((await fevex.listEvents(turn.runId)).some(({ type }) => type === 'model.output.delta')).toBe(true);
  } finally {
    await fevex.shutdown({ timeoutMs: 0 });
  }
});

test('branch and product selections drive the same rows and metrics', () => {
  const filters = inventoryFilterState({ branch: 'norte', product: 'plato-olivo', onlyLow: true });
  const { inventory } = inventoryData(filters);
  expect(inventory.columns).toEqual(['Producto', 'Norte', 'Mínimo', 'Estado', 'Posible origen']);
  expect(inventory.rows).toMatchObject([{ Producto: 'Plato Olivo', Norte: 3, Estado: 'Bajo mínimo' }]);
  expect(inventory.products.map(({ id }) => id)).toEqual(['plato-olivo']);
  expect(inventory.metrics).toEqual({ products: 1, lowStock: 1, units: 3 });
  expect(inventoryData({ ...filters, product: 'vaso-ambar' }).inventory.rows).toEqual([]);
  expect(inventoryData({ excludeProduct: 'vaso-ambar' }).inventory.products.map(({ id }) => id))
    .toEqual(['taza-arena', 'plato-olivo']);
});

test('local Codex can return an inventory reply without token usage', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-codex-'));
  writeFileSync(join(directory, 'generator.mjs'), `
    export async function completeWithCodex() { return JSON.stringify({ reply: 'Hay tres sucursales.' }); }
  `);
  const fevex = createFevex({
    agents: [inventoryModelAgent(true)],
    workflows: [casaNopalWorkflow(directory)],
    models: { default: createCodexDataViewModel(directory) },
  });
  try {
    const turn = await fevex.runWorkflow(casaNopalName, { input: { prompt: '¿Cuántas sucursales hay?' } });
    expect(turn.output).toEqual({ answer: 'Hay tres sucursales.' });
  } finally {
    await fevex.shutdown({ timeoutMs: 0 });
    rmSync(directory, { recursive: true, force: true });
  }
});

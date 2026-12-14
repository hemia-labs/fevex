import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineAgent, defineTool, type Fevex, type JsonValue, type ModelGateway, type RunRecord } from '@fevex/core';
import { z } from 'zod';
import { casaNopalAnswer, casaNopalName } from '../../unfol/casa-nopal';
import {
  dashboardFilename, isMonth, readDashboardEvent, requiredSalesNodes, salesAgentName, salesCapability, salesDataShape,
  type DashboardReference,
} from '../../unfol/sales';
import { dataViewsAgentName } from '../../unfol/data-views';
import { demoAuthEnabled, resolveDemoContext, type DemoAuthorization } from './authorization';
import type { UnfolFixture } from './unfol.fixture';

export const unfolAgent = defineAgent({
  name: salesAgentName,
  instructions: 'You are the sales dashboard assistant. When asked for a dashboard, call create_view once with the original request as prompt. After receiving its result, tell the user the view is ready or explain the error. Never invent sales figures.',
  tools: ['create_view'],
  inputSchema: z.string().trim().min(1),
});
export const unfolAgentCatalog = {
  name: salesAgentName,
  label: 'Dashboard de ventas',
  description: 'Crea un dashboard de ventas interactivo en esta conversación.',
  instructions: 'Pide un dashboard para consultar el total y las ventas diarias por mes.',
  examples: ['Créame un dashboard de ventas'],
};

export const createViewResult = z.union([
  z.object({ ok: z.literal(true), artifactId: z.string(), revised: z.literal(true).optional() }),
  z.object({ ok: z.literal(false), code: z.enum([
    'MISSING_CAPABILITY', 'INVALID_SPEC', 'MODEL_ERROR', 'ARTIFACT_WRITE_ERROR',
  ]), message: z.string() }),
]);
type Failure = Extract<z.infer<typeof createViewResult>, { ok: false }>;
type GenerateRequest = {
  prompt: string;
  schemaVersion: '1.0';
  catalog: typeof salesCapability & { required: typeof requiredSalesNodes };
  dataShape: typeof salesDataShape;
};
type Generated = { ok: true; spec: unknown } | {
  ok: false;
  code: Exclude<Failure['code'], 'ARTIFACT_WRITE_ERROR'>;
  message: string;
};
type PackedGenerator<TRequest> = {
  prepareGeneration(request: TRequest): { schema: Record<string, JsonValue> };
  createGenerator(complete: (request: TRequest) => Promise<unknown>):
    (request: TRequest) => Promise<Generated>;
};

export function loadUnfolGenerator<TRequest>(directory: string) {
  return import(pathToFileURL(resolve(directory, 'generator.mjs')).href) as Promise<PackedGenerator<TRequest>>;
}

export async function completeUnfolJson(
  model: ModelGateway, instructions: string, request: unknown, signal?: AbortSignal,
) {
  for await (const event of model.stream({
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: JSON.stringify(request) },
    ],
    outputSchema: { type: 'object', additionalProperties: true },
    maxOutputTokens: 2800,
    signal,
  })) {
    if (event.type === 'completed') return event.result.output;
  }
  throw new Error('The Generator model ended without a result.');
}

export function createViewTool(directory: string, model: ModelGateway, fixture?: UnfolFixture) {
  return defineTool({
    name: 'create_view',
    description: 'Generate the sales dashboard requested by the user and save it as an Unfol artifact.',
    inputSchema: z.strictObject({ prompt: z.string().trim().min(1) }),
    outputSchema: createViewResult,
    async execute({ prompt }, context): Promise<z.infer<typeof createViewResult>> {
      fixture?.record('createView');
      let result: Generated;
      try {
        const { createGenerator } = await loadUnfolGenerator<GenerateRequest>(directory);
        const generate = createGenerator((request) => completeUnfolJson(
          model, 'Return a JSON object representing an Unfol 1.0 UI spec with schemaVersion, state and root. Use only the supplied catalog and data shape. Use a Stack containing a Heading and the required sales nodes with their exact bindings and events. Set state.month to a string. The chat language is Spanish (es-MX). Write every visible heading in Spanish, including the dashboard title. Use the user request to compose the view, never include sales numbers or executable code. If the user asks for an unavailable capability, return {"ok":false,"code":"MISSING_CAPABILITY","message":"..."} instead.', request, context.signal,
        ));
        fixture?.record('generate');
        result = await generate({
          prompt, schemaVersion: '1.0', catalog: { ...salesCapability, required: requiredSalesNodes },
          dataShape: salesDataShape,
        });
      } catch {
        return { ok: false, code: 'MODEL_ERROR', message: 'The dashboard generator could not be loaded.' };
      }
      if (!result.ok) return result;
      try {
        if (!context.artifacts) throw new Error('Artifact store not configured');
        const descriptor = await context.artifacts.put({
          filename: dashboardFilename,
          mimeType: 'application/json',
          bytes: new TextEncoder().encode(JSON.stringify(result.spec)),
        });
        return { ok: true, artifactId: descriptor.artifactId };
      } catch {
        return { ok: false, code: 'ARTIFACT_WRITE_ERROR', message: 'The dashboard could not be saved.' };
      }
    },
  });
}

type Turn = { runId: string; prompt: string };
type MonthRow = { lastLoadedMonth: string };

export class UnfolChat {
  private readonly db: Database;

  constructor(
    filename: string,
    private readonly authorization: DemoAuthorization,
    readonly fixture?: UnfolFixture,
  ) {
    mkdirSync(dirname(filename), { recursive: true });
    this.db = new Database(filename, { create: true, strict: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS unfol_turns (
        run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, prompt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS unfol_turns_session ON unfol_turns(session_id);
      CREATE TABLE IF NOT EXISTS unfol_months (
        run_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, month TEXT NOT NULL,
        PRIMARY KEY (run_id, tool_call_id)
      );
      CREATE TABLE IF NOT EXISTS casa_nopal_turns (
        run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, prompt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS casa_nopal_turns_session ON casa_nopal_turns(session_id);
    `);
  }

  recordTurn(run: RunRecord, input: unknown) {
    if ('agentName' in run && [salesAgentName, dataViewsAgentName].includes(run.agentName) && typeof input === 'string') {
      this.db.run('INSERT OR IGNORE INTO unfol_turns VALUES (?, ?, ?)', [run.id, run.sessionId, input]);
    }
    if (run.kind === 'workflow' && run.workflowName === casaNopalName
      && input && typeof input === 'object' && 'prompt' in input && typeof input.prompt === 'string') {
      this.db.run('INSERT OR IGNORE INTO casa_nopal_turns VALUES (?, ?, ?)', [run.id, run.sessionId, input.prompt]);
    }
  }

  async casaNopalHistory(
    fevex: { getRun(runId: string): Promise<RunRecord<JsonValue> | undefined> }, sessionId: string, authorization?: string,
  ) {
    this.requireSession(sessionId, authorization, { kind: 'workflow', name: casaNopalName });
    const turns = this.db.query<Turn, [string]>(
      'SELECT run_id AS runId, prompt FROM casa_nopal_turns WHERE session_id = ? ORDER BY rowid',
    ).all(sessionId);
    if (!turns.length) throw new NotFoundException('No se encontró esta conversación de Casa Nopal.');
    const runs = await Promise.all(turns.map(({ runId }) => fevex.getRun(runId)));
    // The journal already persists the validated workflow output for each turn.
    let spec: JsonValue | undefined;
    const history = turns.map(({ runId, prompt }, index) => {
      const run = runs[index];
      const output = run?.status === 'completed' ? run.output : undefined;
      let answer = run?.error ?? '';
      let turnSpec: JsonValue | undefined;
      if (output && typeof output === 'object' && !Array.isArray(output)) {
        if (typeof output.answer === 'string') answer = output.answer;
        if (output.spec) {
          if (!answer) answer = casaNopalAnswer(spec !== undefined);
          turnSpec = spec = output.spec;
        }
      }
      return {
        runId, prompt, answer, spec: turnSpec, status: run?.status,
        startedAt: run?.createdAt,
        completedAt: run?.status === 'running' ? undefined : run?.updatedAt,
      };
    });
    return { turns: history, spec };
  }

  async history(fevex: Fevex, sessionId: string, authorization?: string) {
    this.requireSession(sessionId, authorization);
    const turns = this.db.query<Turn, [string]>(
      'SELECT run_id AS runId, prompt FROM unfol_turns WHERE session_id = ? ORDER BY rowid',
    ).all(sessionId);
    // The Fevex journal durably stores each artifact link. Persist only the host state here.
    return Promise.all(turns.map(async ({ runId, prompt }) => {
      const [run, events] = await Promise.all([fevex.getRun(runId), fevex.listEvents(runId)]);
      const dashboards = new Map<string, DashboardReference>();
      for (const event of events) {
        if (event.type !== 'artifact.created') continue;
        const card = readDashboardEvent(event);
        if (!card || dashboards.has(card.toolCallId)) continue;
        const saved = this.db.query<MonthRow, [string, string]>(
          'SELECT month AS lastLoadedMonth FROM unfol_months WHERE run_id = ? AND tool_call_id = ?',
        ).get(runId, card.toolCallId);
        dashboards.set(card.toolCallId, { ...card, lastLoadedMonth: saved?.lastLoadedMonth ?? null });
      }
      return { runId, prompt, answer: run?.output ?? run?.error ?? '', status: run?.status, dashboards: [...dashboards.values()] };
    }));
  }

  sales(sessionId: string, requestedMonth: unknown, authorization?: string) {
    this.requireSession(sessionId, authorization);
    const month = requestedMonth ?? this.fixture?.accountMonth ?? new Date().toISOString().slice(0, 7);
    if (!isMonth(month)) throw new BadRequestException('Invalid sales month.');
    this.fixture?.salesMonths.push(month);
    // Sample data for the local playground, generated independently of the model.
    const amount = this.fixture
      ? month === '2026-03' ? 100 : month === '2026-04' ? this.fixture.aprilAmount : 0
      : 100 + Number(month.slice(-2)) * 25;
    const firstDay = Math.floor(amount * 0.24);
    const secondDay = Math.floor(amount * 0.46);
    const daily = this.fixture
      ? [{ date: `${month}-02`, amount }]
      : [
          { date: `${month}-02`, amount: firstDay },
          { date: `${month}-08`, amount: secondDay },
          { date: `${month}-16`, amount: amount - firstDay - secondDay },
        ];
    return { month, total: amount, daily };
  }

  async saveMonth(fevex: Fevex, sessionId: string, runId: string, toolCallId: string, body: unknown, authorization?: string) {
    this.requireSession(sessionId, authorization);
    const turn = this.db.query('SELECT 1 FROM unfol_turns WHERE run_id = ? AND session_id = ?').get(runId, sessionId);
    if (!turn) throw new NotFoundException('Unknown chat message.');
    const result = z.strictObject({ month: z.string().refine(isMonth) }).safeParse(body);
    if (!result.success) throw new BadRequestException('Invalid sales month.');
    const events = await fevex.listEvents(runId);
    if (!events.some((event) => {
      const card = event.type === 'artifact.created' ? readDashboardEvent(event) : undefined;
      return card && !card.kind && card.toolCallId === toolCallId;
    })) {
      throw new NotFoundException('Unknown dashboard.');
    }
    this.db.run(`
      INSERT INTO unfol_months VALUES (?, ?, ?)
        ON CONFLICT(run_id, tool_call_id) DO UPDATE SET month = excluded.month
    `, [runId, toolCallId, result.data.month]);
    return { lastLoadedMonth: result.data.month };
  }

  authorizeDataView(sessionId: string, authorization?: string) {
    this.requireSession(sessionId, authorization, { kind: 'agent', name: dataViewsAgentName });
  }

  private requireSession(
    sessionId: string, authorization?: string,
    target: { kind: 'agent' | 'workflow'; name: string } = { kind: 'agent', name: salesAgentName },
  ) {
    const context = resolveDemoContext(authorization, demoAuthEnabled());
    if (!context) throw new UnauthorizedException();
    if (!this.authorization.authorize({ action: 'start', ...target, sessionId, context })) {
      throw new ForbiddenException();
    }
  }
}

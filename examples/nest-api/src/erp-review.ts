import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { defineTool, defineWorkflow, FevexRunError, type ExecutionContext, type Fevex, type ModelGateway, type WorkflowStep } from '@fevex/core';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  defaultErpPreparation, erpAgentWorkflow, erpCreateReviewTool, erpGetAssignmentsTool, erpListPendingTool, erpPlanningAgent,
  erpReviewDecision, erpReviewWorkflow, erpRules, erpScopes, erpToolDefinition, erpVerificationAgent, hasEmptyReviewState,
  reviewCatalog, reviewDataShape, simulatedReviewSpec,
  type ErpPreparation, type ErpReview, type ErpTool, type Proposal, type ReviewOutcome, type ReviewStatus, type Selection,
} from '../../unfol/erp-review';
import { demoAuthEnabled, resolveDemoContext } from './authorization';
import { erpToday, ErpPermissionDenied, ErpResponseLost, MockErp } from './mock-erp';
import { completeUnfolJson, loadUnfolGenerator } from './unfol';

const prompt = z.string().trim().min(1).max(600);
const prepareInput = z.strictObject({ scope: z.enum(erpScopes), rule: z.enum(erpRules) });
const createInput = z.strictObject({
  empty: z.boolean().default(false), loseResponse: z.boolean().default(false),
  mode: z.enum(['simulated', 'openai']).default('simulated'), prompt: prompt.optional(),
  prepare: prepareInput.default(defaultErpPreparation),
});
const defaultPrompt = 'Prepara una revisión para reasignar los pedidos pendientes.';
const noArguments = z.strictObject({});
const saveToolInput = z.strictObject({ name: z.string().trim().min(1).max(80), prepare: prepareInput.optional() });
const runToolInput = z.strictObject({ loseResponse: z.boolean().default(false) });
const workflowInput = z.object({ reviewId: z.string().uuid() });
const agentWorkflowInput = workflowInput.extend({ prompt });
const selection = z.strictObject({
  orderId: z.string().min(1), assigneeId: z.string().min(1), expectedVersion: z.number().int().nonnegative(),
});
const revisionInput = { revision: z.number().int().nonnegative() };
const draftInput = z.strictObject({ ...revisionInput, selections: z.array(selection).max(100) });
const decisionInput = z.discriminatedUnion('status', [
  z.strictObject({ ...revisionInput, status: z.literal('confirmed'), selections: z.array(selection).max(100) }),
  z.strictObject({ ...revisionInput, status: z.literal('dismissed') }),
]);
type ReviewRow = {
  id: string; owner: string; runId: string; status: ReviewStatus; revision: number;
  proposals: string; selections: string; spec: string | null; generations: number; loseResponse: number;
};
type ReviewPreparation = ErpPreparation & { today: string };
type ConflictRetry = { sourceId: string; scope: string };
type AgentReviewRow = { consulted: number; resultRead: number; model: string };
type SavedToolRow = { id: string; name: string; version: number; definition: string; spec: string };

function summarizeTool({ id, name, version, definition }: Omit<SavedToolRow, 'spec'>): ErpTool {
  return { id, name, version, definition: JSON.parse(definition) as ErpTool['definition'] };
}

type GenerateRequest = {
  prompt: string;
  schemaVersion: '1.0';
  catalog: typeof reviewCatalog;
  dataShape: typeof reviewDataShape;
};

export class ErpReviews {
  private readonly db: Database;
  private readonly erp: MockErp;
  private readonly deliveries = new Map<string, Promise<ErpReview>>();
  private readonly retries = new Map<string, Promise<ErpReview>>();

  constructor(
    private readonly directory: string, hostPath: string, erpPath: string, private readonly openai?: ModelGateway,
  ) {
    mkdirSync(dirname(hostPath), { recursive: true });
    this.db = new Database(hostPath, { create: true, strict: true });
    this.erp = new MockErp(erpPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS erp_reviews (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, run_id TEXT NOT NULL,
        status TEXT NOT NULL, revision INTEGER NOT NULL, proposals TEXT NOT NULL,
        selections TEXT NOT NULL, spec TEXT, generations INTEGER NOT NULL, lose_response INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS erp_saved_tools (
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL,
        definition TEXT NOT NULL, spec TEXT NOT NULL, UNIQUE (tenant, name)
      );
      CREATE TABLE IF NOT EXISTS erp_review_preparation (
        review_id TEXT PRIMARY KEY, scope TEXT NOT NULL, rule TEXT NOT NULL, today TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS erp_review_retries (
        review_id TEXT PRIMARY KEY, source_id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS erp_agent_reviews (
        review_id TEXT PRIMARY KEY, model TEXT NOT NULL, consulted INTEGER NOT NULL DEFAULT 0,
        result_read INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS erp_tool_executions (
        review_id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, tool_version INTEGER NOT NULL
      );
    `);
  }

  workflow() {
    return defineWorkflow({
      name: erpReviewWorkflow,
      version: '1',
      inputSchema: workflowInput,
      events: {
        [erpReviewDecision]: { payloadSchema: workflowInput, requireActor: true },
      },
      run: async (step, input): Promise<ReviewOutcome> => {
        const { reviewId } = workflowInput.parse(input);
        const current = this.load(reviewId);
        if (current.status === 'empty') return { status: 'empty', assignments: [] };
        return this.waitForDecision(step, reviewId);
      },
    });
  }

  agentWorkflow() {
    return defineWorkflow({
      name: erpAgentWorkflow,
      version: '1',
      inputSchema: agentWorkflowInput,
      events: { [erpReviewDecision]: { payloadSchema: workflowInput, requireActor: true } },
      run: async (step, { reviewId, prompt }): Promise<ReviewOutcome> => {
        await step.agent('prepare-review', erpPlanningAgent, { input: prompt });
        const row = this.load(reviewId);
        if (!this.agentReview(reviewId)?.consulted) throw new Error('The agent did not consult the ERP.');
        if (row.status === 'empty') return { status: 'empty', assignments: [] };
        if (!row.spec) throw new Error('The agent did not generate a valid review.');
        const outcome = await this.waitForDecision(step, reviewId);
        if (outcome.status !== 'confirmed' || outcome.permissionDenied) return outcome;
        try {
          const { output } = await step.agent<string, string>('verify-result', erpVerificationAgent, {
            input: 'Consulta el ERP y resume el resultado de la revisión aprobada.',
          });
          if (this.agentReview(reviewId)?.resultRead && typeof output === 'string' && output.trim()) {
            return { ...outcome, verification: { status: 'verified', summary: output.trim() } };
          }
        } catch {
          // The approved changes are already persisted in the ERP.
        }
        return { ...outcome, verification: { status: 'unavailable' } };
      },
    });
  }

  agentTools(model: ModelGateway) {
    return [
      defineTool({
        name: erpListPendingTool,
        description: 'List pending orders and eligible assignees for the active ERP review.',
        inputSchema: noArguments,
        execute: (_, { context }) => {
          const { id } = this.agentScope(context);
          const { today, ...prepare } = this.preparation(id);
          const proposals = this.erp.proposals(id, prepare, today);
          this.db.run('UPDATE erp_agent_reviews SET consulted = 1 WHERE review_id = ?', [id]);
          return { prepare, proposals };
        },
      }),
      defineTool({
        name: erpCreateReviewTool,
        description: 'Generate the review form using Unfol. The form waits for a human decision.',
        inputSchema: z.strictObject({ prompt }),
        execute: async ({ prompt }, { context, signal }) => {
          const { id, status, spec } = this.agentScope(context);
          if (spec) return { status: 'awaiting_approval' };
          if (status !== 'pending' || !this.agentReview(id)?.consulted) {
            throw new Error('Read the pending orders before generating a review.');
          }
          const { createGenerator } = await loadUnfolGenerator<GenerateRequest>(this.directory);
          const generate = createGenerator((request) => completeUnfolJson(model, [
            'Return an Unfol 1.0 JSON UI spec with the exact bindings, state, events and Spanish button labels shown below.',
            'Keep state.selections empty. Proposals are injected at runtime. Never inline order or assignee data.',
            JSON.stringify(simulatedReviewSpec),
          ].join('\n'), request, signal));
          const result = await generate({ prompt, schemaVersion: '1.0', catalog: reviewCatalog, dataShape: reviewDataShape });
          if (!result.ok || !hasEmptyReviewState(result.spec)) throw new Error('The Generator returned an invalid review.');
          this.db.run('UPDATE erp_reviews SET spec = ?, generations = 1 WHERE id = ? AND spec IS NULL', [
            JSON.stringify(result.spec), id,
          ]);
          return { status: 'awaiting_approval' };
        },
      }),
      defineTool({
        name: erpGetAssignmentsTool,
        description: 'Read effective assignments and results from the ERP after human approval.',
        inputSchema: noArguments,
        execute: (_, { context }) => {
          const { id, status } = this.agentScope(context);
          if (status !== 'confirmed') throw new Error('The review has not been approved.');
          const { orders, requests } = this.erp.snapshot(id);
          this.db.run('UPDATE erp_agent_reviews SET result_read = 1 WHERE review_id = ?', [id]);
          return {
            orders: orders.map(({ orderId, assigneeId }) => ({ orderId, assigneeId })),
            results: requests.map(({ result: { orderId, status } }) => ({ orderId, status })),
          };
        },
      }),
    ];
  }

  private async waitForDecision(step: WorkflowStep, reviewId: string) {
    const decision = await step.waitForEvent<{ reviewId: string }>('await-decision', erpReviewDecision);
    if (decision.payload?.reviewId !== reviewId) throw new Error('Decision belongs to a different review.');
    const { outcome } = await step.parallel('apply-decision', {
      outcome: async () => this.applyDecision(reviewId),
    });
    return outcome;
  }

  private agentScope(context?: ExecutionContext) {
    const id = context?.attributes?.erpReviewId;
    const tenant = context?.attributes?.tenantId;
    const actor = context?.identity?.actor?.id;
    if (typeof id !== 'string' || typeof tenant !== 'string' || !actor || !this.agentReview(id)) {
      throw new Error('Missing ERP review context.');
    }
    return this.load(id, JSON.stringify([tenant, actor]));
  }

  private agentReview(id: string) {
    return this.db.query<AgentReviewRow, [string]>(`
      SELECT model, consulted, result_read AS resultRead FROM erp_agent_reviews WHERE review_id = ?
    `).get(id);
  }

  async create(fevex: Fevex, input: unknown, authorization?: string) {
    const { context, owner } = this.identity(authorization);
    const body = createInput.safeParse(input);
    if (!body.success) throw new BadRequestException('La configuración de la revisión es inválida.');
    if (body.data.mode === 'openai' && !this.openai) {
      throw new ServiceUnavailableException('OpenAI no está configurado en el Playground.');
    }
    return this.openReview(fevex, { context, owner }, body.data);
  }

  listTools(authorization?: string): ErpTool[] {
    const { tenant } = this.identity(authorization);
    return this.db.query<Omit<SavedToolRow, 'spec'>, [string]>(
      'SELECT id, name, version, definition FROM erp_saved_tools WHERE tenant = ? ORDER BY name',
    ).all(tenant).map(summarizeTool);
  }

  async saveAsTool(fevex: Fevex, reviewId: string, input: unknown, authorization?: string) {
    const { owner, tenant } = this.identity(authorization);
    const body = saveToolInput.safeParse(input);
    if (!body.success) throw new BadRequestException('Revisa el filtro, la regla y el nombre de hasta 80 caracteres.');
    const source = this.load(reviewId, owner);
    const run = await fevex.getRun<ReviewOutcome>(source.runId);
    if (source.status !== 'confirmed' || !source.spec || run?.status !== 'completed' || run.output?.status !== 'confirmed' || run.output.permissionDenied) {
      throw new ConflictException('Confirma la revisión y espera el resultado del ERP antes de guardar la herramienta.');
    }
    const { scope, rule } = this.preparation(source.id);
    const confirmed = body.data.prepare;
    if (confirmed && (confirmed.scope !== scope || confirmed.rule !== rule)) {
      throw new ConflictException('El filtro o la regla no coincide con la revisión. Recarga y verifica qué se guardará.');
    }
    const tool = {
      id: crypto.randomUUID(), name: body.data.name, version: 1,
      definition: { ...erpToolDefinition, prepare: { scope, rule } },
    };
    const inserted = this.db.run(`
      INSERT INTO erp_saved_tools (id, tenant, name, version, definition, spec)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(tenant, name) DO NOTHING
    `, [tool.id, tenant, tool.name, tool.version, JSON.stringify(tool.definition), source.spec]);
    if (inserted.changes !== 1) throw new ConflictException('Ya existe una herramienta con ese nombre.');
    return tool;
  }

  runTool(fevex: Fevex, id: string, input: unknown, authorization?: string) {
    const identity = this.identity(authorization);
    const body = runToolInput.safeParse(input);
    if (!body.success) throw new BadRequestException('La configuración de la ejecución es inválida.');
    const tool = this.db.query<SavedToolRow, [string, string]>(
      'SELECT id, name, version, definition, spec FROM erp_saved_tools WHERE id = ? AND tenant = ?',
    ).get(id, identity.tenant);
    if (!tool) throw new NotFoundException('No se encontró la herramienta.');
    const prepare = prepareInput.parse(summarizeTool(tool).definition.prepare);
    return this.openReview(fevex, identity, { empty: false, loseResponse: body.data.loseResponse, prepare }, tool);
  }

  retryConflicts(fevex: Fevex, id: string, authorization?: string) {
    const identity = this.identity(authorization);
    const source = this.load(id, identity.owner);
    this.requireReassignment(identity.owner);
    const existing = this.retries.get(id);
    if (existing) return existing;
    const retry = this.openConflictReview(fevex, source, identity.context).finally(() => this.retries.delete(id));
    this.retries.set(id, retry);
    return retry;
  }

  private async openConflictReview(fevex: Fevex, source: ReviewRow, context: ExecutionContext) {
    const existing = this.db.query<{ id: string }, [string]>(
      'SELECT review_id AS id FROM erp_review_retries WHERE source_id = ?',
    ).get(source.id);
    if (existing) {
      const row = this.load(existing.id, source.owner);
      return row.runId ? this.snapshot(fevex, row) : this.startReview(fevex, row, context);
    }
    const run = await fevex.getRun<ReviewOutcome>(source.runId);
    const conflicts = run?.output?.assignments.filter(({ status }) => status === 'conflict') ?? [];
    if (run?.status !== 'completed' || !source.spec || !conflicts.length) {
      throw new ConflictException('Esta revisión no tiene pedidos en conflicto para volver a revisar.');
    }
    const scope = this.conflictRetry(source.id)?.scope ?? source.id;
    const ids = new Set(conflicts.map(({ orderId }) => orderId));
    const preparation = this.preparation(source.id);
    const proposals = this.erp.proposals(scope, preparation, preparation.today, ids);
    const tool = this.reviewTool(source.id);
    const id = crypto.randomUUID();
    this.storeReview(id, source.owner, proposals, source.spec, 0, Boolean(source.loseResponse), {
      tool, preparation, retry: { sourceId: source.id, scope },
    });
    return this.startReview(fevex, this.load(id, source.owner), context);
  }

  private async openReview(
    fevex: Fevex, { context, owner }: { context: ExecutionContext; owner: string },
    options: { empty: boolean; loseResponse: boolean; prepare: ErpPreparation; mode?: 'simulated' | 'openai'; prompt?: string },
    tool?: SavedToolRow,
  ) {
    const id = crypto.randomUUID();
    const live = options.mode === 'openai';
    const today = erpToday();
    const proposals = this.erp.preparePending(id, options.empty, Boolean(tool), options.prepare, today);
    let spec = tool?.spec ?? null;
    let generations = 0;
    if (proposals.length && !tool && !live) {
      const { createGenerator } = await loadUnfolGenerator<GenerateRequest>(this.directory);
      const generate = createGenerator(async () => simulatedReviewSpec);
      const result = await generate({
        prompt: 'Muestra los pedidos pendientes y permite confirmar o descartar la revisión de responsables.',
        schemaVersion: '1.0', catalog: reviewCatalog, dataShape: reviewDataShape,
      });
      if (!result.ok || !hasEmptyReviewState(result.spec)) throw new Error('The simulated Generator returned an invalid review.');
      spec = JSON.stringify(result.spec);
      generations = 1;
    }
    this.storeReview(id, owner, proposals, spec, generations, options.loseResponse, {
      tool, preparation: { ...options.prepare, today }, model: live ? this.openai?.metadata?.model ?? 'openai' : undefined,
    });
    return this.startReview(fevex, this.load(id, owner), context, live ? options.prompt ?? defaultPrompt : undefined);
  }

  private storeReview(
    id: string, owner: string, proposals: Proposal[], spec: string | null, generations: number, loseResponse: boolean,
    { tool, model, retry, preparation }: {
      tool?: Pick<ErpTool, 'id' | 'version'>; model?: string; retry?: ConflictRetry; preparation: ReviewPreparation;
    },
  ) {
    const selections = proposals.map(({ orderId, proposedAssigneeId, expectedVersion }) => ({
      orderId, assigneeId: proposedAssigneeId, expectedVersion,
    }));
    this.db.transaction(() => {
      this.db.run('INSERT INTO erp_reviews VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)', [
        id, owner, '', proposals.length ? 'pending' : 'empty', JSON.stringify(proposals), JSON.stringify(selections),
        spec, generations, loseResponse ? 1 : 0,
      ]);
      const { scope, rule, today } = preparation;
      this.db.run('INSERT INTO erp_review_preparation VALUES (?, ?, ?, ?)', [id, scope, rule, today]);
      if (model) this.db.run('INSERT INTO erp_agent_reviews (review_id, model) VALUES (?, ?)', [id, model]);
      if (tool) this.db.run('INSERT INTO erp_tool_executions VALUES (?, ?, ?)', [id, tool.id, tool.version]);
      if (retry) this.db.run('INSERT INTO erp_review_retries VALUES (?, ?, ?)', [id, retry.sourceId, retry.scope]);
    }).immediate();
  }

  private async startReview(fevex: Fevex, row: ReviewRow, context: ExecutionContext, agentPrompt?: string) {
    const run = agentPrompt
      ? await fevex.startWorkflow(erpAgentWorkflow, {
        input: { reviewId: row.id, prompt: agentPrompt },
        context: { ...context, attributes: { ...context.attributes, erpReviewId: row.id } },
      })
      : await fevex.startWorkflow(erpReviewWorkflow, { input: { reviewId: row.id }, context });
    this.db.run('UPDATE erp_reviews SET run_id = ? WHERE id = ?', [run.id, row.id]);
    if (!agentPrompt) await fevex.waitForRun(run.id);
    return this.snapshot(fevex, this.load(row.id, row.owner));
  }

  private requireReassignment(owner: string) {
    if (!this.erp.canReassign(owner)) {
      throw new ForbiddenException('Tu permiso para reasignar pedidos ya no está vigente. El borrador sigue guardado.');
    }
  }

  get(fevex: Fevex, id: string, authorization?: string) {
    return this.snapshot(fevex, this.load(id, this.identity(authorization).owner));
  }

  save(fevex: Fevex, id: string, input: unknown, authorization?: string) {
    const { owner } = this.identity(authorization);
    const body = draftInput.safeParse(input);
    if (!body.success) throw new BadRequestException('El borrador contiene datos inválidos.');
    const next = this.db.transaction(() => {
      const row = this.load(id, owner);
      if (row.status !== 'pending' || !row.spec || row.revision !== body.data.revision) {
        throw new ConflictException('La revisión cambió. Recarga para ver el borrador guardado.');
      }
      const proposals = JSON.parse(row.proposals) as Proposal[];
      const byOrder = new Map(body.data.selections.map((item) => [item.orderId, item]));
      if (proposals.length !== body.data.selections.length || !proposals.every((proposal) => {
        const item = byOrder.get(proposal.orderId);
        return !!item && item.expectedVersion === proposal.expectedVersion && proposal.eligibleAssigneeIds.includes(item.assigneeId);
      })) throw new BadRequestException('Selecciona un responsable elegible por cada pedido.');
      const selections = JSON.stringify(proposals.map(({ orderId }) => byOrder.get(orderId)));
      this.db.run('UPDATE erp_reviews SET selections = ?, revision = revision + 1 WHERE id = ?', [selections, id]);
      return this.load(id, owner);
    }).immediate();
    return this.snapshot(fevex, next);
  }

  async decide(fevex: Fevex, id: string, input: unknown, authorization?: string) {
    const { context, owner } = this.identity(authorization);
    const body = decisionInput.safeParse(input);
    if (!body.success) throw new BadRequestException('La decisión es inválida.');
    const review = this.load(id, owner);
    const run = review.status === 'pending' ? await fevex.getRun(review.runId) : undefined;
    const row = this.db.transaction(() => {
      const current = this.load(id, owner);
      if (current.status !== 'pending') return current;
      if (!current.spec || run?.status !== 'paused') {
        throw new ConflictException('Espera a que la revisión esté lista antes de decidir.');
      }
      if (current.revision !== body.data.revision
        || (body.data.status === 'confirmed' && JSON.stringify(body.data.selections) !== current.selections)) {
        throw new ConflictException('El borrador cambió. Recarga antes de confirmar.');
      }
      if (body.data.status === 'confirmed') this.requireReassignment(owner);
      this.db.run('UPDATE erp_reviews SET status = ?, revision = revision + 1 WHERE id = ?', [body.data.status, id]);
      return this.load(id, owner);
    }).immediate();
    if (row.status === 'empty') return this.snapshot(fevex, row);
    const existing = this.deliveries.get(id);
    if (existing) return existing;
    const delivery = this.deliver(fevex, row, context).finally(() => this.deliveries.delete(id));
    this.deliveries.set(id, delivery);
    return delivery;
  }

  private async deliver(fevex: Fevex, row: ReviewRow, context: ExecutionContext) {
    const run = await fevex.getRun(row.runId);
    if (run?.status === 'paused') {
      await fevex.resumeRun(row.runId, {
        type: 'event', eventName: erpReviewDecision, payload: { reviewId: row.id }, actor: context.identity?.actor,
      });
    }
    if (run?.status === 'paused' || run?.status === 'running') {
      try {
        await fevex.waitForRun(row.runId, { timeoutMs: 5000 });
      } catch (error) {
        if (!(error instanceof FevexRunError) || error.code !== 'RUN_WAIT_TIMEOUT') throw error;
      }
    }
    const final = await fevex.getRun<ReviewOutcome>(row.runId);
    if (final?.output?.permissionDenied) {
      // The ERP kept the assignments that were already committed. Reopen the
      // review so the operator can confirm the remaining orders after the
      // permission is restored; the ERP deduplicates the replayed requests.
      const reset = this.db.run(
        "UPDATE erp_reviews SET status = 'pending', revision = revision + 1 WHERE id = ? AND status = 'confirmed'",
        [row.id],
      );
      if (reset.changes === 1) return this.startReview(fevex, this.load(row.id, row.owner), context);
    }
    return this.snapshot(fevex, row);
  }

  private applyDecision(id: string): ReviewOutcome {
    const row = this.load(id);
    if (row.status === 'dismissed') return { status: 'dismissed', assignments: [] };
    if (row.status !== 'confirmed') throw new Error('No assignment can be applied before approval.');
    const selections = JSON.parse(row.selections) as Selection[];
    const scope = this.conflictRetry(id)?.scope ?? id;
    const assignments: ReviewOutcome['assignments'] = [];
    for (const item of selections) {
      const key = `${id}:${item.orderId}`;
      try {
        try {
          assignments.push(this.erp.assign(scope, key, row.owner, item, Boolean(row.loseResponse)));
        } catch (error) {
          if (!(error instanceof ErpResponseLost)) throw error;
          assignments.push(this.erp.assign(scope, key, row.owner, item, Boolean(row.loseResponse)));
        }
      } catch (error) {
        if (!(error instanceof ErpPermissionDenied)) throw error;
        return { status: 'confirmed', assignments, permissionDenied: true };
      }
    }
    return { status: 'confirmed', assignments };
  }

  private identity(authorization?: string) {
    const context = resolveDemoContext(authorization, demoAuthEnabled());
    const actor = context?.identity?.actor?.id;
    const tenant = context?.attributes?.tenantId;
    if (!context || !actor || typeof tenant !== 'string') throw new UnauthorizedException();
    return { context, tenant, owner: JSON.stringify([tenant, actor]) };
  }

  private load(id: string, owner?: string) {
    const row = this.db.query<ReviewRow, [string]>(`
      SELECT id, owner, run_id AS runId, status, revision, proposals, selections, spec, generations, lose_response AS loseResponse
      FROM erp_reviews WHERE id = ?
    `).get(id);
    if (!row || (owner !== undefined && owner !== row.owner)) throw new NotFoundException('No se encontró la revisión.');
    return row;
  }

  private preparation(id: string): ReviewPreparation {
    return this.db.query<ReviewPreparation, [string]>(
      'SELECT scope, rule, today FROM erp_review_preparation WHERE review_id = ?',
    ).get(id) ?? { ...defaultErpPreparation, today: erpToday() };
  }

  private conflictRetry(id: string) {
    return this.db.query<ConflictRetry, [string]>(
      'SELECT source_id AS sourceId, scope FROM erp_review_retries WHERE review_id = ?',
    ).get(id);
  }

  private reviewTool(id: string) {
    return this.db.query<NonNullable<ErpReview['tool']>, [string]>(`
      SELECT tools.id, tools.name, executions.tool_version AS version
      FROM erp_tool_executions executions JOIN erp_saved_tools tools ON tools.id = executions.tool_id
      WHERE executions.review_id = ?
    `).get(id) ?? undefined;
  }

  private async snapshot(fevex: Fevex, row: ReviewRow): Promise<ErpReview> {
    const run = await fevex.getRun<ReviewOutcome>(row.runId);
    const agent = this.agentReview(row.id);
    if (agent) row = this.load(row.id, row.owner);
    const tool = this.reviewTool(row.id);
    const retry = this.conflictRetry(row.id);
    const { scope, rule } = this.preparation(row.id);
    return {
      ...(agent ? { agent: { provider: 'openai', model: agent.model, consulted: Boolean(agent.consulted) } } : {}),
      id: row.id, runId: row.runId, prepare: { scope, rule }, ...(tool ? { tool } : {}), ...(retry ? { retryOf: retry.sourceId } : {}), status: row.status, revision: row.revision,
      proposals: JSON.parse(row.proposals) as Proposal[], selections: JSON.parse(row.selections) as Selection[],
      spec: row.spec === null ? null : JSON.parse(row.spec), generations: row.generations,
      runStatus: run?.status ?? 'unknown', outcome: run?.output, erp: this.erp.snapshot(retry?.scope ?? row.id, row.id),
    };
  }
}

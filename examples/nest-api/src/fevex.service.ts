import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createResearchConnections, createResearchFixtures } from '../../research/agent';
import { evaluateResearch } from '../../research/evaluation';
import { createDeepSeek } from '@fevex/deepseek';
import { createOpenAI } from '@fevex/openai';
import {
  createFevex,
  createLocalSandbox,
  type Fevex,
  type ModelGateway,
  type ReasoningEffort,
  type RunId,
  type RunRecord,
  type Sandbox,
} from '@fevex/core';
import {
  createFevexHttpHandler,
  FEVEX_HTTP_PROTOCOL_VERSION,
  FEVEX_HTTP_PROTOCOL_VERSION_HEADER,
  type FevexHttpHandler,
} from '@fevex/core/http';
import {
  DemoAuthorization,
  demoAuthEnabled,
  resolveDemoContext,
} from './authorization';
import {
  mockPreviewFrameSource,
  realPreviewFrameSource,
  type PreviewFrameSource,
} from './preview.frame-source';
import { CatalogedArtifactStore, FileSystemArtifactStore } from '@fevex/core/artifacts';
import { createSQLiteArtifactCatalog, createSQLiteRunStore } from '@fevex/sqlite';
import { createViewTool, UnfolChat, unfolAgent, unfolAgentCatalog } from './unfol';
import { composeDataViewTool, createCodexDataViewModel, dataViewsAgent, dataViewsCatalogEntry, queryDataView } from './unfol-views';
import { UnfolFixture } from './unfol.fixture';
import { ErpReviews } from './erp-review';
import { erpAgents } from './erp-agents';
import { inventoryModelAgent, casaNopalWorkflow, casaNopalWorkflowCatalog } from './casa-nopal';
import { erpAgentWorkflow, erpPlanningAgent, erpReviewWorkflow, erpVerificationAgent } from '../../unfol/erp-review';
import {
  agentCatalog,
  agents,
  connections,
  contextProviders,
  memoryStore,
  tools,
  workflowCatalog,
  workflows,
} from './agents.config';

const internalErpRuns = new Set([erpReviewWorkflow, erpAgentWorkflow, erpPlanningAgent, erpVerificationAgent]);

@Injectable()
export class FevexService {
  private readonly logger = new Logger(FevexService.name);
  private readonly fevex: Fevex;
  private readonly models: Record<string, ModelGateway>;
  // ponytail: single-process eval gate; use a queue if this demo becomes multi-user.
  private evaluationRunning = false;
  private readonly researchDocumentsPath = process.env.FEVEX_RESEARCH_DOCS_PATH
    ?? resolve(process.cwd(), '../../apps/web/src/content/docs/docs');
  private readonly modelCatalog: Array<{
    id: string;
    provider?: string;
    model?: string;
    efforts: ReasoningEffort[];
  }>;
  readonly http: FevexHttpHandler;
  readonly authorization = new DemoAuthorization(
    process.env.FEVEX_OWNERS_PATH ?? '.fevex/owners.json',
  );
  readonly previewFrameSource: PreviewFrameSource;

  readonly unfolDirectory = process.env.FEVEX_UNFOL_DIR;
  readonly casaNopalBundle = this.unfolDirectory && resolve(this.unfolDirectory, 'casa-nopal.mjs');
  private readonly casaNopalEnabled = this.unfolDirectory && this.casaNopalBundle
    && existsSync(this.casaNopalBundle) && existsSync(resolve(this.unfolDirectory, 'casa-nopal-catalog.json'));
  private readonly unfol?: UnfolChat;
  private readonly erpReviews?: ErpReviews;

  constructor() {
    const fixture = this.unfolDirectory && process.env.FEVEX_UNFOL_TEST === '1' ? new UnfolFixture() : undefined;
    const configured: ReturnType<typeof createModels> = fixture ? {
      models: { default: fixture.agent(), openai: fixture.erpModel() },
      catalog: [
        { id: 'default', provider: undefined, model: 'fixture', efforts: ['provider-default'] },
        { id: 'openai', provider: 'openai', model: 'erp-fixture', efforts: ['provider-default'] },
      ],
    } : createModels(this.unfolDirectory);
    this.models = configured.models;
    this.modelCatalog = configured.catalog;
    const sandbox: Sandbox = createLocalSandbox({
      rootDir: process.cwd(),
      commands: [process.execPath],
      defaultTimeoutMs: 1_000,
      maxOutputBytes: 2_048,
    });
    this.previewFrameSource =
      process.env.FEVEX_BROWSER_PREVIEW === 'real'
        ? realPreviewFrameSource({
            sandbox,
            expectedVersion: process.env.FEVEX_BROWSER_VERSION ?? '0.0.0',
            network: { allow: ['*'] },
          })
        : mockPreviewFrameSource();
    const docsUrl = process.env.RESEARCH_MCP_URL;
    const accountsUrl = process.env.RESEARCH_API_URL;
    if (Boolean(docsUrl) !== Boolean(accountsUrl)) throw new Error('Set both RESEARCH_MCP_URL and RESEARCH_API_URL');
    const researchConnections = docsUrl && accountsUrl
      ? createResearchConnections({ docsUrl, accountsUrl,
          docsHeaders: process.env.RESEARCH_DOCS_TOKEN ? { authorization: `Bearer ${process.env.RESEARCH_DOCS_TOKEN}` } : undefined,
          accountsHeaders: process.env.RESEARCH_API_TOKEN ? { authorization: `Bearer ${process.env.RESEARCH_API_TOKEN}` } : undefined,
        })
      : createResearchFixtures(this.researchDocumentsPath);
    const artifactCatalog = this.unfolDirectory ? createSQLiteArtifactCatalog({
      filename: process.env.FEVEX_UNFOL_ARTIFACT_CATALOG ?? '.fevex/artifact-catalog.sqlite',
    }) : undefined;
    const artifacts = artifactCatalog && new CatalogedArtifactStore({
      store: new FileSystemArtifactStore({ rootDir: process.env.FEVEX_UNFOL_ARTIFACTS ?? '.fevex/artifacts' }),
      catalog: artifactCatalog,
    });
    const createView = this.unfolDirectory
      ? createViewTool(this.unfolDirectory, fixture?.generator() ?? configured.models.default, fixture)
      : undefined;
    const composeView = this.unfolDirectory && artifactCatalog
      ? composeDataViewTool(this.unfolDirectory, fixture?.collectionGenerator() ?? configured.models.default, artifactCatalog,
        async runId => (await this.fevex.getRun(runId))?.sessionId)
      : undefined;
    if (createView) {
      this.unfol = new UnfolChat(process.env.FEVEX_UNFOL_CHAT_DB ?? '.fevex/unfol-chat.sqlite', this.authorization, fixture);
    }
    if (this.unfolDirectory) {
      this.erpReviews = new ErpReviews(
        this.unfolDirectory,
        process.env.FEVEX_UNFOL_REVIEWS_DB ?? '.fevex/erp-reviews.sqlite',
        process.env.FEVEX_UNFOL_ERP_DB ?? '.fevex/mock-erp.sqlite',
        configured.models.openai,
      );
    }
    const openai = configured.models.openai;
    const agentReview = openai && this.erpReviews;
    const casaNopalModelAgent = inventoryModelAgent(Boolean(configured.models.codex));
    this.fevex = createFevex({
      models: configured.models,
      agents: [
        ...agents,
        ...(createView ? [unfolAgent] : []),
        ...(composeView ? [dataViewsAgent] : []),
        ...(agentReview ? erpAgents : []),
        ...(this.casaNopalEnabled ? [casaNopalModelAgent] : []),
      ],
      workflows: [
        ...workflows,
        ...(this.erpReviews ? [this.erpReviews.workflow()] : []),
        ...(agentReview ? [agentReview.agentWorkflow()] : []),
        ...(this.casaNopalEnabled ? [casaNopalWorkflow(this.unfolDirectory!)] : []),
      ],
      tools: [...tools, ...(createView ? [createView] : []), ...(composeView ? [composeView] : []), ...(agentReview ? agentReview.agentTools(openai) : [])],
      artifacts,
      connections: [...connections, ...researchConnections],
      contextProviders,
      memoryStore,
      sandbox,
      runStore: createSQLiteRunStore({
        filename: process.env.FEVEX_DB_PATH ?? '.fevex/demo.sqlite',
      }),
      admission: {
        maxActiveRuns: envPositiveInteger('FEVEX_MAX_ACTIVE_RUNS', 8),
        maxActiveRunsPerTenant: envPositiveInteger('FEVEX_MAX_ACTIVE_RUNS_PER_TENANT', 4),
      },
      limits: {
        maxEventsPerRun: envPositiveInteger('FEVEX_MAX_EVENTS_PER_RUN', 10_000),
      },
    });
    const handler = createFevexHttpHandler({
      fevex: this.fevex,
      maxConnections: envPositiveInteger('FEVEX_MAX_CONNECTIONS', 64),
      authorize: (access) =>
        !(access.action === 'start' && (internalErpRuns.has(access.name) || access.name === casaNopalModelAgent.name))
        && this.authorization.authorize(access),
      artifacts,
      artifactCatalog,
      authorizeArtifact: async (access) => {
        if (access.action !== 'read' || !artifactCatalog) return false;
        if (access.kind === 'artifacts') {
          return this.authorization.authorize({ action: 'read', runId: access.runId, context: access.context });
        }
        const tenantId = access.context?.attributes?.tenantId;
        if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(access.artifactId)) return false;
        const record = await artifactCatalog.get(access.artifactId, { tenantId });
        return !!record?.runId
          && this.authorization.authorize({ action: 'read', runId: record.runId, context: access.context });
      },
      onRunStarted: (run, context, input) => {
        this.authorization.claim(run, context);
        this.unfol?.recordTurn(run, input);
      },
      onError: (error, problem) => {
        this.logger.error(
          `${problem.code} ${problem.instance}: ${errorMessage(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      },
    });
    this.http = createDemoHttpHandler(handler);
  }

  listAgents() {
    return (this.unfol ? [...agentCatalog, dataViewsCatalogEntry, unfolAgentCatalog] : agentCatalog).map(({ name, label, description, instructions, examples }) => ({
      name,
      label,
      description,
      instructions,
      examples,
    }));
  }

  unfolHistory(sessionId: string, authorization?: string) {
    return this.requireUnfol().history(this.fevex, sessionId, authorization);
  }

  casaNopalHistory(sessionId: string, authorization?: string) {
    if (!this.casaNopalEnabled) throw new NotFoundException();
    return this.requireUnfol().casaNopalHistory(this.fevex, sessionId, authorization);
  }

  unfolSales(sessionId: string, month: unknown, authorization?: string) {
    return this.requireUnfol().sales(sessionId, month, authorization);
  }

  queryUnfolData(sessionId: string, body: unknown, authorization?: string) {
    this.requireUnfol().authorizeDataView(sessionId, authorization);
    return queryDataView(this.unfolDirectory!, body);
  }

  saveUnfolMonth(sessionId: string, runId: string, toolCallId: string, body: unknown, authorization?: string) {
    return this.requireUnfol().saveMonth(this.fevex, sessionId, runId, toolCallId, body, authorization);
  }

  createErpReview(body: unknown, authorization?: string) {
    return this.requireErpReviews().create(this.fevex, body, authorization);
  }

  getErpReview(id: string, authorization?: string) {
    return this.requireErpReviews().get(this.fevex, id, authorization);
  }

  saveErpReview(id: string, body: unknown, authorization?: string) {
    return this.requireErpReviews().save(this.fevex, id, body, authorization);
  }

  decideErpReview(id: string, body: unknown, authorization?: string) {
    return this.requireErpReviews().decide(this.fevex, id, body, authorization);
  }

  retryErpConflicts(id: string, authorization?: string) {
    return this.requireErpReviews().retryConflicts(this.fevex, id, authorization);
  }

  listErpTools(authorization?: string) {
    return this.requireErpReviews().listTools(authorization);
  }

  saveErpTool(reviewId: string, body: unknown, authorization?: string) {
    return this.requireErpReviews().saveAsTool(this.fevex, reviewId, body, authorization);
  }

  runErpTool(toolId: string, body: unknown, authorization?: string) {
    return this.requireErpReviews().runTool(this.fevex, toolId, body, authorization);
  }

  private requireErpReviews() {
    if (!this.erpReviews) throw new NotFoundException();
    return this.erpReviews;
  }

  unfolFixture() {
    const fixture = this.requireUnfol().fixture;
    if (!fixture) throw new NotFoundException();
    return fixture;
  }

  private requireUnfol() {
    if (!this.unfol) throw new NotFoundException();
    return this.unfol;
  }

  listWorkflows() {
    const catalog = this.casaNopalEnabled ? [...workflowCatalog, casaNopalWorkflowCatalog] : workflowCatalog;
    return catalog.map(({ name, label, description, instructions, examples }) => ({
      name,
      label,
      description,
      instructions,
      examples,
    }));
  }

  listModels() {
    return this.modelCatalog;
  }

  /** Gateways registered for this runtime, including the default alias. */
  modelGateways(): Record<string, ModelGateway> {
    return { ...this.models };
  }

  async evaluateResearch(modelId: string, signal: AbortSignal) {
    if (!this.modelCatalog.some(({ id }) => id === modelId)) throw new BadRequestException('Unknown model');
    if (this.evaluationRunning) throw new ConflictException('An evaluation is already running');
    this.evaluationRunning = true;
    try {
      return await evaluateResearch(this.models[modelId]!, this.researchDocumentsPath, signal);
    } finally { this.evaluationRunning = false; }
  }

  getRun(runId: RunId): Promise<RunRecord | undefined> {
    return this.fevex.getRun(runId);
  }
}

function unauthorized(request: Request): Response {
  return new Response(JSON.stringify({
    type: 'urn:fevex:problem:unauthorized',
    title: 'Unauthorized',
    status: 401,
    code: 'UNAUTHORIZED',
    instance: new URL(request.url).pathname,
  }), {
    status: 401,
    headers: {
      'content-type': 'application/problem+json',
      'www-authenticate': 'Bearer',
      [FEVEX_HTTP_PROTOCOL_VERSION_HEADER]: FEVEX_HTTP_PROTOCOL_VERSION,
    },
  });
}

export function createDemoHttpHandler(
  handler: FevexHttpHandler,
  demoAuth: () => boolean = demoAuthEnabled,
): FevexHttpHandler {
  return async (request, handlerContext) => {
    const context = handlerContext?.context
      ?? resolveDemoContext(request.headers.get('authorization'), demoAuth());
    if (!context) return unauthorized(request);
    return handler(request, { context });
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function envPositiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function createModels(unfolDirectory?: string) {
  const provider = process.env.FEVEX_PROVIDER ?? 'deepseek';
  const model = process.env.FEVEX_MODEL;
  const models: Record<string, ModelGateway> = {};

  if (process.env.DEEPSEEK_API_KEY) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    models.deepseek = createDeepSeek({ apiKey, schemaPolicy: 'best-effort' })(
      process.env.DEEPSEEK_MODEL ?? (provider === 'deepseek' ? model : undefined) ?? 'deepseek-v4-flash',
    );
  }

  if (process.env.OPENAI_API_KEY) {
    const apiKey = process.env.OPENAI_API_KEY;
    models.openai = createOpenAI({
      apiKey,
      organization: process.env.OPENAI_ORG_ID,
      project: process.env.OPENAI_PROJECT_ID,
      schemaPolicy: 'best-effort'
    })(process.env.OPENAI_MODEL ?? (provider === 'openai' ? model : undefined) ?? 'gpt-5.6');
  }

  if (provider === 'codex') {
    if (!unfolDirectory) throw new Error('Set FEVEX_UNFOL_DIR to use Codex CLI for Crear vistas.');
    models.codex = createCodexDataViewModel(unfolDirectory);
  }
  const defaultModel = models[provider];
  if (!defaultModel) {
    throw new Error(
      `Set ${provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY'} to run the example.`,
    );
  }
  const gateways: Record<string, ModelGateway> & { default: ModelGateway } = { default: defaultModel, ...models };
  return {
    models: gateways,
    catalog: Object.entries(models).map(([id, gateway]) => ({
      id,
      provider: gateway.metadata?.provider,
      model: gateway.metadata?.model,
      efforts: reasoningEfforts(gateway.metadata?.provider),
    })),
  };
}

function reasoningEfforts(provider: string | undefined): ReasoningEffort[] {
  if (provider === 'codex') return ['provider-default'];
  return provider === 'deepseek'
    ? ['provider-default', 'none', 'low', 'high', 'xhigh', 'max']
    : ['provider-default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
}

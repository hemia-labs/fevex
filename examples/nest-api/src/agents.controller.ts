import { once } from 'node:events';
import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  All, BadRequestException, Body, Controller, Get, Header, Headers as RequestHeaders, NotFoundException,
  Param, Patch, Post, Query, Req, Res, StreamableFile,
} from '@nestjs/common';
import { FevexService } from './fevex.service';

@Controller()
export class AgentsController {
  constructor(private readonly fevex: FevexService) {}

  @Get()
  status() {
    return { name: 'nest-api', status: 'ok' };
  }

  @Get('agents')
  listAgents() {
    return this.fevex.listAgents();
  }

  @Get('workflows')
  listWorkflows() {
    return this.fevex.listWorkflows();
  }

  @Get('models')
  listModels() {
    return this.fevex.listModels();
  }

  @Post('research/evaluations')
  async evaluateResearch(@Body() body: unknown, @Res() res: any) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some((key) => key !== 'model')
      || typeof (body as { model?: unknown }).model !== 'string') {
      throw new BadRequestException('Provide a model ID');
    }
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(new Error('Client disconnected')); };
    res.on('close', abort);
    try {
      const report = await this.fevex.evaluateResearch((body as { model: string }).model,
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]));
      if (!res.destroyed) res.json(report);
    } finally { res.off('close', abort); }
  }

  @Get('unfol/runtime.mjs')
  unfolRuntime() {
    const directory = this.fevex.unfolDirectory;
    if (!directory) throw new NotFoundException();
    const path = resolve(directory, 'runtime.mjs');
    if (!existsSync(path)) throw new NotFoundException();
    return new StreamableFile(createReadStream(path), { type: 'text/javascript; charset=utf-8' });
  }

  @Get('unfol/casa-nopal.mjs')
  casaNopalRuntime() {
    const path = this.fevex.casaNopalBundle;
    if (!path || !existsSync(path)) throw new NotFoundException();
    return new StreamableFile(createReadStream(path), { type: 'text/javascript; charset=utf-8' });
  }

  @Get('unfol/casa-nopal/chat/:sessionId')
  @Header('Cache-Control', 'no-store')
  casaNopalHistory(@Param('sessionId') id: string, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.casaNopalHistory(id, auth);
  }

  @Get('unfol/chat/:sessionId')
  unfolHistory(@Param('sessionId') id: string, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.unfolHistory(id, auth);
  }

  @Get('unfol/chat/:sessionId/sales')
  unfolSales(@Param('sessionId') id: string, @Query('month') month: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.unfolSales(id, month, auth);
  }

  @Post('unfol/chat/:sessionId/query')
  queryUnfolData(@Param('sessionId') id: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.queryUnfolData(id, body, auth);
  }

  @Patch('unfol/chat/:sessionId/runs/:runId/dashboards/:toolCallId')
  unfolMonth(
    @Param('sessionId') id: string, @Param('runId') runId: string,
    @Param('toolCallId') toolCallId: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string,
  ) {
    return this.fevex.saveUnfolMonth(id, runId, toolCallId, body, auth);
  }

  @Post('unfol/erp-reviews')
  createErpReview(@Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.createErpReview(body, auth);
  }

  @Get('unfol/erp-reviews/:id')
  getErpReview(@Param('id') id: string, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.getErpReview(id, auth);
  }

  @Patch('unfol/erp-reviews/:id')
  saveErpReview(@Param('id') id: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.saveErpReview(id, body, auth);
  }

  @Post('unfol/erp-reviews/:id/decision')
  decideErpReview(@Param('id') id: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.decideErpReview(id, body, auth);
  }

  @Post('unfol/erp-reviews/:id/retry-conflicts')
  retryErpConflicts(@Param('id') id: string, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.retryErpConflicts(id, auth);
  }

  @Get('unfol/erp-tools')
  listErpTools(@RequestHeaders('authorization') auth?: string) {
    return this.fevex.listErpTools(auth);
  }

  @Post('unfol/erp-reviews/:id/save-as-tool')
  saveErpTool(@Param('id') id: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.saveErpTool(id, body, auth);
  }

  @Post('unfol/erp-tools/:id/runs')
  runErpTool(@Param('id') id: string, @Body() body: unknown, @RequestHeaders('authorization') auth?: string) {
    return this.fevex.runErpTool(id, body, auth);
  }

  @Get('unfol/test')
  unfolFixture() {
    const { calls, salesMonths, spec, erpModelCalls, dataViewModelCalls } = this.fevex.unfolFixture();
    return { calls, salesMonths, spec, erpModelCalls, dataViewModelCalls };
  }

  @Patch('unfol/test')
  changeUnfolFixture(@Body() body: { lock?: boolean; aprilAmount?: number; generationPaused?: boolean }) {
    const fixture = this.fevex.unfolFixture();
    if (typeof body.lock === 'boolean') fixture.locked = body.lock;
    if (typeof body.generationPaused === 'boolean') fixture.setGenerationPaused(body.generationPaused);
    if (Number.isFinite(body.aprilAmount)) fixture.aprilAmount = body.aprilAmount!;
    return { calls: fixture.calls, salesMonths: fixture.salesMonths };
  }

  @All([
    'v1/agents/:name/runs',
    'v1/workflows/:name/runs',
    'v1/runs',
    'v1/runs/:runId',
    'v1/runs/:runId/events',
    'v1/runs/:runId/artifacts',
    'v1/artifacts/:artifactId',
    'v1/runs/:runId/resume',
    'v1/runs/:runId/recover',
  ])
  async protocol(@Req() req: any, @Res() res: any) {
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort(new Error('Client disconnected'));
    };
    res.on('close', abort);

    try {
      const headers = new Headers();
      for (let index = 0; index < req.rawHeaders.length; index += 2) {
        const name = req.rawHeaders[index];
        if (!['connection', 'content-length', 'host', 'transfer-encoding'].includes(
          name.toLowerCase(),
        )) {
          headers.append(name, req.rawHeaders[index + 1]);
        }
      }
      const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
      const request = new Request(url, {
        method: req.method,
        headers,
        ...(['GET', 'HEAD'].includes(req.method)
          ? {}
          : { body: JSON.stringify(req.body ?? {}) }),
        signal: controller.signal,
      });
      const response = await this.fevex.http(request);
      res.status(response.status);
      response.headers.forEach((value: string, name: string) => res.setHeader(name, value));

      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.write(value)) {
              await Promise.race([once(res, 'drain'), once(res, 'close')]);
              if (res.destroyed) break;
            }
          }
        } finally {
          if (res.destroyed) await reader.cancel();
          reader.releaseLock();
        }
      }
    } finally {
      res.off('close', abort);
      res.end();
    }
  }
}

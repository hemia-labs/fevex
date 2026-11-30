import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { A2A_PROTOCOL_VERSION, A2A_VERSION_HEADER, HTTP_EXTENSION_HEADER } from '@a2a-js/sdk';
import { FevexRunError } from '@fevex/core';
import { createJwtVerifier } from '@fevex/core/identity/oauth';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { openBuyer } from './buyer';
import { buyerAudience, idempotentSendExtension, issuer, supplierAudience, tenantClaim } from './quote';

async function runInterop() {
  const directory = mkdtempSync(join(tmpdir(), 'fevex-a2a-interop-'));
  const tenant = 'quote-pilot';
  const actor = 'buyer-1';
  const order = { sku: 'WIDGET-42', quantity: 2 };
  let supplier: ReturnType<typeof Bun.spawn> | undefined;
  const buyers: ReturnType<typeof openBuyer>[] = [];
  try {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const jwks = { keys: [{ ...await exportJWK(publicKey), kid: 'interop-issuer' }] };
    const issue = (audience: string, scope: string, subject = actor, tenantId = tenant) =>
      new SignJWT({ client_id: 'quote-interop', scope, [tenantClaim]: tenantId })
        .setProtectedHeader({ alg: 'RS256', kid: 'interop-issuer', typ: 'at+jwt' })
        .setIssuer(issuer).setAudience(audience).setSubject(subject)
        .setJti(crypto.randomUUID()).setIssuedAt().setExpirationTime('5m')
        .sign(privateKey);
    const [buyerToken, supplierToken, crossTenantBuyer, otherBuyer, resumeOnly, requestOnly, otherSupplierBuyer,
      noReadSupplier, wrongSupplierTenant] = await Promise.all([
      issue(buyerAudience, 'quote:request quote:resume'),
      issue(supplierAudience, 'quote:request quote:read'),
      issue(buyerAudience, 'quote:request quote:resume', actor, 'other-tenant'),
      issue(buyerAudience, 'quote:request quote:resume', 'buyer-2'),
      issue(buyerAudience, 'quote:resume'),
      issue(buyerAudience, 'quote:request'),
      issue(supplierAudience, 'quote:read', 'buyer-2'),
      issue(supplierAudience, 'quote:request'),
      issue(supplierAudience, 'quote:read', actor, 'other-tenant'),
    ]);
    const authorization = `Bearer ${buyerToken}`;

    writeFileSync(join(directory, 'issuer.json'), JSON.stringify({ jwks, issuer, audience: supplierAudience, tenantClaim }));
    const certificate = join(directory, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(directory, 'key.pem'), '-out', certificate,
    ], { stdio: 'ignore' });
    const tls = { ca: readFileSync(certificate, 'utf8') };
    supplier = Bun.spawn([
      process.env.FEVEX_A2A_PYTHON ?? 'python3', join(import.meta.dir, 'python', 'supplier.py'), directory,
    ], {
      stdout: 'ignore', stderr: 'inherit',
      env: { PATH: process.env.PATH ?? '', PYDANTIC_AI_NO_BANNER: '1', PYTHONDONTWRITEBYTECODE: '1' },
    });
    const originFile = join(directory, 'supplier-origin');
    const startup = Date.now() + 15_000;
    let card: Response | undefined;
    let origin = '';
    while (!card && Date.now() < startup) {
      assert.equal(supplier.exitCode, null, 'The Python supplier exited before startup');
      if (existsSync(originFile)) {
        origin = readFileSync(originFile, 'utf8');
        if (origin) {
          card = await fetch(new URL('/.well-known/agent-card.json', origin), {
            tls, signal: AbortSignal.timeout(1_000), redirect: 'error',
          }).catch(() => undefined);
        }
      }
      if (!card) await Bun.sleep(50);
    }
    assert(card?.ok, 'The Python supplier did not serve an Agent Card');
    const endpoint = new URL('/a2a', origin);
    const agentCard = await card.json() as {
      supportedInterfaces: { url: string; protocolVersion: string; protocolBinding: string }[];
      securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: string } } };
      capabilities: { extensions: { uri: string; required: boolean }[] };
    };
    assert(agentCard.supportedInterfaces.some((transport) => transport.url === endpoint.href
      && transport.protocolVersion === A2A_PROTOCOL_VERSION && transport.protocolBinding === 'JSONRPC'));
    assert.equal(agentCard.securitySchemes.bearer.httpAuthSecurityScheme.scheme, 'bearer');
    assert(agentCard.capabilities.extensions.some(({ uri, required }) => required && uri === idempotentSendExtension));

    const traffic: { method: string; params: { id?: string; message?: { messageId: string } } }[] = [];
    const options: Parameters<typeof openBuyer>[0] = {
      directory, endpoint, verifier: createJwtVerifier({ issuer, audience: buyerAudience, jwks }),
      replayUnacknowledged: true,
      supplierToken(identity) {
        assert.equal(identity.actor.id, actor);
        assert.equal(identity.tenant, tenant);
        return supplierToken;
      },
      fetchSupplier(url, init) {
        traffic.push(JSON.parse(String(init.body)));
        return fetch(url, { ...init, tls });
      },
    };
    const first = openBuyer(options);
    buyers.push(first);
    const started = await first.startQuote(order, authorization);
    const paused = await first.wait(started.id);
    assert(paused?.status === 'paused' && paused.pause?.type === 'elicitation', paused?.error ?? 'Buyer must pause');
    const operation = first.getOperation(started.id);
    assert(operation);
    assert.equal(operation.taskId, null, 'The test must lose the original acknowledgement');
    assert.equal(operation.contextId, null);
    assert.deepEqual(traffic.map(({ method, params }) => [method, params.message?.messageId]), [
      ['SendMessage', operation.operationId],
    ]);

    function supplierQuotes() {
      using db = new Database(join(directory, 'supplier.sqlite'), { readonly: true });
      return db.query<{
        operationId: string; taskId: string; contextId: string; replays: number;
      }, []>('SELECT operation_id AS operationId, task_id AS taskId, context_id AS contextId, replays FROM quotes').all();
    }
    const committed = supplierQuotes();
    assert.equal(committed.length, 1, 'The supplier must already have committed the quote');
    const original = committed[0];
    assert.equal(original.operationId, operation.operationId);
    assert.equal(original.replays, 0);
    await first.close();
    buyers.pop();

    const withoutAgreement = openBuyer({ ...options, replayUnacknowledged: false });
    buyers.push(withoutAgreement);
    await assert.rejects(() => withoutAgreement.reconnect(started.id, authorization), /requires reconciliation/);
    assert.equal(traffic.length, 1);
    await withoutAgreement.close();
    buyers.pop();

    function rpc(token: string, method: 'GetTask' | 'SendMessage', params: object) {
      return fetch(endpoint, {
        method: 'POST', tls, redirect: 'error', signal: AbortSignal.timeout(5_000),
        headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
          [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION, [HTTP_EXTENSION_HEADER]: idempotentSendExtension,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params: { ...params, tenant } }),
      });
    }
    const lookup = { id: original.taskId };
    for (const [token, status] of [
      [buyerToken, 401], [noReadSupplier, 403], [wrongSupplierTenant, 403],
    ] as const) {
      const denied = await rpc(token, 'GetTask', lookup);
      assert.equal(denied.status, status);
    }
    const foreignTask = await (await rpc(otherSupplierBuyer, 'GetTask', lookup)).json() as { error?: { code: number } };
    assert.equal(foreignTask.error?.code, -32001, 'The supplier must hide another buyer’s task');
    const unauthorizedReplay = await rpc(otherSupplierBuyer, 'SendMessage', {
      message: { messageId: operation.operationId, role: 'ROLE_USER', parts: [{ data: order }] },
    });
    assert.equal(unauthorizedReplay.status, 403, 'Suppliers must authorize replays as writes');
    const changedQuote = await (await rpc(supplierToken, 'SendMessage', {
      message: { messageId: operation.operationId, role: 'ROLE_USER', parts: [{ data: { ...order, quantity: 3 } }] },
    })).json() as { error?: { code: number } };
    assert.equal(changedQuote.error?.code, -32602);

    const second = openBuyer(options);
    buyers.push(second);
    const duplicate = openBuyer(options);
    buyers.push(duplicate);
    const previousRequests = traffic.length;
    for (const token of [crossTenantBuyer, otherBuyer, requestOnly]) {
      await assert.rejects(() => second.reconnect(started.id, `Bearer ${token}`), /Quote resume is not authorized/);
    }
    await assert.rejects(() => second.reconnect(started.id, `Bearer ${resumeOnly}`), /Quote replay is not authorized/);
    assert.equal(traffic.length, previousRequests, 'Buyer authorization must run before calling the supplier');
    assert.deepEqual(supplierQuotes(), committed, 'Forbidden or mismatched requests must leave the quote unchanged');

    const reconnectors = [second, duplicate];
    const attempts = await Promise.allSettled(reconnectors.map((buyer) => buyer.reconnect(started.id, authorization)));
    const winnerIndex = attempts.findIndex((result) => result.status === 'fulfilled' && result.value === 'resumed');
    assert(winnerIndex >= 0, `No buyer resumed the run: ${attempts.map((r) =>
      r.status === 'rejected' ? String(r.reason) : r.value).join(', ')}`);
    const loser = attempts[1 - winnerIndex];
    assert(loser.status === 'rejected');
    assert(
      (loser.reason instanceof FevexRunError && (
        ['RUN_CONFLICT', 'RUN_NOT_RESUMABLE'].includes(loser.reason.code)
        || (loser.reason.code === 'ELICITATION_INVALID' && loser.reason.message === 'Elicitation does not match the run')
      ))
      || (loser.reason instanceof Error && loser.reason.message === 'Quote run is not awaiting a supplier result'),
      String(loser.reason),
    );
    const final = await reconnectors[winnerIndex].wait(started.id);
    assert.equal(final?.id, started.id);
    assert.equal(final?.status, 'completed', final?.error ?? '');
    assert.deepEqual(final?.output, { ...order, totalCents: 2_500, currency: 'USD' });
    assert.equal(second.getOperation(started.id)?.taskId, original.taskId);
    assert.equal(second.getOperation(started.id)?.contextId, original.contextId);
    const replayed = supplierQuotes();
    assert.equal(replayed.length, 1, 'The supplier must register exactly one quote');
    assert(replayed[0].replays >= 1, 'Reconciliation must replay the original operation');
    assert.deepEqual({ ...replayed[0], replays: 0 }, original);
    assert(traffic.filter(({ method }) => method === 'SendMessage')
      .every(({ params }) => params.message?.messageId === operation.operationId));
    const fetched = traffic.filter(({ method }) => method === 'GetTask');
    assert(fetched.length > 0 && fetched.every(({ params }) => params.id === original.taskId));
    const events = await second.events(started.id);
    for (const type of ['run.started', 'elicitation.resolved', 'run.resumed', 'run.completed']) {
      assert.equal(events.filter((event) => event.type === type).length, 1, type);
    }
    console.log(JSON.stringify({
      runId: started.id, operationId: operation.operationId, taskId: original.taskId, contextId: original.contextId,
      supplierQuotes: replayed.length, acceptedReplays: replayed[0].replays,
      runResumes: events.filter((event) => event.type === 'run.resumed').length,
      buyerAuthorization: 'verified', supplierAuthorization: 'verified',
    }, null, 2));
  } finally {
    try {
      await Promise.all(buyers.map((buyer) => buyer.close()));
    } finally {
      if (supplier) {
        supplier.kill();
        await supplier.exited;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

await runInterop();

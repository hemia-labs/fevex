# A2A quote and reconnect (FEV-301)

A Fevex buyer requests a quote from a separate supplier built with the
[official A2A JavaScript SDK](https://github.com/a2aproject/a2a-js). The two use
[A2A 1.0 JSON-RPC](https://a2a-protocol.org/v1.0.0/specification/#9-json-rpc-protocol-binding)
against a configured loopback endpoint.

```sh
bun install --frozen-lockfile
bun run demo:a2a-quote
```

The demo generates OAuth access-token fixtures at runtime and uses a
deterministic buyer model and synthetic quotes. It runs with local HTTP and
temporary SQLite databases.

1. Verify the buyer token with `@fevex/core/identity/oauth`. Before
   `SendMessage`, persist Fevex's run ID, tool call ID and operation ID. Use the
   operation ID as the A2A message ID and save the supplier's task and context
   IDs from the acknowledgement.
2. Pause the Fevex run through elicitation. Close the buyer runtime and both
   SQLite connections. Keep the supplier running.
3. Reopen the buyer against the same databases. Check the stored tenant, actor
   and resume scope, then call `GetTask` for the saved ID. A working task
   leaves the run paused.
4. Once the supplier completes, race two buyers over the same persisted run.
   One resolves the original elicitation and the other is rejected. The
   event journal must contain exactly one start, resolution, resume and
   completion, and the supplier must have exactly one submission.

The demo also checks audience binding, cross-tenant resume denial at the buyer,
and task ownership at the supplier. A successful run prints the run, operation,
tool call, task and context IDs, one submission, one resume, and the quote.

For a real deployment, configure a trusted issuer and HTTPS endpoint and supply
a credential for the supplier's audience. The fixture supplier keeps tasks in
memory, so keep it running while testing buyer reconnection. If a send fails
before the buyer saves the acknowledgement, reconcile using the operation ID
before submitting again. The JavaScript demo reserves one submission per run
and requires manual reconciliation when the task ID is absent.

## Interop with a lost acknowledgement

The second demo runs the same buyer against a separate **Pydantic AI** agent
served by the official Python A2A SDK. It requires Bun, Python 3.14 and OpenSSL.

```sh
bun install --frozen-lockfile
python3 -m venv /tmp/fevex-a2a-python
/tmp/fevex-a2a-python/bin/python -m pip install -r examples/a2a-quote/python/requirements.txt
FEVEX_A2A_PYTHON=/tmp/fevex-a2a-python/bin/python bun run demo:a2a-interop
```

The harness starts a loopback HTTPS supplier, trusts the generated certificate
for that endpoint, and checks its Agent Card. The supplier commits the quote
and its A2A task together in SQLite, then deliberately truncates the first
`SendMessage` response. Fevex pauses with the operation ID and reopens from disk
with the task ID still absent.

This supplier advertises a bilateral idempotency extension. The buyer opts in
for the configured supplier and reuses its original A2A message ID and
payload. The supplier returns the stored task for an identical request within
the same actor and tenant. A changed payload is rejected. A2A makes
`SendMessage` idempotency [optional](https://a2a-protocol.org/v1.0.0/specification/#331-idempotency),
so the buyer requires explicit opt-in before replaying a missing acknowledgement.

The test reads the supplier's database before and after reconnection and
checks one recorded quote, the original task and context IDs, and one
resolution, resume and completion in the original Fevex run. It also checks
tenant, actor and scope enforcement on the buyer, and audience, tenant, scope
and task ownership on the supplier. The supplier is a local test peer using
synthetic quote data and generated access tokens.

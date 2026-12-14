# Fevex HTTP v3 playground

The Nest example hosts `@fevex/core/http`; the Next.js playground consumes its
official client. Nest owns HTTP lifecycle and Fevex owns runs, sessions and
events.

## Run

DeepSeek is the default:

```bash
FEVEX_PROVIDER=deepseek DEEPSEEK_API_KEY=... bun run dev:nest
```

OpenAI uses the same agents and protocol:

```bash
FEVEX_PROVIDER=openai OPENAI_API_KEY=... bun run dev:nest
```

Para alternarlos desde el playground, configura ambas claves en el mismo
proceso:

```bash
FEVEX_PROVIDER=deepseek DEEPSEEK_API_KEY=... OPENAI_API_KEY=... bun run dev:nest
```

If both API keys are configured, the playground lets you choose the provider
and reasoning effort per run. Use `DEEPSEEK_MODEL` and `OPENAI_MODEL` to override each model;
`FEVEX_MODEL` remains a shortcut for the provider selected by
`FEVEX_PROVIDER`. OpenAI also accepts `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID`.

`bun run dev` sets `FEVEX_DEMO_AUTH=1`, so anonymous playground requests use
`demo-user`. The compiled `start` script requires a bearer token.

Start the UI separately with `bun run dev:next` and open
`http://localhost:3000`. `NEXT_PUBLIC_NEST_API_URL` defaults to
`http://localhost:3001`.

For run diagnostics, start the local Studio with `bun run dev:studio` and open
`http://localhost:3002`. It lists runs, follows events, shows tool failures and
resolves approvals through the same public API. See [Studio](../studio/).

The host also serves `GET /v1/runs` with `limit`, `status` and cursor pagination.
Listing requires a run store that implements `RunCatalog`; the SQLite store used
here supports it.

## Capability demos

The API exposes independent agents for the optional capabilities:

| Agent | Capability | Example prompt |
| --- | --- | --- |
| `mcp-tools` | Local MCP connection named `nest_mcp` | `Use MCP to slugify Hello Fevex Workflows` |
| `research` | Shared MCP docs + OpenAPI account agent with evidence evals | `¿Cómo uso resumeRun y cuál es el estado y plan de la cuenta 42?` |
| `billing-openapi` | Bundled OpenAPI 3.1 connection | `Get invoice INV-10` |
| `refund-approval` | Durable human approval and keyed effect | `Refund account 10 for 250 MXN because of a duplicate charge` |
| `knowledge-support` | Skill, request context and session memory | `What refund policy and customer context apply?` |
| `sandbox-code` | Local development sandbox for allowlisted commands | `Evaluate 2 * (21 + 1) in the sandbox` |
| `elicitation-support` | Durable elicitation for missing information | `Check the status for my account` |

For the MCP demo, start the local MCP server first with `bun run dev:mcp`.
The playground timeline will show rows like `Usando MCP nest_mcp · slugify`
while the tool runs, completes or fails.

The `research` agent uses repository docs and account fixtures in process by
default, so it needs no separate MCP server. The UI displays source quotes and
offers **Evaluar modelo** for seven isolated cases using the selected model.
Documentation results include complete section context and code; the UI renders
steps and copyable examples. Evaluations reject modified or unsupported code.
This explicit action uses the provider API. The API-failure case should fail
its run and pass its checks. Evaluations use the model's default reasoning;
conversation runs retain the playground's reasoning selector. See
[research](../research/) for commands, limits and configurable external services.
Nest resolves local docs relative to its example directory; set
`FEVEX_RESEARCH_DOCS_PATH` when starting it from another working directory.

`bun run --cwd examples/nest-api build` emits ESM, matching the workspace
packages. Use `bun run --cwd examples/nest-api start` to run the compiled host;
its entry includes the shared research definitions.

`sandbox-code` uses `createLocalSandbox` with the current Node/Bun executable
allowlisted, empty env by default, a short timeout and no network capability.
It demonstrates the contract only; use an external provider for production
isolation.

Runs and approval checkpoints persist in
`FEVEX_DB_PATH` (default `.fevex/demo.sqlite`).

## Slack agent

The playground lists a `slack-support` agent. It uses the in-process MCP
account fixture (`accounts_list` and `accounts_get`), the same model catalog and
reasoning-effort selector as every other agent, and the normal playground
streaming/tool timeline. `/slack` rewrites to `/?agent=slack-support` so the
Slack agent is selected on load.

No API key is entered in the page; the existing `OPENAI_API_KEY` or
`DEEPSEEK_API_KEY` in the Nest process is used. Use `examples/slack` when you
need real Slack signatures, retries, SQLite durability or Docker.

## Unfol sales dashboard

Prepare the dashboard modules from a sibling Unfol checkout using
`pnpm prepare:fevex ../fevex/examples/nest-api/.fevex/unfol`. Set
`FEVEX_UNFOL_DIR` to the absolute path of the prepared directory and start
the Nest API with a configured model provider. Start Next.js and open
[Dashboard de ventas](http://localhost:3000/?agent=sales-dashboard).

The agent calls `create_view` and Fevex persists the generated JSON as an
artifact. The chat restores dashboards in their original messages and fetches
sample sales for the last loaded month. SQLite stores chat metadata and the
artifact catalog. The file store keeps the JSON, and the demo identity must
own the run to download it. The sales endpoint and dashboard actions operate
independently of the model after the initial turn.

Run `pnpm test:e2e:fevex` from the Unfol checkout to exercise both real hosts
with deterministic model gateways and temporary stores.

## Create data views with Unfol

Prepare the same Unfol modules from an Unfol checkout with declarative queries
and set `FEVEX_UNFOL_DIR` to the output path. In a local demo with Codex CLI,
sign in with `codex login` and run the Nest API with
`FEVEX_PROVIDER=codex FEVEX_DEMO_AUTH=1 bun run dev:nest`.
The local Codex provider listens on loopback and serves the **Crear vistas**
agent. OpenAI and DeepSeek providers can also compose the data views.

Run `bun run dev:next` and open [Crear vistas](http://localhost:3000/?agent=data-views).
Type your own request or start with an example. The demo has three collections:

| Collection | Try asking for |
| --- | --- |
| Sales | Five top products in Norte, with a chart, a table and a branch selector |
| Inventory | Reserved pieces by category, with a warehouse selector |
| Tickets | Open ticket counts by priority, with a team selector |

The Fevex agent saves each response as a view artifact. Nest checks session
ownership and validates the query against the catalog before calculating from
the sample rows. Changing a filter runs the query again through Nest.

After creating a view, ask for a change in the same chat. For example, select a
branch in the sales ranking and send «ahora por mes». The model proposes a
revision to the active view. Unfol validates it and updates the same card, with
its live branch selection. Nest calculates the new groups from the sample data.
A saved chat URL reopens the latest revision. Ask for «una vista independiente»
to add another view, or use **Limpiar conversación** to start a new chat.

## Casa Nopal en el Playground

Con Unfol en el directorio hermano `../unfol` y las dependencias instaladas en
ambos repositorios, ejecuta estos comandos desde Fevex. El ejemplo usa Codex CLI local tras iniciar sesión con `codex login`.

```bash
bun run prepare:unfol
FEVEX_PROVIDER=codex FEVEX_UNFOL_DIR="$PWD/examples/nest-api/.fevex/unfol" bun run dev:nest
```

Inicia `bun run dev:next` en otra terminal y abre [Casa Nopal](http://localhost:3000/?agent=casa-nopal).
Para usar OpenAI o DeepSeek, configura su clave en Nest y elige el proveedor en `FEVEX_PROVIDER`. El script de
preparación acepta la ruta del checkout de Unfol y el directorio de salida
como argumentos opcionales. Por defecto registra todos los componentes de
`@unfol/zuno`. Nest envía al modelo el catálogo y su JSON Schema. El visor
monta esas mismas definiciones con el tema de Fevex.

Para usar otro sistema visual, como un registro propio basado en shadcn/ui,
prepara el ejemplo con `FEVEX_UNFOL_REACT_CATALOG=./ruta/al/registro.tsx`.
El módulo exporta `version` y `components`, un mapa de definiciones de React
de Unfol con contrato y función `render` por componente. El script incluye
todo ese registro tanto en Nest como en el visor. Usa el tema de ese registro
en el host y vuelve a iniciar Nest después de preparar el bundle.

El modelo decide si responde en el chat o si crea o modifica una vista. Por
ejemplo, puedes saludar o preguntar cuántas tazas hay en Norte antes de pedir
una tabla o tarjetas.

1. Pide «Compara el inventario de las tres sucursales con una tabla, un contador
   de productos bajo mínimo y un selector de sucursal».
2. Pide «Agrega el filtro de producto». Selecciona **Norte** y **Plato Olivo**.
   La tabla y los indicadores se actualizan con el inventario filtrado.
3. Pide «Sustituye la tabla por tarjetas y muestra solo los productos bajo
   mínimo». La vista compone una plantilla que se repite para cada producto.

**Ver respuesta del modelo en vivo** muestra los deltas SSE de cada turno.
Unfol valida la especificación completa y la muestra en el mensaje que la
generó. **Ver especificación** muestra el documento de esa versión.

Al recargar la URL del chat, el Playground recupera los mensajes y sus vistas
en el mismo orden. Las nuevas revisiones parten de la última vista válida y
heredan los filtros de sucursal y producto guardados en la URL del chat.
Las vistas de Casa Nopal generadas con el catálogo original se siguen abriendo.
Si una revisión sigue en curso, el Playground vuelve a escuchar sus eventos
y aplica el resultado cuando termina. Desde ahí puedes seguir pidiendo cambios.

### Acceptance checks

CI uses the Unfol commit pinned in [Framework validation](../../.github/workflows/test-framework.yml).
Install both workspaces with their frozen lockfiles. In Unfol, run
`pnpm exec playwright install chromium` and then
`FEVEX_REPO=/absolute/path/to/fevex pnpm test:e2e:fevex --reporter=list,./e2e-fevex/required-flows-reporter.ts`.
This builds the Fevex dependencies and exercises data views, sales and ERP recovery.

From Fevex, run `bun run prepare:unfol /absolute/path/to/unfol` and
`bun run --cwd examples/next-playground test:inventory`. The tests use ports
3290 and 3291, isolated data and deterministic model output. They exercise
the actual Unfol Generator, React renderer, ZUNO filters, chat revisions,
reload and legacy catalog support. Rebuild the bundles and restart Nest after
updating Unfol or the inventory catalog.

## ERP order review in the Fevex Playground

Start the Unfol host and open [Reasignación de pedidos](http://localhost:3000/erp-review)
from the sales dashboard chat or directly. All three paths use the simulated
ERP, with a separate batch per execution.

| Playground option | When to use it | What runs |
| --- | --- | --- |
| **Agente de Fevex con OpenAI → Revisar con OpenAI** | Enter an instruction or use the prefilled example to try the model-backed workflow. | A Fevex agent reads pending orders through `erp_list_pending` and calls `erp_create_review_view`. The Unfol Generator uses OpenAI to produce and validate the view. After confirmation, a second agent reads the effective assignments through `erp_get_assignments` and summarizes the result. |
| **Simulación sin modelo → Revisar pedidos pendientes / Probar sin pedidos pendientes** | Exercise the review form or the empty-order case without a model call. | The Generator validates an example spec for a populated batch. An empty batch skips view generation. |
| **Herramientas guardadas → Ejecutar…** | Publish a confirmed review through **Guardar como herramienta**, then launch it from the menu. Operators in the same demo tenant can use it. | Fevex loads a fresh batch, opens the saved spec, and reads back the ERP result. This path makes zero OpenAI and Generator calls. |

For the OpenAI path, Nest reuses the same `openai` gateway as the Playground.
It reads `OPENAI_API_KEY`, `OPENAI_MODEL`, and optional `OPENAI_ORG_ID` and
`OPENAI_PROJECT_ID` from the existing server environment. Credentials stay
in Nest. When the gateway is absent, the model-backed option is unavailable.

Choose **Filtro de pedidos** and **Regla de reparto** before starting a
review. **Pedidos atrasados hoy** includes pending orders due before the
current date in Mexico City. The least-loaded rule counts orders in the
current mock ERP batch, breaks ties by assignee ID, and accounts for each
proposal when preparing the next one. The publish form shows the selected
filter, rule, and view version. Saved tools run that configuration against
fresh orders. Edits to individual assignments are stored only in their
review.

For a populated batch, edit the assignee and wait for **Borrador guardado**.
Reload the review URL to restore the same draft without a model call. The
Fevex workflow waits for **Confirmar reasignaciones** or **Descartar revisión**.
Only the host workflow applies changes, using versioned assignments and
idempotency keys. The response-loss checkbox simulates a committed write whose
response is lost. Retrying it returns the original result. Discarding leaves
the ERP unchanged and skips the verification agent.

If a version or assignee eligibility changes, the ERP preserves successful
assignments and reports the conflict. **Revisar pedidos en conflicto** opens
only the affected orders with current versions, reuses the saved spec, and
requires a new approval. The approval endpoint and the ERP check the
operator's current reassignment permission. A rejection before approval
leaves the draft pending. Playwright simulates permission and order changes
in the isolated mock ERP database.

`FEVEX_UNFOL_REVIEWS_DB` stores validated views, drafts and saved tools.
`FEVEX_UNFOL_ERP_DB` stores the mock ERP state and transaction log. Each
operator has a private draft. The acceptance test uses the
`demo-operator-token` identity for a second session in the demo tenant.

## Multi-tenant authorization

The host authenticates demo bearer tokens and passes the resulting actor to
`createFevexHttpHandler`:

| Token | Actor | Tenant |
| --- | --- | --- |
| `alice-token` | `alice` | `tenant-a` |
| `bob-token` | `bob` | `tenant-b` |

Requests without a token use `demo-user` only while `FEVEX_DEMO_AUTH=1`, which
the `dev` script sets so the Next playground and README curl snippets keep
working. The optional `authorize` hook checks every read, event stream,
cancellation, resume, recovery and start (new or existing session), and
`onRunStarted` records run and session owners. Both identities can create runs,
but neither can access the other's resources:

```bash
ALICE_RUN=$(curl -s http://localhost:3001/v1/agents/support/runs \
  -H 'authorization: Bearer alice-token' \
  -H 'content-type: application/json' \
  -d '{"input":"Check account 10"}' | jq -r .id)

# 403: bob cannot read alice's run
curl -s -o /dev/null -w '%{http_code}\n' \
  http://localhost:3001/v1/runs/$ALICE_RUN \
  -H 'authorization: Bearer bob-token'

# 200: alice can
curl -s -o /dev/null -w '%{http_code}\n' \
  http://localhost:3001/v1/runs/$ALICE_RUN \
  -H 'authorization: Bearer alice-token'
```

The example persists owners in `FEVEX_OWNERS_PATH` (default
`.fevex/owners.json`) so restarts keep access. Use a database-backed store for
multiple processes. The core stores runs and events but does not assign
tenants. Replace the demo tokens with your identity provider and require
authentication before exposing the API.

The browser preview is dev-only for token-owned runs: `EventSource` cannot send
the `Authorization` header, so it uses the demo identity enabled by the dev
script. Use a cookie-based session for previews in a token-authenticated
deployment.

Runs started outside the HTTP handler (channels, schedulers or direct
`startAgent` calls) must be claimed in the same ownership store, or their HTTP
resources will be denied. A process crash between starting a run and writing its
owner also leaves it unowned; treat unowned runs as inaccessible or reserve
ownership before starting.

`elicitation-support` demonstrates the same durable pause mechanism for missing
information. Ask without an account ID, answer the generated form in the
playground, and the run resumes through `POST /v1/runs/:runId/resume`.

To approve a refund, start the run and observe its events:

```bash
curl -s http://localhost:3001/v1/agents/refund-approval/runs \
  -H 'content-type: application/json' \
  -d '{"input":"Refund account 10 for 250 MXN because of a duplicate charge"}'

curl -N http://localhost:3001/v1/runs/RUN_ID/events
```

Use the `approvalId` from `approval.requested`:

```bash
curl -s http://localhost:3001/v1/runs/RUN_ID/resume \
  -H 'content-type: application/json' \
  -d '{"type":"approval","approvalId":"APPROVAL_ID","decision":"approve"}'
```

The workflow list also includes `review-workflow`, a durable wait/event demo.
It drafts an answer, pauses on `review.approved`, then resumes through the same
run endpoint:

```bash
curl -s http://localhost:3001/v1/workflows/review-workflow/runs \
  -H 'content-type: application/json' \
  -d '{"input":"Prepare a reviewed answer for account 10"}'

curl -s http://localhost:3001/v1/runs/RUN_ID/resume \
  -H 'content-type: application/json' \
  -d '{"type":"event","eventName":"review.approved","payload":{"approved":true,"comment":"Looks good"}}'
```

## Retention, admission and deadlines

The host applies these operational limits per runtime process:

| Variable | Default | Effect |
| --- | --- | --- |
| `FEVEX_MAX_ACTIVE_RUNS` | `8` | Concurrent top-level runs |
| `FEVEX_MAX_ACTIVE_RUNS_PER_TENANT` | `4` | Concurrent top-level runs per `tenantId` |
| `FEVEX_MAX_EVENTS_PER_RUN` | `10000` | Non-control events persisted per run |
| `FEVEX_MAX_CONNECTIONS` | `64` | Concurrent SSE streams |

Start requests accept `deadlineMs`:

```bash
curl -s http://localhost:3001/v1/agents/support/runs \
  -H 'content-type: application/json' \
  -d '{"input":"Check account 10","deadlineMs":60000}'
```

An expired deadline cancels the run with `run.cancelled` reason `timeout`.
Resuming or recovering after the absolute deadline persists that cancellation
instead of continuing.

Purge terminal runs from a scheduled host job:

```ts
const result = await fevex.purgeRuns({
  before: new Date(Date.now() - 30 * 86_400_000).toISOString(),
  limit: 1000,
});
// { runs, sessions }
```

Only `completed`, `failed` and `cancelled` runs are purged; running or paused
runs and their sessions are kept. Artifact retention is separate. Admission
counts are local to one runtime process; use `admission.authorize` for
distributed quotas.

## Protocol

The protocol examples below assume the dev server (`FEVEX_DEMO_AUTH=1`). With
the compiled `start` script or token-owned runs, add
`-H 'authorization: Bearer alice-token'` to each request.

Start a run:

```bash
curl -s http://localhost:3001/v1/agents/support/runs \
  -H 'content-type: application/json' \
  -d '{"input":"Check account 10"}'
```

The same request accepts `model` (`deepseek` or `openai`) and `reasoning`
(`provider-default`, `none`, `low`, `medium`, `high`, `xhigh` or `max`,
depending on the selected provider). Add `deadlineMs` to cap the run's
wall-clock time.

The `202` response is an `AgentRun` containing `id` and `sessionId`. Pass that
session ID when starting another run to continue the conversation.

Observe without starting another execution:

```bash
curl -N http://localhost:3001/v1/runs/RUN_ID/events
```

Each frame uses the persisted core event:

```text
id: <event.id>
event: <event.type>
data: {"id":"...","sequence":1,"runId":"...","timestamp":"...","type":"run.started"}

```

Reconnect with `Last-Event-ID` to receive only later events:

```bash
curl -N http://localhost:3001/v1/runs/RUN_ID/events \
  -H 'Last-Event-ID: EVENT_ID'
```

Inspect with `GET /v1/runs/:runId`, cancel with
`DELETE /v1/runs/:runId`, and resume paused work with
`POST /v1/runs/:runId/resume`. An authenticated worker can explicitly recover
an orphaned running execution with `POST /v1/runs/:runId/recover`; Fevex does
not run a global recovery poller. Errors use `application/problem+json`; every
response includes `Fevex-Protocol-Version: 3`.

Inspect an existing run without changing its state from the repository root:

```bash
bun run inspect RUN_ID --api http://localhost:3001 --events
```

See the [example catalog](../README.md) for event cursors, timeouts and metadata
output.

Closing the SSE connection only stops observation. The run continues until it
finishes or is explicitly cancelled. This example uses demo bearer tokens and
file-backed demo ownership, not a production identity provider, CORS policy,
TLS or server-managed replay.

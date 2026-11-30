"""A Pydantic AI supplier exposed through the Python A2A 1.0 SDK."""

import asyncio
import json
import socket
import sqlite3
import sys
from pathlib import Path
from typing import Literal
from uuid import uuid4

import jwt
import uvicorn
from a2a.server.request_handlers import RequestHandler
from a2a.server.routes import DefaultServerCallContextBuilder, create_agent_card_routes
from a2a.server.routes.jsonrpc_dispatcher import JsonRpcDispatcher
from a2a.types import AgentCard, Artifact, Part, Role, Task, TaskState, TaskStatus
from a2a.utils.errors import InvalidParamsError, UnsupportedOperationError
from google.protobuf.json_format import MessageToDict, ParseDict
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from pydantic_ai import Agent
from pydantic_ai.messages import ModelResponse, TextPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

EXTENSION = 'urn:fevex:a2a:quote-idempotency:v1'


class QuoteRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    sku: str = Field(min_length=1, max_length=64)
    quantity: int = Field(ge=1, le=100)

    @field_validator('quantity', mode='before')
    @classmethod
    def from_proto_number(cls, value):
        # Protobuf Struct stores all JSON numbers as doubles.
        return int(value) if isinstance(value, float) and value.is_integer() else value


class Quote(QuoteRequest):
    totalCents: int = Field(ge=1)
    currency: Literal['USD']


def quote_model(messages, _info):
    prompt = next(
        part.content
        for message in messages
        for part in message.parts
        if isinstance(part, UserPromptPart)
    )
    order = QuoteRequest.model_validate_json(prompt)
    quote = Quote(**order.model_dump(), totalCents=order.quantity * 1_250, currency='USD')
    return ModelResponse(parts=[TextPart(quote.model_dump_json())])


class QuoteHandler(RequestHandler):
    def __init__(self, db):
        self.db = db
        self.agent = Agent(FunctionModel(quote_model))
        self.lock = asyncio.Lock()

    async def on_message_send(self, params, context):
        message = params.message
        if (not message.message_id or message.task_id or message.context_id
                or message.role != Role.ROLE_USER or len(message.parts) != 1):
            raise InvalidParamsError('Expected one new quote request')
        try:
            order = QuoteRequest.model_validate(MessageToDict(message.parts[0]).get('data'))
        except ValidationError as error:
            raise InvalidParamsError('Invalid quote request') from error

        owner = (context.tenant, context.state['actor'])
        operation = (*owner, message.message_id)
        payload = order.model_dump_json()
        async with self.lock:
            existing = self.db.execute(
                'SELECT request, task FROM quotes WHERE tenant = ? AND actor = ? AND operation_id = ?',
                operation,
            ).fetchone()
            if existing is not None:
                if existing[0] != payload:
                    raise InvalidParamsError('Operation already used for a different quote')
                with self.db:
                    self.db.execute(
                        'UPDATE quotes SET replays = replays + 1 WHERE tenant = ? AND actor = ? AND operation_id = ?',
                        operation,
                    )
                return Task.FromString(existing[1])

            result = await self.agent.run(payload)
            quote = Quote.model_validate_json(result.output)
            task = Task(
                id=str(uuid4()), context_id=str(uuid4()),
                status=TaskStatus(state=TaskState.TASK_STATE_COMPLETED),
                artifacts=[Artifact(
                    artifact_id=str(uuid4()), name='quote',
                    parts=[ParseDict({'data': quote.model_dump()}, Part())],
                )],
            )
            # The business record and the task returned on replay are one commit.
            with self.db:
                self.db.execute(
                    'INSERT INTO quotes VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
                    (*operation, payload, task.id, task.context_id, task.SerializeToString()),
                )
            return task

    async def on_get_task(self, params, context):
        row = self.db.execute(
            'SELECT task FROM quotes WHERE tenant = ? AND actor = ? AND task_id = ?',
            (context.tenant, context.state['actor'], params.id),
        ).fetchone()
        return Task.FromString(row[0]) if row else None

    async def unsupported(self, _params, _context):
        raise UnsupportedOperationError()

    on_cancel_task = on_list_tasks = on_get_extended_agent_card = unsupported
    on_message_send_stream = on_subscribe_to_task = unsupported
    on_create_task_push_notification_config = on_get_task_push_notification_config = unsupported
    on_delete_task_push_notification_config = on_list_task_push_notification_configs = unsupported


class VerifiedContext(DefaultServerCallContextBuilder):
    def build(self, request):
        context = super().build(request)
        context.state['actor'] = request.state.actor
        return context


def create_app(directory, endpoint, db):
    config = json.loads((directory / 'issuer.json').read_text())
    keys = jwt.PyJWKSet.from_dict(config['jwks'])
    dispatcher = JsonRpcDispatcher(QuoteHandler(db), context_builder=VerifiedContext())
    dropped = False

    async def rpc(request: Request):
        nonlocal dropped
        scheme, _, token = request.headers.get('authorization', '').partition(' ')
        try:
            if scheme.lower() != 'bearer':
                raise jwt.InvalidTokenError()
            header = jwt.get_unverified_header(token)
            if header.get('typ') != 'at+jwt':
                raise jwt.InvalidTokenError()
            claims = jwt.decode(
                token, keys[header['kid']].key, algorithms=['RS256'],
                issuer=config['issuer'], audience=config['audience'],
                options={'require': ['sub', 'exp', 'iat', 'jti', 'client_id']},
            )
        except (KeyError, jwt.PyJWTError):
            return Response(status_code=401, headers={'WWW-Authenticate': 'Bearer'})

        try:
            body = await request.json()
            method = body['method']
            tenant = body['params']['tenant']
        except (KeyError, TypeError, ValueError):
            return Response(status_code=400)
        if request.headers.get('A2A-Version') != '1.0' or method not in ('SendMessage', 'GetTask'):
            return Response(status_code=400)
        scope = 'quote:request' if method == 'SendMessage' else 'quote:read'
        if (not isinstance(tenant, str) or not tenant or tenant != claims.get(config['tenantClaim'])
                or not claims['sub'] or scope not in str(claims.get('scope', '')).split()):
            return Response(status_code=403)
        if method == 'SendMessage' and request.headers.get('A2A-Extensions') != EXTENSION:
            return Response(status_code=400)

        request.state.actor = claims['sub']
        response = await dispatcher.handle_requests(request)
        if method == 'SendMessage' and 'result' in json.loads(response.body):
            response.headers['A2A-Extensions'] = EXTENSION
            if not dropped:
                dropped = True
                # The quote is committed. A short body makes h11 close the TLS connection.
                response.body = response.body[:12]
                response.headers['Connection'] = 'close'
        return response

    card = ParseDict({
        'name': 'Pydantic AI quote supplier',
        'description': 'Returns a durable quote for an authenticated buyer.',
        'version': '1.0.0',
        'supportedInterfaces': [{'url': endpoint, 'protocolBinding': 'JSONRPC', 'protocolVersion': '1.0'}],
        'capabilities': {'extensions': [{
            'uri': EXTENSION, 'required': True,
            'description': 'A buyer message ID and quote request identify one task within an actor and tenant.',
        }]},
        'securitySchemes': {'bearer': {'httpAuthSecurityScheme': {'scheme': 'bearer', 'bearerFormat': 'JWT'}}},
        'securityRequirements': [{'schemes': {'bearer': {'list': []}}}],
        'defaultInputModes': ['application/json'],
        'defaultOutputModes': ['application/json'],
        'skills': [{'id': 'quote', 'name': 'Quote', 'description': 'Quote an item and quantity.', 'tags': ['quote']}],
    }, AgentCard())
    return Starlette(routes=[*create_agent_card_routes(card), Route('/a2a', rpc, methods=['POST'])])


def main(directory):
    with socket.socket() as listener, sqlite3.connect(directory / 'supplier.sqlite') as db:
        db.execute('''CREATE TABLE IF NOT EXISTS quotes (
            tenant TEXT NOT NULL, actor TEXT NOT NULL, operation_id TEXT NOT NULL,
            request TEXT NOT NULL, task_id TEXT NOT NULL UNIQUE, context_id TEXT NOT NULL,
            task BLOB NOT NULL, replays INTEGER NOT NULL, PRIMARY KEY (tenant, actor, operation_id)
        )''')
        listener.bind(('127.0.0.1', 0))
        origin = f'https://127.0.0.1:{listener.getsockname()[1]}'
        app = create_app(directory, origin + '/a2a', db)
        (directory / 'supplier-origin').write_text(origin)
        config = uvicorn.Config(
            app, http='h11', log_level='critical',
            ssl_certfile=directory / 'cert.pem', ssl_keyfile=directory / 'key.pem',
        )
        uvicorn.Server(config).run(sockets=[listener])


if __name__ == '__main__':
    main(Path(sys.argv[1]))

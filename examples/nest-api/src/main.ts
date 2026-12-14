import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FEVEX_HTTP_PROTOCOL_VERSION_HEADER } from '@fevex/core/http';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const localCodex = process.env.FEVEX_PROVIDER === 'codex';
  if (localCodex) {
    const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
    app.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
      const { host, origin } = request.headers;
      if (!loopback.test(host ?? '') || (origin && (!origin.startsWith('http://') || !loopback.test(origin.slice(7))))) {
        response.writeHead(403).end();
      } else next();
    });
  }
  app.enableCors({
    exposedHeaders: [FEVEX_HTTP_PROTOCOL_VERSION_HEADER],
    allowedHeaders: ['authorization', 'content-type', 'last-event-id'],
  });
  const port = process.env.FEVEX_PORT ? Number(process.env.FEVEX_PORT) : 3001;
  if (localCodex) await app.listen(port, '127.0.0.1');
  else await app.listen(port);
}

void bootstrap();

/**
 * The HTTP server (doc 02 §1).
 *
 * - GET /health -> 200 {"status":"ok"}
 * - POST /decide -> one event in, one JSON response out.
 *
 * The server never returns 5xx and never returns a non-JSON body: the global
 * error handler answers with a best-effort valid JSON body.
 */

import Fastify, { type FastifyInstance } from 'fastify';
import { config, assumptions } from './config/assumptions.js';
import { DecideService } from './pipeline/service.js';
import { warmUpCompiler } from './rules/compiler/index.js';

export interface Server {
  app: FastifyInstance;
  service: DecideService;
}

export async function buildServer(): Promise<Server> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // A plain JSON logger: no extra dependency, and the log lines are
      // machine readable in production.
      serializers: {
        req: (request: { method?: string; url?: string }) => ({
          method: request.method,
          url: request.url,
        }),
      },
    },
    // Keep-alive above 65 s (doc 05 §4).
    keepAliveTimeout: 70_000,
    bodyLimit: 4 * 1024 * 1024,
  });

  const service = new DecideService();

  app.get('/health', async (_request, reply) => {
    reply.code(200).header('content-type', 'application/json');
    return { status: 'ok' };
  });

  app.post('/decide', async (request, reply) => {
    const startedAt = Date.now();
    let status = 200;
    let body: unknown = {};

    try {
      const result = await withTimeout(
        service.decide(request.body),
        assumptions.requestTimeoutMs,
        // Best effort: never a 5xx, never a non-JSON body.
        { status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } },
      );
      status = result.status;
      body = result.body;
    } catch (error) {
      status = 200;
      body = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
      app.log.error({ err: error }, 'decide failed');
    }

    reply.code(status).header('content-type', 'application/json');
    app.log.info(
      {
        session: (request.body as Record<string, unknown>)?.session_id,
        seq: (request.body as Record<string, unknown>)?.seq,
        type: (request.body as Record<string, unknown>)?.type,
        status,
        ms: Date.now() - startedAt,
      },
      'decide',
    );
    return body;
  });

  // The global error handler always answers with JSON.
  app.setErrorHandler((error, _request, reply) => {
    app.log.error({ err: error }, 'unhandled error');
    reply
      .code(400)
      .header('content-type', 'application/json')
      .send({ error: 'MALFORMED_JSON' });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).header('content-type', 'application/json').send({ error: 'NOT_FOUND' });
  });

  return { app, service };
}

/**
 * Race a promise against a timeout. On timeout the fallback answer is used.
 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Start the server.
 */
export async function start(): Promise<void> {
  const { app } = await buildServer();

  // Never crash (doc 02 §8).
  process.on('uncaughtException', (error) => {
    app.log.error({ err: error }, 'uncaught exception');
  });
  process.on('unhandledRejection', (reason) => {
    app.log.error({ err: reason }, 'unhandled rejection');
  });

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`Night Watch listening on ${config.host}:${config.port}`);

  // Warm the compiler up so the first call is not cold (doc 03 §5).
  void warmUpCompiler().catch(() => undefined);
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  start().catch((error) => {
    // eslint-disable-next-line no-console
    console.error('failed to start', error);
    process.exit(1);
  });
}

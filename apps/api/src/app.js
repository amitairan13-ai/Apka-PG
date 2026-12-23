// The Express app. Built by a function (not at import time) so tests can create one per test
// with their own throw-away database.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express from 'express';
import helmet from 'helmet';
import { AppError } from './http/errors.js';
import { archivedGuard, crossSiteGuard, loadUser, pausedGuard } from './auth/middleware.js';
import { authRoutes } from './routes/auth.js';
import { propertyRoutes } from './routes/properties.js';
import { roomRoutes } from './routes/rooms.js';
import { billingRoutes } from './routes/billing.js';
import { moveOutRoutes } from './routes/moveout.js';
import { deskRoutes } from './routes/desk.js';
import { duesRoutes } from './routes/dues.js';
import { moneyRoutes, publicReceiptRoutes } from './routes/money.js';
import { tenantImportRoutes } from './routes/tenantImport.js';
import { tenantRoutes } from './routes/tenants.js';
import { serviceRoutes } from './routes/services.js';
import { createStorage } from './storage.js';
import { staffRoutes } from './routes/staff.js';
import { inviteRoutes } from './routes/invites.js';
import { allPgRoutes } from './routes/allpgs.js';
import { founderRoutes } from './routes/founder.js';
import { createProblems } from './problems.js';
import { clientErrorRoutes } from './routes/clientErrors.js';
import { tenantAppRoutes } from './routes/tenantApp.js';
import { alertRoutes, tenantAppStaffRoutes } from './routes/tenantAppStaff.js';

export const VERSION = '0.1.0';
const DEFAULT_WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {{ pool: import('pg').Pool, config: ReturnType<import('./config.js').loadConfig>, logger: any, storage?: any, problems?: any }} deps
 */
export function createApp({
  pool,
  config,
  logger,
  storage = createStorage(config),
  problems = createProblems({ pool, config, logger }),
}) {
  const app = express();
  app.set('trust proxy', 1); // behind the host's proxy (Railway or Render): req.ip is the real visitor
  app.set('etag', false);

  // Request id: ties together every log line for one request.
  app.use((req, res, next) => {
    const given = req.get('x-request-id');
    req.id = given && SAFE_REQUEST_ID.test(given) ? given : randomUUID();
    res.set('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path === '/api/health') return;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      logger.info('request', { id: req.id, method: req.method, path: req.path, status: res.statusCode, ms });
    });
    next();
  });

  // Squeeze text answers (JSON, HTML, JS, CSS) before they travel: often 8–10× smaller on 4G.
  app.use(compression({ threshold: 1024 }));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { 'img-src': ["'self'", 'data:', 'blob:'], 'connect-src': ["'self'"] },
      },
    }),
  );

  // ── API ──────────────────────────────────────────────────────────────
  const api = express.Router();
  api.use(express.json({ limit: '100kb', strict: true }));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  api.get('/health', async (_req, res) => {
    let db = 'ok';
    try {
      await withTimeout(pool.query('SELECT 1'), 2000, 'database check');
    } catch (err) {
      db = 'down';
      problems.record({ message: 'The database can’t be reached', place: 'health check' });
      logger.warn('health check: database not reachable', { err: err.message });
    }
    res.status(db === 'ok' ? 200 : 503).json({ ok: db === 'ok', db, version: VERSION });
  });

  api.use(crossSiteGuard);
  api.use('/client-errors', clientErrorRoutes({ problems }));
  // The tenant app: its own sign-in (a separate cookie); staff sign-ins mean nothing there.
  api.use('/tenant', tenantAppRoutes({ pool, config, storage }));
  api.use(loadUser(pool));
  api.use(pausedGuard);
  api.use('/properties/:propertyId', archivedGuard(pool));
  api.use('/auth', authRoutes({ pool, config }));
  api.use('/properties', propertyRoutes({ pool, config }));
  api.use('/properties/:propertyId', roomRoutes({ pool, config }));
  api.use('/properties/:propertyId', tenantImportRoutes({ pool, config }));
  api.use('/properties/:propertyId', tenantRoutes({ pool, config, storage }));
  api.use('/properties/:propertyId', serviceRoutes({ pool, config }));
  api.use('/properties/:propertyId', moneyRoutes({ pool, config }));
  api.use('/properties/:propertyId', billingRoutes({ pool, config }));
  api.use('/properties/:propertyId', moveOutRoutes({ pool }));
  api.use('/properties/:propertyId', duesRoutes({ pool }));
  api.use('/properties/:propertyId', deskRoutes({ pool }));
  api.use('/properties/:propertyId', tenantAppStaffRoutes({ pool, config, storage }));
  api.use('/alerts', alertRoutes({ pool }));
  api.use('/r', publicReceiptRoutes({ pool }));
  api.use('/staff', staffRoutes({ pool, config }));
  api.use('/invites', inviteRoutes({ pool, config }));
  api.use('/all-pgs', allPgRoutes({ pool }));
  api.use('/founder', founderRoutes({ pool, config }));

  api.use((req, _res, next) =>
    next(new AppError(404, 'NOT_FOUND', `No such API route: ${req.method} ${req.path}`)),
  );
  app.use('/api', api);

  // ── Web app (built Preact files) ─────────────────────────────────────
  const webDist = config.webDist || DEFAULT_WEB_DIST;
  if (existsSync(path.join(webDist, 'index.html'))) {
    app.use('/assets', express.static(path.join(webDist, 'assets'), { immutable: true, maxAge: '365d' }));
    // A missing file under /assets is a plain 404 (never the app page, never an error).
    app.use('/assets', (_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'File not found')));
    // The service worker must always be checked for a newer version, never cached for an hour.
    app.get('/sw.js', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(webDist, 'sw.js'));
    });
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (req, res, next) => {
      if (!req.accepts('html')) return next();
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) =>
      res.type('text').send('Apka PG API is running. Build the web app with: npm run build'),
    );
  }

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Page not found')));

  // ── One place that turns every error into a clean JSON answer ────────
  app.use((err, req, res, _next) => {
    let status = 500;
    let body = { error: 'Something went wrong. Please try again.', code: 'INTERNAL' };
    if (err instanceof AppError) {
      status = err.status;
      body = { error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) };
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      body = { error: 'The request body is not valid JSON', code: 'BAD_JSON' };
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      body = { error: 'The request is too large', code: 'TOO_LARGE' };
    } else if (err?.status >= 400 && err.status < 500 && err.expose) {
      status = err.status;
      body = { error: err.message, code: 'BAD_REQUEST' };
    }
    if (status >= 500) {
      logger.error('request failed', { id: req.id, method: req.method, path: req.path, err });
      problems.record({
        message: `${err?.name || 'Error'}: ${err?.message || err}`,
        place: `${req.method} ${req.path}`,
        stack: err?.stack || '',
      });
    }
    if (res.headersSent) return res.end();
    res.status(status).json({ ...body, request_id: req.id });
  });

  app.locals.problems = problems;
  return app;
}

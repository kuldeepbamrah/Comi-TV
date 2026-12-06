import express, { type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPoliteScraperScheduler } from './server/scraperManager.ts';
import { ALLOWED_CORS_ORIGINS, API_AUTH_TOKEN, PORT } from './server/config.ts';
import { mediaRouter } from './server/routes/media.ts';
import { systemRouter } from './server/routes/system.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Security headers for all responses
app.use((_req: Request, res: Response, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader(
    'Permissions-Policy',
    'geolocation=(), microphone=(), camera=(), interest-cohort=()'
  );
  if (process.env.NODE_ENV === 'production') {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' https: blob:; connect-src 'self' https:; frame-src 'self' https:; child-src 'self' blob:; worker-src 'self' blob:;"
    );
  }
  next();
});

// Strict origin CORS allowlist for split frontend -> home-backend deployments
app.use('/api', (req: Request, res: Response, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_CORS_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

// Fast zero-upstream-request liveness endpoint for hosting platform health checks
app.get('/api/ping', (_req: Request, res: Response) => {
  res.json({ ok: true, uptimeSec: Math.round(process.uptime()) });
});

// Optional API key protection when exposing a home backend via tunnel/domain
if (API_AUTH_TOKEN) {
  const expectedBuf = Buffer.from(API_AUTH_TOKEN, 'utf8');
  app.use('/api', (req: Request, res: Response, next) => {
    if (req.path === '/ping' || req.path === '/image' || req.path === '/stream-proxy') {
      next();
      return;
    }
    const headerKey =
      (typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : '') ||
      (typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : '');
    const actualBuf = Buffer.from(headerKey.trim(), 'utf8');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  });
}

// Lightweight per-IP rate limiter on /api/* routes
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
app.use('/api', (req: Request, res: Response, next) => {
  const ip = req.ip || 'local';
  const isImage = req.path === '/image';
  const bucketKey = `${ip}:${isImage ? 'img' : 'api'}`;
  const limit = isImage ? 600 : 180;
  const now = Date.now();

  const bucket = rateBuckets.get(bucketKey);
  if (!bucket || now > bucket.resetAt) {
    if (rateBuckets.size > 2000) rateBuckets.clear();
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + 60_000 });
    next();
    return;
  }

  bucket.count += 1;
  if (bucket.count > limit) {
    res.status(429).json({ error: 'Rate limit exceeded. Please retry shortly.' });
    return;
  }
  next();
});

app.use('/api', mediaRouter);
app.use('/api', systemRouter);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath =
      path.basename(__dirname) === 'dist'
        ? __dirname
        : path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CoMi TV server listening on http://0.0.0.0:${PORT}`);
    startPoliteScraperScheduler();
  });
}

startServer();

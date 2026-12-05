import express, { type Request, type Response } from 'express';
import { MongoClient, MongoServerError } from 'mongodb';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const duplicate = (error: unknown) =>
  error instanceof MongoServerError && error.code === 11000;
export const mongo = () => new MongoClient(
  process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 3000 }
);
export const key = process.env.INTERNAL_KEY ?? randomBytes(32).toString('hex');

export function service() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({limit: '16kb'}));
  app.get('/health/live', (_, res) => res.json({ok: true}));
  return app;
}
export function internal(req: Request, _: Response, next: express.NextFunction) {
  const presented = Buffer.from(req.get('x-internal-key') ?? '');
  const expected = Buffer.from(key);
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    return next(new AppError(403, 'FORBIDDEN', 'Доступ запрещён'));
  }
  next();
}
export const readiness = (client: MongoClient): express.RequestHandler =>
  async (_, res) => {
    try {
      await client.db('admin').command({ping: 1});
      res.json({ok: true});
    } catch {
      res.status(503).json({ok: false});
    }
  };

export function handleErrors(app: express.Express) {
  app.use((err: unknown, _: Request, res: Response, _next: express.NextFunction) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({message: err.message, code: err.code});
    }
    const input = err as { type?: string };
    if (input.type === 'entity.parse.failed' || input.type === 'entity.too.large') {
      return res.status(400).json({message: 'Некорректное тело запроса', code: 'BAD_INPUT'});
    }
    console.error(err);
    res.status(500).json({message: 'Внутренняя ошибка сервиса', code: 'INTERNAL'});
  });
}
export function listen(app: express.Express, port: number, host: string) {
  return new Promise<import('node:http').Server>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.log('Listening on %s:%d', host, port);
      resolve(server);
    });
    server.once('error', reject);
  });
}

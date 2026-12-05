import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError, duplicate, handleErrors, internal, mongo, readiness, service } from './shared.js';

const derive = promisify(scrypt);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const denied = () => new AppError(401, 'UNAUTHENTICATED', 'Войдите в аккаунт');
interface User { _id: string; name: string; email: string; salt: string; hash: string }
interface Session { _id: string; userId: string; expiresAt: Date }
const publicUser = ({_id, name, email}: User) => ({id: _id, name, email});

function credentials(body: Record<string, unknown> = {}) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 8 || password.length > 128) {
    throw new AppError(400, 'BAD_INPUT', 'Проверьте почту и пароль (8–128 символов)');
  }
  return {email, password};
}

export async function identityApp() {
  const client = await mongo().connect();
  const db = client.db('carsharing_identity');
  const users = db.collection<User>('users');
  const sessions = db.collection<Session>('sessions');
  await users.createIndex({email: 1}, {unique: true});
  await sessions.createIndex({expiresAt: 1}, {expireAfterSeconds: 0});

  async function issue(user: User) {
    const token = randomBytes(32).toString('base64url');
    await sessions.insertOne({_id: digest(token), userId: user._id,
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000)});
    return {user: publicUser(user), token};
  }

  const app = service();
  app.get('/health/ready', readiness(client));
  app.use('/internal', internal);

  app.post('/internal/register', async (req, res) => {
    const {email, password} = credentials(req.body);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 2 || name.length > 80) {
      throw new AppError(400, 'BAD_INPUT', 'Введите имя (2–80 символов)');
    }
    const salt = randomBytes(16).toString('hex');
    const hash = (await derive(password, salt, 64) as Buffer).toString('hex');
    const user = {_id: randomUUID(), name, email, salt, hash};
    try {
      await users.insertOne(user);
    } catch (error) {
      if (duplicate(error)) throw new AppError(409, 'EMAIL_EXISTS', 'Эта почта уже зарегистрирована');
      throw error;
    }
    res.json(await issue(user));
  });

  app.post('/internal/login', async (req, res) => {
    const {email, password} = credentials(req.body);
    const user = await users.findOne({email});
    const candidate = await derive(password, user?.salt ?? 'invalid-account', 64) as Buffer;
    const valid = timingSafeEqual(candidate, user ? Buffer.from(user.hash, 'hex') : Buffer.alloc(64));
    if (!user || !valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверная почта или пароль');
    }
    res.json(await issue(user));
  });

  const tokenHash = (header?: string) => {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
    if (!token) throw denied();
    return digest(token);
  };
  app.get('/internal/session', async (req, res) => {
    const session = await sessions.findOne({_id: tokenHash(req.get('authorization')),
      expiresAt: {$gt: new Date()}});
    if (!session) throw denied();
    const user = await users.findOne({_id: session.userId});
    if (!user) throw denied();
    res.json(publicUser(user));
  });
  app.delete('/internal/session', async (req, res) => {
    await sessions.deleteOne({_id: tokenHash(req.get('authorization'))});
    res.json(true);
  });

  handleErrors(app);
  return app;
}

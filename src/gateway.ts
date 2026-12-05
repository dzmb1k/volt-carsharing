import express from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSchema, graphql, GraphQLError } from 'graphql';
import { handleErrors, key, service } from './shared.js';

const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'));
const identity = process.env.IDENTITY_URL ?? 'http://127.0.0.1:3101';
const rental = process.env.RENTAL_URL ?? 'http://127.0.0.1:3102';
interface Context { authorization: string; user?: Promise<User> }
interface User {id: string; name: string; email: string}

async function call<T>(base: string, path: string, options: {
  method?: string; authorization?: string; userId?: string; body?: object
} = {}): Promise<T> {
  const headers: Record<string, string> = {'x-internal-key': key};
  if (options.authorization) headers.authorization = options.authorization;
  if (options.userId) headers['x-user-id'] = options.userId;
  if (options.body) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(base + path, {method: options.method, headers,
      body: options.body ? JSON.stringify(options.body) : undefined, signal: AbortSignal.timeout(4500)});
  } catch {
    throw new GraphQLError('Сервис временно недоступен', {extensions: {code: 'UNAVAILABLE'}});
  }
  const data = await response.json();
  if (!response.ok) throw new GraphQLError(data.message, {extensions: {code: data.code}});
  return data as T;
}

function user(context: Context) {
  context.user ??= call<User>(identity, '/internal/session', {authorization: context.authorization});
  return context.user;
}
function transition(action: string) {
  return async ({id}: {id: string}, ctx: Context) => call(rental,
    '/internal/rentals/' + encodeURIComponent(id) + '/' + action,
    {method: 'POST', userId: (await user(ctx)).id});
}
const rootValue = {
  serverTime: () => new Date().toISOString(),
  vehicles: ({availableOnly}: {availableOnly?: boolean}) =>
    call(rental, '/internal/vehicles?available=' + Boolean(availableOnly)),
  register: (body: {name: string; email: string; password: string}) =>
    call(identity, '/internal/register', {method: 'POST', body}),
  login: (body: {email: string; password: string}) =>
    call(identity, '/internal/login', {method: 'POST', body}),
  logout: (_: object, ctx: Context) =>
    call(identity, '/internal/session', {method: 'DELETE', authorization: ctx.authorization}),
  me: (_: object, ctx: Context) => user(ctx),
  rentals: async (_: object, ctx: Context) =>
    call(rental, '/internal/rentals', {userId: (await user(ctx)).id}),
  reserve: async (body: {vehicleId: string}, ctx: Context) =>
    call(rental, '/internal/rentals', {method: 'POST', body, userId: (await user(ctx)).id}),
  startRental: transition('start'),
  cancelRental: transition('cancel'),
  finishRental: transition('finish')
};

export function gatewayApp() {
  const app = service();
  app.get('/health/ready', async (_, res) => {
    try {
      const checks = await Promise.all([identity, rental].map(base =>
        fetch(base + '/health/ready', {signal: AbortSignal.timeout(2000)})));
      if (checks.every(check => check.ok)) return res.json({ok: true});
    } catch {
      // The next readiness probe will retry.
    }
    res.status(503).json({ok: false});
  });
  app.post('/graphql', async (req, res) => {
    const {query, variables, operationName} = req.body ?? {};
    if (typeof query !== 'string' || query.length > 6000 ||
        (variables != null && (typeof variables !== 'object' || Array.isArray(variables))) ||
        (operationName != null && typeof operationName !== 'string')) {
      return res.status(400).json({errors: [{message: 'Проверьте параметры GraphQL-запроса'}]});
    }
    res.set('Cache-Control', 'no-store');
    const result = await graphql({schema, source: query, rootValue, variableValues: variables, operationName,
      contextValue: {authorization: req.get('authorization') ?? ''} satisfies Context});
    res.json(result);
  });
  app.use('/vendor/leaflet', express.static(fileURLToPath(new URL('../node_modules/leaflet/dist/', import.meta.url))));
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));
  handleErrors(app);
  return app;
}

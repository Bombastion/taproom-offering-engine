import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Express } from 'express';
import { createApp } from '../../app';
import { OrganizationRoutes } from '../../routes/organization';
import { LocalDataProvider } from '../../storage/providers';
import { User, UserRole } from '../../models/users';
import { addUser, memoryProvider, sessionCookieFor } from '../helpers';

// Managing members, inviting and joining, through the whole app.

// The rate limits count across the whole file, and aren't what's being tested here
vi.mock('../../middleware/rateLimits', () => {
  const open = (_req: unknown, _res: unknown, next: () => void) => next();
  return {
    generalLimiter: open, loginLimiter: open, signupLimiter: open, linkLimiter: open, joinLimiter: open,
    passwordLimiter: open, expensiveFormatLimiter: open,
  };
});

let provider: LocalDataProvider;
let app: Express;
let admin: User;
let cookie: string;
let outsider: User;

beforeEach(async () => {
  provider = memoryProvider();
  admin = await addUser(provider, { email: 'admin@example.com' });
  outsider = await addUser(provider, { email: 'outsider@example.com' });
  cookie = await sessionCookieFor(provider, admin);
  app = createApp(provider);
});

const BASE = '/api/organization';
type Method = 'get' | 'post' | 'patch' | 'delete';
const send = (method: Method, path: string, body?: object, as = cookie) => {
  const req = request(app)[method](`${BASE}${path}`).set('Cookie', as);
  return body ? req.send(body) : req;
};
const open = (path: string, body: object) => request(app).post(`/api/auth${path}`).send(body);
const member = (email: string, overrides: { role?: UserRole; status?: 'PENDING' | 'ACTIVE' | 'DISABLED'; isOperator?: boolean } = {}) =>
  addUser(provider, { email, organizationId: admin.organizationId, role: 'READER', ...overrides });
const current = async (user: User) => (await provider.getUser(user.id))!;

async function invite(email = 'new@example.com', role: UserRole = 'WRITER') {
  const res = await send('post', '/invitations', { email, role });
  expect(res.status).toBe(201);
  return res.body as { token: string; invitation: { id: string } };
}
async function joinCode() {
  const res = await send('post', '/join-link');
  expect(res.status).toBe(201);
  return res.body.code as string;
}
const password = 'a-long-password';

describe('who may manage members', () => {
  const routes = (new OrganizationRoutes(memoryProvider()).router.stack as any[])
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route.methods).map((method) => [method as Method, layer.route.path as string] as const));

  it.each(['READER', 'WRITER'] as const)('refuses a %s every route', async (role) => {
    const user = await member('u@example.com', { role });
    const as = await sessionCookieFor(provider, user);
    expect(routes.length).toBeGreaterThan(8);
    for (const [method, path] of routes) {
      const res = await send(method, path.replace(/:\w+/, admin.id), { role: 'ADMIN', name: 'x', email: 'x@y.co' }, as);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await provider.getOrganization(admin.organizationId))!.name).not.toBe('x');
  });

  it('refuses someone signed out', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
  });
});

describe('the organization', () => {
  it('shows its own people and invitations and no secrets', async () => {
    await member('r@example.com');
    await invite();
    await joinCode();
    const res = await send('get', '');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: admin.organizationId, hasJoinLink: true });
    expect(res.body.members.map((m: any) => m.email)).toEqual(['admin@example.com', 'r@example.com']);
    expect(res.body.invitations).toEqual([expect.objectContaining({ email: 'new@example.com', role: 'WRITER' })]);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|joinCodeHash|token|outsider/);
  });

  it('can be renamed', async () => {
    expect((await send('patch', '', { name: '  Zymos  ' })).body.name).toBe('Zymos');
    expect((await send('patch', '', { name: ' ' })).status).toBe(422);
    expect((await send('patch', '', { name: 'x'.repeat(101) })).status).toBe(422);
    expect((await provider.getOrganization(outsider.organizationId))!.name).not.toBe('Zymos');
  });
});

describe('members', () => {
  it("cannot reach another organization's people", async () => {
    for (const [method, path] of [['post', 'approve'], ['post', 'reject'], ['post', 'disable'], ['post', 'enable'], ['patch', 'role']] as const) {
      const res = await send(method, `/members/${outsider.id}/${path}`, { role: 'READER' });
      expect(res.status, path).toBe(404);
    }
    expect(await current(outsider)).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
  });

  it('cannot be used by an admin on themselves', async () => {
    for (const [method, path] of [['post', 'disable'], ['patch', 'role']] as const) {
      expect((await send(method, `/members/${admin.id}/${path}`, { role: 'READER' })).status).toBe(409);
    }
    expect(await current(admin)).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
  });

  it('are approved with a chosen role, or rejected', async () => {
    const yes = await member('yes@example.com', { status: 'PENDING' });
    const no = await member('no@example.com', { status: 'PENDING' });
    expect((await send('post', `/members/${yes.id}/approve`, { role: 'OWNER' })).status).toBe(422);
    expect((await send('post', `/members/${yes.id}/approve`, { role: 'WRITER' })).body).toMatchObject({ role: 'WRITER', status: 'ACTIVE' });
    expect(await current(yes)).toMatchObject({ approvedById: admin.id });
    expect((await send('post', `/members/${no.id}/reject`)).body.status).toBe('DISABLED');
    expect((await send('post', `/members/${yes.id}/reject`)).status).toBe(409);
  });

  it('are signed out when disabled, and can be enabled again', async () => {
    const user = await member('u@example.com', { role: 'WRITER' });
    const theirs = await sessionCookieFor(provider, user);
    expect((await send('post', `/members/${user.id}/disable`)).body.status).toBe('DISABLED');
    expect((await request(app).get('/api/menus').set('Cookie', theirs)).status).toBe(401);
    expect((await send('post', `/members/${user.id}/enable`)).body).toMatchObject({ status: 'ACTIVE', role: 'WRITER' });
    expect((await request(app).get('/api/menus').set('Cookie', theirs)).status).toBe(401);
  });

  it('change role', async () => {
    const user = await member('u@example.com');
    expect((await send('patch', `/members/${user.id}/role`, { role: 'ADMIN' })).body.role).toBe('ADMIN');
    expect((await send('patch', `/members/${user.id}/role`, { role: 'READER' })).body.role).toBe('READER');
  });

  it('includes an operator, whom only another operator can disable', async () => {
    const operator = await member('op@example.com', { role: 'ADMIN', isOperator: true });
    const res = await send('post', `/members/${operator.id}/disable`);
    expect(res.status).toBe(403);
    expect((await current(operator)).status).toBe('ACTIVE');
    await provider.updateUser(admin.id, { role: 'ADMIN' });
    const second = await member('op2@example.com', { role: 'ADMIN', isOperator: true });
    expect((await send('post', `/members/${operator.id}/disable`, undefined, await sessionCookieFor(provider, second))).status).toBe(200);
  });
});

describe('invitations', () => {
  it('make an active account with the invited role, signed in, once', async () => {
    const { token } = await invite('New@Example.com');
    expect((await open('/invite', { token })).body).toEqual({ organizationName: "admin@example.com's taproom", email: 'new@example.com', role: 'WRITER' });
    const res = await open('/invite/accept', { token, password, displayName: ' Newt ' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'new@example.com', displayName: 'Newt', role: 'WRITER', isOperator: false, organization: { id: admin.organizationId } });
    const theirs = res.headers['set-cookie'][0].split(';')[0];
    expect((await request(app).get('/api/auth/me').set('Cookie', theirs)).status).toBe(200);
    expect(await provider.getUserByEmail('new@example.com')).toMatchObject({ status: 'ACTIVE', approvedById: admin.id });

    expect((await open('/invite/accept', { token, password })).status).toBe(404);
    expect((await send('get', '')).body.invitations).toEqual([]);
  });

  it('can only be accepted once even by two requests together', async () => {
    const { token } = await invite();
    const results = await Promise.all([open('/invite/accept', { token, password }), open('/invite/accept', { token, password })]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await provider.getMembers(admin.organizationId)).toHaveLength(2);
  });

  it('stop working when replaced, revoked, or expired', async () => {
    const first = await invite();
    const second = await invite();
    expect((await open('/invite', { token: first.token })).status).toBe(404);
    expect((await send('delete', `/invitations/${second.invitation.id}`)).status).toBe(204);
    expect((await open('/invite/accept', { token: second.token, password })).status).toBe(404);

    const third = await invite();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 24 * 60 * 60 * 1000 });
    try {
      expect((await open('/invite/accept', { token: third.token, password })).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
    expect(await provider.getUserByEmail('new@example.com')).toBeNull();
  });

  it.each([
    ['is no longer an admin', { role: 'WRITER' as const }],
    ['has been disabled', { status: 'DISABLED' as const }],
  ])('stop working once whoever sent them %s', async (_what, change) => {
    const { token } = await invite('new@example.com', 'ADMIN');
    await provider.updateUser(admin.id, change);
    expect((await open('/invite/accept', { token, password })).status).toBe(404);
  });

  it('stop working while the organization is disabled', async () => {
    const { token } = await invite();
    await provider.updateOrganization(admin.organizationId, { status: 'DISABLED' });
    expect((await open('/invite', { token })).status).toBe(404);
  });

  it("do not say whether an email has an account until they're used", async () => {
    const { token } = await invite('outsider@example.com');
    const res = await open('/invite/accept', { token, password });
    expect(res.status).toBe(409);
    expect((await current(outsider)).organizationId).toBe(outsider.organizationId);
  });

  it('are refused for someone already here, or an unusable email or role', async () => {
    expect((await send('post', '/invitations', { email: 'ADMIN@example.com', role: 'READER' })).status).toBe(409);
    expect((await send('post', '/invitations', { email: 'nope', role: 'READER' })).status).toBe(422);
    expect((await send('post', '/invitations', { email: 'a@b.co' })).status).toBe(422);
  });

  it('check the password', async () => {
    const { token } = await invite();
    expect((await open('/invite/accept', { token, password: 'short' })).status).toBe(422);
    expect((await open('/invite/accept', { token, password })).status).toBe(201);
  });

  it("cannot be revoked by another organization's admin", async () => {
    const { token, invitation } = await invite();
    const res = await send('delete', `/invitations/${invitation.id}`, undefined, await sessionCookieFor(provider, outsider));
    expect(res.status).toBe(404);
    expect((await open('/invite', { token })).status).toBe(200);
  });
});

describe('the join link', () => {
  it('lets someone ask to join as a pending reader, who cannot sign in yet', async () => {
    const code = await joinCode();
    expect((await open('/join', { code })).body).toEqual({ organizationName: "admin@example.com's taproom" });
    const res = await open('/join/request', { code, email: 'New@example.com', password });
    expect(res.status).toBe(202);
    expect(await provider.getUserByEmail('new@example.com')).toMatchObject({ organizationId: admin.organizationId, role: 'READER', status: 'PENDING' });
    const login = await open('/login', { email: 'new@example.com', password });
    expect(login.body.code).toBe('pending');
  });

  it('answers the same for an email that has an account, and leaves it alone', async () => {
    const code = await joinCode();
    const res = await open('/join/request', { code, email: 'outsider@example.com', password });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'pending' });
    expect((await current(outsider)).organizationId).toBe(outsider.organizationId);
  });

  it('works when requests for new organizations are turned off', async () => {
    vi.stubEnv('TOE_SIGNUP_ENABLED', 'false');
    const code = await joinCode();
    expect((await open('/join/request', { code, email: 'new@example.com', password })).status).toBe(202);
    vi.unstubAllEnvs();
  });

  it('stops working when replaced, turned off, or the organization is disabled', async () => {
    const first = await joinCode();
    const second = await joinCode();
    expect((await open('/join', { code: first })).status).toBe(404);
    await provider.updateOrganization(admin.organizationId, { status: 'DISABLED' });
    expect((await open('/join', { code: second })).status).toBe(404);
    await provider.updateOrganization(admin.organizationId, { status: 'ACTIVE' });
    expect((await send('delete', '/join-link')).status).toBe(204);
    expect((await open('/join/request', { code: second, email: 'new@example.com', password })).status).toBe(404);
    expect((await open('/join', {})).status).toBe(404);
  });
});

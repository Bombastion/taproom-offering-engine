import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { OperatorRoutes } from '../../routes/operator';
import { requireOperator, requireSession, sessionMiddleware } from '../../middleware/auth';
import { LocalDataProvider } from '../../storage/providers';
import { User } from '../../models/users';
import { addUser, memoryProvider, seed, sessionCookieFor } from '../helpers';

// Approving and disabling organizations (routes/operator.ts) over HTTP, with the session middleware
// in front like the real app has.

let provider: LocalDataProvider;
let app: Express;
let operator: User;
let operatorCookie: string;

beforeEach(async () => {
  provider = memoryProvider();
  operator = await addUser(provider, { email: 'operator@example.com', isOperator: true });
  operatorCookie = await sessionCookieFor(provider, operator);
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(provider));
  app.use(requireSession);
  app.use('/api/operator', requireOperator, new OperatorRoutes(provider).router);
});

const BASE = '/api/operator/organizations';
const list = () => request(app).get(BASE).set('Cookie', operatorCookie);
const act = (organizationId: string, action: string) => request(app).post(`${BASE}/${organizationId}/${action}`).set('Cookie', operatorCookie);
const pending = (email = 'new@example.com') => addUser(provider, { email, status: 'PENDING' });
const organizationOf = async (user: User) => (await provider.getOrganization(user.organizationId))!;

// Whether a cookie still signs someone in
async function signedIn(cookie: string): Promise<boolean> {
  const other = express();
  other.use(sessionMiddleware(provider));
  other.get('/', (req, res) => { res.send(req.user ? 'in' : 'out'); });
  return (await request(other).get('/').set('Cookie', cookie)).text === 'in';
}

describe('who may use it', () => {
  it('turns away signed-out requests', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
  });

  it('turns away organization admins who are not operators, on every route', async () => {
    const admin = await addUser(provider, { email: 'admin@example.com' });
    const cookie = await sessionCookieFor(provider, admin);
    const target = await pending();
    expect((await request(app).get(BASE).set('Cookie', cookie)).status).toBe(403);
    for (const action of ['approve', 'reject', 'disable', 'enable']) {
      const res = await request(app).post(`${BASE}/${target.organizationId}/${action}`).set('Cookie', cookie);
      expect(res.status, action).toBe(403);
    }
    expect((await organizationOf(target)).status).toBe('PENDING');
  });
});

describe('listing organizations', () => {
  it('lists them oldest first with their people and counts, and no secrets or data', async () => {
    const waiting = await pending();
    await addUser(provider, { email: 'off@example.com', status: 'DISABLED' });
    await seed(provider.forOwner(operator.organizationId));
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ PENDING: 1, ACTIVE: 1, DISABLED: 1 });
    expect(res.body.organizations).toHaveLength(3);
    expect(res.body.organizations[1]).toEqual({
      id: waiting.organizationId,
      name: "new@example.com's taproom",
      status: 'PENDING',
      createdAt: expect.any(String),
      approvedAt: null,
      members: [{ id: waiting.id, email: 'new@example.com', displayName: null, role: 'ADMIN', status: 'PENDING' }],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|scrypt|Currently On Tap/);
  });
});

describe('approving and rejecting', () => {
  it('approves the organization and the person waiting, recording when and by whom', async () => {
    const user = await pending();
    const res = await act(user.organizationId, 'approve');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ACTIVE', approvedAt: expect.any(String), members: [{ status: 'ACTIVE' }] });
    expect(await provider.getUser(user.id)).toMatchObject({ status: 'ACTIVE', approvedById: operator.id });
    expect(await organizationOf(user)).toMatchObject({ status: 'ACTIVE', approvedById: operator.id });
    expect(await signedIn(await sessionCookieFor(provider, user))).toBe(true);
  });

  it('rejects by disabling both, keeping the email taken', async () => {
    const user = await pending();
    const res = await act(user.organizationId, 'reject');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'DISABLED', members: [{ status: 'DISABLED' }] });
    await expect(provider.createUser({ email: 'new@example.com', organizationId: 'x' })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('lets a rejected request be turned on after all', async () => {
    const user = await pending();
    await act(user.organizationId, 'reject');
    expect((await act(user.organizationId, 'enable')).status).toBe(200);
    expect((await provider.getUser(user.id))!.status).toBe('ACTIVE');
    expect((await organizationOf(user)).status).toBe('ACTIVE');
  });

  it.each(['approve', 'reject'])('will not %s an organization that is not pending', async (action) => {
    const active = await addUser(provider, { email: 'active@example.com' });
    expect((await act(active.organizationId, action)).status).toBe(409);
    expect((await organizationOf(active)).status).toBe('ACTIVE');
  });
});

describe('disabling and enabling', () => {
  it('locks out everyone in the organization, ends their sessions, and keeps what it owns', async () => {
    const user = await addUser(provider, { email: 'u@example.com' });
    const colleague = await addUser(provider, { email: 'c@example.com', organizationId: user.organizationId, role: 'WRITER' });
    await seed(provider.forOwner(user.organizationId));
    const cookies = [await sessionCookieFor(provider, user), await sessionCookieFor(provider, colleague)];

    const res = await act(user.organizationId, 'disable');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('DISABLED');
    for (const cookie of cookies) expect(await signedIn(cookie)).toBe(false);
    expect(await provider.forOwner(user.organizationId).getMenus()).toHaveLength(1);

    await act(user.organizationId, 'enable');
    // The old sessions are gone; they sign in again
    for (const cookie of cookies) expect(await signedIn(cookie)).toBe(false);
    expect(await signedIn(await sessionCookieFor(provider, colleague))).toBe(true);
  });

  it('leaves a person who was disabled on their own that way while someone else can run it', async () => {
    const admin = await addUser(provider, { email: 'u@example.com' });
    const gone = await addUser(provider, { email: 'gone@example.com', organizationId: admin.organizationId, status: 'DISABLED' });
    await act(admin.organizationId, 'disable');
    await act(admin.organizationId, 'enable');
    expect((await provider.getUser(gone.id))!.status).toBe('DISABLED');
  });

  it('turns the admin back on if the organization would otherwise have none', async () => {
    const user = await addUser(provider, { email: 'u@example.com', status: 'DISABLED' });
    expect((await act(user.organizationId, 'enable')).status).toBe(200);
    expect((await provider.getUser(user.id))!.status).toBe('ACTIVE');
  });

  it('will not disable an organization that is not active, or enable one that is not disabled', async () => {
    const waiting = await pending();
    expect((await act(waiting.organizationId, 'disable')).status).toBe(409);
    expect((await act(waiting.organizationId, 'enable')).status).toBe(409);
    expect((await act(operator.organizationId, 'enable')).status).toBe(409);
  });

  it('will not let an operator disable their own organization', async () => {
    await addUser(provider, { email: 'second@example.com', isOperator: true });
    const res = await act(operator.organizationId, 'disable');
    expect(res.status).toBe(409);
    expect(res.text).toMatch(/your own/);
  });

  it('keeps at least one operator who can sign in, even if the others went since the request began', async () => {
    // The acting operator is always one, so this can only come up in a race; simulate it by having
    // the list of users show the target as the only operator left
    const second = await addUser(provider, { email: 'second@example.com', isOperator: true });
    vi.spyOn(provider, 'getUsers').mockResolvedValueOnce([second]);
    const res = await act(second.organizationId, 'disable');
    expect(res.status).toBe(409);
    expect(res.text).toMatch(/last active operator/);
    expect((await organizationOf(second)).status).toBe('ACTIVE');
  });

  it('404s for an organization that does not exist', async () => {
    for (const action of ['approve', 'reject', 'disable', 'enable']) {
      expect((await act('nobody', action)).status, action).toBe(404);
    }
  });
});

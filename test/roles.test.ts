import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { ApiRoutes } from '../routes/api';
import { requireSession, sessionMiddleware } from '../middleware/auth';
import { LocalDataProvider } from '../storage/providers';
import { hasRole, User, UserRole } from '../models/users';
import { addUser, Fixture, memoryProvider, seed, sessionCookieFor } from './helpers';

// What each role may do with its organization's data. Three people in one organization try every
// route there is; the list comes from the router itself, so a new route is covered without being
// added here, and fails these tests if readers can use it without that being written down below.

// Everything a reader may ask for. Anything else under /api needs a writer.
const READABLE = ['GET /menus', 'GET /menus/:menuId'];

let provider: LocalDataProvider;
let app: Express;
let fixture: Fixture;
let people: Record<UserRole, User>;
let cookies: Record<UserRole, string>;

beforeEach(async () => {
  provider = memoryProvider();
  const admin = await addUser(provider, { email: 'admin@example.com' });
  const { organizationId } = admin;
  people = {
    ADMIN: admin,
    WRITER: await addUser(provider, { email: 'writer@example.com', organizationId, role: 'WRITER' }),
    READER: await addUser(provider, { email: 'reader@example.com', organizationId, role: 'READER' }),
  };
  cookies = {
    ADMIN: await sessionCookieFor(provider, people.ADMIN),
    WRITER: await sessionCookieFor(provider, people.WRITER),
    READER: await sessionCookieFor(provider, people.READER),
  };
  fixture = await seed(provider.forOwner(organizationId));
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(provider));
  app.use(requireSession);
  app.use('/api', new ApiRoutes(provider).router);
});

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

// Every route as "METHOD /path", as registered
function routes(): string[] {
  const stack = new ApiRoutes(memoryProvider()).router.stack as any[];
  return stack
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route.path}`));
}

// Sends a route's request, with real IDs from the menu where the address takes one
function call(route: string, role: UserRole) {
  const [method, path] = route.split(' ');
  const ids: Record<string, string> = {
    menuId: fixture.menu.id!,
    sectionId: fixture.sections.drafts.id!,
    menuItemId: fixture.menuItems.hazyOnDrafts.id!,
    itemId: fixture.items.hazy.id!,
    breweryId: fixture.breweries.example.id!,
    containerId: fixture.containers.taster.id!,
    view: 'print',
  };
  const url = `/api${path.replace(/:(\w+)/g, (_, name) => ids[name])}`;
  return request(app)[method.toLowerCase() as Method](url).set('Cookie', cookies[role]);
}

// Everything the organization has, to show that a refused request changed nothing
async function snapshot() {
  const data = provider.forOwner(people.ADMIN.organizationId);
  return JSON.stringify([
    await data.getMenus(),
    await data.getSubMenusForMenu(fixture.menu.id!),
    await data.getMenuItemsForMenu(fixture.menu.id!),
    await data.getItems(),
    await data.getBreweries(),
    await data.getContainers(),
  ]);
}

it('orders the roles, each including the ones before it', () => {
  const roles: UserRole[] = ['READER', 'WRITER', 'ADMIN'];
  for (const [i, role] of roles.entries()) {
    for (const [j, minimum] of roles.entries()) expect(hasRole(role, minimum), `${role} >= ${minimum}`).toBe(i >= j);
  }
});

describe('every API route', () => {
  it('is found', () => {
    expect(routes().length).toBeGreaterThan(30);
    for (const route of READABLE) expect(routes()).toContain(route);
  });

  it('lets a reader only list and open menus, and changes nothing otherwise', async () => {
    const before = await snapshot();
    for (const route of routes()) {
      const res = await call(route, 'READER').send({ displayName: 'Changed', name: 'Changed' });
      expect(res.status, route).toBe(READABLE.includes(route) ? 200 : 403);
    }
    expect(await snapshot()).toBe(before);
  });

  it.each(['WRITER', 'ADMIN'] as const)('is open to a %s', async (role) => {
    for (const route of routes()) {
      // With an empty body most writes are refused as incomplete; what matters is that none is
      // refused for who's asking
      const res = await call(route, role).send({});
      expect(res.status, route).not.toBe(403);
      expect(res.status, route).toBeLessThan(500);
    }
  });
});

it('applies a change of role on the next request', async () => {
  const add = () => request(app).post('/api/menus').set('Cookie', cookies.WRITER).send({ displayName: 'Patio' });
  expect((await add()).status).toBe(201);
  await provider.updateUser(people.WRITER.id, { role: 'READER' });
  expect((await add()).status).toBe(403);
});

it('still says an unknown address does not exist', async () => {
  const res = await request(app).get('/api/nothing').set('Cookie', cookies.READER);
  expect(res.status).toBe(404);
});

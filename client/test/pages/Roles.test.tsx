import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { getSession } from '../../src/auth';
import { ADMIN, json, mockApi, READER, renderApp } from '../utils';
import { menu, menus } from '../fixtures';

// What the app offers each role. The server enforces it (test/roles.test.ts there).

describe('a reader', () => {
  it('sees the menus, with no way to add one or to reach the editing screens', async () => {
    mockApi({ 'GET /api/menus': json(menus) });
    const { user } = renderApp('/', { as: READER });
    expect(await screen.findByRole('link', { name: /Currently On Tap/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New menu' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByRole('link', { name: 'Account' })).toBeInTheDocument();
  });

  it('can view and download a menu, and nothing else', async () => {
    const sections = [{ ...menu.sections[0], itemCount: 3, inactiveCount: 1 }, menu.sections[1], menu.sections[2]];
    const server = mockApi({ 'GET /api/menus/m1': json({ ...menu, sections }) });
    renderApp('/menus/m1', { as: READER });
    expect(await screen.findByRole('heading', { name: 'Currently On Tap' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Print menu (PDF)' })).toHaveAttribute('href', '/menus/m1?format=print');
    expect(screen.getByRole('link', { name: 'Menu board images' })).toHaveAttribute('href', '/menus/m1?format=digital');

    expect(screen.getByText('Hazy Sequence, Pils')).toBeInTheDocument();
    expect(screen.getByText('Nothing on right now')).toBeInTheDocument();
    // Only what's showing is counted
    expect(screen.getByText('Drafts').nextElementSibling).toHaveTextContent('2');
    expect(screen.queryByRole('link', { name: /Drafts|Design/ })).not.toBeInTheDocument();
    for (const name of ['Rename', 'Reorder', 'Add section']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText('Default brewery')).not.toBeInTheDocument();
    expect(screen.queryByText('Menu logo')).not.toBeInTheDocument();
    // And nothing they'd be refused is asked for
    expect(server.requests.map((r) => r.path)).toEqual(['/api/menus/m1']);
  });

  it('has no digital menu heading when there are no board images to offer', async () => {
    mockApi({ 'GET /api/menus/m1': json({ ...menu, hasLogo: false, logo: null }) });
    renderApp('/menus/m1', { as: READER });
    await screen.findByRole('heading', { name: 'Currently On Tap' });
    expect(screen.queryByRole('heading', { name: 'Digital menu' })).not.toBeInTheDocument();
  });

  it.each([
    '/menus/m1/design/print',
    '/menus/m1/design/board',
    '/menus/m1/sections/s1',
    '/menus/m1/sections/s1/items/new',
    '/menus/m1/sections/s1/items/mi1',
    '/items',
    '/items/new',
    '/items/i1',
    '/breweries',
    '/breweries/b1',
    '/pour-sizes',
  ])('finds nothing at %s', async (path) => {
    const server = mockApi({});
    renderApp(path, { as: READER });
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(server.requests).toEqual([]);
  });
});

describe('a writer', () => {
  it('has the whole editing app', async () => {
    mockApi({ 'GET /api/menus': json(menus) });
    renderApp('/', { as: { ...READER, role: 'WRITER' } });
    expect(await screen.findByRole('button', { name: 'New menu' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });
});

describe('when the server refuses something', () => {
  it('asks who is signed in again, so a changed role catches up with the screen', async () => {
    const server = mockApi({
      'GET /api/menus': json(menus),
      'POST /api/menus': { status: 403, text: "You don't have permission to do that." },
      'GET /api/auth/me': json({ user: { ...ADMIN, role: 'READER' } }),
    });
    const { user } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'New menu' }));
    await user.type(screen.getByLabelText('Menu name'), 'Patio');
    await user.click(screen.getByRole('button', { name: 'Create menu' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'New menu' })).not.toBeInTheDocument());
    expect(server.calls('GET', '/api/auth/me')).toHaveLength(1);
    expect(getSession()).toMatchObject({ status: 'signedIn', user: { role: 'READER' } });
  });

  it('leaves the screen as it is if that cannot be asked', async () => {
    const server = mockApi({
      'GET /api/menus': json(menus),
      'POST /api/menus': { status: 403, text: "You don't have permission to do that." },
      'GET /api/auth/me': { status: 500 },
    });
    const { user } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'New menu' }));
    await user.type(screen.getByLabelText('Menu name'), 'Patio');
    await user.click(screen.getByRole('button', { name: 'Create menu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("You don't have permission");
    await waitFor(() => expect(server.calls('GET', '/api/auth/me')).toHaveLength(1));
    expect(getSession().status).toBe('signedIn');
  });
});

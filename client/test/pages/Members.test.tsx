import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { Member, OwnOrganization } from '../../src/api';
import { getSession } from '../../src/auth';
import { ADMIN, json, mockApi, READER, renderApp, status } from '../utils';

// The Members screen, and the screens invite and join links open.

const member = (id: string, email: string, overrides: Partial<Member> = {}): Member => ({
  id, email, displayName: null, role: 'READER', status: 'ACTIVE', isOperator: false, createdAt: '2026-12-01T12:00:00Z', ...overrides,
});
const me = member('u1', 'admin@example.com', { displayName: 'Admin', role: 'ADMIN', isOperator: true });
const newt = member('u5', 'newt@example.com', { status: 'PENDING' });
const sam = member('u6', 'sam@example.com', { role: 'WRITER' });
const organization = (overrides: Partial<OwnOrganization> = {}): OwnOrganization => ({
  id: 'o1', name: 'My taproom', hasJoinLink: false, members: [me, sam], invitations: [], ...overrides,
});

const open = (data: OwnOrganization = organization(), extra: Parameters<typeof mockApi>[0] = {}, as = ADMIN) => {
  const server = mockApi({ 'GET /api/organization': json(data), ...extra });
  return { server, ...renderApp('/members', { as }) };
};

describe('who sees the Members screen', () => {
  it.each(['READER', 'WRITER'] as const)('is not there for a %s', async (role) => {
    const server = mockApi({ 'GET /api/menus': json([]) });
    const { user, router } = renderApp('/', { as: { ...READER, role } });
    await user.click(await screen.findByRole('button', { name: 'More options' }));
    expect(screen.queryByRole('link', { name: /Members/ })).not.toBeInTheDocument();
    await router.navigate('/members');
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(server.calls('GET', '/api/organization')).toEqual([]);
  });

  it('is in the menu for admins, with how many are waiting to join', async () => {
    mockApi({ 'GET /api/menus': json([]), 'GET /api/organization': json(organization({ members: [me, newt] })) });
    const { user, location } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'More options (1 waiting for approval)' }));
    const link = screen.getByRole('link', { name: /Members/ });
    expect(link).toHaveTextContent('1 waiting');
    await user.click(link);
    expect(location().pathname).toBe('/members');
  });
});

describe('the Members screen', () => {
  it('approves someone with the role chosen, reader unless changed', async () => {
    const { server, user } = open(organization({ members: [me, newt] }), {
      'POST /api/organization/members/u5/approve': json(newt),
    });
    const role = await screen.findByLabelText('Role for newt@example.com');
    expect(role).toHaveValue('READER');
    await user.selectOptions(role, 'WRITER');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved newt@example.com')).toBeInTheDocument();
    expect(server.calls('POST', '/api/organization/members/u5/approve')[0].body).toEqual({ role: 'WRITER' });
  });

  it('asks before changing a role', async () => {
    const { server, user } = open(organization(), { 'PATCH /api/organization/members/u6/role': json(sam) });
    await user.selectOptions(await screen.findByLabelText('Role of sam@example.com'), 'ADMIN');
    const dialog = screen.getByRole('dialog', { name: 'Change role to Admin?' });
    expect(server.calls('PATCH', '/api/organization/members/u6/role')).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Change role' }));
    await waitFor(() => expect(server.calls('PATCH', '/api/organization/members/u6/role')[0]?.body).toEqual({ role: 'ADMIN' }));
  });

  it('offers nothing to do to yourself, and no disabling an operator unless you are one', async () => {
    const operator = member('u9', 'op@example.com', { isOperator: true, role: 'ADMIN' });
    open(organization({ members: [me, operator] }), {}, { ...ADMIN, isOperator: false });
    expect(await screen.findByLabelText('Role of op@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Role of Admin')).not.toBeInTheDocument();
  });

  it('makes an invite link to copy, keeping the secret after the #', async () => {
    const invitation = { id: 'i1', email: 'new@example.com', role: 'WRITER', createdAt: '2026-12-01T12:00:00Z', expiresAt: '2026-12-08T12:00:00Z' };
    const { server, user } = open(organization(), { 'POST /api/organization/invitations': json({ invitation, token: 'secret-token' }, 201) });
    await user.type(await screen.findByLabelText('Their email'), 'new@example.com');
    await user.selectOptions(screen.getByLabelText('Role for the invite'), 'WRITER');
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite link' });
    const link = `${window.location.origin}${import.meta.env.BASE_URL}invite#secret-token`;
    expect(within(dialog).getByLabelText('Invite link')).toHaveValue(link);
    expect(server.calls('POST', '/api/organization/invitations')[0].body).toEqual({ email: 'new@example.com', role: 'WRITER' });

    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    expect(write).toHaveBeenCalledWith(link);
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('revokes an invitation', async () => {
    const invitations = [{ id: 'i1', email: 'new@example.com', role: 'READER' as const, createdAt: '2026-12-01T12:00:00Z', expiresAt: '2026-12-08T12:00:00Z' }];
    const { server, user } = open(organization({ invitations }), { 'DELETE /api/organization/invitations/i1': status(204) });
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(server.calls('DELETE', '/api/organization/invitations/i1')).toHaveLength(1));
  });

  it('creates a join link, and turns one off after asking', async () => {
    const made = open(organization(), { 'POST /api/organization/join-link': json({ code: 'join-code' }, 201) });
    await made.user.click(await screen.findByRole('button', { name: 'Create join link' }));
    expect(within(await screen.findByRole('dialog', { name: 'Join link' })).getByLabelText('Join link')).toHaveValue(`${window.location.origin}${import.meta.env.BASE_URL}join#join-code`);
    made.unmount();

    const { server, user } = open(organization({ hasJoinLink: true }), { 'DELETE /api/organization/join-link': status(204) });
    await user.click(await screen.findByRole('button', { name: 'Turn off link' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Turn off the join link?' })).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(server.calls('DELETE', '/api/organization/join-link')).toHaveLength(1));
  });

  it('renames the organization, everywhere the name shows', async () => {
    const { user } = open(organization(), { 'PATCH /api/organization': json({ id: 'o1', name: 'Zymos' }) });
    await user.click(await screen.findByRole('button', { name: 'Rename organization' }));
    await user.clear(screen.getByLabelText('Organization name'));
    await user.type(screen.getByLabelText('Organization name'), 'Zymos');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(getSession()).toMatchObject({ user: { organization: { name: 'Zymos' } } }));
  });
});

describe('an invite link', () => {
  const lookup = json({ organizationName: 'Zymos', email: 'new@example.com', role: 'WRITER' });
  const fill = async (user: ReturnType<typeof renderApp>['user']) => {
    await user.type(await screen.findByLabelText('Password'), 'a-long-password');
    await user.type(screen.getByLabelText('Confirm password'), 'a-long-password');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
  };

  it('makes an account and goes straight in', async () => {
    const invited = { ...READER, email: 'new@example.com', role: 'WRITER' as const };
    const server = mockApi({
      'POST /api/auth/invite': lookup,
      'POST /api/auth/invite/accept': json({ user: invited }, 201),
      'GET /api/menus': json([]),
    });
    const { user, location } = renderApp('/invite#tok', { signedIn: false });
    expect(await screen.findByRole('heading', { name: 'Join Zymos' })).toBeInTheDocument();
    await fill(user);
    await waitFor(() => expect(location().pathname).toBe('/'));
    expect(getSession()).toEqual({ status: 'signedIn', user: invited });
    expect(server.calls('POST', '/api/auth/invite')[0].body).toEqual({ token: 'tok' });
    expect(server.calls('POST', '/api/auth/invite/accept')[0].body).toEqual({ token: 'tok', password: 'a-long-password', displayName: null });
  });

  it('says when it cannot be used', async () => {
    mockApi({ 'POST /api/auth/invite': { status: 404, text: "That invite link isn't valid any more. Ask for a new one." } });
    renderApp('/invite#old', { signedIn: false });
    expect(await screen.findByText(/isn't valid any more/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });

  it('asks someone already signed in to sign out first, and stays on the link', async () => {
    mockApi({ 'POST /api/auth/logout': status(204), 'POST /api/auth/invite': lookup });
    const { user, location } = renderApp('/invite#tok');
    await user.click(await screen.findByRole('button', { name: 'Sign out and continue' }));
    expect(await screen.findByRole('heading', { name: 'Join Zymos' })).toBeInTheDocument();
    expect(location().hash).toBe('#tok');
  });
});

describe('a join link', () => {
  it('sends a request that waits for an admin', async () => {
    const server = mockApi({
      'POST /api/auth/join': json({ organizationName: 'Zymos' }),
      'POST /api/auth/join/request': json({ status: 'pending' }, 202),
    });
    const { user } = renderApp('/join#code', { signedIn: false });
    await user.type(await screen.findByLabelText('Password'), 'a-long-password');
    await user.type(screen.getByLabelText('Confirm password'), 'a-long-password');
    await user.click(screen.getByRole('button', { name: 'Ask to join' }));
    expect(screen.getByRole('alert')).toHaveTextContent('valid email');
    await user.type(screen.getByLabelText('Email'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Ask to join' }));
    expect(await screen.findByRole('heading', { name: 'Request sent' })).toBeInTheDocument();
    expect(server.calls('POST', '/api/auth/join/request')[0].body).toEqual({ code: 'code', email: 'new@example.com', password: 'a-long-password', displayName: null });
    expect(getSession().status).toBe('signedOut');
  });
});

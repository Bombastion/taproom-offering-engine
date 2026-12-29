import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { OperatorOrganization, OrganizationMember } from '../../src/api';
import { getSession } from '../../src/auth';
import { json, MEMBER, mockApi, renderApp, status } from '../utils';

// Requesting an account, the Account screen, and the operator's Organizations screen.

type Handlers = Parameters<typeof mockApi>[0];
type User = ReturnType<typeof renderApp>['user'];

function organization(
  id: string,
  name: string,
  member: Partial<OrganizationMember> & { email: string },
  overrides: Partial<OperatorOrganization> = {},
): OperatorOrganization {
  const status = overrides.status ?? 'ACTIVE';
  return {
    id,
    name,
    status,
    createdAt: '2026-10-01T12:00:00Z',
    approvedAt: '2026-10-02T12:00:00Z',
    members: [{ id: `${id}-admin`, displayName: null, role: 'ADMIN', status, ...member }],
    ...overrides,
  };
}

const mine = organization('o1', 'My taproom', { email: 'admin@example.com', displayName: 'Admin' });
const newcomer = organization('o3', 'Newcomer Brewing', { email: 'newcomer@example.com', displayName: 'Newt' }, { status: 'PENDING', approvedAt: null });
const regular = organization('o4', 'Regular Ales', { email: 'regular@example.com' });
const closed = organization('o5', 'Closed Cellars', { email: 'gone@example.com' }, { status: 'DISABLED' });

function organizationList(organizations: OperatorOrganization[]) {
  const counts = { PENDING: 0, ACTIVE: 0, DISABLED: 0 };
  for (const o of organizations) counts[o.status]++;
  return json({ organizations, counts });
}

describe('requesting an account', () => {
  const fill = async (user: User, { password = 'a-long-password', confirm = password }: { password?: string; confirm?: string } = {}) => {
    await user.type(screen.getByLabelText('Organization name'), 'Newt Brewing');
    await user.type(screen.getByLabelText(/Your name/), 'Newt');
    await user.type(screen.getByLabelText('Email'), 'newt@example.com');
    await user.type(screen.getByLabelText('Password'), password);
    await user.type(screen.getByLabelText('Confirm password'), confirm);
  };

  it('is reachable from the sign-in screen', async () => {
    mockApi({});
    const { user, location } = renderApp('/login', { signedIn: false });
    await user.click(screen.getByRole('link', { name: 'Request one' }));
    expect(location().pathname).toBe('/signup');
    expect(screen.getByRole('heading', { name: 'Request an account' })).toBeInTheDocument();
  });

  it('is not offered when the server has requests turned off, and the screen explains', async () => {
    mockApi({ 'GET /api/auth/config': json({ signupEnabled: false }) });
    const login = renderApp('/login', { signedIn: false });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Request one' })).not.toBeInTheDocument());
    login.unmount();

    renderApp('/signup', { signedIn: false });
    expect(await screen.findByRole('heading', { name: 'Requests are closed' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  it('is still offered when the setting cannot be loaded', async () => {
    mockApi({ 'GET /api/auth/config': status(500) });
    renderApp('/login', { signedIn: false });
    expect(await screen.findByRole('link', { name: 'Request one' })).toBeInTheDocument();
  });

  it('shows the server\'s message if it refuses a request that was made anyway', async () => {
    mockApi({ 'POST /api/auth/signup': { status: 403, text: 'Account requests are turned off.' } });
    const { user } = renderApp('/signup', { signedIn: false });
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Account requests are turned off.');
  });

  it('sends the request and says it has to be approved, without signing in', async () => {
    const server = mockApi({ 'POST /api/auth/signup': json({ status: 'pending' }, 202) });
    const { user } = renderApp('/signup', { signedIn: false });
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    expect(await screen.findByRole('heading', { name: 'Request sent' })).toBeInTheDocument();
    expect(screen.getByText(/needs to be approved/)).toBeInTheDocument();
    expect(server.calls('POST', '/api/auth/signup')[0].body).toEqual({ email: 'newt@example.com', password: 'a-long-password', displayName: 'Newt', organizationName: 'Newt Brewing' });
    expect(getSession().status).toBe('signedOut');
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  it('sends no name when none is given', async () => {
    const server = mockApi({ 'POST /api/auth/signup': json({ status: 'pending' }, 202) });
    const { user } = renderApp('/signup', { signedIn: false });
    await user.type(screen.getByLabelText('Organization name'), 'Newt Brewing');
    await user.type(screen.getByLabelText('Email'), 'newt@example.com');
    await user.type(screen.getByLabelText('Password'), 'a-long-password');
    await user.type(screen.getByLabelText('Confirm password'), 'a-long-password');
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    await screen.findByRole('heading', { name: 'Request sent' });
    expect(server.calls('POST', '/api/auth/signup')[0].body).toMatchObject({ displayName: null });
  });

  it.each([
    ['a missing email', undefined, 'a-long-password', 'a-long-password', 'Enter a valid email address.'],
    ['a short password', 'newt@example.com', 'short', 'short', 'at least 10 characters'],
    ['passwords that differ', 'newt@example.com', 'a-long-password', 'another-long-one', "don't match"],
  ])('catches %s before asking the server', async (_what, email, password, confirm, message) => {
    const server = mockApi({});
    const { user } = renderApp('/signup', { signedIn: false });
    await user.type(screen.getByLabelText('Organization name'), 'Newt Brewing');
    if (email) await user.type(screen.getByLabelText('Email'), email);
    await user.type(screen.getByLabelText('Password'), password);
    await user.type(screen.getByLabelText('Confirm password'), confirm);
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(server.calls('POST', '/api/auth/signup')).toEqual([]);
  });

  it("shows the server's reason when it refuses, and lets the person try again", async () => {
    mockApi({ 'POST /api/auth/signup': { status: 429, text: 'Too many account requests from this address. Please try again later.' } });
    const { user } = renderApp('/signup', { signedIn: false });
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many account requests');
    expect(screen.getByRole('button', { name: 'Request account' })).toBeEnabled();
  });

  it('asks for an organization name before asking the server', async () => {
    const server = mockApi({});
    const { user } = renderApp('/signup', { signedIn: false });
    await user.type(screen.getByLabelText('Organization name'), '   ');
    await user.click(screen.getByRole('button', { name: 'Request account' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the name of your organization.');
    expect(server.calls('POST', '/api/auth/signup')).toEqual([]);
  });

  it('skips the screen when already signed in', async () => {
    mockApi({ 'GET /api/menus': json([]) });
    const { location } = renderApp('/signup');
    await waitFor(() => expect(location().pathname).toBe('/'));
  });
});

describe('the Account screen', () => {
  it('shows who is signed in', async () => {
    mockApi({});
    renderApp('/account', { as: MEMBER });
    expect(await screen.findByRole('heading', { name: 'member@example.com' })).toBeInTheDocument();
    expect(screen.getByText('Other Brewing')).toBeInTheDocument();
    expect(screen.getByText('Reader')).toBeInTheDocument();
  });

  it('changes the password and clears the form', async () => {
    const server = mockApi({ 'POST /api/auth/password': status(204) });
    const { user } = renderApp('/account', { as: MEMBER });
    await user.type(await screen.findByLabelText('Current password'), 'old-password');
    await user.type(screen.getByLabelText('New password'), 'a-brand-new-password');
    await user.type(screen.getByLabelText('Confirm new password'), 'a-brand-new-password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(server.calls('POST', '/api/auth/password')[0].body).toEqual({ currentPassword: 'old-password', newPassword: 'a-brand-new-password' });
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(getSession().status).toBe('signedIn');
  });

  it('says so when the current password is wrong, and stays signed in', async () => {
    mockApi({ 'POST /api/auth/password': { status: 403, text: 'Your current password is incorrect.' } });
    const { user } = renderApp('/account', { as: MEMBER });
    await user.type(await screen.findByLabelText('Current password'), 'wrong');
    await user.type(screen.getByLabelText('New password'), 'a-brand-new-password');
    await user.type(screen.getByLabelText('Confirm new password'), 'a-brand-new-password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your current password is incorrect.');
    expect(getSession().status).toBe('signedIn');
  });

  it.each([
    ['no current password', '', 'a-brand-new-password', 'a-brand-new-password', 'Enter your current password.'],
    ['a short new password', 'old', 'short', 'short', 'at least 10 characters'],
    ['new passwords that differ', 'old', 'a-brand-new-password', 'something-different', "don't match"],
  ])('catches %s before asking the server', async (_what, current, next, confirm, message) => {
    const server = mockApi({});
    const { user } = renderApp('/account', { as: MEMBER });
    if (current) await user.type(await screen.findByLabelText('Current password'), current);
    await user.type(await screen.findByLabelText('New password'), next);
    await user.type(screen.getByLabelText('Confirm new password'), confirm);
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(server.calls('POST', '/api/auth/password')).toEqual([]);
  });

  it('signs out', async () => {
    const server = mockApi({ 'POST /api/auth/logout': status(204) });
    const { user, location } = renderApp('/account', { as: MEMBER });
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(location().pathname).toBe('/login'));
    expect(server.calls('POST', '/api/auth/logout')).toHaveLength(1);
  });

  it('is in the More menu for everyone', async () => {
    mockApi({ 'GET /api/menus': json([]) });
    const { user, location } = renderApp('/', { as: MEMBER });
    await user.click(await screen.findByRole('button', { name: 'More options' }));
    await user.click(screen.getByRole('link', { name: 'Account' }));
    expect(location().pathname).toBe('/account');
  });
});

describe('who sees the Organizations screen', () => {
  it.each([
    ['someone who is not an operator', MEMBER],
    ["an organization's admin who is not an operator", { ...MEMBER, role: 'ADMIN' as const }],
  ])('is hidden from %s: not in the menu, not asked of the server, and not found by address', async (_who, who) => {
    const server = mockApi({ 'GET /api/menus': json([]) });
    const { user, router } = renderApp('/', { as: who });
    await user.click(await screen.findByRole('button', { name: 'More options' }));
    expect(screen.queryByRole('link', { name: /Organizations/ })).not.toBeInTheDocument();
    expect(server.calls('GET', '/api/operator/organizations')).toEqual([]);

    await router.navigate('/organizations');
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(server.calls('GET', '/api/operator/organizations')).toEqual([]);
  });

  it('is in the menu for operators, with how many are waiting', async () => {
    mockApi({ 'GET /api/menus': json([]), 'GET /api/operator/organizations': organizationList([mine, newcomer]) });
    const { user, location } = renderApp('/');
    const more = await screen.findByRole('button', { name: 'More options (1 waiting for approval)' });
    await user.click(more);
    const link = screen.getByRole('link', { name: /Organizations/ });
    expect(link).toHaveTextContent('1 waiting');
    await user.click(link);
    expect(location().pathname).toBe('/organizations');
  });

  it('shows no badge when nobody is waiting', async () => {
    mockApi({ 'GET /api/menus': json([]), 'GET /api/operator/organizations': organizationList([mine, regular]) });
    renderApp('/');
    expect(await screen.findByRole('button', { name: 'More options' })).toBeInTheDocument();
  });
});

describe('the Organizations screen', () => {
  const open = (organizations: OperatorOrganization[], extra: Handlers = {}) => {
    const server = mockApi({ 'GET /api/operator/organizations': organizationList(organizations), ...extra });
    return { server, ...renderApp('/organizations') };
  };
  const path = (id: string, action: string) => `/api/operator/organizations/${id}/${action}`;

  it('opens on the pending requests, with counts on each tab and who asked', async () => {
    open([mine, newcomer, regular, closed]);
    expect(await screen.findByText('Newcomer Brewing')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Pending (1)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Active (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Disabled (1)' })).toBeInTheDocument();
    expect(screen.getByText('Newt (newcomer@example.com)')).toBeInTheDocument();
    expect(screen.queryByText('Regular Ales')).not.toBeInTheDocument();
  });

  it("opens on the active ones when nobody is waiting, marking the operator's own", async () => {
    open([mine, regular]);
    expect(await screen.findByText('Regular Ales')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Active (2)' })).toHaveAttribute('aria-selected', 'true');
    const own = screen.getByText('My taproom').closest('.card') as HTMLElement;
    expect(within(own).getByText('Yours')).toBeInTheDocument();
    // An operator can't turn off their own
    expect(within(own).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says so when a tab is empty', async () => {
    const { user } = open([mine]);
    await screen.findByRole('tab', { name: 'Pending (0)' });
    await user.click(screen.getByRole('tab', { name: 'Disabled (0)' }));
    expect(screen.getByText('No disabled organizations.')).toBeInTheDocument();
  });

  it('approves a request right away', async () => {
    let approved = false;
    const server = mockApi({
      'GET /api/operator/organizations': () => organizationList(approved ? [mine, { ...newcomer, status: 'ACTIVE' }] : [mine, newcomer]),
      [`POST ${path('o3', 'approve')}`]: () => {
        approved = true;
        return json({ ...newcomer, status: 'ACTIVE' });
      },
    });
    const { user } = renderApp('/organizations');
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved Newcomer Brewing')).toBeInTheDocument();
    expect(server.calls('POST', path('o3', 'approve'))).toHaveLength(1);
    // The request moved out of the pending tab
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Pending (0)' })).toBeInTheDocument());
  });

  it('asks before rejecting, then rejects', async () => {
    const { server, user } = open([mine, newcomer], {
      [`POST ${path('o3', 'reject')}`]: json({ ...newcomer, status: 'DISABLED' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject this request?' });
    expect(server.calls('POST', path('o3', 'reject'))).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(server.calls('POST', path('o3', 'reject'))).toHaveLength(1));
    expect(await screen.findByText('Rejected Newcomer Brewing')).toBeInTheDocument();
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const { server, user } = open([mine, regular]);
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Disable this organization?' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(server.calls('POST', path('o4', 'disable'))).toEqual([]);
  });

  it('disables an active organization after confirming', async () => {
    const { server, user } = open([mine, regular], {
      [`POST ${path('o4', 'disable')}`]: json({ ...regular, status: 'DISABLED' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Disable this organization?' })).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(server.calls('POST', path('o4', 'disable'))).toHaveLength(1));
    expect(await screen.findByText('Disabled Regular Ales')).toBeInTheDocument();
  });

  it('enables a disabled organization', async () => {
    const { server, user } = open([mine, closed], {
      [`POST ${path('o5', 'enable')}`]: json({ ...closed, status: 'ACTIVE' }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Disabled (1)' }));
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await waitFor(() => expect(server.calls('POST', path('o5', 'enable'))).toHaveLength(1));
    expect(await screen.findByText('Enabled Closed Cellars')).toBeInTheDocument();
  });

  it("shows the server's reason when it refuses, and refreshes in case the list was stale", async () => {
    const { server, user } = open([mine, newcomer], {
      [`POST ${path('o3', 'approve')}`]: { status: 409, text: 'That organization is not waiting for approval.' },
    });
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('That organization is not waiting for approval.')).toBeInTheDocument();
    await waitFor(() => expect(server.calls('GET', '/api/operator/organizations').length).toBeGreaterThan(1));
  });

  it('shows a load error and retries', async () => {
    let attempts = 0;
    mockApi({ 'GET /api/operator/organizations': () => (++attempts === 1 ? status(500) : organizationList([mine, regular])) });
    const { user } = renderApp('/organizations');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Regular Ales')).toBeInTheDocument();
  });
});

import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, Member, OrganizationStatus, OwnOrganization, Role } from '../api';
import { ROLE_NAMES, setSignedIn, useSessionState } from '../auth';
import { ORGANIZATION_KEY, useOwnOrganization } from '../useMembers';
import { ORGANIZATIONS_KEY } from '../useOrganizations';
import { PageHeader, Screen } from '../components/Screen';
import { Loading, LoadError } from '../components/QueryState';
import { ConfirmSheet, NameSheet, Sheet } from '../components/Sheet';
import { appLink, CopyLink } from '../components/CopyLink';
import { useToast } from '../components/Toast';

const TABS: { status: OrganizationStatus; label: string; empty: string }[] = [
  { status: 'PENDING', label: 'Pending', empty: 'Nobody is waiting to join.' },
  { status: 'ACTIVE', label: 'Active', empty: 'No active members.' },
  { status: 'DISABLED', label: 'Disabled', empty: 'No disabled members.' },
];

const ROLES: Role[] = ['READER', 'WRITER', 'ADMIN'];

const ROLE_HELP = 'Readers view and download menus. Writers also edit them. Admins also manage members.';

function nameOf(member: Member): string {
  return member.displayName || member.email;
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function RoleSelect({ label, value, disabled, onChange }: { label: string; value: Role; disabled?: boolean; onChange: (role: Role) => void }) {
  return (
    <select className="field" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Role)}>
      {ROLES.map((role) => (
        <option key={role} value={role}>{ROLE_NAMES[role]}</option>
      ))}
    </select>
  );
}

// What a confirmation sheet is asking about
type Confirming =
  | { kind: 'reject' | 'disable'; member: Member }
  | { kind: 'role'; member: Member; role: Role }
  | { kind: 'replace-join-link' | 'remove-join-link' };

// Admins only (see RequireAdmin in app.tsx): who's in your organization and how to get in.
export function MembersPage() {
  const organization = useOwnOrganization();
  return (
    <Screen barTitle="Members" parent="/">
      <div className="page">
        {organization.isPending && <Loading />}
        {organization.isError && <LoadError error={organization.error} onRetry={() => organization.refetch()} />}
        {organization.data && <Members organization={organization.data} />}
      </div>
    </Screen>
  );
}

function Members({ organization }: { organization: OwnOrganization }) {
  const session = useSessionState();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<OrganizationStatus | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [renaming, setRenaming] = useState(false);
  // The role each person waiting will be given; readers unless changed
  const [approveAs, setApproveAs] = useState<Record<string, Role>>({});
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('READER');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  // A link just made. The server can't show it again, so it stays up until dismissed.
  const [link, setLink] = useState<{ title: string; note: string; url: string } | null>(null);

  const me = session.status === 'signedIn' ? session.user : null;
  const counts = { PENDING: 0, ACTIVE: 0, DISABLED: 0 };
  for (const member of organization.members) counts[member.status]++;
  const shown: OrganizationStatus = tab ?? (counts.PENDING > 0 ? 'PENDING' : 'ACTIVE');
  const list = organization.members.filter((member) => member.status === shown);
  if (shown !== 'PENDING') list.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

  const refresh = () => queryClient.invalidateQueries({ queryKey: ORGANIZATION_KEY });

  const run = async (id: string, action: () => Promise<unknown>, done: string) => {
    setBusyId(id);
    try {
      await action();
      await refresh();
      toast(done);
    } catch (e) {
      toast(errorMessage(e), 'error');
      // The list may be out of date (somebody else got there first)
      void refresh();
    } finally {
      setBusyId(null);
    }
  };

  // For the confirmation sheets, which show any error themselves
  const confirmed = async (action: () => Promise<unknown>, done: string) => {
    await action();
    await refresh();
    setConfirming(null);
    toast(done);
  };

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setInviteError('Enter a valid email address.');
      return;
    }
    setInviting(true);
    setInviteError(null);
    try {
      const { invitation, token } = await api.createInvitation(email.trim(), inviteRole);
      setLink({
        title: 'Invite link',
        note: `Send this to ${invitation.email} yourself. It works once, for 7 days, and can't be shown again.`,
        url: appLink('invite', token),
      });
      setEmail('');
      await refresh();
    } catch (e) {
      setInviteError(errorMessage(e));
    } finally {
      setInviting(false);
    }
  };

  const makeJoinLink = async () => {
    const { code } = await api.createJoinLink();
    setLink({
      title: 'Join link',
      note: "Share this with your staff. Each person who uses it waits for an admin to approve them. It can't be shown again.",
      url: appLink('join', code),
    });
  };

  return (
    <>
      <PageHeader eyebrow="Members" title={organization.name} sub={ROLE_HELP} />
      <button type="button" className="btn-secondary" onClick={() => setRenaming(true)}>
        Rename organization
      </button>

      <div className="chip-row" role="tablist" aria-label="Members">
        {TABS.map(({ status, label }) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={shown === status}
            className={`chip${shown === status ? ' chip-on' : ''}`}
            onClick={() => setTab(status)}
          >
            {label} ({counts[status]})
          </button>
        ))}
      </div>

      <div className="stack-sm">
        {list.length === 0 && <div className="empty">{TABS.find((t) => t.status === shown)!.empty}</div>}
        {list.map((member) => {
          const isMe = member.id === me?.id;
          const busy = busyId === member.id;
          const name = nameOf(member);
          return (
            <div key={member.id} className="card card-top user-card">
              <div className="card-main">
                <div className="card-title-row">
                  <div className="card-title">{name}</div>
                  {member.status !== 'PENDING' && <span className="badge">{ROLE_NAMES[member.role]}</span>}
                  {isMe && <span className="badge badge-quiet">You</span>}
                </div>
                {member.displayName && <div className="card-meta">{member.email}</div>}
                {member.status === 'PENDING' && <div className="card-meta">Asked to join {day(member.createdAt)}</div>}
                {!isMe && (
                  <div className="user-actions">
                    {member.status === 'PENDING' && (
                      <>
                        <RoleSelect
                          label={`Role for ${name}`}
                          value={approveAs[member.id] ?? 'READER'}
                          disabled={busy}
                          onChange={(role) => setApproveAs((chosen) => ({ ...chosen, [member.id]: role }))}
                        />
                        <button type="button" className="chip chip-accent" disabled={busy} onClick={() => run(member.id, () => api.approveMember(member.id, approveAs[member.id] ?? 'READER'), `Approved ${name}`)}>
                          Approve
                        </button>
                        <button type="button" className="chip chip-danger" disabled={busy} onClick={() => setConfirming({ kind: 'reject', member })}>
                          Reject
                        </button>
                      </>
                    )}
                    {member.status === 'ACTIVE' && (
                      <>
                        <RoleSelect label={`Role of ${name}`} value={member.role} disabled={busy} onChange={(role) => setConfirming({ kind: 'role', member, role })} />
                        {/* Only an operator can turn off an operator */}
                        {(!member.isOperator || me?.isOperator) && (
                          <button type="button" className="chip chip-danger" disabled={busy} onClick={() => setConfirming({ kind: 'disable', member })}>
                            Disable
                          </button>
                        )}
                      </>
                    )}
                    {member.status === 'DISABLED' && (
                      <button type="button" className="chip chip-accent" disabled={busy} onClick={() => run(member.id, () => api.enableMember(member.id), `Enabled ${name}`)}>
                        Enable
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <form className="panel stack-sm" onSubmit={invite} noValidate aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="section-title">Invite someone</h2>
        <label className="field-label">
          Their email
          <input className="field" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" autoCapitalize="none" />
        </label>
        <RoleSelect label="Role for the invite" value={inviteRole} onChange={setInviteRole} />
        {inviteError && <p className="form-error" role="alert">{inviteError}</p>}
        <button type="submit" className="btn-primary" disabled={inviting}>
          {inviting ? 'Creating…' : 'Create invite link'}
        </button>
        <p className="muted-sm">The app doesn't send email: you'll get a link to send them.</p>
      </form>

      {organization.invitations.length > 0 && (
        <section className="stack-sm" aria-labelledby="invitations-heading">
          <h2 id="invitations-heading" className="section-title">Waiting to be accepted</h2>
          {organization.invitations.map((invitation) => (
            <div key={invitation.id} className="card card-top user-card">
              <div className="card-main">
                <div className="card-title-row">
                  <div className="card-title">{invitation.email}</div>
                  <span className="badge">{ROLE_NAMES[invitation.role]}</span>
                </div>
                <div className="card-meta">Expires {day(invitation.expiresAt)}</div>
                <div className="user-actions">
                  <button
                    type="button"
                    className="chip chip-danger"
                    disabled={busyId === invitation.id}
                    onClick={() => run(invitation.id, () => api.revokeInvitation(invitation.id), `Revoked the invite for ${invitation.email}`)}
                  >
                    Revoke
                  </button>
                </div>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="panel stack-sm" aria-labelledby="join-link-heading">
        <h2 id="join-link-heading" className="section-title">Join link</h2>
        <p className="muted-sm">
          {organization.hasJoinLink
            ? "A join link is on. Anyone who has it can ask to join; you approve each person."
            : 'One link for your whole staff. Anyone who has it can ask to join; you approve each person.'}
        </p>
        {organization.hasJoinLink ? (
          <>
            <button type="button" className="btn-secondary" onClick={() => setConfirming({ kind: 'replace-join-link' })}>
              Replace link
            </button>
            <button type="button" className="btn-secondary" onClick={() => setConfirming({ kind: 'remove-join-link' })}>
              Turn off link
            </button>
          </>
        ) : (
          <button type="button" className="btn-secondary" disabled={busyId === 'join-link'} onClick={() => run('join-link', makeJoinLink, 'Join link is on')}>
            Create join link
          </button>
        )}
      </section>

      {renaming && (
        <NameSheet
          title="Rename organization"
          label="Organization name"
          initialValue={organization.name}
          submitLabel="Save name"
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            const renamed = await api.renameOrganization(name);
            // The Account screen reads the name from the session, and operators list it too
            if (me) setSignedIn({ ...me, organization: renamed });
            await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY })]);
            setRenaming(false);
            toast('Organization renamed');
          }}
        />
      )}

      {link && (
        <Sheet title={link.title} onClose={() => setLink(null)}>
          <div className="sheet-body stack">
            <p className="muted">{link.note}</p>
            <CopyLink label={link.title} link={link.url} />
            <button type="button" className="btn-secondary" onClick={() => setLink(null)}>
              Done
            </button>
          </div>
        </Sheet>
      )}

      {confirming?.kind === 'reject' && (
        <ConfirmSheet
          title="Reject this request?"
          message={`${nameOf(confirming.member)} won't be able to sign in, and ${confirming.member.email} can't be used to ask again. You can still enable the account later.`}
          confirmLabel="Reject"
          onClose={() => setConfirming(null)}
          onConfirm={() => confirmed(() => api.rejectMember(confirming.member.id), `Rejected ${nameOf(confirming.member)}`)}
        />
      )}
      {confirming?.kind === 'disable' && (
        <ConfirmSheet
          title="Disable this account?"
          message={`${nameOf(confirming.member)} will be signed out and won't be able to sign in. You can enable the account again.`}
          confirmLabel="Disable"
          onClose={() => setConfirming(null)}
          onConfirm={() => confirmed(() => api.disableMember(confirming.member.id), `Disabled ${nameOf(confirming.member)}`)}
        />
      )}
      {confirming?.kind === 'role' && (
        <ConfirmSheet
          title={`Change role to ${ROLE_NAMES[confirming.role]}?`}
          message={`${nameOf(confirming.member)} is now ${ROLE_NAMES[confirming.member.role]}. ${ROLE_HELP}`}
          confirmLabel="Change role"
          tone="primary"
          onClose={() => setConfirming(null)}
          onConfirm={() => confirmed(() => api.setMemberRole(confirming.member.id, confirming.role), `${nameOf(confirming.member)} is now ${ROLE_NAMES[confirming.role]}`)}
        />
      )}
      {confirming?.kind === 'replace-join-link' && (
        <ConfirmSheet
          title="Replace the join link?"
          message="The current link stops working. People already waiting aren't affected."
          confirmLabel="Replace"
          tone="primary"
          onClose={() => setConfirming(null)}
          onConfirm={() => confirmed(makeJoinLink, 'Join link replaced')}
        />
      )}
      {confirming?.kind === 'remove-join-link' && (
        <ConfirmSheet
          title="Turn off the join link?"
          message="Nobody else will be able to use it. People already waiting aren't affected."
          confirmLabel="Turn off"
          onClose={() => setConfirming(null)}
          onConfirm={() => confirmed(() => api.removeJoinLink(), 'Join link turned off')}
        />
      )}
    </>
  );
}

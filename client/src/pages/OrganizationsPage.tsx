import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, OperatorOrganization, OrganizationStatus } from '../api';
import { useSessionState } from '../auth';
import { ORGANIZATIONS_KEY, useOrganizations } from '../useOrganizations';
import { PageHeader, Screen } from '../components/Screen';
import { Loading, LoadError } from '../components/QueryState';
import { ConfirmSheet } from '../components/Sheet';
import { useToast } from '../components/Toast';

const TABS: { status: OrganizationStatus; label: string; empty: string }[] = [
  { status: 'PENDING', label: 'Pending', empty: 'Nobody is waiting for approval.' },
  { status: 'ACTIVE', label: 'Active', empty: 'No active organizations.' },
  { status: 'DISABLED', label: 'Disabled', empty: 'No disabled organizations.' },
];

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// What a confirmation sheet is asking about
type Pending = { kind: 'reject' | 'disable'; organization: OperatorOrganization };

// Operators only (see RequireOperator in app.tsx): approving requests and turning organizations
// off and on. Operators don't get to see anyone's menus or items; this is all the extra they can do.
export function OrganizationsPage() {
  const organizations = useOrganizations();
  const session = useSessionState();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<OrganizationStatus | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Pending | null>(null);

  const mine = session.status === 'signedIn' ? session.user.organization.id : null;
  const counts = organizations.data?.counts;
  // Opens on the pending requests when there are any, since that's what an operator comes here for
  const shown: OrganizationStatus = tab ?? ((counts?.PENDING ?? 0) > 0 ? 'PENDING' : 'ACTIVE');
  const list = organizations.data?.organizations.filter((o) => o.status === shown) ?? [];
  // Newest requests last, as they came in; the others by name
  if (shown !== 'PENDING') list.sort((a, b) => a.name.localeCompare(b.name));

  const refresh = () => queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY });

  const run = async (organization: OperatorOrganization, action: () => Promise<unknown>, done: string) => {
    setBusyId(organization.id);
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

  return (
    <Screen barTitle="Organizations" parent="/">
      <div className="page">
        <PageHeader eyebrow="Operator" title="Organizations" sub="Approve requests for new organizations and manage who can sign in. Each has its own menus, items and pour sizes, which you can't see from here." />

        {organizations.isPending && <Loading />}
        {organizations.isError && <LoadError error={organizations.error} onRetry={() => organizations.refetch()} />}
        {organizations.data && (
          <>
            <div className="chip-row" role="tablist" aria-label="Organizations">
              {TABS.map(({ status, label }) => (
                <button
                  key={status}
                  type="button"
                  role="tab"
                  aria-selected={shown === status}
                  className={`chip${shown === status ? ' chip-on' : ''}`}
                  onClick={() => setTab(status)}
                >
                  {label} ({organizations.data.counts[status]})
                </button>
              ))}
            </div>

            <div className="stack-sm">
              {list.length === 0 && <div className="empty">{TABS.find((t) => t.status === shown)!.empty}</div>}
              {list.map((organization) => {
                const isMine = organization.id === mine;
                const busy = busyId === organization.id;
                const { name } = organization;
                return (
                  <div key={organization.id} className="card card-top user-card">
                    <div className="card-main">
                      <div className="card-title-row">
                        <div className="card-title">{name}</div>
                        {isMine && <span className="badge badge-quiet">Yours</span>}
                      </div>
                      {organization.members.map((member) => (
                        <div key={member.id} className="card-meta">
                          {member.displayName ? `${member.displayName} (${member.email})` : member.email}
                        </div>
                      ))}
                      <div className="card-meta">
                        {organization.status === 'PENDING' || !organization.approvedAt ? `Requested ${day(organization.createdAt)}` : `Approved ${day(organization.approvedAt)}`}
                      </div>
                      {!isMine && (
                        <div className="user-actions">
                          {organization.status === 'PENDING' && (
                            <>
                              <button type="button" className="chip chip-accent" disabled={busy} onClick={() => run(organization, () => api.approveOrganization(organization.id), `Approved ${name}`)}>
                                Approve
                              </button>
                              <button type="button" className="chip chip-danger" disabled={busy} onClick={() => setConfirming({ kind: 'reject', organization })}>
                                Reject
                              </button>
                            </>
                          )}
                          {organization.status === 'ACTIVE' && (
                            <button type="button" className="chip chip-danger" disabled={busy} onClick={() => setConfirming({ kind: 'disable', organization })}>
                              Disable
                            </button>
                          )}
                          {organization.status === 'DISABLED' && (
                            <button type="button" className="chip chip-accent" disabled={busy} onClick={() => run(organization, () => api.enableOrganization(organization.id), `Enabled ${name}`)}>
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
          </>
        )}
      </div>

      {confirming?.kind === 'reject' && (
        <ConfirmSheet
          title="Reject this request?"
          message={`Nobody will be able to sign in to ${confirming.organization.name}, and the email that asked can't be used to ask again. You can still enable it later.`}
          confirmLabel="Reject"
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await api.rejectOrganization(confirming.organization.id);
            await refresh();
            setConfirming(null);
            toast(`Rejected ${confirming.organization.name}`);
          }}
        />
      )}
      {confirming?.kind === 'disable' && (
        <ConfirmSheet
          title="Disable this organization?"
          message={`Everyone in ${confirming.organization.name} will be signed out and won't be able to sign in. Its menus and items are kept, and you can enable it again.`}
          confirmLabel="Disable"
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await api.disableOrganization(confirming.organization.id);
            await refresh();
            setConfirming(null);
            toast(`Disabled ${confirming.organization.name}`);
          }}
        />
      )}
    </Screen>
  );
}

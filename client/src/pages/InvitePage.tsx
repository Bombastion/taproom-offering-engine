import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { ROLE_NAMES, setSignedIn } from '../auth';
import { LinkCard, SignedOutOnly } from '../components/LinkScreen';
import { NewAccountForm } from '../components/NewAccountForm';
import { Loading } from '../components/QueryState';

// Where an invite link leads: choosing a password makes the account, already approved.
export function InvitePage() {
  const token = useLocation().hash.slice(1);
  const [accepted, setAccepted] = useState(false);
  if (accepted) return <Navigate to="/" replace />;
  return (
    <SignedOutOnly>
      <Invite token={token} onAccepted={() => setAccepted(true)} />
    </SignedOutOnly>
  );
}

function Invite({ token, onAccepted }: { token: string; onAccepted: () => void }) {
  const queryClient = useQueryClient();
  const invite = useQuery({ queryKey: ['invite', token], queryFn: () => api.invite(token), retry: false });

  if (invite.isPending) return <Loading />;
  if (invite.isError) {
    return (
      <LinkCard title="Can't use this link" sub={errorMessage(invite.error)}>
        <Link to="/login" className="btn-primary">Back to sign in</Link>
      </LinkCard>
    );
  }
  const { organizationName, email, role } = invite.data;
  return (
    <LinkCard title={`Join ${organizationName}`} sub={`You've been invited as a ${ROLE_NAMES[role].toLowerCase()}. You'll sign in with ${email}.`}>
      <NewAccountForm
        submitLabel="Create account"
        onSubmit={async (password, displayName) => {
          const { user } = await api.acceptInvite(token, password, displayName);
          onAccepted();
          queryClient.clear();
          setSignedIn(user);
        }}
      />
    </LinkCard>
  );
}

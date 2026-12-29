import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { LinkCard, SignedOutOnly } from '../components/LinkScreen';
import { NewAccountForm } from '../components/NewAccountForm';
import { Loading } from '../components/QueryState';

// Where an organization's join link leads: asking to be let in, which an admin then approves.
export function JoinPage() {
  const code = useLocation().hash.slice(1);
  return (
    <SignedOutOnly>
      <Join code={code} />
    </SignedOutOnly>
  );
}

function Join({ code }: { code: string }) {
  const join = useQuery({ queryKey: ['join', code], queryFn: () => api.joinLink(code), retry: false });
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const back = <Link to="/login" className="btn-primary">Back to sign in</Link>;

  if (join.isPending) return <Loading />;
  if (join.isError) return <LinkCard title="Can't use this link" sub={errorMessage(join.error)}>{back}</LinkCard>;
  const { organizationName } = join.data;
  if (sent) {
    return (
      <LinkCard title="Request sent" sub={`An admin of ${organizationName} needs to approve you before you can sign in. There's no email about it, so try signing in later.`}>
        {back}
      </LinkCard>
    );
  }
  return (
    <LinkCard title={`Join ${organizationName}`} sub="An admin will review your request. You can sign in once it's approved.">
      <NewAccountForm
        submitLabel="Ask to join"
        validate={() => (/^\S+@\S+\.\S+$/.test(email.trim()) ? null : 'Enter a valid email address.')}
        onSubmit={async (password, displayName) => {
          await api.requestToJoin(code, email.trim(), password, displayName);
          setSent(true);
        }}
      >
        <label className="field-label">
          Email
          <input className="field" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoCapitalize="none" />
        </label>
      </NewAccountForm>
    </LinkCard>
  );
}

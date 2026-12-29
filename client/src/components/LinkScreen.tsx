import { ReactNode } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { setSignedOut } from '../auth';
import { retrySession, useSession } from '../session';
import { MugIcon } from './Icons';
import { Loading, LoadError } from './QueryState';
import { useToast } from './Toast';

// The frame for the screens an invite or join link opens, which look like the sign-in screen
export function LinkCard({ title, sub, children }: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand-mark brand-mark-lg" aria-hidden="true"><MugIcon /></div>
        <div className="page-header">
          <div className="eyebrow">Taproom Offering Engine</div>
          <h1 className="page-title">{title}</h1>
          <p className="muted">{sub}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

// Those links are for someone without an account, so whoever is signed in is asked to sign out first
// (staying on the link)
export function SignedOutOnly({ children }: { children: ReactNode }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  if (session.status === 'loading') return <Loading />;
  if (session.status === 'error') return <LoadError error={session.error} onRetry={retrySession} />;
  if (session.status === 'signedOut') return children;

  const signOut = async () => {
    try {
      await api.logout();
      queryClient.clear();
      setSignedOut();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <LinkCard title="You're already signed in" sub={`You're signed in as ${session.user.email}. This link is for making a new account.`}>
      <button type="button" className="btn-primary" onClick={signOut}>Sign out and continue</button>
      <Link to="/" className="btn-secondary">Back to menus</Link>
    </LinkCard>
  );
}

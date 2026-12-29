import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useSessionState } from './auth';

export const ORGANIZATIONS_KEY = ['operator', 'organizations'] as const;

// Whether the signed-in user runs this installation (the only ones who see other organizations)
export function useIsOperator(): boolean {
  const session = useSessionState();
  return session.status === 'signedIn' && session.user.isOperator;
}

// The organization list for operators (nothing is asked of the server for anyone else). The
// Organizations screen and the "waiting for approval" badge share it, so approving one updates both.
export function useOrganizations() {
  const isOperator = useIsOperator();
  return useQuery({ queryKey: ORGANIZATIONS_KEY, queryFn: api.organizations, enabled: isOperator });
}

// How many organizations are waiting for approval; 0 for non-operators and until it's known
export function usePendingCount(): number {
  return useOrganizations().data?.counts.PENDING ?? 0;
}

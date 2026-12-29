import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useSessionState } from './auth';

export const ORGANIZATION_KEY = ['organization'] as const;

// Whether the signed-in user manages their organization's members
export function useIsAdmin(): boolean {
  const session = useSessionState();
  return session.status === 'signedIn' && session.user.role === 'ADMIN';
}

// The admin's own organization (nothing is asked of the server for anyone else). The Members screen
// and the "waiting for approval" badge share it.
export function useOwnOrganization() {
  const isAdmin = useIsAdmin();
  return useQuery({ queryKey: ORGANIZATION_KEY, queryFn: api.organization, enabled: isAdmin });
}

// How many people are waiting to join; 0 for non-admins and until it's known
export function useJoinRequestCount(): number {
  return useOwnOrganization().data?.members.filter((member) => member.status === 'PENDING').length ?? 0;
}

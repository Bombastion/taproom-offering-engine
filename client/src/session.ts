import { useEffect } from 'react';
import { api, ApiError, setForbiddenHandler } from './api';
import { resetSession, setSessionError, setSignedIn, setSignedOut, SessionState, useSessionState } from './auth';

let inFlight: Promise<void> | null = null;

// Asks the server who the browser's cookie belongs to, if anyone. One request at a time, however
// many screens ask.
export function loadSession(): Promise<void> {
  inFlight ??= api
    .me()
    .then(({ user }) => setSignedIn(user))
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) setSignedOut();
      else setSessionError(error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

// Asks again who is signed in, keeping the current screen up meanwhile, so what's offered catches up
// with a role that has changed. If it can't be asked, things stay as they are.
let refreshing: Promise<void> | null = null;
function refreshSession() {
  refreshing ??= api
    .me()
    .then(({ user }) => setSignedIn(user))
    .catch(() => {})
    .finally(() => {
      refreshing = null;
    });
}
setForbiddenHandler(refreshSession);

// The session state, loading it from the server the first time it's needed
export function useSession(): SessionState {
  const state = useSessionState();
  useEffect(() => {
    if (state.status === 'loading') void loadSession();
  }, [state.status]);
  return state;
}

export function retrySession() {
  resetSession();
}

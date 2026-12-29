import { Navigate, Outlet, RouteObject, useLocation } from 'react-router';
import { QueryClient } from '@tanstack/react-query';
import { retrySession, useSession } from './session';
import { canEdit } from './auth';
import { ApiError } from './api';
import { LoginPage } from './pages/LoginPage';
import { SignupPage } from './pages/SignupPage';
import { AccountPage } from './pages/AccountPage';
import { OrganizationsPage } from './pages/OrganizationsPage';
import { MembersPage } from './pages/MembersPage';
import { InvitePage } from './pages/InvitePage';
import { JoinPage } from './pages/JoinPage';
import { Loading, LoadError } from './components/QueryState';
import { HomePage } from './pages/HomePage';
import { MenuPage } from './pages/MenuPage';
import { BoardDesignPage } from './pages/BoardDesignPage';
import { PrintDesignPage } from './pages/PrintDesignPage';
import { SectionPage } from './pages/SectionPage';
import { ItemEditorPage } from './pages/ItemEditorPage';
import { ItemsPage } from './pages/ItemsPage';
import { LibraryItemPage } from './pages/LibraryItemPage';
import { BreweriesPage } from './pages/BreweriesPage';
import { BreweryPage } from './pages/BreweryPage';
import { PourSizesPage } from './pages/PourSizesPage';
import { NotFoundPage } from './pages/NotFoundPage';

// The app's routes and data-fetching defaults, kept apart from main.tsx (which mounts them into
// the page) so the tests can render the same routes in a memory router.

// Don't retry requests the server has clearly answered (bad login, not found, etc.)
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: shouldRetry,
      },
    },
  });
}

// Every screen except sign-in needs a signed-in user
export function RequireSignIn() {
  const session = useSession();
  const location = useLocation();
  if (session.status === 'loading') return <Loading />;
  if (session.status === 'error') return <LoadError error={session.error} onRetry={retrySession} />;
  if (session.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location }} />;
  return <Outlet />;
}

// Screens only operators can use. Everyone else gets "not found", like any other address that doesn't
// exist for them. (The server refuses them too; this just doesn't offer what they can't use.)
export function RequireOperator() {
  const session = useSession();
  if (session.status === 'signedIn' && !session.user.isOperator) return <NotFoundPage />;
  return <Outlet />;
}

// Editing screens. Readers get "not found" for these, the same way.
export function RequireWriter() {
  const session = useSession();
  if (session.status === 'signedIn' && !canEdit(session.user.role)) return <NotFoundPage />;
  return <Outlet />;
}

// Managing who's in your organization
export function RequireAdmin() {
  const session = useSession();
  if (session.status === 'signedIn' && session.user.role !== 'ADMIN') return <NotFoundPage />;
  return <Outlet />;
}

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/signup', element: <SignupPage /> },
  { path: '/invite', element: <InvitePage /> },
  { path: '/join', element: <JoinPage /> },
  {
    element: <RequireSignIn />,
    children: [
      { path: '/account', element: <AccountPage /> },
      { element: <RequireAdmin />, children: [{ path: '/members', element: <MembersPage /> }] },
      { element: <RequireOperator />, children: [{ path: '/organizations', element: <OrganizationsPage /> }] },
      { path: '/', element: <HomePage /> },
      { path: '/menus/:menuId', element: <MenuPage /> },
      {
        element: <RequireWriter />,
        children: [
          { path: '/menus/:menuId/design/print', element: <PrintDesignPage /> },
          { path: '/menus/:menuId/design/board', element: <BoardDesignPage /> },
          { path: '/menus/:menuId/sections/:sectionId', element: <SectionPage /> },
          { path: '/menus/:menuId/sections/:sectionId/items/new', element: <ItemEditorPage /> },
          { path: '/menus/:menuId/sections/:sectionId/items/:menuItemId', element: <ItemEditorPage /> },
          { path: '/items', element: <ItemsPage /> },
          { path: '/items/new', element: <LibraryItemPage /> },
          { path: '/items/:itemId', element: <LibraryItemPage /> },
          { path: '/breweries', element: <BreweriesPage /> },
          { path: '/breweries/:breweryId', element: <BreweryPage /> },
          { path: '/pour-sizes', element: <PourSizesPage /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

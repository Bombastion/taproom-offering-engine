import { SessionUser, setSignedOut } from './auth';
import type { BoardDesign, BoardDesignState } from './boardDesign';
import type { DesignIssue, DesignPreset, FontInfo, PrintDesign, PrintDesignState, PrintPreview } from './design';

// ---- Shapes returned by the server's /api routes (routes/api.ts) ----

export type MenuSummary = {
  id: string;
  displayName: string;
  internalName: string;
  sectionCount: number;
  itemCount: number;
};

// The public views a section can be left off of
export type MenuView = 'print' | 'board' | 'widget';

// In the order they're listed on screen
export const MENU_VIEWS: { view: MenuView; label: string; short: string }[] = [
  { view: 'print', label: 'Print menu', short: 'print menu' },
  { view: 'board', label: 'Menu board', short: 'menu board' },
  { view: 'widget', label: 'Website widget', short: 'website' },
];

// "Not on the print menu and website", or '' for a section that shows everywhere
export function hiddenOnText(hiddenOn: MenuView[]): string {
  const names = MENU_VIEWS.filter(({ view }) => hiddenOn.includes(view)).map(({ short }) => short);
  if (names.length === 0) return '';
  return `Not on the ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]}`;
}

export type SectionSummary = {
  id: string;
  displayName: string;
  internalName: string;
  order: number | null;
  // The views this section is left off of; empty shows it everywhere
  hiddenOn: MenuView[];
  // Every item on the section, active or not
  itemCount: number;
  // How many of those are inactive (left off the published menus)
  inactiveCount: number;
  // Names of the active items only
  itemNames: string[];
};

export type MenuDetail = {
  id: string;
  displayName: string;
  internalName: string;
  hasLogo: boolean;
  // A data: URL ready for <img src>, or null
  logo: string | null;
  // The brewery whose name the print view and menu board leave off, or null to name them all
  defaultBreweryId: string | null;
  sections: SectionSummary[];
};

export type ItemDetail = {
  id: string;
  displayName: string;
  internalName: string;
  breweryId: string | null;
  breweryName: string | null;
  style: string | null;
  abv: number | null;
  description: string | null;
  category: string | null;
};

export type Pour = {
  containerId: string;
  displayName: string;
  order: number | null;
  price: number;
};

export type SectionEntry = {
  menuItemId: string;
  order: number | null;
  // Inactive items keep their place and prices, but don't show on the published menus
  active: boolean;
  item: ItemDetail | null;
  pours: Pour[];
};

export type SectionDetail = {
  id: string;
  displayName: string;
  internalName: string;
  // The views this section is left off of; empty shows it everywhere
  hiddenOn: MenuView[];
  menu: { id: string; displayName: string };
  items: SectionEntry[];
};

// Where the website widget gets this item's image when it has none of its own
export type LogoFallback = 'brewery' | 'menu' | 'none';

export type MenuItemDetail = {
  menuItemId: string;
  active: boolean;
  // This item's own image (a data: URL), or null
  logo: string | null;
  logoFallback: LogoFallback;
  section: { id: string; displayName: string };
  menu: { id: string; displayName: string };
  item: ItemDetail | null;
  pours: Pour[];
  otherPlacementCount: number;
};

// Where an item sits on a menu, for linking to it in the item editor
export type Placement = { menuItemId: string; active: boolean; menuId: string; menuName: string; sectionId: string; sectionName: string };

// An item on its own, from the library, with the menu sections it's on
export type LibraryItemDetail = ItemDetail & { placementCount: number; placements: Placement[] };

export type LibraryItem = {
  id: string;
  displayName: string;
  internalName: string;
  breweryId: string | null;
  breweryName: string | null;
  style: string | null;
  abv: number | null;
};

export type Brewery = { id: string; name: string; location: string | null; hasLogo: boolean };

export type BreweryDetail = {
  id: string;
  name: string;
  location: string | null;
  logo: string | null;
  items: { id: string; displayName: string; style: string | null; abv: number | null }[];
};

// priceCount: how many item prices use this pour size. It can only be deleted at 0.
export type Container = { id: string; displayName: string; containerName: string; order: number | null; priceCount: number };

// An item priced in a given pour size
export type ContainerUse = Placement & { itemName: string; price: number };

export type ItemInput = {
  displayName: string;
  internalName: string | null;
  breweryId: string | null;
  style: string | null;
  abv: number | null;
  description: string | null;
};

export type PourInput = { containerId: string; price: number };

// An organization as an operator sees it on the Organizations screen: who is in it, never
// anything it owns (routes/operator.ts)
export type OrganizationStatus = 'PENDING' | 'ACTIVE' | 'DISABLED';
export type OrganizationMember = Pick<SessionUser, 'id' | 'email' | 'displayName' | 'role'> & { status: OrganizationStatus };
export type OperatorOrganization = {
  id: string;
  name: string;
  status: OrganizationStatus;
  createdAt: string;
  approvedAt: string | null;
  members: OrganizationMember[];
};
export type OrganizationList = { organizations: OperatorOrganization[]; counts: Record<OrganizationStatus, number> };

// Your own organization, as its admins see it (routes/organization.ts on the server)
export type Role = SessionUser['role'];
export type Member = OrganizationMember & { isOperator: boolean; createdAt: string };
export type Invitation = { id: string; email: string; role: Role; createdAt: string; expiresAt: string };
export type OwnOrganization = { id: string; name: string; hasJoinLink: boolean; members: Member[]; invitations: Invitation[] };

// ---- Requests ----

export class ApiError extends Error {
  status: number;
  // A machine-readable reason, for the few errors the server explains that way (e.g. a sign-in
  // refused because the account is "pending" approval or "disabled")
  code?: string;
  // For a design the server found problems with: each problem, with where it is
  issues?: DesignIssue[];

  constructor(status: number, message: string, code?: string, issues?: DesignIssue[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

// Called when the server says the signed-in user isn't allowed to do something, which can mean their
// role has changed since the app last asked (see session.ts)
let onForbidden: () => void = () => {};
export function setForbiddenHandler(handler: () => void) {
  onForbidden = handler;
}

function friendlyMessage(status: number, body: string): string {
  if (status === 401) return 'Please sign in again.';
  if (status === 429) return body || 'Too many attempts. Please wait a bit and try again.';
  if (status >= 500) return 'Something went wrong on the server. Please try again.';
  return body || `Request failed (${status})`;
}

type RequestOptions = {
  // Stops the request (the caller no longer wants the answer)
  signal?: AbortSignal;
  // What the answer is: JSON (the default) or text, for the preview page
  as?: 'json' | 'text';
};

async function request<T>(method: string, path: string, body?: unknown, { signal, as = 'json' }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: as === 'text' ? 'text/html' : 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // The session cookie rides along on its own; it's never readable from this code
      credentials: 'same-origin',
      signal,
    });
  } catch (e) {
    // A request that was cancelled on purpose isn't a failure to reach the server
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, "Couldn't reach the server. Check your connection and try again.");
  }

  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    let text = raw.slice(0, 300);
    let code: string | undefined;
    let issues: DesignIssue[] | undefined;
    // Most errors are plain text, but a few come as { code, message }, and a design that isn't
    // valid as { error, issues }
    if (response.headers.get('Content-Type')?.includes('application/json')) {
      try {
        // The whole text, not the shortened one: a list of problems can be long
        const parsed = JSON.parse(raw);
        if (typeof parsed?.message === 'string') text = parsed.message;
        else if (typeof parsed?.error === 'string') text = parsed.error;
        if (typeof parsed?.code === 'string') code = parsed.code;
        if (Array.isArray(parsed?.issues)) issues = parsed.issues;
      } catch {
        // Not JSON after all; use the text as it came
      }
    }
    // The session ended (signed out elsewhere, expired, account disabled): back to sign-in. A
    // refused sign-in attempt is a 401 too, but there's no session to end.
    if (response.status === 401 && path !== '/auth/login') setSignedOut();
    if (response.status === 403 && !path.startsWith('/auth/')) onForbidden();
    throw new ApiError(response.status, friendlyMessage(response.status, text), code, issues);
  }
  if (response.status === 204) return undefined as T;
  if (as === 'text') return (await response.text()) as T;
  return (await response.json()) as T;
}

export const api = {
  login: (email: string, password: string, remember: boolean) =>
    request<{ user: SessionUser }>('POST', '/auth/login', { email, password, remember }),
  logout: () => request<void>('POST', '/auth/logout'),
  // Settings the sign-in screens need before anyone is signed in
  authConfig: () => request<{ signupEnabled: boolean }>('GET', '/auth/config'),
  // Asks for an account for a new organization; an operator has to approve it before it can sign
  // in. The answer is the same whether or not the email already has one.
  signup: (email: string, password: string, displayName: string | null, organizationName: string) =>
    request<{ status: 'pending' }>('POST', '/auth/signup', { email, password, displayName, organizationName }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('POST', '/auth/password', { currentPassword, newPassword }),

  // Using an invite or join link. The token and code are only ever sent in a request's body.
  invite: (token: string) => request<{ organizationName: string; email: string; role: Role }>('POST', '/auth/invite', { token }),
  acceptInvite: (token: string, password: string, displayName: string | null) =>
    request<{ user: SessionUser }>('POST', '/auth/invite/accept', { token, password, displayName }),
  joinLink: (code: string) => request<{ organizationName: string }>('POST', '/auth/join', { code }),
  requestToJoin: (code: string, email: string, password: string, displayName: string | null) =>
    request<{ status: 'pending' }>('POST', '/auth/join/request', { code, email, password, displayName }),

  // Your organization's admins only
  organization: () => request<OwnOrganization>('GET', '/organization'),
  renameOrganization: (name: string) => request<{ id: string; name: string }>('PATCH', '/organization', { name }),
  approveMember: (userId: string, role: Role) => request<Member>('POST', `/organization/members/${encodeURIComponent(userId)}/approve`, { role }),
  rejectMember: (userId: string) => request<Member>('POST', `/organization/members/${encodeURIComponent(userId)}/reject`),
  disableMember: (userId: string) => request<Member>('POST', `/organization/members/${encodeURIComponent(userId)}/disable`),
  enableMember: (userId: string) => request<Member>('POST', `/organization/members/${encodeURIComponent(userId)}/enable`),
  setMemberRole: (userId: string, role: Role) => request<Member>('PATCH', `/organization/members/${encodeURIComponent(userId)}/role`, { role }),
  createInvitation: (email: string, role: Role) =>
    request<{ invitation: Invitation; token: string }>('POST', '/organization/invitations', { email, role }),
  revokeInvitation: (id: string) => request<void>('DELETE', `/organization/invitations/${encodeURIComponent(id)}`),
  createJoinLink: () => request<{ code: string }>('POST', '/organization/join-link'),
  removeJoinLink: () => request<void>('DELETE', '/organization/join-link'),

  // Operators only
  organizations: () => request<OrganizationList>('GET', '/operator/organizations'),
  approveOrganization: (id: string) => request<OperatorOrganization>('POST', `/operator/organizations/${encodeURIComponent(id)}/approve`),
  rejectOrganization: (id: string) => request<OperatorOrganization>('POST', `/operator/organizations/${encodeURIComponent(id)}/reject`),
  disableOrganization: (id: string) => request<OperatorOrganization>('POST', `/operator/organizations/${encodeURIComponent(id)}/disable`),
  enableOrganization: (id: string) => request<OperatorOrganization>('POST', `/operator/organizations/${encodeURIComponent(id)}/enable`),
  // Who the browser's session cookie belongs to; a 401 means nobody
  me: () => request<{ user: SessionUser }>('GET', '/auth/me'),

  menus: () => request<MenuSummary[]>('GET', '/menus'),
  createMenu: (displayName: string) => request<MenuSummary>('POST', '/menus', { displayName }),
  menu: (menuId: string) => request<MenuDetail>('GET', `/menus/${encodeURIComponent(menuId)}`),
  renameMenu: (menuId: string, displayName: string) =>
    request<MenuSummary>('PATCH', `/menus/${encodeURIComponent(menuId)}`, { displayName }),
  setMenuDefaultBrewery: (menuId: string, breweryId: string | null) =>
    request<{ id: string; defaultBreweryId: string | null }>('PATCH', `/menus/${encodeURIComponent(menuId)}`, { defaultBreweryId: breweryId }),
  setMenuLogo: (menuId: string, logo: string) =>
    request<{ logo: string }>('PUT', `/menus/${encodeURIComponent(menuId)}/logo`, { logo }),
  removeMenuLogo: (menuId: string) => request<void>('DELETE', `/menus/${encodeURIComponent(menuId)}/logo`),
  createSection: (menuId: string, displayName: string) =>
    request<SectionSummary>('POST', `/menus/${encodeURIComponent(menuId)}/sections`, { displayName }),
  reorderSections: (menuId: string, sectionIds: string[]) =>
    request<void>('PUT', `/menus/${encodeURIComponent(menuId)}/sections/order`, { sectionIds }),

  section: (sectionId: string) => request<SectionDetail>('GET', `/sections/${encodeURIComponent(sectionId)}`),
  renameSection: (sectionId: string, displayName: string) =>
    request<void>('PATCH', `/sections/${encodeURIComponent(sectionId)}`, { displayName }),
  setSectionHiddenOn: (sectionId: string, hiddenOn: MenuView[]) =>
    request<{ id: string; hiddenOn: MenuView[] }>('PATCH', `/sections/${encodeURIComponent(sectionId)}`, { hiddenOn }),
  deleteSection: (sectionId: string) => request<void>('DELETE', `/sections/${encodeURIComponent(sectionId)}`),
  addExistingItem: (sectionId: string, itemId: string) =>
    request<{ menuItemId: string }>('POST', `/sections/${encodeURIComponent(sectionId)}/items`, { itemId }),
  addNewItem: (sectionId: string, item: ItemInput, pours: PourInput[]) =>
    request<{ menuItemId: string }>('POST', `/sections/${encodeURIComponent(sectionId)}/items`, { item, pours }),
  reorderItems: (sectionId: string, menuItemIds: string[]) =>
    request<void>('PUT', `/sections/${encodeURIComponent(sectionId)}/items/order`, { menuItemIds }),

  menuItem: (menuItemId: string) => request<MenuItemDetail>('GET', `/menu-items/${encodeURIComponent(menuItemId)}`),
  saveMenuItem: (menuItemId: string, item: ItemInput, pours: PourInput[]) =>
    request<void>('PUT', `/menu-items/${encodeURIComponent(menuItemId)}`, { item, pours }),
  setMenuItemActive: (menuItemId: string, active: boolean) =>
    request<{ menuItemId: string; active: boolean }>('PUT', `/menu-items/${encodeURIComponent(menuItemId)}/active`, { active }),
  removeMenuItem: (menuItemId: string) => request<void>('DELETE', `/menu-items/${encodeURIComponent(menuItemId)}`),

  items: () => request<LibraryItem[]>('GET', '/items'),
  createItem: (item: ItemInput) => request<ItemDetail>('POST', '/items', item),
  item: (itemId: string) => request<LibraryItemDetail>('GET', `/items/${encodeURIComponent(itemId)}`),
  saveItem: (itemId: string, item: ItemInput) => request<ItemDetail>('PUT', `/items/${encodeURIComponent(itemId)}`, item),
  deleteItem: (itemId: string) => request<void>('DELETE', `/items/${encodeURIComponent(itemId)}`),
  breweries: () => request<Brewery[]>('GET', '/breweries'),
  createBrewery: (name: string) => request<Brewery>('POST', '/breweries', { name }),
  brewery: (breweryId: string) => request<BreweryDetail>('GET', `/breweries/${encodeURIComponent(breweryId)}`),
  updateBrewery: (breweryId: string, name: string, location: string | null) =>
    request<BreweryDetail>('PATCH', `/breweries/${encodeURIComponent(breweryId)}`, { name, location }),
  setMenuItemLogo: (menuItemId: string, logo: string) =>
    request<{ logo: string }>('PUT', `/menu-items/${encodeURIComponent(menuItemId)}/logo`, { logo }),
  removeMenuItemLogo: (menuItemId: string) =>
    request<void>('DELETE', `/menu-items/${encodeURIComponent(menuItemId)}/logo`),
  setBreweryLogo: (breweryId: string, logo: string) =>
    request<{ logo: string }>('PUT', `/breweries/${encodeURIComponent(breweryId)}/logo`, { logo }),
  removeBreweryLogo: (breweryId: string) => request<void>('DELETE', `/breweries/${encodeURIComponent(breweryId)}/logo`),
  containers: () => request<Container[]>('GET', '/containers'),
  createContainer: (displayName: string, containerName: string | null) =>
    request<Container>('POST', '/containers', { displayName, containerName }),
  updateContainer: (containerId: string, displayName: string, containerName: string | null) =>
    request<Container>('PATCH', `/containers/${encodeURIComponent(containerId)}`, { displayName, containerName }),
  reorderContainers: (containerIds: string[]) => request<void>('PUT', '/containers/order', { containerIds }),
  containerUses: (containerId: string) => request<ContainerUse[]>('GET', `/containers/${encodeURIComponent(containerId)}/uses`),
  deleteContainer: (containerId: string) => request<void>('DELETE', `/containers/${encodeURIComponent(containerId)}`),

  // How the print menu looks (see models/menuDesign.ts on the server)
  designFonts: () => request<FontInfo[]>('GET', '/design/fonts'),
  designPresets: () => request<DesignPreset[]>('GET', '/design/presets'),
  printDesign: (menuId: string) => request<PrintDesignState>('GET', `/menus/${encodeURIComponent(menuId)}/design/print`),
  savePrintDesign: (menuId: string, design: PrintDesign) =>
    request<PrintDesignState>('PUT', `/menus/${encodeURIComponent(menuId)}/design/print`, { design }),
  resetPrintDesign: (menuId: string) => request<void>('DELETE', `/menus/${encodeURIComponent(menuId)}/design/print`),
  // The menu drawn with a design that hasn't been saved: a picture of each page of the PDF
  previewPrintDesign: (menuId: string, design: PrintDesign, signal?: AbortSignal) =>
    request<PrintPreview>('POST', `/menus/${encodeURIComponent(menuId)}/design/print/preview`, { design }, { signal }),
  // The same for the menu board (the fonts and presets are the ones the board can use)
  boardDesignFonts: () => request<FontInfo[]>('GET', '/design/fonts?view=board'),
  boardDesignPresets: () => request<DesignPreset<BoardDesign>[]>('GET', '/design/presets?view=board'),
  boardDesign: (menuId: string) => request<BoardDesignState>('GET', `/menus/${encodeURIComponent(menuId)}/design/board`),
  saveBoardDesign: (menuId: string, design: BoardDesign) =>
    request<BoardDesignState>('PUT', `/menus/${encodeURIComponent(menuId)}/design/board`, { design }),
  resetBoardDesign: (menuId: string) => request<void>('DELETE', `/menus/${encodeURIComponent(menuId)}/design/board`),
  // The menu board drawn with a design that hasn't been saved: each page as a PNG data URL, at half size
  previewBoardDesign: (menuId: string, design: BoardDesign, signal?: AbortSignal) =>
    request<{ pages: string[] }>('POST', `/menus/${encodeURIComponent(menuId)}/design/board/preview`, { design }, { signal }),
};

// The address of a menu's print PDF, with the time in it so that it is never one the browser has
// kept a copy of (the server does the same for an address without one; see print/stamp.ts there)
export function printMenuUrl(menuId: string, now: number = Date.now()): string {
  return `/menus/${encodeURIComponent(menuId)}?format=print&v=${now}`;
}

// For a link to the print PDF: gives it a new address when it is clicked, whatever it was drawn with
export function stampPrintLink(event: { currentTarget: HTMLAnchorElement }, menuId: string): void {
  event.currentTarget.href = printMenuUrl(menuId);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export function formatPrice(price: number): string {
  return `$${price % 1 === 0 ? price.toFixed(0) : price.toFixed(2)}`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

import { AsyncLocalStorage } from 'node:async_hooks';
import { Request, Response } from 'express';
import Routes from './common';
import { DataProvider, DataProviderError } from '../storage/providers';
import { hasRole, UserRole } from '../models/users';
import { Menu, MENU_VIEWS, MenuItem, SubMenu } from '../models/menus';
import { Item } from '../models/items';
import { Brewery } from '../models/breweries';
import { ItemContainer, SaleContainer } from '../models/containers';
import { defaultPrintDesign, DesignIssue, PrintDesign, DesignPreset, DesignView, isDesignView, ParsedDesign, parsePrintDesign, printDesignPresets, StoredMenuDesign } from '../models/menuDesign';
import { boardDesignPresets, defaultBoardDesign, BoardDesign, parseBoardDesign } from '../models/boardDesign';
import { renderBoardPages } from '../board/render';
import { describeFonts } from '../models/fonts';
import { buildPrintModel } from '../print/model';
import { renderPrintPages } from '../print/pdf';

/*
JSON API for the admin client app (see /client). Everything under /api requires a signed-in user
(see middleware/auth.ts), including GETs, since this is the editing surface rather than the
public menu data.

The shapes returned here are tailored to the client's screens (menu list -> menu -> section ->
item editor) so each screen needs a single request, rather than mirroring the database tables
one-to-one.

Everything here belongs to the signed-in user's organization: each request works through a data
provider that is limited to its rows (DataProvider.forOwner), so another organization's menus, items
and so on
aren't just hidden from the lists, they don't exist as far as a request is concerned (404). The
handlers below must only use `this.data`, never the unscoped `this.dataProvider`; a test checks that.

Every route needs the writer role unless it is marked as readable, so a route added later is closed
to readers until someone decides otherwise. A test goes through them all.
*/

type Ordered = { order: number | null };

function byOrder<T extends Ordered>(a: T, b: T): number {
  if (a.order === null && b.order === null) return 0;
  if (a.order === null) return 1;
  if (b.order === null) return -1;
  return a.order - b.order;
}

function badRequest(message: string): DataProviderError {
  return new DataProviderError(message, 400);
}

function notFound(what: string): DataProviderError {
  return new DataProviderError(`${what} not found`, 404);
}

// Reads an optional string field from a request body. Empty/whitespace-only strings become null.
function optionalString(body: any, field: string, maxLength = 500): string | null {
  const value = body?.[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw badRequest(`${field} must be at most ${maxLength} characters`);
  return trimmed === '' ? null : trimmed;
}

function requiredString(body: any, field: string, maxLength = 200): string {
  const value = optionalString(body, field, maxLength);
  if (value === null) throw new DataProviderError(`${field} is required`, 422);
  return value;
}

function optionalNumber(body: any, field: string): number | null {
  const value = body?.[field];
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  if (!Number.isFinite(parsed)) throw badRequest(`${field} must be a number`);
  return parsed;
}

function idList(body: any, field: string): string[] {
  const value = body?.[field];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw badRequest(`${field} must be a list of IDs`);
  }
  return value;
}

// Turns a display name into a default internal name, e.g. "Hazy Sequence" -> "hazy-sequence".
function slugify(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'untitled';
}

// ---- Logos ----
// Menus and breweries store their logo as a bare base64 string (no "data:" prefix). The menu
// board images are drawn with pdfkit, which only understands PNG and JPEG, so uploads are
// limited to those (the admin client converts whatever image is picked to a PNG first).

const MAX_LOGO_BYTES = 3 * 1024 * 1024;

function sniffImageType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// Turns a stored logo into something an <img> can show directly
function logoDataUrl(base64: string | null): string | null {
  if (!base64) return null;
  const head = Buffer.from(base64.slice(0, 32), 'base64');
  return `data:${sniffImageType(head) ?? 'image/png'};base64,${base64}`;
}

// Validates an uploaded logo (base64, optionally as a data: URL) and returns the bare base64
function parseLogo(body: any): string {
  let value = body?.logo;
  if (typeof value !== 'string' || !value) throw badRequest('logo must be a base64-encoded PNG or JPEG image');
  const dataUrl = /^data:[^;,]+;base64,/.exec(value);
  if (dataUrl) value = value.slice(dataUrl[0].length);
  value = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw badRequest('logo must be base64-encoded');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > MAX_LOGO_BYTES) throw badRequest('That image is too large; logos can be at most 3 MB');
  const type = sniffImageType(bytes);
  if (type !== 'image/png' && type !== 'image/jpeg') throw badRequest('Logos must be PNG or JPEG images');
  return value;
}

// Reads the optional list of views a section is hidden on (see SubMenu.hiddenOn). Null means the
// request didn't mention it, so what's there stays; an empty list shows the section everywhere.
function parseHiddenOn(body: any): string[] | null {
  const value = body?.hiddenOn;
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((view) => !(MENU_VIEWS as readonly string[]).includes(view))) {
    throw badRequest(`hiddenOn must be a list of any of: ${MENU_VIEWS.join(', ')}`);
  }
  return MENU_VIEWS.filter((view) => value.includes(view));
}

// What each designable view needs to read, default and offer designs (see models/menuDesign.ts and
// models/boardDesign.ts)
const DESIGN_KINDS: Record<DesignView, { parse: (raw: unknown) => ParsedDesign<unknown>; defaults: () => unknown; presets: () => DesignPreset<unknown>[] }> = {
  print: { parse: parsePrintDesign, defaults: defaultPrintDesign, presets: printDesignPresets },
  board: { parse: parseBoardDesign, defaults: defaultBoardDesign, presets: boardDesignPresets },
};

// The view named in a request's URL (?view=board or /design/:view), which is the print view when it
// isn't named; anything else is a 404
function designViewOf(value: unknown, fallback: DesignView | null = 'print'): DesignView {
  const view = value === undefined ? fallback : value;
  if (!isDesignView(view)) throw notFound('Design view');
  return view;
}

// Reads the design out of a request body ({ design: {...} }), filling in the default for anything it
// leaves out. Sends the problems back, field by field, if it isn't a valid design.
function parseDesignBody(body: any, res: Response, view: DesignView) {
  if (body?.design === undefined || body.design === null) {
    res.status(400).json({ error: 'design is required', issues: [{ path: 'design', message: 'Send the design as { "design": { ... } }' }] });
    return null;
  }
  const parsed = DESIGN_KINDS[view].parse(body.design);
  if (!parsed.ok) {
    const first = parsed.issues.slice(0, 3).map((issue: DesignIssue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message));
    res.status(400).json({ error: `The design has problems. ${first.join('; ')}`, issues: parsed.issues });
    return null;
  }
  return parsed.design;
}

// What the designer is shown for a menu's stored design. Nothing stored (or something that can no
// longer be read) is the default design.
function designResponse(stored: StoredMenuDesign | null, view: DesignView) {
  const kind = DESIGN_KINDS[view];
  if (stored) {
    const parsed = kind.parse(stored.spec);
    if (parsed.ok) return { design: parsed.design, isDefault: false, updatedAt: stored.updatedAt };
    return { design: kind.defaults(), isDefault: true, updatedAt: null, storedDesignInvalid: true };
  }
  return { design: kind.defaults(), isDefault: true, updatedAt: null };
}

type PourInput = { containerId: string; price: number };

function parsePours(body: any): PourInput[] | null {
  const value = body?.pours;
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw badRequest('pours must be a list');
  const seen = new Set<string>();
  return value.map((pour: any) => {
    if (typeof pour?.containerId !== 'string') throw badRequest('Each pour needs a containerId');
    if (seen.has(pour.containerId)) throw badRequest('Each pour size can only be listed once');
    seen.add(pour.containerId);
    const price = optionalNumber(pour, 'price');
    if (price === null || price < 0) throw badRequest('Each pour needs a price of 0 or more');
    return { containerId: pour.containerId, price: Math.round(price * 100) / 100 };
  });
}

export class ApiRoutes extends Routes {
  // The provider limited to the organization of the user making the current request. It's carried along with the
  // request (AsyncLocalStorage) so the handlers can reach it as this.data without passing it
  // around, and so one request can never pick up another's.
  private scoped = new AsyncLocalStorage<DataProvider>();

  get data(): DataProvider {
    const scoped = this.scoped.getStore();
    if (!scoped) {
      throw new Error('The API data is only available while handling a request from a signed-in user');
    }
    return scoped;
  }

  registerRoutes(): void {
    // Wraps a handler so it works on the signed-in user's organization, only for users with at least
    // the `minimum` role, and thrown DataProviderErrors become proper 4xx responses.
    const handle = (fn: (req: Request, res: Response) => Promise<void>, minimum: UserRole = 'WRITER') => {
      return async (req: Request, res: Response) => {
        try {
          if (!req.user) {
            // requireSession keeps this from happening; refuse anyway rather than guess a user
            res.status(401).send('Sign in required');
            return;
          }
          // Checked before anything is looked up or read from the request. The role comes from the
          // database on every request (see sessionMiddleware), so a change applies straight away.
          if (!hasRole(req.user.role, minimum)) {
            res.status(403).send("You don't have permission to do that.");
            return;
          }
          await this.scoped.run(this.dataProvider.forOwner(req.user.organization.id), () => fn(req, res));
        } catch (e: any) {
          this.handleError(res, e);
        }
      };
    };

    // ---- Menus ----

    this.router.get('/menus', handle(async (_req, res) => {
      const menus = await this.data.getMenus();
      const result = [];
      for (const menu of menus) {
        const sections = await this.data.getSubMenusForMenu(menu.id!);
        const menuItems = await this.data.getMenuItemsForMenu(menu.id!);
        result.push({
          id: menu.id,
          displayName: menu.displayName,
          internalName: menu.internalName,
          sectionCount: sections.length,
          itemCount: menuItems.length,
        });
      }
      result.sort((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? ''));
      res.json(result);
    }, 'READER'));

    this.router.post('/menus', handle(async (req, res) => {
      const displayName = requiredString(req.body, 'displayName');
      const internalName = optionalString(req.body, 'internalName') ?? slugify(displayName);
      const menu = await this.data.addMenu(new Menu(null, internalName, displayName, null));
      res.status(201).json({ id: menu.id, displayName: menu.displayName, internalName: menu.internalName });
    }));

    this.router.get('/menus/:menuId', handle(async (req, res) => {
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      const sections = (await this.data.getSubMenusForMenu(menu.id!)).sort(byOrder);
      const items = new Map<string, Item | null>();
      const sectionResults = [];
      for (const section of sections) {
        const menuItems = (await this.data.getMenuItemsForSubMenu(section.id!)).sort(byOrder);
        // Names of what's showing on the published menu; inactive items are only counted
        const names: string[] = [];
        let inactiveCount = 0;
        for (const menuItem of menuItems) {
          if (!MenuItem.isActive(menuItem)) {
            inactiveCount++;
            continue;
          }
          if (!items.has(menuItem.itemId!)) {
            items.set(menuItem.itemId!, await this.data.getItem(menuItem.itemId!));
          }
          const name = items.get(menuItem.itemId!)?.displayName;
          if (name) names.push(name);
        }
        sectionResults.push({
          id: section.id,
          displayName: section.displayName,
          internalName: section.internalName,
          order: section.order,
          hiddenOn: section.hiddenOn ?? [],
          itemCount: menuItems.length,
          inactiveCount,
          itemNames: names,
        });
      }
      res.json({
        id: menu.id,
        displayName: menu.displayName,
        internalName: menu.internalName,
        hasLogo: Boolean(menu.logo),
        logo: logoDataUrl(menu.logo),
        defaultBreweryId: menu.defaultBreweryId ?? null,
        sections: sectionResults,
      });
    }, 'READER'));

    // Renames a menu and/or sets its default brewery, whose name the print view and menu board
    // leave off. `defaultBreweryId` is a brewery ID, or null to name every brewery again; leave it
    // out to keep what's there.
    this.router.patch('/menus/:menuId', handle(async (req, res) => {
      const displayName = optionalString(req.body, 'displayName', 200);
      const internalName = optionalString(req.body, 'internalName', 200);
      const settingDefaultBrewery = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'defaultBreweryId');
      let defaultBreweryId: string | null = null;
      if (settingDefaultBrewery) {
        const value = req.body.defaultBreweryId;
        if (value !== null && typeof value !== 'string') throw badRequest('defaultBreweryId must be a brewery ID, or null for none');
        defaultBreweryId = value || null;
        if (defaultBreweryId && !(await this.data.getBrewery(defaultBreweryId))) throw notFound('Brewery');
      }
      let menu = await this.data.updateMenu(req.params.menuId as string, new Menu(null, internalName, displayName, null));
      if (settingDefaultBrewery) {
        // updateMenu keeps what's there when given nothing, so clearing takes a full replace
        menu = await this.data.replaceMenu(menu.id!, new Menu(null, menu.internalName, menu.displayName, menu.logo, defaultBreweryId));
      }
      res.json({ id: menu.id, displayName: menu.displayName, internalName: menu.internalName, defaultBreweryId: menu.defaultBreweryId ?? null });
    }));

    // Sets or replaces a menu's logo (shown on the print view, the menu board images and the widget)
    this.router.put('/menus/:menuId/logo', handle(async (req, res) => {
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      const logo = parseLogo(req.body);
      await this.data.replaceMenu(menu.id!, new Menu(null, menu.internalName, menu.displayName, logo, menu.defaultBreweryId));
      res.json({ logo: logoDataUrl(logo) });
    }));

    this.router.delete('/menus/:menuId/logo', handle(async (req, res) => {
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      await this.data.replaceMenu(menu.id!, new Menu(null, menu.internalName, menu.displayName, null, menu.defaultBreweryId));
      res.sendStatus(204);
    }));

    // ---- Menu designs: how a menu looks on its print view and its menu board (see models/menuDesign.ts and models/boardDesign.ts) ----

    // The fonts and starting designs the designer offers (for the print view, or ?view=board)
    this.router.get('/design/fonts', handle(async (req, res) => {
      res.json(describeFonts(designViewOf(req.query.view)));
    }));

    this.router.get('/design/presets', handle(async (req, res) => {
      res.json(DESIGN_KINDS[designViewOf(req.query.view)].presets());
    }));

    // A menu's design for a view: the stored one, or the default if it has none
    this.router.get('/menus/:menuId/design/:view', handle(async (req, res) => {
      const view = designViewOf(req.params.view, null);
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      res.json(designResponse(await this.data.getMenuDesign(menu.id!, view), view));
    }));

    // Saves { design } as the menu's design for a view. Anything the design leaves out is the default,
    // and the full design is what gets stored and returned.
    this.router.put('/menus/:menuId/design/:view', handle(async (req, res) => {
      const view = designViewOf(req.params.view, null);
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      const design = parseDesignBody(req.body, res, view);
      if (!design) return;
      res.json(designResponse(await this.data.setMenuDesign(menu.id!, view, design), view));
    }));

    // Goes back to the default design
    this.router.delete('/menus/:menuId/design/:view', handle(async (req, res) => {
      const view = designViewOf(req.params.view, null);
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      await this.data.deleteMenuDesign(menu.id!, view);
      res.sendStatus(204);
    }));

    // The view of this menu drawn with { design } instead of the stored one, without saving anything: what
    // the designer's live preview shows. Each page comes back as a PNG data URL. The menu board's are half
    // size; the print menu's are drawn at 1.25 pixels to the point (765 across a letter page), with how the
    // menu came out (page count, how far it was shrunk) and where its parts are, so a click on one can find
    // its controls.
    this.router.post('/menus/:menuId/design/:view/preview', handle(async (req, res) => {
      const view = designViewOf(req.params.view, null);
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      const design = parseDesignBody(req.body, res, view);
      if (!design) return;
      const dataUrl = (png: Uint8Array) => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
      if (view === 'board') {
        const model = await buildPrintModel(this.data, menu, { view: 'board', prices: false });
        const pages = await renderBoardPages(model, design as BoardDesign, { scale: 0.5 });
        res.json({ pages: pages.map(dataUrl) });
        return;
      }
      const { pages, info, marks } = await renderPrintPages(await buildPrintModel(this.data, menu), design as PrintDesign, { scale: 1.25 });
      res.json({ pages: pages.map(dataUrl), info, marks });
    }));

    // Adds a new section to the end of a menu
    this.router.post('/menus/:menuId/sections', handle(async (req, res) => {
      const menu = await this.data.getMenu(req.params.menuId as string);
      if (!menu) throw notFound('Menu');
      const displayName = requiredString(req.body, 'displayName');
      const internalName = optionalString(req.body, 'internalName') ?? slugify(`${menu.internalName}-${displayName}`);
      const existing = await this.data.getSubMenusForMenu(menu.id!);
      const nextOrder = existing.reduce((max, s) => Math.max(max, s.order ?? 0), 0) + 1;
      const section = await this.data.addSubMenu(new SubMenu(null, internalName, displayName, menu.id, nextOrder));
      res.status(201).json(section);
    }));

    // Reorders a menu's sections to match the given list of section IDs
    this.router.put('/menus/:menuId/sections/order', handle(async (req, res) => {
      const ids = idList(req.body, 'sectionIds');
      const existing = await this.data.getSubMenusForMenu(req.params.menuId as string);
      const existingIds = new Set(existing.map((s) => s.id));
      if (ids.length !== existing.length || ids.some((id) => !existingIds.has(id))) {
        throw badRequest('sectionIds must list every section of this menu exactly once');
      }
      // Orders start at 1: the data layer treats a falsy order as "unchanged"
      for (let i = 0; i < ids.length; i++) {
        await this.data.updateSubMenu(ids[i], new SubMenu(null, null, null, null, i + 1));
      }
      res.sendStatus(204);
    }));

    // ---- Sections (sub-menus) ----

    const loadSection = async (sectionId: string) => {
      const section = await this.data.getSubMenu(sectionId);
      if (!section) throw notFound('Section');
      const menu = await this.data.getMenu(section.menuId!);
      if (!menu) throw notFound('Menu');
      return { section, menu };
    };

    const describePours = async (menuItemId: string) => {
      const saleContainers = await this.data.getSaleContainersForMenuItem(menuItemId);
      const pours = [];
      for (const saleContainer of saleContainers) {
        const container = await this.data.getContainer(saleContainer.containerId);
        pours.push({
          containerId: saleContainer.containerId,
          displayName: container?.displayName ?? 'Pour',
          order: container?.order ?? null,
          price: saleContainer.price,
        });
      }
      return pours.sort(byOrder);
    };

    const describeItem = async (item: Item | null) => {
      if (!item) return null;
      let brewery: Brewery | null = null;
      if (item.breweryId) brewery = await this.data.getBrewery(item.breweryId);
      return {
        id: item.id,
        displayName: item.displayName,
        internalName: item.internalName,
        breweryId: item.breweryId,
        breweryName: brewery?.name ?? null,
        style: item.style,
        abv: item.abv,
        description: item.description,
        category: item.category,
      };
    };

    // Where a menu item sits, for linking to it
    const describePlacement = async (menuItem: MenuItem) => {
      const section = await this.data.getSubMenu(menuItem.subMenuId!);
      const menu = await this.data.getMenu(menuItem.menuId!);
      return {
        menuItemId: menuItem.id,
        active: MenuItem.isActive(menuItem),
        menuId: menu?.id ?? menuItem.menuId,
        menuName: menu?.displayName ?? 'Menu',
        sectionId: section?.id ?? menuItem.subMenuId,
        sectionName: section?.displayName ?? 'Section',
      };
    };

    const byPlacement = (a: { menuName: string; sectionName: string }, b: { menuName: string; sectionName: string }) =>
      a.menuName.localeCompare(b.menuName) || a.sectionName.localeCompare(b.sectionName);

    this.router.get('/sections/:sectionId', handle(async (req, res) => {
      const { section, menu } = await loadSection(req.params.sectionId as string);
      const menuItems = (await this.data.getMenuItemsForSubMenu(section.id!)).sort(byOrder);
      const entries = [];
      for (const menuItem of menuItems) {
        entries.push({
          menuItemId: menuItem.id,
          order: menuItem.order,
          active: MenuItem.isActive(menuItem),
          item: await describeItem(await this.data.getItem(menuItem.itemId!)),
          pours: await describePours(menuItem.id!),
        });
      }
      res.json({
        id: section.id,
        displayName: section.displayName,
        internalName: section.internalName,
        hiddenOn: section.hiddenOn ?? [],
        menu: { id: menu.id, displayName: menu.displayName },
        items: entries,
      });
    }));

    this.router.patch('/sections/:sectionId', handle(async (req, res) => {
      const displayName = optionalString(req.body, 'displayName', 200);
      const internalName = optionalString(req.body, 'internalName', 200);
      const hiddenOn = parseHiddenOn(req.body);
      const section = await this.data.updateSubMenu(req.params.sectionId as string, new SubMenu(null, internalName, displayName, null, null, hiddenOn));
      res.json({
        id: section.id,
        menuId: section.menuId,
        internalName: section.internalName,
        displayName: section.displayName,
        order: section.order,
        hiddenOn: section.hiddenOn ?? [],
      });
    }));

    this.router.delete('/sections/:sectionId', handle(async (req, res) => {
      const removed = await this.data.removeSubMenu(req.params.sectionId as string);
      if (!removed) throw notFound('Section');
      res.sendStatus(204);
    }));

    // Checked up front, before anything is written, so a bad request doesn't half-save
    const validatePours = async (pours: PourInput[] | null) => {
      for (const pour of pours ?? []) {
        if (!(await this.data.getContainer(pour.containerId))) throw notFound('Pour size');
      }
    };

    const replacePours = async (menuItemId: string, pours: PourInput[]) => {
      for (const existing of await this.data.getSaleContainersForMenuItem(menuItemId)) {
        await this.data.removeSaleContainer(existing.id!);
      }
      for (const pour of pours) {
        await this.data.addSaleContainer(new SaleContainer(null, pour.containerId, menuItemId, pour.price));
      }
    };

    const itemFromBody = async (body: any): Promise<Item> => {
      const displayName = requiredString(body, 'displayName');
      const internalName = optionalString(body, 'internalName', 200) ?? slugify(displayName);
      const breweryId = optionalString(body, 'breweryId', 100);
      if (breweryId && !(await this.data.getBrewery(breweryId))) throw notFound('Brewery');
      const abv = optionalNumber(body, 'abv');
      if (abv !== null && (abv < 0 || abv > 100)) throw badRequest('abv must be between 0 and 100');
      return new Item(
        null,
        internalName,
        displayName,
        breweryId,
        optionalString(body, 'style', 200),
        abv,
        optionalString(body, 'description', 2000),
        optionalString(body, 'category', 100),
      );
    };

    /*
    Puts an item on a section. The body is either:
      { itemId }             — an existing item from the library. Its prices are copied from
                               the most recent other menu it appears on, if any.
      { item: {...}, pours } — a brand new item, created and placed in one step.
    */
    this.router.post('/sections/:sectionId/items', handle(async (req, res) => {
      const { section } = await loadSection(req.params.sectionId as string);
      const existingItems = await this.data.getMenuItemsForSubMenu(section.id!);
      const nextOrder = existingItems.reduce((max, m) => Math.max(max, m.order ?? 0), 0) + 1;

      let itemId: string;
      let pours: PourInput[] = [];
      if (typeof req.body?.itemId === 'string') {
        const item = await this.data.getItem(req.body.itemId);
        if (!item) throw notFound('Item');
        itemId = item.id!;
        // Oldest first, so the last one is the most recent placement
        const otherPlacements = await this.data.getMenuItemsForItem(itemId);
        const source = otherPlacements[otherPlacements.length - 1];
        if (source) {
          pours = (await this.data.getSaleContainersForMenuItem(source.id!)).map((s) => ({ containerId: s.containerId, price: s.price }));
        }
      } else if (req.body?.item) {
        pours = parsePours(req.body) ?? [];
        await validatePours(pours);
        const created = await this.data.addItem(await itemFromBody(req.body.item));
        itemId = created.id!;
      } else {
        throw badRequest('Either itemId or item must be provided');
      }

      const menuItem = await this.data.addMenuItem(new MenuItem(null, section.menuId, itemId, section.id, null, nextOrder));
      await replacePours(menuItem.id!, pours);
      res.status(201).json({ menuItemId: menuItem.id, itemId });
    }));

    // Reorders the items within a section to match the given list of menu item IDs
    this.router.put('/sections/:sectionId/items/order', handle(async (req, res) => {
      const ids = idList(req.body, 'menuItemIds');
      const existing = await this.data.getMenuItemsForSubMenu(req.params.sectionId as string);
      const existingIds = new Set(existing.map((m) => m.id));
      if (ids.length !== existing.length || ids.some((id) => !existingIds.has(id))) {
        throw badRequest('menuItemIds must list every item in this section exactly once');
      }
      for (let i = 0; i < ids.length; i++) {
        await this.data.updateMenuItem(ids[i], new MenuItem(null, null, null, null, null, i + 1));
      }
      res.sendStatus(204);
    }));

    // ---- Menu items (an item placed on a section, with its prices) ----

    this.router.get('/menu-items/:menuItemId', handle(async (req, res) => {
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      const { section, menu } = await loadSection(menuItem.subMenuId!);
      const placements = await this.data.getMenuItemsForItem(menuItem.itemId!);
      const itemRecord = await this.data.getItem(menuItem.itemId!);
      // What the widget shows for this item when it has no image of its own, in the same order
      // as the widget format in routes/menus.ts (the menu board skips the brewery step)
      const brewery = itemRecord?.breweryId ? await this.data.getBrewery(itemRecord.breweryId) : null;
      const logoFallback = brewery?.defaultLogo ? 'brewery' : menu.logo ? 'menu' : 'none';
      res.json({
        menuItemId: menuItem.id,
        active: MenuItem.isActive(menuItem),
        // This item's own image (a data: URL), or null
        logo: logoDataUrl(menuItem.itemLogo),
        logoFallback,
        section: { id: section.id, displayName: section.displayName },
        menu: { id: menu.id, displayName: menu.displayName },
        item: await describeItem(await this.data.getItem(menuItem.itemId!)),
        pours: await describePours(menuItem.id!),
        // How many other places this item appears; edits to the item itself show up there too
        otherPlacementCount: placements.length - 1,
      });
    }));

    // Saves the item's details and this placement's prices together
    this.router.put('/menu-items/:menuItemId', handle(async (req, res) => {
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      const pours = parsePours(req.body);
      await validatePours(pours);
      if (req.body?.item) {
        const original = await this.data.getItem(menuItem.itemId!);
        const updated = await itemFromBody(req.body.item);
        // Category isn't edited in the client; keep whatever it was
        updated.category = original?.category ?? null;
        await this.data.replaceItem(menuItem.itemId!, updated);
      }
      if (pours !== null) await replacePours(menuItem.id!, pours);
      res.sendStatus(204);
    }));

    /*
    Marks a placement active or inactive: { active: boolean }. An inactive item stays on its
    section, keeping its place in the order and its prices, but is left off the published menu
    views (print, menu board images and widget) until it's marked active again.
    */
    this.router.put('/menu-items/:menuItemId/active', handle(async (req, res) => {
      const active = req.body?.active;
      if (typeof active !== 'boolean') throw badRequest('active must be true or false');
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      const updated = await this.data.setMenuItemActive(menuItem.id!, active);
      res.json({ menuItemId: updated.id, active: MenuItem.isActive(updated) });
    }));

    /*
    Sets or replaces this item's own image: { logo: base64 }. The website widget and menu board
    menu board show it for the item. Without one, the widget falls back to the brewery's logo, then the
    menu's, and the menu board to the menu's.
    */
    this.router.put('/menu-items/:menuItemId/logo', handle(async (req, res) => {
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      const logo = parseLogo(req.body);
      await this.data.setMenuItemLogo(menuItem.id!, logo);
      res.json({ logo: logoDataUrl(logo) });
    }));

    this.router.delete('/menu-items/:menuItemId/logo', handle(async (req, res) => {
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      await this.data.setMenuItemLogo(menuItem.id!, null);
      res.sendStatus(204);
    }));

    // Takes an item off a section (the item itself stays in the library)
    this.router.delete('/menu-items/:menuItemId', handle(async (req, res) => {
      const menuItem = await this.data.getMenuItem(req.params.menuItemId as string);
      if (!menuItem) throw notFound('Menu item');
      for (const saleContainer of await this.data.getSaleContainersForMenuItem(menuItem.id!)) {
        await this.data.removeSaleContainer(saleContainer.id!);
      }
      await this.data.removeMenuItem(menuItem.id!);
      res.sendStatus(204);
    }));

    // ---- Library ----

    this.router.get('/items', handle(async (_req, res) => {
      const items = await this.data.getItems();
      const breweries = new Map((await this.data.getBreweries()).map((b) => [b.id, b.name]));
      res.json(items
        .map((item) => ({
          id: item.id,
          displayName: item.displayName,
          internalName: item.internalName,
          breweryId: item.breweryId,
          breweryName: item.breweryId ? breweries.get(item.breweryId) ?? null : null,
          style: item.style,
          abv: item.abv,
        }))
        .sort((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? '')));
    }));

    // Adds an item to the library without putting it on a menu
    this.router.post('/items', handle(async (req, res) => {
      const created = await this.data.addItem(await itemFromBody(req.body));
      res.status(201).json(await describeItem(created));
    }));

    const loadItem = async (itemId: string) => {
      const item = await this.data.getItem(itemId);
      if (!item) throw notFound('Item');
      return item;
    };

    this.router.get('/items/:itemId', handle(async (req, res) => {
      const item = await loadItem(req.params.itemId as string);
      const placements = [];
      for (const menuItem of await this.data.getMenuItemsForItem(item.id!)) {
        placements.push(await describePlacement(menuItem));
      }
      placements.sort(byPlacement);
      res.json({ ...(await describeItem(item)), placementCount: placements.length, placements });
    }));

    // Saves an item's details. They're shared by every menu the item is on.
    this.router.put('/items/:itemId', handle(async (req, res) => {
      const original = await loadItem(req.params.itemId as string);
      const updated = await itemFromBody(req.body);
      // Category isn't edited in the client; keep whatever it was
      updated.category = original.category;
      res.json(await describeItem(await this.data.replaceItem(original.id!, updated)));
    }));

    // Deletes an item from the library. Only allowed once it's off every menu (409 otherwise).
    this.router.delete('/items/:itemId', handle(async (req, res) => {
      const removed = await this.data.removeItem(req.params.itemId as string);
      if (!removed) throw notFound('Item');
      res.sendStatus(204);
    }));

    this.router.get('/breweries', handle(async (_req, res) => {
      const breweries = await this.data.getBreweries();
      res.json(breweries
        .map((b) => ({ id: b.id, name: b.name, location: b.location, hasLogo: Boolean(b.defaultLogo) }))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')));
    }));

    this.router.post('/breweries', handle(async (req, res) => {
      const name = requiredString(req.body, 'name');
      const location = optionalString(req.body, 'location', 200);
      const brewery = await this.data.addBrewery(new Brewery(null, name, null, location));
      res.status(201).json({ id: brewery.id, name: brewery.name, location: brewery.location, hasLogo: false });
    }));

    const describeBrewery = async (brewery: Brewery) => {
      const items = (await this.data.getItems())
        .filter((item) => item.breweryId === brewery.id)
        .map((item) => ({ id: item.id, displayName: item.displayName, style: item.style, abv: item.abv }))
        .sort((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? ''));
      return {
        id: brewery.id,
        name: brewery.name,
        location: brewery.location,
        logo: logoDataUrl(brewery.defaultLogo),
        items,
      };
    };

    const loadBrewery = async (breweryId: string) => {
      const brewery = await this.data.getBrewery(breweryId);
      if (!brewery) throw notFound('Brewery');
      return brewery;
    };

    this.router.get('/breweries/:breweryId', handle(async (req, res) => {
      res.json(await describeBrewery(await loadBrewery(req.params.breweryId as string)));
    }));

    // Updates a brewery's name and location (the logo has its own routes below)
    this.router.patch('/breweries/:breweryId', handle(async (req, res) => {
      const brewery = await loadBrewery(req.params.breweryId as string);
      const name = requiredString(req.body, 'name');
      const location = optionalString(req.body, 'location', 200);
      const updated = await this.data.replaceBrewery(brewery.id!, new Brewery(null, name, brewery.defaultLogo, location));
      res.json(await describeBrewery(updated));
    }));

    // Sets or replaces a brewery's logo (used for its beers on the menu board and widget when
    // an item doesn't have its own)
    this.router.put('/breweries/:breweryId/logo', handle(async (req, res) => {
      const brewery = await loadBrewery(req.params.breweryId as string);
      const logo = parseLogo(req.body);
      await this.data.replaceBrewery(brewery.id!, new Brewery(null, brewery.name, logo, brewery.location));
      res.json({ logo: logoDataUrl(logo) });
    }));

    this.router.delete('/breweries/:breweryId/logo', handle(async (req, res) => {
      const brewery = await loadBrewery(req.params.breweryId as string);
      await this.data.replaceBrewery(brewery.id!, new Brewery(null, brewery.name, null, brewery.location));
      res.sendStatus(204);
    }));

    // ---- Pour sizes (containers) ----

    // priceCount: how many item prices use this pour size. It can only be deleted at 0.
    const describeContainer = async (c: ItemContainer) => ({
      id: c.id,
      displayName: c.displayName,
      containerName: c.containerName,
      order: c.order,
      priceCount: (await this.data.getSaleContainersForContainer(c.id!)).length,
    });

    const loadContainer = async (containerId: string) => {
      const container = await this.data.getContainer(containerId);
      if (!container) throw notFound('Pour size');
      return container;
    };

    // The container name (e.g. "Pint glass") tells apart pour sizes that share a display name;
    // when it's left blank it's the same as the display name.
    const containerFromBody = (body: any, order: number | null): ItemContainer => {
      const displayName = requiredString(body, 'displayName');
      const containerName = optionalString(body, 'containerName', 200) ?? displayName;
      return new ItemContainer(null, containerName, displayName, order);
    };

    this.router.get('/containers', handle(async (_req, res) => {
      const containers = await this.data.getContainers();
      const described = [];
      for (const container of containers) described.push(await describeContainer(container));
      res.json(described.sort(byOrder));
    }));

    // Adds a pour size to the end of the list
    this.router.post('/containers', handle(async (req, res) => {
      const existing = await this.data.getContainers();
      const nextOrder = existing.reduce((max, c) => Math.max(max, c.order ?? 0), 0) + 1;
      const container = await this.data.addContainer(containerFromBody(req.body, nextOrder));
      res.status(201).json(await describeContainer(container));
    }));

    // Reorders the pour sizes (the column order on menus) to match the given list of IDs
    this.router.put('/containers/order', handle(async (req, res) => {
      const ids = idList(req.body, 'containerIds');
      const existing = await this.data.getContainers();
      const existingIds = new Set(existing.map((c) => c.id));
      if (ids.length !== existing.length || new Set(ids).size !== ids.length || ids.some((id) => !existingIds.has(id))) {
        throw badRequest('containerIds must list every pour size exactly once');
      }
      // Orders start at 1: the data layer treats a falsy order as "unchanged"
      for (let i = 0; i < ids.length; i++) {
        await this.data.updateContainer(ids[i], new ItemContainer(null, null, null, i + 1));
      }
      res.sendStatus(204);
    }));

    this.router.patch('/containers/:containerId', handle(async (req, res) => {
      const container = await loadContainer(req.params.containerId as string);
      const updated = await this.data.updateContainer(container.id!, containerFromBody(req.body, null));
      res.json(await describeContainer(updated));
    }));

    // The items priced in this pour size, and where, so they can be found before deleting it
    this.router.get('/containers/:containerId/uses', handle(async (req, res) => {
      const container = await loadContainer(req.params.containerId as string);
      const uses = [];
      for (const saleContainer of await this.data.getSaleContainersForContainer(container.id!)) {
        const menuItem = await this.data.getMenuItem(saleContainer.menuItemId);
        if (!menuItem) continue;
        const item = await this.data.getItem(menuItem.itemId!);
        uses.push({ ...(await describePlacement(menuItem)), itemName: item?.displayName ?? 'Item', price: saleContainer.price });
      }
      uses.sort((a, b) => byPlacement(a, b) || a.itemName.localeCompare(b.itemName));
      res.json(uses);
    }));

    // Deletes a pour size. Only allowed once no item prices use it (409 otherwise).
    this.router.delete('/containers/:containerId', handle(async (req, res) => {
      const removed = await this.data.removeContainer(req.params.containerId as string);
      if (!removed) throw notFound('Pour size');
      res.sendStatus(204);
    }));

    // Unknown /api routes get a JSON 404 rather than falling through to the HTML routes
    this.router.use(handle(async () => {
      throw notFound('API route');
    }, 'READER'));
  }
}

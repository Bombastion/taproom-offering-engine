import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { LocalDataProvider } from '../../storage/providers';
import pdfkit from 'pdfkit';
import { unzipSync } from 'fflate';
import * as mupdf from 'mupdf';
import { MenusRoutes } from '../../routes/menus';
import { defaultBoardDesign } from '../../models/boardDesign';
import { blueBoardDesign } from '../board/designs';
import { Item } from '../../models/items';
import { Menu, MenuItem, SubMenu } from '../../models/menus';
import { addUser, Fixture, memoryProvider, seed, TINY_PNG } from '../helpers';
import { getPdf, pageSizes, plainText, textLines, textRows } from '../pdf';

// The public, read-only menu formats: the JSON the Wix widget polls (?format=widget), the
// printable PDF menu (?format=print) and the menu board images (?format=digital).

// Most of these tests draw the board with a design saved for the menu whose measurements they know
// (blueBoardDesign); the ones about what a menu with no saved design gets say so
const BOARD_SAFE_MARGIN = blueBoardDesign().canvas.safeMarginPx;
const BOARD_SECTION_GAP = blueBoardDesign().sections.gapPx;

// ---- Reading the print view ----
// The tests look at what the PDF says, not at how it is drawn.

// The menu's print view: the response and the PDF in it
const printOf = (menuId: string | null | undefined, from: Express = app) => getPdf(from, `/menus/${menuId}?format=print`);
// All the text of the menu's print view, a line to a row
async function printText(menuId: string | null | undefined, from: Express = app): Promise<string> {
  return plainText((await printOf(menuId, from)).pdf);
}

// The first line of text of each item, as printed in the default design's item column, in order
async function itemLines(menuId: string | null | undefined): Promise<string[]> {
  const { pdf } = await printOf(menuId);
  return textRows(pdf, [0, 420]).filter((row) => row.lines[0].size > 10 && row.lines[0].size < 11).map((row) => row.text);
}

let provider: LocalDataProvider;
let data: Fixture;
let app: Express;

beforeEach(async () => {
  // Designs belong to a user, like the menu they are for
  const shared = memoryProvider();
  const owner = await addUser(shared);
  provider = shared.forOwner(owner.organizationId) as LocalDataProvider;
  data = await seed(provider);
  await provider.setMenuDesign(data.menu.id!, 'board', blueBoardDesign());
  app = express();
  app.use('/menus', new MenusRoutes(shared).router);
});

describe('GET /menus/:menuId', () => {
  it('404s for an unknown menu', async () => {
    expect((await request(app).get('/menus/nope')).status).toBe(404);
    expect((await request(app).get('/menus/nope?format=widget')).status).toBe(404);
  });

  it('returns the raw menu as JSON by default and with ?format=json', async () => {
    for (const url of [`/menus/${data.menu.id}`, `/menus/${data.menu.id}?format=json`]) {
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: data.menu.id, internalName: 'on-tap', displayName: 'Currently On Tap', logo: TINY_PNG });
    }
  });

  it('400s for an unknown format', async () => {
    expect((await request(app).get(`/menus/${data.menu.id}?format=xml`)).status).toBe(400);
  });
});

describe('?format=widget', () => {
  it('nests sections and items, skipping empty sections', async () => {
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: data.menu.id,
      displayName: 'Currently On Tap',
      logo: `data:image/png;base64,${TINY_PNG}`,
      generatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      sections: [
        {
          displayName: 'Drafts',
          items: [
            {
              breweryName: 'Example Brewery',
              breweryLocation: 'Nowhere, US',
              displayName: 'Hazy Sequence',
              style: 'NEIPA',
              abv: 6.5,
              description: 'Juicy',
              // No item or brewery logo, so the menu's logo is used
              logo: `data:image/png;base64,${TINY_PNG}`,
            },
            expect.objectContaining({ displayName: 'Pils' }),
          ],
        },
        {
          displayName: 'Guest Taps',
          items: [expect.objectContaining({ displayName: 'Guest Sour', breweryName: 'Guest Co', breweryLocation: null })],
        },
      ],
    });
  });

  it('follows section and item order, with unordered entries last', async () => {
    await provider.updateSubMenu(data.sections.drafts.id!, { id: null, internalName: null, displayName: null, menuId: null, order: 5 });
    await provider.updateMenuItem(data.menuItems.hazyOnDrafts.id!, { id: null, menuId: null, itemId: null, subMenuId: null, itemLogo: null, order: 9 });
    const unordered = await provider.addSubMenu({ id: null, internalName: 'u', displayName: 'Unordered', menuId: data.menu.id, order: null });
    await provider.addMenuItem({ id: null, menuId: data.menu.id, itemId: data.items.pretzel.id, subMenuId: unordered.id, itemLogo: null, order: null });

    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.body.sections.map((s: { displayName: string }) => s.displayName)).toEqual(['Guest Taps', 'Drafts', 'Unordered']);
    expect(res.body.sections[1].items.map((i: { displayName: string }) => i.displayName)).toEqual(['Pils', 'Hazy Sequence']);
  });

  it('prefers the item logo, then the brewery logo, then the menu logo', async () => {
    const itemLogo = 'aXRlbS1sb2dv';
    await provider.updateMenuItem(data.menuItems.pilsOnDrafts.id!, { id: null, menuId: null, itemId: null, subMenuId: null, itemLogo, order: null });
    await provider.replaceMenu(data.menu.id!, { ...data.menu, logo: null });

    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    const [drafts, guest] = res.body.sections;
    expect(res.body.logo).toBeNull();
    expect(drafts.items[0].logo).toBeNull(); // Hazy: nothing to fall back to
    expect(drafts.items[1].logo).toBe(`data:image/png;base64,${itemLogo}`); // Pils: its own logo
    expect(guest.items[0].logo).toBe(`data:image/png;base64,${TINY_PNG}`); // Guest Sour: brewery logo
  });

  it("shows an item's own image set through the editor, and falls back once it's removed", async () => {
    await provider.setMenuItemLogo(data.menuItems.sourOnGuest.id!, 'aXRlbS1sb2dv');
    let res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.body.sections[1].items[0].logo).toBe('data:image/png;base64,aXRlbS1sb2dv');
    await provider.setMenuItemLogo(data.menuItems.sourOnGuest.id!, null);
    res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.body.sections[1].items[0].logo).toBe(`data:image/png;base64,${TINY_PNG}`); // brewery logo
  });

  it('leaves pour sizes and prices out entirely', async () => {
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(JSON.stringify(res.body)).not.toMatch(/pours|price/i);
  });

  it('handles items with no brewery', async () => {
    await provider.addMenuItem({ id: null, menuId: data.menu.id, itemId: data.items.pretzel.id, subMenuId: data.sections.empty.id, itemLogo: null, order: 1 });
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    const snacks = res.body.sections.find((s: { displayName: string }) => s.displayName === 'Empty');
    expect(snacks.items[0]).toMatchObject({ displayName: 'Pretzel', breweryName: null, breweryLocation: null, style: null, abv: null });
  });
});

describe('inactive items', () => {
  beforeEach(async () => {
    await provider.setMenuItemActive(data.menuItems.hazyOnDrafts.id!, false);
  });

  it('leaves inactive items out of the widget', async () => {
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    const drafts = res.body.sections.find((s: { displayName: string }) => s.displayName === 'Drafts');
    expect(drafts.items.map((i: { displayName: string }) => i.displayName)).toEqual(['Pils']);
  });

  it('skips a section in the widget when everything on it is inactive', async () => {
    await provider.setMenuItemActive(data.menuItems.sourOnGuest.id!, false);
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.body.sections.map((s: { displayName: string }) => s.displayName)).toEqual(['Drafts']);
  });

  it('shows items again in their configured spot once reactivated', async () => {
    await provider.setMenuItemActive(data.menuItems.hazyOnDrafts.id!, true);
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    const drafts = res.body.sections.find((s: { displayName: string }) => s.displayName === 'Drafts');
    expect(drafts.items.map((i: { displayName: string }) => i.displayName)).toEqual(['Hazy Sequence', 'Pils']);
  });

  it('leaves inactive items, and sections with nothing active, out of the print view', async () => {
    await provider.setMenuItemActive(data.menuItems.sourOnGuest.id!, false);
    const text = await printText(data.menu.id);
    expect(text).toContain('Pils');
    expect(text).not.toContain('Hazy Sequence');
    expect(text).not.toContain('GUEST TAPS');
    expect(text).not.toContain('Guest Sour');
    // Only the inactive Hazy Sequence had a Taster price
    expect(text).not.toContain('TASTER');
  });
});

// Puts Pils ahead of Hazy Sequence on Drafts, the opposite of the order they were added in
async function swapDrafts() {
  await provider.updateMenuItem(data.menuItems.hazyOnDrafts.id!, new MenuItem(null, null, null, null, null, 3));
}

describe('?format=print', () => {
  it('is a PDF the browser shows in place, named after the menu', async () => {
    const { res, pdf } = await printOf(data.menu.id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/^inline; filename="currently-on-tap-\d{13}\.pdf"$/);
    // Never kept: the menu changes whenever it is edited
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe('%PDF-');
  });

  it('sends an address with no stamp on to the same address with one, which is never kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-30T23:00:00.000Z'));
      const res = await request(app).get(`/menus/${data.menu.id}?format=print`).redirects(0);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`/menus/${data.menu.id}?format=print&v=1796079600000`);
      expect(res.headers['cache-control']).toBe('no-store');
      // Other parts of the address stay, and a stamp that is not a number is replaced
      const other = await request(app).get(`/menus/${data.menu.id}?v=abc&format=print&x=1`).redirects(0);
      expect(other.headers.location).toBe(`/menus/${data.menu.id}?v=1796079600000&format=print&x=1`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws the PDF for a stamped address, with the stamp in its name and nothing kept', async () => {
    const res = await request(app).get(`/menus/${data.menu.id}?format=print&v=1796079600000`).redirects(0).buffer(true).parse((response, callback) => {
      response.on('data', () => {});
      response.on('end', () => callback(null, null));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('inline; filename="currently-on-tap-1796079600000.pdf"');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is saved under a new name each time it is asked for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-30T23:00:00.000Z'));
      const first = (await printOf(data.menu.id)).res.headers['content-disposition'];
      vi.setSystemTime(new Date('2026-11-30T23:00:00.001Z'));
      const second = (await printOf(data.menu.id)).res.headers['content-disposition'];
      expect(first).toBe('inline; filename="currently-on-tap-1796079600000.pdf"');
      expect(second).toBe('inline; filename="currently-on-tap-1796079600001.pdf"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('still 404s for a menu that does not exist, without redirecting', async () => {
    expect((await request(app).get('/menus/nope?format=print').redirects(0)).status).toBe(404);
  });

  it("lists each section's items in their configured order", async () => {
    await swapDrafts();
    const lines = await itemLines(data.menu.id);
    const [pils, hazy] = [lines.findIndex((line) => line.includes('Pils')), lines.findIndex((line) => line.includes('Hazy Sequence'))];
    expect(pils).toBeGreaterThan(-1);
    expect(pils).toBeLessThan(hazy);
  });

  it('is drawn on letter-size paper, as the default design says', async () => {
    expect(pageSizes((await printOf(data.menu.id)).pdf)).toEqual([{ width: 612, height: 792 }]);
  });

  it('has no footer unless the design asks for one', async () => {
    expect(await printText(data.menu.id)).not.toContain('WiFi');
  });

  it('prints the footer from the stored design', async () => {
    // Designs belong to a user, like the menu they are for
    const owned = memoryProvider();
    const owner = await addUser(owned);
    const mine = await seed(owned.forOwner(owner.organizationId));
    await owned.forOwner(owner.organizationId).setMenuDesign(mine.menu.id!, 'print', { footer: { show: true, text: 'WiFi Name: Example Brewery / Password: @example_brew' } });
    const ownedApp = express();
    ownedApp.use('/menus', new MenusRoutes(owned).router);
    expect(await printText(mine.menu.id, ownedApp)).toContain('WiFi Name: Example Brewery / Password: @example_brew');
  });

  it('falls back to the default design, and says why, when the stored design can no longer be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await provider.setMenuDesign(data.menu.id!, 'print', { version: 1, page: { background: 'not a color' } });
    const { res, pdf } = await printOf(data.menu.id);
    expect(res.status).toBe(200);
    expect(plainText(pdf)).toContain('Hazy Sequence');
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`menu ${data.menu.id}`), expect.anything());
    error.mockRestore();
  });

  it('draws each section, its pour-size columns and prices', async () => {
    const { pdf } = await printOf(data.menu.id);
    const text = plainText(pdf);
    for (const expected of ['DRAFTS', 'GUEST TAPS', 'Hazy Sequence', 'Pils', 'Guest Sour', 'Example Brewery', 'NEIPA', '6.5%', 'Juicy']) {
      expect(text).toContain(expected);
    }
    // Prices always show cents
    for (const price of ['$8.00', '$6.50', '$12.00', '$3.00']) expect(text).toContain(price);
    // A size an item doesn't come in leaves its cell empty, with no stray $
    expect(text.match(/\$/g)).toHaveLength(4);
    // Pour-size columns follow the containers' order within a section
    const lines = textLines(pdf);
    const x = (heading: string) => lines.find((line) => line.text === heading)!.x;
    expect(x('TASTER')).toBeLessThan(x('FULL POUR'));
    expect(text.slice(0, text.indexOf('GUEST TAPS'))).not.toContain('CROWLER');
  });
});

// Call this inside a describe that spies on pdfkit, so each test starts with the real thing
function restoringPdfkit() {
  afterEach(() => {
    vi.restoreAllMocks();
  });
}

// Requests the menu board and returns every string drawn on it, in order
async function textDrawnOnBoard() {
  const text = vi.spyOn(pdfkit.prototype, 'text');
  const res = await request(app).get(`/menus/${data.menu.id}?format=digital`).buffer(true).parse((response, callback) => {
    response.on('data', () => {});
    response.on('end', () => callback(null, null));
  });
  expect(res.status).toBe(200);
  return text.mock.calls.map(([drawn]) => drawn);
}

describe('items missing a style or an ABV', () => {
  // Added to the end of Drafts, all at Example Brewery
  async function addDrafts(...items: Array<[string, string | null, number | null]>) {
    for (const [i, [name, style, abv]] of items.entries()) {
      const item = await provider.addItem(new Item(null, `extra-${i}`, name, data.breweries.example.id, style, abv, null, 'beer'));
      await provider.addMenuItem(new MenuItem(null, data.menu.id, item.id, data.sections.drafts.id, null, 10 + i));
    }
  }
  const ITEMS: Array<[string, string | null, number | null]> = [
    ['Style Only', 'Stout', null],
    ['ABV Only', null, 4.8],
    ['Bare', null, null],
    ['Zero', 'NA Lager', 0],
  ];

  it('leaves out a missing ABV or style on the print view, with no blank or stray bullet', async () => {
    await addDrafts(...ITEMS);
    const lines = await itemLines(data.menu.id);
    expect(lines).toContain('Example Brewery · Style Only · Stout');
    expect(lines).toContain('Example Brewery · ABV Only · 4.8%');
    expect(lines).toContain('Example Brewery · Bare');
    // A beer with no ABV set isn't the same as 0%
    expect(lines).toContain('Example Brewery · Zero · NA Lager · 0%');
    expect(lines).toContain('Example Brewery · Hazy Sequence · NEIPA · 6.5%');
    expect(lines.filter((line) => /null|undefined|[^\d]%$/.test(line))).toEqual([]);
  });

  describe('on the menu board', () => {
    restoringPdfkit();

    it('leaves out a missing ABV or style, and shows an ABV of 0', async () => {
      await addDrafts(...ITEMS);
      const drawn = await textDrawnOnBoard();
      // The name is drawn first, then its details in a second colour. A missing detail is left out
      // entirely; one that is there is set off by two spaces.
      const detailAfter = (name: string) => {
        const after = drawn[drawn.indexOf(`Example Brewery ${name}`) + 1];
        return typeof after === 'string' && after.startsWith('  ') ? after : '';
      };
      expect(detailAfter('Hazy Sequence')).toBe('  NEIPA  6.5%');
      expect(detailAfter('Style Only')).toBe('  Stout');
      expect(detailAfter('ABV Only')).toBe('  4.8%');
      expect(detailAfter('Bare')).toBe('');
      expect(detailAfter('Zero')).toBe('  NA Lager  0%');
      expect(drawn.filter((text) => /null|undefined/.test(String(text)))).toEqual([]);
    });

    it('shows no "null" for an item with no brewery, style or ABV at all', async () => {
      const item = await provider.addItem(new Item(null, 'plain', 'Pretzel', null, null, null, null, 'snacks'));
      await provider.addMenuItem(new MenuItem(null, data.menu.id, item.id, data.sections.drafts.id, null, 10));
      const drawn = await textDrawnOnBoard();
      expect(drawn).toContain('Pretzel');
      expect(drawn.filter((text) => /null|undefined/.test(String(text)))).toEqual([]);
    });
  });
});

describe('sections hidden from some views', () => {
  const hide = (hiddenOn: string[]) => provider.updateSubMenu(data.sections.guestTaps.id!, new SubMenu(null, null, null, null, null, hiddenOn));
  const sectionNames = async (format: string) => {
    if (format === 'print') return printText(data.menu.id);
    return (await request(app).get(`/menus/${data.menu.id}?format=${format}`)).body.sections.map((s: { displayName: string }) => s.displayName);
  };

  it('shows every section on every view by default', async () => {
    expect(await sectionNames('widget')).toEqual(['Drafts', 'Guest Taps']);
    const text = await sectionNames('print');
    expect(text).toContain('GUEST TAPS');
    expect(text).toContain('Guest Sour');
  });

  it('leaves a section, its heading and its items off the print view only', async () => {
    await hide(['print']);
    const text = await sectionNames('print');
    expect(text).toContain('DRAFTS');
    expect(text).toContain('Hazy Sequence');
    expect(text).not.toContain('GUEST TAPS');
    expect(text).not.toContain('Guest Sour');
    expect(text).not.toContain('Guest Co');
    // Still on the widget
    expect(await sectionNames('widget')).toEqual(['Drafts', 'Guest Taps']);
  });

  it('leaves a section off the widget only', async () => {
    await hide(['widget']);
    expect(await sectionNames('widget')).toEqual(['Drafts']);
    expect(await sectionNames('print')).toContain('Guest Sour');
  });

  it('copes with every section being hidden from the print view', async () => {
    await provider.updateSubMenu(data.sections.drafts.id!, new SubMenu(null, null, null, null, null, ['print']));
    await hide(['print']);
    const { res, pdf } = await printOf(data.menu.id);
    expect(res.status).toBe(200);
    expect(plainText(pdf)).not.toContain('Hazy Sequence');
    expect(plainText(pdf)).not.toContain('Guest Sour');
  });

  describe('on the menu board', () => {
    restoringPdfkit();

    it('still draws a section that is only hidden from the print view', async () => {
      await hide(['print', 'widget']);
      const drawn = await textDrawnOnBoard();
      expect(drawn).toContain('Guest Taps');
      expect(drawn).toContain('Guest Co Guest Sour');
    });

    it('leaves a hidden section and its items off', async () => {
      await hide(['board']);
      const drawn = await textDrawnOnBoard();
      expect(drawn).toContain('Drafts');
      expect(drawn).not.toContain('Guest Taps');
      expect(drawn.filter((text) => String(text).includes('Guest'))).toEqual([]);
    });
  });
});

describe('the default brewery', () => {
  const setDefault = (breweryId: string | null) =>
    provider.replaceMenu(data.menu.id!, new Menu(null, data.menu.internalName, data.menu.displayName, data.menu.logo, breweryId));

  it('is named on the print view when the menu has no default brewery', async () => {
    expect((await itemLines(data.menu.id)).filter(Boolean)).toEqual([
      expect.stringMatching(/^Example Brewery · Hazy Sequence/),
      expect.stringMatching(/^Example Brewery · Pils/),
      expect.stringMatching(/^Guest Co · Guest Sour/),
    ]);
  });

  it("is left off the print view, with no stray bullet, while other breweries stay", async () => {
    await setDefault(data.breweries.example.id!);
    const lines = (await itemLines(data.menu.id)).filter(Boolean);
    expect(lines).toEqual([
      expect.stringMatching(/^Hazy Sequence · NEIPA · 6.5%/),
      expect.stringMatching(/^Pils · Pilsner · 4.8%/),
      expect.stringMatching(/^Guest Co · Guest Sour/),
    ]);
    // Nowhere on the page is the default brewery named any more
    expect(await printText(data.menu.id)).not.toContain('Example Brewery');
  });

  it('is still named in the widget, which has its own brewery field', async () => {
    await setDefault(data.breweries.example.id!);
    const res = await request(app).get(`/menus/${data.menu.id}?format=widget`);
    expect(res.body.sections[0].items.map((item: { breweryName: string }) => item.breweryName)).toEqual(['Example Brewery', 'Example Brewery']);
  });

  describe('on the menu board', () => {
    restoringPdfkit();

    it('names every brewery when the menu has no default brewery', async () => {
      const drawn = await textDrawnOnBoard();
      expect(drawn).toContain('Example Brewery Pils');
      expect(drawn).toContain('Example Brewery Hazy Sequence');
      expect(drawn).toContain('Guest Co Guest Sour');
    });

    it("leaves the default brewery's name off but keeps other breweries", async () => {
      await setDefault(data.breweries.example.id!);
      const drawn = await textDrawnOnBoard();
      expect(drawn).toContain('Pils');
      expect(drawn).toContain('Hazy Sequence');
      expect(drawn).toContain('Guest Co Guest Sour');
      expect(drawn.filter((text) => String(text).includes('Example Brewery'))).toEqual([]);
    });
  });
});

describe('?format=digital', () => {
  restoringPdfkit();

  it("draws each section's items in their configured order", async () => {
    await swapDrafts();
    const drawn = await textDrawnOnBoard();
    const at = (text: string) => drawn.indexOf(text);
    expect(at('Example Brewery Pils')).toBeGreaterThan(-1);
    expect(at('Example Brewery Pils')).toBeLessThan(at('Example Brewery Hazy Sequence'));
    expect(at('Example Brewery Hazy Sequence')).toBeLessThan(at('Guest Co Guest Sour'));
  });

  // Fetches a response body as raw bytes
  const binary = (url: string) =>
    request(app).get(url).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });

  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const BOARD_BLUE = [0x17, 0x5a, 0x6c];
  const SECTION_HEADER_GREY = [0x2b, 0x2b, 0x2b];
  const DEFAULT_BACKGROUND = [1, 3, 5].map((i) => parseInt(defaultBoardDesign().canvas.background.slice(i, i + 2), 16));

  const decode = (png: Uint8Array) => {
    const pixmap = new mupdf.Image(png).toPixmap();
    const pixels = pixmap.getPixels();
    const stride = pixmap.getStride();
    const channels = pixmap.getNumberOfComponents();
    return {
      width: pixmap.getWidth(),
      height: pixmap.getHeight(),
      at: (x: number, y: number) => [...pixels.subarray(y * stride + x * channels, y * stride + x * channels + 3)],
    };
  };

  // Every pixel within `margin` of an edge that isn't the background colour
  const marginIntrusions = (image: ReturnType<typeof decode>, margin: number) => {
    const bad: string[] = [];
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const inMargin = x < margin || y < margin || x >= image.width - margin || y >= image.height - margin;
        if (inMargin && image.at(x, y).join() !== BOARD_BLUE.join()) bad.push(`${x},${y}`);
      }
    }
    return bad;
  };

  // Puts enough items on the Drafts section that the board needs more than one page. Some have
  // names too long to fit on a line.
  async function fillDrafts(count: number) {
    for (let i = 0; i < count; i++) {
      const long = i % 5 === 0 ? ' Barrel Aged Imperial Pastry Stout With Vanilla Cocoa Nibs And Toasted Coconut' : '';
      const item = await provider.addItem(new Item(null, `extra-${i}`, `Extra ${i}${long}`, data.breweries.example.id, 'Stout', 7.1, null, 'beer'));
      await provider.addMenuItem(new MenuItem(null, data.menu.id, item.id, data.sections.drafts.id, null, 10 + i));
    }
  }

  it('returns the menu board as a ZIP of PNG images', async () => {
    const res = await binary(`/menus/${data.menu.id}?format=digital`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename=menu-board\.zip$/);
    const files = unzipSync(new Uint8Array(res.body as Buffer));
    // The seeded menu fits on one page
    expect(Object.keys(files)).toEqual(['menu-board-1.png']);
    expect([...files['menu-board-1.png'].subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    const image = decode(files['menu-board-1.png']);
    expect([image.width, image.height]).toEqual([1080, 1920]);
  });

  it('returns a single page as an image with &page=N', async () => {
    await fillDrafts(40);
    const zipped = unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer));
    const pageCount = Object.keys(zipped).length;
    expect(pageCount).toBeGreaterThan(1);
    expect(Object.keys(zipped)).toEqual(Array.from({ length: pageCount }, (_, i) => `menu-board-${i + 1}.png`));

    const second = await binary(`/menus/${data.menu.id}?format=digital&page=2`);
    expect(second.status).toBe(200);
    expect(second.headers['content-type']).toBe('image/png');
    expect(second.headers['content-disposition']).toBe('inline; filename=menu-board-2.png');
    expect(new Uint8Array(second.body as Buffer)).toEqual(zipped['menu-board-2.png']);
  });

  it('rejects a page that is not a positive whole number, and 404s one past the end', async () => {
    for (const bad of ['0', '-1', 'two', '1.5', '', '1&page=2']) {
      expect((await request(app).get(`/menus/${data.menu.id}?format=digital&page=${bad}`)).status).toBe(400);
    }
    expect((await request(app).get(`/menus/${data.menu.id}?format=digital&page=2`)).status).toBe(404);
  });

  describe('with a stored design', () => {
    // Designs belong to a user, like the menu they are for
    beforeEach(async () => {
      const shared = memoryProvider();
      const owner = await addUser(shared);
      provider = shared.forOwner(owner.organizationId) as LocalDataProvider;
      data = await seed(provider);
      app = express();
      app.use('/menus', new MenusRoutes(shared).router);
    });

    const firstPage = async () => decode(unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer))['menu-board-1.png']);

    it('draws the board the way the menu\'s board design says', async () => {
      await provider.setMenuDesign(data.menu.id!, 'board', { version: 1, canvas: { background: '#101010', safeMarginPx: 100 }, sections: { bar: { background: '#e0a526' } } });
      const image = await firstPage();
      // (Colors come out of the PDF renderer within a shade of what was asked for)
      const close = (actual: number[], expected: number[]) => expect(actual.map((value, i) => Math.abs(value - expected[i])).every((diff) => diff <= 1)).toBe(true);
      close(image.at(2, 2), [0x10, 0x10, 0x10]);
      // The bar is inside the bigger margin, in its new color
      close(image.at(99, 100 + 150 + 10 + 20), [0x10, 0x10, 0x10]);
      close(image.at(101, 100 + 150 + 10 + 20), [0xe0, 0xa5, 0x26]);
    });

    it('is drawn with the default design until one is saved', async () => {
      expect((await firstPage()).at(2, 2)).toEqual(DEFAULT_BACKGROUND);
    });

    it('is not affected by the print design', async () => {
      await provider.setMenuDesign(data.menu.id!, 'print', { version: 1, page: { background: '#ff0000' } });
      expect((await firstPage()).at(2, 2)).toEqual(DEFAULT_BACKGROUND);
    });

    it('falls back to the default, and says why, when the stored design can no longer be read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await provider.setMenuDesign(data.menu.id!, 'board', { version: 1, canvas: { background: 'not a color' } });
      const res = await binary(`/menus/${data.menu.id}?format=digital`);
      expect(res.status).toBe(200);
      expect(decode(unzipSync(new Uint8Array(res.body as Buffer))['menu-board-1.png']).at(2, 2)).toEqual(DEFAULT_BACKGROUND);
      expect(error).toHaveBeenCalledWith(expect.stringContaining(`menu ${data.menu.id}`), expect.anything());
    });

    it('still leaves off a section that is hidden from the board', async () => {
      await provider.updateSubMenu(data.sections.guestTaps.id!, new SubMenu(null, null, null, null, null, ['board']));
      await provider.setMenuDesign(data.menu.id!, 'board', { version: 1, canvas: { background: '#101010' } });
      const drawn = await textDrawnOnBoard();
      expect(drawn).not.toContain('Guest Taps');
    });
  });

  it('leaves the margins on every side of every page as plain background', async () => {
    await fillDrafts(40);
    const files = unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer));
    expect(Object.keys(files).length).toBeGreaterThan(1);
    for (const [name, png] of Object.entries(files)) {
      expect(marginIntrusions(decode(png), BOARD_SAFE_MARGIN), name).toEqual([]);
    }
  });

  it('draws the section bars 5% bigger than the original 50px', async () => {
    const image = decode(unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer))['menu-board-1.png']);
    const top = BOARD_SAFE_MARGIN + 150 + 10;
    const x = BOARD_SAFE_MARGIN + 2;
    // 50 * 1.05 = 52.5px tall: still grey at 51px down, background again by 54px
    expect(image.at(x, top + 51)).toEqual(SECTION_HEADER_GREY);
    expect(image.at(x, top + 54)).toEqual(BOARD_BLUE);
  });

  it('leaves extra room between the last item of a section and the next section header', async () => {
    // Short names, so every item here takes one line and the spacing between rows is the same
    for (let i = 0; i < 3; i++) {
      const item = await provider.addItem(new Item(null, `short-${i}`, `S${i}`, data.breweries.example.id, 'Stout', 7.1, null, 'beer'));
      await provider.addMenuItem(new MenuItem(null, data.menu.id, item.id, data.sections.drafts.id, null, 10 + i));
    }
    const image = decode(unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer))['menu-board-1.png']);

    // Runs of rows (below the logo) down one column of the image where `matches` holds
    const runsDown = (matches: (y: number) => boolean) => {
      const found: { start: number; end: number }[] = [];
      for (let y = BOARD_SAFE_MARGIN + 150; y < image.height; y++) {
        if (!matches(y)) continue;
        const last = found[found.length - 1];
        if (last && y - last.end <= 1) last.end = y;
        else found.push({ start: y, end: y });
      }
      return found;
    };
    // Header bars: grey down the right-hand side, clear of any text
    const bars = runsDown((y) => image.at(1000, y).join() === SECTION_HEADER_GREY.join());
    // Item thumbnails: down the middle of their circles, outside the bars (which have text in them).
    // A thumbnail is about 50px tall; shorter runs are anti-aliased rows at the edges of the bars.
    const inBar = (y: number) => bars.some((bar) => y >= bar.start && y <= bar.end);
    const thumbs = runsDown((y) => !inBar(y) && image.at(BOARD_SAFE_MARGIN + 26, y).join() !== BOARD_BLUE.join())
      .filter((run) => run.end - run.start > 40);

    // Drafts (Hazy Sequence, Pils, S0, S1, S2), then Guest Taps (Guest Sour)
    expect(bars).toHaveLength(2);
    expect(thumbs).toHaveLength(6);
    // Between two one-line items, and between the last of Drafts and the Guest Taps bar
    const gapBetweenItems = thumbs[4].start - thumbs[3].end;
    const gapBeforeNextSection = bars[1].start - thumbs[4].end;
    expect(Math.abs(gapBeforeNextSection - gapBetweenItems - BOARD_SECTION_GAP)).toBeLessThanOrEqual(2);
  });

  it('starts the content right at the edge of the margin', async () => {
    const image = decode(unzipSync(new Uint8Array((await binary(`/menus/${data.menu.id}?format=digital`)).body as Buffer))['menu-board-1.png']);
    // The Drafts header bar sits just under the logo: 40px logo margin + 150px logo + 10px gap
    const y = BOARD_SAFE_MARGIN + 150 + 10 + 25;
    expect(image.at(BOARD_SAFE_MARGIN - 1, y)).toEqual(BOARD_BLUE);
    expect(image.at(BOARD_SAFE_MARGIN, y)).toEqual(SECTION_HEADER_GREY);
    expect(image.at(1080 - BOARD_SAFE_MARGIN - 1, y)).toEqual(SECTION_HEADER_GREY);
    expect(image.at(1080 - BOARD_SAFE_MARGIN, y)).toEqual(BOARD_BLUE);
  });
});

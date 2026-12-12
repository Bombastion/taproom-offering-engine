import path from 'path';
import pdfkit from 'pdfkit';
import { BOARD_HEIGHT, BOARD_WIDTH, BoardDesign, BoardLine, BoardTextStyle } from '../models/boardDesign';
import { boardFontFile } from '../models/fonts';
import { applyFormat, fieldValue } from '../print/fields';
import { PrintItem, PrintModel } from '../print/model';
import { pdfToPngs } from '../routes/menuBoardImages';

/*
The menu board, drawn from the data (PrintModel) and a design (BoardDesign) as a PDF with one page per
screenful, then turned into one PNG per page (the TVs can't show a PDF). The PDF is laid out in pixels:
a 1080x1920 page, one PDF point per pixel.

Nothing is drawn inside the design's safe margin of any edge except the background colour.
*/

// pdfkit reads the fonts from the same folder the server serves them from for the print menu
const FONT_FOLDER = path.join(import.meta.dirname, '..', 'public', 'fonts');

// A run of text in one style: a line is one or more of them, side by side
interface Run {
  text: string;
  style: BoardTextStyle;
}

const sameStyle = (a: BoardTextStyle, b: BoardTextStyle) =>
  a.font === b.font && a.sizePx === b.sizePx && a.weight === b.weight && a.italic === b.italic && a.color === b.color &&
  a.align === b.align && a.transform === b.transform && a.letterSpacingEm === b.letterSpacingEm;

function fontPath(style: BoardTextStyle): string {
  // The design is validated, so the font exists; the fallback only guards a catalog without static files
  const file = boardFontFile(style.font, style.weight, style.italic) ?? boardFontFile('fira-sans', 400, false)!;
  return path.join(FONT_FOLDER, file);
}

// The runs of one line for an item: each part that has something to show, with its separator in front,
// neighbours in the same style merged into one run. Null when nothing at all is left to show.
function lineRuns(line: BoardLine, item: PrintItem): Run[] | null {
  const runs: Run[] = [];
  let printed = false;
  for (const part of line.parts) {
    const value = fieldValue(item, part.field, part.text);
    if (value === null) continue;
    const style: BoardTextStyle = { ...line.style, ...part.style };
    const text = (printed ? part.before : '') + applyFormat(part.format, value);
    const last = runs[runs.length - 1];
    if (last && sameStyle(last.style, style)) last.text += text;
    else runs.push({ text, style });
    printed = true;
  }
  if (!printed) return null;
  for (const run of runs) if (run.style.transform === 'uppercase') run.text = run.text.toUpperCase();
  return runs;
}

// Draws runs one after another, wrapping within `width`. With x and y it starts there, otherwise it
// carries on from where pdfkit left off.
function drawRuns(doc: pdfkit, runs: Run[], x: number, y: number, width: number) {
  runs.forEach((run, index) => {
    doc.font(fontPath(run.style)).fontSize(run.style.sizePx).fillColor(run.style.color);
    const options: Record<string, unknown> = { width, align: runs[0].style.align, continued: index < runs.length - 1 };
    if (run.style.letterSpacingEm) options.characterSpacing = run.style.letterSpacingEm * run.style.sizePx;
    if (index === 0) doc.text(run.text, x, y, options);
    else doc.text(run.text, options);
  });
}

export interface BoardOptions {
  // The date for {date} in the title; now by default
  now?: Date;
}

/*
Balancing the last page. A menu that spills a few items onto one more page leaves that page looking
empty, so the size of the items is adjusted (a bit like the print menu shrinking to its page limit):

- the last page is at least half full (its items end at or below half the picture's height): left as is
- between a quarter and half full: everything below the header is scaled up until it is half full
- less than a quarter full: everything is scaled down until the menu needs one page fewer

A menu that is a single page is never touched: the page is also the first, not a stray last one.
Scaling covers the section bars and the items (text, pictures and the spaces around them); the header and
the safe margin stay as designed.
*/

// How far down the picture the last page's items reach, as a fraction of its height
export const BOARD_LAST_PAGE_MIN_FILL = 0.5;
// Below this the last page is dropped altogether, by shrinking
export const BOARD_LAST_PAGE_DROP_FILL = 0.25;
// The smallest and largest the items are scaled to. Bigger than this is out of proportion with the
// design, smaller is too small to read from across the room.
export const BOARD_MIN_SCALE = 0.6;
export const BOARD_MAX_SCALE = 1.5;
const GROW_STEP = 0.01;
const SHRINK_STEPS = 14;

// What laying the board out at some scale comes to
export interface BoardMeasure {
  pages: number;
  // How far down the last page its items reach, as a fraction of the picture's height
  fill: number;
}

// The scale to lay the board out at, given a way to measure it at any scale: 1 unless the last page is
// less than half full (see above). When the way the page's fill calls for can't be had within the range
// of scales, the other way is tried (a last page that can't be filled by growing the items is dropped by
// shrinking them, and the other way round), and failing that the board stays as it is.
export function lastPageScale(measure: (scale: number) => BoardMeasure): number {
  const natural = measure(1);
  if (natural.pages < 2 || natural.fill >= BOARD_LAST_PAGE_MIN_FILL) return 1;

  // The largest scale that gets by with a page fewer
  const shrink = (): number | null => {
    if (measure(BOARD_MIN_SCALE).pages >= natural.pages) return null;
    let low = BOARD_MIN_SCALE;
    let high = 1;
    for (let step = 0; step < SHRINK_STEPS; step++) {
      const middle = (low + high) / 2;
      if (measure(middle).pages < natural.pages) low = middle;
      else high = middle;
    }
    return low;
  };

  // The smallest scale that keeps the pages it has and fills the last one half way. Pages and fill
  // don't change smoothly with the scale, so this steps up rather than searching.
  const grow = (): number | null => {
    for (let scale = 1 + GROW_STEP; scale <= BOARD_MAX_SCALE + 1e-9; scale += GROW_STEP) {
      const now = measure(scale);
      if (now.pages > natural.pages) return null;
      if (now.fill >= BOARD_LAST_PAGE_MIN_FILL) return scale;
    }
    return null;
  };

  const attempts = natural.fill < BOARD_LAST_PAGE_DROP_FILL ? [shrink, grow] : [grow, shrink];
  for (const attempt of attempts) {
    const scale = attempt();
    if (scale !== null) return scale;
  }
  return 1;
}

// The design with everything below the header scaled: the section bars and the items, text and pictures
// and the space around them
function scaledBody(design: BoardDesign, scale: number): BoardDesign {
  if (scale === 1) return design;
  const style = (s: BoardTextStyle): BoardTextStyle => ({ ...s, sizePx: s.sizePx * scale });
  const bar = design.sections.bar;
  return {
    ...design,
    sections: {
      gapPx: design.sections.gapPx * scale,
      bar: {
        ...bar,
        heightPx: bar.heightPx * scale,
        marginTopPx: bar.marginTopPx * scale,
        insetPx: bar.insetPx * scale,
        textTopPx: bar.textTopPx * scale,
        radiusPx: bar.radiusPx * scale,
        style: style(bar.style),
      },
    },
    items: {
      gapPx: design.items.gapPx * scale,
      logo: { ...design.items.logo, sizePx: design.items.logo.sizePx * scale },
      // A part's own style never has a size, so only the lines' styles change
      lines: design.items.lines.map((line) => ({ ...line, style: style(line.style) })),
    },
  };
}

export interface BoardLayoutInfo {
  pages: number;
  // How much the items were scaled to balance the last page: 1 = not at all
  scale: number;
  // How far down the last page its items reach, as a fraction of the picture's height
  lastPageFill: number;
  // The same, before any scaling
  naturalPages: number;
  naturalLastPageFill: number;
}

// Where something goes: a section's bar, or an item, on a page
type Placed = { kind: 'bar'; page: number; top: number; name: string } | { kind: 'item'; page: number; top: number; row: Row };

interface Row {
  item: PrintItem;
  lines: Run[][];
  textHeight: number;
  // The height of the row without its gaps
  height: number;
}

// Lays the board out as a PDF
export async function layoutBoard(model: PrintModel, design: BoardDesign, options: BoardOptions = {}): Promise<{ pdf: Buffer; info: BoardLayoutInfo }> {
  const doc = new pdfkit({ size: [BOARD_WIDTH, BOARD_HEIGHT], margin: 0 });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // Text is measured by drawing it on a page of its own, which is thrown away: pdfkit can only say how
  // tall text is by laying it out, and a line made of several styles can't be measured in one call.
  // The layout is tried at several scales, so what was measured is kept.
  const ruler = new pdfkit({ size: [BOARD_WIDTH, 20000], margin: 0 });
  ruler.on('data', () => {});
  ruler.on('error', () => {});
  const measured = new Map<string, number>();
  const heightOf = (runs: Run[], width: number): number => {
    const key = JSON.stringify([runs, width]);
    const known = measured.get(key);
    if (known !== undefined) return known;
    ruler.x = 0;
    ruler.y = 0;
    drawRuns(ruler, runs, 0, 0, width);
    measured.set(key, ruler.y);
    return ruler.y;
  };

  const d = design;
  const margin = d.canvas.safeMarginPx;
  const contentLeft = margin;
  const contentRight = BOARD_WIDTH - margin;
  const contentBottom = BOARD_HEIGHT - margin;
  const contentWidth = contentRight - contentLeft;

  const menuLogo = model.menuLogo ? Buffer.from(model.menuLogo, 'base64') : null;
  const date = (options.now ?? new Date()).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const titleText = d.header.title.text.replace(/\{(menu\.name|date)\}/g, (_match, token: string) => (token === 'date' ? date : model.menuName));

  // Where the first section starts on every page, below the header
  let firstRowTop = margin;
  const headerRuns: Run[] | null = d.header.title.show && titleText.trim() !== ''
    ? [{ text: d.header.title.style.transform === 'uppercase' ? titleText.toUpperCase() : titleText, style: d.header.title.style }]
    : null;
  if (d.header.logo.show && menuLogo) firstRowTop += d.header.logo.sizePx;
  if (headerRuns) firstRowTop += d.header.title.gapAbovePx + heightOf(headerRuns, contentWidth);
  firstRowTop += d.header.gapBelowPx;

  // Paints the background across the whole page, margins included, so the picture has no unpainted
  // edge for the TV to show, then the header
  const paintPage = () => {
    doc.rect(0, 0, BOARD_WIDTH, BOARD_HEIGHT).fill(d.canvas.background);
    let y = margin;
    if (d.header.logo.show && menuLogo) {
      const size = d.header.logo.sizePx;
      const x = d.header.logo.align === 'left' ? contentLeft : d.header.logo.align === 'right' ? contentRight - size : BOARD_WIDTH / 2 - size / 2;
      if (d.header.logo.fit === 'contain') doc.image(menuLogo, x, y, { fit: [size, size], align: 'center', valign: 'center' });
      else doc.image(menuLogo, x, y, { width: size, height: size });
      y += size;
    }
    if (headerRuns) drawRuns(doc, headerRuns, contentLeft, y + d.header.title.gapAbovePx, contentWidth);
  };

  // Decides which page each section bar and item goes on, and where, with the items scaled by `scale`;
  // `draw` then puts them there
  const plan = (scale: number) => {
    const s = scaledBody(d, scale);
    const bar = s.sections.bar;
    const logoSize = s.items.logo.sizePx;
    const logoShown = s.items.logo.show;
    const gap = s.items.gapPx;
    // An item's text starts after its picture and wraps before the margin, rather than running into it
    const itemTextLeft = contentLeft + (logoShown ? logoSize + gap : 0);
    const itemTextWidth = contentRight - itemTextLeft;
    // Room that has to be left under a row for another one to start, or a new page is begun
    const endOfPageReserve = Math.max(logoShown ? logoSize : 0, s.items.lines[0].style.sizePx) + 2 * gap;

    const rowFor = (item: PrintItem): Row => {
      const lines = s.items.lines.map((line) => lineRuns(line, item)).filter((runs): runs is Run[] => runs !== null);
      const textHeight = lines.reduce((sum, runs) => sum + heightOf(runs, itemTextWidth), 0);
      return { item, lines, textHeight, height: Math.max(textHeight, logoShown ? logoSize + gap / 2 : 0) };
    };

    const placed: Placed[] = [];
    let page = 0;
    let y = firstRowTop;

    for (const section of model.sections) {
      // Make sure this section's bar and at least its first item fit on the current page
      const first = rowFor(section.items[0]);
      // A section that follows another one on the same page starts a little lower, to set it apart
      // from the items above it. A section at the top of a page needs no gap.
      let sectionGap = y > firstRowTop ? s.sections.gapPx : 0;
      if (y + sectionGap + bar.marginTopPx + bar.heightPx + first.textHeight + endOfPageReserve >= contentBottom) {
        page += 1;
        y = firstRowTop;
        sectionGap = 0;
      }
      y += sectionGap;
      placed.push({ kind: 'bar', page, top: y, name: section.name });
      y += bar.marginTopPx + bar.heightPx;

      for (const item of section.items) {
        const row = rowFor(item);
        if (y + row.height + endOfPageReserve > contentBottom) {
          page += 1;
          placed.push({ kind: 'bar', page, top: firstRowTop, name: section.name + bar.continuedSuffix });
          y = firstRowTop + bar.marginTopPx + bar.heightPx;
        }
        placed.push({ kind: 'item', page, top: y, row });
        y += row.height + gap;
      }
    }

    const drawBar = (name: string, top: number) => {
      const barTop = top + bar.marginTopPx;
      if (bar.background) {
        if (bar.radiusPx > 0) doc.roundedRect(contentLeft, barTop, contentWidth, bar.heightPx, Math.min(bar.radiusPx, bar.heightPx / 2)).fill(bar.background);
        else doc.rect(contentLeft, barTop, contentWidth, bar.heightPx).fill(bar.background);
      }
      const runs: Run[] = [{ text: bar.style.transform === 'uppercase' ? name.toUpperCase() : name, style: bar.style }];
      drawRuns(doc, runs, contentLeft + bar.insetPx, barTop + bar.textTopPx, contentWidth - 2 * bar.insetPx);
    };

    const drawLogo = (item: PrintItem, top: number) => {
      const picture = item.itemLogo ?? (s.items.logo.source === 'item-then-brewery-then-menu' ? item.breweryLogo ?? model.menuLogo : model.menuLogo);
      if (!picture) return;
      doc.save();
      if (s.items.logo.shape === 'circle') doc.circle(contentLeft + logoSize / 2, top + logoSize / 2, logoSize / 2).clip();
      else if (s.items.logo.shape === 'rounded') doc.roundedRect(contentLeft, top, logoSize, logoSize, logoSize * 0.2).clip();
      doc.image(Buffer.from(picture, 'base64'), contentLeft, top, { height: logoSize, width: logoSize });
      doc.restore();
    };

    const draw = () => {
      for (let current = 0; current <= page; current++) {
        if (current > 0) doc.addPage({ size: [BOARD_WIDTH, BOARD_HEIGHT], margin: 0 });
        paintPage();
        for (const place of placed.filter((p) => p.page === current)) {
          if (place.kind === 'bar') {
            drawBar(place.name, place.top);
            continue;
          }
          const { row, top } = place;
          if (logoShown) drawLogo(row.item, top + gap);

          // Describe the actual beer
          let lineTop = top + gap / 2;
          doc.save();
          for (const runs of row.lines) {
            drawRuns(doc, runs, itemTextLeft, lineTop, itemTextWidth);
            lineTop = doc.y;
          }
          doc.restore();
        }
      }
    };

    return { pages: page + 1, fill: y / BOARD_HEIGHT, draw };
  };

  const natural = plan(1);
  const scale = lastPageScale((at) => (at === 1 ? natural : plan(at)));
  const chosen = scale === 1 ? natural : plan(scale);
  chosen.draw();

  doc.end();
  ruler.end();
  return {
    pdf: await finished,
    info: { pages: chosen.pages, scale, lastPageFill: chosen.fill, naturalPages: natural.pages, naturalLastPageFill: natural.fill },
  };
}

// Lays the board out as a PDF
export async function layoutBoardPdf(model: PrintModel, design: BoardDesign, options: BoardOptions = {}): Promise<Buffer> {
  return (await layoutBoard(model, design, options)).pdf;
}

// The board as one PNG per page. `scale` shrinks the pictures (the designer's preview doesn't need all
// 1080x1920 pixels of each page).
export async function renderBoardPages(model: PrintModel, design: BoardDesign, options: BoardOptions & { scale?: number } = {}): Promise<Uint8Array[]> {
  return pdfToPngs(await layoutBoardPdf(model, design, options), options.scale ?? 1);
}

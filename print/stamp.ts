// The print menu is served at a different URL every time it is asked for. Browsers (Chrome on Android
// in particular) can hold on to a PDF by its URL, whatever the response's headers say, and then show an
// out-of-date menu. So ?format=print without a stamp is only answered with a redirect to the same
// address plus `v=<the time in milliseconds>`, and the PDF itself is drawn for the stamped address.

export const STAMP_PARAM = 'v';

// The stamp in a request's query, if it has a well-formed one
export function printStamp(query: Record<string, unknown>): string | null {
  const value = query[STAMP_PARAM];
  return typeof value === 'string' && /^\d{1,16}$/.test(value) ? value : null;
}

// The same address with a new stamp (any stamp it had is replaced). `target` is a path and query.
export function stampedUrl(target: string, now: number = Date.now()): string {
  const url = new URL(target, 'http://placeholder.invalid');
  url.searchParams.set(STAMP_PARAM, String(now));
  return `${url.pathname}${url.search}`;
}

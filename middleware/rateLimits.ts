import rateLimit from 'express-rate-limit';
import { Request, Response } from 'express';
import { printStamp } from '../print/stamp';

// A generous backstop against scripted abuse of the whole app. Not meant to interfere with
// normal traffic — including the public "currently on tap" widget, which may be polled every
// few minutes from many different visitors' browsers.
export const generalLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

// The main defense against brute-forcing a password: caps *failed* sign-ins (401 responses) per
// IP at /api/auth/login. Successful sign-ins and the 403s for pending or disabled accounts (which
// only happen after a correct password) don't count. 30 failures per 10 minutes is plenty for
// typos, but far too slow to meaningfully brute-force a reasonably long password.
// It's applied to the login route only: an admin editing a menu, or the client checking on load
// whether it's still signed in, isn't a login attempt and shouldn't use up the budget.
// `generalLimiter` still caps overall volume.
export const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many failed sign-in attempts from this address. Please wait a while and try again.',
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req: Request, res: Response) => res.statusCode !== 401,
});

// Requesting an account is open to anyone, and every request adds a row an operator has to look at,
// so it's tight: 5 requests per hour per IP, successful or not.
export const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many account requests from this address. Please try again later.',
});

// Opening an invite or join link, and accepting an invite. The secrets in the links are far too long
// to guess; this only keeps the endpoints from being hammered.
export const linkLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many tries from this address. Please wait a while and try again.',
});

// Asking to join through a join link. Looser than signupLimiter, since a whole staff may do it from
// the taproom's Wi-Fi at once, and it takes a link only an admin can hand out.
export const joinLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests to join from this address. Please try again later.',
});

// Changing a password asks for the current one, so someone on a stolen session could otherwise
// guess at it. Wrong current passwords (403) are capped per IP; successful changes don't count.
export const passwordLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many incorrect passwords from this address. Please wait a while and try again.',
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req: Request, res: Response) => res.statusCode !== 403,
});

// Menu board image and print-view generation (?format=digital and ?format=print) is meaningfully more CPU-intensive than
// the other public menu formats, and — unlike the admin routes — it's reachable with no auth
// at all. Give it its own tight limit so it can't be used to tie up the server.
export const expensiveFormatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many menu-export requests from this address. Please wait a minute and try again.',
  // A print request with no stamp is only answered with a redirect (see print/stamp.ts), which costs nothing
  skip: (req: Request) => (req.query.format !== 'digital' && req.query.format !== 'print') || (req.query.format === 'print' && printStamp(req.query) === null),
});

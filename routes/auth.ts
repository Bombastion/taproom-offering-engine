import { Request, Response } from 'express';
import Routes from './common';
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, verifyPassword } from '../auth/passwords';
import {
  clearSessionCookie,
  newSessionToken,
  readCookie,
  REMEMBERED_SESSION_TTL_MS,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  sessionIdForToken,
  setSessionCookie,
} from '../auth/sessions';
import { signupEnabled } from '../auth/config';
import { DataProviderError } from '../storage/providers';
import { normalizeEmail, toPublicUser } from '../models/users';
import { MAX_ORGANIZATION_NAME_LENGTH } from '../models/organizations';

/*
Signing in and out, requesting an account, using an invite or join link and changing your password,
mounted at /api/auth. All but the last, and /me, work without a session (see middleware/auth.ts).

The secrets from those links are only ever sent in request bodies, so they don't end up in server
logs. They're stored as hashes.
*/

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const BAD_INVITE = "That invite link isn't valid any more. Ask for a new one.";
const BAD_JOIN_LINK = "That join link isn't valid any more. Ask for a new one.";

function invalid(message: string): DataProviderError {
  return new DataProviderError(message, 422);
}

// The password and optional name for a new account, from a request body
function newPersonFrom(body: any): { password: string; displayName: string | null } {
  const password = typeof body?.password === 'string' ? body.password : '';
  const rawName = body?.displayName;
  if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') throw invalid('displayName must be text');
  const displayName = typeof rawName === 'string' ? rawName.trim() : '';
  if (password.length < MIN_PASSWORD_LENGTH) throw invalid(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (password.length > MAX_PASSWORD_LENGTH) throw invalid('That password is too long.');
  if (displayName.length > 100) throw invalid('Use a name of at most 100 characters.');
  return { password, displayName: displayName || null };
}
export class AuthRoutes extends Routes {
  registerRoutes(): void {
    const handle = (fn: (req: Request, res: Response) => Promise<void>) => {
      return async (req: Request, res: Response) => {
        try {
          await fn(req, res);
        } catch (e: any) {
          this.handleError(res, e);
        }
      };
    };

    // Body: { email, password, remember? }. Wrong email and wrong password get the same answer
    // (and take the same time), so this can't be used to find out which emails have accounts.
    this.router.post('/login', handle(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password || email.length > 320 || password.length > MAX_PASSWORD_LENGTH) {
        res.status(400).send('Enter your email and password.');
        return;
      }
      const remember = req.body?.remember === true;

      const user = await this.dataProvider.getUserByEmail(email);
      const passwordMatches = await verifyPassword(password, user?.passwordHash ?? null);
      if (!user || !passwordMatches) {
        res.status(401).send('Incorrect email or password.');
        return;
      }
      // Only said once the password has proven who's asking
      const organization = await this.dataProvider.getOrganization(user.organizationId);
      if (user.status === 'PENDING' || organization?.status === 'PENDING') {
        res.status(403).json({ code: 'pending', message: 'Your account is waiting to be approved.' });
        return;
      }
      if (user.status !== 'ACTIVE' || organization?.status !== 'ACTIVE') {
        res.status(403).json({ code: 'disabled', message: 'This account has been disabled.' });
        return;
      }

      // Signing in again replaces whatever session this browser already had
      const previous = readCookie(req, SESSION_COOKIE);
      if (previous) {
        await this.dataProvider.deleteSession(sessionIdForToken(previous));
      }
      const { token, id } = newSessionToken();
      const now = new Date();
      await this.dataProvider.createSession({
        id,
        userId: user.id,
        createdAt: now,
        expiresAt: new Date(now.getTime() + (remember ? REMEMBERED_SESSION_TTL_MS : SESSION_TTL_MS)),
      });
      setSessionCookie(req, res, token, remember);
      // Housekeeping; nothing waits on it
      this.dataProvider.deleteExpiredSessions(now).catch((e) => console.error(e));
      res.json({ user: toPublicUser(user, organization) });
    }));

    // What the sign-in screen needs to know before anyone is signed in: whether to offer "Request an
    // account" (TOE_SIGNUP_ENABLED, see auth/config.ts)
    this.router.get('/config', handle(async (_req, res) => {
      res.json({ signupEnabled: signupEnabled() });
    }));

    // Body: { email, password, organizationName, displayName? }. Makes a PENDING organization with
    // this person as its admin, for an operator to approve; they can't sign in until then. The answer is the same whether or not the email already has an
    // account (and the password is hashed either way), so this can't be used to find out which
    // emails do, and an existing account is never changed by it.
    this.router.post('/signup', handle(async (req, res) => {
      if (!signupEnabled()) throw new DataProviderError('Account requests are turned off.', 403);
      const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const rawName = req.body?.displayName;
      if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') throw invalid('displayName must be text');
      const displayName = typeof rawName === 'string' ? rawName.trim() : '';
      const organizationName = typeof req.body?.organizationName === 'string' ? req.body.organizationName.trim() : '';
      if (!EMAIL_PATTERN.test(email) || email.length > 320) throw invalid('Enter a valid email address.');
      if (password.length < MIN_PASSWORD_LENGTH) throw invalid(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      if (password.length > MAX_PASSWORD_LENGTH) throw invalid('That password is too long.');
      if (displayName.length > 100) throw invalid('Use a name of at most 100 characters.');

      if (!organizationName) throw invalid('Enter the name of your organization.');
      if (organizationName.length > MAX_ORGANIZATION_NAME_LENGTH) {
        throw invalid(`Use an organization name of at most ${MAX_ORGANIZATION_NAME_LENGTH} characters.`);
      }

      const passwordHash = await hashPassword(password);
      try {
        if (!(await this.dataProvider.getUserByEmail(email))) {
          await this.dataProvider.createOrganizationWithUser(
            { name: organizationName, status: 'PENDING' },
            { email, displayName: displayName || null, passwordHash, role: 'ADMIN', status: 'PENDING' },
          );
        }
      } catch (e) {
        // Two requests for the same new email at once: the loser looks just like a repeat
        if (!(e instanceof DataProviderError && e.statusCode === 409)) throw e;
      }
      res.status(202).json({ status: 'pending' });
    }));

    // The invitation a token belongs to, if it can still be used: not accepted or expired, to an
    // active organization, from someone who is still one of its admins
    const openInvitation = async (token: unknown) => {
      const invitation = typeof token === 'string' && token ? await this.dataProvider.getInvitation(sessionIdForToken(token)) : null;
      if (invitation && !invitation.acceptedAt && invitation.expiresAt.getTime() > Date.now()) {
        const organization = await this.dataProvider.getOrganization(invitation.organizationId);
        const inviter = await this.dataProvider.getMember(invitation.organizationId, invitation.invitedById);
        if (organization?.status === 'ACTIVE' && inviter?.status === 'ACTIVE' && inviter.role === 'ADMIN') {
          return { invitation, organization };
        }
      }
      throw new DataProviderError(BAD_INVITE, 404);
    };

    // Body: { token }. What the invite screen shows before the person accepts.
    this.router.post('/invite', handle(async (req, res) => {
      const { invitation, organization } = await openInvitation(req.body?.token);
      res.json({ organizationName: organization.name, email: invitation.email, role: invitation.role });
    }));

    // Body: { token, password, displayName? }. Makes the account, already approved, and signs it in.
    this.router.post('/invite/accept', handle(async (req, res) => {
      const { invitation, organization } = await openInvitation(req.body?.token);
      const { password, displayName } = newPersonFrom(req.body);
      const user = await this.dataProvider.acceptInvitation(invitation.id, { displayName, passwordHash: await hashPassword(password) });
      const { token, id } = newSessionToken();
      const now = new Date();
      await this.dataProvider.createSession({ id, userId: user.id, createdAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) });
      setSessionCookie(req, res, token, false);
      res.status(201).json({ user: toPublicUser(user, organization) });
    }));

    const joinableOrganization = async (code: unknown) => {
      const organization = typeof code === 'string' && code
        ? await this.dataProvider.getOrganizationByJoinCodeHash(sessionIdForToken(code))
        : null;
      if (organization?.status !== 'ACTIVE') throw new DataProviderError(BAD_JOIN_LINK, 404);
      return organization;
    };

    // Body: { code }. What the join screen shows.
    this.router.post('/join', handle(async (req, res) => {
      const organization = await joinableOrganization(req.body?.code);
      res.json({ organizationName: organization.name });
    }));

    // Body: { code, email, password, displayName? }. Makes a PENDING reader for one of the
    // organization's admins to approve. Like signup, it answers the same whether or not the email
    // already has an account.
    this.router.post('/join/request', handle(async (req, res) => {
      const organization = await joinableOrganization(req.body?.code);
      const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      if (!EMAIL_PATTERN.test(email) || email.length > 320) throw invalid('Enter a valid email address.');
      const { password, displayName } = newPersonFrom(req.body);
      const passwordHash = await hashPassword(password);
      try {
        if (!(await this.dataProvider.getUserByEmail(email))) {
          await this.dataProvider.createUser({ email, displayName, passwordHash, organizationId: organization.id, role: 'READER', status: 'PENDING' });
        }
      } catch (e) {
        if (!(e instanceof DataProviderError && e.statusCode === 409)) throw e;
      }
      res.status(202).json({ status: 'pending' });
    }));

    this.router.post('/logout', handle(async (req, res) => {
      const token = readCookie(req, SESSION_COOKIE);
      if (token) {
        await this.dataProvider.deleteSession(sessionIdForToken(token));
      }
      clearSessionCookie(req, res);
      res.sendStatus(204);
    }));

    // Body: { currentPassword, newPassword }. Signs every other browser out, keeping this one.
    this.router.post('/password', handle(async (req, res) => {
      const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      if (!currentPassword) throw invalid('Enter your current password.');
      if (newPassword.length < MIN_PASSWORD_LENGTH) throw invalid(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      if (newPassword.length > MAX_PASSWORD_LENGTH) throw invalid('That password is too long.');

      const user = await this.dataProvider.getUser(req.user!.id);
      // Not a 401: that would tell the client its session is over
      if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
        res.status(403).send('Your current password is incorrect.');
        return;
      }
      await this.dataProvider.updateUser(user.id, { passwordHash: await hashPassword(newPassword) });
      const token = readCookie(req, SESSION_COOKIE);
      await this.dataProvider.deleteSessionsForUser(user.id, token ? sessionIdForToken(token) : undefined);
      res.sendStatus(204);
    }));

    // Who's signed in. The client calls this on load to find out whether its cookie is still good.
    this.router.get('/me', handle(async (req, res) => {
      res.json({ user: req.user });
    }));
  }
}

import { Request, Response } from 'express';
import Routes from './common';
import { EMAIL_PATTERN } from './auth';
import { newSessionToken } from '../auth/sessions';
import { DataProviderError } from '../storage/providers';
import { Invitation, INVITATION_TTL_MS, MAX_ORGANIZATION_NAME_LENGTH } from '../models/organizations';
import { normalizeEmail, User, UserRole, UserStatus } from '../models/users';

/*
The signed-in admin's own organization, mounted at /api/organization behind
requireOrganizationAdmin: its name, its members, invitations and the join link.

Users aren't owned data, so DataProvider.forOwner doesn't protect them. Everything here goes by the
admin's own organization, and reaches a person only through getMember, so anyone else's ID is
"not found".

Accounts are never deleted: rejecting a request or disabling a member sets them to DISABLED, which
keeps their email reserved.
*/

export interface Member {
  id: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  status: UserStatus;
  isOperator: boolean;
  createdAt: Date;
}

function toMember({ id, email, displayName, role, status, isOperator, createdAt }: User): Member {
  return { id, email, displayName, role, status, isOperator, createdAt };
}

// The ID is the hash of the link's token, so it's safe to show
function toInvitation({ id, email, role, createdAt, expiresAt }: Invitation) {
  return { id, email, role, createdAt, expiresAt };
}

function conflict(message: string): DataProviderError {
  return new DataProviderError(message, 409);
}

function roleFrom(body: any): UserRole {
  const role = body?.role;
  if (role !== 'READER' && role !== 'WRITER' && role !== 'ADMIN') {
    throw new DataProviderError('Choose a role: reader, writer or admin.', 422);
  }
  return role;
}

export class OrganizationRoutes extends Routes {
  registerRoutes(): void {
    const handle = (fn: (req: Request, res: Response, organizationId: string) => Promise<void>) => {
      return async (req: Request, res: Response) => {
        try {
          await fn(req, res, req.user!.organization.id);
        } catch (e: any) {
          this.handleError(res, e);
        }
      };
    };

    // The member named in the address, who must be someone else in this organization
    const otherMember = async (req: Request, organizationId: string): Promise<User> => {
      const user = await this.dataProvider.getMember(organizationId, req.params.userId as string);
      if (!user) throw new DataProviderError('Member not found', 404);
      // Which also means there's always an admin left: the one asking
      if (user.id === req.user!.id) throw conflict("You can't change your own membership.");
      return user;
    };

    // In case the admin asking stopped being one while their request was on its way
    const keepAnAdmin = async (user: User) => {
      if (user.role !== 'ADMIN' || user.status !== 'ACTIVE') return;
      const others = (await this.dataProvider.getMembers(user.organizationId))
        .filter((other) => other.id !== user.id && other.role === 'ADMIN' && other.status === 'ACTIVE');
      if (others.length === 0) throw conflict('An organization needs at least one active admin.');
    };

    const approve = (req: Request, user: User, role: UserRole) => this.dataProvider.updateUser(user.id, {
      role,
      status: 'ACTIVE',
      approvedAt: user.approvedAt ?? new Date(),
      approvedById: user.approvedById ?? req.user!.id,
    });

    this.router.get('/', handle(async (_req, res, organizationId) => {
      const organization = (await this.dataProvider.getOrganization(organizationId))!;
      const now = Date.now();
      res.json({
        id: organization.id,
        name: organization.name,
        hasJoinLink: organization.joinCodeHash !== null,
        members: (await this.dataProvider.getMembers(organizationId)).map(toMember),
        invitations: (await this.dataProvider.getInvitations(organizationId))
          .filter((invitation) => invitation.expiresAt.getTime() > now)
          .map(toInvitation),
      });
    }));

    // Body: { name }
    this.router.patch('/', handle(async (req, res, organizationId) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) throw new DataProviderError('Enter the name of your organization.', 422);
      if (name.length > MAX_ORGANIZATION_NAME_LENGTH) {
        throw new DataProviderError(`Use an organization name of at most ${MAX_ORGANIZATION_NAME_LENGTH} characters.`, 422);
      }
      const organization = await this.dataProvider.updateOrganization(organizationId, { name });
      res.json({ id: organization.id, name: organization.name });
    }));

    // ---- Members ----

    // Body: { role }. Lets in someone who asked to join.
    this.router.post('/members/:userId/approve', handle(async (req, res, organizationId) => {
      const user = await otherMember(req, organizationId);
      if (user.status !== 'PENDING') throw conflict('That person is not waiting for approval.');
      res.json(toMember(await approve(req, user, roleFrom(req.body))));
    }));

    this.router.post('/members/:userId/reject', handle(async (req, res, organizationId) => {
      const user = await otherMember(req, organizationId);
      if (user.status !== 'PENDING') throw conflict('That person is not waiting for approval.');
      res.json(toMember(await this.dataProvider.updateUser(user.id, { status: 'DISABLED' })));
    }));

    this.router.post('/members/:userId/disable', handle(async (req, res, organizationId) => {
      const user = await otherMember(req, organizationId);
      if (user.status !== 'ACTIVE') throw conflict('That account is not active.');
      // Operators run the whole installation, which is more than an organization's admins do
      if (user.isOperator && !req.user!.isOperator) throw new DataProviderError('Only an operator can disable an operator.', 403);
      await keepAnAdmin(user);
      const updated = await this.dataProvider.updateUser(user.id, { status: 'DISABLED' });
      await this.dataProvider.deleteSessionsForUser(user.id);
      res.json(toMember(updated));
    }));

    // Turns a disabled account back on (including a rejected request, which counts as approving it)
    this.router.post('/members/:userId/enable', handle(async (req, res, organizationId) => {
      const user = await otherMember(req, organizationId);
      if (user.status !== 'DISABLED') throw conflict('That account is not disabled.');
      res.json(toMember(await approve(req, user, user.role)));
    }));

    // Body: { role }
    this.router.patch('/members/:userId/role', handle(async (req, res, organizationId) => {
      const role = roleFrom(req.body);
      const user = await otherMember(req, organizationId);
      if (user.status !== 'ACTIVE') throw conflict('Only an active member’s role can be changed.');
      if (role !== 'ADMIN') await keepAnAdmin(user);
      res.json(toMember(await this.dataProvider.updateUser(user.id, { role })));
    }));

    // ---- Invitations ----

    // Body: { email, role }. The answer holds the token for the invite link; it's the only time it
    // can be seen. Whether the email has an account elsewhere isn't said until the link is used.
    this.router.post('/invitations', handle(async (req, res, organizationId) => {
      const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      if (!EMAIL_PATTERN.test(email) || email.length > 320) throw new DataProviderError('Enter a valid email address.', 422);
      const role = roleFrom(req.body);
      if ((await this.dataProvider.getMembers(organizationId)).some((user) => user.email === email)) {
        throw conflict('That person is already in your organization.');
      }
      const { token, id } = newSessionToken();
      const invitation = await this.dataProvider.createInvitation({
        id, organizationId, email, role, invitedById: req.user!.id, expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      });
      res.status(201).json({ invitation: toInvitation(invitation), token });
    }));

    this.router.delete('/invitations/:invitationId', handle(async (req, res, organizationId) => {
      const removed = await this.dataProvider.deleteInvitation(organizationId, req.params.invitationId as string);
      if (!removed) throw new DataProviderError('Invitation not found', 404);
      res.sendStatus(204);
    }));

    // ---- Join link ----

    // Makes a new join link, which stops any earlier one working. The answer is the only time the
    // code can be seen.
    this.router.post('/join-link', handle(async (_req, res, organizationId) => {
      const { token, id } = newSessionToken();
      await this.dataProvider.updateOrganization(organizationId, { joinCodeHash: id });
      res.status(201).json({ code: token });
    }));

    this.router.delete('/join-link', handle(async (_req, res, organizationId) => {
      await this.dataProvider.updateOrganization(organizationId, { joinCodeHash: null });
      res.sendStatus(204);
    }));
  }
}

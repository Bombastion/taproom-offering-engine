import { Request, Response } from 'express';
import Routes from './common';
import { DataProviderError } from '../storage/providers';
import { Organization, OrganizationStatus } from '../models/organizations';
import { User, UserRole, UserStatus } from '../models/users';

/*
Approving and disabling organizations, mounted at /api/operator behind requireOperator (see
middleware/auth.ts). Being an operator gives no access to any organization's menus, items and so
on; this is all it adds.

Nothing is ever deleted: rejecting a request or disabling an organization sets it to DISABLED, which
keeps its people's emails reserved and keeps what it owns. A disabled organization's public menus
are still served.
*/

// What an operator sees of an organization: who's in it, and nothing it owns
export interface OperatorOrganization {
  id: string;
  name: string;
  status: OrganizationStatus;
  createdAt: Date;
  approvedAt: Date | null;
  members: Array<{ id: string; email: string; displayName: string | null; role: UserRole; status: UserStatus }>;
}

export type OrganizationCounts = Record<OrganizationStatus, number>;

function conflict(message: string): DataProviderError {
  return new DataProviderError(message, 409);
}

function view(organization: Organization, users: User[]): OperatorOrganization {
  return {
    id: organization.id,
    name: organization.name,
    status: organization.status,
    createdAt: organization.createdAt,
    approvedAt: organization.approvedAt,
    members: users
      .filter((user) => user.organizationId === organization.id)
      .map(({ id, email, displayName, role, status }) => ({ id, email, displayName, role, status })),
  };
}

export class OperatorRoutes extends Routes {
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

    const load = async (req: Request): Promise<Organization> => {
      const organization = await this.dataProvider.getOrganization(req.params.organizationId as string);
      if (!organization) throw new DataProviderError('Organization not found', 404);
      return organization;
    };

    const membersOf = async (organization: Organization) =>
      (await this.dataProvider.getUsers()).filter((user) => user.organizationId === organization.id);

    const respond = async (res: Response, organization: Organization) => {
      res.json(view(organization, await membersOf(organization)));
    };

    // Turns an organization on, and with it the people who were waiting on that. If that would
    // leave nobody able to run it, its admins are turned back on too.
    const activate = async (req: Request, organization: Organization): Promise<Organization> => {
      const members = await membersOf(organization);
      const hasActiveAdmin = members.some((user) => user.role === 'ADMIN' && user.status === 'ACTIVE');
      for (const user of members) {
        const waiting = organization.status === 'PENDING' && user.status === 'PENDING';
        const needed = !hasActiveAdmin && user.role === 'ADMIN';
        if (waiting || needed) {
          await this.dataProvider.updateUser(user.id, {
            status: 'ACTIVE',
            approvedAt: user.approvedAt ?? new Date(),
            approvedById: user.approvedById ?? req.user!.id,
          });
        }
      }
      return this.dataProvider.updateOrganization(organization.id, {
        status: 'ACTIVE',
        approvedAt: organization.approvedAt ?? new Date(),
        approvedById: organization.approvedById ?? req.user!.id,
      });
    };

    // Every organization, oldest first, with how many are in each state (for the pending badge).
    // There are few enough that the client does the sorting and filtering.
    this.router.get('/organizations', handle(async (_req, res) => {
      const [organizations, users] = [await this.dataProvider.getOrganizations(), await this.dataProvider.getUsers()];
      const counts: OrganizationCounts = { PENDING: 0, ACTIVE: 0, DISABLED: 0 };
      for (const organization of organizations) counts[organization.status]++;
      res.json({ organizations: organizations.map((organization) => view(organization, users)), counts });
    }));

    this.router.post('/organizations/:organizationId/approve', handle(async (req, res) => {
      const organization = await load(req);
      if (organization.status !== 'PENDING') throw conflict('That organization is not waiting for approval.');
      await respond(res, await activate(req, organization));
    }));

    this.router.post('/organizations/:organizationId/reject', handle(async (req, res) => {
      const organization = await load(req);
      if (organization.status !== 'PENDING') throw conflict('That organization is not waiting for approval.');
      for (const user of await membersOf(organization)) {
        if (user.status === 'PENDING') await this.dataProvider.updateUser(user.id, { status: 'DISABLED' });
      }
      await respond(res, await this.dataProvider.updateOrganization(organization.id, { status: 'DISABLED' }));
    }));

    this.router.post('/organizations/:organizationId/disable', handle(async (req, res) => {
      const organization = await load(req);
      if (organization.status !== 'ACTIVE') throw conflict('That organization is not active.');
      if (organization.id === req.user!.organization.id) throw conflict("You can't disable your own organization.");
      // Keeps at least one operator who can sign in, so the app can't lock everyone out of this
      const users = await this.dataProvider.getUsers();
      const active = new Set((await this.dataProvider.getOrganizations()).filter((o) => o.status === 'ACTIVE').map((o) => o.id));
      const remaining = users.filter(
        (user) => user.isOperator && user.status === 'ACTIVE' && active.has(user.organizationId) && user.organizationId !== organization.id,
      );
      if (remaining.length === 0) throw conflict("That organization has the last active operator, so it can't be disabled.");
      const updated = await this.dataProvider.updateOrganization(organization.id, { status: 'DISABLED' });
      // Its people are already locked out on their next request; this also removes their sessions
      const members = await membersOf(updated);
      for (const user of members) await this.dataProvider.deleteSessionsForUser(user.id);
      res.json(view(updated, members));
    }));

    // Turns a disabled organization back on (including a rejected request, which counts as
    // approving it)
    this.router.post('/organizations/:organizationId/enable', handle(async (req, res) => {
      const organization = await load(req);
      if (organization.status !== 'DISABLED') throw conflict('That organization is not disabled.');
      await respond(res, await activate(req, organization));
    }));
  }
}

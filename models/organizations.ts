import type { UserRole } from './users';

// An organization owns menus and everything on them; people belong to one (see models/users.ts).

// PENDING: asked for, waiting for an operator to approve it. DISABLED: turned away or turned off.
// Nobody in an organization that isn't ACTIVE can sign in. Its public menus are served either way.
export type OrganizationStatus = 'PENDING' | 'ACTIVE' | 'DISABLED';

export interface Organization {
    id: string;
    name: string;
    status: OrganizationStatus;
    createdAt: Date;
    approvedAt: Date | null;
    approvedById: string | null;
    // Null while there's no join link
    joinCodeHash: string | null;
}

export interface NewOrganization {
    name: string;
    status?: OrganizationStatus;
}

export type OrganizationUpdate = Partial<Pick<Organization, 'name' | 'status' | 'approvedAt' | 'approvedById' | 'joinCodeHash'>>;

export const MAX_ORGANIZATION_NAME_LENGTH = 100;

// An admin's invitation for one email to join with a role. Its ID is the hash of the token in the
// link, so what's stored can't be used to accept it.
export interface Invitation {
    id: string;
    organizationId: string;
    email: string;
    role: UserRole;
    invitedById: string;
    createdAt: Date;
    expiresAt: Date;
    acceptedAt: Date | null;
}

export type NewInvitation = Pick<Invitation, 'id' | 'organizationId' | 'email' | 'role' | 'invitedById' | 'expiresAt'>;

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

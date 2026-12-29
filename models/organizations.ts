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
}

export interface NewOrganization {
    name: string;
    status?: OrganizationStatus;
}

export type OrganizationUpdate = Partial<Pick<Organization, 'name' | 'status' | 'approvedAt' | 'approvedById'>>;

export const MAX_ORGANIZATION_NAME_LENGTH = 100;

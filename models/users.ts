// Who can sign in to the admin app. See auth/ for how they sign in and routes/auth.ts for the API.

import { Organization } from './organizations';

// What someone may do within their organization. Each role includes the ones before it.
export type UserRole = 'READER' | 'WRITER' | 'ADMIN';

const ROLE_RANK: Record<UserRole, number> = { READER: 0, WRITER: 1, ADMIN: 2 };

// Whether a role includes everything `minimum` may do
export function hasRole(role: UserRole, minimum: UserRole): boolean {
    return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

// PENDING: signed up, waiting to be approved. DISABLED: turned away or turned off.
// Only ACTIVE users of an ACTIVE organization can sign in.
export type UserStatus = 'PENDING' | 'ACTIVE' | 'DISABLED';

export interface User {
    id: string;
    // Lowercased and trimmed (see normalizeEmail)
    email: string;
    displayName: string | null;
    // Null means the account can't sign in
    passwordHash: string | null;
    organizationId: string;
    role: UserRole;
    // Runs the server: approves and disables organizations. Separate from the role.
    isOperator: boolean;
    status: UserStatus;
    createdAt: Date;
    approvedAt: Date | null;
    approvedById: string | null;
}

// What's needed to create a user; the rest gets defaults
export interface NewUser {
    email: string;
    displayName?: string | null;
    passwordHash?: string | null;
    organizationId: string;
    role?: UserRole;
    isOperator?: boolean;
    status?: UserStatus;
}

// A signed-in browser. The id is the sha256 of the secret in the cookie, never the secret itself.
export interface Session {
    id: string;
    userId: string;
    createdAt: Date;
    expiresAt: Date;
}

// The fields of a user that can be changed after it's created
export type UserUpdate = Partial<Pick<User, 'email' | 'displayName' | 'passwordHash' | 'role' | 'status' | 'approvedAt' | 'approvedById'>>;

// The parts of a user that are safe to send to the client, with the organization they're in
export interface PublicUser {
    id: string;
    email: string;
    displayName: string | null;
    role: UserRole;
    isOperator: boolean;
    organization: { id: string; name: string };
}

export function toPublicUser(user: User, organization: Organization): PublicUser {
    return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        isOperator: user.isOperator,
        organization: { id: organization.id, name: organization.name },
    };
}

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

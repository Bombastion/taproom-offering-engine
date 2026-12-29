import { DataProvider } from '../storage/providers';
import { hashPassword } from './passwords';
import { normalizeEmail } from '../models/users';

/*
Creates the first account so there's someone to sign in: the admin of a first organization, who is
also the operator of the server. Runs at startup, and only does anything while there are no users at
all, or while the only operator is the passwordless placeholder that the asset-owners migration
creates to own the data that existed before accounts (see below). After
that the environment variables are ignored: changing TOE_ADMIN_PASSWORD later does not change an
existing account's password.

That placeholder is adopted rather than left alongside a second operator, so the existing data stays
with the account the operator signs in as: it gets the email and password from the environment.

The sign-in name is TOE_ADMIN_EMAIL. TOE_ADMIN_USERNAME (what the shared admin login used
before accounts existed) is still honored as a fallback, so an existing .env keeps working, and
it defaults to "admin". Unlike accounts created through signup, it doesn't have to look like an
email address.
*/
const FIRST_ORGANIZATION_NAME = 'My taproom';

export async function ensureBootstrapAdmin(
  dataProvider: DataProvider,
  env: NodeJS.ProcessEnv = process.env,
  log: Pick<Console, 'log' | 'warn'> = console,
): Promise<void> {
  const existing = await dataProvider.getUsers();
  const hasUsableOperator = existing.some((user) => user.isOperator && user.passwordHash);
  const placeholder = hasUsableOperator ? undefined : existing.find((user) => user.isOperator && !user.passwordHash);
  if (existing.length > 0 && !placeholder) {
    return;
  }
  const password = env.TOE_ADMIN_PASSWORD;
  if (!password) {
    log.warn(placeholder
      ? 'The admin account has no password yet and TOE_ADMIN_PASSWORD is not set, so nobody can sign in. Set it and restart to finish setting it up.'
      : 'There are no users yet and TOE_ADMIN_PASSWORD is not set, so nobody can sign in. Set it and restart to create the first admin.');
    return;
  }
  const email = normalizeEmail(env.TOE_ADMIN_EMAIL || env.TOE_ADMIN_USERNAME || 'admin');
  if (placeholder) {
    await dataProvider.updateUser(placeholder.id, {
      email,
      passwordHash: await hashPassword(password),
      status: 'ACTIVE',
    });
    log.log(`Set up the existing admin account (${email}); it keeps all the existing data.`);
    return;
  }
  await dataProvider.createOrganizationWithUser(
    { name: FIRST_ORGANIZATION_NAME, status: 'ACTIVE' },
    { email, displayName: 'Admin', passwordHash: await hashPassword(password), role: 'ADMIN', isOperator: true, status: 'ACTIVE' },
  );
  log.log(`Created the first admin account (${email}).`);
}

# Tests

Unit tests use [Vitest](https://vitest.dev) for both halves of the project:

| Suite  | Where          | What it covers |
| ------ | -------------- | -------------- |
| Server | `test/`        | What each role may do on every API route (`test/roles.test.ts`), passwords, sessions and the first-admin bootstrap, the sign-in, signup and password routes, the password-reset logic and the signup switch, the operator's organization routes, members, invites and join links, session/same-origin/rate-limit middleware, the admin JSON API (`routes/api.ts`), the public menu formats (`?format=json/widget/print/digital`), the shared route helpers, the print menu designs (the format and its validation in `test/models`, the PDF renderer, read back through its text and pixels, in `test/print`, and the design routes), both data providers (including their per-organization scoping), whose data belongs to whom (`test/tenancy.test.ts`: two organizations trying everything on each other's data), and the full middleware stack in `app.ts` |
| Client | `client/test/` | The API client and session state, shared components (sheets, toasts, reordering, logo editor) and each screen, rendered in jsdom against a mocked API |

Nothing needs a database: server tests run against the in-memory `LocalDataProvider` (or a mocked
Prisma client for `PrismaDataProvider`'s own logic), and client tests replace `fetch` with a fake
server (`client/test/utils.tsx`).

## Running in Docker

From the repo root:

```sh
npm run test:docker
```

That builds and runs both suites from `docker-compose.test.yml`; the client suite also type-checks
the app and its tests. To run one suite, or one file:

```sh
docker compose -f docker-compose.test.yml run --rm --build server-tests
docker compose -f docker-compose.test.yml run --rm --build client-tests
docker compose -f docker-compose.test.yml run --rm --build server-tests npm test -- test/routes/api.test.ts
```

## Running locally

The Prisma client in `generated/` isn't committed; `npm install` generates it from
`prisma/schema.prisma`. After changing the schema (or pulling a change to it), regenerate it with
`npm run generate`.

```sh
npm test              # server, from the repo root
npm run test:watch    # re-runs as you edit

cd client
npm test              # client
npm run test:watch
```

## Writing tests

- Server: `test/helpers.ts` has `seed()`, a small realistic menu in an in-memory provider, plus
  `appWith()` to mount a single router and `createApp()` (from `app.ts`) for the whole stack.
  Data belongs to an organization: `seed(provider.forOwner(user.organizationId))` makes it that
  user's organization's, and `appWith(path, router, user)` makes requests count as coming from them.
  Add a case to `test/tenancy.test.ts` whenever you add an API route that touches that data.
  `test/roles.test.ts` fails for a new one until you say there which roles may use it.
- Client: `renderApp('/some/url')` in `client/test/utils.tsx` renders the real routes, signed in,
  and `mockApi({ 'GET /api/menus': json([...]) })` fakes the server and records every request.
  Canned responses live in `client/test/fixtures.ts`.

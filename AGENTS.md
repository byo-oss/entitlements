# @byo-oss/entitlements

Plan entitlements as a better-auth plugin: a typed catalog of plans, features and limits, per-organization usage counters and staff overrides, all in the app's own database. `llms.txt` is the full usage reference; read it before wiring this into an app.

## Installing it in an app

The same steps, with checks, ship as a skill: `skills/byo-entitlements/SKILL.md` (`npx skills add byo-oss/entitlements`). Keep the two, and the README's Setup section, in step when setup changes.

1. **Catalog and plugin.** `npm install @byo-oss/entitlements`. Required peers: `better-auth` `^1.7.16`, `better-call` `^1.4.5`, `@better-auth/core` `^1.7.16` and `zod` `^4.6.6` (better-auth already brings core and zod 4; add them on a strict package manager). A package that imports only `/catalog` (a static site, a shared `plans` package in a monorepo) still installs the peers: pnpm's `auto-install-peers` (the default) covers it, otherwise list them. Write the catalog with `defineEntitlements` from `@byo-oss/entitlements/catalog`, then add `entitlements({ catalog, staffOrganizationId })` to `betterAuth({ plugins })` after `organization()` (order against `stripe()` is free). Typecheck now; the app boots after step 3, since SQL schemas check tables at boot. Without a `source`, every organization is on `defaultPlan`; add `fromBetterAuthStripe()` from `@byo-oss/entitlements/stripe` when the app uses `@better-auth/stripe` with organization subscriptions and plans (Stripe mounted without plans: no `source`).
2. **Statements into `ac`.** Spread `entitlementsStatements` into `createAccessControl` and give roles `entitlements: ["read"]` (members) or `["read", "override"]` (owner, admin). Pass `ac` and `roles` to `organization()`.
3. **Migration.** `npx @better-auth/cli migrate`, or `generate` and then the repo's drizzle or prisma flow. It adds `entitlementSnapshot`, `entitlementOverride` and `entitlementUsage`. On MongoDB, create unique indexes on `entitlementSnapshot.organizationId` and `entitlementUsage.bucket`.
4. **Client plugin.** Add `entitlementsClient()` from `@byo-oss/entitlements/client` next to `organizationClient()`.
5. **First `hasFeature` call.** `const gate = createEntitlements(auth, catalog)` in server code, then `await gate.hasFeature(organizationId, "exports")`.

Optional: render `useEntitlements`, `EntitlementGate` and `UsageMeter` from `@byo-oss/entitlements/react` (Tailwind v4 needs `@source "<path>/node_modules/@byo-oss/entitlements/dist";`), and call `auth.api.processEntitlementsSync()` from a cron when a `source` is configured.

Optional: tell members (needs `@byo-oss/notifications` 0.15.0 or later) about `entitlements.usage.limit_reached` and `entitlements.plan.changed` with `@byo-oss/entitlements/notifications`. Spread `entitlementsNotificationTypes({ emailChannel? })` into `inbox({ types })` and set `onEvent: entitlementsNotificationHandler({ notify: (input): Promise<unknown> => auth.api.notify(input), recipients })` on `entitlements()`. If `inbox()` had no `types` before, this adds notifications' `notificationPreference` table and turns preferences on: re-run `npx @better-auth/cli migrate` (or `generate` and your Drizzle or Prisma flow) with the same `types` in the config the CLI reads, before you deploy, or every `notify` fails until the table exists. See notifications' "Upgrading to 0.15". `notify` is a closure, because the handler is built before `auth` exists. `recipients` is required: `{ roles }` derived from a permission, or a function returning `{ userIds }` or `{ roles }`. `{ roles }` is one org-wide send that counts against notifications' `maxFanout` (members before the role filter), so a larger organization returns `{ userIds }`. From a function, an id or role that isn't a non-empty string is dropped and reported to `onError`, and a result that isn't exactly one of `{ roles: [...] }` or `{ userIds: [...] }` sends nothing; nothing left means no send. A failing send (one id, or the whole `{ roles }` send) goes to `onError`, which may be async; `render` supplies only `title`, `body`, `href` and `data`.

## Rules

- Gate with `createEntitlements` (`hasFeature`, `getLimit`, `consumeUsage`, `checkCapacity`), never by reading the plugin's tables or comparing plan names. Checks return `{ allowed, reason, upgradeTo }`; build the refusal from that. A limit of 0 answers `not_in_plan` everywhere, `upgradeTo` lists only plans strictly better on that key than the current plan, and cached results are read-only (the result types are `Readonly`; check results are plain fresh objects).
- `consumeUsage`, `sync(orgId)` and `refreshEntitlements` throw inside a transaction. Call them before or after it. Reads and `checkCapacity` work inside one, and the sweep (`processEntitlementsSync`, `byo.sweep`) joins it. Events from a write inside a transaction fire after it commits and never on a rollback; outside one they fire when the write returns.
- Every duration option is in milliseconds except `pastDueGraceDays`. `maxAge` must be at least 60000; `usageRetention` and `overrideRetention` at least 86400000.
- Never rename a plan key that has subscribers; add a `planAliases` entry. Prices live in Stripe, not the catalog.
- Staff overrides are checked in `staffOrganizationId`, never in the target organization; a non-staff caller always gets 404 on the override endpoints. Without it (or a custom `authorize`) they deny every call. A `plan` override takes no `value`.
- A seat count (for `checkCapacity`) skips expired invitations: better-auth keeps them at `status: "pending"`, so also require `expiresAt` in the future.
- The default `acceptSession` refuses impersonated sessions only (on staff calls and every POST). Refusing API-key or bearer sessions on the override endpoints is an app choice. A custom `acceptSession` replaces the default, so it keeps the impersonation rule and adds its own:

  ```ts
  // lib/accept-session.ts
  import type { EntitlementsAcceptSession } from "@byo-oss/entitlements"

  export const acceptSession: EntitlementsAcceptSession = ({ session, kind, method, path, headers }) => {
    if (session.session.impersonatedBy && (kind === "staff" || method === "POST")) return false
    const bearer = headers?.get("authorization")?.startsWith("Bearer ")
    const overridePaths = ["/entitlements/override/set", "/entitlements/override/remove", "/entitlements/overrides"]
  if (overridePaths.includes(path) && (bearer || headers?.has("x-api-key"))) return false
    return true
  }
  ```
- Deleting organizations outside `/organization/delete` needs `deleteOrganizationData(auth, organizationId)`. To run the cleanup yourself, set `organizationCleanup: false` and call it from `organizationHooks.afterDeleteOrganization` (README, Lifecycle). Export with `exportEntitlementsData`, looping on `nextCursor`.
- A billing provider other than Stripe is a `BillingSource` (`byo-entitlements-<provider>`). Test it with `testBillingSource` from `@byo-oss/entitlements/testing`.

## Working on this repo

- `pnpm install`, then `pnpm typecheck`, `pnpm lint`, `pnpm test`.
- Lanes: `pnpm test:sql` (PGlite through Kysely), `pnpm test:stripe` (real `@better-auth/stripe`, fake Stripe client), `pnpm test:min` (the better-auth 1.7.16 set), `pnpm test:dist` (after `pnpm build`).
- Tests run a real better-auth instance on the memory adapter behind a strict adapter wrapper (`src/test-utils.ts`): every `findMany` needs a `limit`, `in` lists hold 1 to 90 values, no `where` mixes `AND` and `OR`.
- Read the clock through `rt.now()`, and resolve the adapter once per operation with `currentAdapter(rt)`. `@better-auth/core` is a required peer; the only runtime import from it is `queueAfterTransactionHook` from `@better-auth/core/context`, in `events.ts`. Pass `emit` the adapter the write used, so an event from a write inside a transaction fires after the commit.
- Public changes (exports, options, schema, documented behaviour) update `README.md`, `llms.txt`, the skill and the byo.dev pages in `docs/` (format in `docs/README.md`) in the same change. Unreleased behaviour goes inside `<Next>` in `docs/`. Every `ts`/`tsx` sample in them must be complete and compile when pasted: `pnpm build && node scripts/check-docs-samples.mjs`.
- Follow the BYO conventions: https://github.com/byo-oss/conventions/blob/main/SPEC.md

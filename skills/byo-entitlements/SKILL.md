---
name: byo-entitlements
description: Plan entitlements for better-auth apps with @byo-oss/entitlements. Use when gating features by plan, enforcing usage or seat limits per organization, adding a typed plan catalog, syncing plans from Stripe, letting staff comp a feature or raise a limit, or showing plan usage in the UI.
---

# @byo-oss/entitlements

A better-auth plugin: a typed catalog of plans, features and limits, a per-organization snapshot of the billing state, atomic usage counters and staff overrides, all in the app's own database. Stripe (through `@better-auth/stripe`) says which plan an organization bought; the catalog says what it allows.

The API reference is `node_modules/@byo-oss/entitlements/llms.txt` once the package is installed. Read it before writing calls; this skill covers wiring and the gotchas. Requires `better-auth` `^1.7.16` and the organization plugin. Required peers: `better-auth` `^1.7.16`, `better-call` `^1.4.5`, `@better-auth/core` `^1.7.16` (same version as `better-auth`) and `zod` `^4.6.6`.

## Setup

Work through these in order. Each step ends on a check; move on only when it holds.

1. **Catalog and plugin.** `npm install @byo-oss/entitlements` (use the repo's package manager; on a strict one such as Yarn also add the peers `better-call`, `@better-auth/core` and `zod`). A package that imports only `@byo-oss/entitlements/catalog` (a static site, or a shared `plans` package in a monorepo) still installs the peers: pnpm's `auto-install-peers` (the default) covers it, otherwise list `better-auth`, `better-call`, `@better-auth/core` and `zod` in that package. In a monorepo keep the catalog in one `plans` package that the server, the web app and the site all import. Write the catalog with `defineEntitlements` from `@byo-oss/entitlements/catalog`: `features` (booleans), `limits` (`metered` with a `period` of `day`, `month` or `billing`; `capacity`; `value`), `plans` that set every key, a `defaultPlan`, optional `planAliases`. Add `entitlements({ catalog, staffOrganizationId })` to `betterAuth({ plugins })` **after** `organization()` (its order against `stripe()` does not matter: a source connects in `init`). With the Stripe plugin mounted with plans, add `source: fromBetterAuthStripe()` from `@byo-oss/entitlements/stripe` and build the Stripe plugin's `plans` with `stripePlans(catalog, { pro: { priceId } })`. An app that mounts Stripe without plans passes no `source`. Done when the app typechecks; it boots after step 3, because on a SQL schema better-auth checks its tables at boot and refuses until the migration is applied. Without `staffOrganizationId` the log warns that override endpoints will deny.

   ```ts
   // lib/catalog.ts
   import { defineEntitlements } from "@byo-oss/entitlements/catalog"

   export const catalog = defineEntitlements({
     features: ["exports"],
     limits: { apiCalls: { kind: "metered", period: "day" } },
     plans: {
       free: { features: { exports: false }, limits: { apiCalls: 1_000 } },
       pro: { features: { exports: true }, limits: { apiCalls: 50_000 } },
     },
     defaultPlan: "free",
   })
   ```

   From 0.2.0, optionally: `defineEntitlements<PlanCopy>()({ ... })` takes an interface as its type argument, and every plan's `display` must be assignable to it (a required key must be there; a top-level key the interface doesn't name is an error). Each plan keeps its own literal types, and `items: ["a"]` works for a `readonly string[]` field. The one-call form is unchanged.

2. **Statements into `ac`.** Spread `entitlementsStatements` into `createAccessControl({ ...defaultStatements, ...entitlementsStatements })`, give roles `entitlements: ["read"]` (members) or `["read", "override"]` (owner, admin), and pass `ac` and `roles` to `organization()`. `override` is only ever checked in the staff organization, so a customer organization's owner cannot override their own plan. Done when the roles typecheck.

3. **Migration.** Generate tables the way the repo already does: `npx @better-auth/cli migrate`, or `npx @better-auth/cli generate` and then the repo's drizzle or prisma flow. It adds `entitlementSnapshot`, `entitlementOverride` and `entitlementUsage`, with nothing on better-auth's own tables. On MongoDB, create unique indexes on `entitlementSnapshot.organizationId` and `entitlementUsage.bucket` first. Done when the migration is written and applied to the dev database.

4. **Client plugin.** Add `entitlementsClient()` from `@byo-oss/entitlements/client` to `createAuthClient({ plugins })`, next to `organizationClient()`. Done when `authClient.entitlements.get` typechecks.

   ```ts
   // lib/auth-client.ts
   import { createAuthClient } from "better-auth/react"
   import { organizationClient } from "better-auth/client/plugins"
   import { entitlementsClient } from "@byo-oss/entitlements/client"

   export const authClient = createAuthClient({
     plugins: [organizationClient(), entitlementsClient()],
   })
   ```

5. **First `hasFeature` call.** In server code, `export const gate = createEntitlements(auth, catalog)`, then `await gate.hasFeature(organizationId, "exports")`. Done when a Free organization gets `{ allowed: false, reason: "not_in_plan", upgradeTo: ["pro"] }`.

## Using it

- **Gate a feature:** `const r = await gate.hasFeature(orgId, "exports"); if (!r.allowed) ...` and build the refusal from `r.upgradeTo`.
- **Meter usage:** `const r = await gate.consumeUsage(orgId, "apiCalls")`. Refusals never count. Map `!r.allowed` to 429 (503 when `r.reason === "error"`) and use `r.resetAt` for `retry-after`. `r.firstRefusal` is true once per period. `r.limit` and `r.remaining` can be `"unlimited"` (an override can lift a cap), so send `ratelimit-*` headers only when both are numbers.
- **Check a count:** `await gate.checkCapacity(orgId, "members", { count })` before creating the row. The count is the app's. For seats, count members plus pending invitations that hold a seat, and ignore expired ones (better-auth leaves an expired invitation at `status: "pending"`, so also require `expiresAt` in the future). Two concurrent creates can both pass, so lock the organization row in a transaction if that matters.
- **Read a setting:** `await gate.getLimit(orgId, "retentionDays")`.
- **After checkout:** call `refreshEntitlements` (`authClient.entitlements.refresh({ organizationId })`, or the hook's `refresh()`) when the user returns, because the webhook may arrive later.
- **UI:** `useEntitlements`, `EntitlementGate` and `UsageMeter` from `@byo-oss/entitlements/react`. The gate treats a feature as off while loading, so return `null` from `fallback` when `isLoading` is true (no upgrade flash). Tailwind v4 skips `node_modules`: add `@source "<relative path>/node_modules/@byo-oss/entitlements/dist";` to the CSS file that imports Tailwind.

  ```tsx
  // components/exports.tsx
  import { EntitlementGate, UsageMeter, useEntitlements } from "@byo-oss/entitlements/react"
  import { authClient } from "../lib/auth-client"
  import { catalog } from "../lib/catalog"

  export function Exports({ organizationId }: { organizationId: string }) {
    const entitlements = useEntitlements<typeof catalog>({ client: authClient, organizationId })
    return (
      <>
        <EntitlementGate
          entitlements={entitlements}
          feature="exports"
          catalog={catalog}
          fallback={({ upgradeTo, isLoading }) =>
            isLoading ? null : <a href="/billing">Upgrade to {upgradeTo[0]}</a>
          }
        >
          <button type="button">Export</button>
        </EntitlementGate>
        <UsageMeter entitlements={entitlements} limitKey="apiCalls" catalog={catalog} />
      </>
    )
  }
  ```
- **Cron:** with a `source`, call `auth.api.processEntitlementsSync()` every minute, and again while `hasMore` is true. Without the cron (and without `advanced.backgroundTasks.handler`), a stale snapshot is marked due but only a push, `refreshEntitlements` or `gate.sync(orgId)` (which also refreshes a stale snapshot) updates it.

## Rules

- Gate through `createEntitlements`. Leave the plugin's tables to it; use `auth.api.*`, the client, the React exports and the exported functions.
- Every duration option is in milliseconds, except `pastDueGraceDays` (days). Floors: `maxAge` 60000, `usageRetention` and `overrideRetention` 86400000. A value in the wrong unit fails boot.
- `consumeUsage`, `sync(orgId)` and `refreshEntitlements` throw inside a transaction; call them outside. Reads and `checkCapacity` work inside one, and the sweep (`processEntitlementsSync`, `byo.sweep`) joins it. Events from a write inside a transaction fire after it commits (through `queueAfterTransactionHook`) and never on a rollback; outside one they fire when the write returns.
- Never rename a plan key that has subscribers; map the old key with `planAliases`.
- A limit of 0 means "not included": `getLimit`, `consumeUsage` and `checkCapacity` all answer `not_in_plan`. `upgradeTo` lists only plans strictly better on that key than the current plan (never the current or a cheaper one). Cached results are read-only and the result types are `Readonly`; check results and degraded results are plain fresh objects, and Dates are fresh copies per call. Copy before changing.
- The default `acceptSession` refuses impersonated sessions (`session.session.impersonatedBy`) on staff calls and POSTs, and nothing else. Refusing API-key or bearer sessions on the override endpoints is an app choice; a custom `acceptSession` replaces the default, so it keeps the impersonation rule and adds its own. Match the override paths exactly (`/entitlements/override/set`, `/entitlements/override/remove`, `/entitlements/overrides`). Non-staff callers always get 404 on the override endpoints, and a `plan` override takes no `value` (omit it).
- Deleting an organization through `/organization/delete` cleans up by itself. Deletes made another way call `deleteOrganizationData(auth, organizationId)`. To run the cleanup yourself, set `organizationCleanup: false` and call it from `organization({ organizationHooks: { afterDeleteOrganization: async ({ organization }): Promise<void> => { await deleteOrganizationData(auth, organization.id) } } })`; the README's Lifecycle section has the full sample.
- To notify members, use `@byo-oss/entitlements/notifications` with `@byo-oss/notifications` 0.15.0 or later: spread `entitlementsNotificationTypes({ emailChannel? })` into `inbox({ types })` and put `entitlementsNotificationHandler({ notify, recipients })` on `entitlements({ onEvent })`. If `inbox()` had no `types` before, this adds notifications' `notificationPreference` table and turns preferences on: re-run `npx @better-auth/cli migrate` (or `generate` and your Drizzle or Prisma flow) with the same `types` in the config the CLI reads, before you deploy, or every `notify` fails until the table exists. See notifications' "Upgrading to 0.15". `notify` is a closure, `(input): Promise<unknown> => auth.api.notify(input)`. `recipients` is required: `{ roles }` derived from a permission (not hard-coded names), or a function returning `{ userIds }` or `{ roles }`. `{ roles }` counts against notifications' `maxFanout` (members before the role filter), so a larger organization returns `{ userIds }`. From a function, an id or role that isn't a non-empty string is dropped and reported to `onError`, and nothing left means no send. A failing send goes to `onError` (may be async). After a billing-source switch or a first install over paying organizations, the first `plan.changed` says "from `defaultPlan`": while migrating, don't pass `entitlements.plan.changed` to the handler, and keep `limit_reached`. To remove the bridge: take the handler off `onEvent`; if other types remain in `inbox({ types })`, remove the spread, then call `deleteNotificationPreferences(auth, { type })` for each of the two types; if the bridge's entries were the only types, first export opt-outs with `exportNotificationPreferencesData` if you need them, then stop passing `types` (auth and CLI config; preferences turn off, `deleteNotificationPreferences` would throw), remove the preference UI and deploy, and only then drop `notificationPreference` as notifications' uninstall says. The README has the full sample.

## Another billing provider

A provider other than Stripe is a `BillingSource` (`id`, `resolve(organizationId, { adapter })`, optional `connect`): resolve returns the current state or `null`, and throws to retry. Name the package `byo-entitlements-<provider>` and test it with the contract suite (vitest, ESM). Replace the `Map` with the provider's client:

```ts
// src/source.test.ts
import { betterAuth } from "better-auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { getAuthTables } from "better-auth/db"
import { organization } from "better-auth/plugins/organization"
import { entitlements, type BillingSource, type BillingState } from "@byo-oss/entitlements"
import { defineEntitlements } from "@byo-oss/entitlements/catalog"
import { testBillingSource } from "@byo-oss/entitlements/testing"

const catalog = defineEntitlements({
  features: ["exports"],
  limits: { projects: { kind: "capacity" } },
  plans: {
    free: { features: { exports: false }, limits: { projects: 3 } },
    pro: { features: { exports: true }, limits: { projects: "unlimited" } },
  },
  defaultPlan: "free",
})

// stands in for your package's source
function createSource(states: Map<string, BillingState | null>, failing = false): BillingSource {
  return {
    id: "acme",
    async resolve(organizationId) {
      if (failing) throw new Error("provider is down")
      const state = states.get(organizationId)
      return state ? structuredClone(state) : null
    },
  }
}

async function build(source: BillingSource) {
  const options = {
    secret: "test_secret",
    emailAndPassword: { enabled: true },
    plugins: [organization(), entitlements({ catalog, source })],
  }
  // the memory adapter needs one empty array per table
  const tables: Record<string, object[]> = {}
  for (const table of Object.keys(getAuthTables(options))) tables[table] = []
  const auth = betterAuth({ ...options, database: memoryAdapter(tables) })
  const { user } = await auth.api.signUpEmail({
    body: { email: "owner@acme.test", password: "test_secret", name: "Owner" },
  })
  const created = await auth.api.createOrganization({
    body: { name: "Acme", slug: "acme", userId: user.id },
  })
  return { auth, organizationId: created.id }
}

testBillingSource({
  name: "acme source",
  setup: async () => {
    const states = new Map<string, BillingState | null>()
    const source = createSource(states)
    return {
      source,
      ...(await build(source)),
      setState: async (organizationId, state) => {
        states.set(organizationId, state)
      },
    }
  },
  failing: async () => {
    const source = createSource(new Map(), true)
    return { source, ...(await build(source)) }
  },
})
```

Done when the suite passes.

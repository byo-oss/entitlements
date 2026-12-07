import { DatabaseSync } from "node:sqlite";
import { entitlements } from "@byo-oss/entitlements";
import {
  entitlementsNotificationHandler,
  entitlementsNotificationTypes,
} from "@byo-oss/entitlements/notifications";
import { inbox } from "@byo-oss/notifications";
import type { BetterAuthOptions } from "better-auth";
import { organization } from "better-auth/plugins/organization";
import { ac, roles } from "./access.ts";
import { catalog } from "./catalog.ts";
import { STAFF_ORGANIZATION_ID } from "./constants.ts";
import { demoSource } from "./demo-source.ts";

// The roles allowed to update the organization (owner and admin): they hear
// about a reached limit. Derived from a permission, not hard-coded names.
const notifiedRoles = Object.entries(roles)
  .filter(([, role]) => role.authorize({ organization: ["update"] }).success)
  .map(([name]) => name);

// Setup step 1: the catalog and the plugin. Shared with scripts/migrate.ts,
// scripts/seed.ts and scripts/export-and-uninstall.ts, which run under plain
// Node and so can't import the TanStack cookie plugin.
export const authOptions = {
  // node:sqlite ships with Node; better-auth's Kysely adapter takes it as is
  database: new DatabaseSync(process.env.DB_PATH ?? "./example.db"),
  emailAndPassword: { enabled: true },
  plugins: [
    organization({ ac, roles }), // before entitlements(): tables are created in plugin order
    // The inbox holds the notifications. Its email channel only logs, so the
    // example needs no mail credentials.
    inbox({
      channels: {
        email: {
          deliver: async ({ notification, user }): Promise<void> => {
            console.log(`[example email] to ${user.email}: ${notification.title}`);
          },
        },
      },
      types: [...entitlementsNotificationTypes({ emailChannel: "email" })],
    }),
    // `demoSource` is an in-memory stand-in for a billing provider (see
    // demo-source.ts). Production apps pass a real source, such as
    // `fromBetterAuthStripe()` from `@byo-oss/entitlements/stripe`.
    entitlements({
      catalog,
      source: demoSource,
      staffOrganizationId: STAFF_ORGANIZATION_ID,
      // `auth` doesn't exist yet when the handler is built, so `notify` is a
      // closure that loads it on first use.
      onEvent: entitlementsNotificationHandler({
        notify: async (input): Promise<unknown> => {
          const { auth } = await import("./auth.ts");
          return auth.api.notify(input);
        },
        recipients: { roles: notifiedRoles },
      }),
    }),
  ],
} satisfies BetterAuthOptions;

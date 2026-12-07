/**
 * Type tests for the bridge against the real `@byo-oss/notifications`
 * (a dev dependency only), checked by `pnpm typecheck`. Every
 * `@ts-expect-error` must hit a real error.
 */
import { inbox, type NotificationTypeEntry } from "@byo-oss/notifications";
import { betterAuth } from "better-auth";
import { defineEntitlements } from "../catalog";
import { entitlements } from "../index";
import {
  entitlementsNotificationHandler,
  entitlementsNotificationTypes,
} from "./index";

const catalog = defineEntitlements({
  features: ["exports"],
  limits: { apiCalls: { kind: "metered", period: "day" } },
  plans: { free: { features: { exports: false }, limits: { apiCalls: 3 } } },
  defaultPlan: "free",
});

// The catalog drops into `inbox({ types })`, with or without an email channel.
const withEmail: NotificationTypeEntry<"email">[] =
  entitlementsNotificationTypes({ emailChannel: "email" });
const noChannel: NotificationTypeEntry<never>[] =
  entitlementsNotificationTypes();
const mail: NotificationTypeEntry<"mail">[] = entitlementsNotificationTypes({
  emailChannel: "mail",
});
void [withEmail, noChannel, mail];

// The README composition, inline in `betterAuth({ plugins })`: `notify` is a
// closure over `auth`, which does not exist yet when the handler is built.
export const auth = betterAuth({
  plugins: [
    inbox({
      channels: { email: { deliver: async (): Promise<void> => {} } },
      types: [...entitlementsNotificationTypes({ emailChannel: "email" })],
    }),
    entitlements({
      catalog,
      onEvent: entitlementsNotificationHandler({
        notify: (input): Promise<unknown> => auth.api.notify(input),
        recipients: { roles: ["owner"] },
      }),
    }),
  ],
});

// An email channel the inbox does not have is refused.
inbox({
  channels: { email: { deliver: async (): Promise<void> => {} } },
  // @ts-expect-error "sms" is not a configured channel
  types: [...entitlementsNotificationTypes({ emailChannel: "sms" })],
});

// `recipients` is required.
// @ts-expect-error recipients missing
entitlementsNotificationHandler({ notify: async () => undefined });

// The catalog drops straight into `inbox({ types })`, with and without a channel.
inbox({
  channels: { mail: { deliver: async (): Promise<void> => {} } },
  types: entitlementsNotificationTypes({ emailChannel: "mail" }),
});
inbox({ types: entitlementsNotificationTypes() });

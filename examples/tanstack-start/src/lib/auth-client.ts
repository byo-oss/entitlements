import { entitlementsClient } from "@byo-oss/entitlements/client";
import { inboxClient } from "@byo-oss/notifications/client";
import { createAuthClient } from "better-auth/react";

// Setup step 4: the client plugin, and the inbox client for the bell.
export const authClient = createAuthClient({
  plugins: [entitlementsClient(), inboxClient()],
});

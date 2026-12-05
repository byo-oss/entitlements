/**
 * `@byo-oss/entitlements/notifications`: a notification catalog and an
 * `onEvent` handler that turn `entitlements.usage.limit_reached` and
 * `entitlements.plan.changed` into notifications. It takes no dependency on
 * `@byo-oss/notifications`: the types it needs are declared here
 * structurally, and `notify` is passed in.
 */
import type { EntitlementsEvent } from "../events";

const PREFIX = "[@byo-oss/entitlements]";

const LIMIT_REACHED = "entitlements.usage.limit_reached";
const PLAN_CHANGED = "entitlements.plan.changed";

/** The body of a notify call (the shape of `auth.api.notify`'s body). */
export type NotifyBody = {
  userId?: string;
  organizationId?: string;
  roles?: string[];
  excludeUserIds?: string[];
  type: string;
  title: string;
  body?: string;
  href?: string;
  data?: Record<string, unknown>;
};

/** Structurally matches `(input) => auth.api.notify(input)`. */
export type NotifyFn = (input: { body: NotifyBody }) => Promise<unknown>;

export type DeliveryRule<C extends string = string> = {
  channel: C;
  ifUnreadAfter?: { seconds?: number; minutes?: number; hours?: number };
  sendNowIfAway?: boolean;
  cancelIfRead?: boolean;
  throttle?: { seconds?: number; minutes?: number; hours?: number };
};

export type NotificationTypeEntry<C extends string = string> = {
  type: string;
  label: string;
  description?: string;
  category?: string;
  required?: boolean;
  requiredReason?: string;
  rules?: DeliveryRule<C>[];
};

/**
 * The catalog entries for the two notifying events. Spread them into the
 * inbox's `types`. `usage.limit_reached` also emails (at most one per day)
 * when `emailChannel` names a channel; otherwise both are in-app only.
 */
export function entitlementsNotificationTypes<C extends string = never>(
  opts: { emailChannel?: C } = {},
): NotificationTypeEntry<C>[] {
  const { emailChannel } = opts;
  return [
    {
      type: LIMIT_REACHED,
      label: "Usage limit reached",
      description: "Your organization reached a plan limit",
      category: "Billing",
      rules: emailChannel
        ? [{ channel: emailChannel, throttle: { hours: 24 } }]
        : [],
    },
    {
      type: PLAN_CHANGED,
      label: "Plan changed",
      description: "Your organization's plan changed",
      category: "Billing",
      rules: [],
    },
  ];
}

export type EntitlementsRecipients =
  | { userIds: string[] }
  | { roles: string[] };

export type EntitlementsNotificationContent = {
  title: string;
  body?: string;
  href?: string;
  data?: Record<string, unknown>;
};

type HandledEvent =
  | EntitlementsEvent<typeof LIMIT_REACHED>
  | EntitlementsEvent<typeof PLAN_CHANGED>;

export type EntitlementsNotificationHandlerOptions = {
  notify: NotifyFn;
  /**
   * Who is told. `{ roles }` is one org-wide send filtered by role, so it
   * counts against the notifications `maxFanout` (members are counted before
   * the role filter); use `userIds` for a larger org. An empty list skips.
   */
  recipients:
    | { roles: string[] }
    | ((
        event: HandledEvent,
      ) => Promise<EntitlementsRecipients> | EntitlementsRecipients);
  /** Replace the default text. Return `null` to skip the notice. */
  render?: (
    event: HandledEvent,
  ) => Promise<EntitlementsNotificationContent | null>;
  /** Called when one `notify` throws. @default console.error */
  onError?: (
    error: unknown,
    context: { event: HandledEvent; userId: string },
  ) => void;
};

function defaultContent(event: HandledEvent): EntitlementsNotificationContent {
  if (event.type === LIMIT_REACHED) {
    const { key, limit, periodEnd } = event.data;
    return {
      title: `Usage limit reached: ${key}`,
      body: `Your organization reached its limit of ${limit} for ${key}. It resets on ${periodEnd.toISOString().slice(0, 10)}.`,
      data: { key, limit, periodEnd: periodEnd.toISOString() },
    };
  }
  const { from, to, status } = event.data;
  return {
    title: `Plan changed from ${from} to ${to}`,
    data: { from, to, status },
  };
}

function isHandled(event: { type: string }): event is HandledEvent {
  return event.type === LIMIT_REACHED || event.type === PLAN_CHANGED;
}

/**
 * Builds an `onEvent` handler. Every send carries the event's
 * `organizationId`, so notifications checks membership and member cleanup
 * applies. Events of any other type are ignored.
 */
export function entitlementsNotificationHandler(
  options: EntitlementsNotificationHandlerOptions,
): (event: { type: string }) => Promise<void> {
  const { notify, recipients, render, onError } = options;
  if (typeof recipients !== "function") {
    const roles = (recipients as { roles?: unknown } | undefined)?.roles;
    if (
      !Array.isArray(roles) ||
      roles.length === 0 ||
      roles.some((r) => typeof r !== "string" || r === "")
    ) {
      throw new Error(
        `${PREFIX} entitlementsNotificationHandler: recipients must be { roles: [...] } with at least one role, or a function.`,
      );
    }
  }

  return async (raw) => {
    if (!isHandled(raw)) return;
    const event = raw;
    const content = render ? await render(event) : defaultContent(event);
    if (!content) return;
    const target =
      typeof recipients === "function" ? await recipients(event) : recipients;
    const base = {
      organizationId: event.organizationId,
      type: event.type,
      ...content,
    };

    if ("roles" in target) {
      if (target.roles.length === 0) return;
      await notify({ body: { ...base, roles: target.roles } });
      return;
    }
    for (const userId of target.userIds) {
      try {
        await notify({ body: { ...base, userId } });
      } catch (error) {
        if (onError) onError(error, { event, userId });
        else console.error(`${PREFIX} notify failed for ${userId}`, error);
      }
    }
  };
}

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

type Duration = { seconds?: number; minutes?: number; hours?: number };

/** A copy of `@byo-oss/notifications`' `DeliveryRule` (0.15.0). */
export type EntitlementsDeliveryRule<C extends string = string> = {
  channel: C;
  ifUnreadAfter?: Duration;
  sendNowIfAway?: boolean;
  cancelIfRead?: boolean;
  throttle?: Duration;
};

/**
 * A copy of `@byo-oss/notifications`' `NotificationTypeEntry` (0.15.0), so
 * the catalog drops into `inbox({ types })` without a dependency on it.
 */
export type EntitlementsNotificationTypeEntry<C extends string = string> = {
  type: string;
  label: string;
  description?: string;
  category?: string;
  required?: boolean;
  requiredReason?: string;
  rules?: EntitlementsDeliveryRule<NoInfer<C> | "push">[];
};

/**
 * The catalog entries for the two notifying events. Spread them into the
 * inbox's `types`. `usage.limit_reached` also emails (at most one per day)
 * when `emailChannel` names a channel; otherwise both are in-app only.
 */
export function entitlementsNotificationTypes<C extends string = never>(
  opts: { emailChannel?: C } = {},
): EntitlementsNotificationTypeEntry<C>[] {
  const { emailChannel } = opts;
  if (
    emailChannel !== undefined &&
    (typeof emailChannel !== "string" || emailChannel === "")
  ) {
    throw new Error(
      `${PREFIX} entitlementsNotificationTypes: emailChannel must be a non-empty channel name.`,
    );
  }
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
   * A `{ roles }` send that fails (for example `FAN_OUT_LIMIT_EXCEEDED`) goes
   * to `onError` like any other. From a function, each id or role that isn't
   * a non-empty string is dropped and reported to `onError`, and a result
   * that isn't exactly one of `{ roles: [...] }` or `{ userIds: [...] }` sends nothing and
   * is reported; nothing left means no send.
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
  /**
   * Called when a `notify` throws: once per failing user, or once for a
   * failing `{ roles }` send (`userId` is then absent). Also called, without
   * `userId`, for each id or role a `recipients` function returned that was
   * dropped. It may be async: it is awaited. If `onError` throws or rejects,
   * the error is logged to `console.error` and sending continues.
   * @default console.error
   */
  onError?: (
    error: unknown,
    context: { event: HandledEvent; userId?: string },
  ) => void | Promise<void>;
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

/** A value as it appears in an error message; never throws. */
function describe(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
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
  const bad = (what: string) =>
    new Error(`${PREFIX} entitlementsNotificationHandler: ${what}`);
  if (typeof notify !== "function") throw bad("notify must be a function.");
  if (render !== undefined && typeof render !== "function")
    throw bad("render must be a function.");
  if (onError !== undefined && typeof onError !== "function")
    throw bad("onError must be a function.");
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
    const fail = async (error: unknown, userId?: string) => {
      try {
        if (onError) await onError(error, { event, ...(userId && { userId }) });
        else
          console.error(
            `${PREFIX} ${userId ? `notify failed for ${userId}` : "notification not sent"}`,
            error,
          );
      } catch (onErrorError) {
        console.error(`${PREFIX} onError threw`, onErrorError);
        console.error(
          `${PREFIX} ${userId ? `notify failed for ${userId}` : "notification not sent"}`,
          error,
        );
      }
    };
    const invalid = (what: string) =>
      new Error(
        `${PREFIX} entitlementsNotificationHandler: recipients returned ${what}`,
      );

    let kind: "roles" | "userIds";
    let ids: unknown[];
    if (typeof recipients === "function") {
      const result: unknown = await recipients(event);
      const roles = (result as { roles?: unknown } | null)?.roles;
      const userIds = (result as { userIds?: unknown } | null)?.userIds;
      if (
        (roles !== undefined && userIds !== undefined) ||
        (roles !== undefined ? !Array.isArray(roles) : !Array.isArray(userIds))
      ) {
        await fail(
          invalid(
            `${describe(result)}, not exactly one of { roles: [...] } or { userIds: [...] }; nothing was sent`,
          ),
        );
        return;
      }
      [kind, ids] =
        roles !== undefined
          ? ["roles", roles as unknown[]]
          : ["userIds", userIds as unknown[]];
    } else {
      [kind, ids] = ["roles", recipients.roles];
    }
    const label = kind === "roles" ? "role" : "user id";
    const valid: string[] = [];
    for (const id of ids) {
      if (typeof id === "string" && id !== "") valid.push(id);
      else await fail(invalid(`an invalid ${label} ${describe(id)}; skipped`));
    }
    if (valid.length === 0) return;

    const base = {
      organizationId: event.organizationId,
      type: event.type,
      title: content.title,
      ...(content.body !== undefined && { body: content.body }),
      ...(content.href !== undefined && { href: content.href }),
      ...(content.data !== undefined && { data: content.data }),
    };
    if (kind === "roles") {
      try {
        await notify({ body: { ...base, roles: valid } });
      } catch (error) {
        await fail(error);
      }
      return;
    }
    for (const userId of new Set(valid)) {
      try {
        await notify({ body: { ...base, userId } });
      } catch (error) {
        await fail(error, userId);
      }
    }
  };
}

import { describe, expect, it, vi } from "vitest";
import {
  entitlementsNotificationHandler,
  entitlementsNotificationTypes,
  type NotifyBody,
} from "./index";

const limitEvent = (organizationId = "org-1") => ({
  type: "entitlements.usage.limit_reached" as const,
  occurredAt: new Date("2026-01-01T00:00:00Z"),
  actorId: null,
  organizationId,
  subject: { type: "organization" as const, id: organizationId },
  data: {
    key: "emails",
    limit: 100,
    periodEnd: new Date("2026-02-01T00:00:00Z"),
  },
});

const planEvent = () => ({
  type: "entitlements.plan.changed" as const,
  occurredAt: new Date("2026-01-01T00:00:00Z"),
  actorId: null,
  organizationId: "org-1",
  subject: { type: "organization" as const, id: "org-1" },
  data: { from: "free", to: "pro", status: "active" },
});

function fake() {
  const sent: NotifyBody[] = [];
  const notify = vi.fn(async ({ body }: { body: NotifyBody }) => {
    sent.push(body);
  });
  return { notify, sent };
}

describe("entitlementsNotificationHandler", () => {
  it("handles only the two entitlements types", async () => {
    const { notify, sent } = fake();
    const handle = entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
    });
    await handle(limitEvent());
    await handle(planEvent());
    await handle({ ...planEvent(), type: "entitlements.override.set" });
    await handle({ type: "support.ticket.created" });
    expect(sent.map((b) => b.type)).toEqual([
      "entitlements.usage.limit_reached",
      "entitlements.plan.changed",
    ]);
  });

  it("builds default text from the event only", async () => {
    const { notify, sent } = fake();
    const handle = entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
    });
    await handle(limitEvent());
    await handle(planEvent());
    expect(sent[0]?.title).toContain("emails");
    expect(sent[0]?.body).toContain("100");
    expect(sent[1]?.title).toContain("free");
    expect(sent[1]?.title).toContain("pro");
  });

  it("rejects missing or empty roles at creation, with the package prefix", () => {
    const { notify } = fake();
    expect(() =>
      entitlementsNotificationHandler({ notify, recipients: { roles: [] } }),
    ).toThrow(/^\[@byo-oss\/entitlements\]/);
    expect(() =>
      entitlementsNotificationHandler({
        notify,
        recipients: undefined as never,
      }),
    ).toThrow(/^\[@byo-oss\/entitlements\]/);
  });

  it("sends one org-wide notify for roles, carrying organizationId", async () => {
    const { notify, sent } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner", "admin"] },
    })(limitEvent("org-9"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      organizationId: "org-9",
      roles: ["owner", "admin"],
    });
    expect(sent[0]).not.toHaveProperty("userId");
  });

  it("sends one notify per userId, each with organizationId", async () => {
    const { notify, sent } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1", "u2"] }),
    })(planEvent());
    expect(sent.map((b) => [b.userId, b.organizationId])).toEqual([
      ["u1", "org-1"],
      ["u2", "org-1"],
    ]);
    expect(sent[0]).not.toHaveProperty("roles");
  });

  it("lets a recipients function return roles", async () => {
    const { notify, sent } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ roles: ["billing"] }),
    })(planEvent());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      roles: ["billing"],
      organizationId: "org-1",
    });
  });

  it("skips an empty roles or userIds result", async () => {
    const { notify } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ roles: [] }),
    })(planEvent());
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: [] }),
    })(planEvent());
    expect(notify).not.toHaveBeenCalled();
  });

  it("isolates a failing user and reports it to onError", async () => {
    const sent: string[] = [];
    const notify = vi.fn(async ({ body }: { body: NotifyBody }) => {
      if (body.userId === "u2") throw new Error("boom");
      sent.push(body.userId as string);
    });
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1", "u2", "u3"] }),
      onError,
    })(planEvent());
    expect(sent).toEqual(["u1", "u3"]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toEqual(new Error("boom"));
    expect(onError.mock.calls[0]?.[1]).toMatchObject({ userId: "u2" });
  });

  it("logs to console.error when no onError is given", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const notify = vi.fn(async () => {
      throw new Error("boom");
    });
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1"] }),
    })(planEvent());
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("builds the body from picked fields: render cannot override org, type or recipients", async () => {
    const { notify, sent } = fake();
    const evil = async () =>
      ({
        title: "T",
        body: "B",
        href: "/h",
        data: { a: 1 },
        organizationId: "other-org",
        type: "other.type",
        userId: "intruder",
        roles: ["x"],
        excludeUserIds: ["u1"],
      }) as never;
    await entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
      render: evil,
    })(limitEvent("org-7"));
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1"] }),
      render: evil,
    })(limitEvent("org-7"));
    expect(sent).toHaveLength(2);
    for (const b of sent) {
      expect(b).toMatchObject({
        organizationId: "org-7",
        type: "entitlements.usage.limit_reached",
        title: "T",
        body: "B",
        href: "/h",
        data: { a: 1 },
      });
      expect(b).not.toHaveProperty("excludeUserIds");
    }
    expect(sent[0]).toMatchObject({ roles: ["owner"] });
    expect(sent[0]).not.toHaveProperty("userId");
    expect(sent[1]).toMatchObject({ userId: "u1" });
    expect(sent[1]).not.toHaveProperty("roles");
  });

  it("routes a failing roles send to onError, without a userId", async () => {
    const notify = vi.fn(async () => {
      throw new Error("FAN_OUT_LIMIT_EXCEEDED");
    });
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
      onError,
    })(limitEvent());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toEqual(
      new Error("FAN_OUT_LIMIT_EXCEEDED"),
    );
    expect(onError.mock.calls[0]?.[1]).not.toHaveProperty("userId");
  });

  it("logs a failing roles send to console.error when no onError is given", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await entitlementsNotificationHandler({
      notify: async () => {
        throw new Error("boom");
      },
      recipients: { roles: ["owner"] },
    })(limitEvent());
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps sending when onError itself throws", async () => {
    const sent: string[] = [];
    const notify = vi.fn(async ({ body }: { body: NotifyBody }) => {
      if (body.userId === "u1") throw new Error("boom");
      sent.push(body.userId as string);
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1", "u2"] }),
      onError: () => {
        throw new Error("onError broke");
      },
    })(planEvent());
    expect(sent).toEqual(["u2"]);
    spy.mockRestore();
  });

  it("sends once per distinct userId", async () => {
    const { notify, sent } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1", "u2", "u1"] }),
    })(planEvent());
    expect(sent.map((b) => b.userId)).toEqual(["u1", "u2"]);
  });

  it("drops an empty user id from a recipients function and reports it to onError", async () => {
    const { notify, sent } = fake();
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["", "u1"] }),
      onError,
    })(planEvent());
    expect(sent.map((b) => b.userId)).toEqual(["u1"]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]?.[0])).toContain('""');
    expect(onError.mock.calls[0]?.[1]).not.toHaveProperty("userId");
  });

  it("never notifies for an undefined user id from a recipients function", async () => {
    const { notify } = fake();
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: [undefined as never] }),
      onError,
    })(planEvent());
    expect(notify).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]?.[0])).toContain("undefined");
  });

  it("never notifies for an empty role from a recipients function, and sends the valid roles", async () => {
    const { notify, sent } = fake();
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ roles: [""] }),
      onError,
    })(planEvent());
    expect(notify).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);

    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ roles: ["", "billing"] }),
      onError,
    })(planEvent());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ roles: ["billing"] });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("gives every userIds send a non-empty string userId", async () => {
    const { notify, sent } = fake();
    const onError = vi.fn();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({
        userIds: ["", undefined, null, 5, {}, "u1", "u2"] as never,
      }),
      onError,
    })(planEvent());
    expect(sent.map((b) => b.userId)).toEqual(["u1", "u2"]);
    for (const b of sent) {
      expect(typeof b.userId).toBe("string");
      expect(b.userId).not.toBe("");
    }
    expect(onError).toHaveBeenCalledTimes(5);
  });

  it("sends nothing and reports once for a recipients result that is not { roles } or { userIds } arrays", async () => {
    const { notify } = fake();
    const onError = vi.fn();
    for (const result of [
      { userIds: "u1" },
      null,
      {},
      { roles: "owner" },
      { roles: [], userIds: ["u1"] },
    ]) {
      await entitlementsNotificationHandler({
        notify,
        recipients: async () => result as never,
        onError,
      })(planEvent());
    }
    expect(notify).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(5);
  });

  it("logs a dropped user id to console.error without blaming roles when no onError is given", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { notify } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: [""] }),
    })(planEvent());
    expect(notify).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).not.toContain("for roles");
    spy.mockRestore();
  });

  it("awaits an async onError and logs its rejection, then keeps sending", async () => {
    const sent: string[] = [];
    const notify = vi.fn(async ({ body }: { body: NotifyBody }) => {
      if (body.userId === "u1") throw new Error("boom");
      sent.push(body.userId as string);
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await entitlementsNotificationHandler({
      notify,
      recipients: async () => ({ userIds: ["u1", "u2"] }),
      onError: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        throw new Error("onError broke");
      },
    })(planEvent());
    expect(sent).toEqual(["u2"]);
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("onError threw"),
      new Error("onError broke"),
    );
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("notify failed for u1"),
      new Error("boom"),
    );
    spy.mockRestore();
  });

  it("rejects a bad notify, render or onError at creation", () => {
    const { notify } = fake();
    const recipients = { roles: ["owner"] };
    const prefixed = /^\[@byo-oss\/entitlements\]/;
    expect(() =>
      entitlementsNotificationHandler({ recipients } as never),
    ).toThrow(prefixed);
    expect(() =>
      entitlementsNotificationHandler({
        notify: "nope",
        recipients,
      } as never),
    ).toThrow(prefixed);
    expect(() =>
      entitlementsNotificationHandler({
        notify,
        recipients,
        render: "nope",
      } as never),
    ).toThrow(prefixed);
    expect(() =>
      entitlementsNotificationHandler({
        notify,
        recipients,
        onError: "nope",
      } as never),
    ).toThrow(prefixed);
  });

  it("skips when render returns null, and uses render's content otherwise", async () => {
    const { notify, sent } = fake();
    await entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
      render: async () => null,
    })(limitEvent());
    expect(notify).not.toHaveBeenCalled();

    await entitlementsNotificationHandler({
      notify,
      recipients: { roles: ["owner"] },
      render: async (e) => ({ title: `T ${e.type}`, href: "/billing" }),
    })(limitEvent());
    expect(sent[0]).toMatchObject({
      title: "T entitlements.usage.limit_reached",
      href: "/billing",
      organizationId: "org-1",
    });
  });
});

describe("entitlementsNotificationTypes", () => {
  it("is in-app only without emailChannel", () => {
    const types = entitlementsNotificationTypes();
    expect(types.map((t) => t.type)).toEqual([
      "entitlements.usage.limit_reached",
      "entitlements.plan.changed",
    ]);
    for (const t of types) {
      expect(t.rules).toEqual([]);
      expect(t.label).toBeTruthy();
      expect(t.category).toBe("Billing");
    }
  });

  it("rejects an empty or non-string emailChannel at creation", () => {
    const prefixed = /^\[@byo-oss\/entitlements\]/;
    expect(() => entitlementsNotificationTypes({ emailChannel: "" })).toThrow(
      prefixed,
    );
    expect(() =>
      entitlementsNotificationTypes({ emailChannel: 5 as never }),
    ).toThrow(prefixed);
  });

  it("emails limit_reached, throttled 24h, with emailChannel", () => {
    const [limit, plan] = entitlementsNotificationTypes({
      emailChannel: "mail",
    });
    expect(limit?.rules).toEqual([
      { channel: "mail", throttle: { hours: 24 } },
    ]);
    expect(plan?.rules).toEqual([]);
  });
});

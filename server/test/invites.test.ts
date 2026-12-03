import assert from "node:assert/strict";
import { test } from "node:test";
import { safeNext } from "../../shared/invite-redirect.js";
import { HubError, setDbForTests } from "../src/db.js";
import { acceptInvite, createInvite, resendInvite, revokeInvite, setInviteDeliveryForTests, type InviteDelivery } from "../src/invites.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const GUEST = "33333333-3333-4333-8333-333333333333";

function delivery(users: Record<string, string>): InviteDelivery & { invites: string[]; links: string[] } {
  const sent = { invites: [] as string[], links: [] as string[] };
  return {
    ...sent,
    async findUser(email) {
      const id = users[email];
      return id ? { id } : null;
    },
    async sendInvite(email) {
      sent.invites.push(email);
    },
    async sendMagicLink(email) {
      sent.links.push(email);
    },
  };
}

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: OWNER, role: "owner" },
    { workspace_id: WS, user_id: ADMIN, role: "admin" },
  );
}

test("redirects stay on an allow-list of same-origin paths", () => {
  const origin = "https://agent-hub.example";
  assert.equal(safeNext("/home", origin), "/home");
  assert.equal(safeNext("/invite/accept?invite=11111111-1111-4111-8111-111111111111", origin), "/invite/accept?invite=11111111-1111-4111-8111-111111111111");
  assert.equal(safeNext(`${origin}/invite/accept?invite=11111111-1111-4111-8111-111111111111`, origin), "/invite/accept?invite=11111111-1111-4111-8111-111111111111");
  assert.equal(safeNext("https://evil.example/invite/accept?invite=11111111-1111-4111-8111-111111111111", origin), "/home");
  assert.equal(safeNext("//evil.example", origin), "/home");
  assert.equal(safeNext("/invite/accept?invite=not-a-uuid", origin), "/home");
  assert.equal(safeNext("/settings?next=https://evil.example", origin), "/home");
});

test("invites are authorised, single use, and do not reveal whether the email exists", async () => {
  const memory = new MemoryDb();
  const mail = delivery({ "ada@example.com": GUEST });
  setDbForTests(memory.client() as never);
  setInviteDeliveryForTests(mail);
  try {
    seed(memory);
    const fresh = await createInvite({ userId: OWNER, workspaceId: WS, email: "New.Person@Example.com", role: "member" });
    const existing = await createInvite({ userId: OWNER, workspaceId: WS, email: "ada@example.com", role: "member" });
    assert.deepEqual(fresh, { ok: true });
    assert.deepEqual(existing, { ok: true });
    assert.deepEqual(mail.invites, ["new.person@example.com"]);
    assert.deepEqual(mail.links, ["ada@example.com"]);

    await assert.rejects(() => createInvite({ userId: ADMIN, workspaceId: WS, email: "boss@example.com", role: "admin" }), (error: unknown) => error instanceof HubError && error.status === 403);
    await assert.rejects(() => createInvite({ userId: OWNER, workspaceId: WS, email: "boss@example.com", role: "owner" }), (error: unknown) => error instanceof HubError && error.status === 403);
    const adminInvite = await createInvite({ userId: OWNER, workspaceId: WS, email: "boss@example.com", role: "admin" });
    assert.deepEqual(adminInvite, { ok: true });
    assert.equal(memory.rows("workspace_invites").find((row) => row.email === "boss@example.com")?.role, "admin");

    const invite = memory.rows("workspace_invites").find((row) => row.email === "ada@example.com");
    assert.ok(invite);
    await assert.rejects(
      () => acceptInvite({ inviteId: String(invite?.id), userId: "99999999-9999-4999-8999-999999999999", email: "other@example.com", emailConfirmed: true }),
      (error: unknown) => error instanceof HubError && /different account/.test(error.message),
    );
    assert.equal(memory.rows("workspace_members").some((row) => row.user_id === "99999999-9999-4999-8999-999999999999"), false);

    const joined = await acceptInvite({ inviteId: String(invite?.id), userId: GUEST, email: "Ada@Example.com", emailConfirmed: true });
    assert.equal(joined.workspace_id, WS);
    assert.equal(memory.rows("workspace_members").find((row) => row.user_id === GUEST)?.role, "member");
    await assert.rejects(
      () => acceptInvite({ inviteId: String(invite?.id), userId: GUEST, email: "ada@example.com", emailConfirmed: true }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );

    const pending = memory.rows("workspace_invites").find((row) => row.email === "new.person@example.com");
    if (pending) pending.expires_at = new Date(Date.now() - 1000).toISOString();
    await assert.rejects(
      () => acceptInvite({ inviteId: String(pending?.id), userId: "88888888-8888-4888-8888-888888888888", email: "new.person@example.com", emailConfirmed: true }),
      (error: unknown) => error instanceof HubError && error.status === 410,
    );

    const revoked = await createInvite({ userId: ADMIN, workspaceId: WS, email: "sam@example.com" });
    assert.deepEqual(revoked, { ok: true });
    const sam = memory.rows("workspace_invites").find((row) => row.email === "sam@example.com");
    await revokeInvite(ADMIN, WS, String(sam?.id));
    await assert.rejects(
      () => acceptInvite({ inviteId: String(sam?.id), userId: "77777777-7777-4777-8777-777777777777", email: "sam@example.com", emailConfirmed: true }),
      (error: unknown) => error instanceof HubError && /revoked/.test(error.message),
    );

    for (let index = 0; index < 3; index += 1) await resendInvite({ userId: OWNER, workspaceId: WS, inviteId: String(pending?.id) });
    await assert.rejects(() => resendInvite({ userId: OWNER, workspaceId: WS, inviteId: String(pending?.id) }), (error: unknown) => error instanceof HubError && error.status === 429);
    memory.rows("activity").push(...Array.from({ length: 20 }, () => ({ workspace_id: WS, event: "invite_created", detail: {}, created_at: new Date().toISOString() })));
    await assert.rejects(() => createInvite({ userId: OWNER, workspaceId: WS, email: "late@example.com" }), (error: unknown) => error instanceof HubError && error.status === 429);
    assert.equal(memory.rows("activity").some((row) => row.event === "invite_accepted"), true);
    assert.equal(memory.rows("activity").some((row) => row.event === "invite_failed"), true);
    assert.equal(memory.rows("activity").some((row) => row.event === "invite_revoked"), true);
  } finally {
    setDbForTests(null);
    setInviteDeliveryForTests(null);
  }
});

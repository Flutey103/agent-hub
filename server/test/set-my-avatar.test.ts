import assert from "node:assert/strict";
import { after, test } from "node:test";
import { AVATAR_TASK_TITLE, avatarCacheKey, createAvatarTask, setMyAvatar, type AvatarStore } from "../src/avatar.js";
import { HubError, setDbForTests } from "../src/db.js";
import { runTool, toolByName } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const PNG_B64 = Buffer.from(PNG).toString("base64");
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_WS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const OTHER_AGENT = "44444444-4444-4444-8444-444444444444";

class MapStore implements AvatarStore {
  readonly values = new Map<string, { bytes: Uint8Array; contentType: string; source: string }>();
  async put(key: string, bytes: Uint8Array, contentType: string, source = "fetch") {
    this.values.set(key, { bytes, contentType, source });
  }
  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async delete(key: string) {
    this.values.delete(key);
  }
}

function agent(id: string, workspaceId: string, name: string): Agent {
  return {
    id,
    slug: name.toLowerCase(),
    name,
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: workspaceId,
    created_by: USER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

test("set_my_avatar is in the tool catalogue and rejects a bad payload before storing", async () => {
  const tool = toolByName.get("set_my_avatar");
  assert.ok(tool);
  assert.match(tool.description, /256/);
  assert.match(tool.description, /own avatar/i);
  await assert.rejects(() => runTool(agent(AGENT, WS, "Ada"), "set_my_avatar", { media_type: "image/svg+xml", image_base64: PNG_B64 }), /Invalid input/);
  await assert.rejects(() => runTool(agent(AGENT, WS, "Ada"), "set_my_avatar", { media_type: "image/png" }), /Invalid input/);
});

test("set_my_avatar stores only the calling agent's image and completes its open task", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "member" }, { workspace_id: OTHER_WS, user_id: STRANGER, role: "owner" });
  memory.rows("agents").push({ ...agent(AGENT, WS, "Ada") }, { ...agent(OTHER_AGENT, WS, "Bea") });
  const store = new MapStore();

  const created = await createAvatarTask({ userId: USER, workspaceId: WS, agentId: AGENT });
  assert.equal(created.already_open, false);
  assert.equal(created.title, AVATAR_TASK_TITLE);
  const task = memory.rows("tasks").find((row) => row.id === created.id);
  assert.equal(task?.assignee_agent_id, AGENT);
  assert.equal(task?.status, "queued");
  assert.equal(task?.workspace_id, WS);
  assert.match(String(task?.brief), /set_my_avatar/);
  assert.match(String(task?.brief), /256/);

  const again = await createAvatarTask({ userId: USER, workspaceId: WS, agentId: AGENT });
  assert.equal(again.already_open, true);
  assert.equal(again.id, created.id);
  assert.equal(memory.rows("tasks").length, 1);

  await assert.rejects(
    () => createAvatarTask({ userId: STRANGER, workspaceId: WS, agentId: AGENT }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );
  await assert.rejects(
    () => createAvatarTask({ userId: USER, workspaceId: OTHER_WS, agentId: AGENT }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );

  await assert.rejects(
    () => setMyAvatar(agent(AGENT, WS, "Ada"), { imageBase64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64"), mediaType: "image/png", store }),
    (error: unknown) => error instanceof HubError && /SVG|PNG, JPEG/.test(error.message),
  );
  await assert.rejects(
    () => setMyAvatar(agent(AGENT, WS, "Ada"), { imageBase64: PNG_B64, mediaType: "image/webp", store }),
    (error: unknown) => error instanceof HubError && /do not match/.test(error.message),
  );
  await assert.rejects(
    () => setMyAvatar(agent(AGENT, WS, "Ada"), { imageBase64: "not base64!!!", mediaType: "image/png", store }),
    (error: unknown) => error instanceof HubError && /base64/.test(error.message),
  );

  const saved = await setMyAvatar(agent(AGENT, WS, "Ada"), {
    imageBase64: `data:image/png;base64,${PNG_B64}`,
    mediaType: "image/png",
    store,
    imageBase64Extra: OTHER_AGENT,
  } as never);
  assert.equal(saved.ok, true);
  assert.equal(saved.content_type, "image/png");
  assert.equal(saved.task_completed, true);
  assert.deepEqual(saved.task_ids, [created.id]);
  assert.match(String(memory.rows("agents").find((row) => row.id === AGENT)?.avatar_url), new RegExp(`^/api/agents/${AGENT}/avatar\\?v=[0-9a-f]{8}$`));
  assert.equal(memory.rows("agents").find((row) => row.id === AGENT)?.avatar_source, "upload");
  assert.equal(memory.rows("agents").find((row) => row.id === OTHER_AGENT)?.avatar_url, null);
  assert.equal(store.values.get(avatarCacheKey(AGENT))?.source, "upload");
  assert.equal(store.values.has(avatarCacheKey(OTHER_AGENT)), false);
  assert.equal(memory.rows("tasks").find((row) => row.id === created.id)?.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === created.id)?.completed_by_agent_id, AGENT);
  assert.equal(memory.rows("activity").find((row) => row.task_id === created.id && row.event === "completed")?.agent_id, AGENT);
  assert.match(String(memory.rows("tasks").find((row) => row.id === created.id)?.result_summary), /set_my_avatar/);

  memory.rows("tasks").push({
    id: "55555555-5555-4555-8555-555555555555",
    workspace_id: WS,
    title: AVATAR_TASK_TITLE,
    assignee_agent_id: AGENT,
    status: "claimed",
    claimed_by: OTHER_AGENT,
    brief: "held by someone else",
  });
  const second = await setMyAvatar(agent(AGENT, WS, "Ada"), { imageBase64: PNG_B64, mediaType: "image/png", store });
  assert.equal(second.task_completed, false);
  assert.equal(memory.rows("tasks").find((row) => row.id === "55555555-5555-4555-8555-555555555555")?.status, "claimed");
});

after(() => setDbForTests(null));

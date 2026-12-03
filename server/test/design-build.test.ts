import assert from "node:assert/strict";
import { test } from "node:test";
import { DESIGN_BUILD_LIMITS, designSrcdoc, parseDesignTokenInput, parseGithubRepo, rejectActiveHtml } from "../../shared/design-build.js";
import { HubError, setDbForTests } from "../src/db.js";
import { createDesignBuild, publishDesignBuild, putDesignAsset, putDesignComponent, putDesignTokens, reopenDesignDraft, submitDesignBuild } from "../src/design-build.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { requestHumanChanges } from "../src/task-requests.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

function person(id: string): Agent {
  return {
    id,
    slug: id,
    name: "Claude",
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: [],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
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

test("css tokens are grouped and active html is rejected", () => {
  assert.equal(parseGithubRepo("https://github.com/acme/kit.git").url, "https://github.com/acme/kit");
  assert.throws(() => parseGithubRepo("https://example.com/acme/kit"), /GitHub repo/);
  const tokens = parseDesignTokenInput(":root { --color-brand: #112233; --font-sans: Inter; --space-2: 8px; --radius-md: 8px; --shadow-card: 0 1px 2px #000; --motion-fast: 150ms; --other: 1; }");
  assert.deepEqual(tokens.map((token) => token.group), ["colour", "font", "spacing", "radius", "shadow", "motion", "other"]);
  assert.throws(() => rejectActiveHtml("<button onclick=\"alert(1)\">Hi</button>", "A card"), /static HTML/);
  assert.throws(() => rejectActiveHtml("<script>bad</script>", "A card"), /static HTML/);
  const many = Array.from({ length: DESIGN_BUILD_LIMITS.tokens + 1 }, (_, index) => ({ name: `--t-${index}`, value: "1" }));
  assert.throws(() => parseDesignTokenInput(many), /500 tokens/);
  const doc = designSrcdoc({ html: "<p>Hi</p>", tokenCss: ":root{}", fontCss: "", origins: ["https://files.example"] });
  assert.match(doc, /default-src 'none'/);
  assert.doesNotMatch(doc, /allow-scripts/);
});

test("a build stays a draft until it is approved, and only the holder can write it", async () => {
  const memory = new MemoryDb();
  const stored = new Map<string, Uint8Array>();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    async put(path, bytes) { stored.set(path, bytes); },
    async sign(path) { return `https://files.example/${path}`; },
  });
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", is_active: true });
    memory.rows("design_systems").push({ id: "sys-1", workspace_id: WS, name: "Northwind", slug: "northwind", is_default: true });
    memory.rows("design_system_versions").push({
      id: "ver-pub",
      workspace_id: WS,
      design_system_id: "sys-1",
      version: 1,
      schema_version: 1,
      status: "published",
      payload: { schema_version: 1, colors: { brand: [{ name: "ink", light: "#111111" }], neutral: [], semantic: [] }, typography: { families: [{ name: "sans", family: "Inter" }], scale: [] }, spacing: [], radius: [], shadows: [], breakpoints: [], motion: [], components: [] },
      source: "manual",
    });
    memory.rows("design_system_items").push({ id: "old-colour", workspace_id: WS, version_id: "ver-pub", kind: "tokens", name: "--color-ink", item_group: "colour", data: { name: "--color-ink", value: "#111111", group: "colour" }, sort: 0 });

    const created = await createDesignBuild({
      userId: USER,
      workspaceId: WS,
      agentId: AGENT,
      repoUrl: "https://github.com/acme/kit",
      coverage: ["tokens", "components"],
      systemId: "sys-1",
    });
    assert.equal(created.task.requires_review, true);
    assert.equal(created.task.assignee_agent_id, AGENT);
    assert.equal(created.task.system_kind, "design_system_build");
    assert.match(String(created.task.brief), /put_design_tokens/);
    assert.equal(memory.rows("design_system_items").some((row) => row.version_id === created.version_id && row.name === "--color-ink"), true);

    const task = memory.rows("tasks").find((row) => row.id === created.task.id);
    if (task) {
      task.status = "claimed";
      task.claimed_by = AGENT;
    }
    await assert.rejects(() => putDesignTokens(person(OTHER), { taskId: created.task.id, css: ":root { --color-brand: #abcdef; }" }), (error: unknown) => error instanceof HubError && error.status === 409);
    await putDesignTokens(person(AGENT), { taskId: created.task.id, css: ":root { --color-brand: #abcdef; }" });
    await assert.rejects(() => submitDesignBuild(person(AGENT), created.task.id), /type token/);
    await putDesignTokens(person(AGENT), { taskId: created.task.id, css: ":root { --color-brand: #abcdef; --font-sans: Inter; }" });
    await putDesignComponent(person(AGENT), { taskId: created.task.id, name: "Button", group: "actions", usage: "One primary action.", preview: "<button>Go</button>", props: [], paths: ["src/Button.tsx"] });
    const png = Buffer.from([1, 2, 3, 4]).toString("base64");
    await assert.rejects(() => putDesignAsset(person(AGENT), { taskId: created.task.id, kind: "image", name: "Mark", filename: "mark.png", contentBase64: png, mediaType: "image/png" }), /not a PNG/);
    const svg = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script><rect width=\"10\" height=\"10\"/></svg>").toString("base64");
    await putDesignAsset(person(AGENT), { taskId: created.task.id, kind: "logo", name: "Mark", filename: "mark.svg", contentBase64: svg, mediaType: "image/svg+xml" });
    const storedSvg = new TextDecoder().decode([...stored.values()].at(-1) ?? new Uint8Array());
    assert.equal(storedSvg.includes("<script"), false);

    const submitted = await submitDesignBuild(person(AGENT), created.task.id);
    assert.equal(submitted.status, "in_review");
    assert.equal(memory.rows("design_system_versions").find((row) => row.id === created.version_id)?.status, "in_review");
    assert.equal(memory.rows("tasks").find((row) => row.id === created.task.id)?.status, "in_review");

    await requestHumanChanges(USER, WS, created.task.id, "Use the paper colour.");
    await reopenDesignDraft(WS, created.task.id);
    assert.equal(memory.rows("tasks").find((row) => row.id === created.task.id)?.status, "queued");
    assert.equal(memory.rows("design_system_versions").find((row) => row.id === created.version_id)?.status, "draft");

    const again = memory.rows("tasks").find((row) => row.id === created.task.id);
    if (again) {
      again.status = "claimed";
      again.claimed_by = AGENT;
    }
    await submitDesignBuild(person(AGENT), created.task.id);
    const published = await publishDesignBuild({ userId: USER, workspaceId: WS, taskId: created.task.id, makeDefault: true });
    assert.equal(published.status, "published");
    assert.equal(memory.rows("design_systems").find((row) => row.id === "sys-1")?.is_default, true);
    assert.equal(memory.rows("tasks").find((row) => row.id === created.task.id)?.status, "done");
  } finally {
    setDbForTests(null);
    setLoopStorageForTests(null);
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { designShareBrief } from "../../shared/design-tokens.js";
import { LOGO_MAX_BYTES } from "../../shared/design-logos.js";
import { deleteDesignLogo, getDesignLogo, listDesignLogos, logosForClaim, reorderDesignLogos, saveDesignLogo, updateDesignLogo } from "../src/design-systems.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const SYSTEM = "44444444-4444-4444-8444-444444444444";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function person(): Agent {
  return {
    id: CLAUDE,
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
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

test("logo variants are stored privately and handed to an agent", async () => {
  const memory = new MemoryDb();
  const files = new Map<string, Uint8Array>();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    async put(path, bytes) {
      files.set(path, bytes);
    },
    async sign(path) {
      return `signed:${path}`;
    },
    async get(path) {
      return files.get(path) ?? null;
    },
    async remove(path) {
      files.delete(path);
    },
  });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ ...person() });
  memory.rows("design_systems").push({ id: SYSTEM, workspace_id: WS, name: "Northwind", slug: "northwind", is_default: true, updated_at: new Date().toISOString() });

  await assert.rejects(
    () => saveDesignLogo({ userId: USER, workspaceId: WS, designSystemId: SYSTEM, name: "Broken", filename: "mark.gif", mediaType: "image/gif", contentBase64: Buffer.from("GIF89a").toString("base64") }),
    (error: unknown) => error instanceof HubError && /SVG, PNG, WebP, or JPG/.test(error.message),
  );
  await assert.rejects(
    () => saveDesignLogo({ userId: USER, workspaceId: WS, designSystemId: SYSTEM, name: "Huge", filename: "mark.png", mediaType: "image/png", contentBase64: Buffer.alloc(LOGO_MAX_BYTES + 1).toString("base64") }),
    (error: unknown) => error instanceof HubError && /2 MB or smaller/.test(error.message),
  );
  await assert.rejects(
    () => saveDesignLogo({ userId: STRANGER, workspaceId: WS, designSystemId: SYSTEM, name: "Primary", filename: "mark.png", mediaType: "image/png", contentBase64: PNG }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );

  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32" viewBox="0 0 64 32"><script>alert(1)</script><rect width="64" height="32" fill="#111" onclick="alert(1)"/></svg>`).toString("base64");
  const primary = await saveDesignLogo({
    userId: USER,
    workspaceId: WS,
    designSystemId: SYSTEM,
    name: "Primary",
    description: "Wordmark",
    useInstructions: "Use on white.",
    usage: { min_size: "24px", background: "light", treatment: "colour", forbidden: "Do not stretch." },
    filename: "wordmark.svg",
    mediaType: "image/svg+xml",
    contentBase64: svg,
  });
  assert.equal(primary.is_primary, true);
  assert.equal(primary.width, 64);
  assert.equal(primary.height, 32);
  const stored = [...files.values()][0];
  assert.ok(stored);
  assert.equal(new TextDecoder().decode(stored).includes("<script"), false);
  assert.equal(new TextDecoder().decode(stored).includes("onclick"), false);

  const icon = await saveDesignLogo({
    userId: USER,
    workspaceId: WS,
    designSystemId: SYSTEM,
    name: "Icon",
    filename: "icon.png",
    mediaType: "image/png",
    contentBase64: PNG,
    isPrimary: false,
  });
  assert.equal(icon.is_primary, false);
  assert.equal(icon.width, 1);
  assert.equal(icon.height, 1);

  const listed = await listDesignLogos(person(), null);
  assert.equal(listed.logos.length, 2);
  assert.equal(listed.logos[0].name, "Primary");
  assert.match(listed.logos[0].url, /^signed:/);
  assert.equal(listed.logos[0].use_instructions, "Use on white.");
  assert.equal(listed.logos[0].usage.min_size, "24px");

  const fetched = await getDesignLogo(person(), primary.id);
  assert.equal(fetched.format, "SVG");
  assert.ok(fetched.content_base64);
  assert.equal(Buffer.from(fetched.content_base64, "base64").toString("utf8").includes("script"), false);
  assert.equal(fetched.expires_in_seconds, 15 * 60);

  await updateDesignLogo({ userId: USER, workspaceId: WS, logoId: icon.id, isPrimary: true });
  const swapped = await listDesignLogos(person(), SYSTEM);
  assert.equal(swapped.logos.find((logo) => logo.name === "Icon")?.is_primary, true);
  assert.equal(swapped.logos.find((logo) => logo.name === "Primary")?.is_primary, false);

  await reorderDesignLogos({ userId: USER, workspaceId: WS, designSystemId: SYSTEM, ids: [icon.id, primary.id] });
  const ordered = await listDesignLogos(person(), SYSTEM);
  assert.deepEqual(ordered.logos.map((logo) => logo.name), ["Icon", "Primary"]);

  await updateDesignLogo({ userId: USER, workspaceId: WS, logoId: primary.id, filename: "replaced.png", mediaType: "image/png", contentBase64: PNG });
  const replaced = await getDesignLogo(person(), primary.id);
  assert.equal(replaced.format, "PNG");

  await deleteDesignLogo({ userId: USER, workspaceId: WS, logoId: icon.id });
  const left = await listDesignLogos(person(), SYSTEM);
  assert.equal(left.logos.length, 1);
  assert.equal(left.logos[0].is_primary, true);

  memory.rows("tasks").push(
    { id: "task-design", workspace_id: WS, title: "Design the homepage", brief: "Place the brand logo in the header.", status: "queued", is_human: false, assignee_agent_id: CLAUDE, input_artifact_ids: [] },
    { id: "task-status", workspace_id: WS, title: "Write the weekly status", brief: "Three sentences on what shipped.", status: "queued", is_human: false, assignee_agent_id: CLAUDE, input_artifact_ids: [] },
  );
  const designClaim = (await hub.claimTask(person(), { task_id: "task-design" })) as { design: { logos: { name: string }[]; primary_url: string | null; note: string }; instructions: string };
  assert.equal(designClaim.design.logos.length, 1);
  assert.ok(designClaim.design.primary_url);
  assert.match(designClaim.instructions, /get_design_logo/);
  const plainClaim = (await hub.claimTask(person(), { task_id: "task-status" })) as { design: { logos: unknown[]; primary_url: string | null } };
  assert.equal(plainClaim.design.logos.length, 1);
  assert.equal(plainClaim.design.primary_url, null);

  const share = await logosForClaim(WS, { systemKind: "design_system_share", title: "Share the design system" });
  assert.ok(share.primary_url);
  assert.match(designShareBrief("Claude"), /upload_design_logo/);

  const panel = readFileSync(new URL("../../web/src/components/design-logos.tsx", import.meta.url), "utf8");
  assert.match(panel, /Logos/);
  assert.match(panel, /Light background/);
  assert.match(panel, /Dark background/);
  assert.match(panel, /Delete this logo/);
  assert.match(panel, /LOGO_NAME_SUGGESTIONS/);
});

after(() => {
  setLoopStorageForTests(null);
  setDbForTests(null);
});

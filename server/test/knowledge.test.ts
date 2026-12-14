import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { estimateTokens, resolveKnowledge, type KnowledgeAssociationInput, type KnowledgeVersionInput } from "../../shared/knowledge.js";
import { setDbForTests, HubError } from "../src/db.js";
import { extractMarkdown } from "../src/ingest.js";
import { approveKnowledgeVersion, createKnowledgeForAgent, importFactsToGeneral, knowledgeForClaim, promoteFileToKnowledge, updateKnowledgeForAgent } from "../src/knowledge.js";
import * as hub from "../src/hub.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";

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

function pdfBytes(label: string): Uint8Array {
  const stream = `BT /F1 24 Tf 72 72 Td (${label}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(pdf.length);
    pdf += object;
  }
  const xref = pdf.length;
  pdf += "xref\n0 6\n0000000000 65535 f \n";
  for (let index = 1; index <= 5; index += 1) pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function docxBytes(text: string): Uint8Array {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const files = [
    { name: "[Content_Types].xml", data: new TextEncoder().encode(types) },
    { name: "_rels/.rels", data: new TextEncoder().encode(rels) },
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ];
  const parts: number[] = [];
  const central: number[] = [];
  let offset = 0;
  const u16 = (value: number) => [value & 255, (value >> 8) & 255];
  const u32 = (value: number) => [value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >> 24) & 255];
  for (const file of files) {
    const name = new TextEncoder().encode(file.name);
    const crc = crc32(file.data);
    const local = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(file.data.length), ...u32(file.data.length), ...u16(name.length), ...u16(0), ...name, ...file.data];
    parts.push(...local);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(file.data.length), ...u32(file.data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name);
    offset += local.length;
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(central.length), ...u32(offset), ...u16(0)];
  return Uint8Array.from([...parts, ...central, ...end]);
}

test("markdown, pdf, and docx become text", async () => {
  const markdown = await extractMarkdown(new TextEncoder().encode("# Voice\n\nKeep it short."), "text/markdown");
  assert.match(markdown, /Keep it short/);
  const pdf = await extractMarkdown(pdfBytes("Brand guidelines"), "application/pdf");
  assert.match(pdf, /Brand guidelines/);
  const docx = await extractMarkdown(docxBytes("Brand voice for the team"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.match(docx, /Brand voice/);
  await assert.rejects(() => extractMarkdown(new Uint8Array(10), "image/png"), /PDF, a Word/);
  await assert.rejects(() => extractMarkdown(new Uint8Array(3_000_001), "text/plain"), /3 MB/);
});

test("the closest reference wins, and a full budget moves the rest aside", () => {
  const versions: KnowledgeVersionInput[] = [
    { id: "v1", documentId: "guide", version: 1, markdown: "old", summary: "old", tokenCount: 10, status: "superseded" },
    { id: "v2", documentId: "guide", version: 2, markdown: "new guide", summary: "new", tokenCount: 10, status: "current" },
    { id: "v3", documentId: "policy", version: 1, markdown: "x".repeat(40), summary: "policy", tokenCount: 100, status: "current" },
  ];
  const associations: KnowledgeAssociationInput[] = [
    { documentId: "guide", entityType: "workspace", entityId: "ws", retrievalMode: "always", pinnedVersionId: null },
    { documentId: "guide", entityType: "task", entityId: "task-1", retrievalMode: "on_demand", pinnedVersionId: "v1" },
    { documentId: "policy", entityType: "loop", entityId: "loop-1", retrievalMode: "always", pinnedVersionId: null },
  ];
  const resolved = resolveKnowledge({
    documents: [
      { id: "guide", title: "Guide", currentVersionId: "v2" },
      { id: "policy", title: "Policy", currentVersionId: "v3" },
    ],
    versions,
    associations,
    context: { workspaceId: "ws", loopId: "loop-1", taskId: "task-1" },
    tokenCap: 50,
  });
  assert.equal(resolved.available.find((item) => item.id === "guide")?.version, 1);
  assert.equal(resolved.required.find((item) => item.id === "policy"), undefined);
  assert.match(resolved.available.find((item) => item.id === "policy")?.note ?? "", /budget/);
  assert.equal(estimateTokens("abcd"), 1);
});

test("an assistant proposal waits for approval, and claim_task returns the current copy", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: OTHER, user_id: STRANGER, role: "owner" });
  memory.rows("agents").push({ ...person() });
  const created = await createKnowledgeForAgent(person(), { title: "Voice", markdown: "# Voice\n\nBe plain." });
  assert.equal(created.version, 1);
  const proposed = await updateKnowledgeForAgent(person(), { documentId: created.id, markdown: "# Voice\n\nBe warmer." });
  assert.equal(proposed.status, "pending");
  assert.equal(memory.rows("knowledge_documents")[0]?.current_version_id, memory.rows("knowledge_versions").find((row) => row.version === 1)?.id);
  await assert.rejects(() => approveKnowledgeVersion(STRANGER, WS, String(proposed.id)), (error: unknown) => error instanceof HubError && error.status === 404);
  await approveKnowledgeVersion(USER, WS, String(proposed.id));
  assert.equal(memory.rows("knowledge_versions").find((row) => row.id === proposed.id)?.status, "current");
  assert.equal(memory.rows("activity").some((row) => row.event === "knowledge_version_approved"), true);

  memory.rows("knowledge_associations").push({
    id: "link-1",
    workspace_id: WS,
    document_id: created.id,
    entity_type: "task",
    entity_id: "task-1",
    retrieval_mode: "always",
    pinned_version_id: null,
  });
  memory.rows("tasks").push({
    id: "task-1",
    workspace_id: WS,
    title: "Write the post",
    brief: "Use the voice.",
    status: "queued",
    is_human: false,
    assignee_capability: "editing",
    input_artifact_ids: [],
    output_artifact_ids: [],
    priority: 2,
    loop_run_id: null,
    stage_index: null,
  });
  const claim = (await hub.claimTask(person(), { task_id: "task-1" })) as { knowledge: { required: { title: string; content: string }[]; available: unknown[] } };
  assert.equal(claim.knowledge.required[0]?.title, "Voice");
  assert.match(claim.knowledge.required[0]?.content ?? "", /Be warmer/);
  assert.equal(claim.knowledge.available.length, 0);

  memory.rows("loop_files").push({
    id: "file-1",
    workspace_id: WS,
    name: "notes.md",
    content_type: "text/markdown",
    text_preview: "# Notes\n\nFrom the run.",
    storage_path: "ws/file-1",
  });
  const promoted = await promoteFileToKnowledge({ userId: USER, workspaceId: WS, fileId: "file-1", title: "Run notes" });
  assert.equal(memory.rows("knowledge_documents").find((row) => row.id === promoted.id)?.created_by_user, USER);
  await assert.rejects(() => promoteFileToKnowledge({ userId: STRANGER, workspaceId: WS, fileId: "file-1" }), (error: unknown) => error instanceof HubError && error.status === 404);
  const visible = await knowledgeForClaim({ workspaceId: OTHER, taskId: "task-1" });
  assert.equal(visible.required.length, 0);
});

test("the activity page is not in the navigation", () => {
  const shell = readFileSync(new URL("../../web/src/components/app-shell.tsx", import.meta.url), "utf8");
  const palette = readFileSync(new URL("../../web/src/components/command-palette.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../../web/src/App.tsx", import.meta.url), "utf8");
  assert.equal(shell.includes('label: "Activity"'), false);
  assert.equal(palette.includes('["Activity"'), false);
  assert.match(app, /path="activity" element={<ActivityRedirect/);
  assert.match(app, /Navigate to=\{paths\.home\}/);
  assert.equal(app.includes("ActivityPage"), false);
});

test("the knowledge page offers add document and does not show older notes", () => {
  const source = readFileSync(new URL("../../web/src/pages/Knowledge.tsx", import.meta.url), "utf8");
  assert.match(source, /Add document/);
  assert.match(source, /Upload a file/);
  assert.match(source, /Write Markdown/);
  assert.match(source, /\/knowledge\/upload/);
  assert.match(source, /\/knowledge`/);
  assert.equal(source.includes("Older notes"), false);
  assert.equal(source.includes("function DocumentsScreen"), false);
  assert.equal(source.includes("from(\"artifacts\")"), false);
  assert.equal(source.includes('label: "Facts"'), false);
  assert.match(source, /General/);
  const general = readFileSync(new URL("../../web/src/components/general-sections.tsx", import.meta.url), "utf8");
  const templates = readFileSync(new URL("../../shared/knowledge.ts", import.meta.url), "utf8");
  assert.match(general, /GENERAL_TEMPLATES/);
  assert.match(templates, /Company information/);
  assert.match(templates, /Instructions for agents/);
  assert.match(general, /Move recorded facts into General/);
  assert.match(general, /Delete this section/);
});

test("facts are copied into General and record_fact still stores a fact", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ ...person() });
  memory.rows("facts").push({ id: "fact-1", workspace_id: WS, statement: "Northwind publishes on Monday", source_url: null, created_at: "2026-11-01T00:00:00.000Z" });
  const copied = await importFactsToGeneral(USER, WS);
  assert.equal(copied.created, true);
  assert.equal(memory.rows("facts").length, 1);
  assert.match(String(memory.rows("knowledge_versions").find((row) => String(row.markdown).includes("Monday"))?.markdown), /Monday/);
  const again = await importFactsToGeneral(USER, WS);
  assert.equal(again.created, false);
  await assert.rejects(() => importFactsToGeneral(STRANGER, WS), (error: unknown) => error instanceof HubError && error.status === 404);

  const recorded = await hub.recordFact(person(), { statement: "Ship on Mondays" });
  assert.equal(typeof recorded.id, "string");
  assert.match(String(memory.rows("knowledge_versions").at(-1)?.markdown), /Ship on Mondays/);
  memory.rows("tasks").push({
    id: "task-general",
    workspace_id: WS,
    title: "Write",
    brief: "Use general.",
    status: "queued",
    is_human: false,
    assignee_capability: "editing",
    input_artifact_ids: [],
    output_artifact_ids: [],
    priority: 2,
    loop_run_id: null,
    stage_index: null,
  });
  const claim = (await hub.claimTask(person(), { task_id: "task-general" })) as { knowledge: { required: { title: string; content: string }[] } };
  assert.equal(claim.knowledge.required.some((item) => item.title === "Recorded facts" && item.content.includes("Ship on Mondays")), true);
});

after(() => setDbForTests(null));

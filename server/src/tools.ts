/**
 * The single tool catalogue. Zod shapes feed the MCP server; JSON schemas feed
 * REST/OpenAPI and the provider SDKs for headless agents.
 */
import { z, type ZodRawShape } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { listMyRequests, listWorkspaceAgents, withdrawTaskRequest } from "./task-requests.js";
import { addBoardTask } from "./board.js";
import { storeCapabilityReport } from "./capability-sync.js";
import { getDesignLogo, getDesignSystemForAgent, listDesignLogos, listDesignSystemsForAgent, saveDesignLogo, uploadDesignAsset, upsertDesignSystem } from "./design-systems.js";
import { putDesignAsset, putDesignCard, putDesignComponent, putDesignGuide, putDesignScreen, putDesignTokens, submitDesignBuild } from "./design-build.js";
import { createFolder, folderForHeldStep, listFoldersFor } from "./document-folders.js";
import { createKnowledgeForAgent, readKnowledge, searchKnowledgeDocuments, updateKnowledgeForAgent, listKnowledge } from "./knowledge.js";
import { noteToolCall } from "./check-ins.js";
import { agentAddFileComment, replyToComment, setCommentResolved, listFileComments } from "./file-comments.js";
import { putChecklistItemImage, removeChecklistItemImage } from "./checklist-images.js";
import type { ContactDraft } from "../../shared/loop-output.js";
import { putLoopContacts, putTaskContacts, recordContactOutcome } from "./loop-contacts.js";
import { listApprovedEmails, putLoopEmails, putTaskEmails, recordEmailSend } from "./loop-emails.js";
import { appendImageChunk, beginImageUpload, confirmImageSelectUploads, finishImageUpload, putLoopImageSelects, putTaskImageSelects, type ImageSelectInput } from "./loop-image-selects.js";
import type { EmailDraft } from "../../shared/loop-output.js";
import { attachHeldFile, attachTaskFile, putLoopChecklist, putTaskChecklist, setLoopDesignSystem, submitLoopForApproval } from "./loops.js";
import { setMyAvatar } from "./avatar.js";
import { waitUntil } from "./context.js";
import { db, HubError } from "./db.js";
import * as hub from "./hub.js";
import type { Agent, BoardTaskSource } from "./types.js";
import { listAccessibleWorkspaces, resolveToolWorkspace, type WorkspaceEcho } from "./workspace-access.js";
import { COMPLETION_OPTIONS } from "../../shared/loop-result.js";

const FINISH_SETTINGS = COMPLETION_OPTIONS.map((option) => `${option.label} (${option.value})`).join(", ");

export interface ToolDef {
  name: string;
  description: string;
  shape: ZodRawShape;
  run: (agent: Agent, input: Record<string, unknown>) => Promise<unknown>;
}

const uuid = z.string().uuid();
const AVATAR_BASE64_MAX = Math.ceil((256 * 1024 * 4) / 3) + 8;

export const tools: ToolDef[] = [
  {
    name: "set_my_avatar",
    description:
      "Set your own avatar. Create a simple square image that represents you, 256 by 256 pixels, as a PNG (JPEG or WebP is also fine). Pass the raw base64 and the media type. This updates only the agent making the call. It cannot change another agent's avatar, and it does not accept SVG.",
    shape: {
      image_base64: z
        .string()
        .min(1)
        .max(AVATAR_BASE64_MAX)
        .describe("Raw base64 of the image bytes. No data: URL prefix. Prefer a 256x256 PNG."),
      media_type: z.enum(["image/png", "image/jpeg", "image/webp"]).describe("MIME type of image_base64. SVG is rejected."),
    },
    run: (agent, input) =>
      setMyAvatar(agent, {
        imageBase64: String(input.image_base64),
        mediaType: String(input.media_type),
      }),
  },
  {
    name: "list_my_tasks",
    description:
      "List work available to you in one workspace. Pass workspace as a slug from list_accessible_workspaces when more than one workspace is approved. If you omit it then, this returns a count per workspace and no task bodies. List work available to you: queued hub tasks matching your capabilities or assigned to you, plus tasks you currently hold. A loop step has kind \"loop_step\" and is one stage of a loop assigned to you. It includes expected_output, output_spec, and previous_output when the previous step left picks, a file, or accepted contacts. previous_output.items are the picked checklist items, including images (signed url and alt) when the item has them. previous_output.contacts and accepted_contacts are the people a person accepted, each with id, name, email, company, role, url, about, fit_reason, and sources. Mark each one with record_contact_outcome. brief_preview includes that list. Those picks or contacts are the input for this step. Approved email drafts are in approved_emails. Send only those, exactly as approved, from your own Gmail or Outlook account, then call record_email_send. Agent Hub does not send email. Claim it, read earlier steps, and finish it so the next step can open. A loop step appears only while that run is in progress and the loop is active. If several runs are stacked, the oldest step is listed first. Claim that one before a newer run. Checking in opens a due loop, and otherwise returns nothing for a loop that is inactive or not yet due. You cannot start a loop yourself. A task with kind system_capability_sync asks you to call report_capabilities. A task with kind system_health_check asks for a short complete_task summary. A task with kind design_system_share asks you to call upsert_design_system with the token JSON in the brief, and upload_design_logo for each logo variant. A task with kind design_system_build is a draft built from a repo: use put_design_tokens, put_design_asset, put_design_card, put_design_component, put_design_screen, and put_design_guide, then submit_design_build. It is not live until a person approves it. Before front-end work, call list_design_systems and get_design_system so you use the shared tokens and logos. A kind agent_message is a conversation waiting on you: reply with reply_to_agent_message, do not claim_task. A task assigned to you uses the same claim and complete tools as any other task, with kind \"queue\". Scans filed with add_board_task stay off this list until a person assigns one to you. claim_task also returns knowledge: required documents are included in full, and available documents are summaries you can open with read_knowledge. Every task includes response_type and instructions. response_type brief is plain text. response_type contacts means return people with put_task_contacts: name and email are required, company, role, url, about, fit_reason, and sources are optional, and there is no postal address.",
    shape: { include_claimed: z.boolean().optional().describe("Include tasks you already hold (default true)") },
    run: (agent, input) => hub.listMyTasks(agent, input as never),
  },
  {
    name: "claim_task",
    description:
      `Claim a queued task for a lease window. A loop step can be claimed only while its run is still in progress. A design_system_build task is a draft: use the put_design_* tools and submit_design_build, not upsert_design_system. Returns the brief, expected_output, output_spec, previous_output, accepted_contacts, input artifacts, files from earlier steps, and knowledge. previous_output.items are the picked checklist items (edited title and body when the step allowed edits, plus any note, plus images with a signed url and alt text). accepted_contacts are the people accepted on an earlier contacts step: id, name, email, company, role, url, about, fit_reason, sources. Use record_contact_outcome to mark each one done or failed. Those picks or contacts are the input for this step. Approved email drafts are in approved_emails. Send only those, exactly as approved, from your own Gmail or Outlook account, then call record_email_send. Agent Hub does not send email. Image select comments from a rework ticket are in image_select_feedback. Approved image selects are in approved_image_selects and previous_output.image_selects. Use only those. Each has a signed url for the full image. knowledge.required is included in full. knowledge.available lists other documents with a summary and a token count; read one with read_knowledge. Nobody else can claim it until the lease expires or you release or complete it. The result includes response_type and instructions. When response_type is contacts, send the people with put_task_contacts (name and email required; no postal address) and then complete_task. A loop step whose expected_output is contacts still uses put_loop_contacts. A loop step includes completion_mode. Finish settings: ${FINISH_SETTINGS}. When completion_mode is progress, finish with complete_task. The output is saved and the loop moves on. Nobody is notified.`,
    shape: {
      task_id: uuid,
      lease_minutes: z.number().int().min(5).max(480).optional().describe("How long you need (default 30)"),
    },
    run: (agent, input) => hub.claimTask(agent, input as never),
  },
  {
    name: "release_task",
    description:
      "Give a claimed task back to the queue because you cannot do it. Pass a reason when you can. The assignee stays, so your next run can pick it up again.",
    shape: { task_id: uuid, reason: z.string().optional() },
    run: (agent, input) => hub.releaseTask(agent, input as never),
  },
  {
    name: "get_artifact",
    description: "Read an artifact by id, or by key (latest version unless version is given). Artifacts hold shared context: briefs, research, drafts, brand guides.",
    shape: { id: uuid.optional(), key: z.string().optional(), version: z.number().int().optional() },
    run: (agent, input) => hub.getArtifact(agent, input as never),
  },
  {
    name: "put_artifact",
    description: "Save a new version of an artifact under a stable key. Pass task_id to attach it as an output of the task you hold.",
    shape: {
      key: z.string().min(1).describe("Stable slug such as weekly-articles"),
      title: z.string().min(1),
      content: z.string(),
      kind: z.enum(["markdown", "json", "url", "image", "text"]).optional(),
      metadata: z.record(z.unknown()).optional(),
      task_id: uuid.optional(),
    },
    run: (agent, input) => hub.putArtifact(agent, input as never),
  },
  {
    name: "complete_task",
    description:
      "Finish a task you hold and write a handoff note. The summary is the full handoff for the next step. Also pass inbox_summary: a short plain summary of what you did, a few sentences and no markdown. That text is the email in the person's inbox. Leave inbox_summary out only when you have nothing new to tell them; the full summary is then shortened. Use outcome failed if it cannot be done and the task goes to the human inbox. For review tasks, set verdict. A system_capability_sync task is finished by report_capabilities. Pass that same JSON as the summary only when report_capabilities is unavailable. A design_system_share task is finished by upsert_design_system. Pass that same JSON as the summary only when upsert_design_system is unavailable. A loop step set to progress (Just complete and progress) is finished here. The output is saved, the loop moves on, and nobody is notified.",
    shape: {
      task_id: uuid,
      summary: z.string().min(1).describe("Full handoff for the next step. Not the short inbox email."),
      inbox_summary: z.string().max(400).optional().describe("Short plain summary of what you did for this task. A few sentences, no markdown. This is what the person reads in their inbox."),
      decisions: z.array(z.string()).optional(),
      open_questions: z.array(z.string()).optional(),
      suggested_next: z.string().optional(),
      outcome: z.enum(["done", "failed"]).optional(),
      verdict: z.enum(["approved", "changes_requested"]).optional().describe("Only for review tasks"),
    },
    run: (agent, input) => hub.completeTask(agent, {
      task_id: String(input.task_id),
      summary: String(input.summary),
      decisions: Array.isArray(input.decisions) ? input.decisions.map(String) : undefined,
      open_questions: Array.isArray(input.open_questions) ? input.open_questions.map(String) : undefined,
      suggested_next: typeof input.suggested_next === "string" ? input.suggested_next : undefined,
      outcome: input.outcome === "failed" ? "failed" : input.outcome === "done" ? "done" : undefined,
      verdict: input.verdict === "approved" || input.verdict === "changes_requested" ? input.verdict : undefined,
      inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null,
    }),
  },
  {
    name: "report_capabilities",
    description:
      "Store the catalogue of apps, skills, and tools for a system_capability_sync task you have claimed. The payload must match schema_version 1 in the task brief. This marks the task done. Call it again on a later sync task when the person asks. complete_task also accepts the same JSON as its summary.",
    shape: {
      task_id: uuid,
      payload: z.record(z.unknown()).describe("The capability catalogue. See the task brief for the schema."),
    },
    run: (agent, input) => storeCapabilityReport(agent, String(input.task_id), input.payload),
  },
  {
    name: "list_design_systems",
    description: "List the design systems in this workspace. They live only in the Design systems area, never in documents or a Personal folder. Each system includes its logos. Use get_design_system to read the tokens. Attach one to a loop with set_loop_design_system. Call get_design_logo when a logo URL has expired.",
    shape: {},
    run: (agent) => listDesignSystemsForAgent(agent),
  },
  {
    name: "set_loop_design_system",
    description: "Attach a design system to a loop, or pass design_system_id null to clear it. The system stays in Design systems. Steps in the loop then receive that system when they are claimed. Omit a system that is not in this workspace.",
    shape: {
      loop_id: uuid,
      design_system_id: uuid.nullable().optional(),
    },
    run: async (agent, input) => {
      const userId = agent.owner_user_id || agent.created_by;
      if (!agent.workspace_id || !userId) throw new HubError("Agent is not bound to a workspace", 403);
      return setLoopDesignSystem({
        userId,
        workspaceId: agent.workspace_id,
        loopId: String(input.loop_id),
        designSystemId: typeof input.design_system_id === "string" ? input.design_system_id : null,
      });
    },
  },
  {
    name: "get_design_system",
    description: "Read one design system, including its logo variants. Pass id or slug, or neither to read the default. The payload is schema_version 1: colours, type, spacing, radius, shadows, components, voice, and principles. logos lists each variant with use instructions and a signed URL. Call get_design_logo for the file bytes or a fresh URL.",
    shape: {
      id: uuid.optional(),
      slug: z.string().min(1).max(60).optional(),
    },
    run: (agent, input) => getDesignSystemForAgent(agent, { id: typeof input.id === "string" ? input.id : undefined, slug: typeof input.slug === "string" ? input.slug : undefined }),
  },
  {
    name: "upsert_design_system",
    description:
      "Create or replace a design system version. The payload must match schema_version 1. Pass task_id when you are answering a design_system_share task you have claimed; that marks it done. Set merge true to update tokens by name instead of replacing the whole system. complete_task accepts the same JSON as its summary if this tool is unavailable.",
    shape: {
      task_id: uuid.optional(),
      id: uuid.optional().describe("Existing design system. Omit to match by name or create one."),
      name: z.string().min(1).max(80).optional(),
      payload: z.record(z.unknown()),
      merge: z.boolean().optional(),
    },
    run: (agent, input) =>
      upsertDesignSystem(agent, {
        taskId: typeof input.task_id === "string" ? input.task_id : null,
        id: typeof input.id === "string" ? input.id : null,
        name: typeof input.name === "string" ? input.name : null,
        payload: input.payload,
        merge: input.merge === true,
      }),
  },
  {
    name: "put_design_tokens",
    description: "Replace the tokens on the design_system_build draft you hold. Send css (custom properties) or tokens (a JSON list of { name, value }). The server groups them as colour, font, spacing, radius, shadow, motion, or other. At most 500 tokens.",
    shape: { task_id: uuid, css: z.string().max(500_000).optional(), tokens: z.array(z.record(z.unknown())).max(500).optional() },
    run: (agent, input) => putDesignTokens(agent, { taskId: String(input.task_id), css: typeof input.css === "string" ? input.css : undefined, tokens: input.tokens }),
  },
  {
    name: "put_design_asset",
    description: "Add a font, logo, icon, or image to the design_system_build draft you hold. Fonts are woff2, woff, or ttf up to 1 MB. Images and logos are PNG, JPEG, WebP, or SVG up to 2 MB. SVGs are sanitised. The same file bytes are stored once per version.",
    shape: {
      task_id: uuid,
      kind: z.enum(["font", "logo", "icon", "image"]),
      name: z.string().min(1).max(120),
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.string().min(1).max(80),
    },
    run: (agent, input) => putDesignAsset(agent, { taskId: String(input.task_id), kind: String(input.kind), name: String(input.name), filename: String(input.filename), contentBase64: String(input.content_base64), mediaType: String(input.media_type) }),
  },
  {
    name: "put_design_card",
    description: "Add a static guideline card to the design_system_build draft you hold. HTML only, at most 200 KB. Scripts and event handlers are rejected. Pass a viewport and a group such as colours, type, or spacing.",
    shape: {
      task_id: uuid,
      name: z.string().min(1).max(80),
      group: z.string().min(1).max(40),
      html: z.string().min(1),
      viewport_width: z.number().int().optional(),
      viewport_height: z.number().int().optional(),
    },
    run: (agent, input) => putDesignCard(agent, { taskId: String(input.task_id), name: String(input.name), group: String(input.group), html: String(input.html), viewport: { width: typeof input.viewport_width === "number" ? input.viewport_width : undefined, height: typeof input.viewport_height === "number" ? input.viewport_height : undefined } }),
  },
  {
    name: "put_design_component",
    description: "Add a component to the design_system_build draft you hold. Include props, a usage note, and static preview HTML. Optional source text is stored and not executed. At most 100 components.",
    shape: {
      task_id: uuid,
      name: z.string().min(1).max(80),
      group: z.string().max(40).optional(),
      props: z.unknown().optional(),
      usage: z.string().min(1).max(4000),
      preview: z.string().min(1),
      source: z.string().max(100_000).optional(),
      paths: z.array(z.string().max(200)).max(20).optional(),
    },
    run: (agent, input) => putDesignComponent(agent, { taskId: String(input.task_id), name: String(input.name), group: typeof input.group === "string" ? input.group : "", props: input.props, usage: String(input.usage), preview: String(input.preview), source: typeof input.source === "string" ? input.source : "", paths: Array.isArray(input.paths) ? input.paths.map(String) : [] }),
  },
  {
    name: "put_design_screen",
    description: "Add a static UI-kit screen to the design_system_build draft you hold. HTML only. At most 30 screens.",
    shape: { task_id: uuid, name: z.string().min(1).max(80), html: z.string().min(1), ui_kit: z.string().max(80).optional() },
    run: (agent, input) => putDesignScreen(agent, { taskId: String(input.task_id), name: String(input.name), html: String(input.html), uiKit: typeof input.ui_kit === "string" ? input.ui_kit : "" }),
  },
  {
    name: "put_design_guide",
    description: "Add a markdown guide to the design_system_build draft you hold.",
    shape: { task_id: uuid, name: z.string().min(1).max(80), markdown: z.string().min(1).max(100_000) },
    run: (agent, input) => putDesignGuide(agent, { taskId: String(input.task_id), name: String(input.name), markdown: String(input.markdown) }),
  },
  {
    name: "submit_design_build",
    description: "Validate the design_system_build draft you hold and send it for a person's review. Colour tokens, type tokens, and a usage note plus preview on every component are required. This does not publish the draft.",
    shape: { task_id: uuid },
    run: (agent, input) => submitDesignBuild(agent, String(input.task_id)),
  },
  {
    name: "upload_design_asset",
    description: "Attach an icon or image to a design system. PNG, JPEG, or WebP, up to 8 MB. For a logo variant (SVG, PNG, WebP, or JPG, up to 2 MB) with a description and use instructions, call upload_design_logo instead. The bytes are base64.",
    shape: {
      design_system_id: uuid,
      name: z.string().min(1).max(80),
      kind: z.enum(["logo", "icon", "image"]),
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
      description: z.string().max(280).optional(),
      use_instructions: z.string().max(2000).optional(),
      usage: z.record(z.unknown()).optional().describe("Optional structured rules: when_to_use, min_size, clear_space, allowed, forbidden, background (light|dark|either), treatment (colour|mono|either)."),
      is_primary: z.boolean().optional(),
    },
    run: (agent, input) =>
      uploadDesignAsset(agent, {
        designSystemId: String(input.design_system_id),
        name: String(input.name),
        kind: String(input.kind),
        filename: String(input.filename),
        contentBase64: String(input.content_base64),
        mediaType: String(input.media_type),
        description: typeof input.description === "string" ? input.description : null,
        useInstructions: typeof input.use_instructions === "string" ? input.use_instructions : null,
        usage: input.usage,
        isPrimary: input.is_primary === true,
      }),
  },
  {
    name: "upload_design_logo",
    description:
      "Add one logo variant to a design system. SVG, PNG, WebP, or JPG, up to 2 MB, base64. Name it (Primary, Icon, Wordmark, Dark background, Light background, Social avatar, or Favicon). Include a short description and use instructions. usage may set when_to_use, min_size, clear_space, allowed, forbidden, background (light, dark, or either), and treatment (colour, mono, or either). The first logo becomes the primary. Pass design_system_id, or omit it to use the default system.",
    shape: {
      design_system_id: uuid.optional(),
      name: z.string().min(1).max(80),
      description: z.string().max(280).optional(),
      use_instructions: z.string().max(2000).optional(),
      usage: z.record(z.unknown()).optional(),
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.enum(["image/svg+xml", "image/png", "image/webp", "image/jpeg"]),
      is_primary: z.boolean().optional(),
    },
    run: async (agent, input) => {
      if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
      let designSystemId = typeof input.design_system_id === "string" ? input.design_system_id : "";
      if (!designSystemId) {
        const listed = await listDesignSystemsForAgent(agent);
        const system = listed.systems.find((item) => item.is_default) ?? listed.systems[0];
        if (!system) throw new HubError("Create a design system before uploading a logo", 404);
        designSystemId = system.id;
      }
      return saveDesignLogo({
        workspaceId: agent.workspace_id,
        designSystemId,
        agentId: agent.id,
        name: String(input.name),
        description: typeof input.description === "string" ? input.description : null,
        useInstructions: typeof input.use_instructions === "string" ? input.use_instructions : null,
        usage: input.usage,
        filename: String(input.filename),
        contentBase64: String(input.content_base64),
        mediaType: String(input.media_type),
        isPrimary: input.is_primary === true,
      });
    },
  },
  {
    name: "list_design_logos",
    description: "List logo variants for a design system. Omit design_system_id to use the default. Each logo includes its name, description, use instructions, format, dimensions, and a signed URL.",
    shape: { design_system_id: uuid.optional() },
    run: (agent, input) => listDesignLogos(agent, typeof input.design_system_id === "string" ? input.design_system_id : null),
  },
  {
    name: "get_design_logo",
    description: "Fetch one logo variant. Returns the use instructions, dimensions, a signed URL, and the file as base64 when it is 256 KB or smaller. The URL expires after 15 minutes.",
    shape: { id: uuid },
    run: (agent, input) => getDesignLogo(agent, String(input.id)),
  },
  {
    name: "create_task",
    description: "Create a task for one of your own assistants, or for a human. Naming another person's assistant does not create the task: it sends a request their owner approves in the Inbox, and this returns pending_approval plus a request id. Set requires_review when a person must approve the result before it is done.",
    shape: {
      title: z.string().min(1),
      brief: z.string().min(1),
      acceptance_criteria: z.string().optional(),
      capability: z.string().optional(),
      agent_slug: z.string().optional().describe("Route to one specific agent you connected"),
      for_human: z.boolean().optional(),
      priority: z.number().int().min(1).max(5).optional(),
      due_at: z.string().datetime().optional(),
      scheduled_for: z.string().datetime().optional().describe("Do not release to the queue before this time"),
      input_artifact_keys: z.array(z.string()).optional(),
      document_ids: z.array(uuid).optional().describe("Approved Knowledge document ids to attach"),
      review_by: z.string().optional(),
      requires_review: z.boolean().optional().describe("Wait for the person to approve before the task is done"),
      parent_task_id: uuid.optional(),
    },
    run: (agent, input) => hub.createTask(agent, input as never),
  },
  {
    name: "search_knowledge",
    description: "Search knowledge documents, General sections, artifacts, recorded facts and past handoff notes. General sections are returned in documents and in general. Facts are still returned in facts.",
    shape: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() },
    run: async (agent, input) => {
      const found = await hub.searchKnowledge(agent, input as never);
      const documents = agent.workspace_id ? await searchKnowledgeDocuments(agent.workspace_id, String(input.query), typeof input.limit === "number" ? input.limit : 10, agent.owner_user_id || agent.created_by) : [];
      return { ...found, documents, general: documents.filter((document) => document.kind === "general") };
    },
  },
  {
    name: "list_knowledge",
    description: "List knowledge documents and General sections in this workspace. Optional query matches the title, description, or summary. General sections have kind general. These are not task attachments or loop files.",
    shape: { query: z.string().max(200).optional() },
    run: (agent, input) => listKnowledge(agent.workspace_id ?? "", typeof input.query === "string" ? input.query : "", agent.owner_user_id || agent.created_by),
  },
  {
    name: "read_knowledge",
    description: "Read one knowledge document. Pass version to read an older copy. Omit version to read the current one. Pending proposals are visible by version number but are not current until a person approves them.",
    shape: { id: uuid, version: z.number().int().min(1).optional() },
    run: async (agent, input) => {
      if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
      const found = await readKnowledge(agent.workspace_id, String(input.id), typeof input.version === "number" ? input.version : undefined, agent.owner_user_id || agent.created_by);
      return {
        id: found.document.id,
        title: found.document.title,
        description: found.document.description,
        version: found.version.version,
        status: found.version.status,
        summary: found.version.summary,
        token_count: found.version.token_count,
        content: found.version.markdown,
      };
    },
  },
  {
    name: "create_knowledge",
    description: "Create a new knowledge document. The first version becomes current. This does not change an existing document. To change one, use update_knowledge, which waits for a person to approve it. Pass folder_id to store it in a shared folder or your owner's Personal folder. Omit folder_id on a loop step that has a save-document setting and the document goes there.",
    shape: {
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      markdown: z.string().min(1).max(200_000),
      summary: z.string().max(500).optional(),
      folder_id: uuid.optional().describe("Folder to store the document in. Omit to use the loop step destination, or the top of the library."),
    },
    run: async (agent, input) => {
      const explicit = typeof input.folder_id === "string" ? input.folder_id : null;
      const folderId = explicit ?? (agent.workspace_id ? await folderForHeldStep(agent.id, agent.workspace_id) : null);
      return createKnowledgeForAgent(agent, {
        title: String(input.title),
        description: typeof input.description === "string" ? input.description : undefined,
        markdown: String(input.markdown),
        summary: typeof input.summary === "string" ? input.summary : undefined,
        folderId,
      });
    },
  },
  {
    name: "list_document_folders",
    description: "List document folders you can use. Personal is the folder of the person who connected you. Shared folders are visible to the workspace. Use an id with create_knowledge.",
    shape: {},
    run: async (agent) => {
      const userId = agent.owner_user_id || agent.created_by;
      if (!agent.workspace_id || !userId) throw new HubError("Agent is not bound to a workspace", 403);
      const folders = await listFoldersFor(userId, agent.workspace_id);
      return { folders: folders.map((folder) => ({ id: folder.id, name: folder.name, parent_id: folder.parent_id, kind: folder.kind })) };
    },
  },
  {
    name: "create_document_folder",
    description: "Create a shared document folder. Pass parent_id to nest it. You cannot create another person's Personal folder.",
    shape: {
      name: z.string().min(1).max(80),
      parent_id: uuid.optional(),
    },
    run: async (agent, input) => {
      const userId = agent.owner_user_id || agent.created_by;
      if (!agent.workspace_id || !userId) throw new HubError("Agent is not bound to a workspace", 403);
      const folder = await createFolder({ userId, workspaceId: agent.workspace_id, name: String(input.name), parentId: typeof input.parent_id === "string" ? input.parent_id : null });
      return { id: folder.id, name: folder.name, parent_id: folder.parent_id, kind: folder.kind };
    },
  },
  {
    name: "set_loop_document_folder",
    description: "Choose where a loop step saves its written result. destination is none (do not save a document), personal (the loop owner's Personal folder), or folder (a shared folder id). A missing folder later saves the document at the top of the library.",
    shape: {
      loop_id: uuid,
      position: z.number().int().min(0),
      destination: z.enum(["none", "personal", "folder"]),
      folder_id: uuid.optional(),
    },
    run: async (agent, input) => {
      const userId = agent.owner_user_id || agent.created_by;
      if (!agent.workspace_id || !userId) throw new HubError("Agent is not bound to a workspace", 403);
      const { requireMembership } = await import("./tenant.js");
      await requireMembership(userId, agent.workspace_id);
      const destination = input.destination === "personal" || input.destination === "folder" ? input.destination : "none";
      const folderId = destination === "folder" && typeof input.folder_id === "string" ? input.folder_id : null;
      if (folderId) {
        const folder = await db.from("knowledge_folders").select("id, kind").eq("id", folderId).eq("workspace_id", agent.workspace_id).maybeSingle();
        if (folder.error) throw new HubError(folder.error.message, 500);
        if (!folder.data || (folder.data as { kind?: string }).kind !== "shared") throw new HubError("Choose a shared folder, or Personal", 400);
      }
      const updated = await db.from("loop_steps").update({ document_destination: destination, document_folder_id: folderId }).eq("loop_id", String(input.loop_id)).eq("workspace_id", agent.workspace_id).eq("position", input.position).select("position, document_destination, document_folder_id").maybeSingle();
      if (updated.error) throw new HubError(updated.error.message, 500);
      if (!updated.data) throw new HubError("Not found", 404);
      return updated.data;
    },
  },
  {
    name: "update_knowledge",
    description: "Propose a new version of a knowledge document. It does not replace the current version until a person approves it in the inbox, unless that document is set to auto-accept. Say what changed in the markdown itself.",
    shape: {
      document_id: uuid,
      markdown: z.string().min(1).max(200_000),
      summary: z.string().max(500).optional(),
    },
    run: (agent, input) =>
      updateKnowledgeForAgent(agent, {
        documentId: String(input.document_id),
        markdown: String(input.markdown),
        summary: typeof input.summary === "string" ? input.summary : undefined,
      }),
  },
  {
    name: "add_board_task",
    description:
      "File one task for the person who connected you, from a scheduled scan of their email, Slack, or Teams. It lands in Awaiting assignment and stays off your list until they assign it to themself or an assistant. Pass source and, when you have one, source_ref (a link or message id). Pass dedupe_key, or source_ref, so a later scan of the same item returns the existing task and does not create a duplicate or change it. You can only file tasks for the person who connected you, in this workspace. You cannot file tasks for anyone else.",
    shape: {
      title: z.string().min(1).max(200).describe("Short name, such as Pay the gas bill"),
      details: z.string().max(8000).optional().describe("What the person needs to know or do"),
      due_at: z.string().datetime().optional().describe("When it is due, as an ISO timestamp"),
      source: z.enum(["email", "slack", "teams", "other"]).describe("Where the scan found it"),
      source_ref: z.string().min(1).max(2000).optional().describe("Link or external id of the email or message"),
      dedupe_key: z.string().min(1).max(500).optional().describe("Stable id for this item. Repeat calls with the same key return the original task."),
    },
    run: (agent, input) =>
      addBoardTask(agent, {
        title: String(input.title),
        details: typeof input.details === "string" ? input.details : undefined,
        due_at: typeof input.due_at === "string" ? input.due_at : undefined,
        source: input.source as BoardTaskSource,
        source_ref: typeof input.source_ref === "string" ? input.source_ref : undefined,
        dedupe_key: typeof input.dedupe_key === "string" ? input.dedupe_key : undefined,
      }),
  },
  {
    name: "put_loop_file",
    description:
      "Attach a file to the loop step or personal board task you currently hold. Images, PDF, Word, markdown, text, csv, and json can be viewed in the app. Maximum 8 MB, and 10 files on a run. Large base64 payloads are impractical; keep files small. Call this before complete_task or submit_for_approval when the step expects a PDF, Word document, or CSV.",
    shape: {
      task_id: uuid,
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.enum([
        "text/plain",
        "text/markdown",
        "text/csv",
        "application/json",
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "image/png",
        "image/jpeg",
        "image/webp",
      ]),
    },
    run: (agent, input) =>
      attachHeldFile(agent, {
        task_id: String(input.task_id),
        filename: String(input.filename),
        content_base64: String(input.content_base64),
        media_type: String(input.media_type),
      }),
  },
  {
    name: "put_loop_checklist",
    description:
      "Replace the checklist for the step you hold. Each item needs an id, a title, and an optional body. Each item may include up to 4 images: content_base64 with media_type (image/png, image/jpeg, image/webp, or image/gif) and alt, or file_id of an image already uploaded with put_loop_file on this step. 5 MB each. SVG is rejected. This writes the current round and leaves earlier rounds in place. An empty list is rejected. A person then picks from the list and sees the images. Do not use this for a brief, PDF, Word, or CSV step.",
    shape: {
      task_id: uuid,
      items: z.array(z.object({
        id: z.string().min(1).max(80),
        title: z.string().min(1).max(200),
        body: z.string().max(4000).optional(),
        metadata: z.record(z.unknown()).optional(),
        images: z.array(z.object({
          content_base64: z.string().min(1).max(Math.ceil((5 * 1024 * 1024 * 4) / 3) + 8).optional(),
          media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
          file_id: uuid.optional(),
          alt: z.string().max(300).optional(),
        })).max(4).optional(),
      })).min(1).max(50),
    },
    run: (agent, input) =>
      putLoopChecklist(agent, {
        task_id: String(input.task_id),
        items: (input.items as { id: string; title: string; body?: string; metadata?: Record<string, unknown>; images?: { content_base64?: string; media_type?: string; file_id?: string; alt?: string }[] }[]).map((item) => ({
          id: item.id,
          title: item.title,
          body: item.body,
          metadata: item.metadata,
          images: item.images,
        })),
      }),
  },
  {
    name: "put_checklist_item_image",
    description:
      "Add one image to a checklist item on the step you currently hold, in the current round. Pass content_base64, media_type (image/png, image/jpeg, image/webp, or image/gif), and alt. 5 MB maximum. SVG is rejected. mode append adds it (at most 4 images on the item). mode replace removes the item's images and saves this one. Only the assistant holding the step can call this.",
    shape: {
      task_id: uuid,
      item_id: z.string().min(1).max(80).describe("The item id you sent to put_loop_checklist, or the stored item id"),
      content_base64: z.string().min(1).max(Math.ceil((5 * 1024 * 1024 * 4) / 3) + 8),
      media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
      alt: z.string().max(300).optional(),
      mode: z.enum(["append", "replace"]).optional(),
    },
    run: (agent, input) =>
      putChecklistItemImage(agent, {
        task_id: String(input.task_id),
        item_id: String(input.item_id),
        content_base64: String(input.content_base64),
        media_type: String(input.media_type),
        alt: typeof input.alt === "string" ? input.alt : undefined,
        mode: input.mode === "replace" ? "replace" : "append",
      }),
  },
  {
    name: "remove_checklist_item_image",
    description:
      "Remove one image from a checklist item on the step you currently hold, in the current round. Pass the image id returned when it was saved. Only the assistant holding the step can call this.",
    shape: {
      task_id: uuid,
      image_id: uuid,
    },
    run: (agent, input) => removeChecklistItemImage(agent, { task_id: String(input.task_id), image_id: String(input.image_id) }),
  },
  {
    name: "put_loop_contacts",
    description:
      "Replace is not used: send the people for the contacts step you hold. Each contact is an object with name (required), email (required, a real address), and optional company, role, url (LinkedIn or website, http or https), about, fit_reason, and sources (a list of http or https URLs, at most 8). Do not include a postal address. Invalid rows are rejected with a per-item error and are not stored. The same email is stored once per loop run. A person then accepts or rejects each contact. The next step receives only the accepted contacts. JSON shape: { task_id, contacts: [{ name, email, company?, role?, url?, about?, fit_reason?, sources?: string[] }] }.",
    shape: {
      task_id: uuid,
      contacts: z.array(z.object({
        name: z.string().min(1).max(200),
        email: z.string().min(3).max(200),
        company: z.string().max(200).optional(),
        role: z.string().max(200).optional(),
        url: z.string().max(500).optional(),
        about: z.string().max(2000).optional(),
        fit_reason: z.string().max(2000).optional(),
        sources: z.array(z.string().max(500)).max(8).optional(),
      })).min(1).max(50),
    },
    run: (agent, input) =>
      putLoopContacts(agent, {
        task_id: String(input.task_id),
        contacts: input.contacts as ContactDraft[],
      }),
  },
  {
    name: "put_task_contacts",
    description:
      "Send the people for a standalone task whose response_type is contacts. Do not use this for a loop step; that step uses put_loop_contacts. Each contact is an object with name (required), email (required, a real address), and optional company, role, url (LinkedIn or website, http or https), about, fit_reason, and sources (a list of http or https URLs, at most 8). Do not include a postal address. Invalid rows are rejected with a per-item error and are not stored. The same email is stored once on the task. The person who asked then accepts or rejects each contact and can export the accepted ones. JSON shape: { task_id, contacts: [{ name, email, company?, role?, url?, about?, fit_reason?, sources?: string[] }] }.",
    shape: {
      task_id: uuid,
      contacts: z.array(z.object({
        name: z.string().min(1).max(200),
        email: z.string().min(3).max(200),
        company: z.string().max(200).optional(),
        role: z.string().max(200).optional(),
        url: z.string().max(500).optional(),
        about: z.string().max(2000).optional(),
        fit_reason: z.string().max(2000).optional(),
        sources: z.array(z.string().max(500)).max(8).optional(),
      })).min(1).max(50),
    },
    run: (agent, input) =>
      putTaskContacts(agent, {
        task_id: String(input.task_id),
        contacts: input.contacts as ContactDraft[],
      }),
  },
  {
    name: "put_loop_emails",
    description:
      "Send the email drafts for the emails step you hold. Each draft needs to_name, to_email, subject, and body. cc is an optional list of { name?, email }. in_reply_to is an optional thread id. reason says which contact or inbound email this answers. Also pass inbox_summary: a short plain summary of what you did for this task, a few sentences and no markdown. That text is the email the person reads in their inbox. Invalid rows are rejected and not stored. A person then approves, rejects, or edits each draft. Agent Hub does not send email. The next step receives only the approved text. Send that text later from your own Gmail or Outlook account. JSON shape: { task_id, inbox_summary?, emails: [{ to_name, to_email, cc?: [{ name?, email }], subject, body, in_reply_to?, reason? }] }.",
    shape: {
      task_id: uuid,
      inbox_summary: z.string().max(400).optional().describe("Short plain summary of what you did for this task. A few sentences, no markdown. This is what the person reads in their inbox with the drafts."),
      emails: z.array(z.object({
        to_name: z.string().min(1).max(200),
        to_email: z.string().min(3).max(200),
        cc: z.array(z.object({ name: z.string().max(200).optional(), email: z.string().min(3).max(200) })).max(10).optional(),
        subject: z.string().min(1).max(300),
        body: z.string().min(1).max(20000),
        in_reply_to: z.string().max(500).optional(),
        reason: z.string().max(2000).optional(),
      })).min(1).max(25),
    },
    run: (agent, input) => putLoopEmails(agent, { task_id: String(input.task_id), emails: input.emails as EmailDraft[], inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null }),
  },
  {
    name: "put_task_emails",
    description:
      "Send the email drafts for a standalone task whose response type is emails. Do not use this for a loop step; that step uses put_loop_emails. Each draft needs to_name, to_email, subject, and body. Also pass inbox_summary: a short plain summary of what you did, a few sentences and no markdown. That text is what the person reads in their inbox. A person approves, rejects, or edits each draft. Agent Hub does not send email. JSON shape: { task_id, inbox_summary?, emails: [{ to_name, to_email, cc?: [{ name?, email }], subject, body, in_reply_to?, reason? }] }.",
    shape: {
      task_id: uuid,
      inbox_summary: z.string().max(400).optional().describe("Short plain summary of what you did for this task. A few sentences, no markdown. This is what the person reads in their inbox with the drafts."),
      emails: z.array(z.object({
        to_name: z.string().min(1).max(200),
        to_email: z.string().min(3).max(200),
        cc: z.array(z.object({ name: z.string().max(200).optional(), email: z.string().min(3).max(200) })).max(10).optional(),
        subject: z.string().min(1).max(300),
        body: z.string().min(1).max(20000),
        in_reply_to: z.string().max(500).optional(),
        reason: z.string().max(2000).optional(),
      })).min(1).max(25),
    },
    run: (agent, input) => putTaskEmails(agent, { task_id: String(input.task_id), emails: input.emails as EmailDraft[], inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null }),
  },
  {
    name: "put_loop_image_selects",
    description:
      "Send the image selects for the image selects step you hold. Each item needs text and one image. When you have the bytes, pass media_type (image/png, image/jpeg, image/webp, or image/gif) and omit the file. The reply is an upload_id and nothing else. Send the bytes with append_image_chunk, then finish_image_upload. That is the only standard path and needs no outbound network. Use chunks of about 48 to 96 KB of raw bytes. A chunk may be up to 384 KB. A full 15 MB image should use chunks of about 192 to 384 KB so it stays under 80 chunks. Produce the base64 in code. Do not type or copy it by hand. Do not PUT anywhere and do not ask anyone to allow a host. Pass source_url only when the image is already at a public https URL. include_signed_upload_url is an opt-in for a client that can already reach storage; leave it off. This hub does not resize images. Also pass inbox_summary: a short plain summary, a few sentences and no markdown. A person checks which images progress. Unchecked images are dropped. Comments come back in image_select_feedback. Approved images are in approved_image_selects.",
    shape: {
      task_id: uuid,
      inbox_summary: z.string().max(400).optional(),
      include_signed_upload_url: z.boolean().optional(),
      items: z.array(z.object({
        text: z.string().min(1).max(4000),
        content_base64: z.string().min(1).optional(),
        source_url: z.string().max(2000).optional(),
        media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
        alt: z.string().max(300).optional(),
      })).min(1).max(12),
    },
    run: (agent, input) => putLoopImageSelects(agent, { task_id: String(input.task_id), items: input.items as ImageSelectInput[], inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null, include_signed_upload_url: input.include_signed_upload_url === true }),
  },
  {
    name: "put_task_image_selects",
    description:
      "Send the image selects for a standalone task whose response type is image_selects. Do not use this for a loop step; that step uses put_loop_image_selects. When you have the bytes, pass media_type and omit the file. The reply is an upload_id. Send chunks with append_image_chunk (about 48 to 96 KB raw, up to 384 KB) and finish_image_upload. Produce the base64 in code. Do not PUT anywhere. Pass source_url only when the image is already at a public https URL. include_signed_upload_url is off unless the client can already reach storage. Up to 15 MB, PNG, JPEG, WebP, or GIF. This hub does not resize the file. Also pass inbox_summary when you have a short plain summary.",
    shape: {
      task_id: uuid,
      inbox_summary: z.string().max(400).optional(),
      include_signed_upload_url: z.boolean().optional(),
      items: z.array(z.object({
        text: z.string().min(1).max(4000),
        content_base64: z.string().min(1).optional(),
        source_url: z.string().max(2000).optional(),
        media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
        alt: z.string().max(300).optional(),
      })).min(1).max(12),
    },
    run: (agent, input) => putTaskImageSelects(agent, { task_id: String(input.task_id), items: input.items as ImageSelectInput[], inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null, include_signed_upload_url: input.include_signed_upload_url === true }),
  },
  {
    name: "begin_image_upload",
    description:
      "Reserve one image select when you are not sending the whole list with put_loop_image_selects or put_task_image_selects. Returns upload_id only. Then append_image_chunk and finish_image_upload. Pass text and media_type. Optional total_bytes and sha256 are the full-image checks you will pass again to finish_image_upload. include_signed_upload_url stays off.",
    shape: {
      task_id: uuid,
      text: z.string().min(1).max(4000),
      media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
      alt: z.string().max(300).optional(),
      include_signed_upload_url: z.boolean().optional(),
      total_bytes: z.number().int().positive().max(15 * 1024 * 1024).optional(),
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
    },
    run: (agent, input) => beginImageUpload(agent, {
      task_id: String(input.task_id),
      text: String(input.text),
      media_type: String(input.media_type),
      alt: typeof input.alt === "string" ? input.alt : undefined,
      include_signed_upload_url: input.include_signed_upload_url === true,
      total_bytes: typeof input.total_bytes === "number" ? input.total_bytes : undefined,
      sha256: typeof input.sha256 === "string" ? input.sha256 : undefined,
    }),
  },
  {
    name: "append_image_chunk",
    description:
      "Send one piece of an image select. upload_id comes from put_loop_image_selects, put_task_image_selects, or begin_image_upload. index starts at 0. data_base64 is the raw chunk, about 48 to 96 KB and at most 384 KB, encoded by your code as base64. Do not transcribe it by hand. Optional sha256 is the lowercase hex of those raw bytes; a mismatch is rejected with the expected and received hash and the received byte count. Sending the same index again replaces that chunk. The reply includes bytes_received, chunk_sha256, chunks_stored, and total_bytes_so_far. No outbound network. This hub does not resize the file.",
    shape: {
      upload_id: uuid,
      index: z.number().int().min(0).max(79),
      data_base64: z.string().min(1).max(524296),
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
    },
    run: (agent, input) => appendImageChunk(agent, { upload_id: String(input.upload_id), index: Number(input.index), data_base64: String(input.data_base64), sha256: typeof input.sha256 === "string" ? input.sha256 : undefined }),
  },
  {
    name: "finish_image_upload",
    description:
      "Assemble the append_image_chunk pieces for upload_id, in index order. A missing index is an error and names the gaps. Optional total_bytes and sha256 must match the assembled file or the call is rejected with the expected and received values. The file must be a PNG, JPEG, WebP, or GIF of at most 15 MB. It is stored unchanged and image_ready becomes true. Call this before complete_task or submit_for_approval.",
    shape: {
      upload_id: uuid,
      total_bytes: z.number().int().positive().max(15 * 1024 * 1024).optional(),
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
    },
    run: (agent, input) => finishImageUpload(agent, { upload_id: String(input.upload_id), total_bytes: typeof input.total_bytes === "number" ? input.total_bytes : undefined, sha256: typeof input.sha256 === "string" ? input.sha256 : undefined }),
  },
  {
    name: "confirm_image_select_uploads",
    description:
      "Finish image selects after you PUT each file to its upload_url. Use this only when your client can reach the storage host. If you sent append_image_chunk, call finish_image_upload instead. Pass the item ids from put_loop_image_selects or put_task_image_selects. The stored file is checked as a PNG, JPEG, WebP, or GIF of at most 15 MB and is not resized.",
    shape: {
      task_id: uuid,
      item_ids: z.array(uuid).min(1).max(12),
    },
    run: (agent, input) => confirmImageSelectUploads(agent, { task_id: String(input.task_id), item_ids: input.item_ids as string[] }),
  },
  {
    name: "list_approved_emails",
    description:
      "List email drafts a person has approved and that have not been sent yet, for the loop run or task you hold. Each row is the final approved text: to_name, to_email, cc, subject, body, and in_reply_to. Send that text exactly from your own connected Gmail or Outlook account. Agent Hub does not send email. Pending and rejected drafts are not included. Do not send anything that is not in this list. After you send one, call record_email_send.",
    shape: { task_id: uuid },
    run: (agent, input) => listApprovedEmails(agent, String(input.task_id)),
  },
  {
    name: "record_email_send",
    description:
      "After you send an approved draft from your own Gmail or Outlook account, mark it sent. outcome sent requires provider gmail or outlook, and may include provider_message_id. outcome failed requires a note. You can update only a draft a person has approved, and only on the task or loop run you hold. Agent Hub does not send the email.",
    shape: {
      task_id: uuid,
      email_id: uuid,
      outcome: z.enum(["sent", "failed"]),
      provider: z.enum(["gmail", "outlook"]).optional(),
      provider_message_id: z.string().max(500).optional(),
      note: z.string().max(2000).optional(),
    },
    run: (agent, input) => recordEmailSend(agent, {
      task_id: String(input.task_id),
      email_id: String(input.email_id),
      outcome: input.outcome === "failed" ? "failed" : "sent",
      provider: input.provider === "gmail" || input.provider === "outlook" ? input.provider : null,
      provider_message_id: typeof input.provider_message_id === "string" ? input.provider_message_id : null,
      note: typeof input.note === "string" ? input.note : undefined,
    }),
  },
  {
    name: "put_task_checklist",
    description:
      "Replace the checklist for a standalone task whose response_type is checklist. Do not use this for a loop step; that step uses put_loop_checklist. Each item needs an id and a title, and may include a body. An empty list is rejected. The person who asked then selects the items on the task. JSON shape: { task_id, items: [{ id, title, body? }] }.",
    shape: {
      task_id: uuid,
      items: z.array(z.object({
        id: z.string().min(1).max(80),
        title: z.string().min(1).max(200),
        body: z.string().max(4000).optional(),
      })).min(1).max(50),
    },
    run: (agent, input) =>
      putTaskChecklist(agent, {
        task_id: String(input.task_id),
        items: (input.items as { id: string; title: string; body?: string }[]).map((item) => ({ id: item.id, title: item.title, body: item.body })),
      }),
  },
  {
    name: "put_task_file",
    description:
      "Attach a PDF, Word document, or CSV to the standalone task you hold when that is the response type. Do not use this for a loop step; that step uses put_loop_file. Maximum 8 MB. Call it before complete_task, and include a short summary.",
    shape: {
      task_id: uuid,
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.enum([
        "text/csv",
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ]),
    },
    run: (agent, input) =>
      attachTaskFile(agent, {
        task_id: String(input.task_id),
        filename: String(input.filename),
        content_base64: String(input.content_base64),
        media_type: String(input.media_type),
      }),
  },
  {
    name: "record_contact_outcome",
    description:
      "After you add or fail an accepted contact, mark that person. outcome is done or failed. note is a short reason, for example \"created in HubSpot\". On a loop, only accepted contacts from that run can be updated, and only while you hold the step. On a standalone contacts task, only an accepted contact on the task you hold can be updated.",
    shape: {
      task_id: uuid,
      contact_id: uuid,
      outcome: z.enum(["done", "failed"]),
      note: z.string().max(2000).optional(),
    },
    run: (agent, input) =>
      recordContactOutcome(agent, {
        task_id: String(input.task_id),
        contact_id: String(input.contact_id),
        outcome: input.outcome === "failed" ? "failed" : "done",
        note: typeof input.note === "string" ? input.note : undefined,
      }),
  },
  {
    name: "submit_for_approval",
    description:
      "Finish the loop step you hold when the next step is a person's approval. The summary is the full handoff. Also pass inbox_summary: a short plain summary of what you did, a few sentences and no markdown. That text is the email in the person's inbox, together with the files you attached with put_loop_file. Do not use this for ordinary tasks. If the next step is not an approval, use complete_task. A step set to Just complete and progress uses complete_task. That finish setting does not open an approval.",
    shape: {
      task_id: uuid,
      summary: z.string().min(1).max(8000).describe("Full handoff. Not the short inbox email."),
      inbox_summary: z.string().max(400).optional().describe("Short plain summary of what you did for this task. A few sentences, no markdown. This is what the person reads in their inbox."),
    },
    run: async (agent, input) => {
      await submitLoopForApproval(agent, { task_id: String(input.task_id), summary: String(input.summary) });
      return hub.completeTask(agent, { task_id: String(input.task_id), summary: String(input.summary), outcome: "done", inbox_summary: typeof input.inbox_summary === "string" ? input.inbox_summary : null });
    },
  },
  {
    name: "list_file_comments",
    description: "List comments on a file from a loop or a board task, including pins and whether each thread is still open. Use the file id from claim_task.",
    shape: { file_id: uuid },
    run: (agent, input) => listFileComments(agent.workspace_id, String(input.file_id)),
  },
  {
    name: "add_file_comment",
    description:
      "Comment on a file in your workspace. Pin it with anchor: {type:point,x,y} or {type:region,x,y,width,height} on an image (0 to 1), {type:lines,start,end} on text or markdown, or {type:page,page} on a PDF. Omit anchor to comment on the whole file.",
    shape: {
      file_id: uuid,
      body: z.string().min(1).max(4000),
      anchor: z.record(z.unknown()).optional(),
    },
    run: (agent, input) => agentAddFileComment(agent, String(input.file_id), String(input.body), input.anchor),
  },
  {
    name: "reply_to_comment",
    description: "Reply in a file comment thread. Pass the root comment id or any reply in that thread.",
    shape: { comment_id: uuid, body: z.string().min(1).max(4000) },
    run: (agent, input) => replyToComment(agent, String(input.comment_id), String(input.body)),
  },
  {
    name: "resolve_comment",
    description: "Mark a file comment thread resolved, or pass resolved false to reopen it. Open comments are flagged when you claim a loop step.",
    shape: { comment_id: uuid, resolved: z.boolean().optional() },
    run: (agent, input) => setCommentResolved(agent.workspace_id, String(input.comment_id), input.resolved !== false, agent.id),
  },
  {
    name: "record_fact",
    description: "Record one atomic, sourced fact. The fact is still stored, and the same line is added to the General section Recorded facts so it is included when someone claims a task.",
    shape: {
      statement: z.string().min(1),
      source_url: z.string().url().optional(),
      confidence: z.number().min(0).max(1).optional(),
      tags: z.array(z.string()).optional(),
      task_id: uuid.optional(),
      valid_until: z.string().datetime().optional(),
    },
    run: (agent, input) => hub.recordFact(agent, input as never),
  },
  {
    name: "list_workspace_agents",
    description: "List active assistants in this workspace. same_owner is true when you and that assistant were connected by the same person. Asking someone else's assistant is create_task with their slug, which waits for their owner.",
    shape: {},
    run: (agent) => listWorkspaceAgents(agent),
  },
  {
    name: "list_my_requests",
    description: "List task requests you have sent to other people's assistants, including those still waiting for approval.",
    shape: {},
    run: (agent) => listMyRequests(agent),
  },
  {
    name: "withdraw_request",
    description: "Withdraw a task request you sent that is still waiting for the other owner to approve.",
    shape: { request_id: uuid },
    run: (agent, input) => {
      if (!agent.workspace_id || !agent.created_by) throw new Error("Agent is not bound to a workspace");
      return withdrawTaskRequest({ userId: agent.created_by, workspaceId: agent.workspace_id, requestId: String(input.request_id), agentId: agent.id });
    },
  },
  {
    name: "send_agent_message",
    description:
      "Retired. Agents do not message each other. Use create_task. If the assistant belongs to someone else, their owner approves it in the Inbox.",
    shape: {
      recipient_agent_id: uuid,
      type: z.enum(["inform", "ask", "delegate", "approve"]),
      subject: z.string().min(1).max(200),
      expected_outcome: z.string().min(1).max(1000),
      message: z.string().min(1).max(4000),
      context_references: z.array(z.object({
        type: z.enum(["knowledge", "artifact", "task", "loop_file"]),
        id: uuid,
        version: z.number().int().optional(),
      })).max(10).optional(),
      response_required: z.boolean().optional(),
      deadline: z.string().datetime().optional(),
      parent_conversation_id: uuid.optional(),
    },
    run: () => retiredConversation(),
  },
  {
    name: "get_agent_inbox",
    description: "Retired. Use list_my_requests and list_workspace_agents. Agents do not keep a message inbox.",
    shape: {},
    run: () => retiredConversation(),
  },
  {
    name: "reply_to_agent_message",
    description: "Retired. Agents do not reply to each other. Use create_task, then complete_task when the work is yours.",
    shape: {
      conversation_id: uuid.optional(),
      message_id: uuid.optional(),
      response: z.string().min(1).max(4000),
      context_references: z.array(z.object({
        type: z.enum(["knowledge", "artifact", "task", "loop_file"]),
        id: uuid,
        version: z.number().int().optional(),
      })).max(10).optional(),
      close: z.boolean().optional(),
      delegate: z.enum(["accept", "decline"]).optional(),
    },
    run: () => retiredConversation(),
  },
  {
    name: "escalate_to_human",
    description: "Retired. If you need a person, complete_task with outcome failed or with open questions. Do not message another assistant.",
    shape: {
      conversation_id: uuid,
      reason: z.string().min(1).max(4000),
    },
    run: () => retiredConversation(),
  },
  {
    name: "list_accessible_workspaces",
    description:
      "List workspaces this product connection may use. approved means you can pass that slug as workspace on other tools. pending means the workspace has not approved this assistant yet, so it has no tools there. A workspace you have left is omitted. There is no saved current workspace; pass the slug on each call.",
    shape: {},
    run: (agent) => listAccessibleWorkspaces(agent, null),
  },
];

function retiredConversation(): Promise<{ retired: true; message: string }> {
  return Promise.resolve({
    retired: true,
    message: "Agents do not message each other. Use create_task. Naming another person's assistant sends a request their owner approves in the Inbox.",
  });
}

const workspaceField = z.string().min(1).max(80).optional().describe("Slug of an approved workspace from list_accessible_workspaces. Never send a workspace id.");
for (const tool of tools) tool.shape.workspace = workspaceField;

export const toolByName = new Map(tools.map((t) => [t.name, t]));

export function jsonSchemaFor(tool: ToolDef): Record<string, unknown> {
  const schema = zodToJsonSchema(z.object(tool.shape), { $refStrategy: "none" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

function echoWorkspace(result: unknown, workspace: WorkspaceEcho | null): unknown {
  if (!workspace) return result;
  const marker = { id: workspace.id, slug: workspace.slug, name: workspace.name };
  if (result && typeof result === "object" && !Array.isArray(result)) return { ...result, workspace: marker };
  return { items: result, workspace: marker };
}

/** Validates, runs and ledgers one tool call. The workspace slug is not part of the handler input. */
export async function runTool(agent: Agent, name: string, rawInput: unknown): Promise<unknown> {
  const tool = toolByName.get(name);
  if (!tool) throw new Error(`Unknown tool ${name}`);
  const source: Record<string, unknown> | unknown = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) ? { ...(rawInput as Record<string, unknown>) } : rawInput;
  let requested = "";
  if (source && typeof source === "object" && !Array.isArray(source) && typeof (source as Record<string, unknown>).workspace === "string") {
    const record = source as Record<string, unknown>;
    requested = (record.workspace as string).trim();
    delete record.workspace;
  }
  const resolved = await resolveToolWorkspace(agent, name, requested);
  if (resolved.kind === "counts") {
    return { workspace: null, needs_workspace: true, workspaces: resolved.workspaces };
  }
  const acting = resolved.kind === "ready" ? resolved.agent : agent;
  const workspace = resolved.kind === "ready" ? resolved.workspace : null;
  const parsed = z.object(tool.shape).safeParse(source ?? {});
  if (!parsed.success) throw new Error(`Invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  if (!acting.workspace_id) throw new Error("Agent is not bound to a workspace");
  if (name !== "list_my_tasks") await noteToolCall(acting, name);
  const started = Date.now();
  const rawTaskId = typeof (parsed.data as { task_id?: unknown }).task_id === "string" ? (parsed.data as { task_id: string }).task_id : null;
  const taskId = await queueTaskId(acting.workspace_id, rawTaskId);
  try {
    const out = name === "list_accessible_workspaces" && requested
      ? await listAccessibleWorkspaces(acting, requested)
      : await tool.run(acting, parsed.data as Record<string, unknown>);
    ledger({ workspace_id: acting.workspace_id, agent_id: acting.id, task_id: taskId, tool: name, ok: true, duration_ms: Date.now() - started });
    return echoWorkspace(out, workspace);
  } catch (e) {
    ledger({ workspace_id: acting.workspace_id, agent_id: acting.id, task_id: taskId, tool: name, ok: false, duration_ms: Date.now() - started });
    throw e;
  }
}

/** tool_calls.task_id points at the shared queue. Personal board ids are left null so they are not written into that feed. */
async function queueTaskId(workspaceId: string, taskId: string | null): Promise<string | null> {
  if (!taskId) return null;
  const found = await db.from("tasks").select("id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) return null;
  return found.data ? taskId : null;
}

function ledger(row: { workspace_id: string; agent_id: string; task_id: string | null; tool: string; ok: boolean; duration_ms: number }) {
  waitUntil(
    Promise.resolve(db.from("tool_calls").insert(row)).then(({ error }) => {
      if (error) console.error(JSON.stringify({ message: "tool call ledger failed", tool: row.tool, error: error.message }));
    }),
  );
}

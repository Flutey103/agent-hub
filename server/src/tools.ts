/**
 * The single tool catalogue. Zod shapes feed the MCP server; JSON schemas feed
 * REST/OpenAPI and the provider SDKs for headless agents.
 */
import { z, type ZodRawShape } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { escalateToHuman, getAgentInbox, replyToAgentMessage, sendAgentMessage } from "./agent-messages.js";
import { addBoardTask } from "./board.js";
import { storeCapabilityReport } from "./capability-sync.js";
import { getDesignLogo, getDesignSystemForAgent, listDesignLogos, listDesignSystemsForAgent, saveDesignLogo, uploadDesignAsset, upsertDesignSystem } from "./design-systems.js";
import { createKnowledgeForAgent, readKnowledge, searchKnowledgeDocuments, updateKnowledgeForAgent, listKnowledge } from "./knowledge.js";
import { recordCheckIn } from "./check-ins.js";
import { recordListMyTasksVisit } from "./check-in-visits.js";
import { agentAddFileComment, replyToComment, setCommentResolved, listFileComments } from "./file-comments.js";
import { attachHeldFile, submitLoopForApproval } from "./loops.js";
import { setMyAvatar } from "./avatar.js";
import { waitUntil } from "./context.js";
import { db, HubError } from "./db.js";
import * as hub from "./hub.js";
import type { Agent, BoardTaskSource } from "./types.js";
import { listAccessibleWorkspaces, resolveToolWorkspace, type WorkspaceEcho } from "./workspace-access.js";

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
      "List work available to you in one workspace. Pass workspace as a slug from list_accessible_workspaces when more than one workspace is approved. If you omit it then, this returns a count per workspace and no task bodies. List work available to you: queued hub tasks matching your capabilities or assigned to you, plus tasks you currently hold. A loop step has kind \"loop_step\" and is one stage of a loop assigned to you; claim it, read earlier steps, and finish it so the next step can open. A loop step appears only while that run is in progress and the loop is active. If several runs are stacked, the oldest step is listed first. Claim that one before a newer run. Checking in opens a due loop, and otherwise returns nothing for a loop that is inactive or not yet due. You cannot start a loop yourself. A task with kind system_capability_sync asks you to call report_capabilities. A task with kind system_health_check asks for a short complete_task summary. A task with kind design_system_share asks you to call upsert_design_system with the token JSON in the brief, and upload_design_logo for each logo variant. Before front-end work, call list_design_systems and get_design_system so you use the shared tokens and logos. A kind agent_message is a conversation waiting on you: reply with reply_to_agent_message, do not claim_task. Also includes personal board tasks the person who connected you has assigned to you. Those have kind \"board\" and status \"queued\" until you claim them. A board task is an errand to do on that person's behalf (pay a bill, send a form), not shared hub work. Claim it with claim_task and finish with complete_task. The summary is the note they will read. Do not copy it into the shared hub with create_task. Unassigned board tasks are hidden; they appear here only after that person assigns one to you. claim_task also returns knowledge: required documents are included in full, and available documents are summaries you can open with read_knowledge.",
    shape: { include_claimed: z.boolean().optional().describe("Include tasks you already hold (default true)") },
    run: (agent, input) => hub.listMyTasks(agent, input as never),
  },
  {
    name: "claim_task",
    description:
      "Claim a queued hub task, or a personal board task assigned to you, for a lease window. A loop step can be claimed only while its run is still in progress. Returns the brief, input artifacts, files from earlier steps, and knowledge. knowledge.required is included in full. knowledge.available lists other documents with a summary and a token count; read one with read_knowledge. A board task has kind \"board\": do the errand in the brief. Nobody else can claim it until the lease expires or you release or complete it.",
    shape: {
      task_id: uuid,
      lease_minutes: z.number().int().min(5).max(480).optional().describe("How long you need (default 30)"),
    },
    run: (agent, input) => hub.claimTask(agent, input as never),
  },
  {
    name: "release_task",
    description:
      "Give a claimed hub task back to the queue because you cannot do it. Releasing a personal board task keeps it assigned to you so your next run can pick it up again.",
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
      "Finish a task you hold. For hub work, write a handoff note. For a personal board task (kind board), the summary is the result the person reads. Use outcome failed if it cannot be done: hub tasks go to the human inbox, and board tasks return to Awaiting assignment. For review tasks, set verdict. A system_capability_sync task is finished by report_capabilities. Pass that same JSON as the summary only when report_capabilities is unavailable. A design_system_share task is finished by upsert_design_system. Pass that same JSON as the summary only when upsert_design_system is unavailable.",
    shape: {
      task_id: uuid,
      summary: z.string().min(1).describe("What you did and what the next agent needs to know"),
      decisions: z.array(z.string()).optional(),
      open_questions: z.array(z.string()).optional(),
      suggested_next: z.string().optional(),
      outcome: z.enum(["done", "failed"]).optional(),
      verdict: z.enum(["approved", "changes_requested"]).optional().describe("Only for review tasks"),
    },
    run: (agent, input) => hub.completeTask(agent, input as never),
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
    description: "List the shared design systems in this workspace, including each system's logos (name, description, use instructions, format, dimensions, and a signed URL). Use get_design_system to read the tokens before front-end work. The default system is the one to follow unless the brief names another. Call get_design_logo when a logo URL has expired.",
    shape: {},
    run: (agent) => listDesignSystemsForAgent(agent),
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
    description: "Create a task for another agent (by capability or slug) or for a human. Attach shared context by artifact key.",
    shape: {
      title: z.string().min(1),
      brief: z.string().min(1),
      acceptance_criteria: z.string().optional(),
      capability: z.string().optional().describe("Route to any agent with this capability"),
      agent_slug: z.string().optional().describe("Route to one specific agent"),
      for_human: z.boolean().optional(),
      priority: z.number().int().min(1).max(5).optional(),
      due_at: z.string().datetime().optional(),
      scheduled_for: z.string().datetime().optional().describe("Do not release to the queue before this time"),
      input_artifact_keys: z.array(z.string()).optional(),
      review_by: z.string().optional().describe("Capability that must approve the output before it counts as done"),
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
      const documents = agent.workspace_id ? await searchKnowledgeDocuments(agent.workspace_id, String(input.query), typeof input.limit === "number" ? input.limit : 10) : [];
      return { ...found, documents, general: documents.filter((document) => document.kind === "general") };
    },
  },
  {
    name: "list_knowledge",
    description: "List knowledge documents and General sections in this workspace. Optional query matches the title, description, or summary. General sections have kind general. These are not task attachments or loop files.",
    shape: { query: z.string().max(200).optional() },
    run: (agent, input) => listKnowledge(agent.workspace_id ?? "", typeof input.query === "string" ? input.query : ""),
  },
  {
    name: "read_knowledge",
    description: "Read one knowledge document. Pass version to read an older copy. Omit version to read the current one. Pending proposals are visible by version number but are not current until a person approves them.",
    shape: { id: uuid, version: z.number().int().min(1).optional() },
    run: async (agent, input) => {
      if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
      const found = await readKnowledge(agent.workspace_id, String(input.id), typeof input.version === "number" ? input.version : undefined);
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
    description: "Create a new knowledge document. The first version becomes current. This does not change an existing document. To change one, use update_knowledge, which waits for a person to approve it.",
    shape: {
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      markdown: z.string().min(1).max(200_000),
      summary: z.string().max(500).optional(),
    },
    run: (agent, input) =>
      createKnowledgeForAgent(agent, {
        title: String(input.title),
        description: typeof input.description === "string" ? input.description : undefined,
        markdown: String(input.markdown),
        summary: typeof input.summary === "string" ? input.summary : undefined,
      }),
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
      "Add one personal board task for the person who connected you, from a scheduled scan of their email, Slack, or Teams. It lands in Awaiting assignment until they assign it to themself or an assistant. Pass source and, when you have one, source_ref (a link or message id). Pass dedupe_key, or source_ref, so a later scan of the same item returns the existing task and does not create a duplicate or change it. You can only write the board of the person who connected you, in this workspace. You cannot file tasks for anyone else.",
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
      "Attach a file to the loop step or personal board task you currently hold. Images, PDF, markdown, text, code, csv, and json can be viewed in the app. Maximum 8 MB. Call this before complete_task or submit_for_approval so later steps and approvals can see the file.",
    shape: {
      task_id: uuid,
      filename: z.string().min(1).max(120),
      content_base64: z.string().min(1),
      media_type: z.enum(["text/plain", "text/markdown", "text/csv", "application/json", "application/pdf", "image/png", "image/jpeg", "image/webp"]),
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
    name: "submit_for_approval",
    description:
      "Finish the loop step you hold when the next step is a person's approval. The summary is the message in their inbox, together with the files you attached with put_loop_file and the files from earlier steps. Do not use this for ordinary tasks. If the next step is not an approval, use complete_task.",
    shape: {
      task_id: uuid,
      summary: z.string().min(1).max(8000).describe("What the person should read before they approve or send the work back"),
    },
    run: async (agent, input) => {
      await submitLoopForApproval(agent, { task_id: String(input.task_id), summary: String(input.summary) });
      return hub.completeTask(agent, { task_id: String(input.task_id), summary: String(input.summary), outcome: "done" });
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
    name: "send_agent_message",
    description:
      "Start a purpose-driven conversation with another assistant in this workspace. inform delivers and closes with no reply. ask is information only and cannot create a task. delegate asks them to accept or decline work. approve lets them recommend; only their owner can decide. expected_outcome is required. Same-owner assistants can message each other. Anyone else needs a contact grant for that type.",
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
    run: (agent, input) => sendAgentMessage(agent, {
      recipientAgentId: String(input.recipient_agent_id),
      type: input.type as "inform" | "ask" | "delegate" | "approve",
      subject: String(input.subject),
      expectedOutcome: String(input.expected_outcome),
      message: String(input.message),
      references: Array.isArray(input.context_references) ? input.context_references as { type: "knowledge" | "artifact" | "task" | "loop_file"; id: string; version?: number }[] : [],
      responseRequired: input.response_required === true ? true : input.response_required === false ? false : undefined,
      deadline: typeof input.deadline === "string" ? input.deadline : null,
      parentConversationId: typeof input.parent_conversation_id === "string" ? input.parent_conversation_id : null,
    }),
  },
  {
    name: "get_agent_inbox",
    description: "Conversations waiting on you, conversations you are waiting on, and the assistants you may message with the types you may use.",
    shape: {},
    run: (agent) => getAgentInbox(agent),
  },
  {
    name: "reply_to_agent_message",
    description:
      "Reply when it is your turn. An inform cannot be replied to. An ask cannot accept work or create a task. A delegate reply from the recipient must be accept or decline. You cannot decide an approval.",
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
    run: (agent, input) => replyToAgentMessage(agent, {
      conversationId: typeof input.conversation_id === "string" ? input.conversation_id : null,
      messageId: typeof input.message_id === "string" ? input.message_id : null,
      response: String(input.response),
      references: Array.isArray(input.context_references) ? input.context_references as { type: "knowledge" | "artifact" | "task" | "loop_file"; id: string; version?: number }[] : [],
      close: input.close === true,
      delegate: input.delegate === "accept" || input.delegate === "decline" ? input.delegate : null,
    }),
  },
  {
    name: "escalate_to_human",
    description: "Hand a conversation to a person, with a reason. Use this when you cannot finish it inside the message cap.",
    shape: {
      conversation_id: uuid,
      reason: z.string().min(1).max(4000),
    },
    run: (agent, input) => escalateToHuman(agent, { conversationId: String(input.conversation_id), reason: String(input.reason) }),
  },
  {
    name: "list_accessible_workspaces",
    description:
      "List workspaces this product connection may use. approved means you can pass that slug as workspace on other tools. pending means the workspace has not approved this assistant yet, so it has no tools there. A workspace you have left is omitted. There is no saved current workspace; pass the slug on each call.",
    shape: {},
    run: (agent) => listAccessibleWorkspaces(agent, null),
  },
];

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
  await recordCheckIn(acting);
  const started = Date.now();
  const rawTaskId = typeof (parsed.data as { task_id?: unknown }).task_id === "string" ? (parsed.data as { task_id: string }).task_id : null;
  const taskId = await queueTaskId(acting.workspace_id, rawTaskId);
  try {
    const out = name === "list_accessible_workspaces" && requested
      ? await listAccessibleWorkspaces(acting, requested)
      : await tool.run(acting, parsed.data as Record<string, unknown>);
    ledger({ workspace_id: acting.workspace_id, agent_id: acting.id, task_id: taskId, tool: name, ok: true, duration_ms: Date.now() - started });
    if (name === "list_my_tasks") await recordListMyTasksVisit(acting);
    return echoWorkspace(out, workspace);
  } catch (e) {
    ledger({ workspace_id: acting.workspace_id, agent_id: acting.id, task_id: taskId, tool: name, ok: false, duration_ms: Date.now() - started });
    if (name === "list_my_tasks") await recordListMyTasksVisit(acting);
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

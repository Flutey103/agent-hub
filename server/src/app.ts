/**
 * HTTP API and MCP endpoint. Same routes as the Express server.
 * Static files are served by Workers assets; this app only sees /api and /mcp
 * unless a request falls through to the ASSETS binding.
 */
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { User } from "@supabase/supabase-js";
import { approveProductAccess, createAgentWithKey, deleteDeactivatedAgent, disconnectProductAgent, mergeDuplicateAgents, publicAgent, revokeAgentKey } from "./agents-admin.js";
import { avatarCacheKey } from "./avatar.js";
import { UPLOAD_MAX_BYTES, backfillAgentAvatars, createAvatarTask, removeCustomAvatar, serveAgentAvatar, updateAgentAvatar, uploadAgentAvatar } from "./avatar.js";
import { authenticateAgent, authenticateUser, bearerFrom } from "./auth.js";
import { listCheckInEstimates } from "./check-in-visits.js";
import { db, HubError } from "./db.js";
import { ConfigError } from "./env.js";
import { addFileComment, listFileComments, setCommentResolved } from "./file-comments.js";
import { checklistImagesView } from "./checklist-images.js";
import { listTaskContacts, saveContactDecisions } from "./loop-contacts.js";
import { listTaskEmails, saveEmailDecisions } from "./loop-emails.js";
import { approveImageSelects, listTaskImageSelects, saveImageSelectComments } from "./loop-image-selects.js";
import { listSourceTask, readVoteView, submitVote } from "./list-vote.js";
import { withRequestCache } from "./request-cache.js";
import { decisionAssignees, userCanDecide } from "./step-reviewers.js";
import { listInboxReads, markInboxRead } from "./inbox-reads.js";
import { deleteInboxItems, emptyInboxTrash, inboxUnreadCount, listInbox, restoreInboxItems, setInboxRead, setInboxStar } from "./inbox-mail.js";
import { isInboxType, type MailQuery } from "../../shared/inbox-mail.js";
import { createIssue, listMyIssues } from "./issues.js";
import { createFolder, deleteFolder, ensurePersonalFolder, listFoldersFor, moveDocument, updateFolder } from "./document-folders.js";
import { approveLoopApproval, archiveLoop, completeHumanTask, createNamedLoop, dismissLoopDelivery, listLoopDetail, listOpenApprovals, listTaskChecklist, listTaskFiles, renameLoop, requestLoopDeliveryChanges, requestRework, respondToLoopApproval, reviseLoopStepInstructions, saveLoopSchedule, saveLoopSteps, saveTaskChecklistPicks, setLoopDesignSystem, setLoopPaused, startLoop } from "./loops.js";
import { decideUseApproval, listAgentDirectory, listUseApprovals } from "./agent-ownership.js";
import { acceptInvite, createInvite, listInvites, listPeople, previewInvite, promoteMember, removeMember, renameWorkspace, resendInvite, revokeInvite } from "./invites.js";
import { approveTaskRequest, cancelHumanTask, createHumanTask, declineTaskRequest, dismissHumanTask, editHumanTask, finishHumanTask, listTaskRequestsForUser, markTaskRequestSeen, moveHumanTask, requestHumanChanges, sendHumanTaskBack, setTaskArchived, updateAgentFields, withdrawTaskRequest } from "./task-requests.js";
import type { ScheduleKind } from "../../shared/loop-schedule.js";
import { handleMcp } from "./mcp.js";
import { handleAuthorize } from "./oauth.js";
import { clearSessionCookie, sessionCookie } from "./session-cookie.js";
import { deleteWorkspaceTask } from "./tasks-admin.js";
import { issueSelfTask, selfTaskTemplates } from "./capability-sync.js";
import { approveCrossOwnerDelegate, closeConversation, conversationForUser, decideApproval, deleteGrant, listConversationsForUser, listGrants, replyAsUser, upsertGrant } from "./agent-messages.js";
import { deleteDesignLogo, deleteDesignSystem, issueDesignShare, listDesignSystems, reorderDesignLogos, saveDesignLogo, saveDesignSystem, setDefaultDesignSystem, updateDesignLogo } from "./design-systems.js";
import { createDesignBuild, publishDesignBuild, readDesignVersion } from "./design-build.js";
import {
  addKnowledgeVersion,
  approveKnowledgeVersion,
  createGeneralSection,
  createKnowledge,
  deleteGeneralSection,
  importFactsToGeneral,
  knowledgeLibrary,
  reorderGeneralSections,
  updateGeneralSection,
  listKnowledge,
  listPendingKnowledge,
  promoteFileToKnowledge,
  readKnowledge,
  rejectKnowledgeVersion,
  removeAssociation,
  saveAssociation,
  uploadKnowledge,
} from "./knowledge.js";
import type { SelfTaskId } from "../../shared/capability-report.js";
import { billingView, receiveStripeWebhook, startCheckout, startPortal } from "./billing.js";
import { clearWakeTrigger, saveWebhookTrigger, testWakeTrigger, wakeStatusFor } from "./wake-admin.js";
import { readTaskOutput } from "./task-output.js";
import { healOwnWorkspace, requireMembership } from "./tenant.js";
import { getWorkspaceFile, listBoardTaskFiles } from "./workspace-files.js";
import { assertCanSeeTask } from "./task-audience.js";
import { jsonSchemaFor, runTool, toolByName, tools } from "./tools.js";
import type { Agent } from "./types.js";

const MAX_BODY = 5 * 1024 * 1024;
const ISSUE_BODY = 7 * 1024 * 1024;

type AppEnv = {
  Bindings: Env;
  Variables: {
    agent: Agent;
    user: User;
  };
};

export const app = new Hono<AppEnv>();

app.use(
  "*",
  cors({
    origin: (origin) => origin,
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-API-Key", "mcp-session-id", "mcp-protocol-version", "Last-Event-ID", "Accept"],
    exposeHeaders: ["mcp-session-id", "mcp-protocol-version"],
    maxAge: 86400,
  }),
);

app.onError((error, c) => {
  console.error(JSON.stringify({ message: "request failed", method: c.req.method, path: c.req.path, error: error.message }));
  const status = error instanceof HubError ? error.status : 500;
  return c.json({ error: status === 500 && !(error instanceof HubError) ? "Internal error" : error.message }, status as 400);
});

const api = new Hono<AppEnv>();

api.use("*", async (c, next) => {
  const length = Number(c.req.header("content-length") ?? "0");
  const cap = c.req.path.endsWith("/issues") ? ISSUE_BODY : MAX_BODY;
  if (Number.isFinite(length) && length > cap) return c.json({ error: "Payload too large" }, 413);
  await withRequestCache(() => next());
  if (!c.req.path.endsWith("/avatar")) c.header("cache-control", "private, no-store");
});

api.get("/health", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    ok: true,
    tools: tools.map((t) => t.name),
    mcp: `${origin}/mcp`,
    oauth: `${origin}/.well-known/oauth-authorization-server`,
    openapi: `${origin}/api/openapi.json`,
  });
});

api.get("/openapi.json", (c) => {
  const paths: Record<string, unknown> = {};
  for (const t of tools) {
    paths[`/api/tools/${t.name}`] = {
      post: {
        operationId: t.name,
        summary: t.description,
        requestBody: { required: true, content: { "application/json": { schema: jsonSchemaFor(t) } } },
        responses: { "200": { description: "Tool result", content: { "application/json": { schema: { type: "object" } } } } },
      },
    };
  }
  return c.json({
    openapi: "3.1.0",
    info: {
      title: "Agent Hub",
      version: "0.1.0",
      description: "Shared task queue for AI agents. Authenticate with your agent API key as a Bearer token.",
    },
    servers: [{ url: new URL(c.req.url).origin }],
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
    security: [{ bearerAuth: [] }],
    paths,
  });
});

api.post("/account/workspace", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const healed = await healOwnWorkspace({ id: user.id, email: user.email });
    return c.json({ workspaceId: healed.workspaceId, skipped: healed.skipped });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/me", async (c) => {
  const agent = await authenticateAgent(c.req.raw);
  if (agent instanceof Response) return agent;
  return c.json({
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    capabilities: agent.capabilities,
    mode: agent.mode,
    workspace_id: agent.workspace_id,
  });
});

api.post("/tools/:name", async (c) => {
  const agent = await authenticateAgent(c.req.raw);
  if (agent instanceof Response) return agent;
  const tool = toolByName.get(c.req.param("name"));
  if (!tool) return c.json({ error: `Unknown tool ${c.req.param("name")}` }, 404);
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await runTool(agent, tool.name, body));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/human/tasks/:id/complete", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary : "Completed in the hub UI";
  try {
    return c.json(await completeHumanTask(c.req.param("id"), summary, { id: user.id, email: user.email }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/task-requests", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listTaskRequestsForUser(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/task-requests", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await createHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      title: typeof body.title === "string" ? body.title : "",
      brief: typeof body.brief === "string" ? body.brief : "",
      acceptanceCriteria: typeof body.acceptance_criteria === "string" ? body.acceptance_criteria : null,
      priority: typeof body.priority === "number" ? body.priority : 3,
      capability: typeof body.capability === "string" ? body.capability : null,
      agentId: typeof body.agent_id === "string" ? body.agent_id : null,
      forHuman: body.for_human === true,
      reviewBy: typeof body.review_by === "string" ? body.review_by : null,
      requiresReview: body.requires_review === true,
      documentIds: Array.isArray(body.document_ids) ? body.document_ids.filter((id: unknown): id is string => typeof id === "string") : [],
      inputArtifactIds: Array.isArray(body.input_artifact_ids) ? body.input_artifact_ids.filter((id: unknown): id is string => typeof id === "string") : [],
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/task-requests/:requestId/approve", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await approveTaskRequest({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      requestId: c.req.param("requestId"),
      note: typeof body.note === "string" ? body.note : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/task-requests/:requestId/decline", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await declineTaskRequest({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      requestId: c.req.param("requestId"),
      note: typeof body.note === "string" ? body.note : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/task-requests/:requestId/withdraw", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await withdrawTaskRequest({ userId: user.id, workspaceId: c.req.param("workspaceId"), requestId: c.req.param("requestId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/task-requests/:requestId/seen", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await markTaskRequestSeen({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      requestId: c.req.param("requestId"),
      part: body.part === "result" ? "result" : "notice",
    });
    return c.json({ ok: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await createHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      title: typeof body.title === "string" ? body.title : "",
      brief: typeof body.brief === "string" ? body.brief : "",
      acceptanceCriteria: typeof body.acceptance_criteria === "string" ? body.acceptance_criteria : null,
      priority: typeof body.priority === "number" ? body.priority : 3,
      capability: typeof body.capability === "string" ? body.capability : null,
      agentId: typeof body.agent_id === "string" ? body.agent_id : null,
      forHuman: body.for_human === true,
      reviewBy: typeof body.review_by === "string" ? body.review_by : null,
      requiresReview: body.requires_review === true,
      documentIds: Array.isArray(body.document_ids) ? body.document_ids.filter((id: unknown): id is string => typeof id === "string") : [],
      inputArtifactIds: Array.isArray(body.input_artifact_ids) ? body.input_artifact_ids.filter((id: unknown): id is string => typeof id === "string") : [],
      returnFormat: typeof body.return_format === "string" ? body.return_format : "brief",
      sourceLoopRunId: typeof body.source_loop_run_id === "string" ? body.source_loop_run_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/cancel", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await cancelHumanTask(user.id, c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json({ ok: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/archive", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await setTaskArchived({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      archived: body.archived !== false,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/assign", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const self = body.self === true;
  const unassigned = body.unassigned === true;
  const agentId = typeof body.agent_id === "string" ? body.agent_id : "";
  if ([self, unassigned, Boolean(agentId)].filter(Boolean).length !== 1) {
    return c.json({ error: "Choose yourself, an assistant, or unassigned" }, 400);
  }
  try {
    const task = await moveHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      self,
      unassigned,
      agentId: agentId || null,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/changes", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const note = typeof body.note === "string" ? body.note : "";
    const found = await db.from("tasks").select("loop_run_id, stage_index").eq("id", c.req.param("taskId")).eq("workspace_id", c.req.param("workspaceId")).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    const loopTask = found.data as { loop_run_id?: string | null; stage_index?: number | null } | null;
    if (loopTask?.loop_run_id && loopTask.stage_index != null) {
      await requestRework({ userId: user.id, workspaceId: c.req.param("workspaceId"), loopRunId: loopTask.loop_run_id, stepPosition: Number(loopTask.stage_index), note });
      return c.json({ ok: true });
    }
    await requestHumanChanges(user.id, c.req.param("workspaceId"), c.req.param("taskId"), note);
    const { reopenDesignDraft } = await import("./design-build.js");
    await reopenDesignDraft(c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json({ ok: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/agent-directory", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listAgentDirectory(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/agent-use-approvals", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listUseApprovals(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agent-use-approvals/:approvalId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const decision = body.decision === "approved" || body.decision === "declined" ? body.decision : null;
  if (!decision) return c.json({ error: "Choose approve or decline" }, 400);
  try {
    return c.json(await decideUseApproval({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      approvalId: c.req.param("approvalId"),
      decision,
      reason: typeof body.reason === "string" ? body.reason : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/agents/:agentId/wake", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await wakeStatusFor(user.id, c.req.param("workspaceId"), c.req.param("agentId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/wake/webhook", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const kind = body.kind === "standard" ? "standard" : "bearer";
    return c.json(await saveWebhookTrigger({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      url: typeof body.url === "string" ? body.url : "",
      secret: typeof body.secret === "string" ? body.secret : "",
      kind,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/wake/test", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await testWakeTrigger(user.id, c.req.param("workspaceId"), c.req.param("agentId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/wake/schedule", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await clearWakeTrigger(user.id, c.req.param("workspaceId"), c.req.param("agentId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/settings", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await updateAgentFields({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      isActive: typeof body.is_active === "boolean" ? body.is_active : undefined,
      name: typeof body.name === "string" ? body.name : undefined,
      checkIn: body.check_in && typeof body.check_in === "object"
        ? {
            kind: typeof (body.check_in as { kind?: unknown }).kind === "string" ? (body.check_in as { kind: string }).kind : null,
            time: typeof (body.check_in as { time?: unknown }).time === "string" ? (body.check_in as { time: string }).time : null,
            timezone: typeof (body.check_in as { timezone?: unknown }).timezone === "string" ? (body.check_in as { timezone: string }).timezone : "Europe/London",
            cron: typeof (body.check_in as { cron?: unknown }).cron === "string" ? (body.check_in as { cron: string }).cron : "",
            setAt: new Date().toISOString(),
          }
        : undefined,
    });
    return c.json({ ok: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/people", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listPeople(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/people/:memberId/promote", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await promoteMember(user.id, c.req.param("workspaceId"), c.req.param("memberId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/people/:memberId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await removeMember(user.id, c.req.param("workspaceId"), c.req.param("memberId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/rename", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await renameWorkspace(user.id, c.req.param("workspaceId"), typeof body.name === "string" ? body.name : ""));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/invites", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listInvites(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/invites", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await createInvite({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      email: typeof body.email === "string" ? body.email : "",
      role: typeof body.role === "string" ? body.role : undefined,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/invites/:inviteId/revoke", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await revokeInvite(user.id, c.req.param("workspaceId"), c.req.param("inviteId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/invites/:inviteId/reissue", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await resendInvite({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      inviteId: c.req.param("inviteId"),
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/invites/:inviteId", async (c) => {
  try {
    return c.json(await previewInvite(c.req.param("inviteId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/invites/:inviteId/accept", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await acceptInvite({
      inviteId: c.req.param("inviteId"),
      userId: user.id,
      email: user.email ?? null,
      emailConfirmed: Boolean(user.email_confirmed_at),
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/loops/:loopId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const url = new URL(c.req.url);
    return c.json(await listLoopDetail({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      loopId: c.req.param("loopId"),
      runsLimit: url.searchParams.has("runs_limit") ? Number(url.searchParams.get("runs_limit")) : undefined,
      runsOffset: url.searchParams.has("runs_offset") ? Number(url.searchParams.get("runs_offset")) : undefined,
      includeRunId: url.searchParams.get("run"),
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/checklist-images", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    await assertCanSeeTask(user.id, c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json(await checklistImagesView(c.req.param("workspaceId"), c.req.param("taskId")));
  } catch (error) {
    return toolError(c, error);
  }
});

function mailQuery(url: URL): MailQuery {
  const type = url.searchParams.get("type") || "";
  return {
    folder: url.searchParams.get("folder") === "trash" ? "trash" : "inbox",
    unread: url.searchParams.get("unread") === "1",
    needsAction: url.searchParams.get("needs_action") === "1",
    starred: url.searchParams.get("starred") === "1",
    approvals: url.searchParams.get("approvals") === "1",
    fromAgent: url.searchParams.get("from_agent") === "1",
    type: isInboxType(type) ? type : null,
    loopId: url.searchParams.get("loop") || null,
    agentId: url.searchParams.get("agent") || null,
    from: url.searchParams.get("from") || null,
    to: url.searchParams.get("to") || null,
    q: url.searchParams.get("q") || "",
    sort: url.searchParams.get("sort") === "oldest" ? "oldest" : "newest",
    page: Number(url.searchParams.get("page") || "1"),
    itemKey: url.searchParams.get("key") || null,
  };
}

api.get("/workspaces/:workspaceId/inbox", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listInbox(user.id, c.req.param("workspaceId"), mailQuery(new URL(c.req.url))));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/inbox/summary", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json({ unread: await inboxUnreadCount(user.id, c.req.param("workspaceId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/inbox/state", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const keys = Array.isArray(body.item_keys) ? body.item_keys.filter((key: unknown): key is string => typeof key === "string") : typeof body.item_key === "string" ? [body.item_key] : [];
  try {
    const workspaceId = c.req.param("workspaceId");
    if (body.action === "read" || body.action === "unread") {
      const items = [];
      for (const key of keys) items.push(await setInboxRead(user.id, workspaceId, key, body.action === "read"));
      return c.json({ items });
    }
    if (body.action === "star" || body.action === "unstar") {
      const items = [];
      for (const key of keys) items.push(await setInboxStar(user.id, workspaceId, key, body.action === "star"));
      return c.json({ items });
    }
    if (body.action === "delete") return c.json(await deleteInboxItems(user.id, workspaceId, keys));
    if (body.action === "restore") return c.json(await restoreInboxItems(user.id, workspaceId, keys));
    if (body.action === "empty_trash") return c.json(await emptyInboxTrash(user.id, workspaceId));
    return c.json({ error: "Choose an inbox action" }, 400);
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/inbox/reads", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json({ reads: await listInboxReads(user.id, c.req.param("workspaceId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/inbox/reads", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const saved = await markInboxRead(user.id, c.req.param("workspaceId"), typeof body.item_key === "string" ? body.item_key : "");
    return c.json(saved);
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/loop-approvals", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ approvals: await listOpenApprovals(c.req.param("workspaceId"), user.id) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const loop = await createNamedLoop({ userId: user.id, workspaceId: c.req.param("workspaceId"), name: typeof body.name === "string" ? body.name : "" });
    return c.json({ loop });
  } catch (error) {
    return toolError(c, error);
  }
});

api.on(["POST", "PATCH"], "/workspaces/:workspaceId/loops/:loopId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const raw = typeof body.name === "string" ? body.name : typeof body.title === "string" ? body.title : "";
  try {
    const loop = await renameLoop({ userId: user.id, workspaceId: c.req.param("workspaceId"), loopId: c.req.param("loopId"), name: raw });
    return c.json({ loop });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/steps", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const steps = Array.isArray(body.steps) ? body.steps : [];
  try {
    const saved = await saveLoopSteps({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      loopId: c.req.param("loopId"),
      steps: steps.flatMap((step) => {
        if (!step || typeof step !== "object") return [];
        const row = step as { kind?: unknown; title?: unknown; instructions?: unknown; agent_id?: unknown; expected_output?: unknown; output_spec?: unknown; completion_mode?: unknown; document_destination?: unknown; document_folder_id?: unknown; stage_done?: unknown; reviewer_ids?: unknown };
        if ((row.kind !== "agent" && row.kind !== "approval") || typeof row.title !== "string") return [];
        return [{
          kind: row.kind,
          title: row.title,
          instructions: typeof row.instructions === "string" ? row.instructions : undefined,
          agent_id: typeof row.agent_id === "string" ? row.agent_id : null,
          expected_output: typeof row.expected_output === "string" ? row.expected_output : undefined,
          output_spec: row.output_spec,
          completion_mode: row.completion_mode,
          document_destination: row.document_destination,
          document_folder_id: typeof row.document_folder_id === "string" ? row.document_folder_id : null,
          stage_done: Object.prototype.hasOwnProperty.call(row, "stage_done") ? row.stage_done : undefined,
          reviewer_ids: Array.isArray(row.reviewer_ids) ? row.reviewer_ids.filter((id): id is string => typeof id === "string" && id.length > 0) : undefined,
        }];
      }),
    });
    return c.json(saved);
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/output", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await readTaskOutput(user.id, c.req.param("workspaceId"), c.req.param("taskId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/contacts", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const taskId = c.req.param("taskId");
    const workspaceId = c.req.param("workspaceId");
    await assertCanSeeTask(user.id, workspaceId, taskId);
    return c.json({ contacts: await listTaskContacts(workspaceId, taskId), can_decide: userCanDecide(user.id, await decisionAssignees(workspaceId, taskId)) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/checklist", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    await assertCanSeeTask(user.id, c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json({ items: await listTaskChecklist(c.req.param("workspaceId"), c.req.param("taskId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/checklist", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const picks = Array.isArray(body.items)
    ? body.items.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as { id?: unknown; selected?: unknown };
        if (typeof row.id !== "string") return [];
        return [{ id: row.id, selected: row.selected === true }];
      })
    : [];
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ items: await saveTaskChecklistPicks(c.req.param("workspaceId"), c.req.param("taskId"), picks, user.id) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/files", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    await assertCanSeeTask(user.id, c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json({ files: await listTaskFiles(c.req.param("workspaceId"), c.req.param("taskId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/image-selects", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const taskId = c.req.param("taskId");
  const workspaceId = c.req.param("workspaceId");
  try {
    if (body.action === "approve") {
      const selectedIds = Array.isArray(body.selected) ? body.selected.filter((id): id is string => typeof id === "string") : [];
      return c.json({ items: await approveImageSelects({ userId: user.id, workspaceId, taskId, selectedIds }) });
    }
    const comments = Array.isArray(body.comments)
      ? body.comments.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const row = item as { id?: unknown; comment?: unknown };
          if (typeof row.id !== "string" || typeof row.comment !== "string") return [];
          return [{ id: row.id, comment: row.comment }];
        })
      : [];
    const saved = await saveImageSelectComments({ userId: user.id, workspaceId, taskId, comments });
    await requestRework({ userId: user.id, workspaceId, loopRunId: saved.loopRunId, stepPosition: saved.stepPosition, note: saved.note });
    return c.json({ items: saved.items, rework: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/image-selects", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const taskId = c.req.param("taskId");
    const workspaceId = c.req.param("workspaceId");
    await assertCanSeeTask(user.id, workspaceId, taskId);
    return c.json({ items: await listTaskImageSelects(workspaceId, taskId), can_decide: userCanDecide(user.id, await decisionAssignees(workspaceId, taskId)) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/emails", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const taskId = c.req.param("taskId");
    const workspaceId = c.req.param("workspaceId");
    await assertCanSeeTask(user.id, workspaceId, taskId);
    return c.json({ emails: await listTaskEmails(workspaceId, taskId), can_decide: userCanDecide(user.id, await decisionAssignees(workspaceId, taskId)) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/emails", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const decisions = Array.isArray(body.decisions)
    ? body.decisions.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as { id?: unknown; decision?: unknown; note?: unknown; to_name?: unknown; to_email?: unknown; subject?: unknown; body?: unknown; in_reply_to?: unknown; cc?: unknown };
        if (typeof row.id !== "string" || (row.decision !== "accepted" && row.decision !== "rejected")) return [];
        const cc = Array.isArray(row.cc)
          ? row.cc.flatMap((entry) => {
              if (!entry || typeof entry !== "object") return [];
              const address = entry as { name?: unknown; email?: unknown };
              if (typeof address.email !== "string") return [];
              return [{ name: typeof address.name === "string" ? address.name : null, email: address.email }];
            })
          : undefined;
        return [{
          id: row.id,
          decision: row.decision === "accepted" ? "accepted" as const : "rejected" as const,
          note: typeof row.note === "string" ? row.note : undefined,
          to_name: typeof row.to_name === "string" ? row.to_name : undefined,
          to_email: typeof row.to_email === "string" ? row.to_email : undefined,
          subject: typeof row.subject === "string" ? row.subject : undefined,
          body: typeof row.body === "string" ? row.body : undefined,
          in_reply_to: typeof row.in_reply_to === "string" ? row.in_reply_to : row.in_reply_to === null ? null : undefined,
          cc,
        }];
      })
    : [];
  try {
    return c.json(await saveEmailDecisions({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      decisions,
      continue: body.continue === true,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/contacts", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const decisions = Array.isArray(body.decisions)
    ? body.decisions.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as { id?: unknown; decision?: unknown; note?: unknown };
        if (typeof row.id !== "string" || (row.decision !== "accepted" && row.decision !== "rejected")) return [];
        const decision = row.decision === "accepted" ? "accepted" as const : "rejected" as const;
        return [{ id: row.id, decision, note: typeof row.note === "string" ? row.note : undefined }];
      })
    : [];
  try {
    return c.json(await saveContactDecisions({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      decisions,
      continue: body.continue === true,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/tasks/:taskId/vote", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    await assertCanSeeTask(user.id, c.req.param("workspaceId"), c.req.param("taskId"));
    return c.json(await readVoteView(user.id, c.req.param("workspaceId"), c.req.param("taskId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/tasks/:taskId/vote", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const ranking = Array.isArray(body.ranking) ? body.ranking.filter((id): id is string => typeof id === "string") : undefined;
  const tieChoice = typeof body.tie_choice === "string" ? body.tie_choice : undefined;
  try {
    const workspaceId = c.req.param("workspaceId");
    const taskId = c.req.param("taskId");
    await requireMembership(user.id, workspaceId);
    await assertCanSeeTask(user.id, workspaceId, taskId);
    const source = await listSourceTask(workspaceId, taskId);
    if (source.id !== taskId) await assertCanSeeTask(user.id, workspaceId, source.id);
    if (!source.loop_run_id) throw new HubError("This vote is not attached to a loop", 409);
    const approval = await db.from("loop_approvals").select("id").eq("workspace_id", workspaceId).eq("previous_task_id", source.id).eq("status", "open").maybeSingle();
    if (approval.error) throw new HubError(approval.error.message, 500);
    const approvalId = (approval.data as { id?: string } | null)?.id;
    if (!approvalId) throw new HubError("This review is already closed", 409);
    const saved = await submitVote({ userId: user.id, workspaceId, approvalId, ranking, tieChoice });
    if (saved.status === "ready" || saved.phase === "decided") {
      const closed = await closeDecidedVote(user.id, workspaceId, approvalId);
      return c.json({ ...saved, ...closed });
    }
    return c.json(saved);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-approvals/:approvalId/vote", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const ranking = Array.isArray(body.ranking) ? body.ranking.filter((id): id is string => typeof id === "string") : undefined;
  const tieChoice = typeof body.tie_choice === "string" ? body.tie_choice : undefined;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const saved = await submitVote({ userId: user.id, workspaceId: c.req.param("workspaceId"), approvalId: c.req.param("approvalId"), ranking, tieChoice });
    if (saved.status === "ready" || saved.phase === "decided") {
      const closed = await closeDecidedVote(user.id, c.req.param("workspaceId"), c.req.param("approvalId"));
      return c.json({ ...saved, ...closed });
    }
    return c.json(saved);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-approvals/:approvalId/approve", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = c.req.header("content-type")?.includes("json") ? await readJson(c) : {};
  if (body instanceof Response) return body;
  const picks = Array.isArray((body as { items?: unknown }).items) ? ((body as { items: { id: string; selected?: boolean; note?: string; edited_title?: string; edited_body?: string }[] }).items) : undefined;
  try {
    return c.json(await approveLoopApproval({ userId: user.id, workspaceId: c.req.param("workspaceId"), approvalId: c.req.param("approvalId"), picks }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-deliveries/:taskId/dismiss", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await dismissLoopDelivery({ userId: user.id, workspaceId: c.req.param("workspaceId"), taskId: c.req.param("taskId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-deliveries/:taskId/changes", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await requestLoopDeliveryChanges({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      note: typeof body.note === "string" ? body.note : "",
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-reworks", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(
      await requestRework({
        userId: user.id,
        workspaceId: c.req.param("workspaceId"),
        loopRunId: typeof body.loop_run_id === "string" ? body.loop_run_id : "",
        stepPosition: typeof body.step_position === "number" ? body.step_position : Number(body.step_position),
        note: typeof body.note === "string" ? body.note : "",
      }),
    );
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/steps/:position/instructions", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await reviseLoopStepInstructions({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      loopId: c.req.param("loopId"),
      position: Number(c.req.param("position")),
      instructions: typeof body.instructions === "string" ? body.instructions : "",
      loopRunId: typeof body.loop_run_id === "string" ? body.loop_run_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/files/:fileId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json({ file: await getWorkspaceFile(user.id, c.req.param("workspaceId"), c.req.param("fileId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/board-tasks/:taskId/files", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json({ files: await listBoardTaskFiles(user.id, c.req.param("workspaceId"), c.req.param("taskId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/files/:fileId/comments", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const comment = await addFileComment({
      workspaceId: c.req.param("workspaceId"),
      fileId: c.req.param("fileId"),
      body: typeof body.body === "string" ? body.body : "",
      anchor: body.anchor,
      userId: user.id,
      parentId: typeof body.parent_id === "string" ? body.parent_id : null,
      viewer: { userId: user.id },
    });
    return c.json({ comment });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/comments/:commentId/resolve", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const comment = await setCommentResolved(c.req.param("workspaceId"), c.req.param("commentId"), body.resolved !== false, { userId: user.id });
    return c.json({ comment });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/files/:fileId/comments", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ comments: await listFileComments(c.req.param("workspaceId"), c.req.param("fileId"), { userId: user.id }) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loop-approvals/:approvalId/respond", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(
      await respondToLoopApproval({
        userId: user.id,
        workspaceId: c.req.param("workspaceId"),
        approvalId: c.req.param("approvalId"),
        response: typeof body.response === "string" ? body.response : "",
      }),
    );
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/analytics/check-ins", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ estimates: await listCheckInEstimates(c.req.param("workspaceId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/document-folders", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json({ folders: await listFoldersFor(user.id, c.req.param("workspaceId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/document-folders", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await createFolder({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      name: typeof body.name === "string" ? body.name : "",
      parentId: typeof body.parent_id === "string" ? body.parent_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/document-folders/:folderId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await updateFolder({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      folderId: c.req.param("folderId"),
      name: typeof body.name === "string" ? body.name : undefined,
      parentId: body.parent_id === null ? null : typeof body.parent_id === "string" ? body.parent_id : undefined,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/document-folders/:folderId/delete", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await deleteFolder({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      folderId: c.req.param("folderId"),
      confirm: body.confirm === true,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/:documentId/folder", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await moveDocument({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      documentId: c.req.param("documentId"),
      folderId: typeof body.folder_id === "string" ? body.folder_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/knowledge", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await knowledgeLibrary(c.req.param("workspaceId"), c.req.query("q") ?? "", user.id));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/general", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await createGeneralSection({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      title: typeof body.title === "string" ? body.title : "",
      markdown: typeof body.markdown === "string" ? body.markdown : "",
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/general/reorder", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    return c.json(await reorderGeneralSections(user.id, c.req.param("workspaceId"), ids));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/general/import-facts", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await importFactsToGeneral(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/general/:documentId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await updateGeneralSection({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      documentId: c.req.param("documentId"),
      title: typeof body.title === "string" ? body.title : "",
      markdown: typeof body.markdown === "string" ? body.markdown : "",
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/knowledge/general/:documentId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await deleteGeneralSection(user.id, c.req.param("workspaceId"), c.req.param("documentId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/knowledge/pending", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ versions: await listPendingKnowledge(c.req.param("workspaceId"), user.id) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/knowledge/:documentId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const version = Number(c.req.query("version") ?? "");
    return c.json(await readKnowledge(c.req.param("workspaceId"), c.req.param("documentId"), Number.isFinite(version) && version > 0 ? version : undefined, user.id));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const requested = typeof body.folder_id === "string" ? body.folder_id : null;
    const folderId = requested === "personal" ? await ensurePersonalFolder(c.req.param("workspaceId"), user.id) : requested;
    return c.json(await createKnowledge({
      workspaceId: c.req.param("workspaceId"),
      title: typeof body.title === "string" ? body.title : "",
      description: typeof body.description === "string" ? body.description : "",
      markdown: typeof body.markdown === "string" ? body.markdown : "",
      summary: typeof body.summary === "string" ? body.summary : undefined,
      source: "manual",
      userId: user.id,
      folderId,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/upload", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    const base64 = typeof body.content_base64 === "string" ? body.content_base64 : "";
    const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
    return c.json(await uploadKnowledge({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      title: typeof body.title === "string" ? body.title : "",
      filename: typeof body.filename === "string" ? body.filename : "upload",
      mime: typeof body.media_type === "string" ? body.media_type : "",
      bytes,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/promote", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await promoteFileToKnowledge({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      fileId: typeof body.file_id === "string" ? body.file_id : "",
      title: typeof body.title === "string" ? body.title : undefined,
      documentId: typeof body.document_id === "string" ? body.document_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/:documentId/versions", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await addKnowledgeVersion({
      workspaceId: c.req.param("workspaceId"),
      documentId: c.req.param("documentId"),
      markdown: typeof body.markdown === "string" ? body.markdown : "",
      summary: typeof body.summary === "string" ? body.summary : undefined,
      source: "manual",
      userId: user.id,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/versions/:versionId/approve", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await approveKnowledgeVersion(user.id, c.req.param("workspaceId"), c.req.param("versionId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/versions/:versionId/reject", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await rejectKnowledgeVersion(user.id, c.req.param("workspaceId"), c.req.param("versionId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/knowledge/associations", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await saveAssociation({
      workspaceId: c.req.param("workspaceId"),
      documentId: typeof body.document_id === "string" ? body.document_id : "",
      entityType: typeof body.entity_type === "string" ? body.entity_type : "",
      entityId: typeof body.entity_id === "string" ? body.entity_id : "",
      retrievalMode: typeof body.retrieval_mode === "string" ? body.retrieval_mode : "",
      pinnedVersionId: typeof body.pinned_version_id === "string" ? body.pinned_version_id : null,
      viewerId: user.id,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/knowledge/associations/:associationId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await removeAssociation(c.req.param("workspaceId"), c.req.param("associationId"), user.id));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/build", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const coverage = Array.isArray(body.coverage) ? body.coverage.filter((item: unknown) => typeof item === "string") : [];
  try {
    return c.json(await createDesignBuild({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: typeof body.agent_id === "string" ? body.agent_id : "",
      repoUrl: typeof body.repo_url === "string" ? body.repo_url : "",
      branch: typeof body.branch === "string" ? body.branch : null,
      folder: typeof body.folder === "string" ? body.folder : null,
      coverage,
      systemId: typeof body.system_id === "string" ? body.system_id : null,
      name: typeof body.name === "string" ? body.name : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/design-systems/versions/:versionId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json(await readDesignVersion(c.req.param("workspaceId"), c.req.param("versionId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/versions/:versionId/publish", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const loaded = await readDesignVersion(c.req.param("workspaceId"), c.req.param("versionId"));
    return c.json(await publishDesignBuild({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: String((loaded.version as { build_task_id?: string }).build_task_id ?? ""),
      makeDefault: body.make_default === true,
      summary: typeof body.summary === "string" ? body.summary : "Published",
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/design-systems", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ systems: await listDesignSystems(c.req.param("workspaceId")) });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/:systemId/default", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await setDefaultDesignSystem({ userId: user.id, workspaceId: c.req.param("workspaceId"), id: c.req.param("systemId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/design-systems/:systemId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await deleteDesignSystem({ userId: user.id, workspaceId: c.req.param("workspaceId"), id: c.req.param("systemId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await saveDesignSystem({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      id: typeof body.id === "string" ? body.id : null,
      name: typeof body.name === "string" ? body.name : "",
      payload: body.payload,
      merge: body.merge === true,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/:systemId/logos", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await saveDesignLogo({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      designSystemId: c.req.param("systemId"),
      name: typeof body.name === "string" ? body.name : "",
      description: typeof body.description === "string" ? body.description : "",
      useInstructions: typeof body.use_instructions === "string" ? body.use_instructions : "",
      usage: body.usage,
      filename: typeof body.filename === "string" ? body.filename : "",
      contentBase64: typeof body.content_base64 === "string" ? body.content_base64 : "",
      mediaType: typeof body.media_type === "string" ? body.media_type : "",
      isPrimary: body.is_primary === true,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/:systemId/logos/reorder", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
  try {
    return c.json(await reorderDesignLogos({ userId: user.id, workspaceId: c.req.param("workspaceId"), designSystemId: c.req.param("systemId"), ids }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/:systemId/logos/:logoId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await updateDesignLogo({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      logoId: c.req.param("logoId"),
      name: typeof body.name === "string" ? body.name : null,
      description: typeof body.description === "string" ? body.description : null,
      useInstructions: typeof body.use_instructions === "string" ? body.use_instructions : null,
      usage: body.usage,
      isPrimary: body.is_primary === true,
      filename: typeof body.filename === "string" ? body.filename : null,
      contentBase64: typeof body.content_base64 === "string" ? body.content_base64 : null,
      mediaType: typeof body.media_type === "string" ? body.media_type : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/design-systems/:systemId/logos/:logoId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await deleteDesignLogo({ userId: user.id, workspaceId: c.req.param("workspaceId"), logoId: c.req.param("logoId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/conversations", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listConversationsForUser(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/conversations/:conversationId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await conversationForUser(user.id, c.req.param("workspaceId"), c.req.param("conversationId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/conversations/:conversationId/reply", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await replyAsUser(user.id, c.req.param("workspaceId"), c.req.param("conversationId"), typeof body.body === "string" ? body.body : ""));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/conversations/:conversationId/close", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await closeConversation(user.id, c.req.param("workspaceId"), c.req.param("conversationId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/conversations/:conversationId/decision", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const decision = body.decision === "approved" || body.decision === "declined" ? body.decision : null;
  if (!decision) return c.json({ error: "Choose approved or declined." }, 400);
  try {
    return c.json(await decideApproval(user.id, c.req.param("workspaceId"), c.req.param("conversationId"), decision));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/conversations/:conversationId/allow-delegate", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await approveCrossOwnerDelegate(user.id, c.req.param("workspaceId"), c.req.param("conversationId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/contact-grants", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await listGrants(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/contact-grants", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const allowed = Array.isArray(body.allowed_types) ? body.allowed_types.filter((item): item is "inform" | "ask" | "delegate" | "approve" => item === "inform" || item === "ask" || item === "delegate" || item === "approve") : [];
  try {
    return c.json(await upsertGrant(user.id, c.req.param("workspaceId"), {
      fromAgentId: typeof body.from_agent_id === "string" ? body.from_agent_id : "",
      toAgentId: typeof body.to_agent_id === "string" ? body.to_agent_id : "",
      allowedTypes: allowed,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/contact-grants/:grantId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await deleteGrant(user.id, c.req.param("workspaceId"), c.req.param("grantId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/design-systems/share", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  if (typeof body.agent_id !== "string") return c.json({ error: "Choose an assistant" }, 400);
  try {
    return c.json(await issueDesignShare({ userId: user.id, workspaceId: c.req.param("workspaceId"), agentId: body.agent_id }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/agents/:agentId/self-tasks", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await requireMembership(user.id, c.req.param("workspaceId"));
    return c.json({ templates: selfTaskTemplates() });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/self-tasks", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const template = body.template === "system_health_check" ? "system_health_check" : body.template === "system_capability_sync" ? "system_capability_sync" : null;
  if (!template) return c.json({ error: "Choose a self-task" }, 400);
  try {
    return c.json(await issueSelfTask({ userId: user.id, workspaceId: c.req.param("workspaceId"), agentId: c.req.param("agentId"), template: template as SelfTaskId }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/schedule", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const kind = body.kind;
  const kinds: ScheduleKind[] = ["manual", "hourly", "every_n_hours", "daily", "weekly", "cron"];
  if (typeof kind !== "string" || !kinds.includes(kind as ScheduleKind)) return c.json({ error: "Choose a schedule" }, 400);
  const days = Array.isArray(body.days) ? body.days.filter((day): day is number => typeof day === "number") : null;
  try {
    return c.json(
      await saveLoopSchedule({
        userId: user.id,
        workspaceId: c.req.param("workspaceId"),
        loopId: c.req.param("loopId"),
        schedule: {
          kind: kind as ScheduleKind,
          interval: typeof body.interval === "number" ? body.interval : null,
          time: typeof body.time === "string" ? body.time : null,
          days,
          timezone: typeof body.timezone === "string" ? body.timezone : "Europe/London",
          cron: typeof body.cron === "string" ? body.cron : null,
          overlap: body.overlap === "stack" ? "stack" : body.overlap === "wait" ? "wait" : undefined,
          maxQueued: typeof body.max_queued === "number" ? body.max_queued : undefined,
        },
      }),
    );
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/design-system", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(await setLoopDesignSystem({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      loopId: c.req.param("loopId"),
      designSystemId: typeof body.design_system_id === "string" ? body.design_system_id : null,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/archive", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await archiveLoop({ userId: user.id, workspaceId: c.req.param("workspaceId"), loopId: c.req.param("loopId") }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/loops/:loopId/pause", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    return c.json(
      await setLoopPaused({
        userId: user.id,
        workspaceId: c.req.param("workspaceId"),
        loopId: c.req.param("loopId"),
        paused: body.paused !== false,
      }),
    );
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/human/loops/:id/run", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await startLoop(c.req.param("id"), { userId: user.id }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/api-keys", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((item): item is string => typeof item === "string") : [];
  try {
    const created = await createAgentWithKey({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      name: typeof body.name === "string" ? body.name : "",
      provider: typeof body.provider === "string" ? body.provider : undefined,
      mode: typeof body.mode === "string" ? body.mode : undefined,
      preset: typeof body.preset === "string" ? body.preset : undefined,
      capabilities,
      model: typeof body.model === "string" ? body.model : null,
      systemPrompt: typeof body.system_prompt === "string" ? body.system_prompt : null,
    });
    return c.json({ agent: publicAgent(created.agent), api_key: created.apiKey });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/agents/:id/avatar", (c) => serveAgentAvatar(c.req.raw, c.req.param("id")));

api.post("/workspaces/:workspaceId/agents/:agentId/avatar", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const agent = await updateAgentAvatar({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      websiteUrl: body.website_url === undefined ? undefined : typeof body.website_url === "string" ? body.website_url : null,
      imageUrl: body.image_url === undefined ? undefined : typeof body.image_url === "string" ? body.image_url : null,
      refresh: body.refresh === true,
    });
    return c.json({ agent: publicAgent(agent), avatar_url: agent.avatar_url, avatar_source: agent.avatar_source });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/avatar/upload", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const declared = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (declared === "image/svg+xml" || declared === "text/xml" || declared === "application/xml" || declared === "text/html") {
    return c.json({ error: "SVG images are not accepted. Use a PNG, JPEG, WebP, or GIF." }, 400);
  }
  const length = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(length) && length > UPLOAD_MAX_BYTES) return c.json({ error: "Image must be 256KB or smaller" }, 413);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  try {
    const agent = await uploadAgentAvatar({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      bytes,
    });
    return c.json({ avatar_url: agent.avatar_url, avatar_source: agent.avatar_source });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/merge-duplicates", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const kv = c.env.OAUTH_KV;
  try {
    const result = await mergeDuplicateAgents({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      deleteAvatar: kv ? async (agentId) => { await kv.delete(avatarCacheKey(agentId)); } : undefined,
    });
    return c.json(result);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/avatar-task", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const task = await createAvatarTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
    });
    return c.json(task);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/avatar/remove", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const agent = await removeCustomAvatar({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
    });
    return c.json({ avatar_url: agent.avatar_url, avatar_source: agent.avatar_source });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/avatars/backfill", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const oauth = c.env.OAUTH_PROVIDER;
  try {
    const result = await backfillAgentAvatars({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      lookupClient: oauth ? (clientId) => oauth.lookupClient(clientId) : undefined,
    });
    return c.json(result);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agent-access/:accessId/approve", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await approveProductAccess({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      accessId: c.req.param("accessId"),
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/agents/:agentId/disconnect", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await disconnectProductAgent({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      revoker: c.env.OAUTH_PROVIDER,
    }));
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/agents/:agentId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const kv = c.env.OAUTH_KV;
  const oauth = c.env.OAUTH_PROVIDER;
  try {
    const result = await deleteDeactivatedAgent({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      agentId: c.req.param("agentId"),
      revoker: oauth,
      deleteAvatar: kv ? async (agentId) => { await kv.delete(avatarCacheKey(agentId)); } : undefined,
    });
    return c.json(result);
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const title = typeof body.title === "string" ? body.title : "";
    const details = typeof body.details === "string" ? body.details.trim() : "";
    const brief = typeof body.brief === "string" && body.brief.trim() ? body.brief : details || title;
    const task = await createHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      title,
      brief,
      dueAt: dueInput(body.due_at),
      requiresReview: body.requires_review === true,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId/assign", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const self = body.self === true;
    const agentId = typeof body.agent_id === "string" ? body.agent_id : "";
    if (self && agentId) return c.json({ error: "Choose yourself or an assistant, not both" }, 400);
    const task = await moveHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      self,
      agentId: self ? null : agentId,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId/unassign", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const task = await moveHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      unassigned: true,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId/complete", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const task = await finishHumanTask({
      userId: user.id,
      email: user.email,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      summary: typeof body.result_note === "string" ? body.result_note : typeof body.summary === "string" ? body.summary : undefined,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId/changes", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const task = await sendHumanTaskBack({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      note: typeof body.note === "string" ? body.note : "",
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId/dismiss", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const task = await dismissHumanTask({ userId: user.id, workspaceId: c.req.param("workspaceId"), taskId: c.req.param("taskId") });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/board/:taskId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  try {
    const task = await editHumanTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
      title: typeof body.title === "string" ? body.title : undefined,
      brief: typeof body.details === "string" ? body.details : typeof body.brief === "string" ? body.brief : undefined,
      dueAt: body.due_at === undefined ? undefined : dueInput(body.due_at),
      requiresReview: typeof body.requires_review === "boolean" ? body.requires_review : undefined,
    });
    return c.json({ task });
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/board/:taskId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const result = await deleteWorkspaceTask({ userId: user.id, workspaceId: c.req.param("workspaceId"), taskId: c.req.param("taskId") });
    return c.json(result);
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/tasks/:taskId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const result = await deleteWorkspaceTask({
      userId: user.id,
      workspaceId: c.req.param("workspaceId"),
      taskId: c.req.param("taskId"),
    });
    return c.json(result);
  } catch (error) {
    return toolError(c, error);
  }
});

api.delete("/workspaces/:workspaceId/api-keys/:agentId", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    await revokeAgentKey(user.id, c.req.param("workspaceId"), c.req.param("agentId"));
    return c.json({ ok: true });
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/session", async (c) => {
  const token = bearerFrom(c.req.raw);
  if (!token || token.length > 8192 || /\s/.test(token)) return c.json({ error: "Missing session token" }, 401);
  const origin = c.req.header("origin");
  const expected = new URL(c.req.url).origin;
  if (origin && origin !== "null" && origin !== expected) return c.json({ error: "Forbidden" }, 403);
  if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "Forbidden" }, 403);
  try {
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) return c.json({ error: "Invalid session" }, 401);
  } catch (error) {
    if (error instanceof ConfigError) return c.json({ error: "Server is not configured" }, 500);
    console.error(JSON.stringify({ message: "session cookie rejected", name: error instanceof Error ? error.name : "unknown" }));
    return c.json({ error: "Could not check sign-in" }, 502);
  }
  c.header("set-cookie", sessionCookie(token, c.req.raw));
  return c.body(null, 204);
});

api.delete("/session", (c) => {
  c.header("set-cookie", clearSessionCookie(c.req.raw));
  return c.body(null, 204);
});

api.post("/issues", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  const body = await readJson(c);
  if (body instanceof Response) return body;
  const context = body.context && typeof body.context === "object" && !Array.isArray(body.context) ? body.context as Record<string, unknown> : {};
  try {
    const saved = await createIssue({
      userId: user.id,
      workspaceId: typeof body.workspace_id === "string" ? body.workspace_id : "",
      title: typeof body.title === "string" ? body.title : "",
      description: typeof body.description === "string" ? body.description : "",
      type: typeof body.type === "string" ? body.type : "",
      severity: typeof body.severity === "string" ? body.severity : "",
      pageUrl: typeof body.page_url === "string" ? body.page_url : "",
      context,
      imageBase64: typeof body.image_base64 === "string" ? body.image_base64 : null,
    });
    return c.json(saved, 201);
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/issues", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    const reports = await listMyIssues(user.id, c.req.query("workspace") ?? "");
    return c.json({ reports });
  } catch (error) {
    return toolError(c, error);
  }
});

api.get("/workspaces/:workspaceId/billing", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await billingView(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/billing/checkout", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await startCheckout(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/workspaces/:workspaceId/billing/portal", async (c) => {
  const user = await authenticateUser(c.req.raw);
  if (user instanceof Response) return user;
  try {
    return c.json(await startPortal(user.id, c.req.param("workspaceId")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.post("/stripe/webhook", async (c) => {
  try {
    const payload = await c.req.text();
    return c.json(await receiveStripeWebhook(payload, c.req.header("stripe-signature")));
  } catch (error) {
    return toolError(c, error);
  }
});

api.all("*", (c) => c.json({ error: "Not found" }, 404));

app.route("/api", api);

app.on(["GET", "POST"], "/authorize", (c) => handleAuthorize(c));

app.all("/mcp", async (c) => {
  const length = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY) return c.json({ error: "Payload too large" }, 413);
  return withRequestCache(async () => {
    const agent = await authenticateAgent(c.req.raw);
    if (agent instanceof Response) return agent;
    return handleMcp(c.req.raw, agent);
  });
});

app.notFound((c) => c.env.ASSETS.fetch(c.req.raw));

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | Response> {
  const text = await c.req.text();
  const cap = c.req.path.endsWith("/issues") ? ISSUE_BODY : MAX_BODY;
  if (text.length > cap) return c.json({ error: "Payload too large" }, 413);
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    return {};
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
}

function dueInput(value: unknown): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value : null;
}

async function closeDecidedVote(userId: string, workspaceId: string, approvalId: string) {
  try {
    return await approveLoopApproval({ userId, workspaceId, approvalId });
  } catch (error) {
    if (error instanceof HubError && error.status === 404) return { status: "approved" as const };
    throw error;
  }
}

function toolError(c: Context<AppEnv>, error: unknown): Response {
  const status = error instanceof HubError ? error.status : 400;
  const message = error instanceof Error ? error.message : "Request failed";
  return c.json({ error: message }, status as 400);
}

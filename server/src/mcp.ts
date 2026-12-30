import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { defaultIconPath, resolveAgentIcon } from "../../shared/agent-icons.js";
import { waitUntil } from "./context.js";
import { db } from "./db.js";
import { listMcpEvents, McpEventsError, subscribeMcpEvent, unsubscribeMcpEvent } from "./mcp-events.js";
import { runTool, tools } from "./tools.js";
import type { Agent } from "./types.js";

const MAX_BODY = 5 * 1024 * 1024;
const EVENT_METHODS = new Set(["events/list", "events/subscribe", "events/unsubscribe"]);

function buildServer(agent: Agent): McpServer {
  const server = new McpServer({ name: "agent-hub", version: "0.1.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { title: tool.name.replace(/_/g, " "), description: tool.description, inputSchema: tool.shape },
      async (args: Record<string, unknown>) => {
        try {
          const out = await runTool(agent, tool.name, args);
          return { content: [{ type: "text" as const, text: JSON.stringify(out, null, 2) }] };
        } catch (e) {
          return { isError: true, content: [{ type: "text" as const, text: (e as Error).message }] };
        }
      },
    );
  }
  return server;
}

/**
 * Identity of one connector inside a workspace, for one person.
 * A dynamic client id changes every registration, so it is not the key.
 * The key is the normalized client name plus the public host the client
 * actually belongs to (client_uri, then website, then an https client id,
 * then a non-loopback redirect). Null when either part is missing, and
 * those approvals still insert a new row.
 */
function noteMcpClient(request: Request, agent: Agent): void {
  if (!agent.workspace_id || agent.avatar_source === "upload") return;
  waitUntil(
    request
      .clone()
      .text()
      .then(async (text) => {
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          return;
        }
        const messages = Array.isArray(payload) ? payload : [payload];
        for (const message of messages) {
          if (!message || typeof message !== "object") continue;
          const record = message as { method?: string; params?: { clientInfo?: { name?: string } } };
          if (record.method !== "initialize") continue;
          const clientName = record.params?.clientInfo?.name?.trim();
          if (!clientName) continue;
          const iconKey = resolveAgentIcon({
            name: agent.name,
            mcpClientName: clientName,
            clientUri: agent.client_uri,
            clientId: agent.oauth_client_id,
            websiteUrl: agent.website_url,
            connectionKey: agent.connection_key,
            provider: agent.provider,
          });
          if (iconKey === agent.icon_key && agent.avatar_url === defaultIconPath(iconKey)) return;
          const updated = await db
            .from("agents")
            .update({ icon_key: iconKey, avatar_url: defaultIconPath(iconKey) })
            .eq("id", agent.id)
            .eq("workspace_id", agent.workspace_id);
          if (updated.error) {
            console.error(JSON.stringify({ message: "client icon update failed", agentId: agent.id, error: updated.error.message }));
          }
        }
      })
      .catch((error: unknown) => {
        console.error(JSON.stringify({ message: "client icon update failed", agentId: agent.id, error: error instanceof Error ? error.message : String(error) }));
      }),
  );
}

type JsonRpc = { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };

function parseMessages(text: string): JsonRpc[] | null {
  try {
    const payload = JSON.parse(text) as unknown;
    const messages = Array.isArray(payload) ? payload : [payload];
    return messages.filter((item): item is JsonRpc => Boolean(item) && typeof item === "object");
  } catch {
    return null;
  }
}

function jsonRpcResult(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, result });
}

function jsonRpcError(id: unknown, code: number, message: string, data?: Record<string, unknown>): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
}

async function handleEventMethod(agent: Agent, message: JsonRpc): Promise<Response> {
  const params = message.params ?? {};
  try {
    if (message.method === "events/list") return jsonRpcResult(message.id, await listMcpEvents(agent, params.cursor));
    if (message.method === "events/subscribe") return jsonRpcResult(message.id, await subscribeMcpEvent(agent, params));
    return jsonRpcResult(message.id, await unsubscribeMcpEvent(agent, params));
  } catch (error) {
    if (error instanceof McpEventsError) return jsonRpcError(message.id, error.code, error.message, error.data);
    console.error(JSON.stringify({ message: "mcp events error", error: error instanceof Error ? error.message : String(error) }));
    return jsonRpcError(message.id, -32603, "Event request failed");
  }
}

function patchCapabilities(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const record = payload as { result?: { capabilities?: Record<string, unknown> } };
  if (!record.result || typeof record.result !== "object") return payload;
  record.result.capabilities = { ...(record.result.capabilities ?? {}), events: {} };
  return record;
}

async function patchInitializeResponse(response: Response): Promise<Response> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("application/json")) {
    try {
      const patched = patchCapabilities(JSON.parse(text));
      return new Response(JSON.stringify(patched), { status: response.status, headers: response.headers });
    } catch {
      return new Response(text, { status: response.status, headers: response.headers });
    }
  }
  const patched = text.replace(/data: ({.*})/g, (_match, json: string) => {
    try {
      return `data: ${JSON.stringify(patchCapabilities(JSON.parse(json)))}`;
    } catch {
      return `data: ${json}`;
    }
  });
  return new Response(patched, { status: response.status, headers: response.headers });
}

/**
 * Stateless Streamable HTTP endpoint: one server and transport per request.
 * WebStandardStreamableHTTPServerTransport speaks Request/Response, which is
 * what the Workers runtime (and the Node wrapper inside the MCP SDK) uses.
 * MCP Events methods are handled here because SDK 1.x does not implement them.
 */
export async function handleMcp(request: Request, agent: Agent): Promise<Response> {
  noteMcpClient(request, agent);
  const cloned = request.method === "POST" ? request.clone() : null;
  if (cloned) {
    const text = await cloned.text();
    const messages = parseMessages(text);
    if (messages?.length === 1 && messages[0].method && EVENT_METHODS.has(messages[0].method)) {
      return handleEventMethod(agent, messages[0]);
    }
    const initialize = Boolean(messages?.some((message) => message.method === "initialize"));
    const server = buildServer(agent);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      maxRequestBodySize: MAX_BODY,
    });
    try {
      await server.connect(transport);
      const replay = new Request(request.url, { method: request.method, headers: request.headers, body: text });
      const response = await transport.handleRequest(replay);
      return initialize ? patchInitializeResponse(response) : response;
    } catch (error) {
      console.error(JSON.stringify({ message: "mcp error", error: error instanceof Error ? error.message : String(error) }));
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
      return Response.json({ error: "MCP error" }, { status: 500 });
    }
  }
  const server = buildServer(agent);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_BODY,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (error) {
    console.error(JSON.stringify({ message: "mcp error", error: error instanceof Error ? error.message : String(error) }));
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
    return Response.json({ error: "MCP error" }, { status: 500 });
  }
}

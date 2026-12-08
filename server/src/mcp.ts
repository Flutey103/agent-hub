import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { defaultIconPath, resolveAgentIcon } from "../../shared/agent-icons.js";
import { waitUntil } from "./context.js";
import { db } from "./db.js";
import { runTool, tools } from "./tools.js";
import type { Agent } from "./types.js";

const MAX_BODY = 5 * 1024 * 1024;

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
 * Stateless Streamable HTTP endpoint: one server and transport per request.
 * WebStandardStreamableHTTPServerTransport speaks Request/Response, which is
 * what the Workers runtime (and the Node wrapper inside the MCP SDK) uses.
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

export async function handleMcp(request: Request, agent: Agent): Promise<Response> {
  noteMcpClient(request, agent);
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

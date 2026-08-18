/**
 * Construcción del servidor MCP y registro de todos los tools.
 *
 * En modo stateless se crea una instancia por petición HTTP, de forma que cada tool
 * conoce la identidad del dev y el requestId de esa petición concreta.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { EngApiClient, RequestContext } from "./client/engApiClient.js";
import { registerArgoCdTools } from "./tools/argocd.js";
import { registerBitbucketTools } from "./tools/bitbucket.js";
import { registerConfluenceTools } from "./tools/confluence.js";
import { registerJiraTools } from "./tools/jira.js";
import type { ToolDeps } from "./tools/shared.js";

export const SERVER_NAME = "mcp-server";
export const SERVER_VERSION = "0.1.0";

/**
 * Registro central de familias de tools.
 * Para añadir un servicio nuevo: crea `src/tools/<servicio>.ts` con su
 * `register<Servicio>Tools(server, deps)` y añádelo a esta lista. Nada más.
 */
const TOOL_REGISTRARS: readonly ((server: McpServer, deps: ToolDeps) => void)[] = [
  registerBitbucketTools,
  registerJiraTools,
  registerConfluenceTools,
  registerArgoCdTools,
];

export function createMcpServer(client: EngApiClient, context: RequestContext): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        "Capa de acceso a las herramientas de ingeniería del equipo (Bitbucket, Jira, Confluence y ArgoCD) " +
        "a través del backend interno eng-api. Los tools de lectura se pueden usar libremente. " +
        "jira_create_issue y argocd_sync_app modifican estado real: confirma con la persona usuaria antes de invocarlos.",
    },
  );

  const deps: ToolDeps = { client, context };
  for (const register of TOOL_REGISTRARS) register(server, deps);

  return server;
}

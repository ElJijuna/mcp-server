/**
 * Tools de Confluence (solo lectura).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { engApiRoutes } from "../client/routes.js";
import {
  paginationQuery,
  paginationShape,
  readOnlyAnnotations,
  registerEngTool,
  type ToolDeps,
} from "./shared.js";

const searchShape = {
  query: z
    .string()
    .min(1)
    .describe('Texto a buscar en título y contenido. Ejemplo: "runbook de rollback de pagos".'),
  spaceKey: z
    .string()
    .optional()
    .describe('Limita la búsqueda a un espacio concreto. Ejemplo: "PLAT". Si se omite, busca en todos.'),
  ...paginationShape,
} as const;

const getPageShape = {
  pageId: z
    .string()
    .min(1)
    .describe('Id de la página, el número que aparece en su URL. Ejemplo: "123456789".'),
  format: z
    .enum(["plain", "storage", "view"])
    .default("plain")
    .describe(
      'Formato del contenido: "plain" (texto limpio, ideal para leer y resumir), ' +
        '"storage" (XHTML original de Confluence) o "view" (HTML renderizado).',
    ),
} as const;

export function registerConfluenceTools(server: McpServer, deps: ToolDeps): void {
  registerEngTool(server, deps, {
    name: "confluence_search_pages",
    title: "Confluence: buscar páginas",
    description:
      "Busca páginas de Confluence por texto, opcionalmente acotado a un espacio, con paginación. " +
      "Devuelve metadatos y extractos; para el contenido completo usa después confluence_get_page.",
    inputSchema: searchShape,
    annotations: readOnlyAnnotations("Confluence: buscar páginas"),
    describeOperation: (args) =>
      `buscar páginas con "${args.query}"${args.spaceKey ? ` en el espacio ${args.spaceKey}` : ""}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.confluence.searchPages(), {
        query: { query: args.query, spaceKey: args.spaceKey, ...paginationQuery(args) },
        context,
      }),
  });

  registerEngTool(server, deps, {
    name: "confluence_get_page",
    title: "Confluence: contenido de una página",
    description:
      "Devuelve el contenido de una página de Confluence por su id. " +
      "Si no conoces el id, localízalo primero con confluence_search_pages.",
    inputSchema: getPageShape,
    annotations: readOnlyAnnotations("Confluence: contenido de una página"),
    describeOperation: (args) => `obtener la página ${args.pageId}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.confluence.getPage(args.pageId), {
        query: { format: args.format },
        context,
      }),
  });
}

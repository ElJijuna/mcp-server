/**
 * Tools de Jira: búsqueda, detalle y creación de issues.
 * `jira_create_issue` modifica estado (readOnlyHint: false) pero no destruye nada.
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

const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]+-\d+$/;

const issueKey = z
  .string()
  .regex(ISSUE_KEY_PATTERN, 'Formato esperado: PROYECTO-123 (mayúsculas). Ejemplo: "PLAT-4821".')
  .describe('Key del issue de Jira. Ejemplo: "PLAT-4821".');

const projectKey = z
  .string()
  .min(1)
  .describe('Key del proyecto de Jira, en mayúsculas. Ejemplo: "PLAT".');

const searchShape = {
  jql: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Consulta JQL completa. Ejemplo: "project = PLAT AND status = \'In Progress\' ORDER BY updated DESC". ' +
        "Si la envías, los filtros simples (projectKey/status/assignee/labels) se ignoran.",
    ),
  projectKey: projectKey.optional(),
  status: z
    .string()
    .optional()
    .describe('Estado del issue. Ejemplo: "In Progress", "Done".'),
  assignee: z
    .string()
    .optional()
    .describe('Asignado (username, accountId o email, según lo que resuelva eng-api). Ejemplo: "jdoe".'),
  labels: z
    .array(z.string().min(1))
    .optional()
    .describe('Labels que debe tener el issue. Ejemplo: ["backend","hotfix"].'),
  fields: z
    .array(z.string().min(1))
    .optional()
    .describe(
      'Campos a devolver, para respuestas más ligeras. Ejemplo: ["summary","status","assignee"]. ' +
        "Si se omite, eng-api decide el set por defecto.",
    ),
  ...paginationShape,
} as const;

const getIssueShape = {
  issueKey,
  fields: z
    .array(z.string().min(1))
    .optional()
    .describe('Campos concretos a devolver. Ejemplo: ["summary","description","status"].'),
  includeComments: z
    .boolean()
    .default(false)
    .describe("Si es true, incluye los comentarios del issue. Ejemplo: true para leer la discusión completa."),
} as const;

const createIssueShape = {
  projectKey,
  issueType: z
    .string()
    .min(1)
    .describe('Tipo de issue tal como está configurado en el proyecto. Ejemplo: "Task", "Bug", "Story".'),
  summary: z
    .string()
    .min(1)
    .max(255)
    .describe('Título del issue, una línea. Ejemplo: "Timeout intermitente en el checkout de pagos".'),
  description: z
    .string()
    .optional()
    .describe("Descripción del issue. Ejemplo: pasos para reproducir, impacto y criterio de aceptación."),
  assignee: z
    .string()
    .optional()
    .describe('A quién asignarlo. Ejemplo: "jdoe". Si se omite, queda sin asignar.'),
  labels: z
    .array(z.string().min(1))
    .optional()
    .describe('Labels a aplicar. Ejemplo: ["backend","incident"].'),
  priority: z
    .string()
    .optional()
    .describe('Prioridad según la configuración del proyecto. Ejemplo: "High".'),
  parentKey: z
    .string()
    .regex(ISSUE_KEY_PATTERN, "Formato esperado: PROYECTO-123.")
    .optional()
    .describe('Key del issue padre, para subtareas. Ejemplo: "PLAT-4800".'),
  extraFields: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Campos adicionales/custom que eng-api sepa mapear. Ejemplo: {"customfield_10010":"Squad Pagos"}.',
    ),
} as const;

export function registerJiraTools(server: McpServer, deps: ToolDeps): void {
  registerEngTool(server, deps, {
    name: "jira_search_issues",
    title: "Jira: buscar issues",
    description:
      "Busca issues de Jira por JQL o por filtros simples (proyecto, estado, asignado, labels), con paginación. " +
      "Usa JQL cuando necesites lógica compleja; los filtros simples para consultas rápidas.",
    inputSchema: searchShape,
    annotations: readOnlyAnnotations("Jira: buscar issues"),
    describeOperation: (args) =>
      args.jql
        ? `buscar issues con JQL "${args.jql}"`
        : `buscar issues del proyecto ${args.projectKey ?? "(sin especificar)"}`,
    execute: (args, { client, context }) =>
      client.post(engApiRoutes.jira.searchIssues(), {
        body: {
          jql: args.jql,
          filters: args.jql
            ? undefined
            : {
                projectKey: args.projectKey,
                status: args.status,
                assignee: args.assignee,
                labels: args.labels,
              },
          fields: args.fields,
          ...paginationQuery(args),
        },
        context,
      }),
  });

  registerEngTool(server, deps, {
    name: "jira_get_issue",
    title: "Jira: detalle de un issue",
    description:
      "Devuelve el detalle de un issue concreto a partir de su key, opcionalmente con sus comentarios. " +
      "Si no conoces la key exacta, encuéntrala primero con jira_search_issues.",
    inputSchema: getIssueShape,
    annotations: readOnlyAnnotations("Jira: detalle de un issue"),
    describeOperation: (args) => `obtener el issue ${args.issueKey}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.jira.getIssue(args.issueKey), {
        query: { fields: args.fields, includeComments: args.includeComments },
        context,
      }),
  });

  registerEngTool(server, deps, {
    name: "jira_create_issue",
    title: "Jira: crear issue",
    description:
      "Crea un nuevo issue en Jira. MODIFICA estado real: el issue queda visible para todo el equipo y no se borra " +
      "automáticamente. Confirma proyecto, tipo y título con la persona usuaria antes de llamarlo.",
    inputSchema: createIssueShape,
    annotations: {
      title: "Jira: crear issue",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    describeOperation: (args) => `crear un issue "${args.summary}" en el proyecto ${args.projectKey}`,
    execute: (args, { client, context }) =>
      client.post(engApiRoutes.jira.createIssue(), {
        body: {
          projectKey: args.projectKey,
          issueType: args.issueType,
          summary: args.summary,
          description: args.description,
          assignee: args.assignee,
          labels: args.labels,
          priority: args.priority,
          parentKey: args.parentKey,
          fields: args.extraFields,
        },
        context,
      }),
  });
}

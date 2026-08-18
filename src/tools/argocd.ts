/**
 * Tools de ArgoCD: consulta de aplicaciones y sync manual.
 * `argocd_sync_app` está marcado como destructivo: puede cambiar workloads en el clúster.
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

const appName = z
  .string()
  .min(1)
  .describe(
    'Nombre EXACTO de la aplicación en ArgoCD, tal cual aparece en la UI. Ejemplo: "payments-api-prod". ' +
      "No admite comodines ni valores por defecto: si no lo conoces, obtenlo antes con argocd_list_apps.",
  );

const listAppsShape = {
  project: z
    .string()
    .optional()
    .describe('Filtra por AppProject de ArgoCD. Ejemplo: "platform".'),
  namespace: z
    .string()
    .optional()
    .describe('Filtra por namespace destino. Ejemplo: "payments-prod".'),
  syncStatus: z
    .enum(["Synced", "OutOfSync", "Unknown"])
    .optional()
    .describe('Filtra por estado de sincronización. Ejemplo: "OutOfSync" para ver qué está desalineado con Git.'),
  healthStatus: z
    .enum(["Healthy", "Progressing", "Degraded", "Suspended", "Missing", "Unknown"])
    .optional()
    .describe('Filtra por estado de salud. Ejemplo: "Degraded" para ver qué está roto.'),
  ...paginationShape,
} as const;

const getAppStatusShape = { appName } as const;

const syncAppShape = {
  appName,
  revision: z
    .string()
    .optional()
    .describe(
      'Revisión de Git a sincronizar (rama, tag o commit). Ejemplo: "v2026.08.3" o "9f3c1ab". ' +
        "Si se omite, ArgoCD usa la revisión configurada en la aplicación.",
    ),
  prune: z
    .boolean()
    .default(false)
    .describe(
      "Si es true, ELIMINA del clúster los recursos que ya no están en Git. " +
        "Déjalo en false salvo que la persona usuaria lo pida explícitamente.",
    ),
  dryRun: z
    .boolean()
    .default(false)
    .describe("Si es true, ArgoCD simula el sync sin aplicar cambios. Útil para validar antes de sincronizar de verdad."),
  resources: z
    .array(
      z.object({
        kind: z.string().min(1).describe('Kind del recurso. Ejemplo: "Deployment".'),
        name: z.string().min(1).describe('Nombre del recurso. Ejemplo: "payments-api".'),
        namespace: z.string().optional().describe('Namespace del recurso. Ejemplo: "payments-prod".'),
        group: z.string().optional().describe('API group. Ejemplo: "apps".'),
      }),
    )
    .optional()
    .describe(
      "Sincroniza solo estos recursos en lugar de la aplicación completa. " +
        'Ejemplo: [{"kind":"Deployment","name":"payments-api","namespace":"payments-prod"}].',
    ),
} as const;

export function registerArgoCdTools(server: McpServer, deps: ToolDeps): void {
  registerEngTool(server, deps, {
    name: "argocd_list_apps",
    title: "ArgoCD: listar aplicaciones",
    description:
      "Lista las aplicaciones de ArgoCD con su estado de sync y de health, con filtros y paginación. " +
      "Punto de partida para diagnosticar despliegues.",
    inputSchema: listAppsShape,
    annotations: readOnlyAnnotations("ArgoCD: listar aplicaciones"),
    describeOperation: (args) =>
      `listar aplicaciones de ArgoCD${args.project ? ` del proyecto ${args.project}` : ""}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.argocd.listApplications(), {
        query: {
          project: args.project,
          namespace: args.namespace,
          syncStatus: args.syncStatus,
          healthStatus: args.healthStatus,
          ...paginationQuery(args),
        },
        context,
      }),
  });

  registerEngTool(server, deps, {
    name: "argocd_get_app_status",
    title: "ArgoCD: estado de una aplicación",
    description:
      "Devuelve el detalle de una aplicación de ArgoCD: estado de sync, health, revisión desplegada y recursos. " +
      "Consúltalo siempre antes de disparar un sync manual.",
    inputSchema: getAppStatusShape,
    annotations: readOnlyAnnotations("ArgoCD: estado de una aplicación"),
    describeOperation: (args) => `obtener el estado de la aplicación ${args.appName}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.argocd.getApplication(args.appName), { context }),
  });

  registerEngTool(server, deps, {
    name: "argocd_sync_app",
    title: "ArgoCD: sincronizar aplicación",
    description:
      "Dispara un sync manual de una aplicación de ArgoCD. OPERACIÓN DESTRUCTIVA: aplica cambios reales en el " +
      "clúster y, con prune=true, elimina recursos. Requiere el nombre exacto de la aplicación (sin defaults). " +
      "Confirma con la persona usuaria antes de ejecutarlo y considera dryRun=true primero.",
    inputSchema: syncAppShape,
    annotations: {
      title: "ArgoCD: sincronizar aplicación",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    describeOperation: (args) =>
      `sincronizar la aplicación ${args.appName}${args.revision ? ` en la revisión ${args.revision}` : ""}`,
    execute: (args, { client, context }) =>
      client.post(engApiRoutes.argocd.syncApplication(args.appName), {
        body: {
          revision: args.revision,
          prune: args.prune,
          dryRun: args.dryRun,
          resources: args.resources,
        },
        context,
      }),
  });
}

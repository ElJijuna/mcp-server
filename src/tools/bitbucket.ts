/**
 * Tools de Bitbucket (solo lectura por ahora).
 * Traducen a llamadas HTTP contra eng-api; ninguna credencial de Bitbucket vive aquí.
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

const workspace = z
  .string()
  .min(1)
  .describe('Workspace o project key de Bitbucket. Ejemplo: "acme" o "PLAT".');

const repoSlug = z
  .string()
  .min(1)
  .describe('Slug del repositorio, tal como aparece en la URL. Ejemplo: "web-frontend".');

const listPrsShape = {
  workspace,
  repoSlug,
  state: z
    .enum(["OPEN", "MERGED", "DECLINED", "ALL"])
    .default("OPEN")
    .describe('Estado de los PRs a listar. Ejemplo: "MERGED" para ver los ya integrados.'),
  author: z
    .string()
    .optional()
    .describe('Filtra por autor (username o email, según lo que resuelva eng-api). Ejemplo: "jdoe".'),
  ...paginationShape,
} as const;

const getPrShape = {
  workspace,
  repoSlug,
  pullRequestId: z
    .number()
    .int()
    .min(1)
    .describe("Id numérico del pull request, el que aparece en la URL del PR. Ejemplo: 1423."),
} as const;

const getCommitsShape = {
  workspace,
  repoSlug,
  branch: z
    .string()
    .min(1)
    .describe('Rama de la que traer los commits. Ejemplo: "main" o "release/2026.08".'),
  sinceCommit: z
    .string()
    .optional()
    .describe('Hash desde el que listar (exclusivo). Ejemplo: "9f3c1ab". Excluyente con sinceDate.'),
  sinceDate: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('Fecha ISO-8601 desde la que listar. Ejemplo: "2026-08-01T00:00:00Z". Excluyente con sinceCommit.'),
  ...paginationShape,
} as const;

export function registerBitbucketTools(server: McpServer, deps: ToolDeps): void {
  registerEngTool(server, deps, {
    name: "bitbucket_list_prs",
    title: "Bitbucket: listar pull requests",
    description:
      "Lista los pull requests de un repositorio de Bitbucket, filtrando por estado y autor, con paginación. " +
      "Úsalo para revisar qué está pendiente de merge o qué se integró recientemente.",
    inputSchema: listPrsShape,
    annotations: readOnlyAnnotations("Bitbucket: listar pull requests"),
    describeOperation: (args) => `listar los PRs de ${args.workspace}/${args.repoSlug} (estado ${args.state})`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.bitbucket.listPullRequests(args.workspace, args.repoSlug), {
        query: { state: args.state, author: args.author, ...paginationQuery(args) },
        context,
      }),
  });

  registerEngTool(server, deps, {
    name: "bitbucket_get_pr",
    title: "Bitbucket: detalle de un pull request",
    description:
      "Devuelve el detalle completo de un pull request concreto (descripción, ramas, reviewers, estado). " +
      "Requiere el id numérico del PR; obtenlo antes con bitbucket_list_prs si no lo conoces.",
    inputSchema: getPrShape,
    annotations: readOnlyAnnotations("Bitbucket: detalle de un pull request"),
    describeOperation: (args) =>
      `obtener el PR #${args.pullRequestId} de ${args.workspace}/${args.repoSlug}`,
    execute: (args, { client, context }) =>
      client.get(
        engApiRoutes.bitbucket.getPullRequest(args.workspace, args.repoSlug, args.pullRequestId),
        { context },
      ),
  });

  registerEngTool(server, deps, {
    name: "bitbucket_get_commits",
    title: "Bitbucket: commits de una rama",
    description:
      "Lista los commits de una rama, opcionalmente desde un hash o una fecha concreta, con paginación. " +
      "Útil para construir changelogs o ver qué entró en una release.",
    inputSchema: getCommitsShape,
    annotations: readOnlyAnnotations("Bitbucket: commits de una rama"),
    describeOperation: (args) =>
      `listar commits de ${args.workspace}/${args.repoSlug}@${args.branch}`,
    execute: (args, { client, context }) =>
      client.get(engApiRoutes.bitbucket.listCommits(args.workspace, args.repoSlug), {
        query: {
          branch: args.branch,
          sinceCommit: args.sinceCommit,
          sinceDate: args.sinceDate,
          ...paginationQuery(args),
        },
        context,
      }),
  });
}

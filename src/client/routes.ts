/**
 * ÚNICO punto de verdad de las rutas de eng-api.
 *
 * Si eng-api cambia un path, se toca SOLO este archivo: los tools nunca escriben
 * URLs a mano. Todas las rutas son relativas a {ENG_API_BASE_URL}.
 */

/** Escapa un segmento de path para que identificadores con `/`, espacios o `#` no rompan la URL. */
function seg(value: string): string {
  return encodeURIComponent(value);
}

export const engApiRoutes = {
  bitbucket: {
    /** GET  — lista de pull requests de un repositorio. */
    listPullRequests: (workspace: string, repoSlug: string): string =>
      `/bitbucket/repositories/${seg(workspace)}/${seg(repoSlug)}/pull-requests`,
    /** GET  — detalle de un pull request. */
    getPullRequest: (workspace: string, repoSlug: string, pullRequestId: number): string =>
      `/bitbucket/repositories/${seg(workspace)}/${seg(repoSlug)}/pull-requests/${pullRequestId}`,
    /** GET  — commits de una rama. */
    listCommits: (workspace: string, repoSlug: string): string =>
      `/bitbucket/repositories/${seg(workspace)}/${seg(repoSlug)}/commits`,
  },

  jira: {
    /** POST — búsqueda de issues (POST porque el JQL puede ser largo). */
    searchIssues: (): string => "/jira/issues/search",
    /** GET  — detalle de un issue por key. */
    getIssue: (issueKey: string): string => `/jira/issues/${seg(issueKey)}`,
    /** POST — creación de issue. */
    createIssue: (): string => "/jira/issues",
  },

  confluence: {
    /** GET  — búsqueda de páginas por texto/espacio. */
    searchPages: (): string => "/confluence/pages/search",
    /** GET  — contenido de una página por id. */
    getPage: (pageId: string): string => `/confluence/pages/${seg(pageId)}`,
  },

  argocd: {
    /** GET  — lista de aplicaciones con su estado de sync/health. */
    listApplications: (): string => "/argocd/applications",
    /** GET  — detalle/estado de una aplicación. */
    getApplication: (appName: string): string => `/argocd/applications/${seg(appName)}`,
    /** POST — dispara un sync manual. */
    syncApplication: (appName: string): string => `/argocd/applications/${seg(appName)}/sync`,
  },
} as const;

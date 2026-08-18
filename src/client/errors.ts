/**
 * Errores del cliente HTTP hacia eng-api y su traducción a mensajes accionables.
 * Nunca devolvemos un "Error 500" pelado al modelo/dev: siempre qué falló + qué revisar.
 */

export type EngApiErrorKind = "timeout" | "network" | "http" | "invalid_response";

export interface EngApiErrorInit {
  readonly kind: EngApiErrorKind;
  readonly method: string;
  readonly path: string;
  readonly requestId: string;
  readonly status?: number;
  readonly attempts: number;
  /** Cuerpo devuelto por eng-api, recortado, útil para diagnosticar. */
  readonly responseBody?: string;
  readonly cause?: unknown;
}

export class EngApiError extends Error {
  readonly kind: EngApiErrorKind;
  readonly method: string;
  readonly path: string;
  readonly requestId: string;
  readonly status?: number;
  readonly attempts: number;
  readonly responseBody?: string;

  constructor(init: EngApiErrorInit) {
    super(`eng-api ${init.method} ${init.path} falló (${init.kind}${init.status ? ` ${init.status}` : ""})`);
    this.name = "EngApiError";
    this.kind = init.kind;
    this.method = init.method;
    this.path = init.path;
    this.requestId = init.requestId;
    this.status = init.status;
    this.attempts = init.attempts;
    this.responseBody = init.responseBody;
    if (init.cause !== undefined) this.cause = init.cause;
  }

  /**
   * Mensaje pensado para que quien lo lea (dev o agente) sepa el siguiente paso.
   * `context` describe la operación en lenguaje de negocio, ej. "listar PRs del repo acme/web".
   */
  toActionableMessage(context: string): string {
    const trace = `[requestId=${this.requestId}, intentos=${this.attempts}, upstream=${this.method} ${this.path}]`;
    const body = this.responseBody ? `\nRespuesta de eng-api: ${this.responseBody}` : "";
    return `${this.describe(context)} ${trace}${body}`;
  }

  private describe(context: string): string {
    switch (this.kind) {
      case "timeout":
        return (
          `Timeout al ${context}: eng-api no respondió dentro de ENG_API_TIMEOUT_MS. ` +
          `Revisa si eng-api está saturado o si la consulta es demasiado amplia (reduce pageSize o acota los filtros); ` +
          `si el endpoint es legítimamente lento, sube ENG_API_TIMEOUT_MS.`
        );
      case "network":
        return (
          `No se pudo contactar a eng-api al ${context}. ` +
          `Revisa que ENG_API_BASE_URL sea correcta y alcanzable desde el pod (DNS, NetworkPolicy, Service/Ingress).`
        );
      case "invalid_response":
        return (
          `eng-api respondió algo que no es JSON válido al ${context}. ` +
          `Suele indicar que la ruta no existe y un proxy/ingress devolvió HTML: verifica la ruta en src/client/routes.ts.`
        );
      case "http":
        return this.describeHttp(context);
    }
  }

  private describeHttp(context: string): string {
    const status = this.status ?? 0;

    if (status === 400 || status === 422) {
      return (
        `eng-api rechazó los parámetros al ${context} (${status}). ` +
        `Revisa los valores enviados (identificadores, formato de fechas ISO-8601, JQL) contra lo que espera eng-api.`
      );
    }
    if (status === 401 || status === 403) {
      return (
        `eng-api denegó la operación al ${context} (${status}). ` +
        `Esto NO es tu API key del MCP (esa ya se validó): son las credenciales de eng-api hacia el servicio destino, ` +
        `o permisos insuficientes sobre ese recurso. Contacta al owner de eng-api.`
      );
    }
    if (status === 404) {
      return (
        `No existe el recurso al ${context} (404). ` +
        `Verifica los identificadores exactos (workspace/repo, key de issue, id de página, nombre de app) — ` +
        `distinguen mayúsculas. Si los identificadores son correctos, la ruta de eng-api puede haber cambiado (src/client/routes.ts).`
      );
    }
    if (status === 409) {
      return (
        `Conflicto al ${context} (409). El recurso está en un estado que impide la operación ` +
        `(ej. una app de ArgoCD con un sync ya en curso). Consulta su estado actual y reintenta después.`
      );
    }
    if (status === 429) {
      return (
        `eng-api aplicó rate limiting al ${context} (429). ` +
        `Espacia las llamadas, reduce pageSize o pagina en menos peticiones.`
      );
    }
    if (status >= 500) {
      return (
        `eng-api devolvió un error interno al ${context} (${status}) tras ${this.attempts} intento(s). ` +
        `El fallo está del lado de eng-api o del servicio upstream (Bitbucket/Jira/Confluence/ArgoCD): ` +
        `revisa los logs de eng-api con el requestId de abajo.`
      );
    }
    return `eng-api respondió ${status} al ${context}. Revisa los logs de eng-api con el requestId de abajo.`;
  }
}

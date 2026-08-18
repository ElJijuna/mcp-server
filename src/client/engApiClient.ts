/**
 * Wrapper HTTP genérico sobre eng-api: fetch nativo + timeout + reintentos con backoff.
 *
 * - Reintenta SOLO lo que es seguro reintentar: errores de red, timeouts, 408, 429 y 5xx.
 * - No reintenta 4xx "de negocio" (400/401/403/404/409): reintentar no cambia el resultado.
 * - Propaga identidad del dev (X-Mcp-Dev) y un X-Request-Id para correlacionar logs.
 */

import { randomUUID } from "node:crypto";

import { logger } from "../logger.js";
import { EngApiError } from "./errors.js";

/** Valores admitidos en query string; `undefined`/`null` se omiten. */
export type QueryValue = string | number | boolean | readonly string[] | undefined | null;
export type QueryParams = Readonly<Record<string, QueryValue>>;

/** Contexto de la petición MCP en curso, para trazabilidad extremo a extremo. */
export interface RequestContext {
  readonly requestId: string;
  readonly devLabel: string;
}

export interface EngApiClientOptions {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  /** Reintentos ADICIONALES al intento inicial (2 => hasta 3 llamadas). */
  readonly maxRetries: number;
  /** Inyectable en tests; por defecto el fetch global de Node. */
  readonly fetchImpl?: typeof fetch;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 507, 509]);
const BASE_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 4_000;
const MAX_ERROR_BODY_CHARS = 600;

function buildQueryString(query?: QueryParams): string {
  if (!query) return "";

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (item !== "") params.append(key, item);
    } else {
      params.append(key, String(value));
    }
  }

  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1_000, MAX_BACKOFF_MS);
    }
  }
  const exponential = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  // Jitter para no sincronizar reintentos entre varios devs conectados a la vez.
  return exponential / 2 + Math.random() * (exponential / 2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(text: string): string {
  return text.length > MAX_ERROR_BODY_CHARS ? `${text.slice(0, MAX_ERROR_BODY_CHARS)}… (truncado)` : text;
}

interface InternalRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly query?: QueryParams;
  readonly body?: unknown;
  readonly context: RequestContext;
}

export class EngApiClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: EngApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs;
    this.maxRetries = options.maxRetries;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** GET contra eng-api. Devuelve el JSON parseado sin tipar (los tools lo pasan tal cual). */
  get(path: string, options: { query?: QueryParams; context: RequestContext }): Promise<unknown> {
    return this.request({ method: "GET", path, query: options.query, context: options.context });
  }

  /** POST contra eng-api con cuerpo JSON. */
  post(
    path: string,
    options: { body?: unknown; query?: QueryParams; context: RequestContext },
  ): Promise<unknown> {
    return this.request({
      method: "POST",
      path,
      query: options.query,
      body: options.body,
      context: options.context,
    });
  }

  private async request(req: InternalRequest): Promise<unknown> {
    const url = `${this.baseUrl}${req.path}${buildQueryString(req.query)}`;
    const totalAttempts = this.maxRetries + 1;
    let lastError: EngApiError | undefined;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      const attemptNumber = attempt + 1;
      const startedAt = Date.now();

      try {
        const response = await this.fetchImpl(url, {
          method: req.method,
          headers: this.buildHeaders(req),
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (response.ok) {
          logger.debug("Llamada a eng-api OK", {
            method: req.method,
            path: req.path,
            status: response.status,
            attempt: attemptNumber,
            durationMs: Date.now() - startedAt,
            requestId: req.context.requestId,
          });
          return await this.parseJson(response, req, attemptNumber);
        }

        const errorBody = truncate((await response.text().catch(() => "")).trim());
        lastError = new EngApiError({
          kind: "http",
          method: req.method,
          path: req.path,
          requestId: req.context.requestId,
          status: response.status,
          attempts: attemptNumber,
          responseBody: errorBody || undefined,
        });

        if (!RETRYABLE_STATUS.has(response.status) || attemptNumber === totalAttempts) throw lastError;

        await this.waitBeforeRetry(req, attempt, response.headers.get("retry-after"), String(response.status));
      } catch (error) {
        if (error instanceof EngApiError) {
          if (error.kind !== "http" || !RETRYABLE_STATUS.has(error.status ?? 0)) throw error;
          if (attemptNumber === totalAttempts) throw error;
          continue;
        }

        const isTimeout =
          error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");

        lastError = new EngApiError({
          kind: isTimeout ? "timeout" : "network",
          method: req.method,
          path: req.path,
          requestId: req.context.requestId,
          attempts: attemptNumber,
          cause: error,
        });

        if (attemptNumber === totalAttempts) throw lastError;
        await this.waitBeforeRetry(req, attempt, null, isTimeout ? "timeout" : "network");
      }
    }

    // Inalcanzable: el bucle siempre retorna o lanza. Salvaguarda para el type-checker.
    throw (
      lastError ??
      new EngApiError({
        kind: "network",
        method: req.method,
        path: req.path,
        requestId: req.context.requestId,
        attempts: totalAttempts,
      })
    );
  }

  private buildHeaders(req: InternalRequest): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-request-id": req.context.requestId,
      // Permite a eng-api auditar qué dev originó la llamada sin exponer su API key.
      "x-mcp-dev": req.context.devLabel,
      "user-agent": "mcp-server/0.1.0",
    };
    if (req.body !== undefined) headers["content-type"] = "application/json";
    return headers;
  }

  private async waitBeforeRetry(
    req: InternalRequest,
    attempt: number,
    retryAfter: string | null,
    reason: string,
  ): Promise<void> {
    const delay = backoffMs(attempt, retryAfter);
    logger.warn("Reintentando llamada a eng-api", {
      method: req.method,
      path: req.path,
      reason,
      attempt: attempt + 1,
      delayMs: Math.round(delay),
      requestId: req.context.requestId,
    });
    await sleep(delay);
  }

  private async parseJson(response: Response, req: InternalRequest, attempts: number): Promise<unknown> {
    if (response.status === 204) return { ok: true };

    const text = await response.text();
    if (text.trim() === "") return { ok: true };

    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new EngApiError({
        kind: "invalid_response",
        method: req.method,
        path: req.path,
        requestId: req.context.requestId,
        status: response.status,
        attempts,
        responseBody: truncate(text.trim()),
        cause: error,
      });
    }
  }
}

/** Crea el contexto de una petición MCP entrante. */
export function createRequestContext(devLabel: string, requestId: string = randomUUID()): RequestContext {
  return { requestId, devLabel };
}

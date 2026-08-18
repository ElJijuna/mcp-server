/**
 * Autenticación propia del MCP Server, independiente de eng-api.
 *
 * Cada dev recibe su propia API key (lista en MCP_DEV_API_KEYS) y la envía en
 * cada request como `Authorization: Bearer <key>` o, como alternativa, `x-api-key: <key>`.
 * La comparación es timing-safe sobre digests SHA-256 para no filtrar información
 * por tiempo de respuesta.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";

import type { DevApiKey } from "./config.js";
import { logger } from "./logger.js";

/** Identidad del dev autenticado, disponible en `res.locals.dev`. */
export interface DevIdentity {
  readonly label: string;
}

declare module "express-serve-static-core" {
  interface Locals {
    dev?: DevIdentity;
    requestId?: string;
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function extractPresentedKey(req: Request): string | undefined {
  const authorization = req.get("authorization");
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match?.[1]) return match[1].trim();
  }

  const apiKeyHeader = req.get("x-api-key");
  if (apiKeyHeader?.trim()) return apiKeyHeader.trim();

  return undefined;
}

/** Respuesta de error con forma JSON-RPC, que es lo que el cliente MCP sabe interpretar. */
function sendAuthError(res: Response, status: 401 | 403, message: string): void {
  res
    .status(status)
    .set("WWW-Authenticate", 'Bearer realm="mcp-server", error="invalid_token"')
    .json({
      jsonrpc: "2.0",
      error: { code: -32001, message },
      id: null,
    });
}

/**
 * Construye el middleware de API key.
 * `publicPaths` (health checks) se dejan pasar sin credenciales.
 */
export function createApiKeyMiddleware(
  devApiKeys: readonly DevApiKey[],
  publicPaths: readonly string[] = [],
): RequestHandler {
  const knownKeys = devApiKeys.map((key) => ({ label: key.label, digest: digest(key.value) }));
  const publicPathSet = new Set(publicPaths);

  return function apiKeyMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (publicPathSet.has(req.path)) {
      next();
      return;
    }

    const presented = extractPresentedKey(req);
    if (!presented) {
      logger.warn("Request sin API key", { path: req.path, ip: req.ip ?? null });
      sendAuthError(
        res,
        401,
        "Falta la API key. Envía tu key personal en el header 'Authorization: Bearer <API_KEY>' " +
          "(o 'x-api-key: <API_KEY>'). Si no tienes una, pídesela al owner del MCP Server.",
      );
      return;
    }

    const presentedDigest = digest(presented);
    const match = knownKeys.find((key) => timingSafeEqual(key.digest, presentedDigest));

    if (!match) {
      logger.warn("API key inválida", { path: req.path, ip: req.ip ?? null });
      sendAuthError(
        res,
        403,
        "API key inválida o revocada. Verifica que copiaste la key completa en tu mcp.json " +
          "y que sigue presente en MCP_DEV_API_KEYS del servidor.",
      );
      return;
    }

    res.locals.dev = { label: match.label };
    next();
  };
}

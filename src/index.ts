/**
 * Entrypoint: servidor HTTP (Express) con transporte MCP Streamable HTTP.
 *
 * Modo STATELESS: se crea un McpServer + transport por petición y no se guardan
 * sesiones en memoria. Así el Deployment escala a N réplicas en Kubernetes sin
 * sticky sessions y sin que el estado de un dev se mezcle con el de otro.
 */

import { randomUUID } from "node:crypto";

import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { createApiKeyMiddleware } from "./auth.js";
import { EngApiClient, createRequestContext } from "./client/engApiClient.js";
import { ConfigError, loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { SERVER_NAME, SERVER_VERSION, createMcpServer } from "./server.js";

const MCP_PATH = "/mcp";
const HEALTH_PATH = "/healthz";
const READY_PATH = "/readyz";
/** Cuerpo máximo de una petición MCP (los payloads de tools son pequeños). */
const MAX_BODY_SIZE = "4mb";

function jsonRpcError(res: Response, status: number, code: number, message: string): void {
  if (res.headersSent) return;
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

function main(): void {
  const config = loadConfig();

  const client = new EngApiClient({
    baseUrl: config.engApiBaseUrl,
    timeoutMs: config.engApiTimeoutMs,
    maxRetries: config.engApiMaxRetries,
  });

  const app = express();
  app.disable("x-powered-by");
  // Confiamos en el Ingress/LB de Kubernetes para obtener la IP real del cliente.
  app.set("trust proxy", true);
  app.use(express.json({ limit: MAX_BODY_SIZE }));

  // Los health checks del kubelet no llevan API key.
  app.use(createApiKeyMiddleware(config.devApiKeys, [HEALTH_PATH, READY_PATH]));

  app.get(HEALTH_PATH, (_req: Request, res: Response) => {
    res.json({ status: "ok", server: SERVER_NAME, version: SERVER_VERSION });
  });

  app.get(READY_PATH, (_req: Request, res: Response) => {
    // "Ready" = configuración válida y proceso escuchando. No hacemos ping a eng-api
    // para no marcar el pod como no-listo por una incidencia transitoria upstream.
    res.json({ status: "ready", engApiBaseUrl: config.engApiBaseUrl });
  });

  app.post(MCP_PATH, async (req: Request, res: Response) => {
    const dev = res.locals.dev;
    if (!dev) {
      jsonRpcError(res, 401, -32001, "No autenticado.");
      return;
    }

    const requestId = req.get("x-request-id")?.trim() || randomUUID();
    const context = createRequestContext(dev.label, requestId);
    res.setHeader("x-request-id", requestId);

    const server = createMcpServer(client, context);
    const transport = new StreamableHTTPServerTransport({
      // stateless: sin id de sesión, cada petición es autocontenida.
      sessionIdGenerator: undefined,
      // Responder JSON plano en vez de SSE simplifica el paso por Ingress/proxies.
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger.error("Fallo procesando petición MCP", {
        requestId,
        dev: dev.label,
        detail: error instanceof Error ? error.message : String(error),
      });
      jsonRpcError(
        res,
        500,
        -32603,
        `Error interno del MCP Server procesando la petición [requestId=${requestId}]. ` +
          "Revisa los logs del pod con ese requestId.",
      );
    }
  });

  // En stateless no hay stream servidor->cliente ni sesión que cerrar.
  const methodNotAllowed = (_req: Request, res: Response): void => {
    jsonRpcError(
      res,
      405,
      -32000,
      "Este MCP Server opera en modo stateless: solo acepta POST en /mcp (sin stream SSE ni sesiones).",
    );
  };
  app.get(MCP_PATH, methodNotAllowed);
  app.delete(MCP_PATH, methodNotAllowed);

  const httpServer = app.listen(config.port, () => {
    logger.info("MCP Server escuchando", {
      port: config.port,
      path: MCP_PATH,
      engApiBaseUrl: config.engApiBaseUrl,
      engApiTimeoutMs: config.engApiTimeoutMs,
      engApiMaxRetries: config.engApiMaxRetries,
      devApiKeys: config.devApiKeys.length,
      version: SERVER_VERSION,
    });
  });

  const shutdown = (signal: string): void => {
    logger.info("Cerrando MCP Server", { signal });
    httpServer.close(() => process.exit(0));
    // Red de seguridad si alguna conexión se queda colgada.
    setTimeout(() => process.exit(0), 10_000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

try {
  main();
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

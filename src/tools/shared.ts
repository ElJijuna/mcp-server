/**
 * Helpers comunes a todos los tools: definición, paginación, formateo de respuesta
 * y traducción de errores. Los archivos de `tools/` no repiten nada de esto.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import { EngApiError } from "../client/errors.js";
import type { EngApiClient, QueryParams, RequestContext } from "../client/engApiClient.js";
import { logger } from "../logger.js";

/** Dependencias que todo tool recibe: cliente HTTP + contexto de la petición actual. */
export interface ToolDeps {
  readonly client: EngApiClient;
  readonly context: RequestContext;
}

/** Shape de Zod (mapa de campo -> schema) que el SDK convierte a JSON Schema. */
export type Shape = z.ZodRawShape;
export type ArgsOf<S extends Shape> = z.infer<z.ZodObject<S>>;

export interface EngToolDefinition<S extends Shape> {
  /** Nombre del tool, con prefijo de servicio: `jira_get_issue`. */
  readonly name: string;
  /** Título legible que muestran los clientes MCP. */
  readonly title: string;
  readonly description: string;
  readonly inputSchema: S;
  readonly annotations: ToolAnnotations;
  /**
   * Descripción en lenguaje natural de la operación, usada al construir mensajes de error.
   * Debe encajar tras "al ...": p.ej. "listar los PRs de acme/web".
   */
  readonly describeOperation: (args: ArgsOf<S>) => string;
  /** Ejecuta la llamada a eng-api y devuelve el payload crudo. */
  readonly execute: (args: ArgsOf<S>, deps: ToolDeps) => Promise<unknown>;
}

/** Tope de caracteres del texto devuelto, para no inundar la ventana de contexto del cliente. */
const MAX_RESULT_CHARS = 120_000;

/** Campos de paginación reutilizables. Evita traer listas gigantes de una sola vez. */
export const paginationShape = {
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("Número de página, empezando en 1. Ejemplo: 2 para el segundo bloque de resultados."),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(25)
    .describe("Resultados por página (1-100). Ejemplo: 25. Usa valores bajos para respuestas más rápidas."),
} as const;

/** Traduce los campos de paginación a query params para eng-api. */
export function paginationQuery(args: { page?: number; pageSize?: number }): QueryParams {
  return { page: args.page ?? 1, pageSize: args.pageSize ?? 25 };
}

/** Anotaciones estándar para un tool de solo lectura. */
export function readOnlyAnnotations(title: string): ToolAnnotations {
  return {
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };
}

function stringify(data: unknown): string {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  if (text.length <= MAX_RESULT_CHARS) return text;
  return (
    `${text.slice(0, MAX_RESULT_CHARS)}\n\n` +
    `[Respuesta truncada: ${text.length} caracteres en total. Reduce pageSize, acota los filtros ` +
    `o pide campos específicos para obtener el resto.]`
  );
}

/** Resultado exitoso de un tool. */
export function toolSuccess(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: stringify(data) }] };
}

/** Resultado de error: siempre accionable, nunca un "Error 500" pelado. */
export function toolFailure(error: unknown, operation: string, toolName: string): CallToolResult {
  if (error instanceof EngApiError) {
    logger.error("Tool falló contra eng-api", {
      tool: toolName,
      kind: error.kind,
      status: error.status ?? null,
      path: error.path,
      requestId: error.requestId,
    });
    return {
      isError: true,
      content: [{ type: "text", text: error.toActionableMessage(operation) }],
    };
  }

  const detail = error instanceof Error ? error.message : String(error);
  logger.error("Tool falló de forma inesperada", { tool: toolName, detail });
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `Error inesperado en el tool '${toolName}' al ${operation}: ${detail}. ` +
          `No es un fallo de eng-api: revisa los argumentos enviados y, si persiste, los logs del MCP Server.`,
      },
    ],
  };
}

/**
 * Registra un tool en el servidor MCP aplicando el mismo tratamiento a todos:
 * validación Zod (la hace el SDK), ejecución y formateo/errores homogéneos.
 */
export function registerEngTool<S extends Shape>(
  server: McpServer,
  deps: ToolDeps,
  definition: EngToolDefinition<S>,
): void {
  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: definition.annotations,
    },
    // El SDK ya validó `args` contra el schema Zod antes de invocar el callback.
    // El cast es necesario porque TypeScript no puede resolver el tipo condicional
    // de `ToolCallback<S>` mientras S siga siendo un genérico sin instanciar.
    (async (args: ArgsOf<S>): Promise<CallToolResult> => {
      try {
        const data = await definition.execute(args, deps);
        return toolSuccess(data);
      } catch (error) {
        return toolFailure(error, definition.describeOperation(args), definition.name);
      }
    }) as unknown as ToolCallback<S>,
  );
}

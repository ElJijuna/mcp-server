/**
 * Lectura y validación de variables de entorno.
 *
 * Regla: NADA de valores reales hardcodeados. Todo se lee de `process.env` y el
 * proceso falla rápido (exit 1) con un mensaje accionable si falta algo obligatorio.
 *
 * Variables (ver `.env.example`):
 *   ENG_API_BASE_URL   (obligatoria)  -> {ENG_API_BASE_URL}
 *   MCP_DEV_API_KEYS   (obligatoria)  -> {MCP_DEV_API_KEYS}
 *   ENG_API_TIMEOUT_MS (opcional, default 10000) -> {ENG_API_TIMEOUT_MS}
 *   PORT               (opcional, default 3000)  -> {MCP_SERVER_PORT}
 *   ENG_API_MAX_RETRIES(opcional, default 2)     -> reintentos extra sobre el intento inicial
 *   LOG_LEVEL          (opcional, default "info")
 */

import { setLogLevel, type LogLevel } from "./logger.js";

/** Una API key válida de este MCP Server, con etiqueta para trazabilidad. */
export interface DevApiKey {
  /** Nombre/identificador del dev dueño de la key (para logs y auditoría en eng-api). */
  readonly label: string;
  /** Valor secreto de la key. */
  readonly value: string;
}

export interface AppConfig {
  readonly engApiBaseUrl: string;
  readonly engApiTimeoutMs: number;
  readonly engApiMaxRetries: number;
  readonly port: number;
  readonly devApiKeys: readonly DevApiKey[];
  readonly logLevel: LogLevel;
}

class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      [
        "Configuración inválida: el MCP Server no puede arrancar.",
        ...problems.map((problem) => `  - ${problem}`),
        "",
        "Revisa tu archivo .env (usa .env.example como plantilla) o el ConfigMap/Secret del Deployment.",
      ].join("\n"),
    );
    this.name = "ConfigError";
    this.problems = problems;
  }
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

function readString(name: string, problems: string[], hint: string): string | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) {
    problems.push(`Falta la variable obligatoria ${name}. ${hint}`);
    return undefined;
  }
  return raw;
}

function readInt(name: string, fallback: number, problems: string[], min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    problems.push(
      `${name}="${raw}" no es válido: se espera un entero entre ${min} y ${max} (default ${fallback}).`,
    );
    return fallback;
  }
  return parsed;
}

function parseBaseUrl(raw: string, problems: string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    problems.push(
      `ENG_API_BASE_URL="${raw}" no es una URL absoluta válida. Ejemplo esperado: https://eng-api.internal.example/api/v1`,
    );
    return raw;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    problems.push(`ENG_API_BASE_URL debe usar http:// o https:// (recibido "${parsed.protocol}").`);
  }

  // Normalizamos sin barra final para poder concatenar rutas de forma predecible.
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

/**
 * Acepta cuatro formatos para MCP_DEV_API_KEYS, para no imponer un formato al equipo:
 *   1. CSV simple:            "key-uno,key-dos"
 *   2. CSV etiquetado:        "alice:key-uno,bob:key-dos"
 *   3. JSON array de strings: ["key-uno","key-dos"]
 *   4. JSON objeto/array:     {"alice":"key-uno"}  |  [{"name":"alice","key":"key-uno"}]
 */
export function parseDevApiKeys(raw: string, problems: string[]): DevApiKey[] {
  const trimmed = raw.trim();
  const keys: DevApiKey[] = [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      problems.push(
        'MCP_DEV_API_KEYS parece JSON pero no se pudo parsear. Formatos válidos: ["key1","key2"], {"alice":"key1"} o [{"name":"alice","key":"key1"}].',
      );
      return keys;
    }

    if (Array.isArray(parsed)) {
      parsed.forEach((item, index) => {
        if (typeof item === "string") {
          keys.push({ label: `key-${index + 1}`, value: item.trim() });
          return;
        }
        if (item !== null && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const value = record["key"] ?? record["value"];
          const label = record["name"] ?? record["label"];
          if (typeof value === "string") {
            keys.push({
              label: typeof label === "string" && label.trim() ? label.trim() : `key-${index + 1}`,
              value: value.trim(),
            });
            return;
          }
        }
        problems.push(
          `MCP_DEV_API_KEYS[${index}] no tiene una key válida. Se espera un string o {"name":"...","key":"..."}.`,
        );
      });
    } else if (parsed !== null && typeof parsed === "object") {
      for (const [label, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") keys.push({ label, value: value.trim() });
        else problems.push(`MCP_DEV_API_KEYS["${label}"] debe ser un string con la API key.`);
      }
    }
  } else {
    trimmed
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .forEach((entry, index) => {
        const separator = entry.indexOf(":");
        if (separator > 0) {
          keys.push({
            label: entry.slice(0, separator).trim(),
            value: entry.slice(separator + 1).trim(),
          });
        } else {
          keys.push({ label: `key-${index + 1}`, value: entry });
        }
      });
  }

  const valid = keys.filter((key) => key.value.length > 0);
  if (valid.length === 0) {
    problems.push(
      "MCP_DEV_API_KEYS no contiene ninguna API key utilizable. Genera una por dev, por ejemplo con: openssl rand -hex 32",
    );
  }

  const seen = new Set<string>();
  for (const key of valid) {
    if (seen.has(key.value)) {
      problems.push(
        `MCP_DEV_API_KEYS contiene una key duplicada (label "${key.label}"): cada dev debe tener la suya para poder revocarla individualmente.`,
      );
    }
    seen.add(key.value);
    if (key.value.length < 24) {
      problems.push(
        `La API key con label "${key.label}" es demasiado corta (${key.value.length} caracteres, mínimo 24). Genérala con: openssl rand -hex 32`,
      );
    }
  }

  return valid;
}

function build(): AppConfig {
  const problems: string[] = [];

  const rawBaseUrl = readString(
    "ENG_API_BASE_URL",
    problems,
    "Debe apuntar a la URL base de eng-api, ej. https://eng-api.internal.example/api/v1",
  );
  const rawApiKeys = readString(
    "MCP_DEV_API_KEYS",
    problems,
    'Lista de API keys válidas (CSV o JSON), una por dev. Ej. "alice:<key>,bob:<key>".',
  );

  const engApiBaseUrl = rawBaseUrl ? parseBaseUrl(rawBaseUrl, problems) : "";
  const devApiKeys = rawApiKeys ? parseDevApiKeys(rawApiKeys, problems) : [];

  const engApiTimeoutMs = readInt("ENG_API_TIMEOUT_MS", 10_000, problems, 1_000, 120_000);
  const engApiMaxRetries = readInt("ENG_API_MAX_RETRIES", 2, problems, 0, 5);
  const port = readInt("PORT", 3_000, problems, 1, 65_535);

  const rawLogLevel = (process.env["LOG_LEVEL"]?.trim() ?? "info") as LogLevel;
  const logLevel = LOG_LEVELS.includes(rawLogLevel) ? rawLogLevel : "info";
  if (!LOG_LEVELS.includes(rawLogLevel)) {
    problems.push(`LOG_LEVEL="${rawLogLevel}" no es válido. Valores permitidos: ${LOG_LEVELS.join(", ")}.`);
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return { engApiBaseUrl, engApiTimeoutMs, engApiMaxRetries, port, devApiKeys, logLevel };
}

let cached: AppConfig | undefined;

/** Devuelve la configuración validada (memoizada). Lanza `ConfigError` si algo falta. */
export function loadConfig(): AppConfig {
  if (!cached) {
    cached = build();
    setLogLevel(cached.logLevel);
  }
  return cached;
}

export { ConfigError };

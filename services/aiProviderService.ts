import { createHash } from "node:crypto";
import { GoogleGenAI, GenerateContentResponse } from "@google/genai";

export type AiEnginePreference = "auto" | "openai" | "deterministic";
export type AiProviderKey = "gemini" | "gemini-lite" | "openai";

export type AiFailureKind =
  | "rpm_limit"
  | "quota_exhausted"
  | "auth_error"
  | "model_unavailable"
  | "transient"
  | "invalid_response"
  | "not_configured"
  | "unknown";

export interface ExtractedAiErrorDetails {
  statusCode: number;
  kind: AiFailureKind;
  rawCode: string;
  retryAfterMs: number | null;
  message: string;
  sanitizedDetail: string;
}

export interface AiCascadeResult<T = any> {
  data: T;
  providerUsed: AiProviderKey;
  providerModel: string;
  diagnostics: string[];
  recommendedDelayMs: number;
}

export interface AiProviderHealthEntry {
  provider: AiProviderKey;
  label: string;
  model: string;
  status:
    | "OK"
    | "429 RPM"
    | "Cota/Saldo Esgotado"
    | "Chave Inválida"
    | "Não Configurada"
    | "Indisponível";
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface AiModelProbeWarning {
  model: string;
  status: string;
  latencyMs: number;
  detail: string;
}

export interface AiProvidersHealthReport {
  checkedAt: string;
  anyHealthy: boolean;
  anyGeminiHealthy?: boolean;
  activeGeminiModel?: string | null;
  congestedModels?: AiModelProbeWarning[];
  availableGeminiFlashModels: string[];
  resolvedPrimaryModel: string | null;
  resolvedSecondaryModel: string | null;
  providers: AiProviderHealthEntry[];
}

export const OPENAI_FALLBACK_MODEL = "gpt-4o-mini";
const MAX_RETRY_DELAY_MS = 20000;
const GEMINI_CASCADE_CALL_TIMEOUT_MS = 30000;
const DIAGNOSTIC_PROBE_TIMEOUT_MS = 12000;
const MODEL_DISCOVERY_TTL_MS = 60 * 60 * 1000; // 1 hora
const MODEL_BLACKLIST_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas

// Fallback seguro apenas quando models.list falhar ou retornar vazio (sem modelos legados 1.5/2.0 ou pro pesados)
const SAFE_STATIC_GEMINI_FALLBACKS = [
  "gemini-flash-latest",
  "gemini-3-flash-preview",
  "gemini-3.5-flash",
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
];

const SAFE_STATIC_IMAGE_FALLBACKS = [
  "gemini-3.1-flash-lite-image",
  "gemini-3-pro-image-preview",
];

interface CachedModelDiscovery {
  fetchedAt: number;
  textModels: string[];
  flashModels: string[];
  imageModels: string[];
}

interface BlacklistedModelEntry {
  reason: string;
  expiresAt: number;
}

const discoveryCacheByKeyHash = new Map<string, CachedModelDiscovery>();
const unavailableModelCache = new Map<string, BlacklistedModelEntry>();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getApiKeyFingerprint(apiKey?: string): string {
  const clean = String(apiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!clean) return "none";
  return createHash("sha256").update(clean).digest("hex").slice(0, 16);
}

export function extractGeminiShortModelName(rawName?: string | null): string {
  const clean = String(rawName || "").trim();
  if (!clean) return "";
  return clean
    .replace(/^publishers\/[^/]+\/models\//i, "")
    .replace(/^models\//i, "")
    .trim();
}

export function isLegacyOrDeprecatedGeminiName(shortName: string): boolean {
  const lower = extractGeminiShortModelName(shortName).toLowerCase();
  if (!lower) return true;
  if (lower === "auto") return true;
  if (/^gemini-1\.[05]/.test(lower)) return true;
  if (/^gemini-2\.0/.test(lower)) return true;
  if (lower === "gemini-pro" || lower === "gemini-pro-vision") return true;
  return false;
}

export function blacklistUnavailableGeminiModel(
  modelName: string,
  reason: string,
  apiKey?: string
): void {
  const shortName = extractGeminiShortModelName(modelName);
  if (!shortName) return;
  const cacheKey = `${getApiKeyFingerprint(apiKey)}:${shortName.toLowerCase()}`;
  unavailableModelCache.set(cacheKey, {
    reason: sanitizeDiagnosticMessage(reason),
    expiresAt: Date.now() + MODEL_BLACKLIST_TTL_MS,
  });
}

export function isGeminiModelBlacklisted(modelName: string, apiKey?: string): boolean {
  const shortName = extractGeminiShortModelName(modelName);
  if (!shortName) return true;
  const cacheKey = `${getApiKeyFingerprint(apiKey)}:${shortName.toLowerCase()}`;
  const entry = unavailableModelCache.get(cacheKey);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    unavailableModelCache.delete(cacheKey);
    return false;
  }
  return true;
}

export function clearGeminiModelDiscoveryCache(apiKey?: string): void {
  if (apiKey) {
    discoveryCacheByKeyHash.delete(getApiKeyFingerprint(apiKey));
  } else {
    discoveryCacheByKeyHash.clear();
  }
}

export function sanitizeDiagnosticMessage(raw: string): string {
  return String(raw || "")
    .replace(/([?&](?:key|api_key)=)[^&\s]+/gi, "$1[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, "[REDACTED_KEY]")
    .replace(/\bsk-(?:proj-|svcacct-)?[0-9A-Za-z_-]{10,}\b/g, "[REDACTED_KEY]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
}

export function cleanAiJsonResponse(text: string): string {
  let cleaned = String(text || "").trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  }
  return cleaned;
}

export function createAiCascadeError(
  message: string,
  statusCode: number,
  extra?: {
    providerDiagnostics?: string[];
    isQuotaExhausted?: boolean;
    isRpmLimit?: boolean;
    recommendedDelayMs?: number;
  }
): Error & {
  statusCode: number;
  providerDiagnostics: string[];
  isQuotaExhausted: boolean;
  isRpmLimit: boolean;
  recommendedDelayMs: number;
} {
  const err = new Error(message) as Error & {
    statusCode: number;
    providerDiagnostics: string[];
    isQuotaExhausted: boolean;
    isRpmLimit: boolean;
    recommendedDelayMs: number;
  };
  err.statusCode = statusCode;
  err.providerDiagnostics = extra?.providerDiagnostics || [];
  err.isQuotaExhausted = Boolean(extra?.isQuotaExhausted);
  err.isRpmLimit = Boolean(extra?.isRpmLimit);
  err.recommendedDelayMs = extra?.recommendedDelayMs ?? 12000;
  return err;
}

function getGeminiClient(overrideApiKey?: string): GoogleGenAI | null {
  const apiKey = (overrideApiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function tryParseJsonPayload(text: string): any | null {
  const trimmed = String(text || "").trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
    const startIdx = trimmed.indexOf("{");
    const endIdx = trimmed.lastIndexOf("}");
    if (startIdx >= 0 && endIdx > startIdx) {
      try {
        return JSON.parse(trimmed.slice(startIdx, endIdx + 1));
      } catch (_) {
        return null;
      }
    }
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    return null;
  }
}

function parseRetryDelayMs(err: any, combinedText: string): number | null {
  const retryAfterHeader =
    err?.headers?.["retry-after"] ||
    err?.response?.headers?.["retry-after"] ||
    err?.response?.headers?.get?.("retry-after");
  if (retryAfterHeader) {
    const numSec = Number(retryAfterHeader);
    if (Number.isFinite(numSec) && numSec > 0) {
      return Math.min(Math.max(Math.ceil(numSec * 1000), 1000), MAX_RETRY_DELAY_MS);
    }
  }

  const delayMatch = combinedText.match(
    /(?:"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"|retry\s+in\s+(\d+(?:\.\d+)?)s|try\s+again\s+in\s+(\d+(?:\.\d+)?)s)/i
  );
  if (delayMatch) {
    const sec = Number(delayMatch[1] || delayMatch[2] || delayMatch[3]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(Math.max(Math.ceil(sec * 1000), 1000), MAX_RETRY_DELAY_MS);
    }
  }

  return null;
}

export function extractAiErrorDetails(err: any): ExtractedAiErrorDetails {
  const rawMessage = String(err?.message || (typeof err === "string" ? err : "")).trim();
  const parsedFromMessage = tryParseJsonPayload(rawMessage);
  const nestedError =
    err?.error ||
    err?.response?.data?.error ||
    parsedFromMessage?.error ||
    parsedFromMessage ||
    {};

  const numericStatus = Number(
    err?.statusCode ||
      err?.status ||
      err?.response?.status ||
      nestedError?.code ||
      nestedError?.statusCode ||
      0
  );

  const rawCode = String(
    nestedError?.status ||
      nestedError?.code ||
      err?.code ||
      (numericStatus ? String(numericStatus) : "")
  ).trim();

  let serialized = rawMessage;
  try {
    serialized = [
      rawMessage,
      nestedError?.message ? String(nestedError.message) : "",
      nestedError?.status ? String(nestedError.status) : "",
      typeof err === "object" && err !== null ? JSON.stringify(err) : "",
    ]
      .filter(Boolean)
      .join(" | ");
  } catch (_) {}

  const lower = serialized.toLowerCase();
  const retryAfterMs = parseRetryDelayMs(err, serialized);

  // Auth / Chave inválida
  if (
    numericStatus === 401 ||
    numericStatus === 403 ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("invalid_api_key") ||
    lower.includes("incorrect api key") ||
    lower.includes("permission_denied") ||
    lower.includes("api_key_service_blocked")
  ) {
    const codeOut = numericStatus === 403 || lower.includes("permission_denied") ? 403 : 401;
    return {
      statusCode: codeOut,
      kind: "auth_error",
      rawCode: rawCode || String(codeOut),
      retryAfterMs: null,
      message: nestedError?.message || rawMessage || "Chave de API inválida ou sem permissão.",
      sanitizedDetail: sanitizeDiagnosticMessage(nestedError?.message || rawMessage || rawCode),
    };
  }

  // Modelo descontinuado, indisponível para novos usuários ou não encontrado (404 / NOT_FOUND)
  if (
    numericStatus === 404 ||
    lower.includes("no longer available") ||
    lower.includes("model_not_found") ||
    lower.includes("is not found") ||
    lower.includes("not_found") ||
    lower.includes("not supported for generatecontent") ||
    lower.includes("deprecated") ||
    (lower.includes("models/") && lower.includes("not found")) ||
    lower.includes("does not exist")
  ) {
    return {
      statusCode: 404,
      kind: "model_unavailable",
      rawCode: rawCode || "404",
      retryAfterMs: null,
      message:
        nestedError?.message ||
        rawMessage ||
        "Modelo de IA descontinuado ou indisponível para esta chave.",
      sanitizedDetail: sanitizeDiagnosticMessage(nestedError?.message || rawMessage || "404"),
    };
  }

  // Diferenciação clara entre Cota Diária/Billing Esgotada vs RPM (requisições por minuto)
  const isRpmIndicator =
    lower.includes("per minute") ||
    lower.includes("requests per minute") ||
    lower.includes("requests_per_minute") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit_exceeded") ||
    /\brpm\b/.test(lower) ||
    /\btpm\b/.test(lower);

  const isHardQuotaIndicator =
    lower.includes("limit: 0") ||
    lower.includes("limit:0") ||
    lower.includes("insufficient_quota") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("no credits remaining") ||
    lower.includes("billing") ||
    lower.includes("per day") ||
    lower.includes("per_day") ||
    lower.includes("daily limit") ||
    (lower.includes("free_tier_requests") && lower.includes("limit: 0"));

  if (
    numericStatus === 429 ||
    lower.includes("429") ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("too many requests") ||
    isRpmIndicator ||
    isHardQuotaIndicator
  ) {
    const kind: AiFailureKind =
      isHardQuotaIndicator && !isRpmIndicator
        ? "quota_exhausted"
        : isHardQuotaIndicator && lower.includes("limit: 0")
        ? "quota_exhausted"
        : !isRpmIndicator &&
          (lower.includes("insufficient_quota") ||
            lower.includes("exceeded your current quota") ||
            lower.includes("no credits remaining") ||
            lower.includes("billing") ||
            lower.includes("per day"))
        ? "quota_exhausted"
        : "rpm_limit";

    return {
      statusCode: 429,
      kind,
      rawCode: rawCode || "429",
      retryAfterMs,
      message:
        nestedError?.message ||
        rawMessage ||
        (kind === "quota_exhausted"
          ? "Cota diária ou saldo da API esgotado."
          : "Limite temporário de requisições por minuto atingido (429)."),
      sanitizedDetail: sanitizeDiagnosticMessage(nestedError?.message || rawMessage || "429"),
    };
  }

  if (
    numericStatus === 408 ||
    numericStatus === 500 ||
    numericStatus === 502 ||
    numericStatus === 503 ||
    numericStatus === 504 ||
    err?.name === "AbortError" ||
    lower.includes("408") ||
    lower.includes("503") ||
    lower.includes("high demand") ||
    lower.includes("unavailable") ||
    lower.includes("overloaded") ||
    lower.includes("deadline_exceeded") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("etimedout") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("network")
  ) {
    const transientCode =
      numericStatus === 408 || lower.includes("timeout") || err?.name === "AbortError"
        ? 408
        : numericStatus >= 500
        ? numericStatus
        : 503;
    return {
      statusCode: transientCode,
      kind: "transient",
      rawCode: rawCode || String(transientCode),
      retryAfterMs: retryAfterMs || 4000,
      message:
        nestedError?.message ||
        rawMessage ||
        (transientCode === 408
          ? "Tempo limite excedido ao aguardar resposta do modelo de IA."
          : "Serviço de IA temporariamente indisponível ou em alta demanda."),
      sanitizedDetail: sanitizeDiagnosticMessage(
        nestedError?.message || rawMessage || String(transientCode)
      ),
    };
  }

  return {
    statusCode: numericStatus || 502,
    kind: "unknown",
    rawCode: rawCode || String(numericStatus || 502),
    retryAfterMs: null,
    message: nestedError?.message || rawMessage || "Falha na comunicação com o provedor de IA.",
    sanitizedDetail: sanitizeDiagnosticMessage(
      nestedError?.message || rawMessage || "Erro desconhecido"
    ),
  };
}

function isNonTextUtilityModel(shortName: string): boolean {
  const lower = shortName.toLowerCase();
  return (
    !lower.startsWith("gemini-") ||
    lower.includes("embedding") ||
    lower.includes("imagen") ||
    lower.includes("veo") ||
    lower.includes("tts") ||
    lower.includes("aqa") ||
    lower.includes("robotics") ||
    lower.includes("computer-use") ||
    lower.includes("native-audio") ||
    lower.includes("-audio") ||
    lower.includes("-live") ||
    lower.includes("transcribe") ||
    lower.includes("lyria") ||
    lower.includes("genie") ||
    lower.includes("deep-research") ||
    lower.includes("image") ||
    lower.includes("vision") ||
    lower.includes("bisociate") ||
    isLegacyOrDeprecatedGeminiName(lower)
  );
}

function isHeavyProModel(shortName: string): boolean {
  const lower = shortName.toLowerCase();
  return !lower.includes("flash") && (lower.includes("-pro") || lower === "gemini-pro");
}

function scoreGeminiTextModel(shortName: string): number {
  const lower = shortName.toLowerCase();

  // Excluir modelos Pro pesados das tarefas rápidas em lote/chat (ficam atrás caso includePro=true)
  if (isHeavyProModel(lower)) {
    const verMatch = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
    const ver = verMatch ? parseFloat(verMatch[1]) || 0 : 0;
    return 2000 + Math.round(ver * 100);
  }

  // Tier 1 (Máxima prioridade: velocidade e estabilidade para lotes e chat)
  const tier1Scores: Record<string, number> = {
    "gemini-flash-latest": 50000,
    "gemini-3-flash-preview": 49500,
    "gemini-3-flash": 49200,
    "gemini-3.5-flash": 48900,
    "gemini-3.6-flash": 48600,
  };
  if (tier1Scores[lower] !== undefined) {
    return tier1Scores[lower];
  }
  if (lower.startsWith("gemini-3.5-flash") && !lower.includes("lite")) return 47500;
  if (lower.startsWith("gemini-3.6-flash") && !lower.includes("lite")) return 47200;

  // Tier 2 (Modelos Flash mais recentes sujeitos a alta demanda / latência maior)
  if (lower === "gemini-3.7-flash") return 40000;
  if (lower.startsWith("gemini-3.7-flash") && !lower.includes("lite")) return 39500;
  if (lower === "gemini-3.8-flash") return 39000;
  if (lower.startsWith("gemini-3.8-flash") && !lower.includes("lite")) return 38500;

  // Extrai versão (ex: 4, 3.1, 3, 2.5)
  const verMatch = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  const version = verMatch ? parseFloat(verMatch[1]) || 0 : 0;
  const versionBonus = Math.round(version * 200);
  const stabilityBonus =
    (lower.includes("-exp") ? -50 : 60) +
    (lower.includes("preview") ? -20 : 30) +
    (/-\d{2}-\d{4}$/.test(lower) || /-\d{3}$/.test(lower) ? -25 : 0);

  // Tier 3 (Demais variantes *-flash ativas na chave)
  const isFlash = lower.includes("flash");
  const isLite = lower.includes("lite");

  if (isFlash && !isLite) {
    return 30000 + versionBonus + stabilityBonus;
  }

  // Tier 4 (Variantes *-flash-lite ativas na chave)
  if (lower === "gemini-flash-lite-latest") {
    return 25000;
  }
  if (isFlash && isLite) {
    return 20000 + versionBonus + stabilityBonus;
  }

  return 5000 + versionBonus + stabilityBonus;
}

async function fetchModelsListRaw(apiKey: string): Promise<Array<{ name: string; supportedActions: string[] }>> {
  const collected: Array<{ name: string; supportedActions: string[] }> = [];
  const seen = new Set<string>();

  const ai = getGeminiClient(apiKey);
  if (ai) {
    try {
      const pager = await withTimeout(
        ai.models.list({ config: { pageSize: 100 } }),
        12000,
        "Gemini models.list"
      );
      for await (const m of pager) {
        const short = extractGeminiShortModelName(m?.name);
        if (!short || seen.has(short.toLowerCase())) continue;
        seen.add(short.toLowerCase());
        const actions = Array.isArray(m?.supportedActions)
          ? m.supportedActions.map((a) => String(a))
          : [];
        collected.push({ name: short, supportedActions: actions });
        if (collected.length >= 200) break;
      }
      if (collected.length > 0) return collected;
    } catch (_) {
      // Fallback via REST v1beta com header x-goog-api-key (sem expor chave na URL)
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
      signal: controller.signal,
    });
    if (!resp.ok) return collected;
    const json: any = await resp.json().catch(() => null);
    const list = Array.isArray(json?.models) ? json.models : [];
    for (const m of list) {
      const short = extractGeminiShortModelName(m?.name);
      if (!short || seen.has(short.toLowerCase())) continue;
      seen.add(short.toLowerCase());
      const actions = Array.isArray(m?.supportedGenerationMethods)
        ? m.supportedGenerationMethods.map((a: any) => String(a))
        : Array.isArray(m?.supportedActions)
        ? m.supportedActions.map((a: any) => String(a))
        : [];
      collected.push({ name: short, supportedActions: actions });
    }
  } catch (_) {
    // Silencioso: retorna vazio para acionar fallback estático seguro
  } finally {
    clearTimeout(timer);
  }

  return collected;
}

export async function discoverAvailableGeminiModels(options?: {
  apiKey?: string;
  forceRefresh?: boolean;
  includePro?: boolean;
}): Promise<{
  textModels: string[];
  flashModels: string[];
  imageModels: string[];
}> {
  const resolvedKey = (options?.apiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!resolvedKey) {
    return { textModels: [], flashModels: [], imageModels: [] };
  }

  const keyHash = getApiKeyFingerprint(resolvedKey);
  const cached = discoveryCacheByKeyHash.get(keyHash);
  if (
    cached &&
    !options?.forceRefresh &&
    Date.now() - cached.fetchedAt < MODEL_DISCOVERY_TTL_MS
  ) {
    const filterActive = (arr: string[]) =>
      arr.filter((m) => !isGeminiModelBlacklisted(m, resolvedKey));
    const activeFlash = filterActive(cached.flashModels);
    const activeText = filterActive(cached.textModels).filter(
      (m) => options?.includePro || m.toLowerCase().includes("flash")
    );
    const activeImage = filterActive(cached.imageModels);
    return {
      textModels: activeText.length > 0 ? activeText : filterActive(cached.textModels),
      flashModels: activeFlash,
      imageModels: activeImage,
    };
  }

  const rawModels = await fetchModelsListRaw(resolvedKey);

  const supportsGenerateContent = (actions: string[]) =>
    actions.length === 0 ||
    actions.some((a) => a.toLowerCase() === "generatecontent");

  const textCandidates = rawModels
    .filter((m) => supportsGenerateContent(m.supportedActions) && !isNonTextUtilityModel(m.name))
    .map((m) => m.name)
    .sort((a, b) => scoreGeminiTextModel(b) - scoreGeminiTextModel(a));

  const flashCandidates = textCandidates.filter((name) =>
    name.toLowerCase().includes("flash")
  );

  const imageCandidates = rawModels
    .filter(
      (m) =>
        supportsGenerateContent(m.supportedActions) &&
        m.name.toLowerCase().startsWith("gemini-") &&
        m.name.toLowerCase().includes("image") &&
        !isLegacyOrDeprecatedGeminiName(m.name)
    )
    .map((m) => m.name)
    .sort((a, b) => {
      const aVer = parseFloat(a.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] || "0");
      const bVer = parseFloat(b.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] || "0");
      return bVer - aVer;
    });

  if (textCandidates.length > 0 || imageCandidates.length > 0) {
    discoveryCacheByKeyHash.set(keyHash, {
      fetchedAt: Date.now(),
      textModels: textCandidates,
      flashModels: flashCandidates,
      imageModels: imageCandidates,
    });
  }

  const activeText = textCandidates.filter(
    (m) =>
      !isGeminiModelBlacklisted(m, resolvedKey) &&
      (options?.includePro ? !isNonTextUtilityModel(m) : m.toLowerCase().includes("flash") && !isHeavyProModel(m))
  );
  const activeFlash = flashCandidates.filter(
    (m) => !isGeminiModelBlacklisted(m, resolvedKey) && !isHeavyProModel(m)
  );

  return {
    textModels: activeText.length > 0 ? activeText : activeFlash,
    flashModels: activeFlash,
    imageModels: imageCandidates.filter((m) => !isGeminiModelBlacklisted(m, resolvedKey)),
  };
}

export async function resolveGeminiCandidateModels(options?: {
  apiKey?: string;
  preferredModel?: string | null;
  includePro?: boolean;
  forceRefresh?: boolean;
}): Promise<string[]> {
  const resolvedKey = (options?.apiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!resolvedKey) return [];

  const envPrimary = extractGeminiShortModelName(process.env.GEMINI_MODEL);
  const envFallback = extractGeminiShortModelName(process.env.GEMINI_FALLBACK_MODEL);
  const explicitPref = extractGeminiShortModelName(options?.preferredModel);

  const discovery = await discoverAvailableGeminiModels({
    apiKey: resolvedKey,
    forceRefresh: options?.forceRefresh,
    includePro: options?.includePro,
  });

  const ordered: string[] = [];
  const seen = new Set<string>();

  const pushIfValid = (raw: string, allowUnlisted = false) => {
    const short = extractGeminiShortModelName(raw);
    if (!short) return;
    const lower = short.toLowerCase();
    if (lower === "auto" || isLegacyOrDeprecatedGeminiName(lower)) return;
    if (!allowUnlisted && isGeminiModelBlacklisted(short, resolvedKey)) return;
    if (isGeminiModelBlacklisted(short, resolvedKey)) return;
    if (seen.has(lower)) return;
    seen.add(lower);
    ordered.push(short);
  };

  // 1. Preferência explícita (se não for legado nem "auto")
  if (explicitPref && !/^gemini-2\.5-/i.test(explicitPref)) {
    pushIfValid(explicitPref, true);
  }

  // 2. Variáveis de ambiente opcionais (Easypanel)
  if (envPrimary) pushIfValid(envPrimary, true);
  if (envFallback) pushIfValid(envFallback, true);

  // 3. Modelos ativos descobertos na chave (ordenados por mais recente Flash -> Lite -> Pro)
  for (const m of discovery.textModels) {
    pushIfValid(m);
  }

  // 4. Fallback estático não-legado apenas se models.list falhar ou vier vazio
  if (ordered.length === 0) {
    for (const fallback of SAFE_STATIC_GEMINI_FALLBACKS) {
      pushIfValid(fallback);
    }
  }

  return ordered;
}

export async function resolveGeminiImageModelCandidates(apiKey?: string): Promise<string[]> {
  const resolvedKey = (apiKey || process.env.GEMINI_API_KEY || "").trim();
  if (!resolvedKey) return [];

  const envImageModel = extractGeminiShortModelName(process.env.GEMINI_IMAGE_MODEL);
  const discovery = await discoverAvailableGeminiModels({ apiKey: resolvedKey });

  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    const short = extractGeminiShortModelName(name);
    if (!short) return;
    const lower = short.toLowerCase();
    if (seen.has(lower) || isGeminiModelBlacklisted(short, resolvedKey)) return;
    seen.add(lower);
    ordered.push(short);
  };

  if (envImageModel) push(envImageModel);
  for (const m of discovery.imageModels) push(m);
  if (ordered.length === 0) {
    for (const fallback of SAFE_STATIC_IMAGE_FALLBACKS) push(fallback);
  }

  return ordered;
}

function parseStructuredOutput(
  rawText: string,
  expectedType: "array" | "object",
  fromOpenAiObjectMode = false
): any {
  const jsonStr = cleanAiJsonResponse(rawText);
  if (!jsonStr) {
    throw new Error("Resposta vazia recebida do modelo de IA.");
  }

  let parsed: any = null;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (parseErr) {
    if (expectedType === "array" && !fromOpenAiObjectMode) {
      const fixes = ['"]}', "]}", "]", '"}', "}", '"]', '"} ]', '"}]'];
      for (const fix of fixes) {
        try {
          const repaired = JSON.parse(jsonStr + fix);
          if (Array.isArray(repaired)) {
            parsed = repaired;
            break;
          }
        } catch (_) {}
      }
      if (!parsed) {
        const lastBraceIndex = jsonStr.lastIndexOf("}");
        if (lastBraceIndex > 0) {
          try {
            const repaired = JSON.parse(jsonStr.substring(0, lastBraceIndex + 1) + "]");
            if (Array.isArray(repaired)) parsed = repaired;
          } catch (_) {}
        }
      }
    } else {
      const fixes = ['"}', "}", '"]}', "]}"];
      for (const fix of fixes) {
        try {
          parsed = JSON.parse(jsonStr + fix);
          break;
        } catch (_) {}
      }
    }
    if (!parsed) throw parseErr;
  }

  if (expectedType === "array") {
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        throw new Error("A IA retornou uma lista JSON vazia.");
      }
      return parsed;
    }
    if (parsed && typeof parsed === "object") {
      const candidate = parsed.results || parsed.outcomes || parsed.items || parsed.data;
      if (Array.isArray(candidate) && candidate.length > 0) {
        return candidate;
      }
      if (Array.isArray(candidate) && candidate.length === 0) {
        throw new Error("A IA retornou 'results' vazio.");
      }
    }
    throw new Error("A IA não retornou um array JSON válido.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("A IA não retornou um objeto JSON válido.");
  }
  return parsed;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout após ${Math.round(timeoutMs / 1000)}s em ${label}.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function invokeGeminiSingleAttempt(params: {
  model: string;
  prompt: string;
  systemInstruction?: string;
  geminiSchema?: any;
  maxOutputTokens?: number;
  expectedType: "array" | "object";
  timeoutMs: number;
}): Promise<any> {
  const ai = getGeminiClient();
  if (!ai) {
    const err = new Error("GEMINI_API_KEY não configurada no servidor.") as any;
    err.statusCode = 503;
    throw err;
  }

  const config: Record<string, any> = {
    responseMimeType: "application/json",
  };
  if (params.systemInstruction) {
    config.systemInstruction = params.systemInstruction;
  }
  if (params.geminiSchema) {
    config.responseSchema = params.geminiSchema;
  }
  if (params.maxOutputTokens) {
    config.maxOutputTokens = params.maxOutputTokens;
  }

  const response: GenerateContentResponse = await withTimeout(
    ai.models.generateContent({
      model: params.model,
      contents: params.prompt,
      config,
    }),
    params.timeoutMs,
    `Gemini (${params.model})`
  );

  const text = response?.text || "";
  if (!text.trim()) {
    throw new Error(`Gemini (${params.model}) retornou resposta vazia.`);
  }

  return parseStructuredOutput(text, params.expectedType, false);
}

async function invokeOpenAiSingleAttempt(params: {
  prompt: string;
  systemInstruction?: string;
  openAiFormatInstruction: string;
  maxOutputTokens?: number;
  expectedType: "array" | "object";
  timeoutMs: number;
}): Promise<any> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error("OPENAI_API_KEY não configurada no servidor.") as any;
    err.statusCode = 503;
    err.isNotConfigured = true;
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const sysContent =
      params.systemInstruction ||
      "Você é um assistente farmacêutico sênior de catálogo. Responda exclusivamente em JSON válido em português do Brasil.";
    const userContent = `${params.prompt}\n\n${params.openAiFormatInstruction}`;

    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: OPENAI_FALLBACK_MODEL,
        messages: [
          { role: "system", content: sysContent },
          { role: "user", content: userContent },
        ],
        response_format: { type: "json_object" },
        temperature: 0.1,
        ...(params.maxOutputTokens ? { max_tokens: Math.min(params.maxOutputTokens, 4096) } : {}),
      }),
    });

    const rawText = await resp.text();
    let payload: any = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch (_) {}

    if (!resp.ok) {
      const errMsg =
        payload?.error?.message || rawText || `HTTP ${resp.status} da OpenAI`;
      const err = new Error(errMsg) as any;
      err.status = resp.status;
      err.statusCode = resp.status;
      err.error = payload?.error;
      err.headers = resp.headers;
      throw err;
    }

    const content = payload?.choices?.[0]?.message?.content || "";
    if (!content.trim()) {
      throw new Error("OpenAI (gpt-4o-mini) retornou resposta vazia.");
    }

    return parseStructuredOutput(content, params.expectedType, true);
  } finally {
    clearTimeout(timer);
  }
}

interface CascadeStep {
  provider: AiProviderKey;
  modelName: string;
}

export async function generateStructuredJsonWithCascade<T = any>(params: {
  prompt: string;
  systemInstruction?: string;
  geminiSchema?: any;
  expectedType: "array" | "object";
  openAiFormatInstruction: string;
  maxOutputTokens?: number;
  enginePreference?: AiEnginePreference;
  timeoutMs?: number;
}): Promise<AiCascadeResult<T>> {
  const timeoutMs = params.timeoutMs || GEMINI_CASCADE_CALL_TIMEOUT_MS;
  const preference = params.enginePreference || "auto";
  const diagnostics: string[] = [];
  const failures: Array<{ provider: AiProviderKey; modelName: string; details: ExtractedAiErrorDetails }> = [];

  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY?.trim());

  const geminiModels = hasGemini ? await resolveGeminiCandidateModels({ includePro: false }) : [];
  const geminiSteps: CascadeStep[] = geminiModels.map((modelName) => ({
    provider: modelName.toLowerCase().includes("lite") ? "gemini-lite" : "gemini",
    modelName,
  }));

  const steps: CascadeStep[] = [];
  if (preference === "openai") {
    if (hasOpenAi) {
      steps.push({ provider: "openai", modelName: OPENAI_FALLBACK_MODEL });
    }
    steps.push(...geminiSteps);
  } else {
    // Percorre 100% dos modelos Gemini Flash / Flash-Lite disponíveis antes de recorrer à OpenAI
    if (geminiSteps.length > 0) {
      steps.push(...geminiSteps);
    } else if (hasGemini) {
      for (const fallback of SAFE_STATIC_GEMINI_FALLBACKS) {
        if (!isGeminiModelBlacklisted(fallback)) {
          steps.push({
            provider: fallback.toLowerCase().includes("lite") ? "gemini-lite" : "gemini",
            modelName: fallback,
          });
        }
      }
    }
    if (hasOpenAi) {
      steps.push({ provider: "openai", modelName: OPENAI_FALLBACK_MODEL });
    }
  }

  let geminiAuthAborted = false;

  for (const step of steps) {
    const { provider, modelName } = step;

    if (provider !== "openai") {
      if (!hasGemini) {
        diagnostics.push("Gemini: GEMINI_API_KEY não configurada no servidor.");
        failures.push({
          provider,
          modelName,
          details: {
            statusCode: 503,
            kind: "not_configured",
            rawCode: "NO_KEY",
            retryAfterMs: null,
            message: "GEMINI_API_KEY não configurada.",
            sanitizedDetail: "GEMINI_API_KEY não configurada",
          },
        });
        continue;
      }

      if (geminiAuthAborted) continue;
      if (isGeminiModelBlacklisted(modelName)) continue;
    }

    if (provider === "openai" && !hasOpenAi) {
      diagnostics.push(`OpenAI (${OPENAI_FALLBACK_MODEL}): OPENAI_API_KEY não configurada no servidor.`);
      failures.push({
        provider,
        modelName,
        details: {
          statusCode: 503,
          kind: "not_configured",
          rawCode: "NO_KEY",
          retryAfterMs: null,
          message: "OPENAI_API_KEY não configurada.",
          sanitizedDetail: "OPENAI_API_KEY não configurada",
        },
      });
      continue;
    }

    const providerLabel =
      provider === "openai" ? `OpenAI (${modelName})` : `Gemini (${modelName})`;

    let lastDetails: ExtractedAiErrorDetails | null = null;
    // Regra obrigatória de cascata rápida: ao falhar por 408/timeout, 429, 503 ou 404 em um modelo Gemini,
    // avança imediatamente para o próximo modelo Gemini disponível sem travar o lote.
    const maxAttempts = 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const data =
          provider === "openai"
            ? await invokeOpenAiSingleAttempt({
                prompt: params.prompt,
                systemInstruction: params.systemInstruction,
                openAiFormatInstruction: params.openAiFormatInstruction,
                maxOutputTokens: params.maxOutputTokens,
                expectedType: params.expectedType,
                timeoutMs,
              })
            : await invokeGeminiSingleAttempt({
                model: modelName,
                prompt: params.prompt,
                systemInstruction: params.systemInstruction,
                geminiSchema: params.geminiSchema,
                maxOutputTokens: params.maxOutputTokens,
                expectedType: params.expectedType,
                timeoutMs,
              });

        diagnostics.push(`${providerLabel}: OK.`);
        return {
          data: data as T,
          providerUsed: provider,
          providerModel: modelName,
          diagnostics,
          recommendedDelayMs: provider === "gemini-lite" ? 2200 : 1500,
        };
      } catch (err: any) {
        const details = extractAiErrorDetails(err);
        lastDetails = details;

        if (provider !== "openai" && details.kind === "model_unavailable") {
          blacklistUnavailableGeminiModel(modelName, details.sanitizedDetail);
        }

        if (provider !== "openai" && details.kind === "auth_error") {
          geminiAuthAborted = true;
        }
        break;
      }
    }

    if (lastDetails) {
      const tag =
        lastDetails.kind === "quota_exhausted"
          ? "Cota/Saldo Esgotado"
          : lastDetails.kind === "rpm_limit"
          ? "429 RPM"
          : lastDetails.kind === "auth_error"
          ? "Chave Inválida"
          : lastDetails.kind === "model_unavailable"
          ? "Modelo Indisponível"
          : lastDetails.statusCode === 408
          ? "Timeout"
          : lastDetails.rawCode || "Erro";
      diagnostics.push(`${providerLabel}: [${tag}] ${lastDetails.sanitizedDetail}`);
      failures.push({ provider, modelName, details: lastDetails });
    }
  }

  const configuredFailures = failures.filter((f) => f.details.kind !== "not_configured");
  const hasRpmFailure = configuredFailures.some((f) => f.details.kind === "rpm_limit");
  const hasQuotaExhaustedFailure = configuredFailures.some(
    (f) => f.details.kind === "quota_exhausted"
  );
  const onlyModelUnavailableAndQuota =
    configuredFailures.length > 0 &&
    configuredFailures.every(
      (f) =>
        f.details.kind === "quota_exhausted" ||
        f.details.kind === "auth_error" ||
        f.details.kind === "model_unavailable"
    );

  const isQuotaExhausted = onlyModelUnavailableAndQuota && hasQuotaExhaustedFailure;
  const isRpmLimit = hasRpmFailure && !isQuotaExhausted;

  let statusCode = 502;
  if (isQuotaExhausted || isRpmLimit) {
    statusCode = 429;
  } else if (
    configuredFailures.length > 0 &&
    configuredFailures.every((f) => f.details.kind === "auth_error")
  ) {
    statusCode = configuredFailures[0].details.statusCode;
  }

  const maxRecommendedDelay = configuredFailures.reduce((acc, f) => {
    return Math.max(acc, f.details.retryAfterMs || 0);
  }, 0);

  let userMessage: string;
  if (configuredFailures.length === 0) {
    statusCode = 503;
    userMessage =
      "Nenhuma chave de IA (GEMINI_API_KEY ou OPENAI_API_KEY) está configurada no servidor.";
  } else if (isQuotaExhausted) {
    userMessage =
      "Cota diária ou saldo esgotado nos provedores de IA disponíveis. Verifique o faturamento/cota das chaves antes de continuar.";
  } else if (isRpmLimit) {
    userMessage =
      "Limite temporário de requisições por minuto atingido (429) nos provedores de IA. Os lotes concluídos já foram salvos.";
  } else if (configuredFailures.every((f) => f.details.kind === "model_unavailable")) {
    statusCode = 502;
    userMessage =
      "Nenhum modelo Gemini compatível respondeu com esta chave. Verifique as permissões da GEMINI_API_KEY ou defina GEMINI_MODEL no servidor.";
  } else {
    userMessage =
      "Todos os provedores de IA falharam ao processar este mini-lote. Veja os detalhes no diagnóstico abaixo.";
  }

  throw createAiCascadeError(userMessage, statusCode, {
    providerDiagnostics: diagnostics,
    isQuotaExhausted,
    isRpmLimit,
    recommendedDelayMs: maxRecommendedDelay || (isRpmLimit ? 15000 : 8000),
  });
}

async function probeSingleGeminiModel(model: string): Promise<void> {
  const ai = getGeminiClient()!;
  const res = await withTimeout(
    ai.models.generateContent({
      model,
      contents: "Responda apenas OK",
      config: { maxOutputTokens: 16 },
    }),
    DIAGNOSTIC_PROBE_TIMEOUT_MS,
    model
  );
  if (!res?.text) throw new Error("Resposta vazia do modelo.");
}

async function probeGeminiSlotWithAutoAdvance(
  provider: AiProviderKey,
  label: string,
  candidates: string[],
  alreadyClaimed: Set<string>,
  hasGemini: boolean,
  congestedWarnings: AiModelProbeWarning[]
): Promise<AiProviderHealthEntry> {
  if (!hasGemini) {
    return {
      provider,
      label,
      model: "Não configurado",
      status: "Não Configurada",
      ok: false,
      latencyMs: 0,
      detail: "Variável GEMINI_API_KEY ausente no servidor.",
    };
  }

  const remaining = candidates.filter(
    (m) => !alreadyClaimed.has(m.toLowerCase()) && !isGeminiModelBlacklisted(m)
  );
  if (remaining.length === 0) {
    return {
      provider,
      label,
      model: "Não detectado",
      status: "Indisponível",
      ok: false,
      latencyMs: 0,
      detail: "Nenhum modelo Gemini compatível adicional listado nesta chave.",
    };
  }

  let lastEntry: AiProviderHealthEntry | null = null;

  for (let idx = 0; idx < remaining.length; idx++) {
    const model = remaining[idx];
    alreadyClaimed.add(model.toLowerCase());
    const startedAt = Date.now();
    try {
      await probeSingleGeminiModel(model);
      const latencyMs = Date.now() - startedAt;
      const skippedNotice =
        congestedWarnings.length > 0
          ? `ONLINE (${latencyMs}ms) • Cascata avançou após aviso em: ${congestedWarnings
              .slice(0, 3)
              .map((w) => w.model)
              .join(", ")}.`
          : `Operacional e respondendo normalmente (${latencyMs}ms).`;
      return {
        provider,
        label,
        model,
        status: "OK",
        ok: true,
        latencyMs,
        detail: skippedNotice,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startedAt;
      const details = extractAiErrorDetails(err);
      let status: AiProviderHealthEntry["status"] = "Indisponível";
      if (details.kind === "rpm_limit") status = "429 RPM";
      else if (details.kind === "quota_exhausted") status = "Cota/Saldo Esgotado";
      else if (details.kind === "auth_error") status = "Chave Inválida";

      const detailText = details.sanitizedDetail || details.message;
      lastEntry = {
        provider,
        label,
        model,
        status,
        ok: false,
        latencyMs,
        detail: detailText,
      };

      if (details.kind === "auth_error") {
        // Chave inválida não funcionará em nenhum outro modelo Gemini
        break;
      }

      congestedWarnings.push({
        model,
        status: details.statusCode === 408 ? "Timeout 12s" : status,
        latencyMs,
        detail: detailText,
      });

      if (details.kind === "model_unavailable") {
        blacklistUnavailableGeminiModel(model, details.sanitizedDetail);
      }

      // Continua testando os demais modelos Gemini Flash / Flash-Lite disponíveis na chave
      continue;
    }
  }

  return (
    lastEntry || {
      provider,
      label,
      model: remaining[0],
      status: "Indisponível",
      ok: false,
      latencyMs: 0,
      detail: "Modelo Gemini indisponível nesta chave.",
    }
  );
}

export async function checkAiProvidersHealth(): Promise<AiProvidersHealthReport> {
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY?.trim());

  const discovery = hasGemini
    ? await discoverAvailableGeminiModels({ forceRefresh: true, includePro: false })
    : { textModels: [], flashModels: [], imageModels: [] };

  const candidates = hasGemini
    ? await resolveGeminiCandidateModels({ includePro: false })
    : [];
  const claimedModels = new Set<string>();
  const congestedWarnings: AiModelProbeWarning[] = [];

  const primaryEntry = await probeGeminiSlotWithAutoAdvance(
    "gemini",
    "Gemini Principal (Ativo)",
    candidates,
    claimedModels,
    hasGemini,
    congestedWarnings
  );

  const secondaryEntry = await probeGeminiSlotWithAutoAdvance(
    "gemini-lite",
    "Gemini Secundário (Fallback)",
    candidates,
    claimedModels,
    hasGemini,
    congestedWarnings
  );

  const openAiPromise: Promise<AiProviderHealthEntry> = (async () => {
    if (!hasOpenAi) {
      return {
        provider: "openai",
        label: "OpenAI Fallback",
        model: OPENAI_FALLBACK_MODEL,
        status: "Não Configurada",
        ok: false,
        latencyMs: 0,
        detail: "Variável OPENAI_API_KEY ausente no servidor.",
      };
    }
    const startedAt = Date.now();
    const apiKey = process.env.OPENAI_API_KEY!.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DIAGNOSTIC_PROBE_TIMEOUT_MS);
    try {
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: OPENAI_FALLBACK_MODEL,
          messages: [{ role: "user", content: "Responda apenas OK" }],
          max_tokens: 5,
        }),
      });
      const rawText = await resp.text();
      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch (_) {}
      if (!resp.ok) {
        const err = new Error(payload?.error?.message || rawText || `HTTP ${resp.status}`) as any;
        err.status = resp.status;
        err.error = payload?.error;
        throw err;
      }
      return {
        provider: "openai",
        label: "OpenAI Fallback",
        model: OPENAI_FALLBACK_MODEL,
        status: "OK",
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: "Operacional e respondendo normalmente.",
      };
    } catch (err: any) {
      const details = extractAiErrorDetails(err);
      let status: AiProviderHealthEntry["status"] = "Indisponível";
      if (details.kind === "rpm_limit") status = "429 RPM";
      else if (details.kind === "quota_exhausted") status = "Cota/Saldo Esgotado";
      else if (details.kind === "auth_error") status = "Chave Inválida";
      return {
        provider: "openai",
        label: "OpenAI Fallback",
        model: OPENAI_FALLBACK_MODEL,
        status,
        ok: false,
        latencyMs: Date.now() - startedAt,
        detail: details.sanitizedDetail || details.message,
      };
    } finally {
      clearTimeout(timer);
    }
  })();

  const openAiEntry = await openAiPromise;
  const results = [primaryEntry, secondaryEntry, openAiEntry];

  const activeFlashAfterProbe = discovery.flashModels.filter(
    (m) => !isGeminiModelBlacklisted(m)
  );
  const anyGeminiHealthy = Boolean(primaryEntry.ok || secondaryEntry.ok);
  const activeGeminiModel = primaryEntry.ok
    ? primaryEntry.model
    : secondaryEntry.ok
    ? secondaryEntry.model
    : null;

  return {
    checkedAt: new Date().toISOString(),
    anyHealthy: results.some((r) => r.ok),
    anyGeminiHealthy,
    activeGeminiModel,
    congestedModels: congestedWarnings,
    availableGeminiFlashModels: activeFlashAfterProbe.slice(0, 12),
    resolvedPrimaryModel: primaryEntry.ok ? primaryEntry.model : primaryEntry.model,
    resolvedSecondaryModel: secondaryEntry.ok ? secondaryEntry.model : secondaryEntry.model,
    providers: results,
  };
}


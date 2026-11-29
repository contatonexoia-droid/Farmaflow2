import { GoogleGenAI, GenerateContentResponse } from "@google/genai";

export type AiEnginePreference = "auto" | "openai" | "deterministic";
export type AiProviderKey = "gemini" | "gemini-lite" | "openai";

export type AiFailureKind =
  | "rpm_limit"
  | "quota_exhausted"
  | "auth_error"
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

export const PRIMARY_GEMINI_MODEL = "gemini-2.5-flash";
export const SECONDARY_GEMINI_MODEL = "gemini-2.5-flash-lite";
export const OPENAI_FALLBACK_MODEL = "gpt-4o-mini";
const MAX_RETRY_DELAY_MS = 20000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function sanitizeDiagnosticMessage(raw: string): string {
  return String(raw || "")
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

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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
  // 1. Header Retry-After (segundos)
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

  // 2. Campo retryDelay do payload Gemini (ex: "12s" ou "12.4s")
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
    lower.includes("billing") ||
    lower.includes("per day") ||
    lower.includes("per_day") ||
    lower.includes("daily limit") ||
    lower.includes("free_tier_requests") && lower.includes("limit: 0");

  if (
    numericStatus === 429 ||
    lower.includes("429") ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("too many requests") ||
    isRpmIndicator ||
    isHardQuotaIndicator
  ) {
    const kind: AiFailureKind = isHardQuotaIndicator && !isRpmIndicator ? "quota_exhausted" : isHardQuotaIndicator && lower.includes("limit: 0") ? "quota_exhausted" : !isRpmIndicator && (lower.includes("insufficient_quota") || lower.includes("exceeded your current quota") || lower.includes("billing") || lower.includes("per day")) ? "quota_exhausted" : "rpm_limit";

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
    numericStatus === 500 ||
    numericStatus === 502 ||
    numericStatus === 503 ||
    numericStatus === 504 ||
    lower.includes("503") ||
    lower.includes("unavailable") ||
    lower.includes("overloaded") ||
    lower.includes("deadline_exceeded") ||
    lower.includes("timeout") ||
    lower.includes("etimedout") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("network")
  ) {
    return {
      statusCode: numericStatus >= 500 ? numericStatus : 503,
      kind: "transient",
      rawCode: rawCode || String(numericStatus || 503),
      retryAfterMs: retryAfterMs || 4000,
      message: nestedError?.message || rawMessage || "Serviço de IA temporariamente indisponível.",
      sanitizedDetail: sanitizeDiagnosticMessage(nestedError?.message || rawMessage || "503"),
    };
  }

  return {
    statusCode: numericStatus || 502,
    kind: "unknown",
    rawCode: rawCode || String(numericStatus || 502),
    retryAfterMs: null,
    message: nestedError?.message || rawMessage || "Falha na comunicação com o provedor de IA.",
    sanitizedDetail: sanitizeDiagnosticMessage(nestedError?.message || rawMessage || "Erro desconhecido"),
  };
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
  const timeoutMs = params.timeoutMs || 45000;
  const preference = params.enginePreference || "auto";
  const diagnostics: string[] = [];
  const failures: Array<{ provider: AiProviderKey; details: ExtractedAiErrorDetails }> = [];

  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY?.trim());

  const sequence: AiProviderKey[] =
    preference === "openai"
      ? ["openai", "gemini", "gemini-lite"]
      : ["gemini", "gemini-lite", "openai"];

  for (const provider of sequence) {
    if ((provider === "gemini" || provider === "gemini-lite") && !hasGemini) {
      if (provider === "gemini") {
        diagnostics.push("Gemini: GEMINI_API_KEY não configurada no servidor.");
        failures.push({
          provider,
          details: {
            statusCode: 503,
            kind: "not_configured",
            rawCode: "NO_KEY",
            retryAfterMs: null,
            message: "GEMINI_API_KEY não configurada.",
            sanitizedDetail: "GEMINI_API_KEY não configurada",
          },
        });
      }
      continue;
    }

    if (provider === "openai" && !hasOpenAi) {
      diagnostics.push("OpenAI (gpt-4o-mini): OPENAI_API_KEY não configurada no servidor.");
      failures.push({
        provider,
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

    const modelName =
      provider === "gemini"
        ? PRIMARY_GEMINI_MODEL
        : provider === "gemini-lite"
        ? SECONDARY_GEMINI_MODEL
        : OPENAI_FALLBACK_MODEL;
    const providerLabel =
      provider === "openai"
        ? `OpenAI (${modelName})`
        : `Gemini (${modelName})`;

    let lastDetails: ExtractedAiErrorDetails | null = null;
    const maxAttempts = 2;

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
          recommendedDelayMs: provider === "gemini-lite" ? 2500 : 1800,
        };
      } catch (err: any) {
        const details = extractAiErrorDetails(err);
        lastDetails = details;

        const isRetryableOnSameProvider =
          attempt < maxAttempts &&
          (details.kind === "rpm_limit" || details.kind === "transient" || details.kind === "unknown") &&
          (!details.retryAfterMs || details.retryAfterMs <= MAX_RETRY_DELAY_MS);

        if (isRetryableOnSameProvider) {
          const waitMs = details.retryAfterMs
            ? Math.min(details.retryAfterMs, MAX_RETRY_DELAY_MS)
            : details.kind === "rpm_limit"
            ? 5000
            : 2000;
          await wait(waitMs);
          continue;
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
          : lastDetails.rawCode || "Erro";
      diagnostics.push(`${providerLabel}: [${tag}] ${lastDetails.sanitizedDetail}`);
      failures.push({ provider, details: lastDetails });
    }
  }

  // Consolida diagnóstico final quando TODOS os provedores falharam
  const configuredFailures = failures.filter((f) => f.details.kind !== "not_configured");
  const hasRpmFailure = configuredFailures.some((f) => f.details.kind === "rpm_limit");
  const hasQuotaExhaustedFailure = configuredFailures.some(
    (f) => f.details.kind === "quota_exhausted"
  );
  const allConfiguredExhaustedOrAuth =
    configuredFailures.length > 0 &&
    configuredFailures.every(
      (f) => f.details.kind === "quota_exhausted" || f.details.kind === "auth_error"
    );

  const isQuotaExhausted = allConfiguredExhaustedOrAuth && hasQuotaExhaustedFailure;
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
      "Cota diária ou saldo esgotado em todos os provedores de IA configurados. Verifique o faturamento/cota das chaves antes de continuar.";
  } else if (isRpmLimit) {
    userMessage =
      "Limite temporário de requisições por minuto atingido (429) nos provedores de IA. Os lotes concluídos já foram salvos.";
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

export async function checkAiProvidersHealth(): Promise<{
  checkedAt: string;
  anyHealthy: boolean;
  providers: AiProviderHealthEntry[];
}> {
  const checks: Array<{
    provider: AiProviderKey;
    label: string;
    model: string;
    run: () => Promise<void>;
    isConfigured: boolean;
  }> = [
    {
      provider: "gemini",
      label: "Gemini Principal",
      model: PRIMARY_GEMINI_MODEL,
      isConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      run: async () => {
        const ai = getGeminiClient()!;
        const res = await withTimeout(
          ai.models.generateContent({
            model: PRIMARY_GEMINI_MODEL,
            contents: "Responda apenas OK",
            config: { maxOutputTokens: 16 },
          }),
          15000,
          PRIMARY_GEMINI_MODEL
        );
        if (!res?.text) throw new Error("Resposta vazia do modelo.");
      },
    },
    {
      provider: "gemini-lite",
      label: "Gemini Lite (Cota Independente)",
      model: SECONDARY_GEMINI_MODEL,
      isConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      run: async () => {
        const ai = getGeminiClient()!;
        const res = await withTimeout(
          ai.models.generateContent({
            model: SECONDARY_GEMINI_MODEL,
            contents: "Responda apenas OK",
            config: { maxOutputTokens: 16 },
          }),
          15000,
          SECONDARY_GEMINI_MODEL
        );
        if (!res?.text) throw new Error("Resposta vazia do modelo.");
      },
    },
    {
      provider: "openai",
      label: "OpenAI Fallback",
      model: OPENAI_FALLBACK_MODEL,
      isConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      run: async () => {
        const apiKey = process.env.OPENAI_API_KEY!.trim();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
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
        } finally {
          clearTimeout(timer);
        }
      },
    },
  ];

  const results = await Promise.all(
    checks.map(async (item): Promise<AiProviderHealthEntry> => {
      if (!item.isConfigured) {
        return {
          provider: item.provider,
          label: item.label,
          model: item.model,
          status: "Não Configurada",
          ok: false,
          latencyMs: 0,
          detail:
            item.provider === "openai"
              ? "Variável OPENAI_API_KEY ausente no servidor."
              : "Variável GEMINI_API_KEY ausente no servidor.",
        };
      }

      const startedAt = Date.now();
      try {
        await item.run();
        return {
          provider: item.provider,
          label: item.label,
          model: item.model,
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
          provider: item.provider,
          label: item.label,
          model: item.model,
          status,
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: details.sanitizedDetail || details.message,
        };
      }
    })
  );

  return {
    checkedAt: new Date().toISOString(),
    anyHealthy: results.some((r) => r.ok),
    providers: results,
  };
}

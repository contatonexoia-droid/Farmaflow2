import type { SupabaseClient } from "@supabase/supabase-js";
import { evolutionApiService } from "./evolutionApiService.js";
import {
  getLastAttendantMemory,
  extractAssignedUserIdFromHandoffReason,
  resolveStoreAgentNamesMap,
  isGenericAgentPlaceholderName,
  type AuthenticatedChatActor,
} from "./chatAssignmentService.js";

export type ChatCloseReasonCode =
  | "venda_fechada"
  | "retirada_loja"
  | "cliente_parou_responder"
  | "falta_estoque"
  | "preco_frete"
  | "duvida_informacao"
  | "sem_motivo";

export const CHAT_CLOSE_REASON_LABELS: Record<ChatCloseReasonCode, string> = {
  venda_fechada: "Venda fechada (Entrega)",
  retirada_loja: "Vai retirar na loja",
  cliente_parou_responder: "Cliente parou de responder",
  falta_estoque: "Falta de estoque",
  preco_frete: "Preço / Frete",
  duvida_informacao: "Apenas dúvida / Informação",
  sem_motivo: "Finalizado sem motivo",
};

export const VALID_CHAT_CLOSE_REASONS = new Set<ChatCloseReasonCode>([
  "venda_fechada",
  "retirada_loja",
  "cliente_parou_responder",
  "falta_estoque",
  "preco_frete",
  "duvida_informacao",
  "sem_motivo",
]);

export interface ChatAnalyticsSettings {
  store_id: string;
  csat_enabled: boolean;
  csat_message: string;
  csat_cooldown_days: number;
  csat_expire_hours: number;
  abandon_hours: number;
  sla_first_response_minutes: number;
  sla_alerts_enabled: boolean;
  abandon_reengage_message: string;
  updated_at?: string;
}

export interface ChatCsatSurveyRecord {
  id: string;
  store_id: string;
  conversation_id: string;
  contact_id?: string | null;
  customer_phone: string;
  customer_name?: string | null;
  agent_user_id?: string | null;
  agent_name?: string | null;
  rating?: number | null;
  raw_reply?: string | null;
  status: "pending" | "answered" | "expired";
  sent_at: string;
  answered_at?: string | null;
  expires_at: string;
}

export interface ChatAnalyticsStoreOption {
  id: string;
  name: string;
  slug?: string;
  isMatrix?: boolean;
  csatEnabled?: boolean;
}

export interface ChatStoreGoalRecord {
  id?: string;
  store_id: string;
  month_ref: string;
  target_revenue: number;
  target_conversion_rate: number;
  target_first_response_minutes: number;
  target_csat: number;
  chats_per_agent_hour: number;
  updated_at?: string;
  hasGoal?: boolean;
}

export interface ChatAnalyticsStoreGoalView {
  targetRevenue: number;
  targetConversionRate: number;
  targetFirstResponseMinutes: number;
  targetCsat: number;
  chatsPerAgentHour: number;
  hasGoal: boolean;
}

export interface ChatAnalyticsStoreComparisonItem {
  rank?: number;
  storeId: string;
  storeName: string;
  isMatrix?: boolean;
  totalConversations: number;
  closedConversations: number;
  openConversations: number;
  convertedOrders: number;
  convertedCount: number;
  conversionRate: number;
  chatRevenue: number;
  revenueGenerated: number;
  avgFirstResponseMinutes: number | null;
  avgFirstResponseSeconds: number | null;
  abandonedCount: number;
  abandonRate: number;
  abandonmentRate: number;
  storePickupCount: number;
  pickupInStoreCount: number;
  csatAverage: number | null;
  csatCount: number;
  csatTotalAnswered: number;
  csatEnabled: boolean;
  goal: ChatAnalyticsStoreGoalView;
  revenueProgressPct: number | null;
  conversionProgressPct: number;
  conversionHit: boolean;
  responseTimeHit: boolean;
  csatHit: boolean;
  overallScore: number;
}

export interface ChatAnalyticsAvailableAgent {
  id: string;
  name: string;
  storeId: string;
  storeName: string;
}

export interface ChatAnalyticsAvailableChannel {
  value: string;
  label: string;
  count: number;
}

export interface ChatAnalyticsStaffingRecommendation {
  chatsPerAgentHour: number;
  daysInPeriod: number;
  peakRecommendedAgents: number;
  hourly: Array<{
    hour: number;
    label: string;
    totalCount: number;
    avgChatsPerHour: number;
    suggestedAgents: number;
    isPeak: boolean;
  }>;
  windows: Array<{
    startHour: number;
    endHour: number;
    label: string;
    avgChatsPerHour: number;
    peakChatsPerHour: number;
    suggestedAgents: number;
    isPeak: boolean;
  }>;
}

export interface ChatAnalyticsVolumeAnomalyAlert {
  isAboveNormal: boolean;
  currentTodayCount: number;
  baselineAvgCount: number;
  percentAbove: number;
  currentHourRange: string;
  suggestedExtraAgents: number;
}

export interface ChatAnalyticsOverviewResponse {
  isNetworkCapable: boolean;
  isConsolidatedView: boolean;
  activeScopeLabel: string;
  goalMonthRef: string;
  appliedFilters: {
    storeId: string;
    agentId: string;
    channel: string;
  };
  availableStores: ChatAnalyticsStoreOption[];
  availableAgents: ChatAnalyticsAvailableAgent[];
  availableChannels: ChatAnalyticsAvailableChannel[];
  storesComparison: ChatAnalyticsStoreComparisonItem[];
  storesRanking: ChatAnalyticsStoreComparisonItem[];
  networkCsatSummary: {
    activeStoresCount: number;
    totalStoresCount: number;
    byStoreId: Record<string, boolean>;
  };
  period: {
    from: string;
    to: string;
    abandonHours: number;
  };
  kpis: {
    totalConversations: number;
    closedConversations: number;
    openConversations: number;
    avgFirstResponseSeconds: number | null;
    conversionRate: number;
    convertedCount: number;
    revenueGenerated: number;
    abandonmentRate: number;
    abandonedCount: number;
    botAloneRate: number;
    botAloneCount: number;
    humanHandoffRate: number;
    humanHandoffCount: number;
    csatAverage: number | null;
    csatTotalAnswered: number;
    csatTotalSent: number;
    csatResponseRate: number;
    csatDistribution: {
      rating1: number;
      rating2: number;
      rating3: number;
      rating4: number;
      rating5: number;
    };
  };
  closeReasons: Array<{
    reason: ChatCloseReasonCode;
    label: string;
    count: number;
    percentage: number;
  }>;
  hourlyDistribution: Array<{
    hour: number;
    label: string;
    count: number;
  }>;
  peakHoursLabel: string;
  staffingRecommendation: ChatAnalyticsStaffingRecommendation;
  volumeAnomalyAlert: ChatAnalyticsVolumeAnomalyAlert;
  agentsRanking: Array<{
    agentId: string;
    agentName: string;
    storeId: string;
    storeName: string;
    attendedCount: number;
    closedCount: number;
    salesCount: number;
    conversionRate: number;
    avgFirstResponseSeconds: number | null;
    csatAverage: number | null;
    csatCount: number;
  }>;
  lowRatings: Array<{
    id: string;
    conversationId: string;
    storeId: string;
    storeName: string;
    customerName: string;
    customerPhone: string;
    agentName: string;
    rating: number;
    rawReply: string;
    answeredAt: string;
    closeReason: string | null;
  }>;
}

export const DEFAULT_CSAT_MESSAGE =
  "Olá! Você foi atendido(a) por *{{atendente}}* na *{{loja}}*. De 1 a 5, como foi seu atendimento hoje? (Responda apenas com o número)";

export const DEFAULT_ABANDON_REENGAGE_MESSAGE =
  "Olá {{cliente}}! Vi que nosso atendimento ficou em aberto por aqui. Ainda posso te ajudar com seu pedido ou orçamento na {{loja}}?";

// ============================================================================
// OVERLAY EM MEMÓRIA (garante funcionamento antes mesmo da migration SQL)
// ============================================================================
const SETTINGS_CACHE_TTL_MS = 30_000;
const settingsMemoryByStore = new Map<string, ChatAnalyticsSettings>();
const settingsMemoryTsByStore = new Map<string, number>();
const storeGoalsMemoryByKey = new Map<string, ChatStoreGoalRecord>();
const conversationAnalyticsMemory = new Map<
  string,
  {
    close_reason?: ChatCloseReasonCode | null;
    closed_by_user_id?: string | null;
    closed_by_name?: string | null;
    closed_at?: string | null;
    first_human_response_at?: string | null;
    last_customer_message_at?: string | null;
    last_agent_message_at?: string | null;
    reengaged_at?: string | null;
  }
>();
const csatSurveysMemory = new Map<string, ChatCsatSurveyRecord>();

function isMissingRelationOrColumnError(err: any): boolean {
  const msg = String(err?.message || err?.details || err?.hint || "").toLowerCase();
  const code = String(err?.code || "");
  return (
    code === "42P01" ||
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find") ||
    msg.includes("schema cache")
  );
}

export function normalizeCloseReason(raw?: string | null): ChatCloseReasonCode {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase() as ChatCloseReasonCode;
  if (VALID_CHAT_CLOSE_REASONS.has(cleaned)) {
    return cleaned;
  }
  return "sem_motivo";
}

export function normalizePhoneDigits(raw?: string | null): string {
  const digits = String(raw || "")
    .split("@")[0]
    .replace(/\D/g, "");
  return digits;
}

export function buildPhoneVariants(rawPhone?: string | null): string[] {
  const digits = normalizePhoneDigits(rawPhone);
  if (!digits) return [];
  const variants = new Set<string>([digits]);

  const withoutCountry = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
  variants.add(withoutCountry);
  variants.add(`55${withoutCountry}`);

  // Variação com/sem nono dígito brasileiro (DDD + 8 ou 9 dígitos)
  if (withoutCountry.length === 11 && withoutCountry[2] === "9") {
    const withoutNine = withoutCountry.slice(0, 2) + withoutCountry.slice(3);
    variants.add(withoutNine);
    variants.add(`55${withoutNine}`);
  } else if (withoutCountry.length === 10) {
    const withNine = withoutCountry.slice(0, 2) + "9" + withoutCountry.slice(2);
    variants.add(withNine);
    variants.add(`55${withNine}`);
  }

  return Array.from(variants).filter(Boolean);
}

function getCanonicalPhoneKey(rawPhone?: string | null): string {
  const digits = normalizePhoneDigits(rawPhone);
  if (!digits) return "";
  const withoutCountry = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
  if (withoutCountry.length === 11 && withoutCountry[2] === "9") {
    return withoutCountry.slice(0, 2) + withoutCountry.slice(3);
  }
  return withoutCountry;
}

function buildDefaultSettings(storeId: string): ChatAnalyticsSettings {
  return {
    store_id: storeId,
    csat_enabled: false,
    csat_message: DEFAULT_CSAT_MESSAGE,
    csat_cooldown_days: 7,
    csat_expire_hours: 12,
    abandon_hours: 4,
    sla_first_response_minutes: 5,
    sla_alerts_enabled: true,
    abandon_reengage_message: DEFAULT_ABANDON_REENGAGE_MESSAGE,
  };
}

function normalizeSettingsRow(
  data: any,
  fallbackStoreId: string,
  memFallback?: ChatAnalyticsSettings
): ChatAnalyticsSettings {
  const rawSlaMinutes =
    data?.sla_first_response_minutes ?? memFallback?.sla_first_response_minutes ?? 5;
  const rawSlaEnabled =
    data?.sla_alerts_enabled !== undefined
      ? Boolean(data.sla_alerts_enabled)
      : memFallback?.sla_alerts_enabled !== undefined
        ? Boolean(memFallback.sla_alerts_enabled)
        : true;
  const rawReengageMsg = String(
    data?.abandon_reengage_message ||
      memFallback?.abandon_reengage_message ||
      DEFAULT_ABANDON_REENGAGE_MESSAGE
  ).trim();

  return {
    store_id: String(data?.store_id || fallbackStoreId),
    csat_enabled: Boolean(data?.csat_enabled),
    csat_message:
      String(data?.csat_message || DEFAULT_CSAT_MESSAGE).trim() || DEFAULT_CSAT_MESSAGE,
    csat_cooldown_days: Math.max(0, Number(data?.csat_cooldown_days ?? 7)),
    csat_expire_hours: Math.max(1, Number(data?.csat_expire_hours ?? 12)),
    abandon_hours: Math.max(1, Number(data?.abandon_hours ?? 4)),
    sla_first_response_minutes: Math.max(
      1,
      Math.min(120, Math.round(Number.isFinite(Number(rawSlaMinutes)) ? Number(rawSlaMinutes) : 5))
    ),
    sla_alerts_enabled: rawSlaEnabled,
    abandon_reengage_message: rawReengageMsg || DEFAULT_ABANDON_REENGAGE_MESSAGE,
    updated_at: data?.updated_at || undefined,
  };
}

// ============================================================================
// 1) CONFIGURAÇÕES DO CSAT E ALERTAS SLA POR LOJA (chat_analytics_settings)
// ============================================================================
export async function getChatAnalyticsSettings(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[] = []
): Promise<ChatAnalyticsSettings> {
  const storeCandidates = Array.from(
    new Set([storeId, ...candidateStoreIds].map((s) => String(s || "").trim()).filter(Boolean))
  );

  const nowMs = Date.now();
  for (const cand of storeCandidates) {
    const cached = settingsMemoryByStore.get(cand);
    const cachedAt = settingsMemoryTsByStore.get(cand) || 0;
    if (cached && nowMs - cachedAt < SETTINGS_CACHE_TTL_MS) {
      return cached;
    }
  }

  const memFallback =
    settingsMemoryByStore.get(storeId) ||
    storeCandidates.map((c) => settingsMemoryByStore.get(c)).find(Boolean);

  try {
    const targetCandidates = storeCandidates.length > 0 ? storeCandidates : [storeId];
    let { data, error } = await supabaseAdmin
      .from("chat_analytics_settings")
      .select(
        "store_id, csat_enabled, csat_message, csat_cooldown_days, csat_expire_hours, abandon_hours, sla_first_response_minutes, sla_alerts_enabled, abandon_reengage_message, updated_at"
      )
      .in("store_id", targetCandidates)
      .limit(1)
      .maybeSingle();

    if (error && isMissingRelationOrColumnError(error)) {
      const fallbackRes = await supabaseAdmin
        .from("chat_analytics_settings")
        .select(
          "store_id, csat_enabled, csat_message, csat_cooldown_days, csat_expire_hours, abandon_hours, updated_at"
        )
        .in("store_id", targetCandidates)
        .limit(1)
        .maybeSingle();
      data = fallbackRes.data as any;
      error = fallbackRes.error;
    }

    if (!error && data) {
      const normalized = normalizeSettingsRow(data, storeId, memFallback);
      settingsMemoryByStore.set(storeId, normalized);
      settingsMemoryTsByStore.set(storeId, nowMs);
      return normalized;
    }
  } catch {
    // Fallback em memória caso a tabela ainda não tenha sido criada
  }

  if (memFallback) {
    return memFallback;
  }

  return buildDefaultSettings(storeId);
}

export async function upsertChatAnalyticsSettings(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  input: Partial<ChatAnalyticsSettings>
): Promise<ChatAnalyticsSettings> {
  const current = await getChatAnalyticsSettings(supabaseAdmin, storeId);
  const nowIso = new Date().toISOString();

  const nextSettings: ChatAnalyticsSettings = {
    store_id: storeId,
    csat_enabled:
      typeof input.csat_enabled === "boolean" ? input.csat_enabled : current.csat_enabled,
    csat_message:
      typeof input.csat_message === "string" && input.csat_message.trim()
        ? input.csat_message.trim()
        : current.csat_message || DEFAULT_CSAT_MESSAGE,
    csat_cooldown_days:
      input.csat_cooldown_days !== undefined && Number.isFinite(Number(input.csat_cooldown_days))
        ? Math.max(0, Math.min(90, Math.round(Number(input.csat_cooldown_days))))
        : current.csat_cooldown_days,
    csat_expire_hours:
      input.csat_expire_hours !== undefined && Number.isFinite(Number(input.csat_expire_hours))
        ? Math.max(1, Math.min(72, Math.round(Number(input.csat_expire_hours))))
        : current.csat_expire_hours,
    abandon_hours:
      input.abandon_hours !== undefined && Number.isFinite(Number(input.abandon_hours))
        ? Math.max(1, Math.min(72, Math.round(Number(input.abandon_hours))))
        : current.abandon_hours,
    sla_first_response_minutes:
      input.sla_first_response_minutes !== undefined &&
      Number.isFinite(Number(input.sla_first_response_minutes))
        ? Math.max(1, Math.min(120, Math.round(Number(input.sla_first_response_minutes))))
        : current.sla_first_response_minutes ?? 5,
    sla_alerts_enabled:
      typeof input.sla_alerts_enabled === "boolean"
        ? input.sla_alerts_enabled
        : current.sla_alerts_enabled ?? true,
    abandon_reengage_message:
      typeof input.abandon_reengage_message === "string" && input.abandon_reengage_message.trim()
        ? input.abandon_reengage_message.trim()
        : current.abandon_reengage_message || DEFAULT_ABANDON_REENGAGE_MESSAGE,
    updated_at: nowIso,
  };

  settingsMemoryByStore.set(storeId, nextSettings);
  settingsMemoryTsByStore.set(storeId, Date.now());

  try {
    const { error } = await supabaseAdmin
      .from("chat_analytics_settings")
      .upsert(nextSettings, { onConflict: "store_id" });

    if (error && isMissingRelationOrColumnError(error)) {
      const legacyPayload = {
        store_id: nextSettings.store_id,
        csat_enabled: nextSettings.csat_enabled,
        csat_message: nextSettings.csat_message,
        csat_cooldown_days: nextSettings.csat_cooldown_days,
        csat_expire_hours: nextSettings.csat_expire_hours,
        abandon_hours: nextSettings.abandon_hours,
        updated_at: nextSettings.updated_at,
      };
      const { error: legacyErr } = await supabaseAdmin
        .from("chat_analytics_settings")
        .upsert(legacyPayload, { onConflict: "store_id" });
      if (legacyErr && !isMissingRelationOrColumnError(legacyErr)) {
        console.warn("[ChatAnalytics] Aviso ao salvar chat_analytics_settings (legacy):", legacyErr.message);
      }
    } else if (error) {
      console.warn("[ChatAnalytics] Aviso ao salvar chat_analytics_settings:", error.message);
    }
  } catch (err: any) {
    console.warn("[ChatAnalytics] Fallback em memória ao salvar configurações:", err?.message || err);
  }

  return nextSettings;
}

// ============================================================================
// 1B) METAS MENSAIS POR LOJA (chat_store_goals)
// ============================================================================
export function getBrazilMonthRef(dateInput: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(dateInput);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    if (y && m) return `${y}-${m}`;
  } catch {
    // Fallback
  }
  return dateInput.toISOString().slice(0, 7);
}

export function normalizeMonthRef(raw?: string | null): string {
  const clean = String(raw || "").trim();
  if (/^\d{4}-\d{2}$/.test(clean)) {
    const monthNum = Number(clean.slice(5, 7));
    if (monthNum >= 1 && monthNum <= 12) return clean;
  }
  return getBrazilMonthRef(new Date());
}

export function buildDefaultStoreGoal(storeId: string, monthRef: string): ChatStoreGoalRecord {
  return {
    store_id: storeId,
    month_ref: monthRef,
    target_revenue: 0,
    target_conversion_rate: 30,
    target_first_response_minutes: 5,
    target_csat: 4.5,
    chats_per_agent_hour: 8,
    hasGoal: false,
  };
}

function normalizeGoalRow(row: any, canonicalStoreId: string, monthRef: string): ChatStoreGoalRecord {
  return {
    id: row?.id ? String(row.id) : undefined,
    store_id: canonicalStoreId,
    month_ref: String(row?.month_ref || monthRef),
    target_revenue: Math.max(0, Number(row?.target_revenue ?? 0) || 0),
    target_conversion_rate: Math.max(
      1,
      Math.min(100, Number(row?.target_conversion_rate ?? 30) || 30)
    ),
    target_first_response_minutes: Math.max(
      0.5,
      Math.min(240, Number(row?.target_first_response_minutes ?? 5) || 5)
    ),
    target_csat: Math.max(1, Math.min(5, Number(row?.target_csat ?? 4.5) || 4.5)),
    chats_per_agent_hour: Math.max(
      1,
      Math.min(100, Math.round(Number(row?.chats_per_agent_hour ?? 8) || 8))
    ),
    updated_at: row?.updated_at ? String(row.updated_at) : undefined,
    hasGoal: true,
  };
}

export async function getChatStoreGoalsBatch(
  supabaseAdmin: SupabaseClient,
  stores: Array<{ id: string; slug?: string; candidateIds?: string[] }>,
  monthRefInput?: string | null
): Promise<Map<string, ChatStoreGoalRecord>> {
  const monthRef = normalizeMonthRef(monthRefInput);
  const result = new Map<string, ChatStoreGoalRecord>();

  const variantToCanonical = new Map<string, string>();
  const allVariants = new Set<string>();

  for (const st of stores) {
    const cleanId = String(st.id || "").trim();
    if (!cleanId) continue;
    result.set(cleanId, buildDefaultStoreGoal(cleanId, monthRef));

    const memKey = `${cleanId}::${monthRef}`;
    const mem = storeGoalsMemoryByKey.get(memKey);
    if (mem) {
      result.set(cleanId, { ...mem, hasGoal: true });
    }

    const candidates = [cleanId, st.slug || "", ...(st.candidateIds || [])]
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    for (const c of candidates) {
      allVariants.add(c);
      variantToCanonical.set(c.toLowerCase(), cleanId);
      const stripped = c.replace(/^store_/i, "").replace(/^tenant_/i, "").toLowerCase();
      if (stripped) {
        allVariants.add(stripped);
        variantToCanonical.set(stripped, cleanId);
      }
    }
  }

  if (allVariants.size === 0) return result;

  try {
    const { data, error } = await supabaseAdmin
      .from("chat_store_goals")
      .select(
        "id, store_id, month_ref, target_revenue, target_conversion_rate, target_first_response_minutes, target_csat, chats_per_agent_hour, updated_at"
      )
      .in("store_id", Array.from(allVariants))
      .eq("month_ref", monthRef);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const rawSid = String(row.store_id || "").trim().toLowerCase();
        const canonicalId =
          variantToCanonical.get(rawSid) ||
          variantToCanonical.get(rawSid.replace(/^store_/i, "").replace(/^tenant_/i, ""));
        if (!canonicalId) continue;
        const normalized = normalizeGoalRow(row, canonicalId, monthRef);
        result.set(canonicalId, normalized);
        storeGoalsMemoryByKey.set(`${canonicalId}::${monthRef}`, normalized);
      }
    }
  } catch {
    // Fallback em memória caso a tabela chat_store_goals ainda não tenha sido criada
  }

  return result;
}

export async function getChatStoreGoal(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[] = [],
  monthRefInput?: string | null
): Promise<ChatStoreGoalRecord> {
  const monthRef = normalizeMonthRef(monthRefInput);
  const map = await getChatStoreGoalsBatch(
    supabaseAdmin,
    [{ id: storeId, candidateIds: candidateStoreIds }],
    monthRef
  );
  return map.get(storeId) || buildDefaultStoreGoal(storeId, monthRef);
}

export async function upsertChatStoreGoal(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  input: {
    month_ref?: string | null;
    target_revenue?: number;
    target_conversion_rate?: number;
    target_first_response_minutes?: number;
    target_csat?: number;
    chats_per_agent_hour?: number;
  }
): Promise<ChatStoreGoalRecord> {
  const monthRef = normalizeMonthRef(input.month_ref);
  const current = await getChatStoreGoal(supabaseAdmin, storeId, [], monthRef);
  const nowIso = new Date().toISOString();

  const targetRevenue =
    input.target_revenue !== undefined && Number.isFinite(Number(input.target_revenue))
      ? Math.max(0, Number(Number(input.target_revenue).toFixed(2)))
      : current.target_revenue;

  const targetConversionRate =
    input.target_conversion_rate !== undefined &&
    Number.isFinite(Number(input.target_conversion_rate))
      ? Math.max(0, Math.min(100, Number(Number(input.target_conversion_rate).toFixed(2))))
      : current.target_conversion_rate;

  const targetFirstResponseMinutes =
    input.target_first_response_minutes !== undefined &&
    Number.isFinite(Number(input.target_first_response_minutes))
      ? Math.max(0.5, Math.min(240, Number(Number(input.target_first_response_minutes).toFixed(2))))
      : current.target_first_response_minutes;

  const targetCsat =
    input.target_csat !== undefined && Number.isFinite(Number(input.target_csat))
      ? Math.max(1, Math.min(5, Number(Number(input.target_csat).toFixed(2))))
      : current.target_csat;

  const chatsPerAgentHour =
    input.chats_per_agent_hour !== undefined && Number.isFinite(Number(input.chats_per_agent_hour))
      ? Math.max(1, Math.min(100, Math.round(Number(input.chats_per_agent_hour))))
      : current.chats_per_agent_hour;

  const nextGoal: ChatStoreGoalRecord = {
    store_id: storeId,
    month_ref: monthRef,
    target_revenue: targetRevenue,
    target_conversion_rate: targetConversionRate,
    target_first_response_minutes: targetFirstResponseMinutes,
    target_csat: targetCsat,
    chats_per_agent_hour: chatsPerAgentHour,
    updated_at: nowIso,
    hasGoal: true,
  };

  storeGoalsMemoryByKey.set(`${storeId}::${monthRef}`, nextGoal);

  try {
    const { data, error } = await supabaseAdmin
      .from("chat_store_goals")
      .upsert(
        {
          store_id: storeId,
          month_ref: monthRef,
          target_revenue: targetRevenue,
          target_conversion_rate: targetConversionRate,
          target_first_response_minutes: targetFirstResponseMinutes,
          target_csat: targetCsat,
          chats_per_agent_hour: chatsPerAgentHour,
          updated_at: nowIso,
        },
        { onConflict: "store_id,month_ref" }
      )
      .select(
        "id, store_id, month_ref, target_revenue, target_conversion_rate, target_first_response_minutes, target_csat, chats_per_agent_hour, updated_at"
      )
      .maybeSingle();

    if (!error && data) {
      const persisted = normalizeGoalRow(data, storeId, monthRef);
      storeGoalsMemoryByKey.set(`${storeId}::${monthRef}`, persisted);
      return persisted;
    }
    if (error && !isMissingRelationOrColumnError(error)) {
      console.warn("[ChatAnalytics] Aviso ao salvar chat_store_goals:", error.message);
    }
  } catch (err: any) {
    console.warn("[ChatAnalytics] Fallback em memória ao salvar metas:", err?.message || err);
  }

  return nextGoal;
}

// ============================================================================
// 2) REGISTRO LEVE DE TIMESTAMPS DE SLA E ABANDONO (SEM POLLING EXTRA)
// ============================================================================
export async function recordFirstHumanResponseIfEmpty(
  supabaseAdmin: SupabaseClient,
  conversationId: string
): Promise<void> {
  if (!conversationId) return;
  const nowIso = new Date().toISOString();

  const existingMem = conversationAnalyticsMemory.get(String(conversationId)) || {};
  if (!existingMem.first_human_response_at) {
    conversationAnalyticsMemory.set(String(conversationId), {
      ...existingMem,
      first_human_response_at: nowIso,
    });
  }

  try {
    await supabaseAdmin
      .from("chat_conversations")
      .update({ first_human_response_at: nowIso })
      .eq("id", conversationId)
      .is("first_human_response_at", null);
  } catch {
    // Non-blocking se a coluna ainda não existir
  }
}

export async function recordCustomerMessageTimestamp(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  timestampIso?: string | null
): Promise<void> {
  if (!conversationId) return;
  const cleanId = String(conversationId);
  const nowIso = timestampIso && !Number.isNaN(new Date(timestampIso).getTime())
    ? new Date(timestampIso).toISOString()
    : new Date().toISOString();

  const existingMem = conversationAnalyticsMemory.get(cleanId) || {};
  conversationAnalyticsMemory.set(cleanId, {
    ...existingMem,
    last_customer_message_at: nowIso,
    reengaged_at: null,
  });

  try {
    const { error } = await supabaseAdmin
      .from("chat_conversations")
      .update({
        last_customer_message_at: nowIso,
        reengaged_at: null,
      })
      .eq("id", cleanId);
    if (error && !isMissingRelationOrColumnError(error)) {
      console.warn("[ChatAnalytics] Aviso ao gravar last_customer_message_at:", error.message);
    }
  } catch {
    // Non-blocking se colunas ainda não existirem antes da migration
  }
}

export async function recordHumanAgentMessageTimestamps(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  opts?: { timestampIso?: string | null; markReengaged?: boolean }
): Promise<{
  first_human_response_at: string;
  last_agent_message_at: string;
  reengaged_at?: string;
} | null> {
  if (!conversationId) return null;
  const cleanId = String(conversationId);
  const nowIso =
    opts?.timestampIso && !Number.isNaN(new Date(opts.timestampIso).getTime())
      ? new Date(opts.timestampIso).toISOString()
      : new Date().toISOString();

  const existingMem = conversationAnalyticsMemory.get(cleanId) || {};
  const firstHumanTs = existingMem.first_human_response_at || nowIso;
  const nextMem: any = {
    ...existingMem,
    first_human_response_at: firstHumanTs,
    last_agent_message_at: nowIso,
  };
  if (opts?.markReengaged) {
    nextMem.reengaged_at = nowIso;
  }
  conversationAnalyticsMemory.set(cleanId, nextMem);

  try {
    await supabaseAdmin
      .from("chat_conversations")
      .update({ first_human_response_at: nowIso })
      .eq("id", cleanId)
      .is("first_human_response_at", null);
  } catch {
    // Non-blocking
  }

  try {
    const patch: Record<string, any> = {
      last_agent_message_at: nowIso,
    };
    if (opts?.markReengaged) {
      patch.reengaged_at = nowIso;
    }
    const { error } = await supabaseAdmin
      .from("chat_conversations")
      .update(patch)
      .eq("id", cleanId);
    if (error && !isMissingRelationOrColumnError(error)) {
      console.warn("[ChatAnalytics] Aviso ao gravar last_agent_message_at:", error.message);
    }
  } catch {
    // Non-blocking
  }

  return {
    first_human_response_at: firstHumanTs,
    last_agent_message_at: nowIso,
    ...(opts?.markReengaged ? { reengaged_at: nowIso } : {}),
  };
}

export function overlayConversationSlaTimestamps<T extends Record<string, any>>(
  conversations: T[]
): T[] {
  if (!Array.isArray(conversations) || conversations.length === 0) return conversations;
  const pickNewerIso = (a?: string | null, b?: string | null): string | null | undefined => {
    const ta = a ? new Date(a).getTime() : 0;
    const tb = b ? new Date(b).getTime() : 0;
    if (ta <= 0 && tb <= 0) return a ?? b ?? null;
    return tb > ta ? b : a;
  };

  for (const conv of conversations) {
    if (!conv?.id) continue;
    const mem = conversationAnalyticsMemory.get(String(conv.id));
    if (!mem) continue;
    if (!conv.first_human_response_at && mem.first_human_response_at) {
      (conv as any).first_human_response_at = mem.first_human_response_at;
    }
    const mergedCustAt = pickNewerIso(conv.last_customer_message_at, mem.last_customer_message_at);
    if (mergedCustAt) {
      (conv as any).last_customer_message_at = mergedCustAt;
    }
    const mergedAgentAt = pickNewerIso(conv.last_agent_message_at, mem.last_agent_message_at);
    if (mergedAgentAt) {
      (conv as any).last_agent_message_at = mergedAgentAt;
    }
    if (mem.reengaged_at === null && mem.last_customer_message_at) {
      const custMemMs = new Date(mem.last_customer_message_at).getTime();
      const dbReMs = conv.reengaged_at ? new Date(conv.reengaged_at).getTime() : 0;
      if (custMemMs >= dbReMs) {
        (conv as any).reengaged_at = null;
      }
    } else if (mem.reengaged_at) {
      (conv as any).reengaged_at = pickNewerIso(conv.reengaged_at, mem.reengaged_at);
    }
  }
  return conversations;
}

// ============================================================================
// 3) RESOLUÇÃO DO NOME DO ATENDENTE E LOJA
// ============================================================================
async function resolveAgentDisplayName(
  supabaseAdmin: SupabaseClient,
  agentUserId: string | null | undefined,
  fallbackName: string | null | undefined
): Promise<string | null> {
  const cleanFallback = String(fallbackName || "").trim();
  if (cleanFallback && !cleanFallback.includes("@")) {
    return cleanFallback;
  }
  const cleanId = String(agentUserId || "").trim();
  if (!cleanId) return cleanFallback || null;

  try {
    const { data: userRow } = await supabaseAdmin
      .from("users")
      .select("id, name, email")
      .eq("id", cleanId)
      .maybeSingle();

    if (userRow?.name && String(userRow.name).trim()) {
      return String(userRow.name).trim();
    }
  } catch {
    // Ignore
  }

  return cleanFallback || null;
}

async function resolveStoreDisplayName(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[] = []
): Promise<string> {
  const candidates = Array.from(
    new Set([storeId, ...candidateStoreIds].map((s) => String(s || "").trim()).filter(Boolean))
  );
  try {
    for (const cand of candidates) {
      const cleanSlug = cand.replace(/^store_/i, "");
      const { data } = await supabaseAdmin
        .from("tenants")
        .select("id, name, slug")
        .or(`id.eq.${cand},slug.eq.${cand},slug.eq.${cleanSlug}`)
        .limit(1)
        .maybeSingle();

      if (data?.name && String(data.name).trim()) {
        return String(data.name).trim();
      }
    }
  } catch {
    // Ignore
  }
  return "nossa farmácia";
}

// ============================================================================
// 4) ENCERRAMENTO COM MOTIVO + DISPARO OPCIONAL DO CSAT
// ============================================================================
export async function handleConversationFinalizedAnalytics(
  supabaseAdmin: SupabaseClient,
  params: {
    storeId: string;
    candidateStoreIds: string[];
    conversationId: string;
    closeReason?: string | null;
    previousConvSnapshot?: any;
    actor?: AuthenticatedChatActor | null;
  }
): Promise<{
  closeReason: ChatCloseReasonCode;
  agentUserId: string | null;
  agentName: string | null;
  csatDispatched: boolean;
}> {
  const {
    storeId,
    candidateStoreIds,
    conversationId,
    closeReason: rawCloseReason,
    previousConvSnapshot,
    actor,
  } = params;

  const normalizedReason = normalizeCloseReason(rawCloseReason);
  const nowIso = new Date().toISOString();

  // Ordem de prioridade estrita para identificar o atendente responsável:
  // 1) assigned_user_id na conversa antes de limpar
  // 2) last_assigned_user_id (ou memória em RAM da última atribuição)
  // 3) usuário autenticado que clicou em Finalizar
  const memoryAttendant = getLastAttendantMemory(String(conversationId));
  const resolvedAgentUserId =
    previousConvSnapshot?.assigned_user_id ||
    previousConvSnapshot?.last_assigned_user_id ||
    memoryAttendant?.userId ||
    actor?.userId ||
    null;

  const rawAgentName =
    previousConvSnapshot?.assigned_user_name ||
    previousConvSnapshot?.last_assigned_user_name ||
    memoryAttendant?.userName ||
    actor?.name ||
    null;

  const resolvedAgentName = await resolveAgentDisplayName(
    supabaseAdmin,
    resolvedAgentUserId,
    rawAgentName
  );

  // Salva no overlay em memória imediatamente
  const prevMem = conversationAnalyticsMemory.get(String(conversationId)) || {};
  conversationAnalyticsMemory.set(String(conversationId), {
    ...prevMem,
    close_reason: normalizedReason,
    closed_by_user_id: resolvedAgentUserId,
    closed_by_name: resolvedAgentName,
    closed_at: nowIso,
  });

  // Persiste os campos de analytics na conversa no Supabase (não-bloqueante se colunas ainda não existirem)
  try {
    const updatePayload: Record<string, any> = {
      close_reason: normalizedReason,
      closed_by_user_id: resolvedAgentUserId,
      closed_by_name: resolvedAgentName,
      closed_at: nowIso,
      last_assigned_user_id: resolvedAgentUserId,
      last_assigned_user_name: resolvedAgentName,
    };

    const { error } = await supabaseAdmin
      .from("chat_conversations")
      .update(updatePayload)
      .eq("id", conversationId);

    if (error && isMissingRelationOrColumnError(error)) {
      // Caso a migration ainda não tenha sido rodada, não interrompe a finalização
    }
  } catch (err: any) {
    console.warn("[ChatAnalytics] Aviso ao gravar metadados de encerramento:", err?.message || err);
  }

  // Verifica se o CSAT está habilitado para esta loja
  let csatDispatched = false;
  try {
    const settings = await getChatAnalyticsSettings(supabaseAdmin, storeId, candidateStoreIds);
    if (!settings.csat_enabled) {
      return {
        closeReason: normalizedReason,
        agentUserId: resolvedAgentUserId,
        agentName: resolvedAgentName,
        csatDispatched: false,
      };
    }

    // Regra anti-spam 1: Não enviar se o motivo for "cliente_parou_responder"
    if (normalizedReason === "cliente_parou_responder") {
      return {
        closeReason: normalizedReason,
        agentUserId: resolvedAgentUserId,
        agentName: resolvedAgentName,
        csatDispatched: false,
      };
    }

    // Regra anti-spam 2: Verificar se houve ao menos 1 mensagem enviada pelo cliente (sender_type = 'CUSTOMER')
    let customerSentMessage = false;
    try {
      const { data: custMsg } = await supabaseAdmin
        .from("chat_messages")
        .select("id")
        .eq("conversation_id", conversationId)
        .eq("sender_type", "CUSTOMER")
        .limit(1)
        .maybeSingle();
      customerSentMessage = Boolean(custMsg?.id);
    } catch {
      customerSentMessage = true;
    }

    if (!customerSentMessage) {
      return {
        closeReason: normalizedReason,
        agentUserId: resolvedAgentUserId,
        agentName: resolvedAgentName,
        csatDispatched: false,
      };
    }

    // Resolve telefone e nome do cliente (sem SELECT * para evitar ler avatar_url grande)
    let customerPhone = normalizePhoneDigits(
      previousConvSnapshot?.customer_phone || previousConvSnapshot?.contact?.phone_number || ""
    );
    let customerName =
      String(previousConvSnapshot?.customer_name || previousConvSnapshot?.contact?.name || "").trim() ||
      null;
    const contactId = previousConvSnapshot?.contact_id || null;

    if ((!customerPhone || !customerName) && contactId) {
      try {
        const { data: contactRow } = await supabaseAdmin
          .from("chat_contacts")
          .select("id, name, phone_number")
          .eq("id", contactId)
          .maybeSingle();
        if (contactRow) {
          if (!customerPhone) customerPhone = normalizePhoneDigits(contactRow.phone_number);
          if (!customerName) customerName = String(contactRow.name || "").trim() || null;
        }
      } catch {
        // Ignore
      }
    }

    if (!customerPhone || customerPhone.length < 10) {
      return {
        closeReason: normalizedReason,
        agentUserId: resolvedAgentUserId,
        agentName: resolvedAgentName,
        csatDispatched: false,
      };
    }

    // Regra anti-spam 3: Respeitar cooldown (padrão 7 dias) por cliente na mesma loja
    const cooldownDays = Math.max(0, Number(settings.csat_cooldown_days ?? 7));
    if (cooldownDays > 0) {
      const cooldownCutoffIso = new Date(
        Date.now() - cooldownDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const phoneVariants = buildPhoneVariants(customerPhone);
      const storeVariants = Array.from(
        new Set([storeId, ...candidateStoreIds].map((s) => String(s || "").trim()).filter(Boolean))
      );

      let foundRecentSurvey = false;
      try {
        const { data: recentRow, error: recentErr } = await supabaseAdmin
          .from("chat_csat_surveys")
          .select("id, sent_at")
          .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
          .in("customer_phone", phoneVariants.length > 0 ? phoneVariants : [customerPhone])
          .gte("sent_at", cooldownCutoffIso)
          .limit(1)
          .maybeSingle();

        if (!recentErr && recentRow?.id) {
          foundRecentSurvey = true;
        }
      } catch {
        // Verifica também em memória
      }

      if (!foundRecentSurvey) {
        for (const memSurvey of csatSurveysMemory.values()) {
          if (
            storeVariants.includes(memSurvey.store_id) &&
            phoneVariants.includes(memSurvey.customer_phone) &&
            memSurvey.sent_at >= cooldownCutoffIso
          ) {
            foundRecentSurvey = true;
            break;
          }
        }
      }

      if (foundRecentSurvey) {
        return {
          closeReason: normalizedReason,
          agentUserId: resolvedAgentUserId,
          agentName: resolvedAgentName,
          csatDispatched: false,
        };
      }
    }

    // Monta mensagem personalizada com {{atendente}} e {{loja}}
    const storeDisplayName = await resolveStoreDisplayName(
      supabaseAdmin,
      storeId,
      candidateStoreIds
    );
    const attendantDisplay = resolvedAgentName || "nossa equipe";
    const template = String(settings.csat_message || DEFAULT_CSAT_MESSAGE).trim() || DEFAULT_CSAT_MESSAGE;
    const formattedMessage = template
      .replace(/\{\{\s*atendente\s*\}\}/gi, attendantDisplay)
      .replace(/\{\{\s*loja\s*\}\}/gi, storeDisplayName);

    const expireHours = Math.max(1, Number(settings.csat_expire_hours ?? 12));
    const expiresAtIso = new Date(Date.now() + expireHours * 60 * 60 * 1000).toISOString();

    const connectedInst = await evolutionApiService.resolveConnectedInstanceForSending({
      storeId,
      conversationId,
    });

    if (!connectedInst?.instance_name) {
      return {
        closeReason: normalizedReason,
        agentUserId: resolvedAgentUserId,
        agentName: resolvedAgentName,
        csatDispatched: false,
      };
    }

    const surveyId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `csat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const surveyRecord: ChatCsatSurveyRecord = {
      id: surveyId,
      store_id: storeId,
      conversation_id: String(conversationId),
      contact_id: contactId ? String(contactId) : null,
      customer_phone: customerPhone,
      customer_name: customerName,
      agent_user_id: resolvedAgentUserId,
      agent_name: resolvedAgentName,
      rating: null,
      raw_reply: null,
      status: "pending",
      sent_at: nowIso,
      answered_at: null,
      expires_at: expiresAtIso,
    };

    csatSurveysMemory.set(surveyRecord.id, surveyRecord);

    try {
      const { data: insertedSurvey, error: insertErr } = await supabaseAdmin
        .from("chat_csat_surveys")
        .insert({
          store_id: surveyRecord.store_id,
          conversation_id: surveyRecord.conversation_id,
          contact_id: surveyRecord.contact_id,
          customer_phone: surveyRecord.customer_phone,
          customer_name: surveyRecord.customer_name,
          agent_user_id: surveyRecord.agent_user_id,
          agent_name: surveyRecord.agent_name,
          status: "pending",
          sent_at: surveyRecord.sent_at,
          expires_at: surveyRecord.expires_at,
        })
        .select("id")
        .maybeSingle();

      if (!insertErr && insertedSurvey?.id) {
        csatSurveysMemory.delete(surveyId);
        surveyRecord.id = String(insertedSurvey.id);
        csatSurveysMemory.set(surveyRecord.id, surveyRecord);
      }
    } catch (dbErr: any) {
      console.warn("[ChatAnalytics] Fallback em memória para chat_csat_surveys:", dbErr?.message || dbErr);
    }

    // Envia mensagem de avaliação pelo WhatsApp sem nunca bloquear o encerramento
    await evolutionApiService.sendTextMessage(
      connectedInst.instance_name,
      customerPhone,
      formattedMessage
    );
    csatDispatched = true;
  } catch (csatErr: any) {
    console.warn("[ChatAnalytics] Aviso não-bloqueante ao disparar CSAT:", csatErr?.message || csatErr);
  }

  return {
    closeReason: normalizedReason,
    agentUserId: resolvedAgentUserId,
    agentName: resolvedAgentName,
    csatDispatched,
  };
}

// ============================================================================
// 5) INTERCEPTAÇÃO SILENCIOSA DA NOTA CSAT NO WEBHOOK EVOLUTION API
// ============================================================================
export function parseCsatRatingFromText(rawText?: string | null): number | null {
  const cleaned = String(rawText || "").trim();
  if (!cleaned || cleaned.length > 32) return null;

  const exactMatch = cleaned.match(/^[1-5]$/);
  if (exactMatch) {
    return Number(exactMatch[0]);
  }

  const phraseMatch = cleaned.match(
    /^(?:nota\s*|dou\s*nota\s*|avalia[cç][aã]o\s*)?([1-5])(?:\s*estrelas?|\s*pontos?)?[.!,\s]*$/i
  );
  if (phraseMatch) {
    return Number(phraseMatch[1]);
  }

  return null;
}

export async function interceptWebhookCsatReplyIfPending(
  supabaseAdmin: SupabaseClient,
  params: {
    storeId: string;
    candidateStoreIds?: string[];
    remoteJid: string;
    text?: string | null;
    isMedia?: boolean;
    instanceName?: string | null;
  }
): Promise<{
  intercepted: boolean;
  rating?: number;
  surveyId?: string;
}> {
  const { storeId, candidateStoreIds = [], remoteJid, text, isMedia = false, instanceName } = params;
  const cleanPhone = normalizePhoneDigits(remoteJid);
  if (!cleanPhone || cleanPhone.length < 8) {
    return { intercepted: false };
  }

  const nowIso = new Date().toISOString();
  const phoneVariants = buildPhoneVariants(cleanPhone);
  const storeVariants = Array.from(
    new Set([storeId, ...candidateStoreIds].map((s) => String(s || "").trim()).filter(Boolean))
  );

  let pendingSurvey: ChatCsatSurveyRecord | null = null;

  try {
    const { data, error } = await supabaseAdmin
      .from("chat_csat_surveys")
      .select(
        "id, store_id, conversation_id, contact_id, customer_phone, customer_name, agent_user_id, agent_name, rating, raw_reply, status, sent_at, answered_at, expires_at"
      )
      .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
      .in("customer_phone", phoneVariants.length > 0 ? phoneVariants : [cleanPhone])
      .eq("status", "pending")
      .gt("expires_at", nowIso)
      .order("sent_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && data?.id) {
      pendingSurvey = data as ChatCsatSurveyRecord;
    }
  } catch {
    // Fallback em memória
  }

  if (!pendingSurvey) {
    for (const mem of Array.from(csatSurveysMemory.values()).reverse()) {
      if (
        storeVariants.includes(mem.store_id) &&
        phoneVariants.includes(mem.customer_phone) &&
        mem.status === "pending" &&
        mem.expires_at > nowIso
      ) {
        pendingSurvey = mem;
        break;
      }
    }
  }

  if (!pendingSurvey) {
    return { intercepted: false };
  }

  const parsedRating = !isMedia ? parseCsatRatingFromText(text) : null;

  // CASO A: Cliente respondeu nota válida de 1 a 5
  if (parsedRating !== null && parsedRating >= 1 && parsedRating <= 5) {
    const rawReplyText = String(text || "").trim().slice(0, 120);
    pendingSurvey.status = "answered";
    pendingSurvey.rating = parsedRating;
    pendingSurvey.raw_reply = rawReplyText;
    pendingSurvey.answered_at = nowIso;
    csatSurveysMemory.set(pendingSurvey.id, pendingSurvey);

    try {
      await supabaseAdmin
        .from("chat_csat_surveys")
        .update({
          status: "answered",
          rating: parsedRating,
          raw_reply: rawReplyText,
          answered_at: nowIso,
        })
        .eq("id", pendingSurvey.id);
    } catch (err: any) {
      console.warn("[ChatAnalytics] Aviso ao gravar nota CSAT no banco:", err?.message || err);
    }

    // Envia agradecimento curto sem reabrir a conversa e sem acionar o bot IA
    try {
      let targetInstance = String(instanceName || "").trim();
      if (!targetInstance) {
        const resolvedInst = await evolutionApiService.resolveConnectedInstanceForSending({
          storeId,
          conversationId: pendingSurvey.conversation_id,
        });
        targetInstance = resolvedInst?.instance_name || "";
      }
      if (targetInstance) {
        await evolutionApiService.sendTextMessage(
          targetInstance,
          remoteJid,
          "Obrigado pela sua avaliação! Ela nos ajuda a atender cada vez melhor."
        );
      }
    } catch (thankErr: any) {
      console.warn("[ChatAnalytics] Aviso ao enviar agradecimento CSAT:", thankErr?.message || thankErr);
    }

    return {
      intercepted: true,
      rating: parsedRating,
      surveyId: pendingSurvey.id,
    };
  }

  // CASO B: Cliente enviou qualquer outra mensagem (novo pedido, dúvida, áudio, foto)
  // Marca a pesquisa pendente como 'expired' e deixa o webhook seguir normalmente
  pendingSurvey.status = "expired";
  csatSurveysMemory.set(pendingSurvey.id, pendingSurvey);

  try {
    await supabaseAdmin
      .from("chat_csat_surveys")
      .update({ status: "expired" })
      .eq("id", pendingSurvey.id);
  } catch {
    // Non-blocking
  }

  return { intercepted: false };
}

// ============================================================================
// 6) DASHBOARD DE INDICADORES (/api/v1/chat-analytics/overview)
//    REGRA ANTI-TOAST: NUNCA usar SELECT * em chat_messages ou chat_conversations
// ============================================================================
function getBrazilHour(isoTimestamp?: string | null): number | null {
  if (!isoTimestamp) return null;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const formatter = new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      hour: "2-digit",
      hour12: false,
    });
    const rawHour = Number(formatter.format(d));
    const hourNum = rawHour === 24 ? 0 : rawHour;
    if (Number.isFinite(hourNum) && hourNum >= 0 && hourNum <= 23) {
      return hourNum;
    }
  } catch {
    // Fallback UTC-3
  }
  return (d.getUTCHours() + 21) % 24;
}

function getBrazilDateKey(isoTimestamp?: string | null): string | null {
  if (!isoTimestamp) return null;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch {
    // Fallback UTC-3
  }
  const shifted = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function parseDateBoundary(raw: string | null | undefined, bound: "start" | "end", fallback: Date): Date {
  const clean = String(raw || "").trim();
  if (!clean) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const isoWithTz =
      bound === "start" ? `${clean}T00:00:00.000-03:00` : `${clean}T23:59:59.999-03:00`;
    const parsed = new Date(isoWithTz);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed;
  }
  const parsed = new Date(clean);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

const STANDARD_CHANNEL_LABELS: Record<string, string> = {
  whatsapp_human: "WhatsApp Humano",
  whatsapp_ai: "Só IA",
  whatsapp_catalog: "Catálogo / Loja",
};

function formatChannelLabel(rawChannel: string): string {
  const lower = String(rawChannel || "").trim().toLowerCase();
  if (STANDARD_CHANNEL_LABELS[lower]) return STANDARD_CHANNEL_LABELS[lower];
  return lower
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface ChatAnalyticsTargetStoreMeta {
  id: string;
  name: string;
  slug?: string;
  isMatrix?: boolean;
  candidateIds?: string[];
}

function buildStoreKeyVariants(id?: string | null, slug?: string | null, extraCandidates: string[] = []): string[] {
  const out = new Set<string>();
  const addVariant = (raw?: string | null) => {
    const clean = String(raw || "").trim();
    if (!clean || clean === "default") return;
    out.add(clean);
    const stripped = clean.replace(/^store_/i, "").replace(/^tenant_/i, "");
    if (stripped) {
      out.add(stripped);
      out.add(`store_${stripped}`);
      out.add(stripped.replace(/_/g, "-"));
      out.add(stripped.replace(/-/g, "_"));
    }
  };
  addVariant(id);
  addVariant(slug);
  for (const c of extraCandidates) addVariant(c);
  return Array.from(out);
}

export async function getChatAnalyticsOverview(
  supabaseAdmin: SupabaseClient,
  params: {
    storeId: string;
    candidateStoreIds?: string[];
    isNetworkCapable?: boolean;
    isConsolidatedView?: boolean;
    availableStores?: ChatAnalyticsTargetStoreMeta[];
    targetStores?: ChatAnalyticsTargetStoreMeta[];
    from?: string | null;
    to?: string | null;
    agentId?: string | null;
    channel?: string | null;
  }
): Promise<ChatAnalyticsOverviewResponse> {
  const {
    storeId,
    candidateStoreIds = [],
    isNetworkCapable = false,
    isConsolidatedView = false,
  } = params;

  const rawAgentFilter = String(params.agentId || "ALL").trim();
  const agentFilterActive =
    Boolean(rawAgentFilter) && rawAgentFilter.toUpperCase() !== "ALL";
  const rawChannelFilter = String(params.channel || "ALL").trim().toLowerCase();
  const channelFilterActive =
    Boolean(rawChannelFilter) && rawChannelFilter !== "all";

  const fallbackSingleStore: ChatAnalyticsTargetStoreMeta = {
    id: storeId,
    name: "Unidade",
    isMatrix: false,
    candidateIds: candidateStoreIds,
  };

  const resolvedAvailableStores: ChatAnalyticsTargetStoreMeta[] =
    Array.isArray(params.availableStores) && params.availableStores.length > 0
      ? params.availableStores
      : [fallbackSingleStore];

  const resolvedTargetStores: ChatAnalyticsTargetStoreMeta[] =
    Array.isArray(params.targetStores) && params.targetStores.length > 0
      ? params.targetStores
      : [
          resolvedAvailableStores.find((s) => s.id === storeId) || fallbackSingleStore,
        ];

  // Mapeia cada variante de store_id/slug para a unidade canônica { id, name, isMatrix }
  const canonicalStoreByVariant = new Map<
    string,
    { id: string; name: string; isMatrix?: boolean }
  >();
  const allTargetVariantSet = new Set<string>();

  for (const st of resolvedTargetStores) {
    const variants = buildStoreKeyVariants(st.id, st.slug, st.candidateIds || []);
    for (const v of variants) {
      allTargetVariantSet.add(v);
      canonicalStoreByVariant.set(v.toLowerCase(), {
        id: st.id,
        name: st.name,
        isMatrix: Boolean(st.isMatrix),
      });
    }
  }

  if (allTargetVariantSet.size === 0) {
    for (const v of buildStoreKeyVariants(storeId, undefined, candidateStoreIds)) {
      allTargetVariantSet.add(v);
      canonicalStoreByVariant.set(v.toLowerCase(), {
        id: storeId,
        name: resolvedTargetStores[0]?.name || "Unidade",
        isMatrix: Boolean(resolvedTargetStores[0]?.isMatrix),
      });
    }
  }

  const storeVariants = Array.from(allTargetVariantSet);
  const defaultCanonicalStore = {
    id: resolvedTargetStores[0]?.id || storeId,
    name: resolvedTargetStores[0]?.name || "Unidade",
    isMatrix: Boolean(resolvedTargetStores[0]?.isMatrix),
  };

  const resolveCanonicalStore = (rawStoreId?: string | null) => {
    const clean = String(rawStoreId || "").trim().toLowerCase();
    if (!clean) return defaultCanonicalStore;
    const direct = canonicalStoreByVariant.get(clean);
    if (direct) return direct;
    const stripped = clean.replace(/^store_/i, "").replace(/^tenant_/i, "");
    return canonicalStoreByVariant.get(stripped) || defaultCanonicalStore;
  };

  // Mapeamento de variantes de TODAS as lojas disponíveis na rede para configurações CSAT & Metas
  const availableVariantToStoreId = new Map<string, string>();
  const allAvailableVariantsSet = new Set<string>();
  for (const st of resolvedAvailableStores) {
    const variants = buildStoreKeyVariants(st.id, st.slug, st.candidateIds || []);
    for (const v of variants) {
      allAvailableVariantsSet.add(v);
      availableVariantToStoreId.set(v.toLowerCase(), st.id);
    }
  }

  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  defaultFrom.setHours(0, 0, 0, 0);

  const fromDate = parseDateBoundary(params.from, "start", defaultFrom);
  const toDate = parseDateBoundary(params.to, "end", now);
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const goalMonthRef = getBrazilMonthRef(toDate);

  const csatByStoreId: Record<string, boolean> = {};
  const abandonHoursByStoreId = new Map<string, number>();
  for (const st of resolvedAvailableStores) {
    const memSetting = settingsMemoryByStore.get(st.id);
    csatByStoreId[st.id] = Boolean(memSetting?.csat_enabled);
    if (memSetting?.abandon_hours) {
      abandonHoursByStoreId.set(st.id, Math.max(1, Number(memSetting.abandon_hours)));
    }
  }

  // Carrega settings + metas mensais das lojas alvo em paralelo (lotes únicos)
  const [settingsRowsResult, storeGoalsMap] = await Promise.all([
    allAvailableVariantsSet.size > 0
      ? (async () => {
          try {
            const { data } = await supabaseAdmin
              .from("chat_analytics_settings")
              .select("store_id, csat_enabled, abandon_hours")
              .in("store_id", Array.from(allAvailableVariantsSet));
            return Array.isArray(data) ? data : [];
          } catch {
            return [];
          }
        })()
      : Promise.resolve([]),
    getChatStoreGoalsBatch(supabaseAdmin, resolvedTargetStores, goalMonthRef),
  ]);

  for (const row of settingsRowsResult) {
    const rawSid = String(row.store_id || "").trim().toLowerCase();
    const canonicalSid =
      availableVariantToStoreId.get(rawSid) ||
      availableVariantToStoreId.get(rawSid.replace(/^store_/i, ""));
    if (canonicalSid) {
      csatByStoreId[canonicalSid] = Boolean(row.csat_enabled);
      if (row.abandon_hours !== null && row.abandon_hours !== undefined) {
        abandonHoursByStoreId.set(
          canonicalSid,
          Math.max(1, Number(row.abandon_hours) || 4)
        );
      }
    }
  }

  const activeCsatStoresCount = Object.values(csatByStoreId).filter(Boolean).length;
  const enrichedAvailableStores: ChatAnalyticsStoreOption[] = resolvedAvailableStores.map(
    (s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      isMatrix: Boolean(s.isMatrix),
      csatEnabled: Boolean(csatByStoreId[s.id]),
    })
  );

  const primaryAbandonHours =
    abandonHoursByStoreId.get(defaultCanonicalStore.id) || 4;
  const defaultAbandonThresholdMs = primaryAbandonHours * 60 * 60 * 1000;

  // 1. Buscar conversas das lojas alvo no período em LOTE ÚNICO usando projeção leve (SEM SELECT *)
  let rawConversations: any[] = [];
  const convLimit = isConsolidatedView ? 3000 : 1500;
  const fullConvColumnsWithChannel =
    "id, store_id, contact_id, status, kanban_stage, channel, assigned_user_id, assigned_user_name, assigned_at, last_assigned_user_id, last_assigned_user_name, close_reason, closed_by_user_id, closed_by_name, closed_at, first_human_response_at, is_bot_active, is_human_controlled, bot_handoff_reason, last_message_at, created_at, updated_at";
  const fullConvColumns =
    "id, store_id, contact_id, status, kanban_stage, assigned_user_id, assigned_user_name, assigned_at, last_assigned_user_id, last_assigned_user_name, close_reason, closed_by_user_id, closed_by_name, closed_at, first_human_response_at, is_bot_active, is_human_controlled, bot_handoff_reason, last_message_at, created_at, updated_at";
  const baseConvColumns =
    "id, store_id, contact_id, status, kanban_stage, assigned_user_id, is_bot_active, is_human_controlled, bot_handoff_reason, last_message_at, created_at, updated_at";

  let hasChannelColumn = true;
  try {
    const { data, error } = await supabaseAdmin
      .from("chat_conversations")
      .select(fullConvColumnsWithChannel)
      .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
      .or(`created_at.gte.${fromIso},last_message_at.gte.${fromIso},updated_at.gte.${fromIso}`)
      .order("last_message_at", { ascending: false })
      .limit(convLimit);

    if (!error && Array.isArray(data)) {
      rawConversations = data;
    } else if (error && isMissingRelationOrColumnError(error)) {
      hasChannelColumn = false;
      const { data: noChanData, error: noChanErr } = await supabaseAdmin
        .from("chat_conversations")
        .select(fullConvColumns)
        .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
        .or(`created_at.gte.${fromIso},last_message_at.gte.${fromIso},updated_at.gte.${fromIso}`)
        .order("last_message_at", { ascending: false })
        .limit(convLimit);

      if (!noChanErr && Array.isArray(noChanData)) {
        rawConversations = noChanData;
      } else if (noChanErr && isMissingRelationOrColumnError(noChanErr)) {
        const { data: fallbackData } = await supabaseAdmin
          .from("chat_conversations")
          .select(baseConvColumns)
          .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
          .or(`created_at.gte.${fromIso},last_message_at.gte.${fromIso},updated_at.gte.${fromIso}`)
          .order("last_message_at", { ascending: false })
          .limit(convLimit);
        rawConversations = Array.isArray(fallbackData) ? fallbackData : [];
      }
    }
  } catch (convErr: any) {
    console.warn("[ChatAnalytics] Aviso ao consultar conversas:", convErr?.message || convErr);
  }

  // Filtra pelo intervalo [fromIso, toIso] e mescla com overlay em memória
  const conversations = rawConversations
    .map((conv) => {
      const mem = conversationAnalyticsMemory.get(String(conv.id));
      const lastAttMem = getLastAttendantMemory(String(conv.id));
      const extractedHandoffId = extractAssignedUserIdFromHandoffReason(conv.bot_handoff_reason);
      return {
        ...conv,
        assigned_user_id: conv.assigned_user_id || extractedHandoffId || null,
        close_reason: conv.close_reason || mem?.close_reason || null,
        closed_by_user_id:
          conv.closed_by_user_id ||
          mem?.closed_by_user_id ||
          conv.last_assigned_user_id ||
          lastAttMem?.userId ||
          extractedHandoffId ||
          null,
        closed_by_name:
          conv.closed_by_name ||
          mem?.closed_by_name ||
          conv.last_assigned_user_name ||
          lastAttMem?.userName ||
          null,
        closed_at: conv.closed_at || mem?.closed_at || null,
        first_human_response_at:
          conv.first_human_response_at || mem?.first_human_response_at || null,
      };
    })
    .filter((conv) => {
      const refTime =
        conv.closed_at || conv.last_message_at || conv.updated_at || conv.created_at;
      if (!refTime) return true;
      return refTime >= fromIso && refTime <= toIso;
    });

  // 2. Buscar contatos vinculados em lote (projeção leve: id, name, phone_number — NUNCA avatar_url)
  const contactIds = Array.from(
    new Set(conversations.map((c) => c.contact_id).filter(Boolean))
  );
  const contactsById = new Map<string, { id: string; name: string; phone_number: string }>();

  if (contactIds.length > 0) {
    try {
      for (let i = 0; i < contactIds.length; i += 200) {
        const chunk = contactIds.slice(i, i + 200);
        const { data: contactRows } = await supabaseAdmin
          .from("chat_contacts")
          .select("id, name, phone_number")
          .in("id", chunk);
        if (Array.isArray(contactRows)) {
          for (const row of contactRows) {
            contactsById.set(String(row.id), {
              id: String(row.id),
              name: String(row.name || "Cliente"),
              phone_number: String(row.phone_number || ""),
            });
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  // 3. Buscar metadados leves das mensagens das conversas do período (NUNCA media_url ou content)
  const conversationIds = conversations.map((c) => String(c.id));
  interface LightMsgMeta {
    id: string;
    conversation_id: string;
    sender_type: string;
    sender_id?: string | null;
    is_internal?: boolean | null;
    created_at: string;
  }
  const messagesByConvId = new Map<string, LightMsgMeta[]>();

  if (conversationIds.length > 0) {
    try {
      for (let i = 0; i < conversationIds.length; i += 150) {
        const chunk = conversationIds.slice(i, i + 150);
        const { data: msgRows, error: msgErr } = await supabaseAdmin
          .from("chat_messages")
          .select("id, conversation_id, sender_type, sender_id, is_internal, created_at")
          .in("conversation_id", chunk)
          .gte("created_at", fromIso)
          .lte("created_at", toIso)
          .order("created_at", { ascending: true })
          .limit(4500);

        if (!msgErr && Array.isArray(msgRows)) {
          for (const m of msgRows) {
            if (m.is_internal === true) continue;
            const sType = String(m.sender_type || "").toUpperCase();
            if (sType === "SYSTEM") continue;
            const cid = String(m.conversation_id);
            const list = messagesByConvId.get(cid) || [];
            list.push({
              id: String(m.id),
              conversation_id: cid,
              sender_type: sType,
              sender_id: m.sender_id || null,
              is_internal: Boolean(m.is_internal),
              created_at: String(m.created_at),
            });
            messagesByConvId.set(cid, list);
          }
        }
      }
    } catch (msgFetchErr: any) {
      console.warn("[ChatAnalytics] Aviso ao consultar metadados de mensagens:", msgFetchErr?.message || msgFetchErr);
    }
  }

  // 4. Resolver e UNIFICAR colaboradores (via resolveStoreAgentNamesMap + ID canônico sem duplicidade)
  const userNamesById = new Map<string, string>();
  const aliasToCanonicalId = new Map<string, string>();
  const canonicalAgentProfiles = new Map<
    string,
    { id: string; name: string; storeId: string; storeName: string; email?: string | null }
  >();
  const nameKeyToCanonicalId = new Map<string, string>();

  const registerUnifiedAgent = (entry: {
    primaryId: string;
    name: string;
    aliases: Array<string | null | undefined>;
    storeId: string;
    storeName: string;
    email?: string | null;
  }) => {
    const cleanPrimary = String(entry.primaryId || "").trim();
    const cleanEmail = entry.email ? String(entry.email).trim().toLowerCase() : null;
    const cleanName = String(entry.name || "").trim();
    const hasRealName = Boolean(cleanName) && !isGenericAgentPlaceholderName(cleanName);

    const allCandidateAliases = Array.from(
      new Set(
        [cleanPrimary, cleanEmail, ...entry.aliases]
          .map((v) => String(v || "").trim())
          .filter(Boolean)
      )
    );

    // Verifica se algum alias já pertence a um colaborador canônico já registrado
    let existingCanonical: string | undefined;
    for (const al of allCandidateAliases) {
      const found = aliasToCanonicalId.get(al.toLowerCase());
      if (found) {
        existingCanonical = found;
        break;
      }
    }

    // Também unifica se dentro da mesma loja dois registros possuem o mesmo nome real completo (sem e-mails conflitantes)
    if (!existingCanonical && hasRealName) {
      const nameScopeKey = `${entry.storeId}::${cleanName.toLowerCase()}`;
      const matchedByName = nameKeyToCanonicalId.get(nameScopeKey);
      if (matchedByName) {
        const prevProfile = canonicalAgentProfiles.get(matchedByName);
        if (
          !prevProfile?.email ||
          !cleanEmail ||
          prevProfile.email.toLowerCase() === cleanEmail
        ) {
          existingCanonical = matchedByName;
        }
      }
    }

    const canonicalId = existingCanonical || cleanPrimary;
    if (!canonicalId) return;

    const prev = canonicalAgentProfiles.get(canonicalId);
    const bestName =
      prev && !isGenericAgentPlaceholderName(prev.name)
        ? prev.name
        : hasRealName
          ? cleanName
          : prev?.name || "Colaborador";

    canonicalAgentProfiles.set(canonicalId, {
      id: canonicalId,
      name: bestName,
      storeId: prev?.storeId || entry.storeId,
      storeName: prev?.storeName || entry.storeName,
      email: prev?.email || cleanEmail || null,
    });

    if (hasRealName) {
      nameKeyToCanonicalId.set(`${entry.storeId}::${bestName.toLowerCase()}`, canonicalId);
    }

    for (const al of [canonicalId, ...allCandidateAliases]) {
      const lower = al.toLowerCase();
      aliasToCanonicalId.set(lower, canonicalId);
      if (!userNamesById.has(lower) || isGenericAgentPlaceholderName(userNamesById.get(lower))) {
        if (!isGenericAgentPlaceholderName(bestName)) {
          userNamesById.set(lower, bestName);
        }
      }
    }
  };

  try {
    const storeMaps = await Promise.all(
      resolvedTargetStores.map(async (st) => ({
        store: st,
        map: await resolveStoreAgentNamesMap(
          supabaseAdmin,
          st.id,
          buildStoreKeyVariants(st.id, st.slug, st.candidateIds || [])
        ),
      }))
    );

    for (const { store: st, map: storeMap } of storeMaps) {
      for (const ag of storeMap.agentsList || []) {
        const primary = String(ag.authUserId || ag.id || ag.tenantUserId || "").trim();
        if (!primary) continue;
        registerUnifiedAgent({
          primaryId: primary,
          name: ag.name,
          aliases: [
            ag.id,
            ag.authUserId,
            ag.tenantUserId,
            ag.email,
            ...(ag.identifiers || []),
          ],
          storeId: st.id,
          storeName: st.name,
          email: ag.email || null,
        });
      }

      for (const [k, v] of storeMap.namesById.entries()) {
        if (v && !isGenericAgentPlaceholderName(v)) {
          userNamesById.set(k.toLowerCase(), v);
          if (!aliasToCanonicalId.has(k.toLowerCase())) {
            const idsGroup = storeMap.identifiersByAgentId.get(k.toLowerCase()) || [k];
            registerUnifiedAgent({
              primaryId: idsGroup[0] || k,
              name: v,
              aliases: idsGroup,
              storeId: st.id,
              storeName: st.name,
            });
          }
        }
      }
    }
  } catch {
    // Fallback direto para users
  }

  const eligibleCanonicalIdsForSelectedStores = new Set<string>();

  try {
    const [{ data: userRows }, { data: tuRows }] = await Promise.all([
      supabaseAdmin
        .from("users")
        .select("id, name, email, tenant_id")
        .in("tenant_id", storeVariants.length > 0 ? storeVariants : [storeId]),
      supabaseAdmin
        .from("tenant_users")
        .select("id, supabase_user_id, user_id, name, email, tenant_id, is_active, role")
        .in("tenant_id", storeVariants.length > 0 ? storeVariants : [storeId]),
    ]);

    if (Array.isArray(userRows)) {
      for (const u of userRows) {
        if (!u?.id) continue;
        const st = resolveCanonicalStore(u.tenant_id);
        const uName = String(u.name || "").trim();
        if (uName && !isGenericAgentPlaceholderName(uName)) {
          registerUnifiedAgent({
            primaryId: String(u.id).trim(),
            name: uName,
            aliases: [String(u.id).trim(), u.email],
            storeId: st.id,
            storeName: st.name,
            email: u.email || null,
          });
        }
        const resolvedCid =
          aliasToCanonicalId.get(String(u.id).trim().toLowerCase()) ||
          (u.email ? aliasToCanonicalId.get(String(u.email).trim().toLowerCase()) : undefined) ||
          String(u.id).trim();
        if (resolvedCid) eligibleCanonicalIdsForSelectedStores.add(resolvedCid.toLowerCase());
      }
    }

    if (Array.isArray(tuRows)) {
      for (const tu of tuRows) {
        if (!tu || tu.is_active === false) continue;
        const rLower = String(tu.role || "").toLowerCase();
        if (rLower.includes("courier") || rLower.includes("entregador") || rLower.includes("motoboy")) {
          continue;
        }
        const st = resolveCanonicalStore(tu.tenant_id);
        const tuPrimary = String(tu.supabase_user_id || tu.user_id || tu.id || "").trim();
        const tuName = String(tu.name || "").trim();
        if (tuPrimary && tuName && !isGenericAgentPlaceholderName(tuName)) {
          registerUnifiedAgent({
            primaryId: tuPrimary,
            name: tuName,
            aliases: [tu.id, tu.supabase_user_id, tu.user_id, tu.email],
            storeId: st.id,
            storeName: st.name,
            email: tu.email || null,
          });
        }
        for (const cand of [tu.supabase_user_id, tu.user_id, tu.id, tu.email]) {
          const clean = String(cand || "").trim().toLowerCase();
          if (!clean) continue;
          const mapped = aliasToCanonicalId.get(clean);
          if (mapped) {
            eligibleCanonicalIdsForSelectedStores.add(mapped.toLowerCase());
            break;
          }
        }
      }
    }
  } catch {
    // Ignore
  }

  const resolveUnifiedAgentIdentity = (
    rawAgentId?: string | null,
    rawAgentName?: string | null,
    canonicalStore: { id: string; name: string } = defaultCanonicalStore
  ): { agentId: string; agentName: string } | null => {
    const cleanId = String(rawAgentId || "").trim();
    const cleanIdLower = cleanId.toLowerCase();
    const rawCandidateName =
      rawAgentName && !isGenericAgentPlaceholderName(rawAgentName)
        ? String(rawAgentName).trim()
        : "";

    if (cleanIdLower) {
      const mappedCanonical = aliasToCanonicalId.get(cleanIdLower);
      if (mappedCanonical) {
        const profile = canonicalAgentProfiles.get(mappedCanonical);
        return {
          agentId: mappedCanonical,
          agentName:
            (profile && !isGenericAgentPlaceholderName(profile.name) ? profile.name : null) ||
            userNamesById.get(cleanIdLower) ||
            rawCandidateName ||
            "Atendente",
        };
      }

      const mappedName = userNamesById.get(cleanIdLower) || rawCandidateName;
      if (mappedName && !isGenericAgentPlaceholderName(mappedName)) {
        const byName = nameKeyToCanonicalId.get(
          `${canonicalStore.id}::${mappedName.toLowerCase()}`
        );
        if (byName) {
          aliasToCanonicalId.set(cleanIdLower, byName);
          const profile = canonicalAgentProfiles.get(byName);
          return {
            agentId: byName,
            agentName: profile?.name || mappedName,
          };
        }
      }

      return {
        agentId: cleanId,
        agentName: mappedName || "Atendente",
      };
    }

    if (rawCandidateName) {
      const byName = nameKeyToCanonicalId.get(
        `${canonicalStore.id}::${rawCandidateName.toLowerCase()}`
      );
      if (byName) {
        const profile = canonicalAgentProfiles.get(byName);
        return {
          agentId: byName,
          agentName: profile?.name || rawCandidateName,
        };
      }
      return {
        agentId: `name:${rawCandidateName.toLowerCase()}`,
        agentName: rawCandidateName,
      };
    }

    return null;
  };

  // Canonicaliza o filtro agentId caso tenha sido passado por qualquer alias
  const canonicalFilterAgentId = agentFilterActive
    ? aliasToCanonicalId.get(rawAgentFilter.toLowerCase()) || rawAgentFilter
    : "ALL";
  const canonicalFilterAgentLower = canonicalFilterAgentId.toLowerCase();

  // 5. Buscar pedidos das lojas alvo no período em LOTE ÚNICO para Conversão e Receita Gerada
  let storeOrders: any[] = [];
  const ordersLimit = isConsolidatedView ? 3000 : 1500;
  try {
    const { data: ordersData, error: ordersErr } = await supabaseAdmin
      .from("orders")
      .select("id, tenant_id, total, status, date, created_at, customer")
      .in("tenant_id", storeVariants.length > 0 ? storeVariants : [storeId])
      .gte("created_at", fromIso)
      .lte("created_at", toIso)
      .limit(ordersLimit);

    if (!ordersErr && Array.isArray(ordersData)) {
      storeOrders = ordersData;
    } else {
      const { data: fallbackOrders } = await supabaseAdmin
        .from("orders")
        .select("id, tenant_id, total, status, date, customer")
        .in("tenant_id", storeVariants.length > 0 ? storeVariants : [storeId])
        .gte("date", fromIso)
        .lte("date", toIso)
        .limit(ordersLimit);
      storeOrders = Array.isArray(fallbackOrders) ? fallbackOrders : [];
    }
  } catch {
    // Ignore
  }

  const validOrders = storeOrders.filter((o) => {
    const st = String(o?.status || "").toLowerCase();
    return st !== "cancelled" && st !== "canceled" && st !== "cancelado";
  });

  const ordersByStoreAndPhoneKey = new Map<string, any[]>();
  const ordersByGlobalPhoneKey = new Map<string, any[]>();

  for (const ord of validOrders) {
    const ordStore = resolveCanonicalStore(ord?.tenant_id);
    const customerObj = ord?.customer || {};
    const phoneKey = getCanonicalPhoneKey(customerObj?.phone || "");
    if (phoneKey) {
      const storePhoneKey = `${ordStore.id}::${phoneKey}`;
      const spList = ordersByStoreAndPhoneKey.get(storePhoneKey) || [];
      spList.push(ord);
      ordersByStoreAndPhoneKey.set(storePhoneKey, spList);

      const gList = ordersByGlobalPhoneKey.get(phoneKey) || [];
      gList.push(ord);
      ordersByGlobalPhoneKey.set(phoneKey, gList);
    }
  }

  // 6. Buscar pesquisas CSAT do período em LOTE ÚNICO
  const csatById = new Map<string, ChatCsatSurveyRecord>();
  try {
    const { data: csatRows, error: csatErr } = await supabaseAdmin
      .from("chat_csat_surveys")
      .select(
        "id, store_id, conversation_id, contact_id, customer_phone, customer_name, agent_user_id, agent_name, rating, raw_reply, status, sent_at, answered_at, expires_at"
      )
      .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
      .gte("sent_at", fromIso)
      .lte("sent_at", toIso)
      .order("sent_at", { ascending: false })
      .limit(isConsolidatedView ? 2000 : 1000);

    if (!csatErr && Array.isArray(csatRows)) {
      for (const r of csatRows) {
        csatById.set(String(r.id), r as ChatCsatSurveyRecord);
      }
    }
  } catch {
    // Fallback em memória
  }

  for (const mem of csatSurveysMemory.values()) {
    if (
      storeVariants.includes(mem.store_id) &&
      mem.sent_at >= fromIso &&
      mem.sent_at <= toIso &&
      !csatById.has(mem.id)
    ) {
      csatById.set(mem.id, mem);
    }
  }

  const allCsatSurveys = Array.from(csatById.values());

  // ============================================================================
  // PRÉ-PROCESSAMENTO: CANAIS, ATENDENTES DISPONÍVEIS & FILTRAGEM CRUZADA
  // ============================================================================
  const channelCounts = new Map<string, number>([
    ["whatsapp_human", 0],
    ["whatsapp_ai", 0],
    ["whatsapp_catalog", 0],
  ]);
  const observedAgentsMap = new Map<string, ChatAnalyticsAvailableAgent>();
  for (const profile of canonicalAgentProfiles.values()) {
    const key = profile.id.toLowerCase();
    if (!isConsolidatedView && eligibleCanonicalIdsForSelectedStores.size > 0) {
      if (!eligibleCanonicalIdsForSelectedStores.has(key)) continue;
    }
    observedAgentsMap.set(key, {
      id: profile.id,
      name: profile.name,
      storeId: profile.storeId,
      storeName: profile.storeName,
    });
  }

  interface EnrichedConversation {
    conv: any;
    convId: string;
    convStore: { id: string; name: string; isMatrix?: boolean };
    isClosed: boolean;
    phoneKey: string;
    convMsgs: LightMsgMeta[];
    customerMsgs: LightMsgMeta[];
    humanMsgs: LightMsgMeta[];
    responsibleAgent: { agentId: string; agentName: string } | null;
    participatingAgentIds: Set<string>;
    hadHumanAttendance: boolean;
    firstResponseSec: number | null;
    matchingOrders: any[];
    effectiveCloseReason: ChatCloseReasonCode | null;
    isConverted: boolean;
    isAbandoned: boolean;
    channel: string;
  }

  const enrichedConversations: EnrichedConversation[] = [];

  for (const conv of conversations) {
    const convId = String(conv.id);
    const convStore = resolveCanonicalStore(conv.store_id);
    const isClosed =
      String(conv.status || "").toUpperCase() === "CLOSED" ||
      String(conv.kanban_stage || "").toLowerCase() === "finalizado" ||
      String(conv.kanban_stage || "").toUpperCase() === "CLOSED";

    const contact = conv.contact_id ? contactsById.get(String(conv.contact_id)) : undefined;
    const phoneKey = getCanonicalPhoneKey(contact?.phone_number || "");
    const convMsgs = messagesByConvId.get(convId) || [];
    const customerMsgs = convMsgs.filter((m) => m.sender_type === "CUSTOMER");
    const humanMsgs = convMsgs.filter(
      (m) => m.sender_type === "USER" || m.sender_type === "AGENT"
    );

    const rawRespUserId =
      conv.closed_by_user_id ||
      conv.assigned_user_id ||
      conv.last_assigned_user_id ||
      humanMsgs.find((m) => m.sender_id)?.sender_id ||
      null;
    const rawRespName =
      conv.closed_by_name ||
      conv.assigned_user_name ||
      conv.last_assigned_user_name ||
      null;

    const responsibleAgent = resolveUnifiedAgentIdentity(
      rawRespUserId,
      rawRespName,
      convStore
    );

    const participatingAgentIds = new Set<string>();
    if (responsibleAgent?.agentId) {
      participatingAgentIds.add(responsibleAgent.agentId.toLowerCase());
    }
    for (const hm of humanMsgs) {
      if (hm.sender_id) {
        const resolvedMsgAgent = resolveUnifiedAgentIdentity(hm.sender_id, null, convStore);
        if (resolvedMsgAgent?.agentId) {
          participatingAgentIds.add(resolvedMsgAgent.agentId.toLowerCase());
        }
      }
    }

    if (responsibleAgent && !isGenericAgentPlaceholderName(responsibleAgent.agentName)) {
      const k = responsibleAgent.agentId.toLowerCase();
      if (!observedAgentsMap.has(k)) {
        observedAgentsMap.set(k, {
          id: responsibleAgent.agentId,
          name: responsibleAgent.agentName,
          storeId: convStore.id,
          storeName: convStore.name,
        });
      }
    }

    const hadHumanAttendance =
      humanMsgs.length > 0 ||
      Boolean(rawRespUserId) ||
      Boolean(responsibleAgent?.agentId) ||
      conv.is_human_controlled === true;

    let firstResponseSec: number | null = null;
    if (customerMsgs.length > 0 && humanMsgs.length > 0) {
      const firstCustomerTs = new Date(customerMsgs[0].created_at).getTime();
      const firstHumanAfterCust = humanMsgs.find(
        (m) => new Date(m.created_at).getTime() >= firstCustomerTs
      );
      if (firstHumanAfterCust) {
        const diffSec = Math.round(
          (new Date(firstHumanAfterCust.created_at).getTime() - firstCustomerTs) / 1000
        );
        if (diffSec >= 1 && diffSec <= 86400) {
          firstResponseSec = diffSec;
        }
      }
    } else if (conv.first_human_response_at && conv.created_at) {
      const diffSec = Math.round(
        (new Date(conv.first_human_response_at).getTime() -
          new Date(conv.created_at).getTime()) /
          1000
      );
      if (diffSec >= 1 && diffSec <= 86400) {
        firstResponseSec = diffSec;
      }
    }

    const matchingOrders = phoneKey
      ? ordersByStoreAndPhoneKey.get(`${convStore.id}::${phoneKey}`) ||
        (!isConsolidatedView ? ordersByGlobalPhoneKey.get(phoneKey) || [] : [])
      : [];

    const effectiveCloseReason: ChatCloseReasonCode | null = isClosed
      ? conv.close_reason
        ? normalizeCloseReason(conv.close_reason)
        : matchingOrders.length > 0
          ? "venda_fechada"
          : "sem_motivo"
      : null;

    const isConverted =
      effectiveCloseReason === "venda_fechada" ||
      effectiveCloseReason === "retirada_loja" ||
      matchingOrders.length > 0;

    const storeAbandonHours = abandonHoursByStoreId.get(convStore.id) || primaryAbandonHours;
    const storeAbandonThresholdMs =
      storeAbandonHours * 60 * 60 * 1000 || defaultAbandonThresholdMs;

    let isAbandoned = effectiveCloseReason === "cliente_parou_responder";
    if (!isAbandoned && !isClosed) {
      const lastMsg = convMsgs.length > 0 ? convMsgs[convMsgs.length - 1] : null;
      const lastActivityTs = new Date(
        lastMsg?.created_at || conv.last_message_at || conv.updated_at || conv.created_at
      ).getTime();
      const isOldEnough =
        Number.isFinite(lastActivityTs) &&
        now.getTime() - lastActivityTs >= storeAbandonThresholdMs;

      if (isOldEnough) {
        if (lastMsg && lastMsg.sender_type === "CUSTOMER") {
          isAbandoned = true;
        } else if (!lastMsg && !hadHumanAttendance) {
          isAbandoned = true;
        }
      }
    }

    // Classificação determinística do canal (suporta coluna conv.channel customizada + heurística padrão)
    const rawExplicitChannel = String(conv.channel || "").trim().toLowerCase();
    const handoffLower = String(conv.bot_handoff_reason || "").toLowerCase();
    const hasCatalogOrder = matchingOrders.some((ord) => {
      const origin = String(ord?.customer?.orderOrigin || ord?.customer?.origin || ord?.origin || "")
        .trim()
        .toLowerCase();
      return (
        origin === "catalog" ||
        origin === "catalogo" ||
        origin === "whatsapp_catalog" ||
        origin === "store" ||
        origin === "storefront" ||
        origin === "vitrine" ||
        origin === "site"
      );
    });
    const hasCatalogHint =
      rawExplicitChannel === "whatsapp_catalog" ||
      handoffLower.includes("catalog") ||
      handoffLower.includes("vitrine") ||
      hasCatalogOrder;

    let convChannel = "whatsapp_ai";
    if (
      rawExplicitChannel &&
      rawExplicitChannel !== "whatsapp" &&
      rawExplicitChannel !== "default"
    ) {
      convChannel = rawExplicitChannel;
    } else if (hasCatalogHint) {
      convChannel = "whatsapp_catalog";
    } else if (hadHumanAttendance) {
      convChannel = "whatsapp_human";
    } else {
      convChannel = "whatsapp_ai";
    }

    channelCounts.set(convChannel, (channelCounts.get(convChannel) || 0) + 1);

    enrichedConversations.push({
      conv,
      convId,
      convStore,
      isClosed,
      phoneKey,
      convMsgs,
      customerMsgs,
      humanMsgs,
      responsibleAgent,
      participatingAgentIds,
      hadHumanAttendance,
      firstResponseSec,
      matchingOrders,
      effectiveCloseReason,
      isConverted,
      isAbandoned,
      channel: convChannel,
    });
  }

  // Lista final de atendentes disponíveis (sem duplicidade) e canais disponíveis para os seletores
  const availableAgentsMap = new Map<string, ChatAnalyticsAvailableAgent>();
  for (const ag of observedAgentsMap.values()) {
    const key = ag.id.toLowerCase();
    if (!availableAgentsMap.has(key)) {
      availableAgentsMap.set(key, ag);
    }
  }
  const availableAgents = Array.from(availableAgentsMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name, "pt-BR")
  );

  const orderedChannelKeys = [
    "whatsapp_human",
    "whatsapp_ai",
    "whatsapp_catalog",
    ...Array.from(channelCounts.keys()).filter(
      (k) => !["whatsapp_human", "whatsapp_ai", "whatsapp_catalog"].includes(k)
    ),
  ];
  const availableChannels: ChatAnalyticsAvailableChannel[] = orderedChannelKeys.map((val) => ({
    value: val,
    label: formatChannelLabel(val),
    count: channelCounts.get(val) || 0,
  }));

  // Aplica filtros agentId e channel de forma consistente
  const filteredConversations = enrichedConversations.filter((item) => {
    if (agentFilterActive) {
      if (!item.participatingAgentIds.has(canonicalFilterAgentLower)) {
        return false;
      }
    }
    if (channelFilterActive) {
      if (item.channel !== rawChannelFilter) {
        return false;
      }
    }
    return true;
  });

  const filteredConvById = new Map<string, EnrichedConversation>();
  for (const item of filteredConversations) {
    filteredConvById.set(item.convId, item);
  }

  // Inicializa acumuladores por loja para storesComparison & storesRanking
  interface StoreComparisonAccumulator {
    storeId: string;
    storeName: string;
    isMatrix: boolean;
    totalConversations: number;
    closedConversations: number;
    convertedOrders: number;
    chatRevenue: number;
    responseSamplesSec: number[];
    abandonedCount: number;
    storePickupCount: number;
    csatRatings: number[];
  }
  const storeStatsById = new Map<string, StoreComparisonAccumulator>();
  for (const st of resolvedTargetStores) {
    storeStatsById.set(st.id, {
      storeId: st.id,
      storeName: st.name,
      isMatrix: Boolean(st.isMatrix),
      totalConversations: 0,
      closedConversations: 0,
      convertedOrders: 0,
      chatRevenue: 0,
      responseSamplesSec: [],
      abandonedCount: 0,
      storePickupCount: 0,
      csatRatings: [],
    });
  }

  const getStoreAcc = (rawStoreId?: string | null): StoreComparisonAccumulator => {
    const canonical = resolveCanonicalStore(rawStoreId);
    let acc = storeStatsById.get(canonical.id);
    if (!acc) {
      acc = {
        storeId: canonical.id,
        storeName: canonical.name,
        isMatrix: Boolean(canonical.isMatrix),
        totalConversations: 0,
        closedConversations: 0,
        convertedOrders: 0,
        chatRevenue: 0,
        responseSamplesSec: [],
        abandonedCount: 0,
        storePickupCount: 0,
        csatRatings: [],
      };
      storeStatsById.set(canonical.id, acc);
    }
    return acc;
  };

  let directChatOrdersRevenue = 0;
  const countedOrderIdsForRevenue = new Set<string>();

  // Sem filtro de atendente/canal, inclui pedidos marcados com orderOrigin='chat' mesmo se cliente ainda não teve conversa no recorte
  if (!agentFilterActive && !channelFilterActive) {
    for (const ord of validOrders) {
      const ordStore = resolveCanonicalStore(ord?.tenant_id);
      const customerObj = ord?.customer || {};
      const isChatOrigin =
        String(customerObj?.orderOrigin || "").toLowerCase() === "chat" ||
        String(ord?.origin || "").toLowerCase() === "chat";
      if (isChatOrigin && ord?.id) {
        const ordIdStr = String(ord.id);
        if (!countedOrderIdsForRevenue.has(ordIdStr)) {
          countedOrderIdsForRevenue.add(ordIdStr);
          const ordTotal = Number(ord.total) || 0;
          directChatOrdersRevenue += ordTotal;
          const stAcc = getStoreAcc(ordStore.id);
          stAcc.chatRevenue += ordTotal;
        }
      }
    }
  }

  // ============================================================================
  // PROCESSAMENTO DAS MÉTRICAS (GLOBAL + POR UNIDADE) SOBRE CONVERSAS FILTRADAS
  // ============================================================================
  const totalConversations = filteredConversations.length;
  let closedConversations = 0;
  let openConversations = 0;
  let convertedCount = 0;
  let abandonedCount = 0;
  let botAloneCount = 0;
  let humanHandoffCount = 0;
  let matchedOrdersRevenue = directChatOrdersRevenue;

  const humanResponseSamplesSec: number[] = [];
  const closeReasonCounts: Record<ChatCloseReasonCode, number> = {
    venda_fechada: 0,
    retirada_loja: 0,
    cliente_parou_responder: 0,
    falta_estoque: 0,
    preco_frete: 0,
    duvida_informacao: 0,
    sem_motivo: 0,
  };

  const hourlyCounts = new Array<number>(24).fill(0);

  interface AgentAccumulator {
    agentId: string;
    agentName: string;
    storeId: string;
    storeName: string;
    storeCounts: Map<string, number>;
    attendedCount: number;
    closedCount: number;
    salesCount: number;
    responseSamplesSec: number[];
    csatRatings: number[];
  }
  const agentStatsMap = new Map<string, AgentAccumulator>();

  const getOrCreateAgentAcc = (
    agentIdRaw?: string | null,
    agentNameRaw?: string | null,
    canonicalStore: { id: string; name: string } = defaultCanonicalStore
  ): AgentAccumulator | null => {
    const resolved = resolveUnifiedAgentIdentity(agentIdRaw, agentNameRaw, canonicalStore);
    if (!resolved) return null;
    const key = resolved.agentId.toLowerCase();

    let acc = agentStatsMap.get(key);
    if (!acc) {
      acc = {
        agentId: resolved.agentId,
        agentName: resolved.agentName,
        storeId: canonicalStore.id,
        storeName: canonicalStore.name,
        storeCounts: new Map([[canonicalStore.id, 1]]),
        attendedCount: 0,
        closedCount: 0,
        salesCount: 0,
        responseSamplesSec: [],
        csatRatings: [],
      };
      agentStatsMap.set(key, acc);
    } else {
      if (
        (acc.agentName === "Atendente" || isGenericAgentPlaceholderName(acc.agentName)) &&
        resolved.agentName &&
        !isGenericAgentPlaceholderName(resolved.agentName)
      ) {
        acc.agentName = resolved.agentName;
      }
      acc.storeCounts.set(
        canonicalStore.id,
        (acc.storeCounts.get(canonicalStore.id) || 0) + 1
      );
    }
    return acc;
  };

  const convCloseReasonById = new Map<string, string | null>();
  const convCanonicalStoreById = new Map<string, { id: string; name: string }>();
  const convResponsibleAgentById = new Map<
    string,
    { userId: string | null; userName: string | null }
  >();

  for (const item of filteredConversations) {
    const {
      conv,
      convId,
      convStore,
      isClosed,
      customerMsgs,
      responsibleAgent,
      hadHumanAttendance,
      firstResponseSec,
      matchingOrders,
      effectiveCloseReason,
      isConverted,
      isAbandoned,
    } = item;

    convCanonicalStoreById.set(convId, convStore);
    const storeAcc = getStoreAcc(convStore.id);
    storeAcc.totalConversations++;

    if (isClosed) {
      closedConversations++;
      storeAcc.closedConversations++;
    } else {
      openConversations++;
    }

    if (customerMsgs.length > 0) {
      const firstCustHour = getBrazilHour(customerMsgs[0].created_at);
      if (firstCustHour !== null) hourlyCounts[firstCustHour]++;
    } else {
      const convHour = getBrazilHour(conv.created_at || conv.last_message_at);
      if (convHour !== null) hourlyCounts[convHour]++;
    }

    convResponsibleAgentById.set(convId, {
      userId: responsibleAgent?.agentId || null,
      userName: responsibleAgent?.agentName || null,
    });

    if (hadHumanAttendance) {
      humanHandoffCount++;
    } else {
      botAloneCount++;
    }

    if (firstResponseSec !== null) {
      humanResponseSamplesSec.push(firstResponseSec);
      storeAcc.responseSamplesSec.push(firstResponseSec);
    }

    for (const mOrd of matchingOrders) {
      if (mOrd?.id && !countedOrderIdsForRevenue.has(String(mOrd.id))) {
        countedOrderIdsForRevenue.add(String(mOrd.id));
        const ordTotal = Number(mOrd.total) || 0;
        matchedOrdersRevenue += ordTotal;
        storeAcc.chatRevenue += ordTotal;
      }
    }

    convCloseReasonById.set(convId, effectiveCloseReason);

    if (isClosed && effectiveCloseReason) {
      closeReasonCounts[effectiveCloseReason] =
        (closeReasonCounts[effectiveCloseReason] || 0) + 1;
      if (effectiveCloseReason === "retirada_loja") {
        storeAcc.storePickupCount++;
      }
    }

    if (isConverted) {
      convertedCount++;
      storeAcc.convertedOrders++;
    }

    if (isAbandoned) {
      abandonedCount++;
      storeAcc.abandonedCount++;
    }

    if (responsibleAgent) {
      const agentAcc = getOrCreateAgentAcc(
        responsibleAgent.agentId,
        responsibleAgent.agentName,
        convStore
      );
      if (agentAcc) {
        agentAcc.attendedCount++;
        if (isClosed) agentAcc.closedCount++;
        if (isConverted) agentAcc.salesCount++;
        if (firstResponseSec !== null) {
          agentAcc.responseSamplesSec.push(firstResponseSec);
        }
      }
    }
  }

  // Filtragem cruzada de CSAT surveys (por atendente e canal)
  const filteredCsatSurveys = allCsatSurveys.filter((survey) => {
    const convIdStr = String(survey.conversation_id || "").trim();
    const matchedConv = filteredConvById.get(convIdStr);
    if (matchedConv) return true;
    if (channelFilterActive) return false;
    if (agentFilterActive) {
      const surveyStore = resolveCanonicalStore(survey.store_id);
      const resolvedSurveyAgent = resolveUnifiedAgentIdentity(
        survey.agent_user_id,
        survey.agent_name,
        surveyStore
      );
      if (!resolvedSurveyAgent) return false;
      return resolvedSurveyAgent.agentId.toLowerCase() === canonicalFilterAgentLower;
    }
    return true;
  });

  // Processa pesquisas CSAT para KPIs, Comparativo/Ranking por Unidade, Ranking por Atendente e Alertas de Nota Baixa
  const csatDistribution = {
    rating1: 0,
    rating2: 0,
    rating3: 0,
    rating4: 0,
    rating5: 0,
  };
  const answeredCsatList: ChatCsatSurveyRecord[] = [];

  for (const survey of filteredCsatSurveys) {
    const surveyStore =
      convCanonicalStoreById.get(String(survey.conversation_id)) ||
      resolveCanonicalStore(survey.store_id);

    if (
      survey.status === "answered" &&
      typeof survey.rating === "number" &&
      survey.rating >= 1 &&
      survey.rating <= 5
    ) {
      answeredCsatList.push(survey);
      const r = Math.round(survey.rating) as 1 | 2 | 3 | 4 | 5;
      csatDistribution[`rating${r}` as keyof typeof csatDistribution]++;

      const stAcc = getStoreAcc(surveyStore.id);
      stAcc.csatRatings.push(r);

      const fallbackConvAgent = convResponsibleAgentById.get(String(survey.conversation_id));
      const effectiveSurveyAgentId = survey.agent_user_id || fallbackConvAgent?.userId || null;
      const effectiveSurveyAgentName =
        (survey.agent_name && !isGenericAgentPlaceholderName(survey.agent_name)
          ? survey.agent_name
          : fallbackConvAgent?.userName) || null;

      const agentAcc = getOrCreateAgentAcc(
        effectiveSurveyAgentId,
        effectiveSurveyAgentName,
        surveyStore
      );
      if (agentAcc) {
        agentAcc.csatRatings.push(r);
      }
    }
  }

  const csatTotalSent = filteredCsatSurveys.length;
  const csatTotalAnswered = answeredCsatList.length;
  const csatAverage =
    csatTotalAnswered > 0
      ? Number(
          (
            answeredCsatList.reduce((sum, s) => sum + (Number(s.rating) || 0), 0) /
            csatTotalAnswered
          ).toFixed(2)
        )
      : null;
  const csatResponseRate =
    csatTotalSent > 0
      ? Number(((csatTotalAnswered / csatTotalSent) * 100).toFixed(1))
      : 0;

  const avgFirstResponseSeconds =
    humanResponseSamplesSec.length > 0
      ? Math.round(
          humanResponseSamplesSec.reduce((a, b) => a + b, 0) /
            humanResponseSamplesSec.length
        )
      : null;

  const conversionRate =
    totalConversations > 0
      ? Number(((convertedCount / totalConversations) * 100).toFixed(1))
      : 0;

  const abandonmentRate =
    totalConversations > 0
      ? Number(((abandonedCount / totalConversations) * 100).toFixed(1))
      : 0;

  const botAloneRate =
    totalConversations > 0
      ? Number(((botAloneCount / totalConversations) * 100).toFixed(1))
      : 0;

  const humanHandoffRate =
    totalConversations > 0
      ? Number(((humanHandoffCount / totalConversations) * 100).toFixed(1))
      : 0;

  // Lista de Motivos de Encerramento
  const closeReasonsOrder: ChatCloseReasonCode[] = [
    "venda_fechada",
    "retirada_loja",
    "cliente_parou_responder",
    "falta_estoque",
    "preco_frete",
    "duvida_informacao",
    "sem_motivo",
  ];

  const closeReasons = closeReasonsOrder.map((code) => {
    const count = closeReasonCounts[code] || 0;
    const percentage =
      closedConversations > 0
        ? Number(((count / closedConversations) * 100).toFixed(1))
        : 0;
    return {
      reason: code,
      label: CHAT_CLOSE_REASON_LABELS[code],
      count,
      percentage,
    };
  });

  // Distribuição por Hora (00h..23h) e identificação da janela de pico
  const hourlyDistribution = hourlyCounts.map((count, hour) => ({
    hour,
    label: `${String(hour).padStart(2, "0")}h`,
    count,
  }));

  let peakStartHour = 0;
  let maxWindowCount = 0;
  for (let h = 0; h < 24; h++) {
    const windowSum = hourlyCounts[h] + hourlyCounts[(h + 1) % 24];
    if (windowSum > maxWindowCount) {
      maxWindowCount = windowSum;
      peakStartHour = h;
    }
  }
  const peakHoursLabel =
    maxWindowCount > 0
      ? `${String(peakStartHour).padStart(2, "0")}h às ${String((peakStartHour + 2) % 24).padStart(2, "0")}h`
      : "Sem volume no período";

  // ============================================================================
  // RANKING DE LOJAS COM METAS MENSAIS (Score 0–100: 40% Vendas/Conv + 30% Resp + 30% CSAT)
  // ============================================================================
  const buildStoreMetricsWithGoal = (acc: StoreComparisonAccumulator): ChatAnalyticsStoreComparisonItem => {
    const avgSec =
      acc.responseSamplesSec.length > 0
        ? Math.round(
            acc.responseSamplesSec.reduce((a, b) => a + b, 0) /
              acc.responseSamplesSec.length
          )
        : null;
    const avgMin = avgSec !== null ? Number((avgSec / 60).toFixed(1)) : null;
    const storeCsatAvg =
      acc.csatRatings.length > 0
        ? Number(
            (
              acc.csatRatings.reduce((a, b) => a + b, 0) /
              acc.csatRatings.length
            ).toFixed(2)
          )
        : null;
    const storeConvRate =
      acc.totalConversations > 0
        ? Number(((acc.convertedOrders / acc.totalConversations) * 100).toFixed(1))
        : 0;
    const storeAbandonRate =
      acc.totalConversations > 0
        ? Number(((acc.abandonedCount / acc.totalConversations) * 100).toFixed(1))
        : 0;
    const formattedRev = Number(acc.chatRevenue.toFixed(2));
    const openConvs = Math.max(0, acc.totalConversations - acc.closedConversations);

    const goalRow =
      storeGoalsMap.get(acc.storeId) || buildDefaultStoreGoal(acc.storeId, goalMonthRef);
    const goal: ChatAnalyticsStoreGoalView = {
      targetRevenue: goalRow.target_revenue,
      targetConversionRate: goalRow.target_conversion_rate,
      targetFirstResponseMinutes: goalRow.target_first_response_minutes,
      targetCsat: goalRow.target_csat,
      chatsPerAgentHour: goalRow.chats_per_agent_hour,
      hasGoal: Boolean(goalRow.hasGoal),
    };

    const conversionProgressPct =
      goal.targetConversionRate > 0
        ? Number(((storeConvRate / goal.targetConversionRate) * 100).toFixed(1))
        : storeConvRate > 0
          ? 100
          : 0;
    const convScore = Math.min(100, Math.max(0, conversionProgressPct));
    const conversionHit =
      acc.totalConversations > 0 && storeConvRate >= goal.targetConversionRate;

    let revenueProgressPct: number | null = null;
    let salesConvScore = convScore;
    if (goal.targetRevenue > 0) {
      const rawRevPct = (formattedRev / goal.targetRevenue) * 100;
      revenueProgressPct = Number(rawRevPct.toFixed(1));
      const revScore = Math.min(100, Math.max(0, rawRevPct));
      salesConvScore = (revScore + convScore) / 2;
    }

    let responseTimeHit = false;
    let responseScore = 0;
    if (avgMin !== null) {
      responseTimeHit = avgMin <= goal.targetFirstResponseMinutes;
      responseScore =
        avgMin <= goal.targetFirstResponseMinutes
          ? 100
          : Math.max(0, Math.min(100, (goal.targetFirstResponseMinutes / avgMin) * 100));
    }

    let csatHit = false;
    let csatScore = 0;
    if (storeCsatAvg !== null && acc.csatRatings.length > 0) {
      csatHit = storeCsatAvg >= goal.targetCsat;
      csatScore = Math.min(100, Math.max(0, (storeCsatAvg / Math.max(1, goal.targetCsat)) * 100));
    }

    const overallScore =
      acc.totalConversations === 0 && formattedRev === 0 && acc.csatRatings.length === 0
        ? 0
        : Math.round(salesConvScore * 0.4 + responseScore * 0.3 + csatScore * 0.3);

    return {
      storeId: acc.storeId,
      storeName: acc.storeName,
      isMatrix: acc.isMatrix,
      totalConversations: acc.totalConversations,
      closedConversations: acc.closedConversations,
      openConversations: openConvs,
      convertedOrders: acc.convertedOrders,
      convertedCount: acc.convertedOrders,
      conversionRate: storeConvRate,
      chatRevenue: formattedRev,
      revenueGenerated: formattedRev,
      avgFirstResponseMinutes: avgMin,
      avgFirstResponseSeconds: avgSec,
      abandonedCount: acc.abandonedCount,
      abandonRate: storeAbandonRate,
      abandonmentRate: storeAbandonRate,
      storePickupCount: acc.storePickupCount,
      pickupInStoreCount: acc.storePickupCount,
      csatAverage: storeCsatAvg,
      csatCount: acc.csatRatings.length,
      csatTotalAnswered: acc.csatRatings.length,
      csatEnabled: Boolean(csatByStoreId[acc.storeId]),
      goal,
      revenueProgressPct,
      conversionProgressPct,
      conversionHit,
      responseTimeHit,
      csatHit,
      overallScore,
    };
  };

  const allScoredStores = Array.from(storeStatsById.values())
    .map(buildStoreMetricsWithGoal)
    .sort((a, b) => {
      if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
      if (b.chatRevenue !== a.chatRevenue) return b.chatRevenue - a.chatRevenue;
      if (b.conversionRate !== a.conversionRate) return b.conversionRate - a.conversionRate;
      if (b.totalConversations !== a.totalConversations) {
        return b.totalConversations - a.totalConversations;
      }
      return a.storeName.localeCompare(b.storeName, "pt-BR");
    })
    .map((item, idx) => ({ ...item, rank: idx + 1 }));

  const storesRanking = allScoredStores;
  const storesComparison = isConsolidatedView ? allScoredStores : [];

  // ============================================================================
  // SUGESTÃO AUTOMÁTICA DE ESCALA POR PICO DE HORÁRIO
  // ============================================================================
  const daysInPeriod = Math.max(
    1,
    Math.round((toDate.getTime() - fromDate.getTime()) / (24 * 60 * 60 * 1000))
  );

  const avgCapacityPerAgent =
    storesRanking.length > 0
      ? Math.max(
          1,
          Math.round(
            storesRanking.reduce(
              (sum, s) => sum + (s.goal?.chatsPerAgentHour || 8),
              0
            ) / storesRanking.length
          )
        )
      : 8;

  const hourlyStaffingRaw = hourlyCounts.map((totalCount, hour) => {
    const avgChats = Number((totalCount / daysInPeriod).toFixed(2));
    const suggestedAgents =
      totalCount > 0 ? Math.max(1, Math.ceil(avgChats / avgCapacityPerAgent)) : 0;
    return {
      hour,
      label: `${String(hour).padStart(2, "0")}h`,
      totalCount,
      avgChatsPerHour: avgChats,
      suggestedAgents,
    };
  });

  const maxSuggestedAgents = Math.max(
    0,
    ...hourlyStaffingRaw.map((h) => h.suggestedAgents)
  );
  const maxAvgChats = Math.max(0, ...hourlyStaffingRaw.map((h) => h.avgChatsPerHour));

  const hourlyStaffing = hourlyStaffingRaw.map((slot) => ({
    ...slot,
    isPeak:
      slot.totalCount > 0 &&
      ((maxSuggestedAgents >= 2 && slot.suggestedAgents === maxSuggestedAgents) ||
        (maxAvgChats > 0 && slot.avgChatsPerHour >= maxAvgChats * 0.75)),
  }));

  // Agrupa horas consecutivas com movimento em faixas limpas (ex: 09h–12h: 3 atendentes (Pico))
  const staffingWindows: ChatAnalyticsStaffingRecommendation["windows"] = [];
  for (const slot of hourlyStaffing) {
    if (slot.suggestedAgents <= 0) continue;
    const prev = staffingWindows[staffingWindows.length - 1];
    if (
      prev &&
      prev.endHour === slot.hour &&
      prev.suggestedAgents === slot.suggestedAgents &&
      prev.endHour - prev.startHour < 5
    ) {
      prev.endHour = slot.hour + 1;
      prev.label = `${String(prev.startHour).padStart(2, "0")}h–${String(prev.endHour).padStart(2, "0")}h`;
      const hrsCount = prev.endHour - prev.startHour;
      prev.avgChatsPerHour = Number(
        (((prev.avgChatsPerHour * (hrsCount - 1)) + slot.avgChatsPerHour) / hrsCount).toFixed(2)
      );
      prev.peakChatsPerHour = Math.max(prev.peakChatsPerHour, slot.avgChatsPerHour);
      prev.isPeak = prev.isPeak || slot.isPeak;
    } else {
      staffingWindows.push({
        startHour: slot.hour,
        endHour: slot.hour + 1,
        label: `${String(slot.hour).padStart(2, "0")}h–${String(slot.hour + 1).padStart(2, "0")}h`,
        avgChatsPerHour: slot.avgChatsPerHour,
        peakChatsPerHour: slot.avgChatsPerHour,
        suggestedAgents: slot.suggestedAgents,
        isPeak: slot.isPeak,
      });
    }
  }

  const staffingRecommendation: ChatAnalyticsStaffingRecommendation = {
    chatsPerAgentHour: avgCapacityPerAgent,
    daysInPeriod,
    peakRecommendedAgents: maxSuggestedAgents,
    hourly: hourlyStaffing,
    windows: staffingWindows,
  };

  // ============================================================================
  // ALERTA DE VOLUME ACIMA DO NORMAL HOJE (Hoje vs Média dos últimos 14 dias até mesma hora BRT)
  // ============================================================================
  const nowIso = now.toISOString();
  const todayBrazilKey = getBrazilDateKey(nowIso) || nowIso.slice(0, 10);
  const currentBrazilHour = getBrazilHour(nowIso) ?? 23;
  const currentHourRange = `00h–${String(currentBrazilHour + 1).padStart(2, "0")}h`;
  const fourteenDaysAgoStart = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000);
  const fourteenDaysAgoIso = fourteenDaysAgoStart.toISOString();

  let anomalySourceRows: any[] = [];
  if (fromDate.getTime() <= fourteenDaysAgoStart.getTime() && toDate.getTime() >= now.getTime() - 3600_000) {
    anomalySourceRows = rawConversations;
  } else {
    try {
      const anomalyColsWithChannel =
        "id, store_id, channel, assigned_user_id, last_assigned_user_id, closed_by_user_id, is_human_controlled, is_bot_active, bot_handoff_reason, created_at";
      const anomalyColsBase =
        "id, store_id, assigned_user_id, last_assigned_user_id, closed_by_user_id, is_human_controlled, is_bot_active, bot_handoff_reason, created_at";

      const { data: aData, error: aErr } = await supabaseAdmin
        .from("chat_conversations")
        .select(hasChannelColumn ? anomalyColsWithChannel : anomalyColsBase)
        .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
        .gte("created_at", fourteenDaysAgoIso)
        .lte("created_at", nowIso)
        .limit(5000);

      if (!aErr && Array.isArray(aData)) {
        anomalySourceRows = aData;
      } else if (aErr && isMissingRelationOrColumnError(aErr)) {
        const { data: aFallback } = await supabaseAdmin
          .from("chat_conversations")
          .select(anomalyColsBase)
          .in("store_id", storeVariants.length > 0 ? storeVariants : [storeId])
          .gte("created_at", fourteenDaysAgoIso)
          .lte("created_at", nowIso)
          .limit(5000);
        anomalySourceRows = Array.isArray(aFallback) ? aFallback : [];
      }
    } catch {
      anomalySourceRows = rawConversations;
    }
  }

  // Gera o conjunto exato dos 14 dias anteriores em Horário de Brasília
  const past14DayKeys = new Set<string>();
  for (let d = 1; d <= 14; d++) {
    const dt = new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
    const dk = getBrazilDateKey(dt.toISOString());
    if (dk && dk !== todayBrazilKey) {
      past14DayKeys.add(dk);
    }
  }

  let currentTodayCount = 0;
  let past14DaysSameWindowSum = 0;

  for (const row of anomalySourceRows) {
    const convDateKey = getBrazilDateKey(row?.created_at);
    const convHour = getBrazilHour(row?.created_at);
    if (!convDateKey || convHour === null) continue;
    if (convHour > currentBrazilHour) continue;

    if (convDateKey === todayBrazilKey) {
      currentTodayCount++;
    } else if (past14DayKeys.has(convDateKey)) {
      past14DaysSameWindowSum++;
    }
  }

  const baselineAvgCount = Number((past14DaysSameWindowSum / 14).toFixed(1));
  const rawPercentAbove =
    baselineAvgCount > 0
      ? Math.round(((currentTodayCount - baselineAvgCount) / baselineAvgCount) * 100)
      : 0;
  const isAboveNormal =
    currentTodayCount >= 5 &&
    baselineAvgCount > 0 &&
    currentTodayCount >= baselineAvgCount * 1.3;
  const excessChats = Math.max(0, currentTodayCount - baselineAvgCount);
  const elapsedWindowHours = Math.max(1, Math.min(currentBrazilHour + 1, 10));
  const suggestedExtraAgents = isAboveNormal
    ? Math.max(1, Math.ceil(excessChats / elapsedWindowHours / avgCapacityPerAgent))
    : 0;

  const volumeAnomalyAlert: ChatAnalyticsVolumeAnomalyAlert = {
    isAboveNormal,
    currentTodayCount,
    baselineAvgCount,
    percentAbove: Math.max(0, rawPercentAbove),
    currentHourRange,
    suggestedExtraAgents,
  };

  // Ranking por Atendente (com ID canônico unificado, zero duplicidade)
  const storeNameByIdMap = new Map(resolvedTargetStores.map((s) => [s.id, s.name]));
  const agentsRanking = Array.from(agentStatsMap.values())
    .map((acc) => {
      const avgResp =
        acc.responseSamplesSec.length > 0
          ? Math.round(
              acc.responseSamplesSec.reduce((a, b) => a + b, 0) /
                acc.responseSamplesSec.length
            )
          : null;
      const avgCsat =
        acc.csatRatings.length > 0
          ? Number(
              (
                acc.csatRatings.reduce((a, b) => a + b, 0) /
                acc.csatRatings.length
              ).toFixed(2)
            )
          : null;
      const convRate =
        acc.attendedCount > 0
          ? Number(((acc.salesCount / acc.attendedCount) * 100).toFixed(1))
          : 0;
      const resolvedRealAgentName =
        (acc.agentId ? userNamesById.get(acc.agentId.toLowerCase()) : undefined) ||
        (!isGenericAgentPlaceholderName(acc.agentName) ? acc.agentName : "Atendente");

      // Se atuou em múltiplas lojas na rede consolidada, exibe a loja principal + contagem
      const sortedStores = Array.from(acc.storeCounts.entries()).sort((a, b) => b[1] - a[1]);
      const primaryStoreId = sortedStores[0]?.[0] || acc.storeId;
      const primaryStoreName = storeNameByIdMap.get(primaryStoreId) || acc.storeName;
      const storeDisplayLabel =
        sortedStores.length > 1
          ? `${primaryStoreName} (+${sortedStores.length - 1})`
          : primaryStoreName;

      return {
        agentId: acc.agentId,
        agentName: resolvedRealAgentName,
        storeId: primaryStoreId,
        storeName: storeDisplayLabel,
        attendedCount: acc.attendedCount,
        closedCount: acc.closedCount,
        salesCount: acc.salesCount,
        conversionRate: convRate,
        avgFirstResponseSeconds: avgResp,
        csatAverage: avgCsat,
        csatCount: acc.csatRatings.length,
      };
    })
    .sort((a, b) => {
      if (b.salesCount !== a.salesCount) return b.salesCount - a.salesCount;
      if (b.closedCount !== a.closedCount) return b.closedCount - a.closedCount;
      return b.attendedCount - a.attendedCount;
    });

  // Alertas de Avaliações Baixas (Nota <= 3) com conversationId, storeId e nome real do atendente
  const lowRatings = answeredCsatList
    .filter((s) => Number(s.rating) <= 3)
    .sort((a, b) =>
      String(b.answered_at || b.sent_at).localeCompare(String(a.answered_at || a.sent_at))
    )
    .slice(0, 30)
    .map((s) => {
      const convIdStr = String(s.conversation_id || "").trim();
      const surveyStore =
        convCanonicalStoreById.get(convIdStr) ||
        resolveCanonicalStore(s.store_id);
      const fallbackConvAgent = convResponsibleAgentById.get(convIdStr);
      const effectiveAgentUserId =
        String(s.agent_user_id || fallbackConvAgent?.userId || "").trim();
      const rawAgentName =
        s.agent_name && !isGenericAgentPlaceholderName(s.agent_name)
          ? String(s.agent_name).trim()
          : fallbackConvAgent?.userName && !isGenericAgentPlaceholderName(fallbackConvAgent.userName)
            ? fallbackConvAgent.userName
            : "";
      const mappedAgentName = effectiveAgentUserId
        ? userNamesById.get(effectiveAgentUserId.toLowerCase())
        : undefined;
      return {
        id: String(s.id),
        conversationId: convIdStr,
        storeId: surveyStore.id,
        storeName: surveyStore.name,
        customerName: String(s.customer_name || "Cliente"),
        customerPhone: String(s.customer_phone || ""),
        agentName: mappedAgentName || rawAgentName || "Equipe",
        rating: Number(s.rating),
        rawReply: String(s.raw_reply || s.rating || ""),
        answeredAt: String(s.answered_at || s.sent_at),
        closeReason: convCloseReasonById.get(convIdStr) || null,
      };
    });

  const activeScopeLabel = isConsolidatedView
    ? `Visão consolidada da rede • ${enrichedAvailableStores.length} unidades`
    : resolvedTargetStores[0]?.name || defaultCanonicalStore.name;

  return {
    isNetworkCapable,
    isConsolidatedView,
    activeScopeLabel,
    goalMonthRef,
    appliedFilters: {
      storeId,
      agentId: agentFilterActive ? canonicalFilterAgentId : "ALL",
      channel: channelFilterActive ? rawChannelFilter : "ALL",
    },
    availableStores: enrichedAvailableStores,
    availableAgents,
    availableChannels,
    storesComparison,
    storesRanking,
    networkCsatSummary: {
      activeStoresCount: activeCsatStoresCount,
      totalStoresCount: enrichedAvailableStores.length,
      byStoreId: csatByStoreId,
    },
    period: {
      from: fromIso,
      to: toIso,
      abandonHours: primaryAbandonHours,
    },
    kpis: {
      totalConversations,
      closedConversations,
      openConversations,
      avgFirstResponseSeconds,
      conversionRate,
      convertedCount,
      revenueGenerated: Number(matchedOrdersRevenue.toFixed(2)),
      abandonmentRate,
      abandonedCount,
      botAloneRate,
      botAloneCount,
      humanHandoffRate,
      humanHandoffCount,
      csatAverage,
      csatTotalAnswered,
      csatTotalSent,
      csatResponseRate,
      csatDistribution,
    },
    closeReasons,
    hourlyDistribution,
    peakHoursLabel,
    staffingRecommendation,
    volumeAnomalyAlert,
    agentsRanking,
    lowRatings,
  };
}

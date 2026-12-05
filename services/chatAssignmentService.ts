import type express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { realtimeHub } from "./realtimeHub.js";

export interface AuthenticatedChatActor {
  userId: string;
  authUserId: string;
  tenantUserId: string | null;
  email: string | null;
  name: string;
  role: string;
  isSuperAdmin: boolean;
  identifiers: string[];
  storeId: string;
  candidateStoreIds: string[];
}

export interface EligibleChatAgent {
  id: string;
  authUserId?: string | null;
  tenantUserId?: string | null;
  name: string;
  role: string;
  email?: string | null;
  identifiers?: string[];
}

export interface ChatAssignmentOverlay {
  assigned_user_id: string | null;
  assigned_user_ids?: string[];
  assigned_user_name: string | null;
  assigned_at: string | null;
  updated_at: string;
}

export interface ChatAssignmentEventPayload {
  type: "claim" | "takeover" | "transfer" | "return_to_queue" | "finalize" | "reopened";
  conversationId: string;
  storeId: string;
  assignedUserId: string | null;
  assignedUserName: string | null;
  assignedAt: string | null;
  previousAssignedUserId?: string | null;
  previousAssignedUserName?: string | null;
  actorUserId?: string | null;
  actorUserName?: string | null;
  kanban_stage?: string;
  status?: string;
  is_bot_active?: boolean;
  is_human_controlled?: boolean;
  internalMessage?: any | null;
  timestamp: string;
}

const SUPER_ADMIN_EMAILS_SET = new Set(
  [
    "contato.nexoia@gmail.com",
    "admin@drogaria.com",
    "admin@farmaflow.com",
    "superadmin@farmaflow.com",
    "contato@farmaflow.com",
    "suporte@farmaflow.com",
    "rafael@farmaflow.com",
    "rafaelmacedo.rj@gmail.com",
    ...(process.env.SUPER_ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  ].map((e) => e.toLowerCase())
);

const COURIER_ROLE_PATTERNS = ["courier", "entregador", "motoboy", "delivery_man", "driver"];
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCourierRole(role?: string | null): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  if (!normalized) return false;
  return COURIER_ROLE_PATTERNS.some((p) => normalized === p || normalized.includes(p));
}

function normalizeId(val?: string | null): string {
  return String(val || "").trim().toLowerCase();
}

function normalizeStoreKey(val?: string | null): string {
  return String(val || "")
    .trim()
    .replace(/^store_/i, "")
    .replace(/^tenant_/i, "")
    .toLowerCase();
}

function addStoreKeyVariants(targetSet: Set<string>, raw?: string | null): void {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean === "default") return;
  targetSet.add(clean);
  const stripped = normalizeStoreKey(clean);
  if (stripped) {
    targetSet.add(stripped);
    targetSet.add(`store_${stripped}`);
    targetSet.add(stripped.replace(/_/g, "-"));
    targetSet.add(stripped.replace(/-/g, "_"));
  }
}

function isRowActive(row: any): boolean {
  if (!row) return false;
  if (row.is_active === false) return false;
  if (row.active === false) return false;
  return true;
}

const GENERIC_PLACEHOLDER_NAMES_SET = new Set([
  "outro colaborador",
  "outro",
  "colega",
  "colaborador",
  "atendido",
  "atendente",
  "atendente de chat",
  "atendente_chat",
  "chat_agent",
  "chat_only",
  "proprietario",
  "proprietário",
  "owner",
  "dono",
  "admin",
  "administrador",
  "admin matriz",
  "admin_matriz",
  "super_admin",
  "superadmin",
  "usuario",
  "usuário",
  "user",
  "operador",
  "operator",
  "balconista",
  "gerente",
  "equipe",
  "loja",
  "farmacia",
  "farmácia",
  "drogaria",
  "suporte",
  "atendimento",
  "sem nome",
  "desconhecido",
  "voce",
  "você",
]);

export function isGenericAgentPlaceholderName(raw?: string | null): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return true;
  const lower = clean.toLowerCase();
  const accentStripped = lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (GENERIC_PLACEHOLDER_NAMES_SET.has(lower) || GENERIC_PLACEHOLDER_NAMES_SET.has(accentStripped)) {
    return true;
  }
  if (
    /^admin[_-]/i.test(clean) ||
    /^store[_-]/i.test(clean) ||
    /^tenant[_-]/i.test(clean) ||
    UUID_REGEX.test(clean)
  ) {
    return true;
  }
  return false;
}

export function extractReadableNameFromEmail(email?: string | null): string | null {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) return null;
  const rawPrefix = cleanEmail.split("@")[0].trim();
  if (!rawPrefix) return null;

  const rawTokens = rawPrefix
    .replace(/[._-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/\d+$/g, "").trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));

  if (rawTokens.length === 0) return null;

  const genericEmailPrefixes = new Set([
    "contato",
    "admin",
    "adm",
    "financeiro",
    "suporte",
    "atendimento",
    "sac",
    "comercial",
    "vendas",
    "loja",
    "farmacia",
    "drogaria",
  ]);
  const nonGenericTokens = rawTokens.filter((t) => !genericEmailPrefixes.has(t));
  const chosenTokens = nonGenericTokens.length > 0 ? nonGenericTokens : rawTokens;

  const formatted = chosenTokens
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(" ")
    .trim();

  return formatted || null;
}

export function pickBestRealAgentName(
  candidates: Array<string | null | undefined>,
  email?: string | null,
  fallback = "Colaborador"
): string {
  let detectedEmail = email && email.includes("@") ? email : null;
  for (const cand of candidates) {
    const clean = String(cand || "").trim();
    if (!clean) continue;
    if (clean.includes("@")) {
      if (!detectedEmail) detectedEmail = clean;
      continue;
    }
    if (!isGenericAgentPlaceholderName(clean)) {
      return clean;
    }
  }
  const fromEmail = extractReadableNameFromEmail(detectedEmail);
  if (fromEmail && !isGenericAgentPlaceholderName(fromEmail)) {
    return fromEmail;
  }
  return fallback;
}

function deriveFriendlyName(
  primaryName?: string | null,
  email?: string | null,
  fallback = "Colaborador"
): string {
  return pickBestRealAgentName([primaryName], email, fallback);
}

export function extractAssignedUserIdFromHandoffReason(reason?: string | null): string | null {
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  for (const prefix of ["ASSIGNED:", "TAKEOVER:", "TRANSFERRED:"]) {
    if (trimmed.toUpperCase().startsWith(prefix)) {
      const extracted = trimmed.slice(prefix.length).trim();
      if (extracted && extracted !== "null" && extracted !== "undefined") {
        return extracted;
      }
    }
  }
  return null;
}

function isMissingColumnError(err: any): boolean {
  const msg = String(err?.message || err?.details || "").toLowerCase();
  const code = String(err?.code || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    (msg.includes("column") && (msg.includes("does not exist") || msg.includes("could not find")))
  );
}

// ============================================================================
// OVERLAY EM MEMÓRIA (garante nome/timestamp imediato mesmo antes da migration SQL)
// ============================================================================
const assignmentOverlayByConversationId = new Map<string, ChatAssignmentOverlay>();
const lastAttendantByConversationId = new Map<string, { userId: string | null; userName: string | null }>();

export function setAssignmentOverlay(conversationId: string, overlay: ChatAssignmentOverlay): void {
  if (!conversationId) return;
  assignmentOverlayByConversationId.set(String(conversationId), overlay);
  if (assignmentOverlayByConversationId.size > 5000) {
    const firstKey = assignmentOverlayByConversationId.keys().next().value;
    if (firstKey) assignmentOverlayByConversationId.delete(firstKey);
  }
}

export function getLastAttendantMemory(conversationId: string): { userId: string | null; userName: string | null } | null {
  return lastAttendantByConversationId.get(String(conversationId)) || null;
}

// ============================================================================
// STREAM SSE DEDICADO POR LOJA (/api/v1/chat/assignment-stream)
// ============================================================================
interface AssignmentSseClient {
  id: string;
  res: express.Response;
  storeKeys: Set<string>;
  heartbeat: ReturnType<typeof setInterval>;
}

const assignmentSseClients = new Set<AssignmentSseClient>();

function buildStoreKeys(storeId: string, candidateStoreIds: string[] = []): Set<string> {
  const keys = new Set<string>();
  addStoreKeyVariants(keys, storeId);
  for (const c of candidateStoreIds) addStoreKeyVariants(keys, c);
  return keys;
}

export function registerChatAssignmentSseClient(
  req: express.Request,
  res: express.Response,
  storeId: string,
  candidateStoreIds: string[]
): void {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const clientId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const storeKeys = buildStoreKeys(storeId, candidateStoreIds);

  let cleaned = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const client: AssignmentSseClient = {
    id: clientId,
    res,
    storeKeys,
    heartbeat: null as any,
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    assignmentSseClients.delete(client);
  };

  req.on("close", cleanup);
  req.on("error", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
  res.on("finish", cleanup);

  try {
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, storeId, timestamp: new Date().toISOString() })}\n\n`);
  } catch {
    cleanup();
    return;
  }

  heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      cleanup();
    }
  }, 20000);
  client.heartbeat = heartbeat;

  assignmentSseClients.add(client);
}

export function emitChatAssignmentEvent(
  storeId: string,
  candidateStoreIds: string[],
  payload: ChatAssignmentEventPayload
): void {
  const targetKeys = buildStoreKeys(storeId, candidateStoreIds);
  const sseChunk = `event: assignment\ndata: ${JSON.stringify(payload)}\n\n`;

  for (const client of assignmentSseClients) {
    let matches = false;
    for (const k of targetKeys) {
      if (client.storeKeys.has(k)) {
        matches = true;
        break;
      }
    }
    if (!matches) continue;
    try {
      client.res.write(sseChunk);
    } catch {
      clearInterval(client.heartbeat);
      assignmentSseClients.delete(client);
    }
  }

  // Compatibilidade com realtimeHub existente
  try {
    realtimeHub.broadcastToStore(storeId, "conversation_assignment_changed", payload);
    if (payload.internalMessage) {
      realtimeHub.broadcastToStore(storeId, "chat_message", {
        conversationId: payload.conversationId,
        message: payload.internalMessage,
      });
    }
  } catch {
    // Non-blocking
  }
}

async function resolveTenantRecordByIdentifier(
  supabaseAdmin: SupabaseClient,
  rawIdentifier: string
): Promise<any | null> {
  const clean = String(rawIdentifier || "").trim().replace(/^store_/i, "").replace(/^tenant_/i, "");
  if (!clean || clean === "default") return null;

  try {
    const { data: byId } = await supabaseAdmin
      .from("tenants")
      .select("*")
      .eq("id", clean)
      .maybeSingle();
    if (byId) return byId;
  } catch {}

  try {
    const { data: bySlug } = await supabaseAdmin
      .from("tenants")
      .select("*")
      .eq("slug", clean)
      .maybeSingle();
    if (bySlug) return bySlug;
  } catch {}

  const altSlug = clean.includes("_") ? clean.replace(/_/g, "-") : clean.replace(/-/g, "_");
  if (altSlug !== clean) {
    try {
      const { data: byAltSlug } = await supabaseAdmin
        .from("tenants")
        .select("*")
        .eq("slug", altSlug)
        .maybeSingle();
      if (byAltSlug) return byAltSlug;
    } catch {}
  }

  return null;
}

// ============================================================================
// AUTENTICAÇÃO JWT + ISOLAMENTO MULTI-TENANT + BLOQUEIO DE COURIER (403)
// ============================================================================
export async function authenticateChatAssignmentUser(
  supabaseAdmin: SupabaseClient,
  req: express.Request,
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>,
  explicitStoreId?: string
): Promise<{ actor?: AuthenticatedChatActor; status?: number; error?: string }> {
  const authHeader = String(req.headers["authorization"] || "").trim();
  const queryToken = typeof req.query?.token === "string" ? req.query.token.trim() : "";
  const token = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : queryToken;

  const headerUserId = String(
    req.headers["x-user-id"] ||
      req.body?.fromUserId ||
      req.query?.userId ||
      ""
  ).trim();
  const headerUserRole = String(
    req.headers["x-user-role"] ||
      req.body?.role ||
      req.query?.role ||
      ""
  ).trim();
  const headerUserEmail = String(req.headers["x-user-email"] || "").trim().toLowerCase();
  const headerUserName = String(req.headers["x-user-name"] || "").trim();

  let rawStoreId =
    explicitStoreId ||
    String(req.headers["x-tenant-id"] || "") ||
    String((req.body && (req.body.storeId || req.body.tenantId)) || "") ||
    String(req.query?.tenantId || req.query?.storeId || "") ||
    "";

  let cleanStoreId = rawStoreId.trim();

  // Fallback seguro: se storeId veio vazio ou 'default', descobre pela conversa alvo da ação
  const targetConvId = String(
    req.params?.id || req.body?.conversationId || req.body?.conversation_id || ""
  ).trim();
  let targetConvStoreId = "";
  if (targetConvId) {
    try {
      const { data: convRow } = await supabaseAdmin
        .from("chat_conversations")
        .select("id, store_id")
        .eq("id", targetConvId)
        .maybeSingle();
      if (convRow?.store_id && String(convRow.store_id).trim() !== "default") {
        targetConvStoreId = String(convRow.store_id).trim();
        if (!cleanStoreId || cleanStoreId === "default") {
          cleanStoreId = targetConvStoreId;
        }
      }
    } catch {}
  }

  if (!cleanStoreId || cleanStoreId === "default") {
    return { status: 400, error: "Identificador da loja (tenantId/storeId) é obrigatório." };
  }

  let authUser: any = null;
  if (token && token !== "undefined" && token !== "null") {
    try {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (!error && data?.user) {
        authUser = data.user;
      }
    } catch {}
  }

  // Fallback para sessão sintética / header de loja caso token JWT não esteja disponível
  if (!authUser && !headerUserId && !headerUserEmail) {
    return { status: 401, error: "Sessão não autenticada. Faça login novamente." };
  }

  const candidateStoreIds = await resolveStoreCandidateIds(cleanStoreId);
  const tenantRow = await resolveTenantRecordByIdentifier(supabaseAdmin, cleanStoreId);
  const convTenantRow =
    targetConvStoreId && normalizeStoreKey(targetConvStoreId) !== normalizeStoreKey(cleanStoreId)
      ? await resolveTenantRecordByIdentifier(supabaseAdmin, targetConvStoreId)
      : tenantRow;

  const storeSet = new Set<string>();
  addStoreKeyVariants(storeSet, cleanStoreId);
  for (const c of candidateStoreIds) addStoreKeyVariants(storeSet, c);
  if (tenantRow?.id) addStoreKeyVariants(storeSet, String(tenantRow.id));
  if (tenantRow?.slug) addStoreKeyVariants(storeSet, String(tenantRow.slug));
  if (targetConvStoreId) {
    addStoreKeyVariants(storeSet, targetConvStoreId);
    const convCandidates = await resolveStoreCandidateIds(targetConvStoreId);
    for (const c of convCandidates) addStoreKeyVariants(storeSet, c);
  }
  if (convTenantRow?.id) addStoreKeyVariants(storeSet, String(convTenantRow.id));
  if (convTenantRow?.slug) addStoreKeyVariants(storeSet, String(convTenantRow.slug));

  const authUserId = authUser?.id ? String(authUser.id).trim() : headerUserId;
  const email = (authUser?.email ? String(authUser.email) : headerUserEmail).trim().toLowerCase() || null;
  const metaRole = String(
    authUser?.user_metadata?.role || authUser?.app_metadata?.role || headerUserRole || ""
  ).trim();

  const isSuperAdmin =
    (email ? SUPER_ADMIN_EMAILS_SET.has(email) : false) ||
    metaRole.toUpperCase() === "SUPER_ADMIN" ||
    headerUserRole.toUpperCase() === "SUPER_ADMIN";

  // Busca todos os vínculos do usuário em tenant_users (usando select("*") para nunca falhar por coluna 'active' vs 'is_active')
  let userTenantRows: any[] = [];
  let matchedTenantUser: any = null;
  let matchedProfile: any = null;

  try {
    const tuQueries: Promise<any>[] = [];
    const uuidCandidates = Array.from(
      new Set([authUserId, headerUserId].filter((id) => id && UUID_REGEX.test(id)))
    );

    if (uuidCandidates.length > 0) {
      tuQueries.push(
        Promise.resolve(
          supabaseAdmin
            .from("tenant_users")
            .select("*")
            .or(`id.in.(${uuidCandidates.join(",")}),supabase_user_id.in.(${uuidCandidates.join(",")})`)
        )
      );
    }
    if (email) {
      tuQueries.push(
        Promise.resolve(
          supabaseAdmin
            .from("tenant_users")
            .select("*")
            .ilike("email", email)
        )
      );
    }

    const results = await Promise.all(tuQueries);
    const seenRowIds = new Set<string>();
    for (const res of results) {
      if (Array.isArray(res?.data)) {
        for (const r of res.data) {
          const rowKey = String(r.id || `${r.tenant_id}_${r.email || r.supabase_user_id}`);
          if (!seenRowIds.has(rowKey)) {
            seenRowIds.add(rowKey);
            userTenantRows.push(r);
          }
        }
      }
    }

    // Prioriza linha ativa que pertence diretamente à loja atual
    matchedTenantUser =
      userTenantRows.find(
        (r: any) =>
          isRowActive(r) &&
          r.tenant_id &&
          (storeSet.has(String(r.tenant_id).trim().toLowerCase()) ||
            storeSet.has(normalizeStoreKey(r.tenant_id)))
      ) ||
      userTenantRows.find(
        (r: any) =>
          r.tenant_id &&
          (storeSet.has(String(r.tenant_id).trim().toLowerCase()) ||
            storeSet.has(normalizeStoreKey(r.tenant_id)))
      ) ||
      null;
  } catch {
    // Non-blocking fallback
  }

  if (authUserId && UUID_REGEX.test(authUserId)) {
    try {
      const { data: profileRow } = await supabaseAdmin
        .from("profiles")
        .select("*")
        .eq("id", authUserId)
        .maybeSingle();
      if (profileRow) matchedProfile = profileRow;
    } catch {
      // Ignore
    }
  }

  const profileRole = String(matchedProfile?.role || "").trim();
  const profileIsSuperAdmin = profileRole.toUpperCase() === "SUPER_ADMIN";
  const anyTuSuperAdmin = userTenantRows.some(
    (r: any) => isRowActive(r) && String(r?.role || "").trim().toUpperCase() === "SUPER_ADMIN"
  );
  const effectiveSuperAdmin = isSuperAdmin || profileIsSuperAdmin || anyTuSuperAdmin;

  const activeTuRole = matchedTenantUser?.role || userTenantRows.find((r) => isRowActive(r))?.role || "";
  const effectiveRole = String(
    matchedTenantUser?.role ||
      profileRole ||
      metaRole ||
      activeTuRole ||
      headerUserRole ||
      (effectiveSuperAdmin ? "SUPER_ADMIN" : "")
  ).trim();

  // Bloqueio estrito de perfil COURIER / Entregador (403)
  if (
    !effectiveSuperAdmin &&
    (isCourierRole(effectiveRole) || isCourierRole(metaRole) || isCourierRole(profileRole))
  ) {
    return { status: 403, error: "Entregadores não têm permissão para gerenciar atendimentos do chat." };
  }

  // Se o registro específico desta loja existe mas está explicitamente desativado (is_active: false)
  if (matchedTenantUser && !isRowActive(matchedTenantUser) && !effectiveSuperAdmin) {
    return { status: 403, error: "Seu usuário está inativo nesta loja." };
  }

  // Validação de pertencimento à loja (isolamento multi-tenant alinhado 100% com authenticateChatStoreMember)
  if (!effectiveSuperAdmin) {
    let belongsToStore = false;

    // 1. Membro ativo em tenant_users para esta loja
    if (matchedTenantUser && isRowActive(matchedTenantUser)) {
      belongsToStore = true;
    }

    // 2. Sessão sintética de administrador da própria loja (admin_<storeId>)
    if (!belongsToStore && /^admin_/i.test(headerUserId)) {
      const syntheticStoreKey = normalizeStoreKey(headerUserId.replace(/^admin_/i, ""));
      if (!syntheticStoreKey || syntheticStoreKey === "default" || storeSet.has(syntheticStoreKey)) {
        belongsToStore = true;
      }
    }

    // 3. Proprietário da loja em tenants (authUser.id === tenant.id ou admin_email === email)
    if (!belongsToStore) {
      for (const tRow of [tenantRow, convTenantRow]) {
        if (!tRow) continue;
        if (
          (authUserId && normalizeStoreKey(authUserId) === normalizeStoreKey(tRow.id)) ||
          (email && tRow.admin_email && String(tRow.admin_email).trim().toLowerCase() === email) ||
          (tRow.owner_id && String(tRow.owner_id).trim() === authUserId) ||
          (email && tRow.email && String(tRow.email).trim().toLowerCase() === email)
        ) {
          belongsToStore = true;
          break;
        }
      }
    }

    // 4. Vínculo em authUser.user_metadata (tenant_id / store_id)
    const metaTenantRaw = String(
      authUser?.user_metadata?.tenant_id ||
        authUser?.user_metadata?.store_id ||
        authUser?.app_metadata?.tenant_id ||
        authUser?.app_metadata?.store_id ||
        ""
    ).trim();
    if (!belongsToStore && metaTenantRaw) {
      if (
        storeSet.has(metaTenantRaw.toLowerCase()) ||
        storeSet.has(normalizeStoreKey(metaTenantRaw))
      ) {
        belongsToStore = true;
      } else {
        const metaCandidates = await resolveStoreCandidateIds(metaTenantRaw);
        if (
          metaCandidates.some(
            (c) => storeSet.has(c.toLowerCase()) || storeSet.has(normalizeStoreKey(c))
          )
        ) {
          belongsToStore = true;
        }
      }
    }

    // 5. Vínculo em profiles.tenant_id
    if (!belongsToStore && matchedProfile?.tenant_id) {
      const pTid = String(matchedProfile.tenant_id).trim();
      if (storeSet.has(pTid.toLowerCase()) || storeSet.has(normalizeStoreKey(pTid))) {
        belongsToStore = true;
      } else {
        const pCandidates = await resolveStoreCandidateIds(pTid);
        if (
          pCandidates.some(
            (c) => storeSet.has(c.toLowerCase()) || storeSet.has(normalizeStoreKey(c))
          )
        ) {
          belongsToStore = true;
        }
      }
    }

    // 6. Vínculo em tenant_users com resolução de candidatos (slug <-> UUID) ou allowed_branch_ids
    const activeTenantRows = userTenantRows.filter((r) => isRowActive(r));
    if (!belongsToStore && activeTenantRows.length > 0) {
      for (const r of activeTenantRows) {
        if (Array.isArray(r.allowed_branch_ids)) {
          if (
            r.allowed_branch_ids.some(
              (bId: any) =>
                storeSet.has(String(bId || "").trim().toLowerCase()) ||
                storeSet.has(normalizeStoreKey(bId))
            )
          ) {
            belongsToStore = true;
            matchedTenantUser = r;
            break;
          }
        }
        if (r.tenant_id) {
          const rCandidates = await resolveStoreCandidateIds(String(r.tenant_id));
          if (
            rCandidates.some(
              (c) => storeSet.has(c.toLowerCase()) || storeSet.has(normalizeStoreKey(c))
            )
          ) {
            belongsToStore = true;
            matchedTenantUser = r;
            break;
          }
        }
      }
    }

    // 7. Suporte a Administradores / Operadores de Matriz / Rede acessando filiais da mesma rede (network_id)
    if (!belongsToStore) {
      try {
        const userStoreIdsToCheck = new Set<string>();
        if (metaTenantRaw) userStoreIdsToCheck.add(normalizeStoreKey(metaTenantRaw));
        for (const r of activeTenantRows) {
          if (r.tenant_id) userStoreIdsToCheck.add(normalizeStoreKey(r.tenant_id));
        }

        const userStores: any[] = [];
        for (const uStoreId of userStoreIdsToCheck) {
          const resolvedStore = await resolveTenantRecordByIdentifier(supabaseAdmin, uStoreId);
          if (resolvedStore) userStores.push(resolvedStore);
        }

        if (email) {
          const { data: ownedByEmail } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .ilike("admin_email", email);
          if (Array.isArray(ownedByEmail)) {
            for (const oRow of ownedByEmail) {
              userStores.push(oRow);
              if (
                storeSet.has(normalizeId(oRow.id)) ||
                storeSet.has(normalizeStoreKey(oRow.id)) ||
                (oRow.slug && storeSet.has(normalizeId(oRow.slug)))
              ) {
                belongsToStore = true;
              }
            }
          }
        }

        if (!belongsToStore && userStores.length > 0) {
          for (const uStore of userStores) {
            for (const targetT of [tenantRow, convTenantRow]) {
              if (!targetT) continue;
              const sameNetwork =
                targetT.id === uStore.id ||
                (targetT.network_id && targetT.network_id === uStore.id) ||
                (uStore.network_id && uStore.network_id === targetT.id) ||
                (uStore.network_id && targetT.network_id && uStore.network_id === targetT.network_id);
              if (sameNetwork) {
                belongsToStore = true;
                break;
              }
            }
            if (belongsToStore) break;
          }
        }
      } catch {
        // Ignore
      }
    }

    if (!belongsToStore) {
      return { status: 403, error: "Acesso negado: você não pertence a esta loja." };
    }
  }

  // Se o registro de tenant_users tiver name = 'Proprietário' (criado na migração) ou vazio,
  // pickBestRealAgentName ignora o placeholder genérico e prioriza nome real / metadata / prefixo do e-mail
  const tenantStoreLabel = String(tenantRow?.name || "").trim().toLowerCase();
  const candidateNames = [
    matchedTenantUser?.name,
    matchedTenantUser?.full_name,
    matchedTenantUser?.display_name,
    matchedProfile?.full_name,
    matchedProfile?.name,
    authUser?.user_metadata?.full_name,
    authUser?.user_metadata?.name,
    headerUserName,
  ].filter((n) => {
    const c = String(n || "").trim();
    if (!c) return false;
    if (tenantStoreLabel && c.toLowerCase() === tenantStoreLabel) return false;
    return true;
  });

  // Prioriza authUserId (UUID em auth.users) quando disponível para compatibilidade 100% com FKs e frontend session.user.id,
  // mantendo tenant_users.id e todos os aliases em actor.identifiers
  const preferredAuthUuid =
    (authUserId && UUID_REGEX.test(authUserId) ? authUserId : null) ||
    (matchedTenantUser?.supabase_user_id && UUID_REGEX.test(String(matchedTenantUser.supabase_user_id))
      ? String(matchedTenantUser.supabase_user_id)
      : null);

  const canonicalUserId = String(
    preferredAuthUuid || matchedTenantUser?.id || authUserId || headerUserId
  );

  const resolvedCanonicalStoreId = tenantRow?.id ? String(tenantRow.id) : cleanStoreId;
  const allCandidateStoreIds = Array.from(
    new Set(
      [
        cleanStoreId,
        resolvedCanonicalStoreId,
        tenantRow?.slug,
        targetConvStoreId,
        convTenantRow?.id,
        convTenantRow?.slug,
        ...candidateStoreIds,
      ]
        .filter(Boolean)
        .map((v) => String(v).trim())
    )
  );

  let displayName = pickBestRealAgentName(candidateNames, email, "Colaborador");
  if (isGenericAgentPlaceholderName(displayName)) {
    try {
      const storeMap = await resolveStoreAgentNamesMap(
        supabaseAdmin,
        cleanStoreId,
        allCandidateStoreIds
      );
      for (const idCand of [
        canonicalUserId,
        authUserId,
        matchedTenantUser?.id,
        matchedTenantUser?.supabase_user_id,
        headerUserId,
        email,
      ]) {
        const mapped = idCand ? storeMap.namesById.get(normalizeId(String(idCand))) : null;
        if (mapped && !isGenericAgentPlaceholderName(mapped)) {
          displayName = mapped;
          break;
        }
      }
    } catch {
      // Ignore
    }
  }

  const identifiers = Array.from(
    new Set(
      [
        canonicalUserId,
        authUserId,
        headerUserId,
        matchedTenantUser?.id,
        matchedTenantUser?.supabase_user_id,
        (matchedTenantUser as any)?.user_id,
        ...userTenantRows
          .filter((r) => isRowActive(r))
          .flatMap((r) => [r.id, r.supabase_user_id, (r as any).user_id]),
        email,
      ]
        .filter(Boolean)
        .map((v) => String(v).trim())
    )
  );

  return {
    actor: {
      userId: canonicalUserId,
      authUserId: authUserId || canonicalUserId,
      tenantUserId: matchedTenantUser?.id ? String(matchedTenantUser.id) : null,
      email,
      name: displayName,
      role: effectiveRole || "OPERATOR",
      isSuperAdmin: effectiveSuperAdmin,
      identifiers,
      storeId: cleanStoreId,
      candidateStoreIds: allCandidateStoreIds,
    },
  };
}

// ============================================================================
// MAPA COMPLETO DE NOMES REAIS DA LOJA COM CACHE EM MEMÓRIA (45s) — ZERO N+1
// Indexa cada colaborador por TODOS os IDs possíveis:
// - tenant_users.id
// - tenant_users.supabase_user_id (auth.users.id)
// - tenant_users.user_id
// - profiles.id / users.id
// - tenants.owner_id / admin_<storeId>
// - email
// ============================================================================
export interface StoreAgentNamesResolution {
  namesById: Map<string, string>;
  agentsList: EligibleChatAgent[];
  identifiersByAgentId: Map<string, string[]>;
}

const storeAgentNamesCache = new Map<string, { ts: number; data: StoreAgentNamesResolution }>();
const STORE_AGENT_NAMES_CACHE_TTL_MS = 45_000;

let authUsersGlobalCache: {
  ts: number;
  byId: Map<string, { id: string; email: string | null; name: string | null }>;
  byEmail: Map<string, { id: string; email: string | null; name: string | null }>;
} | null = null;
const AUTH_USERS_GLOBAL_CACHE_TTL_MS = 60_000;

async function getAuthUsersLookupCached(supabaseAdmin: SupabaseClient) {
  if (
    authUsersGlobalCache &&
    Date.now() - authUsersGlobalCache.ts < AUTH_USERS_GLOBAL_CACHE_TTL_MS
  ) {
    return authUsersGlobalCache;
  }
  const byId = new Map<string, { id: string; email: string | null; name: string | null }>();
  const byEmail = new Map<string, { id: string; email: string | null; name: string | null }>();
  try {
    const { data } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    for (const u of data?.users || []) {
      if (!u?.id) continue;
      const meta = u.user_metadata || {};
      const emailNorm = u.email ? String(u.email).trim().toLowerCase() : null;
      const bestMetaName = pickBestRealAgentName(
        [meta.full_name, meta.name, meta.display_name, meta.user_name],
        emailNorm,
        ""
      );
      const entry = {
        id: String(u.id),
        email: emailNorm,
        name: bestMetaName || null,
      };
      byId.set(normalizeId(u.id), entry);
      if (emailNorm) byEmail.set(emailNorm, entry);
    }
  } catch {
    // Non-blocking
  }
  authUsersGlobalCache = { ts: Date.now(), byId, byEmail };
  return authUsersGlobalCache;
}

export async function resolveStoreAgentNamesMap(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[] = []
): Promise<StoreAgentNamesResolution> {
  const cacheKey = normalizeStoreKey(storeId) || "default";
  const cached = storeAgentNamesCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < STORE_AGENT_NAMES_CACHE_TTL_MS) {
    return cached.data;
  }

  const tenantRow = await resolveTenantRecordByIdentifier(supabaseAdmin, storeId);
  const networkStoreIds: string[] = [];
  if (tenantRow?.network_id || tenantRow?.id) {
    try {
      const netId = tenantRow.network_id || tenantRow.id;
      const { data: netRows } = await supabaseAdmin
        .from("tenants")
        .select("id, slug")
        .or(`id.eq.${netId},network_id.eq.${netId}`)
        .limit(50);
      if (Array.isArray(netRows)) {
        for (const nr of netRows) {
          if (nr?.id) networkStoreIds.push(String(nr.id));
          if (nr?.slug) networkStoreIds.push(String(nr.slug));
        }
      }
    } catch {
      // Ignore
    }
  }

  const queryStoreIds = Array.from(
    new Set(
      [
        storeId,
        normalizeStoreKey(storeId),
        tenantRow?.id,
        tenantRow?.slug,
        ...candidateStoreIds,
        ...networkStoreIds,
      ]
        .filter(Boolean)
        .map((s) => String(s).trim())
    )
  );
  const uuidStoreIds = queryStoreIds.filter((id) => UUID_REGEX.test(id));
  const tenantStoreNameLower = String(tenantRow?.name || "").trim().toLowerCase();

  // 1. Consulta em lote única para tenant_users, profiles e users da loja/rede
  const [tuRes, profRes, usersRes] = await Promise.all([
    (async () => {
      try {
        const { data, error } = await supabaseAdmin
          .from("tenant_users")
          .select("*")
          .in("tenant_id", queryStoreIds);
        if (!error && Array.isArray(data)) return data;
        if (uuidStoreIds.length > 0) {
          const { data: uuidData } = await supabaseAdmin
            .from("tenant_users")
            .select("*")
            .in("tenant_id", uuidStoreIds);
          if (Array.isArray(uuidData)) return uuidData;
        }
      } catch {}
      return [] as any[];
    })(),
    (async () => {
      try {
        const { data, error } = await supabaseAdmin
          .from("profiles")
          .select("*")
          .in("tenant_id", queryStoreIds);
        if (!error && Array.isArray(data)) return data;
        if (uuidStoreIds.length > 0) {
          const { data: uuidData } = await supabaseAdmin
            .from("profiles")
            .select("*")
            .in("tenant_id", uuidStoreIds);
          if (Array.isArray(uuidData)) return uuidData;
        }
      } catch {}
      return [] as any[];
    })(),
    (async () => {
      try {
        const { data, error } = await supabaseAdmin
          .from("users")
          .select("*")
          .in("tenant_id", queryStoreIds);
        if (!error && Array.isArray(data)) return data;
      } catch {}
      return [] as any[];
    })(),
  ]);

  // Busca perfis adicionais pelos supabase_user_id encontrados em tenant_users (caso profiles.tenant_id esteja vazio)
  const extraAuthUuids = Array.from(
    new Set(
      [
        ...tuRes.map((r: any) => r?.supabase_user_id || r?.user_id),
        tenantRow?.owner_id,
      ]
        .filter((id) => id && UUID_REGEX.test(String(id)))
        .map((id) => String(id))
    )
  );

  let extraProfiles: any[] = [];
  if (extraAuthUuids.length > 0) {
    try {
      const { data: pByIds } = await supabaseAdmin
        .from("profiles")
        .select("*")
        .in("id", extraAuthUuids);
      if (Array.isArray(pByIds)) extraProfiles = pByIds;
    } catch {}
  }

  const allProfiles = [...profRes, ...extraProfiles];
  const profileById = new Map<string, any>();
  const profileByEmail = new Map<string, any>();
  for (const p of allProfiles) {
    if (p?.id) profileById.set(normalizeId(p.id), p);
    if (p?.email) profileByEmail.set(normalizeId(p.email), p);
  }

  const userRowById = new Map<string, any>();
  const userRowByEmail = new Map<string, any>();
  for (const u of usersRes) {
    if (u?.id) userRowById.set(normalizeId(u.id), u);
    if (u?.email) userRowByEmail.set(normalizeId(u.email), u);
  }

  // Verifica se algum colaborador tem nome genérico (ex: 'Proprietário') ou ausente para enriquecer via cache global do auth.admin (sem N+1)
  const needsAuthAdminLookup =
    tuRes.some((r: any) => isGenericAgentPlaceholderName(r?.name || r?.full_name)) ||
    Boolean(tenantRow?.owner_id || tenantRow?.admin_email);

  const authLookup = needsAuthAdminLookup
    ? await getAuthUsersLookupCached(supabaseAdmin)
    : null;

  const namesById = new Map<string, string>();
  const identifiersByAgentId = new Map<string, string[]>();
  const agentsByCanonicalKey = new Map<string, EligibleChatAgent>();

  const registerAgentEntry = (params: {
    primaryId: string;
    authUserId?: string | null;
    tenantUserId?: string | null;
    extraIds?: Array<string | null | undefined>;
    email?: string | null;
    role: string;
    candidateNames: Array<string | null | undefined>;
    isActive: boolean;
  }) => {
    const {
      primaryId,
      authUserId,
      tenantUserId,
      extraIds = [],
      email,
      role,
      candidateNames,
      isActive,
    } = params;

    const emailNorm = email ? String(email).trim().toLowerCase() : null;
    const authNorm = authUserId ? normalizeId(authUserId) : null;
    const prof =
      (authNorm && profileById.get(authNorm)) ||
      (primaryId && profileById.get(normalizeId(primaryId))) ||
      (emailNorm && profileByEmail.get(emailNorm)) ||
      null;
    const uRow =
      (authNorm && userRowById.get(authNorm)) ||
      (primaryId && userRowById.get(normalizeId(primaryId))) ||
      (emailNorm && userRowByEmail.get(emailNorm)) ||
      null;
    const authUserEntry =
      (authNorm && authLookup?.byId.get(authNorm)) ||
      (primaryId && authLookup?.byId.get(normalizeId(primaryId))) ||
      (emailNorm && authLookup?.byEmail.get(emailNorm)) ||
      null;

    const resolvedEmail =
      emailNorm ||
      (prof?.email ? String(prof.email).trim().toLowerCase() : null) ||
      (uRow?.email ? String(uRow.email).trim().toLowerCase() : null) ||
      authUserEntry?.email ||
      null;

    const filteredCandidates = [
      ...candidateNames,
      prof?.full_name,
      prof?.name,
      prof?.display_name,
      uRow?.name,
      uRow?.full_name,
      authUserEntry?.name,
    ].filter((n) => {
      const c = String(n || "").trim();
      if (!c) return false;
      if (tenantStoreNameLower && c.toLowerCase() === tenantStoreNameLower) return false;
      return true;
    });

    const realName = pickBestRealAgentName(filteredCandidates, resolvedEmail, "Colaborador");

    const allIds = Array.from(
      new Set(
        [
          primaryId,
          authUserId,
          tenantUserId,
          authUserEntry?.id,
          prof?.id,
          uRow?.id,
          resolvedEmail,
          ...extraIds,
        ]
          .filter(Boolean)
          .map((v) => String(v).trim())
      )
    );

    for (const idVal of allIds) {
      const norm = normalizeId(idVal);
      if (!norm) continue;
      const existingName = namesById.get(norm);
      if (!existingName || isGenericAgentPlaceholderName(existingName)) {
        namesById.set(norm, realName);
      }
      identifiersByAgentId.set(norm, allIds);
    }

    if (isActive && !isCourierRole(role)) {
      const canonicalAgentId = String(authUserId || tenantUserId || primaryId);
      const canonicalKey = normalizeId(canonicalAgentId) || normalizeId(resolvedEmail) || normalizeId(primaryId);
      if (canonicalKey && !agentsByCanonicalKey.has(canonicalKey)) {
        agentsByCanonicalKey.set(canonicalKey, {
          id: canonicalAgentId,
          authUserId: authUserId || authUserEntry?.id || null,
          tenantUserId: tenantUserId || null,
          name: realName,
          role: String(role || "OPERATOR"),
          email: resolvedEmail,
          identifiers: allIds,
        });
      }
    }
  };

  // Processa tenant_users
  for (const row of tuRes) {
    if (!row) continue;
    const tuId = row.id ? String(row.id) : "";
    const authId = row.supabase_user_id
      ? String(row.supabase_user_id)
      : row.user_id
        ? String(row.user_id)
        : null;
    const roleStr = String(row.role || "OPERATOR");
    const isOwnerOrAdmin = ["owner", "admin", "proprietario", "proprietário", "admin_matriz"].includes(
      roleStr.toLowerCase()
    );
    const extraOwnerAliases = isOwnerOrAdmin
      ? [
          tenantRow?.id ? `admin_${tenantRow.id}` : null,
          tenantRow?.slug ? `admin_${tenantRow.slug}` : null,
          `admin_${normalizeStoreKey(storeId)}`,
        ]
      : [];

    registerAgentEntry({
      primaryId: authId || tuId,
      authUserId: authId,
      tenantUserId: tuId || null,
      extraIds: [row.user_id, ...extraOwnerAliases],
      email: row.email,
      role: roleStr,
      candidateNames: [row.name, row.full_name, row.display_name],
      isActive: isRowActive(row),
    });
  }

  // Processa profiles
  for (const row of allProfiles) {
    if (!row?.id) continue;
    registerAgentEntry({
      primaryId: String(row.id),
      authUserId: String(row.id),
      tenantUserId: null,
      email: row.email,
      role: String(row.role || "ADMIN"),
      candidateNames: [row.full_name, row.name, row.display_name],
      isActive: isRowActive(row),
    });
  }

  // Processa users
  for (const row of usersRes) {
    if (!row?.id) continue;
    registerAgentEntry({
      primaryId: String(row.id),
      authUserId: row.supabase_user_id ? String(row.supabase_user_id) : String(row.id),
      tenantUserId: null,
      email: row.email,
      role: String(row.role || "OPERATOR"),
      candidateNames: [row.name, row.full_name],
      isActive: isRowActive(row),
    });
  }

  // Processa proprietário da loja em tenants (owner_id / admin_email) caso ainda não esteja indexado
  if (tenantRow) {
    const ownerId = tenantRow.owner_id ? String(tenantRow.owner_id).trim() : null;
    const ownerEmail =
      (tenantRow.admin_email ? String(tenantRow.admin_email).trim().toLowerCase() : null) ||
      (tenantRow.email ? String(tenantRow.email).trim().toLowerCase() : null);
    if (ownerId || ownerEmail) {
      registerAgentEntry({
        primaryId: ownerId || `admin_${tenantRow.id}`,
        authUserId: ownerId,
        tenantUserId: null,
        extraIds: [
          tenantRow.id ? `admin_${tenantRow.id}` : null,
          tenantRow.slug ? `admin_${tenantRow.slug}` : null,
          `admin_${normalizeStoreKey(storeId)}`,
        ],
        email: ownerEmail,
        role: "owner",
        candidateNames: [tenantRow.owner_name, tenantRow.admin_name, tenantRow.responsible_name],
        isActive: true,
      });
    }
  }

  const sortedAgents = Array.from(agentsByCanonicalKey.values()).sort((a, b) =>
    a.name.localeCompare(b.name, "pt-BR")
  );

  const resolution: StoreAgentNamesResolution = {
    namesById,
    agentsList: sortedAgents,
    identifiersByAgentId,
  };

  storeAgentNamesCache.set(cacheKey, { ts: Date.now(), data: resolution });
  return resolution;
}

export async function listEligibleChatAgents(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[]
): Promise<EligibleChatAgent[]> {
  const res = await resolveStoreAgentNamesMap(supabaseAdmin, storeId, candidateStoreIds);
  return res.agentsList;
}

async function resolveAgentDisplayNameById(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[],
  targetId?: string | null
): Promise<string | null> {
  if (!targetId) return null;
  const targetNorm = normalizeId(targetId);
  const res = await resolveStoreAgentNamesMap(supabaseAdmin, storeId, candidateStoreIds);
  return res.namesById.get(targetNorm) || null;
}

// ============================================================================
// VALIDAÇÃO DE CONVERSA PERTENCENTE À LOJA
// ============================================================================
async function fetchStoreConversation(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  candidateStoreIds: string[],
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>,
  isSuperAdmin = false
): Promise<{ conversation?: any; status?: number; error?: string }> {
  const { data: conv, error } = await supabaseAdmin
    .from("chat_conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();

  if (error || !conv) {
    return { status: 404, error: "Conversa não encontrada." };
  }

  // Restaura assigned_user_id de bot_handoff_reason (ASSIGNED:, TAKEOVER:, TRANSFERRED:) caso nulo no banco
  if (!conv.assigned_user_id && conv.bot_handoff_reason) {
    const extracted = extractAssignedUserIdFromHandoffReason(conv.bot_handoff_reason);
    if (extracted) {
      conv.assigned_user_id = extracted;
    }
  }

  if (isSuperAdmin) {
    return { conversation: conv };
  }

  const allowedSet = new Set<string>();
  for (const s of candidateStoreIds) addStoreKeyVariants(allowedSet, s);

  const convStore = String(conv.store_id || conv.tenant_id || "").trim();
  if (convStore && convStore !== "default" && allowedSet.size > 0) {
    const convCandidates = await resolveStoreCandidateIds(convStore);
    const convKeySet = new Set<string>();
    addStoreKeyVariants(convKeySet, convStore);
    for (const c of convCandidates) addStoreKeyVariants(convKeySet, c);

    let matches = Array.from(convKeySet).some((k) => allowedSet.has(k));

    if (!matches) {
      // Verifica se ambas pertencem à mesma rede (Matriz / Filial)
      try {
        const convTenant = await resolveTenantRecordByIdentifier(supabaseAdmin, convStore);
        const actorPrimaryStore = candidateStoreIds[0] || "";
        const actorTenant = actorPrimaryStore
          ? await resolveTenantRecordByIdentifier(supabaseAdmin, actorPrimaryStore)
          : null;
        if (convTenant && actorTenant) {
          if (
            convTenant.id === actorTenant.id ||
            (convTenant.network_id && convTenant.network_id === actorTenant.id) ||
            (actorTenant.network_id && actorTenant.network_id === convTenant.id) ||
            (convTenant.network_id &&
              actorTenant.network_id &&
              convTenant.network_id === actorTenant.network_id)
          ) {
            matches = true;
          }
        }
      } catch {}
    }

    if (!matches) {
      return { status: 403, error: "Acesso negado: esta conversa pertence a outra loja." };
    }
  }

  return { conversation: conv };
}

// ============================================================================
// REGISTRO DE EVENTOS INTERNOS NA TIMELINE (NUNCA VAI AO WHATSAPP / IA)
// ============================================================================
export async function insertInternalChatEvent(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  actorUserId: string | null,
  content: string
): Promise<any | null> {
  const nowIso = new Date().toISOString();
  const fullPayload: Record<string, any> = {
    conversation_id: conversationId,
    sender_type: "SYSTEM",
    sender_id: actorUserId || null,
    content,
    is_private: true,
    is_internal: true,
    created_at: nowIso,
  };

  try {
    const { data, error } = await supabaseAdmin
      .from("chat_messages")
      .insert(fullPayload)
      .select("*")
      .maybeSingle();

    if (!error && data) {
      return { ...data, is_internal: true, is_private: true, sender_type: "SYSTEM" };
    }

    if (error && isMissingColumnError(error)) {
      const { is_internal: _omit, ...fallbackPayload } = fullPayload;
      const { data: fbData } = await supabaseAdmin
        .from("chat_messages")
        .insert(fallbackPayload)
        .select("*")
        .maybeSingle();
      if (fbData) {
        return { ...fbData, is_internal: true, is_private: true, sender_type: "SYSTEM" };
      }
    }
  } catch (err: any) {
    console.warn("[ChatAssignment] Erro ao gravar evento interno:", err?.message || err);
  }

  return {
    id: `internal_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    conversation_id: conversationId,
    sender_type: "SYSTEM",
    sender_id: actorUserId || null,
    content,
    is_private: true,
    is_internal: true,
    created_at: nowIso,
  };
}

function isAssignedToActor(conv: any, actor: AuthenticatedChatActor): boolean {
  const rawAssigned =
    conv?.assigned_user_id ||
    conv?.assigned_to ||
    extractAssignedUserIdFromHandoffReason(conv?.bot_handoff_reason);
  const assigned = normalizeId(rawAssigned);
  if (!assigned) return false;
  return actor.identifiers.some((id) => normalizeId(id) === assigned);
}

function overlayMatchesAssignedUser(
  overlay: ChatAssignmentOverlay | undefined | null,
  assignedId?: string | null
): boolean {
  if (!overlay || !assignedId) return false;
  const target = normalizeId(assignedId);
  if (!target) return false;
  if (normalizeId(overlay.assigned_user_id) === target) return true;
  if (Array.isArray(overlay.assigned_user_ids)) {
    return overlay.assigned_user_ids.some((id) => normalizeId(id) === target);
  }
  return false;
}

async function resolveAssignedNameForConv(
  supabaseAdmin: SupabaseClient,
  conv: any,
  storeId: string,
  candidateStoreIds: string[]
): Promise<string> {
  const effectiveAssignedId =
    conv?.assigned_user_id ||
    conv?.assigned_to ||
    (conv as any)?.agent_id ||
    extractAssignedUserIdFromHandoffReason(conv?.bot_handoff_reason);

  const lookedUp = await resolveAgentDisplayNameById(
    supabaseAdmin,
    storeId,
    candidateStoreIds,
    effectiveAssignedId
  );
  if (lookedUp && !isGenericAgentPlaceholderName(lookedUp)) {
    return lookedUp;
  }

  if (
    conv?.assigned_user_name &&
    String(conv.assigned_user_name).trim() &&
    !isGenericAgentPlaceholderName(conv.assigned_user_name)
  ) {
    return String(conv.assigned_user_name).trim();
  }

  const overlay = assignmentOverlayByConversationId.get(String(conv?.id || ""));
  if (
    overlay?.assigned_user_name &&
    !isGenericAgentPlaceholderName(overlay.assigned_user_name) &&
    overlayMatchesAssignedUser(overlay, effectiveAssignedId)
  ) {
    return overlay.assigned_user_name;
  }

  return lookedUp || "Colaborador";
}

function hydrateConversationOutput(conv: any, overlay?: ChatAssignmentOverlay | null): any {
  if (!conv) return conv;
  const ov = overlay || assignmentOverlayByConversationId.get(String(conv.id || ""));
  const effectiveId =
    conv.assigned_user_id ||
    conv.assigned_to ||
    extractAssignedUserIdFromHandoffReason(conv.bot_handoff_reason) ||
    ov?.assigned_user_id ||
    null;

  if (!effectiveId) return conv;

  const currentName =
    conv.assigned_user_name && !isGenericAgentPlaceholderName(conv.assigned_user_name)
      ? String(conv.assigned_user_name).trim()
      : null;

  const ovName =
    ov &&
    (overlayMatchesAssignedUser(ov, effectiveId) || !conv.assigned_user_id) &&
    ov.assigned_user_name &&
    !isGenericAgentPlaceholderName(ov.assigned_user_name)
      ? ov.assigned_user_name
      : null;

  return {
    ...conv,
    assigned_user_id: effectiveId,
    assigned_to: effectiveId,
    assigned_user_name: currentName || ovName || conv.assigned_user_name || null,
    assigned_at: conv.assigned_at || ov?.assigned_at || conv.updated_at || null,
  };
}

// ============================================================================
// 1) CLAIM ATÔMICO (POST /api/v1/chat/conversations/:id/claim)
// ============================================================================
export async function claimConversation(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  actor: AuthenticatedChatActor,
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>
): Promise<{ status: number; body: any }> {
  const check = await fetchStoreConversation(
    supabaseAdmin,
    conversationId,
    actor.candidateStoreIds,
    resolveStoreCandidateIds,
    actor.isSuperAdmin
  );
  if (!check.conversation) {
    return { status: check.status || 404, body: { success: false, error: check.error } };
  }

  const current = check.conversation;
  const nowIso = new Date().toISOString();

  // Já atribuída ao próprio usuário -> idempotente 200
  if (isAssignedToActor(current, actor)) {
    const resolvedName =
      current.assigned_user_name && !isGenericAgentPlaceholderName(current.assigned_user_name)
        ? String(current.assigned_user_name).trim()
        : actor.name;
    const resolvedAt = current.assigned_at || current.updated_at || nowIso;
    const overlay: ChatAssignmentOverlay = {
      assigned_user_id: current.assigned_user_id || actor.userId,
      assigned_user_ids: actor.identifiers,
      assigned_user_name: resolvedName,
      assigned_at: resolvedAt,
      updated_at: nowIso,
    };
    setAssignmentOverlay(conversationId, overlay);
    return {
      status: 200,
      body: {
        success: true,
        alreadyAssignedToYou: true,
        conversation: hydrateConversationOutput(current, overlay),
      },
    };
  }

  // Já atribuída a outro colaborador -> 409 Conflict imediato
  if (current.assigned_user_id) {
    const assignedUserName = await resolveAssignedNameForConv(
      supabaseAdmin,
      current,
      actor.storeId,
      actor.candidateStoreIds
    );
    const overlay = assignmentOverlayByConversationId.get(String(conversationId));
    return {
      status: 409,
      body: {
        success: false,
        error: "already_claimed",
        message: `${assignedUserName} já assumiu este atendimento.`,
        assignedUserId: current.assigned_user_id,
        assignedUserName,
        assignedAt: current.assigned_at || overlay?.assigned_at || current.updated_at || nowIso,
      },
    };
  }

  // Update condicional atômico: só assume se assigned_user_id IS NULL no banco
  const fullUpdate: Record<string, any> = {
    assigned_user_id: actor.userId,
    assigned_user_name: actor.name,
    assigned_at: nowIso,
    last_assigned_user_id: actor.userId,
    last_assigned_user_name: actor.name,
    is_human_controlled: true,
    is_bot_active: false,
    status: "human_takeover",
    kanban_stage: "em_atendimento",
    bot_handoff_reason: `ASSIGNED:${actor.userId}`,
    updated_at: nowIso,
  };

  let updatedRow: any = null;
  let updateErr: any = null;

  {
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fullUpdate)
      .eq("id", conversationId)
      .is("assigned_user_id", null)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  // Fallback 1: se a migration SQL ainda não adicionou assigned_user_name / assigned_at / last_assigned_*
  if (updateErr && isMissingColumnError(updateErr)) {
    const {
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fallbackUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fallbackUpdate)
      .eq("id", conversationId)
      .is("assigned_user_id", null)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  // Fallback 2: se assigned_user_id bater em FK constraint (ex: colaborador apenas em tenant_users sem auth.users)
  if (updateErr) {
    const {
      assigned_user_id: _id,
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fkSafeUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fkSafeUpdate)
      .eq("id", conversationId)
      .is("assigned_user_id", null)
      .select("*")
      .maybeSingle();
    if (!res.error && res.data) {
      updatedRow = {
        ...res.data,
        assigned_user_id: actor.userId,
        assigned_user_name: actor.name,
        assigned_at: nowIso,
      };
      updateErr = null;
    }
  }

  if (updateErr) {
    return {
      status: 500,
      body: { success: false, error: updateErr.message || "Erro ao assumir atendimento." },
    };
  }

  // Condição de corrida: 0 linhas atualizadas porque outro colega assumiu milissegundos antes
  if (!updatedRow) {
    const { data: latest } = await supabaseAdmin
      .from("chat_conversations")
      .select("*")
      .eq("id", conversationId)
      .maybeSingle();

    if (latest && isAssignedToActor(latest, actor)) {
      return {
        status: 200,
        body: { success: true, conversation: hydrateConversationOutput(latest) },
      };
    }

    const assignedUserName = latest
      ? await resolveAssignedNameForConv(supabaseAdmin, latest, actor.storeId, actor.candidateStoreIds)
      : "outro colaborador";
    const overlay = assignmentOverlayByConversationId.get(String(conversationId));

    return {
      status: 409,
      body: {
        success: false,
        error: "already_claimed",
        message: `${assignedUserName} acabou de assumir este atendimento.`,
        assignedUserId:
          latest?.assigned_user_id ||
          extractAssignedUserIdFromHandoffReason(latest?.bot_handoff_reason) ||
          null,
        assignedUserName,
        assignedAt: latest?.assigned_at || overlay?.assigned_at || latest?.updated_at || nowIso,
      },
    };
  }

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: actor.userId,
    assigned_user_ids: actor.identifiers,
    assigned_user_name: actor.name,
    assigned_at: nowIso,
    updated_at: nowIso,
  };
  setAssignmentOverlay(conversationId, overlay);
  lastAttendantByConversationId.set(String(conversationId), {
    userId: actor.userId,
    userName: actor.name,
  });

  const internalMessage = await insertInternalChatEvent(
    supabaseAdmin,
    conversationId,
    actor.userId,
    `${actor.name} assumiu o atendimento`
  );

  const hydrated = hydrateConversationOutput(updatedRow, overlay);

  emitChatAssignmentEvent(actor.storeId, actor.candidateStoreIds, {
    type: "claim",
    conversationId,
    storeId: actor.storeId,
    assignedUserId: actor.userId,
    assignedUserName: actor.name,
    assignedAt: nowIso,
    actorUserId: actor.userId,
    actorUserName: actor.name,
    kanban_stage: hydrated.kanban_stage || "em_atendimento",
    status: hydrated.status || "human_takeover",
    is_bot_active: false,
    is_human_controlled: true,
    internalMessage,
    timestamp: nowIso,
  });

  return {
    status: 200,
    body: {
      success: true,
      conversation: hydrated,
      internalMessage,
    },
  };
}

// ============================================================================
// 2) TAKEOVER / PUXAR ATENDIMENTO (POST /api/v1/chat/conversations/:id/takeover)
// ============================================================================
export async function takeoverConversation(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  actor: AuthenticatedChatActor,
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>
): Promise<{ status: number; body: any }> {
  const check = await fetchStoreConversation(
    supabaseAdmin,
    conversationId,
    actor.candidateStoreIds,
    resolveStoreCandidateIds,
    actor.isSuperAdmin
  );
  if (!check.conversation) {
    return { status: check.status || 404, body: { success: false, error: check.error } };
  }

  const current = check.conversation;
  const nowIso = new Date().toISOString();
  const prevUserId = current.assigned_user_id ? String(current.assigned_user_id) : null;
  const prevUserName = prevUserId
    ? await resolveAssignedNameForConv(supabaseAdmin, current, actor.storeId, actor.candidateStoreIds)
    : null;

  if (isAssignedToActor(current, actor)) {
    const resolvedName =
      current.assigned_user_name && !isGenericAgentPlaceholderName(current.assigned_user_name)
        ? String(current.assigned_user_name).trim()
        : actor.name;
    const overlay: ChatAssignmentOverlay = {
      assigned_user_id: actor.userId,
      assigned_user_ids: actor.identifiers,
      assigned_user_name: resolvedName,
      assigned_at: current.assigned_at || nowIso,
      updated_at: nowIso,
    };
    setAssignmentOverlay(conversationId, overlay);
    return {
      status: 200,
      body: { success: true, conversation: hydrateConversationOutput(current, overlay) },
    };
  }

  const fullUpdate: Record<string, any> = {
    assigned_user_id: actor.userId,
    assigned_user_name: actor.name,
    assigned_at: nowIso,
    last_assigned_user_id: actor.userId,
    last_assigned_user_name: actor.name,
    is_human_controlled: true,
    is_bot_active: false,
    status: "human_takeover",
    kanban_stage: "em_atendimento",
    bot_handoff_reason: `TAKEOVER:${actor.userId}`,
    updated_at: nowIso,
  };

  let updatedRow: any = null;
  let updateErr: any = null;

  {
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fullUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  if (updateErr && isMissingColumnError(updateErr)) {
    const {
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fallbackUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fallbackUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  if (updateErr) {
    const {
      assigned_user_id: _id,
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fkSafeUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fkSafeUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    if (!res.error && res.data) {
      updatedRow = {
        ...res.data,
        assigned_user_id: actor.userId,
        assigned_user_name: actor.name,
        assigned_at: nowIso,
      };
      updateErr = null;
    }
  }

  if (updateErr || !updatedRow) {
    return {
      status: 500,
      body: { success: false, error: updateErr?.message || "Erro ao puxar atendimento." },
    };
  }

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: actor.userId,
    assigned_user_ids: actor.identifiers,
    assigned_user_name: actor.name,
    assigned_at: nowIso,
    updated_at: nowIso,
  };
  setAssignmentOverlay(conversationId, overlay);
  lastAttendantByConversationId.set(String(conversationId), {
    userId: actor.userId,
    userName: actor.name,
  });

  const eventText = prevUserName
    ? `${actor.name} puxou o atendimento de ${prevUserName}`
    : `${actor.name} assumiu o atendimento`;

  const internalMessage = await insertInternalChatEvent(
    supabaseAdmin,
    conversationId,
    actor.userId,
    eventText
  );

  const hydrated = hydrateConversationOutput(updatedRow, overlay);

  emitChatAssignmentEvent(actor.storeId, actor.candidateStoreIds, {
    type: "takeover",
    conversationId,
    storeId: actor.storeId,
    assignedUserId: actor.userId,
    assignedUserName: actor.name,
    assignedAt: nowIso,
    previousAssignedUserId: prevUserId,
    previousAssignedUserName: prevUserName,
    actorUserId: actor.userId,
    actorUserName: actor.name,
    kanban_stage: hydrated.kanban_stage || "em_atendimento",
    status: hydrated.status || "human_takeover",
    is_bot_active: false,
    is_human_controlled: true,
    internalMessage,
    timestamp: nowIso,
  });

  return {
    status: 200,
    body: {
      success: true,
      conversation: hydrated,
      internalMessage,
    },
  };
}

// ============================================================================
// 3) TRANSFERIR PARA COLEGA OU DEVOLVER PARA A FILA
// ============================================================================
export async function transferConversationToAgentOrQueue(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  targetUserId: string | null,
  actor: AuthenticatedChatActor,
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>
): Promise<{ status: number; body: any }> {
  const check = await fetchStoreConversation(
    supabaseAdmin,
    conversationId,
    actor.candidateStoreIds,
    resolveStoreCandidateIds,
    actor.isSuperAdmin
  );
  if (!check.conversation) {
    return { status: check.status || 404, body: { success: false, error: check.error } };
  }

  const current = check.conversation;
  const nowIso = new Date().toISOString();
  const prevUserId = current.assigned_user_id ? String(current.assigned_user_id) : null;
  const prevUserName = prevUserId
    ? await resolveAssignedNameForConv(supabaseAdmin, current, actor.storeId, actor.candidateStoreIds)
    : null;

  // Devolver para a fila (targetUserId === null)
  if (targetUserId === null) {
    const fullUpdate: Record<string, any> = {
      assigned_user_id: null,
      assigned_user_name: null,
      assigned_at: null,
      bot_handoff_reason: null,
      is_human_controlled: false,
      status: "OPEN",
      kanban_stage: "novos_triagem",
      updated_at: nowIso,
    };

    let updatedRow: any = null;
    let updateErr: any = null;

    {
      const res = await supabaseAdmin
        .from("chat_conversations")
        .update(fullUpdate)
        .eq("id", conversationId)
        .select("*")
        .maybeSingle();
      updatedRow = res.data;
      updateErr = res.error;
    }

    if (updateErr && isMissingColumnError(updateErr)) {
      const { assigned_user_name: _n, assigned_at: _a, ...fallbackUpdate } = fullUpdate;
      const res = await supabaseAdmin
        .from("chat_conversations")
        .update(fallbackUpdate)
        .eq("id", conversationId)
        .select("*")
        .maybeSingle();
      updatedRow = res.data;
      updateErr = res.error;
    }

    if (updateErr || !updatedRow) {
      return {
        status: 500,
        body: { success: false, error: updateErr?.message || "Erro ao devolver atendimento para a fila." },
      };
    }

    const overlay: ChatAssignmentOverlay = {
      assigned_user_id: null,
      assigned_user_ids: [],
      assigned_user_name: null,
      assigned_at: null,
      updated_at: nowIso,
    };
    setAssignmentOverlay(conversationId, overlay);

    const internalMessage = await insertInternalChatEvent(
      supabaseAdmin,
      conversationId,
      actor.userId,
      `${actor.name} devolveu o atendimento para a fila`
    );

    const hydrated = {
      ...updatedRow,
      assigned_user_id: null,
      assigned_user_name: null,
      assigned_at: null,
    };

    emitChatAssignmentEvent(actor.storeId, actor.candidateStoreIds, {
      type: "return_to_queue",
      conversationId,
      storeId: actor.storeId,
      assignedUserId: null,
      assignedUserName: null,
      assignedAt: null,
      previousAssignedUserId: prevUserId,
      previousAssignedUserName: prevUserName,
      actorUserId: actor.userId,
      actorUserName: actor.name,
      kanban_stage: hydrated.kanban_stage || "novos_triagem",
      status: hydrated.status || "OPEN",
      is_bot_active: hydrated.is_bot_active,
      is_human_controlled: false,
      internalMessage,
      timestamp: nowIso,
    });

    return {
      status: 200,
      body: {
        success: true,
        message: "Atendimento devolvido para a fila.",
        data: hydrated,
        conversation: hydrated,
        internalMessage,
      },
    };
  }

  // Transferir para colega específico da MESMA loja (nunca COURIER)
  const eligibleAgents = await listEligibleChatAgents(
    supabaseAdmin,
    actor.storeId,
    actor.candidateStoreIds
  );
  const targetNorm = normalizeId(targetUserId);
  const targetAgent = eligibleAgents.find(
    (a) =>
      normalizeId(a.id) === targetNorm ||
      normalizeId(a.authUserId) === targetNorm ||
      normalizeId(a.tenantUserId) === targetNorm ||
      normalizeId(a.email) === targetNorm ||
      (Array.isArray(a.identifiers) && a.identifiers.some((id) => normalizeId(id) === targetNorm))
  );

  if (!targetAgent) {
    return {
      status: 403,
      body: {
        success: false,
        error: "Atendente de destino não encontrado, inativo ou não pertence a esta loja.",
      },
    };
  }

  if (isCourierRole(targetAgent.role)) {
    return {
      status: 403,
      body: {
        success: false,
        error: "Não é permitido transferir atendimentos do chat para entregadores.",
      },
    };
  }

  const canonicalTargetId = targetAgent.authUserId || targetAgent.id;
  const fullUpdate: Record<string, any> = {
    assigned_user_id: canonicalTargetId,
    assigned_user_name: targetAgent.name,
    assigned_at: nowIso,
    last_assigned_user_id: canonicalTargetId,
    last_assigned_user_name: targetAgent.name,
    is_human_controlled: true,
    is_bot_active: false,
    status: "human_takeover",
    kanban_stage: "em_atendimento",
    bot_handoff_reason: `TRANSFERRED:${canonicalTargetId}`,
    updated_at: nowIso,
  };

  let updatedRow: any = null;
  let updateErr: any = null;

  {
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fullUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  if (updateErr && isMissingColumnError(updateErr)) {
    const {
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fallbackUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fallbackUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    updatedRow = res.data;
    updateErr = res.error;
  }

  if (updateErr) {
    const {
      assigned_user_id: _id,
      assigned_user_name: _n,
      assigned_at: _a,
      last_assigned_user_id: _li,
      last_assigned_user_name: _ln,
      ...fkSafeUpdate
    } = fullUpdate;
    const res = await supabaseAdmin
      .from("chat_conversations")
      .update(fkSafeUpdate)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    if (!res.error && res.data) {
      updatedRow = {
        ...res.data,
        assigned_user_id: canonicalTargetId,
        assigned_user_name: targetAgent.name,
        assigned_at: nowIso,
      };
      updateErr = null;
    }
  }

  if (updateErr || !updatedRow) {
    return {
      status: 500,
      body: { success: false, error: updateErr?.message || "Erro ao transferir atendimento." },
    };
  }

  const targetIds = Array.from(
    new Set(
      [
        canonicalTargetId,
        targetAgent.id,
        targetAgent.authUserId,
        targetAgent.tenantUserId,
        targetAgent.email,
        ...(targetAgent.identifiers || []),
      ]
        .filter(Boolean)
        .map((x) => String(x))
    )
  );

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: canonicalTargetId,
    assigned_user_ids: targetIds,
    assigned_user_name: targetAgent.name,
    assigned_at: nowIso,
    updated_at: nowIso,
  };
  setAssignmentOverlay(conversationId, overlay);
  lastAttendantByConversationId.set(String(conversationId), {
    userId: canonicalTargetId,
    userName: targetAgent.name,
  });

  const internalMessage = await insertInternalChatEvent(
    supabaseAdmin,
    conversationId,
    actor.userId,
    `${actor.name} transferiu o atendimento para ${targetAgent.name}`
  );

  const hydrated = hydrateConversationOutput(updatedRow, overlay);

  emitChatAssignmentEvent(actor.storeId, actor.candidateStoreIds, {
    type: "transfer",
    conversationId,
    storeId: actor.storeId,
    assignedUserId: canonicalTargetId,
    assignedUserName: targetAgent.name,
    assignedAt: nowIso,
    previousAssignedUserId: prevUserId,
    previousAssignedUserName: prevUserName,
    actorUserId: actor.userId,
    actorUserName: actor.name,
    kanban_stage: hydrated.kanban_stage || "em_atendimento",
    status: hydrated.status || "human_takeover",
    is_bot_active: false,
    is_human_controlled: true,
    internalMessage,
    timestamp: nowIso,
  });

  return {
    status: 200,
    body: {
      success: true,
      message: `Atendimento transferido para ${targetAgent.name}.`,
      data: hydrated,
      conversation: hydrated,
      internalMessage,
    },
  };
}

// ============================================================================
// 4) GUARDA DE ENVIO DE MENSAGEM HUMANA (POST /api/v1/chat/send)
// ============================================================================
export async function verifySendAssignmentGuard(
  supabaseAdmin: SupabaseClient,
  req: express.Request,
  storeId: string,
  conversationId: string,
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>
): Promise<{
  blocked: boolean;
  status?: number;
  body?: any;
  autoClaimedActor?: AuthenticatedChatActor;
  senderActor?: AuthenticatedChatActor;
}> {
  const authResult = await authenticateChatAssignmentUser(
    supabaseAdmin,
    req,
    resolveStoreCandidateIds,
    storeId
  );

  if (authResult.status === 403) {
    return {
      blocked: true,
      status: 403,
      body: { success: false, error: authResult.error },
    };
  }

  const actor = authResult.actor;
  const candidateStoreIds = actor?.candidateStoreIds || (await resolveStoreCandidateIds(storeId));

  const { data: conv } = await supabaseAdmin
    .from("chat_conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();

  if (!conv) {
    return { blocked: false, senderActor: actor };
  }

  // Determina identificadores do remetente atual (JWT prioritário, fallback x-user-id)
  const senderIdentifiers = new Set<string>();
  if (actor) {
    for (const id of actor.identifiers) senderIdentifiers.add(normalizeId(id));
  } else {
    const rawFallbackUserId = String(req.body?.userId || req.headers["x-user-id"] || "").trim();
    if (rawFallbackUserId) senderIdentifiers.add(normalizeId(rawFallbackUserId));
  }

  const rawAssignedId =
    conv.assigned_user_id ||
    conv.assigned_to ||
    extractAssignedUserIdFromHandoffReason(conv.bot_handoff_reason);
  const assignedId = rawAssignedId ? String(rawAssignedId).trim() : null;

  // Caso 1: conversa já atribuída -> valida se pertence ao próprio remetente ou a OUTRO colaborador
  if (assignedId) {
    const assignedNorm = normalizeId(assignedId);
    let sameAgent = senderIdentifiers.has(assignedNorm);

    if (!sameAgent) {
      try {
        const storeMap = await resolveStoreAgentNamesMap(
          supabaseAdmin,
          storeId,
          candidateStoreIds
        );
        const mappedAgentIds = storeMap.identifiersByAgentId.get(assignedNorm);
        if (mappedAgentIds) {
          for (const id of mappedAgentIds) {
            if (senderIdentifiers.has(normalizeId(id))) {
              sameAgent = true;
              break;
            }
          }
        }
      } catch {
        // Fallback para listEligibleChatAgents
      }
    }

    if (!sameAgent && actor) {
      const agents = await listEligibleChatAgents(supabaseAdmin, storeId, candidateStoreIds);
      const matchedAgent = agents.find(
        (a) =>
          normalizeId(a.id) === assignedNorm ||
          normalizeId(a.authUserId) === assignedNorm ||
          normalizeId(a.tenantUserId) === assignedNorm ||
          normalizeId(a.email) === assignedNorm ||
          (Array.isArray(a.identifiers) && a.identifiers.some((id) => normalizeId(id) === assignedNorm))
      );
      if (matchedAgent) {
        const agentIds = [
          matchedAgent.id,
          matchedAgent.authUserId,
          matchedAgent.tenantUserId,
          matchedAgent.email,
          ...(matchedAgent.identifiers || []),
        ]
          .filter(Boolean)
          .map((v) => normalizeId(v));
        sameAgent = agentIds.some((id) => senderIdentifiers.has(id));
      }
    }

    if (!sameAgent) {
      const assignedUserName = await resolveAssignedNameForConv(
        supabaseAdmin,
        conv,
        storeId,
        candidateStoreIds
      );
      const overlay = assignmentOverlayByConversationId.get(String(conversationId));
      return {
        blocked: true,
        status: 409,
        body: {
          success: false,
          code: "assigned_to_other",
          error: `Atendimento em andamento com ${assignedUserName}. Puxe o atendimento para responder.`,
          assignedUserId: assignedId,
          assignedUserName,
          assignedAt: conv.assigned_at || overlay?.assigned_at || conv.updated_at || null,
        },
      };
    }

    // É o próprio dono da conversa enviando mensagem: garante que o overlay tenha o nome real atualizado
    if (actor) {
      const existingOverlay = assignmentOverlayByConversationId.get(String(conversationId));
      setAssignmentOverlay(conversationId, {
        assigned_user_id: actor.userId,
        assigned_user_ids: actor.identifiers,
        assigned_user_name: actor.name,
        assigned_at: conv.assigned_at || existingOverlay?.assigned_at || conv.updated_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }

    return { blocked: false, senderActor: actor };
  }

  // Caso 2: conversa SEM dono (assigned_user_id IS NULL) -> atribui automaticamente ao remetente como rede de segurança
  if (actor) {
    const claimRes = await claimConversation(
      supabaseAdmin,
      conversationId,
      actor,
      resolveStoreCandidateIds
    );
    if (claimRes.status === 409) {
      const assignedUserName = claimRes.body?.assignedUserName || "outro colaborador";
      return {
        blocked: true,
        status: 409,
        body: {
          success: false,
          code: "assigned_to_other",
          error: `Atendimento em andamento com ${assignedUserName}. Puxe o atendimento para responder.`,
          assignedUserId: claimRes.body?.assignedUserId || null,
          assignedUserName,
          assignedAt: claimRes.body?.assignedAt || null,
        },
      };
    }
    return { blocked: false, autoClaimedActor: actor, senderActor: actor };
  }

  return { blocked: false };
}

// ============================================================================
// 5) ENRIQUECIMENTO DE CONVERSAS COM assigned_user_name E assigned_at
// ============================================================================
export async function enrichConversationsWithAssignmentMetadata(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[],
  conversations: any[]
): Promise<any[]> {
  if (!Array.isArray(conversations) || conversations.length === 0) return conversations;

  // Verifica se há qualquer conversa com atribuição (por coluna, handoff_reason ou overlay)
  const hasAnyAssignedConversation = conversations.some((c) => {
    if (!c) return false;
    if (c.assigned_user_id || c.assigned_to || (c as any).agent_id) return true;
    if (extractAssignedUserIdFromHandoffReason(c.bot_handoff_reason)) return true;
    const ov = c.id ? assignmentOverlayByConversationId.get(String(c.id)) : null;
    return Boolean(ov?.assigned_user_id && c.is_human_controlled);
  });

  // 1 única consulta de mapa em cache por loja (TTL 45s) — ZERO queries dentro de loop (Zero N+1)
  let agentLookup = new Map<string, string>();
  if (hasAnyAssignedConversation) {
    try {
      const storeMap = await resolveStoreAgentNamesMap(
        supabaseAdmin,
        storeId,
        candidateStoreIds
      );
      agentLookup = storeMap.namesById;
    } catch {
      // Non-blocking fallback
    }
  }

  return conversations.map((conv) => {
    if (!conv?.id) return conv;
    const convIdStr = String(conv.id);
    const overlay = assignmentOverlayByConversationId.get(convIdStr);

    const extractedHandoffId = extractAssignedUserIdFromHandoffReason(conv.bot_handoff_reason);
    const rawAssignedId =
      conv.assigned_user_id ||
      conv.assigned_to ||
      (conv as any).agent_id ||
      extractedHandoffId ||
      (conv.is_human_controlled && overlay?.assigned_user_id ? overlay.assigned_user_id : null);

    const assignedId = rawAssignedId ? String(rawAssignedId).trim() : null;

    if (!assignedId) {
      return {
        ...conv,
        assigned_user_id: null,
        assigned_user_name: null,
        assigned_at: null,
      };
    }

    const assignedNorm = normalizeId(assignedId);
    const overlayMatches = overlayMatchesAssignedUser(overlay, assignedId);

    // 1. Prioridade máxima: Mapa canônico da loja (resolve tenant_users + profiles + users + auth.users + owner real, eliminando placeholders como "Proprietário" ou "Outro colaborador")
    const mapResolvedName = agentLookup.get(assignedNorm) || null;

    // 2. Overlay em memória recente (se for nome real não-genérico)
    const overlayName =
      overlayMatches &&
      overlay?.assigned_user_name &&
      !isGenericAgentPlaceholderName(overlay.assigned_user_name)
        ? String(overlay.assigned_user_name).trim()
        : null;

    // 3. Coluna assigned_user_name do banco (somente se não for placeholder genérico)
    const dbAssignedName =
      conv.assigned_user_name &&
      String(conv.assigned_user_name).trim() &&
      !isGenericAgentPlaceholderName(conv.assigned_user_name)
        ? String(conv.assigned_user_name).trim()
        : null;

    // 4. Coluna last_assigned_user_name ou memória CSAT da conversa (se corresponder ao mesmo atendente)
    const lastDbName =
      conv.last_assigned_user_name &&
      !isGenericAgentPlaceholderName(conv.last_assigned_user_name) &&
      (!conv.last_assigned_user_id ||
        normalizeId(conv.last_assigned_user_id) === assignedNorm)
        ? String(conv.last_assigned_user_name).trim()
        : null;

    const lastMem = lastAttendantByConversationId.get(convIdStr);
    const lastMemName =
      lastMem?.userName &&
      !isGenericAgentPlaceholderName(lastMem.userName) &&
      (!lastMem.userId || normalizeId(lastMem.userId) === assignedNorm)
        ? lastMem.userName
        : null;

    const resolvedName =
      mapResolvedName ||
      overlayName ||
      dbAssignedName ||
      lastDbName ||
      lastMemName ||
      null;

    const resolvedAt =
      conv.assigned_at ||
      (overlayMatches ? overlay?.assigned_at : null) ||
      conv.updated_at ||
      null;

    // Atualiza o overlay em memória para manter o nome real aquecido nas próximas leituras
    if (resolvedName && (!overlay || !overlay.assigned_user_name || isGenericAgentPlaceholderName(overlay.assigned_user_name))) {
      setAssignmentOverlay(convIdStr, {
        assigned_user_id: assignedId,
        assigned_user_ids: overlay?.assigned_user_ids || [assignedId],
        assigned_user_name: resolvedName,
        assigned_at: resolvedAt || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }

    return {
      ...conv,
      assigned_user_id: assignedId,
      assigned_to: conv.assigned_to || assignedId,
      assigned_user_name: resolvedName,
      assigned_at: resolvedAt,
    };
  });
}

// ============================================================================
// 6) LIMPEZA AO FINALIZAR / REABRIR + PRESERVAÇÃO DE ATENDENTE PARA CSAT
// ============================================================================
export async function clearAssignmentOnFinalize(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[],
  conversationId: string,
  previousConv?: any,
  actor?: AuthenticatedChatActor | null
): Promise<void> {
  const nowIso = new Date().toISOString();
  let prev = previousConv;
  if (!prev) {
    try {
      const { data } = await supabaseAdmin
        .from("chat_conversations")
        .select("*")
        .eq("id", conversationId)
        .maybeSingle();
      prev = data;
    } catch {
      // Ignore
    }
  }

  const lastUserId = prev?.assigned_user_id || actor?.userId || null;
  let lastUserName = prev?.assigned_user_name || null;
  if (!lastUserName && prev?.assigned_user_id) {
    lastUserName = await resolveAssignedNameForConv(
      supabaseAdmin,
      prev,
      storeId,
      candidateStoreIds
    );
  }
  if (!lastUserName && actor?.name) {
    lastUserName = actor.name;
  }

  if (lastUserId || lastUserName) {
    lastAttendantByConversationId.set(String(conversationId), {
      userId: lastUserId,
      userName: lastUserName,
    });
  }

  const fullClear: Record<string, any> = {
    assigned_user_id: null,
    assigned_user_name: null,
    assigned_at: null,
    bot_handoff_reason: null,
    last_assigned_user_id: lastUserId,
    last_assigned_user_name: lastUserName,
    updated_at: nowIso,
  };

  try {
    const { error } = await supabaseAdmin
      .from("chat_conversations")
      .update(fullClear)
      .eq("id", conversationId);

    if (error && isMissingColumnError(error)) {
      await supabaseAdmin
        .from("chat_conversations")
        .update({
          assigned_user_id: null,
          bot_handoff_reason: null,
          updated_at: nowIso,
        })
        .eq("id", conversationId);
    }
  } catch (err: any) {
    console.warn("[ChatAssignment] Erro ao limpar atribuição na finalização:", err?.message || err);
  }

  setAssignmentOverlay(conversationId, {
    assigned_user_id: null,
    assigned_user_name: null,
    assigned_at: null,
    updated_at: nowIso,
  });

  emitChatAssignmentEvent(storeId, candidateStoreIds, {
    type: "finalize",
    conversationId,
    storeId,
    assignedUserId: null,
    assignedUserName: null,
    assignedAt: null,
    previousAssignedUserId: prev?.assigned_user_id || null,
    previousAssignedUserName: lastUserName,
    actorUserId: actor?.userId || null,
    actorUserName: actor?.name || null,
    kanban_stage: "finalizado",
    status: "CLOSED",
    is_bot_active: true,
    is_human_controlled: false,
    timestamp: nowIso,
  });
}

export async function clearAssignmentOnReopen(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[],
  conversation: any
): Promise<void> {
  if (!conversation?.id) return;
  const conversationId = String(conversation.id);
  const nowIso = new Date().toISOString();

  const fullClear: Record<string, any> = {
    assigned_user_id: null,
    assigned_user_name: null,
    assigned_at: null,
    bot_handoff_reason: null,
    updated_at: nowIso,
  };

  try {
    const { error } = await supabaseAdmin
      .from("chat_conversations")
      .update(fullClear)
      .eq("id", conversationId);

    if (error && isMissingColumnError(error)) {
      await supabaseAdmin
        .from("chat_conversations")
        .update({
          assigned_user_id: null,
          bot_handoff_reason: null,
          updated_at: nowIso,
        })
        .eq("id", conversationId);
    }
  } catch (err: any) {
    console.warn("[ChatAssignment] Erro ao limpar atribuição na reabertura:", err?.message || err);
  }

  conversation.assigned_user_id = null;
  conversation.assigned_user_name = null;
  conversation.assigned_at = null;

  setAssignmentOverlay(conversationId, {
    assigned_user_id: null,
    assigned_user_name: null,
    assigned_at: null,
    updated_at: nowIso,
  });

  emitChatAssignmentEvent(storeId, candidateStoreIds, {
    type: "reopened",
    conversationId,
    storeId,
    assignedUserId: null,
    assignedUserName: null,
    assignedAt: null,
    kanban_stage: conversation.kanban_stage || "novos_triagem",
    status: conversation.status || "OPEN",
    is_bot_active: conversation.is_bot_active,
    is_human_controlled: false,
    timestamp: nowIso,
  });
}

export async function attachLastAttendantToLatestCsat(
  supabaseAdmin: SupabaseClient,
  conversation: any
): Promise<void> {
  if (!conversation?.id) return;
  const mem = getLastAttendantMemory(String(conversation.id));
  const userId =
    conversation.last_assigned_user_id ||
    conversation.assigned_user_id ||
    mem?.userId ||
    null;
  const userName =
    conversation.last_assigned_user_name ||
    conversation.assigned_user_name ||
    mem?.userName ||
    null;

  if (!userId && !userName) return;

  try {
    const { data: latestRating } = await supabaseAdmin
      .from("csat_ratings")
      .select("id")
      .eq("conversation_id", conversation.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestRating?.id) {
      await supabaseAdmin
        .from("csat_ratings")
        .update({
          assigned_user_id: userId,
          assigned_user_name: userName,
        })
        .eq("id", latestRating.id);
    }
  } catch {
    // Non-blocking if columns/table not present yet
  }
}

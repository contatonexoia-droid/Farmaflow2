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
  name: string;
  role: string;
  email?: string | null;
}

export interface ChatAssignmentOverlay {
  assigned_user_id: string | null;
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
    "admin@farmaflow.com",
    "superadmin@farmaflow.com",
    "contato@farmaflow.com",
    "rafael@farmaflow.com",
    "rafaelmacedo.rj@gmail.com",
    ...(process.env.SUPER_ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  ].map((e) => e.toLowerCase())
);

const COURIER_ROLE_PATTERNS = ["courier", "entregador", "motoboy", "delivery_man", "driver"];

export function isCourierRole(role?: string | null): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  if (!normalized) return false;
  return COURIER_ROLE_PATTERNS.some((p) => normalized === p || normalized.includes(p));
}

function normalizeId(val?: string | null): string {
  return String(val || "").trim().toLowerCase();
}

function deriveFriendlyName(
  primaryName?: string | null,
  email?: string | null,
  fallback = "Atendente"
): string {
  const clean = String(primaryName || "").trim();
  if (clean && !clean.includes("@")) return clean;
  if (email && email.includes("@")) {
    const prefix = email.split("@")[0].replace(/[._-]+/g, " ").trim();
    if (prefix) {
      return prefix
        .split(/\s+/)
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
        .join(" ");
    }
  }
  return clean || fallback;
}

function isMissingColumnError(err: any): boolean {
  const msg = String(err?.message || err?.details || "").toLowerCase();
  const code = String(err?.code || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    msg.includes("column") && (msg.includes("does not exist") || msg.includes("could not find"))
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
  const add = (raw?: string | null) => {
    const clean = String(raw || "").trim().toLowerCase();
    if (!clean) return;
    keys.add(clean);
    if (clean.startsWith("store_")) keys.add(clean.slice(6));
    else keys.add(`store_${clean}`);
  };
  add(storeId);
  for (const c of candidateStoreIds) add(c);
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

  if (!token) {
    return { status: 401, error: "Sessão não autenticada. Faça login novamente." };
  }

  const rawStoreId =
    explicitStoreId ||
    String(req.headers["x-tenant-id"] || "") ||
    String((req.body && (req.body.storeId || req.body.tenantId)) || "") ||
    String(req.query?.tenantId || req.query?.storeId || "") ||
    "";

  const cleanStoreId = rawStoreId.trim();
  if (!cleanStoreId || cleanStoreId === "default") {
    return { status: 400, error: "Identificador da loja (tenantId/storeId) é obrigatório." };
  }

  let authUser: any = null;
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data?.user) {
      return { status: 401, error: "Token de autenticação inválido ou expirado." };
    }
    authUser = data.user;
  } catch {
    return { status: 401, error: "Falha ao validar sessão do usuário." };
  }

  const authUserId = String(authUser.id);
  const email = authUser.email ? String(authUser.email).trim().toLowerCase() : null;
  const metaRole = String(authUser.user_metadata?.role || authUser.app_metadata?.role || "").trim();
  const isSuperAdmin =
    (email ? SUPER_ADMIN_EMAILS_SET.has(email) : false) ||
    metaRole.toUpperCase() === "SUPER_ADMIN";

  const candidateStoreIds = await resolveStoreCandidateIds(cleanStoreId);
  const storeSet = new Set(
    [cleanStoreId, ...candidateStoreIds].map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)
  );

  // Busca vínculo do usuário em tenant_users e profiles
  let matchedTenantUser: any = null;
  let matchedProfile: any = null;

  try {
    const queryIds = Array.from(new Set([cleanStoreId, ...candidateStoreIds].filter(Boolean)));
    const { data: tuRows } = await supabaseAdmin
      .from("tenant_users")
      .select("id, tenant_id, supabase_user_id, email, name, role, active")
      .in("tenant_id", queryIds);

    if (Array.isArray(tuRows)) {
      matchedTenantUser = tuRows.find(
        (r: any) =>
          (r.supabase_user_id && String(r.supabase_user_id) === authUserId) ||
          (r.id && String(r.id) === authUserId) ||
          (email && r.email && String(r.email).trim().toLowerCase() === email)
      );
    }
  } catch {
    // Fallback to profiles
  }

  try {
    const { data: profileRow } = await supabaseAdmin
      .from("profiles")
      .select("id, tenant_id, email, full_name, name, role")
      .eq("id", authUserId)
      .maybeSingle();
    if (profileRow) matchedProfile = profileRow;
  } catch {
    // Ignore
  }

  const profileRole = String(matchedProfile?.role || "").trim();
  const profileIsSuperAdmin = profileRole.toUpperCase() === "SUPER_ADMIN";
  const effectiveSuperAdmin = isSuperAdmin || profileIsSuperAdmin;

  const effectiveRole = String(
    matchedTenantUser?.role || profileRole || metaRole || (effectiveSuperAdmin ? "SUPER_ADMIN" : "")
  ).trim();

  // Bloqueio estrito de perfil COURIER / Entregador (403)
  if (!effectiveSuperAdmin && (isCourierRole(effectiveRole) || isCourierRole(metaRole) || isCourierRole(profileRole))) {
    return { status: 403, error: "Entregadores não têm permissão para gerenciar atendimentos do chat." };
  }

  // Validação de pertencimento à loja (isolamento multi-tenant)
  if (!effectiveSuperAdmin) {
    let belongsToStore = false;

    if (matchedTenantUser && matchedTenantUser.active !== false) {
      belongsToStore = true;
    }

    if (!belongsToStore && matchedProfile?.tenant_id) {
      const pTid = String(matchedProfile.tenant_id).trim().toLowerCase();
      if (storeSet.has(pTid)) {
        belongsToStore = true;
      } else {
        const pCandidates = await resolveStoreCandidateIds(String(matchedProfile.tenant_id));
        if (pCandidates.some((c) => storeSet.has(c.toLowerCase()))) {
          belongsToStore = true;
        }
      }
    }

    if (!belongsToStore) {
      // Também verifica se o usuário é dono (owner_id/email) da loja em tenants
      try {
        const queryIds = Array.from(new Set([cleanStoreId, ...candidateStoreIds].filter(Boolean)));
        const { data: tenantRows } = await supabaseAdmin
          .from("tenants")
          .select("id, slug, owner_id, email")
          .or(queryIds.map((id) => `id.eq.${id},slug.eq.${id}`).join(","));
        if (Array.isArray(tenantRows)) {
          belongsToStore = tenantRows.some(
            (t: any) =>
              (t.owner_id && String(t.owner_id) === authUserId) ||
              (email && t.email && String(t.email).trim().toLowerCase() === email)
          );
        }
      } catch {
        // Ignore
      }
    }

    if (!belongsToStore) {
      return { status: 403, error: "Acesso negado: você não pertence a esta loja." };
    }
  }

  if (matchedTenantUser && matchedTenantUser.active === false && !effectiveSuperAdmin) {
    return { status: 403, error: "Seu usuário está inativo nesta loja." };
  }

  const canonicalUserId = String(matchedTenantUser?.id || authUserId);
  const displayName = deriveFriendlyName(
    matchedTenantUser?.name ||
      matchedProfile?.full_name ||
      matchedProfile?.name ||
      authUser.user_metadata?.name ||
      authUser.user_metadata?.full_name,
    email,
    "Atendente"
  );

  const identifiers = Array.from(
    new Set(
      [canonicalUserId, authUserId, matchedTenantUser?.id, matchedTenantUser?.supabase_user_id, email]
        .filter(Boolean)
        .map((v) => String(v).trim())
    )
  );

  return {
    actor: {
      userId: canonicalUserId,
      authUserId,
      tenantUserId: matchedTenantUser?.id ? String(matchedTenantUser.id) : null,
      email,
      name: displayName,
      role: effectiveRole || "OPERATOR",
      isSuperAdmin: effectiveSuperAdmin,
      identifiers,
      storeId: cleanStoreId,
      candidateStoreIds: Array.from(new Set([cleanStoreId, ...candidateStoreIds])),
    },
  };
}

// ============================================================================
// LISTAR ATENDENTES ELEGÍVEIS DA LOJA (GET /api/v1/chat/agents) COM CACHE EM MEMÓRIA
// ============================================================================
const eligibleAgentsCacheByStore = new Map<string, { ts: number; data: EligibleChatAgent[] }>();
const ELIGIBLE_AGENTS_CACHE_TTL_MS = 15000;

export async function listEligibleChatAgents(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[]
): Promise<EligibleChatAgent[]> {
  const cacheKey = normalizeId(storeId) || "default";
  const cached = eligibleAgentsCacheByStore.get(cacheKey);
  if (cached && Date.now() - cached.ts < ELIGIBLE_AGENTS_CACHE_TTL_MS) {
    return cached.data;
  }

  const queryStoreIds = Array.from(new Set([storeId, ...candidateStoreIds].filter(Boolean)));
  const agentsMap = new Map<string, EligibleChatAgent>();
  const seenEmails = new Set<string>();
  const seenAuthIds = new Set<string>();

  try {
    const { data: tuRows } = await supabaseAdmin
      .from("tenant_users")
      .select("id, supabase_user_id, name, email, role, active")
      .in("tenant_id", queryStoreIds);

    if (Array.isArray(tuRows)) {
      for (const row of tuRows) {
        if (row.active === false) continue;
        if (isCourierRole(row.role)) continue;
        const id = String(row.id);
        const emailNorm = row.email ? String(row.email).trim().toLowerCase() : null;
        const authId = row.supabase_user_id ? String(row.supabase_user_id) : null;
        const name = deriveFriendlyName(row.name, emailNorm, "Atendente");

        agentsMap.set(id, {
          id,
          authUserId: authId,
          name,
          role: String(row.role || "OPERATOR"),
          email: emailNorm,
        });
        if (emailNorm) seenEmails.add(emailNorm);
        if (authId) seenAuthIds.add(authId);
      }
    }
  } catch {
    // Non-blocking
  }

  try {
    const { data: profileRows } = await supabaseAdmin
      .from("profiles")
      .select("id, tenant_id, email, full_name, name, role")
      .in("tenant_id", queryStoreIds);

    if (Array.isArray(profileRows)) {
      for (const row of profileRows) {
        if (isCourierRole(row.role)) continue;
        const id = String(row.id);
        const emailNorm = row.email ? String(row.email).trim().toLowerCase() : null;
        if (seenAuthIds.has(id) || agentsMap.has(id)) continue;
        if (emailNorm && seenEmails.has(emailNorm)) continue;

        const name = deriveFriendlyName(row.full_name || row.name, emailNorm, "Atendente");
        agentsMap.set(id, {
          id,
          authUserId: id,
          name,
          role: String(row.role || "ADMIN"),
          email: emailNorm,
        });
        if (emailNorm) seenEmails.add(emailNorm);
        seenAuthIds.add(id);
      }
    }
  } catch {
    // Non-blocking
  }

  const sortedAgents = Array.from(agentsMap.values()).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  eligibleAgentsCacheByStore.set(cacheKey, { ts: Date.now(), data: sortedAgents });
  return sortedAgents;
}

async function resolveAgentDisplayNameById(
  supabaseAdmin: SupabaseClient,
  storeId: string,
  candidateStoreIds: string[],
  targetId?: string | null
): Promise<string | null> {
  if (!targetId) return null;
  const targetNorm = normalizeId(targetId);
  const agents = await listEligibleChatAgents(supabaseAdmin, storeId, candidateStoreIds);
  const found = agents.find(
    (a) =>
      normalizeId(a.id) === targetNorm ||
      normalizeId(a.authUserId) === targetNorm ||
      normalizeId(a.email) === targetNorm
  );
  return found?.name || null;
}

// ============================================================================
// VALIDAÇÃO DE CONVERSA PERTENCENTE À LOJA
// ============================================================================
async function fetchStoreConversation(
  supabaseAdmin: SupabaseClient,
  conversationId: string,
  candidateStoreIds: string[],
  resolveStoreCandidateIds: (storeId: string) => Promise<string[]>
): Promise<{ conversation?: any; status?: number; error?: string }> {
  const { data: conv, error } = await supabaseAdmin
    .from("chat_conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();

  if (error || !conv) {
    return { status: 404, error: "Conversa não encontrada." };
  }

  const allowedSet = new Set(candidateStoreIds.map((s) => normalizeId(s)).filter(Boolean));
  const convStore = String(conv.store_id || "").trim();
  if (convStore && convStore !== "default") {
    const convCandidates = await resolveStoreCandidateIds(convStore);
    const matches =
      allowedSet.has(normalizeId(convStore)) ||
      convCandidates.some((c) => allowedSet.has(normalizeId(c)));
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
  const assigned = normalizeId(conv?.assigned_user_id);
  if (!assigned) return false;
  return actor.identifiers.some((id) => normalizeId(id) === assigned);
}

async function resolveAssignedNameForConv(
  supabaseAdmin: SupabaseClient,
  conv: any,
  storeId: string,
  candidateStoreIds: string[]
): Promise<string> {
  const overlay = assignmentOverlayByConversationId.get(String(conv?.id || ""));
  if (conv?.assigned_user_name && String(conv.assigned_user_name).trim()) {
    return String(conv.assigned_user_name).trim();
  }
  if (overlay?.assigned_user_name && normalizeId(overlay.assigned_user_id) === normalizeId(conv?.assigned_user_id)) {
    return overlay.assigned_user_name;
  }
  const lookedUp = await resolveAgentDisplayNameById(
    supabaseAdmin,
    storeId,
    candidateStoreIds,
    conv?.assigned_user_id
  );
  return lookedUp || "outro colaborador";
}

function hydrateConversationOutput(conv: any, overlay?: ChatAssignmentOverlay | null): any {
  if (!conv) return conv;
  const ov = overlay || assignmentOverlayByConversationId.get(String(conv.id || ""));
  if (!ov) return conv;
  if (normalizeId(ov.assigned_user_id) === normalizeId(conv.assigned_user_id)) {
    return {
      ...conv,
      assigned_user_name: conv.assigned_user_name || ov.assigned_user_name,
      assigned_at: conv.assigned_at || ov.assigned_at,
    };
  }
  return conv;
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
    resolveStoreCandidateIds
  );
  if (!check.conversation) {
    return { status: check.status || 404, body: { success: false, error: check.error } };
  }

  const current = check.conversation;
  const nowIso = new Date().toISOString();

  // Já atribuída ao próprio usuário -> idempotente 200
  if (isAssignedToActor(current, actor)) {
    const resolvedName = current.assigned_user_name || actor.name;
    const resolvedAt = current.assigned_at || current.updated_at || nowIso;
    const overlay: ChatAssignmentOverlay = {
      assigned_user_id: current.assigned_user_id,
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

  // Fallback seguro se a migration SQL ainda não adicionou assigned_user_name / assigned_at
  if (updateErr && isMissingColumnError(updateErr)) {
    const { assigned_user_name: _n, assigned_at: _a, ...fallbackUpdate } = fullUpdate;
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
        assignedUserId: latest?.assigned_user_id || null,
        assignedUserName,
        assignedAt: latest?.assigned_at || overlay?.assigned_at || latest?.updated_at || nowIso,
      },
    };
  }

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: actor.userId,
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
    resolveStoreCandidateIds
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
    const overlay: ChatAssignmentOverlay = {
      assigned_user_id: actor.userId,
      assigned_user_name: current.assigned_user_name || actor.name,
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
      body: { success: false, error: updateErr?.message || "Erro ao puxar atendimento." },
    };
  }

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: actor.userId,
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
    resolveStoreCandidateIds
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
      normalizeId(a.email) === targetNorm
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

  const fullUpdate: Record<string, any> = {
    assigned_user_id: targetAgent.id,
    assigned_user_name: targetAgent.name,
    assigned_at: nowIso,
    is_human_controlled: true,
    is_bot_active: false,
    status: "human_takeover",
    kanban_stage: "em_atendimento",
    bot_handoff_reason: `TRANSFERRED:${targetAgent.id}`,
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
      body: { success: false, error: updateErr?.message || "Erro ao transferir atendimento." },
    };
  }

  const overlay: ChatAssignmentOverlay = {
    assigned_user_id: targetAgent.id,
    assigned_user_name: targetAgent.name,
    assigned_at: nowIso,
    updated_at: nowIso,
  };
  setAssignmentOverlay(conversationId, overlay);
  lastAttendantByConversationId.set(String(conversationId), {
    userId: targetAgent.id,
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
    assignedUserId: targetAgent.id,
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
}> {
  const authResult = await authenticateChatAssignmentUser(
    supabaseAdmin,
    req,
    resolveStoreCandidateIds,
    storeId
  );

  // Se o token JWT não veio ou é inválido mas a rota legada foi chamada sem JWT:
  // valida courier/acesso quando JWT presente; se presente e courier -> bloqueia 403.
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
    return { blocked: false };
  }

  // Determina identificadores do remetente atual (JWT prioritário, fallback x-user-id)
  const senderIdentifiers = new Set<string>();
  if (actor) {
    for (const id of actor.identifiers) senderIdentifiers.add(normalizeId(id));
  } else {
    const rawFallbackUserId = String(req.body?.userId || req.headers["x-user-id"] || "").trim();
    if (rawFallbackUserId) senderIdentifiers.add(normalizeId(rawFallbackUserId));
  }

  const assignedId = conv.assigned_user_id ? String(conv.assigned_user_id).trim() : null;

  // Caso 1: conversa atribuída a OUTRO usuário -> 409 Conflict obrigatório
  if (assignedId) {
    const assignedNorm = normalizeId(assignedId);
    const isOwner = senderIdentifiers.has(assignedNorm);

    // Também verifica se o assigned_user_id bate com outro identificador do mesmo agente
    let sameAgent = isOwner;
    if (!sameAgent && actor) {
      const agents = await listEligibleChatAgents(supabaseAdmin, storeId, candidateStoreIds);
      const matchedAgent = agents.find(
        (a) =>
          normalizeId(a.id) === assignedNorm ||
          normalizeId(a.authUserId) === assignedNorm ||
          normalizeId(a.email) === assignedNorm
      );
      if (matchedAgent) {
        const agentIds = [matchedAgent.id, matchedAgent.authUserId, matchedAgent.email]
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

    return { blocked: false };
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
    return { blocked: false, autoClaimedActor: actor };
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

  const needsAgentLookup = conversations.some(
    (c) => c?.assigned_user_id && !c?.assigned_user_name
  );

  let agentLookup = new Map<string, string>();
  if (needsAgentLookup) {
    try {
      const agents = await listEligibleChatAgents(supabaseAdmin, storeId, candidateStoreIds);
      for (const a of agents) {
        if (a.id) agentLookup.set(normalizeId(a.id), a.name);
        if (a.authUserId) agentLookup.set(normalizeId(a.authUserId), a.name);
        if (a.email) agentLookup.set(normalizeId(a.email), a.name);
      }
    } catch {
      // Non-blocking
    }
  }

  return conversations.map((conv) => {
    if (!conv?.id) return conv;
    const overlay = assignmentOverlayByConversationId.get(String(conv.id));
    const assignedId = conv.assigned_user_id ? String(conv.assigned_user_id) : null;

    if (!assignedId) {
      return {
        ...conv,
        assigned_user_id: null,
        assigned_user_name: null,
        assigned_at: null,
      };
    }

    const overlayMatches = overlay && normalizeId(overlay.assigned_user_id) === normalizeId(assignedId);
    const resolvedName =
      (conv.assigned_user_name && String(conv.assigned_user_name).trim()) ||
      (overlayMatches ? overlay?.assigned_user_name : null) ||
      agentLookup.get(normalizeId(assignedId)) ||
      null;

    const resolvedAt =
      conv.assigned_at ||
      (overlayMatches ? overlay?.assigned_at : null) ||
      conv.updated_at ||
      null;

    return {
      ...conv,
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

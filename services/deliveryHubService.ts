import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { evolutionApiService, isExclusiveInstanceName, isValidUuid } from "./evolutionApiService.js";
import { botSentMessageIds, registerBotSentMessage } from "./botHandoffManager.js";
import { sendOrderDispatchedPush } from "./webPushService.js";
import { getOrderPixPaymentState } from "../utils/pixPayment.js";

const SUPER_ADMIN_EMAILS = new Set(["contato.nexoia@gmail.com", "admin@drogaria.com"]);
const DELIVERY_MANAGER_ROLES = new Set(["delivery_manager"]);
const COURIER_ROLES = new Set(["courier"]);
const MANAGER_ADMIN_ROLES = new Set([
  "owner",
  "admin",
  "pharmacy_admin",
  "manager",
  "gerente",
  "matriz",
  "admin_matriz",
  "network_admin",
  "master",
  "super_admin",
]);
const ORDER_READY_ALLOWED_ROLES = new Set([
  ...MANAGER_ADMIN_ROLES,
  "delivery_manager",
  "operador",
  "operator",
  "atendente",
  "balconista",
]);

const GEOCODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const geocodeCache = new Map<string, { lat: number; lng: number; expiresAt: number }>();
const COURIER_STALE_MS = 3 * 60 * 1000;
const courierLocationsFallbackMap = new Map<string, any>();

// Caches curtos em memória para eliminar roundtrips redundantes no Gestor de Entregas
const NETWORK_CACHE_TTL_MS = 45 * 1000;
const AUTH_TOKEN_CACHE_TTL_MS = 20 * 1000;
const BRANCH_GEOCODE_COOLDOWN_MS = 10 * 60 * 1000;

const networkTenantsCache = new Map<
  string,
  { currentTenant: any | null; branches: any[]; networkKey: string; expiresAt: number }
>();
let allTenantsLeanCache: { rows: any[]; expiresAt: number } | null = null;
const authTokenUserCache = new Map<string, { user: any; expiresAt: number }>();
const branchGeocodeCooldown = new Map<string, number>();

const TENANTS_LEAN_COLS =
  "id, slug, name, primary_color, admin_email, street, address_number, neighborhood, city, state, cep, whatsapp, latitude, longitude, delivery_hub_enabled, delivery_sla_minutes, delivery_network_id, is_network_master, parent_tenant_id, network_id, smart_banners";
let resolvedTenantsLeanSelect: string = TENANTS_LEAN_COLS;

const TENANT_USERS_LEAN_COLS =
  "id, tenant_id, supabase_user_id, name, email, role, phone, vehicle_info, default_delivery_fee, is_active, allowed_branch_ids";
let resolvedTenantUsersSelect: string = TENANT_USERS_LEAN_COLS;

const ORDERS_LEAN_REQUIRED_COLS = [
  "id",
  "tenant_id",
  "customer",
  "total",
  "date",
  "created_at",
  "status",
  "delivery_mode",
  "items",
];
const ORDERS_LEAN_OPTIONAL_COLS = [
  "observation",
  "ready_for_pickup_at",
  "delivered_at",
  "delivery_status",
  "delivery_failure_reason",
  "assigned_route_id",
  "assigned_courier_id",
  "assigned_courier_name",
  "delivery_lat",
  "delivery_lng",
  "entrega_finalizada",
  "prescription_status",
  "pix_payment_mode",
];
let cachedLeanOrdersCols: string[] = [...ORDERS_LEAN_REQUIRED_COLS, ...ORDERS_LEAN_OPTIONAL_COLS];

const COURIER_LOCATIONS_LEAN_COLS =
  "courier_user_id, tenant_id, is_online, availability_status, active_route_id, lat, lng, accuracy_meters, speed_kmh, heading, battery_level, vehicle_info, last_ping_at, updated_at";
let resolvedCourierLocationsSelect: string = COURIER_LOCATIONS_LEAN_COLS;

function invalidateDeliveryNetworkCache(): void {
  networkTenantsCache.clear();
  allTenantsLeanCache = null;
}

function hashAuthToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function applyPerfHeadersAndLog(
  res: Response,
  endpoint: string,
  perf: { authMs: number; networkMs: number; queriesMs: number; totalMs: number },
  meta?: Record<string, unknown>
): void {
  const authMs = Math.max(0, Math.round(perf.authMs));
  const networkMs = Math.max(0, Math.round(perf.networkMs));
  const queriesMs = Math.max(0, Math.round(perf.queriesMs));
  const totalMs = Math.max(0, Math.round(perf.totalMs));
  res.setHeader(
    "Server-Timing",
    `auth;dur=${authMs}, network;dur=${networkMs}, queries;dur=${queriesMs}, total;dur=${totalMs}`
  );
  res.setHeader("X-Response-Time-Ms", String(totalMs));
  console.log("[DELIVERY_HUB_PERF]", {
    endpoint,
    authMs,
    networkMs,
    queriesMs,
    totalMs,
    ...(meta || {}),
  });
}

async function fetchAllTenantsLeanCached(supabaseAdmin: SupabaseClient): Promise<any[]> {
  const now = Date.now();
  if (allTenantsLeanCache && allTenantsLeanCache.expiresAt > now) {
    return allTenantsLeanCache.rows;
  }

  let { data, error } = await supabaseAdmin.from("tenants").select(resolvedTenantsLeanSelect);
  if (error && resolvedTenantsLeanSelect !== "*" && isMissingTableOrColError(error)) {
    resolvedTenantsLeanSelect = "*";
    const retry = await supabaseAdmin.from("tenants").select("*");
    data = retry.data;
    error = retry.error;
  }

  const rows = !error && Array.isArray(data) ? data : [];
  if (rows.length > 0) {
    allTenantsLeanCache = { rows, expiresAt: now + NETWORK_CACHE_TTL_MS };
  }
  return rows;
}

async function runLeanOrdersQuery(
  supabaseAdmin: SupabaseClient,
  buildQuery: (selectClause: string) => any
): Promise<{ data: any[]; error: any }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const selectClause = cachedLeanOrdersCols.join(", ");
    const res = await buildQuery(selectClause);
    if (!res.error) {
      return { data: Array.isArray(res.data) ? res.data : [], error: null };
    }
    if (!isMissingTableOrColError(res.error)) {
      return { data: [], error: res.error };
    }
    const errMsg = `${res.error.message || ""} ${res.error.details || ""} ${res.error.hint || ""}`.toLowerCase();
    const removed = cachedLeanOrdersCols.filter(
      (col) => ORDERS_LEAN_OPTIONAL_COLS.includes(col) && errMsg.includes(col.toLowerCase())
    );
    if (removed.length > 0) {
      cachedLeanOrdersCols = cachedLeanOrdersCols.filter((c) => !removed.includes(c));
      continue;
    }
    // Se não identificou coluna específica, reduz para colunas base garantidas (sem receipt_file!)
    cachedLeanOrdersCols = [...ORDERS_LEAN_REQUIRED_COLS];
  }
  const fallback = await buildQuery(ORDERS_LEAN_REQUIRED_COLS.join(", "));
  return { data: Array.isArray(fallback.data) ? fallback.data : [], error: fallback.error || null };
}

async function fetchLeanOrdersForHub(
  supabaseAdmin: SupabaseClient,
  targetBranchIds: string[],
  options: { mode: "today_and_open" | "date"; dateStr?: string }
): Promise<any[]> {
  if (targetBranchIds.length === 0) return [];

  if (options.mode === "date" && options.dateStr) {
    const bounds = getSaoPauloDayBoundsIso(options.dateStr, options.dateStr);
    if (bounds) {
      const { data, error } = await runLeanOrdersQuery(supabaseAdmin, (cols) =>
        supabaseAdmin
          .from("orders")
          .select(cols)
          .in("tenant_id", targetBranchIds)
          .neq("status", "cancelled")
          .gte("date", bounds.startIso)
          .lte("date", bounds.endIso)
          .order("date", { ascending: false })
          .limit(200)
      );
      if (error) throw error;
      return data.filter(
        (o: any) =>
          o &&
          o.status !== "cancelled" &&
          String(o.delivery_mode || o.deliveryMode || "delivery").toLowerCase() !== "pickup"
      );
    }
  }

  // Modo padrão de alta performance: busca em paralelo pedidos de HOJE (SP) + pedidos ainda em aberto dos últimos 7 dias
  const todaySp = getSaoPauloDateKey();
  const todayBounds = getSaoPauloDayBoundsIso(todaySp, todaySp);
  const sevenDaysAgo = new Date(`${todaySp}T00:00:00.000-03:00`);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const sevenDaysAgoIso = sevenDaysAgo.toISOString();

  if (!todayBounds) return [];

  const [todayRes, openOlderRes] = await Promise.all([
    runLeanOrdersQuery(supabaseAdmin, (cols) =>
      supabaseAdmin
        .from("orders")
        .select(cols)
        .in("tenant_id", targetBranchIds)
        .neq("status", "cancelled")
        .gte("date", todayBounds.startIso)
        .order("date", { ascending: false })
        .limit(200)
    ),
    runLeanOrdersQuery(supabaseAdmin, (cols) =>
      supabaseAdmin
        .from("orders")
        .select(cols)
        .in("tenant_id", targetBranchIds)
        .not("status", "in", '("delivered","cancelled")')
        .lt("date", todayBounds.startIso)
        .gte("date", sevenDaysAgoIso)
        .order("date", { ascending: false })
        .limit(80)
    ),
  ]);

  if (todayRes.error) throw todayRes.error;

  const byKey = new Map<string, any>();
  for (const o of [...todayRes.data, ...(openOlderRes.error ? [] : openOlderRes.data)]) {
    if (!o || o.status === "cancelled") continue;
    if (String(o.delivery_mode || o.deliveryMode || "delivery").toLowerCase() === "pickup") continue;
    const key = `${o.tenant_id}::${o.id}`;
    if (!byKey.has(key)) byKey.set(key, o);
  }

  return Array.from(byKey.values()).sort(
    (a, b) => new Date(b.date || b.created_at || 0).getTime() - new Date(a.date || a.created_at || 0).getTime()
  );
}

async function fetchLeanOrdersByIds(
  supabaseAdmin: SupabaseClient,
  tenantIds: string[],
  orderIds: string[]
): Promise<any[]> {
  if (tenantIds.length === 0 || orderIds.length === 0) return [];
  const { data } = await runLeanOrdersQuery(supabaseAdmin, (cols) =>
    supabaseAdmin
      .from("orders")
      .select(cols)
      .in("tenant_id", tenantIds)
      .in("id", orderIds)
  );
  return data;
}

interface DeliveryLiveLocationEvent {
  courierUserId: string;
  supabaseUserId?: string;
  tenantId: string;
  networkKey: string;
  lat: number | null;
  lng: number | null;
  heading: number | null;
  speedKmh: number | null;
  accuracyMeters: number | null;
  availabilityStatus: "OFFLINE" | "AVAILABLE" | "PLANNED_ROUTE" | "IN_ROUTE";
  isOnline: boolean;
  lastPingAt: string;
}

interface DeliveryLiveSseClient {
  id: string;
  res: Response;
  networkKey: string;
  authorizedBranchIds: Set<string>;
  heartbeatTimer: ReturnType<typeof setInterval>;
  cleanup: () => void;
}

const DELIVERY_LIVE_SSE_HEARTBEAT_MS = 20000;
let deliveryLiveSseClientSeq = 0;
const deliveryLiveSseClientsByNetwork = new Map<string, Set<DeliveryLiveSseClient>>();

function emitCourierLocationToNetwork(event: DeliveryLiveLocationEvent): void {
  if (!event.networkKey) return;
  const clients = deliveryLiveSseClientsByNetwork.get(event.networkKey);
  if (!clients || clients.size === 0) return;

  const payload = `event: courier_location\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of Array.from(clients)) {
    if (
      client.authorizedBranchIds.size > 0 &&
      !client.authorizedBranchIds.has(String(event.tenantId))
    ) {
      continue;
    }
    if (client.res.writableEnded || client.res.destroyed) {
      client.cleanup();
      continue;
    }
    try {
      client.res.write(payload);
      if (typeof (client.res as any).flush === "function") {
        (client.res as any).flush();
      }
    } catch {
      client.cleanup();
    }
  }
}

export function isTenantDeliveryHubEnabled(tenantRow: any): boolean {
  if (!tenantRow) return false;
  return Boolean(
    tenantRow.delivery_hub_enabled === true ||
      tenantRow.deliveryHubEnabled === true ||
      tenantRow.smart_banners?._deliveryHub?.enabled === true
  );
}

export function getTenantDeliverySlaMinutes(tenantRow: any): number {
  const raw = Number(
    tenantRow?.delivery_sla_minutes ??
      tenantRow?.deliverySlaMinutes ??
      tenantRow?.smart_banners?._deliveryHub?.slaMinutes
  );
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 45;
}

export function getTenantDeliveryNetworkId(tenantRow: any): string {
  return String(
    tenantRow?.delivery_network_id ??
      tenantRow?.deliveryNetworkId ??
      tenantRow?.smart_banners?._deliveryHub?.deliveryNetworkId ??
      tenantRow?.smart_banners?._deliveryHub?.networkId ??
      ""
  ).trim();
}

export async function resolveDeliveryNetworkTenants(
  supabaseAdmin: SupabaseClient,
  tenantId: string
): Promise<{ currentTenant: any | null; branches: any[]; networkKey: string }> {
  const cleanId = String(tenantId || "").trim().replace(/^store_/, "");
  if (!cleanId) {
    return { currentTenant: null, branches: [], networkKey: "" };
  }

  const now = Date.now();
  const cached = networkTenantsCache.get(cleanId);
  if (cached && cached.expiresAt > now) {
    return {
      currentTenant: cached.currentTenant,
      branches: cached.branches,
      networkKey: cached.networkKey,
    };
  }

  // Usa snapshot enxuto em cache (45s) de tenants para evitar SELECT * repetido 5x na abertura da tela
  const allTenants = await fetchAllTenantsLeanCached(supabaseAdmin);
  let currentTenant: any =
    allTenants.find((t: any) => String(t.id) === cleanId || String(t.slug || "") === cleanId) || null;

  if (!currentTenant) {
    const { data: byId } = await supabaseAdmin
      .from("tenants")
      .select(resolvedTenantsLeanSelect)
      .eq("id", cleanId)
      .maybeSingle();
    currentTenant = byId || null;
    if (!currentTenant) {
      const { data: bySlug } = await supabaseAdmin
        .from("tenants")
        .select(resolvedTenantsLeanSelect)
        .eq("slug", cleanId)
        .maybeSingle();
      currentTenant = bySlug || null;
    }
  }

  const cacheAndReturn = (result: { currentTenant: any | null; branches: any[]; networkKey: string }) => {
    if (networkTenantsCache.size > 120) {
      networkTenantsCache.clear();
    }
    networkTenantsCache.set(cleanId, { ...result, expiresAt: Date.now() + NETWORK_CACHE_TTL_MS });
    if (result.currentTenant?.id && String(result.currentTenant.id) !== cleanId) {
      networkTenantsCache.set(String(result.currentTenant.id), {
        ...result,
        expiresAt: Date.now() + NETWORK_CACHE_TTL_MS,
      });
    }
    return result;
  };

  // Regra 1: Se a própria loja não existe ou não tem o Gestor de Entregas ativo, retorna []
  if (!currentTenant || !isTenantDeliveryHubEnabled(currentTenant)) {
    return cacheAndReturn({
      currentTenant,
      branches: [],
      networkKey: currentTenant?.id ? String(currentTenant.id) : "",
    });
  }

  const effectiveTenants = allTenants.length > 0 ? allTenants : [currentTenant];

  // Regra A: Grupo de Rede Explícito (delivery_network_id não vazio)
  const explicitNetId = getTenantDeliveryNetworkId(currentTenant).toLowerCase();
  if (explicitNetId.length > 0) {
    const matched = effectiveTenants.filter(
      (t: any) =>
        isTenantDeliveryHubEnabled(t) &&
        getTenantDeliveryNetworkId(t).toLowerCase() === explicitNetId
    );
    const hasCurrent = matched.some((t: any) => String(t.id) === String(currentTenant.id));
    const finalBranches = hasCurrent ? matched : [currentTenant, ...matched];
    return cacheAndReturn({
      currentTenant,
      branches: finalBranches,
      networkKey: explicitNetId,
    });
  }

  // Regra B: Rede Matriz/Filial tradicional (delivery_network_id vazio)
  const currentIdStr = String(currentTenant.id);
  const currentParentOrNet = String(
    currentTenant.parent_tenant_id ??
      currentTenant.parentId ??
      currentTenant.network_id ??
      ""
  ).trim();
  const isCurrentMatrix = Boolean(
    currentTenant.is_network_master === true || currentTenant.is_matrix === true
  );
  const hasChildren = effectiveTenants.some((t: any) => {
    if (String(t.id) === currentIdStr) return false;
    const tParent = String(t.parent_tenant_id ?? t.parentId ?? t.network_id ?? "").trim();
    return tParent === currentIdStr;
  });

  if (currentParentOrNet.length > 0 || isCurrentMatrix || hasChildren) {
    const rawParentOnly = String(currentTenant.parent_tenant_id ?? currentTenant.parentId ?? "").trim();
    const rawNetId = String(currentTenant.network_id ?? "").trim();
    const matrixId = rawParentOnly || (!isCurrentMatrix && rawNetId ? rawNetId : currentIdStr);

    const matched = effectiveTenants.filter((t: any) => {
      if (!isTenantDeliveryHubEnabled(t)) return false;
      // Lojas que pertencem explicitamente a um grupo delivery_network_id distinto não entram na Regra B
      if (getTenantDeliveryNetworkId(t).length > 0) return false;
      const tId = String(t.id);
      const tParent = String(t.parent_tenant_id ?? t.parentId ?? t.network_id ?? "").trim();
      return tId === matrixId || tParent === matrixId;
    });

    const hasCurrent = matched.some((t: any) => String(t.id) === currentIdStr);
    const finalBranches = hasCurrent ? matched : [currentTenant, ...matched];
    return cacheAndReturn({
      currentTenant,
      branches: finalBranches,
      networkKey: matrixId,
    });
  }

  // Regra C: Loja Individual / Tradicional (exclusivamente ela mesma)
  return cacheAndReturn({
    currentTenant,
    branches: [currentTenant],
    networkKey: currentIdStr,
  });
}

function isValidNonZeroLatLng(lat: unknown, lng: unknown): boolean {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return false;
  if (String(lat).trim() === "" || String(lng).trim() === "") return false;
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat !== 0 &&
    nLng !== 0 &&
    Math.abs(nLat) <= 90 &&
    Math.abs(nLng) <= 180
  );
}

function getTenantCoords(tenantRow: any): { lat: number; lng: number } | null {
  if (isValidNonZeroLatLng(tenantRow?.latitude, tenantRow?.longitude)) {
    return {
      lat: Number(tenantRow.latitude),
      lng: Number(tenantRow.longitude),
    };
  }
  const legacyLat = tenantRow?.smart_banners?._deliveryHub?.latitude;
  const legacyLng = tenantRow?.smart_banners?._deliveryHub?.longitude;
  if (isValidNonZeroLatLng(legacyLat, legacyLng)) {
    return {
      lat: Number(legacyLat),
      lng: Number(legacyLng),
    };
  }
  return null;
}

function formatTenantFullAddress(t: any): string {
  if (!t || typeof t !== "object") return "";
  const reg = t.smart_banners?._regulatoryData || {};
  const addrObj = t.smart_banners?._address || t.settings?.address || {};

  const street = String(
    t.street ?? t.logradouro ?? reg.street ?? addrObj.street ?? ""
  ).trim();
  const number = String(
    t.address_number ?? t.addressnumber ?? t.numero ?? t.number ?? reg.number ?? addrObj.number ?? ""
  ).trim();
  const neighborhood = String(
    t.neighborhood ?? t.bairro ?? reg.neighborhood ?? addrObj.neighborhood ?? ""
  ).trim();
  const city = String(
    t.city ?? t.cidade ?? reg.city ?? addrObj.city ?? ""
  ).trim();
  const state = String(
    t.state ?? t.uf ?? reg.state ?? addrObj.state ?? ""
  ).trim();
  const cep = String(
    t.cep ?? t.zip_code ?? t.zipCode ?? t.postal_code ?? reg.cep ?? addrObj.cep ?? ""
  ).trim();

  const discreteParts = [
    street ? `${street}${number ? `, ${number}` : ""}` : "",
    neighborhood,
    city ? `${city}${state ? ` - ${state}` : ""}` : state,
    cep,
  ]
    .map((x) => String(x || "").trim())
    .filter(Boolean);

  if (discreteParts.length >= 2 || (street && (city || cep))) {
    return discreteParts.join(", ");
  }

  const fullFallback = String(
    t.full_address ??
      t.fulladdress ??
      t.fullAddress ??
      (typeof t.address === "string" ? t.address : "") ??
      t.endereco ??
      ""
  ).trim();

  if (fullFallback) return fullFallback;
  return discreteParts.join(", ");
}

function formatOrderAddress(order: any): string {
  const c = order?.customer || {};
  const streetNum = [c.address, c.addressNumber].filter((x) => String(x || "").trim()).join(", ");
  const parts = [
    streetNum,
    c.neighborhood,
    c.city,
    c.cep,
  ]
    .map((x) => String(x || "").trim())
    .filter((x) => x.length > 0 && !x.includes("*"));
  return parts.join(", ");
}

function extractCoordsFromLocationUrl(url?: string | null): { lat: number; lng: number } | null {
  const raw = String(url || "").trim();
  if (!raw) return null;
  const match =
    raw.match(/[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i) ||
    raw.match(/@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (match) {
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
  }
  return null;
}

function isOrderControlledOrPrescription(order: any): boolean {
  if (!order) return false;
  if (order.receipt_file || order.receiptFile || order.prescription_status || order.prescriptionStatus) {
    return true;
  }
  const items = Array.isArray(order.items) ? order.items : [];
  for (const item of items) {
    if (!item) continue;
    if (item.requires_prescription === true) return true;
    const norm = (s: unknown) =>
      String(s || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    const hay = `${norm(item.name)} ${norm(item.category)} ${norm(item.description)} ${norm(item.indications)}`;
    if (
      hay.includes("psicotropico") ||
      hay.includes("controlado") ||
      hay.includes("tarja preta") ||
      hay.includes("tarja vermelha") ||
      hay.includes("receita retida") ||
      hay.includes("controle especial") ||
      hay.includes("sngpc")
    ) {
      return true;
    }
  }
  return false;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeBrWaNumber(phone?: unknown): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("55") && digits.length >= 12) return digits;
  if (digits.length >= 10 && digits.length <= 11) return `55${digits}`;
  return digits;
}

interface GeocodeResult {
  lat: number;
  lng: number;
  formattedAddress: string;
  source: string;
  approximate: boolean;
}

function isValidGeoPair(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0)
  );
}

function extractDirectCoordinatesOrMapUrl(rawInput: string): { lat: number; lng: number } | null {
  const raw = String(rawInput || "").trim();
  if (!raw) return null;

  const urlMatch =
    raw.match(/[?&](?:q|query|ll|center)=(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i) ||
    raw.match(/@(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/) ||
    raw.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (urlMatch) {
    const lat = Number(urlMatch[1]);
    const lng = Number(urlMatch[2]);
    if (isValidGeoPair(lat, lng)) return { lat, lng };
  }

  const pairMatch = raw.match(/^\s*\(?(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})\)?\s*$/);
  if (pairMatch) {
    const lat = Number(pairMatch[1]);
    const lng = Number(pairMatch[2]);
    if (isValidGeoPair(lat, lng)) return { lat, lng };
  }

  return null;
}

function stripAddressComplements(text: string): string {
  return String(text || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:loja|lj|sala|sl|conj|conjunto|bloco|bl|andar|and|apto|ap|fundos|sobreloja|box|quiosque)\s*\.?\s*[a-z0-9/-]*\b/gi, " ")
    .replace(/\bpr[oó]x\.?(?:imo)?\s*(?:a|ao|à|de)?\s*[^,]+/gi, " ")
    .replace(/\bCEP\s*:?\s*\d{5}-?\d{3}\b/gi, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[,\s-]+|[,\s-]+$/g, "")
    .trim();
}

async function geocodeAddressWithCache(
  rawAddress: string,
  options?: { bypassCache?: boolean }
): Promise<GeocodeResult | null> {
  const clean = String(rawAddress || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length < 4) return null;

  // Passo 1: Se o texto já for coordenada ou link do Google Maps
  const directCoords = extractDirectCoordinatesOrMapUrl(clean);
  if (directCoords) {
    return {
      lat: directCoords.lat,
      lng: directCoords.lng,
      formattedAddress: clean,
      source: "Coordenada direta / Google Maps",
      approximate: false,
    };
  }

  const cacheKey = clean.toLowerCase();
  if (!options?.bypassCache) {
    const cached = geocodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        lat: cached.lat,
        lng: cached.lng,
        formattedAddress: clean,
        source: "Cache",
        approximate: false,
      };
    }
  }

  // Passo 2: Google Geocoding API no servidor (se GOOGLE_MAPS_API_KEY existir)
  const googleKey = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (googleKey) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(clean)}&region=br&language=pt-BR&key=${encodeURIComponent(googleKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const json = (await res.json()) as any;
        const loc = json?.results?.[0]?.geometry?.location;
        if (json?.status === "OK" && loc && isValidGeoPair(Number(loc.lat), Number(loc.lng))) {
          const coords = { lat: Number(loc.lat), lng: Number(loc.lng) };
          geocodeCache.set(cacheKey, { ...coords, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
          return {
            lat: coords.lat,
            lng: coords.lng,
            formattedAddress: String(json?.results?.[0]?.formatted_address || clean),
            source: "Google Maps",
            approximate: false,
          };
        }
        console.warn(
          `[DeliveryGeocode] Google Geocoding não retornou coordenadas (status=${json?.status || "unknown"}): ${json?.error_message || "sem resultados"}. Seguindo para fallback OpenStreetMap.`
        );
      } else {
        console.warn(`[DeliveryGeocode] Google Geocoding HTTP ${res.status}. Seguindo para fallback OpenStreetMap.`);
      }
    } catch (err: any) {
      console.warn(`[DeliveryGeocode] Erro Google Geocoding (${err?.message || "timeout"}). Seguindo para fallback OpenStreetMap.`);
    }
  }

  // Passo 3: Enriquecimento por CEP via ViaCEP + Nominatim OpenStreetMap em cascata
  let viaCepData: { logradouro?: string; bairro?: string; localidade?: string; uf?: string } | null = null;
  const cepMatch = clean.match(/\b(\d{5})-?(\d{3})\b/);
  if (cepMatch) {
    const cep8 = `${cepMatch[1]}${cepMatch[2]}`;
    try {
      const cepRes = await fetch(`https://viacep.com.br/ws/${cep8}/json/`, {
        signal: AbortSignal.timeout(5000),
      });
      if (cepRes.ok) {
        const json = (await cepRes.json()) as any;
        if (json && !json.erro && (json.localidade || json.logradouro)) {
          viaCepData = {
            logradouro: String(json.logradouro || "").trim(),
            bairro: String(json.bairro || "").trim(),
            localidade: String(json.localidade || "").trim(),
            uf: String(json.uf || "").trim(),
          };
        }
      }
    } catch (_) {}
  }

  const candidates: Array<{ query: string; approximate: boolean; usedViaCep?: boolean }> = [];
  const seenQueries = new Set<string>();
  const pushCandidate = (query: string, approximate: boolean, usedViaCep = false) => {
    const normalized = String(query || "").replace(/\s+/g, " ").replace(/^[,\s-]+|[,\s-]+$/g, "").trim();
    if (!normalized || normalized.length < 4) return;
    const key = normalized.toLowerCase();
    if (seenQueries.has(key)) return;
    seenQueries.add(key);
    candidates.push({ query: normalized, approximate, usedViaCep });
  };

  const withoutCep = clean.replace(/\bCEP\s*:?\s*\d{5}-?\d{3}\b/gi, "").replace(/\b\d{5}-\d{3}\b/g, "").trim();
  const noComplements = stripAddressComplements(clean);
  const noNumber = noComplements.replace(/,\s*\d+[\w/-]*/g, "").trim();

  // 1) Endereço completo e sem complemento
  pushCandidate(withoutCep || clean, false);
  pushCandidate(noComplements, false);
  if (noNumber !== noComplements) pushCandidate(noNumber, false);

  // 2) Enriquecido por ViaCEP (Rua, Bairro, Cidade, UF, Brasil)
  if (viaCepData) {
    const streetWithOriginalNumMatch = clean.match(/,\s*(\d{1,5}[a-zA-Z]?)\b/);
    const streetWithNum =
      viaCepData.logradouro && streetWithOriginalNumMatch
        ? `${viaCepData.logradouro}, ${streetWithOriginalNumMatch[1]}`
        : viaCepData.logradouro;

    if (streetWithNum && viaCepData.localidade) {
      pushCandidate(
        [streetWithNum, viaCepData.bairro, viaCepData.localidade, viaCepData.uf, "Brasil"]
          .filter(Boolean)
          .join(", "),
        false,
        true
      );
      pushCandidate(
        [viaCepData.logradouro, viaCepData.bairro, viaCepData.localidade, viaCepData.uf, "Brasil"]
          .filter(Boolean)
          .join(", "),
        false,
        true
      );
    }
    if (viaCepData.bairro && viaCepData.localidade) {
      pushCandidate(
        [viaCepData.bairro, viaCepData.localidade, viaCepData.uf, "Brasil"]
          .filter(Boolean)
          .join(", "),
        true,
        true
      );
    }
    if (viaCepData.localidade) {
      pushCandidate(
        [viaCepData.localidade, viaCepData.uf, "Brasil"].filter(Boolean).join(", "),
        true,
        true
      );
    }
  }

  // 3) Variações progressivas extraídas das vírgulas / traços (Rua, Bairro, Cidade, UF, Brasil -> Bairro, Cidade, UF, Brasil)
  const commaParts = noComplements
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (commaParts.length >= 3) {
    const cityState = commaParts[commaParts.length - 1];
    const neighborhoodOrStreet = commaParts[commaParts.length - 2];
    const streetPart = commaParts[0].replace(/,\s*\d+.*$/, "").trim();
    pushCandidate(`${streetPart}, ${neighborhoodOrStreet}, ${cityState}, Brasil`, false);
    pushCandidate(`${neighborhoodOrStreet}, ${cityState}, Brasil`, true);
    pushCandidate(`${cityState}, Brasil`, true);
  } else if (commaParts.length === 2) {
    pushCandidate(`${commaParts[0]}, ${commaParts[1]}, Brasil`, false);
    pushCandidate(`${commaParts[1]}, Brasil`, true);
  }

  for (const candidate of candidates) {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(candidate.query)}`,
        {
          headers: {
            "User-Agent": "FarmaFlow-DeliveryHub/1.0",
            "Accept-Language": "pt-BR",
          },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (res.ok) {
        const arr = (await res.json()) as any[];
        if (Array.isArray(arr) && arr[0]?.lat && arr[0]?.lon) {
          const lat = Number(arr[0].lat);
          const lng = Number(arr[0].lon);
          if (isValidGeoPair(lat, lng)) {
            geocodeCache.set(cacheKey, { lat, lng, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
            return {
              lat,
              lng,
              formattedAddress: String(arr[0].display_name || candidate.query),
              source: candidate.usedViaCep ? "ViaCEP + OpenStreetMap" : "OpenStreetMap",
              approximate: candidate.approximate,
            };
          }
        }
      }
    } catch (err: any) {
      console.warn(`[DeliveryGeocode] Nominatim tentativa falhou (${candidate.query}):`, err?.message || err);
    }
  }

  return null;
}

function buildGoogleMapsMultiStopUrl(
  originPoint: string,
  stopPoints: string[]
): string {
  const validStops = stopPoints.filter((p) => String(p || "").trim().length > 0);
  if (validStops.length === 0) return "";
  const originEnc = encodeURIComponent(originPoint || validStops[0]);
  const destEnc = encodeURIComponent(validStops[validStops.length - 1]);
  const waypoints = validStops.slice(0, -1).map((p) => encodeURIComponent(p)).join("|");
  return `https://www.google.com/maps/dir/?api=1&origin=${originEnc}&destination=${destEnc}${waypoints ? `&waypoints=${waypoints}` : ""}&travelmode=driving`;
}

function isMissingTableOrColError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  return (
    code === "42703" ||
    code === "42P01" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("schema cache") ||
    msg.includes("could not find")
  );
}

function stripOrderHubCols(row: any): any {
  const copy = { ...row };
  delete copy.ready_for_pickup_at;
  delete copy.assigned_route_id;
  delete copy.assigned_courier_id;
  delete copy.assigned_courier_name;
  delete copy.delivery_failure_reason;
  delete copy.delivered_at;
  delete copy.delivery_status;
  return copy;
}

function isStatusCheckConstraintError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  return (
    code === "23514" ||
    msg.includes("check constraint") ||
    msg.includes("violates check constraint") ||
    msg.includes("invalid input value for enum")
  );
}

function isDbOrderAlreadyDelivered(ord: any): boolean {
  if (!ord) return false;
  const st = String(ord.status || "").toLowerCase().trim();
  if (st === "cancelled" || st === "canceled" || st === "cancelado") return false;
  if (st === "delivered" || st === "entregue") return true;
  const ds = String(
    ord.delivery_status ?? ord.customer?._deliveryHub?.deliveryStatus ?? ""
  )
    .toLowerCase()
    .trim();
  if (ds === "delivered" || ds === "entregue") return true;
  if (ord.delivered_at || ord.customer?._deliveryHub?.deliveredAt) return true;
  if (ord.entrega_finalizada === true) return true;
  return false;
}

async function safeUpdateOrderHubRow(
  supabaseAdmin: SupabaseClient,
  orderId: string,
  tenantId: string,
  patchCols: Record<string, any>,
  hubMetaPatch: Record<string, any>,
  options?: { allowRevertDelivered?: boolean }
): Promise<{ statusUpdated: boolean; usedConstraintFallback: boolean }> {
  const { data: existing } = await supabaseAdmin
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  const existingCust = (existing?.customer && typeof existing.customer === "object") ? existing.customer : {};
  const existingHubMeta =
    existingCust._deliveryHub && typeof existingCust._deliveryHub === "object"
      ? existingCust._deliveryHub
      : {};

  // Proteção de coerência: se o pedido já foi entregue, impede que atualização tardia de rota/polling o reverta para dispatched/in_route
  const alreadyDelivered = !options?.allowRevertDelivered && isDbOrderAlreadyDelivered(existing);
  const safePatchCols: Record<string, any> = { ...patchCols };
  const safeHubMetaPatch: Record<string, any> = { ...hubMetaPatch };

  if (alreadyDelivered) {
    const incomingStatus = String(safePatchCols.status || "").toLowerCase().trim();
    if (incomingStatus && incomingStatus !== "delivered" && incomingStatus !== "cancelled") {
      delete safePatchCols.status;
    }
    const incomingDeliveryStatus = String(
      safePatchCols.delivery_status || safeHubMetaPatch.deliveryStatus || ""
    )
      .toLowerCase()
      .trim();
    if (incomingDeliveryStatus && incomingDeliveryStatus !== "delivered") {
      delete safePatchCols.delivery_status;
      delete safeHubMetaPatch.deliveryStatus;
    }
    if (safePatchCols.entrega_finalizada === false) {
      delete safePatchCols.entrega_finalizada;
    }
  }

  const nextCust = {
    ...existingCust,
    _deliveryHub: {
      ...existingHubMeta,
      ...safeHubMetaPatch,
    },
  };

  const fullPatch: Record<string, any> = { ...safePatchCols, customer: nextCust };
  const tryUpdate = async (payload: Record<string, any>) =>
    supabaseAdmin
      .from("orders")
      .update(payload)
      .eq("id", orderId)
      .eq("tenant_id", tenantId);

  let currentPayload = { ...fullPatch };
  let usedConstraintFallback = false;

  for (let attempt = 0; attempt < 4; attempt++) {
    const { error } = await tryUpdate(currentPayload);
    if (!error) {
      return {
        statusUpdated: "status" in currentPayload && Boolean(currentPayload.status),
        usedConstraintFallback,
      };
    }

    if (isStatusCheckConstraintError(error) && "status" in currentPayload) {
      console.warn(
        `[DeliveryHub] CHECK constraint em public.orders.status rejeitou '${currentPayload.status}' no pedido ${orderId}. Aplicando fallback seguro com delivery_status/delivered_at/entrega_finalizada.`
      );
      usedConstraintFallback = true;
      delete currentPayload.status;
      continue;
    }

    if (isMissingTableOrColError(error)) {
      const errMsg = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`.toLowerCase();
      const optionalCols = [
        "delivered_at",
        "delivery_status",
        "entrega_finalizada",
        "ready_for_pickup_at",
        "assigned_route_id",
        "assigned_courier_id",
        "assigned_courier_name",
        "delivery_failure_reason",
        "delivery_lat",
        "delivery_lng",
      ];
      let removedSpecific = false;
      for (const col of optionalCols) {
        if (col in currentPayload && errMsg.includes(col)) {
          delete currentPayload[col];
          removedSpecific = true;
        }
      }
      if (!removedSpecific) {
        currentPayload = stripOrderHubCols(currentPayload);
        delete currentPayload.delivery_lat;
        delete currentPayload.delivery_lng;
        if (attempt >= 2) {
          delete currentPayload.entrega_finalizada;
        }
      }
      continue;
    }

    throw error;
  }

  // Último fallback garantido: persiste ao menos customer._deliveryHub
  const { error: finalErr } = await tryUpdate({ customer: nextCust });
  if (finalErr) throw finalErr;
  return { statusUpdated: false, usedConstraintFallback };
}

async function persistBranchCoordsSafe(
  supabaseAdmin: SupabaseClient,
  branch: any,
  coords: { lat: number; lng: number }
): Promise<void> {
  if (!branch?.id || !Number.isFinite(coords?.lat) || !Number.isFinite(coords?.lng)) return;
  try {
    const existingBanners =
      branch.smart_banners && typeof branch.smart_banners === "object" ? branch.smart_banners : {};
    const nextBanners = {
      ...existingBanners,
      _deliveryHub: {
        ...(existingBanners._deliveryHub && typeof existingBanners._deliveryHub === "object"
          ? existingBanners._deliveryHub
          : {}),
        latitude: coords.lat,
        longitude: coords.lng,
      },
    };
    const { error } = await supabaseAdmin
      .from("tenants")
      .update({
        latitude: coords.lat,
        longitude: coords.lng,
        smart_banners: nextBanners,
      })
      .eq("id", branch.id);
    if (error && isMissingTableOrColError(error)) {
      await supabaseAdmin
        .from("tenants")
        .update({ smart_banners: nextBanners })
        .eq("id", branch.id);
    }
    invalidateDeliveryNetworkCache();
  } catch (_) {}
}

async function persistOrderCoordsSafe(
  supabaseAdmin: SupabaseClient,
  order: any,
  coords: { lat: number; lng: number }
): Promise<void> {
  if (!order?.id || !order?.tenant_id || !Number.isFinite(coords?.lat) || !Number.isFinite(coords?.lng)) return;
  try {
    await safeUpdateOrderHubRow(
      supabaseAdmin,
      String(order.id),
      String(order.tenant_id),
      { delivery_lat: coords.lat, delivery_lng: coords.lng },
      { lat: coords.lat, lng: coords.lng }
    );
  } catch (_) {}
}

function getOrderStoredCoords(order: any, stop?: any): { lat: number; lng: number } | null {
  const stopLat = Number(stop?.lat);
  const stopLng = Number(stop?.lng);
  if (stop?.lat !== null && stop?.lat !== undefined && stop?.lng !== null && stop?.lng !== undefined && Number.isFinite(stopLat) && Number.isFinite(stopLng) && (stopLat !== 0 || stopLng !== 0)) {
    return { lat: stopLat, lng: stopLng };
  }
  const dLat = Number(order?.delivery_lat);
  const dLng = Number(order?.delivery_lng);
  if (order?.delivery_lat !== null && order?.delivery_lat !== undefined && order?.delivery_lng !== null && order?.delivery_lng !== undefined && Number.isFinite(dLat) && Number.isFinite(dLng) && (dLat !== 0 || dLng !== 0)) {
    return { lat: dLat, lng: dLng };
  }
  const metaLat = Number(order?.customer?._deliveryHub?.lat);
  const metaLng = Number(order?.customer?._deliveryHub?.lng);
  if (
    order?.customer?._deliveryHub?.lat !== null &&
    order?.customer?._deliveryHub?.lat !== undefined &&
    order?.customer?._deliveryHub?.lng !== null &&
    order?.customer?._deliveryHub?.lng !== undefined &&
    Number.isFinite(metaLat) &&
    Number.isFinite(metaLng) &&
    (metaLat !== 0 || metaLng !== 0)
  ) {
    return { lat: metaLat, lng: metaLng };
  }
  return extractCoordsFromLocationUrl(order?.customer?.locationUrl);
}

function formatDistanceLabelBr(distanceKm: number): string {
  if (!Number.isFinite(distanceKm)) return "—";
  if (distanceKm < 1) {
    const meters = Math.max(10, Math.round((distanceKm * 1000) / 10) * 10);
    return `${meters} m`;
  }
  return `${distanceKm.toFixed(1).replace(".", ",")} km`;
}

async function fetchCourierLocationsForNetwork(
  supabaseAdmin: SupabaseClient,
  branchIds: string[],
  _networkKey?: string
): Promise<any[]> {
  const cleanBranchIds = Array.from(new Set(branchIds.map((id) => String(id || "").trim()).filter(Boolean)));
  if (cleanBranchIds.length === 0) return [];
  const branchIdSet = new Set(cleanBranchIds);

  const byId = new Map<string, any>();
  const setIfFresher = (row: any) => {
    if (!row?.courier_user_id) return;
    if (!row.tenant_id || !branchIdSet.has(String(row.tenant_id))) return;
    const key = String(row.courier_user_id);
    const prev = byId.get(key);
    if (!prev) {
      byId.set(key, row);
      return;
    }
    const prevMs = new Date(prev.last_ping_at || prev.updated_at || 0).getTime() || 0;
    const nextMs = new Date(row.last_ping_at || row.updated_at || 0).getTime() || 0;
    if (nextMs >= prevMs) {
      byId.set(key, row);
    }
  };

  for (const row of courierLocationsFallbackMap.values()) {
    setIfFresher(row);
  }

  try {
    let { data, error } = await supabaseAdmin
      .from("courier_locations")
      .select(resolvedCourierLocationsSelect)
      .in("tenant_id", cleanBranchIds);

    if (error && resolvedCourierLocationsSelect !== "*" && isMissingTableOrColError(error)) {
      resolvedCourierLocationsSelect = "*";
      const retry = await supabaseAdmin
        .from("courier_locations")
        .select("*")
        .in("tenant_id", cleanBranchIds);
      data = retry.data;
      error = retry.error;
    }

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        setIfFresher(row);
      }
    }
  } catch (_) {}

  return Array.from(byId.values());
}

function pickFreshestCourierLocation(locationsRows: any[], candidateIds: Iterable<string>): any | null {
  const candidateSet = new Set(Array.from(candidateIds).map((id) => String(id || "").trim()).filter(Boolean));
  if (candidateSet.size === 0) return null;

  let best: any = null;
  let bestMs = -1;

  for (const row of locationsRows || []) {
    const cid = String(row?.courier_user_id || "").trim();
    if (!cid || !candidateSet.has(cid)) continue;
    const pingMs = new Date(row.last_ping_at || row.updated_at || 0).getTime();
    const scoreMs = Number.isFinite(pingMs) ? pingMs : 0;
    if (!best || scoreMs >= bestMs) {
      best = row;
      bestMs = scoreMs;
    }
  }

  return best;
}

async function syncCourierLocationStatus(
  supabaseAdmin: SupabaseClient,
  candidateIds: string[],
  branchIds: string[],
  networkKey: string
): Promise<void> {
  const cleanIds = Array.from(new Set(candidateIds.map((x) => String(x || "").trim()).filter(Boolean)));
  if (cleanIds.length === 0 || branchIds.length === 0) return;

  try {
    const { data: activeRoutes } = await supabaseAdmin
      .from("delivery_routes")
      .select("id, status, courier_user_id, created_at")
      .in("origin_tenant_id", branchIds)
      .in("courier_user_id", cleanIds)
      .in("status", ["IN_PROGRESS", "PLANNED"])
      .order("created_at", { ascending: false });

    const inProgress = (activeRoutes || []).find((r: any) => r.status === "IN_PROGRESS");
    const planned = (activeRoutes || []).find((r: any) => r.status === "PLANNED");
    const chosenRoute = inProgress || planned || null;

    // Atualiza fallback em memória
    for (const id of cleanIds) {
      const fb = courierLocationsFallbackMap.get(id);
      if (fb) {
        const nextStatus = !fb.is_online
          ? "OFFLINE"
          : inProgress
          ? "IN_ROUTE"
          : planned
          ? "PLANNED_ROUTE"
          : "AVAILABLE";
        courierLocationsFallbackMap.set(id, {
          ...fb,
          availability_status: nextStatus,
          active_route_id: chosenRoute?.id || null,
          updated_at: new Date().toISOString(),
        });
      }
    }

    const { data: existingRows, error: selErr } = await supabaseAdmin
      .from("courier_locations")
      .select("*")
      .in("courier_user_id", cleanIds);

    if (selErr) return;

    for (const row of existingRows || []) {
      const nextStatus = !row.is_online
        ? "OFFLINE"
        : inProgress
        ? "IN_ROUTE"
        : planned
        ? "PLANNED_ROUTE"
        : "AVAILABLE";
      await supabaseAdmin
        .from("courier_locations")
        .update({
          availability_status: nextStatus,
          active_route_id: chosenRoute?.id || null,
          updated_at: new Date().toISOString(),
        })
        .eq("courier_user_id", row.courier_user_id);
    }
  } catch (_) {}
}

interface AuthContext {
  user: any;
  role: string;
  isSuperAdmin: boolean;
  isDeliveryManager: boolean;
  isCourier: boolean;
  isManagerOrAdmin: boolean;
  tenantUserRows: any[];
  allowedBranchIds: string[] | null;
  requestedTenant: any;
  networkKey: string;
  authorizedBranches: any[];
  allNetworkBranches: any[];
}

async function authenticateDeliveryHubRequest(
  supabaseAdmin: SupabaseClient,
  req: Request,
  rawTenantId?: string
): Promise<
  | { ok: true; ctx: AuthContext; perf: { authMs: number; networkMs: number } }
  | { ok: false; status: number; error: string; code?: string }
> {
  const authStartMs = Date.now();
  const authHeader = String(req.headers.authorization || "").trim();
  let token = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (token.toLowerCase().startsWith("bearer ")) {
    token = token.slice(7).trim();
  }

  if (!token || token === "undefined" || token === "null") {
    return { ok: false, status: 401, error: "Sessão expirada ou não autenticada." };
  }

  const tokenHash = hashAuthToken(token);
  const cachedAuth = authTokenUserCache.get(tokenHash);
  let user: any = null;
  if (cachedAuth && cachedAuth.expiresAt > Date.now()) {
    user = cachedAuth.user;
  } else {
    const { data: authData, error: authErr } = await supabaseAdmin.auth.getUser(token);
    user = authData?.user || null;
    if (authErr || !user) {
      console.warn(
        "[DeliveryHub Auth 401]:",
        authErr?.message || "Usuário não encontrado para o token",
        "| path:",
        req.path
      );
      return { ok: false, status: 401, error: "Token de sessão inválido ou expirado." };
    }
    if (authTokenUserCache.size > 200) {
      authTokenUserCache.clear();
    }
    authTokenUserCache.set(tokenHash, { user, expiresAt: Date.now() + AUTH_TOKEN_CACHE_TTL_MS });
  }

  const userEmail = String(user.email || "").toLowerCase().trim();
  let resolvedRole = String(
    user.user_metadata?.role || user.app_metadata?.role || ""
  )
    .toLowerCase()
    .trim();
  const isSuperAdmin = SUPER_ADMIN_EMAILS.has(userEmail) || resolvedRole === "super_admin";

  const knownRequestedId = String(
    rawTenantId ||
      req.query?.tenantId ||
      req.body?.tenantId ||
      req.headers["x-tenant-id"] ||
      user.user_metadata?.tenant_id ||
      user.user_metadata?.store_id ||
      ""
  )
    .trim()
    .replace(/^store_/, "");

  const fetchUserTenantRows = async (): Promise<any[]> => {
    try {
      const orFilters: string[] = [`supabase_user_id.eq.${user.id}`, `id.eq.${user.id}`];
      if (userEmail) orFilters.push(`email.ilike.${userEmail}`);
      let { data: tuRows, error: tuErr } = await supabaseAdmin
        .from("tenant_users")
        .select(resolvedTenantUsersSelect)
        .or(orFilters.join(","));
      if (tuErr && resolvedTenantUsersSelect !== "*" && isMissingTableOrColError(tuErr)) {
        resolvedTenantUsersSelect = "*";
        const retry = await supabaseAdmin
          .from("tenant_users")
          .select("*")
          .or(orFilters.join(","));
        tuRows = retry.data;
      }
      if (Array.isArray(tuRows)) {
        return tuRows.filter((r: any) => r.is_active !== false);
      }
    } catch (_) {}
    return [];
  };

  // Executa tenant_users e resolução da rede Matriz/Filiais EM PARALELO quando tenantId já veio no request
  const networkStartMs = Date.now();
  let userTenantRows: any[] = [];
  let networkResult: { currentTenant: any | null; branches: any[]; networkKey: string } | null = null;

  if (knownRequestedId) {
    const [tuRows, netRes] = await Promise.all([
      fetchUserTenantRows(),
      resolveDeliveryNetworkTenants(supabaseAdmin, knownRequestedId),
    ]);
    userTenantRows = tuRows;
    networkResult = netRes;
  } else {
    userTenantRows = await fetchUserTenantRows();
  }

  const authMs = Math.max(0, Date.now() - authStartMs);

  const requestedId =
    knownRequestedId || String(userTenantRows[0]?.tenant_id || "").trim().replace(/^store_/, "");

  if (!requestedId) {
    return { ok: false, status: 400, error: "Identificador da loja (tenantId) é obrigatório." };
  }

  if (!networkResult) {
    networkResult = await resolveDeliveryNetworkTenants(supabaseAdmin, requestedId);
  }
  const networkMs = Math.max(0, Date.now() - networkStartMs);

  const requestedTenant = networkResult.currentTenant;
  if (!requestedTenant) {
    return { ok: false, status: 404, error: "Loja não encontrada." };
  }

  const matchedTu =
    userTenantRows.find(
      (r: any) =>
        String(r.tenant_id || "").trim() === requestedTenant.id ||
        String(r.tenant_id || "").trim() === requestedTenant.slug
    ) || userTenantRows[0];

  if (matchedTu?.role) {
    resolvedRole = String(matchedTu.role).toLowerCase().trim();
  }
  if (!resolvedRole && requestedTenant.admin_email && requestedTenant.admin_email.toLowerCase().trim() === userEmail) {
    resolvedRole = "owner";
  }

  const { branches: resolvedBranches, networkKey } = networkResult;

  if (resolvedBranches.length === 0) {
    return {
      ok: false,
      status: 403,
      code: "DELIVERY_HUB_DISABLED",
      error: "O módulo Gestor de Entregas Multi-Filial não está ativado para esta loja.",
    };
  }

  const allNetworkBranches = resolvedBranches;
  const poolBranches = resolvedBranches;

  const isDeliveryManager = !isSuperAdmin && DELIVERY_MANAGER_ROLES.has(resolvedRole);
  const isCourier = !isSuperAdmin && COURIER_ROLES.has(resolvedRole);
  const isManagerOrAdmin = isSuperAdmin || MANAGER_ADMIN_ROLES.has(resolvedRole);
  const canMarkReady = isManagerOrAdmin || isDeliveryManager || ORDER_READY_ALLOWED_ROLES.has(resolvedRole);

  if (!canMarkReady && !isCourier) {
    return { ok: false, status: 403, error: "Perfil sem permissão para acessar o Gestor de Entregas." };
  }

  // Valida vínculo com a loja ou rede (nunca permite acesso cruzado de outra empresa)
  if (!isSuperAdmin) {
    const branchIdSet = new Set(allNetworkBranches.map((b: any) => String(b.id)));
    const metaTenantId = String(user.user_metadata?.tenant_id || user.user_metadata?.store_id || "").trim();
    const belongsToNetwork =
      branchIdSet.has(user.id) ||
      (metaTenantId && branchIdSet.has(metaTenantId)) ||
      userTenantRows.some((r: any) => branchIdSet.has(String(r.tenant_id || ""))) ||
      allNetworkBranches.some((b: any) => b.admin_email && b.admin_email.toLowerCase().trim() === userEmail);

    if (!belongsToNetwork) {
      return { ok: false, status: 403, error: "Usuário não pertence a esta rede ou filial." };
    }
  }

  const poolBranchIdSet = new Set(poolBranches.map((b: any) => String(b.id)));
  const rawAllowed =
    matchedTu?.allowed_branch_ids ??
    user.user_metadata?.allowed_branch_ids ??
    null;
  const intersectedAllowed = Array.isArray(rawAllowed)
    ? rawAllowed.map((id: any) => String(id).trim()).filter((id: string) => poolBranchIdSet.has(id))
    : [];
  const allowedBranchIds = intersectedAllowed.length > 0 ? intersectedAllowed : null;

  let authorizedBranches = poolBranches;
  if (isDeliveryManager && allowedBranchIds && allowedBranchIds.length > 0) {
    const allowedSet = new Set(allowedBranchIds);
    const filtered = poolBranches.filter((b: any) => allowedSet.has(String(b.id)));
    if (filtered.length > 0) authorizedBranches = filtered;
  }

  return {
    ok: true,
    perf: { authMs, networkMs },
    ctx: {
      user,
      role: resolvedRole || (isSuperAdmin ? "super_admin" : "operador"),
      isSuperAdmin,
      isDeliveryManager,
      isCourier,
      isManagerOrAdmin,
      tenantUserRows: userTenantRows,
      allowedBranchIds,
      requestedTenant,
      networkKey,
      authorizedBranches,
      allNetworkBranches,
    },
  };
}

function serializeBranch(b: any) {
  const coords = getTenantCoords(b);
  return {
    id: b.id,
    slug: b.slug,
    name: b.name || "Filial",
    primaryColor: b.primary_color || "#059669",
    fullAddress: formatTenantFullAddress(b),
    street: b.street || "",
    address_number: b.address_number || "",
    neighborhood: b.neighborhood || "",
    city: b.city || "",
    state: b.state || "",
    cep: b.cep || "",
    whatsapp: b.whatsapp || "",
    latitude: coords?.lat ?? null,
    longitude: coords?.lng ?? null,
    deliverySlaMinutes: getTenantDeliverySlaMinutes(b),
    deliveryHubEnabled: isTenantDeliveryHubEnabled(b),
    deliveryNetworkId: getTenantDeliveryNetworkId(b),
    isNetworkMaster: Boolean(b.is_network_master),
  };
}

async function fetchCouriersForNetwork(
  supabaseAdmin: SupabaseClient,
  branchIds: string[],
  options?: { skipActiveCounts?: boolean; preloadedActiveRoutes?: any[]; preloadedActiveStops?: any[] }
) {
  if (branchIds.length === 0) return [];

  // Projeção enxuta em tenant_users — ZERO auth.admin.getUserById em loop na leitura!
  let { data: rows, error: tuErr } = await supabaseAdmin
    .from("tenant_users")
    .select(resolvedTenantUsersSelect)
    .in("tenant_id", branchIds)
    .neq("is_active", false);

  if (tuErr && resolvedTenantUsersSelect !== "*" && isMissingTableOrColError(tuErr)) {
    resolvedTenantUsersSelect = "*";
    const retry = await supabaseAdmin
      .from("tenant_users")
      .select("*")
      .in("tenant_id", branchIds)
      .neq("is_active", false);
    rows = retry.data;
  }

  const courierRows = (rows || []).filter(
    (u: any) => String(u?.role || "").toLowerCase().trim() === "courier"
  );

  const couriers = courierRows.map((u: any) => ({
    id: String(u.id),
    supabase_user_id: u.supabase_user_id || null,
    supabaseUserId: u.supabase_user_id || null,
    name: u.name || u.email || "Motoboy",
    email: u.email || "",
    phone: u.phone || "",
    vehicleInfo: u.vehicle_info || "",
    defaultDeliveryFee: Number(u.default_delivery_fee) || 0,
    tenantId: String(u.tenant_id),
    isActive: u.is_active !== false,
    activeRoutesCount: 0,
    activeStopsCount: 0,
  }));

  if (options?.skipActiveCounts) {
    return couriers;
  }

  // Contabiliza entregas ativas em rotas PLANNED ou IN_PROGRESS (reaproveitando pré-carregados quando fornecidos)
  try {
    let activeRoutes = options?.preloadedActiveRoutes;
    if (!activeRoutes) {
      const { data } = await supabaseAdmin
        .from("delivery_routes")
        .select("id, courier_user_id, status")
        .in("origin_tenant_id", branchIds)
        .in("status", ["PLANNED", "IN_PROGRESS"]);
      activeRoutes = data || [];
    }

    if (Array.isArray(activeRoutes) && activeRoutes.length > 0) {
      let activeStops = options?.preloadedActiveStops;
      if (!activeStops) {
        const routeIds = activeRoutes.map((r: any) => r.id);
        const { data } = await supabaseAdmin
          .from("delivery_route_stops")
          .select("route_id, status")
          .in("route_id", routeIds)
          .in("status", ["PENDING", "PICKED_UP"]);
        activeStops = data || [];
      }

      const stopCountByRoute = new Map<string, number>();
      for (const s of activeStops || []) {
        if (s.status === "PENDING" || s.status === "PICKED_UP") {
          stopCountByRoute.set(s.route_id, (stopCountByRoute.get(s.route_id) || 0) + 1);
        }
      }

      for (const r of activeRoutes) {
        const matched = couriers.find(
          (c) => c.id === r.courier_user_id || (c.supabase_user_id && c.supabase_user_id === r.courier_user_id)
        );
        if (matched) {
          matched.activeRoutesCount += 1;
          matched.activeStopsCount += stopCountByRoute.get(r.id) || 0;
        }
      }
    }
  } catch (_) {}

  return couriers;
}

const SP_TIMEZONE = "America/Sao_Paulo";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function getSaoPauloDateKey(value?: string | Date | null): string {
  const d = value ? new Date(value) : new Date();
  if (!Number.isFinite(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: SP_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().split("T")[0];
  }
}

function getSaoPauloDayBoundsIso(
  fromDateStr: string,
  toDateStr?: string
): { startIso: string; endIso: string } | null {
  const start = ISO_DATE_RE.test(fromDateStr) ? fromDateStr : "";
  const end = toDateStr && ISO_DATE_RE.test(toDateStr) ? toDateStr : start;
  if (!start || !end) return null;
  const startMs = new Date(`${start}T00:00:00.000-03:00`).getTime();
  const endMs = new Date(`${end}T23:59:59.999-03:00`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) return null;
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

async function enrichRoutesWithStopsAndOrders(
  supabaseAdmin: SupabaseClient,
  routes: any[],
  branchMap: Map<string, any>,
  preloaded?: { stops?: any[]; orderMap?: Map<string, any> }
) {
  if (!Array.isArray(routes) || routes.length === 0) return [];
  const routeIds = routes.map((r) => r.id);
  const routeIdSet = new Set(routeIds);

  let stops: any[] = [];
  if (preloaded?.stops) {
    stops = preloaded.stops
      .filter((s: any) => routeIdSet.has(s.route_id))
      .sort((a: any, b: any) => (Number(a.stop_order) || 0) - (Number(b.stop_order) || 0));
  } else {
    const { data: fetchedStops } = await supabaseAdmin
      .from("delivery_route_stops")
      .select("*")
      .in("route_id", routeIds)
      .order("stop_order", { ascending: true });
    stops = fetchedStops || [];
  }

  const orderMap = new Map<string, any>(preloaded?.orderMap || []);
  const missingOrderIds: string[] = [];
  const missingTenantIds = new Set<string>();
  for (const s of stops) {
    const oid = String(s.order_id || "");
    const tid = String(s.tenant_id || "");
    if (!oid) continue;
    if (!orderMap.has(`${tid}::${oid}`) && !orderMap.has(oid)) {
      missingOrderIds.push(oid);
      if (tid) missingTenantIds.add(tid);
    }
  }

  if (missingOrderIds.length > 0 && missingTenantIds.size > 0) {
    const uniqueMissingOrders = Array.from(new Set(missingOrderIds));
    const orderRows = await fetchLeanOrdersByIds(
      supabaseAdmin,
      Array.from(missingTenantIds),
      uniqueMissingOrders
    );
    for (const o of orderRows) {
      orderMap.set(`${o.tenant_id}::${o.id}`, o);
      if (!orderMap.has(String(o.id))) orderMap.set(String(o.id), o);
    }
  }

  const stopsByRoute = new Map<string, any[]>();
  for (const s of stops) {
    const ord = orderMap.get(`${s.tenant_id}::${s.order_id}`) || orderMap.get(String(s.order_id)) || null;
    const br = branchMap.get(String(s.tenant_id));
    const orderCode = `#${String(s.order_id || "").slice(-6).toUpperCase()}`;
    const neighborhood = String(ord?.customer?.neighborhood || ord?.customer?.bairro || "").trim();
    const enrichedStop = {
      ...s,
      order_code: orderCode,
      neighborhood,
      branchName: br?.name || "Filial",
      branchColor: br?.primary_color || "#059669",
      requiresPrescription: isOrderControlledOrPrescription(ord),
      order: ord
        ? (() => {
            const stopPix = getOrderPixPaymentState(ord);
            const stopCust = stopPix.isPix
              ? { ...(ord.customer || {}), pixPaymentMode: stopPix.mode }
              : ord.customer || {};
            return {
              id: ord.id,
              tenantId: ord.tenant_id,
              customer: stopCust,
              pixPaymentMode: stopPix.mode || undefined,
              pix_payment_mode: stopPix.mode || undefined,
              items: [],
              total: Number(ord.total) || 0,
              date: ord.date || ord.created_at,
              status: ord.status || "pending",
              observation: ord.observation || "",
              receiptFile: "",
              deliveryMode: ord.delivery_mode || "delivery",
              appliedCoupon: undefined,
              couponDiscount: 0,
              readyForPickupAt: ord.ready_for_pickup_at || ord.customer?._deliveryHub?.readyForPickupAt || undefined,
              deliveredAt: s.delivered_at || ord.delivered_at || ord.customer?._deliveryHub?.deliveredAt || undefined,
              deliveryFailureReason: ord.delivery_failure_reason || ord.customer?._deliveryHub?.deliveryFailureReason || undefined,
            };
          })()
        : null,
    };
    const arr = stopsByRoute.get(s.route_id) || [];
    arr.push(enrichedStop);
    stopsByRoute.set(s.route_id, arr);
  }

  return routes.map((r) => {
    const originBr = branchMap.get(String(r.origin_tenant_id));
    return {
      ...r,
      estimated_duration_minutes: r.estimated_duration_min ?? null,
      originBranchName: originBr?.name || "Filial Origem",
      originBranchAddress: originBr ? formatTenantFullAddress(originBr) : "",
      stops: stopsByRoute.get(r.id) || [],
    };
  });
}

function isOrderMatchesCourier(route: any, ctx: AuthContext): boolean {
  if (!ctx.isCourier) return true;
  const candidateIds = new Set<string>([
    ctx.user.id,
    ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean),
  ]);
  return Boolean(route?.courier_user_id && candidateIds.has(String(route.courier_user_id)));
}

export type CourierWhatsappNotifyReason =
  | "missing_phone"
  | "whatsapp_disconnected"
  | "send_failed"
  | "already_assigned";

export interface CourierWhatsappNotificationResult {
  sent: boolean;
  reason?: CourierWhatsappNotifyReason;
  courierName?: string;
  messageText?: string;
  cleanCourierWa?: string;
}

export interface NotifyCourierAssignedParams {
  storeId: string;
  storeName?: string;
  originStoreId?: string;
  courierId: string;
  orders: any[];
  notes?: string | null;
  googleMapsUrl?: string | null;
  authorizedBranchIds?: string[];
}

let moduleSupabaseAdminRef: SupabaseClient | null = null;

function formatCourierPaymentInfo(order: any): {
  paymentMethod: string;
  totalFormatted: string;
  paymentSuffix: string;
} {
  const cust = order?.customer || {};
  const rawPaymentMethod =
    String(cust.paymentMethod || order?.payment_method || "Pix").trim() || "Pix";
  const totalNum = Number(order?.total) || 0;
  const totalFormatted = totalNum.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const pixState = getOrderPixPaymentState(order);
  if (pixState.isPix) {
    if (pixState.isOnDelivery) {
      return {
        paymentMethod: "Pix na entrega",
        totalFormatted,
        paymentSuffix: " *(COBRAR PIX NA ENTREGA)*",
      };
    }
    return {
      paymentMethod: "Pix",
      totalFormatted,
      paymentSuffix: " *(JÁ PAGO — não cobrar)*",
    };
  }

  const normMethod = rawPaymentMethod
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const isCardOnDelivery =
    normMethod.includes("cart") ||
    normMethod.includes("cred") ||
    normMethod.includes("deb") ||
    normMethod.includes("maquin");
  const isCash = normMethod.includes("dinheiro") || normMethod.includes("especie");
  const isMercadoPago = normMethod.includes("mercado");

  let paymentSuffix = "";
  if (isCardOnDelivery) {
    paymentSuffix = " *(levar maquininha)*";
  } else if (isCash && cust.changeFor) {
    paymentSuffix = ` (Troco p/ ${String(cust.changeFor).trim()})`;
  } else if (isMercadoPago) {
    paymentSuffix = " *(JÁ PAGO — não cobrar)*";
  } else if (cust.changeFor) {
    paymentSuffix = ` (Troco p/ ${String(cust.changeFor).trim()})`;
  }

  return { paymentMethod: rawPaymentMethod, totalFormatted, paymentSuffix };
}

function buildCourierAssignmentWhatsappMessage(params: {
  storeName: string;
  orders: any[];
  notes?: string | null;
  googleMapsUrl?: string | null;
}): string {
  const cleanStoreName = String(params.storeName || "Farmácia").trim() || "Farmácia";
  const orderList = Array.isArray(params.orders) ? params.orders.filter(Boolean) : [];
  const routeNotes = String(params.notes || "").trim();
  const mapsUrl = String(params.googleMapsUrl || "").trim();

  if (orderList.length === 1) {
    const ord = orderList[0];
    const cust = ord?.customer || {};
    const orderCode = String(ord?.id || ord?.order_id || "").trim().replace(/^#/, "");
    const customerName = String(cust.name || "Cliente").trim() || "Cliente";
    const fullAddr = formatOrderAddress(ord) || String(cust.address || "Ver no painel").trim();
    const { paymentMethod, totalFormatted, paymentSuffix } = formatCourierPaymentInfo(ord);
    const needsPrescription =
      Boolean(ord?.requiresPrescription) || isOrderControlledOrPrescription(ord);
    const orderObs = String(ord?.observation || cust.observation || cust.notes || "").trim();
    const combinedObs = [orderObs, routeNotes].filter(Boolean).join(" | ");

    const lines: string[] = [
      `🛵 *NOVA ENTREGA — ${cleanStoreName}*`,
      ``,
      `📦 *Pedido:* #${orderCode}${needsPrescription ? " ⚠️ *RECOLHER RECEITA*" : ""}`,
      `👤 *Cliente:* ${customerName}`,
      `📍 *Endereço:* ${fullAddr}`,
      `💳 *Pagamento:* ${paymentMethod} — R$ ${totalFormatted}${paymentSuffix}`,
    ];

    if (combinedObs) {
      lines.push(`📝 *Observação:* ${combinedObs}`);
    }
    if (mapsUrl) {
      lines.push(`🗺️ *Mapa:* ${mapsUrl}`);
    }
    lines.push(``, `🏪 *Retirar pedido no balcão da ${cleanStoreName}.*`);
    return lines.join("\n");
  }

  const lines: string[] = [
    `🛵 *NOVA ROTA (${orderList.length} entregas) — ${cleanStoreName}*`,
    ``,
  ];

  orderList.forEach((ord, idx) => {
    const cust = ord?.customer || {};
    const orderCode = String(ord?.id || ord?.order_id || "").trim().replace(/^#/, "");
    const streetNum = [cust.address, cust.addressNumber]
      .map((x) => String(x || "").trim())
      .filter(Boolean)
      .join(", ");
    const neighborhood = String(cust.neighborhood || "").trim();
    const compactLocation =
      [neighborhood, streetNum].filter(Boolean).join(" · ") ||
      formatOrderAddress(ord) ||
      "Ver endereço no painel";
    const { paymentMethod, totalFormatted, paymentSuffix } = formatCourierPaymentInfo(ord);
    const needsPrescription =
      Boolean(ord?.requiresPrescription) || isOrderControlledOrPrescription(ord);
    const orderObs = String(ord?.observation || cust.observation || "").trim();

    lines.push(
      `${idx + 1}. *#${orderCode}* — ${compactLocation} — ${paymentMethod} — R$ ${totalFormatted}${paymentSuffix}${
        needsPrescription ? " ⚠️ *RECOLHER RECEITA*" : ""
      }${orderObs ? ` | Obs: ${orderObs}` : ""}`
    );
  });

  if (routeNotes) {
    lines.push(``, `📝 *Observação:* ${routeNotes}`);
  }
  if (mapsUrl) {
    lines.push(``, `🗺️ *Abrir Rota no Maps:* ${mapsUrl}`);
  }
  lines.push(``, `🏪 *Retirar entregas no balcão da ${cleanStoreName}.*`);
  return lines.join("\n");
}

export async function notifyCourierAssignedViaWhatsApp(
  paramsOrClient: NotifyCourierAssignedParams | SupabaseClient,
  maybeParams?: NotifyCourierAssignedParams
): Promise<CourierWhatsappNotificationResult> {
  const supabaseAdmin: SupabaseClient | null =
    maybeParams && paramsOrClient && typeof (paramsOrClient as any).from === "function"
      ? (paramsOrClient as SupabaseClient)
      : moduleSupabaseAdminRef;
  const params: NotifyCourierAssignedParams =
    maybeParams || (paramsOrClient as NotifyCourierAssignedParams);

  const storeId = String(params?.storeId || "").trim();
  const originStoreId = String(params?.originStoreId || storeId).trim();
  const courierId = String(params?.courierId || "").trim();
  const orders = Array.isArray(params?.orders) ? params.orders.filter(Boolean) : [];
  const orderIdLog = orders.map((o) => String(o?.id || o?.order_id || "")).filter(Boolean).join(",");

  if (!supabaseAdmin || !storeId || !courierId || orders.length === 0) {
    return { sent: false, reason: "send_failed" };
  }

  try {
    // 1. Resolve multi-tenant scope and real storeName from tenants
    let allowedBranchIds = Array.isArray(params.authorizedBranchIds)
      ? params.authorizedBranchIds.map((id) => String(id).trim()).filter(Boolean)
      : [];

    let resolvedStoreName = String(params.storeName || "").trim();
    if (!resolvedStoreName || allowedBranchIds.length === 0) {
      const net = await resolveDeliveryNetworkTenants(supabaseAdmin, storeId);
      if (!resolvedStoreName && net.currentTenant?.name) {
        resolvedStoreName = String(net.currentTenant.name).trim();
      }
      if (allowedBranchIds.length === 0) {
        allowedBranchIds =
          net.branches.length > 0
            ? net.branches.map((b: any) => String(b.id))
            : [storeId];
      }
    }

    if (!allowedBranchIds.includes(storeId)) {
      return { sent: false, reason: "send_failed" };
    }

    if (!resolvedStoreName) {
      const { data: tenantRow } = await supabaseAdmin
        .from("tenants")
        .select("id, name")
        .eq("id", storeId)
        .maybeSingle();
      resolvedStoreName = String(tenantRow?.name || "Farmácia").trim() || "Farmácia";
    }

    // 2. Fetch courier registration (name & phone) restricted to the authorized store/network
    const { data: courierRows } = await supabaseAdmin
      .from("tenant_users")
      .select("id, tenant_id, supabase_user_id, name, email, phone, role, is_active")
      .in("tenant_id", allowedBranchIds)
      .neq("is_active", false);

    const courierTu =
      (courierRows || []).find(
        (u: any) =>
          String(u.id) === courierId || String(u.supabase_user_id || "") === courierId
      ) || null;

    if (!courierTu) {
      return { sent: false, reason: "missing_phone" };
    }

    const courierName = String(courierTu.name || courierTu.email || "Motoboy").trim();
    let rawPhone = String(courierTu.phone || "").trim();

    if (!rawPhone && courierTu.supabase_user_id) {
      try {
        const { data: authU } = await supabaseAdmin.auth.admin.getUserById(
          String(courierTu.supabase_user_id)
        );
        rawPhone = String(authU?.user?.user_metadata?.phone || "").trim();
      } catch (_) {}
    }

    const messageText = buildCourierAssignmentWhatsappMessage({
      storeName: resolvedStoreName,
      orders,
      notes: params.notes,
      googleMapsUrl: params.googleMapsUrl,
    });

    // 3. Normalize phone to Brazilian Evolution API standard (DDI 55 + DDD + number)
    const cleanCourierWa = normalizeBrWaNumber(rawPhone);
    if (!cleanCourierWa || cleanCourierWa.length < 12) {
      return {
        sent: false,
        reason: "missing_phone",
        courierName,
        messageText,
        cleanCourierWa: "",
      };
    }

    // 4. Resolve connected Evolution API instance for the store (with fallback to originStoreId in same network)
    let inst = await evolutionApiService.resolveConnectedInstanceForSending({ storeId });
    if (
      (!inst?.instance_name || isExclusiveInstanceName(inst.instance_name)) &&
      originStoreId &&
      originStoreId !== storeId &&
      allowedBranchIds.includes(originStoreId)
    ) {
      inst = await evolutionApiService.resolveConnectedInstanceForSending({ storeId: originStoreId });
    }

    if (!inst?.instance_name || isExclusiveInstanceName(inst.instance_name)) {
      return {
        sent: false,
        reason: "whatsapp_disconnected",
        courierName,
        messageText,
        cleanCourierWa,
      };
    }

    // 5. Send message directly via Evolution API with short timeout & register as bot-sent to avoid polluting ChatCentral
    const sendPromise = evolutionApiService.sendTextMessage(
      inst.instance_name,
      cleanCourierWa,
      messageText,
      { linkPreview: false }
    );
    const timeoutPromise = new Promise<{ success: false; error: string }>((resolve) =>
      setTimeout(() => resolve({ success: false, error: "Evolution API timeout (6s)" }), 6000)
    );

    const sendRes: any = await Promise.race([sendPromise, timeoutPromise]);
    if (!sendRes?.success) {
      console.warn("[COURIER_WHATSAPP_NOTIFY]", {
        storeId,
        courierId,
        orderId: orderIdLog,
        error: sendRes?.error || "Falha ao enviar mensagem via Evolution API",
      });
      return {
        sent: false,
        reason: "send_failed",
        courierName,
        messageText,
        cleanCourierWa,
      };
    }

    const sentId = sendRes?.data?.key?.id || sendRes?.data?.id;
    if (sentId) {
      const cleanMsgId = String(sentId).trim();
      botSentMessageIds.add(cleanMsgId);
      registerBotSentMessage(cleanMsgId, undefined, cleanCourierWa);
    }

    return {
      sent: true,
      courierName,
      messageText,
      cleanCourierWa,
    };
  } catch (err: any) {
    console.warn("[COURIER_WHATSAPP_NOTIFY]", {
      storeId,
      courierId,
      orderId: orderIdLog,
      error: err?.message || String(err),
    });
    return {
      sent: false,
      reason: "send_failed",
    };
  }
}

export function registerDeliveryHubRoutes(app: Express, supabaseAdmin: SupabaseClient): void {
  moduleSupabaseAdminRef = supabaseAdmin;
  // 0. Unidades autorizadas na rede de entregas (usado pelo modal de Colaboradores e Torre de Entregas)
  app.get("/api/v1/delivery-hub/network-tenants", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        if ((auth as any).code === "DELIVERY_HUB_DISABLED") {
          return res.status(200).json({
            success: true,
            deliveryHubEnabled: false,
            isIndividualStore: true,
            networkKey: "",
            tenants: [],
          });
        }
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      const serialized = ctx.authorizedBranches.map(serializeBranch);
      return res.json({
        success: true,
        deliveryHubEnabled: true,
        activeTenantId: ctx.requestedTenant.id,
        activeTenantName: ctx.requestedTenant.name || "Loja",
        networkKey: ctx.networkKey,
        isIndividualStore: serialized.length <= 1,
        tenants: serialized,
      });
    } catch (err: any) {
      console.error("[DeliveryHub NetworkTenants Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao resolver unidades da rede." });
    }
  });

  // 1. Bootstrap (branches autorizadas + motoboys + permissões)
  app.get("/api/v1/delivery-hub/bootstrap", async (req: Request, res: Response) => {
    const reqStartMs = Date.now();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({
          success: false,
          code: (auth as any).code,
          error: auth.error,
        });
      }
      const { ctx, perf: authPerf } = auth;
      const queriesStartMs = Date.now();
      const branches = ctx.authorizedBranches.map(serializeBranch);
      const branchIds = branches.map((b) => b.id);
      const couriers = ctx.isCourier ? [] : await fetchCouriersForNetwork(supabaseAdmin, branchIds);
      const queriesMs = Math.max(0, Date.now() - queriesStartMs);

      applyPerfHeadersAndLog(
        res,
        "bootstrap",
        {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs: Date.now() - reqStartMs,
        },
        { branches: branches.length, couriers: couriers.length }
      );

      return res.json({
        success: true,
        networkKey: ctx.networkKey,
        role: ctx.role,
        isSuperAdmin: ctx.isSuperAdmin,
        isDeliveryManager: ctx.isDeliveryManager,
        isCourier: ctx.isCourier,
        allowedBranchIds: ctx.allowedBranchIds,
        slaMinutes: getTenantDeliverySlaMinutes(ctx.requestedTenant),
        branches,
        couriers,
      });
    } catch (err: any) {
      console.error("[DeliveryHub Bootstrap Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao inicializar Gestor de Entregas." });
    }
  });

  // 1B. Overview Agregado (1 única chamada inicial: branches + couriers + orders + routes + liveMap/kpis)
  app.get("/api/v1/delivery-hub/overview", async (req: Request, res: Response) => {
    const reqStartMs = Date.now();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({
          success: false,
          code: (auth as any).code,
          error: auth.error,
        });
      }
      const { ctx, perf: authPerf } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Acesso restrito aos gestores da torre." });
      }

      const queriesStartMs = Date.now();
      const branches = ctx.authorizedBranches.map(serializeBranch);
      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      const branchIds = Array.from(branchMap.keys());

      const todaySp = getSaoPauloDateKey();
      const rawFrom = String(req.query.from || todaySp).trim();
      const rawTo = String(req.query.to || rawFrom || todaySp).trim();
      const includeActive = String(req.query.includeActive ?? "true").trim() !== "false";

      const routeBounds = getSaoPauloDayBoundsIso(rawFrom, rawTo) || getSaoPauloDayBoundsIso(todaySp, todaySp);
      const todayBounds = getSaoPauloDayBoundsIso(todaySp, todaySp);
      const isPeriodToday = rawFrom === todaySp && rawTo === todaySp;

      if (branchIds.length === 0) {
        const totalMs = Date.now() - reqStartMs;
        applyPerfHeadersAndLog(res, "overview", {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs: 0,
          totalMs,
        });
        return res.json({
          success: true,
          networkKey: ctx.networkKey,
          role: ctx.role,
          isSuperAdmin: ctx.isSuperAdmin,
          isDeliveryManager: ctx.isDeliveryManager,
          isCourier: ctx.isCourier,
          allowedBranchIds: ctx.allowedBranchIds,
          slaMinutes: getTenantDeliverySlaMinutes(ctx.requestedTenant),
          branches: [],
          couriers: [],
          orders: [],
          routes: [],
          liveMap: {
            success: true,
            networkKey: ctx.networkKey,
            branches: [],
            couriers: [],
            orders: [],
            kpis: {
              couriersOnline: 0,
              couriersAvailable: 0,
              readyCount: 0,
              inRouteCount: 0,
              slaBreachedCount: 0,
              failedCount: 0,
            },
            serverTime: new Date().toISOString(),
          },
        });
      }

      // Onda 1 (paralela): pedidos enxutos (hoje + em aberto), rotas do período, rotas ativas, rotas de hoje (se período != hoje), motoboys e GPS
      const [
        deliveryOrders,
        periodRoutesRes,
        activeRoutesRes,
        todayRoutesExtraRes,
        couriersBase,
        locationsRows,
      ] = await Promise.all([
        fetchLeanOrdersForHub(supabaseAdmin, branchIds, { mode: "today_and_open" }),
        routeBounds
          ? supabaseAdmin
              .from("delivery_routes")
              .select("*")
              .in("origin_tenant_id", branchIds)
              .gte("created_at", routeBounds.startIso)
              .lte("created_at", routeBounds.endIso)
              .order("created_at", { ascending: false })
              .limit(150)
          : Promise.resolve({ data: [], error: null } as any),
        supabaseAdmin
          .from("delivery_routes")
          .select("*")
          .in("origin_tenant_id", branchIds)
          .in("status", ["PLANNED", "IN_PROGRESS"])
          .order("created_at", { ascending: false })
          .limit(60),
        !isPeriodToday && todayBounds
          ? supabaseAdmin
              .from("delivery_routes")
              .select("id, courier_user_id, status, origin_tenant_id, created_at")
              .in("origin_tenant_id", branchIds)
              .gte("created_at", todayBounds.startIso)
              .lte("created_at", todayBounds.endIso)
              .limit(200)
          : Promise.resolve({ data: null, error: null } as any),
        fetchCouriersForNetwork(supabaseAdmin, branchIds, { skipActiveCounts: true }),
        fetchCourierLocationsForNetwork(supabaseAdmin, branchIds, ctx.networkKey),
      ]);

      const periodRoutes: any[] = Array.isArray(periodRoutesRes?.data) ? periodRoutesRes.data : [];
      const activeRoutes: any[] = Array.isArray(activeRoutesRes?.data) ? activeRoutesRes.data : [];
      const todayRoutesForCount: any[] = isPeriodToday
        ? periodRoutes
        : Array.isArray(todayRoutesExtraRes?.data)
        ? todayRoutesExtraRes.data
        : [];

      // Mescla rotas do período com rotas ativas (se includeActive)
      const routesByIdMap = new Map<string, any>();
      const visibleRoutesMap = new Map<string, any>();
      for (const r of activeRoutes) {
        routesByIdMap.set(r.id, r);
        if (includeActive) visibleRoutesMap.set(r.id, r);
      }
      for (const r of periodRoutes) {
        routesByIdMap.set(r.id, r);
        visibleRoutesMap.set(r.id, r);
      }
      for (const r of todayRoutesForCount) {
        if (!routesByIdMap.has(r.id)) routesByIdMap.set(r.id, r);
      }

      const allReferencedRouteIds = Array.from(routesByIdMap.keys());
      const visibleRoutesList = Array.from(visibleRoutesMap.values());
      const orderIdsInQueue = deliveryOrders.map((o: any) => String(o.id)).filter(Boolean);

      // Onda 2 (paralela): busca stops SOMENTE das rotas retornadas e dos pedidos na fila (nunca full scan)
      const [routeStopsRes, orderStopsRes] = await Promise.all([
        allReferencedRouteIds.length > 0
          ? supabaseAdmin
              .from("delivery_route_stops")
              .select("*")
              .in("route_id", allReferencedRouteIds)
              .order("stop_order", { ascending: true })
          : Promise.resolve({ data: [] } as any),
        orderIdsInQueue.length > 0
          ? supabaseAdmin
              .from("delivery_route_stops")
              .select("*")
              .in("order_id", orderIdsInQueue)
              .in("tenant_id", branchIds)
              .order("created_at", { ascending: false })
          : Promise.resolve({ data: [] } as any),
      ]);

      const routeStopsList: any[] = Array.isArray(routeStopsRes?.data) ? routeStopsRes.data : [];
      const orderStopsList: any[] = Array.isArray(orderStopsRes?.data) ? orderStopsRes.data : [];

      // Se algum stop da fila aponta para uma rota mais antiga que não estava em routesByIdMap, busca apenas essas rotas faltantes
      const missingRouteIdsForOrders = Array.from(
        new Set(
          orderStopsList
            .map((s: any) => s.route_id)
            .filter((rid: any) => rid && !routesByIdMap.has(rid))
        )
      );
      if (missingRouteIdsForOrders.length > 0) {
        const { data: extraRoutes } = await supabaseAdmin
          .from("delivery_routes")
          .select("*")
          .in("id", missingRouteIdsForOrders);
        for (const r of extraRoutes || []) routesByIdMap.set(r.id, r);
      }

      // Mapa de pedidos já carregados (reutilizado para enriquecer paradas das rotas sem nova query quando já estiverem na fila!)
      const orderLookup = new Map<string, any>();
      for (const o of deliveryOrders) {
        orderLookup.set(`${o.tenant_id}::${o.id}`, o);
        if (!orderLookup.has(String(o.id))) orderLookup.set(String(o.id), o);
      }

      // Enriquece rotas visíveis reaproveitando stops + orderLookup já carregados
      const enrichedRoutes = await enrichRoutesWithStopsAndOrders(
        supabaseAdmin,
        visibleRoutesList,
        branchMap,
        { stops: routeStopsList, orderMap: orderLookup }
      );

      const queriesMs = Math.max(0, Date.now() - queriesStartMs);

      // Mapeia stop/route mais recente por pedido para a fila + liveMap
      const stopByOrderKey = new Map<string, { stop: any; route: any }>();
      for (const s of orderStopsList) {
        const route = routesByIdMap.get(s.route_id);
        if (route?.status === "CANCELLED") continue;
        const key = `${s.tenant_id}::${s.order_id}`;
        if (!stopByOrderKey.has(key)) {
          stopByOrderKey.set(key, { stop: s, route });
        }
      }

      const activeStopsByRoute = new Map<string, any[]>();
      const activeStopCountByRoute = new Map<string, number>();
      const todayRouteIdSet = new Set(todayRoutesForCount.map((r: any) => String(r.id)));
      const todayRouteCourierMap = new Map<string, string>();
      for (const r of todayRoutesForCount) {
        if (r.id && r.courier_user_id) todayRouteCourierMap.set(String(r.id), String(r.courier_user_id));
      }
      const todayDeliveredCountByCourier = new Map<string, number>();

      for (const s of routeStopsList) {
        const list = activeStopsByRoute.get(s.route_id) || [];
        list.push(s);
        activeStopsByRoute.set(s.route_id, list);

        if (s.status === "PENDING" || s.status === "PICKED_UP") {
          activeStopCountByRoute.set(s.route_id, (activeStopCountByRoute.get(s.route_id) || 0) + 1);
        }
        if (s.status === "DELIVERED" && todayRouteIdSet.has(String(s.route_id))) {
          const cid = todayRouteCourierMap.get(String(s.route_id));
          if (cid) {
            todayDeliveredCountByCourier.set(cid, (todayDeliveredCountByCourier.get(cid) || 0) + 1);
          }
        }
      }

      // Atualiza contagens ativas nos couriersBase (sem query extra!)
      for (const r of activeRoutes) {
        const matched = couriersBase.find(
          (c) => c.id === r.courier_user_id || (c.supabase_user_id && c.supabase_user_id === r.courier_user_id)
        );
        if (matched) {
          matched.activeRoutesCount += 1;
          matched.activeStopsCount += activeStopCountByRoute.get(r.id) || 0;
        }
      }

      const nowMs = Date.now();
      const branchStats = new Map<string, { readyCount: number; inRouteCount: number }>();
      branchIds.forEach((id) => branchStats.set(id, { readyCount: 0, inRouteCount: 0 }));

      let slaBreachedCount = 0;
      let failedCount = 0;
      const geocodeQueueOrders: Array<{ order: any; address: string }> = [];
      const activeMapOrders: any[] = [];

      const enrichedOrders = deliveryOrders.map((o: any) => {
        const br = branchMap.get(String(o.tenant_id));
        const stopEntry = stopByOrderKey.get(`${o.tenant_id}::${o.id}`);
        const activeStop = stopEntry?.stop || null;
        const activeRoute = stopEntry?.route || null;

        const readyAt = o.ready_for_pickup_at || o.customer?._deliveryHub?.readyForPickupAt || undefined;
        const deliveredAt =
          activeStop?.delivered_at ||
          o.delivered_at ||
          o.customer?._deliveryHub?.deliveredAt ||
          undefined;
        const failureReason =
          activeStop?.failure_reason ||
          o.delivery_failure_reason ||
          o.customer?._deliveryHub?.deliveryFailureReason ||
          undefined;
        const isDelivered = activeStop?.status === "DELIVERED" || isDbOrderAlreadyDelivered(o);

        let hubStage: "preparing" | "ready" | "in_route" | "delivered" | "failed" = "preparing";
        if (activeStop?.status === "FAILED" || (failureReason && !isDelivered && activeRoute?.status !== "IN_PROGRESS")) {
          hubStage = "failed";
        } else if (isDelivered) {
          hubStage = "delivered";
        } else if (
          o.status === "dispatched" ||
          activeRoute?.status === "IN_PROGRESS" ||
          activeRoute?.status === "PLANNED"
        ) {
          hubStage = "in_route";
        } else if (readyAt || o.status === "confirmed") {
          hubStage = "ready";
        }

        const requiresPrescription = isOrderControlledOrPrescription(o);
        const slaLimitMinutes = getTenantDeliverySlaMinutes(br);
        let coords = getOrderStoredCoords(o, activeStop);

        if (hubStage === "failed") {
          if (getSaoPauloDateKey(o.date || o.created_at) === todaySp) failedCount += 1;
        } else if (hubStage !== "delivered") {
          const stEntry = branchStats.get(String(o.tenant_id));
          if (stEntry) {
            if (hubStage === "ready") stEntry.readyCount += 1;
            if (hubStage === "in_route") stEntry.inRouteCount += 1;
          }
          const createdMs = new Date(o.date || o.created_at || nowMs).getTime();
          const slaElapsedMinutes = Number.isFinite(createdMs)
            ? Math.max(0, Math.floor((nowMs - createdMs) / 60000))
            : 0;
          const slaStatus: "OK" | "WARNING" | "BREACHED" =
            slaElapsedMinutes >= slaLimitMinutes
              ? "BREACHED"
              : slaElapsedMinutes >= Math.floor(slaLimitMinutes * 0.8)
              ? "WARNING"
              : "OK";
          if (slaStatus === "BREACHED") slaBreachedCount += 1;

          if (!coords) {
            const addr = formatOrderAddress(o);
            const cached = addr ? geocodeCache.get(addr.toLowerCase()) : null;
            if (cached && cached.expiresAt > nowMs) {
              coords = { lat: cached.lat, lng: cached.lng };
            } else if (addr && (hubStage === "ready" || hubStage === "in_route") && geocodeQueueOrders.length < 5) {
              geocodeQueueOrders.push({ order: o, address: addr });
            }
          }

          const ordPix = getOrderPixPaymentState(o);
          activeMapOrders.push({
            id: o.id,
            tenantId: o.tenant_id,
            branchId: String(o.tenant_id),
            branchName: br?.name || "Filial",
            branchColor: br?.primary_color || "#059669",
            hubStage,
            customerName: o.customer?.name || "Cliente",
            neighborhood: o.customer?.neighborhood || "",
            address: formatOrderAddress(o),
            total: Number(o.total) || 0,
            paymentMethod: o.customer?.paymentMethod || "Pix",
            pixPaymentMode: ordPix.mode || undefined,
            requiresPrescription,
            assignedRouteId: activeRoute?.id || o.assigned_route_id || null,
            assignedCourierId: activeRoute?.courier_user_id || o.assigned_courier_id || null,
            assignedCourierName: activeRoute?.courier_name || o.assigned_courier_name || null,
            lat: coords?.lat ?? null,
            lng: coords?.lng ?? null,
            slaElapsedMinutes,
            slaLimitMinutes,
            slaStatus,
          });
        }

        const hubOrdPix = getOrderPixPaymentState(o);
        const normalizedHubCust = hubOrdPix.isPix
          ? { ...(o.customer || {}), pixPaymentMode: hubOrdPix.mode }
          : o.customer || {};

        return {
          id: o.id,
          orderCode: `#${String(o.id || "").slice(-6).toUpperCase()}`,
          tenantId: o.tenant_id,
          items: [],
          customer: normalizedHubCust,
          pixPaymentMode: hubOrdPix.mode || undefined,
          pix_payment_mode: hubOrdPix.mode || undefined,
          total: Number(o.total) || 0,
          date: o.date || o.created_at,
          status: o.status || "pending",
          observation: o.observation || "",
          receiptFile: "",
          deliveryMode: o.delivery_mode || "delivery",
          readyForPickupAt: readyAt,
          deliveredAt: deliveredAt || null,
          assignedRouteId: activeRoute?.id || o.assigned_route_id || o.customer?._deliveryHub?.assignedRouteId || undefined,
          assignedCourierId:
            activeRoute?.courier_user_id ||
            o.assigned_courier_id ||
            o.customer?._deliveryHub?.assignedCourierId ||
            undefined,
          assignedCourierName:
            activeRoute?.courier_name ||
            o.assigned_courier_name ||
            o.customer?._deliveryHub?.assignedCourierName ||
            undefined,
          deliveryFailureReason: failureReason,
          branchId: String(o.tenant_id),
          branchName: br?.name || "Filial",
          branchColor: br?.primary_color || "#059669",
          branchSlaMinutes: slaLimitMinutes,
          requiresPrescription,
          deliveryStatus: activeStop?.status || o.customer?._deliveryHub?.deliveryStatus || undefined,
          hubStage,
          activeRouteId: activeRoute?.id || null,
          activeRouteStatus: activeRoute?.status || null,
          activeStopStatus: activeStop?.status || null,
          activeStopId: activeStop?.id || null,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
        };
      });

      // Geocodificação 100% em background (NUNCA bloqueia abertura da tela!)
      if (geocodeQueueOrders.length > 0) {
        void (async () => {
          for (const item of geocodeQueueOrders) {
            try {
              const coords = await geocodeAddressWithCache(item.address);
              if (coords) await persistOrderCoordsSafe(supabaseAdmin, item.order, coords);
            } catch (_) {}
          }
        })();
      }

      const missingBranchesToGeocode: Array<{ branch: any; fullAddress: string }> = [];
      const liveBranchesOutput = ctx.authorizedBranches.map((b: any) => {
        const coords = getTenantCoords(b);
        const fullAddress = formatTenantFullAddress(b);
        if (!coords && fullAddress) {
          const lastTry = branchGeocodeCooldown.get(String(b.id)) || 0;
          if (nowMs - lastTry > BRANCH_GEOCODE_COOLDOWN_MS) {
            branchGeocodeCooldown.set(String(b.id), nowMs);
            missingBranchesToGeocode.push({ branch: b, fullAddress });
          }
        }
        const stats = branchStats.get(String(b.id)) || { readyCount: 0, inRouteCount: 0 };
        return {
          id: String(b.id),
          name: b.name || "Filial",
          slug: b.slug || "",
          address: fullAddress,
          primaryColor: b.primary_color || "#059669",
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          readyCount: stats.readyCount,
          inRouteCount: stats.inRouteCount,
          slaMinutes: getTenantDeliverySlaMinutes(b),
        };
      });

      if (missingBranchesToGeocode.length > 0) {
        void (async () => {
          for (const item of missingBranchesToGeocode) {
            try {
              const coords = await geocodeAddressWithCache(item.fullAddress);
              if (coords) await persistBranchCoordsSafe(supabaseAdmin, item.branch, coords);
            } catch (_) {}
          }
        })();
      }

      let couriersOnline = 0;
      let couriersAvailable = 0;
      const liveCouriersOutput = couriersBase.map((c: any) => {
        const candidateSet = new Set([c.id, c.supabaseUserId].filter(Boolean).map(String));
        const loc = pickFreshestCourierLocation(locationsRows, candidateSet);

        const courierActiveRoutes = activeRoutes.filter(
          (r: any) => r.courier_user_id && candidateSet.has(String(r.courier_user_id))
        );
        const inProgressRoute = courierActiveRoutes.find((r: any) => r.status === "IN_PROGRESS");
        const plannedRoute = courierActiveRoutes.find((r: any) => r.status === "PLANNED");
        const primaryRoute = inProgressRoute || plannedRoute || null;

        const routeStops = primaryRoute ? activeStopsByRoute.get(primaryRoute.id) || [] : [];
        const pendingStops = routeStops.filter(
          (st: any) => st.status === "PENDING" || st.status === "PICKED_UP"
        );

        let todayDeliveredCount = 0;
        for (const key of candidateSet) {
          todayDeliveredCount += todayDeliveredCountByCourier.get(key) || 0;
        }
        const activeOriginBranch = primaryRoute ? branchMap.get(String(primaryRoute.origin_tenant_id)) : null;

        const isOnline = Boolean(loc?.is_online);
        const lastPingMs = loc?.last_ping_at ? new Date(loc.last_ping_at).getTime() : 0;
        const lastPingSecondsAgo =
          lastPingMs > 0 && Number.isFinite(lastPingMs)
            ? Math.max(0, Math.round((nowMs - lastPingMs) / 1000))
            : null;
        const isSignalStale = Boolean(
          isOnline && (!lastPingMs || !Number.isFinite(lastPingMs) || nowMs - lastPingMs > COURIER_STALE_MS)
        );
        const hasValidCoords =
          loc?.lat !== undefined &&
          loc?.lat !== null &&
          loc?.lng !== undefined &&
          loc?.lng !== null &&
          Number.isFinite(Number(loc.lat)) &&
          Number.isFinite(Number(loc.lng));

        const availabilityStatus: "OFFLINE" | "AVAILABLE" | "PLANNED_ROUTE" | "IN_ROUTE" = !isOnline
          ? "OFFLINE"
          : inProgressRoute
          ? "IN_ROUTE"
          : plannedRoute
          ? "PLANNED_ROUTE"
          : "AVAILABLE";

        const isFreshOnline = isOnline && !isSignalStale;
        if (isOnline) couriersOnline += 1;
        if (isFreshOnline && availabilityStatus === "AVAILABLE" && hasValidCoords) {
          couriersAvailable += 1;
        }

        const pendingRouteStops = pendingStops.map((st: any) => {
          const ord = orderLookup.get(`${st.tenant_id}::${st.order_id}`);
          const sCoords = getOrderStoredCoords(ord, st);
          return {
            stopId: st.id,
            orderId: st.order_id,
            stopOrder: st.stop_order,
            status: st.status,
            customerName: ord?.customer?.name || "Cliente",
            address: ord ? formatOrderAddress(ord) : "",
            lat: sCoords?.lat ?? null,
            lng: sCoords?.lng ?? null,
          };
        });

        const lastPendingWithCoords = [...pendingRouteStops]
          .reverse()
          .find((s) => s.lat !== null && s.lng !== null);

        return {
          id: c.id,
          supabaseUserId: c.supabaseUserId || null,
          courierUserId: String(loc?.courier_user_id || c.supabaseUserId || c.id),
          tenantId: c.tenantId,
          name: c.name,
          phone: c.phone || "",
          vehicleInfo: c.vehicleInfo || loc?.vehicle_info || "",
          isOnline,
          availabilityStatus,
          isSignalStale,
          activeRouteId: primaryRoute?.id || loc?.active_route_id || null,
          activeRouteStatus: primaryRoute?.status || null,
          activeRouteStartedAt: primaryRoute?.started_at || primaryRoute?.created_at || null,
          activeOriginBranchName: activeOriginBranch?.name || null,
          todayDeliveredCount,
          activeStopsRemaining: pendingStops.length,
          activeStopsTotal: routeStops.length,
          lat: loc?.lat !== undefined && loc?.lat !== null ? Number(loc.lat) : null,
          lng: loc?.lng !== undefined && loc?.lng !== null ? Number(loc.lng) : null,
          accuracyMeters: loc?.accuracy_meters ?? null,
          speedKmh: loc?.speed_kmh ?? null,
          heading: loc?.heading ?? null,
          batteryLevel: loc?.battery_level ?? null,
          lastPingAt: loc?.last_ping_at || null,
          lastPingSecondsAgo,
          lastStopCoords: lastPendingWithCoords
            ? { lat: Number(lastPendingWithCoords.lat), lng: Number(lastPendingWithCoords.lng) }
            : null,
          pendingRouteStops,
        };
      });

      const readyCount = activeMapOrders.filter((o) => o.hubStage === "ready").length;
      const inRouteCount = activeMapOrders.filter((o) => o.hubStage === "in_route").length;
      const totalMs = Math.max(0, Date.now() - reqStartMs);

      applyPerfHeadersAndLog(
        res,
        "overview",
        {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs,
        },
        {
          branches: branches.length,
          couriers: couriersBase.length,
          orders: enrichedOrders.length,
          routes: enrichedRoutes.length,
        }
      );

      return res.json({
        success: true,
        networkKey: ctx.networkKey,
        role: ctx.role,
        isSuperAdmin: ctx.isSuperAdmin,
        isDeliveryManager: ctx.isDeliveryManager,
        isCourier: ctx.isCourier,
        allowedBranchIds: ctx.allowedBranchIds,
        slaMinutes: getTenantDeliverySlaMinutes(ctx.requestedTenant),
        branches,
        couriers: couriersBase,
        orders: enrichedOrders,
        routes: enrichedRoutes,
        liveMap: {
          success: true,
          networkKey: ctx.networkKey,
          branches: liveBranchesOutput,
          couriers: liveCouriersOutput,
          orders: activeMapOrders,
          kpis: {
            couriersOnline,
            couriersAvailable,
            readyCount,
            inRouteCount,
            slaBreachedCount,
            failedCount,
          },
          serverTime: new Date().toISOString(),
        },
        perf: {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs,
        },
      });
    } catch (err: any) {
      console.error("[DeliveryHub Overview Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao carregar Gestor de Entregas." });
    }
  });

  // 2. Fila de Pedidos Multi-Filial (Exclusivo Gestor / Gerente / Matriz / SuperAdmin — bloqueado para Motoboy)
  app.get("/api/v1/delivery-hub/orders", async (req: Request, res: Response) => {
    const reqStartMs = Date.now();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx, perf: authPerf } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Acesso restrito às rotas atribuídas a você." });
      }

      const queriesStartMs = Date.now();
      const filterBranchId = String(req.query.branchId || "all").trim();
      const filterStatus = String(req.query.status || "all").trim();
      const search = String(req.query.search || "").toLowerCase().trim();
      const rawDateStr = String(req.query.date || "").trim();
      const dateStr = ISO_DATE_RE.test(rawDateStr) ? rawDateStr : "";

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));

      const targetBranchIds =
        filterBranchId !== "all" && branchMap.has(filterBranchId)
          ? [filterBranchId]
          : Array.from(branchMap.keys());

      if (targetBranchIds.length === 0) {
        return res.json({ success: true, orders: [] });
      }

      // Projeção enxuta + filtro no Postgres (hoje + em aberto, ZERO SELECT * / receipt_file)
      const deliveryOrders = await fetchLeanOrdersForHub(supabaseAdmin, targetBranchIds, {
        mode: dateStr ? "date" : "today_and_open",
        dateStr: dateStr || undefined,
      });

      // Busca stops vinculados aos pedidos para estado exato de rota
      const stopByOrderKey = new Map<string, any>();
      const routeById = new Map<string, any>();
      try {
        const orderIds = deliveryOrders.map((o: any) => String(o.id));
        if (orderIds.length > 0) {
          const { data: stops } = await supabaseAdmin
            .from("delivery_route_stops")
            .select("*")
            .in("order_id", orderIds)
            .in("tenant_id", targetBranchIds)
            .order("created_at", { ascending: false });

          const routeIds = Array.from(new Set((stops || []).map((s: any) => s.route_id).filter(Boolean)));
          if (routeIds.length > 0) {
            const { data: routes } = await supabaseAdmin
              .from("delivery_routes")
              .select("*")
              .in("id", routeIds);
            for (const r of routes || []) routeById.set(r.id, r);
          }

          for (const s of stops || []) {
            const route = routeById.get(s.route_id);
            if (route?.status === "CANCELLED") continue;
            const key = `${s.tenant_id}::${s.order_id}`;
            if (!stopByOrderKey.has(key)) {
              stopByOrderKey.set(key, { stop: s, route });
            }
          }
        }
      } catch (_) {}

      const queriesMs = Math.max(0, Date.now() - queriesStartMs);
      const todayStr = getSaoPauloDateKey();

      const enriched = deliveryOrders
        .map((o: any) => {
          const br = branchMap.get(String(o.tenant_id));
          const stopEntry = stopByOrderKey.get(`${o.tenant_id}::${o.id}`);
          const activeStop = stopEntry?.stop || null;
          const activeRoute = stopEntry?.route || null;

          const readyAt = o.ready_for_pickup_at || o.customer?._deliveryHub?.readyForPickupAt || undefined;
          const deliveredAt =
            activeStop?.delivered_at ||
            o.delivered_at ||
            o.customer?._deliveryHub?.deliveredAt ||
            undefined;
          const failureReason =
            activeStop?.failure_reason ||
            o.delivery_failure_reason ||
            o.customer?._deliveryHub?.deliveryFailureReason ||
            undefined;
          const isDelivered =
            activeStop?.status === "DELIVERED" ||
            isDbOrderAlreadyDelivered(o);

          let hubStage: "preparing" | "ready" | "in_route" | "delivered" | "failed" = "preparing";
          if (activeStop?.status === "FAILED" || (failureReason && !isDelivered && activeRoute?.status !== "IN_PROGRESS")) {
            hubStage = "failed";
          } else if (isDelivered) {
            hubStage = "delivered";
          } else if (
            o.status === "dispatched" ||
            activeRoute?.status === "IN_PROGRESS" ||
            activeRoute?.status === "PLANNED"
          ) {
            hubStage = "in_route";
          } else if (readyAt || o.status === "confirmed") {
            hubStage = "ready";
          } else {
            hubStage = "preparing";
          }

          const urlCoords = getOrderStoredCoords(o, activeStop);

          return {
            id: o.id,
            orderCode: `#${String(o.id || "").slice(-6).toUpperCase()}`,
            tenantId: o.tenant_id,
            items: [],
            customer: o.customer || {},
            total: Number(o.total) || 0,
            date: o.date || o.created_at,
            status: o.status || "pending",
            observation: o.observation || "",
            receiptFile: "",
            deliveryMode: o.delivery_mode || "delivery",
            readyForPickupAt: readyAt,
            deliveredAt: deliveredAt || null,
            assignedRouteId: activeRoute?.id || o.assigned_route_id || o.customer?._deliveryHub?.assignedRouteId || undefined,
            assignedCourierId:
              activeRoute?.courier_user_id ||
              o.assigned_courier_id ||
              o.customer?._deliveryHub?.assignedCourierId ||
              undefined,
            assignedCourierName:
              activeRoute?.courier_name ||
              o.assigned_courier_name ||
              o.customer?._deliveryHub?.assignedCourierName ||
              undefined,
            deliveryFailureReason: failureReason,
            branchId: String(o.tenant_id),
            branchName: br?.name || "Filial",
            branchColor: br?.primary_color || "#059669",
            branchSlaMinutes: getTenantDeliverySlaMinutes(br),
            requiresPrescription: isOrderControlledOrPrescription(o),
            deliveryStatus: activeStop?.status || o.customer?._deliveryHub?.deliveryStatus || undefined,
            pixPaymentMode: getOrderPixPaymentState(o).mode || undefined,
            pix_payment_mode: getOrderPixPaymentState(o).mode || undefined,
            hubStage,
            activeRouteId: activeRoute?.id || null,
            activeRouteStatus: activeRoute?.status || null,
            activeStopStatus: activeStop?.status || null,
            activeStopId: activeStop?.id || null,
            lat: urlCoords?.lat ?? null,
            lng: urlCoords?.lng ?? null,
          };
        })
        .filter((o: any) => {
          if (filterStatus === "ready") return o.hubStage === "ready";
          if (filterStatus === "preparing") return o.hubStage === "preparing";
          if (filterStatus === "in_route") return o.hubStage === "in_route";
          if (filterStatus === "delivered") {
            const oDate = getSaoPauloDateKey(o.deliveredAt || o.date);
            return o.hubStage === "delivered" && (!dateStr ? oDate === todayStr : true);
          }
          if (filterStatus === "failed") return o.hubStage === "failed";
          return true;
        })
        .filter((o: any) => {
          if (!search) return true;
          const hay = [
            o.id,
            o.customer?.name,
            o.customer?.phone,
            o.customer?.address,
            o.customer?.neighborhood,
            o.branchName,
            o.assignedCourierName,
          ]
            .map((x) => String(x || "").toLowerCase())
            .join(" ");
          return hay.includes(search);
        });

      applyPerfHeadersAndLog(
        res,
        "orders",
        {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs: Date.now() - reqStartMs,
        },
        { orders: enriched.length }
      );

      return res.json({ success: true, orders: enriched });
    } catch (err: any) {
      console.error("[DeliveryHub Orders Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao listar pedidos." });
    }
  });

  // 3. Marcar pedido como Pronto para Coleta (ready_for_pickup_at = now())
  app.post("/api/v1/delivery-hub/orders/:orderId/ready-for-pickup", async (req: Request, res: Response) => {
    try {
      const orderId = String(req.params.orderId || "").trim();
      const rawTenantId = String(req.body?.tenantId || req.query?.tenantId || req.headers["x-tenant-id"] || "").trim();
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req, rawTenantId);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Motoboy não pode alterar prontidão de preparo." });
      }

      const branchIds = ctx.authorizedBranches.map((b) => String(b.id));
      const { data: ordRow } = await supabaseAdmin
        .from("orders")
        .select("*")
        .eq("id", orderId)
        .in("tenant_id", branchIds)
        .maybeSingle();

      if (!ordRow) {
        return res.status(404).json({ success: false, error: "Pedido não encontrado nas filiais autorizadas." });
      }

      const nowIso = new Date().toISOString();
      await safeUpdateOrderHubRow(
        supabaseAdmin,
        ordRow.id,
        ordRow.tenant_id,
        { ready_for_pickup_at: nowIso },
        { readyForPickupAt: nowIso }
      );

      return res.json({ success: true, orderId: ordRow.id, tenantId: ordRow.tenant_id, readyForPickupAt: nowIso });
    } catch (err: any) {
      console.error("[DeliveryHub ReadyForPickup Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao marcar pedido pronto." });
    }
  });

  // 4. Roteirizador Inteligente (Google Routes API / Directions API + Priority #1 Lock + Fallback Haversine)
  app.post("/api/v1/delivery-hub/optimize-route", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Apenas gestores podem otimizar rotas." });
      }

      const originTenantId = String(req.body?.originTenantId || ctx.requestedTenant.id).trim();
      const rawStops = Array.isArray(req.body?.stops) ? req.body.stops : [];
      if (rawStops.length === 0) {
        return res.status(400).json({ success: false, error: "Selecione ao menos 1 pedido para roteirizar." });
      }

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      if (!branchMap.has(originTenantId) && req.body?.originTenantId) {
        return res.status(403).json({ success: false, error: "Filial de origem não pertence à rede autorizada." });
      }
      const originBranch = branchMap.get(originTenantId) || ctx.authorizedBranches[0];
      const originAddress = formatTenantFullAddress(originBranch);

      let originCoords = getTenantCoords(originBranch);
      if (!originCoords && originAddress) {
        originCoords = await geocodeAddressWithCache(originAddress);
      }

      const rawTargetTenantIds: string[] = Array.from(
        new Set<string>(rawStops.map((s: any) => String(s.tenantId || originBranch.id).trim()))
      );
      if (rawTargetTenantIds.some((tid) => !branchMap.has(tid))) {
        return res.status(403).json({ success: false, error: "Um ou mais pedidos selecionados pertencem a outra empresa/rede." });
      }
      const targetTenantIds = rawTargetTenantIds;
      const targetOrderIds = rawStops.map((s: any) => String(s.orderId || "").trim()).filter(Boolean);

      const { data: orderRows } = await supabaseAdmin
        .from("orders")
        .select("*")
        .in("tenant_id", targetTenantIds)
        .in("id", targetOrderIds);

      const orderMap = new Map<string, any>();
      for (const o of orderRows || []) {
        orderMap.set(`${o.tenant_id}::${o.id}`, o);
        if (!orderMap.has(String(o.id))) orderMap.set(String(o.id), o);
      }

      interface StopNode {
        orderId: string;
        tenantId: string;
        isPriority: boolean;
        address: string;
        neighborhood: string;
        cep: string;
        coords: { lat: number; lng: number } | null;
      }

      const nodes: StopNode[] = [];
      for (const s of rawStops) {
        const oid = String(s.orderId || "").trim();
        const tid = String(s.tenantId || originBranch.id).trim();
        const ord = orderMap.get(`${tid}::${oid}`) || orderMap.get(oid);
        const addr = String(s.addressString || (ord ? formatOrderAddress(ord) : "")).trim();
        let coords: { lat: number; lng: number } | null = null;
        if (Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)) && (Number(s.lat) !== 0 || Number(s.lng) !== 0)) {
          coords = { lat: Number(s.lat), lng: Number(s.lng) };
        } else if (ord) {
          coords = extractCoordsFromLocationUrl(ord.customer?.locationUrl);
        }
        if (!coords && addr) {
          coords = await geocodeAddressWithCache(addr);
        }
        nodes.push({
          orderId: oid,
          tenantId: tid,
          isPriority: Boolean(s.isPriority ?? s.isPriorityFirst),
          address: addr,
          neighborhood: String(ord?.customer?.neighborhood || "").toLowerCase().trim(),
          cep: String(ord?.customer?.cep || "").replace(/\D/g, ""),
          coords,
        });
      }

      const priorityNodes = nodes.filter((n) => n.isPriority);
      const regularNodes = nodes.filter((n) => !n.isPriority);

      // Ordena Priority #1 primeiro (por proximidade da origem se houver coords)
      const orderNearest = (list: StopNode[], startCoords: { lat: number; lng: number } | null): StopNode[] => {
        if (list.length <= 1) return [...list];
        const remaining = [...list];
        const ordered: StopNode[] = [];
        let cursor = startCoords;
        while (remaining.length > 0) {
          let bestIdx = 0;
          if (cursor) {
            let bestDist = Infinity;
            for (let i = 0; i < remaining.length; i++) {
              const cand = remaining[i];
              if (cand.coords) {
                const d = haversineKm(cursor.lat, cursor.lng, cand.coords.lat, cand.coords.lng);
                if (d < bestDist) {
                  bestDist = d;
                  bestIdx = i;
                }
              }
            }
          } else if (ordered.length > 0) {
            const prev = ordered[ordered.length - 1];
            const matchIdx = remaining.findIndex(
              (r) =>
                (prev.neighborhood && r.neighborhood === prev.neighborhood) ||
                (prev.cep && r.cep && r.cep.slice(0, 5) === prev.cep.slice(0, 5))
            );
            if (matchIdx >= 0) bestIdx = matchIdx;
          }
          const picked = remaining.splice(bestIdx, 1)[0];
          ordered.push(picked);
          if (picked.coords) cursor = picked.coords;
        }
        return ordered;
      };

      const orderedPriority = orderNearest(priorityNodes, originCoords);
      let anchorCoords = orderedPriority.length > 0
        ? (orderedPriority[orderedPriority.length - 1].coords || originCoords)
        : originCoords;
      let orderedRegular = orderNearest(regularNodes, anchorCoords);

      let usedProvider: "google" | "fallback" = "fallback";
      let totalDistanceKm = 0;
      let estimatedDurationMin = 0;

      const googleKey = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
      const allRegularHavePoint = orderedRegular.length >= 2 && orderedRegular.every((n) => n.coords || n.address);
      const startPointObj = orderedPriority.length > 0
        ? orderedPriority[orderedPriority.length - 1]
        : null;
      const originQueryStr = startPointObj
        ? (startPointObj.coords ? `${startPointObj.coords.lat},${startPointObj.coords.lng}` : startPointObj.address)
        : (originCoords ? `${originCoords.lat},${originCoords.lng}` : originAddress);

      if (googleKey && allRegularHavePoint && orderedRegular.length <= 24 && originQueryStr) {
        try {
          // Usa Google Directions API com optimize:true sobre os stops não prioritários (último stop como destino ou volta à origem)
          const waypointSpecs = orderedRegular.map((n) =>
            n.coords ? `${n.coords.lat},${n.coords.lng}` : n.address
          );
          const destinationSpec = originCoords
            ? `${originCoords.lat},${originCoords.lng}`
            : (originAddress || waypointSpecs[waypointSpecs.length - 1]);

          const dirUrl =
            `https://maps.googleapis.com/maps/api/directions/json?origin=${encodeURIComponent(originQueryStr)}` +
            `&destination=${encodeURIComponent(destinationSpec)}` +
            `&waypoints=${encodeURIComponent(`optimize:true|${waypointSpecs.join("|")}`)}` +
            `&mode=driving&language=pt-BR&key=${encodeURIComponent(googleKey)}`;

          const dirRes = await fetch(dirUrl);
          if (dirRes.ok) {
            const dirJson = (await dirRes.json()) as any;
            const routeObj = dirJson?.routes?.[0];
            if (dirJson?.status === "OK" && routeObj) {
              const wpOrder: number[] = Array.isArray(routeObj.waypoint_order) ? routeObj.waypoint_order : [];
              if (wpOrder.length === orderedRegular.length) {
                orderedRegular = wpOrder.map((idx) => orderedRegular[idx]).filter(Boolean);
              }
              const legs: any[] = Array.isArray(routeObj.legs) ? routeObj.legs : [];
              const legsExcludingReturn = originCoords || originAddress ? legs.slice(0, Math.max(1, legs.length - 1)) : legs;
              const meters = legsExcludingReturn.reduce((acc, l) => acc + (Number(l?.distance?.value) || 0), 0);
              const secs = legsExcludingReturn.reduce((acc, l) => acc + (Number(l?.duration?.value) || 0), 0);
              totalDistanceKm = Number((meters / 1000).toFixed(2));
              estimatedDurationMin = Math.max(orderedRegular.length * 4, Math.round(secs / 60) + orderedRegular.length * 3);
              usedProvider = "google";
            }
          }
        } catch (_) {}
      }

      const finalNodes = [...orderedPriority, ...orderedRegular];

      if (usedProvider === "fallback") {
        let cursor = originCoords;
        let kmSum = 0;
        for (const n of finalNodes) {
          if (cursor && n.coords) {
            kmSum += haversineKm(cursor.lat, cursor.lng, n.coords.lat, n.coords.lng) * 1.28;
          } else {
            kmSum += 2.2;
          }
          if (n.coords) cursor = n.coords;
        }
        totalDistanceKm = Number(kmSum.toFixed(2));
        // Velocidade média urbana moto ~28 km/h (~2.14 min/km) + 4 min por parada
        estimatedDurationMin = Math.max(finalNodes.length * 5, Math.round(kmSum * 2.15 + finalNodes.length * 4));
      }

      const mapOriginStr = originCoords
        ? `${originCoords.lat},${originCoords.lng}`
        : (originAddress || (finalNodes[0]?.address || ""));
      const mapStopPoints = finalNodes.map((n) =>
        n.coords ? `${n.coords.lat},${n.coords.lng}` : n.address
      );
      const googleMapsUrl = buildGoogleMapsMultiStopUrl(mapOriginStr, mapStopPoints);

      return res.json({
        success: true,
        usedProvider,
        optimizationSource: usedProvider === "google" ? "google_directions" : "haversine",
        originBranchId: originBranch.id,
        totalDistanceKm,
        estimatedDurationMin,
        estimatedDurationMinutes: estimatedDurationMin,
        googleMapsUrl,
        orderedStops: finalNodes.map((n, index) => ({
          orderId: n.orderId,
          tenantId: n.tenantId,
          stopOrder: index + 1,
          isPriority: n.isPriority,
          isPriorityFirst: n.isPriority,
          lat: n.coords?.lat ?? null,
          lng: n.coords?.lng ?? null,
        })),
      });
    } catch (err: any) {
      console.error("[DeliveryHub OptimizeRoute Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao otimizar rota." });
    }
  });

  // 5. Listar Rotas (Manager vê todas da rede autorizada; Courier vê EXCLUSIVAMENTE as suas)
  app.get("/api/v1/delivery-hub/routes", async (req: Request, res: Response) => {
    const reqStartMs = Date.now();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx, perf: authPerf } = auth;
      const queriesStartMs = Date.now();
      const rawStatus = String(req.query.status || "").trim().toUpperCase();
      const allowedStatuses = new Set(["ALL", "ACTIVE", "PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]);
      const statusFilter = allowedStatuses.has(rawStatus) ? rawStatus : "";

      const rawDate = String(req.query.date || "").trim();
      const rawFrom = String(req.query.from || "").trim();
      const rawTo = String(req.query.to || "").trim();
      const courierFilter = String(req.query.courierId || "").trim();
      const includeActive = String(req.query.includeActive || "").trim() === "true";

      const dateBounds = rawDate
        ? getSaoPauloDayBoundsIso(rawDate, rawDate)
        : rawFrom
        ? getSaoPauloDayBoundsIso(rawFrom, rawTo || rawFrom)
        : null;

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      const branchIds = Array.from(branchMap.keys());

      if (!ctx.isCourier && branchIds.length === 0) {
        return res.json({ success: true, routes: [] });
      }

      const courierIds = ctx.isCourier
        ? Array.from(
            new Set([ctx.user.id, ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean)])
          )
        : [];

      const applyScope = (q: any) => {
        let scoped = ctx.isCourier
          ? q.in("courier_user_id", courierIds)
          : q.in("origin_tenant_id", branchIds);
        if (!ctx.isCourier && courierFilter && courierFilter !== "all") {
          scoped = scoped.eq("courier_user_id", courierFilter);
        }
        return scoped;
      };

      let query = applyScope(
        supabaseAdmin
          .from("delivery_routes")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(dateBounds ? 150 : 80)
      );

      if (dateBounds) {
        query = query.gte("created_at", dateBounds.startIso).lte("created_at", dateBounds.endIso);
      }

      if (statusFilter === "ACTIVE") {
        query = query.in("status", ["PLANNED", "IN_PROGRESS"]);
      } else if (statusFilter && statusFilter !== "ALL") {
        query = query.eq("status", statusFilter);
      }

      const shouldFetchActiveExtra =
        includeActive &&
        Boolean(dateBounds) &&
        statusFilter !== "COMPLETED" &&
        statusFilter !== "CANCELLED";

      const [mainRes, activeExtraRes] = await Promise.all([
        query,
        shouldFetchActiveExtra
          ? applyScope(
              supabaseAdmin
                .from("delivery_routes")
                .select("*")
                .in("status", ["PLANNED", "IN_PROGRESS"])
                .order("created_at", { ascending: false })
                .limit(30)
            )
          : Promise.resolve({ data: null } as any),
      ]);

      const { data: rawRoutes, error: rErr } = mainRes;
      if (rErr) {
        if (isMissingTableOrColError(rErr)) {
          return res.json({ success: true, routes: [], schemaPending: true });
        }
        throw rErr;
      }

      let mergedRoutes: any[] = rawRoutes || [];
      const activeExtra = activeExtraRes?.data;
      if (Array.isArray(activeExtra) && activeExtra.length > 0) {
        const byId = new Map<string, any>();
        for (const r of [...activeExtra, ...mergedRoutes]) {
          if (!byId.has(r.id)) byId.set(r.id, r);
        }
        mergedRoutes = Array.from(byId.values());
      }

      const enriched = await enrichRoutesWithStopsAndOrders(supabaseAdmin, mergedRoutes, branchMap);
      const queriesMs = Math.max(0, Date.now() - queriesStartMs);

      applyPerfHeadersAndLog(
        res,
        "routes",
        {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs: Date.now() - reqStartMs,
        },
        { routes: enriched.length }
      );

      return res.json({ success: true, routes: enriched });
    } catch (err: any) {
      console.error("[DeliveryHub ListRoutes Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao listar rotas." });
    }
  });

  // 6. Criar Rota e Atribuir ao Motoboy
  app.post("/api/v1/delivery-hub/routes", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Motoboy não pode criar rotas." });
      }

      const originTenantId = String(req.body?.originTenantId || ctx.requestedTenant.id).trim();
      const courierUserId = String(req.body?.courierUserId || "").trim() || null;
      const stopsInput = Array.isArray(req.body?.stops) ? req.body.stops : [];
      if (stopsInput.length === 0) {
        return res.status(400).json({ success: false, error: "Selecione ao menos 1 pedido para criar a rota." });
      }

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      if (req.body?.originTenantId && !branchMap.has(originTenantId)) {
        return res.status(403).json({ success: false, error: "Filial de origem não pertence à rede autorizada." });
      }
      const originBranch = branchMap.get(originTenantId) || ctx.authorizedBranches[0];

      for (const s of stopsInput) {
        const stopTenantId = String(s.tenantId || originBranch.id).trim();
        if (!branchMap.has(stopTenantId)) {
          return res.status(403).json({ success: false, error: "Parada informada não pertence às filiais autorizadas desta rede." });
        }
      }

      let courierName = String(req.body?.courierName || "").trim();
      let courierPhone = String(req.body?.courierPhone || "").trim();
      let courierDefaultFee = Number(req.body?.defaultCourierFee) || 0;
      let courierTuId: string | null = null;
      let courierSupabaseUserId: string | null = null;

      if (courierUserId) {
        const { data: courierTu } = await supabaseAdmin
          .from("tenant_users")
          .select("*")
          .or(`id.eq.${courierUserId},supabase_user_id.eq.${courierUserId}`)
          .in("tenant_id", Array.from(branchMap.keys()))
          .limit(1)
          .maybeSingle();
        if (courierTu) {
          courierTuId = String(courierTu.id);
          courierSupabaseUserId = courierTu.supabase_user_id ? String(courierTu.supabase_user_id) : null;
          courierName = courierTu.name || courierName;
          courierPhone = courierTu.phone || courierPhone;
          if (!courierDefaultFee && courierTu.default_delivery_fee) {
            courierDefaultFee = Number(courierTu.default_delivery_fee) || 0;
          }
          if (!courierPhone && courierTu.supabase_user_id) {
            try {
              const { data: authU } = await supabaseAdmin.auth.admin.getUserById(courierTu.supabase_user_id);
              courierPhone = String(authU?.user?.user_metadata?.phone || courierPhone || "");
            } catch (_) {}
          }
        }
      }

      // Anti-duplicação: verifica motoboy anterior dos pedidos antes de atualizar
      const targetCourierIds = new Set<string>(
        [courierUserId, courierTuId, courierSupabaseUserId].filter(Boolean).map(String)
      );
      const previousCourierByOrderKey = new Map<string, string>();
      try {
        const checkOrderIds = Array.from(
          new Set(stopsInput.map((s: any) => String(s.orderId || "").trim()).filter(Boolean))
        );
        const checkTenantIds = Array.from(
          new Set(stopsInput.map((s: any) => String(s.tenantId || originBranch.id).trim()).filter(Boolean))
        );
        if (checkOrderIds.length > 0 && checkTenantIds.length > 0) {
          const { data: prevOrders } = await supabaseAdmin
            .from("orders")
            .select("id, tenant_id, assigned_courier_id, customer")
            .in("tenant_id", checkTenantIds)
            .in("id", checkOrderIds);
          for (const po of prevOrders || []) {
            const prevCid = String(
              po.assigned_courier_id || po.customer?._deliveryHub?.assignedCourierId || ""
            ).trim();
            if (prevCid) {
              previousCourierByOrderKey.set(`${po.tenant_id}::${po.id}`, prevCid);
            }
          }
        }
      } catch (_) {}

      const rawDuration = req.body?.estimatedDurationMin ?? req.body?.estimatedDurationMinutes;
      const routeInsertPayload = {
        network_key: ctx.networkKey,
        origin_tenant_id: originBranch.id,
        courier_user_id: courierUserId,
        courier_name: courierName || "Motoboy",
        courier_phone: courierPhone || null,
        status: "PLANNED",
        total_distance_km: Number.isFinite(Number(req.body?.totalDistanceKm)) ? Number(req.body.totalDistanceKm) : null,
        estimated_duration_min: Number.isFinite(Number(rawDuration))
          ? Math.round(Number(rawDuration))
          : null,
        google_maps_url: String(req.body?.googleMapsUrl || "").trim() || null,
        created_by: String(ctx.user.email || ctx.user.id),
      };

      const { data: createdRoute, error: routeErr } = await supabaseAdmin
        .from("delivery_routes")
        .insert(routeInsertPayload)
        .select("*")
        .single();

      if (routeErr) {
        if (isMissingTableOrColError(routeErr)) {
          return res.status(400).json({
            success: false,
            error: "Execute a migration SQL delivery_hub_stage1.sql no Supabase antes de criar rotas.",
          });
        }
        throw routeErr;
      }

      const stopRowsToInsert = stopsInput.map((s: any, idx: number) => ({
        route_id: createdRoute.id,
        order_id: String(s.orderId).trim(),
        tenant_id: String(s.tenantId || originBranch.id).trim(),
        stop_order: Number(s.stopOrder) || idx + 1,
        is_priority: Boolean(s.isPriority ?? s.isPriorityFirst),
        status: "PENDING",
        courier_fee: Number.isFinite(Number(s.courierFee)) ? Number(s.courierFee) : courierDefaultFee,
        lat: Number.isFinite(Number(s.lat)) ? Number(s.lat) : null,
        lng: Number.isFinite(Number(s.lng)) ? Number(s.lng) : null,
      }));

      const { error: stopsErr } = await supabaseAdmin
        .from("delivery_route_stops")
        .insert(stopRowsToInsert);
      if (stopsErr) throw stopsErr;

      // Atualiza referência nos pedidos
      for (const st of stopRowsToInsert) {
        await safeUpdateOrderHubRow(
          supabaseAdmin,
          st.order_id,
          st.tenant_id,
          {
            assigned_route_id: createdRoute.id,
            assigned_courier_id: courierUserId,
            assigned_courier_name: courierName || "Motoboy",
          },
          {
            assignedRouteId: createdRoute.id,
            assignedCourierId: courierUserId,
            assignedCourierName: courierName || "Motoboy",
          }
        );
      }

      if (courierUserId) {
        await syncCourierLocationStatus(
          supabaseAdmin,
          [courierUserId, ...(courierTuId ? [courierTuId] : [])],
          Array.from(branchMap.keys()),
          ctx.networkKey
        );
      }

      const enrichedList = await enrichRoutesWithStopsAndOrders(supabaseAdmin, [createdRoute], branchMap);
      const fullRoute = enrichedList[0];

      // Filtra apenas pedidos cujo motoboy foi efetivamente atribuído ou alterado (anti-duplicação)
      const newlyAssignedStops = (fullRoute.stops || []).filter((st: any) => {
        if (!courierUserId) return false;
        const prevCid = previousCourierByOrderKey.get(`${st.tenant_id}::${st.order_id}`) || "";
        return !prevCid || !targetCourierIds.has(prevCid);
      });

      let courierNotification: {
        sent: boolean;
        reason?: CourierWhatsappNotifyReason;
      } = {
        sent: false,
        reason: courierUserId ? "already_assigned" : "missing_phone",
      };

      let waText = "";
      const cleanCourierWa = normalizeBrWaNumber(courierPhone);

      if (courierUserId && newlyAssignedStops.length > 0) {
        // Consolida em 1 única mensagem por loja (storeId) na mesma requisição
        const ordersByStoreId = new Map<string, any[]>();
        for (const st of newlyAssignedStops) {
          const stStoreId = String(st.tenant_id || originBranch.id).trim();
          const list = ordersByStoreId.get(stStoreId) || [];
          const ordPayload = st.order
            ? { ...st.order, requiresPrescription: Boolean(st.requiresPrescription) }
            : { id: st.order_id, tenantId: stStoreId, requiresPrescription: Boolean(st.requiresPrescription) };
          list.push(ordPayload);
          ordersByStoreId.set(stStoreId, list);
        }

        const authorizedBranchIds = Array.from(branchMap.keys());
        let anySent = false;
        let firstReason: CourierWhatsappNotifyReason | undefined = undefined;

        for (const [stStoreId, storeOrders] of Array.from(ordersByStoreId.entries())) {
          const storeBr = branchMap.get(stStoreId) || originBranch;
          const notifyRes = await notifyCourierAssignedViaWhatsApp(supabaseAdmin, {
            storeId: stStoreId,
            storeName: String(storeBr?.name || originBranch.name || "Farmácia"),
            originStoreId: String(originBranch.id),
            courierId: courierUserId,
            orders: storeOrders,
            notes: req.body?.notes ? String(req.body.notes) : null,
            googleMapsUrl: fullRoute.google_maps_url || null,
            authorizedBranchIds,
          });
          if (!waText && notifyRes.messageText) {
            waText = notifyRes.messageText;
          }
          if (notifyRes.sent) {
            anySent = true;
          } else if (!firstReason && notifyRes.reason) {
            firstReason = notifyRes.reason;
          }
        }

        courierNotification = anySent
          ? { sent: true }
          : { sent: false, reason: firstReason || "send_failed" };
      }

      if (!waText) {
        waText = buildCourierAssignmentWhatsappMessage({
          storeName: String(originBranch.name || "Farmácia"),
          orders: (fullRoute.stops || []).map((st: any) =>
            st.order
              ? { ...st.order, requiresPrescription: Boolean(st.requiresPrescription) }
              : { id: st.order_id, tenantId: st.tenant_id }
          ),
          notes: req.body?.notes ? String(req.body.notes) : null,
          googleMapsUrl: fullRoute.google_maps_url || null,
        });
      }

      const whatsappAutoSent = courierNotification.sent;
      const whatsappFallbackUrl = cleanCourierWa
        ? `https://api.whatsapp.com/send?phone=${cleanCourierWa}&text=${encodeURIComponent(waText)}`
        : `https://api.whatsapp.com/send?text=${encodeURIComponent(waText)}`;

      return res.status(201).json({
        success: true,
        route: fullRoute,
        whatsappText: waText,
        whatsappAutoSent,
        whatsappFallbackUrl,
        courierNotification,
      });
    } catch (err: any) {
      console.error("[DeliveryHub CreateRoute Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao criar rota." });
    }
  });

  // 7. Reordenar paradas de rota PLANNED manualmente
  app.patch("/api/v1/delivery-hub/routes/:routeId/reorder", async (req: Request, res: Response) => {
    try {
      const routeId = String(req.params.routeId || "").trim();
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      if (auth.ctx.isCourier) return res.status(403).json({ success: false, error: "Apenas gestores podem reordenar." });

      const branchSet = new Set(auth.ctx.authorizedBranches.map((b: any) => String(b.id)));
      const { data: existingRoute } = await supabaseAdmin
        .from("delivery_routes")
        .select("id, origin_tenant_id")
        .eq("id", routeId)
        .maybeSingle();
      if (!existingRoute || !branchSet.has(String(existingRoute.origin_tenant_id))) {
        return res.status(403).json({ success: false, error: "Rota não pertence às filiais autorizadas." });
      }

      const orderedStopIds = Array.isArray(req.body?.orderedStopIds) ? req.body.orderedStopIds : [];
      for (let i = 0; i < orderedStopIds.length; i++) {
        await supabaseAdmin
          .from("delivery_route_stops")
          .update({ stop_order: i + 1 })
          .eq("id", orderedStopIds[i])
          .eq("route_id", routeId);
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Erro ao reordenar rota." });
    }
  });

  // 8. Cancelar rota PLANNED
  app.delete("/api/v1/delivery-hub/routes/:routeId", async (req: Request, res: Response) => {
    try {
      const routeId = String(req.params.routeId || "").trim();
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      if (auth.ctx.isCourier) return res.status(403).json({ success: false, error: "Sem permissão para cancelar rota." });

      const branchSet = new Set(auth.ctx.authorizedBranches.map((b: any) => String(b.id)));
      const { data: existingRoute } = await supabaseAdmin
        .from("delivery_routes")
        .select("id, origin_tenant_id, courier_user_id")
        .eq("id", routeId)
        .maybeSingle();
      if (!existingRoute || !branchSet.has(String(existingRoute.origin_tenant_id))) {
        return res.status(403).json({ success: false, error: "Rota não pertence às filiais autorizadas." });
      }

      const { data: stops } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("order_id, tenant_id")
        .eq("route_id", routeId);

      await supabaseAdmin
        .from("delivery_routes")
        .update({ status: "CANCELLED" })
        .eq("id", routeId);

      for (const st of stops || []) {
        await safeUpdateOrderHubRow(
          supabaseAdmin,
          st.order_id,
          st.tenant_id,
          { assigned_route_id: null, assigned_courier_id: null, assigned_courier_name: null },
          { assignedRouteId: null, assignedCourierId: null, assignedCourierName: null }
        );
      }

      if (existingRoute.courier_user_id) {
        const branchIds = auth.ctx.authorizedBranches.map((b: any) => String(b.id));
        const { data: tuMatch } = await supabaseAdmin
          .from("tenant_users")
          .select("id, supabase_user_id")
          .or(`id.eq.${existingRoute.courier_user_id},supabase_user_id.eq.${existingRoute.courier_user_id}`)
          .in("tenant_id", branchIds);
        const cIds = [
          String(existingRoute.courier_user_id),
          ...(tuMatch || []).flatMap((tu: any) => [tu.id, tu.supabase_user_id].filter(Boolean)),
        ];
        await syncCourierLocationStatus(supabaseAdmin, cIds, branchIds, auth.ctx.networkKey);
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Erro ao cancelar rota." });
    }
  });

  // 9. Dar Saída / Iniciar Rota (atualiza stops -> PICKED_UP, orders -> dispatched, Web Push + WhatsApp)
  app.post("/api/v1/delivery-hub/routes/:routeId/start", async (req: Request, res: Response) => {
    try {
      const routeId = String(req.params.routeId || "").trim();
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      const { ctx } = auth;
      const branchSet = new Set(ctx.authorizedBranches.map((b: any) => String(b.id)));

      const { data: route, error: rErr } = await supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .eq("id", routeId)
        .maybeSingle();

      if (rErr || !route) {
        return res.status(404).json({ success: false, error: "Rota não encontrada." });
      }
      if (!branchSet.has(String(route.origin_tenant_id)) || !isOrderMatchesCourier(route, ctx)) {
        return res.status(403).json({ success: false, error: "Sem permissão para iniciar esta rota." });
      }
      if (route.status === "CANCELLED" || route.status === "COMPLETED") {
        return res.status(400).json({ success: false, error: "Esta rota já foi finalizada ou cancelada." });
      }

      const nowIso = new Date().toISOString();
      await supabaseAdmin
        .from("delivery_routes")
        .update({ status: "IN_PROGRESS", started_at: route.started_at || nowIso })
        .eq("id", routeId);

      await supabaseAdmin
        .from("delivery_route_stops")
        .update({ status: "PICKED_UP", picked_up_at: nowIso })
        .eq("route_id", routeId)
        .eq("status", "PENDING");

      const { data: stops } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("*")
        .eq("route_id", routeId);

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));

      // Atualiza automaticamente courier_locations para IN_ROUTE
      const routeCourierIds = [
        ...(route.courier_user_id ? [String(route.courier_user_id)] : []),
        ctx.user.id,
        ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean),
      ];
      await syncCourierLocationStatus(
        supabaseAdmin,
        routeCourierIds,
        ctx.allNetworkBranches.map((b: any) => String(b.id)),
        ctx.networkKey
      );

      // Atualiza pedidos para "dispatched" e dispara notificações não-bloqueantes
      const dispatchedOrdersForNotify: Array<{ order: any; branch: any }> = [];
      for (const st of stops || []) {
        const { data: ord } = await supabaseAdmin
          .from("orders")
          .select("*")
          .eq("id", st.order_id)
          .eq("tenant_id", st.tenant_id)
          .maybeSingle();

        if (ord) {
          if (st.status === "DELIVERED" || isDbOrderAlreadyDelivered(ord)) {
            // Nunca reverte um pedido já entregue de volta para dispatched/em rota
            continue;
          }
          const prevStatus = String(ord.status || "").toLowerCase();
          await safeUpdateOrderHubRow(
            supabaseAdmin,
            ord.id,
            ord.tenant_id,
            {
              status: "dispatched",
              delivery_status: "in_route",
              assigned_route_id: routeId,
              assigned_courier_id: route.courier_user_id || null,
              assigned_courier_name: route.courier_name || "Motoboy",
            },
            {
              assignedRouteId: routeId,
              assignedCourierId: route.courier_user_id || null,
              assignedCourierName: route.courier_name || "Motoboy",
              deliveryStatus: "PICKED_UP",
              pickedUpAt: nowIso,
            }
          );
          if (prevStatus !== "dispatched") {
            dispatchedOrdersForNotify.push({ order: ord, branch: branchMap.get(String(ord.tenant_id)) });
          }
        }
      }

      // Disparo assíncrono não-bloqueante (Web Push + WhatsApp via instância compartilhada)
      if (dispatchedOrdersForNotify.length > 0) {
        void (async () => {
          for (const entry of dispatchedOrdersForNotify) {
            const ord = entry.order;
            const br = entry.branch || ctx.requestedTenant;
            const cust = ord.customer || {};
            const slug = String(br?.slug || br?.id || ord.tenant_id).trim();
            try {
              await sendOrderDispatchedPush(supabaseAdmin, {
                tenantId: ord.tenant_id,
                orderId: String(ord.id),
                customerPhone: cust.phone || "",
                customerName: cust.name || "",
                tenantName: br?.name || "Nossa Farmácia",
                tenantSlug: slug,
                deliveryMode: ord.delivery_mode || "delivery",
              });
            } catch (_) {}

            const custWa = normalizeBrWaNumber(cust.phone);
            if (custWa.length >= 12) {
              try {
                const inst = await evolutionApiService.resolveConnectedInstanceForSending({ storeId: ord.tenant_id });
                if (inst?.instance_name && !isExclusiveInstanceName(inst.instance_name)) {
                  const courierLabel = route.courier_name ? ` com nosso motoboy *${route.courier_name}*` : "";
                  const msg =
                    `🛵 Olá, *${cust.name || "cliente"}*! Seu pedido *#${ord.id}* da *${br?.name || "Farmácia"}* ` +
                    `acabou de sair para entrega${courierLabel}. Em breve estará aí!`;
                  const resWa = await evolutionApiService.sendTextMessage(inst.instance_name, custWa, msg, {
                    linkPreview: false,
                  });
                  const sentId = resWa?.data?.key?.id || resWa?.data?.id;
                  if (sentId) {
                    botSentMessageIds.add(String(sentId).trim());
                    registerBotSentMessage(String(sentId).trim(), undefined, custWa);
                  }
                }
              } catch (_) {}
            }
          }
        })();
      }

      return res.json({ success: true, routeId, status: "IN_PROGRESS", startedAt: nowIso });
    } catch (err: any) {
      console.error("[DeliveryHub StartRoute Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao iniciar rota." });
    }
  });

  // 10. Confirmar Entrega de Parada
  app.post("/api/v1/delivery-hub/stops/:stopId/complete", async (req: Request, res: Response) => {
    try {
      const stopId = String(req.params.stopId || "").trim();
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      const { ctx } = auth;

      const branchSet = new Set(ctx.authorizedBranches.map((b: any) => String(b.id)));
      const { data: stop, error: sErr } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("*")
        .eq("id", stopId)
        .maybeSingle();

      if (sErr || !stop) return res.status(404).json({ success: false, error: "Parada não encontrada." });
      if (!branchSet.has(String(stop.tenant_id))) {
        return res.status(403).json({ success: false, error: "Parada não pertence às filiais autorizadas." });
      }

      const { data: route } = await supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .eq("id", stop.route_id)
        .maybeSingle();

      if (!route || !branchSet.has(String(route.origin_tenant_id)) || !isOrderMatchesCourier(route, ctx)) {
        return res.status(403).json({ success: false, error: "Sem permissão para dar baixa nesta parada." });
      }

      const { data: ord } = await supabaseAdmin
        .from("orders")
        .select("*")
        .eq("id", stop.order_id)
        .eq("tenant_id", stop.tenant_id)
        .maybeSingle();

      const needsPrescription = isOrderControlledOrPrescription(ord);
      const prescriptionCollected = Boolean(req.body?.prescriptionCollected);
      if (needsPrescription && !prescriptionCollected) {
        return res.status(400).json({
          success: false,
          error: "Este pedido exige retenção de receita médica (SNGPC). Confirme o recolhimento da receita antes de finalizar.",
        });
      }

      const nowIso = new Date().toISOString();
      const deliveryNotes = String(req.body?.deliveryNotes || "").trim() || null;
      const proofPhotoUrl = String(req.body?.proofPhotoUrl || "").trim() || null;

      await supabaseAdmin
        .from("delivery_route_stops")
        .update({
          status: "DELIVERED",
          delivered_at: nowIso,
          prescription_collected: prescriptionCollected,
          delivery_notes: deliveryNotes,
          proof_photo_url: proofPhotoUrl,
          failure_reason: null,
        })
        .eq("id", stopId);

      const resolvedCourierName =
        String(
          route.courier_name ||
            ord?.assigned_courier_name ||
            ord?.customer?._deliveryHub?.assignedCourierName ||
            ctx.user?.name ||
            ""
        ).trim() || undefined;

      const resolvedOrderId = String(ord?.id || stop.order_id || "").trim();
      const resolvedOrderTenantId = String(ord?.tenant_id || stop.tenant_id || "").trim();
      let orderSyncResult = { statusUpdated: false, usedConstraintFallback: false };

      if (resolvedOrderId && resolvedOrderTenantId) {
        orderSyncResult = await safeUpdateOrderHubRow(
          supabaseAdmin,
          resolvedOrderId,
          resolvedOrderTenantId,
          {
            status: "delivered",
            delivery_status: "delivered",
            delivered_at: nowIso,
            entrega_finalizada: true,
            delivery_failure_reason: null,
            ...(resolvedCourierName ? { assigned_courier_name: resolvedCourierName } : {}),
          },
          {
            deliveryStatus: "DELIVERED",
            deliveredAt: nowIso,
            ...(resolvedCourierName ? { assignedCourierName: resolvedCourierName } : {}),
            prescriptionCollected,
            deliveryNotes,
            deliveryFailureReason: null,
          }
        );
      }

      // Verifica se todas as paradas da rota foram resolvidas
      const { data: allStops } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("status")
        .eq("route_id", stop.route_id);
      const allResolved = (allStops || []).every((st: any) => st.status === "DELIVERED" || st.status === "FAILED");
      if (allResolved) {
        await supabaseAdmin
          .from("delivery_routes")
          .update({ status: "COMPLETED", completed_at: nowIso })
          .eq("id", stop.route_id);

        const cIds = [
          ...(route.courier_user_id ? [String(route.courier_user_id)] : []),
          ctx.user.id,
          ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean),
        ];
        await syncCourierLocationStatus(
          supabaseAdmin,
          cIds,
          ctx.allNetworkBranches.map((b: any) => String(b.id)),
          ctx.networkKey
        );
      }

      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.json({
        success: true,
        stopId,
        orderId: resolvedOrderId || stop.order_id,
        status: "DELIVERED",
        orderStatus: orderSyncResult.statusUpdated ? "delivered" : (ord?.status || "delivered"),
        deliveredAt: nowIso,
        routeCompleted: allResolved,
      });
    } catch (err: any) {
      console.error("[DeliveryHub CompleteStop Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao confirmar entrega." });
    }
  });

  // 11. Registrar Ocorrência / Não Entregue
  app.post("/api/v1/delivery-hub/stops/:stopId/fail", async (req: Request, res: Response) => {
    try {
      const stopId = String(req.params.stopId || "").trim();
      const failureReason = String(req.body?.failureReason || "").trim();
      if (!failureReason) {
        return res.status(400).json({ success: false, error: "Informe o motivo da ocorrência." });
      }

      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      const { ctx } = auth;

      const branchSet = new Set(ctx.authorizedBranches.map((b: any) => String(b.id)));
      const { data: stop } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("*")
        .eq("id", stopId)
        .maybeSingle();
      if (!stop) return res.status(404).json({ success: false, error: "Parada não encontrada." });
      if (!branchSet.has(String(stop.tenant_id))) {
        return res.status(403).json({ success: false, error: "Parada não pertence às filiais autorizadas." });
      }

      const { data: route } = await supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .eq("id", stop.route_id)
        .maybeSingle();
      if (!route || !branchSet.has(String(route.origin_tenant_id)) || !isOrderMatchesCourier(route, ctx)) {
        return res.status(403).json({ success: false, error: "Sem permissão para registrar ocorrência nesta parada." });
      }

      if (String(stop.status || "").toUpperCase() === "DELIVERED") {
        return res.status(409).json({
          success: false,
          error: "Esta parada já foi confirmada como entregue e não pode receber ocorrência.",
        });
      }

      const nowIso = new Date().toISOString();
      const deliveryNotes = String(req.body?.deliveryNotes || "").trim() || null;

      await supabaseAdmin
        .from("delivery_route_stops")
        .update({
          status: "FAILED",
          failure_reason: failureReason,
          delivery_notes: deliveryNotes,
        })
        .eq("id", stopId);

      await safeUpdateOrderHubRow(
        supabaseAdmin,
        stop.order_id,
        stop.tenant_id,
        { delivery_failure_reason: failureReason },
        {
          deliveryStatus: "FAILED",
          deliveryFailureReason: failureReason,
          deliveryNotes,
          failedAt: nowIso,
        }
      );

      const { data: allStops } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("status")
        .eq("route_id", stop.route_id);
      const allResolved = (allStops || []).every((st: any) => st.status === "DELIVERED" || st.status === "FAILED");
      if (allResolved) {
        await supabaseAdmin
          .from("delivery_routes")
          .update({ status: "COMPLETED", completed_at: nowIso })
          .eq("id", stop.route_id);

        const cIds = [
          ...(route.courier_user_id ? [String(route.courier_user_id)] : []),
          ctx.user.id,
          ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean),
        ];
        await syncCourierLocationStatus(
          supabaseAdmin,
          cIds,
          ctx.allNetworkBranches.map((b: any) => String(b.id)),
          ctx.networkKey
        );
      }

      return res.json({ success: true, stopId, status: "FAILED", routeCompleted: allResolved });
    } catch (err: any) {
      console.error("[DeliveryHub FailStop Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao registrar ocorrência." });
    }
  });

  // 12. Atualizar comissão/taxa do motoboy por parada (Acerto de Turno)
  app.patch("/api/v1/delivery-hub/stops/:stopId/fee", async (req: Request, res: Response) => {
    try {
      const stopId = String(req.params.stopId || "").trim();
      const fee = Number(req.body?.courierFee);
      if (!Number.isFinite(fee) || fee < 0) {
        return res.status(400).json({ success: false, error: "Valor de taxa inválido." });
      }

      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      if (auth.ctx.isCourier) return res.status(403).json({ success: false, error: "Apenas gestores podem ajustar comissão." });

      const branchSet = new Set(auth.ctx.authorizedBranches.map((b: any) => String(b.id)));
      const { data: existingStop } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("id, tenant_id")
        .eq("id", stopId)
        .maybeSingle();
      if (!existingStop || !branchSet.has(String(existingStop.tenant_id))) {
        return res.status(403).json({ success: false, error: "Parada não pertence às filiais autorizadas." });
      }

      const { error } = await supabaseAdmin
        .from("delivery_route_stops")
        .update({ courier_fee: Number(fee.toFixed(2)) })
        .eq("id", stopId);
      if (error) throw error;

      return res.json({ success: true, stopId, courierFee: Number(fee.toFixed(2)) });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Erro ao atualizar taxa." });
    }
  });

  // 13. Acerto de Turno / Resumo por Filial (e resumo individual do Motoboy)
  app.get("/api/v1/delivery-hub/reconciliation", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) return res.status(auth.status).json({ success: false, error: auth.error });
      const { ctx } = auth;

      const dateStr = String(req.query.date || new Date().toISOString().split("T")[0]).trim();
      const filterCourierId = String(req.query.courierId || "all").trim();
      const filterBranchId = String(req.query.branchId || "all").trim();

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));

      let routesQuery = supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .neq("status", "CANCELLED")
        .order("created_at", { ascending: false })
        .limit(300);

      if (ctx.isCourier) {
        const courierIds = Array.from(
          new Set([ctx.user.id, ...ctx.tenantUserRows.map((tu: any) => String(tu.id)).filter(Boolean)])
        );
        routesQuery = routesQuery.in("courier_user_id", courierIds);
      } else {
        routesQuery = routesQuery.in("origin_tenant_id", Array.from(branchMap.keys()));
      }

      const { data: rawRoutes, error: rErr } = await routesQuery;
      if (rErr) {
        if (isMissingTableOrColError(rErr)) {
          return res.json({ success: true, date: dateStr, branches: [], summary: {}, stops: [] });
        }
        throw rErr;
      }

      let dayRoutes = (rawRoutes || []).filter(
        (r: any) => String(r.created_at || "").split("T")[0] === dateStr
      );

      if (!ctx.isCourier && filterCourierId && filterCourierId !== "all") {
        dayRoutes = dayRoutes.filter((r: any) => String(r.courier_user_id || "") === filterCourierId);
      }

      const enrichedRoutes = await enrichRoutesWithStopsAndOrders(supabaseAdmin, dayRoutes, branchMap);

      const branchSummaryMap = new Map<string, any>();
      const stopsList: any[] = [];

      const totals = {
        totalStops: 0,
        deliveredCount: 0,
        failedCount: 0,
        pendingCount: 0,
        pixTotal: 0,
        pixPaidTotal: 0,
        pixOnDeliveryTotal: 0,
        cardTotal: 0,
        cashTotal: 0,
        mercadoPagoTotal: 0,
        otherTotal: 0,
        prescriptionsCollected: 0,
        courierFeeTotal: 0,
      };

      for (const route of enrichedRoutes) {
        for (const st of route.stops || []) {
          const bId = String(st.tenant_id);
          if (!branchMap.has(bId)) continue;
          if (filterBranchId !== "all" && bId !== filterBranchId) continue;
          const br = branchMap.get(bId);
          if (!branchSummaryMap.has(bId)) {
            branchSummaryMap.set(bId, {
              branchId: bId,
              branchName: br?.name || st.branchName || "Filial",
              branchColor: br?.primary_color || "#059669",
              totalStops: 0,
              deliveredCount: 0,
              failedCount: 0,
              pendingCount: 0,
              pixTotal: 0,
              pixPaidTotal: 0,
              pixOnDeliveryTotal: 0,
              cardTotal: 0,
              cashTotal: 0,
              mercadoPagoTotal: 0,
              prescriptionsCollected: 0,
              courierFeeTotal: 0,
            });
          }

          const bEntry = branchSummaryMap.get(bId);
          const ord = st.order;
          const orderTotal = Number(ord?.total) || 0;
          const fee = Number(st.courier_fee) || 0;
          const pm = String(ord?.customer?.paymentMethod || "Pix").toLowerCase();
          const pixState = getOrderPixPaymentState(ord);

          bEntry.totalStops += 1;
          totals.totalStops += 1;

          if (st.status === "DELIVERED") {
            bEntry.deliveredCount += 1;
            totals.deliveredCount += 1;
            bEntry.courierFeeTotal += fee;
            totals.courierFeeTotal += fee;

            if (pm.includes("dinheiro")) {
              bEntry.cashTotal += orderTotal;
              totals.cashTotal += orderTotal;
            } else if (pm.includes("cart") || pm.includes("créd") || pm.includes("déb") || pm.includes("maq")) {
              bEntry.cardTotal += orderTotal;
              totals.cardTotal += orderTotal;
            } else if (pm.includes("mercado")) {
              bEntry.mercadoPagoTotal += orderTotal;
              totals.mercadoPagoTotal += orderTotal;
            } else if (pixState.isPix && pixState.isOnDelivery) {
              // Pix na entrega: separado do dinheiro em espécie e separado do Pix já pago
              bEntry.pixOnDeliveryTotal += orderTotal;
              totals.pixOnDeliveryTotal += orderTotal;
            } else {
              bEntry.pixTotal += orderTotal;
              bEntry.pixPaidTotal += orderTotal;
              totals.pixTotal += orderTotal;
              totals.pixPaidTotal += orderTotal;
            }

            if (st.prescription_collected) {
              bEntry.prescriptionsCollected += 1;
              totals.prescriptionsCollected += 1;
            }
          } else if (st.status === "FAILED") {
            bEntry.failedCount += 1;
            totals.failedCount += 1;
          } else {
            bEntry.pendingCount += 1;
            totals.pendingCount += 1;
          }

          stopsList.push({
            stopId: st.id,
            routeId: route.id,
            courierUserId: route.courier_user_id,
            courierName: route.courier_name || "Motoboy",
            branchId: bId,
            branchName: bEntry.branchName,
            branchColor: bEntry.branchColor,
            orderId: st.order_id,
            customerName: ord?.customer?.name || "Cliente",
            paymentMethod: ord?.customer?.paymentMethod || "Pix",
            pixPaymentMode: pixState.mode || null,
            paymentLabel: pixState.isPix ? pixState.shortLabel : (ord?.customer?.paymentMethod || "Pix"),
            orderTotal,
            courierFee: fee,
            status: st.status,
            prescriptionCollected: Boolean(st.prescription_collected),
            requiresPrescription: Boolean(st.requiresPrescription),
            failureReason: st.failure_reason || null,
            deliveredAt: st.delivered_at || null,
          });
        }
      }

      return res.json({
        success: true,
        date: dateStr,
        branches: Array.from(branchSummaryMap.values()),
        summary: totals,
        stops: stopsList,
      });
    } catch (err: any) {
      console.error("[DeliveryHub Reconciliation Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao calcular acerto." });
    }
  });

  // ============================================================================
  // ETAPA 2: TELEMETRIA GPS DO MOTOBOY + MAPA AO VIVO + PROXIMIDADE + REATRIBUIÇÃO
  // ============================================================================

  // 14. Atualizar posição GPS / status online do Motoboy
  app.post("/api/v1/delivery-hub/courier/location", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (!ctx.isCourier) {
        return res.status(403).json({
          success: false,
          error: "Apenas usuários com perfil de motoboy podem enviar localização GPS.",
        });
      }

      const isOnline = Boolean(req.body?.isOnline);
      const rawLat = req.body?.lat;
      const rawLng = req.body?.lng;
      const hasLatLng =
        rawLat !== undefined &&
        rawLat !== null &&
        rawLat !== "" &&
        rawLng !== undefined &&
        rawLng !== null &&
        rawLng !== "";

      let validLat: number | null = null;
      let validLng: number | null = null;

      if (hasLatLng) {
        const latNum = Number(rawLat);
        const lngNum = Number(rawLng);
        if (
          !Number.isFinite(latNum) ||
          !Number.isFinite(lngNum) ||
          latNum < -90 ||
          latNum > 90 ||
          lngNum < -180 ||
          lngNum > 180 ||
          (latNum === 0 && lngNum === 0)
        ) {
          return res.status(400).json({
            success: false,
            error: "Leitura geográfica inválida descartada.",
          });
        }
        validLat = latNum;
        validLng = lngNum;
      }

      const rawAcc = req.body?.accuracyMeters;
      const accuracyMeters =
        rawAcc !== undefined && rawAcc !== null && Number.isFinite(Number(rawAcc)) && Number(rawAcc) >= 0
          ? Number(Number(rawAcc).toFixed(1))
          : null;

      const rawSpeed = req.body?.speedKmh;
      const speedKmh =
        rawSpeed !== undefined &&
        rawSpeed !== null &&
        Number.isFinite(Number(rawSpeed)) &&
        Number(rawSpeed) >= 0 &&
        Number(rawSpeed) <= 250
          ? Number(Number(rawSpeed).toFixed(1))
          : null;

      const rawHeading = req.body?.heading;
      const heading =
        rawHeading !== undefined &&
        rawHeading !== null &&
        Number.isFinite(Number(rawHeading)) &&
        Number(rawHeading) >= 0 &&
        Number(rawHeading) <= 360
          ? Number(Number(rawHeading).toFixed(1))
          : null;

      const rawBattery = req.body?.batteryLevel;
      const batteryLevel =
        rawBattery !== undefined &&
        rawBattery !== null &&
        Number.isFinite(Number(rawBattery)) &&
        Number(rawBattery) >= 0 &&
        Number(rawBattery) <= 100
          ? Math.round(Number(rawBattery))
          : null;

      const networkBranchIds = ctx.allNetworkBranches.map((b: any) => String(b.id));
      const matchedTu =
        ctx.tenantUserRows.find((tu: any) => networkBranchIds.includes(String(tu.tenant_id || ""))) ||
        ctx.tenantUserRows[0];

      const primaryCourierUuid = isValidUuid(String(matchedTu?.id || ""))
        ? String(matchedTu.id)
        : String(ctx.user.id);
      const courierTenantId = String(matchedTu?.tenant_id || ctx.requestedTenant.id);
      const courierName =
        String(matchedTu?.name || ctx.user.user_metadata?.name || ctx.user.email || "Motoboy").trim();
      const vehicleInfo =
        String(matchedTu?.vehicle_info || ctx.user.user_metadata?.vehicle_info || "").trim() || null;

      const candidateIds = Array.from(
        new Set(
          [
            primaryCourierUuid,
            String(ctx.user.id),
            ...ctx.tenantUserRows.map((tu: any) => String(tu.id || "")).filter(Boolean),
          ].filter(Boolean)
        )
      );

      // Verifica rotas ativas na rede do motoboy
      let activeRouteId: string | null = null;
      let availabilityStatus: "OFFLINE" | "AVAILABLE" | "PLANNED_ROUTE" | "IN_ROUTE" = "OFFLINE";

      try {
        const { data: activeRoutes } = await supabaseAdmin
          .from("delivery_routes")
          .select("id, status, created_at")
          .in("origin_tenant_id", networkBranchIds)
          .in("courier_user_id", candidateIds)
          .in("status", ["IN_PROGRESS", "PLANNED"])
          .order("created_at", { ascending: false });

        const inProgress = (activeRoutes || []).find((r: any) => r.status === "IN_PROGRESS");
        const planned = (activeRoutes || []).find((r: any) => r.status === "PLANNED");
        activeRouteId = inProgress?.id || planned?.id || null;

        if (!isOnline) {
          availabilityStatus = "OFFLINE";
        } else if (inProgress) {
          availabilityStatus = "IN_ROUTE";
        } else if (planned) {
          availabilityStatus = "PLANNED_ROUTE";
        } else {
          availabilityStatus = "AVAILABLE";
        }
      } catch (_) {
        availabilityStatus = isOnline ? "AVAILABLE" : "OFFLINE";
      }

      const nowIso = new Date().toISOString();
      let prevFallback: any = null;
      for (const cid of candidateIds) {
        const fb = courierLocationsFallbackMap.get(cid);
        if (fb) {
          prevFallback = fb;
          break;
        }
      }

      let existingDbRow: any = null;
      try {
        const { data: dbRows } = await supabaseAdmin
          .from("courier_locations")
          .select("*")
          .in("courier_user_id", candidateIds)
          .order("last_ping_at", { ascending: false });
        existingDbRow = Array.isArray(dbRows) && dbRows.length > 0 ? dbRows[0] : null;
      } catch (_) {}

      const resolvedLat = validLat ?? existingDbRow?.lat ?? prevFallback?.lat ?? null;
      const resolvedLng = validLng ?? existingDbRow?.lng ?? prevFallback?.lng ?? null;

      const upsertPayload = {
        courier_user_id: primaryCourierUuid,
        tenant_id: courierTenantId,
        network_key: ctx.networkKey,
        courier_name: courierName,
        vehicle_info: vehicleInfo,
        is_online: isOnline,
        availability_status: availabilityStatus,
        active_route_id: activeRouteId,
        lat: resolvedLat,
        lng: resolvedLng,
        accuracy_meters: validLat !== null ? accuracyMeters : existingDbRow?.accuracy_meters ?? null,
        speed_kmh: validLat !== null ? speedKmh : existingDbRow?.speed_kmh ?? null,
        heading: validLat !== null ? heading : existingDbRow?.heading ?? null,
        battery_level: batteryLevel ?? existingDbRow?.battery_level ?? prevFallback?.battery_level ?? null,
        last_ping_at: nowIso,
        updated_at: nowIso,
      };

      courierLocationsFallbackMap.set(primaryCourierUuid, upsertPayload);
      if (String(ctx.user.id) !== primaryCourierUuid) {
        courierLocationsFallbackMap.delete(String(ctx.user.id));
      }

      try {
        const { error: upsertErr } = await supabaseAdmin
          .from("courier_locations")
          .upsert(upsertPayload, { onConflict: "courier_user_id" });
        if (upsertErr && !isMissingTableOrColError(upsertErr)) {
          console.warn("[DeliveryHub CourierLocation Warning]:", upsertErr.message);
        } else if (String(ctx.user.id) !== primaryCourierUuid) {
          await supabaseAdmin
            .from("courier_locations")
            .delete()
            .eq("courier_user_id", String(ctx.user.id))
            .in("tenant_id", networkBranchIds);
        }
      } catch (dbErr) {
        console.warn("[DeliveryHub CourierLocation Resilient Catch]:", dbErr);
      }

      emitCourierLocationToNetwork({
        courierUserId: primaryCourierUuid,
        supabaseUserId: String(ctx.user.id),
        tenantId: courierTenantId,
        networkKey: ctx.networkKey,
        lat: resolvedLat,
        lng: resolvedLng,
        heading: upsertPayload.heading,
        speedKmh: upsertPayload.speed_kmh,
        accuracyMeters: upsertPayload.accuracy_meters,
        availabilityStatus,
        isOnline,
        lastPingAt: nowIso,
      });

      console.log(
        `[DeliveryGps] courier=${primaryCourierUuid} tenant=${courierTenantId} online=${isOnline} lat=${
          resolvedLat ?? "null"
        } lng=${resolvedLng ?? "null"}`
      );

      return res.json({
        success: true,
        location: upsertPayload,
      });
    } catch (err: any) {
      console.error("[DeliveryHub CourierLocation Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao registrar localização GPS." });
    }
  });

  // 14B. Stream SSE em tempo real de coordenadas dos motoboys da rede (autenticado + isolado por networkKey)
  app.get("/api/v1/delivery-hub/live-stream", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Acesso restrito aos gestores da torre." });
      }
      if (!ctx.networkKey || ctx.authorizedBranches.length === 0) {
        return res.status(403).json({ success: false, error: "Nenhuma filial autorizada para o stream ao vivo." });
      }

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") {
        res.flushHeaders();
      }

      const clientId = `sse_${Date.now()}_${++deliveryLiveSseClientSeq}`;
      const authorizedBranchIds = new Set(ctx.authorizedBranches.map((b: any) => String(b.id)));
      let cleaned = false;

      let clientsSet = deliveryLiveSseClientsByNetwork.get(ctx.networkKey);
      if (!clientsSet) {
        clientsSet = new Set<DeliveryLiveSseClient>();
        deliveryLiveSseClientsByNetwork.set(ctx.networkKey, clientsSet);
      }

      const client: DeliveryLiveSseClient = {
        id: clientId,
        res,
        networkKey: ctx.networkKey,
        authorizedBranchIds,
        heartbeatTimer: setInterval(() => {
          if (cleaned || res.writableEnded || res.destroyed) {
            client.cleanup();
            return;
          }
          try {
            res.write(": ping\n\n");
            if (typeof (res as any).flush === "function") {
              (res as any).flush();
            }
          } catch {
            client.cleanup();
          }
        }, DELIVERY_LIVE_SSE_HEARTBEAT_MS),
        cleanup: () => {
          if (cleaned) return;
          cleaned = true;
          clearInterval(client.heartbeatTimer);
          const setForNet = deliveryLiveSseClientsByNetwork.get(ctx.networkKey);
          if (setForNet) {
            setForNet.delete(client);
            if (setForNet.size === 0) {
              deliveryLiveSseClientsByNetwork.delete(ctx.networkKey);
            }
          }
        },
      };

      clientsSet.add(client);

      req.on("close", client.cleanup);
      res.on("close", client.cleanup);
      res.on("error", client.cleanup);

      res.write(
        `event: connected\ndata: ${JSON.stringify({
          ok: true,
          networkKey: ctx.networkKey,
          serverTime: new Date().toISOString(),
        })}\n\n`
      );
      if (typeof (res as any).flush === "function") {
        (res as any).flush();
      }
    } catch (err: any) {
      if (!res.headersSent) {
        return res
          .status(500)
          .json({ success: false, error: err?.message || "Erro ao iniciar stream ao vivo do mapa." });
      }
      try {
        res.end();
      } catch {
        // Ignore stream termination errors
      }
    }
  });

  // 15. Mapa ao Vivo consolidado da Rede (Filiais + Motoboys + Pedidos ativos + KPIs)
  app.get("/api/v1/delivery-hub/live-map", async (req: Request, res: Response) => {
    const reqStartMs = Date.now();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx, perf: authPerf } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Acesso restrito aos gestores da torre." });
      }

      const queriesStartMs = Date.now();
      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      const branchIds = Array.from(branchMap.keys());

      const todaySp = getSaoPauloDateKey();
      const todayBounds = getSaoPauloDayBoundsIso(todaySp, todaySp);

      // Busca pedidos enxutos (hoje + em aberto), rotas ativas, rotas de hoje, motoboys e GPS EM PARALELO
      const [rawOrders, routesRes, todayRoutesRes, couriersBase, locationsRows] = await Promise.all([
        branchIds.length > 0
          ? fetchLeanOrdersForHub(supabaseAdmin, branchIds, { mode: "today_and_open" })
          : Promise.resolve([]),
        branchIds.length > 0
          ? supabaseAdmin
              .from("delivery_routes")
              .select("*")
              .in("origin_tenant_id", branchIds)
              .in("status", ["PLANNED", "IN_PROGRESS"])
              .order("created_at", { ascending: false })
          : Promise.resolve({ data: [] } as any),
        todayBounds && branchIds.length > 0
          ? supabaseAdmin
              .from("delivery_routes")
              .select("id, courier_user_id")
              .in("origin_tenant_id", branchIds)
              .gte("created_at", todayBounds.startIso)
              .lte("created_at", todayBounds.endIso)
              .limit(200)
          : Promise.resolve({ data: [] } as any),
        fetchCouriersForNetwork(supabaseAdmin, branchIds, { skipActiveCounts: true }),
        fetchCourierLocationsForNetwork(supabaseAdmin, branchIds, ctx.networkKey),
      ]);

      const activeRoutes: any[] = routesRes?.data || [];
      const todayRoutes: any[] = todayRoutesRes?.data || [];
      const activeRouteIds = activeRoutes.map((r: any) => r.id);
      const todayRouteIds = todayRoutes.map((r: any) => r.id).filter(Boolean);
      const unionRouteIds = Array.from(new Set([...activeRouteIds, ...todayRouteIds]));

      let allStopsForLive: any[] = [];
      if (unionRouteIds.length > 0) {
        const { data: stRows } = await supabaseAdmin
          .from("delivery_route_stops")
          .select("*")
          .in("route_id", unionRouteIds)
          .order("stop_order", { ascending: true });
        allStopsForLive = stRows || [];
      }

      const activeRouteIdSet = new Set(activeRouteIds);
      const activeStops = allStopsForLive.filter((s: any) => activeRouteIdSet.has(s.route_id));

      const todayRouteCourierMap = new Map<string, string>();
      for (const r of todayRoutes) {
        if (r.id && r.courier_user_id) todayRouteCourierMap.set(String(r.id), String(r.courier_user_id));
      }
      const todayDeliveredCountByCourier = new Map<string, number>();
      for (const st of allStopsForLive) {
        if (st.status === "DELIVERED") {
          const cid = todayRouteCourierMap.get(String(st.route_id));
          if (cid) {
            todayDeliveredCountByCourier.set(cid, (todayDeliveredCountByCourier.get(cid) || 0) + 1);
          }
        }
      }
      const queriesMs = Math.max(0, Date.now() - queriesStartMs);

      const stopByOrderKey = new Map<string, { stop: any; route: any }>();
      const routeById = new Map<string, any>();
      activeRoutes.forEach((r) => routeById.set(r.id, r));

      const stopsByRoute = new Map<string, any[]>();
      for (const s of activeStops) {
        const list = stopsByRoute.get(s.route_id) || [];
        list.push(s);
        stopsByRoute.set(s.route_id, list);

        const route = routeById.get(s.route_id);
        if (route && route.status !== "CANCELLED") {
          const key = `${s.tenant_id}::${s.order_id}`;
          if (!stopByOrderKey.has(key)) {
            stopByOrderKey.set(key, { stop: s, route });
          }
        }
      }

      const orderLookup = new Map<string, any>();
      for (const o of rawOrders) {
        orderLookup.set(`${o.tenant_id}::${o.id}`, o);
      }

      // Geocodifica filiais sem coordenadas (com cache e persistência não-bloqueante)
      const branchStats = new Map<string, { readyCount: number; inRouteCount: number }>();
      branchIds.forEach((id) => branchStats.set(id, { readyCount: 0, inRouteCount: 0 }));

      const nowMs = Date.now();
      let slaBreachedCount = 0;
      let failedCount = 0;
      const geocodeQueueOrders: Array<{ order: any; address: string }> = [];

      const activeMapOrders: any[] = [];

      for (const o of rawOrders) {
        const br = branchMap.get(String(o.tenant_id));
        const stopEntry = stopByOrderKey.get(`${o.tenant_id}::${o.id}`);
        const activeStop = stopEntry?.stop || null;
        const activeRoute = stopEntry?.route || null;

        const readyAt = o.ready_for_pickup_at || o.customer?._deliveryHub?.readyForPickupAt || undefined;
        const failureReason =
          activeStop?.failure_reason ||
          o.delivery_failure_reason ||
          o.customer?._deliveryHub?.deliveryFailureReason ||
          undefined;
        const isDelivered =
          activeStop?.status === "DELIVERED" ||
          isDbOrderAlreadyDelivered(o);

        let hubStage: "preparing" | "ready" | "in_route" | "delivered" | "failed" = "preparing";
        if (activeStop?.status === "FAILED" || (failureReason && !isDelivered && activeRoute?.status !== "IN_PROGRESS")) {
          hubStage = "failed";
        } else if (isDelivered) {
          hubStage = "delivered";
        } else if (
          o.status === "dispatched" ||
          activeRoute?.status === "IN_PROGRESS" ||
          activeRoute?.status === "PLANNED"
        ) {
          hubStage = "in_route";
        } else if (readyAt || o.status === "confirmed") {
          hubStage = "ready";
        }

        if (hubStage === "failed") {
          const todayStr = getSaoPauloDateKey();
          const oDate = getSaoPauloDateKey(o.date || o.created_at);
          if (oDate === todayStr) failedCount += 1;
        }

        if (hubStage === "delivered" || hubStage === "failed") {
          continue;
        }

        const stEntry = branchStats.get(String(o.tenant_id));
        if (stEntry) {
          if (hubStage === "ready") stEntry.readyCount += 1;
          if (hubStage === "in_route") stEntry.inRouteCount += 1;
        }

        const slaLimitMinutes = getTenantDeliverySlaMinutes(br);
        const createdMs = new Date(o.date || o.created_at || Date.now()).getTime();
        const slaElapsedMinutes = Number.isFinite(createdMs)
          ? Math.max(0, Math.floor((nowMs - createdMs) / 60000))
          : 0;
        const slaStatus: "OK" | "WARNING" | "BREACHED" =
          slaElapsedMinutes >= slaLimitMinutes
            ? "BREACHED"
            : slaElapsedMinutes >= Math.floor(slaLimitMinutes * 0.8)
            ? "WARNING"
            : "OK";

        if (slaStatus === "BREACHED") {
          slaBreachedCount += 1;
        }

        let coords = getOrderStoredCoords(o, activeStop);
        if (!coords) {
          const addr = formatOrderAddress(o);
          const cached = addr ? geocodeCache.get(addr.toLowerCase()) : null;
          if (cached && cached.expiresAt > nowMs) {
            coords = { lat: cached.lat, lng: cached.lng };
          } else if (addr && (hubStage === "ready" || hubStage === "in_route") && geocodeQueueOrders.length < 5) {
            geocodeQueueOrders.push({ order: o, address: addr });
          }
        }

        const mapOrdPix = getOrderPixPaymentState(o);
        activeMapOrders.push({
          id: o.id,
          tenantId: o.tenant_id,
          branchId: String(o.tenant_id),
          branchName: br?.name || "Filial",
          branchColor: br?.primary_color || "#059669",
          hubStage,
          customerName: o.customer?.name || "Cliente",
          neighborhood: o.customer?.neighborhood || "",
          address: formatOrderAddress(o),
          total: Number(o.total) || 0,
          paymentMethod: o.customer?.paymentMethod || "Pix",
          pixPaymentMode: mapOrdPix.mode || undefined,
          requiresPrescription: isOrderControlledOrPrescription(o),
          assignedRouteId: activeRoute?.id || o.assigned_route_id || null,
          assignedCourierId: activeRoute?.courier_user_id || o.assigned_courier_id || null,
          assignedCourierName: activeRoute?.courier_name || o.assigned_courier_name || null,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          slaElapsedMinutes,
          slaLimitMinutes,
          slaStatus,
        });
      }

      // Geocodifica até 5 pedidos ativos sem coordenadas em background com timeout curto
      if (geocodeQueueOrders.length > 0) {
        void (async () => {
          for (const item of geocodeQueueOrders) {
            try {
              const coords = await geocodeAddressWithCache(item.address);
              if (coords) {
                await persistOrderCoordsSafe(supabaseAdmin, item.order, coords);
              }
            } catch (_) {}
          }
        })();
      }

      // Filiais com coordenadas (NUNCA bloqueia resposta com geocode externo — faz em background com cooldown)
      const missingBranchesToGeocode: Array<{ branch: any; fullAddress: string }> = [];
      const branchesOutput = ctx.authorizedBranches.map((b: any) => {
        const coords = getTenantCoords(b);
        const fullAddress = formatTenantFullAddress(b);
        if (!coords && fullAddress) {
          const lastTry = branchGeocodeCooldown.get(String(b.id)) || 0;
          if (nowMs - lastTry > BRANCH_GEOCODE_COOLDOWN_MS) {
            branchGeocodeCooldown.set(String(b.id), nowMs);
            missingBranchesToGeocode.push({ branch: b, fullAddress });
          }
        }
        const stats = branchStats.get(String(b.id)) || { readyCount: 0, inRouteCount: 0 };
        return {
          id: String(b.id),
          name: b.name || "Filial",
          slug: b.slug || "",
          address: fullAddress,
          primaryColor: b.primary_color || "#059669",
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          readyCount: stats.readyCount,
          inRouteCount: stats.inRouteCount,
          slaMinutes: getTenantDeliverySlaMinutes(b),
        };
      });

      if (missingBranchesToGeocode.length > 0) {
        void (async () => {
          for (const item of missingBranchesToGeocode) {
            try {
              const coords = await geocodeAddressWithCache(item.fullAddress);
              if (coords) {
                await persistBranchCoordsSafe(supabaseAdmin, item.branch, coords);
              }
            } catch (_) {}
          }
        })();
      }

      // Monta lista combinada de motoboys da rede + localização GPS + paradas pendentes
      let couriersOnline = 0;
      let couriersAvailable = 0;

      const couriersOutput = couriersBase.map((c: any) => {
        const candidateSet = new Set([c.id, c.supabaseUserId].filter(Boolean).map(String));
        const loc = pickFreshestCourierLocation(locationsRows, candidateSet);

        const courierActiveRoutes = activeRoutes.filter(
          (r: any) => r.courier_user_id && candidateSet.has(String(r.courier_user_id))
        );
        const inProgressRoute = courierActiveRoutes.find((r: any) => r.status === "IN_PROGRESS");
        const plannedRoute = courierActiveRoutes.find((r: any) => r.status === "PLANNED");
        const primaryRoute = inProgressRoute || plannedRoute || null;

        const routeStops = primaryRoute ? stopsByRoute.get(primaryRoute.id) || [] : [];
        const pendingStops = routeStops.filter(
          (st: any) => st.status === "PENDING" || st.status === "PICKED_UP"
        );

        let todayDeliveredCount = 0;
        for (const key of candidateSet) {
          todayDeliveredCount += todayDeliveredCountByCourier.get(key) || 0;
        }
        const activeOriginBranch = primaryRoute ? branchMap.get(String(primaryRoute.origin_tenant_id)) : null;

        const isOnline = Boolean(loc?.is_online);
        const lastPingMs = loc?.last_ping_at ? new Date(loc.last_ping_at).getTime() : 0;
        const lastPingSecondsAgo =
          lastPingMs > 0 && Number.isFinite(lastPingMs)
            ? Math.max(0, Math.round((nowMs - lastPingMs) / 1000))
            : null;
        const isSignalStale = Boolean(
          isOnline && (!lastPingMs || !Number.isFinite(lastPingMs) || nowMs - lastPingMs > COURIER_STALE_MS)
        );
        const hasValidCoords =
          loc?.lat !== undefined &&
          loc?.lat !== null &&
          loc?.lng !== undefined &&
          loc?.lng !== null &&
          Number.isFinite(Number(loc.lat)) &&
          Number.isFinite(Number(loc.lng));

        const availabilityStatus: "OFFLINE" | "AVAILABLE" | "PLANNED_ROUTE" | "IN_ROUTE" = !isOnline
          ? "OFFLINE"
          : inProgressRoute
          ? "IN_ROUTE"
          : plannedRoute
          ? "PLANNED_ROUTE"
          : "AVAILABLE";

        const isFreshOnline = isOnline && !isSignalStale;
        if (isOnline) couriersOnline += 1;
        if (isFreshOnline && availabilityStatus === "AVAILABLE" && hasValidCoords) {
          couriersAvailable += 1;
        }

        const pendingRouteStops = pendingStops.map((st: any) => {
          const ord = orderLookup.get(`${st.tenant_id}::${st.order_id}`);
          const sCoords = getOrderStoredCoords(ord, st);
          return {
            stopId: st.id,
            orderId: st.order_id,
            stopOrder: st.stop_order,
            status: st.status,
            customerName: ord?.customer?.name || "Cliente",
            address: ord ? formatOrderAddress(ord) : "",
            lat: sCoords?.lat ?? null,
            lng: sCoords?.lng ?? null,
          };
        });

        const lastPendingWithCoords = [...pendingRouteStops]
          .reverse()
          .find((s) => s.lat !== null && s.lng !== null);

        return {
          id: c.id,
          supabaseUserId: c.supabaseUserId || null,
          courierUserId: String(loc?.courier_user_id || c.supabaseUserId || c.id),
          tenantId: c.tenantId,
          name: c.name,
          phone: c.phone || "",
          vehicleInfo: c.vehicleInfo || loc?.vehicle_info || "",
          isOnline,
          availabilityStatus,
          isSignalStale,
          activeRouteId: primaryRoute?.id || loc?.active_route_id || null,
          activeRouteStatus: primaryRoute?.status || null,
          activeRouteStartedAt: primaryRoute?.started_at || primaryRoute?.created_at || null,
          activeOriginBranchName: activeOriginBranch?.name || null,
          todayDeliveredCount,
          activeStopsRemaining: pendingStops.length,
          activeStopsTotal: routeStops.length,
          lat: loc?.lat !== undefined && loc?.lat !== null ? Number(loc.lat) : null,
          lng: loc?.lng !== undefined && loc?.lng !== null ? Number(loc.lng) : null,
          accuracyMeters: loc?.accuracy_meters ?? null,
          speedKmh: loc?.speed_kmh ?? null,
          heading: loc?.heading ?? null,
          batteryLevel: loc?.battery_level ?? null,
          lastPingAt: loc?.last_ping_at || null,
          lastPingSecondsAgo,
          lastStopCoords: lastPendingWithCoords
            ? { lat: Number(lastPendingWithCoords.lat), lng: Number(lastPendingWithCoords.lng) }
            : null,
          pendingRouteStops,
        };
      });

      const readyCount = activeMapOrders.filter((o) => o.hubStage === "ready").length;
      const inRouteCount = activeMapOrders.filter((o) => o.hubStage === "in_route").length;

      applyPerfHeadersAndLog(
        res,
        "live-map",
        {
          authMs: authPerf.authMs,
          networkMs: authPerf.networkMs,
          queriesMs,
          totalMs: Date.now() - reqStartMs,
        },
        { branches: branchesOutput.length, couriers: couriersOutput.length, activeOrders: activeMapOrders.length }
      );

      return res.json({
        success: true,
        networkKey: ctx.networkKey,
        branches: branchesOutput,
        couriers: couriersOutput,
        orders: activeMapOrders,
        kpis: {
          couriersOnline,
          couriersAvailable,
          readyCount,
          inRouteCount,
          slaBreachedCount,
          failedCount,
        },
        serverTime: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error("[DeliveryHub LiveMap Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao carregar mapa ao vivo." });
    }
  });

  // 16. Ranking inteligente do Motoboy Mais Próximo da Filial de Saída
  app.get("/api/v1/delivery-hub/nearest-couriers", async (req: Request, res: Response) => {
    try {
      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Acesso restrito aos gestores da torre." });
      }

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      const branchIds = Array.from(branchMap.keys());

      const originTenantId = String(req.query.originTenantId || ctx.requestedTenant.id).trim();
      if (!branchMap.has(originTenantId)) {
        return res.status(403).json({
          success: false,
          error: "Filial de origem não pertence à rede autorizada.",
        });
      }
      const originBranch = branchMap.get(originTenantId);
      let originCoords = getTenantCoords(originBranch);
      if (!originCoords) {
        const addr = formatTenantFullAddress(originBranch);
        if (addr) {
          originCoords = await geocodeAddressWithCache(addr);
          if (originCoords) {
            void persistBranchCoordsSafe(supabaseAdmin, originBranch, originCoords);
          }
        }
      }

      const [couriersBase, locationsRows, routesRes] = await Promise.all([
        fetchCouriersForNetwork(supabaseAdmin, branchIds),
        fetchCourierLocationsForNetwork(supabaseAdmin, branchIds, ctx.networkKey),
        branchIds.length > 0
          ? supabaseAdmin
              .from("delivery_routes")
              .select("id, courier_user_id, status")
              .in("origin_tenant_id", branchIds)
              .in("status", ["PLANNED", "IN_PROGRESS"])
          : Promise.resolve({ data: [] } as any),
      ]);

      const activeRoutes: any[] = routesRes?.data || [];
      const activeRouteIds = activeRoutes.map((r: any) => r.id);
      const stopsCountByRoute = new Map<string, { pending: number; total: number }>();

      if (activeRouteIds.length > 0) {
        const { data: stops } = await supabaseAdmin
          .from("delivery_route_stops")
          .select("route_id, status")
          .in("route_id", activeRouteIds);

        for (const s of stops || []) {
          const prev = stopsCountByRoute.get(s.route_id) || { pending: 0, total: 0 };
          prev.total += 1;
          if (s.status === "PENDING" || s.status === "PICKED_UP") prev.pending += 1;
          stopsCountByRoute.set(s.route_id, prev);
        }
      }

      const nowMs = Date.now();

      const scored = couriersBase.map((c: any) => {
        const candidateSet = new Set([c.id, c.supabaseUserId].filter(Boolean).map(String));
        const loc = pickFreshestCourierLocation(locationsRows, candidateSet);

        const cRoutes = activeRoutes.filter(
          (r: any) => r.courier_user_id && candidateSet.has(String(r.courier_user_id))
        );
        const inProgress = cRoutes.find((r: any) => r.status === "IN_PROGRESS");
        const planned = cRoutes.find((r: any) => r.status === "PLANNED");

        let activeStopsRemaining = 0;
        let activeStopsTotal = 0;
        for (const r of cRoutes) {
          const st = stopsCountByRoute.get(r.id);
          if (st) {
            activeStopsRemaining += st.pending;
            activeStopsTotal += st.total;
          }
        }

        const isOnline = Boolean(loc?.is_online);
        const lastPingMs = loc?.last_ping_at ? new Date(loc.last_ping_at).getTime() : 0;
        const lastPingSecondsAgo =
          lastPingMs > 0 && Number.isFinite(lastPingMs)
            ? Math.max(0, Math.round((nowMs - lastPingMs) / 1000))
            : null;
        const isSignalStale = Boolean(
          isOnline && (!lastPingMs || !Number.isFinite(lastPingMs) || nowMs - lastPingMs > COURIER_STALE_MS)
        );

        const availabilityStatus: "OFFLINE" | "AVAILABLE" | "PLANNED_ROUTE" | "IN_ROUTE" = !isOnline
          ? "OFFLINE"
          : inProgress
          ? "IN_ROUTE"
          : planned
          ? "PLANNED_ROUTE"
          : "AVAILABLE";

        const cLat = loc?.lat !== undefined && loc?.lat !== null ? Number(loc.lat) : null;
        const cLng = loc?.lng !== undefined && loc?.lng !== null ? Number(loc.lng) : null;
        const hasGpsCoords = cLat !== null && cLng !== null && Number.isFinite(cLat) && Number.isFinite(cLng);

        let distanceKm: number | null = null;
        let etaMinutes: number | null = null;
        if (originCoords && hasGpsCoords) {
          const straightKm = haversineKm(originCoords.lat, originCoords.lng, cLat!, cLng!);
          distanceKm = Number((straightKm * 1.3).toFixed(2));
          // Velocidade média urbana moto ~28 km/h
          etaMinutes = Math.max(1, Math.round((distanceKm / 28) * 60));
        }

        // Prioridade operacional solicitada:
        // 1. Online e Livre (AVAILABLE) com GPS recente
        // 2. Em Rota (IN_ROUTE) com apenas 1 entrega restante (com GPS recente)
        // 3. Rota Planejada ou demais Em Rota (ou Online Livre sem GPS recente)
        // 4. Offline ou sem GPS
        let priorityTier = 4;
        if (isOnline && !isSignalStale && hasGpsCoords) {
          if (availabilityStatus === "AVAILABLE") {
            priorityTier = 1;
          } else if (availabilityStatus === "IN_ROUTE" && activeStopsRemaining === 1) {
            priorityTier = 2;
          } else {
            priorityTier = 3;
          }
        } else if (isOnline) {
          priorityTier = 3;
        }

        let statusHint = "Offline / Sem GPS";
        if (isOnline && isSignalStale) {
          const staleMins = lastPingSecondsAgo !== null ? Math.max(3, Math.floor(lastPingSecondsAgo / 60)) : 3;
          statusHint = `Último sinal há ${staleMins} min (app minimizado/sem sinal)`;
        } else if (availabilityStatus === "AVAILABLE") {
          statusHint = hasGpsCoords ? "Online e Livre" : "Online (sem GPS)";
        } else if (availabilityStatus === "IN_ROUTE") {
          statusHint =
            activeStopsRemaining === 1
              ? "Em rota (1 entrega restante)"
              : `Em rota (${activeStopsRemaining} entregas restantes)`;
        } else if (availabilityStatus === "PLANNED_ROUTE") {
          statusHint = `Rota planejada (${activeStopsRemaining} parada${activeStopsRemaining === 1 ? "" : "s"})`;
        }

        return {
          id: c.id,
          supabaseUserId: c.supabaseUserId || null,
          courierUserId: String(loc?.courier_user_id || c.supabaseUserId || c.id),
          name: c.name,
          phone: c.phone || "",
          vehicleInfo: c.vehicleInfo || loc?.vehicle_info || "",
          isOnline,
          isSignalStale,
          availabilityStatus,
          status: availabilityStatus,
          activeStopsRemaining,
          activeStopsTotal,
          distanceKm,
          distanceLabel: distanceKm !== null ? formatDistanceLabelBr(distanceKm) : "Sem GPS",
          etaMinutes,
          isRecommended: false,
          lastPingSecondsAgo,
          statusHint,
          _priorityTier: priorityTier,
        };
      });

      scored.sort((a: any, b: any) => {
        if (a._priorityTier !== b._priorityTier) return a._priorityTier - b._priorityTier;
        const da = a.distanceKm !== null ? a.distanceKm : Number.POSITIVE_INFINITY;
        const db = b.distanceKm !== null ? b.distanceKm : Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return String(a.name).localeCompare(String(b.name), "pt-BR");
      });

      const firstAvailable = scored.find((item: any) => item._priorityTier === 1);
      if (firstAvailable) {
        firstAvailable.isRecommended = true;
      }

      const cleaned = scored.map(({ _priorityTier, ...rest }: any) => rest);

      return res.json({
        success: true,
        originBranchId: originBranch.id,
        originBranchName: originBranch.name || "Filial",
        originHasCoords: Boolean(originCoords),
        couriers: cleaned,
      });
    } catch (err: any) {
      console.error("[DeliveryHub NearestCouriers Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao calcular motoboys próximos." });
    }
  });

  // 17. Reatribuição de Emergência de Rota (PLANNED ou IN_PROGRESS)
  app.post("/api/v1/delivery-hub/routes/:routeId/reassign", async (req: Request, res: Response) => {
    try {
      const routeId = String(req.params.routeId || "").trim();
      const newCourierUserId = String(req.body?.newCourierUserId || "").trim();
      if (!isValidUuid(routeId)) {
        return res.status(400).json({ success: false, error: "Identificador de rota inválido." });
      }
      if (!newCourierUserId || !isValidUuid(newCourierUserId)) {
        return res.status(400).json({ success: false, error: "Informe um motoboy válido para reatribuição." });
      }

      const auth = await authenticateDeliveryHubRequest(supabaseAdmin, req);
      if ("error" in auth) {
        return res.status(auth.status).json({ success: false, error: auth.error });
      }
      const { ctx } = auth;
      if (ctx.isCourier) {
        return res.status(403).json({ success: false, error: "Apenas gestores podem reatribuir rotas." });
      }

      const branchMap = new Map<string, any>();
      ctx.authorizedBranches.forEach((b) => branchMap.set(String(b.id), b));
      const branchIds = Array.from(branchMap.keys());

      const { data: existingRoute, error: rErr } = await supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .eq("id", routeId)
        .maybeSingle();

      if (rErr || !existingRoute) {
        return res.status(404).json({ success: false, error: "Rota não encontrada." });
      }
      if (!branchMap.has(String(existingRoute.origin_tenant_id))) {
        return res.status(403).json({ success: false, error: "Rota não pertence à rede autorizada." });
      }
      if (existingRoute.status !== "PLANNED" && existingRoute.status !== "IN_PROGRESS") {
        return res.status(400).json({
          success: false,
          error: "Somente rotas planejadas ou em andamento podem ser reatribuídas.",
        });
      }

      // Valida que o novo motoboy pertence estritamente às filiais autorizadas desta rede
      const { data: courierRows } = await supabaseAdmin
        .from("tenant_users")
        .select("*")
        .in("tenant_id", branchIds)
        .eq("role", "courier")
        .neq("is_active", false);

      const newCourierTu = (courierRows || []).find(
        (u: any) => String(u.id) === newCourierUserId || String(u.supabase_user_id || "") === newCourierUserId
      ) || null;

      if (!newCourierTu) {
        return res.status(404).json({
          success: false,
          error: "Motoboy selecionado não encontrado ou não pertence a esta rede.",
        });
      }

      const canonicalCourierId = String(newCourierTu.supabase_user_id || newCourierTu.id);
      const newCourierName = String(newCourierTu.name || newCourierTu.email || "Motoboy").trim();
      let newCourierPhone = String(newCourierTu.phone || "").trim();
      if (!newCourierPhone && newCourierTu.supabase_user_id) {
        try {
          const { data: authU } = await supabaseAdmin.auth.admin.getUserById(newCourierTu.supabase_user_id);
          newCourierPhone = String(authU?.user?.user_metadata?.phone || "");
        } catch (_) {}
      }

      const oldCourierId = existingRoute.courier_user_id ? String(existingRoute.courier_user_id) : null;
      const newCourierCandidateIds = new Set<string>(
        [
          newCourierUserId,
          canonicalCourierId,
          String(newCourierTu.id),
          String(newCourierTu.supabase_user_id || ""),
        ]
          .filter(Boolean)
          .map(String)
      );
      const isSameCourierAsBefore = Boolean(oldCourierId && newCourierCandidateIds.has(oldCourierId));

      await supabaseAdmin
        .from("delivery_routes")
        .update({
          courier_user_id: canonicalCourierId,
          courier_name: newCourierName,
          courier_phone: newCourierPhone || null,
        })
        .eq("id", routeId);

      // Atualiza apenas paradas ainda pendentes / em rota (não altera já entregues/falhas)
      const { data: pendingStops } = await supabaseAdmin
        .from("delivery_route_stops")
        .select("order_id, tenant_id, status")
        .eq("route_id", routeId)
        .in("status", ["PENDING", "PICKED_UP"]);

      for (const st of pendingStops || []) {
        await safeUpdateOrderHubRow(
          supabaseAdmin,
          st.order_id,
          st.tenant_id,
          {
            assigned_courier_id: canonicalCourierId,
            assigned_courier_name: newCourierName,
          },
          {
            assignedCourierId: canonicalCourierId,
            assignedCourierName: newCourierName,
          }
        );
      }

      // Sincroniza courier_locations de ambos os motoboys (antigo e novo)
      const oldIds: string[] = [];
      if (oldCourierId) {
        oldIds.push(oldCourierId);
        const { data: oldTu } = await supabaseAdmin
          .from("tenant_users")
          .select("id, supabase_user_id")
          .or(`id.eq.${oldCourierId},supabase_user_id.eq.${oldCourierId}`)
          .in("tenant_id", branchIds);
        (oldTu || []).forEach((tu: any) => {
          if (tu.id) oldIds.push(String(tu.id));
          if (tu.supabase_user_id) oldIds.push(String(tu.supabase_user_id));
        });
      }

      await Promise.all([
        syncCourierLocationStatus(supabaseAdmin, oldIds, branchIds, ctx.networkKey),
        syncCourierLocationStatus(
          supabaseAdmin,
          [canonicalCourierId, String(newCourierTu.id)],
          branchIds,
          ctx.networkKey
        ),
      ]);

      const { data: updatedRoute } = await supabaseAdmin
        .from("delivery_routes")
        .select("*")
        .eq("id", routeId)
        .single();
      const enriched = await enrichRoutesWithStopsAndOrders(
        supabaseAdmin,
        updatedRoute ? [updatedRoute] : [],
        branchMap
      );
      const fullRoute = enriched[0] || updatedRoute;

      let courierNotification: {
        sent: boolean;
        reason?: CourierWhatsappNotifyReason;
      } = {
        sent: false,
        reason: "already_assigned",
      };

      if (!isSameCourierAsBefore && fullRoute) {
        const activeStopsToNotify = (fullRoute.stops || []).filter(
          (st: any) => st.status === "PENDING" || st.status === "PICKED_UP"
        );
        const originStoreId = String(existingRoute.origin_tenant_id || "").trim();
        const originBranch = branchMap.get(originStoreId) || ctx.authorizedBranches[0];

        if (activeStopsToNotify.length > 0) {
          const ordersByStoreId = new Map<string, any[]>();
          for (const st of activeStopsToNotify) {
            const stStoreId = String(st.tenant_id || originStoreId).trim();
            const list = ordersByStoreId.get(stStoreId) || [];
            const ordPayload = st.order
              ? { ...st.order, requiresPrescription: Boolean(st.requiresPrescription) }
              : {
                  id: st.order_id,
                  tenantId: stStoreId,
                  requiresPrescription: Boolean(st.requiresPrescription),
                };
            list.push(ordPayload);
            ordersByStoreId.set(stStoreId, list);
          }

          let anySent = false;
          let firstReason: CourierWhatsappNotifyReason | undefined = undefined;

          for (const [stStoreId, storeOrders] of Array.from(ordersByStoreId.entries())) {
            const storeBr = branchMap.get(stStoreId) || originBranch;
            const notifyRes = await notifyCourierAssignedViaWhatsApp(supabaseAdmin, {
              storeId: stStoreId,
              storeName: String(storeBr?.name || originBranch?.name || "Farmácia"),
              originStoreId,
              courierId: canonicalCourierId,
              orders: storeOrders,
              googleMapsUrl: fullRoute.google_maps_url || null,
              authorizedBranchIds: branchIds,
            });
            if (notifyRes.sent) {
              anySent = true;
            } else if (!firstReason && notifyRes.reason) {
              firstReason = notifyRes.reason;
            }
          }

          courierNotification = anySent
            ? { sent: true }
            : { sent: false, reason: firstReason || "send_failed" };
        }
      }

      return res.json({
        success: true,
        route: fullRoute,
        courierNotification,
      });
    } catch (err: any) {
      console.error("[DeliveryHub ReassignRoute Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao reatribuir rota." });
    }
  });

  // 18. Geocodificar endereço da loja/filial (usado na Torre de Entregas e SuperAdminManager)
  app.post("/api/v1/delivery-hub/branches/:branchId/geocode", async (req: Request, res: Response) => {
    try {
      const branchId = String(req.params.branchId || "").trim();
      const rawAddressInput = String(req.body?.address || "").trim();
      const shouldSave = req.body?.save !== false && req.body?.persist !== false;

      const authHeader = String(req.headers.authorization || "").trim();
      const token = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
      if (!token || token === "undefined" || token === "null") {
        return res.status(401).json({ success: false, error: "Sessão expirada ou não autenticada." });
      }
      const { data: authData, error: authErr } = await supabaseAdmin.auth.getUser(token);
      const user = authData?.user;
      if (authErr || !user) {
        return res.status(401).json({ success: false, error: "Token de sessão inválido." });
      }

      const userEmail = String(user.email || "").toLowerCase().trim();
      const metaRole = String(user.user_metadata?.role || user.app_metadata?.role || "")
        .toLowerCase()
        .trim();
      const isSuperAdmin = SUPER_ADMIN_EMAILS.has(userEmail) || metaRole === "super_admin";

      let targetBranch: any = null;
      if (branchId && branchId !== "new") {
        const cleanBranchId = branchId.replace(/^store_/, "");
        const { data: byId } = await supabaseAdmin.from("tenants").select("*").eq("id", cleanBranchId).maybeSingle();
        targetBranch = byId || null;
        if (!targetBranch) {
          const { data: bySlug } = await supabaseAdmin.from("tenants").select("*").eq("slug", cleanBranchId).maybeSingle();
          targetBranch = bySlug || null;
        }
        if (!targetBranch) {
          return res.status(404).json({ success: false, error: "Loja não encontrada no cadastro." });
        }

        if (!isSuperAdmin) {
          let userTenantRows: any[] = [];
          try {
            const orFilters: string[] = [`supabase_user_id.eq.${user.id}`, `id.eq.${user.id}`];
            if (userEmail) orFilters.push(`email.ilike.${userEmail}`);
            const { data: tuRows } = await supabaseAdmin
              .from("tenant_users")
              .select("*")
              .or(orFilters.join(","));
            if (Array.isArray(tuRows)) {
              userTenantRows = tuRows.filter((r: any) => r.is_active !== false);
            }
          } catch (_) {}

          const matchedTu =
            userTenantRows.find(
              (r: any) =>
                String(r.tenant_id || "").trim() === String(targetBranch.id) ||
                (targetBranch.slug && String(r.tenant_id || "").trim() === String(targetBranch.slug))
            ) || userTenantRows[0];

          let resolvedRole = String(matchedTu?.role || metaRole || "").toLowerCase().trim();
          const isDirectOwnerOrAdminEmail =
            (targetBranch.admin_email && String(targetBranch.admin_email).toLowerCase().trim() === userEmail) ||
            (targetBranch.owner_id && String(targetBranch.owner_id) === String(user.id)) ||
            String(targetBranch.id) === String(user.id);

          if (!resolvedRole && isDirectOwnerOrAdminEmail) {
            resolvedRole = "owner";
          }

          if (
            COURIER_ROLES.has(resolvedRole) ||
            (!MANAGER_ADMIN_ROLES.has(resolvedRole) && !DELIVERY_MANAGER_ROLES.has(resolvedRole))
          ) {
            return res.status(403).json({
              success: false,
              error: "Sem permissão para atualizar coordenadas da loja.",
            });
          }

          const metaTenantId = String(user.user_metadata?.tenant_id || user.user_metadata?.store_id || "")
            .trim()
            .replace(/^store_/, "");

          const directStoreMatch =
            isDirectOwnerOrAdminEmail ||
            (metaTenantId &&
              (metaTenantId === String(targetBranch.id) ||
                (targetBranch.slug && metaTenantId === String(targetBranch.slug)))) ||
            userTenantRows.some((r: any) => {
              const tid = String(r.tenant_id || "").trim().replace(/^store_/, "");
              return tid === String(targetBranch.id) || (targetBranch.slug && tid === String(targetBranch.slug));
            });

          let networkMatch = false;
          if (!directStoreMatch) {
            if (isTenantDeliveryHubEnabled(targetBranch)) {
              const hubAuth = await authenticateDeliveryHubRequest(supabaseAdmin, req, String(targetBranch.id));
              if (
                hubAuth.ok &&
                !hubAuth.ctx.isCourier &&
                hubAuth.ctx.authorizedBranches.some((b: any) => String(b.id) === String(targetBranch.id))
              ) {
                networkMatch = true;
              }
            }

            if (!networkMatch && MANAGER_ADMIN_ROLES.has(resolvedRole)) {
              const targetNetId = String(
                targetBranch.network_id || (targetBranch.is_network_master ? targetBranch.id : "")
              ).trim();
              if (targetNetId) {
                const candidateTenantIds = Array.from(
                  new Set(
                    [
                      metaTenantId,
                      String(user.id),
                      ...userTenantRows.map((r: any) => String(r.tenant_id || "").trim().replace(/^store_/, "")),
                    ].filter(Boolean)
                  )
                );
                if (candidateTenantIds.includes(targetNetId)) {
                  networkMatch = true;
                } else if (candidateTenantIds.length > 0) {
                  const { data: userTenants } = await supabaseAdmin
                    .from("tenants")
                    .select("id, is_network_master, network_id")
                    .in("id", candidateTenantIds);
                  networkMatch = (userTenants || []).some(
                    (ut: any) =>
                      (ut.is_network_master && String(ut.id) === targetNetId) ||
                      (ut.network_id && String(ut.network_id).trim() === targetNetId)
                  );
                }
              }
            }
          }

          if (!directStoreMatch && !networkMatch) {
            return res.status(403).json({
              success: false,
              error: "Filial não pertence à loja ou rede autorizada.",
            });
          }
        }
      } else if (!isSuperAdmin) {
        return res.status(403).json({ success: false, error: "Sem permissão." });
      }

      const directLatRaw = req.body?.lat ?? req.body?.latitude;
      const directLngRaw = req.body?.lng ?? req.body?.longitude;
      if (isValidNonZeroLatLng(directLatRaw, directLngRaw)) {
        const savedLat = Number(Number(directLatRaw).toFixed(6));
        const savedLng = Number(Number(directLngRaw).toFixed(6));
        if (targetBranch && shouldSave) {
          await persistBranchCoordsSafe(supabaseAdmin, targetBranch, {
            lat: savedLat,
            lng: savedLng,
          });
          geocodeCache.clear();
        }
        return res.json({
          ok: true,
          success: true,
          branchId: targetBranch?.id || branchId,
          lat: savedLat,
          lng: savedLng,
          latitude: savedLat,
          longitude: savedLng,
          formattedAddress: rawAddressInput || (targetBranch ? formatTenantFullAddress(targetBranch) : ""),
          source: "Pino salvo no mapa",
          approximate: false,
        });
      }

      const addressToGeocode = rawAddressInput || (targetBranch ? formatTenantFullAddress(targetBranch) : "");
      if (!addressToGeocode || addressToGeocode.length < 4) {
        return res.status(400).json({
          success: false,
          error:
            "Esta loja não possui endereço cadastrado. Preencha o endereço em Dados da Loja ou digite o endereço/CEP abaixo para buscar.",
        });
      }

      const result = await geocodeAddressWithCache(addressToGeocode, { bypassCache: true });
      if (!result) {
        return res.status(404).json({
          success: false,
          error: `Não foi possível localizar coordenadas para: "${addressToGeocode}". Confira rua, bairro, cidade/UF ou cole um link do Google Maps.`,
        });
      }

      if (targetBranch && shouldSave) {
        await persistBranchCoordsSafe(supabaseAdmin, targetBranch, {
          lat: result.lat,
          lng: result.lng,
        });
        geocodeCache.clear();
      }

      return res.json({
        ok: true,
        success: true,
        branchId: targetBranch?.id || branchId,
        lat: result.lat,
        lng: result.lng,
        latitude: result.lat,
        longitude: result.lng,
        formattedAddress: result.formattedAddress,
        source: result.source,
        approximate: result.approximate,
      });
    } catch (err: any) {
      console.error("[DeliveryHub BranchGeocode Error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao geocodificar endereço da loja." });
    }
  });
}

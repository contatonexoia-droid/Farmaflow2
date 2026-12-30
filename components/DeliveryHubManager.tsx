import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
  Truck,
  Compass,
  Send,
  MapPin,
  Clock,
  AlertTriangle,
  CheckCircle2,
  Package,
  ArrowUp,
  ArrowDown,
  Zap,
  Trash2,
  ExternalLink,
  Search,
  RefreshCw,
  Loader2,
  Bike,
  Building2,
  MessageCircle,
  ClipboardList,
  X,
  Map as MapIcon,
  Repeat,
  ChevronDown,
  ChevronRight,
  Calendar,
  Users,
} from "lucide-react";
import {
  AuthSession,
  DeliveryHubBranch,
  DeliveryHubCourier,
  DeliveryHubOrder,
  DeliveryLiveMapData,
  DeliveryRoute,
  NearestCourierItem,
  PharmacyConfig,
} from "../types";
import { supabase } from "../services/supabase";
import { deliveryHubFetch, forceDeliveryHubRelogin } from "../hooks/useCourierGps";
import { DeliveryReconciliationTab } from "./DeliveryReconciliationTab";
import { DeliveryPwaInstallControl } from "./DeliveryPwaInstall";
import { getOrderPixPaymentState } from "../utils/pixPayment";
import { toast } from "sonner";

const DeliveryLiveMap = React.lazy(() =>
  import("./DeliveryLiveMap").then((m) => ({ default: m.DeliveryLiveMap }))
);

interface DeliveryHubManagerProps {
  tenant: PharmacyConfig;
  session: AuthSession;
  initialSubTab?: "tower" | "reconciliation";
  isDeliveryManagerOnly?: boolean;
}

interface DraftStop {
  orderId: string;
  tenantId: string;
  order: DeliveryHubOrder;
  isPriorityFirst: boolean;
}

function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

const SP_TIMEZONE = "America/Sao_Paulo";

function getSpDateKey(value?: string | Date | number | null): string {
  const d = value !== undefined && value !== null ? new Date(value) : new Date();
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

function getSpOffsetDateKey(daysDelta: number): string {
  const todaySp = getSpDateKey();
  const base = new Date(`${todaySp}T12:00:00-03:00`);
  if (!Number.isFinite(base.getTime())) return todaySp;
  base.setDate(base.getDate() + daysDelta);
  return getSpDateKey(base);
}

function formatSpTime(value?: string | Date | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: SP_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return "";
  }
}

function formatDurationCompact(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe} min`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatShortOrderCode(orderId?: string | null): string {
  const clean = String(orderId || "").trim();
  if (!clean) return "#---";
  return `#${clean.slice(-6).toUpperCase()}`;
}

function formatFirstName(fullName?: string | null): string {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  return parts[0] || "Motoboy";
}

function formatGpsFreshness(
  isOnline: boolean,
  hasCoords: boolean,
  lastPingAt?: string | null,
  lastPingSecondsAgo?: number | null,
  nowMs: number = Date.now()
): { label: string; isStale: boolean; hasGps: boolean } {
  if (!isOnline) return { label: "Offline", isStale: true, hasGps: false };
  let sec: number | null =
    typeof lastPingSecondsAgo === "number" && Number.isFinite(lastPingSecondsAgo)
      ? lastPingSecondsAgo
      : null;
  if (sec === null && lastPingAt) {
    const ms = new Date(lastPingAt).getTime();
    if (Number.isFinite(ms)) sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  }
  if (!hasCoords || sec === null) {
    return { label: "Online sem GPS", isStale: false, hasGps: false };
  }
  if (sec < 60) return { label: "GPS agora", isStale: false, hasGps: true };
  const mins = Math.floor(sec / 60);
  if (mins < 60) {
    return { label: `GPS há ${mins} min`, isStale: mins >= 5, hasGps: true };
  }
  const hrs = Math.floor(mins / 60);
  return { label: `GPS há ${hrs}h`, isStale: true, hasGps: true };
}

function buildDirectWhatsappUrl(phone?: string | null, message?: string): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const full = digits.startsWith("55") ? digits : `55${digits}`;
  return message
    ? `https://wa.me/${full}?text=${encodeURIComponent(message)}`
    : `https://wa.me/${full}`;
}

function formatElapsedSla(
  createdAt: string,
  slaMinutes: number,
  nowMs: number = Date.now()
): {
  elapsedText: string;
  remainingText: string;
  isLate: boolean;
  isWarning: boolean;
  elapsedMinutes: number;
} {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) {
    return {
      elapsedText: "0m",
      remainingText: `${slaMinutes}m`,
      isLate: false,
      isWarning: false,
      elapsedMinutes: 0,
    };
  }
  const diffMin = Math.max(0, Math.floor((nowMs - createdMs) / 60000));
  const remMin = slaMinutes - diffMin;
  return {
    elapsedText: diffMin >= 60 ? `${Math.floor(diffMin / 60)}h ${diffMin % 60}m` : `${diffMin}m`,
    remainingText:
      remMin < 0
        ? `Atrasado ${Math.abs(remMin)}m`
        : `${remMin}m rest.`,
    isLate: remMin < 0,
    isWarning: remMin >= 0 && remMin <= 10,
    elapsedMinutes: diffMin,
  };
}

function getDeliveredBadgeInfo(
  createdAt?: string | null,
  deliveredAt?: string | null
): { label: string; timeLabel: string | null } {
  const deliveredTime = formatSpTime(deliveredAt);
  const startMs = createdAt ? new Date(createdAt).getTime() : NaN;
  const endMs = deliveredAt ? new Date(deliveredAt).getTime() : NaN;
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
    const mins = Math.max(1, Math.round((endMs - startMs) / 60000));
    const dur = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    return {
      label: `Entregue em ${dur}`,
      timeLabel: deliveredTime || null,
    };
  }
  if (deliveredTime) {
    return { label: `Entregue às ${deliveredTime}`, timeLabel: deliveredTime };
  }
  return { label: "Entregue", timeLabel: null };
}

interface DeliveryHubOverviewCacheEntry {
  branches: DeliveryHubBranch[];
  couriers: DeliveryHubCourier[];
  orders: DeliveryHubOrder[];
  routes: DeliveryRoute[];
  liveMap: DeliveryLiveMapData | null;
  slaMinutes: number;
  savedAt: number;
  periodKey: string;
}

const DELIVERY_HUB_SWR_MAX_STALE_MS = 10 * 60_000;
const deliveryHubOverviewCache = new Map<string, DeliveryHubOverviewCacheEntry>();
const deliveryHubLatestByTenant = new Map<string, DeliveryHubOverviewCacheEntry>();

function buildOverviewPeriodKey(
  period: "today" | "yesterday" | "7d" | "custom",
  customDate: string
): string {
  const todaySp = getSpDateKey();
  if (period === "today") return `today:${todaySp}`;
  if (period === "yesterday") return `yesterday:${getSpOffsetDateKey(-1)}`;
  if (period === "7d") return `7d:${todaySp}`;
  const target = /^\d{4}-\d{2}-\d{2}$/.test(customDate) ? customDate : todaySp;
  return `custom:${target}`;
}

function readOverviewCache(
  tenantId: string,
  periodKey: string
): DeliveryHubOverviewCacheEntry | null {
  const exact = deliveryHubOverviewCache.get(`${tenantId}::${periodKey}`);
  const candidate = exact || deliveryHubLatestByTenant.get(tenantId) || null;
  if (!candidate) return null;
  if (Date.now() - candidate.savedAt > DELIVERY_HUB_SWR_MAX_STALE_MS) return null;
  return candidate;
}

function writeOverviewCache(
  tenantId: string,
  periodKey: string,
  entry: DeliveryHubOverviewCacheEntry
): void {
  deliveryHubOverviewCache.set(`${tenantId}::${periodKey}`, entry);
  deliveryHubLatestByTenant.set(tenantId, entry);
  if (deliveryHubOverviewCache.size > 40) {
    const oldestKey = deliveryHubOverviewCache.keys().next().value;
    if (oldestKey) deliveryHubOverviewCache.delete(oldestKey);
  }
}

export const DeliveryHubManager: React.FC<DeliveryHubManagerProps> = ({
  tenant,
  session,
  initialSubTab = "tower",
  isDeliveryManagerOnly = false,
}) => {
  const initialTodaySp = getSpDateKey();
  const initialCache = readOverviewCache(
    tenant.id,
    buildOverviewPeriodKey("today", initialTodaySp)
  );

  const [subTab, setSubTab] = useState<"tower" | "reconciliation">(initialSubTab);
  const [towerMode, setTowerMode] = useState<"queue" | "map">("queue");
  const [branches, setBranches] = useState<DeliveryHubBranch[]>(
    () => initialCache?.branches || []
  );
  const [couriers, setCouriers] = useState<DeliveryHubCourier[]>(
    () => initialCache?.couriers || []
  );
  const [orders, setOrders] = useState<DeliveryHubOrder[]>(
    () => initialCache?.orders || []
  );
  const [routes, setRoutes] = useState<DeliveryRoute[]>(
    () => initialCache?.routes || []
  );
  const [liveMap, setLiveMap] = useState<DeliveryLiveMapData | null>(
    () => initialCache?.liveMap || null
  );
  const [liveMapLoading, setLiveMapLoading] = useState<boolean>(false);
  const [liveMapLastUpdatedAt, setLiveMapLastUpdatedAt] = useState<number | null>(
    () => initialCache?.savedAt || null
  );
  const [geocodingBranches, setGeocodingBranches] = useState<boolean>(false);
  const [nearestCouriers, setNearestCouriers] = useState<NearestCourierItem[]>([]);
  const [nearestOriginName, setNearestOriginName] = useState<string>("");
  const [nearestLoading, setNearestLoading] = useState<boolean>(false);
  const [reassignRoute, setReassignRoute] = useState<DeliveryRoute | null>(null);
  const [reassignCourierId, setReassignCourierId] = useState<string>("");
  const [reassignBusy, setReassignBusy] = useState<boolean>(false);
  const [slaMinutes, setSlaMinutes] = useState<number>(
    () => initialCache?.slaMinutes || tenant.deliverySlaMinutes || 45
  );
  const [hubDisabledNotice, setHubDisabledNotice] = useState<string | null>(null);

  const [selectedBranchId, setSelectedBranchId] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("preparing");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [hasHydratedData, setHasHydratedData] = useState<boolean>(() => Boolean(initialCache));
  const [loading, setLoading] = useState<boolean>(() => !initialCache);
  const [revalidating, setRevalidating] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Route builder state
  const [draftStops, setDraftStops] = useState<DraftStop[]>([]);
  const [originTenantId, setOriginTenantId] = useState<string>(() => {
    if (
      initialCache?.branches &&
      initialCache.branches.length > 0 &&
      !initialCache.branches.some((b) => b.id === tenant.id)
    ) {
      return initialCache.branches[0].id;
    }
    return tenant.id;
  });
  const [courierUserId, setCourierUserId] = useState<string>(() => {
    const firstActive =
      initialCache?.couriers?.find((c) => c.isActive !== false) ||
      initialCache?.couriers?.[0];
    return firstActive ? firstActive.supabaseUserId || firstActive.id : "";
  });
  const [routeNotes, setRouteNotes] = useState<string>("");
  const [optimizing, setOptimizing] = useState<boolean>(false);
  const [creatingRoute, setCreatingRoute] = useState<boolean>(false);
  const [optimizationMeta, setOptimizationMeta] = useState<{
    distanceKm: number;
    durationMinutes: number;
    googleMapsUrl: string;
    source: string;
  } | null>(null);
  const [tickNow, setTickNow] = useState<number>(Date.now());

  // Couriers modal state
  const [couriersModalOpen, setCouriersModalOpen] = useState<boolean>(false);
  const [showOfflineCouriers, setShowOfflineCouriers] = useState<boolean>(false);

  // Recent Routes filters (default: Hoje em America/Sao_Paulo)
  const [routePeriod, setRoutePeriod] = useState<"today" | "yesterday" | "7d" | "custom">("today");
  const [routeCustomDate, setRouteCustomDate] = useState<string>(() => initialTodaySp);
  const [routeStatusFilter, setRouteStatusFilter] = useState<"all" | "active" | "completed">("all");
  const [routeCourierFilter, setRouteCourierFilter] = useState<string>("all");
  const [routesLoading, setRoutesLoading] = useState<boolean>(false);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const prevTenantIdRef = useRef<string>(tenant.id);
  useEffect(() => {
    if (prevTenantIdRef.current === tenant.id) return;
    prevTenantIdRef.current = tenant.id;
    const todaySp = getSpDateKey();
    const cached = readOverviewCache(tenant.id, buildOverviewPeriodKey("today", todaySp));

    setSelectedBranchId("all");
    setStatusFilter("preparing");
    setDraftStops([]);
    setOptimizationMeta(null);
    setNearestCouriers([]);
    setReassignRoute(null);
    setCouriersModalOpen(false);
    setRoutePeriod("today");
    setRouteCustomDate(todaySp);
    setRouteStatusFilter("all");
    setRouteCourierFilter("all");
    setHubDisabledNotice(null);
    setAuthExpired(false);
    setError(null);

    if (cached) {
      setBranches(cached.branches);
      setCouriers(cached.couriers);
      setOrders(cached.orders);
      setRoutes(cached.routes);
      setLiveMap(cached.liveMap);
      setLiveMapLastUpdatedAt(cached.savedAt);
      setSlaMinutes(cached.slaMinutes);
      setOriginTenantId(
        cached.branches.length > 0 && !cached.branches.some((b) => b.id === tenant.id)
          ? cached.branches[0].id
          : tenant.id
      );
      const firstActive =
        cached.couriers.find((c) => c.isActive !== false) || cached.couriers[0];
      setCourierUserId(firstActive ? firstActive.supabaseUserId || firstActive.id : "");
      setHasHydratedData(true);
      setLoading(false);
    } else {
      setBranches([]);
      setCouriers([]);
      setOrders([]);
      setRoutes([]);
      setLiveMap(null);
      setLiveMapLastUpdatedAt(null);
      setOriginTenantId(tenant.id);
      setCourierUserId("");
      setHasHydratedData(false);
      setLoading(true);
    }
  }, [tenant.id]);

  const liveMapInFlightRef = useRef<boolean>(false);
  const overviewInFlightRef = useRef<boolean>(false);
  const overviewQueuedRef = useRef<boolean>(false);
  const branchesRef = useRef<DeliveryHubBranch[]>(branches);
  const selectedBranchIdRef = useRef<string>(selectedBranchId);
  const originTenantIdRef = useRef<string>(originTenantId);
  const courierUserIdRef = useRef<string>(courierUserId);
  const hasHydratedDataRef = useRef<boolean>(hasHydratedData);
  const draftStopsRef = useRef<DraftStop[]>(draftStops);
  const reassignRouteRef = useRef<DeliveryRoute | null>(reassignRoute);
  const routePeriodRef = useRef(routePeriod);
  const routeCustomDateRef = useRef(routeCustomDate);

  useEffect(() => {
    branchesRef.current = branches;
  }, [branches]);
  useEffect(() => {
    selectedBranchIdRef.current = selectedBranchId;
  }, [selectedBranchId]);
  useEffect(() => {
    originTenantIdRef.current = originTenantId;
  }, [originTenantId]);
  useEffect(() => {
    courierUserIdRef.current = courierUserId;
  }, [courierUserId]);
  useEffect(() => {
    hasHydratedDataRef.current = hasHydratedData;
  }, [hasHydratedData]);
  useEffect(() => {
    draftStopsRef.current = draftStops;
  }, [draftStops]);
  useEffect(() => {
    reassignRouteRef.current = reassignRoute;
  }, [reassignRoute]);
  useEffect(() => {
    routePeriodRef.current = routePeriod;
  }, [routePeriod]);
  useEffect(() => {
    routeCustomDateRef.current = routeCustomDate;
  }, [routeCustomDate]);

  useEffect(() => {
    const t = setInterval(() => setTickNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const hubFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) =>
      deliveryHubFetch(input, init, {
        tenantId: tenant.id,
        fallbackToken: session?.access_token,
      }),
    [tenant.id, session?.access_token]
  );

  const buildPeriodQueryParams = useCallback(
    (period: "today" | "yesterday" | "7d" | "custom", customDate: string) => {
      const todaySp = getSpDateKey();
      if (period === "today") {
        return `from=${encodeURIComponent(todaySp)}&to=${encodeURIComponent(todaySp)}&includeActive=true`;
      }
      if (period === "yesterday") {
        const yest = getSpOffsetDateKey(-1);
        return `from=${encodeURIComponent(yest)}&to=${encodeURIComponent(yest)}`;
      }
      if (period === "7d") {
        const from7 = getSpOffsetDateKey(-6);
        return `from=${encodeURIComponent(from7)}&to=${encodeURIComponent(todaySp)}&includeActive=true`;
      }
      const target = /^\d{4}-\d{2}-\d{2}$/.test(customDate) ? customDate : todaySp;
      return `from=${encodeURIComponent(target)}&to=${encodeURIComponent(target)}`;
    },
    []
  );

  const buildRoutesEndpoint = useCallback(
    (period: "today" | "yesterday" | "7d" | "custom", customDate: string) =>
      `/api/v1/delivery-hub/routes?${buildPeriodQueryParams(period, customDate)}`,
    [buildPeriodQueryParams]
  );

  const buildOverviewEndpoint = useCallback(
    (period: "today" | "yesterday" | "7d" | "custom", customDate: string) =>
      `/api/v1/delivery-hub/overview?${buildPeriodQueryParams(period, customDate)}`,
    [buildPeriodQueryParams]
  );

  const loadRoutesOnly = useCallback(
    async (period: "today" | "yesterday" | "7d" | "custom", customDate: string) => {
      if (hubDisabledNotice) return;
      setRoutesLoading(true);
      try {
        const res = await hubFetch(buildRoutesEndpoint(period, customDate), { cache: "no-store" });
        const json = await res.json();
        if (res.status === 401) {
          setAuthExpired(true);
          return;
        }
        if (res.ok && json?.success) {
          const nextRoutes: DeliveryRoute[] = json.routes || [];
          setRoutes(nextRoutes);
          const pKey = buildOverviewPeriodKey(period, customDate);
          const existing = readOverviewCache(tenant.id, pKey);
          if (existing) {
            writeOverviewCache(tenant.id, pKey, {
              ...existing,
              routes: nextRoutes,
              periodKey: pKey,
              savedAt: Date.now(),
            });
          }
        }
      } catch (_) {
      } finally {
        setRoutesLoading(false);
      }
    },
    [hubFetch, hubDisabledNotice, buildRoutesEndpoint, tenant.id]
  );

  const loadAll = useCallback(
    async (opts?: { force?: boolean }) => {
      if (overviewInFlightRef.current) {
        if (opts?.force) overviewQueuedRef.current = true;
        return;
      }
      overviewInFlightRef.current = true;
      setError(null);

      const isCold = !hasHydratedDataRef.current;
      if (isCold) {
        setLoading(true);
      } else {
        setRevalidating(true);
      }

      const period = routePeriodRef.current;
      const customDate = routeCustomDateRef.current;
      const periodKey = buildOverviewPeriodKey(period, customDate);

      try {
        // 1 ÚNICA chamada HTTP agregada: filiais + motoboys + fila + rotas + liveMap/KPIs
        const res = await hubFetch(buildOverviewEndpoint(period, customDate), {
          cache: "no-store",
        });
        const data = await res.json();
        if (!res.ok || data?.success === false) {
          if (res.status === 403 && data?.code === "DELIVERY_HUB_DISABLED") {
            setHubDisabledNotice(data.error);
            setLoading(false);
            return;
          }
          if (res.status === 401) {
            setAuthExpired(true);
            throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
          }
          throw new Error(data?.error || "Erro ao carregar Gestor de Entregas.");
        }

        setAuthExpired(false);
        setHubDisabledNotice(null);

        const loadedBranches: DeliveryHubBranch[] = data.branches || [];
        const loadedCouriers: DeliveryHubCourier[] = data.couriers || [];
        const loadedOrders: DeliveryHubOrder[] = data.orders || [];
        const loadedRoutes: DeliveryRoute[] = data.routes || [];
        const loadedLiveMap: DeliveryLiveMapData | null = data.liveMap || null;
        const resolvedSla = data.slaMinutes ? Number(data.slaMinutes) : tenant.deliverySlaMinutes || 45;
        const nowTs = Date.now();

        setBranches(loadedBranches);
        setCouriers(loadedCouriers);
        setOrders(loadedOrders);
        setRoutes(loadedRoutes);
        if (loadedLiveMap) {
          setLiveMap(loadedLiveMap);
          setLiveMapLastUpdatedAt(nowTs);
        }
        if (data.slaMinutes) setSlaMinutes(resolvedSla);
        setHasHydratedData(true);

        writeOverviewCache(tenant.id, periodKey, {
          branches: loadedBranches,
          couriers: loadedCouriers,
          orders: loadedOrders,
          routes: loadedRoutes,
          liveMap: loadedLiveMap,
          slaMinutes: resolvedSla,
          savedAt: nowTs,
          periodKey,
        });

        if (
          selectedBranchIdRef.current !== "all" &&
          !loadedBranches.some((b) => b.id === selectedBranchIdRef.current)
        ) {
          setSelectedBranchId("all");
        }
        if (
          loadedBranches.length > 0 &&
          !loadedBranches.some((b) => b.id === originTenantIdRef.current)
        ) {
          setOriginTenantId(loadedBranches[0].id);
        }
        if (loadedCouriers.length > 0 && !courierUserIdRef.current) {
          const firstActive =
            loadedCouriers.find((c) => c.isActive !== false) || loadedCouriers[0];
          if (firstActive) setCourierUserId(firstActive.supabaseUserId || firstActive.id);
        }
      } catch (err: any) {
        setError(err?.message || "Erro ao atualizar dados do Gestor de Entregas.");
      } finally {
        overviewInFlightRef.current = false;
        setLoading(false);
        setRevalidating(false);
        if (overviewQueuedRef.current) {
          overviewQueuedRef.current = false;
          void loadAllRef.current();
        }
      }
    },
    [hubFetch, tenant.id, tenant.deliverySlaMinutes, buildOverviewEndpoint]
  );

  const refreshLiveMapOnly = useCallback(async () => {
    if (hubDisabledNotice || liveMapInFlightRef.current) return;
    liveMapInFlightRef.current = true;
    setLiveMapLoading(true);
    try {
      const res = await hubFetch(`/api/v1/delivery-hub/live-map?_t=${Date.now()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        setError(data?.error || "Sua sessão expirou. Faça login novamente.");
        return;
      }
      if (res.ok && data?.success) {
        setAuthExpired(false);
        setLiveMap(data);
        setLiveMapLastUpdatedAt(Date.now());
      }
    } catch (_) {
    } finally {
      liveMapInFlightRef.current = false;
      setLiveMapLoading(false);
    }
  }, [hubFetch, hubDisabledNotice]);

  const loadNearestCouriers = useCallback(
    async (targetOriginId: string) => {
      if (!targetOriginId || hubDisabledNotice) return;
      setNearestLoading(true);
      try {
        const res = await hubFetch(
          `/api/v1/delivery-hub/nearest-couriers?originTenantId=${encodeURIComponent(targetOriginId)}`
        );
        const data = await res.json();
        if (res.status === 401) {
          setAuthExpired(true);
          setError(data?.error || "Sua sessão expirou. Faça login novamente.");
          return;
        }
        if (res.ok && data?.success) {
          setAuthExpired(false);
          setNearestCouriers(data.couriers || []);
          setNearestOriginName(data.originBranchName || "Filial");
        }
      } catch (_) {
      } finally {
        setNearestLoading(false);
      }
    },
    [hubFetch, hubDisabledNotice]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Busca sugestão de motoboys mais próximos sob demanda (apenas quando o operador está montando rota)
  useEffect(() => {
    if (originTenantId && branches.length > 0 && draftStops.length > 0 && !hubDisabledNotice) {
      void loadNearestCouriers(originTenantId);
    }
  }, [originTenantId, branches.length, draftStops.length, hubDisabledNotice, loadNearestCouriers]);

  const loadAllRef = useRef(loadAll);
  const refreshLiveMapOnlyRef = useRef(refreshLiveMapOnly);
  const loadNearestCouriersRef = useRef(loadNearestCouriers);
  useEffect(() => {
    loadAllRef.current = loadAll;
  }, [loadAll]);
  useEffect(() => {
    refreshLiveMapOnlyRef.current = refreshLiveMapOnly;
  }, [refreshLiveMapOnly]);
  useEffect(() => {
    loadNearestCouriersRef.current = loadNearestCouriers;
  }, [loadNearestCouriers]);

  // Loop dedicado de 5s (encadeado com anti-empilhamento) + foco/visibilidade enquanto Mapa ao Vivo estiver montado
  useEffect(() => {
    if (hubDisabledNotice || subTab !== "tower" || towerMode !== "map") return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(async () => {
        if (cancelled) return;
        if (typeof document === "undefined" || document.visibilityState === "visible") {
          await refreshLiveMapOnlyRef.current();
        }
        scheduleNext();
      }, 5000);
    };

    // Dispara imediatamente ao abrir a aba Mapa ao Vivo
    void refreshLiveMapOnlyRef.current().finally(() => {
      scheduleNext();
    });

    const handleWakeUp = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (timerId) clearTimeout(timerId);
      void refreshLiveMapOnlyRef.current().finally(() => {
        scheduleNext();
      });
    };

    document.addEventListener("visibilitychange", handleWakeUp);
    window.addEventListener("focus", handleWakeUp);

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
      document.removeEventListener("visibilitychange", handleWakeUp);
      window.removeEventListener("focus", handleWakeUp);
    };
  }, [tenant.id, hubDisabledNotice, subTab, towerMode]);

  // Realtime (acelerador instantâneo com patch direto + coalesce) + 15s polling leve da torre
  useEffect(() => {
    if (hubDisabledNotice) return;
    let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleOverviewRefresh = (includeNearest = false) => {
      if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
      realtimeDebounceTimer = setTimeout(() => {
        void loadAllRef.current({ force: true });
        if (
          includeNearest &&
          originTenantIdRef.current &&
          (draftStopsRef.current.length > 0 || reassignRouteRef.current !== null)
        ) {
          void loadNearestCouriersRef.current(originTenantIdRef.current);
        }
      }, 250);
    };

    const poll = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void loadAllRef.current();
      if (
        originTenantIdRef.current &&
        (draftStopsRef.current.length > 0 || reassignRouteRef.current !== null)
      ) {
        void loadNearestCouriersRef.current(originTenantIdRef.current);
      }
    }, 15000);

    const channel = supabase
      .channel(`delivery-hub-tower-${tenant.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        scheduleOverviewRefresh(false);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_routes" }, () => {
        scheduleOverviewRefresh(true);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_route_stops" }, () => {
        scheduleOverviewRefresh(false);
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "courier_locations" },
        (payload: any) => {
          const row = payload?.new;
          if (row && row.courier_user_id) {
            const allowedTenantIds = new Set(branchesRef.current.map((b) => String(b.id)));
            if (row.tenant_id && allowedTenantIds.has(String(row.tenant_id))) {
              const rowCid = String(row.courier_user_id);
              const nextLat =
                row.lat !== undefined && row.lat !== null && Number.isFinite(Number(row.lat))
                  ? Number(row.lat)
                  : null;
              const nextLng =
                row.lng !== undefined && row.lng !== null && Number.isFinite(Number(row.lng))
                  ? Number(row.lng)
                  : null;
              const nextOnline = Boolean(row.is_online);

              setLiveMap((prev) => {
                if (!prev) return prev;
                let matchedAny = false;
                const updatedCouriers = prev.couriers.map((c) => {
                  const isMatch =
                    c.id === rowCid ||
                    c.supabaseUserId === rowCid ||
                    c.courierUserId === rowCid;
                  if (!isMatch) return c;
                  matchedAny = true;
                  const nextAvail = !nextOnline
                    ? "OFFLINE"
                    : row.availability_status === "IN_ROUTE" ||
                      row.availability_status === "PLANNED_ROUTE" ||
                      row.availability_status === "AVAILABLE"
                    ? row.availability_status
                    : c.availabilityStatus !== "OFFLINE"
                    ? c.availabilityStatus
                    : "AVAILABLE";
                  return {
                    ...c,
                    isOnline: nextOnline,
                    availabilityStatus: nextAvail,
                    isSignalStale: false,
                    lat: nextLat ?? c.lat,
                    lng: nextLng ?? c.lng,
                    speedKmh:
                      row.speed_kmh !== undefined && row.speed_kmh !== null
                        ? Number(row.speed_kmh)
                        : c.speedKmh,
                    heading:
                      row.heading !== undefined && row.heading !== null
                        ? Number(row.heading)
                        : c.heading,
                    accuracyMeters:
                      row.accuracy_meters !== undefined && row.accuracy_meters !== null
                        ? Number(row.accuracy_meters)
                        : c.accuracyMeters,
                    batteryLevel:
                      row.battery_level !== undefined && row.battery_level !== null
                        ? Number(row.battery_level)
                        : c.batteryLevel,
                    lastPingAt: row.last_ping_at || new Date().toISOString(),
                    lastPingSecondsAgo: 0,
                  };
                });

                if (!matchedAny) return prev;

                let couriersOnline = 0;
                let couriersAvailable = 0;
                for (const c of updatedCouriers) {
                  const freshOnline = Boolean(c.isOnline && !c.isSignalStale);
                  if (freshOnline) couriersOnline += 1;
                  if (
                    freshOnline &&
                    c.availabilityStatus === "AVAILABLE" &&
                    c.lat !== null &&
                    c.lng !== null &&
                    Number.isFinite(c.lat) &&
                    Number.isFinite(c.lng)
                  ) {
                    couriersAvailable += 1;
                  }
                }

                return {
                  ...prev,
                  couriers: updatedCouriers,
                  kpis: {
                    ...prev.kpis,
                    couriersOnline,
                    couriersAvailable,
                  },
                };
              });
              setLiveMapLastUpdatedAt(Date.now());
            }
          }

          if (
            originTenantIdRef.current &&
            (draftStopsRef.current.length > 0 || reassignRouteRef.current !== null)
          ) {
            void loadNearestCouriersRef.current(originTenantIdRef.current);
          }
        }
      )
      .subscribe();

    return () => {
      if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
      clearInterval(poll);
      supabase.removeChannel(channel);
    };
  }, [tenant.id, hubDisabledNotice]);

  const branchScopedOrders = useMemo(() => {
    if (selectedBranchId === "all") return orders;
    return orders.filter((o) => o.branchId === selectedBranchId);
  }, [orders, selectedBranchId]);

  const isOrderSlaBreached = useCallback(
    (o: DeliveryHubOrder) => {
      if (o.hubStage === "delivered" || o.hubStage === "failed" || o.deliveryStatus === "DELIVERED") {
        return false;
      }
      return formatElapsedSla(o.date, o.branchSlaMinutes || slaMinutes, tickNow).isLate;
    },
    [slaMinutes, tickNow]
  );

  const statusCounts = useMemo(() => {
    const todaySp = getSpDateKey(tickNow);
    let preparing = 0;
    let ready = 0;
    let inRoute = 0;
    let delivered = 0;
    let failed = 0;
    let slaAlerts = 0;
    let allCoherent = 0;

    for (const o of branchScopedOrders) {
      const oAny = o as any;
      const deliveredDateSp = getSpDateKey(oAny.deliveredAt || o.date);
      const createdDateSp = getSpDateKey(o.date);
      const isDelivered = o.hubStage === "delivered" || o.deliveryStatus === "DELIVERED";
      const isSlaLate = isOrderSlaBreached(o);

      if (o.hubStage === "preparing") preparing += 1;
      else if (o.hubStage === "ready") ready += 1;
      else if (o.hubStage === "in_route") inRoute += 1;
      else if (o.hubStage === "failed") failed += 1;
      else if (isDelivered && deliveredDateSp === todaySp) delivered += 1;

      if (o.hubStage === "failed" || isSlaLate) {
        slaAlerts += 1;
      }

      // Coerência do filtro "Todos": pedidos de hoje (SP) + quaisquer pedidos ainda em aberto de dias anteriores
      if (!isDelivered || deliveredDateSp === todaySp || createdDateSp === todaySp) {
        allCoherent += 1;
      }
    }

    return {
      preparing,
      ready,
      in_route: inRoute,
      delivered,
      failed,
      sla_alerts: slaAlerts,
      all: allCoherent,
    } as Record<string, number>;
  }, [branchScopedOrders, tickNow, isOrderSlaBreached]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const todaySp = getSpDateKey(tickNow);
    return branchScopedOrders.filter((o) => {
      const oAny = o as any;
      const isDelivered = o.hubStage === "delivered" || o.deliveryStatus === "DELIVERED";
      const deliveredDateSp = getSpDateKey(oAny.deliveredAt || o.date);
      const createdDateSp = getSpDateKey(o.date);

      if (statusFilter === "preparing" && o.hubStage !== "preparing") return false;
      if (statusFilter === "ready" && o.hubStage !== "ready") return false;
      if (statusFilter === "in_route" && o.hubStage !== "in_route") return false;
      if (statusFilter === "failed" && o.hubStage !== "failed") return false;
      if (statusFilter === "sla_alerts") {
        if (o.hubStage !== "failed" && !isOrderSlaBreached(o)) return false;
      }
      if (statusFilter === "delivered") {
        if (!isDelivered || deliveredDateSp !== todaySp) return false;
      }
      if (statusFilter === "all") {
        // Mostra todos os pedidos de hoje (SP) + quaisquer ainda em aberto de dias anteriores
        if (isDelivered && deliveredDateSp !== todaySp && createdDateSp !== todaySp) {
          return false;
        }
      }

      if (!q) return true;
      return (
        String(o.id).toLowerCase().includes(q) ||
        formatShortOrderCode(o.id).toLowerCase().includes(q) ||
        String(o.customer?.name || "").toLowerCase().includes(q) ||
        String(o.customer?.neighborhood || "").toLowerCase().includes(q) ||
        String(o.customer?.address || "").toLowerCase().includes(q) ||
        String(o.branchName || "").toLowerCase().includes(q) ||
        String(o.assignedCourierName || "").toLowerCase().includes(q)
      );
    });
  }, [branchScopedOrders, statusFilter, searchTerm, tickNow, isOrderSlaBreached]);

  // Agrupamento em tempo real dos motoboys para o KPI "Motoboys Online" e Modal/Drawer
  const courierDirectory = useMemo(() => {
    const liveList: any[] = Array.isArray(liveMap?.couriers) ? liveMap.couriers : [];
    const phoneById = new Map<string, string>();
    for (const c of couriers) {
      if (c.phone) {
        if (c.id) phoneById.set(String(c.id), c.phone);
        if (c.supabaseUserId) phoneById.set(String(c.supabaseUserId), c.phone);
      }
    }

    const baseList =
      liveList.length > 0
        ? liveList
        : couriers
            .filter((c) => c.isActive !== false)
            .map((c) => ({
              id: c.id,
              supabaseUserId: c.supabaseUserId || null,
              courierUserId: c.supabaseUserId || c.id,
              name: c.name,
              phone: c.phone || "",
              vehicleInfo: c.vehicleInfo || "",
              isOnline: false,
              availabilityStatus: "OFFLINE",
              isSignalStale: true,
              activeStopsRemaining: 0,
              activeStopsTotal: 0,
              todayDeliveredCount: 0,
              lat: null,
              lng: null,
              lastPingAt: null,
              lastPingSecondsAgo: null,
              activeOriginBranchName: null,
              activeRouteStartedAt: null,
              activeRouteStatus: null,
            }));

    const free: any[] = [];
    const inRoute: any[] = [];
    const offline: any[] = [];

    for (const raw of baseList) {
      const resolvedPhone =
        raw.phone ||
        phoneById.get(String(raw.courierUserId || "")) ||
        phoneById.get(String(raw.supabaseUserId || "")) ||
        phoneById.get(String(raw.id || "")) ||
        "";
      const hasCoords =
        raw.lat !== null &&
        raw.lat !== undefined &&
        raw.lng !== null &&
        raw.lng !== undefined &&
        Number.isFinite(Number(raw.lat)) &&
        Number.isFinite(Number(raw.lng));
      const gpsInfo = formatGpsFreshness(
        Boolean(raw.isOnline),
        hasCoords,
        raw.lastPingAt,
        raw.lastPingSecondsAgo,
        tickNow
      );
      const item = {
        ...raw,
        phone: resolvedPhone,
        hasCoords,
        gpsInfo,
        todayDeliveredCount: Number(raw.todayDeliveredCount) || 0,
      };

      if (!raw.isOnline || raw.availabilityStatus === "OFFLINE") {
        offline.push(item);
      } else if (raw.availabilityStatus === "IN_ROUTE" || raw.availabilityStatus === "PLANNED_ROUTE") {
        inRoute.push(item);
      } else {
        free.push(item);
      }
    }

    free.sort((a, b) => Number(b.hasCoords) - Number(a.hasCoords) || a.name.localeCompare(b.name));
    inRoute.sort((a, b) => a.name.localeCompare(b.name));
    offline.sort((a, b) => b.todayDeliveredCount - a.todayDeliveredCount || a.name.localeCompare(b.name));

    return { free, inRoute, offline };
  }, [liveMap?.couriers, couriers, tickNow]);

  // Sub-filtros e ordenação inteligente das Rotas Recentes
  const routeCourierOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of routes) {
      if (r.courier_user_id) {
        map.set(String(r.courier_user_id), r.courier_name || "Motoboy");
      }
    }
    for (const c of couriers) {
      if (c.isActive !== false) {
        const cid = String(c.supabaseUserId || c.id);
        if (!map.has(cid)) map.set(cid, c.name);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [routes, couriers]);

  const routeStatusCounts = useMemo(() => {
    const scopedByCourier =
      routeCourierFilter === "all"
        ? routes
        : routes.filter((r) => String(r.courier_user_id || "") === routeCourierFilter);
    let active = 0;
    let completed = 0;
    for (const r of scopedByCourier) {
      if (r.status === "PLANNED" || r.status === "IN_PROGRESS") active += 1;
      else if (r.status === "COMPLETED") completed += 1;
    }
    return {
      all: scopedByCourier.length,
      active,
      completed,
    };
  }, [routes, routeCourierFilter]);

  const filteredSortedRoutes = useMemo(() => {
    const rank = (status?: string) => {
      if (status === "IN_PROGRESS") return 0;
      if (status === "PLANNED") return 1;
      if (status === "COMPLETED") return 2;
      return 3;
    };

    return routes
      .filter((r) => {
        if (routeCourierFilter !== "all" && String(r.courier_user_id || "") !== routeCourierFilter) {
          return false;
        }
        if (routeStatusFilter === "active") {
          return r.status === "PLANNED" || r.status === "IN_PROGRESS";
        }
        if (routeStatusFilter === "completed") {
          return r.status === "COMPLETED";
        }
        return true;
      })
      .sort((a, b) => {
        const ra = rank(a.status);
        const rb = rank(b.status);
        if (ra !== rb) return ra - rb;
        const ta = new Date((a as any).completed_at || a.started_at || a.created_at || 0).getTime();
        const tb = new Date((b as any).completed_at || b.started_at || b.created_at || 0).getTime();
        // Em andamento / aguardando: mais antigas primeiro (maior urgência); concluídas: mais recentes primeiro
        if (ra <= 1) return ta - tb;
        return tb - ta;
      });
  }, [routes, routeStatusFilter, routeCourierFilter]);

  const activeCourierLoads = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of routes) {
      if (r.status === "PLANNED" || r.status === "IN_PROGRESS") {
        const key = String(r.courier_user_id || "");
        map.set(key, (map.get(key) || 0) + (r.stops?.length || 0));
      }
    }
    return map;
  }, [routes]);

  const isOrderSelected = (orderId: string) => draftStops.some((s) => s.orderId === orderId);

  const toggleSelectOrder = (order: DeliveryHubOrder) => {
    setOptimizationMeta(null);
    setDraftStops((prev) => {
      if (prev.some((s) => s.orderId === order.id)) {
        return prev.filter((s) => s.orderId !== order.id);
      }
      if (prev.length === 0 && order.branchId) {
        setOriginTenantId(order.branchId);
      }
      return [
        ...prev,
        {
          orderId: order.id,
          tenantId: order.branchId || tenant.id,
          order,
          isPriorityFirst: false,
        },
      ];
    });
  };

  const togglePriorityFirst = (orderId: string) => {
    setOptimizationMeta(null);
    setDraftStops((prev) => {
      const target = prev.find((s) => s.orderId === orderId);
      const nextValue = !target?.isPriorityFirst;
      const updated = prev.map((s) => ({
        ...s,
        isPriorityFirst: s.orderId === orderId ? nextValue : false,
      }));
      if (nextValue) {
        const picked = updated.find((s) => s.orderId === orderId)!;
        const rest = updated.filter((s) => s.orderId !== orderId);
        return [picked, ...rest];
      }
      return updated;
    });
  };

  const moveDraftStop = (index: number, delta: -1 | 1) => {
    setOptimizationMeta(null);
    setDraftStops((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, item);
      return copy;
    });
  };

  const handleMarkReady = async (order: DeliveryHubOrder) => {
    try {
      const res = await hubFetch(`/api/v1/delivery-hub/orders/${encodeURIComponent(order.id)}/ready-for-pickup`, {
        method: "POST",
        body: JSON.stringify({ tenantId: order.branchId }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao marcar pedido como pronto.");
      }
      setAuthExpired(false);
      setSuccessMsg(`Pedido #${String(order.id).slice(-6)} marcado como Pronto para Coleta.`);
      setTimeout(() => setSuccessMsg(null), 3500);
      await loadAll({ force: true });
    } catch (err: any) {
      setError(err?.message || "Erro ao atualizar pedido.");
    }
  };

  const handleOptimizeRoute = async () => {
    if (draftStops.length === 0) return;
    setOptimizing(true);
    setError(null);
    try {
      const res = await hubFetch("/api/v1/delivery-hub/optimize-route", {
        method: "POST",
        body: JSON.stringify({
          originTenantId,
          stops: draftStops.map((s) => ({
            orderId: s.orderId,
            tenantId: s.tenantId,
            isPriorityFirst: s.isPriorityFirst,
          })),
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Falha ao otimizar rota.");
      }
      setAuthExpired(false);

      const ordered = Array.isArray(data.orderedStops) ? data.orderedStops : [];
      setDraftStops((prev) => {
        const byId = new Map(prev.map((p) => [p.orderId, p]));
        const nextList: DraftStop[] = [];
        for (const item of ordered) {
          const found = byId.get(item.orderId);
          if (found) {
            nextList.push({ ...found, isPriorityFirst: Boolean(item.isPriorityFirst) });
          }
        }
        return nextList.length > 0 ? nextList : prev;
      });

      setOptimizationMeta({
        distanceKm: Number(data.totalDistanceKm || 0),
        durationMinutes: Number(data.estimatedDurationMinutes || 0),
        googleMapsUrl: String(data.googleMapsUrl || ""),
        source: String(data.optimizationSource || "haversine"),
      });
    } catch (err: any) {
      setError(err?.message || "Erro ao calcular melhor ordem.");
    } finally {
      setOptimizing(false);
    }
  };

  const buildCourierNotificationFeedback = (
    courierNameRaw: string,
    courierNotification?: {
      sent?: boolean;
      reason?: "missing_phone" | "whatsapp_disconnected" | "send_failed" | "already_assigned";
    }
  ): { message: string; isWarning: boolean } => {
    const cleanName = String(courierNameRaw || "Motoboy").trim() || "Motoboy";
    if (courierNotification?.sent === true) {
      return {
        message: `Pedido direcionado para ${cleanName} e aviso enviado no WhatsApp.`,
        isWarning: false,
      };
    }
    if (courierNotification?.reason === "missing_phone") {
      return {
        message: `Pedido direcionado para ${cleanName} (cadastre o WhatsApp do motoboy para avisos automáticos).`,
        isWarning: true,
      };
    }
    if (
      courierNotification?.reason === "whatsapp_disconnected" ||
      courierNotification?.reason === "send_failed"
    ) {
      return {
        message: `Pedido direcionado para ${cleanName} (não foi possível avisar no WhatsApp agora).`,
        isWarning: true,
      };
    }
    return {
      message: `Pedido direcionado para ${cleanName}.`,
      isWarning: false,
    };
  };

  const handleCreateRoute = async () => {
    if (draftStops.length === 0) return;
    if (!courierUserId) {
      setError("Selecione um motoboy antes de criar a rota.");
      return;
    }
    setCreatingRoute(true);
    setError(null);
    try {
      const selectedCourier = couriers.find(
        (c) => (c.supabaseUserId || c.id) === courierUserId || c.id === courierUserId
      );
      const targetCourierName = selectedCourier?.name || "Motoboy";
      const res = await hubFetch("/api/v1/delivery-hub/routes", {
        method: "POST",
        body: JSON.stringify({
          originTenantId,
          courierUserId: selectedCourier?.supabaseUserId || courierUserId,
          courierName: targetCourierName,
          notes: routeNotes,
          totalDistanceKm: optimizationMeta?.distanceKm ?? undefined,
          estimatedDurationMin: optimizationMeta?.durationMinutes ?? undefined,
          googleMapsUrl: optimizationMeta?.googleMapsUrl ?? undefined,
          stops: draftStops.map((s) => ({
            orderId: s.orderId,
            tenantId: s.tenantId,
            isPriority: s.isPriorityFirst,
            isPriorityFirst: s.isPriorityFirst,
          })),
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao criar rota.");
      }
      setAuthExpired(false);

      const resolvedCourierName = data?.route?.courier_name || targetCourierName;
      const feedback = buildCourierNotificationFeedback(resolvedCourierName, data?.courierNotification);
      if (feedback.isWarning) {
        toast.warning(feedback.message);
      } else {
        toast.success(feedback.message);
      }

      setDraftStops([]);
      setRouteNotes("");
      setOptimizationMeta(null);
      setSuccessMsg(feedback.message);
      setTimeout(() => setSuccessMsg(null), 5000);
      await loadAll({ force: true });
    } catch (err: any) {
      setError(err?.message || "Erro ao criar rota.");
    } finally {
      setCreatingRoute(false);
    }
  };

  const handleCancelRoute = async (routeId: string) => {
    try {
      const res = await hubFetch(`/api/v1/delivery-hub/routes/${encodeURIComponent(routeId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Não foi possível cancelar a rota.");
      }
      setAuthExpired(false);
      await loadAll({ force: true });
    } catch (err: any) {
      setError(err?.message || "Erro ao cancelar rota.");
    }
  };

  const handleConfirmReassign = async () => {
    if (!reassignRoute || !reassignCourierId) return;
    setReassignBusy(true);
    setError(null);
    try {
      const selectedCourier = couriers.find(
        (c) => (c.supabaseUserId || c.id) === reassignCourierId || c.id === reassignCourierId
      );
      const targetCourierName = selectedCourier?.name || "Motoboy";
      const res = await hubFetch(
        `/api/v1/delivery-hub/routes/${encodeURIComponent(reassignRoute.id)}/reassign`,
        {
          method: "POST",
          body: JSON.stringify({ newCourierUserId: reassignCourierId }),
        }
      );
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Não foi possível reatribuir a rota.");
      }
      setAuthExpired(false);

      const resolvedCourierName = data?.route?.courier_name || targetCourierName;
      const feedback = buildCourierNotificationFeedback(resolvedCourierName, data?.courierNotification);
      if (feedback.isWarning) {
        toast.warning(feedback.message);
      } else {
        toast.success(feedback.message);
      }

      setReassignRoute(null);
      setReassignCourierId("");
      setSuccessMsg(feedback.message);
      setTimeout(() => setSuccessMsg(null), 5000);
      await loadAll({ force: true });
    } catch (err: any) {
      setError(err?.message || "Erro ao reatribuir motoboy.");
    } finally {
      setReassignBusy(false);
    }
  };

  const handleGeocodeMissingBranches = async (branchIds: string[]) => {
    if (branchIds.length === 0) return;
    setGeocodingBranches(true);
    setError(null);
    try {
      for (const id of branchIds) {
        const res = await hubFetch(`/api/v1/delivery-hub/branches/${encodeURIComponent(id)}/geocode`, {
          method: "POST",
          body: JSON.stringify({ persist: true }),
        });
        if (res.status === 401) {
          setAuthExpired(true);
          throw new Error("Sua sessão expirou. Faça login novamente.");
        }
      }
      setAuthExpired(false);
      await loadAll({ force: true });
      setSuccessMsg("Coordenadas das filiais atualizadas no mapa!");
      setTimeout(() => setSuccessMsg(null), 3500);
    } catch (err: any) {
      setError(err?.message || "Erro ao buscar coordenadas das filiais.");
    } finally {
      setGeocodingBranches(false);
    }
  };

  const handleSelectOrderFromMap = useCallback(
    (orderId: string, branchId: string) => {
      const existing = orders.find((o) => o.id === orderId);
      if (existing) {
        toggleSelectOrder(existing);
        return;
      }
      const mapOrd = liveMap?.orders?.find((o) => o.id === orderId);
      if (!mapOrd) return;
      const synthetic: DeliveryHubOrder = {
        id: mapOrd.id,
        tenantId: mapOrd.tenantId,
        branchId: mapOrd.branchId || branchId,
        branchName: mapOrd.branchName,
        branchColor: mapOrd.branchColor,
        branchSlaMinutes: mapOrd.slaLimitMinutes,
        requiresPrescription: mapOrd.requiresPrescription,
        hubStage: mapOrd.hubStage,
        items: [],
        total: mapOrd.total,
        date: new Date(Date.now() - mapOrd.slaElapsedMinutes * 60000).toISOString(),
        status: "confirmed",
        customer: {
          name: mapOrd.customerName,
          phone: "",
          address: mapOrd.address || "",
          addressNumber: "",
          neighborhood: mapOrd.neighborhood || "",
          city: "",
          paymentMethod:
            mapOrd.paymentMethod === "Cartão" ||
            mapOrd.paymentMethod === "Dinheiro" ||
            mapOrd.paymentMethod === "Mercado Pago" ||
            mapOrd.paymentMethod === "Pix"
              ? mapOrd.paymentMethod
              : "Pix",
          ...(mapOrd.pixPaymentMode ? { pixPaymentMode: mapOrd.pixPaymentMode } : {}),
        },
        ...(mapOrd.pixPaymentMode
          ? { pixPaymentMode: mapOrd.pixPaymentMode, pix_payment_mode: mapOrd.pixPaymentMode }
          : {}),
        lat: mapOrd.lat,
        lng: mapOrd.lng,
      };
      toggleSelectOrder(synthetic);
    },
    [orders, liveMap?.orders]
  );

  const recommendedNearestCourier = useMemo(
    () => nearestCouriers.find((c) => c.isRecommended) || null,
    [nearestCouriers]
  );

  const buildCourierWhatsappUrl = (route: DeliveryRoute) => {
    const courierObj = couriers.find(
      (c) => c.supabaseUserId === route.courier_user_id || c.id === route.courier_user_id
    );
    const rawPhone = String(courierObj?.phone || "").replace(/\D/g, "");
    const lines = [
      `🏍️ *Nova Rota de Entregas Atribuída*`,
      `Olá, ${route.courier_name || "Motoboy"}!`,
      `Saída: *${route.originBranchName || tenant.name}*`,
      `Paradas (${route.stops?.length || 0}):`,
      ...(route.stops || []).map(
        (st, idx) =>
          `${idx + 1}. [${st.branchName || "Filial"}] ${st.order?.customer?.name || "Cliente"} - ${st.order?.customer?.address || ""} ${st.order?.customer?.addressNumber || ""}${st.requiresPrescription ? " ⚠️ RECOLHER RECEITA" : ""}`
      ),
      "",
      route.google_maps_url ? `🗺️ Abrir Rota no Maps:\n${route.google_maps_url}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const base = rawPhone
      ? `https://wa.me/${rawPhone.startsWith("55") ? rawPhone : `55${rawPhone}`}`
      : "https://wa.me/";
    return `${base}?text=${encodeURIComponent(lines)}`;
  };

  if (hubDisabledNotice) {
    return (
      <div className="bg-white rounded-3xl border border-gray-100 p-10 text-center max-w-xl mx-auto mt-8 shadow-sm space-y-3">
        <div className="w-14 h-14 bg-amber-50 text-amber-600 rounded-2xl flex items-center justify-center mx-auto">
          <Truck size={28} />
        </div>
        <h3 className="text-xl font-black text-gray-900">Gestor de Entregas Desativado</h3>
        <p className="text-sm text-gray-500">{hubDisabledNotice}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-10 max-w-full overflow-x-clip">
      {/* Header */}
      <div className="bg-white rounded-3xl border border-gray-100 p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div
            className="w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-md shrink-0"
            style={{ backgroundColor: tenant.primaryColor || "#059669" }}
          >
            <Truck size={24} />
          </div>
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
              Gestor de Entregas Multi-Filial
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 font-medium">
              {branches.length > 1
                ? `${branches.length} filiais conectadas em tempo real · SLA alvo de ${slaMinutes} min`
                : `Torre logística da unidade · SLA alvo de ${slaMinutes} min`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isDeliveryManagerOnly && (
            <div className="inline-flex bg-gray-100 p-1 rounded-2xl">
              <button
                type="button"
                onClick={() => setSubTab("tower")}
                className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
                  subTab === "tower"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                Torre de Entregas
              </button>
              <button
                type="button"
                onClick={() => setSubTab("reconciliation")}
                className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
                  subTab === "reconciliation"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                Acerto de Turno
              </button>
            </div>
          )}

          {subTab === "tower" && (
            <button
              type="button"
              onClick={() => void loadAll({ force: true })}
              className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw size={14} className={loading || revalidating ? "animate-spin" : ""} /> Atualizar
            </button>
          )}

          <DeliveryPwaInstallControl
            variant="button"
            tenantId={tenant.id}
            profileLabel="Torre de Entregas"
          />
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-2xl text-sm font-bold flex flex-wrap items-center justify-between gap-3">
          <span>{error}</span>
          <div className="flex items-center gap-2 shrink-0">
            {(authExpired ||
              error.toLowerCase().includes("expir") ||
              error.toLowerCase().includes("token de sessão")) && (
              <button
                type="button"
                onClick={() => void forceDeliveryHubRelogin()}
                className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-colors cursor-pointer"
              >
                Fazer login novamente
              </button>
            )}
            <button
              type="button"
              onClick={() => setError(null)}
              className="p-1 hover:bg-red-100 rounded-lg cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-2xl text-sm font-bold flex items-center gap-2">
          <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {subTab === "reconciliation" ? (
        <DeliveryReconciliationTab
          token={session?.access_token}
          tenantId={tenant.id}
          branches={branches}
          couriers={couriers}
          primaryColor={tenant.primaryColor}
        />
      ) : (
        <div className="space-y-5">
          {/* KPIs Operacionais Ao Vivo (clicáveis como filtro rápido) */}
          {(() => {
            const showColdSkeleton = loading && !hasHydratedData;
            const liveAlerts =
              (liveMap?.kpis.slaBreachedCount ?? 0) + (liveMap?.kpis.failedCount ?? 0);
            const alertsCount = Math.max(liveAlerts, statusCounts.sla_alerts ?? 0);
            const isSelectedAlerts = towerMode === "queue" && statusFilter === "sla_alerts";

            return (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => setCouriersModalOpen(true)}
                  className="bg-white hover:border-emerald-300 hover:shadow-sm border border-gray-100 rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-bold text-gray-500">
                    <span className="truncate">Motoboys Online</span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700 bg-emerald-50 group-hover:bg-emerald-100 px-1.5 py-0.5 rounded-md shrink-0 transition-colors">
                      Ver lista ▾
                    </span>
                  </div>
                  {showColdSkeleton ? (
                    <>
                      <div className="h-7 w-20 bg-gray-200 rounded-lg animate-pulse mt-1.5" />
                      <div className="h-4 w-32 bg-gray-100 rounded-md animate-pulse mt-2" />
                    </>
                  ) : (
                    <>
                      <div className="flex items-baseline gap-2 mt-1">
                        <p className="text-2xl font-black text-gray-900 tabular-nums">
                          {liveMap?.kpis.couriersOnline ?? courierDirectory.free.length + courierDirectory.inRoute.length}
                        </p>
                        <span className="text-[11px] font-bold text-gray-400 tabular-nums">
                          {courierDirectory.free.length} livre{courierDirectory.free.length === 1 ? "" : "s"}
                          {courierDirectory.inRoute.length > 0 ? ` · ${courierDirectory.inRoute.length} em rota` : ""}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 min-h-[18px]">
                        {courierDirectory.free.length > 0 ? (
                          <>
                            <span className="text-[10px] font-black text-emerald-700">
                              {courierDirectory.free.length === 1 ? "Livre:" : "Livres:"}
                            </span>
                            {courierDirectory.free.slice(0, 2).map((c) => (
                              <span
                                key={c.id}
                                className="text-[10px] font-black bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded-md truncate max-w-[92px]"
                              >
                                {formatFirstName(c.name)}
                              </span>
                            ))}
                            {courierDirectory.free.length > 2 && (
                              <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md">
                                +{courierDirectory.free.length - 2}
                              </span>
                            )}
                          </>
                        ) : courierDirectory.inRoute.length > 0 ? (
                          <span className="text-[11px] font-bold text-blue-700">
                            Todos online estão em rota
                          </span>
                        ) : (
                          <span className="text-[11px] font-bold text-gray-400">
                            Nenhum motoboy online agora
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("ready");
                    setTowerMode("queue");
                  }}
                  className={`bg-white hover:border-emerald-300 border rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer ${
                    towerMode === "queue" && statusFilter === "ready"
                      ? "border-emerald-400 ring-2 ring-emerald-100"
                      : "border-gray-100"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold text-gray-500">
                    <span>Prontos p/ Coleta</span>
                    <Package size={15} className="text-amber-600" />
                  </div>
                  {showColdSkeleton ? (
                    <>
                      <div className="h-7 w-12 bg-gray-200 rounded-lg animate-pulse mt-1.5" />
                      <div className="h-3.5 w-28 bg-gray-100 rounded-md animate-pulse mt-2" />
                    </>
                  ) : (
                    <>
                      <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
                        {liveMap?.kpis.readyCount ?? statusCounts.ready ?? 0}
                      </p>
                      <p className="text-[11px] font-bold text-gray-500 mt-0.5">Aguardando despacho</p>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("in_route");
                    setTowerMode("queue");
                  }}
                  className={`bg-white hover:border-blue-300 border rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer ${
                    towerMode === "queue" && statusFilter === "in_route"
                      ? "border-blue-400 ring-2 ring-blue-100"
                      : "border-gray-100"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold text-gray-500">
                    <span>Em Rota</span>
                    <Bike size={15} className="text-blue-600" />
                  </div>
                  {showColdSkeleton ? (
                    <>
                      <div className="h-7 w-12 bg-gray-200 rounded-lg animate-pulse mt-1.5" />
                      <div className="h-3.5 w-24 bg-gray-100 rounded-md animate-pulse mt-2" />
                    </>
                  ) : (
                    <>
                      <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
                        {liveMap?.kpis.inRouteCount ?? statusCounts.in_route ?? 0}
                      </p>
                      <p className="text-[11px] font-bold text-gray-500 mt-0.5">Pedidos na rua</p>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("sla_alerts");
                    setTowerMode("queue");
                  }}
                  className={`rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer border-2 ${
                    !showColdSkeleton && alertsCount > 0
                      ? isSelectedAlerts
                        ? "bg-red-50 border-red-500 ring-2 ring-red-200"
                        : "bg-red-50 border-red-300 hover:border-red-400"
                      : isSelectedAlerts
                      ? "bg-white border-gray-400"
                      : "bg-white border-gray-100 hover:border-gray-200"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold text-gray-600">
                    <span className={!showColdSkeleton && alertsCount > 0 ? "text-red-800" : ""}>
                      SLA / Ocorrências
                    </span>
                    <AlertTriangle
                      size={15}
                      className={!showColdSkeleton && alertsCount > 0 ? "text-red-600" : "text-gray-400"}
                    />
                  </div>
                  {showColdSkeleton ? (
                    <>
                      <div className="h-7 w-12 bg-gray-200 rounded-lg animate-pulse mt-1.5" />
                      <div className="h-3.5 w-24 bg-gray-100 rounded-md animate-pulse mt-2" />
                    </>
                  ) : (
                    <>
                      <p
                        className={`text-2xl font-black mt-1 tabular-nums ${
                          alertsCount > 0 ? "text-red-700" : "text-gray-900"
                        }`}
                      >
                        {alertsCount}
                      </p>
                      <p className="text-[11px] font-bold text-gray-500 mt-0.5 tabular-nums">
                        {liveMap?.kpis.slaBreachedCount ?? 0} SLA · {liveMap?.kpis.failedCount ?? statusCounts.failed ?? 0} ocorr.
                      </p>
                    </>
                  )}
                </button>
              </div>
            );
          })()}

          {/* Seletor de Modo: Fila & Roteirizador vs Mapa ao Vivo */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex bg-gray-100 p-1 rounded-2xl">
              <button
                type="button"
                onClick={() => setTowerMode("queue")}
                className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${
                  towerMode === "queue"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                <ClipboardList size={14} /> Fila & Roteirizador
              </button>
              <button
                type="button"
                onClick={() => setTowerMode("map")}
                className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${
                  towerMode === "map"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                <MapIcon size={14} /> Mapa ao Vivo
              </button>
            </div>

            {towerMode === "map" && draftStops.length > 0 && (
              <button
                type="button"
                onClick={() => setTowerMode("queue")}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-sm cursor-pointer"
              >
                <Compass size={14} /> Montar Rota ({draftStops.length} selecionado{draftStops.length === 1 ? "" : "s"})
              </button>
            )}
          </div>

          {towerMode === "map" ? (
            <React.Suspense
              fallback={
                <div className="bg-white rounded-3xl border border-gray-100 h-[540px] flex items-center justify-center text-gray-400">
                  <Loader2 className="animate-spin mr-2" size={20} /> Carregando Mapa ao Vivo...
                </div>
              }
            >
              <DeliveryLiveMap
                liveMap={liveMap}
                loading={liveMapLoading}
                lastUpdatedAt={liveMapLastUpdatedAt}
                selectedOrderIds={draftStops.map((s) => s.orderId)}
                onRefresh={() => void refreshLiveMapOnly()}
                onFilterBranch={(branchId) => {
                  setSelectedBranchId(branchId);
                  setStatusFilter("ready");
                  setTowerMode("queue");
                }}
                onSelectOrderForRoute={handleSelectOrderFromMap}
                onSelectCourierForDispatch={(cid) => {
                  setCourierUserId(cid);
                  setSuccessMsg("Motoboy selecionado para despacho no Montador de Rota.");
                  setTimeout(() => setSuccessMsg(null), 3000);
                }}
                onGeocodeMissingBranches={handleGeocodeMissingBranches}
                geocodingBranches={geocodingBranches}
              />
            </React.Suspense>
          ) : (
            <>
          {/* Filters */}
          <div className="bg-white rounded-3xl border border-gray-100 p-4 shadow-xs space-y-3 overflow-hidden">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 min-w-0">
              {/* Branch Chips (Responsivo: sem corte lateral em tablet/mobile) */}
              {branches.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                  <button
                    type="button"
                    onClick={() => setSelectedBranchId("all")}
                    className={`px-3 py-2 rounded-xl text-xs font-black transition-all shrink-0 cursor-pointer ${
                      selectedBranchId === "all"
                        ? "bg-gray-900 text-white"
                        : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    Todas as Filiais ({branches.length})
                  </button>
                  {branches.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedBranchId(b.id)}
                      title={b.name}
                      className={`px-3 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all border min-w-0 max-w-full cursor-pointer ${
                        selectedBranchId === b.id
                          ? "bg-gray-900 text-white border-gray-900"
                          : "bg-white text-gray-700 border-gray-200 hover:bg-gray-50"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: b.primaryColor || "#059669" }}
                      />
                      <span className="truncate max-w-[200px] sm:max-w-[240px]">{b.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Search */}
              <div className="relative w-full md:w-72 md:max-w-sm shrink-0">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar pedido, cliente, bairro ou filial..."
                  className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-800 outline-none focus:bg-white focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Status tabs */}
            <div className="flex flex-nowrap overflow-x-auto no-scrollbar md:flex-wrap items-center gap-1.5 md:gap-2 pt-2 border-t border-gray-100 pb-0.5 md:pb-0 -mx-1 px-1 md:mx-0 md:px-0">
              {[
                { id: "preparing", label: "Em Separação" },
                { id: "ready", label: "Prontos p/ Coleta" },
                { id: "in_route", label: "Em Rota" },
                { id: "delivered", label: "Entregues Hoje" },
                { id: "failed", label: "Ocorrências" },
                ...((statusCounts.sla_alerts ?? 0) > 0 || statusFilter === "sla_alerts"
                  ? [{ id: "sla_alerts", label: "Alertas SLA" }]
                  : []),
                { id: "all", label: "Todos (Hoje)" },
              ].map((st) => {
                const count = statusCounts[st.id] ?? 0;
                const isActive = statusFilter === st.id;
                const isAlertFailed = (st.id === "failed" || st.id === "sla_alerts") && count > 0;
                const isAlertReady = st.id === "ready" && count > 0;

                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`px-2.5 py-1.5 md:px-3 md:py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                      isActive
                        ? isAlertFailed
                          ? "bg-red-600 text-white shadow-xs"
                          : "bg-emerald-600 text-white shadow-xs"
                        : isAlertFailed
                        ? "bg-red-50 text-red-800 border border-red-200 hover:bg-red-100"
                        : isAlertReady
                        ? "bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100"
                        : "bg-gray-50 text-gray-600 hover:bg-gray-100"
                    }`}
                  >
                    <span>{st.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[11px] font-black tabular-nums ${
                        isActive
                          ? isAlertReady
                            ? "bg-amber-400 text-amber-950"
                            : "bg-white/20 text-white"
                          : isAlertFailed
                          ? "bg-red-600 text-white"
                          : isAlertReady
                          ? "bg-amber-500 text-white"
                          : "bg-gray-200/80 text-gray-700"
                      }`}
                    >
                      ({count})
                    </span>
                  </button>
                );
              })}
            </div>

            {statusFilter === "all" && (
              <div className="text-[11px] font-bold text-gray-500 flex items-center gap-1.5 pt-0.5">
                <Calendar size={12} className="text-emerald-600 shrink-0" />
                <span>
                  Exibindo pedidos de hoje ({getSpDateKey(tickNow).split("-").reverse().join("/")}) e entregas ainda em aberto.
                </span>
              </div>
            )}

            {statusFilter === "sla_alerts" && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-3 py-2 text-xs font-bold flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <AlertTriangle size={14} className="text-red-600 shrink-0" />
                  Filtrando pedidos com SLA estourado ou ocorrência registrada.
                </span>
                <button
                  type="button"
                  onClick={() => setStatusFilter("all")}
                  className="text-[11px] font-black underline text-red-700 hover:text-red-900 cursor-pointer shrink-0"
                >
                  Limpar filtro
                </button>
              </div>
            )}
          </div>

          {/* Main Grid: Order Queue + Route Builder */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Queue */}
            <div className="xl:col-span-7 space-y-3">
              {loading && !hasHydratedData ? (
                <div className="space-y-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="bg-white rounded-3xl border border-gray-100 p-4 shadow-2xs animate-pulse space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="h-5 w-16 bg-gray-200 rounded-lg" />
                          <div className="h-5 w-28 bg-gray-100 rounded-lg" />
                        </div>
                        <div className="h-5 w-20 bg-gray-200 rounded-lg" />
                      </div>
                      <div className="h-4 w-48 bg-gray-200 rounded-md" />
                      <div className="h-3.5 w-3/4 bg-gray-100 rounded-md" />
                    </div>
                  ))}
                </div>
              ) : filteredOrders.length === 0 ? (
                <div className="bg-white rounded-3xl border border-gray-100 py-16 text-center text-gray-400 space-y-2">
                  <Package size={32} className="mx-auto opacity-40" />
                  <p className="text-sm font-bold text-gray-500">
                    {statusFilter === "sla_alerts"
                      ? "Nenhum pedido com SLA estourado ou ocorrência no momento."
                      : "Nenhum pedido de entrega neste filtro."}
                  </p>
                </div>
              ) : (
                filteredOrders.map((order) => {
                  const selected = isOrderSelected(order.id);
                  const orderAny = order as any;
                  const isDelivered =
                    order.hubStage === "delivered" || order.deliveryStatus === "DELIVERED";
                  const isFailed = order.hubStage === "failed";
                  const sla = formatElapsedSla(order.date, order.branchSlaMinutes || slaMinutes, tickNow);
                  const deliveredBadge = isDelivered
                    ? getDeliveredBadgeInfo(order.date, orderAny.deliveredAt)
                    : null;
                  const canSelect =
                    !order.assignedRouteId &&
                    !isDelivered &&
                    order.status !== "cancelled";

                  const stageBadge =
                    isDelivered
                      ? { label: "✓ ENTREGUE", cls: "bg-green-100 text-green-800 border border-green-200" }
                      : isFailed
                      ? { label: "OCORRÊNCIA", cls: "bg-red-100 text-red-800 border border-red-200" }
                      : order.hubStage === "in_route"
                      ? { label: "EM ROTA", cls: "bg-blue-100 text-blue-800 border border-blue-200" }
                      : order.hubStage === "ready"
                      ? { label: "PRONTO P/ COLETA", cls: "bg-emerald-100 text-emerald-800 border border-emerald-200" }
                      : { label: "EM SEPARAÇÃO", cls: "bg-amber-100 text-amber-900 border border-amber-200" };

                  const pixState = getOrderPixPaymentState(order);
                  const showReadyBtn =
                    !order.readyForPickupAt &&
                    !order.assignedRouteId &&
                    order.hubStage === "preparing";

                  return (
                    <div
                      key={`${order.branchId}-${order.id}`}
                      className={`bg-white rounded-2xl md:rounded-3xl border-2 p-3.5 sm:p-4 md:p-5 transition-all shadow-2xs ${
                        selected
                          ? "border-emerald-500 bg-emerald-50/20"
                          : isFailed || (!isDelivered && sla.isLate && statusFilter === "sla_alerts")
                          ? "border-red-300 bg-red-50/15"
                          : order.requiresPrescription
                          ? "border-red-200"
                          : isDelivered
                          ? "border-gray-100 bg-gray-50/40"
                          : "border-gray-100 hover:border-gray-200"
                      }`}
                    >
                      {/* MOBILE (< md): Layout vertical fluido ocupando 100% da largura */}
                      <div className="flex flex-col gap-2.5 md:hidden">
                        {/* 1. Linha superior: Checkbox + #Pedido + Filial (esquerda) | SLA/Status tempo (direita) */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            {canSelect && (
                              <label className="w-9 h-9 -ml-1.5 flex items-center justify-center shrink-0 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  onChange={() => toggleSelectOrder(order)}
                                  className="w-5 h-5 accent-emerald-600 rounded cursor-pointer"
                                />
                              </label>
                            )}
                            <span className="font-mono text-sm font-black text-gray-900 shrink-0">
                              {formatShortOrderCode(order.id)}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-black text-white min-w-0 max-w-[155px] sm:max-w-[210px]"
                              style={{ backgroundColor: order.branchColor || "#059669" }}
                              title={order.branchName}
                            >
                              <Building2 size={10} className="shrink-0" />
                              <span className="truncate">{order.branchName}</span>
                            </span>
                          </div>

                          <div className="shrink-0 ml-auto">
                            {isDelivered && deliveredBadge ? (
                              <div
                                className="px-2.5 py-1 rounded-xl text-[11px] font-black tabular-nums whitespace-nowrap flex items-center gap-1 bg-green-100 text-green-800 border border-green-200"
                                title={
                                  deliveredBadge.timeLabel
                                    ? `Entrega confirmada às ${deliveredBadge.timeLabel}`
                                    : "Entrega confirmada"
                                }
                              >
                                <CheckCircle2 size={12} className="text-green-700 shrink-0" />
                                <span>
                                  {deliveredBadge.label}
                                  {deliveredBadge.timeLabel && !deliveredBadge.label.includes(deliveredBadge.timeLabel)
                                    ? ` · ${deliveredBadge.timeLabel}`
                                    : ""}
                                </span>
                              </div>
                            ) : isFailed ? (
                              <div className="px-2.5 py-1 rounded-xl text-[11px] font-black tabular-nums whitespace-nowrap flex items-center gap-1 bg-red-100 text-red-700 border border-red-200">
                                <AlertTriangle size={12} className="shrink-0" />
                                <span>Ocorrência ({sla.elapsedText})</span>
                              </div>
                            ) : (
                              <div
                                className={`px-2.5 py-1 rounded-xl text-[11px] font-black tabular-nums whitespace-nowrap flex items-center gap-1 ${
                                  sla.isLate
                                    ? "bg-red-100 text-red-700"
                                    : sla.isWarning
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-gray-100 text-gray-700"
                                }`}
                              >
                                <Clock size={12} className="shrink-0" />
                                <span>
                                  {sla.elapsedText} · {sla.remainingText}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* 2. Faixa de status e pagamento lado a lado sem quebrar palavras */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wide whitespace-nowrap ${stageBadge.cls}`}
                          >
                            {stageBadge.label}
                          </span>
                          {!isDelivered && !isFailed && sla.isLate && (
                            <span className="bg-red-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md uppercase whitespace-nowrap flex items-center gap-1">
                              <AlertTriangle size={10} className="shrink-0" /> SLA Estourado
                            </span>
                          )}
                          {order.requiresPrescription && (
                            <span className="bg-red-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md uppercase whitespace-nowrap flex items-center gap-1">
                              <AlertTriangle size={10} className="shrink-0" /> EXIGE RECEITA (SNGPC)
                            </span>
                          )}
                          {pixState.isPix && pixState.isOnDelivery ? (
                            <span className="bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-black px-2 py-0.5 rounded-md whitespace-nowrap tabular-nums">
                              PIX NA ENTREGA • COBRAR · {formatBRL(order.total)}
                            </span>
                          ) : pixState.isPix && pixState.isPaid ? (
                            <span className="bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px] font-black px-2 py-0.5 rounded-md whitespace-nowrap tabular-nums">
                              PIX • PAGO · {formatBRL(order.total)}
                            </span>
                          ) : (
                            <span className="bg-gray-100 text-gray-800 text-[11px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap tabular-nums">
                              {order.customer?.paymentMethod || "Pix"} · {formatBRL(order.total)}
                            </span>
                          )}
                          {order.customer?.changeFor && (
                            <span className="bg-amber-100 text-amber-900 text-[11px] font-black px-2 py-0.5 rounded-md whitespace-nowrap">
                              Troco p/ {order.customer.changeFor}
                            </span>
                          )}
                          {order.assignedCourierName && (
                            <span className="bg-blue-50 text-blue-800 text-[11px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap flex items-center gap-1">
                              <Bike size={11} className="shrink-0" /> {order.assignedCourierName}
                            </span>
                          )}
                          {order.deliveryFailureReason && (
                            <span className="bg-red-50 text-red-700 text-[11px] font-bold px-2 py-0.5 rounded-md border border-red-200">
                              Ocorrência: {order.deliveryFailureReason}
                            </span>
                          )}
                        </div>

                        {/* 3. Bloco do cliente e endereço ocupando 100% da largura interna */}
                        <div className="w-full space-y-1">
                          <div className="font-black text-gray-900 text-[15px] leading-snug break-words">
                            {order.customer?.name || "Cliente"}
                          </div>
                          <div className="text-xs text-gray-600 font-medium flex items-start gap-1.5 leading-relaxed">
                            <MapPin size={14} className="text-gray-400 shrink-0 mt-0.5" />
                            <span className="min-w-0 flex-1 break-words">
                              {order.customer?.address || "Endereço não informado"}
                              {order.customer?.addressNumber ? `, ${order.customer.addressNumber}` : ""}
                              {order.customer?.neighborhood ? ` - ${order.customer.neighborhood}` : ""}
                              {order.customer?.city ? `, ${order.customer.city}` : ""}
                            </span>
                          </div>
                        </div>

                        {/* 4. Rodapé de ações em largura total (grid 2 colunas quando ambos visíveis) */}
                        {(showReadyBtn || canSelect) && (
                          <div
                            className={`grid ${
                              showReadyBtn && canSelect ? "grid-cols-2" : "grid-cols-1"
                            } gap-2 pt-2.5 border-t border-gray-100`}
                          >
                            {showReadyBtn && (
                              <button
                                type="button"
                                onClick={() => void handleMarkReady(order)}
                                className="min-h-[42px] px-2.5 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-tight flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                              >
                                <Package size={13} className="shrink-0" />
                                <span>Pronto p/ Coleta</span>
                              </button>
                            )}
                            {canSelect && (
                              <button
                                type="button"
                                onClick={() => toggleSelectOrder(order)}
                                className={`min-h-[42px] px-2.5 py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-tight flex items-center justify-center whitespace-nowrap transition-colors cursor-pointer ${
                                  selected
                                    ? "bg-emerald-600 text-white"
                                    : "bg-gray-900 hover:bg-gray-800 text-white"
                                }`}
                              >
                                {selected ? "Na Rota ✓" : "+ Incluir na Rota"}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* DESKTOP (>= md): Layout original preservado integralmente */}
                      <div className="hidden md:flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          {canSelect && (
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => toggleSelectOrder(order)}
                              className="mt-1 w-5 h-5 accent-emerald-600 rounded cursor-pointer shrink-0"
                            />
                          )}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-black text-white max-w-full"
                                style={{ backgroundColor: order.branchColor || "#059669" }}
                              >
                                <Building2 size={11} className="shrink-0" />
                                <span className="truncate max-w-[160px]">{order.branchName}</span>
                              </span>
                              <span className="font-mono text-xs font-black text-gray-600">
                                {formatShortOrderCode(order.id)}
                              </span>
                              <span
                                className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wide ${stageBadge.cls}`}
                              >
                                {stageBadge.label}
                              </span>
                              {!isDelivered && !isFailed && sla.isLate && (
                                <span className="bg-red-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md uppercase flex items-center gap-1">
                                  <AlertTriangle size={10} /> SLA Estourado
                                </span>
                              )}
                              {order.requiresPrescription && (
                                <span className="bg-red-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md uppercase flex items-center gap-1">
                                  <AlertTriangle size={11} /> EXIGE RECEITA (SNGPC)
                                </span>
                              )}
                            </div>

                            <div className="font-black text-gray-900 text-base">
                              {order.customer?.name || "Cliente"}
                            </div>

                            <div className="text-xs text-gray-600 font-medium flex items-start gap-1.5">
                              <MapPin size={14} className="text-gray-400 shrink-0 mt-0.5" />
                              <span>
                                {order.customer?.address || "Endereço não informado"}
                                {order.customer?.addressNumber ? `, ${order.customer.addressNumber}` : ""}
                                {order.customer?.neighborhood ? ` - ${order.customer.neighborhood}` : ""}
                                {order.customer?.city ? `, ${order.customer.city}` : ""}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                              {pixState.isPix && pixState.isOnDelivery ? (
                                <span className="bg-amber-100 text-amber-950 border border-amber-300 font-black px-2.5 py-1 rounded-lg">
                                  PIX NA ENTREGA • COBRAR · {formatBRL(order.total)}
                                </span>
                              ) : pixState.isPix && pixState.isPaid ? (
                                <span className="bg-emerald-100 text-emerald-900 border border-emerald-200 font-black px-2.5 py-1 rounded-lg">
                                  PIX • PAGO · {formatBRL(order.total)}
                                </span>
                              ) : (
                                <span className="bg-gray-100 text-gray-800 font-bold px-2.5 py-1 rounded-lg">
                                  {order.customer?.paymentMethod || "Pix"} · {formatBRL(order.total)}
                                </span>
                              )}
                              {order.customer?.changeFor && (
                                <span className="bg-amber-100 text-amber-900 font-black px-2.5 py-1 rounded-lg">
                                  Troco p/ {order.customer.changeFor}
                                </span>
                              )}
                              {order.assignedCourierName && (
                                <span className="bg-blue-50 text-blue-800 font-bold px-2.5 py-1 rounded-lg flex items-center gap-1">
                                  <Bike size={12} /> {order.assignedCourierName}
                                </span>
                              )}
                              {order.deliveryFailureReason && (
                                <span className="bg-red-50 text-red-700 font-bold px-2.5 py-1 rounded-lg border border-red-200">
                                  Ocorrência: {order.deliveryFailureReason}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Right column: SLA (congelado se entregue) + action */}
                        <div className="flex flex-col items-end gap-2 shrink-0">
                          {isDelivered && deliveredBadge ? (
                            <div
                              className="px-3 py-1.5 rounded-xl text-xs font-black tabular-nums flex items-center gap-1.5 bg-green-100 text-green-800 border border-green-200"
                              title={
                                deliveredBadge.timeLabel
                                  ? `Entrega confirmada às ${deliveredBadge.timeLabel}`
                                  : "Entrega confirmada"
                              }
                            >
                              <CheckCircle2 size={13} className="text-green-700 shrink-0" />
                              <span>
                                {deliveredBadge.label}
                                {deliveredBadge.timeLabel && !deliveredBadge.label.includes(deliveredBadge.timeLabel)
                                  ? ` · ${deliveredBadge.timeLabel}`
                                  : ""}
                              </span>
                            </div>
                          ) : isFailed ? (
                            <div className="px-3 py-1.5 rounded-xl text-xs font-black tabular-nums flex items-center gap-1.5 bg-red-100 text-red-700 border border-red-200">
                              <AlertTriangle size={13} />
                              <span>Ocorrência ({sla.elapsedText})</span>
                            </div>
                          ) : (
                            <div
                              className={`px-3 py-1.5 rounded-xl text-xs font-black tabular-nums flex items-center gap-1.5 ${
                                sla.isLate
                                  ? "bg-red-100 text-red-700"
                                  : sla.isWarning
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-gray-100 text-gray-700"
                              }`}
                            >
                              <Clock size={13} />
                              <span>
                                {sla.elapsedText} · {sla.remainingText}
                              </span>
                            </div>
                          )}

                          {showReadyBtn && (
                            <button
                              type="button"
                              onClick={() => void handleMarkReady(order)}
                              className="px-3 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <Package size={13} /> Pronto p/ Coleta
                            </button>
                          )}

                          {canSelect && (
                            <button
                              type="button"
                              onClick={() => toggleSelectOrder(order)}
                              className={`px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-colors cursor-pointer ${
                                selected
                                  ? "bg-emerald-600 text-white"
                                  : "bg-gray-900 hover:bg-gray-800 text-white"
                              }`}
                            >
                              {selected ? "Na Rota ✓" : "+ Incluir na Rota"}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Route Builder + Active Routes */}
            <div className="xl:col-span-5 space-y-5 xl:sticky xl:top-6">
              <div className="bg-white rounded-3xl border border-gray-100 p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Compass size={19} className="text-emerald-600" />
                    <h3 className="font-black text-gray-900 text-base">
                      Montador de Rota ({draftStops.length} parada{draftStops.length === 1 ? "" : "s"})
                    </h3>
                  </div>
                  {draftStops.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftStops([]);
                        setOptimizationMeta(null);
                      }}
                      className="text-xs font-bold text-red-500 hover:text-red-700"
                    >
                      Limpar
                    </button>
                  )}
                </div>

                {draftStops.length === 0 ? (
                  <div className="bg-gray-50 rounded-2xl p-6 text-center text-xs font-bold text-gray-400">
                    Selecione 1 ou mais pedidos na fila (mesmo de filiais diferentes) para otimizar a ordem e despachar ao motoboy.
                  </div>
                ) : (
                  <>
                    {recommendedNearestCourier && (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                          <Zap size={14} className="text-emerald-600 shrink-0" />
                          <span>
                            Sugestão mais próxima: <strong>{recommendedNearestCourier.name}</strong> — a{" "}
                            {recommendedNearestCourier.distanceLabel} da {nearestOriginName}
                            {recommendedNearestCourier.etaMinutes !== null
                              ? ` (~${recommendedNearestCourier.etaMinutes} min)`
                              : ""}{" "}
                            · 🟢 Livre
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setCourierUserId(
                              recommendedNearestCourier.supabaseUserId || recommendedNearestCourier.id
                            )
                          }
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer"
                        >
                          Usar sugerido
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 block mb-1">
                          Ponto de Saída do Motoboy
                        </label>
                        <select
                          value={originTenantId}
                          onChange={(e) => {
                            setOriginTenantId(e.target.value);
                            setOptimizationMeta(null);
                          }}
                          className="w-full px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-800 outline-none focus:border-emerald-500"
                        >
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 block">
                            Motoboy Responsável
                          </label>
                          {nearestLoading && (
                            <Loader2 size={11} className="animate-spin text-emerald-600" />
                          )}
                        </div>
                        <select
                          value={courierUserId}
                          onChange={(e) => setCourierUserId(e.target.value)}
                          className="w-full px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-800 outline-none focus:border-emerald-500"
                        >
                          <option value="">Selecione um motoboy...</option>
                          {nearestCouriers.length > 0
                            ? nearestCouriers.map((c) => {
                                const cid = c.supabaseUserId || c.id;
                                const dot = !c.isOnline || c.isSignalStale
                                  ? "⚫"
                                  : c.availabilityStatus === "AVAILABLE"
                                  ? "🟢"
                                  : c.availabilityStatus === "IN_ROUTE"
                                  ? "🟠"
                                  : "🔵";
                                const distTxt =
                                  c.distanceKm !== null
                                    ? ` — ${c.distanceLabel}${c.etaMinutes ? ` (~${c.etaMinutes} min)` : ""}`
                                    : "";
                                return (
                                  <option key={c.id} value={cid}>
                                    {dot} {c.name}
                                    {distTxt} · {c.statusHint}
                                  </option>
                                );
                              })
                            : couriers
                                .filter((c) => c.isActive !== false)
                                .map((c) => {
                                  const cid = c.supabaseUserId || c.id;
                                  const activeCount = activeCourierLoads.get(cid) || 0;
                                  return (
                                    <option key={c.id} value={cid}>
                                      {c.name} {c.vehicleInfo ? `(${c.vehicleInfo})` : ""} · {activeCount} em rota
                                    </option>
                                  );
                                })}
                        </select>
                      </div>
                    </div>

                    {couriers.filter((c) => c.isActive !== false).length === 0 && (
                      <div className="bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2.5 rounded-xl text-xs font-bold">
                        Nenhum motoboy cadastrado ainda. Cadastre um colaborador com perfil "Motoboy / Entregador" na aba Equipe.
                      </div>
                    )}

                    {/* Draft Stops List */}
                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {draftStops.map((st, idx) => (
                        <div
                          key={st.orderId}
                          className={`p-3 rounded-2xl border flex items-center justify-between gap-2 ${
                            st.isPriorityFirst
                              ? "border-amber-400 bg-amber-50/70"
                              : "border-gray-100 bg-gray-50/70"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-6 h-6 rounded-lg bg-gray-900 text-white text-xs font-black flex items-center justify-center shrink-0 tabular-nums">
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: st.order.branchColor || "#059669" }}
                                />
                                <span className="text-xs font-black text-gray-900 truncate">
                                  {st.order.customer?.name || "Cliente"}
                                </span>
                              </div>
                              <p className="text-[11px] text-gray-500 truncate">
                                {st.order.customer?.address || ""} {st.order.customer?.neighborhood ? `· ${st.order.customer.neighborhood}` : ""}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => togglePriorityFirst(st.orderId)}
                              title="Marcar como Prioridade #1 (Primeira Entrega)"
                              className={`p-1.5 rounded-lg text-[10px] font-black flex items-center gap-1 transition-colors ${
                                st.isPriorityFirst
                                  ? "bg-amber-500 text-white"
                                  : "bg-white border border-gray-200 text-gray-600 hover:bg-amber-50"
                              }`}
                            >
                              <Zap size={12} /> #1
                            </button>
                            <button
                              type="button"
                              onClick={() => moveDraftStop(idx, -1)}
                              disabled={idx === 0}
                              className="p-1.5 bg-white border border-gray-200 rounded-lg text-gray-600 disabled:opacity-30"
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveDraftStop(idx, 1)}
                              disabled={idx === draftStops.length - 1}
                              className="p-1.5 bg-white border border-gray-200 rounded-lg text-gray-600 disabled:opacity-30"
                            >
                              <ArrowDown size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleSelectOrder(st.order)}
                              className="p-1.5 bg-white border border-gray-200 rounded-lg text-red-500 hover:bg-red-50"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {optimizationMeta && (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-black text-emerald-900">
                            Rota Otimizada: {optimizationMeta.distanceKm} km · ~{optimizationMeta.durationMinutes} min
                          </span>
                          <p className="text-[10px] text-emerald-700 font-semibold">
                            {optimizationMeta.source === "google_directions"
                              ? "Calculado via Google Directions"
                              : "Estimativa inteligente por proximidade"}
                          </p>
                        </div>
                        {optimizationMeta.googleMapsUrl && (
                          <a
                            href={optimizationMeta.googleMapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="px-2.5 py-1.5 bg-white text-emerald-700 border border-emerald-200 rounded-lg font-black flex items-center gap-1"
                          >
                            <ExternalLink size={12} /> Prévia Maps
                          </a>
                        )}
                      </div>
                    )}

                    <input
                      type="text"
                      value={routeNotes}
                      onChange={(e) => setRouteNotes(e.target.value)}
                      placeholder="Observação para o motoboy (opcional)..."
                      className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-medium text-gray-800 outline-none focus:bg-white focus:border-emerald-500"
                    />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => void handleOptimizeRoute()}
                        disabled={optimizing || draftStops.length === 0}
                        className="px-4 py-3 bg-gray-900 hover:bg-gray-800 text-white rounded-2xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                      >
                        {optimizing ? <Loader2 size={15} className="animate-spin" /> : <Compass size={15} />}
                        Otimizar Ordem
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateRoute()}
                        disabled={creatingRoute || !courierUserId || draftStops.length === 0}
                        className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-md transition-colors disabled:opacity-50"
                      >
                        {creatingRoute ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                        Criar e Atribuir Rota
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Active / Planned / Recent Routes List */}
              <div className="bg-white rounded-3xl border border-gray-100 p-5 shadow-xs space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ClipboardList size={18} className="text-gray-700" />
                    <h3 className="font-black text-gray-900 text-base">Rotas Recentes</h3>
                  </div>
                  <span className="text-xs font-bold text-gray-400 tabular-nums flex items-center gap-1.5">
                    {routesLoading && <Loader2 size={12} className="animate-spin text-emerald-600" />}
                    {filteredSortedRoutes.length} rota{filteredSortedRoutes.length === 1 ? "" : "s"}
                  </span>
                </div>

                {/* Filtro rápido de período (padrão = Hoje em America/Sao_Paulo) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(
                      [
                        { id: "today", label: "Hoje" },
                        { id: "yesterday", label: "Ontem" },
                        { id: "7d", label: "7 dias" },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setRoutePeriod(p.id);
                          void loadRoutesOnly(p.id, routeCustomDate);
                        }}
                        className={`px-2.5 py-1.5 rounded-xl text-[11px] font-black whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                          routePeriod === p.id
                            ? "bg-gray-900 text-white shadow-2xs"
                            : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="relative flex items-center flex-1 min-w-[126px] sm:flex-initial sm:ml-auto">
                    <input
                      type="date"
                      value={routeCustomDate}
                      max={getSpDateKey(tickNow)}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) return;
                        setRouteCustomDate(val);
                        setRoutePeriod("custom");
                        void loadRoutesOnly("custom", val);
                      }}
                      aria-label="Filtrar rotas por data específica"
                      className={`w-full sm:w-auto max-w-full min-w-0 px-2.5 py-1.5 md:py-1 rounded-xl text-[11px] font-bold border outline-none cursor-pointer ${
                        routePeriod === "custom"
                          ? "bg-emerald-50 border-emerald-400 text-emerald-900"
                          : "bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100"
                      }`}
                    />
                  </div>
                </div>

                {/* Sub-filtros de Status e Motoboy */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-gray-100">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "all", label: "Todas", count: routeStatusCounts.all },
                        { id: "active", label: "Em andamento", count: routeStatusCounts.active },
                        { id: "completed", label: "Concluídas", count: routeStatusCounts.completed },
                      ] as const
                    ).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setRouteStatusFilter(st.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-black whitespace-nowrap shrink-0 transition-all cursor-pointer flex items-center gap-1 ${
                          routeStatusFilter === st.id
                            ? st.id === "active"
                              ? "bg-blue-600 text-white"
                              : "bg-emerald-600 text-white"
                            : "bg-gray-50 text-gray-600 hover:bg-gray-100 border border-gray-200/80"
                        }`}
                      >
                        <span>{st.label}</span>
                        <span className="tabular-nums opacity-80">({st.count})</span>
                      </button>
                    ))}
                  </div>

                  <select
                    value={routeCourierFilter}
                    onChange={(e) => setRouteCourierFilter(e.target.value)}
                    aria-label="Filtrar rotas por motoboy"
                    className="w-full sm:w-auto sm:max-w-[170px] px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-xl text-[11px] font-bold text-gray-700 outline-none focus:border-emerald-500"
                  >
                    <option value="all">Todos os motoboys</option>
                    {routeCourierOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                {(loading && !hasHydratedData) || (routesLoading && routes.length === 0) ? (
                  <div className="space-y-2.5">
                    {[0, 1].map((idx) => (
                      <div
                        key={idx}
                        className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5 animate-pulse space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="h-4 w-28 bg-gray-200 rounded-md" />
                          <div className="h-4 w-16 bg-gray-200 rounded-md" />
                        </div>
                        <div className="h-3 w-40 bg-gray-100 rounded-md" />
                      </div>
                    ))}
                  </div>
                ) : filteredSortedRoutes.length === 0 ? (
                  <p className="text-xs text-gray-400 font-medium text-center py-6">
                    Nenhuma rota encontrada neste período/filtro.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
                    {filteredSortedRoutes.slice(0, 50).map((route) => {
                      const routeAny = route as any;
                      const isCompleted = route.status === "COMPLETED";
                      const isInProgress = route.status === "IN_PROGRESS";
                      const isPlanned = route.status === "PLANNED";
                      const isActiveRoute = isInProgress || isPlanned;

                      const statusBadge = isInProgress
                        ? "bg-blue-600 text-white"
                        : isCompleted
                        ? "bg-emerald-100 text-emerald-800"
                        : route.status === "CANCELLED"
                        ? "bg-gray-100 text-gray-500"
                        : "bg-amber-100 text-amber-900 border border-amber-200";
                      const statusLabel = isInProgress
                        ? "Em Rota"
                        : isCompleted
                        ? "Concluída"
                        : route.status === "CANCELLED"
                        ? "Cancelada"
                        : "Aguardando Saída";

                      const startRef = route.started_at || route.created_at;
                      const startTimeLabel = formatSpTime(startRef);
                      const lastDeliveredStopTime = (route.stops || [])
                        .map((st: any) => st.delivered_at)
                        .filter(Boolean)
                        .sort()
                        .pop();
                      const endRef = routeAny.completed_at || lastDeliveredStopTime || null;
                      const endTimeLabel = formatSpTime(endRef);

                      let timingSummary = "";
                      if (isCompleted) {
                        const startMs = startRef ? new Date(startRef).getTime() : NaN;
                        const endMs = endRef ? new Date(endRef).getTime() : NaN;
                        const durMin =
                          Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
                            ? Math.max(1, Math.round((endMs - startMs) / 60000))
                            : null;
                        if (startTimeLabel && endTimeLabel) {
                          timingSummary = `Saída ${startTimeLabel} • Concluída ${endTimeLabel}${
                            durMin !== null ? ` (${formatDurationCompact(durMin)})` : ""
                          }`;
                        } else if (endTimeLabel) {
                          timingSummary = `Concluída às ${endTimeLabel}`;
                        } else if (startTimeLabel) {
                          timingSummary = `Criada às ${startTimeLabel}`;
                        }
                      } else if (isInProgress) {
                        const startMs = startRef ? new Date(startRef).getTime() : NaN;
                        const runningMin = Number.isFinite(startMs)
                          ? Math.max(0, Math.floor((tickNow - startMs) / 60000))
                          : null;
                        timingSummary = startTimeLabel
                          ? `Saída ${startTimeLabel}${
                              runningMin !== null ? ` • Há ${formatDurationCompact(runningMin)}` : ""
                            }`
                          : "";
                      } else if (startTimeLabel) {
                        timingSummary = `Criada às ${startTimeLabel}`;
                      }

                      return (
                        <div
                          key={route.id}
                          className={`rounded-2xl border transition-all ${
                            isInProgress
                              ? "border-blue-200 bg-blue-50/25 p-3.5 space-y-2.5"
                              : isPlanned
                              ? "border-amber-200 bg-amber-50/25 p-3.5 space-y-2.5"
                              : isCompleted
                              ? "border-gray-100 bg-gray-50/50 p-3 space-y-2"
                              : "border-gray-100 bg-gray-50/30 p-3 space-y-2 opacity-75"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Bike
                                size={15}
                                className={
                                  isInProgress
                                    ? "text-blue-600 shrink-0"
                                    : isCompleted
                                    ? "text-gray-400 shrink-0"
                                    : "text-emerald-600 shrink-0"
                                }
                              />
                              <span
                                className={`font-black text-sm truncate ${
                                  isCompleted ? "text-gray-700" : "text-gray-900"
                                }`}
                              >
                                {route.courier_name || "Motoboy"}
                              </span>
                            </div>
                            <span
                              className={`text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0 ${statusBadge}`}
                            >
                              {statusLabel}
                            </span>
                          </div>

                          <div className="text-[11px] font-bold text-gray-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>Saída: {route.originBranchName || "Filial"}</span>
                            <span>·</span>
                            <span>{route.stops?.length || 0} parada(s)</span>
                            {route.total_distance_km !== null && route.total_distance_km !== undefined && (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">
                                  {route.total_distance_km} km ({route.estimated_duration_minutes || 0} min)
                                </span>
                              </>
                            )}
                          </div>

                          {timingSummary && (
                            <div className="text-[11px] font-bold text-gray-600 flex items-center gap-1.5 tabular-nums">
                              <Clock
                                size={11}
                                className={isCompleted ? "text-emerald-600 shrink-0" : "text-blue-500 shrink-0"}
                              />
                              <span>{timingSummary}</span>
                            </div>
                          )}

                          <div className="space-y-1">
                            {(route.stops || []).map((st) => {
                              const stAny = st as any;
                              const shortCode = stAny.order_code || formatShortOrderCode(st.order_id);
                              const customerName = st.order?.customer?.name || "Cliente";
                              const neighborhood = String(
                                stAny.neighborhood || st.order?.customer?.neighborhood || ""
                              ).trim();
                              const deliveredAtTime = formatSpTime(st.delivered_at);

                              return (
                                <div
                                  key={st.id}
                                  className={`flex items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-xl border ${
                                    isCompleted
                                      ? "bg-white/80 border-gray-100"
                                      : "bg-white border-gray-100"
                                  }`}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-black text-gray-600 tabular-nums shrink-0">
                                      #{st.stop_order}
                                    </span>
                                    <span
                                      className="w-2 h-2 rounded-full shrink-0"
                                      style={{ backgroundColor: st.branchColor || "#059669" }}
                                    />
                                    <span className="font-mono text-[10px] font-black text-gray-500 shrink-0">
                                      {shortCode}
                                    </span>
                                    <span className="text-gray-300 shrink-0">·</span>
                                    <span className="font-bold text-gray-800 truncate">
                                      {customerName}
                                      {neighborhood ? (
                                        <span className="font-medium text-gray-500"> — {neighborhood}</span>
                                      ) : null}
                                    </span>
                                    {st.requiresPrescription && (
                                      <span className="text-[9px] font-black bg-red-100 text-red-700 px-1.5 py-0.5 rounded shrink-0">
                                        SNGPC
                                      </span>
                                    )}
                                  </div>
                                  <span
                                    className={`text-[10px] font-black shrink-0 tabular-nums ${
                                      st.status === "DELIVERED"
                                        ? "text-emerald-600"
                                        : st.status === "FAILED"
                                        ? "text-red-600"
                                        : st.status === "PICKED_UP"
                                        ? "text-blue-600"
                                        : "text-gray-400"
                                    }`}
                                  >
                                    {st.status === "DELIVERED"
                                      ? deliveredAtTime
                                        ? `✓ ${deliveredAtTime}`
                                        : "✓ Entregue"
                                      : st.status === "FAILED"
                                      ? "Ocorrência"
                                      : st.status === "PICKED_UP"
                                      ? "Em rota"
                                      : "Pendente"}
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {route.google_maps_url && (
                              <a
                                href={route.google_maps_url}
                                target="_blank"
                                rel="noreferrer"
                                className="px-2.5 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-xl text-[11px] font-black flex items-center gap-1"
                              >
                                <ExternalLink size={12} /> Maps
                              </a>
                            )}
                            <a
                              href={buildCourierWhatsappUrl(route)}
                              target="_blank"
                              rel="noreferrer"
                              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1 transition-colors ${
                                isActiveRoute
                                  ? "bg-green-600 hover:bg-green-700 text-white shadow-2xs"
                                  : "bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200"
                              }`}
                            >
                              <MessageCircle size={12} /> WhatsApp Motoboy
                            </a>
                            {isActiveRoute && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReassignRoute(route);
                                  const firstOther = couriers.find(
                                    (c) =>
                                      c.isActive !== false &&
                                      (c.supabaseUserId || c.id) !== route.courier_user_id &&
                                      c.id !== route.courier_user_id
                                  );
                                  setReassignCourierId(
                                    firstOther ? firstOther.supabaseUserId || firstOther.id : ""
                                  );
                                  if (route.origin_tenant_id) {
                                    void loadNearestCouriers(route.origin_tenant_id);
                                  }
                                }}
                                className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-[11px] font-black flex items-center gap-1 cursor-pointer"
                              >
                                <Repeat size={12} /> Reatribuir
                              </button>
                            )}
                            {isPlanned && (
                              <button
                                type="button"
                                onClick={() => void handleCancelRoute(route.id)}
                                className="ml-auto px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl text-[11px] font-black flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 size={12} /> Cancelar
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
          </>
          )}
        </div>
      )}

      {/* Modal / Drawer: Motoboys Online, Livres, Em Rota e Offline */}
      {couriersModalOpen && (
        <div
          className="fixed inset-0 z-[220] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setCouriersModalOpen(false)}
        >
          <div
            className="bg-white w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[88vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                  <Users size={20} />
                </div>
                <div>
                  <h3 className="font-black text-base sm:text-lg text-gray-900 leading-tight">
                    Equipe de Motoboys Agora
                  </h3>
                  <p className="text-xs font-bold text-gray-500 tabular-nums">
                    {courierDirectory.free.length} livre{courierDirectory.free.length === 1 ? "" : "s"} ·{" "}
                    {courierDirectory.inRoute.length} em rota ·{" "}
                    {courierDirectory.offline.length} offline
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void refreshLiveMapOnly()}
                  className="p-2 bg-gray-100 hover:bg-gray-200 rounded-xl text-gray-600 cursor-pointer"
                  title="Atualizar status agora"
                >
                  <RefreshCw size={15} className={liveMapLoading ? "animate-spin" : ""} />
                </button>
                <button
                  type="button"
                  onClick={() => setCouriersModalOpen(false)}
                  className="p-2 bg-gray-100 hover:bg-gray-200 rounded-xl text-gray-600 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-5">
              {/* Grupo 1: Livres agora */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-emerald-700 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    Livres agora ({courierDirectory.free.length})
                  </span>
                  <span className="text-[11px] font-bold text-gray-400">Disponíveis para despacho</span>
                </div>

                {courierDirectory.free.length === 0 ? (
                  <div className="bg-gray-50 border border-gray-100 rounded-2xl p-4 text-center text-xs font-bold text-gray-400">
                    Nenhum motoboy livre no momento.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {courierDirectory.free.map((c) => {
                      const waUrl = buildDirectWhatsappUrl(
                        c.phone,
                        `Olá ${formatFirstName(c.name)}! Temos entrega pronta para despacho.`
                      );
                      return (
                        <div
                          key={c.id}
                          className="bg-emerald-50/40 border border-emerald-200/80 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-black text-sm text-gray-900 truncate">
                                {c.name}
                              </span>
                              <span
                                className={`text-[10px] font-black px-2 py-0.5 rounded-md shrink-0 ${
                                  c.gpsInfo.hasGps
                                    ? c.gpsInfo.isStale
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-emerald-100 text-emerald-800"
                                    : "bg-gray-100 text-gray-600"
                                }`}
                              >
                                {c.gpsInfo.label}
                              </span>
                            </div>
                            <div className="text-[11px] font-bold text-gray-500 flex flex-wrap items-center gap-2">
                              <span className="tabular-nums">
                                {c.todayDeliveredCount} entrega{c.todayDeliveredCount === 1 ? "" : "s"} hoje
                              </span>
                              {c.vehicleInfo && (
                                <>
                                  <span>·</span>
                                  <span className="truncate">{c.vehicleInfo}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {waUrl ? (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-[11px] font-black flex items-center gap-1 transition-colors"
                              >
                                <MessageCircle size={12} /> WhatsApp
                              </a>
                            ) : (
                              <span className="px-2.5 py-1.5 bg-gray-100 text-gray-400 rounded-xl text-[10px] font-bold">
                                Sem telefone
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Grupo 2: Em rota agora */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-blue-700 flex items-center gap-1.5">
                    <Bike size={13} className="text-blue-600" />
                    Em rota agora ({courierDirectory.inRoute.length})
                  </span>
                </div>

                {courierDirectory.inRoute.length === 0 ? (
                  <div className="bg-gray-50 border border-gray-100 rounded-2xl p-4 text-center text-xs font-bold text-gray-400">
                    Nenhum motoboy em rota no momento.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {courierDirectory.inRoute.map((c) => {
                      const waUrl = buildDirectWhatsappUrl(
                        c.phone,
                        `Olá ${formatFirstName(c.name)}, tudo certo com a rota em andamento?`
                      );
                      const startedMs = c.activeRouteStartedAt
                        ? new Date(c.activeRouteStartedAt).getTime()
                        : NaN;
                      const minsInRoute = Number.isFinite(startedMs)
                        ? Math.max(0, Math.floor((tickNow - startedMs) / 60000))
                        : null;
                      const isPlannedOnly = c.availabilityStatus === "PLANNED_ROUTE";

                      return (
                        <div
                          key={c.id}
                          className="bg-blue-50/40 border border-blue-200/80 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-black text-sm text-gray-900 truncate">
                                {c.name}
                              </span>
                              <span
                                className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase shrink-0 ${
                                  isPlannedOnly
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-blue-100 text-blue-800"
                                }`}
                              >
                                {isPlannedOnly ? "Aguardando saída" : "Em rota"}
                              </span>
                            </div>
                            <div className="text-[11px] font-bold text-gray-600 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                              <span>
                                {c.activeStopsRemaining}/{c.activeStopsTotal || c.activeStopsRemaining} entrega
                                {(c.activeStopsTotal || c.activeStopsRemaining) === 1 ? "" : "s"} restante
                                {c.activeStopsRemaining === 1 ? "" : "s"}
                              </span>
                              {c.activeOriginBranchName && (
                                <>
                                  <span>·</span>
                                  <span>Saída: {c.activeOriginBranchName}</span>
                                </>
                              )}
                              {minsInRoute !== null && (
                                <>
                                  <span>·</span>
                                  <span>Há {formatDurationCompact(minsInRoute)}</span>
                                </>
                              )}
                            </div>
                            <div className="text-[10px] font-bold text-gray-400 tabular-nums">
                              {c.gpsInfo.label} · {c.todayDeliveredCount} concluída
                              {c.todayDeliveredCount === 1 ? "" : "s"} hoje
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {waUrl && (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-xl text-[11px] font-black flex items-center gap-1 transition-colors"
                              >
                                <MessageCircle size={12} /> WhatsApp
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Grupo 3: Offline (Recolhível) */}
              {courierDirectory.offline.length > 0 && (
                <div className="border-t border-gray-100 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowOfflineCouriers((prev) => !prev)}
                    className="w-full flex items-center justify-between text-xs font-black uppercase tracking-wider text-gray-500 hover:text-gray-800 py-1 cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      {showOfflineCouriers ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      Offline ({courierDirectory.offline.length})
                    </span>
                    <span className="text-[10px] font-bold normal-case text-gray-400">
                      {showOfflineCouriers ? "Ocultar" : "Mostrar cadastrados"}
                    </span>
                  </button>

                  {showOfflineCouriers && (
                    <div className="space-y-1.5 mt-2">
                      {courierDirectory.offline.map((c) => {
                        const waUrl = buildDirectWhatsappUrl(c.phone);
                        return (
                          <div
                            key={c.id}
                            className="bg-gray-50 border border-gray-100 rounded-xl px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-black text-gray-700 truncate">{c.name}</p>
                              <p className="text-[10px] font-bold text-gray-400 tabular-nums">
                                Offline · {c.todayDeliveredCount} entrega{c.todayDeliveredCount === 1 ? "" : "s"} hoje
                              </p>
                            </div>
                            {waUrl && (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="px-2.5 py-1 bg-white hover:bg-gray-100 text-gray-600 border border-gray-200 rounded-lg text-[10px] font-black flex items-center gap-1 shrink-0"
                              >
                                <MessageCircle size={11} /> WhatsApp
                              </a>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3 border-t border-gray-100 bg-gray-50/70 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setCouriersModalOpen(false);
                  setTowerMode("map");
                }}
                className="px-3.5 py-2 bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <MapIcon size={14} className="text-emerald-600" /> Abrir Mapa ao Vivo
              </button>
              <button
                type="button"
                onClick={() => setCouriersModalOpen(false)}
                className="px-4 py-2 bg-gray-900 hover:bg-gray-800 text-white rounded-xl text-xs font-black cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Reatribuição de Emergência */}
      {reassignRoute && (
        <div className="fixed inset-0 z-[220] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-3xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Repeat size={18} className="text-amber-600" />
                <h3 className="font-black text-lg text-gray-900">Reatribuir Motoboy</h3>
              </div>
              <button
                type="button"
                onClick={() => setReassignRoute(null)}
                className="p-2 bg-gray-100 rounded-full text-gray-600 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-3 text-xs font-bold text-gray-700 space-y-1">
              <p>Motoboy atual: {reassignRoute.courier_name || "Não definido"}</p>
              <p>
                Saída: {reassignRoute.originBranchName || "Filial"} ·{" "}
                {
                  (reassignRoute.stops || []).filter(
                    (s) => s.status === "PENDING" || s.status === "PICKED_UP"
                  ).length
                }{" "}
                entrega(s) pendente(s) serão transferidas.
              </p>
            </div>

            <div>
              <label className="text-[11px] font-black uppercase text-gray-500 block mb-1.5">
                Novo Motoboy Responsável
              </label>
              <select
                value={reassignCourierId}
                onChange={(e) => setReassignCourierId(e.target.value)}
                className="w-full px-3 py-3 bg-gray-50 border border-gray-200 rounded-xl text-xs font-bold text-gray-900 outline-none focus:border-emerald-500"
              >
                <option value="">Selecione outro motoboy...</option>
                {(nearestCouriers.length > 0 ? nearestCouriers : couriers)
                  .filter(
                    (c: any) =>
                      c.isActive !== false &&
                      (c.supabaseUserId || c.id) !== reassignRoute.courier_user_id &&
                      c.id !== reassignRoute.courier_user_id
                  )
                  .map((c: any) => {
                    const cid = c.supabaseUserId || c.id;
                    const hint = c.statusHint
                      ? `${c.distanceKm !== null && c.distanceKm !== undefined ? `${c.distanceLabel} · ` : ""}${c.statusHint}`
                      : `${activeCourierLoads.get(cid) || 0} em rota`;
                    return (
                      <option key={c.id} value={cid}>
                        {c.name} — {hint}
                      </option>
                    );
                  })}
              </select>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReassignRoute(null)}
                className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-black uppercase cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!reassignCourierId || reassignBusy}
                onClick={() => void handleConfirmReassign()}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {reassignBusy ? <Loader2 size={14} className="animate-spin" /> : <Repeat size={14} />}
                Confirmar Reatribuição
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

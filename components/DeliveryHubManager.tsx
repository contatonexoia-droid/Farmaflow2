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
  Radio,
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

function formatElapsedSla(createdAt: string, slaMinutes: number): {
  elapsedText: string;
  remainingText: string;
  isLate: boolean;
  isWarning: boolean;
} {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) {
    return { elapsedText: "0m", remainingText: `${slaMinutes}m`, isLate: false, isWarning: false };
  }
  const diffMin = Math.max(0, Math.floor((Date.now() - createdMs) / 60000));
  const remMin = slaMinutes - diffMin;
  return {
    elapsedText: diffMin >= 60 ? `${Math.floor(diffMin / 60)}h ${diffMin % 60}m` : `${diffMin}m`,
    remainingText:
      remMin < 0
        ? `Atrasado ${Math.abs(remMin)}m`
        : `${remMin}m rest.`,
    isLate: remMin < 0,
    isWarning: remMin >= 0 && remMin <= 10,
  };
}

export const DeliveryHubManager: React.FC<DeliveryHubManagerProps> = ({
  tenant,
  session,
  initialSubTab = "tower",
  isDeliveryManagerOnly = false,
}) => {
  const [subTab, setSubTab] = useState<"tower" | "reconciliation">(initialSubTab);
  const [towerMode, setTowerMode] = useState<"queue" | "map">("queue");
  const [branches, setBranches] = useState<DeliveryHubBranch[]>([]);
  const [couriers, setCouriers] = useState<DeliveryHubCourier[]>([]);
  const [orders, setOrders] = useState<DeliveryHubOrder[]>([]);
  const [routes, setRoutes] = useState<DeliveryRoute[]>([]);
  const [liveMap, setLiveMap] = useState<DeliveryLiveMapData | null>(null);
  const [liveMapLoading, setLiveMapLoading] = useState<boolean>(false);
  const [liveMapLastUpdatedAt, setLiveMapLastUpdatedAt] = useState<number | null>(null);
  const [geocodingBranches, setGeocodingBranches] = useState<boolean>(false);
  const [nearestCouriers, setNearestCouriers] = useState<NearestCourierItem[]>([]);
  const [nearestOriginName, setNearestOriginName] = useState<string>("");
  const [nearestLoading, setNearestLoading] = useState<boolean>(false);
  const [reassignRoute, setReassignRoute] = useState<DeliveryRoute | null>(null);
  const [reassignCourierId, setReassignCourierId] = useState<string>("");
  const [reassignBusy, setReassignBusy] = useState<boolean>(false);
  const [slaMinutes, setSlaMinutes] = useState<number>(tenant.deliverySlaMinutes || 45);
  const [hubDisabledNotice, setHubDisabledNotice] = useState<string | null>(null);

  const [selectedBranchId, setSelectedBranchId] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("preparing");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Route builder state
  const [draftStops, setDraftStops] = useState<DraftStop[]>([]);
  const [originTenantId, setOriginTenantId] = useState<string>(tenant.id);
  const [courierUserId, setCourierUserId] = useState<string>("");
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

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    setSelectedBranchId("all");
    setStatusFilter("preparing");
    setDraftStops([]);
    setOriginTenantId(tenant.id);
    setCourierUserId("");
    setOptimizationMeta(null);
    setOrders([]);
    setRoutes([]);
    setLiveMap(null);
    setLiveMapLastUpdatedAt(null);
    setNearestCouriers([]);
    setReassignRoute(null);
    setHubDisabledNotice(null);
    setAuthExpired(false);
    setError(null);
  }, [tenant.id]);

  const liveMapInFlightRef = useRef<boolean>(false);
  const branchesRef = useRef<DeliveryHubBranch[]>([]);
  useEffect(() => {
    branchesRef.current = branches;
  }, [branches]);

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

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const bootRes = await hubFetch("/api/v1/delivery-hub/bootstrap");
      const bootData = await bootRes.json();
      if (!bootRes.ok || bootData?.success === false) {
        if (bootRes.status === 403 && bootData?.code === "DELIVERY_HUB_DISABLED") {
          setHubDisabledNotice(bootData.error);
          setLoading(false);
          return;
        }
        if (bootRes.status === 401) {
          setAuthExpired(true);
          throw new Error(bootData?.error || "Sua sessão expirou. Faça login novamente.");
        }
        throw new Error(bootData?.error || "Erro ao carregar Gestor de Entregas.");
      }

      setAuthExpired(false);
      setHubDisabledNotice(null);
      const loadedBranches: DeliveryHubBranch[] = bootData.branches || [];
      const loadedCouriers: DeliveryHubCourier[] = bootData.couriers || [];
      setBranches(loadedBranches);
      setCouriers(loadedCouriers);
      if (bootData.slaMinutes) setSlaMinutes(Number(bootData.slaMinutes));

      if (selectedBranchId !== "all" && !loadedBranches.some((b) => b.id === selectedBranchId)) {
        setSelectedBranchId("all");
      }
      if (loadedBranches.length > 0 && !loadedBranches.some((b) => b.id === originTenantId)) {
        setOriginTenantId(loadedBranches[0].id);
      }
      if (loadedCouriers.length > 0 && !courierUserId) {
        const firstActive = loadedCouriers.find((c) => c.isActive !== false) || loadedCouriers[0];
        if (firstActive) setCourierUserId(firstActive.supabaseUserId || firstActive.id);
      }

      const [ordersRes, routesRes, liveMapRes] = await Promise.all([
        hubFetch(
          `/api/v1/delivery-hub/orders?branchId=${encodeURIComponent(selectedBranchId)}&status=all`
        ),
        hubFetch("/api/v1/delivery-hub/routes"),
        hubFetch(`/api/v1/delivery-hub/live-map?_t=${Date.now()}`, { cache: "no-store" }),
      ]);

      const ordersJson = await ordersRes.json();
      const routesJson = await routesRes.json();
      const liveMapJson = await liveMapRes.json();

      if (ordersRes.status === 401 || routesRes.status === 401 || liveMapRes.status === 401) {
        setAuthExpired(true);
        throw new Error("Sua sessão expirou. Faça login novamente.");
      }

      if (ordersRes.ok && ordersJson?.success) {
        setOrders(ordersJson.orders || []);
      }
      if (routesRes.ok && routesJson?.success) {
        setRoutes(routesJson.routes || []);
      }
      if (liveMapRes.ok && liveMapJson?.success) {
        setLiveMap(liveMapJson);
        setLiveMapLastUpdatedAt(Date.now());
      }
    } catch (err: any) {
      setError(err?.message || "Erro ao atualizar dados do Gestor de Entregas.");
    } finally {
      setLoading(false);
    }
  }, [hubFetch, selectedBranchId, originTenantId, courierUserId]);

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

  useEffect(() => {
    if (originTenantId && branches.length > 0 && !hubDisabledNotice) {
      void loadNearestCouriers(originTenantId);
    }
  }, [originTenantId, branches.length, draftStops.length, hubDisabledNotice, loadNearestCouriers]);

  const loadAllRef = useRef(loadAll);
  const refreshLiveMapOnlyRef = useRef(refreshLiveMapOnly);
  const loadNearestCouriersRef = useRef(loadNearestCouriers);
  const originTenantIdRef = useRef(originTenantId);
  useEffect(() => {
    loadAllRef.current = loadAll;
  }, [loadAll]);
  useEffect(() => {
    refreshLiveMapOnlyRef.current = refreshLiveMapOnly;
  }, [refreshLiveMapOnly]);
  useEffect(() => {
    loadNearestCouriersRef.current = loadNearestCouriers;
  }, [loadNearestCouriers]);
  useEffect(() => {
    originTenantIdRef.current = originTenantId;
  }, [originTenantId]);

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

  // Realtime (acelerador instantâneo com patch direto) + 15s polling da torre (somente quando hub ativo)
  useEffect(() => {
    if (hubDisabledNotice) return;
    const poll = setInterval(() => {
      void loadAllRef.current();
      if (originTenantIdRef.current) void loadNearestCouriersRef.current(originTenantIdRef.current);
    }, 15000);

    const channel = supabase
      .channel(`delivery-hub-tower-${tenant.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        void loadAllRef.current();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_routes" }, () => {
        void loadAllRef.current();
        if (originTenantIdRef.current) void loadNearestCouriersRef.current(originTenantIdRef.current);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_route_stops" }, () => {
        void loadAllRef.current();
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

          void refreshLiveMapOnlyRef.current();
          if (originTenantIdRef.current) {
            void loadNearestCouriersRef.current(originTenantIdRef.current);
          }
        }
      )
      .subscribe();

    return () => {
      clearInterval(poll);
      supabase.removeChannel(channel);
    };
  }, [tenant.id, hubDisabledNotice]);

  const branchScopedOrders = useMemo(() => {
    if (selectedBranchId === "all") return orders;
    return orders.filter((o) => o.branchId === selectedBranchId);
  }, [orders, selectedBranchId]);

  const statusCounts = useMemo(() => {
    const todayStr = new Date().toISOString().split("T")[0];
    let preparing = 0;
    let ready = 0;
    let inRoute = 0;
    let delivered = 0;
    let failed = 0;

    for (const o of branchScopedOrders) {
      if (o.hubStage === "preparing") preparing += 1;
      else if (o.hubStage === "ready") ready += 1;
      else if (o.hubStage === "in_route") inRoute += 1;
      else if (o.hubStage === "failed") failed += 1;
      else if (o.hubStage === "delivered") {
        const oDate = String(o.date || "").split("T")[0];
        if (oDate === todayStr) delivered += 1;
      }
    }

    return {
      preparing,
      ready,
      in_route: inRoute,
      delivered,
      failed,
      all: branchScopedOrders.length,
    } as Record<string, number>;
  }, [branchScopedOrders, tickNow]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const todayStr = new Date().toISOString().split("T")[0];
    return branchScopedOrders.filter((o) => {
      if (statusFilter === "preparing" && o.hubStage !== "preparing") return false;
      if (statusFilter === "ready" && o.hubStage !== "ready") return false;
      if (statusFilter === "in_route" && o.hubStage !== "in_route") return false;
      if (statusFilter === "failed" && o.hubStage !== "failed") return false;
      if (statusFilter === "delivered") {
        const oDate = String(o.date || "").split("T")[0];
        if (o.hubStage !== "delivered" || oDate !== todayStr) return false;
      }

      if (!q) return true;
      return (
        String(o.id).toLowerCase().includes(q) ||
        String(o.customer?.name || "").toLowerCase().includes(q) ||
        String(o.customer?.neighborhood || "").toLowerCase().includes(q) ||
        String(o.customer?.address || "").toLowerCase().includes(q) ||
        String(o.branchName || "").toLowerCase().includes(q)
      );
    });
  }, [branchScopedOrders, statusFilter, searchTerm, tickNow]);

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
      await loadAll();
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
      await loadAll();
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
      await loadAll();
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
      await loadAll();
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
      await loadAll();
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
        },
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
    <div className="space-y-6 pb-10">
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
              onClick={() => void loadAll()}
              className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-colors"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Atualizar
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
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setTowerMode("map")}
              className="bg-white hover:border-emerald-300 border border-gray-100 rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-bold text-gray-500">
                <span>Motoboys Online</span>
                <Radio size={15} className="text-emerald-600" />
              </div>
              <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
                {liveMap?.kpis.couriersOnline ?? 0}
              </p>
              <p className="text-[11px] font-bold text-emerald-700 mt-0.5 tabular-nums">
                {liveMap?.kpis.couriersAvailable ?? 0} livre(s) no GPS
              </p>
            </button>

            <button
              type="button"
              onClick={() => {
                setStatusFilter("ready");
                setTowerMode("queue");
              }}
              className="bg-white hover:border-emerald-300 border border-gray-100 rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-bold text-gray-500">
                <span>Prontos p/ Coleta</span>
                <Package size={15} className="text-amber-600" />
              </div>
              <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
                {liveMap?.kpis.readyCount ?? 0}
              </p>
              <p className="text-[11px] font-bold text-gray-500 mt-0.5">Aguardando despacho</p>
            </button>

            <button
              type="button"
              onClick={() => {
                setStatusFilter("in_route");
                setTowerMode("queue");
              }}
              className="bg-white hover:border-blue-300 border border-gray-100 rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-bold text-gray-500">
                <span>Em Rota</span>
                <Bike size={15} className="text-blue-600" />
              </div>
              <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
                {liveMap?.kpis.inRouteCount ?? 0}
              </p>
              <p className="text-[11px] font-bold text-gray-500 mt-0.5">Pedidos na rua</p>
            </button>

            {(() => {
              const alertsCount =
                (liveMap?.kpis.slaBreachedCount ?? 0) + (liveMap?.kpis.failedCount ?? 0);
              return (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter(
                      (liveMap?.kpis.failedCount ?? 0) > 0 &&
                        (liveMap?.kpis.slaBreachedCount ?? 0) === 0
                        ? "failed"
                        : "all"
                    );
                    setTowerMode("queue");
                  }}
                  className={`rounded-2xl p-4 text-left shadow-2xs transition-all cursor-pointer border-2 ${
                    alertsCount > 0
                      ? "bg-red-50 border-red-300 animate-pulse"
                      : "bg-white border-gray-100 hover:border-gray-200"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold text-gray-600">
                    <span className={alertsCount > 0 ? "text-red-800" : ""}>SLA / Ocorrências</span>
                    <AlertTriangle
                      size={15}
                      className={alertsCount > 0 ? "text-red-600" : "text-gray-400"}
                    />
                  </div>
                  <p
                    className={`text-2xl font-black mt-1 tabular-nums ${
                      alertsCount > 0 ? "text-red-700" : "text-gray-900"
                    }`}
                  >
                    {alertsCount}
                  </p>
                  <p className="text-[11px] font-bold text-gray-500 mt-0.5 tabular-nums">
                    {liveMap?.kpis.slaBreachedCount ?? 0} SLA · {liveMap?.kpis.failedCount ?? 0} ocorr.
                  </p>
                </button>
              );
            })()}
          </div>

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
          <div className="bg-white rounded-3xl border border-gray-100 p-4 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Branch Chips */}
              {branches.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedBranchId("all")}
                    className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all ${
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
                      className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all border ${
                        selectedBranchId === b.id
                          ? "bg-gray-900 text-white border-gray-900"
                          : "bg-white text-gray-700 border-gray-200 hover:bg-gray-50"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: b.primaryColor || "#059669" }}
                      />
                      <span>{b.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Search */}
              <div className="relative flex-1 min-w-[220px] max-w-sm">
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
            <div className="flex flex-wrap gap-2 pt-1 border-t border-gray-100">
              {[
                { id: "preparing", label: "Em Separação" },
                { id: "ready", label: "Prontos p/ Coleta" },
                { id: "in_route", label: "Em Rota" },
                { id: "delivered", label: "Entregues Hoje" },
                { id: "failed", label: "Ocorrências" },
                { id: "all", label: "Todos" },
              ].map((st) => {
                const count = statusCounts[st.id] ?? 0;
                const isActive = statusFilter === st.id;
                const isAlertFailed = st.id === "failed" && count > 0;
                const isAlertReady = st.id === "ready" && count > 0;

                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer ${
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
          </div>

          {/* Main Grid: Order Queue + Route Builder */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Queue */}
            <div className="xl:col-span-7 space-y-3">
              {loading ? (
                <div className="bg-white rounded-3xl border border-gray-100 py-16 flex items-center justify-center text-gray-400">
                  <Loader2 className="animate-spin mr-2" size={22} /> Carregando fila logística...
                </div>
              ) : filteredOrders.length === 0 ? (
                <div className="bg-white rounded-3xl border border-gray-100 py-16 text-center text-gray-400 space-y-2">
                  <Package size={32} className="mx-auto opacity-40" />
                  <p className="text-sm font-bold text-gray-500">
                    Nenhum pedido de entrega neste filtro.
                  </p>
                </div>
              ) : (
                filteredOrders.map((order) => {
                  const selected = isOrderSelected(order.id);
                  const sla = formatElapsedSla(order.date, order.branchSlaMinutes || slaMinutes);
                  const canSelect =
                    !order.assignedRouteId &&
                    order.deliveryStatus !== "DELIVERED" &&
                    order.status !== "cancelled";

                  return (
                    <div
                      key={`${order.branchId}-${order.id}`}
                      className={`bg-white rounded-3xl border-2 p-4 sm:p-5 transition-all shadow-2xs ${
                        selected
                          ? "border-emerald-500 bg-emerald-50/20"
                          : order.requiresPrescription
                          ? "border-red-200"
                          : "border-gray-100 hover:border-gray-200"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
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
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-black text-white"
                                style={{ backgroundColor: order.branchColor || "#059669" }}
                              >
                                <Building2 size={11} />
                                {order.branchName}
                              </span>
                              <span className="font-mono text-xs font-black text-gray-500">
                                #{String(order.id).slice(-6)}
                              </span>
                              {order.readyForPickupAt && (
                                <span className="bg-emerald-100 text-emerald-800 text-[10px] font-black px-2 py-0.5 rounded-md uppercase">
                                  Pronto p/ Coleta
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
                              <span className="bg-gray-100 text-gray-800 font-bold px-2.5 py-1 rounded-lg">
                                {order.customer?.paymentMethod || "Pix"} · {formatBRL(order.total)}
                              </span>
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
                                <span className="bg-red-50 text-red-700 font-bold px-2.5 py-1 rounded-lg">
                                  Ocorrência: {order.deliveryFailureReason}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Right column: SLA + action */}
                        <div className="flex flex-col items-end gap-2 shrink-0">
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

                          {!order.readyForPickupAt && !order.assignedRouteId && (
                            <button
                              type="button"
                              onClick={() => void handleMarkReady(order)}
                              className="px-3 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors"
                            >
                              <Package size={13} /> Pronto p/ Coleta
                            </button>
                          )}

                          {canSelect && (
                            <button
                              type="button"
                              onClick={() => toggleSelectOrder(order)}
                              className={`px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-colors ${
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

              {/* Active / Planned Routes List */}
              <div className="bg-white rounded-3xl border border-gray-100 p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ClipboardList size={18} className="text-gray-700" />
                    <h3 className="font-black text-gray-900 text-base">Rotas Recentes</h3>
                  </div>
                  <span className="text-xs font-bold text-gray-400 tabular-nums">
                    {routes.length} rota(s)
                  </span>
                </div>

                {routes.length === 0 ? (
                  <p className="text-xs text-gray-400 font-medium text-center py-6">
                    Nenhuma rota criada ainda hoje.
                  </p>
                ) : (
                  <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
                    {routes.slice(0, 20).map((route) => {
                      const statusBadge =
                        route.status === "IN_PROGRESS"
                          ? "bg-blue-100 text-blue-800"
                          : route.status === "COMPLETED"
                          ? "bg-emerald-100 text-emerald-800"
                          : route.status === "CANCELLED"
                          ? "bg-gray-100 text-gray-500"
                          : "bg-amber-100 text-amber-800";
                      const statusLabel =
                        route.status === "IN_PROGRESS"
                          ? "Em Rota"
                          : route.status === "COMPLETED"
                          ? "Concluída"
                          : route.status === "CANCELLED"
                          ? "Cancelada"
                          : "Aguardando Saída";

                      return (
                        <div
                          key={route.id}
                          className="rounded-2xl border border-gray-100 p-3.5 space-y-2.5 bg-gray-50/50"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Bike size={15} className="text-emerald-600" />
                              <span className="font-black text-sm text-gray-900">
                                {route.courier_name || "Motoboy"}
                              </span>
                            </div>
                            <span className={`text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase ${statusBadge}`}>
                              {statusLabel}
                            </span>
                          </div>

                          <div className="text-[11px] font-bold text-gray-500 flex flex-wrap items-center gap-2">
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

                          <div className="space-y-1">
                            {(route.stops || []).map((st) => (
                              <div
                                key={st.id}
                                className="flex items-center justify-between text-[11px] bg-white px-2.5 py-1.5 rounded-xl border border-gray-100"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-black text-gray-700 tabular-nums">
                                    #{st.stop_order}
                                  </span>
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: st.branchColor || "#059669" }}
                                  />
                                  <span className="font-bold text-gray-800 truncate">
                                    {st.order?.customer?.name || `#${String(st.order_id).slice(-5)}`}
                                  </span>
                                  {st.requiresPrescription && (
                                    <span className="text-[9px] font-black bg-red-100 text-red-700 px-1.5 py-0.5 rounded">
                                      SNGPC
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`text-[10px] font-black ${
                                    st.status === "DELIVERED"
                                      ? "text-emerald-600"
                                      : st.status === "FAILED"
                                      ? "text-red-600"
                                      : "text-gray-400"
                                  }`}
                                >
                                  {st.status === "DELIVERED"
                                    ? "Entregue"
                                    : st.status === "FAILED"
                                    ? "Ocorrência"
                                    : st.status === "PICKED_UP"
                                    ? "Em rota"
                                    : "Pendente"}
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {route.google_maps_url && (
                              <a
                                href={route.google_maps_url}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-xl text-[11px] font-black flex items-center gap-1"
                              >
                                <ExternalLink size={12} /> Maps
                              </a>
                            )}
                            <a
                              href={buildCourierWhatsappUrl(route)}
                              target="_blank"
                              rel="noreferrer"
                              className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-[11px] font-black flex items-center gap-1"
                            >
                              <MessageCircle size={12} /> WhatsApp Motoboy
                            </a>
                            {(route.status === "PLANNED" || route.status === "IN_PROGRESS") && (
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
                                className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-[11px] font-black flex items-center gap-1 cursor-pointer"
                              >
                                <Repeat size={12} /> Reatribuir Motoboy
                              </button>
                            )}
                            {route.status === "PLANNED" && (
                              <button
                                type="button"
                                onClick={() => void handleCancelRoute(route.id)}
                                className="ml-auto px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl text-[11px] font-black flex items-center gap-1"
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

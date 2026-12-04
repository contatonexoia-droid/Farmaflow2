import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  Crosshair,
  Building2,
  Bike,
  Package,
  MapPin,
  Loader2,
  RefreshCw,
  Layers,
  CheckCircle2,
  AlertTriangle,
  X,
  Navigation,
} from "lucide-react";
import {
  DeliveryLiveMapBranch,
  DeliveryLiveMapCourier,
  DeliveryLiveMapData,
  DeliveryLiveMapOrder,
} from "../types";
import {
  getFreshDeliveryHubToken,
  refreshDeliveryHubTokenOnce,
} from "../hooks/useCourierGps";

interface DeliveryLiveMapProps {
  liveMap: DeliveryLiveMapData | null;
  loading: boolean;
  lastUpdatedAt?: number | null;
  selectedOrderIds: string[];
  onRefresh: () => void;
  onFilterBranch: (branchId: string) => void;
  onSelectOrderForRoute: (orderId: string, branchId: string) => void;
  onSelectCourierForDispatch: (courierId: string) => void;
  onGeocodeMissingBranches: (branchIds: string[]) => Promise<void>;
  geocodingBranches?: boolean;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function formatPingAgo(secondsAgo?: number | null): string {
  if (secondsAgo === null || secondsAgo === undefined) return "Sem leitura";
  if (secondsAgo < 60) return `há ${secondsAgo}s`;
  const mins = Math.floor(secondsAgo / 60);
  if (mins < 60) return `há ${mins} min`;
  return `há ${Math.floor(mins / 60)}h`;
}

function formatWaHref(phone?: string): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const full = digits.startsWith("55") ? digits : `55${digits}`;
  return `https://wa.me/${full}`;
}

const COURIER_ANIMATION_DURATION_MS = 2200;
const COURIER_MIN_ANIMATE_METERS = 1;
const COURIER_MAX_ANIMATE_METERS = 1500;
const SSE_POLL_INTERVAL_MS = 10000;
const FALLBACK_POLL_INTERVAL_MS = 3000;
const COURIER_RECENT_MOTION_WINDOW_MS = 8000;
const COURIER_STALE_SIGNAL_MS = 3 * 60 * 1000;

interface SseCourierLocationPatch {
  courierUserId: string;
  supabaseUserId?: string;
  tenantId: string;
  lat: number | null;
  lng: number | null;
  heading: number | null;
  speedKmh: number | null;
  accuracyMeters: number | null;
  availabilityStatus: DeliveryLiveMapCourier["availabilityStatus"];
  isOnline: boolean;
  lastPingAt: string;
  receivedAtMs: number;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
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

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function resolveActiveTenantIdForLiveStream(branches: DeliveryLiveMapBranch[]): string {
  if (branches.length > 0 && branches[0]?.id) {
    return String(branches[0].id);
  }
  if (typeof window === "undefined") return "";
  try {
    const rawTenant = window.localStorage.getItem("ff_tenant");
    if (rawTenant) {
      try {
        const parsed = JSON.parse(rawTenant);
        if (parsed?.id) return String(parsed.id);
      } catch {
        if (rawTenant.trim()) return rawTenant.trim();
      }
    }
    const rawSession = window.localStorage.getItem("ff_session");
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      const tid = parsed?.tenantId || parsed?.tenant_id || parsed?.user?.tenantId;
      if (tid) return String(tid);
    }
  } catch {
    // Ignore storage read errors
  }
  return "";
}

function resolveFallbackAccessToken(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const rawSession = window.localStorage.getItem("ff_session");
    if (!rawSession) return undefined;
    const parsed = JSON.parse(rawSession);
    if (typeof parsed?.access_token === "string" && parsed.access_token.trim()) {
      return parsed.access_token.trim();
    }
  } catch {
    // Ignore storage read errors
  }
  return undefined;
}

function updateMarkerHeadingInPlace(
  marker: L.Marker,
  heading: number | null,
  showArrow: boolean
): void {
  const el = marker.getElement();
  if (!el) return;
  const ring = el.querySelector('[data-heading-ring="1"]') as HTMLElement | null;
  if (!ring) return;
  const validHeading =
    heading !== null && heading !== undefined && Number.isFinite(Number(heading))
      ? Number(heading)
      : null;
  ring.style.opacity = showArrow && validHeading !== null ? "1" : "0";
  if (validHeading !== null) {
    ring.style.transform = `rotate(${validHeading}deg)`;
  }
}

export const DeliveryLiveMap: React.FC<DeliveryLiveMapProps> = ({
  liveMap,
  loading,
  lastUpdatedAt = null,
  selectedOrderIds,
  onRefresh,
  onFilterBranch,
  onSelectOrderForRoute,
  onSelectCourierForDispatch,
  onGeocodeMissingBranches,
  geocodingBranches = false,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const branchesLayerRef = useRef<L.LayerGroup | null>(null);
  const couriersLayerRef = useRef<L.LayerGroup | null>(null);
  const ordersLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLineLayerRef = useRef<L.LayerGroup | null>(null);

  const courierMarkersMapRef = useRef<Map<string, L.Marker>>(new Map());
  const courierMarkerMetaRef = useRef<Map<string, string>>(new Map());
  const courierAnimFramesRef = useRef<Map<string, number>>(new Map());
  const courierLastTargetRef = useRef<Map<string, { lat: number; lng: number }>>(new Map());
  const courierMovingUntilRef = useRef<Map<string, number>>(new Map());
  const courierKeyAliasRef = useRef<Map<string, string>>(new Map());
  const activeRoutePolylineRef = useRef<L.Polyline | null>(null);
  const hasInitialFitRef = useRef<boolean>(false);
  const onRefreshRef = useRef<() => void>(onRefresh);
  const focusedCourierIdRef = useRef<string | null>(null);
  const followingCourierIdRef = useRef<string | null>(null);
  const lastFollowPanAtRef = useRef<number>(0);

  const [showBranches, setShowBranches] = useState<boolean>(true);
  const [showCouriers, setShowCouriers] = useState<boolean>(true);
  const [showOrders, setShowOrders] = useState<boolean>(true);
  const [mapLayerMode, setMapLayerMode] = useState<"streets" | "satellite">("streets");
  const [focusedCourierId, setFocusedCourierId] = useState<string | null>(null);
  const [followingCourierId, setFollowingCourierId] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState<boolean>(false);
  const [sseLastEventAt, setSseLastEventAt] = useState<number | null>(null);
  const [sseCourierPatches, setSseCourierPatches] = useState<
    Record<string, SseCourierLocationPatch>
  >({});
  const [localGeocoding, setLocalGeocoding] = useState<boolean>(false);
  const [pendingGeocodeAttempt, setPendingGeocodeAttempt] = useState<
    Array<{ id: string; name: string; address?: string }> | null
  >(null);
  const [geocodeBannerFeedback, setGeocodeBannerFeedback] = useState<{
    type: "info" | "success" | "warning" | "error";
    message: string;
  } | null>(null);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    focusedCourierIdRef.current = focusedCourierId;
  }, [focusedCourierId]);

  useEffect(() => {
    followingCourierIdRef.current = followingCourierId;
  }, [followingCourierId]);

  const cancelCourierAnimation = useCallback((key: string) => {
    const rafId = courierAnimFramesRef.current.get(key);
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      courierAnimFramesRef.current.delete(key);
    }
  }, []);

  const cancelAllCourierAnimations = useCallback(() => {
    for (const rafId of courierAnimFramesRef.current.values()) {
      cancelAnimationFrame(rafId);
    }
    courierAnimFramesRef.current.clear();
  }, []);

  const updateFocusedRouteStart = useCallback((key: string, lat: number, lng: number) => {
    if (focusedCourierIdRef.current !== key || !activeRoutePolylineRef.current) return;
    const currentLatLngs = activeRoutePolylineRef.current.getLatLngs();
    if (Array.isArray(currentLatLngs) && currentLatLngs.length >= 2) {
      const nextLatLngs = [...(currentLatLngs as L.LatLng[])];
      nextLatLngs[0] = L.latLng(lat, lng);
      activeRoutePolylineRef.current.setLatLngs(nextLatLngs);
    }
  }, []);

  const panMapIfFollowing = useCallback(
    (key: string, lat: number, lng: number, force = false) => {
      if (followingCourierIdRef.current !== key || !mapInstanceRef.current) return;
      const now = Date.now();
      if (!force && now - lastFollowPanAtRef.current < 450) return;
      lastFollowPanAtRef.current = now;
      mapInstanceRef.current.panTo([lat, lng], { animate: true, duration: 0.5 });
    },
    []
  );

  const animateCourierMarker = useCallback(
    (
      key: string,
      marker: L.Marker,
      targetLat: number,
      targetLng: number,
      durationMs = COURIER_ANIMATION_DURATION_MS
    ) => {
      const prevTarget = courierLastTargetRef.current.get(key);
      if (
        prevTarget &&
        haversineMeters(prevTarget.lat, prevTarget.lng, targetLat, targetLng) < 0.3
      ) {
        return;
      }
      courierLastTargetRef.current.set(key, { lat: targetLat, lng: targetLng });
      cancelCourierAnimation(key);

      const startLatLng = marker.getLatLng();
      const distMeters = haversineMeters(
        startLatLng.lat,
        startLatLng.lng,
        targetLat,
        targetLng
      );

      if (distMeters < COURIER_MIN_ANIMATE_METERS) {
        marker.setLatLng([targetLat, targetLng]);
        updateFocusedRouteStart(key, targetLat, targetLng);
        return;
      }

      if (distMeters > COURIER_MAX_ANIMATE_METERS) {
        marker.setLatLng([targetLat, targetLng]);
        updateFocusedRouteStart(key, targetLat, targetLng);
        panMapIfFollowing(key, targetLat, targetLng, true);
        return;
      }

      courierMovingUntilRef.current.set(key, Date.now() + COURIER_RECENT_MOTION_WINDOW_MS);

      const startTime = performance.now();
      const startLat = startLatLng.lat;
      const startLng = startLatLng.lng;

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, Math.max(0, elapsed / durationMs));
        const eased = easeOutCubic(progress);
        const currLat = startLat + (targetLat - startLat) * eased;
        const currLng = startLng + (targetLng - startLng) * eased;

        marker.setLatLng([currLat, currLng]);
        updateFocusedRouteStart(key, currLat, currLng);
        panMapIfFollowing(key, currLat, currLng, progress >= 1);

        if (progress < 1) {
          const rafId = requestAnimationFrame(step);
          courierAnimFramesRef.current.set(key, rafId);
        } else {
          courierAnimFramesRef.current.delete(key);
        }
      };

      const rafId = requestAnimationFrame(step);
      courierAnimFramesRef.current.set(key, rafId);
    },
    [cancelCourierAnimation, panMapIfFollowing, updateFocusedRouteStart]
  );

  const branches = useMemo(() => liveMap?.branches || [], [liveMap?.branches]);
  const rawCouriers = useMemo(() => liveMap?.couriers || [], [liveMap?.couriers]);
  const couriers = useMemo(() => {
    const nowMs = Date.now();
    return rawCouriers.map((c) => {
      const primaryKey = String(c.courierUserId || c.id);
      const patch =
        sseCourierPatches[primaryKey] ||
        sseCourierPatches[String(c.id)] ||
        (c.supabaseUserId ? sseCourierPatches[String(c.supabaseUserId)] : undefined);

      if (!patch) return c;

      const basePingMs = c.lastPingAt ? Date.parse(c.lastPingAt) : 0;
      const patchPingMs = patch.lastPingAt ? Date.parse(patch.lastPingAt) : patch.receivedAtMs;
      if (Number.isFinite(basePingMs) && basePingMs > patchPingMs) {
        return c;
      }

      const effectivePingMs = Number.isFinite(patchPingMs) ? patchPingMs : patch.receivedAtMs;
      const secondsAgo = Math.max(0, Math.round((nowMs - effectivePingMs) / 1000));

      return {
        ...c,
        lat: patch.lat !== null && patch.lat !== undefined ? patch.lat : c.lat,
        lng: patch.lng !== null && patch.lng !== undefined ? patch.lng : c.lng,
        heading: patch.heading !== null && patch.heading !== undefined ? patch.heading : c.heading,
        speedKmh:
          patch.speedKmh !== null && patch.speedKmh !== undefined ? patch.speedKmh : c.speedKmh,
        accuracyMeters:
          patch.accuracyMeters !== null && patch.accuracyMeters !== undefined
            ? patch.accuracyMeters
            : c.accuracyMeters,
        availabilityStatus: patch.availabilityStatus || c.availabilityStatus,
        isOnline: patch.isOnline,
        lastPingAt: patch.lastPingAt || c.lastPingAt,
        lastPingSecondsAgo: secondsAgo,
        isSignalStale: patch.isOnline && nowMs - effectivePingMs > COURIER_STALE_SIGNAL_MS,
      };
    });
  }, [rawCouriers, sseCourierPatches]);
  const orders = useMemo(() => liveMap?.orders || [], [liveMap?.orders]);

  const activeStreamTenantId = useMemo(
    () => resolveActiveTenantIdForLiveStream(branches),
    [branches]
  );

  const missingBranchCoords = useMemo(
    () => branches.filter((b) => b.lat === null || b.lng === null),
    [branches]
  );

  // Stream SSE autenticado (/api/v1/delivery-hub/live-stream) com reconexão exponencial
  useEffect(() => {
    if (!activeStreamTenantId) {
      setSseConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeAbort: AbortController | null = null;

    const scheduleReconnect = () => {
      if (cancelled) return;
      setSseConnected(false);
      const delayMs = Math.min(15000, 1000 * Math.pow(2, reconnectAttempt));
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        if (!cancelled) void connectStream();
      }, delayMs);
    };

    const handleSsePayload = (eventName: string, dataText: string) => {
      if (!dataText) return;
      try {
        const parsed = JSON.parse(dataText);
        if (eventName === "connected") {
          setSseConnected(true);
          return;
        }
        if (eventName === "courier_location" || parsed?.courierUserId) {
          const nowMs = Date.now();
          const courierUserId = String(parsed.courierUserId || "");
          const supabaseUserId = parsed.supabaseUserId
            ? String(parsed.supabaseUserId)
            : undefined;
          if (!courierUserId) return;

          const patch: SseCourierLocationPatch = {
            courierUserId,
            supabaseUserId,
            tenantId: String(parsed.tenantId || ""),
            lat:
              parsed.lat !== null && parsed.lat !== undefined && Number.isFinite(Number(parsed.lat))
                ? Number(parsed.lat)
                : null,
            lng:
              parsed.lng !== null && parsed.lng !== undefined && Number.isFinite(Number(parsed.lng))
                ? Number(parsed.lng)
                : null,
            heading:
              parsed.heading !== null &&
              parsed.heading !== undefined &&
              Number.isFinite(Number(parsed.heading))
                ? Number(parsed.heading)
                : null,
            speedKmh:
              parsed.speedKmh !== null &&
              parsed.speedKmh !== undefined &&
              Number.isFinite(Number(parsed.speedKmh))
                ? Number(parsed.speedKmh)
                : null,
            accuracyMeters:
              parsed.accuracyMeters !== null &&
              parsed.accuracyMeters !== undefined &&
              Number.isFinite(Number(parsed.accuracyMeters))
                ? Number(parsed.accuracyMeters)
                : null,
            availabilityStatus: parsed.availabilityStatus || "AVAILABLE",
            isOnline: Boolean(parsed.isOnline),
            lastPingAt: String(parsed.lastPingAt || new Date(nowMs).toISOString()),
            receivedAtMs: nowMs,
          };

          setSseLastEventAt(nowMs);
          setSseCourierPatches((prev) => {
            const next = { ...prev, [courierUserId]: patch };
            if (supabaseUserId && supabaseUserId !== courierUserId) {
              next[supabaseUserId] = patch;
            }
            return next;
          });

          // Aplica animação 60fps e rotação de heading imediatamente no marcador existente (<300ms)
          const resolvedMarkerKey =
            courierKeyAliasRef.current.get(courierUserId) ||
            (supabaseUserId ? courierKeyAliasRef.current.get(supabaseUserId) : undefined) ||
            courierUserId;
          const existingMarker = courierMarkersMapRef.current.get(resolvedMarkerKey);
          if (existingMarker && patch.lat !== null && patch.lng !== null) {
            animateCourierMarker(resolvedMarkerKey, existingMarker, patch.lat, patch.lng);
            const showArrow =
              patch.isOnline &&
              patch.heading !== null &&
              ((patch.speedKmh ?? 0) > 1 ||
                (courierMovingUntilRef.current.get(resolvedMarkerKey) || 0) > Date.now());
            updateMarkerHeadingInPlace(existingMarker, patch.heading, showArrow);
          }
        }
      } catch {
        // Ignore malformed SSE JSON frames
      }
    };

    const connectStream = async () => {
      if (cancelled) return;
      activeAbort = new AbortController();
      try {
        const fallbackToken = resolveFallbackAccessToken();
        let token = await getFreshDeliveryHubToken(fallbackToken);
        if (cancelled) return;
        if (!token) {
          scheduleReconnect();
          return;
        }

        const openFetch = (bearerToken: string) =>
          fetch("/api/v1/delivery-hub/live-stream", {
            method: "GET",
            headers: {
              Accept: "text/event-stream",
              "x-tenant-id": activeStreamTenantId,
              Authorization: `Bearer ${bearerToken}`,
            },
            cache: "no-store",
            signal: activeAbort!.signal,
          });

        let response = await openFetch(token);
        if (response.status === 401 && !cancelled) {
          const refreshed = await refreshDeliveryHubTokenOnce();
          if (refreshed && refreshed !== token) {
            token = refreshed;
            response = await openFetch(token);
          }
        }

        if (!response.ok || !response.body) {
          scheduleReconnect();
          return;
        }

        setSseConnected(true);
        reconnectAttempt = 0;

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let splitIdx = buffer.indexOf("\n\n");
          while (splitIdx !== -1) {
            const rawBlock = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            let eventName = "message";
            const dataLines: string[] = [];
            for (const line of rawBlock.split("\n")) {
              if (!line || line.startsWith(":")) continue;
              if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              handleSsePayload(eventName, dataLines.join("\n"));
            }
            splitIdx = buffer.indexOf("\n\n");
          }
        }

        if (!cancelled) {
          scheduleReconnect();
        }
      } catch (err: any) {
        if (!cancelled && err?.name !== "AbortError") {
          scheduleReconnect();
        }
      }
    };

    void connectStream();

    return () => {
      cancelled = true;
      setSseConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (activeAbort) activeAbort.abort();
    };
  }, [activeStreamTenantId, animateCourierMarker]);

  // Sincronização periódica: 10s com SSE ativo (pedidos/filiais/rotas) ou fallback automático de 3s sem SSE
  useEffect(() => {
    const intervalMs = sseConnected ? SSE_POLL_INTERVAL_MS : FALLBACK_POLL_INTERVAL_MS;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      onRefreshRef.current();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [sseConnected]);

  // Inicializa Leaflet 1 única vez com OpenStreetMap oficial (sem API key)
  useEffect(() => {
    const containerEl = mapContainerRef.current;
    if (!containerEl || mapInstanceRef.current) return;

    const map = L.map(containerEl, {
      center: [-22.9068, -43.1729],
      zoom: 13,
      zoomControl: true,
    });

    const initialTiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);

    tileLayerRef.current = initialTiles;
    routeLineLayerRef.current = L.layerGroup().addTo(map);
    ordersLayerRef.current = L.layerGroup().addTo(map);
    branchesLayerRef.current = L.layerGroup().addTo(map);
    couriersLayerRef.current = L.layerGroup().addTo(map);

    map.on("dragstart", () => {
      setFollowingCourierId(null);
    });

    mapInstanceRef.current = map;

    const resizeTimer = setTimeout(() => {
      map.invalidateSize();
    }, 150);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        map.invalidateSize();
      });
      resizeObserver.observe(containerEl);
    }

    return () => {
      clearTimeout(resizeTimer);
      if (resizeObserver) resizeObserver.disconnect();
      cancelAllCourierAnimations();
      courierMarkersMapRef.current.clear();
      courierMarkerMetaRef.current.clear();
      courierLastTargetRef.current.clear();
      courierMovingUntilRef.current.clear();
      courierKeyAliasRef.current.clear();
      activeRoutePolylineRef.current = null;
      map.remove();
      mapInstanceRef.current = null;
      tileLayerRef.current = null;
      branchesLayerRef.current = null;
      couriersLayerRef.current = null;
      ordersLayerRef.current = null;
      routeLineLayerRef.current = null;
      hasInitialFitRef.current = false;
    };
  }, [cancelAllCourierAnimations]);

  // Alterna entre Ruas (OpenStreetMap) e Satélite (Esri World Imagery) sem resetar zoom/posição
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    const nextTileLayer =
      mapLayerMode === "satellite"
        ? L.tileLayer(
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            {
              attribution: "Tiles © Esri",
              maxZoom: 19,
            }
          )
        : L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            maxZoom: 19,
          });

    nextTileLayer.addTo(map);
    tileLayerRef.current = nextTileLayer;
  }, [mapLayerMode]);

  const fitNetworkBounds = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const points: L.LatLngExpression[] = [];
    branches.forEach((b) => {
      if (b.lat !== null && b.lng !== null) points.push([b.lat, b.lng]);
    });
    couriers.forEach((c) => {
      if (c.lat !== null && c.lng !== null) points.push([c.lat, c.lng]);
    });
    orders.forEach((o) => {
      if (o.lat !== null && o.lng !== null) points.push([o.lat, o.lng]);
    });

    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0], 15, { animate: true });
      return;
    }
    const bounds = L.latLngBounds(points);
    map.fitBounds(bounds, { padding: [45, 45], maxZoom: 16, animate: true });
  }, [branches, couriers, orders]);

  // Auto-centraliza apenas na primeira carga com coordenadas válidas (nunca reseta zoom do usuário depois)
  useEffect(() => {
    if (hasInitialFitRef.current) return;
    const hasAnyCoord =
      branches.some((b) => b.lat !== null && b.lng !== null) ||
      couriers.some((c) => c.lat !== null && c.lng !== null) ||
      orders.some((o) => o.lat !== null && o.lng !== null);
    if (hasAnyCoord) {
      fitNetworkBounds();
      hasInitialFitRef.current = true;
    }
  }, [branches, couriers, orders, fitNetworkBounds]);

  // Avalia resultado após concluir geocodificação em lote no banner do mapa
  useEffect(() => {
    if (!pendingGeocodeAttempt) return;
    const located: string[] = [];
    const failed: string[] = [];

    for (const target of pendingGeocodeAttempt) {
      const updated = branches.find((b) => b.id === target.id);
      if (updated && updated.lat !== null && updated.lng !== null) {
        located.push(target.name);
      } else {
        const hasAddr = Boolean((updated?.address || target.address || "").trim());
        failed.push(
          `${target.name} (${
            hasAddr
              ? "endereço não localizado — confira no Super Admin"
              : "sem endereço cadastrado"
          })`
        );
      }
    }

    if (located.length > 0 && failed.length === 0) {
      setGeocodeBannerFeedback({
        type: "success",
        message: `${located.length} filial(is) localizada(s) e pinos atualizados no mapa: ${located.join(", ")}.`,
      });
      fitNetworkBounds();
    } else if (located.length > 0 && failed.length > 0) {
      setGeocodeBannerFeedback({
        type: "warning",
        message: `${located.length} filial(is) localizada(s) (${located.join(", ")}). Falha em: ${failed.join("; ")}.`,
      });
      fitNetworkBounds();
    } else {
      setGeocodeBannerFeedback({
        type: "error",
        message: `Não foi possível localizar coordenadas para: ${failed.join("; ")}.`,
      });
    }

    setPendingGeocodeAttempt(null);
  }, [pendingGeocodeAttempt, branches, fitNetworkBounds]);

  const handleGeocodeBannerClick = async () => {
    if (missingBranchCoords.length === 0 || localGeocoding || geocodingBranches) return;
    const targets = missingBranchCoords.map((b) => ({
      id: b.id,
      name: b.name,
      address: b.address,
    }));
    setLocalGeocoding(true);
    setGeocodeBannerFeedback({
      type: "info",
      message: `Buscando coordenadas pelo endereço de ${targets.length} filial(is)...`,
    });
    try {
      await onGeocodeMissingBranches(targets.map((t) => t.id));
      onRefresh();
      setPendingGeocodeAttempt(targets);
    } catch (err: any) {
      setGeocodeBannerFeedback({
        type: "error",
        message: err?.message || "Erro ao buscar coordenadas das filiais.",
      });
    } finally {
      setLocalGeocoding(false);
    }
  };

  // Constrói popup DOM seguro (textContent + addEventListener, zero HTML injection)
  const buildBranchPopupNode = useCallback(
    (b: DeliveryLiveMapBranch) => {
      const root = document.createElement("div");
      root.className = "min-w-[210px] space-y-2 text-xs font-sans";

      const title = document.createElement("div");
      title.className = "font-black text-sm text-gray-900";
      title.textContent = b.name;
      root.appendChild(title);

      if (b.address) {
        const addr = document.createElement("div");
        addr.className = "text-gray-500 text-[11px] leading-snug";
        addr.textContent = b.address;
        root.appendChild(addr);
      }

      const stats = document.createElement("div");
      stats.className = "flex items-center gap-2 text-[11px] font-bold text-gray-700 pt-1";
      stats.textContent = `${b.readyCount} pronto(s) · ${b.inRouteCount} em rota`;
      root.appendChild(stats);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "w-full mt-1 px-3 py-2 bg-gray-900 text-white rounded-lg font-black text-[11px] uppercase tracking-wider cursor-pointer";
      btn.textContent = "Ver pedidos desta filial";
      btn.addEventListener("click", () => onFilterBranch(b.id));
      root.appendChild(btn);

      return root;
    },
    [onFilterBranch]
  );

  const buildOrderPopupNode = useCallback(
    (o: DeliveryLiveMapOrder, isSelected: boolean) => {
      const root = document.createElement("div");
      root.className = "min-w-[220px] space-y-1.5 text-xs font-sans";

      const head = document.createElement("div");
      head.className = "flex items-center justify-between gap-2";
      const code = document.createElement("span");
      code.className = "font-black text-gray-900";
      code.textContent = `#${String(o.id).slice(-6)} · ${o.branchName}`;
      head.appendChild(code);

      const sla = document.createElement("span");
      sla.className =
        o.slaStatus === "BREACHED"
          ? "font-black text-red-600"
          : o.slaStatus === "WARNING"
          ? "font-black text-amber-600"
          : "font-bold text-emerald-700";
      sla.textContent = `${o.slaElapsedMinutes}m / ${o.slaLimitMinutes}m`;
      head.appendChild(sla);
      root.appendChild(head);

      const cust = document.createElement("div");
      cust.className = "font-bold text-gray-800";
      cust.textContent = o.customerName;
      root.appendChild(cust);

      if (o.address || o.neighborhood) {
        const loc = document.createElement("div");
        loc.className = "text-[11px] text-gray-500";
        loc.textContent = [o.neighborhood, o.address].filter(Boolean).join(" · ");
        root.appendChild(loc);
      }

      const val = document.createElement("div");
      val.className = "text-[11px] font-bold text-gray-700";
      val.textContent = `${o.paymentMethod || "Pix"} · ${formatBRL(o.total)}`;
      root.appendChild(val);

      if (!o.assignedRouteId) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isSelected
          ? "w-full mt-1 px-3 py-2 bg-emerald-600 text-white rounded-lg font-black text-[11px] uppercase cursor-pointer"
          : "w-full mt-1 px-3 py-2 bg-gray-900 text-white rounded-lg font-black text-[11px] uppercase cursor-pointer";
        btn.textContent = isSelected ? "Selecionado na rota ✓" : "Selecionar para rota";
        btn.addEventListener("click", () => onSelectOrderForRoute(o.id, o.branchId));
        root.appendChild(btn);
      } else if (o.assignedCourierName) {
        const assigned = document.createElement("div");
        assigned.className = "text-[11px] font-bold text-blue-700 pt-1";
        assigned.textContent = `Em rota com ${o.assignedCourierName}`;
        root.appendChild(assigned);
      }

      return root;
    },
    [onSelectOrderForRoute]
  );

  const buildCourierPopupNode = useCallback(
    (c: DeliveryLiveMapCourier) => {
      const root = document.createElement("div");
      root.className = "min-w-[230px] space-y-2 text-xs font-sans";

      const nameEl = document.createElement("div");
      nameEl.className = "font-black text-sm text-gray-900";
      nameEl.textContent = c.name;
      root.appendChild(nameEl);

      if (c.vehicleInfo) {
        const veh = document.createElement("div");
        veh.className = "text-[11px] text-gray-500 font-semibold";
        veh.textContent = c.vehicleInfo;
        root.appendChild(veh);
      }

      const meta = document.createElement("div");
      meta.className = "text-[11px] text-gray-700 space-y-0.5";
      const speedText = c.speedKmh !== null && c.speedKmh !== undefined ? `${c.speedKmh} km/h` : "0 km/h";
      const staleMinutes =
        c.lastPingSecondsAgo !== null && c.lastPingSecondsAgo !== undefined
          ? Math.max(3, Math.floor(c.lastPingSecondsAgo / 60))
          : 3;
      const statusText =
        c.isOnline && c.isSignalStale
          ? `Último sinal há ${staleMinutes} min (app minimizado/sem sinal)`
          : c.availabilityStatus === "IN_ROUTE"
          ? `Em rota (${c.activeStopsRemaining}/${c.activeStopsTotal} restante)`
          : c.availabilityStatus === "PLANNED_ROUTE"
          ? `Rota planejada (${c.activeStopsRemaining} parada${c.activeStopsRemaining === 1 ? "" : "s"})`
          : c.isOnline
          ? "Online e Livre"
          : "Offline";

      const line1 = document.createElement("div");
      if (c.isOnline && c.isSignalStale) {
        line1.className = "font-bold text-amber-700";
      }
      line1.textContent = `Status: ${statusText}`;
      const line2 = document.createElement("div");
      line2.textContent = `Velocidade: ${speedText} · GPS ${formatPingAgo(c.lastPingSecondsAgo)}`;
      meta.appendChild(line1);
      meta.appendChild(line2);
      root.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "flex flex-col gap-1.5 pt-1";

      const courierKey = String(c.courierUserId || c.id);
      const isFollowing = followingCourierId === courierKey;
      const followBtn = document.createElement("button");
      followBtn.type = "button";
      followBtn.className = isFollowing
        ? "w-full px-3 py-2 bg-gray-900 text-white rounded-lg font-black text-[11px] uppercase cursor-pointer"
        : "w-full px-3 py-2 bg-blue-600 text-white rounded-lg font-black text-[11px] uppercase cursor-pointer";
      followBtn.textContent = isFollowing ? "Seguindo no mapa ✓" : "Seguir no mapa";
      followBtn.addEventListener("click", () => {
        if (followingCourierIdRef.current === courierKey) {
          setFollowingCourierId(null);
          return;
        }
        setFocusedCourierId(courierKey);
        setFollowingCourierId(courierKey);
        const marker = courierMarkersMapRef.current.get(courierKey);
        const map = mapInstanceRef.current;
        if (map && marker) {
          const pos = marker.getLatLng();
          lastFollowPanAtRef.current = Date.now();
          map.panTo([pos.lat, pos.lng], { animate: true, duration: 0.5 });
        } else if (map && c.lat !== null && c.lng !== null) {
          lastFollowPanAtRef.current = Date.now();
          map.panTo([Number(c.lat), Number(c.lng)], { animate: true, duration: 0.5 });
        }
      });
      actions.appendChild(followBtn);

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className =
        "w-full px-3 py-2 bg-emerald-600 text-white rounded-lg font-black text-[11px] uppercase cursor-pointer";
      selectBtn.textContent = "Selecionar para despacho";
      selectBtn.addEventListener("click", () =>
        onSelectCourierForDispatch(c.supabaseUserId || c.id)
      );
      actions.appendChild(selectBtn);

      const waHref = formatWaHref(c.phone);
      if (waHref) {
        const waLink = document.createElement("a");
        waLink.href = waHref;
        waLink.target = "_blank";
        waLink.rel = "noreferrer";
        waLink.className =
          "w-full px-3 py-2 bg-green-600 text-white rounded-lg font-black text-[11px] uppercase text-center block";
        waLink.textContent = "Chamar no WhatsApp";
        actions.appendChild(waLink);
      }

      root.appendChild(actions);
      return root;
    },
    [followingCourierId, onSelectCourierForDispatch]
  );

  // Atualiza camada de Filiais
  useEffect(() => {
    const layer = branchesLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!showBranches) return;

    branches.forEach((b) => {
      if (b.lat === null || b.lng === null) return;
      const color = b.primaryColor || "#059669";
      const badgeHtml =
        b.readyCount > 0
          ? `<span style="position:absolute;top:-7px;right:-8px;background:#ef4444;color:#fff;font-size:10px;font-weight:900;min-width:18px;height:18px;border-radius:9999px;display:flex;align-items:center;justify-content:center;padding:0 4px;border:2px solid #fff;box-shadow:0 2px 4px rgba(0,0,0,0.25);">${b.readyCount}</span>`
          : "";

      const icon = L.divIcon({
        className: "",
        iconSize: [38, 38],
        iconAnchor: [19, 19],
        html: `<div style="position:relative;width:36px;height:36px;border-radius:12px;background:${escapeHtml(
          color
        )};color:#fff;border:2px solid #fff;box-shadow:0 4px 10px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:900;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6v12"/><path d="M6 12h12"/></svg>
          ${badgeHtml}
        </div>`,
      });

      const marker = L.marker([b.lat, b.lng], { icon });
      marker.bindTooltip(`${escapeHtml(b.name)}`, { direction: "top", offset: [0, -18] });
      marker.bindPopup(buildBranchPopupNode(b));
      marker.addTo(layer);
    });
  }, [branches, showBranches, buildBranchPopupNode]);

  // Atualiza camada de Pedidos
  useEffect(() => {
    const layer = ordersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!showOrders) return;

    const selectedSet = new Set(selectedOrderIds);

    orders.forEach((o) => {
      if (o.lat === null || o.lng === null) return;
      const isSelected = selectedSet.has(o.id);
      const isBreached = o.slaStatus === "BREACHED";
      const color = isBreached ? "#dc2626" : o.branchColor || "#059669";
      const ring = isSelected
        ? "0 0 0 4px rgba(16,185,129,0.45)"
        : isBreached
        ? "0 0 0 4px rgba(220,38,38,0.35)"
        : "0 2px 6px rgba(0,0,0,0.25)";

      const icon = L.divIcon({
        className: "",
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        html: `<div style="width:22px;height:22px;border-radius:9999px;background:${escapeHtml(
          color
        )};border:2px solid #fff;box-shadow:${ring};display:flex;align-items:center;justify-content:center;color:#fff;font-size:10px;font-weight:900;" class="${
          isBreached ? "animate-pulse" : ""
        }">${o.hubStage === "in_route" ? "→" : "P"}</div>`,
      });

      const marker = L.marker([o.lat, o.lng], { icon });
      marker.bindPopup(buildOrderPopupNode(o, isSelected));
      marker.addTo(layer);
    });
  }, [orders, showOrders, selectedOrderIds, buildOrderPopupNode]);

  // Atualiza / move suavemente (60fps) os pinos dos Motoboys in-place sem recriar marcadores
  useEffect(() => {
    const layer = couriersLayerRef.current;
    if (!layer) return;

    if (!showCouriers) {
      cancelAllCourierAnimations();
      layer.clearLayers();
      courierMarkersMapRef.current.clear();
      courierMarkerMetaRef.current.clear();
      courierLastTargetRef.current.clear();
      courierKeyAliasRef.current.clear();
      return;
    }

    const activeIds = new Set<string>();
    const nowMs = Date.now();

    couriers.forEach((c) => {
      const latNum = c.lat !== null && c.lat !== undefined ? Number(c.lat) : NaN;
      const lngNum = c.lng !== null && c.lng !== undefined ? Number(c.lng) : NaN;
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return;

      const key = String(c.courierUserId || c.id);
      activeIds.add(key);
      courierKeyAliasRef.current.set(key, key);
      if (c.id) courierKeyAliasRef.current.set(String(c.id), key);
      if (c.supabaseUserId) courierKeyAliasRef.current.set(String(c.supabaseUserId), key);

      const bgColor = !c.isOnline
        ? "#64748b"
        : c.isSignalStale
        ? "#d97706"
        : c.availabilityStatus === "IN_ROUTE"
        ? "#f97316"
        : c.availabilityStatus === "PLANNED_ROUTE"
        ? "#2563eb"
        : "#10b981";

      const badgeText =
        c.activeStopsTotal > 0 &&
        (c.availabilityStatus === "IN_ROUTE" || c.availabilityStatus === "PLANNED_ROUTE")
          ? `${c.activeStopsRemaining}/${c.activeStopsTotal}`
          : "";

      const isFollowing = followingCourierId === key;
      const headingVal =
        c.heading !== null && c.heading !== undefined && Number.isFinite(Number(c.heading))
          ? Number(c.heading)
          : null;
      const showHeadingArrow =
        c.isOnline &&
        !c.isSignalStale &&
        headingVal !== null &&
        ((Number(c.speedKmh) || 0) > 1 || (courierMovingUntilRef.current.get(key) || 0) > nowMs);

      const iconSignature = `${bgColor}|${badgeText}|${isFollowing ? "1" : "0"}`;

      const createCourierIcon = () => {
        const badgeHtml = badgeText
          ? `<span style="position:absolute;top:-8px;right:-10px;background:#111827;color:#fff;font-size:9px;font-weight:900;padding:1px 5px;border-radius:9999px;border:1.5px solid #fff;white-space:nowrap;">${escapeHtml(
              badgeText
            )}</span>`
          : "";
        const followRing = isFollowing
          ? "0 0 0 4px rgba(37,99,235,0.45), 0 4px 12px rgba(0,0,0,0.3)"
          : "0 4px 12px rgba(0,0,0,0.3)";

        return L.divIcon({
          className: "",
          iconSize: [46, 46],
          iconAnchor: [23, 23],
          html: `<div style="position:relative;width:46px;height:46px;display:flex;align-items:center;justify-content:center;">
            <div data-heading-ring="1" style="position:absolute;inset:0;transform:rotate(${
              headingVal ?? 0
            }deg);opacity:${
            showHeadingArrow ? 1 : 0
          };transition:transform 350ms ease-out, opacity 250ms ease;pointer-events:none;">
              <div style="position:absolute;top:-2px;left:50%;transform:translateX(-50%);width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid #111827;filter:drop-shadow(0 0 1px #ffffff);"></div>
            </div>
            <div style="position:relative;width:36px;height:36px;border-radius:9999px;background:${bgColor};color:#fff;border:2.5px solid #fff;box-shadow:${followRing};display:flex;align-items:center;justify-content:center;">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/></svg>
              ${badgeHtml}
            </div>
          </div>`,
        });
      };

      const existingMarker = courierMarkersMapRef.current.get(key);
      if (existingMarker) {
        animateCourierMarker(key, existingMarker, latNum, lngNum);
        if (courierMarkerMetaRef.current.get(key) !== iconSignature) {
          existingMarker.setIcon(createCourierIcon());
          courierMarkerMetaRef.current.set(key, iconSignature);
        }
        updateMarkerHeadingInPlace(existingMarker, headingVal, showHeadingArrow);

        const wasPopupOpen = existingMarker.isPopupOpen();
        existingMarker.setPopupContent(buildCourierPopupNode(c));
        if (wasPopupOpen && !existingMarker.isPopupOpen()) {
          existingMarker.openPopup();
        }
      } else {
        const marker = L.marker([latNum, lngNum], { icon: createCourierIcon(), zIndexOffset: 500 });
        marker.bindTooltip(`${escapeHtml(c.name)}`, { direction: "top", offset: [0, -22] });
        marker.bindPopup(buildCourierPopupNode(c));
        marker.on("click", () => {
          setFocusedCourierId(key);
        });
        marker.addTo(layer);
        courierMarkersMapRef.current.set(key, marker);
        courierMarkerMetaRef.current.set(key, iconSignature);
        courierLastTargetRef.current.set(key, { lat: latNum, lng: lngNum });
      }
    });

    for (const [key, marker] of courierMarkersMapRef.current.entries()) {
      if (!activeIds.has(key)) {
        cancelCourierAnimation(key);
        layer.removeLayer(marker);
        courierMarkersMapRef.current.delete(key);
        courierMarkerMetaRef.current.delete(key);
        courierLastTargetRef.current.delete(key);
        courierMovingUntilRef.current.delete(key);
      }
    }
  }, [
    couriers,
    showCouriers,
    followingCourierId,
    buildCourierPopupNode,
    animateCourierMarker,
    cancelCourierAnimation,
    cancelAllCourierAnimations,
  ]);

  // Linha tracejada da rota do motoboy selecionado atualizada in-place com o novo GPS
  useEffect(() => {
    const lineLayer = routeLineLayerRef.current;
    if (!lineLayer) return;

    const removePolyline = () => {
      if (activeRoutePolylineRef.current) {
        lineLayer.removeLayer(activeRoutePolylineRef.current);
        activeRoutePolylineRef.current = null;
      }
    };

    if (!focusedCourierId) {
      removePolyline();
      return;
    }

    const courier = couriers.find(
      (c) => String(c.courierUserId || c.id) === focusedCourierId || String(c.id) === focusedCourierId
    );
    const latNum = courier?.lat !== null && courier?.lat !== undefined ? Number(courier.lat) : NaN;
    const lngNum = courier?.lng !== null && courier?.lng !== undefined ? Number(courier.lng) : NaN;
    if (!courier || !Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
      removePolyline();
      return;
    }

    const stopPoints = (courier.pendingRouteStops || [])
      .filter((s) => s.lat !== null && s.lng !== null)
      .map((s) => [Number(s.lat), Number(s.lng)] as [number, number]);

    if (stopPoints.length === 0) {
      removePolyline();
      return;
    }

    const key = String(courier.courierUserId || courier.id);
    const visualMarker = courierMarkersMapRef.current.get(key);
    const visualOrigin: [number, number] = visualMarker
      ? [visualMarker.getLatLng().lat, visualMarker.getLatLng().lng]
      : [latNum, lngNum];

    const polyPoints: [number, number][] = [visualOrigin, ...stopPoints];
    const lineColor = courier.availabilityStatus === "IN_ROUTE" ? "#f97316" : "#2563eb";

    if (activeRoutePolylineRef.current) {
      activeRoutePolylineRef.current.setLatLngs(polyPoints);
      activeRoutePolylineRef.current.setStyle({ color: lineColor });
    } else {
      activeRoutePolylineRef.current = L.polyline(polyPoints, {
        color: lineColor,
        weight: 4,
        opacity: 0.85,
        dashArray: "8, 8",
      }).addTo(lineLayer);
    }
  }, [focusedCourierId, couriers]);

  const followingCourier = useMemo(
    () =>
      followingCourierId
        ? couriers.find((c) => String(c.courierUserId || c.id) === followingCourierId) || null
        : null,
    [couriers, followingCourierId]
  );

  const effectiveLastUpdatedAt = useMemo(() => {
    const candidates = [
      lastUpdatedAt || 0,
      sseLastEventAt || 0,
      liveMap?.serverTime ? Date.parse(liveMap.serverTime) || 0 : 0,
    ];
    const maxTs = Math.max(...candidates);
    return maxTs > 0 ? maxTs : null;
  }, [lastUpdatedAt, sseLastEventAt, liveMap?.serverTime]);

  const onlineCouriersWithoutGps = useMemo(
    () => couriers.filter((c) => c.isOnline && (c.lat === null || c.lng === null)),
    [couriers]
  );

  const offlineCouriers = useMemo(
    () => couriers.filter((c) => !c.isOnline && (c.lat === null || c.lng === null)),
    [couriers]
  );

  return (
    <div className="bg-white rounded-3xl border border-gray-100 overflow-hidden shadow-xs">
      {/* Top Toolbar */}
      <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowBranches((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors border ${
              showBranches
                ? "bg-gray-900 text-white border-gray-900"
                : "bg-white text-gray-600 border-gray-200"
            }`}
          >
            <Building2 size={13} /> Filiais ({branches.length})
          </button>
          <button
            type="button"
            onClick={() => setShowCouriers((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors border ${
              showCouriers
                ? "bg-emerald-600 text-white border-emerald-600"
                : "bg-white text-gray-600 border-gray-200"
            }`}
          >
            <Bike size={13} /> Motoboys ({couriers.filter((c) => c.lat !== null && c.lng !== null).length})
          </button>
          <button
            type="button"
            onClick={() => setShowOrders((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors border ${
              showOrders
                ? "bg-blue-600 text-white border-blue-600"
                : "bg-white text-gray-600 border-gray-200"
            }`}
          >
            <Package size={13} /> Pedidos ({orders.filter((o) => o.lat !== null && o.lng !== null).length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fitNetworkBounds}
            className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors"
          >
            <Crosshair size={13} /> Centralizar Rede
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Atualizar
          </button>
        </div>
      </div>

      {/* Aviso de filial sem coordenadas e resultado da busca */}
      {(missingBranchCoords.length > 0 || geocodeBannerFeedback) && (
        <div
          className={`px-4 py-2.5 border-b space-y-2 text-xs ${
            geocodeBannerFeedback?.type === "success" && missingBranchCoords.length === 0
              ? "bg-emerald-50 border-emerald-200"
              : geocodeBannerFeedback?.type === "error"
              ? "bg-red-50 border-red-200"
              : "bg-amber-50 border-amber-200"
          }`}
        >
          {missingBranchCoords.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-900 font-bold">
                <MapPin size={15} className="text-amber-600 shrink-0" />
                <span>
                  {missingBranchCoords.length} filial(is) ainda sem latitude/longitude para aparecer no mapa:{" "}
                  {missingBranchCoords.map((b) => b.name).join(", ")}.
                </span>
              </div>
              <button
                type="button"
                disabled={geocodingBranches || localGeocoding}
                onClick={() => void handleGeocodeBannerClick()}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-black text-[11px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {geocodingBranches || localGeocoding ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <MapPin size={12} />
                )}
                {geocodingBranches || localGeocoding
                  ? "Buscando coordenadas..."
                  : "Buscar coordenadas pelo endereço da loja"}
              </button>
            </div>
          )}

          {geocodeBannerFeedback && (
            <div
              className={`flex items-start justify-between gap-2 font-bold ${
                geocodeBannerFeedback.type === "success"
                  ? "text-emerald-800"
                  : geocodeBannerFeedback.type === "error"
                  ? "text-red-700"
                  : geocodeBannerFeedback.type === "warning"
                  ? "text-amber-900"
                  : "text-amber-800"
              }`}
            >
              <div className="flex items-start gap-1.5">
                {geocodeBannerFeedback.type === "success" ? (
                  <CheckCircle2 size={14} className="text-emerald-600 shrink-0 mt-0.5" />
                ) : geocodeBannerFeedback.type === "info" ? (
                  <Loader2 size={14} className="animate-spin text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                )}
                <span>{geocodeBannerFeedback.message}</span>
              </div>
              {geocodeBannerFeedback.type !== "info" && (
                <button
                  type="button"
                  onClick={() => setGeocodeBannerFeedback(null)}
                  className="p-0.5 rounded hover:bg-black/5 shrink-0 cursor-pointer"
                  aria-label="Fechar aviso"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Canvas do Mapa */}
      <div className="relative h-[540px] w-full bg-slate-100">
        <div ref={mapContainerRef} className="h-full w-full z-0" />

        {/* Indicador discreto quando seguindo motoboy no mapa */}
        {followingCourier && (
          <div className="absolute top-3 left-14 z-[500] inline-flex items-center gap-2 bg-gray-900/95 text-white border border-gray-700 rounded-xl px-3 py-1.5 shadow-md text-[11px] font-black">
            <Navigation size={12} className="text-emerald-400 shrink-0" />
            <span>Seguindo: {followingCourier.name}</span>
            <button
              type="button"
              onClick={() => setFollowingCourierId(null)}
              className="p-0.5 rounded hover:bg-white/15 cursor-pointer"
              aria-label="Parar de seguir motoboy"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* Seletor discreto Ruas / Satélite (sem API key) */}
        <div className="absolute top-3 right-3 z-[500] inline-flex items-center gap-1 bg-white/95 backdrop-blur-xs border border-gray-200 rounded-xl p-1 shadow-md">
          <Layers size={13} className="text-gray-400 ml-1.5 mr-0.5 shrink-0" />
          <button
            type="button"
            onClick={() => setMapLayerMode("streets")}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer ${
              mapLayerMode === "streets"
                ? "bg-gray-900 text-white"
                : "text-gray-600 hover:bg-gray-100"
            }`}
          >
            Ruas
          </button>
          <button
            type="button"
            onClick={() => setMapLayerMode("satellite")}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer ${
              mapLayerMode === "satellite"
                ? "bg-gray-900 text-white"
                : "text-gray-600 hover:bg-gray-100"
            }`}
          >
            Satélite
          </button>
        </div>

        {loading && !liveMap && (
          <div className="absolute inset-0 bg-white/75 backdrop-blur-xs flex items-center justify-center z-[600] text-sm font-bold text-gray-600">
            <Loader2 className="animate-spin mr-2" size={18} /> Carregando mapa da rede...
          </div>
        )}
      </div>

      {/* Legenda discreta e motoboys sem GPS */}
      <div className="px-4 py-3 bg-gray-50 border-t border-gray-100 flex flex-wrap items-center justify-between gap-3 text-[11px] font-bold text-gray-600">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-emerald-500 inline-block" /> Livre
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-orange-500 inline-block" /> Em Rota
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-blue-600 inline-block" /> Rota Planejada
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-amber-600 inline-block" /> Online (app minimizado / &gt;3 min)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-slate-500 inline-block" /> Offline
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-red-600 inline-block" /> SLA estourado
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {effectiveLastUpdatedAt && (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-black tabular-nums">
              🟢 Ao vivo • atualizado às{" "}
              {new Date(effectiveLastUpdatedAt).toLocaleTimeString("pt-BR", { hour12: false })}
            </span>
          )}

          {(onlineCouriersWithoutGps.length > 0 || offlineCouriers.length > 0) && (
            <div className="flex flex-wrap items-center gap-3 text-gray-500">
              {onlineCouriersWithoutGps.length > 0 && (
                <span className="text-emerald-700 font-bold">
                  Online (sem GPS): {onlineCouriersWithoutGps.map((c) => c.name).join(", ")}
                </span>
              )}
              {offlineCouriers.length > 0 && (
                <span>
                  Offline / Sem sinal: {offlineCouriers.map((c) => c.name).join(", ")}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../services/supabase";

export type CourierGpsStatus =
  | "idle"
  | "starting"
  | "active"
  | "denied"
  | "unavailable"
  | "error";

export interface CourierGpsCoords {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number | null;
  heading: number | null;
}

interface UseCourierGpsOptions {
  enabled: boolean;
  tenantId: string;
  accessToken?: string;
  hasActiveInProgressRoute: boolean;
}

const MIN_PING_INTERVAL_MS = 15000;
const HEARTBEAT_INTERVAL_MS = 45000;
const MIN_DISPLACEMENT_METERS = 40;
const TOKEN_EXPIRY_BUFFER_MS = 60000;

let refreshInFlightPromise: Promise<string | null> | null = null;

function syncFfSessionStorage(accessToken?: string | null, refreshToken?: string | null) {
  if (!accessToken || typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem("ff_session");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.type === "GUEST") return;
    const updated = {
      ...parsed,
      access_token: accessToken,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    };
    window.localStorage.setItem("ff_session", JSON.stringify(updated));
  } catch {
    // Ignore storage sync errors
  }
}

export async function refreshDeliveryHubTokenOnce(): Promise<string | null> {
  if (refreshInFlightPromise) {
    return refreshInFlightPromise;
  }

  refreshInFlightPromise = (async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session?.access_token) {
        syncFfSessionStorage(data.session.access_token, data.session.refresh_token);
        return data.session.access_token;
      }
    } catch {
      // Ignore refresh failure
    }
    return null;
  })();

  try {
    return await refreshInFlightPromise;
  } finally {
    refreshInFlightPromise = null;
  }
}

export async function getFreshDeliveryHubToken(fallbackToken?: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getSession();
    const currentSession = !error ? data?.session : null;
    if (currentSession?.access_token) {
      const expiresAtMs = currentSession.expires_at ? currentSession.expires_at * 1000 : 0;
      const isExpiringSoon = expiresAtMs > 0 && expiresAtMs - Date.now() < TOKEN_EXPIRY_BUFFER_MS;
      if (!isExpiringSoon) {
        return currentSession.access_token;
      }
      const refreshed = await refreshDeliveryHubTokenOnce();
      if (refreshed) return refreshed;
      return currentSession.access_token;
    }

    const refreshed = await refreshDeliveryHubTokenOnce();
    if (refreshed) return refreshed;
  } catch {
    // Fallback below
  }
  return fallbackToken || null;
}

export async function deliveryHubFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: { tenantId: string; fallbackToken?: string }
): Promise<Response> {
  const token = await getFreshDeliveryHubToken(options.fallbackToken);
  const buildHeaders = (bearerToken: string | null): Record<string, string> => ({
    "Content-Type": "application/json",
    ...(init?.headers ? (init.headers as Record<string, string>) : {}),
    "x-tenant-id": options.tenantId,
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
  });

  let res = await fetch(input, {
    ...init,
    headers: buildHeaders(token),
  });

  if (res.status === 401) {
    const refreshedToken = await refreshDeliveryHubTokenOnce();
    if (refreshedToken && refreshedToken !== token) {
      res = await fetch(input, {
        ...init,
        headers: buildHeaders(refreshedToken),
      });
    }
  }

  return res;
}

export async function forceDeliveryHubRelogin(): Promise<void> {
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore signOut error
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem("ff_session");
      window.localStorage.removeItem("ff_tenant");
      window.localStorage.removeItem("ff_admin_tab");
      window.localStorage.removeItem("ff_view");
      window.sessionStorage.clear();
    } catch {
      // Ignore storage errors
    }
    window.location.href = "/login";
  }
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

async function readBatteryLevelSafe(): Promise<number | null> {
  try {
    const nav: any = navigator;
    if (typeof nav?.getBattery === "function") {
      const battery = await nav.getBattery();
      if (battery && typeof battery.level === "number" && Number.isFinite(battery.level)) {
        return Math.max(0, Math.min(100, Math.round(battery.level * 100)));
      }
    }
  } catch {
    // Browser does not expose Battery Status API
  }
  return null;
}

export function useCourierGps({
  enabled,
  tenantId,
  accessToken,
  hasActiveInProgressRoute,
}: UseCourierGpsOptions) {
  const [isOnline, setIsOnline] = useState<boolean>(false);
  const [gpsStatus, setGpsStatus] = useState<CourierGpsStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [coords, setCoords] = useState<CourierGpsCoords | null>(null);
  const [lastPingAt, setLastPingAt] = useState<number | null>(null);
  const [secondsSinceLastPing, setSecondsSinceLastPing] = useState<number | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);

  const watchIdRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);
  const isOnlineRef = useRef<boolean>(false);
  const coordsRef = useRef<CourierGpsCoords | null>(null);
  const lastSentAtRef = useRef<number>(0);
  const lastSentCoordsRef = useRef<{ lat: number; lng: number } | null>(null);

  const enabledRef = useRef<boolean>(enabled);
  const tenantIdRef = useRef<string>(tenantId);
  const accessTokenRef = useRef<string | undefined>(accessToken);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    tenantIdRef.current = tenantId;
  }, [tenantId]);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    isOnlineRef.current = isOnline;
  }, [isOnline]);

  useEffect(() => {
    coordsRef.current = coords;
  }, [coords]);

  // Atualiza contador relativo "há Xs" a cada 2 segundos apenas enquanto online
  useEffect(() => {
    if (!enabled || !isOnline || !lastPingAt) {
      setSecondsSinceLastPing(null);
      return;
    }
    const updateElapsed = () => {
      setSecondsSinceLastPing(Math.max(0, Math.round((Date.now() - lastPingAt) / 1000)));
    };
    updateElapsed();
    const timer = setInterval(updateElapsed, 2000);
    return () => clearInterval(timer);
  }, [enabled, isOnline, lastPingAt]);

  const postLocation = useCallback(
    async (
      onlineState: boolean,
      posCoords: CourierGpsCoords | null,
      options?: { keepalive?: boolean }
    ): Promise<boolean> => {
      if (!enabledRef.current || !tenantIdRef.current) return false;
      try {
        const batteryLevel = onlineState && !options?.keepalive ? await readBatteryLevelSafe() : null;
        const payload: Record<string, any> = {
          isOnline: onlineState,
          ...(posCoords
            ? {
                lat: posCoords.lat,
                lng: posCoords.lng,
                accuracyMeters: posCoords.accuracyMeters,
                speedKmh: posCoords.speedKmh,
                heading: posCoords.heading,
              }
            : {}),
          ...(batteryLevel !== null ? { batteryLevel } : {}),
        };

        let res: Response;
        if (options?.keepalive) {
          const syncToken = accessTokenRef.current;
          if (!syncToken) return false;
          res = await fetch("/api/v1/delivery-hub/courier/location", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-tenant-id": tenantIdRef.current,
              Authorization: `Bearer ${syncToken}`,
            },
            body: JSON.stringify(payload),
            keepalive: true,
          });
        } else {
          res = await deliveryHubFetch(
            "/api/v1/delivery-hub/courier/location",
            {
              method: "POST",
              body: JSON.stringify(payload),
            },
            {
              tenantId: tenantIdRef.current,
              fallbackToken: accessTokenRef.current,
            }
          );
        }

        if (res.ok) {
          const now = Date.now();
          lastSentAtRef.current = now;
          if (posCoords) {
            lastSentCoordsRef.current = { lat: posCoords.lat, lng: posCoords.lng };
          }
          setLastPingAt(now);
          setSyncErrorMessage(null);
          setAuthExpired(false);
          return true;
        }

        if (onlineState && !options?.keepalive) {
          if (res.status === 401) {
            setAuthExpired(true);
            setSyncErrorMessage(
              "⚠️ GPS local ativo, mas sua sessão expirou ao sincronizar com a farmácia."
            );
          } else {
            setSyncErrorMessage(
              "⚠️ GPS local ativo, mas falha ao sincronizar com a farmácia (tentando reconectar...)"
            );
          }
        }
        return false;
      } catch {
        if (onlineState && !options?.keepalive) {
          setSyncErrorMessage(
            "⚠️ GPS local ativo, mas falha ao sincronizar com a farmácia (tentando reconectar...)"
          );
        }
        return false;
      }
    },
    []
  );

  // Heartbeat automático para manter sinal < 5 minutos mesmo com motoboy aguardando parado na loja
  useEffect(() => {
    if (!enabled || !isOnline) return;
    const timer = setInterval(() => {
      if (!isOnlineRef.current) return;
      if (Date.now() - lastSentAtRef.current >= HEARTBEAT_INTERVAL_MS) {
        void postLocation(true, coordsRef.current);
      }
    }, HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [enabled, isOnline, postLocation]);

  const releaseWakeLock = useCallback(async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    } catch {
      wakeLockRef.current = null;
    } finally {
      setWakeLockActive(false);
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (!enabled || !isOnlineRef.current || !hasActiveInProgressRoute) return;
    try {
      const nav: any = navigator;
      if (nav?.wakeLock?.request && !wakeLockRef.current) {
        const sentinel = await nav.wakeLock.request("screen");
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.addEventListener?.("release", () => {
          wakeLockRef.current = null;
          setWakeLockActive(false);
        });
      }
    } catch {
      setWakeLockActive(false);
    }
  }, [enabled, hasActiveInProgressRoute]);

  useEffect(() => {
    if (!enabled) return;
    if (isOnline && hasActiveInProgressRoute) {
      void acquireWakeLock();
    } else {
      void releaseWakeLock();
    }
  }, [enabled, isOnline, hasActiveInProgressRoute, acquireWakeLock, releaseWakeLock]);

  useEffect(() => {
    if (!enabled) return;
    const onVisChange = () => {
      if (document.visibilityState === "visible" && isOnlineRef.current && hasActiveInProgressRoute) {
        void acquireWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisChange);
    return () => document.removeEventListener("visibilitychange", onVisChange);
  }, [enabled, hasActiveInProgressRoute, acquireWakeLock]);

  const stopWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const startWatch = useCallback(() => {
    if (!enabledRef.current) return;
    stopWatch();
    setErrorMessage(null);

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("unavailable");
      setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
      void postLocation(true, null);
      return;
    }

    setGpsStatus("starting");
    // Registra presença ONLINE imediata enquanto o GPS adquire a primeira coordenada
    void postLocation(true, coordsRef.current);

    const handlePosition = (pos: GeolocationPosition, forceImmediate = false) => {
      const lat = Number(pos.coords.latitude);
      const lng = Number(pos.coords.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;

      const nextCoords: CourierGpsCoords = {
        lat,
        lng,
        accuracyMeters: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
        speedKmh:
          pos.coords.speed !== null && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
            ? Number((pos.coords.speed * 3.6).toFixed(1))
            : null,
        heading:
          pos.coords.heading !== null && Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0
            ? Number(pos.coords.heading.toFixed(1))
            : null,
      };

      coordsRef.current = nextCoords;
      setCoords(nextCoords);
      setGpsStatus("active");
      setErrorMessage(null);

      const now = Date.now();
      const elapsed = now - lastSentAtRef.current;
      const movedMeters = lastSentCoordsRef.current
        ? haversineMeters(
            lastSentCoordsRef.current.lat,
            lastSentCoordsRef.current.lng,
            nextCoords.lat,
            nextCoords.lng
          )
        : Infinity;

      if (
        forceImmediate ||
        lastSentAtRef.current === 0 ||
        elapsed >= MIN_PING_INTERVAL_MS ||
        movedMeters > MIN_DISPLACEMENT_METERS
      ) {
        void postLocation(true, nextCoords);
      }
    };

    const handleGeoError = (err: GeolocationPositionError) => {
      if (err.code === err.PERMISSION_DENIED) {
        setGpsStatus("denied");
        setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
      } else {
        setGpsStatus("error");
        setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
      }
      if (lastSentAtRef.current === 0) {
        void postLocation(true, coordsRef.current);
      }
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => handlePosition(pos, true),
      () => {},
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 12000 }
    );

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => handlePosition(pos, false),
      handleGeoError,
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );
  }, [postLocation, stopWatch]);

  const goOnline = useCallback(() => {
    if (!enabledRef.current) return;
    isOnlineRef.current = true;
    setIsOnline(true);
    setSyncErrorMessage(null);
    lastSentAtRef.current = 0;
    startWatch();
  }, [startWatch]);

  const goOffline = useCallback(async () => {
    isOnlineRef.current = false;
    setIsOnline(false);
    setGpsStatus("idle");
    setErrorMessage(null);
    setSyncErrorMessage(null);
    stopWatch();
    await releaseWakeLock();
    await postLocation(false, coordsRef.current);
  }, [postLocation, releaseWakeLock, stopWatch]);

  const toggleOnline = useCallback(() => {
    if (isOnlineRef.current) {
      void goOffline();
    } else {
      goOnline();
    }
  }, [goOffline, goOnline]);

  const retryGps = useCallback(() => {
    if (!enabledRef.current) return;
    if (!isOnlineRef.current) {
      goOnline();
      return;
    }
    lastSentAtRef.current = 0;
    startWatch();
  }, [goOnline, startWatch]);

  const pingOnCriticalAction = useCallback(
    async (forceActivateOnline = false) => {
      if (!enabledRef.current) return;
      if (forceActivateOnline && !isOnlineRef.current) {
        isOnlineRef.current = true;
        setIsOnline(true);
        lastSentAtRef.current = 0;
        startWatch();
      }
      if (isOnlineRef.current || forceActivateOnline) {
        await postLocation(true, coordsRef.current);
      }
    },
    [postLocation, startWatch]
  );

  // Encerramento limpo apenas ao desmontar de verdade ou desativar o módulo
  useEffect(() => {
    if (!enabled) return;
    const handlePageHide = () => {
      if (isOnlineRef.current) {
        void postLocation(false, coordsRef.current, { keepalive: true });
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      stopWatch();
      void releaseWakeLock();
      if (isOnlineRef.current) {
        void postLocation(false, coordsRef.current, { keepalive: true });
      }
    };
  }, [enabled, postLocation, releaseWakeLock, stopWatch]);

  return {
    isOnline,
    gpsStatus,
    errorMessage,
    syncErrorMessage,
    authExpired,
    coords,
    lastPingAt,
    secondsSinceLastPing,
    wakeLockActive,
    goOnline,
    goOffline,
    toggleOnline,
    retryGps,
    pingOnCriticalAction,
  };
}


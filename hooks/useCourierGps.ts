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

const MOVING_PING_INTERVAL_MS = 2500;
const STATIONARY_PING_INTERVAL_MS = 15000;
const HEARTBEAT_INTERVAL_MS = 15000;
const MOBILE_GPS_POLL_INTERVAL_MS = 15000;
const MIN_MOVING_DISPLACEMENT_METERS = 5;
const MOVING_SPEED_MS_THRESHOLD = 1; // 1 m/s (~3.6 km/h)
const MAX_ACCEPTABLE_ACCURACY_METERS = 80;
const RECENT_VALID_FIX_WINDOW_MS = 120000;
const TOKEN_EXPIRY_BUFFER_MS = 60000;
export const COURIER_GPS_ACTIVE_STORAGE_KEY = "ff_courier_gps_active";

interface NativeBackgroundLocation {
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  speed?: number | null;
  bearing?: number | null;
  altitude?: number | null;
  time?: number | null;
}

interface NativeBackgroundGeoError {
  code?: string;
  message?: string;
}

interface NativeBackgroundGeolocationPlugin {
  addWatcher: (
    options: {
      backgroundTitle?: string;
      backgroundMessage?: string;
      requestPermissions?: boolean;
      stale?: boolean;
      distanceFilter?: number;
    },
    callback: (
      location?: NativeBackgroundLocation,
      error?: NativeBackgroundGeoError
    ) => void
  ) => Promise<string>;
  removeWatcher: (options: { id: string }) => Promise<void>;
  openSettings?: () => Promise<void>;
}

let activeNativeWatcherId: string | null = null;
let nativeWatcherStartPromise: Promise<string | null> | null = null;
let activeNativeLocationHandler:
  | ((location?: NativeBackgroundLocation, error?: NativeBackgroundGeoError) => void)
  | null = null;

export function isNativeCourierAppRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as any)?.Capacitor;
  return Boolean(cap?.isNativePlatform?.() && cap?.Plugins?.BackgroundGeolocation);
}

function getNativeBackgroundGeolocationPlugin(): NativeBackgroundGeolocationPlugin | null {
  if (typeof window === "undefined") return null;
  const cap = (window as any)?.Capacitor;
  const isNativeCourierApp = Boolean(
    cap?.isNativePlatform?.() && cap?.Plugins?.BackgroundGeolocation
  );
  return isNativeCourierApp
    ? (cap.Plugins.BackgroundGeolocation as NativeBackgroundGeolocationPlugin)
    : null;
}

async function removeActiveNativeBackgroundWatcher(): Promise<void> {
  const plugin = getNativeBackgroundGeolocationPlugin();
  const watcherId = activeNativeWatcherId;
  activeNativeWatcherId = null;
  activeNativeLocationHandler = null;
  if (!plugin || !watcherId) return;
  try {
    await plugin.removeWatcher({ id: watcherId });
  } catch {
    // Ignore native plugin cleanup error
  }
}

function readPersistedGpsActive(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(COURIER_GPS_ACTIVE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writePersistedGpsActive(active: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (active) {
      window.localStorage.setItem(COURIER_GPS_ACTIVE_STORAGE_KEY, "true");
    } else {
      window.localStorage.removeItem(COURIER_GPS_ACTIVE_STORAGE_KEY);
    }
  } catch {
    // Ignore localStorage quota/privacy errors
  }
}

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

export async function forceDeliveryHubRelogin(options?: {
  tenantId?: string;
  fallbackToken?: string;
}): Promise<void> {
  writePersistedGpsActive(false);
  await removeActiveNativeBackgroundWatcher();
  if (options?.tenantId) {
    try {
      await deliveryHubFetch(
        "/api/v1/delivery-hub/courier/location",
        {
          method: "POST",
          body: JSON.stringify({ isOnline: false }),
          keepalive: true,
        },
        {
          tenantId: options.tenantId,
          fallbackToken: options.fallbackToken,
        }
      );
    } catch {
      // Ignore network error during logout cleanup
    }
  }
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore signOut error
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(COURIER_GPS_ACTIVE_STORAGE_KEY);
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

function calculateBearingDegrees(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const theta = Math.atan2(y, x);
  const degrees = ((theta * 180) / Math.PI + 360) % 360;
  return Number(degrees.toFixed(1));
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
  hasActiveInProgressRoute: _hasActiveInProgressRoute,
}: UseCourierGpsOptions) {
  const [isOnline, setIsOnline] = useState<boolean>(() => readPersistedGpsActive());
  const [gpsStatus, setGpsStatus] = useState<CourierGpsStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [coords, setCoords] = useState<CourierGpsCoords | null>(null);
  const [lastPingAt, setLastPingAt] = useState<number | null>(null);
  const [secondsSinceLastPing, setSecondsSinceLastPing] = useState<number | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const [isNativeBackgroundGps, setIsNativeBackgroundGps] = useState<boolean>(() =>
    isNativeCourierAppRuntime()
  );

  const watchIdRef = useRef<number | null>(null);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLockRef = useRef<any>(null);
  const isOnlineRef = useRef<boolean>(readPersistedGpsActive());
  const coordsRef = useRef<CourierGpsCoords | null>(null);
  const lastValidFixAtRef = useRef<number>(0);
  const lastSentAtRef = useRef<number>(0);
  const lastSentCoordsRef = useRef<{ lat: number; lng: number } | null>(null);

  const enabledRef = useRef<boolean>(enabled);
  const tenantIdRef = useRef<string>(tenantId);
  const accessTokenRef = useRef<string | undefined>(accessToken);

  useEffect(() => {
    setIsNativeBackgroundGps(isNativeCourierAppRuntime());
  }, []);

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

  // Heartbeat automático para manter sinal ativo mesmo com motoboy aguardando parado na loja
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

  // Mantém o Screen Wake Lock ativo durante todo o período em que isOnline === true
  const acquireWakeLock = useCallback(async () => {
    if (!enabledRef.current || !isOnlineRef.current) return;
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
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (isOnline) {
      void acquireWakeLock();
    } else {
      void releaseWakeLock();
    }
  }, [enabled, isOnline, acquireWakeLock, releaseWakeLock]);

  const stopWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (pollIntervalRef.current !== null) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }, []);

  const processGpsReading = useCallback(
    (
      rawLat: number,
      rawLng: number,
      rawAccuracy: number | null,
      rawSpeedMs: number | null,
      rawHeadingDeg: number | null,
      forceImmediate = false
    ) => {
      const lat = Number(rawLat);
      const lng = Number(rawLng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;

      const now = Date.now();
      const validAccuracy =
        rawAccuracy !== null && rawAccuracy !== undefined && Number.isFinite(rawAccuracy)
          ? rawAccuracy
          : null;
      const accuracyMeters = validAccuracy !== null ? Math.round(validAccuracy) : null;

      // Filtro anti-pulo: se já existe posição válida recente, descarta leituras ruidosas (> 80m)
      const prevCoords = coordsRef.current;
      const hasRecentValidPosition =
        prevCoords !== null &&
        lastValidFixAtRef.current > 0 &&
        now - lastValidFixAtRef.current <= RECENT_VALID_FIX_WINDOW_MS;
      if (
        hasRecentValidPosition &&
        validAccuracy !== null &&
        validAccuracy > MAX_ACCEPTABLE_ACCURACY_METERS
      ) {
        return;
      }

      const validSpeedMs =
        rawSpeedMs !== null &&
        rawSpeedMs !== undefined &&
        Number.isFinite(rawSpeedMs) &&
        rawSpeedMs >= 0
          ? rawSpeedMs
          : null;
      const speedKmh = validSpeedMs !== null ? Number((validSpeedMs * 3.6).toFixed(1)) : null;

      const movedFromPrevMeters = prevCoords
        ? haversineMeters(prevCoords.lat, prevCoords.lng, lat, lng)
        : 0;

      // Garantia de heading (0–360°): usa heading/bearing do GPS ou calcula azimute entre ponto anterior e atual
      let heading: number | null =
        rawHeadingDeg !== null &&
        rawHeadingDeg !== undefined &&
        Number.isFinite(rawHeadingDeg) &&
        rawHeadingDeg >= 0 &&
        rawHeadingDeg <= 360
          ? Number(rawHeadingDeg.toFixed(1))
          : null;

      if (heading === null) {
        if (prevCoords && movedFromPrevMeters >= MIN_MOVING_DISPLACEMENT_METERS) {
          heading = calculateBearingDegrees(prevCoords.lat, prevCoords.lng, lat, lng);
        } else if (prevCoords && prevCoords.heading !== null) {
          heading = prevCoords.heading;
        }
      }

      const nextCoords: CourierGpsCoords = {
        lat,
        lng,
        accuracyMeters,
        speedKmh,
        heading,
      };

      coordsRef.current = nextCoords;
      lastValidFixAtRef.current = now;
      setCoords(nextCoords);
      setGpsStatus("active");
      setErrorMessage(null);

      const elapsed = now - lastSentAtRef.current;
      const movedFromLastSentMeters = lastSentCoordsRef.current
        ? haversineMeters(
            lastSentCoordsRef.current.lat,
            lastSentCoordsRef.current.lng,
            nextCoords.lat,
            nextCoords.lng
          )
        : Infinity;

      const isMoving =
        movedFromLastSentMeters >= MIN_MOVING_DISPLACEMENT_METERS ||
        (validSpeedMs !== null && validSpeedMs > MOVING_SPEED_MS_THRESHOLD);

      // Throttle adaptativo: 2.5s em movimento / 15s parado
      const requiredIntervalMs = isMoving
        ? MOVING_PING_INTERVAL_MS
        : STATIONARY_PING_INTERVAL_MS;

      if (forceImmediate || lastSentAtRef.current === 0 || elapsed >= requiredIntervalMs) {
        void postLocation(true, nextCoords);
      }
    },
    [postLocation]
  );

  const startWatch = useCallback(() => {
    if (!enabledRef.current) return;
    stopWatch();
    setErrorMessage(null);

    // Ponte nativa APK Android (@capacitor-community/background-geolocation via window.Capacitor)
    const nativeBgPlugin = getNativeBackgroundGeolocationPlugin();
    if (nativeBgPlugin) {
      setIsNativeBackgroundGps(true);
      setGpsStatus((prev) => (prev === "active" && coordsRef.current ? "active" : "starting"));
      // Registra presença ONLINE imediata enquanto o serviço nativo obtém o primeiro fix
      void postLocation(true, coordsRef.current);

      activeNativeLocationHandler = (location, err) => {
        if (!isOnlineRef.current || !enabledRef.current) return;
        if (err) {
          if (err.code === "NOT_AUTHORIZED") {
            setGpsStatus("denied");
            setErrorMessage(
              "Autorize a localização em 'Permitir o tempo todo' nas configurações do app para rastreamento com tela apagada."
            );
          } else {
            setGpsStatus("error");
            setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
          }
          if (lastSentAtRef.current === 0) {
            void postLocation(true, coordsRef.current);
          }
          return;
        }
        if (location && location.latitude !== undefined && location.longitude !== undefined) {
          processGpsReading(
            Number(location.latitude),
            Number(location.longitude),
            location.accuracy !== undefined && location.accuracy !== null
              ? Number(location.accuracy)
              : null,
            location.speed !== undefined && location.speed !== null ? Number(location.speed) : null,
            location.bearing !== undefined && location.bearing !== null
              ? Number(location.bearing)
              : null,
            false
          );
        }
      };

      if (!activeNativeWatcherId && !nativeWatcherStartPromise) {
        nativeWatcherStartPromise = nativeBgPlugin
          .addWatcher(
            {
              backgroundTitle: "FarmaFlow Entregas • Turno Online",
              backgroundMessage: "Compartilhando localização em tempo real para novas rotas.",
              requestPermissions: true,
              stale: false,
              distanceFilter: 5,
            },
            (location, err) => {
              activeNativeLocationHandler?.(location, err);
            }
          )
          .then((watcherId) => {
            if (!isOnlineRef.current) {
              void nativeBgPlugin.removeWatcher({ id: watcherId }).catch(() => {});
              return null;
            }
            activeNativeWatcherId = watcherId;
            return watcherId;
          })
          .catch(() => {
            setGpsStatus("error");
            setErrorMessage(
              "Não foi possível iniciar o GPS em segundo plano. Verifique as permissões de localização."
            );
            return null;
          })
          .finally(() => {
            nativeWatcherStartPromise = null;
          });
      }
      return;
    }

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("unavailable");
      setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
      void postLocation(true, null);
      return;
    }

    setGpsStatus((prev) => (prev === "active" && coordsRef.current ? "active" : "starting"));
    // Registra presença ONLINE imediata enquanto o GPS adquire/atualiza a coordenada
    void postLocation(true, coordsRef.current);

    const handlePosition = (pos: GeolocationPosition, forceImmediate = false) => {
      processGpsReading(
        Number(pos.coords.latitude),
        Number(pos.coords.longitude),
        Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        pos.coords.speed !== null && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
        pos.coords.heading !== null && Number.isFinite(pos.coords.heading)
          ? pos.coords.heading
          : null,
        forceImmediate
      );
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
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => handlePosition(pos, false),
      handleGeoError,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );

    // Reforço a cada 15s para celulares que pausam watchPosition em segundo plano ou parados
    pollIntervalRef.current = setInterval(() => {
      if (!isOnlineRef.current || !enabledRef.current) return;
      if (typeof navigator !== "undefined" && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => handlePosition(pos, false),
          () => {
            if (Date.now() - lastSentAtRef.current >= STATIONARY_PING_INTERVAL_MS) {
              void postLocation(true, coordsRef.current);
            }
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );
      }
    }, MOBILE_GPS_POLL_INTERVAL_MS);
  }, [postLocation, processGpsReading, stopWatch]);

  const goOnline = useCallback(() => {
    if (!enabledRef.current) return;
    writePersistedGpsActive(true);
    isOnlineRef.current = true;
    setIsOnline(true);
    setSyncErrorMessage(null);
    lastSentAtRef.current = 0;
    startWatch();
    void acquireWakeLock();
  }, [acquireWakeLock, startWatch]);

  const goOffline = useCallback(async () => {
    writePersistedGpsActive(false);
    isOnlineRef.current = false;
    setIsOnline(false);
    setGpsStatus("idle");
    setErrorMessage(null);
    setSyncErrorMessage(null);
    stopWatch();
    await removeActiveNativeBackgroundWatcher();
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
    void acquireWakeLock();
  }, [acquireWakeLock, goOnline, startWatch]);

  const pingOnCriticalAction = useCallback(
    async (forceActivateOnline = false) => {
      if (!enabledRef.current) return;
      if (forceActivateOnline && !isOnlineRef.current) {
        writePersistedGpsActive(true);
        isOnlineRef.current = true;
        setIsOnline(true);
        lastSentAtRef.current = 0;
        startWatch();
        void acquireWakeLock();
      }
      if (isOnlineRef.current || forceActivateOnline) {
        await postLocation(true, coordsRef.current);
      }
    },
    [acquireWakeLock, postLocation, startWatch]
  );

  // Religamento automático ao montar o painel e ao voltar ao foco (visibilitychange / pageshow / focus)
  useEffect(() => {
    if (!enabled) return;

    const resumeIfPersistedActive = () => {
      if (!enabledRef.current) return;
      const shouldBeActive = readPersistedGpsActive() || isOnlineRef.current;
      if (!shouldBeActive) return;

      if (!isOnlineRef.current) {
        isOnlineRef.current = true;
        setIsOnline(true);
      }
      writePersistedGpsActive(true);
      if (isNativeCourierAppRuntime()) {
        startWatch();
      } else if (watchIdRef.current === null || pollIntervalRef.current === null) {
        startWatch();
      } else if (typeof navigator !== "undefined" && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            processGpsReading(
              Number(pos.coords.latitude),
              Number(pos.coords.longitude),
              Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
              pos.coords.speed !== null && Number.isFinite(pos.coords.speed)
                ? pos.coords.speed
                : null,
              pos.coords.heading !== null && Number.isFinite(pos.coords.heading)
                ? pos.coords.heading
                : null,
              true
            );
          },
          () => {
            void postLocation(true, coordsRef.current);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );
      } else {
        void postLocation(true, coordsRef.current);
      }
      void acquireWakeLock();
    };

    // Inicia imediatamente na montagem se ff_courier_gps_active === "true"
    resumeIfPersistedActive();

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        resumeIfPersistedActive();
      }
    };
    const onPageShow = () => {
      resumeIfPersistedActive();
    };
    const onWindowFocus = () => {
      resumeIfPersistedActive();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onWindowFocus);

    // IMPORTANTE: Nunca envia { isOnline: false } nem remove o BackgroundGeolocation nativo no unmount / pagehide / beforeunload.
    // Apenas limpa timers locais da aba encerrada; o motoboy permanece ONLINE até desligar explicitamente ou fazer Logout.
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onWindowFocus);
      stopWatch();
      void releaseWakeLock();
    };
  }, [
    enabled,
    tenantId,
    acquireWakeLock,
    postLocation,
    processGpsReading,
    releaseWakeLock,
    startWatch,
    stopWatch,
  ]);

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
    isNativeBackgroundGps,
    goOnline,
    goOffline,
    toggleOnline,
    retryGps,
    pingOnCriticalAction,
  };
}

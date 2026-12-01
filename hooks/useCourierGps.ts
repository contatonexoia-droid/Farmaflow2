import { useCallback, useEffect, useRef, useState } from "react";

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
const MIN_DISPLACEMENT_METERS = 40;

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
  const headersRef = useRef<Record<string, string>>({});

  useEffect(() => {
    headersRef.current = {
      "Content-Type": "application/json",
      "x-tenant-id": tenantId,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    };
  }, [tenantId, accessToken]);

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
    ) => {
      if (!enabled || !headersRef.current["Authorization"]) return;
      try {
        const batteryLevel = onlineState ? await readBatteryLevelSafe() : null;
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
        const res = await fetch("/api/v1/delivery-hub/courier/location", {
          method: "POST",
          headers: headersRef.current,
          body: JSON.stringify(payload),
          ...(options?.keepalive ? { keepalive: true } : {}),
        });
        if (res.ok) {
          const now = Date.now();
          lastSentAtRef.current = now;
          if (posCoords) {
            lastSentCoordsRef.current = { lat: posCoords.lat, lng: posCoords.lng };
          }
          setLastPingAt(now);
        }
      } catch {
        // Falha silenciosa de rede não bloqueia operação do motoboy
      }
    },
    [enabled]
  );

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
    if (!enabled) return;
    stopWatch();
    setErrorMessage(null);

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("unavailable");
      setErrorMessage("Ative a localização do celular para aparecer no mapa da farmácia.");
      void postLocation(true, null);
      return;
    }

    setGpsStatus("starting");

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
      // Mantém status online mesmo sem GPS para nunca bloquear entregas
      if (lastSentAtRef.current === 0) {
        void postLocation(true, coordsRef.current);
      }
    };

    // Dispara leitura inicial imediata + watchPosition contínuo com throttle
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
  }, [enabled, postLocation, stopWatch]);

  const goOnline = useCallback(() => {
    if (!enabled) return;
    isOnlineRef.current = true;
    setIsOnline(true);
    lastSentAtRef.current = 0;
    startWatch();
  }, [enabled, startWatch]);

  const goOffline = useCallback(async () => {
    isOnlineRef.current = false;
    setIsOnline(false);
    setGpsStatus("idle");
    setErrorMessage(null);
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
    if (!enabled) return;
    if (!isOnlineRef.current) {
      goOnline();
      return;
    }
    lastSentAtRef.current = 0;
    startWatch();
  }, [enabled, goOnline, startWatch]);

  const pingOnCriticalAction = useCallback(
    async (forceActivateOnline = false) => {
      if (!enabled) return;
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
    [enabled, postLocation, startWatch]
  );

  // Encerramento limpo ao desmontar (ex.: logout) ou fechar aba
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

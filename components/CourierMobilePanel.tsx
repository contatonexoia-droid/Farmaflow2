import React, { useEffect, useState, useCallback, useMemo } from "react";
import {
  Bike,
  MapPin,
  Navigation,
  Phone,
  MessageCircle,
  CheckCircle2,
  AlertTriangle,
  Banknote,
  CreditCard,
  QrCode,
  PackageCheck,
  RefreshCw,
  Loader2,
  XCircle,
  ExternalLink,
  X,
  ClipboardList,
  Radio,
  MapPinOff,
  ShieldCheck,
  Smartphone,
  Download,
} from "lucide-react";
import { AuthSession, DeliveryRoute, DeliveryRouteStop, PharmacyConfig } from "../types";
import { supabase } from "../services/supabase";
import {
  deliveryHubFetch,
  forceDeliveryHubRelogin,
  useCourierGps,
} from "../hooks/useCourierGps";
import { DeliveryPwaInstallControl } from "./DeliveryPwaInstall";
import { getOrderPixPaymentState } from "../utils/pixPayment";

interface CourierMobilePanelProps {
  tenant: PharmacyConfig;
  session: AuthSession;
}

function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function getTodayIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  const local = new Date(now.getTime() - offset * 60000);
  return local.toISOString().split("T")[0];
}

const FAILURE_PRESETS = [
  "Cliente ausente no endereço",
  "Endereço não encontrado / incompleto",
  "Cliente recusou ou desistiu do pedido",
  "Falta de receita médica original (SNGPC)",
  "Problema com pagamento / máquina",
];

export const CourierMobilePanel: React.FC<CourierMobilePanelProps> = ({ tenant, session }) => {
  const [activeTab, setActiveTab] = useState<"routes" | "summary">("routes");
  const [routes, setRoutes] = useState<DeliveryRoute[]>([]);
  const [reconciliation, setReconciliation] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Local check-off per stop before starting PLANNED route
  const [checkedStops, setCheckedStops] = useState<Record<string, boolean>>({});
  // Local SNGPC prescription collected toggle per stop
  const [prescriptionChecked, setPrescriptionChecked] = useState<Record<string, boolean>>({});
  const [busyRouteId, setBusyRouteId] = useState<string | null>(null);
  const [busyStopId, setBusyStopId] = useState<string | null>(null);

  // Failure modal
  const [failingStop, setFailingStop] = useState<DeliveryRouteStop | null>(null);
  const [failureReason, setFailureReason] = useState<string>(FAILURE_PRESETS[0]);
  const [failureNotes, setFailureNotes] = useState<string>("");

  useEffect(() => {
    setRoutes([]);
    setReconciliation(null);
    setCheckedStops({});
    setPrescriptionChecked({});
    setFailingStop(null);
    setAuthExpired(false);
    setError(null);
  }, [tenant.id]);

  const courierFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) =>
      deliveryHubFetch(input, init, {
        tenantId: tenant.id,
        fallbackToken: session?.access_token,
      }),
    [tenant.id, session?.access_token]
  );

  const loadCourierData = useCallback(async () => {
    setError(null);
    try {
      const [routesRes, recRes] = await Promise.all([
        courierFetch("/api/v1/delivery-hub/routes"),
        courierFetch(`/api/v1/delivery-hub/reconciliation?date=${encodeURIComponent(getTodayIso())}`),
      ]);
      const routesJson = await routesRes.json();
      const recJson = await recRes.json();

      if (routesRes.status === 401 || recRes.status === 401) {
        setAuthExpired(true);
        throw new Error(routesJson?.error || "Sua sessão expirou. Faça login novamente.");
      }

      if (!routesRes.ok || routesJson?.success === false) {
        throw new Error(routesJson?.error || "Erro ao carregar suas rotas.");
      }
      setAuthExpired(false);
      setRoutes(routesJson.routes || []);
      if (recRes.ok && recJson?.success) {
        setReconciliation(recJson);
      }
    } catch (err: any) {
      setError(err?.message || "Erro ao carregar painel do motoboy.");
    } finally {
      setLoading(false);
    }
  }, [courierFetch]);

  useEffect(() => {
    void loadCourierData();
  }, [loadCourierData]);

  useEffect(() => {
    const poll = setInterval(() => {
      void loadCourierData();
    }, 15000);

    const channel = supabase
      .channel(`courier-routes-${tenant.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_routes" }, () => {
        void loadCourierData();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_route_stops" }, () => {
        void loadCourierData();
      })
      .subscribe();

    return () => {
      clearInterval(poll);
      supabase.removeChannel(channel);
    };
  }, [tenant.id, loadCourierData]);

  const plannedRoutes = routes.filter((r) => r.status === "PLANNED");
  const activeRoutes = routes.filter((r) => r.status === "IN_PROGRESS");
  const completedRoutes = routes.filter((r) => r.status === "COMPLETED");

  const {
    isOnline: gpsOnline,
    gpsStatus,
    errorMessage: gpsErrorMsg,
    syncErrorMessage: gpsSyncErrorMsg,
    authExpired: gpsAuthExpired,
    coords: gpsCoords,
    secondsSinceLastPing,
    wakeLockActive,
    isNativeBackgroundGps,
    toggleOnline: toggleGpsOnline,
    retryGps,
    pingOnCriticalAction,
  } = useCourierGps({
    enabled: Boolean(tenant.deliveryHubEnabled),
    tenantId: tenant.id,
    accessToken: session?.access_token,
    hasActiveInProgressRoute: activeRoutes.length > 0,
  });

  const isAndroidBrowser = useMemo(() => {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    const isIOS = /iPad|iPhone|iPod/i.test(ua);
    return !isIOS && /Android/i.test(ua);
  }, []);

  const [apkInfo, setApkInfo] = useState<{
    apkAvailable: boolean;
    downloadUrl: string;
    filename: string;
  } | null>(null);
  const [apkDownloadClicked, setApkDownloadClicked] = useState<boolean>(false);

  useEffect(() => {
    if (isNativeBackgroundGps || !isAndroidBrowser) {
      setApkInfo(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await courierFetch("/api/v1/delivery-hub/courier-app/info");
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data && typeof data.apkAvailable === "boolean") {
          setApkInfo({
            apkAvailable: Boolean(data.apkAvailable),
            downloadUrl:
              typeof data.downloadUrl === "string" && data.downloadUrl.startsWith("/")
                ? data.downloadUrl
                : "/api/v1/delivery-hub/courier-app/download",
            filename: String(data.filename || "farmaflow-motoboy.apk"),
          });
        }
      } catch {
        // Fallback silencioso para instalador PWA
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isNativeBackgroundGps, isAndroidBrowser, courierFetch]);

  const handleStartRoute = async (routeId: string) => {
    setBusyRouteId(routeId);
    setError(null);
    try {
      await pingOnCriticalAction(true);
      const res = await courierFetch(`/api/v1/delivery-hub/routes/${encodeURIComponent(routeId)}/start`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao iniciar rota.");
      }
      setAuthExpired(false);
      await pingOnCriticalAction(true);
      setSuccessMsg("Rota iniciada! Os clientes foram notificados que o pedido saiu para entrega.");
      setTimeout(() => setSuccessMsg(null), 4000);
      await loadCourierData();
    } catch (err: any) {
      setError(err?.message || "Erro ao iniciar rota.");
    } finally {
      setBusyRouteId(null);
    }
  };

  const handleCompleteStop = async (stop: DeliveryRouteStop) => {
    if (stop.requiresPrescription && !prescriptionChecked[stop.id]) {
      setError("Confirme o recolhimento da receita médica original (SNGPC) antes de finalizar.");
      return;
    }
    setBusyStopId(stop.id);
    setError(null);
    try {
      const res = await courierFetch(`/api/v1/delivery-hub/stops/${encodeURIComponent(stop.id)}/complete`, {
        method: "POST",
        body: JSON.stringify({
          prescriptionCollected: Boolean(prescriptionChecked[stop.id]),
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao confirmar entrega.");
      }
      setAuthExpired(false);
      setSuccessMsg("Entrega confirmada com sucesso!");
      setTimeout(() => setSuccessMsg(null), 3500);
      await pingOnCriticalAction(false);
      await loadCourierData();
    } catch (err: any) {
      setError(err?.message || "Erro ao confirmar entrega.");
    } finally {
      setBusyStopId(null);
    }
  };

  const handleConfirmFail = async () => {
    if (!failingStop) return;
    setBusyStopId(failingStop.id);
    setError(null);
    try {
      const res = await courierFetch(`/api/v1/delivery-hub/stops/${encodeURIComponent(failingStop.id)}/fail`, {
        method: "POST",
        body: JSON.stringify({
          failureReason,
          deliveryNotes: failureNotes,
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setAuthExpired(true);
        throw new Error(data?.error || "Sua sessão expirou. Faça login novamente.");
      }
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao registrar ocorrência.");
      }
      setAuthExpired(false);
      setFailingStop(null);
      setFailureNotes("");
      setSuccessMsg("Ocorrência registrada para a farmácia.");
      setTimeout(() => setSuccessMsg(null), 3500);
      await pingOnCriticalAction(false);
      await loadCourierData();
    } catch (err: any) {
      setError(err?.message || "Erro ao registrar ocorrência.");
    } finally {
      setBusyStopId(null);
    }
  };

  const renderPaymentBanner = (stop: DeliveryRouteStop) => {
    const pm = String(stop.order?.customer?.paymentMethod || "Pix").toLowerCase();
    const total = Number(stop.order?.total || 0);
    if (pm.includes("dinheiro")) {
      return (
        <div className="bg-amber-100 border-2 border-amber-300 rounded-2xl p-3.5 text-amber-950 space-y-1">
          <div className="flex items-center gap-2 font-black text-sm uppercase">
            <Banknote size={18} className="shrink-0" />
            <span>RECEBER EM DINHEIRO: {formatBRL(total)}</span>
          </div>
          {stop.order?.customer?.changeFor && (
            <p className="text-xs font-black text-amber-900">
              Levar troco para: {stop.order.customer.changeFor}
            </p>
          )}
        </div>
      );
    }
    if (pm.includes("cart") || pm.includes("créd") || pm.includes("déb") || pm.includes("maq")) {
      return (
        <div className="bg-blue-100 border-2 border-blue-300 rounded-2xl p-3.5 text-blue-950 flex items-center gap-2 font-black text-sm uppercase">
          <CreditCard size={18} className="shrink-0" />
          <span>LEVAR MAQUININHA — COBRAR {formatBRL(total)}</span>
        </div>
      );
    }
    const pixState = getOrderPixPaymentState(stop.order);
    if (pixState.isPix && pixState.isOnDelivery) {
      return (
        <div className="bg-amber-100 border-2 border-amber-400 rounded-2xl p-3.5 text-amber-950 space-y-1">
          <div className="flex items-center gap-2 font-black text-sm uppercase">
            <QrCode size={18} className="shrink-0 text-amber-700" />
            <span>COBRAR PIX NA ENTREGA — {formatBRL(total)}</span>
          </div>
          <p className="text-xs font-bold text-amber-900">
            Conferir comprovante do Pix na porta do cliente antes de finalizar.
          </p>
        </div>
      );
    }
    if (pixState.isPix) {
      return (
        <div className="bg-emerald-100 border-2 border-emerald-300 rounded-2xl p-3.5 text-emerald-950 flex items-center gap-2 font-black text-sm uppercase">
          <QrCode size={18} className="shrink-0" />
          <span>Pix já pago — Não cobrar</span>
        </div>
      );
    }
    return (
      <div className="bg-emerald-100 border-2 border-emerald-300 rounded-2xl p-3.5 text-emerald-950 flex items-center gap-2 font-black text-sm uppercase">
        <QrCode size={18} className="shrink-0" />
        <span>JÁ PAGO ({stop.order?.customer?.paymentMethod || "ONLINE"})</span>
      </div>
    );
  };

  return (
    <div className="max-w-xl mx-auto pb-20 space-y-4">
      {!isNativeBackgroundGps &&
        (isAndroidBrowser && apkInfo?.apkAvailable ? (
          <div className="bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200 rounded-2xl px-3.5 py-3 space-y-2.5 shadow-xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Smartphone size={18} />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-black text-emerald-950 truncate">
                    Baixar App de Entregas
                  </p>
                  <p className="text-[11px] text-emerald-800/90 font-semibold leading-snug">
                    App Android com GPS contínuo (tela apagada)
                  </p>
                </div>
              </div>
              <a
                href={apkInfo.downloadUrl}
                download={apkInfo.filename}
                onClick={() => setApkDownloadClicked(true)}
                className="shrink-0 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
              >
                <Download size={13} />
                <span>BAIXAR APP</span>
              </a>
            </div>
            <p
              className={`text-[11px] leading-snug rounded-xl px-2.5 py-1.5 border ${
                apkDownloadClicked
                  ? "bg-emerald-100/90 border-emerald-300 text-emerald-950 font-bold"
                  : "bg-white/75 border-emerald-100 text-emerald-900/90 font-semibold"
              }`}
            >
              1. Abra o arquivo baixado • 2. Autorize instalar • 3. Ao abrir, escolha Localização{" "}
              <strong>&ldquo;Permitir o tempo todo&rdquo;</strong>
            </p>
          </div>
        ) : (
          <DeliveryPwaInstallControl
            variant="banner"
            tenantId={tenant.id}
            profileLabel="App do Motoboy"
          />
        ))}

      {/* Barra de Turno & GPS em Tempo Real */}
      <div className="bg-white rounded-3xl border border-gray-100 p-3.5 shadow-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={toggleGpsOnline}
            className={`flex-1 min-h-[48px] px-4 rounded-2xl font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-xs cursor-pointer ${
              gpsOnline
                ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                : "bg-gray-900 hover:bg-gray-800 text-white"
            }`}
          >
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                gpsOnline ? "bg-white animate-pulse" : "bg-gray-400"
              }`}
            />
            {gpsOnline ? "ONLINE (GPS Ativo) — Toque para Ficar Offline" : "OFFLINE — Ficar Online"}
          </button>

          {gpsOnline && (
            <div className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-2xl text-[11px] font-bold text-gray-700 flex items-center gap-1.5 tabular-nums">
              <Radio size={14} className={gpsStatus === "active" ? "text-emerald-600" : "text-amber-500"} />
              <span>
                {secondsSinceLastPing !== null
                  ? `GPS há ${secondsSinceLastPing}s`
                  : gpsStatus === "starting"
                  ? "Localizando..."
                  : "Conectado"}
                {gpsCoords?.accuracyMeters ? ` · ±${gpsCoords.accuracyMeters}m` : ""}
              </span>
            </div>
          )}
        </div>

        {isNativeBackgroundGps ? (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-2xl text-[11px] font-bold flex items-center gap-2">
            <ShieldCheck size={15} className="text-emerald-600 shrink-0" />
            <span>
              GPS nativo ativo em segundo plano (funciona com a tela apagada e com Waze/Maps aberto).
            </span>
          </div>
        ) : (
          <>
            <p className="text-[11px] font-semibold text-gray-600 px-1 leading-snug">
              Mantenha o app aberto ou em segundo plano na tela durante o turno para envio contínuo do GPS.
            </p>

            {gpsOnline && wakeLockActive && (
              <div className="text-[11px] font-bold text-emerald-700 flex items-center gap-1.5 px-1">
                <ShieldCheck size={13} className="shrink-0" />
                <span>Tela mantida ativa durante seu turno online.</span>
              </div>
            )}
          </>
        )}

        {gpsOnline && gpsSyncErrorMsg && (
          <div className="bg-red-50 border border-red-200 text-red-800 px-3 py-2.5 rounded-2xl text-xs font-bold flex flex-wrap items-center justify-between gap-2">
            <span>{gpsSyncErrorMsg}</span>
            <div className="flex items-center gap-2 shrink-0">
              {gpsAuthExpired ? (
                <button
                  type="button"
                  onClick={() =>
                    void forceDeliveryHubRelogin({
                      tenantId: tenant.id,
                      fallbackToken: session?.access_token,
                    })
                  }
                  className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-[11px] font-black uppercase cursor-pointer"
                >
                  Fazer login novamente
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void pingOnCriticalAction(true)}
                  className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-[11px] font-black uppercase cursor-pointer"
                >
                  Reconectar
                </button>
              )}
            </div>
          </div>
        )}

        {gpsErrorMsg && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2.5 rounded-2xl text-xs font-bold flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <MapPinOff size={15} className="text-amber-600 shrink-0" />
              {gpsErrorMsg}
            </span>
            <button
              type="button"
              onClick={retryGps}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[11px] font-black uppercase cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}
      </div>

      {/* Top Tabs */}
      <div className="bg-white rounded-3xl border border-gray-100 p-3 shadow-xs flex items-center justify-between gap-2 sticky top-20 z-30">
        <div className="grid grid-cols-2 gap-1.5 flex-1">
          <button
            type="button"
            onClick={() => setActiveTab("routes")}
            className={`min-h-[44px] rounded-2xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all ${
              activeTab === "routes"
                ? "bg-gray-900 text-white shadow-sm"
                : "bg-gray-100 text-gray-600"
            }`}
          >
            <Bike size={16} /> Minhas Rotas ({plannedRoutes.length + activeRoutes.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("summary")}
            className={`min-h-[44px] rounded-2xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all ${
              activeTab === "summary"
                ? "bg-gray-900 text-white shadow-sm"
                : "bg-gray-100 text-gray-600"
            }`}
          >
            <ClipboardList size={16} /> Meu Resumo
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadCourierData()}
          className="min-h-[44px] min-w-[44px] rounded-2xl bg-gray-100 text-gray-700 flex items-center justify-center"
          aria-label="Atualizar rotas"
        >
          <RefreshCw size={18} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {error && (
        <div className="bg-red-50 border-2 border-red-200 text-red-800 px-4 py-3 rounded-2xl text-sm font-bold flex flex-wrap items-center justify-between gap-2">
          <span>{error}</span>
          <div className="flex items-center gap-2 shrink-0">
            {(authExpired ||
              gpsAuthExpired ||
              error.toLowerCase().includes("expir") ||
              error.toLowerCase().includes("token de sessão")) && (
              <button
                type="button"
                onClick={() =>
                  void forceDeliveryHubRelogin({
                    tenantId: tenant.id,
                    fallbackToken: session?.access_token,
                  })
                }
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black uppercase cursor-pointer"
              >
                Fazer login novamente
              </button>
            )}
            <button type="button" onClick={() => setError(null)} className="p-1 cursor-pointer">
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {successMsg && (
        <div className="bg-emerald-50 border-2 border-emerald-200 text-emerald-900 px-4 py-3 rounded-2xl text-sm font-bold flex items-center gap-2">
          <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-3xl border border-gray-100 py-16 flex items-center justify-center text-gray-400">
          <Loader2 className="animate-spin mr-2" size={22} /> Carregando rotas...
        </div>
      ) : activeTab === "summary" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-white rounded-3xl border border-gray-100 p-4 shadow-2xs">
              <span className="text-[11px] font-black uppercase text-gray-400">Entregas Hoje</span>
              <p className="text-3xl font-black text-gray-900 mt-1 tabular-nums">
                {reconciliation?.summary?.deliveredCount || 0}
              </p>
            </div>
            <div className="bg-gray-900 rounded-3xl p-4 text-white shadow-2xs">
              <span className="text-[11px] font-black uppercase text-gray-300">Minhas Taxas</span>
              <p className="text-3xl font-black text-emerald-400 mt-1 tabular-nums">
                {formatBRL(reconciliation?.summary?.courierFeeTotal || 0)}
              </p>
            </div>
            <div className="bg-amber-50 rounded-3xl border border-amber-200 p-4">
              <span className="text-[11px] font-black uppercase text-amber-800">Dinheiro em Mãos</span>
              <p className="text-2xl font-black text-amber-950 mt-1 tabular-nums">
                {formatBRL(reconciliation?.summary?.cashTotal || 0)}
              </p>
              <span className="text-[11px] font-bold text-amber-700">Devolver ao caixa</span>
            </div>
            <div className="bg-blue-50 rounded-3xl border border-blue-200 p-4">
              <span className="text-[11px] font-black uppercase text-blue-800">Maquininha</span>
              <p className="text-2xl font-black text-blue-950 mt-1 tabular-nums">
                {formatBRL(reconciliation?.summary?.cardTotal || 0)}
              </p>
              <span className="text-[11px] font-bold text-blue-700">Total passado</span>
            </div>
            <div className="bg-orange-50 rounded-3xl border border-orange-200 p-4 col-span-2 flex items-center justify-between gap-2">
              <div>
                <span className="text-[11px] font-black uppercase text-orange-800 block">
                  Pix na Entrega (Conferir Conta)
                </span>
                <span className="text-[11px] font-bold text-orange-700">
                  Separado do dinheiro em espécie
                </span>
              </div>
              <p className="text-2xl font-black text-orange-950 tabular-nums">
                {formatBRL(reconciliation?.summary?.pixOnDeliveryTotal || 0)}
              </p>
            </div>
          </div>

          {(reconciliation?.branches || []).map((b: any) => (
            <div
              key={b.branchId}
              className="bg-white rounded-3xl border border-gray-100 p-4 shadow-2xs space-y-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: b.branchColor || "#059669" }}
                  />
                  <span className="font-black text-gray-900">{b.branchName}</span>
                </div>
                <span className="text-xs font-black text-emerald-700 tabular-nums">
                  {b.deliveredCount} entregue(s)
                </span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs font-bold text-gray-600">
                <span>Dinheiro p/ caixa: {formatBRL(b.cashTotal)}</span>
                <span>·</span>
                <span>Cartão: {formatBRL(b.cardTotal)}</span>
                {(b.pixOnDeliveryTotal || 0) > 0 && (
                  <>
                    <span>·</span>
                    <span className="text-orange-800">
                      Pix na entrega (conferir): {formatBRL(b.pixOnDeliveryTotal)}
                    </span>
                  </>
                )}
                <span>·</span>
                <span>Taxas: {formatBRL(b.courierFeeTotal)}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          {plannedRoutes.length === 0 && activeRoutes.length === 0 && (
            <div className="bg-white rounded-3xl border border-gray-100 p-10 text-center space-y-2">
              <Bike size={36} className="mx-auto text-gray-300" />
              <h3 className="font-black text-gray-900 text-lg">Sem entregas pendentes</h3>
              <p className="text-sm text-gray-500">
                Assim que o gestor atribuir uma nova rota para você, ela aparecerá aqui automaticamente.
              </p>
            </div>
          )}

          {/* PLANNED ROUTES: Check packages + Start Route */}
          {plannedRoutes.map((route) => (
            <div
              key={route.id}
              className="bg-white rounded-3xl border-2 border-amber-300 p-5 shadow-sm space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-black uppercase bg-amber-100 text-amber-900 px-2.5 py-1 rounded-lg">
                    Aguardando Retirada / Saída
                  </span>
                  <h3 className="font-black text-lg text-gray-900 mt-1.5">
                    Saída: {route.originBranchName || "Farmácia"}
                  </h3>
                  {route.total_distance_km !== null && route.total_distance_km !== undefined && (
                    <p className="text-xs font-bold text-gray-500 tabular-nums">
                      {route.stops?.length || 0} parada(s) · ~{route.total_distance_km} km ({route.estimated_duration_minutes || 0} min)
                    </p>
                  )}
                </div>
              </div>

              {route.notes && (
                <div className="bg-gray-50 border border-gray-200 rounded-2xl p-3 text-xs font-bold text-gray-700">
                  Obs: {route.notes}
                </div>
              )}

              <div className="space-y-2">
                <p className="text-[11px] font-black uppercase tracking-wider text-gray-400">
                  Conferência de Pacotes para Coleta
                </p>
                {(route.stops || []).map((st) => (
                  <label
                    key={st.id}
                    className={`flex items-center gap-3 p-3.5 rounded-2xl border-2 cursor-pointer transition-all min-h-[52px] ${
                      checkedStops[st.id]
                        ? "border-emerald-500 bg-emerald-50"
                        : "border-gray-100 bg-gray-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(checkedStops[st.id])}
                      onChange={(e) =>
                        setCheckedStops((prev) => ({ ...prev, [st.id]: e.target.checked }))
                      }
                      className="w-5 h-5 accent-emerald-600 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="text-[10px] font-black text-white px-2 py-0.5 rounded-md"
                          style={{ backgroundColor: st.branchColor || "#059669" }}
                        >
                          {st.branchName || "Filial"}
                        </span>
                        <span className="font-black text-sm text-gray-900">
                          #{st.stop_order} · {st.order?.customer?.name || "Cliente"}
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 truncate mt-0.5">
                        {st.order?.customer?.address || ""} {st.order?.customer?.neighborhood || ""}
                      </p>
                    </div>
                  </label>
                ))}
              </div>

              <div className="space-y-2.5 pt-1">
                {route.google_maps_url && (
                  <a
                    href={route.google_maps_url}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full min-h-[48px] bg-gray-100 hover:bg-gray-200 text-gray-900 rounded-2xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2"
                  >
                    <ExternalLink size={16} /> Abrir Rota Completa no Google Maps
                  </a>
                )}

                <button
                  type="button"
                  disabled={busyRouteId === route.id}
                  onClick={() => void handleStartRoute(route.id)}
                  className="w-full min-h-[54px] bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white rounded-2xl font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg disabled:opacity-50"
                >
                  {busyRouteId === route.id ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : (
                    <PackageCheck size={20} />
                  )}
                  Dar Saída / Iniciar Rota
                </button>
              </div>
            </div>
          ))}

          {/* IN_PROGRESS ROUTES */}
          {activeRoutes.map((route) => (
            <div key={route.id} className="space-y-4">
              <div className="bg-blue-900 text-white rounded-3xl p-4 flex flex-wrap items-center justify-between gap-2 shadow-sm">
                <div>
                  <span className="text-[10px] font-black uppercase bg-blue-700 px-2.5 py-0.5 rounded-md">
                    Rota em Andamento
                  </span>
                  <h3 className="font-black text-base mt-1">
                    {route.originBranchName || "Farmácia"} · {route.stops?.length || 0} parada(s)
                  </h3>
                </div>
                {route.google_maps_url && (
                  <a
                    href={route.google_maps_url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-[44px] px-4 bg-white text-blue-950 rounded-2xl font-black text-xs uppercase flex items-center gap-1.5"
                  >
                    <Navigation size={14} /> Rota Completa
                  </a>
                )}
              </div>

              {(route.stops || []).map((stop) => {
                const isDone = stop.status === "DELIVERED";
                const isFailed = stop.status === "FAILED";
                const addressFull = [
                  stop.order?.customer?.address,
                  stop.order?.customer?.addressNumber,
                  stop.order?.customer?.neighborhood,
                  stop.order?.customer?.city,
                ]
                  .filter(Boolean)
                  .join(", ");
                const mapsQuery = encodeURIComponent(addressFull || stop.order?.customer?.address || "");
                const cleanPhone = String(stop.order?.customer?.phone || "").replace(/\D/g, "");

                return (
                  <div
                    key={stop.id}
                    className={`bg-white rounded-3xl border-2 p-5 space-y-4 shadow-sm ${
                      isDone
                        ? "border-emerald-200 opacity-70"
                        : isFailed
                        ? "border-red-200 opacity-75"
                        : stop.requiresPrescription
                        ? "border-red-400"
                        : "border-gray-200"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="w-7 h-7 rounded-xl bg-gray-900 text-white text-xs font-black flex items-center justify-center tabular-nums">
                            {stop.stop_order}
                          </span>
                          <span
                            className="text-[11px] font-black text-white px-2.5 py-0.5 rounded-lg"
                            style={{ backgroundColor: stop.branchColor || "#059669" }}
                          >
                            {stop.branchName || "Filial"}
                          </span>
                          <span className="text-xs font-mono text-gray-500">
                            #{String(stop.order_id).slice(-6)}
                          </span>
                        </div>
                        <h4 className="font-black text-lg text-gray-900">
                          {stop.order?.customer?.name || "Cliente"}
                        </h4>
                      </div>

                      {isDone && (
                        <span className="bg-emerald-100 text-emerald-800 text-xs font-black px-3 py-1 rounded-xl">
                          Entregue ✓
                        </span>
                      )}
                      {isFailed && (
                        <span className="bg-red-100 text-red-800 text-xs font-black px-3 py-1 rounded-xl">
                          Ocorrência
                        </span>
                      )}
                    </div>

                    <div className="bg-gray-50 rounded-2xl p-3.5 text-sm font-bold text-gray-800 flex items-start gap-2">
                      <MapPin size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <p>{addressFull || "Endereço não informado"}</p>
                        {stop.order?.customer?.complement && (
                          <p className="text-xs text-gray-500 mt-0.5">
                            Compl.: {stop.order.customer.complement}
                          </p>
                        )}
                      </div>
                    </div>

                    {renderPaymentBanner(stop)}

                    {/* Quick navigation and contact */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <a
                        href={stop.order?.customer?.locationUrl || `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[44px] bg-gray-900 text-white rounded-2xl text-xs font-black flex items-center justify-center gap-1.5"
                      >
                        <Navigation size={14} /> Maps
                      </a>
                      <a
                        href={`https://waze.com/ul?q=${mapsQuery}&navigate=yes`}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[44px] bg-sky-600 text-white rounded-2xl text-xs font-black flex items-center justify-center gap-1.5"
                      >
                        <ExternalLink size={14} /> Waze
                      </a>
                      {cleanPhone && (
                        <a
                          href={`tel:${cleanPhone}`}
                          className="min-h-[44px] bg-gray-100 text-gray-900 rounded-2xl text-xs font-black flex items-center justify-center gap-1.5"
                        >
                          <Phone size={14} /> Ligar
                        </a>
                      )}
                      {cleanPhone && (
                        <a
                          href={`https://wa.me/${cleanPhone.startsWith("55") ? cleanPhone : `55${cleanPhone}`}`}
                          target="_blank"
                          rel="noreferrer"
                          className="min-h-[44px] bg-green-600 text-white rounded-2xl text-xs font-black flex items-center justify-center gap-1.5"
                        >
                          <MessageCircle size={14} /> WhatsApp
                        </a>
                      )}
                    </div>

                    {/* Mandatory SNGPC alert */}
                    {!isDone && !isFailed && stop.requiresPrescription && (
                      <label className="flex items-start gap-3 p-4 rounded-2xl bg-red-50 border-2 border-red-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(prescriptionChecked[stop.id])}
                          onChange={(e) =>
                            setPrescriptionChecked((prev) => ({
                              ...prev,
                              [stop.id]: e.target.checked,
                            }))
                          }
                          className="w-6 h-6 accent-red-600 mt-0.5 shrink-0"
                        />
                        <div className="text-red-900">
                          <div className="font-black text-xs uppercase flex items-center gap-1.5">
                            <AlertTriangle size={15} /> ATENÇÃO: RECOLHER RECEITA MÉDICA ORIGINAL (SNGPC)
                          </div>
                          <p className="text-xs font-bold mt-1">
                            Confirme que você recolheu a receita médica assinada antes de finalizar esta entrega.
                          </p>
                        </div>
                      </label>
                    )}

                    {/* Completion Buttons */}
                    {!isDone && !isFailed && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setFailingStop(stop);
                            setFailureReason(FAILURE_PRESETS[0]);
                            setFailureNotes("");
                          }}
                          className="min-h-[50px] px-4 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-2xl font-black text-xs uppercase flex items-center justify-center gap-1.5"
                        >
                          <XCircle size={16} /> Ocorrência
                        </button>
                        <button
                          type="button"
                          disabled={
                            busyStopId === stop.id ||
                            (stop.requiresPrescription && !prescriptionChecked[stop.id])
                          }
                          onClick={() => void handleCompleteStop(stop)}
                          className="sm:col-span-2 min-h-[52px] px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-md disabled:opacity-40"
                        >
                          {busyStopId === stop.id ? (
                            <Loader2 size={18} className="animate-spin" />
                          ) : (
                            <CheckCircle2 size={18} />
                          )}
                          Confirmar Entrega
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          {/* Completed routes summary */}
          {completedRoutes.length > 0 && (
            <div className="bg-white rounded-3xl border border-gray-100 p-4 space-y-2">
              <p className="text-xs font-black uppercase tracking-wider text-gray-400">
                Rotas Concluídas Hoje ({completedRoutes.length})
              </p>
              {completedRoutes.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between text-xs bg-emerald-50/60 px-3 py-2.5 rounded-xl border border-emerald-100"
                >
                  <span className="font-bold text-gray-800">
                    {r.originBranchName || "Farmácia"} · {r.stops?.length || 0} entrega(s)
                  </span>
                  <span className="font-black text-emerald-700">Concluída ✓</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Failure Modal */}
      {failingStop && (
        <div className="fixed inset-0 z-[220] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-lg text-gray-900">Registrar Ocorrência</h3>
              <button
                type="button"
                onClick={() => setFailingStop(null)}
                className="p-2 bg-gray-100 rounded-full text-gray-600"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-xs font-bold text-gray-500">
              Pedido #{String(failingStop.order_id).slice(-6)} · {failingStop.order?.customer?.name}
            </p>

            <div className="space-y-2">
              {FAILURE_PRESETS.map((preset) => (
                <label
                  key={preset}
                  className={`flex items-center gap-3 p-3 rounded-2xl border-2 cursor-pointer min-h-[44px] ${
                    failureReason === preset
                      ? "border-red-500 bg-red-50"
                      : "border-gray-100"
                  }`}
                >
                  <input
                    type="radio"
                    name="failureReason"
                    checked={failureReason === preset}
                    onChange={() => setFailureReason(preset)}
                    className="accent-red-600 w-4 h-4"
                  />
                  <span className="text-xs font-bold text-gray-800">{preset}</span>
                </label>
              ))}
            </div>

            <textarea
              rows={2}
              value={failureNotes}
              onChange={(e) => setFailureNotes(e.target.value)}
              placeholder="Detalhes adicionais (opcional)..."
              className="w-full p-3 bg-gray-50 border border-gray-200 rounded-2xl text-xs font-medium text-gray-800 outline-none focus:border-red-500"
            />

            <button
              type="button"
              disabled={busyStopId === failingStop.id}
              onClick={() => void handleConfirmFail()}
              className="w-full min-h-[50px] bg-red-600 hover:bg-red-700 text-white rounded-2xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2"
            >
              {busyStopId === failingStop.id ? <Loader2 size={16} className="animate-spin" /> : null}
              Confirmar Ocorrência
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

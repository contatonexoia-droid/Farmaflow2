import React, { useEffect, useState, useCallback, useMemo } from "react";
import {
  Calendar,
  Building2,
  Bike,
  CheckCircle2,
  XCircle,
  Clock,
  CreditCard,
  Banknote,
  QrCode,
  FileWarning,
  Printer,
  Copy,
  Check,
  Loader2,
  RefreshCw,
  Edit3,
} from "lucide-react";
import { DeliveryHubBranch, DeliveryHubCourier } from "../types";

interface DeliveryReconciliationTabProps {
  token?: string;
  tenantId: string;
  branches?: DeliveryHubBranch[];
  couriers?: DeliveryHubCourier[];
  primaryColor?: string;
}

interface BranchSummary {
  branchId: string;
  branchName: string;
  branchColor: string;
  totalStops: number;
  deliveredCount: number;
  failedCount: number;
  pendingCount: number;
  pixTotal: number;
  pixPaidTotal?: number;
  pixOnDeliveryTotal?: number;
  cardTotal: number;
  cashTotal: number;
  mercadoPagoTotal: number;
  prescriptionsCollected: number;
  courierFeeTotal: number;
}

interface ReconciliationStop {
  stopId: string;
  routeId: string;
  courierUserId: string;
  courierName: string;
  branchId: string;
  branchName: string;
  branchColor: string;
  orderId: string;
  customerName: string;
  paymentMethod: string;
  pixPaymentMode?: string | null;
  paymentLabel?: string;
  orderTotal: number;
  courierFee: number;
  status: string;
  prescriptionCollected: boolean;
  requiresPrescription: boolean;
  failureReason?: string | null;
  deliveredAt?: string | null;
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

export const DeliveryReconciliationTab: React.FC<DeliveryReconciliationTabProps> = ({
  token,
  tenantId,
  branches = [],
  couriers = [],
  primaryColor = "#059669",
}) => {
  const [date, setDate] = useState<string>(getTodayIso);
  const [selectedBranchId, setSelectedBranchId] = useState<string>("all");
  const [selectedCourierId, setSelectedCourierId] = useState<string>("all");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [branchSummaries, setBranchSummaries] = useState<BranchSummary[]>([]);
  const [stops, setStops] = useState<ReconciliationStop[]>([]);
  const [summary, setSummary] = useState<any>({});
  const [editingFeeStopId, setEditingFeeStopId] = useState<string | null>(null);
  const [feeInput, setFeeInput] = useState<string>("");
  const [savingFee, setSavingFee] = useState<boolean>(false);
  const [copiedSummary, setCopiedSummary] = useState<boolean>(false);

  useEffect(() => {
    setSelectedBranchId("all");
    setSelectedCourierId("all");
    setBranchSummaries([]);
    setStops([]);
    setSummary({});
  }, [tenantId]);

  const authHeaders = useMemo(
    () => ({
      "Content-Type": "application/json",
      "x-tenant-id": tenantId,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token, tenantId]
  );

  const loadReconciliation = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        date,
        branchId: selectedBranchId,
        courierId: selectedCourierId,
      });
      const res = await fetch(`/api/v1/delivery-hub/reconciliation?${qs.toString()}`, {
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Não foi possível carregar o acerto de turno.");
      }
      setBranchSummaries(Array.isArray(data.branches) ? data.branches : []);
      setStops(Array.isArray(data.stops) ? data.stops : []);
      setSummary(data.summary || {});
    } catch (err: any) {
      setError(err?.message || "Erro ao carregar acerto.");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, date, selectedBranchId, selectedCourierId]);

  useEffect(() => {
    void loadReconciliation();
  }, [loadReconciliation]);

  const handleSaveFee = async (stopId: string) => {
    const parsed = Number(feeInput.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setSavingFee(true);
    try {
      const res = await fetch(`/api/v1/delivery-hub/stops/${encodeURIComponent(stopId)}/fee`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ courierFee: parsed }),
      });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao atualizar taxa.");
      }
      setEditingFeeStopId(null);
      await loadReconciliation();
    } catch (err: any) {
      setError(err?.message || "Erro ao atualizar taxa do motoboy.");
    } finally {
      setSavingFee(false);
    }
  };

  const handleCopySummary = async () => {
    const lines: string[] = [
      `📋 *ACERTO DE TURNO - ENTREGAS (${date.split("-").reverse().join("/")})*`,
      `Entregas concluídas: ${summary.deliveredCount || 0} | Ocorrências: ${summary.failedCount || 0}`,
      `💵 Dinheiro em mãos p/ caixa: ${formatBRL(summary.cashTotal || 0)}`,
      `💳 Cartão / Maquininha: ${formatBRL(summary.cardTotal || 0)}`,
      `📲 Pix na entrega (conferir conta): ${formatBRL(summary.pixOnDeliveryTotal || 0)}`,
      `⚡ Pix já pago / Online (loja): ${formatBRL((summary.pixTotal || 0) + (summary.mercadoPagoTotal || 0))}`,
      `⚠️ Receitas SNGPC recolhidas: ${summary.prescriptionsCollected || 0}`,
      `🏍️ Total Taxas Motoboy: ${formatBRL(summary.courierFeeTotal || 0)}`,
      "",
      "*Resumo por Filial:*",
    ];
    for (const b of branchSummaries) {
      lines.push(
        `• *${b.branchName}*: ${b.deliveredCount} ent. | Dinheiro: ${formatBRL(b.cashTotal)} | Cartão: ${formatBRL(b.cardTotal)} | Pix na entrega (conferir): ${formatBRL(b.pixOnDeliveryTotal || 0)} | Pix já pago: ${formatBRL(b.pixTotal + b.mercadoPagoTotal)} | Repasse Motoboy: ${formatBRL(b.courierFeeTotal)}`
      );
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch (_) {}
  };

  return (
    <div className="space-y-6">
      {/* Filters Bar */}
      <div className="bg-white rounded-3xl border border-gray-100 p-4 sm:p-5 shadow-xs flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-[11px] font-black uppercase tracking-wider text-gray-400 block mb-1">
              Data do Turno
            </label>
            <div className="relative">
              <Calendar size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="pl-9 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold text-gray-800 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {branches.length > 1 && (
            <div>
              <label className="text-[11px] font-black uppercase tracking-wider text-gray-400 block mb-1">
                Filial
              </label>
              <div className="relative">
                <Building2 size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <select
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="pl-9 pr-8 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold text-gray-800 outline-none focus:border-emerald-500"
                >
                  <option value="all">Todas as Filiais</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="text-[11px] font-black uppercase tracking-wider text-gray-400 block mb-1">
              Motoboy
            </label>
            <div className="relative">
              <Bike size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <select
                value={selectedCourierId}
                onChange={(e) => setSelectedCourierId(e.target.value)}
                className="pl-9 pr-8 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold text-gray-800 outline-none focus:border-emerald-500"
              >
                <option value="all">Todos os Motoboys</option>
                {couriers.map((c) => (
                  <option key={c.id} value={c.supabaseUserId || c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadReconciliation()}
            className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-colors"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Atualizar
          </button>
          <button
            type="button"
            onClick={handleCopySummary}
            className="px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-colors"
          >
            {copiedSummary ? <Check size={14} /> : <Copy size={14} />}
            {copiedSummary ? "Copiado!" : "Copiar Resumo"}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-4 py-2.5 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-sm transition-opacity hover:opacity-90"
            style={{ backgroundColor: primaryColor }}
          >
            <Printer size={14} /> Imprimir Acerto
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-2xl text-sm font-bold">
          {error}
        </div>
      )}

      {/* KPI Totals */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-3">
        <div className="bg-white rounded-2xl border border-gray-100 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-gray-400 text-[11px] font-black uppercase">
            <span>Entregas</span>
            <CheckCircle2 size={15} className="text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-gray-900 mt-1 tabular-nums">
            {summary.deliveredCount || 0}
          </p>
          <p className="text-[11px] text-gray-500 font-semibold mt-0.5 tabular-nums">
            {summary.failedCount || 0} ocorrências · {summary.pendingCount || 0} em aberto
          </p>
        </div>

        <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-amber-800 text-[11px] font-black uppercase">
            <span>Dinheiro (Caixa)</span>
            <Banknote size={15} />
          </div>
          <p className="text-2xl font-black text-amber-900 mt-1 tabular-nums">
            {formatBRL(summary.cashTotal || 0)}
          </p>
          <p className="text-[11px] text-amber-700 font-semibold mt-0.5">
            Em mãos com motoboy
          </p>
        </div>

        <div className="bg-blue-50/70 rounded-2xl border border-blue-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-blue-800 text-[11px] font-black uppercase">
            <span>Maquininha</span>
            <CreditCard size={15} />
          </div>
          <p className="text-2xl font-black text-blue-900 mt-1 tabular-nums">
            {formatBRL(summary.cardTotal || 0)}
          </p>
          <p className="text-[11px] text-blue-700 font-semibold mt-0.5">
            Débito / Crédito entrega
          </p>
        </div>

        <div className="bg-orange-50/80 rounded-2xl border border-orange-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-orange-800 text-[11px] font-black uppercase">
            <span>Pix na Entrega</span>
            <QrCode size={15} />
          </div>
          <p className="text-2xl font-black text-orange-950 mt-1 tabular-nums">
            {formatBRL(summary.pixOnDeliveryTotal || 0)}
          </p>
          <p className="text-[11px] text-orange-700 font-semibold mt-0.5">
            Conferir na conta
          </p>
        </div>

        <div className="bg-emerald-50/70 rounded-2xl border border-emerald-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-emerald-800 text-[11px] font-black uppercase">
            <span>Pix Já Pago</span>
            <QrCode size={15} />
          </div>
          <p className="text-2xl font-black text-emerald-900 mt-1 tabular-nums">
            {formatBRL((summary.pixTotal || 0) + (summary.mercadoPagoTotal || 0))}
          </p>
          <p className="text-[11px] text-emerald-700 font-semibold mt-0.5">
            Pagos na loja / Online
          </p>
        </div>

        <div className="bg-red-50/70 rounded-2xl border border-red-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-red-800 text-[11px] font-black uppercase">
            <span>Receitas SNGPC</span>
            <FileWarning size={15} />
          </div>
          <p className="text-2xl font-black text-red-900 mt-1 tabular-nums">
            {summary.prescriptionsCollected || 0}
          </p>
          <p className="text-[11px] text-red-700 font-semibold mt-0.5">
            Vias físicas recolhidas
          </p>
        </div>

        <div className="bg-gray-900 rounded-2xl p-4 text-white shadow-2xs">
          <div className="flex items-center justify-between text-gray-300 text-[11px] font-black uppercase">
            <span>Repasse Motoboy</span>
            <Bike size={15} className="text-emerald-400" />
          </div>
          <p className="text-2xl font-black text-white mt-1 tabular-nums">
            {formatBRL(summary.courierFeeTotal || 0)}
          </p>
          <p className="text-[11px] text-gray-400 font-semibold mt-0.5">
            Total taxas do turno
          </p>
        </div>
      </div>

      {/* Breakdown per Branch */}
      {branchSummaries.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-black uppercase tracking-wider text-gray-500 px-1">
            Devolução e Conferência por Filial
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {branchSummaries.map((b) => (
              <div
                key={b.branchId}
                className="bg-white rounded-3xl border border-gray-100 p-5 shadow-xs space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: b.branchColor || "#059669" }}
                    />
                    <span className="font-black text-gray-900 truncate">{b.branchName}</span>
                  </div>
                  <span className="text-xs font-black bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-lg tabular-nums">
                    {b.deliveredCount} entregues
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="bg-amber-50 rounded-xl p-2.5 border border-amber-100">
                    <span className="text-amber-700 font-bold block text-[10px] uppercase">
                      Dinheiro p/ Caixa
                    </span>
                    <span className="font-black text-amber-950 text-sm tabular-nums">
                      {formatBRL(b.cashTotal)}
                    </span>
                  </div>
                  <div className="bg-blue-50 rounded-xl p-2.5 border border-blue-100">
                    <span className="text-blue-700 font-bold block text-[10px] uppercase">
                      Cartão / Maquininha
                    </span>
                    <span className="font-black text-blue-950 text-sm tabular-nums">
                      {formatBRL(b.cardTotal)}
                    </span>
                  </div>
                  <div className="bg-orange-50 rounded-xl p-2.5 border border-orange-200 col-span-2 flex items-center justify-between gap-2">
                    <span className="text-orange-800 font-black text-[10px] uppercase">
                      Pix na entrega (conferir conta)
                    </span>
                    <span className="font-black text-orange-950 text-sm tabular-nums">
                      {formatBRL(b.pixOnDeliveryTotal || 0)}
                    </span>
                  </div>
                  <div className="bg-emerald-50/60 rounded-xl p-2.5 border border-emerald-100">
                    <span className="text-emerald-700 font-bold block text-[10px] uppercase">
                      Pix Já Pago / Online
                    </span>
                    <span className="font-black text-emerald-950 text-sm tabular-nums">
                      {formatBRL(b.pixTotal + b.mercadoPagoTotal)}
                    </span>
                  </div>
                  <div className="bg-gray-900 rounded-xl p-2.5 text-white">
                    <span className="text-gray-300 font-bold block text-[10px] uppercase">
                      Taxa Motoboy
                    </span>
                    <span className="font-black text-emerald-400 text-sm tabular-nums">
                      {formatBRL(b.courierFeeTotal)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 pt-1 border-t border-gray-100">
                  <span>Receitas SNGPC: {b.prescriptionsCollected}</span>
                  <span>Ocorrências: {b.failedCount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Stops Ledger */}
      <div className="bg-white rounded-3xl border border-gray-100 overflow-hidden shadow-xs">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <h3 className="font-black text-gray-900 text-base">Extrato Detalhado das Paradas</h3>
          <span className="text-xs font-bold text-gray-400 tabular-nums">{stops.length} registro(s)</span>
        </div>

        {loading ? (
          <div className="py-16 flex items-center justify-center text-gray-400">
            <Loader2 className="animate-spin mr-2" size={20} /> Carregando acerto...
          </div>
        ) : stops.length === 0 ? (
          <div className="py-16 text-center text-gray-400 text-sm font-medium">
            Nenhuma entrega registrada para os filtros selecionados nesta data.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100 text-[11px] font-black uppercase tracking-wider text-gray-400">
                  <th className="py-3 px-4">Filial / Pedido</th>
                  <th className="py-3 px-4">Cliente</th>
                  <th className="py-3 px-4">Motoboy</th>
                  <th className="py-3 px-4">Pagamento</th>
                  <th className="py-3 px-4">Status / SNGPC</th>
                  <th className="py-3 px-4 text-right">Valor Pedido</th>
                  <th className="py-3 px-4 text-right">Taxa Motoboy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 text-sm">
                {stops.map((st) => (
                  <tr key={st.stopId} className="hover:bg-gray-50/70">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: st.branchColor || "#059669" }}
                        />
                        <span className="font-bold text-gray-900 text-xs">{st.branchName}</span>
                      </div>
                      <div className="text-[11px] font-mono text-gray-500 mt-0.5">
                        #{String(st.orderId).slice(-6)}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-bold text-gray-800">{st.customerName}</td>
                    <td className="py-3 px-4 text-xs font-bold text-gray-700">{st.courierName}</td>
                    <td className="py-3 px-4 text-xs font-bold text-gray-700">
                      {st.pixPaymentMode === "pix_on_delivery" ? (
                        <span className="inline-flex items-center text-[10px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-md whitespace-nowrap">
                          PIX NA ENTREGA
                        </span>
                      ) : st.pixPaymentMode === "pix_paid" ? (
                        <span className="inline-flex items-center text-[10px] font-black uppercase bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-md whitespace-nowrap">
                          PIX • PAGO
                        </span>
                      ) : (
                        st.paymentLabel || st.paymentMethod
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {st.status === "DELIVERED" ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-black bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-md">
                            <CheckCircle2 size={12} /> Entregue
                          </span>
                        ) : st.status === "FAILED" ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-black bg-red-50 text-red-700 px-2 py-0.5 rounded-md">
                            <XCircle size={12} /> {st.failureReason || "Ocorrência"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-black bg-blue-50 text-blue-700 px-2 py-0.5 rounded-md">
                            <Clock size={12} /> {st.status}
                          </span>
                        )}
                        {st.requiresPrescription && (
                          <span
                            className={`text-[10px] font-black px-2 py-0.5 rounded-md ${
                              st.prescriptionCollected
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-red-100 text-red-800"
                            }`}
                          >
                            {st.prescriptionCollected ? "Receita OK" : "Receita Pendente"}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-black text-gray-900 tabular-nums">
                      {formatBRL(st.orderTotal)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {editingFeeStopId === st.stopId ? (
                        <div className="inline-flex items-center gap-1">
                          <input
                            type="number"
                            step="0.50"
                            min="0"
                            value={feeInput}
                            onChange={(e) => setFeeInput(e.target.value)}
                            className="w-20 px-2 py-1 border border-emerald-400 rounded-lg text-xs font-bold text-right outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingFee}
                            onClick={() => void handleSaveFee(st.stopId)}
                            className="px-2 py-1 bg-emerald-600 text-white rounded-lg text-[11px] font-black"
                          >
                            OK
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingFeeStopId(st.stopId);
                            setFeeInput(String(st.courierFee || 0));
                          }}
                          className="inline-flex items-center gap-1.5 font-black text-emerald-700 hover:text-emerald-900 tabular-nums text-xs bg-emerald-50 px-2.5 py-1 rounded-lg"
                          title="Clique para ajustar taxa desta entrega"
                        >
                          {formatBRL(st.courierFee)}
                          <Edit3 size={11} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

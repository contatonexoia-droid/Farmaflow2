import React, { useState, useMemo, useRef, useEffect } from "react";
import {
  Order,
  OrderStatus,
  calculateItemTotal,
  PharmacyConfig,
  Product,
  PromotionRule,
  CouponRule,
  checkProductMatchesRule,
  isOrderDelivered,
  getOrderDeliveredAt,
  getOrderCourierName,
  PixPaymentMode,
} from "../types";
import { getOrderPixPaymentState, isPixPaymentMethod } from "../utils/pixPayment";
import {
  isOrderLockedDelivered,
  ORDER_LOCKED_DELIVERED_TOAST_MESSAGE,
} from "../utils/orderLock";
import {
  Search,
  Eye,
  Edit3,
  Trash2,
  CheckCircle,
  XCircle,
  Clock,
  MapPin,
  Phone,
  X,
  ChevronDown,
  CalendarDays,
  User,
  Package,
  Plus,
  Minus,
  FileText,
  Archive,
  Save,
  Printer,
  Upload,
  ClipboardList,
  DollarSign,
  AlertTriangle,
  Tag,
  Copy,
  Check,
  Lock,
} from "lucide-react";
import { OrderConferenceModal } from "./OrderConferenceModal";
import { SmartNumberInput } from "./SmartNumberInput";
import { OrderAudioControls } from "./OrderAudioControls";
import { getOrderOriginMeta } from "../lib/orderOrigin";
import {
  DEFAULT_PEC_LOYALTY_NAME,
  formatCpf,
  isValidCpf,
  sanitizeCpf,
} from "../utils/cpf";

interface AdminOrderManagerProps {
  orders: Order[];
  products: Product[];
  onUpdateOrderStatus: (orderId: string, newStatus: OrderStatus) => void;
  onUpdateOrderCustomer: (
    orderId: string,
    updatedOrderData: Partial<Order>,
  ) => void;
  onDeleteOrder: (orderId: string) => void;
  onCleanupOldOrders: () => void;
  tenant?: PharmacyConfig;
  onProductsStateUpdate?: (products: Product[]) => void;
  promotions?: PromotionRule[];
  coupons?: CouponRule[];
  matrizProducts?: Product[];
  isDelivererMode?: boolean;
  onTestOrderAlert?: () => void;
  audioBlocked?: boolean;
}

export const AdminOrderManager: React.FC<AdminOrderManagerProps> = ({
  orders,
  products,
  onUpdateOrderStatus,
  onUpdateOrderCustomer,
  onDeleteOrder,
  onCleanupOldOrders,
  tenant,
  onProductsStateUpdate,
  promotions = [],
  coupons = [],
  matrizProducts = [],
  isDelivererMode = false,
  onTestOrderAlert,
  audioBlocked = false,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | OrderStatus>("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [showCleanupModal, setShowCleanupModal] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [viewingOrder, setViewingOrder] = useState<Order | null>(null);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [conferenceOrder, setConferenceOrder] = useState<Order | null>(null);
  const [sendingToPDV, setSendingToPDV] = useState<string | null>(null);
  const [pdvSellerModalOrder, setPdvSellerModalOrder] = useState<Order | null>(null);
  const [sellerCodeInput, setSellerCodeInput] = useState<string>(() => {
    try {
      return localStorage.getItem("farmaflow_last_seller_code") || "";
    } catch {
      return "";
    }
  });
  const [prescriptionsMap, setPrescriptionsMap] = useState<Record<string, string>>({});
  const [copiedCpfOrderId, setCopiedCpfOrderId] = useState<string | null>(null);
  const [markingReadyOrderId, setMarkingReadyOrderId] = useState<string | null>(null);
  const [markingPixPaidOrderId, setMarkingPixPaidOrderId] = useState<string | null>(null);
  const [lockToastMessage, setLockToastMessage] = useState<string | null>(null);
  const lockToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showLockToast = (message: string = ORDER_LOCKED_DELIVERED_TOAST_MESSAGE) => {
    setLockToastMessage(message);
    if (lockToastTimerRef.current) {
      clearTimeout(lockToastTimerRef.current);
    }
    lockToastTimerRef.current = setTimeout(() => {
      setLockToastMessage(null);
    }, 4000);
  };

  useEffect(() => {
    return () => {
      if (lockToastTimerRef.current) {
        clearTimeout(lockToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (editingOrder) {
      const liveOrder = (orders || []).find((o) => o.id === editingOrder.id);
      if (isOrderLockedDelivered(liveOrder) || isOrderLockedDelivered(editingOrder)) {
        setEditingOrder(null);
        showLockToast();
      }
    }
    if (deleteTargetId) {
      const liveOrder = (orders || []).find((o) => o.id === deleteTargetId);
      if (liveOrder && isOrderLockedDelivered(liveOrder)) {
        setDeleteTargetId(null);
        showLockToast();
      }
    }
  }, [orders, editingOrder, deleteTargetId]);

  const handleMarkPixAsPaid = async (order: Order) => {
    if (!tenant?.id) return;
    setMarkingPixPaidOrderId(order.id);
    try {
      let token = "";
      try {
        const raw = localStorage.getItem("ff_session");
        if (raw) token = JSON.parse(raw)?.access_token || "";
      } catch (_) {}
      if (!token) {
        try {
          const { supabase } = await import("../services/supabase");
          const { data } = await supabase.auth.getSession();
          token = data?.session?.access_token || "";
        } catch (_) {}
      }

      const res = await fetch(
        `/api/v1/tenants/${encodeURIComponent(tenant.id)}/orders/${encodeURIComponent(order.id)}/pix-mode`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ pixPaymentMode: "pix_paid" }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao marcar Pix como pago.");
      }

      onUpdateOrderCustomer(order.id, {
        pixPaymentMode: "pix_paid",
        pix_payment_mode: "pix_paid",
        customer: {
          ...(order.customer as any),
          pixPaymentMode: "pix_paid",
        },
      });
    } catch (err: any) {
      alert(err?.message || "Erro ao marcar Pix como pago.");
    } finally {
      setMarkingPixPaidOrderId(null);
    }
  };

  const handleMarkReadyForPickup = async (order: Order) => {
    if (!tenant?.deliveryHubEnabled) return;
    setMarkingReadyOrderId(order.id);
    try {
      let token = "";
      try {
        const raw = localStorage.getItem("ff_session");
        if (raw) token = JSON.parse(raw)?.access_token || "";
      } catch (_) {}
      const res = await fetch(
        `/api/v1/delivery-hub/orders/${encodeURIComponent(order.id)}/ready-for-pickup`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-tenant-id": tenant.id,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ tenantId: tenant.id }),
        },
      );
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Erro ao marcar pedido como pronto para coleta.");
      }
      const readyAt = data.readyForPickupAt || new Date().toISOString();
      onUpdateOrderCustomer(order.id, {
        readyForPickupAt: readyAt,
        ready_for_pickup_at: readyAt,
        customer: {
          ...(order.customer as any),
          _deliveryHub: {
            ...((order.customer as any)?._deliveryHub || {}),
            readyForPickupAt: readyAt,
          },
        } as any,
      });
    } catch (err: any) {
      alert(err?.message || "Erro ao marcar pedido como pronto.");
    } finally {
      setMarkingReadyOrderId(null);
    }
  };

  const isErpPresaleEnabled = Boolean(
    tenant?.erpPresaleEnabled ?? tenant?.erp_presale_enabled ?? false
  );
  const [erpOperatorSellerCode, setErpOperatorSellerCode] = useState<string>("");
  const [erpStoreSellers, setErpStoreSellers] = useState<
    Array<{ id: string; name: string; role: string; erp_seller_code: string | null }>
  >([]);
  const [presaleSellerCodeByOrder, setPresaleSellerCodeByOrder] = useState<Record<string, string>>(
    {}
  );
  const [sendingPresaleOrderId, setSendingPresaleOrderId] = useState<string | null>(null);
  const [presaleFeedbackByOrder, setPresaleFeedbackByOrder] = useState<
    Record<
      string,
      {
        status: "PENDING" | "PROCESSING" | "SYNCED" | "ERROR";
        sellerCode?: string;
        presaleNumber?: string | null;
        error?: string | null;
        sentAt?: string;
      }
    >
  >({});

  useEffect(() => {
    if (!isErpPresaleEnabled || !tenant?.id || isDelivererMode) {
      setErpOperatorSellerCode("");
      setErpStoreSellers([]);
      return;
    }

    let cancelled = false;
    const loadErpContext = async () => {
      try {
        let token = "";
        try {
          const raw = localStorage.getItem("ff_session");
          if (raw) token = JSON.parse(raw)?.access_token || "";
        } catch (_) {}
        if (!token) {
          try {
            const { supabase } = await import("../services/supabase");
            const { data } = await supabase.auth.getSession();
            token = data?.session?.access_token || "";
          } catch (_) {}
        }

        const res = await fetch(
          `/api/v1/tenants/${encodeURIComponent(tenant.id)}/erp-presale-context`,
          {
            headers: {
              "Content-Type": "application/json",
              "x-tenant-id": tenant.id,
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          }
        );
        if (cancelled || !res.ok) return;
        const data = await res.json().catch(() => null);
        if (!cancelled && data?.success) {
          setErpOperatorSellerCode(String(data.operatorSellerCode || "").trim());
          setErpStoreSellers(Array.isArray(data.sellers) ? data.sellers : []);
        }
      } catch (_) {}
    };

    void loadErpContext();
    return () => {
      cancelled = true;
    };
  }, [isErpPresaleEnabled, tenant?.id, isDelivererMode]);

  const getOrderErpPresaleInfo = (order: Order) => {
    const localOverride = presaleFeedbackByOrder[order.id];
    const erpMeta =
      order.customer && typeof order.customer === "object"
        ? (order.customer as any)._erpPresale
        : undefined;
    const rawStatus = String(
      localOverride?.status ??
        order.erpPresaleStatus ??
        order.erp_presale_status ??
        erpMeta?.status ??
        ""
    )
      .trim()
      .toUpperCase();
    const status: "PENDING" | "PROCESSING" | "SYNCED" | "ERROR" | null =
      rawStatus === "PENDING" ||
      rawStatus === "PROCESSING" ||
      rawStatus === "SYNCED" ||
      rawStatus === "ERROR"
        ? (rawStatus as any)
        : null;
    const sellerCode = String(
      localOverride?.sellerCode ??
        order.erpSellerCode ??
        order.erp_seller_code ??
        erpMeta?.sellerCode ??
        ""
    ).trim();
    const presaleNumber = String(
      localOverride?.presaleNumber ??
        order.erpPresaleNumber ??
        order.erp_presale_number ??
        erpMeta?.number ??
        ""
    ).trim();
    const errorMsg = String(
      localOverride?.error ??
        order.erpPresaleError ??
        order.erp_presale_error ??
        erpMeta?.error ??
        ""
    ).trim();

    return {
      status,
      sellerCode,
      presaleNumber,
      errorMsg,
    };
  };

  const handleSendOrderToErpPresale = async (order: Order) => {
    if (!isErpPresaleEnabled || !tenant?.id) return;
    if (sendingPresaleOrderId === order.id) return;

    const currentInfo = getOrderErpPresaleInfo(order);
    if (currentInfo.status === "SYNCED") return;

    const inputSellerCode = String(
      presaleSellerCodeByOrder[order.id] ??
        currentInfo.sellerCode ??
        erpOperatorSellerCode ??
        ""
    ).trim();

    if (!inputSellerCode) {
      showLockToast("Informe o Código do Vendedor ERP antes de enviar para a Pré-Venda.");
      return;
    }

    setSendingPresaleOrderId(order.id);
    try {
      let token = "";
      try {
        const raw = localStorage.getItem("ff_session");
        if (raw) token = JSON.parse(raw)?.access_token || "";
      } catch (_) {}
      if (!token) {
        try {
          const { supabase } = await import("../services/supabase");
          const { data } = await supabase.auth.getSession();
          token = data?.session?.access_token || "";
        } catch (_) {}
      }

      const res = await fetch(
        `/api/v1/tenants/${encodeURIComponent(tenant.id)}/orders/${encodeURIComponent(order.id)}/presale`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-tenant-id": tenant.id,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ erp_seller_code: inputSellerCode }),
        }
      );

      const data = await res.json().catch(() => ({}));
      if (res.status === 409 || data?.code === "PRESALE_ALREADY_SYNCED") {
        setPresaleFeedbackByOrder((prev) => ({
          ...prev,
          [order.id]: {
            status: "SYNCED",
            sellerCode: inputSellerCode,
            presaleNumber: data?.erpPresaleNumber || currentInfo.presaleNumber || "OK",
            error: null,
          },
        }));
        return;
      }

      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Não foi possível enviar o pedido para a fila do ERP.");
      }

      const sentAt = data.erpPresaleSentAt || new Date().toISOString();
      setPresaleFeedbackByOrder((prev) => ({
        ...prev,
        [order.id]: {
          status: "PENDING",
          sellerCode: inputSellerCode,
          error: null,
          sentAt,
        },
      }));

      onUpdateOrderCustomer(order.id, {
        erpSellerCode: inputSellerCode,
        erp_seller_code: inputSellerCode,
        erpPresaleStatus: "PENDING",
        erp_presale_status: "PENDING",
        erpPresaleError: null,
        erp_presale_error: null,
        erpPresaleSentAt: sentAt,
        erp_presale_sent_at: sentAt,
        customer: {
          ...(order.customer as any),
          _erpPresale: {
            ...((order.customer as any)?._erpPresale || {}),
            sellerCode: inputSellerCode,
            status: "PENDING",
            error: null,
            sentAt,
          },
        } as any,
      });
    } catch (err: any) {
      const errMsg = String(err?.message || "Erro ao enviar para a Pré-Venda do ERP.");
      setPresaleFeedbackByOrder((prev) => ({
        ...prev,
        [order.id]: {
          status: "ERROR",
          sellerCode: inputSellerCode,
          error: errMsg,
        },
      }));
      showLockToast(errMsg);
    } finally {
      setSendingPresaleOrderId(null);
    }
  };

  const getOrderPecInfo = (order: Order | null | undefined) => {
    if (!order) return { requested: false, cleanCpf: "", formattedCpf: "" };
    const cleanCpf = sanitizeCpf(
      order.customerCpf ?? order.customer_cpf ?? (order.customer as any)?.cpf ?? ""
    );
    const hasValid = cleanCpf.length === 11 && isValidCpf(cleanCpf);
    const requested = Boolean(
      (order.pecLoyaltyRequested ??
        order.pec_loyalty_requested ??
        (order.customer as any)?.pecLoyaltyRequested ??
        false) &&
        hasValid
    );
    return {
      requested,
      cleanCpf: requested ? cleanCpf : "",
      formattedCpf: requested ? formatCpf(cleanCpf) : "",
    };
  };

  const handleCopyAlpha7Cpf = async (orderId: string, cleanCpf: string) => {
    try {
      await navigator.clipboard.writeText(cleanCpf);
      setCopiedCpfOrderId(orderId);
      setTimeout(() => {
        setCopiedCpfOrderId((prev) => (prev === orderId ? null : prev));
      }, 2000);
    } catch (_) {}
  };

  useEffect(() => {
    if (!tenant?.id) return;
    const fetchPrescriptions = async () => {
      try {
        const headers: Record<string, string> = {};
        const localToken = localStorage.getItem('farmaflow_admin_token');
        if (localToken) {
          headers["Authorization"] = `Bearer ${localToken}`;
        } else {
          try {
            const rawSession = localStorage.getItem('ff_session');
            if (rawSession) {
              const parsed = JSON.parse(rawSession);
              if (parsed?.access_token) {
                headers["Authorization"] = `Bearer ${parsed.access_token}`;
              }
            }
          } catch (_) {}

          if (!headers["Authorization"]) {
            try {
              const { supabase } = await import("../services/supabase");
              const { data: { session } } = await supabase.auth.getSession();
              if (session?.access_token) {
                headers["Authorization"] = `Bearer ${session.access_token}`;
              }
            } catch (_) {}
          }
        }

        const res = await fetch(`/api/v1/tenants/${encodeURIComponent(tenant.id)}/prescriptions`, { headers });
        const contentType = res.headers.get("content-type") || "";
        if (!res.ok || !contentType.includes("application/json")) {
          return;
        }

        const data = await res.json();
        if (data && data.success && Array.isArray(data.data)) {
          const map: Record<string, string> = {};
          data.data.forEach((p: any) => {
            if (p && p.order_id && p.file_url) {
              map[p.order_id] = p.file_url;
            }
          });
          setPrescriptionsMap(map);
        }
      } catch (err) {
        console.warn("Could not fetch prescriptions for orders:", err);
      }
    };

    fetchPrescriptions();
  }, [tenant?.id]);

  const [livePdvMap, setLivePdvMap] = useState<
    Record<
      string,
      {
        status: OrderStatus;
        codigoPV?: string | number;
        codigoOrcamento?: string | number;
        codigoVendaInova?: string | number;
        erpError?: string;
      }
    >
  >({});

  const isPdvPreSaleEnabled = Boolean(
    (tenant as any)?.enablePdvPreSale || (tenant as any)?.enable_pdv_presale
  );

  const getEffectiveOrderStatus = (order: Order): OrderStatus => {
    if (isOrderDelivered(order)) {
      return "delivered";
    }
    const rawStatus = livePdvMap[order.id]?.status || order.status;
    if (
      !isPdvPreSaleEnabled &&
      (rawStatus === "enviado_ao_pdv" ||
        rawStatus === "impresso_no_pdv" ||
        rawStatus === "concluido_no_pdv" ||
        rawStatus === "pending_erp" ||
        rawStatus === "erro_integracao_pdv")
    ) {
      return "confirmed";
    }
    return rawStatus;
  };

  const formatDeliveredTime = (isoDate?: string): string => {
    if (!isoDate) return "";
    try {
      const d = new Date(isoDate);
      if (Number.isNaN(d.getTime())) return "";
      return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  };

  const getOrderPdvLabel = (order: Order): string => {
    const live = livePdvMap[order.id];
    const custPdv = (order.customer as any)?._pdv || {};
    const pv =
      live?.codigoPV ??
      order.codigoPV ??
      order.codigo_pv ??
      custPdv.codigoPV ??
      custPdv.codigoVenda ??
      (order.customer as any)?.codigoPV ??
      (order.customer as any)?.codigoVenda;
    const orc =
      live?.codigoOrcamento ??
      order.codigoOrcamento ??
      order.codigo_orcamento ??
      custPdv.codigoOrcamento ??
      (order.customer as any)?.codigoOrcamento;
    const cesta =
      custPdv.numeroCesta ??
      custPdv.cesta ??
      (order as any)?.numeroCesta ??
      (order as any)?.cesta ??
      (order.customer as any)?.numeroCesta ??
      (order.customer as any)?.cesta;
    const rawInova =
      live?.codigoVendaInova ??
      order.codigoVendaInova ??
      order.codigo_venda_inova ??
      custPdv.erpOrderId ??
      custPdv.codigoVendaInova ??
      (order.customer as any)?.erpOrderId ??
      (order.customer as any)?.codigoVendaInova;

    const rawStr = rawInova ? String(rawInova) : "";
    const cestaMatch = rawStr.match(/cesta\s*#?\s*(\d+)/i);
    const vendaMatch = rawStr.match(/(?:venda|pré-venda|pre-venda|pv)\s*#?\s*(\d+)/i);

    const finalCesta = cesta || (cestaMatch ? cestaMatch[1] : undefined);
    const finalVenda = pv || (vendaMatch ? vendaMatch[1] : undefined);

    if (finalCesta && finalVenda) {
      return `NO PDV (CESTA #${finalCesta} • VENDA #${finalVenda})`;
    }
    if (finalCesta && orc) {
      return `NO PDV (CESTA #${finalCesta} • VENDA #${orc})`;
    }
    if (finalCesta) {
      return `NO PDV (CESTA #${finalCesta})`;
    }
    if (rawInova && /cesta\s*#/i.test(rawStr)) {
      return `NO PDV (${rawStr.toUpperCase()})`;
    }
    if (finalVenda && orc && String(finalVenda) !== String(orc)) {
      return `NO PDV (VENDA #${finalVenda} • ORÇ #${orc})`;
    }
    if (finalVenda) {
      return `NO PDV (VENDA #${finalVenda})`;
    }
    if (rawInova && rawStr.toLowerCase().includes("pré-venda")) {
      return `NO PDV (${rawStr.toUpperCase()})`;
    }
    if (orc || rawInova) {
      return `NO PDV (VENDA #${orc || rawInova})`;
    }
    return "NO PDV (ENVIADO)";
  };

  const getCustomerAddressParts = (order: Order) => {
    const cust = (order.customer || {}) as any;
    const street = String(
      cust.realAddress || cust.address || cust.street || cust.logradouro || ""
    ).trim();
    const number = String(
      cust.addressNumber || cust.number || cust.numero || "S/N"
    ).trim();
    const complement = String(
      cust.realComplement || cust.complement || cust.complemento || ""
    ).trim();
    const reference = String(
      cust.reference || cust.referencia || cust.referencePoint || cust.pontoReferencia || ""
    ).trim();
    const neighborhood = String(
      cust.realNeighborhood || cust.neighborhood || cust.bairro || ""
    ).trim();
    const city = String(cust.city || cust.cidade || "").trim();
    const cep = String(cust.realCep || cust.cep || "").trim();

    return {
      street: street || "Endereço não informado",
      number: number || "S/N",
      complement,
      reference,
      neighborhood: neighborhood || "-",
      city: city || "-",
      cep: cep && cep.toLowerCase() !== "não informado" && cep.toLowerCase() !== "retirada" ? cep : "",
    };
  };

  const getOrderErpError = (order: Order): string | undefined => {
    const live = livePdvMap[order.id];
    const custPdv = (order.customer as any)?._pdv || {};
    return (
      live?.erpError ||
      order.erpError ||
      order.erp_error ||
      custPdv.erpError ||
      (order.customer as any)?.erpError ||
      undefined
    );
  };

  // Monitora em tempo real os pedidos em 'pending_erp' até que o Agente Local confirme a gravação no SQL Server
  useEffect(() => {
    if (!tenant?.id || !isPdvPreSaleEnabled) return;

    const hasPendingErp = (orders || []).some(
      (o) => (livePdvMap[o.id]?.status || o.status) === "pending_erp",
    );
    if (!hasPendingErp) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const headers: Record<string, string> = {};
        try {
          const { supabase } = await import("../services/supabase");
          const { data } = await supabase.auth.getSession();
          if (data?.session?.access_token) {
            headers.Authorization = `Bearer ${data.session.access_token}`;
          }
        } catch {}
        const res = await fetch(
          `/api/v1/tenants/${encodeURIComponent(tenant.id)}/orders?t=${Date.now()}`,
          { headers },
        );
        if (!res.ok || cancelled) return;
        const freshOrders = await res.json();
        if (!Array.isArray(freshOrders) || cancelled) return;

        for (const dbOrd of freshOrders) {
          if (!dbOrd || !dbOrd.id) continue;
          const localStatus = livePdvMap[dbOrd.id]?.status || orders.find((o) => o.id === dbOrd.id)?.status;
          if (localStatus === "pending_erp" && dbOrd.status !== "pending_erp") {
            const cust = dbOrd.customer || {};
            const pdvMeta = cust._pdv || {};
            const nextStatus = (dbOrd.status || "enviado_ao_pdv") as OrderStatus;
            const pv = pdvMeta.codigoPV ?? cust.codigoPV;
            const orc = pdvMeta.codigoOrcamento ?? cust.codigoOrcamento ?? dbOrd.codigo_venda_inova;
            const vInova = pdvMeta.codigoVendaInova ?? cust.codigoVendaInova ?? dbOrd.codigo_venda_inova;
            const errStr = pdvMeta.erpError ?? cust.erpError;

            setLivePdvMap((prev) => ({
              ...prev,
              [dbOrd.id]: {
                status: nextStatus,
                codigoPV: pv,
                codigoOrcamento: orc,
                codigoVendaInova: vInova,
                erpError: errStr,
              },
            }));

            onUpdateOrderCustomer(dbOrd.id, {
              status: nextStatus,
              codigoPV: pv,
              codigoOrcamento: orc,
              codigoVendaInova: vInova,
              erpError: errStr,
              customer: cust,
            });
          }
        }
      } catch (e) {
        // Silencioso durante o polling
      }
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tenant?.id, orders, livePdvMap, onUpdateOrderCustomer]);

  const sendOrderToInovafarmaErp = async (
    order: Order,
    showUiAlert = false,
    sellerCode?: string,
  ) => {
    const resolvedTenantId = order.tenantId || tenant?.id;
    if (!resolvedTenantId) return null;

    const cleanSellerCode = String(sellerCode ?? "").replace(/\D/g, "").trim();

    console.log(
      `[FarmaFlow Debug]: Enviando pedido ${order.id} para o PDV / Inovafarma (POST /api/integration/inovafarma/venda)...`,
    );

    const response = await fetch('/api/integration/inovafarma/venda', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        order_id: order.id,
        tenant_id: resolvedTenantId,
        sellerCode: cleanSellerCode || undefined,
      }),
    });

    const data = await response.json().catch(() => ({}));
    console.log(
      `[FarmaFlow Debug]: Resultado do envio ao ERP Inovafarma (pedido ${order.id} | HTTP ${response.status}):`,
      data,
    );

    if (!response.ok || data.success === false) {
      const detailedError = String(
        data.details || data.erpError || data.error || response.statusText || 'Falha ao enviar pedido ao ERP',
      ).slice(0, 2000);
      console.error(
        `[FarmaFlow ERP Inovafarma Error] Pedido ${order.id}:`,
        detailedError,
      );
      if (showUiAlert) {
        throw new Error(detailedError);
      }
    }

    return data;
  };

  const openPdvSellerModal = (order: Order) => {
    try {
      const saved = localStorage.getItem("farmaflow_last_seller_code") || "";
      setSellerCodeInput(saved);
    } catch {
      // ignore
    }
    setPdvSellerModalOrder(order);
  };

  const handleSendToPDV = async (order: Order, sellerCodeOverride?: string) => {
    try {
      const cleanSellerCode = String(
        sellerCodeOverride ?? sellerCodeInput ?? "",
      )
        .replace(/\D/g, "")
        .trim();
      try {
        localStorage.setItem("farmaflow_last_seller_code", cleanSellerCode);
      } catch {
        // ignore
      }

      setPdvSellerModalOrder(null);
      setSendingToPDV(order.id);
      setLivePdvMap((prev) => ({
        ...prev,
        [order.id]: {
          ...prev[order.id],
          status: "pending_erp",
          erpError: undefined,
        },
      }));

      const data = await sendOrderToInovafarmaErp(order, true, cleanSellerCode);

      if (data?.queuedForAgent || data?.mode === "agent_queue" || data?.status === "pending_erp") {
        setLivePdvMap((prev) => ({
          ...prev,
          [order.id]: {
            status: "pending_erp",
            erpError: undefined,
          },
        }));
        onUpdateOrderStatus(order.id, "pending_erp" as OrderStatus);
      } else {
        setLivePdvMap((prev) => ({
          ...prev,
          [order.id]: {
            status: "enviado_ao_pdv",
            codigoPV: data?.codigoPV,
            codigoOrcamento: data?.codigoOrcamento,
            codigoVendaInova: data?.erpOrderId || data?.codigoVendaInova,
            erpError: undefined,
          },
        }));
        onUpdateOrderStatus(order.id, "enviado_ao_pdv" as OrderStatus);
      }
    } catch (error: any) {
      console.error(error);
      const errMsg = String(error.message || "Falha ao enviar para o PDV").slice(0, 1000);
      setLivePdvMap((prev) => ({
        ...prev,
        [order.id]: {
          status: "erro_integracao_pdv",
          erpError: errMsg,
        },
      }));
      onUpdateOrderStatus(order.id, "erro_integracao_pdv" as OrderStatus);
    } finally {
      setSendingToPDV(null);
    }
  };

  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);

  const openPicker = (ref: React.RefObject<HTMLInputElement | null>) => {
    if (ref.current) {
      try {
        if ("showPicker" in ref.current) {
          (ref.current as any).showPicker();
        } else {
          (ref.current as any).focus();
          (ref.current as any).click();
        }
      } catch (e) {
        (ref.current as any).focus();
      }
    }
  };

  const safeDate = (dateStr: string) => {
    try {
      if (!dateStr) return "-";
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return "-";
      return d.toLocaleString("pt-BR");
    } catch (e) {
      return "-";
    }
  };

  const executeWhatsAppTrigger = async (order: Order) => {
    if (!tenant) return;
    const cleanPhone = order.customer.phone.replace(/\D/g, "");
    console.log(
      `[FarmaFlow Debug]: Disparando webhook para o pedido ${order.id} com status Em Rota/Enviado`,
    );

    try {
      const { supabase } = await import("../services/supabase");
      const {
        data: { session },
      } = await supabase.auth.getSession();

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (session) headers["Authorization"] = `Bearer ${session.access_token}`;

      const response = await fetch(
        `/api/v1/tenants/${tenant.id}/messages/whatsapp`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            orderId: order.id,
            customerName: order.customer.name,
            customerPhone: cleanPhone,
          }),
        },
      );

      if (!response.ok) {
        const err = await response.json().catch(() => null);
        console.error(
          "[FarmaFlow WhatsApp Error]:",
          "Status Code:",
          response.status,
          err,
        );
      } else {
        console.log(
          "[FarmaFlow Debug]: Resposta do Webhook WhatsApp:",
          await response.json(),
        );
      }
    } catch (e) {
      console.error("[FarmaFlow WhatsApp Error]:", e);
    }
  };

  const handleSendDeliveryNotification = async (order: Order) => {
    const cleanPhone = order.customer.phone.replace(/\D/g, "");
    const message = `Olá, ${order.customer.name}! 🛵 Seu pedido da Farmácia já foi separado e acabou de sair para entrega com o nosso motoboy. Em breve ele estará aí!`;

    // Opção A: Abrir nativo (Recomendado via App / Web)
    const waUrl = `https://wa.me/55${cleanPhone}?text=${encodeURIComponent(message)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");

    // Opção B: (Descomente se preferir via API background)
    /*
      executeWhatsAppTrigger(order);
      alert("Notificação solicitada via servidor!");
      */
  };

  const handleStatusChangeWrapper = (order: Order, newStatus: OrderStatus) => {
    if (isOrderLockedDelivered(order)) {
      showLockToast();
      return;
    }
    onUpdateOrderStatus(order.id, newStatus);
    if (newStatus === "enviado_ao_pdv") {
      sendOrderToInovafarmaErp(order, false).catch((err) => {
        console.error("[FarmaFlow ERP Inovafarma Error]:", err);
      });
      executeWhatsAppTrigger(order);
    } else if (newStatus === "dispatched" && order.status !== "dispatched") {
      sendOrderToInovafarmaErp(order, false).catch((err) => {
        console.error("[FarmaFlow ERP Inovafarma Error]:", err);
      });
      executeWhatsAppTrigger(order);
    }
  };

  // Debouncing for search
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchTerm]);

  const baseFilteredOrders = useMemo(() => {
    const term = debouncedSearchTerm.toLowerCase();

    // Deduplicate orders by ID to prevent key collisions
    const uniqueMap = new Map<string, Order>();
    (orders || []).forEach((order) => {
      if (order && order.id) {
        uniqueMap.set(order.id, order);
      }
    });
    const uniqueOrders = Array.from(uniqueMap.values());

    return uniqueOrders
      .filter((order) => {
        if (!order) return false;
        if (!order.date) return false;

        // Se for entregador, só vê pedidos em rota ainda não entregues
        if (isDelivererMode && (order.status !== "dispatched" || isOrderDelivered(order))) {
          return false;
        }

        const orderDateStr = order.date.split("T")[0];
        const customerName = order.customer?.name || "";
        const customerPhone = order.customer?.phone || "";
        const orderId = order.id || "";
        const pecInfo = getOrderPecInfo(order);
        const termDigits = debouncedSearchTerm.replace(/\D/g, "");

        const matchesSearch =
          customerName.toLowerCase().includes(term) ||
          orderId.toLowerCase().includes(term) ||
          customerPhone.includes(debouncedSearchTerm) ||
          (pecInfo.requested && termDigits.length >= 3 && pecInfo.cleanCpf.includes(termDigits));

        const matchesDate =
          (!startDate || orderDateStr >= startDate) &&
          (!endDate || orderDateStr <= endDate);

        return matchesSearch && matchesDate;
      })
      .sort((a, b) => {
        const dateA = a.date ? new Date(a.date).getTime() : 0;
        const dateB = b.date ? new Date(b.date).getTime() : 0;
        return dateB - dateA;
      });
  }, [orders, debouncedSearchTerm, startDate, endDate, isDelivererMode]);

  const statusCounts = useMemo(() => {
    const counts = {
      all: baseFilteredOrders.length,
      pending: 0,
      confirmed: 0,
      dispatched: 0,
      delivered: 0,
      cancelled: 0,
    };
    for (const order of baseFilteredOrders) {
      if (isOrderDelivered(order)) {
        counts.delivered += 1;
      } else if (order.status === "cancelled") {
        counts.cancelled += 1;
      } else if (order.status === "dispatched") {
        counts.dispatched += 1;
      } else if (order.status === "confirmed") {
        counts.confirmed += 1;
      } else if (order.status === "pending") {
        counts.pending += 1;
      }
    }
    return counts;
  }, [baseFilteredOrders]);

  const filteredOrders = useMemo(() => {
    if (statusFilter === "all") return baseFilteredOrders;
    return baseFilteredOrders.filter((order) => {
      const delivered = isOrderDelivered(order);
      if (statusFilter === "delivered") {
        return delivered;
      }
      if (statusFilter === "dispatched") {
        return !delivered && order.status === "dispatched";
      }
      if (statusFilter === "cancelled") {
        return order.status === "cancelled";
      }
      return !delivered && order.status === statusFilter;
    });
  }, [baseFilteredOrders, statusFilter]);

  const oldOrdersCount = useMemo(() => {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    return (orders || []).filter(
      (o) => o.date && !isOrderLockedDelivered(o) && new Date(o.date) < thirtyDaysAgo,
    ).length;
  }, [orders]);

  const handleEditOrder = (order: Order) => {
    if (isOrderLockedDelivered(order)) {
      showLockToast();
      return;
    }
    try {
      setEditingOrder(JSON.parse(JSON.stringify(order)));
    } catch (e) {
      console.error("Erro ao clonar pedido:", e);
    }
  };

  const recalculateOrderTotals = (items: any[], appliedCouponCode?: string) => {
    const subtotal = items.reduce(
      (acc, curr) => acc + calculateItemTotal(curr, promotions, matrizProducts, tenant?.id, items),
      0,
    );

    let discount = 0;
    if (appliedCouponCode) {
      const couponCode = appliedCouponCode.trim().toUpperCase();
      const appliedCoupon = coupons.find((c) => c.code === couponCode);
      if (appliedCoupon && appliedCoupon.isActive) {
        if (
          appliedCoupon?.couponScope === "GLOBAL" &&
          appliedCoupon?.minPurchaseValue &&
          subtotal < appliedCoupon.minPurchaseValue
        ) {
          // Invalidated by subtotal drop
        } else {
          let applicableTotal = 0;
          if (
            appliedCoupon?.targetType === "ALL" ||
            appliedCoupon?.couponScope === "GLOBAL"
          ) {
            applicableTotal = subtotal;
          } else {
            applicableTotal = items.reduce((acc, item) => {
              let isApplicable = checkProductMatchesRule(appliedCoupon, item, matrizProducts, tenant?.id);

              if (isApplicable) {
                return acc + calculateItemTotal(item, promotions, matrizProducts, tenant?.id, items);
              }
              return acc;
            }, 0);
          }
          if (applicableTotal > 0) {
            if (appliedCoupon?.discountType === "PERCENTAGE") {
              discount =
                applicableTotal * ((appliedCoupon?.discountValue || 0) / 100);
            } else {
              discount = Math.min(
                appliedCoupon?.discountValue || 0,
                applicableTotal,
              );
            }
          }
        }
      }
    }

    return {
      couponDiscount: discount,
      total: Math.max(0, subtotal - discount),
    };
  };

  const updateEditingItemQty = (index: number, delta: number) => {
    setEditingOrder((prev) => {
      if (!prev) return null;
      const items = [...(prev.items || [])];
      const item = items[index];
      if (!item) return prev;

      const newQty = (item.quantity || 0) + delta;

      if (newQty <= 0) {
        if (confirm("Remover este item do pedido?")) {
          items.splice(index, 1);
        } else {
          return prev;
        }
      } else {
        items[index] = { ...item, quantity: newQty };
      }

      const { couponDiscount, total } = recalculateOrderTotals(
        items,
        prev.appliedCoupon,
      );
      return {
        ...prev,
        items,
        couponDiscount,
        total: parseFloat(total.toFixed(2)),
      };
    });
  };

  const updateEditingItemPrice = (index: number, newPrice: number) => {
    setEditingOrder((prev) => {
      if (!prev) return null;
      const items = [...(prev.items || [])];
      if (!items[index]) return prev;

      items[index] = { ...items[index], price: newPrice };

      const { couponDiscount, total } = recalculateOrderTotals(
        items,
        prev.appliedCoupon,
      );
      return {
        ...prev,
        items,
        couponDiscount,
        total: parseFloat(total.toFixed(2)),
      };
    });
  };

  const removeEditingItem = (e: React.MouseEvent, index: number) => {
    e.stopPropagation();
    if (!confirm("Deseja realmente remover este item do pedido?")) return;

    setEditingOrder((prev) => {
      if (!prev) return null;
      const items = (prev.items || []).filter((_, i) => i !== index);
      const { couponDiscount, total } = recalculateOrderTotals(
        items,
        prev.appliedCoupon,
      );
      return {
        ...prev,
        items,
        couponDiscount,
        total: parseFloat(total.toFixed(2)),
      };
    });
  };

  const handleSaveEdit = () => {
    if (editingOrder) {
      const liveOrder = (orders || []).find((o) => o.id === editingOrder.id);
      if (isOrderLockedDelivered(liveOrder) || isOrderLockedDelivered(editingOrder)) {
        setEditingOrder(null);
        showLockToast();
        return;
      }
      if (!editingOrder.items || editingOrder.items.length === 0) {
        alert("O pedido não pode ficar sem itens.");
        return;
      }
      onUpdateOrderCustomer(editingOrder.id, editingOrder);
      setEditingOrder(null);
    }
  };

  const handleDeleteOrder = (orderOrId: Order | string) => {
    const targetId = typeof orderOrId === "string" ? orderOrId : orderOrId.id;
    const targetOrder =
      typeof orderOrId === "string"
        ? (orders || []).find((o) => o.id === orderOrId)
        : orderOrId;
    if (targetOrder && isOrderLockedDelivered(targetOrder)) {
      showLockToast();
      return;
    }
    setDeleteTargetId(targetId);
  };

  const confirmDelete = () => {
    if (deleteTargetId) {
      const targetOrder = (orders || []).find((o) => o.id === deleteTargetId);
      if (targetOrder && isOrderLockedDelivered(targetOrder)) {
        setDeleteTargetId(null);
        showLockToast();
        return;
      }
      onDeleteOrder(deleteTargetId);
      setDeleteTargetId(null);
    }
  };

  const handleCleanupClick = () => {
    if (oldOrdersCount === 0) {
      alert("Não há pedidos antigos para excluir.");
      return;
    }
    setShowCleanupModal(true);
  };
  const confirmCleanup = () => {
    onCleanupOldOrders();
    setShowCleanupModal(false);
  };

  const handleGenerateDocument = (
    order: Order,
    type: "RECIBO" | "ORÇAMENTO",
  ) => {
    if (!tenant) return;
    const docWindow = window.open("", "_blank", "width=800,height=600");
    if (!docWindow) return alert("Habilite pop-ups para imprimir o documento.");

    const logoHtml = tenant.logo
      ? `<img src="${tenant.logo}" style="max-height: 80px; display: block; margin: 0 auto;" referrerPolicy="no-referrer">`
      : "";
    const itemsHtml = order.items
      .map(
        (item) => `
        <tr>
            <td style="padding: 8px; border-bottom: 1px solid #eee;">${item.quantity}x</td>
            <td style="padding: 8px; border-bottom: 1px solid #eee;">${item.name}</td>
            <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">R$ ${calculateItemTotal(item, promotions, matrizProducts, tenant?.id, order.items).toFixed(2)}</td>
        </tr>
      `,
      )
      .join("");

    const validityHtml =
      type === "ORÇAMENTO"
        ? `<p style="margin: 10px 0 0 0; font-size: 12px; color: #d97706; font-weight: bold;">Validade deste orçamento: 7 dias a partir da data de emissão.</p>`
        : "";

    const html = `
        <html>
        <head>
            <title>${type} #${order.id}</title>
            <style>
                body { font-family: 'Helvetica', sans-serif; padding: 40px; color: #333; font-size: 14px; }
                .header { text-align: center; margin-bottom: 40px; }
                .company-name { font-size: 24px; font-weight: bold; margin: 10px 0 5px 0; text-transform: uppercase; }
                .company-info { font-size: 12px; color: #666; line-height: 1.4; }
                .section-title { font-weight: bold; border-bottom: 2px solid #000; padding-bottom: 5px; margin: 20px 0 10px 0; text-transform: uppercase; font-size: 12px; }
                .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
                .row { display: flex; justify-content: space-between; margin-bottom: 5px; }
                table { width: 100%; border-collapse: collapse; margin-top: 10px; }
                th { text-align: left; border-bottom: 2px solid #ddd; padding: 8px; font-size: 12px; text-transform: uppercase; }
                .total-row { font-size: 18px; font-weight: bold; text-align: right; margin-top: 20px; padding-top: 10px; border-top: 2px solid #000; }
                .footer { margin-top: 60px; text-align: center; font-size: 12px; color: #888; }
                .signature-box { margin-top: 50px; display: flex; justify-content: space-between; gap: 40px; }
                .signature-line { border-top: 1px solid #000; flex: 1; text-align: center; padding-top: 10px; font-size: 12px; font-weight: bold; }
            </style>
        </head>
        <body>
            <div class="header">
                ${logoHtml}
                <div class="company-name">${tenant.name}</div>
                <div class="company-info">
                    ${tenant.cnpj ? `CNPJ: ${tenant.cnpj}<br>` : ""}
                    ${tenant.fullAddress ? `${tenant.fullAddress}<br>` : ""}
                    ${tenant.corporateEmail ? `Email: ${tenant.corporateEmail} | ` : ""} Tel: ${tenant.whatsapp}
                </div>
            </div>

            <div style="text-align: center; margin-bottom: 30px;">
                <h2 style="margin: 0; text-transform: uppercase;">${type === "RECIBO" ? "Recibo de Venda" : "Orçamento de Venda"}</h2>
                <p style="margin: 5px 0 0 0; font-weight: bold;">Pedido #${order.id}</p>
                <p style="margin: 0; font-size: 12px; color: #666;">Data de Emissão: ${new Date().toLocaleString("pt-BR")}</p>
                ${validityHtml}
            </div>

            <div class="section-title">Dados do Cliente</div>
            <div class="grid">
                <div>
                    <div class="row"><span>Nome:</span> <strong>${order.customer?.name}</strong></div>
                    <div class="row"><span>Telefone:</span> <strong>${order.customer?.phone}</strong></div>
                    ${(() => {
                      const pec = getOrderPecInfo(order);
                      if (!pec.requested) return "";
                      const progName = String(tenant?.pecLoyaltyName || DEFAULT_PEC_LOYALTY_NAME)
                        .replace(/&/g, "&amp;")
                        .replace(/</g, "&lt;")
                        .replace(/>/g, "&gt;")
                        .replace(/"/g, "&quot;");
                      return `<div class="row"><span>${progName} (CPF):</span> <strong>${pec.formattedCpf}</strong></div>
                              <div class="row" style="color: #92400e; font-size: 11px;"><span>Alpha7 / PEC:</span> <strong>Aplicar desconto PEC no PDV e confirmar valor final no WhatsApp</strong></div>`;
                    })()}
                </div>
                <div>
                    ${order.deliveryMode === "pickup" ? 
                      `<div class="row"><strong style="font-size: 16px;">RETIRADA NA LOJA</strong></div>` : 
                      `<div class="row"><span>Endereço:</span> <strong>${order.customer?.address || "N/A"}, ${order.customer?.addressNumber || ""}</strong></div>
                       <div class="row"><span>Cidade:</span> <strong>${order.customer?.neighborhood} - ${order.customer?.city}</strong></div>`
                    }
                </div>
            </div>

            <div class="section-title">Itens do Documento</div>
            <table>
                <thead>
                    <tr>
                        <th width="10%">Qtd</th>
                        <th width="60%">Descrição</th>
                        <th width="30%" style="text-align: right;">Total</th>
                    </tr>
                </thead>
                <tbody>
                    ${itemsHtml}
                </tbody>
            </table>

            <div class="total-row">
                ${order.appliedCoupon ? `<div style="font-size: 14px; font-weight: normal; margin-bottom: 5px; color: #10b981;">Cupom Aplicado: ${order.appliedCoupon}</div>` : ""}
                Valor Total: R$ ${order.total.toFixed(2)}
            </div>
            <div style="text-align: right; font-size: 12px; margin-top: 5px;">
                Condição de Pagamento: <strong>${(() => {
                  const pix = getOrderPixPaymentState(order);
                  return pix.isPix ? pix.badgeLabel : (order.customer?.paymentMethod || "Pix");
                })()}</strong>
            </div>

            ${
              order.observation
                ? `
            <div class="section-title">Observações</div>
            <p>${order.observation}</p>
            `
                : ""
            }

            <div class="signature-box">
                <div class="signature-line">
                    Assinatura do Responsável
                </div>
                <div class="signature-line">
                    Assinatura do Cliente
                </div>
            </div>

            <div class="footer">
                Documento sem valor fiscal. Emitido pelo sistema FarmaFlow AI.
            </div>
            
            <script>
                window.onload = function() { window.print(); }
            </script>
        </body>
        </html>
      `;

    docWindow.document.write(html);
    docWindow.document.close();
  };

  const handleReceiptUpload = (
    e: React.ChangeEvent<HTMLInputElement>,
    order: Order,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024)
      return alert("Arquivo muito grande. Máximo 2MB.");

    const reader = new FileReader();
    reader.onload = (evt) => {
      if (evt.target?.result) {
        onUpdateOrderCustomer(order.id, {
          receiptFile: evt.target.result as string,
        });
        alert("Documento anexado com sucesso!");
      }
    };
    reader.readAsDataURL(file);
  };

  const getStatusBadge = (status: string, order?: Order) => {
    if (status === "delivered" || (order && isOrderDelivered(order))) {
      const deliveredTime = formatDeliveredTime(getOrderDeliveredAt(order));
      const courierName = getOrderCourierName(order);
      const detailParts = [
        deliveredTime ? `Entregue às ${deliveredTime}` : "",
        courierName || "",
      ].filter(Boolean);

      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="bg-emerald-600 text-white px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-emerald-700 shadow-sm whitespace-nowrap">
            <Check size={11} strokeWidth={3} /> Entregue
          </span>
          {detailParts.length > 0 && (
            <span className="bg-emerald-50 text-emerald-800 px-2.5 py-1 rounded-full text-[10px] font-bold border border-emerald-200 whitespace-nowrap">
              {detailParts.join(" • ")}
            </span>
          )}
        </div>
      );
    }

    switch (status) {
      case "confirmed":
        return (
          <span className="bg-blue-100 text-blue-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-blue-200">
            <CheckCircle size={10} /> Confirmado
          </span>
        );
      case "dispatched":
        return (
          <span className="bg-emerald-100 text-emerald-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-emerald-200">
            <Package size={10} /> Em Rota
          </span>
        );
      case "cancelled":
        return (
          <span className="bg-red-100 text-red-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-red-200">
            <XCircle size={10} /> Cancelado
          </span>
        );
      case "pending_erp":
        return (
          <span className="bg-indigo-100 text-indigo-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1.5 w-fit border border-indigo-200">
            <span className="animate-spin border-2 border-indigo-600 border-t-transparent rounded-full w-2.5 h-2.5"></span>
            Enviando para o PDV...
          </span>
        );
      case "enviado_ao_pdv":
        return (
          <span className="bg-emerald-100 text-emerald-800 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1.5 w-fit border border-emerald-300 whitespace-nowrap">
            <CheckCircle size={11} className="shrink-0" />{" "}
            <span>{order ? getOrderPdvLabel(order) : "NO PDV"}</span>
          </span>
        );
      case "impresso_no_pdv":
      case "concluido_no_pdv":
        return (
          <span className="bg-emerald-100 text-emerald-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1.5 w-fit border border-emerald-200 whitespace-nowrap">
            <CheckCircle size={11} className="shrink-0" />{" "}
            <span>{order ? getOrderPdvLabel(order) : "CONCLUÍDO NO PDV"}</span>
          </span>
        );
      case "erro_integracao_pdv":
        return (
          <span className="bg-orange-100 text-orange-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-orange-200">
            <AlertTriangle size={10} /> Erro PDV
          </span>
        );
      default:
        return (
          <span className="bg-amber-100 text-amber-700 px-3 py-1.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 w-fit border border-amber-200">
            <Clock size={10} /> Pendente
          </span>
        );
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500 px-4 md:px-0">
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 bg-white p-6 rounded-[2rem] shadow-sm border border-gray-100">
        <div className="space-y-3">
          <div>
            <h2 className="text-2xl font-black text-gray-900 tracking-tight">
              Gerenciar Pedidos
            </h2>
            <p className="text-gray-500 text-sm font-medium">
              {filteredOrders.length} pedidos encontrados
            </p>
          </div>
          <OrderAudioControls
            onTestOrderAlert={onTestOrderAlert}
            audioBlocked={audioBlocked}
            soundType={tenant?.notificationSound}
            soundVolume={tenant?.notificationVolume}
          />
        </div>

        <div className="flex flex-col md:flex-row gap-4 w-full lg:w-auto items-stretch md:items-center">
          <button
            onClick={handleCleanupClick}
            className="flex items-center justify-center gap-2 px-4 py-3 bg-red-50 text-red-600 rounded-2xl font-bold text-xs hover:bg-red-100 transition-colors border border-red-100 active:scale-95"
          >
            <Archive size={16} />{" "}
            <span className="whitespace-nowrap">Limpar Antigos</span>
          </button>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-gray-50 p-1.5 rounded-2xl border border-gray-100 shadow-inner">
            <div
              className="flex items-center gap-3 px-3 py-2 bg-white rounded-xl border-2 border-transparent cursor-pointer hover:border-emerald-500 transition-all shadow-sm w-full sm:w-auto"
              onClick={() => openPicker(startInputRef)}
            >
              <CalendarDays size={18} className="text-emerald-600 shrink-0" />
              <div className="flex flex-col flex-1">
                <span className="text-[9px] font-black text-gray-400 uppercase leading-none mb-0.5">
                  De
                </span>
                <input
                  ref={startInputRef}
                  type="date"
                  style={{ colorScheme: "light" }}
                  className="bg-transparent text-[10px] font-black text-gray-800 outline-none w-full sm:w-[100px] uppercase cursor-pointer"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
            </div>
            <span className="hidden sm:inline text-[9px] font-black text-gray-300">
              →
            </span>
            <div
              className="flex items-center gap-3 px-3 py-2 bg-white rounded-xl border-2 border-transparent cursor-pointer hover:border-emerald-500 transition-all shadow-sm w-full sm:w-auto"
              onClick={() => openPicker(endInputRef)}
            >
              <CalendarDays size={18} className="text-emerald-600 shrink-0" />
              <div className="flex flex-col flex-1">
                <span className="text-[9px] font-black text-gray-400 uppercase leading-none mb-0.5">
                  Até
                </span>
                <input
                  ref={endInputRef}
                  type="date"
                  style={{ colorScheme: "light" }}
                  className="bg-transparent text-[10px] font-black text-gray-800 outline-none w-full sm:w-[100px] uppercase cursor-pointer"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            </div>
            {(startDate || endDate) && (
              <button
                onClick={() => {
                  setStartDate("");
                  setEndDate("");
                }}
                className="p-2.5 bg-red-50 text-red-500 hover:bg-red-100 rounded-xl transition-all border border-red-100 w-full sm:w-auto flex justify-center"
              >
                <X size={18} />
              </button>
            )}
          </div>

          <div className="relative group flex-1 md:w-64">
            <Search
              className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-emerald-500 transition-colors"
              size={18}
            />
            <input
              type="text"
              placeholder="Buscar cliente ou ID..."
              className="w-full pl-12 pr-4 py-3 bg-gray-50 border-2 border-transparent rounded-2xl outline-none focus:bg-white focus:border-emerald-500 transition-all font-bold text-sm text-gray-900"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap bg-white p-2 rounded-3xl border border-gray-100 shadow-sm gap-2 w-full max-w-full">
        {(
          ["all", "pending", "confirmed", "dispatched", "delivered", "cancelled"] as const
        ).map((status) => {
          const count = statusCounts[status];
          const label =
            status === "all"
              ? "Ver Todos"
              : status === "pending"
                ? "Pendentes"
                : status === "confirmed"
                  ? "Confirmados"
                  : status === "dispatched"
                    ? "Enviados"
                    : status === "delivered"
                      ? "Entregues"
                      : "Cancelados";
          const isActive = statusFilter === status;
          return (
            <button
              key={status}
              onClick={() => setStatusFilter(status as any)}
              className={`flex-1 sm:flex-none px-4 md:px-5 py-2.5 rounded-2xl text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap border-2 text-center flex items-center justify-center gap-1.5 ${isActive ? "bg-emerald-600 border-emerald-600 text-white shadow-lg" : "bg-transparent border-transparent text-gray-400 hover:text-gray-600 hover:bg-gray-50"}`}
            >
              <span>{label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[9px] font-black leading-none ${isActive ? "bg-white/20 text-white" : status === "delivered" && count > 0 ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-4 pb-10">
        {filteredOrders.length > 0 ? (
          filteredOrders.map((order) => {
            const isLockedDelivered = isOrderLockedDelivered(order);
            const isPendingLongTime =
              !isLockedDelivered &&
              order.status === "pending" &&
              new Date().getTime() - new Date(order.date).getTime() >
                30 * 60 * 1000;

            return (
              <div
                key={order.id}
                className={`bg-white p-6 rounded-[2.5rem] shadow-sm border ${order.prescriptionStatus === "REJECTED" ? "border-red-500 bg-red-50 opacity-80" : isPendingLongTime ? "border-red-300 bg-red-50/20" : "border-gray-100"} hover:shadow-xl transition-all group overflow-hidden`}
              >
                <div className="flex flex-col lg:flex-row justify-between gap-6 items-stretch">
                  <div className="flex-1 min-w-0 space-y-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest bg-gray-50 px-2 py-1 rounded-md whitespace-nowrap">
                        ID: {order.id}
                      </span>
                      <span className="text-[10px] font-bold text-gray-400 whitespace-nowrap">
                        {safeDate(order.date)}
                      </span>
                      {getStatusBadge(getEffectiveOrderStatus(order), order)}
                      {(() => {
                        const originMeta = getOrderOriginMeta(
                          order.origin || (order.customer as any)?.orderOrigin,
                        );
                        return (
                          <span
                            title={`Origem do pedido: ${originMeta.label}`}
                            className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-md border whitespace-nowrap ${originMeta.badgeClass}`}
                          >
                            {originMeta.label}
                          </span>
                        );
                      })()}
                      {isPendingLongTime && (
                        <span className="text-[10px] font-black text-red-600 bg-red-100 px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap">
                          <AlertTriangle size={12} /> Pendente há muito tempo
                        </span>
                      )}
                      
                      {order.prescriptionStatus === "PENDING" && (
                        <span className="text-[10px] font-black text-amber-700 bg-amber-100 px-2 py-1 rounded-md flex items-center gap-1 border border-amber-200 whitespace-nowrap">
                          Receita em análise
                        </span>
                      )}
                      {order.prescriptionStatus === "APPROVED" && (
                        <span className="text-[10px] font-black text-emerald-700 bg-emerald-100 px-2 py-1 rounded-md flex items-center gap-1 border border-emerald-200 whitespace-nowrap">
                          Receita Aprovada
                        </span>
                      )}
                      {order.prescriptionStatus === "REJECTED" && (
                        <span className="text-[10px] font-black text-red-700 bg-red-100 px-2 py-1 rounded-md flex items-center gap-1 border border-red-200 whitespace-nowrap">
                          Receita Reprovada
                        </span>
                      )}
                      {(order.receiptFile || prescriptionsMap[order.id]) && (
                        <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-1 rounded-md flex items-center gap-1 border border-blue-100 whitespace-nowrap">
                          <FileText size={12} /> Receita Anexada
                        </span>
                      )}
                      {getOrderPecInfo(order).requested && (
                        <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-2.5 py-1 rounded-md flex items-center gap-1 border border-amber-300 whitespace-nowrap">
                          <Tag size={12} /> PEC / FIDELIDADE
                        </span>
                      )}
                      {isErpPresaleEnabled && !isDelivererMode && (() => {
                        const erpInfo = getOrderErpPresaleInfo(order);
                        if (erpInfo.status === "PENDING" || erpInfo.status === "PROCESSING") {
                          return (
                            <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-2.5 py-1 rounded-md flex items-center gap-1.5 border border-amber-300 whitespace-nowrap">
                              <Clock size={11} className="shrink-0" />
                              <span>Na fila do ERP...</span>
                              {erpInfo.sellerCode && (
                                <span className="opacity-80">• Vend. {erpInfo.sellerCode}</span>
                              )}
                            </span>
                          );
                        }
                        if (erpInfo.status === "SYNCED") {
                          return (
                            <span className="text-[10px] font-black text-emerald-800 bg-emerald-100 px-2.5 py-1 rounded-md flex items-center gap-1.5 border border-emerald-300 whitespace-nowrap">
                              <CheckCircle size={11} className="shrink-0" />
                              <span>
                                Pré-Venda ERP #{erpInfo.presaleNumber || "OK"}
                              </span>
                              {erpInfo.sellerCode && (
                                <span className="opacity-80">• Vend. {erpInfo.sellerCode}</span>
                              )}
                            </span>
                          );
                        }
                        if (erpInfo.status === "ERROR") {
                          return (
                            <span
                              title={erpInfo.errorMsg || "Falha ao sincronizar com o ERP"}
                              className="text-[10px] font-black text-red-700 bg-red-100 px-2.5 py-1 rounded-md flex items-center gap-1 border border-red-300 whitespace-nowrap"
                            >
                              <AlertTriangle size={11} className="shrink-0" />
                              <span>Erro ERP</span>
                            </span>
                          );
                        }
                        return null;
                      })()}
                    </div>

                    <div className="min-w-0">
                      <h3 className="text-xl font-black text-gray-900 break-normal">
                        {order.customer?.name || "Cliente sem nome"}
                      </h3>
                      <div className="flex items-center gap-2 text-emerald-600 text-xs font-black mt-1">
                        <Phone size={14} className="shrink-0" />{" "}
                        <span>{order.customer?.phone || "-"}</span>
                      </div>
                    </div>

                    {(() => {
                      const pec = getOrderPecInfo(order);
                      if (!pec.requested) return null;
                      const programTitle =
                        String(tenant?.pecLoyaltyName || "").trim() || DEFAULT_PEC_LOYALTY_NAME;
                      return (
                        <div className="w-full max-w-2xl bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="p-1.5 bg-amber-100 text-amber-800 rounded-lg shrink-0">
                                <Tag size={14} />
                              </span>
                              <div className="min-w-0">
                                <p className="text-[10px] font-black uppercase tracking-wider text-amber-800">
                                  {programTitle} • Alpha7
                                </p>
                                <p className="text-sm font-black text-gray-900 tracking-wide">
                                  CPF: {pec.formattedCpf}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopyAlpha7Cpf(order.id, pec.cleanCpf)}
                              className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-[11px] font-black flex items-center gap-1.5 transition-all active:scale-95 shrink-0"
                              title="Copiar CPF sem pontuação (11 dígitos para Alpha7)"
                            >
                              {copiedCpfOrderId === order.id ? (
                                <>
                                  <Check size={13} className="text-emerald-600" />
                                  <span>CPF Copiado!</span>
                                </>
                              ) : (
                                <>
                                  <Copy size={13} />
                                  <span>Copiar CPF (Alpha7)</span>
                                </>
                              )}
                            </button>
                          </div>
                          <p className="text-[11px] font-semibold text-amber-900/90 leading-snug">
                            Aplicar desconto PEC no sistema (Alpha7) e confirmar o valor final atualizado no WhatsApp antes da entrega.
                          </p>
                        </div>
                      );
                    })()}

                    <div className="w-full max-w-2xl bg-gray-50/80 p-4 rounded-2xl border border-gray-100 flex items-start gap-3">
                      <div className="p-2 bg-white rounded-xl text-gray-400 shadow-sm border border-gray-50 shrink-0">
                        <MapPin size={16} />
                      </div>
                      <div className="text-sm text-gray-700 font-bold leading-relaxed flex-1 min-w-0 break-normal">
                        {order.deliveryMode === "pickup" ? (
                          <span className="bg-blue-100 text-blue-800 font-black px-2 py-1 rounded-md text-xs uppercase tracking-wider border border-blue-200 inline-block">
                            Retirada na Loja
                          </span>
                        ) : (
                          (() => {
                            const addr = getCustomerAddressParts(order);
                            return (
                              <div className="space-y-0.5">
                                <p className="text-gray-800 font-extrabold">
                                  {addr.street}, {addr.number}
                                  {addr.complement ? ` — ${addr.complement}` : ""}
                                </p>
                                <p className="text-gray-600 font-bold">
                                  {addr.neighborhood}, {addr.city}
                                  {addr.cep ? ` • CEP: ${addr.cep}` : ""}
                                </p>
                                {addr.reference && (
                                  <p className="text-xs text-gray-500 font-semibold">
                                    Ref.: {addr.reference}
                                  </p>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </div>
                    </div>
                    {order.observation && (
                      <div className="w-full max-w-2xl bg-yellow-50 p-3 rounded-xl border border-yellow-100 text-xs text-yellow-800 font-medium flex items-start gap-2">
                        <FileText size={14} className="mt-0.5 shrink-0" />{" "}
                        <span className="flex-1 min-w-0 break-normal">{order.observation}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => setViewingOrder(order)}
                        className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 whitespace-nowrap shrink-0"
                      >
                        <Eye size={14} className="shrink-0" /> Ver Detalhes
                      </button>
                      {!isDelivererMode && !isLockedDelivered && (
                        <button
                          onClick={() => handleEditOrder(order)}
                          className="px-4 py-2 bg-blue-50 hover:bg-blue-100 text-blue-600 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 border border-blue-100 whitespace-nowrap shrink-0"
                        >
                          <Edit3 size={14} className="shrink-0" /> Editar
                        </button>
                      )}
                      {!isDelivererMode && !isLockedDelivered && (
                        <button
                          onClick={() => handleDeleteOrder(order)}
                          className="px-4 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 border border-red-100 whitespace-nowrap shrink-0"
                        >
                          <Trash2 size={14} className="shrink-0" /> Excluir
                        </button>
                      )}

                      {isPendingLongTime && order.customer?.phone && (
                        <a
                          href={`https://wa.me/55${order.customer.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`Olá ${order.customer.name}, vimos que você iniciou um pedido de ${order.items[0]?.name}${order.items.length > 1 ? " e outros itens" : ""}. Teve alguma dúvida com o PIX? Posso te ajudar?`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-4 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 shadow-sm whitespace-nowrap shrink-0"
                        >
                          <Phone size={14} className="shrink-0" /> Recuperar Venda (WhatsApp)
                        </a>
                      )}

                      {!isOrderDelivered(order) &&
                        order.status === "dispatched" &&
                        order.customer?.phone && (
                          <button
                            onClick={() =>
                              handleSendDeliveryNotification(order)
                            }
                            className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 shadow-sm whitespace-nowrap shrink-0"
                          >
                            <span>🛵</span> Notificar Entrega (WhatsApp)
                          </button>
                        )}

                      {tenant?.deliveryHubEnabled === true &&
                        !isDelivererMode &&
                        !isOrderDelivered(order) &&
                        order.deliveryMode !== "pickup" &&
                        order.status !== "cancelled" &&
                        order.status !== "dispatched" &&
                        (order.readyForPickupAt || order.ready_for_pickup_at ? (
                          <span className="px-3.5 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 whitespace-nowrap shrink-0">
                            <CheckCircle size={14} className="shrink-0" />
                            Pronto p/ Coleta ·{" "}
                            {new Date(
                              String(order.readyForPickupAt || order.ready_for_pickup_at),
                            ).toLocaleTimeString("pt-BR", {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={markingReadyOrderId === order.id}
                            onClick={() => void handleMarkReadyForPickup(order)}
                            className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 active:scale-95 shadow-sm whitespace-nowrap shrink-0 disabled:opacity-50"
                          >
                            <Package size={14} className="shrink-0" />
                            {markingReadyOrderId === order.id
                              ? "Marcando..."
                              : "Pronto p/ Coleta"}
                          </button>
                        ))}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between items-stretch lg:items-end gap-6 shrink-0">
                    <div className="text-left lg:text-right bg-emerald-50/30 p-4 rounded-3xl border border-emerald-50/50">
                      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">
                        Total do Pedido
                      </p>
                      <p className="text-3xl font-black text-emerald-600 tracking-tight whitespace-nowrap">
                        R$ {(order.total || 0).toFixed(2)}
                      </p>
                      <div className="flex flex-wrap items-center lg:justify-end gap-1.5 text-[10px] text-gray-500 font-black uppercase mt-1">
                        <span className="bg-white px-2 py-0.5 rounded-md border border-gray-100 whitespace-nowrap">
                          {(order.items || []).length} ITENS
                        </span>
                        {(() => {
                          const pix = getOrderPixPaymentState(order);
                          if (pix.isPix && pix.isOnDelivery) {
                            return (
                              <span className="bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-md whitespace-nowrap">
                                PIX NA ENTREGA • COBRAR R$ {(order.total || 0).toFixed(2).replace(".", ",")}
                              </span>
                            );
                          }
                          if (pix.isPix && pix.isPaid) {
                            return (
                              <span className="bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-md whitespace-nowrap">
                                PIX • PAGO
                              </span>
                            );
                          }
                          return (
                            <span className="bg-white px-2 py-0.5 rounded-md border border-gray-100 whitespace-nowrap">
                              {order.customer?.paymentMethod || "PIX"}
                            </span>
                          );
                        })()}
                      </div>
                      {!isDelivererMode &&
                        order.status !== "cancelled" &&
                        getOrderPixPaymentState(order).isOnDelivery && (
                          <div className="mt-2 flex lg:justify-end">
                            <button
                              type="button"
                              disabled={markingPixPaidOrderId === order.id}
                              onClick={() => void handleMarkPixAsPaid(order)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center gap-1 transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                              title="Confirmar recebimento do comprovante Pix no WhatsApp"
                            >
                              <CheckCircle size={12} />
                              {markingPixPaidOrderId === order.id
                                ? "Salvando..."
                                : "Marcar Pix como Pago"}
                            </button>
                          </div>
                        )}
                    </div>

                    {isErpPresaleEnabled && !isDelivererMode && order.status !== "cancelled" && (() => {
                      const erpInfo = getOrderErpPresaleInfo(order);
                      const isSendingThis = sendingPresaleOrderId === order.id;
                      const currentInputCode =
                        presaleSellerCodeByOrder[order.id] !== undefined
                          ? presaleSellerCodeByOrder[order.id]
                          : erpInfo.sellerCode || erpOperatorSellerCode || "";
                      const datalistId = `order-erp-sellers-${order.id}`;

                      if (erpInfo.status === "SYNCED") {
                        return (
                          <div className="w-full max-w-md bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <CheckCircle size={15} className="text-emerald-600 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-[11px] font-black uppercase text-emerald-900 truncate">
                                  Pré-Venda ERP #{erpInfo.presaleNumber || "OK"}
                                </p>
                                {erpInfo.sellerCode && (
                                  <p className="text-[10px] font-bold text-emerald-700">
                                    Vendedor ERP: {erpInfo.sellerCode}
                                  </p>
                                )}
                              </div>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase shrink-0">
                              Sincronizado
                            </span>
                          </div>
                        );
                      }

                      if (erpInfo.status === "PENDING" || erpInfo.status === "PROCESSING") {
                        return (
                          <div className="w-full max-w-md bg-amber-50 border border-amber-200 px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Clock size={15} className="text-amber-700 shrink-0 animate-pulse" />
                              <div className="min-w-0">
                                <p className="text-[11px] font-black uppercase text-amber-900 truncate">
                                  Na fila do ERP...
                                </p>
                                {erpInfo.sellerCode && (
                                  <p className="text-[10px] font-bold text-amber-800">
                                    Vendedor ERP: {erpInfo.sellerCode}
                                  </p>
                                )}
                              </div>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 text-[10px] font-black uppercase shrink-0">
                              Aguardando Agente
                            </span>
                          </div>
                        );
                      }

                      return (
                        <div className="w-full max-w-md bg-indigo-50/70 border border-indigo-200 p-3 rounded-2xl space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-black uppercase tracking-wider text-indigo-900">
                              Pré-Venda ERP
                            </span>
                            {erpInfo.status === "ERROR" && (
                              <span className="text-[10px] font-black text-red-700 bg-red-100 px-2 py-0.5 rounded-md border border-red-200">
                                Erro ERP
                              </span>
                            )}
                          </div>

                          {erpInfo.status === "ERROR" && erpInfo.errorMsg && (
                            <div className="text-[11px] font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl px-2.5 py-1.5 leading-snug">
                              {erpInfo.errorMsg}
                            </div>
                          )}

                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <div className="flex-1 min-w-0">
                              <input
                                type="text"
                                list={datalistId}
                                value={currentInputCode}
                                onChange={(e) =>
                                  setPresaleSellerCodeByOrder((prev) => ({
                                    ...prev,
                                    [order.id]: e.target.value,
                                  }))
                                }
                                placeholder="Cód. Vendedor (ex: 12)"
                                maxLength={40}
                                className="w-full px-3 py-2 bg-white border border-indigo-200 rounded-xl text-xs font-bold text-gray-900 outline-none focus:border-indigo-500"
                              />
                              {erpStoreSellers.some((s) => s.erp_seller_code) && (
                                <datalist id={datalistId}>
                                  {erpStoreSellers
                                    .filter((s) => Boolean(s.erp_seller_code))
                                    .map((s) => (
                                      <option key={s.id} value={String(s.erp_seller_code)}>
                                        {s.name} (Cód. {s.erp_seller_code})
                                      </option>
                                    ))}
                                </datalist>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={isSendingThis}
                              onClick={() => void handleSendOrderToErpPresale(order)}
                              className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[11px] font-black uppercase tracking-wider transition-all active:scale-95 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {isSendingThis
                                ? "Enviando..."
                                : erpInfo.status === "ERROR"
                                  ? "Reenviar"
                                  : "Enviar p/ Pré-Venda"}
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {isPdvPreSaleEnabled && getEffectiveOrderStatus(order) === "erro_integracao_pdv" && getOrderErpError(order) && (
                      <div className="w-full max-w-md bg-orange-50 border border-orange-200 text-orange-800 px-4 py-2.5 rounded-2xl text-xs font-bold flex items-start gap-2">
                        <AlertTriangle size={15} className="shrink-0 mt-0.5 text-orange-600" />
                        <span>Falha ao gravar no PDV: {getOrderErpError(order)}</span>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between lg:justify-end gap-3 flex-wrap w-full">
                      {isPdvPreSaleEnabled && !isDelivererMode && (() => {
                        const effStatus = getEffectiveOrderStatus(order);
                        if (sendingToPDV === order.id || effStatus === "pending_erp") {
                          return (
                            <button
                              disabled
                              className="w-full sm:w-auto px-5 py-4 bg-indigo-500 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all shadow-lg flex items-center justify-center gap-2 cursor-wait whitespace-nowrap shrink-0"
                            >
                              <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4 shrink-0"></span>
                              Enviando para o PDV...
                            </button>
                          );
                        }

                        if (
                          effStatus === "enviado_ao_pdv" ||
                          effStatus === "impresso_no_pdv" ||
                          effStatus === "concluido_no_pdv"
                        ) {
                          return (
                            <div className="w-full sm:w-auto px-5 py-4 bg-emerald-50 text-emerald-800 border-2 border-emerald-200 rounded-2xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm whitespace-nowrap shrink-0">
                              <CheckCircle size={16} className="text-emerald-600 shrink-0" />
                              <span>{getOrderPdvLabel(order)}</span>
                            </div>
                          );
                        }

                        if (
                          effStatus === "pending" ||
                          effStatus === "confirmed" ||
                          effStatus === "erro_integracao_pdv"
                        ) {
                          return (
                            <button
                              onClick={() => openPdvSellerModal(order)}
                              className="w-full sm:w-auto px-6 py-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all shadow-lg active:scale-95 flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                            >
                              <Upload size={16} className="shrink-0" /> Enviar para o PDV
                            </button>
                          );
                        }

                        return null;
                      })()}

                      {isLockedDelivered ? (
                        <div className="w-full sm:w-auto px-6 py-4 bg-emerald-600 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest shadow-md shadow-emerald-200 border border-emerald-700 flex items-center justify-center gap-2 whitespace-nowrap shrink-0">
                          <CheckCircle size={16} className="shrink-0" />
                          <span>Pedido Entregue</span>
                        </div>
                      ) : getEffectiveOrderStatus(order) === "confirmed" ? (
                        <button
                          onClick={() => setConferenceOrder(order)}
                          className="w-full sm:w-auto px-6 py-4 bg-emerald-500 hover:bg-emerald-600 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all shadow-lg active:scale-95 flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                        >
                          <Package size={16} className="shrink-0" /> Iniciar Conferência
                        </button>
                      ) : isDelivererMode ? (
                        <div className="flex-1 sm:flex-none py-4 px-6 bg-gray-100 text-gray-400 font-bold text-center rounded-2xl flex items-center justify-center text-[13px] tracking-wide whitespace-nowrap shrink-0">
                          Somente Leitura
                        </div>
                      ) : (
                        <div className="relative w-full sm:w-auto shrink-0">
                          <select
                            value={getEffectiveOrderStatus(order)}
                            onChange={(e) =>
                              handleStatusChangeWrapper(
                                order,
                                e.target.value as OrderStatus,
                              )
                            }
                            className="appearance-none bg-gray-900 text-white pl-5 pr-11 py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest cursor-pointer hover:bg-gray-800 transition-all w-full outline-none border border-gray-700 active:scale-95 shadow-lg shadow-gray-200 whitespace-nowrap"
                          >
                            <option value="pending">Marcar: Pendente</option>
                            <option value="confirmed">Confirmar Pedido</option>
                            {isPdvPreSaleEnabled && getEffectiveOrderStatus(order) === "pending_erp" && (
                              <option value="pending_erp">Enviando para o PDV...</option>
                            )}
                            {isPdvPreSaleEnabled && (
                              <option value="enviado_ao_pdv">Enviado ao PDV</option>
                            )}
                            {isPdvPreSaleEnabled && getEffectiveOrderStatus(order) === "impresso_no_pdv" && (
                              <option value="impresso_no_pdv">Impresso no PDV</option>
                            )}
                            {isPdvPreSaleEnabled && getEffectiveOrderStatus(order) === "concluido_no_pdv" && (
                              <option value="concluido_no_pdv">Concluído no PDV</option>
                            )}
                            {isPdvPreSaleEnabled && getEffectiveOrderStatus(order) === "erro_integracao_pdv" && (
                              <option value="erro_integracao_pdv">Erro Integração PDV</option>
                            )}
                            <option value="dispatched">
                              Em Rota (Enviado)
                            </option>
                            <option value="delivered">
                              Pedido Entregue
                            </option>
                            <option value="cancelled">Cancelar Pedido</option>
                          </select>
                          <ChevronDown
                            size={16}
                            className="absolute right-4 top-1/2 -translate-y-1/2 text-white/50 pointer-events-none"
                          />
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2 justify-between sm:justify-end w-full sm:w-auto">
                        {(() => {
                          const activeReceiptFile = order.receiptFile || prescriptionsMap[order.id];
                          return activeReceiptFile ? (
                            <a
                              href={activeReceiptFile}
                              target="_blank"
                              rel="noreferrer"
                              className="flex-1 sm:flex-none p-4 bg-blue-50 border border-blue-200 text-blue-600 rounded-2xl hover:bg-blue-100 transition-all shadow-sm active:scale-90 flex justify-center items-center gap-2 font-bold text-xs"
                              title="Ver Receita / Comprovante"
                            >
                              <FileText size={20} />
                              <span className="sm:hidden">Ver Receita</span>
                            </a>
                          ) : (
                            <label
                              className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-gray-600 rounded-2xl hover:bg-gray-50 hover:text-gray-900 transition-all shadow-sm active:scale-90 cursor-pointer flex justify-center"
                              title="Anexar Comprovante"
                            >
                              <Upload size={20} />
                              <input
                                type="file"
                                className="hidden"
                                accept="image/*,.pdf"
                                onChange={(e) => handleReceiptUpload(e, order)}
                              />
                            </label>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() =>
                            handleGenerateDocument(order, "ORÇAMENTO")
                          }
                          className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-orange-600 rounded-2xl hover:bg-orange-50 hover:text-orange-700 transition-all shadow-sm active:scale-90 flex justify-center"
                          title="Emitir Orçamento"
                        >
                          <ClipboardList size={20} />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleGenerateDocument(order, "RECIBO")
                          }
                          className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-gray-600 rounded-2xl hover:bg-gray-50 hover:text-gray-900 transition-all shadow-sm active:scale-90 flex justify-center"
                          title="Emitir Recibo"
                        >
                          <Printer size={20} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewingOrder(order)}
                          className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-gray-600 rounded-2xl hover:bg-blue-50 hover:text-blue-600 transition-all shadow-sm active:scale-90 flex justify-center"
                          title="Ver Detalhes"
                        >
                          <Eye size={20} />
                        </button>
                        {!isDelivererMode && !isLockedDelivered && (
                          <button
                            type="button"
                            onClick={() => handleEditOrder(order)}
                            className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-gray-600 rounded-2xl hover:bg-amber-50 hover:text-amber-600 transition-all shadow-sm active:scale-90 flex justify-center"
                            title="Editar Pedido"
                          >
                            <Edit3 size={20} />
                          </button>
                        )}
                        {!isDelivererMode && !isLockedDelivered && (
                          <button
                            type="button"
                            onClick={() => handleDeleteOrder(order)}
                            className="flex-1 sm:flex-none p-4 bg-white border border-gray-200 text-red-400 rounded-2xl hover:bg-red-50 hover:text-red-600 transition-all shadow-sm active:scale-90 flex justify-center"
                            title="Excluir"
                          >
                            <Trash2 size={20} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <div className="bg-white p-20 rounded-[3rem] text-center border-2 border-dashed border-gray-100">
            <div className="w-20 h-20 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-6">
              <Archive size={40} className="text-gray-200" />
            </div>
            <p className="text-gray-400 font-bold">
              Nenhum pedido encontrado com estes filtros.
            </p>
          </div>
        )}
      </div>

      {pdvSellerModalOrder && (
        <div className="fixed inset-0 z-[110] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md mx-auto rounded-[2.5rem] shadow-2xl p-8 animate-in zoom-in-95">
            <div className="flex justify-between items-start mb-5">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-indigo-50 text-indigo-600 rounded-2xl flex items-center justify-center shrink-0">
                  <Upload size={22} />
                </div>
                <div>
                  <h3 className="text-lg font-black text-gray-900 leading-tight">
                    Enviar Pedido para o PDV
                  </h3>
                  <p className="text-xs text-gray-500 font-bold">
                    {pdvSellerModalOrder.customer?.name || "Cliente"} • R${" "}
                    {(pdvSellerModalOrder.total || 0).toFixed(2)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPdvSellerModalOrder(null)}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendToPDV(pdvSellerModalOrder, sellerCodeInput);
              }}
              className="space-y-5"
            >
              <div>
                <label className="block text-[11px] font-black text-gray-700 uppercase tracking-wider mb-2">
                  Código do Vendedor no ERP (ex: 91, 781)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  placeholder="Ex: 91, 781 (ou deixe em branco para padrão)"
                  value={sellerCodeInput}
                  onChange={(e) =>
                    setSellerCodeInput(e.target.value.replace(/\D/g, ""))
                  }
                  className="w-full px-4 py-3.5 bg-gray-50 border-2 border-gray-200 focus:border-indigo-500 focus:bg-white rounded-2xl outline-none font-black text-gray-900 text-base transition-all"
                />
                <p className="text-[11px] text-gray-400 font-medium mt-1.5">
                  O código informado fica salvo neste computador para agilizar os próximos envios.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setPdvSellerModalOrder(null)}
                  className="py-3.5 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-2xl font-bold text-xs uppercase tracking-wider transition-all"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xs uppercase tracking-wider shadow-lg shadow-indigo-200 active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  <Upload size={15} /> Confirmar Envio
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCleanupModal && (
        <div className="fixed inset-0 z-[100] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md mx-auto rounded-[3rem] shadow-2xl p-10 animate-in zoom-in-95">
            <div className="flex flex-col items-center text-center space-y-6">
              <div className="w-24 h-24 bg-red-50 rounded-full flex items-center justify-center animate-bounce">
                <Trash2 size={48} className="text-red-500" />
              </div>
              <div className="space-y-2">
                <h3 className="text-2xl font-black text-gray-900">
                  Limpeza de Arquivo
                </h3>
                <p className="text-gray-500 font-medium">
                  Você tem {oldOrdersCount} pedidos antigos.
                </p>
              </div>
              <button
                onClick={confirmCleanup}
                className="w-full py-5 bg-red-600 text-white rounded-[2rem] font-black shadow-xl"
              >
                Confirmar Exclusão
              </button>
              <button
                onClick={() => setShowCleanupModal(false)}
                className="text-gray-400 font-bold"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTargetId && (
        <div className="fixed inset-0 z-[100] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white w-full max-w-sm mx-auto rounded-[2.5rem] p-8 shadow-2xl animate-in zoom-in-95 text-center">
            <div className="w-16 h-16 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
              <Trash2 size={32} />
            </div>
            <h3 className="text-xl font-black text-gray-900 mb-2">
              Excluir Pedido?
            </h3>
            <p className="text-gray-500 text-sm font-medium mb-8">
              Esta ação não pode ser desfeita.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => setDeleteTargetId(null)}
                className="py-4 bg-gray-50 text-gray-500 rounded-2xl font-bold hover:bg-gray-100"
              >
                Cancelar
              </button>
              <button
                onClick={confirmDelete}
                className="py-4 bg-red-600 text-white rounded-2xl font-black shadow-lg"
              >
                Sim, Excluir
              </button>
            </div>
          </div>
        </div>
      )}

      {viewingOrder && (
        <div className="fixed inset-0 z-[100] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white w-full max-w-lg sm:max-w-2xl mx-auto max-h-[90vh] rounded-[2.5rem] shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95">
            <div className="p-6 border-b flex justify-between items-center bg-gray-50 shrink-0">
              <div>
                <h3 className="text-xl font-black text-gray-900">
                  Detalhes do Pedido
                </h3>
                <p className="text-xs text-gray-500 font-bold">
                  ID: {viewingOrder.id}
                </p>
              </div>
              <button
                onClick={() => setViewingOrder(null)}
                className="p-2 bg-white rounded-full text-gray-500 hover:text-red-500 shadow-sm"
              >
                <X size={20} />
              </button>
            </div>
            <div className="p-6 overflow-y-auto overflow-x-hidden flex-1 space-y-6 scrollbar-thin">
              {isOrderLockedDelivered(viewingOrder) && (
                <div className="bg-emerald-600 text-white px-4 py-3 rounded-2xl flex flex-wrap items-center justify-between gap-2 shadow-sm">
                  <div className="flex items-center gap-2 font-black text-xs uppercase tracking-wider">
                    <CheckCircle size={16} className="shrink-0" />
                    <span>Pedido Entregue</span>
                    <span className="inline-flex items-center gap-1 bg-white/15 px-2 py-0.5 rounded-md text-[10px] font-bold tracking-normal normal-case">
                      <Lock size={11} className="shrink-0" />
                      Somente leitura
                    </span>
                  </div>
                  <span className="text-xs font-bold text-emerald-50">
                    {[
                      formatDeliveredTime(getOrderDeliveredAt(viewingOrder))
                        ? `Entregue às ${formatDeliveredTime(getOrderDeliveredAt(viewingOrder))}`
                        : "",
                      getOrderCourierName(viewingOrder)
                        ? `Motoboy: ${getOrderCourierName(viewingOrder)}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" • ") || "Entrega confirmada"}
                  </span>
                </div>
              )}
              <div className="bg-emerald-50/50 p-6 rounded-3xl border border-emerald-100 space-y-4">
                <div className="flex items-center gap-3 mb-2">
                  <div className="w-10 h-10 bg-emerald-100 text-emerald-600 rounded-xl flex items-center justify-center shrink-0">
                    <User size={20} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="font-black text-gray-900 truncate">
                      {viewingOrder.customer?.name}
                    </h4>
                    <p className="text-xs text-gray-500 font-bold truncate">
                      {viewingOrder.customer?.phone}
                    </p>
                  </div>
                </div>
                {(() => {
                  const pec = getOrderPecInfo(viewingOrder);
                  if (!pec.requested) return null;
                  const programTitle =
                    String(tenant?.pecLoyaltyName || "").trim() || DEFAULT_PEC_LOYALTY_NAME;
                  return (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-[10px] font-black uppercase tracking-wider text-amber-800">
                            🏷️ {programTitle} (Alpha7 / PEC)
                          </p>
                          <p className="text-sm font-black text-gray-900">
                            CPF: {pec.formattedCpf}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyAlpha7Cpf(viewingOrder.id, pec.cleanCpf)}
                          className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-[11px] font-black flex items-center gap-1.5 transition-all"
                        >
                          {copiedCpfOrderId === viewingOrder.id ? (
                            <>
                              <Check size={13} className="text-emerald-600" />
                              <span>Copiado!</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} />
                              <span>Copiar CPF</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] font-semibold text-amber-900">
                        Aplicar desconto PEC no Alpha7 e confirmar o valor final atualizado com o cliente antes da entrega.
                      </p>
                    </div>
                  );
                })()}
                <div className="flex items-start gap-3">
                  <MapPin
                    size={16}
                    className="text-emerald-500 mt-1 shrink-0"
                  />
                  <div className="text-sm text-gray-700 font-medium leading-relaxed min-w-0 flex-1 break-normal">
                    {viewingOrder.deliveryMode === "pickup" ? (
                      <span className="bg-blue-100 text-blue-800 font-black px-2 py-1 rounded-md text-xs uppercase tracking-wider border border-blue-200 inline-block">
                        Retirada na Loja
                      </span>
                    ) : (
                      (() => {
                        const addr = getCustomerAddressParts(viewingOrder);
                        return (
                          <div className="space-y-0.5">
                            <p className="text-gray-800 font-bold">
                              {addr.street}, {addr.number}
                              {addr.complement ? ` — ${addr.complement}` : ""}
                            </p>
                            <p className="text-gray-600 font-semibold">
                              {addr.neighborhood}, {addr.city}
                              {addr.cep ? ` • CEP: ${addr.cep}` : ""}
                            </p>
                            {addr.reference && (
                              <p className="text-xs text-gray-500 font-medium">
                                Ref.: {addr.reference}
                              </p>
                            )}
                          </div>
                        );
                      })()
                    )}
                  </div>
                </div>
              </div>

              {viewingOrder.observation && (
                <div className="bg-yellow-50 p-4 rounded-2xl border border-yellow-100">
                  <p className="text-[10px] font-black uppercase text-yellow-600 mb-1">
                    Observações
                  </p>
                  <p className="text-sm font-bold text-yellow-900">
                    {viewingOrder.observation}
                  </p>
                </div>
              )}

              <div>
                <h4 className="font-black text-gray-900 mb-4 flex items-center gap-2">
                  <Package size={18} className="text-gray-400" /> Itens do
                  Pedido
                </h4>
                <div className="space-y-3">
                  {(viewingOrder.items || []).map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="flex items-center gap-4 p-3 rounded-2xl border border-gray-100 bg-white"
                    >
                      <div className="w-12 h-12 bg-gray-50 rounded-xl overflow-hidden shrink-0">
                        {item.image ? (
                          <img
                            src={item.image}
                            className="w-full h-full object-cover"
                            alt={item.name}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                          />
                        ) : (
                          <Package className="w-full h-full p-3 text-gray-300" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-gray-900 text-sm line-clamp-1">
                          {item.name}
                        </p>
                        <p className="text-[10px] text-gray-400 font-bold">
                          {item.quantity}x R$ {(item.price || 0).toFixed(2)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-black text-gray-900 text-sm">
                          R$ {calculateItemTotal(item, promotions, matrizProducts, tenant?.id, viewingOrder.items).toFixed(2)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="p-6 pb-8 sm:pb-6 border-t bg-gray-50 flex flex-wrap gap-4 justify-between items-center shrink-0">
              <div>
                <p className="text-[10px] text-gray-400 font-black uppercase tracking-widest">
                  Total
                </p>
                <p className="text-2xl font-black text-emerald-600">
                  R$ {(viewingOrder.total || 0).toFixed(2)}
                </p>
                {viewingOrder.appliedCoupon && (
                  <p className="text-[10px] text-emerald-500 font-bold mt-1">
                    Cupom: {viewingOrder.appliedCoupon}
                  </p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1">
                {(() => {
                  const pix = getOrderPixPaymentState(viewingOrder);
                  if (pix.isPix && pix.isOnDelivery) {
                    return (
                      <span className="text-[10px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-lg">
                        PIX NA ENTREGA • COBRAR R$ {(viewingOrder.total || 0).toFixed(2).replace(".", ",")}
                      </span>
                    );
                  }
                  if (pix.isPix && pix.isPaid) {
                    return (
                      <span className="text-[10px] font-black uppercase bg-emerald-100 text-emerald-800 border border-emerald-200 px-2.5 py-1 rounded-lg">
                        PIX • PAGO
                      </span>
                    );
                  }
                  return (
                    <span className="text-[10px] font-bold text-gray-500 uppercase">
                      {viewingOrder.customer?.paymentMethod}
                    </span>
                  );
                })()}
                {viewingOrder.customer?.changeFor && (
                  <span className="text-[10px] text-gray-400">
                    Troco para: {viewingOrder.customer.changeFor}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {editingOrder && (
        <div className="fixed inset-0 z-[100] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white w-full max-w-lg sm:max-w-3xl mx-auto max-h-[90vh] rounded-[2.5rem] shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95">
            <div className="p-6 border-b flex justify-between items-center bg-gray-50 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-3 bg-amber-100 text-amber-600 rounded-xl">
                  <Edit3 size={20} />
                </div>
                <div>
                  <h3 className="text-xl font-black text-gray-900">
                    Editar Pedido
                  </h3>
                  <p className="text-xs text-gray-500 font-bold">
                    ID: {editingOrder.id}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setEditingOrder(null)}
                className="p-2 bg-white rounded-full text-gray-500 hover:text-red-500 shadow-sm"
              >
                <X size={20} />
              </button>
            </div>

            <div className="overflow-y-auto flex-1 p-4 sm:p-8 space-y-8 scrollbar-thin overflow-x-hidden">
              <div className="space-y-4">
                <h4 className="text-sm font-black uppercase text-gray-400 tracking-widest flex items-center gap-2">
                  <User size={16} /> Dados do Cliente
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest pl-1">
                      Nome
                    </label>
                    <input
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-xl p-3 outline-none font-bold text-gray-800 transition-all"
                      value={editingOrder.customer?.name || ""}
                      onChange={(e) =>
                        setEditingOrder({
                          ...editingOrder,
                          customer: {
                            ...editingOrder.customer,
                            name: e.target.value,
                          },
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest pl-1">
                      Telefone
                    </label>
                    <input
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-xl p-3 outline-none font-bold text-gray-800 transition-all"
                      value={editingOrder.customer?.phone || ""}
                      onChange={(e) =>
                        setEditingOrder({
                          ...editingOrder,
                          customer: {
                            ...editingOrder.customer,
                            phone: e.target.value,
                          },
                        })
                      }
                    />
                  </div>
                  <div className="md:col-span-2 grid grid-cols-4 gap-2">
                    <div className="col-span-3">
                      <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest pl-1">
                        Endereço
                      </label>
                      <input
                        className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-xl p-3 outline-none font-bold text-gray-800 transition-all"
                        value={editingOrder.customer?.address || ""}
                        onChange={(e) =>
                          setEditingOrder({
                            ...editingOrder,
                            customer: {
                              ...editingOrder.customer,
                              address: e.target.value,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="col-span-1">
                      <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest pl-1">
                        Nº
                      </label>
                      <input
                        className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-xl p-3 outline-none font-bold text-gray-800 transition-all text-center"
                        value={editingOrder.customer?.addressNumber || ""}
                        onChange={(e) =>
                          setEditingOrder({
                            ...editingOrder,
                            customer: {
                              ...editingOrder.customer,
                              addressNumber: e.target.value,
                            },
                          })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-gray-100 my-4"></div>

              <div className="space-y-3">
                <h4 className="text-sm font-black uppercase text-gray-400 tracking-widest flex items-center gap-2">
                  <DollarSign size={16} /> Forma de Pagamento
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(["Pix", "Cartão", "Dinheiro", "Mercado Pago"] as const).map((pm) => {
                    const currentPm = String(editingOrder.customer?.paymentMethod || "Pix");
                    const isSelected =
                      pm === "Cartão"
                        ? currentPm.toLowerCase().includes("cart")
                        : currentPm.toLowerCase() === pm.toLowerCase();
                    return (
                      <button
                        key={pm}
                        type="button"
                        onClick={() => {
                          const nextPixMode: PixPaymentMode | undefined =
                            pm === "Pix"
                              ? getOrderPixPaymentState(editingOrder).mode || "pix_paid"
                              : undefined;
                          const nextCustomer: any = {
                            ...editingOrder.customer,
                            paymentMethod: pm,
                          };
                          if (nextPixMode) {
                            nextCustomer.pixPaymentMode = nextPixMode;
                          } else {
                            delete nextCustomer.pixPaymentMode;
                          }
                          setEditingOrder({
                            ...editingOrder,
                            pixPaymentMode: nextPixMode,
                            pix_payment_mode: nextPixMode,
                            customer: nextCustomer,
                          });
                        }}
                        className={`py-2.5 px-3 rounded-xl text-xs font-black border-2 transition-all cursor-pointer ${
                          isSelected
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-gray-50 text-gray-600 border-gray-100 hover:border-emerald-200"
                        }`}
                      >
                        {pm}
                      </button>
                    );
                  })}
                </div>

                {isPixPaymentMethod(editingOrder.customer?.paymentMethod) && (() => {
                  const editPix = getOrderPixPaymentState(editingOrder);
                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-1.5 rounded-2xl bg-gray-100 border border-gray-200">
                      <button
                        type="button"
                        onClick={() =>
                          setEditingOrder({
                            ...editingOrder,
                            pixPaymentMode: "pix_paid",
                            pix_payment_mode: "pix_paid",
                            customer: {
                              ...editingOrder.customer,
                              pixPaymentMode: "pix_paid",
                            },
                          })
                        }
                        className={`py-2.5 px-3 rounded-xl text-xs font-black transition-all cursor-pointer ${
                          editPix.isPaid
                            ? "bg-emerald-600 text-white shadow-xs"
                            : "text-gray-600 hover:bg-white/70"
                        }`}
                      >
                        ✓ Já fez o Pix (Pago)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingOrder({
                            ...editingOrder,
                            pixPaymentMode: "pix_on_delivery",
                            pix_payment_mode: "pix_on_delivery",
                            customer: {
                              ...editingOrder.customer,
                              pixPaymentMode: "pix_on_delivery",
                            },
                          })
                        }
                        className={`py-2.5 px-3 rounded-xl text-xs font-black transition-all cursor-pointer ${
                          editPix.isOnDelivery
                            ? "bg-amber-500 text-white shadow-xs"
                            : "text-gray-600 hover:bg-white/70"
                        }`}
                      >
                        🛵 Pix na entrega (Cobrar)
                      </button>
                    </div>
                  );
                })()}

                {String(editingOrder.customer?.paymentMethod || "").toLowerCase().includes("dinheiro") && (
                  <div>
                    <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest pl-1">
                      Troco para
                    </label>
                    <input
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-xl p-3 outline-none font-bold text-gray-800 transition-all"
                      placeholder="Ex: R$ 100,00"
                      value={editingOrder.customer?.changeFor || ""}
                      onChange={(e) =>
                        setEditingOrder({
                          ...editingOrder,
                          customer: {
                            ...editingOrder.customer,
                            changeFor: e.target.value,
                          },
                        })
                      }
                    />
                  </div>
                )}
              </div>

              <div className="border-t border-gray-100 my-4"></div>

              <div className="space-y-4">
                <h4 className="text-sm font-black uppercase text-gray-400 tracking-widest flex items-center gap-2">
                  <Package size={16} /> Itens do Pedido
                </h4>

                <div className="space-y-3">
                  {(editingOrder.items || []).map((item, idx) => {
                    const productInStore = products.find(
                      (p) => p.id === item.id,
                    );
                    const originalOrder = orders.find(
                      (o) => o.id === editingOrder.id,
                    );
                    const originalItem = originalOrder?.items.find(
                      (i) => i.id === item.id,
                    );
                    const originalQty = originalItem?.quantity || 0;

                    return (
                      <div
                        key={item.id || idx}
                        className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm relative overflow-hidden group"
                      >
                        <div className="flex gap-4">
                          <div className="w-16 h-16 bg-gray-50 rounded-xl overflow-hidden shrink-0 border border-gray-50">
                            {item.image ? (
                              <img
                                src={item.image}
                                className="w-full h-full object-cover"
                                alt={item.name}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                              />
                            ) : (
                              <Package className="w-full h-full p-4 text-gray-300" />
                            )}
                          </div>

                          <div className="flex-1 min-w-0 pr-8">
                            <p className="font-black text-gray-900 text-sm leading-tight line-clamp-2 mb-1.5">
                              {item.name || "Produto sem nome"}
                            </p>
                            <div className="flex flex-wrap items-center gap-3">
                              {item.internalCode && (
                                <span className="text-[9px] font-black text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded border border-gray-200 uppercase tracking-wide">
                                  Ref: {item.internalCode}
                                </span>
                              )}
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] text-gray-400 font-bold uppercase tracking-tighter">
                                  Valor Unit.
                                </span>
                                <div className="relative group/price">
                                  <DollarSign
                                    size={10}
                                    className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 z-10"
                                  />
                                  <SmartNumberInput
                                    isFloat={true}
                                    className="w-24 bg-gray-50 border border-gray-200 rounded-lg pl-5 pr-2 py-1 text-[11px] font-black text-gray-900 outline-none focus:border-emerald-500 focus:bg-white transition-all relative z-0"
                                    value={
                                      Number.isNaN(item.price)
                                        ? ""
                                        : (item.price ?? "")
                                    }
                                    onChangeValue={(val) =>
                                      updateEditingItemPrice(idx, val)
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => removeEditingItem(e, idx)}
                            className="absolute top-2 right-2 p-2 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all"
                            title="Remover Item"
                          >
                            <Trash2 size={18} />
                          </button>
                        </div>

                        <div className="mt-4 flex items-center justify-between border-t border-gray-50 pt-3">
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1 bg-gray-50 rounded-xl p-1 border border-gray-100">
                              <button
                                type="button"
                                onClick={() => updateEditingItemQty(idx, -1)}
                                className="w-8 h-8 flex items-center justify-center bg-white rounded-lg shadow-sm text-gray-600 hover:text-red-500 active:scale-95 transition-all border border-gray-100"
                              >
                                <Minus size={14} strokeWidth={3} />
                              </button>
                              <span className="font-black text-sm text-gray-900 w-8 text-center">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                onClick={() => updateEditingItemQty(idx, 1)}
                                className="w-8 h-8 flex items-center justify-center rounded-lg shadow-sm active:scale-95 transition-all bg-gray-900 text-white hover:bg-emerald-600"
                              >
                                <Plus size={14} strokeWidth={3} />
                              </button>
                            </div>
                          </div>

                          <div className="text-right">
                            <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                              Subtotal
                            </p>
                            <p className="font-black text-emerald-600 text-lg tracking-tight">
                              R${" "}
                              {calculateItemTotal(item, promotions, matrizProducts, tenant?.id, editingOrder.items).toFixed(2)}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-col items-end pt-2 space-y-2">
                  {editingOrder.appliedCoupon && (
                    <div className="text-right">
                      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">
                        Desconto do Cupom ({editingOrder.appliedCoupon})
                      </p>
                      <p className="text-sm font-black text-emerald-500">
                        - R$ {(editingOrder.couponDiscount || 0).toFixed(2)}
                      </p>
                    </div>
                  )}
                  <div className="text-right">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">
                      Novo Total
                    </p>
                    <p className="text-2xl font-black text-emerald-600">
                      R$ {(editingOrder.total || 0).toFixed(2)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="border-t border-gray-100 my-4"></div>

              <div className="space-y-2">
                <h4 className="text-sm font-black uppercase text-gray-400 tracking-widest flex items-center gap-2">
                  <FileText size={16} /> Observações
                </h4>
                <textarea
                  rows={3}
                  className="w-full bg-yellow-50 border-2 border-yellow-100 focus:border-yellow-400 rounded-2xl p-4 outline-none font-medium text-yellow-900 resize-none text-sm placeholder:text-yellow-700/50"
                  placeholder="Adicione notas internas sobre o pedido..."
                  value={editingOrder.observation || ""}
                  onChange={(e) =>
                    setEditingOrder({
                      ...editingOrder,
                      observation: e.target.value,
                    })
                  }
                />
              </div>
            </div>

            <div className="p-6 pb-8 sm:pb-6 border-t bg-gray-50 grid grid-cols-2 gap-4 shrink-0">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="py-4 rounded-2xl font-bold text-gray-500 bg-white border border-gray-200 hover:bg-gray-100 transition-all text-sm sm:text-base"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="py-4 rounded-2xl font-black text-white bg-emerald-600 shadow-lg shadow-emerald-200 active:scale-95 transition-all flex items-center justify-center gap-2 text-sm sm:text-base"
              >
                <Save size={18} className="hidden sm:inline-block" /> Salvar
                Alterações
              </button>
            </div>
          </div>
        </div>
      )}

      {conferenceOrder && (
        <OrderConferenceModal
          order={conferenceOrder}
          tenantPassword={tenant?.admin_password}
          onClose={() => setConferenceOrder(null)}
          onConfirmDispatch={async () => {
            onUpdateOrderCustomer(conferenceOrder.id, {
              status: "dispatched",
              observation: `${conferenceOrder.observation || ""}\n[LOG SISTEMA]: Baixa física confirmada e validada via bipagem de todos os itens.`,
            });
            executeWhatsAppTrigger(conferenceOrder);
            setConferenceOrder(null);
          }}
          onDeductInstantly={async (productId, qty) => {
            const product = products.find((p) => p.id === productId);
            if (!product) {
              return {
                success: false,
                message: `Erro na baixa: Produto não encontrado com ID: ${productId}`,
              };
            }
            const currentStock = Number(product.stock) || 0;
            if (currentStock < qty) {
              return {
                success: false,
                message: `Erro na baixa: Estoque atual (${currentStock}) é menor que o solicitado (${qty}) para o produto: ${product.name}`,
              };
            }

            const updatedProd = { ...product, stock: currentStock - qty };
            const newProducts = products.map((p) =>
              p.id === updatedProd.id ? updatedProd : p,
            );
            if (onProductsStateUpdate) onProductsStateUpdate(newProducts);

            // Salvar de imediato no backend
            if (tenant) {
              try {
                const { saveProductsByTenant } =
                  await import("../services/storage");
                await saveProductsByTenant(tenant.id, [updatedProd]);
              } catch (e) {
                console.error("Falha ao persistir a baixa instantânea", e);
              }
            }
            return { success: true };
          }}
          onRevertInstantly={async (scannedItems) => {
            if (!tenant) return;
            const stockChanges: Product[] = [];
            let nextProducts = [...products];

            for (const [id, count] of Object.entries(scannedItems)) {
              if (count > 0) {
                const product = nextProducts.find((p) => p.id === id);
                if (product) {
                  const updatedProd = {
                    ...product,
                    stock: product.stock + count,
                  };
                  stockChanges.push(updatedProd);
                  nextProducts = nextProducts.map((p) =>
                    p.id === updatedProd.id ? updatedProd : p,
                  );
                }
              }
            }

            if (stockChanges.length > 0) {
              if (onProductsStateUpdate) onProductsStateUpdate(nextProducts);
              try {
                const { saveProductsByTenant } =
                  await import("../services/storage");
                await saveProductsByTenant(tenant.id, stockChanges);
              } catch (e) {
                console.error("Falha ao reverter estoque no backend", e);
              }
            }
          }}
        />
      )}

      {lockToastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-[140] max-w-md bg-gray-900 text-white px-4 py-3.5 rounded-2xl shadow-2xl border border-white/10 flex items-center gap-3 animate-in fade-in slide-in-from-bottom-2"
        >
          <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-300 flex items-center justify-center shrink-0">
            <Lock size={16} />
          </div>
          <p className="text-xs font-bold leading-snug flex-1">{lockToastMessage}</p>
          <button
            type="button"
            onClick={() => setLockToastMessage(null)}
            className="p-1 text-gray-400 hover:text-white rounded-lg transition-colors shrink-0"
            aria-label="Fechar aviso"
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
};

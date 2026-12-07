export type PixPaymentMode = "pix_paid" | "pix_on_delivery";

export interface OrderPixPaymentState {
  isPix: boolean;
  mode: PixPaymentMode | null;
  isPaid: boolean;
  isOnDelivery: boolean;
  paymentMethod: string;
  badgeLabel: string;
  shortLabel: string;
}

/**
 * Identifica se a forma de pagamento é Pix (excluindo Mercado Pago).
 */
export function isPixPaymentMethod(paymentMethod?: string | null): boolean {
  const norm = String(paymentMethod || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (!norm) return false;
  if (norm.includes("mercado")) return false;
  return norm.includes("pix");
}

/**
 * Normaliza valores aceitos para modalidade do Pix (allowlist estrita).
 */
export function normalizePixPaymentMode(raw?: unknown): PixPaymentMode | undefined {
  if (raw === null || raw === undefined) return undefined;
  const val = String(raw)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (!val) return undefined;

  if (
    val === "pix_on_delivery" ||
    val === "pending_on_delivery" ||
    val === "on_delivery" ||
    val === "pix_na_entrega" ||
    val === "na_entrega" ||
    val === "cobrar"
  ) {
    return "pix_on_delivery";
  }

  if (
    val === "pix_paid" ||
    val === "paid" ||
    val === "pago" ||
    val === "ja_pago" ||
    val === "pix_pago"
  ) {
    return "pix_paid";
  }

  return undefined;
}

/**
 * Helper único compartilhado (frontend + backend) para resolver se um pedido Pix
 * já foi pago ou será pago na entrega.
 *
 * Regra de retrocompatibilidade: pedidos antigos de Pix sem `pix_payment_mode`
 * (ou `customer.pixPaymentMode`) retornam `pix_paid`.
 */
export function getOrderPixPaymentState(
  orderOrInput?: Record<string, any> | null
): OrderPixPaymentState {
  const cust =
    orderOrInput?.customer && typeof orderOrInput.customer === "object"
      ? orderOrInput.customer
      : {};
  const paymentMethod =
    String(
      cust.paymentMethod ??
        orderOrInput?.paymentMethod ??
        orderOrInput?.payment_method ??
        ""
    ).trim() || "Pix";

  if (!isPixPaymentMethod(paymentMethod)) {
    return {
      isPix: false,
      mode: null,
      isPaid: false,
      isOnDelivery: false,
      paymentMethod,
      badgeLabel: paymentMethod,
      shortLabel: paymentMethod,
    };
  }

  // Também reconhece caso o texto paymentMethod já venha escrito como "Pix na entrega"
  const normMethod = paymentMethod
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const explicitMode =
    normalizePixPaymentMode(orderOrInput?.pixPaymentMode) ??
    normalizePixPaymentMode(orderOrInput?.pix_payment_mode) ??
    normalizePixPaymentMode(cust?.pixPaymentMode) ??
    normalizePixPaymentMode(cust?.pix_payment_mode) ??
    normalizePixPaymentMode(orderOrInput?.paymentStatus) ??
    normalizePixPaymentMode(orderOrInput?.payment_status) ??
    (normMethod.includes("entrega") ? "pix_on_delivery" : undefined);

  const resolvedMode: PixPaymentMode = explicitMode ?? "pix_paid";
  const isOnDelivery = resolvedMode === "pix_on_delivery";

  return {
    isPix: true,
    mode: resolvedMode,
    isPaid: !isOnDelivery,
    isOnDelivery,
    paymentMethod: isOnDelivery ? "Pix na entrega" : "Pix",
    badgeLabel: isOnDelivery ? "PIX NA ENTREGA • COBRAR" : "PIX • PAGO",
    shortLabel: isOnDelivery ? "Pix na entrega" : "Pix (Já pago)",
  };
}

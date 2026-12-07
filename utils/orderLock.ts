export const ORDER_LOCKED_DELIVERED_ERROR = "order_locked_delivered";
export const ORDER_LOCKED_DELIVERED_EDIT_MESSAGE =
  "Pedidos já entregues não podem ser editados.";
export const ORDER_LOCKED_DELIVERED_DELETE_MESSAGE =
  "Pedidos já entregues não podem ser excluídos.";
export const ORDER_LOCKED_DELIVERED_TOAST_MESSAGE =
  "Pedidos já entregues não podem ser editados ou excluídos.";

/**
 * Helper único compartilhado (Frontend + Backend) que determina se um pedido
 * já foi entregue e, portanto, está travado contra edição e exclusão.
 *
 * Critério compatível com a sincronização do Gestor de Entregas:
 * - status === 'delivered' (ou 'entregue')
 * - OU delivery_status / deliveryStatus === 'delivered' (ou 'entregue')
 * - OU Boolean(delivered_at / deliveredAt)
 * - OU entrega_finalizada / entregaFinalizada === true
 */
export function isOrderLockedDelivered(
  order?: Record<string, any> | null,
): boolean {
  if (!order || typeof order !== "object") return false;

  const status = String(order.status ?? "").toLowerCase().trim();
  if (status === "cancelled" || status === "canceled" || status === "cancelado") {
    return false;
  }
  if (status === "delivered" || status === "entregue") {
    return true;
  }

  const deliveryStatus = String(
    order.delivery_status ??
      order.deliveryStatus ??
      order.customer?._deliveryHub?.deliveryStatus ??
      "",
  )
    .toLowerCase()
    .trim();
  if (deliveryStatus === "delivered" || deliveryStatus === "entregue") {
    return true;
  }

  const deliveredAt =
    order.delivered_at ??
    order.deliveredAt ??
    order.customer?._deliveryHub?.deliveredAt;
  if (deliveredAt !== undefined && deliveredAt !== null && String(deliveredAt).trim().length > 0) {
    return true;
  }

  if (order.entrega_finalizada === true || order.entregaFinalizada === true) {
    return true;
  }

  return false;
}

const PROTECTED_CUSTOMER_STRING_FIELDS = [
  "name",
  "phone",
  "address",
  "addressNumber",
  "neighborhood",
  "city",
  "cep",
  "complement",
  "reference",
  "realAddress",
  "realNeighborhood",
  "realCep",
  "realComplement",
  "paymentMethod",
  "changeFor",
  "cpf",
] as const;

const PROTECTED_CUSTOMER_NUMBER_FIELDS = [
  "couponDiscount",
  "deliveryFee",
  "freight",
  "discount",
] as const;

function normalizeText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function normalizeItemsForComparison(items: unknown): string {
  if (!Array.isArray(items)) return "[]";
  return JSON.stringify(
    items.map((item: any) => ({
      id: normalizeText(item?.id),
      name: normalizeText(item?.name),
      quantity: Number(item?.quantity ?? 0) || 0,
      price: Number((Number(item?.price ?? 0) || 0).toFixed(2)),
      discount: Number((Number(item?.discount ?? 0) || 0).toFixed(2)),
      promotionalPrice:
        item?.promotionalPrice !== undefined && item?.promotionalPrice !== null
          ? Number((Number(item.promotionalPrice) || 0).toFixed(2))
          : null,
    })),
  );
}

/**
 * Verifica no backend se um payload recebido tenta alterar qualquer campo protegido
 * (itens, valores, descontos, frete, endereço, cliente, forma de pagamento,
 * observação, cupom ou status) de um pedido já entregue.
 *
 * Permite apenas atualizações estritamente financeiras/internas (ex.: confirmação
 * de recebimento de Pix na entrega via `pix_payment_mode` / `customer.pixPaymentMode`,
 * anexo de comprovante `receipt_file` ou metadados internos `_deliveryHub`).
 */
export function hasDeliveredOrderProtectedFieldChange(
  existing: Record<string, any> | null | undefined,
  incoming: Record<string, any> | null | undefined,
): boolean {
  if (!existing || !incoming || typeof incoming !== "object") return false;

  // 1. Reversão ou alteração de status
  if (incoming.status !== undefined && incoming.status !== null && normalizeText(incoming.status) !== "") {
    const existingStatus = normalizeText(existing.status).toLowerCase();
    const incomingStatus = normalizeText(incoming.status).toLowerCase();
    const isIncomingDelivered = incomingStatus === "delivered" || incomingStatus === "entregue";
    const isExistingDelivered = existingStatus === "delivered" || existingStatus === "entregue";

    if (isExistingDelivered && !isIncomingDelivered) {
      return true;
    }
    if (!isExistingDelivered && !isIncomingDelivered && incomingStatus !== existingStatus) {
      return true;
    }
  }

  // 2. Valor total
  if (incoming.total !== undefined && incoming.total !== null) {
    const existingTotal = Number(existing.total ?? 0) || 0;
    const incomingTotal = Number(incoming.total);
    if (!Number.isNaN(incomingTotal) && Math.abs(incomingTotal - existingTotal) > 0.009) {
      return true;
    }
  }

  // 3. Itens do pedido
  if (incoming.items !== undefined) {
    if (normalizeItemsForComparison(existing.items) !== normalizeItemsForComparison(incoming.items)) {
      return true;
    }
  }

  // 4. Cupom, observação e modo de entrega
  if (
    incoming.applied_coupon !== undefined &&
    normalizeText(incoming.applied_coupon) !== normalizeText(existing.applied_coupon)
  ) {
    return true;
  }

  if (
    incoming.observation !== undefined &&
    normalizeText(incoming.observation) !== normalizeText(existing.observation)
  ) {
    return true;
  }

  if (incoming.delivery_mode !== undefined) {
    const existingMode = normalizeText(existing.delivery_mode || "delivery").toLowerCase();
    const incomingMode = normalizeText(incoming.delivery_mode || "delivery").toLowerCase();
    if (incomingMode !== existingMode) {
      return true;
    }
  }

  // 5. Dados de cliente, endereço, forma de pagamento, descontos e frete
  if (incoming.customer && typeof incoming.customer === "object") {
    const existingCust =
      existing.customer && typeof existing.customer === "object" ? existing.customer : {};
    const incomingCust = incoming.customer;

    for (const key of PROTECTED_CUSTOMER_STRING_FIELDS) {
      if (key in incomingCust) {
        if (normalizeText(incomingCust[key]) !== normalizeText(existingCust[key])) {
          return true;
        }
      }
    }

    for (const key of PROTECTED_CUSTOMER_NUMBER_FIELDS) {
      if (key in incomingCust && incomingCust[key] !== undefined && incomingCust[key] !== null) {
        const prevNum = Number(existingCust[key] ?? 0) || 0;
        const nextNum = Number(incomingCust[key]);
        if (!Number.isNaN(nextNum) && Math.abs(nextNum - prevNum) > 0.009) {
          return true;
        }
      }
    }

    if (
      "pecLoyaltyRequested" in incomingCust &&
      Boolean(incomingCust.pecLoyaltyRequested) !== Boolean(existingCust.pecLoyaltyRequested)
    ) {
      return true;
    }
  }

  return false;
}

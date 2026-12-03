import { DeliverySettingsConfig } from "../types";

export interface DeliveryFeeCalculationInput {
  deliverySettings?: DeliverySettingsConfig | Record<string, any> | null;
  deliveryMode: "delivery" | "pickup";
  subtotal: number;
  neighborhood?: string;
  address?: string;
  addressNumber?: string;
  city?: string;
  cep?: string;
}

export interface DeliveryFeeCalculationResult {
  fee: number;
  isFreeDelivery: boolean;
  requiresRemoteDistance: boolean;
  isAddressIncomplete: boolean;
  error?: string;
  note?: string;
  matchedNeighborhood?: string;
  estimatedTime?: string;
  fullAddress?: string;
}

export interface RemoteDeliveryFeeParams {
  tenantId: string;
  fullAddress: string;
  subtotal: number;
  addressParts: {
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    cep: string;
  };
  whatsapp?: string;
  useSavedAddressForFee?: boolean;
  maskedFields?: Record<string, boolean>;
}

export interface RemoteDeliveryFeeResponse {
  success: boolean;
  fallback?: boolean;
  fee: number;
  isFreeDelivery?: boolean;
  distanceKm?: number;
  neighborhood?: string;
  estimated_time?: string;
  message?: string;
  error?: string;
}

const normalizeNeighborhoodText = (val: string): string =>
  String(val || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const parseNumericSetting = (val: unknown): number => {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "string") {
    const parsed = Number(val.trim().replace(",", "."));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

const formatCurrencyBR = (value: number): string =>
  (Number(value) || 0).toFixed(2).replace(".", ",");

/**
 * Pure delivery fee evaluator shared between online store checkout (Cart)
 * and Chat Atendimento (ChatOrderTab).
 * Synchronous rules (disabled, pickup, free shipping threshold, neighborhood, fixed)
 * resolve immediately. Dynamic/distance stores signal `requiresRemoteDistance: true`
 * with the canonical `fullAddress` string for `/api/checkout/delivery-fee`.
 */
export function calculateDeliveryFee(
  input: DeliveryFeeCalculationInput
): DeliveryFeeCalculationResult {
  const {
    deliverySettings,
    deliveryMode,
    subtotal,
    neighborhood,
    address,
    addressNumber,
    city,
    cep,
  } = input;

  if (!deliverySettings?.enabled || deliveryMode === "pickup") {
    return {
      fee: 0,
      isFreeDelivery: true,
      requiresRemoteDistance: false,
      isAddressIncomplete: false,
      note:
        deliveryMode === "pickup"
          ? "Retirada na loja (sem taxa de entrega)"
          : "Entrega grátis (taxa desabilitada na loja)",
    };
  }

  const minFree = parseNumericSetting(deliverySettings?.minOrderForFreeDelivery);
  if (minFree > 0 && subtotal >= minFree) {
    return {
      fee: 0,
      isFreeDelivery: true,
      requiresRemoteDistance: false,
      isAddressIncomplete: false,
      note: `Frete grátis (pedido a partir de R$ ${formatCurrencyBR(minFree)})`,
    };
  }

  const dType =
    deliverySettings?.delivery_fee_type ||
    deliverySettings?.type ||
    "fixed";
  const isNeighborhoodType = dType === "neighborhood";
  const isDistanceType = dType === "dynamic" || dType === "distance";

  // 1. Modalidade Taxa por Bairro
  if (isNeighborhoodType) {
    const cleanNeighborhood = String(neighborhood || "").trim().toLowerCase();
    if (!cleanNeighborhood) {
      return {
        fee: 0,
        isFreeDelivery: false,
        requiresRemoteDistance: false,
        isAddressIncomplete: true,
        note: "Informe o bairro para calcular a taxa da loja",
      };
    }

    const activeNeighborhoods = (deliverySettings?.neighborhoods || []).filter(
      (n: any) => n && n.active !== false
    );

    const matchedExact = activeNeighborhoods.find(
      (n: any) => String(n.name || "").trim().toLowerCase() === cleanNeighborhood
    );
    const normalizedInput = normalizeNeighborhoodText(cleanNeighborhood);
    const matched =
      matchedExact ||
      activeNeighborhoods.find(
        (n: any) =>
          normalizeNeighborhoodText(String(n.name || "")) === normalizedInput
      );

    if (matched) {
      const feeVal = parseNumericSetting(matched.fee);
      return {
        fee: feeVal,
        isFreeDelivery: feeVal === 0,
        requiresRemoteDistance: false,
        isAddressIncomplete: false,
        matchedNeighborhood: matched.name,
        estimatedTime: matched.estimated_time,
        note: matched.estimated_time
          ? `Taxa automática (${matched.name} · ${matched.estimated_time})`
          : `Taxa automática (${matched.name})`,
      };
    }

    const defaultFee = deliverySettings?.defaultNeighborhoodFee;
    const parsedDefaultFee = parseNumericSetting(defaultFee);
    if (defaultFee !== undefined && parsedDefaultFee > 0) {
      const feeVal = parsedDefaultFee;
      return {
        fee: feeVal,
        isFreeDelivery: false,
        requiresRemoteDistance: false,
        isAddressIncomplete: false,
        note: "Taxa padrão aplicada (bairro não listado)",
      };
    }

    if (activeNeighborhoods.length > 0) {
      return {
        fee: 0,
        isFreeDelivery: false,
        requiresRemoteDistance: false,
        isAddressIncomplete: false,
        error: "Bairro fora da área de entrega atendida.",
        note: "Bairro fora da lista atendida pela loja",
      };
    }

    const fallbackFee = parseNumericSetting(deliverySettings?.fee);
    return {
      fee: fallbackFee,
      isFreeDelivery: fallbackFee === 0,
      requiresRemoteDistance: false,
      isAddressIncomplete: false,
      note:
        fallbackFee === 0
          ? "Entrega grátis pela configuração da loja"
          : "Taxa padrão da loja",
    };
  }

  // 2. Modalidade Taxa Fixa
  if (!isDistanceType) {
    const fixedFee = parseNumericSetting(deliverySettings?.fee);
    return {
      fee: fixedFee,
      isFreeDelivery: fixedFee === 0,
      requiresRemoteDistance: false,
      isAddressIncomplete: false,
      note:
        fixedFee === 0
          ? "Entrega grátis pela configuração da loja"
          : "Taxa fixa configurada na loja",
    };
  }

  // 3. Modalidade Taxa Dinâmica / Distância por KM
  const cleanAddress = String(address || "").trim();
  const cleanNeighborhood = String(neighborhood || "").trim();
  const cleanCity = String(city || "").trim();
  const cleanNumber = String(addressNumber || "").trim();
  const cleanCep = String(cep || "").trim();

  const isAddressIncomplete = !cleanAddress || !cleanNeighborhood || !cleanCity;
  const fullAddress = `${cleanAddress}, ${cleanNumber || "S/N"} - ${cleanNeighborhood}, ${cleanCity} ${
    cleanCep ? `- CEP: ${cleanCep}` : ""
  }`;

  return {
    fee: 0,
    isFreeDelivery: false,
    requiresRemoteDistance: true,
    isAddressIncomplete,
    fullAddress,
    note: isAddressIncomplete
      ? "Preencha Rua, Bairro e Cidade para calcular por distância"
      : undefined,
  };
}

export async function fetchRemoteDeliveryFee(
  params: RemoteDeliveryFeeParams
): Promise<RemoteDeliveryFeeResponse> {
  const res = await fetch("/api/checkout/delivery-fee", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      tenantId: params.tenantId,
      customerAddress: params.fullAddress,
      neighborhood: params.addressParts.neighborhood,
      orderTotal: params.subtotal,
      ...(params.whatsapp ? { whatsapp: params.whatsapp } : {}),
      ...(params.useSavedAddressForFee ? { useSavedAddressForFee: true } : {}),
      ...(params.maskedFields ? { maskedFields: params.maskedFields } : {}),
      addressParts: params.addressParts,
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok && !data) {
    throw new Error("Erro na comunicação para cálculo do frete");
  }
  return (
    data || {
      success: false,
      fee: 0,
      message: "Não foi possível calcular o frete.",
    }
  );
}

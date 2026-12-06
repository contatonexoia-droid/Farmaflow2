import { supabase } from "./supabase.js";
import { classifyProductTaxonomy } from "../lib/departments.js";
import type { EnrichableFieldKey } from "../utils/productCompleteness.js";
import type { DepartmentConfig } from "../types.js";

export type AiConfidenceLevel = "high" | "medium" | "low";

export type AiEnginePreferenceOption = "auto" | "openai" | "deterministic";

export interface AiProviderHealthEntry {
  provider: "gemini" | "gemini-lite" | "openai";
  label: string;
  model: string;
  status:
    | "OK"
    | "429 RPM"
    | "Cota/Saldo Esgotado"
    | "Chave Inválida"
    | "Não Configurada"
    | "Indisponível";
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface AiModelProbeWarning {
  model: string;
  status: string;
  latencyMs: number;
  detail: string;
}

export interface AiProvidersHealthResponse {
  checkedAt: string;
  anyHealthy: boolean;
  anyGeminiHealthy?: boolean;
  activeGeminiModel?: string | null;
  congestedModels?: AiModelProbeWarning[];
  availableGeminiFlashModels?: string[];
  resolvedPrimaryModel?: string | null;
  resolvedSecondaryModel?: string | null;
  providers: AiProviderHealthEntry[];
}

export interface ProductDetailsAiRequest {
  id?: string;
  name: string;
  barcode?: string;
  manufacturer?: string;
  category?: string;
  department?: string;
  presentation?: string;
  activePrinciple?: string;
  drugType?: string;
  requires_prescription?: boolean;
  tenantId?: string;
  aiEnginePreference?: "auto" | "openai";
}

export interface ProductDetailsAiBatchItem {
  id?: string;
  name: string;
  missingFields: string[];
  barcode?: string;
  manufacturer?: string;
  category?: string;
  department?: string;
  presentation?: string;
  activePrinciple?: string;
  drugType?: string;
  description?: string;
  indications?: string;
  usage?: string;
  requires_prescription?: boolean;
  isAiEnriched?: boolean;
}

export interface CatalogMiniBatchOutcome {
  id: string;
  name: string;
  barcode?: string;
  status: "updated" | "reused_cache" | "skipped_low_confidence" | "error";
  confidence: AiConfidenceLevel;
  confidenceReason: string;
  anvisaMatched: boolean;
  updatedFields: string[];
  patch: Record<string, any>;
  error?: string;
}

export interface EanPropagationSummary {
  updatedProducts: number;
  updatedStores: number;
  fieldsFilled: number;
  eansPropagated: number;
}

export interface CatalogMiniBatchResponse {
  items: Record<string, any>[];
  outcomes: CatalogMiniBatchOutcome[];
  propagation?: EanPropagationSummary;
  providerUsed?: string;
  providerModel?: string;
  recommendedDelayMs?: number;
}

export interface TenantEanHydrationResponse {
  totalScanned: number;
  matchedEans: number;
  updatedProducts: number;
  fieldsFilled: number;
  updatedItems: Array<{ id: string; patch: Record<string, any> }>;
  tokensUsed: 0;
}

async function getAiRequestHeaders(
  tenantId?: string,
  forceRefresh = false
): Promise<Record<string, string>> {
  let token = "";

  try {
    const { data } = await supabase.auth.getSession();
    let session = data?.session || null;

    const expiresAtMs = session?.expires_at ? Number(session.expires_at) * 1000 : 0;
    const isNearExpiry = expiresAtMs > 0 && expiresAtMs - Date.now() < 60000;

    if (forceRefresh || !session?.access_token || isNearExpiry) {
      const refreshed = await supabase.auth.refreshSession();
      if (refreshed?.data?.session?.access_token) {
        session = refreshed.data.session;
        if (typeof window !== "undefined") {
          try {
            const saved = localStorage.getItem("ff_session");
            const parsed = saved ? JSON.parse(saved) : {};
            localStorage.setItem(
              "ff_session",
              JSON.stringify({
                ...parsed,
                access_token: session.access_token,
                refresh_token: session.refresh_token || parsed?.refresh_token,
                expires_at: session.expires_at,
              })
            );
          } catch (_) {}
        }
      }
    }

    token = session?.access_token || "";
  } catch (_) {}

  if (!token && typeof window !== "undefined") {
    try {
      const saved = localStorage.getItem("ff_session");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.access_token) {
          token = String(parsed.access_token);
        }
      }
    } catch (_) {}
  }

  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(tenantId ? { "x-tenant-id": tenantId } : {}),
  };
}

const PRESCRIPTION_AND_CONTROLLED_KEYS = [
  "requires_prescription",
  "requiresPrescription",
  "prescription_required",
  "prescriptionRequired",
  "is_controlled",
  "isControlled",
  "controlled",
  "prescription_type",
  "prescriptionType",
  "retention",
  "retencao_receita",
  "retencaoReceita",
  "exige_receita",
  "tarja",
] as const;

function stripPrescriptionFields<T extends Record<string, any>>(obj: T): T {
  if (!obj || typeof obj !== "object") return obj;
  const copy: Record<string, any> = { ...obj };
  for (const key of PRESCRIPTION_AND_CONTROLLED_KEYS) {
    if (key in copy) delete copy[key];
  }
  return copy as T;
}

async function parseJsonSafe(response: Response): Promise<any> {
  try {
    return await response.json();
  } catch (_) {
    return null;
  }
}

function buildAiRequestError(status: number, data: any, fallbackMessage: string): Error {
  const err = new Error(data?.error || fallbackMessage) as Error & {
    statusCode: number;
    providerDiagnostics: string[];
    isQuotaExhausted: boolean;
    isRpmLimit: boolean;
    recommendedDelayMs: number;
  };
  err.statusCode = status;
  err.providerDiagnostics = Array.isArray(data?.providerDiagnostics)
    ? data.providerDiagnostics
    : data?.error
    ? [String(data.error)]
    : [];
  err.isQuotaExhausted = Boolean(data?.isQuotaExhausted);
  err.isRpmLimit = Boolean(data?.isRpmLimit || (status === 429 && !data?.isQuotaExhausted));
  err.recommendedDelayMs = Number(data?.recommendedDelayMs) || (status === 429 ? 15000 : 8000);
  return err;
}

export const checkCatalogAiHealth = async (
  tenantId?: string
): Promise<AiProvidersHealthResponse> => {
  const headers = await getAiRequestHeaders(tenantId);
  const url = tenantId
    ? `/api/ai/health-check?tenantId=${encodeURIComponent(tenantId)}`
    : "/api/ai/health-check";
  const response = await fetch(url, {
    method: "GET",
    headers,
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw buildAiRequestError(response.status, data, "Falha ao diagnosticar provedores de IA.");
  }
  return {
    checkedAt: String(data?.checkedAt || new Date().toISOString()),
    anyHealthy: Boolean(data?.anyHealthy),
    anyGeminiHealthy: Boolean(data?.anyGeminiHealthy),
    activeGeminiModel: data?.activeGeminiModel || null,
    congestedModels: Array.isArray(data?.congestedModels) ? data.congestedModels : [],
    availableGeminiFlashModels: Array.isArray(data?.availableGeminiFlashModels)
      ? data.availableGeminiFlashModels
      : [],
    resolvedPrimaryModel: data?.resolvedPrimaryModel || null,
    resolvedSecondaryModel: data?.resolvedSecondaryModel || null,
    providers: Array.isArray(data?.providers) ? data.providers : [],
  };
};

export const enrichCatalogMiniBatch = async (params: {
  tenantId: string;
  products: ProductDetailsAiBatchItem[];
  targetFields?: EnrichableFieldKey[];
  overwriteExisting?: boolean;
  persist?: boolean;
  propagateToOtherStores?: boolean;
  aiEnginePreference?: "auto" | "openai";
  signal?: AbortSignal;
}): Promise<CatalogMiniBatchResponse> => {
  const {
    tenantId,
    products,
    targetFields,
    overwriteExisting = false,
    persist = true,
    propagateToOtherStores = true,
    aiEnginePreference = "auto",
    signal,
  } = params;

  if (!Array.isArray(products) || products.length === 0) {
    return { items: [], outcomes: [] };
  }

  const headers = await getAiRequestHeaders(tenantId);
  const response = await fetch("/api/ai/enrich-batch", {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      tenantId,
      products,
      targetFields,
      overwriteExisting,
      persist,
      propagateToOtherStores,
      aiEnginePreference,
    }),
  });

  const data = await parseJsonSafe(response);

  if (!response.ok) {
    throw buildAiRequestError(
      response.status,
      data,
      response.status === 429
        ? "Limite temporário de requisições à IA atingido (429)."
        : "Falha ao enriquecer mini-lote de produtos com IA."
    );
  }

  const rawItems = Array.isArray(data?.items) ? data.items : [];
  const rawOutcomes = Array.isArray(data?.outcomes)
    ? data.outcomes.map((o: any) => ({
        ...o,
        patch: o?.patch ? stripPrescriptionFields(o.patch) : {},
      }))
    : [];

  const normalizedItems = products.map((origProd, idx) => {
    const item = stripPrescriptionFields(rawItems[idx] || {});
    if (!item || Object.keys(item).length === 0) return {};

    const classified = classifyProductTaxonomy({
      name: origProd?.name || "",
      activePrinciple: item.activePrinciple || origProd.activePrinciple,
      description: item.description,
      rawCategory: item.category || origProd.category,
      drugType: item.drugType,
      indications: item.indications,
      manufacturer: item.manufacturer || origProd.manufacturer,
    });

    return stripPrescriptionFields({
      ...item,
      department: classified.department,
      category: item.category || classified.subcategory,
    });
  });

  return {
    items: normalizedItems,
    outcomes: rawOutcomes,
    propagation: data?.propagation,
    providerUsed: data?.providerUsed,
    providerModel: data?.providerModel,
    recommendedDelayMs: Number(data?.recommendedDelayMs) || 350,
  };
};

export const hydrateCatalogByEanBase = async (params: {
  tenantId: string;
  productIds?: string[];
}): Promise<TenantEanHydrationResponse> => {
  const { tenantId, productIds } = params;
  const headers = await getAiRequestHeaders(tenantId);

  const response = await fetch("/api/ai/hydrate-by-ean", {
    method: "POST",
    headers,
    body: JSON.stringify({
      tenantId,
      ...(Array.isArray(productIds) && productIds.length > 0 ? { productIds } : {}),
    }),
  });

  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(data?.error || "Falha ao preencher dados técnicos pela base EAN do FarmaFlow.");
  }

  return {
    totalScanned: Number(data?.totalScanned || 0),
    matchedEans: Number(data?.matchedEans || 0),
    updatedProducts: Number(data?.updatedProducts || 0),
    fieldsFilled: Number(data?.fieldsFilled || 0),
    updatedItems: Array.isArray(data?.updatedItems)
      ? data.updatedItems.map((it: any) => ({
          ...it,
          patch: it?.patch ? stripPrescriptionFields(it.patch) : {},
        }))
      : [],
    tokensUsed: 0,
  };
};

export interface ProductCategorizeBatchItem {
  id: string;
  name: string;
  barcode?: string;
  manufacturer?: string;
  category?: string;
  department?: string;
  activePrinciple?: string;
  drugType?: string;
  description?: string;
  requires_prescription?: boolean;
}

export interface CatalogCategorizeOutcome {
  id: string;
  name: string;
  barcode?: string;
  status: "updated" | "unchanged" | "skipped_low_confidence" | "error";
  oldDepartment: string;
  oldCategory: string;
  newDepartment: string;
  newCategory: string;
  confidence: AiConfidenceLevel;
  reason: string;
  anvisaMatched: boolean;
  updatedFields: string[];
  patch: Record<string, any>;
  error?: string;
}

export const categorizeCatalogMiniBatch = async (params: {
  tenantId: string;
  products: ProductCategorizeBatchItem[];
  departments?: DepartmentConfig[];
  persist?: boolean;
  aiEnginePreference?: AiEnginePreferenceOption;
  signal?: AbortSignal;
}): Promise<{
  outcomes: CatalogCategorizeOutcome[];
  resolvedWithoutAi: number;
  providerUsed?: string;
  providerModel?: string;
  recommendedDelayMs?: number;
  aiFallbackNotice?: string;
  providerDiagnostics?: string[];
}> => {
  const { tenantId, products, departments, persist = true, aiEnginePreference = "auto", signal } = params;

  if (!Array.isArray(products) || products.length === 0) {
    return { outcomes: [], resolvedWithoutAi: 0 };
  }

  const bodyPayload = JSON.stringify({
    tenantId,
    products,
    departments,
    persist,
    aiEnginePreference,
  });

  let headers = await getAiRequestHeaders(tenantId, false);
  let response = await fetch("/api/ai/categorize-batch", {
    method: "POST",
    headers,
    signal,
    body: bodyPayload,
  });

  // Se o servidor retornar 401 (token expirado durante lote longo), força refreshSession() e reenvia 1x
  if (response.status === 401) {
    headers = await getAiRequestHeaders(tenantId, true);
    response = await fetch("/api/ai/categorize-batch", {
      method: "POST",
      headers,
      signal,
      body: bodyPayload,
    });
  }

  const data = await parseJsonSafe(response);

  if (!response.ok) {
    throw buildAiRequestError(
      response.status,
      data,
      response.status === 429
        ? "Limite temporário de requisições à IA atingido (429)."
        : "Falha ao organizar categorias com IA no servidor."
    );
  }

  return {
    outcomes: Array.isArray(data?.outcomes)
      ? data.outcomes.map((o: any) => ({
          ...o,
          patch: o?.patch ? stripPrescriptionFields(o.patch) : {},
        }))
      : [],
    resolvedWithoutAi: Number(data?.resolvedWithoutAi) || 0,
    providerUsed: data?.providerUsed,
    providerModel: data?.providerModel,
    recommendedDelayMs: Number(data?.recommendedDelayMs) || 2000,
    aiFallbackNotice: data?.aiFallbackNotice || undefined,
    providerDiagnostics: Array.isArray(data?.providerDiagnostics)
      ? data.providerDiagnostics
      : undefined,
  };
};

export const revertCatalogCategoriesBatch = async (params: {
  tenantId: string;
  items: Array<{ id: string; oldCategory: string }>;
}): Promise<{
  revertedCount: number;
  revertedItems: Array<{ id: string; category: string }>;
}> => {
  const { tenantId, items } = params;
  if (!Array.isArray(items) || items.length === 0) {
    return { revertedCount: 0, revertedItems: [] };
  }

  const bodyPayload = JSON.stringify({ tenantId, items });
  let headers = await getAiRequestHeaders(tenantId, false);
  let response = await fetch("/api/v1/products/revert-categories", {
    method: "POST",
    headers,
    body: bodyPayload,
  });

  if (response.status === 401) {
    headers = await getAiRequestHeaders(tenantId, true);
    response = await fetch("/api/v1/products/revert-categories", {
      method: "POST",
      headers,
      body: bodyPayload,
    });
  }

  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(data?.error || "Falha ao desfazer alterações de categoria no servidor.");
  }

  return {
    revertedCount: Number(data?.revertedCount || 0),
    revertedItems: Array.isArray(data?.revertedItems) ? data.revertedItems : [],
  };
};

export const fetchProductDetailsBatch = async (
  productsToEnrich: ProductDetailsAiBatchItem[],
  tenantId?: string
) => {
  if (!Array.isArray(productsToEnrich) || productsToEnrich.length === 0) return [];

  try {
    const headers = await getAiRequestHeaders(tenantId);
    const response = await fetch("/api/ai/enrich-batch", {
      method: "POST",
      headers,
      body: JSON.stringify({
        products: productsToEnrich,
        ...(tenantId ? { tenantId } : {}),
        persist: false,
      }),
    });

    const data = await parseJsonSafe(response);

    if (!response.ok) {
      if (response.status === 429) {
        throw new Error("LIMITE_IA_ATINGIDO");
      }
      throw new Error(data?.error || "Falha ao enriquecer lote de produtos com IA.");
    }

    const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];

    return productsToEnrich.map((origProd, idx) => {
      const item = stripPrescriptionFields(items[idx] || {});
      if (!item || Object.keys(item).length === 0) return {};

      const classified = classifyProductTaxonomy({
        name: origProd?.name || "",
        activePrinciple: item.activePrinciple || origProd.activePrinciple,
        description: item.description,
        rawCategory: item.category || origProd.category,
        drugType: item.drugType,
        indications: item.indications,
        manufacturer: item.manufacturer || origProd.manufacturer,
      });

      return stripPrescriptionFields({
        ...item,
        department: classified.department,
        category: item.category || classified.subcategory,
      });
    });
  } catch (e: any) {
    console.error("Erro Gemini Batch Details:", e);
    if (
      e?.message === "LIMITE_IA_ATINGIDO" ||
      String(e?.message || "").includes("429") ||
      String(e?.message || "").includes("RESOURCE_EXHAUSTED")
    ) {
      throw e;
    }
    return productsToEnrich.map(() => ({}));
  }
};

export const fetchProductDetails = async (input: string | ProductDetailsAiRequest) => {
  const payload: ProductDetailsAiRequest =
    typeof input === "string" ? { name: input } : { ...input };

  if (!payload.name || !payload.name.trim()) {
    throw new Error("Informe o nome do produto antes de gerar os dados com IA.");
  }

  try {
    const headers = await getAiRequestHeaders(payload.tenantId);
    const response = await fetch("/api/ai/enrich-product", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    const data = await parseJsonSafe(response);

    if (!response.ok) {
      throw new Error(data?.error || "Erro na comunicação com o servidor de IA.");
    }

    const rawResult = data?.data || data;
    if (!rawResult || typeof rawResult !== "object") {
      throw new Error("Resposta inválida recebida do servidor de IA.");
    }
    const result = stripPrescriptionFields(rawResult);

    const classified = classifyProductTaxonomy({
      name: payload.name,
      activePrinciple: result.activePrinciple || payload.activePrinciple,
      description: result.description,
      rawCategory: result.category || payload.category,
      drugType: result.drugType,
      indications: result.indications,
      manufacturer: result.manufacturer || payload.manufacturer,
    });

    return stripPrescriptionFields({
      ...result,
      department: classified.department,
      category: result.category || classified.subcategory,
    });
  } catch (e: any) {
    console.error("Erro ao enriquecer produto com IA:", e);
    throw new Error(e?.message || "Erro na comunicação com a IA.");
  }
};

export const generateAiProductImage = async (productName: string, tenantId?: string) => {
  if (!productName || !productName.trim()) {
    throw new Error("Informe o nome do produto antes de gerar a imagem com IA.");
  }

  try {
    const headers = await getAiRequestHeaders(tenantId);
    const response = await fetch("/api/ai/generate-product-image", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: productName,
        ...(tenantId ? { tenantId } : {}),
      }),
    });

    const data = await parseJsonSafe(response);

    if (!response.ok) {
      throw new Error(data?.error || "Falha ao gerar imagem do produto com IA.");
    }

    if (!data?.image) {
      throw new Error("Nenhuma imagem foi gerada para este produto.");
    }

    return data.image;
  } catch (e: any) {
    console.error("Erro ao gerar imagem do produto com IA:", e);
    throw new Error(e?.message || "Falha ao gerar imagem com IA.");
  }
};

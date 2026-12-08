import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Sparkles,
  X,
  CheckCircle2,
  AlertTriangle,
  Database,
  Loader2,
  PauseCircle,
  Play,
  SlidersHorizontal,
  PackageCheck,
  ShieldCheck,
  AlertCircle,
  Zap,
  RotateCcw,
} from 'lucide-react';
import { Product } from '../types';
import { OFFICIAL_DEPARTMENTS } from '../lib/departments';
import {
  ALL_ENRICHABLE_FIELDS,
  CatalogCompletenessStats,
  ENRICHABLE_FIELD_LABELS,
  EnrichableFieldKey,
  getCatalogCompletenessStats,
  getMissingEnrichableFields,
  isEnrichableFieldEmpty,
  isMedicationProduct,
  isProductIncomplete,
  resolveProductOfficialDepartment,
} from '../utils/productCompleteness';
import {
  CatalogMiniBatchOutcome,
  EanPropagationSummary,
  hydrateCatalogByEanBase,
} from '../services/gemini';
import { patchCachedProductsForTenant } from '../services/storage';
import { supabase } from '../services/supabase';

interface CatalogAiEnrichmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  isNetworkMaster?: boolean;
  products: Product[];
  selectedProductIds: Set<string>;
  onProductsMerged: (updatedProducts: Product[]) => void;
}

interface OpenAiEnrichHealthReport {
  ok: boolean;
  configured: boolean;
  provider: 'openai';
  model: string;
  reasoningEffort?: 'minimal' | 'low' | null;
  status: string;
  latencyMs: number;
  detail: string;
}

interface StatsDelta {
  incomplete: number;
  missingDescription: number;
  missingActivePrinciple: number;
  missingPresentation: number;
  missingIndications: number;
  missingUsage: number;
}

type EnrichmentScope = 'incomplete' | 'selected' | 'all';
type ModalStage = 'config' | 'running' | 'report';

const QUANTITY_PRESETS = [20, 50, 100, 250, 500];
const PASS0_CHUNK_SIZE = 300;
const OPENAI_BATCH_SIZE = 15;
const OPENAI_FALLBACK_SUBBATCH_SIZE = 5;
const MAX_OPENAI_CONCURRENCY = 3;

const EMPTY_STATS_DELTA: StatsDelta = {
  incomplete: 0,
  missingDescription: 0,
  missingActivePrinciple: 0,
  missingPresentation: 0,
  missingIndications: 0,
  missingUsage: 0,
};

function computeProductFieldFlags(p: Product) {
  const isMed = isMedicationProduct(p);
  const missDesc = isEnrichableFieldEmpty(p, 'description');
  const missAct = isMed && isEnrichableFieldEmpty(p, 'activePrinciple');
  const missPres = isEnrichableFieldEmpty(p, 'presentation');
  const missInd = isEnrichableFieldEmpty(p, 'indications');
  const missUsage = isEnrichableFieldEmpty(p, 'usage');
  const incomplete = missDesc || missAct || missPres || missInd || missUsage;
  return {
    incomplete,
    missDesc,
    missAct,
    missPres,
    missInd,
    missUsage,
  };
}

export const CatalogAiEnrichmentModal: React.FC<CatalogAiEnrichmentModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  isNetworkMaster = false,
  products,
  selectedProductIds,
  onProductsMerged,
}) => {
  const [stage, setStage] = useState<ModalStage>('config');
  const [scope, setScope] = useState<EnrichmentScope>('incomplete');
  const [departmentFilter, setDepartmentFilter] = useState<string>('Todos');
  const [prioritizeInStock, setPrioritizeInStock] = useState<boolean>(true);
  const [overwriteExisting, setOverwriteExisting] = useState<boolean>(false);
  const [propagateToOtherStores, setPropagateToOtherStores] = useState<boolean>(true);
  const [targetFields, setTargetFields] = useState<EnrichableFieldKey[]>([
    ...ALL_ENRICHABLE_FIELDS,
  ]);
  const [quantityLimit, setQuantityLimit] = useState<number>(50);

  // OpenAI Health check state
  const [activeOpenAiModel, setActiveOpenAiModel] = useState<string>('gpt-4.1-mini');
  const [isCheckingHealth, setIsCheckingHealth] = useState<boolean>(false);
  const [healthReport, setHealthReport] = useState<OpenAiEnrichHealthReport | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Instant 0-token EAN hydration state
  const [isHydratingByEan, setIsHydratingByEan] = useState<boolean>(false);
  const [eanHydrationFeedback, setEanHydrationFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Memória anti-repetição persistente por loja (evita reprocessar itens já analisados/bloqueados quando overwriteExisting=false)
  const memoryStorageKey = useMemo(() => `ff_enriched_handled_${tenantId}`, [tenantId]);
  const [handledMemoryIds, setHandledMemoryIds] = useState<Set<string>>(() => {
    if (typeof window === 'undefined' || !tenantId) return new Set();
    try {
      const saved = localStorage.getItem(`ff_enriched_handled_${tenantId}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed.map((id) => String(id)));
      }
    } catch (_) {}
    return new Set();
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !tenantId) return;
    try {
      const saved = localStorage.getItem(memoryStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        setHandledMemoryIds(
          Array.isArray(parsed) ? new Set(parsed.map((id) => String(id))) : new Set()
        );
      } else {
        setHandledMemoryIds(new Set());
      }
    } catch (_) {
      setHandledMemoryIds(new Set());
    }
  }, [memoryStorageKey, tenantId]);

  useEffect(() => {
    if (typeof window === 'undefined' || !tenantId) return;
    try {
      const arr = Array.from(handledMemoryIds).slice(-12000);
      localStorage.setItem(memoryStorageKey, JSON.stringify(arr));
    } catch (_) {}
  }, [handledMemoryIds, memoryStorageKey, tenantId]);

  const handleClearHandledMemory = () => {
    setHandledMemoryIds(new Set());
    if (typeof window !== 'undefined' && tenantId) {
      try {
        localStorage.removeItem(memoryStorageKey);
      } catch (_) {}
    }
  };

  // Runtime state
  const [totalQueued, setTotalQueued] = useState<number>(0);
  const [processedCount, setProcessedCount] = useState<number>(0);
  const [currentBatchNames, setCurrentBatchNames] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<CatalogMiniBatchOutcome[]>([]);
  const [propagatedProductsCount, setPropagatedProductsCount] = useState<number>(0);
  const [propagatedFieldsCount, setPropagatedFieldsCount] = useState<number>(0);
  const [wasCancelled, setWasCancelled] = useState<boolean>(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [errorDiagnostics, setErrorDiagnostics] = useState<string[]>([]);
  const [waitCountdownSec, setWaitCountdownSec] = useState<number | null>(null);
  const [executionPhase, setExecutionPhase] = useState<'pass0' | 'openai' | null>(null);
  const [activeConcurrency, setActiveConcurrency] = useState<number>(MAX_OPENAI_CONCURRENCY);
  const [activeProviderLabel, setActiveProviderLabel] = useState<string>('');
  const [statsDelta, setStatsDelta] = useState<StatsDelta>(EMPTY_STATS_DELTA);

  const productsRef = useRef<Product[]>(products);
  productsRef.current = products;

  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelledFlagRef = useRef<boolean>(false);
  const activeQueueSnapshotRef = useRef<Product[]>([]);
  const processedIdsRef = useRef<Set<string>>(new Set());
  const pendingMergedProductsRef = useRef<Map<string, Product>>(new Map());
  const statsDeltaRef = useRef<StatsDelta>({ ...EMPTY_STATS_DELTA });
  const frozenStatsRef = useRef<CatalogCompletenessStats | null>(null);
  const frozenEligibleProductsRef = useRef<Product[]>([]);
  const healthLoadedSessionRef = useRef<string>('');

  const getAuthHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
    let token = '';
    try {
      const { data } = await supabase.auth.getSession();
      let session = data?.session || null;
      const expiresAtMs = session?.expires_at ? Number(session.expires_at) * 1000 : 0;
      const isNearExpiry = expiresAtMs > 0 && expiresAtMs - Date.now() < 60000;
      if (forceRefresh || !session?.access_token || isNearExpiry) {
        const refreshed = await supabase.auth.refreshSession();
        if (refreshed?.data?.session?.access_token) {
          session = refreshed.data.session;
          if (typeof window !== 'undefined') {
            try {
              const saved = localStorage.getItem('ff_session');
              const parsed = saved ? JSON.parse(saved) : {};
              localStorage.setItem(
                'ff_session',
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
      token = session?.access_token || '';
    } catch (_) {}

    if (!token && typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('ff_session');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.access_token) token = String(parsed.access_token);
        }
      } catch (_) {}
    }

    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
    };
  };

  // Carrega modelo OpenAI real configurado no backend (0 tokens) ao abrir o modal
  useEffect(() => {
    if (!isOpen) {
      healthLoadedSessionRef.current = '';
      return;
    }
    if (!tenantId) return;
    if (healthLoadedSessionRef.current === tenantId) return;
    healthLoadedSessionRef.current = tenantId;

    let isMounted = true;
    const loadActiveOpenAiModel = async () => {
      try {
        const headers = await getAuthHeaders(false);
        const res = await fetch(
          `/api/ai/enrich-health?tenantId=${encodeURIComponent(tenantId)}`,
          { method: 'GET', headers }
        );
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (isMounted && data?.model) {
            setActiveOpenAiModel(String(data.model));
            setHealthReport(data as OpenAiEnrichHealthReport);
          }
        }
      } catch (_) {}
    };

    void loadActiveOpenAiModel();
    return () => {
      isMounted = false;
    };
  }, [isOpen, tenantId]);

  // Diagnóstico completo calculado apenas ao abrir ou após concluir/pausar (zero recálculo durante lotes)
  const baseStats = useMemo(() => {
    if (stage === 'running' && frozenStatsRef.current) {
      return frozenStatsRef.current;
    }
    const next = getCatalogCompletenessStats(products);
    frozenStatsRef.current = next;
    return next;
  }, [stage, products]);

  // Atualização estritamente incremental em memória dos 6 cards do topo durante 'running'
  const displayStats = useMemo<CatalogCompletenessStats>(() => {
    if (stage !== 'running') return baseStats;
    return {
      total: baseStats.total,
      incomplete: Math.max(0, baseStats.incomplete + statsDelta.incomplete),
      missingDescription: Math.max(
        0,
        baseStats.missingDescription + statsDelta.missingDescription
      ),
      missingActivePrinciple: Math.max(
        0,
        baseStats.missingActivePrinciple + statsDelta.missingActivePrinciple
      ),
      missingPresentation: Math.max(
        0,
        baseStats.missingPresentation + statsDelta.missingPresentation
      ),
      missingIndications: Math.max(
        0,
        baseStats.missingIndications + statsDelta.missingIndications
      ),
      missingUsage: Math.max(0, baseStats.missingUsage + statsDelta.missingUsage),
    };
  }, [stage, baseStats, statsDelta]);

  const eligibleProducts = useMemo(() => {
    if (stage === 'running' && frozenEligibleProductsRef.current.length > 0) {
      return frozenEligibleProductsRef.current;
    }

    const selectedTargetFields =
      targetFields.length > 0 ? targetFields : ALL_ENRICHABLE_FIELDS;

    let pool = products.filter((p) => {
      if (!p || !p.id || !p.name || !p.name.trim()) return false;

      // Blindagem anti-repetição: não reinclui itens já analisados/bloqueados quando não estiver sobrescrevendo
      if (!overwriteExisting && handledMemoryIds.has(p.id)) {
        return false;
      }

      if (scope === 'selected' && !selectedProductIds.has(p.id)) {
        return false;
      }

      if (departmentFilter !== 'Todos') {
        const dept = resolveProductOfficialDepartment(p);
        if (dept !== departmentFilter) return false;
      }

      if (scope === 'incomplete') {
        if (overwriteExisting) {
          return isProductIncomplete(p, selectedTargetFields);
        }
        return getMissingEnrichableFields(p, selectedTargetFields).length > 0;
      }

      if (!overwriteExisting) {
        return getMissingEnrichableFields(p, selectedTargetFields).length > 0;
      }

      if (
        selectedTargetFields.length === 1 &&
        selectedTargetFields[0] === 'activePrinciple' &&
        !isMedicationProduct(p)
      ) {
        return false;
      }

      return true;
    });

    if (prioritizeInStock) {
      pool = [...pool].sort((a, b) => {
        const aInStock = Number(a.stock) > 0 ? 1 : 0;
        const bInStock = Number(b.stock) > 0 ? 1 : 0;
        if (aInStock !== bInStock) return bInStock - aInStock;
        return Number(b.stock || 0) - Number(a.stock || 0);
      });
    }

    frozenEligibleProductsRef.current = pool;
    return pool;
  }, [
    stage,
    products,
    scope,
    selectedProductIds,
    departmentFilter,
    targetFields,
    overwriteExisting,
    prioritizeInStock,
    handledMemoryIds,
  ]);

  const eligibleInStockCount = useMemo(
    () => eligibleProducts.filter((p) => Number(p.stock) > 0).length,
    [eligibleProducts]
  );

  const queueToRun = useMemo(() => {
    const safeLimit = Math.max(1, Math.min(Number(quantityLimit) || 1, eligibleProducts.length));
    return eligibleProducts.slice(0, safeLimit);
  }, [eligibleProducts, quantityLimit]);

  const summary = useMemo(() => {
    let updated = 0;
    let reusedCache = 0;
    let skippedLow = 0;
    let errors = 0;
    let anvisaHits = 0;

    for (const o of outcomes) {
      if (o.anvisaMatched && (o.status === 'updated' || o.status === 'reused_cache')) {
        anvisaHits++;
      }
      if (o.status === 'updated') updated++;
      else if (o.status === 'reused_cache') reusedCache++;
      else if (o.status === 'skipped_low_confidence') skippedLow++;
      else if (o.status === 'error') errors++;
    }

    return { updated, reusedCache, skippedLow, errors, anvisaHits };
  }, [outcomes]);

  const reviewableOutcomes = useMemo(
    () =>
      outcomes.filter(
        (o) => o.status === 'skipped_low_confidence' || o.status === 'error'
      ),
    [outcomes]
  );

  if (!isOpen) return null;

  const toggleTargetField = (field: EnrichableFieldKey) => {
    setTargetFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field]
    );
  };

  const handleHydrateByEanBase = async () => {
    if (isHydratingByEan || !tenantId) return;
    setIsHydratingByEan(true);
    setEanHydrationFeedback(null);

    try {
      const report = await hydrateCatalogByEanBase({ tenantId });
      if (report.updatedItems.length > 0) {
        const productById = new Map<string, Product>();
        products.forEach((p) => productById.set(p.id, p));

        const mergedForState: Product[] = [];
        for (const item of report.updatedItems) {
          const orig = productById.get(item.id);
          if (!orig) continue;
          const patch = item.patch || {};
          mergedForState.push({
            ...orig,
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.activePrinciple !== undefined
              ? { activePrinciple: patch.activePrinciple }
              : {}),
            ...(patch.presentation !== undefined ? { presentation: patch.presentation } : {}),
            ...(patch.indications !== undefined ? { indications: patch.indications } : {}),
            ...(patch.usage !== undefined ? { usage: patch.usage } : {}),
            ...(patch.drugType !== undefined ? { drugType: patch.drugType } : {}),
            isAiEnriched: true,
          });
        }

        if (mergedForState.length > 0) {
          onProductsMerged(mergedForState);
          await patchCachedProductsForTenant(tenantId, mergedForState);
        }
      }

      setEanHydrationFeedback({
        type: 'success',
        message:
          report.updatedProducts > 0
            ? `${report.updatedProducts} produto(s) e ${report.fieldsFilled} campo(s) preenchidos gratuitamente pela base EAN do FarmaFlow (0 tokens)!`
            : `Nenhum item novo compatível encontrado na base EAN (${report.matchedEans} EAN(s) já estavam completos). 0 tokens gastos.`,
      });
    } catch (err: any) {
      setEanHydrationFeedback({
        type: 'error',
        message: err?.message || 'Erro ao preencher dados técnicos pela base EAN.',
      });
    } finally {
      setIsHydratingByEan(false);
    }
  };

  const handleCheckOpenAiHealth = async () => {
    if (isCheckingHealth) return;
    setIsCheckingHealth(true);
    setHealthError(null);
    try {
      let headers = await getAuthHeaders(false);
      let res = await fetch(
        `/api/ai/enrich-health?tenantId=${encodeURIComponent(tenantId)}&probe=1`,
        { method: 'GET', headers }
      );
      if (res.status === 401) {
        headers = await getAuthHeaders(true);
        res = await fetch(
          `/api/ai/enrich-health?tenantId=${encodeURIComponent(tenantId)}&probe=1`,
          { method: 'GET', headers }
        );
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível testar a conexão com a API da OpenAI.');
      }
      if (data?.model) {
        setActiveOpenAiModel(String(data.model));
      }
      setHealthReport(data as OpenAiEnrichHealthReport);
    } catch (err: any) {
      setHealthError(err?.message || 'Não foi possível verificar a API da OpenAI.');
    } finally {
      setIsCheckingHealth(false);
    }
  };

  const sleepWithCountdown = async (totalMs: number) => {
    const totalSec = Math.max(1, Math.ceil(totalMs / 1000));
    for (let s = totalSec; s > 0; s--) {
      if (cancelledFlagRef.current) break;
      setWaitCountdownSec(s);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setWaitCountdownSec(null);
  };

  const postEnrichEndpoint = async <T,>(
    url: string,
    payload: Record<string, any>,
    signal?: AbortSignal
  ): Promise<T> => {
    let headers = await getAuthHeaders(false);
    let res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (res.status === 401) {
      headers = await getAuthHeaders(true);
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal,
      });
    }

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const retryHeader = res.headers.get('retry-after');
      let retryAfterHeaderMs = 0;
      if (retryHeader) {
        const numeric = Number(retryHeader);
        if (Number.isFinite(numeric) && numeric > 0) {
          retryAfterHeaderMs = numeric * 1000;
        } else {
          const parsedDate = Date.parse(retryHeader);
          if (Number.isFinite(parsedDate)) {
            retryAfterHeaderMs = Math.max(0, parsedDate - Date.now());
          }
        }
      }

      const err = new Error(
        data?.error || `Falha na requisição (${res.status}).`
      ) as any;
      err.statusCode = res.status;
      err.isQuotaExhausted = Boolean(data?.isQuotaExhausted);
      err.isRpmLimit = Boolean(data?.isRpmLimit);
      err.providerDiagnostics = Array.isArray(data?.providerDiagnostics)
        ? data.providerDiagnostics
        : [];
      err.recommendedDelayMs =
        retryAfterHeaderMs ||
        Number(data?.retryAfterMs) ||
        Number(data?.recommendedDelayMs) ||
        (res.status === 429 ? 4000 : 3000);
      throw err;
    }

    return data as T;
  };

  const mapProductsPayload = (items: Product[]) =>
    items.map((p) => ({
      id: p.id,
      name: p.name,
      missingFields: overwriteExisting
        ? targetFields
        : getMissingEnrichableFields(p, targetFields),
      barcode: p.barcode || '',
      manufacturer: p.manufacturer || '',
      category: p.category || '',
      department: resolveProductOfficialDepartment(p),
      presentation: p.presentation || '',
      activePrinciple: p.activePrinciple || '',
      drugType: p.drugType || '',
      description: p.description || '',
      indications: p.indications || '',
      usage: p.usage || '',
      requires_prescription: Boolean(p.requires_prescription),
      isAiEnriched: Boolean(p.isAiEnriched),
    }));

  const flushPendingMergedProducts = async () => {
    const mergedList = Array.from(pendingMergedProductsRef.current.values());
    if (mergedList.length === 0) return;
    pendingMergedProductsRef.current.clear();
    onProductsMerged(mergedList);
    try {
      await patchCachedProductsForTenant(tenantId, mergedList);
    } catch (_) {}
  };

  const executeEnrichmentRun = async (isResume = false) => {
    if (targetFields.length === 0) return;

    const activeQueue =
      !isResume || activeQueueSnapshotRef.current.length === 0
        ? [...queueToRun]
        : activeQueueSnapshotRef.current;

    if (activeQueue.length === 0) return;

    if (!isResume) {
      activeQueueSnapshotRef.current = activeQueue;
      processedIdsRef.current = new Set();
      pendingMergedProductsRef.current = new Map();
      statsDeltaRef.current = { ...EMPTY_STATS_DELTA };
      setStatsDelta({ ...EMPTY_STATS_DELTA });
      setTotalQueued(activeQueue.length);
      setProcessedCount(0);
      setCurrentBatchNames([]);
      setOutcomes([]);
      setPropagatedProductsCount(0);
      setPropagatedFieldsCount(0);
      setActiveProviderLabel('');
    }

    const remainingProducts = activeQueue.filter(
      (p) => !processedIdsRef.current.has(p.id)
    );
    if (remainingProducts.length === 0) return;

    cancelledFlagRef.current = false;
    abortControllerRef.current = new AbortController();

    setStage('running');
    setWaitCountdownSec(null);
    setFatalError(null);
    setErrorDiagnostics([]);
    setWasCancelled(false);
    setActiveConcurrency(MAX_OPENAI_CONCURRENCY);

    const accumulatedOutcomes: CatalogMiniBatchOutcome[] = !isResume ? [] : [...outcomes];
    const productsById = new Map<string, Product>(
      productsRef.current.map((p) => {
        const pending = pendingMergedProductsRef.current.get(p.id);
        return [p.id, pending || p];
      })
    );
    const nextHandledMemory = new Set<string>(handledMemoryIds);

    const recordOutcomes = (
      chunkOutcomes: CatalogMiniBatchOutcome[],
      propagation?: EanPropagationSummary
    ) => {
      let added = false;
      let deltaChanged = false;

      if (Array.isArray(chunkOutcomes) && chunkOutcomes.length > 0) {
        for (const outcome of chunkOutcomes) {
          if (!outcome?.id || processedIdsRef.current.has(outcome.id)) continue;
          processedIdsRef.current.add(outcome.id);
          accumulatedOutcomes.push(outcome);
          added = true;

          if (
            outcome.status === 'updated' ||
            outcome.status === 'reused_cache' ||
            outcome.status === 'skipped_low_confidence'
          ) {
            nextHandledMemory.add(outcome.id);
          }

          if (outcome.status === 'updated' || outcome.status === 'reused_cache') {
            const orig = productsById.get(outcome.id);
            if (orig) {
              const patch = outcome.patch || {};
              const updatedProd: Product = {
                ...orig,
                ...(patch.description !== undefined ? { description: patch.description } : {}),
                ...(patch.activePrinciple !== undefined
                  ? { activePrinciple: patch.activePrinciple }
                  : {}),
                ...(patch.presentation !== undefined ? { presentation: patch.presentation } : {}),
                ...(patch.indications !== undefined ? { indications: patch.indications } : {}),
                ...(patch.usage !== undefined ? { usage: patch.usage } : {}),
                ...(patch.drugType !== undefined ? { drugType: patch.drugType } : {}),
                ...(patch.category !== undefined ? { category: patch.category } : {}),
                ...(patch.manufacturer !== undefined ? { manufacturer: patch.manufacturer } : {}),
                isAiEnriched: true,
              };

              const beforeFlags = computeProductFieldFlags(orig);
              const afterFlags = computeProductFieldFlags(updatedProd);
              statsDeltaRef.current = {
                incomplete:
                  statsDeltaRef.current.incomplete +
                  ((afterFlags.incomplete ? 1 : 0) - (beforeFlags.incomplete ? 1 : 0)),
                missingDescription:
                  statsDeltaRef.current.missingDescription +
                  ((afterFlags.missDesc ? 1 : 0) - (beforeFlags.missDesc ? 1 : 0)),
                missingActivePrinciple:
                  statsDeltaRef.current.missingActivePrinciple +
                  ((afterFlags.missAct ? 1 : 0) - (beforeFlags.missAct ? 1 : 0)),
                missingPresentation:
                  statsDeltaRef.current.missingPresentation +
                  ((afterFlags.missPres ? 1 : 0) - (beforeFlags.missPres ? 1 : 0)),
                missingIndications:
                  statsDeltaRef.current.missingIndications +
                  ((afterFlags.missInd ? 1 : 0) - (beforeFlags.missInd ? 1 : 0)),
                missingUsage:
                  statsDeltaRef.current.missingUsage +
                  ((afterFlags.missUsage ? 1 : 0) - (beforeFlags.missUsage ? 1 : 0)),
              };
              deltaChanged = true;

              productsById.set(outcome.id, updatedProd);
              pendingMergedProductsRef.current.set(outcome.id, updatedProd);
            }
          }
        }
      }

      if (propagation) {
        const upCount = Number(propagation.updatedProducts || 0);
        const fCount = Number(propagation.fieldsFilled || 0);
        if (upCount > 0) setPropagatedProductsCount((prev) => prev + upCount);
        if (fCount > 0) setPropagatedFieldsCount((prev) => prev + fCount);
      }

      if (added) {
        setOutcomes([...accumulatedOutcomes]);
        setProcessedCount(processedIdsRef.current.size);
      }
      if (deltaChanged) {
        setStatsDelta({ ...statsDeltaRef.current });
      }
    };

    try {
      // FASE 1: PASSADA 0 EM MASSA (blocos de 300 EANs, 0 Tokens: Cache Global EAN + ANVISA/CMED)
      setExecutionPhase('pass0');
      setActiveProviderLabel('Passada 0 (Cache Global EAN + ANVISA/CMED • 0 Tokens)');

      const pendingOpenAiIds: string[] = [];

      for (let i = 0; i < remainingProducts.length; i += PASS0_CHUNK_SIZE) {
        if (cancelledFlagRef.current) {
          setWasCancelled(true);
          break;
        }

        const slice = remainingProducts
          .slice(i, i + PASS0_CHUNK_SIZE)
          .filter((p) => !processedIdsRef.current.has(p.id));
        if (slice.length === 0) continue;

        setCurrentBatchNames(slice.slice(0, 6).map((p) => p.name));

        const excludeIds = Array.from(processedIdsRef.current);
        const pass0Res = await postEnrichEndpoint<{
          outcomes: CatalogMiniBatchOutcome[];
          pendingIds: string[];
          propagation?: EanPropagationSummary;
        }>(
          '/api/ai/enrich-pass0',
          {
            tenantId,
            products: mapProductsPayload(slice),
            targetFields,
            overwriteExisting,
            persist: true,
            propagateToOtherStores: isNetworkMaster ? propagateToOtherStores : true,
            excludeIds,
          },
          abortControllerRef.current.signal
        );

        if (cancelledFlagRef.current) {
          setWasCancelled(true);
          break;
        }

        recordOutcomes(pass0Res.outcomes || [], pass0Res.propagation);
        if (Array.isArray(pass0Res.pendingIds)) {
          for (const pendingId of pass0Res.pendingIds) {
            if (!processedIdsRef.current.has(pendingId)) {
              pendingOpenAiIds.push(pendingId);
            }
          }
        }
      }

      // FASE 2: FILA PARALELA EXCLUSIVA OPENAI (15 itens/lote, fallback 5, CONCURRENCY = 3)
      if (!cancelledFlagRef.current && pendingOpenAiIds.length > 0) {
        const pendingProducts = pendingOpenAiIds
          .map((id) => productsById.get(id))
          .filter((p): p is Product => Boolean(p) && !processedIdsRef.current.has(p.id));

        if (pendingProducts.length > 0) {
          setExecutionPhase('openai');
          let currentConcurrency = MAX_OPENAI_CONCURRENCY;
          setActiveConcurrency(currentConcurrency);
          setActiveProviderLabel(`OpenAI (${activeOpenAiModel}) • x${currentConcurrency}`);

          const taskQueue: Array<{ items: Product[]; rpmAttempt: number }> = [];
          for (let i = 0; i < pendingProducts.length; i += OPENAI_BATCH_SIZE) {
            taskQueue.push({
              items: pendingProducts.slice(i, i + OPENAI_BATCH_SIZE),
              rpmAttempt: 0,
            });
          }

          let cooldownGate: Promise<void> | null = null;
          let firstFatalError: any = null;
          const MAX_RPM_RETRIES = 4;

          const runWorker = async (workerIdx: number) => {
            while (!cancelledFlagRef.current && !firstFatalError) {
              if (workerIdx >= currentConcurrency) {
                break;
              }
              if (cooldownGate) {
                await cooldownGate;
                continue;
              }

              const task = taskQueue.shift();
              if (!task) break;

              const cleanItems = task.items.filter(
                (p) => !processedIdsRef.current.has(p.id)
              );
              if (cleanItems.length === 0) continue;

              setCurrentBatchNames(cleanItems.slice(0, 6).map((p) => p.name));

              try {
                const excludeIds = Array.from(processedIdsRef.current);
                const res = await postEnrichEndpoint<{
                  outcomes: CatalogMiniBatchOutcome[];
                  propagation?: EanPropagationSummary;
                  providerUsed?: string;
                  providerModel?: string;
                }>(
                  '/api/ai/enrich-batch',
                  {
                    tenantId,
                    products: mapProductsPayload(cleanItems),
                    targetFields,
                    overwriteExisting,
                    persist: true,
                    propagateToOtherStores: isNetworkMaster ? propagateToOtherStores : true,
                    aiEnginePreference: 'openai',
                    excludeIds,
                  },
                  abortControllerRef.current?.signal
                );

                if (cancelledFlagRef.current) {
                  setWasCancelled(true);
                  break;
                }

                if (res.providerModel) {
                  setActiveOpenAiModel(res.providerModel);
                  setActiveProviderLabel(
                    `OpenAI (${res.providerModel}) • x${currentConcurrency}`
                  );
                }

                recordOutcomes(res.outcomes || [], res.propagation);
              } catch (batchErr: any) {
                if (batchErr?.name === 'AbortError' || cancelledFlagRef.current) {
                  setWasCancelled(true);
                  break;
                }

                const status = Number(batchErr?.statusCode) || 500;

                // HTTP 429 Transitório: reduz concorrência para 1, lê Retry-After e faz backoff curto sem abortar
                if (
                  status === 429 &&
                  !batchErr?.isQuotaExhausted &&
                  task.rpmAttempt < MAX_RPM_RETRIES
                ) {
                  const nextAttempt = task.rpmAttempt + 1;
                  currentConcurrency = 1;
                  setActiveConcurrency(1);
                  setActiveProviderLabel(
                    `OpenAI (${activeOpenAiModel}) • 1x (Backoff 429)`
                  );

                  const headerOrServerMs = Number(batchErr?.recommendedDelayMs) || 3500;
                  const expMs = 2500 * Math.pow(2, nextAttempt - 1);
                  const waitMs = Math.min(25000, Math.max(headerOrServerMs, expMs));

                  taskQueue.unshift({ items: cleanItems, rpmAttempt: nextAttempt });
                  if (!cooldownGate) {
                    cooldownGate = sleepWithCountdown(waitMs).finally(() => {
                      cooldownGate = null;
                    });
                  }
                  await cooldownGate;
                  continue;
                }

                // Fallback automático 15 -> 5 itens se houver erro de parse/validação JSON no lote completo
                if (
                  (status === 422 || status === 502) &&
                  !batchErr?.isQuotaExhausted &&
                  cleanItems.length > OPENAI_FALLBACK_SUBBATCH_SIZE
                ) {
                  const subChunks: Array<{ items: Product[]; rpmAttempt: number }> = [];
                  for (
                    let s = 0;
                    s < cleanItems.length;
                    s += OPENAI_FALLBACK_SUBBATCH_SIZE
                  ) {
                    subChunks.push({
                      items: cleanItems.slice(s, s + OPENAI_FALLBACK_SUBBATCH_SIZE),
                      rpmAttempt: task.rpmAttempt,
                    });
                  }
                  taskQueue.unshift(...subChunks);
                  continue;
                }

                firstFatalError = batchErr;
                abortControllerRef.current?.abort();
                break;
              }
            }
          };

          await Promise.all(
            Array.from({ length: MAX_OPENAI_CONCURRENCY }, (_, idx) => runWorker(idx))
          );

          if (firstFatalError && !cancelledFlagRef.current) {
            throw firstFatalError;
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || cancelledFlagRef.current) {
        setWasCancelled(true);
      } else {
        const diags: string[] = Array.isArray(err?.providerDiagnostics)
          ? err.providerDiagnostics
          : [];
        setErrorDiagnostics(diags);
        setFatalError(
          err?.message ||
            (Number(err?.statusCode) === 429
              ? 'Limite temporário da OpenAI atingido (429). Os lotes concluídos foram salvos.'
              : 'Erro durante o processamento em lote com OpenAI.')
        );
      }
    } finally {
      setWaitCountdownSec(null);
      setExecutionPhase(null);
      setCurrentBatchNames([]);
      abortControllerRef.current = null;
      if (!overwriteExisting) {
        setHandledMemoryIds(new Set(nextHandledMemory));
      }
      await flushPendingMergedProducts();
      setStage('report');
    }
  };

  const handleStartEnrichment = async () => {
    await executeEnrichmentRun(false);
  };

  const handleResumeEnrichment = async () => {
    if (processedCount >= totalQueued) return;
    await executeEnrichmentRun(true);
  };

  const handlePauseOrCancel = () => {
    cancelledFlagRef.current = true;
    setWaitCountdownSec(null);
    abortControllerRef.current?.abort();
  };

  const handleSafeClose = () => {
    if (stage === 'running') {
      handlePauseOrCancel();
    }
    setStage('config');
    onClose();
  };

  const progressPercent =
    totalQueued > 0 ? Math.min(100, Math.round((processedCount / totalQueued) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-[160] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-4xl rounded-[2.5rem] shadow-2xl border border-gray-100 overflow-hidden my-auto animate-in zoom-in-95">
        {/* Header */}
        <div className="px-8 py-6 bg-gradient-to-r from-indigo-600 via-purple-600 to-fuchsia-600 text-white flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-sm flex items-center justify-center shrink-0">
              <Sparkles size={24} className="text-white" />
            </div>
            <div>
              <h2 className="text-xl font-black tracking-tight">
                Enriquecimento Inteligente do Catálogo (IA)
              </h2>
              <p className="text-xs font-bold text-white/80 uppercase tracking-widest mt-0.5">
                Conversão, Bula, Modo de Uso e Padronização DCB Anti-Erro
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            className="p-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white transition-all"
            title="Fechar"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 md:p-8 max-h-[82vh] overflow-y-auto space-y-6">
          {/* Diagnóstico em Tempo Real (Calculado na abertura/conclusão e incremental durante execução) */}
          <div className="bg-gray-50 rounded-3xl p-5 border border-gray-100 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-xs font-black uppercase tracking-widest text-gray-500 flex items-center gap-2">
                <Database size={15} className="text-indigo-600" />
                Diagnóstico Real do Catálogo ({displayStats.total} produtos)
              </h3>
              <div className="flex items-center gap-2 flex-wrap">
                {handledMemoryIds.size > 0 && stage === 'config' && (
                  <button
                    type="button"
                    onClick={handleClearHandledMemory}
                    className="text-[11px] font-black px-2.5 py-1 rounded-xl bg-slate-200/80 hover:bg-slate-300 text-slate-700 transition-all cursor-pointer"
                    title="Limpar memória de itens já analisados/bloqueados nesta loja para reavaliá-los"
                  >
                    Limpar {handledMemoryIds.size} analisado(s) em memória
                  </button>
                )}
                <span className="text-xs font-black px-3 py-1 rounded-xl bg-amber-100 text-amber-800">
                  {displayStats.incomplete} incompletos no momento
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Incompletos
                </span>
                <span className="text-lg font-black text-amber-600">
                  {displayStats.incomplete}
                </span>
              </div>
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Sem Descrição
                </span>
                <span className="text-lg font-black text-gray-900">
                  {displayStats.missingDescription}
                </span>
              </div>
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Sem Ativo (Med)
                </span>
                <span className="text-lg font-black text-gray-900">
                  {displayStats.missingActivePrinciple}
                </span>
              </div>
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Sem Apresentação
                </span>
                <span className="text-lg font-black text-gray-900">
                  {displayStats.missingPresentation}
                </span>
              </div>
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Sem Indicações
                </span>
                <span className="text-lg font-black text-gray-900">
                  {displayStats.missingIndications}
                </span>
              </div>
              <div className="bg-white p-3 rounded-2xl border border-gray-200/80">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  Sem Modo de Uso
                </span>
                <span className="text-lg font-black text-gray-900">
                  {displayStats.missingUsage}
                </span>
              </div>
            </div>

            {stage === 'config' && displayStats.incomplete > 0 && (
              <div className="pt-2 space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-50/80 border border-emerald-200 rounded-2xl p-3.5">
                  <div className="text-xs">
                    <p className="font-black text-emerald-950">
                      Hidratação Instantânea pelo Banco Compartilhado do FarmaFlow
                    </p>
                    <p className="font-medium text-emerald-800">
                      Reaproveita descrições e dados técnicos já validados pelo EAN sem gastar tokens da IA.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleHydrateByEanBase}
                    disabled={isHydratingByEan}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition-all flex items-center justify-center gap-2 shrink-0 disabled:opacity-60 shadow-sm"
                  >
                    {isHydratingByEan ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Zap size={14} />
                    )}
                    {isHydratingByEan
                      ? 'Preenchendo...'
                      : 'Preencher dados técnicos pela base EAN do FarmaFlow (Grátis / 0 tokens)'}
                  </button>
                </div>

                {eanHydrationFeedback && (
                  <div
                    className={`p-3 rounded-2xl text-xs font-bold flex items-center gap-2 border ${
                      eanHydrationFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    {eanHydrationFeedback.type === 'success' ? (
                      <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle size={15} className="text-red-600 shrink-0" />
                    )}
                    <span>{eanHydrationFeedback.message}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {stage === 'config' && (
            <>
              {/* Escopo + Departamento */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-3">
                  <label className="block text-xs font-black uppercase tracking-widest text-gray-500">
                    1. Escopo de Produtos
                  </label>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setScope('incomplete')}
                      className={`w-full text-left p-3.5 rounded-2xl border-2 transition-all flex items-center justify-between ${
                        scope === 'incomplete'
                          ? 'border-purple-600 bg-purple-50/70'
                          : 'border-gray-200 bg-white hover:border-purple-200'
                      }`}
                    >
                      <div>
                        <p className="text-sm font-black text-gray-900">
                          Somente Produtos Incompletos
                        </p>
                        <p className="text-xs font-medium text-gray-500">
                          Preenche apenas o que está vazio segundo os campos selecionados
                        </p>
                      </div>
                      <span className="text-xs font-black px-2.5 py-1 rounded-lg bg-purple-100 text-purple-700">
                        {displayStats.incomplete}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScope('selected')}
                      className={`w-full text-left p-3.5 rounded-2xl border-2 transition-all flex items-center justify-between ${
                        scope === 'selected'
                          ? 'border-purple-600 bg-purple-50/70'
                          : 'border-gray-200 bg-white hover:border-purple-200'
                      }`}
                    >
                      <div>
                        <p className="text-sm font-black text-gray-900">
                          Somente Selecionados na Lista
                        </p>
                        <p className="text-xs font-medium text-gray-500">
                          Processa os itens marcados na tabela de produtos
                        </p>
                      </div>
                      <span className="text-xs font-black px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700">
                        {selectedProductIds.size}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScope('all')}
                      className={`w-full text-left p-3.5 rounded-2xl border-2 transition-all flex items-center justify-between ${
                        scope === 'all'
                          ? 'border-purple-600 bg-purple-50/70'
                          : 'border-gray-200 bg-white hover:border-purple-200'
                      }`}
                    >
                      <div>
                        <p className="text-sm font-black text-gray-900">
                          Todo o Catálogo Elegível
                        </p>
                        <p className="text-xs font-medium text-gray-500">
                          Ideal junto com a opção de sobrescrever ou filtrar por departamento
                        </p>
                      </div>
                      <span className="text-xs font-black px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700">
                        {products.length}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Filtros e Toggles */}
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-xs font-black uppercase tracking-widest text-gray-500">
                      2. Departamento & Prioridades
                    </label>
                    <select
                      value={departmentFilter}
                      onChange={(e) => setDepartmentFilter(e.target.value)}
                      className="w-full bg-gray-50 border-2 border-gray-200 rounded-2xl px-4 py-3 text-sm font-bold text-gray-900 focus:border-purple-600 focus:bg-white outline-none"
                    >
                      <option value="Todos">Todos os Departamentos</option>
                      {OFFICIAL_DEPARTMENTS.map((dept) => (
                        <option key={dept} value={dept}>
                          {dept}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prioritizeInStock}
                      onChange={(e) => setPrioritizeInStock(e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-emerald-600 rounded"
                    />
                    <div>
                      <span className="block text-sm font-black text-emerald-950">
                        Priorizar produtos com estoque &gt; 0
                      </span>
                      <span className="block text-xs font-medium text-emerald-700">
                        Enriquece primeiro os itens disponíveis para venda na loja online ({eligibleInStockCount} com estoque).
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={overwriteExisting}
                      onChange={(e) => setOverwriteExisting(e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-amber-600 rounded"
                    />
                    <div>
                      <span className="block text-sm font-black text-amber-950">
                        Sobrescrever campos já preenchidos
                      </span>
                      <span className="block text-xs font-medium text-amber-800">
                        Desativado por padrão. A marcação de receita controlada é 100% manual por loja e nunca é alterada pela IA.
                      </span>
                    </div>
                  </label>

                  {isNetworkMaster && (
                    <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-indigo-50/80 border border-indigo-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={propagateToOtherStores}
                        onChange={(e) => setPropagateToOtherStores(e.target.checked)}
                        className="mt-0.5 w-4 h-4 accent-indigo-600 rounded"
                      />
                      <div>
                        <span className="block text-sm font-black text-indigo-950">
                          Propagar automaticamente para todas as lojas com mesmo EAN
                        </span>
                        <span className="block text-xs font-medium text-indigo-800">
                          Preenche apenas campos vazios nas filiais e demais drogarias sem gastar tokens extras (preços e estoques nunca são alterados).
                        </span>
                      </div>
                    </label>
                  )}
                </div>
              </div>

              {/* Campos alvo */}
              <div className="space-y-2.5">
                <label className="block text-xs font-black uppercase tracking-widest text-gray-500">
                  3. Campos a Preencher / Otimizar
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                  {ALL_ENRICHABLE_FIELDS.map((field) => {
                    const active = targetFields.includes(field);
                    return (
                      <button
                        key={field}
                        type="button"
                        onClick={() => toggleTargetField(field)}
                        className={`px-3.5 py-3 rounded-2xl border-2 text-xs font-black transition-all flex items-center justify-center gap-2 ${
                          active
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                            : 'border-gray-200 bg-white text-gray-400 hover:border-gray-300'
                        }`}
                      >
                        <CheckCircle2
                          size={14}
                          className={active ? 'text-indigo-600' : 'text-gray-300'}
                        />
                        {ENRICHABLE_FIELD_LABELS[field]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Controle de Quantidade */}
              <div className="bg-indigo-50/60 border border-indigo-100 rounded-3xl p-5 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <label className="text-xs font-black uppercase tracking-widest text-indigo-900 flex items-center gap-2">
                    <SlidersHorizontal size={15} className="text-indigo-600" />
                    4. Quantidade Máxima neste Lote
                  </label>
                  <span className="text-xs font-black text-indigo-700">
                    {eligibleProducts.length} elegíveis • serão processados {queueToRun.length} produtos
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {QUANTITY_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setQuantityLimit(preset)}
                      className={`px-4 py-2.5 rounded-xl text-xs font-black border-2 transition-all ${
                        quantityLimit === preset
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-white text-gray-700 border-gray-200 hover:border-indigo-300'
                      }`}
                    >
                      {preset} itens
                    </button>
                  ))}

                  <div className="flex items-center gap-2 ml-auto bg-white border-2 border-indigo-200 rounded-xl px-3 py-1.5">
                    <span className="text-[11px] font-black uppercase text-gray-400">
                      Personalizado:
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, eligibleProducts.length)}
                      value={quantityLimit}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        setQuantityLimit(Number.isFinite(val) && val > 0 ? val : 1);
                      }}
                      className="w-20 text-sm font-black text-gray-900 outline-none text-right"
                    />
                  </div>
                </div>
              </div>

              {/* Motor Exclusivo OpenAI */}
              <div className="bg-slate-50 border border-slate-200 rounded-3xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <label className="block text-xs font-black uppercase tracking-widest text-gray-600">
                      5. Motor de IA de Alta Velocidade (OpenAI + Passada 0)
                    </label>
                    <p className="text-[11px] font-medium text-gray-500 mt-0.5">
                      Passada 0 em massa (300 EANs/bloco, 0 tokens) + OpenAI ({activeOpenAiModel}) em lotes de {OPENAI_BATCH_SIZE} com {MAX_OPENAI_CONCURRENCY}x paralelos
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCheckOpenAiHealth}
                    disabled={isCheckingHealth}
                    className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-indigo-300 text-xs font-black text-gray-700 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-60"
                  >
                    {isCheckingHealth ? (
                      <Loader2 size={14} className="animate-spin text-indigo-600" />
                    ) : (
                      <Activity size={14} className="text-indigo-600" />
                    )}
                    {isCheckingHealth ? 'Testando OpenAI...' : 'Testar Conexão OpenAI'}
                  </button>
                </div>

                {healthError && (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                    {healthError}
                  </div>
                )}

                <div
                  className={`p-3.5 rounded-2xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                    healthReport && !healthReport.ok
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-black">
                      <span>Modelo OpenAI Ativo:</span>
                      <span className="px-2 py-0.5 rounded-md bg-white border border-current/20 font-mono text-[11px]">
                        {healthReport?.model || activeOpenAiModel}
                      </span>
                      {healthReport?.status && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] uppercase bg-white/80 border border-current/20">
                          {healthReport.status}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-medium opacity-90">
                      {healthReport?.detail ||
                        `Conectado à API da OpenAI (${activeOpenAiModel}). 1 chamada por lote de ${OPENAI_BATCH_SIZE} itens (fallback automático para ${OPENAI_FALLBACK_SUBBATCH_SIZE} se necessário).`}
                    </p>
                  </div>
                </div>
              </div>

              {/* Aviso anti-erro */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-gray-50 border border-gray-200 text-xs text-gray-600 font-medium">
                <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-gray-900">Proteção Anti-Erro em 5 Camadas:</strong>{' '}
                  Passada 0 em massa pelo Cache Global EAN + ANVISA/CMED (0 tokens), validação rígida de <code className="font-mono">batch_ref</code> e coerência numérica em lotes de {OPENAI_BATCH_SIZE}, bloqueio automático de confiança baixa e preservação integral de dados manuais e receitas.
                </span>
              </div>

              {/* Ações */}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-6 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gray-100 text-gray-600 hover:bg-gray-200 transition-all"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={queueToRun.length === 0 || targetFields.length === 0}
                  onClick={handleStartEnrichment}
                  className="px-7 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-lg hover:opacity-95 disabled:opacity-40 transition-all flex items-center gap-2"
                >
                  <Play size={16} />
                  Iniciar Enriquecimento ({queueToRun.length})
                </button>
              </div>
            </>
          )}

          {stage === 'running' && (
            <div className="space-y-6 py-2">
              <div className="bg-purple-50 border border-purple-200 rounded-3xl p-6 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-3">
                    <Loader2 size={24} className="animate-spin text-purple-600" />
                    <div>
                      <h4 className="text-base font-black text-gray-900">
                        {waitCountdownSec !== null
                          ? `Aguardando janela da OpenAI (${waitCountdownSec}s)...`
                          : executionPhase === 'pass0'
                          ? `Passada 0 em Massa (${PASS0_CHUNK_SIZE} EANs/bloco • 0 Tokens)`
                          : `OpenAI (${activeOpenAiModel}) • Lotes de ${OPENAI_BATCH_SIZE} (${activeConcurrency}x paralelos)`}
                      </h4>
                      <p className="text-xs font-bold text-purple-700">
                        {processedCount} de {totalQueued} produtos analisados ({progressPercent}%)
                        {activeProviderLabel ? ` • Motor: ${activeProviderLabel}` : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handlePauseOrCancel}
                    className="px-4 py-2.5 rounded-xl bg-red-600 text-white text-xs font-black uppercase tracking-wide hover:bg-red-700 transition-all flex items-center gap-2"
                  >
                    <PauseCircle size={16} />
                    Pausar / Cancelar
                  </button>
                </div>

                <progress
                  value={progressPercent}
                  max={100}
                  className="w-full h-3 rounded-full overflow-hidden [&::-webkit-progress-bar]:bg-purple-100 [&::-webkit-progress-value]:bg-purple-600"
                />

                {waitCountdownSec !== null && (
                  <div className="text-xs font-bold text-amber-900 bg-amber-50 p-3 rounded-2xl border border-amber-200">
                    Limite temporário da API (429). Concorrência reduzida para 1x; retomando automaticamente o lote em {waitCountdownSec}s...
                  </div>
                )}

                {currentBatchNames.length > 0 && (
                  <div className="text-xs font-medium text-gray-600 bg-white/80 p-3 rounded-2xl border border-purple-100">
                    <span className="font-black text-purple-800 uppercase text-[10px] block mb-1">
                      Lote Atual:
                    </span>
                    {currentBatchNames.join(' • ')}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-200">
                  <span className="block text-[10px] font-black uppercase text-emerald-700">
                    Enriquecidos IA
                  </span>
                  <span className="text-2xl font-black text-emerald-900">
                    {summary.updated}
                  </span>
                </div>
                <div className="bg-teal-50 p-4 rounded-2xl border border-teal-200 flex flex-col justify-between">
                  <span className="text-[10px] font-black uppercase text-teal-700 flex items-center gap-1">
                    <ShieldCheck size={11} /> Validados ANVISA/CMED
                  </span>
                  <span className="text-2xl font-black text-teal-900">
                    {summary.anvisaHits}
                  </span>
                </div>
                <div className="bg-blue-50 p-4 rounded-2xl border border-blue-200">
                  <span className="block text-[10px] font-black uppercase text-blue-700">
                    Cache EAN (0 Tokens)
                  </span>
                  <span className="text-2xl font-black text-blue-900">
                    {summary.reusedCache}
                  </span>
                </div>
                <div className="bg-indigo-50 p-4 rounded-2xl border border-indigo-200">
                  <span className="block text-[10px] font-black uppercase text-indigo-700">
                    Propagados para outras lojas (0 tokens)
                  </span>
                  <span className="text-2xl font-black text-indigo-900">
                    {propagatedProductsCount}
                  </span>
                </div>
                <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
                  <span className="block text-[10px] font-black uppercase text-amber-700">
                    Bloqueados (Baixa Conf.)
                  </span>
                  <span className="text-2xl font-black text-amber-900">
                    {summary.skippedLow}
                  </span>
                </div>
                <div className="bg-red-50 p-4 rounded-2xl border border-red-200">
                  <span className="block text-[10px] font-black uppercase text-red-700">
                    Erros
                  </span>
                  <span className="text-2xl font-black text-red-900">{summary.errors}</span>
                </div>
              </div>
            </div>
          )}

          {stage === 'report' && (
            <div className="space-y-5">
              <div
                className={`p-5 rounded-3xl border flex items-start gap-3 ${
                  fatalError
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : wasCancelled
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                {fatalError ? (
                  <AlertCircle size={22} className="shrink-0 mt-0.5 text-red-600" />
                ) : wasCancelled ? (
                  <AlertTriangle size={22} className="shrink-0 mt-0.5 text-amber-600" />
                ) : (
                  <PackageCheck size={22} className="shrink-0 mt-0.5 text-emerald-600" />
                )}
                <div className="flex-1 min-w-0">
                  <h4 className="font-black text-base">
                    {fatalError
                      ? 'Processamento Interrompido'
                      : wasCancelled
                      ? 'Processamento Pausado pelo Usuário'
                      : 'Enriquecimento Concluído e Salvo no Catálogo'}
                  </h4>
                  <p className="text-xs font-medium mt-0.5">
                    {fatalError ||
                      `${processedCount} de ${totalQueued} itens avaliados (${summary.anvisaHits} validados diretamente por EAN na base ANVISA • Motor OpenAI ${activeOpenAiModel}${propagatedProductsCount > 0 ? ` • ${propagatedProductsCount} produto(s) propagado(s) para outras lojas com 0 tokens` : ''}). Todos os lotes concluídos foram salvos no banco.`}
                  </p>
                  {fatalError && errorDiagnostics.length > 0 && (
                    <ul className="mt-2.5 space-y-1 bg-white/70 border border-red-200 rounded-xl p-3 text-[11px] font-mono text-red-900">
                      {errorDiagnostics.map((diag, idx) => (
                        <li key={idx}>• {diag}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-200">
                  <span className="block text-[10px] font-black uppercase text-emerald-700">
                    Atualizados via IA
                  </span>
                  <span className="text-2xl font-black text-emerald-900">
                    {summary.updated}
                  </span>
                </div>
                <div className="bg-teal-50 p-4 rounded-2xl border border-teal-200 flex flex-col justify-between">
                  <span className="text-[10px] font-black uppercase text-teal-700 flex items-center gap-1">
                    <ShieldCheck size={11} /> Validados ANVISA/CMED
                  </span>
                  <span className="text-2xl font-black text-teal-900">
                    {summary.anvisaHits}
                  </span>
                </div>
                <div className="bg-blue-50 p-4 rounded-2xl border border-blue-200 flex flex-col justify-between">
                  <span className="text-[10px] font-black uppercase text-blue-700 flex items-center gap-1">
                    <Zap size={11} /> Cache EAN (0 Tokens)
                  </span>
                  <span className="text-2xl font-black text-blue-900">
                    {summary.reusedCache}
                  </span>
                </div>
                <div className="bg-indigo-50 p-4 rounded-2xl border border-indigo-200 flex flex-col justify-between">
                  <span className="text-[10px] font-black uppercase text-indigo-700">
                    Propagados para outras lojas (0 tokens)
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-black text-indigo-900">
                      {propagatedProductsCount}
                    </span>
                    {propagatedFieldsCount > 0 && (
                      <span className="text-[10px] font-bold text-indigo-700">
                        ({propagatedFieldsCount} campos)
                      </span>
                    )}
                  </div>
                </div>
                <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
                  <span className="block text-[10px] font-black uppercase text-amber-700">
                    Revisão Manual (Ignorados)
                  </span>
                  <span className="text-2xl font-black text-amber-900">
                    {summary.skippedLow}
                  </span>
                </div>
                <div className="bg-red-50 p-4 rounded-2xl border border-red-200">
                  <span className="block text-[10px] font-black uppercase text-red-700">
                    Erros
                  </span>
                  <span className="text-2xl font-black text-red-900">{summary.errors}</span>
                </div>
              </div>

              {reviewableOutcomes.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-widest text-gray-500">
                    Itens Ignorados por Confiança Baixa ou Erro (Revisão Manual Recomendada)
                  </h4>
                  <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-2xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50 text-[10px] font-black uppercase text-gray-400 sticky top-0">
                        <tr>
                          <th className="p-3">Produto</th>
                          <th className="p-3">EAN</th>
                          <th className="p-3">Status</th>
                          <th className="p-3">Motivo da Proteção</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {reviewableOutcomes.map((o, idx) => (
                          <tr key={`${o.id}_${idx}`} className="bg-white">
                            <td className="p-3 font-bold text-gray-900">{o.name}</td>
                            <td className="p-3 font-mono text-gray-500">
                              {o.barcode || '—'}
                            </td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-1 rounded-md text-[10px] font-black uppercase ${
                                  o.status === 'error'
                                    ? 'bg-red-50 text-red-700'
                                    : 'bg-amber-50 text-amber-700'
                                }`}
                              >
                                {o.status === 'error' ? 'Erro' : 'Bloqueado'}
                              </span>
                            </td>
                            <td className="p-3 text-gray-600">
                              {o.error || o.confidenceReason}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                {processedCount < totalQueued && (
                  <button
                    type="button"
                    onClick={handleResumeEnrichment}
                    className="px-6 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-lg hover:opacity-95 transition-all flex items-center gap-2"
                  >
                    <Play size={15} />
                    Continuar de onde parou ({totalQueued - processedCount} restantes)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStage('config')}
                  className="px-5 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-all flex items-center gap-2"
                >
                  <RotateCcw size={15} />
                  Processar Mais Itens
                </button>
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-7 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gray-900 text-white hover:bg-gray-800 transition-all"
                >
                  Concluir e Fechar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

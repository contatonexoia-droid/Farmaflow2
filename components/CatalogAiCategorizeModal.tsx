import React, { useMemo, useRef, useState, useEffect } from 'react';
import {
  Activity,
  Wand2,
  X,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  PauseCircle,
  Play,
  SlidersHorizontal,
  ShieldCheck,
  ArrowRight,
  RotateCcw,
  FolderTree,
  Zap,
  Copy,
  Building2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { DepartmentConfig, Product } from '../types';
import {
  OFFICIAL_DEPARTMENTS,
  OFFICIAL_TAXONOMY,
  getDepartmentForCategory,
  normalizeTaxonomyText,
} from '../lib/departments';
import {
  CatalogCategorizeOutcome,
  revertCatalogCategoriesBatch,
} from '../services/gemini';
import { patchCachedProductsForTenant } from '../services/storage';
import { supabase } from '../services/supabase';

interface CatalogAiCategorizeModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  departments?: DepartmentConfig[];
  products: Product[];
  selectedProductIds: Set<string>;
  onProductsMerged: (updatedProducts: Product[]) => void;
  onDepartmentsUpdated?: (updatedDepartments: DepartmentConfig[]) => void;
}

type CategorizeOutcomeWithZeroTokenFlag = CatalogCategorizeOutcome & {
  resolvedWithoutAi?: boolean;
};

interface OpenAiCategorizeHealthReport {
  ok: boolean;
  configured: boolean;
  provider: 'openai';
  model: string;
  reasoningEffort?: 'minimal' | 'low' | null;
  status: string;
  latencyMs: number;
  detail: string;
}

interface TemplateStoreOption {
  id: string;
  name: string;
  slug: string;
  isMatrix: boolean;
  isSameNetwork: boolean;
  categorizedCount: number;
  totalProductsCount: number;
  departmentsCount: number;
}

interface TemplateCopySummary {
  sourceTenantId: string;
  sourceTenantName: string;
  matchedCount: number;
  updatedCount: number;
  createdDepartmentsCount: number;
}

type CategorizeScope = 'suspects' | 'uncategorized' | 'selected' | 'department' | 'all';
type ModalStage = 'config' | 'running' | 'report';

const QUANTITY_PRESETS = [20, 50, 100, 250, 500];
const PASS0_CHUNK_SIZE = 400;
const OPENAI_BATCH_SIZE = 42;
const OPENAI_FALLBACK_SUBBATCH_SIZE = 15;
const MAX_OPENAI_CONCURRENCY = 3;

const PERFUMERY_SUSPECT_REGEX =
  /\b(?:SAB|SABONETE|SHAMPOO|SHAMP|CONDICIONADOR|DESOD|DESODORANTE|AEROSSOL|ANTITRANSPIRANTE|PO FACIAL|BATOM|ESMALTE|TINTURA|FRALDA|FRALDAS|LENCO UMED|PROTETOR SOLAR|FILTRO SOLAR|HIDRATANTE|CREME DENTAL|ESCOVA|ABSORVENTE|PRESERVATIVO|PERFUME|COLONIA|SPRAY FIXADOR|GEL CAPILAR|MAQUIAGEM|BARBEADOR|ALGODAO|COTONETE|BODY SPLASH)\b/i;

const NASAL_OR_INHALER_EXCEPTION_REGEX =
  /\b(?:NASAL|INALATORIO|OTOLOGICO|OFTALMICO|AEROLIN|SALBUTAMOL|BECLOMETASONA|BUDESONIDA|FLUTICASONA|CLENIL|SERETIDE|SYMBICORT|ATROVENT|BEROTEC)\b/i;

const NON_MED_DRUG_TYPES = new Set([
  'cosmetico',
  'higiene',
  'perfumaria',
  'correlato',
  'alimento',
]);

const MED_DRUG_TYPES = new Set([
  'referencia',
  'generico',
  'similar',
  'fitoterapico',
  'biologico',
  'especifico',
  'controlado',
]);

function normalizeText(val?: string | null): string {
  return String(val || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericCategory(cat?: string | null): boolean {
  const norm = normalizeText(cat);
  if (!norm) return true;
  if (
    norm === 'geral' ||
    norm === 'outros' ||
    norm === 'outros medicamentos' ||
    norm === 'sem categoria' ||
    norm === 'diversos' ||
    norm === 'nao classificado' ||
    norm === 'snacks' ||
    norm === 'produtos para o dia a dia'
  ) {
    return true;
  }
  return (
    norm.includes('outros') ||
    norm.includes('geral') ||
    norm.includes('sem categoria') ||
    norm.includes('diversos') ||
    norm.includes('nao classificado')
  );
}

function hasValidNumericBarcode(barcode?: string | null): boolean {
  const digits = String(barcode || '').replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 14 && !/^0+$/.test(digits);
}

export const CatalogAiCategorizeModal: React.FC<CatalogAiCategorizeModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  departments,
  products,
  selectedProductIds,
  onProductsMerged,
  onDepartmentsUpdated,
}) => {
  const [stage, setStage] = useState<ModalStage>('config');
  const [scope, setScope] = useState<CategorizeScope>('suspects');
  const [targetDepartment, setTargetDepartment] = useState<string>(OFFICIAL_DEPARTMENTS[0]);
  const [prioritizeInStock, setPrioritizeInStock] = useState<boolean>(true);
  const [quantityLimit, setQuantityLimit] = useState<number>(100);
  const [aiEnginePreference, setAiEnginePreference] = useState<'openai' | 'deterministic'>('openai');

  // Runtime state
  const [totalQueued, setTotalQueued] = useState<number>(0);
  const [processedCount, setProcessedCount] = useState<number>(0);
  const [currentBatchNames, setCurrentBatchNames] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<CategorizeOutcomeWithZeroTokenFlag[]>([]);
  const [wasCancelled, setWasCancelled] = useState<boolean>(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [errorDiagnostics, setErrorDiagnostics] = useState<string[]>([]);
  const [waitCountdownSec, setWaitCountdownSec] = useState<number | null>(null);
  const [executionPhase, setExecutionPhase] = useState<'pass0' | 'openai' | null>(null);
  const [activeConcurrency, setActiveConcurrency] = useState<number>(MAX_OPENAI_CONCURRENCY);
  const [activeOpenAiModel, setActiveOpenAiModel] = useState<string>('gpt-4.1-nano');
  const [activeProviderLabel, setActiveProviderLabel] = useState<string>('');
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState<boolean>(false);
  const [healthReport, setHealthReport] = useState<OpenAiCategorizeHealthReport | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Copiar Organização de Outra Loja (por EAN • 0 Tokens)
  const [isTemplateCopyOpen, setIsTemplateCopyOpen] = useState<boolean>(false);
  const [templateStores, setTemplateStores] = useState<TemplateStoreOption[]>([]);
  const [isSuperAdminTemplateViewer, setIsSuperAdminTemplateViewer] = useState<boolean>(false);
  const [isLoadingTemplateStores, setIsLoadingTemplateStores] = useState<boolean>(false);
  const [templateStoresLoaded, setTemplateStoresLoaded] = useState<boolean>(false);
  const [selectedSourceTenantId, setSelectedSourceTenantId] = useState<string>('');
  const [overwriteTargetCategories, setOverwriteTargetCategories] = useState<boolean>(false);
  const [isApplyingTemplateCopy, setIsApplyingTemplateCopy] = useState<boolean>(false);
  const [templateCopyError, setTemplateCopyError] = useState<string | null>(null);
  const [templateCopySummary, setTemplateCopySummary] = useState<TemplateCopySummary | null>(null);

  const [knownAnvisaEans, setKnownAnvisaEans] = useState<Set<string>>(() => new Set());
  const [isAnvisaLoading, setIsAnvisaLoading] = useState<boolean>(false);

  const storageKey = useMemo(() => `ff_categorized_confirmed_${tenantId}`, [tenantId]);

  const [confirmedCorrectIds, setConfirmedCorrectIds] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set();
    try {
      const saved = localStorage.getItem(`ff_categorized_confirmed_${tenantId}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch (_) {}
    return new Set();
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(Array.from(confirmedCorrectIds)));
    } catch (_) {}
  }, [confirmedCorrectIds, storageKey]);

  const handleClearMemory = () => {
    setConfirmedCorrectIds(new Set());
    try {
      localStorage.removeItem(storageKey);
    } catch (_) {}
  };

  const productsRef = useRef<Product[]>(products);
  productsRef.current = products;

  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelledFlagRef = useRef<boolean>(false);
  const activeQueueSnapshotRef = useRef<Product[]>([]);
  const processedIdsRef = useRef<Set<string>>(new Set());
  const pendingMergedProductsRef = useRef<Map<string, Product>>(new Map());
  const anvisaLoadedSessionRef = useRef<string>('');
  const frozenScopeCountsRef = useRef<{ suspects: number; uncategorized: number; total: number }>({
    suspects: 0,
    uncategorized: 0,
    total: 0,
  });
  const frozenEligibleProductsRef = useRef<Product[]>([]);

  useEffect(() => {
    if (!isOpen) {
      anvisaLoadedSessionRef.current = '';
      return;
    }
    if (!tenantId) return;

    const sessionKey = `${tenantId}:${productsRef.current.length > 0 ? 'has' : 'empty'}`;
    if (anvisaLoadedSessionRef.current === sessionKey) return;
    anvisaLoadedSessionRef.current = sessionKey;

    let isMounted = true;

    const loadInitialModalContext = async () => {
      // 1) Consulta leve (0 tokens) qual modelo OpenAI real está ativo no backend
      try {
        const headers = await getAuthHeadersForTemplateCopy(false);
        const healthRes = await fetch(
          `/api/ai/categorize-health?tenantId=${encodeURIComponent(tenantId)}`,
          { method: 'GET', headers }
        );
        if (healthRes.ok) {
          const data = await healthRes.json().catch(() => null);
          if (isMounted && data?.model) {
            setActiveOpenAiModel(String(data.model));
            setHealthReport(data as OpenAiCategorizeHealthReport);
          }
        }
      } catch (_) {}

      // 2) Pré-carrega EANs CMED/ANVISA apenas 1x por abertura (nunca a cada lote!)
      const currentProducts = productsRef.current;
      if (currentProducts.length === 0) {
        if (isMounted) setIsAnvisaLoading(false);
        return;
      }

      if (isMounted) setIsAnvisaLoading(true);
      try {
        const uniqueBarcodes = Array.from(
          new Set(
            currentProducts
              .map((p) => String(p.barcode || '').replace(/\D/g, ''))
              .filter((b) => b.length >= 8 && !/^0+$/.test(b))
          )
        );

        if (uniqueBarcodes.length === 0) {
          if (isMounted) setIsAnvisaLoading(false);
          return;
        }

        const chunked: string[][] = [];
        for (let i = 0; i < uniqueBarcodes.length; i += 120) {
          chunked.push(uniqueBarcodes.slice(i, i + 120));
        }

        const set = new Set<string>();
        const ANVISA_CONCURRENCY = 4;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(ANVISA_CONCURRENCY, chunked.length) }, async () => {
          while (cursor < chunked.length && isMounted) {
            const idx = cursor++;
            const chunk = chunked[idx];
            const inList = chunk.join(',');
            const { data } = await supabase
              .from('anvisa_medicamentos')
              .select('ean, ean2, ean3')
              .or(`ean.in.(${inList}),ean2.in.(${inList}),ean3.in.(${inList})`);
            if (Array.isArray(data)) {
              for (const row of data) {
                if (row.ean) set.add(row.ean);
                if (row.ean2) set.add(row.ean2);
                if (row.ean3) set.add(row.ean3);
              }
            }
          }
        });

        await Promise.all(workers);

        if (isMounted) {
          setKnownAnvisaEans(set);
          setIsAnvisaLoading(false);
        }
      } catch (_) {
        if (isMounted) setIsAnvisaLoading(false);
      }
    };

    void loadInitialModalContext();
    return () => {
      isMounted = false;
    };
  }, [isOpen, tenantId]);

  // Estado para reversão de alterações deste lote (Relatório De -> Para)
  const [revertedIds, setRevertedIds] = useState<Set<string>>(() => new Set());
  const [revertingIds, setRevertingIds] = useState<Set<string>>(() => new Set());
  const [isRevertingAll, setIsRevertingAll] = useState<boolean>(false);
  const [revertError, setRevertError] = useState<string | null>(null);

  const effectiveStoreDepartments = useMemo<DepartmentConfig[]>(() => {
    const baseDepts: DepartmentConfig[] =
      Array.isArray(departments) && departments.length > 0
        ? departments.map((d) => ({
            ...d,
            categories: Array.isArray(d.categories) ? [...d.categories] : [],
          }))
        : OFFICIAL_DEPARTMENTS.map((name, idx) => ({
            id: `default_${idx}`,
            name,
            iconName: 'Package',
            priority: idx,
            categories: [...(OFFICIAL_TAXONOMY[name] || [])],
          }));

    const seenSubcats = new Set<string>();
    for (const d of baseDepts) {
      for (const c of d.categories || []) {
        const norm = normalizeTaxonomyText(c);
        if (norm) seenSubcats.add(norm);
      }
    }

    for (const [officialDeptName, officialCats] of Object.entries(OFFICIAL_TAXONOMY)) {
      const normOfficialDept = normalizeTaxonomyText(officialDeptName);
      let targetDept = baseDepts.find(
        (d) => normalizeTaxonomyText(d.name) === normOfficialDept
      );
      if (!targetDept) {
        targetDept = {
          id: `official_${normOfficialDept.replace(/\s+/g, '_')}`,
          name: officialDeptName,
          iconName: 'Package',
          priority: baseDepts.length,
          categories: [],
        };
        baseDepts.push(targetDept);
      }
      for (const officialCat of officialCats) {
        const normCat = normalizeTaxonomyText(officialCat);
        if (!normCat || seenSubcats.has(normCat)) continue;
        targetDept.categories.push(officialCat);
        seenSubcats.add(normCat);
      }
    }

    return baseDepts;
  }, [departments]);

  const knownSubcategoriesSet = useMemo(() => {
    const set = new Set<string>();
    effectiveStoreDepartments.forEach((d) => {
      (d.categories || []).forEach((c) => set.add(normalizeTaxonomyText(c)));
    });
    return set;
  }, [effectiveStoreDepartments]);

  // Critérios rigorosos de suspeição com checagem em anvisa_medicamentos e respeito a subcategorias específicas
  const isSuspectProduct = (p: Product): boolean => {
    const dept = getDepartmentForCategory(p.category || '', effectiveStoreDepartments);
    const deptNorm = normalizeText(dept);
    const catNorm = normalizeText(p.category);
    const drugNorm = normalizeText(p.drugType);
    const nameClean = String(p.name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const cleanBarcode = String(p.barcode || '').replace(/\D/g, '');
    const hasAnvisaMatch = cleanBarcode ? knownAnvisaEans.has(cleanBarcode) : false;
    const isKnownSubcat = knownSubcategoriesSet.has(normalizeTaxonomyText(p.category || ''));
    const isGenericOrOutros = isGenericCategory(p.category) || catNorm === 'outros medicamentos';

    // Se é Medicamentos, está em subcategoria específica válida (ex: Diabetes, Pressão e Coração) e não tem termos de perfumaria -> NÃO É SUSPEITO
    if (deptNorm.includes('medicamento')) {
      const hasPerfumeryTerms =
        PERFUMERY_SUSPECT_REGEX.test(nameClean) && !NASAL_OR_INHALER_EXCEPTION_REGEX.test(nameClean);
      if (hasPerfumeryTerms || isGenericOrOutros || !isKnownSubcat) {
        return true;
      }
      return false;
    }

    // Se está em Vitaminas e Suplementos (Saúde e Bem-Estar), mesmo com registro ANVISA (ex: Neo Fólico B3X, Vitamina C/D A11), não é suspeito se não exigir receita controlada
    if (
      !isGenericOrOutros &&
      isKnownSubcat &&
      (catNorm.includes('vitamina') || catNorm.includes('suplemento')) &&
      !p.requires_prescription
    ) {
      return false;
    }

    // Se está fora de Medicamentos, sem match ANVISA, sem receita e sem drugType medicamentoso -> NÃO É SUSPEITO se já tem subcategoria específica
    if (!deptNorm.includes('medicamento')) {
      if (!hasAnvisaMatch && !p.requires_prescription && !MED_DRUG_TYPES.has(drugNorm)) {
        if (!isGenericOrOutros && isKnownSubcat) {
          return false;
        }
      }
      if (
        p.requires_prescription ||
        MED_DRUG_TYPES.has(drugNorm) ||
        hasAnvisaMatch
      ) {
        return true;
      }
    }

    if (isGenericOrOutros || !isKnownSubcat) {
      return true;
    }

    return false;
  };

  // Recálculo completo apenas fora de 'running' (ao abrir modal e ao pausar/concluir)
  const scopeCounts = useMemo(() => {
    if (stage === 'running' && frozenScopeCountsRef.current.total > 0) {
      return frozenScopeCountsRef.current;
    }

    let suspects = 0;
    let uncategorized = 0;

    for (const p of products) {
      if (!p || !p.id || !p.name?.trim()) continue;
      if (confirmedCorrectIds.has(p.id)) continue;
      if (isSuspectProduct(p)) suspects++;
      if (isGenericCategory(p.category) || !knownSubcategoriesSet.has(normalizeTaxonomyText(p.category || ''))) {
        uncategorized++;
      }
    }

    const next = { suspects, uncategorized, total: products.length };
    frozenScopeCountsRef.current = next;
    return next;
  }, [stage, products, effectiveStoreDepartments, knownSubcategoriesSet, confirmedCorrectIds, knownAnvisaEans]);

  // Atualização estritamente incremental em memória enquanto 'running' (zero varredura no catálogo)
  const displayScopeCounts = useMemo(() => {
    if (stage !== 'running') return scopeCounts;
    let resolvedSuspects = 0;
    let resolvedGeneric = 0;
    for (const o of outcomes) {
      if (o.status === 'updated' || o.status === 'unchanged') {
        resolvedSuspects++;
        if (
          o.status === 'updated' &&
          isGenericCategory(o.oldCategory) &&
          !isGenericCategory(o.newCategory)
        ) {
          resolvedGeneric++;
        }
      }
    }
    return {
      total: scopeCounts.total,
      suspects: Math.max(0, scopeCounts.suspects - resolvedSuspects),
      uncategorized: Math.max(0, scopeCounts.uncategorized - resolvedGeneric),
    };
  }, [stage, scopeCounts, outcomes]);

  const eligibleProducts = useMemo(() => {
    if (stage === 'running' && frozenEligibleProductsRef.current.length > 0) {
      return frozenEligibleProductsRef.current;
    }

    const pool = products.filter((p) => {
      if (!p || !p.id || !p.name || !p.name.trim()) return false;
      if (confirmedCorrectIds.has(p.id)) return false;

      if (scope === 'selected') {
        return selectedProductIds.has(p.id);
      }

      if (scope === 'uncategorized') {
        return (
          isGenericCategory(p.category) ||
          !knownSubcategoriesSet.has(normalizeTaxonomyText(p.category || ''))
        );
      }

      if (scope === 'department') {
        const dept = getDepartmentForCategory(p.category || '', effectiveStoreDepartments);
        return normalizeTaxonomyText(dept) === normalizeTaxonomyText(targetDepartment);
      }

      if (scope === 'suspects') {
        return isSuspectProduct(p);
      }

      return true;
    });

    const sorted = [...pool].sort((a, b) => {
      if (prioritizeInStock) {
        const aInStock = Number(a.stock) > 0 ? 1 : 0;
        const bInStock = Number(b.stock) > 0 ? 1 : 0;
        if (aInStock !== bInStock) return bInStock - aInStock;
      }
      const aGeneric = isGenericCategory(a.category) || !knownSubcategoriesSet.has(normalizeTaxonomyText(a.category || '')) ? 1 : 0;
      const bGeneric = isGenericCategory(b.category) || !knownSubcategoriesSet.has(normalizeTaxonomyText(b.category || '')) ? 1 : 0;
      if (aGeneric !== bGeneric) return bGeneric - aGeneric;
      if (prioritizeInStock) {
        return Number(b.stock || 0) - Number(a.stock || 0);
      }
      return 0;
    });

    frozenEligibleProductsRef.current = sorted;
    return sorted;
  }, [
    stage,
    products,
    scope,
    selectedProductIds,
    targetDepartment,
    prioritizeInStock,
    effectiveStoreDepartments,
    knownSubcategoriesSet,
    confirmedCorrectIds,
    knownAnvisaEans,
  ]);

  const eligibleInStockCount = useMemo(
    () => eligibleProducts.filter((p) => Number(p.stock) > 0).length,
    [eligibleProducts]
  );

  const queueToRun = useMemo(() => {
    const safeLimit = Math.max(1, Math.min(Number(quantityLimit) || 1, eligibleProducts.length));
    return eligibleProducts.slice(0, safeLimit);
  }, [eligibleProducts, quantityLimit]);

  // Fonte única de verdade para todos os contadores do progresso e resumo (paridade 100%)
  const summary = useMemo(() => {
    let updated = 0;
    let unchanged = 0;
    let skippedLow = 0;
    let errors = 0;
    let anvisaHits = 0;
    let resolvedWithoutAi = 0;

    for (const o of outcomes) {
      if (o.anvisaMatched) anvisaHits++;
      if (o.resolvedWithoutAi) resolvedWithoutAi++;
      if (o.status === 'updated') updated++;
      else if (o.status === 'unchanged') unchanged++;
      else if (o.status === 'skipped_low_confidence') skippedLow++;
      else if (o.status === 'error') errors++;
    }

    return { updated, unchanged, skippedLow, errors, anvisaHits, resolvedWithoutAi };
  }, [outcomes]);

  const movedOutcomes = useMemo(
    () => outcomes.filter((o) => o.status === 'updated'),
    [outcomes]
  );

  const reviewableOutcomes = useMemo(
    () =>
      outcomes.filter(
        (o) => o.status === 'skipped_low_confidence' || o.status === 'error'
      ),
    [outcomes]
  );

  if (!isOpen) return null;

  const sleepWithCountdown = async (totalMs: number) => {
    const totalSec = Math.max(1, Math.ceil(totalMs / 1000));
    for (let s = totalSec; s > 0; s--) {
      if (cancelledFlagRef.current) break;
      setWaitCountdownSec(s);
      await new Promise((r) => setTimeout(r, 1000));
    }
    setWaitCountdownSec(null);
  };

  // Garante sessão JWT válida antes de cada mini-lote (refresh preventivo se faltar < 60s para expirar)
  const ensureFreshAuthSession = async (forceRefresh = false) => {
    try {
      const { data } = await supabase.auth.getSession();
      const session = data?.session || null;
      const expiresAtMs = session?.expires_at ? Number(session.expires_at) * 1000 : 0;
      const isNearExpiry = expiresAtMs > 0 && expiresAtMs - Date.now() < 60000;
      if (forceRefresh || !session?.access_token || isNearExpiry) {
        await supabase.auth.refreshSession();
      }
    } catch (_) {}
  };

  // Reverte uma lista de outcomes movidos para suas categorias anteriores (oldCategory)
  const handleRevertOutcomes = async (itemsToRevert: CatalogCategorizeOutcome[], isAll = false) => {
    const pendingItems = itemsToRevert.filter((o) => o?.id && !revertedIds.has(o.id));
    if (pendingItems.length === 0) return;

    setRevertError(null);
    if (isAll) {
      setIsRevertingAll(true);
    } else {
      setRevertingIds((prev) => {
        const next = new Set(prev);
        pendingItems.forEach((o) => next.add(o.id));
        return next;
      });
    }

    try {
      await ensureFreshAuthSession(false);

      const revertPayload = pendingItems.map((o) => ({
        id: o.id,
        oldCategory:
          !o.oldCategory || o.oldCategory.toLowerCase() === 'sem categoria'
            ? 'Geral'
            : o.oldCategory,
      }));

      try {
        await revertCatalogCategoriesBatch({
          tenantId,
          items: revertPayload,
        });
      } catch (apiErr) {
        // Fallback direto via Supabase caso o endpoint falhe
        for (const item of revertPayload) {
          await supabase
            .from('products')
            .update({ category: item.oldCategory })
            .eq('id', item.id)
            .eq('tenant_id', tenantId);
        }
      }

      const productsById = new Map<string, Product>(products.map((p) => [p.id, p]));
      const restoredProducts: Product[] = [];
      for (const item of revertPayload) {
        const orig = productsById.get(item.id);
        if (orig) {
          restoredProducts.push({
            ...orig,
            category: item.oldCategory,
          });
        }
      }

      if (restoredProducts.length > 0) {
        onProductsMerged(restoredProducts);
        await patchCachedProductsForTenant(tenantId, restoredProducts);
      }

      const revertedSet = new Set(revertedIds);
      const nextConfirmed = new Set(confirmedCorrectIds);
      for (const item of revertPayload) {
        revertedSet.add(item.id);
        nextConfirmed.delete(item.id);
      }
      setRevertedIds(revertedSet);
      setConfirmedCorrectIds(nextConfirmed);
    } catch (err: any) {
      setRevertError(err?.message || 'Não foi possível restaurar a categoria anterior.');
    } finally {
      setIsRevertingAll(false);
      setRevertingIds((prev) => {
        const next = new Set(prev);
        pendingItems.forEach((o) => next.delete(o.id));
        return next;
      });
    }
  };

  const getAuthHeadersForTemplateCopy = async (forceRefresh = false): Promise<Record<string, string>> => {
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

  const mapProductsToBatchPayload = (items: Product[]) =>
    items.map((p) => ({
      id: p.id,
      name: p.name,
      barcode: p.barcode,
      manufacturer: p.manufacturer,
      category: p.category,
      department: getDepartmentForCategory(p.category || '', effectiveStoreDepartments),
      activePrinciple: p.activePrinciple,
      drugType: p.drugType,
      requires_prescription: p.requires_prescription,
    }));

  const postCategorizeEndpoint = async <T,>(
    url: string,
    payload: Record<string, any>,
    signal?: AbortSignal
  ): Promise<T> => {
    let headers = await getAuthHeadersForTemplateCopy(false);
    let res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (res.status === 401) {
      headers = await getAuthHeadersForTemplateCopy(true);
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

  const flushPendingMergedProducts = async () => {
    const mergedList = Array.from(pendingMergedProductsRef.current.values());
    if (mergedList.length === 0) return;
    pendingMergedProductsRef.current.clear();
    onProductsMerged(mergedList);
    try {
      await patchCachedProductsForTenant(tenantId, mergedList);
    } catch (_) {}
  };

  const runCategorizationExecution = async (isQuickCleanOnly = false, isResume = false) => {
    const activeQueue =
      !isResume || activeQueueSnapshotRef.current.length === 0
        ? [...queueToRun]
        : activeQueueSnapshotRef.current;

    if (activeQueue.length === 0) return;

    if (!isResume) {
      activeQueueSnapshotRef.current = activeQueue;
      processedIdsRef.current = new Set();
      pendingMergedProductsRef.current = new Map();
      setTotalQueued(activeQueue.length);
      setProcessedCount(0);
      setCurrentBatchNames([]);
      setOutcomes([]);
      setRevertedIds(new Set());
      setRevertingIds(new Set());
      setActiveProviderLabel('');
      setFallbackNotice(null);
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
    setRevertError(null);
    setActiveConcurrency(MAX_OPENAI_CONCURRENCY);

    const accumulatedOutcomes: CategorizeOutcomeWithZeroTokenFlag[] = !isResume
      ? []
      : [...outcomes];

    // Snapshot em memória com patches pendentes já aplicados
    const productsById = new Map<string, Product>(
      productsRef.current.map((p) => {
        const pendingPatch = pendingMergedProductsRef.current.get(p.id);
        return [p.id, pendingPatch || p];
      })
    );
    const newConfirmed = new Set<string>(confirmedCorrectIds);
    const effectiveDeterministicOnly =
      isQuickCleanOnly || aiEnginePreference === 'deterministic';

    const recordOutcomes = (chunkOutcomes: CategorizeOutcomeWithZeroTokenFlag[]) => {
      if (!Array.isArray(chunkOutcomes) || chunkOutcomes.length === 0) return;
      let added = false;
      for (const outcome of chunkOutcomes) {
        if (!outcome?.id || processedIdsRef.current.has(outcome.id)) continue;
        processedIdsRef.current.add(outcome.id);
        accumulatedOutcomes.push(outcome);
        newConfirmed.add(outcome.id);
        added = true;

        if (
          outcome.status === 'updated' &&
          outcome.patch &&
          Object.keys(outcome.patch).length > 0
        ) {
          const orig = productsById.get(outcome.id);
          if (orig) {
            const {
              requires_prescription: _ignoredRx,
              requiresPrescription: _ignoredRxCamel,
              ...safePatch
            } = outcome.patch;
            const updatedProd: Product = {
              ...orig,
              ...safePatch,
            };
            productsById.set(outcome.id, updatedProd);
            pendingMergedProductsRef.current.set(outcome.id, updatedProd);
          }
        }
      }
      if (added) {
        setOutcomes([...accumulatedOutcomes]);
        setProcessedCount(processedIdsRef.current.size);
      }
    };

    try {
      // FASE 1: PASSADA 0 EM MASSA (lotes de 400 itens, 0 tokens: CMED + Cache EAN + Regras)
      setExecutionPhase('pass0');
      setActiveProviderLabel('Passada 0 (CMED + Cache EAN + Regras • 0 Tokens)');

      const pendingForOpenAiIds: string[] = [];

      for (let i = 0; i < remainingProducts.length; i += PASS0_CHUNK_SIZE) {
        if (cancelledFlagRef.current) {
          setWasCancelled(true);
          break;
        }

        await ensureFreshAuthSession(false);

        const slice = remainingProducts
          .slice(i, i + PASS0_CHUNK_SIZE)
          .filter((p) => !processedIdsRef.current.has(p.id));
        if (slice.length === 0) continue;

        setCurrentBatchNames(slice.slice(0, 6).map((p) => p.name));

        const pass0Res = await postCategorizeEndpoint<{
          outcomes: CategorizeOutcomeWithZeroTokenFlag[];
          pendingIds: string[];
          resolvedWithoutAi: number;
        }>(
          '/api/ai/categorize-pass0',
          {
            tenantId,
            products: mapProductsToBatchPayload(slice),
            departments: effectiveStoreDepartments,
            persist: true,
            onlyDeterministic: effectiveDeterministicOnly,
          },
          abortControllerRef.current.signal
        );

        if (cancelledFlagRef.current) {
          setWasCancelled(true);
          break;
        }

        recordOutcomes(pass0Res.outcomes || []);
        if (Array.isArray(pass0Res.pendingIds)) {
          for (const pendingId of pass0Res.pendingIds) {
            if (!processedIdsRef.current.has(pendingId)) {
              pendingForOpenAiIds.push(pendingId);
            }
          }
        }
      }

      // FASE 2: FILA PARALELA OPENAI PARA OS AMBIGUOS RESTANTES (lotes 42, CONCURRENCY = 3)
      if (
        !effectiveDeterministicOnly &&
        !cancelledFlagRef.current &&
        pendingForOpenAiIds.length > 0
      ) {
        const pendingProducts = pendingForOpenAiIds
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
                await ensureFreshAuthSession(false);
                const res = await postCategorizeEndpoint<{
                  outcomes: CategorizeOutcomeWithZeroTokenFlag[];
                  resolvedWithoutAi: number;
                  providerUsed?: string;
                  providerModel?: string;
                  aiFallbackNotice?: string;
                }>(
                  '/api/ai/categorize-batch',
                  {
                    tenantId,
                    products: mapProductsToBatchPayload(cleanItems),
                    departments: effectiveStoreDepartments,
                    persist: true,
                    aiEnginePreference: 'openai',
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
                if (res.aiFallbackNotice) {
                  setFallbackNotice(res.aiFallbackNotice);
                }

                recordOutcomes(res.outcomes || []);
              } catch (batchErr: any) {
                if (batchErr?.name === 'AbortError' || cancelledFlagRef.current) {
                  setWasCancelled(true);
                  break;
                }

                const status = Number(batchErr?.statusCode) || 500;

                // 429 Transitório: reduz concorrência para 1, lê Retry-After e faz backoff curto sem abortar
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

                // Falha de parse/validação em lote grande (42) -> divide automaticamente em sub-lotes de 15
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
              ? 'Limite temporário da OpenAI atingido (429). Os lotes concluídos já foram salvos.'
              : 'Erro durante a organização de categorias.')
        );
      }
    } finally {
      setWaitCountdownSec(null);
      setExecutionPhase(null);
      setCurrentBatchNames([]);
      abortControllerRef.current = null;
      setConfirmedCorrectIds(new Set(newConfirmed));
      await flushPendingMergedProducts();
      setStage('report');
    }
  };

  const handleStart = async () => {
    if (queueToRun.length === 0) return;
    await runCategorizationExecution(false, false);
  };

  const handleQuickCleanOnly = async () => {
    if (queueToRun.length === 0) return;
    await runCategorizationExecution(true, false);
  };

  const handleResume = async () => {
    if (processedCount >= totalQueued) return;
    await runCategorizationExecution(aiEnginePreference === 'deterministic', true);
  };

  const handleCheckProvidersHealth = async () => {
    if (isCheckingHealth) return;
    setIsCheckingHealth(true);
    setHealthError(null);
    try {
      const headers = await getAuthHeadersForTemplateCopy(false);
      const res = await fetch(
        `/api/ai/categorize-health?tenantId=${encodeURIComponent(tenantId)}&probe=1`,
        { method: 'GET', headers }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Falha ao testar conexão com a API da OpenAI.');
      }
      if (data?.model) {
        setActiveOpenAiModel(String(data.model));
      }
      setHealthReport(data as OpenAiCategorizeHealthReport);
    } catch (err: any) {
      setHealthError(err?.message || 'Falha ao diagnosticar API da OpenAI.');
    } finally {
      setIsCheckingHealth(false);
    }
  };

  const loadAvailableTemplateStores = async () => {
    if (isLoadingTemplateStores || !tenantId) return;
    setIsLoadingTemplateStores(true);
    setTemplateCopyError(null);
    try {
      let headers = await getAuthHeadersForTemplateCopy(false);
      const url = `/api/v1/catalog-categories/template-stores?targetTenantId=${encodeURIComponent(tenantId)}`;
      let res = await fetch(url, {
        method: 'GET',
        headers,
      });
      if (res.status === 401) {
        headers = await getAuthHeadersForTemplateCopy(true);
        res = await fetch(url, {
          method: 'GET',
          headers,
        });
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível carregar as lojas-modelo disponíveis.');
      }
      const list: TemplateStoreOption[] = Array.isArray(data?.stores) ? data.stores : [];
      setTemplateStores(list);
      setIsSuperAdminTemplateViewer(Boolean(data?.isSuperAdmin));
      setTemplateStoresLoaded(true);
      if (list.length > 0 && !selectedSourceTenantId) {
        const bestStore = list.find((s) => s.categorizedCount > 0) || list[0];
        setSelectedSourceTenantId(bestStore.id);
      }
    } catch (err: any) {
      setTemplateCopyError(err?.message || 'Erro ao buscar lojas-modelo.');
    } finally {
      setIsLoadingTemplateStores(false);
    }
  };

  const handleToggleTemplateCopyPanel = () => {
    const nextOpen = !isTemplateCopyOpen;
    setIsTemplateCopyOpen(nextOpen);
    if (nextOpen && !templateStoresLoaded && !isLoadingTemplateStores) {
      void loadAvailableTemplateStores();
    }
  };

  const handleApplyTemplateCopyByEan = async () => {
    if (!selectedSourceTenantId || !tenantId || isApplyingTemplateCopy) return;
    setIsApplyingTemplateCopy(true);
    setTemplateCopyError(null);
    setTemplateCopySummary(null);

    try {
      const bodyPayload = JSON.stringify({
        sourceTenantId: selectedSourceTenantId,
        targetTenantId: tenantId,
        overwriteExisting: overwriteTargetCategories,
      });
      let headers = await getAuthHeadersForTemplateCopy(false);
      let res = await fetch('/api/v1/catalog-categories/copy-by-ean', {
        method: 'POST',
        headers,
        body: bodyPayload,
      });
      if (res.status === 401) {
        headers = await getAuthHeadersForTemplateCopy(true);
        res = await fetch('/api/v1/catalog-categories/copy-by-ean', {
          method: 'POST',
          headers,
          body: bodyPayload,
        });
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Falha ao aplicar organização por EAN da loja-modelo.');
      }

      if (Array.isArray(data?.updatedDepartments) && onDepartmentsUpdated) {
        onDepartmentsUpdated(data.updatedDepartments);
      }

      const rawUpdatedItems: Array<{ id: string; department: string; category: string }> =
        Array.isArray(data?.updatedItems) ? data.updatedItems : [];

      if (rawUpdatedItems.length > 0) {
        const productsById = new Map<string, Product>(products.map((p) => [p.id, p]));
        const mergedProducts: Product[] = [];
        const newConfirmed = new Set<string>(confirmedCorrectIds);

        for (const item of rawUpdatedItems) {
          const orig = productsById.get(item.id);
          if (orig) {
            mergedProducts.push({
              ...orig,
              category: item.category || orig.category,
            });
            newConfirmed.add(item.id);
          }
        }

        if (mergedProducts.length > 0) {
          onProductsMerged(mergedProducts);
          await patchCachedProductsForTenant(tenantId, mergedProducts);
          setConfirmedCorrectIds(newConfirmed);
        }
      }

      setTemplateCopySummary({
        sourceTenantId: String(data?.sourceTenantId || selectedSourceTenantId),
        sourceTenantName: String(
          data?.sourceTenantName ||
            templateStores.find((s) => s.id === selectedSourceTenantId)?.name ||
            'Loja Modelo'
        ),
        matchedCount: Number(data?.matchedCount || 0),
        updatedCount: Number(data?.updatedCount || 0),
        createdDepartmentsCount: Number(data?.createdDepartmentsCount || 0),
      });
    } catch (err: any) {
      setTemplateCopyError(
        err?.message || 'Erro ao copiar categorização por EAN da loja-modelo.'
      );
    } finally {
      setIsApplyingTemplateCopy(false);
    }
  };

  const handleCancel = () => {
    cancelledFlagRef.current = true;
    setWaitCountdownSec(null);
    abortControllerRef.current?.abort();
  };

  const handleResetToConfig = () => {
    setStage('config');
    setOutcomes([]);
    setProcessedCount(0);
    setTotalQueued(0);
    setFatalError(null);
    setErrorDiagnostics([]);
    setFallbackNotice(null);
    setWaitCountdownSec(null);
    setExecutionPhase(null);
    setWasCancelled(false);
    processedIdsRef.current = new Set();
    activeQueueSnapshotRef.current = [];
  };

  const handleSafeClose = () => {
    if (stage === 'running') {
      handleCancel();
    }
    void flushPendingMergedProducts();
    handleResetToConfig();
    onClose();
  };

  const progressPercent =
    totalQueued > 0 ? Math.min(100, Math.round((processedCount / totalQueued) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-4xl rounded-[2.5rem] shadow-2xl border border-gray-100 overflow-hidden my-auto animate-in zoom-in-95">
        {/* Header */}
        <div className="px-8 py-6 bg-gradient-to-r from-indigo-700 via-blue-700 to-teal-700 text-white flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <Wand2 size={24} className="text-white" />
            </div>
            <div>
              <h2 className="text-xl font-black tracking-tight">
                Organizar Categorias com IA + CMED
              </h2>
              <p className="text-xs font-bold text-white/80 uppercase tracking-widest mt-0.5">
                3 Camadas Anti-Mistura • Passada 0 CMED/EAN + OpenAI ({activeOpenAiModel})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            className="p-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white transition-all cursor-pointer"
            title="Fechar"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 md:p-8 max-h-[82vh] overflow-y-auto space-y-6">
          {/* Resumo do Catálogo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-gray-50 p-5 rounded-3xl border border-gray-200/80">
            <div>
              <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">
                Catálogo Total
              </span>
              <span className="text-2xl font-black text-gray-900">
                {displayScopeCounts.total.toLocaleString('pt-BR')}
              </span>
            </div>
            <div>
              <span className="block text-[10px] font-black uppercase tracking-widest text-amber-600 flex items-center gap-1.5">
                Suspeitos / Auditáveis
                {isAnvisaLoading && <Loader2 size={11} className="animate-spin text-amber-600" />}
              </span>
              <span className="text-2xl font-black text-amber-700">
                {displayScopeCounts.suspects.toLocaleString('pt-BR')}
              </span>
            </div>
            <div>
              <span className="block text-[10px] font-black uppercase tracking-widest text-indigo-600">
                Geral / Outros / Sem Cat.
              </span>
              <span className="text-2xl font-black text-indigo-700">
                {displayScopeCounts.uncategorized.toLocaleString('pt-BR')}
              </span>
            </div>
          </div>

          {stage === 'config' && (
            <div className="space-y-6">
              {/* Reaproveitar de Loja Modelo (por EAN • 0 Tokens) */}
              <div className="rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/70 via-white to-teal-50/60 overflow-hidden">
                <button
                  type="button"
                  onClick={handleToggleTemplateCopyPanel}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-indigo-50/60 transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                      <Copy size={16} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-black text-gray-900">
                          Reaproveitar de Loja Modelo (por EAN)
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                          0 Tokens • Instantâneo
                        </span>
                      </div>
                      <p className="text-[11px] font-medium text-gray-500 truncate">
                        Copia departamentos e categorias por código de barras (EAN) sem alterar preços, estoques ou promoções
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs font-black text-indigo-700 shrink-0">
                    <span>{isTemplateCopyOpen ? 'Ocultar' : 'Abrir'}</span>
                    {isTemplateCopyOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </div>
                </button>

                {isTemplateCopyOpen && (
                  <div className="px-4 pb-4 pt-2 border-t border-indigo-100 space-y-3 bg-white/90">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-gray-600 flex items-center gap-1.5">
                        <Building2 size={13} className="text-indigo-600" />
                        {isSuperAdminTemplateViewer
                          ? 'Modo Super Admin: selecione qualquer loja da plataforma como modelo'
                          : 'Modo Rede: selecione a Matriz ou uma Filial da mesma rede como modelo'}
                      </span>
                      <button
                        type="button"
                        onClick={loadAvailableTemplateStores}
                        disabled={isLoadingTemplateStores || isApplyingTemplateCopy}
                        className="text-[11px] font-black text-indigo-700 hover:text-indigo-900 underline cursor-pointer disabled:opacity-50"
                      >
                        {isLoadingTemplateStores ? 'Atualizando lista...' : 'Atualizar lojas'}
                      </button>
                    </div>

                    {isLoadingTemplateStores ? (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-2.5 text-xs font-bold text-slate-600">
                        <Loader2 size={16} className="animate-spin text-indigo-600" />
                        Carregando lojas-modelo e contagem de produtos categorizados por EAN...
                      </div>
                    ) : templateStores.length === 0 ? (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900">
                        Nenhuma outra loja disponível na sua rede para servir de modelo. Use a Limpeza Rápida CMED ou a Auditoria IA abaixo.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                          <div className="md:col-span-8 space-y-1">
                            <label className="block text-[10px] font-black uppercase tracking-wider text-gray-500">
                              Loja-Modelo de Origem
                            </label>
                            <select
                              value={selectedSourceTenantId}
                              onChange={(e) => setSelectedSourceTenantId(e.target.value)}
                              disabled={isApplyingTemplateCopy}
                              className="w-full p-2.5 rounded-xl bg-white border border-gray-300 font-bold text-xs text-gray-900 outline-none focus:border-indigo-600 cursor-pointer"
                            >
                              {templateStores.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.name}
                                  {st.isMatrix ? ' (Matriz)' : st.isSameNetwork ? ' (Mesma Rede)' : ''} —{' '}
                                  {st.categorizedCount.toLocaleString('pt-BR')} produtos categorizados com EAN
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="md:col-span-4">
                            <button
                              type="button"
                              onClick={handleApplyTemplateCopyByEan}
                              disabled={!selectedSourceTenantId || isApplyingTemplateCopy}
                              className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs uppercase tracking-wide shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
                            >
                              {isApplyingTemplateCopy ? (
                                <>
                                  <Loader2 size={14} className="animate-spin" />
                                  Copiando por EAN...
                                </>
                              ) : (
                                <>
                                  <Copy size={14} />
                                  Aplicar Organização por EAN
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-gray-200 bg-gray-50/80 cursor-pointer hover:bg-gray-100/70 transition-all">
                          <input
                            type="checkbox"
                            checked={overwriteTargetCategories}
                            onChange={(e) => setOverwriteTargetCategories(e.target.checked)}
                            disabled={isApplyingTemplateCopy}
                            className="w-4 h-4 accent-indigo-600 rounded"
                          />
                          <div className="text-xs">
                            <span className="font-black text-gray-900">
                              Sobrescrever categorias já preenchidas na loja destino
                            </span>
                            <span className="block text-[11px] text-gray-500 font-medium">
                              Quando desmarcado (padrão), organiza primeiro apenas itens sem categoria, em Geral ou em Outros.
                            </span>
                          </div>
                        </label>
                      </div>
                    )}

                    {templateCopyError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700 flex items-center gap-2">
                        <AlertCircle size={15} className="shrink-0 text-red-600" />
                        <span>{templateCopyError}</span>
                      </div>
                    )}

                    {templateCopySummary && (
                      <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 text-xs text-emerald-950 space-y-1">
                        <div className="font-black flex items-center gap-1.5 text-emerald-900">
                          <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                          <span>
                            {templateCopySummary.updatedCount.toLocaleString('pt-BR')} produtos organizados automaticamente a partir da loja modelo ({templateCopySummary.sourceTenantName}) sem gasto de tokens!
                          </span>
                        </div>
                        <p className="text-[11px] font-medium text-emerald-800 pl-5">
                          EANs coincidentes encontrados: <strong>{templateCopySummary.matchedCount.toLocaleString('pt-BR')}</strong> •Produtos atualizados: <strong>{templateCopySummary.updatedCount.toLocaleString('pt-BR')}</strong> • Novos departamentos criados na loja: <strong>{templateCopySummary.createdDepartmentsCount}</strong>. Preços, estoques e promoções permaneceram 100% intactos.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Escopo */}
              <div className="space-y-3">
                <label className="text-xs font-black uppercase tracking-widest text-gray-500 flex items-center gap-2">
                  <SlidersHorizontal size={14} /> 1. Escopo da Organização
                </label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setScope('suspects')}
                    className={`p-4 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                      scope === 'suspects'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 hover:border-gray-300 bg-white'
                    }`}
                  >
                    <div className="font-black text-sm text-gray-900 flex items-center justify-between gap-2">
                      <span>Auditar e corrigir suspeitos</span>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-black uppercase bg-indigo-100 text-indigo-700">
                        Recomendado
                      </span>
                    </div>
                    <div className="text-[11px] text-gray-500 font-medium mt-1">
                      Itens com inconsistência real de departamento/categoria ({scopeCounts.suspects} itens)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScope('uncategorized')}
                    className={`p-4 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                      scope === 'uncategorized'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 hover:border-gray-300 bg-white'
                    }`}
                  >
                    <div className="font-black text-sm text-gray-900">
                      Apenas sem categoria / Geral / Outros
                    </div>
                    <div className="text-[11px] text-gray-500 font-medium mt-1">
                      Foca apenas em Geral, Outros ou categorias fora da árvore ({scopeCounts.uncategorized} itens)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScope('selected')}
                    disabled={selectedProductIds.size === 0}
                    className={`p-4 rounded-2xl border-2 text-left transition-all ${
                      selectedProductIds.size === 0
                        ? 'border-gray-100 bg-gray-50 opacity-50 cursor-not-allowed'
                        : scope === 'selected'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 hover:border-gray-300 bg-white cursor-pointer'
                    }`}
                  >
                    <div className="font-black text-sm text-gray-900">
                      Selecionados na lista ({selectedProductIds.size})
                    </div>
                    <div className="text-[11px] text-gray-500 font-medium mt-1">
                      Reavalia apenas os produtos marcados com checkbox
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScope('department')}
                    className={`p-4 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                      scope === 'department'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 hover:border-gray-300 bg-white'
                    }`}
                  >
                    <div className="font-black text-sm text-gray-900">
                      Reorganizar departamento específico
                    </div>
                    <div className="text-[11px] text-gray-500 font-medium mt-1">
                      Audita todos os itens atualmente dentro de um departamento
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScope('all')}
                    className={`p-4 rounded-2xl border-2 text-left transition-all md:col-span-2 cursor-pointer ${
                      scope === 'all'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 hover:border-gray-300 bg-white'
                    }`}
                  >
                    <div className="font-black text-sm text-gray-900">
                      Todo o catálogo ({products.length.toLocaleString('pt-BR')} itens)
                    </div>
                    <div className="text-[11px] text-gray-500 font-medium mt-1">
                      Audita e reorganiza o catálogo completo respeitando as travas
                    </div>
                  </button>
                </div>
              </div>

              {scope === 'department' && (
                <div className="bg-indigo-50/50 border border-indigo-200 rounded-2xl p-4 space-y-2">
                  <label className="text-xs font-black uppercase tracking-widest text-indigo-800 flex items-center gap-2">
                    <FolderTree size={14} /> Selecione o Departamento Atual para Auditar
                  </label>
                  <select
                    value={targetDepartment}
                    onChange={(e) => setTargetDepartment(e.target.value)}
                    className="w-full p-3 rounded-xl bg-white border border-indigo-200 font-bold text-sm text-gray-900 outline-none focus:border-indigo-600 cursor-pointer"
                  >
                    {effectiveStoreDepartments.map((d) => (
                      <option key={d.id || d.name} value={d.name}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Quantidade e Estoque */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-black uppercase tracking-widest text-gray-500">
                    2. Quantidade de Itens neste Lote
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {QUANTITY_PRESETS.map((qty) => (
                      <button
                        key={qty}
                        type="button"
                        onClick={() => setQuantityLimit(qty)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-all cursor-pointer ${
                          quantityLimit === qty
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                            : 'bg-white text-gray-700 border-gray-200 hover:border-indigo-300'
                        }`}
                      >
                        {qty}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={quantityLimit}
                      onChange={(e) => setQuantityLimit(Math.max(1, Number(e.target.value) || 1))}
                      className="w-24 px-3 py-2 rounded-xl border border-gray-200 text-xs font-black text-gray-900 outline-none focus:border-indigo-500"
                      aria-label="Quantidade personalizada"
                    />
                  </div>
                  <p className="text-[11px] font-medium text-gray-500">
                    Elegíveis no filtro atual: <strong>{eligibleProducts.length}</strong> ({eligibleInStockCount} com estoque &gt; 0). Serão processados <strong>{queueToRun.length}</strong>.
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-black uppercase tracking-widest text-gray-500">
                    3. Priorização e Segurança
                  </label>
                  <label className="flex items-center gap-3 p-3.5 rounded-2xl border border-gray-200 bg-gray-50/70 cursor-pointer hover:bg-gray-100/70 transition-all">
                    <input
                      type="checkbox"
                      checked={prioritizeInStock}
                      onChange={(e) => setPrioritizeInStock(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded"
                    />
                    <div>
                      <span className="block text-xs font-black text-gray-900">
                        Priorizar produtos com estoque &gt; 0
                      </span>
                      <span className="block text-[11px] text-gray-500 font-medium">
                        Organiza primeiro o que já está disponível na vitrine
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Motor de IA e Memória (Exclusivo OpenAI + Passada 0) */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="text-xs font-black uppercase tracking-widest text-gray-600">
                      4. Motor de Classificação
                    </label>
                    <p className="text-[11px] font-medium text-gray-500 mt-0.5">
                      Passada 0 em massa (CMED + Cache Global EAN + Regras) → OpenAI ({activeOpenAiModel}) em paralelo (3x) apenas nos ambíguos
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {confirmedCorrectIds.size > 0 && (
                      <button
                        type="button"
                        onClick={handleClearMemory}
                        className="text-[11px] font-black text-indigo-700 hover:text-indigo-900 underline cursor-pointer"
                      >
                        Limpar memória ({confirmedCorrectIds.size})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleCheckProvidersHealth}
                      disabled={isCheckingHealth}
                      className="px-3 py-1.5 rounded-xl bg-white border border-gray-200 hover:border-indigo-300 text-xs font-black text-gray-700 flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60"
                    >
                      {isCheckingHealth ? (
                        <Loader2 size={13} className="animate-spin text-indigo-600" />
                      ) : (
                        <Activity size={13} className="text-indigo-600" />
                      )}
                      {isCheckingHealth ? 'Testando OpenAI...' : 'Testar Conexão OpenAI'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setAiEnginePreference('openai')}
                    className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      aiEnginePreference === 'openai'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <span className="block text-xs font-black text-gray-900">
                      Passada 0 + OpenAI ({activeOpenAiModel})
                    </span>
                    <span className="block text-[11px] text-gray-500 font-medium">
                      Resolve até 400 itens/vez sem IA e envia apenas os restantes para {activeOpenAiModel} em lotes de {OPENAI_BATCH_SIZE} (3x paralelo)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAiEnginePreference('deterministic')}
                    className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      aiEnginePreference === 'deterministic'
                        ? 'border-emerald-600 bg-emerald-50/70'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <span className="block text-xs font-black text-gray-900">
                      Somente Grátis (0 Tokens)
                    </span>
                    <span className="block text-[11px] text-gray-500 font-medium">
                      Apenas ANVISA/CMED + Cache EAN + regras determinísticas sem chamadas à OpenAI
                    </span>
                  </button>
                </div>

                {healthError && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                    {healthError}
                  </div>
                )}

                {healthReport && (
                  <div
                    className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                      healthReport.ok
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : healthReport.status === '429 RPM'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {healthReport.ok ? (
                        <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                      ) : (
                        <AlertTriangle size={16} className="text-amber-600 shrink-0" />
                      )}
                      <div className="text-xs">
                        <span className="font-black">
                          OpenAI Ativo: {healthReport.model}
                          {healthReport.reasoningEffort
                            ? ` (reasoning: ${healthReport.reasoningEffort})`
                            : ''}
                          {' • '}
                          {healthReport.status}
                        </span>
                        {healthReport.latencyMs > 0 && (
                          <span className="ml-1.5 text-[11px] font-bold opacity-80">
                            ({healthReport.latencyMs}ms)
                          </span>
                        )}
                        <span className="block text-[11px] font-medium opacity-90">
                          {healthReport.detail}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wide ${
                        healthReport.ok
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white/80 text-current border border-current/20'
                      }`}
                    >
                      {healthReport.status}
                    </span>
                  </div>
                )}
              </div>

              {/* Aviso de travas */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-teal-50 border border-teal-200 text-xs text-teal-900 font-medium">
                <ShieldCheck size={18} className="text-teal-700 shrink-0 mt-0.5" />
                <span>
                  <strong>Passada 0 em Massa + OpenAI ({activeOpenAiModel}):</strong> CMED por EAN, Cache Global entre lojas e regras de alta precisão processam blocos de até {PASS0_CHUNK_SIZE} itens a 0 tokens antes da fila paralela OpenAI ({OPENAI_BATCH_SIZE} itens/lote, fallback automático em 429). As 3 travas anti-mistura e <code>requires_prescription</code> permanecem protegidos.
                </span>
              </div>

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-5 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gray-100 text-gray-600 hover:bg-gray-200 transition-all cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={queueToRun.length === 0}
                  onClick={handleQuickCleanOnly}
                  className="px-5 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 transition-all flex items-center gap-2 cursor-pointer"
                  title="Executa apenas a Passada 0 determinística CMED/Cache/Regras (0 tokens)"
                >
                  <Zap size={16} className="text-emerald-600" />
                  Limpeza Rápida CMED (0 Tokens)
                </button>
                <button
                  type="button"
                  disabled={queueToRun.length === 0}
                  onClick={handleStart}
                  className="px-7 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-indigo-600 text-white shadow-lg hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center gap-2 cursor-pointer"
                >
                  <Play size={16} />
                  Iniciar Auditoria OpenAI ({queueToRun.length} itens)
                </button>
              </div>
            </div>
          )}

          {stage === 'running' && (
            <div className="space-y-5 py-2">
              <div className="bg-indigo-50 border border-indigo-200 rounded-3xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3">
                    <Loader2 size={24} className="animate-spin text-indigo-700" />
                    <div>
                      <h4 className="text-base font-black text-gray-900">
                        {waitCountdownSec !== null
                          ? `Aguardando janela da OpenAI (${waitCountdownSec}s)...`
                          : executionPhase === 'pass0'
                          ? 'Passada 0 em Massa (CMED + Cache EAN + Regras)...'
                          : `Classificando ambíguos na OpenAI (${activeOpenAiModel})...`}
                      </h4>
                      <p className="text-xs font-bold text-indigo-800">
                        {processedCount} de {totalQueued} produtos avaliados ({progressPercent}%) • Resolvidos sem IA: {summary.resolvedWithoutAi}
                        {activeProviderLabel ? ` • Motor: ${activeProviderLabel}` : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-4 py-2.5 rounded-xl bg-red-600 text-white text-xs font-black uppercase tracking-wide hover:bg-red-700 transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <PauseCircle size={15} />
                    Pausar / Cancelar
                  </button>
                </div>

                <progress
                  value={progressPercent}
                  max={100}
                  className="w-full h-3 rounded-full overflow-hidden [&::-webkit-progress-bar]:bg-indigo-100 [&::-webkit-progress-value]:bg-indigo-600"
                />

                {waitCountdownSec !== null && (
                  <div className="text-xs font-bold text-amber-900 bg-amber-50 p-3 rounded-2xl border border-amber-200">
                    Limite temporário da OpenAI atingido (429). Concorrência reduzida para {activeConcurrency}x e retomando automaticamente em {waitCountdownSec}s...
                  </div>
                )}

                {currentBatchNames.length > 0 && (
                  <div className="text-xs font-medium text-gray-600 bg-white/80 p-3 rounded-2xl border border-indigo-100">
                    <span className="font-black text-indigo-800 uppercase text-[10px] block mb-1">
                      {executionPhase === 'pass0'
                        ? `Bloco Passada 0 Atual (até ${PASS0_CHUNK_SIZE} itens):`
                        : `Amostra do Lote OpenAI Atual (${activeConcurrency}x paralelo):`}
                    </span>
                    {currentBatchNames.join(' • ')}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-200">
                  <span className="block text-[10px] font-black uppercase text-emerald-700">
                    Movidos (De → Para)
                  </span>
                  <span className="text-2xl font-black text-emerald-900">{summary.updated}</span>
                </div>
                <div className="bg-teal-50 p-4 rounded-2xl border border-teal-200">
                  <span className="block text-[10px] font-black uppercase text-teal-700 flex items-center gap-1">
                    <ShieldCheck size={11} /> Resolvidos 0 Tokens
                  </span>
                  <span className="text-2xl font-black text-teal-900">{summary.resolvedWithoutAi}</span>
                </div>
                <div className="bg-blue-50 p-4 rounded-2xl border border-blue-200">
                  <span className="block text-[10px] font-black uppercase text-blue-700">
                    Já Corretos
                  </span>
                  <span className="text-2xl font-black text-blue-900">{summary.unchanged}</span>
                </div>
                <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
                  <span className="block text-[10px] font-black uppercase text-amber-700">
                    Revisão Manual
                  </span>
                  <span className="text-2xl font-black text-amber-900">{summary.skippedLow}</span>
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
                  <CheckCircle2 size={22} className="shrink-0 mt-0.5 text-emerald-600" />
                )}
                <div className="flex-1 min-w-0">
                  <h4 className="font-black text-base">
                    {fatalError
                      ? 'Auditoria Interrompida'
                      : wasCancelled
                      ? 'Auditoria Pausada pelo Usuário'
                      : 'Organização de Categorias Concluída!'}
                  </h4>
                  <p className="text-xs font-medium mt-0.5">
                    {fatalError ||
                      `${processedCount} de ${totalQueued} produtos avaliados (${summary.resolvedWithoutAi} resolvidos sem IA - 0 tokens • modelo OpenAI: ${activeOpenAiModel}).`}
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

              {fallbackNotice && !fatalError && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                  <span>{fallbackNotice}</span>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-200">
                  <span className="block text-[10px] font-black uppercase text-emerald-700">
                    Movidos (De → Para)
                  </span>
                  <span className="text-2xl font-black text-emerald-900">{summary.updated}</span>
                </div>
                <div className="bg-teal-50 p-4 rounded-2xl border border-teal-200">
                  <span className="block text-[10px] font-black uppercase text-teal-700 flex items-center gap-1">
                    <ShieldCheck size={11} /> Resolvidos 0 Tokens
                  </span>
                  <span className="text-2xl font-black text-teal-900">{summary.resolvedWithoutAi}</span>
                </div>
                <div className="bg-blue-50 p-4 rounded-2xl border border-blue-200">
                  <span className="block text-[10px] font-black uppercase text-blue-700">
                    Já Corretos
                  </span>
                  <span className="text-2xl font-black text-blue-900">{summary.unchanged}</span>
                </div>
                <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
                  <span className="block text-[10px] font-black uppercase text-amber-700">
                    Revisão Manual
                  </span>
                  <span className="text-2xl font-black text-amber-900">{summary.skippedLow}</span>
                </div>
                <div className="bg-red-50 p-4 rounded-2xl border border-red-200">
                  <span className="block text-[10px] font-black uppercase text-red-700">
                    Erros
                  </span>
                  <span className="text-2xl font-black text-red-900">{summary.errors}</span>
                </div>
              </div>

              {movedOutcomes.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-black uppercase tracking-widest text-emerald-700">
                      Relatório De → Para ({movedOutcomes.length} produtos movidos / corrigidos)
                    </h4>
                    <button
                      type="button"
                      disabled={
                        isRevertingAll ||
                        movedOutcomes.every((o) => revertedIds.has(o.id))
                      }
                      onClick={() => handleRevertOutcomes(movedOutcomes, true)}
                      className="px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wide bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 disabled:opacity-50 disabled:cursor-not-allowed transition-all inline-flex items-center gap-1.5 cursor-pointer"
                      title="Restaurar a categoria anterior de todos os produtos movidos neste lote"
                    >
                      {isRevertingAll ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RotateCcw size={12} />
                      )}
                      {movedOutcomes.every((o) => revertedIds.has(o.id))
                        ? 'Alterações deste lote desfeitas ✓'
                        : 'Desfazer alterações deste lote'}
                    </button>
                  </div>

                  {revertError && (
                    <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-800">
                      {revertError}
                    </div>
                  )}

                  <div className="max-h-64 overflow-y-auto border border-emerald-200 rounded-2xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50 text-[10px] font-black uppercase text-emerald-800 sticky top-0">
                        <tr>
                          <th className="p-3">Produto</th>
                          <th className="p-3">De (Atual)</th>
                          <th className="p-3">Para (Novo)</th>
                          <th className="p-3">Motivo / Base</th>
                          <th className="p-3 text-right">Ação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {movedOutcomes.map((o, idx) => {
                          const isRowReverted = revertedIds.has(o.id);
                          const isRowReverting = revertingIds.has(o.id) || isRevertingAll;
                          return (
                            <tr
                              key={`${o.id}_${idx}`}
                              className={isRowReverted ? 'bg-amber-50/40' : 'bg-white'}
                            >
                              <td className="p-3 font-bold text-gray-900">
                                <div>{o.name}</div>
                                {o.anvisaMatched && (
                                  <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-teal-800 text-[9px] font-black uppercase">
                                    <ShieldCheck size={10} /> ANVISA/CMED
                                  </span>
                                )}
                              </td>
                              <td className="p-3 text-gray-500">
                                <span className={isRowReverted ? 'font-black text-amber-900' : 'line-through'}>
                                  {o.oldCategory}
                                </span>
                                <span className="block text-[10px] text-gray-400">
                                  {o.oldDepartment}
                                </span>
                              </td>
                              <td className="p-3 font-black text-emerald-800">
                                <span
                                  className={`inline-flex items-center gap-1 ${
                                    isRowReverted ? 'line-through opacity-50' : ''
                                  }`}
                                >
                                  <ArrowRight size={12} className="text-emerald-600 shrink-0" />
                                  {o.newCategory}
                                </span>
                                <span className="block text-[10px] font-bold text-emerald-600">
                                  {o.newDepartment}
                                </span>
                              </td>
                              <td className="p-3 text-gray-600">{o.reason}</td>
                              <td className="p-3 text-right whitespace-nowrap">
                                {isRowReverted ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-100 text-amber-900 text-[10px] font-black uppercase">
                                    Revertido ✓
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isRowReverting}
                                    onClick={() => handleRevertOutcomes([o], false)}
                                    className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-gray-100 text-gray-700 hover:bg-amber-100 hover:text-amber-900 disabled:opacity-50 transition-all inline-flex items-center gap-1 cursor-pointer"
                                    title={`Restaurar categoria anterior (${o.oldCategory})`}
                                  >
                                    {isRowReverting ? (
                                      <Loader2 size={10} className="animate-spin" />
                                    ) : (
                                      <RotateCcw size={10} />
                                    )}
                                    Desfazer
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {reviewableOutcomes.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-widest text-gray-500">
                    Itens Mantidos para Revisão Manual ({reviewableOutcomes.length})
                  </h4>
                  <div className="max-h-56 overflow-y-auto border border-gray-200 rounded-2xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50 text-[10px] font-black uppercase text-gray-400 sticky top-0">
                        <tr>
                          <th className="p-3">Produto</th>
                          <th className="p-3">Categoria Atual</th>
                          <th className="p-3">Status</th>
                          <th className="p-3">Motivo da Proteção</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {reviewableOutcomes.map((o, idx) => (
                          <tr key={`${o.id}_rev_${idx}`} className="bg-white">
                            <td className="p-3 font-bold text-gray-900">{o.name}</td>
                            <td className="p-3 text-gray-500">{o.oldCategory}</td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-1 rounded-md text-[10px] font-black uppercase ${
                                  o.status === 'error'
                                    ? 'bg-red-50 text-red-700'
                                    : 'bg-amber-50 text-amber-700'
                                }`}
                              >
                                {o.status === 'error' ? 'Erro' : 'Revisão Manual'}
                              </span>
                            </td>
                            <td className="p-3 text-gray-600">{o.error || o.reason}</td>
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
                    onClick={handleResume}
                    className="px-6 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-indigo-600 text-white shadow-lg hover:bg-indigo-700 transition-all flex items-center gap-2 cursor-pointer"
                  >
                    <Play size={15} />
                    Continuar de onde parou ({totalQueued - processedCount} restantes)
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleResetToConfig}
                  className="px-5 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-all flex items-center gap-2 cursor-pointer"
                >
                  <RotateCcw size={15} />
                  Nova Auditoria
                </button>
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-7 py-3.5 rounded-2xl font-black text-xs uppercase tracking-wide bg-gray-900 text-white hover:bg-gray-800 transition-all cursor-pointer"
                >
                  Concluir
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

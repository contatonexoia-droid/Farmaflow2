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
  AiProvidersHealthResponse,
  CatalogCategorizeOutcome,
  categorizeCatalogMiniBatch,
  checkCatalogAiHealth,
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
const MINI_BATCH_SIZE = 15;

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
  const [aiEnginePreference, setAiEnginePreference] = useState<'auto' | 'openai' | 'deterministic'>('auto');

  // Runtime state
  const [totalQueued, setTotalQueued] = useState<number>(0);
  const [processedCount, setProcessedCount] = useState<number>(0);
  const [resolvedWithoutAiCount, setResolvedWithoutAiCount] = useState<number>(0);
  const [currentBatchNames, setCurrentBatchNames] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<CatalogCategorizeOutcome[]>([]);
  const [wasCancelled, setWasCancelled] = useState<boolean>(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [errorDiagnostics, setErrorDiagnostics] = useState<string[]>([]);
  const [waitCountdownSec, setWaitCountdownSec] = useState<number | null>(null);
  const [activeProviderLabel, setActiveProviderLabel] = useState<string>('');
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState<boolean>(false);
  const [healthReport, setHealthReport] = useState<AiProvidersHealthResponse | null>(null);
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

  useEffect(() => {
    if (!isOpen || !tenantId || products.length === 0) return;
    let isMounted = true;
    const loadAnvisa = async () => {
      setIsAnvisaLoading(true);
      try {
        const barcodes = products.map((p) => String(p.barcode || '').replace(/\D/g, '')).filter((b) => b.length >= 8);
        if (barcodes.length === 0) {
          if (isMounted) setIsAnvisaLoading(false);
          return;
        }
        const chunked = [];
        for (let i = 0; i < barcodes.length; i += 100) {
          chunked.push(barcodes.slice(i, i + 100));
        }
        const set = new Set<string>();
        for (const chunk of chunked) {
          const { data } = await supabase
            .from('anvisa_medicamentos')
            .select('ean, ean2, ean3')
            .or(chunk.map((e) => `ean.eq.${e},ean2.eq.${e},ean3.eq.${e}`).join(','));
          if (Array.isArray(data)) {
            for (const row of data) {
              if (row.ean) set.add(row.ean);
              if (row.ean2) set.add(row.ean2);
              if (row.ean3) set.add(row.ean3);
            }
          }
        }
        if (isMounted) {
          setKnownAnvisaEans(set);
          setIsAnvisaLoading(false);
        }
      } catch (_) {
        if (isMounted) setIsAnvisaLoading(false);
      }
    };
    loadAnvisa();
    return () => {
      isMounted = false;
    };
  }, [isOpen, tenantId, products]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelledFlagRef = useRef<boolean>(false);
  const activeQueueSnapshotRef = useRef<Product[]>([]);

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

  const scopeCounts = useMemo(() => {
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

    return { suspects, uncategorized, total: products.length };
  }, [products, effectiveStoreDepartments, knownSubcategoriesSet, confirmedCorrectIds, knownAnvisaEans]);

  const eligibleProducts = useMemo(() => {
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

    return [...pool].sort((a, b) => {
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
  }, [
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

  const summary = useMemo(() => {
    let updated = 0;
    let unchanged = 0;
    let skippedLow = 0;
    let errors = 0;
    let anvisaHits = 0;

    for (const o of outcomes) {
      if (o.anvisaMatched) anvisaHits++;
      if (o.status === 'updated') updated++;
      else if (o.status === 'unchanged') unchanged++;
      else if (o.status === 'skipped_low_confidence') skippedLow++;
      else if (o.status === 'error') errors++;
    }

    return { updated, unchanged, skippedLow, errors, anvisaHits };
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

  const runCategorizationExecution = async (isQuickCleanOnly = false, startIndex = 0) => {
    const activeQueue =
      startIndex === 0 || activeQueueSnapshotRef.current.length === 0
        ? [...queueToRun]
        : activeQueueSnapshotRef.current;

    if (activeQueue.length === 0 || startIndex >= activeQueue.length) return;
    activeQueueSnapshotRef.current = activeQueue;

    cancelledFlagRef.current = false;
    abortControllerRef.current = new AbortController();

    setStage('running');
    setWaitCountdownSec(null);
    setFatalError(null);
    setErrorDiagnostics([]);
    setWasCancelled(false);
    setRevertError(null);

    if (startIndex === 0) {
      setTotalQueued(activeQueue.length);
      setProcessedCount(0);
      setResolvedWithoutAiCount(0);
      setCurrentBatchNames([]);
      setOutcomes([]);
      setRevertedIds(new Set());
      setRevertingIds(new Set());
      setActiveProviderLabel('');
      setFallbackNotice(null);
    }

    const accumulatedOutcomes: CatalogCategorizeOutcome[] =
      startIndex === 0 ? [] : [...outcomes];
    const productsById = new Map<string, Product>(products.map((p) => [p.id, p]));
    const newConfirmed = new Set<string>(confirmedCorrectIds);
    let totalResolvedNoAi = startIndex === 0 ? 0 : resolvedWithoutAiCount;
    let adaptiveDelayMs = isQuickCleanOnly || aiEnginePreference === 'deterministic' ? 100 : 2000;

    try {
      for (let i = startIndex; i < activeQueue.length; i += MINI_BATCH_SIZE) {
        if (cancelledFlagRef.current) {
          setWasCancelled(true);
          break;
        }

        // Antes de cada mini-lote, verifica se o token JWT está a menos de 60s de expirar e renova silenciosamente
        await ensureFreshAuthSession(false);

        const chunk = activeQueue.slice(i, i + MINI_BATCH_SIZE);
        setCurrentBatchNames(chunk.map((p) => p.name));

        const batchInput = chunk.map((p) => ({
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

        const effectiveEngine = isQuickCleanOnly ? 'deterministic' : aiEnginePreference;

        let res: Awaited<ReturnType<typeof categorizeCatalogMiniBatch>> | null = null;
        let rpmAttempt = 0;
        let authRefreshAttempt = 0;
        const MAX_RPM_RETRIES = 3;

        while (!res) {
          if (cancelledFlagRef.current) {
            setWasCancelled(true);
            break;
          }
          try {
            res = await categorizeCatalogMiniBatch({
              tenantId,
              products: batchInput,
              departments: effectiveStoreDepartments,
              persist: true,
              aiEnginePreference: effectiveEngine,
              signal: abortControllerRef.current.signal,
            });
          } catch (batchErr: any) {
            if (batchErr?.name === 'AbortError' || cancelledFlagRef.current) {
              throw batchErr;
            }
            const errMsgNorm = String(batchErr?.message || '').toLowerCase();
            const isUnauthorized =
              Number(batchErr?.statusCode) === 401 ||
              errMsgNorm.includes('sessão inválida') ||
              errMsgNorm.includes('sessao invalida') ||
              errMsgNorm.includes('sessão expirada') ||
              errMsgNorm.includes('jwt expired');

            if (isUnauthorized && authRefreshAttempt < 1) {
              authRefreshAttempt++;
              await ensureFreshAuthSession(true);
              continue;
            }

            const isTransientRpm =
              Number(batchErr?.statusCode) === 429 &&
              !batchErr?.isQuotaExhausted &&
              rpmAttempt < MAX_RPM_RETRIES;

            if (isTransientRpm) {
              rpmAttempt++;
              const waitMs = Math.min(Math.max(Number(batchErr?.recommendedDelayMs) || 15000, 5000), 25000);
              adaptiveDelayMs = Math.max(adaptiveDelayMs, 10000);
              await sleepWithCountdown(waitMs);
              continue;
            }
            throw batchErr;
          }
        }

        if (!res || cancelledFlagRef.current) {
          if (cancelledFlagRef.current) setWasCancelled(true);
          break;
        }

        if (res.providerUsed) {
          setActiveProviderLabel(
            res.providerUsed === 'deterministic'
              ? 'CMED + Regras (0 Tokens)'
              : res.providerUsed === 'deterministic_fallback'
              ? 'CMED + Regras 0 Tokens (Fallback Automático)'
              : res.providerUsed === 'openai'
              ? `OpenAI (${res.providerModel || 'gpt-4o-mini'})`
              : res.providerModel
              ? `Gemini (${res.providerModel})`
              : 'Gemini Flash (Ativo na Chave)'
          );
        }

        if (res.aiFallbackNotice) {
          setFallbackNotice(res.aiFallbackNotice);
        }

        if (
          res.providerUsed === 'deterministic' ||
          res.providerUsed === 'deterministic_fallback'
        ) {
          adaptiveDelayMs = Math.min(adaptiveDelayMs, 250);
        } else if (res.recommendedDelayMs) {
          adaptiveDelayMs = Math.max(adaptiveDelayMs, res.recommendedDelayMs);
        }

        const chunkOutcomes = res.outcomes;
        totalResolvedNoAi += res.resolvedWithoutAi || 0;
        setResolvedWithoutAiCount(totalResolvedNoAi);

        const mergedChunkProducts: Product[] = [];
        for (const outcome of chunkOutcomes) {
          accumulatedOutcomes.push(outcome);
          newConfirmed.add(outcome.id);
          if (outcome.status === 'updated' && outcome.patch && Object.keys(outcome.patch).length > 0) {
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
              mergedChunkProducts.push(updatedProd);
            }
          }
        }

        if (mergedChunkProducts.length > 0) {
          onProductsMerged(mergedChunkProducts);
          await patchCachedProductsForTenant(tenantId, mergedChunkProducts);
        }

        setOutcomes([...accumulatedOutcomes]);
        setConfirmedCorrectIds(newConfirmed);
        const currentDone = Math.min(i + chunk.length, activeQueue.length);
        setProcessedCount(currentDone);

        if (i + MINI_BATCH_SIZE < activeQueue.length && !cancelledFlagRef.current) {
          const delayMs =
            res.providerUsed === 'deterministic' ||
            res.providerUsed === 'deterministic_fallback'
              ? 120
              : adaptiveDelayMs;
          await new Promise((r) => setTimeout(r, delayMs));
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
              ? 'Limite temporário de requisições à IA atingido (429). Os mini-lotes concluídos foram salvos.'
              : 'Erro durante a organização de categorias.')
        );
      }
    } finally {
      setWaitCountdownSec(null);
      setCurrentBatchNames([]);
      abortControllerRef.current = null;
      setStage('report');
    }
  };

  const handleStart = async () => {
    if (queueToRun.length === 0) return;
    await runCategorizationExecution(false, 0);
  };

  const handleQuickCleanOnly = async () => {
    if (queueToRun.length === 0) return;
    await runCategorizationExecution(true, 0);
  };

  const handleResume = async () => {
    if (processedCount >= totalQueued) return;
    await runCategorizationExecution(aiEnginePreference === 'deterministic', processedCount);
  };

  const handleCheckProvidersHealth = async () => {
    if (isCheckingHealth) return;
    setIsCheckingHealth(true);
    setHealthError(null);
    try {
      const report = await checkCatalogAiHealth(tenantId);
      setHealthReport(report);
    } catch (err: any) {
      setHealthError(err?.message || 'Falha ao diagnosticar provedores de IA.');
    } finally {
      setIsCheckingHealth(false);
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
    setResolvedWithoutAiCount(0);
    setTotalQueued(0);
    setFatalError(null);
    setErrorDiagnostics([]);
    setFallbackNotice(null);
    setWaitCountdownSec(null);
    setWasCancelled(false);
  };

  const handleSafeClose = () => {
    if (stage === 'running') {
      handleCancel();
    }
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
                3 Camadas Anti-Mistura • ANVISA/CMED por EAN + Árvore da Loja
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
                {scopeCounts.total.toLocaleString('pt-BR')}
              </span>
            </div>
            <div>
              <span className="block text-[10px] font-black uppercase tracking-widest text-amber-600 flex items-center gap-1.5">
                Suspeitos / Auditáveis
                {isAnvisaLoading && <Loader2 size={11} className="animate-spin text-amber-600" />}
              </span>
              <span className="text-2xl font-black text-amber-700">
                {scopeCounts.suspects.toLocaleString('pt-BR')}
              </span>
            </div>
            <div>
              <span className="block text-[10px] font-black uppercase tracking-widest text-indigo-600">
                Geral / Outros / Sem Cat.
              </span>
              <span className="text-2xl font-black text-indigo-700">
                {scopeCounts.uncategorized.toLocaleString('pt-BR')}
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

              {/* Motor de IA e Memória */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="text-xs font-black uppercase tracking-widest text-gray-600">
                      4. Motor de Classificação
                    </label>
                    <p className="text-[11px] font-medium text-gray-500 mt-0.5">
                      Cascata dinâmica: CMED 0-tokens + Gemini Flash ativo na chave → Flash-Lite → OpenAI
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
                      {isCheckingHealth ? 'Testando...' : 'Diagnosticar Provedores IA'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setAiEnginePreference('auto')}
                    className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      aiEnginePreference === 'auto'
                        ? 'border-indigo-600 bg-indigo-50/70'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <span className="block text-xs font-black text-gray-900">
                      Automático (Gemini → OpenAI)
                    </span>
                    <span className="block text-[11px] text-gray-500 font-medium">
                      Usa o modelo Gemini Flash ativo na chave com fallback automático para Flash-Lite / OpenAI
                    </span>
                  </button>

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
                      Priorizar OpenAI (gpt-4o-mini)
                    </span>
                    <span className="block text-[11px] text-gray-500 font-medium">
                      CMED 0-tokens + OpenAI direto para itens ambíguos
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
                      Apenas ANVISA/CMED + regras determinísticas sem IA
                    </span>
                  </button>
                </div>

                {healthError && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                    {healthError}
                  </div>
                )}

                {healthReport && (() => {
                  const activeGeminiProv = healthReport.providers.find(
                    (p) => p.ok && p.provider !== 'openai'
                  );
                  const activeGeminiModel =
                    healthReport.activeGeminiModel || activeGeminiProv?.model || null;
                  const hasActiveGemini = Boolean(
                    healthReport.anyGeminiHealthy || activeGeminiProv
                  );
                  const congestedModels = Array.isArray(healthReport.congestedModels)
                    ? healthReport.congestedModels
                    : [];
                  const congestedSet = new Set(congestedModels.map((c) => c.model));

                  return (
                    <div className="space-y-2.5 pt-1">
                      {hasActiveGemini && activeGeminiModel && (
                        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                            <div className="text-xs">
                              <span className="font-black">
                                Gemini Ativo: {activeGeminiModel} • ONLINE
                              </span>
                              {activeGeminiProv?.latencyMs ? (
                                <span className="ml-1.5 text-[11px] font-bold text-emerald-700">
                                  ({activeGeminiProv.latencyMs}ms)
                                </span>
                              ) : null}
                              <span className="block text-[11px] font-medium text-emerald-800">
                                Pronto para iniciar auditoria IA com fallback automático em cascata.
                              </span>
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-black uppercase tracking-wide">
                            ONLINE
                          </span>
                        </div>
                      )}

                      {Array.isArray(healthReport.availableGeminiFlashModels) &&
                        healthReport.availableGeminiFlashModels.length > 0 && (
                          <div className="p-2.5 rounded-xl bg-white border border-slate-200 text-[11px] font-medium text-slate-600 flex flex-wrap items-center gap-1.5">
                            <span className="font-black text-slate-800">
                              Modelos Gemini Flash na cascata:
                            </span>
                            {healthReport.availableGeminiFlashModels.slice(0, 8).map((mName) => {
                              const isActive = mName === activeGeminiModel && hasActiveGemini;
                              const isCongested = congestedSet.has(mName);
                              return (
                                <span
                                  key={mName}
                                  className={`px-2 py-0.5 rounded-md border font-mono text-[10px] font-bold ${
                                    isActive
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                      : isCongested
                                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                                      : 'bg-indigo-50 border-indigo-200 text-indigo-800'
                                  }`}
                                >
                                  {mName}
                                  {isActive ? ' • ONLINE' : isCongested ? ' • lento/429' : ''}
                                </span>
                              );
                            })}
                          </div>
                        )}

                      {congestedModels.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-amber-50/90 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                          <div className="font-black flex items-center gap-1.5">
                            <AlertTriangle size={13} className="text-amber-600 shrink-0" />
                            Avisos não bloqueantes (modelos congestionados ignorados automaticamente):
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {congestedModels.map((cw) => (
                              <span
                                key={cw.model}
                                className="px-2 py-0.5 rounded-md bg-white/80 border border-amber-200 font-mono text-[10px] font-bold text-amber-900"
                                title={cw.detail}
                              >
                                {cw.model} • {cw.status} ({cw.latencyMs}ms)
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {healthReport.providers.map((prov) => {
                          const isNonBlockingOpenAi =
                            prov.provider === 'openai' && !prov.ok && hasActiveGemini;
                          return (
                            <div
                              key={prov.provider}
                              className={`p-2.5 rounded-xl border text-xs ${
                                prov.ok
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                  : isNonBlockingOpenAi
                                  ? 'bg-slate-100 border-slate-200 text-slate-700'
                                  : prov.status === '429 RPM' || prov.status === 'Indisponível'
                                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                                  : 'bg-red-50 border-red-200 text-red-800'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1 font-black">
                                <span className="truncate">{prov.model}</span>
                                <span className="px-1.5 py-0.5 rounded-md text-[10px] uppercase bg-white/80 border border-current/20 shrink-0">
                                  {prov.status}
                                </span>
                              </div>
                              <p className="text-[11px] font-medium mt-1 opacity-90 line-clamp-2">
                                {prov.detail}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Aviso de travas */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-teal-50 border border-teal-200 text-xs text-teal-900 font-medium">
                <ShieldCheck size={18} className="text-teal-700 shrink-0 mt-0.5" />
                <span>
                  <strong>Camadas 0 Token + Cascata IA:</strong> Regras determinísticas e cruzamento CMED via EAN resolvem milhares de itens instantaneamente sem gasto de API. Mini-lotes de até {MINI_BATCH_SIZE} itens com cadência adaptativa, espera automática em 429 e fallback automático entre Gemini Flash ativo na chave → Flash-Lite → OpenAI.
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
                  title="Executa apenas a camada determinística CMED e regras (0 tokens / Grátis)"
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
                  Iniciar Auditoria IA ({queueToRun.length} itens)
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
                          ? `Aguardando janela da API (${waitCountdownSec}s)...`
                          : 'Auditando e Organizando Categorias...'}
                      </h4>
                      <p className="text-xs font-bold text-indigo-800">
                        {processedCount} de {totalQueued} produtos avaliados ({progressPercent}%) • Resolvidos sem IA: {resolvedWithoutAiCount}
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
                    Limite temporário de requisições por minuto atingido (429). Retomando automaticamente o mesmo mini-lote em {waitCountdownSec}s...
                  </div>
                )}

                {currentBatchNames.length > 0 && (
                  <div className="text-xs font-medium text-gray-600 bg-white/80 p-3 rounded-2xl border border-indigo-100">
                    <span className="font-black text-indigo-800 uppercase text-[10px] block mb-1">
                      Mini-Lote Atual ({currentBatchNames.length} itens):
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
                  <span className="text-2xl font-black text-teal-900">{resolvedWithoutAiCount}</span>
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
                      `${processedCount} de ${totalQueued} produtos avaliados (${resolvedWithoutAiCount} resolvidos sem IA - 0 tokens).`}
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
                  <span className="text-2xl font-black text-teal-900">{resolvedWithoutAiCount}</span>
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

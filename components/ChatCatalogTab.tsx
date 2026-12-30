import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search,
  Pill,
  Camera,
  ScanBarcode,
  MessageSquare,
  Plus,
  Minus,
  ShoppingCart,
  AlertTriangle,
  Loader2,
  X,
  Tag,
  Package,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Layers,
} from 'lucide-react';
import {
  findExactLineVariations,
  isEligibleForCrossSell,
  isImageUrlValid,
} from '../lib/productRecommendations';
import ProductScanner from './ProductScanner';
import {
  isLikelyScannedCode,
  playSubtleScanBeep,
  sanitizeScannedBarcode,
  useBarcodeWedge,
} from '../hooks/useBarcodeWedge';

export interface ChatCatalogProduct {
  id: string;
  tenant_id?: string;
  name: string;
  price: number;
  effective_price: number;
  original_price?: number | null;
  compare_at_price?: number | null;
  promotional_price?: number | null;
  promotion_type?: string;
  buy_x?: number | null;
  pay_y?: number | null;
  discount_qty_threshold?: number | null;
  discount_qty_percentage?: number | null;
  promo_badge?: string | null;
  promo_end_date?: string | null;
  has_active_promo?: boolean;
  stock: number;
  image?: string;
  active_principle?: string;
  manufacturer?: string;
  presentation?: string;
  barcode?: string;
  internal_code?: string;
  category?: string;
  requires_prescription?: boolean;
  product_url?: string;
  suggestion_reason?: string;
  variation_label?: string;
  is_exact_sibling?: boolean;
}

export interface ChatCartItem {
  product: ChatCatalogProduct;
  quantity: number;
}

interface ChatCatalogTabProps {
  tenantId: string;
  conversationId?: string;
  cartItems: ChatCartItem[];
  getAuthHeaders: () => Promise<Record<string, string>>;
  onSendPhotoAndPrice: (product: ChatCatalogProduct) => Promise<void>;
  onSendPriceText: (product: ChatCatalogProduct) => Promise<void>;
  onAddToCart: (product: ChatCatalogProduct) => void;
  onUpdateCartQty: (productId: string, delta: number) => void;
  onImagePreview: (imageUrl: string) => void;
  onGoToOrderTab: () => void;
}

interface ProductRecommendationsState {
  loading: boolean;
  error?: string | null;
  variations: ChatCatalogProduct[];
  equivalents: ChatCatalogProduct[];
  suggestions: ChatCatalogProduct[];
  loaded: boolean;
}

const formatBRL = (val: number): string =>
  (Number(val) || 0).toFixed(2).replace('.', ',');

export const ChatCatalogTab: React.FC<ChatCatalogTabProps> = ({
  tenantId,
  conversationId,
  cartItems,
  getAuthHeaders,
  onSendPhotoAndPrice,
  onSendPriceText,
  onAddToCart,
  onUpdateCartQty,
  onImagePreview,
  onGoToOrderTab,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [onlyPromotions, setOnlyPromotions] = useState(false);
  const [products, setProducts] = useState<ChatCatalogProduct[]>([]);
  const [outOfStockProducts, setOutOfStockProducts] = useState<ChatCatalogProduct[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [recsMap, setRecsMap] = useState<Record<string, ProductRecommendationsState>>({});
  const [brokenImgIds, setBrokenImgIds] = useState<Record<string, boolean>>({});
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [lastScannedCode, setLastScannedCode] = useState<string | null>(null);
  const [highlightedProductId, setHighlightedProductId] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resultsTopRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingScanHighlightQueryRef = useRef<string | null>(null);
  const debouncedQueryRef = useRef<string>(debouncedQuery);
  debouncedQueryRef.current = debouncedQuery;

  const reqCounterRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const recsCacheRef = useRef<
    Map<
      string,
      {
        variations: ChatCatalogProduct[];
        equivalents: ChatCatalogProduct[];
        suggestions: ChatCatalogProduct[];
      }
    >
  >(new Map());
  const inFlightRecsRef = useRef<Set<string>>(new Set());
  const getAuthHeadersRef = useRef(getAuthHeaders);
  getAuthHeadersRef.current = getAuthHeaders;
  const productsRef = useRef<ChatCatalogProduct[]>(products);
  productsRef.current = products;
  const outOfStockProductsRef = useRef<ChatCatalogProduct[]>(outOfStockProducts);
  outOfStockProductsRef.current = outOfStockProducts;

  // Limpa timers ao desmontar
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (scanBadgeTimerRef.current) clearTimeout(scanBadgeTimerRef.current);
    };
  }, []);

  // Limpa cache de recomendações ao trocar de loja
  useEffect(() => {
    recsCacheRef.current.clear();
    inFlightRecsRef.current.clear();
    setRecsMap({});
    setExpandedMap({});
  }, [tenantId]);

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const trimmed = searchTerm.trim();
    if (trimmed === debouncedQueryRef.current) return;

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      setDebouncedQuery(trimmed);
    }, 300);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [searchTerm]);

  const triggerImmediateSearch = useCallback(
    (
      rawValue: string,
      options: { fromScan?: boolean; selectInput?: boolean; playBeep?: boolean } = {}
    ) => {
      const cleaned = options.fromScan
        ? sanitizeScannedBarcode(rawValue)
        : String(rawValue || '').trim();

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      setSearchTerm(cleaned);

      if (cleaned === debouncedQueryRef.current) {
        setRetryTick((t) => t + 1);
      } else {
        setDebouncedQuery(cleaned);
      }

      if (options.fromScan && cleaned) {
        pendingScanHighlightQueryRef.current = cleaned;
        setLastScannedCode(cleaned);
        if (scanBadgeTimerRef.current) clearTimeout(scanBadgeTimerRef.current);
        scanBadgeTimerRef.current = setTimeout(() => {
          setLastScannedCode(null);
          scanBadgeTimerRef.current = null;
        }, 5000);
        if (options.playBeep !== false) {
          playSubtleScanBeep();
        }
      }

      if (options.selectInput) {
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    },
    []
  );

  const handleClearSearch = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingScanHighlightQueryRef.current = null;
    setSearchTerm('');
    setDebouncedQuery('');
    setLastScannedCode(null);
    setHighlightedProductId(null);
    searchInputRef.current?.focus();
  }, []);

  const handleCameraScan = useCallback(
    (decodedText: string) => {
      setIsScannerOpen(false);
      triggerImmediateSearch(decodedText, {
        fromScan: true,
        selectInput: false,
        playBeep: true,
      });
    },
    [triggerImmediateSearch]
  );

  // Leitor USB / Bluetooth ativo somente quando a aba Catálogo está visível e o modal de câmera está fechado
  useBarcodeWedge({
    enabled: !isScannerOpen,
    containerRef: rootRef,
    searchInputRef,
    onScan: (code) => {
      triggerImmediateSearch(code, {
        fromScan: true,
        selectInput: true,
        playBeep: true,
      });
    },
  });

  const fetchRecommendationsForProduct = useCallback(
    async (productId: string, forceRefresh = false, productTenantId?: string) => {
      if (!productId) return;

      if (!forceRefresh && recsCacheRef.current.has(productId)) {
        const cached = recsCacheRef.current.get(productId)!;
        setRecsMap((prev) => {
          const curr = prev[productId];
          if (curr?.loaded && !curr.loading && !curr.error) return prev;
          return {
            ...prev,
            [productId]: {
              loading: false,
              error: null,
              variations: cached.variations,
              equivalents: cached.equivalents,
              suggestions: cached.suggestions,
              loaded: true,
            },
          };
        });
        return;
      }

      if (inFlightRecsRef.current.has(productId)) return;
      inFlightRecsRef.current.add(productId);

      setRecsMap((prev) => ({
        ...prev,
        [productId]: {
          loading: true,
          error: null,
          variations: prev[productId]?.variations || [],
          equivalents: prev[productId]?.equivalents || [],
          suggestions: prev[productId]?.suggestions || [],
          loaded: prev[productId]?.loaded || false,
        },
      }));

      try {
        const headers = await getAuthHeadersRef.current();
        const matchedProd =
          productsRef.current.find((p) => p.id === productId) ||
          outOfStockProductsRef.current.find((p) => p.id === productId);
        const propTenant =
          tenantId && tenantId !== 'tenant-id' && tenantId !== 'default' ? tenantId.trim() : '';
        const prodTenant = String(productTenantId || matchedProd?.tenant_id || '').trim();
        const headerTenantRaw = String(headers?.['x-tenant-id'] || headers?.['X-Tenant-Id'] || '').trim();
        const headerTenant =
          headerTenantRaw && headerTenantRaw !== 'tenant-id' && headerTenantRaw !== 'default'
            ? headerTenantRaw
            : '';
        const effectiveTenantId = propTenant || prodTenant || headerTenant;

        if (!effectiveTenantId) {
          setRecsMap((prev) => ({
            ...prev,
            [productId]: {
              loading: false,
              error: 'Identificador da loja indisponível.',
              variations: [],
              equivalents: [],
              suggestions: [],
              loaded: false,
            },
          }));
          return;
        }

        const requestHeaders: Record<string, string> = {
          ...headers,
          'x-tenant-id': effectiveTenantId,
        };

        const res = await fetch(
          `/api/v1/tenants/${encodeURIComponent(effectiveTenantId)}/products/${encodeURIComponent(productId)}/chat-recommendations`,
          { headers: requestHeaders }
        );
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          setRecsMap((prev) => ({
            ...prev,
            [productId]: {
              loading: false,
              error: json?.error || 'Não foi possível carregar equivalentes.',
              variations: [],
              equivalents: [],
              suggestions: [],
              loaded: false,
            },
          }));
          return;
        }

        const safeEquivalents: ChatCatalogProduct[] = (
          Array.isArray(json.equivalents) ? json.equivalents : []
        ).filter(
          (item: ChatCatalogProduct) =>
            item && item.id && item.id !== productId && Number(item.stock) > 0
        );

        let safeVariations: ChatCatalogProduct[] = (
          Array.isArray(json.variations) ? json.variations : []
        ).filter(
          (item: ChatCatalogProduct) =>
            item && item.id && item.id !== productId && Number(item.stock) > 0
        );

        // Fallback local leve sobre os itens já carregados na busca usando o motor compartilhado
        if (safeVariations.length === 0 && matchedProd) {
          const localPool = [...productsRef.current, ...outOfStockProductsRef.current];
          const localVars = findExactLineVariations(matchedProd, localPool);
          safeVariations = [
            ...localVars.exactSiblings
              .filter((s) => !s.isCurrent && Number(s.product.stock) > 0)
              .map((s) => ({
                ...s.product,
                variation_label: s.variationKind === 'size' ? `Tam. ${s.sizeLabel}` : s.sizeLabel,
                is_exact_sibling: true,
              })),
            ...localVars.relatedLineItems
              .filter((s) => Number(s.product.stock) > 0)
              .slice(0, 3)
              .map((s) => ({
                ...s.product,
                variation_label: s.variationKind === 'size' ? `Tam. ${s.sizeLabel}` : s.sizeLabel,
                is_exact_sibling: false,
              })),
          ];
        }

        // Dupla proteção sanitária no cliente: nunca exibir controlados nas sugestões de ticket médio (MIPs comuns permitidos)
        const safeSuggestions: ChatCatalogProduct[] = (
          Array.isArray(json.suggestions) ? json.suggestions : []
        ).filter(
          (item: ChatCatalogProduct) =>
            item &&
            item.id &&
            item.id !== productId &&
            isEligibleForCrossSell(item)
        );

        recsCacheRef.current.set(productId, {
          variations: safeVariations,
          equivalents: safeEquivalents,
          suggestions: safeSuggestions,
        });

        setRecsMap((prev) => ({
          ...prev,
          [productId]: {
            loading: false,
            error: null,
            variations: safeVariations,
            equivalents: safeEquivalents,
            suggestions: safeSuggestions,
            loaded: true,
          },
        }));
      } catch (_) {
        setRecsMap((prev) => ({
          ...prev,
          [productId]: {
            loading: false,
            error: 'Erro de conexão ao buscar recomendações.',
            variations: [],
            equivalents: [],
            suggestions: [],
            loaded: false,
          },
        }));
      } finally {
        inFlightRecsRef.current.delete(productId);
      }
    },
    [tenantId]
  );

  const toggleProductRecommendations = useCallback(
    (productId: string, productTenantId?: string) => {
      setExpandedMap((prev) => {
        const nextOpen = !prev[productId];
        if (nextOpen) {
          void fetchRecommendationsForProduct(productId, false, productTenantId);
        }
        return { ...prev, [productId]: nextOpen };
      });
    },
    [fetchRecommendationsForProduct]
  );

  useEffect(() => {
    if (!tenantId || tenantId === 'tenant-id') return;

    const reqId = ++reqCounterRef.current;
    if (abortRef.current) {
      try {
        abortRef.current.abort();
      } catch (_) {}
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortRef.current = controller;

    const runSearch = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const headers = await getAuthHeadersRef.current();
        const params = new URLSearchParams({
          tenantId,
          q: debouncedQuery,
          onlyInStock: String(onlyInStock),
          onlyPromotions: String(onlyPromotions),
          limit: '30',
        });

        const res = await fetch(`/api/v1/chat/catalog/search?${params.toString()}`, {
          headers,
          ...(controller ? { signal: controller.signal } : {}),
        });

        if (reqCounterRef.current !== reqId) return;

        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          setErrorMsg(json?.error || 'Não foi possível buscar produtos da loja.');
          setProducts([]);
          setOutOfStockProducts([]);
          return;
        }

        const nextItems: ChatCatalogProduct[] = Array.isArray(json.items) ? json.items : [];
        const nextOosItems: ChatCatalogProduct[] = Array.isArray(json.out_of_stock_items)
          ? json.out_of_stock_items
          : [];

        setProducts(nextItems);
        setOutOfStockProducts(nextOosItems);

        // Destaque discreto e rolagem ao topo quando uma bipagem encontra exatamente 1 produto
        if (
          pendingScanHighlightQueryRef.current &&
          pendingScanHighlightQueryRef.current === debouncedQuery
        ) {
          pendingScanHighlightQueryRef.current = null;
          const allReturned = [...nextItems, ...nextOosItems];
          if (allReturned.length === 1) {
            const matchedId = allReturned[0].id;
            setHighlightedProductId(matchedId);
            if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
            highlightTimerRef.current = setTimeout(() => {
              setHighlightedProductId((curr) => (curr === matchedId ? null : curr));
              highlightTimerRef.current = null;
            }, 4000);
            requestAnimationFrame(() => {
              resultsTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
          } else {
            setHighlightedProductId(null);
          }
        }

        // Abertura automática:
        // 1) Primeiro produto sem estoque (fallback ou resultado zerado) já abre equivalentes em estoque
        // 2) Se a busca textual (>= 3 chars) retornar apenas 1 produto exato em estoque, abre automaticamente
        const autoExpandItems: ChatCatalogProduct[] = [];
        const firstOosInMain = nextItems.find((item) => Number(item.stock) <= 0);
        const firstOosFallback = nextOosItems[0];

        if (firstOosInMain) {
          autoExpandItems.push(firstOosInMain);
        } else if (firstOosFallback) {
          autoExpandItems.push(firstOosFallback);
        }

        if (
          debouncedQuery.length >= 3 &&
          nextItems.length === 1 &&
          !autoExpandItems.some((it) => it.id === nextItems[0].id)
        ) {
          autoExpandItems.push(nextItems[0]);
        }

        if (autoExpandItems.length > 0) {
          const nextExpanded: Record<string, boolean> = {};
          for (const item of autoExpandItems) {
            nextExpanded[item.id] = true;
            void fetchRecommendationsForProduct(item.id, false, item.tenant_id);
          }
          setExpandedMap(nextExpanded);
        } else {
          setExpandedMap({});
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (reqCounterRef.current !== reqId) return;
        setErrorMsg('Erro de conexão ao buscar catálogo.');
      } finally {
        if (reqCounterRef.current === reqId) {
          setIsLoading(false);
        }
      }
    };

    runSearch();

    return () => {
      if (controller) {
        try {
          controller.abort();
        } catch (_) {}
      }
    };
  }, [tenantId, debouncedQuery, onlyInStock, onlyPromotions, retryTick, fetchRecommendationsForProduct]);

  const totalCartUnits = cartItems.reduce((sum, item) => sum + item.quantity, 0);

  const handleSendAction = async (
    product: ChatCatalogProduct,
    mode: 'photo' | 'text'
  ) => {
    const key = `${product.id}:${mode}`;
    if (sendingKey) return;
    setSendingKey(key);
    try {
      if (mode === 'photo') {
        await onSendPhotoAndPrice(product);
      } else {
        await onSendPriceText(product);
      }
    } finally {
      setSendingKey((curr) => (curr === key ? null : curr));
    }
  };

  const renderQuickActionButtons = (
    prod: ChatCatalogProduct,
    compact = false
  ) => {
    const cartEntry = cartItems.find((ci) => ci.product.id === prod.id);
    const qtyInCart = cartEntry?.quantity || 0;
    const hasImage = Boolean(prod.image && prod.image.trim().length > 0);
    const isSendingPhoto = sendingKey === `${prod.id}:photo`;
    const isSendingText = sendingKey === `${prod.id}:text`;
    const isBusy = Boolean(sendingKey);
    const isOutOfStock = Number(prod.stock) <= 0;

    const btnPad = compact ? 'px-1 py-1 text-[9.5px]' : 'px-1.5 py-1.5 text-[10px]';

    return (
      <div className="grid grid-cols-3 gap-1 pt-1 border-t border-gray-100">
        <button
          type="button"
          disabled={!conversationId || isBusy}
          onClick={() => handleSendAction(prod, 'photo')}
          title={
            hasImage
              ? 'Enviar foto do produto com preço e detalhes no WhatsApp'
              : 'Enviar ficha com preço no WhatsApp (sem foto cadastrada)'
          }
          className={`${btnPad} min-w-0 rounded-lg font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 disabled:opacity-50 flex items-center justify-center gap-1 transition-colors cursor-pointer`}
        >
          {isSendingPhoto ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              <span className="truncate">Enviando</span>
            </>
          ) : (
            <>
              <Camera className="w-3 h-3 shrink-0" />
              <span className="truncate">Foto+Preço</span>
            </>
          )}
        </button>

        <button
          type="button"
          disabled={!conversationId || isBusy}
          onClick={() => handleSendAction(prod, 'text')}
          title="Enviar apenas texto com preço no WhatsApp"
          className={`${btnPad} min-w-0 rounded-lg font-bold bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 disabled:opacity-50 flex items-center justify-center gap-1 transition-colors cursor-pointer`}
        >
          {isSendingText ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              <span className="truncate">Enviando</span>
            </>
          ) : (
            <>
              <MessageSquare className="w-3 h-3 shrink-0" />
              <span className="truncate">Só Preço</span>
            </>
          )}
        </button>

        {qtyInCart > 0 && !isOutOfStock ? (
          <div className="flex items-center justify-between bg-emerald-50 border border-emerald-300 rounded-lg px-1 py-0.5 min-w-0">
            <button
              type="button"
              onClick={() => onUpdateCartQty(prod.id, -1)}
              className="p-0.5 text-emerald-700 hover:bg-emerald-100 rounded cursor-pointer"
              title="Remover 1"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="text-[11px] font-black text-emerald-800">{qtyInCart}</span>
            <button
              type="button"
              disabled={qtyInCart >= prod.stock}
              onClick={() => onUpdateCartQty(prod.id, 1)}
              className="p-0.5 text-emerald-700 hover:bg-emerald-100 rounded disabled:opacity-40 cursor-pointer"
              title="Adicionar 1"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={isOutOfStock}
            onClick={() => onAddToCart(prod)}
            title={
              isOutOfStock
                ? 'Produto sem estoque — escolha um equivalente disponível abaixo'
                : 'Adicionar item ao pedido'
            }
            className={`${btnPad} min-w-0 rounded-lg font-black bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-45 disabled:bg-gray-300 disabled:text-gray-600 disabled:cursor-not-allowed flex items-center justify-center gap-1 transition-colors cursor-pointer`}
          >
            <Plus className="w-3 h-3 shrink-0" />
            <span className="truncate">Pedido</span>
          </button>
        )}
      </div>
    );
  };

  const renderRecommendationSubCard = (
    item: ChatCatalogProduct,
    kind: 'equivalent' | 'suggestion' | 'variation'
  ) => {
    const hasImage = Boolean(
      item.image && isImageUrlValid(item.image) && !brokenImgIds[item.id]
    );
    const metaLine = [item.presentation, item.manufacturer].filter(Boolean).join(' • ');
    const stockBadgeClass =
      item.stock <= 5
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-emerald-50 text-emerald-700 border-emerald-200';

    return (
      <div
        key={`${kind}-${item.id}`}
        className="p-2 rounded-lg border border-gray-200/90 bg-white space-y-1.5 min-w-0 overflow-hidden"
      >
        <div className="flex gap-2 items-start min-w-0">
          {hasImage ? (
            <button
              type="button"
              onClick={() => onImagePreview(item.image!)}
              title="Ampliar foto"
              className="w-9 h-9 rounded-md border border-gray-100 bg-gray-50 shrink-0 overflow-hidden flex items-center justify-center hover:ring-1 hover:ring-emerald-400 cursor-zoom-in"
            >
              <img
                src={item.image}
                alt={item.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() =>
                  setBrokenImgIds((prev) => ({ ...prev, [item.id]: true }))
                }
                className="w-full h-full object-contain"
              />
            </button>
          ) : (
            <div className="w-9 h-9 rounded-md border border-gray-100 bg-gray-50 shrink-0 flex items-center justify-center text-gray-300">
              <Pill className="w-4 h-4" />
            </div>
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-1 min-w-0">
              <p className="text-[11px] font-bold text-gray-900 leading-tight line-clamp-2 break-words">
                {item.name}
              </p>
              {kind === 'variation' && item.variation_label && (
                <span className="shrink-0 text-[8.5px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-gray-900 text-white">
                  {item.variation_label}
                </span>
              )}
              {kind === 'suggestion' && (item.suggestion_reason || item.promo_badge) && (
                <span className="shrink-0 text-[8.5px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  {item.suggestion_reason === 'Oferta' || item.has_active_promo
                    ? 'Oferta'
                    : item.suggestion_reason || 'Complementar'}
                </span>
              )}
            </div>

            {metaLine && (
              <p className="text-[9.5px] text-gray-500 mt-0.5 truncate">{metaLine}</p>
            )}

            <div className="flex flex-wrap items-center gap-1 mt-1">
              {item.compare_at_price && item.compare_at_price > item.effective_price ? (
                <div className="flex items-baseline gap-1">
                  <span className="text-[9.5px] text-gray-400 line-through">
                    De R$ {formatBRL(item.compare_at_price)}
                  </span>
                  <span className="text-xs font-black text-emerald-700">
                    Por R$ {formatBRL(item.effective_price)}
                  </span>
                </div>
              ) : (
                <span className="text-xs font-black text-emerald-700">
                  R$ {formatBRL(item.effective_price)}
                </span>
              )}

              {item.promo_badge && (
                <span className="text-[8.5px] font-black uppercase px-1 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                  {item.promo_badge}
                </span>
              )}

              <span className={`text-[9.5px] font-bold px-1 py-0.5 rounded border ${stockBadgeClass}`}>
                Est: {item.stock}
              </span>

              {kind === 'equivalent' && item.requires_prescription && (
                <span className="text-[9px] font-black px-1 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-0.5">
                  <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                  Exige Receita
                </span>
              )}
            </div>
          </div>
        </div>

        {renderQuickActionButtons(item, true)}
      </div>
    );
  };

  const renderProductCard = (prod: ChatCatalogProduct) => {
    const hasImage = Boolean(
      prod.image && isImageUrlValid(prod.image) && !brokenImgIds[prod.id]
    );
    const isOutOfStock = Number(prod.stock) <= 0;
    const isExpanded = Boolean(expandedMap[prod.id]);
    const recState = recsMap[prod.id];
    const cachedRecs = recsCacheRef.current.get(prod.id);
    const eqCount = recState?.loaded
      ? recState.equivalents.length
      : cachedRecs?.equivalents.length;
    const sugCount = recState?.loaded
      ? recState.suggestions.length
      : cachedRecs?.suggestions.length;

    const stockClass = isOutOfStock
      ? 'bg-red-50 text-red-700 border-red-200'
      : prod.stock <= 5
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-emerald-50 text-emerald-700 border-emerald-200';

    const isScanHighlighted = highlightedProductId === prod.id;

    return (
      <div
        key={prod.id}
        className={`p-2.5 rounded-xl border transition-all shadow-2xs space-y-2 min-w-0 overflow-hidden ${
          isScanHighlighted
            ? 'border-emerald-400 ring-2 ring-emerald-400/50 bg-emerald-50/25'
            : isOutOfStock
              ? 'border-red-200/80 bg-gray-50/75'
              : 'border-gray-200 bg-white hover:border-emerald-300'
        }`}
      >
        <div className="flex gap-2.5 items-start min-w-0">
          {/* Thumbnail clicável para Zoom */}
          {hasImage ? (
            <button
              type="button"
              onClick={() => onImagePreview(prod.image!)}
              title="Ampliar foto do produto"
              className={`w-14 h-14 rounded-lg border border-gray-100 bg-gray-50 shrink-0 overflow-hidden flex items-center justify-center hover:ring-2 hover:ring-emerald-400 transition-all cursor-zoom-in ${
                isOutOfStock ? 'opacity-70 grayscale-[25%]' : ''
              }`}
            >
              <img
                src={prod.image}
                alt={prod.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() =>
                  setBrokenImgIds((prev) => ({ ...prev, [prod.id]: true }))
                }
                className="w-full h-full object-contain"
              />
            </button>
          ) : (
            <div className="w-14 h-14 rounded-lg border border-gray-100 bg-gray-50 shrink-0 flex items-center justify-center text-gray-300">
              <Pill className="w-6 h-6" />
            </div>
          )}

          {/* Dados principais */}
          <div className="flex-1 min-w-0">
            <h4 className="text-xs font-extrabold text-gray-900 leading-snug line-clamp-2 break-words">
              {prod.name}
            </h4>

            {(prod.active_principle || prod.manufacturer || prod.presentation) && (
              <p className="text-[10px] text-gray-500 mt-0.5 truncate">
                {[prod.active_principle, prod.presentation, prod.manufacturer]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            )}

            {(prod.internal_code || prod.barcode) && (
              <p className="text-[10px] text-gray-400 font-mono mt-0.5 truncate">
                {prod.internal_code ? `Cód: ${prod.internal_code}` : ''}
                {prod.internal_code && prod.barcode ? ' | ' : ''}
                {prod.barcode ? `EAN: ${prod.barcode}` : ''}
              </p>
            )}

            {/* Preço + Badges */}
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {prod.effective_price > 0 ? (
                prod.compare_at_price && prod.compare_at_price > prod.effective_price ? (
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-[10px] text-gray-400 line-through">
                      R$ {formatBRL(prod.compare_at_price)}
                    </span>
                    <span
                      className={`text-sm font-black ${
                        isOutOfStock ? 'text-gray-500' : 'text-emerald-700'
                      }`}
                    >
                      R$ {formatBRL(prod.effective_price)}
                    </span>
                  </div>
                ) : (
                  <span
                    className={`text-sm font-black ${
                      isOutOfStock ? 'text-gray-500' : 'text-emerald-700'
                    }`}
                  >
                    R$ {formatBRL(prod.effective_price)}
                  </span>
                )
              ) : null}

              {prod.promo_badge && !isOutOfStock && (
                <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                  {prod.promo_badge}
                </span>
              )}

              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${stockClass}`}>
                {isOutOfStock ? 'Sem estoque' : `Est: ${prod.stock}`}
              </span>

              {prod.requires_prescription && (
                <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-0.5">
                  <AlertTriangle className="w-2.5 h-2.5 shrink-0" /> Exige Receita
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Ações rápidas */}
        {renderQuickActionButtons(prod, false)}

        {/* Trigger compacto de Equivalentes & Sugestões */}
        <button
          type="button"
          onClick={() => toggleProductRecommendations(prod.id, prod.tenant_id)}
          className={`w-full px-2 py-1.5 rounded-lg text-[10.5px] font-bold border transition-colors flex items-center justify-between gap-1.5 cursor-pointer ${
            isExpanded
              ? 'bg-emerald-50/80 text-emerald-800 border-emerald-200'
              : isOutOfStock
                ? 'bg-red-50/70 text-red-700 border-red-200 hover:bg-red-50'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0 truncate">
            <ArrowLeftRight className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {eqCount !== undefined && sugCount !== undefined
                ? `Equivalentes (${eqCount}) & Sugestões (${sugCount})`
                : isOutOfStock
                  ? 'Equivalentes em estoque & Sugestões'
                  : 'Equivalentes & Sugestões'}
            </span>
          </span>
          {isExpanded ? (
            <ChevronUp className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          )}
        </button>

        {/* Painel Expansível: Bloco 1 (Equivalentes em estoque) + Bloco 2 (Sugestões p/ aumentar ticket) */}
        {isExpanded && (
          <div className="pt-1.5 border-t border-dashed border-gray-200 space-y-2.5 min-w-0">
            {recState?.loading ? (
              <div className="space-y-1.5 animate-pulse">
                <div className="h-3 w-36 bg-gray-200 rounded" />
                {[0, 1].map((idx) => (
                  <div
                    key={idx}
                    className="p-2 rounded-lg border border-gray-100 bg-gray-50 flex gap-2"
                  >
                    <div className="w-9 h-9 rounded bg-gray-200 shrink-0" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3 w-3/4 bg-gray-200 rounded" />
                      <div className="h-2.5 w-1/2 bg-gray-200 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : recState?.error ? (
              <div className="p-2 rounded-lg bg-red-50 border border-red-100 flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-red-700 truncate">
                  {recState.error}
                </span>
                <button
                  type="button"
                  onClick={() => void fetchRecommendationsForProduct(prod.id, true, prod.tenant_id)}
                  className="text-[10px] font-bold text-red-700 underline shrink-0 cursor-pointer"
                >
                  Tentar novamente
                </button>
              </div>
            ) : (
              <>
                {/* Bloco 0: Outros tamanhos / variações da mesma linha */}
                {(recState?.variations || []).length > 0 && (
                  <div className="space-y-1.5 pb-1.5 border-b border-gray-100 min-w-0">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[10px] font-extrabold uppercase tracking-wide text-indigo-800 flex items-center gap-1 truncate">
                        <Layers className="w-3 h-3 shrink-0 text-indigo-600" />
                        Outros tamanhos / variações
                      </span>
                      <span className="text-[9.5px] font-bold text-gray-400 shrink-0">
                        {(recState?.variations || []).length}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {(recState?.variations || []).map((v) =>
                        renderRecommendationSubCard(v, 'variation')
                      )}
                    </div>
                  </div>
                )}

                {/* Bloco 1: Equivalentes em estoque */}
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10px] font-extrabold uppercase tracking-wide text-emerald-800 flex items-center gap-1 truncate">
                      <ArrowLeftRight className="w-3 h-3 shrink-0 text-emerald-600" />
                      Equivalentes em estoque
                    </span>
                    <span className="text-[9.5px] font-bold text-gray-400 shrink-0">
                      {(recState?.equivalents || []).length}
                    </span>
                  </div>

                  {(recState?.equivalents || []).length === 0 ? (
                    <p className="text-[10.5px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5">
                      Nenhum equivalente em estoque
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {(recState?.equivalents || []).map((eq) =>
                        renderRecommendationSubCard(eq, 'equivalent')
                      )}
                    </div>
                  )}
                </div>

                {/* Bloco 2: Sugestões p/ aumentar ticket */}
                {(recState?.suggestions || []).length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-gray-100 min-w-0">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[10px] font-extrabold uppercase tracking-wide text-amber-800 flex items-center gap-1 truncate">
                        <Sparkles className="w-3 h-3 shrink-0 text-amber-600" />
                        Sugestões p/ aumentar ticket
                      </span>
                      <span className="text-[9.5px] font-bold text-gray-400 shrink-0">
                        {(recState?.suggestions || []).length}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {(recState?.suggestions || []).map((sug) =>
                        renderRecommendationSubCard(sug, 'suggestion')
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  const hasAnyResults = products.length > 0 || outOfStockProducts.length > 0;

  return (
    <div ref={rootRef} className="flex flex-col gap-3 min-w-0">
      {/* Barra de Busca e Filtros */}
      <div className="space-y-2 sticky top-0 bg-white pt-0.5 pb-2 border-b border-gray-100 z-10">
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const trimmed = searchTerm.trim();
                if (!trimmed) return;
                const looksLikeCode = isLikelyScannedCode(trimmed);
                triggerImmediateSearch(trimmed, {
                  fromScan: looksLikeCode,
                  selectInput: true,
                  playBeep: looksLikeCode,
                });
              }
            }}
            placeholder="Nome, princípio ativo, EAN ou código..."
            title="Digite o nome/código ou use a câmera / leitor USB"
            className={`w-full pl-9 ${
              searchTerm ? 'pr-[76px]' : 'pr-12'
            } py-2.5 sm:py-2 min-h-[42px] sm:min-h-[38px] text-xs bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-colors`}
          />
          <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
            {searchTerm && (
              <button
                type="button"
                onClick={handleClearSearch}
                title="Limpar busca"
                aria-label="Limpar busca"
                className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-200/70 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsScannerOpen(true)}
              title="Ler código de barras com a câmera"
              aria-label="Ler código de barras com a câmera"
              className="w-[36px] h-[36px] sm:w-8 sm:h-8 rounded-lg flex items-center justify-center bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200/80 transition-colors cursor-pointer shrink-0"
            >
              <ScanBarcode className="w-4 h-4" />
            </button>
          </div>
        </div>

        {lastScannedCode ? (
          <div className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10.5px] font-bold flex items-center justify-between gap-2 animate-in fade-in duration-150">
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <ScanBarcode className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="truncate font-mono">Código lido: {lastScannedCode}</span>
            </span>
            <button
              type="button"
              onClick={() => setLastScannedCode(null)}
              aria-label="Dispensar aviso de código lido"
              className="text-emerald-600 hover:text-emerald-800 p-0.5 cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <div className="hidden md:flex items-center gap-1.5 text-[10px] text-gray-400 font-medium px-0.5">
            <ScanBarcode className="w-3 h-3 text-emerald-600 shrink-0" />
            <span>Câmera ou leitor USB pronto</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlyInStock((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer flex items-center gap-1 ${
                onlyInStock
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
              }`}
            >
              <Package className="w-3 h-3" />
              Em estoque
            </button>
            <button
              type="button"
              onClick={() => setOnlyPromotions((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer flex items-center gap-1 ${
                onlyPromotions
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
              }`}
            >
              <Tag className="w-3 h-3" />
              Promoções
            </button>
          </div>

          {totalCartUnits > 0 && (
            <button
              type="button"
              onClick={onGoToOrderTab}
              className="px-2.5 py-1 rounded-lg text-[11px] font-black bg-emerald-600 text-white hover:bg-emerald-700 transition-colors flex items-center gap-1 shadow-2xs cursor-pointer"
            >
              <ShoppingCart className="w-3 h-3" />
              Ver Pedido ({totalCartUnits})
            </button>
          )}
        </div>
      </div>

      {/* Marcador de topo para rolagem após bipagem */}
      <div ref={resultsTopRef} className="-mt-3 h-0" aria-hidden="true" />

      {/* Lista de Resultados */}
      {isLoading ? (
        <div className="space-y-2.5 py-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="p-3 rounded-xl border border-gray-100 bg-gray-50/70 animate-pulse space-y-2"
            >
              <div className="flex gap-2.5">
                <div className="w-12 h-12 rounded-lg bg-gray-200 shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 w-3/4 bg-gray-200 rounded" />
                  <div className="h-2.5 w-1/2 bg-gray-200 rounded" />
                  <div className="h-3.5 w-20 bg-gray-200 rounded" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : errorMsg ? (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-center space-y-1.5">
          <p className="text-xs font-bold text-red-700">{errorMsg}</p>
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="text-[11px] font-bold text-red-600 underline cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      ) : !hasAnyResults ? (
        <div className="text-center py-8 px-4 bg-gray-50 rounded-xl border border-gray-100 space-y-2">
          <Pill className="w-8 h-8 text-gray-300 mx-auto" />
          <p className="text-xs font-bold text-gray-600">
            Nenhum produto encontrado
          </p>
          <p className="text-[11px] text-gray-400">
            {debouncedQuery
              ? onlyInStock || onlyPromotions
                ? `Sem resultados para "${debouncedQuery}" com os filtros ativos (${[
                    onlyInStock ? 'Em estoque' : null,
                    onlyPromotions ? 'Promoções' : null,
                  ]
                    .filter(Boolean)
                    .join(' + ')}).`
                : `Sem resultados para "${debouncedQuery}". Tente outro nome, princípio ativo ou código.`
              : onlyPromotions
                ? 'Nenhuma promoção ativa encontrada no momento.'
                : 'Ajuste os filtros ou digite o nome de um item.'}
          </p>
          {debouncedQuery && (onlyInStock || onlyPromotions) && (
            <button
              type="button"
              onClick={() => {
                pendingScanHighlightQueryRef.current = debouncedQuery;
                setOnlyInStock(false);
                setOnlyPromotions(false);
              }}
              className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors shadow-2xs cursor-pointer"
            >
              Buscar sem filtros
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2.5 pb-2 min-w-0">
          {products.map((prod) => renderProductCard(prod))}

          {outOfStockProducts.length > 0 && (
            <div className="space-y-2 pt-1 min-w-0">
              <div className="px-2.5 py-1.5 rounded-lg bg-red-50/80 border border-red-200/80 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                <span className="text-[10.5px] font-extrabold text-red-800 leading-tight">
                  Sem estoque na loja — veja equivalentes disponíveis
                </span>
              </div>
              {outOfStockProducts.map((prod) => renderProductCard(prod))}
            </div>
          )}
        </div>
      )}

      {isScannerOpen && (
        <ProductScanner
          initialMode="camera"
          title="Ler Código de Barras"
          description="Aponte a câmera para o código do produto ou alterne para o leitor USB."
          onScan={handleCameraScan}
          onClose={() => setIsScannerOpen(false)}
        />
      )}
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  Pill,
  Camera,
  MessageSquare,
  Plus,
  Minus,
  ShoppingCart,
  AlertTriangle,
  Loader2,
  X,
  Tag,
  Package,
} from 'lucide-react';

export interface ChatCatalogProduct {
  id: string;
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
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sendingKey, setSendingKey] = useState<string | null>(null);

  const reqCounterRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchTerm.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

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
        const headers = await getAuthHeaders();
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
          return;
        }

        setProducts(Array.isArray(json.items) ? json.items : []);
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
  }, [tenantId, debouncedQuery, onlyInStock, onlyPromotions]);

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

  return (
    <div className="flex flex-col gap-3">
      {/* Barra de Busca e Filtros */}
      <div className="space-y-2 sticky top-0 bg-white pt-0.5 pb-2 border-b border-gray-100 z-10">
        <div className="relative">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Nome, princípio ativo, EAN ou código..."
            className="w-full pl-9 pr-8 py-2 text-xs bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-colors"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              title="Limpar busca"
              className="absolute right-2.5 top-2 text-gray-400 hover:text-gray-600 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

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
            onClick={() => setDebouncedQuery((q) => q)}
            className="text-[11px] font-bold text-red-600 underline cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      ) : products.length === 0 ? (
        <div className="text-center py-8 px-4 bg-gray-50 rounded-xl border border-gray-100 space-y-1.5">
          <Pill className="w-8 h-8 text-gray-300 mx-auto" />
          <p className="text-xs font-bold text-gray-600">
            Nenhum produto encontrado
          </p>
          <p className="text-[11px] text-gray-400">
            {debouncedQuery
              ? `Sem resultados para "${debouncedQuery}". Tente outro nome, princípio ativo ou código.`
              : onlyPromotions
                ? 'Nenhuma promoção ativa encontrada no momento.'
                : 'Ajuste os filtros ou digite o nome de um item.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 pb-2">
          {products.map((prod) => {
            const cartEntry = cartItems.find((ci) => ci.product.id === prod.id);
            const qtyInCart = cartEntry?.quantity || 0;
            const hasImage = Boolean(prod.image && prod.image.trim().length > 0);
            const isSendingPhoto = sendingKey === `${prod.id}:photo`;
            const isSendingText = sendingKey === `${prod.id}:text`;
            const isBusy = Boolean(sendingKey);
            const stockClass =
              prod.stock <= 0
                ? 'bg-red-50 text-red-700 border-red-200'
                : prod.stock <= 5
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200';

            return (
              <div
                key={prod.id}
                className="p-2.5 rounded-xl border border-gray-200 bg-white hover:border-emerald-300 transition-all shadow-2xs space-y-2"
              >
                <div className="flex gap-2.5 items-start">
                  {/* Thumbnail clicável para Zoom */}
                  {hasImage ? (
                    <button
                      type="button"
                      onClick={() => onImagePreview(prod.image!)}
                      title="Ampliar foto do produto"
                      className="w-14 h-14 rounded-lg border border-gray-100 bg-gray-50 shrink-0 overflow-hidden flex items-center justify-center hover:ring-2 hover:ring-emerald-400 transition-all cursor-zoom-in"
                    >
                      <img
                        src={prod.image}
                        alt={prod.name}
                        loading="lazy"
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
                    <h4 className="text-xs font-extrabold text-gray-900 leading-snug line-clamp-2">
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
                      {prod.compare_at_price && prod.compare_at_price > prod.effective_price ? (
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-[10px] text-gray-400 line-through">
                            R$ {formatBRL(prod.compare_at_price)}
                          </span>
                          <span className="text-sm font-black text-emerald-700">
                            R$ {formatBRL(prod.effective_price)}
                          </span>
                        </div>
                      ) : (
                        <span className="text-sm font-black text-emerald-700">
                          R$ {formatBRL(prod.effective_price)}
                        </span>
                      )}

                      {prod.promo_badge && (
                        <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                          {prod.promo_badge}
                        </span>
                      )}

                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${stockClass}`}
                      >
                        {prod.stock <= 0 ? 'Sem estoque' : `Est: ${prod.stock}`}
                      </span>

                      {prod.requires_prescription && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-0.5">
                          <AlertTriangle className="w-2.5 h-2.5" /> Exige Receita
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Ações rápidas */}
                <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-gray-100">
                  <button
                    type="button"
                    disabled={!conversationId || isBusy}
                    onClick={() => handleSendAction(prod, 'photo')}
                    title={
                      hasImage
                        ? 'Enviar foto do produto com preço e detalhes no WhatsApp'
                        : 'Enviar ficha com preço no WhatsApp (sem foto cadastrada)'
                    }
                    className="px-1.5 py-1.5 rounded-lg text-[10px] font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 disabled:opacity-50 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    {isSendingPhoto ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Enviando</span>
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
                    className="px-1.5 py-1.5 rounded-lg text-[10px] font-bold bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 disabled:opacity-50 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    {isSendingText ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Enviando</span>
                      </>
                    ) : (
                      <>
                        <MessageSquare className="w-3 h-3 shrink-0" />
                        <span className="truncate">Só Preço</span>
                      </>
                    )}
                  </button>

                  {qtyInCart > 0 ? (
                    <div className="flex items-center justify-between bg-emerald-50 border border-emerald-300 rounded-lg px-1 py-0.5">
                      <button
                        type="button"
                        onClick={() => onUpdateCartQty(prod.id, -1)}
                        className="p-1 text-emerald-700 hover:bg-emerald-100 rounded cursor-pointer"
                        title="Remover 1"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="text-[11px] font-black text-emerald-800">
                        {qtyInCart}
                      </span>
                      <button
                        type="button"
                        disabled={qtyInCart >= prod.stock}
                        onClick={() => onUpdateCartQty(prod.id, 1)}
                        className="p-1 text-emerald-700 hover:bg-emerald-100 rounded disabled:opacity-40 cursor-pointer"
                        title="Adicionar 1"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={prod.stock <= 0}
                      onClick={() => onAddToCart(prod)}
                      className="px-1.5 py-1.5 rounded-lg text-[10px] font-black bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40 disabled:bg-gray-300 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3 h-3 shrink-0" />
                      <span className="truncate">Pedido</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

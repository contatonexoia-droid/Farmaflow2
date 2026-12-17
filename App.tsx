import { UpsellCard } from "./components/UpsellCard";
import useSWR from "swr";
import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  Suspense,
  lazy,
} from "react";
import {


  ViewMode,
  Product,
  Order,
  OrderCompletionReceipt,
  CartItem,
  CustomerInfo,
  PharmacyConfig,
  AuthSession,
  calculateItemTotal,
  calculateItemPromotionDetails,
  OrderStatus,
  isControlledProduct,
  PromotionRule,
  CouponRule,
  isPromotionActive,
  checkProductMatchesRule,
  getVariableCombosForProduct,
  VariableComboRequirement,
  getProductVolumePromotionInfo,
  isValidStoreProduct,
  hasValidProductImage,
} from "./types";

import { Navbar } from "./components/Navbar";
import { TenantSelector } from "./components/TenantSelector";

import { Storefront } from "./components/Storefront";

import { PWAInstallPrompt } from "./components/PWAInstallPrompt";
import { PushOptInPrompt } from "./components/PushOptInPrompt";
import { silentSyncPushSubscription } from "./lib/webPushClient";

import { OrderAlert } from "./components/OrderAlert";
import {
  playTenantOrderAlert,
  initAudioUnlockListeners,
  unlockAudio,
  isAudioUnlocked,
  isAudioMuted,
  setAudioMuted,
  subscribeAudioState,
} from "./utils/orderAlertAudio";



import {
  getTenants,
  getTenantByHostname,
  resolvePublicTenant,
  getProductsByTenant,
  saveProductsByTenant,
  clearProductsCache,
  getOrdersByTenant,
  saveOrderByTenant,
  deleteOrder,
  deleteProduct,
  deleteProducts,
  deleteTenant,
  saveOrdersByTenant,
  saveTenant,
  mapDbProductToApp,
  mapDbOrderToApp,
  logSearch,
  getPromotionsByTenant,
  getCouponsByTenant,
} from "./services/storage";

import { supabase } from "./services/supabase";
import {
  DEFAULT_PEC_LOYALTY_NAME,
  formatCpf,
  isValidCpf,
  sanitizeCpf,
} from "./utils/cpf";
import {
  getStoreUrl,
  getStoreSlug,
  getStoreBasePath,
  getProductFriendlyPath,
  findProductBySlugOrId,
  extractProductLookupToken,
  getProductShareUrl,
  getCanonicalStoreUrl,
  getCanonicalProductUrl,
  hasSearchOrFilterQueryParams,
  CANONICAL_PUBLIC_ORIGIN,
  notifySeoUrlChange,
} from "./lib/store";
import {
  captureAndPersistOrderOrigin,
  getStoredOrderOrigin,
  appendOriginParam,
} from "./lib/orderOrigin";
// Added Calendar to lucide-react imports to fix missing component error

// Captura imediata de parâmetros de Deep Link e Origem antes que qualquer roteador altere o histórico
if (typeof window !== "undefined") {
  try {
    captureAndPersistOrderOrigin();
    const p = new URLSearchParams(window.location.search);
    let prod = p.get("produto") || p.get("prod") || p.get("product") || p.get("oferta") || p.get("p_id") || p.get("item");
    const pathMatch = window.location.pathname.match(/\/produto\/([^\/?#]+)/i);
    if (!prod && pathMatch && pathMatch[1]) {
      prod = decodeURIComponent(pathMatch[1]);
    }
    const search = p.get("busca") || p.get("q") || p.get("search") || p.get("termo");
    const repeatOrder = p.get("repetir");
    if (prod) {
      sessionStorage.setItem("ff_deeplink_produto", prod.trim());
    }
    if (search) {
      sessionStorage.setItem("ff_deeplink_busca", search.trim());
    }
    if (repeatOrder) {
      sessionStorage.setItem("ff_repeat_order", repeatOrder.trim());
    }
  } catch {}
}

import {

  X,
  Package,
  ShoppingBag,
  ShoppingCart,
  Store,
  ArrowLeft,
  Loader2,
  Key,
  Factory,
  Pill,
  Ban,
  AlertCircle,
  AlertTriangle,
  ClipboardList,
  ShieldAlert,
  Maximize2,
  Plus,
  Sparkles,
  ChevronRight,
  Info,
  CheckCircle2,
  FlaskConical,
  Layers,
  TrendingDown,
  BookOpen,
  History,
  Calendar,
  Percent,
  Tag,
  Printer,
  Users, Inbox,
  TrendingUp,
  Settings,
  Laptop,
  MessageSquare,
  FileText,
  Lock, MessageSquareShare, Zap,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  Share2,
  Check,
  MapPin,
  Smartphone,
  RotateCcw,
  Truck,
  Bike,
  BarChart3
} from "lucide-react";


import { Toaster, toast } from "sonner";

const AdminPrescriptions = lazy(() =>
  import("./components/AdminPrescriptions").then((m) => ({
    default: m.AdminPrescriptions,
  })),
);

const AdminDesktopApp = lazy(() =>
  import("./components/AdminDesktopApp").then((m) => ({
    default: m.AdminDesktopApp,
  })),
);

const AdminDashboard = lazy(() =>
  import("./components/AdminDashboard").then((m) => ({
    default: m.AdminDashboard,
  })),
);
const AdminProductManager = lazy(() =>
  import("./components/AdminProductManager").then((m) => ({
    default: m.AdminProductManager,
  })),
);
const AdminOrderManager = lazy(() =>
  import("./components/AdminOrderManager").then((m) => ({
    default: m.AdminOrderManager,
  })),
);
const AdminSettings = lazy(() =>
  import("./components/AdminSettings").then((m) => ({
    default: m.AdminSettings,
  })),
);
const AdminAnalytics = lazy(() =>
  import("./components/AdminAnalytics").then((m) => ({
    default: m.AdminAnalytics,
  })),
);
const InboxManagement = lazy(() => import("./components/InboxManagement").then((m) => ({ default: m.InboxManagement })));
const ChatCentral = lazy(() =>
  import("./components/ChatCentral").then((m) => ({
    default: m.ChatCentral,
  })),
);
const ChatAnalyticsDashboard = lazy(() =>
  import("./components/ChatAnalyticsDashboard").then((m) => ({
    default: m.ChatAnalyticsDashboard,
  })),
);

const TeamManagement = lazy(() =>
  import("./components/TeamManagement").then((m) => ({
    default: m.TeamManagement,
  })),
);
const AdminManual = lazy(() =>
  import("./components/AdminManual").then((m) => ({ default: m.AdminManual })),
);
const AdminImportHistory = lazy(() =>
  import("./components/AdminImportHistory").then((m) => ({
    default: m.AdminImportHistory,
  })),
);
const AdminCouponManager = lazy(
  () => import("./components/AdminCouponManager"),
);
const AdminPromotionManager = lazy(
  () => import("./components/AdminPromotionManager"),
);
const AdminPriceTags = lazy(() =>
  import("./components/AdminPriceTags").then((m) => ({
    default: m.AdminPriceTags,
  })),
);
const AdminStoryGenerator = lazy(() =>
  import("./components/AdminStoryGenerator").then((m) => ({
    default: m.AdminStoryGenerator,
  })),
);
const AdminRepurchaseRadar = lazy(() =>
  import("./components/AdminRepurchaseRadar").then((m) => ({
    default: m.AdminRepurchaseRadar,
  })),
);
const SuperAdminManager = lazy(() =>
  import("./components/SuperAdminManager").then((m) => ({
    default: m.SuperAdminManager,
  })),
);
const DeliveryHubManager = lazy(() =>
  import("./components/DeliveryHubManager").then((m) => ({
    default: m.DeliveryHubManager,
  })),
);
const CourierMobilePanel = lazy(() =>
  import("./components/CourierMobilePanel").then((m) => ({
    default: m.CourierMobilePanel,
  })),
);
const Login = lazy(() =>
  import("./components/Login").then((m) => ({ default: m.Login })),
);
const Cart = lazy(() =>
  import("./components/Cart").then((m) => ({ default: m.Cart })),
);

const LoadingFallback = () => (
  <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50">
    <Loader2 size={48} className="text-emerald-500 animate-spin mb-4" />
    <p className="text-gray-500 font-bold uppercase tracking-widest text-xs">
      Carregando...
    </p>
  </div>
);

const GENERIC_PLACEHOLDER = "https://i.imgur.com/fLz8F3X.png";

const fixImageUrl = (url?: string, width: number = 400): string | null => {
  if (!url || url === "IGNORE" || url === "PENDENTE_CURADORIA") return null;
  if (url.startsWith("data:")) return url;
  if (url.includes("cdn-cosmos.bluesoft.com.br")) return url;

  // Se for uma URL de imagem relativa ou local, não passamos pelo proxy wsrv.nl para evitar falhas/timeouts
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return url;
  }

  return `https://wsrv.nl/?url=${encodeURIComponent(url)}&output=webp&q=80&w=${width}&we&default=${encodeURIComponent(GENERIC_PLACEHOLDER)}`;
};

const THERAPEUTIC_AFFINITY: Record<string, string[]> = {
  Antibiótico: ["Probiótico", "Vitamina", "Higiene", "Conveniência"],
  "Anti-inflamatório": ["Protetor Gástrico", "Analgésico", "Higiene", "Doces"],
  Antigripal: [
    "Vitamina C",
    "Descongestionante Nasal",
    "Antigripal",
    "Conveniência",
  ],
  Analgésico: ["Anti-inflamatório", "Vitamina", "Higiene", "Doces"],
  Dermocosmético: [
    "Protetor Solar",
    "Hidratante Facial",
    "Sabonete Líquido",
    "Cabelos",
  ],
  Infantil: [
    "Higiene Bebê",
    "Fraldas",
    "Pomada para Assadura",
    "Brinquedos",
    "Doces",
  ],
  Vitamina: ["Suplemento Alimentar", "Minerais", "Higiene"],
  Diabetes: [
    "Aparelho de Glicemia",
    "Tiras de Teste",
    "Adoçante",
    "Conveniência",
  ],
  Hipertensão: ["Aparelho de Pressão", "Suplemento Omg 3", "Higiene"],
  Geral: ["Higiene", "Perfumaria", "Doces", "Conveniência"],
};

const SuggestionCard = ({
  p,
  currentTenant,
  setSelectedProduct,
  setPreviewImage,
  handleAddToCart,
  promotions = [],
  activePromoIds = "",
}: any) => {
  const [isAdding, setIsAdding] = useState(false);

  // Configuração Dinâmica de Preço Relacionado a Promoções (Idêntico ao ProductCard)
  const hasDiscount = Boolean(
    (p.originalPrice && p.originalPrice > p.price) ||
    (p.promotionalPrice && p.promotionalPrice > 0 && p.promotionalPrice < (p.originalPrice || p.price))
  );
  const isKit = p.promotionType === "BUY_X_PAY_Y";
  const isDiscountOnQty = p.promotionType === "DISCOUNT_ON_QTY";

  const activePromo = useMemo(() => {
    const idSet = new Set(activePromoIds.split(",").filter(Boolean));
    return promotions.find((promo: any) => {
      if (!idSet.has(promo.id)) return false;

      if (promo.targetType === "PRODUCT" && promo.targetValue === p.id)
        return true;
      if (promo.targetType === "CATEGORY" && promo.targetValue === p.category)
        return true;
      if (
        promo.targetType === "MANUFACTURER" &&
        promo.targetValue === p.manufacturer
      )
        return true;
      if (
        promo.targetType === "SPECIFIC_SELECTION" &&
        promo.specificProductIds?.includes(p.id)
      )
        return true;
      return false;
    });
  }, [promotions, activePromoIds, p.id, p.category, p.manufacturer]);

  let currentPrice = (p.promotionalPrice && p.promotionalPrice > 0 && p.promotionalPrice < p.price)
    ? p.promotionalPrice
    : p.price;

  if (activePromo) {
    if (
      activePromo.type === "LIGHTNING_OFFER" &&
      activePromo.lightningDiscountPercentage
    ) {
      currentPrice =
        p.price * (1 - activePromo.lightningDiscountPercentage / 100);
    } else if (
      activePromo.type === "BUY_X_PAY_Y" &&
      activePromo.buyX &&
      activePromo.payY
    ) {
      currentPrice = (p.price * activePromo.payY) / activePromo.buyX;
    } else if (
      activePromo.type === "FIXED_COMBO" &&
      activePromo.buyX &&
      activePromo.payY
    ) {
      currentPrice = activePromo.payY / activePromo.buyX;
    } else if (
      activePromo.type === "PROGRESSIVE_DISCOUNT" &&
      activePromo.discountThresholds?.[0]
    ) {
      currentPrice =
        p.price *
        (1 - activePromo.discountThresholds[0].discountPercentage / 100);
    }
  } else if (isKit) {
    currentPrice = (p.price * (p.payY || 0)) / (p.buyX || 1);
  } else if (isDiscountOnQty) {
    currentPrice = p.price * (1 - (p.discountQtyPercentage || 0) / 100);
  }

  const showOriginalPrice = Boolean(hasDiscount || currentPrice < (p.originalPrice || p.price));
  const finalOriginalPrice = showOriginalPrice
    ? Math.max(p.originalPrice || 0, p.price)
    : p.price;

  const isCorruptedImageUrl = (u?: string | null) => {
    if (!u) return true;
    const l = String(u).toLowerCase();
    return (
      l.includes("flaticon") ||
      l.includes("4668502") ||
      l.includes("gavel") ||
      l.includes("hammer") ||
      l.includes("auction") ||
      l.includes("meli+") ||
      l.includes("meliplus") ||
      l.includes("meli-plus") ||
      l.includes("loyalty") ||
      l.includes("banner") ||
      l.includes("placeholder") ||
      l.includes("sem-foto") ||
      l.includes("no-image")
    );
  };

  let suggestionImage = !isCorruptedImageUrl(p.image) ? fixImageUrl(p.image) : null;
  const isGeneric =
    p.drugType?.trim().toLowerCase() === "genérico" ||
    p.drugType?.trim().toLowerCase() === "generico" ||
    /\b(generico|genérico|gen\.)\b/i.test(p.name || "");
  if (isGeneric) {
    const mfgKey = p.manufacturer
      ? Object.keys(currentTenant?.manufacturerLogos || {}).find(
          (k) =>
            k.trim().toLowerCase() === p.manufacturer?.trim().toLowerCase(),
        )
      : null;
    const isScrapedEanImage = Boolean(p.image && String(p.image).includes("/products/ean/"));
    if ((!suggestionImage || isScrapedEanImage) && mfgKey && currentTenant?.manufacturerLogos?.[mfgKey]) {
      suggestionImage = fixImageUrl(currentTenant.manufacturerLogos[mfgKey]);
    } else if (!suggestionImage || isScrapedEanImage) {
      suggestionImage = GENERIC_PLACEHOLDER;
    }
  }

  const onAdd = (e: React.MouseEvent) => {
    e.stopPropagation();

    // Fly to cart animation
    const button = e.currentTarget as HTMLButtonElement;
    const rect = button.getBoundingClientRect();

    const ghost = document.createElement("div");
    ghost.className =
      "fixed z-[9999] w-5 h-5 rounded-full shadow-lg pointer-events-none flex items-center justify-center";
    ghost.style.backgroundColor = currentTenant?.primaryColor || "#10b981";
    ghost.style.left = `${rect.left + rect.width / 2 - 10}px`;
    ghost.style.top = `${rect.top + rect.height / 2 - 10}px`;
    ghost.style.transition = "all 0.6s cubic-bezier(0.25, 1, 0.5, 1)";
    document.body.appendChild(ghost);

    // Trigger reflow
    void ghost.offsetWidth;

    // Find cart icon
    const cartIcon = document.getElementById("floating-cart-btn");
    if (cartIcon) {
      const cartRect = cartIcon.getBoundingClientRect();
      ghost.style.left = `${cartRect.left + cartRect.width / 2 - 10}px`;
      ghost.style.top = `${cartRect.top + cartRect.height / 2 - 10}px`;
      ghost.style.transform = "scale(0.2)";
      ghost.style.opacity = "0.5";

      // Trigger cart bounce
      setTimeout(() => {
        cartIcon.classList.remove("animate-bounce");
        void cartIcon.offsetWidth;
        cartIcon.classList.add("animate-bounce");
        setTimeout(() => cartIcon.classList.remove("animate-bounce"), 1000);
      }, 500);
    } else {
      ghost.style.transform = "translateY(-100px) scale(0)";
      ghost.style.opacity = "0";
    }

    setTimeout(() => {
      if (document.body.contains(ghost)) {
        document.body.removeChild(ghost);
      }
    }, 600);

    setIsAdding(true);
    handleAddToCart(p);

    setTimeout(() => {
      setIsAdding(false);
    }, 500);
  };

  return (
    <div
      onClick={() => {
        setSelectedProduct(p);
        setPreviewImage(suggestionImage || null);
        const modalContainer = document.getElementById("product-detail-scroll-container");
        if (modalContainer) {
          modalContainer.scrollTo({ top: 0, behavior: "smooth" });
        }
      }}
      className="bg-white border-2 border-gray-50 p-3 rounded-[2rem] hover:border-brand hover:shadow-xl transition-all cursor-pointer group flex flex-col w-[160px] md:w-[180px] shrink-0 snap-start relative"
    >
      {p.suggestionBadge && (
        <div className="absolute top-2 left-2 z-10">
          <span
            className={`px-2 py-0.5 rounded-lg text-[7px] font-black uppercase tracking-widest shadow-md ${
              p.suggestionBadge === "Mesma Fórmula"
                ? "bg-blue-600 text-white"
                : p.suggestionBadge === "Oferta do Dia"
                  ? "bg-red-600 text-white animate-pulse"
                  : p.suggestionBadge === "Melhor Preço"
                    ? "bg-green-600 text-white"
                    : p.suggestionBadge === "Mais Vendidos"
                      ? "bg-purple-600 text-white"
                      : p.suggestionBadge === "Mesma Marca"
                        ? "bg-teal-600 text-white"
                        : p.suggestionBadge === "Combinar"
                          ? "bg-pink-500 text-white"
                          : p.suggestionBadge === "Aproveite"
                            ? "bg-orange-500 text-white"
                            : p.suggestionBadge.includes("Tam.")
                              ? "bg-gray-900 text-white border border-gray-700 shadow-xl scale-110 origin-top-left"
                              : "bg-brand text-brand-contrast"
            }`}
          >
            {p.suggestionBadge}
          </span>
        </div>
      )}
      {p.promotionType === "BUY_X_PAY_Y" && (
        <div className="absolute top-2 right-2 z-10">
          <span className="px-2 py-0.5 rounded-lg text-[7px] font-black uppercase tracking-widest shadow-md bg-yellow-400 text-yellow-900 border border-yellow-500">
            Leve {p.buyX} Pague {p.payY}
          </span>
        </div>
      )}
      <div className="aspect-square bg-gray-50 rounded-2xl overflow-hidden mb-3 relative flex items-center justify-center p-2">
        {suggestionImage ? (
          <img
            src={suggestionImage}
            loading="lazy"
            className={`max-w-full max-h-full object-contain transition-transform ${p.stock <= 0 ? "opacity-50 grayscale" : "group-hover:scale-110"}`}
            alt={p.name}
            referrerPolicy="no-referrer"
          />
        ) : (
          <Package size={24} className="text-gray-200" />
        )}
        {p.stock > 0 ? (
          <div className="absolute inset-0 bg-black/5 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <div className="bg-white p-2 rounded-full shadow-lg">
              <Plus className="text-brand" size={16} strokeWidth={3} />
            </div>
          </div>
        ) : (
          <div className="absolute inset-x-0 bottom-0 py-1 bg-red-600/90 text-white text-[8px] font-black text-center uppercase tracking-widest">
            Indisponível
          </div>
        )}
      </div>
      <h4 className="text-[11px] font-black text-gray-900 line-clamp-2 mb-2 flex-1 leading-tight">
        {p.name}
      </h4>
      <div className="flex items-center justify-between mt-auto">
        <div className="flex flex-col">
          {showOriginalPrice && (
            <span className="text-[10px] font-bold text-gray-400 line-through leading-none mb-0.5">
              R$ {finalOriginalPrice.toFixed(2)}
            </span>
          )}
          <p className="text-[13px] font-black text-emerald-600 leading-none">
            R$ {currentPrice.toFixed(2)}
          </p>
        </div>
        <button
          onClick={onAdd}
          disabled={isAdding || p.stock <= 0}
          className={`p-1.5 text-white rounded-lg transition-colors shadow-sm ${isAdding ? "bg-emerald-500 scale-95" : p.stock <= 0 ? "bg-gray-300 opacity-50 cursor-not-allowed" : "bg-gray-900 hover:bg-emerald-600"}`}
        >
          {isAdding ? (
            <CheckCircle2
              size={14}
              strokeWidth={4}
              className="animate-in zoom-in duration-200"
            />
          ) : (
            <Plus size={14} strokeWidth={4} />
          )}
        </button>
      </div>
    </div>
  );
};

const CHAT_ONLY_ROLES = [
  "chat_agent",
  "chat_only",
  "atendente_chat",
  "atendente de chat",
];

function isChatOnlyRole(role?: string | null): boolean {
  return CHAT_ONLY_ROLES.includes(String(role || "").toLowerCase().trim());
}

function isDeliveryManagerRole(role?: string | null): boolean {
  return String(role || "").toLowerCase().trim() === "delivery_manager";
}

function isCourierRole(role?: string | null): boolean {
  return String(role || "").toLowerCase().trim() === "courier";
}

const App: React.FC = () => {
  const [session, setSession] = useState<AuthSession>(() => {
    const saved = localStorage.getItem("ff_session");
    let parsed = saved ? JSON.parse(saved) : { type: "GUEST" };
    if ((parsed.type === "SUPER_ADMIN" || parsed.type === "PHARMACY_ADMIN") && (!parsed.access_token || !parsed.refresh_token)) {
        parsed = { type: "GUEST" };
        localStorage.removeItem("ff_session");
    }
    return parsed;
  });

  useEffect(() => {
    if (session.type === "GUEST") return;

    // Use getSession to rely on Supabase's native storage and auto-refresh,
    // avoiding race conditions with manual setSession.
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        // If it's a network error, do not log the user out.
        if (error.message && (error.message.includes('fetch') || error.message.includes('network'))) {
          console.warn("Network error during auth check. Keeping current session state.");
          return;
        }
        console.warn("Supabase session error. Logging out.", error);
        setSession({ type: "GUEST" });
        localStorage.removeItem("ff_session");
      } else if (!data.session) {
        // Se realmente não há sessão no Supabase, loga fora
        console.warn("Supabase session missing. Logging out.");
        setSession({ type: "GUEST" });
        localStorage.removeItem("ff_session");
      } else {
        // Sync just in case
        setSession(prev => {
          if (prev.type === "GUEST") return prev;
          const updated = { ...prev, access_token: data.session.access_token, refresh_token: data.session.refresh_token };
          localStorage.setItem("ff_session", JSON.stringify(updated));
          return updated;
        });
      }
    });
  }, []);

  const [view, setView] = useState<ViewMode>(() => {
    if (typeof window !== "undefined") {
      const p = (window.location.pathname || "").toLowerCase();
      const isPublicCatalogUrl =
        (p.startsWith("/loja/") || p.startsWith("/produto/")) &&
        !/\/(admin|painel|super-admin|dashboard|login|auth|cadastro|checkout|cart|carrinho|meus-pedidos|conta)(\/|$)/i.test(p);
      if (isPublicCatalogUrl) {
        return ViewMode.CATALOG;
      }
    }
    const savedView = localStorage.getItem("ff_view");
    // Nunca inicialize no carrinho se a página foi recarregada na raiz,
    // para evitar que o usuário fique preso no carrinho ao abrir o app
    if (savedView === ViewMode.CART) {
      localStorage.setItem("ff_view", ViewMode.CATALOG);
      return ViewMode.CATALOG;
    }
    return (savedView as ViewMode) || ViewMode.CATALOG;
  });

  const [adminTab, setAdminTab] = useState<
    | "dashboard"
    | "orders"
    | "prescriptions"
    | "products"
    | "promotions"
    | "coupons"
    | "price-tags"
    | "stories"
    | "repurchase"
    | "settings"
    | "manual"
    | "history"
    | "team"
    | "analytics"
    | "desktop"
    | "chat"
    | "chat-analytics"
    | "inboxes"
    | "delivery-hub"
    | "delivery-reconciliation"
    | "courier-panel"
  >(() => {
    try {
      const savedSessionRaw = localStorage.getItem("ff_session");
      const savedSession = savedSessionRaw ? JSON.parse(savedSessionRaw) : null;
      if (savedSession?.type === "PHARMACY_ADMIN" && isChatOnlyRole(savedSession?.role)) {
        localStorage.setItem("ff_admin_tab", "chat");
        return "chat";
      }
      if (savedSession?.type === "PHARMACY_ADMIN" && isDeliveryManagerRole(savedSession?.role)) {
        const savedTab = localStorage.getItem("ff_admin_tab");
        if (savedTab === "delivery-reconciliation") return "delivery-reconciliation";
        localStorage.setItem("ff_admin_tab", "delivery-hub");
        return "delivery-hub";
      }
      if (savedSession?.type === "PHARMACY_ADMIN" && isCourierRole(savedSession?.role)) {
        localStorage.setItem("ff_admin_tab", "courier-panel");
        return "courier-panel";
      }
    } catch (_) {}
    return (localStorage.getItem("ff_admin_tab") as any) || "dashboard";
  });

  const isChatOnlyUser = useMemo(() => {
    return session?.type === "PHARMACY_ADMIN" && isChatOnlyRole(session?.role);
  }, [session?.type, session?.role]);

  const isDeliveryManagerUser = useMemo(() => {
    return session?.type === "PHARMACY_ADMIN" && isDeliveryManagerRole(session?.role);
  }, [session?.type, session?.role]);

  const isCourierUser = useMemo(() => {
    return session?.type === "PHARMACY_ADMIN" && isCourierRole(session?.role);
  }, [session?.type, session?.role]);

  const [repeatOrderBanner, setRepeatOrderBanner] = useState<{
    addedCount: number;
    unavailableItems: string[];
  } | null>(null);
  const [pushOptInContext, setPushOptInContext] = useState<
    "cart" | "order_complete" | null
  >(null);

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("ff_sidebar_collapsed") === "true";
  });
  const [isLoading, setIsLoading] = useState(true);

  const clearLocalTenantCache = useCallback(
    (identifier?: string | null, tenantId?: string | null) => {
      try {
        localStorage.removeItem("ff_tenant");
        sessionStorage.removeItem("farmaflow_current_slug");
        if (localStorage.getItem("ff_view") === ViewMode.CATALOG) {
          localStorage.removeItem("ff_view");
        }
        const needles = [identifier, tenantId]
          .map((v) =>
            String(v || "")
              .trim()
              .toLowerCase(),
          )
          .filter((v) => v.length >= 3);
        if (needles.length > 0) {
          for (const store of [localStorage, sessionStorage]) {
            const keysToRemove: string[] = [];
            for (let i = 0; i < store.length; i++) {
              const k = store.key(i);
              if (!k || k === "ff_session") continue;
              const kl = k.toLowerCase();
              if (needles.some((n) => kl.includes(n))) {
                keysToRemove.push(k);
              }
            }
            for (const k of keysToRemove) {
              store.removeItem(k);
            }
          }
        }
      } catch (_) {}
    },
    [],
  );

  const [storeNotFound, setStoreNotFound] = useState(false);

  const [currentTenant, setCurrentTenant] = useState<PharmacyConfig | null>(
    () => {
      try {
        const hostname = window.location.hostname.toLowerCase();
        const path = window.location.pathname;
        const params = new URLSearchParams(window.location.search);
        const isMain =
          hostname === "farmaflow.online" ||
          hostname === "www.farmaflow.online" ||
          hostname === "nexoia.online" ||
          hostname === "farmaflow.nexoia.online" ||
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname.includes("run.app");
        const isPublicStoreUrl =
          !isMain ||
          path.startsWith("/loja/") ||
          Boolean(
            params.get("store") ||
              params.get("loja") ||
              params.get("p") ||
              params.get("tenant"),
          );
        // Nunca renderizar vitrine pública a partir de localStorage sem validação no servidor
        if (isPublicStoreUrl) return null;
        const saved = localStorage.getItem("ff_tenant");
        return saved ? JSON.parse(saved) : null;
      } catch (_) {
        return null;
      }
    },
  );

  const [networkTenants, setNetworkTenants] = useState<PharmacyConfig[]>([]);
  const [isSwitchingTenant, setIsSwitchingTenant] = useState(false);
  const [pendingChatDeepLink, setPendingChatDeepLink] = useState<{
    conversationId: string;
    storeId?: string;
    customerPhone?: string;
    requestedAt: number;
  } | null>(null);

  // Determina se a sessão atual possui privilégios de gestão da Matriz / Rede de forma persistente
  const isMatrixAdmin = useMemo(() => {
    if (!session || session.type === "GUEST") return false;
    if (session.type === "SUPER_ADMIN") return true;

    const role = (session.role || "").toLowerCase().trim();
    
    // Operadores, balconistas, atendentes e colaboradores de filial NUNCA possuem acesso de administrador de matriz/rede
    const isRestrictedRole = [
      "operador", 
      "balconista", 
      "atendente", 
      "chat_agent",
      "chat_only",
      "atendente_chat",
      "atendente de chat",
      "farmaceutico", 
      "caixa", 
      "vendedor", 
      "entregador",
      "delivery_manager",
      "courier",
      "gerente"
    ].includes(role);
    if (isRestrictedRole) return false;

    // Perfis explicitamente de Administrador Master / Rede
    if (role === "matriz" || role === "admin_matriz" || role === "network_admin" || role === "master" || role === "super_admin") return true;

    // Se o usuário possui flag de isMatrixUser com cargo de dono/admin master
    if (session.isMatrixUser === true && (role === "admin" || role === "owner" || !role)) return true;

    // Se a loja de login é a Matriz da rede e o usuário é Administrador/Proprietário Master
    const isLoginStoreMaster = session.originalTenantId && session.originalTenantId === currentTenant?.id && currentTenant?.isNetworkMaster;
    if (isLoginStoreMaster && (role === "owner" || role === "admin" || !role)) {
      return true;
    }

    return false;
  }, [session, currentTenant?.id, currentTenant?.isNetworkMaster, currentTenant?.networkId]);

  // Carrega lista de filiais / rede estritamente se o usuário for Administrador da Matriz ou SuperAdmin
  useEffect(() => {
    if (!currentTenant) return;

    // Se for guest ou operador de filial com unidade fixa
    if (!session || session.type === "GUEST" || (!isMatrixAdmin && session.type !== "SUPER_ADMIN")) {
      setNetworkTenants([currentTenant]);
      return;
    }

    const loadNetworkTenants = async () => {
      try {
        const allStores = await getTenants();
        if (allStores && allStores.length > 0) {
          // Identifica o ID da Matriz da rede atual:
          // Quando SUPER_ADMIN acessa uma loja específica, o escopo vem EXCLUSIVAMENTE da loja atualmente selecionada (nunca herda rede anterior da sessão).
          const isSuperAdmin = session.type === "SUPER_ADMIN";
          const sessionStore = isSuperAdmin
            ? undefined
            : allStores.find(s => s.id === session?.tenantId || s.id === session?.originalTenantId);
          const isSessionStoreMaster = Boolean(sessionStore?.isNetworkMaster);

          const masterNetworkId = isSuperAdmin
            ? ((currentTenant.networkId && currentTenant.networkId.trim() !== "")
                ? currentTenant.networkId.trim()
                : (currentTenant.isNetworkMaster ? currentTenant.id : null))
            : ((session?.masterTenantId && session.masterTenantId.trim() !== "") ? session.masterTenantId.trim() :
              (currentTenant.networkId && currentTenant.networkId.trim() !== "") ? currentTenant.networkId.trim() :
              (currentTenant.isNetworkMaster ? currentTenant.id :
              (isSessionStoreMaster ? sessionStore?.id : (sessionStore?.networkId || null))));

          if (masterNetworkId) {
            // Pertence a ESTA rede se:
            // 1. É a Matriz desta rede (s.id === masterNetworkId)
            // 2. É uma Filial vinculada a esta rede (s.networkId === masterNetworkId)
            const related = allStores.filter((s) => {
              const isMatrizOfThisNetwork = s.id === masterNetworkId;
              const isFilialOfThisNetwork = Boolean(s.networkId && s.networkId.trim() === masterNetworkId);
              return isMatrizOfThisNetwork || isFilialOfThisNetwork;
            });

            if (related.length > 0) {
              setNetworkTenants(related);
              // Garante que o status de matriz/rede persista na sessão apenas para usuários reais da matriz (nunca sobrescreve sessão do SUPER_ADMIN)
              if (!isSuperAdmin && isMatrixAdmin && (!session.masterTenantId || !session.isMatrixUser)) {
                setSession(prev => {
                  if (!prev || prev.type === "GUEST" || prev.type === "SUPER_ADMIN") return prev;
                  const updated: AuthSession = {
                    ...prev,
                    isMatrixUser: true,
                    masterTenantId: masterNetworkId,
                    originalTenantId: prev.originalTenantId || prev.tenantId || masterNetworkId
                  };
                  localStorage.setItem("ff_session", JSON.stringify(updated));
                  return updated;
                });
              }
            } else {
              setNetworkTenants([currentTenant]);
            }
          } else {
            // Loja independente sem rede
            setNetworkTenants([currentTenant]);
          }
        }
      } catch (e) {
        console.warn("Failed to load network tenants:", e);
      }
    };
    loadNetworkTenants();
  }, [
    currentTenant?.id, 
    currentTenant?.isNetworkMaster, 
    currentTenant?.networkId, 
    isMatrixAdmin, 
    session?.type, 
    session?.masterTenantId, 
    session?.isMatrixUser, 
    session?.tenantId,
    session?.originalTenantId
  ]);

  const [products, setProducts] = useState<Product[]>([]);
  const [matrizProducts, setMatrizProducts] = useState<Product[]>([]);
  const [promotions, setPromotions] = useState<PromotionRule[]>([]);
  const [coupons, setCoupons] = useState<CouponRule[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [recentAlerts, setRecentAlerts] = useState<any[]>([]);
  const [unacknowledgedOrders, setUnacknowledgedOrders] = useState<Order[]>([]);
  const notifiedOrderIdsRef = useRef<Set<string>>(new Set());
  const knownOrderIdsRef = useRef<Set<string>>(new Set());
  const initialOrdersLoadedRef = useRef<boolean>(false);
  const monitoredTenantIdRef = useRef<string | null>(currentTenant?.id || null);
  const tenantSoundConfigRef = useRef<{ soundType: string; volume: number }>({
    soundType: currentTenant?.notificationSound || "classic",
    volume: currentTenant?.notificationVolume ?? 0.5,
  });
  const [audioBlocked, setAudioBlocked] = useState<boolean>(
    () => !isAudioUnlocked() && !isAudioMuted(),
  );

  useEffect(() => {
    tenantSoundConfigRef.current = {
      soundType: currentTenant?.notificationSound || "classic",
      volume: currentTenant?.notificationVolume ?? 0.5,
    };
  }, [currentTenant?.notificationSound, currentTenant?.notificationVolume]);

  const isOrderMonitorActive =
    view === ViewMode.ADMIN_PHARMACY &&
    Boolean(currentTenant?.id) &&
    !isCourierUser &&
    !isDeliveryManagerUser;

  const resetOrderMonitorState = useCallback((nextTenantId: string | null) => {
    monitoredTenantIdRef.current = nextTenantId;
    knownOrderIdsRef.current = new Set();
    notifiedOrderIdsRef.current = new Set();
    initialOrdersLoadedRef.current = false;
    setUnacknowledgedOrders([]);
  }, []);

  useEffect(() => {
    const nextId = currentTenant?.id || null;
    if (monitoredTenantIdRef.current !== nextId) {
      resetOrderMonitorState(nextId);
    }
  }, [currentTenant?.id, resetOrderMonitorState]);

  const applyFetchedOrders = useCallback(
    (
      tenantId: string,
      fetchedOrders: Order[] | null | undefined,
      options?: { mergeOnly?: boolean },
    ) => {
      if (!tenantId || !Array.isArray(fetchedOrders)) return;

      if (monitoredTenantIdRef.current !== tenantId) {
        monitoredTenantIdRef.current = tenantId;
        knownOrderIdsRef.current = new Set();
        notifiedOrderIdsRef.current = new Set();
        initialOrdersLoadedRef.current = false;
      }

      if (!initialOrdersLoadedRef.current) {
        fetchedOrders.forEach((o) => {
          if (o?.id) knownOrderIdsRef.current.add(o.id);
        });
        initialOrdersLoadedRef.current = true;
        console.log(
          `[OrderAlert] Carga inicial de pedidos para ${tenantId}: ${fetchedOrders.length} itens.`,
        );
      }

      if (options?.mergeOnly) {
        setOrders((prev) => {
          const map = new Map<string, Order>();
          fetchedOrders.forEach((o) => {
            if (o?.id) map.set(o.id, o);
          });
          prev.forEach((o) => {
            if (o?.id && !map.has(o.id)) {
              map.set(o.id, o);
            }
          });
          return Array.from(map.values()).sort(
            (a, b) =>
              new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime(),
          );
        });
      } else {
        setOrders(fetchedOrders);
      }
    },
    [],
  );

  const isInitialOrRecentOrder = useCallback((order: Order): boolean => {
    if (!order || !order.id) return false;
    const status = String(order.status || "").toLowerCase().trim();
    if (status === "cancelled" || status === "cancelado" || status === "canceled") {
      return false;
    }
    const initialStatuses = new Set(["pending", "novo", "new", "pending_erp"]);
    const createdMs = order.date ? new Date(order.date).getTime() : NaN;
    const now = Date.now();
    const fifteenMinutesMs = 15 * 60 * 1000;
    const twentyFourHoursMs = 24 * 60 * 60 * 1000;

    if (!Number.isNaN(createdMs) && now - createdMs <= fifteenMinutesMs) {
      return true;
    }
    if (initialStatuses.has(status)) {
      if (Number.isNaN(createdMs)) return true;
      return now - createdMs <= twentyFourHoursMs;
    }
    return false;
  }, []);

  const triggerNewOrderAlert = useCallback(
    (order: Order, source: "Realtime" | "Polling/State") => {
      if (!isOrderMonitorActive || !currentTenant?.id) return;
      if (!order || !order.id) return;
      if (order.tenantId && order.tenantId !== currentTenant.id) return;

      knownOrderIdsRef.current.add(order.id);
      if (notifiedOrderIdsRef.current.has(order.id)) {
        return;
      }
      notifiedOrderIdsRef.current.add(order.id);

      console.log(
        `[OrderAlert] Novo pedido detectado via ${source}:`,
        order.id,
        { status: order.status, total: order.total },
      );

      setUnacknowledgedOrders((prev) => {
        if (prev.some((o) => o.id === order.id)) return prev;
        return [...prev, order];
      });

      toast("🚨 Novo Pedido Recebido!", {
        description: `Cliente: ${order.customer?.name || "Cliente"} • R$ ${Number(order.total || 0).toFixed(2)}`,
        duration: 8000,
        style: {
          background: "#ef4444",
          color: "#fff",
          fontWeight: "bold",
        },
      });

      if (
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        navigator.serviceWorker.ready
          .then((registration) => {
            const options: any = {
              body: `Cliente: ${order.customer?.name || "Cliente"} - Valor: R$ ${Number(order.total || 0).toFixed(2)}. Clique para ver os itens.`,
              icon: "/icon-192.png",
              badge: "/icon-192.png",
              vibrate: [200, 100, 200, 100, 200],
              data: window.location.href,
              requireInteraction: true,
            };
            return registration.showNotification(
              "📦 Novo Pedido Recebido!",
              options,
            );
          })
          .catch(() => {});
      } else if (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification("📦 Novo Pedido Recebido!", {
            body: `Cliente: ${order.customer?.name || "Cliente"} - Valor: R$ ${Number(order.total || 0).toFixed(2)}. Clique para ver os itens.`,
            icon: "/favicon.ico",
          });
        } catch {}
      }

      setRecentAlerts((prev) =>
        [
          {
            id: `${Date.now()}-${order.id}`,
            title: "Novo Pedido",
            message: `Cliente: ${order.customer?.name || "Cliente"} - Valor: R$ ${Number(order.total || 0).toFixed(2)}`,
            time: new Date().toISOString(),
            orderId: order.id,
          },
          ...prev,
        ].slice(0, 50),
      );
    },
    [isOrderMonitorActive, currentTenant?.id],
  );

  const handleTestOrderAlert = useCallback(async () => {
    const unlocked = await unlockAudio();
    if (isAudioMuted()) {
      setAudioMuted(false);
    }
    const { soundType, volume } = tenantSoundConfigRef.current;
    const played = await playTenantOrderAlert({
      soundType,
      volume,
      bypassMute: true,
    });
    setAudioBlocked(!played && !unlocked && !isAudioMuted());

    const testOrderId = `TEST-${Date.now().toString().slice(-4)}`;
    const simulatedOrder: Order = {
      id: testOrderId,
      tenantId: currentTenant?.id || "test",
      items: [
        {
          id: "test-item-1",
          tenantId: currentTenant?.id || "test",
          name: "Pedido Simulado — Teste de Alerta",
          price: 49.9,
          quantity: 1,
          category: "Teste",
          stock: 10,
          image: "",
          description: "",
        } as CartItem,
      ],
      customer: {
        name: "Cliente Teste (Balcão)",
        phone: "(00) 00000-0000",
        address: "Teste do Sistema de Alertas",
        addressNumber: "S/N",
        neighborhood: "Centro",
        city: "Balcão",
        paymentMethod: "Pix",
      },
      total: 49.9,
      date: new Date().toISOString(),
      status: "pending",
      deliveryMode: "delivery",
    };

    knownOrderIdsRef.current.add(testOrderId);
    notifiedOrderIdsRef.current.add(testOrderId);
    setUnacknowledgedOrders((prev) => [...prev, simulatedOrder]);
    toast("🔔 Teste de alerta disparado!", {
      duration: 4000,
      style: {
        background: "#059669",
        color: "#fff",
        fontWeight: "bold",
      },
    });
  }, [currentTenant?.id]);

  const handleSelectTenant = useCallback(async (selected: PharmacyConfig) => {
    if (!selected || selected.id === currentTenant?.id) return;
    setIsSwitchingTenant(true);
    resetOrderMonitorState(selected.id);
    setOrders([]);
    setCurrentTenant(selected);
    localStorage.setItem("ff_tenant", JSON.stringify(selected));

    // Preserva rigorosamente o privilégio de Administrador de Matriz/Rede ao alternar entre filiais
    setSession(prev => {
      if (!prev || prev.type === "GUEST") return prev;
      if (prev.type === "SUPER_ADMIN") {
        const selectedMasterId = selected.isNetworkMaster
          ? selected.id
          : (selected.networkId && selected.networkId.trim() !== "" ? selected.networkId.trim() : undefined);
        const updated: AuthSession = {
          ...prev,
          masterTenantId: selectedMasterId,
          originalTenantId: selected.id
        };
        localStorage.setItem("ff_session", JSON.stringify(updated));
        return updated;
      }
      const isCurrentlyMatrix = isMatrixAdmin || prev.isMatrixUser === true;
      const masterId = prev.masterTenantId || (currentTenant?.isNetworkMaster ? currentTenant.id : currentTenant?.networkId) || (selected.isNetworkMaster ? selected.id : selected.networkId);
      
      const updated: AuthSession = {
        ...prev,
        isMatrixUser: isCurrentlyMatrix || prev.isMatrixUser,
        masterTenantId: masterId || prev.masterTenantId,
        originalTenantId: prev.originalTenantId || prev.tenantId || masterId
      };
      localStorage.setItem("ff_session", JSON.stringify(updated));
      return updated;
    });

    try {
      const [prods, ords, promos, coups] = await Promise.all([
        getProductsByTenant(selected.id, setProducts),
        getOrdersByTenant(selected.id),
        getPromotionsByTenant(selected.id, selected.networkId),
        getCouponsByTenant(selected.id, selected.networkId),
      ]);
      setProducts(prods);
      applyFetchedOrders(selected.id, ords);
      setPromotions(promos);
      setCoupons(coups);
      window.dispatchEvent(new CustomEvent("ff_tenant_switched", { detail: selected.id }));
    } catch (e) {
      console.warn("Error switching tenant:", e);
    } finally {
      setIsSwitchingTenant(false);
    }
  }, [currentTenant?.id, currentTenant?.isNetworkMaster, currentTenant?.networkId, isMatrixAdmin, resetOrderMonitorState, applyFetchedOrders]);

  useSWR(
    currentTenant && (isOrderMonitorActive || session?.type !== "GUEST")
      ? `orders-trigger-${currentTenant.id}`
      : null,
    async () => {
      if (!currentTenant?.id) return true;
      try {
        const ords = await getOrdersByTenant(currentTenant.id);
        if (ords) {
          applyFetchedOrders(currentTenant.id, ords, { mergeOnly: true });
        }
      } catch (e) {
        console.warn("[Orders SWR] Ignored non-fatal orders fetch error:", e);
      }
      return true;
    },
  );
  const uniqueOrders = useMemo(() => {
    const uniqueMap = new Map<string, Order>();
    (orders || []).forEach((o) => {
      if (o && o.id) {
        uniqueMap.set(o.id, o);
      }
    });
    return Array.from(uniqueMap.values());
  }, [orders]);

  useEffect(() => {
    const syncAudioState = () => {
      setAudioBlocked(!isAudioUnlocked() && !isAudioMuted());
    };
    initAudioUnlockListeners(syncAudioState);
    const unsubscribe = subscribeAudioState(syncAudioState);
    syncAudioState();
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (unacknowledgedOrders.length === 0) {
      document.title = currentTenant?.name ? `${currentTenant.name} — FarmaFlow` : "FarmaFlow";
      return;
    }
    document.title = `🔴 (${unacknowledgedOrders.length}) NOVO PEDIDO! — FarmaFlow`;

    let cancelled = false;
    const playAttempt = async () => {
      const { soundType, volume } = tenantSoundConfigRef.current;
      const played = await playTenantOrderAlert({
        soundType,
        volume,
      });
      if (!cancelled) {
        setAudioBlocked(!played && !isAudioMuted());
      }
    };

    void playAttempt();
    const interval = setInterval(() => {
      void playAttempt();
    }, 8000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [unacknowledgedOrders.length, currentTenant?.name]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [showAddedFeedback, setShowAddedFeedback] = useState(false);
  const [productShareCopied, setProductShareCopied] = useState(false);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const productModalScrollRef = useRef<HTMLDivElement>(null);

  const [seoLocationVersion, setSeoLocationVersion] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const bump = () => setSeoLocationVersion((v) => v + 1);
    window.addEventListener("popstate", bump);
    window.addEventListener("ff-url-change", bump);
    return () => {
      window.removeEventListener("popstate", bump);
      window.removeEventListener("ff-url-change", bump);
    };
  }, []);

  // Scroll to top of product modal whenever a new product is selected
  useEffect(() => {
    setProductShareCopied(false);
    if (selectedProduct) {
      if (productModalScrollRef.current) {
        productModalScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
      }
      const scrollEl = document.getElementById("product-detail-scroll-container");
      if (scrollEl) {
        scrollEl.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
  }, [selectedProduct?.id]);

  const handleCloseProductModal = useCallback(() => {
    setSelectedProduct(null);
    try {
      if (typeof window !== "undefined") {
        const basePath = getStoreBasePath(currentTenant || undefined);
        const currentUrl = window.location.pathname + window.location.search;
        const hasProductQuery = /[?&](produto|product|prod|oferta)=/i.test(window.location.search);
        if (
          /\/produto\//i.test(window.location.pathname) ||
          hasProductQuery ||
          currentUrl !== basePath
        ) {
          window.history.replaceState({ view: ViewMode.CATALOG, adminTab }, "", basePath);
          notifySeoUrlChange();
        }
      }
    } catch (_) {}
  }, [currentTenant, adminTab]);

  const handleShareProductOffer = useCallback(async (product: Product) => {
    try {
      const shareUrl = appendOriginParam(
        getProductShareUrl(currentTenant || undefined, product),
        "compartilhamento",
      );
      const effPrice =
        product.promotionalPrice && product.promotionalPrice > 0 && product.promotionalPrice < product.price
          ? product.promotionalPrice
          : product.price;
      const priceText = effPrice > 0 ? ` por R$ ${effPrice.toFixed(2).replace(".", ",")}` : "";
      const storeLabel = currentTenant?.name || "FarmaFlow";
      const shareTitle = `${product.name}${priceText} | ${storeLabel}`;
      const shareText = `Confira esta oferta na ${storeLabel}: ${product.name}${priceText}`;

      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
          await navigator.share({
            title: shareTitle,
            text: shareText,
            url: shareUrl,
          });
          return;
        } catch (shareErr: any) {
          if (shareErr?.name === "AbortError") return;
        }
      }

      let copied = false;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(shareUrl);
          copied = true;
        } catch (_) {}
      }
      if (!copied && typeof document !== "undefined") {
        try {
          const ta = document.createElement("textarea");
          ta.value = shareUrl;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
          copied = true;
        } catch (_) {}
      }

      if (copied) {
        setProductShareCopied(true);
        setGlobalToast("Link da oferta copiado! Cole no WhatsApp para compartilhar.");
        setTimeout(() => setProductShareCopied(false), 2500);
        setTimeout(() => setGlobalToast(null), 2800);
      }
    } catch (_) {}
  }, [currentTenant]);

  // --- DYNAMIC MANIFEST UPDATE ---
  useEffect(() => {
    // Detecta se o usuário está no contexto administrativo/gestão ou vitrine do cliente
    const isAdminContext =
      view === ViewMode.ADMIN_PHARMACY ||
      view === ViewMode.ADMIN_SUPER ||
      view === ViewMode.LOGIN ||
      session.type === "PHARMACY_ADMIN" ||
      session.type === "SUPER_ADMIN" ||
      window.location.pathname.startsWith("/admin") ||
      window.location.pathname.startsWith("/login");

    const tenantId =
      currentTenant?.id ||
      (session.type === "PHARMACY_ADMIN" ? session.tenantId : null) ||
      "default";

    const targetHref = isAdminContext
      ? `/api/v1/manifest/${tenantId}?context=admin`
      : tenantId !== "default"
        ? `/api/v1/manifest/${tenantId}`
        : `/manifest.json`;

    // Atualiza dinamicamente o link do manifesto no <head> recriando o elemento para forçar reavaliação nos navegadores
    const existingLink = document.getElementById("manifest-link") as HTMLLinkElement | null;
    if (existingLink) {
      if (existingLink.getAttribute("href") !== targetHref) {
        existingLink.remove();
        const newLink = document.createElement("link");
        newLink.id = "manifest-link";
        newLink.rel = "manifest";
        newLink.href = targetHref;
        document.head.appendChild(newLink);
      }
    } else {
      const newLink = document.createElement("link");
      newLink.id = "manifest-link";
      newLink.rel = "manifest";
      newLink.href = targetHref;
      document.head.appendChild(newLink);
    }
  }, [currentTenant?.id, view, session.type, (session as any).tenantId]);

  // --- PWA INSTALL TRACKING ---
  useEffect(() => {
    if (!currentTenant) return;
    
    const handleAppInstalled = () => {
      if (localStorage.getItem(`pwa_installed_${currentTenant.id}`)) return;
      localStorage.setItem(`pwa_installed_${currentTenant.id}`, "true");

      fetch(`/api/v1/analytics/${currentTenant.id}/install`, {
        method: "POST",
      }).catch(console.error);
    };

    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [currentTenant?.id]);

  // --- TRAFFIC SOURCE TRACKING ---
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const source = params.get("source");
    if (source) {
      sessionStorage.setItem("traffic_source", source.toLowerCase());
    }
  }, []);

  const handleProductClick = useCallback((product: Product) => {
    setSelectedProduct(product);
    try {
      if (typeof window !== "undefined" && product) {
        const currentPathname = window.location.pathname || "/";
        const isLojaPathWithoutTenant = /^\/loja\/[^/?#]+/i.test(currentPathname) && !currentTenant;
        if (!isLojaPathWithoutTenant) {
          const targetPath = getProductFriendlyPath(currentTenant || undefined, product);
          const normalizedCurrentPath = currentPathname.replace(/\/+$/, "") || "/";
          const normalizedTargetPath = (targetPath || "").replace(/\/+$/, "") || "/";
          if (targetPath && normalizedCurrentPath.toLowerCase() !== normalizedTargetPath.toLowerCase()) {
            // Se já estamos em uma URL de produto (ex.: trocando de variação/sugestão no modal), substitui; caso contrário, pushState para o botão Voltar fechar o modal
            if (/\/produto\//i.test(currentPathname)) {
              window.history.replaceState(
                { isModal: true, productId: product.id, view, adminTab },
                "",
                targetPath,
              );
            } else {
              window.history.pushState(
                { isModal: true, productId: product.id, view, adminTab },
                "",
                targetPath,
              );
            }
            notifySeoUrlChange();
          }
        }
      }
    } catch (_) {}

    if (productModalScrollRef.current) {
      productModalScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
    const scrollEl = document.getElementById("product-detail-scroll-container");
    if (scrollEl) {
      scrollEl.scrollTo({ top: 0, behavior: "smooth" });
    }
    
    // On-demand fetch of detailed product properties (payload reduction pattern)
    const detailTenantQuery = currentTenant?.id ? `?tenantId=${encodeURIComponent(currentTenant.id)}` : "";
    fetch(`/api/v1/products/${encodeURIComponent(product.id)}${detailTenantQuery}`)
      .then(res => {
        if (!res.ok) throw new Error("Failed to fetch product details");
        return res.json();
      })
      .then(dbProduct => {
        if (dbProduct) {
          const fullProduct = mapDbProductToApp(dbProduct);
          setSelectedProduct(prev => {
            if (prev && prev.id === product.id) {
              return {
                ...prev,
                description: fullProduct.description || prev.description,
                indications: fullProduct.indications || prev.indications,
                usage: fullProduct.usage || prev.usage,
                sideEffects: fullProduct.sideEffects || prev.sideEffects,
                contraindications: fullProduct.contraindications || prev.contraindications,
                image_url_2: fullProduct.image_url_2 || (prev as any).image_url_2,
                image_url_3: fullProduct.image_url_3 || (prev as any).image_url_3,
                videoUri: fullProduct.videoUri || prev.videoUri,
              };
            }
            return prev;
          });
        }
      })
      .catch(err => console.warn("Could not load full product details:", err));
    
    if (currentTenant?.id) {
      const source = sessionStorage.getItem("traffic_source") || "direct";
      fetch(`/api/v1/analytics/${currentTenant.id}/track-event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: product.id,
          productName: product.name,
          source: source
        })
      }).catch(err => console.warn("Analytics tracking failed:", err));
    }
  }, [currentTenant, view, adminTab]);

  // --- DEEP LINKING (Direct Product Modal & Search from AI Agent / WhatsApp Links) ---
  const deepLinkProcessedRef = useRef<string | null>(null);
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const pathProdMatch = window.location.pathname.match(/\/produto\/([^/?#]+)/i);
      const pathProdSlug = pathProdMatch && pathProdMatch[1] ? decodeURIComponent(pathProdMatch[1]) : null;
      const prodParam =
        params.get("produto") ||
        params.get("prod") ||
        params.get("product") ||
        params.get("oferta") ||
        params.get("p_id") ||
        params.get("item") ||
        pathProdSlug ||
        sessionStorage.getItem("ff_deeplink_produto");

      const searchParam =
        params.get("busca") ||
        params.get("q") ||
        params.get("search") ||
        params.get("termo") ||
        sessionStorage.getItem("ff_deeplink_busca");

      if (prodParam && deepLinkProcessedRef.current !== `prod_${prodParam}`) {
        const cleanParam = prodParam.trim();
        const targetProd = findProductBySlugOrId(products, cleanParam);

        if (targetProd) {
          deepLinkProcessedRef.current = `prod_${prodParam}`;
          sessionStorage.removeItem("ff_deeplink_produto");
          handleProductClick(targetProd);
        } else if (currentTenant?.id) {
          // Aguarda a identificação da drogaria (subdomínio ou /loja/:slug) antes de buscar o item na API para manter isolamento multitenant
          const tenantQuery = `?tenantId=${encodeURIComponent(currentTenant.id)}`;
          const { raw, token } = extractProductLookupToken(cleanParam);
          const primaryLookup = token && token !== raw ? token : raw;

          const tryFetch = async () => {
            try {
              const r1 = await fetch(`/api/v1/products/${encodeURIComponent(primaryLookup)}${tenantQuery}`);
              if (r1.ok) {
                const d1 = await r1.json();
                if (d1 && d1.id) return d1;
              }
            } catch (_) {}
            if (primaryLookup !== raw) {
              try {
                const r2 = await fetch(`/api/v1/products/${encodeURIComponent(raw)}${tenantQuery}`);
                if (r2.ok) {
                  const d2 = await r2.json();
                  if (d2 && d2.id) return d2;
                }
              } catch (_) {}
            }
            return null;
          };

          tryFetch()
            .then((dbProd) => {
              if (dbProd && dbProd.id) {
                deepLinkProcessedRef.current = `prod_${prodParam}`;
                sessionStorage.removeItem("ff_deeplink_produto");
                const fullProd = mapDbProductToApp(dbProd);
                handleProductClick(fullProd);
              }
            })
            .catch((err) => console.warn("Failed direct deeplink fetch:", err));
        }
      }

      if (
        searchParam &&
        deepLinkProcessedRef.current !== `search_${searchParam}`
      ) {
        deepLinkProcessedRef.current = `search_${searchParam}`;
        sessionStorage.removeItem("ff_deeplink_busca");
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent("ff_search", { detail: searchParam }),
          );
        }, 150);
      }
    } catch (e) {
      console.warn("Deep link resolution error:", e);
    }
  }, [products, handleProductClick, currentTenant?.id]);

  // Escuta cliques em Notificações Web Push quando o PWA / aba já está aberta
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      if (
        event.data &&
        (event.data.type === "NOTIFICATION_CLICK" ||
          event.data.type === "PUSH_NOTIFICATION_CLICK")
      ) {
        let targetProductId = event.data.productId;
        if (event.data.url) {
          try {
            const parsedUrl = new URL(event.data.url, window.location.origin);
            captureAndPersistOrderOrigin(
              parsedUrl.searchParams.has("origem") || parsedUrl.searchParams.has("utm_source")
                ? parsedUrl.search
                : "?origem=push",
            );
            if (!targetProductId) {
              targetProductId =
                parsedUrl.searchParams.get("product") ||
                parsedUrl.searchParams.get("oferta") ||
                parsedUrl.searchParams.get("produto") ||
                parsedUrl.searchParams.get("prod");
            }
          } catch (_) {
            captureAndPersistOrderOrigin("?origem=push");
          }
        } else {
          captureAndPersistOrderOrigin("?origem=push");
        }
        if (targetProductId) {
          const cleanId = String(targetProductId).trim();
          setView((prev) => (prev === ViewMode.CART ? ViewMode.CATALOG : prev));
          const found = (products || []).find(
            (p) =>
              String(p.id).toLowerCase() === cleanId.toLowerCase() ||
              (p.barcode && String(p.barcode).toLowerCase() === cleanId.toLowerCase()) ||
              (p.internalCode && String(p.internalCode).toLowerCase() === cleanId.toLowerCase()),
          );
          if (found) {
            handleProductClick(found);
          } else {
            const tenantQuery = currentTenant?.id ? `?tenantId=${encodeURIComponent(currentTenant.id)}` : "";
            fetch(`/api/v1/products/${encodeURIComponent(cleanId)}${tenantQuery}`)
              .then((res) => (res.ok ? res.json() : null))
              .then((dbProd) => {
                if (dbProd && dbProd.id) {
                  handleProductClick(mapDbProductToApp(dbProd));
                }
              })
              .catch(() => {});
          }
        }
      }
    };
    navigator.serviceWorker.addEventListener("message", handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", handleSwMessage);
    };
  }, [products, handleProductClick, currentTenant?.id]);

  // --- NATIVE BACK BUTTON HANDLING (Browser History Sync) ---
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      // Se houver uma imagem com zoom aberta, fechamos e voltamos
      if (zoomImage) {
        setZoomImage(null);
        return;
      }

      // Se houver um produto selecionado (modal de detalhes), fechamos e garantimos retorno à URL base da loja
      if (selectedProduct) {
        setSelectedProduct(null);
        try {
          if (/\/produto\//i.test(window.location.pathname)) {
            const basePath = getStoreBasePath(currentTenant || undefined);
            window.history.replaceState({ view: ViewMode.CATALOG, adminTab }, "", basePath);
          }
        } catch (_) {}
        return;
      }

      // Se a sidebar mobile estiver aberta, fechamos
      if (isSidebarOpen) {
        setIsSidebarOpen(false);
        return;
      }

      // Lógica de navegação de visualização
      const state = event.state;
      if (state && state.view) {
        if (isChatOnlyUser && state.view !== ViewMode.LOGIN) {
          setView(ViewMode.ADMIN_PHARMACY);
          setAdminTab("chat");
        } else if (isDeliveryManagerUser && state.view !== ViewMode.LOGIN) {
          setView(ViewMode.ADMIN_PHARMACY);
          setAdminTab(state.adminTab === "delivery-reconciliation" ? "delivery-reconciliation" : "delivery-hub");
        } else if (isCourierUser && state.view !== ViewMode.LOGIN) {
          setView(ViewMode.ADMIN_PHARMACY);
          setAdminTab("courier-panel");
        } else {
          setView(state.view);
        }
      } else if (view === ViewMode.CART) {
        setView(isChatOnlyUser || isDeliveryManagerUser || isCourierUser ? ViewMode.ADMIN_PHARMACY : ViewMode.CATALOG);
      } else if (view === ViewMode.ADMIN_PHARMACY && adminTab !== "dashboard") {
        setAdminTab(
          isChatOnlyUser
            ? "chat"
            : isDeliveryManagerUser
              ? "delivery-hub"
              : isCourierUser
                ? "courier-panel"
                : "dashboard"
        );
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [selectedProduct, zoomImage, isSidebarOpen, view, adminTab, currentTenant]);

  // Sincroniza o estado atual com a URL/History quando zoom ou sidebar abre (selectedProduct já atualiza o histórico com a URL amigável)
  useEffect(() => {
    const hasOverlayOpen = !!zoomImage || isSidebarOpen;
    if (hasOverlayOpen) {
      window.history.pushState({ isModal: true, view, adminTab }, "");
    }
  }, [zoomImage, isSidebarOpen]);

  const handleLogout = async () => {
    try {
      // 1. Destrói a sessão no servidor do Supabase primeiro
      await supabase.auth.signOut();
    } catch (error) {
      console.error("Erro no signOut do Supabase:", error);
    } finally {
      // 2. Limpa os storages locais APENAS neste momento manual
      localStorage.clear();
      sessionStorage.clear();

      // 3. Força o redirecionamento duro limpando toda a memória RAM
      window.location.href = "/login";
    }
  };

  const handleViewChange = useCallback(
    async (newView: ViewMode) => {
      if (newView === ViewMode.LOGIN) {
        handleLogout();
        return;
      } else {
        // Se formos para o CATALOG e estarmos visualizando da perspectiva de um admin,
        // a URL precisa refletir a loja para que se copiada ou recarregada não caia no portal.
        let newUrl = "";
        if (newView === ViewMode.CATALOG && currentTenant) {
          newUrl = getStoreBasePath(currentTenant);
        }
        window.history.pushState(
          { view: newView, adminTab },
          "",
          newUrl || undefined,
        );
        notifySeoUrlChange();
      }

      if (newView === ViewMode.ADMIN_SUPER) {
        setProducts([]);
        setOrders([]);
        resetOrderMonitorState(null);
        setCurrentTenant(null);
      }

      setView(newView);
    },
    [adminTab, currentTenant],
  );

  const handleSearch = useCallback(
    (term: string, count: number) => {
      if (currentTenant) {
        logSearch(currentTenant.id, term, count);
      }
    },
    [currentTenant?.id],
  );

  // --- END OF NAVIGATION HANDLING ---

  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_OUT") {
        setSession({ type: "GUEST" });
      } else if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN" || event === "INITIAL_SESSION") && s) {
        setSession(prev => {
           if (prev.type === "GUEST") return prev;
           const updated = { ...prev, access_token: s.access_token, refresh_token: s.refresh_token };
           localStorage.setItem("ff_session", JSON.stringify(updated));
           return updated;
        });
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (isChatOnlyUser) {
      if (adminTab !== "chat") {
        setAdminTab("chat");
      }
      if (view !== ViewMode.LOGIN && view !== ViewMode.ADMIN_PHARMACY) {
        setView(ViewMode.ADMIN_PHARMACY);
      }
      if (localStorage.getItem("ff_admin_tab") !== "chat") {
        localStorage.setItem("ff_admin_tab", "chat");
      }
    } else if (isDeliveryManagerUser) {
      const allowedDeliveryTab =
        adminTab === "delivery-reconciliation" ? "delivery-reconciliation" : "delivery-hub";
      if (adminTab !== allowedDeliveryTab) {
        setAdminTab(allowedDeliveryTab);
      }
      if (view !== ViewMode.LOGIN && view !== ViewMode.ADMIN_PHARMACY) {
        setView(ViewMode.ADMIN_PHARMACY);
      }
      if (localStorage.getItem("ff_admin_tab") !== allowedDeliveryTab) {
        localStorage.setItem("ff_admin_tab", allowedDeliveryTab);
      }
    } else if (isCourierUser) {
      if (adminTab !== "courier-panel") {
        setAdminTab("courier-panel");
      }
      if (view !== ViewMode.LOGIN && view !== ViewMode.ADMIN_PHARMACY) {
        setView(ViewMode.ADMIN_PHARMACY);
      }
      if (localStorage.getItem("ff_admin_tab") !== "courier-panel") {
        localStorage.setItem("ff_admin_tab", "courier-panel");
      }
    }
  }, [isChatOnlyUser, isDeliveryManagerUser, isCourierUser, adminTab, view]);

  useEffect(() => {
    const lockedToAdminPharmacy = isChatOnlyUser || isDeliveryManagerUser || isCourierUser;
    const resolvedTab = isChatOnlyUser
      ? "chat"
      : isDeliveryManagerUser
        ? (adminTab === "delivery-reconciliation" ? "delivery-reconciliation" : "delivery-hub")
        : isCourierUser
          ? "courier-panel"
          : adminTab;
    localStorage.setItem("ff_session", JSON.stringify(session));
    localStorage.setItem("ff_view", lockedToAdminPharmacy && view !== ViewMode.LOGIN ? ViewMode.ADMIN_PHARMACY : view);
    localStorage.setItem("ff_admin_tab", resolvedTab);
    if (currentTenant) {
      localStorage.setItem("ff_tenant", JSON.stringify(currentTenant));
    } else {
      localStorage.removeItem("ff_tenant");
    }
  }, [session, view, adminTab, currentTenant, isChatOnlyUser, isDeliveryManagerUser, isCourierUser]);

  useEffect(() => {
    if (currentTenant) {
      setCart((prev) => {
        const filtered = prev.filter(
          (item) => item.tenantId === currentTenant.id,
        );
        return filtered.length !== prev.length ? filtered : prev;
      });
    } else {
      setCart([]);
    }
  }, [currentTenant?.id]);

  useEffect(() => {
    const tenantId = currentTenant?.id;
    if (!tenantId || isLoading) return;
    if (isCourierUser || isDeliveryManagerUser) return;

    getProductsByTenant(tenantId, setProducts).then(setProducts);
    if (
      isOrderMonitorActive ||
      session?.type === "PHARMACY_ADMIN" ||
      session?.type === "SUPER_ADMIN"
    ) {
      getOrdersByTenant(tenantId).then((ords) =>
        applyFetchedOrders(tenantId, ords),
      );
    }
    getPromotionsByTenant(tenantId, currentTenant.networkId).then(setPromotions);
    getCouponsByTenant(tenantId, currentTenant.networkId).then(setCoupons);
  }, [currentTenant?.id, isLoading, isOrderMonitorActive, isCourierUser, isDeliveryManagerUser, applyFetchedOrders]);

  useEffect(() => {
    const tenantId = currentTenant?.id;
    const networkId = currentTenant?.networkId;
    if (!tenantId) {
      setMatrizProducts([]);
      return;
    }
    if (networkId && networkId !== tenantId) {
      getProductsByTenant(networkId, setMatrizProducts)
        .then((initialProds) => {
          setMatrizProducts((prev) => (prev.length === 0 && initialProds.length > 0 ? initialProds : prev));
        })
        .catch(console.error);
    } else {
      setMatrizProducts([]);
    }
  }, [currentTenant?.id, currentTenant?.networkId]);

  // Observador reativo do array de pedidos: garante disparo mesmo quando o pedido entra via SWR/Polling/Realtime
  useEffect(() => {
    if (!isOrderMonitorActive || !currentTenant?.id) return;
    if (!initialOrdersLoadedRef.current) return;

    const unseenOrders: Order[] = [];
    for (const order of orders) {
      if (!order || !order.id) continue;
      if (order.tenantId && order.tenantId !== currentTenant.id) continue;
      if (knownOrderIdsRef.current.has(order.id)) continue;

      knownOrderIdsRef.current.add(order.id);
      if (isInitialOrRecentOrder(order)) {
        unseenOrders.push(order);
      }
    }

    if (unseenOrders.length > 0) {
      unseenOrders
        .slice()
        .reverse()
        .forEach((order) => triggerNewOrderAlert(order, "Polling/State"));
    }
  }, [orders, isOrderMonitorActive, currentTenant?.id, isInitialOrRecentOrder, triggerNewOrderAlert]);

  // Monitor blindado: Polling de segurança a cada 10s + Realtime INSERT em orders (para qualquer perfil dentro de ADMIN_PHARMACY)
  useEffect(() => {
    const tenantId = currentTenant?.id;
    if (!isOrderMonitorActive || !tenantId) return;

    console.log("[OrderAlert] Monitor iniciado", {
      view,
      sessionType: session?.type,
      sessionRole: session?.role,
      tenantId,
      audioUnlocked: isAudioUnlocked(),
    });

    let cancelled = false;

    const pollRecentOrders = async () => {
      if (cancelled) return;
      try {
        if (!initialOrdersLoadedRef.current) {
          const full = await getOrdersByTenant(tenantId);
          if (!cancelled) applyFetchedOrders(tenantId, full);
        } else {
          const recent = await getOrdersByTenant(tenantId, 30);
          if (!cancelled) {
            applyFetchedOrders(tenantId, recent, { mergeOnly: true });
          }
        }
      } catch (err) {
        console.warn("[OrderAlert] Polling error:", err);
      }
    };

    if (!initialOrdersLoadedRef.current) {
      void pollRecentOrders();
    }

    const pollInterval = setInterval(() => {
      void pollRecentOrders();
    }, 10000);

    const channel = supabase
      .channel(`public:orders:tenant_id=eq.${tenantId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "orders",
          filter: `tenant_id=eq.${tenantId}`,
        },
        (payload) => {
          const newOrderDb = payload.new;
          const newOrderApp = mapDbOrderToApp(newOrderDb);

          if (isInitialOrRecentOrder(newOrderApp)) {
            triggerNewOrderAlert(newOrderApp, "Realtime");
          } else {
            knownOrderIdsRef.current.add(newOrderApp.id);
          }

          setOrders((prev) => {
            if (!prev.find((o) => o.id === newOrderApp.id)) {
              return [newOrderApp, ...prev];
            }
            return prev;
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "orders",
          filter: `tenant_id=eq.${tenantId}`,
        },
        (payload) => {
          const updatedOrderDb = payload.new;
          if (!updatedOrderDb || !updatedOrderDb.id) return;
          const updatedOrderApp = mapDbOrderToApp(updatedOrderDb);

          setOrders((prev) => {
            const idx = prev.findIndex((o) => o.id === updatedOrderApp.id);
            if (idx === -1) {
              return [updatedOrderApp, ...prev];
            }
            const next = [...prev];
            next[idx] = {
              ...prev[idx],
              ...updatedOrderApp,
            };
            return next;
          });
        },
      )
      .subscribe((status, err) => {
        console.log("[OrderAlert] Realtime status:", status, err || "");
      });

    return () => {
      cancelled = true;
      clearInterval(pollInterval);
      supabase.removeChannel(channel);
    };
  }, [
    isOrderMonitorActive,
    currentTenant?.id,
    view,
    session?.type,
    session?.role,
    applyFetchedOrders,
    isInitialOrRecentOrder,
    triggerNewOrderAlert,
  ]);

  // Realtime subscription for products
  const lastGlowTimeRef = React.useRef<number>(0);

  useEffect(() => {
    if (!currentTenant) return;

    const channel = supabase
      .channel(`public:products:tenant_id=eq.${currentTenant.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "products",
          filter: `tenant_id=eq.${currentTenant.id}`,
        },
        (payload) => {
          const updatedProductDb = payload.new;
          const updatedProductApp = mapDbProductToApp(updatedProductDb);

          setProducts((prev) => {
            const idx = prev.findIndex((p) => p.id === updatedProductApp.id);
            if (idx > -1) {
              const newProducts = [...prev];
              const now = Date.now();
              // Throttling the visual glow to once every 2 seconds
              if (now - lastGlowTimeRef.current > 2000) {
                newProducts[idx] = {
                  ...updatedProductApp,
                  _justUpdated: true,
                } as any;
                lastGlowTimeRef.current = now;
              } else {
                newProducts[idx] = updatedProductApp;
              }
              return newProducts;
            }
            return prev;
          });
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentTenant?.id]);

  useEffect(() => {
    const tenantId = currentTenant?.id;
    if (!tenantId) return;

    // Supabase Realtime Listener
    const channel = supabase
      .channel(`public:promotions:tenant_id=eq.${tenantId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "promotions",
          filter: `tenant_id=eq.${tenantId}`,
        },
        async () => {
          const promos = await getPromotionsByTenant(tenantId, currentTenant.networkId);
          if (Array.isArray(promos)) {
            setPromotions(promos);
          }
          const coups = await getCouponsByTenant(tenantId, currentTenant.networkId);
          if (Array.isArray(coups)) {
            setCoupons(coups);
          }
        },
      )
      .subscribe();

    // Polling de segurança espaçado (a cada 5 minutos = 300.000ms) apenas com a aba visível
    const PROMO_POLL_INTERVAL_MS = 5 * 60 * 1000;
    const interval = setInterval(async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      try {
        const promos = await getPromotionsByTenant(tenantId, currentTenant.networkId);
        if (Array.isArray(promos)) {
          setPromotions((prev) =>
            JSON.stringify(prev) !== JSON.stringify(promos) ? promos : prev,
          );
        }

        const coups = await getCouponsByTenant(tenantId, currentTenant.networkId);
        if (Array.isArray(coups)) {
          setCoupons((prev) =>
            JSON.stringify(prev) !== JSON.stringify(coups) ? coups : prev,
          );
        }
      } catch (e) {
        console.error("Error polling promotions/coupons run:", e);
      }
    }, PROMO_POLL_INTERVAL_MS);

    return () => {
      supabase.removeChannel(channel);
      clearInterval(interval);
    };
  }, [currentTenant?.id]);

  // Clear the _justUpdated flag after a short delay
  useEffect(() => {
    const hasUpdated = products.some((p) => (p as any)._justUpdated);
    if (hasUpdated) {
      const timer = setTimeout(() => {
        setProducts((prev) =>
          prev.map((p) => {
            if ((p as any)._justUpdated) {
              const { _justUpdated, ...rest } = p as any;
              return rest as Product;
            }
            return p;
          }),
        );
      }, 2000); // 2 seconds flash
      return () => clearTimeout(timer);
    }
  }, [products]);

  // Cart validation against products
  useEffect(() => {
    if (cart.length === 0 || products.length === 0) return;

    let cartChanged = false;
    const newCart = cart
      .map((item) => {
        const product = products.find((p) => p.id === item.id);
        if (product && product.stock < item.quantity) {
          cartChanged = true;
          if (product.stock <= 0) {
            alert(
              `Ops! O item "${product.name}" acabou de ser vendido no balcão físico e não está mais disponível.`,
            );
            return { ...item, quantity: 0, _remove: true };
          } else {
            alert(
              `Atenção: O estoque do item "${product.name}" foi atualizado no balcão físico e ajustamos sua quantidade para garantir sua entrega.`,
            );
            return { ...item, quantity: product.stock };
          }
        }
        return item;
      })
      .filter((item) => !(item as any)._remove);

    if (cartChanged) {
      setCart(newCart);
    }
  }, [products]);

  useEffect(() => {
    if (selectedProduct) {
      let initialImage = fixImageUrl(selectedProduct.image) || null;

      const isGeneric =
        selectedProduct.drugType?.trim().toLowerCase() === "genérico" ||
        selectedProduct.drugType?.trim().toLowerCase() === "generico";
      if (!initialImage && isGeneric) {
        const mfgKey = selectedProduct.manufacturer
          ? Object.keys(currentTenant?.manufacturerLogos || {}).find(
              (k) =>
                k.trim().toLowerCase() ===
                selectedProduct.manufacturer?.trim().toLowerCase(),
            )
          : null;
        if (mfgKey && currentTenant?.manufacturerLogos?.[mfgKey]) {
          initialImage = fixImageUrl(currentTenant.manufacturerLogos[mfgKey]);
        } else {
          initialImage = GENERIC_PLACEHOLDER;
        }
      }
      setPreviewImage(initialImage);
    } else {
      setPreviewImage(null);
    }
  }, [selectedProduct, currentTenant]);

  const [activePromoIds, setActivePromoIds] = useState("");

  useEffect(() => {
    const getActiveIds = () => {
      const now = new Date();
      return promotions
        .filter((p) => isPromotionActive(p, now))
        .map((p) => p.id)
        .sort()
        .join(",");
    };

    setActivePromoIds(getActiveIds());
    const interval = setInterval(() => {
      const currentIds = getActiveIds();
      setActivePromoIds((prev) => (prev !== currentIds ? currentIds : prev));
    }, 1000);

    return () => clearInterval(interval);
  }, [promotions]);

  const variableCombosForSelected = useMemo(() => {
    if (!selectedProduct) return [];
    return getVariableCombosForProduct(
      selectedProduct,
      promotions,
      products,
      matrizProducts,
      currentTenant?.id,
    );
  }, [selectedProduct, promotions, products, matrizProducts, currentTenant?.id]);

  const activePromotionForSelected = useMemo(() => {
    if (!selectedProduct || promotions.length === 0) return null;
    const idSet = new Set(activePromoIds.split(",").filter(Boolean));

    return promotions.find((p) => {
      if (!idSet.has(p.id)) return false;
      if (p.type === "VARIABLE_COMBO" || (p.type as string) === "COMBO_VARIABLE") return false;
      return checkProductMatchesRule(p, selectedProduct, matrizProducts, currentTenant?.id);
    });
  }, [selectedProduct, promotions, activePromoIds, matrizProducts, currentTenant?.id]);

  const volumePromoForSelected = useMemo(() => {
    if (!selectedProduct) return null;
    return getProductVolumePromotionInfo(selectedProduct, promotions);
  }, [selectedProduct, promotions]);

  // moved isMedicine logic to root level of component or file
  const normalize = (s: string) =>
    (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

  const checkIsMedicine = (p: Product) => {
    const nCat = normalize(p.category);

    // Explicitly exclude perfumery, hygiene, cosmetics, etc.
    if (
      nCat.includes("perfumaria") ||
      nCat.includes("higiene") ||
      nCat.includes("cosmetico") ||
      nCat.includes("beleza") ||
      nCat.includes("absorvente") ||
      nCat.includes("fralda") ||
      nCat.includes("infantil") ||
      nCat.includes("ortopedia") ||
      nCat.includes("conveniencia") ||
      nCat.includes("desodorante") ||
      nCat.includes("cabelo") ||
      nCat.includes("pele") ||
      nCat.includes("bucal") ||
      nCat.includes("banho") ||
      nCat.includes("dermo")
    ) {
      return false;
    }

    if (
      nCat.includes("medicamento") ||
      nCat.includes("remedio") ||
      nCat.includes("farma")
    )
      return true;

    if (p.activePrinciple) return true;
    if (p.requires_prescription) return true;
    if (p.drugType) return true;

    return false;
  };

  const productSuggestions = useMemo(() => {
    if (!selectedProduct || !currentTenant || products.length === 0)
      return {
        samePrinciple: [],
        otherSuggestions: [],
        selectedInfo: { dosage: "", presentationType: "" },
      };

    const parseDosageAndPresentation = (
      productName: string,
      presentationField?: string,
    ) => {
      const name = normalize(productName);
      const pres = normalize(presentationField || "");

      const dosageRegex =
        /\b(\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|ml|ui|u\.i\.|meq|%)(?:\/\d*(?:ml|g|mg))?)\b/i;

      let dosage = "";
      const nameDosageMatch = name.match(dosageRegex);
      if (nameDosageMatch) {
        dosage = nameDosageMatch[1].replace(/\s+/g, "");
      } else {
        const presDosageMatch = pres.match(dosageRegex);
        if (presDosageMatch) {
          dosage = presDosageMatch[1].replace(/\s+/g, "");
        }
      }

      let presentationType = "";
      const presTypes = [
        {
          type: "comprimido",
          keywords: [
            "comprimido",
            "comprimidos",
            "comp",
            "cpr",
            "drg",
            "dragea",
            "drageas",
            "capsula",
            "capsulas",
            "cap",
            "caps",
            "cps",
          ],
        },
        { type: "gotas", keywords: ["gotas", "gota", "gts"] },
        {
          type: "xarope",
          keywords: [
            "xarope",
            "xaropes",
            "xpe",
            "solucao oral",
            "suspensao oral",
          ],
        },
        {
          type: "pomada",
          keywords: [
            "pomada",
            "pomadas",
            "pom",
            "creme",
            "cremes",
            "gel",
            "geis",
          ],
        },
        {
          type: "injetavel",
          keywords: [
            "injetavel",
            "injetaveis",
            "inj",
            "ampola",
            "ampolas",
            "amp",
          ],
        },
        {
          type: "supositorio",
          keywords: ["supositorio", "supositorios", "sup"],
        },
        { type: "po", keywords: ["po", "envelope", "envelopes", "env"] },
        { type: "spray", keywords: ["spray", "sprays", "aerosol", "aerosois"] },
        {
          type: "colirio",
          keywords: ["colirio", "colirios", "solucao oftalmica"],
        },
      ];

      for (const pt of presTypes) {
        if (
          pt.keywords.some(
            (k) =>
              name.match(new RegExp(`\\b${k}\\b`)) ||
              pres.match(new RegExp(`\\b${k}\\b`)),
          )
        ) {
          presentationType = pt.type;
          break;
        }
      }

      return { dosage, presentationType };
    };

    const selectedInfo = parseDosageAndPresentation(
      selectedProduct.name,
      selectedProduct.presentation,
    );

    const otherProducts = products.filter(
      (p) => p.id !== selectedProduct.id && isValidStoreProduct(p),
    );

    const salesCounts: Record<string, number> = {};
    orders.forEach((order) => {
      order.items.forEach((item) => {
        salesCounts[item.id] = (salesCounts[item.id] || 0) + item.quantity;
      });
    });

    const isSelectedMedicine = checkIsMedicine(selectedProduct);
    const validPrinciple =
      selectedProduct.activePrinciple &&
      !["isento", "n/a", "nenhum", "nao se aplica"].includes(
        normalize(selectedProduct.activePrinciple),
      );

    let samePrinciple: any[] = [];
    let samePrincipleTitle = "Opções com a mesma fórmula";
    let samePrincipleSubtitle = "Mesma fórmula e apresentação";

    // Trava de Categoria (Hard Constraint)
    const categoryRestrictedProducts = otherProducts.filter(
      (p) => p.category === selectedProduct.category,
    );

    if (isSelectedMedicine && validPrinciple) {
      samePrinciple = categoryRestrictedProducts
        .filter((p) => {
          if (!p.activePrinciple) return false;
          return (
            normalize(p.activePrinciple) ===
            normalize(selectedProduct.activePrinciple)
          );
        })
        .map((p) => {
          const pInfo = parseDosageAndPresentation(p.name, p.presentation);
          let matchScore = 0;
          if (selectedInfo.dosage && pInfo.dosage === selectedInfo.dosage)
            matchScore += 2;
          if (
            selectedInfo.presentationType &&
            pInfo.presentationType === selectedInfo.presentationType
          )
            matchScore += 1;
          return { ...p, suggestionBadge: "Mesma Fórmula", matchScore };
        })
        .sort((a, b) => {
          const aValidImg = hasValidProductImage(a);
          const bValidImg = hasValidProductImage(b);
          if (aValidImg && !bValidImg) return -1;
          if (!aValidImg && bValidImg) return 1;
          if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
          return a.price - b.price;
        });

      if (selectedInfo.dosage || selectedInfo.presentationType) {
        samePrincipleTitle =
          `Opções equivalentes em ${selectedInfo.dosage || ""} ${selectedInfo.presentationType ? selectedInfo.presentationType.charAt(0).toUpperCase() + selectedInfo.presentationType.slice(1) : ""}`.trim();
      }
    } else {
      // Nova Lógica para Perfumaria, Dermo, Fraldas e Higiene (Priorizando Tipo Comercial)
      const nCatStr = normalize(selectedProduct.category);
      let customVariantWord = "opções";
      if (
        nCatStr.includes("desodorante") ||
        nCatStr.includes("sabonete") ||
        nCatStr.includes("perfume")
      ) {
        customVariantWord = "fragrâncias";
      } else if (nCatStr.includes("fralda")) {
        customVariantWord = "tamanhos";
      } else if (
        nCatStr.includes("cabelo") ||
        nCatStr.includes("shampoo") ||
        nCatStr.includes("tintura")
      ) {
        customVariantWord = "variações/cores";
      }

      if (selectedProduct.manufacturer) {
        // Se as palavras-chave já incluem a marca, evita "fragrâncias de Rexona de Rexona"
        samePrincipleTitle = `Mais ${customVariantWord} de ${selectedProduct.manufacturer}`;
      } else {
        samePrincipleTitle = `Outras ${customVariantWord} deste produto`;
      }

      samePrincipleSubtitle = "Variações da mesma linha ou fabricante";

      const hasGroupingSlug =
        selectedProduct.groupingSlug &&
        selectedProduct.groupingSlug.trim() !== "";

      const getBaseTokens = (name: string) => {
        let n = normalize(name);
        n = n.replace(
          /\b(kit|l\d+p\d+|leve\s*\d+\s*pague|pack|promocional|combo)\b/g,
          "",
        );
        n = n.replace(
          /\b(\d+(?:[.,]\d+)?\s*(?:g|mg|ml|l|kg|un|unidades?))\b/g,
          "",
        );
        // Remove tamanhos de fralda
        n = n.replace(/\b(rn|p|m|g|gg|xg|xxg)\b/g, "");
        return n.split(" ").filter((w) => w.length > 2); // Palavras com mais de 2 letras
      };

      const getCommercialType = (name: string) => {
        const n = normalize(name);
        if (
          n.includes("kit") ||
          n.match(/l\d+p\d+/) ||
          n.match(/leve\s*\d+\s*pague/)
        )
          return "kit";
        return "unit";
      };

      const extractSizeOrVariant = (name: string, category: string) => {
        const n = name.toUpperCase();
        // Evitar conflito com "COM", "OU", etc.
        if (normalize(category).includes("fralda")) {
          const match = n.match(/\b(RN|P|M|G|GG|XG|XXG)\b/);
          if (match) return `Tam. ${match[1]}`;
        }
        const sizeMatch = n.match(
          /\b(\d+(?:[.,]\d+)?\s*(?:G|MG|ML|L|KG|UN|UNIDADES?))\b/,
        );
        if (sizeMatch) return sizeMatch[1];
        return "Variação";
      };

      const selectedTokens = getBaseTokens(selectedProduct.name);
      const selectedCT = getCommercialType(selectedProduct.name);
      const selectedPrice = selectedProduct.price;

      const possibleSuggestions = categoryRestrictedProducts
        .map((p) => {
          let score = 0;
          const isSameBrand =
            p.manufacturer &&
            selectedProduct.manufacturer &&
            p.manufacturer === selectedProduct.manufacturer;
          const isSamePrice = Math.abs(p.price - selectedPrice) < 0.01;
          const isSimilarPrice =
            p.price >= selectedPrice * 0.95 && p.price <= selectedPrice * 1.05;

          // Priority 0: Exact Grouping Slug match
          if (
            hasGroupingSlug &&
            p.groupingSlug === selectedProduct.groupingSlug
          ) {
            score += 1000;
          }

          // Priority 1: Similar Base Name (Size Grid / Line Variation)
          const pTokens = getBaseTokens(p.name);
          let tokenMatches = 0;
          selectedTokens.forEach((t) => {
            if (pTokens.includes(t)) tokenMatches++;
          });

          const requiredMatches = Math.min(2, selectedTokens.length);
          const isSameLine =
            tokenMatches >= requiredMatches && tokenMatches > 0;

          if (isSameLine) {
            score += tokenMatches * 10;
            score += 100; // Base presence bonus
          }

          // Priority 2: Cross-Selling Same Brand (Already same category because of Category filter)
          const isCrossSell = isSameBrand && !isSameLine;

          if (!isSameLine && !isCrossSell) {
            return null; // Don't suggest
          }

          if (isSameBrand) score += 10;

          // Formato Comercial
          const pCT = getCommercialType(p.name);
          if (pCT === selectedCT) {
            score += 50;
          }

          // Filtro de Assertividade (Preço idêntico = Mesma oferta de valor)
          if (isSamePrice) {
            score += 200; // Prioridade absurda
          } else if (isSimilarPrice) {
            score += 50;
          }

          // Se for cross-sell, precisa ser parecido no preço para não poluir
          if (!isSameLine && !isSimilarPrice) {
            return null;
          }

          let badge = p.variantAttribute;
          if (!badge) {
            if (isSameLine) badge = extractSizeOrVariant(p.name, p.category);
            else if (isCrossSell) badge = "Combinar";
            else badge = pCT === "kit" ? "Opção em Kit" : "Unidade Genérica";
          }

          return { ...p, suggestionBadge: badge, matchScore: score };
        })
        .filter(Boolean);

      samePrinciple = (possibleSuggestions as any[]).sort((a, b) => {
        const aValidImg = hasValidProductImage(a);
        const bValidImg = hasValidProductImage(b);
        if (aValidImg && !bValidImg) return -1;
        if (!aValidImg && bValidImg) return 1;
        if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
        return a.price - b.price;
      });
    }

    const fbtCounts: Record<string, number> = {};
    orders.forEach((order) => {
      if (order.items.some((item) => item.id === selectedProduct.id)) {
        order.items.forEach((item) => {
          if (item.id !== selectedProduct.id) {
            fbtCounts[item.id] = (fbtCounts[item.id] || 0) + 1;
          }
        });
      }
    });

    const isPediatric = (name: string, cat: string) => {
      const n = normalize(name + " " + cat);
      return (
        n.includes("infantil") ||
        n.includes("bebe") ||
        n.includes("pediatrico") ||
        n.includes("fralda")
      );
    };

    const selectedIsPediatric = isPediatric(
      selectedProduct.name,
      selectedProduct.category,
    );

    const TAG_AFFINITY = [
      {
        keywords: [
          "dipirona",
          "paracetamol",
          "dor",
          "febre",
          "analgesico",
          "ibuprofeno",
        ],
        affinities: [
          "vitamina c",
          "termometro",
          "antigripal",
          "gripe",
          "resfriado",
        ],
      },
      {
        keywords: [
          "antiacido",
          "laxante",
          "digestao",
          "estomago",
          "figado",
          "epocler",
          "eno",
          "digestivo",
        ],
        affinities: ["probiotico", "cha", "soro", "reidratante", "flora"],
      },
      {
        keywords: [
          "pasta",
          "dente",
          "creme dental",
          "higiene oral",
          "bucal",
          "colgate",
          "sorriso",
        ],
        affinities: [
          "fio dental",
          "enxaguante",
          "escova",
          "antisseptico bucal",
        ],
      },
      {
        keywords: [
          "absorvente",
          "intimo",
          "colica",
          "feminino",
          "mulher",
          "sempre livre",
          "intimus",
        ],
        affinities: [
          "sabonete intimo",
          "analgesico",
          "hidratante",
          "buscopan",
          "ponstan",
        ],
      },
      {
        keywords: [
          "barbear",
          "barba",
          "prestobarba",
          "gillette",
          "masculino",
          "homem",
        ],
        affinities: ["pos-barba", "desodorante", "shampoo", "men"],
      },
      {
        keywords: [
          "curativo",
          "gaze",
          "primeiros socorros",
          "band-aid",
          "atadura",
        ],
        affinities: [
          "antisseptico",
          "esparadrapo",
          "alcool",
          "merthiolate",
          "nebacetin",
        ],
      },
      {
        keywords: [
          "protetor solar",
          "dermocosmetico",
          "solar",
          "sundown",
          "nivea sun",
        ],
        affinities: [
          "hidratante facial",
          "agua micelar",
          "lip balm",
          "pos sol",
          "facial",
        ],
      },
    ];

    const prodNameCat = normalize(
      selectedProduct.name + " " + selectedProduct.category,
    );
    let activeAffinities: string[] = [];
    for (const mapping of TAG_AFFINITY) {
      if (mapping.keywords.some((k) => prodNameCat.includes(normalize(k)))) {
        activeAffinities.push(...mapping.affinities);
      }
    }

    let availableForSuggestion = otherProducts.filter(
      (p) => !samePrinciple.find((s) => s.id === p.id),
    );

    const isSelectedControlled = isControlledProduct(selectedProduct);

    if (!selectedIsPediatric) {
      availableForSuggestion = availableForSuggestion.filter(
        (p) => !isPediatric(p.name, p.category),
      );
    }

    if (isSelectedControlled) {
      availableForSuggestion = availableForSuggestion.filter(
        (p) => !isControlledProduct(p),
      );
    }

    const scoredProducts = availableForSuggestion.map((p) => {
      let score = 0;

      if (fbtCounts[p.id]) {
        score += fbtCounts[p.id] * 500; // Prioridade máxima para itens realmente comprados juntos
      }

      const pNameCat = normalize(p.name + " " + p.category);
      if (activeAffinities.some((aff) => pNameCat.includes(normalize(aff)))) {
        score += 100;
      }

      const affinityCategories =
        THERAPEUTIC_AFFINITY[selectedProduct.category] ||
        THERAPEUTIC_AFFINITY["Geral"] ||
        [];

      if (isSelectedControlled) {
        if (
          pNameCat.includes("higiene") ||
          pNameCat.includes("beleza") ||
          pNameCat.includes("perfumaria") ||
          pNameCat.includes("vitamina") ||
          pNameCat.includes("cuidados")
        ) {
          score += 50;
        }
      } else {
        if (p.category === selectedProduct.category) {
          score += 15;
        } else if (affinityCategories.includes(p.category)) {
          score += 25;
        }
      }

      const hasDiscount =
        p.promotionType === "DISCOUNT" &&
        p.originalPrice &&
        p.originalPrice > p.price;
      
      // Diminuímos o peso genérico de destaque/desconto para evitar que os mesmos produtos sempre vençam
      if (p.isFeatured) score += 40;
      if (hasDiscount) score += 30;

      score += (salesCounts[p.id] || 0) * 0.1;
      score += p.stock * 0.001;

      // Adiciona um fator pseudo-aleatório baseado no produto selecionado e no produto candidato.
      // Isso garante que a lista de sugestões (quando usa fallback) seja diferente para cada produto,
      // quebrando a repetição exata dos mesmos 10 produtos em destaque.
      const hashStr = String(selectedProduct.id) + String(p.id);
      let hash = 0;
      for (let i = 0; i < hashStr.length; i++) {
        hash = (hash << 5) - hash + hashStr.charCodeAt(i);
        hash |= 0;
      }
      const jitter = (Math.abs(hash) % 100) / 100; // 0.00 a 0.99
      score += jitter * 45; // Até 45 pontos de variabilidade

      return { product: p, score };
    });

    const sameCatProducts = scoredProducts
      .filter((sp) => sp.product.category === selectedProduct.category)
      .sort((a, b) => b.score - a.score);
    const diffCatProducts = scoredProducts
      .filter((sp) => sp.product.category !== selectedProduct.category)
      .sort((a, b) => b.score - a.score);

    const sameCatSuggestions = sameCatProducts.slice(0, 4);
    const diffCatSuggestions = diffCatProducts.slice(
      0,
      10 - sameCatSuggestions.length,
    );

    let mixedSuggestions = [...sameCatSuggestions, ...diffCatSuggestions].sort(
      (a, b) => {
        const hashStrA = String(selectedProduct.id) + String(a.product.id);
        const hashStrB = String(selectedProduct.id) + String(b.product.id);
        return hashStrA.localeCompare(hashStrB);
      },
    );

    let validSuggestions = mixedSuggestions.map((sp) => {
      let badge = "Aproveite";
      const hasDiscount =
        sp.product.promotionType === "DISCOUNT" &&
        sp.product.originalPrice &&
        sp.product.originalPrice > sp.product.price;

      if (sp.product.isFeatured) badge = "Oferta do Dia";
      else if (hasDiscount) badge = "Melhor Preço";
      else if (fbtCounts[sp.product.id]) badge = "Comprados Juntos";
      else if (sp.score >= 100) badge = "Recomendado";
      else if (salesCounts[sp.product.id] > 0) badge = "Mais Vendidos";

      return { ...sp.product, suggestionBadge: badge };
    });

    if (isSelectedControlled) {
      const topGeneral = availableForSuggestion
        .filter((p) => !validSuggestions.find((v) => v.id === p.id))
        .map((p) => ({
          product: p,
          sales: salesCounts[p.id] || 0,
          stock: p.stock,
        }))
        .sort((a, b) => {
          const hashStrA = String(selectedProduct.id) + String(a.product.id);
          const hashStrB = String(selectedProduct.id) + String(b.product.id);
          return b.sales - a.sales || b.stock - a.stock || hashStrA.localeCompare(hashStrB);
        })
        .slice(0, 10)
        .map((sp) => ({ ...sp.product, suggestionBadge: "Mais Vendidos" }));

      const selectedTop = topGeneral
        .sort((a, b) => {
          const hashStrA = String(selectedProduct.id) + String(a.id);
          const hashStrB = String(selectedProduct.id) + String(b.id);
          return hashStrA.localeCompare(hashStrB);
        })
        .slice(0, 2);
      validSuggestions = [...selectedTop, ...validSuggestions];
    }

    if (validSuggestions.length < 10) {
      const fallbackProducts = availableForSuggestion
        .filter((p) => !validSuggestions.find((v) => v.id === p.id))
        .filter((p) => {
          const nCat = normalize(p.category);
          return (
            nCat.includes("higiene") ||
            nCat.includes("beleza") ||
            nCat.includes("perfumaria")
          );
        })
        .map((p) => ({
          product: p,
          sales: salesCounts[p.id] || 0,
          stock: p.stock,
        }))
        .sort((a, b) => {
          const hashStrA = String(selectedProduct.id) + String(a.product.id);
          const hashStrB = String(selectedProduct.id) + String(b.product.id);
          return b.sales - a.sales || b.stock - a.stock || hashStrA.localeCompare(hashStrB);
        })
        .map((sp) => ({ ...sp.product, suggestionBadge: "Mais Vendidos" }));

      validSuggestions.push(...fallbackProducts);
    }

    const dedupeById = (list: any[]) => {
      const map = new Map<string, any>();
      for (const item of list) {
        if (item && item.id && isValidStoreProduct(item) && !map.has(item.id)) {
          map.set(item.id, item);
        }
      }
      return Array.from(map.values()).sort((a, b) => {
        const aValidImg = hasValidProductImage(a);
        const bValidImg = hasValidProductImage(b);
        if (aValidImg && !bValidImg) return -1;
        if (!aValidImg && bValidImg) return 1;
        return 0;
      });
    };

    return {
      samePrinciple: dedupeById(samePrinciple).slice(0, 5),
      samePrincipleTitle,
      samePrincipleSubtitle,
      otherSuggestions: dedupeById(validSuggestions).slice(0, 10),
      selectedInfo,
    };
  }, [selectedProduct, products, currentTenant, orders]);

  const licenseDays = useMemo(() => {
    if (!currentTenant?.licenseExpiration) return Infinity;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const exp = new Date(currentTenant.licenseExpiration);
    exp.setHours(0, 0, 0, 0);
    const diffTime = exp.getTime() - today.getTime();
    return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  }, [currentTenant]);

  // Sincronização dinâmica unificada de título, canonical, robots, Open Graph e JSON-LD
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;

    const setMeta = (attr: string, key: string, content: string) => {
      let el = document.querySelector(`meta[${attr}="${key}"]`);
      if (!el) {
        el = document.createElement("meta");
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute("content", content);
    };

    const setCanonical = (href: string) => {
      const existing = Array.from(document.querySelectorAll('link[rel="canonical"]')) as HTMLLinkElement[];
      existing.forEach((el, idx) => {
        if (idx > 0) el.remove();
      });
      let link = existing[0];
      if (!link) {
        link = document.createElement("link");
        link.rel = "canonical";
        document.head.appendChild(link);
      }
      link.href = href;
    };

    const pathname = window.location.pathname || "/";
    const lowerPath = pathname.toLowerCase();
    const search = window.location.search || "";
    const isProductSegmentPath = /\/produto\/[^/?#]+/i.test(lowerPath);
    const isExplicitPrivatePath =
      !isProductSegmentPath &&
      (lowerPath.startsWith("/admin") ||
        lowerPath.startsWith("/painel") ||
        lowerPath.startsWith("/super-admin") ||
        lowerPath.startsWith("/dashboard") ||
        lowerPath.startsWith("/login") ||
        lowerPath.startsWith("/auth") ||
        lowerPath.startsWith("/cadastro") ||
        lowerPath.startsWith("/checkout") ||
        lowerPath.startsWith("/cart") ||
        lowerPath.startsWith("/carrinho") ||
        lowerPath.startsWith("/meus-pedidos") ||
        lowerPath.startsWith("/conta") ||
        /\/(admin|painel|super-admin|dashboard|login|auth|cadastro|checkout|cart|carrinho|meus-pedidos|conta)(\/|$)/i.test(lowerPath));
    const isPublicStoreOrProductPath =
      !isExplicitPrivatePath &&
      (lowerPath.startsWith("/loja/") || lowerPath.startsWith("/produto/"));
    const isProductUrlPath = !isExplicitPrivatePath && isProductSegmentPath;
    const isPrivateOrCheckoutRoute =
      isExplicitPrivatePath ||
      view === ViewMode.CART ||
      (!isPublicStoreOrProductPath &&
        (view === ViewMode.LOGIN ||
          view === ViewMode.ADMIN_PHARMACY ||
          view === ViewMode.ADMIN_SUPER));

    if (storeNotFound) {
      document.title = "Loja não encontrada ou indisponível";
      setMeta("name", "robots", "noindex, nofollow");
      setMeta("name", "description", "Esta loja não está mais disponível.");
      return;
    }

    if (isPrivateOrCheckoutRoute) {
      setMeta("name", "robots", "noindex, nofollow");
      const cleanPath = pathname.replace(/\/+$/, "");
      setCanonical(`${CANONICAL_PUBLIC_ORIGIN}${cleanPath || ""}`);
      if (view === ViewMode.CART && currentTenant) {
        document.title = `Carrinho | ${currentTenant.name} | FarmaFlow`;
      } else if (!currentTenant) {
        document.title = "FarmaFlow - Farmácia e Perfumaria Online";
      }
      return;
    }

    if (currentTenant && currentTenant.name) {
      const isLicenseExpired =
        currentTenant.licenseExpiration &&
        new Date(currentTenant.licenseExpiration).getTime() < new Date().setHours(0, 0, 0, 0);
      const isStoreUnavailable = Boolean(currentTenant.isBlocked || isLicenseExpired);

      const neighborhood = String(currentTenant.neighborhood || "").trim();
      const city = String(currentTenant.city || "").trim();
      const state = String(currentTenant.state || "").trim();
      const loc = [neighborhood, city, state].filter(Boolean).join(" - ");
      const cityLabel = city || neighborhood;

      const cleanStoreUrl = getCanonicalStoreUrl(currentTenant, window.location.hostname);
      const hasSearchOrFilter = hasSearchOrFilterQueryParams(search);
      const urlParams = new URLSearchParams(search);
      const isRootAliasQuery =
        pathname === "/" &&
        Boolean(urlParams.get("store") || urlParams.get("loja") || urlParams.get("tenant") || urlParams.get("p"));
      const isDedicatedProductRoute = Boolean(
        (selectedProduct && selectedProduct.name) || isProductUrlPath
      );

      const robotsContent = isStoreUnavailable
        ? "noindex, nofollow"
        : isDedicatedProductRoute
          ? "index, follow"
          : hasSearchOrFilter || isRootAliasQuery
            ? "noindex, follow"
            : "index, follow";
      setMeta("name", "robots", robotsContent);

      const storeLogoUrl =
        currentTenant.logo && currentTenant.logo.startsWith("http")
          ? currentTenant.logo.replace(/^http:\/\//i, "https://")
          : `${CANONICAL_PUBLIC_ORIGIN}/api/v1/store/${encodeURIComponent(currentTenant.slug || currentTenant.id)}/logo.png`;

      if (selectedProduct && selectedProduct.name) {
        const effPrice =
          selectedProduct.promotionalPrice &&
          selectedProduct.promotionalPrice > 0 &&
          selectedProduct.promotionalPrice < selectedProduct.price
            ? selectedProduct.promotionalPrice
            : selectedProduct.price;
        const priceLabel = effPrice > 0 ? `R$ ${effPrice.toFixed(2).replace(".", ",")}` : "";
        const canonicalHref = getCanonicalProductUrl(currentTenant, selectedProduct, window.location.hostname);
        const pageTitle = `${selectedProduct.name} - Comprar na ${currentTenant.name}${cityLabel ? ` em ${cityLabel}` : ""} | FarmaFlow`;
        const desc = `Compre ${selectedProduct.name}${selectedProduct.presentation ? ` (${selectedProduct.presentation})` : ""} na ${currentTenant.name}${loc ? ` em ${loc}` : ""}${priceLabel ? ` por ${priceLabel}` : ""}. ${Number(selectedProduct.stock ?? 0) > 0 ? "Produto em estoque com entrega rápida" : "Consulte disponibilidade"} no FarmaFlow.`;
        const prodImg =
          selectedProduct.image && selectedProduct.image.startsWith("http")
            ? selectedProduct.image.replace(/^http:\/\//i, "https://")
            : storeLogoUrl;

        document.title = pageTitle;
        setCanonical(canonicalHref);
        setMeta("name", "description", desc);
        setMeta("property", "og:type", "product");
        setMeta("property", "og:title", pageTitle);
        setMeta("property", "og:description", desc);
        setMeta("property", "og:url", canonicalHref);
        setMeta("property", "og:image", prodImg);
        setMeta("property", "og:image:secure_url", prodImg);
        setMeta("property", "og:site_name", currentTenant.name);
        setMeta("name", "twitter:card", "summary_large_image");
        setMeta("name", "twitter:title", pageTitle);
        setMeta("name", "twitter:description", desc);
        setMeta("name", "twitter:image", prodImg);
      } else if (!isProductUrlPath) {
        const pageTitle = `${currentTenant.name}${loc ? ` (${loc})` : ""} - Farmácia Online & Delivery`;
        const desc =
          currentTenant.bannerSubtitle ||
          currentTenant.bannersubtitle ||
          currentTenant.bannerTitle ||
          currentTenant.bannertitle ||
          (loc
            ? `Peça medicamentos, perfumaria e receba em casa com entrega rápida em ${loc}. Compre online pelo WhatsApp.`
            : "Faça seu pedido online com rapidez e comodidade. Medicamentos, perfumaria e cuidados diários com tele-entrega direta no seu WhatsApp.");

        document.title = pageTitle;
        setCanonical(cleanStoreUrl);
        setMeta("name", "description", desc);
        setMeta("property", "og:type", "website");
        setMeta("property", "og:title", pageTitle);
        setMeta("property", "og:description", desc);
        setMeta("property", "og:url", cleanStoreUrl);
        setMeta("property", "og:image", storeLogoUrl);
        setMeta("property", "og:image:secure_url", storeLogoUrl);
        setMeta("property", "og:image:type", "image/png");
        setMeta("property", "og:image:width", "1200");
        setMeta("property", "og:image:height", "630");
        setMeta("property", "og:site_name", currentTenant.name);
        setMeta("name", "twitter:card", "summary_large_image");
        setMeta("name", "twitter:title", pageTitle);
        setMeta("name", "twitter:description", desc);
        setMeta("name", "twitter:image", storeLogoUrl);
      }

      if (storeLogoUrl) {
        const iconLink = document.querySelector('link[rel="icon"]') as HTMLLinkElement;
        if (iconLink) iconLink.href = storeLogoUrl;
        let appleIcon = document.querySelector('link[rel="apple-touch-icon"]') as HTMLLinkElement;
        if (appleIcon) {
          appleIcon.href = storeLogoUrl;
        } else {
          appleIcon = document.createElement("link");
          appleIcon.rel = "apple-touch-icon";
          appleIcon.href = storeLogoUrl;
          document.head.appendChild(appleIcon);
        }
      }
    } else if (isPublicStoreOrProductPath) {
      // Enquanto o tenant ainda está carregando em /loja/:slug ou /loja/:slug/produto/:productSlug, preserva title/canonical do SSR e mantém index, follow
      setMeta(
        "name",
        "robots",
        !isProductUrlPath && hasSearchOrFilterQueryParams(search) ? "noindex, follow" : "index, follow"
      );
    } else {
      document.title = "FarmaFlow - Farmácia e Perfumaria Online";
      setCanonical(CANONICAL_PUBLIC_ORIGIN);
      setMeta("name", "robots", hasSearchOrFilterQueryParams(search) ? "noindex, follow" : "index, follow");
    }
  }, [currentTenant, selectedProduct, view, seoLocationVersion, storeNotFound]);

  useEffect(() => {
    const init = async () => {
      setIsLoading(true);
      try {
        // Verificação de versão em background (com throttle de 5 minutos para não bloquear o carregamento inicial)
        (async () => {
          try {
            const VERSION_CHECK_TTL_MS = 5 * 60 * 1000;
            const lastCheck = Number(sessionStorage.getItem("ff_last_version_check") || "0");
            if (Date.now() - lastCheck < VERSION_CHECK_TTL_MS) return;
            sessionStorage.setItem("ff_last_version_check", String(Date.now()));

            const clientVersion = "3.0.5";
            const res = await fetch("/api/v1/version");
            if (res.ok) {
              const data = await res.json();
              if (data && data.version && data.version !== clientVersion) {
                console.log("[FarmaFlow Auto-Update]: Nova versão detectada, limpando caches...");
                if ("caches" in window) {
                  const keys = await caches.keys();
                  await Promise.all(keys.map((key) => caches.delete(key)));
                }
                if ("serviceWorker" in navigator) {
                  const registrations = await navigator.serviceWorker.getRegistrations();
                  for (const registration of registrations) {
                    await registration.unregister();
                  }
                }
                window.location.reload();
              }
            }
          } catch (versionError) {
            console.warn("Falha ao verificar versão:", versionError);
          }
        })();

        const hostname = window.location.hostname;
        const isMainDomain =
          hostname === "farmaflow.online" ||
          hostname === "www.farmaflow.online" ||
          hostname === "nexoia.online" ||
          hostname === "farmaflow.nexoia.online" ||
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname.includes("run.app");
        const path = window.location.pathname;
        const hasLojaSubpath =
          path.startsWith("/loja/") || path.includes("/loja");

        let targetTenant: PharmacyConfig | null = null;

        // Identifica subdomínio, domínio próprio, /loja/:slug ou query (?store/?loja/?p/?tenant)
        const parts = hostname.split(".");
        let extractedSubdomain = "";
        if (parts.length >= 3 && !hostname.includes("run.app")) {
          const firstPart = parts[0];
          if (
            firstPart !== "www" &&
            firstPart !== "app" &&
            firstPart !== "admin" &&
            firstPart !== "api" &&
            firstPart !== "portal" &&
            firstPart !== "farmaflow" &&
            firstPart !== "nexoia"
          ) {
            extractedSubdomain = firstPart;
          } else if (parts.length > 3) {
            const secondPart = parts[1];
            if (
              secondPart !== "www" &&
              secondPart !== "app" &&
              secondPart !== "admin" &&
              secondPart !== "api" &&
              secondPart !== "portal" &&
              secondPart !== "farmaflow" &&
              secondPart !== "nexoia"
            ) {
              extractedSubdomain = secondPart;
            }
          }
        }

        const params = new URLSearchParams(window.location.search);
        const queryParam =
          params.get("store") ||
          params.get("loja") ||
          params.get("p") ||
          params.get("tenant");
        const lojaMatch = path.match(/^\/loja\/([^/?#]+)/);
        const lojaParam = lojaMatch ? decodeURIComponent(lojaMatch[1]) : null;
        const targetSearch = queryParam || lojaParam;
        const isCustomStoreHost = !isMainDomain && !hostname.includes("run.app");
        const explicitStoreIdentifier =
          extractedSubdomain ||
          (isCustomStoreHost ? hostname : "") ||
          targetSearch ||
          "";

        const markStoreConfirmedNotFound = (missingId: string) => {
          clearLocalTenantCache(missingId, currentTenant?.id);
          setCurrentTenant(null);
          setProducts([]);
          setPromotions([]);
          setCoupons([]);
          setStoreNotFound(true);
          try {
            document.title = "Loja não encontrada ou indisponível";
            let robotsEl = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
            if (!robotsEl) {
              robotsEl = document.createElement("meta");
              robotsEl.setAttribute("name", "robots");
              document.head.appendChild(robotsEl);
            }
            robotsEl.setAttribute("content", "noindex, nofollow");
          } catch (_) {}
          setIsLoading(false);
        };

        // 1º: Validação estrita no servidor para qualquer URL pública de loja (subdomínio, domínio próprio ou /loja/:slug)
        if (explicitStoreIdentifier) {
          let resolution = await resolvePublicTenant(
            isCustomStoreHost ? hostname : explicitStoreIdentifier,
          );
          if (
            resolution.status === "not_found" &&
            isCustomStoreHost &&
            extractedSubdomain &&
            extractedSubdomain !== hostname
          ) {
            resolution = await resolvePublicTenant(extractedSubdomain);
          }

          if (resolution.status === "found") {
            setStoreNotFound(false);
            targetTenant = resolution.tenant;
          } else if (resolution.status === "not_found") {
            // Confirmado inexistente ou excluído pelo servidor (404/410): bloqueia imediatamente e limpa cache local
            markStoreConfirmedNotFound(explicitStoreIdentifier);
            return;
          } else {
            // Apenas em erro transitório de rede/5xx tenta fallback local resiliente para não derrubar lojas ativas
            const tenants = await getTenants();
            const cleanTarget = explicitStoreIdentifier
              .toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-z0-9]/g, "");
            targetTenant =
              tenants.find((t) => {
                const cleanSlug = (t.slug || "")
                  .toLowerCase()
                  .normalize("NFD")
                  .replace(/[\u0300-\u036f]/g, "")
                  .replace(/[^a-z0-9]/g, "");
                const cleanId = (t.id || "")
                  .toLowerCase()
                  .normalize("NFD")
                  .replace(/[\u0300-\u036f]/g, "")
                  .replace(/[^a-z0-9]/g, "");
                const cleanName = (t.name || "")
                  .toLowerCase()
                  .normalize("NFD")
                  .replace(/[\u0300-\u036f]/g, "")
                  .replace(/[^a-z0-9]/g, "");
                return (
                  t.id === explicitStoreIdentifier ||
                  t.slug === explicitStoreIdentifier ||
                  cleanSlug === cleanTarget ||
                  cleanId === cleanTarget ||
                  cleanName === cleanTarget ||
                  t.custom_domain === hostname
                );
              }) || null;
          }
        } else if (hostname.includes("run.app")) {
          const runAppRes = await resolvePublicTenant(hostname);
          if (runAppRes.status === "found") {
            setStoreNotFound(false);
            targetTenant = runAppRes.tenant;
          }
        }

        if (targetTenant) {
          const isLicenseExpired =
            targetTenant.licenseExpiration &&
            new Date(targetTenant.licenseExpiration).getTime() <
              new Date().setHours(0, 0, 0, 0);

          if (targetTenant.isBlocked || isLicenseExpired) {
            if (session.type === "GUEST") {
              setIsLoading(false);
              return;
            }
          }

          const cleanSlug = targetTenant.slug
            ? targetTenant.slug
                .toLowerCase()
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/[^a-z0-9\s-]/g, "")
                .trim()
                .replace(/\s+/g, "-")
            : targetTenant.id;
          sessionStorage.setItem("farmaflow_current_slug", cleanSlug);
          setCurrentTenant(targetTenant);

          const pathParam = window.location.pathname.replace(/^\//, "");
          const isAdminRoute =
            path === "/admin" ||
            path.startsWith("/admin/") ||
            pathParam === "admin" ||
            pathParam.startsWith("admin/");
          const isLoginRoute =
            path === "/login" ||
            path.startsWith("/login/") ||
            pathParam === "login" ||
            pathParam.startsWith("login/");

          if (isAdminRoute || isLoginRoute) {
            if (isLoginRoute || session.type === "GUEST") {
              setView(ViewMode.LOGIN);
              window.history.replaceState({ view: ViewMode.LOGIN, adminTab }, "");
            } else if (session.type === "SUPER_ADMIN") {
              setView(ViewMode.ADMIN_SUPER);
              window.history.replaceState({ view: ViewMode.ADMIN_SUPER, adminTab }, "");
            } else if (session.type === "PHARMACY_ADMIN") {
              const [prods, ords, promos, coups] = await Promise.all([
                getProductsByTenant(targetTenant.id, setProducts),
                getOrdersByTenant(targetTenant.id),
                getPromotionsByTenant(targetTenant.id, targetTenant.networkId),
                getCouponsByTenant(targetTenant.id, targetTenant.networkId),
              ]);
              setProducts(prods);
              applyFetchedOrders(targetTenant.id, ords);
              setPromotions(promos);
              setCoupons(coups);
              const targetTab = isChatOnlyRole(session.role) ? "chat" : adminTab;
              if (isChatOnlyRole(session.role)) setAdminTab("chat");
              setView(ViewMode.ADMIN_PHARMACY);
              window.history.replaceState({ view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab }, "");
            }
            setIsLoading(false);
            return;
          }

          setView(ViewMode.CATALOG);

          const [prods, promos, coups] = await Promise.all([
            getProductsByTenant(targetTenant.id, setProducts),
            getPromotionsByTenant(targetTenant.id, targetTenant.networkId),
            getCouponsByTenant(targetTenant.id, targetTenant.networkId),
          ]);
          setProducts(prods);
          setPromotions(promos);
          setCoupons(coups);
          setIsLoading(false);
          return;
        }

        if (isMainDomain && !hasLojaSubpath) {
          // É o PORTAL GLOBAL do SaaS. Limpar qualquer resquício de sub-loja em cache para isolar os contextos
          sessionStorage.removeItem("farmaflow_current_slug");
          setCurrentTenant(null);

          if (session.type !== "GUEST") {
            if (session.type === "SUPER_ADMIN") {
              setView(ViewMode.ADMIN_SUPER);
              window.history.replaceState(
                { view: ViewMode.ADMIN_SUPER, adminTab },
                "",
              );
            } else if (session.type === "PHARMACY_ADMIN") {
              // Carregar dados da loja gerenciada pelo proprietário autenticado
              const ownerTenantId = session.tenantId;
              if (ownerTenantId) {
                const tenants = await getTenants();
                const tenant = tenants.find((t) => t.id === ownerTenantId);
                if (tenant) {
                  setCurrentTenant(tenant);
                  const [prods, ords, promos, coups] = await Promise.all([
                    getProductsByTenant(tenant.id, setProducts),
                    getOrdersByTenant(tenant.id),
                    getPromotionsByTenant(tenant.id, tenant.networkId),
                    getCouponsByTenant(tenant.id, tenant.networkId),
                  ]);
                  setProducts(prods);
                  applyFetchedOrders(tenant.id, ords);
                  setPromotions(promos);
                  setCoupons(coups);
                }
              }
              const targetTab = isChatOnlyRole(session.role) ? "chat" : adminTab;
              if (isChatOnlyRole(session.role)) setAdminTab("chat");
              setView(ViewMode.ADMIN_PHARMACY);
              window.history.replaceState(
                { view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab },
                "",
              );
            }
          } else {
            setView(ViewMode.LOGIN);
            window.history.replaceState({ view: ViewMode.LOGIN, adminTab }, "");
          }
          setIsLoading(false);
          return; // Força a saída imediata do init()
        }

        // Se não existir na URL e não for hostname da loja, verificar se existe um slug ativo salvo no 'sessionStorage'
        const sessionSlug = sessionStorage.getItem("farmaflow_current_slug");
        if (sessionSlug) {
          const tenants = await getTenants();
          const tenant = tenants.find((t) => {
            const cleanSlug = t.slug
              ? t.slug
                  .toLowerCase()
                  .normalize("NFD")
                  .replace(/[\u0300-\u036f]/g, "")
                  .replace(/[^a-z0-9\s-]/g, "")
                  .trim()
                  .replace(/\s+/g, "-")
              : "";
            return (
              t.id === sessionSlug ||
              t.slug === sessionSlug ||
              cleanSlug === sessionSlug
            );
          });
          if (tenant) {
            const currentPathParam = window.location.pathname.replace(/^\//, "");
            const isAdminRoute =
              path === "/admin" ||
              path.startsWith("/admin/") ||
              currentPathParam === "admin" ||
              currentPathParam.startsWith("admin/");
            const isLoginRoute =
              path === "/login" ||
              path.startsWith("/login/") ||
              currentPathParam === "login" ||
              currentPathParam.startsWith("login/");

            if (isAdminRoute || isLoginRoute) {
              setCurrentTenant(tenant);
              if (isLoginRoute || session.type === "GUEST") {
                setView(ViewMode.LOGIN);
                window.history.replaceState({ view: ViewMode.LOGIN, adminTab }, "");
              } else if (session.type === "SUPER_ADMIN") {
                setView(ViewMode.ADMIN_SUPER);
                window.history.replaceState({ view: ViewMode.ADMIN_SUPER, adminTab }, "");
              } else if (session.type === "PHARMACY_ADMIN") {
                const [prods, ords, promos, coups] = await Promise.all([
                  getProductsByTenant(tenant.id, setProducts),
                  getOrdersByTenant(tenant.id),
                  getPromotionsByTenant(tenant.id, tenant.networkId),
                  getCouponsByTenant(tenant.id, tenant.networkId),
                ]);
                setProducts(prods);
                applyFetchedOrders(tenant.id, ords);
                setPromotions(promos);
                setCoupons(coups);
                const targetTab = isChatOnlyRole(session.role) ? "chat" : adminTab;
                if (isChatOnlyRole(session.role)) setAdminTab("chat");
                setView(ViewMode.ADMIN_PHARMACY);
                window.history.replaceState({ view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab }, "");
              }
              setIsLoading(false);
              return;
            }

            setCurrentTenant(tenant);
            setView(ViewMode.CATALOG);

            const targetSlug = getStoreSlug(tenant) || tenant.id;
            // Preservação de integridade: se não estiver no /loja/slug nem em rota de produto, força URL limpa sem barra final duplicada
            const currentSearch = window.location.search || "";
            if (
              window.location.pathname !== `/loja/${targetSlug}` &&
              !window.location.pathname.startsWith(`/loja/${targetSlug}/produto/`) &&
              !window.location.pathname.startsWith(`/produto/`)
            ) {
              window.history.replaceState(
                { view: ViewMode.CATALOG, adminTab: "dashboard" },
                "",
                `/loja/${targetSlug}${currentSearch}`,
              );
              notifySeoUrlChange();
            }

            const [prods, promos, coups] = await Promise.all([
              getProductsByTenant(tenant.id, setProducts),
              getPromotionsByTenant(tenant.id, tenant.networkId),
              getCouponsByTenant(tenant.id, tenant.networkId),
            ]);
            setProducts(prods);
            setPromotions(promos);
            setCoupons(coups);
            setIsLoading(false);
            return; // Força a saída do init() aqui, evitando q o restante interfira.
          }
        }

        const pathParam = window.location.pathname.replace(/^\//, "");

        let tenantIdentifier = "";
        const hostParts = hostname.split(".");

        if (
          hostParts.length >= 3 &&
          hostParts[0] !== "www" &&
          hostParts[0] !== "app" &&
          hostParts[0] !== "admin" &&
          hostParts[0] !== "api" &&
          hostParts[0] !== "portal" &&
          hostParts[0] !== "farmaflow" &&
          hostParts[0] !== "nexoia" &&
          !hostname.includes("run.app")
        ) {
          tenantIdentifier = hostParts[0];
        }

        if (!tenantIdentifier) {
          tenantIdentifier = pathParam.startsWith("loja/")
            ? pathParam.split("/")[1]
            : pathParam;
        }

        // Se a url for a raiz absoluta e já temos um tenant salvo em cache (PWA), carrega ele
        if (!tenantIdentifier && currentTenant) {
          tenantIdentifier = currentTenant.id;
        }

        const isAdminPath =
          pathParam === "admin" ||
          pathParam.startsWith("admin/") ||
          path === "/admin" ||
          path.startsWith("/admin/");
        const isLoginPath =
          pathParam === "login" ||
          pathParam.startsWith("login/") ||
          path === "/login" ||
          path.startsWith("/login/");

        if (isAdminPath || isLoginPath) {
          const tParam = params.get("tenant") || params.get("p");
          let adminTenant = currentTenant;
          if (!adminTenant && (tParam || session.type === "PHARMACY_ADMIN")) {
            const tenants = await getTenants();
            const searchId = tParam || (session.type === "PHARMACY_ADMIN" ? session.tenantId : null);
            if (searchId) {
              adminTenant = tenants.find((t) => {
                const cleanSlug = t.slug
                  ? t.slug
                      .toLowerCase()
                      .normalize("NFD")
                      .replace(/[\u0300-\u036f]/g, "")
                      .replace(/[^a-z0-9\s-]/g, "")
                      .trim()
                      .replace(/\s+/g, "-")
                  : "";
                return (
                  t.id === searchId ||
                  t.slug === searchId ||
                  cleanSlug === searchId
                );
              }) || null;
              if (adminTenant) {
                setCurrentTenant(adminTenant);
              }
            }
          }

          if (isLoginPath || session.type === "GUEST") {
            setView(ViewMode.LOGIN);
            window.history.replaceState({ view: ViewMode.LOGIN, adminTab }, "");
          } else if (session.type === "SUPER_ADMIN") {
            setView(ViewMode.ADMIN_SUPER);
            window.history.replaceState({ view: ViewMode.ADMIN_SUPER, adminTab }, "");
          } else if (session.type === "PHARMACY_ADMIN") {
            const targetId = adminTenant?.id || session.tenantId;
            if (targetId) {
              const [prods, ords, promos, coups] = await Promise.all([
                getProductsByTenant(targetId, setProducts),
                getOrdersByTenant(targetId),
                getPromotionsByTenant(targetId, adminTenant?.networkId),
                getCouponsByTenant(targetId, adminTenant?.networkId),
              ]);
              setProducts(prods);
              if (targetId) applyFetchedOrders(targetId, ords);
              setPromotions(promos);
              setCoupons(coups);
            }
            const targetTab = isChatOnlyRole(session.role) ? "chat" : adminTab;
            if (isChatOnlyRole(session.role)) setAdminTab("chat");
            setView(ViewMode.ADMIN_PHARMACY);
            window.history.replaceState({ view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab }, "");
          }
          setIsLoading(false);
          return;
        } else if (tenantIdentifier && tenantIdentifier !== "") {
          const fallbackRes = await resolvePublicTenant(tenantIdentifier);
          if (fallbackRes.status === "not_found") {
            markStoreConfirmedNotFound(tenantIdentifier);
            return;
          }
          let tenant: PharmacyConfig | null =
            fallbackRes.status === "found" ? fallbackRes.tenant : null;
          if (!tenant) {
            const tenants = await getTenants();
            tenant =
              tenants.find((t) => {
                const cleanSlug = t.slug
                  ? t.slug
                      .toLowerCase()
                      .normalize("NFD")
                      .replace(/[\u0300-\u036f]/g, "")
                      .replace(/[^a-z0-9\s-]/g, "")
                      .trim()
                      .replace(/\s+/g, "-")
                  : "";
                return (
                  t.id === tenantIdentifier ||
                  t.slug === tenantIdentifier ||
                  cleanSlug === tenantIdentifier ||
                  t.custom_domain === hostname
                );
              }) || null;
          }

          if (tenant) {
            setStoreNotFound(false);
            setCurrentTenant(tenant);

            const isLicenseExpired =
              tenant.licenseExpiration &&
              new Date(tenant.licenseExpiration).getTime() <
                new Date().setHours(0, 0, 0, 0);

            if (tenant.isBlocked || isLicenseExpired) {
              if (session.type === "GUEST") {
                setIsLoading(false);
                return;
              }
            }

            const [prods, promos, coups] = await Promise.all([
              getProductsByTenant(tenant.id, setProducts),
              getPromotionsByTenant(tenant.id, tenant.networkId),
              getCouponsByTenant(tenant.id, tenant.networkId),
            ]);
            setProducts(prods);
            setPromotions(promos);
            setCoupons(coups);

            if (
              session.type === "PHARMACY_ADMIN" &&
              session.tenantId === tenant.id
            ) {
              const ords = await getOrdersByTenant(tenant.id);
              applyFetchedOrders(tenant.id, ords);
            }

            setView(ViewMode.CATALOG);
            const currentFullUrl = window.location.pathname + (window.location.search || "");
            window.history.replaceState(
              { view: ViewMode.CATALOG, adminTab },
              "",
              currentFullUrl,
            );
          } else {
            console.warn(
              "Tenant não encontrado para o identificador:",
              tenantIdentifier,
            );
            if (session.type !== "GUEST") {
              setView(
                session.type === "SUPER_ADMIN"
                  ? ViewMode.ADMIN_SUPER
                  : ViewMode.ADMIN_PHARMACY,
              );
            } else if (hasLojaSubpath || path.startsWith("/produto/")) {
              markStoreConfirmedNotFound(tenantIdentifier);
              return;
            } else {
              setView(ViewMode.LOGIN);
            }
          }
        } else if (session.type !== "GUEST") {
          if (session.type === "SUPER_ADMIN") {
            setView(ViewMode.ADMIN_SUPER);
            window.history.replaceState(
              { view: ViewMode.ADMIN_SUPER, adminTab },
              "",
            );
          } else if (session.type === "PHARMACY_ADMIN" && currentTenant) {
            const [prods, ords, promos, coups] = await Promise.all([
              getProductsByTenant(currentTenant.id, setProducts),
              getOrdersByTenant(currentTenant.id),
              getPromotionsByTenant(currentTenant.id, currentTenant.networkId),
              getCouponsByTenant(currentTenant.id, currentTenant.networkId),
            ]);
            setProducts(prods);
            applyFetchedOrders(currentTenant.id, ords);
            setPromotions(promos);
            setCoupons(coups);
            const targetTab = isChatOnlyRole(session.role) ? "chat" : adminTab;
            if (isChatOnlyRole(session.role)) setAdminTab("chat");
            setView(ViewMode.ADMIN_PHARMACY);
            window.history.replaceState(
              { view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab },
              "",
            );
          }
        } else if (hasLojaSubpath || path.startsWith("/produto/")) {
          setView(ViewMode.CATALOG);
        } else {
          setView(ViewMode.LOGIN);
          window.history.replaceState({ view: ViewMode.LOGIN, adminTab }, "");
        }
      } catch (error) {
        console.error("Erro na inicialização:", error);
      } finally {
        setIsLoading(false);
      }
    };
    init();

    // Register Service Worker for Push Notifications with root scope '/' to cover all /loja/:slug routes
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((registration) => {
          console.log(
            "Service Worker registrado com sucesso no escopo:",
            registration.scope,
          );
        })
        .catch((error) => {
          console.error("Erro ao registrar Service Worker:", error);
        });
    }
  }, []);

  useEffect(() => {
    const primary = currentTenant?.primaryColor || "#059669";
    const secondary = currentTenant?.secondaryColor || primary;
    const accent = currentTenant?.accentColor || "#f59e0b";

    document.documentElement.style.setProperty("--brand-primary", primary);
    document.documentElement.style.setProperty(
      "--brand-primary-light",
      `${primary}1a`,
    );
    document.documentElement.style.setProperty("--brand-secondary", secondary);
    document.documentElement.style.setProperty("--brand-accent", accent);

    // Calculate contrast color
    const hexToRgb = (hex: string) => {
      const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
      return result
        ? {
            r: parseInt(result[1], 16),
            g: parseInt(result[2], 16),
            b: parseInt(result[3], 16),
          }
        : null;
    };

    const rgb = hexToRgb(primary);
    if (rgb) {
      // YIQ equation from http://24ways.org/2010/calculating-color-contrast
      const yiq = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000;
      const contrastColor = yiq >= 128 ? "#000000" : "#ffffff";
      document.documentElement.style.setProperty(
        "--brand-contrast",
        contrastColor,
      );
    } else {
      document.documentElement.style.setProperty("--brand-contrast", "#ffffff");
    }
  }, [currentTenant]);

  const handleUpdateProducts = async (newProducts: Product[]) => {
    if (!currentTenant) return;
    try {
      setProducts((prev) => {
        const updated = [...prev];
        newProducts.forEach((newItem) => {
          const idx = updated.findIndex((p) => p.id === newItem.id);
          if (idx > -1) updated[idx] = newItem;
          else updated.push(newItem);
        });
        return updated;
      });

      await saveProductsByTenant(currentTenant.id, newProducts);
    } catch (error: any) {
      console.error("Erro ao salvar produtos:", error);
      const reverted = await getProductsByTenant(currentTenant.id);
      setProducts(reverted);
      throw error;
    }
  };

  const handleProductsStateUpdate = (newProducts: Product[]) => {
    setProducts((prev) => {
      const updated = [...prev];
      newProducts.forEach((newItem) => {
        const idx = updated.findIndex((p) => p.id === newItem.id);
        if (idx > -1) updated[idx] = newItem;
        else updated.push(newItem);
      });
      // CORREÇÃO CRÍTICA: Limpa o cache localforage do tenant para garantir sincronia após importação
      if (currentTenant) {
        clearProductsCache(currentTenant.id).catch(console.error);
      }
      return updated;
    });
  };

  const handleProductDelete = async (productId: string) => {
    if (!currentTenant) {
      alert("Erro crítico: Empresa não identificada. Recarregue a página.");
      return;
    }
    if (!window.confirm("Tem certeza que deseja excluir este produto?")) return;
    try {
      await deleteProduct(productId);
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      // CORREÇÃO CRÍTICA: Limpa o cache localforage do tenant após exclusão
      await clearProductsCache(currentTenant.id).catch(console.error);
    } catch (error: any) {
      console.error("Erro completo:", error);
      alert(
        "Falha ao excluir produto: " + (error.message || "Tente novamente"),
      );
    }
  };

  const handleBulkProductDelete = async (productIds: string[]) => {
    if (!currentTenant) {
      alert("Erro crítico: Empresa não identificada. Recarregue a página.");
      return;
    }
    try {
      await deleteProducts(productIds);
      setProducts((prev) => prev.filter((p) => !productIds.includes(p.id)));
      // CORREÇÃO CRÍTICA: Limpa o cache localforage do tenant após exclusão em massa
      await clearProductsCache(currentTenant.id).catch(console.error);
    } catch (error: any) {
      alert("Erro na exclusão em massa: " + error.message);
      throw error;
    }
  };

  const handleDeleteTenant = async (tenantId: string) => {
    try {
      setIsLoading(true);
      await deleteTenant(tenantId);
      clearLocalTenantCache(null, tenantId);
      if (currentTenant?.id === tenantId) {
        setCurrentTenant(null);
        handleViewChange(ViewMode.LOGIN);
      }
    } catch (error: any) {
      alert("Erro ao excluir empresa: " + error.message);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdateConfig = async (updates: Partial<PharmacyConfig>) => {
    if (!currentTenant) {
      alert("Erro: Empresa não identificada.");
      return;
    }
    try {
      const safeUpdates: Partial<PharmacyConfig> = { ...updates };
      if (session.type !== "SUPER_ADMIN") {
        delete safeUpdates.pecLoyaltyEnabled;
        delete safeUpdates.pec_loyalty_enabled;
        delete safeUpdates.pecLoyaltyName;
        delete safeUpdates.pec_loyalty_name;
        delete safeUpdates.pecLoyaltyNotice;
        delete safeUpdates.pec_loyalty_notice;
        delete safeUpdates.deliveryHubEnabled;
        delete safeUpdates.delivery_hub_enabled;
        delete safeUpdates.deliverySlaMinutes;
        delete safeUpdates.delivery_sla_minutes;
      }
      const newConfig = { ...currentTenant, ...safeUpdates };
      tenantSoundConfigRef.current = {
        soundType: newConfig.notificationSound || "classic",
        volume: newConfig.notificationVolume ?? 0.5,
      };
      await saveTenant(newConfig);
      const allTenants = await getTenants();
      const freshConfig = allTenants.find((t) => t.id === newConfig.id);
      if (freshConfig) {
        setCurrentTenant(freshConfig);
      } else {
        setCurrentTenant(newConfig);
      }
    } catch (error: any) {
      console.error("Erro ao atualizar configuração:", error);
      throw error;
    }
  };

  const handleLogin = async (auth: AuthSession, tenant?: PharmacyConfig) => {
    const isSuspended =
      tenant &&
      (tenant.isBlocked === true || (tenant as any).isblocked === true);
    const isLicenseExpired =
      tenant &&
      tenant.licenseExpiration &&
      new Date(tenant.licenseExpiration).getTime() <
        new Date().setHours(0, 0, 0, 0);

    if (auth.type === "PHARMACY_ADMIN" && (isSuspended || isLicenseExpired)) {
      alert(
        isLicenseExpired
          ? "Sua licença expirou. Entre em contato com o suporte."
          : "Esta conta está suspensa. Entre em contato com o suporte do FarmaFlow.",
      );
      return;
    }

    if (auth.type === "SUPER_ADMIN") {
      const superAuth: AuthSession = {
        ...auth,
        isMatrixUser: true
      };
      setSession(superAuth);
      localStorage.setItem("ff_session", JSON.stringify(superAuth));
      setView(ViewMode.ADMIN_SUPER);
      window.history.pushState({ view: ViewMode.ADMIN_SUPER, adminTab }, "");
    } else if (auth.type === "PHARMACY_ADMIN" && tenant) {
      const isMaster = Boolean(tenant.isNetworkMaster);
      const roleStr = (auth.role || "").toLowerCase().trim();
      const isRestrictedRole = ["operador", "balconista", "atendente", "chat_agent", "chat_only", "atendente_chat", "atendente de chat", "delivery_manager", "courier", "farmaceutico", "caixa", "vendedor", "entregador", "gerente"].includes(roleStr);
      const isMatrizRole = roleStr === "matriz" || roleStr === "admin_matriz" || roleStr === "network_admin" || roleStr === "master" || roleStr === "super_admin";
      const isMasterUser = !isRestrictedRole && (isMatrizRole || (isMaster && (roleStr === "owner" || roleStr === "admin" || !roleStr)) || Boolean(auth.isMatrixUser));
      const masterTenantId = isMasterUser ? (isMaster ? tenant.id : (tenant.networkId || auth.masterTenantId)) : undefined;

      const enrichedAuth: AuthSession = {
        ...auth,
        isMatrixUser: isMasterUser,
        masterTenantId: masterTenantId,
        originalTenantId: tenant.id
      };
      setSession(enrichedAuth);
      localStorage.setItem("ff_session", JSON.stringify(enrichedAuth));

      const isChatOnlyLogin = isChatOnlyRole(roleStr);
      const isDeliveryMgrLogin = isDeliveryManagerRole(roleStr);
      const isCourierLogin = isCourierRole(roleStr);
      const targetTab = isChatOnlyLogin
        ? "chat"
        : isDeliveryMgrLogin
          ? "delivery-hub"
          : isCourierLogin
            ? "courier-panel"
            : adminTab;
      if (isChatOnlyLogin || isDeliveryMgrLogin || isCourierLogin) {
        setAdminTab(targetTab);
        localStorage.setItem("ff_admin_tab", targetTab);
      }

      setCurrentTenant(tenant);
      localStorage.setItem("ff_tenant", JSON.stringify(tenant));
      if (isDeliveryMgrLogin || isCourierLogin) {
        setView(ViewMode.ADMIN_PHARMACY);
        window.history.pushState(
          { view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab },
          "",
        );
      } else {
        setIsLoading(true);
        try {
          const [prods, ords, promos, coups] = await Promise.all([
            getProductsByTenant(tenant.id, setProducts),
            getOrdersByTenant(tenant.id),
            getPromotionsByTenant(tenant.id, tenant.networkId),
            getCouponsByTenant(tenant.id, tenant.networkId),
          ]);
          setProducts(prods);
          applyFetchedOrders(tenant.id, ords);
          setPromotions(promos);
          setCoupons(coups);
          setView(ViewMode.ADMIN_PHARMACY);
          window.history.pushState(
            { view: ViewMode.ADMIN_PHARMACY, adminTab: targetTab },
            "",
          );
        } catch (error) {
          console.error("Erro ao carregar dados do tenant:", error);
        } finally {
          setIsLoading(false);
        }
      }
    }
  };

  const abortControllerRef = React.useRef<AbortController | null>(null);

  const handleAccessTenant = async (tenant: PharmacyConfig) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    resetOrderMonitorState(tenant.id);
    setProducts([]);
    setOrders([]);
    setPromotions([]);
    setCoupons([]);

    if (session?.type === "SUPER_ADMIN") {
      const targetMasterId = tenant.isNetworkMaster
        ? tenant.id
        : (tenant.networkId && tenant.networkId.trim() !== "" ? tenant.networkId.trim() : undefined);
      setSession((prev) => {
        if (!prev || prev.type !== "SUPER_ADMIN") return prev;
        const updated: AuthSession = {
          ...prev,
          masterTenantId: targetMasterId,
          originalTenantId: tenant.id,
        };
        localStorage.setItem("ff_session", JSON.stringify(updated));
        return updated;
      });
    }

    setCurrentTenant(tenant);
    localStorage.setItem("ff_tenant", JSON.stringify(tenant));
    setIsSwitchingTenant(true);
    setView(ViewMode.ADMIN_PHARMACY); // Set view immediately so skeleton renders
    window.history.pushState({ view: ViewMode.ADMIN_PHARMACY, adminTab }, "");

    try {
      const [prods, ords, promos, coups] = await Promise.all([
        getProductsByTenant(
          tenant.id,
          (newProds) => {
            if (!abortController.signal.aborted) setProducts(newProds);
          },
          false,
          abortController.signal,
        ),
        getOrdersByTenant(tenant.id),
        getPromotionsByTenant(tenant.id, tenant.networkId),
        getCouponsByTenant(tenant.id, tenant.networkId),
      ]);

      if (abortController.signal.aborted) return;

      setProducts(prods);
      applyFetchedOrders(tenant.id, ords);
      setPromotions(promos);
      setCoupons(coups);
    } catch (error: any) {
      if (error.message === "AbortError" || error.name === "AbortError") {
        console.log("Requisição cancelada (mudou de empresa).");
        return;
      }
      console.error("Erro ao acessar tenant:", error);
      setProducts([]);
      setOrders([]);
      setPromotions([]);
      setCoupons([]);
    } finally {
      if (!abortController.signal.aborted) {
        setIsSwitchingTenant(false);
      }
    }
  };

  const addToCart = (
    product: Product,
    isMainProduct: boolean = false,
    showGlobalToast: boolean = true,
    quantityToAdd: number = 1,
  ) => {
    if (!isValidStoreProduct(product)) return alert("Produto indisponível no momento.");
    if (product.stock <= 0) return alert("Produto esgotado!");
    const qty = Math.max(1, quantityToAdd);
    setCart((prev) => {
      const existing = prev.find((i) => i.id === product.id);
      if (existing) {
        const targetQty = existing.quantity + qty;
        if (targetQty > product.stock) {
          alert("Quantidade máxima em estoque atingida.");
          return prev.map((i) =>
            i.id === product.id ? { ...i, quantity: product.stock } : i,
          );
        }
        return prev.map((i) =>
          i.id === product.id ? { ...i, quantity: targetQty } : i,
        );
      }
      const initialQty = Math.min(qty, product.stock);
      return [...prev, { ...product, quantity: initialQty }];
    });

    if (isMainProduct) {
      setShowAddedFeedback(true);
      setTimeout(() => setShowAddedFeedback(false), 2000);
    } else if (showGlobalToast) {
      setGlobalToast(
        qty > 1
          ? `${qty} unidades adicionadas ao carrinho!`
          : "Produto adicionado ao carrinho!"
      );
      setTimeout(() => setGlobalToast(null), 2000);
    }

    // Auto-renovação silenciosa (quando granted) ou convite discreto não-bloqueante (quando default)
    if (
      typeof window !== "undefined" &&
      currentTenant?.id &&
      "Notification" in window &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    ) {
      if (Notification.permission === "granted") {
        void silentSyncPushSubscription(currentTenant.id);
      } else if (Notification.permission === "default") {
        try {
          const dismissed = sessionStorage.getItem(
            `ff_push_optin_dismissed_cart_${currentTenant.id}`,
          );
          if (!dismissed) {
            setPushOptInContext("cart");
          }
        } catch {
          setPushOptInContext("cart");
        }
      }
    }
  };

  const updateCartQuantity = (id: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.id === id) {
            const newQty = item.quantity + delta;
            if (newQty > item.stock) return item;
            return { ...item, quantity: Math.max(0, newQty) };
          }
          return item;
        })
        .filter((item) => item.quantity > 0),
    );
  };

  const finalizeOrder = async (
    customer: CustomerInfo,
    proposedTotal: number,
    appliedCoupon?: CouponRule,
    couponDiscount: number = 0,
    calculatedDeliveryFee: number = 0,
    deliveryMode: "delivery" | "pickup" = "delivery",
    uploadedPrescriptionUrl?: string | null,
  ): Promise<OrderCompletionReceipt | undefined> => {
    if (!currentTenant) return;
    try {
      const newId = Math.random().toString(36).substr(2, 9).toUpperCase();
      let validatedTotal = 0;
      const itemLineTotals: number[] = [];
      const cleanItems = cart.map((item) => {
        const { image, ...rest } = item;
        const itemTotal = calculateItemTotal(item, promotions, matrizProducts, currentTenant?.id, cart);
        itemLineTotals.push(itemTotal);
        validatedTotal += itemTotal;
        const promoDetails = calculateItemPromotionDetails(item, promotions, matrizProducts, currentTenant?.id, cart);
        return {
          ...rest,
          appliedPromotionId: promoDetails.promotionId,
          promotionDiscount: promoDetails.discount,
        };
      });

      // Rigid checkout validation
      let finalCouponDiscount = couponDiscount;
      if (
        appliedCoupon?.couponScope === "GLOBAL" &&
        appliedCoupon?.minPurchaseValue
      ) {
        const minPurchase = Number(appliedCoupon?.minPurchaseValue || 0);
        if (validatedTotal < minPurchase) {
          finalCouponDiscount = 0;
        }
      }

      // Calculate delivery fee
      let deliveryFee = calculatedDeliveryFee;
      if (currentTenant.deliverySettings?.enabled && customer.address) {
        const minFree = currentTenant.deliverySettings.minOrderForFreeDelivery || 0;
        if (minFree > 0 && validatedTotal >= minFree) {
          deliveryFee = 0;
        }
      }

      const cleanPecCpf = sanitizeCpf(customer.cpf);
      const isPecRequestedForOrder =
        currentTenant.pecLoyaltyEnabled === true &&
        Boolean(customer.pecLoyaltyRequested) &&
        isValidCpf(cleanPecCpf);

      const sanitizedCustomer: CustomerInfo = {
        ...customer,
        ...(isPecRequestedForOrder
          ? { cpf: cleanPecCpf, pecLoyaltyRequested: true }
          : { cpf: undefined, pecLoyaltyRequested: false }),
      };

      const newOrder: Order = {
        id: newId,
        tenantId: currentTenant.id,
        items: cleanItems as CartItem[],
        customer: sanitizedCustomer,
        total: Math.max(0, validatedTotal - finalCouponDiscount + deliveryFee),
        date: new Date().toISOString(),
        status: "pending",
        appliedCoupon:
          finalCouponDiscount > 0 ? appliedCoupon?.code : undefined,
        couponDiscount: finalCouponDiscount,
        deliveryMode,
        receiptFile: uploadedPrescriptionUrl || undefined,
        origin: getStoredOrderOrigin(),
        customerCpf: isPecRequestedForOrder ? cleanPecCpf : undefined,
        customer_cpf: isPecRequestedForOrder ? cleanPecCpf : undefined,
        pecLoyaltyRequested: isPecRequestedForOrder,
        pec_loyalty_requested: isPecRequestedForOrder,
      };

      const saveResult = await saveOrderByTenant(currentTenant.id, newOrder, {
        deliveryFee,
        itemLineTotals,
      });
      const resolvedCustomer: CustomerInfo = saveResult?.customer
        ? {
            ...sanitizedCustomer,
            ...saveResult.customer,
            useSavedCustomerData: false,
            maskedFields: undefined,
            ...(isPecRequestedForOrder
              ? { cpf: cleanPecCpf, pecLoyaltyRequested: true }
              : { cpf: undefined, pecLoyaltyRequested: false }),
          }
        : sanitizedCustomer;

      const persistedOrder: Order = {
        ...newOrder,
        customer: resolvedCustomer,
      };

      knownOrderIdsRef.current.add(persistedOrder.id);
      setOrders((prev) => [persistedOrder, ...prev]);

      if (uploadedPrescriptionUrl) {
        fetch(`/api/v1/store/${currentTenant.id}/prescriptions/link`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileUrl: uploadedPrescriptionUrl,
            orderId: newId,
          })
        }).catch(err => console.error("Could not link prescription to order:", err));
      }

      let msg = `*🆕 PEDIDO #${newId}*\n`;
      msg += `🏪 *${currentTenant.name}*\n`;
      msg += `📅 ${new Date().toLocaleString("pt-BR")}\n\n`;
      if (uploadedPrescriptionUrl) {
        msg += `⚠️ *ATENÇÃO: CONTÉM RECEITA MÉDICA*\n`;
        msg += `Verifique a receita no painel administrativo.\n\n`;
      }
      msg += `────────────────\n`;
      msg += `*👤 DADOS DO CLIENTE*\n`;
      msg += `*Nome:* ${resolvedCustomer.name}\n`;
      msg += `*Tel:* ${resolvedCustomer.phone}\n`;
      if (isPecRequestedForOrder) {
        const pecProgramName =
          String(currentTenant.pecLoyaltyName || "").trim() ||
          DEFAULT_PEC_LOYALTY_NAME;
        msg += `\n🏷️ *FIDELIDADE / PEC SOLICITADO*\n`;
        msg += `Programa: ${pecProgramName}\n`;
        msg += `CPF: ${formatCpf(cleanPecCpf)}\n`;
        msg += `⚠️ _Aplicar desconto PEC no sistema (Alpha7) e confirmar o valor final atualizado antes da entrega._\n`;
      }
      msg += `\n`;

      if (deliveryMode === 'pickup') {
        msg += `*📍 RETIRADA NA LOJA*\n`;
        msg += `O cliente irá retirar o pedido no balcão.\n`;
        if (currentTenant.fullAddress) {
          msg += `*Endereço de Retirada:* ${currentTenant.fullAddress}\n`;
        }
        msg += `\n────────────────\n`;
      } else if (resolvedCustomer.address) {
        msg += `*📍 ENTREGA*\n`;
        msg += `${resolvedCustomer.address}${resolvedCustomer.addressNumber ? `, ${resolvedCustomer.addressNumber}` : ""}\n`;
        if (resolvedCustomer.complement) msg += `*Comp:* ${resolvedCustomer.complement}\n`;
        msg += `${resolvedCustomer.neighborhood} - ${resolvedCustomer.city}\n`;

        const mapLocationUrl =
          resolvedCustomer.locationUrl ||
          (resolvedCustomer.address &&
          !resolvedCustomer.address.includes("*") &&
          resolvedCustomer.city
            ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                [
                  resolvedCustomer.address,
                  resolvedCustomer.addressNumber,
                  resolvedCustomer.neighborhood,
                  resolvedCustomer.city,
                ]
                  .filter((part) => String(part || "").trim().length > 0)
                  .join(", "),
              )}`
            : "");
        if (mapLocationUrl) {
          msg += `\n🗺️ *Ver no Mapa:*\n${mapLocationUrl}\n`;
        }
        msg += `\n────────────────\n`;
      }

      msg += `*🛒 PRODUTOS*\n\n`;

      cart.forEach((item) => {
        const itemTotal = calculateItemTotal(item, promotions, matrizProducts, currentTenant?.id, cart).toFixed(2);
        msg += `*${item.quantity}x ${item.name}*\n`;
        if (item.internalCode) msg += `   🏷️ Ref: ${item.internalCode}\n`;
        msg += `   💲 R$ ${itemTotal}\n\n`;
      });

      msg += `────────────────\n`;
      if (appliedCoupon) {
        msg += `*🏷️ CUPOM APLICADO: ${appliedCoupon.code}*\n`;
      }
      if (currentTenant.deliverySettings?.enabled && resolvedCustomer.address) {
        let feeDisplay = "Grátis";
        if (deliveryFee === -1) {
          feeDisplay = "A combinar";
        } else if (deliveryFee > 0) {
          feeDisplay = `R$ ${deliveryFee.toFixed(2)}`;
        }
        msg += `*🚚 Taxa de Entrega:* ${feeDisplay}\n`;
      }
      msg += `*💰 TOTAL: R$ ${persistedOrder.total.toFixed(2)}*\n`;
      msg += `💳 *Pagamento:* ${resolvedCustomer.paymentMethod}\n`;
      if (resolvedCustomer.changeFor) msg += `💵 *Troco para:* ${resolvedCustomer.changeFor}\n`;

      const pharmacyDigits = currentTenant.whatsapp.replace(/\D/g, "");
      const pharmacyNumber = pharmacyDigits.startsWith("55") && pharmacyDigits.length >= 12
        ? pharmacyDigits
        : `55${pharmacyDigits}`;
      const whatsappSendUrl = `https://api.whatsapp.com/send?phone=${pharmacyNumber}&text=${encodeURIComponent(msg)}`;
      const whatsappChatUrl = `https://api.whatsapp.com/send?phone=${pharmacyNumber}`;
      const whatsappAutoSent = Boolean(saveResult?.whatsappAutoSent);

      setCart([]);

      // Convite discreto pós-pedido (quando default) ou auto-renovação silenciosa (quando granted)
      if (
        typeof window !== "undefined" &&
        currentTenant?.id &&
        "Notification" in window &&
        "serviceWorker" in navigator &&
        "PushManager" in window
      ) {
        if (Notification.permission === "granted") {
          void silentSyncPushSubscription(currentTenant.id);
        } else if (Notification.permission === "default") {
          try {
            const dismissedPostOrder = sessionStorage.getItem(
              `ff_push_optin_dismissed_order_${currentTenant.id}`,
            );
            if (!dismissedPostOrder) {
              setPushOptInContext("order_complete");
            }
          } catch {
            setPushOptInContext("order_complete");
          }
        }
      }

      return {
        orderId: newId,
        whatsappAutoSent,
        whatsappMessage: msg,
        pharmacyNumber,
        whatsappSendUrl,
        whatsappChatUrl,
        customerName: resolvedCustomer.name,
        customerPhone: resolvedCustomer.phone,
        total: persistedOrder.total,
      };
    } catch (error: any) {
      console.error("Erro ao finalizar pedido:", error);
      alert(`Erro ao finalizar pedido.`);
      return undefined;
    }
  };

  const handleUpdateOrderStatus = async (
    orderId: string,
    newStatus: OrderStatus,
  ) => {
    if (!currentTenant) return;
    const order = orders.find((o) => o.id === orderId);
    if (!order) return;
    const oldStatus = order.status;
    if (oldStatus === newStatus) return;

    try {
      const nowIso = new Date().toISOString();
      const updatedOrder: Order =
        newStatus === "delivered"
          ? {
              ...order,
              status: "delivered",
              entregaFinalizada: true,
              entrega_finalizada: true,
              deliveryStatus: "delivered",
              delivery_status: "delivered",
              deliveredAt: order.deliveredAt || order.delivered_at || nowIso,
              delivered_at: order.deliveredAt || order.delivered_at || nowIso,
              customer: {
                ...(order.customer as any),
                _deliveryHub: {
                  ...((order.customer as any)?._deliveryHub || {}),
                  deliveryStatus: "DELIVERED",
                  deliveredAt: order.deliveredAt || order.delivered_at || nowIso,
                },
              } as any,
            }
          : { ...order, status: newStatus };

      if (newStatus === "cancelled" && oldStatus !== "cancelled") {
        const stockChanges: Product[] = [];
        const nextProducts = [...products];

        for (const item of order.items) {
          const pIndex = nextProducts.findIndex((p) => p.id === item.id);
          if (pIndex !== -1) {
            const updatedProd = {
              ...nextProducts[pIndex],
              stock: Number(nextProducts[pIndex].stock) + item.quantity,
            };
            nextProducts[pIndex] = updatedProd;
            stockChanges.push(updatedProd);
          }
        }

        if (stockChanges.length > 0) {
          setProducts(nextProducts);
          // Atualiza o estoque de imediato (substitui local + supabase)
          await saveProductsByTenant(currentTenant.id, stockChanges);
        }

        // Atualiza o pedido depois que o estoque foi atualizado com sucesso
        await saveOrdersByTenant(currentTenant.id, [updatedOrder]);
      } else {
        await saveOrdersByTenant(currentTenant.id, [updatedOrder]);
      }

      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? updatedOrder : o)),
      );

      // --- AUTOMAÇÃO WHATSAPP API MOVIDA PARA AdminOrderManager ---
    } catch (error: any) {
      console.error(error);
      alert("Erro ao remover/atualizar status do pedido: " + error.message);
    }
  };

  const handleUpdateOrder = async (
    orderId: string,
    updatedData: Partial<Order>,
  ) => {
    if (!currentTenant) return;
    const oldOrder = orders.find((o) => o.id === orderId);
    if (!oldOrder) return;
    const updatedOrder = { ...oldOrder, ...updatedData };

    try {
      await saveOrdersByTenant(currentTenant.id, [updatedOrder]);
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? updatedOrder : o)),
      );

      // Se o status estiver sendo atualizado manualmente via handleUpdateOrder
      // A notificação de whatsapp agora é feita direto no AdminOrderManager.
    } catch (error: any) {
      alert("Erro ao atualizar pedido.");
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    if (!currentTenant) return;
    try {
      await deleteOrder(orderId);
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
    } catch (error: any) {
      alert(`Erro ao excluir.`);
    }
  };

  const handleCleanupOldOrders = async () => {
    if (!currentTenant) return;
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const toDelete = orders.filter((o) => new Date(o.date) < thirtyDaysAgo);
    if (toDelete.length === 0) return alert("Sem pedidos antigos.");
    if (!confirm(`Excluir ${toDelete.length} pedidos?`)) return;
    try {
      for (const order of toDelete) await deleteOrder(order.id);
      setOrders((prev) =>
        prev.filter((o) => new Date(o.date) >= thirtyDaysAgo),
      );
    } catch (e: any) {
      alert("Erro na limpeza.");
    }
  };

  if (isLoading) {
    if (view === ViewMode.CATALOG) {
      // Render a skeleton matching the Storefront layout
      return (
        <div className="min-h-screen bg-[#fcfdfe]">
          {/* Navbar Skeleton */}
          <div className="sticky top-0 z-40 bg-white/80 backdrop-blur-3xl border-b border-gray-100/50 shadow-sm">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between">
              <div className="w-32 h-8 bg-gray-100 rounded-xl animate-pulse"></div>
              <div className="w-20 h-10 bg-gray-100 rounded-2xl animate-pulse"></div>
            </div>
          </div>
          {/* Hero Skeleton */}
          <div className="pt-10 pb-8 px-4 max-w-7xl mx-auto">
            <div className="w-1/2 h-8 bg-gray-100 rounded-lg animate-pulse mb-4"></div>
            <div className="w-1/4 h-5 bg-gray-50 rounded-md animate-pulse"></div>
            {/* Search Bar Skeleton */}
            <div className="mt-8 w-full h-14 bg-gray-100 rounded-3xl animate-pulse max-w-3xl"></div>
          </div>
          {/* Category/Products Skeleton */}
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="flex gap-4 overflow-x-hidden mb-10">
              <div className="w-24 h-10 bg-gray-100 rounded-full animate-pulse"></div>
              <div className="w-24 h-10 bg-gray-100 rounded-full animate-pulse"></div>
              <div className="w-24 h-10 bg-gray-100 rounded-full animate-pulse"></div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
                <div
                  key={i}
                  className="bg-white border border-gray-100 rounded-3xl p-4 h-64 flex flex-col animate-pulse"
                >
                  <div className="w-full h-32 bg-gray-50 rounded-2xl mb-4"></div>
                  <div className="w-3/4 h-4 bg-gray-100 rounded mb-2"></div>
                  <div className="w-1/2 h-4 bg-gray-100 rounded mt-auto"></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <Loader2 size={48} className="animate-spin text-brand" />
      </div>
    );
  }

  if (storeNotFound) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md w-full bg-white p-10 rounded-[2.5rem] shadow-2xl border border-slate-100 text-center space-y-6">
          <div className="w-20 h-20 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto">
            <ShieldAlert size={42} />
          </div>
          <div className="space-y-2.5">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Esta loja não está mais disponível
            </h1>
            <p className="text-slate-500 text-sm font-medium leading-relaxed">
              O endereço acessado não corresponde a nenhuma farmácia ativa no FarmaFlow no momento.
            </p>
          </div>
          <a
            href="https://farmaflow.online"
            className="inline-block w-full py-4 bg-slate-900 text-white rounded-2xl font-bold text-base hover:bg-slate-800 active:scale-95 transition-all shadow-lg shadow-slate-200"
          >
            Ir para FarmaFlow
          </a>
        </div>
      </div>
    );
  }

  const isCurrentTenantBlocked =
    currentTenant &&
    (currentTenant.isBlocked === true ||
      (currentTenant as any).isblocked === true);
  const isLicenseExpiredActive =
    currentTenant &&
    currentTenant.licenseExpiration &&
    new Date(currentTenant.licenseExpiration).getTime() <
      new Date().setHours(0, 0, 0, 0);

  if (
    (isCurrentTenantBlocked || isLicenseExpiredActive) &&
    session.type !== "SUPER_ADMIN"
  ) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-6">
        <div className="max-w-md w-full bg-white p-12 rounded-[3.5rem] shadow-2xl text-center space-y-8 animate-in zoom-in-95">
          <div className="w-24 h-24 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto animate-pulse">
            <ShieldAlert size={48} />
          </div>
          <div className="space-y-3">
            <h1 className="text-3xl font-black text-gray-900 tracking-tight">
              {isLicenseExpiredActive ? "Licença Expirada" : "Loja Suspensa"}
            </h1>
            <p className="text-gray-500 font-medium leading-relaxed">
              {isLicenseExpiredActive
                ? "O período de uso deste sistema terminou. Renove sua assinatura para continue operando."
                : "Esta drogaria está temporariamente indisponível no catálogo FarmaFlow."}
            </p>
          </div>
          <button
            onClick={() => handleViewChange(ViewMode.LOGIN)}
            className="w-full py-5 bg-gray-900 text-white rounded-[2rem] font-black text-lg active:scale-95 transition-all shadow-xl shadow-gray-200"
          >
            Voltar ao Início
          </button>
        </div>
      </div>
    );
  }

  const isFullAccess =
    session.role === "admin" ||
    session.role === "owner" ||
    session.role === "gerente" ||
    session.type === "SUPER_ADMIN" ||
    !session.role;
  const isDeliverer = session.role === "entregador";
  const isChatWorkspace =
    view === ViewMode.ADMIN_PHARMACY &&
    !isDeliveryManagerUser &&
    !isCourierUser &&
    (adminTab === "chat" || isChatOnlyUser) &&
    Boolean(currentTenant?.isChatEnabled);

  return (
    <>
      <div className={isChatWorkspace ? "h-screen h-[100dvh] max-h-[100dvh] overflow-hidden overscroll-none flex flex-col bg-[#fcfdfe]" : "min-h-screen bg-[#fcfdfe]"}>
        <Toaster position="top-right" richColors />
        {view !== ViewMode.LOGIN && view !== ViewMode.CATALOG && (
          <Navbar
            currentView={view}
            onViewChange={handleViewChange}
            cartCount={cart.reduce((a, c) => a + c.quantity, 0)}
            config={
              currentTenant ||
              ({
                name: "FarmaFlow",
                whatsapp: "",
                primaryColor: "#059669",
                id: "",
              } as PharmacyConfig)
            }
            session={session}
            onToggleSidebar={
              !isCourierUser && (view === ViewMode.ADMIN_PHARMACY || view === ViewMode.ADMIN_SUPER)
                ? () => setIsSidebarOpen((v) => !v)
                : undefined
            }
            networkTenants={networkTenants}
            onSelectTenant={handleSelectTenant}
            isMatrixUser={isMatrixAdmin}
            onTestOrderAlert={handleTestOrderAlert}
            audioBlocked={audioBlocked}
          />
        )}

      {isSidebarOpen && (
        <div className="fixed inset-0 z-[100] md:hidden">
          <div
            className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
            onClick={() => setIsSidebarOpen(false)}
          ></div>
          <aside className="absolute top-0 left-0 w-80 h-[100dvh] bg-white shadow-2xl flex flex-col p-6 animate-in slide-in-from-left">
            <div className="flex items-center justify-between mb-4">
              <span className="font-black text-gray-900">Gestão FarmaFlow</span>
              <button
                onClick={() => setIsSidebarOpen(false)}
                className="p-2 bg-gray-50 rounded-lg"
              >
                <X size={20} />
              </button>
            </div>

            {view === ViewMode.ADMIN_PHARMACY && isMatrixAdmin && networkTenants.length > 1 && (
              <div className="mb-4 pb-4 border-b border-gray-100">
                <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 block mb-1.5 px-1">
                  Unidade Selecionada
                </label>
                <TenantSelector
                  tenants={networkTenants}
                  currentTenant={currentTenant}
                  onSelectTenant={(t) => {
                    handleSelectTenant(t);
                    setIsSidebarOpen(false);
                  }}
                  isMatrixUser={isMatrixAdmin}
                  userRole={session?.role}
                  networkName={networkTenants.find(t => t.isNetworkMaster)?.name || "Rede de Farmácias"}
                  className="w-full"
                />
              </div>
            )}

            <nav className="flex-1 overflow-y-auto pr-1 space-y-1 pb-6">
              {view === ViewMode.ADMIN_PHARMACY ? (
                isChatOnlyUser ? (
                  <button
                    onClick={() => {
                      setAdminTab("chat");
                      setIsSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "chat" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                  >
                    <MessageSquare size={20} />
                    Central de Chat
                    {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50" />}
                  </button>
                ) : isDeliveryManagerUser ? (
                  <>
                    <button
                      onClick={() => {
                        setAdminTab("delivery-hub");
                        setIsSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "delivery-hub" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                    >
                      <Truck size={20} />
                      Torre de Entregas
                    </button>
                    <button
                      onClick={() => {
                        setAdminTab("delivery-reconciliation");
                        setIsSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "delivery-reconciliation" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                    >
                      <ClipboardList size={20} />
                      Acerto de Turno
                    </button>
                  </>
                ) : (
                <>
                  {isFullAccess && (
                    <button
                      onClick={() => {
                        setAdminTab("dashboard");
                        setIsSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "dashboard" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                    >
                      <ShoppingCart size={20} />
                      Dashboard
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setAdminTab("orders");
                      setIsSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "orders" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                  >
                    <ShoppingCart size={20} />
                    Pedidos
                  </button>
                  {currentTenant?.deliveryHubEnabled === true && !isDeliverer && (
                    <button
                      onClick={() => {
                        setAdminTab("delivery-hub");
                        setIsSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "delivery-hub" || adminTab === "delivery-reconciliation" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                    >
                      <Truck size={20} />
                      Gestor de Entregas
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setAdminTab("prescriptions");
                      setIsSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "prescriptions" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                  >
                    <FileText size={20} />
                    Validação de Receitas
                  </button>
                  {!isDeliverer && (
                    <button
                      onClick={() => {
                        setAdminTab("products");
                        setIsSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "products" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                    >
                      <Package size={20} />
                      Produtos
                    </button>
                  )}
                  {isFullAccess && (
                    <>
                      <button
                        onClick={() => {
                          setAdminTab("promotions");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "promotions" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Tag size={20} />
                        Promoções
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("coupons");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "coupons" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Tag size={20} />
                        Cupons
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("price-tags");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "price-tags" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Printer size={20} />
                        Etiquetas & Cartazes
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("stories");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "stories" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Smartphone size={20} />
                        Gerador de Stories
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("repurchase");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "repurchase" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <RotateCcw size={20} />
                        Radar de Recompra
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("history");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "history" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <History size={20} />
                        Histórico 24h
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("team");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "team" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Users size={20} />
                        Equipe
                      </button>
                                            <button
                        onClick={() => {
                          setAdminTab("inboxes");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "inboxes" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Inbox size={20} />
                        Departamentos
                        {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50" />}
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("analytics");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "analytics" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <TrendingUp size={20} />
                        Monitoramento
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("settings");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "settings" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <Settings size={20} />
                        Configurações
                      </button>
                    </>
                  )}
                  {!isDeliverer && (
                    <>
                      <button
                        onClick={() => {
                          setAdminTab("desktop");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "desktop" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                        style={
                          adminTab === "desktop"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Laptop size={20} />
                        Aplicativo PC
                      </button>
                      <button
                        onClick={() => {
                          setAdminTab("chat");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "chat" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <MessageSquare size={20} />
                        Central de Chat
                        {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50" />}
                      </button>
                      {isFullAccess && Boolean(currentTenant?.isChatEnabled) && (
                        <button
                          onClick={() => {
                            setAdminTab("chat-analytics");
                            setIsSidebarOpen(false);
                          }}
                          className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "chat-analytics" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                        >
                          <BarChart3 size={20} />
                          Indicadores Chat
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setAdminTab("manual");
                          setIsSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] mb-2 ${adminTab === "manual" ? "bg-brand text-brand-contrast" : "text-gray-500 hover:bg-gray-50"}`}
                      >
                        <BookOpen size={20} />
                        Manual
                      </button>
                    </>
                  )}
                  <div className="my-4 border-t border-gray-100"></div>
                  <button
                    onClick={() => {
                      handleViewChange(ViewMode.CATALOG);
                      setIsSidebarOpen(false);
                    }}
                    className="w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] text-gray-500 hover:bg-gray-50"
                  >
                    <Store size={20} /> Ver Loja Online
                  </button>
                  {session.type === "SUPER_ADMIN" && (
                    <button
                      onClick={() => {
                        handleViewChange(ViewMode.ADMIN_SUPER);
                        setIsSidebarOpen(false);
                      }}
                      className="w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-bold text-[15px] text-gray-500 hover:bg-gray-50 mt-2"
                    >
                      <ArrowLeft size={20} /> Voltar ao Portal
                    </button>
                  )}
                </>
                )
              ) : (
                <div className="text-center font-black text-gray-400 uppercase text-[10px] tracking-widest">
                  Master Admin
                </div>
              )}
            </nav>
            <button
              onClick={() => handleViewChange(ViewMode.LOGIN)}
              className="w-full flex items-center gap-3 px-6 py-4 rounded-2xl text-red-500 font-bold text-[15px] hover:bg-red-50 mt-auto"
            >
              <Ban size={18} /> Sair
            </button>
          </aside>
        </div>
      )}

      <main
        className={`w-full ${
          view === ViewMode.CATALOG
            ? "max-w-full px-0 py-0"
            : view === ViewMode.ADMIN_PHARMACY
            ? isChatWorkspace
              ? "max-w-full px-0 sm:px-2 lg:px-3 py-0 md:py-1.5 flex-1 min-h-0 overflow-hidden"
              : "max-w-[1920px] px-4 sm:px-6 lg:px-8 py-10"
            : "max-w-7xl px-4 sm:px-6 lg:px-8 py-10"
        } mx-auto ${
          view === ViewMode.ADMIN_PHARMACY
            ? `flex flex-col md:flex-row ${isChatWorkspace ? "gap-2 md:gap-3 overflow-hidden" : "gap-4 md:gap-8 overflow-x-hidden"} relative transition-all duration-300 ease-in-out`
            : ""
        }`}
      >
        <Suspense fallback={<LoadingFallback />}>
          {view === ViewMode.LOGIN && <Login onLogin={handleLogin} />}
          {view === ViewMode.ADMIN_SUPER && (
            <SuperAdminManager
              session={session}
              onAccessTenant={handleAccessTenant}
              onDeleteTenant={handleDeleteTenant}
            />
          )}
          {view === ViewMode.CATALOG && currentTenant && (
            <Storefront
              tenant={currentTenant}
              products={products}
              promotions={promotions}
              coupons={coupons}
              cartCount={cart.reduce((a, c) => a + c.quantity, 0)}
              cartItems={cart}
              onAddToCart={addToCart}
              onProductClick={handleProductClick}
              selectedProduct={selectedProduct}
              onOpenCart={() => {
                if (
                  currentTenant?.id &&
                  typeof window !== "undefined" &&
                  "Notification" in window &&
                  Notification.permission === "granted"
                ) {
                  void silentSyncPushSubscription(currentTenant.id);
                }
                handleViewChange(ViewMode.CART);
              }}
              onBack={
                session.type !== "GUEST"
                  ? () =>
                      handleViewChange(
                        session.type === "SUPER_ADMIN"
                          ? ViewMode.ADMIN_SUPER
                          : ViewMode.ADMIN_PHARMACY,
                      )
                  : undefined
              }
              onSearch={handleSearch}
              onApplyRepeatOrder={(itemsToAdd, unavailableItems) => {
                if (itemsToAdd.length > 0) {
                  setCart((prev) => {
                    const next = [...prev];
                    for (const { product, quantity } of itemsToAdd) {
                      const safeQty = Math.max(1, Math.min(quantity, product.stock));
                      const idx = next.findIndex((i) => i.id === product.id);
                      if (idx >= 0) {
                        next[idx] = {
                          ...product,
                          quantity: Math.min(product.stock, Math.max(next[idx].quantity, safeQty)),
                        };
                      } else {
                        next.push({ ...product, quantity: safeQty });
                      }
                    }
                    return next;
                  });
                }
                setRepeatOrderBanner({
                  addedCount: itemsToAdd.length,
                  unavailableItems,
                });
                if (itemsToAdd.length > 0) {
                  handleViewChange(ViewMode.CART);
                }
              }}
              repeatOrderBanner={repeatOrderBanner}
              onDismissRepeatBanner={() => setRepeatOrderBanner(null)}
            />
          )}
          {view === ViewMode.ADMIN_PHARMACY && currentTenant && (
            <>
              {/* DESKTOP SIDEBAR WITH COLLAPSIBLE TOGGLE & TOOLTIPS (oculta para Motoboy mobile) */}
              {!isCourierUser && (
              <aside 
                className={`hidden md:flex flex-col bg-white rounded-[1.5rem] border border-gray-100 p-3 ${
                  isChatWorkspace ? "max-h-full overflow-y-auto self-start" : "h-fit sticky top-8"
                } transition-all duration-300 ease-in-out shrink-0 select-none shadow-xs ${
                  isSidebarCollapsed ? "w-20" : "w-72 lg:w-80"
                }`}
              >
                {/* Header with Brand / Unit and Collapse Toggle Button */}
                <div className={`flex items-center pb-3 mb-2 border-b border-gray-100 ${isSidebarCollapsed ? "justify-center" : "justify-between px-2"}`}>
                  {!isSidebarCollapsed ? (
                    <div className="flex items-center gap-2 overflow-hidden">
                      <div 
                        className="w-7 h-7 rounded-xl flex items-center justify-center text-white font-black text-xs shrink-0 shadow-xs"
                        style={{ backgroundColor: currentTenant.primaryColor || "#059669" }}
                      >
                        {currentTenant.name ? currentTenant.name.charAt(0).toUpperCase() : "F"}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-black text-gray-900 truncate leading-tight">
                          {currentTenant.name || "Painel FarmaFlow"}
                        </h4>
                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block truncate">
                          Gestão & Chat
                        </span>
                      </div>
                    </div>
                  ) : null}

                  <button
                    onClick={() => {
                      setIsSidebarCollapsed(prev => {
                        const next = !prev;
                        localStorage.setItem("ff_sidebar_collapsed", String(next));
                        return next;
                      });
                    }}
                    title={isSidebarCollapsed ? "Expandir Menu Lateral" : "Recolher Menu Lateral"}
                    className="p-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 active:scale-95 transition-all flex items-center justify-center shrink-0"
                    aria-label={isSidebarCollapsed ? "Expandir Menu" : "Recolher Menu"}
                  >
                    {isSidebarCollapsed ? (
                      <PanelLeftOpen size={18} className="text-gray-600 animate-in fade-in" />
                    ) : (
                      <PanelLeftClose size={18} className="text-gray-400 hover:text-gray-700" />
                    )}
                  </button>
                </div>

                {/* Tenant Selector (quando expandido) */}
                {isMatrixAdmin && networkTenants.length > 1 && !isSidebarCollapsed && (
                  <div className="mb-3 pb-3 border-b border-gray-100 animate-in fade-in duration-200">
                    <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 block mb-1.5 px-2">
                      Unidade Ativa
                    </label>
                    <TenantSelector
                      tenants={networkTenants}
                      currentTenant={currentTenant}
                      onSelectTenant={handleSelectTenant}
                      isMatrixUser={isMatrixAdmin}
                      userRole={session?.role}
                      networkName={networkTenants.find(t => t.isNetworkMaster)?.name || "Rede de Farmácias"}
                      className="w-full"
                    />
                  </div>
                )}

                {/* Seletor Compacto quando o menu lateral estiver recolhido */}
                {isMatrixAdmin && networkTenants.length > 1 && isSidebarCollapsed && (
                  <div className="mb-3 pb-3 border-b border-gray-100 flex justify-center">
                    <button
                      onClick={() => {
                        setIsSidebarCollapsed(false);
                        localStorage.setItem("ff_sidebar_collapsed", "false");
                      }}
                      title={`Unidade Atual: ${currentTenant.name || "Drogaria"} (${networkTenants.length} unidades na rede - Clique para alternar)`}
                      className="w-10 h-10 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 flex items-center justify-center transition-all cursor-pointer relative group shadow-2xs active:scale-95"
                    >
                      <Store size={18} />
                      <span className="absolute -top-1 -right-1 w-4 h-4 bg-purple-600 text-white text-[9px] font-black rounded-full flex items-center justify-center shadow-xs">
                        {networkTenants.length}
                      </span>
                    </button>
                  </div>
                )}

                {/* NAVIGATION ITEMS */}
                <div className="space-y-1.5">
                  {isChatOnlyUser ? (
                    <>
                      <button
                        onClick={() => setAdminTab("chat")}
                        title={isSidebarCollapsed ? "Central de Chat" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "chat" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "chat"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <MessageSquare size={19} className="shrink-0" />
                        {!isSidebarCollapsed && (
                          <>
                            <span className="truncate">Central de Chat</span>
                            {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50 shrink-0" />}
                          </>
                        )}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Central de Chat {!currentTenant?.isChatEnabled && "(Bloqueado)"}
                          </div>
                        )}
                      </button>

                      <div className="my-2 border-t border-gray-100"></div>

                      <button
                        onClick={() => handleViewChange(ViewMode.LOGIN)}
                        title={isSidebarCollapsed ? "Sair" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] text-red-500 hover:bg-red-50 transition-all ${
                          isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3.5"
                        }`}
                      >
                        <Ban size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Sair</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Sair
                          </div>
                        )}
                      </button>
                    </>
                  ) : isDeliveryManagerUser ? (
                    <>
                      <button
                        onClick={() => setAdminTab("delivery-hub")}
                        title={isSidebarCollapsed ? "Torre de Entregas" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3.5"
                        } ${adminTab === "delivery-hub" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={adminTab === "delivery-hub" ? { backgroundColor: currentTenant.primaryColor } : {}}
                      >
                        <Truck size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Torre de Entregas</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Torre de Entregas
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("delivery-reconciliation")}
                        title={isSidebarCollapsed ? "Acerto de Turno" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3.5"
                        } ${adminTab === "delivery-reconciliation" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={adminTab === "delivery-reconciliation" ? { backgroundColor: currentTenant.primaryColor } : {}}
                      >
                        <ClipboardList size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Acerto de Turno</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Acerto de Turno
                          </div>
                        )}
                      </button>

                      <div className="my-2 border-t border-gray-100"></div>

                      <button
                        onClick={() => handleViewChange(ViewMode.LOGIN)}
                        title={isSidebarCollapsed ? "Sair" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] text-red-500 hover:bg-red-50 transition-all ${
                          isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3.5"
                        }`}
                      >
                        <Ban size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Sair</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Sair
                          </div>
                        )}
                      </button>
                    </>
                  ) : (
                  <>
                  {isFullAccess && (
                    <button
                      onClick={() => setAdminTab("dashboard")}
                      title={isSidebarCollapsed ? "Dashboard" : undefined}
                      className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                        isSidebarCollapsed 
                          ? "justify-center p-3.5" 
                          : "gap-3 px-4 py-3.5"
                      } ${adminTab === "dashboard" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                      style={
                        adminTab === "dashboard"
                          ? { backgroundColor: currentTenant.primaryColor }
                          : {}
                      }
                    >
                      <ShoppingCart size={19} className="shrink-0" />
                      {!isSidebarCollapsed && <span className="truncate">Dashboard</span>}
                      {isSidebarCollapsed && (
                        <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                          Dashboard
                        </div>
                      )}
                    </button>
                  )}

                  <button
                    onClick={() => setAdminTab("orders")}
                    title={isSidebarCollapsed ? "Pedidos" : undefined}
                    className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                      isSidebarCollapsed 
                        ? "justify-center p-3.5" 
                        : "gap-3 px-4 py-3.5"
                    } ${adminTab === "orders" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                    style={
                      adminTab === "orders"
                        ? { backgroundColor: currentTenant.primaryColor }
                        : {}
                    }
                  >
                    <ShoppingCart size={19} className="shrink-0" />
                    {!isSidebarCollapsed && <span className="truncate">Pedidos</span>}
                    {isSidebarCollapsed && (
                      <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                        Pedidos
                      </div>
                    )}
                  </button>

                  {currentTenant?.deliveryHubEnabled === true && !isDeliverer && (
                    <button
                      onClick={() => setAdminTab("delivery-hub")}
                      title={isSidebarCollapsed ? "Gestor de Entregas" : undefined}
                      className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                        isSidebarCollapsed 
                          ? "justify-center p-3.5" 
                          : "gap-3 px-4 py-3.5"
                      } ${adminTab === "delivery-hub" || adminTab === "delivery-reconciliation" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                      style={
                        adminTab === "delivery-hub" || adminTab === "delivery-reconciliation"
                          ? { backgroundColor: currentTenant.primaryColor }
                          : {}
                      }
                    >
                      <Truck size={19} className="shrink-0" />
                      {!isSidebarCollapsed && <span className="truncate">Gestor de Entregas</span>}
                      {isSidebarCollapsed && (
                        <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                          Gestor de Entregas
                        </div>
                      )}
                    </button>
                  )}

                  <button
                    onClick={() => setAdminTab("prescriptions")}
                    title={isSidebarCollapsed ? "Validação de Receitas" : undefined}
                    className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                      isSidebarCollapsed 
                        ? "justify-center p-3.5" 
                        : "gap-3 px-4 py-3.5"
                    } ${adminTab === "prescriptions" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                    style={
                      adminTab === "prescriptions"
                        ? { backgroundColor: currentTenant.primaryColor }
                        : {}
                    }
                  >
                    <FileText size={19} className="shrink-0" />
                    {!isSidebarCollapsed && <span className="truncate">Validação de Receitas</span>}
                    {isSidebarCollapsed && (
                      <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                        Validação de Receitas
                      </div>
                    )}
                  </button>

                  {!isDeliverer && (
                    <button
                      onClick={() => setAdminTab("products")}
                      title={isSidebarCollapsed ? "Produtos" : undefined}
                      className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                        isSidebarCollapsed 
                          ? "justify-center p-3.5" 
                          : "gap-3 px-4 py-3.5"
                      } ${adminTab === "products" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                      style={
                        adminTab === "products"
                          ? { backgroundColor: currentTenant.primaryColor }
                          : {}
                      }
                    >
                      <Package size={19} className="shrink-0" />
                      {!isSidebarCollapsed && <span className="truncate">Produtos</span>}
                      {isSidebarCollapsed && (
                        <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                          Produtos
                        </div>
                      )}
                    </button>
                  )}

                  {isFullAccess && (
                    <>
                      <button
                        onClick={() => setAdminTab("promotions")}
                        title={isSidebarCollapsed ? "Promoções" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "promotions" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "promotions"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Tag size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Promoções</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Promoções
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("coupons")}
                        title={isSidebarCollapsed ? "Cupons" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "coupons" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "coupons"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Tag size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Cupons</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Cupons
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("price-tags")}
                        title={isSidebarCollapsed ? "Etiquetas & Cartazes" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "price-tags" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "price-tags"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Printer size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Etiquetas & Cartazes</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Etiquetas & Cartazes
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("stories")}
                        title={isSidebarCollapsed ? "Gerador de Stories" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "stories" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "stories"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Smartphone size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Gerador de Stories</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Gerador de Stories
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("repurchase")}
                        title={isSidebarCollapsed ? "Radar de Recompra" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "repurchase" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "repurchase"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <RotateCcw size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Radar de Recompra</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Radar de Recompra
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("history")}
                        title={isSidebarCollapsed ? "Histórico 24h" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "history" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "history"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <History size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Histórico 24h</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Histórico 24h
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("team")}
                        title={isSidebarCollapsed ? "Equipe" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "team" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "team"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Users size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Equipe</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Equipe
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("inboxes")}
                        title={isSidebarCollapsed ? "Departamentos" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "inboxes" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={adminTab === "inboxes" ? { backgroundColor: currentTenant.primaryColor } : {}}
                      >
                        <Inbox size={19} className="shrink-0" />
                        {!isSidebarCollapsed && (
                          <>
                            <span className="truncate">Departamentos</span>
                            {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50 shrink-0" />}
                          </>
                        )}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Departamentos {!currentTenant?.isChatEnabled && "(Bloqueado)"}
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("analytics")}
                        title={isSidebarCollapsed ? "Monitoramento" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "analytics" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "analytics"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <TrendingUp size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Monitoramento</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Monitoramento
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("settings")}
                        title={isSidebarCollapsed ? "Configurações" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "settings" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "settings"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Settings size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Configurações</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Configurações
                          </div>
                        )}
                      </button>
                    </>
                  )}

                  {!isDeliverer && (
                    <>
                      <button
                        onClick={() => setAdminTab("desktop")}
                        title={isSidebarCollapsed ? "Aplicativo PC" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "desktop" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "desktop"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <Laptop size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Aplicativo PC</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Aplicativo PC
                          </div>
                        )}
                      </button>

                      <button
                        onClick={() => setAdminTab("chat")}
                        title={isSidebarCollapsed ? "Central de Chat" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "chat" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "chat"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <MessageSquare size={19} className="shrink-0" />
                        {!isSidebarCollapsed && (
                          <>
                            <span className="truncate">Central de Chat</span>
                            {!currentTenant?.isChatEnabled && <Lock size={14} className="ml-auto opacity-50 shrink-0" />}
                          </>
                        )}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Central de Chat {!currentTenant?.isChatEnabled && "(Bloqueado)"}
                          </div>
                        )}
                      </button>

                      {isFullAccess && Boolean(currentTenant?.isChatEnabled) && (
                        <button
                          onClick={() => setAdminTab("chat-analytics")}
                          title={isSidebarCollapsed ? "Indicadores Chat" : undefined}
                          className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                            isSidebarCollapsed
                              ? "justify-center p-3.5"
                              : "gap-3 px-4 py-3.5"
                          } ${adminTab === "chat-analytics" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                          style={
                            adminTab === "chat-analytics"
                              ? { backgroundColor: currentTenant.primaryColor }
                              : {}
                          }
                        >
                          <BarChart3 size={19} className="shrink-0" />
                          {!isSidebarCollapsed && <span className="truncate">Indicadores Chat</span>}
                          {isSidebarCollapsed && (
                            <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                              Indicadores Chat
                            </div>
                          )}
                        </button>
                      )}

                      <button
                        onClick={() => setAdminTab("manual")}
                        title={isSidebarCollapsed ? "Manual de Uso" : undefined}
                        className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] transition-all ${
                          isSidebarCollapsed 
                            ? "justify-center p-3.5" 
                            : "gap-3 px-4 py-3.5"
                        } ${adminTab === "manual" ? "bg-brand text-brand-contrast shadow-sm" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
                        style={
                          adminTab === "manual"
                            ? { backgroundColor: currentTenant.primaryColor }
                            : {}
                        }
                      >
                        <BookOpen size={19} className="shrink-0" />
                        {!isSidebarCollapsed && <span className="truncate">Manual</span>}
                        {isSidebarCollapsed && (
                          <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                            Manual
                          </div>
                        )}
                      </button>
                    </>
                  )}

                  <div className="my-2 border-t border-gray-100"></div>

                  <button
                    onClick={() => handleViewChange(ViewMode.CATALOG)}
                    title={isSidebarCollapsed ? "Ver Loja Online" : undefined}
                    className={`group relative w-full flex items-center rounded-2xl font-bold text-[14px] text-gray-500 hover:bg-gray-50 hover:text-gray-900 transition-all ${
                      isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3.5"
                    }`}
                  >
                    <Store size={19} className="shrink-0" />
                    {!isSidebarCollapsed && <span className="truncate">Ver Loja</span>}
                    {isSidebarCollapsed && (
                      <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                        Ver Loja Online
                      </div>
                    )}
                  </button>

                  {session.type === "SUPER_ADMIN" && (
                    <button
                      onClick={() => handleViewChange(ViewMode.ADMIN_SUPER)}
                      title={isSidebarCollapsed ? "Voltar ao Portal" : undefined}
                      className={`group relative w-full flex items-center rounded-2xl font-bold text-[13px] text-gray-500 hover:bg-gray-50 hover:text-gray-900 transition-all ${
                        isSidebarCollapsed ? "justify-center p-3.5" : "gap-3 px-4 py-3"
                      }`}
                    >
                      <ArrowLeft size={18} className="shrink-0" />
                      {!isSidebarCollapsed && <span className="truncate">Voltar Portal</span>}
                      {isSidebarCollapsed && (
                        <div className="fixed left-24 z-50 pointer-events-none hidden group-hover:flex items-center px-3 py-1.5 bg-gray-900 text-white text-xs font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in zoom-in-95 duration-150">
                          Voltar ao Portal
                        </div>
                      )}
                    </button>
                  )}
                  </>
                  )}
                </div>
              </aside>
              )}

              {/* MAIN CONTENT AREA (Dynamically expands when sidebar is collapsed) */}
              <div className={`flex-1 min-w-0 transition-all duration-300 ease-in-out ${isChatWorkspace ? "h-full min-h-0 flex flex-col overflow-hidden" : ""}`}>
                {/* Floating expand button for convenient quick access if desired */}
                {isSidebarCollapsed && (
                  <div className="hidden md:flex items-center mb-3 shrink-0">
                    <button
                      onClick={() => {
                        setIsSidebarCollapsed(false);
                        localStorage.setItem("ff_sidebar_collapsed", "false");
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-gray-50 text-gray-600 hover:text-gray-900 rounded-xl border border-gray-200 text-xs font-bold shadow-2xs transition-all active:scale-95"
                    >
                      <PanelLeftOpen size={14} className="text-emerald-600" />
                      <span>Expandir Menu Lateral</span>
                    </button>
                  </div>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && licenseDays >= 0 && licenseDays <= 2 && (
                  <div className="mb-8 p-6 bg-amber-50 border-2 border-amber-200 rounded-[2.5rem] flex items-center justify-between animate-in slide-in-from-top-4">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 bg-amber-100 text-amber-600 rounded-2xl flex items-center justify-center">
                        <Calendar size={24} />
                      </div>
                      <div>
                        <h3 className="font-black text-gray-900">
                          Aviso de Licença
                        </h3>
                        <p className="text-sm font-bold text-amber-700">
                          {licenseDays === 2 && "Sua licença expira em 2 dias."}
                          {licenseDays === 1 &&
                            "Falta 1 dia para expirar sua licença."}
                          {licenseDays === 0 && "Hoje expira sua licença!"}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
                {isCourierUser && (
                  currentTenant?.deliveryHubEnabled ? (
                    <React.Suspense fallback={<div className="p-8 text-center text-gray-400">Carregando Painel do Motoboy...</div>}>
                      <CourierMobilePanel tenant={currentTenant} session={session} />
                    </React.Suspense>
                  ) : (
                    <div className="bg-white rounded-[2rem] border border-gray-100 p-10 text-center max-w-lg mx-auto mt-10 shadow-sm">
                      <div className="w-14 h-14 bg-gray-100 text-gray-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Bike size={26} />
                      </div>
                      <h3 className="text-lg font-black text-gray-900 mb-2">Gestor de Entregas Desativado</h3>
                      <p className="text-sm text-gray-500">
                        Este módulo ainda não está habilitado para a loja no momento.
                      </p>
                    </div>
                  )
                )}
                {isDeliveryManagerUser && (
                  currentTenant?.deliveryHubEnabled ? (
                    <React.Suspense fallback={<div className="p-8 text-center text-gray-400">Carregando Gestor de Entregas...</div>}>
                      <DeliveryHubManager
                        tenant={currentTenant}
                        session={session}
                        initialSubTab={adminTab === "delivery-reconciliation" ? "reconciliation" : "tower"}
                        isDeliveryManagerOnly={true}
                      />
                    </React.Suspense>
                  ) : (
                    <div className="bg-white rounded-[2rem] border border-gray-100 p-10 text-center max-w-lg mx-auto mt-10 shadow-sm">
                      <div className="w-14 h-14 bg-gray-100 text-gray-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Truck size={26} />
                      </div>
                      <h3 className="text-lg font-black text-gray-900 mb-2">Gestor de Entregas Desativado</h3>
                      <p className="text-sm text-gray-500">
                        O módulo Gestor de Entregas Multi-Filial não está habilitado para esta loja no momento.
                      </p>
                    </div>
                  )
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && (adminTab === "delivery-hub" || adminTab === "delivery-reconciliation") && currentTenant?.deliveryHubEnabled === true && (
                  <React.Suspense fallback={<div className="p-8 text-center text-gray-400">Carregando Gestor de Entregas...</div>}>
                    <DeliveryHubManager
                      tenant={currentTenant}
                      session={session}
                      initialSubTab={adminTab === "delivery-reconciliation" ? "reconciliation" : "tower"}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "dashboard" && (
                  <AdminDashboard
                    orders={uniqueOrders}
                    tenantId={currentTenant.id}
                    tenant={currentTenant}
                    isMatrixAdmin={isMatrixAdmin}
                    networkTenants={networkTenants}
                    currentUser={session?.user}
                    userRole={session?.role || (session?.type === "SUPER_ADMIN" ? "super_admin" : "")}
                    accessToken={session?.access_token}
                    masterTenantId={
                      session?.masterTenantId ||
                      (currentTenant?.isNetworkMaster ? currentTenant.id : currentTenant?.networkId) ||
                      undefined
                    }
                    onNavigateToStore={() => handleViewChange(ViewMode.CATALOG)}
                    onNavigateToProducts={() => setAdminTab("products")}
                    onNavigateToOrders={() => setAdminTab("orders")}
                    recentAlerts={recentAlerts}
                    coupons={coupons}
                    promotions={promotions}
                  />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "orders" && (
                  <AdminOrderManager
                    orders={uniqueOrders}
                    products={products}
                    onUpdateOrderStatus={handleUpdateOrderStatus}
                    onDeleteOrder={handleDeleteOrder}
                    onCleanupOldOrders={handleCleanupOldOrders}
                    onUpdateOrderCustomer={handleUpdateOrder}
                    tenant={currentTenant}
                    onProductsStateUpdate={handleProductsStateUpdate}
                    promotions={promotions}
                    coupons={coupons}
                    matrizProducts={matrizProducts}
                    isDelivererMode={isDeliverer}
                    onTestOrderAlert={handleTestOrderAlert}
                    audioBlocked={audioBlocked}
                  />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "prescriptions" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Validador de Receitas...
                      </div>
                    }
                  >
                    <AdminPrescriptions tenantId={currentTenant.id} session={session} />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "products" && (
                  <AdminProductManager
                    products={products}
                    tenant={currentTenant}
                    isSuperAdmin={session.type === "SUPER_ADMIN"}
                    isLoading={isSwitchingTenant}
                    onProductsUpdate={handleUpdateProducts}
                    onProductsStateUpdate={handleProductsStateUpdate}
                    onProductDelete={handleProductDelete}
                    onBulkDelete={handleBulkProductDelete}
                    onTenantUpdate={handleUpdateConfig}
                    onNavigateToPriceTags={() => setAdminTab("price-tags")}
                  />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "promotions" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Gestor de Promoções...
                      </div>
                    }
                  >
                    <AdminPromotionManager
                      tenant={currentTenant!}
                      products={products}
                      promotions={promotions}
                      onPromotionsUpdate={setPromotions}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "coupons" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Gestor de Cupons...
                      </div>
                    }
                  >
                    <AdminCouponManager
                      tenant={currentTenant!}
                      products={products}
                      coupons={coupons}
                      onCouponsUpdate={setCoupons}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "price-tags" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Gerador de Etiquetas & Cartazeamento...
                      </div>
                    }
                  >
                    <AdminPriceTags
                      products={products}
                      tenant={currentTenant!}
                      promotions={promotions}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "stories" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Gerador de Stories...
                      </div>
                    }
                  >
                    <AdminStoryGenerator
                      products={products}
                      tenant={currentTenant!}
                      promotions={promotions}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "repurchase" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Radar de Recompra...
                      </div>
                    }
                  >
                    <AdminRepurchaseRadar
                      orders={orders}
                      products={products}
                      tenant={currentTenant!}
                      promotions={promotions}
                    />
                  </React.Suspense>
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "history" && (
                  <AdminImportHistory tenant={currentTenant} />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "team" && (
                  <TeamManagement
                    tenantId={currentTenant.id}
                    tenantName={currentTenant.name}
                    session={session}
                    deliveryHubEnabled={Boolean(currentTenant?.deliveryHubEnabled)}
                    erpPresaleEnabled={Boolean(currentTenant?.erpPresaleEnabled ?? currentTenant?.erp_presale_enabled)}
                    networkTenants={networkTenants}
                  />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "inboxes" && (
                  currentTenant?.isChatEnabled ? (
                    <React.Suspense fallback={<div className="flex h-full items-center justify-center p-8"><Loader2 className="w-8 h-8 text-emerald-600 animate-spin" /></div>}>
                      <InboxManagement tenantId={currentTenant.id} />
                    </React.Suspense>
                  ) : (
                    <UpsellCard
                      title="Departamentos e Filas de Atendimento"
                      description="Organize o fluxo de mensagens do WhatsApp dividindo o atendimento em setores (ex: Delivery, Farmacêutico, Dúvidas). Atribua conversas automaticamente para as equipes corretas."
                      icon={Inbox}
                      features={[
                        { title: "Filas de Espera", description: "Visualize quantos clientes estão aguardando atendimento em cada setor.", icon: Users, iconColor: "text-blue-400" },
                        { title: "Transferências Inteligentes", description: "Transfira conversas entre departamentos com um clique.", icon: MessageSquareShare, iconColor: "text-emerald-400" }
                      ]}
                    />
                  )
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "analytics" && (
                  <AdminAnalytics tenant={currentTenant} />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "settings" && (
                  <AdminSettings
                    config={currentTenant}
                    onConfigUpdate={handleUpdateConfig}
                    networkTenants={networkTenants}
                    onSelectTenant={handleSelectTenant}
                    session={session}
                    isMatrixUser={isMatrixAdmin}
                  />
                )}
                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "desktop" && (
                  <React.Suspense
                    fallback={
                      <div className="p-8 text-center text-gray-400">
                        Carregando Instalador de Aplicativo...
                      </div>
                    }
                  >
                    <AdminDesktopApp tenant={currentTenant!} />
                  </React.Suspense>
                )}
                {!isDeliveryManagerUser && !isCourierUser && (adminTab === "chat" || isChatOnlyUser) && (
                  currentTenant?.isChatEnabled ? (
                    <Suspense
                      fallback={
                        <div className="flex-1 h-full min-h-0 flex flex-col items-center justify-center bg-white md:rounded-xl border border-gray-100 p-8 gap-3">
                          <Loader2 size={32} className="text-emerald-500 animate-spin" />
                          <p className="text-xs font-bold uppercase tracking-wider text-gray-400">
                            Carregando Central de Atendimento...
                          </p>
                        </div>
                      }
                    >
                      <ChatCentral
                        currentUser={session?.user}
                        userRole={session?.role}
                        tenantId={currentTenant?.id}
                        tenant={currentTenant}
                        initialConversationRequest={pendingChatDeepLink}
                        onInitialConversationHandled={() => setPendingChatDeepLink(null)}
                        onOrderCreatedLocally={(createdOrder: Order) => {
                          if (!createdOrder?.id) return;
                          knownOrderIdsRef.current.add(createdOrder.id);
                          notifiedOrderIdsRef.current.add(createdOrder.id);
                          setOrders((prev) => [
                            createdOrder,
                            ...prev.filter((o) => o.id !== createdOrder.id),
                          ]);
                        }}
                      />
                    </Suspense>
                  ) : isChatOnlyUser ? (
                    <div className="bg-white rounded-[2rem] border border-gray-100 p-10 text-center max-w-lg mx-auto mt-10 shadow-sm">
                      <div className="w-14 h-14 bg-gray-100 text-gray-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Lock size={26} />
                      </div>
                      <h3 className="text-lg font-black text-gray-900 mb-2">Central de Chat Desativada</h3>
                      <p className="text-sm text-gray-500">
                        A Central de Chat não está ativa para esta loja no momento. Solicite ao gerente ou administrador para habilitar o acesso.
                      </p>
                    </div>
                  ) : (
                    <UpsellCard
                      title="Central de Chat Multi-Atendentes"
                      description="Centralize todo o atendimento do WhatsApp da sua farmácia em uma única tela. Vários operadores podem atender simultaneamente usando o mesmo número."
                      icon={MessageSquare}
                      features={[
                        { title: "Múltiplos Atendentes", description: "Toda sua equipe atendendo junto no mesmo número de WhatsApp.", icon: Users, iconColor: "text-emerald-400" },
                        { title: "Agilidade Total", description: "Envie links de produtos, controle pedidos e histórico na mesma tela.", icon: Zap, iconColor: "text-yellow-400" }
                      ]}
                    />
                  )
                )}

                {!isChatOnlyUser &&
                  !isDeliveryManagerUser &&
                  !isCourierUser &&
                  isFullAccess &&
                  Boolean(currentTenant?.isChatEnabled) &&
                  adminTab === "chat-analytics" && (
                    <React.Suspense
                      fallback={
                        <div className="p-8 text-center text-gray-400">
                          Carregando Indicadores da Central de Chat...
                        </div>
                      }
                    >
                      <ChatAnalyticsDashboard
                        tenantId={currentTenant.id}
                        tenantName={currentTenant.name}
                        activeStoreId={currentTenant.id}
                        activeStoreName={currentTenant.name}
                        currentUser={session?.user}
                        accessToken={session?.access_token}
                        userRole={session?.role || (session?.type === "SUPER_ADMIN" ? "super_admin" : "")}
                        isMatrixView={isMatrixAdmin}
                        isMatrixAdmin={isMatrixAdmin}
                        masterTenantId={
                          session?.masterTenantId ||
                          (currentTenant?.isNetworkMaster ? currentTenant.id : currentTenant?.networkId) ||
                          undefined
                        }
                        networkStores={networkTenants}
                        networkTenants={networkTenants}
                        onOpenConversation={(req) => {
                          if (!req?.conversationId) return;
                          const targetStoreId = req.storeId ? String(req.storeId).trim() : "";
                          if (
                            targetStoreId &&
                            currentTenant?.id &&
                            targetStoreId !== currentTenant.id &&
                            isMatrixAdmin &&
                            Array.isArray(networkTenants)
                          ) {
                            const matchedTenant = networkTenants.find((t) => {
                              const cleanTarget = targetStoreId.replace(/^store_/i, "");
                              const cleanTid = String(t.id || "").replace(/^store_/i, "");
                              return (
                                t.id === targetStoreId ||
                                cleanTid === cleanTarget ||
                                (t.slug && t.slug.toLowerCase() === targetStoreId.toLowerCase())
                              );
                            });
                            if (matchedTenant && matchedTenant.id !== currentTenant.id) {
                              void handleSelectTenant(matchedTenant);
                            }
                          }
                          setPendingChatDeepLink({
                            conversationId: req.conversationId,
                            storeId: targetStoreId || currentTenant?.id,
                            customerPhone: req.customerPhone
                              ? String(req.customerPhone).trim()
                              : undefined,
                            requestedAt: req.requestedAt || Date.now(),
                          });
                          setAdminTab("chat");
                        }}
                      />
                    </React.Suspense>
                  )}

                {!isChatOnlyUser && !isDeliveryManagerUser && !isCourierUser && adminTab === "manual" && <AdminManual />}
              </div>
            </>
          )}
          {view === ViewMode.CART && (
            <Cart
              items={cart}
              tenant={currentTenant || undefined}
              promotions={promotions}
              coupons={coupons}
              matrizProducts={matrizProducts}
              updateQuantity={updateCartQuantity}
              onRemove={(id) => setCart(cart.filter((i) => i.id !== id))}
              onComplete={async (...args) => {
                setRepeatOrderBanner(null);
                return finalizeOrder(...args);
              }}
              onBackToStore={() => handleViewChange(ViewMode.CATALOG)}
              repeatOrderBanner={repeatOrderBanner}
              onDismissRepeatBanner={() => setRepeatOrderBanner(null)}
              showOrderCompletePushPrompt={pushOptInContext === "order_complete"}
              onCloseOrderCompletePushPrompt={(dismissedByUser) => {
                if (dismissedByUser && currentTenant?.id) {
                  try {
                    sessionStorage.setItem(
                      `ff_push_optin_dismissed_order_${currentTenant.id}`,
                      "true",
                    );
                  } catch {}
                }
                setPushOptInContext(null);
              }}
            />
          )}
        </Suspense>
        {view === ViewMode.CATALOG && <PWAInstallPrompt />}
        {(view === ViewMode.CATALOG || view === ViewMode.CART) &&
          currentTenant &&
          pushOptInContext &&
          !(view === ViewMode.CART && pushOptInContext === "order_complete") && (
            <PushOptInPrompt
              tenant={currentTenant}
              onClose={() => {
                if (currentTenant?.id) {
                  try {
                    const key =
                      pushOptInContext === "order_complete"
                        ? `ff_push_optin_dismissed_order_${currentTenant.id}`
                        : `ff_push_optin_dismissed_cart_${currentTenant.id}`;
                    sessionStorage.setItem(key, "true");
                  } catch {}
                }
                setPushOptInContext(null);
              }}
              onSubscribed={() => {
                setPushOptInContext(null);
              }}
            />
          )}
      </main>

      {zoomImage && (
        <div
          className="fixed inset-0 z-[200] bg-black/95 flex items-center justify-center p-4 animate-in fade-in cursor-zoom-out"
          onClick={() => setZoomImage(null)}
        >
          <button
            onClick={() => setZoomImage(null)}
            className="absolute top-4 right-4 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full transition-all z-[210]"
          >
            <X size={24} />
          </button>
          <img
            src={zoomImage}
            className="max-w-full max-h-full object-contain animate-in zoom-in-50 duration-300"
            alt="Zoom"
            referrerPolicy="no-referrer"
          />
        </div>
      )}

      {selectedProduct && (
        <div className="fixed inset-0 z-[100] flex items-end md:items-center justify-center md:p-4 bg-gray-900/60 backdrop-blur-md animate-in fade-in">
          <div
            className={`bg-white w-full h-full md:h-auto md:max-h-[95vh] md:rounded-[2.5rem] max-w-5xl shadow-2xl flex flex-col relative overflow-hidden transition-all duration-500 animate-in slide-in-from-bottom-4`}
          >
            <button
              onClick={handleCloseProductModal}
              aria-label="Fechar detalhes do produto"
              className="absolute top-4 right-4 z-20 bg-gray-100/80 backdrop-blur-md text-gray-600 p-2 rounded-full shadow-sm hover:bg-red-100 hover:text-red-600 transition-all border border-gray-200"
            >
              <X size={24} />
            </button>

            <div
              ref={productModalScrollRef}
              id="product-detail-scroll-container"
              className="overflow-y-auto flex-1 p-0 md:p-8 scrollbar-thin"
            >
              <div className="flex flex-col md:flex-row gap-0 md:gap-10">
                <div
                  className={`w-full md:w-[40%] bg-gray-50 flex flex-col items-center justify-center p-6 md:p-8 md:rounded-3xl gap-4 border-b md:border border-gray-100 relative min-h-[300px] md:min-h-[400px]`}
                >
                  <div
                    className="relative w-full h-[250px] md:h-[350px] flex items-center justify-center group cursor-zoom-in"
                    onClick={() => previewImage && setZoomImage(previewImage)}
                  >
                    {previewImage ? (
                      <picture>
                        <source srcSet={previewImage} type="image/webp" />
                        <img
                          src={previewImage.replace(
                            "&output=webp",
                            "&output=jpeg",
                          )}
                          className="max-w-full max-h-full object-contain rounded-xl shadow-sm transition-transform duration-500 group-hover:scale-105"
                          alt={selectedProduct.name}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                        />
                      </picture>
                    ) : (
                      <Package size={100} className="text-gray-300" />
                    )}
                    {previewImage && (
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/10 rounded-xl">
                        <div className="bg-white/90 backdrop-blur text-gray-900 p-3 rounded-full shadow-lg">
                          <Maximize2 size={24} />
                        </div>
                      </div>
                    )}
                  </div>
                  {(selectedProduct.image_url_2 ||
                    selectedProduct.image_url_3) && (
                    <div className="flex gap-2 overflow-x-auto w-full pb-2 no-scrollbar snap-x justify-center">
                      {[
                        selectedProduct.image,
                        selectedProduct.image_url_2,
                        selectedProduct.image_url_3,
                      ]
                        .filter(
                          (img, idx, self) => img && self.indexOf(img) === idx,
                        )
                        .map((img, idx) => (
                          <button
                            key={idx}
                            onClick={() =>
                              setPreviewImage(fixImageUrl(img!) || null)
                            }
                            className={`relative w-14 h-14 shrink-0 rounded-lg overflow-hidden border-2 transition-all snap-start ${previewImage === fixImageUrl(img!) ? "border-brand ring-2 ring-brand/20" : "border-gray-200 hover:border-brand/50"}`}
                          >
                            <picture>
                              <source
                                srcSet={fixImageUrl(img!)!}
                                type="image/webp"
                              />
                              <img
                                src={fixImageUrl(img!)!.replace(
                                  "&output=webp",
                                  "&output=jpeg",
                                )}
                                className="w-full h-full object-cover"
                                alt={`View ${idx}`}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                decoding="async"
                              />
                            </picture>
                          </button>
                        ))}
                    </div>
                  )}
                </div>

                <div className={`w-full md:w-[60%] flex flex-col p-6 md:p-0`}>
                  <div className="mb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3 pr-10 md:pr-8">
                      <div className="flex flex-wrap gap-2">
                        <span className="bg-gray-100 text-gray-500 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest">
                          {selectedProduct.category}
                        </span>
                        {selectedProduct.manufacturer &&
                          selectedProduct.manufacturer !== "Outros" && (
                            <span className="bg-emerald-50 text-emerald-600 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest flex items-center gap-1">
                              <Factory size={10} /> {selectedProduct.manufacturer}
                            </span>
                          )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleShareProductOffer(selectedProduct)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                          productShareCopied
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-gray-50 hover:bg-gray-100 text-gray-600 hover:text-gray-900 border-gray-200"
                        }`}
                        title="Compartilhar link amigável desta oferta"
                      >
                        {productShareCopied ? (
                          <>
                            <Check size={13} className="text-emerald-600" />
                            <span>Link copiado</span>
                          </>
                        ) : (
                          <>
                            <Share2 size={13} />
                            <span>Compartilhar Oferta</span>
                          </>
                        )}
                      </button>
                    </div>
                    <h1 className="text-2xl md:text-3xl font-black mb-1 text-gray-900 leading-tight">
                      {selectedProduct.name}
                      {currentTenant?.name && (
                        <span className="block text-sm md:text-base font-bold text-gray-500 mt-1">
                          na {currentTenant.name}
                          {(currentTenant.city || currentTenant.neighborhood)
                            ? ` em ${currentTenant.city || currentTenant.neighborhood}${currentTenant.city && currentTenant.state ? `/${currentTenant.state}` : ""}`
                            : ""}
                        </span>
                      )}
                    </h1>
                    {selectedProduct.presentation && (
                      <p className="text-sm font-black text-emerald-600 uppercase tracking-wide mb-1">
                        {selectedProduct.presentation}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-2 mb-5 text-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 font-bold ${
                          selectedProduct.stock > 0 ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            selectedProduct.stock > 0 ? "bg-emerald-500" : "bg-amber-500"
                          }`}
                        />
                        {selectedProduct.stock > 0
                          ? `Em estoque (${selectedProduct.stock} un.)`
                          : "Indisponível no momento"}
                      </span>
                      {currentTenant && (
                        <span className="inline-flex items-center gap-1 text-gray-500 font-medium">
                          <MapPin size={12} className="text-gray-400 shrink-0" />
                          <span>
                            {currentTenant.name}
                            {[currentTenant.neighborhood, currentTenant.city, currentTenant.state]
                              .filter(Boolean)
                              .length > 0
                              ? ` • ${[currentTenant.neighborhood, currentTenant.city, currentTenant.state]
                                  .filter(Boolean)
                                  .join(", ")}`
                              : ""}
                          </span>
                        </span>
                      )}
                      {selectedProduct.internalCode && (
                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                          Ref: {selectedProduct.internalCode}
                        </span>
                      )}
                    </div>
                  </div>

                  {variableCombosForSelected.map((comboReq) => (
                    <div
                      key={comboReq.promo.id}
                      className="mb-6 animate-in slide-in-from-top duration-500 bg-gradient-to-br from-orange-50 via-amber-50 to-orange-50 border-2 border-orange-200/80 rounded-3xl p-5 md:p-6 shadow-sm relative overflow-hidden"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <div className="flex items-center gap-2">
                          <span className="bg-orange-600 text-white text-[10px] font-black uppercase px-2.5 py-1 rounded-full tracking-wider flex items-center gap-1 shadow-sm shadow-orange-200">
                            <Sparkles size={12} /> Combo Especial
                          </span>
                          <h4 className="text-base md:text-lg font-black text-gray-900 tracking-tight">
                            {comboReq.promo.name}
                          </h4>
                        </div>
                        <span className="bg-emerald-100 text-emerald-800 text-[11px] font-black px-2.5 py-0.5 rounded-full">
                          Economize R$ {comboReq.discountAmount.toFixed(2)} ({comboReq.discountPercentage}% OFF)
                        </span>
                      </div>

                      <div className="flex items-baseline gap-3 mb-4">
                        <span className="text-2xl md:text-3xl font-black text-orange-600">
                          R$ {comboReq.comboPrice.toFixed(2)}
                        </span>
                        <span className="text-xs md:text-sm font-bold text-gray-400 line-through">
                          R$ {comboReq.regularTotal.toFixed(2)}
                        </span>
                        <span className="text-xs font-semibold text-gray-500">
                          pelos {comboReq.requiredProducts.reduce((acc, r) => acc + r.requiredQty, 0)} itens juntos
                        </span>
                      </div>

                      <p className="text-xs font-black text-gray-600 uppercase tracking-wider mb-2">
                        Itens necessários para ativar esta oferta:
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
                        {comboReq.requiredProducts.map((req) => (
                          <div
                            key={req.productId}
                            className={`p-2.5 rounded-2xl border flex items-center gap-3 transition-all ${
                              req.isCurrentSelected
                                ? "bg-white border-orange-300 shadow-sm ring-1 ring-orange-200"
                                : "bg-white/80 border-gray-200"
                            }`}
                          >
                            <div className="w-10 h-10 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-center shrink-0 overflow-hidden">
                              {req.product?.image ? (
                                <img
                                  src={req.product.image}
                                  alt={req.productName}
                                  className="w-full h-full object-contain p-0.5"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <Package size={18} className="text-gray-400" />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1">
                                <span className="bg-orange-100 text-orange-800 text-[10px] font-black px-1.5 py-0.2 rounded shrink-0">
                                  {req.requiredQty}x
                                </span>
                                <p className="text-xs font-bold text-gray-900 truncate" title={req.productName}>
                                  {req.productName}
                                </p>
                              </div>
                              <p className="text-[11px] text-gray-500 font-medium truncate">
                                {req.productPresentation || (req.unitPrice ? `R$ ${req.unitPrice.toFixed(2)} un` : "")}
                              </p>
                            </div>
                            {req.isCurrentSelected && (
                              <span className="bg-orange-500 text-white text-[9px] font-black px-1.5 py-0.5 rounded uppercase tracking-wider shrink-0">
                                Este item
                              </span>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="bg-amber-100/70 border border-amber-300/60 rounded-2xl p-3 text-amber-900 text-xs font-semibold flex items-start gap-2 mb-4">
                        <AlertCircle size={16} className="text-amber-700 shrink-0 mt-0.5" />
                        <span className="leading-snug">
                          <strong>Regra do Combo:</strong> O valor promocional de <strong>R$ {comboReq.comboPrice.toFixed(2)}</strong> será aplicado automaticamente no carrinho quando você adicionar todos os produtos listados acima.
                        </span>
                      </div>

                      <button
                        onClick={() => {
                          comboReq.requiredProducts.forEach((req) => {
                            const prod =
                              req.product ||
                              products.find((p) => p.id === req.productId) ||
                              matrizProducts.find((p) => p.id === req.productId);
                            if (prod && prod.stock > 0) {
                              for (let i = 0; i < req.requiredQty; i++) {
                                addToCart(prod as Product, false, false);
                              }
                            }
                          });
                          setGlobalToast(`Itens do combo (${comboReq.promo.name}) adicionados ao carrinho!`);
                          setTimeout(() => setGlobalToast(null), 2500);
                        }}
                        className="w-full py-3 px-4 bg-orange-600 hover:bg-orange-700 active:scale-[0.99] text-white rounded-2xl font-black text-xs md:text-sm flex items-center justify-center gap-2 shadow-md shadow-orange-300/40 transition-all cursor-pointer"
                      >
                        <ShoppingCart size={16} /> Adicionar Combo Completo ao Carrinho (R$ {comboReq.comboPrice.toFixed(2)})
                      </button>
                    </div>
                  ))}

                  {volumePromoForSelected ? (
                    <div className="mb-6 animate-in slide-in-from-left duration-500">
                      <div className="bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 p-5 rounded-3xl md:rounded-[2rem] text-white shadow-xl shadow-red-200 border border-red-500">
                        <div className="flex items-center gap-4">
                          <div className="w-14 h-14 bg-white/20 rounded-2xl flex items-center justify-center shrink-0 border border-white/20">
                            <Layers size={30} className="text-white" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <span className="text-[10px] font-black uppercase tracking-widest bg-white/20 px-2 py-0.5 rounded-full inline-block mb-1">
                              PROMOÇÃO CONDICIONAL DE VOLUME
                            </span>
                            <h4 className="text-lg font-black leading-none mb-1 uppercase tracking-tight">
                              {volumePromoForSelected.badgeText}
                            </h4>
                            <p className="text-xs font-medium text-red-50 leading-snug">
                              {volumePromoForSelected.modalDetailText}
                            </p>
                          </div>
                        </div>

                        {selectedProduct.stock >= volumePromoForSelected.minQty && (
                          <button
                            onClick={() => {
                              addToCart(selectedProduct, true, false, volumePromoForSelected.minQty);
                            }}
                            className="mt-4 w-full bg-white text-red-700 hover:bg-red-50 active:scale-[0.98] transition-all font-black text-xs md:text-sm py-3 px-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                          >
                            <ShoppingBag size={18} />
                            {volumePromoForSelected.quickAddLabel}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : activePromotionForSelected ? (
                    <div className="mb-6 animate-in slide-in-from-left duration-500">
                      <div className="bg-red-600 p-5 rounded-3xl md:rounded-[2rem] text-white shadow-xl shadow-red-200 flex items-center gap-5 border border-red-500 animate-pulse">
                        <div className="w-14 h-14 bg-white/20 rounded-2xl flex items-center justify-center shrink-0 border border-white/20">
                          <Percent size={30} className="text-white" />
                        </div>
                        <div className="flex-1">
                          <h4 className="text-lg font-black leading-none mb-1 uppercase tracking-tight">
                            {activePromotionForSelected.name}
                          </h4>
                          <p className="text-[11px] font-bold text-red-100 uppercase tracking-wider">
                            {activePromotionForSelected.type === "LIGHTNING_OFFER"
                              ? activePromotionForSelected.lightningDiscountPercentage
                                ? `Aproveite ${activePromotionForSelected.lightningDiscountPercentage}% de desconto por tempo limitado!`
                                : `Aproveite a oferta relâmpago por tempo limitado!`
                              : `Desconto promocional ativo por tempo limitado!`}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {isControlledProduct(selectedProduct) && (
                    <div className="mb-6 bg-amber-50 border-l-4 border-amber-500 p-4 rounded-r-2xl flex items-start gap-3">
                      <AlertTriangle
                        className="text-amber-500 shrink-0 mt-0.5"
                        size={24}
                      />
                      <div>
                        <h4 className="text-sm font-black text-amber-900 uppercase tracking-tight mb-1">
                          Atenção: Retenção de Receita
                        </h4>
                        <p className="text-xs font-medium text-amber-800 leading-relaxed">
                          Este medicamento exige retenção de receita médica e só
                          pode ser entregue mediante apresentação do documento
                          original.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="mb-8 flex flex-col md:flex-row items-stretch md:items-center justify-between bg-white border border-gray-100 p-5 rounded-3xl shadow-sm relative gap-4">
                    <div className="flex justify-between md:block">
                      <div className="flex items-center gap-2 mb-1">
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">
                          Preço unitário avulso
                        </p>
                        {isControlledProduct(selectedProduct) && (
                          <span className="bg-amber-100 text-amber-700 px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-widest flex items-center gap-1">
                            <AlertTriangle size={10} /> Receita
                          </span>
                        )}
                      </div>

                      {(() => {
                        let unitPrice = selectedProduct.price;
                        let hasDirectDiscount = false;
                        let directOriginalPrice = selectedProduct.originalPrice ?? selectedProduct.price;

                        if (selectedProduct.promotionalPrice && selectedProduct.promotionalPrice > 0 && selectedProduct.promotionalPrice < selectedProduct.price) {
                          unitPrice = selectedProduct.promotionalPrice;
                          directOriginalPrice = selectedProduct.price;
                          hasDirectDiscount = true;
                        } else if (selectedProduct.originalPrice && selectedProduct.originalPrice > selectedProduct.price) {
                          unitPrice = selectedProduct.price;
                          directOriginalPrice = selectedProduct.originalPrice;
                          hasDirectDiscount = true;
                        }

                        if (
                          !volumePromoForSelected &&
                          activePromotionForSelected &&
                          activePromotionForSelected.type === "LIGHTNING_OFFER" &&
                          activePromotionForSelected.lightningDiscountPercentage &&
                          activePromotionForSelected.lightningDiscountPercentage > 0
                        ) {
                          const discounted = Number(
                            (selectedProduct.price * (1 - activePromotionForSelected.lightningDiscountPercentage / 100)).toFixed(2)
                          );
                          if (discounted < unitPrice) {
                            directOriginalPrice = selectedProduct.price;
                            unitPrice = discounted;
                            hasDirectDiscount = true;
                          }
                        }

                        return (
                          <div className="flex flex-col">
                            {hasDirectDiscount && directOriginalPrice > unitPrice && (
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-gray-400 line-through">
                                  De: R$ {directOriginalPrice.toFixed(2)}
                                </span>
                                <span className="bg-red-50 text-red-600 text-[10px] font-black px-2 py-0.5 rounded-full font-mono">
                                  Economize R$ {(directOriginalPrice - unitPrice).toFixed(2)}
                                </span>
                              </div>
                            )}

                            <span className={`text-3xl font-black ${hasDirectDiscount ? "text-red-600" : "text-gray-900"}`}>
                              {hasDirectDiscount ? "Por: " : ""}R$ {unitPrice.toFixed(2)}
                            </span>

                            {volumePromoForSelected && (
                              <div className="mt-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-1.5 w-fit">
                                <p className="text-xs text-amber-900 font-extrabold leading-tight">
                                  💡 {volumePromoForSelected.auxText}
                                </p>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {selectedProduct.stock > 0 ? (
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
                        <button
                          onClick={() => {
                            addToCart(selectedProduct, true);
                          }}
                          className="bg-brand text-brand-contrast h-14 px-8 rounded-2xl font-black text-sm flex items-center justify-center gap-3 transition-all hover:scale-[1.03] active:scale-95 shadow-xl shadow-brand/20 w-full sm:w-auto cursor-pointer"
                          style={{ backgroundColor: currentTenant?.primaryColor }}
                        >
                          <ShoppingBag size={20} /> Adicionar
                        </button>
                        {currentTenant?.whatsapp && (
                          <a
                            href={`https://wa.me/55${String(currentTenant.whatsapp).replace(/\D/g, "")}?text=${encodeURIComponent(
                              `Olá! Vi o produto ${selectedProduct.name} na ${currentTenant.name} (${getProductShareUrl(currentTenant, selectedProduct)}) e gostaria de pedir.`
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-14 px-4 rounded-2xl font-bold text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 flex items-center justify-center gap-2 transition-all w-full sm:w-auto"
                            title="Pedir ou tirar dúvida pelo WhatsApp"
                          >
                            <MessageSquare size={16} /> WhatsApp
                          </a>
                        )}
                      </div>
                    ) : (
                      <a
                        href={`https://wa.me/55${String(currentTenant?.whatsapp || "").replace(/\D/g, "")}?text=${encodeURIComponent(
                          `Gostaria de saber quando chegará o produto: ${selectedProduct.name}`
                        )}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bg-gray-900 text-white h-14 px-6 rounded-2xl font-black text-[10px] uppercase flex items-center justify-center gap-2 transition-all hover:bg-gray-800 shadow-xl w-full md:w-auto"
                      >
                        <AlertCircle size={18} /> Avise-me quando chegar
                      </a>
                    )}

                    {showAddedFeedback && (
                      <div className="absolute inset-0 bg-emerald-600 rounded-3xl flex items-center justify-center text-white font-black animate-in fade-in zoom-in-90 duration-300 z-10">
                        <CheckCircle2 className="mr-2" size={24} /> Adicionado!
                      </div>
                    )}
                  </div>

                  <div className="space-y-4 pb-8 md:pb-0">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {selectedProduct.activePrinciple && (
                        <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100 flex items-center gap-3">
                          <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-blue-500 shadow-sm">
                            <FlaskConical size={20} />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[9px] font-black text-blue-400 uppercase tracking-widest">
                              Princípio Ativo
                            </p>
                            <p className="text-xs font-black text-blue-800 truncate">
                              {selectedProduct.activePrinciple}
                            </p>
                          </div>
                        </div>
                      )}

                      {selectedProduct.manufacturer && (
                        <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100 flex items-center gap-3">
                          <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-emerald-500 shadow-sm">
                            <Factory size={20} />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[9px] font-black text-emerald-400 uppercase tracking-widest">
                              Laboratório
                            </p>
                            <p className="text-xs font-black text-emerald-800 truncate">
                              {selectedProduct.manufacturer}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="space-y-3 bg-gray-50/80 p-5 rounded-3xl border border-gray-100">
                      {selectedProduct.description && (
                        <div>
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                            <Info size={12} /> Descrição Comercial
                          </p>
                          <div className="text-gray-700 text-xs md:text-sm leading-relaxed font-medium">
                            {selectedProduct.description}
                          </div>
                        </div>
                      )}

                      {selectedProduct.indications && (
                        <div className="pt-2 border-t border-gray-100">
                          <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-1 flex items-center gap-1">
                            <Info size={12} /> Indicações
                          </p>
                          <div className="text-gray-700 text-xs md:text-sm leading-relaxed font-medium">
                            {selectedProduct.indications}
                          </div>
                        </div>
                      )}

                      {selectedProduct.usage && (
                        <div className="pt-2 border-t border-gray-100">
                          <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-1 flex items-center gap-1">
                            <Info size={12} /> Modo de Uso
                          </p>
                          <div className="text-gray-700 text-xs md:text-sm leading-relaxed font-medium">
                            {selectedProduct.usage}
                          </div>
                        </div>
                      )}

                      {selectedProduct.sideEffects && (
                        <div className="pt-2 border-t border-gray-100">
                          <p className="text-[10px] font-black text-red-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                            <Info size={12} /> Efeitos Colaterais
                          </p>
                          <div className="text-gray-700 text-xs md:text-sm leading-relaxed font-medium">
                            {selectedProduct.sideEffects}
                          </div>
                        </div>
                      )}

                      {selectedProduct.contraindications && (
                        <div className="pt-2 border-t border-gray-100">
                          <p className="text-[10px] font-black text-red-600 uppercase tracking-widest mb-1 flex items-center gap-1">
                            <Info size={12} /> Contraindicações
                          </p>
                          <div className="text-gray-700 text-xs md:text-sm leading-relaxed font-medium">
                            {selectedProduct.contraindications}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {productSuggestions.samePrinciple &&
                productSuggestions.samePrinciple.length > 0 && (
                  <div className="mt-10 pt-8 border-t-2 border-dashed border-gray-100 p-6 md:p-0">
                    <div className="flex items-center justify-between mb-6">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center animate-pulse ${checkIsMedicine(selectedProduct) ? "bg-blue-100 text-blue-600" : "bg-purple-100 text-purple-600"}`}
                        >
                          {checkIsMedicine(selectedProduct) ? (
                            <FlaskConical size={20} />
                          ) : (
                            <Layers size={20} />
                          )}
                        </div>
                        <div>
                          <h3 className="text-xl font-black text-gray-900 tracking-tight">
                            {productSuggestions.samePrincipleTitle}
                          </h3>
                          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                            {productSuggestions.samePrincipleSubtitle}
                          </p>
                        </div>
                      </div>
                      <span className="hidden md:flex items-center gap-1 text-[10px] font-black text-gray-300 uppercase tracking-widest">
                        Arraste para o lado <ChevronRight size={14} />
                      </span>
                    </div>

                    <div className="flex gap-4 overflow-x-auto pb-6 custom-scrollbar -mx-2 px-2 snap-x">
                      {productSuggestions.samePrinciple.map((p: any) => (
                        <SuggestionCard
                          key={p.id}
                          p={p}
                          currentTenant={currentTenant}
                          setSelectedProduct={handleProductClick}
                          setPreviewImage={setPreviewImage}
                          handleAddToCart={addToCart}
                          promotions={promotions}
                          activePromoIds={activePromoIds}
                        />
                      ))}
                    </div>
                  </div>
                )}

              {productSuggestions.otherSuggestions &&
                productSuggestions.otherSuggestions.length > 0 && (
                  <div className="mt-10 pt-8 border-t-2 border-dashed border-gray-100 p-6 md:p-0">
                    <div className="flex items-center justify-between mb-6">
                      <div className="flex items-center gap-2">
                        <div className="w-10 h-10 bg-emerald-100 text-emerald-600 rounded-xl flex items-center justify-center animate-pulse">
                          <Sparkles size={20} />
                        </div>
                        <div>
                          <h3 className="text-xl font-black text-gray-900 tracking-tight">
                            O que outros clientes levaram
                          </h3>
                          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                            Aproveite para completar sua cesta
                          </p>
                        </div>
                      </div>
                      <span className="hidden md:flex items-center gap-1 text-[10px] font-black text-gray-300 uppercase tracking-widest">
                        Arraste para o lado <ChevronRight size={14} />
                      </span>
                    </div>

                    <div className="flex gap-4 overflow-x-auto pb-6 custom-scrollbar -mx-2 px-2 snap-x">
                      {productSuggestions.otherSuggestions.map((p: any) => (
                        <SuggestionCard
                          key={p.id}
                          p={p}
                          currentTenant={currentTenant}
                          setSelectedProduct={handleProductClick}
                          setPreviewImage={setPreviewImage}
                          handleAddToCart={addToCart}
                          promotions={promotions}
                          activePromoIds={activePromoIds}
                        />
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </div>
        </div>
      )}

      {globalToast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-emerald-600 text-white px-6 py-3 rounded-full font-black shadow-2xl flex items-center gap-2 animate-in slide-in-from-bottom-5 fade-in duration-300 z-[9999]">
          <CheckCircle2 size={20} />
          {globalToast}
        </div>
      )}
      </div>

      <OrderAlert
        unacknowledgedOrders={unacknowledgedOrders}
        onAcknowledge={() => {
          setUnacknowledgedOrders([]);
          if (view !== ViewMode.ADMIN_PHARMACY) {
            handleViewChange(ViewMode.ADMIN_PHARMACY);
          }
          if (!isChatOnlyUser) {
            setAdminTab("orders");
          }
        }}
        onSilence={() => {
          setUnacknowledgedOrders([]);
        }}
        primaryColor={currentTenant?.primaryColor}
        soundType={currentTenant?.notificationSound}
        soundVolume={currentTenant?.notificationVolume}
      />
    </>
  );
};

export default App;

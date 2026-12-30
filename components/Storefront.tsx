import React, {
  useState,
  useMemo,
  useEffect,
  useRef,
  useDeferredValue,
  useCallback,
  useTransition,
  startTransition,
} from "react";
import { flushSync } from "react-dom";
import {
  Product,
  PharmacyConfig,
  AppReview,
  isControlledProduct,
  PromotionRule,
  CouponRule,
  isPromotionActive,
  checkProductMatchesRule,
  CartItem,
  getProductVolumePromotionInfo,
  isValidStoreProduct,
  hasValidProductImage,
} from "../types";
import { getStoreOperatingStatus } from "../utils/operatingHours";
import {
  findComplementarySuggestions,
  hasValidDisplayImage,
} from "../lib/productRecommendations";
import {
  Search,
  Package,
  ShoppingBag,
  Sparkles,
  AlertCircle,
  Bell,
  ShoppingCart,
  ArrowLeft,
  Plus,
  Pill,
  Baby,
  SprayCan,
  Heart,
  Sun,
  Droplets,
  Stethoscope,
  BriefcaseMedical,
  Thermometer,
  User,
  ChevronRight,
  ChevronLeft,
  X,
  Filter,
  ShoppingBasket,
  Percent,
  Layers,
  Factory,
  Star,
  Smile,
  Send,
  AlertTriangle,
  CheckCircle2,
  Tag,
  Copy,
  Flame,
  Gift,
  Clock,
  ChevronDown,
  Info,
  Zap,
  Timer,
  Menu,
  Loader2,
} from "lucide-react";
import {
  saveAppReview,
  logSearch,
  getProductsByTenant,
  mapDbTenantToApp,
  mapDbProductToApp,
} from "../services/storage";
import { supabase } from "../services/supabase";
import { CouponBanner } from "./CouponBanner";
import { toast } from "react-hot-toast";
import {
  getDepartmentForCategory,
  FALLBACK_DEPARTMENT,
  DEPARTMENT_MAPPING,
} from "../lib/departments";
import { StorefrontFooter } from "./StorefrontFooter";
import {
  findProductBySlugOrId,
  extractProductLookupToken,
  notifySeoUrlChange,
  getCanonicalProductUrl,
  getCanonicalStoreUrl,
  isValidGtinCode,
} from "../lib/store";
import { captureAndPersistOrderOrigin } from "../lib/orderOrigin";
import {
  parseRepeatOrderParam,
  matchCatalogProduct,
} from "../lib/repurchaseRadar";
import {
  silentSyncPushSubscription,
  notifyServiceWorkerPushContext,
} from "../lib/webPushClient";
import { PushOptInPrompt } from "./PushOptInPrompt";

const GENERIC_PLACEHOLDER = "https://i.imgur.com/fLz8F3X.png";

/**
 * Utilitário para corrigir URLs de imagem (Mixed Content & Proxy)
 * Otimizado para miniaturas leves (w=240, q=75 em WebP nativo)
 */
const fixImageUrl = (url?: string, width: number = 240): string | null => {
  if (!url || url === "IGNORE" || url === "PENDENTE_CURADORIA") return null;
  if (url.startsWith("data:")) return url;

  // Bypass proxy for known CDNs that work well and might block proxies
  if (url.includes("cdn-cosmos.bluesoft.com.br")) {
    return url;
  }

  // Se for uma URL de imagem relativa ou local, não passamos pelo proxy wsrv.nl para evitar falhas/timeouts
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return url;
  }

  // Otimização de Imagem: Utilizamos o proxy Weserv.nl para:
  // 1. Garantir HTTPS (evitar Mixed Content)
  // 2. Converter para WebP (muito mais leve e rápido)
  // 3. Redimensionar para tamanho ideal com compressão equilibrada (w=240, q=75)
  // 4. Cache agressivo via CDN
  const proxyUrl = `https://wsrv.nl/?url=${encodeURIComponent(url)}&output=webp&q=75&w=${width}&we&default=${encodeURIComponent(GENERIC_PLACEHOLDER)}`;
  return proxyUrl;
};

/**
 * Calcula o tempo regressivo restante de uma promoção com agendamento/horário (ex: Oferta Relâmpago)
 */
const getPromoCountdown = (promo: PromotionRule | null): string | null => {
  if (!promo) return null;
  const now = new Date();
  let offerEndTime: number | null = null;
  const end = promo.endDate ? new Date(promo.endDate) : null;

  if (
    promo.scheduleConfig &&
    typeof promo.scheduleConfig === "object" &&
    typeof promo.scheduleConfig.startTime === "string" &&
    typeof promo.scheduleConfig.endTime === "string" &&
    promo.scheduleConfig.startTime.includes(":") &&
    promo.scheduleConfig.endTime.includes(":")
  ) {
    try {
      const spFormatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Sao_Paulo",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const parts = spFormatter.formatToParts(now);
      const getP = (type: string) =>
        parts.find((pt) => pt.type === type)?.value || "";

      const currentHourRaw = parseInt(getP("hour"), 10) || now.getHours();
      const currentHour = currentHourRaw === 24 ? 0 : currentHourRaw;
      const currentMinute = parseInt(getP("minute"), 10) || now.getMinutes();
      const currentSecond = parseInt(getP("second"), 10) || now.getSeconds();

      const [startH, startM] = (promo.scheduleConfig.startTime || "00:00")
        .split(":")
        .map(Number);
      const [endH, endM] = (promo.scheduleConfig.endTime || "23:59")
        .split(":")
        .map(Number);

      const currentSeconds =
        currentHour * 3600 + currentMinute * 60 + currentSecond;
      const startSeconds = startH * 3600 + (startM || 0) * 60;
      const endSeconds = endH * 3600 + (endM || 0) * 60;

      let msRemaining = 0;
      if (startSeconds > endSeconds) {
        if (currentSeconds >= startSeconds) {
          msRemaining = (24 * 3600 - currentSeconds + endSeconds) * 1000;
        } else {
          msRemaining = (endSeconds - currentSeconds) * 1000;
        }
      } else {
        msRemaining = (endSeconds - currentSeconds) * 1000;
      }

      offerEndTime = now.getTime() + msRemaining;
      if (end && offerEndTime > end.getTime()) {
        offerEndTime = end.getTime();
      }
    } catch {
      if (end) offerEndTime = end.getTime();
    }
  } else {
    if (end) offerEndTime = end.getTime();
  }

  if (offerEndTime) {
    const diff = offerEndTime - now.getTime();
    if (diff > 0) {
      const h = Math.floor(diff / (1000 * 60 * 60));
      const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const s = Math.floor((diff % (1000 * 60)) / 1000);
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
  }
  return null;
};

// Mapa de afinidade terapêutica refinado para incluir Perfumaria e Conveniência obrigatoriamente
const SEARCH_CROSS_SELL_MAP: Record<string, string[]> = {
  dor: ["Analgésico", "Anti-inflamatório", "Doces", "Conveniência", "Higiene"],
  febre: ["Analgésico", "Antigripal", "Termômetro", "Doces"],
  gripe: [
    "Vitamina C",
    "Descongestionante Nasal",
    "Antigripal",
    "Lenço",
    "Conveniência",
  ],
  infantil: ["Higiene Bebê", "Fraldas", "Vitamina", "Doces", "Acessórios"],
  rosto: ["Dermocosmético", "Hidratante", "Perfumaria"],
  pele: ["Dermocosmético", "Hidratante", "Protetor Solar", "Higiene"],
  infec: ["Antibiótico", "Probiótico", "Vitamina", "Higiene"],
  gastro: ["Probiótico", "Antiácido", "Conveniência"],
  vitamin: ["Suplemento", "Minerais", "Higiene"],
  ibuprofeno: ["Analgésico", "Doces", "Absorvente", "Fralda", "Conveniência"],
  dipirona: ["Analgésico", "Doces", "Higiene", "Conveniência"],
  colica: [
    "Antiespasmódico",
    "Analgésico",
    "Bolsa Térmica",
    "Absorvente",
    "Chocolate",
    "Chá",
  ],
  menstrual: [
    "Antiespasmódico",
    "Analgésico",
    "Bolsa Térmica",
    "Absorvente",
    "Chocolate",
    "Chá",
  ],
  estomago: ["Antiácido", "Digestivo", "Chá"],
  enjoo: ["Antiemético", "Digestivo", "Chá"],
  tosse: ["Xarope", "Pastilha", "Mel", "Vitamina C"],
  alergia: ["Antialérgico", "Colírio", "Lenço"],
  olho: ["Colírio", "Soro Fisiológico", "Higiene"],
  nariz: ["Descongestionante Nasal", "Soro Fisiológico", "Lenço"],
  ferida: ["Curativo", "Antisséptico", "Pomada", "Algodão"],
  machucado: ["Curativo", "Antisséptico", "Pomada", "Algodão"],
  queimadura: ["Pomada", "Hidratante", "Curativo"],
  musculo: ["Relaxante Muscular", "Pomada", "Bolsa Térmica", "Analgésico"],
  articulacao: ["Anti-inflamatório", "Pomada", "Suplemento"],
  sono: ["Calmante", "Chá", "Higiene"],
  ansiedade: ["Calmante", "Chá", "Higiene"],
  cabelo: ["Shampoo", "Condicionador", "Vitamina", "Dermocosmético"],
  unha: ["Esmalte", "Removedor", "Vitamina", "Higiene"],
  boca: ["Antisséptico Bucal", "Fio Dental", "Escova", "Creme Dental"],
  dente: [
    "Antisséptico Bucal",
    "Fio Dental",
    "Escova",
    "Creme Dental",
    "Analgésico",
  ],
  sexo: ["Preservativo", "Lubrificante", "Higiene Íntima"],
  intimo: ["Higiene Íntima", "Absorvente", "Sabonete Íntimo"],
  diarreia: ["Probiótico", "Soro", "Antidiarreico", "Higiene"],
  "prisao de ventre": ["Laxante", "Fibras", "Probiótico"],
  constipacao: ["Laxante", "Fibras", "Probiótico"],
  azia: ["Antiácido", "Digestivo"],
  ressaca: [
    "Analgésico",
    "Antiácido",
    "Engov",
    "Epocler",
    "Hidratação",
    "Doces",
  ],
};

const TYPO_MAP: Record<string, string> = {
  doflex: "dorflex",
  neosadina: "neosaldina",
  dipiron: "dipirona",
  ibuprofen: "ibuprofeno",
  paracetamo: "paracetamol",
  tilenol: "tylenol",
  advil: "advil",
  buscopan: "buscopan",
  buscopa: "buscopan",
  epocler: "epocler",
  epocle: "epocler",
  eno: "eno",
  "sal de fruta": "sal de frutas",
  sorine: "sorine",
  neosoro: "neosoro",
  neosor: "neosoro",
  rinso: "rinso",
  rinossoro: "rinosoro",
  dorfe: "dorflex",
  dorflx: "dorflex",
  tyleno: "tylenol",
  shamp: "shampoo",
  shampo: "shampoo",
  xamp: "xampu",
  xampo: "xampu",
};

const SYNONYM_MAP: Record<string, string[]> = {
      absorvente: [
        "absorvente",
        "abs",
        "protetor",
        "intimo",
        "calcinha",
        "tampa",
        "diario",
      ],
      abs: ["absorvente", "abs"],
      gotas: ["gotas", "gts"],
      gts: ["gotas", "gts"],
      comprimido: ["comprimido", "comprimidos", "cp", "cpl", "cpr"],
      comprimidos: ["comprimido", "comprimidos", "cp", "cpl", "cpr"],
      cp: ["comprimido", "comprimidos", "cp", "cpl", "cpr"],
      cpl: ["comprimido", "comprimidos", "cp", "cpl", "cpr"],
      cpr: ["comprimido", "comprimidos", "cp", "cpl", "cpr"],
      paracetamol: ["paracetamol", "tylenol"],
      tylenol: ["paracetamol", "tylenol"],
      dipirona: ["dipirona", "novalgina"],
      novalgina: ["dipirona", "novalgina"],
      ibuprofeno: ["ibuprofeno", "alivium"],
      alivium: ["ibuprofeno", "alivium"],
      desodorante: [
        "desodorante",
        "antitranspirante",
        "rollon",
        "roll-on",
        "aerosol",
      ],
      remedio: [
        "medicamento",
        "comprimido",
        "gotas",
        "xarope",
        "pilula",
        "capsula",
      ],
      cabelo: [
        "shampoo",
        "condicionador",
        "creme",
        "mascara",
        "tinta",
        "coloracao",
      ],
      pele: ["hidratante", "protetor solar", "creme", "locao", "sabonete"],
      higiene: [
        "sabonete",
        "desodorante",
        "creme dental",
        "escova",
        "fio dental",
        "enxaguante",
        "cotonete",
        "papel higienico",
        "higiene intima",
      ],
      bebe: [
        "fralda",
        "lenco umedecido",
        "chupeta",
        "mamadeira",
        "pomada",
        "pomadinha",
      ],
      shampoo: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      sh: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      xampu: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      shamp: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      shampo: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      xamp: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
      xampo: ["shampoo", "sh", "xampu", "champu", "shamp", "shampo", "xamp", "xampo"],
  };


const levenshteinDistance = (s1: string, s2: string) => {
  if (s1.length < s2.length) return levenshteinDistance(s2, s1);
  if (s2.length === 0) return s1.length;
  let previousRow = Array.from({ length: s2.length + 1 }, (_, i) => i);
  for (let i = 0; i < s1.length; i++) {
    let currentRow = [i + 1];
    for (let j = 0; j < s2.length; j++) {
      let insertions = previousRow[j + 1] + 1;
      let deletions = currentRow[j] + 1;
      let substitutions = previousRow[j] + (s1[i] === s2[j] ? 0 : 1);
      currentRow.push(Math.min(insertions, deletions, substitutions));
    }
    previousRow = currentRow;
  }
  return previousRow[s2.length];
};

interface StorefrontProps {
  tenant: PharmacyConfig;
  products: Product[];
  promotions?: PromotionRule[];
  coupons?: CouponRule[];
  cartCount: number;
  cartItems?: CartItem[];
  onAddToCart: (
    product: Product,
    isMainProduct?: boolean,
    showGlobalToast?: boolean,
  ) => void;
  onProductClick: (product: Product) => void;
  selectedProduct?: Product | null;
  onOpenCart: () => void;
  onBack?: () => void;
  onSearch?: (term: string, count: number) => void;
  onApplyRepeatOrder?: (
    itemsToAdd: { product: Product; quantity: number }[],
    unavailableItems: string[],
  ) => void;
  repeatOrderBanner?: {
    addedCount: number;
    unavailableItems: string[];
  } | null;
  onDismissRepeatBanner?: () => void;
}

const normalizeStr = (str: string) =>
  (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const STOP_WORDS = new Set([
  "de",
  "para",
  "com",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "o",
  "a",
  "os",
  "as",
  "em",
  "um",
  "uma",
  "na",
  "no",
  "nas",
  "nos",
]);

const singularize = (word: string) => {
  if (word.length <= 3) return word; // Prevent ruining short acronyms/words
  if (word.endsWith("oes")) return word.slice(0, -3) + "ao";
  if (word.endsWith("aes")) return word.slice(0, -3) + "ao";
  if (word.endsWith("ais")) return word.slice(0, -3) + "al";
  if (word.endsWith("eis")) return word.slice(0, -3) + "el";
  if (word.endsWith("ois")) return word.slice(0, -3) + "ol";
  if (word.endsWith("uis")) return word.slice(0, -3) + "ul";
  if (word.endsWith("ns")) return word.slice(0, -2) + "m";
  if (word.endsWith("zes") || word.endsWith("res")) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
};

const getCategoryIcon = (categoryName: string) => {
  const lower = normalizeStr(categoryName);
  if (
    lower.includes("anti") ||
    lower.includes("medicament") ||
    lower.includes("remedio")
  )
    return <Pill size={16} />;
  if (lower.includes("infantil") || lower.includes("bebe"))
    return <Baby size={16} />;
  if (lower.includes("dermo") || lower.includes("beleza"))
    return <SprayCan size={16} />;
  if (lower.includes("higiene") || lower.includes("banho"))
    return <Droplets size={16} />;
  if (lower.includes("saude") || lower.includes("vitamin"))
    return <Heart size={16} />;
  if (lower.includes("aparelho")) return <Thermometer size={16} />;
  return <BriefcaseMedical size={16} />;
};

const getDepartmentIcon = (deptName: string) => {
  if (deptName === "Todos") return <Package size={28} />;
  switch (deptName) {
    case "Medicamentos":
      return <Pill size={28} />;
    case "Saúde e Bem-Estar":
    case "Bem-estar e Vitaminas":
      return <Heart size={28} />;
    case "Dermocosméticos e Beleza":
    case "Beleza e Dermo":
      return <Sparkles size={28} />;
    case "Higiene e Cuidados Pessoais":
    case "Higiene e Banho":
      return <Droplets size={28} />;
    case "Mamãe e Bebê":
      return <Baby size={28} />;
    case "Saúde, Ortopedia e Primeiros Socorros":
    case "Cuidados com a Saúde":
      return <BriefcaseMedical size={28} />;
    case "Conveniência":
      return <ShoppingBasket size={28} />;
    default:
      return <Package size={28} />;
  }
};

const getPromoIcon = (iconName?: string) => {
  switch (iconName) {
    case "Flame":
      return Flame;
    case "Gift":
      return Gift;
    case "Tag":
      return Tag;
    case "Sparkles":
      return Sparkles;
    case "Clock":
      return Clock;
    case "Percent":
      return Percent;
    default:
      return Tag;
  }
};

interface ProductCardProps {
  product: Product;
  tenant: PharmacyConfig;
  promotions?: PromotionRule[];
  onProductClick: (p: Product) => void;
  onAddToCart: (e: any, p: Product) => void;
  onNotify: (e: any, p: Product) => void;
  isCompact?: boolean;
  priority?: boolean;
  isProductInRule?: (rule: PromotionRule | CouponRule, p: Product) => boolean;
  cartItems?: CartItem[];
}

const areProductCardPropsEqual = (
  prev: ProductCardProps,
  next: ProductCardProps
): boolean => {
  // Check core product identity and properties
  if (prev.product !== next.product) {
    const p1 = prev.product;
    const p2 = next.product;
    if (
      p1.id !== p2.id ||
      p1.price !== p2.price ||
      p1.stock !== p2.stock ||
      p1.name !== p2.name ||
      p1.image !== p2.image ||
      p1.presentation !== p2.presentation ||
      p1.isFeatured !== p2.isFeatured ||
      p1.promotionalPrice !== p2.promotionalPrice ||
      p1.originalPrice !== p2.originalPrice ||
      p1.promotionType !== p2.promotionType ||
      (p1 as any)._justUpdated !== (p2 as any)._justUpdated
    ) {
      return false;
    }
  }

  // Display modes & priority
  if (prev.priority !== next.priority) return false;
  if (prev.isCompact !== next.isCompact) return false;
  if (prev.tenant.primaryColor !== next.tenant.primaryColor) return false;

  // Cart quantity check: only re-render if THIS item's cart quantity changed
  const prevQty = prev.cartItems?.find((item) => item.id === prev.product.id)?.quantity || 0;
  const nextQty = next.cartItems?.find((item) => item.id === next.product.id)?.quantity || 0;
  if (prevQty !== nextQty) return false;

  // Promotions check: only re-render if the applicable promotion for this product changed
  if (prev.promotions !== next.promotions || prev.isProductInRule !== next.isProductInRule) {
    const findPromoId = (promos?: PromotionRule[], isRuleFn?: (r: any, p: any) => boolean) => {
      if (!promos || promos.length === 0) return null;
      for (let i = 0; i < promos.length; i++) {
        const pr = promos[i];
        if (isRuleFn ? isRuleFn(pr, prev.product) : pr.specificProductIds?.includes(prev.product.id)) {
          return pr.id;
        }
      }
      return null;
    };
    if (findPromoId(prev.promotions, prev.isProductInRule) !== findPromoId(next.promotions, next.isProductInRule)) {
      return false;
    }
  }

  return true;
};

const ProductCardComponent = ({
  product,
  tenant,
  promotions = [],
  onProductClick,
  onAddToCart,
  onNotify,
  isCompact,
  priority = false,
  isProductInRule,
  cartItems = [],
}: ProductCardProps) => {
  const isOutOfStock = product.stock <= 0;
  const cartItem = cartItems?.find((item) => item.id === product.id);
  const itemQuantity = cartItem ? (cartItem.quantity || 0) : 0;
  const hasDiscount = Boolean(
    (product.originalPrice && product.originalPrice > product.price) ||
    (product.promotionalPrice && product.promotionalPrice > 0 && product.promotionalPrice < (product.originalPrice || product.price))
  );
  const isKit = Boolean(product.promotionType === "BUY_X_PAY_Y");
  const isDiscountOnQty = Boolean(product.promotionType === "DISCOUNT_ON_QTY");

  const activePromo = useMemo(() => {
    if (!promotions || promotions.length === 0) return null;
    return promotions.find((p) => {
      if (isProductInRule) {
        return isProductInRule(p, product);
      }
      
      if (p.targetType === "PRODUCT" && p.targetValue === product.id)
        return true;
      if (p.targetType === "CATEGORY" && p.targetValue === product.category)
        return true;
      if (
        p.targetType === "MANUFACTURER" &&
        p.targetValue === product.manufacturer
      )
        return true;
      if (
        p.targetType === "SPECIFIC_SELECTION" &&
        p.specificProductIds?.includes(product.id)
      )
        return true;
      return false;
    }) || null;
  }, [promotions, product, isProductInRule]);

    const volumePromo = useMemo(() => {
      return getProductVolumePromotionInfo(product, promotions);
    }, [product, promotions]);

    // Preço unitário avulso (vigente para compra de 1 unidade avulsa)
    let unitPrice = product.price;
    let hasDirectDiscount = false;
    let directOriginalPrice = product.originalPrice ?? product.price;
    let promoDescription = "";

    // 1. Desconto direto no item avulso (remarcação simples DE / POR do produto)
    const effectiveDirectPromo = (product.promotional_price !== undefined && product.promotional_price !== null)
      ? Number(product.promotional_price)
      : (product.promotionalPrice ? Number(product.promotionalPrice) : null);

    if (
      effectiveDirectPromo &&
      effectiveDirectPromo > 0 &&
      effectiveDirectPromo < product.price &&
      (product.promo_type === 'simple' || product.promotionType === 'DISCOUNT' || !product.promo_type || product.promo_type === 'none')
    ) {
      unitPrice = effectiveDirectPromo;
      directOriginalPrice = product.price;
      hasDirectDiscount = true;
    } else if (product.originalPrice && product.originalPrice > product.price) {
      unitPrice = product.price;
      directOriginalPrice = product.originalPrice;
      hasDirectDiscount = true;
    }

    // 2. Desconto direto via oferta externa (ex: % de desconto avulso imediato)
    if (activePromo) {
      if (
        activePromo.type === "LIGHTNING_OFFER" &&
        activePromo.lightningDiscountPercentage &&
        activePromo.lightningDiscountPercentage > 0
      ) {
        const discounted = Number(
          (product.price * (1 - activePromo.lightningDiscountPercentage / 100)).toFixed(2)
        );
        if (discounted < unitPrice) {
          directOriginalPrice = product.price;
          unitPrice = discounted;
          hasDirectDiscount = true;
          promoDescription = "OFERTA RELÂMPAGO";
        }
      } else if (activePromo.type === "VARIABLE_COMBO") {
        const comboPrice = activePromo.comboPrice ?? activePromo.payY ?? 0;
        promoDescription = `Combo Especial: ${activePromo.name} por R$ ${Number(comboPrice).toFixed(2).replace(".", ",")}`;
      }
    }

    // 3. Se for promoção condicional de volume / kit:
    // O preço unitário avulso NUNCA é substituído pelo preço rateado!
    if (volumePromo) {
      promoDescription = volumePromo.auxText;
    }

    const [imgError, setImgError] = useState(false);
    const [isAdding, setIsAdding] = useState(false);

    const isCorruptedImg = (u?: string | null) => {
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

    let displayImage = !isCorruptedImg(product.image) ? fixImageUrl(product.image, 240) : null;
    const isGeneric =
      product.drugType?.trim().toLowerCase() === "genérico" ||
      product.drugType?.trim().toLowerCase() === "generico" ||
      /\b(generico|genérico|gen\.)\b/i.test(product.name || "");
    if (isGeneric) {
      const mfgKey = product.manufacturer
        ? Object.keys(tenant.manufacturerLogos || {}).find(
            (k) =>
              k.trim().toLowerCase() ===
              product.manufacturer?.trim().toLowerCase(),
          )
        : null;
      const isScrapedEanImage = Boolean(product.image && String(product.image).includes("/products/ean/"));
      if ((!displayImage || isScrapedEanImage) && mfgKey && tenant.manufacturerLogos?.[mfgKey]) {
        displayImage = fixImageUrl(tenant.manufacturerLogos[mfgKey], 240);
      } else if (!displayImage || isScrapedEanImage) {
        displayImage = GENERIC_PLACEHOLDER;
      }
    }

    const handleAddToCart = (e: React.MouseEvent) => {
      e.stopPropagation();

      // Fly to cart animation
      const button = e.currentTarget as HTMLButtonElement;
      const rect = button.getBoundingClientRect();

      const ghost = document.createElement("div");
      ghost.className =
        "fixed z-[9999] w-5 h-5 rounded-full shadow-lg pointer-events-none flex items-center justify-center";
      ghost.style.backgroundColor = tenant.primaryColor;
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
      } else {
        ghost.style.transform = "translateY(-100px) scale(0)";
        ghost.style.opacity = "0";
      }

      setTimeout(() => {
        if (document.body.contains(ghost)) {
          document.body.removeChild(ghost);
        }
      }, 600);

      // Button state
      setIsAdding(true);
      onAddToCart(e, product);

      setTimeout(() => {
        setIsAdding(false);
      }, 500);
    };

    return (
      <div
        className={`bg-white rounded-[1.5rem] md:rounded-[2rem] border border-gray-100 overflow-hidden shadow-sm hover:shadow-xl transition-all duration-300 flex flex-col group h-full ${isOutOfStock ? "opacity-80" : ""} ${!isCompact ? "w-full" : ""} ${isCompact ? "min-w-[140px] md:min-w-[180px]" : ""} ${product.isFeatured ? "ring-2 ring-yellow-400 ring-inset" : ""} ${(product as any)._justUpdated ? "ring-2 ring-orange-400 ring-inset scale-[1.02]" : ""}`}
      >
        <div
          className={`relative cursor-pointer flex items-center justify-center overflow-hidden bg-white ${isCompact ? "h-24 md:h-32 p-2" : "h-32 md:h-44 p-3"}`}
          onClick={() => onProductClick(product)}
        >
          {itemQuantity > 0 && (
            <span className="cart-item-quantity-badge absolute top-2 left-2 z-10 bg-emerald-600 text-white font-black text-[9px] md:text-[10px] px-2 py-0.5 rounded-full shadow-lg flex items-center gap-1 animate-in zoom-in duration-200">
              <ShoppingBag size={10} strokeWidth={3} />
              {itemQuantity}
            </span>
          )}

          {displayImage && !imgError ? (
            <img
              src={displayImage}
              className="max-w-full max-h-full object-contain group-hover:scale-105 transition-transform duration-300"
              alt={product.name}
              onError={() => setImgError(true)}
              loading={priority ? "eager" : "lazy"}
              decoding="async"
              fetchPriority={priority ? "high" : "low"}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gray-50 rounded-2xl">
              <Package className="text-gray-200" size={24} />
            </div>
          )}

          {!isOutOfStock &&
            Boolean(
              volumePromo ||
              hasDirectDiscount ||
              activePromo ||
              product.isFeatured ||
              (product as any)._justUpdated
            ) && (
              <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
                {Boolean((product as any)._justUpdated) && (
                  <span className="bg-orange-500 text-white px-2 py-0.5 rounded-lg text-[7px] md:text-[9px] font-black uppercase tracking-widest shadow-lg flex items-center gap-1 animate-pulse">
                    Atualizado
                  </span>
                )}
                {Boolean(product.isFeatured) && (
                  <span className="bg-yellow-400 text-white px-2 py-0.5 rounded-lg text-[7px] md:text-[9px] font-black uppercase tracking-widest shadow-lg flex items-center gap-1">
                    <Star size={10} fill="currentColor" strokeWidth={4} />{" "}
                    Destaque
                  </span>
                )}
                {Boolean(volumePromo) ? (
                  <span className="bg-gradient-to-r from-amber-500 via-orange-600 to-red-600 text-white px-2.5 py-1 rounded-xl text-[8px] md:text-[10px] font-black uppercase tracking-wider shadow-xl flex items-center gap-1 animate-pulse border border-white/20">
                    {volumePromo.badgeText}
                  </span>
                ) : Boolean(activePromo) ? (
                  <span className="bg-gradient-to-r from-red-600 to-rose-600 text-white px-2.5 py-1 rounded-xl text-[8px] md:text-[10px] font-black uppercase tracking-wider shadow-xl flex items-center gap-1 animate-pulse border border-white/20">
                    <Tag size={10} strokeWidth={4} />
                    {activePromo.type === "VARIABLE_COMBO"
                      ? `COMBO POR R$ ${Number(activePromo.comboPrice ?? activePromo.payY ?? 0).toFixed(2).replace(".", ",")}`
                      : activePromo.type === "LIGHTNING_OFFER" &&
                          activePromo.lightningDiscountPercentage
                        ? `GANHE ${activePromo.lightningDiscountPercentage}% OFF`
                        : activePromo.name}
                  </span>
                ) : Boolean(hasDirectDiscount) ? (
                  <span className="bg-gradient-to-r from-red-500 to-orange-500 text-white px-2.5 py-1 rounded-xl text-[8px] md:text-[10px] font-black uppercase tracking-wider shadow-xl flex items-center gap-1 animate-pulse border border-white/20">
                    <Percent size={10} strokeWidth={4} /> {
                      (product.promotional_price || product.promotionalPrice) && (Number(directOriginalPrice) > Number(unitPrice))
                        ? `DE R$ ${Number(directOriginalPrice).toFixed(2).replace('.', ',')} POR R$ ${Number(unitPrice).toFixed(2).replace('.', ',')}`
                        : 'Oferta'
                    }
                  </span>
                ) : null}
              </div>
            )}

          {isOutOfStock && (
            <div className="absolute inset-0 bg-white/60 backdrop-blur-[2px] flex items-center justify-center z-10">
              <span className="bg-gray-900 text-white px-2 py-1 rounded-xl font-black uppercase tracking-widest text-[7px] md:text-[8px]">
                Esgotado
              </span>
            </div>
          )}
        </div>

        <div
          className={`${isCompact ? "p-2" : "p-3 md:p-4"} pt-0 flex-1 flex flex-col`}
        >
          {!isCompact && (
            <div className="flex flex-col mb-1">
              <span className="text-[7px] md:text-[8px] font-black uppercase tracking-widest truncate text-gray-400">
                {product.category}
              </span>
              {product.manufacturer && product.manufacturer !== "Outros" && (
                <span className="text-[7px] md:text-[9px] font-black uppercase tracking-widest truncate text-emerald-600">
                  {product.manufacturer}
                </span>
              )}
            </div>
          )}
          <h3
            className={`font-bold text-gray-900 line-clamp-2 leading-snug ${isCompact ? "text-[10px] md:text-[12px] mb-1" : "text-[11px] md:text-[13px] mb-0.5"}`}
          >
            {product.name}
          </h3>
          {product.presentation && (
            <p
              className={`text-gray-400 font-bold uppercase tracking-tight mb-2 ${isCompact ? "text-[7px] md:text-[8px]" : "text-[8px] md:text-[10px]"}`}
            >
              {product.presentation}
            </p>
          )}
          {isControlledProduct(product) && (
            <div className="mb-2">
              <span className="bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded text-[8px] font-black uppercase tracking-widest flex items-center gap-1 w-fit">
                <AlertTriangle size={8} /> Receita
              </span>
            </div>
          )}
          <div className="flex flex-col gap-2 mt-auto">
            <div>
              {hasDirectDiscount && directOriginalPrice > unitPrice && (
                <div className="flex items-center gap-1.5 leading-none mb-0.5">
                  <p className="text-[9px] md:text-[11px] text-gray-400 font-bold line-through">
                    De: R$ {directOriginalPrice.toFixed(2)}
                  </p>
                  <span className="bg-red-50 text-red-600 text-[8px] md:text-[9px] font-black px-1.5 py-0.2 rounded font-mono">
                    -{Math.round(((directOriginalPrice - unitPrice) / directOriginalPrice) * 100)}%
                  </span>
                </div>
              )}
              <div className="flex items-baseline gap-1">
                <p
                  className={`font-black ${hasDirectDiscount ? "text-red-600" : "text-gray-900"} ${isCompact ? "text-xs md:text-sm" : "text-sm md:text-lg"}`}
                >
                  {hasDirectDiscount ? "Por: " : ""}R$ {unitPrice.toFixed(2)}
                </p>
                <span className="text-[9px] text-gray-400 font-semibold">un</span>
              </div>
              {volumePromo ? (
                <div className="mt-1 bg-amber-50 border border-amber-200/80 rounded-lg px-2 py-0.5 w-fit shadow-2xs">
                  <p className="text-[8px] md:text-[9.5px] text-amber-900 font-extrabold leading-tight">
                    {volumePromo.auxText}
                  </p>
                </div>
              ) : promoDescription && !isCompact ? (
                <p className="text-[8px] md:text-[9px] text-emerald-600 font-bold mt-1 leading-tight">
                  {promoDescription}
                </p>
              ) : null}
            </div>

            {isOutOfStock ? (
              <button
                onClick={(e) => onNotify(e, product)}
                className="w-full py-2 bg-gray-900 text-white rounded-xl font-black text-[7px] md:text-[8px] uppercase tracking-widest hover:bg-black transition-all flex items-center justify-center gap-1.5"
              >
                <AlertCircle size={12} /> Avise-me quando chegar
              </button>
            ) : (
              <button
                onClick={handleAddToCart}
                disabled={isAdding}
                className={`w-full py-2 rounded-xl flex items-center justify-center text-white shadow-lg active:scale-95 transition-all font-black text-[9px] md:text-[10px] uppercase gap-2 ${isAdding ? "scale-95 opacity-90" : ""}`}
                style={{
                  backgroundColor: isAdding ? "#10b981" : tenant.primaryColor,
                }}
              >
                {isAdding ? (
                  <>
                    <CheckCircle2
                      size={14}
                      strokeWidth={3}
                      className="animate-in zoom-in duration-200"
                    />{" "}
                    Adicionado
                  </>
                ) : (
                  <>
                    <Plus size={14} strokeWidth={3} /> Adicionar
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    );
};

const ProductCard = React.memo(ProductCardComponent, areProductCardPropsEqual);

const SearchInput = React.memo(({
  initialValue,
  onChange,
  onFocus,
  onSubmit,
  isSearching = false,
}: {
  initialValue: string;
  onChange: (val: string) => void;
  onFocus: () => void;
  onSubmit: () => void;
  isSearching?: boolean;
}) => {
  const [localValue, setLocalValue] = useState(initialValue);
  const [isDebouncing, setIsDebouncing] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setLocalValue(initialValue);
    setIsDebouncing(false);
  }, [initialValue]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setLocalValue(val);

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (val.trim().length === 0) {
      setIsDebouncing(false);
      onChangeRef.current("");
      return;
    }

    setIsDebouncing(true);
    debounceTimerRef.current = setTimeout(() => {
      setIsDebouncing(false);
      onChangeRef.current(val);
    }, 220);
  };

  const handleClear = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setLocalValue("");
    setIsDebouncing(false);
    onChangeRef.current("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setIsDebouncing(false);
    onChangeRef.current(localValue);
    onSubmit();
  };

  const showSpinner = isDebouncing || isSearching;

  return (
    <form
      onSubmit={handleSubmit}
      className="relative w-full max-w-3xl mx-auto"
    >
      <button
        type="submit"
        className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 bg-transparent border-none transition-colors"
        aria-label="Buscar"
      >
        <Search size={18} />
      </button>
      <input
        type="text"
        placeholder="O que você precisa hoje?"
        className="w-full bg-slate-100 hover:bg-slate-50 focus:bg-white pl-11 pr-10 py-2 sm:py-2.5 rounded-full font-medium shadow-inner outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-500 transition-all text-gray-900 border border-slate-200 text-sm"
        value={localValue}
        onChange={handleChange}
        onFocus={onFocus}
      />
      {showSpinner ? (
        <span
          aria-label="Buscando..."
          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-red-500 pointer-events-none flex items-center"
        >
          <Loader2 size={16} className="animate-spin" />
        </span>
      ) : localValue.length > 0 ? (
        <button
          type="button"
          onClick={handleClear}
          aria-label="Limpar busca"
          className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600 rounded-full transition-colors"
        >
          <X size={15} />
        </button>
      ) : null}
    </form>
  );
});

const SmartBanner: React.FC<{
  searchTerm: string;
  selectedCategory: string;
  onCategorySelect: (cat: string) => void;
  tenant: PharmacyConfig;
  promotions?: PromotionRule[];
  products?: Product[];
  onSelectPromotion?: (promoId: string | null) => void;
  isProductInRule?: (rule: PromotionRule | CouponRule, p: Product) => boolean;
}> = ({
  searchTerm,
  selectedCategory,
  onCategorySelect,
  tenant,
  promotions = [],
  products = [],
  onSelectPromotion,
  isProductInRule,
}) => {
  const [bannerState, setBannerState] = useState<
    "health" | "beauty" | "kids" | "default"
  >("default");

  // Trava de segurança: verifica se uma promoção possui ao menos 1 produto participante com estoque > 0
  const promoHasStock = useCallback(
    (promo: PromotionRule): boolean => {
      if (!promo || !products || products.length === 0) return false;
      return products.some((p) => {
        if (!p || (p.stock ?? 0) <= 0) return false;
        if (isProductInRule) {
          try {
            return isProductInRule(promo, p);
          } catch {
            return false;
          }
        }
        if (
          promo.targetType === "SPECIFIC_SELECTION" ||
          promo.type === "VARIABLE_COMBO"
        ) {
          const ids = promo.comboProducts?.length
            ? promo.comboProducts
            : promo.specificProductIds || [];
          return (
            ids.includes(p.id) || (p.barcode ? ids.includes(p.barcode) : false)
          );
        }
        if (promo.targetType === "PRODUCT") {
          return (
            p.id === promo.targetValue ||
            (p.barcode ? p.barcode === promo.targetValue : false)
          );
        }
        if (promo.targetType === "CATEGORY") {
          const norm = (s?: string) => (s || "").toLowerCase().trim();
          return norm(p.category) === norm(promo.targetValue);
        }
        if (promo.targetType === "MANUFACTURER") {
          const norm = (s?: string) => (s || "").toLowerCase().trim();
          return norm(p.manufacturer) === norm(promo.targetValue);
        }
        return false;
      });
    },
    [products, isProductInRule],
  );

  // Busca a promoção ativa com estoque para o banner
  const activePromoForBanner = useMemo(() => {
    if (!promotions || promotions.length === 0) return null;

    // 1. Promoção explicitamente configurada com show_banner_card === true que tenha estoque > 0
    const explicitPromos = promotions.filter(
      (p) => p.show_banner_card === true && promoHasStock(p),
    );
    if (explicitPromos.length > 0) return explicitPromos[0];

    // 2. Promoção ativa (onde show_banner_card !== false) com estoque > 0
    const candidatePromos = promotions.filter(
      (p) => p.show_banner_card !== false && promoHasStock(p),
    );
    const beautyOrBuyX = candidatePromos.find((p) => {
      if (p.type === "BUY_X_PAY_Y") return true;
      const val = (p.targetValue || "").toLowerCase();
      const name = (p.name || "").toLowerCase();
      return (
        val.includes("higiene") ||
        val.includes("beleza") ||
        val.includes("perfumaria") ||
        name.includes("higiene") ||
        name.includes("beleza") ||
        name.includes("desodorante") ||
        name.includes("autocuidado")
      );
    });
    if (beautyOrBuyX) return beautyOrBuyX;

    if (candidatePromos.length > 0) return candidatePromos[0];

    return null;
  }, [promotions, promoHasStock]);

  // Texto dinâmico: banner_headline customizado ou fallback para promo.name / promo.title
  const promoHeadline = useMemo(() => {
    if (!activePromoForBanner) return "";
    const headline = activePromoForBanner.banner_headline?.trim();
    if (headline) return headline;
    return (
      activePromoForBanner.name ||
      (activePromoForBanner as any).title ||
      "Oferta Especial"
    );
  }, [activePromoForBanner]);

  useEffect(() => {
    if (!tenant.enableSmartBanners) {
      setBannerState("default");
      return;
    }

    const normalize = (s: string) =>
      (s || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    const term = normalize(searchTerm);
    const cat = normalize(selectedCategory);

    const isHealth =
      term.includes("dipirona") ||
      term.includes("paracetamol") ||
      term.includes("dor") ||
      term.includes("febre") ||
      term.includes("analgesico") ||
      term.includes("ibuprofeno") ||
      cat.includes("medicamento") ||
      cat.includes("saude");
    const isHygiene =
      term.includes("desodorante") ||
      term.includes("shampoo") ||
      term.includes("sh") ||
      term.includes("xampu") ||
      term.includes("sabonete") ||
      cat.includes("higiene") ||
      cat.includes("beleza") ||
      cat.includes("perfumaria");
    const isBaby =
      term.includes("fralda") ||
      term.includes("bebe") ||
      term.includes("infantil") ||
      cat.includes("infantil");

    if (isHealth && tenant.smartBanners?.["health"]?.enabled !== false) {
      setBannerState("health");
    } else if (isBaby && tenant.smartBanners?.["kids"]?.enabled !== false) {
      setBannerState("kids");
    } else if (
      isHygiene &&
      tenant.smartBanners?.["beauty"]?.enabled !== false &&
      !!activePromoForBanner
    ) {
      setBannerState("beauty");
    } else if (activePromoForBanner?.show_banner_card === true) {
      setBannerState("beauty");
    } else {
      setBannerState("default");
    }
  }, [
    searchTerm,
    selectedCategory,
    tenant.enableSmartBanners,
    tenant.smartBanners,
    activePromoForBanner,
  ]);

  useEffect(() => {
    if (!tenant.enableSmartBanners) return;
    if (searchTerm || selectedCategory !== "Todos") return;

    // Só alterna para o banner de promoção ("beauty") se houver promoção com estoque > 0
    const isBeautyEnabled =
      tenant.smartBanners?.["beauty"]?.enabled !== false &&
      !!activePromoForBanner;
    const isDefaultEnabled =
      tenant.smartBanners?.["default"]?.enabled !== false;

    if (!isBeautyEnabled || !isDefaultEnabled) return;

    const interval = setInterval(() => {
      setBannerState((prev) => {
        if (prev === "default") return "beauty";
        if (prev === "beauty") return "default";
        return "default";
      });
    }, 5000);
    return () => clearInterval(interval);
  }, [
    tenant.enableSmartBanners,
    tenant.smartBanners,
    searchTerm,
    selectedCategory,
    activePromoForBanner,
  ]);

  const defaultBanners = {
    health: {
      text: "🩺 Cuide de quem você ama: Kit Imunidade com 15% OFF.",
      action: () => onCategorySelect("Vitamina"),
      bg: "bg-blue-50 text-blue-700 border-blue-100",
    },
    beauty: {
      text: promoHeadline || "✨ Rotina de autocuidado: Oferta Especial",
      action: () => {
        if (activePromoForBanner && onSelectPromotion) {
          onSelectPromotion(activePromoForBanner.id);
        } else if (
          activePromoForBanner?.targetType === "CATEGORY" &&
          activePromoForBanner.targetValue
        ) {
          onCategorySelect(activePromoForBanner.targetValue);
        } else {
          onCategorySelect("Higiene");
        }
      },
      bg: "bg-purple-50 text-purple-700 border-purple-100",
    },
    kids: {
      text: "👶 Mundo Baby: Descontos especiais em fraldas e leites.",
      action: () => onCategorySelect("Infantil"),
      bg: "bg-pink-50 text-pink-700 border-pink-100",
    },
    default: {
      text: "🚀 Entrega Flash: Peça agora e receba em até 60 minutos!",
      action: null,
      bg: "bg-emerald-50 text-emerald-700 border-emerald-100",
    },
  };

  const currentTheme = bannerState;

  if (
    !tenant.enableSmartBanners &&
    (!activePromoForBanner || activePromoForBanner.show_banner_card !== true)
  ) {
    return null;
  }

  const isCurrentBannerEnabled =
    tenant.smartBanners?.[currentTheme]?.enabled !== false;
  if (
    !isCurrentBannerEnabled &&
    (!activePromoForBanner || activePromoForBanner.show_banner_card !== true)
  ) {
    return null;
  }

  // Trava de Segurança contra Tela Vazia: se for o tema de promoção ("beauty") e não houver promoção com estoque > 0, oculta silenciosamente sem gerar erros!
  if (currentTheme === "beauty" && !activePromoForBanner) {
    return null;
  }

  const customImage = tenant.smartBanners?.[currentTheme]?.imageUrl;
  const fallbackBanner = defaultBanners[currentTheme];

  if (customImage) {
    return (
      <div
        className="w-full h-32 md:h-48 rounded-3xl mb-8 overflow-hidden cursor-pointer shadow-md hover:shadow-lg transition-all"
        onClick={fallbackBanner.action ? fallbackBanner.action : undefined}
      >
        <img
          src={customImage}
          alt={`Banner ${currentTheme}`}
          className="w-full h-full object-cover"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  return (
    <div
      className={`w-full py-3 px-4 rounded-2xl border mb-6 flex items-center justify-between transition-all duration-500 shadow-sm ${fallbackBanner.bg} ${fallbackBanner.action ? "cursor-pointer hover:shadow-md" : ""}`}
      onClick={fallbackBanner.action ? fallbackBanner.action : undefined}
    >
      <span className="font-bold text-sm md:text-base">
        {fallbackBanner.text}
      </span>
      {fallbackBanner.action && (
        <ChevronRight size={20} className="opacity-50" />
      )}
    </div>
  );
};

// Generic component for horizontal scrolling with fade overlay and arrow navigation
const ScrollableRow: React.FC<{
  children: React.ReactNode;
  wrapperClassName?: string;
  innerClassName?: string;
}> = ({ children, wrapperClassName = "", innerClassName = "" }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [showLeftArrow, setShowLeftArrow] = useState(false);
  const [showRightArrow, setShowRightArrow] = useState(false);

  const checkScroll = useCallback(() => {
    if (containerRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = containerRef.current;
      setShowLeftArrow(scrollLeft > 0);
      setShowRightArrow(Math.ceil(scrollLeft + clientWidth) < scrollWidth);
    }
  }, []);

  useEffect(() => {
    checkScroll();
    const currentRef = containerRef.current;
    if (currentRef) {
      currentRef.addEventListener("scroll", checkScroll, { passive: true });
      window.addEventListener("resize", checkScroll, { passive: true });
      // Recheck when children change/load
      const observer = new MutationObserver(checkScroll);
      observer.observe(currentRef, { childList: true, subtree: true });
      return () => {
        currentRef.removeEventListener("scroll", checkScroll);
        window.removeEventListener("resize", checkScroll);
        observer.disconnect();
      };
    }
  }, [checkScroll, children]);

  const scrollBy = (direction: "left" | "right") => {
    if (containerRef.current) {
      const scrollAmount = Math.max(containerRef.current.clientWidth / 2, 200);
      containerRef.current.scrollBy({
        left: direction === "left" ? -scrollAmount : scrollAmount,
        behavior: "smooth",
      });
    }
  };

  return (
    <div className={`relative group ${wrapperClassName}`}>
      <div
        ref={containerRef}
        className={`overflow-x-auto no-scrollbar scrollbar-none snap-x snap-mandatory ${innerClassName}`}
      >
        {children}
      </div>

      {/* Fade Overlays */}
      <div
        className={`absolute top-0 right-0 bottom-0 w-16 bg-gradient-to-l from-white to-transparent pointer-events-none transition-opacity duration-300 z-10 ${showRightArrow ? "opacity-100" : "opacity-0"}`}
      ></div>
      <div
        className={`absolute top-0 left-0 bottom-0 w-16 bg-gradient-to-r from-white to-transparent pointer-events-none transition-opacity duration-300 z-10 ${showLeftArrow ? "opacity-100" : "opacity-0"}`}
      ></div>

      {/* Navigation Arrows (Desktop Only) */}
      <button
        type="button"
        onClick={() => scrollBy("left")}
        className={`hidden lg:flex absolute top-1/2 left-1 -translate-y-1/2 z-20 w-8 h-8 items-center justify-center rounded-full bg-white/95 text-gray-700 shadow-md border border-gray-200/80 opacity-85 hover:opacity-100 hover:scale-105 hover:bg-white transition-all cursor-pointer ${!showLeftArrow && "pointer-events-none !opacity-0"}`}
        aria-label="Scroll left"
      >
        <ChevronLeft size={18} />
      </button>
      <button
        type="button"
        onClick={() => scrollBy("right")}
        className={`hidden lg:flex absolute top-1/2 right-1 -translate-y-1/2 z-20 w-8 h-8 items-center justify-center rounded-full bg-white/95 text-gray-700 shadow-md border border-gray-200/80 opacity-85 hover:opacity-100 hover:scale-105 hover:bg-white transition-all cursor-pointer ${!showRightArrow && "pointer-events-none !opacity-0"}`}
        aria-label="Scroll right"
      >
        <ChevronRight size={18} />
      </button>
    </div>
  );
};

const HighlightText: React.FC<{ text: string; query: string }> = ({
  text,
  query,
}) => {
  if (!query) return <>{text}</>;

  const tokens = query
    .split(/\s+/)
    .filter((t) => t.trim().length > 0)
    .sort((a, b) => b.length - a.length);

  if (tokens.length === 0) return <>{text}</>;

  const escapeRegExp = (str: string) =>
    str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const safePattern = tokens
    .map((t) => {
      if (t.length === 1) {
        return `\\b${escapeRegExp(t)}\\b`;
      }
      return escapeRegExp(t);
    })
    .join("|");

  const regex = new RegExp(`(${safePattern})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, i) =>
        part && tokens.some((t) => part.toLowerCase() === t.toLowerCase()) ? (
          <mark
            key={i}
            className="bg-emerald-100 text-emerald-800 rounded-[4px] px-0.5 font-bold"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
};

interface PromoLookup {
  idSet: Set<string>;
  barcodeSet: Set<string>;
  matches: (p: Product) => boolean;
}

const buildPromoLookup = (
  rule: PromotionRule | CouponRule,
  matrizProducts: Product[] = [],
  tenantId?: string
): PromoLookup => {
  const isNetworkScope = rule.scope === "NETWORK" || (tenantId && rule.tenantId !== tenantId);
  let rawIds: string[] = [];
  if ("type" in rule && (rule.type === "VARIABLE_COMBO" || (rule.type as string) === "COMBO_VARIABLE")) {
    rawIds = (rule.comboProducts && rule.comboProducts.length > 0)
      ? rule.comboProducts
      : (rule.specificProductIds || []);
  } else if (rule.targetType === "SPECIFIC_SELECTION") {
    rawIds = rule.specificProductIds || (rule as any).applicableProducts || [];
  } else if (rule.targetType === "PRODUCT" && rule.targetValue) {
    rawIds = [rule.targetValue];
  }

  const idSet = new Set<string>(rawIds);
  const barcodeSet = new Set<string>();

  if (isNetworkScope && matrizProducts.length > 0 && idSet.size > 0) {
    for (let i = 0; i < matrizProducts.length; i++) {
      const mp = matrizProducts[i];
      if (mp.barcode && idSet.has(mp.id)) {
        barcodeSet.add(mp.barcode);
      }
    }
  }

  const norm = (s?: string) => (s || "").toLowerCase().trim();
  const targetCat = rule.targetType === "CATEGORY" ? norm(rule.targetValue) : null;
  const targetMfg = rule.targetType === "MANUFACTURER" ? norm(rule.targetValue) : null;
  const isAll = rule.targetType === "ALL";

  const matches = (p: Product): boolean => {
    if (!p || !p.id) return false;
    if (isAll) return true;
    if (idSet.has(p.id)) return true;
    if (p.barcode && idSet.has(p.barcode)) return true;
    if (isNetworkScope && p.barcode && barcodeSet.has(p.barcode)) return true;
    if (targetCat && norm(p.category) === targetCat) return true;
    if (targetMfg && norm(p.manufacturer) === targetMfg) return true;
    return false;
  };

  return { idSet, barcodeSet, matches };
};

const StorefrontComponent: React.FC<StorefrontProps> = ({
  tenant,
  products,
  promotions = [],
  coupons = [],
  cartCount,
  cartItems = [],
  onAddToCart,
  onProductClick,
  selectedProduct = null,
  onOpenCart,
  onBack,
  onSearch,
  onApplyRepeatOrder,
  repeatOrderBanner = null,
  onDismissRepeatBanner,
}) => {
  const INITIAL_PAGE_SIZE = 24;
  const BATCH_PAGE_SIZE = 24;
  const [isPendingFilter, startFilterTransition] = useTransition();
  const [pendingPromoId, setPendingPromoId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [matrizProducts, setMatrizProducts] = useState<Product[]>([]);
  const [visibleCount, setVisibleCount] = useState(INITIAL_PAGE_SIZE);
  const searchCache = useRef<Record<string, Product[]>>({});
  const sentinelRef = useRef<HTMLDivElement>(null);
  const originCapturedRef = useRef(false);
  const repeatOrderProcessedRef = useRef<string | null>(null);

  // Captura imediata da origem do pedido antes de qualquer limpeza de query params
  if (!originCapturedRef.current) {
    originCapturedRef.current = true;
    captureAndPersistOrderOrigin();
  }

  useEffect(() => {
    captureAndPersistOrderOrigin();
  }, [tenant?.id]);

  // Link Mágico "Repetir Pedido em 1 Toque" (?repetir=id1:qtd1,id2:qtd2&origem=recompra)
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!tenant?.id || !products || products.length === 0) return;

    let rawRepeat = "";
    try {
      const params = new URLSearchParams(window.location.search);
      rawRepeat = (params.get("repetir") || "").trim();
      if (!rawRepeat) {
        rawRepeat = (sessionStorage.getItem("ff_repeat_order") || "").trim();
      }
    } catch {
      return;
    }

    if (!rawRepeat) return;
    const processKey = `${tenant?.id || ""}:${rawRepeat}`;
    if (repeatOrderProcessedRef.current === processKey) return;
    repeatOrderProcessedRef.current = processKey;

    // 1. Garante captura da origem 'recompra' ANTES de limpar a URL
    try {
      const currentParams = new URLSearchParams(window.location.search);
      const hasExplicitOrigin =
        currentParams.has("origem") || currentParams.has("utm_source");
      captureAndPersistOrderOrigin(
        hasExplicitOrigin ? window.location.search : "?origem=recompra",
      );
      sessionStorage.removeItem("ff_repeat_order");

      if (currentParams.has("repetir") || currentParams.has("origem")) {
        currentParams.delete("repetir");
        currentParams.delete("origem");
        const cleanSearch = currentParams.toString();
        const nextUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}${window.location.hash || ""}`;
        window.history.replaceState(window.history.state, "", nextUrl);
      }
    } catch {
      captureAndPersistOrderOrigin("?origem=recompra");
    }

    // 2. Resolve os itens no catálogo atual com estoque > 0 e preços atualizados do ERP
    const parsedEntries = parseRepeatOrderParam(rawRepeat);
    if (parsedEntries.length === 0) return;

    const availableToAdd: { product: Product; quantity: number }[] = [];
    const unavailableNames: string[] = [];

    for (const entry of parsedEntries) {
      const matched = matchCatalogProduct(entry.id, products);
      if (matched && isValidStoreProduct(matched)) {
        availableToAdd.push({
          product: matched,
          quantity: Math.max(1, Math.min(entry.quantity, matched.stock)),
        });
      } else {
        unavailableNames.push(
          matched?.name ? matched.name : `Item #${entry.id}`,
        );
      }
    }

    if (onApplyRepeatOrder) {
      onApplyRepeatOrder(availableToAdd, unavailableNames);
    } else if (availableToAdd.length > 0) {
      availableToAdd.forEach(({ product }) => onAddToCart(product, false, false));
      onOpenCart();
    }
  }, [products, tenant?.id, onApplyRepeatOrder, onAddToCart, onOpenCart]);

  // Filtro obrigatório e estrito em todas as listagens da Vitrine Pública (preço > 0 e estoque > 0)
  const validStoreProducts = useMemo(() => {
    return (products || []).filter(isValidStoreProduct);
  }, [products]);

  // Índice pré-normalizado de busca (computado 1x por catálogo, elimina normalizeStr NFD O(N) em cada tecla)
  const searchIndexedMap = useMemo(() => {
    const map = new Map<
      string,
      {
        nameNorm: string;
        activeNorm: string;
        typeNorm: string;
        manufNorm: string;
        catNorm: string;
        indNorm: string;
        presNorm: string;
        hasValidImg: boolean;
      }
    >();
    for (let i = 0; i < validStoreProducts.length; i++) {
      const p = validStoreProducts[i];
      if (!p || !p.id) continue;
      map.set(p.id, {
        nameNorm: normalizeStr(p.name || ""),
        activeNorm: normalizeStr(p.activePrinciple || ""),
        typeNorm: normalizeStr(p.drugType || ""),
        manufNorm: normalizeStr(p.manufacturer || ""),
        catNorm: normalizeStr(p.category || ""),
        indNorm: normalizeStr(p.indications || ""),
        presNorm: normalizeStr(p.presentation || ""),
        hasValidImg: hasValidProductImage(p),
      });
    }
    return map;
  }, [validStoreProducts]);

  useEffect(() => {
    if (tenant?.networkId && tenant.networkId !== tenant.id) {
      getProductsByTenant(tenant.networkId, setMatrizProducts).catch(console.error);
    }
  }, [tenant?.networkId, tenant?.id]);
  useEffect(() => {
    if (tenant?.id) {
      const hostname = window.location.hostname;
      const sessionKey = `farmaflow_visited_${hostname}_${tenant.slug || tenant.id}`;
      if (!sessionStorage.getItem(sessionKey)) {
        sessionStorage.setItem(sessionKey, "true");
        fetch(`/api/v1/analytics/${tenant.id}/view`, { method: "POST" }).catch(
          console.error,
        );
      }
    }
  }, [tenant]);

  useEffect(() => {
    const handleSetCategory = (e: any) => {
      setFilters((prev) => ({ ...prev, termo_busca: e.detail, categoria: "Todos", departamento: "Todos", promocao_id: null, cupom_id: null }));
    };
    window.addEventListener("ff_search", handleSetCategory);
    return () => window.removeEventListener("ff_search", handleSetCategory);
  }, []);

  const [filters, setFilters] = useState<{
    departamento: string | null;
    categoria: string | null;
    promocao_id: string | null;
    cupom_id: string | null;
    termo_busca: string;
  }>(() => {
    let initialSearch = "";
    try {
      const params = new URLSearchParams(window.location.search);
      initialSearch = params.get("busca") || params.get("q") || params.get("search") || params.get("termo") || "";
    } catch {}
    return {
      departamento: "Todos",
      categoria: "Todos",
      promocao_id: null,
      cupom_id: null,
      termo_busca: initialSearch,
    };
  });

  // Reset pagination when search or filters change to keep initial results fast
  useEffect(() => {
    setVisibleCount(INITIAL_PAGE_SIZE);
  }, [filters.termo_busca, filters.categoria, filters.departamento, filters.promocao_id, filters.cupom_id]);

  const selectedDepartment = filters.departamento || "Todos";
  const selectedCategory = filters.categoria || "Todos";
  const searchTerm = filters.termo_busca;
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("");
  const productsContainerRef = useRef<HTMLElement>(null);

  const inheritedPromotions = useMemo(() => {
    if (!promotions || !Array.isArray(promotions)) return [];
    return promotions.filter((p) => {
      const isCurrentTenant = p.tenantId === tenant.id;
      const isNetworkShared =
        tenant.networkId &&
        (p.tenantId === tenant.networkId || p.tenantId === tenant.id);
      
      if (isCurrentTenant) {
        return true;
      }
      
      if (isNetworkShared && p.filtersMetadata) {
        const branchIds = p.filtersMetadata.branchIds;
        if (Array.isArray(branchIds) && branchIds.length > 0) {
          return branchIds.includes(tenant.id);
        }
      }
      return isCurrentTenant || isNetworkShared;
    });
  }, [promotions, tenant.id, tenant.networkId]);

  const inheritedCoupons = useMemo(() => {
    if (!coupons || !Array.isArray(coupons)) return [];
    return coupons.filter((c) => {
      // 1. O cupom deve estar ativo
      if (!c.isActive) return false;

      // 2. Regra de herança:
      // O cupom é da própria loja OU pertence à rede/matriz
      const ehDaLoja = c.tenantId === tenant.id;
      const ehDaRede = (c.networkId === tenant.networkId || c.tenantId === tenant.networkId);

      // 3. Se houver filiais específicas no alvo, a filial atual deve estar inclusa
      const targetBranches = c.targetBranchIds || c.filtersMetadata?.branchIds || [];
      const inclusaNoTarget = ehDaLoja || targetBranches.length === 0 || targetBranches.includes(tenant.id);

      return ehDaLoja || (ehDaRede && inclusaNoTarget);
    });
  }, [coupons, tenant.id, tenant.networkId]);

  const topBannerCoupons = useMemo(() => {
    return inheritedCoupons.filter((c) => {
      if (c.couponScope === "GLOBAL") return false;
      if (c.targetType === "ALL") return false;
      if (c.targetType === "SPECIFIC_SELECTION" && (!c.specificProductIds || c.specificProductIds.length === 0)) return false;
      return true;
    });
  }, [inheritedCoupons]);

  // Efficient real-time synchronization
  const [activePromoIds, setActivePromoIds] = useState("");

  useEffect(() => {
    const getActiveIds = () => {
      const now = new Date();
      return inheritedPromotions
        .filter((p) => isPromotionActive(p, now))
        .map((p) => p.id)
        .sort()
        .join(",");
    };

    // Initial check
    setActivePromoIds(getActiveIds());

    const timer = setInterval(() => {
      const currentIds = getActiveIds();
      setActivePromoIds((prev) => (prev !== currentIds ? currentIds : prev));
    }, 1000);

    return () => clearInterval(timer);
  }, [inheritedPromotions]);

  const activePromotions = useMemo(() => {
    const idSet = new Set(activePromoIds.split(",").filter(Boolean));
    return inheritedPromotions.filter((p) => idSet.has(p.id));
  }, [inheritedPromotions, activePromoIds]);

  const selectedPromotion = useMemo(() => {
    const p = activePromotions.find((p) => p.id === filters.promocao_id);
    if (!p) return null;
    return p;
  }, [activePromotions, filters.promocao_id]);

  const activeCouponFilter = useMemo(
    () => inheritedCoupons.find((c) => c.id === filters.cupom_id && c.couponScope !== "GLOBAL") || null,
    [inheritedCoupons, filters.cupom_id],
  );

  const activeLightningOffer = useMemo(() => {
    return activePromotions.find((p) => p.type === "LIGHTNING_OFFER") || null;
  }, [activePromotions]);

  const activeGlobalCoupon = useMemo(() => {
    if (!inheritedCoupons || !Array.isArray(inheritedCoupons)) return null;
    return (
      inheritedCoupons.find((c) => {
        if (c?.couponScope !== "GLOBAL" || !c?.isActive) return false;
        const now = new Date();
        if (c?.startDate && now < new Date(c.startDate)) return false;
        if (c?.endDate) {
          let end = c.endDate.includes("T")
            ? new Date(c.endDate)
            : new Date(`${c.endDate}T23:59:59`);
          if (now > end) return false;
        }
        return true;
      }) || null
    );
  }, [inheritedCoupons]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [expandedDept, setExpandedDept] = useState<string | null>(null);
  const initialPromoCheck = useRef(false);

  const activePromoIdsStr = activePromotions.map((p) => p.id).join(",");
  const cacheEpochRef = useRef<{ products: Product[]; promos: string; depts: any }>({
    products,
    promos: activePromoIdsStr,
    depts: tenant.departments,
  });
  useEffect(() => {
    searchCache.current = {};
  }, [activePromoIdsStr, products, tenant.departments]);

  useEffect(() => {
    const handleToggleDrawer = () => setIsDrawerOpen((prev) => !prev);
    window.addEventListener("ffToggleStoreDrawer", handleToggleDrawer);
    return () =>
      window.removeEventListener("ffToggleStoreDrawer", handleToggleDrawer);
  }, []);

  const selectDepartment = (dept: string) => {
    searchCache.current = {};
    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);
    setFilters((prev) => ({
      ...prev,
      departamento: dept,
      categoria: "Todos", // Reset subcategoryId when changing department
      promocao_id: null,
      cupom_id: null,
      termo_busca: "", // Intenção soberana limpa termo de busca
    }));
    setDebouncedSearchTerm("");

    // URL management
    const url = new URL(window.location.href);
    url.searchParams.delete("promo_id");
    url.searchParams.delete("cupom_id");
    url.searchParams.delete("category_id");
    if (dept === "Todos") {
      url.searchParams.delete("dept_id");
    } else {
      url.searchParams.set("dept_id", dept);
    }
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  };

  const selectDepartmentAndCategory = (dept: string, cat: string) => {
    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);
    setFilters({
      departamento: dept,
      categoria: cat,
      promocao_id: null,
      cupom_id: null,
      termo_busca: "",
    });
    setDebouncedSearchTerm("");

    // URL management
    const url = new URL(window.location.href);
    url.searchParams.delete("promo_id");
    url.searchParams.delete("cupom_id");
    if (dept === "Todos") {
      url.searchParams.delete("dept_id");
    } else {
      url.searchParams.set("dept_id", dept);
    }
    if (cat === "Todos") {
      url.searchParams.delete("category_id");
    } else {
      url.searchParams.set("category_id", cat);
    }
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  };

  const selectCategory = (cat: string) => {
    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);
    setFilters((prev) => ({
      ...prev,
      categoria: cat,
      promocao_id: null,
      cupom_id: null,
      termo_busca: "", // Intenção soberana limpa termo de busca
    }));
    setDebouncedSearchTerm("");

    // URL management
    const url = new URL(window.location.href);
    url.searchParams.delete("promo_id");
    url.searchParams.delete("cupom_id");
    if (cat === "Todos") {
      url.searchParams.delete("category_id");
    } else {
      url.searchParams.set("category_id", cat);
    }
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  };

  const selectPromotion = useCallback((promoId: string | null) => {
    setPendingPromoId(promoId ?? "clear");
    startFilterTransition(() => {
      setFilters((prev) => ({
        ...prev,
        promocao_id: promoId,
        departamento: "Todos",
        categoria: "Todos",
        cupom_id: null,
        termo_busca: "", // Intenção soberana limpa termo de busca
      }));
      setDebouncedSearchTerm("");
      setVisibleCount(INITIAL_PAGE_SIZE);
      setPendingPromoId(null);
    });

    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);

    // URL management
    const url = new URL(window.location.href);
    if (promoId) {
      url.searchParams.set("promo_id", promoId);
    } else {
      url.searchParams.delete("promo_id");
    }
    url.searchParams.delete("category_id");
    url.searchParams.delete("dept_id");
    url.searchParams.delete("cupom_id");
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  }, [startFilterTransition, INITIAL_PAGE_SIZE]);

  const selectCoupon = useCallback((coupon: CouponRule) => {
    setPendingPromoId(coupon.id);
    startFilterTransition(() => {
      setFilters((prev) => ({
        ...prev,
        cupom_id: coupon.id,
        promocao_id: null,
        departamento: "Todos",
        categoria: "Todos",
        termo_busca: "", // Intenção soberana limpa termo de busca
      }));
      setDebouncedSearchTerm("");
      setVisibleCount(INITIAL_PAGE_SIZE);
      setPendingPromoId(null);
    });

    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);

    // URL management
    const url = new URL(window.location.href);
    url.searchParams.set("cupom_id", coupon.id);
    url.searchParams.delete("promo_id");
    url.searchParams.delete("dept_id");
    url.searchParams.delete("category_id");
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  }, [startFilterTransition, INITIAL_PAGE_SIZE]);

  const resetFilters = useCallback(() => {
    setPendingPromoId("reset");
    startFilterTransition(() => {
      // Do a single state update for all properties
      setFilters({
        departamento: "Todos",
        categoria: "Todos",
        promocao_id: null,
        cupom_id: null,
        termo_busca: "",
      });
      setDebouncedSearchTerm("");
      setVisibleCount(INITIAL_PAGE_SIZE);
      setPendingPromoId(null);
    });

    window.scrollTo({ top: 0, behavior: "instant" });
    setIsDrawerOpen(false);

    // Clear URL parameters
    const url = new URL(window.location.href);
    url.searchParams.delete("promo_id");
    url.searchParams.delete("dept_id");
    url.searchParams.delete("category_id");
    url.searchParams.delete("cupom_id");
    window.history.replaceState({}, "", url.toString());
    notifySeoUrlChange();
  }, [startFilterTransition, INITIAL_PAGE_SIZE]);

  useEffect(() => {
    if (inheritedPromotions.length > 0 && !initialPromoCheck.current) {
      initialPromoCheck.current = true;
      const params = new URLSearchParams(window.location.search);
      const promoId = params.get("promo_id");
      if (promoId) {
        const p = inheritedPromotions.find((pr) => pr.id === promoId);
        if (p) {
          if (!p.isActive) {
            toast.error(
              "Esta promoção não está mais ativa, mas confira outras ofertas!",
              { duration: 4000 },
            );
            resetFilters();
          } else {
            selectPromotion(p.id);
          }
        } else {
          toast.error("Promoção não encontrada!", { duration: 4000 });
          resetFilters();
        }
      }
    }
  }, [inheritedPromotions]);

  const previousActivePromoIdsRef = useRef<string>("");

  useEffect(() => {
    if (previousActivePromoIdsRef.current !== "" && activePromoIds !== "") {
      const prevIds = new Set(
        previousActivePromoIdsRef.current.split(",").filter(Boolean),
      );
      const currentIds = new Set(activePromoIds.split(",").filter(Boolean));

      const newlyActivatedIds = [...currentIds].filter(
        (id) => !prevIds.has(id),
      );

      if (newlyActivatedIds.length > 0) {
        const newOrActivated = activePromotions.filter(
          (p) =>
            newlyActivatedIds.includes(p.id) && p.type === "LIGHTNING_OFFER",
        );

        if (newOrActivated.length > 0) {
          const offer = newOrActivated[0];
          toast.custom(
            (t) => (
              <div
                className={`bg-white border-2 p-4 rounded-2xl shadow-xl flex flex-col gap-2 relative overflow-hidden`}
                style={{ borderColor: tenant.primaryColor }}
              >
                <div className="absolute top-0 right-0 w-24 h-24 bg-red-500 opacity-10 rounded-full blur-xl animate-pulse"></div>
                <div className="flex items-center gap-3 relative z-10">
                  <div className="bg-red-100 p-2 rounded-full text-red-600 animate-bounce">
                    <Flame size={24} />
                  </div>
                  <div>
                    <p
                      className="font-black text-gray-900 tracking-tight"
                      style={{ color: tenant.primaryColor }}
                    >
                      Uma nova Oferta Relâmpago acabou de começar! Aproveite.
                    </p>
                    <p className="text-sm text-gray-600 font-bold">
                      {offer.name}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    toast.dismiss(t.id);
                    selectPromotion(offer.id);
                  }}
                  className="mt-2 w-full py-2 bg-red-500 text-white font-bold rounded-xl active:scale-95 transition-all text-sm uppercase tracking-widest shadow-md"
                >
                  Ver Produtos em Oferta
                </button>
              </div>
            ),
            { duration: 7000, position: "top-center" },
          );
        }
      }
    }
    previousActivePromoIdsRef.current = activePromoIds;
  }, [activePromoIds, activePromotions, tenant.primaryColor]);

  useEffect(() => {
    if (!initialPromoCheck.current) return;
    const url = new URL(window.location.href);
    let changed = false;
    if (selectedPromotion) {
      if (url.searchParams.get("promo_id") !== selectedPromotion.id) {
        url.searchParams.set("promo_id", selectedPromotion.id);
        changed = true;
      }
    } else {
      if (url.searchParams.has("promo_id")) {
        url.searchParams.delete("promo_id");
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState({}, "", url.toString());
      notifySeoUrlChange();
    }
  }, [selectedPromotion]);

  useEffect(() => {
    if (!selectedPromotion) return;

    const checkExpiration = () => {
      const now = new Date();
      if (!isPromotionActive(selectedPromotion, now)) {
        toast.error("A oferta relâmpago foi encerrada!", { duration: 5000 });
        selectPromotion(null);
      }
    };

    // Check immediately and then every second
    checkExpiration();
    const interval = setInterval(checkExpiration, 1000);
    return () => clearInterval(interval);
  }, [selectedPromotion]);

  // Feedback State
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewComment, setReviewComment] = useState("");
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [reviewSuccess, setReviewSuccess] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [cartBounce, setCartBounce] = useState(false);

  // Track last search to prevent loops
  const lastSearchRef = useRef({ term: "", count: -1 });

  // Estado para busca complementar no servidor (com AbortController) quando o catálogo local ainda está hidratando ou sem resultados
  const [remoteSearchResults, setRemoteSearchResults] = useState<Product[]>([]);
  const [isRemoteSearching, setIsRemoteSearching] = useState(false);
  const searchAbortControllerRef = useRef<AbortController | null>(null);

  // Sincronização direta sem segundo debounce (SearchInput já aplica debounce único de 220ms)
  useEffect(() => {
    const trimmed = deferredSearchTerm.trim();
    if (trimmed.length >= 2 || trimmed.length === 0) {
      startFilterTransition(() => {
        setDebouncedSearchTerm(deferredSearchTerm);
      });
    }
  }, [deferredSearchTerm, startFilterTransition]);

  // Listener para eventos de busca disparados por deep link ou integrações externas
  useEffect(() => {
    const handleFfSearch = (e: any) => {
      const term = e?.detail || "";
      if (term) {
        setFilters((prev) => ({
          ...prev,
          termo_busca: term,
          departamento: "Todos",
          categoria: "Todos",
          promocao_id: null,
          cupom_id: null,
        }));
        setDebouncedSearchTerm(term);
      }
    };
    window.addEventListener("ff_search", handleFfSearch);
    return () => window.removeEventListener("ff_search", handleFfSearch);
  }, []);

  // Scroll into view when filters change logically
  useEffect(() => {
    if (
      debouncedSearchTerm.trim().length > 0 ||
      selectedCategory !== "Todos" ||
      filters.promocao_id ||
      filters.cupom_id ||
      selectedDepartment !== "Todos"
    ) {
      // Pequeno timeout para garantir renderização do grid
      setTimeout(() => {
        if (productsContainerRef.current) {
          productsContainerRef.current.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }
      }, 100);
    }
  }, [
    debouncedSearchTerm,
    selectedCategory,
    selectedDepartment,
    filters.promocao_id,
    filters.cupom_id,
  ]);

  const [isScrolled, setIsScrolled] = useState(false);
  const [lightningTimeRemaining, setLightningTimeRemaining] = useState<string | null>(null);

  useEffect(() => {
    let ticking = false;
    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          setIsScrolled(window.scrollY > 70);
          ticking = false;
        });
        ticking = true;
      }
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    const updateCountdown = () => {
      const targetOffer =
        selectedPromotion && selectedPromotion.type === "LIGHTNING_OFFER"
          ? selectedPromotion
          : activeLightningOffer;

      if (targetOffer) {
        setLightningTimeRemaining(getPromoCountdown(targetOffer));
      } else {
        setLightningTimeRemaining(null);
      }
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [selectedPromotion, activeLightningOffer]);

  useEffect(() => {
    setIsLoading(false);
  }, []);

  // ... (review state)

  const searchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        searchRef.current &&
        !searchRef.current.contains(event.target as Node)
      ) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    // Rola automaticamente para revelar campanhas ou oferas logo após a montagem do componente
    // Usa um pequeno delay para garantir que o DOM e as localizações estejam estáveis
    const timer = setTimeout(() => {
      const promoCard = document.getElementById("promo-category-target");
      if (promoCard) {
        promoCard.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
          inline: "center",
        });
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [validStoreProducts.length, activePromotions.length]);

  // Cache category -> department to avoid repetitive heavy taxonomy evaluations
  const categoryDeptMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of validStoreProducts) {
      if (p.category && !map.has(p.category)) {
        map.set(p.category, getDepartmentForCategory(p.category, tenant.departments));
      }
    }
    return map;
  }, [validStoreProducts, tenant.departments]);

  const getFastDept = useCallback(
    (cat: string) => {
      if (!cat) return "Outros";
      const cached = categoryDeptMap.get(cat);
      if (cached) return cached;
      return getDepartmentForCategory(cat, tenant.departments);
    },
    [categoryDeptMap, tenant.departments]
  );

  // Respeita o departamento explicitamente salvo no produto antes do fallback por categoria
  const getProductDept = useCallback(
    (p: Product) => {
      const explicitDept = String((p as any)?.department || "").trim();
      if (explicitDept) return explicitDept;
      return getFastDept(p.category);
    },
    [getFastDept]
  );

  // Index products by department for O(1) instant filtering
  const productsByDept = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const p of validStoreProducts) {
      if (!isValidStoreProduct(p)) continue;
      const dept = getProductDept(p);
      let list = map.get(dept);
      if (!list) {
        list = [];
        map.set(dept, list);
      }
      list.push(p);
    }
    return map;
  }, [validStoreProducts, getProductDept]);

  const deptsWithPromos = useMemo(() => {
    const set = new Set<string>();
    for (const p of validStoreProducts) {
      if (p.promotionType && p.promotionType !== "NONE") {
        set.add(getProductDept(p));
      }
    }
    return set;
  }, [validStoreProducts, getProductDept]);

  const departments = useMemo(() => {
    const sortedDepts = Array.from(productsByDept.keys()).sort((a, b) => {
      const aPromo = deptsWithPromos.has(a);
      const bPromo = deptsWithPromos.has(b);
      if (aPromo && !bPromo) return -1;
      if (!aPromo && bPromo) return 1;
      return a.localeCompare(b);
    });

    return ["Todos", ...sortedDepts];
  }, [productsByDept, deptsWithPromos]);

  const allCategoriesByDept = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of validStoreProducts) {
      if (!p.category) continue;
      const d = getProductDept(p);
      if (!map.has(d)) {
        map.set(d, []);
      }
      const list = map.get(d)!;
      if (!list.includes(p.category)) {
        list.push(p.category);
      }
    }
    const sortedMap = new Map<string, string[]>();
    map.forEach((cats, dept) => {
      sortedMap.set(dept, cats.sort());
    });
    return sortedMap;
  }, [validStoreProducts, getProductDept]);

  const subCategories = useMemo(() => {
    if (selectedDepartment === "Todos") return [];
    const list = allCategoriesByDept.get(selectedDepartment) || [];
    return ["Todos", ...list];
  }, [allCategoriesByDept, selectedDepartment]);

  const promoTargetEans = useMemo(() => {
    if (!matrizProducts.length) return new Map<string, string[]>();
    const map = new Map<string, string[]>();
    const processRule = (rule: PromotionRule | CouponRule) => {
      if (rule.scope === 'NETWORK' && tenant.id !== rule.tenantId && rule.targetType === "SPECIFIC_SELECTION") {
        const ids = rule.specificProductIds || [];
        const eans = matrizProducts.filter(mp => ids.includes(mp.id) && mp.barcode).map(mp => mp.barcode as string);
        map.set(rule.id, eans);
      }
    };
    activePromotions.forEach(processRule);
    if (activeCouponFilter) processRule(activeCouponFilter);
    return map;
  }, [activePromotions, activeCouponFilter, matrizProducts, tenant.id]);

  // 1. Memoized O(1) set-based lookup for active promotions and coupons
  const activePromosLookupMap = useMemo(() => {
    const map = new Map<string, PromoLookup>();
    if (activePromotions) {
      for (let i = 0; i < activePromotions.length; i++) {
        const promo = activePromotions[i];
        map.set(promo.id, buildPromoLookup(promo, matrizProducts, tenant.id));
      }
    }
    if (activeCouponFilter) {
      map.set(activeCouponFilter.id, buildPromoLookup(activeCouponFilter, matrizProducts, tenant.id));
    }
    return map;
  }, [activePromotions, activeCouponFilter, matrizProducts, tenant.id]);

  // 2. Memoized O(1) set-based lookup for the currently selected promotion (Variable Combo, etc.)
  const selectedPromoLookup = useMemo(() => {
    if (!selectedPromotion) return null;
    return activePromosLookupMap.get(selectedPromotion.id) || buildPromoLookup(selectedPromotion, matrizProducts, tenant.id);
  }, [selectedPromotion, activePromosLookupMap, matrizProducts, tenant.id]);

  // 3. Dedicated memoized list of products for the active variable combo / promotion
  // Prevents re-scanning thousands of items and recalculating discounts on accidental re-renders
  const comboVariableProducts = useMemo<Product[]>(() => {
    if (!selectedPromotion || !selectedPromoLookup) return [];
    const list: Product[] = [];
    for (let i = 0; i < validStoreProducts.length; i++) {
      const p = validStoreProducts[i];
      if (p && isValidStoreProduct(p) && selectedPromoLookup.matches(p)) {
        list.push(p);
      }
    }
    return list;
  }, [selectedPromotion, selectedPromoLookup, validStoreProducts]);

  const isProductInRule = useCallback((rule: PromotionRule | CouponRule, p: Product) => {
    if (!rule || !p) return false;
    if (selectedPromotion && rule.id === selectedPromotion.id && selectedPromoLookup) {
      return selectedPromoLookup.matches(p);
    }
    const lookup = activePromosLookupMap.get(rule.id);
    if (lookup) {
      return lookup.matches(p);
    }
    return checkProductMatchesRule(rule, p, matrizProducts, tenant.id);
  }, [selectedPromotion, selectedPromoLookup, activePromosLookupMap, matrizProducts, tenant.id]);

  const searchFallback = useMemo(() => {
    const term = normalizeStr(debouncedSearchTerm);
    if (!term || term.trim().length === 0) return null;

    let firstMatch: Product | null = null;
    let hasInStock = false;
    for (let i = 0; i < validStoreProducts.length; i++) {
      const p = validStoreProducts[i];
      if (!p.id) continue;
      const idx = searchIndexedMap.get(p.id);
      const pName = idx ? idx.nameNorm : normalizeStr(p.name);
      if (pName.includes(term)) {
        if (!firstMatch) firstMatch = p;
        if (p.stock > 0) {
          hasInStock = true;
          break;
        }
      }
    }

    if (firstMatch && !hasInStock) {
      const refIdx = searchIndexedMap.get(firstMatch.id);
      const principle = refIdx ? refIdx.activeNorm || null : (firstMatch.activePrinciple ? normalizeStr(firstMatch.activePrinciple) : null);
      const presentation = refIdx ? refIdx.presNorm || null : (firstMatch.presentation ? normalizeStr(firstMatch.presentation) : null);

      if (principle) {
        return {
          originalName: firstMatch.name,
          principle,
          presentation,
        };
      }
    }
    return null;
  }, [debouncedSearchTerm, validStoreProducts, searchIndexedMap]);

  const filteredProducts = useMemo<Product[]>(() => {
    const term = normalizeStr(debouncedSearchTerm);
    const activePromoIds = activePromotions.map((p) => p.id).join(",");

    // Invalida cache sincronamente antes da leitura quando products, promoções ou departamentos mudam
    if (
      cacheEpochRef.current.products !== products ||
      cacheEpochRef.current.promos !== activePromoIds ||
      cacheEpochRef.current.depts !== tenant.departments
    ) {
      searchCache.current = {};
      cacheEpochRef.current = {
        products,
        promos: activePromoIds,
        depts: tenant.departments,
      };
    }

    const cacheKey = `${term}_${selectedDepartment}_${selectedCategory}_${selectedPromotion?.id || "none"}_${activeCouponFilter?.id || "none"}_${activePromoIds}_${searchFallback ? "fallback" : "nofallback"}`;

    if (searchCache.current[cacheKey]) {
      return searchCache.current[cacheKey];
    }

    let processedTerm = term;
    // 4. Inteligência de Busca (NLP) - Tratamento de Erros
    if (TYPO_MAP[processedTerm]) {
      processedTerm = TYPO_MAP[processedTerm];
    }

    let sourceList: Product[];
    if (selectedPromotion) {
      sourceList = comboVariableProducts;
    } else if (selectedDepartment !== "Todos" && !processedTerm) {
      // O(1) Recuperação direta do índice departamental
      sourceList = productsByDept.get(selectedDepartment) || [];
    } else {
      sourceList = validStoreProducts;
    }

    // Strict rule: Never show products with zero, negative or missing prices or zero stock in public store
    sourceList = sourceList.filter(isValidStoreProduct);

    const getPromoPriority = (p: Product) => {
      if (p.promotionType && p.promotionType !== "NONE") {
        return p.promotionType === "BUY_X_PAY_Y" ? 3 : 2;
      }
      if (!activePromotions) return 0;

      // If a promotion is selected, only consider it for priority
      if (selectedPromotion && selectedPromotion.isActive) {
        if (selectedPromoLookup ? selectedPromoLookup.matches(p) : isProductInRule(selectedPromotion, p)) {
          return selectedPromotion.type === "BUY_X_PAY_Y" ||
            selectedPromotion.type === "FIXED_COMBO"
            ? 3
            : 2;
        }
      }

      // Fallback for all other active promotions
      for (let promo of activePromotions) {
        // If we already have a focused promotion, we don't care about others
        if (selectedPromotion && promo.id === selectedPromotion.id) continue;

        const lookup = activePromosLookupMap.get(promo.id);
        if (lookup ? lookup.matches(p) : isProductInRule(promo, p)) {
          return promo.type === "BUY_X_PAY_Y" || promo.type === "FIXED_COMBO"
            ? 3
            : 2;
        }
      }
      return 0; // NONE
    };

    // Identifica o nível hierárquico do produto
    const getPriority = (p: Product) => {
      // Se há uma promoção ativa, o destaque só vale se o produto fizer parte dela
      let isPartOfActivePromo = false;

      if (activeCouponFilter) {
        const lookup = activePromosLookupMap.get(activeCouponFilter.id);
        isPartOfActivePromo = lookup ? lookup.matches(p) : isProductInRule(activeCouponFilter, p);
      } else if (selectedPromotion) {
        isPartOfActivePromo = selectedPromoLookup ? selectedPromoLookup.matches(p) : isProductInRule(selectedPromotion, p);
      }

      // Prioridade 1: Destaques Manuais (agora condicional se promo ativa)
      if (
        p.isFeatured &&
        ((!selectedPromotion && !activeCouponFilter) || isPartOfActivePromo)
      )
        return 4;

      const promoScore = getPromoPriority(p);
      // Prioridade 2: Promoções Estruturadas (Leve X Pague Y / Combos) => Score 3
      // Prioridade 3: Ofertas de Preço (Descontos) => Score 2
      if (promoScore > 0) return promoScore;

      // Prioridade 4: Catálogo Geral
      return 1;
    };

    // 1. Camada de Substituição Ética (Mesma Fórmula/Similares)
    // Identifica se há correspondência exata para buscar o princípio ativo (only if search is active)
    const activePrinciplesToInclude = new Set<string>();
    if (processedTerm.trim().length > 0) {
      for (let i = 0; i < sourceList.length; i++) {
        const p = sourceList[i];
        if (!p.id) continue;
        const idx = searchIndexedMap.get(p.id);
        const pName = idx ? idx.nameNorm : normalizeStr(p.name);
        if (pName.includes(processedTerm)) {
          const pActive = idx ? idx.activeNorm : normalizeStr(p.activePrinciple || "");
          if (pActive) activePrinciplesToInclude.add(pActive);
        }
      }
    }


    const isDiaSeguinte = 
      processedTerm.includes("pilula do dia seguinte") || 
      processedTerm.includes("pilula dia seguinte") || 
      processedTerm.includes("dia seguinte") ||
      processedTerm.includes("anticoncepcional de emergencia") ||
      processedTerm.includes("anticoncepcional do dia seguinte");

    const isEstomago = 
      processedTerm.includes("estomago") || 
      processedTerm.includes("estômago") || 
      processedTerm.includes("gastrico") || 
      processedTerm.includes("gástrico") || 
      processedTerm.includes("protetor gastrico") || 
      processedTerm.includes("protetor gástrico") || 
      processedTerm.includes("digestao") || 
      processedTerm.includes("digestão") || 
      processedTerm.includes("azia") || 
      processedTerm.includes("digestivo") || 
      processedTerm.includes("digestivos") ||
      processedTerm.includes("antiacido") ||
      processedTerm.includes("antiácido");

    const isFarmacinha = processedTerm === "farmacinha";

    let searchTokens_raw = processedTerm.split(" ").filter((t) => t.length > 0);
    let searchTokens = searchTokens_raw
      .filter((t, i, arr) => {
        if (!STOP_WORDS.has(t)) return true;
        // Se a stopword tiver apenas 1 letra e a busca for composta, nós a mantemos para não quebrar "vitamina e"
        if (t.length === 1 && arr.length > 1) return true;
        return false;
      })
      .map(singularize);
    let expandedTokens = [...searchTokens];
    searchTokens.forEach((t) => {
      Object.entries(SYNONYM_MAP).forEach(([key, syns]) => {
        if (t.includes(key) || syns.some((s) => t.includes(s))) {
          expandedTokens.push(key);
          expandedTokens = [...expandedTokens, ...syns];
        }
      });
    });
    expandedTokens = Array.from(new Set(expandedTokens));

    // Pré-compila regexes de fronteira de palavra UMA ÚNICA VEZ por busca (fora do loop O(N) de produtos)
    const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compiledSearchTokens = searchTokens.map((token) => {
      const syns = SYNONYM_MAP[token] || [];
      return {
        token,
        isSingleChar: token.length === 1,
        singleCharRegex:
          token.length === 1
            ? new RegExp(`(?:^|\\s|-)${escapeRx(token)}(?:\\s|-|$)`, "i")
            : null,
        wordBoundaryRegex:
          token.length > 1
            ? new RegExp(`(?:^|\\s|-|\\+|\\/)${escapeRx(token)}(?:\\s|-|\\+|\\/|$)`, "i")
            : null,
        syns,
        synRegexes: syns.map(
          (syn) => new RegExp(`(?:^|\\s|-|\\+|\\/)${escapeRx(syn)}(?:\\s|-|\\+|\\/|$)`, "i"),
        ),
      };
    });

    const baseList = sourceList
      .map((p) => {
        if (!p.id) return null; // Filter out ghost products

        // 1. Regra de Omissão / Stock Check - Discard immediately to avoid further checks
        const isOutOfStock = p.stock <= 0;
        if (isOutOfStock && !debouncedSearchTerm.trim()) {
          return null;
        }

        // 2. Active coupon and promotion rules (fail fast)
        if (activeCouponFilter && !isProductInRule(activeCouponFilter, p)) {
          return null;
        }

        if (selectedPromotion && !isProductInRule(selectedPromotion, p)) {
          return null;
        }

        // 3. Department and Category filter checks (fail fast using Cached O(1) lookup)
        const matchesDepartment =
          selectedDepartment === "Todos" ||
          getProductDept(p) === selectedDepartment;
        if (!matchesDepartment) return null;

        const matchesCategory =
          selectedCategory === "Todos" || p.category === selectedCategory;
        if (!matchesCategory) return null;

        let matchScore = 0;

        const pIndexed = searchIndexedMap.get(p.id);
        const pName = pIndexed ? pIndexed.nameNorm : normalizeStr(p.name);
        const pActive = pIndexed ? pIndexed.activeNorm : normalizeStr(p.activePrinciple || "");
        const pCat = pIndexed ? pIndexed.catNorm : normalizeStr(p.category || "");
        const pInd = pIndexed ? pIndexed.indNorm : normalizeStr(p.indications || "");

        if (isDiaSeguinte) {
          const isEmergencyContraceptive = 
            pName.includes("dia d") ||
            pName.includes("diad") ||
            pName.includes("dia-d") ||
            pName.includes("pozato") ||
            pName.includes("neodia") ||
            pName.includes("pilem") ||
            pName.includes("postinor") ||
            pName.includes("evenose") ||
            pName.includes("emergencia") ||
            pCat.includes("emergencia") ||
            pInd.includes("emergencia") ||
            (pActive.includes("levonorgestrel") && !pActive.includes("etinilestradiol"));

          if (isEmergencyContraceptive) {
            matchScore = 1000;
          } else {
            return null;
          }
        }
        else if (isEstomago) {
          const isGastrico = 
            pName.includes("omeprazol") ||
            pName.includes("pantoprazol") ||
            pName.includes("esomeprazol") ||
            pName.includes("lansoprazol") ||
            pName.includes("rabeprazol") ||
            pName.includes("dexlansoprazol") ||
            pName.includes("peprazol") ||
            pName.includes("pantocal") ||
            pName.includes("gastrium") ||
            pName.includes("estomago") ||
            pName.includes("gastrico") ||
            pName.includes("digestivo") ||
            pName.includes("digestao") ||
            pName.includes("azia") ||
            pName.includes("antiacido") ||
            pName.includes("eno") ||
            pName.includes("estomazil") ||
            pName.includes("luftal") ||
            pName.includes("simeticona") ||
            pName.includes("ranitidina") ||
            pName.includes("antidin") ||
            pName.includes("pepto") ||
            pName.includes("domperidona") ||
            pName.includes("metoclopramida") ||
            pName.includes("plasil") ||
            pName.includes("digesan") ||
            pCat.includes("gastro") ||
            pCat.includes("antiacido") ||
            pCat.includes("antiulceroso") ||
            pCat.includes("ulcer") ||
            pInd.includes("estomago") ||
            pInd.includes("gastrico") ||
            pInd.includes("azia") ||
            pInd.includes("ulcer") ||
            pActive.includes("omeprazol") ||
            pActive.includes("pantoprazol") ||
            pActive.includes("esomeprazol") ||
            pActive.includes("lansoprazol") ||
            pActive.includes("rabeprazol") ||
            pActive.includes("dexlansoprazol") ||
            pActive.includes("simeticona") ||
            pActive.includes("ranitidina") ||
            pActive.includes("domperidona") ||
            pActive.includes("metoclopramida");

          if (isGastrico) {
            matchScore = 1000;
          } else {
            return null;
          }
        }
        else if (isFarmacinha) {
          const isEssential = 
            pName.includes("paracetamol") ||
            pName.includes("dipirona") ||
            pName.includes("ibuprofeno") ||
            pName.includes("band-aid") ||
            pName.includes("band aid") ||
            pName.includes("curativo") ||
            pName.includes("fio dental") ||
            pName.includes("absorvente") ||
            pName.includes("dorflex") ||
            pName.includes("neosaldina") ||
            pName.includes("advil") ||
            pName.includes("tilenol") ||
            pName.includes("tylenol") ||
            pName.includes("soro fisiologico") ||
            pActive.includes("paracetamol") ||
            pActive.includes("dipirona") ||
            pActive.includes("ibuprofeno") ||
            pCat.includes("analgesico") ||
            pCat.includes("curativo") ||
            pCat.includes("absorvente") ||
            pCat.includes("higiene bucal");

          const promoPriority = getPriority(p);
          const isOferta = promoPriority > 1 || (p as any).suggestionBadge === "OFERTA";

          if (isEssential || isOferta) {
             matchScore = 500;
             if (isEssential) matchScore += 100;
             if (isOferta) matchScore += 500;
          } else {
             return null;
          }
        }
        // Fallback Logic overrides normal search
        else if (searchFallback) {
           if (p.stock <= 0) return null;
           const pPres = pIndexed ? pIndexed.presNorm : normalizeStr(p.presentation || "");
           const matchesPrinciple = searchFallback.principle === pActive;
           
           if (matchesPrinciple) {
              matchScore += 100;
              
              const presentationKeywords = ["gotas", "comprimido", "xarope", "supositorio", "spray", "capsula", "pomada", "creme", "solucao", "injetavel"];
              
              if (searchFallback.presentation && pPres && searchFallback.presentation === pPres) {
                 matchScore += 800;
              } else {
                 let hasPresMatch = false;
                 const originalName = normalizeStr(searchFallback.originalName || "");
                 for (const kw of presentationKeywords) {
                    if (originalName.includes(kw) || searchTokens.includes(kw)) {
                        if (pName.includes(kw) || pPres.includes(kw)) {
                            hasPresMatch = true;
                            break;
                        }
                    }
                 }
                 if (hasPresMatch) {
                    matchScore += 800;
                 }
              }
           } else {
              return null;
           }
        }
        // 4. NLP / Search logic: usa campos pré-normalizados e regexes pré-compiladas
        else if (compiledSearchTokens.length > 0) {
          const pType = pIndexed ? pIndexed.typeNorm : normalizeStr(p.drugType || "");
          const pManuf = pIndexed ? pIndexed.manufNorm : normalizeStr(p.manufacturer || "");

          let manufacturerMatched = false;
          let categoryMatched = false;
          let tokensMatchedCount = 0;
          let exactWordMatched = false;

          for (let ti = 0; ti < compiledSearchTokens.length; ti++) {
            const ct = compiledSearchTokens[ti];
            let matchedManuf = false;
            let matchedCat = false;
            let nameMatched = false;
            let otherMatched = false;

            if (ct.isSingleChar && ct.singleCharRegex) {
              nameMatched = ct.singleCharRegex.test(pName) || ct.singleCharRegex.test(pActive);
              if (nameMatched) exactWordMatched = true;
            } else {
              matchedManuf = pManuf.includes(ct.token);
              matchedCat =
                pCat.includes(ct.token) ||
                (ct.syns.length > 0 && ct.syns.some((syn) => pCat.includes(syn)));
              nameMatched =
                pName.includes(ct.token) ||
                pActive.includes(ct.token) ||
                (ct.syns.length > 0 && ct.syns.some((syn) => pName.includes(syn) || pActive.includes(syn)));
              otherMatched =
                pInd.includes(ct.token) ||
                pType.includes(ct.token) ||
                (ct.syns.length > 0 && ct.syns.some((syn) => pInd.includes(syn) || pType.includes(syn)));

              if (nameMatched || matchedManuf || matchedCat || otherMatched) {
                if (
                  !exactWordMatched &&
                  ct.wordBoundaryRegex &&
                  (ct.wordBoundaryRegex.test(pName) ||
                    ct.wordBoundaryRegex.test(pActive) ||
                    ct.wordBoundaryRegex.test(pCat))
                ) {
                  exactWordMatched = true;
                }
                if (!exactWordMatched && ct.synRegexes.length > 0) {
                  for (let si = 0; si < ct.synRegexes.length; si++) {
                    const rx = ct.synRegexes[si];
                    if (rx.test(pName) || rx.test(pActive) || rx.test(pCat)) {
                      exactWordMatched = true;
                      break;
                    }
                  }
                }
              }
            }

            if (matchedManuf) manufacturerMatched = true;
            if (matchedCat) categoryMatched = true;

            if (nameMatched || matchedManuf || matchedCat || otherMatched) {
              tokensMatchedCount++;
            } else {
              // Fail fast: lógica AND estrita — se falhou 1 token, descarta imediatamente
              return null;
            }
          }

          if (tokensMatchedCount !== compiledSearchTokens.length) {
            return null;
          }

          if (manufacturerMatched && categoryMatched) {
            matchScore += 300;
          } else if (manufacturerMatched) {
            matchScore += 200;
          } else if (categoryMatched) {
            matchScore += 200;
          } else {
            matchScore += 100;
          }

          if (exactWordMatched) {
            matchScore += 1000;
          }

          if (
            activePrinciplesToInclude.size > 0 &&
            activePrinciplesToInclude.has(pActive)
          ) {
            matchScore += 150;
          }

          if (matchScore === 0) {
            return null;
          }
        }

        // Precompute product priority score once (O(N)) to avoid O(N log N) recalculations during sorting
        const priorityScore = getPriority(p);

        return { ...p, _searchScore: matchScore, _priority: priorityScore, _normName: pName, _hasValidImg: pIndexed ? pIndexed.hasValidImg : hasValidProductImage(p) };
      })
      .filter(Boolean) as (Product & { _searchScore: number; _priority: number; _normName: string; _hasValidImg: boolean })[];

    let finalBaseList = baseList;

    // Fuzzy Search fallback if no results and term is long enough
    if (finalBaseList.length === 0 && processedTerm.length > 3) {
      finalBaseList = sourceList
        .map((p) => {
          if (!p.id) return null;

          if (activeCouponFilter && !isProductInRule(activeCouponFilter, p)) {
            return null;
          }

          if (selectedPromotion && !isProductInRule(selectedPromotion, p)) {
            return null;
          }

          const pIdx = searchIndexedMap.get(p.id);
          const pName = pIdx ? pIdx.nameNorm : normalizeStr(p.name);
          const dist = levenshteinDistance(
            processedTerm,
            pName.substring(0, processedTerm.length),
          );
          if (dist <= 2) {
            return { ...p, _searchScore: 10 - dist, _priority: getPriority(p), _normName: pName, _hasValidImg: pIdx ? pIdx.hasValidImg : hasValidProductImage(p) };
          }
          return null;
        })
        .filter(Boolean) as (Product & { _searchScore: number; _priority: number; _normName: string; _hasValidImg: boolean })[];
    }

    // 3. Algoritmo de Priorização (Ranking de Exibição) — usa _normName e _hasValidImg pré-calculados
    const result = [...finalBaseList].sort((a, b) => {
      if (debouncedSearchTerm.length > 0 && b._searchScore !== a._searchScore) {
        return (b._searchScore || 0) - (a._searchScore || 0);
      }

      const aInStock = typeof a.stock === 'number' && a.stock > 0;
      const bInStock = typeof b.stock === 'number' && b.stock > 0;

      if (aInStock && !bInStock) return -1;
      if (!aInStock && bInStock) return 1;

      if (selectedDepartment === "Todos" && !debouncedSearchTerm.trim()) {
        if (a._hasValidImg && !b._hasValidImg) return -1;
        if (!a._hasValidImg && b._hasValidImg) return 1;
      }

      const priorityA = a._priority ?? 1;
      const priorityB = b._priority ?? 1;

      if (priorityA !== priorityB) {
        return priorityB - priorityA;
      }

      if (debouncedSearchTerm.length > 0) {
        const aStarts = a._normName.startsWith(processedTerm);
        const bStarts = b._normName.startsWith(processedTerm);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;
      }

      return a.name.localeCompare(b.name);
    });

    // Garante que não haja duplicatas de ID na lista final
    const uniqueResultMap = new Map<string, Product>();
    for (const item of result) {
      if (item && item.id && !uniqueResultMap.has(item.id)) {
        uniqueResultMap.set(item.id, item);
      }
    }
    const finalUniqueResult = Array.from(uniqueResultMap.values());

    searchCache.current[cacheKey] = finalUniqueResult;
    return finalUniqueResult;
  }, [
    products,
    debouncedSearchTerm,
    selectedDepartment,
    selectedCategory,
    selectedPromotion,
    comboVariableProducts,
    selectedPromoLookup,
    activePromotions,
    activePromosLookupMap,
    activeCouponFilter,
    isProductInRule,
    productsByDept,
    getProductDept,
    tenant.departments,
    searchFallback,
    searchIndexedMap,
  ]);

  // Busca complementar no backend com AbortController (cancela requisições anteriores em voo)
  // Dispara quando a busca local retorna 0 itens ou enquanto o catálogo completo ainda está hidratando
  useEffect(() => {
    const trimmed = debouncedSearchTerm.trim();
    if (searchAbortControllerRef.current) {
      searchAbortControllerRef.current.abort();
      searchAbortControllerRef.current = null;
    }

    const shouldFetchRemote =
      Boolean(tenant?.id) &&
      trimmed.length >= 3 &&
      !selectedPromotion &&
      !activeCouponFilter &&
      (filteredProducts.length === 0 || validStoreProducts.length <= 60);

    if (!shouldFetchRemote) {
      setRemoteSearchResults([]);
      setIsRemoteSearching(false);
      return;
    }

    const controller = new AbortController();
    searchAbortControllerRef.current = controller;
    setIsRemoteSearching(true);

    const categoryParam =
      selectedCategory && selectedCategory !== "Todos"
        ? `&category=${encodeURIComponent(selectedCategory)}`
        : "";
    fetch(
      `/api/v1/store/${encodeURIComponent(tenant.id)}/products?search=${encodeURIComponent(trimmed)}&limit=36${categoryParam}`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (controller.signal.aborted) return;
        const rows = Array.isArray(payload?.data) ? payload.data : [];
        const mapped = rows
          .map((row: any) => mapDbProductToApp(row))
          .filter((p: Product) => isValidStoreProduct(p));
        startFilterTransition(() => {
          setRemoteSearchResults(mapped);
          setIsRemoteSearching(false);
        });
      })
      .catch((err) => {
        if (err?.name === "AbortError" || controller.signal.aborted) return;
        setIsRemoteSearching(false);
      });

    return () => {
      controller.abort();
    };
  }, [
    debouncedSearchTerm,
    tenant?.id,
    selectedCategory,
    selectedPromotion,
    activeCouponFilter,
    filteredProducts.length,
    validStoreProducts.length,
    startFilterTransition,
  ]);

  const effectiveFilteredProducts = useMemo(() => {
    if (!debouncedSearchTerm.trim() || remoteSearchResults.length === 0) {
      return filteredProducts;
    }
    const seen = new Set<string>(filteredProducts.map((p) => p.id));
    const merged = [...filteredProducts];
    for (let i = 0; i < remoteSearchResults.length; i++) {
      const rp = remoteSearchResults[i];
      if (rp && rp.id && !seen.has(rp.id)) {
        seen.add(rp.id);
        merged.push(rp);
      }
    }
    return merged;
  }, [filteredProducts, remoteSearchResults, debouncedSearchTerm]);

  const paginatedProducts = useMemo(() => {
    return effectiveFilteredProducts.slice(0, visibleCount);
  }, [effectiveFilteredProducts, visibleCount]);

  // Infinite scroll fluido com IntersectionObserver antecipado (pré-carregamento invisível com rootMargin)
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const [entry] = entries;
        if (entry && entry.isIntersecting) {
          setVisibleCount((prev) => {
            if (prev >= effectiveFilteredProducts.length) return prev;
            return Math.min(effectiveFilteredProducts.length, prev + BATCH_PAGE_SIZE);
          });
        }
      },
      {
        root: null,
        rootMargin: "0px 0px 650px 0px", // Gatilho 650px antes do final da página para transição contínua
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [effectiveFilteredProducts.length, BATCH_PAGE_SIZE]);

  const storefrontSessionSaltRef = useRef<string>(
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
  );

  const crossSellSuggestions = useMemo(() => {
    if (!validStoreProducts || validStoreProducts.length === 0) return [];

    const currentResultIds = effectiveFilteredProducts.slice(0, 24).map((p) => p.id);
    const seedKey = `${storefrontSessionSaltRef.current}:${tenant?.id || "store"}:${normalizeStr(debouncedSearchTerm)}:${selectedCategory}`;

    // Fontes de afinidade: itens no carrinho (se houver) ou principais resultados da busca atual
    const sourceItems: Product[] =
      cartItems && cartItems.length > 0
        ? cartItems
        : debouncedSearchTerm.trim().length >= 2 && effectiveFilteredProducts.length > 0
          ? effectiveFilteredProducts.slice(0, 3)
          : [];

    const hybrid = findComplementarySuggestions(sourceItems, validStoreProducts, {
      limit: 12,
      shuffleSeed: seedKey,
      excludeIds: currentResultIds,
      preferBlock1Count: sourceItems.length > 0 ? 5 : 0,
    });

    if (hybrid.length > 0) {
      return hybrid.filter((p) => hasValidDisplayImage(p)).length >= 6
        ? hybrid
        : hybrid;
    }

    return [];
  }, [
    validStoreProducts,
    debouncedSearchTerm,
    selectedCategory,
    effectiveFilteredProducts,
    cartItems,
    tenant?.id,
  ]);

  useEffect(() => {
    const inStockCount = effectiveFilteredProducts.filter((p) => p.stock > 0).length;
    if (
      onSearch &&
      (lastSearchRef.current.term !== debouncedSearchTerm ||
        lastSearchRef.current.count !== inStockCount)
    ) {
      onSearch(debouncedSearchTerm, inStockCount);
      lastSearchRef.current = {
        term: debouncedSearchTerm,
        count: inStockCount,
      };
    }
  }, [debouncedSearchTerm, effectiveFilteredProducts, onSearch]);

  const intelligentSuggestions = useMemo(() => {
    if (debouncedSearchTerm.length < 3) return [];
    let term = normalizeStr(debouncedSearchTerm);
    if (TYPO_MAP[term]) term = TYPO_MAP[term];

    const dedupe = (list: Product[]) => {
      const map = new Map<string, Product>();
      for (const item of list) {
        if (isValidStoreProduct(item) && !map.has(item.id)) {
          map.set(item.id, item);
        }
      }
      return Array.from(map.values())
        .sort((a, b) => {
          const aValidImg = hasValidProductImage(a);
          const bValidImg = hasValidProductImage(b);
          if (aValidImg && !bValidImg) return -1;
          if (!aValidImg && bValidImg) return 1;
          return a.name.localeCompare(b.name);
        })
        .slice(0, 8);
    };

    const isDiaSeguinte = 
      term.includes("pilula do dia seguinte") || 
      term.includes("pilula dia seguinte") || 
      term.includes("dia seguinte") ||
      term.includes("anticoncepcional de emergencia") ||
      term.includes("anticoncepcional do dia seguinte");

    const isEstomago = 
      term.includes("estomago") || 
      term.includes("estômago") || 
      term.includes("gastrico") || 
      term.includes("gástrico") || 
      term.includes("protetor gastrico") || 
      term.includes("protetor gástrico") || 
      term.includes("digestao") || 
      term.includes("digestão") || 
      term.includes("azia") || 
      term.includes("digestivo") || 
      term.includes("digestivos") ||
      term.includes("antiacido") ||
      term.includes("antiácido");

    if (isDiaSeguinte) {
      return dedupe(validStoreProducts
        .filter((p) => {
          const idx = searchIndexedMap.get(p.id);
          const pName = idx ? idx.nameNorm : normalizeStr(p.name);
          const pActive = idx ? idx.activeNorm : normalizeStr(p.activePrinciple || "");
          const pCat = idx ? idx.catNorm : normalizeStr(p.category || "");
          const pInd = idx ? idx.indNorm : normalizeStr(p.indications || "");

          return (
            pName.includes("dia d") ||
            pName.includes("diad") ||
            pName.includes("dia-d") ||
            pName.includes("pozato") ||
            pName.includes("neodia") ||
            pName.includes("pilem") ||
            pName.includes("postinor") ||
            pName.includes("evenose") ||
            pName.includes("emergencia") ||
            pCat.includes("emergencia") ||
            pInd.includes("emergencia") ||
            (pActive.includes("levonorgestrel") && !pActive.includes("etinilestradiol"))
          );
        }));
    }

    if (isEstomago) {
      return dedupe(validStoreProducts
        .filter((p) => {
          const idx = searchIndexedMap.get(p.id);
          const pName = idx ? idx.nameNorm : normalizeStr(p.name);
          const pActive = idx ? idx.activeNorm : normalizeStr(p.activePrinciple || "");
          const pCat = idx ? idx.catNorm : normalizeStr(p.category || "");
          const pInd = idx ? idx.indNorm : normalizeStr(p.indications || "");

          return (
            pName.includes("omeprazol") ||
            pName.includes("pantoprazol") ||
            pName.includes("esomeprazol") ||
            pName.includes("lansoprazol") ||
            pName.includes("rabeprazol") ||
            pName.includes("dexlansoprazol") ||
            pName.includes("peprazol") ||
            pName.includes("pantocal") ||
            pName.includes("gastrium") ||
            pName.includes("estomago") ||
            pName.includes("gastrico") ||
            pName.includes("digestivo") ||
            pName.includes("digestao") ||
            pName.includes("azia") ||
            pName.includes("antiacido") ||
            pName.includes("eno") ||
            pName.includes("estomazil") ||
            pName.includes("luftal") ||
            pName.includes("simeticona") ||
            pName.includes("ranitidina") ||
            pName.includes("antidin") ||
            pName.includes("pepto") ||
            pName.includes("domperidona") ||
            pName.includes("metoclopramida") ||
            pName.includes("plasil") ||
            pName.includes("digesan") ||
            pCat.includes("gastro") ||
            pCat.includes("antiacido") ||
            pCat.includes("antiulceroso") ||
            pCat.includes("ulcer") ||
            pInd.includes("estomago") ||
            pInd.includes("gastrico") ||
            pInd.includes("azia") ||
            pInd.includes("ulcer") ||
            pActive.includes("omeprazol") ||
            pActive.includes("pantoprazol") ||
            pActive.includes("esomeprazol") ||
            pActive.includes("lansoprazol") ||
            pActive.includes("rabeprazol") ||
            pActive.includes("dexlansoprazol") ||
            pActive.includes("simeticona") ||
            pActive.includes("ranitidina") ||
            pActive.includes("domperidona") ||
            pActive.includes("metoclopramida")
          );
        }));
    }

    const searchTokens_raw = term.split(" ").filter((t) => t.length > 0);
    const searchTokens = searchTokens_raw
      .filter((t, i, arr) => {
        if (!STOP_WORDS.has(t)) return true;
        if (t.length === 1 && arr.length > 1) return true;
        return false;
      })
      .map(singularize);

    const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compiledSuggTokens = searchTokens.map((token) => ({
      token,
      singleCharRx:
        token.length === 1 ? new RegExp(`(?:^|\\s|-)${escapeRx(token)}(?:\\s|-|$)`, "i") : null,
      syns: SYNONYM_MAP[token] || [],
    }));

    return dedupe(validStoreProducts
      .filter((p) => {
        const idx = searchIndexedMap.get(p.id);
        const pName = idx ? idx.nameNorm : normalizeStr(p.name);
        const pActive = idx ? idx.activeNorm : normalizeStr(p.activePrinciple || "");
        const pInd = idx ? idx.indNorm : normalizeStr(p.indications || "");
        const pCat = idx ? idx.catNorm : normalizeStr(p.category || "");
        const pManuf = idx ? idx.manufNorm : normalizeStr(p.manufacturer || "");

        for (let i = 0; i < compiledSuggTokens.length; i++) {
          const ct = compiledSuggTokens[i];
          if (ct.singleCharRx) {
            if (!ct.singleCharRx.test(pName) && !ct.singleCharRx.test(pActive)) {
              return false;
            }
          } else {
            const nameMatched =
              pName.includes(ct.token) ||
              pActive.includes(ct.token) ||
              (ct.syns.length > 0 && ct.syns.some((syn) => pName.includes(syn) || pActive.includes(syn)));
            if (nameMatched) continue;
            const otherMatched =
              pInd.includes(ct.token) ||
              pCat.includes(ct.token) ||
              pManuf.includes(ct.token) ||
              (ct.syns.length > 0 &&
                ct.syns.some((syn) => pInd.includes(syn) || pCat.includes(syn) || pManuf.includes(syn)));
            if (!otherMatched) return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        const aIdx = searchIndexedMap.get(a.id);
        const bIdx = searchIndexedMap.get(b.id);
        const aName = aIdx ? aIdx.nameNorm : normalizeStr(a.name);
        const bName = bIdx ? bIdx.nameNorm : normalizeStr(b.name);

        const aStarts = aName.startsWith(term);
        const bStarts = bName.startsWith(term);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;

        const aValidImg = aIdx ? aIdx.hasValidImg : hasValidProductImage(a);
        const bValidImg = bIdx ? bIdx.hasValidImg : hasValidProductImage(b);
        if (aValidImg && !bValidImg) return -1;
        if (!aValidImg && bValidImg) return 1;

        const checkPromo = (p: Product) => {
          if (p.promotionType && p.promotionType !== "NONE") return true;
          return activePromotions.some((promo) => isProductInRule(promo, p));
        };

        const aHasPromo = checkPromo(a);
        const bHasPromo = checkPromo(b);
        const aInStock = a.stock > 0;
        const bInStock = b.stock > 0;

        if (aHasPromo && aInStock && !(bHasPromo && bInStock)) return -1;
        if (!(aHasPromo && aInStock) && bHasPromo && bInStock) return 1;

        if (aHasPromo && !bHasPromo) return -1;
        if (!aHasPromo && bHasPromo) return 1;

        if (aInStock && !bInStock) return -1;
        if (!aInStock && bInStock) return 1;

        const aContains = aName.includes(term);
        const bContains = bName.includes(term);
        if (aContains && !bContains) return -1;
        if (!aContains && bContains) return 1;

        if (a.isFeatured && !b.isFeatured) return -1;
        if (!a.isFeatured && b.isFeatured) return 1;
        return 0;
      }));
  }, [debouncedSearchTerm, validStoreProducts, activePromotions, searchIndexedMap]);

  const urlBase64ToUint8Array = useCallback((base64String: string) => {
    const clean = String(base64String || "").trim();
    const padding = "=".repeat((4 - (clean.length % 4)) % 4);
    const base64 = (clean + padding)
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }, []);

  const isRealPushEndpoint = useCallback((endpoint?: string | null): boolean => {
    const clean = String(endpoint || "").trim();
    if (!clean) return false;
    if (!clean.startsWith("https://")) return false;
    const lower = clean.toLowerCase();
    if (
      lower.includes("preview-fallback.farmaflow.local") ||
      /^https:\/\/[^/]+\.local(\/|$)/i.test(lower)
    ) {
      return false;
    }
    return true;
  }, []);

  const areApplicationServerKeysEqual = useCallback(
    (sub: PushSubscription | null, expectedKeyBytes: Uint8Array): boolean => {
      try {
        const currentKeyBuffer = sub?.options?.applicationServerKey;
        if (!currentKeyBuffer) return false;
        const currentBytes = new Uint8Array(currentKeyBuffer);
        if (currentBytes.byteLength !== expectedKeyBytes.byteLength) {
          return false;
        }
        for (let i = 0; i < expectedKeyBytes.byteLength; i++) {
          if (currentBytes[i] !== expectedKeyBytes[i]) return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    []
  );

  const upsertRealPushSubscription = useCallback(
    async (targetTenantId: string, sub: PushSubscription): Promise<boolean> => {
      const subJson = sub.toJSON();
      if (
        !isRealPushEndpoint(subJson?.endpoint) ||
        !subJson?.keys?.p256dh ||
        !subJson?.keys?.auth
      ) {
        return false;
      }

      const res = await fetch("/api/v1/push/subscribe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          tenantId: targetTenantId,
          subscription: subJson,
          userAgent:
            typeof navigator !== "undefined" ? navigator.userAgent : "FarmaFlow-PWA",
        }),
      });

      if (!res.ok) return false;

      try {
        if (subJson.endpoint) {
          (window as any).currentPushEndpoint = subJson.endpoint;
          localStorage.setItem(`ff_push_endpoint_${targetTenantId}`, subJson.endpoint);
          localStorage.setItem("ff_push_endpoint", subJson.endpoint);
        }
        localStorage.setItem(`push_subscribed_${targetTenantId}`, "true");
        localStorage.setItem(`ff_push_subscribed_${targetTenantId}`, "true");
      } catch (_) {}

      return true;
    },
    [isRealPushEndpoint]
  );

  const subscribeWithVapidKey = useCallback(
    async (
      registration: ServiceWorkerRegistration,
      expectedKeyBytes: Uint8Array
    ): Promise<PushSubscription | null> => {
      try {
        return await Promise.race([
          registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: expectedKeyBytes,
          }),
          new Promise<PushSubscription | null>((resolve) =>
            setTimeout(() => resolve(null), 4000)
          ),
        ]);
      } catch (subErr: any) {
        // Caso o navegador ainda mantenha uma subscrição com applicationServerKey antiga (InvalidStateError)
        if (
          subErr?.name === "InvalidStateError" ||
          String(subErr?.message || "").toLowerCase().includes("different")
        ) {
          const staleSub = await registration.pushManager.getSubscription().catch(() => null);
          if (staleSub) {
            await staleSub.unsubscribe().catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          return await Promise.race([
            registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: expectedKeyBytes,
            }),
            new Promise<PushSubscription | null>((resolve) =>
              setTimeout(() => resolve(null), 4000)
            ),
          ]);
        }
        throw subErr;
      }
    },
    []
  );

  const triggerSilentPushOnAddToCart = useCallback(() => {
    if (
      typeof window === "undefined" ||
      !tenant?.id ||
      !("Notification" in window)
    ) {
      return;
    }

    // Se o cliente já autorizou notificações, verifica e renova silenciosamente em segundo plano
    // caso a assinatura esteja ausente ou diferente da VAPID_PUBLIC_KEY atual (zero popup).
    // Se permission === 'default', o convite discreto não-bloqueante é exibido pelo App.tsx.
    if (Notification.permission === "granted") {
      void silentSyncPushSubscription(tenant.id).then((res) => {
        if (res.synced) {
          setIsPushSubscribed(true);
          setShowPushBanner(false);
        }
      });
    }
  }, [tenant?.id]);

  const handleAddToCartWrapper = useCallback((product: Product) => {
    onAddToCart(product, false, false);
    triggerSilentPushOnAddToCart();
    setToastMessage("Produto adicionado ao carrinho!");
    setCartBounce(true);
    setTimeout(() => {
      setToastMessage(null);
    }, 2000);
    setTimeout(() => {
      setCartBounce(false);
    }, 300);
  }, [onAddToCart, triggerSilentPushOnAddToCart]);

  const handleNotifyMe = useCallback((product: Product) => {
    const msg = `Olá, gostaria de ser avisado quando o produto "${product.name}" estiver disponível novamente.`;
    window.open(
      `https://wa.me/55${tenant.whatsapp}?text=${encodeURIComponent(msg)}`,
      "_blank",
    );
  }, [tenant.whatsapp]);

  const handleCardAddToCart = useCallback((e: any, p: Product) => {
    e?.stopPropagation?.();
    handleAddToCartWrapper(p);
  }, [handleAddToCartWrapper]);

  const handleCardNotify = useCallback((e: any, p: Product) => {
    e?.stopPropagation?.();
    handleNotifyMe(p);
  }, [handleNotifyMe]);

  const handleSubmitReview = async () => {
    if (reviewRating === 0)
      return alert("Por favor, selecione uma nota de 1 a 5 estrelas.");
    setIsReviewSubmitting(true);
    try {
      const review: AppReview = {
        id: Math.random().toString(36).substr(2, 9),
        tenantId: tenant.id,
        rating: reviewRating,
        comment: reviewComment,
        date: new Date().toISOString(),
      };
      await saveAppReview(review);
      setReviewSuccess(true);
      setTimeout(() => {
        setIsReviewOpen(false);
        setReviewSuccess(false);
        setReviewRating(0);
        setReviewComment("");
      }, 2000);
    } catch (error) {
      alert("Erro ao enviar avaliação. Tente novamente.");
    } finally {
      setIsReviewSubmitting(false);
    }
  };

  const [liveTenant, setLiveTenant] = useState<PharmacyConfig>(tenant);
  const [currentNow, setCurrentNow] = useState<Date>(() => new Date());

  useEffect(() => {
    setLiveTenant(tenant);
  }, [tenant]);

  useEffect(() => {
    let isMounted = true;
    const refreshTenantOperatingHours = async () => {
      if (!tenant?.id) return;
      try {
        const { data, error } = await supabase
          .from("tenants")
          .select("*")
          .eq("id", tenant.id)
          .maybeSingle();
        if (!error && data && isMounted) {
          setLiveTenant(mapDbTenantToApp(data));
          return;
        }
      } catch {
        // Ignore direct query error and fallback to API
      }
      try {
        const res = await fetch("/api/v1/tenants/admin");
        if (res.ok) {
          const json = await res.json();
          const found = (json?.data || []).find((t: any) => t.id === tenant.id);
          if (found && isMounted) {
            setLiveTenant(mapDbTenantToApp(found));
          }
        }
      } catch {
        // Ignore fallback error
      }
    };

    refreshTenantOperatingHours();
    const clockInterval = setInterval(() => {
      if (isMounted) setCurrentNow(new Date());
    }, 60000);

    return () => {
      isMounted = false;
      clearInterval(clockInterval);
    };
  }, [
    tenant.id,
    tenant.opening_time_weekdays,
    tenant.closing_time_weekdays,
    tenant.opening_time_sundays,
    tenant.closing_time_sundays,
    tenant.closed_on_sundays,
    tenant.is_24_hours,
    tenant.horario_funcionamento,
  ]);

  const operatingStatus = getStoreOperatingStatus(liveTenant, currentNow);

  // --- WEB PUSH NOTIFICATIONS (PWA PROMOCIONAL POR LOJA) ---
  const [isPushSupported, setIsPushSupported] = useState(true);
  const [isPushSubscribed, setIsPushSubscribed] = useState<boolean>(() => {
    if (typeof window === "undefined" || !tenant?.id) return false;
    try {
      return (
        localStorage.getItem(`push_subscribed_${tenant.id}`) === "true" ||
        localStorage.getItem(`ff_push_subscribed_${tenant.id}`) === "true"
      );
    } catch {
      return false;
    }
  });
  const [isSubscribingPush, setIsSubscribingPush] = useState(false);
  const [isPushBannerDismissed, setIsPushBannerDismissed] = useState<boolean>(true);
  const [showPushBanner, setShowPushBanner] = useState<boolean>(false);

  const [chatPushInviteParams] = useState<{
    enabled: boolean;
    phone: string;
    name: string;
  }>(() => {
    if (typeof window === "undefined") {
      return { enabled: false, phone: "", name: "" };
    }
    try {
      const sp = new URLSearchParams(window.location.search);
      const rawFlag = (sp.get("ativar_ofertas") || "").trim().toLowerCase();
      const enabled = rawFlag === "1" || rawFlag === "true";
      const phone = String(sp.get("tel") || sp.get("phone") || "")
        .replace(/\D/g, "")
        .slice(0, 20);
      const name = String(sp.get("nome") || sp.get("name") || "")
        .trim()
        .slice(0, 120);
      return { enabled, phone, name };
    } catch {
      return { enabled: false, phone: "", name: "" };
    }
  });
  const [showChatPushInvitePrompt, setShowChatPushInvitePrompt] = useState<boolean>(
    () => chatPushInviteParams.enabled
  );

  const handleCloseChatPushInvitePrompt = useCallback(() => {
    setShowChatPushInvitePrompt(false);
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("ativar_ofertas");
        url.searchParams.delete("tel");
        url.searchParams.delete("nome");
        const nextUrl = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(window.history.state, "", nextUrl);
      } catch (_) {}
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !tenant?.id) return;

    let isCancelled = false;
    setIsPushSupported(true);

    const clearLocalPushStateAndUnsubscribe = async () => {
      try {
        if ("serviceWorker" in navigator) {
          await navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
          const registration = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<ServiceWorkerRegistration | null>((resolve) =>
              setTimeout(() => resolve(null), 4000)
            ),
          ]);
          if (registration && registration.pushManager) {
            const subscription = await registration.pushManager.getSubscription();
            if (subscription) {
              await subscription.unsubscribe();
            }
          }
        }
      } catch (unsubErr) {
        console.warn("[WebPush] Aviso ao desinscrever push local:", unsubErr);
      }

      try {
        (window as any).currentPushEndpoint = null;
        localStorage.removeItem(`push_subscribed_${tenant.id}`);
        localStorage.removeItem(`ff_push_subscribed_${tenant.id}`);
        localStorage.removeItem(`ff_push_endpoint_${tenant.id}`);
        localStorage.removeItem("ff_push_endpoint");
        localStorage.removeItem(`push_dismissed_${tenant.id}`);
        sessionStorage.removeItem(`ff_push_banner_dismissed_${tenant.id}`);
      } catch (_) {}

      if (!isCancelled) {
        setIsPushSubscribed(false);
        setIsPushBannerDismissed(false);
        setShowPushBanner(true);
      }
    };

    const checkEndpointExistsInDatabase = async (
      endpointToVerify: string
    ): Promise<boolean> => {
      const cleanEndpoint = String(endpointToVerify || "").trim();
      if (!cleanEndpoint) return false;

      // 1. Consulta direta à tabela de subscrições do Supabase
      try {
        const { data, error } = await supabase
          .from("push_subscriptions")
          .select("id, endpoint")
          .eq("tenant_id", tenant.id)
          .eq("endpoint", cleanEndpoint)
          .maybeSingle();

        if (!error) {
          return Boolean(data && data.endpoint);
        }
      } catch (_) {}

      // 2. Fallback via rota do backend (caso RLS restrinja leitura anônima no cliente)
      try {
        const res = await fetch(
          `/api/v1/push/verify?tenantId=${encodeURIComponent(
            tenant.id
          )}&endpoint=${encodeURIComponent(cleanEndpoint)}`,
          { headers: { Accept: "application/json" } }
        );
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (res.ok && ct.includes("application/json")) {
          const payload = await res.json();
          return Boolean(payload?.exists);
        }
      } catch (_) {}

      return false;
    };

    const verifyAndSyncPushSubscription = async () => {
      let hasLocalSub = false;
      let storedEndpoint = "";

      try {
        hasLocalSub =
          localStorage.getItem(`push_subscribed_${tenant.id}`) === "true" ||
          localStorage.getItem(`ff_push_subscribed_${tenant.id}`) === "true";
        storedEndpoint =
          String(
            (window as any).currentPushEndpoint ||
              localStorage.getItem(`ff_push_endpoint_${tenant.id}`) ||
              localStorage.getItem("ff_push_endpoint") ||
              ""
          ).trim();
      } catch (_) {}

      // Remove imediatamente vestígios antigos de preview-fallback
      if (storedEndpoint && !isRealPushEndpoint(storedEndpoint)) {
        await clearLocalPushStateAndUnsubscribe();
        storedEndpoint = "";
        hasLocalSub = false;
      }

      const supportsNativeSw =
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window;

      if (!supportsNativeSw) {
        if (hasLocalSub) {
          await clearLocalPushStateAndUnsubscribe();
        }
        return;
      }

      if (Notification.permission === "denied") {
        await clearLocalPushStateAndUnsubscribe();
        return;
      }

      let registration: ServiceWorkerRegistration | null = null;
      let currentSub: PushSubscription | null = null;
      let swEndpoint = "";

      try {
        const swReg = await navigator.serviceWorker
          .register("/sw.js", { scope: "/" })
          .catch(() => null);
        if (swReg) {
          void swReg.update().catch(() => {});
        }
        registration = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<ServiceWorkerRegistration | null>((resolve) =>
            setTimeout(() => resolve(null), 4000)
          ),
        ]);
        if (registration && registration.pushManager) {
          currentSub = await registration.pushManager.getSubscription();
          if (currentSub?.endpoint) {
            swEndpoint = currentSub.endpoint;
          }
        }
      } catch (_) {}

      // Auto-renovação silenciosa sempre que Notification.permission === 'granted'
      if (Notification.permission === "granted") {
        try {
          const syncRes = await silentSyncPushSubscription(tenant.id, {
            force: true,
          });
          if (!isCancelled && syncRes.synced) {
            setIsPushSubscribed(true);
            setShowPushBanner(false);
          }
          return;
        } catch (silentErr) {
          console.warn("[WebPush] Aviso na auto-renovação silenciosa:", silentErr);
          return;
        }
      }

      const activeEndpoint = isRealPushEndpoint(swEndpoint) ? swEndpoint : "";

      if (!activeEndpoint) {
        if (hasLocalSub) {
          await clearLocalPushStateAndUnsubscribe();
        } else if (!isCancelled) {
          setIsPushSubscribed(false);
          setIsPushBannerDismissed(true);
          setShowPushBanner(false);
        }
        return;
      }

      // Valida no Supabase se o endpoint real atual existe ativo na tabela push_subscriptions
      const existsInSupabase = await checkEndpointExistsInDatabase(activeEndpoint);

      if (isCancelled) return;

      if (existsInSupabase) {
        try {
          (window as any).currentPushEndpoint = activeEndpoint;
          localStorage.setItem(`push_subscribed_${tenant.id}`, "true");
          localStorage.setItem(`ff_push_subscribed_${tenant.id}`, "true");
          localStorage.setItem(`ff_push_endpoint_${tenant.id}`, activeEndpoint);
        } catch (_) {}
        setIsPushSubscribed(true);
        setShowPushBanner(false);
      } else {
        await clearLocalPushStateAndUnsubscribe();
      }
    };

    const deferTimer = setTimeout(() => {
      if (!isCancelled) {
        void verifyAndSyncPushSubscription();
      }
    }, 1500);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void verifyAndSyncPushSubscription();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      isCancelled = true;
      clearTimeout(deferTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    tenant?.id,
    urlBase64ToUint8Array,
    isRealPushEndpoint,
    areApplicationServerKeysEqual,
    upsertRealPushSubscription,
  ]);

  const handleDismissPushBanner = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation?.();
      setShowPushBanner(false);
      setIsPushBannerDismissed(true);
      if (tenant?.id) {
        try {
          localStorage.setItem(`push_dismissed_${tenant.id}`, "true");
          sessionStorage.setItem(`ff_push_banner_dismissed_${tenant.id}`, "true");
        } catch (_) {}
      }
    },
    [tenant?.id]
  );

  const handleActivatePushAlerts = useCallback(async () => {
    if (!tenant?.id || isSubscribingPush) return;

    setIsSubscribingPush(true);

    try {
      const canUseNativePush =
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window;

      if (!canUseNativePush) {
        toast.error("Seu navegador não suporta notificações Web Push nativas neste ambiente.");
        return;
      }

      const permission = await Promise.race([
        Notification.requestPermission(),
        new Promise<NotificationPermission>((resolve) =>
          setTimeout(() => resolve("default"), 4000)
        ),
      ]);

      if (permission !== "granted") {
        toast.error("Permissão de notificações não concedida no navegador.");
        return;
      }

      const regPromise = navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then(() => navigator.serviceWorker.ready);

      const registration = await Promise.race([
        regPromise,
        new Promise<ServiceWorkerRegistration | null>((resolve) =>
          setTimeout(() => resolve(null), 4000)
        ),
      ]);

      if (!registration || !registration.pushManager) {
        toast.error("Não foi possível inicializar o Service Worker para notificações.");
        return;
      }

      const keyRes = await Promise.race([
        fetch(
          `/api/v1/push/vapid-public-key?tenantId=${encodeURIComponent(tenant.id)}`,
          { headers: { Accept: "application/json" } }
        ),
        new Promise<Response>((_, reject) =>
          setTimeout(() => reject(new Error("VAPID_TIMEOUT")), 4000)
        ),
      ]);

      const keyCt = (keyRes.headers.get("content-type") || "").toLowerCase();
      if (!keyRes.ok || !keyCt.includes("application/json")) {
        toast.error("Não foi possível obter a chave de notificações da loja.");
        return;
      }

      const keyData = await keyRes.json();
      if (!keyData?.publicKey) {
        toast.error("Chave pública VAPID indisponível.");
        return;
      }

      const expectedKeyBytes = urlBase64ToUint8Array(keyData.publicKey);
      let existingSub = await registration.pushManager.getSubscription();
      if (
        existingSub &&
        (!isRealPushEndpoint(existingSub.endpoint) ||
          !areApplicationServerKeysEqual(existingSub, expectedKeyBytes))
      ) {
        await existingSub.unsubscribe().catch(() => {});
        existingSub = null;
      }

      if (!existingSub) {
        existingSub = await subscribeWithVapidKey(
          registration,
          expectedKeyBytes
        );
      }

      if (!existingSub || !isRealPushEndpoint(existingSub.endpoint)) {
        toast.error("O navegador não retornou uma inscrição Push real válida.");
        return;
      }

      const saved = await upsertRealPushSubscription(tenant.id, existingSub);
      if (!saved) {
        toast.error("Falha ao registrar inscrição Push no servidor.");
        return;
      }

      try {
        localStorage.setItem(`ff_push_vapid_key_${tenant.id}`, keyData.publicKey);
      } catch (_) {}
      notifyServiceWorkerPushContext(registration, tenant.id, keyData.publicKey);

      setIsPushSubscribed(true);
      setShowPushBanner(false);
      toast.success("✅ Alertas de ofertas ativados!");
    } catch (err: any) {
      console.warn("[WebPush] Falha ao ativar notificações nativas:", err);
      toast.error("Não foi possível ativar notificações neste navegador.");
    } finally {
      setIsSubscribingPush(false);
    }
  }, [
    tenant?.id,
    isSubscribingPush,
    urlBase64ToUint8Array,
    isRealPushEndpoint,
    areApplicationServerKeysEqual,
    subscribeWithVapidKey,
    upsertRealPushSubscription,
  ]);

  // Abre diretamente o modal de detalhes do produto via URL (?product= / ?oferta=) ou clique na notificação Push do Service Worker (NOTIFICATION_CLICK)
  const processedDeepLinkProductRef = useRef<string | null>(null);

  const openProductFromNotificationOrUrl = useCallback(
    (rawProductId: string | null | undefined, forceReopen = false) => {
      if (!rawProductId) return;
      const cleanId = String(rawProductId).trim();
      if (!cleanId) return;

      if (!forceReopen && processedDeepLinkProductRef.current === cleanId) {
        return;
      }

      const localMatch = findProductBySlugOrId(products, cleanId);

      if (localMatch) {
        processedDeepLinkProductRef.current = cleanId;
        try {
          sessionStorage.removeItem("ff_deeplink_produto");
        } catch (_) {}
        onProductClick(localMatch);
        return;
      }

      // Se a lista de produtos ainda está vazia no primeiro render, busca na API filtrando pela loja
      // Suporta tanto ID direto (?produto=...) quanto slug amigável (/loja/:slug/produto/:productSlug)
      const tenantQuery = tenant?.id ? `?tenantId=${encodeURIComponent(tenant.id)}` : "";
      const { raw, token } = extractProductLookupToken(cleanId);
      const primaryLookup = token && token !== raw ? token : raw;

      const tryFetchProduct = async () => {
        try {
          const res1 = await fetch(`/api/v1/products/${encodeURIComponent(primaryLookup)}${tenantQuery}`);
          if (res1.ok) {
            const dbProd = await res1.json();
            if (dbProd && dbProd.id) return dbProd;
          }
        } catch (_) {}

        if (primaryLookup !== raw) {
          try {
            const res2 = await fetch(`/api/v1/products/${encodeURIComponent(raw)}${tenantQuery}`);
            if (res2.ok) {
              const dbProd = await res2.json();
              if (dbProd && dbProd.id) return dbProd;
            }
          } catch (_) {}
        }
        return null;
      };

      tryFetchProduct()
        .then((dbProd) => {
          if (dbProd && dbProd.id) {
            processedDeepLinkProductRef.current = cleanId;
            try {
              sessionStorage.removeItem("ff_deeplink_produto");
            } catch (_) {}
            onProductClick(mapDbProductToApp(dbProd));
          }
        })
        .catch(() => {});
    },
    [products, onProductClick, tenant?.id]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const extractProductIdFromUrl = (urlStr?: string): string | null => {
      try {
        const urlObj = new URL(urlStr || window.location.href, window.location.origin);
        const fromQuery =
          urlObj.searchParams.get("produto") ||
          urlObj.searchParams.get("product") ||
          urlObj.searchParams.get("oferta") ||
          urlObj.searchParams.get("prod") ||
          urlObj.searchParams.get("p_id") ||
          urlObj.searchParams.get("item");
        if (fromQuery && fromQuery.trim()) {
          return fromQuery.trim();
        }
        const pathMatch = urlObj.pathname.match(/\/produto\/([^/?#]+)/i);
        if (pathMatch && pathMatch[1]) {
          return decodeURIComponent(pathMatch[1]).trim();
        }
      } catch (_) {}
      try {
        const stored = sessionStorage.getItem("ff_deeplink_produto");
        if (stored && stored.trim()) return stored.trim();
      } catch (_) {}
      return null;
    };

    // 1. Verifica URL atual no carregamento inicial e quando a lista de produtos terminar de carregar
    const initialProdId = extractProductIdFromUrl();
    if (initialProdId) {
      openProductFromNotificationOrUrl(initialProdId, false);
    }

    // 2. Escuta mudanças de URL (popstate / hashchange)
    const handleUrlChange = () => {
      const prodId = extractProductIdFromUrl();
      if (prodId) {
        openProductFromNotificationOrUrl(prodId, true);
      }
    };

    window.addEventListener("popstate", handleUrlChange);
    window.addEventListener("hashchange", handleUrlChange);

    // 3. Escuta mensagens diretas do Service Worker (NOTIFICATION_CLICK / PUSH_NOTIFICATION_CLICK) com PWA já aberto
    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data = event?.data;
      if (
        data &&
        (data.type === "NOTIFICATION_CLICK" || data.type === "PUSH_NOTIFICATION_CLICK")
      ) {
        let targetProductId = data.productId ? String(data.productId).trim() : null;
        if (data.url) {
          try {
            const parsedUrl = new URL(data.url, window.location.origin);
            captureAndPersistOrderOrigin(
              parsedUrl.searchParams.has("origem") || parsedUrl.searchParams.has("utm_source")
                ? parsedUrl.search
                : "?origem=push",
            );
            if (!targetProductId) {
              targetProductId =
                parsedUrl.searchParams.get("produto") ||
                parsedUrl.searchParams.get("product") ||
                parsedUrl.searchParams.get("oferta") ||
                parsedUrl.searchParams.get("prod");
            }
            const nextRelativeUrl = parsedUrl.pathname + parsedUrl.search;
            if (window.location.pathname + window.location.search !== nextRelativeUrl) {
              window.history.replaceState(window.history.state, "", nextRelativeUrl);
            }
          } catch (_) {
            captureAndPersistOrderOrigin("?origem=push");
          }
        } else {
          captureAndPersistOrderOrigin("?origem=push");
        }
        if (targetProductId) {
          openProductFromNotificationOrUrl(targetProductId, true);
        }
      }
    };

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    }

    // 4. Suporte à Launch Queue API para PWAs instalados com launch_handler (navigate-existing / auto)
    if ("launchQueue" in window && (window as any).launchQueue?.setConsumer) {
      try {
        (window as any).launchQueue.setConsumer((launchParams: any) => {
          if (launchParams?.targetURL) {
            try {
              const launchedUrl = new URL(launchParams.targetURL, window.location.origin);
              captureAndPersistOrderOrigin(launchedUrl.search);
            } catch (_) {}
            const launchedProdId = extractProductIdFromUrl(launchParams.targetURL);
            if (launchedProdId) {
              openProductFromNotificationOrUrl(launchedProdId, true);
            }
          }
        });
      } catch (_) {}
    }

    return () => {
      window.removeEventListener("popstate", handleUrlChange);
      window.removeEventListener("hashchange", handleUrlChange);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
      }
    };
  }, [openProductFromNotificationOrUrl]);

  // Injeção dupla de JSON-LD (Product + Offer) no <head> no frontend para 100% de detecção pelo Googlebot / Rich Results Test
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const SCRIPT_ID = "farmaflow-product-jsonld";

    const removeDynamicProductJsonLd = () => {
      const existing = document.getElementById(SCRIPT_ID);
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
    };

    if (!selectedProduct || !selectedProduct.name) {
      removeDynamicProductJsonLd();
      return;
    }

    const parseValidPrice = (val: any): number => {
      if (val === null || val === undefined || val === "") return 0;
      const cleaned = typeof val === "string" ? val.replace(/[^\d.,-]/g, "").replace(",", ".") : val;
      const n = Number(cleaned);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };

    const basePrice = parseValidPrice(selectedProduct.price);
    const promoPrice = parseValidPrice(
      selectedProduct.promotionalPrice ?? selectedProduct.promotional_price
    );
    const origPrice = parseValidPrice(selectedProduct.originalPrice);
    const effectivePrice =
      promoPrice > 0 && (basePrice <= 0 || promoPrice < basePrice)
        ? promoPrice
        : basePrice > 0
          ? basePrice
          : origPrice;
    if (effectivePrice <= 0) {
      removeDynamicProductJsonLd();
      return;
    }
    const formattedPrice = effectivePrice.toFixed(2);

    const toAbsoluteHttpsImage = (raw?: string | null): string | null => {
      const val = String(raw || "").trim();
      if (
        !val ||
        val === "IGNORE" ||
        val === "PENDENTE_CURADORIA" ||
        val.startsWith("data:")
      ) {
        return null;
      }
      if (val.startsWith("https://")) return val;
      if (val.startsWith("http://")) return val.replace("http://", "https://");
      return null;
    };

    const origin = window.location.origin.startsWith("http://") && !window.location.hostname.startsWith("localhost")
      ? window.location.origin.replace("http://", "https://")
      : window.location.origin;
    const fallbackLogoUrl =
      toAbsoluteHttpsImage(tenant?.logoUrl || tenant?.logo_url || tenant?.logo) ||
      `${origin}/api/v1/store/${encodeURIComponent(tenant?.id || "default")}/logo.png`;
    const productImageUrl = toAbsoluteHttpsImage(selectedProduct.image) || fallbackLogoUrl;

    const inStock = Number(selectedProduct.stock ?? 0) > 0;
    const canonicalStoreHref = getCanonicalStoreUrl(tenant || undefined, window.location.hostname);
    const canonicalProductHref = getCanonicalProductUrl(
      tenant || undefined,
      selectedProduct,
      window.location.hostname
    );
    const storeName = String(tenant?.name || "FarmaFlow").trim();
    const locParts = [tenant?.neighborhood, tenant?.city, tenant?.state].filter(Boolean);
    const locationStr = locParts.join(" - ");
    const descriptionText =
      String(selectedProduct.description || "").trim() ||
      `Compre ${selectedProduct.name}${selectedProduct.presentation ? ` (${selectedProduct.presentation})` : ""} por R$ ${formattedPrice.replace(".", ",")} na ${storeName}${locationStr ? ` em ${locationStr}` : ""}.`;

    const streetParts = [tenant?.street, tenant?.address_number].filter(Boolean);
    let streetAddress = streetParts.join(", ");
    if (tenant?.neighborhood) {
      streetAddress = streetAddress ? `${streetAddress} - ${tenant.neighborhood}` : tenant.neighborhood;
    }
    const postalAddress: Record<string, any> | undefined =
      streetAddress || tenant?.city || tenant?.state || tenant?.cep
        ? {
            "@type": "PostalAddress",
            addressCountry: "BR",
            ...(streetAddress ? { streetAddress } : {}),
            ...(tenant?.city ? { addressLocality: tenant.city } : {}),
            ...(tenant?.state ? { addressRegion: tenant.state } : {}),
            ...(tenant?.cep ? { postalCode: tenant.cep } : {}),
          }
        : undefined;

    const sellerObj: Record<string, any> = {
      "@type": "Pharmacy",
      name: storeName,
      url: canonicalStoreHref,
      image: fallbackLogoUrl,
      logo: fallbackLogoUrl,
      ...(tenant?.telefone_contato || tenant?.phone || tenant?.whatsapp
        ? { telephone: String(tenant.telefone_contato || tenant.phone || tenant.whatsapp) }
        : {}),
      ...(postalAddress ? { address: postalAddress } : {}),
    };

    const validGtin = isValidGtinCode(selectedProduct.barcode);
    const gtinField =
      validGtin?.length === 13
        ? { gtin13: validGtin }
        : validGtin?.length === 14
          ? { gtin14: validGtin }
          : validGtin?.length === 12
            ? { gtin12: validGtin }
            : validGtin?.length === 8
              ? { gtin8: validGtin }
              : {};

    const rawDeliveryFee = Number((tenant as any)?.deliveryFee ?? (tenant as any)?.delivery_fee ?? 0);
    const shippingFeeValue = Number.isFinite(rawDeliveryFee) && rawDeliveryFee >= 0 ? rawDeliveryFee.toFixed(2) : "0.00";
    const priceValidUntil = `${new Date().getFullYear() + 1}-12-31`;

    const productJsonLd: Record<string, any> = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: String(selectedProduct.name).trim(),
      description: descriptionText.slice(0, 500),
      image: [productImageUrl],
      sku: String(selectedProduct.internalCode || selectedProduct.id),
      ...gtinField,
      ...(selectedProduct.manufacturer && selectedProduct.manufacturer.trim() !== "Outros"
        ? { brand: { "@type": "Brand", name: selectedProduct.manufacturer.trim() } }
        : {}),
      offers: {
        "@type": "Offer",
        url: canonicalProductHref,
        priceCurrency: "BRL",
        price: formattedPrice,
        priceValidUntil,
        availability: inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        itemCondition: "https://schema.org/NewCondition",
        hasMerchantReturnPolicy: {
          "@type": "MerchantReturnPolicy",
          applicableCountry: "BR",
          returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
          merchantReturnDays: 7,
          returnMethod: "https://schema.org/ReturnByMail",
          returnFees: "https://schema.org/FreeReturn",
        },
        shippingDetails: {
          "@type": "OfferShippingDetails",
          shippingRate: {
            "@type": "MonetaryAmount",
            value: shippingFeeValue,
            currency: "BRL",
          },
          shippingDestination: {
            "@type": "DefinedRegion",
            addressCountry: "BR",
          },
          deliveryTime: {
            "@type": "ShippingDeliveryTime",
            handlingTime: {
              "@type": "QuantitativeValue",
              minValue: 0,
              maxValue: 1,
              unitCode: "DAY",
            },
            transitTime: {
              "@type": "QuantitativeValue",
              minValue: 0,
              maxValue: 2,
              unitCode: "DAY",
            },
          },
        },
        seller: sellerObj,
      },
    };

    // Evita duplicidade caso o servidor já tenha injetado um bloco SSR anterior na página
    const ssrScripts = document.querySelectorAll('script[type="application/ld+json"][data-farmaflow-seo="true"]');
    ssrScripts.forEach((node) => node.parentNode?.removeChild(node));

    let scriptEl = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (!scriptEl) {
      scriptEl = document.createElement("script");
      scriptEl.type = "application/ld+json";
      scriptEl.id = SCRIPT_ID;
      document.head.appendChild(scriptEl);
    }
    scriptEl.textContent = JSON.stringify(productJsonLd);

    return () => {
      removeDynamicProductJsonLd();
    };
  }, [selectedProduct, tenant]);

  return (
    <div className="bg-gray-50/50 min-h-screen font-sans relative flex flex-col justify-between">
      {onBack && (
        <div className="bg-gray-900 text-white text-[10px] md:text-xs py-1.5 px-4 flex items-center justify-center z-[60] relative">
          <button
            onClick={onBack}
            className="flex items-center gap-2 hover:text-gray-300 transition-colors font-bold uppercase tracking-widest"
          >
            <ArrowLeft size={14} /> Voltar ao Portal
          </button>
        </div>
      )}

      {/* 1. Header Fixo Unificado (2 linhas no Mobile, 1 linha no Desktop lg+) */}
      <header className="sticky top-0 z-50 w-full bg-white shadow-sm border-b border-slate-100 flex flex-col">
        <div className="w-full max-w-7xl mx-auto px-4 lg:px-6 bg-white flex flex-wrap lg:flex-nowrap items-center justify-between lg:gap-4 lg:h-16">
          {/* Esquerda: Menu hambúrguer, logotipo/nome da farmácia e status */}
          <div className="h-14 lg:h-auto flex items-center gap-2.5 min-w-0 flex-1 lg:flex-initial lg:shrink-0 lg:max-w-[360px] order-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsDrawerOpen(true);
              }}
              className="p-2 -ml-1.5 text-gray-700 hover:bg-gray-100 active:bg-gray-200 rounded-xl transition-colors shrink-0 cursor-pointer"
              aria-label="Abrir menu de categorias"
            >
              <Menu size={22} />
            </button>

            <div className="w-9 h-9 rounded-xl flex items-center justify-center overflow-hidden border border-gray-200/80 shadow-xs bg-white shrink-0">
              {tenant.logo ? (
                <img
                  src={fixImageUrl(tenant.logo)!}
                  className="w-full h-full object-contain p-0.5"
                  alt={tenant.name}
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center font-black text-sm text-white"
                  style={{ backgroundColor: tenant.primaryColor }}
                >
                  {tenant.name.charAt(0)}
                </div>
              )}
            </div>

            <div className="flex flex-col min-w-0">
              <span className="text-sm sm:text-base font-black text-gray-900 leading-tight truncate">
                {tenant.name || "FarmaFlow"}
              </span>
              <div className="flex items-center gap-1.5 flex-wrap lg:flex-nowrap mt-0.5">
                <span
                  className="text-[9px] sm:text-[10px] font-black uppercase tracking-widest leading-none flex items-center gap-1 whitespace-nowrap"
                  style={{ color: tenant.primaryColor }}
                >
                  <ShoppingBag size={10} /> Catálogo Digital
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold leading-none border whitespace-nowrap ${
                    operatingStatus.isOpen
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : "bg-red-50 text-red-700 border-red-200"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      operatingStatus.isOpen ? "bg-emerald-500 animate-pulse" : "bg-red-500"
                    }`}
                  />
                  <span>{operatingStatus.badgeText}</span>
                </span>
              </div>
            </div>
          </div>

          {/* Direita: Voltar ao Painel (se houver) e ícone do carrinho */}
          <div className="h-14 lg:h-auto flex items-center gap-1 sm:gap-2 shrink-0 order-2 lg:order-3">
            {onBack && (
              <button
                onClick={onBack}
                className="flex items-center gap-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-bold transition-colors"
                title="Voltar ao Painel Administrativo"
              >
                <ArrowLeft size={13} />
                <span className="hidden sm:inline">Voltar ao Painel</span>
              </button>
            )}

            <button
              onClick={onOpenCart}
              className="flex items-center justify-center p-2 text-gray-700 hover:bg-gray-100 hover:text-red-600 rounded-xl transition-colors relative cursor-pointer"
              aria-label="Ver carrinho"
            >
              <ShoppingCart size={22} />
              {cartCount > 0 && (
                <span className="absolute top-0.5 -right-0.5 bg-red-600 text-white min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[10px] font-black shadow-xs">
                  {cartCount}
                </span>
              )}
            </button>
          </div>

          {/* Centro no Desktop (lg:order-2 flex-1 max-w-xl mx-6), 2ª linha no Mobile (order-3 w-full) */}
          <div className="order-3 lg:order-2 w-full lg:w-auto lg:flex-1 lg:max-w-xl lg:mx-6 pb-2 lg:pb-0 bg-white relative" ref={searchRef}>
            <div className="max-w-3xl lg:max-w-none mx-auto w-full relative">
              <SearchInput
                      initialValue={searchTerm}
                      isSearching={isPendingFilter || isRemoteSearching}
                      onChange={(val) => {
                        startFilterTransition(() => {
                          setFilters((prev) => {
                            const newFilters = { ...prev, termo_busca: val };
                          if (val.trim() !== "") {
                            newFilters.promocao_id = null;
                            newFilters.cupom_id = null;
                            newFilters.departamento = "Todos";
                            newFilters.categoria = "Todos";

                            const url = new URL(window.location.href);
                            let urlChanged = false;
                            if (url.searchParams.has("promo_id")) {
                              url.searchParams.delete("promo_id");
                              urlChanged = true;
                            }
                            if (url.searchParams.has("cupom_id")) {
                              url.searchParams.delete("cupom_id");
                              urlChanged = true;
                            }
                            if (url.searchParams.has("dept_id")) {
                              url.searchParams.delete("dept_id");
                              urlChanged = true;
                            }
                            if (url.searchParams.has("category_id")) {
                              url.searchParams.delete("category_id");
                              urlChanged = true;
                            }
                            if (urlChanged) {
                              window.history.replaceState({}, "", url.toString());
                              notifySeoUrlChange();
                            }
                          }
                          return newFilters;
                        });
                      });
                      setShowSuggestions(true);
                    }}
                    onFocus={() => setShowSuggestions(true)}
                    onSubmit={() => setShowSuggestions(false)}
                  />

                  {showSuggestions && intelligentSuggestions.length > 0 && (
                    <div className="absolute top-full left-0 right-0 mt-4 bg-white rounded-[2.5rem] shadow-2xl border border-gray-100 overflow-hidden z-[50] animate-in slide-in-from-top-2 duration-300 max-w-[100vw]">
                      <div className="p-5 bg-gray-50/80 border-b flex items-center justify-between">
                        <span className="text-[10px] font-black text-emerald-600 uppercase tracking-widest flex items-center gap-2">
                          <Sparkles size={14} /> Busca Inteligente
                        </span>
                        <button
                          onClick={() => setShowSuggestions(false)}
                          className="text-[10px] font-black text-gray-400 hover:text-red-500 uppercase tracking-widest px-3 py-1 bg-white rounded-full border border-gray-100"
                        >
                          Fechar
                        </button>
                      </div>
                      <div className="max-h-[450px] overflow-y-auto scrollbar-thin">
                        {intelligentSuggestions.map((p) => {
                          const activePromo = activePromotions.find((promo) => isProductInRule(promo, p));

                          return (
                            <div
                              key={p.id}
                              onClick={() => {
                                onProductClick(p);
                                setShowSuggestions(false);
                              }}
                              className="p-3 md:p-5 hover:bg-gray-50 cursor-pointer flex items-center gap-3 md:gap-5 transition-colors group border-b border-gray-50 last:border-none"
                            >
                              <div className="w-12 h-12 md:w-14 md:h-14 rounded-xl md:rounded-2xl bg-gray-100 overflow-hidden flex-shrink-0 flex items-center justify-center border border-gray-200">
                                {fixImageUrl(p.image, 100) ? (
                                  <img
                                    src={fixImageUrl(p.image, 100)!}
                                    loading="lazy"
                                    decoding="async"
                                    className="w-full h-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <Package
                                    className="text-gray-300"
                                    size={20}
                                  />
                                )}
                              </div>

                              <div className="flex-1 min-w-0">
                                <p className="font-black text-gray-900 text-sm md:text-base leading-tight line-clamp-2 transition-colors flex items-center gap-1 md:gap-2">
                                  {p.isFeatured && (
                                    <Star
                                      size={10}
                                      fill="#fbbf24"
                                      className="text-yellow-400 shrink-0"
                                    />
                                  )}
                                  <span>
                                    <HighlightText
                                      text={p.name}
                                      query={debouncedSearchTerm}
                                    />
                                  </span>
                                </p>
                                <div className="flex flex-wrap items-center gap-1 md:gap-3 mt-1">
                                  <span className="text-[9px] md:text-[10px] font-black text-gray-400 uppercase tracking-widest truncate max-w-[120px] md:max-w-none">
                                    {p.category}
                                  </span>
                                  {activePromo && (
                                    <span className="bg-red-50 text-red-600 px-1.5 py-0.5 rounded-lg text-[8px] font-black uppercase tracking-widest flex items-center gap-1 shadow-sm">
                                      <Tag size={8} strokeWidth={4} />{" "}
                                      {activePromo.name}
                                    </span>
                                  )}
                                  {p.manufacturer && (
                                    <span className="text-[9px] md:text-[10px] font-black text-emerald-600 truncate max-w-[120px] md:max-w-none hidden sm:inline">
                                      {p.manufacturer}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="text-right flex flex-col items-end shrink-0">
                                {(() => {
                                  const volumePromo = getProductVolumePromotionInfo(p, promotions);
                                  let unitPrice = p.price;
                                  let hasDirectDiscount = false;
                                  let directOriginalPrice = p.originalPrice ?? p.price;

                                  if (p.promotionalPrice && p.promotionalPrice > 0 && p.promotionalPrice < p.price) {
                                    unitPrice = p.promotionalPrice;
                                    directOriginalPrice = p.price;
                                    hasDirectDiscount = true;
                                  } else if (p.originalPrice && p.originalPrice > p.price) {
                                    unitPrice = p.price;
                                    directOriginalPrice = p.originalPrice;
                                    hasDirectDiscount = true;
                                  }

                                  if (
                                    activePromo &&
                                    activePromo.type === "LIGHTNING_OFFER" &&
                                    activePromo.lightningDiscountPercentage &&
                                    activePromo.lightningDiscountPercentage > 0
                                  ) {
                                    const discounted = Number(
                                      (p.price * (1 - activePromo.lightningDiscountPercentage / 100)).toFixed(2)
                                    );
                                    if (discounted < unitPrice) {
                                      directOriginalPrice = p.price;
                                      unitPrice = discounted;
                                      hasDirectDiscount = true;
                                    }
                                  }

                                  return (
                                    <div className="flex flex-col items-end">
                                      {hasDirectDiscount && directOriginalPrice > unitPrice && (
                                        <span className="text-[10px] text-gray-400 line-through font-bold">
                                          De: R$ {directOriginalPrice.toFixed(2)}
                                        </span>
                                      )}
                                      <div className="flex items-center gap-2 md:gap-4">
                                        <p
                                          className={`font-black text-sm md:text-base whitespace-nowrap ${hasDirectDiscount ? "text-red-600" : "text-emerald-600"}`}
                                        >
                                          {hasDirectDiscount ? "Por: " : ""}R$ {unitPrice.toFixed(2)}
                                        </p>
                                        <div className="hidden md:flex w-8 h-8 rounded-full bg-gray-100 items-center justify-center text-gray-400 group-hover:bg-emerald-600 group-hover:text-white transition-all">
                                          <ChevronRight size={18} />
                                        </div>
                                      </div>
                                      {volumePromo && (
                                        <span className="text-[9px] text-amber-800 font-extrabold whitespace-nowrap">
                                          {volumePromo.auxText}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
            </div>
          </div>
        </div>

        {/* Nível 3 (Faixa de Oferta Relâmpago / Alerta Promocional) */}
        {selectedPromotion && !activeCouponFilter ? (
          <div className="bg-gradient-to-r from-amber-500 to-red-600 text-white px-4 lg:px-6 py-1.5 text-xs font-medium shadow-inner">
            <div className="max-w-7xl mx-auto w-full flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 truncate">
                <span className="truncate">
                  {selectedPromotion.type === "LIGHTNING_OFFER" ? (
                    selectedPromotion.lightningDiscountPercentage ? (
                      `⚡ Oferta Relâmpago: ${selectedPromotion.lightningDiscountPercentage}% OFF`
                    ) : (
                      `⚡ ${selectedPromotion.name}`
                    )
                  ) : selectedPromotion.type === "VARIABLE_COMBO" ? (
                    `🏷️ Combo: Leve por R$ ${Number(
                      selectedPromotion.comboPrice ?? selectedPromotion.payY ?? 0,
                    )
                      .toFixed(2)
                      .replace(".", ",")}`
                  ) : selectedPromotion.type === "BUY_X_PAY_Y" ? (
                    `🔥 Leve ${selectedPromotion.buyX} Pague ${selectedPromotion.payY}`
                  ) : (
                    `🏷️ ${selectedPromotion.name}`
                  )}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {selectedPromotion.type === "LIGHTNING_OFFER" && lightningTimeRemaining && (
                  <span className="flex items-center gap-1 font-mono font-bold bg-black/20 px-2 py-0.5 rounded-full text-[11px]">
                    <Timer size={11} className="animate-pulse" />
                    {lightningTimeRemaining}
                  </span>
                )}
                <button
                  onClick={() => selectPromotion(null)}
                  disabled={isPendingFilter}
                  className="px-2 py-0.5 bg-white/20 hover:bg-white/30 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 active:scale-95 disabled:opacity-50"
                  title="Ver todos os produtos"
                >
                  <span>Ver Todos</span>
                  <X size={12} />
                </button>
              </div>
            </div>
          </div>
        ) : activeCouponFilter ? (
          <div className="bg-gradient-to-r from-blue-600 to-indigo-600 text-white px-4 lg:px-6 py-1.5 text-xs font-medium shadow-inner">
            <div className="max-w-7xl mx-auto w-full flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 truncate">
                <Tag size={13} className="shrink-0" />
                <span className="truncate">
                  Cupom: <strong className="underline">{activeCouponFilter.code}</strong>
                  {activeCouponFilter.discountType === "PERCENTAGE"
                    ? ` (${activeCouponFilter.discountValue}% OFF)`
                    : activeCouponFilter.discountValue
                      ? ` (R$ ${activeCouponFilter.discountValue.toFixed(2)} OFF)`
                      : ""}
                </span>
              </div>

              <button
                onClick={() => resetFilters()}
                className="px-2 py-0.5 bg-white/20 hover:bg-white/30 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 shrink-0 active:scale-95"
                title="Remover filtro de cupom"
              >
                <span>Ver Todos</span>
                <X size={12} />
              </button>
            </div>
          </div>
        ) : activeLightningOffer ? (
          <div
            onClick={() => selectPromotion(activeLightningOffer.id)}
            className="bg-gradient-to-r from-amber-500 to-red-600 text-white px-4 lg:px-6 py-1.5 text-xs font-medium shadow-inner cursor-pointer hover:brightness-105 transition-all"
          >
            <div className="max-w-7xl mx-auto w-full flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 truncate">
                <span className="truncate font-semibold">
                  ⚡ Oferta Relâmpago:{" "}
                  {activeLightningOffer.lightningDiscountPercentage
                    ? `${activeLightningOffer.lightningDiscountPercentage}% OFF`
                    : activeLightningOffer.name}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {lightningTimeRemaining && (
                  <span className="flex items-center gap-1 font-mono font-bold bg-black/20 px-2 py-0.5 rounded-full text-[11px]">
                    <Timer size={11} className="animate-pulse" />
                    {lightningTimeRemaining}
                  </span>
                )}
                <span className="px-2 py-0.5 bg-white/20 hover:bg-white/30 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1">
                  Ver Ofertas <ChevronRight size={12} />
                </span>
              </div>
            </div>
          </div>
        ) : ((topBannerCoupons && topBannerCoupons.length > 0) ||
            (activePromotions && activePromotions.length > 0)) ? (
          <CouponBanner
            coupons={topBannerCoupons || []}
            promotions={activePromotions || []}
            backgroundColor={tenant.couponBannerColor}
            compact={true}
            onFilterByCoupon={(coupon) => {
              selectCoupon(coupon);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            onFilterByPromotion={(promo) => {
              selectPromotion(promo.id);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        ) : null}
      </header>

      {repeatOrderBanner && (
        <div className="w-full max-w-[1600px] lg:max-w-7xl mx-auto px-4 md:px-8 lg:px-6 mt-4">
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <CheckCircle2 size={20} className="text-emerald-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-black text-emerald-950">
                  {repeatOrderBanner.addedCount > 0
                    ? "Seu pedido anterior já está pronto no carrinho com os preços atualizados!"
                    : "Os itens do seu pedido anterior estão indisponíveis no estoque hoje."}
                </p>
                {repeatOrderBanner.unavailableItems.length > 0 && (
                  <p className="text-xs text-amber-800 mt-1">
                    Sem estoque hoje:{" "}
                    <span className="font-bold">
                      {repeatOrderBanner.unavailableItems.join(", ")}
                    </span>
                    .
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {repeatOrderBanner.addedCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenCart}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap transition-colors"
                >
                  Finalizar Entrega
                </button>
              )}
              {onDismissRepeatBanner && (
                <button
                  type="button"
                  onClick={onDismissRepeatBanner}
                  className="p-2 rounded-lg text-emerald-700 hover:bg-emerald-100 transition-colors"
                  aria-label="Fechar aviso"
                >
                  <X size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <section className="w-full max-w-[1600px] lg:max-w-7xl mx-auto px-4 md:px-8 lg:px-6 mt-6 md:mt-8 lg:mt-4 [content-visibility:auto] [contain-intrinsic-size:220px]">
        <div
          className="relative overflow-hidden rounded-[2rem] md:rounded-[3rem] lg:rounded-2xl p-8 md:p-12 lg:px-10 lg:py-6 lg:min-h-[190px] lg:max-h-[225px] text-center text-white shadow-xl flex flex-col items-center justify-center gap-4 md:gap-6 lg:gap-2.5 animate-in zoom-in-95 duration-700"
          style={{
            background: `linear-gradient(135deg, #1a0505 0%, ${tenant.primaryColor} 100%)`,
          }}
        >
          <div className="bg-white/10 backdrop-blur-xl border border-white/20 px-6 lg:px-4 py-2 lg:py-1 rounded-full flex items-center gap-2 mb-1 lg:mb-0 shadow-md">
            <Sparkles size={16} className="text-yellow-400 animate-pulse" />
            <span className="text-[10px] font-black uppercase tracking-[0.2em]">
              OFERTAS DO MÊS
            </span>
          </div>
          {selectedProduct ? (
            <h2 className="text-3xl md:text-5xl lg:text-4xl xl:text-[2.6rem] font-black tracking-tighter leading-[0.9] lg:leading-tight max-w-3xl mx-auto w-full drop-shadow-2xl">
              {tenant.bannerTitle || tenant.name}
            </h2>
          ) : (
            <h1 className="text-3xl md:text-5xl lg:text-4xl xl:text-[2.6rem] font-black tracking-tighter leading-[0.9] lg:leading-tight max-w-3xl mx-auto w-full drop-shadow-2xl">
              {tenant.bannerTitle || tenant.name}
            </h1>
          )}
          {tenant.bannerSubtitle && (
            <p className="text-white/75 font-bold text-sm md:text-lg lg:text-sm xl:text-base max-w-2xl mx-auto w-full leading-relaxed uppercase tracking-widest mt-0">
              {tenant.bannerSubtitle}
            </p>
          )}

          <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-white/5 rounded-full -mr-[250px] -mt-[250px] blur-[100px]"></div>
          <div className="absolute bottom-0 left-0 w-[400px] h-[400px] bg-black/40 rounded-full -ml-[200px] -mb-[200px] blur-[80px]"></div>
        </div>
      </section>

      <section className="bg-white py-6 lg:py-3.5 mt-6 lg:mt-3 border-b relative shadow-sm z-10 w-full [content-visibility:auto] [contain-intrinsic-size:150px]">
        <ScrollableRow
          wrapperClassName="w-full max-w-[1600px] lg:max-w-7xl mx-auto lg:px-6"
          innerClassName="flex gap-4 sm:gap-5 md:gap-6 lg:gap-4 justify-start px-4 md:px-8 lg:px-1 pb-4 lg:pb-1"
        >
          {activePromotions
            ?.filter((p) => p.highlightInCategoriesBar)
            .map((promo, index) => {
              const Icon = getPromoIcon(promo.highlightIcon);
              const colorMap: any = {
                orange: "bg-orange-500 shadow-orange-500/30",
                red: "bg-red-500 shadow-red-500/30",
                purple: "bg-purple-500 shadow-purple-500/30",
                emerald: "bg-emerald-500 shadow-emerald-500/30",
                blue: "bg-blue-500 shadow-blue-500/30",
              };
              const bgClass =
                colorMap[promo.highlightColor || "orange"] ||
                colorMap["orange"];
              const isSelected = selectedPromotion?.id === promo.id;
              const isPendingThis = isPendingFilter && (pendingPromoId === promo.id || (pendingPromoId === "clear" && isSelected));

              return (
                <button
                  key={`promo-${promo.id}`}
                  id={index === 0 ? "promo-category-target" : undefined}
                  onClick={() => {
                    if (isSelected) {
                      selectPromotion(null);
                    } else {
                      selectPromotion(promo.id);
                    }
                  }}
                  className={`relative flex flex-col items-center gap-2.5 lg:gap-2 group min-w-[104px] max-w-[132px] lg:min-w-[114px] lg:max-w-[144px] shrink-0 transition-all snap-start cursor-pointer`}
                >
                  <div
                    className={`w-16 h-16 lg:w-14 lg:h-14 shrink-0 rounded-[1.5rem] lg:rounded-2xl flex items-center justify-center transition-all duration-300 relative ${isSelected ? "text-white shadow-[0_15px_30px_-5px_rgba(0,0,0,0.1)] scale-110 " + bgClass : "bg-gray-50 text-gray-400 hover:bg-gray-100"}`}
                  >
                    <div
                      className={`absolute inset-0 rounded-[1.5rem] lg:rounded-2xl opacity-20 bg-gradient-to-tr from-transparent to-white/50 ${isSelected ? "hidden" : "block"}`}
                    />
                    <div
                      className={
                        isSelected
                          ? ""
                          : bgClass.split(" ")[0].replace("bg-", "text-")
                      }
                    >
                      {isPendingThis ? (
                        <div className="w-6 h-6 border-2 border-current border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Icon
                          size={28}
                          className={
                            isSelected
                              ? ""
                              : "opacity-80 group-hover:scale-110 transition-transform"
                          }
                        />
                      )}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] lg:text-[11px] font-black uppercase tracking-tight lg:tracking-normal text-center leading-tight transition-colors w-full break-normal hyphens-none line-clamp-2 px-0.5 ${isSelected ? bgClass.split(" ")[0].replace("bg-", "text-") : "text-gray-500 group-hover:text-gray-700"}`}
                    title={promo.name}
                  >
                    {promo.name}
                  </span>
                </button>
              );
            })}
          {departments.map((dept, index) => {
            const isDeptSelected = selectedDepartment === dept;
            const isPromoCard = deptsWithPromos.has(dept);
            const isFirstPromo =
              isPromoCard &&
              index === 1 &&
              !activePromotions?.some((p) => p.highlightInCategoriesBar);
            return (
              <button
                key={dept}
                id={isFirstPromo ? "promo-category-target" : undefined}
                onClick={() => selectDepartment(dept)}
                className={`relative flex flex-col items-center gap-2.5 lg:gap-2 group min-w-[104px] max-w-[132px] lg:min-w-[114px] lg:max-w-[144px] shrink-0 transition-all snap-start cursor-pointer ${index === 0 ? "ml-1 lg:ml-0" : ""} ${index === departments.length - 1 ? "mr-4 lg:mr-0" : ""}`}
              >
                <div
                  className={`w-16 h-16 lg:w-14 lg:h-14 shrink-0 rounded-[1.5rem] lg:rounded-2xl flex items-center justify-center transition-all duration-300 ${isDeptSelected ? "text-white shadow-[0_15px_30px_-5px_rgba(0,0,0,0.1)] scale-110" : "bg-gray-50 text-gray-400 hover:bg-gray-100 hover:text-gray-600"}`}
                  style={
                    isDeptSelected
                      ? { backgroundColor: tenant.primaryColor }
                      : {}
                  }
                >
                  {getDepartmentIcon(dept)}
                </div>
                <span
                  className={`text-[10px] lg:text-[11px] font-black uppercase tracking-tight lg:tracking-normal text-center leading-tight transition-colors w-full break-normal hyphens-none line-clamp-2 px-0.5 ${isDeptSelected ? "text-gray-900" : "text-gray-500 group-hover:text-gray-700"}`}
                  title={dept}
                >
                  {dept}
                </span>
              </button>
            );
          })}
        </ScrollableRow>

        {subCategories.length > 1 && (
          <ScrollableRow
            wrapperClassName="w-full max-w-[1600px] lg:max-w-7xl mx-auto px-4 md:px-8 lg:px-6 mt-2"
            innerClassName="flex gap-2 justify-start pb-2"
          >
            {subCategories.map((cat) => {
              const isCatSelected = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  onClick={() => selectCategory(cat)}
                  className={`snap-start whitespace-nowrap px-4 py-1.5 rounded-full text-xs font-bold transition-all border ${isCatSelected ? "text-white shadow-sm" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:border-gray-300"}`}
                  style={
                    isCatSelected
                      ? {
                          backgroundColor: tenant.primaryColor,
                          borderColor: tenant.primaryColor,
                        }
                      : {}
                  }
                >
                  {cat}
                </button>
              );
            })}
          </ScrollableRow>
        )}
      </section>

      <main
        ref={productsContainerRef}
        className="w-full max-w-[1600px] lg:max-w-7xl mx-auto px-4 md:px-8 lg:px-6 py-8 lg:py-5 scroll-mt-32 lg:scroll-mt-24"
      >
        {activeGlobalCoupon &&
          activeGlobalCoupon?.id !== activeCouponFilter?.id && (
            <div className="mb-8 animate-in slide-in-from-top duration-500">
              <div className="bg-emerald-50 border-2 border-emerald-100 rounded-[2rem] p-6 flex flex-col md:flex-row items-center justify-between gap-6 shadow-sm relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-100/50 rounded-full -mr-16 -mt-16 blur-2xl"></div>
                <div className="flex items-center gap-5 relative z-10">
                  <div className="w-16 h-16 bg-emerald-600 text-white rounded-2xl flex items-center justify-center shrink-0 shadow-lg shadow-emerald-200">
                    <Tag size={32} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="text-xl font-black text-gray-900 tracking-tight">
                        Cupom: {activeGlobalCoupon?.code}
                      </h3>
                      <span className="bg-emerald-600 text-white text-[10px] font-black px-2 py-0.5 rounded-full uppercase tracking-widest">
                        Ativo
                      </span>
                    </div>
                    <p className="text-gray-500 font-bold text-sm">
                      ✨ Ganhe desconto nas compras acima de{" "}
                      <span className="font-black text-emerald-700">
                        {new Intl.NumberFormat("pt-BR", {
                          style: "currency",
                          currency: "BRL",
                        }).format(activeGlobalCoupon?.minPurchaseValue || 0)}
                      </span>{" "}
                      no total do carrinho!
                    </p>
                  </div>
                </div>
                {activeGlobalCoupon?.couponScope !== "GLOBAL" && (
                  <div className="flex items-center gap-3 relative z-10 w-full md:w-auto">
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(
                          activeGlobalCoupon?.code || "",
                        );
                        toast.success("Cupom copiado!");
                      }}
                      className="flex-1 md:flex-none px-6 py-3 bg-emerald-600 text-white rounded-xl font-black text-xs hover:bg-emerald-700 transition-all flex items-center justify-center gap-2 shadow-md shadow-emerald-100 active:scale-95"
                    >
                      Copiar Código <Copy size={14} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

        {searchFallback && (
          <div className="mb-6 p-4 md:p-6 bg-blue-50 border border-blue-100 rounded-2xl flex items-start gap-4">
             <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center shrink-0 text-blue-500">
               <Info size={20} />
             </div>
             <div>
               <h4 className="text-blue-900 font-bold text-sm md:text-base">
                 Não encontramos '{searchFallback.originalName}' disponível no momento.
               </h4>
               <p className="text-blue-700 text-xs md:text-sm mt-1 font-medium">
                 Mas temos opções com a mesma fórmula ({searchFallback.principle}) {searchFallback.presentation ? `e apresentação (${searchFallback.presentation})` : ''} em estoque para você:
               </p>
             </div>
          </div>
        )}
        {!(debouncedSearchTerm.length > 0 && effectiveFilteredProducts.length > 0) && (
          <SmartBanner
            searchTerm={debouncedSearchTerm}
            selectedCategory={selectedCategory}
            onCategorySelect={(cat) => selectCategory(cat)}
            tenant={tenant}
            promotions={activePromotions}
            products={validStoreProducts}
            onSelectPromotion={(promoId) => selectPromotion(promoId)}
            isProductInRule={isProductInRule}
          />
        )}
        {(selectedCategory !== "Todos" || searchTerm || selectedPromotion) &&
          effectiveFilteredProducts.length > 0 && (
            <div className="flex items-center justify-between mb-6 animate-in fade-in slide-in-from-bottom-2">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-gray-100 text-gray-600 rounded-xl">
                  <Filter size={16} />
                </div>
                <div className="flex flex-col">
                  <h3 className="text-lg font-black text-gray-900 tracking-tight leading-none">
                    {selectedPromotion
                      ? searchTerm
                        ? `${selectedPromotion.name} - Busca: "${searchTerm}"`
                        : selectedPromotion.name
                      : searchTerm
                        ? `Busca: "${searchTerm}"`
                        : selectedCategory}
                  </h3>
                  <p className="text-gray-400 text-[10px] font-bold uppercase tracking-wide mt-0.5">
                    {effectiveFilteredProducts.length} produtos
                  </p>
                </div>
              </div>
              <button
                onClick={resetFilters}
                className="group flex items-center gap-2 px-4 py-2 bg-white border-2 border-gray-100 hover:border-red-100 hover:bg-red-50 text-gray-500 hover:text-red-500 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-sm active:scale-95"
              >
                <span>Ver Todos</span>
                <X
                  size={14}
                  className="group-hover:rotate-90 transition-transform"
                />
              </button>
            </div>
          )}

        {isLoading ? (
          <div className="py-32 text-center text-gray-500 font-black animate-pulse flex flex-col items-center justify-center gap-4">
            <div
              className="w-8 h-8 border-4 border-gray-200 border-t-brand rounded-full animate-spin"
              style={{ borderTopColor: tenant.primaryColor }}
            ></div>
            Carregando visualização...
          </div>
        ) : effectiveFilteredProducts.length === 0 && isRemoteSearching ? (
          <div className="py-24 text-center text-gray-500 font-bold flex flex-col items-center justify-center gap-3">
            <div
              className="w-7 h-7 border-4 border-gray-200 border-t-brand rounded-full animate-spin"
              style={{ borderTopColor: tenant.primaryColor }}
            />
            <span className="text-sm">Buscando produtos...</span>
          </div>
        ) : effectiveFilteredProducts.length === 0 ? (
          <div className="py-32 text-center space-y-6">
            <div className="w-24 h-24 bg-gray-100 rounded-full flex items-center justify-center mx-auto shadow-inner">
              <Package size={48} className="text-gray-300" />
            </div>
            <div className="space-y-2">
              <p className="text-gray-500 font-black text-xl">
                Nada encontrado...
              </p>
              <p className="text-gray-400 font-medium">
                Tente buscar por termos mais genéricos.
              </p>
            </div>
            <button
              onClick={resetFilters}
              className="bg-emerald-600 text-white px-8 py-3 rounded-full font-black uppercase tracking-widest text-xs shadow-xl active:scale-95 transition-all"
            >
              Limpar Tudo
            </button>
          </div>
        ) : (
          <>
            {isPendingFilter && (
              <div className="w-full flex items-center justify-center py-3 mb-4 bg-emerald-50/80 border border-emerald-100 rounded-2xl animate-in fade-in duration-200">
                <div className="flex items-center gap-2.5 text-emerald-800 font-bold text-xs">
                  <div className="w-4 h-4 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin" />
                  <span>Carregando produtos da promoção...</span>
                </div>
              </div>
            )}
            <div className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-5 md:gap-6 lg:gap-5 pb-5 md:pb-8 transition-opacity duration-200 ${isPendingFilter ? "opacity-60 pointer-events-none" : "opacity-100"}`}>
              {paginatedProducts.map((p, index) => (
                <ProductCard
                  key={p.id}
                  product={p}
                  tenant={tenant}
                  promotions={activePromotions}
                  cartItems={cartItems}
                  onProductClick={onProductClick}
                  isProductInRule={isProductInRule}
                  onAddToCart={handleCardAddToCart}
                  onNotify={handleCardNotify}
                  priority={index < 6}
                />
              ))}
            </div>

            {/* Sentinela de Infinite Scroll nativo com pré-carregamento invisível */}
            {effectiveFilteredProducts.length > visibleCount && (
              <div ref={sentinelRef} className="w-full h-10 flex items-center justify-center my-2 pointer-events-none opacity-0" aria-hidden="true" />
            )}

            {/* Controle de Paginação/Carregamento em Lotes por Demanda */}
            {effectiveFilteredProducts.length > visibleCount && (
              <div className="flex flex-col items-center justify-center mt-8 mb-6 gap-4 animate-in fade-in duration-300">
                <p className="text-sm font-semibold text-gray-500">
                  Exibindo <span className="font-extrabold text-gray-800">{Math.min(visibleCount, effectiveFilteredProducts.length)}</span> de <span className="font-extrabold text-gray-800">{effectiveFilteredProducts.length}</span> produtos
                </p>
                <div className="w-full max-w-xs bg-gray-100 h-1.5 rounded-full overflow-hidden">
                  <div 
                    className="bg-emerald-600 h-full rounded-full transition-all duration-500" 
                    style={{ width: `${(Math.min(visibleCount, effectiveFilteredProducts.length) / effectiveFilteredProducts.length) * 100}%` }}
                  />
                </div>
                <button
                  onClick={() => setVisibleCount((prev) => Math.min(effectiveFilteredProducts.length, prev + BATCH_PAGE_SIZE))}
                  className="px-8 py-3.5 bg-emerald-600 text-white hover:bg-emerald-700 active:scale-95 transition-all rounded-full font-black uppercase tracking-widest text-xs shadow-lg cursor-pointer flex items-center gap-2 border border-transparent"
                >
                  Carregar Mais Produtos
                </button>
              </div>
            )}
          </>
        )}

        {crossSellSuggestions.length > 0 && (
          <section className="mt-12 animate-in slide-in-from-left duration-500 pt-8 border-t border-gray-100 [content-visibility:auto] [contain-intrinsic-size:600px]">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-3">
                <div className="bg-orange-100 text-orange-600 p-2 rounded-xl shadow-inner">
                  <ShoppingBasket size={18} />
                </div>
                <h3 className="text-xl font-black text-gray-900 tracking-tight">
                  O que outros clientes estão levando
                </h3>
              </div>
              <span className="text-[11px] font-black uppercase text-gray-400 tracking-widest bg-gray-100 px-3 py-1 rounded-full">
                Ofertas do Balcão
              </span>
            </div>
            <ScrollableRow
              wrapperClassName="-mx-4"
              innerClassName="flex gap-5 pb-6 px-4"
            >
              {crossSellSuggestions.map((p) => (
                <ProductCard
                  key={p.id}
                  product={p}
                  tenant={tenant}
                  promotions={activePromotions}
                  cartItems={cartItems}
                  onProductClick={onProductClick}
                  isProductInRule={isProductInRule}
                  onAddToCart={handleCardAddToCart}
                  onNotify={handleCardNotify}
                  isCompact={true}
                />
              ))}
            </ScrollableRow>
          </section>
        )}
      </main>

      {/* Rodapé Regulatório da Farmácia (Compliance Anvisa RDC 44/2009 & LGPD) */}
      <StorefrontFooter tenant={liveTenant} />

      {/* Botão de Avaliação Discreto */}
      <button
        onClick={() => setIsReviewOpen(true)}
        className="fixed bottom-6 left-6 lg:bottom-3.5 lg:left-2.5 z-[100] p-3 lg:p-2 rounded-full bg-white text-gray-400 hover:text-emerald-600 lg:opacity-75 lg:hover:opacity-100 shadow-lg border border-gray-100 transition-all cursor-pointer"
        title="Avaliar o App"
      >
        <Smile className="w-6 h-6 lg:w-5 lg:h-5" />
      </button>

      {/* Modal de Avaliação */}
      {isReviewOpen && (
        <div className="fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white rounded-[2.5rem] p-8 w-full max-w-sm shadow-2xl animate-in zoom-in-95 relative overflow-hidden">
            <button
              onClick={() => setIsReviewOpen(false)}
              className="absolute top-4 right-4 p-2 bg-gray-50 rounded-full hover:text-red-500"
            >
              <X size={20} />
            </button>

            {reviewSuccess ? (
              <div className="text-center py-10">
                <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4 animate-bounce">
                  <Star fill="currentColor" size={32} />
                </div>
                <h3 className="text-xl font-black text-gray-900">Obrigado!</h3>
                <p className="text-gray-500 font-medium">
                  Sua avaliação foi enviada.
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="text-center">
                  <h3 className="text-xl font-black text-gray-900">
                    Avalie sua experiência
                  </h3>
                  <p className="text-gray-500 text-xs font-bold mt-1">
                    O que você achou do nosso app?
                  </p>
                </div>

                <div className="flex justify-center gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      onClick={() => setReviewRating(star)}
                      className={`transition-all hover:scale-110 ${reviewRating >= star ? "text-yellow-400" : "text-gray-200"}`}
                    >
                      <Star
                        size={36}
                        fill="currentColor"
                        strokeWidth={reviewRating >= star ? 0 : 2}
                      />
                    </button>
                  ))}
                </div>

                <div>
                  <textarea
                    className="w-full bg-gray-50 border-2 border-gray-100 rounded-2xl p-4 text-sm font-medium outline-none focus:border-emerald-500 resize-none h-24 text-gray-800"
                    placeholder="Deixe um comentário (opcional)..."
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                  />
                </div>

                <button
                  onClick={handleSubmitReview}
                  disabled={isReviewSubmitting}
                  className="w-full py-4 bg-emerald-600 text-white rounded-2xl font-black uppercase text-xs tracking-widest shadow-lg active:scale-95 disabled:opacity-70 transition-all flex items-center justify-center gap-2"
                >
                  {isReviewSubmitting ? (
                    "Enviando..."
                  ) : (
                    <>
                      <Send size={14} /> Enviar Avaliação
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Drawer */}
      {isDrawerOpen && (
        <div className="fixed inset-0 z-[200] flex">
          {/* Overlay */}
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity animate-in fade-in duration-300"
            onClick={() => setIsDrawerOpen(false)}
          />

          {/* Drawer Content */}
          <div className="relative w-[85%] max-w-sm h-full bg-[#fcfdfe] shadow-2xl flex flex-col animate-in slide-in-from-left duration-300">
            {/* Header */}
            <div className="p-6 border-b border-gray-100 flex items-center justify-between bg-white shrink-0">
              <div>
                <h2 className="text-xl font-black text-gray-900 tracking-tight">
                  Olá, Bem-vindo!
                </h2>
                <p className="text-[10px] font-black text-gray-400 mt-1 uppercase tracking-widest">
                  Navegar por Departamentos
                </p>
              </div>
              <button
                onClick={() => setIsDrawerOpen(false)}
                className="w-10 h-10 bg-gray-50 border border-gray-100 rounded-full flex items-center justify-center text-gray-500 hover:text-red-500 hover:bg-red-50 transition-all shadow-sm"
              >
                <X size={18} />
              </button>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-y-auto no-scrollbar p-6 space-y-3">
              {/* Opção Todos */}
              <button
                type="button"
                onClick={() => {
                  selectDepartment("Todos");
                  setIsDrawerOpen(false);
                }}
                className={`w-full px-5 py-3.5 rounded-2xl border text-left font-black text-xs uppercase tracking-wider transition-all flex items-center justify-between shadow-sm ${
                  filters.departamento === "Todos"
                    ? "bg-emerald-600 text-white border-emerald-600 shadow-emerald-600/20"
                    : "bg-white text-gray-800 border-gray-100 hover:border-gray-200 hover:bg-gray-50"
                }`}
              >
                <span>Todos os Departamentos</span>
                <ChevronRight size={16} className={filters.departamento === "Todos" ? "text-white" : "text-gray-400"} />
              </button>

              {departments
                .filter((d) => d !== "Todos")
                .map((dept) => {
                  const isExpanded = expandedDept === dept;
                  const cats = allCategoriesByDept.get(dept) || [];
                  return (
                    <div
                      key={dept}
                      className="rounded-2xl border border-gray-100 overflow-hidden bg-white shadow-sm transition-all group hover:border-gray-200"
                    >
                      <button
                        onClick={() =>
                          setExpandedDept(isExpanded ? null : dept)
                        }
                        className="w-full px-5 py-4 flex items-center justify-between bg-white transition-colors"
                      >
                        <span className="font-black text-gray-800 text-[13px] uppercase tracking-wide">
                          {dept}
                        </span>
                        <ChevronDown
                          size={18}
                          className={`text-gray-400 transition-transform duration-300 ${isExpanded ? "rotate-180" : ""}`}
                        />
                      </button>
                      {isExpanded && (
                        <div className="px-3 pb-4 space-y-1.5 animate-in slide-in-from-top-2 fade-in duration-200">
                          <button
                            onClick={() => {
                              selectDepartmentAndCategory(dept, "Todos");
                            }}
                            className="w-full text-left py-2.5 px-3 rounded-xl text-xs font-black text-white hover:opacity-90 transition-all flex items-center gap-2 mb-2 shadow-sm"
                            style={{ backgroundColor: tenant.primaryColor }}
                          >
                            Ver Tudo de {dept}{" "}
                            <ChevronRight
                              size={14}
                              className="ml-auto opacity-70"
                            />
                          </button>
                          {cats.map((cat) => (
                            <button
                              key={cat}
                              onClick={() => {
                                selectDepartmentAndCategory(dept, cat);
                              }}
                              className="w-full text-left py-2.5 px-3 rounded-xl text-[13px] font-bold text-gray-600 hover:bg-gray-50 hover:text-gray-900 transition-all border border-transparent hover:border-gray-100"
                            >
                              {cat}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      <button
        id="floating-cart-btn"
        onClick={onOpenCart}
        className={`fixed bottom-6 right-4 sm:right-6 lg:bottom-5 lg:right-5 z-[100] p-4 lg:p-3 rounded-full text-white shadow-[0_8px_30px_rgba(0,0,0,0.3)] hover:scale-110 active:scale-95 transition-all duration-300 flex items-center justify-center border-4 border-white/20 backdrop-blur-sm cursor-pointer ${cartCount === 0 ? "lg:hidden" : ""} ${cartBounce ? "scale-125" : ""}`}
        style={{
          background: `linear-gradient(135deg, ${tenant.primaryColor}, ${tenant.secondaryColor || tenant.primaryColor})`,
        }}
        aria-label="Abrir carrinho"
      >
        <ShoppingCart className="w-7 h-7 lg:w-5 lg:h-5" strokeWidth={2.5} />
        {cartCount > 0 && (
          <span
            className={`absolute -top-1 -right-1 bg-red-600 text-white w-6 h-6 lg:w-5 lg:h-5 rounded-full flex items-center justify-center text-[10px] font-black shadow-lg border-2 border-white animate-in zoom-in ${cartBounce ? "animate-bounce" : ""}`}
          >
            {cartCount}
          </span>
        )}
      </button>

      {showChatPushInvitePrompt && tenant?.id && (
        <PushOptInPrompt
          tenant={tenant}
          customerPhone={chatPushInviteParams.phone}
          customerName={chatPushInviteParams.name}
          onClose={handleCloseChatPushInvitePrompt}
          onSubscribed={() => {
            setIsPushSubscribed(true);
            setShowPushBanner(false);
          }}
        />
      )}

      {toastMessage && (
        <div className="fixed bottom-24 left-1/2 transform -translate-x-1/2 z-[110] bg-gray-900 text-white px-6 py-3 rounded-full shadow-2xl flex items-center gap-3 animate-in slide-in-from-bottom-5 fade-in duration-300">
          <div className="w-6 h-6 bg-emerald-500 rounded-full flex items-center justify-center">
            <CheckCircle2 size={14} className="text-white" />
          </div>
          <span className="font-bold text-sm">{toastMessage}</span>
        </div>
      )}
    </div>
  );
};

export const Storefront = React.memo(StorefrontComponent);

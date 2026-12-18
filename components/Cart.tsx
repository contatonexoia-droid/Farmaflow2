import React, { useState, useEffect, useRef, useMemo } from "react";
import { PrescriptionUpload } from "./PrescriptionUpload";
import {
  CartItem,
  Product,
  CustomerInfo,
  OrderCompletionReceipt,
  calculateItemTotal,
  calculateItemPromotionDetails,
  PharmacyConfig,
  isControlledProduct,
  PromotionRule,
  CouponRule,
  isPromotionActive,
  checkProductMatchesRule,
  getProductVolumePromotionInfo,
  VolumePromotionInfo,
} from "../types";
import { PushOptInPrompt } from "./PushOptInPrompt";
import {
  findComplementarySuggestions,
  hasValidDisplayImage,
  isImageUrlValid,
} from "../lib/productRecommendations";
import {
  Trash2,
  Plus,
  Minus,
  Send,
  MapPin,
  Loader2,
  ArrowLeft,
  Search as SearchIcon,
  Package,
  AlertTriangle,
  Tag,
  CheckCircle,
  Truck,
  Baby,
  ShieldAlert,
  Sparkles,
  PlusCircle,
  ArrowRight,
  Store,
  FileText,
  ChevronDown,
  Clock,
  Copy,
  ExternalLink,
  Check,
} from "lucide-react";
import { toast } from "react-hot-toast";
import {
  DEFAULT_PEC_LOYALTY_NAME,
  DEFAULT_PEC_LOYALTY_NOTICE,
  formatCpf,
  isValidCpf,
  sanitizeCpf,
} from "../utils/cpf";
import { calculateDeliveryFee } from "../utils/deliveryFee";

const GENERIC_PLACEHOLDER = "https://i.imgur.com/fLz8F3X.png";

const fixImageUrl = (url?: string, width: number = 200): string | null => {
  if (!url || url === "IGNORE" || url === "PENDENTE_CURADORIA") return null;
  if (url.startsWith("data:")) return url;
  if (url.includes("cdn-cosmos.bluesoft.com.br")) return url;

  // Se for uma URL de imagem relativa ou local, não passamos pelo proxy wsrv.nl para evitar falhas/timeouts
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return url;
  }

  return `https://wsrv.nl/?url=${encodeURIComponent(url)}&output=webp&q=80&w=${width}&we&default=${encodeURIComponent(GENERIC_PLACEHOLDER)}`;
};


const CROSS_SELL_RULES = [
  // 1. Gripes e Resfriados <-> Vitaminas e Imunidade
  {
    triggerKeywords: ["antigripal", "resfriado", "gripe", "tosse", "xarope", "descongestionante"],
    suggestedCategory: "Vitaminas e Imunidade",
    searchQuery: "vitamina",
    message: "Reforce sua imunidade: Aproveite e leve também nossa linha de Vitaminas!",
    cta: "Ver Vitaminas",
    icon: "PlusCircle",
    exclusionKeywords: ["vitamina", "imunidade", "ascorbico", "zinco"]
  },
  {
    triggerKeywords: ["vitamina", "imunidade", "ascorbico", "zinco", "suplemento", "imuno"],
    suggestedCategory: "Gripes e Resfriados",
    searchQuery: "gripe",
    message: "Prevenção é tudo: Que tal reforçar seu kit com antigripais e xaropes?",
    cta: "Ver Antigripais",
    icon: "ShieldAlert",
    exclusionKeywords: ["antigripal", "gripe", "resfriado", "xarope", "descongestionante"]
  },
  
  // 2. Linha Infantil / Bebês <-> Higiene e Acessórios
  {
    triggerKeywords: ["fralda", "infantil", "bebê", "bebe", "mamãe", "chupeta", "mamadeira", "pampers", "huggies", "babysec"],
    suggestedCategory: "Higiene Infantil",
    searchQuery: "assadura",
    message: "Vai levar itens para o bebê? Não esqueça a pomada para assadura e os lencinhos!",
    cta: "Ver Higiene Infantil",
    icon: "Baby",
    exclusionKeywords: ["assadura", "lenço", "pomada", "toalhinha"]
  },
  {
    triggerKeywords: ["assadura", "lenço umedecido", "lenco umedecido", "pomada infantil", "toalhinha", "babymed", "hipoglos", "dexpantenol", "bepantol", "nstatina"],
    suggestedCategory: "Fraldas",
    searchQuery: "fralda",
    message: "Estoque garantido: Aproveite para levar mais fraldas para o bebê!",
    cta: "Ver Fraldas",
    icon: "Baby",
    exclusionKeywords: ["fralda", "pampers", "huggies", "babysec"]
  },

  // 3. Dores e Inflamações <-> Protetores Gástricos
  {
    triggerKeywords: ["anti-inflamatório", "antiinflamatorio", "dor", "analgésico", "analgesico", "ibuprofeno", "dipirona", "paracetamol"],
    suggestedCategory: "Estômago e Digestão",
    searchQuery: "estomago",
    message: "Evite irritações: O uso de anti-inflamatórios pode irritar o estômago. Que tal um protetor gástrico?",
    cta: "Ver Digestivos",
    icon: "ShieldAlert",
    exclusionKeywords: ["estômago", "estomago", "digestão", "azia", "omeprazol", "pantoprazol", "gastrico", "gástrico"]
  },
  {
    triggerKeywords: ["estômago", "estomago", "digestão", "azia", "omeprazol", "pantoprazol", "gastrico", "gástrico"],
    suggestedCategory: "Analgésicos e Anti-inflamatórios",
    searchQuery: "dor",
    message: "Farmacinha completa: Aproveite para abastecer seu kit com analgésicos e anti-inflamatórios.",
    cta: "Ver Analgésicos",
    icon: "ShieldAlert",
    exclusionKeywords: ["anti-inflamatório", "antiinflamatorio", "dor", "analgésico", "analgesico", "ibuprofeno", "dipirona", "paracetamol"]
  },

  // 4. Cuidados com a Pele / Dermocosméticos <-> Protetor Solar / Hidratantes
  {
    triggerKeywords: ["sabonete facial", "limpeza de pele", "acne", "esfoliante", "skincare", "dermocosmetico"],
    suggestedCategory: "Protetor Solar",
    searchQuery: "protetor solar",
    message: "Não esqueça o básico: Complete seu skincare com um bom Protetor Solar!",
    cta: "Ver Protetores Solares",
    icon: "Sparkles",
    exclusionKeywords: ["protetor solar", "fps", "sun", "bloqueador"]
  },
  {
    triggerKeywords: ["protetor solar", "fps", "sun", "bloqueador", "hidratante corporal", "loção"],
    suggestedCategory: "Dermocosméticos",
    searchQuery: "facial",
    message: "Cuidado completo: Adicione sabonetes faciais e dermocosméticos à sua rotina.",
    cta: "Ver Dermocosméticos",
    icon: "Sparkles",
    exclusionKeywords: ["sabonete facial", "limpeza", "acne", "esfoliante", "skincare", "dermocosmetico"]
  },

  // 5. Saúde Bucal <-> Enxaguantes / Fio Dental / Clareadores
  {
    triggerKeywords: ["creme dental", "pasta de dente", "escova dental", "escova de dente"],
    suggestedCategory: "Enxaguantes e Fio Dental",
    searchQuery: "fio dental",
    message: "Higiene bucal completa: Que tal adicionar fio dental ou um enxaguante bucal?",
    cta: "Ver Saúde Bucal",
    icon: "PlusCircle",
    exclusionKeywords: ["fio dental", "enxaguante", "listerine", "cepacol", "antisséptico"]
  },
  {
    triggerKeywords: ["fio dental", "enxaguante", "listerine", "cepacol", "antisséptico bucal"],
    suggestedCategory: "Cremes e Escovas",
    searchQuery: "creme dental",
    message: "Troque sua escova: Aproveite e renove suas escovas e cremes dentais!",
    cta: "Ver Escovas",
    icon: "PlusCircle",
    exclusionKeywords: ["creme dental", "pasta", "escova"]
  },

  // 6. Aparelhos de Medição e Saúde <-> Suplementos / Vitaminas / Descartáveis
  {
    triggerKeywords: ["glicosímetro", "glicosimetro", "medidor de pressão", "aparelho de pressao", "tira reagente", "lanceta"],
    suggestedCategory: "Descartáveis e Suplementos",
    searchQuery: "suplemento",
    message: "Monitoramento em dia: Leve também suas vitaminas e materiais descartáveis.",
    cta: "Ver Suplementos",
    icon: "ShieldAlert",
    exclusionKeywords: ["vitamina", "suplemento", "algodão", "álcool", "seringa"]
  },
  
  // 7. Cabelos / Shampoos <-> Tratamentos capilares / Condicionadores
  {
    triggerKeywords: ["shampoo", "xampu", "lavagem"],
    suggestedCategory: "Tratamentos Capilares",
    searchQuery: "condicionador",
    message: "Cabelos perfeitos: Leve o condicionador ou uma máscara de tratamento capilar!",
    cta: "Ver Tratamentos",
    icon: "Sparkles",
    exclusionKeywords: ["condicionador", "máscara", "mascara", "creme de pentear", "tratamento"]
  },
  {
    triggerKeywords: ["condicionador", "máscara capilar", "mascara capilar", "creme de pentear", "reparador"],
    suggestedCategory: "Shampoos",
    searchQuery: "shampoo",
    message: "Faltou o Shampoo? Complete sua linha de cuidados para o cabelo.",
    cta: "Ver Shampoos",
    icon: "Sparkles",
    exclusionKeywords: ["shampoo", "xampu"]
  }
];

function getCrossSellRecommendation(cartItems: any[]) {
  if (!cartItems || cartItems.length === 0) return null;
  
  const normalize = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  
  const cartTexts = cartItems.map(item => normalize(
    (item.name || "") + " " +
    (item.category || "") + " " +
    (item.description || "") + " " +
    (item.indication || "") + " " +
    (item.substance || "") + " " +
    (item.internalCode || "")
  ));
  
  for (const rule of CROSS_SELL_RULES) {
    const isTriggered = rule.triggerKeywords.some(kw => cartTexts.some(text => text.includes(normalize(kw))));
    
    if (isTriggered) {
      const hasSuggested = rule.exclusionKeywords.some(kw => cartTexts.some(text => text.includes(normalize(kw))));
      if (!hasSuggested) {
         return rule;
      }
    }
  }
  
  // Smart fallback recommendation if items exist but no rule matched
  return {
    suggestedCategory: "Farmacinha e Ofertas",
    searchQuery: "farmacinha",
    message: "Aproveite a sua compra: Que tal conferir nossas ofertas e itens essenciais para sua farmacinha?",
    cta: "Ver Ofertas",
    icon: "Sparkles",
    exclusionKeywords: []
  };
}

interface CartProps {
  items: CartItem[];
  tenant?: PharmacyConfig;
  promotions?: PromotionRule[];
  coupons?: CouponRule[];
  matrizProducts?: any[];
  catalogProducts?: Product[];
  onAddToCart?: (product: Product) => void;
  updateQuantity: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
  onComplete: (
    customer: CustomerInfo,
    total: number,
    appliedCoupon?: CouponRule,
    couponDiscount?: number,
    calculatedDeliveryFee?: number,
    deliveryMode?: "delivery" | "pickup",
    uploadedPrescriptionUrl?: string | null,
  ) => Promise<OrderCompletionReceipt | void> | OrderCompletionReceipt | void;
  onBackToStore: () => void;
  repeatOrderBanner?: {
    addedCount: number;
    unavailableItems: string[];
  } | null;
  onDismissRepeatBanner?: () => void;
  showOrderCompletePushPrompt?: boolean;
  onCloseOrderCompletePushPrompt?: (dismissedByUser?: boolean) => void;
}

export const Cart: React.FC<CartProps> = ({
  items,
  tenant,
  promotions = [],
  coupons = [],
  matrizProducts = [],
  catalogProducts = [],
  onAddToCart,
  updateQuantity,
  onRemove,
  onComplete,
  onBackToStore,
  repeatOrderBanner = null,
  onDismissRepeatBanner,
  showOrderCompletePushPrompt = false,
  onCloseOrderCompletePushPrompt,
}) => {
  const [gateways, setGateways] = useState<any[]>([]);
  const [completedOrderReceipt, setCompletedOrderReceipt] = useState<OrderCompletionReceipt | null>(null);
  const [hasClickedWhatsapp, setHasClickedWhatsapp] = useState(false);
  const [copiedOrderMessage, setCopiedOrderMessage] = useState(false);
  const [brokenSuggestionImgIds, setBrokenSuggestionImgIds] = useState<Record<string, boolean>>({});

  const cartSessionSaltRef = useRef<string>(
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
  );
  const sortedCartIdsKey = useMemo(
    () =>
      items
        .map((i) => i.id)
        .sort()
        .join(","),
    [items],
  );
  const cartHybridSuggestions = useMemo(() => {
    const pool =
      catalogProducts && catalogProducts.length > 0
        ? catalogProducts
        : (matrizProducts as Product[]);
    if (!pool || pool.length === 0 || items.length === 0) return [];
    return findComplementarySuggestions(items, pool, {
      limit: 8,
      shuffleSeed: `${cartSessionSaltRef.current}:${sortedCartIdsKey}`,
      preferBlock1Count: 4,
    });
  }, [items, catalogProducts, matrizProducts, sortedCartIdsKey]);

  useEffect(() => {
    if (items.length > 0 && completedOrderReceipt) {
      setCompletedOrderReceipt(null);
      setHasClickedWhatsapp(false);
      setCopiedOrderMessage(false);
    }
  }, [items.length, completedOrderReceipt]);

  useEffect(() => {
    window.scrollTo(0, 0);

    // Dynamically inject Mercado Pago SDK script in the document head
    const existingScript = document.querySelector(
      'script[src="https://sdk.mercadopago.com/js/v2"]',
    );
    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://sdk.mercadopago.com/js/v2";
      script.async = true;
      document.head.appendChild(script);
    }
  }, []);

  useEffect(() => {
    if (!tenant?.id) return;
    const fetchGatewaysConfig = async () => {
      try {
        const response = await fetch(`/api/v1/store/${tenant.id}/init`);
        if (response.ok) {
          const json = await response.json();
          if (json.paymentGateways) {
            setGateways(json.paymentGateways);
          }
        }
      } catch (err) {
        console.error("Erro ao carregar gateways da loja:", err);
      }
    };
    fetchGatewaysConfig();
  }, [tenant?.id]);

  const [copiedPixKey, setCopiedPixKey] = useState(false);

  const storePixKey = useMemo(() => {
    const tAny = tenant as any;
    const direct = String(
      tAny?.pixKey ||
        tAny?.pix_key ||
        tAny?.smartBanners?._pix?.key ||
        tAny?.smart_banners?._pix?.key ||
        ""
    ).trim();
    if (direct) return direct;
    const gw = (gateways || []).find(
      (g: any) => g?.credentials?.pixKey || g?.credentials?.pix_key || g?.pixKey
    );
    return String(gw?.credentials?.pixKey || gw?.credentials?.pix_key || gw?.pixKey || "").trim();
  }, [tenant, gateways]);

  const [customer, setCustomer] = useState<CustomerInfo>({
    name: "",
    phone: "",
    address: "",
    addressNumber: "",
    neighborhood: "",
    city: "",
    cep: "",
    paymentMethod: "Pix",
    pixPaymentMode: "pix_paid",
  });

  type MaskedFieldKey = "name" | "cep" | "address" | "addressNumber" | "complement";
  const [maskedFields, setMaskedFields] = useState<Record<MaskedFieldKey, boolean>>({
    name: false,
    cep: false,
    address: false,
    addressNumber: false,
    complement: false,
  });
  const [maskedSnapshot, setMaskedSnapshot] = useState<Partial<Record<MaskedFieldKey, string>>>({});
  const [recognizedPhone, setRecognizedPhone] = useState<string>("");
  const [recognizedFromAddressLookup, setRecognizedFromAddressLookup] = useState(false);
  const justClearedMaskedRef = useRef<MaskedFieldKey | null>(null);
  const [isFetchingCrm, setIsFetchingCrm] = useState(false);
  const [dataRecovered, setDataRecovered] = useState(false);

  const hasAnyMaskedField =
    maskedFields.name ||
    maskedFields.cep ||
    maskedFields.address ||
    maskedFields.addressNumber ||
    maskedFields.complement;

  const hasAnyMaskedAddressField =
    maskedFields.cep ||
    maskedFields.address ||
    maskedFields.addressNumber ||
    maskedFields.complement;

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFetchingCep, setIsFetchingCep] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errors, setErrors] = useState<Record<string, boolean>>({});

  // Clube Fidelidade / PEC (renderizado somente quando tenant.pecLoyaltyEnabled === true)
  const isPecLoyaltyEnabled = tenant?.pecLoyaltyEnabled === true;
  const pecLoyaltyName =
    String(tenant?.pecLoyaltyName || "").trim() || DEFAULT_PEC_LOYALTY_NAME;
  const pecLoyaltyNotice =
    String(tenant?.pecLoyaltyNotice || "").trim() || DEFAULT_PEC_LOYALTY_NOTICE;

  const [pecLoyaltyRequested, setPecLoyaltyRequested] = useState(false);
  const [pecCpf, setPecCpf] = useState("");
  const [pecCpfError, setPecCpfError] = useState("");

  // LGPD: Nunca ler nem memorizar CPF no navegador; limpar silenciosamente qualquer resíduo antigo
  useEffect(() => {
    setPecLoyaltyRequested(false);
    setPecCpf("");
    setPecCpfError("");

    const purgeStorage = (storage: Storage | undefined) => {
      if (!storage) return;
      try {
        if (tenant?.id) {
          storage.removeItem(`ff_pec_cpf_${tenant.id}`);
        }
        const keysToRemove: string[] = [];
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i);
          if (!k) continue;
          const lower = k.toLowerCase();
          if (
            lower.startsWith("ff_pec_cpf") ||
            lower.includes("pec_cpf") ||
            lower.includes("customer_cpf") ||
            lower.includes("farmaflow_cpf") ||
            lower.includes("ff_cpf")
          ) {
            keysToRemove.push(k);
          }
        }
        keysToRemove.forEach((k) => storage.removeItem(k));
      } catch {}
    };

    try {
      if (typeof window !== "undefined") {
        purgeStorage(window.localStorage);
        purgeStorage(window.sessionStorage);
      }
    } catch {}
  }, [isPecLoyaltyEnabled, tenant?.id]);
  
  // Delivery Fee States
  const [deliveryFee, setDeliveryFee] = useState<number>(0);
  const [isCalculatingFee, setIsCalculatingFee] = useState(false);
  const [deliveryError, setDeliveryError] = useState("");
  const [prescriptionConfirmed, setPrescriptionConfirmed] = useState(false);
  const [uploadedPrescriptionUrl, setUploadedPrescriptionUrl] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState("");

  const hasControlledProduct = useMemo(() => {
    return items.some((item) => isControlledProduct(item));
  }, [items]);
  const [activeProductCoupon, setActiveProductCoupon] =
    useState<CouponRule | null>(null);

  const activeGlobalCoupon = useMemo(() => {
    return (
      coupons.find((c) => {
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
  }, [coupons]);

  const [couponError, setCouponError] = useState("");
  const [cepError, setCepError] = useState("");
  const [cepUnknown, setCepUnknown] = useState(false);
  const [deliveryMode, setDeliveryMode] = useState<"delivery" | "pickup">("delivery");

  const isPickupEnabled = Boolean(
    tenant?.deliverySettings?.storePickupEnabled ||
    (tenant?.deliverySettings as any)?.isPickupEnabled ||
    (tenant as any)?.isPickupEnabled ||
    (tenant as any)?.pickupEnabled
  );

  useEffect(() => {
    if (!isPickupEnabled && deliveryMode === "pickup") {
      setDeliveryMode("delivery");
    }
  }, [isPickupEnabled, deliveryMode]);

  const [neighborhoodDropdownOpen, setNeighborhoodDropdownOpen] = useState(false);
  const neighborhoodDropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        neighborhoodDropdownRef.current &&
        !neighborhoodDropdownRef.current.contains(event.target as Node)
      ) {
        setNeighborhoodDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const isNeighborhoodMode = Boolean(
    tenant?.deliverySettings?.enabled &&
    (tenant?.deliverySettings?.delivery_fee_type === "neighborhood" ||
      tenant?.deliverySettings?.type === "neighborhood")
  );

  const activeNeighborhoods = useMemo(() => {
    return (tenant?.deliverySettings?.neighborhoods || []).filter(
      (n: any) => n.active !== false
    );
  }, [tenant?.deliverySettings?.neighborhoods]);

  const selectedNeighborhoodData = useMemo(() => {
    const current = (customer?.neighborhood || "").trim().toLowerCase();
    if (!current) return null;
    return activeNeighborhoods.find(
      (n: any) => n.name.trim().toLowerCase() === current
    ) || null;
  }, [activeNeighborhoods, customer.neighborhood]);

  const hasControlledItems = items.some((item) => isControlledProduct(item));

  const formatPhone = (value: string) => {
    const numbers = value.replace(/\D/g, "").slice(0, 11);
    if (numbers.length <= 10) {
      return numbers
        .replace(/(\d{2})(\d{4})(\d{4})/, "($1) $2-$3")
        .replace(/(\d{2})(\d{4})/, "($1) $2");
    }
    return numbers.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3");
  };

  const [tick, setTick] = useState(0);
  const previousSubtotalRef = useRef<number | null>(null);
  const hasRestoredCoupon = useRef(false);

  useEffect(() => {
    if (hasRestoredCoupon.current || !coupons || coupons.length === 0) return;
    hasRestoredCoupon.current = true;

    const savedCode = localStorage.getItem("farmaflow_coupon_code");
    if (savedCode) {
      const code = savedCode.trim().toUpperCase();
      const coupon = coupons.find((c) => c.code === code);

      if (coupon && coupon.isActive) {
        const now = new Date();
        const start = coupon.startDate ? new Date(coupon.startDate) : null;
        let end = null;
        if (coupon.endDate) {
          if (coupon.endDate.includes("T")) {
            end = new Date(coupon.endDate);
          } else {
            const [year, month, day] = coupon.endDate.split("-");
            end = new Date(
              Number(year),
              Number(month) - 1,
              Number(day),
              23,
              59,
              59,
              999,
            );
          }
        }

        if (start && now < start) return;
        if (end && now > end) {
          localStorage.removeItem("farmaflow_coupon_code");
          return;
        }

        if (coupon?.couponScope !== "GLOBAL") {
          setActiveProductCoupon(coupon);
        }
        setCouponCode(savedCode);
      } else {
        localStorage.removeItem("farmaflow_coupon_code");
      }
    }
  }, [coupons]);

  useEffect(() => {
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const isPickupOrInvalidAddress = (str?: string) => {
    if (!str) return true;
    const s = str.trim().toLowerCase();
    return (
      s === "" ||
      s.includes("retirada") ||
      s.includes("retirar") ||
      s.includes("balcao") ||
      s.includes("balcão") ||
      s === "loja" ||
      s === "nossa loja" ||
      s.includes("não informado") ||
      s.includes("nao informado")
    );
  };

  const formatCepInput = (val: string) => {
    const clean = val.replace(/\D/g, "").slice(0, 8);
    if (clean.length > 5) {
      return `${clean.slice(0, 5)}-${clean.slice(5)}`;
    }
    return clean;
  };

  useEffect(() => {
    const cleanPhone = customer.phone.replace(/\D/g, "");
    if (cleanPhone.length !== 11 || !tenant?.id || cleanPhone === recognizedPhone) {
      return;
    }

    const controller = new AbortController();
    const fetchCRMData = async () => {
      setIsFetchingCrm(true);
      try {
        const res = await fetch(
          `/api/checkout/address-lookup?tenant_id=${encodeURIComponent(tenant.id)}&whatsapp=${encodeURIComponent(cleanPhone)}`,
          { signal: controller.signal },
        );
        const data = await res.json();
        if (controller.signal.aborted) return;

        if (res.ok && data && data.found && data.data) {
          const d = data.data;
          const hasValidAddress = data.hasAddress === true && Boolean(d.street_masked);
          const hasValidName = Boolean(d.customer_name_masked);

          if (hasValidAddress || hasValidName) {
            const nextMasked: Record<MaskedFieldKey, boolean> = {
              name: hasValidName,
              cep: Boolean(hasValidAddress && d.cep_masked),
              address: Boolean(hasValidAddress && d.street_masked),
              addressNumber: Boolean(hasValidAddress && d.number_masked),
              complement: Boolean(hasValidAddress && d.complement_masked),
            };

            const nextSnapshot: Partial<Record<MaskedFieldKey, string>> = {
              ...(nextMasked.name ? { name: d.customer_name_masked } : {}),
              ...(nextMasked.cep ? { cep: d.cep_masked } : {}),
              ...(nextMasked.address ? { address: d.street_masked } : {}),
              ...(nextMasked.addressNumber ? { addressNumber: d.number_masked } : {}),
              ...(nextMasked.complement ? { complement: d.complement_masked } : {}),
            };

            justClearedMaskedRef.current = null;
            setMaskedFields(nextMasked);
            setMaskedSnapshot(nextSnapshot);
            setRecognizedPhone(cleanPhone);
            setRecognizedFromAddressLookup(hasValidAddress);
            setDataRecovered(true);

            setCustomer((prev) => ({
              ...prev,
              name: hasValidName ? d.customer_name_masked : prev.name,
              cep: hasValidAddress ? (d.cep_masked || "") : prev.cep,
              address: hasValidAddress ? (d.street_masked || "") : prev.address,
              addressNumber: hasValidAddress ? (d.number_masked || "") : prev.addressNumber,
              complement: hasValidAddress ? (d.complement_masked || "") : prev.complement,
              neighborhood: hasValidAddress ? (d.neighborhood || "") : prev.neighborhood,
              city: hasValidAddress ? (d.city || "") : prev.city,
            }));

            setErrors((prev) => ({
              ...prev,
              ...(hasValidName ? { name: false } : {}),
              ...(hasValidAddress
                ? {
                    address: false,
                    addressNumber: false,
                    neighborhood: false,
                    city: false,
                  }
                : {}),
            }));
          }
        }
      } catch (e: any) {
        if (e?.name !== "AbortError") {
          console.error("Erro ao buscar histórico", e);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsFetchingCrm(false);
        }
      }
    };

    void fetchCRMData();
    return () => controller.abort();
  }, [customer.phone, tenant?.id, recognizedPhone]);

  const handlePhoneChange = (rawInput: string) => {
    const raw = rawInput.replace(/\D/g, "").slice(0, 11);
    const shouldResetRecognized = Boolean(recognizedPhone && raw !== recognizedPhone) || (dataRecovered && raw.length < 11);

    setCustomer((prev) => {
      if (shouldResetRecognized) {
        return {
          ...prev,
          phone: raw,
          name: maskedFields.name ? "" : prev.name,
          cep: maskedFields.cep ? "" : prev.cep,
          address: maskedFields.address ? "" : prev.address,
          addressNumber: maskedFields.addressNumber ? "" : prev.addressNumber,
          complement: maskedFields.complement ? "" : prev.complement,
          neighborhood: recognizedFromAddressLookup ? "" : prev.neighborhood,
          city: recognizedFromAddressLookup ? "" : prev.city,
        };
      }
      return { ...prev, phone: raw };
    });

    if (raw !== customer.phone) {
      setPecCpf("");
      setPecCpfError("");
      setErrors((prev) => ({ ...prev, pecCpf: false }));
    }

    if (shouldResetRecognized) {
      setDataRecovered(false);
      setRecognizedPhone("");
      setRecognizedFromAddressLookup(false);
      setMaskedSnapshot({});
      setMaskedFields({
        name: false,
        cep: false,
        address: false,
        addressNumber: false,
        complement: false,
      });
      justClearedMaskedRef.current = null;
    }

    if (raw) {
      setErrors((prev) => ({ ...prev, phone: false }));
    }
  };

  const handleClearAddressForEdit = () => {
    justClearedMaskedRef.current = null;
    setRecognizedFromAddressLookup(false);
    setMaskedFields((prev) => ({
      ...prev,
      cep: false,
      address: false,
      addressNumber: false,
      complement: false,
    }));
    setMaskedSnapshot((prev) => ({
      ...(prev.name ? { name: prev.name } : {}),
    }));
    setCustomer((prev) => ({
      ...prev,
      cep: "",
      address: "",
      addressNumber: "",
      neighborhood: "",
      city: "",
      complement: "",
    }));
    setCepError("");
    setTimeout(() => {
      if (cepUnknown) {
        inputRefs.current["address"]?.focus();
      } else {
        inputRefs.current["cep"]?.focus();
      }
    }, 60);
  };

  const handleMaskedFieldFocus = (field: MaskedFieldKey) => {
    if (!maskedFields[field]) return;
    justClearedMaskedRef.current = field;
    setMaskedFields((prev) => ({ ...prev, [field]: false }));
    setCustomer((prev) => ({ ...prev, [field]: "" }));
  };

  const handleMaskedFieldBlur = (field: MaskedFieldKey) => {
    if (justClearedMaskedRef.current === field) {
      justClearedMaskedRef.current = null;
      const currentVal = String(customer[field] || "").trim();
      const snapshotVal = maskedSnapshot[field];
      if (!currentVal && snapshotVal) {
        setMaskedFields((prev) => ({ ...prev, [field]: true }));
        setCustomer((prev) => ({ ...prev, [field]: snapshotVal }));
      }
    }
  };

  const handleSelectDeliveryMode = (mode: "delivery" | "pickup") => {
    setDeliveryMode(mode);
    if (mode === "delivery") {
      setCustomer((prev) => {
        const isAddrRetirada = isPickupOrInvalidAddress(prev.address);
        const isNeighRetirada = isPickupOrInvalidAddress(prev.neighborhood);
        const isCepRetirada = isPickupOrInvalidAddress(prev.cep);

        return {
          ...prev,
          address: isAddrRetirada ? "" : prev.address,
          neighborhood: isNeighRetirada ? "" : prev.neighborhood,
          cep: isCepRetirada ? "" : prev.cep,
        };
      });
    }
  };

  const getDisplayValue = (field: keyof CustomerInfo) => {
    return (customer[field] as string) || "";
  };

  const handleFieldChange = (field: keyof CustomerInfo, value: string) => {
    justClearedMaskedRef.current = null;
    if (
      field === "name" ||
      field === "cep" ||
      field === "address" ||
      field === "addressNumber" ||
      field === "complement"
    ) {
      if (maskedFields[field]) {
        setMaskedFields((prev) => ({ ...prev, [field]: false }));
      }
    }
    if (field === "neighborhood" || field === "city") {
      setRecognizedFromAddressLookup(false);
    }
    setCustomer((prev) => ({ ...prev, [field]: value }));
    if (value) {
      setErrors((prev) => ({ ...prev, [field]: false }));
    }
  };

  const grossSubtotal = items.reduce(
    (acc, curr) => acc + (Number(curr.price) || 0) * curr.quantity,
    0,
  );

  const subtotal = items.reduce(
    (acc, curr) => acc + calculateItemTotal(curr, promotions, matrizProducts, tenant?.id, items),
    0,
  );

  const totalItemPromoDiscounts = Math.max(0, grossSubtotal - subtotal);

  useEffect(() => {
    if (
      previousSubtotalRef.current !== null &&
      previousSubtotalRef.current !== subtotal &&
      items.length > 0
    ) {
      if (subtotal > previousSubtotalRef.current) {
        toast.error(
          "Atenção: A oferta relâmpago expirou e o preço dos itens foi atualizado",
          {
            duration: 5000,
          },
        );
      }
    }
    previousSubtotalRef.current = subtotal;
  }, [subtotal, items.length]);

  const calculateCouponDiscount = () => {
    let productDiscountAmount = 0;
    let globalDiscountAmount = 0;

    // 1. Calcula produto se existir cupom de produto válido
    if (activeProductCoupon && activeProductCoupon?.isActive) {
      let applicableTotal = items.reduce((acc, item) => {
        let isApplicable = checkProductMatchesRule(activeProductCoupon, item, matrizProducts, tenant?.id);

        if (isApplicable) {
          return acc + calculateItemTotal(item, promotions, matrizProducts, tenant?.id, items);
        }
        return acc;
      }, 0);

      if (applicableTotal > 0) {
        if (activeProductCoupon?.discountType === "PERCENTAGE") {
          productDiscountAmount =
            applicableTotal * ((activeProductCoupon?.discountValue || 0) / 100);
        } else {
          productDiscountAmount = Math.min(
            activeProductCoupon?.discountValue || 0,
            applicableTotal,
          );
        }
      }
    }

    // 2. Calcula global se atingiu o valor mínimo e o cupom for válido e ativo
    if (
      activeGlobalCoupon &&
      activeGlobalCoupon?.isActive &&
      subtotal >= Number(activeGlobalCoupon?.minPurchaseValue || 0)
    ) {
      if (activeGlobalCoupon?.discountType === "PERCENTAGE") {
        globalDiscountAmount =
          subtotal * ((activeGlobalCoupon?.discountValue || 0) / 100);
      } else {
        globalDiscountAmount = Math.min(
          activeGlobalCoupon?.discountValue || 0,
          subtotal,
        );
      }
    }

    return productDiscountAmount + globalDiscountAmount;
  };

  const discount = calculateCouponDiscount();
  
  useEffect(() => {
    const syncResult = calculateDeliveryFee({
      deliverySettings: tenant?.deliverySettings,
      deliveryMode,
      subtotal,
      neighborhood: customer.neighborhood,
      address: customer.address,
      addressNumber: customer.addressNumber,
      city: customer.city,
      cep: customer.cep,
    });

    if (!syncResult.requiresRemoteDistance) {
      setDeliveryFee(syncResult.fee);
      setDeliveryError(syncResult.error || "");
      return;
    }

    // 3. Modalidade Taxa Dinâmica / Distância por KM
    if (syncResult.isAddressIncomplete) {
      setDeliveryFee(0);
      setDeliveryError(""); // Don't show error until they type
      return;
    }

    const cleanAddress = customer.address || "";
    const cleanNeighborhood = customer.neighborhood || "";
    const cleanCity = customer.city || "";
    const cleanNumber = customer.addressNumber || "";
    const cleanCep = customer.cep || "";

    const fullAddress =
      syncResult.fullAddress ||
      `${cleanAddress}, ${cleanNumber || "S/N"} - ${cleanNeighborhood}, ${cleanCity} ${cleanCep ? `- CEP: ${cleanCep}` : ""}`;
      
      const fetchDynamicFee = async () => {
        setIsCalculatingFee(true);
        setDeliveryError("");
        try {
          const res = await fetch("/api/checkout/delivery-fee", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              tenantId: tenant.id,
              customerAddress: fullAddress,
              orderTotal: subtotal,
              whatsapp: hasAnyMaskedAddressField ? customer.phone : undefined,
              useSavedAddressForFee: hasAnyMaskedAddressField,
              maskedFields: hasAnyMaskedAddressField ? maskedFields : undefined,
              addressParts: {
                street: cleanAddress,
                number: cleanNumber,
                neighborhood: cleanNeighborhood,
                city: cleanCity,
                cep: cleanCep,
              },
            }),
          });
          
          const data = await res.json();
          if (data.success || data.fallback) {
             setDeliveryFee(data.fee);
          } else {
             setDeliveryFee(0);
             setDeliveryError(data.message || "Fora da área de entrega");
          }
        } catch (err) {
           console.error("Erro calcular frete:", err);
           setDeliveryError("Erro na comunicação para cálculo do frete");
           setDeliveryFee(0);
        } finally {
           setIsCalculatingFee(false);
        }
      };

      const debounceTimeout = setTimeout(fetchDynamicFee, 1000);
      return () => clearTimeout(debounceTimeout);
  }, [
    tenant?.deliverySettings,
    tenant?.id,
    subtotal,
    deliveryMode,
    customer.phone,
    customer.address,
    customer.addressNumber,
    customer.neighborhood,
    customer.city,
    customer.cep,
    hasAnyMaskedAddressField,
    maskedFields.address,
    maskedFields.addressNumber,
    maskedFields.cep,
  ]);

  const total = Math.max(0, subtotal - discount + (deliveryFee === -1 ? 0 : deliveryFee));

  const isAddressIncomplete = !customer.address || !customer.neighborhood || !customer.city;
  const isDeliveryPending = Boolean(
    deliveryMode === "delivery" &&
    tenant?.deliverySettings?.enabled &&
    (tenant?.deliverySettings?.type === "dynamic" || tenant?.deliverySettings?.type === "distance" || tenant?.deliverySettings?.delivery_fee_type === "distance") &&
    isAddressIncomplete &&
    !(tenant?.deliverySettings?.minOrderForFreeDelivery > 0 && subtotal >= tenant.deliverySettings.minOrderForFreeDelivery)
  );

  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);

  const handleApplyCoupon = async () => {
    setCouponError("");
    if (!couponCode.trim()) {
      setActiveProductCoupon(null);
      localStorage.removeItem("farmaflow_coupon_code");
      return;
    }

    const code = couponCode.trim().toUpperCase();

    if (!tenant?.id) {
      setCouponError("Erro de contexto da loja. Tente atualizar a página.");
      return;
    }

    setIsApplyingCoupon(true);

    try {
      const response = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tenant_id: tenant.id,
          code: code,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        setCouponError(data.message || "Cupom inválido ou não encontrado.");
        setActiveProductCoupon(null);
        localStorage.removeItem("farmaflow_coupon_code");
        return;
      }

      const couponScope = data.coupon.couponScope;
      const minPurchase = data.coupon.minPurchaseValue;

      if (couponScope !== "GLOBAL") {
        setActiveProductCoupon(data.coupon);
      }
      localStorage.setItem("farmaflow_coupon_code", data.coupon.code);
    } catch (e) {
      console.error("Erro ao validar cupom HTTP", e);
      setCouponError("Falha na conexão. Tente novamente.");
    } finally {
      setIsApplyingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setActiveProductCoupon(null);
    setCouponCode("");
    setCouponError("");
    localStorage.removeItem("farmaflow_coupon_code");
  };

  const handleFetchCep = async () => {
    const cleanCep = customer.cep?.replace(/\D/g, "");
    if (!cleanCep || cleanCep.length !== 8) {
      setCepError("Por favor, insira um CEP válido com 8 dígitos.");
      return;
    }

    setIsFetchingCep(true);
    setCepError("");
    try {
      const response = await fetch(
        `https://viacep.com.br/ws/${cleanCep}/json/`,
      );
      const data = await response.json();

      if (data.erro) {
        setCepError(
          "CEP não encontrado. Por favor, verifique o número ou preencha o endereço manualmente.",
        );
      } else {
        setCustomer((prev) => ({
          ...prev,
          address: data.logradouro || prev.address,
          neighborhood: data.bairro || prev.neighborhood,
          city: `${data.localidade} - ${data.uf}`,
        }));
        setMaskedFields((prev) => ({
          ...prev,
          cep: false,
          ...(data.logradouro ? { address: false } : {}),
        }));
        setErrors((prev) => ({
          ...prev,
          ...(data.logradouro ? { address: false } : {}),
          ...(data.bairro ? { neighborhood: false } : {}),
          city: false,
        }));

        // Foca automaticamente no campo Número após carregar o endereço do CEP
        setTimeout(() => {
          inputRefs.current["addressNumber"]?.focus();
        }, 100);
      }
    } catch (error) {
      console.error("Erro ao buscar CEP:", error);
      setCepError("Erro ao consultar o serviço de CEP. Preencha manualmente.");
    } finally {
      setIsFetchingCep(false);
    }
  };

  // Busca automática do CEP quando o usuário digita/cola 8 dígitos
  useEffect(() => {
    if (maskedFields.cep) return;
    const cleanCep = customer.cep?.replace(/\D/g, "");
    if (cleanCep && cleanCep.length === 8) {
      // Ignora se o CEP atual estiver mascarado (contém asteriscos vindos do CRM)
      const hasAsterisks = customer.cep?.includes("*");
      if (!hasAsterisks) {
        const debounce = setTimeout(() => {
          handleFetchCep();
        }, 600); // Debounce de 600ms para evitar chamadas múltiplas durante a digitação rápida
        return () => clearTimeout(debounce);
      }
    }
  }, [customer.cep, maskedFields.cep]);

  const handleCepKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleFetchCep();
    }
  };

  const handleConsultMap = () => {
    const { address, addressNumber, neighborhood, city } = customer;
    if (!address || !city)
      return alert(
        "Para consultar o mapa, preencha pelo menos a Rua e a Cidade.",
      );
    const safeStreet = maskedFields.address || address.includes("*") ? "" : address;
    const safeNum = maskedFields.addressNumber || (addressNumber || "").includes("*") ? "" : addressNumber;
    const query = [safeStreet, safeNum, neighborhood || "", city].filter(Boolean).join(", ");
    const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
    setCustomer((prev) => ({ ...prev, locationUrl: mapUrl }));
    window.open(mapUrl, "_blank");
  };

  const validateFields = () => {
    const newErrors: Record<string, boolean> = {};
    let hasError = false;
    const requiredFields = [
      "name",
      "phone",
    ];
    if (deliveryMode === "delivery") {
      requiredFields.push("address", "addressNumber", "neighborhood", "city");
    }

    requiredFields.forEach((field) => {
      // @ts-ignore
      const val = customer[field];
      if (!val || val.toString().trim() === "") {
        newErrors[field] = true;
        hasError = true;
      }
    });

    const finalPhone = customer.phone || "";
    if (!hasError && finalPhone.replace(/\D/g, "").length < 10) {
      alert("Por favor, insira um número de telefone válido com DDD.");
      newErrors["phone"] = true;
      hasError = true;
    }

    if (isPecLoyaltyEnabled && pecLoyaltyRequested) {
      const cleanPec = sanitizeCpf(pecCpf);
      if (cleanPec.length !== 11 || !isValidCpf(cleanPec)) {
        newErrors["pecCpf"] = true;
        hasError = true;
        setPecCpfError(
          cleanPec.length === 0
            ? "Informe o CPF do titular para aplicar o desconto."
            : "CPF inválido. Confira os 11 dígitos informados."
        );
      } else {
        setPecCpfError("");
      }
    } else {
      setPecCpfError("");
    }

    setErrors(newErrors);

    if (hasError) {
      const focusOrder = [...requiredFields, ...(newErrors["pecCpf"] ? ["pecCpf"] : [])];
      for (const field of focusOrder) {
        if (newErrors[field]) {
          const el = inputRefs.current[field];
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            el.focus();
          }
          break;
        }
      }
    }

    return !hasError;
  };

  const handleFinish = async () => {
    if (!validateFields()) return;

    if (hasControlledItems && !uploadedPrescriptionUrl) {
      toast.error(
        "Receita médica obrigatória! Por favor, anexe a foto ou PDF da sua receita para continuar.",
        {
          duration: 6000,
          id: "prescription-missing-toast"
        }
      );
      const el = document.getElementById("prescription-upload-section");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("ring-4", "ring-amber-500", "ring-offset-2", "scale-[1.01]");
        setTimeout(() => {
          el.classList.remove("ring-4", "ring-amber-500", "ring-offset-2", "scale-[1.01]");
        }, 3000);
      }
      return;
    }

    const cName = customer.name || "";
    const cPhone = customer.phone || "";
    const cAddress = customer.address || "";
    const cNumber = customer.addressNumber || "";
    const cCity = customer.city || "";
    const cCep = customer.cep || "";
    const cNeighborhood = customer.neighborhood || "";
    const cComplement = customer.complement || "";

    if (customer.paymentMethod === "Dinheiro") {
      if (customer.changeFor) {
        const cleanValueStr = customer.changeFor
          .replace(/[^\d,.]/g, "")
          .replace(",", ".");
        const changeValue = parseFloat(cleanValueStr);
        if (!isNaN(changeValue) && changeValue > 0 && changeValue < total) {
          alert(
            `O valor para troco (R$ ${changeValue.toFixed(2)}) não pode ser menor que o total do pedido (R$ ${total.toFixed(2)}).`,
          );
          return;
        }
      } else {
        if (
          !confirm(
            "Você não informou o troco. O entregador não levará troco. Deseja continuar?",
          )
        )
          return;
      }
    }

    let finalLocationUrl = "";
    if (
      deliveryMode === "delivery" &&
      !maskedFields.address &&
      !maskedFields.addressNumber &&
      !cAddress.includes("*") &&
      !cNumber.includes("*") &&
      cAddress &&
      cCity
    ) {
      const query = `${cAddress}, ${cNumber}, ${cNeighborhood}, ${cCity}`;
      finalLocationUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
    }

    const cleanPecCpf =
      isPecLoyaltyEnabled && pecLoyaltyRequested && isValidCpf(pecCpf)
        ? sanitizeCpf(pecCpf)
        : "";
    const shouldRequestPec = Boolean(
      isPecLoyaltyEnabled && pecLoyaltyRequested && cleanPecCpf.length === 11
    );

    const finalCustomerData: CustomerInfo = {
      ...customer,
      name: cName,
      phone: cPhone,
      address: deliveryMode === "pickup" ? "Retirada na Loja" : cAddress,
      addressNumber: deliveryMode === "pickup" ? "" : cNumber,
      city: deliveryMode === "pickup" ? (tenant?.name || "Nossa Loja") : cCity,
      cep: deliveryMode === "pickup" ? "Retirada" : (cCep || "Não informado"),
      neighborhood: deliveryMode === "pickup" ? "Retirada na Loja" : cNeighborhood,
      complement: deliveryMode === "pickup" ? "" : cComplement,
      locationUrl: finalLocationUrl,
      pixPaymentMode:
        customer.paymentMethod === "Pix"
          ? customer.pixPaymentMode || "pix_paid"
          : undefined,
      ...(hasAnyMaskedField
        ? {
            useSavedCustomerData: true,
            maskedFields: { ...maskedFields },
          }
        : {}),
      ...(shouldRequestPec
        ? { cpf: cleanPecCpf, pecLoyaltyRequested: true }
        : { cpf: undefined, pecLoyaltyRequested: false }),
    };

    setIsSubmitting(true);

    if (customer.paymentMethod === "Mercado Pago" && tenant?.id) {
      setStatusMessage("Gerando link seguro de pagamento Mercado Pago...");
      try {
        const prefRes = await fetch(
          `/api/v1/store/${tenant.id}/mercadopago/preference`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              items,
              customer: finalCustomerData,
              discount,
              total,
            }),
          },
        );

        if (!prefRes.ok) {
          const errData = await prefRes.json();
          throw new Error(errData.error || "Falha do servidor ao obter link.");
        }

        const prefData = await prefRes.json();
        const paymentUrl = prefData.init_point;
        if (paymentUrl) {
          setStatusMessage("Redirecionando ao Mercado Pago...");
          window.open(paymentUrl, "_blank");
          toast.success("Checkout Mercado Pago aberto em nova aba!");
        }
      } catch (mpError: any) {
        console.error("Mercado Pago error:", mpError);
        alert(
          `Não foi possível iniciar o pagamento do Mercado Pago: ${mpError.message || "Tente novamente ou escolha outro método de pagamento."}`,
        );
        setIsSubmitting(false);
        setStatusMessage("");
        return;
      }
    }

    setStatusMessage("Enviando seu pedido...");
    try {
      // Salva histórico de entrega apenas quando não há campos de endereço mascarados (o endpoint /api/checkout/orders já atualiza após resolver no servidor)
      if (
        deliveryMode === "delivery" &&
        tenant?.id &&
        finalCustomerData.phone &&
        !hasAnyMaskedAddressField &&
        !maskedFields.name &&
        cAddress &&
        !isPickupOrInvalidAddress(cAddress) &&
        !isPickupOrInvalidAddress(cNeighborhood)
      ) {
        fetch("/api/checkout/address-save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenant_id: tenant.id,
            whatsapp: finalCustomerData.phone,
            customer_name: finalCustomerData.name,
            cep: cCep && !isPickupOrInvalidAddress(cCep) ? cCep : "",
            street: cAddress,
            number: cNumber || "",
            neighborhood: cNeighborhood || "",
            city: cCity || "",
            complement: cComplement || "",
            delivery_mode: "delivery",
            masked_fields: maskedFields,
          }),
        }).catch((e) => console.error("Could not save address history", e));
      }

      const completionResult = await onComplete(
        finalCustomerData,
        total,
        activeProductCoupon || activeGlobalCoupon || undefined,
        discount,
        deliveryFee,
        deliveryMode,
        uploadedPrescriptionUrl
      );
      localStorage.removeItem("farmaflow_coupon_code");
      setActiveProductCoupon(null);
      setCouponCode("");
      setPecLoyaltyRequested(false);
      setPecCpf("");
      setPecCpfError("");
      setErrors((prev) => ({ ...prev, pecCpf: false }));
      if (completionResult && typeof completionResult === "object" && "orderId" in completionResult) {
        setCompletedOrderReceipt(completionResult);
        setHasClickedWhatsapp(false);
        setCopiedOrderMessage(false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (error) {
      console.error("Erro no processo de finalização:", error);
    } finally {
      setIsSubmitting(false);
      setStatusMessage("");
    }
  };

  const handleCopyOrderMessage = async () => {
    if (!completedOrderReceipt?.whatsappMessage) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(completedOrderReceipt.whatsappMessage);
      } else {
        const el = document.createElement("textarea");
        el.value = completedOrderReceipt.whatsappMessage;
        el.setAttribute("readonly", "");
        el.style.position = "absolute";
        el.style.left = "-9999px";
        document.body.appendChild(el);
        el.select();
        document.execCommand("copy");
        document.body.removeChild(el);
      }
      setCopiedOrderMessage(true);
      toast.success("Mensagem do pedido copiada!");
      setTimeout(() => setCopiedOrderMessage(false), 3000);
    } catch {
      toast.error("Não foi possível copiar automaticamente.");
    }
  };

  const getInputClass = (fieldName: string, extraClasses = "") => {
    const hasError = errors[fieldName];
    return `w-full bg-white border-2 rounded-2xl py-4 px-6 outline-none text-black transition-all font-bold placeholder:font-medium placeholder:text-gray-300 ${
      hasError
        ? "border-red-500 ring-4 ring-red-100 focus:border-red-600 focus:ring-red-200"
        : "border-gray-50 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-50"
    } ${extraClasses}`;
  };

  const isMercadoPagoActive = gateways.some(
    (gw) => gw.gateway_name === "mercado_pago" && gw.is_active,
  );
  const availablePaymentMethods = ["Pix", "Cartão", "Dinheiro"];
  if (isMercadoPagoActive) {
    availablePaymentMethods.push("Mercado Pago");
  }

  if (completedOrderReceipt) {
    return (
      <div className="max-w-2xl mx-auto py-8 sm:py-12 px-2 sm:px-4 space-y-6 animate-in fade-in">
        {completedOrderReceipt.whatsappAutoSent ? (
          <div className="bg-white rounded-[2.5rem] border-2 border-emerald-200 shadow-xl p-6 sm:p-8 space-y-6">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle size={28} />
              </div>
              <div className="space-y-1.5">
                <span className="inline-block bg-emerald-100 text-emerald-800 text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-full">
                  Pedido #{completedOrderReceipt.orderId} Confirmado
                </span>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900 leading-tight">
                  ✅ Pedido #{completedOrderReceipt.orderId} enviado para a farmácia! Você já recebeu os detalhes no seu WhatsApp.
                </h2>
                <p className="text-sm text-gray-600 font-medium leading-relaxed">
                  A farmácia já recebeu para separação ({completedOrderReceipt.customerPhone}).
                </p>
              </div>
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-2xl p-4 flex items-center justify-between text-sm font-bold text-emerald-950">
              <span>Total do Pedido</span>
              <span className="text-lg font-black text-emerald-700">
                R$ {completedOrderReceipt.total.toFixed(2).replace(".", ",")}
              </span>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-[2.5rem] border-2 border-amber-300 shadow-xl p-6 sm:p-8 space-y-6">
            <div className="space-y-3">
              <div className="inline-flex items-center gap-2 bg-amber-100 border border-amber-300 text-amber-900 px-3.5 py-1.5 rounded-full text-xs font-black uppercase tracking-wide">
                ⚠️ FALTA SÓ 1 PASSO PARA ENVIAR NO WHATSAPP
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-gray-900 leading-tight">
                Pedido #{completedOrderReceipt.orderId} registrado! Falta enviar no WhatsApp da farmácia
              </h2>
              <p className="text-sm text-gray-600 font-medium">
                Valor total: <strong className="text-gray-900">R$ {completedOrderReceipt.total.toFixed(2).replace(".", ",")}</strong>
              </p>
            </div>

            <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-2.5 text-sm text-amber-950 font-semibold leading-relaxed">
              <p>
                <strong>1.</strong> Toque no botão verde{" "}
                <strong>📲 Enviar Pedido no WhatsApp Agora</strong> abaixo.
              </p>
              <p>
                <strong>2.</strong> No WhatsApp,{" "}
                <strong>toque na seta verde ENVIAR (➤)</strong> para concluir o envio à farmácia.
              </p>
            </div>

            {hasClickedWhatsapp && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs sm:text-sm font-bold text-emerald-900 leading-relaxed">
                WhatsApp aberto! Caso ainda não tenha tocado na seta verde <strong>ENVIAR (➤)</strong>, você pode abrir novamente abaixo.
              </div>
            )}

            <div className="space-y-3">
              <a
                href={completedOrderReceipt.whatsappSendUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setHasClickedWhatsapp(true)}
                className="w-full py-5 px-6 rounded-[1.75rem] bg-emerald-600 hover:bg-emerald-700 text-white font-black text-base sm:text-lg flex items-center justify-center gap-3 shadow-xl shadow-emerald-200 active:scale-[0.99] transition-all text-center"
              >
                <span>📲 Enviar Pedido no WhatsApp Agora</span>
                <ExternalLink size={18} className="shrink-0" />
              </a>

              <button
                type="button"
                onClick={handleCopyOrderMessage}
                className="w-full py-3.5 px-5 rounded-2xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {copiedOrderMessage ? (
                  <>
                    <Check size={16} className="text-emerald-600" />
                    <span className="text-emerald-700">Mensagem copiada!</span>
                  </>
                ) : (
                  <>
                    <Copy size={16} />
                    <span>📋 Copiar mensagem do pedido</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {showOrderCompletePushPrompt && tenant && (
          <PushOptInPrompt
            tenant={tenant}
            onClose={() => onCloseOrderCompletePushPrompt?.(true)}
            onSubscribed={() => onCloseOrderCompletePushPrompt?.(false)}
          />
        )}

        <div className="text-center pt-2">
          <button
            type="button"
            onClick={() => {
              setCompletedOrderReceipt(null);
              setHasClickedWhatsapp(false);
              setCopiedOrderMessage(false);
              onBackToStore();
            }}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl text-sm font-bold text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
          >
            <ArrowLeft size={16} />
            Voltar ao Catálogo da Loja
          </button>
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-gray-400 space-y-6">
        <div className="bg-white p-12 rounded-full shadow-sm border border-gray-50">
          <Trash2 size={80} className="text-gray-100" />
        </div>
        <div className="text-center space-y-2">
          <p className="text-2xl font-black text-gray-900">
            Seu carrinho está vazio.
          </p>
          <p className="text-gray-400 font-medium">
            Selecione alguns produtos no catálogo para continuar.
          </p>
        </div>
        <button
          onClick={onBackToStore}
          className="bg-emerald-600 text-white px-8 py-3 rounded-2xl font-bold"
        >
          Voltar à Loja
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 pb-24">
      <div className="space-y-6">
        <div className="flex items-center gap-4 mb-4">
          <button
            onClick={onBackToStore}
            className="p-3 bg-white border-2 border-gray-100 rounded-2xl text-gray-700 shadow-lg shadow-gray-100 hover:bg-gray-50 hover:border-gray-200 active:scale-95 transition-all"
          >
            <ArrowLeft size={24} strokeWidth={2.5} />
          </button>
          <h2 className="text-3xl font-black text-gray-900 tracking-tight">
            Meus Itens
          </h2>
        </div>

        {repeatOrderBanner && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-black text-emerald-950">
                    Seu pedido anterior já está pronto no carrinho com os preços atualizados!
                  </p>
                  <p className="text-xs text-emerald-800 mt-0.5">
                    Confira os itens abaixo e informe seu endereço para entrega rápida.
                  </p>
                </div>
              </div>
              {onDismissRepeatBanner && (
                <button
                  type="button"
                  onClick={onDismissRepeatBanner}
                  className="text-xs font-bold text-emerald-700 hover:text-emerald-900 px-2 py-1 rounded-lg hover:bg-emerald-100 shrink-0"
                >
                  OK
                </button>
              )}
            </div>
            {repeatOrderBanner.unavailableItems.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200/80 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Indisponível no estoque hoje (não adicionado):{" "}
                  <strong className="font-bold">
                    {repeatOrderBanner.unavailableItems.join(", ")}
                  </strong>
                  . Os demais itens foram incluídos normalmente.
                </span>
              </div>
            )}
          </div>
        )}

        {activeGlobalCoupon && activeGlobalCoupon?.minPurchaseValue
          ? (() => {
              const minPurchase = Number(
                activeGlobalCoupon?.minPurchaseValue || 0,
              );
              const faltaQuanto =
                minPurchase > subtotal ? minPurchase - subtotal : 0;
              return faltaQuanto > 0 ? (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="bg-amber-100 p-2 rounded-xl text-amber-600 shrink-0">
                      <Tag size={20} />
                    </div>
                    <div>
                      <h4 className="text-amber-900 font-black text-sm">
                        Quase lá!
                      </h4>
                      <p className="text-amber-800 text-xs mt-1 leading-relaxed">
                        Falta apenas{" "}
                        <span className="font-black">
                          {faltaQuanto.toLocaleString("pt-BR", {
                            style: "currency",
                            currency: "BRL",
                          })}
                        </span>{" "}
                        para você liberar o desconto do cupom{" "}
                        <span className="font-black">
                          {activeGlobalCoupon?.code}
                        </span>
                        ! 🛒✨
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={onBackToStore}
                    className="bg-amber-200 hover:bg-amber-300 text-amber-900 px-4 py-2.5 rounded-xl font-bold text-xs whitespace-nowrap transition-colors shadow-sm active:scale-95"
                  >
                    Ver mais produtos
                  </button>
                </div>
              ) : (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-center gap-3">
                  <div className="bg-emerald-100 p-2 rounded-xl text-emerald-600 shrink-0">
                    <Tag size={20} />
                  </div>
                  <div>
                    <h4 className="text-emerald-900 font-black text-sm">
                      🎉 Parabéns!
                    </h4>
                    <p className="text-emerald-800 text-xs mt-1">
                      O valor mínimo foi atingido e o cupom{" "}
                      <span className="font-black">
                        {activeGlobalCoupon?.code}
                      </span>{" "}
                      foi aplicado com sucesso!
                    </p>
                  </div>
                </div>
              );
            })()
          : null}

        <div className="space-y-4">
          {items.map((item) => {
            const isMaxStock = item.quantity >= item.stock;
            const itemTotal = calculateItemTotal(item, promotions, matrizProducts, tenant?.id, items);
            const promoDetails = calculateItemPromotionDetails(
              item,
              promotions,
              matrizProducts,
              tenant?.id,
              items,
            );
            const volumeInfo = getProductVolumePromotionInfo(
              item,
              promotions,
              matrizProducts,
              tenant?.id,
            );
            const originalGross = (Number(item.price) || 0) * item.quantity;
            const itemDiscount = Math.max(0, promoDetails.discount || 0);
            const isVolumePending = volumeInfo && item.quantity < volumeInfo.minQty;
            const isVolumeMet = volumeInfo && item.quantity >= volumeInfo.minQty;

            let activePromo =
              promotions.find((p) => p.id === promoDetails.promotionId) ||
              promotions.find((p) => {
                const now = new Date();
                if (!isPromotionActive(p, now)) return false;
                return checkProductMatchesRule(p, item, matrizProducts, tenant?.id);
              });

            if (
              !activePromo &&
              promoDetails.promotionId?.startsWith("legacy_") &&
              item.promotionType
            ) {
              activePromo = {
                id: promoDetails.promotionId,
                name: promoDetails.promotionName || "Desconto",
                type: item.promotionType,
                buyX:
                  item.promotionType === "BUY_X_PAY_Y"
                    ? item.buyX
                    : item.discountQtyThreshold,
                payY: item.payY,
              } as unknown as PromotionRule;
            }

            let displayImage = fixImageUrl(item.image);
            const isGeneric =
              item.drugType?.trim().toLowerCase() === "genérico" ||
              item.drugType?.trim().toLowerCase() === "generico";
            if (!displayImage && isGeneric && tenant) {
              const mfgKey = item.manufacturer
                ? Object.keys(tenant.manufacturerLogos || {}).find(
                    (k) =>
                      k.trim().toLowerCase() ===
                      item.manufacturer?.trim().toLowerCase(),
                  )
                : null;
              if (mfgKey && tenant.manufacturerLogos?.[mfgKey]) {
                displayImage = fixImageUrl(tenant.manufacturerLogos[mfgKey]);
              } else {
                displayImage = GENERIC_PLACEHOLDER;
              }
            }

            return (
              <div
                key={item.id}
                className="bg-white p-5 rounded-[2rem] border border-gray-100 flex gap-4 sm:gap-5 shadow-sm hover:shadow-md transition-all"
              >
                <div className="h-24 w-24 rounded-3xl bg-gray-50 flex-shrink-0 overflow-hidden flex items-center justify-center">
                  {displayImage ? (
                    <picture>
                      <source srcSet={displayImage} type="image/webp" />
                      <img
                        src={displayImage.replace(
                          "&output=webp",
                          "&output=jpeg",
                        )}
                        className="w-full h-full object-contain"
                        alt={item.name}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        decoding="async"
                      />
                    </picture>
                  ) : (
                    <Package className="text-gray-200" size={32} />
                  )}
                </div>
                <div className="flex-1 min-w-0 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <h4 className="font-black text-gray-900 truncate text-base sm:text-lg">
                        {item.name}
                      </h4>
                      {isControlledProduct(item) && (
                        <span className="bg-amber-100 text-amber-700 text-[10px] font-black uppercase px-2 py-0.5 rounded-full whitespace-nowrap">
                          Receita
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-bold text-gray-400 mb-1 uppercase tracking-wider">
                      Ref: {item.internalCode}
                    </p>

                    {/* Bloco de Promoção de Volume / Incentivo CDC / Upsell */}
                    {volumeInfo ? (
                      <div className="my-2">
                        {isVolumePending ? (
                          (() => {
                            const isBuyXPayY = (item.promo_type === 'buy_x_pay_y' || item.promotionType === 'BUY_X_PAY_Y' || volumeInfo.badgeText.includes('PAGUE'));
                            const missingForFree = volumeInfo.minQty - (item.quantity % volumeInfo.minQty);
                            const isOneLeftForFree = isBuyXPayY && missingForFree === 1;

                            if (isOneLeftForFree) {
                              return (
                                <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-green-50 border-2 border-emerald-300 rounded-2xl p-3 shadow-sm animate-pulse">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 mb-1">
                                        <span className="bg-emerald-600 text-white text-[9px] font-black uppercase px-2 py-0.5 rounded-md">
                                          {volumeInfo.badgeText}
                                        </span>
                                        <span className="text-[9px] font-black text-emerald-800 uppercase tracking-wider bg-white px-2 py-0.5 rounded-md border border-emerald-200">
                                          1 UNIDADE GRÁTIS!
                                        </span>
                                      </div>
                                      <p className="text-xs font-black text-emerald-950 leading-snug">
                                        🎁 Adicione +1 unidade GRÁTIS na promoção {volumeInfo.badgeText.replace(/^[^\w]*/, '')}!
                                      </p>
                                      <p className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                                        Comprando {item.quantity + 1} unidades, a próxima sai inteiramente sem custo.
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => updateQuantity(item.id, 1)}
                                      disabled={item.stock <= item.quantity}
                                      className="bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-black px-3.5 py-2 rounded-xl shrink-0 transition-all shadow-md flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                                      title="Adicionar 1 unidade grátis"
                                    >
                                      🎁 Adicionar +1 GRÁTIS
                                    </button>
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div className="bg-amber-50/90 border border-amber-200/80 rounded-2xl p-2.5 sm:p-3">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    <span className="bg-amber-500 text-white text-[9px] font-black uppercase px-2 py-0.5 rounded-md inline-block mb-1">
                                      {volumeInfo.badgeText}
                                    </span>
                                    <p className="text-xs font-bold text-amber-950 leading-tight">
                                      Falta <span className="font-black text-amber-800">{volumeInfo.minQty - item.quantity}</span> {volumeInfo.minQty - item.quantity === 1 ? "unidade" : "unidades"} para ativar o preço especial de <span className="font-black text-amber-800">R$ {volumeInfo.unitRatePrice.toFixed(2).replace('.', ',')} cada</span>
                                    </p>
                                    <p className="text-[10px] text-amber-700 font-semibold mt-0.5">
                                      Comprando {volumeInfo.minQty} un, pague apenas R$ {volumeInfo.totalComboPrice.toFixed(2).replace('.', ',')}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => updateQuantity(item.id, volumeInfo.minQty - item.quantity)}
                                    disabled={item.stock < volumeInfo.minQty}
                                    className="self-start sm:self-center bg-amber-600 hover:bg-amber-700 active:scale-95 text-white text-[11px] font-black px-3 py-1.5 rounded-xl shrink-0 transition-all shadow-sm cursor-pointer whitespace-nowrap"
                                    title={`Completar para ${volumeInfo.minQty} unidades`}
                                  >
                                    + Ativar Kit ({volumeInfo.minQty} un)
                                  </button>
                                </div>
                              </div>
                            );
                          })()
                        ) : (
                          <div className="bg-emerald-50/90 border border-emerald-200/80 rounded-2xl p-2.5 sm:p-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <span className="bg-emerald-600 text-white text-[9px] font-black uppercase px-2 py-0.5 rounded-md inline-block mb-0.5">
                                  {volumeInfo.badgeText} ATIVADO!
                                </span>
                                <p className="text-xs font-bold text-emerald-900 leading-tight">
                                  Economia na promoção: <span className="font-black text-emerald-700">- R$ {itemDiscount.toFixed(2).replace('.', ',')}</span>
                                </p>
                                <p className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                                  Valor unitário rateado: R$ {(itemTotal / item.quantity).toFixed(2).replace('.', ',')} cada
                                </p>
                              </div>
                              <span className="bg-white border border-emerald-200 text-emerald-800 text-[10px] font-black px-2.5 py-1 rounded-lg shrink-0">
                                {item.quantity} un no combo
                              </span>
                            </div>
                            {(() => {
                              const isBuyXPayY = (item.promo_type === 'buy_x_pay_y' || item.promotionType === 'BUY_X_PAY_Y' || volumeInfo.badgeText.includes('PAGUE'));
                              const missingForFree = volumeInfo.minQty - (item.quantity % volumeInfo.minQty);
                              const isOneLeftForFree = isBuyXPayY && missingForFree === 1;
                              if (isOneLeftForFree) {
                                return (
                                  <div className="mt-2.5 pt-2 border-t border-emerald-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/70 p-2 rounded-xl">
                                    <p className="text-xs font-black text-emerald-950 leading-snug">
                                      🎁 Adicione +1 unidade GRÁTIS na promoção {volumeInfo.badgeText.replace(/^[^\w]*/, '')}!
                                    </p>
                                    <button
                                      type="button"
                                      onClick={() => updateQuantity(item.id, 1)}
                                      disabled={item.stock <= item.quantity}
                                      className="bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-[11px] font-black px-3 py-1.5 rounded-xl shrink-0 transition-all shadow-sm flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                                      title="Adicionar 1 unidade grátis"
                                    >
                                      🎁 Adicionar +1 GRÁTIS
                                    </button>
                                  </div>
                                );
                              }
                              return null;
                            })()}
                          </div>
                        )}
                      </div>
                    ) : (
                      activePromo && (
                        <div className="flex flex-col gap-1 mb-2">
                          <span className="bg-red-50 text-red-600 text-[9px] font-black uppercase px-2 py-0.5 rounded-lg w-fit flex items-center gap-1 border border-red-100">
                            <Tag size={10} strokeWidth={4} /> {activePromo.name}
                          </span>
                          {activePromo.type === "BUY_X_PAY_Y" &&
                            item.quantity < (activePromo.buyX || 1) && (
                              <p className="text-[9px] font-bold text-red-400 uppercase tracking-tight">
                                Adicione mais{" "}
                                {(activePromo.buyX || 1) - item.quantity} para
                                ativar!
                              </p>
                            )}
                          {activePromo.type === "BUY_X_PAY_Y" &&
                            item.quantity >= (activePromo.buyX || 1) && (
                              <p className="text-[9px] font-bold text-emerald-600 uppercase tracking-tight">
                                Desconto Aplicado!
                              </p>
                            )}
                          {activePromo.type === "FIXED_COMBO" &&
                            item.quantity < (activePromo.buyX || 1) && (
                              <p className="text-[9px] font-bold text-red-400 uppercase tracking-tight">
                                Adicione mais{" "}
                                {(activePromo.buyX || 1) - item.quantity} para o
                                combo de R$ {(activePromo.payY || 0).toFixed(2)}!
                              </p>
                            )}
                          {activePromo.type === "FIXED_COMBO" &&
                            item.quantity >= (activePromo.buyX || 1) && (
                              <p className="text-[9px] font-bold text-emerald-600 uppercase tracking-tight">
                                Combo aplicado! Você economizou R${" "}
                                {promoDetails.discount?.toFixed(2) || "0.00"}
                              </p>
                            )}
                        </div>
                      )
                    )}
                  </div>

                  <div className="flex items-end justify-between mt-2 pt-2 border-t border-gray-50">
                    <div className="flex flex-col">
                      {itemDiscount > 0 ? (
                        <>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-gray-400 line-through">
                              R$ {originalGross.toFixed(2).replace('.', ',')}
                            </span>
                            <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">
                              - R$ {itemDiscount.toFixed(2).replace('.', ',')}
                            </span>
                          </div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-black text-emerald-600 text-xl">
                              R$ {itemTotal.toFixed(2).replace('.', ',')}
                            </span>
                            <span className="text-[11px] font-bold text-gray-500">
                              (R$ {(itemTotal / item.quantity).toFixed(2).replace('.', ',')} cada)
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-col">
                          <span className="font-black text-gray-900 text-xl">
                            R$ {itemTotal.toFixed(2).replace('.', ',')}
                          </span>
                          <span className="text-[10px] font-bold text-gray-400">
                            {item.quantity > 1
                              ? `${item.quantity} un x R$ ${(Number(item.price) || 0).toFixed(2).replace('.', ',')}`
                              : `1 unidade avulsa: R$ ${(Number(item.price) || 0).toFixed(2).replace('.', ',')}`}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => updateQuantity(item.id, -1)}
                        className="w-10 h-10 rounded-xl flex items-center justify-center bg-gray-100 text-gray-800 hover:bg-gray-200 transition-all shadow-sm"
                      >
                        <Minus size={18} strokeWidth={3} />
                      </button>
                      <span className="font-black text-xl w-8 text-center text-gray-900">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => updateQuantity(item.id, 1)}
                        disabled={isMaxStock}
                        className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all shadow-md ${isMaxStock ? "bg-gray-100 text-gray-300 cursor-not-allowed" : "bg-gray-900 text-white hover:bg-emerald-600"}`}
                      >
                        <Plus size={18} strokeWidth={3} />
                      </button>
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => onRemove(item.id)}
                  className="text-gray-300 hover:text-red-500 transition-colors self-start p-1"
                >
                  <Trash2 size={20} />
                </button>
              </div>
            );
          })}
        </div>

        {(() => {
          const recommendation = getCrossSellRecommendation(items);
          if (recommendation) {
            const Icon = {
              PlusCircle: PlusCircle,
              Baby: Baby,
              ShieldAlert: ShieldAlert,
              Sparkles: Sparkles,
            }[recommendation.icon] || PlusCircle;

            return (
              <div className="mt-8 bg-blue-50/50 border border-blue-100 rounded-3xl p-6 flex flex-col md:flex-row items-center gap-6 animate-in slide-in-from-bottom-4 fade-in duration-500">
                <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shrink-0 shadow-sm border border-blue-50 text-blue-600">
                   <Icon size={32} />
                </div>
                <div className="flex-1 text-center md:text-left">
                  <h4 className="text-lg font-black text-blue-900 mb-2 leading-tight">{recommendation.message}</h4>
                  <p className="text-sm text-blue-700/80 font-medium">Aproveite para adicionar antes de finalizar sua compra.</p>
                </div>
                <button 
                  onClick={() => {
                     onBackToStore();
                     setTimeout(() => window.dispatchEvent(new CustomEvent('ff_search', { detail: recommendation.searchQuery })), 50);
                  }}
                  className="w-full md:w-auto bg-blue-600 text-white px-8 py-4 rounded-2xl font-black text-sm uppercase tracking-wide shadow-lg shadow-blue-200 hover:bg-blue-700 active:scale-95 transition-all shrink-0 flex items-center justify-center gap-2"
                >
                  {recommendation.cta} <ArrowRight size={18} />
                </button>
              </div>
            );
          }
          return null;
        })()}

        {cartHybridSuggestions.length > 0 && onAddToCart && (
          <div className="bg-white p-6 md:p-8 rounded-[2.5rem] border border-gray-100 shadow-sm space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                  <Sparkles size={18} />
                </div>
                <div>
                  <h4 className="text-base font-black text-gray-900 leading-tight">
                    O que outros clientes levaram
                  </h4>
                  <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                    Itens complementares e ofertas para completar seu pedido
                  </p>
                </div>
              </div>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 custom-scrollbar snap-x">
              {cartHybridSuggestions.map((sug) => {
                const rawImg = sug.image && isImageUrlValid(sug.image) ? sug.image : "";
                const showImg = Boolean(rawImg && !brokenSuggestionImgIds[sug.id] && hasValidDisplayImage(sug));
                return (
                  <div
                    key={sug.id}
                    className="w-[155px] shrink-0 snap-start bg-gray-50/70 hover:bg-white border border-gray-100 hover:border-emerald-300 rounded-2xl p-3 flex flex-col transition-all"
                  >
                    <div className="aspect-square bg-white rounded-xl overflow-hidden mb-2 flex items-center justify-center p-2 relative border border-gray-100">
                      {sug.suggestionBadge && (
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[8px] font-black uppercase tracking-wider bg-emerald-600 text-white shadow-sm">
                          {sug.suggestionBadge}
                        </span>
                      )}
                      {showImg ? (
                        <img
                          src={rawImg}
                          alt={sug.name}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="max-w-full max-h-full object-contain"
                          onError={() =>
                            setBrokenSuggestionImgIds((prev) => ({
                              ...prev,
                              [sug.id]: true,
                            }))
                          }
                        />
                      ) : (
                        <Package size={24} className="text-gray-200" />
                      )}
                    </div>
                    <p className="text-[11px] font-black text-gray-900 line-clamp-2 leading-tight mb-2 flex-1">
                      {sug.name}
                    </p>
                    <div className="flex items-center justify-between gap-1.5 mt-auto pt-1">
                      <span className="text-xs font-black text-emerald-600">
                        R$ {Number(sug.price).toFixed(2).replace(".", ",")}
                      </span>
                      <button
                        type="button"
                        onClick={() => onAddToCart(sug as Product)}
                        className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer shrink-0"
                        title={`Adicionar ${sug.name} ao carrinho`}
                      >
                        <Plus size={14} strokeWidth={3} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

      </div>

      <div className="space-y-8">
        <div className="bg-white p-10 md:p-14 rounded-[3.5rem] border border-gray-100 shadow-[0_20px_50px_rgba(0,0,0,0.03)] space-y-10">
          <h3 className="text-2xl font-black text-gray-900 border-b border-gray-50 pb-6 tracking-tight">
            Finalizar Pedido
          </h3>
          <div className="space-y-8">
            <div className="space-y-4 animate-in fade-in">
              <h4 className="font-black text-gray-900 text-lg">Identificação do Cliente</h4>
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                    WhatsApp / Telefone{" "}
                    {errors.phone && <span className="text-red-500">*</span>}
                  </label>
                  <div className="relative">
                    <input
                      ref={(el) => {
                        inputRefs.current["phone"] = el;
                      }}
                      type="tel"
                      placeholder="(00) 00000-0000"
                      className={getInputClass("phone")}
                      value={formatPhone(customer.phone)}
                      onChange={(e) => handlePhoneChange(e.target.value)}
                      maxLength={15}
                    />
                    {isFetchingCrm && (
                      <div className="absolute right-4 top-1/2 -translate-y-1/2">
                        <Loader2
                          size={18}
                          className="animate-spin text-emerald-500"
                        />
                      </div>
                    )}
                  </div>
                  {dataRecovered && (
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5 px-2 text-emerald-700 animate-in fade-in slide-in-from-top-1">
                      <span className="flex items-center gap-1.5 text-[11px] font-bold">
                        <CheckCircle size={13} className="shrink-0 text-emerald-600" />
                        <span>
                          ✓ Cadastro reconhecido — seus dados foram preenchidos com proteção de privacidade.
                        </span>
                      </span>
                      {deliveryMode === "delivery" && (
                        <button
                          type="button"
                          onClick={handleClearAddressForEdit}
                          className="text-[11px] font-black underline text-emerald-700 hover:text-emerald-900 cursor-pointer shrink-0"
                        >
                          Alterar endereço
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                    Seu Nome Completo{" "}
                    {errors.name && <span className="text-red-500">*</span>}
                  </label>
                  <input
                    ref={(el) => {
                      inputRefs.current["name"] = el;
                    }}
                    type="text"
                    autoComplete="off"
                    placeholder="Como devemos lhe chamar?"
                    className={getInputClass("name")}
                    value={getDisplayValue("name")}
                    onFocus={() => handleMaskedFieldFocus("name")}
                    onBlur={() => handleMaskedFieldBlur("name")}
                    onChange={(e) => handleFieldChange("name", e.target.value)}
                  />
                </div>
              </div>

              {isPecLoyaltyEnabled && (
                <div className="mt-5 rounded-3xl border-2 border-amber-200 bg-gradient-to-br from-amber-50/90 via-white to-emerald-50/50 p-5 space-y-4 shadow-sm animate-in fade-in">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                        <Tag size={18} />
                      </div>
                      <div>
                        <h5 className="font-black text-gray-900 text-sm leading-tight">
                          {pecLoyaltyName}
                        </h5>
                        <p className="text-[11px] font-bold text-amber-800/80">
                          Desconto fidelidade aplicado pelo CPF no sistema da loja
                        </p>
                      </div>
                    </div>
                  </div>

                  <label className="flex items-start gap-3 cursor-pointer select-none bg-white/90 border border-amber-200/80 rounded-2xl p-3.5 hover:border-amber-400 transition-colors">
                    <input
                      type="checkbox"
                      checked={pecLoyaltyRequested}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPecLoyaltyRequested(checked);
                        if (!checked) {
                          setPecCpf("");
                          setPecCpfError("");
                          setErrors((prev) => ({ ...prev, pecCpf: false }));
                        } else {
                          setTimeout(() => inputRefs.current["pecCpf"]?.focus(), 60);
                        }
                      }}
                      className="mt-0.5 h-5 w-5 rounded-md border-amber-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
                    />
                    <span className="text-xs sm:text-sm font-extrabold text-gray-900 leading-snug">
                      Sou cliente {pecLoyaltyName} (aplicar desconto pelo CPF)
                    </span>
                  </label>

                  {pecLoyaltyRequested && (
                    <div className="space-y-3 pt-1 animate-in fade-in slide-in-from-top-2">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between px-1">
                          <label className="text-[11px] font-black text-gray-500 uppercase tracking-widest">
                            CPF do titular{" "}
                            <span className="text-red-500">*</span>
                          </label>
                        </div>
                        <input
                          ref={(el) => {
                            inputRefs.current["pecCpf"] = el;
                          }}
                          type="tel"
                          name="pec_doc_input"
                          inputMode="numeric"
                          autoComplete="off"
                          data-lpignore="true"
                          data-form-type="other"
                          data-1p-ignore="true"
                          maxLength={14}
                          placeholder="000.000.000-00"
                          className={`w-full bg-white border-2 rounded-2xl py-3.5 px-5 outline-none text-black transition-all font-bold placeholder:font-medium placeholder:text-gray-300 ${
                            errors.pecCpf || pecCpfError
                              ? "border-red-500 ring-4 ring-red-100 focus:border-red-600"
                              : isValidCpf(pecCpf)
                                ? "border-emerald-400 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-50"
                                : "border-amber-200 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-50"
                          }`}
                          value={pecCpf}
                          onChange={(e) => {
                            const digits = sanitizeCpf(e.target.value);
                            const masked = formatCpf(digits);
                            setPecCpf(masked);
                            if (digits.length === 0) {
                              setPecCpfError("");
                              setErrors((prev) => ({ ...prev, pecCpf: false }));
                            } else if (digits.length === 11) {
                              if (isValidCpf(digits)) {
                                setPecCpfError("");
                                setErrors((prev) => ({ ...prev, pecCpf: false }));
                              } else {
                                setPecCpfError("CPF inválido. Confira os 11 dígitos informados.");
                                setErrors((prev) => ({ ...prev, pecCpf: true }));
                              }
                            } else {
                              setPecCpfError("");
                              setErrors((prev) => ({ ...prev, pecCpf: false }));
                            }
                          }}
                          onBlur={() => {
                            const digits = sanitizeCpf(pecCpf);
                            if (pecLoyaltyRequested && digits.length > 0 && !isValidCpf(digits)) {
                              setPecCpfError("CPF inválido. Confira os 11 dígitos informados.");
                              setErrors((prev) => ({ ...prev, pecCpf: true }));
                            }
                          }}
                        />
                        {pecCpfError && (
                          <p className="text-xs font-bold text-red-600 px-1 flex items-center gap-1.5">
                            <AlertTriangle size={13} className="shrink-0" />
                            <span>{pecCpfError}</span>
                          </p>
                        )}
                      </div>

                      <div className="rounded-2xl bg-amber-50 border border-amber-200/80 p-3.5 text-[11px] sm:text-xs font-semibold text-amber-950 leading-relaxed">
                        {pecLoyaltyNotice}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {isPickupEnabled && (
              <div className="space-y-4 pt-4 border-t border-gray-50 animate-in fade-in">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                  Opção de Entrega / Retirada
                </label>
                <div className="grid grid-cols-2 gap-3 p-1.5 bg-gray-100/80 rounded-2xl border border-gray-200/50">
                  <button
                    type="button"
                    onClick={() => handleSelectDeliveryMode("delivery")}
                    className={`flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl text-xs font-black transition-all ${
                      deliveryMode === "delivery"
                        ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
                        : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
                    }`}
                  >
                    <Truck size={16} />
                    <span>Entrega em Domicílio</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectDeliveryMode("pickup")}
                    className={`flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl text-xs font-black transition-all ${
                      deliveryMode === "pickup"
                        ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
                        : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
                    }`}
                  >
                    <Store size={16} />
                    <span>Retirar na Loja</span>
                  </button>
                </div>
              </div>
            )}

            {deliveryMode === "delivery" && (
              <div className="space-y-4 pt-4 border-t border-gray-50 animate-in slide-in-from-top-4">
              <div className="flex items-center justify-between">
                <h4 className="font-black text-gray-900 text-lg">
                  Local de Entrega
                </h4>
                <button
                  type="button"
                  onClick={handleConsultMap}
                  className="flex items-center gap-2 bg-blue-50 text-blue-700 hover:bg-blue-100 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wide border border-blue-100"
                >
                  <MapPin size={14} /> Mapa
                </button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">
                    CEP
                  </label>
                  <div className="flex items-center gap-3">
                    <a
                      href="https://buscacepinter.correios.com.br/app/endereco/index.php"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-bold text-blue-600 hover:text-blue-700 underline"
                    >
                      Buscar no Correios
                    </a>
                    <button 
                      type="button" 
                      onClick={() => {
                        setCepUnknown(!cepUnknown);
                        if (!cepUnknown) {
                           handleFieldChange("cep", "");
                           setCepError("");
                           setTimeout(() => inputRefs.current["address"]?.focus(), 100);
                        }
                      }}
                      className="text-[11px] font-bold text-emerald-600 hover:text-emerald-700 underline underline-offset-2"
                    >
                      {cepUnknown ? "Voltar ao CEP" : "Não sei meu CEP"}
                    </button>
                  </div>
                </div>
                {cepUnknown && (
                  <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-3.5 flex items-center justify-between gap-2 text-xs font-bold text-emerald-800 animate-in fade-in slide-in-from-top-1">
                    <span>📍 Preenchendo endereço sem CEP. Pode digitar o nome da rua e número abaixo!</span>
                    <button
                      type="button"
                      onClick={() => setCepUnknown(false)}
                      className="text-emerald-700 underline shrink-0 hover:text-emerald-900 font-extrabold"
                    >
                      Usar CEP
                    </button>
                  </div>
                )}
                {!cepUnknown && (
                  <div className="animate-in fade-in slide-in-from-top-2">
                    <div className="flex gap-2">
                      <input
                        ref={(el) => {
                          inputRefs.current["cep"] = el;
                        }}
                        type="text"
                        autoComplete="off"
                        placeholder="00000-000"
                        className="flex-1 bg-white border-2 border-gray-50 rounded-2xl py-4 px-6 focus:border-emerald-500 outline-none text-black font-bold placeholder:text-gray-300"
                        value={getDisplayValue("cep")}
                        onFocus={() => handleMaskedFieldFocus("cep")}
                        onBlur={() => handleMaskedFieldBlur("cep")}
                        onChange={(e) => {
                          const formatted = formatCepInput(e.target.value);
                          handleFieldChange("cep", formatted);
                          setCepError("");
                        }}
                        onKeyDown={handleCepKeyDown}
                        enterKeyHint="search"
                      />
                      <button
                        type="button"
                        onClick={handleFetchCep}
                        disabled={isFetchingCep}
                        className="bg-emerald-50 text-emerald-600 px-6 py-4 rounded-2xl font-black text-xs uppercase border border-emerald-100 shrink-0"
                      >
                        {isFetchingCep ? (
                          <Loader2 size={16} className="animate-spin" />
                        ) : (
                          <SearchIcon size={16} />
                        )}
                      </button>
                    </div>
                    {cepError && (
                      <p className="text-xs text-red-500 font-bold px-1 mt-1">
                        {cepError}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="flex gap-4">
                <div className="flex-1 space-y-2 min-w-0">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                    Rua{" "}
                    {errors.address && <span className="text-red-500">*</span>}
                  </label>
                  <input
                    ref={(el) => {
                      inputRefs.current["address"] = el;
                    }}
                    type="text"
                    autoComplete="off"
                    placeholder="Nome da rua"
                    className={getInputClass("address")}
                    value={getDisplayValue("address")}
                    onFocus={() => handleMaskedFieldFocus("address")}
                    onBlur={() => handleMaskedFieldBlur("address")}
                    onChange={(e) =>
                      handleFieldChange("address", e.target.value)
                    }
                  />
                </div>
                <div className="w-[80px] shrink-0 space-y-2">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                    Nº{" "}
                    {errors.addressNumber && (
                      <span className="text-red-500">*</span>
                    )}
                  </label>
                  <input
                    ref={(el) => {
                      inputRefs.current["addressNumber"] = el;
                    }}
                    type="tel"
                    autoComplete="off"
                    placeholder="123"
                    className={getInputClass(
                      "addressNumber",
                      "text-center px-2 text-black",
                    )}
                    style={{
                      backgroundColor: "#ffffff",
                      color: "#000000",
                      WebkitTextFillColor: "#000000",
                      opacity: 1,
                      caretColor: "#000000",
                    }}
                    value={getDisplayValue("addressNumber")}
                    onFocus={() => handleMaskedFieldFocus("addressNumber")}
                    onBlur={() => handleMaskedFieldBlur("addressNumber")}
                    onChange={(e) =>
                      handleFieldChange("addressNumber", e.target.value)
                    }
                  />
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                  Complemento {"(Opcional)"}
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  placeholder="Apto, Bloco, Casa..."
                  className="w-full bg-white border-2 border-gray-50 rounded-2xl py-4 px-6 focus:border-emerald-500 outline-none text-black font-bold placeholder:text-gray-300"
                  value={getDisplayValue("complement") || ""}
                  onFocus={() => handleMaskedFieldFocus("complement")}
                  onBlur={() => handleMaskedFieldBlur("complement")}
                  onChange={(e) =>
                    handleFieldChange("complement", e.target.value)
                  }
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2 relative" ref={neighborhoodDropdownRef}>
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1 flex items-center justify-between">
                    <span>
                      Bairro{" "}
                      {errors.neighborhood && (
                        <span className="text-red-500">*</span>
                      )}
                    </span>
                    {isNeighborhoodMode && activeNeighborhoods.length > 0 && (
                      <span className="text-[10px] text-emerald-600 font-bold lowercase">
                        selecione seu bairro
                      </span>
                    )}
                  </label>

                  {isNeighborhoodMode && activeNeighborhoods.length > 0 ? (
                    <div className="relative">
                      <div className="relative flex items-center">
                        <input
                          ref={(el) => {
                            inputRefs.current["neighborhood"] = el;
                          }}
                          type="text"
                          placeholder="Buscar ou selecionar bairro..."
                          className={`${getInputClass("neighborhood")} pr-10`}
                          value={getDisplayValue("neighborhood")}
                          onFocus={() => {
                            setNeighborhoodDropdownOpen(true);
                          }}
                          onChange={(e) => {
                            handleFieldChange("neighborhood", e.target.value);
                            setNeighborhoodDropdownOpen(true);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setNeighborhoodDropdownOpen(!neighborhoodDropdownOpen)}
                          className="absolute right-3 p-1.5 text-gray-400 hover:text-gray-600 focus:outline-none"
                        >
                          <ChevronDown
                            size={18}
                            className={`transition-transform duration-200 ${
                              neighborhoodDropdownOpen ? "rotate-180" : ""
                            }`}
                          />
                        </button>
                      </div>

                      {/* Dropdown com busca / autocomplete dos bairros cadastrados e ativos */}
                      {neighborhoodDropdownOpen && (
                        <div className="absolute left-0 right-0 top-full mt-1.5 max-h-60 overflow-y-auto rounded-2xl bg-white border border-gray-100 shadow-2xl p-2 z-50 divide-y divide-gray-50 animate-in fade-in zoom-in-95 duration-150">
                          {activeNeighborhoods
                            .filter((n: any) =>
                              n.name
                                .toLowerCase()
                                .includes((getDisplayValue("neighborhood") || "").toLowerCase().trim())
                            )
                            .map((n: any) => {
                              const isSelected =
                                (getDisplayValue("neighborhood") || "").trim().toLowerCase() ===
                                n.name.trim().toLowerCase();
                              return (
                                <button
                                  key={n.id}
                                  type="button"
                                  onClick={() => {
                                    handleFieldChange("neighborhood", n.name);
                                    setNeighborhoodDropdownOpen(false);
                                  }}
                                  className={`w-full text-left p-3 rounded-xl flex items-center justify-between transition-colors ${
                                    isSelected
                                      ? "bg-emerald-50 text-emerald-900 font-black"
                                      : "hover:bg-gray-50 text-gray-800 font-bold"
                                  }`}
                                >
                                  <div>
                                    <div className="text-sm">{n.name}</div>
                                    {n.estimated_time && (
                                      <div className="text-[10px] text-gray-400 flex items-center gap-1 mt-0.5">
                                        <Clock size={11} /> {n.estimated_time}
                                      </div>
                                    )}
                                  </div>
                                  <span className={`text-xs px-2.5 py-1 rounded-lg font-black ${
                                    isSelected
                                      ? "bg-emerald-600 text-white"
                                      : "bg-emerald-100 text-emerald-800"
                                  }`}>
                                    {Number(n.fee) === 0 ? "Grátis" : `R$ ${Number(n.fee).toFixed(2)}`}
                                  </span>
                                </button>
                              );
                            })}

                          {activeNeighborhoods.filter((n: any) =>
                            n.name
                              .toLowerCase()
                              .includes((getDisplayValue("neighborhood") || "").toLowerCase().trim())
                          ).length === 0 && (
                            <div className="p-3 text-center text-xs text-gray-400">
                              {tenant?.deliverySettings?.defaultNeighborhoodFee &&
                              Number(tenant.deliverySettings.defaultNeighborhoodFee) > 0 ? (
                                <div className="space-y-1">
                                  <p className="font-semibold text-gray-600">
                                    Bairro não cadastrado na lista.
                                  </p>
                                  <p className="text-[11px] text-emerald-700 font-bold">
                                    Será aplicada a taxa padrão de R${" "}
                                    {Number(tenant.deliverySettings.defaultNeighborhoodFee).toFixed(2)}.
                                  </p>
                                </div>
                              ) : (
                                <p className="font-semibold text-red-500">
                                  Nenhum bairro cadastrado com este nome.
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Exibição informativa da taxa do bairro selecionado */}
                      {selectedNeighborhoodData && (
                        <div className="mt-1.5 flex items-center justify-between px-2 text-[11px] text-emerald-700 font-bold">
                          <span>
                            Taxa de entrega: {Number(selectedNeighborhoodData.fee) === 0 ? "Grátis" : `R$ ${Number(selectedNeighborhoodData.fee).toFixed(2)}`}
                          </span>
                          {selectedNeighborhoodData.estimated_time && (
                            <span className="flex items-center gap-1 text-gray-500 font-medium">
                              <Clock size={11} /> Previsão: {selectedNeighborhoodData.estimated_time}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <input
                      ref={(el) => {
                        inputRefs.current["neighborhood"] = el;
                      }}
                      type="text"
                      placeholder="Bairro"
                      className={getInputClass("neighborhood")}
                      value={getDisplayValue("neighborhood")}
                      onChange={(e) =>
                        handleFieldChange("neighborhood", e.target.value)
                      }
                    />
                  )}
                </div>
                <div className="space-y-2">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                    Cidade{" "}
                    {errors.city && <span className="text-red-500">*</span>}
                  </label>
                  <input
                    ref={(el) => {
                      inputRefs.current["city"] = el;
                    }}
                    type="text"
                    placeholder="Cidade"
                    className={getInputClass("city")}
                    value={getDisplayValue("city")}
                    onChange={(e) => handleFieldChange("city", e.target.value)}
                  />
                </div>
              </div>
            </div>
            )}

            {deliveryMode === "pickup" && (
              <div className="space-y-4 pt-4 border-t border-gray-50 animate-in slide-in-from-top-4">
                <h4 className="font-black text-gray-900 text-lg">
                  Local de Retirada
                </h4>
                <div className="bg-emerald-50/80 border border-emerald-100 rounded-3xl p-6 space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-emerald-600 text-white rounded-2xl shadow-sm shrink-0">
                      <Store size={22} />
                    </div>
                    <div>
                      <h5 className="font-black text-emerald-950 text-sm">
                        Retirada no Balcão da Farmácia
                      </h5>
                      <p className="text-xs font-bold text-emerald-700">
                        {tenant?.name || "Nossa Loja"}
                      </p>
                    </div>
                  </div>

                  {tenant?.fullAddress && (
                    <div className="flex items-start gap-2.5 bg-white p-4 rounded-2xl border border-emerald-100/80 text-xs text-gray-800 font-bold shadow-sm">
                      <MapPin size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                      <span>{tenant.fullAddress}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-2 text-xs text-emerald-800 font-semibold bg-emerald-100/50 p-3 rounded-xl">
                    <CheckCircle size={16} className="text-emerald-600 shrink-0" />
                    <span>
                      Seu pedido estará pronto para retirada no balcão após a confirmação. Apresente seu nome e WhatsApp ao retirar.
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-4 pt-4 border-t border-gray-50">
              <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest px-1">
                Pagamento
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 md:gap-3">
                {availablePaymentMethods.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      setCustomer({
                        ...customer,
                        paymentMethod: m as any,
                        ...(m === "Pix" && !customer.pixPaymentMode
                          ? { pixPaymentMode: "pix_paid" }
                          : {}),
                      })
                    }
                    className={`py-4 rounded-2xl text-[10px] font-black border-2 transition-all ${customer.paymentMethod === m ? "bg-emerald-600 text-white border-emerald-600" : "bg-white border-gray-50 text-gray-400 hover:border-emerald-100"}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {customer.paymentMethod === "Pix" && (() => {
                const selectedPixMode = customer.pixPaymentMode || "pix_paid";
                return (
                  <div className="space-y-3 mt-2 animate-in fade-in slide-in-from-top-2 duration-200">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setCustomer({ ...customer, pixPaymentMode: "pix_paid" })
                        }
                        className={`p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                          selectedPixMode === "pix_paid"
                            ? "bg-emerald-50 border-emerald-500 text-emerald-950 shadow-xs"
                            : "bg-white border-gray-100 text-gray-600 hover:border-emerald-200"
                        }`}
                      >
                        <div className="text-xs font-black flex items-center gap-1.5">
                          <CheckCircle size={15} className={selectedPixMode === "pix_paid" ? "text-emerald-600" : "text-gray-300"} />
                          <span>Pagar via Pix agora</span>
                        </div>
                        <p className="text-[11px] font-semibold text-gray-500 mt-1">
                          Faça o Pix agora e envie o comprovante no WhatsApp para o balcão conferir.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setCustomer({ ...customer, pixPaymentMode: "pix_on_delivery" })
                        }
                        className={`p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                          selectedPixMode === "pix_on_delivery"
                            ? "bg-amber-50 border-amber-500 text-amber-950 shadow-xs"
                            : "bg-white border-gray-100 text-gray-600 hover:border-amber-200"
                        }`}
                      >
                        <div className="text-xs font-black flex items-center gap-1.5">
                          <Truck size={15} className={selectedPixMode === "pix_on_delivery" ? "text-amber-600" : "text-gray-300"} />
                          <span>Fazer o Pix na entrega</span>
                        </div>
                        <p className="text-[11px] font-semibold text-gray-500 mt-1">
                          Não precisa pagar agora — faça o Pix na hora ao motoboy.
                        </p>
                      </button>
                    </div>

                    {selectedPixMode === "pix_paid" ? (
                      <div className="bg-emerald-50 rounded-2xl p-4 border border-emerald-100 space-y-2">
                        {storePixKey ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-xl px-3 py-2 border border-emerald-200">
                            <div className="min-w-0">
                              <p className="text-[10px] font-black uppercase text-emerald-700">
                                Chave Pix da farmácia
                              </p>
                              <p className="text-xs font-mono font-bold text-gray-900 break-all">
                                {storePixKey}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(storePixKey);
                                setCopiedPixKey(true);
                                toast.success("Chave Pix copiada!");
                                setTimeout(() => setCopiedPixKey(false), 2500);
                              }}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-black flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              {copiedPixKey ? <Check size={13} /> : <Copy size={13} />}
                              {copiedPixKey ? "Copiada" : "Copiar"}
                            </button>
                          </div>
                        ) : null}
                        <p className="text-[11px] text-emerald-800 leading-relaxed font-semibold">
                          Após concluir o Pix, envie o comprovante no WhatsApp da loja para conferência rápida pelo balcão.
                        </p>
                      </div>
                    ) : (
                      <div className="bg-amber-50 rounded-2xl p-4 border border-amber-200 flex items-start gap-2.5">
                        <Truck size={16} className="text-amber-600 shrink-0 mt-0.5" />
                        <p className="text-[11px] text-amber-900 leading-relaxed font-bold">
                          Seu pedido será registrado como <strong>Pix na entrega</strong>. O motoboy levará a orientação para conferência do Pix no ato da entrega.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })()}
              {customer.paymentMethod === "Mercado Pago" && (
                <div className="bg-emerald-50 rounded-2xl p-5 border border-emerald-100 flex items-start gap-3 mt-3 animate-in fade-in slide-in-from-top-2 duration-300">
                  <div className="bg-emerald-500 text-white rounded-full p-2 mt-0.5 shrink-0">
                    <CheckCircle size={18} />
                  </div>
                  <div>
                    <h5 className="text-xs font-black text-emerald-900 uppercase tracking-tight">
                      Checkout Seguro Mercado Pago
                    </h5>
                    <p className="text-[11px] text-emerald-800 leading-relaxed font-semibold mt-0.5">
                      Você será redirecionado para preencher os dados de entrega
                      e concluir o pagamento de forma 100% segura por Pix ou
                      Cartão de Crédito no Mercado Pago. Os dados do seu pedido
                      também serão enviados diretamente no WhatsApp!
                    </p>
                  </div>
                </div>
              )}
              {customer.paymentMethod === "Dinheiro" && (
                <div className="space-y-2">
                  <label className="text-[11px] font-black text-emerald-600 uppercase tracking-widest px-1">
                    Precisa de troco?
                  </label>
                  <input
                    type="text"
                    placeholder="Para quanto?"
                    className="w-full bg-emerald-50 border-2 border-emerald-100 rounded-2xl py-4 px-6 focus:border-emerald-500 outline-none text-emerald-900 font-bold"
                    value={customer.changeFor || ""}
                    onChange={(e) =>
                      setCustomer({ ...customer, changeFor: e.target.value })
                    }
                  />
                </div>
              )}
            </div>
          </div>

          {hasControlledItems && (
            <div id="prescription-upload-section" className="pt-6 border-t border-gray-50 transition-all duration-500 rounded-2xl p-2">
              <PrescriptionUpload 
                tenantId={tenant?.id || ""} 
                uploadedUrl={uploadedPrescriptionUrl}
                onUploadSuccess={(url) => {
                  setUploadedPrescriptionUrl(url);
                  setPrescriptionConfirmed(true);
                }}
                onUploadRemove={() => {
                  setUploadedPrescriptionUrl(null);
                  setPrescriptionConfirmed(false);
                }}
              />
            </div>
          )}

          <div className="pt-6 border-t border-gray-50 space-y-4">
            <h4 className="font-black text-gray-900 text-lg flex items-center gap-2">
              <Tag size={20} className="text-brand" /> Cupom de Desconto
            </h4>
            {!activeProductCoupon ? (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Digite seu cupom"
                    className="flex-1 bg-white border-2 border-gray-50 rounded-2xl py-4 px-6 focus:border-brand outline-none text-black font-bold placeholder:text-gray-300 uppercase"
                    value={couponCode}
                    onChange={(e) =>
                      setCouponCode(e.target.value.toUpperCase())
                    }
                  />
                  <button
                    type="button"
                    onClick={handleApplyCoupon}
                    disabled={isApplyingCoupon}
                    className="bg-brand text-brand-contrast px-6 py-4 rounded-2xl font-black text-xs uppercase shadow-md active:scale-95 transition-all disabled:opacity-50"
                  >
                    {isApplyingCoupon ? (
                      <Loader2 className="animate-spin" size={16} />
                    ) : (
                      "Aplicar"
                    )}
                  </button>
                </div>
                {couponError && (
                  <p className="text-red-500 text-xs font-bold px-2">
                    {couponError}
                  </p>
                )}
              </div>
            ) : (
              <div className="bg-green-50 border border-green-100 rounded-2xl p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="bg-green-100 p-2 rounded-xl text-green-600">
                    <Tag size={20} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-green-800 font-black text-sm uppercase">
                        {activeProductCoupon?.code}
                      </p>
                      {activeProductCoupon?.couponScope === "GLOBAL" &&
                      activeProductCoupon?.minPurchaseValue ? (
                        <span className="bg-green-200 text-green-800 text-[9px] font-black uppercase px-2 py-0.5 rounded-full whitespace-nowrap">
                          Válido acima de R${" "}
                          {Number(activeProductCoupon?.minPurchaseValue || 0)
                            .toFixed(2)
                            .replace(".", ",")}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-green-600 text-xs font-bold">
                      {activeProductCoupon?.discountType === "PERCENTAGE"
                        ? `${activeProductCoupon?.discountValue}% de desconto`
                        : `R$ ${activeProductCoupon?.discountValue?.toFixed(2)} de desconto`}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRemoveCoupon}
                  className="text-red-500 hover:bg-red-50 p-2 rounded-xl transition-colors"
                >
                  <Trash2 size={18} />
                </button>
              </div>
            )}
          </div>

          <div className="pt-10 border-t border-gray-50 space-y-6">
            {totalItemPromoDiscounts > 0 ? (
              <div className="space-y-2 px-1">
                <div className="flex justify-between items-center text-gray-400 font-bold">
                  <span>Subtotal Bruto (preço avulso)</span>
                  <span className="text-gray-500 line-through">R$ {grossSubtotal.toFixed(2).replace('.', ',')}</span>
                </div>
                <div className="flex justify-between items-center text-emerald-600 font-bold">
                  <span>Descontos de Volume / Kits</span>
                  <span>- R$ {totalItemPromoDiscounts.toFixed(2).replace('.', ',')}</span>
                </div>
                <div className="flex justify-between items-center text-gray-600 font-bold pt-1 border-t border-gray-100">
                  <span>Subtotal dos Produtos</span>
                  <span className="text-black font-black">R$ {subtotal.toFixed(2).replace('.', ',')}</span>
                </div>
              </div>
            ) : (
              <div className="flex justify-between items-center text-gray-400 font-bold px-1">
                <span>Subtotal</span>
                <span className="text-black">R$ {subtotal.toFixed(2).replace('.', ',')}</span>
              </div>
            )}
            {tenant?.deliverySettings?.enabled && (
              <div className="flex flex-col gap-1 px-1">
                <div className="flex justify-between items-center text-gray-400 font-bold">
                  <span>Taxa de Entrega</span>
                  {isCalculatingFee ? (
                     <span className="text-gray-500 flex items-center gap-2 text-sm">
                       <Loader2 size={14} className="animate-spin" /> Calculando...
                     </span>
                  ) : (
                    <span className={!isDeliveryPending && deliveryFee === 0 && !deliveryError ? "text-emerald-600 font-extrabold uppercase text-xs" : "text-black"}>
                      {deliveryError && deliveryMode === "delivery" ? (
                        <span className="text-red-500 text-xs">-</span>
                      ) : deliveryMode === "pickup" ? (
                        "Grátis (Retirada na loja)"
                      ) : isDeliveryPending ? (
                        <span className="text-amber-600 font-bold text-xs uppercase">A calcular</span>
                      ) : deliveryFee === -1 ? (
                        <span className="text-amber-600 font-bold text-xs uppercase">A combinar</span>
                      ) : deliveryFee === 0 ? "Grátis" : `R$ ${deliveryFee.toFixed(2)}`}
                    </span>
                  )}
                </div>
                {deliveryError && !isCalculatingFee && deliveryMode === "delivery" && (
                  <div className="text-red-500 text-xs flex items-center gap-1 font-medium mt-1">
                    <AlertTriangle size={12} /> {deliveryError}
                  </div>
                )}
              </div>
            )}
            {tenant?.deliverySettings?.enabled &&
              deliveryMode === "delivery" &&
              (tenant?.deliverySettings?.minOrderForFreeDelivery || 0) > 0 && (
                <div className="px-1">
                  {subtotal >= (tenant?.deliverySettings?.minOrderForFreeDelivery || 0) ? (
                    <div className="bg-emerald-50 border border-emerald-100/50 rounded-2xl p-4 flex items-start gap-3 animate-in fade-in">
                      <div className="text-emerald-600 mt-0.5 shrink-0">
                        <Truck size={18} />
                      </div>
                      <div className="text-xs text-emerald-800 font-bold leading-relaxed">
                        Parabéns! Você atingiu o valor mínimo de <strong>R$ {(tenant?.deliverySettings?.minOrderForFreeDelivery || 0).toFixed(2)}</strong> e ganhou <strong>Frete Grátis</strong> nesta compra! 🎉
                      </div>
                    </div>
                  ) : (
                    <div className="bg-blue-50 border border-blue-100/50 rounded-2xl p-4 flex items-start gap-3 animate-in fade-in">
                      <div className="text-blue-500 mt-0.5 shrink-0 animate-bounce">
                        <Truck size={18} />
                      </div>
                      <div className="text-xs text-blue-800 font-bold leading-relaxed flex-1">
                        Falta apenas <strong className="text-blue-600 text-sm">R$ {((tenant?.deliverySettings?.minOrderForFreeDelivery || 0) - subtotal).toFixed(2)}</strong> em produtos para você ganhar <strong className="text-emerald-600">Frete Grátis</strong>!
                        <div className="mt-2 w-full bg-blue-200/50 rounded-full h-1.5 overflow-hidden">
                           <div 
                             className="bg-blue-500 h-full transition-all duration-500" 
                             style={{ width: `${Math.min(100, (subtotal / (tenant?.deliverySettings?.minOrderForFreeDelivery || 1)) * 100)}%` }}
                           />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            {discount > 0 && (
              <div className="flex justify-between items-center text-green-500 font-bold px-1">
                <span>
                  Desconto (
                  {[activeGlobalCoupon?.code, activeProductCoupon?.code]
                    .filter(Boolean)
                    .join(", ")}
                  )
                </span>
                <span>- R$ {discount.toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between items-center py-6 px-8 bg-emerald-50 rounded-3xl border border-emerald-100">
              <span className="text-emerald-900 font-black text-lg">
                Total Final
              </span>
              <span className="text-emerald-600 font-black text-3xl tracking-tight">
                R$ {total.toFixed(2)}
              </span>
            </div>

            {hasControlledItems && !uploadedPrescriptionUrl && (
              <div className="bg-amber-50 border-2 border-amber-200 rounded-[2rem] p-6 flex gap-4 animate-pulse shadow-sm">
                <FileText className="text-amber-600 shrink-0 mt-0.5" size={24} />
                <div className="flex-1">
                  <p className="text-amber-900 font-black text-sm">
                    Falta anexar a Receita Médica!
                  </p>
                  <p className="text-amber-700 text-xs mt-1.5 leading-relaxed font-bold">
                    Seu carrinho contém medicamento(s) controlado(s). É obrigatório o envio da foto ou PDF da receita para prosseguir com a compra.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById("prescription-upload-section");
                      if (el) {
                        el.scrollIntoView({ behavior: "smooth", block: "center" });
                        el.classList.add("ring-4", "ring-amber-500", "ring-offset-2", "scale-[1.01]");
                        setTimeout(() => {
                          el.classList.remove("ring-4", "ring-amber-500", "ring-offset-2", "scale-[1.01]");
                        }, 3000);
                      }
                    }}
                    className="mt-3 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white font-black text-[11px] uppercase tracking-wider px-4 py-2 rounded-xl transition-all shadow-md shadow-amber-200 flex items-center gap-1.5"
                  >
                    Anexar Receita Agora →
                  </button>
                </div>
              </div>
            )}

            {tenant?.minimumOrderValue &&
            subtotal < (tenant?.minimumOrderValue || 0) ? (
              <div className="bg-red-50 border border-red-100 rounded-2xl p-4 flex items-start gap-3">
                <AlertTriangle
                  className="text-red-500 shrink-0 mt-0.5"
                  size={20}
                />
                <div>
                  <p className="text-red-800 font-bold text-sm">
                    Valor mínimo não atingido
                  </p>
                  <p className="text-red-600 text-xs mt-1">
                    O valor mínimo para entrega é de{" "}
                    <strong>R$ {(tenant?.minimumOrderValue || 0).toFixed(2)}</strong>.
                    Adicione mais{" "}
                    <strong>
                      R$ {((tenant?.minimumOrderValue || 0) - subtotal).toFixed(2)}
                    </strong>{" "}
                    em produtos para continuar.
                  </p>
                </div>
              </div>
            ) : null}

            {!tenant?.whatsappAutoSendOrder && (
              <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-2xl px-4 py-3 text-xs font-semibold text-emerald-900 leading-relaxed">
                ℹ️ Ao finalizar, seu WhatsApp abrirá com o pedido pronto. Lembre-se de tocar na seta verde <strong>ENVIAR (➤)</strong> para a farmácia receber.
              </div>
            )}

            <button
              onClick={handleFinish}
              disabled={
                isSubmitting ||
                isCalculatingFee ||
                !!deliveryError ||
                (!!tenant?.minimumOrderValue &&
                  subtotal < (tenant?.minimumOrderValue || 0))
              }
              className={`w-full py-6 rounded-[2.2rem] font-black text-xl flex items-center justify-center gap-4 shadow-2xl shadow-emerald-200 active:scale-95 transition-all ${
                isSubmitting ||
                isCalculatingFee ||
                !!deliveryError ||
                (!!tenant?.minimumOrderValue &&
                  subtotal < (tenant?.minimumOrderValue || 0))
                  ? "bg-gray-300 text-gray-500 cursor-not-allowed shadow-none"
                  : "bg-emerald-600 text-white hover:bg-emerald-700"
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="animate-spin" size={24} /> Enviando...
                </>
              ) : (
                <>
                  <Send size={24} /> Concluir no WhatsApp
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  MapPin,
  Store,
  Truck,
  CreditCard,
  Tag,
  AlertTriangle,
  Loader2,
  CheckCircle2,
  RefreshCw,
  Pill,
  FileText,
} from 'lucide-react';
import { toast } from 'sonner';
import { PharmacyConfig, PixPaymentMode } from '../types';
import {
  DEFAULT_PEC_LOYALTY_NAME,
  formatCpf,
  isValidCpf,
  sanitizeCpf,
} from '../utils/cpf';
import {
  calculateDeliveryFee,
  fetchRemoteDeliveryFee,
} from '../utils/deliveryFee';
import { ChatCartItem } from './ChatCatalogTab';

export interface ChatOrderDraft {
  items: ChatCartItem[];
  deliveryMode: 'delivery' | 'pickup';
  customerName: string;
  customerPhone: string;
  cep: string;
  address: string;
  addressNumber: string;
  complement: string;
  neighborhood: string;
  city: string;
  deliveryFee: string;
  deliveryFeeManualOverride: boolean;
  paymentMethod: 'Pix' | 'Cartão na Entrega' | 'Dinheiro';
  pixPaymentMode?: PixPaymentMode;
  changeFor: string;
  discountMode: 'none' | 'coupon' | 'manual';
  couponCode: string;
  appliedCoupon: {
    code: string;
    discountType: 'PERCENTAGE' | 'FIXED';
    discountValue: number;
  } | null;
  manualDiscountType: 'FIXED' | 'PERCENTAGE';
  manualDiscountValue: string;
  pecLoyaltyRequested: boolean;
  cpf: string;
  observation: string;
  sendWhatsappSummary: boolean;
  erpSellerCode?: string;
  sendToErpPresale?: boolean;
}

export const createEmptyChatOrderDraft = (
  customerName = '',
  customerPhone = ''
): ChatOrderDraft => ({
  items: [],
  deliveryMode: 'delivery',
  customerName,
  customerPhone,
  cep: '',
  address: '',
  addressNumber: '',
  complement: '',
  neighborhood: '',
  city: '',
  deliveryFee: '0.00',
  deliveryFeeManualOverride: false,
  paymentMethod: 'Pix',
  pixPaymentMode: 'pix_paid',
  changeFor: '',
  discountMode: 'none',
  couponCode: '',
  appliedCoupon: null,
  manualDiscountType: 'FIXED',
  manualDiscountValue: '',
  pecLoyaltyRequested: false,
  cpf: '',
  observation: '',
  sendWhatsappSummary: true,
  erpSellerCode: '',
  sendToErpPresale: true,
});

interface ChatCheckoutStoreConfig {
  storeName?: string;
  fullAddress?: string;
  deliverySettings?: any;
  pecLoyaltyEnabled?: boolean;
  pecLoyaltyName?: string;
  pecLoyaltyNotice?: string;
  pixKey?: string;
  pixKeyType?: string;
  erpPresaleEnabled?: boolean;
  operatorErpSellerCode?: string;
  isManager?: boolean;
  sellers?: Array<{
    id: string;
    name: string;
    role: string;
    erp_seller_code: string | null;
  }>;
}

interface ChatOrderTabProps {
  tenantId: string;
  tenant?: PharmacyConfig | null;
  conversation: any;
  draft: ChatOrderDraft;
  onUpdateDraft: (updater: (prev: ChatOrderDraft) => ChatOrderDraft) => void;
  onClearDraft: () => void;
  onGoToCatalogTab: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  onOrderSuccess: (
    order: any,
    meta: { whatsappSummarySent: boolean; whatsappError?: string }
  ) => void;
}

const formatBRL = (val: number): string =>
  (Number(val) || 0).toFixed(2).replace('.', ',');

const formatCepInput = (raw: string): string => {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
};

const computePreviewLineTotal = (item: ChatCartItem): number => {
  const { product, quantity } = item;
  const unitEff = Number(product.effective_price ?? product.price) || 0;
  const baseUnit = Number(product.price) || unitEff;

  if (
    product.promotion_type === 'BUY_X_PAY_Y' &&
    product.buy_x &&
    product.pay_y &&
    product.buy_x > 0
  ) {
    const sets = Math.floor(quantity / product.buy_x);
    const rem = quantity % product.buy_x;
    return Number((sets * product.pay_y * baseUnit + rem * baseUnit).toFixed(2));
  }

  if (
    product.promotion_type === 'DISCOUNT_ON_QTY' &&
    product.discount_qty_threshold &&
    quantity >= product.discount_qty_threshold &&
    product.discount_qty_percentage
  ) {
    return Number(
      (baseUnit * quantity * (1 - product.discount_qty_percentage / 100)).toFixed(2)
    );
  }

  return Number((unitEff * quantity).toFixed(2));
};

export const ChatOrderTab: React.FC<ChatOrderTabProps> = ({
  tenantId,
  tenant,
  conversation,
  draft,
  onUpdateDraft,
  onClearDraft,
  onGoToCatalogTab,
  getAuthHeaders,
  onOrderSuccess,
}) => {
  const [storeConfig, setStoreConfig] = useState<ChatCheckoutStoreConfig | null>(null);
  const [savedAddress, setSavedAddress] = useState<any | null>(null);
  const [isLoadingContext, setIsLoadingContext] = useState(false);
  const [isLookingUpCep, setIsLookingUpCep] = useState(false);
  const [isCalculatingFee, setIsCalculatingFee] = useState(false);
  const [feeNote, setFeeNote] = useState<string | null>(null);
  const [feeNoteIsError, setFeeNoteIsError] = useState(false);
  const [isValidatingCoupon, setIsValidatingCoupon] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const lastCepFetchedRef = useRef<string>('');
  const autoCalcTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const calcRequestSeqRef = useRef<number>(0);
  const latestDraftRef = useRef<ChatOrderDraft>(draft);
  latestDraftRef.current = draft;
  const latestSubtotalRef = useRef<number>(0);
  const latestDeliverySettingsRef = useRef<any>(null);
  const contextCacheRef = useRef<
    Map<string, { lastAddress: any; storeConfig: ChatCheckoutStoreConfig | null }>
  >(new Map());

  const conversationId = conversation?.id ? String(conversation.id) : '';
  const contactPhone = String(
    draft.customerPhone || conversation?.contact?.phone_number || ''
  );

  // Carrega configurações da loja + último endereço salvo do cliente
  useEffect(() => {
    if (!tenantId || tenantId === 'tenant-id' || !conversationId) return;
    const cleanPhone = String(conversation?.contact?.phone_number || '').replace(/\D/g, '');
    const cacheKey = `${tenantId}:${cleanPhone || conversationId}`;
    const cached = contextCacheRef.current.get(cacheKey);
    if (cached) {
      setStoreConfig(cached.storeConfig);
      setSavedAddress(cached.lastAddress);
      return;
    }

    let cancelled = false;
    const loadContext = async () => {
      setIsLoadingContext(true);
      try {
        const headers = await getAuthHeaders();
        const params = new URLSearchParams({
          tenantId,
          phone: cleanPhone,
        });
        const res = await fetch(`/api/v1/chat/customer-checkout-context?${params.toString()}`, {
          headers,
        });
        if (cancelled) return;
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          const nextCfg = json.storeConfig || null;
          const nextAddr = json.lastAddress || null;
          contextCacheRef.current.set(cacheKey, {
            lastAddress: nextAddr,
            storeConfig: nextCfg,
          });
          setStoreConfig(nextCfg);
          setSavedAddress(nextAddr);
        }
      } catch (_) {
      } finally {
        if (!cancelled) setIsLoadingContext(false);
      }
    };

    loadContext();
    return () => {
      cancelled = true;
    };
  }, [tenantId, conversationId, conversation?.contact?.phone_number]);

  const itemsSubtotal = useMemo(() => {
    return Number(
      draft.items.reduce((sum, item) => sum + computePreviewLineTotal(item), 0).toFixed(2)
    );
  }, [draft.items]);
  latestSubtotalRef.current = itemsSubtotal;

  const effectiveDeliverySettings = useMemo(
    () => storeConfig?.deliverySettings || tenant?.deliverySettings || null,
    [storeConfig?.deliverySettings, tenant?.deliverySettings]
  );
  latestDeliverySettingsRef.current = effectiveDeliverySettings;

  const activeNeighborhoodSuggestions = useMemo(() => {
    const dType =
      effectiveDeliverySettings?.delivery_fee_type ||
      effectiveDeliverySettings?.type ||
      'fixed';
    if (!effectiveDeliverySettings?.enabled || dType !== 'neighborhood') {
      return [] as Array<{ name: string; fee?: number }>;
    }
    return (effectiveDeliverySettings?.neighborhoods || []).filter(
      (n: any) => n && n.active !== false && String(n.name || '').trim().length > 0
    );
  }, [effectiveDeliverySettings]);

  const neighborhoodDatalistId = useMemo(
    () => `chat-order-neighborhoods-${conversationId || 'default'}`,
    [conversationId]
  );

  const hasPrescriptionItem = useMemo(
    () => draft.items.some((i) => Boolean(i.product.requires_prescription)),
    [draft.items]
  );

  const effectivePecEnabled = Boolean(
    storeConfig?.pecLoyaltyEnabled ??
      tenant?.pecLoyaltyEnabled ??
      tenant?.pec_loyalty_enabled ??
      false
  );
  const effectivePecName =
    storeConfig?.pecLoyaltyName ||
    tenant?.pecLoyaltyName ||
    tenant?.pec_loyalty_name ||
    DEFAULT_PEC_LOYALTY_NAME;
  const effectivePecNotice =
    storeConfig?.pecLoyaltyNotice ||
    tenant?.pecLoyaltyNotice ||
    tenant?.pec_loyalty_notice ||
    '';

  const effectiveErpPresaleEnabled = Boolean(
    storeConfig?.erpPresaleEnabled ??
      tenant?.erpPresaleEnabled ??
      tenant?.erp_presale_enabled ??
      false
  );

  const erpSellersDatalistId = useMemo(
    () => `chat-erp-sellers-${conversationId || 'default'}`,
    [conversationId]
  );

  // Auto-preenche o código do vendedor ERP do operador logado quando disponível
  useEffect(() => {
    if (!effectiveErpPresaleEnabled) return;
    const opCode = String(storeConfig?.operatorErpSellerCode || '').trim();
    if (opCode && !String(latestDraftRef.current.erpSellerCode || '').trim()) {
      onUpdateDraft((prev) => ({
        ...prev,
        erpSellerCode: prev.erpSellerCode?.trim() ? prev.erpSellerCode : opCode,
        sendToErpPresale: prev.sendToErpPresale ?? true,
      }));
    }
  }, [effectiveErpPresaleEnabled, storeConfig?.operatorErpSellerCode]);

  const discountAmount = useMemo(() => {
    if (draft.discountMode === 'coupon' && draft.appliedCoupon) {
      const val = Number(draft.appliedCoupon.discountValue) || 0;
      if (draft.appliedCoupon.discountType === 'PERCENTAGE') {
        return Number(((itemsSubtotal * Math.min(100, Math.max(0, val))) / 100).toFixed(2));
      }
      return Number(Math.min(itemsSubtotal, Math.max(0, val)).toFixed(2));
    }
    if (draft.discountMode === 'manual') {
      const val = Number(String(draft.manualDiscountValue || '').replace(',', '.')) || 0;
      if (val <= 0) return 0;
      if (draft.manualDiscountType === 'PERCENTAGE') {
        return Number(((itemsSubtotal * Math.min(100, Math.max(0, val))) / 100).toFixed(2));
      }
      return Number(Math.min(itemsSubtotal, Math.max(0, val)).toFixed(2));
    }
    return 0;
  }, [
    draft.discountMode,
    draft.appliedCoupon,
    draft.manualDiscountType,
    draft.manualDiscountValue,
    itemsSubtotal,
  ]);

  const numericDeliveryFee = useMemo(() => {
    if (draft.deliveryMode === 'pickup') return 0;
    const parsed = Number(String(draft.deliveryFee || '0').replace(',', '.'));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }, [draft.deliveryMode, draft.deliveryFee]);

  const grandTotal = useMemo(() => {
    return Math.max(0, Number((itemsSubtotal - discountAmount + numericDeliveryFee).toFixed(2)));
  }, [itemsSubtotal, discountAmount, numericDeliveryFee]);

  const calculateDeliveryFeeAuto = async (
    opts: { force?: boolean; draftOverride?: Partial<ChatOrderDraft> } = {}
  ) => {
    if (autoCalcTimerRef.current) {
      clearTimeout(autoCalcTimerRef.current);
      autoCalcTimerRef.current = null;
    }

    const currentDraft: ChatOrderDraft = {
      ...latestDraftRef.current,
      ...(opts.draftOverride || {}),
    };
    const currentSubtotal = latestSubtotalRef.current;
    const dSettings = latestDeliverySettingsRef.current;

    if (currentDraft.deliveryMode !== 'delivery') return;
    if (currentDraft.items.length === 0) return;
    if (!opts.force && currentDraft.deliveryFeeManualOverride) return;
    if (!tenantId || tenantId === 'tenant-id') return;

    if (!dSettings && !opts.force) return;

    const syncResult = dSettings
      ? calculateDeliveryFee({
          deliverySettings: dSettings,
          deliveryMode: currentDraft.deliveryMode,
          subtotal: currentSubtotal,
          neighborhood: currentDraft.neighborhood,
          address: currentDraft.address,
          addressNumber: currentDraft.addressNumber,
          city: currentDraft.city,
          cep: currentDraft.cep,
        })
      : {
          fee: 0,
          isFreeDelivery: false,
          requiresRemoteDistance: true,
          isAddressIncomplete:
            !currentDraft.address.trim() ||
            !currentDraft.neighborhood.trim() ||
            !currentDraft.city.trim(),
          fullAddress: `${currentDraft.address.trim()}, ${
            currentDraft.addressNumber.trim() || 'S/N'
          } - ${currentDraft.neighborhood.trim()}, ${currentDraft.city.trim()} ${
            currentDraft.cep.trim() ? `- CEP: ${currentDraft.cep.trim()}` : ''
          }`,
        };

    if (!syncResult.requiresRemoteDistance) {
      if (syncResult.isAddressIncomplete) {
        if (opts.force) {
          const msg = syncResult.note || 'Informe o bairro para calcular a taxa da loja.';
          setFeeNote(msg);
          setFeeNoteIsError(true);
          toast.info(msg);
        } else {
          setFeeNote(syncResult.note || null);
          setFeeNoteIsError(false);
        }
        return;
      }

      if (syncResult.error) {
        onUpdateDraft((p) => ({
          ...p,
          deliveryFee: '0.00',
          deliveryFeeManualOverride: false,
        }));
        setFeeNote(syncResult.error);
        setFeeNoteIsError(true);
        if (opts.force) {
          toast.warning(syncResult.error);
        }
        return;
      }

      onUpdateDraft((p) => ({
        ...p,
        deliveryFee: syncResult.fee.toFixed(2),
        deliveryFeeManualOverride: false,
      }));
      setFeeNote(syncResult.note || 'Taxa calculada pelas regras da loja');
      setFeeNoteIsError(false);
      return;
    }

    if (syncResult.isAddressIncomplete) {
      if (opts.force) {
        const msg = 'Preencha Rua, Bairro e Cidade para calcular a taxa por distância.';
        setFeeNote(msg);
        setFeeNoteIsError(true);
        toast.info(msg);
      } else {
        setFeeNote(syncResult.note || null);
        setFeeNoteIsError(false);
      }
      return;
    }

    const reqId = ++calcRequestSeqRef.current;
    setIsCalculatingFee(true);
    setFeeNote(null);
    setFeeNoteIsError(false);

    try {
      const json = await fetchRemoteDeliveryFee({
        tenantId,
        fullAddress: syncResult.fullAddress || '',
        subtotal: currentSubtotal,
        addressParts: {
          street: currentDraft.address.trim(),
          number: currentDraft.addressNumber.trim(),
          neighborhood: currentDraft.neighborhood.trim(),
          city: currentDraft.city.trim(),
          cep: currentDraft.cep.trim(),
        },
      });

      if (reqId !== calcRequestSeqRef.current) return;

      if (json.success || json.fallback) {
        if (Number(json.fee) === -1) {
          onUpdateDraft((p) => ({
            ...p,
            deliveryFee: '0.00',
            deliveryFeeManualOverride: false,
          }));
          setFeeNote('Frete a combinar — informe o valor manualmente se necessário');
          setFeeNoteIsError(true);
          if (opts.force) {
            toast.info('Frete a combinar para este endereço.');
          }
          return;
        }

        const feeVal = Math.max(0, Number(json.fee) || 0);
        onUpdateDraft((p) => ({
          ...p,
          deliveryFee: feeVal.toFixed(2),
          deliveryFeeManualOverride: false,
        }));
        if (json.isFreeDelivery) {
          setFeeNote('Frete grátis pelas regras da loja');
        } else if (json.neighborhood) {
          setFeeNote(`Taxa automática (${json.neighborhood})`);
        } else if (typeof json.distanceKm === 'number' && json.distanceKm > 0) {
          setFeeNote(`Taxa automática (${json.distanceKm.toFixed(1)} km)`);
        } else {
          setFeeNote('Taxa calculada pelas regras da loja');
        }
        setFeeNoteIsError(false);
      } else {
        const errMsg = json.message || 'Não foi possível calcular a taxa para este endereço.';
        setFeeNote(errMsg);
        setFeeNoteIsError(true);
        if (opts.force) {
          toast.warning(errMsg);
        }
      }
    } catch (err: any) {
      if (reqId !== calcRequestSeqRef.current) return;
      const errMsg = err?.message || 'Erro ao calcular taxa de entrega.';
      setFeeNote(errMsg);
      setFeeNoteIsError(true);
      if (opts.force) {
        toast.error(errMsg);
      }
    } finally {
      if (reqId === calcRequestSeqRef.current) {
        setIsCalculatingFee(false);
      }
    }
  };

  // Auto-calcula taxa de entrega quando endereço/CEP/bairro/subtotal/modalidade mudam (preservando ajuste manual)
  useEffect(() => {
    if (
      draft.deliveryMode !== 'delivery' ||
      draft.items.length === 0 ||
      draft.deliveryFeeManualOverride
    ) {
      return;
    }

    if (autoCalcTimerRef.current) {
      clearTimeout(autoCalcTimerRef.current);
    }

    autoCalcTimerRef.current = setTimeout(() => {
      autoCalcTimerRef.current = null;
      void calculateDeliveryFeeAuto({ force: false });
    }, 350);

    return () => {
      if (autoCalcTimerRef.current) {
        clearTimeout(autoCalcTimerRef.current);
        autoCalcTimerRef.current = null;
      }
    };
  }, [
    tenantId,
    draft.deliveryMode,
    draft.cep,
    draft.address,
    draft.addressNumber,
    draft.neighborhood,
    draft.city,
    draft.items.length,
    draft.deliveryFeeManualOverride,
    itemsSubtotal,
    effectiveDeliverySettings,
  ]);

  const handleAddressFieldBlur = () => {
    if (latestDraftRef.current.deliveryMode !== 'delivery') return;
    if (latestDraftRef.current.deliveryFeeManualOverride) return;
    void calculateDeliveryFeeAuto({ force: false });
  };

  const handleUseLastAddress = async () => {
    const cleanPhone = String(contactPhone || '').replace(/\D/g, '');
    if (savedAddress) {
      const nextPatch: Partial<ChatOrderDraft> = {
        deliveryMode: 'delivery',
        cep: formatCepInput(savedAddress.cep || ''),
        address: savedAddress.street || '',
        addressNumber: savedAddress.number || '',
        complement: savedAddress.complement || '',
        neighborhood: savedAddress.neighborhood || '',
        city: savedAddress.city || '',
        deliveryFeeManualOverride: false,
      };
      onUpdateDraft((prev) => ({
        ...prev,
        ...nextPatch,
        customerName: prev.customerName || savedAddress.customer_name || '',
      }));
      toast.success('Último endereço cadastrado preenchido!');
      void calculateDeliveryFeeAuto({ force: false, draftOverride: nextPatch });
      return;
    }

    if (cleanPhone.length < 10) {
      toast.error('Telefone inválido para consultar histórico de entrega.');
      return;
    }

    setIsLoadingContext(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/chat/customer-checkout-context?tenantId=${encodeURIComponent(tenantId)}&phone=${encodeURIComponent(cleanPhone)}`,
        { headers }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.lastAddress) {
        const addr = json.lastAddress;
        setSavedAddress(addr);
        const nextPatch: Partial<ChatOrderDraft> = {
          deliveryMode: 'delivery',
          cep: formatCepInput(addr.cep || ''),
          address: addr.street || '',
          addressNumber: addr.number || '',
          complement: addr.complement || '',
          neighborhood: addr.neighborhood || '',
          city: addr.city || '',
          deliveryFeeManualOverride: false,
        };
        onUpdateDraft((prev) => ({
          ...prev,
          ...nextPatch,
          customerName: prev.customerName || addr.customer_name || '',
        }));
        toast.success('Último endereço cadastrado preenchido!');
        void calculateDeliveryFeeAuto({ force: false, draftOverride: nextPatch });
      } else {
        toast.info('Nenhum endereço anterior encontrado para este WhatsApp.');
      }
    } catch (_) {
      toast.error('Erro ao buscar histórico de endereço.');
    } finally {
      setIsLoadingContext(false);
    }
  };

  const handleCepChange = async (rawVal: string) => {
    const formatted = formatCepInput(rawVal);
    onUpdateDraft((prev) => ({
      ...prev,
      cep: formatted,
      deliveryFeeManualOverride: false,
    }));

    const digits = formatted.replace(/\D/g, '');
    if (digits.length === 8 && lastCepFetchedRef.current !== digits) {
      lastCepFetchedRef.current = digits;
      setIsLookingUpCep(true);
      try {
        const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
        const data = await res.json().catch(() => null);
        if (data && !data.erro) {
          const cur = latestDraftRef.current;
          const nextAddress = data.logradouro || cur.address;
          const nextNeighborhood = data.bairro || cur.neighborhood;
          const nextCity = data.localidade
            ? data.uf
              ? `${data.localidade} - ${data.uf}`
              : data.localidade
            : cur.city;
          onUpdateDraft((prev) => ({
            ...prev,
            cep: formatted,
            address: data.logradouro || prev.address,
            neighborhood: data.bairro || prev.neighborhood,
            city: data.localidade
              ? data.uf
                ? `${data.localidade} - ${data.uf}`
                : data.localidade
              : prev.city,
            deliveryFeeManualOverride: false,
          }));
          void calculateDeliveryFeeAuto({
            force: false,
            draftOverride: {
              cep: formatted,
              address: nextAddress,
              neighborhood: nextNeighborhood,
              city: nextCity,
              deliveryFeeManualOverride: false,
            },
          });
        }
      } catch (_) {
        lastCepFetchedRef.current = '';
      } finally {
        setIsLookingUpCep(false);
      }
    }
  };

  const handleApplyCoupon = async () => {
    const cleanCode = draft.couponCode.trim().toUpperCase();
    if (!cleanCode) return;
    setIsValidatingCoupon(true);
    try {
      const res = await fetch('/api/coupons/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant_id: tenantId, code: cleanCode }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.coupon) {
        toast.error(json?.message || 'Cupom inválido ou expirado.');
        return;
      }
      const c = json.coupon;
      if (c.minPurchaseValue && itemsSubtotal < Number(c.minPurchaseValue)) {
        toast.error(
          `Este cupom exige pedido mínimo de R$ ${formatBRL(Number(c.minPurchaseValue))}.`
        );
        return;
      }
      onUpdateDraft((prev) => ({
        ...prev,
        discountMode: 'coupon',
        couponCode: c.code,
        appliedCoupon: {
          code: c.code,
          discountType: c.discountType === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED',
          discountValue: Number(c.discountValue) || 0,
        },
      }));
      toast.success(`Cupom ${c.code} aplicado!`);
    } catch (_) {
      toast.error('Erro ao validar cupom.');
    } finally {
      setIsValidatingCoupon(false);
    }
  };

  const handleUpdateQty = (productId: string, delta: number) => {
    onUpdateDraft((prev) => {
      const updated = prev.items
        .map((it) => {
          if (it.product.id !== productId) return it;
          const nextQty = it.quantity + delta;
          if (nextQty <= 0) return null;
          if (nextQty > it.product.stock) {
            toast.warning(`Estoque máximo disponível: ${it.product.stock} un.`);
            return it;
          }
          return { ...it, quantity: nextQty };
        })
        .filter(Boolean) as ChatCartItem[];
      return { ...prev, items: updated, deliveryFeeManualOverride: false };
    });
  };

  const handleRemoveItem = (productId: string) => {
    onUpdateDraft((prev) => ({
      ...prev,
      items: prev.items.filter((it) => it.product.id !== productId),
      deliveryFeeManualOverride: false,
    }));
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (draft.items.length === 0) {
      toast.error('Adicione ao menos 1 produto do catálogo antes de fechar o pedido.');
      return;
    }

    const cleanPhone = String(draft.customerPhone || '').replace(/\D/g, '');
    if (!draft.customerName.trim() || cleanPhone.length < 10) {
      toast.error('Informe o nome e WhatsApp válido do cliente.');
      return;
    }

    if (draft.deliveryMode === 'delivery') {
      if (!draft.address.trim() || !draft.neighborhood.trim() || !draft.city.trim()) {
        toast.error('Preencha Rua, Bairro e Cidade para entrega.');
        return;
      }
    }

    if (effectivePecEnabled && draft.pecLoyaltyRequested) {
      const cleanCpf = sanitizeCpf(draft.cpf);
      if (cleanCpf.length !== 11 || !isValidCpf(cleanCpf)) {
        toast.error('Informe um CPF válido (11 dígitos) para aplicar o Clube Fidelidade / PEC.');
        return;
      }
    }

    const shouldSendErpPresale = Boolean(
      effectiveErpPresaleEnabled && draft.sendToErpPresale !== false
    );
    const resolvedErpSellerCode = effectiveErpPresaleEnabled
      ? String(draft.erpSellerCode || storeConfig?.operatorErpSellerCode || '').trim()
      : '';

    if (shouldSendErpPresale && !resolvedErpSellerCode) {
      toast.error('Informe o Código de Vendedor (ERP) para enviar à Pré-Venda do ERP.');
      return;
    }

    setIsSubmitting(true);
    try {
      const headers = await getAuthHeaders();
      const manualVal = Number(String(draft.manualDiscountValue || '').replace(',', '.')) || 0;

      const res = await fetch('/api/v1/chat/orders', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tenantId,
          conversationId,
          items: draft.items.map((it) => ({
            productId: it.product.id,
            quantity: it.quantity,
          })),
          deliveryMode: draft.deliveryMode,
          customer: {
            name: draft.customerName.trim(),
            phone: draft.customerPhone.trim(),
            cep: draft.cep.trim(),
            address: draft.address.trim(),
            addressNumber: draft.addressNumber.trim(),
            complement: draft.complement.trim(),
            neighborhood: draft.neighborhood.trim(),
            city: draft.city.trim(),
            paymentMethod: draft.paymentMethod,
            pixPaymentMode:
              draft.paymentMethod === 'Pix'
                ? draft.pixPaymentMode || 'pix_paid'
                : undefined,
            changeFor: draft.paymentMethod === 'Dinheiro' ? draft.changeFor.trim() : undefined,
            pecLoyaltyRequested: effectivePecEnabled ? draft.pecLoyaltyRequested : false,
            cpf:
              effectivePecEnabled && draft.pecLoyaltyRequested
                ? sanitizeCpf(draft.cpf)
                : undefined,
          },
          deliveryFee: draft.deliveryMode === 'pickup' ? 0 : numericDeliveryFee,
          couponCode:
            draft.discountMode === 'coupon' && draft.appliedCoupon
              ? draft.appliedCoupon.code
              : undefined,
          manualDiscount:
            draft.discountMode === 'manual' && manualVal > 0
              ? { type: draft.manualDiscountType, value: manualVal }
              : undefined,
          observation: draft.observation.trim() || undefined,
          sendWhatsappSummary: draft.sendWhatsappSummary,
          ...(effectiveErpPresaleEnabled
            ? {
                erpSellerCode: resolvedErpSellerCode || undefined,
                sendToErpPresale: shouldSendErpPresale,
              }
            : {}),
        }),
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.error || 'Não foi possível finalizar o pedido.');
        return;
      }

      onClearDraft();
      onOrderSuccess(json.order, {
        whatsappSummarySent: Boolean(json.whatsappSummarySent),
        whatsappError: json.whatsappError,
      });
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao fechar pedido.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (draft.items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-center py-10 px-4 bg-gray-50 rounded-xl border border-gray-100 space-y-3">
        <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
          <ShoppingCart className="w-6 h-6" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-bold text-gray-800">Carrinho vazio para este cliente</p>
          <p className="text-xs text-gray-500">
            Busque produtos na aba Catálogo e adicione ao pedido para fechar a venda direto pelo chat.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToCatalogTab}
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
        >
          <Pill className="w-3.5 h-3.5" />
          Ir para o Catálogo
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmitOrder} className="space-y-4 pb-4">
      {/* 1. Itens do Pedido */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-black uppercase tracking-wider text-gray-500">
            Itens ({draft.items.reduce((s, i) => s + i.quantity, 0)})
          </h3>
          <button
            type="button"
            onClick={onGoToCatalogTab}
            className="text-[11px] font-bold text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Adicionar mais produtos
          </button>
        </div>

        <div className="space-y-2">
          {draft.items.map(({ product, quantity }) => {
            const lineTotal = computePreviewLineTotal({ product, quantity });
            return (
              <div
                key={product.id}
                className="p-2.5 rounded-xl border border-gray-200 bg-white space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-gray-900 leading-snug line-clamp-2">
                      {product.name}
                    </p>
                    <p className="text-[10px] text-gray-500 mt-0.5">
                      R$ {formatBRL(product.effective_price)} un
                      {product.promo_badge ? ` • ${product.promo_badge}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveItem(product.id)}
                    title="Remover item"
                    className="p-1 text-gray-400 hover:text-red-600 rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                  <div className="flex items-center gap-1 bg-gray-50 border border-gray-200 rounded-lg px-1 py-0.5">
                    <button
                      type="button"
                      onClick={() => handleUpdateQty(product.id, -1)}
                      className="p-1 text-gray-600 hover:bg-gray-200 rounded cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="text-xs font-black text-gray-800 px-1.5">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      disabled={quantity >= product.stock}
                      onClick={() => handleUpdateQty(product.id, 1)}
                      className="p-1 text-gray-600 hover:bg-gray-200 rounded disabled:opacity-40 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                  <span className="text-xs font-black text-emerald-700">
                    R$ {formatBRL(lineTotal)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {hasPrescriptionItem && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-[11px] text-rose-800">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>
              <strong>Exige Receita (SNGPC):</strong> confirme o recebimento/retenção da receita médica antes de despachar.
            </span>
          </div>
        )}
      </div>

      {/* 2. Modalidade de Entrega */}
      <div className="space-y-2">
        <h3 className="text-[11px] font-black uppercase tracking-wider text-gray-500">
          Entrega / Retirada
        </h3>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() =>
              onUpdateDraft((p) => ({
                ...p,
                deliveryMode: 'delivery',
                deliveryFeeManualOverride: false,
              }))
            }
            className={`py-2 px-2.5 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              draft.deliveryMode === 'delivery'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            Entrega
          </button>
          <button
            type="button"
            onClick={() => {
              setFeeNote(null);
              setFeeNoteIsError(false);
              onUpdateDraft((p) => ({
                ...p,
                deliveryMode: 'pickup',
                deliveryFee: '0.00',
              }));
            }}
            className={`py-2 px-2.5 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              draft.deliveryMode === 'pickup'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
            }`}
          >
            <Store className="w-3.5 h-3.5" />
            Retirar na Loja
          </button>
        </div>
      </div>

      {/* 3. Dados do Cliente e Endereço */}
      <div className="space-y-2.5 bg-gray-50/80 p-3 rounded-xl border border-gray-200">
        <div className="grid grid-cols-1 gap-2">
          <div>
            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
              Nome do Cliente *
            </label>
            <input
              type="text"
              required
              value={draft.customerName}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, customerName: e.target.value }))
              }
              placeholder="Nome completo"
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
              WhatsApp *
            </label>
            <input
              type="text"
              required
              value={draft.customerPhone}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, customerPhone: e.target.value }))
              }
              placeholder="(00) 00000-0000"
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        </div>

        {draft.deliveryMode === 'delivery' ? (
          <div className="space-y-2 pt-1 border-t border-gray-200">
            <button
              type="button"
              disabled={isLoadingContext}
              onClick={handleUseLastAddress}
              className="w-full py-1.5 px-2.5 rounded-lg text-[11px] font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
            >
              {isLoadingContext ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <MapPin className="w-3.5 h-3.5" />
              )}
              {savedAddress
                ? 'Usar último endereço cadastrado'
                : 'Buscar último endereço cadastrado'}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                  CEP {isLookingUpCep && '(buscando...)'}
                </label>
                <input
                  type="text"
                  value={draft.cep}
                  onChange={(e) => handleCepChange(e.target.value)}
                  onBlur={handleAddressFieldBlur}
                  placeholder="00000-000"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                  Nº
                </label>
                <input
                  type="text"
                  value={draft.addressNumber}
                  onChange={(e) =>
                    onUpdateDraft((p) => ({
                      ...p,
                      addressNumber: e.target.value,
                      deliveryFeeManualOverride: false,
                    }))
                  }
                  onBlur={handleAddressFieldBlur}
                  placeholder="Ex: 120"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                Rua / Avenida *
              </label>
              <input
                type="text"
                required
                value={draft.address}
                onChange={(e) =>
                  onUpdateDraft((p) => ({
                    ...p,
                    address: e.target.value,
                    deliveryFeeManualOverride: false,
                  }))
                }
                onBlur={handleAddressFieldBlur}
                placeholder="Logradouro"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                Complemento / Ponto de Ref.
              </label>
              <input
                type="text"
                value={draft.complement}
                onChange={(e) =>
                  onUpdateDraft((p) => ({ ...p, complement: e.target.value }))
                }
                placeholder="Apto, bloco, casa..."
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                  Bairro *
                </label>
                <input
                  type="text"
                  required
                  list={activeNeighborhoodSuggestions.length > 0 ? neighborhoodDatalistId : undefined}
                  value={draft.neighborhood}
                  onChange={(e) =>
                    onUpdateDraft((p) => ({
                      ...p,
                      neighborhood: e.target.value,
                      deliveryFeeManualOverride: false,
                    }))
                  }
                  onBlur={handleAddressFieldBlur}
                  placeholder="Bairro"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                {activeNeighborhoodSuggestions.length > 0 && (
                  <datalist id={neighborhoodDatalistId}>
                    {activeNeighborhoodSuggestions.map((n: any, idx: number) => (
                      <option key={n.id || `${n.name}-${idx}`} value={n.name} />
                    ))}
                  </datalist>
                )}
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
                  Cidade *
                </label>
                <input
                  type="text"
                  required
                  value={draft.city}
                  onChange={(e) =>
                    onUpdateDraft((p) => ({
                      ...p,
                      city: e.target.value,
                      deliveryFeeManualOverride: false,
                    }))
                  }
                  onBlur={handleAddressFieldBlur}
                  placeholder="Cidade"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>

            {/* Taxa de Entrega */}
            <div className="pt-1 border-t border-gray-200">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase">
                  Taxa de Entrega (R$)
                </label>
                <button
                  type="button"
                  disabled={isCalculatingFee}
                  onClick={() => void calculateDeliveryFeeAuto({ force: true })}
                  className="text-[10px] font-bold text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${isCalculatingFee ? 'animate-spin' : ''}`} />
                  {isCalculatingFee ? 'Recalculando...' : 'Recalcular'}
                </button>
              </div>
              <input
                type="number"
                min="0"
                step="0.01"
                value={draft.deliveryFee}
                onChange={(e) => {
                  setFeeNote('Valor ajustado manualmente pelo atendente');
                  setFeeNoteIsError(false);
                  onUpdateDraft((p) => ({
                    ...p,
                    deliveryFee: e.target.value,
                    deliveryFeeManualOverride: true,
                  }));
                }}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              {feeNote && (
                <p
                  className={`text-[10px] mt-0.5 font-medium ${
                    feeNoteIsError ? 'text-amber-700' : 'text-gray-500'
                  }`}
                >
                  {feeNote}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800">
            <strong>Retirada no Balcão</strong>
            {storeConfig?.fullAddress || tenant?.fullAddress ? (
              <p className="mt-0.5 text-[10px] text-emerald-700">
                {storeConfig?.fullAddress || tenant?.fullAddress}
              </p>
            ) : null}
          </div>
        )}
      </div>

      {/* 4. Pagamento */}
      <div className="space-y-2">
        <h3 className="text-[11px] font-black uppercase tracking-wider text-gray-500 flex items-center gap-1">
          <CreditCard className="w-3.5 h-3.5" /> Pagamento
        </h3>
        <div className="grid grid-cols-3 gap-1.5">
          {(['Pix', 'Cartão na Entrega', 'Dinheiro'] as const).map((method) => (
            <button
              key={method}
              type="button"
              onClick={() =>
                onUpdateDraft((p) => ({
                  ...p,
                  paymentMethod: method,
                  ...(method === 'Pix' && !p.pixPaymentMode ? { pixPaymentMode: 'pix_paid' } : {}),
                }))
              }
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                draft.paymentMethod === method
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
              }`}
            >
              {method === 'Cartão na Entrega' ? 'Cartão' : method}
            </button>
          ))}
        </div>

        {draft.paymentMethod === 'Pix' && (() => {
          const activePixMode: PixPaymentMode = draft.pixPaymentMode || 'pix_paid';
          return (
            <div className="space-y-1.5 pt-0.5">
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-gray-100 border border-gray-200">
                <button
                  type="button"
                  onClick={() => onUpdateDraft((p) => ({ ...p, pixPaymentMode: 'pix_paid' }))}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-black transition-all cursor-pointer flex items-center justify-center gap-1 ${
                    activePixMode === 'pix_paid'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                  }`}
                >
                  <span>✓ Já fez o Pix (Pago)</span>
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateDraft((p) => ({ ...p, pixPaymentMode: 'pix_on_delivery' }))}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-black transition-all cursor-pointer flex items-center justify-center gap-1 ${
                    activePixMode === 'pix_on_delivery'
                      ? 'bg-amber-500 text-white shadow-xs'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                  }`}
                >
                  <span>🛵 Pix na entrega (Cobrar)</span>
                </button>
              </div>

              <div
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold flex items-center justify-between ${
                  activePixMode === 'pix_on_delivery'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                <span>
                  {activePixMode === 'pix_on_delivery'
                    ? '🛵 Motoboy será avisado para COBRAR o Pix na entrega.'
                    : '✓ Pedido marcado como PIX PAGO (motoboy não cobra).'}
                </span>
              </div>

              {storeConfig?.pixKey && (
                <div className="p-2 rounded-lg bg-emerald-50/70 border border-emerald-200 text-[11px] text-emerald-900">
                  <span className="font-bold">Chave Pix da loja: </span>
                  <span className="font-mono break-all">{storeConfig.pixKey}</span>
                </div>
              )}
            </div>
          );
        })()}

        {draft.paymentMethod === 'Dinheiro' && (
          <div>
            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5">
              Troco para (R$)
            </label>
            <input
              type="text"
              value={draft.changeFor}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, changeFor: e.target.value }))
              }
              placeholder="Ex: 50,00 ou Não precisa"
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        )}
      </div>

      {/* 5. Cupom ou Desconto */}
      <div className="space-y-2 p-2.5 rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-black uppercase tracking-wider text-gray-500 flex items-center gap-1">
            <Tag className="w-3 h-3" /> Desconto / Cupom
          </span>
          <div className="flex gap-1">
            {(['none', 'coupon', 'manual'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() =>
                  onUpdateDraft((p) => ({
                    ...p,
                    discountMode: m,
                    ...(m !== 'coupon' ? { appliedCoupon: null } : {}),
                  }))
                }
                className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                  draft.discountMode === m
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                    : 'bg-gray-50 text-gray-500 border-gray-200'
                }`}
              >
                {m === 'none' ? 'Sem' : m === 'coupon' ? 'Cupom' : 'Manual'}
              </button>
            ))}
          </div>
        </div>

        {draft.discountMode === 'coupon' && (
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={draft.couponCode}
                onChange={(e) =>
                  onUpdateDraft((p) => ({ ...p, couponCode: e.target.value.toUpperCase() }))
                }
                placeholder="Código do cupom"
                className="flex-1 px-2.5 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg uppercase font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="button"
                disabled={isValidatingCoupon || !draft.couponCode.trim()}
                onClick={handleApplyCoupon}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-50 cursor-pointer"
              >
                {isValidatingCoupon ? '...' : 'Aplicar'}
              </button>
            </div>
            {draft.appliedCoupon && (
              <p className="text-[11px] font-bold text-emerald-700">
                Cupom {draft.appliedCoupon.code} ativo (-R$ {formatBRL(discountAmount)})
              </p>
            )}
          </div>
        )}

        {draft.discountMode === 'manual' && (
          <div className="flex gap-1.5">
            <select
              value={draft.manualDiscountType}
              onChange={(e) =>
                onUpdateDraft((p) => ({
                  ...p,
                  manualDiscountType: e.target.value === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED',
                }))
              }
              className="px-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg font-bold"
            >
              <option value="FIXED">R$</option>
              <option value="PERCENTAGE">%</option>
            </select>
            <input
              type="number"
              min="0"
              step="0.01"
              value={draft.manualDiscountValue}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, manualDiscountValue: e.target.value }))
              }
              placeholder={draft.manualDiscountType === 'PERCENTAGE' ? 'Ex: 10' : 'Ex: 5,00'}
              className="flex-1 px-2.5 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        )}
      </div>

      {/* 6. Clube Fidelidade / PEC (exclusivamente quando habilitado pelo Super Admin) */}
      {effectivePecEnabled && (
        <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50/60 space-y-2">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.pecLoyaltyRequested}
              onChange={(e) =>
                onUpdateDraft((p) => ({
                  ...p,
                  pecLoyaltyRequested: e.target.checked,
                  ...(!e.target.checked ? { cpf: '' } : {}),
                }))
              }
              className="mt-0.5 rounded text-amber-600 focus:ring-amber-500"
            />
            <div className="text-xs">
              <span className="font-bold text-amber-900">{effectivePecName}</span>
              {effectivePecNotice && (
                <p className="text-[10px] text-amber-800/80 mt-0.5">{effectivePecNotice}</p>
              )}
            </div>
          </label>

          {draft.pecLoyaltyRequested && (
            <div>
              <label className="block text-[10px] font-bold text-amber-900 uppercase mb-0.5">
                CPF do Titular *
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={formatCpf(draft.cpf)}
                onChange={(e) =>
                  onUpdateDraft((p) => ({ ...p, cpf: sanitizeCpf(e.target.value) }))
                }
                placeholder="000.000.000-00"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-amber-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          )}
        </div>
      )}

      {/* 6.5. Pré-Venda ERP (estritamente quando erp_presale_enabled === true na loja; 100% invisível ao cliente) */}
      {effectiveErpPresaleEnabled && (
        <div className="p-2.5 rounded-xl border border-indigo-200 bg-indigo-50/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-indigo-900">
              Pré-Venda ERP (Interno)
            </span>
            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 border border-indigo-200">
              Invisível p/ cliente
            </span>
          </div>

          <div className="space-y-1">
            <label className="block text-[10px] font-bold text-indigo-900 uppercase">
              Cód. Vendedor (ERP) {draft.sendToErpPresale !== false ? '*' : ''}
            </label>
            <input
              type="text"
              list={erpSellersDatalistId}
              value={draft.erpSellerCode ?? ''}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, erpSellerCode: e.target.value }))
              }
              placeholder="Ex: 12"
              maxLength={40}
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-indigo-300 rounded-lg font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {Array.isArray(storeConfig?.sellers) && storeConfig!.sellers.some((s) => s.erp_seller_code) && (
              <datalist id={erpSellersDatalistId}>
                {storeConfig!.sellers
                  .filter((s) => Boolean(s.erp_seller_code))
                  .map((s) => (
                    <option key={s.id} value={String(s.erp_seller_code)}>
                      {s.name} (Cód. {s.erp_seller_code})
                    </option>
                  ))}
              </datalist>
            )}
          </div>

          <label className="flex items-center gap-2 text-[11px] font-bold text-indigo-950 cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={draft.sendToErpPresale !== false}
              onChange={(e) =>
                onUpdateDraft((p) => ({ ...p, sendToErpPresale: e.target.checked }))
              }
              className="rounded text-indigo-600 focus:ring-indigo-500"
            />
            <span>Enviar para Pré-Venda do ERP ao finalizar</span>
          </label>
        </div>
      )}

      {/* 7. Observações */}
      <div>
        <label className="block text-[10px] font-bold text-gray-500 uppercase mb-0.5 flex items-center gap-1">
          <FileText className="w-3 h-3" /> Observações (Opcional)
        </label>
        <textarea
          rows={2}
          value={draft.observation}
          onChange={(e) =>
            onUpdateDraft((p) => ({ ...p, observation: e.target.value }))
          }
          placeholder="Ex: Cliente enviou foto da receita, entregar no portão..."
          className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
      </div>

      {/* 8. Resumo Financeiro e Envio WhatsApp */}
      <div className="p-3 rounded-xl bg-gray-900 text-white space-y-2">
        <div className="space-y-1 text-xs">
          <div className="flex justify-between text-gray-300">
            <span>Subtotal</span>
            <span>R$ {formatBRL(itemsSubtotal)}</span>
          </div>
          {discountAmount > 0 && (
            <div className="flex justify-between text-emerald-400 font-bold">
              <span>Desconto</span>
              <span>-R$ {formatBRL(discountAmount)}</span>
            </div>
          )}
          {draft.deliveryMode === 'delivery' && (
            <div className="flex justify-between text-gray-300">
              <span>Entrega</span>
              <span>
                {numericDeliveryFee === 0 ? 'Grátis' : `R$ ${formatBRL(numericDeliveryFee)}`}
              </span>
            </div>
          )}
          <div className="flex justify-between text-sm font-black pt-1.5 border-t border-white/15">
            <span>Total do Pedido</span>
            <span className="text-emerald-400">R$ {formatBRL(grandTotal)}</span>
          </div>
        </div>

        <label className="flex items-center gap-2 pt-1.5 border-t border-white/15 text-[11px] text-gray-200 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.sendWhatsappSummary}
            onChange={(e) =>
              onUpdateDraft((p) => ({ ...p, sendWhatsappSummary: e.target.checked }))
            }
            className="rounded text-emerald-500 focus:ring-emerald-400"
          />
          <span>Enviar resumo do pedido no WhatsApp do cliente</span>
        </label>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-black text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer shadow-md"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Registrando Pedido...
            </>
          ) : (
            <>
              <CheckCircle2 className="w-4 h-4" />
              Fechar Pedido Agora
            </>
          )}
        </button>
      </div>
    </form>
  );
};

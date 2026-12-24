import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Download,
  Copy,
  Check,
  Share2,
  Search,
  Trash2,
  ArrowUp,
  ArrowDown,
  Smartphone,
  Layers,
  Image as ImageIcon,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RotateCcw,
  ExternalLink,
  MessageCircle,
  Tag,
  Link2,
  Send,
  Clock,
  Calendar,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Instagram,
  Sliders,
  History,
  Play,
  X,
  Palette,
  Sparkles,
  RectangleVertical,
  Square,
} from 'lucide-react';
import { toast } from 'sonner';
import { PharmacyConfig, Product, PromotionRule } from '../types';
import { buildProductSlug, getStoreUrl } from '../lib/store';
import { appendOriginParam } from '../lib/orderOrigin';
import { supabase } from '../services/supabase';
import {
  MARKETING_STYLES,
  MARKETING_STYLE_LIST,
  MARKETING_ASPECT_RATIOS,
  MARKETING_GREETING_PRESETS,
  MARKETING_RIBBON_PRESETS,
  CATEGORY_BACKDROP_OPTIONS,
  MARKETING_FONT_FAMILIES,
  MarketingStyleId,
  MarketingAspectRatio,
  MarketingCategoryBackdropId,
  ResolvedCategoryBackdropId,
  TenantBrandPalette,
  TenantFooterInfo,
  ensureMarketingFontsLoaded,
  resolveTenantBrandPalette,
  loadSavedStoryStyle,
  saveStoryStyle,
  formatProductTitleForStory,
  detectCategoryBackdrop,
  getCategoryBackdropPalette,
  extractTenantFooterInfo,
  hexWithAlpha,
  mixHex,
} from '../utils/marketingStyles';

interface StoryAutomationSettings {
  id?: string;
  store_id: string;
  enabled: boolean;
  post_times: string[];
  days_of_week: number[];
  max_posts_per_day: number;
  caption_template: string;
  updated_at?: string | null;
}

interface StoryPostRecord {
  id: string;
  store_id: string;
  product_id?: string | null;
  caption?: string | null;
  image_url?: string | null;
  status: string;
  channel?: string | null;
  source?: string | null;
  scheduled_for?: string | null;
  sent_at?: string | null;
  error_message?: string | null;
  created_at?: string | null;
}

type StoryGeneratorTab = 'studio' | 'automation' | 'history';

const WEEKDAY_OPTIONS: Array<{ value: number; short: string; label: string }> = [
  { value: 0, short: 'Dom', label: 'Domingo' },
  { value: 1, short: 'Seg', label: 'Segunda' },
  { value: 2, short: 'Ter', label: 'Terça' },
  { value: 3, short: 'Qua', label: 'Quarta' },
  { value: 4, short: 'Qui', label: 'Quinta' },
  { value: 5, short: 'Sex', label: 'Sexta' },
  { value: 6, short: 'Sáb', label: 'Sábado' },
];

const CAPTION_PLACEHOLDERS = [
  { token: '{produto}', label: 'Produto' },
  { token: '{preco}', label: 'Preço' },
  { token: '{preco_antigo}', label: 'Preço antigo' },
  { token: '{desconto}', label: 'Desconto' },
  { token: '{loja}', label: 'Farmácia' },
  { token: '{link}', label: 'Link direto' },
];

const DEFAULT_AUTOMATION_CAPTION =
  'Oferta na {loja}: {produto} por R$ {preco}! Peça com entrega rápida: {link}';

const getDefaultNextScheduleLocal = (): string => {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const formatStoryDateTimeBR = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

interface AdminStoryGeneratorProps {
  products: Product[];
  tenant: PharmacyConfig;
  promotions?: PromotionRule[];
}

type StoryMode = 'single' | 'combo';
type StoryThemeId = 'flash' | 'health' | 'beauty' | 'dark';

interface StoryThemeConfig {
  id: StoryThemeId;
  name: string;
  subtitle: string;
  swatches: [string, string, string];
  bgStops: [string, string, string];
  patternColor: string;
  accentBg: string;
  accentText: string;
  headlineColor: string;
  headlineAccentBg: string;
  headlineAccentText: string;
  headerBg: string;
  headerBorder: string;
  headerText: string;
  headerSubtext: string;
  deliveryBadgeBg: string;
  deliveryBadgeText: string;
  cardBg: string;
  cardBorder: string;
  cardText: string;
  cardSubtext: string;
  priceHighlightBg: string;
  priceHighlightText: string;
  priceOldColor: string;
  discountBadgeBg: string;
  discountBadgeText: string;
  footerBg: string;
  footerText: string;
  footerSubtext: string;
  stickerGuideColor: string;
  isLightTheme: boolean;
}

const STORY_THEMES: Record<StoryThemeId, StoryThemeConfig> = {
  flash: {
    id: 'flash',
    name: 'Oferta Relâmpago',
    subtitle: 'Alta conversão varejo farma',
    swatches: ['#DC2626', '#FACC15', '#FFFFFF'],
    bgStops: ['#991B1B', '#DC2626', '#7F1D1D'],
    patternColor: 'rgba(255, 255, 255, 0.06)',
    accentBg: '#FACC15',
    accentText: '#111827',
    headlineColor: '#FEF08A',
    headlineAccentBg: '#FACC15',
    headlineAccentText: '#7F1D1D',
    headerBg: 'rgba(255, 255, 255, 0.14)',
    headerBorder: 'rgba(255, 255, 255, 0.24)',
    headerText: '#FFFFFF',
    headerSubtext: '#FEE2E2',
    deliveryBadgeBg: '#FACC15',
    deliveryBadgeText: '#7F1D1D',
    cardBg: '#FFFFFF',
    cardBorder: 'rgba(254, 240, 138, 0.45)',
    cardText: '#111827',
    cardSubtext: '#4B5563',
    priceHighlightBg: '#FACC15',
    priceHighlightText: '#7F1D1D',
    priceOldColor: '#6B7280',
    discountBadgeBg: '#111827',
    discountBadgeText: '#FACC15',
    footerBg: 'rgba(0, 0, 0, 0.24)',
    footerText: '#FFFFFF',
    footerSubtext: '#FEF08A',
    stickerGuideColor: 'rgba(255, 255, 255, 0.72)',
    isLightTheme: false,
  },
  health: {
    id: 'health',
    name: 'Saúde & Confiança',
    subtitle: 'Azul clínico e limpo',
    swatches: ['#0284C7', '#FFFFFF', '#10B981'],
    bgStops: ['#0C4A6E', '#0284C7', '#0369A1'],
    patternColor: 'rgba(255, 255, 255, 0.07)',
    accentBg: '#10B981',
    accentText: '#FFFFFF',
    headlineColor: '#FFFFFF',
    headlineAccentBg: '#38BDF8',
    headlineAccentText: '#082F49',
    headerBg: 'rgba(255, 255, 255, 0.14)',
    headerBorder: 'rgba(255, 255, 255, 0.25)',
    headerText: '#FFFFFF',
    headerSubtext: '#E0F2FE',
    deliveryBadgeBg: '#10B981',
    deliveryBadgeText: '#FFFFFF',
    cardBg: '#FFFFFF',
    cardBorder: 'rgba(186, 230, 253, 0.6)',
    cardText: '#0F172A',
    cardSubtext: '#475569',
    priceHighlightBg: '#0284C7',
    priceHighlightText: '#FFFFFF',
    priceOldColor: '#64748B',
    discountBadgeBg: '#10B981',
    discountBadgeText: '#FFFFFF',
    footerBg: 'rgba(8, 47, 73, 0.35)',
    footerText: '#FFFFFF',
    footerSubtext: '#BAE6FD',
    stickerGuideColor: 'rgba(224, 242, 254, 0.78)',
    isLightTheme: false,
  },
  beauty: {
    id: 'beauty',
    name: 'Perfumaria & Beleza',
    subtitle: 'Editorial claro e moderno',
    swatches: ['#FDF2F8', '#BE185D', '#D4A373'],
    bgStops: ['#FFFBF7', '#FDEEE8', '#F6DFD8'],
    patternColor: 'rgba(157, 23, 77, 0.045)',
    accentBg: '#9D174D',
    accentText: '#FFFFFF',
    headlineColor: '#831843',
    headlineAccentBg: '#9D174D',
    headlineAccentText: '#FFFFFF',
    headerBg: 'rgba(255, 255, 255, 0.85)',
    headerBorder: 'rgba(190, 24, 93, 0.14)',
    headerText: '#4A1D32',
    headerSubtext: '#9D174D',
    deliveryBadgeBg: '#9D174D',
    deliveryBadgeText: '#FFFFFF',
    cardBg: '#FFFFFF',
    cardBorder: 'rgba(190, 24, 93, 0.14)',
    cardText: '#1F2937',
    cardSubtext: '#6B7280',
    priceHighlightBg: '#9D174D',
    priceHighlightText: '#FFFFFF',
    priceOldColor: '#9CA3AF',
    discountBadgeBg: '#BE185D',
    discountBadgeText: '#FFFFFF',
    footerBg: 'rgba(157, 23, 77, 0.08)',
    footerText: '#4A1D32',
    footerSubtext: '#9D174D',
    stickerGuideColor: 'rgba(131, 24, 67, 0.55)',
    isLightTheme: true,
  },
  dark: {
    id: 'dark',
    name: 'Super Desconto / Dark',
    subtitle: 'Fundo escuro com destaque neon',
    swatches: ['#090D16', '#FDE047', '#A3E635'],
    bgStops: ['#050811', '#0F172A', '#020617'],
    patternColor: 'rgba(250, 204, 21, 0.055)',
    accentBg: '#FDE047',
    accentText: '#090D16',
    headlineColor: '#FDE047',
    headlineAccentBg: '#BEF264',
    headlineAccentText: '#090D16',
    headerBg: 'rgba(255, 255, 255, 0.07)',
    headerBorder: 'rgba(253, 224, 71, 0.22)',
    headerText: '#F8FAFC',
    headerSubtext: '#CBD5E1',
    deliveryBadgeBg: '#BEF264',
    deliveryBadgeText: '#090D16',
    cardBg: '#FFFFFF',
    cardBorder: 'rgba(253, 224, 71, 0.45)',
    cardText: '#0F172A',
    cardSubtext: '#475569',
    priceHighlightBg: '#FDE047',
    priceHighlightText: '#090D16',
    priceOldColor: '#64748B',
    discountBadgeBg: '#BEF264',
    discountBadgeText: '#090D16',
    footerBg: 'rgba(255, 255, 255, 0.07)',
    footerText: '#F8FAFC',
    footerSubtext: '#FDE047',
    stickerGuideColor: 'rgba(253, 224, 71, 0.65)',
    isLightTheme: false,
  },
};

const TITLE_PRESETS = [
  'OFERTA DO DIA',
  'SOU CLIENTE VIP',
  'ENTREGA RÁPIDA',
  'SUPER DESCONTO',
  'SÓ HOJE',
];

const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 1920;

interface ResolvedPricing {
  finalPrice: number;
  originalPrice: number;
  hasDiscount: boolean;
  discountPercent: number;
}

const parseNumericPrice = (val: unknown): number => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = String(val).replace(',', '.').replace(/[^\d.-]/g, '');
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
};

const resolveProductPricing = (
  product: Product,
  promotions: PromotionRule[] = []
): ResolvedPricing => {
  const salePrice = parseNumericPrice(product.price);
  const rawPromo =
    parseNumericPrice((product as any).promotional_price) ||
    parseNumericPrice(product.promotionalPrice) ||
    parseNumericPrice((product as any).promo_price);

  let effectivePrice =
    rawPromo > 0 && (salePrice <= 0 || rawPromo < salePrice) ? rawPromo : salePrice;

  // Considera Ofertas Relâmpago ativas vinculadas ao produto
  if (promotions.length > 0 && salePrice > 0) {
    const now = Date.now();
    for (const promo of promotions) {
      if (!promo || !promo.isActive || promo.type !== 'LIGHTNING_OFFER') continue;
      if (promo.startDate && new Date(promo.startDate).getTime() > now) continue;
      if (promo.endDate && new Date(promo.endDate).getTime() < now) continue;

      const pct = parseNumericPrice(promo.lightningDiscountPercentage);
      if (pct <= 0 || pct >= 100) continue;

      const targetVal = String(promo.targetValue || '').trim().toLowerCase();
      const matchesTarget =
        (promo.targetType === 'PRODUCT' && promo.targetValue === product.id) ||
        (promo.targetType === 'SPECIFIC_SELECTION' &&
          Array.isArray(promo.specificProductIds) &&
          promo.specificProductIds.includes(product.id)) ||
        (promo.targetType === 'CATEGORY' &&
          Boolean(product.category) &&
          product.category.trim().toLowerCase() === targetVal) ||
        (promo.targetType === 'MANUFACTURER' &&
          Boolean(product.manufacturer) &&
          product.manufacturer.trim().toLowerCase() === targetVal);

      if (!matchesTarget) continue;

      const candidate = Number((salePrice * (1 - pct / 100)).toFixed(2));
      if (candidate > 0 && candidate < effectivePrice) {
        effectivePrice = candidate;
      }
    }
  }

  const rawOriginal = Math.max(
    parseNumericPrice((product as any).original_price),
    parseNumericPrice(product.originalPrice),
    salePrice
  );

  const hasDiscount = rawOriginal > effectivePrice && effectivePrice > 0;
  const discountPercent = hasDiscount
    ? Math.round(((rawOriginal - effectivePrice) / rawOriginal) * 100)
    : 0;

  return {
    finalPrice: effectivePrice,
    originalPrice: rawOriginal,
    hasDiscount,
    discountPercent,
  };
};

const formatBRL = (value: number): string => {
  const safe = Number.isFinite(value) && value >= 0 ? value : 0;
  return safe.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const splitBRL = (value: number): { reais: string; centavos: string } => {
  const formatted = formatBRL(value);
  const [reais, centavos = '00'] = formatted.split(',');
  return { reais, centavos };
};

const formatPhoneBR = (raw?: string): string => {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const local = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return raw || '';
};

const isUsableImageUrl = (url?: string | null): url is string => {
  if (!url) return false;
  const trimmed = String(url).trim();
  if (!trimmed || trimmed === 'IGNORE' || trimmed === 'PENDENTE_CURADORIA') return false;
  if (trimmed.includes('fLz8F3X.png')) return false;
  return trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:image/') || trimmed.startsWith('/');
};

// Cache em memória de imagens já carregadas com CORS seguro para manter o preview fluido
const imageCache = new Map<string, HTMLImageElement | null>();

const loadSingleImage = (src: string, timeoutMs = 4500): Promise<HTMLImageElement | null> => {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;

    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);

    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        finish(img);
      } else {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = src;
  });
};

const loadImageSafe = async (rawUrl?: string | null): Promise<HTMLImageElement | null> => {
  if (!isUsableImageUrl(rawUrl)) return null;
  const key = rawUrl.trim();
  if (imageCache.has(key)) {
    return imageCache.get(key) || null;
  }

  // 1. Tenta carregar diretamente com crossOrigin="anonymous"
  const direct = await loadSingleImage(key, 4000);
  if (direct) {
    imageCache.set(key, direct);
    return direct;
  }

  // 2. Fallback via proxy CORS público já liberado no CSP/index.html (wsrv.nl)
  if (key.startsWith('http://') || key.startsWith('https://')) {
    const proxiedUrl = `https://wsrv.nl/?url=${encodeURIComponent(key)}&output=png&w=900`;
    const proxied = await loadSingleImage(proxiedUrl, 4500);
    if (proxied) {
      imageCache.set(key, proxied);
      return proxied;
    }
  }

  imageCache.set(key, null);
  return null;
};

// Utilitários de desenho Canvas 2D
const drawRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) => {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
};

const stripTrailingPunctuationForEllipsis = (value: string): string =>
  value.replace(/[\s,\-–—/:;(·]+$/g, '').trimEnd();

const wrapTextLines = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] => {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  if (maxLines <= 1) {
    const full = words.join(' ');
    if (ctx.measureText(full).width <= maxWidth) return [full];
    let clipped = full;
    while (
      clipped.length > 3 &&
      ctx.measureText(`${stripTrailingPunctuationForEllipsis(clipped)}…`).width > maxWidth
    ) {
      clipped = clipped.slice(0, -1).trimEnd();
    }
    const cleanClipped = stripTrailingPunctuationForEllipsis(clipped);
    return [`${cleanClipped || clipped}…`];
  }

  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const test = `${current} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        // Agrupa o restante na última linha e aplica reticências sem deixar pontuação solta
        const rest = [current, ...words.slice(i + 1)].join(' ');
        if (ctx.measureText(rest).width <= maxWidth) {
          lines.push(rest);
          return lines;
        }
        let clipped = rest;
        while (
          clipped.length > 3 &&
          ctx.measureText(`${stripTrailingPunctuationForEllipsis(clipped)}…`).width > maxWidth
        ) {
          clipped = clipped.slice(0, -1).trimEnd();
        }
        const cleanClipped = stripTrailingPunctuationForEllipsis(clipped);
        lines.push(`${cleanClipped || clipped}…`);
        return lines;
      }
    }
  }

  let finalLine = current;
  if (ctx.measureText(finalLine).width > maxWidth) {
    while (
      finalLine.length > 3 &&
      ctx.measureText(`${stripTrailingPunctuationForEllipsis(finalLine)}…`).width > maxWidth
    ) {
      finalLine = finalLine.slice(0, -1).trimEnd();
    }
    const cleanFinal = stripTrailingPunctuationForEllipsis(finalLine);
    finalLine = `${cleanFinal || finalLine}…`;
  }
  lines.push(finalLine);
  return lines.slice(0, maxLines);
};

const drawImageContained = (
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  padding = 0
) => {
  const innerW = Math.max(10, boxW - padding * 2);
  const innerH = Math.max(10, boxH - padding * 2);
  const scale = Math.min(innerW / img.naturalWidth, innerH / img.naturalHeight);
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const drawX = boxX + (boxW - drawW) / 2;
  const drawY = boxY + (boxH - drawH) / 2;
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
};

const drawFallbackProductArt = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tintColor: string
) => {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 28);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();

  const cx = x + w / 2;
  const cy = y + h / 2;
  const r = Math.min(w, h) * 0.22;

  ctx.strokeStyle = tintColor;
  ctx.globalAlpha = 0.25;
  ctx.lineWidth = Math.max(6, r * 0.18);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  // Cruz farmacêutica minimalista
  ctx.fillStyle = tintColor;
  ctx.globalAlpha = 0.28;
  const barLen = r * 1.1;
  const barThick = r * 0.36;
  drawRoundedRect(ctx, cx - barThick / 2, cy - barLen / 2, barThick, barLen, barThick / 2);
  ctx.fill();
  drawRoundedRect(ctx, cx - barLen / 2, cy - barThick / 2, barLen, barThick, barThick / 2);
  ctx.fill();
  ctx.restore();
};

const drawStoreMonogram = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  storeName: string,
  primaryColor: string
) => {
  ctx.save();
  drawRoundedRect(ctx, x, y, size, size, 24);
  ctx.fillStyle = primaryColor || '#10B981';
  ctx.fill();

  const initials = String(storeName || 'FF')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 ${Math.round(size * 0.42)}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials || 'FF', x + size / 2, y + size / 2 + 2);
  ctx.restore();
};

// ===== Utilitários Vetoriais Canvas 2D para Estilos de Marketing (Varejo Popular, Clean, Relâmpago) =====

const drawStarburstPath = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number,
  rotationOffset = -Math.PI / 2
) => {
  ctx.beginPath();
  const totalPoints = spikes * 2;
  for (let i = 0; i < totalPoints; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = rotationOffset + (i * Math.PI) / spikes;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
};

const drawCategoryContextualBackdrop = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  backdropId: ResolvedCategoryBackdropId,
  brand: TenantBrandPalette
) => {
  const palette = getCategoryBackdropPalette(backdropId, brand);

  const grad = ctx.createLinearGradient(0, 0, w * 0.25, h);
  grad.addColorStop(0, palette.bgStops[0]);
  grad.addColorStop(0.48, palette.bgStops[1]);
  grad.addColorStop(1, palette.bgStops[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  // Halo suave luminoso central
  const centerGlow = ctx.createRadialGradient(w * 0.5, h * 0.43, 30, w * 0.5, h * 0.43, w * 0.54);
  centerGlow.addColorStop(0, '#FFFFFF');
  centerGlow.addColorStop(0.55, palette.glowColor);
  centerGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = centerGlow;
  ctx.fillRect(0, 0, w, h);

  if (backdropId === 'medicamentos') {
    // Elementos clínicos sutis (arcos + cruzes minimalistas)
    ctx.strokeStyle = palette.motifColor;
    ctx.lineWidth = 24;
    ctx.beginPath();
    ctx.arc(w - 60, 220, 220, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(70, h * 0.62, 260, 0, Math.PI * 2);
    ctx.stroke();

    const drawSubtleCross = (cx: number, cy: number, size: number) => {
      ctx.fillStyle = palette.motifColor;
      const thick = size * 0.34;
      drawRoundedRect(ctx, cx - thick / 2, cy - size / 2, thick, size, thick / 2);
      ctx.fill();
      drawRoundedRect(ctx, cx - size / 2, cy - thick / 2, size, thick, thick / 2);
      ctx.fill();
    };
    drawSubtleCross(140, 260, 62);
    drawSubtleCross(w - 130, h * 0.56, 76);
    drawSubtleCross(180, h * 0.72, 46);
  } else if (backdropId === 'beleza') {
    // Formas orgânicas suaves em tons rosados/lavanda
    ctx.fillStyle = palette.motifColor;
    ctx.beginPath();
    ctx.arc(w - 90, 210, 270, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(85, h * 0.64, 290, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = hexWithAlpha(palette.accentTint, 0.12);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.44, 380, 0, Math.PI * 2);
    ctx.stroke();
  } else if (backdropId === 'infantil') {
    // Bolhas pastel e estrelinhas suaves
    ctx.fillStyle = 'rgba(253, 224, 71, 0.18)';
    ctx.beginPath();
    ctx.arc(130, 250, 175, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(125, 211, 252, 0.18)';
    ctx.beginPath();
    ctx.arc(w - 110, h * 0.56, 220, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(249, 168, 212, 0.15)';
    ctx.beginPath();
    ctx.arc(160, h * 0.72, 160, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Gradiente limpo harmonizado com a marca da farmácia
    ctx.fillStyle = palette.motifColor;
    ctx.beginPath();
    ctx.arc(w - 70, 190, 250, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(90, h * 0.66, 270, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

const drawTiltedPromoRibbon = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rawText: string,
  ribbonBg: string,
  accentBorder: string,
  maxWidth = 820,
  height = 104
) => {
  const label = (rawText.trim() || 'PROMOÇÃO').toUpperCase();
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.048); // inclinação estilo tabloide varejo

  let fontSize = Math.round(height * 0.72);
  ctx.font = `900 ${fontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  while (ctx.measureText(label).width > maxWidth - 110 && fontSize > 40) {
    fontSize -= 3;
    ctx.font = `900 ${fontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  }

  const textW = ctx.measureText(label).width;
  const ribbonW = Math.min(maxWidth, Math.max(460, textW + 136));
  const rx = -ribbonW / 2;
  const ry = -height / 2;

  // Sombra forte para destaque
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.34)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 12;
  drawRoundedRect(ctx, rx, ry, ribbonW, height, 20);
  ctx.fillStyle = ribbonBg;
  ctx.fill();
  ctx.restore();

  // Borda dupla contrastante
  ctx.save();
  drawRoundedRect(ctx, rx, ry, ribbonW, height, 20);
  ctx.lineWidth = 5;
  ctx.strokeStyle = accentBorder;
  ctx.stroke();

  // Brilho sutil superior
  drawRoundedRect(ctx, rx + 8, ry + 7, ribbonW - 16, height * 0.34, 12);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();

  // Texto principal com sombra marcada
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 ${fontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, 3);
  ctx.restore();

  ctx.restore();
};

const drawYellowStarburstPriceSeal = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerRadius: number,
  pricing: ResolvedPricing,
  showOldPrice: boolean,
  brand: TenantBrandPalette
) => {
  const { reais, centavos } = splitBRL(pricing.finalPrice);
  const innerRadius = outerRadius * 0.84;

  // Preço "De R$ XX,XX" riscado com elegância acima do selo quando habilitado
  if (showOldPrice && pricing.hasDiscount) {
    const oldLabel = `De R$ ${formatBRL(pricing.originalPrice)}`;
    ctx.save();
    const tagFontSize = Math.round(Math.max(24, outerRadius * 0.165));
    ctx.font = `800 ${tagFontSize}px ${MARKETING_FONT_FAMILIES.body}`;
    const labelW = ctx.measureText(oldLabel).width;
    const pillW = labelW + 46;
    const pillH = Math.round(tagFontSize * 1.68);
    const pillX = cx - pillW / 2;
    const pillY = cy - outerRadius - pillH * 0.72;

    ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = brand.ribbonRed;
    ctx.stroke();
    ctx.shadowColor = 'transparent';

    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(oldLabel, cx, pillY + pillH / 2 + 1);

    // Risco diagonal/horizontal nítido em vermelho
    ctx.strokeStyle = brand.ribbonRed;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx - labelW / 2 - 4, pillY + pillH / 2 + 1);
    ctx.lineTo(cx + labelW / 2 + 4, pillY + pillH / 2 + 1);
    ctx.stroke();
    ctx.restore();
  }

  // Sombra + borda externa contrastante da estrela
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.34)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;
  drawStarburstPath(ctx, cx, cy, 22, outerRadius + 10, innerRadius + 8);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawStarburstPath(ctx, cx, cy, 22, outerRadius + 5, innerRadius + 4);
  ctx.fillStyle = brand.ribbonRed;
  ctx.fill();

  // Corpo amarelo vibrante com gradiente radial
  const starGrad = ctx.createRadialGradient(
    cx - outerRadius * 0.18,
    cy - outerRadius * 0.22,
    outerRadius * 0.1,
    cx,
    cy,
    outerRadius
  );
  starGrad.addColorStop(0, '#FEF08A');
  starGrad.addColorStop(0.55, '#FACC15');
  starGrad.addColorStop(1, '#EAB308');
  drawStarburstPath(ctx, cx, cy, 22, outerRadius - 3, innerRadius - 3);
  ctx.fillStyle = starGrad;
  ctx.fill();

  // Texto "R$" acima + valor gigante com reais e centavos
  const valueColor = '#991B1B';
  ctx.fillStyle = valueColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const rsSize = Math.round(outerRadius * 0.23);
  ctx.font = `900 ${rsSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.fillText('POR APENAS R$', cx, cy - outerRadius * 0.44);

  const reaisFontSize =
    reais.length >= 4
      ? Math.round(outerRadius * 0.66)
      : reais.length === 3
      ? Math.round(outerRadius * 0.78)
      : Math.round(outerRadius * 0.92);
  const centsFontSize = Math.round(reaisFontSize * 0.52);

  ctx.font = `900 ${reaisFontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  const reaisW = ctx.measureText(reais).width;
  ctx.font = `900 ${centsFontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  const centsStr = `,${centavos}`;
  const centsW = ctx.measureText(centsStr).width;

  const totalW = reaisW + centsW + 4;
  const startX = cx - totalW / 2;
  const baseLineY = cy + outerRadius * 0.28;

  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.75)';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 3;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#7F1D1D';

  ctx.font = `900 ${reaisFontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.fillText(reais, startX, baseLineY);

  ctx.font = `900 ${centsFontSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.fillText(centsStr, startX + reaisW + 2, baseLineY - reaisFontSize * 0.32);
  ctx.restore();

  // Mini selo % OFF colado na borda inferior direita da estrela se houver desconto
  if (showOldPrice && pricing.hasDiscount && pricing.discountPercent >= 3) {
    const offR = Math.round(outerRadius * 0.28);
    const offX = cx + outerRadius * 0.68;
    const offY = cy - outerRadius * 0.62;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.beginPath();
    ctx.arc(offX, offY, offR, 0, Math.PI * 2);
    ctx.fillStyle = brand.ribbonRed;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.shadowColor = 'transparent';

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(offR * 0.68)}px ${MARKETING_FONT_FAMILIES.condensed}`;
    ctx.fillText(`-${pricing.discountPercent}%`, offX, offY - offR * 0.12);
    ctx.font = `800 ${Math.round(offR * 0.36)}px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.fillText('OFF', offX, offY + offR * 0.36);
    ctx.restore();
  }

  ctx.restore();
};

const drawFooterMiniIcon = (
  ctx: CanvasRenderingContext2D,
  type: 'clock' | 'phone' | 'pin',
  cx: number,
  cy: number,
  r: number,
  circleBg: string,
  iconColor: string
) => {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = circleBg;
  ctx.fill();

  ctx.strokeStyle = iconColor;
  ctx.fillStyle = iconColor;
  ctx.lineWidth = Math.max(2.2, r * 0.14);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (type === 'clock') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.28);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + r * 0.24, cy + r * 0.12);
    ctx.stroke();
  } else if (type === 'phone') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.48, 0.35 * Math.PI, 2.05 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.18, cy - r * 0.18);
    ctx.quadraticCurveTo(cx - r * 0.22, cy + r * 0.22, cx + r * 0.2, cy + r * 0.18);
    ctx.stroke();
  } else {
    // Pin de endereço
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.12, r * 0.28, Math.PI, 0, false);
    ctx.lineTo(cx, cy + r * 0.48);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.12, r * 0.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

const drawCurvedInstitutionalFooter = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  brand: TenantBrandPalette,
  logoImg: HTMLImageElement | null,
  storeName: string,
  footerInfo: TenantFooterInfo,
  fallbackFooterText: string,
  safeBottom: number,
  showWhatsapp: boolean,
  variant: 'curved' | 'minimal' = 'curved'
) => {
  const isCompact = h <= 1450;
  const contentBandH = isCompact ? 228 : 258;
  const footerTopY = h - safeBottom - contentBandH;

  ctx.save();

  if (variant === 'curved') {
    // Filete superior curvo amarelo/secundário
    ctx.beginPath();
    ctx.moveTo(0, footerTopY + 26);
    ctx.bezierCurveTo(w * 0.28, footerTopY - 38, w * 0.72, footerTopY + 52, w, footerTopY - 12);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = brand.accentYellow;
    ctx.fill();

    // Onda principal na cor primária da farmácia
    const waveGrad = ctx.createLinearGradient(0, footerTopY, w, h);
    waveGrad.addColorStop(0, brand.primary);
    waveGrad.addColorStop(1, brand.primaryDark);
    ctx.beginPath();
    ctx.moveTo(0, footerTopY + 42);
    ctx.bezierCurveTo(w * 0.28, footerTopY - 22, w * 0.72, footerTopY + 68, w, footerTopY + 6);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = waveGrad;
    ctx.fill();
  } else {
    // Rodapé clean editorial com filete fino superior
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, footerTopY + 14, w, h - (footerTopY + 14));
    ctx.fillStyle = brand.primary;
    ctx.fillRect(0, footerTopY + 14, w, 5);
  }

  const isLightFooter = variant === 'minimal';
  const mainTextColor = isLightFooter ? '#0F172A' : brand.textOnPrimary;
  const mutedTextColor = isLightFooter ? '#475569' : hexWithAlpha(brand.textOnPrimary, 0.88);
  const dividerColor = isLightFooter ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.34)';
  const iconBg = isLightFooter ? hexWithAlpha(brand.primary, 0.12) : brand.accentYellow;
  const iconFg = isLightFooter ? brand.primary : '#0F172A';

  // Zona de conteúdo posicionada acima da margem segura inferior
  const innerTopY = footerTopY + (variant === 'curved' ? 68 : 42);
  const innerH = h - safeBottom - innerTopY;
  const centerY = innerTopY + innerH / 2;

  // Logo da farmácia à esquerda
  const logoW = isCompact ? 156 : 168;
  const logoH = isCompact ? 130 : 144;
  const logoX = 56;
  const logoY = centerY - logoH / 2;

  if (logoImg) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.16)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    drawRoundedRect(ctx, logoX, logoY, logoW, logoH, 24);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, logoX, logoY, logoW, logoH, 24);
    ctx.clip();
    drawImageContained(ctx, logoImg, logoX, logoY, logoW, logoH, 12);
    ctx.restore();
  } else {
    drawStoreMonogram(ctx, logoX + 12, centerY - 62, 124, storeName, isLightFooter ? brand.primary : brand.primaryDark);
  }

  // Divisor vertical elegante
  const dividerX = logoX + logoW + 30;
  ctx.strokeStyle = dividerColor;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(dividerX, centerY - logoH * 0.44);
  ctx.lineTo(dividerX, centerY + logoH * 0.44);
  ctx.stroke();

  // Itens institucionais à direita (omite silenciosamente campos vazios e quebra endereços longos em até 2 linhas)
  const infoItems: Array<{
    icon: 'clock' | 'phone' | 'pin';
    text: string;
    emphasize?: boolean;
    maxLines: number;
  }> = [];
  if (footerInfo.hours) {
    infoItems.push({ icon: 'clock', text: footerInfo.hours, maxLines: 1 });
  }
  if (showWhatsapp && footerInfo.whatsapp) {
    infoItems.push({
      icon: 'phone',
      text: `WhatsApp: ${footerInfo.whatsapp}`,
      emphasize: true,
      maxLines: 1,
    });
  }
  if (footerInfo.address) {
    infoItems.push({ icon: 'pin', text: footerInfo.address, maxLines: 2 });
  }

  const infoStartX = dividerX + 28;
  const infoMaxW = w - infoStartX - 44;
  const textMaxW = Math.max(240, infoMaxW - 48);

  if (infoItems.length > 0) {
    // Pré-calcula linhas e alturas reais para centralização vertical exata sem corte nem colisão
    const measuredBlocks = infoItems.map((item) => {
      const weight = item.emphasize ? 800 : 700;
      let fontSize = item.emphasize ? (isCompact ? 27 : 29) : (isCompact ? 22 : 24);
      ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
      let lines = wrapTextLines(ctx, item.text, textMaxW, item.maxLines);

      // Para endereços longos, reduz levemente a fonte se ainda houver truncamento em 2 linhas
      if (item.maxLines === 2 && lines.length === 2 && lines[1].endsWith('…')) {
        fontSize = isCompact ? 19 : 20;
        ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        lines = wrapTextLines(ctx, item.text, textMaxW, 2);
      } else if (item.maxLines === 1 && lines[0]?.endsWith('…')) {
        fontSize = Math.max(18, fontSize - 3);
        ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        lines = wrapTextLines(ctx, item.text, textMaxW, 1);
      }

      const lineHeight = Math.round(fontSize * 1.24);
      const blockHeight = Math.max(36, lines.length * lineHeight);
      return { item, weight, fontSize, lineHeight, lines, blockHeight };
    });

    const totalLines = measuredBlocks.reduce((acc, b) => acc + b.lines.length, 0);
    const blockGap = totalLines >= 4 ? (isCompact ? 10 : 12) : isCompact ? 14 : 18;
    const totalStackH =
      measuredBlocks.reduce((acc, b) => acc + b.blockHeight, 0) +
      Math.max(0, measuredBlocks.length - 1) * blockGap;

    let cursorY = Math.max(innerTopY + 4, centerY - totalStackH / 2);

    measuredBlocks.forEach((block) => {
      const iconCenterY = cursorY + Math.min(block.lineHeight * 0.55, block.blockHeight / 2);
      drawFooterMiniIcon(ctx, block.item.icon, infoStartX + 17, iconCenterY, 17, iconBg, iconFg);

      ctx.fillStyle = block.item.emphasize ? mainTextColor : mutedTextColor;
      ctx.font = `${block.weight} ${block.fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      const textStartY =
        block.lines.length === 1
          ? cursorY + Math.max(0, (block.blockHeight - block.fontSize) / 2) - 1
          : cursorY;

      block.lines.forEach((line, lIdx) => {
        ctx.fillText(line, infoStartX + 46, textStartY + lIdx * block.lineHeight);
      });

      cursorY += block.blockHeight + blockGap;
    });
  } else {
    // Fallback elegante se nenhum campo institucional estiver preenchido no cadastro do tenant
    ctx.fillStyle = mainTextColor;
    ctx.font = `800 34px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const nameLine = wrapTextLines(ctx, storeName, infoMaxW, 1)[0] || storeName;
    ctx.fillText(nameLine, infoStartX, centerY - 22);

    ctx.fillStyle = mutedTextColor;
    ctx.font = `600 24px ${MARKETING_FONT_FAMILIES.body}`;
    const ctaLine =
      wrapTextLines(ctx, fallbackFooterText || 'Peça agora com entrega rápida', infoMaxW, 1)[0] ||
      '';
    ctx.fillText(ctaLine, infoStartX, centerY + 24);
  }

  ctx.restore();
};

export const AdminStoryGenerator: React.FC<AdminStoryGeneratorProps> = ({
  products,
  tenant,
  promotions = [],
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [mode, setMode] = useState<StoryMode>('single');
  const [styleId, setStyleId] = useState<MarketingStyleId>(() => loadSavedStoryStyle(tenant?.id));
  const [aspectRatio, setAspectRatio] = useState<MarketingAspectRatio>('9:16');
  const [greetingText, setGreetingText] = useState<string>('Bom dia!');
  const [ribbonText, setRibbonText] = useState<string>('PROMOÇÃO');
  const [backdropOverride, setBackdropOverride] = useState<MarketingCategoryBackdropId>('auto');
  const [showOldPrice, setShowOldPrice] = useState<boolean>(true);
  const [customProductTitle, setCustomProductTitle] = useState<string>('');
  const [customProductSubtitle, setCustomProductSubtitle] = useState<string>('');

  const [themeId, setThemeId] = useState<StoryThemeId>('flash');
  const [headline, setHeadline] = useState<string>('OFERTA DO DIA');
  const [footerText, setFooterText] = useState<string>(
    'Peça agora pelo WhatsApp ou clique no link'
  );
  const [showDeliverySeal, setShowDeliverySeal] = useState<boolean>(true);
  const [showWhatsappInFooter, setShowWhatsappInFooter] = useState<boolean>(
    Boolean(tenant?.whatsapp || tenant?.telefone_contato || tenant?.phone)
  );
  const [showLinkGuide, setShowLinkGuide] = useState<boolean>(true);
  const [captionText, setCaptionText] = useState<string>('');

  const tenantBrand = useMemo(() => resolveTenantBrandPalette(tenant), [tenant]);
  const tenantFooterInfo = useMemo(() => extractTenantFooterInfo(tenant), [tenant]);
  const canvasDims = MARKETING_ASPECT_RATIOS[aspectRatio];
  const activeStyleMeta = MARKETING_STYLES[styleId];

  // Carrega o estilo favorito salvo em localStorage por filial (tenantId)
  useEffect(() => {
    setStyleId(loadSavedStoryStyle(tenant?.id));
  }, [tenant?.id]);

  // Pré-carrega fontes de marketing (Pacifico + Barlow Condensed) ao abrir o gerador
  useEffect(() => {
    void ensureMarketingFontsLoaded();
  }, []);

  const handleSelectStyle = (nextStyle: MarketingStyleId) => {
    setStyleId(nextStyle);
    saveStoryStyle(tenant?.id, nextStyle);
  };

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'promo' | 'with_photo'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isSharing, setIsSharing] = useState<boolean>(false);
  const [copiedState, setCopiedState] = useState<'idle' | 'link' | 'caption'>('idle');
  const [canNativeShare, setCanNativeShare] = useState<boolean>(false);

  // Abas internas e estados de Status Automático no WhatsApp + Instagram Stories
  const [activeTab, setActiveTab] = useState<StoryGeneratorTab>('studio');
  const [includeLinkInStatus, setIncludeLinkInStatus] = useState<boolean>(true);
  const [whatsappStatus, setWhatsappStatus] = useState<{
    loading: boolean;
    connected: boolean;
    state: string;
    instanceName: string;
    message: string;
  }>({
    loading: true,
    connected: false,
    state: 'checking',
    instanceName: '',
    message: '',
  });

  const [isPublishingStatus, setIsPublishingStatus] = useState<boolean>(false);
  const [showScheduleBox, setShowScheduleBox] = useState<boolean>(false);
  const [scheduleDateTime, setScheduleDateTime] = useState<string>(getDefaultNextScheduleLocal);
  const [isSchedulingStatus, setIsSchedulingStatus] = useState<boolean>(false);
  const [isRunningInstagramShortcut, setIsRunningInstagramShortcut] = useState<boolean>(false);
  const [instagramReadyBanner, setInstagramReadyBanner] = useState<boolean>(false);

  // Automação de Status (story_automation_settings)
  const [automationLoading, setAutomationLoading] = useState<boolean>(false);
  const [automationSaving, setAutomationSaving] = useState<boolean>(false);
  const [automationRunningNow, setAutomationRunningNow] = useState<boolean>(false);
  const [newPostTime, setNewPostTime] = useState<string>('11:00');
  const [automationSettings, setAutomationSettings] = useState<StoryAutomationSettings>({
    store_id: tenant?.id || '',
    enabled: false,
    post_times: ['09:00', '14:00', '18:00'],
    days_of_week: [1, 2, 3, 4, 5, 6],
    max_posts_per_day: 3,
    caption_template: DEFAULT_AUTOMATION_CAPTION,
    updated_at: null,
  });

  // Histórico e agendados (story_posts)
  const [postsLoading, setPostsLoading] = useState<boolean>(false);
  const [storyPosts, setStoryPosts] = useState<StoryPostRecord[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'sent' | 'scheduled' | 'failed'>('all');
  const [retryingPostId, setRetryingPostId] = useState<string | null>(null);
  const [deletingPostId, setDeletingPostId] = useState<string | null>(null);

  const buildAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': tenant?.id || '',
    };
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
      }
    } catch {
      // Fallback para sessão legada autenticada via x-tenant-id
    }
    return headers;
  }, [tenant?.id]);

  const fetchWhatsAppStatus = useCallback(async () => {
    if (!tenant?.id) return;
    setWhatsappStatus((prev) => ({ ...prev, loading: true }));
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(
        `/api/v1/stories/whatsapp-status?storeId=${encodeURIComponent(tenant.id)}`,
        { headers }
      );
      const data = await res.json().catch(() => ({}));
      setWhatsappStatus({
        loading: false,
        connected: Boolean(res.ok && data?.connected),
        state: String(data?.state || (res.ok ? 'close' : 'error')),
        instanceName: String(data?.instanceName || ''),
        message: String(
          data?.message ||
            data?.error ||
            'WhatsApp desconectado. Conecte o QR Code antes de publicar no Status.'
        ),
      });
    } catch {
      setWhatsappStatus({
        loading: false,
        connected: false,
        state: 'error',
        instanceName: '',
        message: 'Não foi possível verificar o status do WhatsApp agora.',
      });
    }
  }, [tenant?.id, buildAuthHeaders]);

  const fetchAutomationSettings = useCallback(async () => {
    if (!tenant?.id) return;
    setAutomationLoading(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(
        `/api/v1/stories/settings?storeId=${encodeURIComponent(tenant.id)}`,
        { headers }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.settings) {
        setAutomationSettings({
          id: data.settings.id,
          store_id: data.settings.store_id || tenant.id,
          enabled: Boolean(data.settings.enabled),
          post_times: Array.isArray(data.settings.post_times) && data.settings.post_times.length > 0
            ? data.settings.post_times
            : ['09:00', '14:00', '18:00'],
          days_of_week: Array.isArray(data.settings.days_of_week) && data.settings.days_of_week.length > 0
            ? data.settings.days_of_week.map((d: any) => Number(d))
            : [1, 2, 3, 4, 5, 6],
          max_posts_per_day: Number(data.settings.max_posts_per_day) || 3,
          caption_template: data.settings.caption_template || DEFAULT_AUTOMATION_CAPTION,
          updated_at: data.settings.updated_at || null,
        });
      }
    } catch {
      // mantém padrões locais
    } finally {
      setAutomationLoading(false);
    }
  }, [tenant?.id, buildAuthHeaders]);

  const fetchStoryPosts = useCallback(async () => {
    if (!tenant?.id) return;
    setPostsLoading(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(
        `/api/v1/stories/posts?storeId=${encodeURIComponent(tenant.id)}`,
        { headers }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data?.posts)) {
        setStoryPosts(data.posts);
      }
    } catch {
      // mantém lista atual
    } finally {
      setPostsLoading(false);
    }
  }, [tenant?.id, buildAuthHeaders]);

  useEffect(() => {
    if (!tenant?.id) return;
    fetchWhatsAppStatus();
    fetchAutomationSettings();
    fetchStoryPosts();
  }, [tenant?.id, fetchWhatsAppStatus, fetchAutomationSettings, fetchStoryPosts]);

  const availableProducts = useMemo(() => {
    return (products || []).filter((p) => p && p.name && parseNumericPrice(p.price) > 0);
  }, [products]);

  // Seleciona automaticamente o melhor produto inicial (com desconto + foto, ou primeiro disponível)
  useEffect(() => {
    if (selectedIds.length > 0 || availableProducts.length === 0) return;

    const sortedInitial = [...availableProducts].sort((a, b) => {
      const pa = resolveProductPricing(a, promotions);
      const pb = resolveProductPricing(b, promotions);
      const scoreA = (pa.hasDiscount ? 4 : 0) + (isUsableImageUrl(a.image) ? 2 : 0) + (a.isFeatured ? 1 : 0);
      const scoreB = (pb.hasDiscount ? 4 : 0) + (isUsableImageUrl(b.image) ? 2 : 0) + (b.isFeatured ? 1 : 0);
      return scoreB - scoreA;
    });

    if (sortedInitial[0]) {
      setSelectedIds([sortedInitial[0].id]);
    }
  }, [availableProducts, promotions, selectedIds.length]);

  useEffect(() => {
    setCanNativeShare(
      typeof navigator !== 'undefined' && typeof navigator.share === 'function'
    );
  }, []);

  const selectedProducts = useMemo(() => {
    const map = new Map(availableProducts.map((p) => [p.id, p]));
    return selectedIds
      .map((id) => map.get(id))
      .filter((p): p is Product => Boolean(p))
      .slice(0, mode === 'single' ? 1 : 3);
  }, [availableProducts, selectedIds, mode]);

  const filteredProducts = useMemo(() => {
    const term = searchTerm
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    return availableProducts
      .filter((p) => {
        if (catalogFilter === 'promo') {
          const pricing = resolveProductPricing(p, promotions);
          if (!pricing.hasDiscount) return false;
        }
        if (catalogFilter === 'with_photo' && !isUsableImageUrl(p.image)) {
          return false;
        }
        if (!term) return true;

        const haystack = [
          p.name,
          p.internalCode,
          p.barcode,
          p.manufacturer,
          p.category,
          p.activePrinciple,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        return haystack.includes(term);
      })
      .slice(0, 60);
  }, [availableProducts, searchTerm, catalogFilter, promotions]);

  const handleModeChange = (nextMode: StoryMode) => {
    setMode(nextMode);
    if (nextMode === 'single' && selectedIds.length > 1) {
      setSelectedIds((prev) => prev.slice(0, 1));
    } else if (nextMode === 'combo' && selectedIds.length === 1 && availableProducts.length >= 2) {
      // Mantém a seleção atual; lojista escolhe livremente até 3 produtos
    }
  };

  const handleToggleProduct = (productId: string) => {
    if (mode === 'single') {
      setSelectedIds([productId]);
      return;
    }

    setSelectedIds((prev) => {
      if (prev.includes(productId)) {
        return prev.filter((id) => id !== productId);
      }
      if (prev.length >= 3) {
        toast.info('O modo Combo aceita até 3 produtos por Story.', {
          description: 'Remova um item antes de adicionar outro.',
        });
        return prev;
      }
      return [...prev, productId];
    });
  };

  const handleMoveSelected = (index: number, direction: -1 | 1) => {
    setSelectedIds((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleRemoveSelected = (productId: string) => {
    setSelectedIds((prev) => prev.filter((id) => id !== productId));
  };

  // URL oficial de divulgação (subdomínio da loja + /produto/:productSlug quando 1 item) com tag ?origem=story
  const offerShareUrl = useMemo(() => {
    const baseStoreUrl = getStoreUrl(tenant).replace(/\/+$/, '');
    const rawUrl =
      selectedProducts.length === 1
        ? `${baseStoreUrl}/produto/${encodeURIComponent(buildProductSlug(selectedProducts[0]))}`
        : baseStoreUrl;
    return appendOriginParam(rawUrl, 'story');
  }, [tenant, selectedProducts]);

  // Legenda curta automática (máximo 120 caracteres, SEM link dentro)
  const MAX_CAPTION_LENGTH = 120;

  const autoShortCaption = useMemo(() => {
    const truncateClean = (text: string, maxChars: number): string => {
      const normalized = String(text || '').replace(/\s+/g, ' ').trim();
      if (maxChars <= 0) return '';
      if (normalized.length <= maxChars) return normalized;
      if (maxChars <= 3) return normalized.slice(0, maxChars);
      return `${normalized.slice(0, maxChars - 3).trimEnd()}...`;
    };

    const rawStoreName = (tenant?.name || 'nossa farmácia').replace(/\s+/g, ' ').trim();

    if (selectedProducts.length === 1) {
      const prod = selectedProducts[0];
      const pricing = resolveProductPricing(prod, promotions);
      const priceStr = formatBRL(pricing.finalPrice);

      let storeSafe = truncateClean(rawStoreName, 26);
      const prefix = '🔥 ';
      let suffix = ` por apenas R$ ${priceStr}! Peça agora com entrega rápida na ${storeSafe}. 📲`;

      let availableForProduct = MAX_CAPTION_LENGTH - prefix.length - suffix.length;
      if (availableForProduct < 16) {
        storeSafe = truncateClean(rawStoreName, 18);
        suffix = ` por apenas R$ ${priceStr}! Peça com entrega rápida na ${storeSafe}. 📲`;
        availableForProduct = MAX_CAPTION_LENGTH - prefix.length - suffix.length;
      }

      const shortProduct = truncateClean(prod.name, Math.max(8, availableForProduct));
      return `${prefix}${shortProduct}${suffix}`.slice(0, MAX_CAPTION_LENGTH);
    }

    if (selectedProducts.length > 1) {
      const storeSafe = truncateClean(rawStoreName, 24);
      const prefix = '🔥 Ofertas na ';
      const middle = ': ';
      const suffix = '! Peça agora com entrega rápida. 📲';
      const fixedLen = prefix.length + storeSafe.length + middle.length + suffix.length;
      const availableForList = MAX_CAPTION_LENGTH - fixedLen;
      const joinedNames = selectedProducts
        .map((p) => {
          const pricing = resolveProductPricing(p, promotions);
          const firstWords = String(p.name || '').trim().split(/\s+/).slice(0, 2).join(' ');
          return `${firstWords} R$ ${formatBRL(pricing.finalPrice)}`;
        })
        .join(' · ');

      const shortList = truncateClean(joinedNames, Math.max(12, availableForList));
      return `${prefix}${storeSafe}${middle}${shortList}${suffix}`.slice(0, MAX_CAPTION_LENGTH);
    }

    const storeSafe = truncateClean(rawStoreName, 36);
    return `🔥 Ofertas do dia na ${storeSafe}! Peça agora com entrega rápida. 📲`.slice(
      0,
      MAX_CAPTION_LENGTH
    );
  }, [tenant?.name, selectedProducts, promotions]);

  // Mantém a legenda sincronizada ao trocar produto(s) selecionado(s)
  useEffect(() => {
    setCaptionText(autoShortCaption);
  }, [autoShortCaption]);

  // Limpa automaticamente o nome do ERP e detecta dosagem/quantidade ao selecionar produto principal
  const primaryProduct = selectedProducts[0] || null;
  const autoFormattedPrimary = useMemo(
    () =>
      primaryProduct
        ? formatProductTitleForStory(primaryProduct.name, primaryProduct.presentation)
        : { title: '', subtitle: '', cleanFullName: '' },
    [primaryProduct?.id, primaryProduct?.name, primaryProduct?.presentation]
  );

  useEffect(() => {
    setCustomProductTitle(autoFormattedPrimary.title);
    setCustomProductSubtitle(autoFormattedPrimary.subtitle);
  }, [autoFormattedPrimary.title, autoFormattedPrimary.subtitle, primaryProduct?.id]);

  const autoDetectedBackdrop = useMemo(
    () => detectCategoryBackdrop(primaryProduct),
    [primaryProduct]
  );

  const effectiveBackdrop: ResolvedCategoryBackdropId =
    backdropOverride === 'auto' ? autoDetectedBackdrop : backdropOverride;

  // Motor principal de renderização HTML5 Canvas (1080×1920 para 9:16 | 1080×1350 para 4:5)
  const renderStoryCanvas = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    setIsRendering(true);

    // Garante fontes de marketing carregadas antes de medir ou desenhar no Canvas
    await ensureMarketingFontsLoaded();

    const W = canvasDims.width;
    const H = canvasDims.height;
    const isFeed45 = aspectRatio === '4:5';
    const safeTop = canvasDims.safeTop;
    const safeBottom = canvasDims.safeBottom;

    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;

    const theme = STORY_THEMES[themeId];
    const storeName = tenant?.name || 'Minha Farmácia';
    const rawLogo = tenant?.logo || tenant?.logo_url || tenant?.logoUrl || '';
    const formattedPhone = formatPhoneBR(
      tenant?.whatsapp || tenant?.telefone_contato || tenant?.phone
    );

    // Pré-carrega logo e imagens dos produtos em paralelo (com fallback seguro CORS)
    const [logoImg, ...productImgs] = await Promise.all([
      loadImageSafe(rawLogo),
      ...selectedProducts.map((p) => loadImageSafe(p.image)),
    ]);

    ctx.clearRect(0, 0, W, H);

    // =========================================================================
    // ESTILO 1: VAREJO POPULAR (Tabloide / Status de Drogaria de Alto Impacto)
    // =========================================================================
    if (styleId === 'varejo_popular') {
      drawCategoryContextualBackdrop(ctx, W, H, effectiveBackdrop, tenantBrand);

      // 1. Topo: Saudação cursiva + Faixa inclinada "PROMOÇÃO"
      const hasGreeting = greetingText.trim().length > 0;
      let topCursorY = safeTop;

      if (hasGreeting) {
        ctx.save();
        const greetSize = isFeed45 ? 64 : 84;
        ctx.font = `400 ${greetSize}px ${MARKETING_FONT_FAMILIES.script}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const greetY = topCursorY + (isFeed45 ? 36 : 48);

        // Contorno branco limpo + sombra para leitura perfeita sobre qualquer fundo
        ctx.lineWidth = 10;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#FFFFFF';
        ctx.strokeText(greetingText.trim(), W / 2, greetY);

        ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 5;
        ctx.fillStyle = tenantBrand.primary;
        ctx.fillText(greetingText.trim(), W / 2, greetY);
        ctx.restore();

        topCursorY = greetY + (isFeed45 ? 54 : 74);
      } else {
        topCursorY += isFeed45 ? 24 : 44;
      }

      const ribbonH = isFeed45 ? 86 : 108;
      const ribbonY = topCursorY + ribbonH / 2;
      drawTiltedPromoRibbon(
        ctx,
        W / 2,
        ribbonY,
        ribbonText || 'PROMOÇÃO',
        tenantBrand.ribbonRed,
        tenantBrand.accentYellow,
        isFeed45 ? 720 : 840,
        ribbonH
      );

      const contentTopY = ribbonY + ribbonH / 2 + (isFeed45 ? 24 : 36);
      const footerReserveH = (isFeed45 ? 228 : 258) + safeBottom;
      const contentBottomY = H - footerReserveH - 18;
      const contentAvailH = Math.max(360, contentBottomY - contentTopY);

      if (selectedProducts.length === 0) {
        ctx.save();
        drawRoundedRect(ctx, 84, contentTopY + 40, W - 168, Math.min(540, contentAvailH - 80), 40);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.fillStyle = '#475569';
        ctx.font = `700 36px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Selecione um produto ao lado', W / 2, contentTopY + contentAvailH * 0.45);
        ctx.restore();
      } else if (mode === 'single' || selectedProducts.length === 1) {
        const product = selectedProducts[0];
        const productImg = productImgs[0];
        const pricing = resolveProductPricing(product, promotions);
        const displayTitle = customProductTitle.trim() || autoFormattedPrimary.title || product.name;
        const displaySub = customProductSubtitle.trim();

        if (isFeed45) {
          // Layout 4:5 (1080x1350): Produto em destaque à esquerda + Título/Badge e Estrela de Preço à direita
          const imgBoxX = 58;
          const imgBoxY = contentTopY + 12;
          const imgBoxW = 530;
          const imgBoxH = contentAvailH - 24;

          // Sombra de piso suave sob a embalagem
          ctx.save();
          const shadowGrad = ctx.createRadialGradient(
            imgBoxX + imgBoxW / 2,
            imgBoxY + imgBoxH - 36,
            24,
            imgBoxX + imgBoxW / 2,
            imgBoxY + imgBoxH - 36,
            235
          );
          shadowGrad.addColorStop(0, 'rgba(15, 23, 42, 0.24)');
          shadowGrad.addColorStop(0.6, 'rgba(15, 23, 42, 0.08)');
          shadowGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
          ctx.fillStyle = shadowGrad;
          ctx.beginPath();
          ctx.ellipse(imgBoxX + imgBoxW / 2, imgBoxY + imgBoxH - 36, 225, 34, 0, 0, Math.PI * 2);
          ctx.fill();

          if (productImg) {
            ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
            ctx.shadowBlur = 24;
            ctx.shadowOffsetY = 12;
            drawImageContained(ctx, productImg, imgBoxX, imgBoxY, imgBoxW, imgBoxH - 28, 16);
          } else {
            drawFallbackProductArt(ctx, imgBoxX + 30, imgBoxY + 40, imgBoxW - 60, imgBoxH - 100, tenantBrand.primary);
          }
          ctx.restore();

          // Coluna direita: Título + Pílula Dosagem + Selo Estrela Amarela
          const rightCx = 808;
          const rightMaxW = 420;

          ctx.save();
          ctx.fillStyle = '#0F172A';
          ctx.font = `800 40px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const titleLines = wrapTextLines(ctx, displayTitle, rightMaxW, 3);
          const titleStartY = contentTopY + 56;
          titleLines.forEach((line, i) => {
            ctx.fillText(line, rightCx, titleStartY + i * 48);
          });

          let afterTitleY = titleStartY + titleLines.length * 48 + 8;
          if (displaySub) {
            ctx.font = `800 24px ${MARKETING_FONT_FAMILIES.body}`;
            const subText = wrapTextLines(ctx, displaySub, rightMaxW - 32, 1)[0] || displaySub;
            const badgeW = Math.min(rightMaxW, ctx.measureText(subText).width + 44);
            const badgeH = 46;
            drawRoundedRect(ctx, rightCx - badgeW / 2, afterTitleY, badgeW, badgeH, 23);
            ctx.fillStyle = tenantBrand.primary;
            ctx.fill();
            ctx.fillStyle = tenantBrand.textOnPrimary;
            ctx.fillText(subText, rightCx, afterTitleY + badgeH / 2 + 1);
            afterTitleY += badgeH + 18;
          }
          ctx.restore();

          const starCy = Math.max(afterTitleY + 184, contentBottomY - 178);
          drawYellowStarburstPriceSeal(
            ctx,
            rightCx,
            starCy,
            158,
            pricing,
            showOldPrice,
            tenantBrand
          );
        } else {
          // Layout 9:16 (1080x1920): Produto grande centralizado + Título/Dosagem + Selo Estrela Gigante
          const imgBoxX = 110;
          const imgBoxY = contentTopY + 4;
          const imgBoxW = W - 220;
          const imgBoxH = 580;

          ctx.save();
          // Base elíptica de profundidade sob o produto
          const baseGrad = ctx.createRadialGradient(
            W / 2,
            imgBoxY + imgBoxH - 26,
            30,
            W / 2,
            imgBoxY + imgBoxH - 26,
            320
          );
          baseGrad.addColorStop(0, 'rgba(15, 23, 42, 0.24)');
          baseGrad.addColorStop(0.55, 'rgba(15, 23, 42, 0.08)');
          baseGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
          ctx.fillStyle = baseGrad;
          ctx.beginPath();
          ctx.ellipse(W / 2, imgBoxY + imgBoxH - 24, 310, 42, 0, 0, Math.PI * 2);
          ctx.fill();

          if (productImg) {
            ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
            ctx.shadowBlur = 28;
            ctx.shadowOffsetY = 14;
            drawImageContained(ctx, productImg, imgBoxX, imgBoxY, imgBoxW, imgBoxH - 26, 18);
          } else {
            drawFallbackProductArt(ctx, W / 2 - 220, imgBoxY + 40, 440, 440, tenantBrand.primary);
          }
          ctx.restore();

          // Nome limpo do produto + badge opcional de dosagem
          const textStartY = imgBoxY + imgBoxH + 28;
          ctx.save();
          ctx.fillStyle = '#0F172A';
          ctx.font = `800 48px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const titleLines = wrapTextLines(ctx, displayTitle, W - 150, 2);
          titleLines.forEach((line, i) => {
            ctx.fillText(line, W / 2, textStartY + i * 58);
          });

          let nextY = textStartY + titleLines.length * 58 + 10;
          if (displaySub) {
            ctx.font = `800 28px ${MARKETING_FONT_FAMILIES.body}`;
            const subLabel = wrapTextLines(ctx, displaySub, W - 260, 1)[0] || displaySub;
            const pillW = Math.min(W - 200, ctx.measureText(subLabel).width + 56);
            const pillH = 52;
            drawRoundedRect(ctx, W / 2 - pillW / 2, nextY, pillW, pillH, 26);
            ctx.fillStyle = tenantBrand.primary;
            ctx.fill();
            ctx.fillStyle = tenantBrand.textOnPrimary;
            ctx.fillText(subLabel, W / 2, nextY + pillH / 2 + 1);
            nextY += pillH + 18;
          }
          ctx.restore();

          // Selo de preço em formato Estrela / Explosão amarela (respeitando folga da pílula "De R$" acima)
          const hasOldPill = showOldPrice && pricing.hasDiscount;
          const starRadius = hasOldPill ? 174 : 186;
          const oldPillClearance = hasOldPill ? 52 : 20;
          const starCy = Math.min(
            contentBottomY - starRadius - 6,
            Math.max(nextY + starRadius + oldPillClearance, contentBottomY - starRadius - 22)
          );
          drawYellowStarburstPriceSeal(
            ctx,
            W / 2,
            starCy,
            starRadius,
            pricing,
            showOldPrice,
            tenantBrand
          );
        }
      } else {
        // Combo (2 ou 3 produtos) no estilo Varejo Popular
        const count = selectedProducts.length;
        const gap = isFeed45 ? 18 : 26;
        const itemH = Math.min(isFeed45 ? 250 : 340, Math.floor((contentAvailH - gap * (count - 1)) / count));
        const totalStackH = itemH * count + gap * (count - 1);
        const startY = contentTopY + Math.floor((contentAvailH - totalStackH) / 2);
        const cardX = 56;
        const cardW = W - 112;

        selectedProducts.forEach((product, idx) => {
          const productImg = productImgs[idx];
          const pricing = resolveProductPricing(product, promotions);
          const y = startY + idx * (itemH + gap);
          const formatted = formatProductTitleForStory(product.name, product.presentation);
          const itemTitle = idx === 0 && customProductTitle.trim() ? customProductTitle.trim() : formatted.title;
          const itemSub = idx === 0 && customProductSubtitle.trim() ? customProductSubtitle.trim() : formatted.subtitle;

          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
          ctx.shadowBlur = 24;
          ctx.shadowOffsetY = 10;
          drawRoundedRect(ctx, cardX, y, cardW, itemH, 32);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.restore();

          ctx.save();
          drawRoundedRect(ctx, cardX, y, cardW, itemH, 32);
          ctx.lineWidth = 3;
          ctx.strokeStyle = hexWithAlpha(tenantBrand.primary, 0.22);
          ctx.stroke();
          ctx.restore();

          const thumbSize = itemH - 36;
          const thumbX = cardX + 20;
          const thumbY = y + 18;

          if (productImg) {
            drawImageContained(ctx, productImg, thumbX, thumbY, thumbSize, thumbSize, 10);
          } else {
            drawFallbackProductArt(ctx, thumbX, thumbY, thumbSize, thumbSize, tenantBrand.primary);
          }

          const starR = Math.round(Math.min(itemH * 0.44, 118));
          const starCx = cardX + cardW - starR - 22;
          const starCy = y + itemH / 2 + (showOldPrice && pricing.hasDiscount ? 10 : 0);

          const infoX = thumbX + thumbSize + 24;
          const infoW = Math.max(180, starCx - starR - infoX - 20);

          ctx.save();
          ctx.fillStyle = '#0F172A';
          const titleSize = isFeed45 ? 30 : 34;
          ctx.font = `800 ${titleSize}px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const lines = wrapTextLines(ctx, itemTitle, infoW, 2);
          const blockCenterY = y + itemH / 2 - (itemSub ? 18 : 0);
          lines.forEach((line, lIdx) => {
            const offset = lines.length === 1 ? 0 : (lIdx - 0.5) * (titleSize + 8);
            ctx.fillText(line, infoX, blockCenterY + offset);
          });

          if (itemSub) {
            ctx.font = `700 21px ${MARKETING_FONT_FAMILIES.body}`;
            const subLine = wrapTextLines(ctx, itemSub, infoW - 24, 1)[0] || itemSub;
            const subW = Math.min(infoW, ctx.measureText(subLine).width + 30);
            const subY = blockCenterY + (lines.length === 1 ? 28 : titleSize + 14);
            drawRoundedRect(ctx, infoX, subY, subW, 38, 19);
            ctx.fillStyle = tenantBrand.primaryLight;
            ctx.fill();
            ctx.fillStyle = tenantBrand.primaryDark;
            ctx.fillText(subLine, infoX + 15, subY + 20);
          }
          ctx.restore();

          drawYellowStarburstPriceSeal(ctx, starCx, starCy, starR, pricing, showOldPrice, tenantBrand);
        });
      }

      // Rodapé institucional curvo (onda na cor primária + filete amarelo + logo + horário/WhatsApp/endereço)
      drawCurvedInstitutionalFooter(
        ctx,
        W,
        H,
        tenantBrand,
        logoImg,
        storeName,
        tenantFooterInfo,
        footerText,
        safeBottom,
        showWhatsappInFooter,
        'curved'
      );

      setIsRendering(false);
      return;
    }

    // =========================================================================
    // ESTILO 2: CLEAN / PERFUMARIA (Minimalista Editorial para Dermocosméticos)
    // =========================================================================
    if (styleId === 'clean_perfumaria') {
      const cleanBackdrop = backdropOverride === 'auto' ? effectiveBackdrop : effectiveBackdrop;
      drawCategoryContextualBackdrop(ctx, W, H, cleanBackdrop, tenantBrand);

      // Moldura arquitetônica delicada
      ctx.save();
      ctx.strokeStyle = hexWithAlpha(tenantBrand.primary, 0.16);
      ctx.lineWidth = 2;
      drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 36);
      ctx.stroke();
      ctx.restore();

      // Cabeçalho minimalista
      const kickerText = (headline.trim() || 'SELEÇÃO ESPECIAL').toUpperCase();
      ctx.save();
      ctx.fillStyle = tenantBrand.primary;
      ctx.font = `700 26px ${MARKETING_FONT_FAMILIES.body}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(kickerText, W / 2, safeTop + 34);

      ctx.fillStyle = hexWithAlpha(tenantBrand.primary, 0.35);
      ctx.fillRect(W / 2 - 48, safeTop + 62, 96, 3);
      ctx.restore();

      const contentTopY = safeTop + 90;
      const footerReserveH = (isFeed45 ? 210 : 244) + safeBottom;
      const contentBottomY = H - footerReserveH - 20;
      const contentAvailH = Math.max(360, contentBottomY - contentTopY);

      if (selectedProducts.length === 0) {
        ctx.save();
        ctx.fillStyle = '#64748B';
        ctx.font = `600 34px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.textAlign = 'center';
        ctx.fillText('Selecione um produto para visualizar', W / 2, contentTopY + contentAvailH / 2);
        ctx.restore();
      } else if (mode === 'single' || selectedProducts.length === 1) {
        const product = selectedProducts[0];
        const productImg = productImgs[0];
        const pricing = resolveProductPricing(product, promotions);
        const displayTitle = customProductTitle.trim() || autoFormattedPrimary.title || product.name;
        const displaySub = customProductSubtitle.trim() || product.manufacturer || '';

        // Pré-calcula a altura real do bloco de texto + preço (cursorY explícito com textBaseline = 'top')
        const hasOldPriceLine = showOldPrice && pricing.hasDiscount;
        const titleFontSize = isFeed45 ? 40 : 46;
        const titleLineH = isFeed45 ? 48 : 56;
        const subFontSize = isFeed45 ? 22 : 24;
        const oldFontSize = isFeed45 ? 25 : 28;
        const oldToPriceGap = isFeed45 ? 22 : 32; // folga mínima garantida entre "De R$" e preço principal
        const mainPriceSize = isFeed45 ? 88 : 108;

        ctx.save();
        ctx.font = `700 ${titleFontSize}px ${MARKETING_FONT_FAMILIES.display}`;
        const titleLines = wrapTextLines(ctx, displayTitle, W - 180, 2);
        ctx.restore();

        const subBlockH = displaySub ? subFontSize + (isFeed45 ? 16 : 20) : 0;
        const titleBlockH = titleLines.length * titleLineH;
        const titleToPriceGap = isFeed45 ? 24 : 34;
        const oldPriceBlockH = hasOldPriceLine ? oldFontSize + oldToPriceGap : 0;
        const mainPriceBlockH = Math.round(mainPriceSize * 1.04);
        const totalTextAndPriceH =
          subBlockH + titleBlockH + titleToPriceGap + oldPriceBlockH + mainPriceBlockH;

        const stageToInfoGap = isFeed45 ? 26 : 38;
        const maxStageH = Math.max(
          isFeed45 ? 360 : 560,
          contentAvailH - totalTextAndPriceH - stageToInfoGap - (isFeed45 ? 16 : 28)
        );
        const stageH = Math.min(
          isFeed45 ? Math.round(contentAvailH * 0.56) : Math.round(contentAvailH * 0.54),
          maxStageH
        );
        const stageTopY = contentTopY + (isFeed45 ? 6 : 14);
        const podiumCenterY = stageTopY + stageH - (isFeed45 ? 36 : 44);

        // Moldura suave + pódio minimalista com produto bem centralizado (sem espaço branco ocioso no topo)
        ctx.save();
        const framePadX = isFeed45 ? 108 : 112;
        const frameW = W - framePadX * 2;
        drawRoundedRect(ctx, framePadX, stageTopY, frameW, stageH, 36);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = hexWithAlpha(tenantBrand.primary, 0.12);
        ctx.stroke();

        const podGrad = ctx.createLinearGradient(0, podiumCenterY - 26, 0, podiumCenterY + 52);
        podGrad.addColorStop(0, '#FFFFFF');
        podGrad.addColorStop(1, mixHex(tenantBrand.primary, '#FFFFFF', 0.86));
        ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
        ctx.shadowBlur = 28;
        ctx.shadowOffsetY = 12;
        ctx.beginPath();
        ctx.ellipse(W / 2, podiumCenterY + 6, isFeed45 ? 270 : 320, 38, 0, 0, Math.PI * 2);
        ctx.fillStyle = podGrad;
        ctx.fill();
        ctx.restore();

        // Foto centralizada dentro da moldura/pódio ocupando toda a área útil
        ctx.save();
        const imgPadX = isFeed45 ? 44 : 52;
        const imgBoxX = framePadX + imgPadX;
        const imgBoxY = stageTopY + 18;
        const imgBoxW = frameW - imgPadX * 2;
        const imgBoxH = Math.max(200, podiumCenterY - imgBoxY + 14);
        if (productImg) {
          ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
          ctx.shadowBlur = 26;
          ctx.shadowOffsetY = 14;
          drawImageContained(ctx, productImg, imgBoxX, imgBoxY, imgBoxW, imgBoxH, 10);
        } else {
          drawFallbackProductArt(ctx, W / 2 - 190, imgBoxY + 16, 380, imgBoxH - 32, tenantBrand.primary);
        }
        ctx.restore();

        // Selo discreto % OFF se houver desconto
        if (showOldPrice && pricing.hasDiscount && pricing.discountPercent >= 3) {
          ctx.save();
          const bW = 164;
          const bH = 52;
          const bX = framePadX + frameW - bW - 22;
          const bY = stageTopY + 22;
          drawRoundedRect(ctx, bX, bY, bW, bH, 26);
          ctx.fillStyle = tenantBrand.primary;
          ctx.fill();
          ctx.fillStyle = tenantBrand.textOnPrimary;
          ctx.font = `800 23px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`-${pricing.discountPercent}% OFF`, bX + bW / 2, bY + bH / 2 + 1);
          ctx.restore();
        }

        // === Fluxo vertical explícito (textBaseline = 'top') — ZERO sobreposição entre título, De R$ e Por R$ ===
        const remainBelowStage = Math.max(totalTextAndPriceH, contentBottomY - (stageTopY + stageH));
        let cursorY =
          stageTopY + stageH + Math.max(stageToInfoGap, Math.floor((remainBelowStage - totalTextAndPriceH) / 2));

        ctx.save();
        ctx.textBaseline = 'top';
        ctx.textAlign = 'center';

        if (displaySub) {
          ctx.fillStyle = tenantBrand.primary;
          ctx.font = `700 ${subFontSize}px ${MARKETING_FONT_FAMILIES.body}`;
          const cleanSub = wrapTextLines(ctx, displaySub.toUpperCase(), W - 200, 1)[0] || displaySub.toUpperCase();
          ctx.fillText(cleanSub, W / 2, cursorY);
          cursorY += subBlockH;
        }

        ctx.fillStyle = '#0F172A';
        ctx.font = `700 ${titleFontSize}px ${MARKETING_FONT_FAMILIES.display}`;
        titleLines.forEach((line, i) => {
          ctx.fillText(line, W / 2, cursorY + i * titleLineH);
        });
        cursorY += titleBlockH + titleToPriceGap;

        // 1. Preço anterior riscado ("De R$ XX,XX") com linha centralizada no texto
        if (hasOldPriceLine) {
          const oldTxt = `De R$ ${formatBRL(pricing.originalPrice)}`;
          ctx.fillStyle = '#94A3B8';
          ctx.font = `600 ${oldFontSize}px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(oldTxt, W / 2, cursorY);

          const ow = ctx.measureText(oldTxt).width;
          const strikeY = cursorY + Math.round(oldFontSize * 0.54);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(W / 2 - ow / 2 - 6, strikeY);
          ctx.lineTo(W / 2 + ow / 2 + 6, strikeY);
          ctx.stroke();

          // Avança cursorY com folga explícita (22px no 4:5 | 32px no 9:16)
          cursorY += oldFontSize + oldToPriceGap;
        }

        // 2. Bloco de preço principal ("R$" + reais + centavos) desenhado ABAIXO do cursorY
        const { reais, centavos } = splitBRL(pricing.finalPrice);
        ctx.fillStyle = tenantBrand.primaryDark;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        const rsFontSize = isFeed45 ? 36 : 40;
        const centFontSize = Math.round(mainPriceSize * 0.48);

        ctx.font = `700 ${rsFontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        const rsW = ctx.measureText('R$ ').width;
        ctx.font = `800 ${mainPriceSize}px ${MARKETING_FONT_FAMILIES.display}`;
        const rW = ctx.measureText(reais).width;
        ctx.font = `800 ${centFontSize}px ${MARKETING_FONT_FAMILIES.display}`;
        const cW = ctx.measureText(`,${centavos}`).width;

        let px = W / 2 - (rsW + rW + cW) / 2;
        ctx.font = `700 ${rsFontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.fillText('R$ ', px, cursorY + Math.round(mainPriceSize * 0.44));
        px += rsW;
        ctx.font = `800 ${mainPriceSize}px ${MARKETING_FONT_FAMILIES.display}`;
        ctx.fillText(reais, px, cursorY);
        px += rW;
        ctx.font = `800 ${centFontSize}px ${MARKETING_FONT_FAMILIES.display}`;
        ctx.fillText(`,${centavos}`, px, cursorY + Math.round(mainPriceSize * 0.12));
        ctx.restore();
      } else {
        // Combo minimalista (2-3 produtos) com espaçamento explícito sem sobreposição
        const count = selectedProducts.length;
        const gap = isFeed45 ? 18 : 26;
        const itemH = Math.min(isFeed45 ? 250 : 350, Math.floor((contentAvailH - gap * (count - 1)) / count));
        const totalStackH = itemH * count + gap * (count - 1);
        const startY = contentTopY + Math.floor((contentAvailH - totalStackH) / 2);

        selectedProducts.forEach((product, idx) => {
          const productImg = productImgs[idx];
          const pricing = resolveProductPricing(product, promotions);
          const y = startY + idx * (itemH + gap);
          const formatted = formatProductTitleForStory(product.name, product.presentation);
          const itemTitle = idx === 0 && customProductTitle.trim() ? customProductTitle.trim() : formatted.title;

          ctx.save();
          drawRoundedRect(ctx, 72, y, W - 144, itemH, 28);
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = hexWithAlpha(tenantBrand.primary, 0.14);
          ctx.stroke();

          const thumbSize = itemH - 36;
          if (productImg) {
            drawImageContained(ctx, productImg, 92, y + 18, thumbSize, thumbSize, 12);
          } else {
            drawFallbackProductArt(ctx, 92, y + 18, thumbSize, thumbSize, tenantBrand.primary);
          }

          const infoX = 92 + thumbSize + 28;
          const infoW = W - 92 - infoX - 24;
          const titleSz = isFeed45 ? 28 : 33;
          const titleLH = isFeed45 ? 34 : 40;
          ctx.fillStyle = '#0F172A';
          ctx.font = `700 ${titleSz}px ${MARKETING_FONT_FAMILIES.display}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          const lines = wrapTextLines(ctx, itemTitle, infoW, 2);
          lines.forEach((line, lIdx) => {
            ctx.fillText(line, infoX, y + 26 + lIdx * titleLH);
          });

          const mainSz = isFeed45 ? 46 : 54;
          const oldSz = isFeed45 ? 21 : 23;
          const oldGap = isFeed45 ? 10 : 14;
          const mainPriceY = y + itemH - mainSz - 22;

          if (showOldPrice && pricing.hasDiscount) {
            const oldY = mainPriceY - oldSz - oldGap;
            ctx.fillStyle = '#94A3B8';
            ctx.font = `600 ${oldSz}px ${MARKETING_FONT_FAMILIES.body}`;
            const oldTxt = `De R$ ${formatBRL(pricing.originalPrice)}`;
            ctx.fillText(oldTxt, infoX, oldY);
            const ow = ctx.measureText(oldTxt).width;
            const sy = oldY + Math.round(oldSz * 0.54);
            ctx.strokeStyle = '#94A3B8';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(infoX - 2, sy);
            ctx.lineTo(infoX + ow + 2, sy);
            ctx.stroke();
          }

          ctx.fillStyle = tenantBrand.primaryDark;
          ctx.font = `800 ${mainSz}px ${MARKETING_FONT_FAMILIES.display}`;
          ctx.fillText(`R$ ${formatBRL(pricing.finalPrice)}`, infoX, mainPriceY);
          ctx.restore();
        });
      }

      drawCurvedInstitutionalFooter(
        ctx,
        W,
        H,
        tenantBrand,
        logoImg,
        storeName,
        tenantFooterInfo,
        footerText,
        safeBottom,
        showWhatsappInFooter,
        'minimal'
      );

      setIsRendering(false);
      return;
    }

    // =========================================================================
    // ESTILO 3: OFERTA RELÂMPAGO (Alto Contraste Vibrante + % OFF Gigante)
    // =========================================================================
    if (styleId === 'oferta_relampago') {
      const flashGrad = ctx.createLinearGradient(0, 0, W, H);
      flashGrad.addColorStop(0, '#7F1D1D');
      flashGrad.addColorStop(0.45, '#DC2626');
      flashGrad.addColorStop(1, '#450A0A');
      ctx.fillStyle = flashGrad;
      ctx.fillRect(0, 0, W, H);

      // Raios radiais energéticos no fundo
      ctx.save();
      ctx.translate(W / 2, H * 0.42);
      ctx.fillStyle = 'rgba(254, 240, 138, 0.08)';
      for (let i = 0; i < 16; i++) {
        const a1 = (i * Math.PI * 2) / 16;
        const a2 = a1 + Math.PI / 24;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a1) * 1400, Math.sin(a1) * 1400);
        ctx.lineTo(Math.cos(a2) * 1400, Math.sin(a2) * 1400);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      let topCursorY = safeTop;
      if (greetingText.trim()) {
        ctx.save();
        ctx.font = `400 ${isFeed45 ? 58 : 74}px ${MARKETING_FONT_FAMILIES.script}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#FEF08A';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 5;
        const gy = topCursorY + (isFeed45 ? 32 : 42);
        ctx.fillText(greetingText.trim(), W / 2, gy);
        ctx.restore();
        topCursorY = gy + (isFeed45 ? 48 : 66);
      } else {
        topCursorY += isFeed45 ? 20 : 38;
      }

      const ribbonH = isFeed45 ? 84 : 104;
      const ribbonY = topCursorY + ribbonH / 2;
      drawTiltedPromoRibbon(
        ctx,
        W / 2,
        ribbonY,
        ribbonText || 'OFERTA RELÂMPAGO',
        '#111827',
        '#FACC15',
        isFeed45 ? 740 : 860,
        ribbonH
      );

      const contentTopY = ribbonY + ribbonH / 2 + (isFeed45 ? 24 : 36);
      const footerReserveH = (isFeed45 ? 228 : 258) + safeBottom;
      const contentBottomY = H - footerReserveH - 18;
      const contentAvailH = Math.max(360, contentBottomY - contentTopY);

      if (selectedProducts.length === 0) {
        ctx.save();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 34px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.textAlign = 'center';
        ctx.fillText('Selecione um produto ao lado', W / 2, contentTopY + contentAvailH / 2);
        ctx.restore();
      } else if (mode === 'single' || selectedProducts.length === 1) {
        const product = selectedProducts[0];
        const productImg = productImgs[0];
        const pricing = resolveProductPricing(product, promotions);
        const displayTitle = customProductTitle.trim() || autoFormattedPrimary.title || product.name;
        const displaySub = customProductSubtitle.trim();

        const cardX = 66;
        const cardW = W - 132;
        const cardH = Math.min(contentAvailH, isFeed45 ? 710 : 1060);
        const cardY = contentTopY + Math.floor((contentAvailH - cardH) / 2);

        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
        ctx.shadowBlur = 40;
        ctx.shadowOffsetY = 18;
        drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 42);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = '#FACC15';
        ctx.stroke();
        ctx.restore();

        // Foto em destaque
        const imgH = isFeed45 ? Math.round(cardH * 0.48) : Math.round(cardH * 0.52);
        if (productImg) {
          drawImageContained(ctx, productImg, cardX + 56, cardY + 28, cardW - 112, imgH - 28, 16);
        } else {
          drawFallbackProductArt(ctx, cardX + 56, cardY + 28, cardW - 112, imgH - 28, '#DC2626');
        }

        // Badge gigante % OFF no canto superior direito
        const badgeR = isFeed45 ? 86 : 104;
        const badgeCx = cardX + cardW - badgeR - 14;
        const badgeCy = cardY + badgeR + 14;
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.34)';
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 8;
        drawStarburstPath(ctx, badgeCx, badgeCy, 16, badgeR, badgeR * 0.84);
        ctx.fillStyle = '#111827';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#FACC15';
        ctx.stroke();
        ctx.shadowColor = 'transparent';

        ctx.fillStyle = '#FACC15';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (pricing.hasDiscount && pricing.discountPercent >= 1) {
          ctx.font = `900 ${Math.round(badgeR * 0.68)}px ${MARKETING_FONT_FAMILIES.condensed}`;
          ctx.fillText(`-${pricing.discountPercent}%`, badgeCx, badgeCy - badgeR * 0.14);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `900 ${Math.round(badgeR * 0.34)}px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.fillText('OFF', badgeCx, badgeCy + badgeR * 0.36);
        } else {
          ctx.font = `900 ${Math.round(badgeR * 0.42)}px ${MARKETING_FONT_FAMILIES.condensed}`;
          ctx.fillText('PREÇO', badgeCx, badgeCy - badgeR * 0.16);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `900 ${Math.round(badgeR * 0.44)}px ${MARKETING_FONT_FAMILIES.condensed}`;
          ctx.fillText('HOJE!', badgeCx, badgeCy + badgeR * 0.26);
        }
        ctx.restore();

        // Título + Subtítulo
        ctx.save();
        const tY = cardY + imgH + 34;
        ctx.fillStyle = '#0F172A';
        ctx.font = `800 ${isFeed45 ? 38 : 44}px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = wrapTextLines(ctx, displayTitle, cardW - 96, 2);
        lines.forEach((line, i) => {
          ctx.fillText(line, W / 2, tY + i * (isFeed45 ? 44 : 52));
        });
        if (displaySub) {
          ctx.fillStyle = '#475569';
          ctx.font = `700 24px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.fillText(
            wrapTextLines(ctx, displaySub, cardW - 120, 1)[0] || displaySub,
            W / 2,
            tY + lines.length * (isFeed45 ? 44 : 52) + 8
          );
        }
        ctx.restore();

        // Faixa de preço gigante preto + amarelo (cursor vertical explícito com textBaseline = 'top')
        const hasFlashOld = showOldPrice && pricing.hasDiscount;
        const priceH = isFeed45 ? 184 : 224;
        const priceY = cardY + cardH - priceH - 24;
        ctx.save();
        drawRoundedRect(ctx, cardX + 36, priceY, cardW - 72, priceH, 28);
        ctx.fillStyle = '#111827';
        ctx.fill();

        const oldSz = isFeed45 ? 24 : 28;
        const rSize = isFeed45 ? 102 : 126;
        const oldGap = isFeed45 ? 16 : 22;
        const innerContentH = (hasFlashOld ? oldSz + oldGap : 0) + rSize;
        let priceCursorY = priceY + Math.max(14, Math.floor((priceH - innerContentH) / 2));

        if (hasFlashOld) {
          const oldTxt = `DE R$ ${formatBRL(pricing.originalPrice)}`;
          ctx.fillStyle = '#CBD5E1';
          ctx.font = `700 ${oldSz}px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(oldTxt, W / 2, priceCursorY);
          const ow = ctx.measureText(oldTxt).width;
          const strikeY = priceCursorY + Math.round(oldSz * 0.52);
          ctx.strokeStyle = '#EF4444';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(W / 2 - ow / 2 - 6, strikeY);
          ctx.lineTo(W / 2 + ow / 2 + 6, strikeY);
          ctx.stroke();
          priceCursorY += oldSz + oldGap;
        }

        const { reais, centavos } = splitBRL(pricing.finalPrice);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';

        const rsSz = isFeed45 ? 38 : 44;
        const centSz = Math.round(rSize * 0.52);
        ctx.font = `800 ${rsSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        const rsW = ctx.measureText('POR R$ ').width;
        ctx.font = `900 ${rSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
        const rW = ctx.measureText(reais).width;
        ctx.font = `900 ${centSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        const cW = ctx.measureText(`,${centavos}`).width;

        let px = W / 2 - (rsW + rW + cW) / 2;
        ctx.font = `800 ${rsSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText('POR R$ ', px, priceCursorY + Math.round(rSize * 0.42));
        px += rsW;
        ctx.fillStyle = '#FACC15';
        ctx.font = `900 ${rSize}px ${MARKETING_FONT_FAMILIES.condensed}`;
        ctx.fillText(reais, px, priceCursorY);
        px += rW;
        ctx.font = `900 ${centSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        ctx.fillText(`,${centavos}`, px, priceCursorY + Math.round(rSize * 0.08));
        ctx.restore();
      } else {
        // Combo Oferta Relâmpago (2-3 produtos)
        const count = selectedProducts.length;
        const gap = isFeed45 ? 18 : 26;
        const itemH = Math.min(isFeed45 ? 250 : 340, Math.floor((contentAvailH - gap * (count - 1)) / count));
        const totalStackH = itemH * count + gap * (count - 1);
        const startY = contentTopY + Math.floor((contentAvailH - totalStackH) / 2);

        selectedProducts.forEach((product, idx) => {
          const productImg = productImgs[idx];
          const pricing = resolveProductPricing(product, promotions);
          const y = startY + idx * (itemH + gap);
          const formatted = formatProductTitleForStory(product.name, product.presentation);
          const itemTitle = idx === 0 && customProductTitle.trim() ? customProductTitle.trim() : formatted.title;

          ctx.save();
          drawRoundedRect(ctx, 64, y, W - 128, itemH, 30);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.lineWidth = 4;
          ctx.strokeStyle = '#FACC15';
          ctx.stroke();

          const thumbSize = itemH - 36;
          if (productImg) {
            drawImageContained(ctx, productImg, 84, y + 18, thumbSize, thumbSize, 10);
          } else {
            drawFallbackProductArt(ctx, 84, y + 18, thumbSize, thumbSize, '#DC2626');
          }

          if (pricing.hasDiscount && pricing.discountPercent >= 1) {
            drawRoundedRect(ctx, 90, y + 24, 128, 42, 12);
            ctx.fillStyle = '#111827';
            ctx.fill();
            ctx.fillStyle = '#FACC15';
            ctx.font = `900 24px ${MARKETING_FONT_FAMILIES.condensed}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`-${pricing.discountPercent}% OFF`, 90 + 64, y + 46);
          }

          const infoX = 84 + thumbSize + 28;
          const infoW = W - 84 - infoX - 24;
          ctx.fillStyle = '#0F172A';
          ctx.font = `800 ${isFeed45 ? 28 : 34}px ${MARKETING_FONT_FAMILIES.body}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          const lines = wrapTextLines(ctx, itemTitle, infoW, 2);
          lines.forEach((line, lIdx) => ctx.fillText(line, infoX, y + 24 + lIdx * (isFeed45 ? 34 : 40)));

          const pillH = isFeed45 ? 70 : 86;
          const pillY = y + itemH - pillH - 18;
          if (showOldPrice && pricing.hasDiscount) {
            const oldSz = isFeed45 ? 20 : 22;
            const oldY = pillY - oldSz - 10;
            const oldTxt = `De R$ ${formatBRL(pricing.originalPrice)}`;
            ctx.fillStyle = '#64748B';
            ctx.font = `700 ${oldSz}px ${MARKETING_FONT_FAMILIES.body}`;
            ctx.textBaseline = 'top';
            ctx.fillText(oldTxt, infoX + 6, oldY);
            const ow = ctx.measureText(oldTxt).width;
            const sy = oldY + Math.round(oldSz * 0.54);
            ctx.strokeStyle = '#EF4444';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(infoX + 4, sy);
            ctx.lineTo(infoX + 8 + ow, sy);
            ctx.stroke();
          }
          drawRoundedRect(ctx, infoX, pillY, Math.min(infoW, 360), pillH, 20);
          ctx.fillStyle = '#111827';
          ctx.fill();
          ctx.fillStyle = '#FACC15';
          ctx.font = `900 ${isFeed45 ? 46 : 56}px ${MARKETING_FONT_FAMILIES.condensed}`;
          ctx.textBaseline = 'middle';
          ctx.fillText(`R$ ${formatBRL(pricing.finalPrice)}`, infoX + 24, pillY + pillH / 2 + 2);
          ctx.restore();
        });
      }

      drawCurvedInstitutionalFooter(
        ctx,
        W,
        H,
        tenantBrand,
        logoImg,
        storeName,
        tenantFooterInfo,
        footerText,
        safeBottom,
        showWhatsappInFooter,
        'curved'
      );

      setIsRendering(false);
      return;
    }

    // =========================================================================
    // ESTILO 4: CLÁSSICO FARMAFLOW (Visual original preservado + suporte 4:5)
    // =========================================================================
    const scaleY = H / CANVAS_HEIGHT;
    const yPos = (v: number) => Math.round(v * scaleY);

    // Limpa e desenha fundo gradiente
    const bgGrad = ctx.createLinearGradient(0, 0, W * 0.4, H);
    bgGrad.addColorStop(0, theme.bgStops[0]);
    bgGrad.addColorStop(0.52, theme.bgStops[1]);
    bgGrad.addColorStop(1, theme.bgStops[2]);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Geometria de fundo sob medida para cada tema (vetorial nítido)
    ctx.save();
    if (themeId === 'flash') {
      ctx.fillStyle = theme.patternColor;
      for (let i = -300; i < W + 600; i += 240) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + 90, 0);
        ctx.lineTo(i - 420, H);
        ctx.lineTo(i - 510, H);
        ctx.closePath();
        ctx.fill();
      }
      // Halo suave central atrás do produto
      const halo = ctx.createRadialGradient(W / 2, Math.round(H * 0.43), 40, W / 2, Math.round(H * 0.43), 520);
      halo.addColorStop(0, 'rgba(254, 240, 138, 0.22)');
      halo.addColorStop(1, 'rgba(254, 240, 138, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, Math.round(H * 0.14), W, Math.round(H * 0.6));
    } else if (themeId === 'health') {
      // Arcos suaves clínicos
      ctx.strokeStyle = theme.patternColor;
      ctx.lineWidth = 42;
      ctx.beginPath();
      ctx.arc(W - 100, 240, 340, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(100, H - 460, 410, 0, Math.PI * 2);
      ctx.stroke();
    } else if (themeId === 'beauty') {
      // Moldura editorial delicada + arcos botânicos suaves
      ctx.fillStyle = theme.patternColor;
      ctx.beginPath();
      ctx.arc(W - 120, 180, 320, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(120, H - 240, 360, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(157, 23, 77, 0.14)';
      ctx.lineWidth = 3;
      drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 42);
      ctx.stroke();
    } else if (themeId === 'dark') {
      // Grade sutil + brilho de palco neon
      ctx.strokeStyle = theme.patternColor;
      ctx.lineWidth = 2;
      for (let gx = 0; gx <= W; gx += 90) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, H);
        ctx.stroke();
      }
      for (let gy = 0; gy <= H; gy += 90) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(W, gy);
        ctx.stroke();
      }
      const glow = ctx.createRadialGradient(W / 2, Math.round(H * 0.4), 60, W / 2, Math.round(H * 0.4), 540);
      glow.addColorStop(0, 'rgba(253, 224, 71, 0.16)');
      glow.addColorStop(1, 'rgba(253, 224, 71, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, Math.round(H * 0.1), W, Math.round(H * 0.6));
    }
    ctx.restore();

    const fontStack = '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, sans-serif';

    // === 1. CABEÇALHO COM IDENTIDADE DA FARMÁCIA ===
    const headerX = 72;
    const headerY = isFeed45 ? 44 : 74;
    const headerW = W - 144;
    const headerH = isFeed45 ? 120 : 148;

    ctx.save();
    drawRoundedRect(ctx, headerX, headerY, headerW, headerH, 34);
    ctx.fillStyle = theme.headerBg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = theme.headerBorder;
    ctx.stroke();

    // Logo ou monograma
    const logoBoxSize = isFeed45 ? 86 : 104;
    const logoX = headerX + 24;
    const logoY = headerY + (headerH - logoBoxSize) / 2;

    if (logoImg) {
      drawRoundedRect(ctx, logoX, logoY, logoBoxSize, logoBoxSize, 24);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.save();
      drawRoundedRect(ctx, logoX, logoY, logoBoxSize, logoBoxSize, 24);
      ctx.clip();
      drawImageContained(ctx, logoImg, logoX, logoY, logoBoxSize, logoBoxSize, 10);
      ctx.restore();
    } else {
      drawStoreMonogram(ctx, logoX, logoY, logoBoxSize, storeName, tenant?.primaryColor || '#10B981');
    }

    // Nome da farmácia + selo Entrega Rápida
    const textStartX = logoX + logoBoxSize + 28;
    const sealW = showDeliverySeal ? 248 : 0;
    const maxNameW = headerW - (logoBoxSize + 76) - (showDeliverySeal ? sealW + 18 : 0);

    ctx.fillStyle = theme.headerText;
    ctx.font = `800 ${isFeed45 ? 32 : 36}px ${fontStack}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const nameLines = wrapTextLines(ctx, storeName, maxNameW, 2);
    if (nameLines.length === 1) {
      ctx.fillText(nameLines[0], textStartX, headerY + headerH / 2 - 14);
      ctx.fillStyle = theme.headerSubtext;
      ctx.font = `600 ${isFeed45 ? 21 : 23}px ${fontStack}`;
      const locationText = [tenant?.neighborhood, tenant?.city].filter(Boolean).join(' • ') || 'Farmácia Online';
      ctx.fillText(
        wrapTextLines(ctx, locationText, maxNameW, 1)[0] || '',
        textStartX,
        headerY + headerH / 2 + 22
      );
    } else {
      ctx.fillText(nameLines[0], textStartX, headerY + headerH / 2 - 20);
      ctx.fillText(nameLines[1], textStartX, headerY + headerH / 2 + 20);
    }

    // Selo "Entrega Rápida"
    if (showDeliverySeal) {
      const sealH = 60;
      const sealX = headerX + headerW - sealW - 22;
      const sealY = headerY + (headerH - sealH) / 2;
      drawRoundedRect(ctx, sealX, sealY, sealW, sealH, 30);
      ctx.fillStyle = theme.deliveryBadgeBg;
      ctx.fill();

      ctx.fillStyle = theme.deliveryBadgeText;
      ctx.beginPath();
      ctx.moveTo(sealX + 34, sealY + 15);
      ctx.lineTo(sealX + 20, sealY + 33);
      ctx.lineTo(sealX + 31, sealY + 33);
      ctx.lineTo(sealX + 26, sealY + 46);
      ctx.lineTo(sealX + 41, sealY + 27);
      ctx.lineTo(sealX + 30, sealY + 27);
      ctx.closePath();
      ctx.fill();

      ctx.font = `800 22px ${fontStack}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('ENTREGA RÁPIDA', sealX + 49, sealY + sealH / 2 + 1);
    }
    ctx.restore();

    // === 2. TÍTULO DO TOPO ===
    const displayHeadline = (headline.trim() || 'OFERTA DO DIA').toUpperCase();
    ctx.save();
    let headlineSize = isFeed45 ? 60 : 76;
    ctx.font = `900 ${headlineSize}px ${fontStack}`;
    while (ctx.measureText(displayHeadline).width > W - 144 && headlineSize > 40) {
      headlineSize -= 4;
      ctx.font = `900 ${headlineSize}px ${fontStack}`;
    }

    const headlineY = isFeed45 ? 222 : 294;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (!theme.isLightTheme) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
    }
    ctx.fillStyle = theme.headlineColor;
    ctx.fillText(displayHeadline, W / 2, headlineY);
    ctx.restore();

    // Linha decorativa minimalista abaixo do título
    ctx.save();
    drawRoundedRect(ctx, W / 2 - 90, isFeed45 ? 260 : 344, 180, 8, 4);
    ctx.fillStyle = theme.accentBg;
    ctx.fill();
    ctx.restore();

    // === 3. CONTEÚDO CENTRAL (DESTAQUE ÚNICO OU COMBO ATÉ 3 PRODUTOS) ===
    const classicCardTop = isFeed45 ? 286 : 392;
    const classicCardH = isFeed45 ? 856 : 1044;

    if (selectedProducts.length === 0) {
      ctx.save();
      drawRoundedRect(ctx, 84, classicCardTop + 20, W - 168, classicCardH - 40, 44);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.fillStyle = theme.cardSubtext;
      ctx.font = `700 38px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Selecione um produto ao lado', W / 2, classicCardTop + classicCardH / 2 - 30);
      ctx.font = `500 28px ${fontStack}`;
      ctx.fillText(`para visualizar sua arte em ${aspectRatio}`, W / 2, classicCardTop + classicCardH / 2 + 30);
      ctx.restore();
    } else if (mode === 'single' || selectedProducts.length === 1) {
      const product = selectedProducts[0];
      const productImg = productImgs[0];
      const pricing = resolveProductPricing(product, promotions);
      const displayName = customProductTitle.trim() || product.name;
      const displaySub =
        customProductSubtitle.trim() ||
        [product.manufacturer, product.presentation]
          .filter((v) => v && String(v).trim().length > 0)
          .join(' · ');

      const cardX = 76;
      const cardY = classicCardTop;
      const cardW = W - 152;
      const cardH = classicCardH;

      ctx.save();
      ctx.shadowColor = theme.isLightTheme
        ? 'rgba(131, 24, 67, 0.12)'
        : 'rgba(0, 0, 0, 0.32)';
      ctx.shadowBlur = 46;
      ctx.shadowOffsetY = 20;
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 48);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.restore();

      ctx.save();
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 48);
      ctx.lineWidth = 4;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();
      ctx.restore();

      // Área da foto do produto (grande e limpa)
      const imgAreaX = cardX + 54;
      const imgAreaY = cardY + (isFeed45 ? 32 : 46);
      const imgAreaW = cardW - 108;
      const imgAreaH = isFeed45 ? 396 : 510;

      ctx.save();
      drawRoundedRect(ctx, imgAreaX, imgAreaY, imgAreaW, imgAreaH, 34);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();

      const floorGrad = ctx.createRadialGradient(
        imgAreaX + imgAreaW / 2,
        imgAreaY + imgAreaH - 36,
        20,
        imgAreaX + imgAreaW / 2,
        imgAreaY + imgAreaH - 36,
        290
      );
      floorGrad.addColorStop(0, 'rgba(15, 23, 42, 0.08)');
      floorGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
      ctx.fillStyle = floorGrad;
      ctx.fillRect(imgAreaX, imgAreaY + imgAreaH - 120, imgAreaW, 120);

      if (productImg) {
        drawImageContained(ctx, productImg, imgAreaX, imgAreaY, imgAreaW, imgAreaH, 22);
      } else {
        drawFallbackProductArt(ctx, imgAreaX, imgAreaY, imgAreaW, imgAreaH, theme.accentBg);
      }
      ctx.restore();

      if (showOldPrice && pricing.hasDiscount && pricing.discountPercent >= 1) {
        const badgeW = 248;
        const badgeH = isFeed45 ? 80 : 92;
        const badgeX = cardX + cardW - badgeW - 34;
        const badgeY = cardY + 30;

        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 8;
        drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 26);
        ctx.fillStyle = theme.discountBadgeBg;
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.fillStyle = theme.discountBadgeText;
        ctx.font = `900 ${isFeed45 ? 36 : 40}px ${fontStack}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`-${pricing.discountPercent}% OFF`, badgeX + badgeW / 2, badgeY + badgeH / 2 + 2);
        ctx.restore();
      }

      // Divisor sutil entre foto e informações
      const dividerY = imgAreaY + imgAreaH + 18;
      ctx.save();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.07)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cardX + 64, dividerY);
      ctx.lineTo(cardX + cardW - 64, dividerY);
      ctx.stroke();
      ctx.restore();

      // Nome do Produto (até 2 linhas bem ajustadas)
      ctx.save();
      ctx.fillStyle = theme.cardText;
      ctx.font = `800 ${isFeed45 ? 40 : 44}px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const titleLines = wrapTextLines(ctx, displayName, cardW - 110, 2);
      const titleCenterY =
        titleLines.length === 1 ? dividerY + (isFeed45 ? 52 : 64) : dividerY + (isFeed45 ? 44 : 52);
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, W / 2, titleCenterY + idx * (isFeed45 ? 48 : 54));
      });

      if (displaySub) {
        ctx.fillStyle = theme.cardSubtext;
        ctx.font = `600 26px ${fontStack}`;
        const subLine = wrapTextLines(ctx, displaySub, cardW - 140, 1)[0] || '';
        ctx.fillText(
          subLine,
          W / 2,
          titleCenterY + (titleLines.length === 1 ? 52 : 96)
        );
      }
      ctx.restore();

      // Bloco de Preço Gigante
      const priceBoxX = cardX + 54;
      const priceBoxW = cardW - 108;
      const priceBoxH = isFeed45 ? 198 : 228;
      const priceBoxY = cardY + cardH - priceBoxH - (isFeed45 ? 34 : 46);

      ctx.save();
      drawRoundedRect(ctx, priceBoxX, priceBoxY, priceBoxW, priceBoxH, 34);
      ctx.fillStyle = theme.priceHighlightBg;
      ctx.fill();

      const { reais, centavos } = splitBRL(pricing.finalPrice);
      const effectiveShowOld = showOldPrice && pricing.hasDiscount;
      const priceCenterY = effectiveShowOld
        ? priceBoxY + (isFeed45 ? 128 : 144)
        : priceBoxY + (isFeed45 ? 112 : 124);

      if (effectiveShowOld) {
        const oldLabel = `De R$ ${formatBRL(pricing.originalPrice)}`;
        ctx.fillStyle = theme.priceHighlightText;
        ctx.globalAlpha = 0.78;
        ctx.font = `700 ${isFeed45 ? 28 : 32}px ${fontStack}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const oldY = priceBoxY + (isFeed45 ? 40 : 48);
        ctx.fillText(oldLabel, W / 2, oldY);

        const oldWidth = ctx.measureText(oldLabel).width;
        ctx.strokeStyle = theme.priceHighlightText;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(W / 2 - oldWidth / 2 - 8, oldY);
        ctx.lineTo(W / 2 + oldWidth / 2 + 8, oldY);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.fillStyle = theme.priceHighlightText;
      ctx.textBaseline = 'alphabetic';

      const prefixText = effectiveShowOld ? 'POR R$ ' : 'R$ ';
      ctx.font = `800 ${isFeed45 ? 40 : 44}px ${fontStack}`;
      const prefixW = ctx.measureText(prefixText).width;

      const mainFontSize = isFeed45
        ? reais.length >= 4 ? 92 : 108
        : reais.length >= 4 ? 106 : 124;
      ctx.font = `900 ${mainFontSize}px ${fontStack}`;
      const reaisW = ctx.measureText(reais).width;

      const centsText = `,${centavos}`;
      ctx.font = `900 ${isFeed45 ? 50 : 58}px ${fontStack}`;
      const centsW = ctx.measureText(centsText).width;

      const totalW = prefixW + reaisW + centsW;
      let cursorX = W / 2 - totalW / 2;

      ctx.textAlign = 'left';
      ctx.font = `800 ${isFeed45 ? 40 : 44}px ${fontStack}`;
      ctx.fillText(prefixText, cursorX, priceCenterY - 12);
      cursorX += prefixW;

      ctx.font = `900 ${mainFontSize}px ${fontStack}`;
      ctx.fillText(reais, cursorX, priceCenterY + 18);
      cursorX += reaisW;

      ctx.font = `900 ${isFeed45 ? 50 : 58}px ${fontStack}`;
      ctx.fillText(centsText, cursorX, priceCenterY - 26);
      ctx.restore();
    } else {
      // === MODO COMBO / MINI-ENCARTE (2 OU 3 PRODUTOS EM CARDS VERTICAIS) ===
      const count = selectedProducts.length;
      const listStartY = classicCardTop;
      const listAvailableH = classicCardH;
      const gap = count === 2 ? (isFeed45 ? 26 : 38) : isFeed45 ? 20 : 28;
      const itemH =
        count === 2
          ? Math.min(440, Math.floor((listAvailableH - gap) / 2))
          : Math.floor((listAvailableH - gap * (count - 1)) / count);
      const totalStackH = itemH * count + gap * (count - 1);
      const startY = listStartY + Math.floor((listAvailableH - totalStackH) / 2);
      const cardX = 72;
      const cardW = W - 144;

      selectedProducts.forEach((product, idx) => {
        const productImg = productImgs[idx];
        const pricing = resolveProductPricing(product, promotions);
        const y = startY + idx * (itemH + gap);

        ctx.save();
        ctx.shadowColor = theme.isLightTheme
          ? 'rgba(131, 24, 67, 0.1)'
          : 'rgba(0, 0, 0, 0.28)';
        ctx.shadowBlur = 30;
        ctx.shadowOffsetY = 12;
        drawRoundedRect(ctx, cardX, y, cardW, itemH, 36);
        ctx.fillStyle = theme.cardBg;
        ctx.fill();
        ctx.restore();

        ctx.save();
        drawRoundedRect(ctx, cardX, y, cardW, itemH, 36);
        ctx.lineWidth = 3;
        ctx.strokeStyle = theme.cardBorder;
        ctx.stroke();
        ctx.restore();

        const thumbSize = itemH - 52;
        const thumbX = cardX + 26;
        const thumbY = y + 26;

        ctx.save();
        drawRoundedRect(ctx, thumbX, thumbY, thumbSize, thumbSize, 26);
        ctx.fillStyle = '#F8FAFC';
        ctx.fill();
        ctx.clip();
        if (productImg) {
          drawImageContained(ctx, productImg, thumbX, thumbY, thumbSize, thumbSize, 14);
        } else {
          drawFallbackProductArt(ctx, thumbX, thumbY, thumbSize, thumbSize, theme.accentBg);
        }
        ctx.restore();

        if (showOldPrice && pricing.hasDiscount && pricing.discountPercent >= 1) {
          const tagW = 132;
          const tagH = 44;
          ctx.save();
          drawRoundedRect(ctx, thumbX + 10, thumbY + 10, tagW, tagH, 14);
          ctx.fillStyle = theme.discountBadgeBg;
          ctx.fill();
          ctx.fillStyle = theme.discountBadgeText;
          ctx.font = `900 22px ${fontStack}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`-${pricing.discountPercent}%`, thumbX + 10 + tagW / 2, thumbY + 10 + tagH / 2 + 1);
          ctx.restore();
        }

        const infoX = thumbX + thumbSize + 32;
        const infoW = cardX + cardW - infoX - 32;

        ctx.save();
        ctx.fillStyle = theme.cardText;
        const nameFontSize = count === 2 ? 36 : 31;
        ctx.font = `800 ${nameFontSize}px ${fontStack}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const lines = wrapTextLines(ctx, product.name, infoW, 2);
        lines.forEach((line, lIdx) => {
          ctx.fillText(line, infoX, y + 30 + lIdx * (nameFontSize + 8));
        });

        const subtitle = product.manufacturer || product.presentation || '';
        if (subtitle) {
          ctx.fillStyle = theme.cardSubtext;
          ctx.font = `600 22px ${fontStack}`;
          const sub = wrapTextLines(ctx, subtitle, infoW, 1)[0] || '';
          ctx.fillText(sub, infoX, y + 30 + lines.length * (nameFontSize + 8) + 6);
        }

        const pillH = count === 2 ? 90 : 76;
        const pillY = y + itemH - pillH - 22;

        if (showOldPrice && pricing.hasDiscount) {
          const oldStr = `De R$ ${formatBRL(pricing.originalPrice)}`;
          ctx.fillStyle = theme.priceOldColor;
          ctx.font = `700 24px ${fontStack}`;
          ctx.textBaseline = 'bottom';
          const oldY = pillY - 8;
          ctx.fillText(oldStr, infoX + 6, oldY);
          const oldW = ctx.measureText(oldStr).width;
          ctx.strokeStyle = theme.priceOldColor;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(infoX + 4, oldY - 12);
          ctx.lineTo(infoX + 8 + oldW, oldY - 12);
          ctx.stroke();
        }

        const { reais, centavos } = splitBRL(pricing.finalPrice);
        drawRoundedRect(ctx, infoX, pillY, Math.min(infoW, 380), pillH, 22);
        ctx.fillStyle = theme.priceHighlightBg;
        ctx.fill();

        ctx.fillStyle = theme.priceHighlightText;
        ctx.textBaseline = 'alphabetic';
        const baseY = pillY + pillH - (count === 2 ? 20 : 16);
        let px = infoX + 26;

        ctx.font = `800 30px ${fontStack}`;
        ctx.fillText('R$ ', px, baseY - 6);
        px += ctx.measureText('R$ ').width;

        const rSize = count === 2 ? 60 : 52;
        ctx.font = `900 ${rSize}px ${fontStack}`;
        ctx.fillText(reais, px, baseY);
        px += ctx.measureText(reais).width;

        ctx.font = `900 32px ${fontStack}`;
        ctx.fillText(`,${centavos}`, px, baseY - 18);
        ctx.restore();
      });
    }

    // === 4. RODAPÉ CURTO + ÁREA LIMPA RESERVADA PARA FIGURINHA DE LINK DO INSTAGRAM ===
    const footerBoxX = 76;
    const footerBoxY = isFeed45 ? 1164 : 1484;
    const footerBoxW = W - 152;
    const footerBoxH = showWhatsappInFooter && formattedPhone ? (isFeed45 ? 142 : 156) : 124;

    ctx.save();
    drawRoundedRect(ctx, footerBoxX, footerBoxY, footerBoxW, footerBoxH, 30);
    ctx.fillStyle = theme.footerBg;
    ctx.fill();

    ctx.fillStyle = theme.footerText;
    ctx.font = `700 ${isFeed45 ? 27 : 30}px ${fontStack}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cleanFooter = footerText.trim() || 'Peça agora pelo WhatsApp ou clique no link';
    const footerLines = wrapTextLines(ctx, cleanFooter, footerBoxW - 64, 2);

    if (showWhatsappInFooter && formattedPhone) {
      if (footerLines.length === 1) {
        ctx.fillText(footerLines[0], W / 2, footerBoxY + (isFeed45 ? 42 : 48));
      } else {
        ctx.fillText(footerLines[0], W / 2, footerBoxY + 34);
        ctx.fillText(footerLines[1], W / 2, footerBoxY + 68);
      }
      ctx.fillStyle = theme.footerSubtext;
      ctx.font = `800 ${isFeed45 ? 29 : 32}px ${fontStack}`;
      ctx.fillText(`WhatsApp: ${formattedPhone}`, W / 2, footerBoxY + footerBoxH - 34);
    } else {
      const startFY = footerLines.length === 1 ? footerBoxY + footerBoxH / 2 : footerBoxY + 42;
      footerLines.forEach((line, i) => {
        ctx.fillText(line, W / 2, startFY + i * 38);
      });
    }
    ctx.restore();

    // Evita variável não usada em alguns targets TS
    void yPos;

    // Área inferior em 9:16 (y = 1668 até 1920 = 252px livres) intencionalmente limpa para o sticker de Link do Instagram
    setIsRendering(false);
  }, [
    styleId,
    aspectRatio,
    canvasDims,
    greetingText,
    ribbonText,
    effectiveBackdrop,
    backdropOverride,
    showOldPrice,
    customProductTitle,
    customProductSubtitle,
    autoFormattedPrimary.title,
    tenantBrand,
    tenantFooterInfo,
    themeId,
    tenant,
    selectedProducts,
    promotions,
    headline,
    footerText,
    showDeliverySeal,
    showWhatsappInFooter,
    mode,
  ]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      renderStoryCanvas();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [renderStoryCanvas]);

  const exportCanvasToBlob = async (): Promise<Blob | null> => {
    await ensureMarketingFontsLoaded();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      try {
        await document.fonts.ready;
      } catch {
        // segue com fallback
      }
    }
    await renderStoryCanvas();
    const canvas = canvasRef.current;
    if (!canvas) return null;

    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), 'image/png', 1.0);
      } catch (err) {
        console.error('[StoryGenerator] Erro ao exportar canvas:', err);
        resolve(null);
      }
    });
  };

  const buildFileName = (): string => {
    const storeSlug = (tenant?.slug || tenant?.name || 'farmacia')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const ratioTag = aspectRatio === '4:5' ? 'feed-4x5' : 'story-9x16';

    if (selectedProducts.length === 1) {
      return `${ratioTag}-${buildProductSlug(selectedProducts[0])}.png`;
    }
    return `${ratioTag}-combo-${storeSlug || 'ofertas'}.png`;
  };

  const handleDownloadPng = async () => {
    if (selectedProducts.length === 0) {
      toast.error('Selecione pelo menos 1 produto para gerar o Story.');
      return;
    }
    setIsExporting(true);
    try {
      const blob = await exportCanvasToBlob();
      if (!blob) {
        toast.error('Não foi possível gerar o arquivo PNG. Tente novamente.');
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildFileName();
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);

      toast.success(`Arte ${canvasDims.width}×${canvasDims.height} baixada com sucesso!`, {
        description:
          aspectRatio === '9:16'
            ? 'Pronto para publicar no Instagram Stories ou Status do WhatsApp.'
            : 'Pronto para publicar no Feed ou enviar em grupos de WhatsApp.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(offerShareUrl);
      setCopiedState('link');
      toast.success('Link copiado!', {
        description: 'URL limpa pronta para colar na figurinha de Link do Instagram Stories.',
      });
      window.setTimeout(() => setCopiedState('idle'), 2400);
    } catch {
      toast.error('Não foi possível copiar o link automaticamente.');
    }
  };

  const handleCopyCaption = async () => {
    const cleanCaption = captionText.trim().slice(0, MAX_CAPTION_LENGTH);
    if (!cleanCaption) {
      toast.error('A legenda está vazia.');
      return;
    }
    try {
      await navigator.clipboard.writeText(cleanCaption);
      setCopiedState('caption');
      toast.success('Legenda copiada!', {
        description: 'Texto curto (sem link) pronto para colar no Story ou Status do WhatsApp.',
      });
      window.setTimeout(() => setCopiedState('idle'), 2400);
    } catch {
      toast.error('Não foi possível copiar a legenda automaticamente.');
    }
  };

  const handleNativeShare = async () => {
    if (selectedProducts.length === 0) {
      toast.error('Selecione pelo menos 1 produto antes de compartilhar.');
      return;
    }
    setIsSharing(true);
    try {
      const blob = await exportCanvasToBlob();
      if (!blob) {
        toast.error('Falha ao preparar a imagem para compartilhamento.');
        return;
      }

      const file = new File([blob], buildFileName(), { type: 'image/png' });
      const shortCaption = captionText.trim().slice(0, MAX_CAPTION_LENGTH);
      const nav = navigator as Navigator & {
        canShare?: (data?: ShareData) => boolean;
      };

      if (nav.canShare && nav.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: headline.trim() || tenant?.name || 'Oferta',
          text: shortCaption,
          url: offerShareUrl,
        });
      } else {
        await navigator.share({
          title: headline.trim() || tenant?.name || 'Oferta',
          text: shortCaption,
          url: offerShareUrl,
        });
        toast.info('Seu navegador compartilhou a legenda e o link.', {
          description: 'Use "Baixar Story" para salvar a imagem na galeria.',
        });
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        toast.error('Não foi possível abrir o compartilhamento neste dispositivo.');
      }
    } finally {
      setIsSharing(false);
    }
  };

  const handleResetTexts = () => {
    setGreetingText('Bom dia!');
    setRibbonText('PROMOÇÃO');
    setBackdropOverride('auto');
    setShowOldPrice(true);
    setCustomProductTitle(autoFormattedPrimary.title);
    setCustomProductSubtitle(autoFormattedPrimary.subtitle);
    setHeadline('OFERTA DO DIA');
    setFooterText('Peça agora pelo WhatsApp ou clique no link');
    setShowDeliverySeal(true);
    setShowWhatsappInFooter(Boolean(tenant?.whatsapp || tenant?.telefone_contato || tenant?.phone));
    setCaptionText(autoShortCaption);
  };

  const exportCanvasToJpegDataUrl = async (): Promise<string | null> => {
    await ensureMarketingFontsLoaded();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      try {
        await document.fonts.ready;
      } catch {
        // segue com fallback
      }
    }
    await renderStoryCanvas();
    const canvas = canvasRef.current;
    if (!canvas) return null;
    try {
      return canvas.toDataURL('image/jpeg', 0.9);
    } catch (err) {
      console.error('[StoryGenerator] Erro ao exportar dataURL:', err);
      return null;
    }
  };

  const buildWhatsAppStatusCaption = (): string => {
    const base = captionText.trim() || autoShortCaption;
    if (includeLinkInStatus && offerShareUrl) {
      return `${base}\n\n${offerShareUrl}`.slice(0, 700);
    }
    return base.slice(0, 700);
  };

  const handlePublishWhatsAppStatus = async () => {
    if (selectedProducts.length === 0) {
      toast.error('Selecione pelo menos 1 produto para publicar no Status.');
      return;
    }
    if (!tenant?.id) return;

    setIsPublishingStatus(true);
    try {
      const imageDataUrl = await exportCanvasToJpegDataUrl();
      if (!imageDataUrl) {
        toast.error('Não foi possível renderizar a arte do Story. Tente novamente.');
        return;
      }

      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/stories/publish', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: tenant.id,
          productId: selectedProducts[0]?.id || null,
          imageDataUrl,
          caption: buildWhatsAppStatusCaption(),
          source: 'manual',
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Não foi possível publicar no Status do WhatsApp.');
        fetchWhatsAppStatus();
        fetchStoryPosts();
        return;
      }

      toast.success('Story publicado no Status do WhatsApp!', {
        description: data?.instanceName ? `Enviado pela instância ${data.instanceName}.` : undefined,
      });
      fetchWhatsAppStatus();
      fetchStoryPosts();
    } catch (err: any) {
      toast.error(err?.message || 'Erro de comunicação ao publicar no Status do WhatsApp.');
    } finally {
      setIsPublishingStatus(false);
    }
  };

  const handleScheduleWhatsAppStatus = async () => {
    if (selectedProducts.length === 0) {
      toast.error('Selecione pelo menos 1 produto antes de agendar.');
      return;
    }
    if (!scheduleDateTime) {
      toast.error('Escolha uma data e horário para o agendamento.');
      return;
    }
    const parsedDate = new Date(scheduleDateTime);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() < Date.now() - 60 * 1000) {
      toast.error('Selecione uma data e horário futuros para agendar o Status.');
      return;
    }
    if (!tenant?.id) return;

    setIsSchedulingStatus(true);
    try {
      const imageDataUrl = await exportCanvasToJpegDataUrl();
      if (!imageDataUrl) {
        toast.error('Falha ao preparar a imagem do Story para agendamento.');
        return;
      }

      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/stories/schedule', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: tenant.id,
          productId: selectedProducts[0]?.id || null,
          imageDataUrl,
          caption: buildWhatsAppStatusCaption(),
          scheduledFor: parsedDate.toISOString(),
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Não foi possível agendar o Status.');
        return;
      }

      toast.success('Status agendado com sucesso!', {
        description: `Será publicado automaticamente em ${formatStoryDateTimeBR(parsedDate.toISOString())}.`,
      });
      setShowScheduleBox(false);
      setScheduleDateTime(getDefaultNextScheduleLocal());
      fetchStoryPosts();
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao agendar publicação.');
    } finally {
      setIsSchedulingStatus(false);
    }
  };

  const handleInstagramStoryShortcut = async () => {
    if (selectedProducts.length === 0) {
      toast.error('Selecione pelo menos 1 produto para gerar o Story.');
      return;
    }

    setIsRunningInstagramShortcut(true);
    try {
      // 1. Copia automaticamente o link limpo para colar na figurinha de Link do Instagram Stories
      try {
        await navigator.clipboard.writeText(offerShareUrl);
      } catch {
        // segue normalmente mesmo se clipboard exigir interação extra
      }

      const blob = await exportCanvasToBlob();
      if (!blob) {
        toast.error('Não foi possível gerar a imagem PNG para o Instagram.');
        return;
      }

      const file = new File([blob], buildFileName(), { type: 'image/png' });
      const nav = navigator as Navigator & { canShare?: (data?: ShareData) => boolean };
      let sharedNatively = false;

      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && nav.canShare?.({ files: [file] })) {
        try {
          await navigator.share({
            files: [file],
            title: headline.trim() || tenant?.name || 'Oferta',
            text: captionText.trim().slice(0, MAX_CAPTION_LENGTH),
          });
          sharedNatively = true;
          toast.success('Link copiado! Escolha "Instagram Stories" e cole na figurinha de Link.');
        } catch (shareErr: any) {
          if (shareErr?.name === 'AbortError') {
            return;
          }
        }
      }

      if (!sharedNatively) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = buildFileName();
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);

        setInstagramReadyBanner(true);
        toast.success(`Arte ${canvasDims.width}×${canvasDims.height} baixada e link copiado!`, {
          description: 'Abra o Instagram Stories ou Feed, escolha a arte na galeria e cole o link na figurinha.',
        });
      }

      // Registra no histórico de forma silenciosa
      if (tenant?.id) {
        buildAuthHeaders()
          .then((headers) =>
            fetch('/api/v1/stories/log-instagram', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                storeId: tenant.id,
                productId: selectedProducts[0]?.id || null,
                imageUrl: isUsableImageUrl(selectedProducts[0]?.image) && selectedProducts[0]?.image?.startsWith('https://')
                  ? selectedProducts[0].image
                  : null,
                caption: captionText.trim().slice(0, MAX_CAPTION_LENGTH),
              }),
            })
          )
          .then(() => fetchStoryPosts())
          .catch(() => {});
      }
    } finally {
      setIsRunningInstagramShortcut(false);
    }
  };

  const handleSaveAutomationSettings = async () => {
    if (!tenant?.id) return;
    if (automationSettings.post_times.length === 0) {
      toast.error('Adicione pelo menos 1 horário de publicação.');
      return;
    }
    if (automationSettings.days_of_week.length === 0) {
      toast.error('Selecione pelo menos 1 dia da semana.');
      return;
    }

    setAutomationSaving(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/stories/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          storeId: tenant.id,
          enabled: automationSettings.enabled,
          post_times: automationSettings.post_times,
          days_of_week: automationSettings.days_of_week,
          max_posts_per_day: automationSettings.max_posts_per_day,
          caption_template: automationSettings.caption_template,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Não foi possível salvar as configurações de automação.');
        return;
      }
      if (data.settings) {
        setAutomationSettings((prev) => ({ ...prev, ...data.settings }));
      }
      toast.success(
        automationSettings.enabled
          ? 'Automação de Status ativada e salva!'
          : 'Configurações de automação salvas!'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao salvar automação.');
    } finally {
      setAutomationSaving(false);
    }
  };

  const handleRunAutomationNow = async () => {
    if (!tenant?.id) return;
    setAutomationRunningNow(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/stories/automation/run-now', {
        method: 'POST',
        headers,
        body: JSON.stringify({ storeId: tenant.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Não foi possível disparar a oferta automática.');
        fetchWhatsAppStatus();
        fetchStoryPosts();
        return;
      }
      toast.success('Oferta automática publicada no Status do WhatsApp!');
      fetchStoryPosts();
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao disparar oferta automática.');
    } finally {
      setAutomationRunningNow(false);
    }
  };

  const handleRetryPost = async (postId: string) => {
    if (!tenant?.id) return;
    setRetryingPostId(postId);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(`/api/v1/stories/posts/${encodeURIComponent(postId)}/retry`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ storeId: tenant.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Falha ao publicar este Status.');
        fetchWhatsAppStatus();
        fetchStoryPosts();
        return;
      }
      toast.success('Status publicado no WhatsApp com sucesso!');
      fetchStoryPosts();
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao reenviar publicação.');
    } finally {
      setRetryingPostId(null);
    }
  };

  const handleDeletePost = async (postId: string) => {
    if (!tenant?.id) return;
    setDeletingPostId(postId);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(
        `/api/v1/stories/posts/${encodeURIComponent(postId)}?storeId=${encodeURIComponent(tenant.id)}`,
        { method: 'DELETE', headers }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(data?.error || 'Não foi possível remover a publicação.');
        return;
      }
      setStoryPosts((prev) => prev.filter((p) => p.id !== postId));
      toast.success('Publicação removida.');
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao excluir publicação.');
    } finally {
      setDeletingPostId(null);
    }
  };

  const handleAddPostTime = () => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(newPostTime)) {
      toast.error('Informe um horário válido no formato HH:MM.');
      return;
    }
    setAutomationSettings((prev) => {
      if (prev.post_times.includes(newPostTime)) return prev;
      if (prev.post_times.length >= 10) {
        toast.info('Máximo de 10 horários por dia.');
        return prev;
      }
      return { ...prev, post_times: [...prev.post_times, newPostTime].sort() };
    });
  };

  const handleRemovePostTime = (timeToRemove: string) => {
    setAutomationSettings((prev) => ({
      ...prev,
      post_times: prev.post_times.filter((t) => t !== timeToRemove),
    }));
  };

  const handleToggleWeekday = (dayVal: number) => {
    setAutomationSettings((prev) => {
      const exists = prev.days_of_week.includes(dayVal);
      const next = exists
        ? prev.days_of_week.filter((d) => d !== dayVal)
        : [...prev.days_of_week, dayVal].sort((a, b) => a - b);
      return { ...prev, days_of_week: next };
    });
  };

  const sampleAutomationCaption = useMemo(() => {
    const sampleProd = selectedProducts[0] || availableProducts[0];
    const pricing = sampleProd ? resolveProductPricing(sampleProd, promotions) : null;
    const sampleUrl = sampleProd
      ? appendOriginParam(
          `${getStoreUrl(tenant).replace(/\/+$/, '')}/produto/${encodeURIComponent(buildProductSlug(sampleProd))}`,
          'story'
        )
      : offerShareUrl;
    return (automationSettings.caption_template || DEFAULT_AUTOMATION_CAPTION)
      .replace(/\{loja\}/gi, tenant?.name || 'Minha Farmácia')
      .replace(/\{produto\}/gi, sampleProd?.name || 'Protetor Solar FPS 60')
      .replace(/\{nome\}/gi, sampleProd?.name || 'Protetor Solar FPS 60')
      .replace(/\{preco\}/gi, formatBRL(pricing?.finalPrice || 49.9))
      .replace(/\{preco_antigo\}/gi, formatBRL(pricing?.originalPrice || 64.9))
      .replace(/\{desconto\}/gi, pricing?.hasDiscount ? `${pricing.discountPercent}% OFF` : '20% OFF')
      .replace(/\{link\}/gi, sampleUrl);
  }, [automationSettings.caption_template, selectedProducts, availableProducts, promotions, tenant, offerShareUrl]);

  const filteredStoryPosts = useMemo(() => {
    if (historyFilter === 'all') return storyPosts;
    return storyPosts.filter((p) => p.status === historyFilter);
  }, [storyPosts, historyFilter]);

  const scheduledCount = useMemo(
    () => storyPosts.filter((p) => p.status === 'scheduled').length,
    [storyPosts]
  );

  const isMobileDevice =
    typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  return (
    <div className="space-y-6 pb-12 animate-in fade-in duration-300">
      {/* Cabeçalho do Módulo */}
      <div className="flex flex-col gap-4 border-b border-gray-200 pb-5">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-gray-500">
              Divulgação · Status do WhatsApp (Evolution API) e Instagram · 1080×1920 (9:16) e 1080×1350 (4:5)
            </p>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-gray-900 mt-1">
              Gerador de Stories &amp; Status Automático
            </h1>
            <p className="text-sm text-gray-600 mt-1 max-w-2xl">
              Crie artes em 9:16 (Stories/Status) ou 4:5 (Feed) com seu estoque, publique direto no Status do WhatsApp, agende ofertas automáticas e compartilhe no Instagram.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-auto">
            {/* Indicador de Conexão do WhatsApp para Status */}
            <div
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold ${
                whatsappStatus.loading
                  ? 'bg-gray-50 border-gray-200 text-gray-600'
                  : whatsappStatus.connected
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
              title={whatsappStatus.message}
            >
              {whatsappStatus.loading ? (
                <Loader2 size={14} className="animate-spin shrink-0" />
              ) : whatsappStatus.connected ? (
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle size={14} className="text-amber-600 shrink-0" />
              )}
              <span className="whitespace-nowrap">
                {whatsappStatus.loading
                  ? 'Verificando WhatsApp...'
                  : whatsappStatus.connected
                  ? `WhatsApp conectado${whatsappStatus.instanceName ? ` (${whatsappStatus.instanceName})` : ''}`
                  : 'WhatsApp desconectado'}
              </span>
              <button
                type="button"
                onClick={fetchWhatsAppStatus}
                disabled={whatsappStatus.loading}
                title="Atualizar status da conexão"
                className="p-0.5 rounded hover:bg-black/5 transition-colors"
              >
                <RefreshCw size={12} className={whatsappStatus.loading ? 'animate-spin' : ''} />
              </button>
            </div>

            {activeTab === 'studio' && (
              <button
                type="button"
                onClick={handleResetTexts}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-bold text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 hover:text-gray-900 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw size={14} />
                Restaurar Textos
              </button>
            )}
          </div>
        </div>

        {/* Sub-navegação: Criar & Publicar | Automação de Status | Histórico & Agendados */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 bg-gray-100 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('studio')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                activeTab === 'studio'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Smartphone size={14} />
              Criar &amp; Publicar
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('automation')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                activeTab === 'automation'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Sliders size={14} />
              Status Automático
              <span
                className={`w-2 h-2 rounded-full ${
                  automationSettings.enabled ? 'bg-emerald-500' : 'bg-gray-300'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('history');
                fetchStoryPosts();
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                activeTab === 'history'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <History size={14} />
              Histórico &amp; Agendados
              {scheduledCount > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-black rounded-md bg-emerald-100 text-emerald-800 tabular-nums">
                  {scheduledCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* ABA 1: CRIAR & PUBLICAR (Studio 9:16 existente + WhatsApp Status + Instagram Stories) */}
      {activeTab === 'studio' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* COLUNA ESQUERDA: Controles de Criação */}
        <div className="lg:col-span-7 space-y-6">
          {/* 1. Modo da Arte + Seleção de Produtos */}
          <section className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-gray-900">1. Modo e Produtos da Oferta</h2>
                <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                  {availableProducts.length} produtos disponíveis no estoque
                  {selectedProducts.length > 0 && ` · ${selectedProducts.length} selecionado(s)`}
                </p>
              </div>

              {/* Segmented Control */}
              <div className="inline-flex p-1 bg-gray-100 rounded-xl shrink-0 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => handleModeChange('single')}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    mode === 'single'
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <Smartphone size={14} />
                  Destaque Único (1)
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('combo')}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    mode === 'combo'
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <Layers size={14} />
                  Combo / Encarte (até 3)
                </button>
              </div>
            </div>

            {/* Itens Atualmente Selecionados */}
            {selectedProducts.length > 0 && (
              <div className="border-t border-gray-100 pt-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-gray-500">
                  <span>
                    {mode === 'single' ? 'Produto em destaque' : `Itens no Combo (${selectedProducts.length}/3)`}
                  </span>
                  {selectedProducts.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="text-red-600 hover:text-red-700 font-bold"
                    >
                      Limpar seleção
                    </button>
                  )}
                </div>

                <div className="divide-y divide-gray-100 border border-gray-200 rounded-xl overflow-hidden bg-gray-50/60">
                  {selectedProducts.map((prod, idx) => {
                    const pricing = resolveProductPricing(prod, promotions);
                    return (
                      <div
                        key={prod.id}
                        className="flex items-center gap-3 px-3.5 py-2.5 bg-white"
                      >
                        <div className="w-10 h-10 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center overflow-hidden shrink-0">
                          {isUsableImageUrl(prod.image) ? (
                            <img
                              src={prod.image}
                              alt={prod.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain p-0.5"
                            />
                          ) : (
                            <ImageIcon size={16} className="text-gray-300" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-gray-900 truncate">{prod.name}</p>
                          <p className="text-xs text-gray-500 tabular-nums mt-0.5">
                            <span className="font-bold text-emerald-700">
                              R$ {formatBRL(pricing.finalPrice)}
                            </span>
                            {pricing.hasDiscount && (
                              <>
                                <span className="mx-1.5 text-gray-300">·</span>
                                <span className="line-through text-gray-400">
                                  R$ {formatBRL(pricing.originalPrice)}
                                </span>
                                <span className="mx-1.5 text-gray-300">·</span>
                                <span className="font-semibold text-red-600">
                                  -{pricing.discountPercent}%
                                </span>
                              </>
                            )}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {mode === 'combo' && selectedProducts.length > 1 && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleMoveSelected(idx, -1)}
                                disabled={idx === 0}
                                title="Mover para cima"
                                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleMoveSelected(idx, 1)}
                                disabled={idx === selectedProducts.length - 1}
                                title="Mover para baixo"
                                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                              >
                                <ArrowDown size={14} />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveSelected(prod.id)}
                            title="Remover"
                            className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Busca e Filtros no Estoque */}
            <div className="space-y-3 border-t border-gray-100 pt-4">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search
                    size={16}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
                  />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Buscar produto por nome, código, EAN ou marca..."
                    className="w-full pl-10 pr-4 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none transition-colors"
                  />
                </div>

                <div className="inline-flex p-1 bg-gray-100 rounded-xl shrink-0">
                  {[
                    { id: 'all', label: 'Todos' },
                    { id: 'promo', label: 'Promoções' },
                    { id: 'with_photo', label: 'Com Foto' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCatalogFilter(f.id as any)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                        catalogFilter === f.id
                          ? 'bg-white text-gray-900 shadow-xs'
                          : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Lista Compacta de Produtos */}
              <div className="border border-gray-200 rounded-xl overflow-hidden max-h-[260px] overflow-y-auto divide-y divide-gray-100">
                {filteredProducts.length === 0 ? (
                  <div className="p-8 text-center">
                    <p className="text-sm font-bold text-gray-700">Nenhum produto encontrado</p>
                    <p className="text-xs text-gray-500 mt-1">
                      Tente limpar o filtro ou buscar por outro termo do seu estoque.
                    </p>
                  </div>
                ) : (
                  filteredProducts.map((prod) => {
                    const isSelected = selectedIds.includes(prod.id);
                    const pricing = resolveProductPricing(prod, promotions);

                    return (
                      <button
                        key={prod.id}
                        type="button"
                        onClick={() => handleToggleProduct(prod.id)}
                        className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-emerald-50/70 hover:bg-emerald-50'
                            : 'bg-white hover:bg-gray-50'
                        }`}
                      >
                        <div className="w-10 h-10 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center overflow-hidden shrink-0">
                          {isUsableImageUrl(prod.image) ? (
                            <img
                              src={prod.image}
                              alt={prod.name}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              className="w-full h-full object-contain p-0.5"
                            />
                          ) : (
                            <ImageIcon size={16} className="text-gray-300" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-gray-900 truncate">{prod.name}</p>
                          <p className="text-[11px] text-gray-500 truncate mt-0.5 tabular-nums">
                            {prod.internalCode ? `Cód. ${prod.internalCode}` : prod.category || 'Produto'}
                            {' · '}
                            Estoque: {prod.stock}
                            {prod.manufacturer ? ` · ${prod.manufacturer}` : ''}
                          </p>
                        </div>

                        <div className="text-right shrink-0 tabular-nums">
                          {pricing.hasDiscount && (
                            <p className="text-[11px] text-gray-400 line-through">
                              R$ {formatBRL(pricing.originalPrice)}
                            </p>
                          )}
                          <p className="text-xs font-black text-gray-900">
                            R$ {formatBRL(pricing.finalPrice)}
                          </p>
                        </div>

                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                            isSelected
                              ? 'bg-emerald-600 text-white'
                              : 'bg-gray-100 text-gray-500'
                          }`}
                        >
                          {isSelected ? <Check size={14} /> : <Plus size={14} />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </section>

          {/* 2. Estilo da Arte & Formato (Salvo automaticamente por filial) */}
          <section className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                  <Palette size={16} className="text-gray-700" />
                  2. Estilo da Arte e Formato
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Adaptado automaticamente às cores de {tenant?.name || 'sua farmácia'} e salvo para esta unidade.
                </p>
              </div>

              {/* Alternância rápida de formato 9:16 vs 4:5 */}
              <div className="inline-flex p-1 bg-gray-100 rounded-xl shrink-0 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setAspectRatio('9:16')}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    aspectRatio === '9:16'
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <RectangleVertical size={13} />
                  9:16 Status / Stories
                </button>
                <button
                  type="button"
                  onClick={() => setAspectRatio('4:5')}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    aspectRatio === '4:5'
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <Square size={13} />
                  4:5 Feed / WhatsApp
                </button>
              </div>
            </div>

            {/* Cards do Seletor de Estilo */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {MARKETING_STYLE_LIST.map((st) => {
                const active = styleId === st.id;
                const swatches = st.getPreviewSwatches(tenantBrand);
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => handleSelectStyle(st.id)}
                    className={`flex items-center justify-between gap-3 p-3.5 rounded-xl border text-left transition-all ${
                      active
                        ? 'border-gray-900 bg-gray-50 ring-1 ring-gray-900'
                        : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-bold text-gray-900 truncate">{st.name}</p>
                        {st.badge && (
                          <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded-md shrink-0">
                            {st.badge}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-500 truncate mt-0.5">{st.subtitle}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="w-4 h-4 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Paleta Clássica (visível somente quando o estilo "Clássico FarmaFlow" estiver ativo) */}
            {activeStyleMeta.supportsClassicSubthemes && (
              <div className="border-t border-gray-100 pt-4 space-y-2.5">
                <span className="block text-xs font-bold text-gray-700">
                  Paleta do Clássico FarmaFlow
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  {(Object.values(STORY_THEMES) as StoryThemeConfig[]).map((t) => {
                    const active = themeId === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setThemeId(t.id)}
                        className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? 'border-gray-900 bg-gray-50 ring-1 ring-gray-900'
                            : 'border-gray-200 bg-white hover:border-gray-300'
                        }`}
                      >
                        <span className="text-xs font-bold text-gray-900 truncate">{t.name}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          {t.swatches.map((hex, i) => (
                            <span
                              key={i}
                              className="w-3.5 h-3.5 rounded-full border border-black/15"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Fundo Contextual por Categoria (Custo Zero, Instantâneo) */}
            {activeStyleMeta.supportsCategoryBackdrop && (
              <div className="border-t border-gray-100 pt-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                    <Sparkles size={13} className="text-gray-500" />
                    Fundo Contextual por Categoria
                  </span>
                  {backdropOverride === 'auto' && (
                    <span className="text-[11px] font-medium text-gray-500">
                      Detectado:{' '}
                      {CATEGORY_BACKDROP_OPTIONS.find((b) => b.id === autoDetectedBackdrop)?.shortLabel || 'Geral'}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CATEGORY_BACKDROP_OPTIONS.map((opt) => {
                    const active = backdropOverride === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setBackdropOverride(opt.id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-gray-900 text-white border-gray-900'
                            : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                          style={{
                            background: `linear-gradient(135deg, ${opt.swatches[0]} 0%, ${opt.swatches[1]} 100%)`,
                          }}
                        />
                        {opt.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* 3. Textos, Chamada e Edição Rápida do Produto */}
          <section className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div>
              <h2 className="text-base font-bold text-gray-900">3. Textos, Chamada e Produto</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Nome do ERP limpo automaticamente. Logo, horário, WhatsApp e endereço de {tenant?.name || 'sua farmácia'} entram sozinhos.
              </p>
            </div>

            {/* Chamada do Topo (Saudação + Faixa Principal para Varejo Popular e Oferta Relâmpago) */}
            {activeStyleMeta.supportsGreeting && (
              <div className="space-y-3 pb-4 border-b border-gray-100">
                <div className="space-y-2">
                  <span className="block text-xs font-bold text-gray-700">
                    Saudação do Topo (1 clique)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {MARKETING_GREETING_PRESETS.map((g) => {
                      const active = greetingText === g.value;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => setGreetingText(g.value)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-gray-900 text-white border-gray-900'
                              : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                          }`}
                        >
                          {g.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {activeStyleMeta.supportsRibbonText && (
                  <div className="space-y-2">
                    <label
                      htmlFor="story-ribbon-input"
                      className="block text-xs font-bold text-gray-700"
                    >
                      Texto da Faixa Principal
                    </label>
                    <input
                      id="story-ribbon-input"
                      type="text"
                      maxLength={24}
                      value={ribbonText}
                      onChange={(e) => setRibbonText(e.target.value)}
                      placeholder="Ex: PROMOÇÃO"
                      className="w-full px-3.5 py-2 text-sm font-bold text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {MARKETING_RIBBON_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRibbonText(preset)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors whitespace-nowrap ${
                            ribbonText.toUpperCase() === preset
                              ? 'bg-gray-900 text-white border-gray-900'
                              : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Edição Rápida do Título e Subtítulo / Dosagem do Produto */}
            {primaryProduct && (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pb-4 border-b border-gray-100">
                <div className="sm:col-span-8 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="story-product-title-input"
                      className="block text-xs font-bold text-gray-700"
                    >
                      Título do Produto na Arte
                    </label>
                    {customProductTitle !== autoFormattedPrimary.title && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomProductTitle(autoFormattedPrimary.title);
                          setCustomProductSubtitle(autoFormattedPrimary.subtitle);
                        }}
                        className="text-[11px] font-bold text-gray-500 hover:text-gray-900"
                      >
                        Restaurar limpo
                      </button>
                    )}
                  </div>
                  <input
                    id="story-product-title-input"
                    type="text"
                    maxLength={72}
                    value={customProductTitle}
                    onChange={(e) => setCustomProductTitle(e.target.value)}
                    placeholder="Nome limpo do produto..."
                    className="w-full px-3.5 py-2 text-sm font-semibold text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-4 space-y-1.5">
                  <label
                    htmlFor="story-product-sub-input"
                    className="block text-xs font-bold text-gray-700"
                  >
                    Subtítulo / Dosagem
                  </label>
                  <input
                    id="story-product-sub-input"
                    type="text"
                    maxLength={32}
                    value={customProductSubtitle}
                    onChange={(e) => setCustomProductSubtitle(e.target.value)}
                    placeholder="Ex: 750 mg · 12 rolos"
                    className="w-full px-3.5 py-2 text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* Título do Topo (usado no Clássico FarmaFlow e Clean / Perfumaria) */}
            {!activeStyleMeta.supportsGreeting && (
              <div className="space-y-2.5">
                <label
                  htmlFor="story-headline-input"
                  className="block text-xs font-bold text-gray-700"
                >
                  Título do Topo
                </label>
                <input
                  id="story-headline-input"
                  type="text"
                  maxLength={32}
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder="Ex: OFERTA DO DIA"
                  className="w-full px-4 py-2.5 text-sm font-bold text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {TITLE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setHeadline(preset)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors whitespace-nowrap ${
                        headline.toUpperCase() === preset
                          ? 'bg-gray-900 text-white border-gray-900'
                          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:text-gray-900'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {styleId === 'padrao' && (
              <div className="space-y-2">
                <label
                  htmlFor="story-footer-input"
                  className="block text-xs font-bold text-gray-700"
                >
                  Texto Curto de Rodapé
                </label>
                <input
                  id="story-footer-input"
                  type="text"
                  maxLength={78}
                  value={footerText}
                  onChange={(e) => setFooterText(e.target.value)}
                  placeholder="Ex: Peça agora pelo WhatsApp ou clique no link"
                  className="w-full px-4 py-2.5 text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                />
              </div>
            )}

            {/* Toggles rápidos (Preço Riscado De/Por, Entrega Rápida, WhatsApp) */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-1 border-t border-gray-100">
              <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-gray-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showOldPrice}
                  onChange={(e) => setShowOldPrice(e.target.checked)}
                  className="w-4 h-4 rounded border-gray-300 accent-gray-900"
                />
                Exibir preço riscado (&ldquo;De / Por&rdquo;)
              </label>

              {styleId === 'padrao' && (
                <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showDeliverySeal}
                    onChange={(e) => setShowDeliverySeal(e.target.checked)}
                    className="w-4 h-4 rounded border-gray-300 accent-gray-900"
                  />
                  Exibir selo &ldquo;Entrega Rápida&rdquo;
                </label>
              )}

              {(tenant?.whatsapp || tenant?.telefone_contato || tenant?.phone) && (
                <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showWhatsappInFooter}
                    onChange={(e) => setShowWhatsappInFooter(e.target.checked)}
                    className="w-4 h-4 rounded border-gray-300 accent-gray-900"
                  />
                  Exibir WhatsApp ({formatPhoneBR(tenant.whatsapp || tenant.telefone_contato || tenant.phone)})
                </label>
              )}
            </div>
          </section>

          {/* 4. Link Limpo & Legenda Curta (máx. 120 caracteres) */}
          <section className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  4. Link da Oferta e Legenda Curta
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Copie o link limpo para a figurinha de Link do Instagram e a legenda curta separadamente.
                </p>
              </div>
              <a
                href={offerShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-600 hover:text-gray-900 whitespace-nowrap shrink-0"
              >
                Abrir link
                <ExternalLink size={13} />
              </a>
            </div>

            {/* URL Limpa */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-gray-700">
                  {selectedProducts.length === 1
                    ? 'Link Direto do Produto (Figurinha de Link)'
                    : 'Link da Vitrine da Farmácia (Figurinha de Link)'}
                </span>
              </div>
              <div className="flex items-center gap-2 px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl">
                <Tag size={14} className="text-gray-400 shrink-0" />
                <span className="text-xs font-mono text-gray-700 truncate select-all flex-1">
                  {offerShareUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-100 whitespace-nowrap shrink-0 transition-colors"
                >
                  {copiedState === 'link' ? (
                    <>
                      <Check size={13} className="text-emerald-600" />
                      <span className="text-emerald-700">Copiado</span>
                    </>
                  ) : (
                    <>
                      <Link2 size={13} />
                      <span>Copiar Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Legenda Curta Editável (máx. 120 caracteres, sem link) */}
            <div className="space-y-2 border-t border-gray-100 pt-4">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="story-caption-input"
                  className="text-xs font-bold text-gray-700"
                >
                  Legenda Curta da Oferta (sem link)
                </label>
                <div className="flex items-center gap-3">
                  {captionText !== autoShortCaption && (
                    <button
                      type="button"
                      onClick={() => setCaptionText(autoShortCaption)}
                      className="text-[11px] font-bold text-gray-500 hover:text-gray-900 transition-colors"
                    >
                      Restaurar automática
                    </button>
                  )}
                  <span
                    className={`text-xs font-bold tabular-nums ${
                      captionText.length >= MAX_CAPTION_LENGTH
                        ? 'text-red-600'
                        : captionText.length >= 105
                        ? 'text-amber-600'
                        : 'text-gray-500'
                    }`}
                  >
                    {captionText.length}/{MAX_CAPTION_LENGTH} caracteres
                  </span>
                </div>
              </div>

              <textarea
                id="story-caption-input"
                rows={2}
                maxLength={MAX_CAPTION_LENGTH}
                value={captionText}
                onChange={(e) => setCaptionText(e.target.value.slice(0, MAX_CAPTION_LENGTH))}
                placeholder="Digite a legenda curta da oferta (máx. 120 caracteres)..."
                className="w-full px-3.5 py-2.5 text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none resize-none leading-relaxed"
              />

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleCopyCaption}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-100 whitespace-nowrap transition-colors"
                >
                  {copiedState === 'caption' ? (
                    <>
                      <Check size={13} className="text-emerald-600" />
                      <span className="text-emerald-700">Legenda Copiada</span>
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      <span>Copiar Legenda</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* COLUNA DIREITA: Preview Fiel (9:16 ou 4:5) + Ações de Exportação */}
        <div className="lg:col-span-5 lg:sticky lg:top-6 space-y-5">
          <div className="bg-white border border-gray-200 rounded-2xl p-5 flex flex-col items-center">
            <div className="w-full flex items-center justify-between gap-2 mb-4">
              <div className="text-xs text-gray-500 font-medium tabular-nums">
                Preview ao vivo · {canvasDims.width}×{canvasDims.height}px ({aspectRatio})
              </div>
              {aspectRatio === '9:16' && (
                <button
                  type="button"
                  onClick={() => setShowLinkGuide((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 hover:text-gray-900 whitespace-nowrap"
                >
                  {showLinkGuide ? <Eye size={14} /> : <EyeOff size={14} />}
                  {showLinkGuide ? 'Ocultar guia de Link' : 'Mostrar guia de Link'}
                </button>
              )}
            </div>

            {/* Moldura de Preview Dinâmica (9:16 Smartphone ou 4:5 Card) */}
            <div
              className={`relative w-full transition-all ${
                aspectRatio === '9:16'
                  ? 'max-w-[316px] bg-gray-950 rounded-[2.2rem] p-2.5 shadow-xl border border-gray-800'
                  : 'max-w-[348px] bg-gray-100 rounded-2xl p-2 shadow-md border border-gray-200'
              }`}
            >
              {/* Notch discreto apenas no modo 9:16 */}
              {aspectRatio === '9:16' && (
                <div className="absolute top-4 left-1/2 -translate-x-1/2 w-20 h-4 bg-gray-950 rounded-full z-20 pointer-events-none" />
              )}

              <div
                className={`relative w-full ${canvasDims.aspectCss} ${
                  aspectRatio === '9:16' ? 'rounded-[1.65rem]' : 'rounded-xl'
                } overflow-hidden bg-gray-900`}
              >
                <canvas
                  ref={canvasRef}
                  width={canvasDims.width}
                  height={canvasDims.height}
                  className="w-full h-full block"
                />

                {/* Guia visual opcional (NÃO é exportada no PNG) da área segura inferior para o sticker de Link */}
                {aspectRatio === '9:16' && showLinkGuide && (
                  <div className="absolute inset-x-4 bottom-3 h-[11.5%] rounded-xl border-2 border-dashed border-white/70 bg-black/25 backdrop-blur-[1px] flex flex-col items-center justify-center pointer-events-none px-2 text-center">
                    <span className="text-[10px] font-bold text-white leading-tight">
                      Área livre para figurinha de Link
                    </span>
                    <span className="text-[9px] text-white/80 leading-tight mt-0.5">
                      Guia visual (não sai na imagem baixada)
                    </span>
                  </div>
                )}

                {isRendering && (
                  <div className="absolute top-3 right-3 p-1.5 rounded-lg bg-black/50 text-white pointer-events-none">
                    <Loader2 size={14} className="animate-spin" />
                  </div>
                )}
              </div>
            </div>

            {/* Botões de Ação */}
            <div className="w-full space-y-2.5 mt-5">
              {/* Toggle opcional para incluir link da oferta na legenda do Status do WhatsApp */}
              <label className="flex items-center gap-2 text-xs font-medium text-gray-600 px-1 pb-0.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeLinkInStatus}
                  onChange={(e) => setIncludeLinkInStatus(e.target.checked)}
                  className="w-4 h-4 rounded border-gray-300 accent-emerald-600"
                />
                Incluir link direto da oferta na legenda do Status do WhatsApp
              </label>

              {/* Publicar Direto no Status do WhatsApp (Evolution API v2) */}
              <button
                type="button"
                onClick={handlePublishWhatsAppStatus}
                disabled={isPublishingStatus || selectedProducts.length === 0}
                className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold transition-all active:scale-[0.99] whitespace-nowrap shadow-xs"
              >
                {isPublishingStatus ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <Send size={17} />
                )}
                {isPublishingStatus ? 'Publicando no Status...' : 'Publicar no Status do WhatsApp'}
              </button>

              {!whatsappStatus.loading && !whatsappStatus.connected && (
                <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-snug">
                  <strong>WhatsApp desconectado:</strong> conecte o QR Code na aba WhatsApp/Chat antes de publicar no Status.
                </p>
              )}

              {/* Agendar no Status do WhatsApp */}
              <button
                type="button"
                onClick={() => setShowScheduleBox((v) => !v)}
                disabled={selectedProducts.length === 0}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-emerald-50 hover:bg-emerald-100/80 disabled:opacity-50 text-emerald-900 border border-emerald-200 text-sm font-bold transition-all whitespace-nowrap"
              >
                <Calendar size={16} />
                {showScheduleBox ? 'Fechar Agendamento' : 'Agendar no Status do WhatsApp'}
              </button>

              {showScheduleBox && (
                <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200 space-y-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="story-schedule-datetime"
                      className="block text-xs font-bold text-gray-700"
                    >
                      Data e horário da publicação automática
                    </label>
                    <input
                      id="story-schedule-datetime"
                      type="datetime-local"
                      value={scheduleDateTime}
                      onChange={(e) => setScheduleDateTime(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleScheduleWhatsAppStatus}
                    disabled={isSchedulingStatus}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-gray-900 hover:bg-gray-800 disabled:opacity-50 text-white text-xs font-bold transition-colors"
                  >
                    {isSchedulingStatus ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Clock size={14} />
                    )}
                    {isSchedulingStatus ? 'Agendando...' : 'Confirmar Agendamento'}
                  </button>
                </div>
              )}

              {/* Atalho 1 Clique para Instagram Stories */}
              <button
                type="button"
                onClick={handleInstagramStoryShortcut}
                disabled={isRunningInstagramShortcut || selectedProducts.length === 0}
                className="w-full flex items-center justify-center gap-2 py-3 px-5 rounded-xl bg-gradient-to-r from-fuchsia-600 via-pink-600 to-amber-500 hover:opacity-95 disabled:opacity-50 text-white text-sm font-bold transition-all active:scale-[0.99] whitespace-nowrap"
              >
                {isRunningInstagramShortcut ? (
                  <Loader2 size={17} className="animate-spin" />
                ) : (
                  <Instagram size={17} />
                )}
                Atalho para Instagram Stories
              </button>

              {instagramReadyBanner && (
                <div className="p-3 rounded-xl bg-pink-50 border border-pink-200 text-xs text-pink-950 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-bold">Arte baixada e link da oferta copiado!</p>
                    <button
                      type="button"
                      onClick={() => setInstagramReadyBanner(false)}
                      className="text-pink-600 hover:text-pink-900 p-0.5"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <p className="text-[11px] text-pink-800 leading-relaxed">
                    1. Abra o Instagram Stories e selecione a imagem salva.<br />
                    2. Toque na figurinha <strong>Link</strong> e cole a URL já copiada.
                  </p>
                  <div className="flex items-center gap-2 pt-0.5">
                    <a
                      href={isMobileDevice ? 'instagram://story-camera' : 'https://www.instagram.com/'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-pink-600 hover:bg-pink-700 text-white text-[11px] font-bold transition-colors"
                    >
                      <Instagram size={13} />
                      Abrir Instagram
                      <ExternalLink size={11} />
                    </a>
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-pink-200 text-pink-900 text-[11px] font-bold hover:bg-pink-100/50"
                    >
                      <Link2 size={12} />
                      Copiar Link de Novo
                    </button>
                  </div>
                </div>
              )}

              <div className="border-t border-gray-100 pt-2.5 space-y-2.5">
                <button
                  type="button"
                  onClick={handleDownloadPng}
                  disabled={isExporting || selectedProducts.length === 0}
                  className="w-full flex items-center justify-center gap-2 py-3 px-5 rounded-xl bg-gray-900 hover:bg-gray-800 disabled:opacity-50 text-white text-sm font-bold transition-all active:scale-[0.99] whitespace-nowrap"
                >
                  {isExporting ? (
                    <Loader2 size={17} className="animate-spin" />
                  ) : (
                    <Download size={17} />
                  )}
                  Baixar Story (PNG Alta Qualidade)
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white hover:bg-gray-50 text-gray-900 border border-gray-300 text-xs font-bold transition-all active:scale-[0.99] whitespace-nowrap"
                  >
                    {copiedState === 'link' ? (
                      <>
                        <Check size={15} className="text-emerald-600 shrink-0" />
                        <span className="text-emerald-700">Copiado!</span>
                      </>
                    ) : (
                      <>
                        <Link2 size={15} className="text-gray-500 shrink-0" />
                        <span>Copiar Link</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyCaption}
                    className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white hover:bg-gray-50 text-gray-900 border border-gray-300 text-xs font-bold transition-all active:scale-[0.99] whitespace-nowrap"
                  >
                    {copiedState === 'caption' ? (
                      <>
                        <Check size={15} className="text-emerald-600 shrink-0" />
                        <span className="text-emerald-700">Copiada!</span>
                      </>
                    ) : (
                      <>
                        <Copy size={15} className="text-gray-500 shrink-0" />
                        <span>Copiar Legenda</span>
                      </>
                    )}
                  </button>
                </div>

                {canNativeShare && (
                  <button
                    type="button"
                    onClick={handleNativeShare}
                    disabled={isSharing || selectedProducts.length === 0}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-800 text-xs font-bold transition-all whitespace-nowrap"
                  >
                    {isSharing ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <Share2 size={15} />
                    )}
                    Compartilhar pelo Sistema
                  </button>
                )}
              </div>

              <p className="text-[11px] text-gray-500 text-center leading-relaxed pt-1">
                <MessageCircle size={12} className="inline mr-1 -mt-0.5 text-emerald-600" />
                No Instagram, adicione a imagem nos Stories e cole o link na figurinha de <strong>Link</strong> na área inferior.
              </p>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* ABA 2: AUTOMAÇÃO DIÁRIA DE STATUS NO WHATSAPP */}
      {activeTab === 'automation' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-gray-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  Publicação Automática no Status do WhatsApp
                </h2>
                <p className="text-xs text-gray-500 mt-1">
                  O sistema seleciona automaticamente ofertas em estoque com foto (priorizando promoções e evitando repetições recentes) e publica nos horários escolhidos.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={automationSettings.enabled}
                  onChange={(e) =>
                    setAutomationSettings((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600" />
              </label>
            </div>

            {automationLoading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-sm text-gray-500">
                <Loader2 size={18} className="animate-spin" />
                Carregando configurações...
              </div>
            ) : (
              <div className="space-y-5">
                {/* Horários Diários (Horário de Brasília) */}
                <div className="space-y-2.5">
                  <label className="block text-xs font-bold text-gray-700">
                    Horários de disparo automático (Horário de Brasília)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {automationSettings.post_times.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-100 border border-gray-200 text-xs font-bold text-gray-800 tabular-nums"
                      >
                        <Clock size={12} className="text-gray-500" />
                        {t}
                        <button
                          type="button"
                          onClick={() => handleRemovePostTime(t)}
                          title="Remover horário"
                          className="text-gray-400 hover:text-red-600 ml-0.5"
                        >
                          <X size={13} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="time"
                      value={newPostTime}
                      onChange={(e) => setNewPostTime(e.target.value)}
                      className="px-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddPostTime}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gray-900 hover:bg-gray-800 text-white text-xs font-bold transition-colors"
                    >
                      <Plus size={14} />
                      Adicionar Horário
                    </button>
                  </div>
                </div>

                {/* Dias da Semana */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <label className="block text-xs font-bold text-gray-700">
                    Dias da semana ativos
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {WEEKDAY_OPTIONS.map((day) => {
                      const active = automationSettings.days_of_week.includes(day.value);
                      return (
                        <button
                          key={day.value}
                          type="button"
                          onClick={() => handleToggleWeekday(day.value)}
                          className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors ${
                            active
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                          }`}
                        >
                          {day.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Limite máximo diário */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="story-max-posts"
                      className="text-xs font-bold text-gray-700"
                    >
                      Máximo de Status automáticos por dia
                    </label>
                    <span className="text-xs font-black text-gray-900 tabular-nums">
                      {automationSettings.max_posts_per_day} / dia
                    </span>
                  </div>
                  <input
                    id="story-max-posts"
                    type="range"
                    min={1}
                    max={10}
                    value={automationSettings.max_posts_per_day}
                    onChange={(e) =>
                      setAutomationSettings((prev) => ({
                        ...prev,
                        max_posts_per_day: Number(e.target.value) || 1,
                      }))
                    }
                    className="w-full accent-emerald-600"
                  />
                </div>

                {/* Modelo de Legenda */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <label
                    htmlFor="story-auto-caption-template"
                    className="block text-xs font-bold text-gray-700"
                  >
                    Modelo de Legenda Automática
                  </label>
                  <textarea
                    id="story-auto-caption-template"
                    rows={3}
                    maxLength={500}
                    value={automationSettings.caption_template}
                    onChange={(e) =>
                      setAutomationSettings((prev) => ({
                        ...prev,
                        caption_template: e.target.value,
                      }))
                    }
                    className="w-full px-3.5 py-2.5 text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-gray-900 focus:outline-none resize-none"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {CAPTION_PLACEHOLDERS.map((ph) => (
                      <button
                        key={ph.token}
                        type="button"
                        onClick={() =>
                          setAutomationSettings((prev) => ({
                            ...prev,
                            caption_template: `${prev.caption_template}${prev.caption_template.endsWith(' ') ? '' : ' '}${ph.token}`.slice(0, 500),
                          }))
                        }
                        className="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-[11px] font-bold text-gray-700 transition-colors"
                      >
                        + {ph.label} <span className="font-mono text-gray-500">{ph.token}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={handleSaveAutomationSettings}
                    disabled={automationSaving}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gray-900 hover:bg-gray-800 disabled:opacity-50 text-white text-sm font-bold transition-colors"
                  >
                    {automationSaving ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Check size={16} />
                    )}
                    {automationSaving ? 'Salvando...' : 'Salvar Automação'}
                  </button>

                  <button
                    type="button"
                    onClick={handleRunAutomationNow}
                    disabled={automationRunningNow}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold transition-colors"
                  >
                    {automationRunningNow ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Play size={15} />
                    )}
                    {automationRunningNow ? 'Publicando...' : 'Testar Disparo Automático Agora'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Coluna Direita: Prévia da Legenda e Regras */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-gray-900">Prévia da legenda automática</h3>
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
                {sampleAutomationCaption}
              </div>
              <p className="text-[11px] text-gray-500 leading-relaxed">
                O link inclui automaticamente <code className="font-mono">?origem=story</code> para medir o retorno no painel de ROI.
              </p>
            </div>

            <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-2.5 text-xs text-gray-600">
              <h3 className="text-sm font-bold text-gray-900">Como a automação seleciona os produtos</h3>
              <ul className="space-y-1.5 list-disc pl-4">
                <li>Seleciona apenas produtos com <strong>estoque positivo</strong> e <strong>foto pública HTTPS</strong>.</li>
                <li>Prioriza ofertas com desconto ativo e produtos em destaque na vitrine.</li>
                <li>Evita repetir produtos já publicados nos últimos 7 dias.</li>
                <li>Valida automaticamente se o WhatsApp está conectado (<code className="font-mono">state === open</code>) antes de cada envio.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* ABA 3: HISTÓRICO & AGENDADOS */}
      {activeTab === 'history' && (
        <div className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                Histórico de Publicações &amp; Agendamentos
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Acompanhe tudo que foi publicado no Status do WhatsApp, agendado ou compartilhado no Instagram Stories.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex p-1 bg-gray-100 rounded-xl">
                {[
                  { id: 'all', label: 'Todos' },
                  { id: 'sent', label: 'Publicados' },
                  { id: 'scheduled', label: 'Agendados' },
                  { id: 'failed', label: 'Falhas' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHistoryFilter(f.id as any)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                      historyFilter === f.id
                        ? 'bg-white text-gray-900 shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={fetchStoryPosts}
                disabled={postsLoading}
                className="p-2 rounded-xl border border-gray-200 text-gray-600 hover:bg-gray-50"
                title="Atualizar histórico"
              >
                <RefreshCw size={15} className={postsLoading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          {postsLoading && storyPosts.length === 0 ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-gray-500">
              <Loader2 size={18} className="animate-spin" />
              Carregando histórico...
            </div>
          ) : filteredStoryPosts.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-bold text-gray-700">Nenhuma publicação encontrada</p>
              <p className="text-xs text-gray-500">
                Publique ou agende seu primeiro Story na aba &ldquo;Criar &amp; Publicar&rdquo; ou ative o Status Automático.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 border border-gray-200 rounded-xl overflow-hidden">
              {filteredStoryPosts.map((post) => {
                const isInstagram = post.channel === 'instagram_story';
                const statusBadge =
                  post.status === 'sent'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : post.status === 'scheduled'
                    ? 'bg-sky-50 text-sky-700 border-sky-200'
                    : post.status === 'processing'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-red-50 text-red-700 border-red-200';
                const statusLabel =
                  post.status === 'sent'
                    ? 'Publicado'
                    : post.status === 'scheduled'
                    ? 'Agendado'
                    : post.status === 'processing'
                    ? 'Enviando...'
                    : 'Falha';

                return (
                  <div
                    key={post.id}
                    className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 bg-white hover:bg-gray-50/50 transition-colors"
                  >
                    <div className="w-14 h-20 rounded-xl bg-gray-100 border border-gray-200 overflow-hidden flex items-center justify-center shrink-0">
                      {post.image_url && /^https?:\/\//i.test(post.image_url) ? (
                        <img
                          src={post.image_url}
                          alt="Story"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon size={18} className="text-gray-300" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-bold ${statusBadge}`}
                        >
                          {statusLabel}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-gray-600">
                          {isInstagram ? (
                            <>
                              <Instagram size={12} className="text-pink-600" />
                              Instagram Stories
                            </>
                          ) : (
                            <>
                              <MessageCircle size={12} className="text-emerald-600" />
                              Status do WhatsApp
                            </>
                          )}
                        </span>
                        {post.source && (
                          <span className="text-[11px] text-gray-400">
                            · {post.source === 'automation' || post.source === 'automation_manual_test' ? 'Automático' : post.source === 'scheduled' ? 'Agendado' : 'Manual'}
                          </span>
                        )}
                        <span className="text-[11px] text-gray-400 tabular-nums">
                          · {post.status === 'scheduled'
                            ? `Agendado para ${formatStoryDateTimeBR(post.scheduled_for)}`
                            : formatStoryDateTimeBR(post.sent_at || post.created_at)}
                        </span>
                      </div>

                      {post.caption && (
                        <p className="text-xs text-gray-700 line-clamp-2 break-words">
                          {post.caption}
                        </p>
                      )}

                      {post.error_message && (
                        <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-100 rounded-lg px-2.5 py-1.5">
                          {post.error_message}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {!isInstagram && (post.status === 'failed' || post.status === 'scheduled') && post.image_url && (
                        <button
                          type="button"
                          onClick={() => handleRetryPost(post.id)}
                          disabled={retryingPostId === post.id}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition-colors whitespace-nowrap"
                        >
                          {retryingPostId === post.id ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Send size={13} />
                          )}
                          {post.status === 'scheduled' ? 'Publicar Agora' : 'Tentar Novamente'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeletePost(post.id)}
                        disabled={deletingPostId === post.id}
                        title="Excluir registro"
                        className="p-2 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                      >
                        {deletingPostId === post.id ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Trash2 size={14} />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

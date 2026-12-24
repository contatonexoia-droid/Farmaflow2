import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  Printer,
  Download,
  Loader2,
  Star,
  ArrowUp,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  QrCode,
  Layers,
  FileText,
  Check,
  Share2,
  CalendarClock,
  Tag,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { getStoreUrl } from '../lib/store';
import {
  MARKETING_STYLE_LIST,
  MARKETING_FONT_FAMILIES,
  FLYER_CAMPAIGN_PRESETS,
  MarketingStyleId,
  TenantBrandPalette,
  TenantFooterInfo,
  resolveTenantBrandPalette,
  extractTenantFooterInfo,
  formatProductTitleForStory,
  loadSavedFlyerStyle,
  saveFlyerStyle,
  ensureMarketingFontsLoaded,
  loadImageSafe,
  generateLocalQrCanvas,
  computeAdaptiveFlyerLayout,
  getDefaultValidityText,
  hexWithAlpha,
  mixHex,
} from '../utils/marketingStyles';

export interface FlyerProduct {
  id: string;
  name: string;
  category: string;
  price: number;
  regularPrice?: number;
  originalPrice?: number;
  original_price?: number;
  pmc_price?: number;
  pmcPrice?: number;
  promotionalPrice?: number | null;
  promotional_price?: number | null;
  promo_price?: number | null;
  promoPrice?: number | null;
  sale_price?: number | null;
  promotionType?: 'DISCOUNT' | 'BUY_X_PAY_Y' | 'NONE' | 'DISCOUNT_ON_QTY';
  buyX?: number;
  payY?: number;
  image?: string;
  isHighlight?: boolean;
  badgeText?: string;
  /** Nome limpo/editado localmente apenas para exibição no encarte (não altera o banco) */
  customDisplayName?: string;
}

export const resolveFlyerProductPricing = (p: any) => {
  const parseNum = (val: any): number => {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    const cleaned = String(val).replace(',', '.').replace(/[^\d.-]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const salePrice = parseNum(p?.regularPrice ?? p?.price);

  const promoCandidates = [
    p?.promotional_price,
    p?.promo_price,
    p?.promotionalPrice,
    p?.promoPrice,
    p?.sale_price,
  ];

  let validPromoPrice = 0;
  for (const candidate of promoCandidates) {
    const val = parseNum(candidate);
    if (val > 0 && (salePrice <= 0 || val < salePrice)) {
      validPromoPrice = val;
      break;
    }
  }

  const finalPrice = validPromoPrice > 0 ? validPromoPrice : salePrice;

  const rawOriginal =
    parseNum(p?.original_price) ||
    parseNum(p?.originalPrice) ||
    parseNum(p?.pmc_price) ||
    parseNum(p?.pmcPrice) ||
    salePrice;

  const baseOriginalPrice = rawOriginal > 0 ? Math.max(rawOriginal, salePrice) : salePrice;
  const hasDiscount = baseOriginalPrice > finalPrice && finalPrice > 0;
  const discountPercent =
    hasDiscount && baseOriginalPrice > 0
      ? Math.round(((baseOriginalPrice - finalPrice) / baseOriginalPrice) * 100)
      : 0;

  return {
    finalPrice,
    baseOriginalPrice,
    salePrice,
    validPromoPrice,
    hasDiscount,
    discountPercent,
  };
};

interface FlyerConfig {
  themeColor: string;
  themeSecondaryColor: string;
  bannerTitle: string;
  subTitle: string;
  productsArray: FlyerProduct[];
  footerInfo: {
    whatsapp: string;
    deliveryLink: string;
    rules: string;
  };
  logo?: string;
  tenantName: string;
  tenantSlug?: string;
  tenantSubdomain?: string;
  tenantId?: string;
  customDomain?: string;
  storeUrl?: string;
  tenant?: any;
}

interface DynamicFlyerGeneratorProps {
  initialConfig: FlyerConfig;
  onClose: () => void;
}

type FlyerOutputMode = 'full' | 'carousel';

// Dimensões nativas de alta nitidez
const FULL_SHEET_W = 1240; // Proporção exata A4 (210x297mm @ 150dpi)
const FULL_SHEET_H = 1754;
const CAROUSEL_W = 1080; // 9:16 Status WhatsApp / Stories
const CAROUSEL_H = 1920;

// =============================================================================
// HELPERS VETORIAIS CANVAS 2D (COM ZERO RISCO DE SOBREPOSIÇÃO OU CORS)
// =============================================================================

const formatBRL = (value: number): string => {
  const safe = Number.isFinite(value) && value >= 0 ? value : 0;
  return safe.toFixed(2).replace('.', ',');
};

const splitBRL = (value: number): { reais: string; centavos: string } => {
  const [reais, centavos] = formatBRL(value).split(',');
  return { reais: reais || '0', centavos: centavos || '00' };
};

const stripTrailingPunct = (value: string): string =>
  value.replace(/[\s,\-–—/:;(·]+$/g, '').trimEnd();

const drawRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) => {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
};

const wrapCanvasText = (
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
      ctx.measureText(`${stripTrailingPunct(clipped)}…`).width > maxWidth
    ) {
      clipped = clipped.slice(0, -1).trimEnd();
    }
    const clean = stripTrailingPunct(clipped);
    return [`${clean || clipped}…`];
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
        const rest = [current, ...words.slice(i + 1)].join(' ');
        if (ctx.measureText(rest).width <= maxWidth) {
          lines.push(rest);
          return lines;
        }
        let clipped = rest;
        while (
          clipped.length > 3 &&
          ctx.measureText(`${stripTrailingPunct(clipped)}…`).width > maxWidth
        ) {
          clipped = clipped.slice(0, -1).trimEnd();
        }
        const clean = stripTrailingPunct(clipped);
        lines.push(`${clean || clipped}…`);
        return lines;
      }
    }
  }

  let finalLine = current;
  if (ctx.measureText(finalLine).width > maxWidth) {
    while (
      finalLine.length > 3 &&
      ctx.measureText(`${stripTrailingPunct(finalLine)}…`).width > maxWidth
    ) {
      finalLine = finalLine.slice(0, -1).trimEnd();
    }
    const clean = stripTrailingPunct(finalLine);
    finalLine = `${clean || finalLine}…`;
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
  pad = 0
) => {
  const availW = Math.max(10, boxW - pad * 2);
  const availH = Math.max(10, boxH - pad * 2);
  const scale = Math.min(availW / img.naturalWidth, availH / img.naturalHeight);
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const dx = boxX + (boxW - drawW) / 2;
  const dy = boxY + (boxH - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
};

const drawFallbackProductBox = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  accent: string
) => {
  ctx.save();
  const s = Math.min(w, h) * 0.62;
  const cx = x + w / 2;
  const cy = y + h / 2;
  drawRoundedRect(ctx, cx - s / 2, cy - s / 2, s, s, Math.max(12, s * 0.16));
  ctx.fillStyle = hexWithAlpha(accent, 0.08);
  ctx.fill();
  ctx.strokeStyle = hexWithAlpha(accent, 0.22);
  ctx.lineWidth = 2;
  ctx.stroke();

  // Cruz farmacêutica discreta
  const arm = s * 0.22;
  const thick = Math.max(8, s * 0.12);
  ctx.fillStyle = hexWithAlpha(accent, 0.35);
  drawRoundedRect(ctx, cx - thick / 2, cy - arm, thick, arm * 2, thick / 2);
  ctx.fill();
  drawRoundedRect(ctx, cx - arm, cy - thick / 2, arm * 2, thick, thick / 2);
  ctx.fill();
  ctx.restore();
};

const drawStarburstPath = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number
) => {
  ctx.beginPath();
  const step = Math.PI / spikes;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = i * step - Math.PI / 2;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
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
  ctx.lineWidth = Math.max(2, r * 0.15);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (type === 'clock') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.48, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.26);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + r * 0.24, cy + r * 0.12);
    ctx.stroke();
  } else if (type === 'phone') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.46, 0.35 * Math.PI, 2.05 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.16, cy - r * 0.16);
    ctx.quadraticCurveTo(cx - r * 0.2, cy + r * 0.2, cx + r * 0.18, cy + r * 0.16);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.12, r * 0.28, Math.PI, 0, false);
    ctx.lineTo(cx, cy + r * 0.46);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.12, r * 0.09, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

/**
 * Desenha preço principal ("R$" + reais + ",centavos") usando textBaseline = 'top'
 * centralizado em `centerX`, começando EXATAMENTE em `topY` (nunca invade o espaço acima!).
 */
const drawMainPriceTopAligned = (
  ctx: CanvasRenderingContext2D,
  centerX: number,
  topY: number,
  price: number,
  reaisFontSize: number,
  fontFamily: string,
  mainColor: string,
  prefixText = 'R$ ',
  prefixColor?: string,
  maxWidth?: number
) => {
  const { reais, centavos } = splitBRL(price);
  let rSize = reaisFontSize;

  const measureTotal = (sz: number) => {
    const pSz = Math.max(13, Math.round(sz * 0.38));
    const cSz = Math.max(14, Math.round(sz * 0.5));
    ctx.font = `800 ${pSz}px ${fontFamily}`;
    const pw = ctx.measureText(prefixText).width;
    ctx.font = `900 ${sz}px ${fontFamily}`;
    const rw = ctx.measureText(reais).width;
    ctx.font = `900 ${cSz}px ${fontFamily}`;
    const cw = ctx.measureText(`,${centavos}`).width;
    return { pSz, cSz, pw, rw, cw, total: pw + rw + cw };
  };

  let m = measureTotal(rSize);
  if (maxWidth && m.total > maxWidth) {
    const scale = Math.max(0.58, maxWidth / m.total);
    rSize = Math.max(18, Math.floor(rSize * scale));
    m = measureTotal(rSize);
  }

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let x = centerX - m.total / 2;

  ctx.font = `800 ${m.pSz}px ${fontFamily}`;
  ctx.fillStyle = prefixColor || mainColor;
  ctx.fillText(prefixText, x, topY + Math.round(rSize * 0.44));
  x += m.pw;

  ctx.font = `900 ${rSize}px ${fontFamily}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(reais, x, topY);
  x += m.rw;

  ctx.font = `900 ${m.cSz}px ${fontFamily}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(`,${centavos}`, x, topY + Math.round(rSize * 0.08));
  ctx.restore();
};

/**
 * Desenha selo estrelado amarelo de preço para cards do estilo Varejo Popular (Estilo Trevo).
 * "De R$" é desenhado como pílula explícita acima ou fora da estrela — ZERO colisão com o valor.
 */
const drawCompactStarburstPrice = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radiusX: number,
  radiusY: number,
  price: number,
  brand: TenantBrandPalette
) => {
  const { reais, centavos } = splitBRL(price);
  const avgR = (radiusX + radiusY) / 2;

  ctx.save();
  ctx.translate(cx, cy);
  const scaleX = radiusX / avgR;
  const scaleY = radiusY / avgR;
  ctx.scale(scaleX, scaleY);

  // Sombra + contorno branco + contorno vermelho
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.24)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawStarburstPath(ctx, 0, 0, 20, avgR + 4, avgR * 0.87 + 3);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  drawStarburstPath(ctx, 0, 0, 20, avgR + 1.5, avgR * 0.87 + 1);
  ctx.fillStyle = brand.ribbonRed;
  ctx.fill();

  const grad = ctx.createRadialGradient(-avgR * 0.15, -avgR * 0.2, avgR * 0.08, 0, 0, avgR);
  grad.addColorStop(0, '#FEF08A');
  grad.addColorStop(0.55, '#FACC15');
  grad.addColorStop(1, '#EAB308');
  drawStarburstPath(ctx, 0, 0, 20, avgR - 2, avgR * 0.87 - 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Texto nítido sem distorção de escala
  const innerW = radiusX * 1.48;
  const innerH = radiusY * 1.32;
  const labelSz = Math.max(11, Math.min(18, Math.round(innerH * 0.19)));
  const mainSz = Math.max(
    22,
    Math.min(
      Math.round(innerH * 0.72),
      reais.length >= 4
        ? Math.round(innerW * 0.34)
        : reais.length === 3
        ? Math.round(innerW * 0.42)
        : Math.round(innerW * 0.5)
    )
  );

  const labelGap = Math.max(2, Math.round(innerH * 0.04));
  const blockH = labelSz + labelGap + mainSz * 0.92;
  const blockTopY = cy - blockH / 2 - 2;

  ctx.save();
  ctx.fillStyle = '#991B1B';
  ctx.font = `900 ${labelSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('POR R$', cx, blockTopY);
  ctx.restore();

  drawMainPriceTopAligned(
    ctx,
    cx,
    blockTopY + labelSz + labelGap,
    price,
    mainSz,
    MARKETING_FONT_FAMILIES.condensed,
    '#7F1D1D',
    '',
    '#7F1D1D',
    innerW
  );
};

// =============================================================================
// COMPONENTE PRINCIPAL DO GERADOR DE ENCARTES
// =============================================================================

export const DynamicFlyerGenerator: React.FC<DynamicFlyerGeneratorProps> = ({
  initialConfig,
  onClose,
}) => {
  const tenantId = initialConfig.tenantId || initialConfig.tenant?.id || initialConfig.tenantName || 'default';
  const tenantBrand: TenantBrandPalette = useMemo(() => {
    const baseTenant = initialConfig.tenant || {
      primaryColor: initialConfig.themeColor,
      secondaryColor: initialConfig.themeSecondaryColor,
    };
    return resolveTenantBrandPalette(baseTenant);
  }, [initialConfig.tenant, initialConfig.themeColor, initialConfig.themeSecondaryColor]);

  const baseFooterInfo: TenantFooterInfo = useMemo(() => {
    const extracted = extractTenantFooterInfo(initialConfig.tenant);
    return {
      hours: extracted.hours,
      whatsapp: extracted.whatsapp || initialConfig.footerInfo?.whatsapp || '',
      address: extracted.address,
    };
  }, [initialConfig.tenant, initialConfig.footerInfo?.whatsapp]);

  const resolvedStoreUrl = useMemo(() => {
    const raw =
      initialConfig.storeUrl ||
      getStoreUrl(initialConfig.tenant) ||
      getStoreUrl({
        id: initialConfig.tenantId,
        slug: initialConfig.tenantSlug,
        subdomain: initialConfig.tenantSubdomain,
        custom_domain: initialConfig.customDomain,
        name: initialConfig.tenantName,
      });
    return raw || (typeof window !== 'undefined' ? window.location.origin : '');
  }, [initialConfig]);

  // Estado principal do Encarte
  const [styleId, setStyleId] = useState<MarketingStyleId>(() => loadSavedFlyerStyle(tenantId));
  const [outputMode, setOutputMode] = useState<FlyerOutputMode>('full');
  const [currentPage, setCurrentPage] = useState<number>(0);

  const [bannerTitle, setBannerTitle] = useState<string>(
    initialConfig.bannerTitle?.trim() || 'OFERTAS DA SEMANA'
  );
  const [subTitle, setSubTitle] = useState<string>(
    initialConfig.subTitle?.trim() || 'Saúde e economia todos os dias na sua farmácia!'
  );
  const [showValidity, setShowValidity] = useState<boolean>(true);
  const [validityText, setValidityText] = useState<string>(
    initialConfig.footerInfo?.rules?.trim() || getDefaultValidityText(7)
  );
  const [whatsappOverride, setWhatsappOverride] = useState<string>(baseFooterInfo.whatsapp);

  const [showOldPrice, setShowOldPrice] = useState<boolean>(true);
  const [showQrCode, setShowQrCode] = useState<boolean>(true);

  const [products, setProducts] = useState<FlyerProduct[]>(() =>
    initialConfig.productsArray.slice(0, 12).map((p) => {
      const cleaned = formatProductTitleForStory(p.name);
      return {
        ...p,
        isHighlight: Boolean(p.isHighlight),
        customDisplayName: cleaned.cleanFullName || p.name,
      };
    })
  );

  // Estado de renderização e exportação
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportProgressLabel, setExportProgressLabel] = useState<string>('');
  const [fontsVersion, setFontsVersion] = useState<number>(0);

  // Cache de imagens carregadas com segurança CORS + logo + QR
  const imageCacheRef = useRef<Map<string, HTMLImageElement | null>>(new Map());
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [assetsVersion, setAssetsVersion] = useState<number>(0);

  // Carrega rascunho salvo (título, subtítulo, validade, destaques/nomes locais) sem sobrescrever estilo salvo por filial
  useEffect(() => {
    const savedDraft = localStorage.getItem(`farmaflow_flyer_draft_v2_${tenantId}`);
    if (!savedDraft) return;
    try {
      const parsed = JSON.parse(savedDraft);
      if (parsed.bannerTitle) setBannerTitle(parsed.bannerTitle);
      if (parsed.subTitle) setSubTitle(parsed.subTitle);
      if (typeof parsed.showValidity === 'boolean') setShowValidity(parsed.showValidity);
      if (parsed.validityText) setValidityText(parsed.validityText);
      if (typeof parsed.showOldPrice === 'boolean') setShowOldPrice(parsed.showOldPrice);
      if (typeof parsed.showQrCode === 'boolean') setShowQrCode(parsed.showQrCode);

      if (Array.isArray(parsed.productEdits)) {
        const editsById = new Map<string, any>(
          parsed.productEdits.map((e: any) => [String(e.id), e])
        );
        setProducts((prev) => {
          let heroAssigned = false;
          return prev.map((item) => {
            const ed = editsById.get(String(item.id));
            if (!ed) return item;
            const wantsHero = Boolean(ed.isHighlight) && !heroAssigned;
            if (wantsHero) heroAssigned = true;
            return {
              ...item,
              isHighlight: wantsHero,
              badgeText: typeof ed.badgeText === 'string' ? ed.badgeText : item.badgeText,
              customDisplayName:
                typeof ed.customDisplayName === 'string' && ed.customDisplayName.trim()
                  ? ed.customDisplayName
                  : item.customDisplayName,
            };
          });
        });
      }
    } catch {
      // Ignora rascunho corrompido
    }
  }, [tenantId]);

  // Salva rascunho leve no localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        `farmaflow_flyer_draft_v2_${tenantId}`,
        JSON.stringify({
          bannerTitle,
          subTitle,
          showValidity,
          validityText,
          showOldPrice,
          showQrCode,
          productEdits: products.map((p) => ({
            id: p.id,
            isHighlight: Boolean(p.isHighlight),
            badgeText: p.badgeText || '',
            customDisplayName: p.customDisplayName || '',
          })),
        })
      );
    } catch {
      // Silencioso
    }
  }, [tenantId, bannerTitle, subTitle, showValidity, validityText, showOldPrice, showQrCode, products]);

  // Carrega fontes de marketing uma única vez
  useEffect(() => {
    let active = true;
    ensureMarketingFontsLoaded().then(() => {
      if (active) setFontsVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, []);

  // Pré-carrega imagens dos produtos + logo da filial via loadImageSafe (zero CORS)
  useEffect(() => {
    let cancelled = false;
    const urlsToLoad: string[] = [];
    if (initialConfig.logo) urlsToLoad.push(initialConfig.logo);
    products.forEach((p) => {
      if (p.image) urlsToLoad.push(p.image);
    });

    const missing = urlsToLoad.filter((u) => !imageCacheRef.current.has(u));
    if (missing.length === 0) return;

    Promise.all(
      missing.map(async (url) => {
        const img = await loadImageSafe(url);
        imageCacheRef.current.set(url, img);
      })
    ).then(() => {
      if (!cancelled) setAssetsVersion((v) => v + 1);
    });

    return () => {
      cancelled = true;
    };
  }, [initialConfig.logo, products]);

  // Gera QR Code localmente no Canvas (zero requisições externas, zero CORS)
  useEffect(() => {
    let cancelled = false;
    if (!showQrCode || !resolvedStoreUrl) {
      qrCanvasRef.current = null;
      setAssetsVersion((v) => v + 1);
      return;
    }
    generateLocalQrCanvas(resolvedStoreUrl, 220, '#0F172A', '#FFFFFF').then((qrCanvas) => {
      if (!cancelled) {
        qrCanvasRef.current = qrCanvas;
        setAssetsVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [showQrCode, resolvedStoreUrl]);

  // Persiste estilo escolhido por filial
  const handleSelectStyle = (nextStyle: MarketingStyleId) => {
    setStyleId(nextStyle);
    saveFlyerStyle(tenantId, nextStyle);
  };

  // Hero: marca EXATAMENTE 1 produto como Oferta Principal (ou desmarca se clicar no mesmo)
  const handleToggleHero = (productId: string) => {
    setProducts((prev) =>
      prev.map((p) => ({
        ...p,
        isHighlight: p.id === productId ? !p.isHighlight : false,
      }))
    );
  };

  // Reordenação simples ↑ / ↓
  const handleMoveProduct = (index: number, direction: -1 | 1) => {
    setProducts((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleCustomNameChange = (productId: string, value: string) => {
    setProducts((prev) =>
      prev.map((p) => (p.id === productId ? { ...p, customDisplayName: value } : p))
    );
  };

  const handleBadgeChange = (productId: string, value: string) => {
    setProducts((prev) =>
      prev.map((p) => (p.id === productId ? { ...p, badgeText: value } : p))
    );
  };

  // Lista ordenada colocando Hero no topo (quando marcado)
  const orderedProducts = useMemo(() => {
    const hero = products.find((p) => p.isHighlight);
    if (!hero) return products;
    return [hero, ...products.filter((p) => p.id !== hero.id)];
  }, [products]);

  const hasHeroProduct = useMemo(
    () => products.some((p) => p.isHighlight),
    [products]
  );

  // Páginas no modo Carrossel (4 itens por página) ou Folha Única (todos)
  const pages = useMemo<FlyerProduct[][]>(() => {
    if (outputMode === 'full') {
      return [orderedProducts];
    }
    const chunks: FlyerProduct[][] = [];
    for (let i = 0; i < orderedProducts.length; i += 4) {
      chunks.push(orderedProducts.slice(i, i + 4));
    }
    return chunks.length > 0 ? chunks : [[]];
  }, [orderedProducts, outputMode]);

  useEffect(() => {
    if (currentPage >= pages.length) {
      setCurrentPage(Math.max(0, pages.length - 1));
    }
  }, [pages.length, currentPage]);

  const canvasDims = useMemo(
    () =>
      outputMode === 'carousel'
        ? { width: CAROUSEL_W, height: CAROUSEL_H, aspectClass: 'aspect-[9/16]' }
        : { width: FULL_SHEET_W, height: FULL_SHEET_H, aspectClass: 'aspect-[1240/1754]' },
    [outputMode]
  );

  // ===========================================================================
  // MOTOR DE RENDERIZAÇÃO CANVAS 2D (FOLHA COMPLETA E CARROSSEL 4/PÁGINA)
  // ===========================================================================

  const renderFlyerPageToCanvas = useCallback(
    async (
      canvas: HTMLCanvasElement,
      pageItems: FlyerProduct[],
      pageIndex: number,
      totalPages: number,
      mode: FlyerOutputMode
    ) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const W = mode === 'carousel' ? CAROUSEL_W : FULL_SHEET_W;
      const H = mode === 'carousel' ? CAROUSEL_H : FULL_SHEET_H;
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;

      ctx.clearRect(0, 0, W, H);

      const isCarousel = mode === 'carousel';
      const safeTop = isCarousel ? 58 : 0;
      const safeBottom = isCarousel ? 84 : 0;

      // Garante que logo e imagens da página estejam carregadas
      const logoImg = initialConfig.logo
        ? imageCacheRef.current.get(initialConfig.logo) ?? (await loadImageSafe(initialConfig.logo))
        : null;
      if (initialConfig.logo && !imageCacheRef.current.has(initialConfig.logo)) {
        imageCacheRef.current.set(initialConfig.logo, logoImg);
      }

      const itemImgs = await Promise.all(
        pageItems.map(async (item) => {
          if (!item.image) return null;
          if (imageCacheRef.current.has(item.image)) {
            return imageCacheRef.current.get(item.image) || null;
          }
          const loaded = await loadImageSafe(item.image);
          imageCacheRef.current.set(item.image, loaded);
          return loaded;
        })
      );

      let qrCanvas = qrCanvasRef.current;
      if (showQrCode && resolvedStoreUrl && !qrCanvas) {
        qrCanvas = await generateLocalQrCanvas(resolvedStoreUrl, 220, '#0F172A', '#FFFFFF');
        qrCanvasRef.current = qrCanvas;
      }

      const effectiveFooter: TenantFooterInfo = {
        hours: baseFooterInfo.hours,
        whatsapp: whatsappOverride.trim() || baseFooterInfo.whatsapp,
        address: baseFooterInfo.address,
      };

      // =======================================================================
      // 1. FUNDO DO ENCARTE (POR ESTILO)
      // =======================================================================
      if (styleId === 'varejo_popular') {
        const bg = ctx.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, mixHex(tenantBrand.primary, '#FFFFFF', 0.91));
        bg.addColorStop(0.5, '#F8FAFC');
        bg.addColorStop(1, mixHex(tenantBrand.primary, '#FFFFFF', 0.87));
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // Pontos decorativos sutis de tabloide
        ctx.save();
        ctx.fillStyle = hexWithAlpha(tenantBrand.primary, 0.05);
        for (let gy = 280; gy < H - 240; gy += 64) {
          for (let gx = 40; gx < W - 40; gx += 64) {
            ctx.beginPath();
            ctx.arc(gx, gy, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      } else if (styleId === 'clean_perfumaria') {
        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, '#FFFBF7');
        bg.addColorStop(0.55, '#FFFFFF');
        bg.addColorStop(1, mixHex(tenantBrand.primary, '#FFFFFF', 0.92));
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // Moldura editorial delicada
        ctx.save();
        ctx.strokeStyle = hexWithAlpha(tenantBrand.primary, 0.16);
        ctx.lineWidth = 2.5;
        drawRoundedRect(ctx, 26, 26 + safeTop * 0.4, W - 52, H - 52 - safeTop * 0.4 - safeBottom * 0.4, 28);
        ctx.stroke();
        ctx.restore();
      } else if (styleId === 'oferta_relampago') {
        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, '#7F1D1D');
        bg.addColorStop(0.45, '#DC2626');
        bg.addColorStop(1, '#450A0A');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // Raios radiais de alto impacto
        ctx.save();
        ctx.translate(W / 2, H * 0.25);
        ctx.fillStyle = 'rgba(254, 240, 138, 0.08)';
        for (let i = 0; i < 18; i++) {
          const a1 = (i * Math.PI * 2) / 18;
          const a2 = a1 + Math.PI / 28;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a1) * 1800, Math.sin(a1) * 1800);
          ctx.lineTo(Math.cos(a2) * 1800, Math.sin(a2) * 1800);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      } else {
        // padrao (Clássico FarmaFlow)
        const bg = ctx.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, tenantBrand.primaryDark);
        bg.addColorStop(0.26, tenantBrand.primary);
        bg.addColorStop(1, mixHex(tenantBrand.primary, '#0F172A', 0.28));
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // Faixas diagonais sutis
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
        for (let i = -300; i < W + 700; i += 220) {
          ctx.beginPath();
          ctx.moveTo(i, 0);
          ctx.lineTo(i + 80, 0);
          ctx.lineTo(i - 460, H);
          ctx.lineTo(i - 540, H);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // =======================================================================
      // 2. CABEÇALHO DE CAMPANHA (ADAPTADO AO ESTILO + INDICADOR 1/3 NO CARROSSEL)
      // =======================================================================
      const headerH = isCarousel ? 268 : 244;
      const headerTop = safeTop;
      const cleanTitle = (bannerTitle.trim() || 'OFERTAS DA SEMANA').toUpperCase();
      const cleanSub = subTitle.trim();

      if (styleId === 'varejo_popular') {
        // Onda superior na cor primária da farmácia + filete amarelo
        ctx.save();
        const hdrEnd = headerTop + headerH;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(W, 0);
        ctx.lineTo(W, hdrEnd - 30);
        ctx.bezierCurveTo(W * 0.72, hdrEnd + 24, W * 0.28, hdrEnd - 44, 0, hdrEnd - 6);
        ctx.closePath();
        ctx.fillStyle = tenantBrand.accentYellow;
        ctx.fill();

        const hdrGrad = ctx.createLinearGradient(0, 0, W, hdrEnd);
        hdrGrad.addColorStop(0, tenantBrand.primary);
        hdrGrad.addColorStop(1, tenantBrand.primaryDark);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(W, 0);
        ctx.lineTo(W, hdrEnd - 42);
        ctx.bezierCurveTo(W * 0.72, hdrEnd + 12, W * 0.28, hdrEnd - 56, 0, hdrEnd - 18);
        ctx.closePath();
        ctx.fillStyle = hdrGrad;
        ctx.fill();

        // Faixa inclinada de alto impacto com o título da campanha
        const ribbonW = Math.min(W - 110, isCarousel ? 900 : 980);
        const ribbonH = isCarousel ? 96 : 92;
        const ribbonCy = headerTop + (isCarousel ? 104 : 96);

        ctx.save();
        ctx.translate(W / 2, ribbonCy);
        ctx.rotate(-0.028);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
        ctx.shadowBlur = 22;
        ctx.shadowOffsetY = 8;
        drawRoundedRect(ctx, -ribbonW / 2, -ribbonH / 2, ribbonW, ribbonH, 22);
        ctx.fillStyle = tenantBrand.ribbonRed;
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = tenantBrand.accentYellow;
        ctx.stroke();
        ctx.shadowColor = 'transparent';

        // Ajusta fonte para caber em 1 linha sem corte
        let titleSz = isCarousel ? 68 : 74;
        ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        while (titleSz > 36 && ctx.measureText(cleanTitle).width > ribbonW - 56) {
          titleSz -= 3;
          ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cleanTitle, 0, 3);
        ctx.restore();

        // Subtítulo amarelo legível abaixo da faixa
        if (cleanSub) {
          ctx.font = `800 ${isCarousel ? 24 : 25}px ${MARKETING_FONT_FAMILIES.body}`;
          const subLine = wrapCanvasText(ctx, cleanSub, W - 160, 1)[0] || cleanSub;
          ctx.fillStyle = '#FEF08A';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(subLine, W / 2, headerTop + headerH - (isCarousel ? 68 : 62));
        }
        ctx.restore();
      } else if (styleId === 'clean_perfumaria') {
        ctx.save();
        const storeKicker = (initialConfig.tenantName || 'FARMÁCIA').toUpperCase();
        ctx.fillStyle = tenantBrand.primary;
        ctx.font = `700 ${isCarousel ? 22 : 21}px ${MARKETING_FONT_FAMILIES.body}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(storeKicker, W / 2, headerTop + 42);

        let titleSz = isCarousel ? 58 : 64;
        ctx.font = `800 ${titleSz}px ${MARKETING_FONT_FAMILIES.display}`;
        while (titleSz > 32 && ctx.measureText(cleanTitle).width > W - 150) {
          titleSz -= 3;
          ctx.font = `800 ${titleSz}px ${MARKETING_FONT_FAMILIES.display}`;
        }
        ctx.fillStyle = '#0F172A';
        ctx.fillText(cleanTitle, W / 2, headerTop + 80);

        // Linha divisória editorial
        ctx.fillStyle = tenantBrand.primary;
        ctx.fillRect(W / 2 - 58, headerTop + 86 + titleSz + 10, 116, 4);

        if (cleanSub) {
          ctx.font = `600 ${isCarousel ? 23 : 22}px ${MARKETING_FONT_FAMILIES.body}`;
          const subLine = wrapCanvasText(ctx, cleanSub, W - 180, 1)[0] || cleanSub;
          ctx.fillStyle = '#475569';
          ctx.fillText(subLine, W / 2, headerTop + 86 + titleSz + 26);
        }
        ctx.restore();
      } else if (styleId === 'oferta_relampago') {
        ctx.save();
        const ribbonW = Math.min(W - 100, isCarousel ? 900 : 1000);
        const ribbonH = isCarousel ? 102 : 96;
        const ribbonCy = headerTop + (isCarousel ? 98 : 90);

        ctx.save();
        ctx.translate(W / 2, ribbonCy);
        ctx.rotate(-0.025);
        ctx.shadowColor = 'rgba(0,0,0,0.45)';
        ctx.shadowBlur = 24;
        ctx.shadowOffsetY = 10;
        drawRoundedRect(ctx, -ribbonW / 2, -ribbonH / 2, ribbonW, ribbonH, 20);
        ctx.fillStyle = '#111827';
        ctx.fill();
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#FACC15';
        ctx.stroke();
        ctx.shadowColor = 'transparent';

        let titleSz = isCarousel ? 70 : 76;
        ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        while (titleSz > 36 && ctx.measureText(cleanTitle).width > ribbonW - 56) {
          titleSz -= 3;
          ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        }
        ctx.fillStyle = '#FACC15';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cleanTitle, 0, 3);
        ctx.restore();

        if (cleanSub) {
          ctx.font = `800 ${isCarousel ? 24 : 25}px ${MARKETING_FONT_FAMILIES.body}`;
          const subLine = wrapCanvasText(ctx, cleanSub, W - 150, 1)[0] || cleanSub;
          const badgeW = Math.min(W - 120, ctx.measureText(subLine).width + 52);
          const badgeH = 44;
          const badgeY = headerTop + (isCarousel ? 172 : 162);
          drawRoundedRect(ctx, W / 2 - badgeW / 2, badgeY, badgeW, badgeH, 22);
          ctx.fillStyle = '#FACC15';
          ctx.fill();
          ctx.fillStyle = '#111827';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(subLine, W / 2, badgeY + badgeH / 2 + 1);
        }
        ctx.restore();
      } else {
        // padrao (Clássico FarmaFlow)
        ctx.save();
        // Pill superior
        const pillText = (initialConfig.tenantName || 'OFERTAS ESPECIAIS').toUpperCase();
        ctx.font = `800 20px ${MARKETING_FONT_FAMILIES.body}`;
        const pillW = Math.min(W - 220, ctx.measureText(pillText).width + 54);
        drawRoundedRect(ctx, W / 2 - pillW / 2, headerTop + 26, pillW, 38, 19);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, W / 2, headerTop + 46);

        // Título principal
        let titleSz = isCarousel ? 68 : 74;
        ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        while (titleSz > 36 && ctx.measureText(cleanTitle).width > W - 130) {
          titleSz -= 3;
          ctx.font = `900 ${titleSz}px ${MARKETING_FONT_FAMILIES.condensed}`;
        }
        ctx.shadowColor = 'rgba(0,0,0,0.38)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 6;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(cleanTitle, W / 2, headerTop + 122);
        ctx.shadowColor = 'transparent';

        if (cleanSub) {
          ctx.font = `800 ${isCarousel ? 23 : 24}px ${MARKETING_FONT_FAMILIES.body}`;
          const subLine = wrapCanvasText(ctx, cleanSub, W - 160, 1)[0] || cleanSub;
          const subW = Math.min(W - 140, ctx.measureText(subLine).width + 56);
          const subY = headerTop + 172;
          drawRoundedRect(ctx, W / 2 - subW / 2, subY, subW, 46, 14);
          ctx.fillStyle = tenantBrand.accentYellow;
          ctx.fill();
          ctx.fillStyle = '#0F172A';
          ctx.fillText(subLine, W / 2, subY + 24);
        }
        ctx.restore();
      }

      // Indicador de página no modo Carrossel (ex.: "1 / 3")
      if (isCarousel && totalPages > 1) {
        const badgeText = `PÁG ${pageIndex + 1}/${totalPages}`;
        ctx.save();
        ctx.font = `800 22px ${MARKETING_FONT_FAMILIES.body}`;
        const bw = ctx.measureText(badgeText).width + 36;
        const bh = 42;
        const bx = W - bw - 36;
        const by = headerTop + 16;
        drawRoundedRect(ctx, bx, by, bw, bh, 21);
        ctx.fillStyle = styleId === 'clean_perfumaria' ? tenantBrand.primary : '#0F172A';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = styleId === 'clean_perfumaria' ? '#FFFFFF' : '#FACC15';
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + bw / 2, by + bh / 2 + 1);
        ctx.restore();
      }

      // =======================================================================
      // 3. GRADE ADAPTATIVA INTELIGENTE (1 A 12 ITENS | 0 ESPAÇOS VAZIOS)
      // =======================================================================
      const validityBandH = showValidity && validityText.trim() ? 38 : 0;
      const footerBandH = (isCarousel ? 234 : 216) + validityBandH;
      const footerTopY = H - safeBottom - footerBandH;

      const gridPadX = isCarousel ? 42 : 44;
      const gridTopY = headerTop + headerH + (isCarousel ? 16 : 12);
      const gridBottomY = footerTopY - (isCarousel ? 22 : 18);
      const gridAvailW = W - gridPadX * 2;
      const gridAvailH = Math.max(320, gridBottomY - gridTopY);

      if (pageItems.length > 0) {
        // No carrossel: página de até 4 itens. Se tiver 4 itens sem hero nesta página -> 2x2 limpo!
        const pageHasHero = pageItems[0]?.isHighlight === true;
        const layout =
          isCarousel && pageItems.length === 4 && !pageHasHero
            ? {
                rows: [
                  { cols: 2, isFeaturedRow: false, heightWeight: 1 },
                  { cols: 2, isFeaturedRow: false, heightWeight: 1 },
                ],
                totalRows: 2,
                maxCols: 2,
                density: 'spacious' as const,
              }
            : computeAdaptiveFlyerLayout(pageItems.length, pageHasHero);

        const rowGap = layout.totalRows >= 4 ? 16 : 22;
        const colGap = layout.maxCols >= 4 ? 14 : layout.maxCols === 3 ? 18 : 22;
        const totalWeight = layout.rows.reduce((sum, r) => sum + r.heightWeight, 0);
        const usableH = gridAvailH - rowGap * Math.max(0, layout.totalRows - 1);

        let itemCursor = 0;
        let currentRowY = gridTopY;

        layout.rows.forEach((row) => {
          const rowH = Math.floor((usableH * row.heightWeight) / totalWeight);
          const countInRow = Math.min(row.cols, pageItems.length - itemCursor);
          if (countInRow <= 0) return;

          const cardW = Math.floor((gridAvailW - colGap * Math.max(0, countInRow - 1)) / countInRow);

          for (let c = 0; c < countInRow; c++) {
            const idx = itemCursor++;
            const product = pageItems[idx];
            const img = itemImgs[idx];
            const cardX = gridPadX + c * (cardW + colGap);
            const cardY = currentRowY;

            const isHorizontalHero = row.isFeaturedRow && countInRow === 1;
            drawFlyerProductCard({
              ctx,
              x: cardX,
              y: cardY,
              w: cardW,
              h: rowH,
              product,
              img,
              styleId,
              brand: tenantBrand,
              showOldPrice,
              isHorizontalHero,
              isExplicitHero: Boolean(product.isHighlight),
              density: layout.density,
            });
          }

          currentRowY += rowH + rowGap;
        });
      }

      // =======================================================================
      // 4. RODAPÉ MULTI-FILIAL + VALIDADE + QR CODE LOCAL (ZERO CORS)
      // =======================================================================
      drawFlyerFooter({
        ctx,
        w: W,
        h: H,
        footerTopY,
        safeBottom,
        styleId,
        brand: tenantBrand,
        logoImg,
        storeName: initialConfig.tenantName || 'Drogaria',
        footerInfo: effectiveFooter,
        validityText: showValidity ? validityText.trim() : '',
        qrCanvas: showQrCode ? qrCanvas : null,
      });
    },
    [
      initialConfig.logo,
      initialConfig.tenantName,
      baseFooterInfo,
      whatsappOverride,
      styleId,
      tenantBrand,
      bannerTitle,
      subTitle,
      showValidity,
      validityText,
      showOldPrice,
      showQrCode,
      resolvedStoreUrl,
    ]
  );

  // Re-renderiza preview sempre que qualquer estado relevante muda
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    setIsRendering(true);

    const pageItems = pages[currentPage] || [];
    renderFlyerPageToCanvas(canvas, pageItems, currentPage, pages.length, outputMode).finally(
      () => {
        if (active) setIsRendering(false);
      }
    );

    return () => {
      active = false;
    };
  }, [renderFlyerPageToCanvas, pages, currentPage, outputMode, fontsVersion, assetsVersion]);

  // ===========================================================================
  // EXPORTAÇÕES: PNG (ATUAL OU TODAS PÁGINAS), PDF A4 LIMPO E COMPARTILHAR
  // ===========================================================================

  const renderPageToBlobAndDataUrl = async (
    pageIdx: number
  ): Promise<{ blob: Blob; dataUrl: string }> => {
    await ensureMarketingFontsLoaded();
    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts) {
      await document.fonts.ready;
    }

    const offscreen = document.createElement('canvas');
    const pageItems = pages[pageIdx] || [];
    await renderFlyerPageToCanvas(offscreen, pageItems, pageIdx, pages.length, outputMode);

    const dataUrl = offscreen.toDataURL('image/png', 1.0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      offscreen.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('Falha ao gerar PNG do encarte.'));
      }, 'image/png', 1.0);
    });
    return { blob, dataUrl };
  };

  const buildSanitizedSlug = () =>
    (bannerTitle || 'encarte-ofertas')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '') || 'encarte';

  const triggerDownloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1800);
  };

  const handleDownloadCurrentPng = async () => {
    setIsExporting(true);
    setExportProgressLabel('Gerando PNG em alta resolução...');
    try {
      const { blob } = await renderPageToBlobAndDataUrl(currentPage);
      const slug = buildSanitizedSlug();
      const suffix =
        outputMode === 'carousel' && pages.length > 1
          ? `-status-pag-${currentPage + 1}-de-${pages.length}`
          : '';
      triggerDownloadBlob(blob, `encarte-${slug}${suffix}.png`);
      toast.success('PNG do encarte baixado com sucesso!');
    } catch (e: any) {
      toast.error('Erro ao exportar PNG do encarte', {
        description: e?.message || 'Tente novamente em instantes.',
      });
    } finally {
      setIsExporting(false);
      setExportProgressLabel('');
    }
  };

  const handleDownloadAllCarouselPngs = async () => {
    setIsExporting(true);
    try {
      const slug = buildSanitizedSlug();
      for (let i = 0; i < pages.length; i++) {
        setExportProgressLabel(`Exportando página ${i + 1} de ${pages.length}...`);
        const { blob } = await renderPageToBlobAndDataUrl(i);
        triggerDownloadBlob(blob, `encarte-${slug}-status-${i + 1}-de-${pages.length}.png`);
        if (i < pages.length - 1) {
          await new Promise((r) => window.setTimeout(r, 320));
        }
      }
      toast.success(`${pages.length} páginas do Carrossel baixadas em PNG!`);
    } catch (e: any) {
      toast.error('Erro ao baixar páginas do carrossel', {
        description: e?.message || 'Tente novamente.',
      });
    } finally {
      setIsExporting(false);
      setExportProgressLabel('');
    }
  };

  /**
   * Impressão / Salvar PDF A4 limpa via iframe dedicado (sem window.open e sem elementos do painel admin).
   */
  const handlePrintPdfA4 = async () => {
    setIsExporting(true);
    setExportProgressLabel('Preparando folha A4 para impressão / PDF...');
    try {
      const dataUrls: string[] = [];
      for (let i = 0; i < pages.length; i++) {
        const { dataUrl } = await renderPageToBlobAndDataUrl(i);
        dataUrls.push(dataUrl);
      }

      const existingFrame = document.getElementById('farmaflow-flyer-print-frame');
      if (existingFrame) existingFrame.remove();

      const iframe = document.createElement('iframe');
      iframe.id = 'farmaflow-flyer-print-frame';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.visibility = 'hidden';
      document.body.appendChild(iframe);

      const doc = iframe.contentWindow?.document;
      if (!doc) throw new Error('Não foi possível inicializar a visualização A4.');

      const pagesMarkup = dataUrls
        .map(
          (src, idx) =>
            `<div class="sheet"><img src="${src}" alt="Encarte página ${idx + 1}" /></div>`
        )
        .join('');

      doc.open();
      doc.write(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${(bannerTitle || 'Encarte de Ofertas').replace(/[<>&"]/g, '')} - A4</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 210mm; background: #ffffff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet {
      width: 210mm;
      height: 297mm;
      display: flex;
      align-items: center;
      justify-content: center;
      page-break-after: always;
      break-after: page;
      overflow: hidden;
      background: #ffffff;
    }
    .sheet:last-child { page-break-after: auto; break-after: auto; }
    .sheet img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
  </style>
</head>
<body>${pagesMarkup}</body>
</html>`);
      doc.close();

      // Aguarda carregamento das imagens embutidas no iframe antes de acionar print()
      await new Promise<void>((resolve) => {
        const imgs = Array.from(doc.querySelectorAll('img'));
        let remaining = imgs.length;
        if (remaining === 0) {
          resolve();
          return;
        }
        const done = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
        };
        imgs.forEach((img) => {
          if (img.complete) done();
          else {
            img.onload = done;
            img.onerror = done;
          }
        });
        window.setTimeout(resolve, 1500);
      });

      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();

      window.setTimeout(() => {
        iframe.remove();
      }, 60000);
    } catch (e: any) {
      toast.error('Erro ao preparar impressão A4', {
        description: e?.message || 'Tente novamente.',
      });
    } finally {
      setIsExporting(false);
      setExportProgressLabel('');
    }
  };

  const handleShareWhatsApp = async () => {
    setIsExporting(true);
    setExportProgressLabel('Preparando arte para WhatsApp...');
    try {
      const { blob } = await renderPageToBlobAndDataUrl(currentPage);
      const slug = buildSanitizedSlug();
      const file = new File([blob], `encarte-${slug}.png`, { type: 'image/png' });
      const storeName = (initialConfig.tenantName || 'NOSSA FARMÁCIA').toUpperCase();
      const shareText = `💊 ${bannerTitle.toUpperCase()} — ${storeName}\n\n${subTitle}\n\n🛒 Peça direto pelo nosso catálogo online:\n${resolvedStoreUrl}`;

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            files: [file],
            title: bannerTitle,
            text: shareText,
          });
          return;
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
        }
      }

      // Fallback desktop seguro (sem window.open): baixa PNG + copia texto pronto para colar no WhatsApp
      triggerDownloadBlob(blob, file.name);
      try {
        await navigator.clipboard.writeText(shareText);
        toast.success('PNG baixado e texto de divulgação copiado!', {
          description: 'Cole a legenda e anexe a imagem no seu grupo ou Status do WhatsApp.',
        });
      } catch {
        toast.success('PNG baixado! Pronto para enviar no WhatsApp.');
      }
    } catch (e: any) {
      toast.error('Erro ao preparar compartilhamento', {
        description: e?.message || 'Tente novamente.',
      });
    } finally {
      setIsExporting(false);
      setExportProgressLabel('');
    }
  };

  // ===========================================================================
  // INTERFACE DO ESTÚDIO DE ENCARTES
  // ===========================================================================

  return (
    <div className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white w-full max-w-[1440px] rounded-3xl shadow-2xl flex flex-col lg:flex-row h-[95vh] max-h-[95vh] overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-200">
        {/* COLUNA ESQUERDA: CONTROLES DO ENCARTE */}
        <div className="w-full lg:w-[440px] xl:w-[470px] flex flex-col border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/70 max-h-[45vh] lg:max-h-full shrink-0">
          {/* Header do painel */}
          <div className="px-5 py-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
            <div>
              <h3 className="text-lg font-black text-slate-900 tracking-tight leading-tight">
                Estúdio de Encartes
              </h3>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                {products.length} {products.length === 1 ? 'produto selecionado' : 'produtos selecionados'} · {initialConfig.tenantName}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
              aria-label="Fechar Gerador de Encartes"
            >
              <X size={20} />
            </button>
          </div>

          {/* Área rolável de configurações */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar">
            {/* 1. SELETOR DE ESTILOS (COMPARTILHADO COM STORIES + SALVO POR FILIAL) */}
            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <Sparkles size={14} className="text-amber-500" />
                  Estilo Visual
                </label>
                <span className="text-[11px] font-medium text-slate-400">Salvo para esta filial</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {MARKETING_STYLE_LIST.map((style) => {
                  const active = styleId === style.id;
                  const swatches = style.getPreviewSwatches(tenantBrand);
                  return (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() => handleSelectStyle(style.id)}
                      className={`text-left p-2.5 rounded-xl border-2 transition-all relative ${
                        active
                          ? 'border-blue-600 bg-blue-50/50 shadow-sm'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <div className="flex items-center gap-1">
                          {swatches.map((hex, i) => (
                            <span
                              key={i}
                              className="w-3.5 h-3.5 rounded-full border border-black/10 inline-block"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                        {active && (
                          <span className="w-4 h-4 rounded-full bg-blue-600 text-white flex items-center justify-center">
                            <Check size={10} strokeWidth={3} />
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-black text-slate-900 leading-tight">{style.name}</p>
                      <p className="text-[10px] text-slate-500 leading-snug mt-0.5 line-clamp-1">
                        {style.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2. MODO DE SAÍDA: FOLHA COMPLETA VS CARROSSEL STATUS (4/PÁGINA) */}
            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2.5">
              <label className="text-xs font-extrabold uppercase tracking-wider text-slate-600 block">
                Modo de Saída
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOutputMode('full');
                    setCurrentPage(0);
                  }}
                  className={`p-2.5 rounded-xl border-2 text-left transition-all ${
                    outputMode === 'full'
                      ? 'border-blue-600 bg-blue-50/60'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-extrabold text-xs text-slate-900">
                    <FileText size={14} className={outputMode === 'full' ? 'text-blue-600' : 'text-slate-500'} />
                    Folha Única (A4)
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    Todos os {products.length} itens juntos
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOutputMode('carousel');
                    setCurrentPage(0);
                  }}
                  className={`p-2.5 rounded-xl border-2 text-left transition-all ${
                    outputMode === 'carousel'
                      ? 'border-blue-600 bg-blue-50/60'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-extrabold text-xs text-slate-900">
                    <Layers size={14} className={outputMode === 'carousel' ? 'text-blue-600' : 'text-slate-500'} />
                    Carrossel Status
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    4 por página ({Math.max(1, Math.ceil(products.length / 4))} {Math.ceil(products.length / 4) === 1 ? 'pág' : 'págs'} · 9:16)
                  </p>
                </button>
              </div>
            </section>

            {/* 3. CABEÇALHO DE CAMPANHA + VALIDADE */}
            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
              <label className="text-xs font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Tag size={13} className="text-blue-600" />
                Campanha &amp; Validade
              </label>

              {/* Chips 1-clique */}
              <div className="flex flex-wrap gap-1.5">
                {FLYER_CAMPAIGN_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBannerTitle(preset)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-extrabold border transition-colors ${
                      bannerTitle.trim().toUpperCase() === preset
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  Título principal do encarte
                </label>
                <input
                  type="text"
                  value={bannerTitle}
                  onChange={(e) => setBannerTitle(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold text-slate-900 focus:bg-white focus:border-blue-500 outline-none"
                  placeholder="Ex: OFERTAS DA SEMANA"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  Subtítulo / chamada curta
                </label>
                <input
                  type="text"
                  value={subTitle}
                  onChange={(e) => setSubTitle(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 focus:bg-white focus:border-blue-500 outline-none"
                  placeholder="Saúde e economia todos os dias!"
                />
              </div>

              {/* Validade com toggle */}
              <div className="pt-1 border-t border-slate-100 space-y-2">
                <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <CalendarClock size={14} className="text-slate-500" />
                    Exibir validade no rodapé
                  </span>
                  <input
                    type="checkbox"
                    checked={showValidity}
                    onChange={(e) => setShowValidity(e.target.checked)}
                    className="w-4 h-4 rounded accent-blue-600"
                  />
                </label>
                {showValidity && (
                  <input
                    type="text"
                    value={validityText}
                    onChange={(e) => setValidityText(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 focus:bg-white focus:border-blue-500 outline-none"
                    placeholder="Ofertas válidas até DD/MM ou enquanto durarem os estoques"
                  />
                )}
              </div>

              {/* WhatsApp da filial (editável se desejar) */}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  WhatsApp exibido no rodapé
                </label>
                <input
                  type="text"
                  value={whatsappOverride}
                  onChange={(e) => setWhatsappOverride(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-800 focus:bg-white focus:border-blue-500 outline-none"
                  placeholder="(00) 00000-0000"
                />
              </div>
            </section>

            {/* 4. OPÇÕES GLOBAIS (DE/POR + QR CODE DO CATÁLOGO) */}
            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2.5">
              <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                <div>
                  <p className="text-xs font-bold text-slate-800">Mostrar preço "De / Por"</p>
                  <p className="text-[10px] text-slate-500">
                    Exibe o preço original riscado nos itens em promoção
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={showOldPrice}
                  onChange={(e) => setShowOldPrice(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-600 shrink-0"
                />
              </label>

              <div className="border-t border-slate-100 pt-2.5">
                <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                  <div className="flex items-start gap-2">
                    <QrCode size={16} className="text-blue-600 mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs font-bold text-slate-800">
                        Incluir QR Code do Catálogo
                      </p>
                      <p className="text-[10px] text-slate-500">
                        Gerado localmente com legenda "Peça pelo Catálogo"
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={showQrCode}
                    onChange={(e) => setShowQrCode(e.target.checked)}
                    className="w-4 h-4 rounded accent-blue-600 shrink-0"
                  />
                </label>
              </div>
            </section>

            {/* 5. PRODUTOS: HERO (ESTRELA) + REORDENAÇÃO ↑/↓ + EDIÇÃO LOCAL DE NOME */}
            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                  Itens do Encarte ({products.length})
                </label>
                <span className="text-[10px] font-bold text-amber-600">
                  {hasHeroProduct ? '★ 1 Destaque Hero ativo' : 'Clique ★ p/ Oferta Principal'}
                </span>
              </div>

              <div className="space-y-2">
                {products.map((p, idx) => {
                  const pricing = resolveFlyerProductPricing(p);
                  return (
                    <div
                      key={p.id}
                      className={`rounded-xl border p-2.5 transition-all ${
                        p.isHighlight
                          ? 'border-amber-400 bg-amber-50/50'
                          : 'border-slate-200 bg-slate-50/50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {/* Reordenação ↑ / ↓ */}
                        <div className="flex flex-col gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleMoveProduct(idx, -1)}
                            disabled={idx === 0}
                            className="p-0.5 rounded text-slate-500 hover:bg-slate-200 disabled:opacity-25"
                            title="Mover para cima"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveProduct(idx, 1)}
                            disabled={idx === products.length - 1}
                            className="p-0.5 rounded text-slate-500 hover:bg-slate-200 disabled:opacity-25"
                            title="Mover para baixo"
                          >
                            <ArrowDown size={12} />
                          </button>
                        </div>

                        {/* Miniatura */}
                        <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                          {p.image ? (
                            <img
                              src={p.image}
                              alt={p.customDisplayName || p.name}
                              className="w-full h-full object-contain"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <span className="text-[9px] font-bold text-slate-400">IMG</span>
                          )}
                        </div>

                        {/* Nome limpo editável localmente + preço */}
                        <div className="flex-1 min-w-0">
                          <input
                            type="text"
                            value={p.customDisplayName ?? p.name}
                            onChange={(e) => handleCustomNameChange(p.id, e.target.value)}
                            className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-900 focus:border-blue-500 outline-none"
                            title="Edita apenas o texto exibido neste encarte"
                          />
                          <div className="flex items-center gap-2 mt-1 flex-wrap">
                            {showOldPrice && pricing.hasDiscount && (
                              <span className="text-[10px] text-slate-400 line-through font-semibold">
                                De R$ {formatBRL(pricing.baseOriginalPrice)}
                              </span>
                            )}
                            <span className="text-[11px] font-black text-emerald-700">
                              R$ {formatBRL(pricing.finalPrice)}
                            </span>
                            {pricing.hasDiscount && pricing.discountPercent >= 3 && (
                              <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                                -{pricing.discountPercent}%
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Estrela Hero (Oferta Principal — 1 por encarte) */}
                        <button
                          type="button"
                          onClick={() => handleToggleHero(p.id)}
                          className={`p-2 rounded-xl border transition-all shrink-0 ${
                            p.isHighlight
                              ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-sm'
                              : 'bg-white border-slate-200 text-slate-400 hover:text-amber-500 hover:border-amber-300'
                          }`}
                          title={
                            p.isHighlight
                              ? 'Remover Destaque Hero'
                              : 'Definir como Oferta Principal (Hero no topo)'
                          }
                        >
                          <Star size={15} fill={p.isHighlight ? 'currentColor' : 'none'} />
                        </button>
                      </div>

                      {/* Selo opcional (ex: Leve 3 Pague 2) */}
                      {(p.isHighlight || p.badgeText) && (
                        <div className="mt-2 pl-7">
                          <input
                            type="text"
                            value={p.badgeText || ''}
                            onChange={(e) => handleBadgeChange(p.id, e.target.value)}
                            placeholder="Selo opcional (ex: Leve 3 Pague 2, Só Hoje)"
                            className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-slate-700 focus:border-blue-500 outline-none"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>

        {/* COLUNA DIREITA: PRÉVIA EM TEMPO REAL + EXPORTAÇÕES */}
        <div className="flex-1 flex flex-col bg-slate-100 min-w-0 overflow-hidden">
          {/* Barra superior da prévia */}
          <div className="px-5 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 text-xs font-bold text-slate-600">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800">
                {outputMode === 'carousel'
                  ? `Carrossel Status · ${CAROUSEL_W}×${CAROUSEL_H}px (9:16)`
                  : `Folha A4 · ${FULL_SHEET_W}×${FULL_SHEET_H}px`}
              </span>
              {isRendering && (
                <span className="inline-flex items-center gap-1 text-blue-600">
                  <Loader2 size={13} className="animate-spin" />
                  Atualizando...
                </span>
              )}
            </div>

            {/* Navegação de páginas no modo Carrossel */}
            {outputMode === 'carousel' && pages.length > 1 && (
              <div className="flex items-center gap-2 bg-slate-100 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
                  disabled={currentPage === 0}
                  className="p-1.5 rounded-lg bg-white text-slate-700 hover:text-slate-950 disabled:opacity-40 shadow-sm"
                  aria-label="Página anterior"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="px-2.5 text-xs font-black text-slate-800">
                  Página {currentPage + 1} / {pages.length}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(pages.length - 1, p + 1))}
                  disabled={currentPage >= pages.length - 1}
                  className="p-1.5 rounded-lg bg-white text-slate-700 hover:text-slate-950 disabled:opacity-40 shadow-sm"
                  aria-label="Próxima página"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
          </div>

          {/* Palco da Prévia Canvas */}
          <div className="flex-1 overflow-auto p-4 sm:p-6 flex items-center justify-center custom-scrollbar">
            <div
              className={`relative shadow-2xl overflow-hidden bg-white border border-slate-300/80 ${
                outputMode === 'carousel'
                  ? 'w-full max-w-[360px] rounded-[1.8rem] ring-8 ring-slate-900'
                  : 'w-full max-w-[540px] rounded-xl'
              }`}
            >
              <canvas
                ref={canvasRef}
                width={canvasDims.width}
                height={canvasDims.height}
                className={`w-full h-auto block ${canvasDims.aspectClass}`}
              />
            </div>
          </div>

          {/* Barra inferior de Exportação */}
          <div className="px-4 sm:px-6 py-3.5 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
            <div className="text-xs font-semibold text-slate-500">
              {exportProgressLabel ? (
                <span className="inline-flex items-center gap-2 text-blue-700 font-bold">
                  <Loader2 size={14} className="animate-spin" />
                  {exportProgressLabel}
                </span>
              ) : (
                <span>Exportação em alta nitidez (PNG e PDF A4)</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePrintPdfA4}
                disabled={isExporting}
                className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 text-xs font-extrabold inline-flex items-center gap-2 transition-colors disabled:opacity-50"
              >
                <Printer size={15} />
                Imprimir / PDF A4
              </button>

              {outputMode === 'carousel' && pages.length > 1 ? (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadCurrentPng}
                    disabled={isExporting}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-extrabold inline-flex items-center gap-2 transition-colors disabled:opacity-50"
                  >
                    <Download size={15} />
                    Baixar Pág. {currentPage + 1} (PNG)
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadAllCarouselPngs}
                    disabled={isExporting}
                    className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow-sm transition-colors disabled:opacity-50"
                  >
                    <Layers size={15} />
                    Baixar Todas ({pages.length} PNGs)
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadCurrentPng}
                  disabled={isExporting}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-extrabold inline-flex items-center gap-2 shadow-sm transition-colors disabled:opacity-50"
                >
                  <Download size={15} />
                  Baixar PNG
                </button>
              )}

              <button
                type="button"
                onClick={handleShareWhatsApp}
                disabled={isExporting}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow-sm transition-colors disabled:opacity-50"
              >
                <Share2 size={15} />
                WhatsApp
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// =============================================================================
// RENDERIZADOR DE CARD DE PRODUTO (REGRA DE OURO: ZERO SOBREPOSIÇÃO EM 1–12 ITENS)
// =============================================================================

interface DrawFlyerCardParams {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  w: number;
  h: number;
  product: FlyerProduct;
  img: HTMLImageElement | null;
  styleId: MarketingStyleId;
  brand: TenantBrandPalette;
  showOldPrice: boolean;
  isHorizontalHero: boolean;
  isExplicitHero: boolean;
  density: 'showcase' | 'spacious' | 'medium' | 'compact';
}

const drawFlyerProductCard = ({
  ctx,
  x,
  y,
  w,
  h,
  product,
  img,
  styleId,
  brand,
  showOldPrice,
  isHorizontalHero,
  isExplicitHero,
  density,
}: DrawFlyerCardParams) => {
  const pricing = resolveFlyerProductPricing(product);
  const displayName = (product.customDisplayName || product.name || 'Produto').trim();
  const hasDiscountOld = showOldPrice && pricing.hasDiscount;
  const discountTag =
    pricing.hasDiscount && pricing.discountPercent >= 3
      ? `-${pricing.discountPercent}% OFF`
      : '';
  const customBadge = product.badgeText?.trim() || '';
  const showTopRibbon = isExplicitHero || Boolean(customBadge);
  const ribbonLabel = isExplicitHero
    ? customBadge
      ? `★ OFERTA PRINCIPAL · ${customBadge.toUpperCase()}`
      : '★ OFERTA PRINCIPAL'
    : customBadge.toUpperCase();

  // 1. Corpo do card adaptado ao estilo
  const radius = h >= 360 ? 26 : 20;
  ctx.save();
  ctx.shadowColor =
    styleId === 'clean_perfumaria'
      ? 'rgba(15, 23, 42, 0.08)'
      : 'rgba(15, 23, 42, 0.22)';
  ctx.shadowBlur = styleId === 'clean_perfumaria' ? 18 : 22;
  ctx.shadowOffsetY = styleId === 'clean_perfumaria' ? 6 : 8;
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Borda do card
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  if (isExplicitHero) {
    ctx.lineWidth = 4;
    ctx.strokeStyle = styleId === 'clean_perfumaria' ? brand.primary : '#FACC15';
  } else if (styleId === 'oferta_relampago') {
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#FACC15';
  } else if (styleId === 'clean_perfumaria') {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = hexWithAlpha(brand.primary, 0.16);
  } else {
    ctx.lineWidth = 2;
    ctx.strokeStyle = hexWithAlpha(brand.primary, 0.14);
  }
  ctx.stroke();
  ctx.restore();

  // Faixa superior opcional dentro do card (Hero ou badge customizado como Leve 3 Pague 2)
  const topRibbonH = showTopRibbon ? Math.max(26, Math.min(36, Math.round(h * 0.11))) : 0;
  if (showTopRibbon) {
    ctx.save();
    drawRoundedRect(ctx, x, y, w, h, radius);
    ctx.clip();
    ctx.fillStyle = isExplicitHero
      ? styleId === 'clean_perfumaria'
        ? brand.primary
        : brand.ribbonRed
      : brand.primary;
    ctx.fillRect(x, y, w, topRibbonH);

    ctx.fillStyle = '#FFFFFF';
    const rbFont = Math.max(12, Math.min(18, Math.round(topRibbonH * 0.54)));
    ctx.font = `800 ${rbFont}px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const clippedRibbon = wrapCanvasText(ctx, ribbonLabel, w - 28, 1)[0] || ribbonLabel;
    ctx.fillText(clippedRibbon, x + w / 2, y + topRibbonH / 2 + 1);
    ctx.restore();
  }

  const innerPad = Math.max(12, Math.min(22, Math.round(Math.min(w, h) * 0.055)));
  const contentTop = y + topRibbonH + innerPad;
  const contentBottom = y + h - innerPad;
  const contentH = Math.max(80, contentBottom - contentTop);

  // ===========================================================================
  // LAYOUT HORIZONTAL (CARD DESTAQUE / HERO DE LARGURA INTEIRA)
  // ===========================================================================
  if (isHorizontalHero) {
    const imgColW = Math.round(w * 0.42);
    const imgBoxX = x + innerPad;
    const imgBoxY = contentTop;
    const imgBoxH = contentH;

    if (img) {
      drawImageContained(ctx, img, imgBoxX, imgBoxY, imgColW - innerPad, imgBoxH, 8);
    } else {
      drawFallbackProductBox(ctx, imgBoxX, imgBoxY, imgColW - innerPad, imgBoxH, brand.primary);
    }

    // Badge % OFF no canto superior direito da área da imagem
    if (discountTag && !(isExplicitHero && customBadge.includes('%'))) {
      drawCornerDiscountBadge(ctx, imgBoxX + 4, imgBoxY + 4, discountTag, styleId, brand, h >= 360);
    }

    // Coluna direita: Título (máx 2 linhas) + Preço com espaçamento explícito
    const rightX = x + imgColW + 10;
    const rightW = w - imgColW - innerPad - 16;
    const rightCx = rightX + rightW / 2;

    const titleSz = Math.max(22, Math.min(40, Math.round(contentH * 0.135)));
    const titleLH = Math.round(titleSz * 1.18);

    ctx.save();
    ctx.font = `800 ${titleSz}px ${MARKETING_FONT_FAMILIES.body}`;
    const titleLines = wrapCanvasText(ctx, displayName, rightW - 12, 2);
    const titleBlockH = titleLines.length * titleLH;
    ctx.restore();

    const titleToPriceGap = Math.max(14, Math.round(contentH * 0.06));
    const maxPriceZoneH = Math.max(96, contentH - titleBlockH - titleToPriceGap);
    const priceZoneH = Math.min(maxPriceZoneH, Math.round(contentH * 0.62));
    const totalRightStackH = titleBlockH + titleToPriceGap + priceZoneH;
    const rightStartY = contentTop + Math.max(0, Math.floor((contentH - totalRightStackH) / 2));

    // Desenha Título
    ctx.save();
    ctx.fillStyle = '#0F172A';
    ctx.font = `800 ${titleSz}px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    titleLines.forEach((line, i) => {
      ctx.fillText(line, rightCx, rightStartY + i * titleLH);
    });
    ctx.restore();

    // Desenha Bloco de Preço (zero colisão garantida)
    drawCardPriceBlock({
      ctx,
      boxX: rightX + 6,
      boxY: rightStartY + titleBlockH + titleToPriceGap,
      boxW: rightW - 12,
      boxH: priceZoneH,
      pricing,
      showOldPrice: hasDiscountOld,
      styleId,
      brand,
      isHero: true,
    });
    return;
  }

  // ===========================================================================
  // LAYOUT VERTICAL (CARDS DA GRADE 2x2, 2x3, 2x4, 3x3, 3x4)
  // ===========================================================================
  // Particionamento matemático estrito: [Imagem] -> [gap] -> [Título 2 linhas] -> [gap] -> [Preço]
  const titleSz =
    density === 'spacious'
      ? Math.max(18, Math.min(28, Math.round(w * 0.056)))
      : density === 'medium'
      ? Math.max(16, Math.min(23, Math.round(w * 0.055)))
      : Math.max(14, Math.min(19, Math.round(w * 0.056)));
  const titleLH = Math.round(titleSz * 1.18);
  const titleBlockH = titleLH * 2; // reserva sempre espaço estável para até 2 linhas

  const priceZoneRatio =
    styleId === 'varejo_popular'
      ? hasDiscountOld
        ? 0.37
        : 0.33
      : hasDiscountOld
      ? 0.32
      : 0.27;
  const priceZoneH = Math.max(
    hasDiscountOld ? 84 : 68,
    Math.min(Math.round(contentH * priceZoneRatio), 178)
  );

  const gapImgToTitle = Math.max(8, Math.round(contentH * 0.028));
  const gapTitleToPrice = Math.max(8, Math.round(contentH * 0.032));

  const imgZoneH = Math.max(
    56,
    contentH - titleBlockH - priceZoneH - gapImgToTitle - gapTitleToPrice
  );

  // 1. Imagem do produto
  const imgX = x + innerPad;
  const imgY = contentTop;
  const imgW = w - innerPad * 2;
  if (img) {
    drawImageContained(ctx, img, imgX, imgY, imgW, imgZoneH, 4);
  } else {
    drawFallbackProductBox(ctx, imgX, imgY, imgW, imgZoneH, brand.primary);
  }

  // Badge % OFF no canto superior direito da foto (nunca sobrepõe título)
  if (discountTag) {
    drawCornerDiscountBadge(
      ctx,
      x + w - innerPad - (w >= 340 ? 96 : 80),
      imgY,
      discountTag,
      styleId,
      brand,
      w >= 360
    );
  }

  // 2. Título do produto (máx 2 linhas limpas, verticalmente centralizado na sua zona)
  const titleZoneTop = imgY + imgZoneH + gapImgToTitle;
  ctx.save();
  ctx.fillStyle = '#0F172A';
  ctx.font = `800 ${titleSz}px ${MARKETING_FONT_FAMILIES.body}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const lines = wrapCanvasText(ctx, displayName, w - innerPad * 2, 2);
  const actualTitleH = lines.length * titleLH;
  const titleStartY = titleZoneTop + Math.max(0, Math.floor((titleBlockH - actualTitleH) / 2));
  lines.forEach((line, i) => {
    ctx.fillText(line, x + w / 2, titleStartY + i * titleLH);
  });
  ctx.restore();

  // 3. Zona de Preço (isolada abaixo do título — ZERO sobreposição)
  const priceZoneTop = titleZoneTop + titleBlockH + gapTitleToPrice;
  drawCardPriceBlock({
    ctx,
    boxX: x + innerPad,
    boxY: priceZoneTop,
    boxW: w - innerPad * 2,
    boxH: Math.max(60, contentBottom - priceZoneTop),
    pricing,
    showOldPrice: hasDiscountOld,
    styleId,
    brand,
    isHero: false,
  });
};

const drawCornerDiscountBadge = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  styleId: MarketingStyleId,
  brand: TenantBrandPalette,
  large: boolean
) => {
  ctx.save();
  const bw = large ? 96 : 80;
  const bh = large ? 32 : 26;
  drawRoundedRect(ctx, x, y, bw, bh, bh / 2);
  ctx.fillStyle =
    styleId === 'oferta_relampago'
      ? '#111827'
      : styleId === 'clean_perfumaria'
      ? brand.primary
      : brand.ribbonRed;
  ctx.fill();
  if (styleId === 'oferta_relampago') {
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FACC15';
    ctx.stroke();
  }
  ctx.fillStyle = styleId === 'oferta_relampago' ? '#FACC15' : '#FFFFFF';
  ctx.font = `900 ${large ? 15 : 13}px ${MARKETING_FONT_FAMILIES.condensed}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + bw / 2, y + bh / 2 + 1);
  ctx.restore();
};

/**
 * Desenha o bloco de preço (De R$ + Por R$) dentro de [boxX, boxY, boxW, boxH]
 * usando cursor vertical explícito (textBaseline = 'top') garantindo 0 sobreposição nos 4 estilos.
 */
const drawCardPriceBlock = ({
  ctx,
  boxX,
  boxY,
  boxW,
  boxH,
  pricing,
  showOldPrice,
  styleId,
  brand,
  isHero,
}: {
  ctx: CanvasRenderingContext2D;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  pricing: ReturnType<typeof resolveFlyerProductPricing>;
  showOldPrice: boolean;
  styleId: MarketingStyleId;
  brand: TenantBrandPalette;
  isHero: boolean;
}) => {
  const cx = boxX + boxW / 2;

  // === VAREJO POPULAR: Pílula "De R$" acima + Estrela Amarela vibrante abaixo ===
  if (styleId === 'varejo_popular') {
    let cursorY = boxY;
    let availStarH = boxH;

    if (showOldPrice) {
      const oldSz = Math.max(12, Math.min(20, Math.round(boxH * 0.145)));
      const pillH = oldSz + 10;
      const gapBelowPill = Math.max(6, Math.round(boxH * 0.05));
      const oldTxt = `De R$ ${formatBRL(pricing.baseOriginalPrice)}`;

      ctx.save();
      ctx.font = `800 ${oldSz}px ${MARKETING_FONT_FAMILIES.body}`;
      const tw = ctx.measureText(oldTxt).width;
      const pillW = Math.min(boxW - 8, tw + 24);
      drawRoundedRect(ctx, cx - pillW / 2, cursorY, pillW, pillH, pillH / 2);
      ctx.fillStyle = '#FEF2F2';
      ctx.fill();
      ctx.strokeStyle = hexWithAlpha(brand.ribbonRed, 0.45);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const ty = cursorY + 5;
      ctx.fillText(oldTxt, cx, ty);

      const strikeY = ty + Math.round(oldSz * 0.52);
      ctx.strokeStyle = brand.ribbonRed;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - tw / 2 - 3, strikeY);
      ctx.lineTo(cx + tw / 2 + 3, strikeY);
      ctx.stroke();
      ctx.restore();

      cursorY += pillH + gapBelowPill;
      availStarH = Math.max(54, boxY + boxH - cursorY);
    }

    const starRy = Math.max(28, Math.min(isHero ? 74 : 58, Math.floor(availStarH / 2) - 4));
    const starRx = Math.min(
      Math.floor(boxW / 2) - 6,
      Math.round(starRy * (isHero ? 1.72 : 1.52))
    );
    const starCy = cursorY + Math.floor(availStarH / 2);

    drawCompactStarburstPrice(ctx, cx, starCy, starRx, starRy, pricing.finalPrice, brand);
    return;
  }

  // === CLEAN PERFUMARIA / PADRÃO / OFERTA RELÂMPAGO (Cursor vertical explícito) ===
  const isFlash = styleId === 'oferta_relampago';
  const isClean = styleId === 'clean_perfumaria';

  // Fundo do box de preço
  if (!isClean) {
    ctx.save();
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 16);
    ctx.fillStyle = isFlash
      ? '#111827'
      : isHero
      ? '#ECFDF5'
      : mixHex(brand.primary, '#FFFFFF', 0.92);
    ctx.fill();
    ctx.lineWidth = isFlash ? 2 : 1.5;
    ctx.strokeStyle = isFlash
      ? '#FACC15'
      : isHero
      ? '#86EFAC'
      : hexWithAlpha(brand.primary, 0.2);
    ctx.stroke();
    ctx.restore();
  }

  const innerPadV = isClean ? 2 : Math.max(8, Math.round(boxH * 0.1));
  const usableH = Math.max(46, boxH - innerPadV * 2);

  const oldSz = showOldPrice
    ? Math.max(12, Math.min(isHero ? 22 : 18, Math.round(usableH * 0.21)))
    : 0;
  const oldToMainGap = showOldPrice ? Math.max(8, Math.round(usableH * 0.12)) : 0;
  const remainingForMain = usableH - oldSz - oldToMainGap;
  const mainSz = Math.max(
    22,
    Math.min(isHero ? 68 : 54, Math.floor(remainingForMain * 0.94))
  );

  const totalContentH = (showOldPrice ? oldSz + oldToMainGap : 0) + mainSz;
  let cursorY = boxY + Math.max(innerPadV, Math.floor((boxH - totalContentH) / 2));

  // 1. Linha "De R$" riscada (textBaseline = 'top')
  if (showOldPrice) {
    const oldTxt = `De R$ ${formatBRL(pricing.baseOriginalPrice)}`;
    ctx.save();
    ctx.fillStyle = isFlash ? '#CBD5E1' : '#64748B';
    ctx.font = `700 ${oldSz}px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(oldTxt, cx, cursorY);

    const ow = ctx.measureText(oldTxt).width;
    const strikeY = cursorY + Math.round(oldSz * 0.54);
    ctx.strokeStyle = isFlash ? '#EF4444' : '#94A3B8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - ow / 2 - 4, strikeY);
    ctx.lineTo(cx + ow / 2 + 4, strikeY);
    ctx.stroke();
    ctx.restore();

    cursorY += oldSz + oldToMainGap;
  }

  // 2. Preço Principal desenhado ESTRITAMENTE ABAIXO de cursorY
  const fontFam = isFlash
    ? MARKETING_FONT_FAMILIES.condensed
    : isClean
    ? MARKETING_FONT_FAMILIES.display
    : MARKETING_FONT_FAMILIES.condensed;
  const mainColor = isFlash
    ? '#FACC15'
    : isClean
    ? brand.primaryDark
    : pricing.hasDiscount
    ? '#DC2626'
    : '#0F172A';
  const prefixColor = isFlash ? '#FFFFFF' : mainColor;

  drawMainPriceTopAligned(
    ctx,
    cx,
    cursorY,
    pricing.finalPrice,
    mainSz,
    fontFam,
    mainColor,
    'R$ ',
    prefixColor,
    boxW - 18
  );
};

// =============================================================================
// RENDERIZADOR DO RODAPÉ MULTI-FILIAL + QR CODE LOCAL
// =============================================================================

interface DrawFlyerFooterParams {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  footerTopY: number;
  safeBottom: number;
  styleId: MarketingStyleId;
  brand: TenantBrandPalette;
  logoImg: HTMLImageElement | null;
  storeName: string;
  footerInfo: TenantFooterInfo;
  validityText: string;
  qrCanvas: HTMLCanvasElement | null;
}

const drawFlyerFooter = ({
  ctx,
  w,
  h,
  footerTopY,
  safeBottom,
  styleId,
  brand,
  logoImg,
  storeName,
  footerInfo,
  validityText,
  qrCanvas,
}: DrawFlyerFooterParams) => {
  const isLightFooter = styleId === 'clean_perfumaria' || styleId === 'padrao';
  const isCurved = styleId === 'varejo_popular' || styleId === 'oferta_relampago';

  ctx.save();

  // 1. Fundo do rodapé
  if (isCurved) {
    ctx.beginPath();
    ctx.moveTo(0, footerTopY + 18);
    ctx.bezierCurveTo(w * 0.28, footerTopY - 24, w * 0.72, footerTopY + 36, w, footerTopY - 8);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = brand.accentYellow;
    ctx.fill();

    const grad = ctx.createLinearGradient(0, footerTopY, w, h);
    grad.addColorStop(0, styleId === 'oferta_relampago' ? '#111827' : brand.primary);
    grad.addColorStop(1, styleId === 'oferta_relampago' ? '#090D16' : brand.primaryDark);
    ctx.beginPath();
    ctx.moveTo(0, footerTopY + 30);
    ctx.bezierCurveTo(w * 0.28, footerTopY - 12, w * 0.72, footerTopY + 48, w, footerTopY + 4);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, footerTopY + 6, w, h - (footerTopY + 6));
    ctx.fillStyle = brand.primary;
    ctx.fillRect(0, footerTopY + 6, w, 5);
  }

  const mainTextColor = isLightFooter ? '#0F172A' : '#FFFFFF';
  const mutedTextColor = isLightFooter ? '#475569' : 'rgba(255, 255, 255, 0.88)';
  const dividerColor = isLightFooter ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.28)';
  const iconBg = isLightFooter ? hexWithAlpha(brand.primary, 0.12) : brand.accentYellow;
  const iconFg = isLightFooter ? brand.primary : '#0F172A';

  const validityReserve = validityText ? 34 : 0;
  const innerTop = footerTopY + (isCurved ? 44 : 24);
  const innerBottom = h - safeBottom - validityReserve - 10;
  const innerH = Math.max(110, innerBottom - innerTop);
  const centerY = innerTop + innerH / 2;

  // 2. Logo da filial à esquerda
  const padX = 36;
  const logoSize = Math.min(126, innerH - 12);
  const logoX = padX;
  const logoY = centerY - logoSize / 2;

  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 20);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isLightFooter ? 'rgba(15,23,42,0.1)' : 'rgba(255,255,255,0.25)';
    ctx.stroke();
    ctx.clip();
    drawImageContained(ctx, logoImg, logoX, logoY, logoSize, logoSize, 10);
    ctx.restore();
  } else {
    ctx.save();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 20);
    ctx.fillStyle = isLightFooter ? brand.primary : '#FFFFFF';
    ctx.fill();
    ctx.fillStyle = isLightFooter ? '#FFFFFF' : brand.primaryDark;
    ctx.font = `900 ${Math.round(logoSize * 0.48)}px ${MARKETING_FONT_FAMILIES.display}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(storeName.charAt(0).toUpperCase() || 'F', logoX + logoSize / 2, centerY + 2);
    ctx.restore();
  }

  // Divisor vertical
  const dividerX = logoX + logoSize + 22;
  ctx.strokeStyle = dividerColor;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(dividerX, centerY - logoSize * 0.42);
  ctx.lineTo(dividerX, centerY + logoSize * 0.42);
  ctx.stroke();

  // 3. QR Code do Catálogo à direita (se ativo)
  let rightLimitX = w - padX;
  if (qrCanvas) {
    const qrBoxW = 148;
    const qrBoxH = Math.min(innerH - 2, 152);
    const qrBoxX = w - padX - qrBoxW;
    const qrBoxY = centerY - qrBoxH / 2;

    ctx.save();
    drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxW, qrBoxH, 16);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isLightFooter ? hexWithAlpha(brand.primary, 0.25) : brand.accentYellow;
    ctx.stroke();

    const qrImgSize = Math.min(qrBoxW - 22, qrBoxH - 34);
    const qrImgX = qrBoxX + (qrBoxW - qrImgSize) / 2;
    const qrImgY = qrBoxY + 8;
    ctx.drawImage(qrCanvas, qrImgX, qrImgY, qrImgSize, qrImgSize);

    ctx.fillStyle = '#0F172A';
    ctx.font = `800 13px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('Peça pelo Catálogo', qrBoxX + qrBoxW / 2, qrImgY + qrImgSize + 5);
    ctx.restore();

    rightLimitX = qrBoxX - 24;
  }

  // 4. Dados institucionais da unidade (horário, WhatsApp e endereço com quebra inteligente em 2 linhas)
  const infoStartX = dividerX + 22;
  const infoMaxW = Math.max(200, rightLimitX - infoStartX);
  const textMaxW = Math.max(160, infoMaxW - 42);

  const rows: Array<{
    icon: 'clock' | 'phone' | 'pin';
    text: string;
    emphasize?: boolean;
    maxLines: number;
  }> = [];
  if (footerInfo.hours) rows.push({ icon: 'clock', text: footerInfo.hours, maxLines: 1 });
  if (footerInfo.whatsapp) {
    rows.push({
      icon: 'phone',
      text: `WhatsApp: ${footerInfo.whatsapp}`,
      emphasize: true,
      maxLines: 1,
    });
  }
  if (footerInfo.address) rows.push({ icon: 'pin', text: footerInfo.address, maxLines: 2 });

  if (rows.length > 0) {
    const measured = rows.map((row) => {
      const weight = row.emphasize ? 800 : 700;
      let fontSize = row.emphasize ? 24 : 19;
      ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
      let lines = wrapCanvasText(ctx, row.text, textMaxW, row.maxLines);

      if (row.maxLines === 2 && lines.length === 2 && lines[1].endsWith('…')) {
        fontSize = 16;
        ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        lines = wrapCanvasText(ctx, row.text, textMaxW, 2);
      } else if (row.maxLines === 1 && lines[0]?.endsWith('…')) {
        fontSize = Math.max(15, fontSize - 3);
        ctx.font = `${weight} ${fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
        lines = wrapCanvasText(ctx, row.text, textMaxW, 1);
      }

      const lineH = Math.round(fontSize * 1.24);
      const blockH = Math.max(30, lines.length * lineH);
      return { row, weight, fontSize, lineH, lines, blockH };
    });

    const totalLines = measured.reduce((acc, b) => acc + b.lines.length, 0);
    const gap = totalLines >= 4 ? 7 : 11;
    const totalH =
      measured.reduce((acc, b) => acc + b.blockH, 0) + Math.max(0, measured.length - 1) * gap;
    let cursorY = Math.max(innerTop + 2, centerY - totalH / 2);

    measured.forEach((block) => {
      const iconCy = cursorY + Math.min(block.lineH * 0.55, block.blockH / 2);
      drawFooterMiniIcon(ctx, block.row.icon, infoStartX + 14, iconCy, 14, iconBg, iconFg);

      ctx.fillStyle = block.row.emphasize ? mainTextColor : mutedTextColor;
      ctx.font = `${block.weight} ${block.fontSize}px ${MARKETING_FONT_FAMILIES.body}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      const textStartY =
        block.lines.length === 1
          ? cursorY + Math.max(0, (block.blockH - block.fontSize) / 2) - 1
          : cursorY;

      block.lines.forEach((line, lIdx) => {
        ctx.fillText(line, infoStartX + 38, textStartY + lIdx * block.lineH);
      });

      cursorY += block.blockH + gap;
    });
  } else {
    ctx.fillStyle = mainTextColor;
    ctx.font = `800 28px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(wrapCanvasText(ctx, storeName, infoMaxW, 1)[0] || storeName, infoStartX, centerY - 14);
    ctx.fillStyle = mutedTextColor;
    ctx.font = `600 18px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.fillText('Entrega rápida na sua casa', infoStartX, centerY + 18);
  }

  // 5. Faixa de Validade na base do rodapé
  if (validityText) {
    const valY = h - safeBottom - validityReserve;
    ctx.fillStyle = isLightFooter
      ? 'rgba(15, 23, 42, 0.05)'
      : 'rgba(0, 0, 0, 0.22)';
    ctx.fillRect(0, valY, w, validityReserve);

    ctx.fillStyle = isLightFooter ? '#475569' : 'rgba(255, 255, 255, 0.9)';
    ctx.font = `700 15px ${MARKETING_FONT_FAMILIES.body}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const valLine = wrapCanvasText(ctx, `${validityText} · Imagens ilustrativas.`, w - 64, 1)[0];
    ctx.fillText(valLine || validityText, w / 2, valY + validityReserve / 2);
  }

  ctx.restore();
};

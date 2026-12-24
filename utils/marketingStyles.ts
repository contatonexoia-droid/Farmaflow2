import QRCode from 'qrcode';
import { PharmacyConfig, Product } from '../types';

export type MarketingStyleId =
  | 'varejo_popular'
  | 'padrao'
  | 'clean_perfumaria'
  | 'oferta_relampago';

export type MarketingAspectRatio = '9:16' | '4:5';

export type MarketingCategoryBackdropId =
  | 'auto'
  | 'medicamentos'
  | 'beleza'
  | 'infantil'
  | 'geral';

export type ResolvedCategoryBackdropId = Exclude<MarketingCategoryBackdropId, 'auto'>;

export interface MarketingCanvasDimensions {
  width: number;
  height: number;
  aspectCss: string;
  label: string;
  shortLabel: string;
  description: string;
  safeTop: number;
  safeBottom: number;
}

export const MARKETING_ASPECT_RATIOS: Record<MarketingAspectRatio, MarketingCanvasDimensions> = {
  '9:16': {
    width: 1080,
    height: 1920,
    aspectCss: 'aspect-[9/16]',
    label: '9:16 (Status / Stories)',
    shortLabel: '9:16 Status / Stories',
    description: '1080×1920px com margem de segurança para WhatsApp Status e Instagram',
    safeTop: 92,
    safeBottom: 112,
  },
  '4:5': {
    width: 1080,
    height: 1350,
    aspectCss: 'aspect-[4/5]',
    label: '4:5 (Feed / WhatsApp)',
    shortLabel: '4:5 Feed / WhatsApp',
    description: '1080×1350px ideal para Feed, grupos de WhatsApp e listas de transmissão',
    safeTop: 42,
    safeBottom: 42,
  },
};

export interface GreetingOption {
  id: string;
  label: string;
  value: string;
}

export const MARKETING_GREETING_PRESETS: GreetingOption[] = [
  { id: 'bom_dia', label: 'Bom dia!', value: 'Bom dia!' },
  { id: 'boa_tarde', label: 'Boa tarde!', value: 'Boa tarde!' },
  { id: 'so_hoje', label: 'Só Hoje!', value: 'Só Hoje!' },
  { id: 'oferta_dia', label: 'Oferta do Dia', value: 'Oferta do Dia' },
  { id: 'sem_saudacao', label: 'Sem saudação', value: '' },
];

export const MARKETING_RIBBON_PRESETS = [
  'PROMOÇÃO',
  'OFERTA DO DIA',
  'SUPER OFERTA',
  'SÓ HOJE',
  'IMPERDÍVEL',
];

export interface CategoryBackdropOption {
  id: MarketingCategoryBackdropId;
  label: string;
  shortLabel: string;
  swatches: [string, string];
}

export const CATEGORY_BACKDROP_OPTIONS: CategoryBackdropOption[] = [
  { id: 'auto', label: 'Automático (categoria)', shortLabel: 'Automático', swatches: ['#E0F2FE', '#FCE7F3'] },
  { id: 'medicamentos', label: 'Saúde / Clínico', shortLabel: 'Saúde', swatches: ['#EFF6FF', '#BAE6FD'] },
  { id: 'beleza', label: 'Beleza / Perfumaria', shortLabel: 'Beleza', swatches: ['#FFF1F2', '#F3E8FF'] },
  { id: 'infantil', label: 'Infantil / Bebê', shortLabel: 'Infantil', swatches: ['#FEF9C3', '#E0F2FE'] },
  { id: 'geral', label: 'Geral / Loja', shortLabel: 'Geral', swatches: ['#F8FAFC', '#E2E8F0'] },
];

export interface TenantBrandPalette {
  primary: string;
  primaryDark: string;
  primaryLight: string;
  secondary: string;
  accentYellow: string;
  ribbonRed: string;
  textOnPrimary: string;
  textOnSecondary: string;
}

export interface MarketingStyleDefinition {
  id: MarketingStyleId;
  name: string;
  subtitle: string;
  badge?: string;
  supportsGreeting: boolean;
  supportsRibbonText: boolean;
  supportsCategoryBackdrop: boolean;
  supportsClassicSubthemes: boolean;
  getPreviewSwatches: (brand: TenantBrandPalette) => [string, string, string];
}

export const MARKETING_FONT_FAMILIES = {
  script: '"Pacifico", "Brush Script MT", cursive',
  condensed: '"Barlow Condensed", "Montserrat", "Plus Jakarta Sans", sans-serif',
  display: '"Montserrat", "Plus Jakarta Sans", system-ui, sans-serif',
  body: '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, sans-serif',
};

const MARKETING_FONTS_LINK_ID = 'farmaflow-marketing-google-fonts';
const MARKETING_FONTS_STYLESHEET_URL =
  'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700;800;900&family=Pacifico&display=swap';

let fontsLoadPromise: Promise<void> | null = null;

/**
 * Injeta uma única vez as fontes de marketing (Pacifico + Barlow Condensed)
 * e aguarda o carregamento real (`document.fonts.ready`) antes da renderização/exportação em Canvas.
 */
export const ensureMarketingFontsLoaded = async (timeoutMs = 2600): Promise<void> => {
  if (typeof document === 'undefined') return;

  if (!document.getElementById(MARKETING_FONTS_LINK_ID)) {
    const link = document.createElement('link');
    link.id = MARKETING_FONTS_LINK_ID;
    link.rel = 'stylesheet';
    link.href = MARKETING_FONTS_STYLESHEET_URL;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  }

  if (!fontsLoadPromise) {
    fontsLoadPromise = (async () => {
      if (!('fonts' in document) || !document.fonts) return;
      try {
        await Promise.race([
          Promise.all([
            Promise.allSettled([
              document.fonts.load('400 72px "Pacifico"'),
              document.fonts.load('800 92px "Barlow Condensed"'),
              document.fonts.load('900 120px "Barlow Condensed"'),
              document.fonts.load('800 44px "Plus Jakarta Sans"'),
              document.fonts.load('900 72px "Montserrat"'),
            ]),
            document.fonts.ready,
          ]),
          new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
        ]);
      } catch {
        // Fallback gracioso em dispositivos offline
      }
    })();
  }

  await fontsLoadPromise;
};

// ===== Utilitários de Cor da Marca =====

const HEX_REGEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export const normalizeHexColor = (raw?: string | null, fallback = '#0F52BA'): string => {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const match = trimmed.match(HEX_REGEX);
  if (!match) return fallback;
  let hex = match[1];
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return `#${hex.toUpperCase()}`;
};

export const hexToRgb = (hex: string): { r: number; g: number; b: number } => {
  const clean = normalizeHexColor(hex, '#0F52BA').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
};

export const mixHex = (hexA: string, hexB: string, ratioB = 0.5): string => {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex(
    a.r + (b.r - a.r) * t,
    a.g + (b.g - a.g) * t,
    a.b + (b.b - a.b) * t
  );
};

export const hexWithAlpha = (hex: string, alpha: number): string => {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
};

export const getRelativeLuminance = (hex: string): number => {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
};

export const getContrastTextColor = (bgHex: string): '#FFFFFF' | '#0F172A' => {
  return getRelativeLuminance(bgHex) > 0.48 ? '#0F172A' : '#FFFFFF';
};

/**
 * Adapta dinamicamente a paleta às cores do tenant logado com fallbacks harmônicos.
 */
export const resolveTenantBrandPalette = (tenant?: PharmacyConfig | null): TenantBrandPalette => {
  const primary = normalizeHexColor(tenant?.primaryColor, '#0D5CAB');
  const rawSecondary = tenant?.secondaryColor
    ? normalizeHexColor(tenant.secondaryColor, '#FACC15')
    : '';
  // Se a cor secundária for idêntica à primária ou vazia, usa amarelo varejo luminoso
  const secondary =
    rawSecondary && rawSecondary !== primary ? rawSecondary : '#FACC15';

  const primaryDark = mixHex(primary, '#050B18', 0.36);
  const primaryLight = mixHex(primary, '#FFFFFF', 0.86);

  // Para o ribbon de varejo popular: vermelho vibrante de alta conversão, ou ajusta se primária já for quente
  const { r, g, b } = hexToRgb(primary);
  const primaryIsReddish = r > 175 && g < 95 && b < 95;
  const ribbonRed = primaryIsReddish ? primary : '#DC2626';

  return {
    primary,
    primaryDark,
    primaryLight,
    secondary,
    accentYellow: '#FACC15',
    ribbonRed,
    textOnPrimary: getContrastTextColor(primary),
    textOnSecondary: getContrastTextColor(secondary),
  };
};

// ===== Catálogo Compartilhado de Estilos (Stories agora + Encartes depois) =====

export const MARKETING_STYLES: Record<MarketingStyleId, MarketingStyleDefinition> = {
  varejo_popular: {
    id: 'varejo_popular',
    name: 'Varejo Popular',
    subtitle: 'Tabloide com estrela amarela e rodapé curvo',
    badge: 'Destaque',
    supportsGreeting: true,
    supportsRibbonText: true,
    supportsCategoryBackdrop: true,
    supportsClassicSubthemes: false,
    getPreviewSwatches: (brand) => [brand.primary, '#FACC15', brand.ribbonRed],
  },
  padrao: {
    id: 'padrao',
    name: 'Clássico FarmaFlow',
    subtitle: 'Layout original com card central e 4 paletas',
    supportsGreeting: false,
    supportsRibbonText: false,
    supportsCategoryBackdrop: false,
    supportsClassicSubthemes: true,
    getPreviewSwatches: () => ['#DC2626', '#0284C7', '#0F172A'],
  },
  clean_perfumaria: {
    id: 'clean_perfumaria',
    name: 'Clean / Perfumaria',
    subtitle: 'Minimalista claro com pódio suave para dermos',
    supportsGreeting: false,
    supportsRibbonText: false,
    supportsCategoryBackdrop: true,
    supportsClassicSubthemes: false,
    getPreviewSwatches: (brand) => ['#FFF8F4', brand.primary, '#D4A373'],
  },
  oferta_relampago: {
    id: 'oferta_relampago',
    name: 'Oferta Relâmpago',
    subtitle: 'Alto contraste vibrante com selo % OFF gigante',
    supportsGreeting: true,
    supportsRibbonText: true,
    supportsCategoryBackdrop: false,
    supportsClassicSubthemes: false,
    getPreviewSwatches: (brand) => ['#B91C1C', '#FDE047', brand.primaryDark],
  },
};

export const MARKETING_STYLE_LIST: MarketingStyleDefinition[] = [
  MARKETING_STYLES.varejo_popular,
  MARKETING_STYLES.padrao,
  MARKETING_STYLES.clean_perfumaria,
  MARKETING_STYLES.oferta_relampago,
];

// ===== Persistência do Estilo por Unidade (tenantId) =====

export const getStoryStyleStorageKey = (tenantId?: string | null): string =>
  `farmaflow_story_style_${String(tenantId || 'default').trim()}`;

export const isValidMarketingStyleId = (val: unknown): val is MarketingStyleId =>
  typeof val === 'string' && val in MARKETING_STYLES;

export const loadSavedStoryStyle = (tenantId?: string | null): MarketingStyleId => {
  if (typeof window === 'undefined') return 'varejo_popular';
  try {
    const saved = window.localStorage.getItem(getStoryStyleStorageKey(tenantId));
    if (isValidMarketingStyleId(saved)) {
      return saved;
    }
  } catch {
    // Fallback em navegação privada
  }
  return 'varejo_popular';
};

export const saveStoryStyle = (
  tenantId: string | null | undefined,
  styleId: MarketingStyleId
): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStoryStyleStorageKey(tenantId), styleId);
  } catch {
    // Silencioso caso quota/private mode bloqueie
  }
};

// ===== Limpeza Automática do Nome do ERP + Detecção de Dosagem/Subtítulo =====

const LOWERCASE_CONNECTORS = new Set([
  'de',
  'da',
  'do',
  'das',
  'dos',
  'com',
  'sem',
  'para',
  'por',
  'em',
  'e',
  'ou',
  'a',
  'o',
  'as',
  'os',
  'ao',
  'na',
  'no',
]);

const UPPERCASE_ACRONYMS = new Set([
  'FPS',
  'SPF',
  'UVA',
  'UVB',
  'UV',
  'PH',
  'VIT',
  'B12',
  'B6',
  'B1',
  'D3',
  'K2',
  'A-Z',
  'AZ',
  'KIT',
  'MAX',
  'PRO',
  'PLUS',
  'ZERO',
  'EXTRA',
  'LED',
  'PVC',
  'RN',
  'PP',
  'XG',
  'XXG',
  'GG',
  'EG',
  'M',
  'G',
  'P',
  'PM',
  'H2O',
  'EMS',
  'CIMED',
  'MEDLEY',
  'NEO',
  'EUROFARMA',
]);

const smartTitleCase = (input: string): string => {
  const words = input
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  return words
    .map((word, idx) => {
      const upper = word.toUpperCase();
      const lower = word.toLowerCase();

      // Preserva siglas conhecidas ou combinações tipo "D3", "B12", "FPS60"
      if (UPPERCASE_ACRONYMS.has(upper) || /^[A-Z]{1,3}\d{1,3}$/.test(upper)) {
        return upper;
      }
      // Preserva unidades simples com número (ex: 750mg -> 750 mg tratado fora)
      if (/^\d+(?:[.,]\d+)?(?:mg|mcg|g|kg|ml|l|un|cp|caps|rolos|fls)$/i.test(word)) {
        return lower;
      }
      // Preposições em minúsculo após a primeira palavra
      if (idx > 0 && LOWERCASE_CONNECTORS.has(lower)) {
        return lower;
      }
      // Mantém hifens capitalizando cada parte
      if (word.includes('-')) {
        return word
          .split('-')
          .map((part) =>
            part.length > 0
              ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
              : ''
          )
          .join('-');
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
};

export interface FormattedStoryProductText {
  title: string;
  subtitle: string;
  cleanFullName: string;
}

/**
 * Limpa ruídos típicos de cadastro de ERP farmacêutico (`@`, códigos soltos, múltiplos espaços)
 * e separa automaticamente dosagem/quantidade para uso como subtítulo/badge no Story ou Encarte.
 */
export const formatProductTitleForStory = (
  rawName?: string | null,
  fallbackPresentation?: string | null
): FormattedStoryProductText => {
  let cleaned = String(rawName || '')
    // Remove símbolos de ruído de ERP no final ou soltos (@, *, #, _, |)
    .replace(/[@*#_|~^]+/g, ' ')
    // Remove códigos numéricos soltos no início (ex: "004512 - DIPIRONA", "[1234] DIPIRONA")
    .replace(/^\s*(?:\[\d+\]|\(\s*(?:cod|cód)\.?\s*\d+\s*\)|\d{4,8}\s*[-–/])\s*/i, '')
    // Remove códigos internos soltos no final tipo "(COD 1234)" ou "- 0001234"
    .replace(/\s*(?:\(\s*(?:cod|cód|ref)\.?\s*\d+\s*\)|[-–]\s*\d{5,8})\s*$/i, '')
    // Normaliza abreviações comuns de ERP
    .replace(/\bCOMP\.?\b/gi, 'Comp.')
    .replace(/\bCAPS\.?\b/gi, 'Cáps.')
    .replace(/\bCP\.?\b/gi, 'Comp.')
    .replace(/\bCX\.?\b/gi, 'Cx.')
    .replace(/\bFR\.?\b/gi, 'Fr.')
    .replace(/\bSCH\.?\b/gi, 'Sachê')
    .replace(/\bUNID\.?\b/gi, 'Un.')
    // Remove barras/hifens duplicados e espaços extras
    .replace(/\s*[-–/]{2,}\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { title: 'Oferta Especial', subtitle: '', cleanFullName: 'Oferta Especial' };
  }

  const extractedTokens: string[] = [];

  // Padrões comuns de dosagem/volume/embalagem no varejo farmacêutico
  const detailPatterns: RegExp[] = [
    /\b(\d+(?:[.,]\d+)?)\s*(mg\/ml|mcg|mg|ml|kg|g|l)\b/gi,
    /\b(?:c\/|com)\s*(\d{1,3})\s*(comp\.?|cáps\.?|caps\.?|un\.?|unid\.?|rolos?|envelopes?|sachês?|saches?|tiras?|unidades?|fls?\.?|folhas?|lenços?|absorventes?)?\b/gi,
    /\b(\d{1,3})\s*(rolos?|unidades?|envelopes?|sachês?|saches?|tiras?|folhas?|lenços?|comp\.?|cáps\.?)\b/gi,
    /\b(fps\s*\d{2,3})\b/gi,
  ];

  let workingTitle = cleaned;

  for (const regex of detailPatterns) {
    workingTitle = workingTitle.replace(regex, (fullMatch, g1, g2) => {
      let formattedToken = fullMatch.trim();
      if (/^fps/i.test(formattedToken)) {
        formattedToken = formattedToken.toUpperCase().replace(/\s+/, ' ');
      } else if (/^(?:c\/|com)/i.test(formattedToken)) {
        const unit = g2 ? String(g2).toLowerCase() : 'un.';
        formattedToken = `c/ ${g1} ${unit}`.trim();
      } else if (g1 && g2) {
        const unitRaw = String(g2).toLowerCase();
        const unitNice = unitRaw === 'l' ? 'L' : unitRaw;
        formattedToken = `${g1} ${unitNice}`;
      }
      if (!extractedTokens.some((t) => t.toLowerCase() === formattedToken.toLowerCase())) {
        extractedTokens.push(formattedToken);
      }
      return ' ';
    });
  }

  // Limpa sobras de pontuação após extrair dosagem/embalagem
  workingTitle = workingTitle
    .replace(/\s*[-–/,:]+\s*$/g, '')
    .replace(/^\s*[-–/,:]+\s*/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Se o título ficou muito curto (ex.: só um código), mantém o nome limpo inteiro
  const finalTitleRaw = workingTitle.length >= 3 ? workingTitle : cleaned;
  const formattedTitle = smartTitleCase(finalTitleRaw);

  let subtitle = extractedTokens.slice(0, 2).join(' · ');
  if (!subtitle && fallbackPresentation && fallbackPresentation.trim().length > 0) {
    subtitle = fallbackPresentation.replace(/[@*#_|]+/g, '').replace(/\s+/g, ' ').trim();
  }

  return {
    title: formattedTitle,
    subtitle,
    cleanFullName: smartTitleCase(cleaned),
  };
};

// ===== Detecção Automática de Fundo Contextual por Categoria =====

const normalizeForMatch = (s?: string | null): string =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

export const detectCategoryBackdrop = (
  product?: Product | null
): ResolvedCategoryBackdropId => {
  if (!product) return 'geral';

  const haystack = [
    (product as any).department,
    product.category,
    product.drugType,
    product.activePrinciple,
    product.name,
  ]
    .map(normalizeForMatch)
    .join(' ');

  if (
    /\b(bebe|infantil|mamae|fralda|chupeta|mamadeira|pediatric|assadura|lenco umedecido|leite infantil|formula infantil|pomada infantil|kids|baby)\b/.test(
      haystack
    )
  ) {
    return 'infantil';
  }

  if (
    /\b(dermo|cosmetic|perfum|beleza|higiene|shampoo|xampu|condicionador|sabonete|protetor solar|fps|hidratante|creme facial|serum|maquiagem|batom|esmalte|desodorante|colonia|perfume|cabelo|skincare|loção|locao|esfoliante|mascara capilar|tintura|escova dental|creme dental)\b/.test(
      haystack
    )
  ) {
    return 'beleza';
  }

  if (
    /\b(medicament|generico|referencia|similar|analgesic|antibiotic|anti-inflamator|antialergic|vitamina|suplement|xarope|comprimido|capsula|gotas|dipirona|paracetamol|ibuprofeno|losartana|omeprazol|amoxicilina|gripe|resfriado|saude|ortopedia|primeiros socorros|curativo|termometro|glicemia|pressao|mg\b|mcg\b)\b/.test(
      haystack
    )
  ) {
    return 'medicamentos';
  }

  return 'geral';
};

export interface CategoryBackdropPalette {
  id: ResolvedCategoryBackdropId;
  bgStops: [string, string, string];
  glowColor: string;
  motifColor: string;
  accentTint: string;
}

export const getCategoryBackdropPalette = (
  backdropId: ResolvedCategoryBackdropId,
  brand: TenantBrandPalette
): CategoryBackdropPalette => {
  switch (backdropId) {
    case 'medicamentos':
      return {
        id: 'medicamentos',
        bgStops: ['#F0F9FF', '#FFFFFF', '#E0F2FE'],
        glowColor: 'rgba(14, 165, 233, 0.16)',
        motifColor: 'rgba(2, 132, 199, 0.08)',
        accentTint: '#0284C7',
      };
    case 'beleza':
      return {
        id: 'beleza',
        bgStops: ['#FFF5F7', '#FFFFFF', '#F5F0FF'],
        glowColor: 'rgba(236, 72, 153, 0.14)',
        motifColor: 'rgba(190, 24, 93, 0.075)',
        accentTint: '#BE185D',
      };
    case 'infantil':
      return {
        id: 'infantil',
        bgStops: ['#FFFBEB', '#FFFFFF', '#EFF6FF'],
        glowColor: 'rgba(250, 204, 21, 0.22)',
        motifColor: 'rgba(56, 189, 248, 0.11)',
        accentTint: '#0284C7',
      };
    case 'geral':
    default:
      return {
        id: 'geral',
        bgStops: [mixHex(brand.primary, '#FFFFFF', 0.9), '#FFFFFF', mixHex(brand.primary, '#FFFFFF', 0.84)],
        glowColor: hexWithAlpha(brand.primary, 0.14),
        motifColor: hexWithAlpha(brand.primary, 0.075),
        accentTint: brand.primary,
      };
  }
};

// ===== Extração Limpa de Dados Institucionais do Rodapé (Tenant Logado) =====

export interface TenantFooterInfo {
  hours: string;
  whatsapp: string;
  address: string;
}

const formatCompactPhone = (raw?: string | null): string => {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const local = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return String(raw || '').trim();
};

const formatCompactTime = (t?: string | null): string => {
  if (!t) return '';
  const clean = String(t).trim();
  const m = clean.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return clean;
  return m[2] === '00' ? `${Number(m[1])}h` : `${Number(m[1])}h${m[2]}`;
};

export const extractTenantFooterInfo = (tenant?: PharmacyConfig | null): TenantFooterInfo => {
  if (!tenant) return { hours: '', whatsapp: '', address: '' };

  // 1. Horário de funcionamento / entrega
  let hours = '';
  if (tenant.is_24_hours) {
    hours = 'Atendimento 24h';
  } else if (tenant.horario_funcionamento?.trim() || tenant.horarioFuncionamento?.trim()) {
    hours = (tenant.horario_funcionamento || tenant.horarioFuncionamento || '').trim();
  } else if (tenant.opening_time_weekdays && tenant.closing_time_weekdays) {
    const openW = formatCompactTime(tenant.opening_time_weekdays);
    const closeW = formatCompactTime(tenant.closing_time_weekdays);
    if (openW && closeW) {
      hours = `Seg–Sex ${openW} às ${closeW}`;
      if (tenant.opening_time_saturdays && tenant.closing_time_saturdays) {
        const openS = formatCompactTime(tenant.opening_time_saturdays);
        const closeS = formatCompactTime(tenant.closing_time_saturdays);
        if (openS && closeS) {
          hours += ` · Sáb ${openS}–${closeS}`;
        }
      }
    }
  } else if ((tenant.deliverySettings as any)?.deliveryHours) {
    hours = String((tenant.deliverySettings as any).deliveryHours).trim();
  }

  // 2. WhatsApp / Telefone
  const rawPhone =
    tenant.whatsapp || tenant.telefone_contato || tenant.phone || '';
  const whatsapp = formatCompactPhone(rawPhone);

  // 3. Endereço da filial
  let address = '';
  const street = (tenant.street || tenant.logradouro || '').trim();
  const number = (tenant.address_number || tenant.numero || '').trim();
  const neighborhood = (tenant.neighborhood || tenant.bairro || '').trim();
  const city = (tenant.city || tenant.cidade || '').trim();

  if (street) {
    const line1 = number ? `${street}, ${number}` : street;
    address = neighborhood ? `${line1} - ${neighborhood}` : city ? `${line1} - ${city}` : line1;
  } else if (tenant.fullAddress?.trim() || tenant.full_address?.trim()) {
    address = (tenant.fullAddress || tenant.full_address || '').trim();
  } else if (neighborhood || city) {
    address = [neighborhood, city].filter(Boolean).join(' - ');
  }

  return { hours, whatsapp, address };
};

// =============================================================================
// EXTENSÃO COMPARTILHADA PARA ENCARTES (FASE 2) — SEM QUEBRAR STORIES
// =============================================================================

export const FLYER_CAMPAIGN_PRESETS: string[] = [
  'OFERTAS DA SEMANA',
  'FESTIVAL DE GENÉRICOS',
  'OFERTAS DO DIA',
  'FIM DE SEMANA PREMIADO',
];

export const getFlyerStyleStorageKey = (tenantId?: string | null): string =>
  `farmaflow_flyer_style_${String(tenantId || 'default').trim()}`;

export const loadSavedFlyerStyle = (tenantId?: string | null): MarketingStyleId => {
  if (typeof window === 'undefined') return 'varejo_popular';
  try {
    const saved = window.localStorage.getItem(getFlyerStyleStorageKey(tenantId));
    if (isValidMarketingStyleId(saved)) {
      return saved;
    }
  } catch {
    // Fallback em navegação privada
  }
  return 'varejo_popular';
};

export const saveFlyerStyle = (
  tenantId: string | null | undefined,
  styleId: MarketingStyleId
): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getFlyerStyleStorageKey(tenantId), styleId);
  } catch {
    // Silencioso caso quota/private mode bloqueie
  }
};

export const getDefaultValidityText = (daysAhead = 7): string => {
  const target = new Date();
  target.setDate(target.getDate() + daysAhead);
  const dd = String(target.getDate()).padStart(2, '0');
  const mm = String(target.getMonth() + 1).padStart(2, '0');
  return `Ofertas válidas até ${dd}/${mm} ou enquanto durarem os estoques`;
};

export const isUsableMarketingImageUrl = (url?: string | null): boolean => {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.includes('via.placeholder.com')) return false;
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('/')
  );
};

/**
 * Carregador de imagem 100% seguro contra CORS (`crossOrigin = "anonymous"` + fallback `wsrv.nl`).
 * Impede erro de `tainted canvas` na exportação PNG/PDF.
 */
export const loadImageSafe = (url?: string | null): Promise<HTMLImageElement | null> => {
  if (!isUsableMarketingImageUrl(url)) return Promise.resolve(null);
  const rawUrl = String(url).trim();

  const tryLoad = (src: string, useCors: boolean): Promise<HTMLImageElement | null> =>
    new Promise((resolve) => {
      const img = new Image();
      if (useCors) {
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
      }
      const timer = window.setTimeout(() => resolve(null), 9000);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(img.naturalWidth > 0 ? img : null);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = src;
    });

  return (async () => {
    if (rawUrl.startsWith('data:image/')) {
      return tryLoad(rawUrl, false);
    }

    // 1. Tenta carregamento direto com CORS anônimo
    const direct = await tryLoad(rawUrl, true);
    if (direct) return direct;

    // 2. Fallback via proxy CORS público (wsrv.nl) para URLs externas sem cabeçalho Access-Control-Allow-Origin
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const wsrvUrl = `https://wsrv.nl/?url=${encodeURIComponent(rawUrl)}&output=png&w=900`;
      const viaWsrv = await tryLoad(wsrvUrl, true);
      if (viaWsrv) return viaWsrv;
    }

    return null;
  })();
};

/**
 * Gera um QR Code localmente em HTMLCanvasElement usando a biblioteca `qrcode` instalada no projeto.
 * Zero requisições externas e zero risco de CORS / tainted canvas.
 */
export const generateLocalQrCanvas = async (
  url: string,
  size = 180,
  darkColor = '#0F172A',
  lightColor = '#FFFFFF'
): Promise<HTMLCanvasElement | null> => {
  if (typeof document === 'undefined' || !url || !url.trim()) return null;
  try {
    const canvas = document.createElement('canvas');
    await QRCode.toCanvas(canvas, url.trim(), {
      width: size,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: darkColor,
        light: lightColor,
      },
    });
    return canvas;
  } catch {
    return null;
  }
};

export interface AdaptiveFlyerRow {
  /** Quantidade de cards nesta linha */
  cols: number;
  /** True quando a linha abriga um card em largura ampliada/horizontal (ex.: Hero ou topo de 3/5/7/10 itens) */
  isFeaturedRow: boolean;
  /** Peso relativo de altura da linha dentro da área útil da grade */
  heightWeight: number;
}

export interface AdaptiveFlyerLayout {
  rows: AdaptiveFlyerRow[];
  totalRows: number;
  maxCols: number;
  /** Densidade visual para escalar fontes, imagem e selo proporcionalmente */
  density: 'showcase' | 'spacious' | 'medium' | 'compact';
}

/**
 * Calcula a grade adaptativa inteligente de 1 a 12 itens (com ou sem Hero marcado)
 * eliminando espaços vazios sobrando no encarte.
 */
export const computeAdaptiveFlyerLayout = (
  itemCount: number,
  hasHero: boolean
): AdaptiveFlyerLayout => {
  const n = Math.max(1, Math.min(12, Math.floor(itemCount)));

  const build = (rows: AdaptiveFlyerRow[]): AdaptiveFlyerLayout => {
    const maxCols = Math.max(...rows.map((r) => r.cols));
    const totalRows = rows.length;
    const density: AdaptiveFlyerLayout['density'] =
      n <= 2
        ? 'showcase'
        : n <= 4
        ? 'spacious'
        : n <= 8
        ? 'medium'
        : 'compact';
    return { rows, totalRows, maxCols, density };
  };

  if (hasHero) {
    // Produto Hero sempre ocupa o topo em largura dupla/cheia (isFeaturedRow: true)
    switch (n) {
      case 1:
        return build([{ cols: 1, isFeaturedRow: true, heightWeight: 1 }]);
      case 2:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.12 },
          { cols: 1, isFeaturedRow: true, heightWeight: 0.92 },
        ]);
      case 3:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.1 },
          { cols: 2, isFeaturedRow: false, heightWeight: 1.0 },
        ]);
      case 4:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.08 },
          { cols: 3, isFeaturedRow: false, heightWeight: 1.0 },
        ]);
      case 5:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.06 },
          { cols: 2, isFeaturedRow: false, heightWeight: 1.0 },
          { cols: 2, isFeaturedRow: false, heightWeight: 1.0 },
        ]);
      case 6:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.05 },
          { cols: 2, isFeaturedRow: false, heightWeight: 1.0 },
          { cols: 3, isFeaturedRow: false, heightWeight: 1.0 },
        ]);
      case 7:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.05 },
          { cols: 3, isFeaturedRow: false, heightWeight: 1.0 },
          { cols: 3, isFeaturedRow: false, heightWeight: 1.0 },
        ]);
      case 8:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.05 },
          { cols: 2, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 2, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
        ]);
      case 9:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.04 },
          { cols: 2, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
        ]);
      case 10:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.04 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
        ]);
      case 11:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.04 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 4, isFeaturedRow: false, heightWeight: 0.98 },
        ]);
      case 12:
      default:
        return build([
          { cols: 1, isFeaturedRow: true, heightWeight: 1.04 },
          { cols: 3, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 4, isFeaturedRow: false, heightWeight: 0.98 },
          { cols: 4, isFeaturedRow: false, heightWeight: 0.98 },
        ]);
    }
  }

  // Sem Hero explicitamente marcado: grade adaptativa balanceada sem buracos (1 a 12 itens)
  switch (n) {
    case 1:
      return build([{ cols: 1, isFeaturedRow: true, heightWeight: 1 }]);
    case 2:
      return build([
        { cols: 1, isFeaturedRow: true, heightWeight: 1 },
        { cols: 1, isFeaturedRow: true, heightWeight: 1 },
      ]);
    case 3:
      return build([
        { cols: 1, isFeaturedRow: true, heightWeight: 1.08 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1.0 },
      ]);
    case 4:
      return build([
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 5:
      return build([
        { cols: 1, isFeaturedRow: true, heightWeight: 1.05 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 6:
      return build([
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 7:
      return build([
        { cols: 1, isFeaturedRow: true, heightWeight: 1.05 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 8:
      return build([
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
        { cols: 2, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 9:
      return build([
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 10:
      return build([
        { cols: 1, isFeaturedRow: true, heightWeight: 1.04 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 11:
      return build([
        { cols: 2, isFeaturedRow: false, heightWeight: 1.04 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
      ]);
    case 12:
    default:
      return build([
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
        { cols: 3, isFeaturedRow: false, heightWeight: 1 },
      ]);
  }
};


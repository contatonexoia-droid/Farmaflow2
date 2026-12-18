/**
 * Motor puro e compartilhado de variações/tamanhos e cross-sell híbrido (complementar + impulso)
 * Compatível com Browser (Vite/React) e Node.js (Express/AI Agent).
 *
 * REGRAS DE NEGÓCIO:
 * 1. Bloquear APENAS medicamentos controlados (Portaria 344 / tarja preta / controle especial /
 *    receita retida / psicotrópicos / entorpecentes / retinóides / requires_prescription === true),
 *    produtos sem estoque (stock <= 0) ou sem preço (price <= 0).
 * 2. PERMITIR medicamentos comuns não controlados (MIPs, vitaminas, antigripais, analgésicos,
 *    digestivos, etc.) tanto em sugestões complementares quanto em compra por impulso.
 * 3. Filtrar imagens inválidas/quebradas (ex: placeholders, IGNORE, domínios expirados como imgur)
 *    priorizando imagens hospedadas no Supabase Storage.
 */

export interface RecommendableProduct {
  id: string;
  name: string;
  price: number;
  stock: number;
  category?: string | null;
  department?: string | null;
  manufacturer?: string | null;
  presentation?: string | null;
  description?: string | null;
  indications?: string | null;
  image?: string | null;
  image_url?: string | null;
  images?: string[] | null;
  active?: boolean | null;
  // Campos de controle/tarja (camelCase e snake_case)
  requires_prescription?: boolean | string | number | null;
  requiresPrescription?: boolean | string | number | null;
  is_controlled?: boolean | string | number | null;
  isControlled?: boolean | string | number | null;
  controlled?: boolean | string | number | null;
  tarja?: string | null;
  drugType?: string | null;
  drug_type?: string | null;
  activePrinciple?: string | null;
  active_principle?: string | null;
  // Campos de variação/agrupamento
  groupingSlug?: string | null;
  grouping_slug?: string | null;
  variantAttribute?: string | null;
  variant_attribute?: string | null;
  // Campos de oferta/promoção
  originalPrice?: number | null;
  original_price?: number | null;
  promoPrice?: number | null;
  promo_price?: number | null;
  promotionType?: string | null;
  promotion_type?: string | null;
  has_active_promo?: boolean | null;
  isFeatured?: boolean | null;
  is_featured?: boolean | null;
  [key: string]: any;
}

export interface VariationItem<T extends RecommendableProduct = RecommendableProduct> {
  product: T;
  sizeLabel: string;
  sizeOrder: number;
  packCount: number | null;
  isCurrent: boolean;
  variationKind: 'size' | 'volume' | 'fps' | 'shade' | 'variant';
  priceDiff: number;
}

export interface ExactLineVariationsResult<T extends RecommendableProduct = RecommendableProduct> {
  exactSiblings: VariationItem<T>[];
  relatedLineItems: VariationItem<T>[];
  variationKind: 'size' | 'volume' | 'fps' | 'shade' | 'variant' | null;
  currentSize: string | null;
}

export interface ComplementarySuggestionOptions {
  limit?: number;
  shuffleSeed?: string | number;
  excludeIds?: string[];
  preferBlock1Count?: number;
  fbtCounts?: Record<string, number>;
  salesCounts?: Record<string, number>;
}

export type SuggestedProduct<T extends RecommendableProduct = RecommendableProduct> = T & {
  suggestionBadge?: string;
  _suggestionBlock?: 'complementary' | 'impulse';
  _suggestionReason?: string;
  _variationLabel?: string;
};

// ============================================================================
// 1. NORMALIZAÇÃO E PRNG DETERMINÍSTICO
// ============================================================================

export function normalizeText(str: string | null | undefined): string {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9/.,+\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fnv1aHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createSeededRng(seed: string | number): () => number {
  let a = fnv1aHash(String(seed)) || 123456789;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(items: T[], seed: string | number): T[] {
  const arr = [...items];
  const rng = createSeededRng(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ============================================================================
// 2. VALIDAÇÃO DE IMAGEM DE EXIBIÇÃO
// ============================================================================

const INVALID_IMAGE_FRAGMENTS = [
  'placeholder',
  'no-image',
  'no_image',
  'noimage',
  'sem-foto',
  'sem_foto',
  'semfoto',
  'sem-imagem',
  'sem_imagem',
  'default-product',
  'default_product',
  'dummy',
  'blank.png',
  'blank.jpg',
  'flaticon.com',
  'meli+',
  'melimais',
  'mercadolivre.com/org-img/mkt',
  'static.mlstatic.com/org-img/mkt',
  'icon-not-found',
  'not-found',
  'image-not-found',
  'broken-image',
];

const BROKEN_EXTERNAL_DOMAINS = [
  'imgur.com',
  'i.imgur.com',
  'postimg.cc',
  'tinypic.com',
  'photobucket.com',
  'imageshack.us',
  'imageshack.com',
];

export function extractPrimaryImageUrl(product: RecommendableProduct | null | undefined): string {
  if (!product) return '';
  const candidates: string[] = [];
  if (typeof product.image === 'string' && product.image.trim()) {
    candidates.push(product.image.trim());
  }
  if (typeof product.image_url === 'string' && product.image_url.trim()) {
    candidates.push(product.image_url.trim());
  }
  if (Array.isArray(product.images)) {
    for (const img of product.images) {
      if (typeof img === 'string' && img.trim()) {
        candidates.push(img.trim());
      }
    }
  }
  if (candidates.length === 0) return '';

  // Priorizar URL do Supabase Storage se existir entre as imagens do produto
  const storageUrl = candidates.find((url) =>
    url.toLowerCase().includes('/storage/v1/object/public/')
  );
  if (storageUrl && isImageUrlValid(storageUrl)) return storageUrl;

  const validUrl = candidates.find((url) => isImageUrlValid(url));
  return validUrl || candidates[0] || '';
}

export function isImageUrlValid(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length < 5) return false;

  const upper = trimmed.toUpperCase();
  if (
    upper === 'IGNORE' ||
    upper === 'NULL' ||
    upper === 'UNDEFINED' ||
    upper === 'NONE' ||
    upper === 'N/A'
  ) {
    return false;
  }

  const lower = trimmed.toLowerCase();

  // Supabase Storage público tem máxima confiança
  if (lower.includes('/storage/v1/object/public/')) {
    return !INVALID_IMAGE_FRAGMENTS.some((frag) => lower.includes(frag));
  }

  // Data URLs muito curtos/inválidos ou SVG placeholder
  if (lower.startsWith('data:')) {
    if (lower.startsWith('data:image/svg')) return false;
    return trimmed.length > 80;
  }

  // Precisa parecer URL http(s) ou caminho relativo de imagem
  const isHttp = lower.startsWith('http://') || lower.startsWith('https://');
  const isRelativeAsset = lower.startsWith('/') && !lower.startsWith('//');
  if (!isHttp && !isRelativeAsset) return false;

  if (INVALID_IMAGE_FRAGMENTS.some((frag) => lower.includes(frag))) {
    return false;
  }

  // Rejeitar domínios externos conhecidos quebrados/expirados (ex: imgur)
  if (isHttp) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (
        BROKEN_EXTERNAL_DOMAINS.some(
          (badDomain) => host === badDomain || host.endsWith(`.${badDomain}`)
        )
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

export function hasValidDisplayImage(product: RecommendableProduct | null | undefined): boolean {
  if (!product) return false;
  const candidates: string[] = [];
  if (typeof product.image === 'string' && product.image.trim()) candidates.push(product.image.trim());
  if (typeof product.image_url === 'string' && product.image_url.trim()) {
    candidates.push(product.image_url.trim());
  }
  if (Array.isArray(product.images)) {
    for (const img of product.images) {
      if (typeof img === 'string' && img.trim()) candidates.push(img.trim());
    }
  }
  return candidates.some((url) => isImageUrlValid(url));
}

export function getImagePriorityScore(product: RecommendableProduct | null | undefined): number {
  if (!product) return 0;
  const primary = extractPrimaryImageUrl(product);
  if (!primary || !isImageUrlValid(primary)) return 0;
  if (primary.toLowerCase().includes('/storage/v1/object/public/')) return 2;
  return 1;
}

// ============================================================================
// 3. TRAVA DE CONTROLADOS & ELEGIBILIDADE DE CROSS-SELL
// ============================================================================

const CONTROLLED_TEXT_MARKERS = [
  'tarja preta',
  'portaria 344',
  'controle especial',
  'receita retida',
  'retencao de receita',
  'retencao da receita',
  'psicotropico',
  'psicotropicos',
  'entorpecente',
  'entorpecentes',
  'retinoide',
  'retinoides',
  'receita azul',
  'receita amarela',
  'notificacao de receita',
  'sujeito a controle especial',
  'venda sob prescricao medica com retencao',
];

const CONTROLLED_CATEGORY_MARKERS = [
  'controlado',
  'controlados',
  'psicotropico',
  'psicotropicos',
  'entorpecente',
  'entorpecentes',
  'tarja preta',
  'portaria 344',
  'controle especial',
  'receita retida',
  'antimicrobiano',
  'antimicrobianos',
];

// Princípios ativos e marcas estritamente de controle especial (Portaria 344/98)
const CONTROLLED_ACTIVE_PRINCIPLES = [
  'clonazepam',
  'rivotril',
  'alprazolam',
  'frontal',
  'diazepam',
  'bromazepam',
  'lexotan',
  'lorazepam',
  'lorax',
  'midazolam',
  'dormonid',
  'zolpidem',
  'stilnox',
  'eszopiclona',
  'zopiclona',
  'sertralina',
  'fluoxetina',
  'escitalopram',
  'citalopram',
  'paroxetina',
  'venlafaxina',
  'desvenlafaxina',
  'duloxetina',
  'bupropiona',
  'amitriptilina',
  'nortriptilina',
  'clomipramina',
  'imipramina',
  'mirtazapina',
  'trazodona',
  'vortioxetina',
  'agomelatina',
  'quetiapina',
  'risperidona',
  'olanzapina',
  'aripiprazol',
  'clozapina',
  'haloperidol',
  'clorpromazina',
  'levomepromazina',
  'carbonato de litio',
  'carbolitium',
  'carbamazepina',
  'oxcarbazepina',
  'valproato',
  'acido valproico',
  'divalproato',
  'depakote',
  'depakene',
  'topiramato',
  'lamotrigina',
  'levetiracetam',
  'pregabalina',
  'gabapentina',
  'fenobarbital',
  'gardenal',
  'fenitoina',
  'hidantal',
  'metilfenidato',
  'ritalina',
  'concerta',
  'lisdexanfetamina',
  'venvanse',
  'atomoxetina',
  'tramadol',
  'tramal',
  'codeina',
  'paco',
  'tylex',
  'morfina',
  'dimorf',
  'oxicodona',
  'oxycontin',
  'metadona',
  'fentanila',
  'buprenorfina',
  'tapentadol',
  'isotretinoina',
  'roacutan',
  'acitretina',
  'sibutramina',
  'anfepramona',
  'femproporex',
  'mazindol',
  'biperideno',
  'akineton',
  'donepezila',
  'rivastigmina',
  'memantina',
  'galantamina',
  'pramipexol',
  'levodopa',
  'modafinila',
  'stavigile',
];

function isTruthyFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const clean = val.trim().toLowerCase();
    return clean === 'true' || clean === '1' || clean === 'sim' || clean === 'yes';
  }
  return false;
}

/**
 * Retorna true APENAS para medicamentos controlados (Portaria 344 / tarja preta /
 * controle especial / receita retida / psicotrópicos / entorpecentes / retinóides).
 * Medicamentos comuns não controlados (MIPs, vitaminas, antigripais, analgésicos comuns,
 * digestivos, antialérgicos comuns) retornam false e são PERMITIDOS no cross-sell.
 */
export function isControlledMedication(product: RecommendableProduct | null | undefined): boolean {
  if (!product) return false;

  if (
    isTruthyFlag(product.requires_prescription) ||
    isTruthyFlag(product.requiresPrescription) ||
    isTruthyFlag(product.is_controlled) ||
    isTruthyFlag(product.isControlled) ||
    isTruthyFlag(product.controlled)
  ) {
    return true;
  }

  const tarjaNorm = normalizeText(product.tarja);
  if (
    tarjaNorm.includes('preta') ||
    tarjaNorm.includes('controle especial') ||
    tarjaNorm.includes('retida') ||
    tarjaNorm.includes('344')
  ) {
    return true;
  }

  const categoryFields = normalizeText(
    [product.category, product.department, product.drugType, product.drug_type]
      .filter(Boolean)
      .join(' ')
  );
  if (CONTROLLED_CATEGORY_MARKERS.some((marker) => categoryFields.includes(marker))) {
    return true;
  }

  const fullText = normalizeText(
    [
      product.name,
      product.presentation,
      product.description,
      product.indications,
      product.activePrinciple,
      product.active_principle,
    ]
      .filter(Boolean)
      .join(' ')
  );

  if (CONTROLLED_TEXT_MARKERS.some((marker) => fullText.includes(marker))) {
    return true;
  }

  // Checar princípios ativos estritamente controlados por fronteira de palavra
  const nameAndPrinciple = normalizeText(
    [product.name, product.activePrinciple, product.active_principle].filter(Boolean).join(' ')
  );
  if (nameAndPrinciple) {
    for (const active of CONTROLLED_ACTIVE_PRINCIPLES) {
      const regex = new RegExp(`(?:^|\\s|\\/|\\-)${active}(?:$|\\s|\\/|\\-)`, 'i');
      if (regex.test(nameAndPrinciple)) {
        return true;
      }
    }
  }

  return false;
}

export function isEligibleForCrossSell(product: RecommendableProduct | null | undefined): boolean {
  if (!product || !product.id) return false;
  if (product.active === false) return false;
  const price = Number(product.price);
  const stock = Number(product.stock);
  if (!Number.isFinite(price) || price <= 0) return false;
  if (!Number.isFinite(stock) || stock <= 0) return false;
  if (isControlledMedication(product)) return false;
  return true;
}

// ============================================================================
// 4. AGRUPAMENTO EXATO DE VARIAÇÕES / TAMANHOS (LOJA + CHAT)
// ============================================================================

const SIZE_ORDER_MAP: Record<string, number> = {
  RN: 10,
  'RN+': 15,
  XP: 18,
  P: 20,
  'P/M': 25,
  M: 30,
  'M/G': 35,
  G: 40,
  'G/GG': 45,
  'G/XG': 45,
  GG: 50,
  XG: 60,
  'XG/XXG': 65,
  XXG: 70,
  EG: 75,
  SXG: 80,
  '3XG': 85,
  '4XG': 90,
};

const KNOWN_BRANDS = [
  'huggies',
  'pampers',
  'pom pom',
  'pompom',
  'babysec',
  'cremer',
  'mamypoko',
  'personal',
  'turma da monica',
  'loop',
  'bigfral',
  'plenitud',
  'tena',
  'biofral',
  'cotidian',
  'geriamax',
  'comfort fral',
  'always',
  'intimus',
  'sempre livre',
  'carefree',
  'sym',
  'jontex',
  'olla',
  'prudence',
  'blowtex',
  'nivea',
  'sundown',
  'neutrogena',
  'la roche',
  'vichy',
  'eucerin',
  'cerave',
  'cetaphil',
  'avene',
  'bioderma',
  'isdin',
  'anasol',
  'cenoura e bronze',
  'episol',
  'minesol',
  'loreal',
  'elseve',
  'pantene',
  'dove',
  'head shoulders',
  'seda',
  'tresemme',
  'clear',
  'garnier',
  'fructis',
  'salon line',
  'novex',
  'niely',
  'koleston',
  'cor ton',
  'cor e ton',
  'casting',
  'imedia',
  'biocolor',
  'maxton',
  'johnsons',
  'johnson',
  'granado',
  'hipoglos',
  'bepantol',
  'dermodex',
  'babymed',
  'colgate',
  'oral b',
  'sensodyne',
  'listerine',
  'sorriso',
  'close up',
  'rexona',
  'gillette',
  'bic',
  'bozzano',
  'accu chek',
  'onetouch',
  'g tech',
  'freestyle',
];

const PACK_TIERS = [
  { key: 'hiper', patterns: [/\bhiper\b/, /\bhyper\b/] },
  { key: 'mega', patterns: [/\bmega\b/] },
  { key: 'jumbo', patterns: [/\bjumbo\b/] },
  { key: 'economico', patterns: [/\beconomico\b/, /\beconomica\b/, /\becono\b/] },
  { key: 'super', patterns: [/\bsuper\b/] },
  { key: 'pratico', patterns: [/\bpratico\b/, /\bpratica\b/, /\bregular\b/, /\bcompacto\b/] },
  { key: 'kit', patterns: [/\bkit\b/, /\bleve\s*\d+\s*pague/, /\bl\d+p\d+\b/, /\bpromopack\b/] },
];

const DIAPER_SUBLINES = [
  { key: 'supreme_care', patterns: [/\bsupreme\s*care\b/, /\bsupreme\b/] },
  { key: 'tripla_protecao', patterns: [/\btripla\s*protecao\b/, /\btripla\b/] },
  { key: 'natural_care', patterns: [/\bnatural\s*care\b/, /\bnatural\b/] },
  { key: 'protect_care', patterns: [/\bprotect\s*care\b/, /\bprotect\b/] },
  { key: 'confort_sec', patterns: [/\bconfort\s*sec\b/, /\bcomfort\s*sec\b/] },
  { key: 'supersec', patterns: [/\bsuper\s*sec\b/, /\bsupersec\b/] },
  { key: 'premium_care', patterns: [/\bpremium\s*care\b/, /\bpremium\b/] },
  { key: 'ultrasec', patterns: [/\bultra\s*sec\b/, /\bultrasec\b/] },
  { key: 'magic_care', patterns: [/\bmagic\s*care\b/] },
  { key: 'galinha_pintadinha', patterns: [/\bgalinha\s*pintadinha\b/] },
  { key: 'protek', patterns: [/\bprotek\b/] },
  { key: 'colo_de_algodao', patterns: [/\bcolo\s*de\s*algodao\b/] },
  { key: 'dermoprotect', patterns: [/\bdermo\s*protect\b/, /\bdermacare\b/] },
  { key: 'suave', patterns: [/\bsuave\b/] },
  { key: 'seca', patterns: [/\bseca\b/] },
  { key: 'com_abas', patterns: [/\bcom\s*abas\b/, /\bc\/?\s*abas\b/] },
  { key: 'sem_abas', patterns: [/\bsem\s*abas\b/, /\bs\/?\s*abas\b/] },
];

const NOISE_WORDS = new Set([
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
  'no',
  'na',
  'un',
  'und',
  'unid',
  'unidade',
  'unidades',
  'fraldas',
  'fralda',
  'pct',
  'pacote',
  'caixa',
  'cx',
  'kit',
  'tam',
  'tamanho',
  'tamanhos',
  'infantil',
  'bebe',
  'nova',
  'novo',
  'oferta',
  'promocao',
  'leve',
  'pague',
  'gratis',
  'descartavel',
  'descartaveis',
  'unissex',
]);

export function extractPackCount(product: RecommendableProduct): number | null {
  const raw = `${product.name || ''} ${product.presentation || ''}`;
  const norm = normalizeText(raw);
  const patterns = [
    /(?:c\/|com\s+)(\d{1,3})\s*(?:fraldas?|un|und|unid|unidades?|tiras?|lencos?|toalhas?|absorventes?|comp|caps|comprimidos?|capsulas?)?\b/,
    /\b(\d{1,3})\s*(?:fraldas?|unidades?|unid|und|un|absorventes?|lencos?|toalhas?|tiras?|preservativos?)\b/,
    /\b(\d{1,3})un\b/,
  ];
  for (const rx of patterns) {
    const m = norm.match(rx);
    if (m && m[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0 && n <= 500) return n;
    }
  }
  return null;
}

export function extractVariationSize(product: RecommendableProduct): {
  label: string;
  order: number;
  kind: 'size' | 'volume' | 'fps' | 'shade' | 'variant';
} | null {
  const nameRaw = String(product.name || '');
  const presRaw = String(product.presentation || '');
  const variantAttr = String(product.variantAttribute || product.variant_attribute || '').trim();
  const fullNorm = normalizeText(`${nameRaw} ${presRaw} ${product.category || ''}`);

  // 1. Tamanhos de vestuário/fralda/luva/meia (RN, P, M, G, GG, XG, XXG, EG, SXG, M/G, G/XG)
  const isSizeableProduct =
    /\b(fralda|fraldas|calca|pants|roupinha|shortinho|luva|meia|cinta|munhequeira|joelheira|tornozeleira|tipoia|imobilizador|tala|absorvente|cueca|calcinha)\b/.test(
      fullNorm
    ) || Boolean(variantAttr && /^(tam\.?\s*)?(rn\+?|xp|p\/m|m\/g|g\/gg|g\/xg|xg\/xxg|p|m|g|gg|xg|xxg|eg|sxg)$/i.test(variantAttr));

  if (isSizeableProduct) {
    const sourceForSize = `${variantAttr} ${nameRaw} ${presRaw}`.toUpperCase();
    // Primeiro tenta combinações compostas (RN+, M/G, G/XG, P/M, G/GG) ou com prefixo TAM
    const explicitTam = sourceForSize.match(
      /\b(?:TAM(?:ANHO)?\.?\s*[:\-]?\s*)(RN\+?|XP|P\/M|M\/G|G\/GG|G\/XG|XG\/XXG|XXG|SXG|XG|GG|EG|P|M|G)\b/
    );
    if (explicitTam && explicitTam[1]) {
      const code = explicitTam[1].toUpperCase();
      return { label: code, order: SIZE_ORDER_MAP[code] ?? 99, kind: 'size' };
    }

    // Remove unidades de peso/volume (ex: "200G", "500MG", "100ML", "20M") antes de procurar P/M/G isolados
    const cleaned = sourceForSize
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:MG|ML|MCG|KG|G|L|CM|MM|M|UN|UND|UNID|FRALDAS?|W|V|FPS)\b/g, ' ')
      .replace(/\bC\/\s*\d+\b/g, ' ')
      .replace(/\b(?:DE|COM|SEM|EM|NA|NO|DO|DA|PARA)\b/g, ' ');

    // Prioriza códigos inequívocos (RN, XXG, SXG, XG, GG, EG, M/G, G/XG, P/M) antes de 1 letra (P, M, G)
    const multiChar = cleaned.match(
      /(?:^|[\s\-\(\/,])(RN\+?|P\/M|M\/G|G\/GG|G\/XG|XG\/XXG|XXG|SXG|XG|GG|EG|XP)(?=$|[\s\-\)\/,])/
    );
    if (multiChar && multiChar[1]) {
      const code = multiChar[1].toUpperCase();
      return { label: code, order: SIZE_ORDER_MAP[code] ?? 99, kind: 'size' };
    }

    // Procura P, M ou G isolados (ex: "Fralda Huggies M - Hiper 72 Fraldas")
    const singleChar = cleaned.match(/(?:^|[\s\-\(\/,])(P|M|G)(?=$|[\s\-\)\/,])/);
    if (singleChar && singleChar[1]) {
      const code = singleChar[1].toUpperCase();
      return { label: code, order: SIZE_ORDER_MAP[code] ?? 99, kind: 'size' };
    }
  }

  // 2. Protetor solar -> FPS
  if (/\b(protetor\s*solar|bloqueador\s*solar|bronzeador|solar|fps)\b/.test(fullNorm)) {
    const fpsMatch = `${nameRaw} ${presRaw}`.match(/\bFPS\s*(\d{2,3})\b/i);
    if (fpsMatch && fpsMatch[1]) {
      const n = Number(fpsMatch[1]);
      return { label: `FPS ${n}`, order: n, kind: 'fps' };
    }
  }

  // 3. Coloração / tintura capilar -> tom/numeração (ex: 5.0, 6.7, 7.1, 12.11)
  if (/\b(coloracao|tintura|tinta\s*cabelo|koleston|cor\s*e?\s*ton|casting|imedia|biocolor|maxton)\b/.test(fullNorm)) {
    const shadeMatch = nameRaw.match(/\b(\d{1,2}(?:[.,]\d{1,2}))\b/);
    if (shadeMatch && shadeMatch[1]) {
      const cleanShade = shadeMatch[1].replace(',', '.');
      return { label: `Cor ${cleanShade}`, order: parseFloat(cleanShade) || 0, kind: 'shade' };
    }
  }

  // 4. Perfumaria / drogaria por volume/peso (shampoo, condicionador, creme, desodorante, protetor, lenço)
  const volMatch = `${nameRaw} ${presRaw}`.match(/\b(\d+(?:[.,]\d+)?)\s*(ML|L|G|KG)\b/i);
  if (volMatch && volMatch[1] && volMatch[2]) {
    const rawNum = parseFloat(volMatch[1].replace(',', '.'));
    const unit = volMatch[2].toUpperCase();
    const order = unit === 'L' || unit === 'KG' ? rawNum * 1000 : rawNum;
    const displayNum = Number.isInteger(rawNum) ? String(rawNum) : String(rawNum).replace('.', ',');
    return {
      label: `${displayNum}${unit.toLowerCase()}`,
      order,
      kind: 'volume',
    };
  }

  return null;
}

function detectBrand(product: RecommendableProduct): string {
  const combined = normalizeText(`${product.name || ''} ${product.manufacturer || ''}`);
  for (const brand of KNOWN_BRANDS) {
    const rx = new RegExp(`(?:^|\\s)${brand.replace(/\s+/g, '\\s+')}(?:$|\\s)`, 'i');
    if (rx.test(combined)) {
      if (brand === 'pompom') return 'pom pom';
      if (brand === 'johnson') return 'johnsons';
      if (brand === 'cor e ton') return 'cor ton';
      return brand;
    }
  }
  const manu = normalizeText(product.manufacturer);
  if (manu && manu !== 'outros' && manu !== 'diversos' && manu !== 'generico') {
    return manu.split(' ')[0];
  }
  return '';
}

interface ProductLineProfile {
  isDiaper: boolean;
  isSwim: boolean;
  isAdultGeriatric: boolean;
  isPants: boolean;
  isNight: boolean;
  packTier: string | null;
  sublines: string[];
  brand: string;
  categoryNorm: string;
  baseTokens: string[];
  groupingSlug: string;
  variation: ReturnType<typeof extractVariationSize>;
  packCount: number | null;
}

function buildLineProfile(product: RecommendableProduct): ProductLineProfile {
  const rawName = String(product.name || '');
  const rawPres = String(product.presentation || '');
  const rawCat = String(product.category || '');
  const normName = normalizeText(rawName);
  const normAll = normalizeText(`${rawName} ${rawPres} ${rawCat} ${product.description || ''}`);
  const normNamePres = normalizeText(`${rawName} ${rawPres}`);

  const isDiaper =
    /\b(fralda|fraldas|bigfral|plenitud|biofral|cotidian|geriamax|mamypoko|babysec)\b/.test(
      normNamePres
    ) || normalizeText(rawCat).includes('fralda');

  const isSwim = /\b(piscina|praia|swimmers|little\s*swimmers|splashers|banho\s*de\s*mar|agua)\b/.test(
    normNamePres
  );

  const isAdultGeriatric =
    /\b(geriatrica|geriatrico|adulto|adulta|incontinencia|bigfral|plenitud|tena|biofral|cotidian|geriamax|confort\s*master|senior)\b/.test(
      normAll
    ) && !/\b(infantil|bebe|baby|recem\s*nascido)\b/.test(normNamePres);

  const isPants = /\b(calca|pants|roupinha|shortinho|vestir|veste\s*facil|pull\s*up)\b/.test(
    normNamePres
  );

  const isNight = /\b(noturna|noturno|noite|sleep|boa\s*noite)\b/.test(normNamePres);

  let packTier: string | null = null;
  for (const tier of PACK_TIERS) {
    if (tier.patterns.some((rx) => rx.test(normNamePres))) {
      packTier = tier.key;
      break;
    }
  }

  const sublines: string[] = [];
  for (const sub of DIAPER_SUBLINES) {
    if (sub.patterns.some((rx) => rx.test(normNamePres))) {
      sublines.push(sub.key);
    }
  }

  const brand = detectBrand(product);
  const variation = extractVariationSize(product);
  const packCount = extractPackCount(product);

  // Tokens base removendo tamanhos, quantidades por pacote, números soltos e ruído
  let stripped = normName
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:fraldas?|un|und|unid|unidades?|ml|l|mg|g|kg|mcg|cm|mm|tiras?|lencos?|toalhas?|absorventes?|comp|caps)\b/g, ' ')
    .replace(/\bc\/\s*\d+\b/g, ' ')
    .replace(/\b(?:tam|tamanho)\.?\s*(?:rn\+?|xp|p\/m|m\/g|g\/gg|g\/xg|xg\/xxg|xxg|sxg|xg|gg|eg|p|m|g)\b/g, ' ')
    .replace(/(?:^|\s)(?:rn\+?|xp|p\/m|m\/g|g\/gg|g\/xg|xg\/xxg|xxg|sxg|xg|gg|eg|p|m|g)(?=$|\s|-)/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const baseTokens = Array.from(
    new Set(
      stripped
        .split(' ')
        .filter((w) => w.length >= 3 && !NOISE_WORDS.has(w))
    )
  );

  return {
    isDiaper,
    isSwim,
    isAdultGeriatric,
    isPants,
    isNight,
    packTier,
    sublines,
    brand,
    categoryNorm: normalizeText(rawCat),
    baseTokens,
    groupingSlug: normalizeText(product.groupingSlug || product.grouping_slug || ''),
    variation,
    packCount,
  };
}

function tokenOverlapScore(a: string[], b: string[]): { matches: number; jaccard: number } {
  if (a.length === 0 || b.length === 0) return { matches: 0, jaccard: 0 };
  const setB = new Set(b);
  let matches = 0;
  for (const t of a) {
    if (setB.has(t)) matches++;
  }
  const union = new Set([...a, ...b]).size;
  return { matches, jaccard: union > 0 ? matches / union : 0 };
}

/**
 * Agrupa variações exatas da mesma linha/faixa de preço (ex: Fralda Huggies M - Hiper 72 -> RN/P/M/G/XG/XXG Hiper)
 * separando `exactSiblings` (seletor rápido no topo) de `relatedLineItems` (ordenados por proximidade de preço).
 */
export function findExactLineVariations<T extends RecommendableProduct>(
  currentProduct: T | null | undefined,
  catalogProducts: T[]
): ExactLineVariationsResult<T> {
  if (!currentProduct || !Array.isArray(catalogProducts) || catalogProducts.length === 0) {
    return {
      exactSiblings: [],
      relatedLineItems: [],
      variationKind: null,
      currentSize: null,
    };
  }

  const curProfile = buildLineProfile(currentProduct);
  const curPrice = Number(currentProduct.price) || 0;
  const curVariation = curProfile.variation;

  const exactCandidates: Array<{
    item: VariationItem<T>;
    score: number;
    hasStock: boolean;
    imgPriority: number;
  }> = [];

  const relatedCandidates: Array<{
    item: VariationItem<T>;
    isSecondarySubline: boolean;
    lineScore: number;
    priceDiff: number;
    hasStock: boolean;
    imgPriority: number;
  }> = [];

  for (const candidate of catalogProducts) {
    if (!candidate || !candidate.id || candidate.id === currentProduct.id) continue;
    if (candidate.active === false) continue;
    const candPrice = Number(candidate.price) || 0;
    if (candPrice <= 0) continue;

    const candProfile = buildLineProfile(candidate);

    // 1. Compatibilidade básica de categoria / tipo de produto
    const sameGroupingSlug =
      Boolean(curProfile.groupingSlug) && curProfile.groupingSlug === candProfile.groupingSlug;

    if (curProfile.isDiaper !== candProfile.isDiaper && !sameGroupingSlug) {
      continue;
    }

    const sameCategory =
      Boolean(curProfile.categoryNorm) &&
      Boolean(candProfile.categoryNorm) &&
      curProfile.categoryNorm === candProfile.categoryNorm;

    const sameBrand =
      Boolean(curProfile.brand) &&
      Boolean(candProfile.brand) &&
      curProfile.brand === candProfile.brand;

    const overlap = tokenOverlapScore(curProfile.baseTokens, candProfile.baseTokens);

    // Precisa compartilhar marca OU groupingSlug OU forte sobreposição de tokens na mesma categoria
    if (!sameGroupingSlug) {
      if (!sameBrand && (!sameCategory || overlap.matches < 2)) {
        continue;
      }
      if (!sameCategory && !curProfile.isDiaper && overlap.matches < 2) {
        continue;
      }
    }

    // Evitar misturar produtos completamente diferentes da mesma marca (ex: Fralda Huggies vs Lenço Huggies)
    if (!curProfile.isDiaper && !sameGroupingSlug && overlap.matches < 1) {
      continue;
    }

    const priceDiff = Math.abs(candPrice - curPrice);
    const priceRatio = curPrice > 0 ? priceDiff / curPrice : 1;

    // 2. Travas rígidas anti-mistura de sublinhas para exactSiblings
    const swimMismatch = curProfile.isSwim !== candProfile.isSwim;
    const adultMismatch = curProfile.isAdultGeriatric !== candProfile.isAdultGeriatric;
    const pantsMismatch = curProfile.isPants !== candProfile.isPants;
    const nightMismatch = curProfile.isNight !== candProfile.isNight;

    // Sublinha explícita (ex: Supreme Care vs Tripla Proteção vs Natural Care)
    const bothHaveSublines =
      curProfile.sublines.length > 0 && candProfile.sublines.length > 0;
    const sharedSublines = curProfile.sublines.filter((s) => candProfile.sublines.includes(s));
    const sublineConflict = bothHaveSublines && sharedSublines.length === 0;

    // Tier de pacote (ex: Hiper vs Mega vs Jumbo vs Econômico)
    const bothHavePackTier = Boolean(curProfile.packTier) && Boolean(candProfile.packTier);
    const packTierConflict = bothHavePackTier && curProfile.packTier !== candProfile.packTier;
    const samePackTier = bothHavePackTier && curProfile.packTier === candProfile.packTier;

    const sameVariationKind =
      Boolean(curVariation) &&
      Boolean(candProfile.variation) &&
      curVariation!.kind === candProfile.variation!.kind;

    const isClearSizeVariation =
      sameVariationKind &&
      curVariation!.kind === 'size' &&
      candProfile.variation!.label !== curVariation!.label;

    const isClearOtherVariation =
      sameVariationKind &&
      curVariation!.kind !== 'size' &&
      candProfile.variation!.label !== curVariation!.label;

    const isHardSublineConflict =
      swimMismatch || adultMismatch || pantsMismatch || nightMismatch || sublineConflict;

    const hasStock = Number(candidate.stock) > 0;
    const imgPriority = getImagePriorityScore(candidate);

    // 3. Decisão: É irmão exato (exactSiblings) ou item relacionado da linha (relatedLineItems)?
    let isExactSibling = false;

    if (!isHardSublineConflict && !packTierConflict) {
      if (sameGroupingSlug && (isClearSizeVariation || isClearOtherVariation || priceRatio <= 0.15)) {
        isExactSibling = true;
      } else if (curProfile.isDiaper && sameBrand && isClearSizeVariation) {
        // Para fraldas: mesma marca + sem conflito de sublinha/tier + preço dentro de ±10%
        // (ou ±20% quando ambos têm exatamente o mesmo tier, ex: Hiper, para tolerar pequenas variações de preço do ERP)
        const withinExactPrice = priceRatio <= 0.105;
        const withinTierPrice = samePackTier && priceRatio <= 0.22;
        const sameNameTokens = overlap.matches >= Math.min(2, curProfile.baseTokens.length) || sharedSublines.length > 0 || samePackTier;
        if (sameNameTokens && (withinExactPrice || withinTierPrice)) {
          // Se apenas um tem packTier declarado (ex: atual é "Hiper" e candidato não diz "Hiper"),
          // exigir preço muito próximo (±10%) para não misturar pacote pequeno com Hiper
          if (Boolean(curProfile.packTier) !== Boolean(candProfile.packTier)) {
            isExactSibling = withinExactPrice;
          } else {
            isExactSibling = true;
          }
        }
      } else if (!curProfile.isDiaper && (isClearSizeVariation || isClearOtherVariation)) {
        // Perfumaria / drogaria (protetores solares por FPS, colorações por cor, shampoos por volume, absorventes)
        const requiredOverlap = Math.min(2, Math.max(1, curProfile.baseTokens.length));
        const strongLineMatch =
          overlap.matches >= requiredOverlap && (sameBrand || sameCategory) && overlap.jaccard >= 0.45;
        if (strongLineMatch) {
          // Para volume (200ml vs 400ml) o preço varia proporcionalmente; para tamanho/cor/FPS o preço costuma ser próximo
          if (curVariation!.kind === 'volume') {
            isExactSibling = priceRatio <= 1.25;
          } else {
            isExactSibling = priceRatio <= 0.25;
          }
        }
      }
    }

    const label =
      candProfile.variation?.label ||
      (candProfile.packCount ? `${candProfile.packCount} un` : 'Variação');
    const order = candProfile.variation?.order ?? 999;
    const kind = candProfile.variation?.kind ?? 'variant';

    const variationItem: VariationItem<T> = {
      product: candidate,
      sizeLabel: label,
      sizeOrder: order,
      packCount: candProfile.packCount,
      isCurrent: false,
      variationKind: kind,
      priceDiff,
    };

    if (isExactSibling) {
      let score = 0;
      if (sameGroupingSlug) score += 200;
      if (samePackTier) score += 100;
      score += sharedSublines.length * 60;
      score += overlap.matches * 25;
      score += Math.max(0, 50 - priceRatio * 200);
      if (hasStock) score += 40;
      score += imgPriority * 15;

      exactCandidates.push({
        item: variationItem,
        score,
        hasStock,
        imgPriority,
      });
    } else {
      // Candidato da mesma marca/linha (outros pacotes, outros tiers, ou sublinhas secundárias)
      // Evita incluir itens de categoria completamente desconexa
      if (sameBrand || sameGroupingSlug || (sameCategory && overlap.matches >= 2)) {
        const isSecondarySubline = swimMismatch || adultMismatch;
        let lineScore = 0;
        if (sameGroupingSlug) lineScore += 150;
        if (sameBrand) lineScore += 40;
        if (sameCategory) lineScore += 25;
        if (samePackTier) lineScore += 45;
        if (!pantsMismatch) lineScore += 25;
        if (!nightMismatch) lineScore += 15;
        lineScore += sharedSublines.length * 50;
        lineScore += overlap.matches * 20;

        relatedCandidates.push({
          item: variationItem,
          isSecondarySubline,
          lineScore,
          priceDiff,
          hasStock,
          imgPriority,
        });
      }
    }
  }

  // Deduplicar exactSiblings por sizeLabel (se houver 2 produtos "G", ficar com o melhor score/estoque/preço próximo)
  const siblingBySize = new Map<string, typeof exactCandidates[number]>();
  for (const cand of exactCandidates) {
    const key = cand.item.sizeLabel.toUpperCase();
    const existing = siblingBySize.get(key);
    if (!existing) {
      siblingBySize.set(key, cand);
    } else {
      // Preferir: tem estoque > preço mais próximo > melhor score > melhor imagem
      const candBetter =
        (cand.hasStock && !existing.hasStock) ||
        (cand.hasStock === existing.hasStock && cand.score > existing.score);
      if (candBetter) {
        siblingBySize.set(key, cand);
      }
    }
  }

  const resolvedSiblings: VariationItem<T>[] = Array.from(siblingBySize.values()).map((c) => c.item);

  // Incluir o produto atual em exactSiblings se houver pelo menos 1 irmão exato encontrado
  if (resolvedSiblings.length > 0 && curVariation) {
    resolvedSiblings.push({
      product: currentProduct,
      sizeLabel: curVariation.label,
      sizeOrder: curVariation.order,
      packCount: curProfile.packCount,
      isCurrent: true,
      variationKind: curVariation.kind,
      priceDiff: 0,
    });
  }

  // Ordenação natural dos tamanhos (RN, P, M, G, GG, XG, XXG, EG, SXG ou volume/FPS crescente)
  resolvedSiblings.sort((a, b) => {
    if (a.sizeOrder !== b.sizeOrder) return a.sizeOrder - b.sizeOrder;
    return a.sizeLabel.localeCompare(b.sizeLabel, 'pt-BR', { numeric: true });
  });

  // Ordenar relatedLineItems:
  // 1. Sublinhas compatíveis primeiro (piscina/geriátrica pro final quando atual é fralda infantil comum)
  // 2. Estoque disponível primeiro
  // 3. Similaridade de linha + PROXIMIDADE DE PREÇO ao produto atual (NÃO menor preço absoluto!)
  const exactIds = new Set(resolvedSiblings.map((s) => s.product.id));
  const sortedRelated = relatedCandidates
    .filter((c) => !exactIds.has(c.item.product.id))
    .sort((a, b) => {
      if (a.isSecondarySubline !== b.isSecondarySubline) {
        return a.isSecondarySubline ? 1 : -1;
      }
      if (a.hasStock !== b.hasStock) {
        return a.hasStock ? -1 : 1;
      }
      // Agrupar por faixa de proximidade de preço + linha
      const aPriceNear = curPrice > 0 ? a.priceDiff / curPrice : a.priceDiff;
      const bPriceNear = curPrice > 0 ? b.priceDiff / curPrice : b.priceDiff;
      const aRank = a.lineScore - aPriceNear * 90 + a.imgPriority * 12;
      const bRank = b.lineScore - bPriceNear * 90 + b.imgPriority * 12;
      if (Math.abs(bRank - aRank) > 10) return bRank - aRank;
      if (Math.abs(a.priceDiff - b.priceDiff) > 0.01) return a.priceDiff - b.priceDiff;
      return b.imgPriority - a.imgPriority;
    })
    .map((c) => c.item);

  return {
    exactSiblings: resolvedSiblings,
    relatedLineItems: sortedRelated,
    variationKind: curVariation?.kind ?? null,
    currentSize: curVariation?.label ?? null,
  };
}

// ============================================================================
// 5. MOTOR HÍBRIDO DE CROSS-SELL (BLOCO 1 COMPLEMENTAR + BLOCO 2 IMPULSO)
// ============================================================================

type ProductSubtype =
  | 'fralda_infantil'
  | 'fralda_geriatrica'
  | 'lenco_umedecido'
  | 'pomada_assadura'
  | 'sabonete_bebe'
  | 'shampoo_bebe'
  | 'algodao_haste'
  | 'protetor_colchao'
  | 'shampoo'
  | 'condicionador'
  | 'mascara_capilar'
  | 'creme_pentear_oleo'
  | 'coloracao_capilar'
  | 'protetor_solar'
  | 'pos_sol_hidratante'
  | 'protetor_labial'
  | 'sabonete_facial_micelar'
  | 'creme_dental'
  | 'escova_dental'
  | 'fio_dental'
  | 'enxaguante_bucal'
  | 'diabetes_aparelho'
  | 'tira_reagente'
  | 'lanceta'
  | 'alcool_antisseptico'
  | 'absorvente_feminino'
  | 'sabonete_intimo'
  | 'barbear'
  | 'pos_barba_espuma'
  | 'desodorante'
  | 'curativo_gaze'
  | 'dor_febre'
  | 'gripe_resfriado'
  | 'alergia_rinite'
  | 'estomago_digestao'
  | 'vitamina_c_imunidade'
  | 'soro_nasal'
  | 'pastilha_garganta'
  | 'termometro'
  | 'probiotico_reidratante'
  | 'colirio_lubrificante'
  | 'conveniencia_doce'
  | 'preservativo'
  | 'lubrificante_intimo'
  | 'outro';

function detectProductSubtype(product: RecommendableProduct): ProductSubtype {
  const namePres = normalizeText(`${product.name || ''} ${product.presentation || ''}`);
  const full = normalizeText(
    `${product.name || ''} ${product.presentation || ''} ${product.category || ''} ${product.indications || ''}`
  );

  // Fraldas (infantil vs geriátrica)
  if (/\b(fralda|fraldas|bigfral|plenitud|biofral|cotidian|geriamax|mamypoko|babysec)\b/.test(namePres)) {
    const isAdult =
      /\b(geriatrica|geriatrico|adulto|adulta|incontinencia|bigfral|plenitud|tena|biofral|cotidian|geriamax)\b/.test(
        full
      ) && !/\b(infantil|bebe|baby|recem\s*nascido)\b/.test(namePres);
    return isAdult ? 'fralda_geriatrica' : 'fralda_infantil';
  }

  // Cuidados bebê & higiene complementar
  if (/\b(toalha\s*umedecida|toalhas\s*umedecidas|lenco\s*umedecido|lencos\s*umedecidos|umedecid[ao]s?)\b/.test(namePres)) {
    return 'lenco_umedecido';
  }
  if (/\b(assadura|assaduras|hipoglos|bepantol\s*baby|dermodex|babymed|cetaphil\s*baby|creme\s*barreira|pasta\s*d\s*agua|oxido\s*de\s*zinco)\b/.test(full)) {
    return 'pomada_assadura';
  }
  if (/\b(protetor\s*de\s*colchao|lencol\s*descartavel|tapete\s*higienico\s*adulto|forro\s*geriatrico)\b/.test(full)) {
    return 'protetor_colchao';
  }
  if (/\b(algodao|hastes?\s*flexiveis|cotonete|cotonetes)\b/.test(namePres)) {
    return 'algodao_haste';
  }
  if (/\b(sabonete)\b/.test(namePres) && /\b(bebe|baby|infantil|recem\s*nascido|glicerina\s*bebe|granado\s*bebe|johnsons?)\b/.test(full)) {
    return 'sabonete_bebe';
  }
  if (/\b(shampoo|colonia|agua\s*de\s*colonia|talco)\b/.test(namePres) && /\b(bebe|baby|infantil|kids|johnsons?|granado\s*bebe)\b/.test(full)) {
    return 'shampoo_bebe';
  }

  // Cabelos
  if (/\b(coloracao|tintura|tinta\s*cabelo|koleston|cor\s*e?\s*ton|casting|imedia|biocolor|maxton)\b/.test(namePres)) {
    return 'coloracao_capilar';
  }
  if (/\b(shampoo|xampu)\b/.test(namePres) && !/\bcondicionador\b/.test(namePres)) {
    return 'shampoo';
  }
  if (/\b(condicionador)\b/.test(namePres) && !/\bshampoo\b/.test(namePres)) {
    return 'condicionador';
  }
  if (/\b(mascara\s*(capilar|hidratacao|tratamento|reparadora|nutritiva)|creme\s*de\s*tratamento)\b/.test(namePres)) {
    return 'mascara_capilar';
  }
  if (/\b(creme\s*(para|de)\s*pentear|leave[\s-]*in|oleo\s*(reparador|capilar|extraordinario)|reparador\s*de\s*pontas|serum\s*capilar)\b/.test(namePres)) {
    return 'creme_pentear_oleo';
  }

  // Proteção solar & pele facial
  if (/\b(protetor\s*solar|bloqueador\s*solar|filtro\s*solar|sundown|episol|minesol|anasol|nivea\s*sun)\b/.test(namePres)) {
    return 'protetor_solar';
  }
  if (/\b(pos[\s-]*sol|hidratante\s*corporal|locao\s*hidratante|aloe\s*vera|caladryl)\b/.test(namePres)) {
    return 'pos_sol_hidratante';
  }
  if (/\b(protetor\s*labial|lip\s*balm|hidratante\s*labial|manteiga\s*de\s*cacau|carmex|carmed|nivea\s*lip)\b/.test(namePres)) {
    return 'protetor_labial';
  }
  if (/\b(agua\s*micelar|sabonete\s*facial|gel\s*de\s*limpeza\s*facial|espuma\s*facial|demaquilante)\b/.test(namePres)) {
    return 'sabonete_facial_micelar';
  }

  // Higiene bucal
  if (/\b(fio\s*dental|fita\s*dental)\b/.test(namePres)) return 'fio_dental';
  if (/\b(enxaguante|antisseptico\s*bucal|listerine|periogard|plax|enxaguatorio)\b/.test(namePres)) return 'enxaguante_bucal';
  if (/\b(escova\s*dental|escova\s*de\s*dente)\b/.test(namePres)) return 'escova_dental';
  if (/\b(creme\s*dental|pasta\s*de\s*dente|gel\s*dental|colgate|sensodyne|sorriso|oral[\s-]*b\s*pasta)\b/.test(namePres)) {
    return 'creme_dental';
  }

  // Diabetes / glicemia
  if (/\b(tira\s*reagente|tiras\s*reagentes|tiras?\s*glicemia|fita\s*glicemia|accu[\s-]*chek.*tira|g[\s-]*tech.*tira|onetouch.*tira)\b/.test(namePres)) {
    return 'tira_reagente';
  }
  if (/\b(lanceta|lancetas|lancetador)\b/.test(namePres)) return 'lanceta';
  if (/\b(glicosimetro|monitor\s*de\s*glicemia|aparelho\s*(de\s*)?glicemia|medidor\s*de\s*glicose|freestyle\s*libre|insulina)\b/.test(full)) {
    return 'diabetes_aparelho';
  }

  // Primeiros socorros & antissépticos
  if (/\b(alcool\s*70|alcool\s*gel|antisseptico|merthiolate|clorexidina|agua\s*oxigenada|povidine|nebacetin)\b/.test(namePres)) {
    return 'alcool_antisseptico';
  }
  if (/\b(curativo|band[\s-]*aid|gaze|esparadrapo|micropore|atadura)\b/.test(namePres)) {
    return 'curativo_gaze';
  }

  // Íntimo / feminino / masculino
  if (/\b(sabonete\s*intimo|dermacyd|lucretin|nivea\s*intimo)\b/.test(namePres)) return 'sabonete_intimo';
  if (/\b(absorvente|protetor\s*diario|sempre\s*livre|intimus|always|carefree)\b/.test(namePres)) return 'absorvente_feminino';
  if (/\b(pos[\s-]*barba|espuma\s*de\s*barbear|gel\s*de\s*barbear|creme\s*de\s*barbear)\b/.test(namePres)) return 'pos_barba_espuma';
  if (/\b(aparelho\s*de\s*barbear|prestobarba|lamina\s*de\s*barbear|carga\s*gillette|gillette|barbeador)\b/.test(namePres)) return 'barbear';
  if (/\b(desodorante|antitranspirante|rexona|dove\s*roll|old\s*spice|nivea\s*men\s*aero)\b/.test(namePres)) return 'desodorante';
  if (/\b(preservativo|camisinha|jontex|olla|prudence|blowtex)\b/.test(namePres)) return 'preservativo';
  if (/\b(lubrificante\s*intimo|k[\s-]*med|ky\s*gel|gel\s*lubrificante)\b/.test(namePres)) return 'lubrificante_intimo';

  // Medicamentos comuns (NÃO controlados) e suporte de saúde
  if (/\b(termometro)\b/.test(namePres)) return 'termometro';
  if (/\b(pastilha|strepsils|benalet|cepacol|ciflogex|neopiridin|valda|spray\s*garganta|propolis)\b/.test(namePres)) {
    return 'pastilha_garganta';
  }
  if (/\b(soro\s*fisiologico|sorine|neosoro|rinosoro|maresis|snif|lavagem\s*nasal|spray\s*nasal|descongestionante\s*nasal)\b/.test(namePres)) {
    return 'soro_nasal';
  }
  if (/\b(vitamina\s*c|acido\s*ascorbico|redoxon|cewin|targifor|energil|lavitan|centrum|polivitaminico|multivitaminico|imunidade|zinco)\b/.test(namePres)) {
    return 'vitamina_c_imunidade';
  }
  if (/\b(probiotico|floratil|enterogermina|repoflor|reidratante|pedialyte|soro\s*oral|floralyte|simbiotico)\b/.test(namePres)) {
    return 'probiotico_reidratante';
  }
  if (/\b(colirio|lagrima\s*artificial|systane|hyabak|optive|lacrifilm|refresh)\b/.test(namePres)) {
    return 'colirio_lubrificante';
  }
  if (/\b(antigripal|benegrip|cimegripe|multigrip|resfenol|coristina|naldecon|vick|gripe|resfriado|xarope\s*tosse|expectorante)\b/.test(full)) {
    return 'gripe_resfriado';
  }
  if (/\b(antialergico|loratadina|desloratadina|allegra|fexofenadina|cetirizina|polaramine|histamin|rinite|alergia)\b/.test(full)) {
    return 'alergia_rinite';
  }
  if (/\b(antiacido|sal\s*de\s*fruta|eno|estomazil|sonrisal|epocler|engov|luftal|simeticona|buscopan|omeprazol|pantoprazol|digestivo|azia|estomago|queimacao)\b/.test(full)) {
    return 'estomago_digestao';
  }
  if (/\b(dipirona|paracetamol|ibuprofeno|novalgina|tylenol|advil|alivium|dorflex|neosaldina|buscoduo|torsilax|analgesico|antitermico|dor\s*e\s*febre|enxaqueca)\b/.test(full)) {
    return 'dor_febre';
  }

  // Conveniência / impulso rápido
  if (/\b(chocolate|bombom|bala|balas|chiclete|halls|mentos|trident|fini|barra\s*de\s*cereal|barra\s*proteica|biscoito|agua\s*mineral|energetico|paçoca|pacoca|drop|drops)\b/.test(full)) {
    return 'conveniencia_doce';
  }

  return 'outro';
}

interface AffinityRule {
  targets: Array<{
    subtype: ProductSubtype;
    weight: number;
    reason: string;
    preferSameBrand?: boolean;
  }>;
  avoidPediatricIfNotSource?: boolean;
}

const COMPLEMENTARY_AFFINITY_MAP: Partial<Record<ProductSubtype, AffinityRule>> = {
  fralda_infantil: {
    targets: [
      { subtype: 'lenco_umedecido', weight: 100, reason: 'Combina com Fralda', preferSameBrand: true },
      { subtype: 'pomada_assadura', weight: 95, reason: 'Proteção Bebê' },
      { subtype: 'sabonete_bebe', weight: 82, reason: 'Cuidado Bebê', preferSameBrand: true },
      { subtype: 'shampoo_bebe', weight: 78, reason: 'Banho do Bebê', preferSameBrand: true },
      { subtype: 'algodao_haste', weight: 74, reason: 'Higiene Bebê' },
    ],
  },
  fralda_geriatrica: {
    targets: [
      { subtype: 'pomada_assadura', weight: 100, reason: 'Proteção da Pele' },
      { subtype: 'lenco_umedecido', weight: 95, reason: 'Higiene Diária', preferSameBrand: true },
      { subtype: 'protetor_colchao', weight: 90, reason: 'Proteção Extra' },
      { subtype: 'pos_sol_hidratante', weight: 76, reason: 'Hidratação' },
      { subtype: 'algodao_haste', weight: 70, reason: 'Higiene' },
    ],
  },
  lenco_umedecido: {
    targets: [
      { subtype: 'pomada_assadura', weight: 92, reason: 'Proteção da Pele' },
      { subtype: 'sabonete_bebe', weight: 84, reason: 'Cuidado Bebê', preferSameBrand: true },
      { subtype: 'algodao_haste', weight: 78, reason: 'Higiene' },
      { subtype: 'shampoo_bebe', weight: 74, reason: 'Banho do Bebê', preferSameBrand: true },
    ],
  },
  pomada_assadura: {
    targets: [
      { subtype: 'lenco_umedecido', weight: 96, reason: 'Higiene Suave', preferSameBrand: true },
      { subtype: 'sabonete_bebe', weight: 84, reason: 'Cuidado Bebê' },
      { subtype: 'algodao_haste', weight: 78, reason: 'Higiene' },
    ],
  },
  shampoo: {
    targets: [
      { subtype: 'condicionador', weight: 100, reason: 'Par Perfeito', preferSameBrand: true },
      { subtype: 'mascara_capilar', weight: 90, reason: 'Tratamento', preferSameBrand: true },
      { subtype: 'creme_pentear_oleo', weight: 85, reason: 'Finalização', preferSameBrand: true },
    ],
  },
  condicionador: {
    targets: [
      { subtype: 'shampoo', weight: 100, reason: 'Par Perfeito', preferSameBrand: true },
      { subtype: 'mascara_capilar', weight: 90, reason: 'Tratamento', preferSameBrand: true },
      { subtype: 'creme_pentear_oleo', weight: 85, reason: 'Finalização', preferSameBrand: true },
    ],
  },
  mascara_capilar: {
    targets: [
      { subtype: 'shampoo', weight: 92, reason: 'Linha Capilar', preferSameBrand: true },
      { subtype: 'condicionador', weight: 90, reason: 'Linha Capilar', preferSameBrand: true },
      { subtype: 'creme_pentear_oleo', weight: 85, reason: 'Finalização', preferSameBrand: true },
    ],
  },
  coloracao_capilar: {
    targets: [
      { subtype: 'mascara_capilar', weight: 96, reason: 'Pós-Coloração', preferSameBrand: true },
      { subtype: 'shampoo', weight: 86, reason: 'Cuidado Capilar', preferSameBrand: true },
      { subtype: 'condicionador', weight: 84, reason: 'Cuidado Capilar', preferSameBrand: true },
      { subtype: 'creme_pentear_oleo', weight: 80, reason: 'Brilho e Proteção', preferSameBrand: true },
    ],
  },
  protetor_solar: {
    targets: [
      { subtype: 'pos_sol_hidratante', weight: 98, reason: 'Cuidado Pós-Sol', preferSameBrand: true },
      { subtype: 'protetor_labial', weight: 92, reason: 'Proteção Labial', preferSameBrand: true },
      { subtype: 'sabonete_facial_micelar', weight: 88, reason: 'Limpeza Facial', preferSameBrand: true },
    ],
  },
  creme_dental: {
    targets: [
      { subtype: 'fio_dental', weight: 98, reason: 'Higiene Completa', preferSameBrand: true },
      { subtype: 'enxaguante_bucal', weight: 95, reason: 'Proteção Bucal', preferSameBrand: true },
      { subtype: 'escova_dental', weight: 90, reason: 'Higiene Bucal', preferSameBrand: true },
    ],
  },
  escova_dental: {
    targets: [
      { subtype: 'creme_dental', weight: 98, reason: 'Higiene Completa', preferSameBrand: true },
      { subtype: 'fio_dental', weight: 94, reason: 'Higiene Completa', preferSameBrand: true },
      { subtype: 'enxaguante_bucal', weight: 90, reason: 'Proteção Bucal', preferSameBrand: true },
    ],
  },
  enxaguante_bucal: {
    targets: [
      { subtype: 'fio_dental', weight: 96, reason: 'Higiene Completa', preferSameBrand: true },
      { subtype: 'creme_dental', weight: 92, reason: 'Higiene Bucal', preferSameBrand: true },
      { subtype: 'escova_dental', weight: 88, reason: 'Higiene Bucal', preferSameBrand: true },
    ],
  },
  fio_dental: {
    targets: [
      { subtype: 'enxaguante_bucal', weight: 96, reason: 'Proteção Bucal', preferSameBrand: true },
      { subtype: 'creme_dental', weight: 92, reason: 'Higiene Bucal', preferSameBrand: true },
      { subtype: 'escova_dental', weight: 88, reason: 'Higiene Bucal', preferSameBrand: true },
    ],
  },
  diabetes_aparelho: {
    targets: [
      { subtype: 'tira_reagente', weight: 100, reason: 'Essencial Glicemia', preferSameBrand: true },
      { subtype: 'lanceta', weight: 96, reason: 'Essencial Glicemia', preferSameBrand: true },
      { subtype: 'algodao_haste', weight: 82, reason: 'Higiene na Coleta' },
      { subtype: 'alcool_antisseptico', weight: 80, reason: 'Assepsia' },
    ],
  },
  tira_reagente: {
    targets: [
      { subtype: 'lanceta', weight: 100, reason: 'Essencial Glicemia', preferSameBrand: true },
      { subtype: 'algodao_haste', weight: 84, reason: 'Higiene na Coleta' },
      { subtype: 'alcool_antisseptico', weight: 82, reason: 'Assepsia' },
    ],
  },
  lanceta: {
    targets: [
      { subtype: 'tira_reagente', weight: 100, reason: 'Essencial Glicemia', preferSameBrand: true },
      { subtype: 'algodao_haste', weight: 84, reason: 'Higiene na Coleta' },
      { subtype: 'alcool_antisseptico', weight: 82, reason: 'Assepsia' },
    ],
  },
  absorvente_feminino: {
    targets: [
      { subtype: 'sabonete_intimo', weight: 98, reason: 'Cuidado Íntimo' },
      { subtype: 'lenco_umedecido', weight: 84, reason: 'Higiene Íntima' },
      { subtype: 'dor_febre', weight: 82, reason: 'Alívio Rápido' },
      { subtype: 'pos_sol_hidratante', weight: 74, reason: 'Bem-Estar' },
    ],
  },
  barbear: {
    targets: [
      { subtype: 'pos_barba_espuma', weight: 100, reason: 'Barbear Completo', preferSameBrand: true },
      { subtype: 'desodorante', weight: 88, reason: 'Cuidado Diário', preferSameBrand: true },
      { subtype: 'shampoo', weight: 76, reason: 'Cuidado Masculino', preferSameBrand: true },
    ],
  },
  curativo_gaze: {
    targets: [
      { subtype: 'alcool_antisseptico', weight: 100, reason: 'Primeiros Socorros' },
      { subtype: 'soro_nasal', weight: 86, reason: 'Limpeza de Ferida' },
      { subtype: 'algodao_haste', weight: 84, reason: 'Primeiros Socorros' },
    ],
  },
  preservativo: {
    targets: [
      { subtype: 'lubrificante_intimo', weight: 100, reason: 'Combina com o Item', preferSameBrand: true },
      { subtype: 'sabonete_intimo', weight: 78, reason: 'Cuidado Íntimo' },
    ],
  },
  // Medicamentos comuns NÃO controlados -> complementares úteis (também não controlados)
  dor_febre: {
    targets: [
      { subtype: 'vitamina_c_imunidade', weight: 95, reason: 'Imunidade' },
      { subtype: 'termometro', weight: 92, reason: 'Acompanhamento' },
      { subtype: 'soro_nasal', weight: 86, reason: 'Alívio Respiratório' },
      { subtype: 'pastilha_garganta', weight: 82, reason: 'Alívio Garganta' },
      { subtype: 'probiotico_reidratante', weight: 78, reason: 'Hidratação' },
    ],
  },
  gripe_resfriado: {
    targets: [
      { subtype: 'vitamina_c_imunidade', weight: 100, reason: 'Imunidade' },
      { subtype: 'soro_nasal', weight: 96, reason: 'Descongestionante Nasal' },
      { subtype: 'pastilha_garganta', weight: 92, reason: 'Alívio Garganta' },
      { subtype: 'termometro', weight: 86, reason: 'Acompanhamento' },
      { subtype: 'probiotico_reidratante', weight: 78, reason: 'Hidratação' },
    ],
  },
  alergia_rinite: {
    targets: [
      { subtype: 'soro_nasal', weight: 100, reason: 'Lavagem Nasal' },
      { subtype: 'colirio_lubrificante', weight: 92, reason: 'Alívio Ocular' },
      { subtype: 'vitamina_c_imunidade', weight: 82, reason: 'Imunidade' },
    ],
  },
  estomago_digestao: {
    targets: [
      { subtype: 'probiotico_reidratante', weight: 100, reason: 'Equilíbrio Intestinal' },
      { subtype: 'vitamina_c_imunidade', weight: 78, reason: 'Bem-Estar' },
      { subtype: 'dor_febre', weight: 72, reason: 'Cuidado Diário' },
    ],
  },
  vitamina_c_imunidade: {
    targets: [
      { subtype: 'soro_nasal', weight: 86, reason: 'Cuidado Respiratório' },
      { subtype: 'pastilha_garganta', weight: 84, reason: 'Cuidado Diário' },
      { subtype: 'probiotico_reidratante', weight: 82, reason: 'Saúde & Imunidade' },
    ],
  },
};

function isPediatricProduct(product: RecommendableProduct): boolean {
  const norm = normalizeText(`${product.name || ''} ${product.category || ''}`);
  return /\b(infantil|bebe|baby|pediatrico|pediatrica|fralda\s*infantil|kids|recem\s*nascido)\b/.test(norm);
}

function hasActivePromo(product: RecommendableProduct): boolean {
  if (product.has_active_promo) return true;
  if (product.isFeatured || product.is_featured) return true;
  const orig = Number(product.originalPrice ?? product.original_price ?? 0);
  const price = Number(product.price ?? 0);
  if (orig > price && price > 0) return true;
  const promoType = String(product.promotionType || product.promotion_type || '').toUpperCase();
  return promoType === 'DISCOUNT' || promoType === 'BUY_X_PAY_Y' || promoType === 'COMBO';
}

type ImpulseBucket = 'promo' | 'convenience' | 'hygiene_perfumery' | 'common_meds';

function classifyImpulseBucket(product: RecommendableProduct, subtype: ProductSubtype): ImpulseBucket {
  if (hasActivePromo(product)) return 'promo';
  if (subtype === 'conveniencia_doce') return 'convenience';

  const catNorm = normalizeText(`${product.category || ''} ${product.department || ''} ${product.name || ''}`);
  if (
    /\b(conveniencia|alimento|bebida|doce|chocolate|bala|snack|bomboniere)\b/.test(catNorm)
  ) {
    return 'convenience';
  }
  if (
    /\b(medicamento|analgesico|antigripal|vitamina|suplemento|dor|febre|gripe|estomago|digestivo|alergia|soro|colirio|mip|otc|isento)\b/.test(
      catNorm
    ) ||
    [
      'dor_febre',
      'gripe_resfriado',
      'alergia_rinite',
      'estomago_digestao',
      'vitamina_c_imunidade',
      'soro_nasal',
      'pastilha_garganta',
      'probiotico_reidratante',
      'colirio_lubrificante',
    ].includes(subtype)
  ) {
    return 'common_meds';
  }
  return 'hygiene_perfumery';
}

/**
 * Motor híbrido de sugestões ("O que outros clientes levaram" / Cross-sell no Carrinho e Chat):
 * - BLOCO 1 (primeiros ~4–5 itens): Complementares reais pelo mapa de afinidade (nunca repete o mesmo subtipo do item de origem).
 * - BLOCO 2 (restante até `limit`): Compra por impulso pseudo-aleatória controlada por `shuffleSeed`,
 *   misturando ofertas, conveniência, higiene/perfumaria e medicamentos comuns não controlados,
 *   sem repetir a mesma categoria consecutivamente.
 */
export function findComplementarySuggestions<T extends RecommendableProduct>(
  sourceProducts: T | T[] | null | undefined,
  catalogProducts: T[],
  options: ComplementarySuggestionOptions = {}
): SuggestedProduct<T>[] {
  const limit = Math.max(1, options.limit ?? 10);
  const preferBlock1Count = Math.min(limit, options.preferBlock1Count ?? (limit >= 8 ? 5 : Math.ceil(limit * 0.55)));
  const sources = (Array.isArray(sourceProducts) ? sourceProducts : sourceProducts ? [sourceProducts] : []).filter(
    (p): p is T => Boolean(p && p.id)
  );

  if (!Array.isArray(catalogProducts) || catalogProducts.length === 0) {
    return [];
  }

  const excludedIds = new Set<string>(options.excludeIds || []);
  for (const s of sources) excludedIds.add(s.id);

  // Deduplicar catálogo e aplicar elegibilidade (trava de controlados + estoque > 0 + preço > 0)
  const seenIds = new Set<string>();
  const allEligible: T[] = [];
  for (const p of catalogProducts) {
    if (!p || !p.id || excludedIds.has(p.id) || seenIds.has(p.id)) continue;
    if (!isEligibleForCrossSell(p)) continue;
    seenIds.add(p.id);
    allEligible.push(p);
  }

  if (allEligible.length === 0) return [];

  // Filtrar imagens válidas prioritariamente (só relaxa se o catálogo não tiver itens suficientes com foto)
  const withValidImg = allEligible.filter((p) => hasValidDisplayImage(p));
  const pool = withValidImg.length >= Math.min(limit, allEligible.length) ? withValidImg : allEligible;

  const seedBase =
    options.shuffleSeed !== undefined && options.shuffleSeed !== null && String(options.shuffleSeed).trim() !== ''
      ? String(options.shuffleSeed)
      : sources.map((s) => s.id).sort().join('|') || 'default-seed';

  const sourceSubtypes = new Set<ProductSubtype>();
  const sourceBrands = new Set<string>();
  let anySourcePediatric = false;
  let anySourceGeriatric = false;

  for (const s of sources) {
    const st = detectProductSubtype(s);
    if (st !== 'outro') sourceSubtypes.add(st);
    const b = detectBrand(s);
    if (b) sourceBrands.add(b);
    if (isPediatricProduct(s) || st === 'fralda_infantil') anySourcePediatric = true;
    if (st === 'fralda_geriatrica') anySourceGeriatric = true;
  }

  // ========================================================================
  // BLOCO 1: Complementares reais (mapa de afinidade + FBT real de pedidos)
  // ========================================================================
  const targetRules = new Map<
    ProductSubtype,
    { weight: number; reason: string; preferSameBrand: boolean }
  >();

  for (const st of sourceSubtypes) {
    const rule = COMPLEMENTARY_AFFINITY_MAP[st];
    if (!rule) continue;
    for (const t of rule.targets) {
      // Nunca sugerir o mesmo subtipo que já está sendo visto/no carrinho
      if (sourceSubtypes.has(t.subtype)) continue;
      const existing = targetRules.get(t.subtype);
      if (!existing || t.weight > existing.weight) {
        targetRules.set(t.subtype, {
          weight: t.weight,
          reason: t.reason,
          preferSameBrand: Boolean(t.preferSameBrand),
        });
      }
    }
  }

  const fbtCounts = options.fbtCounts || {};
  const salesCounts = options.salesCounts || {};

  const block1Scored: Array<{
    product: T;
    subtype: ProductSubtype;
    score: number;
    reason: string;
    badge: string;
  }> = [];

  for (const cand of pool) {
    const candSubtype = detectProductSubtype(cand);
    // Nunca repetir exatamente o mesmo subtipo do item de origem no Bloco 1
    if (candSubtype !== 'outro' && sourceSubtypes.has(candSubtype)) continue;

    // Se origem é fralda geriátrica, evitar lenço/sabonete explicitamente infantil; vice-versa
    if (anySourceGeriatric && !anySourcePediatric && isPediatricProduct(cand)) continue;
    if (!anySourcePediatric && candSubtype === 'fralda_infantil') continue;

    const rule = targetRules.get(candSubtype);
    const fbtScore = fbtCounts[cand.id] || 0;

    if (!rule && fbtScore <= 0) continue;

    const candBrand = detectBrand(cand);
    const isSameBrand = Boolean(candBrand) && sourceBrands.has(candBrand);
    const imgPriority = getImagePriorityScore(cand);

    let score = 0;
    let reason = rule?.reason || 'Comprados Juntos';
    let badge = rule?.reason || 'Combinar';

    if (rule) {
      score += rule.weight * 2;
      if (rule.preferSameBrand && isSameBrand) {
        score += 95; // Ex: Fralda Huggies -> Toalha Umedecida Huggies
        badge = 'Mesma Marca';
      }
    }

    if (fbtScore > 0) {
      score += Math.min(250, fbtScore * 40);
      if (!rule) badge = 'Comprados Juntos';
    }

    if (hasActivePromo(cand)) score += 22;
    score += imgPriority * 25;
    score += Math.min(20, (salesCounts[cand.id] || 0) * 0.5);

    // Pequeno ruído determinístico por shuffleSeed para variar entre sessões sem quebrar a relevância
    const jitter = (fnv1aHash(`${seedBase}:b1:${cand.id}`) % 1000) / 1000;
    score += jitter * 28;

    block1Scored.push({
      product: cand,
      subtype: candSubtype,
      score,
      reason,
      badge,
    });
  }

  block1Scored.sort((a, b) => b.score - a.score);

  // Selecionar Bloco 1 garantindo diversidade de subtipos (1º passe: 1 por subtipo, 2º passe: até 2 por subtipo)
  const block1Selected: SuggestedProduct<T>[] = [];
  const chosenIds = new Set<string>();
  const subtypeCount = new Map<ProductSubtype, number>();

  for (let pass = 1; pass <= 2 && block1Selected.length < preferBlock1Count; pass++) {
    for (const entry of block1Scored) {
      if (block1Selected.length >= preferBlock1Count) break;
      if (chosenIds.has(entry.product.id)) continue;
      const count = subtypeCount.get(entry.subtype) || 0;
      if (count >= pass) continue;

      chosenIds.add(entry.product.id);
      subtypeCount.set(entry.subtype, count + 1);
      block1Selected.push({
        ...entry.product,
        suggestionBadge: entry.badge,
        _suggestionBlock: 'complementary',
        _suggestionReason: entry.reason,
      });
    }
  }

  // ========================================================================
  // BLOCO 2: Compra por impulso pseudo-aleatória (seed estável)
  // Mistura promoções, conveniência, higiene/perfumaria e medicamentos comuns
  // ========================================================================
  const remainingSlots = limit - block1Selected.length;
  const block2Selected: SuggestedProduct<T>[] = [];

  if (remainingSlots > 0) {
    const remainingPool = pool.filter((p) => {
      if (chosenIds.has(p.id)) return false;
      const st = detectProductSubtype(p);
      // Nunca misturar fralda infantil com fralda geriátrica ou repetir fralda no Bloco 2
      if (
        (sourceSubtypes.has('fralda_infantil') || sourceSubtypes.has('fralda_geriatrica')) &&
        (st === 'fralda_infantil' || st === 'fralda_geriatrica')
      ) {
        return false;
      }
      // Evitar sugerir outro item idêntico ao subtipo da origem se houver bastante catálogo
      if (st !== 'outro' && sourceSubtypes.has(st) && pool.length > limit * 2) return false;
      // Evitar poluir produto adulto com item infantil/bebê (ou vice-versa)
      if (!anySourcePediatric && isPediatricProduct(p) && pool.length > limit * 2) return false;
      if (anySourcePediatric && !anySourceGeriatric && st === 'fralda_geriatrica') return false;
      return true;
    });

    const buckets: Record<ImpulseBucket, T[]> = {
      promo: [],
      convenience: [],
      hygiene_perfumery: [],
      common_meds: [],
    };

    for (const p of remainingPool) {
      const st = detectProductSubtype(p);
      const bucket = classifyImpulseBucket(p, st);
      buckets[bucket].push(p);
    }

    // Dentro de cada bucket, priorizar Supabase Storage + embaralhamento determinístico por shuffleSeed
    const sortAndShuffleBucket = (list: T[], bucketKey: string): T[] => {
      const storageItems = list.filter((p) => getImagePriorityScore(p) === 2);
      const otherImgItems = list.filter((p) => getImagePriorityScore(p) === 1);
      const noImgItems = list.filter((p) => getImagePriorityScore(p) === 0);
      return [
        ...seededShuffle(storageItems, `${seedBase}:${bucketKey}:storage`),
        ...seededShuffle(otherImgItems, `${seedBase}:${bucketKey}:ext`),
        ...seededShuffle(noImgItems, `${seedBase}:${bucketKey}:noimg`),
      ];
    };

    const shuffledBuckets: Record<ImpulseBucket, T[]> = {
      promo: sortAndShuffleBucket(buckets.promo, 'promo'),
      convenience: sortAndShuffleBucket(buckets.convenience, 'convenience'),
      hygiene_perfumery: sortAndShuffleBucket(buckets.hygiene_perfumery, 'hygiene_perfumery'),
      common_meds: sortAndShuffleBucket(buckets.common_meds, 'common_meds'),
    };

    const bucketOrder = seededShuffle<ImpulseBucket>(
      ['promo', 'convenience', 'hygiene_perfumery', 'common_meds'],
      `${seedBase}:bucket-order`
    );

    const pointers: Record<ImpulseBucket, number> = {
      promo: 0,
      convenience: 0,
      hygiene_perfumery: 0,
      common_meds: 0,
    };

    let lastCat =
      block1Selected.length > 0
        ? normalizeText(block1Selected[block1Selected.length - 1].category)
        : '';

    const pickNextFromBucket = (bucket: ImpulseBucket, enforceDiffCategory: boolean): T | null => {
      const list = shuffledBuckets[bucket];
      let idx = pointers[bucket];
      while (idx < list.length) {
        const candidate = list[idx];
        idx++;
        if (chosenIds.has(candidate.id)) continue;
        const candCat = normalizeText(candidate.category);
        if (enforceDiffCategory && lastCat && candCat && candCat === lastCat) {
          continue;
        }
        pointers[bucket] = idx;
        return candidate;
      }
      return null;
    };

    // Passe 1: alternando buckets e exigindo categoria diferente da anterior
    let safety = 0;
    while (block2Selected.length < remainingSlots && safety < remainingSlots * 8) {
      safety++;
      let pickedAny = false;
      for (const bucket of bucketOrder) {
        if (block2Selected.length >= remainingSlots) break;
        const picked = pickNextFromBucket(bucket, true);
        if (picked) {
          pickedAny = true;
          chosenIds.add(picked.id);
          lastCat = normalizeText(picked.category);
          const isDiscount =
            Number(picked.originalPrice ?? picked.original_price ?? 0) > Number(picked.price);
          const badge =
            bucket === 'promo'
              ? isDiscount
                ? 'Melhor Preço'
                : 'Oferta do Dia'
              : bucket === 'convenience'
                ? 'Aproveite'
                : bucket === 'common_meds'
                  ? 'Mais Vendidos'
                  : 'Aproveite';
          block2Selected.push({
            ...picked,
            suggestionBadge: badge,
            _suggestionBlock: 'impulse',
            _suggestionReason: bucket === 'promo' ? 'Oferta' : 'Aproveite também',
          });
        }
      }
      if (!pickedAny) break;
    }

    // Passe 2 (fallback se faltarem itens após regra estrita de categoria consecutiva)
    if (block2Selected.length < remainingSlots) {
      const leftovers = seededShuffle(
        remainingPool.filter((p) => !chosenIds.has(p.id)),
        `${seedBase}:leftovers`
      );
      for (const picked of leftovers) {
        if (block2Selected.length >= remainingSlots) break;
        chosenIds.add(picked.id);
        block2Selected.push({
          ...picked,
          suggestionBadge: hasActivePromo(picked) ? 'Oferta do Dia' : 'Aproveite',
          _suggestionBlock: 'impulse',
          _suggestionReason: hasActivePromo(picked) ? 'Oferta' : 'Aproveite também',
        });
      }
    }
  }

  return [...block1Selected, ...block2Selected].slice(0, limit);
}

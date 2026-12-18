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

// Regex pré-compilada uma única vez na carga do módulo (evita 95+ `new RegExp` por produto)
const CONTROLLED_ACTIVE_PRINCIPLES_REGEX = new RegExp(
  `(?:^|\\s|\\/|\\-)(?:${CONTROLLED_ACTIVE_PRINCIPLES.map((a) =>
    a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  ).join('|')})(?:$|\\s|\\/|\\-)`,
  'i'
);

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

  // Checar princípios ativos estritamente controlados por fronteira de palavra (1 único regex pré-compilado)
  const nameAndPrinciple = normalizeText(
    [product.name, product.activePrinciple, product.active_principle].filter(Boolean).join(' ')
  );
  if (nameAndPrinciple && CONTROLLED_ACTIVE_PRINCIPLES_REGEX.test(nameAndPrinciple)) {
    return true;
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

// Regex única pré-compilada para detecção O(1) de marcas conhecidas (maior comprimento primeiro)
const SORTED_KNOWN_BRANDS = [...KNOWN_BRANDS].sort((a, b) => b.length - a.length);
const KNOWN_BRAND_COMBINED_REGEX = new RegExp(
  `(?:^|\\s)(${SORTED_KNOWN_BRANDS.map((b) =>
    b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  ).join('|')})(?:$|\\s)`,
  'i'
);

function canonicalizeBrand(rawBrand: string): string {
  const normalized = rawBrand.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized === 'pompom') return 'pom pom';
  if (normalized === 'johnson') return 'johnsons';
  if (normalized === 'cor e ton') return 'cor ton';
  return normalized;
}

function detectBrand(product: RecommendableProduct): string {
  const combined = normalizeText(`${product.name || ''} ${product.manufacturer || ''}`);
  if (combined) {
    const m = combined.match(KNOWN_BRAND_COMBINED_REGEX);
    if (m && m[1]) {
      return canonicalizeBrand(m[1]);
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

// ============================================================================
// 4B. EXTRAÇÃO DE DOSAGEM / APRESENTAÇÃO E PRÉ-INDEXAÇÃO DO CATÁLOGO (WeakMap)
// ============================================================================

const PRESENTATION_TYPE_RULES: Array<{ type: string; regex: RegExp }> = [
  {
    type: 'comprimido',
    regex: /\b(?:comprimido|comprimidos|comp|cpr|drg|dragea|drageas|capsula|capsulas|cap|caps|cps)\b/,
  },
  { type: 'gotas', regex: /\b(?:gotas|gota|gts)\b/ },
  {
    type: 'xarope',
    regex: /\b(?:xarope|xaropes|xpe|solucao\s+oral|suspensao\s+oral)\b/,
  },
  {
    type: 'pomada',
    regex: /\b(?:pomada|pomadas|pom|creme|cremes|gel|geis)\b/,
  },
  {
    type: 'injetavel',
    regex: /\b(?:injetavel|injetaveis|inj|ampola|ampolas|amp)\b/,
  },
  { type: 'supositorio', regex: /\b(?:supositorio|supositorios|sup)\b/ },
  { type: 'po', regex: /\b(?:po|envelope|envelopes|env)\b/ },
  { type: 'spray', regex: /\b(?:spray|sprays|aerosol|aerosois)\b/ },
  { type: 'colirio', regex: /\b(?:colirio|colirios|solucao\s+oftalmica)\b/ },
];

const INVALID_ACTIVE_PRINCIPLES = new Set([
  'isento',
  'n/a',
  'nenhum',
  'nao se aplica',
  'outros',
  'diversos',
]);

function canonicalizeDosageToken(rawNum: string, rawUnit: string, rawPer?: string): string {
  // Normalizar separador de milhar em UI (ex: "2.000 ui" -> "2000ui") e decimal vírgula -> ponto
  let numClean = rawNum.replace(/\s+/g, '');
  const unitClean = rawUnit.toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  if ((unitClean === 'ui' || unitClean === 'mcg' || unitClean === 'mg') && /^\d{1,3}\.\d{3}$/.test(numClean)) {
    numClean = numClean.replace('.', '');
  } else {
    numClean = numClean.replace(',', '.');
  }
  const numVal = parseFloat(numClean);
  const formattedNum = Number.isFinite(numVal) ? String(numVal) : numClean;
  const perClean = rawPer ? rawPer.toLowerCase().replace(/\s+/g, '').replace(',', '.') : '';
  return `${formattedNum}${unitClean}${perClean}`;
}

/**
 * Extrai a dosagem/concentração canônica (ex: "25mg", "50mg+12.5mg", "500mg/ml", "1g", "2000ui")
 * e o tipo de apresentação farmacêutica.
 * Prioriza concentrações reais (mg, mcg, g, ui, meq, %, mg/ml) antes de volume de frasco (ml).
 */
export function parseDosageAndPresentation(
  productName: string | null | undefined,
  presentationField?: string | null | undefined
): { dosage: string; presentationType: string } {
  const name = normalizeText(productName);
  const pres = normalizeText(presentationField || '');

  const extractFromText = (text: string): string => {
    if (!text) return '';
    // 1. Concentrações primárias (incluindo compostas como "50mg + 12,5mg" ou "500/30mg" ou "500mg/ml")
    const primaryRegex =
      /\b(\d+(?:[.,]\d+)?)\s*(mg|mcg|g|ui|u\.i\.|meq|%)(\/\d*(?:[.,]\d+)?\s*(?:ml|g|mg|dose|gota|gotas))?\b/gi;
    const primaryMatches: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = primaryRegex.exec(text)) !== null) {
      const token = canonicalizeDosageToken(m[1], m[2], m[3]);
      if (token && !primaryMatches.includes(token)) {
        primaryMatches.push(token);
      }
    }
    if (primaryMatches.length > 0) {
      return primaryMatches.join('+');
    }

    // 2. Forma compacta composta (ex: "50/12,5mg" ou "500+30mg")
    const compactCompound = text.match(/\b(\d+(?:[.,]\d+)?)\s*([/+])\s*(\d+(?:[.,]\d+)?)\s*(mg|mcg|g|ui)\b/i);
    if (compactCompound) {
      const a = canonicalizeDosageToken(compactCompound[1], compactCompound[4]);
      const b = canonicalizeDosageToken(compactCompound[3], compactCompound[4]);
      return `${a}+${b}`;
    }

    return '';
  };

  const dosage = extractFromText(name) || extractFromText(pres);

  let presentationType = '';
  const combined = pres ? `${name} ${pres}` : name;
  for (const pt of PRESENTATION_TYPE_RULES) {
    if (pt.regex.test(combined)) {
      presentationType = pt.type;
      break;
    }
  }

  return { dosage, presentationType };
}

interface IndexedProductEntry<T extends RecommendableProduct = RecommendableProduct> {
  product: T;
  id: string;
  price: number;
  stock: number;
  active: boolean;
  isControlled: boolean;
  isEligibleCrossSell: boolean;
  hasValidImg: boolean;
  imgPriority: number;
  hasPromo: boolean;
  isPediatric: boolean;
  subtype: ProductSubtype;
  impulseBucket: ImpulseBucket;
  brand: string;
  categoryNorm: string;
  groupingSlug: string;
  activePrincipleNorm: string;
  dosageNorm: string;
  presentationType: string;
  isDiaper: boolean;
  _lineProfile?: ProductLineProfile;
  _baseTokenSet?: Set<string>;
}

function getEntryLineProfile<T extends RecommendableProduct>(
  entry: IndexedProductEntry<T>
): ProductLineProfile {
  if (!entry._lineProfile) {
    entry._lineProfile = buildLineProfile(entry.product);
  }
  return entry._lineProfile;
}

function getEntryBaseTokenSet<T extends RecommendableProduct>(
  entry: IndexedProductEntry<T>
): Set<string> {
  if (!entry._baseTokenSet) {
    entry._baseTokenSet = new Set(getEntryLineProfile(entry).baseTokens);
  }
  return entry._baseTokenSet;
}

function tokenOverlapWithSet(a: string[], setB: Set<string>): { matches: number; jaccard: number } {
  if (a.length === 0 || setB.size === 0) return { matches: 0, jaccard: 0 };
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    if (setB.has(a[i])) matches++;
  }
  const union = a.length + setB.size - matches;
  return { matches, jaccard: union > 0 ? matches / union : 0 };
}

export interface PrecomputedCatalogIndex<T extends RecommendableProduct = RecommendableProduct> {
  size: number;
  entries: IndexedProductEntry<T>[];
  byId: Map<string, IndexedProductEntry<T>>;
  byBrand: Map<string, IndexedProductEntry<T>[]>;
  byCategory: Map<string, IndexedProductEntry<T>[]>;
  byGroupingSlug: Map<string, IndexedProductEntry<T>[]>;
  byActivePrinciple: Map<string, IndexedProductEntry<T>[]>;
  diapers: IndexedProductEntry<T>[];
  eligibleCrossSellAll: IndexedProductEntry<T>[];
  eligibleCrossSellWithImg: IndexedProductEntry<T>[];
  bySubtypeAll: Map<ProductSubtype, IndexedProductEntry<T>[]>;
  bySubtypeWithImg: Map<ProductSubtype, IndexedProductEntry<T>[]>;
  impulseBucketsAll: Record<ImpulseBucket, { p2: IndexedProductEntry<T>[]; p1: IndexedProductEntry<T>[]; p0: IndexedProductEntry<T>[] }>;
  impulseBucketsWithImg: Record<ImpulseBucket, { p2: IndexedProductEntry<T>[]; p1: IndexedProductEntry<T>[]; p0: IndexedProductEntry<T>[] }>;
}

const catalogIndexCache = new WeakMap<RecommendableProduct[], PrecomputedCatalogIndex<any>>();

function pushToMapBucket<K, V>(map: Map<K, V[]>, key: K, val: V): void {
  const existing = map.get(key);
  if (existing) {
    existing.push(val);
  } else {
    map.set(key, [val]);
  }
}

function createEmptyImpulseBuckets<T extends RecommendableProduct>(): Record<
  ImpulseBucket,
  { p2: IndexedProductEntry<T>[]; p1: IndexedProductEntry<T>[]; p0: IndexedProductEntry<T>[] }
> {
  return {
    promo: { p2: [], p1: [], p0: [] },
    convenience: { p2: [], p1: [], p0: [] },
    hygiene_perfumery: { p2: [], p1: [], p0: [] },
    common_meds: { p2: [], p1: [], p0: [] },
  };
}

function addEntryToImpulseBuckets<T extends RecommendableProduct>(
  buckets: Record<ImpulseBucket, { p2: IndexedProductEntry<T>[]; p1: IndexedProductEntry<T>[]; p0: IndexedProductEntry<T>[] }>,
  entry: IndexedProductEntry<T>
): void {
  const b = buckets[entry.impulseBucket];
  if (entry.imgPriority === 2) b.p2.push(entry);
  else if (entry.imgPriority === 1) b.p1.push(entry);
  else b.p0.push(entry);
}

/**
 * Constrói e cacheia por referência (WeakMap) o índice pré-computado do catálogo.
 * Evita varredura O(N) com normalização NFD e regex a cada clique no modal ou busca.
 */
export function getPrecomputedCatalogIndex<T extends RecommendableProduct>(
  catalogProducts: T[]
): PrecomputedCatalogIndex<T> {
  const cached = catalogIndexCache.get(catalogProducts);
  if (cached && cached.size === catalogProducts.length) {
    return cached as PrecomputedCatalogIndex<T>;
  }

  const entries: IndexedProductEntry<T>[] = [];
  const byId = new Map<string, IndexedProductEntry<T>>();
  const byBrand = new Map<string, IndexedProductEntry<T>[]>();
  const byCategory = new Map<string, IndexedProductEntry<T>[]>();
  const byGroupingSlug = new Map<string, IndexedProductEntry<T>[]>();
  const byActivePrinciple = new Map<string, IndexedProductEntry<T>[]>();
  const diapers: IndexedProductEntry<T>[] = [];
  const eligibleCrossSellAll: IndexedProductEntry<T>[] = [];
  const eligibleCrossSellWithImg: IndexedProductEntry<T>[] = [];
  const bySubtypeAll = new Map<ProductSubtype, IndexedProductEntry<T>[]>();
  const bySubtypeWithImg = new Map<ProductSubtype, IndexedProductEntry<T>[]>();
  const impulseBucketsAll = createEmptyImpulseBuckets<T>();
  const impulseBucketsWithImg = createEmptyImpulseBuckets<T>();

  for (let i = 0; i < catalogProducts.length; i++) {
    const p = catalogProducts[i];
    if (!p || !p.id || byId.has(p.id)) continue;

    const price = Number(p.price) || 0;
    const stock = Number(p.stock) || 0;
    const active = p.active !== false;
    const imgPriority = getImagePriorityScore(p);
    const hasValidImg = imgPriority > 0;
    const isControlled = isControlledMedication(p);
    const isEligibleCrossSell =
      active && Number.isFinite(price) && price > 0 && Number.isFinite(stock) && stock > 0 && !isControlled;
    const hasPromo = hasActivePromo(p);
    const isPediatric = isPediatricProduct(p);
    const subtype = detectProductSubtype(p);
    const impulseBucket = classifyImpulseBucket(p, subtype);
    const brand = detectBrand(p);
    const categoryNorm = normalizeText(p.category);
    const groupingSlug = normalizeText(p.groupingSlug || p.grouping_slug || '');
    const rawPrinciple = normalizeText(p.activePrinciple || p.active_principle || '');
    const activePrincipleNorm =
      rawPrinciple && !INVALID_ACTIVE_PRINCIPLES.has(rawPrinciple) ? rawPrinciple : '';
    const { dosage: dosageNorm, presentationType } = parseDosageAndPresentation(
      p.name,
      p.presentation
    );
    const isDiaper =
      subtype === 'fralda_infantil' ||
      subtype === 'fralda_geriatrica' ||
      categoryNorm.includes('fralda');

    const entry: IndexedProductEntry<T> = {
      product: p,
      id: p.id,
      price,
      stock,
      active,
      isControlled,
      isEligibleCrossSell,
      hasValidImg,
      imgPriority,
      hasPromo,
      isPediatric,
      subtype,
      impulseBucket,
      brand,
      categoryNorm,
      groupingSlug,
      activePrincipleNorm,
      dosageNorm,
      presentationType,
      isDiaper,
    };

    entries.push(entry);
    byId.set(p.id, entry);

    if (active && price > 0) {
      if (brand) pushToMapBucket(byBrand, brand, entry);
      if (categoryNorm) pushToMapBucket(byCategory, categoryNorm, entry);
      if (groupingSlug) pushToMapBucket(byGroupingSlug, groupingSlug, entry);
      if (isDiaper) diapers.push(entry);
      if (activePrincipleNorm) pushToMapBucket(byActivePrinciple, activePrincipleNorm, entry);
    }

    if (isEligibleCrossSell) {
      eligibleCrossSellAll.push(entry);
      pushToMapBucket(bySubtypeAll, subtype, entry);
      addEntryToImpulseBuckets(impulseBucketsAll, entry);

      if (hasValidImg) {
        eligibleCrossSellWithImg.push(entry);
        pushToMapBucket(bySubtypeWithImg, subtype, entry);
        addEntryToImpulseBuckets(impulseBucketsWithImg, entry);
      }
    }
  }

  const index: PrecomputedCatalogIndex<T> = {
    size: catalogProducts.length,
    entries,
    byId,
    byBrand,
    byCategory,
    byGroupingSlug,
    byActivePrinciple,
    diapers,
    eligibleCrossSellAll,
    eligibleCrossSellWithImg,
    bySubtypeAll,
    bySubtypeWithImg,
    impulseBucketsAll,
    impulseBucketsWithImg,
  };

  catalogIndexCache.set(catalogProducts, index);
  return index;
}

/**
 * Pré-aquece o índice em segundo plano (ex: via requestIdleCallback) para que até o 1º clique seja < 5ms.
 */
export function warmCatalogRecommendationIndex<T extends RecommendableProduct>(
  catalogProducts: T[]
): void {
  if (!Array.isArray(catalogProducts) || catalogProducts.length === 0) return;
  getPrecomputedCatalogIndex(catalogProducts);
}

/**
 * Busca equivalentes pela mesma fórmula (princípio ativo) em O(1) via índice pré-computado,
 * aplicando CORRESPONDÊNCIA ESTRITA DE DOSAGEM (ex: 25mg NUNCA lista equivalente de 50mg).
 */
export function findFormulaEquivalents<T extends RecommendableProduct>(
  currentProduct: T | null | undefined,
  catalogProducts: T[],
  options: {
    limit?: number;
    requireSameCategory?: boolean;
  } = {}
): {
  items: SuggestedProduct<T>[];
  dosage: string;
  presentationType: string;
} {
  if (!currentProduct || !Array.isArray(catalogProducts) || catalogProducts.length === 0) {
    return { items: [], dosage: '', presentationType: '' };
  }

  const index = getPrecomputedCatalogIndex(catalogProducts);
  const curEntry = index.byId.get(currentProduct.id);
  const rawPrinciple =
    curEntry?.activePrincipleNorm ??
    normalizeText(currentProduct.activePrinciple || currentProduct.active_principle || '');
  const curInfo = curEntry
    ? { dosage: curEntry.dosageNorm, presentationType: curEntry.presentationType }
    : parseDosageAndPresentation(currentProduct.name, currentProduct.presentation);

  if (!rawPrinciple || INVALID_ACTIVE_PRINCIPLES.has(rawPrinciple)) {
    return { items: [], dosage: curInfo.dosage, presentationType: curInfo.presentationType };
  }

  const bucket = index.byActivePrinciple.get(rawPrinciple);
  if (!bucket || bucket.length === 0) {
    return { items: [], dosage: curInfo.dosage, presentationType: curInfo.presentationType };
  }

  const requireSameCategory = options.requireSameCategory !== false;
  const curCatNorm = curEntry?.categoryNorm ?? normalizeText(currentProduct.category);
  const limit = Math.max(1, options.limit ?? 8);

  const matched: Array<{ entry: IndexedProductEntry<T>; matchScore: number }> = [];

  for (let i = 0; i < bucket.length; i++) {
    const cand = bucket[i];
    if (cand.id === currentProduct.id) continue;
    if (!cand.active || cand.price <= 0 || cand.stock <= 0) continue;
    if (requireSameCategory && curCatNorm && cand.categoryNorm && cand.categoryNorm !== curCatNorm) {
      continue;
    }

    // TRAVA ESTRITA DE DOSAGEM:
    // Se o produto selecionado tem dosagem identificada (ex: 25mg),
    // exige correspondência EXATA da dosagem (ex: 50mg ou sem dosagem são descartados).
    if (curInfo.dosage) {
      if (!cand.dosageNorm || cand.dosageNorm !== curInfo.dosage) {
        continue;
      }
    } else if (cand.dosageNorm) {
      // Se o selecionado não tem dosagem, ainda permite se necessário, mas prioriza compatíveis
    }

    let matchScore = 0;
    if (curInfo.dosage && cand.dosageNorm === curInfo.dosage) {
      matchScore += 2;
    }
    if (curInfo.presentationType && cand.presentationType === curInfo.presentationType) {
      matchScore += 1;
    }

    matched.push({ entry: cand, matchScore });
  }

  matched.sort((a, b) => {
    if (a.entry.hasValidImg !== b.entry.hasValidImg) {
      return a.entry.hasValidImg ? -1 : 1;
    }
    if (b.matchScore !== a.matchScore) {
      return b.matchScore - a.matchScore;
    }
    return a.entry.price - b.entry.price;
  });

  const items: SuggestedProduct<T>[] = matched.slice(0, limit).map(({ entry }) => ({
    ...entry.product,
    suggestionBadge: 'Mesma Fórmula',
  }));

  return {
    items,
    dosage: curInfo.dosage,
    presentationType: curInfo.presentationType,
  };
}

/**
 * Agrupa variações exatas da mesma linha/faixa de preço (ex: Fralda Huggies M - Hiper 72 -> RN/P/M/G/XG/XXG Hiper)
 * separando `exactSiblings` (seletor rápido no topo) de `relatedLineItems` (ordenados por proximidade de preço).
 * Consulta apenas os buckets pré-indexados (marca/categoria/groupingSlug) em < 5ms.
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

  const index = getPrecomputedCatalogIndex(catalogProducts);
  const curEntry = index.byId.get(currentProduct.id);
  const curProfile = curEntry ? getEntryLineProfile(curEntry) : buildLineProfile(currentProduct);
  const curPrice = Number(currentProduct.price) || 0;
  const curVariation = curProfile.variation;

  // Selecionar apenas candidatos dos buckets relevantes (dezenas em vez de milhares)
  const candidateMap = new Map<string, IndexedProductEntry<T>>();
  const addBucket = (bucket?: IndexedProductEntry<T>[]) => {
    if (!bucket) return;
    for (let i = 0; i < bucket.length; i++) {
      const e = bucket[i];
      if (e.id !== currentProduct.id && !candidateMap.has(e.id)) {
        candidateMap.set(e.id, e);
      }
    }
  };

  if (curProfile.groupingSlug) {
    addBucket(index.byGroupingSlug.get(curProfile.groupingSlug));
  }
  if (curProfile.brand) {
    addBucket(index.byBrand.get(curProfile.brand));
  }
  if (curProfile.categoryNorm) {
    addBucket(index.byCategory.get(curProfile.categoryNorm));
  }
  if (curProfile.isDiaper && !curProfile.brand) {
    addBucket(index.diapers);
  }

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

  for (const candEntry of candidateMap.values()) {
    const candidate = candEntry.product;
    if (!candEntry.active || candEntry.price <= 0) continue;

    // 1. Compatibilidade básica de categoria / tipo de produto (fail fast usando índice)
    const sameGroupingSlug =
      Boolean(curProfile.groupingSlug) && curProfile.groupingSlug === candEntry.groupingSlug;

    if (curProfile.isDiaper !== candEntry.isDiaper && !sameGroupingSlug) {
      continue;
    }

    const sameCategory =
      Boolean(curProfile.categoryNorm) &&
      Boolean(candEntry.categoryNorm) &&
      curProfile.categoryNorm === candEntry.categoryNorm;

    const sameBrand =
      Boolean(curProfile.brand) &&
      Boolean(candEntry.brand) &&
      curProfile.brand === candEntry.brand;

    if (!sameGroupingSlug && !sameBrand && !sameCategory) {
      continue;
    }

    const candProfile = getEntryLineProfile(candEntry);
    const overlap = tokenOverlapWithSet(curProfile.baseTokens, getEntryBaseTokenSet(candEntry));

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

    const candPrice = candEntry.price;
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

    const hasStock = candEntry.stock > 0;
    const imgPriority = candEntry.imgPriority;

    // 3. Decisão: É irmão exato (exactSiblings) ou item relacionado da linha (relatedLineItems)?
    let isExactSibling = false;

    if (!isHardSublineConflict && !packTierConflict) {
      if (sameGroupingSlug && (isClearSizeVariation || isClearOtherVariation || priceRatio <= 0.15)) {
        isExactSibling = true;
      } else if (curProfile.isDiaper && sameBrand && isClearSizeVariation) {
        const withinExactPrice = priceRatio <= 0.105;
        const withinTierPrice = samePackTier && priceRatio <= 0.22;
        const sameNameTokens =
          overlap.matches >= Math.min(2, curProfile.baseTokens.length) ||
          sharedSublines.length > 0 ||
          samePackTier;
        if (sameNameTokens && (withinExactPrice || withinTierPrice)) {
          if (Boolean(curProfile.packTier) !== Boolean(candProfile.packTier)) {
            isExactSibling = withinExactPrice;
          } else {
            isExactSibling = true;
          }
        }
      } else if (!curProfile.isDiaper && (isClearSizeVariation || isClearOtherVariation)) {
        const requiredOverlap = Math.min(2, Math.max(1, curProfile.baseTokens.length));
        const strongLineMatch =
          overlap.matches >= requiredOverlap && (sameBrand || sameCategory) && overlap.jaccard >= 0.45;
        if (strongLineMatch) {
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
 * Amostragem pseudo-aleatória esparsa O(K) sem clonar ou embaralhar todo o array de milhares de itens.
 */
function seededSampleEntries<T>(items: T[], count: number, seed: string | number): T[] {
  const n = items.length;
  if (n === 0 || count <= 0) return [];
  const k = Math.min(n, count);
  if (n <= 64) {
    return seededShuffle(items, seed).slice(0, k);
  }
  const rng = createSeededRng(seed);
  const swaps = new Map<number, number>();
  const out: T[] = new Array(k);
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rng() * (n - i));
    const idxJ = swaps.get(j) ?? j;
    const idxI = swaps.get(i) ?? i;
    out[i] = items[idxJ];
    swaps.set(j, idxI);
  }
  return out;
}

/**
 * Motor híbrido de sugestões ("O que outros clientes levaram" / Cross-sell no Carrinho e Chat):
 * - BLOCO 1 (primeiros ~4–5 itens): Complementares reais pelo mapa de afinidade (nunca repete o mesmo subtipo do item de origem).
 * - BLOCO 2 (restante até `limit`): Compra por impulso pseudo-aleatória controlada por `shuffleSeed`,
 *   misturando ofertas, conveniência, higiene/perfumaria e medicamentos comuns não controlados,
 *   sem repetir a mesma categoria consecutivamente.
 * Usa pré-indexação via WeakMap<Product[], PrecomputedCatalogIndex> para rodar em < 5ms.
 */
export function findComplementarySuggestions<T extends RecommendableProduct>(
  sourceProducts: T | T[] | null | undefined,
  catalogProducts: T[],
  options: ComplementarySuggestionOptions = {}
): SuggestedProduct<T>[] {
  const limit = Math.max(1, options.limit ?? 10);
  const preferBlock1Count = Math.min(
    limit,
    options.preferBlock1Count ?? (limit >= 8 ? 5 : Math.ceil(limit * 0.55))
  );
  const sources = (
    Array.isArray(sourceProducts) ? sourceProducts : sourceProducts ? [sourceProducts] : []
  ).filter((p): p is T => Boolean(p && p.id));

  if (!Array.isArray(catalogProducts) || catalogProducts.length === 0) {
    return [];
  }

  const index = getPrecomputedCatalogIndex(catalogProducts);
  if (index.eligibleCrossSellAll.length === 0) return [];

  const excludedIds = new Set<string>(options.excludeIds || []);
  for (const s of sources) excludedIds.add(s.id);

  // Priorizar pool pré-filtrado com foto válida (só relaxa se catálogo não tiver itens suficientes com foto)
  const useImgOnly =
    index.eligibleCrossSellWithImg.length >=
    Math.min(limit + excludedIds.size, index.eligibleCrossSellAll.length);
  const poolSize = useImgOnly
    ? index.eligibleCrossSellWithImg.length
    : index.eligibleCrossSellAll.length;
  const bySubtypeMap = useImgOnly ? index.bySubtypeWithImg : index.bySubtypeAll;
  const impulseBuckets = useImgOnly ? index.impulseBucketsWithImg : index.impulseBucketsAll;

  const seedBase =
    options.shuffleSeed !== undefined &&
    options.shuffleSeed !== null &&
    String(options.shuffleSeed).trim() !== ''
      ? String(options.shuffleSeed)
      : sources.map((s) => s.id).sort().join('|') || 'default-seed';

  const sourceSubtypes = new Set<ProductSubtype>();
  const sourceBrands = new Set<string>();
  let anySourcePediatric = false;
  let anySourceGeriatric = false;

  for (const s of sources) {
    const sEntry = index.byId.get(s.id);
    const st = sEntry ? sEntry.subtype : detectProductSubtype(s);
    if (st !== 'outro') sourceSubtypes.add(st);
    const b = sEntry ? sEntry.brand : detectBrand(s);
    if (b) sourceBrands.add(b);
    if ((sEntry ? sEntry.isPediatric : isPediatricProduct(s)) || st === 'fralda_infantil') {
      anySourcePediatric = true;
    }
    if (st === 'fralda_geriatrica') anySourceGeriatric = true;
  }

  // ========================================================================
  // BLOCO 1: Complementares reais (consulta direta nos buckets de subtipo + FBT)
  // ========================================================================
  const targetRules = new Map<
    ProductSubtype,
    { weight: number; reason: string; preferSameBrand: boolean }
  >();

  for (const st of sourceSubtypes) {
    const rule = COMPLEMENTARY_AFFINITY_MAP[st];
    if (!rule) continue;
    for (const t of rule.targets) {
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
    entry: IndexedProductEntry<T>;
    score: number;
    reason: string;
    badge: string;
  }> = [];
  const block1SeenIds = new Set<string>();

  const scoreBlock1Candidate = (cand: IndexedProductEntry<T>) => {
    if (excludedIds.has(cand.id) || block1SeenIds.has(cand.id)) return;
    if (!cand.isEligibleCrossSell) return;
    if (useImgOnly && !cand.hasValidImg) return;
    if (cand.subtype !== 'outro' && sourceSubtypes.has(cand.subtype)) return;
    if (anySourceGeriatric && !anySourcePediatric && cand.isPediatric) return;
    if (!anySourcePediatric && cand.subtype === 'fralda_infantil') return;

    const rule = targetRules.get(cand.subtype);
    const fbtScore = fbtCounts[cand.id] || 0;
    if (!rule && fbtScore <= 0) return;

    block1SeenIds.add(cand.id);

    const isSameBrand = Boolean(cand.brand) && sourceBrands.has(cand.brand);

    let score = 0;
    const reason = rule?.reason || 'Comprados Juntos';
    let badge = rule?.reason || 'Combinar';

    if (rule) {
      score += rule.weight * 2;
      if (rule.preferSameBrand && isSameBrand) {
        score += 95;
        badge = 'Mesma Marca';
      }
    }

    if (fbtScore > 0) {
      score += Math.min(250, fbtScore * 40);
      if (!rule) badge = 'Comprados Juntos';
    }

    if (cand.hasPromo) score += 22;
    score += cand.imgPriority * 25;
    score += Math.min(20, (salesCounts[cand.id] || 0) * 0.5);

    const jitter = (fnv1aHash(`${seedBase}:b1:${cand.id}`) % 1000) / 1000;
    score += jitter * 28;

    block1Scored.push({
      entry: cand,
      score,
      reason,
      badge,
    });
  };

  if (preferBlock1Count > 0) {
    for (const targetSubtype of targetRules.keys()) {
      const bucket = bySubtypeMap.get(targetSubtype);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        scoreBlock1Candidate(bucket[i]);
      }
    }

    for (const fbtId of Object.keys(fbtCounts)) {
      if ((fbtCounts[fbtId] || 0) <= 0) continue;
      const cand = index.byId.get(fbtId);
      if (cand) scoreBlock1Candidate(cand);
    }
  }

  block1Scored.sort((a, b) => b.score - a.score);

  const block1Selected: SuggestedProduct<T>[] = [];
  const chosenIds = new Set<string>(excludedIds);
  const subtypeCount = new Map<ProductSubtype, number>();

  for (let pass = 1; pass <= 2 && block1Selected.length < preferBlock1Count; pass++) {
    for (let i = 0; i < block1Scored.length; i++) {
      if (block1Selected.length >= preferBlock1Count) break;
      const item = block1Scored[i];
      if (chosenIds.has(item.entry.id)) continue;
      const count = subtypeCount.get(item.entry.subtype) || 0;
      if (count >= pass) continue;

      chosenIds.add(item.entry.id);
      subtypeCount.set(item.entry.subtype, count + 1);
      block1Selected.push({
        ...item.entry.product,
        suggestionBadge: item.badge,
        _suggestionBlock: 'complementary',
        _suggestionReason: item.reason,
      });
    }
  }

  // ========================================================================
  // BLOCO 2: Compra por impulso pseudo-aleatória O(K) via buckets pré-indexados
  // ========================================================================
  const remainingSlots = limit - block1Selected.length;
  const block2Selected: SuggestedProduct<T>[] = [];

  if (remainingSlots > 0) {
    const sourceHasDiaper =
      sourceSubtypes.has('fralda_infantil') || sourceSubtypes.has('fralda_geriatrica');
    const largePool = poolSize > limit * 2;

    const isBlock2Allowed = (entry: IndexedProductEntry<T>): boolean => {
      if (chosenIds.has(entry.id)) return false;
      const st = entry.subtype;
      if (sourceHasDiaper && (st === 'fralda_infantil' || st === 'fralda_geriatrica')) {
        return false;
      }
      if (st !== 'outro' && sourceSubtypes.has(st) && largePool) return false;
      if (!anySourcePediatric && entry.isPediatric && largePool) return false;
      if (anySourcePediatric && !anySourceGeriatric && st === 'fralda_geriatrica') return false;
      return true;
    };

    const samplePerBucket = Math.max(24, remainingSlots * 6);
    const buildShuffledSample = (bucketKey: ImpulseBucket): IndexedProductEntry<T>[] => {
      const b = impulseBuckets[bucketKey];
      const result: IndexedProductEntry<T>[] = [];
      const addSample = (arr: IndexedProductEntry<T>[], suffix: string) => {
        if (arr.length === 0 || result.length >= samplePerBucket) return;
        const needed = samplePerBucket - result.length;
        const sampled = seededSampleEntries(
          arr,
          Math.min(arr.length, needed * 2 + 12),
          `${seedBase}:${bucketKey}:${suffix}`
        );
        for (let i = 0; i < sampled.length && result.length < samplePerBucket; i++) {
          if (isBlock2Allowed(sampled[i])) {
            result.push(sampled[i]);
          }
        }
      };
      addSample(b.p2, 'storage');
      addSample(b.p1, 'ext');
      addSample(b.p0, 'noimg');
      return result;
    };

    const shuffledBuckets: Record<ImpulseBucket, IndexedProductEntry<T>[]> = {
      promo: buildShuffledSample('promo'),
      convenience: buildShuffledSample('convenience'),
      hygiene_perfumery: buildShuffledSample('hygiene_perfumery'),
      common_meds: buildShuffledSample('common_meds'),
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

    const pickNextFromBucket = (
      bucket: ImpulseBucket,
      enforceDiffCategory: boolean
    ): IndexedProductEntry<T> | null => {
      const list = shuffledBuckets[bucket];
      let idx = pointers[bucket];
      while (idx < list.length) {
        const candidate = list[idx];
        idx++;
        if (chosenIds.has(candidate.id)) continue;
        if (enforceDiffCategory && lastCat && candidate.categoryNorm && candidate.categoryNorm === lastCat) {
          continue;
        }
        pointers[bucket] = idx;
        return candidate;
      }
      return null;
    };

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
          lastCat = picked.categoryNorm;
          const isDiscount =
            Number(picked.product.originalPrice ?? picked.product.original_price ?? 0) >
            picked.price;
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
            ...picked.product,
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
      const allPool = useImgOnly ? index.eligibleCrossSellWithImg : index.eligibleCrossSellAll;
      const leftovers = seededSampleEntries(
        allPool,
        Math.min(allPool.length, remainingSlots * 6 + 20),
        `${seedBase}:leftovers`
      );
      for (let i = 0; i < leftovers.length && block2Selected.length < remainingSlots; i++) {
        const picked = leftovers[i];
        if (!isBlock2Allowed(picked)) continue;
        chosenIds.add(picked.id);
        block2Selected.push({
          ...picked.product,
          suggestionBadge: picked.hasPromo ? 'Oferta do Dia' : 'Aproveite',
          _suggestionBlock: 'impulse',
          _suggestionReason: picked.hasPromo ? 'Oferta' : 'Aproveite também',
        });
      }
    }
  }

  return [...block1Selected, ...block2Selected].slice(0, limit);
}

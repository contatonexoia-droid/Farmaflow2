import { DepartmentConfig } from "../types.js";
import {
  OFFICIAL_DEPARTMENTS,
  OFFICIAL_TAXONOMY,
  getDepartmentForCategory,
  normalizeTaxonomyText,
} from "../lib/departments.js";
import { classifyProductCategory, normalizeForCategoryClassifier } from "./categoryClassifier.js";
import {
  AiConfidenceLevel,
  AnvisaMatchInfo,
  createProductAiError,
  formatAnvisaSubstanceToDcb,
  getSupabaseAdmin,
  isValidCommercialEan,
  mapAnvisaTipoProdutoToDrugType,
  normalizeCompareText,
  normalizeEanDigits,
  sanitizeTextHint,
  stripPrescriptionAndControlledFields,
} from "./productAiService.js";
import {
  AiEnginePreference,
  cleanAiJsonResponse,
  createAiCascadeError,
  extractAiErrorDetails,
} from "./aiProviderService.js";

const MAX_CATEGORIZE_BATCH_SIZE = 60;
const MAX_PASS0_BATCH_SIZE = 500;
const DEFAULT_OPENAI_CATEGORIZER_MODEL = "gpt-4.1-nano";
const FALLBACK_OPENAI_CATEGORIZER_MODEL = "gpt-4o-mini";
const OPENAI_CATEGORIZER_TIMEOUT_MS = 45000;

export interface ProductCategorizeInput {
  id: string;
  name: string;
  barcode?: string;
  manufacturer?: string;
  category?: string;
  department?: string;
  activePrinciple?: string;
  drugType?: string;
  description?: string;
  requires_prescription?: boolean;
}

export type CategorizeReorgMode = "safe" | "full";

export interface CategorizeBatchOptions {
  tenantId: string;
  departments?: DepartmentConfig[];
  persist?: boolean;
  aiEnginePreference?: AiEnginePreference | string;
  reorgMode?: CategorizeReorgMode;
}

export interface CategorizeItemOutcome {
  id: string;
  name: string;
  barcode?: string;
  status: "updated" | "unchanged" | "skipped_low_confidence" | "error";
  oldDepartment: string;
  oldCategory: string;
  newDepartment: string;
  newCategory: string;
  confidence: AiConfidenceLevel;
  reason: string;
  anvisaMatched: boolean;
  resolvedWithoutAi: boolean;
  updatedFields: string[];
  patch: Record<string, any>;
  error?: string;
}

export interface CategorizePerfMetrics {
  dbReadMs: number;
  pass0Ms: number;
  openaiMs: number;
  dbWriteMs: number;
  totalMs: number;
  batchSize: number;
  uniquePrompts: number;
  resolvedZeroTokens: number;
  model?: string;
}

interface EffectiveDeptTree {
  name: string;
  categories: string[];
}

const PERFUMERY_HYGIENE_LOCK_REGEX =
  /\b(?:SAB|SABONETE|SHAMPOO|SHAMP|CONDICIONADOR|DESOD|DESODORANTE|AEROSSOL|ANTITRANSPIRANTE|PO FACIAL|BATOM|ESMALTE|TINTURA|FRALDA|FRALDAS|LENCO UMED|LENCO UMEDECIDO|LENCOS UMEDECIDOS|TOALHA UMEDECIDA|PROTETOR SOLAR|FILTRO SOLAR|HIDRATANTE|CREME DENTAL|ESCOVA|ABSORVENTE|PRESERVATIVO|PERFUME|COLONIA|DEO COLONIA|SPRAY FIXADOR|GEL CAPILAR|CREME DE PENTEAR|CREME PARA PENTEAR|MASCARA CAPILAR|MAQUIAGEM|CORRETIVO|RIMEL|DELINEADOR|BARBEADOR|POS BARBA|ALGODAO|COTONETE|HASTE FLEX|HASTES FLEXIVEIS|AGUA MICELAR|BODY SPLASH)\b/;

const NASAL_OR_INHALER_EXCEPTION_REGEX =
  /\b(?:NASAL|INALATORIO|OTOLOGICO|OFTALMICO|AEROLIN|SALBUTAMOL|BECLOMETASONA|BUDESONIDA|FLUTICASONA|CLENIL|SERETIDE|SYMBICORT|ATROVENT|BEROTEC)\b/;

const MEDICATION_DRUG_TYPES_NORM = new Set([
  "referencia",
  "generico",
  "similar",
  "fitoterapico",
  "biologico",
  "especifico",
  "controlado",
]);

const NON_MED_DRUG_TYPES_NORM = new Set([
  "cosmetico",
  "higiene",
  "perfumaria",
  "correlato",
  "alimento",
]);

function isMedicationDepartmentName(deptName: string): boolean {
  return normalizeTaxonomyText(deptName).includes("medicamento");
}

function isWellnessOrVitaminDepartmentName(deptName: string): boolean {
  const norm = normalizeTaxonomyText(deptName);
  return (
    norm.includes("saude e bem estar") ||
    norm.includes("bem estar") ||
    norm.includes("vitamina") ||
    norm.includes("suplemento")
  );
}

function isPerfumeryOrHygieneDepartmentName(deptName: string): boolean {
  const norm = normalizeTaxonomyText(deptName);
  return (
    norm.includes("perfumaria") ||
    norm.includes("higiene") ||
    norm.includes("dermocosmetico") ||
    norm.includes("beleza") ||
    norm.includes("cabelo") ||
    norm.includes("banho") ||
    norm.includes("mamae e bebe")
  );
}

function isIncompatibleNonHealthDepartmentName(deptName: string): boolean {
  const norm = normalizeTaxonomyText(deptName);
  return (
    norm.includes("conveniencia") ||
    norm.includes("bebida") ||
    norm.includes("alimento") ||
    norm.includes("perfumaria") ||
    norm.includes("higiene") ||
    norm.includes("maquiagem") ||
    norm.includes("cabelo") ||
    norm.includes("mamae e bebe")
  );
}

const INCOMPATIBLE_NON_MED_SUBCATEGORIES_NORM = new Set([
  "snacks",
  "alimentos e bebidas",
  "produtos para o dia a dia",
  "utilidades",
  "acessorios",
  "perfumes",
  "maquiagem",
  "cabelos",
  "cuidados com as unhas",
  "higiene bucal",
  "desodorantes",
  "absorventes e cuidados femininos",
  "lencos e algodao",
  "fraldas infantis",
  "fraldas",
  "alimentacao infantil",
]);

/**
 * Regra Anti-Rebaixamento: identifica categorias ou departamentos genéricos / fallback
 * (`outros`, `geral`, `sem categoria`, `diversos`, `nao classificado`, `outros medicamentos`).
 */
export function isGenericOrFallbackCategory(catOrDeptName?: string | null): boolean {
  const norm = normalizeTaxonomyText(String(catOrDeptName || ""));
  if (!norm) return true;
  return (
    norm === "geral" ||
    norm === "outros" ||
    norm === "outros medicamentos" ||
    norm === "sem categoria" ||
    norm === "sem departamento" ||
    norm === "diversos" ||
    norm === "nao classificado" ||
    norm.includes("outros") ||
    norm.includes("geral") ||
    norm.includes("sem categoria") ||
    norm.includes("sem departamento") ||
    norm.includes("diversos") ||
    norm.includes("nao classificado")
  );
}

function isGenericOrAmbiguousCategoryName(catName: string): boolean {
  const norm = normalizeTaxonomyText(catName);
  return (
    isGenericOrFallbackCategory(catName) ||
    norm === "snacks" ||
    norm === "produtos para o dia a dia"
  );
}

/**
 * Trava Absoluta Anti-Rebaixamento (Anti-Downgrade):
 * Se o produto JÁ possui uma subcategoria específica (não genérica) e o resultado
 * calculado pelo CMED, regras ou IA for uma categoria genérica (ex.: "Outros Medicamentos" / "Outros" / "Geral"),
 * BLOQUEIA a alteração e preserva a categoria específica atual.
 * Exceção única permitida: quando um medicamento CMED (exceto vitaminas/suplementos A11/A12/B3 e dermocosméticos)
 * foi jogado por engano em uma categoria claramente incompatível de Conveniência/Perfumaria/Higiene.
 */
export function shouldBlockGenericDowngrade(params: {
  oldCategory: string;
  oldDepartment: string;
  newCategory: string;
  mustBeMedication?: boolean;
  isVitaminOrSupplement?: boolean;
  isDermocosmetic?: boolean;
}): boolean {
  const {
    oldCategory,
    oldDepartment,
    newCategory,
    mustBeMedication = false,
    isVitaminOrSupplement = false,
    isDermocosmetic = false,
  } = params;

  if (!isGenericOrFallbackCategory(newCategory)) {
    return false;
  }

  if (isGenericOrFallbackCategory(oldCategory)) {
    return false;
  }

  const oldCatNorm = normalizeTaxonomyText(oldCategory);

  if (isVitaminOrSupplement || isDermocosmetic) {
    return true;
  }

  const isClearlyMisplacedInNonHealth =
    mustBeMedication &&
    (INCOMPATIBLE_NON_MED_SUBCATEGORIES_NORM.has(oldCatNorm) ||
      (isIncompatibleNonHealthDepartmentName(oldDepartment) &&
        !isMedicationDepartmentName(oldDepartment) &&
        !isWellnessOrVitaminDepartmentName(oldDepartment)));

  if (isClearlyMisplacedInNonHealth) {
    return false;
  }

  return true;
}

export interface ParsedCmedClassCode {
  rawCode: string;
  canonicalCode: string;
  shortCode: string;
  letter: string;
  groupNum: number;
  subLetter: string;
  suffix: string;
  classNorm: string;
}

/**
 * Interpreta e normaliza códigos de classe terapêutica da CMED tanto no padrão EphMRA
 * (ex: `A10J`, `B3X`, `C9A`, `N2B`) quanto no padrão ATC (ex: `A10BA02`, `B03BB01`, `C09CA`, `N02BE`).
 */
export function parseCmedAtcOrEphmraCode(therapeuticClass?: string | null): ParsedCmedClassCode {
  const raw = String(therapeuticClass || "").trim();
  const rawUpper = raw.toUpperCase();
  const classNorm = normalizeCompareText(rawUpper);

  const match = /^([A-Z])\s*0?(\d{1,2})([A-Z0-9]*)/.exec(rawUpper);
  if (!match) {
    return {
      rawCode: "",
      canonicalCode: "",
      shortCode: "",
      letter: "",
      groupNum: -1,
      subLetter: "",
      suffix: "",
      classNorm,
    };
  }

  const letter = match[1];
  const groupNum = parseInt(match[2], 10);
  const suffix = match[3] || "";
  const subLetterMatch = /^([A-Z])/.exec(suffix);
  const subLetter = subLetterMatch ? subLetterMatch[1] : "";
  const paddedNum = String(groupNum).padStart(2, "0");

  return {
    rawCode: `${letter}${match[2]}${suffix}`,
    canonicalCode: `${letter}${paddedNum}${suffix}`,
    shortCode: `${letter}${groupNum}${suffix}`,
    letter,
    groupNum,
    subLetter,
    suffix,
    classNorm,
  };
}

function buildDefaultDepartmentTree(): EffectiveDeptTree[] {
  return OFFICIAL_DEPARTMENTS.map((deptName) => ({
    name: deptName,
    categories: [...(OFFICIAL_TAXONOMY[deptName] || [])],
  }));
}

async function resolveEffectiveDepartments(
  tenantId: string,
  clientDepartments?: DepartmentConfig[],
  batchProducts?: ProductCategorizeInput[]
): Promise<{ tree: EffectiveDeptTree[]; configs: DepartmentConfig[] }> {
  let rawConfigs: DepartmentConfig[] = [];

  const supabaseAdmin = getSupabaseAdmin();
  if (supabaseAdmin && tenantId) {
    try {
      const { data: tenantRow } = await supabaseAdmin
        .from("tenants")
        .select("departments")
        .eq("id", tenantId)
        .maybeSingle();

      if (Array.isArray(tenantRow?.departments) && tenantRow.departments.length > 0) {
        rawConfigs = tenantRow.departments;
      }
    } catch (_) {}
  }

  if (rawConfigs.length === 0 && Array.isArray(clientDepartments) && clientDepartments.length > 0) {
    rawConfigs = clientDepartments;
  }

  const treeMap = new Map<
    string,
    {
      id: string;
      name: string;
      iconName: string;
      priority: number;
      categories: string[];
      catNormSet: Set<string>;
    }
  >();

  const ensureDeptEntry = (
    name: string,
    id?: string,
    iconName?: string,
    priority?: number
  ) => {
    const cleanName = sanitizeTextHint(name, 80);
    const norm = normalizeTaxonomyText(cleanName);
    if (!norm) return null;
    let entry = treeMap.get(norm);
    if (!entry) {
      entry = {
        id: id || `dept_${treeMap.size}`,
        name: cleanName,
        iconName: iconName || "Package",
        priority: typeof priority === "number" ? priority : treeMap.size,
        categories: [],
        catNormSet: new Set<string>(),
      };
      treeMap.set(norm, entry);
    }
    return entry;
  };

  const addCatToEntry = (entry: NonNullable<ReturnType<typeof ensureDeptEntry>>, cat: string) => {
    const cleanCat = sanitizeTextHint(cat, 80);
    const catNorm = normalizeTaxonomyText(cleanCat);
    if (!cleanCat || !catNorm || entry.catNormSet.has(catNorm)) return;
    entry.catNormSet.add(catNorm);
    entry.categories.push(cleanCat);
  };

  const combinedSourceConfigs = [
    ...(Array.isArray(rawConfigs) ? rawConfigs : []),
    ...(Array.isArray(clientDepartments) ? clientDepartments : []),
  ];

  for (let i = 0; i < combinedSourceConfigs.length; i++) {
    const d = combinedSourceConfigs[i];
    const entry = ensureDeptEntry(
      d?.name,
      String(d?.id || `dept_${i}`),
      String(d?.iconName || "Package"),
      typeof d?.priority === "number" ? d.priority : i
    );
    if (!entry) continue;
    if (Array.isArray(d?.categories)) {
      for (const c of d.categories) {
        addCatToEntry(entry, c);
      }
    }
  }

  OFFICIAL_DEPARTMENTS.forEach((officialDeptName, idx) => {
    const entry = ensureDeptEntry(officialDeptName, `official_${idx}`, "Package", idx);
    if (!entry) return;
    const officialCats = OFFICIAL_TAXONOMY[officialDeptName] || [];
    for (const c of officialCats) {
      addCatToEntry(entry, c);
    }
  });

  if (Array.isArray(batchProducts)) {
    for (const p of batchProducts) {
      const cat = sanitizeTextHint(p?.category, 80);
      if (!cat || isGenericOrFallbackCategory(cat)) continue;
      const catNorm = normalizeTaxonomyText(cat);
      let alreadyInTree = false;
      for (const entry of treeMap.values()) {
        if (entry.catNormSet.has(catNorm)) {
          alreadyInTree = true;
          break;
        }
      }
      if (!alreadyInTree) {
        const inferredDept =
          sanitizeTextHint(p?.department, 80) || getDepartmentForCategory(cat, rawConfigs);
        const entry = ensureDeptEntry(inferredDept || "Medicamentos");
        if (entry) {
          addCatToEntry(entry, cat);
        }
      }
    }
  }

  const tree: EffectiveDeptTree[] = [];
  const cleanConfigs: DepartmentConfig[] = [];

  for (const entry of treeMap.values()) {
    if (entry.categories.length === 0) continue;
    tree.push({ name: entry.name, categories: entry.categories });
    cleanConfigs.push({
      id: entry.id,
      name: entry.name,
      iconName: entry.iconName,
      priority: entry.priority,
      categories: entry.categories,
    });
  }

  if (tree.length === 0) {
    const defaultTree = buildDefaultDepartmentTree();
    const defaultConfigs: DepartmentConfig[] = defaultTree.map((d, idx) => ({
      id: `default_${idx}`,
      name: d.name,
      iconName: "Package",
      priority: idx,
      categories: d.categories,
    }));
    return { tree: defaultTree, configs: defaultConfigs };
  }

  return { tree, configs: cleanConfigs };
}

function findMatchingCategoryInList(
  candidates: string[],
  availableCategories: string[]
): string {
  for (const cand of candidates) {
    const candNorm = normalizeTaxonomyText(cand);
    if (!candNorm) continue;
    const exact = availableCategories.find((c) => normalizeTaxonomyText(c) === candNorm);
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const candNorm = normalizeTaxonomyText(cand);
    if (!candNorm) continue;
    const partial = availableCategories.find((c) => {
      const cNorm = normalizeTaxonomyText(c);
      if (!cNorm || isGenericOrFallbackCategory(c)) return false;
      return cNorm.includes(candNorm) || candNorm.includes(cNorm);
    });
    if (partial) return partial;
  }
  return "";
}

export interface CmedTreeMappingResult {
  department: string;
  category: string;
  atcCode: string;
  canonicalAtcCode: string;
  isSpecificMatch: boolean;
  isVitaminOrSupplement: boolean;
  isDermocosmetic: boolean;
  hasNonVitaminTherapeuticCmedCode: boolean;
  compatibleCategories: string[];
}

/**
 * Mapeia classes terapêuticas CMED (tanto EphMRA como `A10J`, `B3X`, `C9A`, `N2B` quanto ATC `A10BA`, `B03BB`, etc.)
 * e princípio ativo para a árvore real de departamentos e subcategorias da loja.
 */
export function resolveCmedCategoryFromTree(params: {
  therapeuticClass?: string;
  activePrinciple?: string;
  productName: string;
  tree: EffectiveDeptTree[];
}): CmedTreeMappingResult {
  const { therapeuticClass, activePrinciple, productName, tree } = params;
  const parsed = parseCmedAtcOrEphmraCode(therapeuticClass);
  const { letter, groupNum, subLetter, suffix, rawCode, canonicalCode, classNorm } = parsed;
  const atcCode = rawCode || canonicalCode;

  const hasValidCmedCode = Boolean(letter && groupNum >= 0);
  // APENAS A11* e A12* pertencem a Vitaminas e Suplementos na tabela CMED/EphMRA
  const isVitaminCmedCode = letter === "A" && (groupNum === 11 || groupNum === 12);
  // Bloqueio de falso positivo: se há código CMED terapêutico fora de A11*/A12* (ex: A4A9 Dramin B6),
  // NUNCA permitir que palavras como B6, B12, C, D, Zinco ou Piridoxina desviem para Vitaminas e Suplementos.
  const hasNonVitaminTherapeuticCmedCode = hasValidCmedCode && !isVitaminCmedCode;

  const nameNorm = normalizeForCategoryClassifier(productName || "");
  const activeNorm = normalizeForCategoryClassifier(activePrinciple || "");
  const nameAndActiveWords = `${nameNorm.wordText} ${activeNorm.wordText}`.trim();

  const medDepts = tree.filter((d) => isMedicationDepartmentName(d.name));
  const wellnessDepts = tree.filter((d) => isWellnessOrVitaminDepartmentName(d.name));
  const dermoDepts = tree.filter((d) => {
    const n = normalizeTaxonomyText(d.name);
    return n.includes("dermocosmetico") || n.includes("beleza") || n.includes("pele");
  });

  const pickAcrossDepts = (
    candidates: string[],
    orderedDepts: EffectiveDeptTree[]
  ): { department: string; category: string } | null => {
    for (const cand of candidates) {
      const candNorm = normalizeTaxonomyText(cand);
      if (!candNorm) continue;
      for (const dept of orderedDepts) {
        const exact = dept.categories.find((c) => normalizeTaxonomyText(c) === candNorm);
        if (exact) {
          return { department: dept.name, category: exact };
        }
      }
    }
    for (const cand of candidates) {
      const candNorm = normalizeTaxonomyText(cand);
      if (!candNorm || candNorm.length < 4) continue;
      for (const dept of orderedDepts) {
        const partial = dept.categories.find((c) => {
          const cNorm = normalizeTaxonomyText(c);
          if (!cNorm || isGenericOrFallbackCategory(c)) return false;
          return cNorm.includes(candNorm) || candNorm.includes(cNorm);
        });
        if (partial) {
          return { department: dept.name, category: partial };
        }
      }
    }
    return null;
  };

  const medFirstDepts = [
    ...medDepts,
    ...tree.filter((d) => !isMedicationDepartmentName(d.name)),
  ];
  const wellnessFirstDepts = [
    ...wellnessDepts,
    ...medDepts,
    ...tree.filter(
      (d) => !isWellnessOrVitaminDepartmentName(d.name) && !isMedicationDepartmentName(d.name)
    ),
  ];

  // 1. ANTIEMÉTICOS E ANTINAUSEANTES (A4A / A4A1 / A4A9 — ex: Dramin, Dramin B6, Vonau, Plasil, Meclin)
  // Avaliado ANTES de Vitaminas e estritamente mapeado para Saúde Digestiva (NUNCA Vitaminas e Suplementos).
  const isAntiemeticCmed =
    (letter === "A" && groupNum === 4) ||
    /\b(?:ANTIEMETIC|ANTINAUSEA)\b/i.test(classNorm);

  if (isAntiemeticCmed) {
    const compatible = [
      "Saúde Digestiva",
      "Estômago e Digestão",
      "Estômago e Digestivo",
      "Estômago",
      "Digestão",
      "Digestivo",
    ];
    const match = pickAcrossDepts(compatible, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode: true,
        compatibleCategories: compatible,
      };
    }
  }

  // 2. ANTIESPASMÓDICOS E ASSOCIAÇÕES COM ANALGÉSICO (A3A / A3D — ex: Buscopan, Buscopan Composto, Neocopan)
  // Aceita TANTO Dor e Febre QUANTO Saúde Digestiva como categorias válidas/compatíveis.
  const isAntispasmodicCmed =
    (letter === "A" && groupNum === 3) ||
    /\b(?:ANTIESPASMOD|ANTICOLINERGICO GASTRO)\b/i.test(classNorm);

  if (isAntispasmodicCmed) {
    const hasAnalgesicAssociation =
      (letter === "A" && groupNum === 3 && subLetter === "D") ||
      /\b(?:COMPOSTO|ANALGESIC|DIPIRONA|PARACETAMOL|IBUPROFENO|NEOCOPAN|ATROVERAN|TROPINAL)\b/.test(
        `${classNorm} ${nameAndActiveWords}`
      );
    const compatible = [
      "Dor e Febre",
      "Saúde Digestiva",
      "Analgésicos",
      "Analgésicos e Antitérmicos",
      "Estômago e Digestão",
      "Estômago e Digestivo",
    ];
    const preferredOrder = hasAnalgesicAssociation
      ? [
          "Dor e Febre",
          "Saúde Digestiva",
          "Analgésicos",
          "Estômago e Digestão",
          "Estômago e Digestivo",
        ]
      : [
          "Saúde Digestiva",
          "Dor e Febre",
          "Estômago e Digestão",
          "Estômago e Digestivo",
          "Analgésicos",
        ];
    const match = pickAcrossDepts(preferredOrder, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode: true,
        compatibleCategories: compatible,
      };
    }
  }

  // 3. DIABETES (A10* — A10A, A10B, A10C, A10D, A10H, A10J Biguanidas: Metformina/Glifage, etc.)
  const isDiabetesCmed =
    (letter === "A" && groupNum === 10) ||
    /\b(?:DIABET|ANTIDIABET|HIPOGLICEM|BIGUANID|INSULIN|SULFONILURE|GLIPTIN|GLIFLOZIN)\b/i.test(
      classNorm
    ) ||
    (!hasValidCmedCode &&
      /\b(?:METFORMINA|GLIFAGE|GLIBENCLAMIDA|DAONIL|GLICLAZIDA|DIAMICRON|AZUKON|GLIMEPIRIDA|AMARYL|INSULINA|LANTUS|HUMALOG|NOVORAPID|TRESIBA|JARDIANCE|FORXIGA|TRAYENTA|JANUVIA|GALVUS|VILDAGLIPTINA|SITAGLIPTINA|LINAGLIPTINA|ALOGLIPTINA|OZEMPIC|RYBELSUS|SAXENDA|VICTOZA|WEGOVY|MOUNJARO|SEMAGLUTIDA|LIRAGLUTIDA|TIRZEPATIDA|DAPAGLIFLOZINA|EMPAGLIFLOZINA|PIOGLITAZONA|ACARBOSA)\b/.test(
        nameAndActiveWords
      ));

  if (isDiabetesCmed) {
    const compatible = [
      "Diabetes",
      "Antidiabéticos",
      "Glicemia e Diabetes",
      "Controle de Diabetes",
    ];
    const match = pickAcrossDepts(compatible, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 4. VITAMINAS E SUPLEMENTOS MINERAIS (ESTRITAMENTE A11* e A12* na CMED!)
  // Se houver código CMED terapêutico fora de A11*/A12*, BLOQUEIA totalmente palavras-chave de vitamina/mineral.
  const isVitaminMineralCmed =
    isVitaminCmedCode ||
    (!hasNonVitaminTherapeuticCmedCode &&
      (/\b(?:VITAMIN|SUPLEMENTO MINERAL|POLIVITAMIN|MULTIVITAMIN)\b/i.test(classNorm) ||
        /\b(?:COLECALCIFEROL|VITAMINA D|VITAMINA D3|VITAMINA C|VITAMINA B12|VITAMINA B|VITAMINA E|VITAMINA A|POLIVITAMINICO|MULTIVITAMINICO|LAVITAN|CENTRUM|PHARMATON|SUPRADYN|TARGIFOR|REDOXON|CEWIN|CEBION|CARBONATO DE CALCIO|CITRATO DE CALCIO|CALCITRAN|OS CAL|CLORETO DE MAGNESIO|BIOTINA)\b/.test(
          nameAndActiveWords
        )));

  if (isVitaminMineralCmed) {
    const compatible = [
      "Vitaminas e Suplementos",
      "Vitaminas e Minerais",
      "Vitaminas",
      "Suplementos",
      "Imunidade",
    ];
    const match = pickAcrossDepts(compatible, wellnessFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: true,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode: false,
        compatibleCategories: compatible,
      };
    }
  }

  // 5. ANTIANÊMICOS (B3* / B03* — ex: Ácido Fólico, Sulfato Ferroso, Noripurum)
  // Não força Vitaminas e Suplementos como regra CMED (reservado a A11*/A12*), mas aceita categorias compatíveis.
  if (letter === "B" && groupNum === 3) {
    const compatible = [
      "Antianêmicos",
      "Vitaminas e Suplementos",
      "Vitaminas e Minerais",
      "Saúde da Mulher",
      "Outros Medicamentos",
    ];
    const match = pickAcrossDepts(["Antianêmicos", "Saúde da Mulher"], medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode: true,
        compatibleCategories: compatible,
      };
    }
    return {
      department: medDepts[0]?.name || "Medicamentos",
      category:
        findMatchingCategoryInList(["Outros Medicamentos"], medDepts[0]?.categories || []) ||
        "Outros Medicamentos",
      atcCode,
      canonicalAtcCode: canonicalCode,
      isSpecificMatch: false,
      isVitaminOrSupplement: false,
      isDermocosmetic: false,
      hasNonVitaminTherapeuticCmedCode: true,
      compatibleCategories: compatible,
    };
  }

  // 6. PRESSÃO ALTA / CARDIOVASCULAR / COLESTEROL (C1*–C11* / C01*–C11*)
  const isCardioCmed =
    (letter === "C" && groupNum >= 1 && groupNum <= 11) ||
    /\b(?:CARDIO|HIPERTENS|ANTI HIPERTENS|ANTIARRITMIC|VASOPROTETOR|DIURETIC|BETABLOQUEADOR|ANGIOTENSINA|COLESTEROL|HIPOLIPEMIANTE|ESTATINA|ANTIVARICOS|ANTI HEMORROID)\b/i.test(
      classNorm
    );

  if (isCardioCmed) {
    const isCholesterol =
      groupNum === 10 ||
      /\b(?:COLESTEROL|HIPOLIPEMIANTE|TRIGLICERID|ESTATINA|ROSUVASTATINA|ATORVASTATINA|SINVASTATINA|PITAVASTATINA|PRAVASTATINA|EZETIMIBA|CIPROFIBRATO|FENOFIBRATO)\b/i.test(
        `${classNorm} ${nameAndActiveWords}`
      );
    const compatible = [
      "Pressão e Coração",
      "Pressão Alta",
      "Hipertensão",
      "Cardiologia",
      "Coração e Pressão",
      "Cardiovascular",
      "Circulação",
      "Colesterol",
      "Colesterol e Triglicérides",
    ];
    const candidates = isCholesterol
      ? [
          "Colesterol",
          "Colesterol e Triglicérides",
          "Pressão e Coração",
          "Pressão Alta",
          "Hipertensão",
          "Cardiologia",
          "Coração e Pressão",
          "Cardiovascular",
          "Circulação",
        ]
      : compatible;
    const match = pickAcrossDepts(candidates, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 7. DOR, FEBRE, ANTI-INFLAMATÓRIOS E RELAXANTES MUSCULARES (N2*/N02*, M1*–M4*)
  const isPainFeverOrMskCmed =
    (letter === "N" && groupNum === 2) ||
    (letter === "M" && groupNum >= 1 && groupNum <= 4) ||
    /\b(?:ANALGES|ANTIPIRET|ANTITERMIC|ANTI INFLAMATOR|ANTIINFLAMATOR|ANTI REUMAT|ANTIRREUMAT|RELAXANTE MUSCULAR|ENXAQUECA|ANTIGOTOS)\b/i.test(
      classNorm
    );

  if (isPainFeverOrMskCmed) {
    const isMuscleRelaxant =
      (letter === "M" && groupNum === 3) ||
      /\b(?:RELAXANTE MUSCULAR)\b/i.test(classNorm);
    const isAntiInflammatory =
      (letter === "M" && (groupNum === 1 || groupNum === 2)) ||
      /\b(?:INFLAMATOR|REUMAT)\b/i.test(classNorm);

    const compatible = [
      "Dor e Febre",
      "Analgésicos",
      "Analgésicos e Antitérmicos",
      "Anti-inflamatórios",
      "Relaxantes Musculares",
      "Dores Musculares",
    ];
    const candidates = isMuscleRelaxant
      ? [
          "Relaxantes Musculares",
          "Dores Musculares",
          "Dor e Febre",
          "Analgésicos",
          "Anti-inflamatórios",
        ]
      : isAntiInflammatory
      ? [
          "Anti-inflamatórios",
          "Dores Musculares",
          "Dor e Febre",
          "Analgésicos",
          "Relaxantes Musculares",
        ]
      : compatible;

    const match = pickAcrossDepts(candidates, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 8. ALERGIAS: CORTICOSTEROIDES NASAIS TÓPICOS (R1A1 / R01AD), ANTIALÉRGICOS NASAIS (R1A6 / R01AC)
  //    E ANTI-HISTAMÍNICOS SISTÊMICOS (R6A / R06A)
  // Avaliado ANTES de Gripe e Resfriado — NUNCA agrupar R1A1/R1A6 em Gripe e Resfriado!
  const isNasalCorticoidOrAntiallergicCmed =
    letter === "R" &&
    groupNum === 1 &&
    (/^(?:A1|A6|AD|AC)/.test(suffix) ||
      /\b(?:CORTICOSTEROID|ANTIALERG|ANTI ALERG|BUDESONID|FLUTICASON|MOMETASON|BECLOMETASON|TRIANCINOLON|AVAMYS|BUSONID|NASONEX|NOEX|NASACORT|OMNARIS|AZELASTIN|CROMOGLICAT)\b/i.test(
        `${classNorm} ${nameAndActiveWords}`
      ));

  const isSystemicAntihistamineCmed =
    (letter === "R" && groupNum === 6) ||
    /\b(?:ANTI HISTAMIN|ANTIHISTAMIN|ANTIALERG)\b/i.test(classNorm);

  if (isNasalCorticoidOrAntiallergicCmed || isSystemicAntihistamineCmed) {
    const compatible = isNasalCorticoidOrAntiallergicCmed
      ? ["Alergias", "Antialérgicos", "Alergia", "Saúde Respiratória"]
      : ["Alergias", "Antialérgicos", "Alergia"];
    const match = pickAcrossDepts(["Alergias", "Antialérgicos", "Alergia"], medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 9. ASMA / BRONCODILATADORES / SAÚDE RESPIRATÓRIA (R3* / R03*)
  const isAsthmaOrRespiratoryCmed =
    (letter === "R" && groupNum === 3) ||
    /\b(?:ASMA|BRONCODILAT|ANTIASMAT)\b/i.test(classNorm);

  if (isAsthmaOrRespiratoryCmed) {
    const compatible = [
      "Saúde Respiratória",
      "Asma",
      "Respiratório",
      "Broncodilatadores",
      "Alergias",
    ];
    const match = pickAcrossDepts(
      [
        "Saúde Respiratória",
        "Asma",
        "Respiratório",
        "Broncodilatadores",
        "Gripe e Resfriado",
      ],
      medFirstDepts
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 10. GRIPE, RESFRIADO, EXPECTORANTES, ANTITUSSÍGENOS E DESCONGESTIONANTES NASAIS
  //     (R5A / R5C / R5D, R1A7 / R1A9 / R1B / R01AA / R01AB / R01BA, R2*, R4*, R7*)
  // NÃO engloba R1A1/R1A6 nem qualquer "NASAL" genérico sem ser descongestionante/salino!
  const isNasalDecongestantCmed =
    letter === "R" &&
    groupNum === 1 &&
    !isNasalCorticoidOrAntiallergicCmed &&
    (/^(?:A7|A9|B|AA|AB|BA|AX)/.test(suffix) ||
      /\b(?:DESCONGESTIONANT|SIMPATICOMIMETIC|SOLUCAO SALINA|CLORETO DE SODIO|NAFAZOLIN|OXIMETAZOLIN|XILOMETAZOLIN|NEOSORO|SORINE|RINOSORO|NARIDRIN|AFRIN|ATURGYL|OTRIVINA|MARESIS|SALSEP|NASOAR)\b/i.test(
        `${classNorm} ${nameAndActiveWords}`
      ));

  const isFluColdCoughCmed =
    isNasalDecongestantCmed ||
    (letter === "R" && (groupNum === 2 || groupNum === 4 || groupNum === 5 || groupNum === 7)) ||
    /\b(?:GRIPE|RESFRIADO|ANTIGRIPAL|TOSSE|EXPECTORANT|MUCOLITIC|ANTITUSSIG|DESCONGESTIONANT)\b/i.test(
      classNorm
    );

  if (isFluColdCoughCmed) {
    // R5A (antigripais com analgésico/antitérmico, ex: Tylenol Sinus, Benegrip, Cimegripe, Naldecon)
    // aceita TANTO Gripe e Resfriado QUANTO Dor e Febre como categorias compatíveis!
    const isAntigripalWithAnalgesic =
      (letter === "R" && groupNum === 5 && (subLetter === "A" || !subLetter)) ||
      /\b(?:PARACETAMOL|DIPIRONA|IBUPROFENO|TYLENOL|BENEGRIP|CIMEGRIPE|CORISTINA|RESFENOL|NALDECON|MULTIGRIP|FLUVIRAL|GRIPINEW|SINUTAB|ANALGES|ANTITERM|ANTIPIRET)\b/.test(
        `${classNorm} ${nameAndActiveWords}`
      );
    const compatible = isAntigripalWithAnalgesic
      ? [
          "Gripe e Resfriado",
          "Gripe, Resfriado e Tosse",
          "Gripe e Tosse",
          "Tosse e Resfriado",
          "Dor e Febre",
          "Analgésicos",
          "Saúde Respiratória",
        ]
      : [
          "Gripe e Resfriado",
          "Gripe, Resfriado e Tosse",
          "Gripe e Tosse",
          "Tosse e Resfriado",
          "Saúde Respiratória",
          "Respiratório",
        ];
    const match = pickAcrossDepts(
      [
        "Gripe e Resfriado",
        "Gripe, Resfriado e Tosse",
        "Gripe e Tosse",
        "Tosse e Resfriado",
        "Saúde Respiratória",
        "Respiratório",
      ],
      medFirstDepts
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 11. ESTÔMAGO E DIGESTÃO (A2*, A5*, A6*, A7*, A9* / A02*, A05*, A06*, A07*, A09*)
  const isDigestiveCmed =
    (letter === "A" && (groupNum === 2 || (groupNum >= 5 && groupNum <= 7) || groupNum === 9)) ||
    /\b(?:ANTIULCER|ANTIACID|LAXANT|ANTIDIARREIC|DIGESTIV|HEPATOPROTETOR|ANTIFLATULENT|GASTRO|COLAGOG|COLERETIC)\b/i.test(
      classNorm
    );

  if (isDigestiveCmed) {
    const compatible = [
      "Saúde Digestiva",
      "Estômago e Digestão",
      "Estômago e Digestivo",
      "Estômago",
      "Digestão",
      "Digestivo",
      "Azia",
      "Intestino",
    ];
    const match = pickAcrossDepts(compatible, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 12. ANTIBIÓTICOS, ANTIFÚNGICOS E ANTIPARASITÁRIOS (J1*–J5* / J01*–J05*, P1*–P3* / P01*–P03*)
  const isAntimicrobialOrAntiparasiticCmed =
    (letter === "J" && groupNum >= 1 && groupNum <= 5) ||
    (letter === "P" && groupNum >= 1 && groupNum <= 3) ||
    /\b(?:ANTIBIOTIC|ANTIBACTERIAN|ANTIMICROBIAN|PENICILIN|CEFALOSPORIN|MACROLID|FLUOROQUINOLON|ANTIFUNGIC|ANTIMICOT|ANTIVIRAL|ANTIPARASITAR|ANTI HELMINT|ANTIHELMINT|AMEBICID|VERMIFUG)\b/i.test(
      classNorm
    );

  if (isAntimicrobialOrAntiparasiticCmed) {
    const isParasitic =
      letter === "P" ||
      /\b(?:ANTIPARASITAR|HELMINT|AMEBICID|VERMIFUG)\b/i.test(classNorm);
    const isAntifungal =
      (letter === "J" && groupNum === 2) ||
      /\b(?:ANTIFUNGIC|ANTIMICOT)\b/i.test(classNorm);

    const candidates = isParasitic
      ? [
          "Antiparasitários",
          "Vermífugos",
          "Antibióticos",
          "Antibiótico",
          "Antimicrobianos",
          "Antifúngicos",
        ]
      : isAntifungal
      ? [
          "Antifúngicos",
          "Antibióticos",
          "Antibiótico",
          "Antimicrobianos",
          "Saúde da Mulher",
        ]
      : [
          "Antibióticos",
          "Antibiótico",
          "Antimicrobianos",
          "Antifúngicos",
          "Antiparasitários",
        ];

    const match = pickAcrossDepts(candidates, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: candidates,
      };
    }
  }

  // 13. SAÚDE MENTAL / SISTEMA NERVOSO (N3*–N7* / N03*–N07*)
  const isCnsMentalHealthCmed =
    (letter === "N" && groupNum >= 3 && groupNum <= 7) ||
    /\b(?:ANTIEPILEPTIC|ANTICONVULSIV|ANTIPARKINSON|PSICOLEPTIC|ANSIOLITIC|HIPNOTIC|SEDATIV|ANTIPSICOTIC|ANTIDEPRESSIV|PSICOANALEPTIC|SISTEMA NERVOSO)\b/i.test(
      classNorm
    );

  if (isCnsMentalHealthCmed) {
    const compatible = [
      "Sistema Nervoso",
      "Saúde Mental",
      "Controlados",
      "Neurologia",
      "Calmantes e Sono",
      "Sono e Relaxamento",
    ];
    const match = pickAcrossDepts(compatible, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: compatible,
      };
    }
  }

  // 14. SAÚDE FEMININA / CONTRACEPTIVOS (G1*–G3* / G01*–G03*) E UROLOGIA / SAÚDE DO HOMEM (G4* / G04*)
  const isGynecoOrUrologyCmed =
    (letter === "G" && groupNum >= 1 && groupNum <= 4) ||
    /\b(?:GINECOLOG|ANTICONCEP|CONTRACEPTIV|HORMONIO SEXUAL|ESTROGEN|PROGESTOGEN|UROLOG|PROSTAT|DISFUNCAO ERETIL)\b/i.test(
      classNorm
    );

  if (isGynecoOrUrologyCmed) {
    const isMaleUrology =
      ((letter === "G" && groupNum === 4) ||
        /\b(?:UROLOG|PROSTAT|DISFUNCAO ERETIL)\b/i.test(classNorm)) &&
      /\b(?:TADALAFILA|CIALIS|SILDENAFILA|VIAGRA|VARDENAFILA|FINASTERIDA|DUTASTERIDA|TANSULOSINA|DOXAZOSINA|ALFUZOSINA|PROSTATA|DISFUNCAO ERETIL|HIPERPLASIA PROSTATICA)\b/.test(
        `${nameAndActiveWords} ${classNorm}`
      );

    const candidates = isMaleUrology
      ? ["Saúde do Homem", "Urologia", "Saúde Sexual"]
      : [
          "Saúde da Mulher",
          "Saúde Feminina",
          "Ginecologia",
          "Anticoncepcionais",
          "Contraceptivos",
          ...(groupNum === 4 ? ["Saúde do Homem", "Urologia"] : []),
        ];

    const match = pickAcrossDepts(candidates, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: candidates,
      };
    }
  }

  // 15. OLHOS E OUVIDOS (S1*–S3* / S01*–S03*)
  const isEyeOrEarCmed =
    (letter === "S" && groupNum >= 1 && groupNum <= 3) ||
    /\b(?:OFTALMOLOG|OFTALMIC|COLIRIO|OCULAR|GLAUCOMA|OTOLOGIC|OUVIDO)\b/i.test(classNorm);

  if (isEyeOrEarCmed) {
    const isEar = groupNum === 2 || /\b(?:OTOLOGIC|OUVIDO)\b/i.test(classNorm);
    const candidates = isEar
      ? ["Ouvidos", "Olhos e Ouvidos", "Oftalmologia", "Colírios"]
      : ["Colírios", "Oftalmologia", "Olhos e Ouvidos", "Oftalmológicos", "Ouvidos"];
    const match = pickAcrossDepts(candidates, medFirstDepts);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: [...candidates, "Alergias"],
      };
    }
  }

  // 16. PELE E DERMATOLÓGICOS (D1*–D11* / D01*–D11*)
  const isDermoCmed =
    (letter === "D" && groupNum >= 1 && groupNum <= 11) ||
    /\b(?:DERMATOLOG|ANTIFUNGICO TOPICO|CORTICOSTEROIDE TOPICO|CICATRIZANTE|ANTIACNE|EMOLIENTE)\b/i.test(
      classNorm
    );

  if (isDermoCmed) {
    const isEmollientOrCosmeticDermo =
      groupNum === 2 || /\b(?:EMOLIENTE|PROTETOR CUTANEO)\b/i.test(classNorm);
    const isCorticoidOrAntiItch =
      groupNum === 4 ||
      groupNum === 7 ||
      /\b(?:CORTICOSTEROIDE|ANTIPRURIGINOS)\b/i.test(classNorm);
    const dermoCompatible = [
      "Dermatológicos",
      "Dermatológico",
      "Dermatologia",
      "Pomadas",
      "Cuidados com a Pele",
      "Cuidados com o Corpo",
      "Cuidados com o Rosto",
      "Alergias",
      "Primeiros Socorros",
    ];

    const specificDermoMatch = pickAcrossDepts(
      ["Dermatológicos", "Dermatológico", "Dermatologia", "Pomadas", "Cuidados com a Pele"],
      [...medDepts, ...dermoDepts, ...tree]
    );
    if (specificDermoMatch) {
      return {
        department: specificDermoMatch.department,
        category: specificDermoMatch.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: isEmollientOrCosmeticDermo,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: dermoCompatible,
      };
    }

    if (isEmollientOrCosmeticDermo) {
      const dermoCareMatch = pickAcrossDepts(
        ["Cuidados com a Pele", "Cuidados com o Corpo", "Cuidados com o Rosto"],
        [...dermoDepts, ...tree]
      );
      if (dermoCareMatch) {
        return {
          department: dermoCareMatch.department,
          category: dermoCareMatch.category,
          atcCode,
          canonicalAtcCode: canonicalCode,
          isSpecificMatch: true,
          isVitaminOrSupplement: false,
          isDermocosmetic: true,
          hasNonVitaminTherapeuticCmedCode,
          compatibleCategories: dermoCompatible,
        };
      }
    }

    if (isCorticoidOrAntiItch) {
      const allergyMatch = pickAcrossDepts(["Alergias", "Antialérgicos"], medFirstDepts);
      if (allergyMatch) {
        return {
          department: allergyMatch.department,
          category: allergyMatch.category,
          atcCode,
          canonicalAtcCode: canonicalCode,
          isSpecificMatch: true,
          isVitaminOrSupplement: false,
          isDermocosmetic: false,
          hasNonVitaminTherapeuticCmedCode,
          compatibleCategories: dermoCompatible,
        };
      }
    }
  }

  // 17. CORTICOSTEROIDES SISTÊMICOS (H2* / H02*) -> Alergias / Anti-inflamatórios
  if (letter === "H" && groupNum === 2) {
    const compatible = [
      "Alergias",
      "Antialérgicos",
      "Anti-inflamatórios",
      "Dor e Febre",
      "Saúde Respiratória",
    ];
    const match = pickAcrossDepts(
      ["Alergias", "Anti-inflamatórios", "Dor e Febre"],
      medFirstDepts
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: false,
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode: true,
        compatibleCategories: compatible,
      };
    }
  }

  // 18. Fallback Inteligente por Princípio Ativo / Nome (Regras Determinísticas FarmaFlow)
  // Bloqueia desvio para Vitaminas/Suplementos se houver código CMED terapêutico fora de A11*/A12*!
  const det = classifyProductCategory(
    productName,
    "",
    "",
    activePrinciple || "",
    "",
    isVitaminMineralCmed ? "Suplemento" : "Referência"
  );
  const detBlockedByCmedVitaminGuard =
    hasNonVitaminTherapeuticCmedCode && isWellnessOrVitaminDepartmentName(det.department);

  if (
    !detBlockedByCmedVitaminGuard &&
    det.subcategory &&
    !isGenericOrFallbackCategory(det.subcategory)
  ) {
    const match = pickAcrossDepts(
      [det.subcategory],
      isWellnessOrVitaminDepartmentName(det.department) ? wellnessFirstDepts : medFirstDepts
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement:
          !hasNonVitaminTherapeuticCmedCode && isWellnessOrVitaminDepartmentName(match.department),
        isDermocosmetic: false,
        hasNonVitaminTherapeuticCmedCode,
        compatibleCategories: [match.category],
      };
    }
  }

  const fallbackMedDept = medDepts[0] || tree[0];
  const fallbackOther = fallbackMedDept
    ? findMatchingCategoryInList(["Outros Medicamentos"], fallbackMedDept.categories) ||
      fallbackMedDept.categories.find((c) => normalizeTaxonomyText(c) === "outros medicamentos") ||
      fallbackMedDept.categories[0] ||
      "Outros Medicamentos"
    : "Outros Medicamentos";

  return {
    department: fallbackMedDept ? fallbackMedDept.name : "Medicamentos",
    category: fallbackOther,
    atcCode,
    canonicalAtcCode: canonicalCode,
    isSpecificMatch: false,
    isVitaminOrSupplement: isVitaminMineralCmed && !hasNonVitaminTherapeuticCmedCode,
    isDermocosmetic: false,
    hasNonVitaminTherapeuticCmedCode,
    compatibleCategories: [],
  };
}

function findUnambiguousSubcategoryInDepartment(
  deptTree: EffectiveDeptTree,
  preferredCategory: string,
  configs: DepartmentConfig[],
  isMedicationAllowed: boolean
): string | null {
  const prefNorm = normalizeTaxonomyText(preferredCategory);
  if (!prefNorm) return null;

  const exactInDept = deptTree.categories.find((c) => normalizeTaxonomyText(c) === prefNorm);
  if (exactInDept) {
    if (!isMedicationAllowed && normalizeTaxonomyText(exactInDept) === "outros medicamentos") {
      return null;
    }
    return exactInDept;
  }

  const nonAmbiguousInDept = deptTree.categories.filter((c) => {
    if (!isMedicationAllowed && normalizeTaxonomyText(c) === "outros medicamentos") {
      return false;
    }
    if (isGenericOrFallbackCategory(c)) {
      return false;
    }
    const resolved = getDepartmentForCategory(c, configs);
    return normalizeTaxonomyText(resolved) === normalizeTaxonomyText(deptTree.name);
  });

  if (nonAmbiguousInDept.length === 0) return null;

  const prefWords = new Set(prefNorm.split(" ").filter((w) => w.length >= 3));
  if (prefWords.size === 0) return null;

  let best: string | null = null;
  let bestScore = 0;

  for (const candidate of nonAmbiguousInDept) {
    const cNorm = normalizeTaxonomyText(candidate);
    let score = 0;
    for (const w of prefWords) {
      if (cNorm.includes(w)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return bestScore > 0 ? best : null;
}

function buildMedicationDepartmentFallback(
  tree: EffectiveDeptTree[],
  configs: DepartmentConfig[],
  anvisa: AnvisaMatchInfo,
  prod: ProductCategorizeInput
): { department: string; category: string; isSpecificMatch: boolean } | null {
  const mapped = resolveCmedCategoryFromTree({
    therapeuticClass: anvisa.therapeuticClass,
    activePrinciple: anvisa.activePrinciple || prod.activePrinciple,
    productName: prod.name,
    tree,
  });

  if (mapped.isSpecificMatch) {
    return {
      department: mapped.department,
      category: mapped.category,
      isSpecificMatch: true,
    };
  }

  const medDept = tree.find((d) => isMedicationDepartmentName(d.name));
  if (!medDept) return null;

  const safeCat =
    medDept.categories.find((c) => normalizeTaxonomyText(c) === "outros medicamentos") ||
    medDept.categories[0];

  if (!safeCat) return null;
  return {
    department: medDept.name,
    category: safeCat,
    isSpecificMatch: false,
  };
}

function buildNonMedicationFallback(
  tree: EffectiveDeptTree[],
  configs: DepartmentConfig[],
  prod: ProductCategorizeInput
): { department: string; category: string } | null {
  const det = classifyProductCategory(
    prod.name || "",
    prod.manufacturer || "",
    "",
    "",
    prod.description || "",
    prod.drugType || ""
  );

  if (!isMedicationDepartmentName(det.department)) {
    const dept = tree.find(
      (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(det.department)
    );
    if (dept) {
      const safeCat = findUnambiguousSubcategoryInDepartment(dept, det.subcategory, configs, false);
      if (safeCat) {
        return { department: dept.name, category: safeCat };
      }
    }
  }

  return null;
}

function normalizeCategorizeRefKey(rawRef: unknown): string {
  const raw = String(rawRef || "").trim().toUpperCase();
  if (!raw) return "";
  const m = raw.match(/^ITEM[_\s-]*(\d+)$/);
  if (m) return `ITEM_${m[1]}`;
  return raw;
}

// ============================================================================
// PASSADA 0 + RUNTIME OPENAI EXCLUSIVO + ESCRITA EM LOTE
// ============================================================================

interface GlobalEanConsensusEntry {
  category: string;
  hits: number;
  enrichedHits: number;
}

interface Pass0EanLookupResult {
  cleanEan: string;
  anvisa: AnvisaMatchInfo;
  globalPeer: GlobalEanConsensusEntry | null;
}

interface ResolvedSpecialProductRule {
  department: string;
  category: string;
  compatibleCategories: string[];
  label: string;
}

interface PreparedCategorizeContext {
  prod: ProductCategorizeInput;
  cleanEan: string;
  oldCategory: string;
  oldDepartment: string;
  oldCategoryInStoreTree: boolean;
  anvisa: AnvisaMatchInfo;
  globalPeer: GlobalEanConsensusEntry | null;
  mustBeMedication: boolean;
  forbiddenInMedication: boolean;
  hasPharmaHint: boolean;
  cmedMapping: CmedTreeMappingResult | null;
  specialRule: ResolvedSpecialProductRule | null;
  compatibleCategories: string[];
  isClearDepartmentMismatch: boolean;
  atcHint: { suggestedSubcategory: string; atcCode: string } | null;
}

interface PendingOutcomeDecision {
  ctx: PreparedCategorizeContext;
  chosenDepartment: string;
  chosenCategory: string;
  confidence: AiConfidenceLevel;
  reason: string;
  resolvedWithoutAi: boolean;
}

interface OpenAiCategorizerRuntime {
  apiKey: string;
  model: string;
  reasoningEffort: "minimal" | "low" | null;
  supportsTemperature: boolean;
  usesMaxCompletionTokens: boolean;
}

const tenantOpenAiCache = new Map<
  string,
  { fetchedAt: number; apiKey: string; configuredModel: string }
>();
const tenantTreeCache = new Map<
  string,
  { fetchedAt: number; configs: DepartmentConfig[] }
>();
const unavailableOpenAiModels = new Set<string>();

function isValidOpenAiModelName(rawModel?: string | null): string {
  const clean = String(rawModel || "").trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (lower === "auto" || lower.includes("gemini") || lower.includes("claude")) return "";
  if (/^(?:gpt-|o[134](?:-|$)|chatgpt-)/i.test(clean)) return clean;
  return "";
}

function buildOpenAiModelSpecs(apiKey: string, rawModel: string): OpenAiCategorizerRuntime {
  let model = isValidOpenAiModelName(rawModel) || DEFAULT_OPENAI_CATEGORIZER_MODEL;
  if (unavailableOpenAiModels.has(model.toLowerCase())) {
    model = FALLBACK_OPENAI_CATEGORIZER_MODEL;
  }
  const isGpt5 = /^gpt-5/i.test(model);
  const isReasoningO = /^o[134](?:-|$)/i.test(model);
  return {
    apiKey,
    model,
    reasoningEffort: isGpt5 ? "minimal" : isReasoningO ? "low" : null,
    supportsTemperature: !(isGpt5 || isReasoningO),
    usesMaxCompletionTokens: isGpt5 || isReasoningO,
  };
}

async function resolveOpenAiCategorizerRuntime(
  tenantId: string
): Promise<OpenAiCategorizerRuntime> {
  const envKey = (process.env.OPENAI_API_KEY || "").trim();
  const envModel =
    isValidOpenAiModelName(process.env.OPENAI_CATEGORIZER_MODEL) ||
    isValidOpenAiModelName(process.env.OPENAI_MODEL);

  let tenantApiKey = "";
  let tenantModel = "";

  if (tenantId) {
    const cached = tenantOpenAiCache.get(tenantId);
    if (cached && Date.now() - cached.fetchedAt < 60000) {
      tenantApiKey = cached.apiKey;
      tenantModel = cached.configuredModel;
    } else {
      const supabaseAdmin = getSupabaseAdmin();
      if (supabaseAdmin) {
        try {
          const { data: tRow } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .eq("id", tenantId)
            .maybeSingle();

          if (tRow) {
            const parseObj = (val: any) => {
              if (!val) return {};
              if (typeof val === "object") return val;
              try {
                return JSON.parse(String(val));
              } catch (_) {
                return {};
              }
            };
            const aiCfg = parseObj(
              tRow.ai_agent_config || tRow.ai_agent_settings || tRow.ai_config
            );
            const settings = parseObj(tRow.settings);

            tenantApiKey = String(
              settings?.openai_api_key ||
                tRow.openai_api_key ||
                aiCfg?.openai_api_key ||
                (typeof aiCfg?.apiKey === "string" && aiCfg.apiKey.startsWith("sk-")
                  ? aiCfg.apiKey
                  : "") ||
                (aiCfg?.provider === "openai"
                  ? aiCfg.apiKey || aiCfg.api_key || ""
                  : "") ||
                ""
            ).trim();

            tenantModel =
              isValidOpenAiModelName(aiCfg?.categorizer_model) ||
              isValidOpenAiModelName(settings?.openai_categorizer_model) ||
              (aiCfg?.provider === "openai" ? isValidOpenAiModelName(aiCfg?.model) : "");
          }
          tenantOpenAiCache.set(tenantId, {
            fetchedAt: Date.now(),
            apiKey: tenantApiKey,
            configuredModel: tenantModel,
          });
        } catch (_) {}
      }
    }
  }

  const finalKey = tenantApiKey || envKey;
  const finalModel = envModel || tenantModel || DEFAULT_OPENAI_CATEGORIZER_MODEL;
  return buildOpenAiModelSpecs(finalKey, finalModel);
}

export async function getOpenAiCategorizerHealth(
  tenantId?: string,
  runLiveProbe = false
): Promise<{
  ok: boolean;
  configured: boolean;
  provider: "openai";
  model: string;
  reasoningEffort: "minimal" | "low" | null;
  status: string;
  latencyMs: number;
  detail: string;
}> {
  const runtime = await resolveOpenAiCategorizerRuntime(String(tenantId || "").trim());
  if (!runtime.apiKey) {
    return {
      ok: false,
      configured: false,
      provider: "openai",
      model: runtime.model,
      reasoningEffort: runtime.reasoningEffort,
      status: "Não Configurada",
      latencyMs: 0,
      detail: "Variável OPENAI_API_KEY ausente no servidor e na loja.",
    };
  }

  if (!runLiveProbe) {
    return {
      ok: true,
      configured: true,
      provider: "openai",
      model: runtime.model,
      reasoningEffort: runtime.reasoningEffort,
      status: "Configurada",
      latencyMs: 0,
      detail: `Pronta na API OpenAI (${runtime.model}${
        runtime.reasoningEffort ? ` • reasoning:${runtime.reasoningEffort}` : ""
      }).`,
    };
  }

  const startedAt = Date.now();
  const tryProbe = async (targetRuntime: OpenAiCategorizerRuntime) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const bodyPayload: Record<string, any> = {
        model: targetRuntime.model,
        messages: [{ role: "user", content: "OK" }],
      };
      if (targetRuntime.usesMaxCompletionTokens) {
        bodyPayload.max_completion_tokens = 12;
        if (targetRuntime.reasoningEffort) {
          bodyPayload.reasoning_effort = targetRuntime.reasoningEffort;
        }
      } else {
        bodyPayload.max_tokens = 8;
        bodyPayload.temperature = 0;
      }

      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${targetRuntime.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify(bodyPayload),
      });
      const rawText = await resp.text();
      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch (_) {}

      if (!resp.ok) {
        const err = new Error(
          payload?.error?.message || rawText || `HTTP ${resp.status} da OpenAI`
        ) as any;
        err.status = resp.status;
        err.statusCode = resp.status;
        err.error = payload?.error;
        err.headers = resp.headers;
        throw err;
      }
      return targetRuntime;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let usedRuntime = runtime;
    try {
      usedRuntime = await tryProbe(runtime);
    } catch (probeErr: any) {
      const details = extractAiErrorDetails(probeErr);
      if (
        details.kind === "model_unavailable" &&
        runtime.model !== FALLBACK_OPENAI_CATEGORIZER_MODEL
      ) {
        unavailableOpenAiModels.add(runtime.model.toLowerCase());
        const fallbackRuntime = buildOpenAiModelSpecs(
          runtime.apiKey,
          FALLBACK_OPENAI_CATEGORIZER_MODEL
        );
        usedRuntime = await tryProbe(fallbackRuntime);
      } else {
        throw probeErr;
      }
    }

    const latencyMs = Date.now() - startedAt;
    return {
      ok: true,
      configured: true,
      provider: "openai",
      model: usedRuntime.model,
      reasoningEffort: usedRuntime.reasoningEffort,
      status: "OK",
      latencyMs,
      detail: `OpenAI operacional (${usedRuntime.model}) em ${latencyMs}ms.`,
    };
  } catch (err: any) {
    const details = extractAiErrorDetails(err);
    const status =
      details.kind === "rpm_limit"
        ? "429 RPM"
        : details.kind === "quota_exhausted"
        ? "Cota/Saldo Esgotado"
        : details.kind === "auth_error"
        ? "Chave Inválida"
        : "Indisponível";

    return {
      ok: false,
      configured: true,
      provider: "openai",
      model: runtime.model,
      reasoningEffort: runtime.reasoningEffort,
      status,
      latencyMs: Date.now() - startedAt,
      detail: details.sanitizedDetail || details.message,
    };
  }
}

async function resolveEffectiveDepartmentsFast(
  tenantId: string,
  clientDepartments?: DepartmentConfig[],
  batchProducts?: ProductCategorizeInput[]
): Promise<{ tree: EffectiveDeptTree[]; configs: DepartmentConfig[] }> {
  let rawConfigs: DepartmentConfig[] = [];

  const cachedTenant = tenantId ? tenantTreeCache.get(tenantId) : undefined;
  if (cachedTenant && Date.now() - cachedTenant.fetchedAt < 120000) {
    rawConfigs = cachedTenant.configs;
  } else {
    const supabaseAdmin = getSupabaseAdmin();
    if (supabaseAdmin && tenantId) {
      try {
        const { data: tenantRow } = await supabaseAdmin
          .from("tenants")
          .select("departments")
          .eq("id", tenantId)
          .maybeSingle();

        if (Array.isArray(tenantRow?.departments) && tenantRow.departments.length > 0) {
          rawConfigs = tenantRow.departments;
          tenantTreeCache.set(tenantId, { fetchedAt: Date.now(), configs: rawConfigs });
        }
      } catch (_) {}
    }
  }

  if (rawConfigs.length === 0 && Array.isArray(clientDepartments) && clientDepartments.length > 0) {
    rawConfigs = clientDepartments;
  }

  return resolveEffectiveDepartmentsFromSources(rawConfigs, clientDepartments, batchProducts);
}

function resolveEffectiveDepartmentsFromSources(
  rawConfigs: DepartmentConfig[],
  clientDepartments?: DepartmentConfig[],
  batchProducts?: ProductCategorizeInput[]
): { tree: EffectiveDeptTree[]; configs: DepartmentConfig[] } {
  const treeMap = new Map<
    string,
    {
      id: string;
      name: string;
      iconName: string;
      priority: number;
      categories: string[];
      catNormSet: Set<string>;
    }
  >();

  const ensureDeptEntry = (
    name: string,
    id?: string,
    iconName?: string,
    priority?: number
  ) => {
    const cleanName = sanitizeTextHint(name, 80);
    const norm = normalizeTaxonomyText(cleanName);
    if (!norm) return null;
    let entry = treeMap.get(norm);
    if (!entry) {
      entry = {
        id: id || `dept_${treeMap.size}`,
        name: cleanName,
        iconName: iconName || "Package",
        priority: typeof priority === "number" ? priority : treeMap.size,
        categories: [],
        catNormSet: new Set<string>(),
      };
      treeMap.set(norm, entry);
    }
    return entry;
  };

  const addCatToEntry = (entry: NonNullable<ReturnType<typeof ensureDeptEntry>>, cat: string) => {
    const cleanCat = sanitizeTextHint(cat, 80);
    const catNorm = normalizeTaxonomyText(cleanCat);
    if (!cleanCat || !catNorm || entry.catNormSet.has(catNorm)) return;
    entry.catNormSet.add(catNorm);
    entry.categories.push(cleanCat);
  };

  const combinedSourceConfigs = [
    ...(Array.isArray(rawConfigs) ? rawConfigs : []),
    ...(Array.isArray(clientDepartments) ? clientDepartments : []),
  ];

  for (let i = 0; i < combinedSourceConfigs.length; i++) {
    const d = combinedSourceConfigs[i];
    const entry = ensureDeptEntry(
      d?.name,
      String(d?.id || `dept_${i}`),
      String(d?.iconName || "Package"),
      typeof d?.priority === "number" ? d.priority : i
    );
    if (!entry) continue;
    if (Array.isArray(d?.categories)) {
      for (const c of d.categories) {
        addCatToEntry(entry, c);
      }
    }
  }

  OFFICIAL_DEPARTMENTS.forEach((officialDeptName, idx) => {
    const entry = ensureDeptEntry(officialDeptName, `official_${idx}`, "Package", idx);
    if (!entry) return;
    const officialCats = OFFICIAL_TAXONOMY[officialDeptName] || [];
    for (const c of officialCats) {
      addCatToEntry(entry, c);
    }
  });

  if (Array.isArray(batchProducts)) {
    for (const p of batchProducts) {
      const cat = sanitizeTextHint(p?.category, 80);
      if (!cat || isGenericOrFallbackCategory(cat)) continue;
      const catNorm = normalizeTaxonomyText(cat);
      let alreadyInTree = false;
      for (const entry of treeMap.values()) {
        if (entry.catNormSet.has(catNorm)) {
          alreadyInTree = true;
          break;
        }
      }
      if (!alreadyInTree) {
        const inferredDept =
          sanitizeTextHint(p?.department, 80) || getDepartmentForCategory(cat, rawConfigs);
        const entry = ensureDeptEntry(inferredDept || "Medicamentos");
        if (entry) {
          addCatToEntry(entry, cat);
        }
      }
    }
  }

  const tree: EffectiveDeptTree[] = [];
  const cleanConfigs: DepartmentConfig[] = [];

  for (const entry of treeMap.values()) {
    if (entry.categories.length === 0) continue;
    tree.push({ name: entry.name, categories: entry.categories });
    cleanConfigs.push({
      id: entry.id,
      name: entry.name,
      iconName: entry.iconName,
      priority: entry.priority,
      categories: entry.categories,
    });
  }

  if (tree.length === 0) {
    const defaultTree = buildDefaultDepartmentTree();
    const defaultConfigs: DepartmentConfig[] = defaultTree.map((d, idx) => ({
      id: `default_${idx}`,
      name: d.name,
      iconName: "Package",
      priority: idx,
      categories: d.categories,
    }));
    return { tree: defaultTree, configs: defaultConfigs };
  }

  return { tree, configs: cleanConfigs };
}

/**
 * Consulta em lote (blocos de até 150 EANs com `IN`) na base oficial CMED (`anvisa_medicamentos`)
 * e no Cache Global de categorias já auditadas em outras lojas da base (`products`).
 */
async function lookupCmedAndGlobalEanBatch(
  barcodes: string[],
  tenantId: string
): Promise<Map<string, Pass0EanLookupResult>> {
  const resultMap = new Map<string, Pass0EanLookupResult>();
  const cleanEans = Array.from(
    new Set(barcodes.map((b) => normalizeEanDigits(b)).filter(Boolean))
  );
  if (cleanEans.length === 0) return resultMap;

  for (const ean of cleanEans) {
    resultMap.set(ean, {
      cleanEan: ean,
      anvisa: { found: false },
      globalPeer: null,
    });
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return resultMap;

  const EAN_QUERY_CHUNK = 120;
  const eanChunks: string[][] = [];
  for (let i = 0; i < cleanEans.length; i += EAN_QUERY_CHUNK) {
    eanChunks.push(cleanEans.slice(i, i + EAN_QUERY_CHUNK));
  }

  const commercialEans = cleanEans.filter((e) => Boolean(isValidCommercialEan(e)));
  const commercialChunks: string[][] = [];
  for (let i = 0; i < commercialEans.length; i += EAN_QUERY_CHUNK) {
    commercialChunks.push(commercialEans.slice(i, i + EAN_QUERY_CHUNK));
  }

  const cmedPromise = Promise.all(
    eanChunks.map(async (chunk) => {
      try {
        const inList = chunk.join(",");
        let matchedRows: any[] = [];
        const { data: rows, error } = await supabaseAdmin
          .from("anvisa_medicamentos")
          .select("*")
          .or(`ean.in.(${inList}),ean2.in.(${inList}),ean3.in.(${inList})`)
          .limit(Math.max(500, chunk.length * 2));

        if (!error && Array.isArray(rows)) {
          matchedRows = rows;
        } else {
          const { data: altRows } = await supabaseAdmin
            .from("anvisa_medicamentos")
            .select("*")
            .in("ean", chunk)
            .limit(Math.max(500, chunk.length * 2));
          if (Array.isArray(altRows)) matchedRows = altRows;
        }

        for (const row of matchedRows) {
          const candidateEans = [
            row.ean,
            row.ean2,
            row.ean3,
            row.ean_1,
            row.ean_2,
            row.ean_3,
            row.barcode,
          ]
            .map((v) => normalizeEanDigits(v))
            .filter(Boolean);

          for (const ean of candidateEans) {
            const entry = resultMap.get(ean);
            if (entry && !entry.anvisa.found) {
              entry.anvisa = {
                found: true,
                activePrinciple: sanitizeTextHint(
                  row.principio_ativo || row.substancia || row.active_principle || "",
                  200
                ),
                presentation: sanitizeTextHint(row.apresentacao || row.presentation || "", 200),
                therapeuticClass: sanitizeTextHint(
                  row.classe_terapeutica || row.therapeutic_class || "",
                  160
                ),
                manufacturer: sanitizeTextHint(
                  row.laboratorio || row.detentor_registro || row.manufacturer || "",
                  140
                ),
                drugType: sanitizeTextHint(row.tipo_produto || row.drug_type || "", 80),
                tarja: sanitizeTextHint(row.tarja || "", 80),
                registroAnvisa: sanitizeTextHint(
                  row.registro_anvisa || row.registro || "",
                  60
                ),
                productName: sanitizeTextHint(
                  row.nome_comercial || row.produto || row.name || "",
                  200
                ),
              };
            }
          }
        }
      } catch (_) {}
    })
  );

  // Cache Global por EAN em outras lojas da base (somente categorias específicas válidas)
  const peerScoresByEan = new Map<
    string,
    Map<string, { rawCategory: string; score: number; hits: number; enrichedHits: number }>
  >();

  const peerPromise = Promise.all(
    commercialChunks.map(async (chunk) => {
      try {
        const { data: peerRows, error } = await supabaseAdmin
          .from("products")
          .select("barcode, category, is_ai_enriched")
          .neq("tenant_id", tenantId)
          .in("barcode", chunk)
          .limit(1500);

        if (error || !Array.isArray(peerRows)) return;

        for (const row of peerRows) {
          const ean = isValidCommercialEan(row.barcode);
          if (!ean) continue;
          const rawCat = sanitizeTextHint(row.category, 100);
          if (!rawCat || isGenericOrAmbiguousCategoryName(rawCat)) continue;

          const catNorm = normalizeTaxonomyText(rawCat);
          if (!catNorm) continue;

          let catMap = peerScoresByEan.get(ean);
          if (!catMap) {
            catMap = new Map();
            peerScoresByEan.set(ean, catMap);
          }

          const weight = row.is_ai_enriched ? 3 : 1;
          const existing = catMap.get(catNorm);
          if (existing) {
            existing.score += weight;
            existing.hits += 1;
            if (row.is_ai_enriched) existing.enrichedHits += 1;
          } else {
            catMap.set(catNorm, {
              rawCategory: rawCat,
              score: weight,
              hits: 1,
              enrichedHits: row.is_ai_enriched ? 1 : 0,
            });
          }
        }
      } catch (_) {}
    })
  );

  await Promise.all([cmedPromise, peerPromise]);

  for (const [ean, catMap] of peerScoresByEan.entries()) {
    const entry = resultMap.get(ean);
    if (!entry) continue;
    let best: { rawCategory: string; score: number; hits: number; enrichedHits: number } | null =
      null;
    for (const cand of catMap.values()) {
      if (!best || cand.score > best.score) {
        best = cand;
      }
    }
    if (best) {
      entry.globalPeer = {
        category: best.rawCategory,
        hits: best.hits,
        enrichedHits: best.enrichedHits,
      };
    }
  }

  return resultMap;
}

const PHARMA_ABBREV_BLOCK_REGEX =
  /\b(?:\d+(?:[.,]\d+)?\s*(?:MG|MCG|UI|CPR|COMP|COMPRIMIDOS?|CAPS|CAPSULAS?|AMP|AMPOLAS?|XPE|XAROPE|GTS|GOTAS|INJ|COLIRIO)|CLORIDRATO|BROMIDRATO|MALEATO|BESILATO|SUCCINATO|TARTARATO|DIPROPIONATO|FOSFATO|SULFATO|EMS|MEDLEY|EUROFARMA|ACHE|CIMED|NEO QUIMICA|GERMED|LEGRAND|SANDOZ|PRATI|GEOLAB|TEUTO)\b/;

interface HighPrecisionRule {
  pattern: RegExp;
  preferredDepartments: string[];
  preferredCategories: string[];
  label: string;
}

// Regras determinísticas de altíssima precisão para não-medicamentos abreviados em ERPs de farmácia
// (executadas SOMENTE quando EAN não é CMED e active_principle é vazio).
const HIGH_PRECISION_NON_MED_RULES: HighPrecisionRule[] = [
  {
    pattern:
      /\b(?:ESC(?:OVA)?\.?\s*DENT(?:AL|E)?|CR(?:EME)?\.?\s*DENT(?:AL)?|GEL\s+DENTAL|FIO\s+DENTAL|FITA\s+DENTAL|ENXAGUANTE\s+BUCAL|ANTISSEPTICO\s+BUCAL|COLGATE|ORAL\s*B|SENSODYNE|LISTERINE|CLOSE\s*UP|SORRISO|PARODONTAX|CURAPROX|PERIOGARD|CEPACAINE)\b/,
    preferredDepartments: ["Higiene e Cuidados Pessoais"],
    preferredCategories: ["Higiene Bucal", "Cuidados Bucais"],
    label: "Higiene Bucal",
  },
  {
    pattern:
      /\b(?:FRALDA|FRALDAS|FR\.?\s*(?:GERIAT|ADULT|INF|BABY|PAMPERS|HUGGIES|BABYSEC|POMPOM|MAMYPOKO)|ROUPA\s+INTIMA|ABS(?:ORVENTE)?\.?\s*GERIAT|PLENITUD|TENA|BIGFRAL|BIOFRAL|COTIDIAN|CONFORT\s+MASTER)\b/,
    preferredDepartments: ["Saúde, Ortopedia e Primeiros Socorros", "Mamãe e Bebê"],
    preferredCategories: ["Cuidados Adulto / Geriátrico", "Fraldas Infantis", "Fraldas"],
    label: "Fraldas",
  },
  {
    pattern:
      /\b(?:ATAD\.?\s*CREPOM|ATADURA|CURATIVO|BAND[\s-]?AID|ESPARADRAPO|MICROPORE|FITA\s+MICROPOROSA|GAZE|COMPRESSA\s+DE\s+GAZE|MERTHIOLATE|POVIDINE|ALCOOL\s*70|ALCOOL\s+EM\s+GEL|SORO\s+FISIOLOGICO)\b/,
    preferredDepartments: ["Saúde, Ortopedia e Primeiros Socorros"],
    preferredCategories: ["Primeiros Socorros", "Curativos"],
    label: "Primeiros Socorros / Curativos",
  },
  {
    pattern:
      /\b(?:PICOLE|SORVETE|SUFLAIR|KIT\s*KAT|CHOC(?:OLATE)?\.?\s+|CHOCOLATE|SNICKERS|TWIX|BOMBOM|BIS\s+(?:LACTA|OREO|BRANCO|BLACK)|BALA\s+|BALAS\s+|HALLS|MENTOS|TRIDENT|CHICLETE|DROPS|FINI|FREEGELLS|TIC\s*TAC|PIRULITO|BARRA\s+DE\s+CEREAL|PACOCA|SALGADINHO|DORITOS|RUFFLES|PRINGLES|CHEETOS|REFRIGERANTE|COCA[\s-]?COLA|GUARANA|AGUA\s+MINERAL|ENERGETICO|RED\s+BULL|MONSTER)\b/,
    preferredDepartments: ["Conveniência"],
    preferredCategories: ["Snacks", "Chocolates e Doces", "Alimentos e Bebidas"],
    label: "Conveniência / Doces",
  },
  {
    pattern:
      /\b(?:SHAMP(?:OO)?\.?|CONDICIONADOR|TONICO\s+CAP(?:ILAR)?|CREME\s+(?:DE|P\/|PARA)\s+PENTEAR|CR\.?\s*PENTEAR|MASCARA\s+CAP(?:ILAR)?|AMPOLA\s+CAP(?:ILAR)?|REPARADOR\s+DE\s+PONTAS|LEAVE[\s-]?IN|TINTURA\s+CAPILAR|BIOCOLOR|KOLESTON|COR\s*&\s*TON|IMEDIA|ELSEVE|PANTENE|TRESEMME|SEDA|SALON\s+LINE|SKALA|NOVEX|BIO\s+EXTRATUS|CLEAR\s+ANTICASPA|HEAD\s+SHOULDERS)\b/,
    preferredDepartments: ["Dermocosméticos e Beleza", "Higiene e Cuidados Pessoais"],
    preferredCategories: ["Cabelos"],
    label: "Cabelos",
  },
];

function classifyHighPrecisionNonMedication(
  prod: ProductCategorizeInput,
  tree: EffectiveDeptTree[],
  configs: DepartmentConfig[]
): { department: string; category: string; reason: string } | null {
  const nameCleanUpper = String(prod.name || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const wordText = normalizeForCategoryClassifier(prod.name || "").wordText;
  const brandWordText = normalizeForCategoryClassifier(prod.manufacturer || "").wordText;

  if (!nameCleanUpper || nameCleanUpper.length < 3) return null;
  if (
    PHARMA_ABBREV_BLOCK_REGEX.test(nameCleanUpper) ||
    PHARMA_ABBREV_BLOCK_REGEX.test(brandWordText)
  ) {
    return null;
  }

  for (const rule of HIGH_PRECISION_NON_MED_RULES) {
    if (!rule.pattern.test(nameCleanUpper) && !rule.pattern.test(wordText)) continue;

    // Caso específico de Fraldas: nunca chutar se não estiver claro Adulto vs Infantil
    if (rule.label === "Fraldas") {
      const isAdult = /\b(?:GERIAT|ADULTO|PLENITUD|TENA|BIGFRAL|BIOFRAL|COTIDIAN|CONFORT MASTER|ROUPA INTIMA|INCONTINENCIA|ABS\.?\s*GERIAT)\b/.test(
        `${nameCleanUpper} ${wordText}`
      );
      const isInfant = /\b(?:PAMPERS|HUGGIES|BABYSEC|MAMYPOKO|TURMA DA MONICA|POMPOM|PERSONAL BABY|CREMER|BABY|INFANTIL|RN|BEBE|XXG|XG)\b/.test(
        `${nameCleanUpper} ${wordText}`
      );
      if (!isAdult && !isInfant) {
        continue;
      }
      const targetCats = isAdult
        ? ["Cuidados Adulto / Geriátrico", "Fraldas Adulto", "Fraldas"]
        : ["Fraldas Infantis", "Fraldas"];
      for (const deptName of rule.preferredDepartments) {
        const deptObj = tree.find(
          (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(deptName)
        );
        if (!deptObj) continue;
        for (const candCat of targetCats) {
          const matchedCat = findUnambiguousSubcategoryInDepartment(deptObj, candCat, configs, false);
          if (matchedCat && !isGenericOrAmbiguousCategoryName(matchedCat)) {
            return {
              department: deptObj.name,
              category: matchedCat,
              reason: `Regra determinística alta precisão (0 tokens): ${matchedCat}`,
            };
          }
        }
      }
      continue;
    }

    for (const deptName of rule.preferredDepartments) {
      const deptObj = tree.find(
        (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(deptName)
      );
      if (!deptObj) continue;
      for (const candCat of rule.preferredCategories) {
        const matchedCat = findUnambiguousSubcategoryInDepartment(deptObj, candCat, configs, false);
        if (matchedCat && !isGenericOrAmbiguousCategoryName(matchedCat)) {
          return {
            department: deptObj.name,
            category: matchedCat,
            reason: `Regra determinística alta precisão (0 tokens): ${rule.label}`,
          };
        }
      }
    }
  }

  return null;
}

function isCategoryInCompatibleList(category: string, compatibleList: string[]): boolean {
  const catNorm = normalizeTaxonomyText(category);
  if (!catNorm || isGenericOrFallbackCategory(category)) return false;
  for (const cand of compatibleList) {
    const candNorm = normalizeTaxonomyText(cand);
    if (!candNorm) continue;
    if (catNorm === candNorm) return true;
    if (
      candNorm.length >= 5 &&
      catNorm.length >= 5 &&
      (catNorm.includes(candNorm) || candNorm.includes(catNorm))
    ) {
      return true;
    }
  }
  return false;
}

function findCategoryInTreeAcrossDepts(
  candidates: string[],
  preferredDeptNames: string[],
  tree: EffectiveDeptTree[]
): { department: string; category: string } | null {
  const preferredNorms = preferredDeptNames.map((n) => normalizeTaxonomyText(n));
  const orderedDepts = [
    ...tree.filter((d) => preferredNorms.includes(normalizeTaxonomyText(d.name))),
    ...tree.filter((d) => !preferredNorms.includes(normalizeTaxonomyText(d.name))),
  ];

  for (const cand of candidates) {
    const candNorm = normalizeTaxonomyText(cand);
    if (!candNorm) continue;
    for (const dept of orderedDepts) {
      const exact = dept.categories.find((c) => normalizeTaxonomyText(c) === candNorm);
      if (exact) return { department: dept.name, category: exact };
    }
  }
  for (const cand of candidates) {
    const candNorm = normalizeTaxonomyText(cand);
    if (!candNorm || candNorm.length < 4) continue;
    for (const dept of orderedDepts) {
      const partial = dept.categories.find((c) => {
        const cNorm = normalizeTaxonomyText(c);
        if (!cNorm || isGenericOrFallbackCategory(c)) return false;
        return cNorm.includes(candNorm) || candNorm.includes(cNorm);
      });
      if (partial) return { department: dept.name, category: partial };
    }
  }
  return null;
}

/**
 * Regras determinísticas de compatibilidade e classificação para produtos conhecidos
 * (mesmo sem match CMED — ex.: ByeBye Fever, Eparema, Epocler, Estomazil, Sal de Frutas, Engov,
 * Buscopan Composto, Neocopan, Tylenol Sinus, Dramin B6, Budesonida nasal).
 */
function resolveKnownSpecialProductRule(
  prod: ProductCategorizeInput,
  tree: EffectiveDeptTree[]
): ResolvedSpecialProductRule | null {
  const nameWords = normalizeForCategoryClassifier(prod.name || "").wordText;
  const activeWords = normalizeForCategoryClassifier(prod.activePrinciple || "").wordText;
  const combined = `${nameWords} ${activeWords}`.trim();
  if (!combined) return null;

  // 1. Compressas / adesivos para febre (ex.: ByeBye Fever)
  // Compatível com Dor e Febre, Mamãe e Bebê e Primeiros Socorros — se já estiver em Dor e Febre, NÃO mover!
  if (
    /\b(?:BYE\s*BYE\s*FEVER|BYEBYE\s*FEVER|BYEBYEFEVER|COMPRESSA\s+(?:PARA|DE|CONTRA)?\s*FEBRE|ADESIVO\s+(?:PARA|DE|CONTRA)?\s*FEBRE|ADESIVO\s+ANTITERMIC|COMPRESSA\s+GEL\s+(?:FEBRE|ANTITERMIC))\b/.test(
      combined
    )
  ) {
    const compatible = [
      "Dor e Febre",
      "Mamãe e Bebê",
      "Higiene do Bebê",
      "Cuidados com a Mamãe",
      "Primeiros Socorros",
      "Curativos",
    ];
    const match = findCategoryInTreeAcrossDepts(
      ["Dor e Febre", "Primeiros Socorros", "Higiene do Bebê", "Mamãe e Bebê"],
      ["Medicamentos", "Saúde, Ortopedia e Primeiros Socorros", "Mamãe e Bebê"],
      tree
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Compressa/Adesivo para Febre",
      };
    }
  }

  // 2. Antieméticos e antinauseantes conhecidos (Dramin, Dramin B6, Vonau, Plasil, Meclin)
  // Estritamente Saúde Digestiva — NUNCA Vitaminas e Suplementos!
  if (
    /\b(?:DRAMIN|DIMENIDRINATO|VONAU|ONDANSETRONA|NAUSEDRON|PLASIL|METOCLOPRAMIDA|MECLIN|MECLIZINA|BROMOPRIDA|DIGESAN)\b/.test(
      combined
    )
  ) {
    const compatible = [
      "Saúde Digestiva",
      "Estômago e Digestão",
      "Estômago e Digestivo",
      "Estômago",
      "Digestão",
      "Digestivo",
    ];
    const match = findCategoryInTreeAcrossDepts(compatible, ["Medicamentos"], tree);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Antiemético / Saúde Digestiva",
      };
    }
  }

  // 3. Digestivos, hepatoprotetores e fitoterápicos conhecidos (mesmo sem match CMED)
  // Ex.: Eparema, Epocler, Estomazil, Sal de Frutas, Eno, Engov, Sonrisal, Figatil, Xantinon
  if (
    /\b(?:EPAREMA|EPOCLER|ESTOMAZIL|SAL\s+DE\s+FRUTAS|ENO\b|ENGOV|SONRISAL|FIGATIL|XANTINON|GASTROL|PEPSAMAR|MYLANTA|GAVISCON|LEITE\s+DE\s+MAGNESIA|BOLDO\s+DO\s+CHILE|ALCACHOFRA\s+COMPOSTA)\b/.test(
      combined
    )
  ) {
    const compatible = [
      "Saúde Digestiva",
      "Estômago e Digestão",
      "Estômago e Digestivo",
      "Estômago",
      "Digestão",
      "Digestivo",
      "Azia",
    ];
    const match = findCategoryInTreeAcrossDepts(compatible, ["Medicamentos"], tree);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Digestivo / Hepatoprotetor",
      };
    }
  }

  // 4. Antiespasmódicos e associações com analgésico (Buscopan, Buscopan Composto, Neocopan, Tropinal, Atroveran)
  // Aceita TANTO Dor e Febre QUANTO Saúde Digestiva!
  if (
    /\b(?:BUSCOPAN|BUSCOFEM|NEOCOPAN|TROPINAL|ATROVERAN|ESCOPOLAMINA|BUTILBROMETO\s+DE\s+ESCOPOLAMINA|HIOSCINA)\b/.test(
      combined
    )
  ) {
    const isWithAnalgesic = /\b(?:COMPOSTO|NEOCOPAN|ATROVERAN|TROPINAL|BUSCOFEM|DIPIRONA|PARACETAMOL|IBUPROFENO)\b/.test(
      combined
    );
    const compatible = [
      "Dor e Febre",
      "Saúde Digestiva",
      "Analgésicos",
      "Analgésicos e Antitérmicos",
      "Estômago e Digestão",
      "Estômago e Digestivo",
    ];
    const preferredOrder = isWithAnalgesic
      ? ["Dor e Febre", "Saúde Digestiva", "Analgésicos", "Estômago e Digestão"]
      : ["Saúde Digestiva", "Dor e Febre", "Estômago e Digestão", "Analgésicos"];
    const match = findCategoryInTreeAcrossDepts(preferredOrder, ["Medicamentos"], tree);
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Antiespasmódico",
      };
    }
  }

  // 5. Corticosteroides e antialérgicos nasais (Budesonida nasal, Avamys, Busonid, Nasonex, Noex, Nasacort)
  // Estritamente Alergias (e compatível com Saúde Respiratória), NUNCA Gripe e Resfriado!
  if (
    /\b(?:AVAMYS|BUSONID|NASONEX|NOEX|NASACORT|OMNARIS)\b/.test(combined) ||
    (/\b(?:BUDESONIDA|FLUTICASONA|MOMETASONA|TRIANCINOLONA|BECLOMETASONA)\b/.test(combined) &&
      /\b(?:NASAL|SPRAY|32\s*MCG|50\s*MCG|64\s*MCG|100\s*MCG|27\s*5\s*MCG|AQUOSO|AQUEOUS)\b/.test(
        combined
      ))
  ) {
    const compatible = ["Alergias", "Antialérgicos", "Alergia", "Saúde Respiratória"];
    const match = findCategoryInTreeAcrossDepts(
      ["Alergias", "Antialérgicos", "Alergia"],
      ["Medicamentos"],
      tree
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Corticosteroide / Antialérgico Nasal",
      };
    }
  }

  // 6. Antigripais com analgésico/antitérmico (Tylenol Sinus, Benegrip, Cimegripe, Coristina, Resfenol, Naldecon)
  // Aceita TANTO Gripe e Resfriado QUANTO Dor e Febre!
  if (
    /\b(?:TYLENOL\s+SINUS|BENEGRIP|CIMEGRIPE|CORISTINA|RESFENOL|NALDECON|MULTIGRIP|FLUVIRAL|GRIPINEW|SINUTAB)\b/.test(
      combined
    )
  ) {
    const compatible = [
      "Gripe e Resfriado",
      "Gripe, Resfriado e Tosse",
      "Gripe e Tosse",
      "Dor e Febre",
      "Analgésicos",
    ];
    const match = findCategoryInTreeAcrossDepts(
      ["Gripe e Resfriado", "Dor e Febre"],
      ["Medicamentos"],
      tree
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        compatibleCategories: compatible,
        label: "Antigripal com Analgésico",
      };
    }
  }

  return null;
}

/**
 * Regra de Modo Seguro ("safe" = "Somente erros claros e sem categoria"):
 * Mantém a categoria atual se o produto já está em uma categoria específica da árvore da loja,
 * no departamento correto e sem contradição terapêutica clara (CMED/regra específica).
 */
function shouldKeepInSafeMode(params: {
  ctx: PreparedCategorizeContext;
  proposedDepartment: string;
  proposedCategory: string;
  reorgMode: CategorizeReorgMode;
}): boolean {
  const { ctx, proposedDepartment, proposedCategory, reorgMode } = params;
  if (reorgMode !== "safe") return false;

  const {
    oldCategory,
    oldDepartment,
    oldCategoryInStoreTree,
    compatibleCategories,
    isClearDepartmentMismatch,
  } = ctx;

  // 1. Sem categoria / Geral / Outros / fora da árvore oficial da loja -> SEMPRE organizar
  if (isGenericOrFallbackCategory(oldCategory) || !oldCategoryInStoreTree) {
    return false;
  }

  // 2. Se já é a mesma categoria, não precisa intervir
  if (normalizeTaxonomyText(oldCategory) === normalizeTaxonomyText(proposedCategory)) {
    return false;
  }

  // 3. Erro gritante de departamento (ex.: medicamento em Perfumaria/Vitaminas, fralda em Medicamentos) -> SEMPRE corrigir
  if (
    isClearDepartmentMismatch ||
    normalizeTaxonomyText(oldDepartment) !== normalizeTaxonomyText(proposedDepartment)
  ) {
    return false;
  }

  // 4. Contradição terapêutica clara (ex.: Budesonida R1A1 em Gripe e Resfriado, Loratadina R6A em Saúde Digestiva) -> SEMPRE corrigir
  if (
    compatibleCategories.length > 0 &&
    !isCategoryInCompatibleList(oldCategory, compatibleCategories)
  ) {
    return false;
  }

  // 5. Já está em categoria válida no mesmo departamento sem erro claro -> preservar no modo seguro!
  return true;
}

function buildPreparedContexts(
  products: ProductCategorizeInput[],
  eanLookupMap: Map<string, Pass0EanLookupResult>,
  effectiveTree: EffectiveDeptTree[],
  effectiveConfigs: DepartmentConfig[]
): PreparedCategorizeContext[] {
  const knownStoreSubcatsNorm = new Set<string>();
  for (const dept of effectiveTree) {
    for (const cat of dept.categories) {
      const norm = normalizeTaxonomyText(cat);
      if (norm && !isGenericOrFallbackCategory(cat)) {
        knownStoreSubcatsNorm.add(norm);
      }
    }
  }

  return products.map((prod) => {
    const cleanEan = normalizeEanDigits(prod.barcode);
    const eanInfo = cleanEan ? eanLookupMap.get(cleanEan) : undefined;
    const anvisa: AnvisaMatchInfo = eanInfo?.anvisa?.found ? eanInfo.anvisa : { found: false };
    const globalPeer = eanInfo?.globalPeer || null;

    const oldCategory = sanitizeTextHint(prod.category, 100) || "Sem Categoria";
    const oldDepartment =
      sanitizeTextHint(prod.department, 100) ||
      (prod.category ? getDepartmentForCategory(prod.category, effectiveConfigs) : "Sem Departamento");
    const oldCatNorm = normalizeTaxonomyText(oldCategory);
    const oldCategoryInStoreTree =
      Boolean(oldCatNorm) &&
      !isGenericOrFallbackCategory(oldCategory) &&
      knownStoreSubcatsNorm.has(oldCatNorm);

    const nameNorm = normalizeForCategoryClassifier(prod.name || "");
    const drugTypeNorm = normalizeTaxonomyText(prod.drugType || "");
    const isMedDrugType = MEDICATION_DRUG_TYPES_NORM.has(drugTypeNorm);
    const isCosmeticDrugType = NON_MED_DRUG_TYPES_NORM.has(drugTypeNorm);
    const hasActivePrinciple = Boolean(sanitizeTextHint(prod.activePrinciple, 160));
    const hasPharmaHint =
      hasActivePrinciple ||
      isMedDrugType ||
      PHARMA_ABBREV_BLOCK_REGEX.test(nameNorm.rawUpper);

    const cmedMapping = anvisa.found
      ? resolveCmedCategoryFromTree({
          therapeuticClass: anvisa.therapeuticClass,
          activePrinciple: anvisa.activePrinciple || prod.activePrinciple,
          productName: prod.name,
          tree: effectiveTree,
        })
      : null;

    const specialRule = resolveKnownSpecialProductRule(prod, effectiveTree);

    const isLegitimateWellnessOrDermo = Boolean(
      cmedMapping?.isVitaminOrSupplement || cmedMapping?.isDermocosmetic
    );

    const mustBeMedication = Boolean(
      !isLegitimateWellnessOrDermo &&
        (anvisa.found ||
          prod.requires_prescription === true ||
          (hasActivePrinciple && isMedDrugType))
    );

    const hasPerfumeryTerms =
      PERFUMERY_HYGIENE_LOCK_REGEX.test(nameNorm.wordText) &&
      !NASAL_OR_INHALER_EXCEPTION_REGEX.test(nameNorm.wordText);

    const forbiddenInMedication = Boolean(
      !anvisa.found &&
        !mustBeMedication &&
        (isCosmeticDrugType || hasPerfumeryTerms)
    );

    const compatibleSet = new Set<string>();
    if (cmedMapping?.compatibleCategories?.length) {
      for (const c of cmedMapping.compatibleCategories) compatibleSet.add(c);
    }
    if (specialRule?.compatibleCategories?.length) {
      for (const c of specialRule.compatibleCategories) compatibleSet.add(c);
    }
    const compatibleCategories = Array.from(compatibleSet);

    // Erro gritante de departamento:
    // - Medicamento (não-vitamina) dentro de Perfumaria/Higiene/Conveniência/Mamãe e Bebê
    // - Medicamento com código CMED fora de A11*/A12* (ex.: A4A9 Dramin B6) dentro de Vitaminas e Suplementos
    // - Perfumaria/Higiene/Fralda dentro de Medicamentos
    const isMedInWrongVitaminDept =
      Boolean(cmedMapping?.hasNonVitaminTherapeuticCmedCode) &&
      !cmedMapping?.isVitaminOrSupplement &&
      (isWellnessOrVitaminDepartmentName(oldDepartment) ||
        oldCatNorm.includes("vitamina") ||
        oldCatNorm.includes("suplemento"));

    const isMedInNonHealthDept =
      mustBeMedication &&
      (INCOMPATIBLE_NON_MED_SUBCATEGORIES_NORM.has(oldCatNorm) ||
        (isIncompatibleNonHealthDepartmentName(oldDepartment) &&
          !isMedicationDepartmentName(oldDepartment) &&
          !isWellnessOrVitaminDepartmentName(oldDepartment)));

    const isNonMedInMedDept =
      forbiddenInMedication && isMedicationDepartmentName(oldDepartment);

    const isClearDepartmentMismatch = Boolean(
      isMedInWrongVitaminDept || isMedInNonHealthDept || isNonMedInMedDept
    );

    const atcHint = cmedMapping
      ? {
          suggestedSubcategory: cmedMapping.category,
          atcCode: cmedMapping.atcCode || cmedMapping.canonicalAtcCode,
        }
      : null;

    return {
      prod,
      cleanEan,
      oldCategory,
      oldDepartment,
      oldCategoryInStoreTree,
      anvisa,
      globalPeer,
      mustBeMedication,
      forbiddenInMedication,
      hasPharmaHint,
      cmedMapping,
      specialRule,
      compatibleCategories,
      isClearDepartmentMismatch,
      atcHint,
    };
  });
}

function resolvePass0ForContexts(params: {
  contexts: PreparedCategorizeContext[];
  effectiveTree: EffectiveDeptTree[];
  effectiveConfigs: DepartmentConfig[];
  deterministicMode: boolean;
  reorgMode: CategorizeReorgMode;
}): Map<string, PendingOutcomeDecision> {
  const { contexts, effectiveTree, effectiveConfigs, deterministicMode, reorgMode } = params;
  const medDeptObj = effectiveTree.find((d) => isMedicationDepartmentName(d.name));
  const preResolvedById = new Map<string, PendingOutcomeDecision>();

  for (const ctx of contexts) {
    const {
      prod,
      anvisa,
      globalPeer,
      oldCategory,
      oldDepartment,
      mustBeMedication,
      forbiddenInMedication,
      hasPharmaHint,
      cmedMapping,
      specialRule,
      compatibleCategories,
      isClearDepartmentMismatch,
    } = ctx;

    // 00. REGRA DE OURO CONSERVADORA:
    // Se a categoria atual do produto JÁ pertence ao conjunto de categorias compatíveis
    // (não é genérica/vazia e não há erro gritante de departamento), MANTÉM a categoria atual
    // como "Já correto (mantido)" e NÃO propõe alteração nem envia para Revisão Manual/IA!
    if (
      !isGenericOrFallbackCategory(oldCategory) &&
      !isClearDepartmentMismatch &&
      compatibleCategories.length > 0 &&
      isCategoryInCompatibleList(oldCategory, compatibleCategories)
    ) {
      preResolvedById.set(prod.id, {
        ctx,
        chosenDepartment: oldDepartment,
        chosenCategory: oldCategory,
        confidence: "high",
        reason: `Já correto (mantido — "${oldCategory}" compatível com ${
          cmedMapping?.atcCode || specialRule?.label || "classe terapêutica"
        } • 0 tokens)`,
        resolvedWithoutAi: true,
      });
      continue;
    }

    // 0A. ANVISA CMED por EAN + Classe Terapêutica (EphMRA/ATC) mapeada para subcategoria ESPECÍFICA da árvore
    if (anvisa.found && cmedMapping && cmedMapping.isSpecificMatch) {
      if (
        shouldKeepInSafeMode({
          ctx,
          proposedDepartment: cmedMapping.department,
          proposedCategory: cmedMapping.category,
          reorgMode,
        })
      ) {
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: oldDepartment,
          chosenCategory: oldCategory,
          confidence: "high",
          reason: `Já correto (mantido — modo seguro: "${oldCategory}" válida • 0 tokens)`,
          resolvedWithoutAi: true,
        });
        continue;
      }
      if (
        !shouldBlockGenericDowngrade({
          oldCategory,
          oldDepartment,
          newCategory: cmedMapping.category,
          mustBeMedication,
          isVitaminOrSupplement: cmedMapping.isVitaminOrSupplement,
          isDermocosmetic: cmedMapping.isDermocosmetic,
        })
      ) {
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: cmedMapping.department,
          chosenCategory: cmedMapping.category,
          confidence: "high",
          reason: `CMED oficial (${cmedMapping.atcCode || anvisa.therapeuticClass || "EAN validado"} • 0 tokens)`,
          resolvedWithoutAi: true,
        });
        continue;
      }
    }

    // 0A2. Regra especial determinística para produtos conhecidos (mesmo sem match CMED — ex.: Eparema, Epocler,
    // Estomazil, Sal de Frutas, Engov, ByeBye Fever, Buscopan Composto, Neocopan, Budesonida nasal, Dramin B6)
    if (specialRule) {
      if (
        shouldKeepInSafeMode({
          ctx,
          proposedDepartment: specialRule.department,
          proposedCategory: specialRule.category,
          reorgMode,
        })
      ) {
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: oldDepartment,
          chosenCategory: oldCategory,
          confidence: "high",
          reason: `Já correto (mantido — modo seguro: "${oldCategory}" preservada • 0 tokens)`,
          resolvedWithoutAi: true,
        });
        continue;
      }
      if (
        !shouldBlockGenericDowngrade({
          oldCategory,
          oldDepartment,
          newCategory: specialRule.category,
          mustBeMedication,
        })
      ) {
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: specialRule.department,
          chosenCategory: specialRule.category,
          confidence: "high",
          reason: `Regra terapêutica conhecida (${specialRule.label} • 0 tokens)`,
          resolvedWithoutAi: true,
        });
        continue;
      }
    }

    // 0B. Cache Global por EAN em lote (reaproveita categoria já auditada/validada em outras lojas respeitando anti-mistura e compatibilidade CMED)
    if (globalPeer?.category && !isGenericOrAmbiguousCategoryName(globalPeer.category)) {
      let matchedDept: EffectiveDeptTree | undefined;
      let matchedCat = "";

      for (const dept of effectiveTree) {
        const found = findMatchingCategoryInList([globalPeer.category], dept.categories);
        if (found && !isGenericOrAmbiguousCategoryName(found)) {
          const resolvedCat = findUnambiguousSubcategoryInDepartment(
            dept,
            found,
            effectiveConfigs,
            mustBeMedication || isMedicationDepartmentName(dept.name)
          );
          if (resolvedCat && !isGenericOrAmbiguousCategoryName(resolvedCat)) {
            matchedDept = dept;
            matchedCat = resolvedCat;
            break;
          }
        }
      }

      if (matchedDept && matchedCat) {
        const peerInMedDept = isMedicationDepartmentName(matchedDept.name);
        const peerInPerfumery = isPerfumeryOrHygieneDepartmentName(matchedDept.name);
        const peerBlockedByVitaminGuard =
          Boolean(cmedMapping?.hasNonVitaminTherapeuticCmedCode) &&
          (isWellnessOrVitaminDepartmentName(matchedDept.name) ||
            normalizeTaxonomyText(matchedCat).includes("vitamina") ||
            normalizeTaxonomyText(matchedCat).includes("suplemento"));
        const peerBlockedByCompatibility =
          compatibleCategories.length > 0 &&
          !isCategoryInCompatibleList(matchedCat, compatibleCategories);

        const peerAllowedForMed =
          !mustBeMedication ||
          peerInMedDept ||
          ((cmedMapping?.isVitaminOrSupplement || cmedMapping?.isDermocosmetic) &&
            !peerInPerfumery);
        const peerAllowedForNonMed =
          mustBeMedication || (!peerInMedDept && !forbiddenInMedication) || !peerInMedDept;

        if (
          !peerBlockedByVitaminGuard &&
          !peerBlockedByCompatibility &&
          peerAllowedForMed &&
          peerAllowedForNonMed &&
          !(forbiddenInMedication && peerInMedDept) &&
          !shouldBlockGenericDowngrade({
            oldCategory,
            oldDepartment,
            newCategory: matchedCat,
            mustBeMedication,
            isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
            isDermocosmetic: cmedMapping?.isDermocosmetic,
          })
        ) {
          if (
            shouldKeepInSafeMode({
              ctx,
              proposedDepartment: matchedDept.name,
              proposedCategory: matchedCat,
              reorgMode,
            })
          ) {
            preResolvedById.set(prod.id, {
              ctx,
              chosenDepartment: oldDepartment,
              chosenCategory: oldCategory,
              confidence: "high",
              reason: `Já correto (mantido — modo seguro: "${oldCategory}" preservada • 0 tokens)`,
              resolvedWithoutAi: true,
            });
            continue;
          }
          preResolvedById.set(prod.id, {
            ctx,
            chosenDepartment: matchedDept.name,
            chosenCategory: matchedCat,
            confidence: "high",
            reason: `Cache Global por EAN (${matchedCat} • 0 tokens)`,
            resolvedWithoutAi: true,
          });
          continue;
        }
      }
    }

    // 0C. Regras determinísticas de alta precisão para NÃO-MEDICAMENTOS
    // (somente quando EAN não for medicamento na CMED e active_principle estiver vazio)
    const emptyActivePrinciple = !sanitizeTextHint(prod.activePrinciple, 160);
    if (!anvisa.found && emptyActivePrinciple && !mustBeMedication && !hasPharmaHint) {
      const highPrec = classifyHighPrecisionNonMedication(prod, effectiveTree, effectiveConfigs);
      if (
        highPrec &&
        !shouldBlockGenericDowngrade({
          oldCategory,
          oldDepartment,
          newCategory: highPrec.category,
          mustBeMedication: false,
          isVitaminOrSupplement: isWellnessOrVitaminDepartmentName(highPrec.department),
        })
      ) {
        if (
          shouldKeepInSafeMode({
            ctx,
            proposedDepartment: highPrec.department,
            proposedCategory: highPrec.category,
            reorgMode,
          })
        ) {
          preResolvedById.set(prod.id, {
            ctx,
            chosenDepartment: oldDepartment,
            chosenCategory: oldCategory,
            confidence: "high",
            reason: `Já correto (mantido — modo seguro: "${oldCategory}" preservada • 0 tokens)`,
            resolvedWithoutAi: true,
          });
          continue;
        }
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: highPrec.department,
          chosenCategory: highPrec.category,
          confidence: "high",
          reason: highPrec.reason,
          resolvedWithoutAi: true,
        });
        continue;
      }
    }

    // 0D. Regra determinística FarmaFlow (não-medicamentos inequívocos + medicamentos específicos)
    const det = classifyProductCategory(
      prod.name || "",
      prod.manufacturer || "",
      "",
      anvisa.activePrinciple || prod.activePrinciple || "",
      prod.description || "",
      anvisa.drugType || prod.drugType || ""
    );

    const detIsMed = isMedicationDepartmentName(det.department);
    const detBlockedByVitaminGuard =
      Boolean(cmedMapping?.hasNonVitaminTherapeuticCmedCode) &&
      isWellnessOrVitaminDepartmentName(det.department);

    if (!detBlockedByVitaminGuard && !mustBeMedication && !detIsMed && !hasPharmaHint) {
      const targetDept = effectiveTree.find(
        (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(det.department)
      );
      if (targetDept) {
        const safeCat = findUnambiguousSubcategoryInDepartment(
          targetDept,
          det.subcategory,
          effectiveConfigs,
          false
        );
        if (
          safeCat &&
          !isGenericOrAmbiguousCategoryName(safeCat) &&
          !shouldBlockGenericDowngrade({
            oldCategory,
            oldDepartment,
            newCategory: safeCat,
            mustBeMedication: false,
            isVitaminOrSupplement: isWellnessOrVitaminDepartmentName(targetDept.name),
          })
        ) {
          if (
            shouldKeepInSafeMode({
              ctx,
              proposedDepartment: targetDept.name,
              proposedCategory: safeCat,
              reorgMode,
            })
          ) {
            preResolvedById.set(prod.id, {
              ctx,
              chosenDepartment: oldDepartment,
              chosenCategory: oldCategory,
              confidence: "high",
              reason: `Já correto (mantido — modo seguro: "${oldCategory}" preservada • 0 tokens)`,
              resolvedWithoutAi: true,
            });
            continue;
          }
          preResolvedById.set(prod.id, {
            ctx,
            chosenDepartment: targetDept.name,
            chosenCategory: safeCat,
            confidence: "high",
            reason: `Regra determinística FarmaFlow (0 tokens): ${safeCat}`,
            resolvedWithoutAi: true,
          });
          continue;
        }
      }
    } else if (
      mustBeMedication &&
      detIsMed &&
      !isGenericOrFallbackCategory(det.subcategory) &&
      medDeptObj
    ) {
      const safeMedCat = findUnambiguousSubcategoryInDepartment(
        medDeptObj,
        det.subcategory,
        effectiveConfigs,
        true
      );
      if (
        safeMedCat &&
        !isGenericOrFallbackCategory(safeMedCat) &&
        !shouldBlockGenericDowngrade({
          oldCategory,
          oldDepartment,
          newCategory: safeMedCat,
          mustBeMedication: true,
        })
      ) {
        if (
          shouldKeepInSafeMode({
            ctx,
            proposedDepartment: medDeptObj.name,
            proposedCategory: safeMedCat,
            reorgMode,
          })
        ) {
          preResolvedById.set(prod.id, {
            ctx,
            chosenDepartment: oldDepartment,
            chosenCategory: oldCategory,
            confidence: "high",
            reason: `Já correto (mantido — modo seguro: "${oldCategory}" preservada • 0 tokens)`,
            resolvedWithoutAi: true,
          });
          continue;
        }
        preResolvedById.set(prod.id, {
          ctx,
          chosenDepartment: medDeptObj.name,
          chosenCategory: safeMedCat,
          confidence: "high",
          reason: `Regra medicamentosa determinística (0 tokens): ${safeMedCat}`,
          resolvedWithoutAi: true,
        });
        continue;
      }
    }

    // 0E. Proteção anti-rebaixamento no modo somente-grátis para CMED já em subcategoria específica
    if (
      deterministicMode &&
      anvisa.found &&
      !isGenericOrFallbackCategory(oldCategory) &&
      !isClearDepartmentMismatch &&
      shouldBlockGenericDowngrade({
        oldCategory,
        oldDepartment,
        newCategory: "Outros Medicamentos",
        mustBeMedication,
        isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
        isDermocosmetic: cmedMapping?.isDermocosmetic,
      })
    ) {
      preResolvedById.set(prod.id, {
        ctx,
        chosenDepartment: oldDepartment,
        chosenCategory: oldCategory,
        confidence: "high",
        reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" preservada`,
        resolvedWithoutAi: true,
      });
      continue;
    }
  }

  return preResolvedById;
}

function buildPendingOutcome(decision: PendingOutcomeDecision): {
  outcome: CategorizeItemOutcome;
  dbPatch: Record<string, any> | null;
} {
  const { ctx, chosenDepartment, chosenCategory, confidence, reason, resolvedWithoutAi } = decision;
  const { prod, oldCategory, oldDepartment, anvisa, mustBeMedication, cmedMapping } = ctx;

  const blockDowngrade = shouldBlockGenericDowngrade({
    oldCategory,
    oldDepartment,
    newCategory: chosenCategory,
    mustBeMedication,
    isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
    isDermocosmetic: cmedMapping?.isDermocosmetic,
  });

  const safeChosenCategory = blockDowngrade ? oldCategory : chosenCategory;
  const safeChosenDepartment = blockDowngrade ? oldDepartment : chosenDepartment;
  const safeReason = blockDowngrade
    ? `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" preservada`
    : reason;

  const dbPatch: Record<string, any> = {};
  const clientPatch: Record<string, any> = {};
  const updatedFields: string[] = [];

  if (!blockDowngrade && String(prod.category || "").trim() !== safeChosenCategory) {
    dbPatch.category = safeChosenCategory;
    clientPatch.category = safeChosenCategory;
    updatedFields.push("category");
  }

  if (anvisa.found) {
    const mappedDrugType = mapAnvisaTipoProdutoToDrugType(anvisa.drugType);
    const currentDrugNorm = normalizeTaxonomyText(prod.drugType || "");
    if (
      mappedDrugType &&
      (!currentDrugNorm ||
        currentDrugNorm === "livre" ||
        currentDrugNorm === "outros" ||
        NON_MED_DRUG_TYPES_NORM.has(currentDrugNorm)) &&
      prod.drugType !== mappedDrugType
    ) {
      dbPatch.drug_type = mappedDrugType;
      clientPatch.drugType = mappedDrugType;
      updatedFields.push("drugType");
    }

    const dcb = formatAnvisaSubstanceToDcb(anvisa.activePrinciple);
    if (dcb && !sanitizeTextHint(prod.activePrinciple, 120)) {
      dbPatch.active_principle = dcb;
      clientPatch.activePrinciple = dcb;
      updatedFields.push("activePrinciple");
    }
  }

  stripPrescriptionAndControlledFields(dbPatch);
  stripPrescriptionAndControlledFields(clientPatch);

  if (updatedFields.length === 0) {
    return {
      outcome: {
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "unchanged",
        oldDepartment,
        oldCategory,
        newDepartment: safeChosenDepartment,
        newCategory: safeChosenCategory,
        confidence,
        reason: safeReason,
        anvisaMatched: anvisa.found,
        resolvedWithoutAi,
        updatedFields: [],
        patch: {},
      },
      dbPatch: null,
    };
  }

  const categoryActuallyChanged = updatedFields.includes("category");
  return {
    outcome: {
      id: prod.id,
      name: prod.name,
      barcode: prod.barcode,
      status: categoryActuallyChanged ? "updated" : "unchanged",
      oldDepartment,
      oldCategory,
      newDepartment: safeChosenDepartment,
      newCategory: safeChosenCategory,
      confidence,
      reason: safeReason,
      anvisaMatched: anvisa.found,
      resolvedWithoutAi,
      updatedFields,
      patch: clientPatch,
    },
    dbPatch,
  };
}

/**
 * Escrita em lote no Supabase: agrupa atualizações idênticas via `IN (...)`
 * (ex.: dezenas/centenas de itens indo para a mesma categoria viram 1 único UPDATE).
 */
async function persistCategorizeOutcomesBatch(params: {
  prepared: Array<{ outcome: CategorizeItemOutcome; dbPatch: Record<string, any> | null }>;
  shouldPersist: boolean;
  tenantId: string;
}): Promise<CategorizeItemOutcome[]> {
  const { prepared, shouldPersist, tenantId } = params;
  const supabaseAdmin = getSupabaseAdmin();

  if (!shouldPersist || !supabaseAdmin || !tenantId) {
    return prepared.map((p) => p.outcome);
  }

  const groupedByPatch = new Map<
    string,
    { dbPatch: Record<string, any>; items: CategorizeItemOutcome[] }
  >();

  for (const entry of prepared) {
    if (!entry.dbPatch || Object.keys(entry.dbPatch).length === 0 || !entry.outcome.id) {
      continue;
    }
    const sortedKeys = Object.keys(entry.dbPatch).sort();
    const patchSig = JSON.stringify(sortedKeys.map((k) => [k, entry.dbPatch![k]]));
    let grp = groupedByPatch.get(patchSig);
    if (!grp) {
      grp = { dbPatch: entry.dbPatch, items: [] };
      groupedByPatch.set(patchSig, grp);
    }
    grp.items.push(entry.outcome);
  }

  const updateTasks: Array<() => Promise<void>> = [];
  const ID_CHUNK_SIZE = 200;

  for (const grp of groupedByPatch.values()) {
    for (let i = 0; i < grp.items.length; i += ID_CHUNK_SIZE) {
      const slice = grp.items.slice(i, i + ID_CHUNK_SIZE);
      const ids = slice.map((o) => o.id);
      updateTasks.push(async () => {
        const { error } = await supabaseAdmin
          .from("products")
          .update(grp.dbPatch)
          .eq("tenant_id", tenantId)
          .in("id", ids);

        if (error) {
          for (const out of slice) {
            out.status = "error";
            out.newDepartment = out.oldDepartment;
            out.newCategory = out.oldCategory;
            out.updatedFields = [];
            out.patch = {};
            out.error = error.message || "Falha ao salvar categoria em lote no Supabase.";
          }
        }
      });
    }
  }

  const WRITE_CONCURRENCY = 8;
  for (let i = 0; i < updateTasks.length; i += WRITE_CONCURRENCY) {
    await Promise.all(updateTasks.slice(i, i + WRITE_CONCURRENCY).map((fn) => fn()));
  }

  return prepared.map((p) => p.outcome);
}

/**
 * Passada 0 em Massa (até 500 itens, 0 Tokens):
 * Executa CMED em lote + Cache Global por EAN em lote + Regras determinísticas de alta precisão,
 * persiste os resolvidos em lote e devolve os `pendingIds` restantes para a OpenAI.
 */
export async function categorizePass0Batch(
  products: ProductCategorizeInput[],
  options: CategorizeBatchOptions & { onlyDeterministic?: boolean }
): Promise<{
  outcomes: CategorizeItemOutcome[];
  pendingIds: string[];
  resolvedWithoutAi: number;
  metrics: CategorizePerfMetrics;
}> {
  const totalStart = Date.now();
  if (!Array.isArray(products) || products.length === 0) {
    return {
      outcomes: [],
      pendingIds: [],
      resolvedWithoutAi: 0,
      metrics: {
        dbReadMs: 0,
        pass0Ms: 0,
        openaiMs: 0,
        dbWriteMs: 0,
        totalMs: 0,
        batchSize: 0,
        uniquePrompts: 0,
        resolvedZeroTokens: 0,
      },
    };
  }

  if (products.length > MAX_PASS0_BATCH_SIZE) {
    throw createProductAiError(
      `Envie no máximo ${MAX_PASS0_BATCH_SIZE} produtos por bloco na Passada 0.`,
      400
    );
  }

  const tenantId = sanitizeTextHint(options?.tenantId, 120);
  if (!tenantId) {
    throw createProductAiError("O 'tenantId' da loja é obrigatório.", 400);
  }

  const shouldPersist = options?.persist !== false;
  const onlyDeterministic = Boolean(options?.onlyDeterministic);
  const reorgMode: CategorizeReorgMode = options?.reorgMode === "full" ? "full" : "safe";

  const dbReadStart = Date.now();
  const [{ tree: effectiveTree, configs: effectiveConfigs }, eanLookupMap] = await Promise.all([
    resolveEffectiveDepartmentsFast(tenantId, options.departments, products),
    lookupCmedAndGlobalEanBatch(
      products.map((p) => p.barcode || "").filter(Boolean),
      tenantId
    ),
  ]);
  const dbReadMs = Date.now() - dbReadStart;

  const pass0Start = Date.now();
  const contexts = buildPreparedContexts(products, eanLookupMap, effectiveTree, effectiveConfigs);
  const preResolvedById = resolvePass0ForContexts({
    contexts,
    effectiveTree,
    effectiveConfigs,
    deterministicMode: onlyDeterministic,
    reorgMode,
  });
  const pass0Ms = Date.now() - pass0Start;

  const preparedWrites: Array<{
    outcome: CategorizeItemOutcome;
    dbPatch: Record<string, any> | null;
  }> = [];
  const pendingIds: string[] = [];

  for (const ctx of contexts) {
    const decision = preResolvedById.get(ctx.prod.id);
    if (decision) {
      preparedWrites.push(buildPendingOutcome(decision));
    } else if (onlyDeterministic) {
      preparedWrites.push({
        outcome: {
          id: ctx.prod.id,
          name: ctx.prod.name,
          barcode: ctx.prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment: ctx.oldDepartment,
          oldCategory: ctx.oldCategory,
          newDepartment: ctx.oldDepartment,
          newCategory: ctx.oldCategory,
          confidence: "low",
          reason:
            "Modo 0 Tokens: sem correspondência inequívoca na CMED/Cache EAN/Regras; mantido para revisão manual ou OpenAI.",
          anvisaMatched: ctx.anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
    } else {
      pendingIds.push(ctx.prod.id);
    }
  }

  const dbWriteStart = Date.now();
  const outcomes = await persistCategorizeOutcomesBatch({
    prepared: preparedWrites,
    shouldPersist,
    tenantId,
  });
  const dbWriteMs = Date.now() - dbWriteStart;
  const resolvedZeroTokens = outcomes.filter((o) => o.resolvedWithoutAi).length;
  const totalMs = Date.now() - totalStart;

  console.info(
    `[CAT_ORG_PERF] stage=pass0 tenant=${tenantId} batchSize=${products.length} resolvedZeroTokens=${resolvedZeroTokens} pendingForOpenAi=${pendingIds.length} dbReadMs=${dbReadMs} pass0Ms=${pass0Ms} openaiMs=0 dbWriteMs=${dbWriteMs} totalMs=${totalMs}`
  );

  return {
    outcomes,
    pendingIds,
    resolvedWithoutAi: resolvedZeroTokens,
    metrics: {
      dbReadMs,
      pass0Ms,
      openaiMs: 0,
      dbWriteMs,
      totalMs,
      batchSize: products.length,
      uniquePrompts: 0,
      resolvedZeroTokens,
    },
  };
}

interface IndexedTreeCategory {
  index: number;
  department: string;
  category: string;
}

function buildIndexedStoreCategoryList(effectiveTree: EffectiveDeptTree[]): IndexedTreeCategory[] {
  const list: IndexedTreeCategory[] = [];
  const sortedDepts = [...effectiveTree].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  for (const dept of sortedDepts) {
    const sortedCats = [...dept.categories].sort((a, b) => a.localeCompare(b, "pt-BR"));
    for (const cat of sortedCats) {
      list.push({
        index: list.length,
        department: dept.name,
        category: cat,
      });
    }
  }
  return list;
}

function normalizeIntraBatchDedupKey(ctx: PreparedCategorizeContext): string {
  const nameKey = normalizeCompareText(ctx.prod.name);
  const lockFlag = ctx.mustBeMedication ? "M" : ctx.forbiddenInMedication ? "N" : "S";
  const cmedKey = ctx.anvisa.found
    ? normalizeCompareText(ctx.anvisa.therapeuticClass || ctx.atcHint?.suggestedSubcategory || "")
    : "";
  return `${nameKey || ctx.prod.id}::${lockFlag}::${cmedKey}`;
}

async function invokeOpenAiCategorizerPrompt(params: {
  runtime: OpenAiCategorizerRuntime;
  systemPrompt: string;
  userPrompt: string;
  uniqueItemCount: number;
}): Promise<{
  items: Array<{ i: number; c: number; conf: number }>;
  modelUsed: string;
}> {
  const { runtime, systemPrompt, userPrompt, uniqueItemCount } = params;

  const callModel = async (targetRuntime: OpenAiCategorizerRuntime) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OPENAI_CATEGORIZER_TIMEOUT_MS);

    try {
      const scaledTokens = Math.min(4096, Math.max(700, uniqueItemCount * 42));
      const bodyPayload: Record<string, any> = {
        model: targetRuntime.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        response_format: { type: "json_object" },
      };

      if (targetRuntime.usesMaxCompletionTokens) {
        bodyPayload.max_completion_tokens = scaledTokens;
        if (targetRuntime.reasoningEffort) {
          bodyPayload.reasoning_effort = targetRuntime.reasoningEffort;
        }
      } else {
        bodyPayload.max_tokens = scaledTokens;
        bodyPayload.temperature = 0;
      }

      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${targetRuntime.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify(bodyPayload),
      });

      const rawText = await resp.text();
      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch (_) {}

      if (!resp.ok) {
        const err = new Error(
          payload?.error?.message || rawText || `HTTP ${resp.status} da OpenAI`
        ) as any;
        err.status = resp.status;
        err.statusCode = resp.status;
        err.error = payload?.error;
        err.headers = resp.headers;
        throw err;
      }

      const content = String(payload?.choices?.[0]?.message?.content || "").trim();
      if (!content) {
        const emptyErr = new Error(`OpenAI (${targetRuntime.model}) retornou resposta vazia.`) as any;
        emptyErr.statusCode = 422;
        throw emptyErr;
      }

      const cleaned = cleanAiJsonResponse(content);
      let parsed: any = null;
      try {
        parsed = JSON.parse(cleaned);
      } catch (_) {
        const parseErr = new Error(
          `OpenAI (${targetRuntime.model}) retornou JSON inválido no lote.`
        ) as any;
        parseErr.statusCode = 422;
        throw parseErr;
      }

      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.items)
        ? parsed.items
        : Array.isArray(parsed?.results)
        ? parsed.results
        : null;

      if (!Array.isArray(rawList) || rawList.length === 0) {
        const structErr = new Error(
          `OpenAI (${targetRuntime.model}) não retornou array 'items' válido.`
        ) as any;
        structErr.statusCode = 422;
        throw structErr;
      }

      const items = rawList
        .map((entry: any) => ({
          i: Number(entry?.i ?? entry?.index),
          c: Number(entry?.c ?? entry?.cat ?? entry?.categoryIndex),
          conf: Number(entry?.conf ?? entry?.confidence ?? 0.9),
        }))
        .filter((entry) => Number.isInteger(entry.i) && entry.i >= 0 && Number.isInteger(entry.c));

      if (items.length === 0) {
        const emptyParsedErr = new Error(
          `OpenAI (${targetRuntime.model}) não retornou índices válidos.`
        ) as any;
        emptyParsedErr.statusCode = 422;
        throw emptyParsedErr;
      }

      return { items, modelUsed: targetRuntime.model };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await callModel(runtime);
  } catch (err: any) {
    const details = extractAiErrorDetails(err);
    if (
      details.kind === "model_unavailable" &&
      runtime.model !== FALLBACK_OPENAI_CATEGORIZER_MODEL
    ) {
      unavailableOpenAiModels.add(runtime.model.toLowerCase());
      const fallbackRuntime = buildOpenAiModelSpecs(
        runtime.apiKey,
        FALLBACK_OPENAI_CATEGORIZER_MODEL
      );
      return await callModel(fallbackRuntime);
    }
    if (details.kind === "rpm_limit" || details.kind === "quota_exhausted") {
      throw createAiCascadeError(details.message, 429, {
        providerDiagnostics: [`OpenAI (${runtime.model}): ${details.sanitizedDetail}`],
        isQuotaExhausted: details.kind === "quota_exhausted",
        isRpmLimit: details.kind === "rpm_limit",
        recommendedDelayMs: details.retryAfterMs || 4000,
      });
    }
    if (details.kind === "auth_error") {
      throw createAiCascadeError(
        "Chave da OpenAI inválida ou sem permissão.",
        details.statusCode,
        { providerDiagnostics: [`OpenAI (${runtime.model}): ${details.sanitizedDetail}`] }
      );
    }
    const statusOut = Number(err?.statusCode) || details.statusCode || 502;
    throw createAiCascadeError(details.message || "Falha na OpenAI ao categorizar lote.", statusOut, {
      providerDiagnostics: [`OpenAI (${runtime.model}): ${details.sanitizedDetail}`],
      recommendedDelayMs: details.retryAfterMs || 3000,
    });
  }
}

export async function categorizeProductsBatchWithAi(
  products: ProductCategorizeInput[],
  options: CategorizeBatchOptions
): Promise<{
  outcomes: CategorizeItemOutcome[];
  resolvedWithoutAi: number;
  providerUsed: string;
  providerModel?: string;
  recommendedDelayMs: number;
  aiFallbackNotice?: string;
  providerDiagnostics?: string[];
  metrics?: CategorizePerfMetrics;
}> {
  const totalStart = Date.now();
  if (!Array.isArray(products) || products.length === 0) {
    return {
      outcomes: [],
      resolvedWithoutAi: 0,
      providerUsed: "none",
      providerModel: undefined,
      recommendedDelayMs: 0,
    };
  }
  if (products.length > MAX_CATEGORIZE_BATCH_SIZE) {
    throw createProductAiError(
      `Envie no máximo ${MAX_CATEGORIZE_BATCH_SIZE} produtos por lote de categorização.`,
      400
    );
  }

  const tenantId = sanitizeTextHint(options?.tenantId, 120);
  if (!tenantId) {
    throw createProductAiError("O 'tenantId' da loja é obrigatório para organizar categorias.", 400);
  }

  const shouldPersist = options?.persist !== false;
  const rawEnginePref = String(options.aiEnginePreference || "openai").toLowerCase().trim();
  const isDeterministicOnly = rawEnginePref === "deterministic";
  const reorgMode: CategorizeReorgMode = options?.reorgMode === "full" ? "full" : "safe";

  const dbReadStart = Date.now();
  const [{ tree: effectiveTree, configs: effectiveConfigs }, eanLookupMap, openAiRuntime] =
    await Promise.all([
      resolveEffectiveDepartmentsFast(tenantId, options.departments, products),
      lookupCmedAndGlobalEanBatch(
        products.map((p) => p.barcode || "").filter(Boolean),
        tenantId
      ),
      resolveOpenAiCategorizerRuntime(tenantId),
    ]);
  const dbReadMs = Date.now() - dbReadStart;

  const medDeptObj = effectiveTree.find((d) => isMedicationDepartmentName(d.name));

  // Camada 0 (0 Tokens): CMED + Cache Global EAN + Regras determinísticas de alta precisão
  const pass0Start = Date.now();
  const contexts = buildPreparedContexts(products, eanLookupMap, effectiveTree, effectiveConfigs);
  const preResolvedById = resolvePass0ForContexts({
    contexts,
    effectiveTree,
    effectiveConfigs,
    deterministicMode: isDeterministicOnly,
    reorgMode,
  });
  const pass0Ms = Date.now() - pass0Start;

  const pendingForAi = contexts.filter((ctx) => !preResolvedById.has(ctx.prod.id));
  const aiById = new Map<string, { department: string; category: string; conf: number }>();

  let providerUsed = "deterministic";
  let providerModel: string | undefined;
  let recommendedDelayMs = 0;
  let aiCascadeFailed = false;
  let aiFallbackNotice: string | undefined;
  let providerDiagnostics: string[] = [];
  let openaiMs = 0;
  let uniquePromptsCount = 0;

  if (pendingForAi.length > 0 && !isDeterministicOnly) {
    if (!openAiRuntime.apiKey) {
      throw createAiCascadeError(
        "OPENAI_API_KEY não configurada no servidor ou na loja.",
        503,
        { providerDiagnostics: ["OpenAI: OPENAI_API_KEY ausente."] }
      );
    }

    // Deduplicação intra-lote por nome normalizado (ex: dois SUFLAIR 50G viram 1 entrada no prompt)
    const uniqueGroups: Array<{
      key: string;
      representative: PreparedCategorizeContext;
      members: PreparedCategorizeContext[];
    }> = [];
    const groupByKey = new Map<string, number>();

    for (const ctx of pendingForAi) {
      const dedupKey = normalizeIntraBatchDedupKey(ctx);
      const existingIdx = groupByKey.get(dedupKey);
      if (existingIdx !== undefined) {
        uniqueGroups[existingIdx].members.push(ctx);
      } else {
        groupByKey.set(dedupKey, uniqueGroups.length);
        uniqueGroups.push({ key: dedupKey, representative: ctx, members: [ctx] });
      }
    }

    uniquePromptsCount = uniqueGroups.length;

    const indexedCategories = buildIndexedStoreCategoryList(effectiveTree);
    const categoryByIndex = new Map<number, IndexedTreeCategory>();
    const treeLines = indexedCategories.map((entry) => {
      categoryByIndex.set(entry.index, entry);
      return `${entry.index}:${entry.department}>${entry.category}`;
    });

    // Mensagem SYSTEM 100% estática entre lotes consecutivos da mesma loja -> ativa OpenAI Prompt Caching!
    const staticSystemPrompt = [
      "Auditor Farmacêutico FarmaFlow. Classifique cada produto usando EXCLUSIVAMENTE os índices `c` da ÁRVORE DA LOJA abaixo.",
      "REGRAS ANTI-MISTURA OBRIGATÓRIAS:",
      "1) lock=\"MED\" ou dica cmed: É MEDICAMENTO oficial. `c` DEVE apontar para departamento Medicamentos (nunca Perfumaria/Higiene/Conveniência).",
      "2) lock=\"NO_MED\" ou perfumaria/higiene/cosmético/fralda/alimento/snack: NUNCA usar Medicamentos nem \"Outros Medicamentos\".",
      "3) Se o nome for ambíguo ou sem certeza da subcategoria exata, retorne `conf` < 0.70 (ex: 0.40) para revisão manual em vez de chutar categoria genérica.",
      "4) Responda APENAS JSON compacto no formato exato: {\"items\":[{\"i\":0,\"c\":3,\"conf\":0.95}]}",
      "ÁRVORE DA LOJA:",
      treeLines.join("\n"),
    ].join("\n");

    const compactUserItems = uniqueGroups.map((grp, idx) => {
      const ctx = grp.representative;
      const obj: Record<string, any> = {
        i: idx,
        n: sanitizeTextHint(ctx.prod.name, 110),
      };
      if (ctx.prod.manufacturer) {
        obj.m = sanitizeTextHint(ctx.prod.manufacturer, 40);
      }
      if (ctx.mustBeMedication) obj.lock = "MED";
      else if (ctx.forbiddenInMedication) obj.lock = "NO_MED";
      if (ctx.anvisa.found) {
        obj.cmed = sanitizeTextHint(
          `${ctx.anvisa.activePrinciple || ""}|${ctx.anvisa.therapeuticClass || ""}|${ctx.atcHint?.suggestedSubcategory || ""}`,
          120
        );
      }
      return obj;
    });

    const userPrompt = `Classifique os ${compactUserItems.length} itens:\n${JSON.stringify(
      compactUserItems
    )}`;

    const openaiStart = Date.now();
    try {
      const aiRes = await invokeOpenAiCategorizerPrompt({
        runtime: openAiRuntime,
        systemPrompt: staticSystemPrompt,
        userPrompt,
        uniqueItemCount: compactUserItems.length,
      });
      openaiMs = Date.now() - openaiStart;

      providerUsed = "openai";
      providerModel = aiRes.modelUsed;
      recommendedDelayMs = 0;
      providerDiagnostics = [`OpenAI (${aiRes.modelUsed}): OK (${uniquePromptsCount} únicos de ${pendingForAi.length}).`];

      for (const item of aiRes.items) {
        const grp = uniqueGroups[item.i];
        const catEntry = categoryByIndex.get(item.c);
        if (!grp || !catEntry) continue;
        const confNum = Number.isFinite(item.conf) ? item.conf : 0.9;
        for (const member of grp.members) {
          if (!aiById.has(member.prod.id)) {
            aiById.set(member.prod.id, {
              department: catEntry.department,
              category: catEntry.category,
              conf: confNum,
            });
          }
        }
      }
    } catch (openAiErr: any) {
      openaiMs = Date.now() - openaiStart;
      // Erros de Rate Limit (429), Autenticação (401/403), Timeout/Parse (422/408/502) são propagados
      // para o cliente aplicar retry com backoff / split 42->15 sem mascarar erro ou usar Gemini.
      throw openAiErr;
    }
  }

  const preparedWrites: Array<{
    outcome: CategorizeItemOutcome;
    dbPatch: Record<string, any> | null;
  }> = [];

  for (const ctx of contexts) {
    const {
      prod,
      anvisa,
      oldCategory,
      oldDepartment,
      mustBeMedication,
      forbiddenInMedication,
      cmedMapping,
    } = ctx;

    const preResolved = preResolvedById.get(prod.id);
    if (preResolved) {
      preparedWrites.push(buildPendingOutcome(preResolved));
      continue;
    }

    if (isDeterministicOnly) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason:
            "Modo 0 Tokens: sem subcategoria específica conclusiva via CMED/Cache/regras; mantido para revisão manual.",
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    const aiItem = aiById.get(String(prod.id).trim());
    if (!aiItem) {
      if (anvisa.found) {
        const medFallback = buildMedicationDepartmentFallback(
          effectiveTree,
          effectiveConfigs,
          anvisa,
          prod
        );
        if (medFallback && medFallback.isSpecificMatch) {
          preparedWrites.push(
            buildPendingOutcome({
              ctx,
              chosenDepartment: medFallback.department,
              chosenCategory: medFallback.category,
              confidence: "high",
              reason: `CMED oficial (${anvisa.therapeuticClass || anvisa.activePrinciple || "EAN validado"} • 0 tokens)`,
              resolvedWithoutAi: true,
            })
          );
          continue;
        }
        if (
          !isGenericOrFallbackCategory(oldCategory) &&
          shouldBlockGenericDowngrade({
            oldCategory,
            oldDepartment,
            newCategory: "Outros Medicamentos",
            mustBeMedication,
            isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
            isDermocosmetic: cmedMapping?.isDermocosmetic,
          })
        ) {
          preparedWrites.push(
            buildPendingOutcome({
              ctx,
              chosenDepartment: oldDepartment,
              chosenCategory: oldCategory,
              confidence: "high",
              reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" mantida`,
              resolvedWithoutAi: true,
            })
          );
          continue;
        }
      }

      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason: "Sem subcategoria específica segura — mantido para revisão manual.",
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    let confidence: AiConfidenceLevel =
      aiItem.conf >= 0.85 ? "high" : aiItem.conf >= 0.7 ? "medium" : "low";
    let reason = `OpenAI (${providerModel || openAiRuntime.model}): ${aiItem.category}`;

    let targetDept = effectiveTree.find(
      (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(aiItem.department)
    );
    let targetCat = targetDept
      ? findMatchingCategoryInList([aiItem.category], targetDept.categories)
      : "";

    // Camada 2A: Trava de Medicamento
    if (mustBeMedication && (!targetDept || !isMedicationDepartmentName(targetDept.name))) {
      if (anvisa.found) {
        const medFallback = buildMedicationDepartmentFallback(
          effectiveTree,
          effectiveConfigs,
          anvisa,
          prod
        );
        if (medFallback && medFallback.isSpecificMatch) {
          targetDept = effectiveTree.find((d) => d.name === medFallback.department);
          targetCat = medFallback.category;
          confidence = "high";
          reason = `Trava CMED/ANVISA aplicada (${anvisa.therapeuticClass || anvisa.activePrinciple || "Medicamento"})`;
        } else if (
          !isGenericOrFallbackCategory(oldCategory) &&
          isMedicationDepartmentName(oldDepartment)
        ) {
          targetDept = medDeptObj;
          targetCat = oldCategory;
          confidence = "high";
          reason = `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" mantida`;
        } else {
          confidence = "low";
        }
      } else {
        const detMed = classifyProductCategory(
          prod.name,
          prod.manufacturer || "",
          "",
          prod.activePrinciple || "",
          prod.description || "",
          prod.drugType || ""
        );
        if (
          isMedicationDepartmentName(detMed.department) &&
          medDeptObj &&
          !isGenericOrFallbackCategory(detMed.subcategory)
        ) {
          targetDept = medDeptObj;
          targetCat =
            findMatchingCategoryInList([detMed.subcategory], medDeptObj.categories) || "";
          reason = `Trava medicamentosa aplicada (${targetCat})`;
        } else {
          confidence = "low";
          reason = "Trava anti-mistura: medicamento não pode ser movido para Perfumaria/Higiene.";
        }
      }
    }

    // Camada 2B: Bloqueia Não-Medicamento em Medicamentos / Outros Medicamentos
    if (
      !mustBeMedication &&
      ((targetDept && isMedicationDepartmentName(targetDept.name)) ||
        normalizeTaxonomyText(targetCat) === "outros medicamentos")
    ) {
      if (forbiddenInMedication || !anvisa.found) {
        const nonMedFallback = buildNonMedicationFallback(
          effectiveTree,
          effectiveConfigs,
          prod
        );
        if (nonMedFallback) {
          targetDept = effectiveTree.find((d) => d.name === nonMedFallback.department);
          targetCat = nonMedFallback.category;
          reason = `Trava anti-mistura: direcionado fora de Medicamentos (${nonMedFallback.category})`;
        } else {
          confidence = "low";
          reason =
            "Bloqueado em Medicamentos/Outros Medicamentos: item sem EAN CMED nem evidência medicamentosa.";
        }
      }
    }

    if (mustBeMedication && targetDept && isPerfumeryOrHygieneDepartmentName(targetDept.name)) {
      confidence = "low";
      reason = "Bloqueado: medicamento não pode ser classificado em Perfumaria/Higiene.";
    }

    if (confidence === "low" || !targetDept || !targetCat) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason:
            confidence === "low"
              ? "Confiança insuficiente ou trava anti-mistura — mantido para revisão manual."
              : reason,
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    const unambiguousCategory = findUnambiguousSubcategoryInDepartment(
      targetDept,
      targetCat,
      effectiveConfigs,
      mustBeMedication || isMedicationDepartmentName(targetDept.name)
    );

    if (!unambiguousCategory) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason: `Subcategoria "${targetCat}" ambígua em relação à árvore da loja; revisão manual recomendada.`,
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    const finalDepartment =
      targetDept.name || getDepartmentForCategory(unambiguousCategory, effectiveConfigs);

    if (mustBeMedication && !isMedicationDepartmentName(finalDepartment)) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason: "Bloqueado pela trava de departamento medicamentoso.",
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    if (forbiddenInMedication && isMedicationDepartmentName(finalDepartment)) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason: "Bloqueado pela trava anti-mistura de Perfumaria/Higiene em Medicamentos.",
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    if (
      shouldBlockGenericDowngrade({
        oldCategory,
        oldDepartment,
        newCategory: unambiguousCategory,
        mustBeMedication,
        isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
        isDermocosmetic: cmedMapping?.isDermocosmetic,
      })
    ) {
      preparedWrites.push(
        buildPendingOutcome({
          ctx,
          chosenDepartment: oldDepartment,
          chosenCategory: oldCategory,
          confidence: "high",
          reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" preservada`,
          resolvedWithoutAi: false,
        })
      );
      continue;
    }

    const isRescuingMedFromWrongDept =
      mustBeMedication &&
      (INCOMPATIBLE_NON_MED_SUBCATEGORIES_NORM.has(normalizeTaxonomyText(oldCategory)) ||
        (isIncompatibleNonHealthDepartmentName(oldDepartment) &&
          !isMedicationDepartmentName(oldDepartment) &&
          !isWellnessOrVitaminDepartmentName(oldDepartment)));

    if (
      isGenericOrAmbiguousCategoryName(unambiguousCategory) &&
      !isRescuingMedFromWrongDept &&
      normalizeTaxonomyText(oldCategory) !== normalizeTaxonomyText(unambiguousCategory)
    ) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason:
            "Sem subcategoria específica segura — mantido para revisão manual em vez de mover para Outros Medicamentos.",
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    // Bloqueio adicional anti-vitamina para resposta da IA quando há código CMED fora de A11*/A12*
    if (
      cmedMapping?.hasNonVitaminTherapeuticCmedCode &&
      (isWellnessOrVitaminDepartmentName(finalDepartment) ||
        normalizeTaxonomyText(unambiguousCategory).includes("vitamina") ||
        normalizeTaxonomyText(unambiguousCategory).includes("suplemento"))
    ) {
      preparedWrites.push({
        outcome: {
          id: prod.id,
          name: prod.name,
          barcode: prod.barcode,
          status: "skipped_low_confidence",
          oldDepartment,
          oldCategory,
          newDepartment: oldDepartment,
          newCategory: oldCategory,
          confidence: "low",
          reason: `Bloqueado: código CMED ${cmedMapping.atcCode || ""} fora de A11*/A12* não pode ir para Vitaminas e Suplementos.`,
          anvisaMatched: anvisa.found,
          resolvedWithoutAi: false,
          updatedFields: [],
          patch: {},
        },
        dbPatch: null,
      });
      continue;
    }

    // Modo Seguro ("Somente erros claros e sem categoria"): preserva categoria válida do mesmo departamento sem contradição clara
    if (
      shouldKeepInSafeMode({
        ctx,
        proposedDepartment: finalDepartment,
        proposedCategory: unambiguousCategory,
        reorgMode,
      })
    ) {
      preparedWrites.push(
        buildPendingOutcome({
          ctx,
          chosenDepartment: oldDepartment,
          chosenCategory: oldCategory,
          confidence: "high",
          reason: `Já correto (mantido — modo seguro: "${oldCategory}" válida sem erro claro)`,
          resolvedWithoutAi: false,
        })
      );
      continue;
    }

    preparedWrites.push(
      buildPendingOutcome({
        ctx,
        chosenDepartment: finalDepartment,
        chosenCategory: unambiguousCategory,
        confidence,
        reason,
        resolvedWithoutAi: false,
      })
    );
  }

  const dbWriteStart = Date.now();
  const outcomes = await persistCategorizeOutcomesBatch({
    prepared: preparedWrites,
    shouldPersist,
    tenantId,
  });
  const dbWriteMs = Date.now() - dbWriteStart;

  const resolvedWithoutAi = aiCascadeFailed
    ? outcomes.length
    : outcomes.filter((o) => o.resolvedWithoutAi).length;
  const totalMs = Date.now() - totalStart;

  const metrics: CategorizePerfMetrics = {
    dbReadMs,
    pass0Ms,
    openaiMs,
    dbWriteMs,
    totalMs,
    batchSize: products.length,
    uniquePrompts: uniquePromptsCount,
    resolvedZeroTokens: resolvedWithoutAi,
    model: providerModel || openAiRuntime.model,
  };

  console.info(
    `[CAT_ORG_PERF] stage=batch tenant=${tenantId} model=${metrics.model} batchSize=${metrics.batchSize} uniquePrompts=${metrics.uniquePrompts} resolvedZeroTokens=${metrics.resolvedZeroTokens} dbReadMs=${metrics.dbReadMs} pass0Ms=${metrics.pass0Ms} openaiMs=${metrics.openaiMs} dbWriteMs=${metrics.dbWriteMs} totalMs=${metrics.totalMs}`
  );

  return {
    outcomes,
    resolvedWithoutAi,
    providerUsed,
    providerModel: providerModel || (isDeterministicOnly ? undefined : openAiRuntime.model),
    recommendedDelayMs,
    ...(aiFallbackNotice ? { aiFallbackNotice, providerDiagnostics } : {}),
    metrics,
  };
}

/**
 * Etapa 2 — Aplicar Selecionados (após pré-visualização / dry-run com checkboxes):
 * Persiste no Supabase EXCLUSIVAMENTE os itens aprovados pelo gestor, agrupados por patch idêntico via IN (...),
 * preservando `requires_prescription` e campos controlados intactos.
 */
export async function applySelectedCategoriesBatch(params: {
  tenantId: string;
  items: Array<{
    id: string;
    category: string;
    drugType?: string;
    activePrinciple?: string;
  }>;
}): Promise<{
  appliedCount: number;
  failedIds: string[];
  appliedItems: Array<{
    id: string;
    category: string;
    drugType?: string;
    activePrinciple?: string;
  }>;
}> {
  const tenantId = sanitizeTextHint(params?.tenantId, 120);
  if (!tenantId) {
    throw createProductAiError("O 'tenantId' da loja é obrigatório para aplicar categorias.", 400);
  }
  const rawItems = Array.isArray(params?.items) ? params.items : [];
  if (rawItems.length === 0) {
    return { appliedCount: 0, failedIds: [], appliedItems: [] };
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    throw createProductAiError("Conexão administrativa com o banco indisponível.", 503);
  }

  const groupedByPatch = new Map<
    string,
    {
      dbPatch: Record<string, any>;
      entries: Array<{ id: string; category: string; drugType?: string; activePrinciple?: string }>;
    }
  >();

  for (const raw of rawItems.slice(0, 2000)) {
    const id = String(raw?.id || "").trim();
    const category = sanitizeTextHint(raw?.category, 100);
    if (!id || !category) continue;

    const dbPatch: Record<string, any> = { category };
    const cleanDrugType = sanitizeTextHint(raw?.drugType, 60);
    const cleanActivePrinciple = sanitizeTextHint(raw?.activePrinciple, 160);
    if (cleanDrugType) dbPatch.drug_type = cleanDrugType;
    if (cleanActivePrinciple) dbPatch.active_principle = cleanActivePrinciple;

    stripPrescriptionAndControlledFields(dbPatch);

    const sortedKeys = Object.keys(dbPatch).sort();
    const sig = JSON.stringify(sortedKeys.map((k) => [k, dbPatch[k]]));
    let grp = groupedByPatch.get(sig);
    if (!grp) {
      grp = { dbPatch, entries: [] };
      groupedByPatch.set(sig, grp);
    }
    grp.entries.push({
      id,
      category,
      ...(cleanDrugType ? { drugType: cleanDrugType } : {}),
      ...(cleanActivePrinciple ? { activePrinciple: cleanActivePrinciple } : {}),
    });
  }

  const appliedItems: Array<{
    id: string;
    category: string;
    drugType?: string;
    activePrinciple?: string;
  }> = [];
  const failedIds: string[] = [];

  const tasks: Array<() => Promise<void>> = [];
  const CHUNK_SIZE = 200;

  for (const grp of groupedByPatch.values()) {
    for (let i = 0; i < grp.entries.length; i += CHUNK_SIZE) {
      const slice = grp.entries.slice(i, i + CHUNK_SIZE);
      const ids = slice.map((e) => e.id);
      tasks.push(async () => {
        const { error } = await supabaseAdmin
          .from("products")
          .update(grp.dbPatch)
          .eq("tenant_id", tenantId)
          .in("id", ids);

        if (error) {
          for (const e of slice) failedIds.push(e.id);
        } else {
          for (const e of slice) appliedItems.push(e);
        }
      });
    }
  }

  const WRITE_CONCURRENCY = 8;
  for (let i = 0; i < tasks.length; i += WRITE_CONCURRENCY) {
    await Promise.all(tasks.slice(i, i + WRITE_CONCURRENCY).map((fn) => fn()));
  }

  return {
    appliedCount: appliedItems.length,
    failedIds,
    appliedItems,
  };
}



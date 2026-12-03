import { Type } from "@google/genai";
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
  doesAnvisaTarjaRequirePrescription,
  formatAnvisaSubstanceToDcb,
  getSupabaseAdmin,
  isMatchedProductNameValid,
  lookupEanReferenceBatch,
  mapAnvisaTipoProdutoToDrugType,
  normalizeCompareText,
  normalizeEanDigits,
  sanitizeTextHint,
} from "./productAiService.js";
import {
  AiEnginePreference,
  generateStructuredJsonWithCascade,
} from "./aiProviderService.js";

const MAX_CATEGORIZE_BATCH_SIZE = 30;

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

export interface CategorizeBatchOptions {
  tenantId: string;
  departments?: DepartmentConfig[];
  persist?: boolean;
  aiEnginePreference?: AiEnginePreference | string;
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
  updatedFields: string[];
  patch: Record<string, any>;
  error?: string;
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
  const { letter, groupNum, rawCode, canonicalCode, classNorm } = parsed;
  const atcCode = rawCode || canonicalCode;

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

  // 1. DIABETES (A10* — A10A, A10B, A10C, A10D, A10H, A10J Biguanidas: Metformina/Glifage, A10K, A10L, A10M, A10N, A10P, A10S, A10X)
  const isDiabetesCmed =
    (letter === "A" && groupNum === 10) ||
    /\b(?:DIABET|ANTIDIABET|HIPOGLICEM|BIGUANID|INSULIN|SULFONILURE|GLIPTIN|GLIFLOZIN)\b/i.test(
      classNorm
    ) ||
    /\b(?:METFORMINA|GLIFAGE|GLIBENCLAMIDA|DAONIL|GLICLAZIDA|DIAMICRON|AZUKON|GLIMEPIRIDA|AMARYL|INSULINA|LANTUS|HUMALOG|NOVORAPID|TRESIBA|JARDIANCE|FORXIGA|TRAYENTA|JANUVIA|GALVUS|VILDAGLIPTINA|SITAGLIPTINA|LINAGLIPTINA|ALOGLIPTINA|OZEMPIC|RYBELSUS|SAXENDA|VICTOZA|WEGOVY|MOUNJARO|SEMAGLUTIDA|LIRAGLUTIDA|TIRZEPATIDA|DAPAGLIFLOZINA|EMPAGLIFLOZINA|PIOGLITAZONA|ACARBOSA)\b/.test(
      nameAndActiveWords
    );

  if (isDiabetesCmed) {
    const match = pickAcrossDepts(
      ["Diabetes", "Antidiabéticos", "Glicemia e Diabetes", "Controle de Diabetes"],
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
      };
    }
  }

  // 2. VITAMINAS, MINERAIS E ANTIANÊMICOS (A11*, A12*, B3* / B03* — B3A, B3B, B3C, B3X ex: Ácido Fólico / Neo Fólico)
  const isVitaminMineralOrAntianemic =
    (letter === "A" && (groupNum === 11 || groupNum === 12)) ||
    (letter === "B" && groupNum === 3) ||
    /\b(?:VITAMIN|SUPLEMENTO MINERAL|POLIVITAMIN|MULTIVITAMIN|ANTIANEMIC|PREPARADOS COM FERRO|ACIDO FOLICO)\b/i.test(
      classNorm
    ) ||
    /\b(?:ACIDO FOLICO|NEO FOLICO|NEOFOLICO|FOLACIN|DTN FOL|SULFATO FERROSO|FERRO QUELATO|GLICINATO FERROSO|HIDROXIDO FERRICO|NORIPURUM|COMBIRON|NEUTROFER|COLECALCIFEROL|VITAMINA D|VITAMINA D3|VITAMINA C|VITAMINA B12|VITAMINA B|VITAMINA E|VITAMINA A|CIANOCOBALAMINA|MECOBALAMINA|TIAMINA|PIRIDOXINA|POLIVITAMINICO|MULTIVITAMINICO|LAVITAN|CENTRUM|PHARMATON|SUPRADYN|TARGIFOR|REDOXON|CEWIN|CEBION|CARBONATO DE CALCIO|CITRATO DE CALCIO|CALCITRAN|OS CAL|CLORETO DE MAGNESIO|BIOTINA)\b/.test(
      nameAndActiveWords
    );

  if (isVitaminMineralOrAntianemic) {
    const match = pickAcrossDepts(
      [
        "Vitaminas e Suplementos",
        "Vitaminas e Minerais",
        "Vitaminas",
        "Suplementos",
        "Imunidade",
        "Antianêmicos",
      ],
      wellnessFirstDepts
    );
    if (match) {
      return {
        department: match.department,
        category: match.category,
        atcCode,
        canonicalAtcCode: canonicalCode,
        isSpecificMatch: true,
        isVitaminOrSupplement: true,
        isDermocosmetic: false,
      };
    }
  }

  // 3. PRESSÃO ALTA / CARDIOVASCULAR / COLESTEROL (C1*–C11* / C01*–C11*)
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
      : [
          "Pressão e Coração",
          "Pressão Alta",
          "Hipertensão",
          "Cardiologia",
          "Coração e Pressão",
          "Cardiovascular",
          "Circulação",
          "Colesterol",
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
      };
    }
  }

  // 4. DOR, FEBRE, ANTI-INFLAMATÓRIOS E RELAXANTES MUSCULARES (N2*/N02*, M1*/M01*, M2*/M02*, M3*/M03*, M4*/M04*)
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
      : [
          "Dor e Febre",
          "Analgésicos",
          "Analgésicos e Antitérmicos",
          "Anti-inflamatórios",
          "Relaxantes Musculares",
          "Dores Musculares",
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
      };
    }
  }

  // 5. GRIPE, RESFRIADO, TOSSE, ALERGIAS E RESPIRATÓRIO (R1*–R7* / R01*–R07*)
  const isAllergyCmed =
    (letter === "R" && groupNum === 6) ||
    /\b(?:ANTI HISTAMIN|ANTIHISTAMIN|ANTIALERG)\b/i.test(classNorm);

  if (isAllergyCmed) {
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
      };
    }
  }

  const isAsthmaOrRespiratoryCmed =
    (letter === "R" && groupNum === 3) ||
    /\b(?:ASMA|BRONCODILAT|ANTIASMAT)\b/i.test(classNorm);

  if (isAsthmaOrRespiratoryCmed) {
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
      };
    }
  }

  const isFluColdCoughCmed =
    (letter === "R" &&
      (groupNum === 1 || groupNum === 2 || groupNum === 4 || groupNum === 5 || groupNum === 7)) ||
    /\b(?:GRIPE|RESFRIADO|ANTIGRIPAL|TOSSE|EXPECTORANT|MUCOLITIC|ANTITUSSIG|DESCONGESTIONANT|NASAL)\b/i.test(
      classNorm
    );

  if (isFluColdCoughCmed) {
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
      };
    }
  }

  // 6. ESTÔMAGO E DIGESTÃO (A2*–A7*, A9* / A02*–A07*, A09*)
  const isDigestiveCmed =
    (letter === "A" && ((groupNum >= 2 && groupNum <= 7) || groupNum === 9)) ||
    /\b(?:ANTIULCER|ANTIACID|ANTIESPASMOD|ANTIEMETIC|ANTINAUSEA|LAXANT|ANTIDIARREIC|DIGESTIV|HEPATOPROTETOR|ANTIFLATULENT|GASTRO|COLAGOG|COLERETIC)\b/i.test(
      classNorm
    );

  if (isDigestiveCmed) {
    const match = pickAcrossDepts(
      [
        "Saúde Digestiva",
        "Estômago e Digestão",
        "Estômago e Digestivo",
        "Estômago",
        "Digestão",
        "Digestivo",
        "Azia",
        "Intestino",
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
      };
    }
  }

  // 7. ANTIBIÓTICOS, ANTIFÚNGICOS E ANTIPARASITÁRIOS (J1*–J5* / J01*–J05*, P1*–P3* / P01*–P03*)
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
      };
    }
  }

  // 8. SAÚDE MENTAL / SISTEMA NERVOSO (N3*–N7* / N03*–N07*)
  const isCnsMentalHealthCmed =
    (letter === "N" && groupNum >= 3 && groupNum <= 7) ||
    /\b(?:ANTIEPILEPTIC|ANTICONVULSIV|ANTIPARKINSON|PSICOLEPTIC|ANSIOLITIC|HIPNOTIC|SEDATIV|ANTIPSICOTIC|ANTIDEPRESSIV|PSICOANALEPTIC|SISTEMA NERVOSO)\b/i.test(
      classNorm
    );

  if (isCnsMentalHealthCmed) {
    const match = pickAcrossDepts(
      [
        "Sistema Nervoso",
        "Saúde Mental",
        "Controlados",
        "Neurologia",
        "Calmantes e Sono",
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
      };
    }
  }

  // 9. SAÚDE FEMININA / CONTRACEPTIVOS (G1*–G3* / G01*–G03*) E UROLOGIA / SAÚDE DO HOMEM (G4* / G04*)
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
      };
    }
  }

  // 10. OLHOS E OUVIDOS (S1*–S3* / S01*–S03*)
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
      };
    }
  }

  // 11. PELE E DERMATOLÓGICOS (D1*–D11* / D01*–D11*)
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
        };
      }
    }
  }

  // 12. CORTICOSTEROIDES SISTÊMICOS (H2* / H02*) -> Alergias / Anti-inflamatórios
  if (letter === "H" && groupNum === 2) {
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
      };
    }
  }

  // 13. Fallback Inteligente por Princípio Ativo / Nome (Regras Determinísticas FarmaFlow)
  const det = classifyProductCategory(
    productName,
    "",
    "",
    activePrinciple || "",
    "",
    isVitaminMineralOrAntianemic ? "Suplemento" : "Referência"
  );
  if (det.subcategory && !isGenericOrFallbackCategory(det.subcategory)) {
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
        isVitaminOrSupplement: isWellnessOrVitaminDepartmentName(match.department),
        isDermocosmetic: false,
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
    isVitaminOrSupplement: isVitaminMineralOrAntianemic,
    isDermocosmetic: false,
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
}> {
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
      `Envie no máximo ${MAX_CATEGORIZE_BATCH_SIZE} produtos por mini-lote de categorização.`,
      400
    );
  }

  const tenantId = sanitizeTextHint(options?.tenantId, 120);
  if (!tenantId) {
    throw createProductAiError("O 'tenantId' da loja é obrigatório para organizar categorias.", 400);
  }

  const shouldPersist = options?.persist !== false;
  const { tree: effectiveTree, configs: effectiveConfigs } = await resolveEffectiveDepartments(
    tenantId,
    options.departments,
    products
  );

  const allowedDeptNames = effectiveTree.map((d) => d.name);

  // Camada 1: Lookup prévio na base oficial ANVISA / CMED (ean, ean2, ean3)
  const barcodes = products.map((p) => p.barcode || "").filter(Boolean);
  const eanLookupMap = await lookupEanReferenceBatch(barcodes, tenantId);

  interface PreparedCategorizeContext {
    prod: ProductCategorizeInput;
    cleanEan: string;
    oldCategory: string;
    oldDepartment: string;
    anvisa: AnvisaMatchInfo;
    mustBeMedication: boolean;
    forbiddenInMedication: boolean;
    cmedMapping: CmedTreeMappingResult | null;
    atcHint: { suggestedSubcategory: string; atcCode: string } | null;
  }

  const medDeptObj = effectiveTree.find((d) => isMedicationDepartmentName(d.name));

  const contexts: PreparedCategorizeContext[] = products.map((prod) => {
    const cleanEan = normalizeEanDigits(prod.barcode);
    const eanInfo = cleanEan ? eanLookupMap.get(cleanEan) : undefined;
    const anvisa: AnvisaMatchInfo = eanInfo?.anvisa?.found ? eanInfo.anvisa : { found: false };

    const oldCategory = sanitizeTextHint(prod.category, 100) || "Sem Categoria";
    const oldDepartment =
      sanitizeTextHint(prod.department, 100) ||
      (prod.category ? getDepartmentForCategory(prod.category, effectiveConfigs) : "Sem Departamento");

    const nameNorm = normalizeForCategoryClassifier(prod.name || "");
    const drugTypeNorm = normalizeTaxonomyText(prod.drugType || "");
    const isMedDrugType = MEDICATION_DRUG_TYPES_NORM.has(drugTypeNorm);
    const isCosmeticDrugType = NON_MED_DRUG_TYPES_NORM.has(drugTypeNorm);
    const hasActivePrinciple = Boolean(sanitizeTextHint(prod.activePrinciple, 160));

    const cmedMapping = anvisa.found
      ? resolveCmedCategoryFromTree({
          therapeuticClass: anvisa.therapeuticClass,
          activePrinciple: anvisa.activePrinciple || prod.activePrinciple,
          productName: prod.name,
          tree: effectiveTree,
        })
      : null;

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
      anvisa,
      mustBeMedication,
      forbiddenInMedication,
      cmedMapping,
      atcHint,
    };
  });

  // Camada 0 (0 Tokens): Resolução determinística prévia via ANVISA CMED + Regras Farmacêuticas FarmaFlow
  const rawEnginePref = String(options.aiEnginePreference || "auto").toLowerCase().trim();
  const enginePref: AiEnginePreference =
    rawEnginePref === "openai"
      ? "openai"
      : rawEnginePref === "deterministic"
      ? "deterministic"
      : "auto";

  const preResolvedById = new Map<
    string,
    {
      chosenDepartment: string;
      chosenCategory: string;
      confidence: AiConfidenceLevel;
      reason: string;
    }
  >();

  for (const ctx of contexts) {
    const { prod, anvisa, oldCategory, oldDepartment, mustBeMedication, cmedMapping } = ctx;

    // 0A. ANVISA CMED por EAN + Classe Terapêutica (EphMRA/ATC) mapeada para subcategoria ESPECÍFICA da árvore
    if (anvisa.found && cmedMapping && cmedMapping.isSpecificMatch) {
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
          chosenDepartment: cmedMapping.department,
          chosenCategory: cmedMapping.category,
          confidence: "high",
          reason: `CMED oficial (${cmedMapping.atcCode || anvisa.therapeuticClass || "EAN validado"} • 0 tokens)`,
        });
        continue;
      }
    }

    // 0B. Regra determinística de alta precisão (Perfumaria/Higiene/Bebê/Solar/Suplementos/Primeiros Socorros ou Medicamentos específicos)
    const det = classifyProductCategory(
      prod.name || "",
      prod.manufacturer || "",
      "",
      anvisa.activePrinciple || prod.activePrinciple || "",
      prod.description || "",
      anvisa.drugType || prod.drugType || ""
    );

    const detIsMed = isMedicationDepartmentName(det.department);
    if (!mustBeMedication && !detIsMed) {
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
          preResolvedById.set(prod.id, {
            chosenDepartment: targetDept.name,
            chosenCategory: safeCat,
            confidence: "high",
            reason: `Regra determinística FarmaFlow (0 tokens): ${safeCat}`,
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
        preResolvedById.set(prod.id, {
          chosenDepartment: medDeptObj.name,
          chosenCategory: safeMedCat,
          confidence: "high",
          reason: `Regra medicamentosa determinística (0 tokens): ${safeMedCat}`,
        });
        continue;
      }
    }

    // 0C. Se a classe CMED caiu em um código não mapeado especificamente e o produto JÁ possui
    // uma subcategoria específica legítima, no modo 0-Tokens preserva imediatamente como "unchanged"
    if (
      anvisa.found &&
      !isGenericOrFallbackCategory(oldCategory) &&
      shouldBlockGenericDowngrade({
        oldCategory,
        oldDepartment,
        newCategory: "Outros Medicamentos",
        mustBeMedication,
        isVitaminOrSupplement: cmedMapping?.isVitaminOrSupplement,
        isDermocosmetic: cmedMapping?.isDermocosmetic,
      }) &&
      enginePref === "deterministic"
    ) {
      preResolvedById.set(prod.id, {
        chosenDepartment: oldDepartment,
        chosenCategory: oldCategory,
        confidence: "high",
        reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" preservada`,
      });
      continue;
    }
  }

  const pendingForAi = contexts.filter((ctx) => !preResolvedById.has(ctx.prod.id));
  const aiById = new Map<string, any>();
  let providerUsed = "deterministic";
  let providerModel: string | undefined;
  let recommendedDelayMs = 0;
  let aiCascadeFailed = false;
  let aiFallbackNotice: string | undefined;
  let providerDiagnostics: string[] = [];

  if (pendingForAi.length > 0 && enginePref !== "deterministic") {
    const departmentTreeSummary = effectiveTree.map((d) => ({
      department: d.name,
      categories: d.categories,
    }));

    const refToCtx = new Map<string, PreparedCategorizeContext>();
    const payloadForPrompt = pendingForAi.map((ctx, idx) => {
      const ref = `ITEM_${idx + 1}`;
      refToCtx.set(ref, ctx);
      return {
        ref,
        name: sanitizeTextHint(ctx.prod.name, 140),
        currentDept: ctx.oldDepartment,
        currentCategory: ctx.oldCategory,
        ...(ctx.prod.manufacturer ? { manufacturer: sanitizeTextHint(ctx.prod.manufacturer, 60) } : {}),
        ...(ctx.prod.drugType ? { drugType: sanitizeTextHint(ctx.prod.drugType, 40) } : {}),
        antiMixRule: ctx.mustBeMedication
          ? "LOCKED_TO_MEDICATION_DEPARTMENT"
          : ctx.forbiddenInMedication
          ? "FORBIDDEN_IN_MEDICATION_DEPARTMENT"
          : "STANDARD",
        ...(ctx.anvisa.found
          ? {
              cmedHint: `${ctx.anvisa.productName || ""} | ${ctx.anvisa.activePrinciple || ""} | ${ctx.anvisa.therapeuticClass || ""} | sug: ${ctx.atcHint?.suggestedSubcategory || ""}`,
            }
          : {}),
      };
    });

    const prompt = `Você é um Farmacêutico Auditor sênior especialista em taxonomia de farmácias e drogarias brasileiras (CMED/ANVISA + Varejo Farma).
Classifique os produtos abaixo utilizando EXCLUSIVAMENTE os departamentos e subcategorias permitidos pela loja.

ÁRVORE OFICIAL DA LOJA (use os nomes EXATOS de department e category):
${JSON.stringify(departmentTreeSummary)}

REGRAS CRÍTICAS ANTI-MISTURA:
1. Se cmedHint estiver presente ou antiMixRule === "LOCKED_TO_MEDICATION_DEPARTMENT":
   - O produto é OFICIALMENTE UM MEDICAMENTO. O "department" DEVE ser o departamento de Medicamentos da loja (nunca Perfumaria, Higiene, Beleza, Cabelos ou Mamãe e Bebê).
2. Se antiMixRule === "FORBIDDEN_IN_MEDICATION_DEPARTMENT" ou o item for claramente de perfumaria, higiene pessoal, beleza, cosmético, bebê, fralda, desodorante, protetor solar, maquiagem, spray fixador, sabonete, creme dental ou preservativo:
   - NUNCA coloque no departamento de Medicamentos nem em "Outros Medicamentos".
3. NUNCA use "Outros Medicamentos" como depósito genérico para itens que NÃO são medicamentos!
4. Retorne o campo "ref" EXATO recebido ("ITEM_1"...) e copie o nome recebido no campo "matched_product_name".
5. Use confidence = "low" se o nome for ambíguo ou código interno indecifrável.
6. Em "reason", informe um motivo curto.

PRODUTOS PARA CLASSIFICAR:
${JSON.stringify(payloadForPrompt)}`;

    const categorizeSchema = {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          ref: { type: Type.STRING },
          matched_product_name: { type: Type.STRING },
          department: { type: Type.STRING, enum: allowedDeptNames },
          category: { type: Type.STRING },
          confidence: { type: Type.STRING, enum: ["high", "medium", "low"] },
          reason: { type: Type.STRING },
        },
        required: ["ref", "matched_product_name", "department", "category", "confidence", "reason"],
      },
    };

    try {
      const cascadeRes = await generateStructuredJsonWithCascade<any[]>({
        prompt,
        geminiSchema: categorizeSchema,
        expectedType: "array",
        maxOutputTokens: 8192,
        timeoutMs: 30000,
        enginePreference: enginePref,
        openAiFormatInstruction: `Responda estritamente em JSON válido no formato {"results": [...]}, contendo um objeto para cada "ref" recebido ("ITEM_1"...) com as chaves: ref, matched_product_name, department (um de: ${JSON.stringify(allowedDeptNames)}), category, confidence ("high"|"medium"|"low"), reason.`,
      });

      providerUsed = cascadeRes.providerUsed;
      providerModel = cascadeRes.providerModel;
      recommendedDelayMs = cascadeRes.recommendedDelayMs;
      providerDiagnostics = cascadeRes.diagnostics || [];

      for (const item of cascadeRes.data) {
        if (!item) continue;
        const refKey = normalizeCategorizeRefKey(item.ref || item.id);
        const matchedCtx = refToCtx.get(refKey);
        if (matchedCtx && !aiById.has(matchedCtx.prod.id)) {
          aiById.set(matchedCtx.prod.id, item);
        }
      }
    } catch (cascadeErr: any) {
      // Fallback final seguro: finaliza os itens elegíveis via Camadas 0-Token (CMED + regras determinísticas)
      // sem interromper o lote nem perder os itens já resolvidos na camada 0.
      aiCascadeFailed = true;
      providerUsed = "deterministic_fallback";
      providerModel = undefined;
      recommendedDelayMs = 250;
      aiFallbackNotice =
        cascadeErr?.message ||
        "Provedores de IA externos indisponíveis neste lote; itens elegíveis concluídos via CMED e regras 0-Token.";
      providerDiagnostics = Array.isArray(cascadeErr?.providerDiagnostics)
        ? cascadeErr.providerDiagnostics
        : [];
      console.warn("[ProductCategorizer] Cascata IA falhou — aplicando fallback 0-Token (CMED/Regras):", aiFallbackNotice);
    }
  }

  const supabaseAdmin = getSupabaseAdmin();
  const outcomes: CategorizeItemOutcome[] = [];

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
      const outcome = await finalizeAndPersistCategorizeOutcome({
        ctx,
        chosenDepartment: preResolved.chosenDepartment,
        chosenCategory: preResolved.chosenCategory,
        confidence: preResolved.confidence,
        reason: preResolved.reason,
        shouldPersist,
        tenantId,
        supabaseAdmin,
      });
      outcomes.push(outcome);
      continue;
    }

    if (enginePref === "deterministic") {
      outcomes.push({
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
          "Modo 0 Tokens: sem subcategoria específica conclusiva via CMED/regras; mantido intacto para revisão ou auditoria com IA.",
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    const aiItem = aiById.get(String(prod.id).trim());
    if (!aiItem) {
      // Fallback seguro quando ANVISA CMED deu match em subcategoria específica mesmo se IA falhou/omitiu item
      if (anvisa.found) {
        const medFallback = buildMedicationDepartmentFallback(
          effectiveTree,
          effectiveConfigs,
          anvisa,
          prod
        );
        if (medFallback && medFallback.isSpecificMatch) {
          const outcome = await finalizeAndPersistCategorizeOutcome({
            ctx,
            chosenDepartment: medFallback.department,
            chosenCategory: medFallback.category,
            confidence: "high",
            reason: `CMED oficial (${anvisa.therapeuticClass || anvisa.activePrinciple || "EAN validado"} • 0 tokens)`,
            shouldPersist,
            tenantId,
            supabaseAdmin,
          });
          outcomes.push(outcome);
          continue;
        }
        // Se o produto já possui subcategoria específica, preserva como Já Correto (anti-rebaixamento)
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
          const outcome = await finalizeAndPersistCategorizeOutcome({
            ctx,
            chosenDepartment: oldDepartment,
            chosenCategory: oldCategory,
            confidence: "high",
            reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" mantida`,
            shouldPersist,
            tenantId,
            supabaseAdmin,
          });
          outcomes.push(outcome);
          continue;
        }
      }

      if (aiCascadeFailed) {
        if (!mustBeMedication) {
          const nonMedFallback = buildNonMedicationFallback(
            effectiveTree,
            effectiveConfigs,
            prod
          );
          if (nonMedFallback && !isGenericOrFallbackCategory(nonMedFallback.category)) {
            const outcome = await finalizeAndPersistCategorizeOutcome({
              ctx,
              chosenDepartment: nonMedFallback.department,
              chosenCategory: nonMedFallback.category,
              confidence: "medium",
              reason: `Fallback 0-Token (regras FarmaFlow: ${nonMedFallback.category})`,
              shouldPersist,
              tenantId,
              supabaseAdmin,
            });
            outcomes.push(outcome);
            continue;
          }
        } else if (medDeptObj) {
          const detFallback = classifyProductCategory(
            prod.name || "",
            prod.manufacturer || "",
            "",
            anvisa.activePrinciple || prod.activePrinciple || "",
            prod.description || "",
            anvisa.drugType || prod.drugType || ""
          );
          const medSubcat = findUnambiguousSubcategoryInDepartment(
            medDeptObj,
            detFallback.subcategory,
            effectiveConfigs,
            true
          );
          if (medSubcat && !isGenericOrFallbackCategory(medSubcat)) {
            const outcome = await finalizeAndPersistCategorizeOutcome({
              ctx,
              chosenDepartment: medDeptObj.name,
              chosenCategory: medSubcat,
              confidence: "medium",
              reason: `Fallback 0-Token medicamentoso (${medSubcat})`,
              shouldPersist,
              tenantId,
              supabaseAdmin,
            });
            outcomes.push(outcome);
            continue;
          }
        }
      }

      outcomes.push({
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "skipped_low_confidence",
        oldDepartment,
        oldCategory,
        newDepartment: oldDepartment,
        newCategory: oldCategory,
        confidence: "low",
        reason: aiCascadeFailed
          ? "Provedores de IA externos indisponíveis no lote e item sem regra CMED/determinística específica; mantido intacto."
          : "Classe CMED/IA sem subcategoria específica conclusiva; mantido intacto para revisão manual.",
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    const nameMatches = isMatchedProductNameValid(prod.name, aiItem.matched_product_name);
    if (!nameMatches) {
      outcomes.push({
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "skipped_low_confidence",
        oldDepartment,
        oldCategory,
        newDepartment: oldDepartment,
        newCategory: oldCategory,
        confidence: "low",
        reason: "Nome validado pela IA divergiu do produto original; alteração bloqueada por segurança.",
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    let confidence: AiConfidenceLevel =
      aiItem.confidence === "high" || aiItem.confidence === "medium" ? aiItem.confidence : "low";
    let reason = sanitizeTextHint(aiItem.reason, 200) || "Classificação validada";

    // Localiza o departamento exato na árvore da loja
    const rawDept = sanitizeTextHint(aiItem.department, 100);
    const rawCat = sanitizeTextHint(aiItem.category, 100);

    let targetDept = effectiveTree.find(
      (d) => normalizeTaxonomyText(d.name) === normalizeTaxonomyText(rawDept)
    );
    let targetCat = targetDept
      ? findMatchingCategoryInList([rawCat], targetDept.categories)
      : "";

    // Camada 2A: Se é medicamento travado (CMED / tarja / drugType+princípio ativo),
    // PROÍBE sair do departamento de Medicamentos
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
          reason = `Trava medicamentosa aplicada (${reason})`;
        } else {
          confidence = "low";
          reason = "Trava anti-mistura: medicamento não pode ser movido para Perfumaria/Higiene.";
        }
      }
    }

    // Camada 2B: Se NÃO é medicamento (ou é perfumaria/higiene/cosmético explícito),
    // PROÍBE salvar em Medicamentos ou Outros Medicamentos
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
            "Bloqueado em Medicamentos/Outros Medicamentos: item não possui EAN na CMED nem evidência medicamentosa clara.";
        }
      }
    }

    // Bloqueia categoria que pertence a Perfumaria/Higiene quando produto é medicamento
    if (mustBeMedication && targetDept && isPerfumeryOrHygieneDepartmentName(targetDept.name)) {
      confidence = "low";
      reason = "Bloqueado: medicamento não pode ser classificado em Perfumaria/Higiene.";
    }

    if (confidence === "low" || !targetDept || !targetCat) {
      outcomes.push({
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
          reason ||
          "Confiança insuficiente ou subcategoria fora da árvore oficial da loja; mantido para revisão manual.",
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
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
      outcomes.push({
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "skipped_low_confidence",
        oldDepartment,
        oldCategory,
        newDepartment: oldDepartment,
        newCategory: oldCategory,
        confidence: "low",
        reason: `Subcategoria "${targetCat}" ambígua em relação à árvore de departamentos da loja; revisão manual recomendada.`,
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    const finalDepartment = targetDept.name || getDepartmentForCategory(unambiguousCategory, effectiveConfigs);
    if (
      mustBeMedication &&
      !isMedicationDepartmentName(finalDepartment)
    ) {
      outcomes.push({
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
        updatedFields: [],
        patch: {},
      });
      continue;
    }
    if (
      forbiddenInMedication &&
      isMedicationDepartmentName(finalDepartment)
    ) {
      outcomes.push({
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
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    // REGRA INVIOLÁVEL ANTI-REBAIXAMENTO:
    // Se o produto já possui subcategoria específica e a IA sugeriu "Outros Medicamentos" / "Outros" / "Geral",
    // preserva a categoria específica atual sem sobrescrever!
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
      const outcome = await finalizeAndPersistCategorizeOutcome({
        ctx,
        chosenDepartment: oldDepartment,
        chosenCategory: oldCategory,
        confidence: "high",
        reason: `Proteção anti-rebaixamento: subcategoria específica "${oldCategory}" preservada`,
        shouldPersist,
        tenantId,
        supabaseAdmin,
      });
      outcomes.push(outcome);
      continue;
    }

    // Se o produto estava SEM categoria (ou em Geral/Outros) e a IA também devolveu categoria genérica
    // ("Outros Medicamentos"/"Outros"), envia para Revisão Manual em vez de marcar como "corrigido",
    // EXCETO quando estiver corrigindo um medicamento CMED jogado por engano em departamento incompatível (ex: Bebidas/Perfumaria/Higiene).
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
      confidence = "low";
      outcomes.push({
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "skipped_low_confidence",
        oldDepartment,
        oldCategory,
        newDepartment: oldDepartment,
        newCategory: oldCategory,
        confidence: "low",
        reason: "Sem subcategoria específica segura — mantido para revisão manual em vez de mover para Outros Medicamentos.",
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
      });
      continue;
    }

    const outcome = await finalizeAndPersistCategorizeOutcome({
      ctx,
      chosenDepartment: finalDepartment,
      chosenCategory: unambiguousCategory,
      confidence,
      reason,
      shouldPersist,
      tenantId,
      supabaseAdmin,
    });
    outcomes.push(outcome);
  }

  const resolvedWithoutAi = aiCascadeFailed ? outcomes.length : preResolvedById.size;
  return {
    outcomes,
    resolvedWithoutAi,
    providerUsed,
    providerModel,
    recommendedDelayMs,
    ...(aiFallbackNotice ? { aiFallbackNotice, providerDiagnostics } : {}),
  };
}

async function finalizeAndPersistCategorizeOutcome(params: {
  ctx: {
    prod: ProductCategorizeInput;
    oldCategory: string;
    oldDepartment: string;
    anvisa: AnvisaMatchInfo;
    mustBeMedication?: boolean;
    cmedMapping?: CmedTreeMappingResult | null;
  };
  chosenDepartment: string;
  chosenCategory: string;
  confidence: AiConfidenceLevel;
  reason: string;
  shouldPersist: boolean;
  tenantId: string;
  supabaseAdmin: ReturnType<typeof getSupabaseAdmin>;
}): Promise<CategorizeItemOutcome> {
  const {
    ctx,
    chosenDepartment,
    chosenCategory,
    confidence,
    reason,
    shouldPersist,
    tenantId,
    supabaseAdmin,
  } = params;
  const { prod, oldCategory, oldDepartment, anvisa, mustBeMedication, cmedMapping } = ctx;

  // Barreira final inviolável Anti-Rebaixamento antes de montar qualquer patch no banco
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

  if (
    !blockDowngrade &&
    String(prod.category || "").trim() !== safeChosenCategory
  ) {
    dbPatch.category = safeChosenCategory;
    clientPatch.category = safeChosenCategory;
    updatedFields.push("category");
  }

  // Aproveita match oficial CMED para corrigir drug_type, active_principle e requires_prescription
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

    // Nunca remove requires_prescription = true já marcado manualmente
    if (prod.requires_prescription !== true && doesAnvisaTarjaRequirePrescription(anvisa.tarja)) {
      dbPatch.requires_prescription = true;
      clientPatch.requires_prescription = true;
      updatedFields.push("requires_prescription");
    }
  }

  if (updatedFields.length === 0) {
    return {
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
      updatedFields: [],
      patch: {},
    };
  }

  if (shouldPersist && supabaseAdmin && prod.id && tenantId) {
    const { error } = await supabaseAdmin
      .from("products")
      .update(dbPatch)
      .eq("id", prod.id)
      .eq("tenant_id", tenantId);

    if (error) {
      return {
        id: prod.id,
        name: prod.name,
        barcode: prod.barcode,
        status: "error",
        oldDepartment,
        oldCategory,
        newDepartment: oldDepartment,
        newCategory: oldCategory,
        confidence,
        reason: safeReason,
        anvisaMatched: anvisa.found,
        updatedFields: [],
        patch: {},
        error: error.message || "Falha ao salvar categoria no Supabase.",
      };
    }
  }

  // Se apenas metadados técnicos CMED (drugType/activePrinciple/requires_prescription) foram preenchidos
  // mas a categoria em si não mudou, contabiliza como "unchanged" no relatório De -> Para de categorias
  const categoryActuallyChanged = updatedFields.includes("category");

  return {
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
    updatedFields,
    patch: clientPatch,
  };
}


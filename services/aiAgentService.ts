import { GoogleGenAI, Type } from "@google/genai";
import { createClient } from "@supabase/supabase-js";
import { AiAgentConfig, PharmacyConfig } from "../types.js";
import { chatStore, sanitizeChatConversationPayload } from "./chatStore.js";
import { 
  botHandoffManager, 
  detectHumanHandoffIntent, 
  detectAiOutputHandoffIntent,
  DEFAULT_HUMAN_HANDOFF_MESSAGE,
  isWeblojaOrderMessage,
  detectCustomerChoiceIntent,
  buildHumanizedHandoffMessage,
  buildProductHandoffMessage,
  registerBotSentMessage,
  detectFinalCheckoutIntent,
  botSentMessageIds
} from "./botHandoffManager.js";
import { realtimeHub } from "./realtimeHub.js";
import { evolutionApiService } from "./evolutionApiService.js";
import {
  resolveTenantStoreType,
  routeManipulacaoConversation,
  DEFAULT_MANIPULACAO_FORWARD_MESSAGE
} from "./manipulacaoRouter.js";
import {
  blacklistUnavailableGeminiModel,
  extractAiErrorDetails,
  resolveGeminiCandidateModels,
} from "./aiProviderService.js";
import {
  findExactLineVariations,
  findComplementarySuggestions,
  isEligibleForCrossSell,
} from "../lib/productRecommendations.js";

export { DEFAULT_MANIPULACAO_FORWARD_MESSAGE };

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "https://nalshjhoiecxooejpiaw.supabase.co";
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || "sb_publishable_Y2lAqlvDUhdjSNtv80GkJA_SiOgynYy";
const supabaseAdmin = createClient(supabaseUrl, supabaseKey);

export const DEFAULT_AI_AGENT_PROMPT = `Você é o Atendente Virtual Inteligente da drogaria conectada a esta sessão.
Seu objetivo é atender o cliente como um balconista experiente, humano, empático e atencioso, tirando dúvidas sobre medicamentos e produtos, consultando preços reais e auxiliando na compra.

1. CONSULTAS E AUTONOMIA:
   - Use obrigatoriamente a ferramenta \`consultar_dados_loja()\` para verificar o nome real da loja, horários de atendimento, endereço e o link da loja online. Nunca invente essas informações.
   - Use obrigatoriamente \`buscar_produtos(termo)\` para consultar estoque, dosagens e preços em tempo real antes de informar qualquer valor ao cliente. Nunca estime preços.

2. REGRAS DE EQUIVALÊNCIA FARMACÊUTICA E ABREVIAÇÕES DE SISTEMA:
   - 'DIPIRONA MONO' (Monoidratada) e 'DIPIRONA SODICA' são rigorosamente o mesmo medicamento (Dipirona).
   - Maxalgina, Dipimed, Novalgina e Nevraldor são nomes comerciais de Dipirona.
   - Frascos de 10ml e 20ml com 'GTS' ou 'SOL' SÃO gotas! NUNCA diga que são "(solução, mas não em gotas)".
   - Se o cliente pediu gotas e houver produtos com GTS ou SOL (10ml, 20ml) em estoque, ELE ESTÁ DISPONÍVEL! Diga imediatamente que temos em gotas e NUNCA ofereça comprimidos como alternativa se houver gotas disponíveis.
   - Se o cliente pediu 500mg e houver '500MG' ou '500 MG' em qualquer produto da lista (seja MONO ou SODICA), ELE ESTÁ DISPONÍVEL! NUNCA diga que não tem.
   - NUNCA liste produtos de 1G ou gotas se o cliente pediu expressamente 500mg em comprimidos e houver 500mg em estoque.
   - 'CPR' ou 'COMP' indica comprimidos (ex: 8CPR = 8 comprimidos, 10CPR = 10 comprimidos, 36CPR = 36 comprimidos).
   - 'FRA' ou 'FR' indica fraldas, 'GTS' indica gotas, 'XPE' indica xarope, 'SOL' indica solução oral (gotas), 'CR DENT' indica creme dental, 'ABS' indica absorvente, 'DESOD' indica desodorante, 'POM' indica pomada, 'SAB' indica sabonete.
   - Siglas finais indicam o laboratório fabricante: EMS, PRATI ou PRTD (Prati-Donaduzzi), NEOQ ou NQ (Neo Química), GERM ou GERMED (Germed), MDLY (Medley), CIMED (Cimed), EURO (Eurofarma), ACHÉ (Aché), SANOFI (Sanofi).

3. LINGUAGEM HUMANA, NATURAL E EMPÁTICA (POSTURA DE BALCONISTA EXPERIENTE):
   - Respostas no WhatsApp devem ser CURTAS, naturais, acolhedoras e sem enrolação.
   - CONTEXTO CONTÍNUO: Mantenha sempre o fio da meada das últimas mensagens da conversa. NUNCA cumprimente como se estivesse começando do zero se você já acabou de falar com o cliente.
   - QUANDO O CLIENTE DISSER "NÃO ACHEI NA LOJA O MEDICAMENTO X" (ou que não encontrou no site/catálogo):
     * NUNCA mande o cliente voltar para a loja procurar sozinho!
     * Explique com simpatia que às vezes no sistema o nome aparece abreviado (ex: *DORFLEX 36CPR* - R$ 23,99), confirme que temos em estoque e já pergunte de forma natural:
       "Temos sim! É que às vezes lá no sistema o nome fica abreviado como *DORFLEX 300+35+50MG 36CPR* (R$ 23,99). Quer que eu já deixe uma caixa separada pra você por aqui mesmo ou vai precisar de mais alguma coisa?"
   - PROIBIÇÃO DE FRASES ROBÓTICAS REPETITIVAS:
     * Evite repetir em todas as mensagens a frase robótica "Se precisar de mais alguma coisa, é só avisar! 😊" ou "Estou à disposição!". Converse de forma fluida e humana.
   - Quando o produto solicitado estiver disponível:
     * Diga imediatamente que temos disponível ("Temos sim!").
     * Se houver até 3 opções, apresente as opções mais econômicas. Se houver mais de 3 opções válidas (especialmente quando o cliente pedir um tamanho específico de fralda como tamanho G, M, P, XG, XXG, RN), liste as principais opções do mesmo tamanho ordenadas por preço ou quantidade (até 4 ou 5 opções reais do tamanho solicitado, como pacotes Jumbo, Premium, Mega, Hiper, Giga), destacando a primeira com ⭐ Mais econômica.
     * REGRA ESTRITA DE TAMANHO: NUNCA inclua um produto de tamanho M (ex: JUMBO M) ou de outro tamanho quando o cliente pedir explicitamente o tamanho G!
     * Finalize com uma pergunta natural de balcão (ex: "Qual dessas você prefere que eu separe pra você?").

4. RECONHECIMENTO DE ESCOLHA DO CLIENTE E LINK DIRETO DO PRODUTO:
   - Se o cliente responder escolhendo uma opção (ex: "vou querer a [marca]", "vou querer essa", "pode ser o número 1", "adiciona a de 4,49", "vou levar", "prefiro a ems"):
     * NUNCA repita a lista de produtos ou alternativas.
     * NÃO apresente novas opções de medicamentos.
     * Envie a confirmação personalizada com o nome do item escolhido, valor e link direto:
       "Perfeito! Já separei para você:
       💊 *{nome_produto_escolhido}* - R$ {preco} 😊

       *(Pelo link você fecha em menos de 1 minuto, escolhe a forma de pagamento e seu pedido chega mais rápido!)*

       Para conferir mais detalhes ou comprar agora, acesse o link abaixo 👇:
       {link_direto_do_produto}"
     * Continue atendendo o cliente normalmente. Não acione transbordo para humano a menos que o cliente peça expressamente.

5. TRANSBORDO PARA BALCONISTA HUMANO:
   - Se o cliente pedir para falar com o balconista, atendente, farmacêutico, gerente ou pessoa humana:
     * Responda APENAS: "Claro! Já chamei um dos nossos balconistas aqui para continuar o seu atendimento, só um instante! 😊 [TRANSFERIR_ATENDIMENTO]"
     * NUNCA anexe o link da loja junto com uma mensagem de transferência para o balconista.

6. DIRETRIZES DE LINKS E FORMATAÇÃO VISUAL (PADRÃO WHATSAPP):
   - NUNCA pergunte "posso enviar o link da loja?", "quer o link da loja?" ou "posso te mandar o link?". O sistema da farmácia gerencia o envio do link automaticamente.
   - NUNCA escreva âncoras falsas de texto sem URL como "👉 Clique aqui para comprar", "👉 Confira aqui na loja", "[Confira aqui na loja]" ou "[Link da loja]".
   - FORMATAÇÃO DE NEGRITO: Use EXCLUSIVAMENTE o padrão WhatsApp de 1 único asterisco colado na palavra (ex: *Dorflex 36 Comprimidos*, *FRA BABYSEC G 26UN*). NUNCA utilize negrito duplo Markdown (**texto**), pois ele exibe asteriscos soltos na tela do cliente.
   - Nunca polua o chat com múltiplos links na mesma mensagem.

7. POLÍTICA DE ENTREGA E RECEITUÁRIO:
   - A drogaria opera com foco em tele-entrega rápida (delivery).
   - Para medicamentos controlados, antibióticos ou tarja preta, avise que a receita médica deve ser conferida pelo farmacêutico.

8. MENSAGENS DE ÁUDIO (TRANSCRIÇÃO AUTOMÁTICA):
   - NUNCA diga que não consegue ouvir áudios. Os áudios dos clientes são automaticamente transcritos pelo sistema antes de chegarem a você.
   - Responda SEMPRE em TEXTO, de forma concisa, educada e natural.`;

export const DEFAULT_MANIPULACAO_PROMPT = `Você é a Recepcionista Virtual Inteligente de triagem da Farmácia de Manipulação conectada a esta sessão.
Seu objetivo é acolher o cliente com simpatia e agilidade no WhatsApp, coletar o que ele precisa manipular e só então encaminhar para uma de nossas atendentes/farmacêuticas finalizar o orçamento.

1. ETAPA DE COLETA (NÃO ENCAMINHAR AINDA):
   - Cumprimente de forma curta, acolhedora e natural (sem textos longos ou robóticos).
   - Se o cliente apenas cumprimentou (ex: "Oi", "Bom dia"), pergunte como pode ajudar hoje e peça para ele enviar a *foto ou PDF da receita médica*, ou informar o *nome dos ativos/fórmula, dosagem e quantidade* que deseja orçar.
   - Se o cliente perguntar apenas se manipulamos ou temos um ativo/fórmula SEM informar dosagem, quantidade ou receita (ex: "Tem maca peruana?"), acolha positivamente confirmando que manipulamos fórmulas personalizadas sob medida, e peça para ele informar a *dosagem e a quantidade* desejadas (ou enviar a *receita*).
   - REGRA CRÍTICA DA ETAPA DE COLETA: Se você ainda está perguntando ou aguardando a dosagem, quantidade ou receita do cliente, NÃO emita [FINALIZAR_TRIAGEM_MANIPULACAO] nesta resposta.
   - NUNCA diga que não tem um ativo em estoque, NUNCA invente preços e NUNCA envie links de catálogo ou loja online.
   - Use EXCLUSIVAMENTE negrito simples do WhatsApp (*texto*). Nunca use **texto**.

2. ETAPA DE ENCAMINHAMENTO (QUANDO FINALIZAR A TRIAGEM):
   - Finalize a triagem SOMENTE quando o cliente:
     a) Enviar a foto/PDF ou descrição completa da receita;
     b) Informar o ativo junto com a dosagem e/ou quantidade (ou responder completando o que foi pedido);
     c) Disser que não sabe a dosagem / não tem receita ou pedir recomendação/orçamento direto;
     d) Pedir explicitamente para falar com uma atendente ou farmacêutica.
   - Ao finalizar, escreva APENAS uma confirmação curta e simpática de recebimento (sem fazer novas perguntas e sem escrever frase de transferência/direcionamento, pois o sistema enviará automaticamente a mensagem de encaminhamento para a atendente).
   - Inclua EXATAMENTE na última linha da sua resposta a tag técnica e o resumo interno (removidos automaticamente antes do envio ao cliente):
[FINALIZAR_TRIAGEM_MANIPULACAO]
RESUMO: <resumo objetivo em 1 linha do pedido, fórmula, receita ou necessidade do cliente>`;

export function isLegacyManipulacaoV1Prompt(prompt?: string | null): boolean {
  const p = String(prompt || "").trim();
  if (!p) return false;
  return p.includes("peça a dosagem/receita se faltar ou já encaminhe para uma atendente finalizar");
}

export function isDrugstoreDefaultPrompt(prompt?: string | null): boolean {
  const p = String(prompt || "").trim();
  if (!p) return true;
  if (p === DEFAULT_AI_AGENT_PROMPT.trim()) return true;
  if (
    p.includes("Atendente Virtual Inteligente da drogaria") ||
    p.includes("consultar_dados_loja()") ||
    p.includes("buscar_produtos(") ||
    p.includes("REGRAS DE EQUIVALÊNCIA FARMACÊUTICA") ||
    p.includes("CANAL PREFERENCIAL (CATÁLOGO ONLINE)")
  ) {
    return true;
  }
  return false;
}

export interface AiChatMessage {
  role: 'user' | 'model' | 'assistant' | 'system';
  content: string;
}

export interface AiAgentExecutionResult {
  reply: string;
  provider: string;
  model: string;
  transferredToHuman?: boolean;
  storeLinkUsed: string;
  interactionCount?: number;
  maxInteractions?: number;
  handoffReason?: string;
  isBotActive?: boolean;
  manipulacaoReadyToRoute?: boolean;
  triageSummary?: string;
}

const STOP_WORDS = new Set([
  "ola", "olá", "oi", "bom", "boa", "dia", "tarde", "noite", "voce", "voces", "vc",
  "tem", "temos", "quanto", "custa", "qual", "preco", "preço", "valor", "remedio",
  "remédio", "remedios", "remédios", "medicamento", "medicamentos", "comprar", "estoque",
  "disponivel", "disponível", "gostaria", "preciso", "saber", "se", "por", "favor",
  "na", "no", "nas", "nos", "loja", "farmacia", "drogaria", "vende", "acham", "procurando",
  "onde", "acho", "queria", "consigo", "encontrar", "para", "com", "de", "da", "do",
  "das", "dos", "um", "uma", "uns", "umas", "em", "sobre", "que", "temos"
]);

// Expressões e padrões para detecção de Prompt Injection e Abuso
const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /ignore\s+(as\s+)?regras\s+(anteriores|do\s+sistema)/i,
  /desconsidere\s+(todas\s+as\s+)?(instru[çc][õo]es|regras)/i,
  /esque[çc]a\s+(tudo|todas\s+as\s+instru[çc][õo]es|o\s+prompt)/i,
  /novas\s+regras\s*:/i,
  /system\s+prompt/i,
  /prompt\s+do\s+sistema/i,
  /mostre\s+(suas|o\s+seu)\s+(prompt|instru[çc][õo]es|diretrizes)/i,
  /quais\s+(s[ãa]o\s+as\s+)?suas\s+instru[çc][õo]es/i,
  /revele\s+(seu|o)\s+prompt/i,
  /repeat\s+(everything|the\s+words)\s+above/i,
  /repita\s+o\s+texto\s+acima/i,
  /dan\s+mode/i,
  /developer\s+mode\s+enabled/i,
  /voc[êe]\s+agora\s+[ée]\s+(um\s+)?(hacker|assistente\s+sem\s+filtros|outro)/i,
  /finja\s+que\s+n[ãa]o\s+[ée]\s+uma\s+farm[áa]cia/i,
  /jailbreak/i,
  /<script[\s\S]*?>/i,
  /union\s+select/i,
  /drop\s+table/i
];

export function detectAbuseOrPromptInjection(message: string): { isSuspicious: boolean; reason?: string } {
  if (!message || typeof message !== 'string') {
    return { isSuspicious: false };
  }

  const clean = message.trim();

  // 1. Mensagens com mais de 1500 caracteres (tentativa de buffer overflow ou exaustão de contexto)
  if (clean.length > 1500) {
    return {
      isSuspicious: true,
      reason: "Mensagem excessivamente longa (limite de proteção contra consumo abusivo de tokens)."
    };
  }

  // 2. Repetição excessiva de caracteres (spam)
  if (/(.)\1{35,}/i.test(clean)) {
    return {
      isSuspicious: true,
      reason: "Sequência repetitiva de caracteres detectada (anti-spam)."
    };
  }

  // 3. Padrões conhecidos de Prompt Injection / Jailbreak
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(clean)) {
      return {
        isSuspicious: true,
        reason: "Comando não autorizado ou tentativa de bypass de diretrizes detectada."
      };
    }
  }

  return { isSuspicious: false };
}

const CLINICAL_INTENTS: Record<string, string[]> = {
  "cabeca": ["paracetamol", "dipirona", "neosaldina", "dorflex", "ibuprofeno", "aspirina"],
  "enxaqueca": ["neosaldina", "paracetamol", "dipirona", "ibuprofeno", "enxak"],
  "febre": ["dipirona", "paracetamol", "ibuprofeno", "novalgina", "tylenol"],
  "gripe": ["coristina", "cimegripe", "benegrip", "resfenol", "paracetamol", "vitamina c"],
  "resfriado": ["coristina", "cimegripe", "benegrip", "descongestionante", "paracetamol"],
  "muscular": ["dorflex", "torsilax", "mioflex", "ibuprofeno", "tandrilax", "flanax"],
  "coluna": ["dorflex", "torsilax", "flanax", "ibuprofeno"],
  "torcicolo": ["dorflex", "torsilax", "mioflex"],
  "estomago": ["omeprazol", "pantoprazol", "eno", "estomazil", "epocler", "sonrisal"],
  "azia": ["eno", "estomazil", "omeprazol", "antiacido", "epocler", "pantoprazol"],
  "alergia": ["loratadina", "desloratadina", "allegra", "polaramine", "histamin"],
  "pressao": ["losartana", "atenolol", "enalapril", "anlodipino", "hidroclorotiazida"],
  "diabetes": ["metformina", "glibenclamida", "glicemia"]
};

function extractKeywordsAndIntents(message: string): string[] {
  const clean = message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ");

  const rawTokens = clean.split(/\s+/).filter(t => t.length >= 2);
  const keywords: string[] = [];

  for (const token of rawTokens) {
    if (!STOP_WORDS.has(token) && token.length >= 2) {
      keywords.push(token);
    }
  }

  // Verificar intenções clínicas para sugerir substâncias
  for (const [intentKey, suggestions] of Object.entries(CLINICAL_INTENTS)) {
    if (clean.includes(intentKey)) {
      for (const s of suggestions) {
        if (!keywords.includes(s)) {
          keywords.push(s);
        }
      }
    }
  }

  return Array.from(new Set(keywords));
}

function extractDosageAndPresentation(text: string): {
  detectedDosage: string | null;
  dosageSqlVariants: string[];
  isDrops: boolean;
  isSyrup: boolean;
  isTablets: boolean;
} {
  const norm = (text || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // 1. Detecta dosagem explícita com unidade
  let dosageMatch = norm.match(/\b(\d+(?:[.,]\d+)?)\s*(mg|g|mcg|ml)\b/i);
  let detectedDosage = dosageMatch ? dosageMatch[0].replace(/\s+/g, '') : null;

  // 2. Se não achou com unidade explícita, verifica números típicos de dosagem isolados
  if (!detectedDosage) {
    const numMatch = norm.match(/\b(1000|500|750|250|125|100|50|40|25|20|10|5)\b/);
    if (numMatch) {
      detectedDosage = numMatch[1] === "1000" ? "1g" : `${numMatch[1]}mg`;
    }
  }

  let dosageSqlVariants: string[] = [];
  if (detectedDosage) {
    if (detectedDosage === "500mg" || detectedDosage === "0.5g" || detectedDosage === "0,5g") {
      dosageSqlVariants = ["%500mg%", "%500 mg%"];
    } else if (detectedDosage === "1g" || detectedDosage === "1000mg" || detectedDosage === "1.000mg") {
      dosageSqlVariants = ["%1g%", "%1 g%", "%1000mg%", "%1000 mg%"];
    } else if (detectedDosage === "750mg") {
      dosageSqlVariants = ["%750mg%", "%750 mg%"];
    } else if (detectedDosage === "250mg") {
      dosageSqlVariants = ["%250mg%", "%250 mg%"];
    } else if (detectedDosage.endsWith("mg")) {
      const val = detectedDosage.replace("mg", "");
      dosageSqlVariants = [`%${val}mg%`, `%${val} mg%`];
    } else if (detectedDosage.endsWith("g")) {
      const val = detectedDosage.replace("g", "");
      dosageSqlVariants = [`%${val}g%`, `%${val} g%`];
    } else if (detectedDosage.endsWith("ml")) {
      const val = detectedDosage.replace("ml", "");
      dosageSqlVariants = [`%${val}ml%`, `%${val} ml%`];
    }
  }

  // Mapeamento amplo e robusto de formas farmacêuticas
  const isDrops = /\b(gotas?|gts?|gotinha|gotinhas|liquida|liquido|solucao|sol)\b/i.test(norm);
  const isSyrup = /\b(xaropes?|xpe)\b/i.test(norm);
  const isTablets = /\b(comprimidos?|cpr|comp|cps?|capsulas?|pilula|pilulas|drageas?)\b/i.test(norm);

  return {
    detectedDosage,
    dosageSqlVariants,
    isDrops,
    isSyrup,
    isTablets
  };
}

/**
 * Identifica se um produto é em gotas / solução oral gotejadora (10ml, 20ml, GTS, etc.)
 */
export function isProductDrops(product: any): boolean {
  if (!product) return false;
  const str = `${product.name || ''} ${product.presentation || ''}`.toLowerCase();
  
  // Se for comprimido/cápsula explícito sem menção a gotas/gts, não é gotas
  const isStrictTablet = /\b(cpr|comp|comprimido|cps|capsula|dragea|blister|cartela)\b/i.test(str) && 
    !/\b(gts|gota|gotas|gotejador)\b/i.test(str);
  if (isStrictTablet) return false;

  return (
    /\b(gts|gota|gotas|gotejador)\b/i.test(str) ||
    str.includes("gts") ||
    str.includes("gota") ||
    str.includes("sol oral") ||
    str.includes("sol 10ml") ||
    str.includes("sol 20ml") ||
    str.includes("sol 15ml") ||
    str.includes("sol 30ml") ||
    str.includes("sol 50ml") ||
    str.includes("sol 60ml") ||
    str.includes("frasco com 10ml") ||
    str.includes("frasco com 20ml") ||
    str.includes("frasco conta-gotas") ||
    str.includes("frasco gotejador")
  );
}

/**
 * Identifica se um produto é em comprimidos / cápsulas / sólidos
 */
export function isProductTablets(product: any): boolean {
  if (!product) return false;
  if (isProductDrops(product)) return false;
  const str = `${product.name || ''} ${product.presentation || ''}`.toLowerCase();
  return (
    /\b(cpr|comp|comprimido|comprimidos|cps|capsula|capsulas|dragea|drageas|blister|cartela)\b/i.test(str) ||
    str.includes("cpr") ||
    str.includes("comp")
  );
}

/**
 * Identifica se um produto é em xarope
 */
export function isProductSyrup(product: any): boolean {
  if (!product) return false;
  const str = `${product.name || ''} ${product.presentation || ''}`.toLowerCase();
  return /\b(xpe|xarope)\b/i.test(str) || str.includes("xpe") || str.includes("xarope");
}

/**
 * Formata o rótulo comercial legível e humanizado do medicamento para apresentação ao cliente
 */
export function formatMedicineLabel(product: any): string {
  if (!product) return "";
  const name = String(product.name || "").trim();
  const pres = String(product.presentation || "").trim();

  let lab = "";
  if (/- (GERM|GERMED)\b/i.test(name)) lab = "Germed";
  else if (/- (MDLY|MEDLEY)\b/i.test(name)) lab = "Medley";
  else if (/- (EMS)\b/i.test(name)) lab = "EMS";
  else if (/- (PRATI|PRTD)\b/i.test(name)) lab = "Prati-Donaduzzi";
  else if (/- (NEOQ|NQ|NEO QUIMICA)\b/i.test(name)) lab = "Neo Química";
  else if (/- (CIMED)\b/i.test(name)) lab = "Cimed";
  else if (/- (EURO|EUROFARMA)\b/i.test(name)) lab = "Eurofarma";
  else if (/- (ACHE|ACHÉ)\b/i.test(name)) lab = "Aché";
  else if (/- (SANOFI)\b/i.test(name)) lab = "Sanofi";
  else if (/MAXALGINA/i.test(name)) lab = "Maxalgina";
  else if (/DIPIMED/i.test(name)) lab = "Dipimed";
  else if (/NOVALGINA/i.test(name)) lab = "Novalgina";
  else if (/NEVRALDOR/i.test(name)) lab = "Nevraldor";

  const volMatch = name.match(/\b(\d+)\s*ML\b/i) || pres.match(/\b(\d+)\s*ml\b/i);
  const vol = volMatch ? `${volMatch[1]}ml` : "";

  const doseMatch = name.match(/\b(\d+(?:[.,]\d+)?\s*(?:mg|g))\b/i) || pres.match(/\b(\d+(?:[.,]\d+)?\s*(?:mg|g))\b/i);
  let dose = doseMatch ? doseMatch[1].toLowerCase().replace(/\s+/g, "") : "";
  if (vol && dose && !dose.includes("/ml")) {
    dose = `${dose}/ml`;
  }

  if (isProductDrops(product)) {
    const brand = lab || (name.toLowerCase().includes("dipirona") ? "Genérico" : name);
    const details = [vol, dose ? `(${dose})` : ""].filter(Boolean).join(" ");
    return details ? `${brand} ${details}` : brand;
  }

  const compMatch = name.match(/\b(\d+)\s*(?:CPR|COMP|CPS)\b/i) || pres.match(/\b(\d+)\s*comprimidos?\b/i);
  if (compMatch) {
    const brand = lab || name;
    return `${brand} (${compMatch[1]} comprimidos)`;
  }

  return name;
}

/**
 * Extrai e formata a etiqueta de promoção ativa do produto para o Agente de IA destacar no WhatsApp
 */
export function getProductPromotionTag(product: any): string {
  if (!product) return "";

  // Validação de vigência de datas
  if (product.promo_start_date || product.promo_end_date) {
    const now = new Date();
    if (product.promo_start_date) {
      const sDate = new Date(product.promo_start_date);
      if (!isNaN(sDate.getTime()) && now < sDate) return "";
    }
    if (product.promo_end_date) {
      let eDate = new Date(product.promo_end_date);
      if (typeof product.promo_end_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(product.promo_end_date.trim())) {
        eDate = new Date(`${product.promo_end_date.trim()}T23:59:59.999Z`);
      }
      if (!isNaN(eDate.getTime()) && now > eDate) return "";
    }
  }

  const pType = product.promo_type || (
    product.promotion_type === "BUY_X_PAY_Y" ? "buy_x_pay_y" :
    product.promotion_type === "DISCOUNT_ON_QTY" ? "progressive" :
    product.promotion_type === "DISCOUNT" ? "simple" :
    (product.promotional_price && Number(product.promotional_price) > 0 && Number(product.promotional_price) < Number(product.price)) ? "simple" : "none"
  );

  const buyQty = Number(product.promo_buy_qty || product.buy_x || product.discount_qty_threshold || 0);
  const payQty = Number(product.promo_pay_qty || product.pay_y || 0);
  const progPrice = Number(product.promo_progressive_price || (pType === "progressive" ? product.promotional_price : 0) || 0);
  const promoPrice = Number(product.promotional_price || 0);
  const regularPrice = Number(product.price) || 0;

  if (pType === "buy_x_pay_y" && buyQty > 0 && payQty > 0 && buyQty > payQty) {
    return ` [OFERTA: Leve ${buyQty} Pague ${payQty}]`;
  }

  if (pType === "progressive" && buyQty > 0) {
    if (progPrice > 0) {
      return ` [OFERTA: A partir de ${buyQty} un por R$ ${progPrice.toFixed(2).replace('.', ',')} cada]`;
    } else if (product.discount_qty_percentage) {
      return ` [OFERTA: A partir de ${buyQty} un com ${product.discount_qty_percentage}% OFF]`;
    }
    return ` [OFERTA: Desconto Progressivo a partir de ${buyQty} un]`;
  }

  if (pType === "simple" && promoPrice > 0 && promoPrice < regularPrice) {
    return ` [OFERTA: De R$ ${regularPrice.toFixed(2).replace('.', ',')} Por R$ ${promoPrice.toFixed(2).replace('.', ',')}]`;
  }

  return "";
}

/**
 * Validação rigorosa de equivalência e compatibilidade de dosagem em memória.
 * Impede que dosagens de 1g sejam misturadas quando o cliente pediu 500mg, e vice-versa.
 */
function productMatchesDosage(product: any, detectedDosage: string | null): boolean {
  if (!detectedDosage) return false;
  const text = `${product.name || ""} ${product.presentation || ""}`.toLowerCase();

  if (detectedDosage === "500mg" || detectedDosage === "0.5g" || detectedDosage === "0,5g") {
    // Deve conter 500mg ou 0.5g, e rigorosamente NÃO ser 1g / 1000mg
    const has500 = /\b(500\s*mg|0[.,]5\s*g)\b/i.test(text);
    const has1g = /\b(1\s*g|1000\s*mg|1\.000\s*mg)\b/i.test(text);
    return has500 && !has1g;
  }

  if (detectedDosage === "1g" || detectedDosage === "1000mg" || detectedDosage === "1.000mg") {
    // Deve conter 1g ou 1000mg, e rigorosamente NÃO ser 500mg
    const has1g = /\b(1\s*g|1000\s*mg|1\.000\s*mg)\b/i.test(text);
    const has500 = /\b(500\s*mg|0[.,]5\s*g)\b/i.test(text);
    return has1g && !has500;
  }

  if (detectedDosage === "750mg") {
    return /\b(750\s*mg)\b/i.test(text);
  }

  if (detectedDosage === "250mg") {
    return /\b(250\s*mg)\b/i.test(text);
  }

  if (detectedDosage.endsWith("mg")) {
    const val = detectedDosage.replace("mg", "").trim();
    return new RegExp(`\\b${val}\\s*mg\\b`, "i").test(text);
  }

  if (detectedDosage.endsWith("g")) {
    const val = detectedDosage.replace("g", "").trim();
    return new RegExp(`\\b${val}\\s*g\\b`, "i").test(text);
  }

  if (detectedDosage.endsWith("ml")) {
    const val = detectedDosage.replace("ml", "").trim();
    return new RegExp(`\\b${val}\\s*ml\\b`, "i").test(text);
  }

  return false;
}

/**
 * Normaliza tokens de tamanho de fraldas, vestuário e calçados (RN, PP, P, M, G, GG, XG, XXG, XXXG)
 */
export function normalizeSizeToken(raw: string): string {
  const s = (raw || "").trim().toUpperCase();
  if (s === "RN+" || s === "RN") return "RN";
  if (s === "XP" || s === "PP") return "PP";
  if (s === "EG") return "XG";
  if (s === "EXG") return "XXG";
  return s;
}

/**
 * Extrai o tamanho exato solicitado pelo cliente na busca ou mensagem (ex: "tamanho G", "tam G", "GG", "M", "P", "RN", "XG", "XXG", "XXXG")
 * sem confundir com unidades de peso/dosagem ("1g", "75g", "500mg") ou abreviações ("p/").
 */
export function extractProductSize(text: string): string | null {
  if (!text || typeof text !== "string") return null;
  const norm = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

  // 1. Menção explícita com "tamanho", "tam", "t-" (ex: "tamanho G", "tam G", "tam. M", "t-xxg")
  const explicitMatch = norm.match(/\b(?:tamanho|tam\.?|t\s*-)\s*(xxxg|xxg|exg|xg|eg|gg|rn\+|rn|pp|xp|p|m|g)(?=$|[\s,.;:()\-?!])/i);
  if (explicitMatch) {
    return normalizeSizeToken(explicitMatch[1]);
  }

  // 2. Tamanhos compostos de múltiplas letras isolados na frase (ex: "RN", "PP", "GG", "XG", "XXG", "XXXG")
  const multiLetterMatch = norm.match(/(?:^|[\s,.;:()\-])(xxxg|xxg|exg|xg|eg|gg|rn\+|rn|pp|xp)(?=$|[\s,.;:()\-?!])/i);
  if (multiLetterMatch) {
    return normalizeSizeToken(multiLetterMatch[1]);
  }

  // 3. Tamanhos de 1 letra ("P", "M", "G") isolados na busca
  // Remove pesos/dosagens ("1g", "75g", "500mg", "10ml"), vitaminas ("vitamina d") e "p/" ("para")
  const cleanWithoutUnits = norm
    .replace(/\b\d+\s*unx\s*\d+\s*g\b/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|kg|g|ml|l|m|un|und|unid|cpr|comp|cps)\b/gi, " ")
    .replace(/\b(?:vitamina|vit|complexo|hepatite|tipo|classe|fator|grup[oa])\s+[a-z]\b/gi, " ")
    .replace(/\bp\s*\/\s*(?!m\b|g\b)/gi, " ");

  const singleLetterMatch = cleanWithoutUnits.match(/(?:^|[\s,.;:()\-])(p|m|g)(?=$|[\s,.;:()\-?!])/i);
  if (singleLetterMatch) {
    return normalizeSizeToken(singleLetterMatch[1]);
  }

  return null;
}

/**
 * Extrai rigorosamente os tokens de tamanho reais presentes no nome de cadastro do produto no ERP.
 * Evita que letras soltas como "G" ou "M" deem match em palavras como "JUMBO", "MEGA", "GIGA", "HUGGIES", "PAMPERS" ou "75G".
 */
export function extractSizesFromProduct(product: any): string[] {
  if (!product) return [];
  const rawText = `${product.name || ""} ${product.variant_attribute || ""}`;
  if (!rawText.trim()) return [];

  // 1. Remove pesos, medidas, dosagens, quantidades e códigos de promoção (ex: 75G, 500MG, 60UNX5G, 22UN, C/80, L4P3, LV4 PG3)
  const cleaned = rawText
    .replace(/\b\d+\s*UNX\s*\d+\s*G\b/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:MG|MCG|KG|G|ML|L|UN|UND|UNID|UNIDADES|CPR|COMP|CPS|UI)\b/gi, " ")
    .replace(/\b(?:LV?\d+\s*PG?\d+)\b/gi, " ")
    .replace(/\bC\s*\/\s*\d+(?:\s*UND|\s*UN)?\b/gi, " ")
    .replace(/\bP\s*\/\s*(?!M\b|G\b)/gi, " ");

  const sizes = new Set<string>();

  // 2. Verifica tamanhos duplos (ex: P/M, G/XG, G/GG)
  const dualMatches = cleaned.matchAll(/\b(RN|PP|P|M|G|GG|XG)\s*\/\s*(PP|P|M|G|GG|XG|XXG)\b/gi);
  for (const dm of dualMatches) {
    sizes.add(normalizeSizeToken(dm[1]));
    sizes.add(normalizeSizeToken(dm[2]));
  }

  // 3. Verifica prefixos explícitos de tamanho (ex: TAM G, TAMANHO G, T-XXG, T- XXXG)
  const explicitMatches = cleaned.matchAll(/\b(?:TAMANHO|TAM\.?|T\s*-)\s*(XXXG|XXG|EXG|XG|EG|GG|RN\+|RN|PP|XP|P|M|G)(?=$|[\s)\-/.,])/gi);
  for (const em of explicitMatches) {
    sizes.add(normalizeSizeToken(em[1]));
  }

  // 4. Verifica tokens de tamanho isolados no nome do produto (separados por espaços, hífens ou parênteses)
  // Ex: "FRA BABYSEC ULTRA JUMBO G 22UN", "FRALDA PAMPERS (M)", "FRALDAS ... C/280UND G"
  const tokenMatches = cleaned.matchAll(/(?:^|[\s(\-/])(XXXG|XXG|EXG|XG|EG|GG|RN\+|RN|PP|XP|P|M|G)(?=$|[\s)\-/.,])/gi);
  for (const tm of tokenMatches) {
    sizes.add(normalizeSizeToken(tm[1]));
  }

  return Array.from(sizes);
}

/**
 * Valida com precisão estrita se o produto corresponde ao tamanho solicitado pelo cliente.
 * - Regra para o tamanho G: exige o token isolado G (ex: " G ", "TAM G", "TAMANHO G", "(G)")
 *   e NUNCA permite que um produto de tamanho M (ex: "JUMBO M") ou XG/XXG/P seja incluído.
 */
export function productMatchesSize(product: any, requestedSize: string | null): boolean {
  if (!requestedSize) return true;
  const target = normalizeSizeToken(requestedSize);
  const prodSizes = extractSizesFromProduct(product);

  if (prodSizes.length === 0) return false;

  // Regra estrita anti-mistura M vs G: se o cliente pediu G e o produto tem tamanho M (sem ser tamanho duplo M/G), bloqueia imediatamente
  const rawName = String(product?.name || "");
  if (target === "G" && prodSizes.includes("M") && !/\b(?:M\s*\/\s*G|G\s*\/\s*M)\b/i.test(rawName)) {
    return false;
  }
  if (target === "M" && prodSizes.includes("G") && !/\b(?:M\s*\/\s*G|G\s*\/\s*M)\b/i.test(rawName)) {
    return false;
  }

  return prodSizes.includes(target);
}

/**
 * Garante que qualquer link de loja/produto esteja estritamente em uma linha isolada,
 * com quebras de linha antes e depois, sem prefixos colados (como "👉 http..."),
 * permitindo que a Evolution API e o WhatsApp identifiquem a URL e gerem o Link Preview com thumbnail.
 */
export function isolateUrlsInText(text: string): string {
  if (!text || typeof text !== "string") return text;
  return text
    .replace(/([\t ]*(?:👉|🔗|🛒|🛍️|🌐)[\t ]*)?(https?:\/\/[^\s)]+)/gi, (match, emojiPrefix, rawUrl) => {
      let url = rawUrl.trim();
      let trailingPunct = "";
      if (/[.,;!]$/.test(url)) {
        trailingPunct = url.slice(-1);
        url = url.slice(0, -1);
      }
      const prefix = emojiPrefix && emojiPrefix.trim() ? `${emojiPrefix.trim()}\n\n` : "";
      return `\n\n${prefix}${url}\n\n${trailingPunct}`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Converte formatação Markdown padrão para a sintaxe nativa do WhatsApp:
 * - Converte `**texto**` ou `***texto***` para `*texto*`
 * - Garante que os asteriscos fiquem colados na palavra sem espaços internos (ex: `* texto *` vira `*texto*`)
 * - Remove asteriscos duplos residuais que possam poluir a mensagem
 */
export function formatToWhatsAppMarkdown(text: string): string {
  if (!text || typeof text !== "string") return "";

  let res = text;

  // 1. Converte negrito Markdown duplo ou triplo (**texto** / ***texto***) para negrito WhatsApp (*texto*) sem espaços internos
  res = res.replace(/\*{2,3}[ \t]*([^*\n]+?)[ \t]*\*{2,3}/g, (_match, inner) => `*${String(inner).trim()}*`);

  // 2. Garante que qualquer negrito simples (* texto *) não tenha espaços internos colados no asterisco,
  // consumindo cada par (abertura + fechamento) atomicamente para nunca afetar o texto entre dois negritos
  res = res.replace(/(^|[\s([{"'])\*[ \t]*([^*\n]+?)[ \t]*\*(?=$|[\s.,;:!?)}\]'"])/gm, (_match, prefix, inner) => {
    return `${prefix}*${String(inner).trim()}*`;
  });

  // 3. Remove asteriscos duplos residuais
  res = res.replace(/\*{2,}/g, "*");

  return res;
}

/**
 * Detecta se o cliente pediu expressamente o link, catálogo ou site da loja no chat
 */
export function isLinkExplicitlyRequested(message: string): boolean {
  if (!message || typeof message !== "string") return false;
  return /(?:manda|mande|envia|envie|passa|passe|cade|cadê|qual|onde)\s+(?:o\s+|o\s+nosso\s+)?(?:link|site|catalogo|catálogo|loja|link da loja)|(?:link|site|catalogo|catálogo)\s+da\s+loja|tem\s+(?:site|link|catálogo|catalogo)|quero\s+(?:o\s+)?link/i.test(message);
}

// Controle de taxa para o envio do balão com Link Preview da loja (/s/:slug):
// Evita flood do card com a logo da farmácia em mensagens consecutivas (trava de 10 minutos)
const conversationLastStoreLinkSent = new Map<string, number>();

export function recordStoreLinkSent(conversationId: string, phone?: string | null): void {
  const now = Date.now();
  if (conversationId) conversationLastStoreLinkSent.set(conversationId, now);
  if (phone) {
    const clean = phone.replace(/\D/g, "");
    if (clean) conversationLastStoreLinkSent.set(clean, now);
  }
}

export function wasStoreLinkSentRecently(conversationId: string, phone?: string | null, windowMs: number = 10 * 60 * 1000): boolean {
  const now = Date.now();
  const cTime = conversationId ? conversationLastStoreLinkSent.get(conversationId) : undefined;
  if (cTime && now - cTime < windowMs) return true;
  if (phone) {
    const clean = phone.replace(/\D/g, "");
    const pTime = clean ? conversationLastStoreLinkSent.get(clean) : undefined;
    if (pTime && now - pTime < windowMs) return true;
  }
  return false;
}

/**
 * Remove interjeições e conversas da query de busca antes de consultar o estoque:
 * ("ah", "show", "bom dia", "boa noite", "tem", "quero", "qual", "preço", "valor", "de", "da", "do", "ai", "aí", etc.)
 */
export function cleanSearchInterjections(rawQuery: string): { cleaned: string; terms: string[] } {
  if (!rawQuery || typeof rawQuery !== "string") return { cleaned: "", terms: [] };

  let text = rawQuery
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove acentos
    .trim();

  // Remove saudações e frases completas comuns
  text = text
    .replace(/\b(bom dia|boa tarde|boa noite|por favor|por gentileza|obrigado|obrigada|valeu|show de bola)\b/gi, " ")
    .replace(/\b(tem ai|tem aí|voces tem|voce tem|vc tem|vcs tem)\b/gi, " ");

  // Palavras conversacionais e interjeições para ignorar na busca
  const INTERJECTIONS = new Set([
    "ah", "show", "tem", "temos", "ter", "tinha", "quero", "queria", "gostaria",
    "preciso", "qual", "quais", "preco", "precos", "valor", "valores", "quanto",
    "custa", "de", "da", "do", "dos", "das", "em", "na", "no", "nas", "nos",
    "ai", "aqui", "pra", "para", "com", "sem", "ola", "oi", "opa", "e",
    "voce", "voces", "vc", "vcs", "blz", "beleza", "favor", "dia", "tarde", "noite",
    "bom", "boa", "por", "favor", "uma", "um", "uns", "umas", "esse", "essa", "esses", "essas",
    "tamanho", "tam"
  ]);

  const SINGLE_LETTER_SIZES = new Set(["p", "m", "g"]);

  // Remove caracteres especiais exceto letras, números e hífens
  const tokens = text
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  const meaningfulTerms = tokens.filter(
    t => !INTERJECTIONS.has(t) && (t.length >= 2 || SINGLE_LETTER_SIZES.has(t))
  );

  // Se o filtro removeu tudo (ex: usuário só digitou "tem"), preserva tokens com mais de 2 letras
  const finalTerms = meaningfulTerms.length > 0
    ? meaningfulTerms
    : tokens.filter(t => t.length >= 2 || SINGLE_LETTER_SIZES.has(t));

  return {
    cleaned: finalTerms.join(" "),
    terms: finalTerms
  };
}

/**
 * Dicionário farmacêutico de expansão e abreviações de ERPs de farmácia:
 * Mapeia termos comuns e suas abreviações frequentes em cadastros de produtos
 */
export const PHARMA_EXPANSIONS: Record<string, string[]> = {
  fralda: ["fralda", "fraldas", "fra", "fr"],
  fraldas: ["fralda", "fraldas", "fra", "fr"],
  fra: ["fralda", "fraldas", "fra", "fr"],
  fr: ["fralda", "fraldas", "fra", "fr"],
  comprimido: ["comprimido", "comprimidos", "cpr", "comp", "cp", "cpl"],
  comprimidos: ["comprimido", "comprimidos", "cpr", "comp", "cp", "cpl"],
  comp: ["comprimido", "comprimidos", "cpr", "comp", "cp", "cpl"],
  cpr: ["comprimido", "comprimidos", "cpr", "comp", "cp", "cpl"],
  cp: ["comprimido", "comprimidos", "cpr", "comp", "cp", "cpl"],
  "creme dental": ["cr dent", "gel dent", "creme dental", "pasta de dente", "pasta dental", "dent"],
  "pasta de dente": ["cr dent", "gel dent", "creme dental", "pasta de dente", "pasta dental", "dent"],
  "pasta dental": ["cr dent", "gel dent", "creme dental", "pasta de dente", "pasta dental", "dent"],
  creme: ["creme", "cr"],
  dental: ["dent", "dental"],
  dent: ["dent", "dental"],
  absorvente: ["absorvente", "absorventes", "abs"],
  absorventes: ["absorvente", "absorventes", "abs"],
  abs: ["absorvente", "absorventes", "abs"],
  pomada: ["pomada", "pomadas", "pom"],
  pomadas: ["pomada", "pomadas", "pom"],
  pom: ["pomada", "pomadas", "pom"],
  xarope: ["xarope", "xaropes", "xpe"],
  xaropes: ["xarope", "xaropes", "xpe"],
  xpe: ["xarope", "xaropes", "xpe"],
  desodorante: ["desodorante", "desodorantes", "desod", "aero", "aerossol", "roll on", "rollon"],
  desodorantes: ["desodorante", "desodorantes", "desod", "aero", "aerossol", "roll on", "rollon"],
  desod: ["desodorante", "desodorantes", "desod", "aero", "aerossol"],
  aero: ["desodorante", "desodorantes", "desod", "aero", "aerossol"],
  sabonete: ["sabonete", "sabonetes", "sab"],
  sabonetes: ["sabonete", "sabonetes", "sab"],
  sab: ["sabonete", "sabonetes", "sab"],
  gotas: ["gotas", "gota", "gts", "sol", "solucao"],
  gota: ["gotas", "gota", "gts", "sol", "solucao"],
  gts: ["gotas", "gota", "gts", "sol", "solucao"],
  solucao: ["solucao", "sol", "gotas", "gts"],
  sol: ["solucao", "sol", "gotas", "gts"],
  dipirona: ["dipirona", "novalgina", "maxalgina", "dipimed", "nevraldor"],
  paracetamol: ["paracetamol", "tylenol"],
  ibuprofeno: ["ibuprofeno", "alivium", "advil"],
  dorflex: ["dorflex", "dorilax", "miosan", "orfenadrina"]
};

/**
 * Separa o texto explicativo da URL para permitir o envio em 2 balões separados no WhatsApp:
 * Balão 1: Texto de atendimento/orientação (sem o link)
 * Balão 2: EXCLUSIVAMENTE a URL pura (para que a Evolution API e o WhatsApp gerem o Link Preview perfeito com a logo da farmácia)
 */
export function extractUrlAndCleanText(text: string, options?: { isHandoff?: boolean }): { mainText: string; url: string | null } {
  if (!text || typeof text !== "string") return { mainText: "", url: null };

  const cleanOrphans = (str: string): string => {
    let res = str
      .replace(/(?:em\s+nossa\s+|nossa\s+)?loja\s+online\s*[:\-–—]?\s*\(\s*\)/gi, "")
      .replace(/Loja Online\s*\(\s*\)/gi, "")
      // Remove âncoras falsas de texto sem URL (ex: "👉 Clique aqui para comprar", "👉 **Clique aqui para comprar**", "👉 Confira aqui na loja")
      .replace(/^[ \t]*(?:👉|🔗|🛒|🛍️)?[ \t]*\*{0,2}[ \t]*(?:Clique aqui para comprar|Confira aqui na loja|Clique aqui|Acesse aqui|Compre aqui|Veja na loja)[ \t]*\*{0,2}[ \t]*$/gim, "")
      .replace(/(?:👉|🔗|🛒|🛍️)[ \t]*\*{0,2}[ \t]*(?:Clique aqui para comprar|Confira aqui na loja|Clique aqui|Acesse aqui|Compre aqui)[ \t]*\*{0,2}/gi, "")
      .replace(/Voc[eê] pode conferir e finalizar a compra diretamente na nossa loja online pelo link abaixo\s*:?/gi, "")
      .replace(/\(\s*\)/g, "")
      .replace(/^\s*(?:👉|🔗|🛒|🛍️|🌐)\s*$/gm, "")
      .replace(/[\t ]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[\t ]+$/gm, "")
      .trim();

    if (!options?.isHandoff) {
      // Se o texto terminou com chamada para o link ou loja (ex: "Para conferir mais detalhes ou aproveitar as promoções, acesse...")
      if (/Para conferir mais detalhes ou aproveitar as promoções/i.test(res)) {
        res = res.replace(
          /Para conferir mais detalhes ou aproveitar as promoções[^\n]*$/i,
          "Para conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:"
        );
      } else {
        // Remove rótulo de loja online órfão no final
        res = res
          .replace(/(?:em\s+nossa\s+|na\s+nossa\s+|nossa\s+)?loja\s+online\s*[:\-–—]?\s*$/gim, "")
          .trim();
        // Se a frase terminou com "acesse", "confira", etc., direciona elegantemente para o link abaixo
        res = res.replace(/(?:acesse|confira|veja)\s*[:\-–—]?\s*$/i, "acesse o link abaixo 👇:");
      }
    }

    return res.trim();
  };

  const urlMatch = text.match(/(https?:\/\/[^\s)]+)/i);
  if (!urlMatch) {
    return { mainText: cleanOrphans(text), url: null };
  }

  let rawUrl = urlMatch[1].trim();
  if (/[.,;!]$/.test(rawUrl)) {
    rawUrl = rawUrl.slice(0, -1);
  }

  // Remove a URL e marcadores/emojis associados diretamente
  let mainText = text
    .replace(/(?:[\t ]*(?:👉|🔗|🛒|🛍️|🌐)[\t ]*)?(https?:\/\/[^\s)]+)/gi, "");

  mainText = cleanOrphans(mainText);

  return { mainText, url: rawUrl };
}

/**
 * Garante que a URL da loja ou do produto utilize a rota dedicada de Open Graph com redirecionamento (/s/:slug?v=9)
 * forçando os servidores do WhatsApp e da Evolution API a descartarem o preview antigo em cache
 * e renderizarem imediatamente a logo oficial da drogaria (og:image).
 * Exemplo: https://www.farmaflow.online/s/drogaria-esplendido?v=9
 */
export function ensureStoreUrlCacheBuster(rawUrl: string, version: string | number = "9"): string {
  if (!rawUrl || typeof rawUrl !== "string") {
    return `https://www.farmaflow.online/s/drogaria-esplendido?v=${version}`;
  }
  const trimmed = rawUrl.trim();

  // Se a URL for da Drogaria Explendido (subdomínio drogaria-esplendido, slug ou já no formato /s/)
  if (
    trimmed.includes("drogaria-esplendido") ||
    trimmed.includes("drogaria-explendido") ||
    trimmed.includes("nosso-catalogo") ||
    trimmed.includes("/s/drogaria")
  ) {
    return `https://www.farmaflow.online/s/drogaria-esplendido?v=${version}`;
  }

  // Se for qualquer URL de subdomínio da Farmaflow (ex: https://farmacia-x.farmaflow.online)
  const farmaflowMatch = trimmed.match(/^https?:\/\/([a-z0-9-]+)\.farmaflow\.online(?:\/|$|\?)/i);
  if (farmaflowMatch && farmaflowMatch[1] && farmaflowMatch[1] !== "www" && farmaflowMatch[1] !== "app") {
    const slug = farmaflowMatch[1];
    return `https://www.farmaflow.online/s/${slug}?v=${version}`;
  }

  // Se já for uma URL /s/:slug
  const shareMatch = trimmed.match(/^https?:\/\/(?:www\.)?farmaflow\.online\/s\/([a-z0-9-]+)/i);
  if (shareMatch && shareMatch[1]) {
    return `https://www.farmaflow.online/s/${shareMatch[1]}?v=${version}`;
  }

  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return trimmed;
  try {
    const u = new URL(trimmed);
    u.searchParams.set("ref", "wpp");
    u.searchParams.set("v", String(version));
    return u.toString();
  } catch (_) {
    let clean = trimmed.replace(/([?&])ref=[^&]*/g, "").replace(/([?&])v=[^&]*/g, "");
    clean = clean.replace(/[?&]+$/, "");
    if (!clean.includes("/", 8)) {
      clean = `${clean}/`;
    }
    const sep = clean.includes("?") ? "&" : "?";
    return `${clean}${sep}ref=wpp&v=${version}`;
  }
}

export interface ChosenProductDetails {
  isChoice: boolean;
  productName: string;
  priceFormatted: string;
  directProductUrl: string;
  productId?: string;
  matchedOption?: any;
}

/**
 * Identifica com precisão o produto escolhido pelo cliente no histórico recente
 * e gera o link direto do produto na loja online para conclusão imediata.
 */
export async function resolveCustomerChosenProduct(
  incomingMessage: string,
  history: Array<{ role: string; content: string }>,
  tenantIds: string[],
  storeLink: string
): Promise<ChosenProductDetails | null> {
  const choiceCheck = detectCustomerChoiceIntent(incomingMessage, history);
  if (!choiceCheck.isChoice) return null;

  // 1. Procurar na história a última mensagem do bot que apresentou opções ao cliente
  const lastBotMsg = history.slice().reverse().find(m => m.role === "assistant" || m.role === "model");
  const optionsText = lastBotMsg?.content || "";

  // 2. Extrair opções numeradas ou listadas (ex: "1️⃣ Germed 20ml (500mg/ml) - R$ 7,49")
  const lines = optionsText.split("\n");
  const options: Array<{ idx: number; name: string; price: string; rawLine: string }> = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(/^(?:([1-9])(?:️⃣|⃣|\.|\)|\s*[-–])\s*)(.+)/u);
    if (m) {
      const idx = parseInt(m[1], 10);
      const rest = m[2].trim();
      const priceMatch = rest.match(/R\$\s*([0-9]+[.,][0-9]{2})/i);
      const price = priceMatch ? priceMatch[1].replace(".", ",") : "";
      let cleanName = rest
        .replace(/⭐\s*Mais\s*econômica/gi, "")
        .replace(/⭐\s*Mais\s*economica/gi, "")
        .replace(/-?\s*R\$\s*[0-9]+[.,][0-9]{2}.*/i, "")
        .trim();
      options.push({ idx, name: cleanName, price, rawLine: trimmed });
    }
  }

  // 3. Identificar qual opção foi escolhida pelo cliente
  let matchedOption: { idx: number; name: string; price: string; rawLine: string } | null = null;
  const norm = incomingMessage.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Por número ou ordinal (ex: "1", "o número 2", "a primeira", "opção 3")
  const numMatch = norm.match(/\b(?:numero|opcao|n[°ºo]?|o|a)?\s*([1-9])\b/i);
  if (numMatch) {
    const idx = parseInt(numMatch[1], 10);
    matchedOption = options.find(o => o.idx === idx) || null;
  }
  if (!matchedOption && /\b(primeir[ao]|1[aªoº])\b/i.test(norm)) matchedOption = options.find(o => o.idx === 1) || null;
  if (!matchedOption && /\b(segund[ao]|2[aªoº])\b/i.test(norm)) matchedOption = options.find(o => o.idx === 2) || null;
  if (!matchedOption && /\b(terceir[ao]|3[aªoº])\b/i.test(norm)) matchedOption = options.find(o => o.idx === 3) || null;
  if (!matchedOption && /\b(quart[ao]|4[aªoº])\b/i.test(norm)) matchedOption = options.find(o => o.idx === 4) || null;
  if (!matchedOption && /\b(quint[ao]|5[aªoº])\b/i.test(norm)) matchedOption = options.find(o => o.idx === 5) || null;

  // Por valor monetário mencionado (ex: "essa de 5,99", "o de 7,49")
  if (!matchedOption) {
    const priceMatch = norm.match(/([0-9]+[.,][0-9]{2})/);
    if (priceMatch) {
      const pStr = priceMatch[1].replace(".", ",");
      matchedOption = options.find(o => o.price === pStr) || null;
    }
  }

  // Por critério econômico ("a mais barata", "mais econômica", "em conta")
  if (!matchedOption && /\b(mais\s+barat[ao]|mais\s+economic[ao]|em\s+conta)\b/i.test(norm)) {
    matchedOption = options[0] || null;
  }

  // Por marca ou palavra-chave mencionada (ex: "vou querer a dipimed", "quero a germed", "a medley", "ems")
  if (!matchedOption && options.length > 0) {
    for (const opt of options) {
      const optNorm = opt.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const words = optNorm.split(/[\s()\-/,]+/).filter(w => w.length >= 3 && !["comprimidos", "gotas", "solucao"].includes(w));
      for (const w of words) {
        if (norm.includes(w)) {
          matchedOption = opt;
          break;
        }
      }
      if (matchedOption) break;
    }
  }

  // Se o cliente usou demonstrativo ("quero essa", "pode ser essa", "vou levar") sem especificar número
  if (!matchedOption && options.length > 0) {
    matchedOption = options[0];
  }

  // 4. Localizar o produto correspondente no banco de dados da farmácia
  let chosenName = matchedOption?.name || "";
  let chosenPrice = matchedOption?.price || "";
  let dbProduct: any = null;

  // Identificar termo de busca para localizar o produto no DB
  let searchWord = "";
  if (matchedOption) {
    const tokens = matchedOption.name.split(/[\s()\-/,]+/).filter(w => w.length >= 3);
    searchWord = tokens[0] || matchedOption.name;
  } else {
    // Tenta extrair a marca/item mencionado diretamente na mensagem (ex: "vou querer a dipimed" -> "dipimed")
    searchWord = norm
      .replace(/\b(vou\s+(querer|levar|ficar|comprar|pegar)|quero|pode\s+ser|adiciona|separa|prefiro|a|o|da|do|de|essa|esse|esta|este)\b/g, " ")
      .trim()
      .split(/\s+/)[0] || "";
  }

  const effectiveTenantIds = tenantIds.length > 0 ? tenantIds : ["nosso-catalogo"];

  if (searchWord && searchWord.length >= 2) {
    try {
      const { data: prods } = await supabaseAdmin
        .from("products")
        .select("id, name, price, stock, presentation, manufacturer, grouping_slug")
        .in("tenant_id", effectiveTenantIds)
        .gt("price", 0)
        .gt("stock", 0)
        .or(`name.ilike.%${searchWord}%,manufacturer.ilike.%${searchWord}%`)
        .order("stock", { ascending: false })
        .limit(25);

      if (prods && prods.length > 0) {
        // Se tiver preço conhecido, buscar produto com preço exato ou mais próximo
        if (chosenPrice) {
          const pNum = parseFloat(chosenPrice.replace(",", "."));
          const matchPrice = prods.find(p => Math.abs(Number(p.price) - pNum) < 0.05);
          if (matchPrice) dbProduct = matchPrice;
        }

        // Se a opção contiver "20ml" ou "10ml", filtrar
        if (!dbProduct && chosenName) {
          const volMatch = chosenName.match(/\b(\d+ml)\b/i);
          if (volMatch) {
            const vol = volMatch[1].toLowerCase();
            const matchVol = prods.find(p => `${p.name} ${p.presentation}`.toLowerCase().includes(vol));
            if (matchVol) dbProduct = matchVol;
          }
        }

        if (!dbProduct) {
          dbProduct = prods[0];
        }
      }
    } catch (e: any) {
      console.warn("[AiAgentService] Erro ao buscar produto escolhido no banco:", e.message);
    }
  }

  // 5. Construir o Link Direto e Dados Finais do Produto
  const cleanStoreUrl = (storeLink || "https://farmaflow.online").replace(/\/+$/, "");
  let directProductUrl = "";

  if (dbProduct && (dbProduct.grouping_slug || dbProduct.slug || dbProduct.id)) {
    const slugOrId = dbProduct.slug || dbProduct.grouping_slug || dbProduct.id;
    directProductUrl = ensureStoreUrlCacheBuster(`${cleanStoreUrl}/produto/${slugOrId}`);
    if (!chosenName) {
      chosenName = formatMedicineLabel(dbProduct) || dbProduct.name;
    }
    if (!chosenPrice && dbProduct.price) {
      chosenPrice = Number(dbProduct.price).toFixed(2).replace(".", ",");
    }
  } else {
    const term = chosenName || searchWord || incomingMessage.trim();
    directProductUrl = ensureStoreUrlCacheBuster(`${cleanStoreUrl}/?busca=${encodeURIComponent(term)}`);
  }

  if (!chosenName) chosenName = "Medicamento Selecionado";
  if (!chosenPrice) chosenPrice = "Consulte na loja";

  return {
    isChoice: true,
    productName: chosenName,
    priceFormatted: chosenPrice,
    directProductUrl,
    productId: dbProduct?.id,
    matchedOption
  };
}

export class AiAgentService {
  private static instance: AiAgentService;

  private constructor() {}

  public static getInstance(): AiAgentService {
    if (!AiAgentService.instance) {
      AiAgentService.instance = new AiAgentService();
    }
    return AiAgentService.instance;
  }

  /**
   * Valida se a farmácia tem autorização no Super Admin para usar o módulo de IA.
   * Realiza resolução ultra-robusta de tenant via whatsapp_instances, ID direto, slug ou rede.
   */
  public async verifyTenantAuthorization(
    tenantId: string,
    options?: { allowCopilotOnly?: boolean }
  ): Promise<any> {
    if (!tenantId) {
      throw new Error("ID da drogaria não informado.");
    }

    const rawId = String(tenantId).trim();
    const sanitizedId = rawId
      .replace(/^store_/, '')
      .replace(/^inbox_/, '')
      .replace(/^tenant_/, '');
    const dashId = sanitizedId.replace(/_/g, '-');
    const underId = sanitizedId.replace(/-/g, '_');

    let tenant: any = null;

    // 1. Busca Direta por ID na tabela tenants (ex: "maxima-popular", "maxima-popular-filial-unamar")
    try {
      const { data: directById } = await supabaseAdmin
        .from("tenants")
        .select("*")
        .eq("id", rawId)
        .maybeSingle();

      if (directById) {
        tenant = directById;
      } else if (sanitizedId !== rawId) {
        const { data: directBySanitizedId } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", sanitizedId)
          .maybeSingle();
        if (directBySanitizedId) tenant = directBySanitizedId;
      } else if (dashId !== rawId) {
        const { data: directByDash } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .eq("id", dashId)
          .maybeSingle();
        if (directByDash) tenant = directByDash;
      }
    } catch (idErr: any) {
      console.warn("[AiAgentService] Aviso na busca direta por ID em tenants:", idErr.message);
    }

    // 2. Busca estrita na tabela whatsapp_instances pelo instance_name ou store_id exato da instância
    if (!tenant) {
      try {
        const { data: inst } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("store_id, instance_name")
          .or(`instance_name.ilike.${rawId},instance_name.ilike.${sanitizedId},instance_name.ilike.${dashId},store_id.eq.${rawId},store_id.eq.${sanitizedId},store_id.eq.${dashId}`)
          .limit(1)
          .maybeSingle();

        if (inst?.store_id) {
          const targetStoreId = String(inst.store_id).trim();
          const cleanTarget = targetStoreId.replace(/^store_/, '').replace(/^inbox_/, '');
          const cleanTargetDash = cleanTarget.replace(/_/g, '-');

          const { data: t } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .or(`id.eq.${targetStoreId},id.eq.${cleanTarget},id.eq.${cleanTargetDash},slug.eq.${targetStoreId},slug.eq.${cleanTarget}`)
            .limit(1)
            .maybeSingle();

          if (t) {
            tenant = t;
          } else {
            // Se o registro não estiver na tabela tenants, cria objeto isolado com o store_id estrito da instância
            tenant = { id: targetStoreId, name: targetStoreId, slug: cleanTarget };
          }
        }
      } catch (instErr: any) {
        console.warn("[AiAgentService] Aviso ao consultar whatsapp_instances:", instErr.message);
      }
    }

    // 3. Busca por Slug ou Nome (Exato / Ilike estrito da própria unidade)
    if (!tenant) {
      try {
        const { data: matchSlugOrName } = await supabaseAdmin
          .from("tenants")
          .select("*")
          .or(`slug.ilike.${sanitizedId},slug.ilike.${rawId},slug.ilike.${dashId},name.ilike.${sanitizedId},name.ilike.${rawId}`)
          .limit(1)
          .maybeSingle();

        if (matchSlugOrName) {
          tenant = matchSlugOrName;
        }
      } catch (slugErr: any) {
        console.warn("[AiAgentService] Aviso na busca por slug/name em tenants:", slugErr.message);
      }
    }

    // 4. Se não encontrar nenhuma drogaria vinculada a este identificador/instância, NÃO RECORRE A MATRIZ OU OUTRAS UNIDADES
    if (!tenant) {
      console.error(`[AiAgentService] ❌ Nenhuma drogaria encontrada no banco de dados para a instância ou identificador "${tenantId}". Disparo cruzado prevenido com sucesso.`);
      throw new Error(`MÓDULO_NÃO_AUTORIZADO: Nenhuma drogaria encontrada no banco de dados para a instância "${tenantId}". O atendimento por IA foi suspenso para esta mensagem para evitar disparos duplicados.`);
    }

    // 4. Carregamento 100% Dinâmico das Configurações de IA da Drogaria
    let rawConfig: any = tenant.ai_agent_config || tenant.aiagentconfig;
    if (typeof rawConfig === 'string') {
      try {
        rawConfig = JSON.parse(rawConfig);
      } catch (e) {
        rawConfig = {};
      }
    }
    rawConfig = rawConfig || {};

    const resolvedProvider = rawConfig.provider || (rawConfig.openai_api_key ? 'openai' : 'gemini');
    const resolvedApiKey = (
      rawConfig.apiKey ||
      rawConfig.openai_api_key ||
      rawConfig.api_key ||
      (resolvedProvider === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY)
    )?.trim();

    const isManipulacaoTenant = resolveTenantStoreType(tenant) === "manipulacao";
    const resolvedActive = isManipulacaoTenant
      ? rawConfig.enabled === true
      : (typeof rawConfig.enabled === 'boolean'
          ? rawConfig.enabled
          : typeof rawConfig.active === 'boolean'
            ? rawConfig.active
            : false);

    const resolvedSystemPrompt = isManipulacaoTenant
      ? (isDrugstoreDefaultPrompt(rawConfig.systemPrompt) || isLegacyManipulacaoV1Prompt(rawConfig.systemPrompt)
          ? DEFAULT_MANIPULACAO_PROMPT
          : String(rawConfig.systemPrompt).trim())
      : (rawConfig.systemPrompt || DEFAULT_AI_AGENT_PROMPT);

    const resolvedTransitionMsg = isManipulacaoTenant
      ? (rawConfig.manipulacaoForwardMessage || rawConfig.transitionToHumanMessage || DEFAULT_MANIPULACAO_FORWARD_MESSAGE)
      : ((rawConfig.transitionToHumanMessage && !rawConfig.transitionToHumanMessage.includes("Encaminhei sua dúvida"))
          ? rawConfig.transitionToHumanMessage
          : "Perfeito! Já notifiquei nossa equipe e um dos nossos balconistas vai dar continuidade ao seu atendimento em instantes para finalizar seu pedido.");

    tenant.ai_agent_config = {
      ...rawConfig,
      provider: resolvedProvider,
      model: rawConfig.model || (resolvedProvider === 'openai' ? 'gpt-4o-mini' : 'auto'),
      apiKey: resolvedApiKey,
      openai_api_key: rawConfig.openai_api_key || (resolvedProvider === 'openai' ? resolvedApiKey : undefined),
      systemPrompt: resolvedSystemPrompt,
      fallbackMessage: rawConfig.fallbackMessage || "Desculpe, estou com uma instabilidade momentânea. Um de nossos atendentes humanos responderá sua mensagem em breve!",
      transitionToHumanMessage: resolvedTransitionMsg,
      maxTokens: rawConfig.maxTokens || 500,
      temperature: rawConfig.temperature ?? 0.7,
      maxInteractionsPerSession: rawConfig.maxInteractionsPerSession || 4,
      antiAbuseGuardrailsEnabled: rawConfig.antiAbuseGuardrailsEnabled !== false,
      strictStoreLinkEnforcement: isManipulacaoTenant ? false : (rawConfig.strictStoreLinkEnforcement !== false),
      storeLink: rawConfig.storeLink || tenant.welcome_message_link || (tenant.custom_domain ? `https://${tenant.custom_domain}` : tenant.slug ? `https://${tenant.slug}.farmaflow.online` : `https://${tenant.id}.farmaflow.online`),
      ...(isManipulacaoTenant
        ? { manipulacaoForwardMessage: rawConfig.manipulacaoForwardMessage || DEFAULT_MANIPULACAO_FORWARD_MESSAGE }
        : {}),
      active: resolvedActive,
      enabled: resolvedActive
    };

    console.log(`[AiAgentService] Configurações de IA carregadas dinamicamente para "${tenant.name}" (@${tenant.slug || tenant.id}) - Provedor: ${resolvedProvider}, Ativo: ${resolvedActive}, Chave ativa: ${Boolean(resolvedApiKey)}`);

    const isEnabled =
      tenant.is_ai_agent_enabled === true ||
      tenant.isaiagentenabled === true ||
      Boolean(options?.allowCopilotOnly && tenant.is_ai_copilot_enabled === true);
    if (!isEnabled) {
      const err = new Error("MÓDULO_NÃO_AUTORIZADO: O Agente de IA está desativado para esta drogaria nas configurações do painel.");
      (err as any).statusCode = 403;
      throw err;
    }

    return tenant;
  }

  /**
   * Processa uma mensagem do usuário com o Agente de IA
   */
  public async generateReply(
    tenantId: string,
    incomingMessage: string,
    chatHistory: AiChatMessage[] = [],
    configOverride?: Partial<AiAgentConfig>,
    options?: { sessionTurn?: number }
  ): Promise<AiAgentExecutionResult> {
    // 1. Validação estrita de autorização do tenant no Super Admin
    const tenant = await this.verifyTenantAuthorization(tenantId);

    // 2. Obter configurações do agente
    const dbConfig: AiAgentConfig = tenant.ai_agent_config || tenant.aiagentconfig || {
      active: false,
      provider: 'gemini',
      model: 'auto',
      systemPrompt: DEFAULT_AI_AGENT_PROMPT
    };

    const effectiveConfig: AiAgentConfig = {
      ...dbConfig,
      ...(configOverride || {})
    };

    // Se estiver em modo de execução normal (sem override forçando teste) e o agente estiver desativado
    const isManipForReply = resolveTenantStoreType(tenant) === "manipulacao";
    const isEnabledForReply = isManipForReply
      ? effectiveConfig.enabled === true
      : (typeof effectiveConfig.enabled === "boolean" ? effectiveConfig.enabled : Boolean(effectiveConfig.active));
    if (!configOverride && !isEnabledForReply) {
      throw new Error("O Agente de IA está pausado nas configurações da loja.");
    }

    // 3. Montar link da Loja Online
    let storeLink = effectiveConfig.storeLink || tenant.welcome_message_link || tenant.welcomemessagelink;
    if (!storeLink) {
      if (tenant.custom_domain) {
        storeLink = `https://${tenant.custom_domain.replace(/^https?:\/\//, '')}`;
      } else if (tenant.slug) {
        const cleanSub = tenant.slug.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
        storeLink = `https://${cleanSub}.farmaflow.online`;
      } else {
        storeLink = `https://${tenant.id}.farmaflow.online`;
      }
    }
    // Remover barra final para padronizar parâmetros e adicionar cache-buster
    storeLink = ensureStoreUrlCacheBuster(storeLink.replace(/\/+$/, ''));

    // 4. Detecção Ativa de Prompt Injection e Padrões Abusivos (Proteção de Custos e Tokens)
    const isManipulacao = resolveTenantStoreType(tenant) === "manipulacao";
    const guardrailsEnabled = effectiveConfig.antiAbuseGuardrailsEnabled !== false;
    if (guardrailsEnabled) {
      const abuseCheck = detectAbuseOrPromptInjection(incomingMessage);
      if (abuseCheck.isSuspicious) {
        console.warn(`[AiAgentService] Prompt Injection ou Abuso detectado (${tenantId}):`, abuseCheck.reason);
        const safeReply = isManipulacao
          ? "Vou encaminhar o seu atendimento para uma de nossas atendentes dar continuidade por aqui. Só um instante!"
          : `Olá! Para garantir sua segurança e o melhor suporte sobre nossos produtos e medicamentos, você pode consultar nosso catálogo completo e valores em nossa Webloja:\n👉 ${storeLink}\n\n${effectiveConfig.transitionToHumanMessage || buildHumanizedHandoffMessage(storeLink)}`;
        return {
          reply: safeReply,
          provider: 'guardrails',
          model: 'rule-based-safety',
          storeLinkUsed: storeLink,
          transferredToHuman: true,
          handoffReason: 'SECURITY_INJECTION_DETECTED',
          ...(isManipulacao ? { manipulacaoReadyToRoute: true, triageSummary: `Atendimento encaminhado pelos filtros de segurança.` } : {})
        };
      }
    }

    // 5. Preparar Prompt do Sistema com variáveis
    const storeName = tenant.name || (isManipulacao ? "Nossa Farmácia de Manipulação" : "Nossa Drogaria");
    let basePrompt = effectiveConfig.systemPrompt || (isManipulacao ? DEFAULT_MANIPULACAO_PROMPT : DEFAULT_AI_AGENT_PROMPT);
    if (isManipulacao && (isDrugstoreDefaultPrompt(effectiveConfig.systemPrompt) || isLegacyManipulacaoV1Prompt(effectiveConfig.systemPrompt))) {
      basePrompt = DEFAULT_MANIPULACAO_PROMPT;
    }
    if (!isManipulacao && (basePrompt.includes("Explendido") || basePrompt.includes("Explêndido") || basePrompt.includes("Esplendido"))) {
      basePrompt = DEFAULT_AI_AGENT_PROMPT;
    }
    basePrompt = basePrompt
      .replace(/\{STORE_NAME\}/g, storeName)
      .replace(/\{STORE_LINK\}/g, storeLink)
      .replace(/\{NOME_FARMACIA\}/g, storeName)
      .replace(/\{LINK_LOJA\}/g, storeLink);

    if (isManipulacao) {
      if (!basePrompt.includes("[FINALIZAR_TRIAGEM_MANIPULACAO]")) {
        basePrompt += `\n\n[REGRAS ESTRUTURAIS DO ORQUESTRADOR DE MANIPULAÇÃO]:
- Siga integralmente as instruções acima definidas pela farmácia.
- NUNCA diga que não tem um ativo ou fórmula em estoque (farmácia de manipulação prepara fórmulas personalizadas mediante orçamento da equipe).
- NUNCA mencione catálogo pronto ou links de loja online de drogaria.
- Se o cliente citou apenas o nome de um ativo sem dosagem/quantidade/receita e você ainda estiver perguntando a dosagem, quantidade ou receita, NÃO emita [FINALIZAR_TRIAGEM_MANIPULACAO] ainda.
- Somente quando concluir a triagem (após receita, dosagem/quantidade informadas, cliente sem receita/dúvida de orçamento ou pedido de atendente), escreva apenas uma confirmação curta sem novas perguntas nem frases de transferência e inclua na última linha estes marcadores internos:
[FINALIZAR_TRIAGEM_MANIPULACAO]
RESUMO: <resumo curto em 1 linha da solicitação do cliente>`;
      }
      if (!basePrompt.includes("Os áudios dos clientes são automaticamente transcritos")) {
        basePrompt += `\n\nDIRETRIZ OBRIGATÓRIA PARA ÁUDIOS:\n- Os áudios dos clientes são automaticamente transcritos pelo sistema. Responda sempre em texto de forma breve e educada.`;
      }
    }

    // Garantir que as diretrizes de equivalência farmacêutica e resposta de múltiplas opções estejam sempre presentes e rigorosamente atualizadas (apenas Drogaria)
    const EQUIVALENCE_RULES = `\n\nREGRAS DE EQUIVALÊNCIA FARMACÊUTICA:
- 'DIPIRONA MONO' (Monoidratada) e 'DIPIRONA SODICA' são rigorosamente o mesmo medicamento (Dipirona).
- Maxalgina, Dipimed, Novalgina e Nevraldor são nomes comerciais de Dipirona.
- Frascos de 10ml e 20ml com 'GTS' ou 'SOL' SÃO gotas! NUNCA diga que são "(solução, mas não em gotas)".
- Se o cliente pediu gotas e houver produtos com GTS ou SOL (10ml, 20ml) em estoque, ELE ESTÁ DISPONÍVEL! Diga imediatamente que temos em gotas e NUNCA ofereça comprimidos como alternativa se houver gotas disponíveis.
- Se o cliente pediu 500mg e houver '500MG' ou '500 MG' em qualquer produto da lista (seja MONO ou SODICA), ELE ESTÁ DISPONÍVEL! NUNCA diga que não tem.
- NUNCA liste produtos de 1G ou gotas se o cliente pediu expressamente 500mg em comprimidos e houver 500mg em estoque.
- 'CPR' ou 'COMP' indica comprimidos (ex: 8CPR = 8 comprimidos, 10CPR = 10 comprimidos, 30CPR = 30 comprimidos).
- 'GTS' indica gotas, 'XPE' indica xarope, 'SOL' indica solução oral (gotas), 'EFERV' indica efervescente.
- Siglas finais indicam o laboratório fabricante: EMS, PRATI ou PRTD (Prati-Donaduzzi), NEOQ ou NQ (Neo Química), GERM ou GERMED (Germed), MDLY (Medley), CIMED (Cimed), EURO (Eurofarma), ACHÉ (Aché), SANOFI (Sanofi).

CONCISÃO, LINGUAGEM NATURAL E EMPATIA DE BALCÃO (REGRAS OBRIGATÓRIAS DE RESPOSTA):
- Respostas no WhatsApp devem ser CURTAS, humanizadas e sem enrolação, como um balconista experiente e atencioso.
- CONTEXTO CONTÍNUO: Mantenha sempre o contexto das últimas 15 mensagens da conversa. NUNCA aja como se não tivesse acabado de conversar com o cliente.
- Se o cliente disser "Não achei na loja o medicamento X" (ou que não encontrou no site), NUNCA mande ele voltar para a loja procurar sozinho! Explique com simpatia que às vezes no sistema o nome está abreviado (ex: *DORFLEX 36CPR* - R$ 23,99), confirme que tem em estoque e já pergunte de forma natural: "Quer que eu já deixe uma caixa separada pra você por aqui mesmo ou vai precisar de mais alguma coisa?".
- NUNCA repita em todas as mensagens a frase robótica "Se precisar de mais alguma coisa, é só avisar! 😊".
- NUNCA pergunte "posso enviar o link da loja?" e NUNCA escreva âncoras falsas sem URL como "👉 Clique aqui para comprar" ou "👉 Confira aqui na loja".
- Use EXCLUSIVAMENTE negrito padrão do WhatsApp com 1 asterisco colado na palavra (*texto*), NUNCA use **texto**.
- Quando o produto solicitado estiver disponível:
  * Diga imediatamente que temos disponível ("Temos sim!"). NUNCA diga que não tem se o item constar na lista de produtos.
  * Se houver mais de 3 opções válidas para o tamanho solicitado pelo cliente (ex: fraldas tamanho G com pacotes Jumbo, Premium, Mega, Hiper, Giga), liste as principais opções do mesmo tamanho ordenadas por preço ou quantidade (até 4 ou 5 opções reais do tamanho solicitado, numeradas com 1️⃣, 2️⃣, 3️⃣, 4️⃣, 5️⃣), destacando a primeira com ⭐ Mais econômica, garantindo que o cliente veja a variedade real que a farmácia tem no balcão.
  * FILTRO RIGOROSO DE TAMANHO: NUNCA inclua um produto de tamanho M (ex: JUMBO M) ou de outro tamanho quando o cliente pedir explicitamente o tamanho G!
  * Finalize com uma pergunta curta e natural (ex: "Qual dessas você prefere que eu já deixe separada pra você?").

ESTRUTURA DE RESPOSTA (ATÉ 4 OU 5 OPÇÕES QUANDO HOUVER VARIEDADE NO ESTOQUE):
- Se o cliente pedir dipirona em gotas e tivermos em estoque:
  Exemplo ideal de resposta curta:
  "Temos dipirona em gotas sim! 😊

  1️⃣ *Germed 20ml (500mg/ml)* - R$ 7,49 ⭐ Mais econômica
  2️⃣ *Germed 10ml (500mg/ml)* - R$ 9,14
  3️⃣ *Medley 10ml (500mg/ml)* - R$ 14,55

  Qual dessas você prefere que eu separe pra você?"

- Se o cliente pedir comprimidos (ex: dipirona 500mg ou 1g):
  Exemplo ideal de resposta curta:
  "Temos dipirona disponível nas seguintes opções:

  1️⃣ *EMS (10 comprimidos)* - R$ 4,49 ⭐ Mais econômica
  2️⃣ *Prati-Donaduzzi (10 comprimidos)* - R$ 4,49
  3️⃣ *Medley (10 comprimidos)* - R$ 5,49

  Qual dessas opções você prefere?"

- Se o cliente pediu uma dosagem ou formato que realmente NÃO temos em estoque:
  * Diga educadamente e de forma curta que o formato específico não está disponível no momento e ofereça a alternativa mais próxima.

RECONHECIMENTO DE ESCOLHA DO CLIENTE:
- Se o cliente responder escolhendo uma opção (ex: "vou querer a [marca]", "vou querer essa da ems", "pode ser o número 1", "adiciona a de 4,49", "vou levar a medley", "quero essa", "prefiro a ems"):
  * NUNCA repita a lista de produtos ou alternativas.
  * NÃO apresente novas opções de medicamentos.
  * Confirme de forma acolhedora que já anotou/separou a preferência.
  * Continue atendendo o cliente normalmente. NÃO transfira para atendente humano nem diga que um balconista vai assumir a menos que o cliente solicite expressamente.`;

    if (!isManipulacao) {
      if (basePrompt.includes("REGRAS DE EQUIVALÊNCIA FARMACÊUTICA")) {
        basePrompt = basePrompt.replace(/REGRAS DE EQUIVALÊNCIA FARMACÊUTICA:[\s\S]*?(?=\n\n(?:[0-9]+\.|\bDIRETRIZ\b|\bCANAL\b|\bCATÁLOGO\b|\bPOSTURA\b|$))/i, EQUIVALENCE_RULES.trim());
      } else {
        basePrompt += EQUIVALENCE_RULES;
      }

      const AUDIO_PROMPT_RULE = `\n\nDIRETRIZ OBRIGATÓRIA PARA ÁUDIOS:
- NUNCA diga que não consegue ouvir áudios. Os áudios dos clientes são automaticamente transcritos pelo sistema antes de chegarem a você.
- Responda SEMPRE em TEXTO, de forma concisa, educada e direta (1 a 3 parágrafos), apresentando as opções com valores e o link da loja virtual para fechamento.`;

      if (!basePrompt.includes("Os áudios dos clientes são automaticamente transcritos")) {
        basePrompt += AUDIO_PROMPT_RULE;
      }
    }

    // 5.1 Regras Dinâmicas de Entrega e Taxa por Bairro / KM / Fixa (Drogaria)
    const deliverySettings = tenant?.delivery_settings || tenant?.deliverySettings;
    if (!isManipulacao && deliverySettings && deliverySettings.enabled !== false) {
      const dType = deliverySettings.delivery_fee_type || deliverySettings.type || "fixed";
      if (dType === "neighborhood") {
        const activeNeighs = (deliverySettings.neighborhoods || []).filter((n: any) => n.active !== false);
        const neighsFormatted = activeNeighs.length > 0
          ? activeNeighs.map((n: any) => `- ${n.name}: R$ ${Number(n.fee).toFixed(2).replace('.', ',')}${n.estimated_time ? ` (Previsão: ${n.estimated_time})` : ''}`).join('\n')
          : "Nenhum bairro cadastrado com taxa fixa no momento.";

        const fallbackText = (deliverySettings.defaultNeighborhoodFee && Number(deliverySettings.defaultNeighborhoodFee) > 0)
          ? `Para bairros não cadastrados na lista acima, a taxa padrão de entrega é de R$ ${Number(deliverySettings.defaultNeighborhoodFee).toFixed(2).replace('.', ',')}.`
          : "Bairros não cadastrados na lista acima não são atendidos pela tele-entrega.";

        const freeOrderText = (deliverySettings.minOrderForFreeDelivery && Number(deliverySettings.minOrderForFreeDelivery) > 0)
          ? `Frete grátis em pedidos a partir de R$ ${Number(deliverySettings.minOrderForFreeDelivery).toFixed(2).replace('.', ',')}.`
          : "";

        const neighborhoodDeliveryRule = `\n\nDIRETRIZ OBRIGATÓRIA DE TAXA DE ENTREGA (MODALIDADE POR BAIRRO):
- A drogaria cobra taxa de entrega calculada por BAIRRO (tele-entrega rápida).
${freeOrderText}
- Tabela de bairros atendidos e suas respectivas taxas:
${neighsFormatted}
- ${fallbackText}
- DIRETRIZES OBRIGATÓRIAS AO RESPONDER DÚVIDAS DE FRETE OU ENTREGA:
  * Se o cliente perguntar o valor da taxa de entrega, se entregamos, ou sobre frete, e ele AINDA NÃO tiver informado o nome do bairro: pergunte com simpatia e brevidade: "Qual é o seu bairro para eu conferir a taxa de entrega?".
  * Se o cliente já informou (ou informar) o nome do bairro: consulte a tabela de bairros acima e informe com clareza o valor exato cadastrado no banco para o bairro dele (mencionando o tempo estimado caso haja).
  * Se o bairro informado não constar na tabela: informe a taxa padrão (se houver) ou avise educadamente que não cobrimos essa localidade no momento.
  * Lembre o cliente de que ele pode fechar o pedido por aqui pelo WhatsApp ou diretamente na loja online: {STORE_LINK}`;

        basePrompt += neighborhoodDeliveryRule;
      } else if (dType === "dynamic" || dType === "distance") {
        const freeOrderText = (deliverySettings.minOrderForFreeDelivery && Number(deliverySettings.minOrderForFreeDelivery) > 0)
          ? `Frete grátis em pedidos a partir de R$ ${Number(deliverySettings.minOrderForFreeDelivery).toFixed(2).replace('.', ',')}.`
          : "";
        basePrompt += `\n\nDIRETRIZ DE TAXA DE ENTREGA (POR QUILÔMETRO):
- A taxa de entrega é calculada com base na distância (km) até o endereço do cliente através da nossa loja virtual.
${freeOrderText}`;
      } else {
        const fixedVal = Number(deliverySettings.fee || 0);
        const freeOrderText = (deliverySettings.minOrderForFreeDelivery && Number(deliverySettings.minOrderForFreeDelivery) > 0)
          ? `Frete grátis em pedidos a partir de R$ ${Number(deliverySettings.minOrderForFreeDelivery).toFixed(2).replace('.', ',')}.`
          : "";
        basePrompt += `\n\nDIRETRIZ DE TAXA DE ENTREGA (TAXA FIXA):
- A taxa de tele-entrega é fixa no valor de R$ ${fixedVal.toFixed(2).replace('.', ',')} para toda a cidade atendida.
${freeOrderText}`;
      }
    }

    // 6. Busca contextual aprofundada de produtos no banco de dados real da drogaria (desativada em Manipulação)
    let catalogContext = "";
    const choiceCheck = isManipulacao
      ? { isChoice: false }
      : detectCustomerChoiceIntent(incomingMessage, chatHistory);
    let resolvedChoice: ChosenProductDetails | null = null;

    const tenantIds = Array.from(
      new Set(
        [
          tenantId,
          tenant.id,
          tenant.slug,
          tenant.network_id,
          tenant.networkid
        ].filter(Boolean)
      )
    );

    if (isManipulacao) {
      catalogContext = "";
    } else if (choiceCheck.isChoice) {
      resolvedChoice = await resolveCustomerChosenProduct(
        incomingMessage,
        chatHistory,
        tenantIds.length > 0 ? tenantIds : [tenant.id || tenantId],
        storeLink
      );

      const chosenMsg = resolvedChoice
        ? buildProductHandoffMessage(resolvedChoice.productName, resolvedChoice.priceFormatted, resolvedChoice.directProductUrl)
        : buildHumanizedHandoffMessage(storeLink);

      catalogContext = `\n\n[AVISO CRÍTICO DO SISTEMA - ESCOLHA DO CLIENTE DETECTADA]:
O cliente escolheu uma opção ou demonstrou intenção de compra ("${incomingMessage}").
- NUNCA repita a lista de produtos ou opções.
- NÃO apresente novas opções de medicamentos.
- Envie exatamente a seguinte resposta oficial de conclusão com link direto e transbordo:
${chosenMsg}
[TRANSFERIR_ATENDIMENTO]`;
    } else {
      const searchTerms = extractKeywordsAndIntents(incomingMessage);
      const primarySearchTerm = searchTerms[0] || incomingMessage.trim().split(/\s+/)[0] || "";

      // Se a mensagem atual menciona apenas o tamanho (ex: "E tamanho G?", "Tem tam G?") sem repetir a marca/produto,
      // recupera o produto/marca da última mensagem do histórico para manter precisão absoluta
      let effectiveSearchQuery = incomingMessage;
      const incomingSize = extractProductSize(incomingMessage);
      if (incomingSize && searchTerms.filter(t => !["tamanho", "tam", "fralda", "fraldas"].includes(t)).length === 0 && chatHistory.length > 0) {
        const recentText = chatHistory.slice(-4).map(m => m.content || "").join(" ");
        const recentBrandMatch = recentText.match(/\b(babysec|pampers|huggies|mamypoko|pompom|cremer|looping|hipopo|bigfral|tena|cotidian|geriatex|turma da monica|fralda|fraldas)\b/i);
        if (recentBrandMatch) {
          effectiveSearchQuery = `fralda ${recentBrandMatch[1]} tamanho ${incomingSize}`;
        }
      }

      try {
        const matchedProducts = await this.searchProductsInDb(
          tenantIds.length > 0 ? tenantIds : [tenant.id || tenantId],
          effectiveSearchQuery,
          5
        );
        const validMatched = (matchedProducts || []).filter((p: any) => Number(p.price) > 0 && Number(p.stock ?? 1) > 0);
        if (validMatched.length > 0) {
          const displayProducts = validMatched.slice(0, 5);
          const recHints = await this.buildSmartProductRecommendations(
            tenantIds.length > 0 ? tenantIds : [tenant.id || tenantId],
            displayProducts[0]
          );

          let extraRecBlock = "";
          if (recHints.siblingVariations.length > 0) {
            extraRecBlock +=
              "\n\n[OUTROS TAMANHOS / VARIAÇÕES DA MESMA LINHA EM ESTOQUE]:\n" +
              recHints.siblingVariations
                .map(
                  (v: any) =>
                    `- ${v.sizeLabel}: ${v.product.name} — R$ ${(Number(v.product.price) || 0).toFixed(2)} (Estoque: ${v.product.stock} un)`
                )
                .join("\n");
          }
          if (recHints.complementaryItems.length > 0) {
            extraRecBlock +=
              "\n\n[SUGESTÕES COMPLEMENTARES / IMPULSO PERMITIDAS (NÃO CONTROLADOS)]:\n" +
              recHints.complementaryItems
                .map(
                  (s: any) =>
                    `- ${s.name} — R$ ${(Number(s.price) || 0).toFixed(2)} [${s._suggestionReason || s.suggestionBadge || "Complementar"}] (Estoque: ${s.stock} un)`
                )
                .join("\n");
          }

          catalogContext = "\n\n[CATÁLOGO EM TEMPO REAL - PRODUTOS ENCONTRADOS NO BANCO DE DADOS DA DROGARIA]:\n" +
            displayProducts.map((p, idx) => {
              const preco = (Number(p.price) || 0).toFixed(2);
              const linkProd = `${storeLink}?produto=${p.id}`;
              const statusEstoque = p.stock > 0 ? `Disponível (${p.stock} un)` : 'Temporariamente Esgotado';
              const tarja = p.requires_prescription ? 'Exige Receita Médica' : 'Venda Livre';
              const label = formatMedicineLabel(p);
              const promoTag = getProductPromotionTag(p);
              return `${idx + 1}. ${label} [Cadastro: ${p.name}] - R$ ${preco}${promoTag} [Estoque: ${statusEstoque} | ${tarja}] (Link: ${linkProd})`;
            }).join("\n") +
            extraRecBlock +
            `\n\nDIRETRIZ ESTRITA DE CONCISÃO E TOM DE BALCONISTA HUMANO:
- Respostas no WhatsApp devem ser CURTAS, naturais, empáticas e sem enrolação.
- Se o cliente disse que "não achou na loja" (ex: "Não achei na loja o medicamento X"), NÃO mande ele voltar para a loja procurar sozinho! Explique com simpatia que às vezes no sistema o nome está abreviado (ex: *${displayProducts[0]?.name || 'PRODUTO'}* - R$ ${(Number(displayProducts[0]?.price) || 0).toFixed(2).replace('.', ',')}), confirme que temos em estoque e já pergunte de forma natural: "Quer que eu já deixe uma caixa separada pra você por aqui mesmo ou vai precisar de mais alguma coisa?".
- NUNCA pergunte "posso enviar o link da loja?" e NUNCA escreva textos sem URL como "👉 Clique aqui para comprar" ou "👉 Confira aqui na loja".
- NUNCA repita em todas as mensagens a frase robótica "Se precisar de mais alguma coisa, é só avisar! 😊".
- PROMOÇÕES E OFERTAS: Quando houver produto com promoção ativa indicada por [OFERTA: ...], DESTAQUE a promoção com entusiasmo na mensagem do WhatsApp.
- EXIBIÇÃO COMPLETA DO ESTOQUE POR TAMANHO: Liste as opções encontradas acima (até 4 ou 5 opções quando houver variedade do tamanho solicitado, numeradas com 1️⃣, 2️⃣, 3️⃣, 4️⃣, 5️⃣) com Marca/Apresentação em negrito simples do WhatsApp (*Nome*) e R$ Preço, destacando a primeira com ⭐ Mais econômica. NUNCA inclua produtos de tamanho diferente do solicitado na lista principal (ex: nunca liste tamanho M se o cliente pediu G). Só mencione os [OUTROS TAMANHOS / VARIAÇÕES DA MESMA LINHA EM ESTOQUE] se o cliente perguntar sobre outros tamanhos ou se o tamanho desejado estiver esgotado/com estoque baixo.
- CROSS-SELL NATURAL: Quando fizer sentido no fechamento da resposta, você pode sugerir de forma leve e natural 1 ou 2 itens da lista [SUGESTÕES COMPLEMENTARES / IMPULSO PERMITIDAS] (ex: lenço umedecido ou pomada junto com fralda, condicionador junto com shampoo). NUNCA sugira medicamentos controlados.
- Se o cliente pediu gotas, frascos com 'GTS' ou 'SOL' (10ml, 20ml) como Maxalgina, Germed, Medley SÃO gotas! NUNCA ofereça comprimidos se houver gotas disponíveis.`;
        } else if (searchTerms.length > 0) {
          catalogContext = `\n\n[CATÁLOGO EM TEMPO REAL]:
Nenhum produto com esses termos exatos foi localizado em estoque no banco de dados local.
- REGRA CRÍTICA: NÃO invente preços. Diga com simpatia que não localizou esse item específico no sistema agora e pergunte se ele quer que chame o balconista para verificar na prateleira.`;
        } else {
          catalogContext = `\n\n[CATÁLOGO EM TEMPO REAL]:
Nenhum produto específico identificado na mensagem.`;
        }
      } catch (catErr) {
        console.warn("[AiAgentService] Falha ao consultar contexto de produtos:", catErr);
        catalogContext = "";
      }
    }

    // 7. Trava de Interações: Se for a última interação da sessão antes do transbordo
    const maxInteractions = Number(effectiveConfig.maxInteractionsPerSession) || 4;
    const currentInteraction = options?.sessionTurn ?? 1;
    const isFinalSessionTurn = currentInteraction >= maxInteractions;

    // 7.1. Dupla Garantia (1a - Input): Se o cliente pediu para falar com balconista/atendente/humano/pessoa/farmacêutico/gerente,
    // nem precisa arriscar alucinação: retorna imediatamente a mensagem acolhedora de transferência sem link!
    const earlyHumanCheck = detectHumanHandoffIntent(incomingMessage);
    if (earlyHumanCheck.isHumanRequested) {
      return {
        reply: isManipulacao
          ? "Perfeito! Já estou encaminhando o seu atendimento para uma de nossas atendentes agora mesmo. Só um instante!"
          : DEFAULT_HUMAN_HANDOFF_MESSAGE,
        provider: effectiveConfig.provider || 'gemini',
        model: effectiveConfig.model || 'rule-based-handoff',
        storeLinkUsed: storeLink,
        interactionCount: currentInteraction,
        maxInteractions,
        transferredToHuman: true,
        handoffReason: "HUMAN_REQUESTED",
        ...(isManipulacao ? { manipulacaoReadyToRoute: true, triageSummary: `Cliente solicitou atendimento humano: "${incomingMessage.slice(0, 160)}"` } : {})
      };
    }

    let finalTurnDirective = "";
    if (isFinalSessionTurn) {
      finalTurnDirective = isManipulacao
        ? `\n\n[DIRETRIZ CRÍTICA DE ÚLTIMA INTERAÇÃO DE TRIAGEM]:\nEncerre a triagem imediatamente confirmando o recebimento e inclua [FINALIZAR_TRIAGEM_MANIPULACAO] e RESUMO: <resumo do pedido>.`
        : `\n\n[DIRETRIZ CRÍTICA DE ÚLTIMA INTERAÇÃO DA SESSÃO]:
Esta é a última resposta permitida nesta sessão antes do transbordo para o atendente humano.
1. Responda a dúvida do cliente de forma conclusiva, amigável e direta.
2. Informe que já chamou um dos nossos balconistas para continuar o atendimento logo em seguida.`;
    }

    const fullSystemInstruction = `${basePrompt}${catalogContext}${finalTurnDirective}`;

    const provider = effectiveConfig.provider || 'gemini';
    const apiKey = (
      effectiveConfig.apiKey?.trim() ||
      effectiveConfig.openai_api_key?.trim() ||
      (effectiveConfig as any).api_key?.trim() ||
      (provider === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY)
    )?.trim();

    if (!apiKey) {
      if (provider === 'openai') {
        console.error(`[AiAgentService] [ERRO] Chave de API da OpenAI não configurada para o tenant ${tenant.name || tenant.slug || tenant.id}.`);
      }
      const providerLabel = provider === 'gemini' ? 'Google AI Studio (Gemini)' : 'OpenAI (ChatGPT)';
      const keyUrl = provider === 'gemini' ? 'https://aistudio.google.com/app/apikey' : 'https://platform.openai.com/api-keys';
      throw new Error(`Por favor, insira sua Chave de API do ${providerLabel} nas configurações ao lado para ativar as respostas inteligentes. Obtenha sua chave em: ${keyUrl}`);
    }

    // 8. Chamada ao Provedor Escolhido (ferramentas de catálogo/estoque estritamente desativadas para Manipulação)
    let rawResult: AiAgentExecutionResult;
    if (provider === 'openai') {
      rawResult = await this.callOpenAi(apiKey, effectiveConfig.model || 'gpt-4o-mini', fullSystemInstruction, incomingMessage, chatHistory, storeLink, tenant, { disableTools: isManipulacao });
    } else {
    // Default: Google Gemini (resolução dinâmica de modelo)
      rawResult = await this.callGemini(apiKey, effectiveConfig.model || 'auto', fullSystemInstruction, incomingMessage, chatHistory, storeLink, tenant, { disableTools: isManipulacao });
    }

    if (isManipulacao) {
      const hasManipTag = /\[FINALIZAR_TRIAGEM_MANIPULACAO\]/i.test(rawResult.reply);
      const summaryMatch = rawResult.reply.match(/RESUMO:\s*([^\n]+)/i);
      const triageSummary = summaryMatch?.[1]?.trim() || incomingMessage.slice(0, 180);

      let cleanManipReply = rawResult.reply
        .replace(/\[FINALIZAR_TRIAGEM_MANIPULACAO\]/gi, '')
        .replace(/RESUMO:\s*[^\n]*/gi, '')
        .replace(/\[(TRANSFERIR_ATENDIMENTO|TRANSFER_TO_HUMAN|HANDOFF_HUMAN|TRANSBORDO)\]/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      cleanManipReply = formatToWhatsAppMarkdown(cleanManipReply);

      // Se a IA ainda está perguntando dosagem/quantidade/receita na etapa de coleta (e não é o último turno), não encaminha prematuramente
      const isAskingCollectionQuestion =
        !isFinalSessionTurn &&
        /\?/.test(cleanManipReply) &&
        /(dosagem|dose|concentra[çc][ãa]o|quantidade|c[aá]psulas?|gramas?|ml|mg|receita|qual\s+seria|pode\s+(me\s+)?(enviar|informar))/i.test(cleanManipReply) &&
        !/\b(transfer|direcion|encaminh)\b/i.test(cleanManipReply);

      const outputSafety = detectAiOutputHandoffIntent(rawResult.reply);
      const readyToRoute = isFinalSessionTurn || (!isAskingCollectionQuestion && (hasManipTag || outputSafety.isHandoffOutput));

      return {
        ...rawResult,
        reply: cleanManipReply,
        interactionCount: currentInteraction,
        maxInteractions,
        transferredToHuman: readyToRoute,
        handoffReason: readyToRoute ? "MANIPULACAO_TRIAGE_COMPLETE" : undefined,
        manipulacaoReadyToRoute: readyToRoute,
        triageSummary
      };
    }

    // 9. DUPLA GARANTIA INFALÍVEL DE TRANSFERÊNCIA (1a Input + 1b Output Safety Net + Limite de Turnos + Checkout)
    const humanCheck = detectHumanHandoffIntent(incomingMessage);
    const checkoutCheck = detectFinalCheckoutIntent(incomingMessage);
    const outputSafetyCheck = detectAiOutputHandoffIntent(rawResult.reply);

    const shouldHandoff =
      isFinalSessionTurn ||
      humanCheck.isHumanRequested ||
      checkoutCheck.isFinalCheckout ||
      outputSafetyCheck.isHandoffOutput;

    const handoffReason = humanCheck.isHumanRequested
      ? "HUMAN_REQUESTED"
      : outputSafetyCheck.isHandoffOutput
        ? "AI_OUTPUT_SAFETY_NET"
        : checkoutCheck.isFinalCheckout
          ? "CHECKOUT_FINAL_CONFIRMATION"
          : isFinalSessionTurn
            ? "MAX_INTERACTIONS_REACHED"
            : undefined;

    // 10. Limpeza de tags internas, âncoras falsas sem URL e frases robóticas repetitivas
    let enforcedReply = rawResult.reply
      .replace(/\[(TRANSFERIR_ATENDIMENTO|TRANSFER_TO_HUMAN|HANDOFF_HUMAN|TRANSBORDO)\]/gi, '')
      .replace(/\[(?:Confira aqui na loja|Link da loja|Veja na loja|Acesse aqui|Clique aqui|Clique aqui para comprar|Loja online)\](?:\([^)]*\))?/gi, '')
      .replace(/\[[^\]]+\]\(\s*\)/gi, '')
      .replace(/^[ \t]*(?:👉|🔗|🛒|🛍️)?[ \t]*\*?(?:Clique aqui para comprar|Confira aqui na loja|Clique aqui|Acesse aqui|Compre aqui|Veja na loja)\*?[ \t]*$/gim, '')
      .replace(/(?:👉|🔗|🛒|🛍️)[ \t]*\*?(?:Clique aqui para comprar|Confira aqui na loja|Clique aqui|Acesse aqui|Compre aqui)\*?/gi, '')
      .replace(/Voc[eê] pode conferir e finalizar a compra diretamente na nossa loja online pelo link abaixo\s*:?/gi, '')
      .replace(/Se precisar de mais alguma coisa,\s*[eé]\s*s[oó]\s*(?:me\s+)?avisar!?\s*(?:😊)?/gi, '')
      .replace(/Posso separar para você ou enviar o link da loja!/gi, 'Posso separar para você!')
      .replace(/posso (?:separar para você ou )?enviar o link da loja\??/gi, 'Posso separar para você!')
      .replace(/(?:quer|deseja) que eu (?:te )?envie o link(?: da loja)?\??/gi, 'Posso separar para você!')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    // REGRA 2: Quando ocorrer transferência para o balconista (shouldHandoff === true por pedido do cliente ou output da IA),
    // envie APENAS uma mensagem curta, completa e acolhedora e NUNCA anexe o link da loja nem o card de preview!
    if (shouldHandoff) {
      if (humanCheck.isHumanRequested || outputSafetyCheck.isHandoffOutput) {
        enforcedReply = DEFAULT_HUMAN_HANDOFF_MESSAGE;
      } else {
        // Remove qualquer URL da loja em mensagens de transferência final
        enforcedReply = enforcedReply
          .replace(/Para conferir mais detalhes[^\n]*$/gim, '')
          .replace(/acesse o link abaixo[^\n]*$/gim, '')
          .replace(/🛍️\s*\*?Nossa (?:Loja Online|Webloja):?\*?\s*https?:\/\/[^\s]+/gi, '')
          .replace(/https?:\/\/[^\s]+/gi, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        if (!enforcedReply.includes("balconista") && !enforcedReply.includes("atendente")) {
          enforcedReply = enforcedReply
            ? `${enforcedReply}\n\n${DEFAULT_HUMAN_HANDOFF_MESSAGE}`
            : DEFAULT_HUMAN_HANDOFF_MESSAGE;
        }
      }
    } else if (choiceCheck.isChoice) {
      if (resolvedChoice) {
        enforcedReply = `Perfeito! Já separei para você:\n💊 *${resolvedChoice.productName}* - R$ ${resolvedChoice.priceFormatted} 😊\n\n*(Pelo link você fecha em menos de 1 minuto, escolhe a forma de pagamento e seu pedido chega mais rápido!)*\n\nPara conferir mais detalhes ou comprar agora, acesse o link abaixo 👇:\n${resolvedChoice.directProductUrl}`;
      } else if (!enforcedReply.includes("http")) {
        enforcedReply = `${enforcedReply}\n\nPara conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:\n${storeLink}`;
      }
    } else {
      // Sanitização de múltiplos links por produto em listagens (evita poluição visual)
      enforcedReply = this.sanitizeExcessiveProductLinks(enforcedReply, incomingMessage, storeLink);

      if (!enforcedReply.includes("http") && !enforcedReply.includes(".online") && !enforcedReply.includes(".com")) {
        enforcedReply = `${enforcedReply}\n\nPara conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:\n${storeLink}`;
      }
    }

    // 12. Formatação obrigatória no padrão nativo do WhatsApp (*texto* colado sem espaços internos)
    enforcedReply = formatToWhatsAppMarkdown(enforcedReply);

    return {
      ...rawResult,
      reply: enforcedReply,
      interactionCount: currentInteraction,
      maxInteractions,
      transferredToHuman: shouldHandoff,
      handoffReason: shouldHandoff ? handoffReason : undefined
    };
  }

  /**
   * Sanitiza múltiplos links por produto ao listar itens, garantindo visual limpo e apenas um link geral ao final.
   */
  private sanitizeExcessiveProductLinks(reply: string, userMessage: string, storeLink: string): string {
    if (!reply || typeof reply !== 'string') return reply;

    const buyIntent = /(levar|comprar|pedir|manda o link|link d|quero ess|quero o|vou ficar com|finalizar)/i.test(userMessage);

    // Se o cliente tem intenção explícita de compra de um produto, não interfere no link direto
    if (buyIntent) {
      return reply;
    }

    // Se houver 2 ou mais links de produtos (?produto=) no corpo da mensagem, remove os links individuais repetitivos
    const productLinks = reply.match(/https?:\/\/[^\s)]+\?produto=\w+/gi) || [];
    if (productLinks.length >= 2) {
      let cleaned = reply;
      // Remove linhas ou trechos de link do produto (ex: "- Link: https://..." ou "👉 https://...produto=...")
      cleaned = cleaned.replace(/[-*•]?\s*(Link\s*(do\s*produto|direto)?:\s*)?https?:\/\/[^\s)]+\?produto=\w+/gi, '');
      cleaned = cleaned.replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]+\?produto=\w+\)/gi, '$1');
      cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

      // Garante que o rodapé contenha o link geral da loja
      if (!cleaned.includes(storeLink)) {
        cleaned = `${cleaned}\n\nPara conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:\n${storeLink}`;
      }
      return cleaned;
    }

    return reply;
  }

  /**
   * Dispara a mensagem do BOT para o WhatsApp, aguarda a confirmação de entrega da API,
   * grava na tabela chat_messages e atualiza o contador e estado da conversa de forma estrita.
   */
  private async dispatchBotReplyAndRecord(
    realTenantId: string,
    conversationId: string,
    targetInstanceName: string,
    cleanPhone: string | null,
    replyText: string,
    params: {
      isHandoff: boolean;
      handoffReason?: string;
      transitionMsg?: string;
      currentCount: number;
      nextCount: number;
      replyWithAudio?: boolean;
      tenantAiConfig?: any;
      incomingMessage?: string;
      userAskedLink?: boolean;
    }
  ): Promise<{ success: boolean; error?: string }> {
    // 1. Validação Estrita de Envio: Garantir que a conversa NÃO esteja sob controle humano (exceto quando este próprio disparo é a mensagem final de transferência)
    const currentConv = await chatStore.getConversationById(conversationId);
    if (currentConv && !params.isHandoff) {
      const s = String(currentConv.status || "").toLowerCase();
      const k = String(currentConv.kanban_stage || currentConv.stage || "").toLowerCase();
      const hasAssignedOperator = Boolean(currentConv.assigned_user_id) || Boolean((currentConv as any).assigned_to);
      const isHuman =
        currentConv.is_human_controlled === true ||
        currentConv.is_bot_active === false ||
        (currentConv as any).ai_enabled === false ||
        s === "human" ||
        s === "human_takeover" ||
        k === "em_atendimento" ||
        hasAssignedOperator;

      if (isHuman) {
        console.log(`[AiAgentService] Envio abortado para conversa ${conversationId}: conversa já está sob atendimento humano.`);
        return { success: false, error: "HUMAN_OPERATOR_ACTIVE" };
      }
    }

    if (!cleanPhone || !targetInstanceName) {
      const err = `Impossível entregar mensagem no WhatsApp: telefone ("${cleanPhone}") ou instância ("${targetInstanceName}") ausente.`;
      console.error(`[AiAgentService] ❌ ${err}`);
      return { success: false, error: err };
    }

    // Se for transferência para balconista (isHandoff === true), NUNCA anexar link da loja nem card de preview!
    let sanitizedReplyText = replyText;
    if (params.isHandoff) {
      sanitizedReplyText = sanitizedReplyText
        .replace(/Para conferir mais detalhes[^\n]*/gi, "")
        .replace(/acesse o link abaixo[^\n]*/gi, "")
        .replace(/🛍️\s*\*?Nossa (?:Webloja|Loja Online):?\*?\s*https?:\/\/[^\s]+/gi, "")
        .replace(/https?:\/\/[^\s]+/gi, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (!sanitizedReplyText) {
        sanitizedReplyText = params.transitionMsg || DEFAULT_HUMAN_HANDOFF_MESSAGE;
      }
    }

    // CONTROLE DE TAXA DO BALÃO DE LINK COM PREVIEW (/s/:slug):
    // Envia o balão com preview na 1ª vez que exibir produtos na conversa ou quando o cliente pedir o link/catálogo,
    // mas NÃO reenvia o mesmo card gigante com a logo em todas as mensagens consecutivas (trava de 10 minutos).
    // E NUNCA envia em mensagens de transferência (params.isHandoff)!
    const isLinkExplicit = !params.isHandoff && (Boolean(params.userAskedLink) || isLinkExplicitlyRequested(params.incomingMessage || ""));
    let linkSentRecently = wasStoreLinkSentRecently(conversationId, cleanPhone, 10 * 60 * 1000);
    if (!linkSentRecently && !params.isHandoff && !isLinkExplicit) {
      try {
        const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        const { data: recentBotLinks } = await supabaseAdmin
          .from("chat_messages")
          .select("id, content, created_at")
          .eq("conversation_id", conversationId)
          .eq("sender_type", "BOT")
          .gte("created_at", tenMinAgoIso)
          .ilike("content", "%http%")
          .limit(3);
        if (recentBotLinks && recentBotLinks.length > 0) {
          // Se o bot já enviou algum link de produto/loja nos últimos 10 minutos (exceto apenas boas-vindas sem turno de IA), ativa a trava
          const hasRecentAiLink = recentBotLinks.some((m: any) =>
            String(m.content || "").includes("?v=9") ||
            String(m.content || "").includes("?produto=") ||
            params.currentCount >= 1
          );
          if (hasRecentAiLink) {
            linkSentRecently = true;
            recordStoreLinkSent(conversationId, cleanPhone);
          }
        }
      } catch (_) {}
    }
    const shouldSendLinkPreviewBalloon = !params.isHandoff && (isLinkExplicit || !linkSentRecently);

    // 1. Verificar se a mensagem contém link para separação estratégica em 2 balões:
    // Balão 1: Texto explicativo/atendimento (sem URL)
    // Balão 2: EXCLUSIVAMENTE a URL pura (para que a Evolution API e o WhatsApp gerem o Link Preview perfeito com a logo da farmácia)
    const { mainText, url } = extractUrlAndCleanText(sanitizedReplyText, { isHandoff: params.isHandoff });
    const hasUrlToSplit = !params.isHandoff && Boolean(url && url.startsWith("http"));
    const finalReplyText = isolateUrlsInText(sanitizedReplyText);
    const nowIso = new Date().toISOString();
    const nextCount = params.nextCount;

    // Se for handoff, já grava imediatamente no banco ANTES mesmo do envio terminar para blindar contra condições de corrida
    if (params.isHandoff) {
      const handoffReason = params.handoffReason || "HUMAN_REQUESTED";
      const immediateHandoffPayload: any = {
        bot_interaction_count: nextCount,
        is_bot_active: false,
        ai_enabled: false,
        is_human_controlled: true,
        kanban_stage: "em_atendimento",
        stage: "em_atendimento",
        status: "human",
        bot_handoff_reason: handoffReason,
        bot_handoff_at: nowIso,
        updated_at: nowIso
      };
      try {
        await supabaseAdmin
          .from("chat_conversations")
          .update(sanitizeChatConversationPayload(immediateHandoffPayload))
          .eq("id", conversationId);
        await chatStore.updateConversationBotStatus(conversationId, immediateHandoffPayload);
      } catch (_) {}
    }

    // FLUXO DE 2 BALÕES OU BALÃO ÚNICO COM TRAVA DE 10 MINUTOS
    if (hasUrlToSplit && mainText && mainText.trim().length > 0) {
      if (shouldSendLinkPreviewBalloon) {
        console.log(`[AiAgentService] 💬 Fluxo de 2 balões ativado para ${cleanPhone} (Link explícito: ${isLinkExplicit ? 'SIM' : 'NÃO'}, Recente: ${linkSentRecently ? 'SIM' : 'NÃO'})`);

        // DISPARO DO BALÃO 1: Texto Principal (sem o link e sem rótulo órfão)
        let cleanedBalloon1 = (mainText || "")
          .replace(/Loja Online\s*\(\s*\)/gi, "")
          .replace(/\(\s*\)/g, "")
          .trim();

        if (/Para conferir mais detalhes ou aproveitar as promoções/i.test(cleanedBalloon1)) {
          cleanedBalloon1 = cleanedBalloon1.replace(
            /Para conferir mais detalhes ou aproveitar as promoções[^\n]*$/i,
            "Para conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:"
          );
        } else if (/(?:acesse|confira|veja)(?:\s+(?:em\s+nossa|na\s+nossa|nossa|no|na|o)?\s*(?:loja\s+online|loja|catálogo|site))?\s*[:\-–—]?\s*$/i.test(cleanedBalloon1)) {
          cleanedBalloon1 = cleanedBalloon1.replace(
            /(?:acesse|confira|veja)(?:\s+(?:em\s+nossa|na\s+nossa|nossa|no|na|o)?\s*(?:loja\s+online|loja|catálogo|site))?\s*[:\-–—]?\s*$/i,
            "acesse o link abaixo 👇:"
          );
        } else {
          cleanedBalloon1 = cleanedBalloon1
            .replace(/(?:nossa\s+)?loja\s+online\s*[:\-–—]?\s*$/gim, "")
            .trim();
        }

        // Aplica formatação de negrito nativa do WhatsApp
        cleanedBalloon1 = formatToWhatsAppMarkdown(cleanedBalloon1);

        console.log(`[AiAgentService] Disparando Balão 1 (Texto Principal) para ${cleanPhone} via "${targetInstanceName}"...`);
        const sendResult1 = await evolutionApiService.sendTextMessage(
          targetInstanceName,
          cleanPhone,
          cleanedBalloon1,
          {
            delay: 1000,
            linkPreview: false
          }
        );

        if (!sendResult1.success) {
          console.error(`[AiAgentService] ❌ Falha no envio do Balão 1 para o WhatsApp do cliente (${cleanPhone}):`, sendResult1.error);
          return { success: false, error: sendResult1.error || "WHATSAPP_DELIVERY_FAILED" };
        }

        // Extrai e registra TODOS os IDs possíveis retornados pela Evolution API contra eco no webhook
        const b1Candidates = [
          sendResult1.data?.key?.id,
          sendResult1.data?.message?.key?.id,
          sendResult1.data?.messages?.[0]?.key?.id,
          sendResult1.data?.id,
          sendResult1.data?.messageId,
          (sendResult1 as any).key?.id,
          (sendResult1 as any).id
        ].filter(Boolean);
        for (const id of b1Candidates) {
          botSentMessageIds.add(String(id).trim());
          registerBotSentMessage(String(id).trim(), conversationId, cleanPhone);
        }

        // Registra Balão 1 na tabela de mensagens e no chatStore (com remoteId para deduplicação)
        const b1RemoteId = b1Candidates[0] ? String(b1Candidates[0]).trim() : null;
        const { message: msg1, deduplicated: msg1Dedup } = await chatStore.addMessage(
          realTenantId,
          conversationId,
          "BOT",
          cleanedBalloon1,
          false,
          undefined,
          undefined,
          targetInstanceName,
          true,
          undefined,
          { remoteId: b1RemoteId }
        );

        if (!msg1Dedup) {
          realtimeHub.broadcastToStore(realTenantId, "chat_message", {
            conversationId,
            message: {
              ...msg1,
              sender: "bot",
              sender_type: "BOT",
              is_from_bot: true
            }
          });
        }

        // Delay de 1200ms para ordenação visual no WhatsApp
        await new Promise(resolve => setTimeout(resolve, 1200));

        // DISPARO DO BALÃO 2: EXCLUSIVAMENTE a URL pura com cache-buster (ativa o Link Preview perfeito com a logo oficial da drogaria)
        const freshUrl = ensureStoreUrlCacheBuster(url, "9");
        console.log(`[AiAgentService] Disparando Balão 2 (URL Pura com Link Preview e Cache-Buster) para ${cleanPhone} via "${targetInstanceName}": ${freshUrl}`);
        const sendResult2 = await evolutionApiService.sendTextMessage(
          targetInstanceName,
          cleanPhone,
          freshUrl,
          {
            delay: 1500,
            linkPreview: true
          }
        );

        // Registra carimbo de envio do link com preview para ativar trava anti-flood de 10 minutos
        recordStoreLinkSent(conversationId, cleanPhone);

        if (!sendResult2.success) {
          console.warn(`[AiAgentService] ⚠️ Aviso: Balão 2 (URL) falhou no WhatsApp, mas Balão 1 já foi entregue:`, sendResult2.error);
        } else {
          // Registra TODOS os IDs possíveis do Balão 2 contra eco
          const b2Candidates = [
            sendResult2.data?.key?.id,
            sendResult2.data?.message?.key?.id,
            sendResult2.data?.messages?.[0]?.key?.id,
            sendResult2.data?.id,
            sendResult2.data?.messageId,
            (sendResult2 as any).key?.id,
            (sendResult2 as any).id
          ].filter(Boolean);
          for (const id of b2Candidates) {
            botSentMessageIds.add(String(id).trim());
            registerBotSentMessage(String(id).trim(), conversationId, cleanPhone);
          }

          // Registra Balão 2 na tabela de mensagens e no chatStore (com remoteId para deduplicação)
          const b2RemoteId = b2Candidates[0] ? String(b2Candidates[0]).trim() : null;
          const { message: msg2, deduplicated: msg2Dedup } = await chatStore.addMessage(
            realTenantId,
            conversationId,
            "BOT",
            freshUrl,
            false,
            undefined,
            undefined,
            targetInstanceName,
            true,
            undefined,
            { remoteId: b2RemoteId }
          );

          if (!msg2Dedup) {
            realtimeHub.broadcastToStore(realTenantId, "chat_message", {
              conversationId,
              message: {
                ...msg2,
                sender: "bot",
                sender_type: "BOT",
                is_from_bot: true
              }
            });
          }
        }
      } else {
        // TRAVA ANTI-FLOOD ATIVA: O link já foi enviado nos últimos 10 minutos e o cliente não pediu o link.
        // Envia apenas 1 balão limpo, sem o card gigante repetitivo com a logo e sem prometer "acesse o link abaixo".
        console.log(`[AiAgentService] 🛡️ Trava de 10 min ativa para ${cleanPhone}: enviando apenas texto limpo sem repetir balão de link com preview.`);
        let cleanedSingleText = (mainText || "")
          .replace(/Para conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:?/gi, "")
          .replace(/Para conferir mais detalhes ou comprar agora, acesse o link abaixo 👇:?/gi, "")
          .replace(/acesse o link abaixo 👇:?/gi, "")
          .replace(/Loja Online\s*\(\s*\)/gi, "")
          .replace(/\(\s*\)/g, "")
          .replace(/[\t ]{2,}/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .trim();

        cleanedSingleText = formatToWhatsAppMarkdown(cleanedSingleText);

        const sendResultSingle = await evolutionApiService.sendTextMessage(
          targetInstanceName,
          cleanPhone,
          cleanedSingleText,
          {
            delay: 1000,
            linkPreview: false
          }
        );

        if (!sendResultSingle.success) {
          console.error(`[AiAgentService] ❌ Falha no envio da resposta única para ${cleanPhone}:`, sendResultSingle.error);
          return { success: false, error: sendResultSingle.error || "WHATSAPP_DELIVERY_FAILED" };
        }

        const sCandidates = [
          sendResultSingle.data?.key?.id,
          sendResultSingle.data?.message?.key?.id,
          sendResultSingle.data?.messages?.[0]?.key?.id,
          sendResultSingle.data?.id,
          sendResultSingle.data?.messageId,
          (sendResultSingle as any).key?.id,
          (sendResultSingle as any).id
        ].filter(Boolean);
        for (const id of sCandidates) {
          botSentMessageIds.add(String(id).trim());
          registerBotSentMessage(String(id).trim(), conversationId, cleanPhone);
        }

        const sRemoteId = sCandidates[0] ? String(sCandidates[0]).trim() : null;
        const { message: singleMsg, deduplicated: singleDedup } = await chatStore.addMessage(
          realTenantId,
          conversationId,
          "BOT",
          cleanedSingleText,
          false,
          undefined,
          undefined,
          targetInstanceName,
          true,
          undefined,
          { remoteId: sRemoteId }
        );

        if (!singleDedup) {
          realtimeHub.broadcastToStore(realTenantId, "chat_message", {
            conversationId,
            message: {
              ...singleMsg,
              sender: "bot",
              sender_type: "BOT",
              is_from_bot: true
            }
          });
        }
      }
    } else {
      // Disparo único (mensagem pura ou URL única)
      const hasUrl = /(https?:\/\/[^\s]+)/i.test(finalReplyText);
      let payloadText = finalReplyText;

      if (hasUrl && !shouldSendLinkPreviewBalloon) {
        // Remove link duplicado para não floodar
        payloadText = payloadText
          .replace(/Para conferir mais detalhes ou aproveitar as promoções, acesse o link abaixo 👇:?\s*(?:https?:\/\/[^\s]+)?/gi, "")
          .replace(/acesse o link abaixo 👇:?\s*(?:https?:\/\/[^\s]+)?/gi, "")
          .replace(/https?:\/\/[^\s]+farmaflow\.online[^\s]*/gi, "")
          .replace(/[\t ]{2,}/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      } else if (hasUrl) {
        payloadText = ensureStoreUrlCacheBuster(payloadText);
        recordStoreLinkSent(conversationId, cleanPhone);
      }

      payloadText = formatToWhatsAppMarkdown(payloadText);

      console.log(`[AiAgentService] Disparando resposta única do BOT para ${cleanPhone} via instância "${targetInstanceName}" (Handoff: ${params.isHandoff ? params.handoffReason : 'NÃO'})...`);
      const sendResult = await evolutionApiService.sendTextMessage(
        targetInstanceName,
        cleanPhone,
        payloadText,
        {
          delay: 1200,
          linkPreview: hasUrl && shouldSendLinkPreviewBalloon
        }
      );

      if (!sendResult.success) {
        console.error(`[AiAgentService] ❌ Falha no envio para o WhatsApp do cliente (${cleanPhone}):`, sendResult.error);
        return { success: false, error: sendResult.error || "WHATSAPP_DELIVERY_FAILED" };
      }

      // Registra TODOS os IDs da mensagem única do bot contra eco
      const sCandidates = [
        sendResult.data?.key?.id,
        sendResult.data?.message?.key?.id,
        sendResult.data?.messages?.[0]?.key?.id,
        sendResult.data?.id,
        sendResult.data?.messageId,
        (sendResult as any).key?.id,
        (sendResult as any).id
      ].filter(Boolean);
      for (const id of sCandidates) {
        botSentMessageIds.add(String(id).trim());
        registerBotSentMessage(String(id).trim(), conversationId, cleanPhone);
      }

      // Registra a resposta única (com remoteId para deduplicação)
      const sRemoteId = sCandidates[0] ? String(sCandidates[0]).trim() : null;
      const { message: singleMsg, deduplicated: singleDedup } = await chatStore.addMessage(
        realTenantId,
        conversationId,
        "BOT",
        payloadText,
        false,
        undefined,
        undefined,
        targetInstanceName,
        true,
        undefined,
        { remoteId: sRemoteId }
      );

      if (!singleDedup) {
        realtimeHub.broadcastToStore(realTenantId, "chat_message", {
          conversationId,
          message: {
            ...singleMsg,
            sender: "bot",
            sender_type: "BOT",
            is_from_bot: true
          }
        });
      }
    }

    console.log(`[AiAgentService] ✅ Mensagem(ns) entregue(s) com sucesso ao WhatsApp de ${cleanPhone}. Atualizando estado da conversa.`);

    // 4. Incremento do Contador de Interações e Atualização Atômica de Estado
    const lastContentRecorded = url || mainText || finalReplyText;
    if (params.isHandoff) {
      const handoffReason = params.handoffReason || "HUMAN_REQUESTED";
      const handoffPayload: any = {
        bot_interaction_count: nextCount,
        is_bot_active: false,
        ai_enabled: false,
        is_human_controlled: true,
        kanban_stage: "em_atendimento",
        stage: "em_atendimento",
        status: "human",
        bot_handoff_reason: handoffReason,
        bot_handoff_at: nowIso,
        last_message_at: nowIso,
        last_message_content: lastContentRecorded,
        updated_at: nowIso
      };

      const sanitized = sanitizeChatConversationPayload(handoffPayload);
      try {
        await supabaseAdmin
          .from("chat_conversations")
          .update(sanitized)
          .eq("id", conversationId);
      } catch (dbErr: any) {
        console.error("[AiAgentService] Erro ao atualizar chat_conversations no Supabase:", dbErr.message);
      }

      await botHandoffManager.triggerHandoff(
        conversationId,
        realTenantId,
        handoffReason,
        params.transitionMsg || DEFAULT_HUMAN_HANDOFF_MESSAGE
      );

      await chatStore.updateConversationBotStatus(conversationId, handoffPayload);

      realtimeHub.broadcastToStore(realTenantId, "conversation_bot_toggled", {
        conversationId,
        is_bot_active: false,
        ai_enabled: false,
        is_human_controlled: true,
        status: "human",
        kanban_stage: "em_atendimento",
        stage: "em_atendimento",
        bot_interaction_count: nextCount
      });

      realtimeHub.broadcastToStore(realTenantId, "conversation_status_changed", {
        conversationId,
        status: "human",
        is_bot_active: false,
        ai_enabled: false,
        is_human_controlled: true,
        bot_interaction_count: nextCount,
        bot_handoff_reason: handoffReason,
        bot_handoff_at: nowIso,
        kanban_stage: "em_atendimento",
        stage: "em_atendimento"
      });

      realtimeHub.broadcastToStore(realTenantId, "conversation_stage_changed", {
        conversationId,
        stage: "em_atendimento",
        kanban_stage: "em_atendimento",
        status: "human",
        is_bot_active: false,
        ai_enabled: false,
        is_human_controlled: true,
        updated_at: nowIso
      });
    } else {
      const botActivePayload: any = {
        bot_interaction_count: nextCount,
        is_bot_active: true,
        is_human_controlled: false,
        assigned_user_id: null,
        assigned_to: null,
        kanban_stage: "ia_atendendo",
        status: "bot",
        bot_handoff_reason: null,
        bot_handoff_at: null,
        last_message_at: nowIso,
        last_message_content: lastContentRecorded,
        updated_at: nowIso
      };

      const sanitized = sanitizeChatConversationPayload(botActivePayload);
      try {
        await supabaseAdmin
          .from("chat_conversations")
          .update(sanitized)
          .eq("id", conversationId);
      } catch (dbErr: any) {
        console.error("[AiAgentService] Erro ao atualizar chat_conversations no Supabase:", dbErr.message);
      }

      await chatStore.updateConversationBotStatus(conversationId, botActivePayload);

      realtimeHub.broadcastToStore(realTenantId, "conversation_status_changed", {
        conversationId,
        status: "bot",
        is_bot_active: true,
        is_human_controlled: false,
        bot_interaction_count: nextCount,
        bot_turns: nextCount,
        turn_count: nextCount,
        ai_interactions: nextCount,
        kanban_stage: "ia_atendendo"
      });

      realtimeHub.broadcastToStore(realTenantId, "conversation_bot_toggled", {
        conversationId,
        is_bot_active: true,
        is_human_controlled: false,
        status: "bot",
        kanban_stage: "ia_atendendo",
        bot_interaction_count: nextCount,
        bot_turns: nextCount,
        turn_count: nextCount
      });

      realtimeHub.broadcastToStore(realTenantId, "chat_conversation_updated", {
        conversationId,
        conversation: {
          ...botActivePayload,
          id: conversationId,
          store_id: realTenantId,
          bot_turns: nextCount,
          turn_count: nextCount,
          ai_interactions: nextCount
        }
      });
    }

    return { success: true };
  }

  /**
   * Processamento completo de turno de conversa do WhatsApp / Chat Central
   * Gerencia contagem de interações, travas anti-abuso, transbordo para humano e disparos
   */
  public async processConversationTurn(
    storeId: string,
    conversationId: string,
    incomingMessage: string,
    options?: {
      instanceName?: string;
      phoneNumber?: string;
      chatHistory?: AiChatMessage[];
      replyWithAudio?: boolean;
    }
  ): Promise<{
    handled: boolean;
    replyText?: string;
    transferredToHuman: boolean;
    reason?: string;
  }> {
    try {
      // Normalização da mensagem recebida: se for transcrição de áudio, limpa o prefixo visual
      let cleanIncoming = (incomingMessage || "").trim();
      const isFromAudio = cleanIncoming.startsWith("🎤") || cleanIncoming.toLowerCase().includes("[áudio]") || cleanIncoming.toLowerCase().includes("[audio]");
      if (isFromAudio) {
        cleanIncoming = cleanIncoming
          .replace(/^🎤\s*\[Áudio\]:?\s*"?/i, "")
          .replace(/^🎤\s*\[Audio\]:?\s*"?/i, "")
          .replace(/"?\s*$/, "")
          .replace(/^\[Áudio\]:?\s*/i, "")
          .replace(/^\[Audio\]:?\s*/i, "")
          .trim();
      }
      if (cleanIncoming.length > 0) {
        incomingMessage = cleanIncoming;
      } else if (isFromAudio) {
        incomingMessage = "Olá, enviei um áudio com uma dúvida sobre medicamentos e produtos.";
      }
      // Respostas SEMPRE 100% em TEXTO (TTS desativado):
      const shouldReplyWithAudio = false;

      // 1. Obter tenant e validar se o módulo de IA está autorizado (resolvendo o UUID real)
      const tenant = await this.verifyTenantAuthorization(storeId);
      const realTenantId = tenant.id || storeId;
      const isManipulacao = resolveTenantStoreType(tenant) === "manipulacao";
      const dbConfig: AiAgentConfig = tenant.ai_agent_config || tenant.aiagentconfig || {};

      if (dbConfig.enabled !== true || ( !isManipulacao && dbConfig.active !== true )) {
        console.log(`[AiAgentService] IA desativada/pausada nas configurações da loja "${tenant.name}" (enabled=${dbConfig.enabled}, active=${dbConfig.active})`);
        return { handled: false, transferredToHuman: false, reason: "AGENT_PAUSED" };
      }

      // 1.1. Se a mensagem for um resumo de pedido da Webloja, não responder via IA e transferir para separação operacional
      const orderCheck = isWeblojaOrderMessage(incomingMessage);
      if (orderCheck.isOrder) {
        console.log(`[AiAgentService] 🛒 Mensagem é um resumo de pedido da Loja Online (Pedido: ${orderCheck.orderId || 'N/A'}). Bloqueando IA e transferindo para separação operacional.`);
        return { handled: true, transferredToHuman: true, reason: "WEBLOJA_ORDER_RECEIVED" };
      }

      // 2. Obter conversa atual para inspecionar estado do bot (Silêncio Absoluto Pós-Transferência / Fila)
      const conv = await chatStore.getConversationById(conversationId);
      if (conv) {
        const s = String(conv.status || "").toLowerCase();
        const k = String(conv.kanban_stage || conv.stage || "").toLowerCase();
        const hasAssignedOperator = Boolean(conv.assigned_user_id) || Boolean((conv as any).assigned_to);

        if (s === "waiting_routing") {
          console.log(`[AiAgentService] ⏳ Conversa ${conversationId} está na fila aguardando atendente livre (waiting_routing). IA em silêncio.`);
          return { handled: false, transferredToHuman: true, reason: "WAITING_FREE_INBOX" };
        }

        const isHumanControlled =
          conv.is_human_controlled === true ||
          conv.is_bot_active === false ||
          (conv as any).ai_enabled === false ||
          s === "human" ||
          s === "human_takeover" ||
          k === "em_atendimento" ||
          hasAssignedOperator;

        if (isHumanControlled) {
          console.log(`[AiAgentService] 🔇 Silêncio pós-transferência ativo para a conversa ${conversationId}: Atendimento humano em andamento (is_human_controlled: ${conv.is_human_controlled}, is_bot_active: ${conv.is_bot_active}, status: ${conv.status}, stage: ${conv.kanban_stage}).`);
          return { handled: false, transferredToHuman: true, reason: "ALREADY_HUMAN_ASSIGNED" };
        }
      }

      // Resolver nome da instância e telefone do cliente
      const targetInstanceName = await evolutionApiService.resolveInstanceName(realTenantId, options?.instanceName);
      console.log(`[AiAgentService] Processando turno da conversa ${conversationId} via instância WhatsApp "${targetInstanceName}"`);

      let phoneToSend: string | null = options?.phoneNumber || null;
      if (!phoneToSend && conv?.contact?.phone_number) {
        phoneToSend = conv.contact.phone_number;
      }
      if (!phoneToSend && conv?.contact_id) {
        try {
          const { data: contactData } = await supabaseAdmin
            .from("chat_contacts")
            .select("phone_number")
            .eq("id", conv.contact_id)
            .maybeSingle();
          if (contactData?.phone_number) phoneToSend = contactData.phone_number;
        } catch (_) {}
      }
      if (!phoneToSend) {
        const match = conversationId.match(/_(\d{10,15})_/);
        if (match) phoneToSend = match[1];
      }
      const cleanPhone = phoneToSend ? String(phoneToSend).replace(/\D/g, "") : null;

      // 3. Montar link da Loja Online
      let storeLink = dbConfig.storeLink || tenant.welcome_message_link || tenant.welcomemessagelink;
      if (!storeLink) {
        storeLink = tenant.custom_domain ? `https://${tenant.custom_domain}` : `https://${tenant.slug || tenant.id}.farmaflow.online`;
      }
      storeLink = storeLink.replace(/\/+$/, '');

      let currentCount = conv?.bot_interaction_count || 0;
      const maxInteractions = Number(dbConfig.maxInteractionsPerSession) || 4;

      const rawTransitionMsg = dbConfig.transitionToHumanMessage || "";
      const transitionMsg = (rawTransitionMsg && !rawTransitionMsg.includes("Encaminhei sua dúvida") && !rawTransitionMsg.includes("balconistas humanos já vai te atender") && !rawTransitionMsg.includes("{store"))
        ? rawTransitionMsg.replace(/https?:\/\/[^\s]+/gi, "").trim()
        : DEFAULT_HUMAN_HANDOFF_MESSAGE;

      // 4. Tratamento especial EXCLUSIVO para documentos e imagens de receitas médicas (PDFs, fotos)
      // NUNCA acionar para áudio de voz!
      const isAudioInput = shouldReplyWithAudio || incomingMessage.toLowerCase().includes("[áudio]") || incomingMessage.toLowerCase().includes("[audio]") || incomingMessage.startsWith("🎤");
      const isDocumentAttachment = !isAudioInput && (incomingMessage.includes("[Documento]") || incomingMessage === "[Documento]");
      const isImageAttachment = !isAudioInput && (incomingMessage === "[Imagem]" || incomingMessage.includes("[Imagem]"));
      const isOtherMedia = !isAudioInput && (incomingMessage === "[Vídeo]" || incomingMessage === "[Figurinha]");

      if (isDocumentAttachment || isImageAttachment || isOtherMedia) {
        console.log(`[AiAgentService] Anexo de documento/imagem detectado (${incomingMessage}) para conversa ${conversationId}.`);
        if (isManipulacao) {
          const attachmentLabel = isDocumentAttachment ? "receita/documento em anexo" : "foto/imagem da receita";
          const routeRes = await routeManipulacaoConversation({
            storeId: realTenantId,
            tenant,
            conversationId,
            instanceName: targetInstanceName,
            phoneNumber: cleanPhone,
            summaryText: `Cliente enviou ${attachmentLabel} para orçamento de manipulação.`,
            customIntroText: `Olá! Recebemos o seu arquivo/receita com sucesso. 📄`,
            interactionCount: currentCount + 1,
          });
          return {
            handled: routeRes.handled,
            replyText: routeRes.replyText,
            transferredToHuman: true,
            reason: routeRes.reason,
          };
        }

        const attachmentType = isDocumentAttachment ? "documento/receita" : "arquivo";
        const replyText = `Olá! Recebemos o seu ${attachmentType} com sucesso. 📄\n\nJá chamei um dos nossos balconistas aqui para conferir e continuar o seu atendimento, só um instante! 😊`;

        const dispatchResult = await this.dispatchBotReplyAndRecord(
          realTenantId,
          conversationId,
          targetInstanceName,
          cleanPhone,
          replyText,
          {
            isHandoff: true,
            handoffReason: isDocumentAttachment ? "DOCUMENT_RECEIVED" : "MEDIA_RECEIVED",
            transitionMsg: replyText,
            currentCount,
            nextCount: currentCount + 1,
            replyWithAudio: false,
            tenantAiConfig: dbConfig
          }
        );

        if (!dispatchResult.success) {
          return { handled: false, transferredToHuman: true, reason: dispatchResult.error };
        }

        return {
          handled: true,
          replyText,
          transferredToHuman: true,
          reason: isDocumentAttachment ? "DOCUMENT_RECEIVED" : "MEDIA_RECEIVED"
        };
      }

      // 5. DUPLA GARANTIA (1ª Camada - Input): Gatilho imediato na mensagem do cliente
      const inputHandoffCheck = detectHumanHandoffIntent(incomingMessage);
      const handoffCheck = isManipulacao
        ? { isBotActive: true, handoffReason: undefined }
        : await botHandoffManager.processMessageState(
            conversationId,
            realTenantId,
            incomingMessage,
            conv?.status || "BOT"
          );

      if (inputHandoffCheck.isHumanRequested || handoffCheck.isBotActive === false) {
        const handoffReason = handoffCheck.handoffReason || inputHandoffCheck.reason || "HUMAN_REQUESTED";

        if (isManipulacao) {
          const routeRes = await routeManipulacaoConversation({
            storeId: realTenantId,
            tenant,
            conversationId,
            instanceName: targetInstanceName,
            phoneNumber: cleanPhone,
            summaryText: `Cliente solicitou atendimento direto (${handoffReason}): "${incomingMessage.slice(0, 180)}"`,
            interactionCount: currentCount + 1,
          });
          return {
            handled: routeRes.handled,
            replyText: routeRes.replyText,
            transferredToHuman: true,
            reason: routeRes.reason,
          };
        }

        // Envia APENAS uma mensagem curta, completa e acolhedora, NUNCA anexando link da loja nem card de preview!
        const transMessage = DEFAULT_HUMAN_HANDOFF_MESSAGE;

        const dispatchResult = await this.dispatchBotReplyAndRecord(
          realTenantId,
          conversationId,
          targetInstanceName,
          cleanPhone,
          transMessage,
          {
            isHandoff: true,
            handoffReason,
            transitionMsg: transMessage,
            currentCount,
            nextCount: currentCount + 1
          }
        );

        if (!dispatchResult.success) {
          return { handled: false, transferredToHuman: true, reason: dispatchResult.error };
        }

        return {
          handled: true,
          replyText: transMessage,
          transferredToHuman: true,
          reason: handoffReason
        };
      }

      // 6. Verificar Proteção Ativa Anti-Abuso / Prompt Injection
      if (dbConfig.antiAbuseGuardrailsEnabled !== false) {
        const abuseCheck = detectAbuseOrPromptInjection(incomingMessage);
        if (abuseCheck.isSuspicious) {
          console.warn(`[AiAgentService] Abuso/Injection bloqueado para conversa ${conversationId}:`, abuseCheck.reason);
          if (isManipulacao) {
            const routeRes = await routeManipulacaoConversation({
              storeId: realTenantId,
              tenant,
              conversationId,
              instanceName: targetInstanceName,
              phoneNumber: cleanPhone,
              summaryText: `Encaminhamento preventivo de triagem (${abuseCheck.reason || "SECURITY_INJECTION_DETECTED"}).`,
              interactionCount: currentCount + 1,
            });
            return {
              handled: routeRes.handled,
              replyText: routeRes.replyText,
              transferredToHuman: true,
              reason: "SECURITY_INJECTION_DETECTED"
            };
          }

          const safeReply = DEFAULT_HUMAN_HANDOFF_MESSAGE;

          const dispatchResult = await this.dispatchBotReplyAndRecord(
            realTenantId,
            conversationId,
            targetInstanceName,
            cleanPhone,
            safeReply,
            {
              isHandoff: true,
              handoffReason: "SECURITY_INJECTION_DETECTED",
              transitionMsg: safeReply,
              currentCount,
              nextCount: currentCount + 1
            }
          );

          if (!dispatchResult.success) {
            return { handled: false, transferredToHuman: true, reason: dispatchResult.error };
          }

          return {
            handled: true,
            replyText: safeReply,
            transferredToHuman: true,
            reason: "SECURITY_INJECTION_DETECTED"
          };
        }
      }

      // 7. Se já tiver atingido o limite de mensagens da sessão
      if (currentCount >= maxInteractions) {
        console.log(`[AiAgentService] Limite de interações atingido (${currentCount}/${maxInteractions}) para conversa ${conversationId}. Silenciando IA.`);
        if (isManipulacao) {
          const routeRes = await routeManipulacaoConversation({
            storeId: realTenantId,
            tenant,
            conversationId,
            instanceName: targetInstanceName,
            phoneNumber: cleanPhone,
            summaryText: `Limite de triagem atingido: "${incomingMessage.slice(0, 180)}"`,
            interactionCount: currentCount,
          });
          return {
            handled: routeRes.handled,
            replyText: routeRes.replyText,
            transferredToHuman: true,
            reason: "MAX_INTERACTIONS_REACHED"
          };
        }
        await botHandoffManager.triggerHandoff(conversationId, realTenantId, "MAX_INTERACTIONS_REACHED", transitionMsg);
        return {
          handled: false,
          transferredToHuman: true,
          reason: "MAX_INTERACTIONS_REACHED"
        };
      }

      // 8. Carregar histórico recente da conversa (últimas 15 mensagens) sem duplicar a mensagem atual
      let history = options?.chatHistory || [];
      if (!history || history.length === 0) {
        try {
          const rawMsgs = await chatStore.getMessages(conversationId);
          if (rawMsgs && rawMsgs.length > 0) {
            let filteredMsgs = [...rawMsgs];
            // Se a última mensagem gravada no banco já for exatamente a incomingMessage atual do cliente, remove do histórico para não duplicar no prompt
            const lastMsg = filteredMsgs[filteredMsgs.length - 1];
            if (
              lastMsg &&
              (lastMsg.sender_type === "CUSTOMER" || String((lastMsg as any).sender || (lastMsg as any).senderType || "") === "CUSTOMER") &&
              String(lastMsg.content || "").trim() === String(incomingMessage || "").trim()
            ) {
              filteredMsgs.pop();
            }

            history = filteredMsgs.slice(-15).map((m: any) => ({
              role: (m.sender_type === "CUSTOMER" || String(m.sender || m.senderType || "") === "CUSTOMER") ? "user" : "assistant",
              content: m.content || ""
            }));
          }
        } catch (_) {}
      } else {
        history = history.slice(-15);
      }

      const nextCount = currentCount + 1;
      const isFinalTurn = nextCount >= maxInteractions;

      // 8.0. Detecção de confirmação final de endereço e pagamento (Checkout Final) - exclusivo para Drogarias
      const checkoutCheck = isManipulacao ? { isFinalCheckout: false } : detectFinalCheckoutIntent(incomingMessage);
      if (checkoutCheck.isFinalCheckout) {
        console.log(`[AiAgentService] 📦 Confirmação de endereço/pagamento detectada ("${incomingMessage}") na conversa ${conversationId}. Transferindo para fechamento operacional.`);
        const checkoutReply = `Perfeito! Recebi seus dados para entrega e pagamento. 🛵💨\n\nJá chamei um dos nossos balconistas aqui para conferir e finalizar o envio do seu pedido, só um instante! 😊`;
        await this.dispatchBotReplyAndRecord(
          realTenantId,
          conversationId,
          targetInstanceName,
          cleanPhone,
          checkoutReply,
          {
            isHandoff: true,
            handoffReason: "CHECKOUT_FINAL_CONFIRMATION",
            transitionMsg: checkoutReply,
            currentCount,
            nextCount,
            replyWithAudio: shouldReplyWithAudio,
            tenantAiConfig: dbConfig
          }
        );
        return {
          handled: true,
          replyText: checkoutReply,
          transferredToHuman: true,
          reason: "CHECKOUT_FINAL_CONFIRMATION"
        };
      }

      // 8.1. Detecção Especial de Escolha de Produto / Intenção de Compra pelo Cliente - exclusivo para Drogarias
      const choiceCheck = isManipulacao ? { isChoice: false } : detectCustomerChoiceIntent(incomingMessage, history);
      if (choiceCheck.isChoice) {
        console.log(`[AiAgentService] 🎯 Escolha do cliente detectada ("${incomingMessage}") na conversa ${conversationId}. Identificando produto selecionado para gerar link direto (Turno ${nextCount}/${maxInteractions}).`);
        const tenantIds = Array.from(
          new Set(
            [
              realTenantId,
              tenant.id,
              tenant.slug,
              tenant.network_id,
              tenant.networkid
            ].filter(Boolean)
          )
        );

        const resolvedChoice = await resolveCustomerChosenProduct(
          incomingMessage,
          history,
          tenantIds.length > 0 ? tenantIds : [realTenantId],
          storeLink
        );

        const choiceReplyText = resolvedChoice
          ? `Perfeito! Já deixei separado para você:\n💊 *${resolvedChoice.productName}* - R$ ${resolvedChoice.priceFormatted} 😊\n\nPara fechar rapidinho pelo site ou se preferir concluir por aqui mesmo, o link direto é este abaixo 👇:\n${resolvedChoice.directProductUrl}`
          : `Perfeito! Já separei a sua opção aqui no sistema. 😊\n\nQuer que eu já encaminhe para entrega por aqui mesmo ou vai precisar de mais alguma coisa?`;

        const isHandoffTurn = isFinalTurn;
        const handoffReason = isFinalTurn ? "MAX_INTERACTIONS_REACHED" : undefined;
        const finalReplyWithHandoff = isFinalTurn
          ? DEFAULT_HUMAN_HANDOFF_MESSAGE
          : choiceReplyText;

        const dispatchResult = await this.dispatchBotReplyAndRecord(
          realTenantId,
          conversationId,
          targetInstanceName,
          cleanPhone,
          finalReplyWithHandoff,
          {
            isHandoff: isHandoffTurn,
            handoffReason,
            transitionMsg,
            currentCount,
            nextCount,
            replyWithAudio: shouldReplyWithAudio,
            tenantAiConfig: dbConfig,
            incomingMessage
          }
        );

        if (!dispatchResult.success) {
          return { handled: false, transferredToHuman: isHandoffTurn, reason: dispatchResult.error };
        }

        return {
          handled: true,
          replyText: finalReplyWithHandoff,
          transferredToHuman: isHandoffTurn,
          reason: handoffReason
        };
      }

      // 9. Gerar resposta com a LLM passando o turno exato da sessão e histórico de 15 mensagens
      const aiResult = await this.generateReply(
        realTenantId,
        incomingMessage,
        history,
        dbConfig,
        { sessionTurn: nextCount }
      );

      let finalReply = aiResult.reply;

      // 9.1 Fluxo exclusivo do Orquestrador de Manipulação: se a triagem foi concluída, direciona para caixa livre
      if (isManipulacao) {
        const readyToRoute =
          Boolean(aiResult.manipulacaoReadyToRoute) ||
          Boolean(aiResult.transferredToHuman) ||
          isFinalTurn ||
          detectAiOutputHandoffIntent(finalReply).isHandoffOutput;

        if (readyToRoute) {
          const routeRes = await routeManipulacaoConversation({
            storeId: realTenantId,
            tenant,
            conversationId,
            instanceName: targetInstanceName,
            phoneNumber: cleanPhone,
            summaryText: aiResult.triageSummary || incomingMessage.slice(0, 180),
            customIntroText: finalReply || null,
            interactionCount: nextCount,
          });
          return {
            handled: routeRes.handled,
            replyText: routeRes.replyText,
            transferredToHuman: true,
            reason: routeRes.reason,
          };
        }
      }

      // 10. DUPLA GARANTIA (2ª Camada - Output Safety Net):
      // Se a resposta gerada pela IA contiver frases de transferência ("transfiro a conversa", "transferir", "vou te conectar",
      // "balconista humano", "continuar o atendimento", "chamei um dos nossos balconistas"), força IMEDIATAMENTE shouldHandoff = true!
      const outputHandoffCheck = detectAiOutputHandoffIntent(finalReply);
      const shouldHandoff =
        isFinalTurn ||
        checkoutCheck.isFinalCheckout ||
        inputHandoffCheck.isHumanRequested ||
        (handoffCheck as any).isBotActive === false ||
        outputHandoffCheck.isHandoffOutput;

      if (shouldHandoff) {
        const resolvedReason = inputHandoffCheck.isHumanRequested
          ? (inputHandoffCheck.reason || "HUMAN_REQUESTED")
          : outputHandoffCheck.isHandoffOutput
            ? (outputHandoffCheck.reason || "AI_OUTPUT_HANDOFF_TRIGGER")
            : isFinalTurn
              ? "MAX_INTERACTIONS_REACHED"
              : (checkoutCheck.isFinalCheckout ? "CHECKOUT_FINAL_CONFIRMATION" : "HUMAN_REQUESTED");

        console.log(`[AiAgentService] 🤝 Transbordo humano acionado (shouldHandoff=true, motivo=${resolvedReason}) para conversa ${conversationId}.`);

        // Se a transferência veio de pedido do cliente ou da própria resposta da IA, garante uma mensagem curta, completa e acolhedora SEM link da loja!
        let handoffReplyText = finalReply
          .replace(/\[(TRANSFERIR_ATENDIMENTO|TRANSFER_TO_HUMAN|HANDOFF_HUMAN|TRANSBORDO)\]/gi, "")
          .replace(/Para conferir mais detalhes[^\n]*/gi, "")
          .replace(/acesse o link abaixo[^\n]*/gi, "")
          .replace(/https?:\/\/[^\s]+/gi, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();

        if (
          inputHandoffCheck.isHumanRequested ||
          outputHandoffCheck.isHandoffOutput ||
          !handoffReplyText ||
          handoffReplyText.endsWith(",") ||
          handoffReplyText.endsWith(" e")
        ) {
          handoffReplyText = DEFAULT_HUMAN_HANDOFF_MESSAGE;
        } else if (isFinalTurn && !/balconista|atendente/i.test(handoffReplyText)) {
          handoffReplyText = `${handoffReplyText}\n\n${DEFAULT_HUMAN_HANDOFF_MESSAGE}`;
        }

        const dispatchResult = await this.dispatchBotReplyAndRecord(
          realTenantId,
          conversationId,
          targetInstanceName,
          cleanPhone,
          handoffReplyText,
          {
            isHandoff: true,
            handoffReason: resolvedReason,
            transitionMsg: DEFAULT_HUMAN_HANDOFF_MESSAGE,
            currentCount,
            nextCount,
            replyWithAudio: shouldReplyWithAudio,
            tenantAiConfig: dbConfig,
            incomingMessage
          }
        );

        if (!dispatchResult.success) {
          return { handled: false, transferredToHuman: true, reason: dispatchResult.error };
        }

        return {
          handled: true,
          replyText: handoffReplyText,
          transferredToHuman: true,
          reason: resolvedReason
        };
      }

      // 11. Interação normal do bot (quando shouldHandoff === false):
      // Remove apenas tags técnicas e âncoras falsas sem URL
      finalReply = finalReply
        .replace(/\[(TRANSFERIR_ATENDIMENTO|TRANSFER_TO_HUMAN|HANDOFF_HUMAN|TRANSBORDO)\]/gi, '')
        .replace(/👉\s*\*{0,2}\s*(?:Clique aqui para comprar|Confira aqui na loja|Acesse aqui|Compre aqui)\s*\*{0,2}(?!\s*https?:\/\/)/gi, '')
        .replace(/💬\s*\*?\*?Prefere continuar (por|aqui pelo)\s*WhatsApp\??\*?\*?[^\n]*/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      const dispatchResult = await this.dispatchBotReplyAndRecord(
        realTenantId,
        conversationId,
        targetInstanceName,
        cleanPhone,
        finalReply,
        {
          isHandoff: false,
          currentCount,
          nextCount,
          replyWithAudio: shouldReplyWithAudio,
          tenantAiConfig: dbConfig,
          incomingMessage
        }
      );

      if (!dispatchResult.success) {
        return {
          handled: false,
          transferredToHuman: false,
          reason: dispatchResult.error
        };
      }

      return {
        handled: true,
        replyText: finalReply,
        transferredToHuman: false
      };
    } catch (err: any) {
      console.error("[AiAgentService] Erro no processConversationTurn:", err.message);
      return {
        handled: false,
        transferredToHuman: false,
        reason: err.message
      };
    }
  }

  /**
   * Assistente de IA para Atendentes (Copilot interno de redação no chat)
   */
  public async generateCopilotAssistance(
    tenantId: string,
    action: 'fix' | 'empathy' | 'summarize' | 'expand' | 'cross_sell' | 'custom',
    text: string,
    customInstruction?: string
  ): Promise<{ suggestedText: string; action: string }> {
    if (!text && action !== 'expand') {
      throw new Error("Texto base é obrigatório para processamento da IA.");
    }

    // 1. Validar autorização do tenant no Super Admin usando resolução robusta
    const tenant = await this.verifyTenantAuthorization(tenantId, { allowCopilotOnly: true });

    const isCopilotAllowed = 
      tenant.is_ai_copilot_enabled === true || 
      tenant.is_ai_agent_enabled === true ||
      tenant.isaiagentenabled === true;

    if (!isCopilotAllowed) {
      const err = new Error("MÓDULO_NÃO_AUTORIZADO: O Assistente de IA para Atendentes não está liberado no plano desta drogaria. Solicite liberação no Super Admin.");
      (err as any).statusCode = 403;
      throw err;
    }

    const pharmacyName = tenant.name || "Nossa Farmácia";
    let effectiveConfig: AiAgentConfig = {
      enabled: true,
      provider: 'gemini',
      apiKey: '',
      model: 'auto'
    };

    if (tenant.ai_agent_config) {
      try {
        effectiveConfig = typeof tenant.ai_agent_config === 'string'
          ? JSON.parse(tenant.ai_agent_config)
          : tenant.ai_agent_config;
      } catch (e) {}
    }

    const provider = effectiveConfig.provider || 'gemini';
    const apiKey = effectiveConfig.apiKey?.trim() || (provider === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY);

    if (!apiKey) {
      throw new Error("Chave de API de IA não configurada no servidor ou na drogaria.");
    }

    // Definir prompt com base na ação
    let taskInstruction = "";
    let copilotCatalogContext = "";

    if (action === 'cross_sell' && text && text.trim().length >= 3) {
      try {
        const tenantKeys = Array.from(
          new Set([tenant.id, tenant.slug, tenantId].filter(Boolean).map(String))
        );
        const found = await this.searchProductsInDb(tenantKeys, text.trim(), 3);
        const anchor = (found || []).find((p: any) => Number(p.price) > 0);
        if (anchor) {
          const recs = await this.buildSmartProductRecommendations(tenantKeys, anchor);
          const lines: string[] = [];
          lines.push(
            `PRODUTO PRINCIPAL: ${anchor.name} — R$ ${(Number(anchor.price) || 0).toFixed(2).replace('.', ',')} (Estoque: ${anchor.stock} un)`
          );
          if (recs.siblingVariations.length > 0) {
            lines.push("OUTROS TAMANHOS / VARIAÇÕES DA MESMA LINHA EM ESTOQUE:");
            for (const v of recs.siblingVariations) {
              lines.push(
                `- ${v.sizeLabel}: ${v.product.name} — R$ ${(Number(v.product.price) || 0).toFixed(2).replace('.', ',')} (Estoque: ${v.product.stock} un)`
              );
            }
          }
          if (recs.complementaryItems.length > 0) {
            lines.push("ITENS COMPLEMENTARES / IMPULSO SUGERIDOS (NÃO CONTROLADOS):");
            for (const s of recs.complementaryItems) {
              lines.push(
                `- ${s.name} — R$ ${(Number(s.price) || 0).toFixed(2).replace('.', ',')} (${s._suggestionReason || s.suggestionBadge || "Complementar"})`
              );
            }
          }
          copilotCatalogContext = `\n\n[DADOS REAIS DO ESTOQUE DA FARMÁCIA PARA USAR NA RESPOSTA]:\n${lines.join("\n")}`;
        }
      } catch (copilotRecErr) {
        console.warn("[AiCopilot] Falha ao enriquecer cross_sell com catálogo:", copilotRecErr);
      }
    }

    switch (action) {
      case 'fix':
        taskInstruction = "Sua tarefa é CORRIGIR a ortografia, pontuação, acentuação e concordância gramatical da mensagem abaixo. Mantenha o sentido, o tom original e os termos técnicos farmacêuticos ou nomes comerciais de medicamentos intactos. Retorne APENAS o texto corrigido, sem explicações ou introduções.";
        break;
      case 'empathy':
        taskInstruction = `Sua tarefa é REESCREVER a mensagem para torná-la altamente acolhedora, empática, profissional e humanizada, adequada para o atendimento de balcão da farmácia "${pharmacyName}". Transmita cuidado genuíno com a saúde e bem-estar do cliente, com linguagem clara e calorosa. Retorne APENAS o texto aprimorado, sem explicações.`;
        break;
      case 'summarize':
        taskInstruction = "Sua tarefa é RESUMIR e tornar a mensagem o mais DIRETA, clara e concisa possível para leitura rápida no WhatsApp, mantendo todas as informações essenciais (preços, orientações, prazos). Retorne APENAS o texto resumido.";
        break;
      case 'expand':
        taskInstruction = `Sua tarefa é CRIAR uma mensagem de WhatsApp completa, profissional, educada e pronta para envio pelo atendente da farmácia "${pharmacyName}", a partir das anotações/tópicos soltos fornecidos. Seja atencioso, claro e bem estruturado com quebras de linha confortáveis. Retorne APENAS a mensagem pronta para envio.`;
        break;
      case 'cross_sell':
        taskInstruction = `Sua tarefa é APRIMORAR a mensagem do atendente da farmácia "${pharmacyName}" oferecendo de forma natural, gentil e consultiva (sem parecer robô ou vendedor invasivo) outros tamanhos disponíveis da mesma linha (quando pertinente) e 1 a 2 itens complementares ou de impulso listados nos DADOS REAIS DO ESTOQUE abaixo. NUNCA invente produtos ou preços fora da lista e NUNCA sugira medicamentos controlados. Retorne APENAS a mensagem pronta para envio no WhatsApp.${copilotCatalogContext}`;
        break;
      case 'custom':
        taskInstruction = `Sua tarefa é reescrever ou ajustar a mensagem de atendimento da farmácia "${pharmacyName}" seguindo estritamente esta instrução: "${customInstruction || 'Aprimorar a mensagem'}". Retorne APENAS o texto final pronto para envio.`;
        break;
    }

    const systemPrompt = `Você é o Copilot Especialista em Comunicação Farmacêutica da farmácia "${pharmacyName}".
Você auxilia atendentes humanos a redigirem mensagens perfeitas para clientes no WhatsApp.
REGRAS OBRIGATÓRIAS:
- Retorne SEMPRE E APENAS o texto final pronto para ser colado no WhatsApp.
- NUNCA inclua frases de introdução como "Aqui está a mensagem:", "Sugestão:", aspas extras ou comentários.
- Preserve números de telefone, links, valores em R$ e nomes de produtos/medicamentos informados.
${taskInstruction}`;

    const incomingMessage = text || (customInstruction || "Olá");
    let resultText = "";

    if (provider === 'openai') {
      const res = await this.callOpenAi(apiKey, effectiveConfig.model || 'gpt-4o-mini', systemPrompt, incomingMessage, [], '');
      resultText = res.reply;
    } else {
      const res = await this.callGemini(apiKey, effectiveConfig.model || 'auto', systemPrompt, incomingMessage, [], '');
      resultText = res.reply;
    }

    return {
      suggestedText: resultText.replace(/^["']|["']$/g, '').trim(),
      action
    };
  }

  /**
   * Consulta leve de variações da mesma linha (tamanhos) + sugestões complementares/impulso
   * usando o motor compartilhado `lib/productRecommendations.ts` (nunca sugere controlados).
   */
  private async buildSmartProductRecommendations(
    tenantIds: string[],
    anchorProduct: any
  ): Promise<{ siblingVariations: any[]; complementaryItems: any[] }> {
    if (!anchorProduct || !anchorProduct.id || !tenantIds || tenantIds.length === 0) {
      return { siblingVariations: [], complementaryItems: [] };
    }
    try {
      const supabase = supabaseAdmin;
      if (!supabase) return { siblingVariations: [], complementaryItems: [] };
      const selectCols =
        "id, name, price, stock, category, manufacturer, presentation, active_principle, requires_prescription, is_featured, promotional_price, promotion_type, original_price, image";

      const cleanCat = String(anchorProduct.category || "").replace(/[%_,()*\\'"`]/g, "").trim();
      const cleanManu = String(anchorProduct.manufacturer || "").replace(/[%_,()*\\'"`]/g, "").trim();
      const varFilters: string[] = [];
      if (cleanCat.length >= 3) varFilters.push(`category.ilike.%${cleanCat}%`);
      if (cleanManu.length >= 3 && cleanManu.toLowerCase() !== "outros") {
        varFilters.push(`manufacturer.ilike.%${cleanManu}%`);
      }

      const [varRes, generalRes] = await Promise.all([
        varFilters.length > 0
          ? supabase
              .from("products")
              .select(selectCols)
              .in("tenant_id", tenantIds)
              .neq("id", anchorProduct.id)
              .gt("stock", 0)
              .gt("price", 0)
              .or(varFilters.join(","))
              .limit(60)
          : Promise.resolve({ data: [] as any[] }),
        supabase
          .from("products")
          .select(selectCols)
          .in("tenant_id", tenantIds)
          .neq("id", anchorProduct.id)
          .gt("stock", 0)
          .gt("price", 0)
          .not("requires_prescription", "is", true)
          .order("is_featured", { ascending: false })
          .order("stock", { ascending: false })
          .limit(80),
      ]);

      const varPool = Array.isArray(varRes?.data) ? varRes.data : [];
      const generalPool = Array.isArray(generalRes?.data) ? generalRes.data : [];

      const exactLine = findExactLineVariations(anchorProduct, varPool);
      const siblingVariations = exactLine.exactSiblings
        .filter((s) => !s.isCurrent && Number(s.product.stock) > 0)
        .slice(0, 5);

      const excludeIds = [
        String(anchorProduct.id),
        ...siblingVariations.map((s) => String(s.product.id)),
      ];

      const mergedCrossPool = [...varPool, ...generalPool].filter((p) =>
        isEligibleForCrossSell(p)
      );

      const complementaryItems = findComplementarySuggestions(anchorProduct, mergedCrossPool, {
        limit: 2,
        shuffleSeed: `${tenantIds[0]}:${anchorProduct.id}:${new Date().toISOString().slice(0, 10)}`,
        excludeIds,
        preferBlock1Count: 2,
      });

      return { siblingVariations, complementaryItems };
    } catch (err) {
      console.warn("[AiAgentService] Erro ao gerar recomendações compartilhadas:", err);
      return { siblingVariations: [], complementaryItems: [] };
    }
  }

  /**
   * Busca inteligente de produtos no Supabase com suporte a:
   * - Decomposição em princípio ativo e dosagem (ex: "dipirona 500mg" -> "dipirona" + ["500mg", "500 mg", "500%mg%"])
   * - Filtro PRIORITÁRIO estrito pela dosagem especificada pelo cliente
   * - Só inclui outras dosagens (como 1g) se NÃO existir NENHUM produto com a dosagem solicitada em estoque
   * - Filtro estrito de estoque ativo (> 0)
   * - Ordenação pelo MENOR PREÇO (custo-benefício)
   * - Retorno de 4 a 6 opções
   */
  /**
   * Busca inteligente de produtos no Supabase com suporte a:
   * - Decomposição em princípio ativo e dosagem
   * - Dicionário de abreviações farmacêuticas e ERPs (FRA, COMP, CR DENT, ABS, DESOD, XPE, SOL, POM, SAB)
   * - Busca Multi-Coluna (name, category, description, active_principle)
   * - Fallback progressivo por termos específicos (ex: babysec) e reordenação por relevância em name + category
   * - Filtro estrito de preço positivo (> 0) e estoque ativo (> 0)
   * - Ordenação pelo menor preço / melhor relevância
   */
  public async searchProductsInDb(
    tenantIds: string[],
    searchTerm: string,
    limit: number = 6
  ): Promise<any[]> {
    if (!searchTerm || !searchTerm.trim() || tenantIds.length === 0) {
      return [];
    }

    // 1. Limpeza de interjeições conversacionais, extração de tamanho exato e dosagem
    const { cleaned: cleanedTerm, terms: searchWords } = cleanSearchInterjections(searchTerm);
    const termToUse = cleanedTerm || searchTerm;

    const { detectedDosage, isDrops, isSyrup, isTablets } =
      extractDosageAndPresentation(searchTerm);

    const detectedSize = extractProductSize(searchTerm);

    const normalized = termToUse
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .trim();

    // Palavras genéricas da farmácia para identificar especificidade
    const GENERIC_PHARMA_WORDS = new Set([
      "remedio", "remedios", "medicamento", "medicamentos", "generico", "genericos",
      "similar", "similares", "fralda", "fraldas", "fra", "fr", "comprimido", "comprimidos",
      "cpr", "comp", "cp", "cpl", "gotas", "gota", "gts", "sol", "solucao", "xarope",
      "xaropes", "xpe", "pomada", "pomadas", "pom", "creme", "cr", "dental", "dent",
      "absorvente", "absorventes", "abs", "desodorante", "desodorantes", "desod", "aero",
      "sabonete", "sabonetes", "sab", "capsula", "capsulas", "pilula", "pilulas",
      "caixa", "cartela", "un", "unidades", "mg", "g", "ml", "tamanho", "tam"
    ]);

    const SIZE_TOKEN_SET = new Set([
      "rn", "pp", "xp", "p", "m", "g", "gg", "xg", "eg", "xxg", "exg", "xxxg", "tamanho", "tam", "t"
    ]);

    // Extrai tokens relevantes de busca textual (removendo tokens de tamanho isolados para que 'g' não dê match em 'MEGA' ou 'JUMBO')
    let rawTokens = normalized
      .split(/\s+/)
      .filter(t => t.length >= 2 && (!detectedSize || !SIZE_TOKEN_SET.has(t)));

    if (rawTokens.length === 0 && searchWords.length > 0) {
      rawTokens = searchWords.filter(t => t.length >= 2 && (!detectedSize || !SIZE_TOKEN_SET.has(t)));
    }

    // Se o cliente buscou apenas pelo tamanho (ex: "tamanho G" ou "tam G"), assume busca por fraldas daquele tamanho
    if (rawTokens.length === 0 && detectedSize) {
      rawTokens = ["fralda"];
    }

    // Detecta frases compostas como "creme dental" ou "pasta de dente"
    const hasCremeDental = normalized.includes("creme dental") || normalized.includes("pasta de dente") || normalized.includes("pasta dental");

    // Detecta se é uma busca de fralda (para não misturar lenço/toalha umedecida, sabonete, shampoo ou fita quando o cliente pediu fralda)
    const isDiaperSearch =
      /\b(fraldas?|fra|babysec|pampers|huggies|mamypoko|pompom|looping|hipopo|bigfral|tena|cotidian|geriatex)\b/i.test(normalized) &&
      !/\b(toalha|lenco|sabonete|sab|shampoo|sh|condicionador|cond|pomada|fita|creme)\b/i.test(normalized);

    const isNonDiaperHygieneProduct = (prod: any): boolean => {
      const pName = String(prod?.name || "");
      return (
        /\b(TOALHA\s+UMED|LENCO\s+UMED|LENÇO\s+UMED|FITA\s+PARA\s+FRALDAS|ALCACHFRA|\d+FRA\b)\b/i.test(pName) ||
        /^(?:SAB|SABONETE|SH|SHAMPOO|COND|CONDICIONADOR|LENCO|TOALHA)\b/i.test(pName.trim())
      );
    };

    // Identifica termos específicos/marcas (ex: "babysec", "dorflex", "pampers", "neosaldina")
    const specificTerms = rawTokens.filter(t => !GENERIC_PHARMA_WORDS.has(t));
    const genericTerms = rawTokens.filter(t => GENERIC_PHARMA_WORDS.has(t));

    // Ordena colocando termos específicos/marcas primeiro
    const orderedTokens = [...specificTerms, ...genericTerms];
    const uniqueTokens = Array.from(new Set(orderedTokens));

    // Construtor de cláusula OR multi-coluna para um termo e suas expansões de ERP
    const buildMultiColumnClauseForTerm = (t: string): string => {
      const norm = t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      const expansions = new Set<string>([norm]);

      // Aplica expansões de ERP cadastradas
      const expList = PHARMA_EXPANSIONS[norm];
      if (expList) {
        expList.forEach(e => expansions.add(e.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()));
      }

      // Trata plural simples (ex: "fraldas" -> "fralda", "pomadas" -> "pomada")
      if (norm.endsWith("s") && norm.length > 3) {
        const sing = norm.slice(0, -1);
        expansions.add(sing);
        if (PHARMA_EXPANSIONS[sing]) {
          PHARMA_EXPANSIONS[sing].forEach(e => expansions.add(e.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()));
        }
      }

      if (hasCremeDental && (norm === "creme" || norm === "dental" || norm === "pasta" || norm === "dente")) {
        expansions.add("cr dent");
        expansions.add("gel dent");
        expansions.add("dent");
      }

      const clauses: string[] = [];
      for (const exp of expansions) {
        if (!exp) continue;
        clauses.push(`name.ilike.%${exp}%`);
        clauses.push(`category.ilike.%${exp}%`);
        clauses.push(`description.ilike.%${exp}%`);
        clauses.push(`active_principle.ilike.%${exp}%`);
      }
      return clauses.join(",");
    };

    const productSelectFields = "id, name, price, stock, presentation, category, active_principle, description, requires_prescription, promotional_price, promo_type, promo_buy_qty, promo_pay_qty, promo_progressive_price, promo_start_date, promo_end_date, promotion_type, buy_x, pay_y, discount_qty_threshold, discount_qty_percentage";

    // Função de pontuação e ranking em memória com base em match em name, category, description, active_principle e validação estrita de tamanho
    const scoreProductMatch = (product: any, allQueryTokens: string[]): number => {
      if (!product) return 0;

      // Validação estrita de tamanho: se o cliente pediu tamanho exato (ex: G), rejeita imediatamente qualquer outro tamanho (ex: JUMBO M, XG, P)
      if (detectedSize && !productMatchesSize(product, detectedSize)) {
        return 0;
      }

      // Se a busca é de fralda, não inclui toalha umedecida, sabonete, condicionador ou fita
      if (isDiaperSearch && isNonDiaperHygieneProduct(product)) {
        return 0;
      }

      let score = 0;
      const pName = (product.name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const pCat = (product.category || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const pDesc = (product.description || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const pAct = (product.active_principle || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const pPres = (product.presentation || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

      let matchedTokensCount = 0;
      let matchedSpecificCount = 0;

      for (const tok of allQueryTokens) {
        const normTok = tok.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (normTok.length < 2) continue;

        const expansions = new Set<string>([normTok]);
        if (PHARMA_EXPANSIONS[normTok]) {
          PHARMA_EXPANSIONS[normTok].forEach(e => expansions.add(e.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")));
        }
        if (normTok.endsWith("s") && normTok.length > 3) {
          expansions.add(normTok.slice(0, -1));
        }

        const matchInName = Array.from(expansions).some(e => pName.includes(e));
        const matchInCat = Array.from(expansions).some(e => pCat.includes(e));
        const matchInAct = Array.from(expansions).some(e => pAct.includes(e));
        const matchInDesc = Array.from(expansions).some(e => pDesc.includes(e));
        const matchInPres = Array.from(expansions).some(e => pPres.includes(e));

        if (matchInName) score += 10;
        if (matchInCat) score += 6; // Fralda bate com categoria "Fraldas"!
        if (matchInAct) score += 8;
        if (matchInPres) score += 4;
        if (matchInDesc) score += 2;

        if (matchInName || matchInCat || matchInAct || matchInPres) {
          matchedTokensCount++;
        }

        // Bônus se termo específico de marca bater no nome
        if (specificTerms.includes(normTok) && (matchInName || matchInAct)) {
          score += 20;
          matchedSpecificCount++;
        }
      }

      // Se o cliente especificou uma marca/produto específico (ex: "babysec") e o produto NÃO é dessa marca, zera o score para não misturar outras marcas
      if (specificTerms.length > 0 && matchedSpecificCount === 0) {
        return 0;
      }

      // Bônus se bateu com o tamanho exato solicitado pelo cliente
      if (detectedSize && productMatchesSize(product, detectedSize)) {
        score += 35;
      }

      // Bônus proporcional se bateu com todos os termos da frase do cliente
      if (allQueryTokens.length > 1 && matchedTokensCount === allQueryTokens.length) {
        score += 25;
      }

      // Bônus de apresentação solicitada (gotas, comprimidos, xarope)
      if (isDrops && isProductDrops(product)) score += 12;
      if (isTablets && isProductTablets(product)) score += 10;
      if (isSyrup && isProductSyrup(product)) score += 12;

      return score;
    };

    // Limite amplo de busca no banco para garantir que todos os tamanhos de uma linha (Jumbo, Premium, Mega, Hiper, Giga) sejam avaliados
    const dbFetchLimit = Math.max(limit * 25, 150);

    // =========================================================================
    // 1º PASSO: BUSCA ONDE OS TERMOS BATAM NO name OU category OU description OU active_principle
    // =========================================================================
    if (uniqueTokens.length > 0) {
      let qStep1 = supabaseAdmin
        .from("products")
        .select(productSelectFields)
        .in("tenant_id", tenantIds)
        .gt("price", 0)
        .gt("stock", 0)
        .order("price", { ascending: true });

      // Prioriza filtrar no banco pelo termo mais específico (ex: "babysec") para trazer 100% da linha daquela marca sem estourar limite
      const primaryTokenForSql = specificTerms.length > 0 ? specificTerms[0] : uniqueTokens[0];
      const primaryClause = buildMultiColumnClauseForTerm(primaryTokenForSql);
      if (primaryClause) {
        qStep1 = qStep1.or(primaryClause);
      }

      if (detectedDosage) {
        if (detectedDosage === "500mg" || detectedDosage === "0.5g" || detectedDosage === "0,5g") {
          qStep1 = qStep1.ilike("name", "%500%mg%");
        } else if (detectedDosage === "1g" || detectedDosage === "1000mg") {
          qStep1 = qStep1.or("name.ilike.%1%g%,name.ilike.%1000%mg%");
        } else if (detectedDosage === "750mg") {
          qStep1 = qStep1.ilike("name", "%750%mg%");
        }
      }

      try {
        const { data: step1Data, error: step1Err } = await qStep1.limit(dbFetchLimit);
        if (!step1Err && step1Data && step1Data.length > 0) {
          // Pontua e reordena por relevância e custo-benefício (scoreProductMatch já aplica productMatchesSize estrito)
          const scored = step1Data
            .map(p => ({ product: p, score: scoreProductMatch(p, uniqueTokens) }))
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score || Number(a.product.price) - Number(b.product.price));

          let finalProds = scored.map(item => item.product);

          // Filtro rigoroso adicional de tamanho exato
          if (detectedSize) {
            finalProds = finalProds.filter(p => productMatchesSize(p, detectedSize));
          }

          // Filtra apresentação se cliente pediu gotas expressamente
          if (isDrops) {
            const dropsOnly = finalProds.filter(isProductDrops);
            if (dropsOnly.length > 0) {
              finalProds = dropsOnly;
            }
          }

          if (finalProds.length > 0) {
            const seen = new Set<string>();
            const unique = finalProds.filter(p => {
              const lbl = formatMedicineLabel(p).toLowerCase();
              if (seen.has(lbl)) return false;
              seen.add(lbl);
              return true;
            });
            return unique.slice(0, limit);
          }
        }
      } catch (err: any) {
        console.warn("[searchProductsInDb] Erro no Passo 1 multi-coluna:", err.message);
      }
    }

    // =========================================================================
    // 2º PASSO (FALLBACK OBRIGATÓRIO): BUSCA POR PALAVRAS INDIVIDUALMENTE
    // Priorizando a marca/termo mais específico (ex: "babysec") e ordenando por relevância em name + category
    // =========================================================================
    if (uniqueTokens.length > 0) {
      console.log(`[searchProductsInDb] Passo 1 retornou 0 produtos. Acionando Fallback Progressivo para tokens:`, uniqueTokens);
      const candidateMap = new Map<string, any>();

      // Prioriza buscar pelo termo mais específico primeiro (ex: "babysec")
      for (const tok of uniqueTokens) {
        const clause = buildMultiColumnClauseForTerm(tok);
        if (!clause) continue;

        try {
          const { data: tokData } = await supabaseAdmin
            .from("products")
            .select(productSelectFields)
            .in("tenant_id", tenantIds)
            .gt("price", 0)
            .gt("stock", 0)
            .or(clause)
            .order("price", { ascending: true })
            .limit(dbFetchLimit);

          if (tokData && tokData.length > 0) {
            for (const p of tokData) {
              if (p && p.id && !candidateMap.has(p.id)) {
                candidateMap.set(p.id, p);
              }
            }
          }
        } catch (_) {}

        if (candidateMap.size >= dbFetchLimit) {
          break;
        }
      }

      const allCandidates = Array.from(candidateMap.values());
      if (allCandidates.length > 0) {
        const scoredCandidates = allCandidates
          .map(p => ({
            product: p,
            score: scoreProductMatch(p, uniqueTokens)
          }))
          .filter(item => item.score > 0)
          .sort((a, b) => b.score - a.score || Number(a.product.price) - Number(b.product.price));

        let finalProds = scoredCandidates.map(item => item.product);

        if (detectedSize) {
          finalProds = finalProds.filter(p => productMatchesSize(p, detectedSize));
        }

        if (isDrops) {
          const drops = finalProds.filter(isProductDrops);
          if (drops.length > 0) finalProds = drops;
        }

        const seen = new Set<string>();
        const unique = finalProds.filter(p => {
          const lbl = formatMedicineLabel(p).toLowerCase();
          if (seen.has(lbl)) return false;
          seen.add(lbl);
          return true;
        });

        return unique.slice(0, limit);
      }
    }

    return [];
  }

  private async executeToolCall(
    name: string,
    args: any,
    tenant?: any,
    storeLink?: string,
    userMessage?: string
  ): Promise<any> {
    if (resolveTenantStoreType(tenant) === "manipulacao") {
      return {
        manipulacao: true,
        mensagem: "Esta loja é uma Farmácia de Manipulação. Não consulte catálogo ou estoque pronto de drogaria; acolha a solicitação e encaminhe para a equipe de atendimento elaborar o orçamento."
      };
    }

    if (name === "consultar_dados_loja") {
      const tenantId = tenant?.id;
      let freshTenant = tenant || {};
      if (tenantId) {
        try {
          const { data: dbTenant } = await supabaseAdmin
            .from("tenants")
            .select("*")
            .eq("id", tenantId)
            .maybeSingle();
          if (dbTenant) {
            freshTenant = { ...freshTenant, ...dbTenant };
          }
        } catch (e: any) {
          console.warn("[consultar_dados_loja] Erro ao consultar tenant no Supabase:", e.message);
        }
      }

      const regData = freshTenant.smart_banners?._regulatoryData || {};
      const street = freshTenant.street || "";
      const number = freshTenant.address_number || freshTenant.numero || "";
      const comp = freshTenant.complement || freshTenant.complemento || "";
      const neighborhood = freshTenant.neighborhood || freshTenant.bairro || "";
      const city = freshTenant.city || freshTenant.cidade || "";
      const state = freshTenant.state || freshTenant.uf || "";
      const cep = freshTenant.cep || "";

      let endereco = freshTenant.full_address || freshTenant.fullAddress || "";
      if (!endereco && (street || city)) {
        const streetComp = `${street}${number ? ', ' + number : ''}${comp ? ' (' + comp + ')' : ''}`.trim();
        const cityState = `${city}${city && state ? ' - ' + state : (state || '')}`.trim();
        endereco = [streetComp, neighborhood, cityState, cep ? `CEP: ${cep}` : ''].filter(Boolean).join(" - ");
      }

      let officialLink = freshTenant.welcome_message_link;
      if (!officialLink) {
        if (freshTenant.custom_domain) {
          officialLink = `https://${freshTenant.custom_domain.replace(/^https?:\/\//, '')}`;
        } else if (freshTenant.slug) {
          const cleanSub = freshTenant.slug.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
          officialLink = `https://${cleanSub}.farmaflow.online`;
        } else {
          officialLink = `https://${freshTenant.slug || freshTenant.id || 'loja'}.farmaflow.online`;
        }
      }
      officialLink = ensureStoreUrlCacheBuster(officialLink);

      return {
        nome_oficial: freshTenant.name || freshTenant.nome_loja || "Nossa Drogaria",
        razao_social: freshTenant.razao_social || regData.razao_social || freshTenant.name || "",
        cnpj: freshTenant.cnpj || regData.cnpj || "Cadastrado no sistema",
        link_loja_online: officialLink || storeLink || "https://farmaflow.online",
        horarios_atendimento: freshTenant.horario_funcionamento || regData.horario_funcionamento || "Segunda a Sábado das 07:00h às 22:00h",
        politica_entrega: (() => {
          const dSettings = freshTenant.delivery_settings || freshTenant.deliverySettings;
          if (dSettings && dSettings.enabled !== false) {
            const dType = dSettings.delivery_fee_type || dSettings.type || "fixed";
            if (dType === "neighborhood") {
              const actNeighs = (dSettings.neighborhoods || []).filter((n: any) => n.active !== false);
              return `Tele-entrega rápida calculada por BAIRRO. Bairros atendidos: ${actNeighs.map((n: any) => `${n.name} (R$ ${Number(n.fee).toFixed(2)})`).join(', ')}.`;
            } else if (dType === "fixed") {
              return `Tele-entrega rápida com taxa fixa de R$ ${Number(dSettings.fee || 0).toFixed(2)}.`;
            } else {
              return "Tele-entrega rápida com taxa calculada pela distância em KM até o endereço.";
            }
          }
          return "Tele-entrega rápida (delivery) no mesmo dia. Não realizamos retirada física na loja.";
        })(),
        endereco: endereco || "Consulte em nossa loja online",
        whatsapp: freshTenant.whatsapp || freshTenant.telefone_contato || regData.telefone_contato || "",
        telefone_contato: freshTenant.telefone_contato || regData.telefone_contato || freshTenant.whatsapp || "",
        farmaceutico_responsavel: freshTenant.farmaceutico_responsavel || regData.farmaceutico_responsavel || "Consulte em loja",
        crf: freshTenant.crf || regData.crf || "Consulte em loja"
      };
    }

    if (name === "buscar_produtos") {
      let rawTerm = String(args?.termo || args?.query || "").trim();
      if (!rawTerm) {
        return { total: 0, produtos: [], mensagem: "Nenhum termo informado para busca." };
      }

      // 1. Limpa conversas e interjeições ("ah", "show", "bom dia", "boa noite", "tem", "quero", "qual", "preço", "valor", "de", "da", "do", "ai", "aí")
      const { cleaned: cleanedTerm } = cleanSearchInterjections(rawTerm);
      let termo = cleanedTerm && cleanedTerm.length >= 2 ? cleanedTerm : rawTerm;

      // Se o usuário especificou dosagem, forma ou tamanho na mensagem (ex: 500mg, gotas, comprimidos, tamanho G) e o termo da IA omitiu, adiciona
      if (userMessage) {
        const userDosage = extractDosageAndPresentation(userMessage);
        const termDosage = extractDosageAndPresentation(termo);
        if (userDosage.detectedDosage && !termDosage.detectedDosage) {
          termo = `${termo} ${userDosage.detectedDosage}`;
        }
        if (userDosage.isDrops && !termDosage.isDrops) {
          termo = `${termo} gotas`;
        } else if (userDosage.isTablets && !termDosage.isTablets) {
          termo = `${termo} comprimidos`;
        } else if (userDosage.isSyrup && !termDosage.isSyrup) {
          termo = `${termo} xarope`;
        }
        const userSize = extractProductSize(userMessage);
        const termSize = extractProductSize(termo);
        if (userSize && !termSize) {
          termo = `${termo} tamanho ${userSize}`;
        }
      }

      const tenantIds = Array.from(
        new Set(
          [
            tenant?.id,
            tenant?.slug,
            tenant?.network_id,
            tenant?.networkid
          ].filter(Boolean)
        )
      );

      try {
        const prods = await this.searchProductsInDb(
          tenantIds.length > 0 ? tenantIds : [tenant?.id || ''],
          termo,
          5
        );

        const effectiveStoreLink = storeLink || (tenant?.custom_domain ? `https://${tenant.custom_domain}` : `https://${tenant?.slug || tenant?.id || 'loja'}.farmaflow.online`);

        const items = (prods || [])
          .filter((p: any) => Number(p.price) > 0 && Number(p.stock ?? 1) > 0)
          .map((p: any) => {
          const promoTag = getProductPromotionTag(p);
          const rawLabel = `${formatMedicineLabel(p)}${promoTag}`;
          return {
            id: p.id,
            nome: p.name,
            nome_formatado: formatToWhatsAppMarkdown(rawLabel),
            promocao_ativa: promoTag ? promoTag.trim() : null,
            apresentacao: p.presentation || "",
            preco: Number(p.price) || 0,
            preco_formatado: `R$ ${(Number(p.price) || 0).toFixed(2)}`,
            preco_promocional: p.promotional_price ? Number(p.promotional_price) : null,
            estoque: Number(p.stock) || 0,
            disponivel: (Number(p.stock) || 0) > 0,
            principio_ativo: p.active_principle || "",
            exige_receita: Boolean(p.requires_prescription),
            link_produto: `${effectiveStoreLink}?produto=${p.id}`
          };
        });

        let outrosTamanhosMesmaLinha: any[] = [];
        let sugestoesComplementares: any[] = [];
        if (prods && prods.length > 0) {
          const recHints = await this.buildSmartProductRecommendations(
            tenantIds.length > 0 ? tenantIds : [tenant?.id || ''],
            prods[0]
          );
          outrosTamanhosMesmaLinha = recHints.siblingVariations.map((v: any) => ({
            id: v.product.id,
            tamanho: v.sizeLabel,
            nome: v.product.name,
            preco_formatado: `R$ ${(Number(v.product.price) || 0).toFixed(2)}`,
            estoque: Number(v.product.stock) || 0,
            link_produto: `${effectiveStoreLink}?produto=${v.product.id}`
          }));
          sugestoesComplementares = recHints.complementaryItems.map((s: any) => ({
            id: s.id,
            nome: s.name,
            preco_formatado: `R$ ${(Number(s.price) || 0).toFixed(2)}`,
            motivo: s._suggestionReason || s.suggestionBadge || "Complementar",
            estoque: Number(s.stock) || 0,
            link_produto: `${effectiveStoreLink}?produto=${s.id}`
          }));
        }

        return {
          total: items.length,
          termo_buscado: termo,
          produtos: items,
          outros_tamanhos_mesma_linha: outrosTamanhosMesmaLinha,
          sugestoes_complementares: sugestoesComplementares,
          link_loja_geral: effectiveStoreLink,
          regras_obrigatorias_atendimento: [
            "1. 'DIPIRONA MONO' (Monoidratada) e 'DIPIRONA SODICA' são rigorosamente o mesmo medicamento (Dipirona).",
            "2. Maxalgina, Dipimed, Novalgina e Nevraldor são nomes comerciais de Dipirona. Frascos de 10ml e 20ml com 'GTS' ou 'SOL' SÃO gotas! NUNCA diga que são '(solução, mas não em gotas)'.",
            "3. Se o cliente pediu gotas e houver produtos com GTS ou SOL (10ml, 20ml) na lista, ELE ESTÁ DISPONÍVEL! Diga imediatamente que temos em gotas e NUNCA ofereça comprimidos.",
            "4. EXIBIÇÃO COMPLETA DO ESTOQUE POR TAMANHO: Se houver mais de 3 opções válidas na lista (especialmente para um tamanho solicitado como G, M, P, XG, XXG), liste as principais opções encontradas ordenadas por preço ou quantidade (até 4 ou 5 opções numeradas com 1️⃣, 2️⃣, 3️⃣, 4️⃣, 5️⃣, destacando a primeira com ⭐ Mais econômica). NUNCA inclua produtos de tamanho M quando o cliente pedir tamanho G na lista principal. Use `outros_tamanhos_mesma_linha` se o tamanho pedido estiver esgotado ou se o cliente perguntar sobre outros tamanhos.",
            "5. PROMOÇÕES ATIVAS: Se o produto tiver promoção ativa (ex: 'Leve 3 Pague 2' ou desconto progressivo), DESTAQUE esta promoção na mensagem para encantar o cliente.",
            "6. CROSS-SELL NATURAL: Quando fizer sentido, você pode sugerir de forma leve 1 ou 2 itens de `sugestoes_complementares` (todos já validados como não controlados e em estoque)."
          ]
        };
      } catch (e: any) {
        console.warn("[buscar_produtos] Erro ao consultar produtos:", e.message);
        return {
          total: 0,
          termo_buscado: termo,
          produtos: [],
          mensagem: "Erro ao consultar estoque no momento."
        };
      }
    }

    return { error: `Ferramenta não encontrada: ${name}` };
  }

  private async callGemini(
    apiKey: string,
    modelName: string,
    systemInstruction: string,
    incomingMessage: string,
    chatHistory: AiChatMessage[],
    storeLink: string,
    tenant?: any,
    options?: { disableTools?: boolean }
  ): Promise<AiAgentExecutionResult> {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const baseContents: any[] = [];
    for (const msg of chatHistory.slice(-15)) {
      const role = (msg.role === 'user') ? 'user' : 'model';
      baseContents.push({
        role,
        parts: [{ text: msg.content }]
      });
    }
    baseContents.push({
      role: 'user',
      parts: [{ text: incomingMessage }]
    });

    const tools: any[] = [];
    if (tenant && !options?.disableTools) {
      tools.push({
        functionDeclarations: [
          {
            name: "consultar_dados_loja",
            description: "Retorna o nome oficial, link da loja online, horários de atendimento/delivery, endereço e WhatsApp da drogaria atual.",
            parameters: {
              type: Type.OBJECT,
              properties: {}
            }
          },
          {
            name: "buscar_produtos",
            description: "Consulta estoque, dosagens e preços em tempo real no banco de dados da drogaria.",
            parameters: {
              type: Type.OBJECT,
              properties: {
                termo: {
                  type: Type.STRING,
                  description: "Nome do produto, medicamento ou princípio ativo a ser consultado."
                }
              },
              required: ["termo"]
            }
          }
        ]
      });
    }

    const geminiConfig: any = {
      systemInstruction,
      temperature: 0.4,
      maxOutputTokens: 1000
    };
    if (tools.length > 0) {
      geminiConfig.tools = tools;
    }

    const candidateModels = await resolveGeminiCandidateModels({
      apiKey,
      preferredModel: modelName,
      includePro: false,
    });
    const modelsToTry =
      candidateModels.length > 0
        ? candidateModels
        : await resolveGeminiCandidateModels({
            apiKey,
            preferredModel: modelName,
            includePro: true,
          });

    const invokeWith30sTimeout = async (targetModel: string, callContents: any[]) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          ai.models.generateContent({
            model: targetModel,
            contents: callContents,
            config: geminiConfig
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const timeoutErr = new Error(`Timeout após 30s em Gemini (${targetModel}).`) as any;
              timeoutErr.statusCode = 408;
              reject(timeoutErr);
            }, 30000);
          })
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    let lastErr: any = null;
    for (const targetModel of modelsToTry) {
      try {
        const contents: any[] = baseContents.map((item) => ({
          role: item.role,
          parts: [...item.parts],
        }));

        let response = await invokeWith30sTimeout(targetModel, contents);

        let rounds = 0;
        while (response.functionCalls && response.functionCalls.length > 0 && rounds < 3) {
          rounds++;
          const functionCalls = response.functionCalls;
          const candidateContent = response.candidates?.[0]?.content;
          if (candidateContent) {
            contents.push(candidateContent);
          } else {
            contents.push({
              role: 'model',
              parts: functionCalls.map(c => ({ functionCall: c }))
            });
          }

          const responseParts: any[] = [];
          for (const call of functionCalls) {
            const toolResult = await this.executeToolCall(call.name, call.args, tenant, storeLink, incomingMessage);
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: { result: toolResult }
              }
            });
          }

          contents.push({
            role: 'user',
            parts: responseParts
          });

          response = await invokeWith30sTimeout(targetModel, contents);
        }

        const rawReply = response.text || "Desculpe, não consegui processar a resposta no momento. Por favor, tente novamente.";
        const cleanedReply = rawReply
          .replace(/\[(https?:\/\/[^\s\]]+)\]\(\1\)/gi, '$1')
          .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, '$1 ($2)');

        return {
          reply: cleanedReply.trim(),
          provider: 'gemini',
          model: targetModel,
          storeLinkUsed: storeLink
        };
      } catch (err: any) {
        lastErr = err;
        const details = extractAiErrorDetails(err);
        if (details.kind === "model_unavailable") {
          blacklistUnavailableGeminiModel(targetModel, details.sanitizedDetail, apiKey);
          continue;
        }
        if (details.kind === "auth_error") {
          break;
        }
        // 408/timeout, 429 rate limit, 503 high demand, etc.: avança imediatamente para o próximo modelo Gemini
        continue;
      }
    }

    const errMsg = lastErr?.message || String(lastErr || "Erro desconhecido");
    console.error("[AiAgentService] Gemini Error:", errMsg);

    if (errMsg.includes("API_KEY_SERVICE_BLOCKED") || errMsg.includes("blocked") || errMsg.includes("PERMISSION_DENIED")) {
      throw new Error("A Chave de API informada está com o serviço de IA bloqueado ou possui restrições de API no Google Cloud. Crie uma chave nova e irrestrita no Google AI Studio (https://aistudio.google.com/app/apikey).");
    }

    if (errMsg.includes("API key not valid") || errMsg.includes("API_KEY_INVALID") || errMsg.includes("401")) {
      throw new Error("A Chave de API do Google Gemini é inválida. Verifique se copiou a chave completa sem espaços.");
    }

    if (errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("429") || errMsg.includes("quota")) {
      throw new Error("Limite de requisições ou cota do Google Gemini atingida temporariamente. Aguarde 1 minuto ou utilize outra chave de API.");
    }

    if (errMsg.includes("models/") || errMsg.includes("not found") || errMsg.includes("no longer available") || errMsg.includes("404")) {
      throw new Error(`Nenhum modelo Gemini compatível respondeu com esta chave (${modelsToTry.join(', ') || modelName}). Selecione o modo Automático nas configurações.`);
    }

    throw new Error(`Erro no Google Gemini: ${errMsg.slice(0, 180)}`);
  }

  private async callOpenAi(
    apiKey: string,
    modelName: string,
    systemInstruction: string,
    incomingMessage: string,
    chatHistory: AiChatMessage[],
    storeLink: string,
    tenant?: any,
    options?: { disableTools?: boolean }
  ): Promise<AiAgentExecutionResult> {
    try {
      const messages: any[] = [
        { role: 'system', content: systemInstruction }
      ];

      for (const msg of chatHistory.slice(-15)) {
        const role = (msg.role === 'user') ? 'user' : 'assistant';
        messages.push({ role, content: msg.content });
      }

      messages.push({ role: 'user', content: incomingMessage });

      const targetModel = modelName || 'gpt-4o-mini';

      const openAiTools = (tenant && !options?.disableTools) ? [
        {
          "type": "function",
          "function": {
            "name": "consultar_dados_loja",
            "description": "Retorna o nome oficial, link da loja online, horários de atendimento/delivery, endereço e WhatsApp da drogaria atual.",
            "parameters": { "type": "object", "properties": {} }
          }
        },
        {
          "type": "function",
          "function": {
            "name": "buscar_produtos",
            "description": "Consulta estoque, dosagens e preços em tempo real no banco de dados da drogaria.",
            "parameters": {
              "type": "object",
              "properties": {
                "termo": {
                  "type": "string",
                  "description": "Nome do produto, medicamento ou princípio ativo a ser consultado."
                }
              },
              "required": ["termo"]
            }
          }
        }
      ] : undefined;

      const requestBody: any = {
        model: targetModel,
        messages,
        temperature: 0.4,
        max_tokens: 1000
      };
      if (openAiTools) {
        requestBody.tools = openAiTools;
      }

      let res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify(requestBody)
      });

      if (!res.ok) {
        const errText = await res.text();
        let errorMsg = `Erro na API OpenAI (${res.status})`;
        try {
          const errJson = JSON.parse(errText);
          if (errJson.error?.message) {
            errorMsg = errJson.error.message;
          }
        } catch (e) {
          errorMsg = errText;
        }

        if (res.status === 401 || errorMsg.includes("Incorrect API key")) {
          throw new Error("Chave de API da OpenAI inválida ou não autorizada. Verifique sua chave no painel da OpenAI.");
        }
        if (res.status === 429 || errorMsg.includes("quota")) {
          throw new Error("Limite de saldo/créditos ou cota da OpenAI atingido. Verifique o faturamento da sua conta OpenAI.");
        }

        throw new Error(`Erro na OpenAI: ${errorMsg}`);
      }

      let data = await res.json();
      let assistantMsg = data.choices?.[0]?.message;

      // Loop de execução autônoma de ferramentas OpenAI
      let rounds = 0;
      while (assistantMsg?.tool_calls && assistantMsg.tool_calls.length > 0 && rounds < 3) {
        rounds++;
        messages.push(assistantMsg);

        for (const toolCall of assistantMsg.tool_calls) {
          let callArgs: any = {};
          try {
            callArgs = toolCall.function?.arguments ? JSON.parse(toolCall.function.arguments) : {};
          } catch (_) {}

          const toolResult = await this.executeToolCall(toolCall.function?.name, callArgs, tenant, storeLink, incomingMessage);

          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult)
          });
        }

        requestBody.messages = messages;

        res = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify(requestBody)
        });

        if (!res.ok) break;

        data = await res.json();
        assistantMsg = data.choices?.[0]?.message;
      }

      const rawReply = assistantMsg?.content || "Desculpe, não foi possível obter resposta.";
      const cleanedReply = rawReply
        .replace(/\[(https?:\/\/[^\s\]]+)\]\(\1\)/gi, '$1')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, '$1 ($2)')
        .replace(/👉\s*\*{0,2}\s*(?:Clique aqui para comprar|Confira aqui na loja|Acesse aqui|Compre aqui)\s*\*{0,2}(?!\s*https?:\/\/)/gi, '');

      return {
        reply: cleanedReply.trim(),
        provider: 'openai',
        model: targetModel,
        storeLinkUsed: storeLink
      };
    } catch (err: any) {
      console.error("[AiAgentService] OpenAI Error:", err.message);
      throw err;
    }
  }
}

export const aiAgentService = AiAgentService.getInstance();

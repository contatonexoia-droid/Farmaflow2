/**
 * Converte valores numéricos ou strings formatadas (ex: "19,90" ou "1.234,56") em float seguro.
 */
function parsePriceValue(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') {
        return Number.isFinite(val) ? val : 0;
    }
    let str = String(val).trim();
    if (!str) return 0;
    str = str.replace(/[^\d.,-]/g, '');
    if (!str) return 0;

    if (str.includes(',') && str.includes('.')) {
        if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
            str = str.replace(/\./g, '').replace(',', '.');
        } else {
            str = str.replace(/,/g, '');
        }
    } else if (str.includes(',')) {
        str = str.replace(',', '.');
    }

    const parsed = parseFloat(str);
    return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Normaliza o nome de uma coluna removendo acentos, pontos, espaços, traços e underscores.
 * Ex: "Vl. PMC" -> "vlpmc", "Cód. Item" -> "coditem", "Código_Interno" -> "codigointerno"
 */
function normalizeColKey(key) {
    return String(key || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

/**
 * Busca o valor de uma chave no objeto (com fallback case-insensitive e ignorando acentos/pontos/espaços).
 */
function getFieldIgnoreCase(record, keys) {
    if (!record || typeof record !== 'object') return undefined;

    // 1. Busca exata
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined && record[key] !== null && String(record[key]).trim() !== '') {
            return record[key];
        }
    }

    // 2. Busca case-insensitive e normalizada (sem pontos/espaços/acentos)
    const lowerMap = {};
    const normMap = {};
    for (const k of Object.keys(record)) {
        const val = record[k];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            lowerMap[k.toLowerCase().trim()] = val;
            const nk = normalizeColKey(k);
            if (nk && normMap[nk] === undefined) {
                normMap[nk] = val;
            }
        }
    }

    for (const key of keys) {
        const lowerKey = key.toLowerCase().trim();
        if (Object.prototype.hasOwnProperty.call(lowerMap, lowerKey)) {
            return lowerMap[lowerKey];
        }
        const normKey = normalizeColKey(key);
        if (normKey && Object.prototype.hasOwnProperty.call(normMap, normKey)) {
            return normMap[normKey];
        }
    }

    return undefined;
}

/**
 * Retorna o primeiro valor de preço positivo (> 0) dentre uma lista de possíveis nomes de colunas,
 * suportando variações com ponto/espaço/acento (ex: "Vl. PMC", "Vl_PMC", "Vlr_PMC") e regex opcional nas chaves.
 */
function pickFirstPositivePrice(record, keys, keyRegexFallback = null) {
    if (!record || typeof record !== 'object') return 0;

    // 1. Busca direta nas chaves exatas
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
            const val = parsePriceValue(record[key]);
            if (val > 0) return val;
        }
    }

    // 2. Mapa normalizado (case-insensitive e sem pontuação/espaços)
    const lowerMap = {};
    const normMap = {};
    for (const k of Object.keys(record)) {
        lowerMap[k.toLowerCase().trim()] = record[k];
        const nk = normalizeColKey(k);
        if (nk && normMap[nk] === undefined) {
            normMap[nk] = record[k];
        }
    }

    for (const key of keys) {
        const lowerKey = key.toLowerCase().trim();
        if (Object.prototype.hasOwnProperty.call(lowerMap, lowerKey)) {
            const val = parsePriceValue(lowerMap[lowerKey]);
            if (val > 0) return val;
        }
        const normKey = normalizeColKey(key);
        if (normKey && Object.prototype.hasOwnProperty.call(normMap, normKey)) {
            const val = parsePriceValue(normMap[normKey]);
            if (val > 0) return val;
        }
    }

    // 3. Fallback por Regex no nome da coluna (ex: qualquer coluna que contenha "pmc", "original", "tabela", "maximo")
    if (keyRegexFallback instanceof RegExp) {
        for (const k of Object.keys(record)) {
            const normK = normalizeColKey(k);
            if (keyRegexFallback.test(k) || keyRegexFallback.test(normK)) {
                const val = parsePriceValue(record[k]);
                if (val > 0) return val;
            }
        }
    }

    return 0;
}

/**
 * Extrai e higieniza o código de barras (EAN) do registro.
 */
function extractBarcode(record) {
    const rawBarcode = getFieldIgnoreCase(record, [
        'codigo_barras',
        'cod_barras',
        'codbarras',
        'cd_barras',
        'cdbarras',
        'codigo_barra',
        'cod_barra',
        'codigo_de_barras',
        'EAN',
        'ean',
        'ean13',
        'ean_produto',
        'gtin',
        'CodigoBarras',
        'COD_BARRAS',
        'BARRAS',
        'barras',
        'barcode'
    ]);

    if (rawBarcode === undefined || rawBarcode === null) return '';
    const str = String(rawBarcode).trim();
    if (!str) return '';
    const digits = str.replace(/\D/g, '');
    return digits || str;
}

/**
 * Extrai o código interno real do produto no Siagold (ex: "20325" / "020325"),
 * garantindo que NÃO seja confundido com o código de barras (EAN), a menos que não exista outra coluna.
 */
/**
 * Extrai o nome/descrição do produto para validação cruzada (impedindo que o nome caia em internal_code).
 */
function extractProductNameForValidation(record) {
    if (!record || typeof record !== 'object') return '';
    const rawName = getFieldIgnoreCase(record, [
        'descricao_produto',
        'nome',
        'Nome_do_Produto',
        'nome_do_produto',
        'Nome_do_Sku',
        'nome_do_sku',
        'NomeProduto',
        'DESCRICAO',
        'NOME',
        'PRODUTO',
        'APRESENTACAO',
        'name',
        'descricao',
        'nome_produto',
        'produto',
        'ds_produto',
        'Ds_Produto',
        'descricao_item',
        'Descricao_Item',
        'title'
    ]);
    return rawName !== undefined && rawName !== null ? String(rawName).trim() : '';
}

/**
 * Normaliza código interno numérico do ERP removendo zeros à esquerda (ex: "045867" -> "45867"),
 * preservando códigos alfanuméricos curtos legítimos (ex: "A123") sem espaços.
 */
function normalizeErpInternalCodeValue(rawVal) {
    if (rawVal === undefined || rawVal === null) return '';
    const str = String(rawVal).trim();
    if (!str) return '';
    if (/^\d+$/.test(str)) {
        const stripped = str.replace(/^0+/, '');
        return stripped || '';
    }
    return str;
}

/**
 * Valida estritamente se um valor candidato é um código interno legítimo do ERP.
 * PROÍBE:
 * - Strings com espaços (ex: "LAVITAN 5G MULHER")
 * - Valor igual ao nome/descrição do produto
 * - Valor igual ao EAN/código de barras (ou numérico de 8 a 14 dígitos que seja GTIN quando igual ao barcode)
 * - Strings longas (> 20 caracteres) ou texto descritivo com palavras alfabéticas (>= 4 letras seguidas)
 */
function isValidErpInternalCode(candidate, barcode = '', productName = '') {
    if (candidate === undefined || candidate === null) return false;
    const rawStr = String(candidate).trim();
    if (!rawStr) return false;

    // Código interno de ERP nunca contém espaços em branco (ex: "LAVITAN 5G MULHER")
    if (/\s/.test(rawStr)) return false;
    if (rawStr.length > 20) return false;

    const normCandidate = normalizeErpInternalCodeValue(rawStr);
    if (!normCandidate) return false;

    // Nunca aceita o próprio nome/descrição do produto
    if (productName) {
        const cleanName = String(productName).trim();
        if (
            cleanName &&
            (rawStr.toLowerCase() === cleanName.toLowerCase() ||
                normCandidate.toLowerCase() === cleanName.toLowerCase())
        ) {
            return false;
        }
    }

    // Nunca aceita palavras puramente alfabéticas (ex: "LAVITAN", "GENERICO", "UNIDADE")
    if (/^[A-Za-zÀ-ÿ]{3,}$/.test(rawStr) || /[A-Za-zÀ-ÿ]{5,}/.test(rawStr)) {
        return false;
    }

    // Não deve ser o próprio código de barras (EAN)
    const cleanBarcode = String(barcode || '').replace(/\D/g, '').trim();
    const normBarcode = normalizeErpInternalCodeValue(cleanBarcode);
    if (cleanBarcode && (rawStr === cleanBarcode || normCandidate === normBarcode)) {
        return false;
    }

    // Se for puramente numérico com 12 a 14 dígitos (EAN-13 / GTIN-14), não é código interno sequencial do ERP
    if (/^\d{12,14}$/.test(normCandidate)) {
        return false;
    }

    return true;
}

/**
 * Extrai o código interno real do produto no Siagold / InovaFarma (ex: "45867" / "045867"),
 * garantindo que NUNCA retorne o nome do produto (ex: "LAVITAN 5G MULHER") nem o código de barras (EAN).
 */
function extractInternalCode(record, barcode = '') {
    if (!record || typeof record !== 'object') return '';

    const candidateKeys = [
        'internal_code',
        'codigo_interno',
        'cod_interno',
        'codigointerno',
        'cod_item',
        'COD_ITEM',
        'Cod_Item',
        'codigo_item',
        'Codigo_Item',
        'cd_item',
        'id_item',
        'ID_Item',
        'Id_Item',
        'CodigoProduto',
        'codigo_produto',
        'cod_produto',
        'Cod_Produto',
        'cod_prod',
        'Cod_Prod',
        'cd_produto',
        'Cd_Produto',
        'cd_prod',
        'id_produto',
        'ID_PRODUTO',
        'Id_do_produto',
        'codigo',
        'Codigo',
        'CODIGO',
        'código',
        'Código',
        'cod',
        'Cod',
        'COD',
        'referencia',
        'Referencia',
        'ref',
        'Ref',
        'sku',
        'SKU',
        'id_do_sku',
        'id'
    ];

    const cleanBarcode = String(barcode || extractBarcode(record) || '').trim();
    const productName = extractProductNameForValidation(record);

    // 1. Verifica nas chaves candidatas explícitas em ordem de prioridade
    for (const key of candidateKeys) {
        const val = getFieldIgnoreCase(record, [key]);
        if (val !== undefined && val !== null) {
            if (isValidErpInternalCode(val, cleanBarcode, productName)) {
                return normalizeErpInternalCodeValue(val);
            }
        }
    }

    // 2. Varredura estrita em colunas de código (excluindo qualquer coluna de descrição, nome, barra, preço ou estoque)
    const forbiddenSubstrings = [
        'barra', 'ean', 'gtin', 'filial', 'empresa', 'loja', 'cest', 'ncm',
        'nome', 'descr', 'titul', 'apresent', 'fabric', 'laborat', 'marca',
        'grupo', 'secao', 'categ', 'depart', 'princip', 'substanc', 'unid',
        'preco', 'valor', 'venda', 'promo', 'oferta', 'pmc', 'custo', 'bruto', 'liquid',
        'saldo', 'estoq', 'qtd', 'quant', 'fracao', 'data', 'dt', 'status', 'situac',
        'ativo', 'inativ', 'bloq', 'obs', 'classe', 'tipo', 'lista', 'receita', 'psicotrop'
    ];

    for (const k of Object.keys(record)) {
        const normK = normalizeColKey(k);
        if (!normK) continue;
        if (forbiddenSubstrings.some(sub => normK.includes(sub))) {
            continue;
        }
        // Só aceita colunas que claramente representem código/identificador (NUNCA "descricao_produto" ou "produto")
        const isCodeColumn =
            normK.startsWith('cod') ||
            normK.startsWith('cd') ||
            normK.startsWith('id') ||
            normK.includes('codigo') ||
            normK.includes('interno') ||
            normK === 'sku' ||
            normK.startsWith('ref');

        if (isCodeColumn) {
            const rawVal = record[k];
            if (rawVal !== undefined && rawVal !== null) {
                if (isValidErpInternalCode(rawVal, cleanBarcode, productName)) {
                    return normalizeErpInternalCodeValue(rawVal);
                }
            }
        }
    }

    // IMPORTANTE: Se não existir código interno real no registro, retorna '' (vazio)
    // para NUNCA gravar nome de produto ou EAN dentro de internal_code.
    return '';
}

/**
 * Verifica se a data atual está dentro da vigência da promoção caso o registro possua colunas de início/fim de promoção.
 */
function isRecordPromotionDateValid(record) {
    if (!record || typeof record !== 'object') return true;

    const rawStart = getFieldIgnoreCase(record, [
        'promo_start_date', 'promo_data_inicio', 'data_inicio_promo', 'dt_inicio_promo',
        'Data_Inicio_Promocao', 'Dt_Inicio_Promocao', 'DataPromocaoInicio', 'DataInicioPromocao',
        'Data_Inicial_Promocao', 'Inicio_Promocao', 'inicio_promo', 'DataOfertaInicio'
    ]);
    const rawEnd = getFieldIgnoreCase(record, [
        'promo_end_date', 'promo_data_fim', 'data_fim_promo', 'dt_fim_promo',
        'Data_Fim_Promocao', 'Dt_Fim_Promocao', 'DataPromocaoFim', 'DataFimPromocao',
        'Data_Final_Promocao', 'Fim_Promocao', 'Validade_Promocao', 'fim_promo', 'DataOfertaFim'
    ]);

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== '') {
        const sDate = new Date(rawStart);
        if (!Number.isNaN(sDate.getTime()) && sDate.getFullYear() > 1900) {
            if (todayEnd < sDate) return false;
        }
    }

    if (rawEnd !== undefined && rawEnd !== null && String(rawEnd).trim() !== '') {
        let eDate = new Date(rawEnd);
        if (typeof rawEnd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawEnd.trim())) {
            const [y, m, d] = rawEnd.trim().split('-').map(Number);
            eDate = new Date(y, m - 1, d, 23, 59, 59, 999);
        } else if (!Number.isNaN(eDate.getTime()) && eDate.getHours() === 0 && eDate.getMinutes() === 0 && eDate.getSeconds() === 0) {
            eDate = new Date(eDate.getFullYear(), eDate.getMonth(), eDate.getDate(), 23, 59, 59, 999);
        }
        if (!Number.isNaN(eDate.getTime()) && eDate.getFullYear() > 1900) {
            if (todayStart > eDate) return false;
        }
    }

    return true;
}

/**
 * Identifica e normaliza o campo de estoque do produto.
 * Se vier negativo (< 0) ou inválido, converte para 0.
 */
function parseStockValue(record) {
    const rawStock = getFieldIgnoreCase(record, [
        'estoque',
        'Estoque_Atual',
        'estoque_atual',
        'EstoqueAtual',
        'Qtd_Estoque',
        'qtd_estoque',
        'QTD_ESTOQUE',
        'saldo',
        'Saldo',
        'SALDO',
        'Saldo_Estoque',
        'saldo_estoque',
        'SALDO_ESTOQUE',
        'quantidade',
        'Quantidade_do_estoque',
        'quantidade_do_estoque',
        'QUANTIDADE',
        'ESTOQUE',
        'stock',
        'estoque_disponivel',
        'qtd'
    ]);

    if (rawStock === undefined || rawStock === null || rawStock === '') {
        return 0;
    }

    const parsed = parsePriceValue(rawStock);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return 0;
    }
    return Math.floor(parsed);
}

/**
 * Identifica campos de status/ativo na view (ativo, Ativo, situacao, Situacao, status, bloqueado, inativo).
 * Retorna false se o produto estiver explicitamente inativo/bloqueado; caso contrário, retorna true.
 */
function parseActiveStatus(record) {
    if (!record || typeof record !== 'object') return true;

    const rawBlockedOrInactive = getFieldIgnoreCase(record, [
        'bloqueado',
        'Bloqueado',
        'BLOQUEADO',
        'inativo',
        'Inativo',
        'INATIVO',
        'excluido',
        'Excluido',
        'EXCLUIDO'
    ]);

    if (rawBlockedOrInactive !== undefined) {
        if (rawBlockedOrInactive === true || rawBlockedOrInactive === 1) return false;
        const normBlocked = String(rawBlockedOrInactive).trim().toUpperCase();
        if (['1', 'S', 'SIM', 'TRUE', 'Y', 'YES', 'T', 'BLOQUEADO', 'INATIVO'].includes(normBlocked)) {
            return false;
        }
    }

    const rawActiveOrStatus = getFieldIgnoreCase(record, [
        'active',
        'ativo',
        'Ativo',
        'ATIVO',
        'situacao',
        'Situacao',
        'SITUACAO',
        'status',
        'Status',
        'STATUS',
        'st_ativo',
        'fl_ativo'
    ]);

    if (rawActiveOrStatus !== undefined) {
        if (rawActiveOrStatus === false || rawActiveOrStatus === 0) return false;
        const normActive = String(rawActiveOrStatus)
            .trim()
            .toUpperCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');

        if ([
            '0',
            'N',
            'NAO',
            'FALSE',
            'F',
            'I',
            'INATIVO',
            'B',
            'BLOQUEADO',
            'C',
            'CANCELADO',
            'D',
            'DESATIVADO',
            'E',
            'EXCLUIDO',
            'SUSPENSO'
        ].includes(normActive)) {
            return false;
        }
    }

    return true;
}

/**
 * Normaliza e higieniza preços, código interno, código de barras, estoque e status
 * de um registro vindo da view vw_FarmaFlow_Itens / VW_INTEGRACAO_FARMAFLOW / tabela nativa Siagold:
 * 1. Extrai internal_code numérico real (Codigo, Cod_Item, Cod_Produto, etc.) garantindo que NUNCA receba nome do produto ou EAN.
 * 2. Extrai separadamente:
 *    - regular_price (Venda / Preço cheio normal no ERP, ex: 89.99)
 *    - original_price (De: / regular_price ou PMC quando maior, ex: 89.99)
 *    - promo_price / promotional_price (Por: / Promoção no ERP, ex: 39.99, APENAS quando promo_price > 0 e promo_price < regular_price e dentro da validade).
 * 3. Quando o item NÃO estiver em promoção (Promoção nulo, <= 0, >= Venda ou fora da vigência),
 *    envia promo_price = 0, promotional_price = null e regular_price = price = Venda (89.99).
 */
function normalizeAndSanitizeSiagoldRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const normalizedStock = parseStockValue(raw);
    const isActive = parseActiveStatus(raw);
    const extractedBarcode = extractBarcode(raw);
    const extractedInternalCode = extractInternalCode(raw, extractedBarcode);

    // 1. Preço de Venda cheio explícito (prioriza colunas que nunca sofrem COALESCE na view: regular_price, Venda, Preco_Bruto)
    const rawExplicitFullSellingPrice = pickFirstPositivePrice(raw, [
        'regular_price',
        'regularPrice',
        'Venda',
        'venda',
        'VENDA',
        'PrecoVendaEstoque',
        'Preco_Bruto',
        'preco_bruto',
        'PRECO_BRUTO',
        'PrecoBruto',
        'Vl_Bruto',
        'vl_bruto',
        'VL_BRUTO',
        'Preco_Tabela_Venda'
    ]);

    const rawSellingPrice = pickFirstPositivePrice(raw, [
        'regular_price',
        'regularPrice',
        'Venda',
        'venda',
        'VENDA',
        'Preco_Bruto',
        'preco_bruto',
        'PRECO_BRUTO',
        'PrecoVenda',
        'preco_venda',
        'Preco_Venda',
        'PRECO_VENDA',
        'Vl_Venda',
        'vl_venda',
        'VL_VENDA',
        'Vlr_Venda',
        'vlr_venda',
        'Valor_Venda',
        'valor_venda',
        'Pr_Venda',
        'pr_venda',
        'preco',
        'Preco',
        'PRECO',
        'price'
    ]);

    const rawPmcOrOriginalPrice = pickFirstPositivePrice(
        raw,
        [
            'Vl_PMC',
            'vl_pmc',
            'VL_PMC',
            'Vl. PMC',
            'VlPMC',
            'vlpmc',
            'Valor_PMC',
            'valor_pmc',
            'VALOR_PMC',
            'Vlr_PMC',
            'vlr_pmc',
            'VLR_PMC',
            'Vlr. PMC',
            'Preco_PMC',
            'preco_pmc',
            'PRECO_PMC',
            'Pr_PMC',
            'pr_pmc',
            'PMC',
            'pmc',
            'Preco_Consumidor',
            'preco_consumidor',
            'Vl_Consumidor',
            'vl_consumidor',
            'Preco_Maximo',
            'preco_maximo',
            'Vl_Tabela',
            'vl_tabela',
            'Preco_Tabela',
            'preco_tabela',
            'PRECO_TABELA',
            'preco_original',
            'Preco_Original',
            'PRECO_ORIGINAL',
            'original_price',
            'valor_original',
            'Preco_Fabrica',
            'preco_fabrica',
            'Pr_Fabrica',
            'pr_fabrica'
        ],
        /(pmc|original|tabela|maximo|consumidor)/i
    );

    const explicitPromoKeys = [
        'promo_price',
        'promoPrice',
        'Promocao',
        'Promoção',
        'promocao',
        'PROMOCAO',
        'PROMOÇÃO',
        'preco_promocional',
        'Preco_Promocional',
        'PRECO_PROMOCIONAL',
        'PrecoPromocional',
        'promotional_price',
        'promotionalPrice',
        'PrecoPromocao',
        'preco_promocao',
        'Preco_Promocao',
        'PRECO_PROMOCAO',
        'Vl_Promocao',
        'vl_promocao',
        'VL_PROMOCAO',
        'Vlr_Promocao',
        'vlr_promocao',
        'VLR_PROMOCAO',
        'Valor_Promocao',
        'valor_promocao',
        'VALOR_PROMOCAO',
        'Oferta',
        'oferta',
        'OFERTA',
        'preco_oferta',
        'Preco_Oferta',
        'PRECO_OFERTA',
        'Vl_Oferta',
        'vl_oferta',
        'preco_por',
        'Preco_Por',
        'valor_promocional',
        'Valor_Promocional',
        'preco_promo',
        'promocional'
    ];

    const liquidPriceKeys = [
        'Preco_Liquido',
        'preco_liquido',
        'PRECO_LIQUIDO',
        'PrecoLiquido',
        'precoLiquido',
        'PRECOLIQUIDO',
        'Vl_Liquido',
        'vl_liquido',
        'VL_LIQUIDO',
        'Vlr_Liquido',
        'vlr_liquido',
        'VLR_LIQUIDO',
        'Pr_Liquido',
        'pr_liquido',
        'PR_LIQUIDO'
    ];

    const isPromoDateValid = isRecordPromotionDateValid(raw);

    const rawExplicitPromoPrice = pickFirstPositivePrice(raw, explicitPromoKeys);
    const rawLiquidOrPromoPrice = !isPromoDateValid
        ? 0
        : (raw._promoRuleValidated === true
            ? rawExplicitPromoPrice
            : (rawExplicitPromoPrice > 0
                ? rawExplicitPromoPrice
                : pickFirstPositivePrice(raw, liquidPriceKeys)));

    // Ignorar/filtrar apenas registros onde TODOS os campos de preço sejam <= 0
    if (
        rawExplicitFullSellingPrice <= 0 &&
        rawSellingPrice <= 0 &&
        rawPmcOrOriginalPrice <= 0 &&
        rawLiquidOrPromoPrice <= 0
    ) {
        return null;
    }

    // Resolve o preço regular cheio (Venda = 89,99), nunca deixando o preço promocional (39,99) esmagar o preço cheio
    let baseSellingPrice =
        rawExplicitFullSellingPrice > 0 && rawExplicitFullSellingPrice > rawSellingPrice
            ? rawExplicitFullSellingPrice
            : rawSellingPrice;
    let usedOriginalFallback = false;

    if (baseSellingPrice <= 0) {
        if (rawPmcOrOriginalPrice > 0) {
            baseSellingPrice = rawPmcOrOriginalPrice;
            usedOriginalFallback = true;
        } else if (rawLiquidOrPromoPrice > 0) {
            baseSellingPrice = rawLiquidOrPromoPrice;
        }
    }

    // Se a view colapsou preco_venda = Promocao (ex: 39.99) mas enviou original_price / Preco_Original / Venda (ex: 89.99)
    // e rawExplicitPromoPrice == baseSellingPrice (39.99) com rawPmcOrOriginalPrice > baseSellingPrice (89.99),
    // restaura baseSellingPrice para o preço cheio (89.99) e mantém 39.99 como promoção!
    if (
        rawExplicitPromoPrice > 0 &&
        Math.abs(baseSellingPrice - rawExplicitPromoPrice) < 0.005 &&
        rawPmcOrOriginalPrice > baseSellingPrice
    ) {
        baseSellingPrice = rawPmcOrOriginalPrice;
    }

    let finalOriginalPrice =
        rawPmcOrOriginalPrice > baseSellingPrice ? rawPmcOrOriginalPrice : baseSellingPrice;
    let finalPromoPrice = null;

    if (rawSellingPrice > 0 && rawExplicitPromoPrice <= 0 && rawLiquidOrPromoPrice > rawSellingPrice) {
        // Caso invertido no ERP (Preco_Liquido veio com o preço cheio e preco_venda veio com o promocional)
        baseSellingPrice = rawLiquidOrPromoPrice;
        finalPromoPrice = isPromoDateValid ? rawSellingPrice : null;
        if (finalOriginalPrice < baseSellingPrice) {
            finalOriginalPrice = baseSellingPrice;
        }
    } else if (isPromoDateValid && rawLiquidOrPromoPrice > 0 && rawLiquidOrPromoPrice < baseSellingPrice) {
        finalPromoPrice = rawLiquidOrPromoPrice;
    }

    const rawBrutoExplicit = pickFirstPositivePrice(raw, ['Preco_Bruto', 'preco_bruto', 'PRECO_BRUTO', 'Vl_Bruto', 'vl_bruto', 'Venda', 'venda']);
    if (rawBrutoExplicit > baseSellingPrice) {
        baseSellingPrice = rawBrutoExplicit;
        if (finalOriginalPrice < baseSellingPrice) {
            finalOriginalPrice = baseSellingPrice;
        }
        if (isPromoDateValid && rawLiquidOrPromoPrice > 0 && rawLiquidOrPromoPrice < baseSellingPrice) {
            finalPromoPrice = rawLiquidOrPromoPrice;
        }
    }

    const normalizedRegularPrice = Number(baseSellingPrice.toFixed(2));
    const normalizedOriginal = Number(Math.max(finalOriginalPrice, normalizedRegularPrice).toFixed(2));
    const normalizedPromo =
        finalPromoPrice !== null && finalPromoPrice > 0 && finalPromoPrice < normalizedRegularPrice
            ? Number(finalPromoPrice.toFixed(2))
            : null;

    const effectiveStock = isActive ? normalizedStock : 0;

    const result = {
        ...raw,
        stock: effectiveStock,
        estoque: effectiveStock,
        active: isActive,
        ativo: isActive,
        regular_price: normalizedRegularPrice,
        regularPrice: normalizedRegularPrice,
        Venda: normalizedRegularPrice,
        price: normalizedRegularPrice,
        preco_venda: normalizedRegularPrice,
        Preco_Bruto: normalizedRegularPrice,
        original_price: normalizedOriginal,
        preco_original: normalizedOriginal,
        pmc: normalizedOriginal,
        PMC: normalizedOriginal,
        Vl_PMC: normalizedOriginal,
        promo_price: normalizedPromo !== null ? normalizedPromo : 0,
        promoPrice: normalizedPromo !== null ? normalizedPromo : 0,
        Promocao: normalizedPromo !== null ? normalizedPromo : 0,
        promotional_price: normalizedPromo,
        preco_promocional: normalizedPromo,
        Preco_Liquido: normalizedPromo !== null ? normalizedPromo : normalizedRegularPrice,
        _hasExplicitSeparatedPrices: true,
        _priceFallbackApplied: usedOriginalFallback
    };
    delete result._promoRuleValidated;

    if (extractedBarcode) {
        result.barcode = extractedBarcode;
        result.ean = extractedBarcode;
        result.codigo_barras = extractedBarcode;
    }

    if (extractedInternalCode) {
        result.internal_code = extractedInternalCode;
        result.codigo_interno = extractedInternalCode;
        result.codigo = extractedInternalCode;
        result.sku = extractedInternalCode;
    } else {
        // Garante que qualquer valor sujo (ex: nome do produto ou EAN) que estivesse em raw.internal_code / raw.codigo seja limpo
        delete result.internal_code;
        delete result.codigo_interno;
        delete result.codigo;
        delete result.Codigo;
        delete result.CODIGO;
        delete result.sku;
        delete result.SKU;
    }

    return result;
}

module.exports = {
    parsePriceValue,
    parseStockValue,
    parseActiveStatus,
    pickFirstPositivePrice,
    getFieldIgnoreCase,
    normalizeColKey,
    extractBarcode,
    extractInternalCode,
    isValidErpInternalCode,
    normalizeErpInternalCodeValue,
    isRecordPromotionDateValid,
    normalizeAndSanitizeSiagoldRecord
};


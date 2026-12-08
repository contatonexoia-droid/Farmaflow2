const sql = require('mssql');
const {
    parsePriceValue,
    parseStockValue,
    getFieldIgnoreCase,
    normalizeColKey,
    normalizeErpInternalCodeValue
} = require('./priceNormalizer');

const SAFE_SQL_OBJECT_REGEX = /^(?:\[?[A-Za-z0-9_]+\]?\.)?\[?[A-Za-z0-9_]+\]?$/;

function isSafeSqlObjectName(name) {
    if (!name || typeof name !== 'string') return false;
    return SAFE_SQL_OBJECT_REGEX.test(name.trim());
}

function roundMoney(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function findMatchingColumn(cols, preferredNames) {
    if (!Array.isArray(cols) || cols.length === 0) return null;
    for (const candidate of preferredNames) {
        const found = cols.find(c => String(c.COLUMN_NAME || '').toLowerCase() === candidate.toLowerCase());
        if (found) return found.COLUMN_NAME;
    }
    const normTargets = preferredNames.map(normalizeColKey);
    for (const normTarget of normTargets) {
        const found = cols.find(c => normalizeColKey(c.COLUMN_NAME) === normTarget);
        if (found) return found.COLUMN_NAME;
    }
    return null;
}

/**
 * Normaliza explicitamente um registro vindo da Vw_FarmaFlow_Itens_V2 ou da consulta nativa SiaGold
 * preservando o contrato estrito:
 * - codigo_interno -> internal_code (nunca descrição nem EAN quando codigo_interno existir)
 * - Venda -> price (preço cheio, sem ser sobrescrito por promoção)
 * - Promocao -> promotional_price somente quando > 0 e < Venda (caso contrário null)
 * - ean_produto -> ean / barcode
 * - descricao_produto -> name
 * - estoque_atual -> stock
 */
function applyExplicitSiagoldV2Mapping(record) {
    if (!record || typeof record !== 'object') return record;

    const rawCode = getFieldIgnoreCase(record, [
        'codigo_interno',
        'internal_code',
        'ID_ITEM',
        'id_item',
        'cod_item',
        'codigo'
    ]);
    const rawEan = getFieldIgnoreCase(record, [
        'ean_produto',
        'ean',
        'codigo_barras',
        'barras',
        'barcode'
    ]);
    const rawName = getFieldIgnoreCase(record, [
        'descricao_produto',
        'name',
        'nome',
        'descricao'
    ]);
    const rawVenda = getFieldIgnoreCase(record, [
        'Venda',
        'venda',
        'regular_price',
        'preco_venda',
        'price'
    ]);
    const rawPromo = getFieldIgnoreCase(record, [
        'Promocao',
        'promocao',
        'promotional_price',
        'promo_price',
        'preco_promocional'
    ]);
    const rawStock = getFieldIgnoreCase(record, [
        'estoque_atual',
        'stock',
        'estoque',
        'saldo'
    ]);

    const cleanEan = rawEan !== undefined && rawEan !== null
        ? String(rawEan).trim().replace(/\D/g, '') || String(rawEan).trim()
        : '';

    const vendaVal = roundMoney(parsePriceValue(rawVenda));
    const promoValRaw = roundMoney(parsePriceValue(rawPromo));
    const promoValid =
        promoValRaw > 0 && (vendaVal <= 0 || promoValRaw < vendaVal)
            ? promoValRaw
            : null;

    const stockVal = rawStock !== undefined
        ? parseStockValue({ estoque_atual: rawStock })
        : parseStockValue(record);

    const mapped = {
        ...record,
        _promoRuleValidated: true,
        _hasExplicitSeparatedPrices: true
    };

    if (rawCode !== undefined && rawCode !== null && String(rawCode).trim() !== '') {
        const cleanCode = normalizeErpInternalCodeValue(rawCode) || String(rawCode).trim();
        mapped.codigo_interno = cleanCode;
        mapped.internal_code = cleanCode;
        mapped.codigo = cleanCode;
    }

    if (cleanEan) {
        mapped.ean_produto = cleanEan;
        mapped.ean = cleanEan;
        mapped.barcode = cleanEan;
        mapped.codigo_barras = cleanEan;
    }

    if (rawName !== undefined && rawName !== null && String(rawName).trim() !== '') {
        const cleanName = String(rawName).trim();
        mapped.descricao_produto = cleanName;
        mapped.name = cleanName;
        mapped.nome = cleanName;
    }

    if (vendaVal > 0) {
        mapped.Venda = vendaVal;
        mapped.regular_price = vendaVal;
        mapped.regularPrice = vendaVal;
        mapped.price = vendaVal;
        mapped.preco_venda = vendaVal;
        mapped.original_price = mapped.original_price && parsePriceValue(mapped.original_price) > vendaVal
            ? roundMoney(parsePriceValue(mapped.original_price))
            : vendaVal;
    }

    mapped.Promocao = promoValid !== null ? promoValid : 0;
    mapped.promo_price = promoValid !== null ? promoValid : 0;
    mapped.promoPrice = promoValid !== null ? promoValid : 0;
    mapped.promotional_price = promoValid;
    mapped.preco_promocional = promoValid;
    mapped.estoque_atual = stockVal;
    mapped.stock = stockVal;

    return mapped;
}

async function queryViewSafely(pool, viewName, branchCode = null) {
    if (!isSafeSqlObjectName(viewName)) {
        throw new Error(`Nome de view inválido para consulta SQL Server: ${viewName}`);
    }

    if (branchCode) {
        for (const branchCol of ['codigo_filial', 'id_empresa']) {
            try {
                const req = pool.request().input('branchCode', sql.VarChar(30), String(branchCode).trim());
                const result = await req.query(`
                    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
                    SET NOCOUNT ON;
                    SELECT * FROM ${viewName} WITH (NOLOCK)
                    WHERE LTRIM(RTRIM(CAST(${branchCol} AS VARCHAR(30)))) = @branchCode;
                `);
                return result.recordset || [];
            } catch (_) {
                // Tenta sem hint NOLOCK ou próxima coluna
            }
            try {
                const req = pool.request().input('branchCode', sql.VarChar(30), String(branchCode).trim());
                const result = await req.query(`
                    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
                    SET NOCOUNT ON;
                    SELECT * FROM ${viewName}
                    WHERE LTRIM(RTRIM(CAST(${branchCol} AS VARCHAR(30)))) = @branchCode;
                `);
                return result.recordset || [];
            } catch (_) {
                // View pode não ter essa coluna de filial
            }
        }
    }

    try {
        const result = await pool.request().query(`
            SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
            SET NOCOUNT ON;
            SELECT * FROM ${viewName} WITH (NOLOCK);
        `);
        return result.recordset || [];
    } catch (_) {
        const result = await pool.request().query(`
            SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
            SET NOCOUNT ON;
            SELECT * FROM ${viewName};
        `);
        return result.recordset || [];
    }
}

async function checkViewExists(pool, viewName) {
    if (!isSafeSqlObjectName(viewName)) return false;
    try {
        const req = pool.request().input('viewObjName', sql.NVarChar(256), viewName.trim());
        const res = await req.query(`
            SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
            SET NOCOUNT ON;
            SELECT OBJECT_ID(@viewObjName, 'V') AS ObjId;
        `);
        return Boolean(res?.recordset?.[0]?.ObjId);
    } catch (_) {
        return false;
    }
}

async function queryNativeSiagoldTables(pool, options = {}) {
    const idEmpresa = Number(options.idEmpresa ?? process.env.SIAGOLD_ID_EMPRESA ?? options.branchCode ?? 1) || 1;
    const idVendaf = Number(options.idVendaf ?? process.env.SIAGOLD_ID_VENDAF ?? 1) || 1;

    const colsRes = await pool.request().query(`
        SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
        SET NOCOUNT ON;
        SELECT
            UPPER(c.TABLE_NAME) AS TABLE_NAME,
            c.COLUMN_NAME,
            LOWER(c.DATA_TYPE) AS DATA_TYPE
        FROM INFORMATION_SCHEMA.COLUMNS c
        INNER JOIN INFORMATION_SCHEMA.TABLES t
            ON t.TABLE_SCHEMA = c.TABLE_SCHEMA
           AND t.TABLE_NAME = c.TABLE_NAME
        WHERE t.TABLE_TYPE = 'BASE TABLE'
          AND c.TABLE_SCHEMA = 'dbo'
          AND UPPER(c.TABLE_NAME) IN ('ITEM', 'ITEMVF', 'ITEMSD', 'BARRAS')
        ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION;
    `);

    const colsByTable = new Map();
    for (const r of colsRes?.recordset || []) {
        const t = String(r.TABLE_NAME || '').toUpperCase();
        if (!colsByTable.has(t)) colsByTable.set(t, []);
        colsByTable.get(t).push(r);
    }

    const itemCols = colsByTable.get('ITEM') || [];
    const itemVfCols = colsByTable.get('ITEMVF') || [];
    const itemSdCols = colsByTable.get('ITEMSD') || [];
    const barrasCols = colsByTable.get('BARRAS') || [];

    if (itemCols.length === 0 || itemVfCols.length === 0 || itemSdCols.length === 0) {
        return null;
    }

    const itemIdCol = findMatchingColumn(itemCols, ['ID_ITEM', 'CODIGO', 'COD_ITEM', 'ID']);
    const itemNameCol = findMatchingColumn(itemCols, ['DESCRICAO', 'NOME', 'DESC_ITEM', 'DESCRICAO_ITEM', 'PRODUTO']);
    const itemActiveCol = findMatchingColumn(itemCols, ['ATIVO', 'SITUACAO', 'STATUS', 'ST_ATIVO']);
    const itemDirectBarcodeCol = findMatchingColumn(itemCols, ['BARRAS', 'COD_BARRAS', 'CODIGO_BARRAS', 'EAN', 'EAN13']);

    const vfItemCol = findMatchingColumn(itemVfCols, ['ID_ITEM', 'COD_ITEM', 'CODIGO']);
    const vfEmpresaCol = findMatchingColumn(itemVfCols, ['ID_EMPRESA', 'EMPRESA', 'ID_FILIAL', 'FILIAL']);
    const vfVendafCol = findMatchingColumn(itemVfCols, ['ID_VENDAF', 'VENDAF', 'ID_TABELA']);
    const vfVendaCol = findMatchingColumn(itemVfCols, ['VENDA', 'PRECO_VENDA', 'VL_VENDA', 'PRECO', 'VALOR_VENDA', 'PR_VENDA']);
    const vfPromoCol = findMatchingColumn(itemVfCols, ['PROMOCAO', 'PRECO_PROMO', 'VL_PROMOCAO', 'PRECO_PROMOCAO', 'OFERTA']);
    const vfPromoIniCol = findMatchingColumn(itemVfCols, ['DT_INI_PROMOCAO', 'DATA_INICIO_PROMOCAO', 'INICIO_PROMOCAO', 'DT_INICIO_PROMO']);
    const vfPromoFimCol = findMatchingColumn(itemVfCols, ['DT_FIM_PROMOCAO', 'DATA_FIM_PROMOCAO', 'FIM_PROMOCAO', 'DT_FIM_PROMO']);

    const sdItemCol = findMatchingColumn(itemSdCols, ['ID_ITEM', 'COD_ITEM', 'CODIGO']);
    const sdEmpresaCol = findMatchingColumn(itemSdCols, ['ID_EMPRESA', 'EMPRESA', 'ID_FILIAL', 'FILIAL']);
    const sdStockCol = findMatchingColumn(itemSdCols, ['SALDO', 'ESTOQUE', 'ESTOQUE_ATUAL', 'QTD', 'QUANTIDADE', 'SALDO_ATUAL']);

    const barrasItemCol = findMatchingColumn(barrasCols, ['ID_ITEM', 'COD_ITEM', 'CODIGO']);
    const barrasCodeCol = findMatchingColumn(barrasCols, ['BARRAS', 'COD_BARRAS', 'CODIGO_BARRAS', 'EAN', 'EAN13', 'GTIN']);

    if (!itemIdCol || !itemNameCol || !vfItemCol || !vfVendaCol || !sdItemCol || !sdStockCol) {
        return null;
    }

    const vfWhereParts = [`vf.[${vfItemCol}] = i.[${itemIdCol}]`];
    if (vfEmpresaCol) {
        vfWhereParts.push(`vf.[${vfEmpresaCol}] = @idEmpresa`);
    }
    if (vfVendafCol) {
        vfWhereParts.push(`vf.[${vfVendafCol}] = @idVendaf`);
    }

    const sdWhereParts = [`sd.[${sdItemCol}] = i.[${itemIdCol}]`];
    if (sdEmpresaCol) {
        sdWhereParts.push(`sd.[${sdEmpresaCol}] = @idEmpresa`);
    }

    let promoExpr = vfPromoCol
        ? `ISNULL(CAST(vf.[${vfPromoCol}] AS DECIMAL(18, 2)), 0)`
        : 'CAST(0 AS DECIMAL(18, 2))';
    if (vfPromoCol && (vfPromoIniCol || vfPromoFimCol)) {
        const promoDateChecks = [];
        if (vfPromoIniCol) {
            promoDateChecks.push(`(vf.[${vfPromoIniCol}] IS NULL OR YEAR(vf.[${vfPromoIniCol}]) <= 1900 OR CAST(GETDATE() AS DATE) >= CAST(vf.[${vfPromoIniCol}] AS DATE))`);
        }
        if (vfPromoFimCol) {
            promoDateChecks.push(`(vf.[${vfPromoFimCol}] IS NULL OR YEAR(vf.[${vfPromoFimCol}]) <= 1900 OR CAST(GETDATE() AS DATE) <= CAST(vf.[${vfPromoFimCol}] AS DATE))`);
        }
        promoExpr = `CASE WHEN ${promoDateChecks.join(' AND ')} THEN ${promoExpr} ELSE CAST(0 AS DECIMAL(18, 2)) END`;
    }

    let eanApplySql = '';
    let eanExpr = itemDirectBarcodeCol
        ? `LTRIM(RTRIM(CAST(i.[${itemDirectBarcodeCol}] AS VARCHAR(40))))`
        : 'CAST(NULL AS VARCHAR(40))';

    if (barrasItemCol && barrasCodeCol) {
        eanApplySql = `
            OUTER APPLY (
                SELECT TOP 1 LTRIM(RTRIM(CAST(b.[${barrasCodeCol}] AS VARCHAR(40)))) AS BarraEan
                FROM dbo.BARRAS b WITH (NOLOCK)
                WHERE b.[${barrasItemCol}] = i.[${itemIdCol}]
                  AND b.[${barrasCodeCol}] IS NOT NULL
                  AND LTRIM(RTRIM(CAST(b.[${barrasCodeCol}] AS VARCHAR(40)))) <> ''
                ORDER BY LEN(LTRIM(RTRIM(CAST(b.[${barrasCodeCol}] AS VARCHAR(40))))) DESC
            ) b
        `;
        eanExpr = itemDirectBarcodeCol
            ? `COALESCE(NULLIF(LTRIM(RTRIM(CAST(b.BarraEan AS VARCHAR(40)))), ''), LTRIM(RTRIM(CAST(i.[${itemDirectBarcodeCol}] AS VARCHAR(40)))))`
            : `b.BarraEan`;
    }

    const activeSelect = itemActiveCol
        ? `i.[${itemActiveCol}] AS ativo`
        : `'1' AS ativo`;

    const querySql = `
        SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
        SET NOCOUNT ON;

        SELECT
            CAST(i.[${itemIdCol}] AS VARCHAR(40)) AS codigo_interno,
            ${eanExpr} AS ean_produto,
            LTRIM(RTRIM(CAST(i.[${itemNameCol}] AS VARCHAR(255)))) AS descricao_produto,
            CAST(ISNULL(vf.[${vfVendaCol}], 0) AS DECIMAL(18, 2)) AS Venda,
            CASE
                WHEN (${promoExpr}) > 0 AND (${promoExpr}) < CAST(ISNULL(vf.[${vfVendaCol}], 0) AS DECIMAL(18, 2))
                    THEN CAST(${promoExpr} AS DECIMAL(18, 2))
                ELSE NULL
            END AS Promocao,
            CAST(ISNULL(sd.[${sdStockCol}], 0) AS DECIMAL(18, 3)) AS estoque_atual,
            CAST(@idEmpresa AS VARCHAR(20)) AS codigo_filial,
            ${activeSelect}
        FROM dbo.ITEM i WITH (NOLOCK)
        OUTER APPLY (
            SELECT TOP 1 *
            FROM dbo.ITEMVF vf WITH (NOLOCK)
            WHERE ${vfWhereParts.join(' AND ')}
        ) vf
        OUTER APPLY (
            SELECT TOP 1 *
            FROM dbo.ITEMSD sd WITH (NOLOCK)
            WHERE ${sdWhereParts.join(' AND ')}
        ) sd
        ${eanApplySql}
        WHERE ISNULL(vf.[${vfVendaCol}], 0) > 0;
    `;

    const req = pool.request();
    req.input('idEmpresa', sql.Int, idEmpresa);
    req.input('idVendaf', sql.Int, idVendaf);
    const res = await req.query(querySql);
    return {
        records: res?.recordset || [],
        sourceLabel: 'dbo.ITEM + dbo.ITEMVF + dbo.ITEMSD + dbo.BARRAS'
    };
}

/**
 * Resolve a fonte de catálogo SiaGold na ordem obrigatória:
 * 1) SIAGOLD_VIEW_NAME explícito (se configurado e acessível)
 * 2) dbo.Vw_FarmaFlow_Itens_V2 (automático se existir/for acessível)
 * 3) Consulta nativa segura dbo.ITEM + dbo.ITEMVF + dbo.ITEMSD + dbo.BARRAS (READ UNCOMMITTED)
 * 4) Fallback dbo.Vw_FarmaFlow_Itens / vw_FarmaFlow_Itens / VW_INTEGRACAO_FARMAFLOW
 */
async function fetchSiagoldCatalogRecords(pool, options = {}) {
    const branchCode = options.branchCode || null;
    const explicitView = String(
        process.env.SIAGOLD_VIEW_NAME ||
        options.siagoldViewName ||
        ''
    ).trim();

    const configuredViewFallback = String(
        options.viewName ||
        process.env.DB_VIEW ||
        ''
    ).trim();

    const isDefaultLegacyViewName = (name) =>
        /^((?:dbo\.)?vw_farmaflow_itens|vw_integracao_farmaflow)$/i.test(String(name || '').trim());

    // 1. View explicitamente definida via SIAGOLD_VIEW_NAME (ou dbConfig customizada diferente da view padrão)
    const preferredExplicit = explicitView || (!isDefaultLegacyViewName(configuredViewFallback) ? configuredViewFallback : '');
    if (preferredExplicit && isSafeSqlObjectName(preferredExplicit)) {
        try {
            const exists = await checkViewExists(pool, preferredExplicit);
            if (exists || preferredExplicit) {
                const records = await queryViewSafely(pool, preferredExplicit, branchCode);
                return {
                    records,
                    usedView: preferredExplicit,
                    sourceLabel: preferredExplicit,
                    isExplicitV2OrNative: /_v2$/i.test(preferredExplicit.replace(/[\[\]]/g, '')) || Boolean(explicitView)
                };
            }
        } catch (err) {
            console.warn(`[SIAGOLD] View configurada (${preferredExplicit}) indisponível (${err.message}). Tentando fallback automático...`);
        }
    }

    // 2. Prioridade automática: dbo.Vw_FarmaFlow_Itens_V2
    const v2View = 'dbo.Vw_FarmaFlow_Itens_V2';
    try {
        const hasV2 = await checkViewExists(pool, v2View);
        if (hasV2) {
            const records = await queryViewSafely(pool, v2View, branchCode);
            return {
                records,
                usedView: v2View,
                sourceLabel: v2View,
                isExplicitV2OrNative: true
            };
        }
    } catch (err) {
        console.warn(`[SIAGOLD] Aviso ao consultar ${v2View}: ${err.message}. Tentando consulta nativa...`);
    }

    // 3. Fallback automático: consulta nativa segura dbo.ITEM + dbo.ITEMVF + dbo.ITEMSD + dbo.BARRAS
    try {
        const nativeRes = await queryNativeSiagoldTables(pool, {
            branchCode,
            idEmpresa: options.idEmpresa,
            idVendaf: options.idVendaf
        });
        if (nativeRes && Array.isArray(nativeRes.records)) {
            return {
                records: nativeRes.records,
                usedView: nativeRes.sourceLabel,
                sourceLabel: nativeRes.sourceLabel,
                isExplicitV2OrNative: true
            };
        }
    } catch (err) {
        console.warn(`[SIAGOLD] Aviso na consulta nativa (ITEM/ITEMVF/ITEMSD/BARRAS): ${err.message}. Tentando fallback V1...`);
    }

    // 4. Fallback final: dbo.Vw_FarmaFlow_Itens -> vw_FarmaFlow_Itens -> VW_INTEGRACAO_FARMAFLOW
    const legacyCandidates = Array.from(new Set([
        configuredViewFallback,
        'dbo.Vw_FarmaFlow_Itens',
        'vw_FarmaFlow_Itens',
        'VW_INTEGRACAO_FARMAFLOW'
    ].filter(v => v && isSafeSqlObjectName(v))));

    let lastErr = null;
    for (const candidate of legacyCandidates) {
        try {
            const records = await queryViewSafely(pool, candidate, branchCode);
            return {
                records,
                usedView: candidate,
                sourceLabel: candidate,
                isExplicitV2OrNative: /_v2$/i.test(candidate.replace(/[\[\]]/g, ''))
            };
        } catch (err) {
            lastErr = err;
        }
    }

    throw lastErr || new Error('Nenhuma fonte de catálogo (Vw_FarmaFlow_Itens_V2, tabelas nativas ou Vw_FarmaFlow_Itens) encontrada no SQL Server.');
}

module.exports = {
    isSafeSqlObjectName,
    applyExplicitSiagoldV2Mapping,
    fetchSiagoldCatalogRecords
};

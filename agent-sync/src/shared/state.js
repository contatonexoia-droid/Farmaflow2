const fs = require('fs');
const path = require('path');
const {
    parsePriceValue,
    parseStockValue,
    extractBarcode,
    extractInternalCode,
    isValidErpInternalCode,
    normalizeErpInternalCodeValue,
    getFieldIgnoreCase
} = require('./priceNormalizer');

const STATE_FILE = path.join(process.cwd(), 'farmaflow_config.json');
const SYNC_CACHE_FILE = path.join(process.cwd(), 'farmaflow_sync_cache.json');

function loadConfig() {
    if (fs.existsSync(STATE_FILE)) {
        try {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        } catch (err) {
            console.error('⚠️ Aviso: Falha ao ler farmaflow_config.json:', err.message);
        }
    }
    return null;
}

function saveConfig(config) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(config, null, 2));
}

function getLastSyncDate() {
    const config = loadConfig();
    return (config && config.lastSyncDate) ? config.lastSyncDate : '1970-01-01T00:00:00.000Z';
}

function updateLastSyncDate(dateStr) {
    const config = loadConfig() || {};
    config.lastSyncDate = dateStr;
    saveConfig(config);
}

/**
 * Carrega o cache local de assinaturas (hashes) de produtos sincronizados.
 * Estrutura: { lastFullSyncAt: number, items: Record<string, string> }
 */
function loadSyncCache() {
    if (fs.existsSync(SYNC_CACHE_FILE)) {
        try {
            const raw = JSON.parse(fs.readFileSync(SYNC_CACHE_FILE, 'utf8'));
            if (raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object') {
                return {
                    lastFullSyncAt: Number(raw.lastFullSyncAt) || 0,
                    items: raw.items
                };
            }
        } catch (err) {
            console.warn('⚠️ Aviso: Cache local farmaflow_sync_cache.json inválido ou corrompido, recriando...');
        }
    }
    return {
        lastFullSyncAt: 0,
        items: {}
    };
}

function clearSyncCacheFile() {
    try {
        if (fs.existsSync(SYNC_CACHE_FILE)) {
            fs.unlinkSync(SYNC_CACHE_FILE);
        }
    } catch (err) {
        console.warn('⚠️ Aviso: Não foi possível remover farmaflow_sync_cache.json:', err.message);
    }
    return {
        lastFullSyncAt: 0,
        items: {}
    };
}

function isLastSyncDateEmpty(config) {
    if (!config || typeof config !== 'object') return true;
    const raw = config.lastSyncDate;
    if (raw === undefined || raw === null) return true;
    return String(raw).trim() === '';
}

/**
 * Salva o mapa de assinaturas de produtos no arquivo farmaflow_sync_cache.json
 */
function saveSyncCache(cacheData) {
    try {
        const payload = {
            lastFullSyncAt: Number(cacheData?.lastFullSyncAt) || 0,
            updatedAt: new Date().toISOString(),
            items: cacheData?.items || {}
        };
        fs.writeFileSync(SYNC_CACHE_FILE, JSON.stringify(payload, null, 2));
    } catch (err) {
        console.warn('⚠️ Aviso: Não foi possível salvar farmaflow_sync_cache.json:', err.message);
    }
}

/**
 * Extrai a chave única do produto (priorizando código interno válido e fallback para EAN/barcode)
 */
function extractProductKey(record) {
    if (!record || typeof record !== 'object') return null;
    const directInternal = record.internal_code || record.codigo_interno || record.codigo;
    const directBarcode = record.barcode || record.ean || record.codigo_barras;
    const productName = record.name || record.nome || record.descricao_produto || record.descricao || '';

    const cleanBarcode = directBarcode ? String(directBarcode).trim() : extractBarcode(record);

    if (directInternal && isValidErpInternalCode(directInternal, cleanBarcode, productName)) {
        return normalizeErpInternalCodeValue(directInternal);
    }

    const code = extractInternalCode(record, cleanBarcode);
    if (code) return code;
    if (cleanBarcode) return cleanBarcode;
    return null;
}

/**
 * Constrói a assinatura determinística dos dados reais do produto:
 * `${estoque}|${preco}|${precoOriginal}|${precoPromocional}|${promotionType}|${nome}|${codigoInterno}`
 * Mantém `${estoque}|` na primeira posição por compatibilidade com checagem de estoque zero.
 */
function buildProductSignature(record) {
    if (!record || typeof record !== 'object') return '';

    const estoque = record.active === false ? 0 : parseStockValue(record);

    const rawPrice =
        record.regular_price ??
        record.regularPrice ??
        record.price ??
        record.preco_venda ??
        record.preco ??
        getFieldIgnoreCase(record, [
            'regular_price', 'Venda', 'venda', 'preco_venda', 'Preco_Venda',
            'vl_venda', 'Vl_Venda', 'valor_venda', 'preco', 'Preco', 'price'
        ]);
    const preco = parsePriceValue(rawPrice).toFixed(2);

    const rawOriginalPrice =
        record.original_price ??
        record.preco_original ??
        record.pmc ??
        record.PMC ??
        record.Vl_PMC ??
        getFieldIgnoreCase(record, [
            'original_price', 'preco_original', 'pmc', 'PMC', 'Vl_PMC', 'vl_pmc',
            'Preco_PMC', 'preco_pmc', 'Valor_PMC', 'Preco_Tabela', 'preco_tabela'
        ]);
    const originalVal = parsePriceValue(rawOriginalPrice);
    const precoOriginal = originalVal > 0 ? originalVal.toFixed(2) : preco;

    const rawPromo =
        record.promo_price ??
        record.promoPrice ??
        record.promotional_price ??
        record.preco_promocional ??
        getFieldIgnoreCase(record, [
            'promo_price', 'Promocao', 'promocao', 'preco_promocional', 'Preco_Promocional',
            'vl_promocao', 'Vl_Promocao', 'preco_oferta', 'Preco_Oferta', 'promotional_price', 'promoPrice'
        ]);
    const promoVal = parsePriceValue(rawPromo);
    const precoPromocional = promoVal > 0 ? promoVal.toFixed(2) : '0.00';

    const rawPromoType =
        record.promotion_type ??
        record.promotionType ??
        getFieldIgnoreCase(record, ['promotion_type', 'promotionType', 'tipo_promocao', 'Tipo_Promocao']) ??
        '';
    const promotionType = String(rawPromoType).trim().toUpperCase();

    const rawName =
        record.name ??
        record.nome ??
        record.descricao_produto ??
        record.Descricao_Produto ??
        record.descricao ??
        record.Descricao ??
        getFieldIgnoreCase(record, [
            'descricao_produto', 'Descricao_Produto', 'DESCRICAO_PRODUTO',
            'nome_produto', 'Nome_Produto', 'NomeProduto',
            'nome', 'Nome', 'descricao', 'Descricao', 'DESCRICAO',
            'produto', 'Produto', 'ds_produto', 'Ds_Produto', 'name'
        ]) ??
        '';
    const nome = String(rawName).trim().replace(/\s+/g, ' ').toUpperCase();

    const bc = extractBarcode(record);
    const codigoInterno = extractInternalCode(record, bc);

    return `${estoque}|${preco}|${precoOriginal}|${precoPromocional}|${promotionType}|${nome}|${codigoInterno}`;
}

module.exports = {
    loadConfig,
    saveConfig,
    getLastSyncDate,
    updateLastSyncDate,
    loadSyncCache,
    saveSyncCache,
    clearSyncCacheFile,
    isLastSyncDateEmpty,
    extractProductKey,
    buildProductSignature
};

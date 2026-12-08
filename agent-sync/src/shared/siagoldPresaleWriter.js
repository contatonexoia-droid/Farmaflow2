const sql = require('mssql');

function roundMoney(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function truncateStr(val, maxLen, fallback = '') {
    const s = String(val ?? fallback).trim();
    return s.length > maxLen ? s.substring(0, maxLen) : s;
}

function parseBoolEnv(val, defaultVal) {
    if (val === undefined || val === null || String(val).trim() === '') {
        return defaultVal;
    }
    const norm = String(val).trim().toLowerCase();
    if (['true', '1', 's', 'sim', 'yes', 'y'].includes(norm)) return true;
    if (['false', '0', 'n', 'nao', 'não', 'no'].includes(norm)) return false;
    return defaultVal;
}

function resolveSiagoldPresaleConfig(dbConfig = {}) {
    const enabled = parseBoolEnv(
        process.env.SIAGOLD_PRESALE_ENABLED ?? dbConfig.siagoldPresaleEnabled,
        false
    );
    const dryRun = parseBoolEnv(
        process.env.SIAGOLD_PRESALE_DRY_RUN ?? dbConfig.siagoldPresaleDryRun,
        true
    );
    const pollMsRaw = parseInt(
        process.env.SIAGOLD_PRESALE_POLL_MS || dbConfig.siagoldPresalePollMs || '8000',
        10
    );
    const pollMs = Number.isFinite(pollMsRaw) && pollMsRaw >= 2000 ? pollMsRaw : 8000;

    const idEmpresa = parseInt(
        process.env.SIAGOLD_ID_EMPRESA || dbConfig.siagoldIdEmpresa || dbConfig.branchCode || '1',
        10
    ) || 1;
    const idVendaf = parseInt(
        process.env.SIAGOLD_ID_VENDAF || dbConfig.siagoldIdVendaf || '1',
        10
    ) || 1;
    const idUsuario = parseInt(
        process.env.SIAGOLD_ID_USUARIO || dbConfig.siagoldIdUsuario || '12',
        10
    ) || 12;
    const idTerminal = parseInt(
        process.env.SIAGOLD_ID_TERMINAL || dbConfig.siagoldIdTerminal || '2001',
        10
    ) || 2001;
    const defaultPessoaId = parseInt(
        process.env.SIAGOLD_DEFAULT_PESSOA_ID || dbConfig.siagoldDefaultPessoaId || '999999',
        10
    ) || 999999;
    const defaultSellerId = parseInt(
        process.env.SIAGOLD_DEFAULT_SELLER_ID || dbConfig.siagoldDefaultSellerId || '12',
        10
    ) || 12;

    return {
        enabled,
        dryRun,
        pollMs,
        idEmpresa,
        idVendaf,
        idUsuario,
        idTerminal,
        defaultPessoaId,
        defaultSellerId
    };
}

function findColMeta(cols, names) {
    if (!Array.isArray(cols)) return null;
    for (const n of names) {
        const match = cols.find(c => String(c.COLUMN_NAME || '').toUpperCase() === n.toUpperCase());
        if (match) return match;
    }
    return null;
}

function cleanColumnDefaultValue(rawDefault) {
    if (rawDefault === null || rawDefault === undefined) return null;
    let s = String(rawDefault).trim();
    while (s.startsWith('(') && s.endsWith(')')) {
        s = s.slice(1, -1).trim();
    }
    if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
        s = s.slice(1, -1);
    }
    return s;
}

async function inspectSiagoldPresaleSchema(pool) {
    const res = await pool.request().query(`
        SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
        SET NOCOUNT ON;
        SELECT
            UPPER(c.TABLE_NAME) AS TABLE_NAME,
            c.COLUMN_NAME,
            LOWER(c.DATA_TYPE) AS DATA_TYPE,
            c.CHARACTER_MAXIMUM_LENGTH,
            c.IS_NULLABLE,
            c.COLUMN_DEFAULT,
            COLUMNPROPERTY(OBJECT_ID('dbo.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsComputed') AS IsComputed,
            COLUMNPROPERTY(OBJECT_ID('dbo.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsIdentity') AS IsIdentity
        FROM INFORMATION_SCHEMA.COLUMNS c
        INNER JOIN INFORMATION_SCHEMA.TABLES t
            ON t.TABLE_SCHEMA = c.TABLE_SCHEMA
           AND t.TABLE_NAME = c.TABLE_NAME
        WHERE t.TABLE_TYPE = 'BASE TABLE'
          AND c.TABLE_SCHEMA = 'dbo'
          AND UPPER(c.TABLE_NAME) IN ('ITEM', 'BARRAS', 'VENDEDOR', 'CONTADOR', 'PVND', 'PVND_ITENS')
        ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION;
    `);

    const byTable = new Map();
    for (const row of res?.recordset || []) {
        const t = String(row.TABLE_NAME || '').toUpperCase();
        if (!byTable.has(t)) byTable.set(t, []);
        byTable.get(t).push(row);
    }

    const itemCols = byTable.get('ITEM') || [];
    const barrasCols = byTable.get('BARRAS') || [];
    const vendedorCols = byTable.get('VENDEDOR') || [];
    const contadorCols = byTable.get('CONTADOR') || [];
    const pvndCols = byTable.get('PVND') || [];
    const pvndItensCols = byTable.get('PVND_ITENS') || [];

    if (pvndCols.length === 0 || pvndItensCols.length === 0) {
        throw new Error('Tabelas dbo.PVND e/ou dbo.PVND_ITENS não encontradas no banco SiaGold.');
    }

    const itemBarcodeCol = findColMeta(itemCols, ['BARRAS', 'COD_BARRAS', 'CODIGO_BARRAS', 'EAN', 'EAN13', 'GTIN']);
    const barrasItemCol = findColMeta(barrasCols, ['ID_ITEM', 'COD_ITEM', 'CODIGO']);
    const barrasCodeCol = findColMeta(barrasCols, ['BARRAS', 'COD_BARRAS', 'CODIGO_BARRAS', 'EAN', 'EAN13', 'GTIN']);
    const vendedorIdCol = findColMeta(vendedorCols, ['ID_VENDEDOR', 'CODIGO', 'ID']);
    const vendedorAtivoCol = findColMeta(vendedorCols, ['ATIVO', 'SITUACAO', 'STATUS']);

    // Estrutura da tabela dbo.CONTADOR
    const contadorEmpresaCol = findColMeta(contadorCols, ['ID_EMPRESA', 'EMPRESA', 'ID_FILIAL']);
    const contadorTabelaCol = findColMeta(contadorCols, ['TABELA', 'NM_TABELA', 'NOME_TABELA', 'ENTIDADE', 'CHAVE', 'CAMPO', 'ID_TABELA']);
    const contadorValorCol = findColMeta(contadorCols, ['CONTADOR', 'SEQUENCIA', 'VALOR', 'ULTIMO', 'CODIGO', 'PROXIMO', 'SEQ', 'NUMERO']);
    const contadorDirectPvndCol = findColMeta(contadorCols, ['PVND', 'ID_PVND']);

    const pvndMetaMap = {};
    for (const c of pvndCols) {
        pvndMetaMap[String(c.COLUMN_NAME || '').toUpperCase()] = c;
    }

    const pvndItensMetaMap = {};
    for (const c of pvndItensCols) {
        pvndItensMetaMap[String(c.COLUMN_NAME || '').toUpperCase()] = c;
    }

    return {
        hasItemBarcodeCol: Boolean(itemBarcodeCol),
        itemBarcodeCol: itemBarcodeCol?.COLUMN_NAME || null,
        hasBarrasTable: Boolean(barrasItemCol && barrasCodeCol),
        barrasItemCol: barrasItemCol?.COLUMN_NAME || 'ID_ITEM',
        barrasCodeCol: barrasCodeCol?.COLUMN_NAME || 'BARRAS',
        hasVendedorTable: Boolean(vendedorIdCol),
        vendedorIdCol: vendedorIdCol?.COLUMN_NAME || 'ID_VENDEDOR',
        vendedorAtivoCol: vendedorAtivoCol?.COLUMN_NAME || null,
        contador: {
            exists: contadorCols.length > 0,
            empresaCol: contadorEmpresaCol?.COLUMN_NAME || null,
            tabelaCol: contadorTabelaCol?.COLUMN_NAME || null,
            valorCol: contadorValorCol?.COLUMN_NAME || null,
            directPvndCol: contadorDirectPvndCol?.COLUMN_NAME || null
        },
        pvnd: pvndMetaMap,
        pvndItens: pvndItensMetaMap
    };
}

function bindSqlInputForColumn(req, paramName, value, colMeta, fallbackType) {
    const dt = String(colMeta?.DATA_TYPE || '').toLowerCase();
    const maxLen = Number(colMeta?.CHARACTER_MAXIMUM_LENGTH);

    if (value === null || value === undefined) {
        req.input(paramName, fallbackType || sql.VarChar(100), null);
        return;
    }

    if (dt === 'smallint') {
        req.input(paramName, sql.SmallInt, Number(value));
    } else if (dt === 'tinyint') {
        req.input(paramName, sql.TinyInt, Number(value));
    } else if (dt === 'int') {
        req.input(paramName, sql.Int, Number(value));
    } else if (dt === 'bigint') {
        req.input(paramName, sql.BigInt, Number(value));
    } else if (dt === 'decimal' || dt === 'numeric' || dt === 'money' || dt === 'smallmoney' || dt === 'float') {
        req.input(paramName, sql.Decimal(18, 3), Number(value));
    } else if (dt === 'text' || dt === 'ntext') {
        req.input(paramName, sql.Text, String(value));
    } else if (dt === 'char' || dt === 'varchar' || dt === 'nchar' || dt === 'nvarchar') {
        const safeLen = Number.isFinite(maxLen) && maxLen > 0 ? maxLen : 255;
        req.input(paramName, sql.VarChar(safeLen), truncateStr(value, safeLen));
    } else if (fallbackType) {
        req.input(paramName, fallbackType, value);
    } else {
        req.input(paramName, String(value));
    }
}

function resolvePvndDefaultValue(colMeta, envOverride, fallbackStr, fallbackNum = 1) {
    if (envOverride !== undefined && envOverride !== null && String(envOverride).trim() !== '') {
        const dt = String(colMeta?.DATA_TYPE || '').toLowerCase();
        if (['int', 'smallint', 'tinyint', 'bigint'].includes(dt)) {
            const parsed = Number(envOverride);
            return Number.isFinite(parsed) ? parsed : fallbackNum;
        }
        const maxLen = Number(colMeta?.CHARACTER_MAXIMUM_LENGTH);
        return Number.isFinite(maxLen) && maxLen > 0 ? truncateStr(envOverride, maxLen) : String(envOverride).trim();
    }

    const dt = String(colMeta?.DATA_TYPE || '').toLowerCase();
    const defClean = cleanColumnDefaultValue(colMeta?.COLUMN_DEFAULT);

    if (['int', 'smallint', 'tinyint', 'bigint'].includes(dt)) {
        if (defClean !== null && /^-?\d+$/.test(defClean)) {
            return Number(defClean);
        }
        return fallbackNum;
    }

    if (defClean !== null && defClean !== '' && !/getdate|newid/i.test(defClean)) {
        const maxLen = Number(colMeta?.CHARACTER_MAXIMUM_LENGTH);
        return Number.isFinite(maxLen) && maxLen > 0 ? truncateStr(defClean, maxLen) : defClean;
    }

    const maxLen = Number(colMeta?.CHARACTER_MAXIMUM_LENGTH);
    return Number.isFinite(maxLen) && maxLen > 0 ? truncateStr(fallbackStr, maxLen) : fallbackStr;
}

async function resolveSiagoldItemId(pool, schema, item) {
    const rawCode = String(item?.internalCode ?? item?.internal_code ?? '').trim();
    const cleanEan = String(item?.ean ?? item?.barcode ?? '').replace(/\D/g, '').trim();
    const eanNoZero = cleanEan.replace(/^0+/, '') || cleanEan;

    // 1. Código interno numérico válido confirmado em dbo.ITEM
    if (/^\d+$/.test(rawCode)) {
        const numCode = Number(rawCode);
        const isLikelyEan13 = cleanEan && rawCode === cleanEan && rawCode.length >= 10;
        if (!isLikelyEan13 && Number.isInteger(numCode) && numCode > 0 && numCode <= 2147483647) {
            const req = pool.request().input('idItem', sql.Int, numCode);
            const res = await req.query(`
                SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
                SET NOCOUNT ON;
                SELECT TOP 1 ID_ITEM FROM dbo.ITEM WITH (NOLOCK) WHERE ID_ITEM = @idItem;
            `);
            const foundId = res?.recordset?.[0]?.ID_ITEM;
            if (foundId && Number.isInteger(Number(foundId)) && Number(foundId) > 0) {
                return Number(foundId);
            }
        }
    }

    // 2. Busca pelo EAN em dbo.ITEM (se existir coluna de código de barras) ou dbo.BARRAS
    if (cleanEan) {
        if (schema.hasItemBarcodeCol && schema.itemBarcodeCol) {
            const req = pool.request()
                .input('ean1', sql.VarChar(40), cleanEan)
                .input('ean2', sql.VarChar(40), eanNoZero);
            const res = await req.query(`
                SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
                SET NOCOUNT ON;
                SELECT TOP 1 ID_ITEM
                FROM dbo.ITEM WITH (NOLOCK)
                WHERE LTRIM(RTRIM(CAST([${schema.itemBarcodeCol}] AS VARCHAR(40)))) IN (@ean1, @ean2);
            `);
            const foundId = res?.recordset?.[0]?.ID_ITEM;
            if (foundId && Number.isInteger(Number(foundId)) && Number(foundId) > 0) {
                return Number(foundId);
            }
        }

        if (schema.hasBarrasTable) {
            const req = pool.request()
                .input('ean1', sql.VarChar(40), cleanEan)
                .input('ean2', sql.VarChar(40), eanNoZero);
            const res = await req.query(`
                SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
                SET NOCOUNT ON;
                SELECT TOP 1 b.[${schema.barrasItemCol}] AS ID_ITEM
                FROM dbo.BARRAS b WITH (NOLOCK)
                INNER JOIN dbo.ITEM i WITH (NOLOCK) ON i.ID_ITEM = b.[${schema.barrasItemCol}]
                WHERE LTRIM(RTRIM(CAST(b.[${schema.barrasCodeCol}] AS VARCHAR(40)))) IN (@ean1, @ean2);
            `);
            const foundId = res?.recordset?.[0]?.ID_ITEM;
            if (foundId && Number.isInteger(Number(foundId)) && Number(foundId) > 0) {
                return Number(foundId);
            }
        }
    }

    return null;
}

async function resolveSiagoldSellerId(pool, schema, requestedSellerCode, defaultSellerId) {
    const parsedRequested = Number(String(requestedSellerCode || '').trim());
    const parsedDefault = Number(defaultSellerId) || 12;

    const checkSeller = async (candidateId) => {
        if (!Number.isInteger(candidateId) || candidateId <= 0 || candidateId > 32767) {
            return null;
        }
        if (!schema.hasVendedorTable) {
            return candidateId;
        }
        const req = pool.request().input('idVendedor', sql.SmallInt, candidateId);
        const activeCond = schema.vendedorAtivoCol
            ? `AND LTRIM(RTRIM(CAST([${schema.vendedorAtivoCol}] AS VARCHAR(10)))) IN ('1', 'S', 'T', 'TRUE')`
            : '';
        const res = await req.query(`
            SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
            SET NOCOUNT ON;
            SELECT TOP 1 [${schema.vendedorIdCol}] AS ID_VENDEDOR
            FROM dbo.VENDEDOR WITH (NOLOCK)
            WHERE [${schema.vendedorIdCol}] = @idVendedor
              ${activeCond};
        `);
        const found = res?.recordset?.[0]?.ID_VENDEDOR;
        return found !== undefined && found !== null && Number(found) > 0 ? Number(found) : null;
    };

    const validRequested = await checkSeller(parsedRequested);
    if (validRequested) {
        return { idVendedor: validRequested, usedFallback: false };
    }

    if (requestedSellerCode) {
        console.warn(
            `⚠️ [SIAGOLD PRÉ-VENDA] Vendedor ERP '${requestedSellerCode}' inválido ou inativo em dbo.VENDEDOR. Usando fallback SIAGOLD_DEFAULT_SELLER_ID=${parsedDefault}.`
        );
    }

    const validDefault = await checkSeller(parsedDefault);
    return {
        idVendedor: validDefault || parsedDefault,
        usedFallback: true
    };
}

async function allocateNextPvndIdInTransaction(tx, schema, idEmpresa) {
    const maxRes = await new sql.Request(tx).query(`
        SELECT ISNULL(MAX(ID_PVND) / 1000, 0) AS MaxSeq
        FROM dbo.PVND WITH (UPDLOCK, HOLDLOCK);
    `);
    const maxPvndSeq = Number(maxRes?.recordset?.[0]?.MaxSeq) || 0;

    let contadorSeq = 0;
    const cMeta = schema.contador;

    if (cMeta.exists && cMeta.tabelaCol && cMeta.valorCol) {
        const readReq = new sql.Request(tx);
        readReq.input('tabela', sql.VarChar(60), 'PVND');
        if (cMeta.empresaCol) {
            readReq.input('idEmpresa', sql.Int, idEmpresa);
        }
        const empresaWhere = cMeta.empresaCol ? `AND [${cMeta.empresaCol}] = @idEmpresa` : '';
        const cntRes = await readReq.query(`
            SELECT TOP 1 [${cMeta.valorCol}] AS SeqVal
            FROM dbo.CONTADOR WITH (UPDLOCK, HOLDLOCK)
            WHERE UPPER(LTRIM(RTRIM(CAST([${cMeta.tabelaCol}] AS VARCHAR(60))))) = @tabela
              ${empresaWhere};
        `);

        const hasRow = Boolean(cntRes?.recordset?.length > 0);
        contadorSeq = hasRow ? (Number(cntRes.recordset[0].SeqVal) || 0) : 0;

        const nextSeq = Math.max(contadorSeq, maxPvndSeq) + 1;
        const updReq = new sql.Request(tx);
        updReq.input('tabela', sql.VarChar(60), 'PVND');
        updReq.input('nextSeq', sql.Int, nextSeq);
        if (cMeta.empresaCol) {
            updReq.input('idEmpresa', sql.Int, idEmpresa);
        }

        if (hasRow) {
            await updReq.query(`
                UPDATE dbo.CONTADOR
                SET [${cMeta.valorCol}] = @nextSeq
                WHERE UPPER(LTRIM(RTRIM(CAST([${cMeta.tabelaCol}] AS VARCHAR(60))))) = @tabela
                  ${empresaWhere};
            `);
        } else if (cMeta.empresaCol) {
            await updReq.query(`
                INSERT INTO dbo.CONTADOR ([${cMeta.tabelaCol}], [${cMeta.empresaCol}], [${cMeta.valorCol}])
                VALUES (@tabela, @idEmpresa, @nextSeq);
            `);
        } else {
            await updReq.query(`
                INSERT INTO dbo.CONTADOR ([${cMeta.tabelaCol}], [${cMeta.valorCol}])
                VALUES (@tabela, @nextSeq);
            `);
        }

        return {
            nextSeq,
            idPvnd: nextSeq * 1000 + idEmpresa
        };
    }

    if (cMeta.exists && cMeta.directPvndCol) {
        const readReq = new sql.Request(tx);
        if (cMeta.empresaCol) {
            readReq.input('idEmpresa', sql.Int, idEmpresa);
        }
        const empresaWhere = cMeta.empresaCol ? `WHERE [${cMeta.empresaCol}] = @idEmpresa` : '';
        const cntRes = await readReq.query(`
            SELECT TOP 1 [${cMeta.directPvndCol}] AS SeqVal
            FROM dbo.CONTADOR WITH (UPDLOCK, HOLDLOCK)
            ${empresaWhere};
        `);
        const hasRow = Boolean(cntRes?.recordset?.length > 0);
        contadorSeq = hasRow ? (Number(cntRes.recordset[0].SeqVal) || 0) : 0;
        const nextSeq = Math.max(contadorSeq, maxPvndSeq) + 1;

        if (hasRow) {
            const updReq = new sql.Request(tx).input('nextSeq', sql.Int, nextSeq);
            if (cMeta.empresaCol) updReq.input('idEmpresa', sql.Int, idEmpresa);
            await updReq.query(`
                UPDATE dbo.CONTADOR
                SET [${cMeta.directPvndCol}] = @nextSeq
                ${empresaWhere};
            `);
        }

        return {
            nextSeq,
            idPvnd: nextSeq * 1000 + idEmpresa
        };
    }

    const nextSeq = maxPvndSeq + 1;
    return {
        nextSeq,
        idPvnd: nextSeq * 1000 + idEmpresa
    };
}

async function writeSiagoldPresaleOrder(dbConfig, orderPayload, cachedSchema = null) {
    const cfg = resolveSiagoldPresaleConfig(dbConfig);
    if (!cfg.enabled) {
        return {
            status: 'failed',
            permanent: true,
            errorMessage: 'SIAGOLD_PRESALE_ENABLED está desativado neste agente.'
        };
    }

    const rawOrderId = String(orderPayload?.orderId || '').trim();
    const cleanedOrderId = rawOrderId.replace(/[^a-zA-Z0-9]/g, '');
    if (!cleanedOrderId) {
        return {
            status: 'failed',
            permanent: true,
            errorMessage: 'Pedido sem orderId válido para gravação no SiaGold.'
        };
    }

    const npedOrderId = truncateStr(`FF${cleanedOrderId}`, 20);
    const npedCode = truncateStr(
        String(orderPayload?.orderCode || cleanedOrderId.slice(-8)).replace(/^#/, ''),
        20,
        'FARMAFLOW'
    );
    const npedCoName = 'FARMAFLOW';

    let pool;
    let tx;

    try {
        pool = await sql.connect(dbConfig);

        // 1. Idempotência determinística ANTES de abrir transação de gravação
        const dupReq = pool.request().input('npedOrderId', sql.VarChar(20), npedOrderId);
        const dupRes = await dupReq.query(`
            SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
            SET NOCOUNT ON;
            SELECT TOP 1 ID_PVND
            FROM dbo.PVND WITH (NOLOCK)
            WHERE NPED_ORDER_ID = @npedOrderId;
        `);
        const existingIdPvnd = dupRes?.recordset?.[0]?.ID_PVND;
        if (existingIdPvnd && Number(existingIdPvnd) > 0) {
            return {
                status: 'sent',
                alreadyExists: true,
                erpPresaleNumber: String(existingIdPvnd),
                payloadPreview: {
                    alreadyExists: true,
                    idPvnd: Number(existingIdPvnd),
                    npedOrderId
                },
                schema: cachedSchema
            };
        }

        const schema = cachedSchema || await inspectSiagoldPresaleSchema(pool);

        // 2. Validação estrita de todos os itens (nunca gravar pré-venda parcial)
        const incomingItems = Array.isArray(orderPayload?.items) ? orderPayload.items : [];
        if (incomingItems.length === 0) {
            return {
                status: 'failed',
                permanent: true,
                errorMessage: 'Pedido sem itens para gravação na pré-venda SiaGold.',
                schema
            };
        }

        const missingItems = [];
        const preparedItems = [];
        let calculatedItemsNetSum = 0;

        for (let i = 0; i < incomingItems.length; i++) {
            const it = incomingItems[i];
            const idItem = await resolveSiagoldItemId(pool, schema, it);
            if (!idItem) {
                missingItems.push(
                    `${String(it?.name || 'Item').slice(0, 40)} (cod=${it?.internalCode || '-'}, ean=${it?.ean || '-'})`
                );
                continue;
            }

            const qty = Math.max(0.001, Number(it?.quantity) || 1);
            const rawUnit = Number(it?.unitPrice) > 0 ? Number(it.unitPrice) : Number(it?.originalPrice || 0);
            const unitario = roundMoney(rawUnit);
            const itemDiscount = roundMoney(Math.max(0, Number(it?.discountAmount) || 0));
            const itemDscAcr = itemDiscount > 0 ? roundMoney(-itemDiscount) : 0.00;
            const tipoPreco = it?.isPromotional ? 'P' : 'N';
            const lineTotal = roundMoney(qty * unitario + itemDscAcr);
            calculatedItemsNetSum = roundMoney(calculatedItemsNetSum + lineTotal);

            preparedItems.push({
                seq: i + 1,
                idItem,
                name: String(it?.name || ''),
                quantidade: qty,
                unitario,
                dscAcr: itemDscAcr,
                tipoPreco,
                frete: 0.00,
                cancelado: 'N'
            });
        }

        if (missingItems.length > 0) {
            return {
                status: 'failed',
                permanent: true,
                errorMessage: `Item(ns) sem ID_ITEM válido no SiaGold: ${missingItems.join('; ')}`.slice(0, 500),
                schema
            };
        }

        // 3. Validação de ID_VENDEDOR em dbo.VENDEDOR
        const sellerRes = await resolveSiagoldSellerId(
            pool,
            schema,
            orderPayload?.erpSellerCode,
            cfg.defaultSellerId
        );

        // 4. Cálculo financeiro de cabeçalho e OBS
        const rawDeliveryFee = roundMoney(orderPayload?.deliveryFee || 0);
        const taxaEntrega = rawDeliveryFee > 0 ? rawDeliveryFee : null;
        const orderDiscount = roundMoney(Math.max(0, Number(orderPayload?.discountAmount) || 0));
        const headerDscAcr = orderDiscount > 0 ? roundMoney(-orderDiscount) : 0.00;
        const computedHeaderTotal = roundMoney(calculatedItemsNetSum + (taxaEntrega || 0) + headerDscAcr);
        const incomingTotal = roundMoney(orderPayload?.totalAmount || 0);
        const finalHeaderTotal =
            incomingTotal > 0 && Math.abs(computedHeaderTotal - incomingTotal) <= 0.05
                ? incomingTotal
                : (computedHeaderTotal > 0 ? computedHeaderTotal : incomingTotal);

        const custName = truncateStr(orderPayload?.customerName || 'Consumidor', 60);
        const custPhone = truncateStr(orderPayload?.customerPhone || '', 25);
        const paymentMethod = truncateStr(orderPayload?.paymentMethod || 'Nao informado', 40);
        const notes = truncateStr(orderPayload?.notes || '', 300);

        const obsParts = [
            `FARMAFLOW #${npedCode}`,
            `Cli: ${custName}${custPhone ? ` (${custPhone})` : ''}`,
            `Pag: ${paymentMethod}`
        ];
        if (notes) {
            obsParts.push(notes);
        }
        const obsText = obsParts.join(' | ').replace(/\s+/g, ' ').trim();

        const now = new Date();
        const hhmmss = [
            String(now.getHours()).padStart(2, '0'),
            String(now.getMinutes()).padStart(2, '0'),
            String(now.getSeconds()).padStart(2, '0')
        ].join(':');

        const horaColMeta = schema.pvnd.HORA;
        const horaIsString = !horaColMeta || ['varchar', 'char', 'nvarchar', 'nchar', 'time'].includes(String(horaColMeta.DATA_TYPE || '').toLowerCase());

        const pvndTipo = resolvePvndDefaultValue(schema.pvnd.TIPO, process.env.SIAGOLD_PVND_TIPO, 'PV', 1);
        const pvndSituacao = resolvePvndDefaultValue(schema.pvnd.SITUACAO, process.env.SIAGOLD_PVND_SITUACAO, 'A', 0);
        const pvndProcessado = resolvePvndDefaultValue(schema.pvnd.PROCESSADO, process.env.SIAGOLD_PVND_PROCESSADO, 'N', 0);

        const headerPreview = {
            ID_EMPRESA: cfg.idEmpresa,
            ID_VENDAF: cfg.idVendaf,
            ID_PESSOA: cfg.defaultPessoaId,
            ID_VENDEDOR: sellerRes.idVendedor,
            DATA: now.toISOString().slice(0, 10),
            HORA: hhmmss,
            TIPO: pvndTipo,
            TOTAL: Number(finalHeaderTotal.toFixed(2)),
            TAXA_ENTREGA: taxaEntrega !== null ? Number(taxaEntrega.toFixed(2)) : null,
            DSC_ACR: Number(headerDscAcr.toFixed(2)),
            OBS: obsText,
            SITUACAO: pvndSituacao,
            PROCESSADO: pvndProcessado,
            ID_USUARIO: cfg.idUsuario,
            ID_TERMINAL: cfg.idTerminal,
            NPED_CONAME: npedCoName,
            NPED_CODE: npedCode,
            NPED_ORDER_ID: npedOrderId
        };

        const payloadPreview = {
            dryRun: cfg.dryRun,
            sellerUsedFallback: sellerRes.usedFallback,
            PVND: headerPreview,
            PVND_ITENS: preparedItems.map(it => ({
                SEQ: it.seq,
                ID_ITEM: it.idItem,
                QUANTIDADE: it.quantidade,
                UNITARIO: Number(it.unitario.toFixed(2)),
                DSC_ACR: Number(it.dscAcr.toFixed(2)),
                TIPOPRECO: it.tipoPreco,
                FRETE: 0.00,
                CANCELADO: 'N'
            }))
        };

        // 5. DRY RUN: valida tudo no SQL Server sem incrementar CONTADOR nem executar INSERT
        if (cfg.dryRun) {
            console.log('[PRESALE_DRY_RUN]', JSON.stringify(payloadPreview, null, 2));
            return {
                status: 'dry_run',
                dryRun: true,
                payloadPreview,
                schema
            };
        }

        // 6. Gravação real atômica dentro de mssql.Transaction
        tx = new sql.Transaction(pool);
        await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

        const { idPvnd } = await allocateNextPvndIdInTransaction(tx, schema, cfg.idEmpresa);

        const horaExprSql = horaIsString ? '@hora' : 'GETDATE()';
        const insertPvndReq = new sql.Request(tx);
        insertPvndReq.input('idPvnd', sql.Int, idPvnd);
        insertPvndReq.input('idEmpresa', sql.Int, cfg.idEmpresa);
        insertPvndReq.input('idVendaf', sql.Int, cfg.idVendaf);
        insertPvndReq.input('idPessoa', sql.Int, cfg.defaultPessoaId);
        insertPvndReq.input('idVendedor', sql.SmallInt, sellerRes.idVendedor);
        if (horaIsString) {
            bindSqlInputForColumn(insertPvndReq, 'hora', hhmmss, schema.pvnd.HORA, sql.VarChar(8));
        }
        bindSqlInputForColumn(insertPvndReq, 'tipo', pvndTipo, schema.pvnd.TIPO, sql.VarChar(2));
        insertPvndReq.input('total', sql.Decimal(18, 2), Number(finalHeaderTotal.toFixed(2)));
        insertPvndReq.input('taxaEntrega', sql.Decimal(18, 2), taxaEntrega !== null ? Number(taxaEntrega.toFixed(2)) : null);
        insertPvndReq.input('dscAcr', sql.Decimal(18, 2), Number(headerDscAcr.toFixed(2)));
        insertPvndReq.input('obs', sql.Text, obsText);
        bindSqlInputForColumn(insertPvndReq, 'situacao', pvndSituacao, schema.pvnd.SITUACAO, sql.VarChar(2));
        bindSqlInputForColumn(insertPvndReq, 'processado', pvndProcessado, schema.pvnd.PROCESSADO, sql.VarChar(2));
        insertPvndReq.input('idUsuario', sql.Int, cfg.idUsuario);
        insertPvndReq.input('idTerminal', sql.Int, cfg.idTerminal);
        insertPvndReq.input('npedConame', sql.VarChar(30), npedCoName);
        insertPvndReq.input('npedCode', sql.VarChar(20), npedCode);
        insertPvndReq.input('npedOrderId', sql.VarChar(20), npedOrderId);

        await insertPvndReq.query(`
            INSERT INTO dbo.PVND (
                ID_PVND,
                ID_EMPRESA,
                ID_VENDAF,
                ID_PESSOA,
                ID_VENDEDOR,
                DATA,
                HORA,
                TIPO,
                TOTAL,
                TAXA_ENTREGA,
                DSC_ACR,
                OBS,
                SITUACAO,
                PROCESSADO,
                ID_USUARIO,
                ID_TERMINAL,
                NPED_CONAME,
                NPED_CODE,
                NPED_ORDER_ID
            ) VALUES (
                @idPvnd,
                @idEmpresa,
                @idVendaf,
                @idPessoa,
                @idVendedor,
                CAST(GETDATE() AS DATE),
                ${horaExprSql},
                @tipo,
                @total,
                @taxaEntrega,
                @dscAcr,
                @obs,
                @situacao,
                @processado,
                @idUsuario,
                @idTerminal,
                @npedConame,
                @npedCode,
                @npedOrderId
            );
        `);

        const includeItemEmpresa = Boolean(schema.pvndItens.ID_EMPRESA);

        for (const item of preparedItems) {
            const itemReq = new sql.Request(tx);
            itemReq.input('idPvnd', sql.Int, idPvnd);
            if (includeItemEmpresa) {
                itemReq.input('idEmpresa', sql.Int, cfg.idEmpresa);
            }
            itemReq.input('seq', sql.SmallInt, item.seq);
            itemReq.input('idItem', sql.Int, item.idItem);
            itemReq.input('quantidade', sql.Decimal(18, 3), item.quantidade);
            itemReq.input('unitario', sql.Decimal(18, 2), Number(item.unitario.toFixed(2)));
            itemReq.input('dscAcr', sql.Decimal(18, 2), Number(item.dscAcr.toFixed(2)));
            itemReq.input('tipoPreco', sql.VarChar(1), item.tipoPreco);
            itemReq.input('frete', sql.Decimal(18, 2), 0.00);
            itemReq.input('cancelado', sql.VarChar(1), 'N');

            await itemReq.query(`
                INSERT INTO dbo.PVND_ITENS (
                    ID_PVND,
                    ${includeItemEmpresa ? 'ID_EMPRESA,' : ''}
                    SEQ,
                    ID_ITEM,
                    QUANTIDADE,
                    UNITARIO,
                    DSC_ACR,
                    TIPOPRECO,
                    FRETE,
                    CANCELADO
                ) VALUES (
                    @idPvnd,
                    ${includeItemEmpresa ? '@idEmpresa,' : ''}
                    @seq,
                    @idItem,
                    @quantidade,
                    @unitario,
                    @dscAcr,
                    @tipoPreco,
                    @frete,
                    @cancelado
                );
            `);
        }

        await tx.commit();
        tx = null;

        console.log(
            `✅ [SIAGOLD PRÉ-VENDA] Gravada com sucesso no PDV! ID_PVND=${idPvnd} | Pedido=#${npedCode} | Total=R$ ${finalHeaderTotal.toFixed(2)} | Itens=${preparedItems.length}`
        );

        return {
            status: 'sent',
            alreadyExists: false,
            erpPresaleNumber: String(idPvnd),
            payloadPreview: {
                idPvnd,
                npedOrderId,
                npedCode,
                total: Number(finalHeaderTotal.toFixed(2)),
                itemsCount: preparedItems.length
            },
            schema
        };
    } catch (err) {
        if (tx) {
            try {
                await tx.rollback();
            } catch (rbErr) {
                console.error('❌ [SIAGOLD PRÉ-VENDA] Erro ao executar rollback:', rbErr.message);
            }
        }
        throw err;
    } finally {
        if (pool) {
            try {
                await pool.close();
            } catch (_) {}
        }
    }
}

module.exports = {
    resolveSiagoldPresaleConfig,
    writeSiagoldPresaleOrder
};

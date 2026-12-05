import React from 'react';
import { Trophy, Target, CheckCircle2, AlertCircle, Building2 } from 'lucide-react';
import { StoreComparisonItem } from './types';

interface StoresRankingSectionProps {
  isConsolidated: boolean;
  goalMonthRef?: string;
  storesRanking: StoreComparisonItem[];
  onSelectStore: (storeId: string) => void;
  onOpenGoalsModal: (storeId?: string) => void;
  formatDurationSeconds: (sec: number | null | undefined) => string;
  formatCurrencyBRL: (val: number | null | undefined) => string;
}

export const StoresRankingSection: React.FC<StoresRankingSectionProps> = ({
  isConsolidated,
  goalMonthRef,
  storesRanking,
  onSelectStore,
  onOpenGoalsModal,
  formatDurationSeconds,
  formatCurrencyBRL,
}) => {
  if (!storesRanking || storesRanking.length === 0) return null;

  const renderRankBadge = (idx: number) => {
    if (idx === 0) return '🥇 #1';
    if (idx === 1) return '🥈 #2';
    if (idx === 2) return '🥉 #3';
    return `#${idx + 1}`;
  };

  const scoreColorClass = (score: number) => {
    if (score >= 80) return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    if (score >= 50) return 'bg-amber-100 text-amber-800 border-amber-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  };

  if (isConsolidated) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
              <Trophy className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900">
                Ranking de Lojas &amp; Metas Mensais
              </h2>
              <p className="text-xs text-slate-500">
                Score ponderado (40% Vendas/Conversão • 30% 1ª Resposta • 30% CSAT)
                {goalMonthRef ? ` • Ref. ${goalMonthRef}` : ''} — clique na unidade para filtrar
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
              {storesRanking.length} lojas na rede
            </span>
            <button
              type="button"
              onClick={() => onOpenGoalsModal()}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Target className="w-3.5 h-3.5" />
              <span>Definir Metas</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-400">
                <th className="py-3 px-3">Pos.</th>
                <th className="py-3 px-3">Unidade</th>
                <th className="py-3 px-3 text-center">Score</th>
                <th className="py-3 px-3">Meta de Vendas</th>
                <th className="py-3 px-3 text-center">Conversão</th>
                <th className="py-3 px-3 text-center">1ª Resposta</th>
                <th className="py-3 px-3 text-center">CSAT (1–5)</th>
                <th className="py-3 px-3 text-center">Abandono / Retirada</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {storesRanking.map((st, idx) => {
                const goal = st.goal;
                const score = st.overallScore ?? 0;
                const revPct = st.revenueProgressPct;
                const targetRev = goal?.targetRevenue ?? 0;
                const targetConv = goal?.targetConversionRate ?? 30;
                const targetSla = goal?.targetFirstResponseMinutes ?? 5;
                const targetCsat = goal?.targetCsat ?? 4.5;

                return (
                  <tr
                    key={st.storeId}
                    onClick={() => onSelectStore(st.storeId)}
                    title={`Clique para filtrar os indicadores apenas da unidade ${st.storeName}`}
                    className="hover:bg-emerald-50/50 transition-colors cursor-pointer group"
                  >
                    <td className="py-3 px-3 font-black text-slate-700 whitespace-nowrap">
                      {renderRankBadge(st.rank ? st.rank - 1 : idx)}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900 group-hover:text-emerald-700 transition-colors">
                          {st.storeName}
                        </span>
                        {st.isMatrix && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-black uppercase">
                            Matriz
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {st.totalConversations} conversas ({st.closedConversations} fin. /{' '}
                        {st.openConversations} ab.)
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-xs font-black ${scoreColorClass(score)}`}
                      >
                        {score}/100
                      </span>
                    </td>
                    <td className="py-3 px-3 min-w-[175px]">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-black text-emerald-700">
                          {formatCurrencyBRL(st.revenueGenerated)}
                        </span>
                        {targetRev > 0 ? (
                          <span className="text-slate-500 font-bold">
                            {revPct ?? 0}% de {formatCurrencyBRL(targetRev)}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[10px]">Sem meta R$</span>
                        )}
                      </div>
                      {targetRev > 0 && (
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1.5">
                          <div
                            className={`h-full rounded-full transition-all ${
                              (revPct ?? 0) >= 100 ? 'bg-emerald-500' : 'bg-blue-500'
                            }`}
                            style={{ width: `${Math.min(100, revPct ?? 0)}%` }}
                          />
                        </div>
                      )}
                      <div className="text-[10px] text-slate-400 font-semibold mt-0.5">
                        {st.convertedCount} vendas no período
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-black ${
                          st.conversionHit
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {st.conversionRate}%
                      </span>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        Meta: {targetConv}%
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center">
                      {st.avgFirstResponseSeconds !== null ? (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-black ${
                            st.responseTimeHit
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {formatDurationSeconds(st.avgFirstResponseSeconds)}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        Meta: ≤ {targetSla}m
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <div className="inline-flex flex-col items-center">
                        {st.csatAverage !== null ? (
                          <span
                            className={`px-2 py-0.5 rounded-md font-black ${
                              st.csatHit
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-50 text-amber-800'
                            }`}
                          >
                            {st.csatAverage.toFixed(2)} ★ ({st.csatTotalAnswered})
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                        <span className="text-[10px] text-slate-400 mt-0.5">
                          Meta: {targetCsat.toFixed(1)} ★
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <div className="inline-flex flex-col items-center gap-1">
                        <span
                          className={`px-2 py-0.5 rounded-md font-bold ${
                            st.abandonmentRate > 25
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {st.abandonmentRate}% aband.
                        </span>
                        <span className="text-[10px] font-bold text-teal-700">
                          {st.pickupInStoreCount} retirada(s)
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // Visão Filial (ou Matriz com 1 loja selecionada): Progresso da Meta Mensal da Unidade
  const single = storesRanking[0];
  const goal = single.goal;
  const targetRev = goal?.targetRevenue ?? 0;
  const targetConv = goal?.targetConversionRate ?? 30;
  const targetSla = goal?.targetFirstResponseMinutes ?? 5;
  const targetCsat = goal?.targetCsat ?? 4.5;
  const revRemaining = Math.max(0, targetRev - single.revenueGenerated);
  const revPct = single.revenueProgressPct ?? 0;
  const score = single.overallScore ?? 0;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
            <Building2 className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-black text-slate-900">
                Progresso da Meta Mensal da Unidade
              </h2>
              <span
                className={`px-2 py-0.5 rounded-lg border text-xs font-black ${scoreColorClass(score)}`}
              >
                Score {score}/100
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {single.storeName}
              {goalMonthRef ? ` • Referência ${goalMonthRef}` : ''}
              {!goal?.hasGoal ? ' • Usando metas padrão (configure em Metas Mensais)' : ''}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenGoalsModal(single.storeId)}
          className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
        >
          <Target className="w-3.5 h-3.5" />
          <span>Editar Metas</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Card Meta Vendas */}
        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
            <span>Meta de Vendas</span>
            {targetRev > 0 && (
              <span className="font-black text-emerald-700">{revPct}%</span>
            )}
          </div>
          <div className="text-lg font-black text-slate-900">
            {formatCurrencyBRL(single.revenueGenerated)}
          </div>
          {targetRev > 0 ? (
            <>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden my-2">
                <div
                  className={`h-full rounded-full ${
                    revPct >= 100 ? 'bg-emerald-500' : 'bg-blue-600'
                  }`}
                  style={{ width: `${Math.min(100, revPct)}%` }}
                />
              </div>
              <p className="text-[11px] font-semibold text-slate-600">
                {revRemaining <= 0
                  ? `Meta de ${formatCurrencyBRL(targetRev)} batida!`
                  : `Faltam ${formatCurrencyBRL(revRemaining)} para ${formatCurrencyBRL(targetRev)}`}
              </p>
            </>
          ) : (
            <p className="text-[11px] text-slate-400 mt-1">
              Defina uma meta mensal em R$ para acompanhar o progresso
            </p>
          )}
        </div>

        {/* Card Meta Conversão */}
        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
            <span>Meta de Conversão</span>
            {single.conversionHit ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-500" />
            )}
          </div>
          <div className="text-lg font-black text-slate-900">
            {single.conversionRate}%{' '}
            <span className="text-xs font-bold text-slate-400">/ {targetConv}%</span>
          </div>
          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden my-2">
            <div
              className={`h-full rounded-full ${
                single.conversionHit ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
              style={{ width: `${Math.min(100, single.conversionProgressPct ?? 0)}%` }}
            />
          </div>
          <p className="text-[11px] font-semibold text-slate-600">
            {single.conversionHit
              ? 'Conversão dentro da meta!'
              : `Faltam ${Math.max(0, Number((targetConv - single.conversionRate).toFixed(1)))} p.p.`}
          </p>
        </div>

        {/* Card Meta 1ª Resposta */}
        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
            <span>SLA 1ª Resposta</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-black uppercase ${
                single.avgFirstResponseSeconds === null
                  ? 'bg-slate-200 text-slate-600'
                  : single.responseTimeHit
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-rose-100 text-rose-700'
              }`}
            >
              {single.avgFirstResponseSeconds === null
                ? 'Sem dados'
                : single.responseTimeHit
                  ? 'No prazo'
                  : 'Acima da meta'}
            </span>
          </div>
          <div
            className={`text-lg font-black ${
              single.avgFirstResponseSeconds === null
                ? 'text-slate-700'
                : single.responseTimeHit
                  ? 'text-emerald-700'
                  : 'text-rose-600'
            }`}
          >
            {formatDurationSeconds(single.avgFirstResponseSeconds)}
          </div>
          <p className="text-[11px] font-semibold text-slate-600 mt-2">
            Meta máxima: até {targetSla} min
          </p>
        </div>

        {/* Card Meta CSAT */}
        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
            <span>Meta Satisfação CSAT</span>
            {single.csatHit && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
          </div>
          <div className="text-lg font-black text-slate-900">
            {single.csatAverage !== null ? `${single.csatAverage.toFixed(2)} ★` : '—'}{' '}
            <span className="text-xs font-bold text-slate-400">
              / {targetCsat.toFixed(1)} ★
            </span>
          </div>
          <p className="text-[11px] font-semibold text-slate-600 mt-2">
            {single.csatAverage === null
              ? 'Sem notas CSAT no período'
              : single.csatHit
                ? 'Nota média acima da meta!'
                : `Faltam ${(targetCsat - single.csatAverage).toFixed(2)} pts para a meta`}
          </p>
        </div>
      </div>
    </div>
  );
};

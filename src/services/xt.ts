import { CandleData, CryptoPair, ExchangeAccountBalance, LivePosition, LiveTradeOrder, Timeframe } from '../types/crypto';

export interface XtOrderParams {
  symbol: string;
  orderSide: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  positionSide: 'LONG' | 'SHORT';
  amount: number;
  price?: number;
  triggerProfitPrice?: number;
  triggerStopPrice?: number;
  clientOrderId?: string;
}

/**
 * Standardize any symbol string into XT format (e.g. BTCUSDT or BTC/USDT -> btc_usdt)
 */
export function toXtSymbol(symbol: string): string {
  if (!symbol) return 'btc_usdt';
  let s = symbol.toLowerCase().replace('/', '');
  if (s.endsWith('usdt') && !s.includes('_')) {
    s = s.slice(0, -4) + '_usdt';
  } else if (!s.includes('_')) {
    s = s + '_usdt';
  }
  const standardMemeMap: Record<string, string> = {
    'pepe_usdt': '1000pepe_usdt',
    'shib_usdt': '1000shib_usdt',
    'bonk_usdt': '1000bonk_usdt',
    'floki_usdt': '1000floki_usdt',
    'lunc_usdt': '1000lunc_usdt',
    'rats_usdt': '1000rats_usdt',
    'sats_usdt': '1000sats_usdt',
    'xec_usdt': '1000xec_usdt',
    'cat_usdt': '1000cat_usdt',
    'cheems_usdt': '1000cheems_usdt',
    'btt_usdt': '1000btt_usdt',
  };
  return standardMemeMap[s] || s;
}

/**
 * Format XT symbol for user display (e.g. btc_usdt -> BTC/USDT)
 */
export function fromXtSymbol(symbol: string): string {
  if (!symbol) return 'BTC/USDT';
  const parts = symbol.split('_');
  if (parts.length === 2) {
    return `${parts[0].toUpperCase()}/${parts[1].toUpperCase()}`;
  }
  return symbol.toUpperCase();
}

/**
 * Helper to safely fetch and parse JSON without crashing on 502 Bad Gateway / HTML error pages
 */
async function safeFetchJson<T = any>(url: string, options?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(url, options);
    if (!res.ok) {
      return null;
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return null;
    }
    return await res.json();
  } catch {
    return null;
  }
}

function safeFormatTime(d: Date | number = new Date()): string {
  try {
    return new Date(d).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    try {
      return new Date(d).toLocaleTimeString();
    } catch {
      return new Date(d).toISOString().slice(11, 19);
    }
  }
}

/**
 * Fetch Account Balances from XT Futures API
 */
export async function fetchXtBalance(): Promise<ExchangeAccountBalance> {
  try {
    const data = await safeFetchJson<any>('/api/xt/balance');

    if (data?.result && Array.isArray(data.result) && data.result.length > 0) {
      const usdt = data.result.find((c: any) => c.coin?.toLowerCase() === 'usdt') || data.result[0];
      const wallet = parseFloat(usdt.walletBalance || '0');
      const available = parseFloat(usdt.availableBalance || '0');
      const frozen = parseFloat(usdt.openOrderMarginFrozen || '0');
      const isolated = parseFloat(usdt.isolatedMargin || '0');
      const crossed = parseFloat(usdt.crossedMargin || '0');

      return {
        exchange: 'xt',
        coin: 'USDT',
        walletBalance: wallet,
        availableBalance: available,
        frozenBalance: frozen + isolated + crossed,
        unrealizedPnl: 0,
        totalEquity: wallet,
        updatedAt: safeFormatTime(),
      };
    }
  } catch (err) {
    console.warn('Failed to fetch XT balance', err);
  }

  return {
    exchange: 'xt',
    coin: 'USDT',
    walletBalance: 35.0,
    availableBalance: 35.0,
    frozenBalance: 0,
    unrealizedPnl: 0,
    totalEquity: 35.0,
    updatedAt: safeFormatTime(),
  };
}

/**
 * Fetch Open Positions from XT Futures API
 */
export async function fetchXtPositions(symbol?: string): Promise<LivePosition[]> {
  try {
    const query = symbol ? `?symbol=${encodeURIComponent(toXtSymbol(symbol))}` : '';
    const data = await safeFetchJson<any>(`/api/xt/positions${query}`);

    if (data?.result && Array.isArray(data.result)) {
      return data.result.map((item: any) => {
        const entryPrice = parseFloat(item.entryPrice || item.openPrice || '0');
        const markPrice = parseFloat(item.markPrice || item.curPrice || entryPrice.toString());
        const contractQty =
          [item.contractQty, item.positionSize, item.holdAmount, item.availableCloseSize, item.amount]
            .map((v) => Number(v))
            .find((n) => Number.isFinite(n) && n > 0) || 0;
        const contractSize = parseFloat(item.contractSize || '1');
        const coinQty = item.coinQty !== undefined ? parseFloat(item.coinQty) : parseFloat((contractQty * contractSize).toFixed(8));
        const leverage = parseInt(item.leverage || '10', 10);
        const margin = parseFloat(item.isolatedMargin || item.margin || '0');
        const side = (item.positionSide || 'LONG').toUpperCase() as 'LONG' | 'SHORT';
        
        // Exact live floating PnL and ROI from XT exchange API
        const pnl = parseFloat(item.floatingPL !== undefined ? item.floatingPL : (item.unrealizedPnl || item.floatingProfit || '0'));
        const pnlPct = item.pnlPercent !== undefined ? parseFloat(item.pnlPercent) : (item.roi !== undefined ? parseFloat(item.roi) : (margin > 0 ? (pnl / margin) * 100 : 0));

        const takeProfitPrice = item.triggerProfitPrice ? parseFloat(item.triggerProfitPrice) : undefined;
        const stopLossPrice = item.triggerStopPrice ? parseFloat(item.triggerStopPrice) : undefined;

        return {
          symbol: item.symbol || 'btc_usdt',
          timeframe: item.timeframe || undefined,
          strategyName: item.strategyName || undefined,
          exchange: 'xt',
          side,
          positionSide: side,
          entryPrice,
          markPrice,
          amount: contractQty, // contract quantity
          contractQty,
          contractSize,
          coinQty,
          notionalUsdt: item.notionalUsdt || parseFloat((coinQty * markPrice).toFixed(2)),
          leverage,
          margin,
          unrealizedPnl: pnl,
          pnlPercent: parseFloat(pnlPct.toFixed(2)),
          liquidationPrice: parseFloat(item.liquidationPrice || '0'),
          takeProfitPrice,
          stopLossPrice,
          initialStopLossPrice: typeof item.initialStopLossPrice === 'number' && item.initialStopLossPrice > 0 ? item.initialStopLossPrice : undefined,
          effectiveRR: typeof item.effectiveRR === 'number' && item.effectiveRR > 0 ? item.effectiveRR : undefined,
          isBreakevenLocked: typeof item.isBreakevenLocked === 'boolean' ? item.isBreakevenLocked : undefined,
          breakevenLockR: typeof item.breakevenLockR === 'number' ? item.breakevenLockR : undefined,
          isMlStrategy: typeof item.isMlStrategy === 'boolean' ? item.isMlStrategy : undefined,
          mlTargetRR: typeof item.mlTargetRR === 'number' && item.mlTargetRR > 0 ? item.mlTargetRR : undefined,
          openTimeMs: typeof item.openTimeMs === 'number' && item.openTimeMs > 0 ? item.openTimeMs : undefined,
          candlesElapsed: typeof item.candlesElapsed === 'number' ? item.candlesElapsed : undefined,
          maxTimeStopCandles: typeof item.maxTimeStopCandles === 'number' && item.maxTimeStopCandles > 0 ? item.maxTimeStopCandles : undefined,
          candlesRemaining: typeof item.candlesRemaining === 'number' ? item.candlesRemaining : undefined,
          timeStopEnabled: typeof item.timeStopEnabled === 'boolean' ? item.timeStopEnabled : undefined,
          profitId: item.profitId || undefined,
          updatedAt: new Date().toLocaleTimeString('fa-IR'),
        };
      });
    }
  } catch (err) {
    console.warn('Failed to fetch XT positions', err);
  }

  return [];
}

/**
 * Close Position on XT Futures via server endpoint
 */
export async function closeXtPosition(params: {
  symbol: string;
  positionSide?: 'LONG' | 'SHORT';
  contractQty?: number;
  profitId?: string;
}): Promise<{ success: boolean; error?: string; message?: string }> {
  try {
    const data = await safeFetchJson<any>('/api/xt/position/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!data) {
      return { success: false, error: 'پاسخی از سرور دریافت نشد (خطای موقت سرور یا ارتباط)' };
    }
    if (data?.returnCode === 0 || data?.success) {
      return { success: true, message: data?.message || 'پوزیشن با موفقیت بسته شد' };
    }
    return { success: false, error: data?.error || data?.msgInfo || 'خطا در بستن پوزیشن در صرافی XT' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه در اتصال به صرافی' };
  }
}

/**
 * Close All Open Positions on XT Futures via native exchange endpoint (/future/user/v1/position/close-all)
 */
export async function closeAllXtPositions(): Promise<{ success: boolean; error?: string; message?: string }> {
  try {
    const data = await safeFetchJson<any>('/api/xt/position/close-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!data) {
      return { success: false, error: 'پاسخی از سرور دریافت نشد' };
    }
    if (data?.returnCode === 0 || data?.success) {
      return { success: true, message: data?.message || 'تمام پوزیشن‌ها با موفقیت در صرافی بسته شدند' };
    }
    return { success: false, error: data?.error || data?.msgInfo || 'خطا در بستن تمام پوزیشن‌ها' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه در اتصال به صرافی' };
  }
}

/**
 * Fetch Order History from XT Futures API
 */
export async function fetchXtOrderHistory(symbol?: string, limit: number = 30): Promise<LiveTradeOrder[]> {
  try {
    let query = `?limit=${limit}`;
    if (symbol) query += `&symbol=${encodeURIComponent(toXtSymbol(symbol))}`;
    const data = await safeFetchJson<any>(`/api/xt/orders/history${query}`);

    const items = data?.result?.items || data?.result || [];
    if (Array.isArray(items)) {
      return items.map((item: any) => {
        const side = (item.orderSide || 'BUY').toUpperCase() as 'BUY' | 'SELL';
        const posSide = (item.positionSide || (side === 'BUY' ? 'LONG' : 'SHORT')).toUpperCase() as 'LONG' | 'SHORT';
        return {
          id: String(item.orderId || item.id || Date.now()),
          orderId: String(item.orderId || ''),
          clientOrderId: item.clientOrderId || undefined,
          exchange: 'xt',
          symbol: item.symbol || 'btc_usdt',
          side,
          positionSide: posSide,
          orderType: (item.orderType || 'MARKET').toUpperCase() as 'MARKET' | 'LIMIT',
          price: parseFloat(item.avgPrice && parseFloat(item.avgPrice) > 0 ? item.avgPrice : (item.price || '0')),
          amount: parseFloat(item.origQty || item.executedQty || '0'),
          status: (item.state === 'FILLED' ? 'FILLED' : item.state === 'CANCELED' ? 'CANCELED' : 'NEW'),
          strategyName: 'ZigZag Strategy',
          timeframe: item.timeframe || undefined,
          takeProfitPrice: item.triggerProfitPrice ? parseFloat(item.triggerProfitPrice) : undefined,
          stopLossPrice: item.triggerStopPrice ? parseFloat(item.triggerStopPrice) : undefined,
          realizedPnl: item.closeProfit ? parseFloat(item.closeProfit) : undefined,
          timestamp: safeFormatTime(item.createdTime || Date.now()),
        };
      });
    }
  } catch (err) {
    console.warn('Failed to fetch XT order history', err);
  }

  return [];
}

/**
 * Fetch Closed Position History with exact realized PnL & fees from XT Futures API
 */
export async function fetchXtPositionHistory(symbol?: string, limit: number = 2000): Promise<LiveTradeOrder[]> {
  try {
    let query = `?limit=${limit}`;
    if (symbol) query += `&symbol=${encodeURIComponent(toXtSymbol(symbol))}`;
    const data = await safeFetchJson<any>(`/api/xt/positions/history${query}`);
    if (data?.result && Array.isArray(data.result)) {
      return data.result;
    }
  } catch (err) {
    console.warn('Failed to fetch XT position history', err);
  }
  return [];
}

export interface LiveRrCurvePoint {
  rr: number;
  wins: number;
  losses: number;
  openCount: number;
  winRate: number;
  grossProfit: number;
  totalFees: number;
  netPnl: number;
  profitFactor: number;
  maxDrawdown: number;
  improvementVsActual: number;
}

export interface LiveRrTradeDetail {
  id: string;
  symbol: string;
  timeframe: string;
  positionSide: 'LONG' | 'SHORT';
  entryTimeMs: number;
  exitTimeMs: number;
  timeEn: string;
  entryPrice: number;
  stopLossPrice: number;
  actualTakeProfit?: number;
  actualExitPrice: number;
  actualRealizedR: number;
  actualNetPnl: number;
  actualFee: number;
  maxFavorableR: number;
  hitSl: boolean;
  slHitTimeMs: number | null;
  unfinishedAtNow: boolean;
  oneRUsd: number;
  candleResolutionUsed: string;
  candlesScanned: number;
  simAtOptimal: {
    status: 'WIN' | 'LOSS' | 'OPEN';
    exitPrice: number;
    grossPnl: number;
    fee: number;
    netPnl: number;
  } | null;
}

export interface LiveRrOptimizationResult {
  success: boolean;
  message?: string;
  error?: string;
  actualStats?: {
    totalTrades: number;
    testedTrades: number;
    skippedTrades: number;
    skippedDetails?: { id: string; symbol: string; reason: string }[];
    wins: number;
    losses: number;
    winRate: number;
    grossProfit: number;
    totalFees: number;
    fundFees: number;
    netPnl: number;
    profitFactor: number;
  };
  optimal?: LiveRrCurvePoint | null;
  rrCurve?: LiveRrCurvePoint[];
  tradeDetails?: LiveRrTradeDetail[];
}

/**
 * Analyze XT live closed trade history candle-by-candle (entry -> SL or R:R=3.0)
 * to find the optimal Risk:Reward ratio between 1.0 and 3.0.
 */
export async function optimizeXtLiveRiskReward(params?: {
  limit?: number;
  step?: 0.1 | 0.25;
}): Promise<LiveRrOptimizationResult> {
  try {
    const res = await fetch('/api/xt/positions/optimize-rr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        limit: params?.limit ?? 0,
        step: params?.step ?? 0.1,
      }),
      signal: AbortSignal.timeout(180000),
    });
    const data = await res.json();
    return data;
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'خطا در برقراری ارتباط با سرور برای بهینه‌سازی R:R',
    };
  }
}

/**
 * Create Live Order on XT Futures
 */
export async function createXtOrder(params: XtOrderParams): Promise<{ success: boolean; orderId?: string; error?: string }> {
  try {
    const data = await safeFetchJson<any>('/api/xt/order/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });

    if (!data) {
      return { success: false, error: 'خطای ارتباط با سرور یا قطعی موقت دروازه API' };
    }

    if (data?.returnCode === 0) {
      return { success: true, orderId: data?.result?.orderId || String(data?.result) };
    }

    return {
      success: false,
      error: data?.msgInfo || data?.error || 'خطا در ثبت سفارش صرافی XT',
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه در اتصال به XT' };
  }
}

/**
 * Cancel Order on XT Futures
 */
export async function cancelXtOrder(orderId: string): Promise<boolean> {
  try {
    const data = await safeFetchJson<any>('/api/xt/order/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId }),
    });
    return data?.returnCode === 0;
  } catch {
    return false;
  }
}

/**
 * Fetch XT Market Pairs (all >760 active pairs)
 */
export async function fetchXtPairs(): Promise<CryptoPair[]> {
  try {
    const data = await safeFetchJson<any>('/api/market/pairs?exchange=xt');
    if (data?.success && Array.isArray(data.pairs) && data.pairs.length > 0) {
      return data.pairs;
    }
  } catch (err) {
    console.warn('Failed to fetch XT pairs via server, using fallback', err);
  }

  return [
    { symbol: 'btc_usdt', baseAsset: 'BTC', quoteAsset: 'USDT', name: 'BTC/USDT', category: 'Futures', volume24h: 1200000000 },
    { symbol: 'eth_usdt', baseAsset: 'ETH', quoteAsset: 'USDT', name: 'ETH/USDT', category: 'Futures', volume24h: 800000000 },
    { symbol: 'sol_usdt', baseAsset: 'SOL', quoteAsset: 'USDT', name: 'SOL/USDT', category: 'Futures', volume24h: 400000000 },
    { symbol: 'xrp_usdt', baseAsset: 'XRP', quoteAsset: 'USDT', name: 'XRP/USDT', category: 'Futures', volume24h: 300000000 },
    { symbol: 'doge_usdt', baseAsset: 'DOGE', quoteAsset: 'USDT', name: 'DOGE/USDT', category: 'Futures', volume24h: 200000000 },
  ];
}

/**
 * Fetch Klines for XT Futures Symbol
 */
export async function fetchXtKlines(
  symbol: string,
  timeframe: Timeframe = '5m',
  limit: number = 1000
): Promise<CandleData[]> {
  const xtSymbol = toXtSymbol(symbol);
  try {
    const data = await safeFetchJson<any>(`/api/market/klines?exchange=xt&symbol=${encodeURIComponent(xtSymbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`);
    if (data?.success && Array.isArray(data.candles) && data.candles.length > 0) {
      return data.candles;
    }
  } catch (err) {
    console.warn('Failed to fetch XT klines via server', err);
  }

  // Server candle alias fallback if needed
  try {
    const data = await safeFetchJson<any>(`/api/market/candles?exchange=xt&symbol=${encodeURIComponent(xtSymbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`);
    if (data?.candles && Array.isArray(data.candles)) {
      return data.candles;
    }
  } catch {}

  return [];
}


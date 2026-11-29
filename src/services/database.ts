import { isXtExcludedSymbol } from '../types/crypto';

export interface AllowedPairsRecord {
  id: string;
  userId: string;
  exchange: 'xt' | 'binance';
  listName: string;
  symbols: string[];
  count: number;
  createdAt: string;
  updatedAt: string;
}

const MAX_SAVED_LISTS_PER_EXCHANGE = 10;

export async function saveAllowedPairs(
  userId: string,
  symbols: string[],
  exchange: 'xt' | 'binance' = 'xt',
  listName: string = 'پیش‌فرض'
): Promise<{ success: boolean; message: string; record?: AllowedPairsRecord }> {
  const safeUserId = userId || 'amir';
  const cleanName = (listName || 'پیش‌فرض').trim();
  const slug = cleanName.toLowerCase().replace(/[^a-zA-Z0-9_\u0600-\u06FF]/g, '_');
  const docId = `${safeUserId}_${exchange}_${slug}`;

  const cleanSymbols = exchange === 'xt' ? symbols.filter((s) => !isXtExcludedSymbol(s)) : symbols;
  const now = new Date().toISOString();
  const record: AllowedPairsRecord = {
    id: docId,
    userId: safeUserId,
    exchange,
    listName: cleanName,
    symbols: cleanSymbols,
    count: cleanSymbols.length,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const res = await fetch('/api/allowed-pairs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });
    const data = await res.json();
    if (data && data.success) {
      try {
        localStorage.setItem(`allowed_pairs_lists_${safeUserId}_${exchange}`, JSON.stringify([record]));
        localStorage.setItem(`backtest_selected_allowed_symbols_${exchange}`, JSON.stringify(cleanSymbols));
        localStorage.setItem('backtest_selected_allowed_symbols', JSON.stringify(cleanSymbols));
      } catch {}
      return {
        success: true,
        message: `لیست «${cleanName}» با موفقیت در PostgreSQL ذخیره شد.`,
        record,
      };
    }
  } catch (err) {
    console.warn('saveAllowedPairs PostgreSQL error:', err);
  }

  try {
    const localKey = `allowed_pairs_lists_${safeUserId}_${exchange}`;
    localStorage.setItem(localKey, JSON.stringify([record]));
    localStorage.setItem(`backtest_selected_allowed_symbols_${exchange}`, JSON.stringify(cleanSymbols));
    localStorage.setItem('backtest_selected_allowed_symbols', JSON.stringify(cleanSymbols));
  } catch {}

  return {
    success: true,
    message: `لیست «${cleanName}» ذخیره شد.`,
    record,
  };
}

export async function loadAllAllowedPairsLists(
  userId: string,
  exchange: 'xt' | 'binance' = 'xt'
): Promise<AllowedPairsRecord[]> {
  const safeUserId = userId || 'amir';
  try {
    const res = await fetch(
      `/api/allowed-pairs?userId=${encodeURIComponent(safeUserId)}&exchange=${encodeURIComponent(exchange)}&_t=${Date.now()}`,
      { cache: 'no-store' }
    );
    const data = await res.json();
    if (data && data.success && Array.isArray(data.lists) && data.lists.length > 0) {
      return data.lists.map((l: any) => {
        const clean = exchange === 'xt' ? (l.symbols || []).filter((s: string) => !isXtExcludedSymbol(s)) : (l.symbols || []);
        return {
          ...l,
          symbols: clean,
          count: clean.length,
        };
      });
    }
    if (data && data.success && data.dbConnected !== false) {
      return [];
    }
  } catch (err) {
    console.warn('loadAllAllowedPairsLists PostgreSQL error, trying localStorage:', err);
  }

  try {
    const localKey = `allowed_pairs_lists_${safeUserId}_${exchange}`;
    const cached = localStorage.getItem(localKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.slice(0, MAX_SAVED_LISTS_PER_EXCHANGE).map((l: any) => {
          const clean = exchange === 'xt' ? (l.symbols || []).filter((s: string) => !isXtExcludedSymbol(s)) : (l.symbols || []);
          return {
            ...l,
            symbols: clean,
            count: clean.length,
          };
        });
      }
    }
  } catch {}

  return [];
}

export async function deleteAllowedPairs(
  userId: string,
  docId: string,
  exchange: 'xt' | 'binance' = 'xt'
): Promise<boolean> {
  const safeUserId = userId || 'amir';
  try {
    await fetch(`/api/allowed-pairs/${encodeURIComponent(docId)}`, { method: 'DELETE' });
  } catch (err) {
    console.warn('deleteAllowedPairs PostgreSQL error:', err);
  }

  try {
    const localKey = `allowed_pairs_lists_${safeUserId}_${exchange}`;
    const cached = localStorage.getItem(localKey);
    if (cached) {
      const parsed: AllowedPairsRecord[] = JSON.parse(cached);
      const filtered = parsed.filter((item) => item.id !== docId);
      localStorage.setItem(localKey, JSON.stringify(filtered));
    }
  } catch {}

  return true;
}

export async function loadAllowedPairs(
  userId: string,
  exchangeOrListName?: string,
  maybeListName?: string
): Promise<string[] | null> {
  const safeUserId = userId || 'default_user';
  const exchange: 'xt' | 'binance' = exchangeOrListName === 'binance' || exchangeOrListName === 'xt' ? exchangeOrListName : 'xt';
  const listName = maybeListName || (exchangeOrListName && exchangeOrListName !== 'binance' && exchangeOrListName !== 'xt' ? exchangeOrListName : 'پیش‌فرض');

  try {
    const lists = await loadAllAllowedPairsLists(safeUserId, exchange);
    if (lists.length > 0) {
      const match = lists.find((l) => l.listName === listName) || lists[0];
      if (match && Array.isArray(match.symbols) && match.symbols.length > 0) {
        const clean = exchange === 'xt' ? match.symbols.filter((s) => !isXtExcludedSymbol(s)) : match.symbols;
        return clean;
      }
    }
  } catch {}

  try {
    const localList = localStorage.getItem(`backtest_selected_allowed_symbols_${exchange}`) || localStorage.getItem('backtest_selected_allowed_symbols');
    if (localList) {
      const parsed = JSON.parse(localList);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const clean = exchange === 'xt' ? parsed.filter((s: string) => !isXtExcludedSymbol(s)) : parsed;
        return clean;
      }
    }
  } catch {}

  return null;
}

export interface TestParameterConfigRecord {
  id: string;
  name: string;
  userId?: string;
  timeframe?: string;
  capital?: number;
  riskMode?: 'percent' | 'fixed';
  riskAmountFixed?: number;
  riskPercent?: number;
  selectedStrategyId?: string;
  entryCommissionPercent?: number;
  exitCommissionPercent?: number;
  maxCandlesToEnter?: number;
  candleHistoryLimit?: number;
  optAtrPeriod?: number;
  optMinCandles?: number;
  optMinCandlesLong?: number;
  optMinCandlesBlue?: number;
  optAtrMultiplier?: number;
  optLongLegAtrMult?: number;
  optBlueLegAtrMult?: number;
  optMaxBlueLegPercent?: number;
  optMaxBreakoutAtr?: number;
  optMaxRiskReward?: number;
  optTimeStopEnabled?: boolean;
  optTimeStopCandles?: number;
  optMaxPositionToRiskRatio?: number;
  optMinAtrPercent?: number;
  optS2RsiThreshold?: number;
  optMinEntryPivotAtr?: number;
  createdAt: string;
  updatedAt: string;
}

export async function saveTestConfig(userId: string, record: TestParameterConfigRecord): Promise<boolean> {
  const safeUserId = userId || 'amir';
  try {
    const res = await fetch('/api/test-configs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...record, userId: safeUserId }),
    });
    const data = await res.json();
    if (data && data.success) {
      return true;
    }
  } catch (err) {
    console.warn('saveTestConfig PostgreSQL error, falling back to local storage:', err);
  }

  try {
    const saved = JSON.parse(localStorage.getItem(`test_configs_${safeUserId}`) || '[]');
    const filtered = saved.filter((r: any) => r.id !== record.id);
    filtered.push(record);
    localStorage.setItem(`test_configs_${safeUserId}`, JSON.stringify(filtered));
    return true;
  } catch {
    return false;
  }
}

export async function loadTestConfigs(userId: string): Promise<TestParameterConfigRecord[]> {
  const safeUserId = userId || 'amir';
  try {
    const res = await fetch(
      `/api/test-configs?userId=${encodeURIComponent(safeUserId)}&_t=${Date.now()}`,
      { cache: 'no-store' }
    );
    const data = await res.json();
    if (data && data.success && Array.isArray(data.configs)) {
      if (data.configs.length > 0 || data.dbConnected !== false) {
        return data.configs;
      }
    }
  } catch (err) {
    console.warn('loadTestConfigs PostgreSQL error, trying localStorage:', err);
  }

  try {
    return JSON.parse(localStorage.getItem(`test_configs_${safeUserId}`) || '[]');
  } catch {
    return [];
  }
}

export async function deleteTestConfig(userIdOrId: string, maybeId?: string): Promise<boolean> {
  const id = maybeId || userIdOrId;
  try {
    const res = await fetch(`/api/test-configs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (data && data.success) return true;
  } catch (e) {
    console.warn('deleteTestConfig PostgreSQL error:', e);
  }
  return true;
}

export interface CandleDatasetProgress {
  currentChunk: number;
  totalChunks: number;
  percent: number;
  statusText: string;
}

export interface MarketCandleDatasetMetadata {
  id: string;
  name: string;
  userId: string;
  timeframe: string;
  symbolCount: number;
  totalCandles: number;
  symbolsList?: string[];
  chunkCount?: number;
  dataSizeBytes?: number;
  dataSizeFormatted?: string;
  isTemporary?: boolean;
  startTime?: number | string;
  endTime?: number | string;
  exchange?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface DatasetSizeStats {
  bytes: number;
  formatted: string;
  totalCandles: number;
}

export function calculateDatasetSizeInBytes(dataset: any): DatasetSizeStats {
  if (!dataset) return { bytes: 0, formatted: '0 MB', totalCandles: 0 };
  const entries = Array.isArray(dataset) ? dataset : [dataset];
  const totalCandles = entries.reduce((acc: number, curr: any) => acc + (curr?.candles?.length || curr?.totalCandles || 0), 0);
  const bytes = totalCandles * 65;
  const formatted = `${((bytes) / (1024 * 1024)).toFixed(2)} MB`;
  return { bytes, formatted, totalCandles };
}

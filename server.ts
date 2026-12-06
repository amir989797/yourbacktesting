import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import https from 'https';
import fs from 'fs';
import { WebSocket, WebSocketServer } from 'ws';
import {
  evaluateSymbolForLiveSignal,
  calculateXtContractQuantity,
  calculateXtRiskBudgetedOrder,
  CandidateSignal,
  calculateATR,
  calculateAtrZigZag,
  analyzeZigZagLegs,
  runStrategy1Backtest,
  runStrategy2Backtest,
  runStrategy3Backtest,
  runStrategy4MlBacktest,
} from './src/server/engine';
import {
  extractCausalZigZagEvents,
  simulateCausalOutcome,
  trainZigZagMlModel,
  getActiveMlModel,
  setActiveMlModel,
  resolveSmartLiquidityTarget,
  type AceLiquidityLabel,
  type MlTrainingSample,
  type ZigZagMlModel,
  type ZigZagMlParams,
} from './src/utils/zigzagMlEngine';
import {
  PRETRAINED_XT_5M_ML_MODEL,
  PRETRAINED_ML_MODELS,
} from './src/utils/pretrainedZigZagMlModel';
import {
  initDatabase,
  ensureDatabaseInitialized,
  testDatabaseConnection,
  withDbRetry,
  hashPassword,
  verifyPasswordHash,
  pool,
  db,
  recordLiveTradeInDb,
  getActiveLiveTradesFromDb,
  markLiveTradesClosedInDb,
  getAllLiveTradesFromDb,
} from './src/db/index';
import { isXtExcludedSymbol } from './src/types/crypto.ts';
import { quantizeXtPrice } from './src/utils/exchangePrecision';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const portArgIdx = process.argv.indexOf('--port');
const portArg = portArgIdx !== -1 ? parseInt(process.argv[portArgIdx + 1], 10) : NaN;
const PORT = !isNaN(portArg) ? portArg : (parseInt(process.env.PORT || '', 10) || 3000);

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Types
interface CandleData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume?: number;
  trades?: number;
  isClosed?: boolean;
}

interface CryptoPair {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  name?: string;
  category?: string;
  volume24h?: number;
  isOpenApi?: boolean;
  tradeSwitch?: boolean;
  openSwitch?: boolean;
  isApiSupported?: boolean;
}

interface ServerCandleEntry {
  pair: CryptoPair;
  candles: CandleData[];
  timeframe: string;
}

// Server-Side In-Memory Live Candle Buffer (persisted on server across tests)
const SERVER_CANDLE_BUFFER = new Map<string, ServerCandleEntry>();
let serverBufferMetadata = {
  timeframe: '5m',
  universe: 'all_market',
  isFutures: true,
  updatedAt: new Date().toISOString(),
  totalSymbols: 0,
  totalCandles: 0,
  dataSizeBytes: 0,
  dataSizeFormatted: '0 B',
  isDownloading: false,
  rateLimitPacingActive: false,
  statusMessage: '',
  downloadProgress: {
    current: 0,
    total: 0,
    percent: 0,
    currentSymbol: '',
  },
};

const BINANCE_FUTURES_URLS = [
  'https://fapi.binance.com',
];

const BINANCE_SPOT_URLS = [
  'https://api.binance.com',
  'https://data-api.binance.vision',
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
];

// Helper delay
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Global Rate-Limit Coordinator & Banned Hosts Cache
let globalBackoffUntil = 0;
let lastBackoffReason = '';
const bannedHosts = new Map<string, number>();

/**
 * Paced fetch with automatic rate-limit backoff (HTTP 429 & 418), retry, and endpoint rotation
 * Strictly caps backoff to max 8s (NEVER pauses for an hour even if 418 returns retry-after=3600)
 */
async function fetchWithRateLimit(
  urls: string[],
  pathQuery: string,
  timeoutMs: number = 8000,
  interRequestDelayMs: number = 35
): Promise<any> {
  // 1. Check if global backoff is currently active
  if (Date.now() < globalBackoffUntil) {
    const remainingWait = Math.min(globalBackoffUntil - Date.now(), 8000);
    serverBufferMetadata.rateLimitPacingActive = true;
    serverBufferMetadata.statusMessage = `محدودیت API بایننس؛ اعمال فاصله زمانی ${Math.ceil(remainingWait / 1000)} ثانیه...`;
    await sleep(remainingWait);
    serverBufferMetadata.rateLimitPacingActive = false;
  }

  // 2. Inter-request pacing to avoid bursts
  if (interRequestDelayMs > 0) {
    await sleep(interRequestDelayMs);
  }

  let lastError: any = null;
  const MAX_RETRIES = 3;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    for (const baseUrl of urls) {
      // Skip known banned host without making futile requests
      if ((bannedHosts.get(baseUrl) || 0) > Date.now()) {
        continue;
      }

      const fullUrl = `${baseUrl}${pathQuery}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(fullUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'application/json',
          },
        });
        clearTimeout(timeoutId);

        // HTTP 418: Host IP is banned by CloudFront/Binance
        // Do NOT sleep for 3600s! Mark host as temporarily banned and immediately switch to another mirror!
        if (response.status === 418) {
          bannedHosts.set(baseUrl, Date.now() + 15 * 60 * 1000);
          console.warn(`[Binance 418 Ban] Host ${baseUrl} IP banned. Skipping and switching to alternative mirrors immediately.`);
          continue;
        }

        // HTTP 429: Rate limit warning - back off briefly (max 8 seconds, NEVER 1 hour)
        if (response.status === 429) {
          const retryAfterHeader = response.headers.get('retry-after');
          const waitSeconds = retryAfterHeader ? Math.min(parseInt(retryAfterHeader, 10) || 4, 8) : 4;
          const backoffDuration = Math.min(Math.max(waitSeconds * 1000, 3000), 8000);
          globalBackoffUntil = Date.now() + backoffDuration;
          lastBackoffReason = `Rate limit 429 from ${baseUrl}`;
          serverBufferMetadata.rateLimitPacingActive = true;
          serverBufferMetadata.statusMessage = `محدودیت نرخ بایننس (429)؛ مکث کوتاه ${waitSeconds} ثانیه‌ای...`;
          console.warn(`[Binance Rate Limit] Status 429 from ${baseUrl}. Brief pause of ${backoffDuration}ms`);
          await sleep(backoffDuration);
          serverBufferMetadata.rateLimitPacingActive = false;
          continue;
        }

        if (response.status === 400) {
          const err: any = new Error(`INVALID_SYMBOL: HTTP 400 from ${baseUrl}`);
          err.isInvalidSymbol = true;
          throw err;
        }

        if (response.ok) {
          return await response.json();
        }

        lastError = new Error(`HTTP ${response.status} from ${baseUrl}`);
      } catch (err: any) {
        clearTimeout(timeoutId);
        if (err?.isInvalidSymbol) {
          throw err;
        }
        lastError = err;
      }
    }

    // Brief exponential backoff between retry rounds (max 1.5s)
    await sleep(Math.min(300 * (attempt + 1), 1500));
  }

  throw lastError || new Error('All mirrors failed');
}

/**
 * Server-Side: Fetch Active Market Pairs with Market Cap / 24h Volume > $1M
 * Combines Futures + Spot to reliably provide >700 active coins without artificial caps!
 */
async function fetchServerPairs(
  universe: 'all_market' | 'futures' | 'spot' = 'all_market',
  maxCount: number = 1500,
  minVolumeUsd: number = 1000000
): Promise<CryptoPair[]> {
  const pairsMap = new Map<string, { symbol: string; baseAsset: string; quoteAsset: string; vol: number }>();

  // 1. Fetch Binance USDT-M Futures pairs
  if (universe === 'all_market' || universe === 'futures') {
    try {
      const futuresData = await fetchWithRateLimit(BINANCE_FUTURES_URLS, '/fapi/v1/ticker/24hr', 5000, 10);
      if (Array.isArray(futuresData)) {
        for (const item of futuresData) {
          const symbol = String(item.symbol || '');
          const quoteVol = parseFloat(item.quoteVolume || '0');
          // Filter USDT pairs without quarterly contracts ('_')
          // All listed pairs on Binance have market cap > $1M.
          // quoteVolume >= 100,000 confirms active turnover and market presence.
          if (symbol.endsWith('USDT') && !symbol.includes('_') && (quoteVol >= 100000 || quoteVol >= minVolumeUsd)) {
            const base = symbol.replace('USDT', '');
            pairsMap.set(symbol, {
              symbol,
              baseAsset: base,
              quoteAsset: 'USDT',
              vol: quoteVol,
            });
          }
        }
      }
    } catch (e: any) {
      console.warn('Binance futures ticker unavailable or 418 rate-limited; falling back to XT Futures pairs:', e?.message || e);
      try {
        const xtPairs = await fetchXtServerPairs();
        for (const xp of xtPairs) {
          const stdSym = xp.symbol.replace('_', '').toUpperCase();
          if (!pairsMap.has(stdSym)) {
            pairsMap.set(stdSym, {
              symbol: stdSym,
              baseAsset: xp.baseAsset,
              quoteAsset: xp.quoteAsset,
              vol: xp.volume24h || 1000000,
            });
          }
        }
      } catch {}
    }
  }

  // 2. Fetch Binance Spot pairs
  if (universe === 'all_market' || universe === 'spot') {
    try {
      const spotData = await fetchWithRateLimit(BINANCE_SPOT_URLS, '/api/v3/ticker/24hr', 8000, 10);
      if (Array.isArray(spotData)) {
        for (const item of spotData) {
          const symbol = String(item.symbol || '');
          const quoteVol = parseFloat(item.quoteVolume || '0');
          if (
            symbol.endsWith('USDT') &&
            !symbol.includes('UP') &&
            !symbol.includes('DOWN') &&
            !symbol.includes('BEAR') &&
            !symbol.includes('BULL') &&
            (quoteVol >= 100000 || quoteVol >= minVolumeUsd)
          ) {
            const base = symbol.replace('USDT', '');
            const existing = pairsMap.get(symbol);
            if (!existing || quoteVol > existing.vol) {
              pairsMap.set(symbol, {
                symbol,
                baseAsset: base,
                quoteAsset: 'USDT',
                vol: quoteVol,
              });
            }
          }
        }
      }
    } catch (e) {
      console.warn('Failed to fetch spot tickers:', e);
    }
  }

  // Sort descending by 24h trading volume
  const sortedPairs = Array.from(pairsMap.values())
    .sort((a, b) => b.vol - a.vol)
    .slice(0, maxCount)
    .map((p) => ({
      symbol: p.symbol,
      baseAsset: p.baseAsset,
      quoteAsset: p.quoteAsset,
      name: `${p.baseAsset}/${p.quoteAsset}`,
      category: 'Futures',
      volume24h: p.vol,
    }));

  return sortedPairs;
}

// Fast In-Memory Server Kline Cache (bounded max 400 entries, TTL-pruned)
const SERVER_KLINE_CACHE = new Map<string, { candles: CandleData[]; timestamp: number }>();
function setBoundedKlineCache(key: string, candles: CandleData[]) {
  const now = Date.now();
  if (SERVER_KLINE_CACHE.size >= 400) {
    for (const [k, v] of SERVER_KLINE_CACHE.entries()) {
      if (now - v.timestamp > 30 * 60 * 1000) SERVER_KLINE_CACHE.delete(k);
    }
    while (SERVER_KLINE_CACHE.size >= 400) {
      const oldestKey = SERVER_KLINE_CACHE.keys().next().value;
      if (!oldestKey) break;
      SERVER_KLINE_CACHE.delete(oldestKey);
    }
  }
  SERVER_KLINE_CACHE.set(key, { candles, timestamp: now });
}

function timeframeToMs(tf: string): number {
  const num = parseInt(tf, 10) || 1;
  if (tf.endsWith('m')) return num * 60 * 1000;
  if (tf.endsWith('h')) return num * 3600 * 1000;
  if (tf.endsWith('d')) return num * 86400 * 1000;
  if (tf.endsWith('w')) return num * 7 * 86400 * 1000;
  return 300000; // default 5m
}

/**
 * Server-Side: Ultra-fast Candlestick Fetcher with parallel pagination & memory cache
 * Retrieves up to 5,000 5-minute candles in a single parallel batch (~1.2s instead of 5s)
 */
// Global Rate-Limit Weight Tracker for Binance
let binanceUsedWeight1m = 0;
let lastWeightTime = Date.now();

/**
 * Server-Side: Ultra-fast Candlestick Fetcher with parallel pagination & memory cache
 * Retrieves up to 5,000 5-minute candles in a single parallel batch (~0.8s - 1.2s)
 * - Directly targets fapi.binance.com for futures (no dead mirror delays)
 * - Uses 1500 candles per chunk for futures (only 4 requests instead of 5)
 * - Tracks x-mbx-used-weight-1m to prevent 429/418 bans proactively
 * - 30-minute server memory cache
 */
function createCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSig;
  if (typeof (AbortSignal as any).any === 'function') {
    return (AbortSignal as any).any([timeoutSig, externalSignal]);
  }
  const ctrl = new AbortController();
  if (externalSignal.aborted) {
    ctrl.abort(externalSignal.reason);
    return ctrl.signal;
  }
  const onAbort = () => ctrl.abort();
  externalSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSig.addEventListener('abort', onAbort, { once: true });
  return ctrl.signal;
}

async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchServerKlines(
  symbol: string,
  timeframe: string,
  targetLimit: number = 5000,
  isFutures: boolean = true,
  startTime?: number,
  endTime?: number,
  signal?: AbortSignal
): Promise<CandleData[]> {
  if (signal?.aborted) return [];
  const cleanSymbol = symbol.trim().toUpperCase();
  const cacheKey = `${cleanSymbol}_${timeframe}_${targetLimit}_${isFutures}_${startTime || 0}_${endTime || 0}`;
  const cacheTtlMs = (startTime || endTime)
    ? (30 * 60 * 1000)
    : Math.min(timeframeToMs(timeframe) * 0.4, 20000);
  const cached = SERVER_KLINE_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < cacheTtlMs && cached.candles.length >= Math.min(50, targetLimit)) {
    return cached.candles;
  }

  // Pre-emptive pacing if Binance 1-minute weight is near the 2400 limit
  if (binanceUsedWeight1m > 2150 && Date.now() - lastWeightTime < 60000) {
    await abortableSleep(150, signal);
    if (signal?.aborted) return [];
  }

  const symCandidates = cleanSymbol.startsWith('1000')
    ? [cleanSymbol, cleanSymbol.replace(/^1000/, '')]
    : [cleanSymbol, `1000${cleanSymbol}`];

  // Specific, working mirrors per market type (strictly avoid mixing spot vision with futures)
  const mirrors = isFutures
    ? ['https://fapi.binance.com']
    : ['https://api.binance.com', 'https://api1.binance.com', 'https://api2.binance.com', 'https://data-api.binance.vision'];

  const stepMs = timeframeToMs(timeframe);
  const now = Date.now();
  const maxPerChunk = isFutures ? 1500 : 1000;
  const baseEnd = endTime && endTime > 0 ? endTime : now;
  const baseStart = startTime && startTime > 0 ? startTime : 0;

  // Accurately determine total candles needed for the date range
  let totalCandlesTarget = targetLimit;
  if (baseStart > 0 && baseEnd > baseStart) {
    const rangeCandles = Math.ceil((baseEnd - baseStart) / stepMs);
    totalCandlesTarget = Math.max(targetLimit, rangeCandles);
  }
  // Sanity ceiling: up to 50,000 candles for long-span backtests
  totalCandlesTarget = Math.min(totalCandlesTarget, 50000);

  // Build sequential chunk specifications
  const chunks: { limit: number; endParam: string }[] = [];
  let remaining = totalCandlesTarget;
  let offsetCandles = 0;
  const maxChunksCount = Math.min(45, Math.ceil(totalCandlesTarget / maxPerChunk) + 1);

  while (remaining > 0 && chunks.length < maxChunksCount) {
    const chunkLimit = Math.min(remaining, maxPerChunk);
    const chunkEndTime = baseEnd - offsetCandles * stepMs;
    if (baseStart > 0 && chunkEndTime < baseStart) break;
    const endParam = `&endTime=${chunkEndTime}`;
    chunks.push({ limit: chunkLimit, endParam });
    remaining -= chunkLimit;
    offsetCandles += chunkLimit;
  }

  for (const sym of symCandidates) {
    for (const mirror of mirrors) {
      if ((bannedHosts.get(mirror) || 0) > Date.now()) {
        continue;
      }

      const isF = mirror.includes('fapi');
      const basePath = isF ? '/fapi/v1/klines' : '/api/v3/klines';

      try {
        const timeMap = new Map<number, CandleData>();

        for (let i = 0; i < chunks.length; i++) {
          if (signal?.aborted) return [];
          const chunk = chunks[i];
          const url = `${mirror}${basePath}?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(timeframe)}&limit=${chunk.limit}${chunk.endParam}`;

          try {
            const r = await fetch(url, {
              headers: { Accept: 'application/json' },
              signal: createCombinedSignal(6000, signal),
            });

            // Track rate-limit weight from Binance header
            const usedWeight = parseInt(r.headers.get('x-mbx-used-weight-1m') || '0', 10);
            if (usedWeight > 0) {
              binanceUsedWeight1m = usedWeight;
              lastWeightTime = Date.now();
            }

            if (r.status === 418) {
              bannedHosts.set(mirror, Date.now() + 30 * 1000);
              break;
            }
            if (r.status === 429) {
              const retryAfter = parseInt(r.headers.get('retry-after') || '2', 10);
              await abortableSleep(Math.min(retryAfter, 5) * 1000, signal);
              if (signal?.aborted) return [];
              i--; // Retry this chunk after backoff delay
              continue;
            }

            if (r.ok) {
              const klines = await r.json();
              if (Array.isArray(klines) && klines.length > 0) {
                for (const k of klines) {
                  const timeSec = Math.floor(Number(k[0]) / 1000);
                  timeMap.set(timeSec, {
                    time: timeSec,
                    open: parseFloat(String(k[1])),
                    high: parseFloat(String(k[2])),
                    low: parseFloat(String(k[3])),
                    close: parseFloat(String(k[4])),
                    volume: parseFloat(String(k[5])),
                  });
                }
                // If fewer candles returned than requested, we reached beginning of coin history
                if (klines.length < 50) break;
              } else {
                break;
              }
            } else {
              break;
            }
          } catch {
            if (signal?.aborted) return [];
            break;
          }

          // Sequential API delay pacing between chunks to bypass exchange rate limits safely
          if (chunks.length > 1 && i < chunks.length - 1) {
            const delayMs = binanceUsedWeight1m > 1800 ? 250 : 80;
            await abortableSleep(delayMs, signal);
            if (signal?.aborted) return [];
          }
        }

        if (signal?.aborted) return [];
        if (timeMap.size >= 50) {
          let sorted = Array.from(timeMap.values()).sort((a, b) => a.time - b.time);
          if (startTime && startTime > 0) {
            sorted = sorted.filter(c => c.time * 1000 >= startTime);
          }
          if (endTime && endTime > 0) {
            sorted = sorted.filter(c => c.time * 1000 <= endTime);
          }
          if (!startTime || startTime <= 0) {
            sorted = sorted.slice(-targetLimit);
          }
          setBoundedKlineCache(cacheKey, sorted);
          return sorted;
        }
      } catch {}
    }
  }

  if (signal?.aborted) return [];

  // Fallback: XT Futures public klines
  try {
    const xtCandles = await fetchXtServerKlines(symbol, timeframe, Math.min(targetLimit, 1000), startTime, endTime, signal);
    if (xtCandles && xtCandles.length >= 50) {
      setBoundedKlineCache(cacheKey, xtCandles);
      return xtCandles;
    }
  } catch {}

  return [];
}

// =========================================================================
// XT.COM FUTURES API INTEGRATION (HMAC-SHA256 SIGNED)
// =========================================================================
const DEFAULT_XT_API_KEY = process.env.XT_API_KEY || '207706e0-611d-4740-aeb4-584045797301';
const DEFAULT_XT_SECRET_KEY = process.env.XT_SECRET_KEY || '962ffda3ef9dded833b3b8bbb48d2a2e1ef391e8';
const XT_FAPI_HOST = 'fapi.xt.com';

function createXtSignatureHeaders(
  apiKey: string,
  secretKey: string,
  path: string,
  bodymod: 'application/json' | 'application/x-www-form-urlencoded',
  params?: any
) {
  const timestamp = Date.now().toString();
  let message = '';
  let signkey = '';

  const fixedHeader = `validate-appkey=${apiKey}&validate-timestamp=${timestamp}`;

  if (bodymod === 'application/x-www-form-urlencoded') {
    if (params && Object.keys(params).length > 0) {
      const sortedKeys = Object.keys(params).sort();
      message = sortedKeys.map((k) => `${k}=${params[k]}`).join('&');
      signkey = `${fixedHeader}#${path}#${message}`;
    } else {
      signkey = `${fixedHeader}#${path}`;
    }
  } else if (bodymod === 'application/json') {
    if (params && Object.keys(params).length > 0) {
      message = typeof params === 'string' ? params : JSON.stringify(params);
      signkey = `${fixedHeader}#${path}#${message}`;
    } else {
      signkey = `${fixedHeader}#${path}`;
    }
  }

  const sign = crypto.createHmac('sha256', secretKey).update(signkey).digest('hex');

  const headers: Record<string, string> = {
    'validate-appkey': apiKey,
    'validate-timestamp': timestamp,
    'validate-signature': sign,
    'validate-singature': sign, // XT typo compatibility
    'validate-recvwindow': '5000',
    'validate-algorithms': 'HmacSHA256',
  };

  if (bodymod === 'application/json') {
    headers['Content-Type'] = 'application/json';
  } else if (bodymod === 'application/x-www-form-urlencoded') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }

  return headers;
}

async function requestXtApi(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  bodymod: 'application/json' | 'application/x-www-form-urlencoded',
  params?: any,
  apiKey: string = DEFAULT_XT_API_KEY,
  secretKey: string = DEFAULT_XT_SECRET_KEY
): Promise<any> {
  const headers = createXtSignatureHeaders(apiKey, secretKey, path, bodymod, params);
  let url = `https://${XT_FAPI_HOST}${path}`;

  const fetchOptions: RequestInit = {
    method,
    headers,
  };

  if (method === 'GET' && params && Object.keys(params).length > 0) {
    const query = new URLSearchParams(params).toString();
    url += (url.includes('?') ? '&' : '?') + query;
  } else if (method === 'POST') {
    if (bodymod === 'application/json') {
      fetchOptions.body = JSON.stringify(params || {});
    } else if (bodymod === 'application/x-www-form-urlencoded') {
      fetchOptions.body = new URLSearchParams(params || {}).toString();
    }
  }

  const response = await fetch(url, fetchOptions);
  return await response.json();
}

function toXtSymbol(symbol: string): string {
  if (!symbol) return 'btc_usdt';
  let s = symbol.toLowerCase().replace('/', '');
  if (s.endsWith('usdt') && !s.includes('_')) {
    s = s.slice(0, -4) + '_usdt';
  } else if (!s.includes('_')) {
    s = s + '_usdt';
  }
  // XT Futures contracts for low-priced coins are denominated in 1000x units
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

// XT Public Kline fetcher with automated multi-batch pagination, API delay pacing & date range support
async function fetchXtServerKlines(
  symbol: string,
  interval: string,
  limit: number = 1000,
  startTime?: number,
  endTime?: number,
  signal?: AbortSignal
): Promise<CandleData[]> {
  if (signal?.aborted) return [];
  const xtSymbol = toXtSymbol(symbol);
  const stepMs = timeframeToMs(interval);
  const now = Date.now();
  const endMs = endTime && endTime > 0 ? endTime : now;
  const startMs = startTime && startTime > 0 ? startTime : 0;

  // Accurately determine total candles needed for the requested range
  let targetCandles = limit;
  if (startMs > 0 && endMs > startMs) {
    const spanCandles = Math.ceil((endMs - startMs) / stepMs);
    targetCandles = Math.min(Math.max(targetCandles, spanCandles), 50000);
  }

  const candleMap = new Map<number, CandleData>();
  let curEnd = endMs;
  let iterations = 0;
  const maxIterations = Math.min(50, Math.ceil(targetCandles / 1000) + 2);

  while (candleMap.size < targetCandles && iterations < maxIterations) {
    if (signal?.aborted) return [];
    iterations++;
    const chunkLimit = Math.min(1000, targetCandles - candleMap.size);
    let url = `https://${XT_FAPI_HOST}/future/market/v1/public/q/kline?symbol=${encodeURIComponent(xtSymbol)}&interval=${encodeURIComponent(interval)}&limit=${chunkLimit}`;
    if (startMs > 0) {
      url += `&startTime=${startMs}`;
    }
    if (curEnd > 0) {
      url += `&endTime=${curEnd}`;
    }

    try {
      const response = await fetch(url, { signal: createCombinedSignal(6000, signal) });
      if (!response.ok) {
        if (response.status === 429) {
          await abortableSleep(1000, signal);
          if (signal?.aborted) return [];
          continue;
        }
        break;
      }

      const data = await response.json();
      if (!data?.result || !Array.isArray(data.result) || data.result.length === 0) {
        break;
      }

      let batchOldestTimeMs = Infinity;
      for (const item of data.result) {
        const timeSec = Math.floor(Number(item.t) / 1000);
        const tMs = Number(item.t);
        if (tMs < batchOldestTimeMs) batchOldestTimeMs = tMs;
        candleMap.set(timeSec, {
          time: timeSec,
          open: parseFloat(item.o),
          high: parseFloat(item.h),
          low: parseFloat(item.l),
          close: parseFloat(item.c),
          // In XT Futures API: 'a' is base volume / contract count, 'v' is turnover in USDT
          volume: parseFloat(item.a || item.v || '0'),
          quoteVolume: parseFloat(item.v || '0'),
        });
      }

      if (startMs > 0 && batchOldestTimeMs <= startMs) {
        break;
      }
      if (data.result.length < 50 || batchOldestTimeMs >= curEnd) {
        break;
      }

      curEnd = batchOldestTimeMs - 1;

      // API delay pacing between chunks to bypass exchange rate limits safely
      if (iterations < maxIterations && candleMap.size < targetCandles) {
        await abortableSleep(100, signal);
        if (signal?.aborted) return [];
      }
    } catch (err: any) {
      if (signal?.aborted) return [];
      console.warn(`[XT Klines Chunk Error] ${xtSymbol}:`, err.message);
      break;
    }
  }

  if (signal?.aborted) return [];

  let sorted = Array.from(candleMap.values()).sort((a, b) => a.time - b.time);
  if (startMs > 0) {
    sorted = sorted.filter((c) => c.time * 1000 >= startMs);
  }
  if (endMs > 0) {
    sorted = sorted.filter((c) => c.time * 1000 <= endMs);
  }
  return sorted;
}

// XT Symbols Metadata & OpenAPI Restrictions Cache (30 min TTL)
export interface XtSymbolMeta {
  symbol: string;
  isOpenApi: boolean;
  tradeSwitch: boolean;
  openSwitch: boolean;
  isApiSupported: boolean;
  contractSize: number;
  pricePrecision: number;
  minStepPrice: number;
  quantityPrecision: number;
  minQty: number;
  minNotional: number;
  multiplierUp: number;
  multiplierDown: number;
  marketTakeBound: number;
  maxLeverage?: number;
}

let xtSymbolsMetaCache: Map<string, XtSymbolMeta> = new Map();
let xtSymbolsInfoCacheExpiry = 0;
const unsupportedOpenApiXtSymbols = new Set<string>();
const xtNonCryptoTradFiSymbols = new Set<string>();
const XT_NON_CRYPTO_PLATES = new Set<number>([27, 31, 32, 37, 39, 41, 42]);
const XT_NON_CRYPTO_LABEL_RE = /\b(STOCK|INDEX|FOREX|COMMODITY|METAL|PRE-M|ETF|EQUITY)\b/i;

function normalizeXtSymbolKey(symbol: string): string {
  const clean = (symbol || '').trim().toLowerCase().replace(/[\s\-\/]+/g, '');
  if (!clean) return '';
  if (clean.includes('_')) return clean;
  if (clean.endsWith('usdt') && clean.length > 4) return `${clean.slice(0, -4)}_usdt`;
  return clean;
}

function isXtNonCryptoOrExcludedSymbol(symbol: string): boolean {
  if (isXtExcludedSymbol(symbol)) return true;
  const key = normalizeXtSymbolKey(symbol);
  if (!key) return true;
  return xtNonCryptoTradFiSymbols.has(key);
}

async function getXtSymbolsOpenApiMap(): Promise<Map<string, XtSymbolMeta>> {
  if (xtSymbolsMetaCache.size > 0 && Date.now() < xtSymbolsInfoCacheExpiry) {
    return xtSymbolsMetaCache;
  }
  try {
    const url = `https://${XT_FAPI_HOST}/future/market/v1/public/symbol/list`;
    const bracketUrl = `https://${XT_FAPI_HOST}/future/market/v1/public/leverage/bracket/list`;
    const [res, bracketRes] = await Promise.all([
      fetch(url, { signal: AbortSignal.timeout(10000) }),
      fetch(bracketUrl, { signal: AbortSignal.timeout(10000) }).catch(() => null),
    ]);
    if (!res.ok) return xtSymbolsMetaCache;
    const data = await res.json();
    const maxLeverageMap = new Map<string, number>();
    if (bracketRes && bracketRes.ok) {
      try {
        const bData = await bracketRes.json();
        const bItems = Array.isArray(bData?.result) ? bData.result : [];
        for (const bi of bItems) {
          const bSym = String(bi?.symbol || '').toLowerCase();
          const b1Max = parseInt(bi?.leverageBrackets?.[0]?.maxLeverage || '0', 10);
          if (bSym && Number.isFinite(b1Max) && b1Max > 0) {
            maxLeverageMap.set(bSym, b1Max);
          }
        }
      } catch {}
    }
    const symbols = data?.result?.symbols || data?.result || [];
    if (Array.isArray(symbols) && symbols.length > 0) {
      const map = new Map<string, XtSymbolMeta>();
      unsupportedOpenApiXtSymbols.clear();
      xtNonCryptoTradFiSymbols.clear();

      for (const s of symbols) {
        const sym = (s.symbol || s.pair || '').toLowerCase();
        if (!sym) continue;
        const isOpenApi = s.isOpenApi !== false;
        const tradeSwitch = s.tradeSwitch !== false;
        const openSwitch = s.openSwitch !== false;
        const stateActive = s.state === 0 || s.state === undefined;
        const isApiSupported = isOpenApi && tradeSwitch && openSwitch && stateActive;

        const rawLabels: string[] = [
          ...(Array.isArray(s.labels) ? s.labels : []),
          ...(Array.isArray(s.tags) ? s.tags : []),
        ].map((v: any) => String(v || ''));
        const rawPlates: number[] = Array.isArray(s.plates)
          ? s.plates.map((p: any) => Number(p)).filter((n: number) => Number.isFinite(n))
          : [];
        const isTradFi =
          rawLabels.some((lbl) => XT_NON_CRYPTO_LABEL_RE.test(lbl)) ||
          rawPlates.some((pid) => XT_NON_CRYPTO_PLATES.has(pid));
        if (isTradFi) {
          xtNonCryptoTradFiSymbols.add(sym);
        }

        const contractSize = parseFloat(s.contractSize || '1') || 1;
        const pricePrecision = parseInt(s.pricePrecision !== undefined ? s.pricePrecision : '3', 10);
        const minStepPrice = parseFloat(s.minStepPrice || '0.001') || 0.001;
        const quantityPrecision = parseInt(s.quantityPrecision !== undefined ? s.quantityPrecision : '0', 10);
        const minQty = parseFloat(s.minQty || '1') || 1;
        const minNotional = parseFloat(s.minNotional || '5') || 5;
        const multiplierUp = parseFloat(s.multiplierUp || '0.1') || 0.1;
        const multiplierDown = parseFloat(s.multiplierDown || '0.1') || 0.1;
        const marketTakeBound = parseFloat(s.marketTakeBound || '0.08') || 0.08;

        map.set(sym, {
          symbol: sym,
          isOpenApi,
          tradeSwitch,
          openSwitch,
          isApiSupported,
          contractSize,
          pricePrecision,
          minStepPrice,
          quantityPrecision,
          minQty,
          minNotional,
          multiplierUp,
          multiplierDown,
          marketTakeBound,
          maxLeverage: maxLeverageMap.get(sym),
        });

        if (!isApiSupported) {
          unsupportedOpenApiXtSymbols.add(sym);
        }
      }
      xtSymbolsMetaCache = map;
      xtSymbolsInfoCacheExpiry = Date.now() + 30 * 60 * 1000;
      console.log(`[XT Symbols Metadata] Loaded ${map.size} symbols. Pure-Crypto: ${map.size - xtNonCryptoTradFiSymbols.size}, TradFi/Non-Crypto excluded: ${xtNonCryptoTradFiSymbols.size}, Restricted: ${unsupportedOpenApiXtSymbols.size}`);
      return map;
    }
  } catch (err: any) {
    console.warn('[XT Symbols Metadata Warning]:', err.message);
  }
  return xtSymbolsMetaCache;
}

function getXtSymbolMeta(symbol: string): XtSymbolMeta {
  const clean = symbol.toLowerCase().replace(/[^a-z0-9_]/g, '');
  const key = clean.includes('_') ? clean : (clean.endsWith('usdt') ? clean.slice(0, -4) + '_usdt' : clean + '_usdt');
  if (xtSymbolsMetaCache.has(key)) {
    return xtSymbolsMetaCache.get(key)!;
  }
  return {
    symbol: key,
    isOpenApi: true,
    tradeSwitch: true,
    openSwitch: true,
    isApiSupported: true,
    contractSize: key === 'inj_usdt' ? 1 : (key.startsWith('btc') ? 0.0001 : (key.startsWith('eth') ? 0.01 : 1)),
    pricePrecision: key === 'inj_usdt' ? 3 : (key.startsWith('btc') ? 1 : (key.startsWith('eth') ? 2 : 3)),
    minStepPrice: 0.001,
    quantityPrecision: 0,
    minQty: 1,
    minNotional: 5,
    multiplierUp: 0.1,
    multiplierDown: 0.1,
    marketTakeBound: 0.08,
  };
}

// XT Public Tickers & Pairs fetcher (enriched with OpenAPI support status)
async function fetchXtServerPairs(): Promise<CryptoPair[]> {
  const openApiMap = await getXtSymbolsOpenApiMap();
  const url = `https://${XT_FAPI_HOST}/future/market/v1/public/q/tickers`;
  const response = await fetch(url);
  const data = await response.json();

  if (data?.result && Array.isArray(data.result)) {
    return data.result
      .filter((item: any) => !isXtNonCryptoOrExcludedSymbol(item.s || ''))
      .map((item: any) => {
        const sym = (item.s || '').toLowerCase();
        const parts = sym.split('_');
        const baseAsset = (parts[0] || '').toUpperCase();
        const quoteAsset = (parts[1] || 'USDT').toUpperCase();
        const meta = openApiMap.get(sym);
        const isOpenApi = meta ? meta.isOpenApi : true;
        const tradeSwitch = meta ? meta.tradeSwitch : true;
        const openSwitch = meta ? meta.openSwitch : true;
        const isApiSupported = meta ? meta.isApiSupported : true;

      return {
        symbol: sym,
        baseAsset,
        quoteAsset,
        name: `${baseAsset}/${quoteAsset}`,
        category: 'Futures',
        volume24h: parseFloat(item.v || '0'),
        isOpenApi,
        tradeSwitch,
        openSwitch,
        isApiSupported,
      };
    }).sort((a: CryptoPair, b: CryptoPair) => (b.volume24h || 0) - (a.volume24h || 0));
  }

  return [];
}

// XT Account Balance
app.get('/api/xt/balance', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const data = await requestXtApi('GET', '/future/user/v1/balance/list', 'application/json', {}, apiKey, secretKey);
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, msgInfo: error.message, error: error.message, result: [] });
  }
});

function parsePositiveNum(...vals: any[]): number {
  for (const v of vals) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

const closingPositionKeys = new Set<string>();
const timeStopCloseCooldown = new Map<string, number>();

interface ResolvedXtPosition extends Record<string, any> {
  hasReliableOpenTime: boolean;
  isTimeStopExpired: boolean;
  isMlStrategy: boolean;
}

async function resolveXtPositionsWithTimeStop(options: {
  symbol?: string;
  apiKey?: string;
  secretKey?: string;
  listItemsInput?: any[];
  detailItemsInput?: any[];
  profitItemsInput?: any[];
  historyItemsInput?: any[];
  activeDbTradesInput?: any[];
}): Promise<ResolvedXtPosition[]> {
  const symbol = options.symbol;
  const apiKey = options.apiKey || DEFAULT_XT_API_KEY;
  const secretKey = options.secretKey || DEFAULT_XT_SECRET_KEY;
  const params = symbol ? { symbol } : {};

  const needList = !options.listItemsInput;
  const needDetail = !options.detailItemsInput;
  const needProfit = !options.profitItemsInput;
  const needHistory = !options.historyItemsInput;
  const needDb = !options.activeDbTradesInput;

  const [listRes, posDetailRes, profitListRes, historyRes, fetchedDbTrades] = await Promise.all([
    needList
      ? requestXtApi('GET', '/future/user/v1/position/list', 'application/x-www-form-urlencoded', params, apiKey, secretKey).catch(() => ({ result: [] }))
      : Promise.resolve({ result: options.listItemsInput }),
    needDetail
      ? requestXtApi('GET', '/future/user/v1/position', 'application/x-www-form-urlencoded', params, apiKey, secretKey).catch(() => ({ result: [] }))
      : Promise.resolve({ result: options.detailItemsInput }),
    needProfit
      ? requestXtApi('GET', '/future/trade/v1/entrust/profit-list', 'application/x-www-form-urlencoded', { limit: '200', ...(symbol ? { symbol } : {}) }, apiKey, secretKey).catch(() => ({ result: { items: [] } }))
      : Promise.resolve({ result: { items: options.profitItemsInput } }),
    needHistory
      ? requestXtApi('GET', '/future/trade/v1/order/list-history', 'application/x-www-form-urlencoded', { limit: '150', ...(symbol ? { symbol } : {}) }, apiKey, secretKey).catch(() => ({ result: { items: [] } }))
      : Promise.resolve({ result: { items: options.historyItemsInput } }),
    needDb
      ? getActiveLiveTradesFromDb().catch(() => [])
      : Promise.resolve(options.activeDbTradesInput || []),
  ]);

  const rawListItems = Array.isArray(listRes?.result) ? listRes.result : [];
  const detailItems = Array.isArray(posDetailRes?.result) ? posDetailRes.result : [];
  const profitItems = Array.isArray(profitListRes?.result?.items) ? profitListRes.result.items : [];
  const historyItems = Array.isArray(historyRes?.result?.items) ? historyRes.result.items : [];
  const activeDbTrades = Array.isArray(fetchedDbTrades) ? fetchedDbTrades : [];

  const listItems = rawListItems.filter((item: any) => {
    const size = parsePositiveNum(item.positionSize, item.holdAmount, item.availableCloseSize, item.amount);
    return size > 0;
  });
  if (listItems.length === 0) return [];

  const scannerCfg = typeof serverScannerState !== 'undefined' ? serverScannerState.config : undefined;
  const execLogs: any[] = (typeof serverScannerState !== 'undefined' && Array.isArray(serverScannerState.executionLogs))
    ? serverScannerState.executionLogs
    : [];

  // Per-symbol order history fallback ONLY for open positions missing DB/execLog/global-150 entry timestamp
  const perSymbolHistoryCache = new Map<string, any[]>();
  await Promise.all(
    listItems.map(async (item: any) => {
      const xtSym = toXtSymbol(item.symbol || '');
      const cleanSym = xtSym.toLowerCase().replace(/[-_]/g, '');
      const posSide: 'LONG' | 'SHORT' = String(item.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const expectedEntryOrderSide = posSide === 'SHORT' ? 'SELL' : 'BUY';

      const hasDbTs = activeDbTrades.some(
        (d: any) =>
          (d.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
          (!d.pos_side || String(d.pos_side).toUpperCase() === posSide) &&
          d.created_at &&
          Number.isFinite(new Date(d.created_at).getTime())
      );
      const hasExecTs = execLogs.some(
        (ex: any) =>
          ex.status !== 'FAILED' &&
          (ex.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
          (!ex.posSide || String(ex.posSide).toUpperCase() === posSide) &&
          (ex.timestamp || ex.time) &&
          Number.isFinite(new Date(ex.timestamp || ex.time).getTime())
      );
      const hasGlobalEntry = historyItems.some(
        (h: any) =>
          (h.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
          String(h.positionSide || '').toUpperCase() === posSide &&
          String(h.orderSide || '').toUpperCase() === expectedEntryOrderSide &&
          String(h.state || '').toUpperCase() === 'FILLED'
      );

      if (!hasDbTs && !hasExecTs && !hasGlobalEntry && !perSymbolHistoryCache.has(xtSym)) {
        perSymbolHistoryCache.set(xtSym, []);
        try {
          const symHistRes = await requestXtApi(
            'GET',
            '/future/trade/v1/order/list-history',
            'application/x-www-form-urlencoded',
            { symbol: xtSym, limit: '30' },
            apiKey,
            secretKey
          ).catch(() => null);
          if (Array.isArray(symHistRes?.result?.items)) {
            perSymbolHistoryCache.set(xtSym, symHistRes.result.items);
          }
        } catch {}
      }
    })
  );

  const activeMl = getActiveMlModel();
  const mlTargetRR = activeMl.targetRR && activeMl.targetRR > 0
    ? activeMl.targetRR
    : (activeMl.slAtrMult > 0 && activeMl.tpAtrMult > 0 ? activeMl.tpAtrMult / activeMl.slAtrMult : 1.5);

  return listItems.map((item: any) => {
    const xtSym = toXtSymbol(item.symbol || '');
    const cleanSym = xtSym.toLowerCase().replace(/[-_]/g, '');
    const posSide: 'LONG' | 'SHORT' = String(item.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';

    const matchDetail = detailItems.find(
      (d: any) => d.symbol === item.symbol && String(d.positionSide || '').toUpperCase() === posSide
    );

    const activeProfits = profitItems.filter(
      (p: any) => p.symbol === item.symbol && String(p.positionSide || '').toUpperCase() === posSide &&
        p.state !== 'PLATFORM_REVOCATION' && p.state !== 'TRIGGERED' && p.state !== 'CANCELED' && p.state !== 'REVOKED'
    );
    const matchProfit = activeProfits[0] || profitItems.find(
      (p: any) => p.symbol === item.symbol && String(p.positionSide || '').toUpperCase() === posSide
    );

    const expectedEntryOrderSide = posSide === 'SHORT' ? 'SELL' : 'BUY';
    const combinedOrders = [...historyItems, ...(perSymbolHistoryCache.get(xtSym) || [])];

    const matchEntryOrder = combinedOrders.find(
      (h: any) =>
        (h.symbol === item.symbol || (h.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym) &&
        String(h.positionSide || '').toUpperCase() === posSide &&
        String(h.orderSide || '').toUpperCase() === expectedEntryOrderSide &&
        String(h.state || '').toUpperCase() === 'FILLED'
    );
    const matchOrder = (matchEntryOrder && (matchEntryOrder.triggerProfitPrice || matchEntryOrder.triggerStopPrice))
      ? matchEntryOrder
      : combinedOrders.find(
          (h: any) =>
            (h.symbol === item.symbol || (h.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym) &&
            String(h.positionSide || '').toUpperCase() === posSide &&
            (h.triggerProfitPrice || h.triggerStopPrice)
        );

    const matchExec = execLogs.find(
      (ex: any) =>
        ex.status !== 'FAILED' &&
        ((ex.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym) &&
        (!ex.posSide || String(ex.posSide).toUpperCase() === posSide)
    ) || null;

    const contractQty = parsePositiveNum(item.positionSize, item.holdAmount, item.availableCloseSize, item.amount);
    const contractSize = parseFloat(item.contractSize || '1');
    const coinQty = item.coinQty !== undefined
      ? parseFloat(item.coinQty)
      : parseFloat((contractQty * contractSize).toFixed(8));
    const entryPrice = parseFloat(item.entryPrice || item.openPrice || matchEntryOrder?.avgPrice || '0');
    const markPrice = parseFloat(matchDetail?.calMarkPrice || item.markPrice || '0');
    const margin = parseFloat(item.isolatedMargin || matchDetail?.isolatedMargin || item.margin || '0');
    const leverage = parseInt(item.leverage || matchDetail?.leverage || '10', 10);

    let floatingPL = 0;
    if (item.floatingProfit !== undefined && item.floatingProfit !== null && item.floatingProfit !== '') {
      floatingPL = parseFloat(item.floatingProfit);
    } else if (matchDetail?.floatingPL !== undefined && matchDetail?.floatingPL !== null) {
      floatingPL = parseFloat(matchDetail.floatingPL);
    } else if (item.unrealizedPnl !== undefined && item.unrealizedPnl !== null) {
      floatingPL = parseFloat(item.unrealizedPnl);
    } else if (coinQty > 0 && entryPrice > 0 && markPrice > 0) {
      const isLong = posSide === 'LONG';
      floatingPL = (markPrice - entryPrice) * (isLong ? 1 : -1) * coinQty;
    }

    let roiPercent = 0;
    if (margin > 0) {
      roiPercent = (floatingPL / margin) * 100;
    } else if (entryPrice > 0 && markPrice > 0) {
      const isLong = posSide === 'LONG';
      roiPercent = ((markPrice - entryPrice) / entryPrice) * (isLong ? 1 : -1) * leverage * 100;
    }

    const matchDbTrade = activeDbTrades.find(
      (d: any) =>
        (d.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
        (!d.pos_side || String(d.pos_side).toUpperCase() === posSide)
    ) || activeDbTrades.find(
      (d: any) => (d.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym
    ) || null;

    let dbMlMeta: any = null;
    if (matchDbTrade?.payload_json) {
      try {
        const parsedPayload = typeof matchDbTrade.payload_json === 'string'
          ? JSON.parse(matchDbTrade.payload_json)
          : matchDbTrade.payload_json;
        if (parsedPayload && typeof parsedPayload._mlMeta === 'object' && parsedPayload._mlMeta) {
          dbMlMeta = parsedPayload._mlMeta;
        }
      } catch {}
    }
    const tradeMlMeta = dbMlMeta || matchExec?.mlSnapshot || null;

    const triggerProfitPrice = matchProfit?.triggerProfitPrice
      ? parseFloat(matchProfit.triggerProfitPrice)
      : (item.triggerProfitPrice
          ? parseFloat(item.triggerProfitPrice)
          : (matchOrder?.triggerProfitPrice
              ? parseFloat(matchOrder.triggerProfitPrice)
              : (matchDbTrade?.take_profit
                  ? parseFloat(matchDbTrade.take_profit)
                  : (matchExec?.takeProfit ? parseFloat(matchExec.takeProfit) : undefined))));

    const triggerStopPrice = matchProfit?.triggerStopPrice
      ? parseFloat(matchProfit.triggerStopPrice)
      : (item.triggerStopPrice
          ? parseFloat(item.triggerStopPrice)
          : (matchOrder?.triggerStopPrice
              ? parseFloat(matchOrder.triggerStopPrice)
              : (matchDbTrade?.stop_loss
                  ? parseFloat(matchDbTrade.stop_loss)
                  : (matchExec?.stopLoss ? parseFloat(matchExec.stopLoss) : undefined))));

    const profitId = matchProfit?.profitId || item.profitId || undefined;
    const notionalUsdt = parseFloat((coinQty * markPrice).toFixed(2));
    const posTimeframe = matchDbTrade?.timeframe || matchExec?.timeframe || scannerCfg?.timeframe || '5m';

    // True opening timestamp priority: DB -> ExecLog -> Filled Entry Order createdTime -> pos.openTime/ctime
    // Never use funding-refreshed item.updatedTime for Time-Stop!
    const dbTsMs = matchDbTrade?.created_at ? new Date(matchDbTrade.created_at).getTime() : 0;
    const execTsRaw = matchExec?.timestamp || matchExec?.time;
    const execTsMs = execTsRaw ? new Date(execTsRaw).getTime() : 0;
    const entryOrderTs = Number(matchEntryOrder?.createdTime || matchOrder?.createdTime || 0);
    const posOpenTs = Number(item.openTime || item.ctime || 0);

    const reliableOpenMs =
      (Number.isFinite(dbTsMs) && dbTsMs > 0) ? dbTsMs :
      (Number.isFinite(execTsMs) && execTsMs > 0) ? execTsMs :
      (Number.isFinite(entryOrderTs) && entryOrderTs > 0) ? entryOrderTs :
      (Number.isFinite(posOpenTs) && posOpenTs > 0 ? posOpenTs : 0);

    const hasReliableOpenTime = reliableOpenMs > 0;
    const openTimeMs = hasReliableOpenTime
      ? reliableOpenMs
      : (Number(item.updatedTime || 0) || Date.now());

    const posMlTargetRR =
      Number(tradeMlMeta?.targetRR) > 0
        ? Number(tradeMlMeta.targetRR)
        : Number(matchDbTrade?.risk_reward) > 0
        ? Number(matchDbTrade.risk_reward)
        : Number(matchExec?.riskReward) > 0
        ? Number(matchExec.riskReward)
        : mlTargetRR;
    const posMlBeTriggerR =
      tradeMlMeta && typeof tradeMlMeta.beTriggerR === 'number'
        ? tradeMlMeta.beTriggerR
        : (activeMl.beTriggerR && activeMl.beTriggerR > 0 ? activeMl.beTriggerR : 0);
    const posMlBeLockR =
      tradeMlMeta && typeof tradeMlMeta.beLockR === 'number'
        ? tradeMlMeta.beLockR
        : (activeMl.beLockR ?? 0);
    const posMlTimeStop =
      Number(tradeMlMeta?.timeStopCandles) > 0
        ? Number(tradeMlMeta.timeStopCandles)
        : (activeMl.timeStopCandles || 144);
    const posMlMinSlPct =
      Number(tradeMlMeta?.minSlPct) > 0
        ? Number(tradeMlMeta.minSlPct)
        : (activeMl.minSlPct ?? 3.0);

    const slDistVal = entryPrice > 0 && triggerStopPrice ? Math.abs(triggerStopPrice - entryPrice) : 0;
    const tpDistVal = entryPrice > 0 && triggerProfitPrice ? Math.abs(triggerProfitPrice - entryPrice) : 0;
    const isStopInProfit =
      entryPrice > 0 &&
      triggerStopPrice !== undefined &&
      triggerStopPrice > 0 &&
      (posSide === 'LONG' ? triggerStopPrice >= entryPrice : triggerStopPrice <= entryPrice);

    const rawPosRR = !isStopInProfit && slDistVal > 0 && tpDistVal > 0 ? tpDistVal / slDistVal : 0;
    const rawPosSlPct = !isStopInProfit && entryPrice > 0 && slDistVal > 0 ? (slDistVal / entryPrice) * 100 : 0;

    // Reconstruct original SL distance when Breakeven Guardian has moved SL into profit (+beLockR)
    const inferredOrigSlDist =
      isStopInProfit && tpDistVal > 0 && posMlTargetRR > 0 ? tpDistVal / posMlTargetRR : 0;
    const inferredOrigSlPct =
      inferredOrigSlDist > 0 && entryPrice > 0 ? (inferredOrigSlDist / entryPrice) * 100 : 0;
    const inferredBeLockR =
      isStopInProfit && inferredOrigSlDist > 0 ? slDistVal / inferredOrigSlDist : 0;

    const isAceTargetModeActive =
      typeof scannerCfg?.useAceLiquidityTarget === 'boolean'
        ? scannerCfg.useAceLiquidityTarget
        : Boolean(activeMl.useAceLiquidityTarget);
    const aceMinBound = (activeMl.aceMinRR && activeMl.aceMinRR > 0 ? activeMl.aceMinRR : 0.8) - 0.08;
    const aceMaxBound = (activeMl.aceMaxRR && activeMl.aceMaxRR > 0 ? activeMl.aceMaxRR : 2.2) + 0.08;

    const looksLikeStrategy4Normal =
      !isStopInProfit &&
      rawPosRR > 0 &&
      (Math.abs(rawPosRR - posMlTargetRR) <= 0.12 ||
        (isAceTargetModeActive && rawPosRR >= aceMinBound && rawPosRR <= aceMaxBound)) &&
      rawPosSlPct >= Math.max(2.0, posMlMinSlPct - 0.6);

    const looksLikeStrategy4Breakeven =
      isStopInProfit &&
      inferredOrigSlDist > 0 &&
      inferredOrigSlPct >= Math.max(2.0, posMlMinSlPct - 0.6) &&
      posMlBeLockR >= 0 &&
      Math.abs(inferredBeLockR - posMlBeLockR) <= 0.08;

    const looksLikeStrategy4 = looksLikeStrategy4Normal || looksLikeStrategy4Breakeven;

    const resolvedStrategyName =
      matchDbTrade?.strategy_name ||
      matchExec?.strategyName ||
      (scannerCfg?.strategyId === 'strategy_4_ml_zigzag' || looksLikeStrategy4
        ? 'strategy_4_ml_zigzag'
        : (scannerCfg?.strategyId || 'strategy_2_next_pivot'));

    const isPosMlStrategy = resolvedStrategyName === 'strategy_4_ml_zigzag';

    // Keep original stop loss (on loss side of entry) so R:R stays accurate after Breakeven moves SL into profit
    const savedOrigSlRaw = Number(matchDbTrade?.stop_loss || matchExec?.stopLoss || 0);
    const savedOrigSlOnLossSide =
      savedOrigSlRaw > 0 &&
      entryPrice > 0 &&
      (posSide === 'LONG' ? savedOrigSlRaw < entryPrice : savedOrigSlRaw > entryPrice);

    let initialStopLossPrice: number | undefined;
    let initialSlDist = 0;
    if (!isStopInProfit && triggerStopPrice && slDistVal > 0) {
      initialStopLossPrice = triggerStopPrice;
      initialSlDist = slDistVal;
    } else if (savedOrigSlOnLossSide) {
      initialStopLossPrice = savedOrigSlRaw;
      initialSlDist = Math.abs(entryPrice - savedOrigSlRaw);
    } else if (isStopInProfit && isPosMlStrategy && tpDistVal > 0 && posMlTargetRR > 0) {
      initialSlDist = tpDistVal / posMlTargetRR;
      initialStopLossPrice = posSide === 'LONG' ? entryPrice - initialSlDist : entryPrice + initialSlDist;
    }

    const effectiveRR =
      initialSlDist > 0 && tpDistVal > 0
        ? parseFloat((tpDistVal / initialSlDist).toFixed(2))
        : (Number(matchDbTrade?.risk_reward) > 0
            ? parseFloat(Number(matchDbTrade.risk_reward).toFixed(2))
            : (isPosMlStrategy ? parseFloat(posMlTargetRR.toFixed(2)) : 0));

    const breakevenLockR =
      isStopInProfit && initialSlDist > 0
        ? parseFloat((slDistVal / initialSlDist).toFixed(2))
        : 0;

    const tfMs = getTimeframeMs(posTimeframe);
    const candlesElapsed = hasReliableOpenTime ? Math.max(0, Math.floor((Date.now() - openTimeMs) / tfMs)) : 0;
    const maxTimeStopCandles = isPosMlStrategy
      ? posMlTimeStop
      : (Number(scannerCfg?.timeStopCandles) || 80);
    const candlesRemaining = Math.max(0, maxTimeStopCandles - candlesElapsed);
    const timeStopEnabled = isPosMlStrategy ? true : (scannerCfg?.timeStopEnabled !== false);
    const isTimeStopExpired = timeStopEnabled && hasReliableOpenTime && candlesElapsed >= maxTimeStopCandles;

    return {
      ...item,
      symbol: item.symbol,
      timeframe: posTimeframe,
      strategyName: resolvedStrategyName,
      positionSide: posSide,
      side: posSide,
      contractQty,
      contractSize,
      coinQty,
      amount: contractQty,
      notionalUsdt,
      entryPrice,
      markPrice,
      margin,
      leverage,
      floatingPL,
      floatingProfit: floatingPL,
      unrealizedPnl: floatingPL,
      pnlPercent: parseFloat(roiPercent.toFixed(2)),
      roi: parseFloat(roiPercent.toFixed(2)),
      triggerProfitPrice,
      triggerStopPrice,
      initialStopLossPrice,
      effectiveRR,
      isBreakevenLocked: isStopInProfit,
      breakevenLockR,
      profitId,
      openTimeMs,
      hasReliableOpenTime,
      candlesElapsed,
      maxTimeStopCandles,
      candlesRemaining,
      timeStopEnabled,
      isTimeStopExpired,
      isMlStrategy: isPosMlStrategy,
      mlModelId: tradeMlMeta?.modelId || (isPosMlStrategy ? activeMl.id : null),
      mlTargetRR: posMlTargetRR,
      mlBeTriggerR: posMlBeTriggerR,
      mlBeLockR: posMlBeLockR,
      _dbTradeId: matchDbTrade?.id || null,
      _entryOrderId: matchEntryOrder?.orderId ? String(matchEntryOrder.orderId) : null,
      _posRR: effectiveRR,
    };
  });
}

// XT Open Positions (Merged with exact floatingPL, active TP/SL from profit-list, and coin quantities)
app.get('/api/xt/positions', async (req, res) => {
  try {
    const symbol = req.query.symbol as string;
    const customApiKey = req.headers['x-api-key'] as string | undefined;
    const apiKey = customApiKey || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;

    const mergedResult = await resolveXtPositionsWithTimeStop({
      symbol,
      apiKey,
      secretKey,
    });

    // If default account has any Time-Stop expired position and UI is polling, trigger non-blocking Guardian immediately
    const scannerCfg = typeof serverScannerState !== 'undefined' ? serverScannerState.config : undefined;
    if (!customApiKey && scannerCfg?.exchange !== 'binance') {
      const nowMs = Date.now();
      const hasActionableExpired = mergedResult.some((p) => {
        if (!p.isTimeStopExpired) return false;
        const posKey = `${toXtSymbol(p.symbol)}:${p.positionSide}`;
        if (closingPositionKeys.has(posKey)) return false;
        const cooldownUntil = timeStopCloseCooldown.get(posKey) || 0;
        return nowMs >= cooldownUntil;
      });
      if (hasActionableExpired) {
        void runXtTimeStopGuardian('positions_poll');
      }
    }

    res.json({
      returnCode: 0,
      msgInfo: 'success',
      error: null,
      result: mergedResult,
    });
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, msgInfo: error.message, error: error.message, result: [] });
  }
});

// Reusable helper to close a single position safely on XT exchange
async function closePositionOnExchange(
  symbol: string,
  positionSide: 'LONG' | 'SHORT' = 'LONG',
  contractQty?: number,
  profitId?: string,
  apiKey: string = DEFAULT_XT_API_KEY,
  secretKey: string = DEFAULT_XT_SECRET_KEY
): Promise<{ success: boolean; inProgress?: boolean; result?: any; message?: string; error?: string }> {
  const xtSymbol = toXtSymbol(symbol);
  const exitSide = positionSide === 'LONG' ? 'SELL' : 'BUY';
  const lockKey = `${xtSymbol}:${positionSide}`;

  if (closingPositionKeys.has(lockKey)) {
    return {
      success: false,
      inProgress: true,
      message: 'درخواست بستن این پوزیشن هم‌اکنون در حال اجراست',
    };
  }
  closingPositionKeys.add(lockKey);

  try {
    const markClosedInDb = async () => {
      try {
        const cleanXt = xtSymbol.toLowerCase().replace(/[-_]/g, '');
        const activeDb = await getActiveLiveTradesFromDb();
        const matchingIds = activeDb
          .filter((d: any) => (d.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanXt && (!d.pos_side || String(d.pos_side).toUpperCase() === positionSide))
          .map((d: any) => d.id);
        if (matchingIds.length > 0) await markLiveTradesClosedInDb(matchingIds);
      } catch {}
    };

    // 1. Cancel active stop-limit / take-profit entrusts and open orders for this symbol (JSON per XT Futures API v1)
    if (profitId) {
      try {
        await requestXtApi('POST', '/future/trade/v1/entrust/cancel-profit-stop', 'application/json', { profitId }, apiKey, secretKey);
      } catch {}
    }
    try {
      await requestXtApi('POST', '/future/trade/v1/entrust/cancel-all-profit-stop', 'application/json', { symbol: xtSymbol }, apiKey, secretKey);
    } catch {}
    try {
      await requestXtApi('POST', '/future/trade/v1/order/cancel-all', 'application/json', { symbol: xtSymbol }, apiKey, secretKey);
    } catch {}

    // Brief settle delay so XT releases frozen close quantity after entrust cancellation
    await sleep(350);

    // 2. Fetch fresh real position from XT to get exact availableCloseSize / positionSize (preserve fractional precision)
    const fetchFreshCloseQty = async (): Promise<{ qty: number; exists: boolean }> => {
      try {
        const posRes = await requestXtApi('GET', '/future/user/v1/position/list', 'application/x-www-form-urlencoded', { symbol: xtSymbol }, apiKey, secretKey);
        const list = Array.isArray(posRes?.result) ? posRes.result : [];
        const match = list.find((p: any) => p.symbol === xtSymbol && (String(p.positionSide || '').toUpperCase() === positionSide || !p.positionSide));
        if (match) {
          const size = parsePositiveNum(match.availableCloseSize, match.positionSize, match.holdAmount, match.amount);
          return { qty: size, exists: size > 0 };
        }
        if (posRes?.returnCode === 0) return { qty: 0, exists: false };
      } catch {}
      const fallbackQty = contractQty && contractQty > 0 ? contractQty : 0;
      return { qty: fallbackQty, exists: fallbackQty > 0 };
    };

    let fresh = await fetchFreshCloseQty();
    if (!fresh.exists) {
      await markClosedInDb();
      return { success: true, message: 'پوزیشن از قبل در صرافی بسته شده است' };
    }

    let qtyToClose = fresh.qty > 0 ? fresh.qty : (contractQty && contractQty > 0 ? contractQty : 0);

    // 3. Send market close order (with 1 automatic retry using fresh availableCloseSize; never call global close-all!)
    let orderRes: any = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (qtyToClose <= 0) break;
      const closePayload: any = {
        symbol: xtSymbol,
        orderSide: exitSide,
        orderType: 'MARKET',
        positionSide,
        origQty: qtyToClose,
      };
      orderRes = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', closePayload, apiKey, secretKey);
      if (orderRes?.returnCode === 0) {
        await markClosedInDb();
        addServerScannerLog('info', `✅ پوزیشن ${xtSymbol.toUpperCase()} (${positionSide}) با موفقیت با قیمت مارکت در صرافی بسته شد (حجم: ${qtyToClose} قرارداد).`, xtSymbol);
        return { success: true, result: orderRes.result, message: 'پوزیشن با موفقیت بسته شد' };
      }
      if (orderRes?.error?.code === 'insufficient_leveling_quantity') {
        await markClosedInDb();
        return { success: true, message: 'پوزیشن از قبل در صرافی بسته شده است' };
      }
      console.warn(`[XT Close Position Attempt ${attempt}] ${xtSymbol} (${positionSide}) qty=${qtyToClose} failed:`, JSON.stringify(orderRes));
      if (attempt === 1) {
        await sleep(450);
        fresh = await fetchFreshCloseQty();
        if (!fresh.exists) {
          await markClosedInDb();
          return { success: true, message: 'پوزیشن در صرافی بسته شد' };
        }
        if (fresh.qty > 0) qtyToClose = fresh.qty;
      }
    }

    return {
      success: false,
      error: [
        orderRes?.error?.code,
        orderRes?.error?.msg,
        orderRes?.msgInfo,
      ].filter(Boolean).join(' - ') || 'خطا در بستن پوزیشن در صرافی XT',
    };
  } finally {
    closingPositionKeys.delete(lockKey);
  }
}

// XT Dedicated Position Close Endpoint
app.post('/api/xt/position/close', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const { symbol, positionSide = 'LONG', contractQty, profitId } = req.body;
    const result = await closePositionOnExchange(
      symbol,
      positionSide,
      contractQty ? parseFloat(contractQty) : undefined,
      profitId,
      apiKey,
      secretKey
    );
    res.json({ returnCode: result.success ? 0 : -1, ...result });
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, success: false, error: error.message });
  }
});

// XT Official Close All Open Positions Endpoint (/future/user/v1/position/close-all)
app.post('/api/xt/position/close-all', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;

    // 1. Cancel all active entrusts first
    try {
      await requestXtApi('POST', '/future/trade/v1/entrust/cancel-all-profit-stop', 'application/json', {}, apiKey, secretKey);
    } catch {}
    try {
      await requestXtApi('POST', '/future/trade/v1/entrust/cancel-all-plan', 'application/json', {}, apiKey, secretKey);
    } catch {}

    // 2. Trigger native XT Close All Positions
    const result = await requestXtApi('POST', '/future/user/v1/position/close-all', 'application/x-www-form-urlencoded', {}, apiKey, secretKey);
    if (result?.returnCode === 0) {
      try {
        const activeDb = await getActiveLiveTradesFromDb();
        const activeIds = activeDb.map((d: any) => d.id);
        if (activeIds.length > 0) await markLiveTradesClosedInDb(activeIds);
      } catch {}
      addServerScannerLog('info', '✅ تمام پوزیشن‌های باز با قیمت مارکت در صرافی XT بسته شدند.');
      return res.json({ returnCode: 0, success: true, message: 'تمام پوزیشن‌ها با موفقیت در صرافی بسته شدند', result: result.result });
    }

    res.json({ returnCode: result?.returnCode || -1, success: false, error: result?.msgInfo || 'خطا در بستن پوزیشن‌ها در صرافی XT' });
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, success: false, error: error.message });
  }
});

// XT Order History
app.get('/api/xt/orders/history', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const params: any = {};
    if (req.query.symbol) params.symbol = req.query.symbol;
    if (req.query.limit) params.limit = req.query.limit;

    const [data, allDbTrades] = await Promise.all([
      requestXtApi('GET', '/future/trade/v1/order/list-history', 'application/x-www-form-urlencoded', params, apiKey, secretKey),
      getAllLiveTradesFromDb(100).catch(() => []),
    ]);

    const execLogs: any[] = ((global as any).serverScannerState || (typeof serverScannerState !== 'undefined' ? serverScannerState : null))?.executionLogs || [];

    if (data?.result?.items && Array.isArray(data.result.items)) {
      data.result.items = data.result.items.map((item: any) => {
        const cleanSym = (item.symbol || '').toLowerCase().replace(/[-_]/g, '');
        const matchExec = execLogs.find(
          (l: any) => (l.orderId && l.orderId === String(item.orderId)) || (l.symbol && l.symbol.toLowerCase().replace(/[-_]/g, '') === cleanSym)
        );
        const matchDb = allDbTrades.find(
          (t: any) => (t.order_id && t.order_id === String(item.orderId)) || (t.symbol && t.symbol.toLowerCase().replace(/[-_]/g, '') === cleanSym)
        );
        const timeframe = matchExec?.timeframe || matchDb?.timeframe || undefined;
        return { ...item, timeframe };
      });
    }

    res.json(data);
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, msgInfo: error.message, error: error.message, result: { items: [] } });
  }
});

const xtHistoryResponseCache = new Map<string, { data: any[]; timestamp: number }>();
const xtAuxHistoryCache = new Map<string, { orders: any[]; profits: any[]; timestamp: number }>();

async function fetchAllXtPositionHistoryItems(
  apiKey: string,
  secretKey: string,
  maxItems: number = 2000,
  symbolFilter?: string
): Promise<any[]> {
  const seenIds = new Set<string>();
  const allItems: any[] = [];
  let curEndTime: number | undefined = undefined;
  const maxPages = Math.max(1, Math.min(20, Math.ceil(maxItems / 500) + 2));

  for (let page = 0; page < maxPages; page++) {
    const pageSize = Math.min(500, Math.max(1, maxItems - allItems.length));
    const params: any = { limit: String(pageSize) };
    if (symbolFilter) params.symbol = toXtSymbol(symbolFilter);
    if (curEndTime !== undefined && curEndTime > 0) {
      params.endTime = String(curEndTime);
    }

    const res = await requestXtApi(
      'GET',
      '/future/user/v1/position/list-history',
      'application/x-www-form-urlencoded',
      params,
      apiKey,
      secretKey
    ).catch(() => null);

    const items: any[] = res?.result?.items || [];
    if (!Array.isArray(items) || items.length === 0) break;

    let addedCount = 0;
    let oldestTimeInBatch = Infinity;
    for (const item of items) {
      const id = String(item.id || `${item.symbol}_${item.closeTime || item.openTime}`);
      const tMs = Number(item.closeTime || item.mtime || item.openTime || item.ctime || 0);
      if (tMs > 0 && tMs < oldestTimeInBatch) oldestTimeInBatch = tMs;
      if (!seenIds.has(id)) {
        seenIds.add(id);
        allItems.push(item);
        addedCount++;
      }
    }

    if (allItems.length >= maxItems) break;
    if (!res?.result?.hasNext && items.length < 100) break;
    if (addedCount === 0 || !isFinite(oldestTimeInBatch)) break;

    const nextEnd = oldestTimeInBatch - 1;
    if (curEndTime !== undefined && nextEnd >= curEndTime) break;
    curEndTime = nextEnd;
  }

  allItems.sort((a, b) => {
    const ta = Number(a.closeTime || a.mtime || a.openTime || a.ctime || 0);
    const tb = Number(b.closeTime || b.mtime || b.openTime || b.ctime || 0);
    return tb - ta;
  });

  return maxItems > 0 ? allItems.slice(0, maxItems) : allItems;
}

async function fetchXtAuxOrderAndProfitHistory(
  apiKey: string,
  secretKey: string,
  symbolFilter?: string
): Promise<{ orders: any[]; profits: any[] }> {
  const cacheKey = `${apiKey.slice(0, 8)}_${symbolFilter || 'all'}`;
  const cached = xtAuxHistoryCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 15000) {
    return { orders: cached.orders, profits: cached.profits };
  }

  const allOrders: any[] = [];
  const seenOrderIds = new Set<string>();
  let curEndTime: number | undefined = undefined;

  for (let page = 0; page < 8; page++) {
    const params: any = { limit: '200' };
    if (symbolFilter) params.symbol = toXtSymbol(symbolFilter);
    if (curEndTime !== undefined && curEndTime > 0) params.endTime = String(curEndTime);

    const ordRes = await requestXtApi(
      'GET',
      '/future/trade/v1/order/list-history',
      'application/x-www-form-urlencoded',
      params,
      apiKey,
      secretKey
    ).catch(() => null);

    const items: any[] = ordRes?.result?.items || [];
    if (!Array.isArray(items) || items.length === 0) break;

    let added = 0;
    let oldestTime = Infinity;
    for (const o of items) {
      const oid = String(o.orderId || o.id || '');
      const tMs = Number(o.createdTime || o.updatedTime || 0);
      if (tMs > 0 && tMs < oldestTime) oldestTime = tMs;
      if (oid && !seenOrderIds.has(oid)) {
        seenOrderIds.add(oid);
        allOrders.push(o);
        added++;
      }
    }

    if (!ordRes?.result?.hasNext && items.length < 200) break;
    if (added === 0 || !isFinite(oldestTime)) break;
    const nextEnd = oldestTime - 1;
    if (curEndTime !== undefined && nextEnd >= curEndTime) break;
    curEndTime = nextEnd;
  }

  const profRes = await requestXtApi(
    'GET',
    '/future/trade/v1/entrust/profit-list',
    'application/x-www-form-urlencoded',
    { limit: '500', ...(symbolFilter ? { symbol: toXtSymbol(symbolFilter) } : {}) },
    apiKey,
    secretKey
  ).catch(() => null);

  const profits: any[] = profRes?.result?.items || [];
  if (xtAuxHistoryCache.size >= 50) {
    const oldest = xtAuxHistoryCache.keys().next().value;
    if (oldest) xtAuxHistoryCache.delete(oldest);
  }
  xtAuxHistoryCache.set(cacheKey, { orders: allOrders, profits, timestamp: Date.now() });
  return { orders: allOrders, profits };
}

async function getEnrichedXtPositionHistory(
  apiKey: string,
  secretKey: string,
  limit: number = 2000,
  symbolFilter?: string,
  forceRefresh: boolean = false
) {
  const effectiveLimit = (!limit || limit <= 0) ? 2000 : Math.min(2000, limit);
  const cacheKey = `${apiKey.slice(0, 8)}_${effectiveLimit}_${symbolFilter || 'all'}`;
  const cached = xtHistoryResponseCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.timestamp < 4000) {
    return cached.data;
  }

  const [items, allDbTrades, aux] = await Promise.all([
    fetchAllXtPositionHistoryItems(apiKey, secretKey, effectiveLimit, symbolFilter),
    getAllLiveTradesFromDb(2000).catch(() => []),
    fetchXtAuxOrderAndProfitHistory(apiKey, secretKey, symbolFilter),
  ]);
  const execLogs: any[] = serverScannerState.executionLogs || [];
  const xtOrders = aux.orders || [];
  const xtProfits = aux.profits || [];

  // Filter out still-open positions (working === true or no closeTime) and phantom 0-size fee settlement rows
  const closedItems = items.filter((item: any) => {
    if (item?.working === true) return false;
    const closeTimeNum = Number(item?.closeTime || 0);
    if (!Number.isFinite(closeTimeNum) || closeTimeNum <= 0) return false;
    const hasAnySize =
      parsePositiveNum(item.closePositionSize, item.maxPositionSize, item.positionSize, item.holdAmount) > 0;
    const hasAnyPrice =
      parsePositiveNum(item.closeOpenPrice, item.entryPrice, item.closePrice) > 0;
    return hasAnySize || hasAnyPrice;
  });

  const formatted = closedItems.map((item: any) => {
    const sym = item.symbol || '';
    const cleanSym = sym.toLowerCase().replace(/[-_]/g, '');
    const posSide = (item.positionSide || 'LONG').toUpperCase() as 'LONG' | 'SHORT';
    const exitSide = posSide === 'LONG' ? 'SELL' : 'BUY';
    const entryOrderSide = posSide === 'LONG' ? 'BUY' : 'SELL';
    const entryPrice = parsePositiveNum(item.closeOpenPrice, item.entryPrice);
    const exitPrice = parsePositiveNum(item.closePrice);
    const grossProfit = parseFloat(item.closeProfit || '0');
    const fee = parseFloat(item.totalFee || '0');
    const fundFee = parseFloat(item.totalFundFee || '0');
    const netProfit = parseFloat((grossProfit + fee + fundFee).toFixed(6));

    const entryTimeMs = Number(item.openTime || item.ctime || item.closeTime || Date.now());
    const exitTimeMs = Number(item.closeTime || item.mtime || item.ctime || Date.now());

    // 1. Match closest valid execution log (within 30 min of entryTimeMs)
    const candidateExecs = execLogs.filter(
      (ex: any) =>
        ex.status !== 'FAILED' &&
        (ex.symbol === sym || toXtSymbol(ex.symbol) === sym || (ex.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym) &&
        (!ex.posSide || String(ex.posSide).toUpperCase() === posSide)
    );
    let matchExec: any = null;
    let bestExecDiff = 30 * 60 * 1000;
    for (const ex of candidateExecs) {
      const exTsRaw = ex.timestamp || ex.time;
      const exTs = exTsRaw ? new Date(exTsRaw).getTime() : 0;
      const diff = Number.isFinite(exTs) && exTs > 0 ? Math.abs(exTs - entryTimeMs) : Infinity;
      if (diff < bestExecDiff) {
        bestExecDiff = diff;
        matchExec = ex;
      }
    }

    // 2. Match closest PostgreSQL live_trades record by symbol + side + closest entry time & entry price (within 90 min)
    const candidateDbs = Array.isArray(allDbTrades)
      ? allDbTrades.filter(
          (t: any) =>
            (t.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
            (!t.pos_side || String(t.pos_side).toUpperCase() === posSide)
        )
      : [];
    let matchDb: any = null;
    let bestDbScore = 90 * 60 * 1000;
    for (const t of candidateDbs) {
      const dbTs = t.created_at ? new Date(t.created_at).getTime() : 0;
      const timeDiff = dbTs > 0 ? Math.abs(dbTs - entryTimeMs) : Infinity;
      if (timeDiff > 90 * 60 * 1000) continue;
      const dbPrice = Number(t.price) || 0;
      const priceRelDiff = (entryPrice > 0 && dbPrice > 0) ? Math.abs(dbPrice - entryPrice) / entryPrice : 0;
      const score = timeDiff + priceRelDiff * 600000;
      if (score < bestDbScore) {
        bestDbScore = score;
        matchDb = t;
      }
    }

    // 3. Match closest XT historical entry order containing triggerStopPrice/triggerProfitPrice
    const candidateOrders = xtOrders.filter(
      (o: any) =>
        (o.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
        (!o.positionSide || String(o.positionSide).toUpperCase() === posSide) &&
        (Number(o.triggerStopPrice) > 0 || Number(o.triggerProfitPrice) > 0)
    );
    let matchOrder: any = null;
    let bestOrderDiff = 15 * 60 * 1000;
    for (const o of candidateOrders) {
      const oTs = Number(o.createdTime || o.updatedTime || 0);
      if (!oTs) continue;
      const diff = Math.abs(oTs - entryTimeMs);
      const isEntryOrder = String(o.orderSide || '').toUpperCase() === entryOrderSide;
      const effectiveScore = diff + (isEntryOrder ? 0 : 120000);
      if (effectiveScore < bestOrderDiff) {
        bestOrderDiff = effectiveScore;
        matchOrder = o;
      }
    }

    // 3b. Fallback filled order matcher (even if order had no TP/SL attached) for volume recovery
    const candidateAnyOrders = xtOrders.filter(
      (o: any) =>
        (o.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
        (!o.positionSide || String(o.positionSide).toUpperCase() === posSide) &&
        parsePositiveNum(o.executedQty, o.origQty) > 0
    );
    let matchAnyOrder: any = matchOrder;
    if (!matchAnyOrder) {
      let bestAnyDiff = 15 * 60 * 1000;
      for (const o of candidateAnyOrders) {
        const oTs = Number(o.createdTime || o.updatedTime || 0);
        if (!oTs) continue;
        const diff = Math.min(Math.abs(oTs - entryTimeMs), Math.abs(oTs - exitTimeMs));
        if (diff < bestAnyDiff) {
          bestAnyDiff = diff;
          matchAnyOrder = o;
        }
      }
    }

    const amount = parsePositiveNum(
      item.closePositionSize,
      item.maxPositionSize,
      item.positionSize,
      item.holdAmount,
      matchExec?.contractQty,
      matchDb?.amount,
      matchAnyOrder?.executedQty,
      matchAnyOrder?.origQty
    );

    // 4. Match closest XT profit/stop entrust within trade window [entryTimeMs - 2m, exitTimeMs + 2m]
    const candidateProfits = xtProfits.filter(
      (p: any) =>
        (p.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym &&
        (!p.positionSide || String(p.positionSide).toUpperCase() === posSide) &&
        (Number(p.triggerStopPrice) > 0 || Number(p.triggerProfitPrice) > 0)
    );
    let matchProfit: any = null;
    let bestProfitDiff = 30 * 60 * 1000;
    for (const p of candidateProfits) {
      const pTs = Number(p.createdTime || p.updatedTime || 0);
      if (!pTs) continue;
      const diff = Math.abs(pTs - entryTimeMs);
      if (pTs >= entryTimeMs - 120000 && pTs <= exitTimeMs + 120000 && diff < bestProfitDiff) {
        bestProfitDiff = diff;
        matchProfit = p;
      }
    }

    const historyTimeframe = matchExec?.timeframe || matchDb?.timeframe || '5m';

    const rawTriggerTp = item.triggerProfitPrice ? parseFloat(item.triggerProfitPrice) : 0;
    const rawTriggerSl = item.triggerStopPrice ? parseFloat(item.triggerStopPrice) : 0;
    const orderTp = matchOrder?.triggerProfitPrice ? parseFloat(matchOrder.triggerProfitPrice) : 0;
    const orderSl = matchOrder?.triggerStopPrice ? parseFloat(matchOrder.triggerStopPrice) : 0;
    const profitTp = matchProfit?.triggerProfitPrice ? parseFloat(matchProfit.triggerProfitPrice) : 0;
    const profitSl = matchProfit?.triggerStopPrice ? parseFloat(matchProfit.triggerStopPrice) : 0;

    const takeProfitPrice =
      (matchExec?.takeProfit && Number(matchExec.takeProfit) > 0 ? Number(matchExec.takeProfit) : undefined) ??
      (rawTriggerTp > 0 ? rawTriggerTp : undefined) ??
      (matchDb?.take_profit && Number(matchDb.take_profit) > 0 ? Number(matchDb.take_profit) : undefined) ??
      (orderTp > 0 ? orderTp : undefined) ??
      (profitTp > 0 ? profitTp : undefined);
    const stopLossPrice =
      (matchExec?.stopLoss && Number(matchExec.stopLoss) > 0 ? Number(matchExec.stopLoss) : undefined) ??
      (rawTriggerSl > 0 ? rawTriggerSl : undefined) ??
      (matchDb?.stop_loss && Number(matchDb.stop_loss) > 0 ? Number(matchDb.stop_loss) : undefined) ??
      (orderSl > 0 ? orderSl : undefined) ??
      (profitSl > 0 ? profitSl : undefined);

    let pnlPercent = 0;
    if (entryPrice > 0 && exitPrice > 0) {
      const dir = posSide === 'LONG' ? 1 : -1;
      const leverage = item.endLeverage || item.startLeverage || 20;
      pnlPercent = ((exitPrice - entryPrice) / entryPrice) * dir * leverage * 100;
    }

    const dateObj = new Date(exitTimeMs);
    const pad = (n: number) => n.toString().padStart(2, '0');
    const timeEn = `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
    const timeFa = dateObj.toLocaleTimeString('fa-IR');

    const slDist = (entryPrice > 0 && stopLossPrice) ? Math.abs(entryPrice - stopLossPrice) : 0;
    const tpDist = (entryPrice > 0 && takeProfitPrice) ? Math.abs(takeProfitPrice - entryPrice) : 0;
    const isHistStopInProfit =
      entryPrice > 0 &&
      stopLossPrice !== undefined &&
      stopLossPrice > 0 &&
      (posSide === 'LONG' ? stopLossPrice >= entryPrice : stopLossPrice <= entryPrice);

    const activeMlForHist = getActiveMlModel();
    const mlHistTargetRR = activeMlForHist.targetRR && activeMlForHist.targetRR > 0
      ? activeMlForHist.targetRR
      : (activeMlForHist.slAtrMult > 0 && activeMlForHist.tpAtrMult > 0 ? activeMlForHist.tpAtrMult / activeMlForHist.slAtrMult : 1.5);
    const mlHistMinSlPct = activeMlForHist.minSlPct ?? 3.0;
    const mlHistBeLockR = activeMlForHist.beLockR ?? 0;

    const savedHistOrigSl = Number(matchDb?.stop_loss || matchExec?.stopLoss || 0);
    const savedHistOrigSlOnLossSide =
      savedHistOrigSl > 0 &&
      entryPrice > 0 &&
      (posSide === 'LONG' ? savedHistOrigSl < entryPrice : savedHistOrigSl > entryPrice);

    const inferredHistOrigSlDist =
      isHistStopInProfit && tpDist > 0 && mlHistTargetRR > 0 ? tpDist / mlHistTargetRR : 0;
    const inferredHistOrigSlPct =
      inferredHistOrigSlDist > 0 && entryPrice > 0 ? (inferredHistOrigSlDist / entryPrice) * 100 : 0;
    const inferredHistBeLockR =
      isHistStopInProfit && inferredHistOrigSlDist > 0 ? slDist / inferredHistOrigSlDist : 0;

    const looksLikeMlHistBe =
      isHistStopInProfit &&
      inferredHistOrigSlDist > 0 &&
      inferredHistOrigSlPct >= Math.max(2.0, mlHistMinSlPct - 0.6) &&
      mlHistBeLockR >= 0 &&
      Math.abs(inferredHistBeLockR - mlHistBeLockR) <= 0.08;

    const effectiveHistSlDist = !isHistStopInProfit
      ? slDist
      : (savedHistOrigSlOnLossSide
          ? Math.abs(entryPrice - savedHistOrigSl)
          : (looksLikeMlHistBe || matchExec?.strategyName === 'strategy_4_ml_zigzag' || matchDb?.strategy_name === 'strategy_4_ml_zigzag'
              ? inferredHistOrigSlDist
              : 0));

    const riskReward = effectiveHistSlDist > 0 && tpDist > 0
      ? parseFloat((tpDist / effectiveHistSlDist).toFixed(2))
      : (matchExec?.riskReward || (matchDb?.risk_reward ? Number(matchDb.risk_reward) : undefined));
    const realizedR = effectiveHistSlDist > 0 && exitPrice > 0
      ? parseFloat(((exitPrice - entryPrice) * (posSide === 'LONG' ? 1 : -1) / effectiveHistSlDist).toFixed(2))
      : undefined;

    const slPctHistory = entryPrice > 0 && effectiveHistSlDist > 0 ? (effectiveHistSlDist / entryPrice) * 100 : 0;
    const inferredStrategyName =
      matchExec?.strategyName ||
      matchDb?.strategy_name ||
      (looksLikeMlHistBe ||
      (riskReward !== undefined &&
      Math.abs(riskReward - mlHistTargetRR) <= 0.12 &&
      slPctHistory >= Math.max(2.0, mlHistMinSlPct - 0.6))
        ? 'strategy_4_ml_zigzag'
        : (serverScannerState.config?.strategyId || 'strategy_2_next_pivot'));

    return {
      id: String(item.id || `xt_pos_${exitTimeMs}`),
      positionId: String(item.id || ''),
      exchange: 'xt',
      symbol: sym,
      timeframe: historyTimeframe,
      side: entryOrderSide,
      positionSide: posSide,
      orderType: String(matchOrder?.orderType || matchExec?.orderType || 'MARKET').toUpperCase(),
      price: entryPrice,
      exitPrice,
      amount,
      status: 'FILLED',
      strategyName: inferredStrategyName,
      takeProfitPrice,
      stopLossPrice,
      isBreakevenLocked: isHistStopInProfit,
      riskReward,
      realizedR,
      realizedPnl: netProfit,
      grossProfit,
      fee,
      fundFee,
      realizedPnlPercent: parseFloat(pnlPercent.toFixed(2)),
      exitTime: timeEn,
      timestamp: timeEn,
      timeEn,
      timeFa,
      rawTimeMs: entryTimeMs,
      entryTimeMs,
      exitTimeMs,
      timestampMs: entryTimeMs,
      time: entryTimeMs,
      closeType: item.force ? 'LIQUIDATION' : 'CLOSED',
    };
  });

  if (xtHistoryResponseCache.size >= 50) {
    const oldest = xtHistoryResponseCache.keys().next().value;
    if (oldest) xtHistoryResponseCache.delete(oldest);
  }
  xtHistoryResponseCache.set(cacheKey, { data: formatted, timestamp: Date.now() });
  return formatted;
}

// XT Closed Position History (With exact realized profit, fees, entry/exit prices directly from exchange engine)
app.get('/api/xt/positions/history', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const rawLimit = String(req.query.limit || '0').toLowerCase();
    const limit = rawLimit === 'all' || rawLimit === '0' ? 2000 : (parseInt(rawLimit, 10) || 2000);
    const formatted = await getEnrichedXtPositionHistory(apiKey, secretKey, limit, req.query.symbol as string | undefined);

    res.json({
      success: true,
      returnCode: 0,
      result: formatted,
      count: formatted.length,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, returnCode: -1, error: error.message, result: [] });
  }
});

// XT Live Trade History Optimal Risk:Reward Analyzer (Tests R:R 1.0 to 3.0 candle-by-candle from entry to SL or 3.0R)
app.post('/api/xt/positions/optimize-rr', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const rawLimit = req.body?.limit;
    const limit = (!rawLimit || Number(rawLimit) <= 0) ? 2000 : Math.min(2000, Math.max(1, parseInt(String(rawLimit), 10) || 2000));
    const step = Number(req.body?.step) === 0.25 ? 0.25 : 0.1;
    const minRR = 1.0;
    const maxRR = 3.0;

    // 1. Fetch ALL real closed trades from XT + DB/Order enrichment
    const trades = await getEnrichedXtPositionHistory(apiKey, secretKey, limit, undefined, true);
    if (!trades || trades.length === 0) {
      return res.json({
        success: true,
        message: 'هیچ معامله بسته‌شده‌ای در تاریخچه صرافی XT یافت نشد.',
        actualStats: {
          totalTrades: 0,
          testedTrades: 0,
          skippedTrades: 0,
          wins: 0,
          losses: 0,
          winRate: 0,
          grossProfit: 0,
          totalFees: 0,
          fundFees: 0,
          netPnl: 0,
          profitFactor: 0,
        },
        optimal: null,
        rrCurve: [],
        tradeDetails: [],
      });
    }

    // Build R:R grid [1.0, ..., 3.0]
    const rrValues: number[] = [];
    for (let r = minRR; r <= maxRR + 1e-6; r += step) {
      rrValues.push(parseFloat(r.toFixed(2)));
    }

    // Load XT symbol contract sizes for fallback sizing if grossProfit == 0
    await getXtSymbolsOpenApiMap().catch(() => {});

    // Separate valid trades (must have entryPrice, stopLossPrice, entryTimeMs) vs skipped
    const validTrades: any[] = [];
    const skippedTrades: any[] = [];
    for (const t of trades) {
      const entryP = Number(t.price) || 0;
      const slP = Number(t.stopLossPrice) || 0;
      const entryMs = Number(t.entryTimeMs) || 0;
      if (entryP > 0 && slP > 0 && Math.abs(entryP - slP) > 0 && entryMs > 0) {
        validTrades.push(t);
      } else {
        skippedTrades.push({
          id: t.id,
          symbol: t.symbol,
          reason: slP <= 0 ? 'فاقد قیمت حد ضرر (SL)' : 'اطلاعات ورود ناقص',
        });
      }
    }

    // Group valid trades by symbol to batch kline downloads cleanly
    const bySymbol = new Map<string, any[]>();
    for (const t of validTrades) {
      const xtSym = toXtSymbol(t.symbol);
      if (!bySymbol.has(xtSym)) bySymbol.set(xtSym, []);
      bySymbol.get(xtSym)!.push(t);
    }

    const nowMs = Date.now();
    const symbolCandlesMap = new Map<string, { resolution: string; candles: CandleData[] }>();
    const symbolEntries = Array.from(bySymbol.entries());

    // Fetch candles with concurrency = 6 using smart resolution based on trade age
    for (let i = 0; i < symbolEntries.length; i += 6) {
      const batch = symbolEntries.slice(i, i + 6);
      await Promise.all(
        batch.map(async ([xtSym, symTrades]) => {
          const minEntryMs = Math.min(...symTrades.map((t) => Number(t.entryTimeMs) || nowMs));
          const ageMinutes = Math.ceil((nowMs - minEntryMs) / 60000);
          let resolution = '1m';
          if (ageMinutes > 30000) {
            resolution = '15m';
          } else if (ageMinutes > 2880) {
            resolution = '5m';
          }
          const startFetchMs = Math.max(0, minEntryMs - 300000);
          const spanBars = Math.ceil((nowMs - startFetchMs) / timeframeToMs(resolution));
          let candles = await fetchXtServerKlines(xtSym, resolution, Math.max(500, spanBars + 100), startFetchMs, nowMs).catch(() => []);

          // Fallback to coarser timeframe if needed
          if ((!candles || candles.length === 0 || (candles[0].time * 1000 > minEntryMs + 300000)) && resolution === '1m') {
            resolution = '5m';
            const bars5m = Math.ceil((nowMs - startFetchMs) / timeframeToMs('5m'));
            const fallbackCandles = await fetchXtServerKlines(xtSym, '5m', Math.max(500, bars5m + 100), startFetchMs, nowMs).catch(() => []);
            if (fallbackCandles && fallbackCandles.length > 0) {
              candles = fallbackCandles;
            }
          }

          symbolCandlesMap.set(xtSym, { resolution, candles: candles || [] });
        })
      );
    }

    // Trace each trade candle-by-candle from entry until SL or R:R = 3.0
    interface TracedTrade {
      trade: any;
      maxFavorableR: number;
      hitSl: boolean;
      slHitTimeMs: number | null;
      reachedMaxRR: boolean;
      unfinishedAtNow: boolean;
      oneRUsd: number;
      effectiveCoinQty: number;
      actualFeeRate: number;
      actualAbsFee: number;
      actualFundFee: number;
      actualNetPnl: number;
      actualGrossPnl: number;
      actualRealizedR: number;
      candleResolutionUsed: string;
      candlesScanned: number;
      latestClosePrice: number;
    }

    const tracedTrades: TracedTrade[] = [];

    for (const t of validTrades) {
      const xtSym = toXtSymbol(t.symbol);
      const posSide = (t.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const dir = posSide === 'LONG' ? 1 : -1;
      const entryPrice = Number(t.price);
      const exitPrice = Number(t.exitPrice) || entryPrice;
      const slPrice = Number(t.stopLossPrice);
      const riskDist = Math.abs(entryPrice - slPrice);
      const entryMs = Number(t.entryTimeMs);
      const exitMs = Number(t.exitTimeMs) || entryMs;
      const entrySec = Math.floor(entryMs / 1000);
      const exitSec = Math.floor(exitMs / 1000);

      const actualGrossPnl = Number(t.grossProfit) || 0;
      const actualAbsFee = Math.abs(Number(t.fee) || 0);
      const actualFundFee = Number(t.fundFee) || 0;
      const actualNetPnl = Number(t.realizedPnl) || (actualGrossPnl - actualAbsFee + actualFundFee);
      const actualRealizedR = exitPrice > 0 && riskDist > 0 ? ((exitPrice - entryPrice) * dir) / riskDist : 0;

      // Derive exact coin qty & 1R USDT value from actual exchange grossProfit when available
      let effectiveCoinQty = 0;
      if (Math.abs(exitPrice - entryPrice) > 1e-12 && Math.abs(actualGrossPnl) > 1e-9) {
        effectiveCoinQty = Math.abs(actualGrossPnl / (exitPrice - entryPrice));
      } else {
        const meta = getXtSymbolMeta(xtSym);
        const contractSize = meta?.contractSize || 1;
        effectiveCoinQty = (Number(t.amount) || 0) * contractSize;
      }
      const oneRUsd = riskDist * effectiveCoinQty;

      // Exact round-trip fee rate on this real trade
      const actualTotalNotional = effectiveCoinQty * (entryPrice + (exitPrice > 0 ? exitPrice : entryPrice));
      const actualFeeRate = actualTotalNotional > 0 && actualAbsFee > 0 ? actualAbsFee / actualTotalNotional : 0.0006;

      const candleBundle = symbolCandlesMap.get(xtSym) || { resolution: '1m', candles: [] };
      const allCandles = candleBundle.candles;
      const tfSec = Math.max(60, Math.floor(timeframeToMs(candleBundle.resolution) / 1000));

      // Ground truth from exchange:
      // Did the trade actually close in profit/breakeven before hitting SL in reality?
      const wasRealProfitExit = actualGrossPnl > 0 && actualRealizedR > 0.05;
      // Did the trade actually hit SL (or close in loss near/beyond SL)?
      const wasRealStopLoss = actualGrossPnl < 0 && actualRealizedR <= -0.85;

      let maxFavorableR = wasRealProfitExit ? Math.min(maxRR, Math.max(0, actualRealizedR)) : 0;
      let hitSl = false;
      let slHitTimeMs: number | null = null;
      let reachedMaxRR = maxFavorableR >= maxRR;
      let candlesScanned = 0;
      let latestClosePrice = exitPrice;

      // Filter candles starting strictly from the first candle opening at or after entryTimeMs
      const relevantCandles = allCandles.filter((c) => c.time >= entrySec);
      if (relevantCandles.length > 0) {
        latestClosePrice = relevantCandles[relevantCandles.length - 1].close;
      }

      if (!reachedMaxRR) {
        for (const c of relevantCandles) {
          candlesScanned++;
          const isBeforeRealExit = c.time + tfSec <= exitSec;

          // If this trade ACTUALLY stopped out in real life, do not scan past real exitTime
          if (wasRealStopLoss && c.time > exitSec) {
            break;
          }

          const favPrice = dir === 1 ? c.high : c.low;
          const advPrice = dir === 1 ? c.low : c.high;
          const candleFavR = ((favPrice - entryPrice) * dir) / riskDist;
          const slTouchedInCandle = dir === 1 ? advPrice <= slPrice : advPrice >= slPrice;

          // Conservative SL check (do not falsely stop out a real winning trade before its real exchange exit time)
          const canTriggerSl = !wasRealProfitExit || !isBeforeRealExit;

          if (canTriggerSl && slTouchedInCandle) {
            hitSl = true;
            slHitTimeMs = c.time * 1000;
            break;
          }

          if (candleFavR > maxFavorableR) {
            maxFavorableR = Math.min(maxRR, candleFavR);
          }

          if (maxFavorableR >= maxRR) {
            maxFavorableR = maxRR;
            reachedMaxRR = true;
            break;
          }
        }
      }

      // If the real trade hit SL in exchange history, ensure simulation honors SL hit
      if (wasRealStopLoss && !reachedMaxRR) {
        hitSl = true;
        if (!slHitTimeMs) slHitTimeMs = exitMs;
      }

      const unfinishedAtNow = !hitSl && !reachedMaxRR;

      tracedTrades.push({
        trade: t,
        maxFavorableR: parseFloat(maxFavorableR.toFixed(3)),
        hitSl,
        slHitTimeMs,
        reachedMaxRR,
        unfinishedAtNow,
        oneRUsd,
        effectiveCoinQty,
        actualFeeRate,
        actualAbsFee,
        actualFundFee,
        actualNetPnl,
        actualGrossPnl,
        actualRealizedR: parseFloat(actualRealizedR.toFixed(2)),
        candleResolutionUsed: candleBundle.resolution,
        candlesScanned,
        latestClosePrice,
      });
    }

    // Actual baseline stats across valid tested trades
    let actWins = 0;
    let actLosses = 0;
    let actGross = 0;
    let actFees = 0;
    let actFundFees = 0;
    let actNet = 0;
    let actWinGross = 0;
    let actLossGross = 0;

    for (const tr of tracedTrades) {
      if (tr.actualNetPnl >= 0) {
        actWins++;
        actWinGross += tr.actualNetPnl;
      } else {
        actLosses++;
        actLossGross += Math.abs(tr.actualNetPnl);
      }
      actGross += tr.actualGrossPnl;
      actFees += tr.actualAbsFee;
      actFundFees += tr.actualFundFee;
      actNet += tr.actualNetPnl;
    }

    const actualStats = {
      totalTrades: trades.length,
      testedTrades: tracedTrades.length,
      skippedTrades: skippedTrades.length,
      skippedDetails: skippedTrades,
      wins: actWins,
      losses: actLosses,
      winRate: tracedTrades.length > 0 ? parseFloat(((actWins / tracedTrades.length) * 100).toFixed(2)) : 0,
      grossProfit: parseFloat(actGross.toFixed(4)),
      totalFees: parseFloat(actFees.toFixed(4)),
      fundFees: parseFloat(actFundFees.toFixed(4)),
      netPnl: parseFloat(actNet.toFixed(4)),
      profitFactor: actLossGross > 0 ? parseFloat((actWinGross / actLossGross).toFixed(2)) : (actWinGross > 0 ? 99 : 0),
    };

    const simulateTradeAtRR = (tr: TracedTrade, rr: number) => {
      const entryPrice = Number(tr.trade.price);
      const slPrice = Number(tr.trade.stopLossPrice);
      const posSide = (tr.trade.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const dir = posSide === 'LONG' ? 1 : -1;
      const riskDist = Math.abs(entryPrice - slPrice);
      const tpPrice = entryPrice + dir * rr * riskDist;

      // Case 1: Price reached this R:R target BEFORE hitting SL!
      if (tr.maxFavorableR >= rr - 1e-6) {
        const gross = rr * tr.oneRUsd;
        const simFee = tr.effectiveCoinQty * (entryPrice + tpPrice) * tr.actualFeeRate;
        const net = gross - simFee + tr.actualFundFee;
        return {
          status: 'WIN' as const,
          exitPrice: tpPrice,
          grossPnl: parseFloat(gross.toFixed(6)),
          fee: parseFloat(simFee.toFixed(6)),
          netPnl: parseFloat(net.toFixed(6)),
        };
      }

      // Case 2: Hit SL before reaching target R:R
      if (tr.hitSl) {
        // If trade actually exited at SL in reality, keep exact real SL slippage & exact fee
        if (tr.actualGrossPnl < 0 && tr.actualRealizedR <= -0.85) {
          return {
            status: 'LOSS' as const,
            exitPrice: Number(tr.trade.exitPrice) || slPrice,
            grossPnl: parseFloat(tr.actualGrossPnl.toFixed(6)),
            fee: parseFloat(tr.actualAbsFee.toFixed(6)),
            netPnl: parseFloat(tr.actualNetPnl.toFixed(6)),
          };
        }
        const gross = -tr.oneRUsd;
        const simFee = tr.effectiveCoinQty * (entryPrice + slPrice) * tr.actualFeeRate;
        const net = gross - simFee + tr.actualFundFee;
        return {
          status: 'LOSS' as const,
          exitPrice: slPrice,
          grossPnl: parseFloat(gross.toFixed(6)),
          fee: parseFloat(simFee.toFixed(6)),
          netPnl: parseFloat(net.toFixed(6)),
        };
      }

      // Case 3: Neither target nor SL reached up to current time (still running if target were extended)
      const markPrice = tr.latestClosePrice > 0 ? tr.latestClosePrice : Number(tr.trade.exitPrice) || entryPrice;
      const gross = (markPrice - entryPrice) * dir * tr.effectiveCoinQty;
      const simFee = tr.effectiveCoinQty * (entryPrice + markPrice) * tr.actualFeeRate;
      const net = gross - simFee + tr.actualFundFee;
      return {
        status: 'OPEN' as const,
        exitPrice: markPrice,
        grossPnl: parseFloat(gross.toFixed(6)),
        fee: parseFloat(simFee.toFixed(6)),
        netPnl: parseFloat(net.toFixed(6)),
      };
    };

    const rrCurve = rrValues.map((rr) => {
      let wins = 0;
      let losses = 0;
      let openCount = 0;
      let grossProfit = 0;
      let totalFees = 0;
      let netPnl = 0;
      let winNetSum = 0;
      let lossNetSum = 0;
      let peak = 0;
      let curEquity = 0;
      let maxDrawdown = 0;

      // Chronological equity order for drawdown calculation
      const chronoTrades = [...tracedTrades].sort(
        (a, b) => Number(a.trade.entryTimeMs) - Number(b.trade.entryTimeMs)
      );

      for (const tr of chronoTrades) {
        const sim = simulateTradeAtRR(tr, rr);
        if (sim.status === 'WIN') wins++;
        else if (sim.status === 'LOSS') losses++;
        else openCount++;

        if (sim.netPnl >= 0) winNetSum += sim.netPnl;
        else lossNetSum += Math.abs(sim.netPnl);

        grossProfit += sim.grossPnl;
        totalFees += sim.fee;
        netPnl += sim.netPnl;

        curEquity += sim.netPnl;
        if (curEquity > peak) peak = curEquity;
        const dd = peak - curEquity;
        if (dd > maxDrawdown) maxDrawdown = dd;
      }

      const closedCount = wins + losses;
      const winRate = closedCount > 0 ? parseFloat(((wins / closedCount) * 100).toFixed(2)) : 0;
      const profitFactor = lossNetSum > 0 ? parseFloat((winNetSum / lossNetSum).toFixed(2)) : (winNetSum > 0 ? 99 : 0);
      const improvementVsActual = parseFloat((netPnl - actualStats.netPnl).toFixed(4));

      return {
        rr,
        wins,
        losses,
        openCount,
        winRate,
        grossProfit: parseFloat(grossProfit.toFixed(4)),
        totalFees: parseFloat(totalFees.toFixed(4)),
        netPnl: parseFloat(netPnl.toFixed(4)),
        profitFactor,
        maxDrawdown: parseFloat(maxDrawdown.toFixed(4)),
        improvementVsActual,
      };
    });

    // Pick optimal R:R with highest Net PnL (tie-breaker: higher Profit Factor, higher Win Rate)
    const sortedCurve = [...rrCurve].sort((a, b) => {
      if (Math.abs(b.netPnl - a.netPnl) > 0.0001) return b.netPnl - a.netPnl;
      if (Math.abs(b.profitFactor - a.profitFactor) > 0.01) return b.profitFactor - a.profitFactor;
      return b.winRate - a.winRate;
    });
    const optimal = sortedCurve[0] || null;

    const tradeDetails = tracedTrades.map((tr) => {
      const simAtOptimal = optimal ? simulateTradeAtRR(tr, optimal.rr) : null;
      return {
        id: tr.trade.id,
        symbol: tr.trade.symbol,
        timeframe: tr.trade.timeframe,
        positionSide: tr.trade.positionSide,
        entryTimeMs: tr.trade.entryTimeMs,
        exitTimeMs: tr.trade.exitTimeMs,
        timeEn: tr.trade.timeEn,
        entryPrice: Number(tr.trade.price),
        stopLossPrice: Number(tr.trade.stopLossPrice),
        actualTakeProfit: tr.trade.takeProfitPrice ? Number(tr.trade.takeProfitPrice) : undefined,
        actualExitPrice: Number(tr.trade.exitPrice),
        actualRealizedR: tr.actualRealizedR,
        actualNetPnl: parseFloat(tr.actualNetPnl.toFixed(4)),
        actualFee: parseFloat(tr.actualAbsFee.toFixed(4)),
        maxFavorableR: tr.maxFavorableR,
        hitSl: tr.hitSl,
        slHitTimeMs: tr.slHitTimeMs,
        unfinishedAtNow: tr.unfinishedAtNow,
        oneRUsd: parseFloat(tr.oneRUsd.toFixed(4)),
        candleResolutionUsed: tr.candleResolutionUsed,
        candlesScanned: tr.candlesScanned,
        simAtOptimal,
      };
    });

    res.json({
      success: true,
      actualStats,
      optimal,
      rrCurve,
      tradeDetails,
    });
  } catch (error: any) {
    console.error('[Optimize Live R:R Error]:', error);
    res.status(500).json({ success: false, error: error.message || 'خطا در تحلیل بهینه R:R تاریخچه معاملات' });
  }
});

// XT Create Order (with SL/TP support)
app.post('/api/xt/order/create', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const {
      symbol,
      orderSide,
      orderType = 'MARKET',
      positionSide,
      amount,
      price,
      triggerProfitPrice,
      triggerStopPrice,
      clientOrderId,
    } = req.body;

    const xtSymbol = toXtSymbol(symbol || 'btc_usdt');

    const orderPayload: any = {
      orderSide,
      orderType,
      origQty: amount,
      positionSide,
      symbol: xtSymbol,
    };

    if (xtSymbolsMetaCache.size === 0) {
      await getXtSymbolsOpenApiMap().catch(() => null);
    }
    const symMeta = getXtSymbolMeta(xtSymbol);

    if (price && Number(price) > 0) orderPayload.price = quantizeXtPrice(Number(price), symMeta);
    if (triggerProfitPrice && Number(triggerProfitPrice) > 0) {
      orderPayload.triggerProfitPrice = quantizeXtPrice(Number(triggerProfitPrice), symMeta);
    }
    if (triggerStopPrice && Number(triggerStopPrice) > 0) {
      orderPayload.triggerStopPrice = quantizeXtPrice(Number(triggerStopPrice), symMeta);
    }
    if (clientOrderId) orderPayload.clientOrderId = clientOrderId;

    let data = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', orderPayload, apiKey, secretKey);

    if (data && data.returnCode !== 0 && (orderPayload.triggerProfitPrice || orderPayload.triggerStopPrice)) {
      const errMsg = (data.msgInfo || data.msg || '').toLowerCase();
      if (errMsg.includes('triger') || errMsg.includes('trigger') || errMsg.includes('stop') || errMsg.includes('price')) {
        delete orderPayload.triggerProfitPrice;
        delete orderPayload.triggerStopPrice;
        data = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', orderPayload, apiKey, secretKey);
      }
    }

    if (data && data.returnCode === 0) {
      const realOrderId = data.result?.orderId || (typeof data.result === 'string' || typeof data.result === 'number' ? String(data.result) : null);
      const tf = req.body.timeframe || '5m';
      recordLiveTradeInDb({
        id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        orderId: realOrderId,
        userId: req.body.userId || 'amir',
        exchange: 'xt',
        symbol: xtSymbol,
        timeframe: tf,
        side: orderSide,
        posSide: positionSide,
        price: Number(price) || 0,
        amount: Number(amount) || 0,
        status: 'ACTIVE',
        stopLoss: triggerStopPrice ? Number(triggerStopPrice) : null,
        takeProfit: triggerProfitPrice ? Number(triggerProfitPrice) : null,
        strategyName: req.body.strategyName || 'manual_ui',
        payloadJson: JSON.stringify(orderPayload),
        responseJson: JSON.stringify(data),
      }).catch((dbErr) => console.error('[DB] Error saving manual trade:', dbErr.message));
    }

    res.json(data);
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, msgInfo: error.message, error: error.message });
  }
});

// XT Cancel Order
app.post('/api/xt/order/cancel', async (req, res) => {
  try {
    const apiKey = (req.headers['x-api-key'] as string) || DEFAULT_XT_API_KEY;
    const secretKey = (req.headers['x-secret-key'] as string) || DEFAULT_XT_SECRET_KEY;
    const { orderId } = req.body;
    const data = await requestXtApi('POST', '/future/trade/v1/order/cancel', 'application/json', { orderId }, apiKey, secretKey);
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ returnCode: -1, msgInfo: error.message, error: error.message });
  }
});

// XT Public Tickers
app.get('/api/xt/tickers', async (_req, res) => {
  try {
    const pairs = await fetchXtServerPairs();
    res.json({ success: true, result: pairs });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message, result: [] });
  }
});

// =========================================================================
// SERVER-SIDE API ROUTES (/api/market/*)
// =========================================================================

// 1. Get market pairs (>700 pairs with market cap / volume > 1M)
app.get('/api/market/pairs', async (req, res) => {
  try {
    const exchange = (req.query.exchange as string) || 'binance';
    if (exchange === 'xt') {
      const pairs = await fetchXtServerPairs();
      const apiSupportedCount = pairs.filter((p) => p.isApiSupported !== false).length;
      const unsupportedOpenApiCount = pairs.filter((p) => p.isApiSupported === false).length;
      return res.json({
        success: true,
        exchange: 'xt',
        pairs,
        count: pairs.length,
        apiSupportedCount,
        unsupportedOpenApiCount,
      });
    }

    const universe = (req.query.universe as any) || (req.query.isFutures === 'false' ? 'spot' : 'all_market');
    const limit = parseInt((req.query.limit as string) || '1500', 10);
    const minVol = parseInt((req.query.minVolume as string) || '1000000', 10);

    const pairs = await fetchServerPairs(universe, limit, minVol);
    res.json({ success: true, exchange: 'binance', pairs, count: pairs.length });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2. Fast single symbol klines & candles (supporting Binance & XT.COM up to 5,000 candles with date range)
app.get(['/api/market/klines', '/api/market/candles', '/api/klines'], async (req, res) => {
  try {
    const exchange = (req.query.exchange as string) || 'binance';
    const symbol = (req.query.symbol as string) || (exchange === 'xt' ? 'btc_usdt' : 'BTCUSDT');
    const timeframe = (req.query.timeframe as string) || (req.query.interval as string) || '5m';
    const limit = parseInt((req.query.limit as string) || '5000', 10);
    const startTime = req.query.startTime ? parseInt(req.query.startTime as string, 10) : undefined;
    const endTime = req.query.endTime ? parseInt(req.query.endTime as string, 10) : undefined;

    if (exchange === 'xt') {
      const candles = await fetchXtServerKlines(symbol, timeframe, limit, startTime, endTime);
      return res.json({ success: true, exchange: 'xt', symbol, timeframe, candles, count: candles.length });
    }

    const isFutures = req.query.isFutures !== 'false';
    const candles = await fetchServerKlines(symbol, timeframe, limit, isFutures, startTime, endTime);
    res.json({ success: true, exchange: 'binance', symbol, timeframe, candles, count: candles.length });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.05 High-Speed Parallel Batch Klines Fetcher (Fetches multiple symbols concurrently server-side)
app.post('/api/market/batch-klines', async (req, res) => {
  try {
    const {
      symbols = [],
      timeframe = '5m',
      limit = 5000,
      isFutures = true,
      exchange = 'binance',
    } = req.body || {};

    if (!Array.isArray(symbols) || symbols.length === 0) {
      return res.json({ success: true, count: 0, results: {} });
    }

    const results: Record<string, CandleData[]> = {};
    const queue = [...symbols];

    const serverWorker = async () => {
      while (queue.length > 0) {
        const sym = queue.shift();
        if (!sym) break;
        try {
          if (exchange === 'xt') {
            const candles = await fetchXtServerKlines(sym, timeframe, limit);
            if (candles.length >= 50) results[sym] = candles;
          } else {
            const candles = await fetchServerKlines(sym, timeframe, limit, isFutures);
            if (candles.length >= 50) results[sym] = candles;
          }
        } catch {}
      }
    };

    // Concurrency on server side
    const concurrency = Math.min(6, symbols.length);
    await Promise.all(Array.from({ length: concurrency }, () => serverWorker()));

    res.json({ success: true, count: Object.keys(results).length, results });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.1 24h Ticker Proxy (Server-side fetch prevents browser geo-blocking)
app.get('/api/market/ticker', async (req, res) => {
  try {
    const symbol = ((req.query.symbol as string) || 'BTCUSDT').toUpperCase();
    const exchange = (req.query.exchange as string) || 'binance';

    if (exchange === 'xt') {
      const xtSym = toXtSymbol(symbol);
      const tickerRes = await fetch(`https://${XT_FAPI_HOST}/future/market/v1/public/q/ticker?symbol=${xtSym}`);
      const data = await tickerRes.json();
      if (data?.result) {
        return res.json({
          symbol,
          lastPrice: parseFloat(data.result.c || data.result.p || '0'),
          priceChange: parseFloat(data.result.cr || '0'),
          priceChangePercent: parseFloat(data.result.cr || '0') * 100,
          highPrice: parseFloat(data.result.h || '0'),
          lowPrice: parseFloat(data.result.l || '0'),
          volume: parseFloat(data.result.v || '0'),
          quoteVolume: parseFloat(data.result.a || '0'),
        });
      }
    }

    const isFutures = req.query.isFutures !== 'false';
    const baseUrl = isFutures ? 'https://fapi.binance.com' : 'https://api.binance.com';
    const tickerRes = await fetch(`${baseUrl}/${isFutures ? 'fapi/v1' : 'api/v3'}/ticker/24hr?symbol=${symbol}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (tickerRes.ok) {
      const data = await tickerRes.json();
      return res.json({
        symbol: data.symbol,
        lastPrice: parseFloat(data.lastPrice || '0'),
        priceChange: parseFloat(data.priceChange || '0'),
        priceChangePercent: parseFloat(data.priceChangePercent || '0'),
        highPrice: parseFloat(data.highPrice || '0'),
        lowPrice: parseFloat(data.lowPrice || '0'),
        volume: parseFloat(data.volume || '0'),
        quoteVolume: parseFloat(data.quoteVolume || '0'),
      });
    }

    res.status(502).json({ error: 'Failed to fetch ticker from exchange' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 2.2 Recent Trades Proxy (Server-side fetch)
app.get('/api/market/recent-trades', async (req, res) => {
  try {
    const symbol = ((req.query.symbol as string) || 'BTCUSDT').toUpperCase();
    const limit = parseInt((req.query.limit as string) || '20', 10);
    const futRes = await fetch(`https://fapi.binance.com/fapi/v1/trades?symbol=${symbol}&limit=${limit}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (futRes.ok) {
      return res.json(await futRes.json());
    }
    const spotRes = await fetch(`https://api.binance.com/api/v3/trades?symbol=${symbol}&limit=${limit}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (spotRes.ok) {
      return res.json(await spotRes.json());
    }
    res.json([]);
  } catch {
    res.json([]);
  }
});

// 3. Server-Side Complete Market Parallel Download into Server Buffer & Remote PostgreSQL
app.post('/api/market/server-scan-download', async (req, res) => {
  const {
    timeframe = '5m',
    candleHistoryLimit = 5000,
    universe = 'all_market',
    isFutures = true,
    maxSymbols = 1200,
    minVolumeUsd = 1000000,
    autoSaveCloudSql = true,
    userId = 'amir',
  } = req.body || {};

  try {
    serverBufferMetadata.isDownloading = true;
    serverBufferMetadata.timeframe = timeframe;
    serverBufferMetadata.universe = universe;
    serverBufferMetadata.isFutures = isFutures;
    serverBufferMetadata.rateLimitPacingActive = false;
    serverBufferMetadata.statusMessage = 'در حال دریافت لیست ارزهای فعال...';

    // Fetch target pairs server-side (no 80 cap, fetches all >700 pairs!)
    const targetUniverse = universe === 'spot' ? 'spot' : universe === 'futures' ? 'futures' : 'all_market';
    const targetPairs = await fetchServerPairs(targetUniverse, maxSymbols, minVolumeUsd);
    const total = targetPairs.length;

    serverBufferMetadata.downloadProgress = {
      current: 0,
      total,
      percent: 0,
      currentSymbol: 'شروع دانلود موازی با کنترل ترافیک و فاصله‌گذاری...',
    };

    // Parallel Worker Pool with Concurrency = 3 and Pacing to respect Rate Limits
    const CONCURRENCY = 3;
    const queue = [...targetPairs];
    let completed = 0;
    const results: ServerCandleEntry[] = [];

    // Clear server buffer for new clean dataset
    SERVER_CANDLE_BUFFER.clear();

    const worker = async () => {
      while (queue.length > 0) {
        const pair = queue.shift();
        if (!pair) break;

        try {
          serverBufferMetadata.downloadProgress.currentSymbol = pair.symbol;
          const candles = await fetchServerKlines(pair.symbol, timeframe, candleHistoryLimit, isFutures);
          if (candles.length >= 50) {
            const entry: ServerCandleEntry = { pair, candles, timeframe };
            SERVER_CANDLE_BUFFER.set(pair.symbol, entry);
            results.push(entry);
          }
        } catch (e) {
          console.warn(`Worker error fetching ${pair.symbol}:`, e);
        } finally {
          completed++;
          serverBufferMetadata.downloadProgress.current = completed;
          serverBufferMetadata.downloadProgress.percent = Math.round((completed / total) * 100);
        }

        // Inter-task pacing pause per worker to stay well below API rate limits
        await sleep(120);
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    // Calculate metadata
    const totalCandles = results.reduce((sum, r) => sum + r.candles.length, 0);
    const rawBytes = totalCandles * 65;
    let sizeFormatted = `${rawBytes} B`;
    if (rawBytes >= 1024 * 1024) sizeFormatted = `${(rawBytes / (1024 * 1024)).toFixed(2)} MB`;
    else if (rawBytes >= 1024) sizeFormatted = `${(rawBytes / 1024).toFixed(1)} KB`;

    serverBufferMetadata = {
      timeframe,
      universe,
      isFutures,
      updatedAt: new Date().toISOString(),
      totalSymbols: results.length,
      totalCandles,
      dataSizeBytes: rawBytes,
      dataSizeFormatted: sizeFormatted,
      isDownloading: false,
      rateLimitPacingActive: false,
      statusMessage: 'دانلود کامل شد',
      downloadProgress: {
        current: total,
        total,
        percent: 100,
        currentSymbol: 'تکمیل شد',
      },
    };

    // Auto-save to local disk cache AND remote PostgreSQL (if available) as temporary live dataset
    if (autoSaveCloudSql && results.length > 0) {
      const tempId = `temp_${userId}_${timeframe}`;
      const chunkItemsList: { chunkIndex: number; items: any[] }[] = [];
      const CHUNK_SIZE = 5;
      for (let i = 0; i < results.length; i += CHUNK_SIZE) {
        const slice = results.slice(i, i + CHUNK_SIZE);
        const items = slice.map((e) => ({
          symbol: e.pair.symbol,
          baseAsset: e.pair.baseAsset,
          quoteAsset: e.pair.quoteAsset,
          timeframe: e.timeframe,
          tuples: e.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]),
        }));
        const cIdx = Math.floor(i / CHUNK_SIZE);
        chunkItemsList.push({ chunkIndex: cIdx, items });
        writeLocalDatasetChunk(tempId, cIdx, items);
      }
      finalizeLocalDatasetCompleteFlag(tempId, chunkItemsList.length);
      upsertLocalDatasetMeta({
        id: tempId,
        name: `پیش‌نویس موقت اسکن اخیر (${timeframe})`,
        user_id: userId,
        exchange: 'xt',
        timeframe,
        symbol_count: results.length,
        total_candles: totalCandles,
        symbols_list: JSON.stringify(results.map((r) => r.pair.symbol)),
        data_size_bytes: rawBytes,
        data_size_formatted: sizeFormatted,
        status: 'COMPLETED',
        is_temporary: true,
        chunk_count: chunkItemsList.length,
      });

      try {
        const initRes = await ensureDatabaseInitialized();
        if (initRes.success) {
          const { db } = await import('./src/db/index.ts');
          const { candleDatasets, candleChunks } = await import('./src/db/schema.ts');
          const { eq } = await import('drizzle-orm');

          await db.delete(candleChunks).where(eq(candleChunks.datasetId, tempId)).catch(() => {});
          await db.delete(candleDatasets).where(eq(candleDatasets.id, tempId)).catch(() => {});

          await (db.insert(candleDatasets) as any).values({
            id: tempId,
            name: `پیش‌نویس موقت اسکن اخیر (${timeframe})`,
            userId,
            timeframe,
            exchange: 'xt',
            symbolCount: results.length,
            totalCandles,
            symbolsList: JSON.stringify(results.map((r) => r.pair.symbol)),
            dataSizeBytes: rawBytes,
            dataSizeFormatted: sizeFormatted,
            isTemporary: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          });

          for (const ch of chunkItemsList) {
            await (db.insert(candleChunks) as any).values({
              datasetId: tempId,
              chunkIndex: ch.chunkIndex,
              itemsJson: JSON.stringify(ch.items),
              createdAt: new Date(),
            });
          }
          console.log(`Auto-saved ${results.length} symbols (${totalCandles} candles) to PostgreSQL & local cache as ${tempId}`);
        }
      } catch (sqlErr) {
        console.warn('Auto-saved to local cache; remote PostgreSQL skipped:', (sqlErr as any)?.message || sqlErr);
      }
    }

    res.json({
      success: true,
      metadata: serverBufferMetadata,
      entries: results,
      count: results.length,
    });
  } catch (error: any) {
    serverBufferMetadata.isDownloading = false;
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4. Get Current Server Buffer Status & Metadata
app.get('/api/market/server-buffer-status', (req, res) => {
  res.json({
    success: true,
    metadata: serverBufferMetadata,
    cachedSymbolsCount: SERVER_CANDLE_BUFFER.size,
    symbols: Array.from(SERVER_CANDLE_BUFFER.keys()),
  });
});

// 5. Get Full Server Buffer Data
app.get('/api/market/server-buffer-data', (req, res) => {
  const entries = Array.from(SERVER_CANDLE_BUFFER.values());
  res.json({
    success: true,
    metadata: serverBufferMetadata,
    entries,
    count: entries.length,
  });
});

// =========================================================================
// POSTGRESQL PERSISTENCE & HEALTH ROUTES (/api/cloudsql/*)
// =========================================================================

// 0. Remote PostgreSQL Status & Storage Capacity Diagnostics
app.get('/api/cloudsql/status', async (req, res) => {
  try {
    const { createPool, getActiveDbHostPort } = await import('./src/db/index.ts');
    const { host, port, fallbackWarning } = getActiveDbHostPort();
    const serverHost = `${host}:${port}`;

    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.json({
        success: false,
        connected: false,
        serverHost,
        ...(fallbackWarning ? { fallbackWarning } : {}),
        error: initRes.error || 'دیتابیس PostgreSQL در دسترس نیست',
      });
    }

    const pool = createPool();

    // Query DB size and counts
    const dbSizeRes = await pool.query(
      'SELECT pg_size_pretty(pg_database_size(current_database())) as size, pg_database_size(current_database()) as bytes'
    );
    const dbInfoRes = await pool.query('SELECT current_database() as db_name, current_user as db_user');
    const datasetsCountRes = await pool.query('SELECT COUNT(*) as count FROM candle_datasets');
    const chunksCountRes = await pool.query('SELECT COUNT(*) as count FROM candle_chunks');
    const totalCandlesRes = await pool.query('SELECT COALESCE(SUM(total_candles), 0) as total FROM candle_datasets');

    const dbSize = dbSizeRes.rows[0]?.size || '0 B';
    const dbSizeBytes = parseInt(dbSizeRes.rows[0]?.bytes || '0', 10);
    const currentDbName = dbInfoRes.rows[0]?.db_name || 'crypto_strategy_lab';
    const currentDbUser = dbInfoRes.rows[0]?.db_user || 'admin';
    const datasetCount = parseInt(datasetsCountRes.rows[0]?.count || '0', 10);
    const chunkCount = parseInt(chunksCountRes.rows[0]?.count || '0', 10);
    const totalCandlesStored = parseInt(totalCandlesRes.rows[0]?.total || '0', 10);

    res.json({
      success: true,
      connected: true,
      serverHost,
      ...(fallbackWarning ? { fallbackWarning } : {}),
      databaseName: currentDbName,
      databaseUser: currentDbUser,
      dbSize,
      dbSizeBytes,
      datasetCount,
      chunkCount,
      totalCandlesStored,
      hasAdequateSpace: true,
      spaceNote: `دیتابیس سرور PostgreSQL اختصاصی (${serverHost}) کاملاً متصل و پایدار است.`,
    });
  } catch (error: any) {
    console.warn('[Remote PostgreSQL] status check warning:', error?.message || error);
    res.json({
      success: false,
      connected: false,
      error: error?.message || 'PostgreSQL connection unavailable',
    });
  }
});

// 1. Save Candle Dataset to Remote PostgreSQL and/or Local Cache
app.post('/api/cloudsql/save-dataset', async (req, res) => {
  try {
    const {
      name,
      userId = 'amir',
      timeframe = '5m',
      isTemporary = false,
      datasetId: customId,
    } = req.body || {};

    let entries = Array.from(SERVER_CANDLE_BUFFER.values());
    const sourceDatasetId = customId || serverBacktestState.datasetId;
    const initRes = await ensureDatabaseInitialized();

    if (entries.length === 0 && sourceDatasetId) {
      let src: any = null;
      if (initRes.success) {
        try {
          const srcRes = await pool.query(`SELECT * FROM candle_datasets WHERE id = $1 LIMIT 1;`, [sourceDatasetId]);
          if (srcRes.rows.length > 0) src = srcRes.rows[0];
        } catch {}
      }
      if (!src) {
        src = listLocalDatasets().find((d) => d.id === sourceDatasetId) || null;
      }

      if (src) {
        const newId = `saved_ds_${Date.now()}`;
        const localChunks = readLocalDatasetChunks(sourceDatasetId);
        if (localChunks.length > 0) {
          for (const ch of localChunks) {
            writeLocalDatasetChunk(newId, ch.chunkIndex, ch.items);
          }
          finalizeLocalDatasetCompleteFlag(newId, localChunks.length);
        }
        upsertLocalDatasetMeta({
          ...src,
          id: newId,
          name: name || src.name,
          user_id: userId,
          is_temporary: false,
          status: 'COMPLETED',
        });

        if (initRes.success) {
          try {
            await pool.query(
              `INSERT INTO candle_datasets (id, name, user_id, timeframe, exchange, start_time, end_time, symbol_count, total_candles, symbols_list, data_size_bytes, data_size_formatted, status, is_temporary, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'COMPLETED', false, NOW(), NOW());`,
              [newId, name, userId, src.timeframe, src.exchange || 'xt', src.start_time || 0, src.end_time || 0, src.symbol_count, src.total_candles, src.symbols_list, src.data_size_bytes, src.data_size_formatted]
            );
            await pool.query(
              `INSERT INTO candle_chunks (dataset_id, chunk_index, items_json, created_at)
               SELECT $1, chunk_index, items_json, NOW() FROM candle_chunks WHERE dataset_id = $2;`,
              [newId, sourceDatasetId]
            );
          } catch {}
        }

        return res.json({
          success: true,
          datasetId: newId,
          message: initRes.success ? 'Saved dataset to PostgreSQL successfully' : 'دیتاست در کش سرور ذخیره شد.',
          sizeFormatted: src.data_size_formatted,
          totalCandles: src.total_candles,
          symbolCount: src.symbol_count,
        });
      }
    }

    if (entries.length === 0) {
      return res.status(400).json({ success: false, error: 'هیچ کندلی برای ذخیره‌سازی یافت نشد. لطفاً ابتدا اسکن را اجرا کنید.' });
    }

    const datasetId = customId || (isTemporary ? `temp_${userId}_${timeframe}` : `sql_ds_${Date.now()}`);
    const symbolsList = entries.map((e) => e.pair.symbol);
    const totalCandles = entries.reduce((sum, e) => sum + e.candles.length, 0);
    const rawBytes = totalCandles * 65;
    let sizeFormatted = `${rawBytes} B`;
    if (rawBytes >= 1024 * 1024) sizeFormatted = `${(rawBytes / (1024 * 1024)).toFixed(2)} MB`;
    else if (rawBytes >= 1024) sizeFormatted = `${(rawBytes / 1024).toFixed(1)} KB`;

    const chunkPayload: { chunkIndex: number; items: any[] }[] = [];
    const CHUNK_SIZE = 5;
    for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
      const slice = entries.slice(i, i + CHUNK_SIZE);
      const items = slice.map((e) => ({
        symbol: e.pair.symbol,
        baseAsset: e.pair.baseAsset,
        quoteAsset: e.pair.quoteAsset,
        timeframe: e.timeframe,
        tuples: e.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]),
      }));
      const cIdx = Math.floor(i / CHUNK_SIZE);
      chunkPayload.push({ chunkIndex: cIdx, items });
      writeLocalDatasetChunk(datasetId, cIdx, items);
    }
    finalizeLocalDatasetCompleteFlag(datasetId, chunkPayload.length);
    upsertLocalDatasetMeta({
      id: datasetId,
      name,
      user_id: userId,
      exchange: serverBacktestState.exchange || 'xt',
      timeframe,
      symbol_count: entries.length,
      total_candles: totalCandles,
      symbols_list: JSON.stringify(symbolsList),
      data_size_bytes: rawBytes,
      data_size_formatted: sizeFormatted,
      is_temporary: Boolean(isTemporary),
      status: 'COMPLETED',
      chunk_count: chunkPayload.length,
    });

    let savedToPg = false;
    if (initRes.success) {
      try {
        const { db } = await import('./src/db/index.ts');
        const { candleDatasets, candleChunks } = await import('./src/db/schema.ts');
        const { eq } = await import('drizzle-orm');

        await db.delete(candleChunks).where(eq(candleChunks.datasetId, datasetId)).catch(() => {});
        await db.delete(candleDatasets).where(eq(candleDatasets.id, datasetId)).catch(() => {});

        await (db.insert(candleDatasets) as any).values({
          id: datasetId,
          name,
          userId,
          timeframe,
          symbolCount: entries.length,
          totalCandles,
          symbolsList: JSON.stringify(symbolsList),
          dataSizeBytes: rawBytes,
          dataSizeFormatted: sizeFormatted,
          isTemporary,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        for (const ch of chunkPayload) {
          await (db.insert(candleChunks) as any).values({
            datasetId,
            chunkIndex: ch.chunkIndex,
            itemsJson: JSON.stringify(ch.items),
            createdAt: new Date(),
          });
        }
        savedToPg = true;
      } catch (pgErr: any) {
        console.warn('[Save Dataset] Saved locally; PostgreSQL write skipped:', pgErr?.message || pgErr);
      }
    }

    res.json({
      success: true,
      datasetId,
      dbSaved: savedToPg,
      message: savedToPg ? 'Saved to remote PostgreSQL successfully' : 'بسته کندل با موفقیت در کش سرور ذخیره شد.',
      sizeFormatted,
      totalCandles,
      symbolCount: entries.length,
    });
  } catch (error: any) {
    console.error('[Remote PostgreSQL] save dataset error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2. List Datasets from Remote PostgreSQL + Local Cache
app.get('/api/cloudsql/datasets', async (req, res) => {
  try {
    const mergedMap = new Map<string, any>();
    let dbConnected = false;
    let warning: string | undefined;

    const initRes = await ensureDatabaseInitialized();
    if (initRes.success) {
      try {
        const { db, withDbRetry } = await import('./src/db/index.ts');
        const { candleDatasets } = await import('./src/db/schema.ts');
        const { desc } = await import('drizzle-orm');

        const list = await withDbRetry(() =>
          db
            .select({
              id: candleDatasets.id,
              name: candleDatasets.name,
              userId: candleDatasets.userId,
              timeframe: candleDatasets.timeframe,
              exchange: candleDatasets.exchange,
              startTime: candleDatasets.startTime,
              endTime: candleDatasets.endTime,
              symbolCount: candleDatasets.symbolCount,
              totalCandles: candleDatasets.totalCandles,
              dataSizeBytes: candleDatasets.dataSizeBytes,
              dataSizeFormatted: candleDatasets.dataSizeFormatted,
              isTemporary: candleDatasets.isTemporary,
              status: candleDatasets.status,
              createdAt: candleDatasets.createdAt,
              updatedAt: candleDatasets.updatedAt,
            })
            .from(candleDatasets)
            .orderBy(desc(candleDatasets.createdAt))
        );
        dbConnected = true;
        for (const row of list) {
          mergedMap.set(row.id, { ...row, source: 'postgres' });
        }
      } catch (dbErr: any) {
        warning = dbErr?.message;
      }
    } else {
      warning = initRes.error;
    }

    for (const local of listLocalDatasets()) {
      if (!mergedMap.has(local.id)) {
        mergedMap.set(local.id, {
          id: local.id,
          name: local.name,
          userId: local.user_id || 'amir',
          timeframe: local.timeframe || '5m',
          exchange: local.exchange || 'xt',
          startTime: local.start_time || 0,
          endTime: local.end_time || 0,
          symbolCount: local.symbol_count || 0,
          totalCandles: local.total_candles || 0,
          dataSizeBytes: local.data_size_bytes || 0,
          dataSizeFormatted: local.data_size_formatted || '0 B',
          isTemporary: Boolean(local.is_temporary),
          status: local.status || 'COMPLETED',
          createdAt: local.created_at,
          updatedAt: local.updated_at,
          source: 'local',
        });
      }
    }

    const datasets = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime()
    );
    res.json({ success: true, datasets, dbConnected, ...(warning ? { warning } : {}) });
  } catch (error: any) {
    console.warn('[Remote PostgreSQL] list datasets warning:', error?.message || error);
    res.json({ success: true, datasets: [], dbConnected: false, warning: error?.message });
  }
});

// 3. Load Dataset from Remote PostgreSQL or Local Cache
app.get('/api/cloudsql/dataset/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const initRes = await ensureDatabaseInitialized();
    let metaRecord: any = null;
    const entries: ServerCandleEntry[] = [];

    if (initRes.success) {
      try {
        const { db, withDbRetry } = await import('./src/db/index.ts');
        const { candleDatasets, candleChunks } = await import('./src/db/schema.ts');
        const { eq, asc } = await import('drizzle-orm');

        const meta = await withDbRetry(() => db.select().from(candleDatasets).where(eq(candleDatasets.id, id)).limit(1));
        if (meta.length > 0) {
          metaRecord = meta[0];
          const chunks = await withDbRetry(() =>
            db
              .select()
              .from(candleChunks)
              .where(eq(candleChunks.datasetId, id))
              .orderBy(asc(candleChunks.chunkIndex))
          );

          for (const chunk of chunks) {
            try {
              const items = JSON.parse(chunk.itemsJson);
              for (const item of items) {
                const candles: CandleData[] = (item.tuples || []).map((t: any[]) => ({
                  time: t[0],
                  open: t[1],
                  high: t[2],
                  low: t[3],
                  close: t[4],
                  volume: t[5],
                }));
                entries.push({
                  pair: { symbol: item.symbol, baseAsset: item.baseAsset, quoteAsset: item.quoteAsset },
                  candles,
                  timeframe: item.timeframe || metaRecord.timeframe,
                });
              }
            } catch {}
          }
        }
      } catch (pgErr: any) {
        console.warn('[Remote PostgreSQL] load dataset fallback to local cache:', pgErr?.message || pgErr);
      }
    }

    if (entries.length === 0) {
      const localMeta = listLocalDatasets().find((d) => d.id === id);
      const localChunks = readLocalDatasetChunks(id);
      if (localChunks.length > 0) {
        metaRecord = localMeta || {
          id,
          name: id,
          timeframe: '5m',
          exchange: 'xt',
          symbolCount: 0,
          totalCandles: 0,
        };
        for (const ch of localChunks) {
          for (const item of ch.items) {
            const candles: CandleData[] = (item.tuples || []).map((t: any[]) => ({
              time: t[0],
              open: t[1],
              high: t[2],
              low: t[3],
              close: t[4],
              volume: t[5],
            }));
            entries.push({
              pair: {
                symbol: item.symbol,
                baseAsset: item.baseAsset || (item.symbol?.includes('_') ? item.symbol.split('_')[0].toUpperCase() : 'CRYPTO'),
                quoteAsset: item.quoteAsset || 'USDT',
              },
              candles,
              timeframe: item.timeframe || metaRecord.timeframe || '5m',
            });
          }
        }
      }
    }

    if (!metaRecord && entries.length === 0) {
      return res.status(404).json({ success: false, error: 'Dataset not found' });
    }

    // Populate server buffer as well
    SERVER_CANDLE_BUFFER.clear();
    for (const entry of entries) {
      SERVER_CANDLE_BUFFER.set(entry.pair.symbol, entry);
    }

    res.json({
      success: true,
      metadata: metaRecord,
      entries,
      count: entries.length,
    });
  } catch (error: any) {
    console.error('[Remote PostgreSQL] load dataset error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4. Promote Temporary Dataset in Remote PostgreSQL
app.post('/api/cloudsql/promote-dataset', async (req, res) => {
  try {
    const { datasetId, newName } = req.body || {};
    if (datasetId) {
      const local = listLocalDatasets().find((d) => d.id === datasetId);
      if (local) {
        upsertLocalDatasetMeta({ ...local, name: newName || local.name, is_temporary: false });
      }
    }
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.json({ success: true, message: 'دیتاست در کش سرور دائمی شد (PostgreSQL در دسترس نبود).' });
    }
    const { db } = await import('./src/db/index.ts');
    const { candleDatasets } = await import('./src/db/schema.ts');
    const { eq } = await import('drizzle-orm');

    await (db.update(candleDatasets) as any)
      .set({ name: newName, isTemporary: false, updatedAt: new Date() })
      .where(eq(candleDatasets.id, datasetId));

    res.json({ success: true, message: 'Dataset promoted to permanent in remote PostgreSQL' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 5. Delete Dataset in Remote PostgreSQL and Local Cache
app.delete('/api/cloudsql/dataset/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isSafeDatasetId(id)) {
      return res.status(400).json({ success: false, error: 'شناسه دیتاست نامعتبر است.' });
    }
    invalidateDatasetCaches(id);

    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.json({ success: true, dbCleared: false, cacheCleared: true, message: 'کش لوکال حذف شد (دیتابیس PostgreSQL در دسترس نبود).' });
    }
    const { db } = await import('./src/db/index.ts');
    const { candleDatasets, candleChunks } = await import('./src/db/schema.ts');
    const { eq } = await import('drizzle-orm');

    await db.delete(candleChunks).where(eq(candleChunks.datasetId, id));
    await db.delete(candleDatasets).where(eq(candleDatasets.id, id));

    res.json({ success: true, dbCleared: true, cacheCleared: true, message: 'Deleted from PostgreSQL' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 6. User Authentication (PostgreSQL primary + adminpass env + one-time first-run setup)
interface InMemoryAdminRecord {
  username: string;
  salt: string;
  passwordHash: string;
  displayName: string;
  role: string;
}

let fallbackAdminRecord: InMemoryAdminRecord | null = null;

function getEnvAdminPass(): string {
  return (process.env.adminpass || '').trim();
}

function safeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function queryUsersCountSafe(): Promise<number> {
  try {
    const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM users;');
    return Number(countRes.rows[0]?.cnt || 0);
  } catch (err: any) {
    if (err?.code === '42P01' || String(err?.message || '').includes('does not exist')) {
      const reinit = await ensureDatabaseInitialized(true);
      if (reinit.success) {
        const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM users;');
        return Number(countRes.rows[0]?.cnt || 0);
      }
    }
    throw err;
  }
}

app.get('/api/auth/status', async (_req, res) => {
  try {
    const envAdminConfigured = Boolean(getEnvAdminPass());
    const initCheck = await ensureDatabaseInitialized();
    const dbReachable = initCheck.success;

    let needsInitialSetup = false;
    if (dbReachable) {
      try {
        const userCount = await queryUsersCountSafe();
        needsInitialSetup = !envAdminConfigured && userCount === 0;
      } catch {
        needsInitialSetup = !envAdminConfigured && !fallbackAdminRecord;
      }
    } else {
      needsInitialSetup = !envAdminConfigured && !fallbackAdminRecord;
    }

    return res.json({
      success: true,
      dbReachable,
      needsInitialSetup,
      adminConfigured: !needsInitialSetup,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/auth/setup-admin', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const trimmedUser = typeof username === 'string' ? username.trim() : '';
    if (!trimmedUser || trimmedUser.length < 2 || trimmedUser.length > 64 || !/^[a-zA-Z0-9_.-]+$/.test(trimmedUser)) {
      return res.status(400).json({
        success: false,
        error: 'نام کاربری باید بین ۲ تا ۶۴ کاراکتر انگلیسی، عدد یا _ . - باشد.',
      });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'رمز عبور مدیر باید حداقل ۶ کاراکتر باشد.',
      });
    }

    if (getEnvAdminPass()) {
      return res.status(409).json({
        success: false,
        error: 'حساب مدیر قبلاً از طریق تنظیمات سرور پیکربندی شده است. لطفاً وارد شوید.',
      });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hashed = hashPassword(password, salt);
    const displayName = `${trimmedUser} (مدیر سیستم)`;

    const initCheck = await ensureDatabaseInitialized();
    if (initCheck.success) {
      const existingCount = await queryUsersCountSafe();
      if (existingCount > 0) {
        return res.status(409).json({
          success: false,
          error: 'حساب مدیر قبلاً ایجاد شده است. لطفاً با اطلاعات خود وارد شوید.',
        });
      }

      // Atomic one-time insert guarded by NOT EXISTS to prevent concurrent setup races
      const insertRes = await pool.query(
        `INSERT INTO users (uid, username, password_hash, salt, role, display_name, created_at, updated_at, last_login_at)
         SELECT $1, $2, $3, $4, $5, $6, NOW(), NOW(), NOW()
         WHERE NOT EXISTS (SELECT 1 FROM users)
         ON CONFLICT (username) DO NOTHING
         RETURNING username, display_name, role;`,
        [`user_${trimmedUser.toLowerCase()}`, trimmedUser, hashed, salt, 'admin', displayName]
      );

      if (insertRes.rows.length === 0) {
        return res.status(409).json({
          success: false,
          error: 'حساب مدیر قبلاً ایجاد شده است. لطفاً وارد شوید.',
        });
      }

      const created = insertRes.rows[0];
      return res.json({
        success: true,
        user: created.username,
        displayName: created.display_name || created.username,
        role: created.role || 'admin',
      });
    }

    // PostgreSQL is unconfigured/unreachable: claim single server-side in-memory admin account once
    if (fallbackAdminRecord) {
      return res.status(409).json({
        success: false,
        error: 'حساب مدیر قبلاً تنظیم شده است. لطفاً وارد شوید.',
      });
    }

    fallbackAdminRecord = {
      username: trimmedUser,
      salt,
      passwordHash: hashed,
      displayName,
      role: 'admin',
    };

    return res.json({
      success: true,
      user: fallbackAdminRecord.username,
      displayName: fallbackAdminRecord.displayName,
      role: fallbackAdminRecord.role,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const trimmedUser = typeof username === 'string' ? username.trim() : '';
    if (!trimmedUser || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, error: 'نام کاربری و رمز عبور الزامی است.' });
    }

    const envAdminPass = getEnvAdminPass();
    const isEnvAdminMatch =
      Boolean(envAdminPass) &&
      trimmedUser.toLowerCase() === 'amir' &&
      safeEqualStrings(password, envAdminPass);

    // Try PostgreSQL first if configured & reachable
    const initCheck = await ensureDatabaseInitialized();
    if (initCheck.success) {
      let userRes;
      try {
        userRes = await pool.query('SELECT * FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1;', [trimmedUser]);
      } catch (queryErr: any) {
        if (queryErr?.code === '42P01' || String(queryErr?.message || '').includes('does not exist')) {
          const reinit = await ensureDatabaseInitialized(true);
          if (reinit.success) {
            userRes = await pool.query('SELECT * FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1;', [trimmedUser]);
          } else {
            userRes = null;
          }
        } else {
          throw queryErr;
        }
      }

      if (userRes && userRes.rows.length > 0) {
        const userRow = userRes.rows[0];
        let isMatch = false;

        if (userRow.salt && userRow.password_hash) {
          isMatch = verifyPasswordHash(password, userRow.salt, userRow.password_hash);
        } else if (userRow.password_hash) {
          isMatch = safeEqualStrings(password, String(userRow.password_hash));
          if (isMatch) {
            // Upgrade legacy unsalted record to scrypt immediately
            const upgradedSalt = crypto.randomBytes(16).toString('hex');
            const upgradedHash = hashPassword(password, upgradedSalt);
            await pool.query('UPDATE users SET password_hash = $1, salt = $2, updated_at = NOW() WHERE id = $3;', [
              upgradedHash,
              upgradedSalt,
              userRow.id,
            ]);
          }
        }

        if (!isMatch && isEnvAdminMatch) {
          isMatch = true;
          const newSalt = crypto.randomBytes(16).toString('hex');
          const newHash = hashPassword(password, newSalt);
          await pool.query('UPDATE users SET password_hash = $1, salt = $2, updated_at = NOW() WHERE id = $3;', [
            newHash,
            newSalt,
            userRow.id,
          ]);
        }

        if (!isMatch) {
          return res.status(401).json({ success: false, error: 'نام کاربری یا رمز عبور اشتباه است.' });
        }

        await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1;', [userRow.id]);

        return res.json({
          success: true,
          user: userRow.username,
          displayName: userRow.display_name || userRow.username,
          role: userRow.role || 'admin',
        });
      }

      // User not found in DB
      if (isEnvAdminMatch) {
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = hashPassword(password, salt);
        await pool.query(
          `INSERT INTO users (uid, username, password_hash, salt, role, display_name, created_at, updated_at, last_login_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW(), NOW())
           ON CONFLICT (username) DO NOTHING;`,
          ['user_amir', 'amir', hash, salt, 'admin', 'Amir (مدیر سیستم)']
        );
        return res.json({
          success: true,
          user: 'amir',
          displayName: 'Amir (مدیر سیستم)',
          role: 'admin',
        });
      }

      const existingCount = await queryUsersCountSafe();
      if (existingCount === 0 && !envAdminPass) {
        return res.status(403).json({
          success: false,
          needsInitialSetup: true,
          error: 'هنوز حساب مدیری تنظیم نشده است. لطفاً ابتدا رمز عبور مدیر را تعریف کنید.',
        });
      }

      return res.status(401).json({ success: false, error: 'نام کاربری یا رمز عبور اشتباه است.' });
    }

    // PostgreSQL is unconfigured or currently unreachable: authenticate via adminpass secret or claimed admin
    if (envAdminPass) {
      if (isEnvAdminMatch) {
        return res.json({
          success: true,
          user: 'amir',
          displayName: 'Amir (مدیر سیستم)',
          role: 'admin',
        });
      }
      return res.status(401).json({ success: false, error: 'نام کاربری یا رمز عبور اشتباه است.' });
    }

    if (fallbackAdminRecord) {
      const userMatches = trimmedUser.toLowerCase() === fallbackAdminRecord.username.toLowerCase();
      const passMatches = verifyPasswordHash(password, fallbackAdminRecord.salt, fallbackAdminRecord.passwordHash);
      if (userMatches && passMatches) {
        return res.json({
          success: true,
          user: fallbackAdminRecord.username,
          displayName: fallbackAdminRecord.displayName,
          role: fallbackAdminRecord.role,
        });
      }
      return res.status(401).json({ success: false, error: 'نام کاربری یا رمز عبور اشتباه است.' });
    }

    return res.status(403).json({
      success: false,
      needsInitialSetup: true,
      error: 'هنوز رمز عبور مدیر تنظیم نشده است. لطفاً ابتدا حساب مدیر را تنظیم کنید.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/auth/change-password', async (req, res) => {
  try {
    const { username, oldPassword, newPassword } = req.body || {};
    const trimmedUser = typeof username === 'string' ? username.trim() : '';
    if (!trimmedUser || typeof oldPassword !== 'string' || !oldPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'نام کاربری، رمز عبور فعلی و رمز عبور جدید (حداقل ۶ کاراکتر) الزامی است.',
      });
    }

    const envAdminPass = getEnvAdminPass();
    const isEnvAdminOldMatch =
      Boolean(envAdminPass) &&
      trimmedUser.toLowerCase() === 'amir' &&
      safeEqualStrings(oldPassword, envAdminPass);

    const initCheck = await ensureDatabaseInitialized();
    if (initCheck.success) {
      const userRes = await pool.query('SELECT * FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1;', [trimmedUser]);
      if (userRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'کاربر در پایگاه داده یافت نشد.' });
      }
      const userRow = userRes.rows[0];
      const storedMatch =
        userRow.salt && userRow.password_hash
          ? verifyPasswordHash(oldPassword, userRow.salt, userRow.password_hash)
          : Boolean(userRow.password_hash && safeEqualStrings(oldPassword, String(userRow.password_hash)));

      if (!storedMatch && !isEnvAdminOldMatch) {
        return res.status(401).json({ success: false, error: 'رمز عبور فعلی نامعتبر است.' });
      }

      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPassword(newPassword, newSalt);
      await pool.query('UPDATE users SET password_hash = $1, salt = $2, updated_at = NOW() WHERE id = $3;', [
        newHash,
        newSalt,
        userRow.id,
      ]);
      return res.json({ success: true, message: 'رمز عبور با موفقیت تغییر یافت.' });
    }

    if (fallbackAdminRecord && trimmedUser.toLowerCase() === fallbackAdminRecord.username.toLowerCase()) {
      const storedMatch = verifyPasswordHash(oldPassword, fallbackAdminRecord.salt, fallbackAdminRecord.passwordHash);
      if (!storedMatch && !isEnvAdminOldMatch) {
        return res.status(401).json({ success: false, error: 'رمز عبور فعلی نامعتبر است.' });
      }
      const newSalt = crypto.randomBytes(16).toString('hex');
      fallbackAdminRecord = {
        ...fallbackAdminRecord,
        salt: newSalt,
        passwordHash: hashPassword(newPassword, newSalt),
      };
      return res.json({ success: true, message: 'رمز عبور با موفقیت تغییر یافت.' });
    }

    return res.status(400).json({
      success: false,
      error: 'امکان تغییر رمز عبور در این حالت وجود ندارد. در صورت استفاده از متغیر محیطی adminpass، مقدار آن را در تنظیمات سرور تغییر دهید.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================================
// 6.5 AUTONOMOUS SERVER-SIDE BACKTEST & POSTGRESQL DATASET ENGINE
// =========================================================================

interface ServerBacktestProgress {
  current: number;
  total: number;
  percent: number;
  currentSymbol: string;
}

let serverBacktestAbortController: AbortController | null = null;

const serverBacktestState = {
  activeRunId: 0,
  isScanning: false,
  shouldStop: false,
  datasetId: null as string | null,
  stage: 'idle' as 'idle' | 'downloading' | 'analyzing' | 'completed' | 'error',
  exchange: 'xt',
  timeframe: '5m',
  startTime: null as number | null,
  endTime: null as number | null,
  progress: {
    current: 0,
    total: 0,
    percent: 0,
    currentSymbol: '',
  } as ServerBacktestProgress,
  results: [] as any[],
  allTrades: [] as any[],
  errorMsg: null as string | null,
  lastRunAt: null as string | null,
  lastStartedAt: 0,
  symbolCount: 0,
  totalCandles: 0,
  dataSizeFormatted: '0 B',
  requestedSymbolsCount: 0,
  skippedSymbols: [] as { symbol: string; reason: string }[],
  activeMlModelId: null as string | null,
  activeMlModelName: null as string | null,
  activeMlModelVersion: null as number | null,
  useAceLiquidityTarget: false,
};

function getRangeDatasetId(exchange: string, timeframe: string, startTime?: number | null, endTime?: number | null): string {
  const ex = (exchange || 'xt').toLowerCase();
  const tf = timeframe || '5m';
  const s = startTime && Number(startTime) > 0 ? Number(startTime) : 0;
  const e = endTime && Number(endTime) > 0 ? Number(endTime) : 0;
  return `range_${ex}_${tf}_${s}_${e}`;
}

const ENGINE_PARITY_VERSION = 'xt_parity_v4';

const MEME_ALIAS_NORM_MAP: Record<string, string> = {
  'PEPEUSDT': '1000PEPEUSDT',
  'SHIBUSDT': '1000SHIBUSDT',
  'BONKUSDT': '1000BONKUSDT',
  'FLOKIUSDT': '1000FLOKIUSDT',
  'LUNCUSDT': '1000LUNCUSDT',
  'RATSUSDT': '1000RATSUSDT',
  'SATSUSDT': '1000SATSUSDT',
  'XECUSDT': '1000XECUSDT',
  'CATUSDT': '1000CATUSDT',
  'CHEEMSUSDT': '1000CHEEMSUSDT',
  'BTTUSDT': '1000BTTUSDT',
};

function toMsSafe(ts?: number | null): number {
  if (!ts || isNaN(Number(ts)) || Number(ts) <= 0) return 0;
  const n = Number(ts);
  return n < 1e11 ? n * 1000 : n;
}

function filterCandlesByMsRange(candles: CandleData[], startTime?: number | null, endTime?: number | null): CandleData[] {
  const sMs = toMsSafe(startTime);
  const eMs = toMsSafe(endTime);
  if (sMs <= 0 && eMs <= 0) return candles;
  let allInside = true;
  for (let i = 0; i < candles.length; i++) {
    const t = candles[i].time;
    const cMs = t < 1e11 ? t * 1000 : t;
    if ((sMs > 0 && cMs < sMs) || (eMs > 0 && cMs > eMs)) {
      allInside = false;
      break;
    }
  }
  if (allInside) return candles;
  return candles.filter((c) => {
    const cMs = c.time < 1e11 ? c.time * 1000 : c.time;
    if (sMs > 0 && cMs < sMs) return false;
    if (eMs > 0 && cMs > eMs) return false;
    return true;
  });
}

function buildSymbolFilterSet(symbols?: string[] | null): Set<string> | null {
  if (!Array.isArray(symbols) || symbols.length === 0) return null;
  return new Set(
    symbols.flatMap((s: string) => {
      const c = (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const mapped = MEME_ALIAS_NORM_MAP[c];
      const stripped = c.startsWith('1000') ? c.slice(4) : null;
      return [c, mapped, stripped].filter(Boolean) as string[];
    })
  );
}

function isSymbolAllowedBySet(symbol: string, filterSet: Set<string> | null): boolean {
  if (!filterSet) return true;
  const cleanSym = (symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const mappedClean = MEME_ALIAS_NORM_MAP[cleanSym] || (cleanSym.startsWith('1000') ? cleanSym.slice(4) : null);
  return filterSet.has(cleanSym) || Boolean(mappedClean && filterSet.has(mappedClean));
}

function computeSymbolsSignature(symbols?: string[] | null): string {
  if (!Array.isArray(symbols) || symbols.length === 0) return 'ALL';
  const normalized = Array.from(new Set(symbols.map((s) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean))).sort();
  if (normalized.length === 0) return 'ALL';
  return `${normalized.length}:${normalized.slice(0, 5).join(',')}:${normalized[normalized.length - 1]}`;
}

const SAFE_DATASET_ID_RE = /^[a-zA-Z0-9._-]{1,140}$/;

function isSafeDatasetId(datasetId: unknown): datasetId is string {
  return typeof datasetId === 'string' && SAFE_DATASET_ID_RE.test(datasetId) && !datasetId.includes('..');
}

function getCandleChunksBaseDir(): string {
  return path.join(process.cwd(), 'data', 'candle_chunks');
}

function resolveSafeDatasetDir(datasetId: string, baseDir?: string): string | null {
  if (!isSafeDatasetId(datasetId)) return null;
  const resolvedBase = path.resolve(baseDir || getCandleChunksBaseDir());
  const resolvedTarget = path.resolve(resolvedBase, datasetId);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return null;
  return resolvedTarget;
}

function getLocalDatasetsIndexPath(): string {
  return path.join(getCandleChunksBaseDir(), '_datasets_index.json');
}

function getLastBacktestFilePath(): string {
  return path.join(process.cwd(), 'data', 'last-backtest.json');
}

function loadLastBacktestSnapshot(): any | null {
  try {
    const p = getLastBacktestFilePath();
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function saveLastBacktestSnapshot(snapshot: any): void {
  try {
    if (!snapshot || !snapshot.datasetId) return;
    const p = getLastBacktestFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
    fs.renameSync(tmp, p);
  } catch (err: any) {
    console.warn('[LastBacktest] Failed to save snapshot:', err?.message);
  }
}

function clearLastBacktestSnapshot(): void {
  try {
    const p = getLastBacktestFilePath();
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {}
}

function getLocalMlModelsPath(): string {
  return path.join(process.cwd(), 'data', 'ml-models.json');
}

function readLocalDatasetsIndex(): Record<string, any> {
  try {
    const p = getLocalDatasetsIndexPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalDatasetsIndex(indexObj: Record<string, any>): void {
  try {
    const base = getCandleChunksBaseDir();
    fs.mkdirSync(base, { recursive: true });
    const p = getLocalDatasetsIndexPath();
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(indexObj));
    fs.renameSync(tmp, p);
  } catch {}
}

function upsertLocalDatasetMeta(meta: any): void {
  if (!meta || !isSafeDatasetId(meta.id)) return;
  try {
    const idx = readLocalDatasetsIndex();
    const existing = idx[meta.id] || {};
    const nowIso = new Date().toISOString();
    idx[meta.id] = {
      ...existing,
      ...meta,
      created_at: existing.created_at || meta.created_at || nowIso,
      updated_at: meta.updated_at || nowIso,
      source: 'local',
    };
    writeLocalDatasetsIndex(idx);
  } catch {}
}

function deleteLocalDatasetMeta(datasetId: string): void {
  if (!isSafeDatasetId(datasetId)) return;
  try {
    const idx = readLocalDatasetsIndex();
    if (idx[datasetId]) {
      delete idx[datasetId];
      writeLocalDatasetsIndex(idx);
    }
  } catch {}
}

function writeLocalDatasetChunk(datasetId: string, chunkIndex: number, items: any[]): void {
  try {
    const dir = resolveSafeDatasetDir(datasetId);
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    const safeIdx = Math.max(0, Math.floor(Number(chunkIndex) || 0));
    const filePath = path.join(dir, `chunk_${String(safeIdx).padStart(5, '0')}.json`);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(items));
    fs.renameSync(tmpPath, filePath);
  } catch {}
}

function finalizeLocalDatasetCompleteFlag(datasetId: string, chunkCount: number): void {
  try {
    const dir = resolveSafeDatasetDir(datasetId);
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '_complete.flag'), String(chunkCount));
  } catch {}
}

function countLocalDatasetChunks(datasetId: string): number {
  const dir = resolveSafeDatasetDir(datasetId);
  if (!dir || !fs.existsSync(dir)) return 0;
  try {
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('chunk_') && f.endsWith('.json'));
    let validCount = 0;
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(dir, f));
        if (st.size > 2) validCount++;
      } catch {}
    }
    return validCount;
  } catch {
    return 0;
  }
}

function listLocalDatasetChunkIndices(datasetId: string): number[] {
  const dir = resolveSafeDatasetDir(datasetId);
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    const out: number[] = [];
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^chunk_(\d+)\.json$/);
      if (m) out.push(Number(m[1]));
    }
    return out.sort((a, b) => a - b);
  } catch {
    return [];
  }
}

function readSingleLocalDatasetChunk(datasetId: string, chunkIndex: number): any[] | null {
  const dir = resolveSafeDatasetDir(datasetId);
  if (!dir) return null;
  const safeIdx = Math.max(0, Math.floor(Number(chunkIndex) || 0));
  const filePath = path.join(dir, `chunk_${String(safeIdx).padStart(5, '0')}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readLocalDatasetChunks(datasetId: string, onlyIndices?: number[]): { chunkIndex: number; items: any[] }[] {
  const dir = resolveSafeDatasetDir(datasetId);
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    let files = fs.readdirSync(dir).filter((f) => f.startsWith('chunk_') && f.endsWith('.json')).sort();
    if (Array.isArray(onlyIndices) && onlyIndices.length > 0) {
      const targetNames = new Set(onlyIndices.map((idx) => `chunk_${String(idx).padStart(5, '0')}.json`));
      files = files.filter((f) => targetNames.has(f));
    }
    const out: { chunkIndex: number; items: any[] }[] = [];
    for (const f of files) {
      try {
        const m = f.match(/^chunk_(\d+)\.json$/);
        const idx = m ? Number(m[1]) : out.length;
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (Array.isArray(parsed)) out.push({ chunkIndex: idx, items: parsed });
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

function listLocalDatasets(): any[] {
  const base = getCandleChunksBaseDir();
  const idx = readLocalDatasetsIndex();
  const resultMap = new Map<string, any>();

  for (const [id, meta] of Object.entries(idx)) {
    const dir = resolveSafeDatasetDir(id, base);
    if (!dir || !fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('chunk_') && f.endsWith('.json'));
    if (files.length === 0) continue;
    resultMap.set(id, { ...meta, chunk_count: files.length, source: 'local' });
  }

  try {
    if (fs.existsSync(base)) {
      const dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const d of dirs) {
        const id = d.name;
        if (!isSafeDatasetId(id) || resultMap.has(id)) continue;
        const dirPath = resolveSafeDatasetDir(id, base);
        if (!dirPath) continue;
        const files = fs.readdirSync(dirPath).filter((f) => f.startsWith('chunk_') && f.endsWith('.json')).sort();
        if (files.length === 0) continue;

        let exchange = 'xt';
        let timeframe = '5m';
        let startTime = 0;
        let endTime = 0;
        const rm = id.match(/^range_([a-z0-9]+)_([a-z0-9]+)_(\d+)_(\d+)$/i);
        if (rm) {
          exchange = rm[1].toLowerCase();
          timeframe = rm[2];
          startTime = Number(rm[3]) || 0;
          endTime = Number(rm[4]) || 0;
        }
        let totalCandles = 0;
        const symbolsSet = new Set<string>();
        for (const f of files) {
          try {
            const items = JSON.parse(fs.readFileSync(path.join(dirPath, f), 'utf8'));
            if (Array.isArray(items)) {
              for (const it of items) {
                if (it?.symbol) symbolsSet.add(it.symbol);
                if (it?.timeframe && !rm) timeframe = it.timeframe;
                if (Array.isArray(it?.tuples)) totalCandles += it.tuples.length;
              }
            }
          } catch {}
        }
        if (totalCandles === 0) continue;
        const bytes = Math.round(totalCandles * 48);
        const sizeFmt = bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
        const stat = fs.statSync(dirPath);
        const recovered = {
          id,
          name: `بازه ${exchange.toUpperCase()} ${timeframe}${startTime && endTime ? ` (${new Date(startTime).toLocaleDateString('fa-IR')} تا ${new Date(endTime).toLocaleDateString('fa-IR')})` : ''}`,
          user_id: 'amir',
          exchange,
          timeframe,
          start_time: String(startTime),
          end_time: String(endTime),
          symbol_count: symbolsSet.size,
          total_candles: totalCandles,
          symbols_list: JSON.stringify(Array.from(symbolsSet)),
          data_size_bytes: bytes,
          data_size_formatted: sizeFmt,
          status: 'COMPLETED',
          chunk_count: files.length,
          created_at: stat.birthtime.toISOString(),
          updated_at: stat.mtime.toISOString(),
          source: 'local',
        };
        resultMap.set(id, recovered);
        upsertLocalDatasetMeta(recovered);
      }
    }
  } catch {}

  return Array.from(resultMap.values()).sort(
    (a, b) => new Date(b.updated_at || b.created_at || 0).getTime() - new Date(a.updated_at || a.created_at || 0).getTime()
  );
}

function readLocalMlModelsStore(): { activeModelId?: string; models: ZigZagMlModel[] } {
  try {
    const p = getLocalMlModelsPath();
    if (!fs.existsSync(p)) return { models: [] };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (parsed && Array.isArray(parsed.models)) {
      return { activeModelId: parsed.activeModelId, models: parsed.models };
    }
    return { models: [] };
  } catch {
    return { models: [] };
  }
}

function writeLocalMlModelsStore(store: { activeModelId?: string; models: ZigZagMlModel[] }): void {
  try {
    const p = getLocalMlModelsPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(store));
  } catch {}
}

function upsertLocalMlModel(model: ZigZagMlModel, makeActive?: boolean): void {
  const store = readLocalMlModelsStore();
  const nextModels = store.models.filter((m) => m.id !== model.id);
  nextModels.unshift(model);
  writeLocalMlModelsStore({
    activeModelId: makeActive ? model.id : store.activeModelId,
    models: nextModels.slice(0, 30),
  });
}

function invalidateDatasetCaches(datasetId: string) {
  serverDatasetCandleCache.delete(datasetId);
  deleteLocalDatasetMeta(datasetId);
  const dirsToRemove = [
    resolveSafeDatasetDir(datasetId),
    resolveSafeDatasetDir(datasetId, path.join('/tmp', 'candle_chunks')),
  ].filter(Boolean) as string[];
  for (const diskCacheDir of dirsToRemove) {
    try {
      if (fs.existsSync(diskCacheDir)) {
        fs.rmSync(diskCacheDir, { recursive: true, force: true });
      }
    } catch {}
  }
  const snap = loadLastBacktestSnapshot();
  if (snap && snap.datasetId === datasetId) {
    clearLastBacktestSnapshot();
  }
}

function isExactStoredConfigMatch(
  storedCfg: any,
  storedStrategyId: string | null | undefined,
  reqStrategyId: string,
  baseConfig: any,
  candidate: any
): boolean {
  if (!storedCfg || storedCfg.engineVersion !== ENGINE_PARITY_VERSION) return false;
  if ((storedStrategyId || 'strategy_1_e_breakout') !== reqStrategyId) return false;
  if (reqStrategyId === 'strategy_4_ml_zigzag') {
    const activeModel = getActiveMlModel();
    const activeModelId = activeModel?.id;
    if (!storedCfg.activeMlModelId || storedCfg.activeMlModelId !== activeModelId) return false;
    const reqAceMode =
      typeof baseConfig?.useAceLiquidityTarget === 'boolean'
        ? baseConfig.useAceLiquidityTarget
        : Boolean(activeModel?.useAceLiquidityTarget);
    const storedAceMode =
      typeof storedCfg.useAceLiquidityTarget === 'boolean'
        ? storedCfg.useAceLiquidityTarget
        : Boolean(activeModel?.useAceLiquidityTarget);
    if (reqAceMode !== storedAceMode) return false;
    const reqMax3Bar = Number(activeModel?.max3BarMovePct ?? 0) || 0;
    const storedMax3Bar = Number(storedCfg.activeMlMax3BarMovePct ?? 0) || 0;
    if (Math.abs(reqMax3Bar - storedMax3Bar) > 0.001) return false;
    const reqVolDelta = Number(activeModel?.maxAdverseVolDelta3 ?? 0) || 0;
    const storedVolDelta = Number(storedCfg.activeMlMaxAdverseVolDelta3 ?? 0) || 0;
    if (Math.abs(reqVolDelta - storedVolDelta) > 0.0005) return false;
  }

  const numEq = (a: any, b: any, tol = 0.0005) => Math.abs(Number(a) - Number(b)) < tol;
  const isAtrMatch = Number(candidate.atrPeriod) === Number(storedCfg.optAtrPeriod ?? storedCfg.atrPeriod);
  const isAtrMultMatch = numEq(candidate.atrMultiplier, storedCfg.optAtrMultiplier ?? storedCfg.atrMultiplier);
  const isMinCandlesMatch = Number(candidate.minCandles) === Number(storedCfg.optMinCandles ?? storedCfg.minCandles);
  const isMinLongMatch = Number(candidate.minCandlesForLongLeg) === Number(storedCfg.optMinCandlesLong ?? storedCfg.minCandlesForLongLeg);
  const isMinBlueMatch = Number(candidate.minCandlesForBlueLeg ?? 1) === Number(storedCfg.optMinCandlesBlue ?? storedCfg.minCandlesForBlueLeg ?? 1);
  const isLongMultMatch = numEq(candidate.longLegAtrMultiplier, storedCfg.optLongLegAtrMult ?? storedCfg.longLegAtrMultiplier);
  const isBlueMultMatch = numEq(candidate.blueLegAtrMultiplier ?? 0.1, storedCfg.optBlueLegAtrMult ?? storedCfg.blueLegAtrMultiplier ?? 0.1);
  const isBlueMatch = numEq(candidate.maxBlueLegPercent, storedCfg.optMaxBlueLegPercent ?? storedCfg.maxBlueLegPercent);
  const isBreakoutMatch = numEq(candidate.maxBreakoutAtrMultiplier, storedCfg.optMaxBreakoutAtr ?? storedCfg.maxBreakoutAtrMultiplier);
  const isRrMatch = numEq(candidate.maxRiskReward, storedCfg.optMaxRiskReward ?? storedCfg.maxRiskReward);
  const isTimeStopCandlesMatch = Number(candidate.timeStopCandles || 80) === Number(storedCfg.optTimeStopCandles ?? storedCfg.timeStopCandles ?? 80);
  const isPosRatioMatch = Number(candidate.maxPositionToRiskRatio ?? 300) === Number(storedCfg.optMaxPositionToRiskRatio ?? storedCfg.maxPositionToRiskRatio ?? 300);
  const isMinAtrPctMatch = numEq(
    candidate.minAtrPercent ?? baseConfig.minAtrPercent ?? 0.25,
    storedCfg.optMinAtrPercent ?? storedCfg.minAtrPercent ?? 0.25
  );
  const isS2RsiMatch = numEq(
    candidate.s2RsiThreshold ?? baseConfig.s2RsiThreshold ?? 38,
    storedCfg.optS2RsiThreshold ?? storedCfg.s2RsiThreshold ?? 38
  );
  const isMinPivotAtrMatch = numEq(
    candidate.minEntryPivotAtr ?? baseConfig.minEntryPivotAtr ?? 0,
    storedCfg.optMinEntryPivotAtr ?? storedCfg.minEntryPivotAtr ?? 0
  );

  if (
    !isAtrMatch || !isAtrMultMatch || !isMinCandlesMatch || !isMinLongMatch || !isMinBlueMatch ||
    !isLongMultMatch || !isBlueMultMatch || !isBlueMatch || !isBreakoutMatch || !isRrMatch ||
    !isTimeStopCandlesMatch || !isPosRatioMatch || !isMinAtrPctMatch || !isS2RsiMatch || !isMinPivotAtrMatch
  ) {
    return false;
  }

  if ((storedCfg.riskMode || 'percent') !== (baseConfig.riskMode || 'percent')) return false;
  if (Number(storedCfg.capital || 10000) !== Number(baseConfig.capital || 10000)) return false;
  if ((baseConfig.riskMode || 'percent') === 'fixed') {
    if (!numEq(storedCfg.riskAmountFixed ?? 10, baseConfig.riskAmountFixed ?? 10, 0.01)) return false;
  } else {
    if (!numEq(storedCfg.riskPercent ?? 1, baseConfig.riskPercent ?? 1, 0.001)) return false;
  }

  const sExch = (storedCfg.exchange || 'xt').toLowerCase();
  const bExch = (baseConfig.exchange || 'xt').toLowerCase();
  if (sExch !== bExch) return false;

  if (!numEq(storedCfg.entryCommissionPercent ?? 0.06, baseConfig.entryCommissionPercent ?? 0.06)) return false;
  if (!numEq(storedCfg.exitCommissionPercent ?? 0.06, baseConfig.exitCommissionPercent ?? 0.06)) return false;
  const sSlip = storedCfg.slSlippagePercent ?? (sExch === 'xt' ? 0.04 : 0);
  const bSlip = baseConfig.slSlippagePercent ?? (bExch === 'xt' ? 0.04 : 0);
  if (!numEq(sSlip, bSlip)) return false;
  const effCandMaxCandles = Number(candidate.maxCandlesToEnter || baseConfig.maxCandlesToEnter || 100);
  if (Number(storedCfg.maxCandlesToEnter || 100) !== effCandMaxCandles) return false;
  if ((storedCfg.timeStopEnabled !== false && storedCfg.optTimeStopEnabled !== false) !== (baseConfig.timeStopEnabled !== false)) return false;
  if ((storedCfg.noConcurrentPositions !== false) !== (baseConfig.noConcurrentPositions !== false)) return false;

  const sSymSig = storedCfg.symbolsSignature || 'ALL';
  const bSymSig = computeSymbolsSignature(baseConfig.symbols);
  if (sSymSig !== bSymSig) return false;

  const sStart = toMsSafe(storedCfg.startTime);
  const bStart = toMsSafe(baseConfig.startTime);
  const sEnd = toMsSafe(storedCfg.endTime);
  const bEnd = toMsSafe(baseConfig.endTime);
  if (sStart !== bStart || sEnd !== bEnd) return false;

  return true;
}

const serverDatasetCandleCache = new Map<string, ServerCandleEntry[]>();

async function loadDatasetEntriesFromPostgres(datasetId: string, symbolsFilter?: string[]): Promise<ServerCandleEntry[]> {
  if (serverDatasetCandleCache.has(datasetId)) {
    const cached = serverDatasetCandleCache.get(datasetId);
    if (cached && cached.length > 0) return cached;
  }

  const symbolsFilterSet = symbolsFilter && symbolsFilter.length > 0
    ? new Set(symbolsFilter.map((s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')))
    : null;

  const targetSymbolsCount = symbolsFilterSet ? symbolsFilterSet.size : 10000;
  const seenSymbols = new Map<string, ServerCandleEntry>();
  let offset = 0;
  const pageSize = 50;

  serverOptimizerState.statusText = `در حال بارگذاری کندل‌ها از دیتابیس (۰/${targetSymbolsCount === 10000 ? 'تمام' : targetSymbolsCount} نماد)...`;

  // Stream chunks in pages of 50 to maximize throughput and minimize network round trips
  while (seenSymbols.size < targetSymbolsCount && !serverOptimizerState.shouldStop) {
    const chunksRes = await pool.query(
      `SELECT items_json FROM candle_chunks WHERE dataset_id = $1 ORDER BY chunk_index ASC LIMIT $2 OFFSET $3;`,
      [datasetId, pageSize, offset]
    );
    if (chunksRes.rows.length === 0) break;
    offset += pageSize;

    for (const chunkRow of chunksRes.rows) {
      if (serverOptimizerState.shouldStop) break;
      try {
        const items = JSON.parse(chunkRow.items_json);
        for (const item of items) {
          const cleanSym = (item.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (symbolsFilterSet && !symbolsFilterSet.has(cleanSym)) continue;
          if (seenSymbols.has(cleanSym)) continue;

          // Preserve the FULL candle series from the database (identical to manual scan!)
          const candles: CandleData[] = (item.tuples || []).map((t: any[]) => ({
            time: t[0],
            open: t[1],
            high: t[2],
            low: t[3],
            close: t[4],
            volume: t[5],
          }));
          if (candles.length >= 50) {
            seenSymbols.set(cleanSym, {
              pair: {
                symbol: item.symbol,
                baseAsset: item.baseAsset,
                quoteAsset: item.quoteAsset,
              },
              candles,
              timeframe: item.timeframe || '5m',
            });
          }
          if (seenSymbols.size >= targetSymbolsCount) break;
        }
      } catch {}
      if (seenSymbols.size >= targetSymbolsCount) break;
    }

    const statusMsg = `در حال بارگذاری کندل‌ها از دیتابیس (${seenSymbols.size}/${targetSymbolsCount === 10000 ? 'تمام' : targetSymbolsCount} نماد)...`;
    serverOptimizerState.statusText = statusMsg;
    serverBacktestState.progress.currentSymbol = statusMsg;
    // Cooperative yielding so status API requests get served immediately
    await new Promise((resolve) => setImmediate(resolve));
  }

  const entries = Array.from(seenSymbols.values());
  if (entries.length > 0) {
    serverDatasetCandleCache.set(datasetId, entries);
  }
  return entries;
}

function selectBestCandidateFromList(
  candidates: any[],
  params: { exchange: string; timeframe: string; startTime?: number | null; endTime?: number | null; explicitDatasetId?: string | null }
) {
  const { exchange, timeframe, startTime, endTime, explicitDatasetId } = params;
  if (explicitDatasetId) {
    const exact = candidates.find((c) => c.id === explicitDatasetId && Number(c.total_candles || 0) > 0);
    if (exact) return exact;
  }

  const filtered = candidates.filter(
    (c) =>
      String(c.exchange || 'xt').toLowerCase() === String(exchange || 'xt').toLowerCase() &&
      String(c.timeframe || '5m') === String(timeframe || '5m') &&
      (Number(c.total_candles || 0) > 0 || c.status === 'COMPLETED')
  );
  if (filtered.length === 0) return null;

  if (!startTime || !endTime || endTime <= startTime) {
    return filtered[0];
  }

  const reqDuration = Math.abs(endTime - startTime);
  const ONE_DAY = 86400000;

  const exactGenId = getRangeDatasetId(exchange, timeframe, startTime, endTime);
  const exactGenMatch = filtered.find((c) => c.id === exactGenId);
  if (exactGenMatch) return exactGenMatch;

  const encompassingMatches = filtered.filter((c) => {
    const cStart = Number(c.start_time) || 0;
    const cEnd = Number(c.end_time) || 0;
    if (cStart <= 0 || cEnd <= cStart) return false;
    return cStart <= startTime + 2 * ONE_DAY && cEnd >= endTime - 5 * ONE_DAY;
  });
  if (encompassingMatches.length > 0) {
    encompassingMatches.sort((a, b) => {
      const freshA = Math.abs(Number(a.end_time || 0) - endTime);
      const freshB = Math.abs(Number(b.end_time || 0) - endTime);
      if (Math.abs(freshA - freshB) > 3 * ONE_DAY) return freshA - freshB;
      return Number(b.total_candles || 0) - Number(a.total_candles || 0);
    });
    return encompassingMatches[0];
  }

  const overlappingCandidates = filtered.filter((c) => {
    const cStart = Number(c.start_time) || 0;
    const cEnd = Number(c.end_time) || 0;
    if (cStart <= 0 || cEnd <= cStart) return false;
    const overlapStart = Math.max(cStart, startTime);
    const overlapEnd = Math.min(cEnd, endTime);
    if (overlapEnd <= overlapStart) return false;
    return overlapEnd - overlapStart >= 0.4 * reqDuration;
  });
  if (overlappingCandidates.length > 0) {
    overlappingCandidates.sort((a, b) => {
      const overlapA = Math.max(0, Math.min(Number(a.end_time || 0), endTime) - Math.max(Number(a.start_time || 0), startTime));
      const overlapB = Math.max(0, Math.min(Number(b.end_time || 0), endTime) - Math.max(Number(b.start_time || 0), startTime));
      if (Math.abs(overlapB - overlapA) > ONE_DAY) return overlapB - overlapA;
      return Number(b.total_candles || 0) - Number(a.total_candles || 0);
    });
    return overlappingCandidates[0];
  }

  // Fallback: NEVER return null when PostgreSQL/cache genuinely has datasets for this (exchange, timeframe)!
  // Returning the best available dataset ensures fresh browsers always see existing DB data and accurate coverage/day-diff details.
  const rankedFallback = [...filtered].sort((a, b) => {
    const aStart = Number(a.start_time) || 0;
    const aEnd = Number(a.end_time) || 0;
    const bStart = Number(b.start_time) || 0;
    const bEnd = Number(b.end_time) || 0;
    const ovA = aStart > 0 && aEnd > aStart ? Math.max(0, Math.min(aEnd, endTime) - Math.max(aStart, startTime)) : 0;
    const ovB = bStart > 0 && bEnd > bStart ? Math.max(0, Math.min(bEnd, endTime) - Math.max(bStart, startTime)) : 0;
    if (ovA !== ovB) return ovB - ovA;
    const cDiff = Number(b.total_candles || 0) - Number(a.total_candles || 0);
    if (cDiff !== 0) return cDiff;
    return new Date(b.updated_at || b.created_at || 0).getTime() - new Date(a.updated_at || a.created_at || 0).getTime();
  });
  return rankedFallback[0] || null;
}

// Intelligent Matching of Datasets in PostgreSQL + Local Cache for Time Range & Coverage
async function findBestMatchingDataset(params: {
  exchange: string;
  timeframe: string;
  startTime?: number | null;
  endTime?: number | null;
  explicitDatasetId?: string | null;
}) {
  const { exchange, timeframe, explicitDatasetId } = params;

  const initRes = await ensureDatabaseInitialized();
  if (initRes.success) {
    try {
      if (explicitDatasetId) {
        const exactRes = await withDbRetry(
          () => pool.query(`SELECT * FROM candle_datasets WHERE id = $1 LIMIT 1;`, [explicitDatasetId]),
          2,
          600
        );
        if (exactRes.rows.length > 0) {
          if (Number(exactRes.rows[0].total_candles || 0) > 0) {
            return exactRes.rows[0];
          }
          const chunkCheck = await withDbRetry(
            () => pool.query(`SELECT 1 FROM candle_chunks WHERE dataset_id = $1 LIMIT 1;`, [explicitDatasetId]),
            2,
            600
          );
          if (chunkCheck.rows.length > 0) {
            return exactRes.rows[0];
          }
        }
      }

      const allCandidatesRes = await withDbRetry(
        () =>
          pool.query(
            `SELECT * FROM candle_datasets 
             WHERE LOWER(exchange) = LOWER($1) AND LOWER(timeframe) = LOWER($2) AND (total_candles > 0 OR status = 'COMPLETED') 
             ORDER BY total_candles DESC, updated_at DESC;`,
            [exchange, timeframe]
          ),
        2,
        600
      );
      if (allCandidatesRes.rows.length > 0) {
        const matched = selectBestCandidateFromList(allCandidatesRes.rows, params);
        if (matched) return matched;
      }
    } catch (err: any) {
      console.warn('[findBestMatchingDataset] PG lookup warning:', err?.message || err);
    }
  }

  // Fallback to local /tmp/candle_chunks cache when PostgreSQL is offline or dataset is local-only
  const localDatasets = listLocalDatasets();
  return selectBestCandidateFromList(localDatasets, params);
}

async function runServerBacktestCycle(params: {
  exchange: string;
  timeframe: string;
  startTime?: number | null;
  endTime?: number | null;
  datasetId?: string | null;
  symbols: string[];
  workersCount?: number;
  strategyId: string;
  strategyConfig: any;
  forceRedownload?: boolean;
  incrementalSync?: boolean;
  scanMode?: 'cached' | 'incremental' | 'full';
}) {
  const { exchange, timeframe, startTime, endTime, symbols, workersCount, strategyId, strategyConfig, forceRedownload, incrementalSync, scanMode } = params;
  let datasetId = params.datasetId || getRangeDatasetId(exchange, timeframe, startTime, endTime);

  // Cancel any in-flight previous run immediately before initializing this run
  if (serverBacktestAbortController) {
    try {
      serverBacktestAbortController.abort();
    } catch {}
  }
  const runAbortController = new AbortController();
  serverBacktestAbortController = runAbortController;
  const myRunId = ++serverBacktestState.activeRunId;
  const isActiveRun = () => serverBacktestState.activeRunId === myRunId;
  const isCancelled = () =>
    !isActiveRun() || serverBacktestState.shouldStop || runAbortController.signal.aborted;

  serverBacktestState.isScanning = true;
  serverBacktestState.lastStartedAt = Date.now();
  serverBacktestState.shouldStop = false;
  serverBacktestState.datasetId = datasetId;
  serverBacktestState.exchange = exchange;
  serverBacktestState.timeframe = timeframe;
  serverBacktestState.startTime = startTime || null;
  serverBacktestState.endTime = endTime || null;
  serverBacktestState.errorMsg = null;
  serverBacktestState.results = [];
  serverBacktestState.allTrades = [];
  serverBacktestState.requestedSymbolsCount = symbols.length;
  serverBacktestState.skippedSymbols = [];
  serverBacktestState.progress = { current: 0, total: symbols.length, percent: 0, currentSymbol: 'آماده‌سازی...' };

  const cfg = strategyConfig || {};
  const capital = Number(cfg.capital) || 10000;
  const riskMode = cfg.riskMode || 'percent';
  const riskAmountFixed = Number(cfg.riskAmountFixed) || 10;
  const riskPercent = Number(cfg.riskPercent) || 1.0;
  const effectiveRiskPercent = riskMode === 'fixed' && capital > 0 ? (riskAmountFixed / capital) * 100 : riskPercent;
  const atrPeriod = Number(cfg.optAtrPeriod ?? cfg.atrPeriod) || 24;
  const atrMultiplier = Number(cfg.optAtrMultiplier ?? cfg.atrMultiplier) || 2.4;
  const minCandles = Number(cfg.optMinCandles ?? cfg.minCandles) || 2;
  const minCandlesForLongLeg = Number(cfg.optMinCandlesLong ?? cfg.minCandlesForLongLeg) || 10;
  const minCandlesForBlueLeg = Number(cfg.optMinCandlesBlue ?? cfg.minCandlesForBlueLeg) || 1;
  const longLegAtrMultiplier = Number(cfg.optLongLegAtrMult ?? cfg.longLegAtrMultiplier) || 8.0;
  const blueLegAtrMultiplier = Number(cfg.optBlueLegAtrMult ?? cfg.blueLegAtrMultiplier) || 0.1;
  const maxBlueLegPercent = Number(cfg.optMaxBlueLegPercent ?? cfg.maxBlueLegPercent) || 50;
  const maxBreakoutAtrMultiplier = Number(cfg.optMaxBreakoutAtr ?? cfg.maxBreakoutAtrMultiplier) || 3.0;
  const maxRiskReward = Number(cfg.optMaxRiskReward ?? cfg.maxRiskReward) || 3.0;
  const maxCandlesToEnter = Number(cfg.maxCandlesToEnter) || 100;
  const entryCommission = cfg.entryCommissionPercent !== undefined && cfg.entryCommissionPercent !== null ? Number(cfg.entryCommissionPercent) : 0.06;
  const exitCommission = cfg.exitCommissionPercent !== undefined && cfg.exitCommissionPercent !== null ? Number(cfg.exitCommissionPercent) : 0.06;
  const effectiveExchange: 'xt' | 'binance' = (cfg.exchange || exchange) === 'binance' ? 'binance' : 'xt';
  const slSlippagePercent = cfg.slSlippagePercent !== undefined && cfg.slSlippagePercent !== null
    ? Number(cfg.slSlippagePercent)
    : (effectiveExchange === 'xt' ? 0.04 : 0);
  const timeStopEnabled = cfg.timeStopEnabled !== false && cfg.optTimeStopEnabled !== false;
  const timeStopCandles = Number(cfg.optTimeStopCandles ?? cfg.timeStopCandles) || 80;
  const maxPositionToRiskRatio = Number(cfg.optMaxPositionToRiskRatio ?? cfg.maxPositionToRiskRatio) || 300;
  const rawMinAtrPct = cfg.optMinAtrPercent ?? cfg.minAtrPercent;
  const minAtrPercent = rawMinAtrPct !== undefined && rawMinAtrPct !== null && !isNaN(Number(rawMinAtrPct))
    ? Math.max(0, Number(rawMinAtrPct))
    : 0.25;
  const rawS2Rsi = cfg.optS2RsiThreshold ?? cfg.s2RsiThreshold;
  const s2RsiThreshold = rawS2Rsi !== undefined && rawS2Rsi !== null && !isNaN(Number(rawS2Rsi))
    ? Number(rawS2Rsi)
    : 38;
  const rawMinPivotAtr = cfg.optMinEntryPivotAtr ?? cfg.minEntryPivotAtr;
  const minEntryPivotAtr = rawMinPivotAtr !== undefined && rawMinPivotAtr !== null && !isNaN(Number(rawMinPivotAtr))
    ? Math.max(0, Number(rawMinPivotAtr))
    : 0;

  if (effectiveExchange === 'xt') {
    await getXtSymbolsOpenApiMap().catch(() => {});
  }

  let resolvedMlModel = getActiveMlModel();
  if (strategyId === 'strategy_4_ml_zigzag' && typeof cfg.activeMlModelId === 'string' && cfg.activeMlModelId.trim()) {
    const reqMlId = cfg.activeMlModelId.trim();
    if (resolvedMlModel?.id !== reqMlId) {
      const embeddedMatch = PRETRAINED_ML_MODELS.find((m) => m.id === reqMlId);
      if (embeddedMatch) {
        resolvedMlModel = embeddedMatch;
      } else {
        let pgFound: ZigZagMlModel | null = null;
        try {
          const initRes = await ensureDatabaseInitialized();
          if (initRes.success) {
            const rowRes = await pool.query(`SELECT model_json FROM ml_zigzag_models WHERE id = $1 LIMIT 1`, [reqMlId]);
            if (rowRes.rows.length > 0 && rowRes.rows[0].model_json) {
              const parsed = typeof rowRes.rows[0].model_json === 'string'
                ? JSON.parse(rowRes.rows[0].model_json)
                : rowRes.rows[0].model_json;
              if (parsed && Array.isArray(parsed.trees) && parsed.trees.length > 0) {
                pgFound = parsed as ZigZagMlModel;
              }
            }
          }
        } catch {}
        if (pgFound) {
          resolvedMlModel = pgFound;
        } else {
          const localFound = readLocalMlModelsStore().models.find((m) => m.id === reqMlId);
          if (localFound && Array.isArray(localFound.trees) && localFound.trees.length > 0) {
            resolvedMlModel = localFound;
          }
        }
      }
    }
  }
  const resolvedUseAce =
    strategyId === 'strategy_4_ml_zigzag'
      ? (typeof cfg.useAceLiquidityTarget === 'boolean'
          ? cfg.useAceLiquidityTarget
          : Boolean(resolvedMlModel?.useAceLiquidityTarget))
      : false;
  serverBacktestState.activeMlModelId = strategyId === 'strategy_4_ml_zigzag' ? (resolvedMlModel?.id || null) : null;
  serverBacktestState.activeMlModelName = strategyId === 'strategy_4_ml_zigzag' ? (resolvedMlModel?.name || null) : null;
  serverBacktestState.activeMlModelVersion = strategyId === 'strategy_4_ml_zigzag' ? (resolvedMlModel?.version ?? null) : null;
  serverBacktestState.useAceLiquidityTarget = resolvedUseAce;

  console.log(`[Server Backtest] 🚀 Starting cycle: Dataset=${datasetId}, Exchange=${effectiveExchange}, Mode=${incrementalSync ? 'INCREMENTAL_SYNC' : (forceRedownload ? 'FORCE_REDOWNLOAD' : 'SMART_DB')}, Strategy=${strategyId}${strategyId === 'strategy_4_ml_zigzag' ? `, ML=${resolvedMlModel?.id} (v${resolvedMlModel?.version}, useAce=${resolvedUseAce})` : ''}, ATR=${atrPeriod}, Mult=${atrMultiplier}, minCandles=${minCandles}, minLong=${minCandlesForLongLeg}, minBlue=${minCandlesForBlueLeg}, longMult=${longLegAtrMultiplier}, blueMult=${blueLegAtrMultiplier}, blue%=${maxBlueLegPercent}, breakoutMult=${maxBreakoutAtrMultiplier}, RR=${maxRiskReward}, minATR%=${minAtrPercent}, RSI=${s2RsiThreshold}, minPivotATR=${minEntryPivotAtr}, slSlip=${slSlippagePercent}%, timeStop=${timeStopCandles}, maxPosRatio=${maxPositionToRiskRatio}, capital=${capital}, risk=${riskPercent}%`);

  const processSymbolStrategy = (pair: { symbol: string; baseAsset: string; quoteAsset: string }, candles: CandleData[]) => {
    if (!candles || candles.length < 50) return null;

    const isMlStrategy = strategyId === 'strategy_4_ml_zigzag';
    const atrResult = isMlStrategy ? { atrValues: [] as number[] } : calculateATR(candles, atrPeriod);
    const zzResult = isMlStrategy ? { points: [] as any[] } : calculateAtrZigZag(candles, atrResult.atrValues, atrMultiplier, minCandles);
    const legs = isMlStrategy ? ([] as any[]) : analyzeZigZagLegs(zzResult.points, minCandlesForLongLeg, longLegAtrMultiplier, maxBlueLegPercent, maxBreakoutAtrMultiplier, candles, minCandlesForBlueLeg, blueLegAtrMultiplier);
    const xtMeta = effectiveExchange === 'xt' ? getXtSymbolMeta(toXtSymbol(pair.symbol)) : undefined;

    const stratConfig: any = {
      capital,
      selectedStrategyId: strategyId,
      riskMode,
      riskAmountFixed,
      riskPercent,
      entryCommissionPercent: entryCommission,
      exitCommissionPercent: exitCommission,
      commissionPercent: parseFloat((entryCommission + exitCommission).toFixed(4)),
      slSlippagePercent,
      exchange: effectiveExchange,
      xtContractSize: xtMeta?.contractSize,
      xtMinNotional: xtMeta?.minNotional,
      maxRiskReward,
      maxCandlesToEnter,
      maxTradesPerLeg: 1,
      showOnChart: true,
      noConcurrentPositions: isMlStrategy ? false : cfg.noConcurrentPositions !== false,
      symbol: pair.symbol,
      timeStopEnabled,
      timeStopCandles,
      atrPeriod,
      atrMultiplier,
      minCandles,
      minCandlesForLongLeg,
      longLegAtrMultiplier,
      minCandlesForBlueLeg,
      blueLegAtrMultiplier,
      maxBlueLegPercent,
      maxBreakoutAtrMultiplier,
      maxPositionToRiskRatio,
      optMaxPositionToRiskRatio: maxPositionToRiskRatio,
      minAtrPercent,
      optMinAtrPercent: minAtrPercent,
      s2RsiThreshold,
      optS2RsiThreshold: s2RsiThreshold,
      minEntryPivotAtr,
      optMinEntryPivotAtr: minEntryPivotAtr,
      useAceLiquidityTarget: isMlStrategy ? resolvedUseAce : undefined,
      acePivotLookbackCandles: cfg.acePivotLookbackCandles ?? resolvedMlModel?.acePivotLookbackCandles,
      aceMinRR: cfg.aceMinRR ?? resolvedMlModel?.aceMinRR,
      aceMaxRR: cfg.aceMaxRR ?? resolvedMlModel?.aceMaxRR,
      timeframe,
    };

    let backtestRes: any;
    if (isMlStrategy) {
      backtestRes = runStrategy4MlBacktest(candles, stratConfig, atrResult.atrValues, resolvedMlModel);
    } else if (strategyId === 'strategy_3_ab_midpoint') {
      backtestRes = runStrategy3Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, atrMultiplier, minCandles);
    } else if (strategyId === 'strategy_2_next_pivot') {
      backtestRes = runStrategy2Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, atrMultiplier, minCandles);
    } else {
      backtestRes = runStrategy1Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, atrMultiplier, minCandles);
    }

    const { trades, metrics } = backtestRes;
    let optimalRiskForDD20 = 0;
    if (metrics.maxDrawdownPercent > 0) {
      optimalRiskForDD20 = parseFloat(((effectiveRiskPercent * 19.0) / metrics.maxDrawdownPercent).toFixed(2));
    } else if (metrics.totalTrades > 0) {
      optimalRiskForDD20 = 5.0;
    }

    const lastTrade = trades.length > 0 ? trades[trades.length - 1] : undefined;

    const resultItem = {
      pair,
      stage: 'RAW / PRE-FILTER',
      candlesCount: candles.length,
      minTime: candles[0]?.time || 0,
      maxTime: candles[candles.length - 1]?.time || 0,
      totalTrades: metrics.totalTrades,
      winTrades: metrics.winTrades,
      lossTrades: metrics.lossTrades,
      breakevenTrades: metrics.breakevenTrades || 0,
      activeTrades: metrics.activeTrades,
      winRate: metrics.winRate,
      grossProfit: metrics.grossProfit || 0,
      grossLoss: metrics.grossLoss || 0,
      grossPnl: metrics.grossPnl || 0,
      netProfit: metrics.netProfit,
      netProfitPercent: metrics.netProfitPercent,
      totalProfit: metrics.totalProfit,
      totalLoss: metrics.totalLoss,
      totalFee: metrics.totalFee || 0,
      profitFactor: metrics.profitFactor,
      profitFactorLabel: metrics.profitFactorLabel,
      avgRiskReward: metrics.avgRiskReward,
      maxDrawdown: metrics.maxDrawdown,
      maxDrawdownPercent: metrics.maxDrawdownPercent,
      optimalRiskForDD20,
      openPositionsCount: metrics.openPositionsCount || 0,
      openPositionsUnrealizedPnl: metrics.openPositionsUnrealizedPnl || 0,
      openPositionsFee: metrics.openPositionsFee || 0,
      lastTradeStatus: lastTrade?.status,
      // Keep resultItem lightweight (~250 bytes/symbol); all finished trades are carried once in serverBacktestState.allTrades
      trades: [],
    };

    const finishedTrades = (trades || [])
      .filter((t: any) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'BREAKEVEN')
      .map((t: any, tIdx: number) => ({
        ...t,
        id: `${pair.symbol}-${t.id || tIdx}`,
        symbol: pair.symbol,
        stage: 'RAW / PRE-FILTER',
      }));

    return { resultItem, finishedTrades };
  };

  try {
    const dbInit = await ensureDatabaseInitialized();
    let isDbAvailable = dbInit.success;
    let entries: ServerCandleEntry[] = [];
    let savedSymbolsCount = 0;
    let savedTotalCandles = 0;
    const savedSymbolsList: string[] = [];
    const skippedSymbols: { symbol: string; reason: string }[] = [];

    // 1. Check if dataset already exists in RAM cache or PostgreSQL
    if (!forceRedownload) {
      serverBacktestState.stage = 'downloading';
      serverBacktestState.progress.currentSymbol = isDbAvailable
        ? 'بررسی داده‌های ذخیره‌شده در دیتابیس PostgreSQL...'
        : 'آماده‌سازی دریافت کندل‌ها از صرافی...';

      if (incrementalSync) {
        // When incremental sync is requested, invalidate caches so fresh missing symbols are pulled and saved
        invalidateDatasetCaches(datasetId);
      }
      serverDatasetCandleCache.clear(); // Always avoid keeping massive decoded candle arrays in RAM alongside disk chunks

      if (entries.length === 0) {
        let matchedRow: any = null;
        try {
          matchedRow = await findBestMatchingDataset({
            exchange,
            timeframe,
            startTime,
            endTime,
            explicitDatasetId: !forceRedownload ? datasetId : null,
          });
        } catch (dbLookupErr: any) {
          console.warn('[Server Backtest] Dataset lookup warning:', dbLookupErr?.message || dbLookupErr);
        }
        let dsRes = matchedRow ? { rows: [matchedRow] } : { rows: [] };
        if (matchedRow) {
          datasetId = matchedRow.id;
          serverBacktestState.datasetId = datasetId;
          if (matchedRow.start_time && matchedRow.end_time) {
            serverBacktestState.startTime = Number(matchedRow.start_time);
            serverBacktestState.endTime = Number(matchedRow.end_time);
          }
        }

        if (dsRes.rows.length > 0) {
          // --- SMART INCREMENTAL SYNC: Fetch ONLY missing symbols if requested ---
          if (incrementalSync && symbols && symbols.length > 0) {
            let existingSymbolsList: string[] = [];
            if (dsRes.rows[0].symbols_list) {
              try {
                existingSymbolsList = typeof dsRes.rows[0].symbols_list === 'string' ? JSON.parse(dsRes.rows[0].symbols_list) : dsRes.rows[0].symbols_list;
              } catch {}
            }
            const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            const existingNormSet = new Set(existingSymbolsList.map(norm));
            const missingSymbolsToFetch = symbols.filter((s) => !existingNormSet.has(norm(s)));

            if (missingSymbolsToFetch.length > 0) {
              console.log(`[Server Backtest] 🔄 Smart Incremental Sync: Fetching ${missingSymbolsToFetch.length} missing symbols...`);
              serverBacktestState.stage = 'downloading';
              serverBacktestState.progress = {
                current: 0,
                total: missingSymbolsToFetch.length,
                percent: 0,
                currentSymbol: `دانلود تکمیلی ${missingSymbolsToFetch.length} نماد کسری...`,
              };

              let nextChunkIdx = readLocalDatasetChunks(datasetId).reduce((m, c) => Math.max(m, c.chunkIndex), -1) + 1;
              if (isDbAvailable) {
                try {
                  const maxChunkRes = await pool.query(
                    `SELECT COALESCE(MAX(chunk_index), 0) as max_idx FROM candle_chunks WHERE dataset_id = $1;`,
                    [datasetId]
                  );
                  nextChunkIdx = Math.max(nextChunkIdx, Number(maxChunkRes.rows[0]?.max_idx || 0) + 1);
                } catch {}
              }

              const stepMs = timeframeToMs(timeframe);
              let neededLimit = 5000;
              if (startTime && endTime && endTime > startTime) {
                neededLimit = Math.max(50, Math.ceil((endTime - startTime) / stepMs));
              }

              const queue = [...missingSymbolsToFetch];
              const concurrency = Math.min(Math.max(1, Number(workersCount) || 8), 12, queue.length);
              const appendedEntries: ServerCandleEntry[] = [];
              let incCompleted = 0;

              const incWorker = async () => {
                while (queue.length > 0 && !isCancelled()) {
                  const sym = queue.shift();
                  if (!sym || isCancelled()) break;
                  try {
                    let candles: CandleData[] = [];
                    if (exchange === 'xt') {
                      candles = await fetchXtServerKlines(sym, timeframe, neededLimit, startTime || undefined, endTime || undefined, runAbortController.signal);
                    } else {
                      const clean = sym.replace('_', '').toUpperCase();
                      candles = await fetchServerKlines(clean, timeframe, neededLimit, true, startTime || undefined, endTime || undefined, runAbortController.signal);
                    }
                    if (isCancelled()) break;
                    if (candles && candles.length >= 50) {
                      const baseAsset = sym.includes('_') ? sym.split('_')[0].toUpperCase() : sym.replace(/USDT$/i, '');
                      appendedEntries.push({ pair: { symbol: sym, baseAsset, quoteAsset: 'USDT' }, candles, timeframe });
                    } else {
                      const reason = (!candles || candles.length === 0)
                        ? 'عدم ارائه دیتای کندل توسط صرافی XT در این تایم‌فریم (قرارداد متوقف یا فاقد معامله در فیوچرز)'
                        : `تعداد کندل دریافتی کمتر از ۵۰ کندل است (${candles ? candles.length : 0} کندل)`;
                      skippedSymbols.push({ symbol: sym, reason });
                    }
                  } catch (err: any) {
                    if (!isCancelled()) {
                      console.warn(`[Incremental Worker Error] ${sym}:`, err.message);
                    }
                  } finally {
                    if (!isCancelled()) {
                      incCompleted++;
                      serverBacktestState.progress.current = incCompleted;
                      serverBacktestState.progress.percent = Math.round((incCompleted / missingSymbolsToFetch.length) * 100);
                      serverBacktestState.progress.currentSymbol = `دانلود کسری: ${sym}`;
                    }
                  }
                  if (isCancelled()) break;
                  await abortableSleep(20, runAbortController.signal);
                }
              };

              await Promise.all(Array.from({ length: concurrency }, () => incWorker()));

              if (appendedEntries.length > 0) {
                for (let i = 0; i < appendedEntries.length; i += 4) {
                  const slice = appendedEntries.slice(i, i + 4);
                  const items = slice.map((e) => ({
                    symbol: e.pair.symbol,
                    baseAsset: e.pair.baseAsset,
                    quoteAsset: e.pair.quoteAsset,
                    timeframe: e.timeframe,
                    tuples: e.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]),
                  }));
                  const thisIdx = nextChunkIdx++;
                  writeLocalDatasetChunk(datasetId, thisIdx, items);
                  if (isDbAvailable) {
                    try {
                      await pool.query(
                        `INSERT INTO candle_chunks (dataset_id, chunk_index, items_json, created_at)
                         VALUES ($1, $2, $3, NOW());`,
                        [datasetId, thisIdx, JSON.stringify(items)]
                      );
                    } catch {
                      isDbAvailable = false;
                    }
                  }
                }
                finalizeLocalDatasetCompleteFlag(datasetId, nextChunkIdx);

                const newCandlesCount = appendedEntries.reduce((acc, e) => acc + e.candles.length, 0);
                const totalCandles = Number(dsRes.rows[0].total_candles || 0) + newCandlesCount;
                const mergedSymbols = [...existingSymbolsList, ...appendedEntries.map((e) => e.pair.symbol)];
                const dataSizeBytes = Math.round(totalCandles * 48);
                const dataSizeFormatted = dataSizeBytes > 1048576 ? `${(dataSizeBytes / 1048576).toFixed(1)} MB` : `${(dataSizeBytes / 1024).toFixed(0)} KB`;

                upsertLocalDatasetMeta({
                  ...dsRes.rows[0],
                  id: datasetId,
                  symbol_count: mergedSymbols.length,
                  total_candles: totalCandles,
                  symbols_list: JSON.stringify(mergedSymbols),
                  data_size_bytes: dataSizeBytes,
                  data_size_formatted: dataSizeFormatted,
                });

                if (isDbAvailable) {
                  await pool.query(
                    `UPDATE candle_datasets 
                     SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5, updated_at = NOW()
                     WHERE id = $6;`,
                    [mergedSymbols.length, totalCandles, JSON.stringify(mergedSymbols), dataSizeBytes, dataSizeFormatted, datasetId]
                  ).catch(() => {});
                }
                dsRes.rows[0].symbol_count = mergedSymbols.length;
                dsRes.rows[0].total_candles = totalCandles;
                console.log(`[Server Backtest] ✅ Incremental sync saved ${appendedEntries.length} new symbols into dataset ${datasetId}.`);
              }
            }
          }

          const symbolsFilterSet = buildSymbolFilterSet(symbols);

          serverBacktestState.stage = 'analyzing';
          const estTotalSymbols = symbolsFilterSet ? symbols!.length : (dsRes.rows[0].symbol_count || 771);
          serverBacktestState.progress = { current: 0, total: estTotalSymbols, percent: 0, currentSymbol: 'در حال آماده‌سازی سریع داده‌ها از PostgreSQL...' };

          let processedSymbols = 0;
          let totalCandlesSum = 0;

          if (!isCancelled()) {
            if (exchange === 'xt') {
              await getXtSymbolsOpenApiMap();
            }
            const skippedNormSet = new Set<string>();
            const pushSkippedUnique = (sym: string, reason: string) => {
              const k = (sym || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
              if (!k || skippedNormSet.has(k)) return;
              skippedNormSet.add(k);
              skippedSymbols.push({ symbol: sym, reason });
            };

            await forEachDatasetChunkSymbol(
              datasetId,
              {
                symbols,
                startTime,
                endTime,
                checkStop: isCancelled,
                onProgress: (msg) => {
                  if (!isCancelled()) {
                    serverBacktestState.progress.currentSymbol = msg;
                  }
                },
                onSkipped: (sym, reason) => {
                  if (!isCancelled()) {
                    pushSkippedUnique(sym, reason);
                  }
                },
              },
              (pair, candles) => {
                if (isCancelled()) return;
                if (exchange === 'xt' && isXtNonCryptoOrExcludedSymbol(pair.symbol)) {
                  pushSkippedUnique(pair.symbol, 'نماد غیرکریپتویی/سهامی XT (حذف خودکار)');
                  return;
                }
                const calc = processSymbolStrategy(pair, candles);
                if (isCancelled()) return;
                if (calc) {
                  serverBacktestState.results.push(calc.resultItem);
                  serverBacktestState.allTrades.push(...calc.finishedTrades);
                }
                processedSymbols++;
                totalCandlesSum += candles.length;
                savedSymbolsList.push(pair.symbol);
                serverBacktestState.progress.current = processedSymbols;
                serverBacktestState.progress.percent = Math.min(100, Math.round((processedSymbols / Math.max(1, estTotalSymbols)) * 100));
                serverBacktestState.progress.currentSymbol = pair.symbol;
              }
            );
          }

          savedSymbolsCount = processedSymbols;
          savedTotalCandles = totalCandlesSum;

          if (symbols && symbols.length > 0) {
            const foundSet = new Set(savedSymbolsList.map((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')));
            const alreadySkipped = new Set(skippedSymbols.map((s) => s.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '')));
            for (const s of symbols) {
              const clean = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
              if (!foundSet.has(clean) && !alreadySkipped.has(clean)) {
                skippedSymbols.push({
                  symbol: s,
                  reason: 'عدم وجود دیتای کندل در دیتابیس یا عدم ارائه کندل توسط صرافی XT در این بازه زمانی',
                });
              }
            }
          }
          serverBacktestState.skippedSymbols = skippedSymbols;
        }
      }
    }

    // 2. If RAM cache already contains entries, run parallel workers
    if (entries.length > 0) {
      serverBacktestState.stage = 'analyzing';
      const isFullScan = !symbols || symbols.length === 0;
      const symbolsFilterSet = !isFullScan && symbols && symbols.length > 0
        ? new Set(symbols.map((s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')))
        : null;

      const activeEntries = symbolsFilterSet
        ? entries.filter((e) => symbolsFilterSet.has((e.pair.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '')))
        : entries;

      const total = activeEntries.length;
      serverBacktestState.progress = { current: 0, total, percent: 0, currentSymbol: 'محاسبه استراتژی روی نمادهای انتخابی...' };

      const queue = [...activeEntries];
      const concurrency = Math.min(Math.max(1, Number(workersCount) || 16), activeEntries.length || 1);
      let completed = 0;

      const worker = async () => {
        while (queue.length > 0 && !isCancelled()) {
          const entry = queue.shift();
          if (!entry || isCancelled()) break;

          try {
            if (exchange === 'xt' && isXtNonCryptoOrExcludedSymbol(entry.pair.symbol)) {
              continue;
            }
            const activeCandles = filterCandlesByMsRange(entry.candles || [], startTime, endTime);
            if (activeCandles.length >= 50 && !isCancelled()) {
              const calculated = processSymbolStrategy(entry.pair, activeCandles);
              if (calculated && !isCancelled()) {
                serverBacktestState.results.push(calculated.resultItem);
                serverBacktestState.allTrades.push(...calculated.finishedTrades);
              }
            }
          } catch (err: any) {
            if (!isCancelled()) {
              console.warn(`[Backtest Calc Error] ${entry.pair.symbol}:`, err.message);
            }
          } finally {
            if (!isCancelled()) {
              completed++;
              serverBacktestState.progress.current = completed;
              serverBacktestState.progress.percent = total > 0 ? Math.round((completed / total) * 100) : 100;
              serverBacktestState.progress.currentSymbol = entry.pair.symbol;
            }
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      savedSymbolsCount = activeEntries.length;
      savedTotalCandles = activeEntries.reduce((acc, e) => acc + (e.candles ? e.candles.length : 0), 0);
      for (const e of activeEntries) {
        savedSymbolsList.push(e.pair.symbol);
      }
    } else if (savedSymbolsCount === 0 && !isCancelled()) {
      if (scanMode === 'cached') {
        throw new Error('داده‌های کندل این بازه زمانی در دیتابیس PostgreSQL یافت نشد. لطفاً ابتدا اسکن کامل را انجام دهید.');
      }
      // 3. Download from exchange with STREAMING DIRECT-TO-POSTGRESQL & ZERO RAM BLOAT
      serverBacktestState.stage = 'downloading';
      invalidateDatasetCaches(datasetId);
      serverDatasetCandleCache.clear(); // Free old cache immediately to prevent memory leak

      let targetSymbols = symbols && symbols.length > 0 ? [...symbols] : [];

      if (targetSymbols.length === 0) {
        if (exchange === 'xt') {
          const xtPairs = await fetchXtServerPairs();
          targetSymbols = xtPairs.filter((p) => p.isApiSupported !== false).slice(0, 1000).map((p) => p.symbol);
        } else {
          const sPairs = await fetchServerPairs('futures', 1000);
          targetSymbols = sPairs.map((p) => p.symbol);
        }
      }

      const total = targetSymbols.length;
      serverBacktestState.requestedSymbolsCount = total;
      serverBacktestState.progress.total = total;
      serverBacktestState.progress.current = 0;
      serverBacktestState.progress.percent = 0;

      const isFutures = exchange !== 'spot';

      const rangeName = `بازه ${exchange.toUpperCase()} ${timeframe} (${startTime ? new Date(startTime).toLocaleDateString('fa-IR') : 'آغاز'} تا ${endTime ? new Date(endTime).toLocaleDateString('fa-IR') : 'اکنون'})`;
      upsertLocalDatasetMeta({
        id: datasetId,
        name: rangeName,
        user_id: 'amir',
        timeframe,
        exchange,
        start_time: startTime ? String(startTime) : '0',
        end_time: endTime ? String(endTime) : '0',
        symbol_count: 0,
        total_candles: 0,
        symbols_list: '[]',
        status: 'DOWNLOADING',
      });

      // Clean prior range data in PostgreSQL before fresh write (non-fatal if DB unavailable)
      if (isDbAvailable) {
        try {
          await pool.query(`DELETE FROM candle_chunks WHERE dataset_id = $1;`, [datasetId]);
          await pool.query(`DELETE FROM candle_datasets WHERE id = $1;`, [datasetId]);

          await pool.query(
            `INSERT INTO candle_datasets (id, name, user_id, timeframe, exchange, start_time, end_time, status, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
             ON CONFLICT (id) DO UPDATE SET status = $8, updated_at = NOW();`,
            [datasetId, rangeName, 'amir', timeframe, exchange, startTime ? String(startTime) : '0', endTime ? String(endTime) : '0', 'DOWNLOADING']
          );
        } catch (dbInitWriteErr: any) {
          console.warn('[Server Backtest] PostgreSQL write init skipped, running backtest with local disk chunks:', dbInitWriteErr?.message || dbInitWriteErr);
          isDbAvailable = false;
        }
      }

      let chunkIdx = 0;
      let batchToSave: ServerCandleEntry[] = [];
      let isFlushing = false;
      let consecutiveDbChunkErrors = 0;
      const queue = [...targetSymbols];
      const concurrency = Math.min(Math.max(1, Number(workersCount) || 8), 12, targetSymbols.length);
      let completedCount = 0;

      const stepMs = timeframeToMs(timeframe);
      let neededLimit = 5000;
      if (startTime && endTime && endTime > startTime) {
        neededLimit = Math.max(50, Math.ceil((endTime - startTime) / stepMs));
      }

      // Thread-safe streaming batch flusher to local disk chunks AND PostgreSQL
      const flushBatchToDatabase = async (force: boolean = false) => {
        if (isFlushing) return;
        const currentBatchCandles = batchToSave.reduce((sum, e) => sum + e.candles.length, 0);
        if (!force && batchToSave.length < 2 && currentBatchCandles < 15000) {
          return;
        }
        isFlushing = true;
        try {
          while (batchToSave.length > 0) {
            let sliceCount = 0;
            let candCount = 0;
            for (let i = 0; i < batchToSave.length; i++) {
              sliceCount++;
              candCount += batchToSave[i].candles.length;
              if (candCount >= 15000 || sliceCount >= 2) break;
            }
            const toFlush = batchToSave.splice(0, sliceCount);
            if (toFlush.length === 0) break;

            for (const e of toFlush) {
              savedSymbolsCount++;
              savedTotalCandles += e.candles.length;
              savedSymbolsList.push(e.pair.symbol);
            }

            const dataSizeBytes = Math.round(savedTotalCandles * 48);
            const dataSizeFormatted = dataSizeBytes > 1048576 ? `${(dataSizeBytes / 1048576).toFixed(1)} MB` : `${(dataSizeBytes / 1024).toFixed(0)} KB`;
            const symbolsListJson = JSON.stringify(savedSymbolsList);

            serverBacktestState.symbolCount = savedSymbolsCount;
            serverBacktestState.totalCandles = savedTotalCandles;
            serverBacktestState.dataSizeFormatted = dataSizeFormatted;

            const thisChunkIdx = chunkIdx++;
            const items = toFlush.map((e) => ({
              symbol: e.pair.symbol,
              baseAsset: e.pair.baseAsset,
              quoteAsset: e.pair.quoteAsset,
              timeframe: e.timeframe,
              tuples: e.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]),
            }));

            // Always persist chunks + metadata locally so ML training, optimizer, and range-status work even if PostgreSQL is offline
            writeLocalDatasetChunk(datasetId, thisChunkIdx, items);
            upsertLocalDatasetMeta({
              id: datasetId,
              name: rangeName,
              timeframe,
              exchange,
              start_time: startTime ? String(startTime) : '0',
              end_time: endTime ? String(endTime) : '0',
              symbol_count: savedSymbolsCount,
              total_candles: savedTotalCandles,
              symbols_list: symbolsListJson,
              data_size_bytes: dataSizeBytes,
              data_size_formatted: dataSizeFormatted,
              chunk_count: thisChunkIdx + 1,
              status: 'DOWNLOADING',
            });

            if (isDbAvailable) {
              try {
                const payloadStr = JSON.stringify(items);
                // 1. Insert chunk with automatic retry on transient PG timeout
                await withDbRetry(
                  () =>
                    pool.query(
                      `INSERT INTO candle_chunks (dataset_id, chunk_index, items_json, created_at)
                       VALUES ($1, $2, $3, NOW());`,
                      [datasetId, thisChunkIdx, payloadStr]
                    ),
                  2,
                  1000
                );

                // 2. Incrementally update candle_datasets so PostgreSQL ALWAYS shows exact progress and candles count
                await withDbRetry(
                  () =>
                    pool.query(
                      `UPDATE candle_datasets 
                       SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
                           status = 'DOWNLOADING', updated_at = NOW()
                       WHERE id = $6;`,
                      [savedSymbolsCount, savedTotalCandles, symbolsListJson, dataSizeBytes, dataSizeFormatted, datasetId]
                    ),
                  2,
                  1000
                );
                consecutiveDbChunkErrors = 0;
              } catch (err: any) {
                consecutiveDbChunkErrors++;
                console.warn(`[Chunk & Dataset Save Warning #${consecutiveDbChunkErrors}]:`, err.message);
                if (consecutiveDbChunkErrors >= 5) {
                  isDbAvailable = false;
                }
              }
            }
          }
        } finally {
          isFlushing = false;
        }
      };

      const worker = async () => {
        while (queue.length > 0 && !isCancelled()) {
          const sym = queue.shift();
          if (!sym || isCancelled()) break;

          try {
            let candles: CandleData[] = [];
            if (exchange === 'xt') {
              candles = await fetchXtServerKlines(sym, timeframe, neededLimit, startTime || undefined, endTime || undefined, runAbortController.signal);
            } else {
              const clean = sym.replace('_', '').toUpperCase();
              candles = await fetchServerKlines(clean, timeframe, neededLimit, isFutures, startTime || undefined, endTime || undefined, runAbortController.signal);
            }

            if (isCancelled()) break;

            if (candles && candles.length >= 50) {
              const baseAsset = sym.includes('_') ? sym.split('_')[0].toUpperCase() : sym.replace(/USDT$/i, '');
              const pair = { symbol: sym, baseAsset, quoteAsset: 'USDT' };
              const entry: ServerCandleEntry = { pair, candles, timeframe };

              // Add to pending save batch (will be flushed and freed from RAM immediately)
              batchToSave.push(entry);

              // IMMEDIATELY compute strategy for this pair and STREAM live results!
              const calculated = processSymbolStrategy(pair, candles);
              if (calculated && !isCancelled()) {
                serverBacktestState.results.push(calculated.resultItem);
                serverBacktestState.allTrades.push(...calculated.finishedTrades);
              }

              // Flush to PostgreSQL in small batches so RAM never bloats
              if (!isCancelled()) {
                await flushBatchToDatabase(false);
              }
            } else {
              const reason = (!candles || candles.length === 0)
                ? 'عدم ارائه دیتای کندل توسط صرافی XT در این تایم‌فریم (قرارداد متوقف یا فاقد معامله در فیوچرز)'
                : `تعداد کندل دریافتی کمتر از ۵۰ کندل است (${candles ? candles.length : 0} کندل)`;
              skippedSymbols.push({ symbol: sym, reason });
            }
          } catch (err: any) {
            if (!isCancelled()) {
              console.warn(`[Backtest Worker Error] ${sym}:`, err.message);
            }
          } finally {
            if (!isCancelled()) {
              completedCount++;
              serverBacktestState.progress.current = completedCount;
              serverBacktestState.progress.percent = Math.round((completedCount / total) * 100);
              serverBacktestState.progress.currentSymbol = sym;
            }
          }

          if (isCancelled()) break;
          await abortableSleep(20, runAbortController.signal);
        }
      };

      // Run parallel workers in Node.js backend
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      // Save any remaining batch to PostgreSQL only if this run is still active
      if (isActiveRun() && batchToSave.length > 0) {
        await flushBatchToDatabase(true);
      }
    }

    // Handle user manual cancellation / stop
    if (isCancelled()) {
      if (!isActiveRun()) return;
      serverBacktestState.isScanning = false;
      serverBacktestState.stage = 'idle';

      const totalCandles = savedTotalCandles;
      const dataSizeBytes = Math.round(totalCandles * 48);
      const dataSizeFormatted = dataSizeBytes > 1048576 ? `${(dataSizeBytes / 1048576).toFixed(1)} MB` : `${(dataSizeBytes / 1024).toFixed(0)} KB`;
      const symbolsListJson = JSON.stringify(savedSymbolsList);

      serverBacktestState.symbolCount = savedSymbolsCount;
      serverBacktestState.totalCandles = totalCandles;
      serverBacktestState.dataSizeFormatted = dataSizeFormatted;

      // Ensure dataset is marked COMPLETED in local cache AND PostgreSQL with partial data so optimizer & stats work immediately
      serverBacktestState.skippedSymbols = skippedSymbols;
      const stoppedResultsJson = JSON.stringify({
        results: serverBacktestState.results,
        allTrades: serverBacktestState.allTrades,
        skippedSymbols: serverBacktestState.skippedSymbols,
        requestedSymbolsCount: serverBacktestState.requestedSymbolsCount,
      });
      const localStopChunkCount = countLocalDatasetChunks(datasetId);
      if (localStopChunkCount > 0) {
        // NEVER write _complete.flag on a stopped/partial scan — otherwise future runs would think only partial chunks exist!
        if (forceRedownload) {
          upsertLocalDatasetMeta({
            id: datasetId,
            symbol_count: savedSymbolsCount,
            total_candles: totalCandles,
            symbols_list: symbolsListJson,
            data_size_bytes: dataSizeBytes,
            data_size_formatted: dataSizeFormatted,
            status: 'COMPLETED',
            results_json: stoppedResultsJson,
            strategy_id: strategyId,
            strategy_config_json: JSON.stringify(cfg),
            chunk_count: localStopChunkCount,
          });
        } else {
          upsertLocalDatasetMeta({
            id: datasetId,
            status: 'COMPLETED',
            results_json: stoppedResultsJson,
            strategy_id: strategyId,
            strategy_config_json: JSON.stringify(cfg),
          });
        }
      }
      if (isDbAvailable) {
        try {
          if (!forceRedownload) {
            await pool.query(
              `UPDATE candle_datasets 
               SET status = 'COMPLETED', results_json = $1, strategy_id = $2, strategy_config_json = $3, updated_at = NOW()
               WHERE id = $4;`,
              [stoppedResultsJson, strategyId, JSON.stringify(cfg), datasetId]
            );
          } else {
            await pool.query(
              `UPDATE candle_datasets 
               SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
                   status = 'COMPLETED', results_json = $6, strategy_id = $7, strategy_config_json = $8, updated_at = NOW()
               WHERE id = $9;`,
              [savedSymbolsCount, totalCandles, symbolsListJson, dataSizeBytes, dataSizeFormatted, stoppedResultsJson, strategyId, JSON.stringify(cfg), datasetId]
            );
          }
          console.log(`[Server Backtest] ⏸️ Scan stopped gracefully by user for ${datasetId}.`);
        } catch (err: any) {
          console.warn('[Server Backtest] Warning saving stopped state:', err.message);
        }
      }
      return;
    }

    if (savedSymbolsCount === 0 && serverBacktestState.results.length === 0) {
      throw new Error('هیچ داده کندلی در این بازه زمانی از صرافی دریافت نشد.');
    }

    const totalCandles = savedTotalCandles;
    const dataSizeBytes = Math.round(totalCandles * 48);
    const dataSizeFormatted = dataSizeBytes > 1048576 ? `${(dataSizeBytes / 1048576).toFixed(1)} MB` : `${(dataSizeBytes / 1024).toFixed(0)} KB`;
    const symbolsListJson = JSON.stringify(savedSymbolsList);

    if (!isActiveRun()) return;
    serverBacktestState.symbolCount = savedSymbolsCount;
    serverBacktestState.totalCandles = totalCandles;
    serverBacktestState.dataSizeFormatted = dataSizeFormatted;
    serverBacktestState.skippedSymbols = skippedSymbols;
    serverBacktestState.lastRunAt = new Date().toISOString();
    serverBacktestState.progress.current = serverBacktestState.progress.total || savedSymbolsCount;
    serverBacktestState.progress.percent = 100;
    serverBacktestState.progress.currentSymbol = 'پایان اسکن';
    serverBacktestState.stage = 'completed';
    serverBacktestState.isScanning = false;

    const persistedCfg = {
      ...cfg,
      engineVersion: ENGINE_PARITY_VERSION,
      activeMlModelId: strategyId === 'strategy_4_ml_zigzag' ? resolvedMlModel?.id : undefined,
      activeMlModelVersion: strategyId === 'strategy_4_ml_zigzag' ? resolvedMlModel?.version : undefined,
      activeMlMax3BarMovePct: strategyId === 'strategy_4_ml_zigzag' ? (resolvedMlModel?.max3BarMovePct ?? 0) : undefined,
      activeMlMaxAdverseVolDelta3: strategyId === 'strategy_4_ml_zigzag' ? (resolvedMlModel?.maxAdverseVolDelta3 ?? 0) : undefined,
      useAceLiquidityTarget: strategyId === 'strategy_4_ml_zigzag' ? resolvedUseAce : undefined,
      exchange: effectiveExchange,
      slSlippagePercent,
      entryCommissionPercent: entryCommission,
      exitCommissionPercent: exitCommission,
      capital,
      riskMode,
      riskAmountFixed,
      riskPercent,
      maxCandlesToEnter,
      noConcurrentPositions: cfg.noConcurrentPositions !== false,
      timeStopEnabled,
      timeStopCandles,
      maxPositionToRiskRatio,
      minAtrPercent,
      optMinAtrPercent: minAtrPercent,
      s2RsiThreshold,
      optS2RsiThreshold: s2RsiThreshold,
      minEntryPivotAtr,
      optMinEntryPivotAtr: minEntryPivotAtr,
      startTime: toMsSafe(startTime),
      endTime: toMsSafe(endTime),
      symbolsSignature: computeSymbolsSignature(symbols),
    };
    const resultsJson = JSON.stringify({
      results: serverBacktestState.results,
      allTrades: serverBacktestState.allTrades,
      skippedSymbols: serverBacktestState.skippedSymbols,
      requestedSymbolsCount: serverBacktestState.requestedSymbolsCount,
    });

    const localFinalChunkCount = countLocalDatasetChunks(datasetId);
    if (localFinalChunkCount > 0) {
      // Only write _complete.flag here when this run freshly downloaded the full dataset;
      // cached runs rely on ensureDatasetChunksCachedOnDisk's DB-verified chunk count so _complete.flag is never poisoned!
      if (forceRedownload) {
        finalizeLocalDatasetCompleteFlag(datasetId, localFinalChunkCount);
        upsertLocalDatasetMeta({
          id: datasetId,
          timeframe,
          exchange: effectiveExchange,
          start_time: startTime ? String(startTime) : '0',
          end_time: endTime ? String(endTime) : '0',
          symbol_count: savedSymbolsCount,
          total_candles: totalCandles,
          symbols_list: symbolsListJson,
          data_size_bytes: dataSizeBytes,
          data_size_formatted: dataSizeFormatted,
          status: 'COMPLETED',
          results_json: resultsJson,
          strategy_id: strategyId,
          strategy_config_json: JSON.stringify(persistedCfg),
          chunk_count: localFinalChunkCount,
        });
      } else {
        upsertLocalDatasetMeta({
          id: datasetId,
          status: 'COMPLETED',
          results_json: resultsJson,
          strategy_id: strategyId,
          strategy_config_json: JSON.stringify(persistedCfg),
        });
      }
    }

    // Persist authoritative cross-browser last-backtest snapshot to disk (data/last-backtest.json)
    saveLastBacktestSnapshot({
      datasetId,
      exchange: effectiveExchange,
      timeframe,
      startTime: toMsSafe(startTime) || null,
      endTime: toMsSafe(endTime) || null,
      strategyId,
      strategyConfig: persistedCfg,
      symbols: Array.isArray(symbols) && symbols.length > 0 ? symbols : savedSymbolsList,
      savedSymbolsList,
      symbolCount: savedSymbolsCount,
      totalCandles,
      dataSizeFormatted,
      lastRunAt: serverBacktestState.lastRunAt,
      results: serverBacktestState.results,
      allTrades: serverBacktestState.allTrades,
      skippedSymbols: serverBacktestState.skippedSymbols,
      requestedSymbolsCount: serverBacktestState.requestedSymbolsCount,
    });

    // 4. Persist final results in PostgreSQL safely (non-blocking)
    if (isDbAvailable) {
      try {
        if (!forceRedownload) {
          await pool.query(
            `UPDATE candle_datasets 
             SET status = 'COMPLETED', results_json = $1, strategy_id = $2, strategy_config_json = $3, updated_at = NOW()
             WHERE id = $4;`,
            [resultsJson, strategyId, JSON.stringify(persistedCfg), datasetId]
          );
        } else {
          await pool.query(
            `UPDATE candle_datasets 
             SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
                 status = 'COMPLETED', results_json = $6, strategy_id = $7, strategy_config_json = $8, updated_at = NOW()
             WHERE id = $9;`,
            [savedSymbolsCount, totalCandles, symbolsListJson, dataSizeBytes, dataSizeFormatted, resultsJson, strategyId, JSON.stringify(persistedCfg), datasetId]
          );
        }
        console.log(`[Server Backtest] ✅ Completed backtest for ${datasetId} on ${serverBacktestState.results.length} pairs in PostgreSQL.`);
      } catch (dbErr: any) {
        console.warn(`[Server Backtest] Warning: Could not update candle_datasets status in PostgreSQL:`, dbErr.message);
      }
    } else {
      console.log(`[Server Backtest] ✅ Completed backtest for ${datasetId} on ${serverBacktestState.results.length} pairs (saved to local disk cache).`);
    }
  } catch (err: any) {
    if (!isActiveRun() || runAbortController.signal.aborted) {
      return;
    }
    console.error(`[Server Backtest] ❌ Backtest error:`, err.message);
    serverBacktestState.isScanning = false;
    serverBacktestState.stage = 'error';
    serverBacktestState.errorMsg = err.message;
  }
}

// 6.5.0 Intelligent Dataset Coverage Calculator
async function computeDatasetCoverage(
  row: any,
  requestedExchange: string,
  requestedSymbols: string[] | null | undefined,
  startTime?: number | null,
  endTime?: number | null
) {
  const memeAliasNormMap: Record<string, string> = {
    'PEPEUSDT': '1000PEPEUSDT',
    'SHIBUSDT': '1000SHIBUSDT',
    'BONKUSDT': '1000BONKUSDT',
    'FLOKIUSDT': '1000FLOKIUSDT',
    'LUNCUSDT': '1000LUNCUSDT',
    'RATSUSDT': '1000RATSUSDT',
    'SATSUSDT': '1000SATSUSDT',
    'XECUSDT': '1000XECUSDT',
    'CATUSDT': '1000CATUSDT',
    'CHEEMSUSDT': '1000CHEEMSUSDT',
    'BTTUSDT': '1000BTTUSDT',
  };
  const norm = (s: string) => {
    const raw = (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return memeAliasNormMap[raw] || raw;
  };

  let dbSymbolsList: string[] = [];
  if (row.symbols_list) {
    try {
      dbSymbolsList = typeof row.symbols_list === 'string' ? JSON.parse(row.symbols_list) : row.symbols_list;
    } catch {}
  }

  // If symbols_list is empty in candle_datasets row, extract symbols from candle_chunks
  if (!Array.isArray(dbSymbolsList) || dbSymbolsList.length === 0) {
    try {
      const chunkRes = await pool.query(
        `SELECT items_json FROM candle_chunks WHERE dataset_id = $1 LIMIT 50;`,
        [row.id]
      );
      const set = new Set<string>();
      for (const cr of chunkRes.rows) {
        try {
          const items = JSON.parse(cr.items_json);
          for (const it of items) {
            if (it.symbol) set.add(it.symbol);
          }
        } catch {}
      }
      dbSymbolsList = Array.from(set);
    } catch {}
  }

  const reqExLower = (requestedExchange || 'xt').toLowerCase();
  if (reqExLower === 'xt') {
    await getXtSymbolsOpenApiMap().catch(() => {});
  }

  let dbTradFiExcludedCount = 0;
  let dbCryptoSymbolsCount = 0;
  const dbNormMap = new Map<string, string>();
  for (const s of dbSymbolsList) {
    dbNormMap.set(norm(s), s);
    if (reqExLower === 'xt' && isXtNonCryptoOrExcludedSymbol(s)) {
      dbTradFiExcludedCount++;
    } else {
      dbCryptoSymbolsCount++;
    }
  }
  const rawDbCount = dbSymbolsList.length || Number(row.symbol_count || 0);
  if (dbCryptoSymbolsCount === 0 && rawDbCount > 0 && dbSymbolsList.length === 0) {
    dbCryptoSymbolsCount = rawDbCount;
  }

  const reqList = Array.isArray(requestedSymbols) && requestedSymbols.length > 0 ? requestedSymbols : [];

  const availableSymbols: string[] = [];
  const missingSymbols: string[] = [];
  const reqNormSet = new Set<string>();

  for (const s of reqList) {
    const n = norm(s);
    reqNormSet.add(n);
    if (dbNormMap.has(n)) {
      availableSymbols.push(s);
    } else {
      missingSymbols.push(s);
    }
  }

  const surplusSymbols: string[] = [];
  let surplusTradFiCount = 0;
  let surplusCryptoCount = 0;
  for (const s of dbSymbolsList) {
    const n = norm(s);
    if (reqList.length > 0 && !reqNormSet.has(n)) {
      surplusSymbols.push(s);
      if (reqExLower === 'xt' && isXtNonCryptoOrExcludedSymbol(s)) {
        surplusTradFiCount++;
      } else {
        surplusCryptoCount++;
      }
    }
  }

  const dbStart = row.start_time ? Number(row.start_time) : 0;
  const dbEnd = row.end_time ? Number(row.end_time) : 0;
  const reqStart = startTime ? Number(startTime) : 0;
  const reqEnd = endTime ? Number(endTime) : 0;

  const ONE_DAY_MS = 86400000;
  let missingEarlierDays = 0;
  let missingNewerDays = 0;

  if (reqStart > 0 && dbStart > 0 && dbStart > (reqStart + ONE_DAY_MS)) {
    missingEarlierDays = Math.round((dbStart - reqStart) / ONE_DAY_MS);
  }
  if (reqEnd > 0 && dbEnd > 0 && (reqEnd - ONE_DAY_MS) > dbEnd) {
    missingNewerDays = Math.round((reqEnd - dbEnd) / ONE_DAY_MS);
  }

  const reqDays = (reqStart > 0 && reqEnd > reqStart)
    ? Math.round((reqEnd - reqStart) / ONE_DAY_MS)
    : (dbEnd > dbStart ? Math.round((dbEnd - dbStart) / ONE_DAY_MS) : 0);
  const dbDays = (dbStart > 0 && dbEnd > dbStart) ? Math.round((dbEnd - dbStart) / ONE_DAY_MS) : 0;

  const formatFa = (ts: number) => {
    if (!ts || isNaN(ts) || ts <= 0) return '';
    try {
      return new Date(ts).toLocaleDateString('fa-IR');
    } catch {
      return '';
    }
  };

  const reqStartDateFormatted = reqStart > 0 ? formatFa(reqStart) : '';
  const reqEndDateFormatted = reqEnd > 0 ? formatFa(reqEnd) : '';
  const dbStartDateFormatted = dbStart > 0 ? formatFa(dbStart) : '';
  const dbEndDateFormatted = dbEnd > 0 ? formatFa(dbEnd) : '';

  let timeCoveragePct = 100;
  if (reqDays > 0 && (missingEarlierDays > 0 || missingNewerDays > 0)) {
    const coveredDays = Math.max(0, reqDays - missingEarlierDays - missingNewerDays);
    timeCoveragePct = Math.round((coveredDays / reqDays) * 100);
  }

  const symbolCoveragePct = reqList.length > 0
    ? Math.round((availableSymbols.length / reqList.length) * 100)
    : 100;

  const isExchangeMatch = (row.exchange || 'xt').toLowerCase() === reqExLower;

  return {
    isExchangeMatch,
    datasetExchange: (row.exchange || 'xt').toLowerCase(),
    requestedExchange: reqExLower,
    requestedSymbolsCount: reqList.length,
    dbSymbolsCount: rawDbCount,
    dbCryptoSymbolsCount,
    dbTradFiExcludedCount,
    availableSymbolsCount: reqList.length > 0 ? availableSymbols.length : dbCryptoSymbolsCount,
    missingSymbolsCount: missingSymbols.length,
    surplusSymbolsCount: surplusSymbols.length,
    surplusTradFiCount,
    surplusCryptoCount,
    symbolCoveragePct,
    missingSymbols: missingSymbols.slice(0, 100),
    missingSymbolsAllCount: missingSymbols.length,
    surplusSymbols: surplusSymbols.slice(0, 50),
    availableSymbolsList: availableSymbols,
    reqDays,
    dbDays,
    reqStartDateFormatted,
    reqEndDateFormatted,
    dbStartDateFormatted,
    dbEndDateFormatted,
    timeCoveragePct,
    missingEarlierDays: Math.max(0, missingEarlierDays),
    missingNewerDays: Math.max(0, missingNewerDays),
    isTimeFullyCovered: (missingEarlierDays <= 0 && missingNewerDays <= 0),
    hasDiscrepancy: (missingSymbols.length > 0 || missingEarlierDays > 0 || missingNewerDays > 0 || surplusCryptoCount > 0 || !isExchangeMatch),
  };
}

// Handler for range-status (shared by GET and POST)
async function handleRangeStatusQuery(params: {
  exchange?: string;
  timeframe?: string;
  startTime?: number | null;
  endTime?: number | null;
  datasetId?: string | null;
  symbols?: string[] | string;
  includeTrades?: boolean;
}) {
  const exchange = (params.exchange || 'xt').toString().toLowerCase();
  const timeframe = (params.timeframe || '5m').toString();
  const startTime = params.startTime ? Number(params.startTime) : null;
  const endTime = params.endTime ? Number(params.endTime) : null;
  const explicitDatasetId = params.datasetId ? params.datasetId.toString() : null;

  let rawSymbols: string[] = [];
  if (Array.isArray(params.symbols)) {
    rawSymbols = params.symbols.map((s) => String(s).trim()).filter(Boolean);
  } else if (typeof params.symbols === 'string' && params.symbols.trim()) {
    rawSymbols = params.symbols.split(',').map((s) => s.trim()).filter(Boolean);
  }

  let matchedRow: any = null;
  try {
    matchedRow = await findBestMatchingDataset({
      exchange,
      timeframe,
      startTime,
      endTime,
      explicitDatasetId,
    });
  } catch {
    matchedRow = null;
  }

  if (!matchedRow) {
    const fallbackId = explicitDatasetId || getRangeDatasetId(exchange, timeframe, startTime, endTime);
    const reqDays = (startTime && endTime && endTime > startTime) ? Math.round((endTime - startTime) / 86400000) : 90;
    const availableDatasetsSummary: Array<{ id: string; exchange: string; timeframe: string; symbolCount: number; totalCandles: number }> = [];
    try {
      const initCheck = await ensureDatabaseInitialized();
      if (initCheck.success) {
        const otherRes = await withDbRetry(
          () =>
            pool.query(
              `SELECT id, exchange, timeframe, symbol_count, total_candles
               FROM candle_datasets
               WHERE total_candles > 0 OR status = 'COMPLETED'
               ORDER BY total_candles DESC, updated_at DESC
               LIMIT 10;`
            ),
          1,
          500
        );
        for (const r of otherRes.rows) {
          availableDatasetsSummary.push({
            id: r.id,
            exchange: String(r.exchange || 'xt').toLowerCase(),
            timeframe: String(r.timeframe || '5m'),
            symbolCount: Number(r.symbol_count || 0),
            totalCandles: Number(r.total_candles || 0),
          });
        }
      }
    } catch {}
    if (availableDatasetsSummary.length === 0) {
      for (const ld of listLocalDatasets().slice(0, 10)) {
        if (Number(ld.total_candles || 0) > 0) {
          availableDatasetsSummary.push({
            id: ld.id,
            exchange: String(ld.exchange || 'xt').toLowerCase(),
            timeframe: String(ld.timeframe || '5m'),
            symbolCount: Number(ld.symbol_count || 0),
            totalCandles: Number(ld.total_candles || 0),
          });
        }
      }
    }
    return {
      success: true,
      exists: false,
      datasetId: fallbackId,
      availableDatasetsSummary,
      coverage: {
        isExchangeMatch: true,
        requestedExchange: exchange,
        datasetExchange: exchange,
        requestedSymbolsCount: rawSymbols.length,
        dbSymbolsCount: 0,
        dbCryptoSymbolsCount: 0,
        dbTradFiExcludedCount: 0,
        availableSymbolsCount: 0,
        missingSymbolsCount: rawSymbols.length,
        surplusSymbolsCount: 0,
        symbolCoveragePct: 0,
        missingSymbols: rawSymbols.slice(0, 100),
        reqDays,
        dbDays: 0,
        reqStartDateFormatted: startTime ? new Date(startTime).toLocaleDateString('fa-IR') : '',
        reqEndDateFormatted: endTime ? new Date(endTime).toLocaleDateString('fa-IR') : '',
        dbStartDateFormatted: '',
        dbEndDateFormatted: '',
        timeCoveragePct: 0,
        missingEarlierDays: 0,
        missingNewerDays: 0,
        isTimeFullyCovered: false,
        hasDiscrepancy: true,
      },
    };
  }

  const row = matchedRow;
  let datasetId = row.id;

  const formatBytesHuman = (bytes: number): string => {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
    if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
    return `${b} B`;
  };

  // Always verify actual candle_chunks stats in PostgreSQL (fast indexed aggregate query)
  let dbChunksCount = 0;
  let dbChunkRowsCount = 0;
  let dbRealBytes = 0;
  let chunkStatsVerified = false;
  const diskChunksCount = countLocalDatasetChunks(datasetId);

  try {
    const chStatRes = await pool.query(
      `SELECT COUNT(DISTINCT chunk_index)::int AS db_chunks,
              COUNT(*)::int AS db_chunk_rows,
              COALESCE(SUM(length(items_json)), 0)::bigint AS db_json_bytes
       FROM candle_chunks
       WHERE dataset_id = $1;`,
      [datasetId]
    );
    if (chStatRes.rows.length > 0) {
      dbChunksCount = Number(chStatRes.rows[0].db_chunks || 0);
      dbChunkRowsCount = Number(chStatRes.rows[0].db_chunk_rows || 0);
      dbRealBytes = Number(chStatRes.rows[0].db_json_bytes || 0);
      chunkStatsVerified = true;
    }
  } catch (statErr: any) {
    console.warn('[Range-Status Chunk Stat Warning]:', statErr.message);
  }

  // Fallback to local disk chunk sizes if DB wasn't reachable
  if (!chunkStatsVerified && diskChunksCount > 0) {
    try {
      const dir = path.join(getCandleChunksBaseDir(), datasetId);
      const files = fs.readdirSync(dir).filter((f) => f.startsWith('chunk_') && f.endsWith('.json'));
      let localBytes = 0;
      for (const f of files) {
        try {
          localBytes += fs.statSync(path.join(dir, f)).size;
        } catch {}
      }
      dbChunksCount = diskChunksCount;
      dbRealBytes = localBytes;
    } catch {}
  }

  // Self-healing: if dataset exists in PostgreSQL with chunks, but total_candles or symbol_count is 0, auto-calculate in small safe batches (zero OOM)
  if ((!row.total_candles || Number(row.total_candles) === 0 || !row.symbol_count || Number(row.symbol_count) === 0) && dbChunksCount > 0) {
    try {
      const idxRes = await pool.query(
        `SELECT DISTINCT chunk_index FROM candle_chunks WHERE dataset_id = $1 ORDER BY chunk_index ASC;`,
        [datasetId]
      );
      const indices: number[] = idxRes.rows.map((r: any) => Number(r.chunk_index));
      if (indices.length > 0) {
        const healedSymbolCounts = new Map<string, number>();
        let healedMinTs = Infinity;
        let healedMaxTs = 0;
        let healedJsonBytes = 0;
        for (let b = 0; b < indices.length; b += 3) {
          const slice = indices.slice(b, b + 3);
          const chunksRes = await pool.query(
            `SELECT DISTINCT ON (chunk_index) chunk_index, items_json, length(items_json) AS byte_len
             FROM candle_chunks
             WHERE dataset_id = $1 AND chunk_index = ANY($2::int[])
             ORDER BY chunk_index ASC, id DESC;`,
            [datasetId, slice]
          );
          for (const cRow of chunksRes.rows) {
            healedJsonBytes += Number(cRow.byte_len || 0);
            try {
              const items = JSON.parse(cRow.items_json);
              if (!Array.isArray(items)) continue;
              for (const it of items) {
                const sym = it?.symbol ? String(it.symbol).trim().toUpperCase() : '';
                const tuples = Array.isArray(it?.tuples) ? it.tuples : [];
                if (sym && tuples.length > 0) {
                  const prev = healedSymbolCounts.get(sym) || 0;
                  if (tuples.length > prev) healedSymbolCounts.set(sym, tuples.length);
                  const firstT = Number(tuples[0]?.[0] || 0);
                  const lastT = Number(tuples[tuples.length - 1]?.[0] || 0);
                  const normFirst = firstT > 0 && firstT < 1e11 ? firstT * 1000 : firstT;
                  const normLast = lastT > 0 && lastT < 1e11 ? lastT * 1000 : lastT;
                  if (normFirst > 0 && normFirst < healedMinTs) healedMinTs = normFirst;
                  if (normLast > healedMaxTs) healedMaxTs = normLast;
                }
              }
            } catch {}
          }
        }
        let healedCandles = 0;
        for (const c of healedSymbolCounts.values()) healedCandles += c;
        if (healedCandles > 0) {
          row.total_candles = healedCandles;
          row.symbol_count = healedSymbolCounts.size;
          const realBytes = healedJsonBytes > 0 ? healedJsonBytes : (dbRealBytes > 0 ? dbRealBytes : Math.round(healedCandles * 48));
          dbRealBytes = realBytes;
          row.data_size_bytes = realBytes;
          row.data_size_formatted = formatBytesHuman(realBytes);
          row.symbols_list = JSON.stringify(Array.from(healedSymbolCounts.keys()));
          if (healedMinTs < Infinity && healedMaxTs > healedMinTs) {
            row.start_time = String(healedMinTs);
            row.end_time = String(healedMaxTs);
          }
          await pool.query(
            `UPDATE candle_datasets 
             SET total_candles = $1, symbol_count = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
                 start_time = COALESCE(NULLIF($6::bigint, 0), start_time), end_time = COALESCE(NULLIF($7::bigint, 0), end_time),
                 status = 'COMPLETED', updated_at = NOW() 
             WHERE id = $8;`,
            [
              healedCandles,
              healedSymbolCounts.size,
              row.symbols_list,
              realBytes,
              row.data_size_formatted,
              healedMinTs < Infinity ? healedMinTs : 0,
              healedMaxTs > 0 ? healedMaxTs : 0,
              datasetId,
            ]
          ).catch(() => {});
        }
      }
    } catch (err: any) {
      console.warn('[Range-Status Heal Warning]:', err.message);
    }
  }

  let parsedResults = null;
  let parsedTrades = null;
  let parsedSkippedSymbols = null;
  let parsedRequestedSymbolsCount = null;
  if (row.results_json) {
    try {
      const parsed = JSON.parse(row.results_json);
      parsedResults = parsed.results || null;
      parsedTrades = parsed.allTrades || null;
      parsedSkippedSymbols = parsed.skippedSymbols || null;
      parsedRequestedSymbolsCount = parsed.requestedSymbolsCount || null;
    } catch {}
  }

  let parsedStrategyConfig = null;
  if (row.strategy_config_json) {
    try {
      parsedStrategyConfig = JSON.parse(row.strategy_config_json);
    } catch {}
  }

  const coverage = await computeDatasetCoverage(row, exchange, rawSymbols, startTime, endTime);

  const reportedSymbolCount = Number(row.symbol_count || 0);
  const reportedTotalCandles = Number(row.total_candles || 0);
  const lastResultsCount = Array.isArray(parsedResults) ? parsedResults.length : 0;
  const dbRealSizeFormatted = dbRealBytes > 0 ? formatBytesHuman(dbRealBytes) : (row.data_size_formatted || '0 KB');

  let integrityStatus: 'OK' | 'EMPTY_CHUNKS' | 'POSSIBLE_MISMATCH' = 'OK';
  let integrityMessage = '';

  const effectiveExpectedSymbols =
    exchange === 'xt' && Number(coverage.dbCryptoSymbolsCount || 0) > 0
      ? Number(coverage.dbCryptoSymbolsCount)
      : reportedSymbolCount;

  if (chunkStatsVerified && dbChunksCount === 0 && (reportedSymbolCount > 0 || reportedTotalCandles > 0)) {
    integrityStatus = 'EMPTY_CHUNKS';
    integrityMessage = `هدر دیتابیس ${reportedSymbolCount} نماد و ${reportedTotalCandles.toLocaleString()} کندل نشان می‌دهد ولی جدول چانک‌های کندل (candle_chunks) خالی است (۰ چانک)! این دیتاست باید پاکسازی و دوباره دانلود شود.`;
  } else if (chunkStatsVerified && dbChunksCount === 0 && diskChunksCount === 0) {
    integrityStatus = 'EMPTY_CHUNKS';
    integrityMessage = 'هیچ چانک کندلی در دیتابیس برای این بازه ذخیره نشده است.';
  } else if (chunkStatsVerified && dbChunksCount > 0 && reportedSymbolCount > dbChunksCount * 12) {
    integrityStatus = 'POSSIBLE_MISMATCH';
    integrityMessage = `مغایرت احتمالی: هدر دیتابیس ${reportedSymbolCount} نماد ثبت کرده ولی فقط ${dbChunksCount} چانک (${dbRealSizeFormatted}) در PostgreSQL موجود است. دکمه «ممیزی واقعی چانک‌ها» را بزنید.`;
  } else if (chunkStatsVerified && dbRealBytes > 0 && reportedTotalCandles > 50000 && dbRealBytes < reportedTotalCandles * 15) {
    integrityStatus = 'POSSIBLE_MISMATCH';
    integrityMessage = `حجم واقعی چانک‌های PostgreSQL (${dbRealSizeFormatted}) با تعداد کندل ثبت‌شده در هدر (${reportedTotalCandles.toLocaleString()}) همخوانی ندارد. ممیزی واقعی را اجرا کنید.`;
  } else if (lastResultsCount > 0 && effectiveExpectedSymbols > 20 && lastResultsCount < Math.floor(effectiveExpectedSymbols * 0.85)) {
    integrityStatus = 'POSSIBLE_MISMATCH';
    integrityMessage = `در آخرین اسکن فقط ${lastResultsCount} نماد از ${effectiveExpectedSymbols} ارز کریپتویی موجود بررسی شده است (کل نمادهای DB: ${reportedSymbolCount}، غیرکریپتو/سهام XT: ${coverage.dbTradFiExcludedCount || 0}).`;
  }

  return {
    success: true,
    exists: true,
    datasetId,
    strategyId: row.strategy_id || 'strategy_1_e_breakout',
    strategyConfig: parsedStrategyConfig,
    dataset: {
      id: row.id,
      name: row.name,
      exchange: row.exchange,
      timeframe: row.timeframe,
      startTime: row.start_time,
      endTime: row.end_time,
      symbolCount: row.symbol_count,
      totalCandles: row.total_candles,
      dataSizeFormatted: dbRealBytes > 0 ? dbRealSizeFormatted : (row.data_size_formatted || '0 KB'),
      headerSizeFormatted: row.data_size_formatted || '',
      dbChunksCount,
      dbChunkRowsCount,
      diskChunksCount,
      dbRealBytes,
      dbRealSizeFormatted,
      integrityStatus,
      integrityMessage,
      lastResultsCount,
      symbolsList: row.symbols_list ? (typeof row.symbols_list === 'string' ? JSON.parse(row.symbols_list) : row.symbols_list) : [],
      status: row.status,
      updatedAt: row.updated_at,
      hasResults: Boolean(parsedResults && parsedResults.length > 0),
    },
    coverage,
    results: parsedResults,
    allTrades: params.includeTrades || !parsedTrades || parsedTrades.length <= 500 ? parsedTrades : parsedTrades.slice(0, 500),
    allTradesCount: parsedTrades ? parsedTrades.length : 0,
    skippedSymbols: parsedSkippedSymbols || [],
    requestedSymbolsCount: parsedRequestedSymbolsCount || null,
  };
}

// 6.5.1 Check if candles or backtest results exist for a specific time range in PostgreSQL (GET)
app.get('/api/backtest/range-status', async (req, res) => {
  try {
    const result = await handleRangeStatusQuery({
      exchange: req.query.exchange?.toString(),
      timeframe: req.query.timeframe?.toString(),
      startTime: req.query.startTime ? Number(req.query.startTime) : null,
      endTime: req.query.endTime ? Number(req.query.endTime) : null,
      datasetId: req.query.datasetId?.toString() || null,
      symbols: req.query.symbols?.toString(),
      includeTrades: req.query.includeTrades === 'true',
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.1.1 POST endpoint for range-status with large symbol arrays
app.post('/api/backtest/range-status', async (req, res) => {
  try {
    const { exchange, timeframe, startTime, endTime, datasetId, symbols, includeTrades } = req.body || {};
    const result = await handleRangeStatusQuery({
      exchange,
      timeframe,
      startTime,
      endTime,
      datasetId,
      symbols,
      includeTrades: Boolean(includeTrades),
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.2 Start or Resume Autonomous Server-Side Backtest
app.post('/api/backtest/start', async (req, res) => {
  try {
    const {
      exchange,
      timeframe,
      startTime,
      endTime,
      datasetId,
      symbols,
      workersCount,
      strategyId,
      strategyConfig,
      forceRedownload,
      incrementalSync,
      scanMode, // 'cached' | 'incremental' | 'full'
    } = req.body || {};

    const isStale = serverBacktestState.isScanning && (Date.now() - (serverBacktestState.lastStartedAt || 0) > 180000);
    const isForce = Boolean(forceRedownload || scanMode === 'full');
    const isIncremental = Boolean(incrementalSync || scanMode === 'incremental');

    if (serverBacktestState.isScanning && !isForce && !isStale) {
      return res.json({
        success: true,
        message: 'اسکن بک‌تست در حال حاضر در سرور در حال اجرا است...',
        state: serverBacktestState,
      });
    }

    if (serverBacktestState.isScanning && (isForce || isStale)) {
      console.warn('[Server Backtest] Force restart or stale recovery triggered. Resetting scan state.');
      serverBacktestState.shouldStop = true;
      serverBacktestState.isScanning = false;
    }

    // Launch background task with parallel workers
    runServerBacktestCycle({
      exchange: exchange || 'xt',
      timeframe: timeframe || '5m',
      startTime: startTime ? Number(startTime) : null,
      endTime: endTime ? Number(endTime) : null,
      datasetId: datasetId || null,
      symbols: Array.isArray(symbols) ? symbols : [],
      workersCount: Number(workersCount) || 16,
      strategyId: strategyId || 'strategy_1_e_breakout',
      strategyConfig: strategyConfig || {},
      forceRedownload: isForce,
      incrementalSync: isIncremental,
      scanMode,
    }).catch((err) => {
      console.error('[Server Backtest Background Task Error]:', err.message);
    });

    res.json({
      success: true,
      message: isIncremental
        ? 'فرآیند دانلود تکمیلی کسری‌ها و بک‌تست هوشمند آغاز شد.'
        : isForce
        ? 'دانلود کامل مجدد از صرافی و ثبت در دیتابیس آغاز شد.'
        : 'فرآیند اسکن بک‌تست با داده‌های دیتابیس آغاز شد.',
      datasetId: datasetId || getRangeDatasetId(exchange || 'xt', timeframe || '5m', startTime, endTime),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.2.1 Reset Server Backtest State
app.post('/api/backtest/reset', (_req, res) => {
  serverBacktestState.shouldStop = true;
  serverBacktestState.activeRunId++;
  if (serverBacktestAbortController) {
    try {
      serverBacktestAbortController.abort();
    } catch {}
  }
  serverBacktestState.isScanning = false;
  serverBacktestState.stage = 'idle';
  serverBacktestState.errorMsg = null;
  serverBacktestState.progress = { current: 0, total: 0, percent: 0, currentSymbol: '' };
  res.json({ success: true, message: 'وضعیت اسکن سرور ریست شد و آماده اجرای جدید است.' });
});

// 6.5.3 Get Current Server Backtest Status & Live Progress
app.get('/api/backtest/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const includeAllTrades =
    req.query.includeTrades === 'true' ||
    (req.query.includeTrades !== 'false' && serverBacktestState.allTrades.length <= 2500) ||
    (serverBacktestState.isScanning && serverBacktestState.allTrades.length <= 2500);
  res.json({
    success: true,
    state: {
      activeRunId: serverBacktestState.activeRunId,
      isScanning: serverBacktestState.isScanning,
      stage: serverBacktestState.stage,
      datasetId: serverBacktestState.datasetId,
      exchange: serverBacktestState.exchange,
      timeframe: serverBacktestState.timeframe,
      startTime: serverBacktestState.startTime,
      endTime: serverBacktestState.endTime,
      progress: serverBacktestState.progress,
      resultsCount: serverBacktestState.results.length,
      results: serverBacktestState.results,
      allTrades: includeAllTrades ? serverBacktestState.allTrades : [],
      allTradesCount: serverBacktestState.allTrades.length,
      errorMsg: serverBacktestState.errorMsg,
      lastRunAt: serverBacktestState.lastRunAt,
      totalCandles: serverBacktestState.totalCandles,
      symbolCount: serverBacktestState.symbolCount,
      dataSizeFormatted: serverBacktestState.dataSizeFormatted,
      requestedSymbolsCount: serverBacktestState.requestedSymbolsCount || (serverBacktestState.progress.total || 0),
      skippedSymbols: serverBacktestState.skippedSymbols || [],
    },
  });
});

// 6.5.3.0 Get Latest Completed Backtest Across Browsers (PG + Persistent Disk Snapshot + Local Datasets)
app.get('/api/backtest/last', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const includeTrades = req.query.includeTrades === 'true';
    const diskSnap = loadLastBacktestSnapshot();
    let best: any = null;
    let dbConnected = false;

    // 1) Inspect PostgreSQL for the newest dataset with chunks/results
    try {
      const initRes = await ensureDatabaseInitialized();
      dbConnected = Boolean(initRes.success);
      if (initRes.success) {
        const pgRes = await pool.query(
          `SELECT cd.id, cd.name, cd.exchange, cd.timeframe, cd.start_time, cd.end_time,
                  cd.symbol_count, cd.total_candles, cd.symbols_list, cd.data_size_formatted,
                  cd.status, cd.strategy_id, cd.strategy_config_json, cd.results_json, cd.updated_at, cd.created_at
           FROM candle_datasets cd
           WHERE EXISTS (SELECT 1 FROM candle_chunks cc WHERE cc.dataset_id = cd.id)
           ORDER BY GREATEST(cd.updated_at, cd.created_at) DESC NULLS LAST, cd.total_candles DESC
           LIMIT 1;`
        );
        if (pgRes.rows.length > 0) {
          const row = pgRes.rows[0];
          let parsedResults: any[] = [];
          let parsedTrades: any[] = [];
          let parsedSkipped: any[] = [];
          let parsedReqCount = 0;
          if (row.results_json) {
            try {
              const rj = typeof row.results_json === 'string' ? JSON.parse(row.results_json) : row.results_json;
              if (Array.isArray(rj?.results)) parsedResults = rj.results;
              if (Array.isArray(rj?.allTrades)) parsedTrades = rj.allTrades;
              if (Array.isArray(rj?.skippedSymbols)) parsedSkipped = rj.skippedSymbols;
              if (Number(rj?.requestedSymbolsCount) > 0) parsedReqCount = Number(rj.requestedSymbolsCount);
            } catch {}
          }
          let symbolsArr: string[] = [];
          if (row.symbols_list) {
            try {
              const sl = typeof row.symbols_list === 'string' ? JSON.parse(row.symbols_list) : row.symbols_list;
              if (Array.isArray(sl)) symbolsArr = sl;
            } catch {}
          }
          let cfgObj: any = null;
          if (row.strategy_config_json) {
            try {
              cfgObj = typeof row.strategy_config_json === 'string' ? JSON.parse(row.strategy_config_json) : row.strategy_config_json;
            } catch {}
          }
          const stMs = Number(row.start_time || cfgObj?.startTime || 0) || null;
          const enMs = Number(row.end_time || cfgObj?.endTime || 0) || null;
          best = {
            datasetId: row.id,
            name: row.name,
            exchange: row.exchange || 'xt',
            timeframe: row.timeframe || '5m',
            startTime: stMs,
            endTime: enMs,
            strategyId: row.strategy_id || 'strategy_1_e_breakout',
            strategyConfig: cfgObj,
            symbols: symbolsArr,
            symbolCount: Number(row.symbol_count || symbolsArr.length || 0),
            totalCandles: Number(row.total_candles || 0),
            dataSizeFormatted: row.data_size_formatted || '0 B',
            lastRunAt: row.updated_at || row.created_at || null,
            results: parsedResults,
            allTrades: parsedTrades,
            skippedSymbols: parsedSkipped,
            requestedSymbolsCount: parsedReqCount || symbolsArr.length,
            source: 'postgres',
          };
        }
      }
    } catch {}

    // 2) Only fall back to persistent disk snapshot (data/last-backtest.json) when PostgreSQL is NOT connected
    // When PostgreSQL is online, PostgreSQL is the single authoritative source of truth across all browsers!
    if (!dbConnected && diskSnap && diskSnap.datasetId) {
      const snapTime = new Date(diskSnap.lastRunAt || 0).getTime();
      const bestTime = best ? new Date(best.lastRunAt || 0).getTime() : 0;
      const diskHasChunks = countLocalDatasetChunks(diskSnap.datasetId) > 0;
      if (!best || (snapTime >= bestTime && (diskHasChunks || (Array.isArray(diskSnap.results) && diskSnap.results.length > 0)))) {
        best = {
          datasetId: diskSnap.datasetId,
          exchange: diskSnap.exchange || 'xt',
          timeframe: diskSnap.timeframe || '5m',
          startTime: Number(diskSnap.startTime || 0) || null,
          endTime: Number(diskSnap.endTime || 0) || null,
          strategyId: diskSnap.strategyId || 'strategy_1_e_breakout',
          strategyConfig: diskSnap.strategyConfig || null,
          symbols: Array.isArray(diskSnap.symbols) ? diskSnap.symbols : (Array.isArray(diskSnap.savedSymbolsList) ? diskSnap.savedSymbolsList : []),
          symbolCount: Number(diskSnap.symbolCount || 0),
          totalCandles: Number(diskSnap.totalCandles || 0),
          dataSizeFormatted: diskSnap.dataSizeFormatted || '0 B',
          lastRunAt: diskSnap.lastRunAt || null,
          results: Array.isArray(diskSnap.results) ? diskSnap.results : [],
          allTrades: Array.isArray(diskSnap.allTrades) ? diskSnap.allTrades : [],
          skippedSymbols: Array.isArray(diskSnap.skippedSymbols) ? diskSnap.skippedSymbols : [],
          requestedSymbolsCount: Number(diskSnap.requestedSymbolsCount || 0),
          source: 'disk',
        };
      }
    }

    // 3) Fallback to newest local disk dataset only when PostgreSQL is offline
    if (!dbConnected && !best) {
      const localList = listLocalDatasets();
      if (localList.length > 0) {
        const ld = localList[0];
        let parsedResults: any[] = [];
        let parsedTrades: any[] = [];
        let parsedSkipped: any[] = [];
        if (ld.results_json) {
          try {
            const rj = typeof ld.results_json === 'string' ? JSON.parse(ld.results_json) : ld.results_json;
            if (Array.isArray(rj?.results)) parsedResults = rj.results;
            if (Array.isArray(rj?.allTrades)) parsedTrades = rj.allTrades;
            if (Array.isArray(rj?.skippedSymbols)) parsedSkipped = rj.skippedSymbols;
          } catch {}
        }
        let symbolsArr: string[] = [];
        if (ld.symbols_list) {
          try {
            const sl = typeof ld.symbols_list === 'string' ? JSON.parse(ld.symbols_list) : ld.symbols_list;
            if (Array.isArray(sl)) symbolsArr = sl;
          } catch {}
        }
        best = {
          datasetId: ld.id,
          exchange: ld.exchange || 'xt',
          timeframe: ld.timeframe || '5m',
          startTime: Number(ld.start_time || 0) || null,
          endTime: Number(ld.end_time || 0) || null,
          strategyId: ld.strategy_id || 'strategy_1_e_breakout',
          strategyConfig: ld.strategy_config_json ? (() => { try { return JSON.parse(ld.strategy_config_json); } catch { return null; } })() : null,
          symbols: symbolsArr,
          symbolCount: Number(ld.symbol_count || symbolsArr.length || 0),
          totalCandles: Number(ld.total_candles || 0),
          dataSizeFormatted: ld.data_size_formatted || '0 B',
          lastRunAt: ld.updated_at || ld.created_at || null,
          results: parsedResults,
          allTrades: parsedTrades,
          skippedSymbols: parsedSkipped,
          requestedSymbolsCount: symbolsArr.length,
          source: 'local',
        };
      }
    }

    // 4) Fallback to in-memory serverBacktestState if active/completed
    if (!best && serverBacktestState.datasetId && (serverBacktestState.results.length > 0 || serverBacktestState.totalCandles > 0)) {
      best = {
        datasetId: serverBacktestState.datasetId,
        exchange: serverBacktestState.exchange || 'xt',
        timeframe: serverBacktestState.timeframe || '5m',
        startTime: serverBacktestState.startTime || null,
        endTime: serverBacktestState.endTime || null,
        strategyId: 'strategy_1_e_breakout',
        strategyConfig: null,
        symbols: serverBacktestState.results.map((r: any) => r.symbol).filter(Boolean),
        symbolCount: serverBacktestState.symbolCount || serverBacktestState.results.length,
        totalCandles: serverBacktestState.totalCandles || 0,
        dataSizeFormatted: serverBacktestState.dataSizeFormatted || '0 B',
        lastRunAt: serverBacktestState.lastRunAt || null,
        results: serverBacktestState.results,
        allTrades: serverBacktestState.allTrades,
        skippedSymbols: serverBacktestState.skippedSymbols || [],
        requestedSymbolsCount: serverBacktestState.requestedSymbolsCount || serverBacktestState.results.length,
        source: 'memory',
      };
    }

    if (!best) {
      return res.json({ success: true, exists: false, dbConnected, backtest: null });
    }

    const totalTrades = Array.isArray(best.allTrades) ? best.allTrades.length : 0;
    const totalResults = Array.isArray(best.results) ? best.results.length : 0;
    const tfMs = getTimeframeMs(best.timeframe || '5m');
    const spanMs = best.startTime && best.endTime && best.endTime > best.startTime ? best.endTime - best.startTime : 0;
    const estimatedCandles = spanMs > 0 ? Math.max(50, Math.round(spanMs / tfMs)) : 8640;
    const daysSpan = spanMs > 0 ? Math.max(1, Math.round(spanMs / (24 * 60 * 60 * 1000))) : null;

    res.json({
      success: true,
      exists: true,
      dbConnected,
      backtest: {
        datasetId: best.datasetId,
        exchange: best.exchange,
        timeframe: best.timeframe,
        startTime: best.startTime,
        endTime: best.endTime,
        daysSpan,
        estimatedCandles,
        strategyId: best.strategyId,
        strategyConfig: best.strategyConfig,
        symbols: best.symbols,
        symbolCount: best.symbolCount || (Array.isArray(best.symbols) ? best.symbols.length : 0),
        totalCandles: best.totalCandles,
        dataSizeFormatted: best.dataSizeFormatted,
        lastRunAt: best.lastRunAt,
        resultsCount: totalResults,
        allTradesCount: totalTrades,
        results: includeTrades ? best.results : [],
        allTrades: includeTrades ? best.allTrades : [],
        skippedSymbols: includeTrades ? best.skippedSymbols : [],
        requestedSymbolsCount: best.requestedSymbolsCount,
        source: best.source,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'خطا در بازیابی آخرین بک‌تست' });
  }
});

// 6.5.3.1 Dataset Integrity & Diagnostics Endpoint (verifies PostgreSQL chunks vs disk cache)
app.get('/api/backtest/dataset-diagnostics', async (req, res) => {
  try {
    const requestedId = req.query.datasetId?.toString().trim() || serverBacktestState.datasetId || '';
    const initRes = await ensureDatabaseInitialized();
    const out: any = {
      success: true,
      dbAvailable: initRes.success,
      requestedDatasetId: requestedId || null,
      datasets: [] as any[],
    };
    if (initRes.success) {
      const dsQuery = requestedId
        ? await pool.query(
            `SELECT id, name, exchange, timeframe, start_time, end_time, symbol_count, total_candles, data_size_formatted, status, strategy_id, length(results_json) as results_json_len, updated_at
             FROM candle_datasets WHERE id = $1 LIMIT 1;`,
            [requestedId]
          )
        : await pool.query(
            `SELECT id, name, exchange, timeframe, start_time, end_time, symbol_count, total_candles, data_size_formatted, status, strategy_id, length(results_json) as results_json_len, updated_at
             FROM candle_datasets ORDER BY updated_at DESC LIMIT 10;`
          );
      for (const row of dsQuery.rows) {
        const chRes = await pool.query(
          `SELECT COUNT(*)::int as db_chunks, COALESCE(SUM(length(items_json)), 0)::bigint as total_json_bytes,
                  COALESCE(MAX(length(items_json)), 0)::int as max_chunk_bytes
           FROM candle_chunks WHERE dataset_id = $1;`,
          [row.id]
        );
        const diskDir = path.join(getCandleChunksBaseDir(), row.id);
        const diskChunks = countLocalDatasetChunks(row.id);
        const completeFlagExists = fs.existsSync(path.join(diskDir, '_complete.flag'));
        const completeFlagVal = completeFlagExists ? fs.readFileSync(path.join(diskDir, '_complete.flag'), 'utf8').trim() : null;
        out.datasets.push({
          ...row,
          dbChunks: chRes.rows[0]?.db_chunks || 0,
          dbJsonBytes: Number(chRes.rows[0]?.total_json_bytes || 0),
          maxChunkBytes: Number(chRes.rows[0]?.max_chunk_bytes || 0),
          diskChunks,
          completeFlagVal,
          needsDiskResync: (chRes.rows[0]?.db_chunks || 0) > diskChunks,
        });
      }
    }
    res.json(out);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.3.2 Deep Streaming Audit & Auto-Repair of PostgreSQL candle_chunks (O(1) RAM, safe for 829MB+)
app.post('/api/backtest/audit-dataset', async (req, res) => {
  const startedAt = Date.now();
  try {
    const {
      datasetId: requestedId,
      exchange: rawExchange,
      timeframe: rawTimeframe,
      startTime: rawStartTime,
      endTime: rawEndTime,
    } = req.body || {};

    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.status(503).json({
        success: false,
        dbAvailable: false,
        error: 'اتصال به دیتابیس PostgreSQL برقرار نیست. لطفاً اتصال سرور دیتابیس را بررسی کنید.',
      });
    }

    const exchange = (rawExchange || 'xt').toString().toLowerCase();
    const timeframe = (rawTimeframe || '5m').toString();
    const startTime = rawStartTime ? Number(rawStartTime) : null;
    const endTime = rawEndTime ? Number(rawEndTime) : null;

    let row: any = null;
    if (requestedId && String(requestedId).trim()) {
      const exactRes = await withDbRetry(
        () => pool.query(`SELECT * FROM candle_datasets WHERE id = $1 LIMIT 1;`, [String(requestedId).trim()]),
        3,
        600
      );
      row = exactRes.rows[0] || null;
    }
    if (!row) {
      row = await findBestMatchingDataset({
        exchange,
        timeframe,
        startTime,
        endTime,
        explicitDatasetId: requestedId ? String(requestedId).trim() : null,
      });
    }

    if (!row) {
      return res.json({
        success: true,
        exists: false,
        verdict: 'EMPTY',
        needsCleanup: false,
        repaired: false,
        recommendation: 'هیچ دیتاستی برای این صرافی و بازه زمانی در دیتابیس PostgreSQL یافت نشد.',
      });
    }

    const datasetId = String(row.id);
    const formatBytesHuman = (bytes: number): string => {
      const b = Math.max(0, Number(bytes) || 0);
      if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
      if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
      if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
      return `${b} B`;
    };
    const formatFa = (ts: number): string => {
      if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
      try {
        return new Date(ts).toLocaleDateString('fa-IR');
      } catch {
        return '';
      }
    };

    const reportedSymbolCount = Number(row.symbol_count || 0);
    const reportedTotalCandles = Number(row.total_candles || 0);
    const reportedStartTime = Number(row.start_time || 0);
    const reportedEndTime = Number(row.end_time || 0);
    const reportedDays = (reportedStartTime > 0 && reportedEndTime > reportedStartTime)
      ? Math.round((reportedEndTime - reportedStartTime) / 86400000)
      : 0;
    const reportedSizeFormatted = String(row.data_size_formatted || '0 KB');

    // Step 1: Count total rows & distinct chunk_index in candle_chunks
    const metaChRes = await withDbRetry(
      () =>
        pool.query(
          `SELECT COUNT(*)::int AS total_rows, COUNT(DISTINCT chunk_index)::int AS distinct_chunks
           FROM candle_chunks WHERE dataset_id = $1;`,
          [datasetId]
        ),
      3,
      600
    );
    const dbTotalChunkRows = Number(metaChRes.rows[0]?.total_rows || 0);
    const dbChunksCount = Number(metaChRes.rows[0]?.distinct_chunks || 0);
    const duplicateChunkRows = Math.max(0, dbTotalChunkRows - dbChunksCount);

    const idxRes = await withDbRetry(
      () =>
        pool.query(
          `SELECT DISTINCT chunk_index FROM candle_chunks WHERE dataset_id = $1 ORDER BY chunk_index ASC;`,
          [datasetId]
        ),
      3,
      600
    );
    const indices: number[] = idxRes.rows.map((r: any) => Number(r.chunk_index));

    // Step 2: Stream 2 chunks at a time directly from PostgreSQL (zero OOM, caches valid chunks to disk atomically)
    const symbolCandleCounts = new Map<string, number>();
    let realJsonBytes = 0;
    let corruptChunks = 0;
    let emptyChunks = 0;
    let duplicateSymbolsCount = 0;
    let minCandleTimeMs = Infinity;
    let maxCandleTimeMs = 0;
    let cachedToDiskCount = 0;

    const batchSize = 2;
    for (let b = 0; b < indices.length; b += batchSize) {
      const slice = indices.slice(b, b + batchSize);
      const chunksRes = await withDbRetry(
        () =>
          pool.query(
            `SELECT DISTINCT ON (chunk_index) chunk_index, items_json, length(items_json) AS byte_len
             FROM candle_chunks
             WHERE dataset_id = $1 AND chunk_index = ANY($2::int[])
             ORDER BY chunk_index ASC, id DESC;`,
            [datasetId, slice]
          ),
        3,
        800
      );

      for (const cRow of chunksRes.rows) {
        const cIdx = Number(cRow.chunk_index);
        realJsonBytes += Number(cRow.byte_len || 0);
        try {
          const items = JSON.parse(cRow.items_json);
          if (!Array.isArray(items)) {
            corruptChunks++;
            continue;
          }
          if (items.length === 0) {
            emptyChunks++;
            continue;
          }

          // Warm local disk cache atomically so subsequent cached backtest is instant
          writeLocalDatasetChunk(datasetId, cIdx, items);
          cachedToDiskCount++;

          for (const it of items) {
            const sym = it?.symbol ? String(it.symbol).trim().toUpperCase() : '';
            const tuples = Array.isArray(it?.tuples) ? it.tuples : [];
            if (!sym) continue;

            if (symbolCandleCounts.has(sym)) {
              duplicateSymbolsCount++;
              const prev = symbolCandleCounts.get(sym) || 0;
              if (tuples.length > prev) symbolCandleCounts.set(sym, tuples.length);
            } else {
              symbolCandleCounts.set(sym, tuples.length);
            }

            if (tuples.length > 0) {
              const firstT = Number(tuples[0]?.[0] || 0);
              const lastT = Number(tuples[tuples.length - 1]?.[0] || 0);
              const normFirst = firstT > 0 && firstT < 1e11 ? firstT * 1000 : firstT;
              const normLast = lastT > 0 && lastT < 1e11 ? lastT * 1000 : lastT;
              if (normFirst > 0 && normFirst < minCandleTimeMs) minCandleTimeMs = normFirst;
              if (normLast > maxCandleTimeMs) maxCandleTimeMs = normLast;
            }
          }
        } catch {
          corruptChunks++;
        }
      }
    }

    const validSymbolsList: string[] = [];
    let realShortSymbols = 0;
    let realTotalCandles = 0;
    for (const [sym, cnt] of symbolCandleCounts.entries()) {
      realTotalCandles += cnt;
      if (cnt >= 50) {
        validSymbolsList.push(sym);
      } else {
        realShortSymbols++;
      }
    }

    const realUniqueSymbols = symbolCandleCounts.size;
    const realValidSymbols = validSymbolsList.length;
    const realSizeFormatted = formatBytesHuman(realJsonBytes);
    const realStartTimeMs = minCandleTimeMs < Infinity ? minCandleTimeMs : 0;
    const realEndTimeMs = maxCandleTimeMs > 0 ? maxCandleTimeMs : 0;
    const realDays = (realStartTimeMs > 0 && realEndTimeMs > realStartTimeMs)
      ? Math.max(1, Math.round((realEndTimeMs - realStartTimeMs) / 86400000))
      : 0;

    const realStartDateFormatted = formatFa(realStartTimeMs);
    const realEndDateFormatted = formatFa(realEndTimeMs);

    const startTimeDriftMs = (reportedStartTime > 0 && realStartTimeMs > 0) ? Math.abs(reportedStartTime - realStartTimeMs) : (reportedStartTime === 0 && realStartTimeMs > 0 ? 999999999 : 0);
    const endTimeDriftMs = (reportedEndTime > 0 && realEndTimeMs > 0) ? Math.abs(reportedEndTime - realEndTimeMs) : (reportedEndTime === 0 && realEndTimeMs > 0 ? 999999999 : 0);

    const hadMismatch =
      reportedSymbolCount !== realValidSymbols ||
      Math.abs(reportedTotalCandles - realTotalCandles) > Math.max(500, Math.round(realTotalCandles * 0.01)) ||
      reportedSizeFormatted !== realSizeFormatted ||
      startTimeDriftMs > 86400000 ||
      endTimeDriftMs > 86400000;

    let verdict: 'HEALTHY' | 'REPAIRED' | 'NEEDS_CLEANUP' = 'HEALTHY';
    let needsCleanup = false;
    let repaired = false;
    let recommendation = '';

    if (dbChunksCount === 0 || realValidSymbols === 0 || (dbChunksCount > 0 && corruptChunks >= Math.ceil(dbChunksCount * 0.25))) {
      verdict = 'NEEDS_CLEANUP';
      needsCleanup = true;
      repaired = false;
      recommendation =
        dbChunksCount === 0
          ? `جدول چانک‌های این بازه در PostgreSQL کاملاً خالی است (۰ چانک)، در حالی که هدر قبلاً ${reportedSymbolCount} نماد نشان می‌داد. حتماً دیتای این بازه را پاکسازی کرده و از نو دانلود کنید.`
          : `دیتای چانک‌های این بازه خراب یا بدون کندل معتبر است (${realValidSymbols} نماد سالم، ${corruptChunks} چانک خراب از ${dbChunksCount}). پیشنهاد قطعی: پاکسازی کامل و دانلود مجدد از صفر.`;

      // Prevent button[2] from continuing to show phantom numbers when chunks are empty
      if (realValidSymbols === 0) {
        await pool.query(
          `UPDATE candle_datasets
           SET symbol_count = 0, total_candles = 0, symbols_list = '[]', data_size_bytes = 0, data_size_formatted = '0 KB',
               status = 'EMPTY', updated_at = NOW()
           WHERE id = $1;`,
          [datasetId]
        ).catch(() => {});
      }
    } else if (reportedSymbolCount > 20 && realValidSymbols < Math.floor(reportedSymbolCount * 0.5)) {
      verdict = 'NEEDS_CLEANUP';
      needsCleanup = true;
      repaired = true;
      const symbolsListJson = JSON.stringify(validSymbolsList);
      await pool.query(
        `UPDATE candle_datasets
         SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
             start_time = COALESCE(NULLIF($6::bigint, 0), start_time), end_time = COALESCE(NULLIF($7::bigint, 0), end_time),
             status = 'COMPLETED', updated_at = NOW()
         WHERE id = $8;`,
        [realValidSymbols, realTotalCandles, symbolsListJson, realJsonBytes, realSizeFormatted, realStartTimeMs, realEndTimeMs, datasetId]
      ).catch(() => {});
      if (cachedToDiskCount > 0 && cachedToDiskCount >= dbChunksCount - corruptChunks - emptyChunks) {
        finalizeLocalDatasetCompleteFlag(datasetId, cachedToDiskCount);
      }
      recommendation = `مغایرت شدید کشف و هدر اصلاح شد: هدر دیتابیس قبلاً ${reportedSymbolCount} نماد نشان می‌داد ولی در چانک‌های واقعی PostgreSQL فقط ${realValidSymbols} نماد سالم (${realTotalCandles.toLocaleString()} کندل، ${realSizeFormatted}، ${realDays} روز) ذخیره شده است. پیشنهاد: یا «پاکسازی و دانلود مجدد» انجام دهید یا از «دانلود تکمیلی» برای تکمیل ارزهای کسری استفاده کنید.`;
    } else if (hadMismatch) {
      verdict = 'REPAIRED';
      needsCleanup = false;
      repaired = true;
      const symbolsListJson = JSON.stringify(validSymbolsList);
      await pool.query(
        `UPDATE candle_datasets
         SET symbol_count = $1, total_candles = $2, symbols_list = $3, data_size_bytes = $4, data_size_formatted = $5,
             start_time = COALESCE(NULLIF($6::bigint, 0), start_time), end_time = COALESCE(NULLIF($7::bigint, 0), end_time),
             status = 'COMPLETED', updated_at = NOW()
         WHERE id = $8;`,
        [realValidSymbols, realTotalCandles, symbolsListJson, realJsonBytes, realSizeFormatted, realStartTimeMs, realEndTimeMs, datasetId]
      ).catch(() => {});
      if (cachedToDiskCount > 0) {
        finalizeLocalDatasetCompleteFlag(datasetId, cachedToDiskCount);
      }
      upsertLocalDatasetMeta({
        id: datasetId,
        timeframe: row.timeframe,
        exchange: row.exchange,
        start_time: String(realStartTimeMs || row.start_time || 0),
        end_time: String(realEndTimeMs || row.end_time || 0),
        symbol_count: realValidSymbols,
        total_candles: realTotalCandles,
        symbols_list: symbolsListJson,
        data_size_bytes: realJsonBytes,
        data_size_formatted: realSizeFormatted,
        status: 'COMPLETED',
        chunk_count: cachedToDiskCount,
      });
      recommendation = `داده‌های چانک‌ها سالم است و نیازی به پاکسازی نیست! آمار هدر با محتوای واقعی همگام‌سازی شد: ${realValidSymbols} نماد سالم، ${realTotalCandles.toLocaleString()} کندل، حجم واقعی ${realSizeFormatted} و بازه ${realDays} روزه (${realStartDateFormatted} تا ${realEndDateFormatted}). کش دیسک نیز با تمام ${cachedToDiskCount} چانک همگام شد؛ اکنون «اسکن سریع با دیتابیس» کل ${realValidSymbols} نماد را پردازش می‌کند.`;
    } else {
      verdict = 'HEALTHY';
      needsCleanup = false;
      repaired = false;
      if (cachedToDiskCount > 0) {
        finalizeLocalDatasetCompleteFlag(datasetId, cachedToDiskCount);
      }
      recommendation = `دیتابیس ۱۰۰٪ سالم و آمار نمایش‌داده‌شده کاملاً واقعی است: ${realValidSymbols} نماد سالم، ${realTotalCandles.toLocaleString()} کندل، حجم واقعی ${realSizeFormatted}، بازه ${realDays} روزه (${realStartDateFormatted} تا ${realEndDateFormatted}) در ${dbChunksCount} چانک. نیازی به پاکسازی نیست.`;
    }

    res.json({
      success: true,
      exists: true,
      datasetId,
      durationMs: Date.now() - startedAt,
      verdict,
      needsCleanup,
      repaired,
      hadMismatch,
      recommendation,
      reported: {
        symbolCount: reportedSymbolCount,
        totalCandles: reportedTotalCandles,
        sizeFormatted: reportedSizeFormatted,
        days: reportedDays,
        startDateFormatted: formatFa(reportedStartTime),
        endDateFormatted: formatFa(reportedEndTime),
      },
      verified: {
        uniqueSymbols: realUniqueSymbols,
        validSymbols: realValidSymbols,
        shortSymbols: realShortSymbols,
        totalCandles: realTotalCandles,
        realJsonBytes,
        sizeFormatted: realSizeFormatted,
        startTimeMs: realStartTimeMs,
        endTimeMs: realEndTimeMs,
        days: realDays,
        startDateFormatted: realStartDateFormatted,
        endDateFormatted: realEndDateFormatted,
        dbChunksCount,
        dbTotalChunkRows,
        duplicateChunkRows,
        corruptChunks,
        emptyChunks,
        duplicateSymbolsCount,
        diskChunksSynced: countLocalDatasetChunks(datasetId),
      },
    });
  } catch (err: any) {
    console.error('[Audit Dataset Error]:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'خطا در ممیزی چانک‌های دیتابیس PostgreSQL',
    });
  }
});

// 6.5.4 Stop In-Flight Server Backtest Immediately
app.post('/api/backtest/stop', (_req, res) => {
  serverBacktestState.shouldStop = true;
  if (serverBacktestAbortController) {
    try {
      serverBacktestAbortController.abort();
    } catch {}
  }
  serverBacktestState.isScanning = false;
  serverBacktestState.stage = 'idle';
  res.json({
    success: true,
    message: 'اسکن سرور بلافاصله متوقف شد.',
    resultsCount: serverBacktestState.results.length,
    allTradesCount: serverBacktestState.allTrades.length,
    activeRunId: serverBacktestState.activeRunId,
  });
});

// 6.5.5 Delete ONLY Specific Time Range Dataset from PostgreSQL
app.delete('/api/backtest/range', async (req, res) => {
  try {
    const exchange = (req.query.exchange || req.body?.exchange || 'xt').toString().toLowerCase();
    const timeframe = (req.query.timeframe || req.body?.timeframe || '5m').toString();
    const startTime = req.query.startTime ? Number(req.query.startTime) : (req.body?.startTime ? Number(req.body.startTime) : null);
    const endTime = req.query.endTime ? Number(req.query.endTime) : (req.body?.endTime ? Number(req.body.endTime) : null);

    const idsToDelete = new Set<string>();
    if (req.query.datasetId && req.query.datasetId.toString().trim()) {
      idsToDelete.add(req.query.datasetId.toString().trim());
    }
    if (req.body?.datasetId && req.body.datasetId.toString().trim()) {
      idsToDelete.add(req.body.datasetId.toString().trim());
    }

    const genId = getRangeDatasetId(exchange, timeframe, startTime, endTime);
    idsToDelete.add(genId);

    const initRes = await ensureDatabaseInitialized();
    let deletedCount = 0;
    let dbCleared = false;

    if (initRes.success) {
      try {
        const matched = await findBestMatchingDataset({
          exchange,
          timeframe,
          startTime,
          endTime,
          explicitDatasetId: req.query.datasetId?.toString() || req.body?.datasetId?.toString() || null,
        });
        if (matched && matched.id) {
          idsToDelete.add(matched.id);
        }

        for (const dId of idsToDelete) {
          await pool.query(`DELETE FROM candle_chunks WHERE dataset_id = $1;`, [dId]);
          const dsDel = await pool.query(`DELETE FROM candle_datasets WHERE id = $1;`, [dId]);
          deletedCount += (dsDel.rowCount || 0);
        }
        dbCleared = true;
      } catch (dbErr: any) {
        console.warn('[Delete Range] PostgreSQL cleanup skipped (clearing local cache):', dbErr?.message || dbErr);
      }
    }

    for (const dId of idsToDelete) {
      invalidateDatasetCaches(dId);
    }

    // Always clear active serverBacktestState
    serverBacktestState.isScanning = false;
    serverBacktestState.stage = 'idle';
    serverBacktestState.results = [];
    serverBacktestState.allTrades = [];
    serverBacktestState.datasetId = null;
    serverBacktestState.symbolCount = 0;
    serverBacktestState.totalCandles = 0;
    serverBacktestState.dataSizeFormatted = '0 B';

    res.json({
      success: true,
      dbCleared,
      cacheCleared: true,
      message: dbCleared
        ? 'داده‌های بازه زمانی با موفقیت از دیتابیس PostgreSQL و حافظه کش حذف شدند.'
        : 'حافظه کش سرور و فایل‌های موقت بازه زمانی با موفقیت پاکسازی شدند (دیتابیس PostgreSQL متصل نبود).',
      deletedIds: Array.from(idsToDelete),
      deletedCount,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.5.B Clear ALL Candle Datasets & Chunks from PostgreSQL and Disk Cache
const handleClearAllCandles = async (_req: any, res: any) => {
  try {
    let deletedCount = 0;
    let dbCleared = false;

    const initRes = await ensureDatabaseInitialized();
    if (initRes.success) {
      try {
        await pool.query('TRUNCATE TABLE candle_chunks;');
        const delRes = await pool.query('DELETE FROM candle_datasets;');
        deletedCount = delRes.rowCount || 0;
        dbCleared = true;
      } catch (dbErr: any) {
        console.warn('[Clear All Candles] PostgreSQL cleanup warning (clearing local cache):', dbErr?.message || dbErr);
      }
    }

    serverDatasetCandleCache.clear();
    SERVER_CANDLE_BUFFER.clear();

    clearLastBacktestSnapshot();
    for (const diskBase of [getCandleChunksBaseDir(), path.join('/tmp', 'candle_chunks')]) {
      try {
        if (fs.existsSync(diskBase)) {
          fs.rmSync(diskBase, { recursive: true, force: true });
        }
      } catch {}
    }

    serverBacktestState.isScanning = false;
    serverBacktestState.stage = 'idle';
    serverBacktestState.results = [];
    serverBacktestState.allTrades = [];
    serverBacktestState.datasetId = null;
    serverBacktestState.symbolCount = 0;
    serverBacktestState.totalCandles = 0;
    serverBacktestState.dataSizeFormatted = '0 B';

    res.json({
      success: true,
      dbCleared,
      cacheCleared: true,
      message: dbCleared
        ? 'تمام دیتای کندل‌های ذخیره‌شده در دیتابیس PostgreSQL و حافظه کش با موفقیت پاکسازی شد.'
        : 'تمام حافظه کش سرور و فایل‌های موقت با موفقیت پاکسازی شد (اتصال دیتابیس PostgreSQL برقرار نبود).',
      deletedCount,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
};

app.post('/api/candles/clear-all', handleClearAllCandles);
app.delete('/api/candles/clear-all', handleClearAllCandles);
app.post('/api/datasets/clear-all', handleClearAllCandles);
app.post('/api/backtest/clear-all-candles', handleClearAllCandles);


// =========================================================================
// 6.5.6 AUTONOMOUS SERVER-SIDE OPTIMIZER ENGINE (Connected directly to PostgreSQL)
// =========================================================================

interface ServerOptimizerTrial {
  id: number;
  hash: string;
  timestamp: string;
  qualityScore: number;
  atrPeriod: number;
  minCandles: number;
  minCandlesForLongLeg: number;
  minCandlesForBlueLeg?: number;
  atrMultiplier: number;
  longLegAtrMultiplier: number;
  blueLegAtrMultiplier?: number;
  maxBlueLegPercent: number;
  maxBreakoutAtrMultiplier: number;
  maxCandlesToEnter?: number;
  maxRiskReward: number;
  timeStopCandles: number;
  maxPositionToRiskRatio?: number;
  minAtrPercent?: number;
  s2RsiThreshold?: number;
  minEntryPivotAtr?: number;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  totalFees: number;
  maxDrawdown: number;
  isValid: boolean;
  equityPoints?: { time: number; equity: number; pnl?: number; symbol?: string }[];
}

const serverOptimizerState = {
  isOptimizing: false,
  shouldStop: false,
  datasetId: null as string | null,
  exchange: 'xt',
  timeframe: '5m',
  strategyId: 'strategy_1_e_breakout',
  totalEvaluatedCount: 0,
  sessionSecondsLeft: 900,
  top10Trials: [] as ServerOptimizerTrial[],
  sortColumn: 'netProfit' as string,
  sortDirection: 'desc' as 'asc' | 'desc',
  adaptiveRanges: null as any,
  autoAdaptiveEnabled: true,
  lastStartedAt: 0,
  lastUpdatedAt: null as string | null,
  errorMsg: null as string | null,
  statusText: 'آماده برای بهینه‌سازی در سرور با اتصال مستقیم به PostgreSQL',
};

const ALLOWED_OPTIMIZER_SORT_COLUMNS = new Set([
  'netProfit',
  'profitFactor',
  'winRate',
  'maxDrawdown',
  'totalTrades',
  'atrPeriod',
  'minCandles',
  'minCandlesForLongLeg',
  'minCandlesForBlueLeg',
  'atrMultiplier',
  'longLegAtrMultiplier',
  'blueLegAtrMultiplier',
  'maxBlueLegPercent',
  'maxBreakoutAtrMultiplier',
  'maxCandlesToEnter',
  'maxRiskReward',
  'timeStopCandles',
  'maxPositionToRiskRatio',
  'minAtrPercent',
  's2RsiThreshold',
  'minEntryPivotAtr',
  'totalFees',
  'qualityScore',
]);

function normalizeOptimizerSortColumn(col: unknown): string {
  const s = typeof col === 'string' ? col.trim() : '';
  return ALLOWED_OPTIMIZER_SORT_COLUMNS.has(s) ? s : 'netProfit';
}

function normalizeOptimizerSortDirection(dir: unknown): 'asc' | 'desc' {
  return dir === 'asc' ? 'asc' : 'desc';
}

function sortOptimizerTop10Trials<T extends Record<string, any>>(
  trials: T[],
  sortColumn: string = 'netProfit',
  sortDirection: 'asc' | 'desc' = 'desc'
): T[] {
  const col = normalizeOptimizerSortColumn(sortColumn);
  const dir = normalizeOptimizerSortDirection(sortDirection);
  return [...trials].sort((a, b) => {
    // حفظ و اولویت‌دهی قطعی ردیف‌های قبول‌شده (طلایی)
    if (a.isValid && !b.isValid) return -1;
    if (!a.isValid && b.isValid) return 1;

    // مرتب‌سازی و نگهداری/حذف ردیف‌ها بر اساس ستون و جهت انتخاب‌شده در جدول
    const valA = Number(a[col]) || 0;
    const valB = Number(b[col]) || 0;
    const primaryDiff = dir === 'desc' ? valB - valA : valA - valB;
    if (Math.abs(primaryDiff) > 1e-6) return primaryDiff;

    // معیارهای کمکی در صورت برابری کامل
    const scoreDiff = (Number(b.qualityScore) || 0) - (Number(a.qualityScore) || 0);
    if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
    return (Number(b.netProfit) || 0) - (Number(a.netProfit) || 0);
  });
}

function generateConfigHash(p: {
  atrPeriod: number;
  minCandles: number;
  minCandlesForLongLeg: number;
  minCandlesForBlueLeg?: number;
  atrMultiplier: number;
  longLegAtrMultiplier: number;
  blueLegAtrMultiplier?: number;
  maxBlueLegPercent: number;
  maxBreakoutAtrMultiplier: number;
  maxCandlesToEnter?: number;
  maxRiskReward: number;
  timeStopCandles?: number;
  maxPositionToRiskRatio?: number;
  minAtrPercent?: number;
  s2RsiThreshold?: number;
  minEntryPivotAtr?: number;
}): string {
  return `${p.atrPeriod}_${p.minCandles}_${p.minCandlesForLongLeg}_${p.minCandlesForBlueLeg ?? 3}_${p.atrMultiplier}_${p.longLegAtrMultiplier}_${p.blueLegAtrMultiplier ?? 3}_${p.maxBlueLegPercent}_${p.maxBreakoutAtrMultiplier}_${p.maxCandlesToEnter ?? 100}_${p.maxRiskReward}_${p.timeStopCandles || 80}_${p.maxPositionToRiskRatio ?? 300}_${p.minAtrPercent ?? 0.25}_${p.s2RsiThreshold ?? 38}_${p.minEntryPivotAtr ?? 0}`;
}

function calculateQualityScore(trial: {
  netProfit: number;
  profitFactor: number;
  winRate: number;
  maxDrawdown: number;
  totalTrades: number;
  targetMaxDrawdown: number;
  targetMinWinRate: number;
  targetMinTrades: number;
}): number {
  if (trial.totalTrades < 5) return -1000;
  let penalty = 0;
  if (trial.maxDrawdown > trial.targetMaxDrawdown) {
    penalty += (trial.maxDrawdown - trial.targetMaxDrawdown) * 15;
  }
  if (trial.winRate < trial.targetMinWinRate) {
    penalty += (trial.targetMinWinRate - trial.winRate) * 10;
  }
  if (trial.totalTrades < trial.targetMinTrades) {
    penalty += (trial.targetMinTrades - trial.totalTrades) * 2;
  }

  const profitScore = Math.max(-500, trial.netProfit) * 0.15;
  const pfScore = Math.min(trial.profitFactor, 10) * 35;
  const winRateScore = trial.winRate * 2.2;
  const ddSafety = Math.max(0, 25 - trial.maxDrawdown) * 4;
  const tradeVolumeBonus = Math.min(trial.totalTrades, 500) * 0.15;

  return parseFloat((profitScore + pfScore + winRateScore + ddSafety + tradeVolumeBonus - penalty).toFixed(2));
}

function refineAdaptiveRangesSmart(
  currentRanges: any,
  eliteTrials: any[],
  totalEvaluated: number,
  autoAdaptiveEnabled: boolean,
  locks?: any
): any {
  if (!autoAdaptiveEnabled || !eliteTrials || eliteTrials.length < 2) return currentRanges;

  const validElites = eliteTrials.filter((t) => t.isValid && t.netProfit > 0);
  const samplePool = validElites.length >= 2 ? validElites : eliteTrials.slice(0, 5);
  if (samplePool.length === 0) return currentRanges;

  const nextRanges: any = { ...currentRanges };
  const keys = [
    'atrPeriod',
    'minCandles',
    'minCandlesForLongLeg',
    'minCandlesForBlueLeg',
    'atrMultiplier',
    'longLegAtrMultiplier',
    'blueLegAtrMultiplier',
    'maxBlueLegPercent',
    'maxBreakoutAtrMultiplier',
    'maxCandlesToEnter',
    'maxRiskReward',
    'timeStopCandles',
    'maxPositionToRiskRatio',
    'minAtrPercent',
    's2RsiThreshold',
    'minEntryPivotAtr',
  ];

  const lockKeyMap: Record<string, { lockProp: string; valProp: string }> = {
    atrPeriod: { lockProp: 'lockAtrPeriod', valProp: 'optAtrPeriod' },
    minCandles: { lockProp: 'lockMinCandles', valProp: 'optMinCandles' },
    minCandlesForLongLeg: { lockProp: 'lockMinCandlesLong', valProp: 'optMinCandlesLong' },
    minCandlesForBlueLeg: { lockProp: 'lockMinCandlesBlue', valProp: 'optMinCandlesBlue' },
    atrMultiplier: { lockProp: 'lockAtrMultiplier', valProp: 'optAtrMultiplier' },
    longLegAtrMultiplier: { lockProp: 'lockLongLegAtrMult', valProp: 'optLongLegAtrMult' },
    blueLegAtrMultiplier: { lockProp: 'lockBlueLegAtrMult', valProp: 'optBlueLegAtrMult' },
    maxBlueLegPercent: { lockProp: 'lockMaxBlueLegPercent', valProp: 'optMaxBlueLegPercent' },
    maxBreakoutAtrMultiplier: { lockProp: 'lockMaxBreakoutAtr', valProp: 'optMaxBreakoutAtr' },
    maxCandlesToEnter: { lockProp: 'lockMaxCandlesToEnter', valProp: 'optMaxCandlesToEnter' },
    maxRiskReward: { lockProp: 'lockMaxRiskReward', valProp: 'optMaxRiskReward' },
    timeStopCandles: { lockProp: 'lockTimeStopCandles', valProp: 'optTimeStopCandles' },
    maxPositionToRiskRatio: { lockProp: 'lockMaxPositionToRiskRatio', valProp: 'optMaxPositionToRiskRatio' },
    minAtrPercent: { lockProp: 'lockMinAtrPercent', valProp: 'optMinAtrPercent' },
    s2RsiThreshold: { lockProp: 'lockS2RsiThreshold', valProp: 'optS2RsiThreshold' },
    minEntryPivotAtr: { lockProp: 'lockMinEntryPivotAtr', valProp: 'optMinEntryPivotAtr' },
  };

  for (const key of keys) {
    if (!nextRanges[key]) continue;
    const r = { ...nextRanges[key] };

    // Pin locked parameters strictly to locked value with 100% convergence
    const mapping = lockKeyMap[key];
    if (locks && mapping && locks[mapping.lockProp]) {
      const lockedVal = Number(locks[mapping.valProp]);
      if (!isNaN(lockedVal)) {
        r.bestVal = lockedVal;
        r.min = lockedVal;
        r.max = lockedVal;
        r.boundMin = lockedVal;
        r.boundMax = lockedVal;
        r.userMin = lockedVal;
        r.userMax = lockedVal;
        r.convergence = 100;
        r.isManualOverride = true;
        nextRanges[key] = r;
        continue;
      }
    }

    // Determine user-defined hard boundaries
    const boundMin = Number(r.userMin ?? r.boundMin ?? r.min);
    const boundMax = Number(r.userMax ?? r.boundMax ?? r.max);
    const hardMin = Math.min(boundMin, boundMax);
    const hardMax = Math.max(boundMin, boundMax);

    if (hardMin >= hardMax) {
      r.min = hardMin;
      r.max = hardMax;
      r.boundMin = hardMin;
      r.boundMax = hardMax;
      r.userMin = hardMin;
      r.userMax = hardMax;
      r.bestVal = hardMin;
      r.convergence = 100;
      nextRanges[key] = r;
      continue;
    }

    const values = samplePool.map((t) => {
      const v = Number(t[key] ?? 0);
      return isNaN(v) ? 0 : v;
    });
    let weightedSum = 0;
    let totalWeight = 0;
    for (const t of samplePool) {
      const weight = Math.max(1, t.netProfit > 0 ? t.netProfit : 1);
      const v = Number(t[key] ?? 0);
      weightedSum += (isNaN(v) ? 0 : v) * weight;
      totalWeight += weight;
    }
    const center = totalWeight > 0 ? weightedSum / totalWeight : values.reduce((a, b) => a + b, 0) / values.length;
    const safeCenter = Math.max(hardMin, Math.min(hardMax, center));

    const variance = values.reduce((sum, v) => sum + Math.pow(v - safeCenter, 2), 0) / values.length;
    const stdDev = Math.sqrt(variance);

    // Simulated annealing cooling factor: contracts gracefully over iterations
    const coolingFactor = Math.max(0.35, 1.0 - (totalEvaluated / 1200));
    const step = Number(r.step) > 0 ? Number(r.step) : 1;
    const spread = Math.max(step * 1.5, (stdDev * 1.5 + step * 2) * coolingFactor);

    // Narrowed range around winning cluster
    let newMin = safeCenter - spread;
    let newMax = safeCenter + spread;

    newMin = Math.round(newMin / step) * step;
    newMax = Math.round(newMax / step) * step;

    // STRICT INVARIANT: newMin and newMax MUST NEVER fall outside [hardMin, hardMax]!
    newMin = Math.max(hardMin, Math.min(hardMax, newMin));
    newMax = Math.min(hardMax, Math.max(hardMin, newMax));

    if (newMax - newMin < step * 2) {
      newMin = Math.max(hardMin, safeCenter - step);
      newMax = Math.min(hardMax, safeCenter + step);
    }

    // Re-verify strictly within bounds
    newMin = Math.max(hardMin, Math.min(hardMax, newMin));
    newMax = Math.min(hardMax, Math.max(hardMin, newMax));

    const bestTrial = samplePool[0];
    const rawBestVal = Number(bestTrial[key]);
    r.bestVal = Math.max(hardMin, Math.min(hardMax, isNaN(rawBestVal) ? safeCenter : rawBestVal));
    r.min = parseFloat(newMin.toFixed(2));
    r.max = parseFloat(newMax.toFixed(2));
    r.boundMin = hardMin;
    r.boundMax = hardMax;
    r.userMin = hardMin;
    r.userMax = hardMax;

    const span = r.max - r.min;
    const totalSpan = hardMax - hardMin;
    r.convergence = totalSpan > 0 ? Math.round(Math.max(0, Math.min(100, (1 - span / totalSpan) * 100))) : 100;

    nextRanges[key] = r;
  }

  return nextRanges;
}

function getDefaultRangesForTimeframe(timeframe: string): any {
  const isScalp = timeframe === '5m';
  const isSwing = timeframe === '1h' || timeframe === '4h' || timeframe === '1d' || timeframe === '1w';

  const makeRange = (min: number, max: number, globalMin: number, globalMax: number, bestVal: number, step: number) => {
    const span = max - min;
    const globalSpan = globalMax - globalMin;
    const convergence = Math.round(Math.max(10, Math.min(95, (1 - span / globalSpan) * 100)));
    return { min, max, globalMin, globalMax, boundMin: min, boundMax: max, userMin: min, userMax: max, bestVal, step, convergence, isManualOverride: false };
  };

  if (isScalp) {
    return {
      atrPeriod: makeRange(20, 65, 12, 100, 45, 5),
      minCandles: makeRange(2, 5, 1, 8, 3, 1),
      minCandlesForLongLeg: makeRange(8, 22, 5, 36, 14, 2),
      minCandlesForBlueLeg: makeRange(2, 10, 1, 20, 3, 1),
      atrMultiplier: makeRange(2.0, 4.25, 1.5, 6.0, 3.0, 0.25),
      longLegAtrMultiplier: makeRange(6.0, 14.5, 4.0, 22.0, 9.5, 0.5),
      blueLegAtrMultiplier: makeRange(2.0, 6.0, 1.0, 12.0, 3.0, 0.25),
      maxBlueLegPercent: makeRange(35, 75, 20, 90, 55, 5),
      maxBreakoutAtrMultiplier: makeRange(2.0, 5.5, 1.0, 8.0, 3.5, 0.5),
      maxCandlesToEnter: makeRange(10, 60, 5, 120, 35, 5),
      maxRiskReward: makeRange(1.5, 4.5, 0.25, 10.0, 2.5, 0.25),
      timeStopCandles: makeRange(20, 120, 5, 200, 80, 5),
      maxPositionToRiskRatio: makeRange(50, 600, 20, 1000, 300, 50),
      minAtrPercent: makeRange(0.15, 0.55, 0.0, 1.5, 0.25, 0.05),
      s2RsiThreshold: makeRange(30, 44, 0, 49, 38, 2),
      minEntryPivotAtr: makeRange(0.0, 3.0, 0.0, 8.0, 0.0, 0.25),
    };
  }

  if (isSwing) {
    return {
      atrPeriod: makeRange(14, 45, 8, 80, 24, 2),
      minCandles: makeRange(1, 4, 1, 6, 2, 1),
      minCandlesForLongLeg: makeRange(5, 16, 4, 24, 10, 1),
      minCandlesForBlueLeg: makeRange(1, 8, 1, 16, 2, 1),
      atrMultiplier: makeRange(1.5, 3.5, 1.0, 5.0, 2.4, 0.2),
      longLegAtrMultiplier: makeRange(4.5, 12.0, 3.0, 18.0, 8.0, 0.5),
      blueLegAtrMultiplier: makeRange(1.5, 5.5, 1.0, 10.0, 2.5, 0.25),
      maxBlueLegPercent: makeRange(30, 70, 20, 85, 50, 5),
      maxBreakoutAtrMultiplier: makeRange(1.5, 5.0, 1.0, 7.0, 3.0, 0.5),
      maxCandlesToEnter: makeRange(10, 50, 5, 100, 30, 5),
      maxRiskReward: makeRange(1.5, 7.0, 0.25, 12.0, 3.5, 0.25),
      timeStopCandles: makeRange(20, 120, 5, 200, 60, 5),
      maxPositionToRiskRatio: makeRange(50, 600, 20, 1000, 300, 50),
      minAtrPercent: makeRange(0.2, 0.8, 0.0, 2.0, 0.3, 0.05),
      s2RsiThreshold: makeRange(30, 44, 0, 49, 38, 2),
      minEntryPivotAtr: makeRange(0.0, 3.0, 0.0, 8.0, 0.0, 0.25),
    };
  }

  return {
    atrPeriod: makeRange(18, 55, 10, 90, 32, 4),
    minCandles: makeRange(1, 5, 1, 8, 3, 1),
    minCandlesForLongLeg: makeRange(6, 20, 5, 30, 14, 2),
    minCandlesForBlueLeg: makeRange(2, 10, 1, 18, 3, 1),
    atrMultiplier: makeRange(1.8, 4.0, 1.2, 5.5, 2.8, 0.25),
    longLegAtrMultiplier: makeRange(5.0, 14.0, 3.5, 20.0, 9.0, 0.5),
    blueLegAtrMultiplier: makeRange(1.8, 6.0, 1.0, 11.0, 3.0, 0.25),
    maxBlueLegPercent: makeRange(35, 75, 25, 85, 55, 5),
    maxBreakoutAtrMultiplier: makeRange(1.8, 5.5, 1.0, 7.5, 3.5, 0.5),
    maxCandlesToEnter: makeRange(10, 60, 5, 120, 35, 5),
    maxRiskReward: makeRange(1.5, 6.0, 0.25, 10.0, 3.0, 0.25),
    timeStopCandles: makeRange(20, 120, 5, 200, 80, 5),
    maxPositionToRiskRatio: makeRange(50, 600, 20, 1000, 300, 50),
    minAtrPercent: makeRange(0.15, 0.65, 0.0, 1.5, 0.25, 0.05),
    s2RsiThreshold: makeRange(30, 44, 0, 49, 38, 2),
    minEntryPivotAtr: makeRange(0.0, 3.0, 0.0, 8.0, 0.0, 0.25),
  };
}

function getNextCandidateFromAdaptiveRanges(
  ranges: any,
  visited: Set<string>,
  totalEvaluated: number,
  locks: any
) {
  const l = locks || {};
  const sampleParam = (r: any, isLocked: boolean, lockedVal: any) => {
    const numLocked = Number(lockedVal);
    if (isLocked) return !isNaN(numLocked) ? parseFloat(numLocked.toFixed(2)) : 0;
    if (!r) return !isNaN(numLocked) ? parseFloat(numLocked.toFixed(2)) : 0;

    const boundMin = Number(r.userMin ?? r.boundMin ?? r.min);
    const boundMax = Number(r.userMax ?? r.boundMax ?? r.max);
    const hardMin = Math.min(boundMin, boundMax);
    const hardMax = Math.max(boundMin, boundMax);

    if (hardMin >= hardMax) {
      return parseFloat(hardMin.toFixed(2));
    }

    const rawCurMin = Number(r.min);
    const rawCurMax = Number(r.max);
    const curMin = Math.max(hardMin, Math.min(hardMax, isNaN(rawCurMin) ? hardMin : rawCurMin));
    const curMax = Math.min(hardMax, Math.max(hardMin, isNaN(rawCurMax) ? hardMax : rawCurMax));
    const step = Number(r.step) > 0 ? Number(r.step) : 1;

    let candidateVal: number;
    const rand = Math.random();

    // 70% sample around bestVal (contracted exploitation)
    if (rand < 0.70 && r.bestVal !== undefined) {
      const best = Math.max(curMin, Math.min(curMax, Number(r.bestVal)));
      const offset = (Math.floor(Math.random() * 3) - 1) * step;
      candidateVal = Math.max(curMin, Math.min(curMax, best + offset));
    }
    // 20% explore within active contracted range [curMin, curMax]
    else if (rand < 0.90) {
      const count = Math.max(1, Math.round((curMax - curMin) / step));
      const idx = Math.floor(Math.random() * (count + 1));
      candidateVal = curMin + idx * step;
    }
    // 10% explore across user's full defined range [hardMin, hardMax]
    // NEVER go outside [hardMin, hardMax]!
    else {
      const fullCount = Math.max(1, Math.round((hardMax - hardMin) / step));
      const gIdx = Math.floor(Math.random() * (fullCount + 1));
      candidateVal = hardMin + gIdx * step;
    }

    // Absolute hard clamp: can NEVER be outside [hardMin, hardMax]
    const clamped = Math.min(hardMax, Math.max(hardMin, candidateVal));
    const rounded = Math.round(clamped / step) * step;
    const finalVal = Math.min(hardMax, Math.max(hardMin, rounded));
    return parseFloat(finalVal.toFixed(2));
  };

  for (let attempts = 0; attempts < 350; attempts++) {
    const candidate = {
      atrPeriod: sampleParam(ranges.atrPeriod, l.lockAtrPeriod, l.optAtrPeriod ?? 45),
      minCandles: sampleParam(ranges.minCandles, l.lockMinCandles, l.optMinCandles ?? 3),
      minCandlesForLongLeg: sampleParam(ranges.minCandlesForLongLeg, l.lockMinCandlesLong, l.optMinCandlesLong ?? 14),
      minCandlesForBlueLeg: sampleParam(ranges.minCandlesForBlueLeg, l.lockMinCandlesBlue, l.optMinCandlesBlue ?? 3),
      atrMultiplier: sampleParam(ranges.atrMultiplier, l.lockAtrMultiplier, l.optAtrMultiplier ?? 3.0),
      longLegAtrMultiplier: sampleParam(ranges.longLegAtrMultiplier, l.lockLongLegAtrMult, l.optLongLegAtrMult ?? 9.5),
      blueLegAtrMultiplier: sampleParam(ranges.blueLegAtrMultiplier, l.lockBlueLegAtrMult, l.optBlueLegAtrMult ?? 3.0),
      maxBlueLegPercent: sampleParam(ranges.maxBlueLegPercent, l.lockMaxBlueLegPercent, l.optMaxBlueLegPercent ?? 55),
      maxBreakoutAtrMultiplier: sampleParam(ranges.maxBreakoutAtrMultiplier, l.lockMaxBreakoutAtr, l.optMaxBreakoutAtr ?? 3.5),
      maxCandlesToEnter: sampleParam(ranges.maxCandlesToEnter, l.lockMaxCandlesToEnter, l.optMaxCandlesToEnter ?? 100),
      maxRiskReward: sampleParam(ranges.maxRiskReward, l.lockMaxRiskReward, l.optMaxRiskReward ?? 2.5),
      timeStopCandles: sampleParam(ranges.timeStopCandles, l.lockTimeStopCandles, l.optTimeStopCandles ?? 80),
      maxPositionToRiskRatio: sampleParam(ranges.maxPositionToRiskRatio, l.lockMaxPositionToRiskRatio, l.optMaxPositionToRiskRatio ?? 300),
      minAtrPercent: sampleParam(ranges.minAtrPercent, l.lockMinAtrPercent, l.optMinAtrPercent ?? 0.25),
      s2RsiThreshold: sampleParam(ranges.s2RsiThreshold, l.lockS2RsiThreshold, l.optS2RsiThreshold ?? 38),
      minEntryPivotAtr: sampleParam(ranges.minEntryPivotAtr, l.lockMinEntryPivotAtr, l.optMinEntryPivotAtr ?? 0),
    };

    const hash = generateConfigHash(candidate);
    if (!visited.has(hash)) {
      return candidate;
    }
  }

  return null;
}

function processFilteredTrades(
  allTrades: any[],
  baseConfig: any,
  constraints: any
) {
  // Deterministic sorting strictly identical to manual scan
  const sorted = [...allTrades].sort((a, b) => {
    const eA = a.entryTime || a.timeF || 0;
    const eB = b.entryTime || b.timeF || 0;
    if (eA !== eB) return eA - eB;
    const sA = (a as any).score ?? (a as any).confidence ?? 0;
    const sB = (b as any).score ?? (b as any).confidence ?? 0;
    if (sB !== sA) return sB - sA;
    return ((a as any).symbol || '').localeCompare((b as any).symbol || '');
  });

  let effectiveTrades: any[] = [];
  if (!baseConfig.noConcurrentPositions) {
    // Enforce max 1 concurrent open trade per symbol in Multi-Position mode (matches XT futures & live scanner)
    const lastExitBySymbol = new Map<string, number>();
    for (const t of sorted) {
      const symKey = (t.symbol || t.id || '').toString().trim().toLowerCase().replace(/[\s\-_\/]+/g, '');
      const eTime = t.entryTime || t.timeF || 0;
      const xTime = t.exitTime || eTime;
      const symLastExit = lastExitBySymbol.get(symKey) || 0;
      if (!symKey || eTime >= symLastExit) {
        effectiveTrades.push(t);
        if (symKey) lastExitBySymbol.set(symKey, Math.max(symLastExit, xTime));
      }
    }
  } else {
    let lastExitTime = 0;
    for (const t of sorted) {
      const eTime = t.entryTime || t.timeF || 0;
      const xTime = t.exitTime || eTime;
      if (eTime >= lastExitTime) {
        effectiveTrades.push(t);
        lastExitTime = Math.max(lastExitTime, xTime);
      }
    }
  }

  // Re-scale chronological portfolio compounding in percent riskMode (matching BacktestScannerModal)
  if (baseConfig.riskMode === 'percent' && effectiveTrades.length > 0 && baseConfig.capital > 0) {
    let runningPortfolioEq = baseConfig.capital;
    effectiveTrades = effectiveTrades.map((t) => {
      const baseCap = (t.capitalBeforeTrade && t.capitalBeforeTrade > 0) ? t.capitalBeforeTrade : baseConfig.capital;
      const scale = runningPortfolioEq / baseCap;
      if (Math.abs(scale - 1) <= 0.002) {
        runningPortfolioEq = Math.max(1, runningPortfolioEq + (t.pnl || 0));
        return t;
      }
      const scaledPnl = parseFloat(((t.pnl || 0) * scale).toFixed(4));
      const scaledFee = t.fee !== undefined ? parseFloat((t.fee * scale).toFixed(4)) : (t.commission !== undefined ? parseFloat((t.commission * scale).toFixed(4)) : 0);
      const scaledEntryFee = t.entryFee !== undefined ? parseFloat((t.entryFee * scale).toFixed(4)) : undefined;
      const scaledExitFee = t.exitFee !== undefined ? parseFloat((t.exitFee * scale).toFixed(4)) : undefined;
      const scaledRealizedRisk = t.realizedRisk !== undefined ? parseFloat((t.realizedRisk * scale).toFixed(4)) : undefined;
      const scaledRisk = parseFloat(((t.riskAmount || 0) * scale).toFixed(4));
      const scaledEntryNotional = t.entryNotional !== undefined ? parseFloat((t.entryNotional * scale).toFixed(4)) : undefined;
      const scaledExitNotional = t.exitNotional !== undefined ? parseFloat((t.exitNotional * scale).toFixed(4)) : undefined;
      const capBefore = parseFloat(runningPortfolioEq.toFixed(4));
      runningPortfolioEq = Math.max(1, parseFloat((runningPortfolioEq + scaledPnl).toFixed(4)));
      return {
        ...t,
        positionSize: (t.positionSize || 0) * scale,
        positionValue: parseFloat(((t.positionValue || 0) * scale).toFixed(4)),
        riskAmount: scaledRisk,
        targetRiskAmount: scaledRisk,
        realizedRisk: scaledRealizedRisk,
        grossPnl: t.grossPnl !== undefined ? parseFloat((t.grossPnl * scale).toFixed(4)) : undefined,
        entryFee: scaledEntryFee,
        exitFee: scaledExitFee,
        fee: scaledFee,
        commission: scaledFee,
        pnl: scaledPnl,
        pnlPercent: parseFloat(((scaledPnl / capBefore) * 100).toFixed(4)),
        entryNotional: scaledEntryNotional,
        exitNotional: scaledExitNotional,
        capitalBeforeTrade: capBefore,
        capitalAfterTrade: runningPortfolioEq,
      };
    });
  }

  const totalTrades = effectiveTrades.length;
  const winTrades = effectiveTrades.filter((t) => t.status === 'WIN').length;
  const lossTrades = effectiveTrades.filter((t) => t.status === 'LOSS').length;
  const grossProfitSum = effectiveTrades.filter((t) => t.pnl > 0).reduce((acc, t) => acc + t.pnl, 0);
  const grossLossSum = effectiveTrades.filter((t) => t.pnl < 0).reduce((acc, t) => acc + Math.abs(t.pnl), 0);
  const netProfitSum = effectiveTrades.reduce((acc, t) => acc + t.pnl, 0);
  const totalFeesSum = effectiveTrades.reduce((acc, t) => acc + (t.fee || t.commission || 0), 0);

  const winRate = totalTrades > 0 ? parseFloat(((winTrades / totalTrades) * 100).toFixed(1)) : 0;
  const profitFactor =
    grossLossSum > 0
      ? parseFloat((grossProfitSum / grossLossSum).toFixed(2))
      : grossProfitSum > 0
      ? 99.9
      : 0;
  const netProfit = parseFloat(netProfitSum.toFixed(2));
  const totalFees = parseFloat(totalFeesSum.toFixed(2));

  // Peak-to-Trough Drawdown on timeline & sampled equity curve
  const sortedByExit = [...effectiveTrades].sort(
    (a, b) => (a.exitTime || a.entryTime || 0) - (b.exitTime || b.entryTime || 0)
  );
  let curEq = baseConfig.capital;
  let peakEq = baseConfig.capital;
  let maxDd = 0;
  const sampledEquityPoints: { time: number; equity: number; pnl?: number; symbol?: string }[] = [
    { time: sortedByExit[0]?.entryTime || Date.now() - 3600000, equity: Math.round(curEq) }
  ];

  const eqStep = Math.max(1, Math.floor(sortedByExit.length / 80));
  for (let i = 0; i < sortedByExit.length; i++) {
    const t = sortedByExit[i];
    curEq += t.pnl;
    if (curEq > peakEq) peakEq = curEq;
    const dd = peakEq > 0 ? ((peakEq - curEq) / peakEq) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    if (i % eqStep === 0 || i === sortedByExit.length - 1) {
      sampledEquityPoints.push({
        time: t.exitTime || t.entryTime || Date.now(),
        equity: Math.round(curEq),
        pnl: parseFloat((t.pnl || 0).toFixed(2)),
        symbol: t.symbol,
      });
    }
  }
  const maxDrawdown = parseFloat(maxDd.toFixed(2));

  const isValid =
    maxDrawdown <= (constraints.targetMaxDrawdown || 20.0) &&
    winRate >= (constraints.targetMinWinRate || 40.0) &&
    totalTrades >= (constraints.targetMinTrades || 100);

  return {
    totalTrades,
    winTrades,
    lossTrades,
    winRate,
    profitFactor,
    netProfit,
    totalFees,
    maxDrawdown,
    isValid,
    effectiveTrades,
    equityPoints: sampledEquityPoints,
  };
}

async function ensureDatasetChunksCachedOnDisk(
  datasetId: string,
  onProgress?: (msg: string) => void,
  maxChunksToLoad: number = Infinity,
  checkStop?: () => boolean
): Promise<boolean> {
  const diskCacheDir = resolveSafeDatasetDir(datasetId);
  if (!diskCacheDir) return false;
  const completeFlagPath = path.join(diskCacheDir, '_complete.flag');
  try {
    fs.mkdirSync(diskCacheDir, { recursive: true });
  } catch {}

  const isValidLocalChunkFile = (filePath: string): boolean => {
    try {
      if (!fs.existsSync(filePath)) return false;
      const st = fs.statSync(filePath);
      return st.size > 2;
    } catch {
      return false;
    }
  };

  const writeChunkAtomically = (filePath: string, content: string) => {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmpPath, content);
    fs.renameSync(tmpPath, filePath);
  };

  const initRes = await ensureDatabaseInitialized();
  if (!initRes.success) {
    return countLocalDatasetChunks(datasetId) > 0;
  }

  // Always verify lightweight chunk_index list against PostgreSQL (~10ms, integers only)
  // so a stale or poisoned _complete.flag with 12/93 chunks can NEVER hide the remaining 700+ chunks!
  let allIndices: number[] = [];
  try {
    const idxRes = await withDbRetry(
      () =>
        pool.query(
          `SELECT DISTINCT chunk_index FROM candle_chunks WHERE dataset_id = $1 ORDER BY chunk_index ASC;`,
          [datasetId]
        ),
      2,
      800
    );
    allIndices = idxRes.rows.map((r: any) => Number(r.chunk_index));
  } catch (err: any) {
    console.warn(`[Chunk Sync] Could not list chunk indices for ${datasetId}:`, err.message);
    return countLocalDatasetChunks(datasetId) > 0;
  }

  const totalChunks = allIndices.length;
  if (totalChunks === 0) {
    return countLocalDatasetChunks(datasetId) > 0;
  }

  const targetIndices = Number.isFinite(maxChunksToLoad) ? allIndices.slice(0, maxChunksToLoad) : allIndices;
  const missingIndices: number[] = [];
  for (const idx of targetIndices) {
    const filePath = path.join(diskCacheDir, `chunk_${String(idx).padStart(5, '0')}.json`);
    if (!isValidLocalChunkFile(filePath)) {
      missingIndices.push(idx);
    }
  }

  const alreadyCached = targetIndices.length - missingIndices.length;
  if (missingIndices.length === 0) {
    if (!Number.isFinite(maxChunksToLoad) || targetIndices.length >= totalChunks) {
      try { fs.writeFileSync(completeFlagPath, String(totalChunks)); } catch {}
    }
    return true;
  }

  // Stale _complete.flag detected (disk had fewer chunks than PostgreSQL) -> remove and heal missing chunks!
  if (fs.existsSync(completeFlagPath)) {
    console.log(`[Chunk Sync] 🔧 Self-healing ${datasetId}: disk had ${alreadyCached}/${totalChunks} chunks; syncing ${missingIndices.length} missing chunks from PostgreSQL...`);
    try { fs.unlinkSync(completeFlagPath); } catch {}
  }

  onProgress?.(`در حال آماده‌سازی و بارگذاری ${targetIndices.length} چانک دیتابیس (${alreadyCached}/${targetIndices.length})...`);

  // Safe small batches (2 chunks ≈ 3-5MB per query) with 3 concurrent workers so 800MB+ datasets NEVER timeout or OOM!
  const batchSize = 2;
  const batches: number[][] = [];
  for (let i = 0; i < missingIndices.length; i += batchSize) {
    batches.push(missingIndices.slice(i, i + batchSize));
  }

  const concurrency = 3;
  const queue = [...batches];
  let completedChunks = alreadyCached;
  const shouldAbort = () => (checkStop ? checkStop() : false);

  const fetchSingleChunkWithRetry = async (chunkIdx: number): Promise<boolean> => {
    const filePath = path.join(diskCacheDir, `chunk_${String(chunkIdx).padStart(5, '0')}.json`);
    if (isValidLocalChunkFile(filePath)) return true;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (shouldAbort()) return false;
      try {
        const res = await pool.query(
          `SELECT chunk_index, items_json FROM candle_chunks WHERE dataset_id = $1 AND chunk_index = $2 LIMIT 1;`,
          [datasetId, chunkIdx]
        );
        if (res.rows.length > 0 && res.rows[0].items_json) {
          writeChunkAtomically(filePath, res.rows[0].items_json);
          return true;
        }
        return false;
      } catch (err: any) {
        if (attempt === 3) {
          console.warn(`[Sync Chunk Failed] ${datasetId} chunk #${chunkIdx} after 3 attempts:`, err.message);
        } else {
          await sleep(attempt * 700);
        }
      }
    }
    return false;
  };

  const worker = async () => {
    while (queue.length > 0 && !shouldAbort()) {
      const batchIndices = queue.shift();
      if (!batchIndices || batchIndices.length === 0) break;

      try {
        const res = await pool.query(
          `SELECT chunk_index, items_json FROM candle_chunks WHERE dataset_id = $1 AND chunk_index = ANY($2::int[]) ORDER BY chunk_index ASC;`,
          [datasetId, batchIndices]
        );
        const fetchedSet = new Set<number>();
        for (const row of res.rows) {
          const idx = Number(row.chunk_index || 0);
          if (!row.items_json) continue;
          const chunkFileName = `chunk_${String(idx).padStart(5, '0')}.json`;
          const filePath = path.join(diskCacheDir, chunkFileName);
          if (!isValidLocalChunkFile(filePath)) {
            writeChunkAtomically(filePath, row.items_json);
          }
          fetchedSet.add(idx);
          completedChunks++;
        }
        // Retry any chunk index missing from the batch response individually
        for (const idx of batchIndices) {
          if (!fetchedSet.has(idx) && !shouldAbort()) {
            const ok = await fetchSingleChunkWithRetry(idx);
            if (ok) completedChunks++;
          }
        }
        const pct = Math.min(100, Math.round((completedChunks / targetIndices.length) * 100));
        onProgress?.(`در حال بارگذاری سریع داده‌ها (${completedChunks}/${targetIndices.length} چانک - ${pct}٪)...`);
      } catch (err: any) {
        console.warn(`[Sync Batch Warning] ${datasetId} batch [${batchIndices.join(',')}]: ${err.message} — retrying individually...`);
        for (const idx of batchIndices) {
          if (shouldAbort()) break;
          const ok = await fetchSingleChunkWithRetry(idx);
          if (ok) {
            completedChunks++;
            const pct = Math.min(100, Math.round((completedChunks / targetIndices.length) * 100));
            onProgress?.(`در حال بارگذاری سریع داده‌ها (${completedChunks}/${targetIndices.length} چانک - ${pct}٪)...`);
          }
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  // Only write _complete.flag when 100% of PostgreSQL chunks are verified on disk
  let verifiedAll = true;
  for (const idx of allIndices) {
    const filePath = path.join(diskCacheDir, `chunk_${String(idx).padStart(5, '0')}.json`);
    if (!isValidLocalChunkFile(filePath)) {
      verifiedAll = false;
      break;
    }
  }
  if (verifiedAll && !shouldAbort()) {
    try { fs.writeFileSync(completeFlagPath, String(totalChunks)); } catch {}
  }
  return true;
}

async function forEachDatasetChunkSymbol(
  datasetId: string,
  options: {
    symbols?: string[] | null;
    startTime?: number | null;
    endTime?: number | null;
    maxSymbols?: number;
    checkStop?: () => boolean;
    onProgress?: (msg: string) => void;
    onSkipped?: (symbol: string, reason: string) => void;
  },
  onSymbol: (pair: { symbol: string; baseAsset: string; quoteAsset: string }, candles: CandleData[]) => void | Promise<void>
): Promise<number> {
  await ensureDatasetChunksCachedOnDisk(datasetId, options.onProgress, Infinity, options.checkStop);
  const diskCacheDir = resolveSafeDatasetDir(datasetId);
  if (!diskCacheDir || !fs.existsSync(diskCacheDir)) return 0;

  const files = fs.readdirSync(diskCacheDir).filter((f) => f.startsWith('chunk_') && f.endsWith('.json')).sort();
  const symbolsFilterSet = buildSymbolFilterSet(options.symbols);
  const maxSymbols = options.maxSymbols && options.maxSymbols > 0 ? options.maxSymbols : Infinity;
  const seen = new Set<string>();
  let processed = 0;
  let totalItems = 0;
  let skippedBySymbol = 0;
  let skippedByDateRange = 0;
  let skippedShortRaw = 0;
  let skippedDuplicate = 0;
  let corruptChunks = 0;

  for (let i = 0; i < files.length; i++) {
    if (options.checkStop?.()) break;
    if (processed >= maxSymbols) break;
    const fullPath = path.join(diskCacheDir, files[i]);
    let items: any[] | null = null;
    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      items = JSON.parse(raw);
    } catch {
      corruptChunks++;
      // Self-heal corrupted disk chunk by deleting it so next sync re-fetches cleanly
      try { fs.unlinkSync(fullPath); } catch {}
      try { fs.unlinkSync(path.join(diskCacheDir, '_complete.flag')); } catch {}
      continue;
    }

    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (options.checkStop?.()) break;
      if (processed >= maxSymbols) break;
      totalItems++;
      const cleanSym = (item.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!cleanSym || seen.has(cleanSym)) {
        skippedDuplicate++;
        continue;
      }
      if (!isSymbolAllowedBySet(item.symbol, symbolsFilterSet)) {
        skippedBySymbol++;
        continue;
      }
      seen.add(cleanSym);

      const rawTuples = Array.isArray(item.tuples) ? item.tuples : [];
      if (rawTuples.length < 50) {
        skippedShortRaw++;
        options.onSkipped?.(item.symbol, `تعداد کل کندل‌های ذخیره‌شده کمتر از ۵۰ است (${rawTuples.length} کندل)`);
        continue;
      }
      let candles: CandleData[] = rawTuples.map((t: any[]) => ({
        time: t[0],
        open: t[1],
        high: t[2],
        low: t[3],
        close: t[4],
        volume: t[5],
      }));
      candles = filterCandlesByMsRange(candles, options.startTime, options.endTime);
      if (candles.length < 50) {
        skippedByDateRange++;
        options.onSkipped?.(item.symbol, `در بازه زمانی انتخابی کمتر از ۵۰ کندل دارد (${candles.length} کندل از ${rawTuples.length})`);
        continue;
      }

      const baseAsset = item.baseAsset || (item.symbol?.includes('_') ? item.symbol.split('_')[0].toUpperCase() : 'CRYPTO');
      await onSymbol(
        { symbol: item.symbol, baseAsset, quoteAsset: item.quoteAsset || 'USDT' },
        candles
      );
      processed++;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  console.log(
    `[Dataset Stream] ${datasetId}: chunks=${files.length}, items=${totalItems}, processed=${processed}, skippedSymbol=${skippedBySymbol}, skippedDateRange=${skippedByDateRange}, skippedShortRaw=${skippedShortRaw}, skippedDup=${skippedDuplicate}, corruptChunks=${corruptChunks}`
  );
  return processed;
}

async function streamEvaluateDatasetFromPostgres(
  datasetId: string,
  candidate: any,
  strategyId: string,
  baseConfig: any,
  constraints: any,
  symbolsFilter?: string[],
  checkStopCondition: boolean = false,
  maxSymbols: number = Infinity
) {
  const allTrades: any[] = [];
  const effExch: 'xt' | 'binance' = baseConfig.exchange === 'binance' ? 'binance' : 'xt';
  if (effExch === 'xt') {
    await getXtSymbolsOpenApiMap().catch(() => {});
  }

  await forEachDatasetChunkSymbol(
    datasetId,
    {
      symbols: symbolsFilter,
      startTime: baseConfig?.startTime,
      endTime: baseConfig?.endTime,
      maxSymbols,
      checkStop: () => Boolean(checkStopCondition && serverOptimizerState.shouldStop),
    },
    (pair, candles) => {
      const isMlStrategy = strategyId === 'strategy_4_ml_zigzag';
      const atrResult = isMlStrategy ? { atrValues: [] as number[] } : calculateATR(candles, candidate.atrPeriod);
      const zzResult = isMlStrategy ? { points: [] as any[] } : calculateAtrZigZag(candles, atrResult.atrValues, candidate.atrMultiplier, candidate.minCandles);
      const legs = isMlStrategy
        ? ([] as any[])
        : analyzeZigZagLegs(
            zzResult.points,
            candidate.minCandlesForLongLeg,
            candidate.longLegAtrMultiplier,
            candidate.maxBlueLegPercent,
            candidate.maxBreakoutAtrMultiplier,
            candles,
            candidate.minCandlesForBlueLeg ?? 1,
            candidate.blueLegAtrMultiplier ?? 0.1
          );
      const xtMeta = effExch === 'xt' ? getXtSymbolMeta(toXtSymbol(pair.symbol)) : undefined;

      const stratConfig: any = {
        capital: baseConfig.capital,
        selectedStrategyId: strategyId,
        riskMode: baseConfig.riskMode,
        riskAmountFixed: baseConfig.riskAmountFixed,
        riskPercent: baseConfig.riskPercent,
        entryCommissionPercent: baseConfig.entryCommissionPercent,
        exitCommissionPercent: baseConfig.exitCommissionPercent,
        commissionPercent: baseConfig.commissionPercent,
        slSlippagePercent: baseConfig.slSlippagePercent ?? (effExch === 'xt' ? 0.04 : 0),
        exchange: effExch,
        xtContractSize: xtMeta?.contractSize,
        xtMinNotional: xtMeta?.minNotional,
        maxRiskReward: candidate.maxRiskReward,
        maxCandlesToEnter: candidate.maxCandlesToEnter || baseConfig.maxCandlesToEnter || 100,
        maxTradesPerLeg: 1,
        showOnChart: false,
        noConcurrentPositions: isMlStrategy ? false : baseConfig.noConcurrentPositions,
        symbol: pair.symbol,
        timeStopEnabled: baseConfig.timeStopEnabled,
        timeStopCandles: candidate.timeStopCandles || 80,
        atrPeriod: candidate.atrPeriod,
        atrMultiplier: candidate.atrMultiplier,
        minCandles: candidate.minCandles,
        minCandlesForLongLeg: candidate.minCandlesForLongLeg,
        longLegAtrMultiplier: candidate.longLegAtrMultiplier,
        minCandlesForBlueLeg: candidate.minCandlesForBlueLeg ?? 1,
        blueLegAtrMultiplier: candidate.blueLegAtrMultiplier ?? 0.1,
        maxBlueLegPercent: candidate.maxBlueLegPercent,
        maxBreakoutAtrMultiplier: candidate.maxBreakoutAtrMultiplier,
        maxPositionToRiskRatio: candidate.maxPositionToRiskRatio || 300,
        minAtrPercent:
          candidate.minAtrPercent !== undefined && candidate.minAtrPercent !== null && !isNaN(Number(candidate.minAtrPercent))
            ? Math.max(0, Number(candidate.minAtrPercent))
            : (baseConfig.minAtrPercent ?? 0.25),
        s2RsiThreshold:
          candidate.s2RsiThreshold !== undefined && candidate.s2RsiThreshold !== null && !isNaN(Number(candidate.s2RsiThreshold))
            ? Number(candidate.s2RsiThreshold)
            : (baseConfig.s2RsiThreshold ?? 38),
        minEntryPivotAtr:
          candidate.minEntryPivotAtr !== undefined && candidate.minEntryPivotAtr !== null && !isNaN(Number(candidate.minEntryPivotAtr))
            ? Math.max(0, Number(candidate.minEntryPivotAtr))
            : (baseConfig.minEntryPivotAtr ?? 0),
        timeframe: baseConfig.timeframe || serverOptimizerState.timeframe || '5m',
      };

      let backtestRes: any;
      if (isMlStrategy) {
        backtestRes = runStrategy4MlBacktest(candles, stratConfig, atrResult.atrValues);
      } else if (strategyId === 'strategy_3_ab_midpoint') {
        backtestRes = runStrategy3Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, candidate.atrMultiplier, candidate.minCandles);
      } else if (strategyId === 'strategy_2_next_pivot') {
        backtestRes = runStrategy2Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, candidate.atrMultiplier, candidate.minCandles);
      } else {
        backtestRes = runStrategy1Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, candidate.atrMultiplier, candidate.minCandles);
      }

      const closed = (backtestRes.trades || [])
        .filter((t: any) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'BREAKEVEN')
        .map((t: any, idx: number) => ({
          ...t,
          id: `${pair.symbol}-${t.id || idx}`,
          symbol: pair.symbol,
        }));
      allTrades.push(...closed);
    }
  );

  return processFilteredTrades(allTrades, baseConfig, constraints);
}

async function evaluateCombinationOnServer(
  params: {
    atrPeriod: number;
    minCandles: number;
    minCandlesForLongLeg: number;
    minCandlesForBlueLeg?: number;
    atrMultiplier: number;
    longLegAtrMultiplier: number;
    blueLegAtrMultiplier?: number;
    maxBlueLegPercent: number;
    maxBreakoutAtrMultiplier: number;
    maxCandlesToEnter?: number;
    maxRiskReward: number;
    timeStopCandles?: number;
    maxPositionToRiskRatio?: number;
    minAtrPercent?: number;
    s2RsiThreshold?: number;
    minEntryPivotAtr?: number;
  },
  entries: ServerCandleEntry[],
  strategyId: string,
  baseConfig: {
    capital: number;
    riskMode: 'percent' | 'fixed';
    riskAmountFixed: number;
    riskPercent: number;
    entryCommissionPercent: number;
    exitCommissionPercent: number;
    commissionPercent: number;
    slSlippagePercent?: number;
    exchange?: 'xt' | 'binance';
    maxCandlesToEnter: number;
    noConcurrentPositions: boolean;
    timeStopEnabled: boolean;
    minAtrPercent?: number;
    s2RsiThreshold?: number;
    minEntryPivotAtr?: number;
  },
  constraints: {
    targetMaxDrawdown: number;
    targetMinWinRate: number;
    targetMinTrades: number;
  }
) {
  const allTrades: any[] = [];
  const effExch: 'xt' | 'binance' = baseConfig.exchange === 'binance' ? 'binance' : 'xt';
  if (effExch === 'xt') {
    await getXtSymbolsOpenApiMap().catch(() => {});
  }

  for (let i = 0; i < entries.length; i++) {
    if (serverOptimizerState.shouldStop) break;
    const item = entries[i];
    const candles = item.candles;
    if (!candles || candles.length < 50) continue;

    if (i > 0 && i % 4 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    const isMlStrategy = strategyId === 'strategy_4_ml_zigzag';
    const atrResult = isMlStrategy ? { atrValues: [] as number[] } : calculateATR(candles, params.atrPeriod);
    const zzResult = isMlStrategy ? { points: [] as any[] } : calculateAtrZigZag(candles, atrResult.atrValues, params.atrMultiplier, params.minCandles);
    const legs = isMlStrategy
      ? ([] as any[])
      : analyzeZigZagLegs(
          zzResult.points,
          params.minCandlesForLongLeg,
          params.longLegAtrMultiplier,
          params.maxBlueLegPercent,
          params.maxBreakoutAtrMultiplier,
          candles,
          params.minCandlesForBlueLeg ?? 1,
          params.blueLegAtrMultiplier ?? 0.1
        );
    const xtMeta = effExch === 'xt' ? getXtSymbolMeta(toXtSymbol(item.pair.symbol)) : undefined;

    const stratConfig: any = {
      capital: baseConfig.capital,
      selectedStrategyId: strategyId,
      riskMode: baseConfig.riskMode,
      riskAmountFixed: baseConfig.riskAmountFixed,
      riskPercent: baseConfig.riskPercent,
      entryCommissionPercent: baseConfig.entryCommissionPercent,
      exitCommissionPercent: baseConfig.exitCommissionPercent,
      commissionPercent: baseConfig.commissionPercent,
      slSlippagePercent: baseConfig.slSlippagePercent ?? (effExch === 'xt' ? 0.04 : 0),
      exchange: effExch,
      xtContractSize: xtMeta?.contractSize,
      xtMinNotional: xtMeta?.minNotional,
      maxRiskReward: params.maxRiskReward,
      maxCandlesToEnter: params.maxCandlesToEnter || baseConfig.maxCandlesToEnter || 100,
      maxTradesPerLeg: 1,
      showOnChart: false,
      noConcurrentPositions: isMlStrategy ? false : baseConfig.noConcurrentPositions,
      symbol: item.pair.symbol,
      timeStopEnabled: baseConfig.timeStopEnabled,
      timeStopCandles: params.timeStopCandles || 80,
      atrPeriod: params.atrPeriod,
      atrMultiplier: params.atrMultiplier,
      minCandles: params.minCandles,
      minCandlesForLongLeg: params.minCandlesForLongLeg,
      longLegAtrMultiplier: params.longLegAtrMultiplier,
      minCandlesForBlueLeg: params.minCandlesForBlueLeg ?? 1,
      blueLegAtrMultiplier: params.blueLegAtrMultiplier ?? 0.1,
      maxBlueLegPercent: params.maxBlueLegPercent,
      maxBreakoutAtrMultiplier: params.maxBreakoutAtrMultiplier,
      maxPositionToRiskRatio: params.maxPositionToRiskRatio || 300,
      minAtrPercent:
        params.minAtrPercent !== undefined && params.minAtrPercent !== null && !isNaN(Number(params.minAtrPercent))
          ? Math.max(0, Number(params.minAtrPercent))
          : (baseConfig.minAtrPercent ?? 0.25),
      s2RsiThreshold:
        params.s2RsiThreshold !== undefined && params.s2RsiThreshold !== null && !isNaN(Number(params.s2RsiThreshold))
          ? Number(params.s2RsiThreshold)
          : (baseConfig.s2RsiThreshold ?? 38),
      minEntryPivotAtr:
        params.minEntryPivotAtr !== undefined && params.minEntryPivotAtr !== null && !isNaN(Number(params.minEntryPivotAtr))
          ? Math.max(0, Number(params.minEntryPivotAtr))
          : (baseConfig.minEntryPivotAtr ?? 0),
      timeframe: (baseConfig as any).timeframe || serverOptimizerState.timeframe || '5m',
    };

    let backtestRes: any;
    if (isMlStrategy) {
      backtestRes = runStrategy4MlBacktest(candles, stratConfig, atrResult.atrValues);
    } else if (strategyId === 'strategy_3_ab_midpoint') {
      backtestRes = runStrategy3Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, params.atrMultiplier, params.minCandles);
    } else if (strategyId === 'strategy_2_next_pivot') {
      backtestRes = runStrategy2Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, params.atrMultiplier, params.minCandles);
    } else {
      backtestRes = runStrategy1Backtest(candles, zzResult.points, legs, stratConfig, atrResult.atrValues, params.atrMultiplier, params.minCandles);
    }

    const closed = (backtestRes.trades || [])
      .filter((t: any) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'BREAKEVEN')
      .map((t: any, tIdx: number) => ({
        ...t,
        id: `${item.pair.symbol}-${t.id || tIdx}`,
        symbol: item.pair.symbol,
      }));
    allTrades.push(...closed);
  }

  return processFilteredTrades(allTrades, baseConfig, constraints);
}

async function runServerOptimizerLoop(
  datasetId: string,
  strategyId: string,
  baseConfig: any,
  constraints: any,
  initialRanges: any,
  locks: any,
  autoAdaptiveEnabled: boolean,
  sessionDurationMinutes: number = 5,
  processingDepth: string = 'full'
) {
  serverOptimizerState.isOptimizing = true;
  serverOptimizerState.shouldStop = false;
  serverOptimizerState.datasetId = datasetId;
  serverOptimizerState.strategyId = strategyId;
  serverDatasetCandleCache.clear();

  const maxSymbolsLimit = processingDepth === 'fast' ? 120 : Infinity;

  // 1. Ensure complete disk chunks exist once (~2-3s per trial streaming with <200MB RAM)
  serverOptimizerState.statusText = 'در حال آماده‌سازی کامل داده‌های کندل از PostgreSQL...';
  await ensureDatasetChunksCachedOnDisk(
    datasetId,
    (statusMsg) => {
      serverOptimizerState.statusText = statusMsg;
    },
    Infinity,
    () => serverOptimizerState.shouldStop
  );

  if (serverOptimizerState.shouldStop) {
    serverOptimizerState.isOptimizing = false;
    return;
  }

  // 2. Inject Row #1 using current manual/UI candidate — reuse results_json ONLY if FULL depth AND 100% config+engine parity!
  try {
    const manualCandidate = {
      atrPeriod: Number(locks?.optAtrPeriod ?? 45),
      minCandles: Number(locks?.optMinCandles ?? 3),
      minCandlesForLongLeg: Number(locks?.optMinCandlesLong ?? 14),
      minCandlesForBlueLeg: Number(locks?.optMinCandlesBlue ?? 3),
      atrMultiplier: Number(locks?.optAtrMultiplier ?? 3.0),
      longLegAtrMultiplier: Number(locks?.optLongLegAtrMult ?? 9.5),
      blueLegAtrMultiplier: Number(locks?.optBlueLegAtrMult ?? 3.0),
      maxBlueLegPercent: Number(locks?.optMaxBlueLegPercent ?? 55),
      maxBreakoutAtrMultiplier: Number(locks?.optMaxBreakoutAtr ?? 3.5),
      maxCandlesToEnter: Number(locks?.optMaxCandlesToEnter ?? baseConfig.maxCandlesToEnter ?? 100),
      maxRiskReward: Number(locks?.optMaxRiskReward ?? 2.5),
      timeStopCandles: Number(locks?.optTimeStopCandles ?? 80),
      maxPositionToRiskRatio: Number(locks?.optMaxPositionToRiskRatio ?? 300),
      minAtrPercent: locks?.optMinAtrPercent !== undefined && locks?.optMinAtrPercent !== null && !isNaN(Number(locks.optMinAtrPercent))
        ? Math.max(0, Number(locks.optMinAtrPercent))
        : (baseConfig.minAtrPercent ?? 0.25),
      s2RsiThreshold: locks?.optS2RsiThreshold !== undefined && locks?.optS2RsiThreshold !== null && !isNaN(Number(locks.optS2RsiThreshold))
        ? Number(locks.optS2RsiThreshold)
        : (baseConfig.s2RsiThreshold ?? 38),
      minEntryPivotAtr: locks?.optMinEntryPivotAtr !== undefined && locks?.optMinEntryPivotAtr !== null && !isNaN(Number(locks.optMinEntryPivotAtr))
        ? Math.max(0, Number(locks.optMinEntryPivotAtr))
        : (baseConfig.minEntryPivotAtr ?? 0),
    };

    let manualEval: any = null;
    if (processingDepth !== 'fast') {
      try {
        let metaRow: any = null;
        const metaDbInit = await ensureDatabaseInitialized();
        if (metaDbInit.success) {
          const dsMeta = await pool.query(`SELECT strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE id = $1 LIMIT 1;`, [datasetId]);
          if (dsMeta.rows.length > 0) metaRow = dsMeta.rows[0];
        }
        if (!metaRow) {
          const localDs = listLocalDatasets().find((d) => d.id === datasetId);
          if (localDs) metaRow = localDs;
        }
        if (metaRow && metaRow.results_json) {
          let storedCfg: any = null;
          try { storedCfg = JSON.parse(metaRow.strategy_config_json); } catch {}
          if (isExactStoredConfigMatch(storedCfg, metaRow.strategy_id, strategyId, baseConfig, manualCandidate)) {
            const parsedRes = JSON.parse(metaRow.results_json);
            if (parsedRes.allTrades && parsedRes.allTrades.length > 0) {
              manualEval = processFilteredTrades(parsedRes.allTrades, baseConfig, constraints);
            }
          }
        }
      } catch (metaErr: any) {
        console.warn('[Optimizer manual cached lookup skipped]:', metaErr?.message || metaErr);
      }
    }

    if (!manualEval) {
      manualEval = await streamEvaluateDatasetFromPostgres(
        datasetId,
        manualCandidate,
        strategyId,
        baseConfig,
        constraints,
        baseConfig.symbols,
        true,
        maxSymbolsLimit
      );
    }

    if (manualEval && !serverOptimizerState.shouldStop) {
      const qualityScore = calculateQualityScore({
        netProfit: manualEval.netProfit,
        profitFactor: manualEval.profitFactor,
        winRate: manualEval.winRate,
        maxDrawdown: manualEval.maxDrawdown,
        totalTrades: manualEval.totalTrades,
        targetMaxDrawdown: constraints.targetMaxDrawdown,
        targetMinWinRate: constraints.targetMinWinRate,
        targetMinTrades: constraints.targetMinTrades,
      });
      const { effectiveTrades, ...cleanManualEval }: any = manualEval;
      const initialTrial: ServerOptimizerTrial = {
        id: 1,
        hash: generateConfigHash(manualCandidate),
        timestamp: new Date().toLocaleTimeString('fa-IR'),
        qualityScore,
        ...manualCandidate,
        ...cleanManualEval,
        equityPoints: (cleanManualEval.equityPoints || []).slice(0, 50),
      };
      serverOptimizerState.top10Trials = [initialTrial];
      serverOptimizerState.totalEvaluatedCount = 1;
    }
  } catch (err: any) {
    console.warn('[Initial trial injection error]:', err.message);
  }

  if (serverOptimizerState.shouldStop) {
    serverOptimizerState.isOptimizing = false;
    return;
  }

  const visitedHashes = new Set<string>();
  for (const t of serverOptimizerState.top10Trials) {
    visitedHashes.add(t.hash);
  }

  let localRanges = { ...(serverOptimizerState.adaptiveRanges || initialRanges) };
  let localTop10 = [...serverOptimizerState.top10Trials];

  const durationMin = Number(sessionDurationMinutes) > 0 ? Number(sessionDurationMinutes) : 5;
  const maxSessionDurationMs = durationMin * 60 * 1000;
  const startTime = Date.now();
  serverOptimizerState.sessionSecondsLeft = Math.round(maxSessionDurationMs / 1000);
  serverOptimizerState.statusText = `بهینه‌سازی هوشمند (${processingDepth === 'fast' ? '۱۲۰ نماد' : 'تمام نمادها'}) در حال اجرا است...`;

  while (!serverOptimizerState.shouldStop && (Date.now() - startTime) < maxSessionDurationMs) {
    serverOptimizerState.sessionSecondsLeft = Math.max(0, Math.round((maxSessionDurationMs - (Date.now() - startTime)) / 1000));

    const candidate = getNextCandidateFromAdaptiveRanges(localRanges, visitedHashes, serverOptimizerState.totalEvaluatedCount, locks);
    if (!candidate) {
      serverOptimizerState.statusText = 'تمامی ترکیب‌های موجود در رنج بهینه فعلی آزمایش شدند.';
      break;
    }

    const hash = generateConfigHash(candidate);
    visitedHashes.add(hash);

    serverOptimizerState.statusText = `در حال آزمایش ترکیب #${serverOptimizerState.totalEvaluatedCount + 1}: ATR=${candidate.atrPeriod}, Mult=${candidate.atrMultiplier}, RR=${candidate.maxRiskReward}...`;

    const evalRes = await streamEvaluateDatasetFromPostgres(
      datasetId,
      candidate,
      strategyId,
      baseConfig,
      constraints,
      baseConfig.symbols,
      true,
      maxSymbolsLimit
    );

    if (serverOptimizerState.shouldStop) break;
    serverOptimizerState.totalEvaluatedCount++;

    if (evalRes) {
      const qualityScore = calculateQualityScore({
        netProfit: evalRes.netProfit,
        profitFactor: evalRes.profitFactor,
        winRate: evalRes.winRate,
        maxDrawdown: evalRes.maxDrawdown,
        totalTrades: evalRes.totalTrades,
        targetMaxDrawdown: constraints.targetMaxDrawdown,
        targetMinWinRate: constraints.targetMinWinRate,
        targetMinTrades: constraints.targetMinTrades,
      });

      const { effectiveTrades, ...cleanEvalRes }: any = evalRes;
      const trial: ServerOptimizerTrial = {
        id: serverOptimizerState.totalEvaluatedCount,
        hash,
        timestamp: new Date().toLocaleTimeString('fa-IR'),
        qualityScore,
        ...candidate,
        ...cleanEvalRes,
        equityPoints: (cleanEvalRes.equityPoints || []).slice(0, 50),
      };

      // Deduplicate by hash and update top 10 using active table sort column & direction (preserving isValid rows first)
      const filtered = localTop10.filter((t) => t.hash !== trial.hash);
      const merged = [...filtered, trial];
      localTop10 = sortOptimizerTop10Trials(
        merged,
        serverOptimizerState.sortColumn,
        serverOptimizerState.sortDirection
      ).slice(0, 10);
      serverOptimizerState.top10Trials = localTop10;

      // Refine adaptive ranges
      if (autoAdaptiveEnabled) {
        localRanges = refineAdaptiveRangesSmart(localRanges, localTop10, serverOptimizerState.totalEvaluatedCount, true, locks);
        serverOptimizerState.adaptiveRanges = localRanges;
      }
    }

    serverOptimizerState.lastUpdatedAt = new Date().toISOString();
    // Pacing: smooth streaming so trials update one by one in the UI table instead of dumping all at once
    await sleep(35);
  }

  serverOptimizerState.isOptimizing = false;
  serverOptimizerState.sessionSecondsLeft = 0;
  serverOptimizerState.statusText = `بهینه‌سازی پایان یافت. مجموع ترکیب‌های ارزیابی‌شده: ${serverOptimizerState.totalEvaluatedCount}`;
  console.log(`[Server Optimizer] Cycle ended. Total evaluations: ${serverOptimizerState.totalEvaluatedCount}`);
}

// 6.5.6.1 Start Server-Side Autonomous Optimization directly connected to PostgreSQL
app.post('/api/optimizer/start', async (req, res) => {
  try {
    const {
      exchange = 'xt',
      timeframe = '5m',
      startTime,
      endTime,
      symbols,
      strategyId = 'strategy_1_e_breakout',
      strategyConfig = {},
      constraints = {},
      ranges,
      locks,
      autoAdaptiveEnabled = true,
      sessionDurationMinutes = 5,
      processingDepth = 'full',
      sortColumn,
      sortDirection,
    } = req.body || {};

    const explicitDatasetId = req.body?.datasetId;
    let datasetId = explicitDatasetId || getRangeDatasetId(exchange, timeframe, startTime, endTime);

    // Stop previous optimization if already running
    if (serverOptimizerState.isOptimizing) {
      serverOptimizerState.shouldStop = true;
      serverOptimizerState.isOptimizing = false;
      await sleep(50);
    }

    // 1. Quick metadata validation across PostgreSQL and local disk cache
    let targetDatasetId = datasetId;
    const initRes = await ensureDatabaseInitialized();
    let foundDs = false;
    let dsMetaRow: any = null;

    if (initRes.success) {
      try {
        const dsRes = await pool.query(
          `SELECT id, total_candles, symbol_count, strategy_id, strategy_config_json FROM candle_datasets WHERE id = $1 LIMIT 1;`,
          [datasetId]
        );
        if (dsRes.rows.length > 0 && Number(dsRes.rows[0].total_candles || 0) > 0) {
          foundDs = true;
          dsMetaRow = dsRes.rows[0];
        } else {
          if (serverBacktestState.datasetId && serverBacktestState.datasetId !== datasetId) {
            const backtestDs = await pool.query(
              `SELECT id, total_candles, symbol_count, strategy_id, strategy_config_json FROM candle_datasets WHERE id = $1 LIMIT 1;`,
              [serverBacktestState.datasetId]
            );
            if (backtestDs.rows.length > 0 && Number(backtestDs.rows[0].total_candles) > 0) {
              targetDatasetId = serverBacktestState.datasetId;
              foundDs = true;
              dsMetaRow = backtestDs.rows[0];
            }
          }
          if (!foundDs) {
            const matchDs = await pool.query(
              `SELECT id, total_candles, symbol_count, strategy_id, strategy_config_json FROM candle_datasets WHERE exchange = $1 AND timeframe = $2 AND total_candles > 0 ORDER BY updated_at DESC LIMIT 1;`,
              [exchange, timeframe]
            );
            if (matchDs.rows.length > 0) {
              targetDatasetId = matchDs.rows[0].id;
              foundDs = true;
              dsMetaRow = matchDs.rows[0];
            } else {
              const fallbackDs = await pool.query(
                `SELECT id, total_candles, symbol_count, strategy_id, strategy_config_json FROM candle_datasets WHERE total_candles > 0 ORDER BY updated_at DESC LIMIT 1;`
              );
              if (fallbackDs.rows.length > 0) {
                targetDatasetId = fallbackDs.rows[0].id;
                foundDs = true;
                dsMetaRow = fallbackDs.rows[0];
              }
            }
          }
        }
      } catch {}
    }

    if (!foundDs) {
      const localList = listLocalDatasets();
      const matchedLocal =
        localList.find((d) => d.id === datasetId) ||
        (serverBacktestState.datasetId ? localList.find((d) => d.id === serverBacktestState.datasetId) : undefined) ||
        localList.find((d) => String(d.exchange || '').toLowerCase() === String(exchange || '').toLowerCase() && d.timeframe === timeframe) ||
        localList[0];
      if (matchedLocal) {
        targetDatasetId = matchedLocal.id;
        dsMetaRow = matchedLocal;
        foundDs = true;
      }
    }

    if (!foundDs) {
      return res.status(400).json({
        success: false,
        error: '⚠️ داده کندلی در پایگاه داده یا کش سرور یافت نشد. لطفاً ابتدا در تب اسکن دستی دکمه شروع اسکن را بزنید.',
      });
    }

    const cfg = strategyConfig || {};
    let effectiveStrategyId = strategyId;
    if (dsMetaRow) {
      try {
        if (!req.body?.strategyId && dsMetaRow.strategy_id) {
          effectiveStrategyId = dsMetaRow.strategy_id;
        }
        if (dsMetaRow.strategy_config_json) {
          const parsed = JSON.parse(dsMetaRow.strategy_config_json);
          if (!cfg.riskMode && parsed.riskMode) cfg.riskMode = parsed.riskMode;
          if (!cfg.riskAmountFixed && parsed.riskAmountFixed) cfg.riskAmountFixed = parsed.riskAmountFixed;
          if (!cfg.maxCandlesToEnter && parsed.maxCandlesToEnter) cfg.maxCandlesToEnter = parsed.maxCandlesToEnter;
        }
      } catch {}
    }

    const capital = Number(cfg.capital) || 10000;
    const riskMode = cfg.riskMode || 'percent';
    const riskAmountFixed = Number(cfg.riskAmountFixed) > 0 ? Number(cfg.riskAmountFixed) : (riskMode === 'fixed' ? 100 : 10);
    const riskPercent = Number(cfg.riskPercent) || 1.0;
    const entryCommission = cfg.entryCommissionPercent !== undefined && cfg.entryCommissionPercent !== null ? Number(cfg.entryCommissionPercent) : 0.06;
    const exitCommission = cfg.exitCommissionPercent !== undefined && cfg.exitCommissionPercent !== null ? Number(cfg.exitCommissionPercent) : 0.06;
    const commissionPercent = parseFloat((entryCommission + exitCommission).toFixed(4));
    const optExchange: 'xt' | 'binance' = (cfg.exchange || req.body?.exchange) === 'binance' ? 'binance' : 'xt';
    const slSlippagePercent = cfg.slSlippagePercent !== undefined && cfg.slSlippagePercent !== null
      ? Number(cfg.slSlippagePercent)
      : (optExchange === 'xt' ? 0.04 : 0);
    const maxCandlesToEnter = Number(cfg.maxCandlesToEnter) || 100;
    const noConcurrentPositions = Boolean(cfg.noConcurrentPositions !== false);
    const timeStopEnabled = cfg.timeStopEnabled !== false && cfg.optTimeStopEnabled !== false;

    const rawOptMinAtr = cfg.optMinAtrPercent ?? cfg.minAtrPercent;
    const baseMinAtrPercent = rawOptMinAtr !== undefined && rawOptMinAtr !== null && !isNaN(Number(rawOptMinAtr))
      ? Math.max(0, Number(rawOptMinAtr))
      : 0.25;
    const rawOptRsi = cfg.optS2RsiThreshold ?? cfg.s2RsiThreshold;
    const baseS2RsiThreshold = rawOptRsi !== undefined && rawOptRsi !== null && !isNaN(Number(rawOptRsi))
      ? Number(rawOptRsi)
      : 38;
    const rawOptMinPivotAtr = cfg.optMinEntryPivotAtr ?? cfg.minEntryPivotAtr;
    const baseMinEntryPivotAtr = rawOptMinPivotAtr !== undefined && rawOptMinPivotAtr !== null && !isNaN(Number(rawOptMinPivotAtr))
      ? Math.max(0, Number(rawOptMinPivotAtr))
      : 0;

    const baseConfig = {
      capital,
      riskMode,
      riskAmountFixed,
      riskPercent,
      entryCommissionPercent: entryCommission,
      exitCommissionPercent: exitCommission,
      commissionPercent,
      slSlippagePercent,
      exchange: optExchange,
      maxCandlesToEnter,
      noConcurrentPositions,
      timeStopEnabled,
      minAtrPercent: baseMinAtrPercent,
      s2RsiThreshold: baseS2RsiThreshold,
      minEntryPivotAtr: baseMinEntryPivotAtr,
      symbols: Array.isArray(symbols) ? symbols : [],
      startTime: startTime ? Number(startTime) : null,
      endTime: endTime ? Number(endTime) : null,
    };

    const targetConstraints = {
      targetMaxDrawdown: Number(constraints.targetMaxDrawdown) || 20.0,
      targetMinWinRate: Number(constraints.targetMinWinRate) || 40.0,
      targetMinTrades: Number(constraints.targetMinTrades) || 100,
    };

    const rawLockMinAtr = locks?.optMinAtrPercent ?? cfg?.optMinAtrPercent ?? cfg?.minAtrPercent;
    const rawLockRsi = locks?.optS2RsiThreshold ?? cfg?.optS2RsiThreshold ?? cfg?.s2RsiThreshold;
    const rawLockMinPivotAtr = locks?.optMinEntryPivotAtr ?? cfg?.optMinEntryPivotAtr ?? cfg?.minEntryPivotAtr;
    const effectiveLocks = {
      lockAtrPeriod: Boolean(locks?.lockAtrPeriod),
      lockMinCandles: Boolean(locks?.lockMinCandles),
      lockMinCandlesLong: Boolean(locks?.lockMinCandlesLong),
      lockMinCandlesBlue: Boolean(locks?.lockMinCandlesBlue),
      lockAtrMultiplier: Boolean(locks?.lockAtrMultiplier),
      lockLongLegAtrMult: Boolean(locks?.lockLongLegAtrMult),
      lockBlueLegAtrMult: Boolean(locks?.lockBlueLegAtrMult),
      lockMaxBlueLegPercent: Boolean(locks?.lockMaxBlueLegPercent),
      lockMaxBreakoutAtr: Boolean(locks?.lockMaxBreakoutAtr),
      lockMaxCandlesToEnter: Boolean(locks?.lockMaxCandlesToEnter),
      lockMaxRiskReward: Boolean(locks?.lockMaxRiskReward),
      lockTimeStopCandles: Boolean(locks?.lockTimeStopCandles),
      lockMaxPositionToRiskRatio: Boolean(locks?.lockMaxPositionToRiskRatio),
      lockMinAtrPercent: Boolean(locks?.lockMinAtrPercent),
      lockS2RsiThreshold: Boolean(locks?.lockS2RsiThreshold),
      lockMinEntryPivotAtr: Boolean(locks?.lockMinEntryPivotAtr),
      optAtrPeriod: Number(locks?.optAtrPeriod ?? cfg?.atrPeriod ?? cfg?.optAtrPeriod ?? 45),
      optMinCandles: Number(locks?.optMinCandles ?? cfg?.minCandles ?? cfg?.optMinCandles ?? 3),
      optMinCandlesLong: Number(locks?.optMinCandlesLong ?? cfg?.minCandlesForLongLeg ?? cfg?.optMinCandlesLong ?? 14),
      optMinCandlesBlue: Number(locks?.optMinCandlesBlue ?? cfg?.minCandlesForBlueLeg ?? cfg?.optMinCandlesBlue ?? 3),
      optAtrMultiplier: Number(locks?.optAtrMultiplier ?? cfg?.atrMultiplier ?? cfg?.optAtrMultiplier ?? 3.0),
      optLongLegAtrMult: Number(locks?.optLongLegAtrMult ?? cfg?.longLegAtrMultiplier ?? cfg?.optLongLegAtrMult ?? 9.5),
      optBlueLegAtrMult: Number(locks?.optBlueLegAtrMult ?? cfg?.blueLegAtrMultiplier ?? cfg?.optBlueLegAtrMult ?? 3.0),
      optMaxBlueLegPercent: Number(locks?.optMaxBlueLegPercent ?? cfg?.maxBlueLegPercent ?? cfg?.optMaxBlueLegPercent ?? 55),
      optMaxBreakoutAtr: Number(locks?.optMaxBreakoutAtr ?? cfg?.maxBreakoutAtrMultiplier ?? cfg?.optMaxBreakoutAtr ?? 3.5),
      optMaxCandlesToEnter: Number(locks?.optMaxCandlesToEnter ?? cfg?.maxCandlesToEnter ?? cfg?.optMaxCandlesToEnter ?? 100),
      optMaxRiskReward: Number(locks?.optMaxRiskReward ?? cfg?.maxRiskReward ?? cfg?.optMaxRiskReward ?? 2.5),
      optTimeStopCandles: Number(locks?.optTimeStopCandles ?? cfg?.timeStopCandles ?? cfg?.optTimeStopCandles ?? 80),
      optMaxPositionToRiskRatio: Number(locks?.optMaxPositionToRiskRatio ?? cfg?.maxPositionToRiskRatio ?? cfg?.optMaxPositionToRiskRatio ?? 300),
      optMinAtrPercent: rawLockMinAtr !== undefined && rawLockMinAtr !== null && !isNaN(Number(rawLockMinAtr)) ? Math.max(0, Number(rawLockMinAtr)) : 0.25,
      optS2RsiThreshold: rawLockRsi !== undefined && rawLockRsi !== null && !isNaN(Number(rawLockRsi)) ? Number(rawLockRsi) : 38,
      optMinEntryPivotAtr: rawLockMinPivotAtr !== undefined && rawLockMinPivotAtr !== null && !isNaN(Number(rawLockMinPivotAtr)) ? Math.max(0, Number(rawLockMinPivotAtr)) : 0,
    };

    const defaultTfRanges = getDefaultRangesForTimeframe(timeframe);
    const incomingRanges = ranges || serverOptimizerState.adaptiveRanges || {};
    const initialRanges: any = { ...defaultTfRanges };
    for (const [rk, rv] of Object.entries(incomingRanges)) {
      if (rv && typeof rv === 'object') {
        initialRanges[rk] = { ...(defaultTfRanges[rk] || {}), ...rv };
      }
    }

    // Initialize and enforce immutable user boundaries on all parameters
    const paramKeys = [
      'atrPeriod',
      'minCandles',
      'minCandlesForLongLeg',
      'minCandlesForBlueLeg',
      'atrMultiplier',
      'longLegAtrMultiplier',
      'blueLegAtrMultiplier',
      'maxBlueLegPercent',
      'maxBreakoutAtrMultiplier',
      'maxCandlesToEnter',
      'maxRiskReward',
      'timeStopCandles',
      'maxPositionToRiskRatio',
      'minAtrPercent',
      's2RsiThreshold',
      'minEntryPivotAtr',
    ];
    for (const key of paramKeys) {
      if (initialRanges[key]) {
        const r = initialRanges[key];
        const lowerBound = Number(r.userMin ?? r.boundMin ?? r.min);
        const upperBound = Number(r.userMax ?? r.boundMax ?? r.max);
        const hardMin = Math.min(lowerBound, upperBound);
        const hardMax = Math.max(lowerBound, upperBound);
        r.boundMin = hardMin;
        r.userMin = hardMin;
        r.boundMax = hardMax;
        r.userMax = hardMax;
        const rMinNum = Number(r.min);
        const rMaxNum = Number(r.max);
        r.min = Math.max(hardMin, Math.min(hardMax, isNaN(rMinNum) ? hardMin : rMinNum));
        r.max = Math.min(hardMax, Math.max(hardMin, isNaN(rMaxNum) ? hardMax : rMaxNum));
        if (r.bestVal !== undefined) {
          r.bestVal = Math.max(hardMin, Math.min(hardMax, Number(r.bestVal)));
        }
      }
    }
    
    // Pin locked parameters strictly inside initialRanges
    const lockKeyMap: Record<string, { lockProp: keyof typeof effectiveLocks; valProp: keyof typeof effectiveLocks }> = {
      atrPeriod: { lockProp: 'lockAtrPeriod', valProp: 'optAtrPeriod' },
      minCandles: { lockProp: 'lockMinCandles', valProp: 'optMinCandles' },
      minCandlesForLongLeg: { lockProp: 'lockMinCandlesLong', valProp: 'optMinCandlesLong' },
      minCandlesForBlueLeg: { lockProp: 'lockMinCandlesBlue', valProp: 'optMinCandlesBlue' },
      atrMultiplier: { lockProp: 'lockAtrMultiplier', valProp: 'optAtrMultiplier' },
      longLegAtrMultiplier: { lockProp: 'lockLongLegAtrMult', valProp: 'optLongLegAtrMult' },
      blueLegAtrMultiplier: { lockProp: 'lockBlueLegAtrMult', valProp: 'optBlueLegAtrMult' },
      maxBlueLegPercent: { lockProp: 'lockMaxBlueLegPercent', valProp: 'optMaxBlueLegPercent' },
      maxBreakoutAtrMultiplier: { lockProp: 'lockMaxBreakoutAtr', valProp: 'optMaxBreakoutAtr' },
      maxCandlesToEnter: { lockProp: 'lockMaxCandlesToEnter', valProp: 'optMaxCandlesToEnter' },
      maxRiskReward: { lockProp: 'lockMaxRiskReward', valProp: 'optMaxRiskReward' },
      timeStopCandles: { lockProp: 'lockTimeStopCandles', valProp: 'optTimeStopCandles' },
      maxPositionToRiskRatio: { lockProp: 'lockMaxPositionToRiskRatio', valProp: 'optMaxPositionToRiskRatio' },
      minAtrPercent: { lockProp: 'lockMinAtrPercent', valProp: 'optMinAtrPercent' },
      s2RsiThreshold: { lockProp: 'lockS2RsiThreshold', valProp: 'optS2RsiThreshold' },
      minEntryPivotAtr: { lockProp: 'lockMinEntryPivotAtr', valProp: 'optMinEntryPivotAtr' },
    };

    for (const [k, m] of Object.entries(lockKeyMap)) {
      if (effectiveLocks[m.lockProp] && initialRanges[k]) {
        const val = Number(effectiveLocks[m.valProp]);
        if (!isNaN(val)) {
          initialRanges[k].bestVal = val;
          initialRanges[k].min = val;
          initialRanges[k].max = val;
          initialRanges[k].boundMin = val;
          initialRanges[k].boundMax = val;
          initialRanges[k].userMin = val;
          initialRanges[k].userMax = val;
          initialRanges[k].convergence = 100;
          initialRanges[k].isManualOverride = true;
        }
      }
    }

    serverOptimizerState.adaptiveRanges = initialRanges;
    serverOptimizerState.autoAdaptiveEnabled = autoAdaptiveEnabled !== false;
    serverOptimizerState.exchange = exchange;
    serverOptimizerState.timeframe = timeframe;
    serverOptimizerState.strategyId = effectiveStrategyId;
    serverOptimizerState.lastStartedAt = Date.now();
    serverOptimizerState.isOptimizing = true;
    serverOptimizerState.shouldStop = false;
    serverOptimizerState.datasetId = targetDatasetId;
    serverOptimizerState.totalEvaluatedCount = 0;
    const sessionSec = Math.round((Number(sessionDurationMinutes) || 5) * 60);
    serverOptimizerState.sessionSecondsLeft = sessionSec;
    if (sortColumn !== undefined) {
      serverOptimizerState.sortColumn = normalizeOptimizerSortColumn(sortColumn);
    }
    if (sortDirection !== undefined) {
      serverOptimizerState.sortDirection = normalizeOptimizerSortDirection(sortDirection);
    }
    serverOptimizerState.top10Trials = [];
    serverOptimizerState.errorMsg = null;
    serverOptimizerState.statusText = 'در حال بارگذاری سریع داده‌های کندل از دیتابیس PostgreSQL...';

    // 2. Respond IMMEDIATELY to HTTP client (5ms response time!) to eliminate any fetch timeout
    res.json({
      success: true,
      message: 'فرآیند بهینه‌سازی در سرور فعال شد و در حال آماده‌سازی داده‌ها است...',
      datasetId: targetDatasetId,
    });

    // 3. Run optimizer loop asynchronously in background (pure streaming with SSD chunk cache)
    (async () => {
      try {
        await runServerOptimizerLoop(
          targetDatasetId,
          effectiveStrategyId,
          baseConfig,
          targetConstraints,
          initialRanges,
          effectiveLocks,
          autoAdaptiveEnabled !== false,
          Number(sessionDurationMinutes) || 5,
          processingDepth || 'full'
        );
      } catch (loopErr: any) {
        console.error('[Server Optimizer Background Error]:', loopErr.message);
        serverOptimizerState.isOptimizing = false;
        serverOptimizerState.errorMsg = loopErr.message;
        serverOptimizerState.statusText = `خطا در بهینه‌ساز: ${loopErr.message}`;
      }
    })();
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5.6.2 Get Current Server Optimizer Live State & Top 10 Trials
app.get('/api/optimizer/status', (_req, res) => {
  res.json({
    success: true,
    state: serverOptimizerState,
  });
});

// 6.5.6.3 Stop Server Optimizer
app.post('/api/optimizer/stop', (_req, res) => {
  serverOptimizerState.shouldStop = true;
  serverOptimizerState.isOptimizing = false;
  serverOptimizerState.statusText = 'بهینه‌سازی در سرور متوقف شد.';
  res.json({ success: true, message: 'دستور توقف بهینه‌سازی سرور ثبت شد.' });
});

// 6.5.6.3.1 Update Server Optimizer Active Table Sort Criterion (Live Retention/Eviction Order)
app.post('/api/optimizer/sort', (req, res) => {
  const { sortColumn, sortDirection } = req.body || {};
  if (sortColumn !== undefined) {
    serverOptimizerState.sortColumn = normalizeOptimizerSortColumn(sortColumn);
  }
  if (sortDirection !== undefined) {
    serverOptimizerState.sortDirection = normalizeOptimizerSortDirection(sortDirection);
  }
  serverOptimizerState.top10Trials = sortOptimizerTop10Trials(
    serverOptimizerState.top10Trials,
    serverOptimizerState.sortColumn,
    serverOptimizerState.sortDirection
  ).slice(0, 10);
  res.json({
    success: true,
    sortColumn: serverOptimizerState.sortColumn,
    sortDirection: serverOptimizerState.sortDirection,
    top10Trials: serverOptimizerState.top10Trials,
  });
});

// 6.5.6.4 Reset Server Optimizer Trials & Ranges
app.post('/api/optimizer/reset', (req, res) => {
  serverOptimizerState.shouldStop = true;
  serverOptimizerState.isOptimizing = false;
  serverOptimizerState.top10Trials = [];
  serverOptimizerState.totalEvaluatedCount = 0;
  serverOptimizerState.sessionSecondsLeft = 900;
  serverOptimizerState.datasetId = null;
  serverOptimizerState.errorMsg = null;
  serverDatasetCandleCache.clear();
  const tf = (req.body?.timeframe || serverOptimizerState.timeframe || '5m').toString();
  serverOptimizerState.adaptiveRanges = getDefaultRangesForTimeframe(tf);
  serverOptimizerState.statusText = 'آزمایش‌ها و رنج‌های بهینه‌ساز در سرور بازنشانی شدند.';
  res.json({ success: true, message: 'بهینه‌ساز سرور با موفقیت ریست شد.' });
});

// 6.5.6.5 Directly Evaluate Current Manual Config on Server Dataset
app.post('/api/optimizer/evaluate-candidate', async (req, res) => {
  try {
    const {
      exchange = 'xt',
      timeframe = '5m',
      startTime,
      endTime,
      symbols,
      strategyId = 'strategy_1_e_breakout',
      candidate,
      strategyConfig = {},
      constraints = {},
      sortColumn,
      sortDirection,
    } = req.body || {};

    const explicitDatasetId = req.body?.datasetId;
    let datasetId = explicitDatasetId || getRangeDatasetId(exchange, timeframe, startTime, endTime);

    // 1. Resolve datasetId from PostgreSQL metadata OR local disk cache
    let resolvedDatasetId = datasetId;
    let dsExists = false;
    let resolvedMetaRow: any = null;
    const initRes = await ensureDatabaseInitialized();
    if (initRes.success) {
      try {
        const checkDs = await pool.query(`SELECT id, strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE id = $1 LIMIT 1;`, [datasetId]);
        if (checkDs.rows.length > 0) {
          dsExists = true;
          resolvedMetaRow = checkDs.rows[0];
        } else {
          if (serverBacktestState.datasetId) {
            const backtestDs = await pool.query(`SELECT id, strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE id = $1 LIMIT 1;`, [serverBacktestState.datasetId]);
            if (backtestDs.rows.length > 0) {
              resolvedDatasetId = serverBacktestState.datasetId;
              dsExists = true;
              resolvedMetaRow = backtestDs.rows[0];
            }
          }
          if (!dsExists) {
            const matchDs = await pool.query(
              `SELECT id, strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE exchange = $1 AND timeframe = $2 AND total_candles > 0 ORDER BY updated_at DESC LIMIT 1;`,
              [exchange, timeframe]
            );
            if (matchDs.rows.length > 0) {
              resolvedDatasetId = matchDs.rows[0].id;
              dsExists = true;
              resolvedMetaRow = matchDs.rows[0];
            }
          }
          if (!dsExists) {
            const latestDs = await pool.query(
              `SELECT id, strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE (status = 'COMPLETED' OR symbol_count > 0) AND total_candles > 0 ORDER BY updated_at DESC LIMIT 1;`
            );
            if (latestDs.rows.length > 0) {
              resolvedDatasetId = latestDs.rows[0].id;
              dsExists = true;
              resolvedMetaRow = latestDs.rows[0];
            }
          }
        }
      } catch {}
    }

    if (!dsExists) {
      const localList = listLocalDatasets();
      const matchedLocal =
        localList.find((d) => d.id === datasetId) ||
        (serverBacktestState.datasetId ? localList.find((d) => d.id === serverBacktestState.datasetId) : undefined) ||
        localList.find((d) => String(d.exchange || '').toLowerCase() === String(exchange || '').toLowerCase() && d.timeframe === timeframe) ||
        localList[0];
      if (matchedLocal) {
        resolvedDatasetId = matchedLocal.id;
        resolvedMetaRow = matchedLocal;
        dsExists = true;
      }
    }

    if (!dsExists) {
      return res.status(400).json({ success: false, error: 'داده کندلی در دیتابیس یا کش سرور یافت نشد.' });
    }

    datasetId = resolvedDatasetId;
    const cfg = strategyConfig || {};
    let effectiveStrategyId = strategyId;
    if (resolvedMetaRow) {
      try {
        if (!req.body?.strategyId && resolvedMetaRow.strategy_id) {
          effectiveStrategyId = resolvedMetaRow.strategy_id;
        }
        if (resolvedMetaRow.strategy_config_json) {
          const parsed = JSON.parse(resolvedMetaRow.strategy_config_json);
          if (!cfg.riskMode && parsed.riskMode) cfg.riskMode = parsed.riskMode;
          if (!cfg.riskAmountFixed && parsed.riskAmountFixed) cfg.riskAmountFixed = parsed.riskAmountFixed;
          if (!cfg.maxCandlesToEnter && parsed.maxCandlesToEnter) cfg.maxCandlesToEnter = parsed.maxCandlesToEnter;
        }
      } catch {}
    }

    const manualEntryFee = cfg.entryCommissionPercent !== undefined && cfg.entryCommissionPercent !== null ? Number(cfg.entryCommissionPercent) : 0.06;
    const manualExitFee = cfg.exitCommissionPercent !== undefined && cfg.exitCommissionPercent !== null ? Number(cfg.exitCommissionPercent) : 0.06;
    const manualExchange: 'xt' | 'binance' = (cfg.exchange || exchange) === 'binance' ? 'binance' : 'xt';
    const manualSlSlip = cfg.slSlippagePercent !== undefined && cfg.slSlippagePercent !== null
      ? Number(cfg.slSlippagePercent)
      : (manualExchange === 'xt' ? 0.04 : 0);
    const rawEvalMinAtr = candidate?.minAtrPercent ?? cfg.optMinAtrPercent ?? cfg.minAtrPercent;
    const rawEvalRsi = candidate?.s2RsiThreshold ?? cfg.optS2RsiThreshold ?? cfg.s2RsiThreshold;
    const rawEvalMinPivotAtr = candidate?.minEntryPivotAtr ?? cfg.optMinEntryPivotAtr ?? cfg.minEntryPivotAtr;
    const baseConfig = {
      capital: Number(cfg.capital) || 10000,
      riskMode: cfg.riskMode || 'percent',
      riskAmountFixed: Number(cfg.riskAmountFixed) > 0 ? Number(cfg.riskAmountFixed) : (cfg.riskMode === 'fixed' ? 100 : 10),
      riskPercent: Number(cfg.riskPercent) || 1.0,
      entryCommissionPercent: manualEntryFee,
      exitCommissionPercent: manualExitFee,
      commissionPercent: parseFloat((manualEntryFee + manualExitFee).toFixed(4)),
      slSlippagePercent: manualSlSlip,
      exchange: manualExchange,
      maxCandlesToEnter: Number(cfg.maxCandlesToEnter) || 100,
      noConcurrentPositions: Boolean(cfg.noConcurrentPositions !== false),
      timeStopEnabled: cfg.timeStopEnabled !== false && cfg.optTimeStopEnabled !== false,
      minAtrPercent: rawEvalMinAtr !== undefined && rawEvalMinAtr !== null && !isNaN(Number(rawEvalMinAtr)) ? Math.max(0, Number(rawEvalMinAtr)) : 0.25,
      s2RsiThreshold: rawEvalRsi !== undefined && rawEvalRsi !== null && !isNaN(Number(rawEvalRsi)) ? Number(rawEvalRsi) : 38,
      minEntryPivotAtr: rawEvalMinPivotAtr !== undefined && rawEvalMinPivotAtr !== null && !isNaN(Number(rawEvalMinPivotAtr)) ? Math.max(0, Number(rawEvalMinPivotAtr)) : 0,
      symbols: Array.isArray(symbols) ? symbols : [],
      startTime: startTime ? Number(startTime) : null,
      endTime: endTime ? Number(endTime) : null,
    };

    const targetConstraints = {
      targetMaxDrawdown: Number(constraints.targetMaxDrawdown) || 20.0,
      targetMinWinRate: Number(constraints.targetMinWinRate) || 40.0,
      targetMinTrades: Number(constraints.targetMinTrades) || 100,
    };

    // 2. Instant Exact Match ONLY when ALL strategy, financial, slippage, ratio, symbol, range, and engineVersion match!
    let evalRes: any = null;
    try {
      let row = resolvedMetaRow;
      if (!row && initRes.success) {
        const dsMeta = await pool.query(`SELECT strategy_id, strategy_config_json, results_json FROM candle_datasets WHERE id = $1 LIMIT 1;`, [datasetId]);
        if (dsMeta.rows.length > 0) row = dsMeta.rows[0];
      }
      if (row) {
        let storedCfg: any = null;
        if (row.strategy_config_json) {
          try { storedCfg = JSON.parse(row.strategy_config_json); } catch {}
        }

        if (storedCfg && row.results_json && isExactStoredConfigMatch(storedCfg, row.strategy_id, effectiveStrategyId, baseConfig, candidate)) {
          const parsedRes = JSON.parse(row.results_json);
          if (parsedRes.allTrades && parsedRes.allTrades.length > 0) {
            evalRes = processFilteredTrades(parsedRes.allTrades, baseConfig, targetConstraints);
            console.log(`[Optimizer] ⚡ Instant exact match with stored manual scan results! Trades=${evalRes.totalTrades}, NetProfit=${evalRes.netProfit}`);
          }
        }
      }
    } catch (e: any) {
      console.warn('[Optimizer exact match check]:', e.message);
    }

    if (!evalRes) {
      evalRes = await streamEvaluateDatasetFromPostgres(
        datasetId,
        candidate,
        effectiveStrategyId,
        baseConfig,
        targetConstraints,
        symbols,
        false
      );
    }

    if (!evalRes) {
      return res.status(500).json({ success: false, error: 'ارزیابی انجام نشد.' });
    }

    const qualityScore = calculateQualityScore({
      netProfit: evalRes.netProfit,
      profitFactor: evalRes.profitFactor,
      winRate: evalRes.winRate,
      maxDrawdown: evalRes.maxDrawdown,
      totalTrades: evalRes.totalTrades,
      targetMaxDrawdown: targetConstraints.targetMaxDrawdown,
      targetMinWinRate: targetConstraints.targetMinWinRate,
      targetMinTrades: targetConstraints.targetMinTrades,
    });

    const hash = generateConfigHash(candidate);
    const trial: ServerOptimizerTrial = {
      id: serverOptimizerState.totalEvaluatedCount + 1,
      hash,
      timestamp: new Date().toLocaleTimeString('fa-IR'),
      qualityScore,
      ...candidate,
      ...evalRes,
    };

    if (sortColumn !== undefined) {
      serverOptimizerState.sortColumn = normalizeOptimizerSortColumn(sortColumn);
    }
    if (sortDirection !== undefined) {
      serverOptimizerState.sortDirection = normalizeOptimizerSortDirection(sortDirection);
    }

    // Add to top 10 on server using active table sort column & direction (preserving isValid rows first)
    const filtered = serverOptimizerState.top10Trials.filter((t) => t.hash !== trial.hash);
    const merged = [...filtered, trial];
    serverOptimizerState.top10Trials = sortOptimizerTop10Trials(
      merged,
      serverOptimizerState.sortColumn,
      serverOptimizerState.sortDirection
    ).slice(0, 10);
    serverOptimizerState.totalEvaluatedCount++;

    res.json({ success: true, trial, top10Trials: serverOptimizerState.top10Trials });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================================
// 6.6 POSTGRESQL TEST CONFIGURATIONS (test_configs table)
// =========================================================================
app.get('/api/test-configs', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.json({ success: true, configs: [], dbConnected: false });
    }
    const userId = (req.query.userId || 'amir').toString();
    const result = await pool.query(
      `SELECT * FROM test_configs WHERE user_id = $1 OR user_id = 'amir' ORDER BY updated_at DESC;`,
      [userId]
    );
    const configs = result.rows.map((row) => {
      let extra = {};
      try {
        extra = JSON.parse(row.config_data_json);
      } catch {}
      return {
        id: row.id,
        name: row.name,
        userId: row.user_id,
        timeframe: row.timeframe,
        capital: row.capital,
        riskPercent: parseFloat(row.risk_percent || '2'),
        selectedStrategyId: row.selected_strategy_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...extra,
      };
    });
    res.json({ success: true, configs });
  } catch (err: any) {
    console.warn('[test-configs] GET fallback:', err?.message || err);
    res.json({ success: true, configs: [], dbConnected: false });
  }
});

app.post('/api/test-configs', async (req, res) => {
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.status(503).json({ success: false, error: `دیتابیس PostgreSQL در دسترس نیست: ${initRes.error}` });
    }
    const cfg = req.body || {};
    const id = cfg.id || `config_${Date.now()}`;
    const name = cfg.name || 'کانفیگ بدون نام';
    const userId = cfg.userId || 'amir';
    const timeframe = cfg.timeframe || '5m';
    const capital = Number(cfg.capital) || 1000;
    const riskPercent = String(cfg.riskPercent || '2');
    const selectedStrategyId = cfg.selectedStrategyId || 'strategy_1_e_breakout';

    await pool.query(
      `INSERT INTO test_configs (id, name, user_id, timeframe, capital, risk_percent, selected_strategy_id, config_data_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = $2,
         timeframe = $4,
         capital = $5,
         risk_percent = $6,
         selected_strategy_id = $7,
         config_data_json = $8,
         updated_at = NOW();`,
      [id, name, userId, timeframe, capital, riskPercent, selectedStrategyId, JSON.stringify(cfg)]
    );
    res.json({ success: true, id, message: 'Config saved to PostgreSQL successfully' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/test-configs/:id', async (req, res) => {
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.status(503).json({ success: false, error: `دیتابیس PostgreSQL در دسترس نیست: ${initRes.error}` });
    }
    const id = req.params.id;
    await pool.query(`DELETE FROM test_configs WHERE id = $1;`, [id]);
    res.json({ success: true, message: 'Config deleted from PostgreSQL successfully' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================================
// 6.7 POSTGRESQL ALLOWED PAIRS LISTS (allowed_pairs table)
// =========================================================================
app.get('/api/allowed-pairs', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.json({ success: true, lists: [], dbConnected: false });
    }
    const userId = (req.query.userId || 'amir').toString();
    const exchange = (req.query.exchange || 'xt').toString();
    const result = await pool.query(
      `SELECT * FROM allowed_pairs WHERE (user_id = $1 OR user_id = 'amir') AND exchange = $2 ORDER BY updated_at DESC;`,
      [userId, exchange]
    );
    const lists = result.rows.map((row) => {
      let syms: string[] = [];
      try {
        syms = JSON.parse(row.symbols_list || '[]');
      } catch {
        syms = [];
      }
      return {
        id: row.id,
        userId: row.user_id,
        exchange: row.exchange,
        listName: row.name,
        name: row.name,
        symbols: syms,
        count: syms.length,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
    res.json({ success: true, lists });
  } catch (err: any) {
    console.warn('[allowed-pairs] GET fallback:', err?.message || err);
    res.json({ success: true, lists: [], dbConnected: false });
  }
});

app.post('/api/allowed-pairs', async (req, res) => {
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.status(503).json({ success: false, error: `دیتابیس PostgreSQL در دسترس نیست: ${initRes.error}` });
    }
    const { id, userId = 'amir', exchange = 'xt', listName, name, symbols = [] } = req.body || {};
    const effectiveName = listName || name || 'پیش‌فرض';
    const safeId = id || `${userId}_${exchange}_${Date.now()}`;
    await pool.query(
      `INSERT INTO allowed_pairs (id, user_id, exchange, name, symbols_list, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = $4,
         symbols_list = $5,
         updated_at = NOW();`,
      [safeId, userId, exchange, effectiveName, JSON.stringify(symbols)]
    );
    res.json({ success: true, id: safeId, message: 'Allowed pairs saved to PostgreSQL successfully' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/allowed-pairs/:id', async (req, res) => {
  try {
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) {
      return res.status(503).json({ success: false, error: `دیتابیس PostgreSQL در دسترس نیست: ${initRes.error}` });
    }
    const id = req.params.id;
    await pool.query(`DELETE FROM allowed_pairs WHERE id = $1;`, [id]);
    res.json({ success: true, message: 'Allowed pairs deleted from PostgreSQL successfully' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================================
// 7. CONTINUOUS BACKGROUND LIVE SCANNER SCHEDULER & CONTROL ENDPOINTS
// =========================================================================

interface ServerScannerLog {
  id: string;
  time: string;
  type: 'info' | 'success' | 'warning' | 'error' | 'trade';
  message: string;
  symbol?: string;
  timeframe?: string;
}

interface ServerActiveSignal {
  symbol: string;
  timeframe?: string;
  posSide: 'LONG' | 'SHORT';
  side: 'BUY' | 'SELL';
  orderType?: 'MARKET' | 'LIMIT';
  limitEntryPrice?: number;
  curPrice: number;
  stopLoss: number;
  takeProfit: number;
  signalEntryPrice?: number;
  signalTakeProfit?: number;
  signalStopDist?: number;
  entryCandleTime?: number;
  feeToRiskRatio?: number;
  requiredMargin: number;
  maxLeverage: number;
  contractQty: number;
  stepSize?: number;
  qtyPrecision?: number;
  notionalUsdt: number;
  riskUsdt: number;
  positionToRiskRatio?: number;
  targetRiskUsdt?: number;
  riskReward?: number;
  mlScore?: number;
  aceTargetPrice?: number;
  aceTargetLabel?: AceLiquidityLabel;
  strategyName: string;
  discoveredAt: string;
}

interface ServerLiveScannerConfig {
  timeframe: string;
  timeframes?: string[];
  exchange: 'xt' | 'binance';
  strategyId: string;
  symbols: string[];
  isFutures: boolean;
  intervalMs: number;
  atrPeriod: number;
  atrMultiplier: number;
  minCandles: number;
  minCandlesForLongLeg: number;
  minCandlesForBlueLeg?: number;
  longLegAtrMultiplier: number;
  blueLegAtrMultiplier?: number;
  maxBlueLegPercent: number;
  maxBreakoutAtrMultiplier: number;
  riskRewardRatio: number;
  riskMode?: 'percent' | 'fixed';
  riskAmountFixed?: number;
  riskPercent: number;
  capital: number;
  noConcurrentPositions: boolean;
  allowMultiplePerTimeframe?: boolean;
  maxTradesPerTimeframe?: number;
  maxCandlesToEnter?: number;
  maxPositionToRiskRatio?: number;
  entryCommissionPercent?: number;
  exitCommissionPercent?: number;
  slSlippagePercent?: number;
  timeStopEnabled?: boolean;
  timeStopCandles?: number;
  minAtrPercent?: number;
  s2RsiThreshold?: number;
  minEntryPivotAtr?: number;
  useAceLiquidityTarget?: boolean;
  acePivotLookbackCandles?: number;
  aceMinRR?: number;
  aceMaxRR?: number;
  isLiveExecution?: boolean;
  userId: string;
}

function getTimeframeMs(tf: string): number {
  switch (tf) {
    case '1m': return 60 * 1000;
    case '3m': return 3 * 60 * 1000;
    case '5m': return 5 * 60 * 1000;
    case '15m': return 15 * 60 * 1000;
    case '30m': return 30 * 60 * 1000;
    case '1h': return 60 * 60 * 1000;
    case '2h': return 2 * 60 * 60 * 1000;
    case '4h': return 4 * 60 * 60 * 1000;
    case '1d': return 24 * 60 * 60 * 1000;
    default: return 5 * 60 * 1000;
  }
}

function getShortestIntervalMs(timeframes: string[] | undefined, defaultTf: string = '5m'): number {
  const tfs = (timeframes && timeframes.length > 0) ? timeframes : [defaultTf];
  const intervals = tfs.map((t) => getTimeframeMs(t));
  return Math.min(...intervals);
}

function getMaxLeverageForSymbol(rawSymbol: string): number {
  const base = rawSymbol.replace('_', '').replace('USDT', '').toUpperCase();
  if (base === 'BTC') return 100;
  if (base === 'ETH') return 75;
  if (['SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'LTC', 'BCH'].includes(base)) return 50;
  if (['SUI', 'NEAR', 'AVAX', 'LINK', 'PEPE', 'SHIB', 'DOT', 'APT', 'FET', 'RENDER'].includes(base)) return 25;
  return 20;
}

const CONFIG_FILE_PATH = path.resolve(__dirname, 'data', 'live-config.json');

interface PersistentLiveScannerData {
  config: ServerLiveScannerConfig;
  isRunning: boolean;
  startedAt?: string | null;
  lastRunAt?: string | null;
  totalRunsCount?: number;
  logs?: ServerScannerLog[];
  executionLogs?: any[];
  updatedAt: string;
}

let serverScannerTimer: NodeJS.Timeout | null = null;
const lastScannedCandleCloseByTf = new Map<string, number>();
let scanRunSeq = 0;
let activeScanRunId = 0;
let activeScanPromise: Promise<void> | null = null;
let scanEpoch = 0;

function clearServerScannerTimer() {
  if (serverScannerTimer) {
    clearTimeout(serverScannerTimer);
    clearInterval(serverScannerTimer);
    serverScannerTimer = null;
  }
}

function getNextAlignedBoundaryMs(intervalMs: number): number {
  const step = Math.max(60 * 1000, intervalMs);
  const now = Date.now();
  // Schedule 2.5 seconds after the next exact candle boundary so XT/Binance finalize closing bars
  return Math.ceil((now + 1000) / step) * step + 2500;
}

function scheduleNextAlignedScannerRun(overrideIntervalMs?: number) {
  clearServerScannerTimer();
  if (!serverScannerState.isRunning || manualStopRequested) return;
  const interval = overrideIntervalMs || serverScannerState.config.intervalMs || getShortestIntervalMs(serverScannerState.config.timeframes, serverScannerState.config.timeframe || '5m');
  serverScannerState.config.intervalMs = interval;
  const nextRunMs = getNextAlignedBoundaryMs(interval);
  const delayMs = Math.max(2500, nextRunMs - Date.now());
  serverScannerState.nextRunAt = new Date(nextRunMs).toISOString();
  const scheduledEpoch = scanEpoch;

  serverScannerTimer = setTimeout(async () => {
    if (!serverScannerState.isRunning || manualStopRequested || scheduledEpoch !== scanEpoch) return;
    try {
      await runServerScannerCycle(false);
    } catch (err: any) {
      addServerScannerLog('error', `خطا در اجرای اسکن دوره‌ای سرور: ${err.message}`);
    } finally {
      if (serverScannerState.isRunning && !manualStopRequested && scheduledEpoch === scanEpoch) {
        scheduleNextAlignedScannerRun();
      }
    }
  }, delayMs);
}

// Dedicated 30-second Time-Stop & Breakeven Guardian (enforces Time-Stop independently of autopilot running state)
let isTimeStopGuardianBusy = false;
async function runXtTimeStopGuardian(triggerSource: 'interval' | 'startup' | 'positions_poll' = 'interval'): Promise<void> {
  if (isTimeStopGuardianBusy) return;
  if (!DEFAULT_XT_API_KEY || !DEFAULT_XT_SECRET_KEY) return;
  const cfg = typeof serverScannerState !== 'undefined' ? serverScannerState.config : undefined;
  if (cfg?.exchange === 'binance') return;

  isTimeStopGuardianBusy = true;
  try {
    const resolvedPositions = await resolveXtPositionsWithTimeStop({
      apiKey: DEFAULT_XT_API_KEY,
      secretKey: DEFAULT_XT_SECRET_KEY,
    });
    if (resolvedPositions.length === 0) return;

    const activeMl = getActiveMlModel();
    const mlTargetRR = activeMl.targetRR && activeMl.targetRR > 0
      ? activeMl.targetRR
      : (activeMl.slAtrMult > 0 && activeMl.tpAtrMult > 0 ? activeMl.tpAtrMult / activeMl.slAtrMult : 1.5);
    const mlBeTriggerR = activeMl.beTriggerR && activeMl.beTriggerR > 0 ? activeMl.beTriggerR : 0;
    const mlBeLockR = activeMl.beLockR ?? 0;

    for (const pos of resolvedPositions) {
      const xtSym = toXtSymbol(pos.symbol);
      const posSide: 'LONG' | 'SHORT' = String(pos.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const posKey = `${xtSym}:${posSide}`;
      const tf = pos.timeframe || cfg?.timeframe || '5m';
      const entryP = Number(pos.entryPrice || 0);
      const slP = Number(pos.triggerStopPrice || 0);
      const tpP = Number(pos.triggerProfitPrice || 0);
      const markP = Number(pos.markPrice || 0);

      // Live Breakeven Protect parity for ML (uses per-trade model snapshot so updating ML model doesn't mutate open trades)
      const posBeTriggerR = typeof pos.mlBeTriggerR === 'number' ? pos.mlBeTriggerR : mlBeTriggerR;
      const posBeLockR = typeof pos.mlBeLockR === 'number' ? pos.mlBeLockR : mlBeLockR;
      const posTargetRR = Number(pos.mlTargetRR) > 0 ? Number(pos.mlTargetRR) : mlTargetRR;
      if (pos.isMlStrategy && posBeTriggerR > 0 && entryP > 0 && markP > 0 && (tpP > 0 || slP > 0) && posTargetRR > 0) {
        try {
          const initSlDist = tpP > 0 ? Math.abs(tpP - entryP) / posTargetRR : Math.abs(entryP - slP);
          if (initSlDist > 0) {
            const curR = posSide === 'LONG' ? (markP - entryP) / initSlDist : (entryP - markP) / initSlDist;
            if (curR >= posBeTriggerR) {
              const profRes = await requestXtApi('GET', '/future/trade/v1/entrust/profit-list', 'application/x-www-form-urlencoded', { ps: '20', symbol: xtSym }).catch(() => null);
              const profItems = Array.isArray(profRes?.result?.items) ? profRes.result.items : [];
              const activeProfit = profItems.find(
                (p: any) =>
                  p.symbol === xtSym &&
                  String(p.positionSide || '').toUpperCase() === posSide &&
                  p.state !== 'PLATFORM_REVOCATION' &&
                  p.state !== 'TRIGGERED' &&
                  p.state !== 'CANCELED' &&
                  p.state !== 'REVOKED'
              );
              const liveSl = activeProfit?.triggerStopPrice ? parseFloat(activeProfit.triggerStopPrice) : slP;
              const symMap = await getXtSymbolsOpenApiMap().catch(() => null);
              const symMeta = symMap?.get(xtSym);
              const tickTol = symMeta?.minStepPrice && symMeta.minStepPrice > 0 ? symMeta.minStepPrice * 0.5 : entryP * 1e-6;
              const rawBeSl = posSide === 'LONG' ? entryP + initSlDist * posBeLockR : entryP - initSlDist * posBeLockR;
              const targetBeSl = symMeta ? quantizeXtPrice(rawBeSl, symMeta) : Number(rawBeSl.toPrecision(6));
              const needsBeMove =
                activeProfit?.profitId &&
                targetBeSl > 0 &&
                (posSide === 'LONG'
                  ? (liveSl <= 0 || targetBeSl > liveSl + tickTol) && targetBeSl < markP
                  : (liveSl <= 0 || targetBeSl < liveSl - tickTol) && targetBeSl > markP);
              if (needsBeMove) {
                const updRes = await requestXtApi('POST', '/future/trade/v1/entrust/update-profit-stop', 'application/json', {
                  profitId: activeProfit.profitId,
                  triggerProfitPrice: activeProfit.triggerProfitPrice ? Number(activeProfit.triggerProfitPrice) : tpP,
                  triggerStopPrice: targetBeSl,
                });
                if (updRes && updRes.returnCode === 0) {
                  addServerScannerLog(
                    'trade',
                    `🛡️ [محافظ سر‌به‌سر ML] حد ضرر ${xtSym.toUpperCase()} (${posSide}) به ${targetBeSl} (+${posBeLockR}R) منتقل شد.`,
                    pos.symbol,
                    tf
                  );
                }
              }
            }
          }
        } catch {}
      }

      if (!pos.isTimeStopExpired) continue;
      if (closingPositionKeys.has(posKey)) continue;
      const cooldownUntil = timeStopCloseCooldown.get(posKey) || 0;
      if (Date.now() < cooldownUntil) continue;

      addServerScannerLog(
        'trade',
        `⏰ [نگهبان Time-Stop (${triggerSource})] معامله ${String(pos.symbol).toUpperCase()} (${posSide} • ${tf}) پس از ${pos.candlesElapsed} کندل به سقف ${pos.maxTimeStopCandles} رسید؛ بستن خودکار در صرافی...`,
        pos.symbol,
        tf
      );
      const qty = parsePositiveNum(pos.availableCloseSize, pos.positionSize, pos.holdAmount, pos.contractQty, pos.amount);
      const closeRes = await closePositionOnExchange(pos.symbol, posSide, qty, pos.profitId);
      if (closeRes?.success) {
        timeStopCloseCooldown.delete(posKey);
        if (pos._dbTradeId) {
          await markLiveTradesClosedInDb([pos._dbTradeId]).catch(() => {});
        }
        addServerScannerLog(
          'success',
          `✅ [نگهبان Time-Stop] پوزیشن ${String(pos.symbol).toUpperCase()} (${posSide}) پس از ${pos.candlesElapsed} کندل با موفقیت بسته شد.`,
          pos.symbol,
          tf
        );
      } else if (!closeRes?.inProgress) {
        timeStopCloseCooldown.set(posKey, Date.now() + 60 * 1000);
        addServerScannerLog(
          'warning',
          `⚠️ [نگهبان Time-Stop] خطا در بستن ${String(pos.symbol).toUpperCase()}: ${closeRes?.error || closeRes?.message || 'نامشخص'} (تلاش مجدد تا ۶۰ ثانیه دیگر)`,
          pos.symbol,
          tf
        );
      }
    }
  } catch (err: any) {
    console.warn('[TimeStopGuardian] Warning:', err?.message);
  } finally {
    isTimeStopGuardianBusy = false;
  }
}

setInterval(() => {
  void runXtTimeStopGuardian('interval');
}, 30 * 1000);

const serverScannerState = {
  isRunning: false,
  isScanning: false, // Concurrency lock to prevent overlapping executions
  startedAt: null as string | null,
  config: {
    timeframe: '5m',
    timeframes: ['5m'],
    exchange: 'xt' as 'xt' | 'binance',
    strategyId: 'strategy_2_next_pivot',
    symbols: [
      'btc_usdt', 'eth_usdt', 'sol_usdt', 'xrp_usdt', 'doge_usdt',
      'sui_usdt', 'ada_usdt', 'near_usdt', 'avax_usdt', 'link_usdt',
      '1000pepe_usdt', '1000shib_usdt', 'dot_usdt', 'ltc_usdt', 'apt_usdt',
    ],
    isFutures: true,
    intervalMs: 5 * 60 * 1000,
    atrPeriod: 14,
    atrMultiplier: 2.0,
    minCandles: 5,
    minCandlesForLongLeg: 5,
    minCandlesForBlueLeg: 2,
    longLegAtrMultiplier: 3.0,
    blueLegAtrMultiplier: 2.0,
    maxBlueLegPercent: 70,
    maxBreakoutAtrMultiplier: 3.0,
    riskRewardRatio: 2.0,
    riskMode: 'percent',
    riskAmountFixed: 50,
    riskPercent: 1.0,
    capital: 1000,
    noConcurrentPositions: true,
    allowMultiplePerTimeframe: false,
    maxTradesPerTimeframe: 3,
    maxCandlesToEnter: 35,
    maxPositionToRiskRatio: 300,
    entryCommissionPercent: 0.06,
    exitCommissionPercent: 0.06,
    slSlippagePercent: 0.04,
    timeStopEnabled: true,
    timeStopCandles: 80,
    minAtrPercent: 0.25,
    s2RsiThreshold: 38,
    minEntryPivotAtr: 0,
    isLiveExecution: false,
    userId: 'amir',
  } as ServerLiveScannerConfig,
  lastRunAt: null as string | null,
  nextRunAt: null as string | null,
  lastDurationMs: null as number | null,
  totalRunsCount: 0,
  lastResult: null as any,
  activeSignals: [] as ServerActiveSignal[],
  logs: [] as ServerScannerLog[],
  executionLogs: [] as any[], // Detailed history of all exchange order attempts and responses
};

function loadLiveConfigFromDisk(): PersistentLiveScannerData | null {
  try {
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      const raw = fs.readFileSync(CONFIG_FILE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.config) {
        return parsed;
      }
    }
  } catch (err: any) {
    console.warn('[ServerLiveScanner] Warning reading config from disk:', err.message);
  }
  return null;
}

let hasBootHydratedLiveConfig = false;
let manualStopRequested = false;
let lastDbRunningCheckMs = 0;
let dbSyncQueue: Promise<boolean> = Promise.resolve(true);

let hasLoggedLiveSyncWarn = false;

function syncLiveConfigToDatabase(data: PersistentLiveScannerData): Promise<boolean> {
  const writeTask = async (): Promise<boolean> => {
    try {
      if (!pool) return false;
      const initRes = await ensureDatabaseInitialized();
      if (!initRes.success) return false;
      await pool.query(
        `INSERT INTO live_scanner_state (id, is_running, started_at, last_run_at, total_runs_count, config_json, logs_json, execution_logs_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (id) DO UPDATE SET
           is_running = EXCLUDED.is_running,
           started_at = EXCLUDED.started_at,
           last_run_at = EXCLUDED.last_run_at,
           total_runs_count = EXCLUDED.total_runs_count,
           config_json = EXCLUDED.config_json,
           logs_json = EXCLUDED.logs_json,
           execution_logs_json = EXCLUDED.execution_logs_json,
           updated_at = NOW();`,
        [
          'current',
          !!data.isRunning,
          data.startedAt ? new Date(data.startedAt) : null,
          data.lastRunAt ? new Date(data.lastRunAt) : null,
          data.totalRunsCount || 0,
          JSON.stringify(data.config || {}),
          JSON.stringify(data.logs || []),
          JSON.stringify(data.executionLogs || []),
        ]
      );
      hasLoggedLiveSyncWarn = false;
      return true;
    } catch (err: any) {
      if (!hasLoggedLiveSyncWarn) {
        hasLoggedLiveSyncWarn = true;
        console.warn('[ServerLiveScanner] PostgreSQL config sync paused (using local disk persistence):', err.message);
      }
      return false;
    }
  };
  const next = dbSyncQueue.then(writeTask, writeTask);
  dbSyncQueue = next;
  return next;
}

async function loadLiveConfigFromDatabase(): Promise<boolean> {
  if (hasBootHydratedLiveConfig) {
    return true;
  }
  try {
    if (!pool) return false;
    const initRes = await ensureDatabaseInitialized();
    if (!initRes.success) return false;
    const res = await pool.query('SELECT * FROM live_scanner_state WHERE id = $1', ['current']);
    if (hasBootHydratedLiveConfig) {
      return true;
    }
    if (res && res.rows && res.rows.length > 0) {
      const row = res.rows[0];
      let parsedConfig: any = null;
      let parsedLogs: any[] = [];
      let parsedExecLogs: any[] = [];
      try {
        parsedConfig = typeof row.config_json === 'string' ? JSON.parse(row.config_json) : row.config_json;
      } catch {}
      try {
        parsedLogs = typeof row.logs_json === 'string' ? JSON.parse(row.logs_json) : (row.logs_json || []);
      } catch {}
      try {
        parsedExecLogs = typeof row.execution_logs_json === 'string' ? JSON.parse(row.execution_logs_json) : (row.execution_logs_json || []);
      } catch {}

      if (parsedConfig && typeof parsedConfig === 'object') {
        serverScannerState.config = {
          ...serverScannerState.config,
          ...parsedConfig,
        };
      }
      if (!serverScannerState.config.timeframes || !serverScannerState.config.timeframes.length) {
        serverScannerState.config.timeframes = [serverScannerState.config.timeframe || '5m'];
      }
      serverScannerState.isRunning = !!row.is_running;
      serverScannerState.startedAt = row.started_at ? new Date(row.started_at).toISOString() : null;
      serverScannerState.lastRunAt = row.last_run_at ? new Date(row.last_run_at).toISOString() : null;
      serverScannerState.totalRunsCount = Number(row.total_runs_count) || 0;
      if (Array.isArray(parsedLogs) && parsedLogs.length > 0) {
        serverScannerState.logs = parsedLogs;
      }
      if (Array.isArray(parsedExecLogs) && parsedExecLogs.length > 0) {
        serverScannerState.executionLogs = parsedExecLogs;
      }
      hasBootHydratedLiveConfig = true;

      console.log(`[ServerLiveScanner] 🗄️ Loaded authoritative state from PostgreSQL (isRunning: ${serverScannerState.isRunning}, startedAt: ${serverScannerState.startedAt || 'None'})`);

      // If autopilot is marked running in DB, ensure aligned background loop timer is running
      if (serverScannerState.isRunning) {
        if (!serverScannerState.startedAt) {
          serverScannerState.startedAt = new Date().toISOString();
        }
        const interval = serverScannerState.config.intervalMs || getShortestIntervalMs(serverScannerState.config.timeframes, serverScannerState.config.timeframe || '5m');
        serverScannerState.config.intervalMs = interval;
        scheduleNextAlignedScannerRun(interval);
        console.log(`[ServerLiveScanner] 🚀 Autopilot candle-aligned background loop resumed via PostgreSQL (Interval: ${interval}ms, Next: ${serverScannerState.nextRunAt})`);
      } else {
        clearServerScannerTimer();
        serverScannerState.nextRunAt = null;
      }
      writeLiveConfigToDiskOnly();
      return true;
    }
    hasBootHydratedLiveConfig = true;
  } catch (err: any) {
    console.warn('[ServerLiveScanner] Warning reading state from PostgreSQL:', err.message);
  }
  return false;
}

function writeLiveConfigToDiskOnly(): PersistentLiveScannerData | null {
  try {
    const dataDir = path.dirname(CONFIG_FILE_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const data: PersistentLiveScannerData = {
      config: serverScannerState.config,
      isRunning: serverScannerState.isRunning,
      startedAt: serverScannerState.startedAt,
      lastRunAt: serverScannerState.lastRunAt,
      totalRunsCount: serverScannerState.totalRunsCount,
      logs: serverScannerState.logs.slice(0, 100),
      executionLogs: serverScannerState.executionLogs.slice(0, 100),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
    return data;
  } catch (err: any) {
    console.error('[ServerLiveScanner] Failed to save live config to disk:', err.message);
    return null;
  }
}

function saveLiveConfigToDisk() {
  const data = writeLiveConfigToDiskOnly();
  if (data) {
    syncLiveConfigToDatabase(data).catch(() => {});
  }
}

// Initial bootstrap from local disk if present (non-running config preview ONLY; PostgreSQL is authoritative for isRunning)
const savedDiskData = loadLiveConfigFromDisk();
if (savedDiskData) {
  serverScannerState.config = {
    ...serverScannerState.config,
    ...savedDiskData.config,
  };
  if (!serverScannerState.config.timeframes || !serverScannerState.config.timeframes.length) {
    serverScannerState.config.timeframes = [serverScannerState.config.timeframe || '5m'];
  }
  serverScannerState.isRunning = false;
  serverScannerState.startedAt = null;
  serverScannerState.lastRunAt = savedDiskData.lastRunAt || null;
  serverScannerState.totalRunsCount = savedDiskData.totalRunsCount || 0;
  if (Array.isArray(savedDiskData.logs) && savedDiskData.logs.length > 0) {
    serverScannerState.logs = savedDiskData.logs;
  }
  if (Array.isArray(savedDiskData.executionLogs) && savedDiskData.executionLogs.length > 0) {
    serverScannerState.executionLogs = savedDiskData.executionLogs;
  }
  console.log(`[ServerLiveScanner] ✅ Pre-loaded fallback config from disk cache (awaiting authoritative PostgreSQL hydration...)`);
}

function addServerScannerLog(
  type: 'info' | 'success' | 'warning' | 'error' | 'trade',
  message: string,
  symbol?: string,
  timeframe?: string
) {
  const logItem: ServerScannerLog = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    type,
    message,
    symbol,
    timeframe,
  };
  serverScannerState.logs = [logItem, ...serverScannerState.logs].slice(0, 100);
  console.log(`[ServerLiveScanner] [${type.toUpperCase()}] ${message}`);
  // Debounced/lightweight save on log
  saveLiveConfigToDisk();
}

function getScannerPublicState() {
  const now = Date.now();
  let secondsUntilNextRun = 0;
  if (serverScannerState.isRunning && serverScannerState.nextRunAt) {
    secondsUntilNextRun = Math.max(0, Math.round((new Date(serverScannerState.nextRunAt).getTime() - now) / 1000));
  }
  let elapsedSeconds = 0;
  if (serverScannerState.isRunning && serverScannerState.startedAt) {
    elapsedSeconds = Math.max(0, Math.floor((now - new Date(serverScannerState.startedAt).getTime()) / 1000));
  }
  let activeMlModelSummary: {
    id: string;
    name: string;
    version: number;
    timeframe: string;
    sideFilter: string;
    targetRR: number;
    slAtrMult: number;
    minSlPct: number;
    tpAtrMult: number;
    beTriggerR: number;
    beLockR: number;
    timeStopCandles: number;
    minAtrPct: number;
    minStretchPct: number;
    max3BarMovePct: number;
    maxAdverseVolDelta3: number;
    scoreThreshold: number;
    useAceLiquidityTarget: boolean;
    acePivotLookbackCandles: number;
    aceMinRR: number;
    aceMaxRR: number;
  } | null = null;
  try {
    const mlModel = getActiveMlModel();
    const resolvedRR =
      mlModel.targetRR && mlModel.targetRR > 0
        ? mlModel.targetRR
        : (mlModel.slAtrMult > 0 && mlModel.tpAtrMult > 0 ? Number((mlModel.tpAtrMult / mlModel.slAtrMult).toFixed(2)) : 1.5);
    activeMlModelSummary = {
      id: mlModel.id,
      name: mlModel.name,
      version: mlModel.version,
      timeframe: mlModel.timeframe || '5m',
      sideFilter: mlModel.sideFilter || 'BOTH',
      targetRR: resolvedRR,
      slAtrMult: mlModel.slAtrMult,
      minSlPct: mlModel.minSlPct ?? (mlModel.version >= 3 ? 3.0 : mlModel.version >= 2 ? 3.5 : 0),
      tpAtrMult: mlModel.tpAtrMult,
      beTriggerR: mlModel.beTriggerR ?? 0,
      beLockR: mlModel.beLockR ?? 0,
      timeStopCandles: mlModel.timeStopCandles || 144,
      minAtrPct: mlModel.minAtrPct,
      minStretchPct: mlModel.minStretchPct ?? (mlModel.version >= 3 ? 1.5 : mlModel.version >= 2 ? 4.0 : 0),
      max3BarMovePct: mlModel.max3BarMovePct ?? 0,
      maxAdverseVolDelta3: mlModel.maxAdverseVolDelta3 ?? 0,
      scoreThreshold: mlModel.scoreThreshold,
      useAceLiquidityTarget: Boolean(mlModel.useAceLiquidityTarget),
      acePivotLookbackCandles: mlModel.acePivotLookbackCandles ?? 300,
      aceMinRR: mlModel.aceMinRR ?? 0.8,
      aceMaxRR: mlModel.aceMaxRR ?? 2.2,
    };
  } catch {}
  return {
    serverTime: now,
    isRunning: serverScannerState.isRunning,
    isScanning: serverScannerState.isScanning,
    startedAt: serverScannerState.startedAt,
    elapsedSeconds,
    config: serverScannerState.config,
    activeMlModelSummary,
    lastRunAt: serverScannerState.lastRunAt,
    nextRunAt: serverScannerState.nextRunAt,
    secondsUntilNextRun,
    totalRunsCount: serverScannerState.totalRunsCount,
    lastResult: serverScannerState.lastResult,
    activeSignals: serverScannerState.activeSignals,
    logs: serverScannerState.logs.slice(0, 100),
    executionLogs: serverScannerState.executionLogs.slice(0, 100),
  };
}

async function runServerScannerCycle(forceAllTimeframes: boolean = false) {
  if (manualStopRequested) {
    return;
  }
  if (!forceAllTimeframes && pool) {
    try {
      const dbCheck = await pool.query('SELECT is_running FROM live_scanner_state WHERE id = $1', ['current']);
      if (dbCheck.rows.length > 0 && dbCheck.rows[0].is_running === false) {
        clearServerScannerTimer();
        serverScannerState.isRunning = false;
        serverScannerState.startedAt = null;
        serverScannerState.nextRunAt = null;
        saveLiveConfigToDisk();
        addServerScannerLog('warning', '⏸️ اسکنر پس‌زمینه مطابق وضعیت توقف دیتابیس متوقف گردید.');
        return;
      }
    } catch {}
  }
  if (serverScannerState.isScanning) {
    if (!forceAllTimeframes) {
      addServerScannerLog('warning', '⚠️ اسکن قبلی هنوز در حال اجراست؛ از تداخل جلوگیری شد.');
    }
    return;
  }

  const myRunId = ++scanRunSeq;
  const myEpoch = scanEpoch;
  activeScanRunId = myRunId;
  serverScannerState.isScanning = true;
  const startTime = Date.now();
  const cfg = serverScannerState.config;

  const cyclePromise = (async () => {
  const targetSymbols = cfg.symbols && cfg.symbols.length > 0
    ? cfg.symbols
    : ['btc_usdt', 'eth_usdt', 'sol_usdt', 'xrp_usdt', 'doge_usdt'];

  if (cfg.exchange === 'xt') {
    await getXtSymbolsOpenApiMap();
  }
  let activeTargetSymbols = targetSymbols.filter((s) => !isXtNonCryptoOrExcludedSymbol(s));
  if (cfg.exchange === 'xt') {
    activeTargetSymbols = activeTargetSymbols.filter((s) => !unsupportedOpenApiXtSymbols.has(toXtSymbol(s)));
    const excludedCount = targetSymbols.length - activeTargetSymbols.length;
    if (excludedCount > 0) {
      addServerScannerLog(
        'info',
        `🛡️ فیلتر OpenAPI و غیرکریپتو فعال: تعداد ${excludedCount} نماد غیرمجاز/سهام از لیست اسکن حذف شدند (${activeTargetSymbols.length} نماد معتبر تحت اسکن قرار گرفتند).`
      );
    }
  }

  const targetTimeframes: string[] = (cfg.timeframes && cfg.timeframes.length > 0)
    ? cfg.timeframes
    : [cfg.timeframe || '5m'];

  const allDiscoveredSignals: ServerActiveSignal[] = [];

  try {
    let availableBalance = cfg.capital || 1000;
    let openXtPositions: any[] = [];
    let openXtOrders: any[] = [];
    let xtPositionsFetchOk = cfg.exchange !== 'xt';
    let xtOrdersFetchOk = cfg.exchange !== 'xt';

    if (cfg.exchange === 'xt') {
      try {
        const balRes = await requestXtApi('GET', '/future/user/v1/balance/list', 'application/json');
        if (balRes && balRes.returnCode === 0 && Array.isArray(balRes.result)) {
          const usdtBal = balRes.result.find((b: any) => (b.coin || '').toLowerCase() === 'usdt');
          if (usdtBal) {
            const avail = parseFloat(usdtBal.availableBalance ?? usdtBal.available ?? '0');
            if (Number.isFinite(avail) && avail >= 0) availableBalance = avail;
          }
        } else {
          const detailRes = await requestXtApi('GET', '/future/user/v1/balance/detail', 'application/x-www-form-urlencoded', { coin: 'usdt' });
          if (detailRes && detailRes.returnCode === 0 && detailRes.result) {
            const avail = parseFloat(detailRes.result.availableBalance ?? detailRes.result.available ?? '0');
            if (Number.isFinite(avail) && avail >= 0) availableBalance = avail;
          }
        }
      } catch (e) {
        // use fallback availableBalance
      }

      try {
        const posRes = await requestXtApi('GET', '/future/user/v1/position/list', 'application/x-www-form-urlencoded');
        if (posRes && posRes.returnCode === 0 && Array.isArray(posRes.result)) {
          xtPositionsFetchOk = true;
          openXtPositions = posRes.result.filter(
            (p: any) => parsePositiveNum(p.positionSize, p.holdAmount, p.availableCloseSize, p.amount) > 0
          );
        }
      } catch (e) {
        // leave xtPositionsFetchOk = false
      }

      try {
        const ordRes = await requestXtApi('GET', '/future/trade/v1/order/list', 'application/x-www-form-urlencoded', { state: 'UNFINISHED', page: 1, size: 100 });
        const rawItems = ordRes?.result?.items || (Array.isArray(ordRes?.result) ? ordRes.result : null);
        if (ordRes && ordRes.returnCode === 0 && Array.isArray(rawItems)) {
          xtOrdersFetchOk = true;
          openXtOrders = rawItems;
        }
      } catch (e) {
        // leave xtOrdersFetchOk = false
      }

      if (cfg.isLiveExecution && !xtPositionsFetchOk) {
        addServerScannerLog(
          'warning',
          '⚠️ عدم دریافت پاسخ معتبر لیست پوزیشن‌ها از صرافی XT؛ این دور برای حفظ هماهنگی دیتابیس و جلوگیری از تداخل سفارش رد شد.'
        );
        serverScannerState.lastRunAt = new Date().toISOString();
        serverScannerState.lastDurationMs = Date.now() - startTime;
        serverScannerState.isScanning = false;
        saveLiveConfigToDisk();
        return;
      }
    }

    // Set of currently open coin symbols on exchange (e.g. 'injusdt', 'clousdt')
    const openXtSymbolsSet = new Set<string>(
      openXtPositions.map((p: any) => (p.symbol || '').toLowerCase().replace(/[-_]/g, ''))
    );
    const openXtOrderById = new Map<string, any>();
    const openXtOrderSymbolsSet = new Set<string>();
    for (const ord of openXtOrders) {
      if (ord?.orderId) openXtOrderById.set(String(ord.orderId), ord);
      if (ord?.symbol) openXtOrderSymbolsSet.add((ord.symbol || '').toLowerCase().replace(/[-_]/g, ''));
    }

    // Read active trades tracked in PostgreSQL
    let activeDbTrades: any[] = [];
    try {
      activeDbTrades = await getActiveLiveTradesFromDb();
    } catch (dbErr: any) {
      console.warn('[ServerLiveScanner] Error reading active trades from PostgreSQL:', dbErr.message);
    }

    // Reconcile: identify positions/limit-orders closed or expired on exchange and mark them CLOSED in DB
    // Only mark CLOSED when BOTH position/list and order/list succeeded from exchange (never on transient API failure!)
    const closedTradeIds: string[] = [];
    const activeTfToTradeMap = new Map<string, any>(); // timeframe -> first active db trade
    const activeTradesByTf = new Map<string, any[]>(); // timeframe -> all active db trades
    const pushActiveTfTrade = (tf: string, trade: any) => {
      if (!activeTfToTradeMap.has(tf)) activeTfToTradeMap.set(tf, trade);
      const list = activeTradesByTf.get(tf) || [];
      list.push(trade);
      activeTradesByTf.set(tf, list);
    };
    const activePositionSymbols = new Set<string>(openXtSymbolsSet);

    const resolvedOpenXtList = cfg.exchange === 'xt' && openXtPositions.length > 0
      ? await resolveXtPositionsWithTimeStop({
          listItemsInput: openXtPositions,
          activeDbTradesInput: activeDbTrades,
        })
      : [];
    const resolvedXtBySym = new Map<string, ResolvedXtPosition>();
    for (const rPos of resolvedOpenXtList) {
      const cleanSym = (rPos.symbol || '').toLowerCase().replace(/[-_]/g, '');
      resolvedXtBySym.set(`${cleanSym}:${rPos.positionSide}`, rPos);
      if (!resolvedXtBySym.has(cleanSym)) resolvedXtBySym.set(cleanSym, rPos);
    }

    for (const dbTrade of activeDbTrades) {
      const cleanDbSym = (dbTrade.symbol || '').toLowerCase().replace(/[-_]/g, '');
      const dbSide: 'LONG' | 'SHORT' = dbTrade.pos_side
        ? (String(dbTrade.pos_side).toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG')
        : (String(dbTrade.side || '').toUpperCase() === 'SELL' ? 'SHORT' : 'LONG');
      const matchedXtPos = resolvedXtBySym.get(`${cleanDbSym}:${dbSide}`) || resolvedXtBySym.get(cleanDbSym);

      const tradeTf = matchedXtPos?.timeframe || dbTrade.timeframe || cfg.timeframe || '5m';
      const tfMs = getTimeframeMs(tradeTf);
      const openTimeMs = matchedXtPos?.openTimeMs || (dbTrade.created_at ? new Date(dbTrade.created_at).getTime() : Date.now());
      const candlesElapsed = matchedXtPos ? matchedXtPos.candlesElapsed : Math.floor((Date.now() - openTimeMs) / tfMs);

      if (openXtSymbolsSet.has(cleanDbSym)) {
        // Position is actively open (filled) on exchange!
        const isMlTrade = matchedXtPos
          ? matchedXtPos.isMlStrategy
          : (dbTrade.strategy_name === 'strategy_4_ml_zigzag' || (!dbTrade.strategy_name && cfg.strategyId === 'strategy_4_ml_zigzag'));
        const maxTimeStopCandles = matchedXtPos
          ? matchedXtPos.maxTimeStopCandles
          : (isMlTrade ? (getActiveMlModel().timeStopCandles || 144) : (cfg.timeStopCandles || 80));
        const shouldCloseTimeStop = matchedXtPos
          ? matchedXtPos.isTimeStopExpired
          : ((isMlTrade || cfg.timeStopEnabled !== false) && candlesElapsed >= maxTimeStopCandles);

        // Check if Time-Stop condition is triggered for this position
        if (shouldCloseTimeStop) {
          addServerScannerLog(
            'trade',
            `⏰ فعال‌سازی خروج زمانی (Time-Stop) در تایم‌فریم ${tradeTf}: معامله ${dbTrade.symbol.toUpperCase()} به مدت ${candlesElapsed} کندل باز بوده است (سقف مجاز: ${maxTimeStopCandles} کندل). بستن خودکار پوزیشن در صرافی...`,
            dbTrade.symbol,
            tradeTf
          );

          let closedOk = true;
          if (cfg.exchange === 'xt') {
            try {
              const closeRes = await closePositionOnExchange(
                dbTrade.symbol,
                dbSide,
                matchedXtPos ? Number(matchedXtPos.contractQty || dbTrade.amount || 0) : parseFloat(dbTrade.amount || '0'),
                matchedXtPos?.profitId
              );
              closedOk = Boolean(closeRes?.success);
              if (!closedOk && !closeRes?.inProgress) {
                addServerScannerLog(
                  'warning',
                  `⚠️ بستن خودکار Time-Stop برای ${dbTrade.symbol.toUpperCase()} در صرافی ناموفق بود (${closeRes?.error || closeRes?.message || 'خطای ناشناخته'})؛ در دور بعد مجدداً تلاش می‌شود.`,
                  dbTrade.symbol,
                  tradeTf
                );
              }
            } catch (closeErr: any) {
              closedOk = false;
              console.warn('[ServerLiveScanner] Error closing position on time-stop:', closeErr.message);
            }
          }

          if (closedOk) {
            openXtSymbolsSet.delete(cleanDbSym);
            activePositionSymbols.delete(cleanDbSym);
            closedTradeIds.push(dbTrade.id);
            addServerScannerLog(
              'success',
              `✅ پوزیشن ${dbTrade.symbol.toUpperCase()} در تایم‌فریم ${tradeTf} به دلیل خروج زمانی (Time-Stop پس از ${candlesElapsed} کندل) با موفقیت بسته شد و ظرفیت تایم‌فریم آزاد گردید.`,
              dbTrade.symbol,
              tradeTf
            );
          } else {
            pushActiveTfTrade(tradeTf, dbTrade);
            activePositionSymbols.add(cleanDbSym);
          }
        } else {
          pushActiveTfTrade(tradeTf, dbTrade);
          activePositionSymbols.add(cleanDbSym);
        }
      } else if (
        (dbTrade.order_id && openXtOrderById.has(String(dbTrade.order_id))) ||
        openXtOrderSymbolsSet.has(cleanDbSym)
      ) {
        // Pending unfilled LIMIT order still resting on XT! Enforce maxCandlesToEnter expiration.
        const maxExpireCandles = cfg.maxCandlesToEnter || 100;
        if (candlesElapsed >= maxExpireCandles) {
          if (cfg.exchange === 'xt' && cfg.isLiveExecution) {
            try {
              if (dbTrade.order_id) {
                await requestXtApi('POST', '/future/trade/v1/order/cancel', 'application/json', { orderId: dbTrade.order_id });
              } else {
                await requestXtApi('POST', '/future/trade/v1/order/cancel-all', 'application/x-www-form-urlencoded', { symbol: toXtSymbol(dbTrade.symbol) });
              }
            } catch (cancelErr: any) {
              console.warn('[ServerLiveScanner] Error canceling expired limit order:', cancelErr.message);
            }
          }
          closedTradeIds.push(dbTrade.id);
          addServerScannerLog(
            'warning',
            `⌛ انقضای سفارش لیمیت [${tradeTf}]: سفارش ${dbTrade.symbol.toUpperCase()} پس از ${candlesElapsed} کندل (سقف ${maxExpireCandles}) پر نشد و در صرافی XT لغو گردید.`,
            dbTrade.symbol,
            tradeTf
          );
        } else {
          pushActiveTfTrade(tradeTf, dbTrade);
          activePositionSymbols.add(cleanDbSym);
        }
      } else if (xtPositionsFetchOk && xtOrdersFetchOk) {
        // Position was closed on exchange (hit Take Profit, Stop Loss, or canceled manually)!
        closedTradeIds.push(dbTrade.id);
      } else {
        // Exchange order status uncertain; keep timeframe reserved to avoid duplicate orders or losing DB timeframe
        pushActiveTfTrade(tradeTf, dbTrade);
        activePositionSymbols.add(cleanDbSym);
      }
    }

    if (closedTradeIds.length > 0) {
      await markLiveTradesClosedInDb(closedTradeIds);
      addServerScannerLog(
        'info',
        `🔄 همگام‌سازی دیتابیس با صرافی: ${closedTradeIds.length} معامله/سفارش پایان‌یافته در دیتابیس بسته شد و ظرفیت تایم‌فریم آنها آزاد گردید.`
      );
    }

    // Also check any open positions on XT exchange that were NOT yet tracked in activeDbTrades
    // (e.g. after switching to a new server/database or transient DB write failure):
    // recover true open timestamp from XT /order/list-history (including per-symbol fallback), auto-backfill into DB/disk, AND enforce Time-Stop!
    const untrackedXtPositions = resolvedOpenXtList.filter((pos) => {
      const cleanSym = (pos.symbol || '').toLowerCase().replace(/[-_]/g, '');
      for (const tradesList of activeTradesByTf.values()) {
        if (tradesList.some((tr) => (tr.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSym)) {
          return false;
        }
      }
      return true;
    });

    for (const pos of untrackedXtPositions) {
      const cleanSym = (pos.symbol || '').toLowerCase().replace(/[-_]/g, '');
      const posSide: 'LONG' | 'SHORT' = String(pos.positionSide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const entryOrderSide = posSide === 'SHORT' ? 'SELL' : 'BUY';
      const resolvedTf = pos.timeframe || cfg.timeframe || '5m';
      const recoveredOpenMs = Number(pos.openTimeMs || Date.now());
      const entryP = Number(pos.entryPrice || 0);
      const slP = pos.triggerStopPrice ? Number(pos.triggerStopPrice) : null;
      const tpP = pos.triggerProfitPrice ? Number(pos.triggerProfitPrice) : null;
      const resolvedStratName = pos.strategyName || (cfg.strategyId || 'strategy_2_next_pivot');
      const maxTsCandles = pos.maxTimeStopCandles || 80;
      const candlesElapsed = Number(pos.candlesElapsed || 0);

      const syntheticId = `xt_sync_${cleanSym}_${posSide}_${recoveredOpenMs}`;
      const posQty = parsePositiveNum(pos.availableCloseSize, pos.positionSize, pos.holdAmount, pos.contractQty, pos.amount);

      // Enforce Time-Stop on untracked/migrated open XT positions cleanly (not gated on entryOrdTs or isLiveExecution!)
      if (pos.isTimeStopExpired) {
        addServerScannerLog(
          'trade',
          `⏰ فعال‌سازی خروج زمانی (Time-Stop بازیابی‌شده از صرافی) در تایم‌فریم ${resolvedTf}: پوزیشن ${String(pos.symbol).toUpperCase()} (${posSide}) به مدت ${candlesElapsed} کندل باز بوده (سقف: ${maxTsCandles}). بستن خودکار در صرافی...`,
          pos.symbol,
          resolvedTf
        );
        let closedOk = true;
        if (cfg.exchange === 'xt') {
          try {
            const closeRes = await closePositionOnExchange(pos.symbol, posSide, posQty, pos.profitId);
            closedOk = Boolean(closeRes?.success);
            if (!closedOk && !closeRes?.inProgress) {
              addServerScannerLog(
                'warning',
                `⚠️ بستن خودکار Time-Stop برای ${String(pos.symbol).toUpperCase()} ناموفق بود (${closeRes?.error || closeRes?.message || 'خطای ناشناخته'}).`,
                pos.symbol,
                resolvedTf
              );
            }
          } catch (closeErr: any) {
            closedOk = false;
            console.warn('[ServerLiveScanner] Error closing untracked position on time-stop:', closeErr.message);
          }
        }
        if (closedOk) {
          openXtSymbolsSet.delete(cleanSym);
          activePositionSymbols.delete(cleanSym);
          addServerScannerLog(
            'success',
            `✅ پوزیشن بازیابی‌شده ${String(pos.symbol).toUpperCase()} پس از ${candlesElapsed} کندل توسط Time-Stop با موفقیت بسته شد.`,
            pos.symbol,
            resolvedTf
          );
          continue;
        }
      }

      // Auto-backfill this open XT position into live_trades (PG or local fallback) so future cycles & UI track it cleanly
      try {
        await recordLiveTradeInDb({
          id: syntheticId,
          orderId: pos._entryOrderId || null,
          userId: cfg.userId || 'amir',
          exchange: cfg.exchange || 'xt',
          symbol: toXtSymbol(pos.symbol),
          timeframe: resolvedTf,
          side: entryOrderSide,
          posSide,
          price: entryP,
          amount: posQty,
          status: 'ACTIVE',
          stopLoss: slP,
          takeProfit: tpP,
          riskReward: pos._posRR > 0 ? parseFloat(Number(pos._posRR).toFixed(2)) : null,
          strategyName: resolvedStratName,
          createdAt: recoveredOpenMs,
        });
      } catch {}

      activePositionSymbols.add(cleanSym);
      pushActiveTfTrade(resolvedTf, {
        symbol: pos.symbol,
        timeframe: resolvedTf,
        id: syntheticId,
        amount: posQty,
        pos_side: posSide,
        strategy_name: resolvedStratName,
        created_at: new Date(recoveredOpenMs).toISOString(),
      });
    }

    const formatElapsedFa = (ms: number) => ms >= 60000
      ? `${Math.floor(ms / 60000)}دق و ${((ms % 60000) / 1000).toFixed(1)}ث`
      : `${(ms / 1000).toFixed(1)}ث`;

    // Concurrency Modes:
    // 1. Global Single-Position (noConcurrentPositions !== false): max 1 trade across entire account
    // 2. One-Per-Timeframe (noConcurrentPositions === false && !allowMultiplePerTimeframe): max 1 trade per timeframe
    // 3. Multi-Per-Timeframe (noConcurrentPositions === false && allowMultiplePerTimeframe): up to maxTradesPerTimeframe (0 = unlimited) per timeframe
    const isSinglePositionMode = cfg.noConcurrentPositions !== false;
    const allowMultiplePerTimeframe = !isSinglePositionMode && Boolean(cfg.allowMultiplePerTimeframe);
    const maxTradesPerTimeframe = allowMultiplePerTimeframe
      ? Math.max(0, Number(cfg.maxTradesPerTimeframe ?? 3))
      : 1;

    const totalMappedTrades = Array.from(activeTradesByTf.values()).reduce((sum, arr) => sum + arr.length, 0);
    const totalActivePositionsCount = Math.max(totalMappedTrades, openXtPositions.length);
    if (isSinglePositionMode && totalActivePositionsCount > 0) {
      const activeList = Array.from(activeTradesByTf.entries())
        .map(([tf, arr]) => `${tf}:${arr.map((tr) => (tr?.symbol || '').toUpperCase()).join('+')}`)
        .join(', ');
      const skipRoundNum = (serverScannerState.totalRunsCount || 0) + 1;
      const skipDur = formatElapsedFa(Date.now() - startTime);
      const tfZeroBreakdown = targetTimeframes.map((tf) => `${tf}: ۰ نماد (توقف به‌علت تک‌پوزیشن)`).join(' | ');
      addServerScannerLog(
        'info',
        `🔒 دور #${skipRoundNum} (${skipDur}) | تک‌پوزیشن کل فعال است [${activeList || `${openXtPositions.length} پوزیشن در صرافی`}] | [${tfZeroBreakdown}]`
      );
      serverScannerState.lastRunAt = new Date().toISOString();
      serverScannerState.totalRunsCount = skipRoundNum;
      serverScannerState.lastDurationMs = Date.now() - startTime;
      serverScannerState.isScanning = false;
      saveLiveConfigToDisk();
      return;
    }

    const isTimeframeAtCapacity = (tf: string) => {
      const count = (activeTradesByTf.get(tf) || []).length;
      if (allowMultiplePerTimeframe) {
        return maxTradesPerTimeframe > 0 && count >= maxTradesPerTimeframe;
      }
      return count >= 1;
    };

    // Separate at-capacity vs available timeframes
    const activeTimeframesWithPosition = targetTimeframes.filter((tf) => isTimeframeAtCapacity(tf));
    const availableTimeframesToScan = targetTimeframes.filter((tf) => !isTimeframeAtCapacity(tf));

    if (activeTimeframesWithPosition.length > 0) {
      const occupiedDetails = activeTimeframesWithPosition
        .map((tf) => {
          const list = activeTradesByTf.get(tf) || [];
          const syms = list.map((t) => (t?.symbol || '').toUpperCase()).join('، ');
          return `${tf}: ${syms} (${list.length}${maxTradesPerTimeframe > 0 ? `/${maxTradesPerTimeframe}` : ''})`;
        })
        .join(' | ');
      addServerScannerLog(
        'info',
        `⏳ تایم‌فریم‌های تکمیل‌ظرفیت: [${occupiedDetails}]. اسکن برای این تایم‌فریم‌ها رد شد.`
      );
    }

    // If ALL target timeframes are at capacity, do NOT scan any coins at all!
    if (availableTimeframesToScan.length === 0) {
      const skipRoundNum = (serverScannerState.totalRunsCount || 0) + 1;
      const skipDur = formatElapsedFa(Date.now() - startTime);
      const tfZeroBreakdown = targetTimeframes.map((tf) => `${tf}: ۰ نماد (تکمیل ظرفیت)`).join(' | ');
      addServerScannerLog(
        'info',
        `⏸️ دور #${skipRoundNum} (${skipDur}) | تمام تایم‌فریم‌های انتخابی [${activeTimeframesWithPosition.join(', ')}] به سقف پوزیشن باز رسیده‌اند | [${tfZeroBreakdown}]`
      );
      serverScannerState.lastRunAt = new Date().toISOString();
      serverScannerState.totalRunsCount = skipRoundNum;
      serverScannerState.lastDurationMs = Date.now() - startTime;
      serverScannerState.isScanning = false;
      saveLiveConfigToDisk();
      return;
    }

    // Filter out higher timeframes whose current candle has not closed yet (unless forced manual scan)
    const timeframesDueThisCycle = availableTimeframesToScan.filter((tf) => {
      if (forceAllTimeframes) return true;
      const tfMs = getTimeframeMs(tf);
      const latestClosedBucket = Math.floor((Date.now() - 1000) / tfMs) * tfMs;
      return lastScannedCandleCloseByTf.get(tf) !== latestClosedBucket;
    });

    if (timeframesDueThisCycle.length === 0) {
      const skipDur = formatElapsedFa(Date.now() - startTime);
      const tfZeroBreakdown = targetTimeframes
        .map((tf) => isTimeframeAtCapacity(tf) ? `${tf}: ۰ نماد (تکمیل ظرفیت)` : `${tf}: ۰ نماد (کندل بسته نشده)`)
        .join(' | ');
      addServerScannerLog(
        'info',
        `⏳ کندل جدید تایم‌فریم‌های آزاد هنوز بسته نشده است (${skipDur}) | [${tfZeroBreakdown}]`
      );
      serverScannerState.lastRunAt = new Date().toISOString();
      serverScannerState.lastDurationMs = Date.now() - startTime;
      serverScannerState.isScanning = false;
      saveLiveConfigToDisk();
      return;
    }

    const tfCycleSummaryMap = new Map<string, string>();
    for (const tf of activeTimeframesWithPosition) {
      const list = activeTradesByTf.get(tf) || [];
      const symName = list.map((t) => (t?.symbol || '').toUpperCase()).join('+') || 'فعال';
      tfCycleSummaryMap.set(tf, `${tf}: تکمیل ظرفیت (${symName})`);
    }
    for (const tf of availableTimeframesToScan) {
      if (!timeframesDueThisCycle.includes(tf)) {
        tfCycleSummaryMap.set(tf, `${tf}: منتظر بسته شدن کندل بعدی`);
      }
    }

    const skippedNotDueTfs = availableTimeframesToScan.filter((tf) => !timeframesDueThisCycle.includes(tf));
    if (skippedNotDueTfs.length > 0) {
      addServerScannerLog(
        'info',
        `⏳ تایم‌فریم‌های [${skippedNotDueTfs.join(', ')}] هنوز کندل جدیدشان بسته نشده و در این دور بررسی نشدند (۰ نماد).`
      );
    }

    const multiModeBadge = allowMultiplePerTimeframe
      ? ` [چندمعامله در هر TF: ${maxTradesPerTimeframe > 0 ? `سقف ${maxTradesPerTimeframe}` : 'نامحدود'}]`
      : '';
    addServerScannerLog(
      'info',
      `🔍 شروع اسکن موازی بسته‌ای (۱۰۰۰ کندل بسته) روی ${activeTargetSymbols.length} ارز در تایم‌فریم‌های [${timeframesDueThisCycle.join(', ')}] (${cfg.exchange.toUpperCase()})${multiModeBadge}...`
    );

    let isGlobalPositionSlotTaken = isSinglePositionMode && totalActivePositionsCount > 0;
    let isPlacingGlobalOrder = false;
    let remainingFreeBalance = availableBalance;
    const inFlightOrderSymbols = new Set<string>();
    const tfOpenCountMap = new Map<string, number>();
    for (const tf of targetTimeframes) {
      tfOpenCountMap.set(tf, (activeTradesByTf.get(tf) || []).length);
    }

    // Process ONLY available due timeframes IN PARALLEL at the beginning of each cycle
    await Promise.all(
      timeframesDueThisCycle.map(async (currentTf) => {
        const tfStartTime = Date.now();
        const tfMs = getTimeframeMs(currentTf);
        const latestClosedBucket = Math.floor((Date.now() - 1000) / tfMs) * tfMs;
        lastScannedCandleCloseByTf.set(currentTf, latestClosedBucket);

        addServerScannerLog(
          'info',
          `🔍 شروع اسکن پرسرعت روی ${activeTargetSymbols.length} ارز در تایم‌فریم ${currentTf} (${cfg.exchange.toUpperCase()})...`,
          undefined,
          currentTf
        );

        const tfCandidateSignals: ServerActiveSignal[] = [];
        const tfRejectCounts = { sl_breach: 0, chase_guard: 0, risk_budget: 0, pos_ratio: 0 };
        let scannedCount = 0;
        let analyzedCount = 0;
        let wasAbortedByStopOrTimeout = false;

        const eligibleSymbols = activeTargetSymbols.filter((sym) => {
          const cleanSymNorm = sym.toLowerCase().replace(/[-_]/g, '');
          return !activePositionSymbols.has(cleanSymNorm);
        });

        const BATCH_SIZE = 10;
        const evalNowMs = Date.now();

        for (let bIdx = 0; bIdx < eligibleSymbols.length; bIdx += BATCH_SIZE) {
          if (manualStopRequested || scanEpoch !== myEpoch || (!forceAllTimeframes && !serverScannerState.isRunning)) {
            wasAbortedByStopOrTimeout = true;
            addServerScannerLog('info', `🛑 تایم‌فریم ${currentTf}: اسکن پس از بررسی ${analyzedCount} از ${eligibleSymbols.length} نماد به دلیل توقف کاربر متوقف شد (${formatElapsedFa(Date.now() - tfStartTime)}).`, undefined, currentTf);
            break;
          }
          // Guard: Ensure single cycle never exceeds 4 minutes (240 seconds)
          if (Date.now() - startTime > 240000) {
            wasAbortedByStopOrTimeout = true;
            addServerScannerLog('warning', `⚠️ تایم‌فریم ${currentTf}: به دلیل نزدیک‌شدن به سقف زمان اسکن (${formatElapsedFa(Date.now() - tfStartTime)})، روی ${analyzedCount}/${eligibleSymbols.length} نماد خاتمه یافت.`, undefined, currentTf);
            break;
          }

          const batch = eligibleSymbols.slice(bIdx, bIdx + BATCH_SIZE);
          const batchSignals = await Promise.all(
            batch.map(async (sym) => {
              scannedCount++;
              try {
                let candles: CandleData[] = [];
                if (cfg.exchange === 'xt') {
                  candles = await fetchXtServerKlines(sym, currentTf, 1000);
                } else {
                  const cleanSym = sym.replace('_', '').toUpperCase();
                  candles = await fetchServerKlines(cleanSym, currentTf, 1000, cfg.isFutures);
                }

                if (!candles || candles.length < 50) return null;
                analyzedCount++;

                const symXtMeta = cfg.exchange === 'xt' ? getXtSymbolMeta(toXtSymbol(sym)) : undefined;
                return evaluateSymbolForLiveSignal({
                  symbol: sym,
                  candles,
                  config: {
                    strategyId: (cfg.strategyId as any) || 'strategy_2_next_pivot',
                    timeframe: currentTf,
                    atrPeriod: cfg.atrPeriod || 14,
                    atrMultiplier: cfg.atrMultiplier || 2.0,
                    minCandles: cfg.minCandles || 5,
                    minCandlesForLongLeg: cfg.minCandlesForLongLeg || 5,
                    minCandlesForBlueLeg: cfg.minCandlesForBlueLeg ?? 2,
                    longLegAtrMultiplier: cfg.longLegAtrMultiplier || 3.0,
                    blueLegAtrMultiplier: cfg.blueLegAtrMultiplier ?? 2.0,
                    maxBlueLegPercent: cfg.maxBlueLegPercent || 70,
                    maxBreakoutAtrMultiplier: cfg.maxBreakoutAtrMultiplier || 3.0,
                    riskRewardRatio: cfg.riskRewardRatio || 2.0,
                    riskMode: cfg.riskMode || 'percent',
                    riskAmountFixed: cfg.riskAmountFixed || 50,
                    riskPercent: cfg.riskPercent || 1.0,
                    entryCommissionPercent: cfg.entryCommissionPercent ?? 0.06,
                    exitCommissionPercent: cfg.exitCommissionPercent ?? 0.06,
                    slSlippagePercent: cfg.slSlippagePercent ?? (cfg.exchange === 'binance' ? 0 : 0.04),
                    exchange: cfg.exchange === 'binance' ? 'binance' : 'xt',
                    xtContractSize: symXtMeta?.contractSize,
                    xtMinNotional: symXtMeta?.minNotional,
                    xtMaxLeverage: symXtMeta?.maxLeverage,
                    maxCandlesToEnter: cfg.maxCandlesToEnter ?? 35,
                    noConcurrentPositions: false, // Per-timeframe & global isolation enforced by cycle & database reconciliation
                    maxPositionToRiskRatio: cfg.maxPositionToRiskRatio ?? 300,
                    timeStopEnabled: cfg.timeStopEnabled !== false,
                    timeStopCandles: cfg.timeStopCandles ?? 80,
                    minAtrPercent:
                      cfg.minAtrPercent !== undefined && cfg.minAtrPercent !== null && String(cfg.minAtrPercent) !== '' && !isNaN(Number(cfg.minAtrPercent))
                        ? Math.max(0, Number(cfg.minAtrPercent))
                        : 0.25,
                    s2RsiThreshold:
                      cfg.s2RsiThreshold !== undefined && cfg.s2RsiThreshold !== null && String(cfg.s2RsiThreshold) !== '' && !isNaN(Number(cfg.s2RsiThreshold))
                        ? Number(cfg.s2RsiThreshold)
                        : 38,
                    minEntryPivotAtr:
                      cfg.minEntryPivotAtr !== undefined && cfg.minEntryPivotAtr !== null && String(cfg.minEntryPivotAtr) !== '' && !isNaN(Number(cfg.minEntryPivotAtr))
                        ? Math.max(0, Number(cfg.minEntryPivotAtr))
                        : 0,
                    useAceLiquidityTarget:
                      typeof cfg.useAceLiquidityTarget === 'boolean'
                        ? cfg.useAceLiquidityTarget
                        : undefined,
                    acePivotLookbackCandles: cfg.acePivotLookbackCandles,
                    aceMinRR: cfg.aceMinRR,
                    aceMaxRR: cfg.aceMaxRR,
                  },
                  availableBalance,
                  hasExistingPosition: false,
                  nowMs: evalNowMs,
                  onReject: (reason) => {
                    tfRejectCounts[reason] = (tfRejectCounts[reason] || 0) + 1;
                  },
                });
              } catch {
                return null;
              }
            })
          );

          for (const signal of batchSignals) {
            if (signal) {
              signal.timeframe = currentTf;
              tfCandidateSignals.push(signal);
              allDiscoveredSignals.push(signal);
            }
          }

          if (bIdx + BATCH_SIZE < eligibleSymbols.length) {
            await sleep(45);
          }
        }

        const tfDurationMs = Date.now() - tfStartTime;
        const tfDurationStr = formatElapsedFa(tfDurationMs);
        tfCycleSummaryMap.set(
          currentTf,
          `${currentTf}: ${analyzedCount}/${eligibleSymbols.length} نماد (${tfDurationStr}، ${tfCandidateSignals.length} سیگنال${wasAbortedByStopOrTimeout ? ' [ناقص]' : ''})`
        );

        const totalGuardRejects =
          tfRejectCounts.risk_budget + tfRejectCounts.pos_ratio + tfRejectCounts.chase_guard + tfRejectCounts.sl_breach;
        const rejectSummaryNote = totalGuardRejects > 0
          ? ` | فیلتر شده: ${totalGuardRejects} مورد (بودجه ریسک/حداقل سفارش: ${tfRejectCounts.risk_budget}، نسبت حجم/ریسک: ${tfRejectCounts.pos_ratio}، تعقیب/عبور SL: ${tfRejectCounts.chase_guard + tfRejectCounts.sl_breach})`
          : '';

        if (tfCandidateSignals.length === 0) {
          addServerScannerLog(
            'info',
            `✅ تایم‌فریم ${currentTf}: اسکن ${analyzedCount} نماد معتبر (از ${scannedCount} مورد) در مدت ${tfDurationStr} به پایان رسید و سیگنال معتبری شناسایی نشد.${rejectSummaryNote}`,
            undefined,
            currentTf
          );
          return;
        }

        // Sort candidate signals: for Strategy 4 (ML) prioritize HIGHEST ML score first (matching 1-POS backtest),
        // then LOWEST positionToRiskRatio (نسبت حجم/ریسک)
        tfCandidateSignals.sort((a, b) => {
          if (cfg.strategyId === 'strategy_4_ml_zigzag') {
            const scoreA = typeof a.mlScore === 'number' ? a.mlScore : -999;
            const scoreB = typeof b.mlScore === 'number' ? b.mlScore : -999;
            if (scoreB !== scoreA) return scoreB - scoreA;
          }
          const ratioA = (a.positionToRiskRatio !== undefined && a.positionToRiskRatio > 0)
            ? a.positionToRiskRatio
            : (a.riskUsdt > 0 ? a.notionalUsdt / a.riskUsdt : 999999);
          const ratioB = (b.positionToRiskRatio !== undefined && b.positionToRiskRatio > 0)
            ? b.positionToRiskRatio
            : (b.riskUsdt > 0 ? b.notionalUsdt / b.riskUsdt : 999999);
          if (ratioA !== ratioB) {
            return ratioA - ratioB;
          }
          return a.requiredMargin - b.requiredMargin;
        });

        const descList = tfCandidateSignals
          .map((c) => {
            const ratio = (c.positionToRiskRatio !== undefined && c.positionToRiskRatio > 0)
              ? c.positionToRiskRatio
              : (c.riskUsdt > 0 ? +(c.notionalUsdt / c.riskUsdt).toFixed(1) : 0);
            const mlTag = cfg.strategyId === 'strategy_4_ml_zigzag' && typeof c.mlScore === 'number'
              ? `ML: ${c.mlScore.toFixed(4)} | `
              : '';
            return `${c.symbol.toUpperCase()} (${mlTag}حجم/ریسک: ${ratio} | ارزش: $${c.notionalUsdt} | ریسک SL: $${c.riskUsdt} | مارجین: $${c.requiredMargin})`;
          })
          .join(' ، ');

        const chosenOptimal = tfCandidateSignals[0];
        const optimalRatio = (chosenOptimal.positionToRiskRatio !== undefined && chosenOptimal.positionToRiskRatio > 0)
          ? chosenOptimal.positionToRiskRatio
          : (chosenOptimal.riskUsdt > 0 ? +(chosenOptimal.notionalUsdt / chosenOptimal.riskUsdt).toFixed(1) : 0);
        const optimalHighlight =
          cfg.strategyId === 'strategy_4_ml_zigzag' && typeof chosenOptimal.mlScore === 'number'
            ? `ML Score: ${chosenOptimal.mlScore.toFixed(4)} | حجم/ریسک: ${optimalRatio}`
            : `حجم/ریسک: ${optimalRatio}`;

        addServerScannerLog(
          'info',
          `🎯 تایم‌فریم ${currentTf}: اسکن ${analyzedCount} نماد معتبر (از ${scannedCount} مورد) در مدت ${tfDurationStr} تمام شد و ${tfCandidateSignals.length} فرصت یافت شد: [${descList}]. منتخب: ${chosenOptimal.symbol.toUpperCase()} (${optimalHighlight})`,
          undefined,
          currentTf
        );

        // Attempt order execution for candidates in this timeframe
        for (let candIdx = 0; candIdx < tfCandidateSignals.length; candIdx++) {
          if (manualStopRequested || scanEpoch !== myEpoch || (!forceAllTimeframes && !serverScannerState.isRunning)) {
            break;
          }
          // Enforce per-timeframe capacity cap
          const currentTfOpen = tfOpenCountMap.get(currentTf) || 0;
          if (!allowMultiplePerTimeframe && currentTfOpen >= 1) {
            break;
          }
          if (allowMultiplePerTimeframe && maxTradesPerTimeframe > 0 && currentTfOpen >= maxTradesPerTimeframe) {
            addServerScannerLog(
              'info',
              `🔒 [${currentTf}] سقف ${maxTradesPerTimeframe} معامله همزمان در این تایم‌فریم تکمیل شد.`,
              undefined,
              currentTf
            );
            break;
          }

          const chosen = tfCandidateSignals[candIdx];
          const xtSymbol = toXtSymbol(chosen.symbol);
          const cleanSymNorm = xtSymbol.toLowerCase().replace(/[-_]/g, '');

          // Concurrency safety: check if another parallel timeframe already holds or is submitting this coin
          if (activePositionSymbols.has(cleanSymNorm) || inFlightOrderSymbols.has(cleanSymNorm)) {
            continue;
          }

          if (isSinglePositionMode) {
            if (isGlobalPositionSlotTaken || isPlacingGlobalOrder) {
              addServerScannerLog(
                'info',
                `🔒 [${currentTf}] سفارش همزمان برای ${chosen.symbol.toUpperCase()} در تایم‌فریم دیگر ثبت/در جریان است (تک‌پوزیشن).`,
                chosen.symbol,
                currentTf
              );
              break;
            }
            isPlacingGlobalOrder = true; // Claim synchronously before any await
          }
          inFlightOrderSymbols.add(cleanSymNorm);

          try {
          if (cfg.exchange === 'xt' && unsupportedOpenApiXtSymbols.has(xtSymbol)) {
            continue;
          }

          if (remainingFreeBalance < chosen.requiredMargin) {
            addServerScannerLog(
              'warning',
              `⚠️ [${currentTf}] موجودی آزاد ناکافی برای ${chosen.symbol.toUpperCase()}: مارجین ${chosen.requiredMargin}$ > موجودی آزاد ${remainingFreeBalance.toFixed(2)}$`,
              chosen.symbol,
              currentTf
            );
            continue;
          }

          const chosenRatio = (chosen.positionToRiskRatio !== undefined && chosen.positionToRiskRatio > 0)
            ? chosen.positionToRiskRatio
            : (chosen.riskUsdt > 0 ? +(chosen.notionalUsdt / chosen.riskUsdt).toFixed(1) : 0);

          const isLiveMlExec = cfg.strategyId === 'strategy_4_ml_zigzag';
          const selectionNote =
            isLiveMlExec && typeof chosen.mlScore === 'number'
              ? `با بالاترین امتیاز هوش مصنوعی (ML Score: ${chosen.mlScore.toFixed(4)} | نسبت حجم/ریسک: ${chosenRatio})`
              : `با کمترین نسبت حجم/ریسک (${chosenRatio})`;

          const aceSignalTag = chosen.aceTargetPrice
            ? ` [پیوت نقدینگی ${chosen.aceTargetLabel || 'A/C/E'} • R:R 1:${Number(chosen.riskReward || 0).toFixed(2)}]`
            : (isLiveMlExec ? ` [R:R ثابت 1:${Number(chosen.riskReward || 1.6).toFixed(2)}]` : '');

          addServerScannerLog(
            'trade',
            `⚡ [${currentTf}] سیگنال برگزیده ${chosen.posSide} برای ${chosen.symbol.toUpperCase()} ${selectionNote} انتخاب شد. حجم: ${chosen.contractQty} (ارزش: $${chosen.notionalUsdt} | ریسک SL: $${chosen.riskUsdt} | اهرم: ${chosen.maxLeverage}x | مارجین: $${chosen.requiredMargin}) | استاپ: ${chosen.stopLoss} | تارگت: ${chosen.takeProfit}${aceSignalTag}`,
            chosen.symbol,
            currentTf
          );

          if (cfg.isLiveExecution && cfg.exchange === 'xt') {
            addServerScannerLog('info', `🚀 در حال ارسال سفارش زنده فیوچرز به XT برای ${xtSymbol.toUpperCase()} در تایم‌فریم ${currentTf}...`, chosen.symbol, currentTf);

            const symMeta = getXtSymbolMeta(xtSymbol);
            const activeMlForExec = isLiveMlExec ? getActiveMlModel() : null;
            const activeMlRR = activeMlForExec
              ? (activeMlForExec.targetRR && activeMlForExec.targetRR > 0
                  ? activeMlForExec.targetRR
                  : (activeMlForExec.slAtrMult > 0 && activeMlForExec.tpAtrMult > 0
                      ? Number((activeMlForExec.tpAtrMult / activeMlForExec.slAtrMult).toFixed(2))
                      : 1.5))
              : 0;
            const targetRR = isLiveMlExec
              ? (Number(chosen.riskReward) > 0 ? Number(chosen.riskReward) : activeMlRR)
              : (cfg.riskRewardRatio && cfg.riskRewardRatio > 0 ? cfg.riskRewardRatio : 2.0);

            let livePrice = chosen.curPrice;
            try {
              const tickerRes = await fetch(`https://${XT_FAPI_HOST}/future/market/v1/public/q/ticker?symbol=${xtSymbol}`);
              const tickerData = await tickerRes.json();
              if (tickerData?.result?.c) {
                const p = parseFloat(tickerData.result.c);
                if (p > 0) livePrice = p;
              }
            } catch {}

            const isLimitOrderSignal = chosen.orderType === 'LIMIT' && (chosen.limitEntryPrice || chosen.curPrice) > 0;
            const targetLimitPrice = isLimitOrderSignal
              ? quantizeXtPrice(chosen.limitEntryPrice || chosen.curPrice, symMeta)
              : livePrice;

            // Calculate exact Stop Loss and verify SL Breach, Chase Guard, and Capped TP Parity
            const rawStopLoss = chosen.stopLoss;
            const finalStopLoss = quantizeXtPrice(rawStopLoss, symMeta);

            if (chosen.posSide === 'LONG' ? livePrice <= finalStopLoss : livePrice >= finalStopLoss) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog(
                'warning',
                `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: قیمت لحظه‌ای (${livePrice}) از حد ضرر (${finalStopLoss}) عبور کرده است.`,
                chosen.symbol,
                currentTf
              );
              continue;
            }

            const execEntryPrice = isLimitOrderSignal ? targetLimitPrice : livePrice;
            const liveStopDist = Math.abs(execEntryPrice - finalStopLoss);
            if (liveStopDist <= 0) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog('warning', `⚠️ رد سیگنال ${chosen.symbol.toUpperCase()}: فاصله استاپ تا قیمت ورود صفر است.`, chosen.symbol, currentTf);
              continue;
            }

            if (!isLimitOrderSignal) {
              const refEntry = chosen.signalEntryPrice && chosen.signalEntryPrice > 0 ? chosen.signalEntryPrice : chosen.curPrice;
              const refStopDist = chosen.signalStopDist && chosen.signalStopDist > 0 ? chosen.signalStopDist : Math.abs(refEntry - rawStopLoss);
              if (refStopDist > 0 && liveStopDist > refStopDist * 1.25) {
                if (isSinglePositionMode) isPlacingGlobalOrder = false;
                addServerScannerLog(
                  'warning',
                  `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: فاصله استاپ لحظه‌ای (${((liveStopDist / refStopDist) * 100).toFixed(0)}%) بیش از ۲۵٪ کشیده شده (Chase Guard).`,
                  chosen.symbol,
                  currentTf
                );
                continue;
              }

              if (chosen.signalTakeProfit && chosen.signalTakeProfit > 0) {
                const refTpDist = Math.abs(chosen.signalTakeProfit - refEntry);
                const liveProgress = refTpDist > 0
                  ? (chosen.posSide === 'LONG' ? (livePrice - refEntry) / refTpDist : (refEntry - livePrice) / refTpDist)
                  : 0;
                if (liveProgress >= 0.35) {
                  if (isSinglePositionMode) isPlacingGlobalOrder = false;
                  addServerScannerLog(
                    'warning',
                    `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: ${(liveProgress * 100).toFixed(0)}% از مسیر تارگت قبلاً طی شده است (Chase Guard).`,
                    chosen.symbol,
                    currentTf
                  );
                  continue;
                }
              }
            }

            // Pin TP directly to structural A/C/E liquidity pivot price when matched (v11); otherwise preserve exact fixed R:R (v10 / fallback)
            const isAcePivotTarget =
              isLiveMlExec &&
              typeof chosen.aceTargetPrice === 'number' &&
              chosen.aceTargetPrice > 0 &&
              (chosen.posSide === 'LONG' ? chosen.aceTargetPrice > execEntryPrice : chosen.aceTargetPrice < execEntryPrice);

            const rawTakeProfit = isAcePivotTarget
              ? Number(chosen.aceTargetPrice)
              : (chosen.posSide === 'LONG'
                  ? execEntryPrice + liveStopDist * targetRR
                  : execEntryPrice - liveStopDist * targetRR);

            const finalTakeProfit = quantizeXtPrice(rawTakeProfit, symMeta);
            const tpRefPrice = isLimitOrderSignal ? execEntryPrice : livePrice;
            if (chosen.posSide === 'LONG' ? finalTakeProfit <= tpRefPrice : finalTakeProfit >= tpRefPrice) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog('warning', `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: ${isLimitOrderSignal ? 'تارگت نامعتبر نسبت به قیمت لیمیت' : 'قیمت لحظه‌ای از تارگت عبور کرده است'}.`, chosen.symbol, currentTf);
              continue;
            }
            const effectiveOrderRR = liveStopDist > 0
              ? Number((Math.abs(finalTakeProfit - execEntryPrice) / liveStopDist).toFixed(4))
              : targetRR;

            const targetRiskUsdt = cfg.riskMode === 'fixed' && cfg.riskAmountFixed && cfg.riskAmountFixed > 0
              ? cfg.riskAmountFixed
              : (availableBalance * ((cfg.riskPercent || 1) / 100));

            const entryFeeRate = (cfg.entryCommissionPercent ?? 0.06) / 100;
            const exitFeeRate = (cfg.exitCommissionPercent ?? 0.06) / 100;
            const sizingPriceRef = isLimitOrderSignal
              ? (chosen.posSide === 'LONG' ? Math.min(targetLimitPrice, livePrice) : Math.max(targetLimitPrice, livePrice))
              : livePrice;

            const xtSizing = calculateXtRiskBudgetedOrder({
              riskBudget: targetRiskUsdt,
              entryPrice: sizingPriceRef,
              stopLoss: finalStopLoss,
              symbol: xtSymbol,
              contractSize: symMeta.contractSize,
              minNotional: symMeta.minNotional,
              entryFeeRate,
              exitFeeRate,
              slSlippageRate: (cfg.slSlippagePercent ?? 0.04) / 100,
              pricePrecision: symMeta.pricePrecision,
            });

            if (xtSizing.contractQty <= 0) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog(
                'warning',
                `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: زیان استاپ ۱ قرارداد (${xtSizing.lossPerContract}$) از سقف ریسک (${targetRiskUsdt}$) بیشتر است. سفارش ارسال نشد.`,
                chosen.symbol,
                currentTf
              );
              continue;
            }

            // Re-verify maxPositionToRiskRatio at live execution price (prevents tight-stop outlier fills like 1500x ratio)
            const liveMaxRatio = cfg.maxPositionToRiskRatio ?? 300;
            const livePosToRisk = targetRiskUsdt > 0 ? xtSizing.nominalUsdt / targetRiskUsdt : 0;
            if (liveMaxRatio > 0 && livePosToRisk > liveMaxRatio) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog(
                'warning',
                `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}] در قیمت ورود: نسبت حجم/ریسک (${livePosToRisk.toFixed(1)}×) از سقف مجاز (${liveMaxRatio}×) عبور کرد.`,
                chosen.symbol,
                currentTf
              );
              continue;
            }

            const orderQty = xtSizing.contractQty;
            const liveRequiredMargin = chosen.maxLeverage > 0 ? xtSizing.nominalUsdt / chosen.maxLeverage : xtSizing.nominalUsdt;
            if (remainingFreeBalance < liveRequiredMargin) {
              if (isSinglePositionMode) isPlacingGlobalOrder = false;
              addServerScannerLog(
                'warning',
                `⚠️ [${currentTf}] مارجین آزاد حساب ناکافی است برای ${chosen.symbol.toUpperCase()}: مارجین موردنیاز ${liveRequiredMargin.toFixed(2)}$ > موجودی آزاد ${remainingFreeBalance.toFixed(2)}$ (سفارش ارسال نشد).`,
                chosen.symbol,
                currentTf
              );
              continue;
            }

            // Guard against extreme adverse funding traps (e.g. 1h funding intervals draining -0.5%..-2%/hr against a SHORT)
            try {
              const frCtrl = new AbortController();
              const frTimer = setTimeout(() => frCtrl.abort(), 2500);
              const frRes = await fetch(`https://${XT_FAPI_HOST}/future/market/v1/public/q/funding-rate?symbol=${xtSymbol}`, { signal: frCtrl.signal });
              clearTimeout(frTimer);
              const frData: any = await frRes.json().catch(() => null);
              const frRaw = Number(frData?.result?.fundingRate);
              const frIntervalH = Math.max(1, Number(frData?.result?.collectionInternal || 8));
              if (Number.isFinite(frRaw) && frRaw !== 0) {
                const adverseRate = chosen.posSide === 'SHORT'
                  ? (frRaw < 0 ? Math.abs(frRaw) : 0)
                  : (frRaw > 0 ? frRaw : 0);
                if (adverseRate > 0) {
                  const adverseRatePer8h = adverseRate * (8 / frIntervalH);
                  const estFunding8hUsdt = xtSizing.nominalUsdt * adverseRatePer8h;
                  if (adverseRatePer8h >= 0.004 || (targetRiskUsdt > 0 && estFunding8hUsdt > targetRiskUsdt * 0.15)) {
                    if (isSinglePositionMode) isPlacingGlobalOrder = false;
                    addServerScannerLog(
                      'warning',
                      `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}] به دلیل فاندینگ‌ریت سنگین علیه جهت ${chosen.posSide}: نرخ ${(frRaw * 100).toFixed(3)}% هر ${frIntervalH} ساعت (~$${estFunding8hUsdt.toFixed(2)} در ۸ ساعت > سقف مجاز ریسک فاندینگ).`,
                      chosen.symbol,
                      currentTf
                    );
                    continue;
                  }
                }
              }
            } catch {}

            // Cross-instance distributed lock + fresh pre-order duplicate guard (prevents 2 server instances from double-entering the same trade)
            let orderLockClient: any = null;
            let hasOrderAdvisoryLock = false;
            const ORDER_LOCK_KEY = 748291041;
            try {
              try {
                const dbReadyForLock = await ensureDatabaseInitialized();
                if (dbReadyForLock.success) {
                  orderLockClient = await pool.connect();
                  for (let lockTry = 0; lockTry < 8; lockTry++) {
                    const lr = await orderLockClient.query(`SELECT pg_try_advisory_lock($1) AS locked`, [ORDER_LOCK_KEY]);
                    if (lr?.rows?.[0]?.locked) {
                      hasOrderAdvisoryLock = true;
                      break;
                    }
                    await sleep(450);
                  }
                  if (!hasOrderAdvisoryLock) {
                    if (isSinglePositionMode) isPlacingGlobalOrder = false;
                    addServerScannerLog(
                      'warning',
                      `🔒 رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: یک نمونه دیگر از سرور در حال ثبت سفارش همزمان است (قفل ضدسفارش تکراری).`,
                      chosen.symbol,
                      currentTf
                    );
                    continue;
                  }
                }
              } catch {}

              // Fresh real-time verification on XT exchange & PostgreSQL immediately before order creation
              let blockedByDuplicate = false;
              let duplicateReason = '';
              try {
                const freshPosRes = await requestXtApi('GET', '/future/user/v1/position/list', 'application/x-www-form-urlencoded');
                const freshRawList = Array.isArray(freshPosRes?.result)
                  ? freshPosRes.result
                  : (Array.isArray(freshPosRes?.result?.items) ? freshPosRes.result.items : []);
                const freshOpenXt = freshRawList.filter(
                  (p: any) => parsePositiveNum(p.positionSize, p.holdAmount, p.availableCloseSize, p.amount) > 0
                );
                const sameSymOpen = freshOpenXt.find(
                  (p: any) => String(p.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSymNorm
                );
                if (sameSymOpen) {
                  blockedByDuplicate = true;
                  duplicateReason = `پوزیشن باز ${xtSymbol.toUpperCase()} همین الان در صرافی XT وجود دارد (جلوگیری از دو برابر شدن حجم).`;
                } else if (isSinglePositionMode && freshOpenXt.length > 0) {
                  blockedByDuplicate = true;
                  const openSyms = freshOpenXt.map((p: any) => String(p.symbol || '').toUpperCase()).join('، ');
                  duplicateReason = `حالت تک‌پوزیشن فعال است و هم‌اکنون پوزیشن باز (${openSyms}) در صرافی XT ثبت شده است.`;
                }
              } catch {}

              if (!blockedByDuplicate && orderLockClient) {
                try {
                  const recentDbRes = await orderLockClient.query(
                    `SELECT id, symbol, timeframe, status, created_at
                     FROM live_trades
                     WHERE exchange = 'xt'
                       AND (status = 'ACTIVE' OR created_at >= NOW() - INTERVAL '120 seconds')
                     ORDER BY created_at DESC
                     LIMIT 25`
                  );
                  const recentRows = recentDbRes?.rows || [];
                  const sameSymDb = recentRows.find(
                    (r: any) => String(r.symbol || '').toLowerCase().replace(/[-_]/g, '') === cleanSymNorm
                  );
                  if (sameSymDb) {
                    blockedByDuplicate = true;
                    duplicateReason = `سفارش اخیر/فعال برای ${xtSymbol.toUpperCase()} قبلاً در دیتابیس ثبت شده است (${sameSymDb.id}).`;
                  } else if (isSinglePositionMode && recentRows.length > 0) {
                    blockedByDuplicate = true;
                    duplicateReason = `در حالت تک‌پوزیشن، سفارش اخیر/فعال (${String(recentRows[0].symbol || '').toUpperCase()}) همین الان توسط نمونه دیگری ثبت شده است.`;
                  } else if (!allowMultiplePerTimeframe && recentRows.some((r: any) => r.status === 'ACTIVE' && r.timeframe === currentTf)) {
                    blockedByDuplicate = true;
                    duplicateReason = `تایم‌فریم ${currentTf} هم‌اکنون دارای معامله فعال در دیتابیس است.`;
                  }
                } catch {}
              }

              if (blockedByDuplicate) {
                if (isSinglePositionMode) {
                  isGlobalPositionSlotTaken = true;
                  isPlacingGlobalOrder = false;
                }
                activePositionSymbols.add(cleanSymNorm);
                addServerScannerLog(
                  'warning',
                  `⛔ جلوگیری از سفارش تکراری ${chosen.symbol.toUpperCase()} [${currentTf}]: ${duplicateReason}`,
                  chosen.symbol,
                  currentTf
                );
                if (isSinglePositionMode) break;
                continue;
              }

              // Adjust leverage on XT first
              try {
                await requestXtApi('POST', '/future/user/v1/position/adjust-leverage', 'application/json', {
                  symbol: xtSymbol,
                  leverage: chosen.maxLeverage,
                  positionSide: chosen.posSide,
                });
              } catch {}

              let validTriggerProfitPrice: number | undefined = undefined;
              let validTriggerStopPrice: number | undefined = undefined;

              if (chosen.posSide === 'LONG') {
                const tpFloor = isLimitOrderSignal ? execEntryPrice : Math.max(livePrice, execEntryPrice);
                if (finalTakeProfit > tpFloor) validTriggerProfitPrice = finalTakeProfit;
                if (finalStopLoss < Math.min(livePrice, execEntryPrice) && finalStopLoss > 0) validTriggerStopPrice = finalStopLoss;
              } else {
                const tpCeil = isLimitOrderSignal ? execEntryPrice : Math.min(livePrice, execEntryPrice);
                if (finalTakeProfit < tpCeil && finalTakeProfit > 0) validTriggerProfitPrice = finalTakeProfit;
                if (finalStopLoss > Math.max(livePrice, execEntryPrice)) validTriggerStopPrice = finalStopLoss;
              }

              if (!validTriggerStopPrice) {
                if (isSinglePositionMode) isPlacingGlobalOrder = false;
                addServerScannerLog('warning', `⛔ رد سیگنال ${chosen.symbol.toUpperCase()} [${currentTf}]: تریگر استاپ معتبر نبود (جلوگیری از سفارش بدون SL).`, chosen.symbol, currentTf);
                continue;
              }

              const orderPayload: any = {
                symbol: xtSymbol,
                orderSide: chosen.side,
                orderType: isLimitOrderSignal ? 'LIMIT' : 'MARKET',
                positionSide: chosen.posSide,
                origQty: orderQty,
                triggerStopPrice: validTriggerStopPrice,
              };
              if (isLimitOrderSignal) {
                orderPayload.price = targetLimitPrice;
                orderPayload.timeInForce = 'GTC';
              }
              if (validTriggerProfitPrice) orderPayload.triggerProfitPrice = validTriggerProfitPrice;

              const activeMlAtOrder = cfg.strategyId === 'strategy_4_ml_zigzag' ? getActiveMlModel() : null;
              const mlSnapshot = activeMlAtOrder
                ? {
                    modelId: activeMlAtOrder.id,
                    modelName: activeMlAtOrder.name,
                    version: activeMlAtOrder.version,
                    timeStopCandles: activeMlAtOrder.timeStopCandles || 144,
                    beTriggerR: activeMlAtOrder.beTriggerR ?? 0,
                    beLockR: activeMlAtOrder.beLockR ?? 0,
                    targetRR: effectiveOrderRR,
                    minSlPct: activeMlAtOrder.minSlPct ?? 3.0,
                    useAceLiquidityTarget: isAcePivotTarget,
                    aceTargetLabel: isAcePivotTarget ? chosen.aceTargetLabel : undefined,
                    aceTargetPrice: isAcePivotTarget ? finalTakeProfit : undefined,
                  }
                : null;

              const execRecord: any = {
                id: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                timestamp: Date.now(),
                time: new Date().toISOString(),
                timeFa: new Date().toLocaleTimeString('fa-IR'),
                symbol: xtSymbol,
                timeframe: currentTf,
                strategyName: cfg.strategyId,
                mlSnapshot,
                side: chosen.side,
                posSide: chosen.posSide,
                orderType: orderPayload.orderType,
                contractQty: orderQty,
                contractSize: xtSizing.contractSize,
                coinQty: xtSizing.effectiveCoinQty,
                nominalUsdt: xtSizing.nominalUsdt,
                curPrice: execEntryPrice,
                stopLoss: finalStopLoss,
                takeProfit: finalTakeProfit,
                riskReward: effectiveOrderRR,
                targetRiskUsdt,
                actualLossAtSL: xtSizing.actualLossAtSL,
                positionToRiskRatio: parseFloat(livePosToRisk.toFixed(2)),
                payload: orderPayload,
              };

              try {
                const orderRes = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', orderPayload);

                if (orderRes && orderRes.returnCode !== 0 && (orderPayload.triggerProfitPrice || orderPayload.triggerStopPrice)) {
                  const errMsg = (orderRes.msgInfo || orderRes.msg || '').toLowerCase();
                  if (errMsg.includes('triger') || errMsg.includes('trigger') || errMsg.includes('stop') || errMsg.includes('price')) {
                    addServerScannerLog('warning', `⛔ صرافی XT قیمت تریگر استاپ/تارگت را رد کرد (${errMsg}). برای حفظ حد ضرر، سفارش بدون SL ارسال نشد.`, chosen.symbol, currentTf);
                  }
                }

                execRecord.response = orderRes;

                const errMsg = (orderRes?.msgInfo || orderRes?.msg || orderRes?.error?.msg || '').toLowerCase();
                const isOpenApiError = errMsg.includes('openapi') || errMsg.includes('not support') || errMsg.includes('trading pair') || orderRes?.returnCode === 10005 || orderRes?.returnCode === 10004;

                if (orderRes && orderRes.returnCode !== 0 && isOpenApiError) {
                  if (isSinglePositionMode) isPlacingGlobalOrder = false;
                  unsupportedOpenApiXtSymbols.add(xtSymbol);
                  serverScannerState.executionLogs = [execRecord, ...serverScannerState.executionLogs].slice(0, 100);
                  addServerScannerLog(
                    'warning',
                    `⚠️ جفت‌ارز ${chosen.symbol.toUpperCase()} در صرافی XT برای معاملات خودکار API فعال نیست. انتقال به لیست سیاه و سوئیچ به سیگنال بعدی...`,
                    chosen.symbol,
                    currentTf
                  );
                  continue;
                }

                if (orderRes && orderRes.returnCode === 0) {
                  const orderId = orderRes.result?.orderId || (typeof orderRes.result === 'string' || typeof orderRes.result === 'number' ? String(orderRes.result) : 'ثبت شد');
                  let recordedEntryPrice = execEntryPrice;
                  let recordedTakeProfit = finalTakeProfit;
                  let recordedRR = effectiveOrderRR;

                  // Post-fill precision sync for MARKET orders:
                  // - Fixed R:R (v10 / fallback): adjust TP on XT if actual fill price drifted due to spread/slippage
                  // - Structural A/C/E Liquidity Pivot (v11/v12): keep TP pinned at exact pivot price and calibrate realized R:R for Breakeven Guardian
                  if (!isLimitOrderSignal) {
                    try {
                      await sleep(450);
                      const [posCheckRes, profitCheckRes] = await Promise.all([
                        requestXtApi('GET', '/future/user/v1/position/list', 'application/x-www-form-urlencoded', { symbol: xtSymbol }).catch(() => null),
                        requestXtApi('GET', '/future/trade/v1/entrust/profit-list', 'application/x-www-form-urlencoded', { ps: '20', symbol: xtSymbol }).catch(() => null),
                      ]);
                      const posItems = Array.isArray(posCheckRes?.result) ? posCheckRes.result : [];
                      const openPos = posItems.find(
                        (p: any) =>
                          p.symbol === xtSymbol &&
                          p.positionSide === chosen.posSide &&
                          parsePositiveNum(p.positionSize, p.holdAmount, p.availableCloseSize, p.amount) > 0
                      );
                      const actualFillEntry = openPos ? parseFloat(openPos.entryPrice || openPos.openPrice || '0') : 0;
                      if (actualFillEntry > 0) {
                        recordedEntryPrice = actualFillEntry;
                        execRecord.curPrice = actualFillEntry;
                      }
                      if (
                        validTriggerProfitPrice &&
                        actualFillEntry > 0 &&
                        (chosen.posSide === 'LONG' ? actualFillEntry > finalStopLoss : actualFillEntry < finalStopLoss)
                      ) {
                        const actualSlDist = Math.abs(actualFillEntry - finalStopLoss);
                        if (isAcePivotTarget) {
                          // Keep structural A/C/E liquidity pivot TP untouched; update recorded R:R from actual fill price so Breakeven Guardian stays exact
                          if (actualSlDist > 0) {
                            const realizedAceRR = Number((Math.abs(recordedTakeProfit - actualFillEntry) / actualSlDist).toFixed(4));
                            if (realizedAceRR > 0) {
                              recordedRR = realizedAceRR;
                              execRecord.riskReward = realizedAceRR;
                              if (mlSnapshot) mlSnapshot.targetRR = realizedAceRR;
                            }
                          }
                        } else {
                          const syncedTp = quantizeXtPrice(
                            chosen.posSide === 'LONG'
                              ? actualFillEntry + actualSlDist * targetRR
                              : actualFillEntry - actualSlDist * targetRR,
                            symMeta
                          );
                          const isTpValid = chosen.posSide === 'LONG' ? syncedTp > actualFillEntry : syncedTp < actualFillEntry;
                          if (isTpValid && Math.abs(syncedTp - finalTakeProfit) > 0) {
                            const profItems = Array.isArray(profitCheckRes?.result?.items) ? profitCheckRes.result.items : [];
                            const activeProfit = profItems.find(
                              (p: any) =>
                                p.symbol === xtSymbol &&
                                p.positionSide === chosen.posSide &&
                                p.state !== 'PLATFORM_REVOCATION' &&
                                p.state !== 'TRIGGERED' &&
                                p.state !== 'CANCELED' &&
                                p.state !== 'REVOKED'
                            );
                            if (activeProfit?.profitId) {
                              const updRes = await requestXtApi('POST', '/future/trade/v1/entrust/update-profit-stop', 'application/json', {
                                profitId: activeProfit.profitId,
                                triggerProfitPrice: syncedTp,
                                triggerStopPrice: finalStopLoss,
                              });
                              if (updRes && updRes.returnCode === 0) {
                                recordedTakeProfit = syncedTp;
                                recordedRR = targetRR;
                                execRecord.takeProfit = syncedTp;
                                execRecord.riskReward = targetRR;
                                if (mlSnapshot) mlSnapshot.targetRR = targetRR;
                                addServerScannerLog(
                                  'info',
                                  `🎯 همگام‌سازی دقیق تارگت ${xtSymbol.toUpperCase()} پس از لغزش مارکت: ورود واقعی ${actualFillEntry} | تارگت اصلاح‌شده ${syncedTp} (R:R دقیق 1:${targetRR})`,
                                  chosen.symbol,
                                  currentTf
                                );
                              }
                            }
                          }
                        }
                      }
                    } catch {}
                  }

                  execRecord.status = 'SUCCESS';
                  execRecord.orderId = orderId;
                  serverScannerState.executionLogs = [execRecord, ...serverScannerState.executionLogs].slice(0, 100);
                  const orderKindLabel = isLimitOrderSignal
                    ? `لیمیت (LIMIT در ${recordedEntryPrice} | انقضا: ${cfg.maxCandlesToEnter || 100} کندل)`
                    : `مارکت (MARKET در ${recordedEntryPrice})`;
                  const tpSourceNote = isAcePivotTarget
                    ? ` [پیوت نقدینگی ${chosen.aceTargetLabel || 'A/C/E'}]`
                    : (isLiveMlExec ? ' [R:R ثابت]' : '');
                  addServerScannerLog(
                    'success',
                    `✅ سفارش زنده فیوچرز (${orderKindLabel}) در تایم‌فریم ${currentTf} با موفقیت در صرافی XT ثبت شد (Order ID: ${orderId}) | حجم: ${orderQty} قرارداد (${xtSizing.effectiveCoinQty} واحد، ارزش: $${xtSizing.nominalUsdt}) | استاپ: ${finalStopLoss} | تارگت: ${recordedTakeProfit}${tpSourceNote} | نسبت R:R: 1:${Number(recordedRR).toFixed(2)}`,
                    chosen.symbol,
                    currentTf
                  );

                  // 🌟 Store Order ID, Timeframe, and exact Risk:Reward in PostgreSQL database!
                  await recordLiveTradeInDb({
                    id: execRecord.id,
                    orderId: String(orderId),
                    userId: cfg.userId || 'amir',
                    exchange: cfg.exchange,
                    symbol: xtSymbol,
                    timeframe: currentTf,
                    side: chosen.side,
                    posSide: chosen.posSide,
                    price: recordedEntryPrice,
                    amount: orderQty,
                    status: 'ACTIVE',
                    stopLoss: finalStopLoss,
                    takeProfit: recordedTakeProfit,
                    riskReward: recordedRR,
                    strategyName: cfg.strategyId,
                    payloadJson: JSON.stringify(mlSnapshot ? { ...orderPayload, _mlMeta: mlSnapshot } : orderPayload),
                    responseJson: JSON.stringify(orderRes),
                  });

                  // Register this timeframe and coin as occupied so no duplicate trades open
                  pushActiveTfTrade(currentTf, { symbol: xtSymbol, order_id: orderId, timeframe: currentTf });
                  tfOpenCountMap.set(currentTf, (tfOpenCountMap.get(currentTf) || 0) + 1);
                  activePositionSymbols.add(cleanSymNorm);
                  remainingFreeBalance = Math.max(0, remainingFreeBalance - chosen.requiredMargin);
                  if (isSinglePositionMode) {
                    isGlobalPositionSlotTaken = true;
                    isPlacingGlobalOrder = false;
                    break;
                  }
                  if (!allowMultiplePerTimeframe || (maxTradesPerTimeframe > 0 && (tfOpenCountMap.get(currentTf) || 0) >= maxTradesPerTimeframe)) {
                    break;
                  }
                } else {
                  if (isSinglePositionMode) isPlacingGlobalOrder = false;
                  execRecord.status = 'FAILED';
                  const errDetail = orderRes?.error?.code
                    ? `${orderRes.error.code}${orderRes.error.msg ? ': ' + orderRes.error.msg : ''}`
                    : (orderRes?.msgInfo || orderRes?.msg || JSON.stringify(orderRes));
                  execRecord.error = errDetail;
                  serverScannerState.executionLogs = [execRecord, ...serverScannerState.executionLogs].slice(0, 100);
                  addServerScannerLog('error', `❌ خطای صرافی XT در ثبت سفارش (${xtSymbol}) [${currentTf}]: ${errDetail}`, chosen.symbol, currentTf);
                }
              } catch (orderErr: any) {
                if (isSinglePositionMode) isPlacingGlobalOrder = false;
                execRecord.status = 'FAILED';
                execRecord.error = orderErr.message;
                serverScannerState.executionLogs = [execRecord, ...serverScannerState.executionLogs].slice(0, 100);
                addServerScannerLog('error', `❌ استثنای شبکه در ارسال سفارش به صرافی XT: ${orderErr.message}`, chosen.symbol, currentTf);
              }
            } finally {
              if (orderLockClient) {
                if (hasOrderAdvisoryLock) {
                  try {
                    await orderLockClient.query(`SELECT pg_advisory_unlock($1)`, [ORDER_LOCK_KEY]);
                  } catch {}
                }
                try {
                  orderLockClient.release();
                } catch {}
              }
            }
          } else if (cfg.isLiveExecution && cfg.exchange === 'binance') {
            addServerScannerLog('info', `🚀 سفارش بایننس لایو برای ${chosen.symbol} در تایم‌فریم ${currentTf} محاسبه شد.`, chosen.symbol, currentTf);
            pushActiveTfTrade(currentTf, { symbol: chosen.symbol, timeframe: currentTf });
            tfOpenCountMap.set(currentTf, (tfOpenCountMap.get(currentTf) || 0) + 1);
            activePositionSymbols.add(cleanSymNorm);
            remainingFreeBalance = Math.max(0, remainingFreeBalance - chosen.requiredMargin);
            if (isSinglePositionMode) {
              isGlobalPositionSlotTaken = true;
              isPlacingGlobalOrder = false;
              break;
            }
            if (!allowMultiplePerTimeframe || (maxTradesPerTimeframe > 0 && (tfOpenCountMap.get(currentTf) || 0) >= maxTradesPerTimeframe)) {
              break;
            }
          } else {
            addServerScannerLog('info', `📝 معامله در حالت شبیه‌ساز (Paper Trading) در تایم‌فریم ${currentTf} برای ${chosen.symbol} ثبت شد.`, chosen.symbol, currentTf);
            pushActiveTfTrade(currentTf, { symbol: chosen.symbol, timeframe: currentTf });
            tfOpenCountMap.set(currentTf, (tfOpenCountMap.get(currentTf) || 0) + 1);
            activePositionSymbols.add(cleanSymNorm);
            remainingFreeBalance = Math.max(0, remainingFreeBalance - chosen.requiredMargin);
            if (isSinglePositionMode) {
              isGlobalPositionSlotTaken = true;
              isPlacingGlobalOrder = false;
              break;
            }
            if (!allowMultiplePerTimeframe || (maxTradesPerTimeframe > 0 && (tfOpenCountMap.get(currentTf) || 0) >= maxTradesPerTimeframe)) {
              break;
            }
          }
          } finally {
            inFlightOrderSymbols.delete(cleanSymNorm);
            if (isSinglePositionMode) isPlacingGlobalOrder = false;
          }
        }
      })
    );

    serverScannerState.activeSignals = allDiscoveredSignals;

    const durationMs = Date.now() - startTime;
    const durationFormatted = durationMs >= 60000
      ? `${Math.floor(durationMs / 60000)} دقیقه و ${((durationMs % 60000) / 1000).toFixed(1)} ثانیه`
      : `${(durationMs / 1000).toFixed(1)} ثانیه`;
    const runRoundNum = serverScannerState.totalRunsCount + 1;
    const tfBreakdownStr = targetTimeframes
      .map((tf) => tfCycleSummaryMap.get(tf) || `${tf}: بررسی نشد (۰ نماد)`)
      .join(' | ');

    addServerScannerLog(
      'info',
      `⏱️ چرخه اسکن شماره ${runRoundNum} در مدت ${durationFormatted} به پایان رسید | جزئیات هر تایم‌فریم: [${tfBreakdownStr}]`
    );

    serverScannerState.totalRunsCount++;
    serverScannerState.lastRunAt = new Date().toISOString();
    serverScannerState.nextRunAt = new Date(getNextAlignedBoundaryMs(cfg.intervalMs)).toISOString();
    serverScannerState.lastResult = {
      scannedCount: targetSymbols.length,
      signalsFound: allDiscoveredSignals.length,
      durationMs: Date.now() - startTime,
      chosenSignal: allDiscoveredSignals[0] || null,
      status: 'SUCCESS',
    };
    saveLiveConfigToDisk();
  } catch (error: any) {
    addServerScannerLog('error', `❌ خطای سراسری در چرخه اسکن سرور: ${error.message}`);
  } finally {
    if (activeScanRunId === myRunId) {
      serverScannerState.isScanning = false;
      activeScanPromise = null;
    }
  }
  })();

  activeScanPromise = cyclePromise;
  return cyclePromise;
}

// 7.1 Update and Persist Live Scanner Configuration
app.post('/api/live-scanner/config', async (req, res) => {
  try {
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    const userCfg = req.body?.config || req.body || {};
    const prevIntervalMs = serverScannerState.config.intervalMs;
    const prevTfsKey = JSON.stringify(serverScannerState.config.timeframes || [serverScannerState.config.timeframe]);
    const prevStrategy = serverScannerState.config.strategyId;

    serverScannerState.config = {
      ...serverScannerState.config,
      ...userCfg,
    };

    if (userCfg.timeframes && Array.isArray(userCfg.timeframes) && userCfg.timeframes.length > 0) {
      serverScannerState.config.timeframes = userCfg.timeframes;
      serverScannerState.config.timeframe = userCfg.timeframes[0];
    } else if (userCfg.timeframe) {
      serverScannerState.config.timeframes = [userCfg.timeframe];
    }

    const calculatedInterval = getShortestIntervalMs(serverScannerState.config.timeframes, serverScannerState.config.timeframe);
    if (!userCfg.intervalMs) {
      serverScannerState.config.intervalMs = calculatedInterval;
    }

    const nextTfsKey = JSON.stringify(serverScannerState.config.timeframes || [serverScannerState.config.timeframe]);
    const tfOrStrategyChanged =
      prevTfsKey !== nextTfsKey ||
      prevStrategy !== serverScannerState.config.strategyId ||
      prevIntervalMs !== serverScannerState.config.intervalMs;

    // Immediately persist to disk and PostgreSQL
    saveLiveConfigToDisk();
    await syncLiveConfigToDatabase({
      config: serverScannerState.config,
      isRunning: serverScannerState.isRunning,
      startedAt: serverScannerState.startedAt,
      lastRunAt: serverScannerState.lastRunAt,
      totalRunsCount: serverScannerState.totalRunsCount,
      logs: serverScannerState.logs.slice(0, 100),
      executionLogs: serverScannerState.executionLogs.slice(0, 100),
      updatedAt: new Date().toISOString(),
    });

    // Only reset dedup / timer if schedule/strategy changed and no scan is currently unwinding
    if (tfOrStrategyChanged) {
      lastScannedCandleCloseByTf.clear();
      if (serverScannerState.isRunning && !manualStopRequested && !serverScannerState.isScanning) {
        scheduleNextAlignedScannerRun(serverScannerState.config.intervalMs);
      }
    }

    addServerScannerLog('info', `💾 تنظیمات اسکنر و تایم‌فریم‌های [${(serverScannerState.config.timeframes || [serverScannerState.config.timeframe]).join(', ')}] در دیتابیس و دیسک سرور پایدار شد.`);
    res.json({
      success: true,
      serverTime: Date.now(),
      message: 'Server live scanner config updated and persisted',
      config: serverScannerState.config,
      isRunning: serverScannerState.isRunning,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7.2 Start Live Scanner on Server
app.post('/api/live-scanner/start', async (req, res) => {
  try {
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    // Invalidate any prior stopped loop or pending timer immediately before starting
    scanEpoch += 1;
    const startEpoch = scanEpoch;
    clearServerScannerTimer();
    lastScannedCandleCloseByTf.clear();

    if (activeScanPromise && (manualStopRequested || !serverScannerState.isRunning)) {
      await Promise.race([activeScanPromise.catch(() => {}), sleep(2500)]);
    }

    const userCfg = req.body?.config || {};
    serverScannerState.config = {
      ...serverScannerState.config,
      ...userCfg,
    };

    if (userCfg.timeframes && Array.isArray(userCfg.timeframes) && userCfg.timeframes.length > 0) {
      serverScannerState.config.timeframes = userCfg.timeframes;
      serverScannerState.config.timeframe = userCfg.timeframes[0];
    } else if (userCfg.timeframe) {
      serverScannerState.config.timeframes = [userCfg.timeframe];
    }

    const calculatedInterval = getShortestIntervalMs(serverScannerState.config.timeframes, serverScannerState.config.timeframe);
    if (!userCfg.intervalMs) {
      serverScannerState.config.intervalMs = calculatedInterval;
    }

    manualStopRequested = false;
    hasBootHydratedLiveConfig = true;
    lastDbRunningCheckMs = Date.now();
    serverScannerState.isRunning = true;
    serverScannerState.startedAt = new Date().toISOString();
    serverScannerState.nextRunAt = new Date(getNextAlignedBoundaryMs(serverScannerState.config.intervalMs)).toISOString();

    const tradeModeText = serverScannerState.config.isLiveExecution ? '⚡ معامله زنده صرافی (Real Orders)' : '📝 شبیه‌ساز (Paper Trading)';
    const tfList = (serverScannerState.config.timeframes || [serverScannerState.config.timeframe]).join(', ');
    addServerScannerLog(
      'success',
      `🚀 اتوپایلوت مداوم سرور فعال شد [حالت: ${tradeModeText}]: تایم‌فریم‌های [${tfList}] همگام با بسته شدن کندل هر ${Math.round(serverScannerState.config.intervalMs / 60000)} دقیقه (${serverScannerState.config.symbols.length} ارز). اسکن اول فوراً آغاز شد.`
    );

    // Persist running state authoritatively to disk and PostgreSQL
    saveLiveConfigToDisk();
    await syncLiveConfigToDatabase({
      config: serverScannerState.config,
      isRunning: true,
      startedAt: serverScannerState.startedAt,
      lastRunAt: serverScannerState.lastRunAt,
      totalRunsCount: serverScannerState.totalRunsCount,
      logs: serverScannerState.logs.slice(0, 100),
      executionLogs: serverScannerState.executionLogs.slice(0, 100),
      updatedAt: new Date().toISOString(),
    });

    // Run initial scan immediately, and schedule the next aligned candle-boundary cycle ONLY AFTER it completes
    // so starting near a candle boundary never triggers a self-overlap collision ("اسکن قبلی هنوز در حال اجراست").
    runServerScannerCycle(true)
      .catch((err) => {
        addServerScannerLog('error', `خطا در اجرای اسکن اولیه: ${err.message}`);
      })
      .finally(() => {
        if (serverScannerState.isRunning && !manualStopRequested && scanEpoch === startEpoch) {
          scheduleNextAlignedScannerRun(serverScannerState.config.intervalMs);
        }
      });

    res.json({
      success: true,
      serverTime: Date.now(),
      message: 'Server live scanner started successfully',
      state: getScannerPublicState(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7.3 Get Live Tracked Trades from PostgreSQL
app.get('/api/live-trades', async (req, res) => {
  try {
    const activeTrades = await getActiveLiveTradesFromDb();
    const allTrades = await getAllLiveTradesFromDb(50);
    res.json({
      success: true,
      activeTrades,
      allTrades,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7.4 Stop Live Scanner on Server
app.post('/api/live-scanner/stop', async (_req, res) => {
  try {
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    scanEpoch += 1;
    clearServerScannerTimer();
    lastScannedCandleCloseByTf.clear();
    manualStopRequested = true;
    hasBootHydratedLiveConfig = true;
    serverScannerState.isRunning = false;
    serverScannerState.startedAt = null;
    serverScannerState.nextRunAt = null;
    if (!activeScanPromise) {
      serverScannerState.isScanning = false;
    }

    addServerScannerLog('warning', '⏸️ اتوپایلوت مداوم در پس‌زمینه سرور متوقف گردید.');

    // Persist stopped state authoritatively to disk and PostgreSQL in serialized queue order
    saveLiveConfigToDisk();
    await syncLiveConfigToDatabase({
      config: serverScannerState.config,
      isRunning: false,
      startedAt: null,
      lastRunAt: serverScannerState.lastRunAt,
      totalRunsCount: serverScannerState.totalRunsCount,
      logs: serverScannerState.logs.slice(0, 100),
      executionLogs: serverScannerState.executionLogs.slice(0, 100),
      updatedAt: new Date().toISOString(),
    });

    res.json({
      success: true,
      serverTime: Date.now(),
      message: 'Server live scanner stopped',
      state: getScannerPublicState(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7.4 Get Live Scanner Status from Server
app.get('/api/live-scanner/status', async (_req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store',
  });

  // Always hydrate authoritative state from PostgreSQL before serving cached fallback
  if (!hasBootHydratedLiveConfig) {
    await loadLiveConfigFromDatabase();
  } else if (serverScannerState.isRunning && Date.now() - lastDbRunningCheckMs > 15000) {
    // Wait until DB sync queue settles before cross-checking PostgreSQL for an external stop
    const startedRecently = serverScannerState.startedAt
      ? Date.now() - new Date(serverScannerState.startedAt).getTime() < 15000
      : false;
    if (!startedRecently) {
      lastDbRunningCheckMs = Date.now();
      try {
        const dbCheck = await pool.query('SELECT is_running FROM live_scanner_state WHERE id = $1', ['current']);
        if (dbCheck.rows.length > 0 && dbCheck.rows[0].is_running === false) {
          scanEpoch += 1;
          clearServerScannerTimer();
          manualStopRequested = true;
          serverScannerState.isRunning = false;
          serverScannerState.startedAt = null;
          serverScannerState.nextRunAt = null;
          writeLiveConfigToDiskOnly();
        }
      } catch {}
    }
  }

  res.json({
    success: true,
    serverTime: Date.now(),
    state: getScannerPublicState(),
  });
});

// 7.4.1 Trigger Immediate Manual Scan on Server
app.post('/api/live-scanner/scan-now', async (_req, res) => {
  try {
    if (serverScannerState.isScanning) {
      return res.json({
        success: true,
        message: 'اسکن هم‌اکنون در سرور در حال انجام است...',
        state: getScannerPublicState(),
      });
    }

    manualStopRequested = false;
    addServerScannerLog('info', '🔍 اسکن دستی فوری سرور توسط کاربر درخواست شد.');
    await runServerScannerCycle(true);

    return res.json({
      success: true,
      message: 'اسکن سرور با موفقیت به پایان رسید.',
      state: getScannerPublicState(),
    });
  } catch (err: any) {
    addServerScannerLog('error', `❌ خطا در اجرای اسکن فوری سرور: ${err.message}`);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 7.5 Execute Instant Test Live Trade ($0.10 Risk or Exchange Minimum)
app.post('/api/live-scanner/test-trade', async (req, res) => {
  try {
    const rawSymbol = (req.body?.symbol || 'btc_usdt').toString();
    const xtSymbol = toXtSymbol(rawSymbol);
    const posSide = (req.body?.posSide === 'SHORT' ? 'SHORT' : 'LONG') as 'LONG' | 'SHORT';
    const side = posSide === 'LONG' ? 'BUY' : 'SELL';
    const targetRisk = parseFloat(String(req.body?.riskUsdt || 0.10));

    // 1. Fetch current live market price of the symbol from XT
    let curPrice = 0;
    try {
      const tickerRes = await fetch(`https://${XT_FAPI_HOST}/future/market/v1/public/q/ticker?symbol=${xtSymbol}`);
      const tickerData = await tickerRes.json();
      if (tickerData?.result?.c) {
        curPrice = parseFloat(tickerData.result.c);
      }
    } catch {}

    if (!curPrice || curPrice <= 0) {
      curPrice = xtSymbol.startsWith('btc') ? 81500 : (xtSymbol.startsWith('eth') ? 2500 : 100);
    }

    if (xtSymbolsMetaCache.size === 0) {
      await getXtSymbolsOpenApiMap().catch(() => null);
    }
    const symMeta = getXtSymbolMeta(xtSymbol);
    const targetRR = parseFloat(String(req.body?.riskRewardRatio || serverScannerState.config.riskRewardRatio || 2.0));

    // 2. Exact SL (0.4% distance) and TP strictly according to configured targetRR, snapped to minStepPrice
    const slDistance = curPrice * 0.004;
    const tpDistance = slDistance * targetRR;

    const stopLoss = quantizeXtPrice(
      posSide === 'LONG' ? curPrice - slDistance : curPrice + slDistance,
      symMeta
    );
    const takeProfit = quantizeXtPrice(
      posSide === 'LONG' ? curPrice + tpDistance : curPrice - tpDistance,
      symMeta
    );

    // 3. Calculate minimum allowable contracts for XT (ensuring >= minNotional)
    const xtSizing = calculateXtContractQuantity(0, curPrice, xtSymbol, symMeta.minNotional);
    const contractQty = xtSizing.contractQty;

    // 4. Build order payload with validated trigger prices
    const orderPayload: any = {
      symbol: xtSymbol,
      orderSide: side,
      orderType: 'MARKET',
      positionSide: posSide,
      origQty: contractQty,
    };

    if (takeProfit && ((posSide === 'LONG' && takeProfit > curPrice) || (posSide === 'SHORT' && takeProfit < curPrice))) {
      orderPayload.triggerProfitPrice = takeProfit;
    }
    if (stopLoss && ((posSide === 'LONG' && stopLoss < curPrice) || (posSide === 'SHORT' && stopLoss > curPrice))) {
      orderPayload.triggerStopPrice = stopLoss;
    }

    addServerScannerLog('info', `🧪 در حال ارسال معامله آزمایشی زنده به XT (${xtSymbol.toUpperCase()} | ${contractQty} قرارداد)...`, xtSymbol);

    // 5. Send order to XT API with automatic trigger price fallback
    let orderRes = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', orderPayload);

    if (orderRes && orderRes.returnCode !== 0 && (orderPayload.triggerProfitPrice || orderPayload.triggerStopPrice)) {
      const errMsg = (orderRes.msgInfo || orderRes.msg || '').toLowerCase();
      if (errMsg.includes('triger') || errMsg.includes('trigger') || errMsg.includes('stop') || errMsg.includes('price')) {
        addServerScannerLog('warning', `⚠️ صرافی XT قیمت تریگر تست را رد کرد (${errMsg}). ارسال مجدد بدون تریگر به عنوان مارکت ساده...`, xtSymbol);
        delete orderPayload.triggerProfitPrice;
        delete orderPayload.triggerStopPrice;
        orderRes = await requestXtApi('POST', '/future/trade/v1/order/create', 'application/json', orderPayload);
      }
    }

    const execRecord: any = {
      id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      time: new Date().toISOString(),
      timeFa: new Date().toLocaleTimeString('fa-IR'),
      symbol: xtSymbol,
      timeframe: req.body?.timeframe || serverScannerState.config.timeframe || '5m',
      side,
      posSide,
      contractQty,
      contractSize: xtSizing.contractSize,
      coinQty: xtSizing.effectiveCoinQty,
      nominalUsdt: xtSizing.nominalUsdt,
      curPrice,
      stopLoss,
      takeProfit,
      isTestTrade: true,
      payload: orderPayload,
      response: orderRes,
    };

    if (orderRes && orderRes.returnCode === 0) {
      const realOrderId = orderRes.result?.orderId || (typeof orderRes.result === 'string' || typeof orderRes.result === 'number' ? String(orderRes.result) : 'ثبت شد');
      execRecord.status = 'SUCCESS';
      execRecord.orderId = realOrderId;
      addServerScannerLog(
        'success',
        `🧪 معامله تست زنده با موفقیت در صرافی XT ثبت شد! Order ID: ${realOrderId} | نماد: ${xtSymbol.toUpperCase()} | حجم: ${contractQty} قرارداد (${xtSizing.effectiveCoinQty} واحد، ارزش: $${xtSizing.nominalUsdt}) | استاپ: ${stopLoss} | تارگت: ${takeProfit}`,
        xtSymbol
      );

      // Persist test trade to PostgreSQL
      recordLiveTradeInDb({
        id: execRecord.id,
        orderId: realOrderId ? String(realOrderId) : null,
        userId: 'amir',
        exchange: 'xt',
        symbol: xtSymbol,
        timeframe: req.body?.timeframe || serverScannerState.config.timeframe || '5m',
        side,
        posSide,
        price: curPrice,
        amount: contractQty,
        status: 'ACTIVE',
        stopLoss,
        takeProfit,
        riskReward: targetRR,
        strategyName: 'test_trade',
        payloadJson: JSON.stringify(orderPayload),
        responseJson: JSON.stringify(orderRes),
      }).catch((dbErr) => console.error('[DB] Error saving test trade:', dbErr.message));
    } else {
      execRecord.status = 'FAILED';
      const errDetail = orderRes?.error?.code
        ? `${orderRes.error.code}${orderRes.error.msg ? ': ' + orderRes.error.msg : ''}`
        : (orderRes?.msgInfo || orderRes?.msg || JSON.stringify(orderRes));
      execRecord.error = errDetail;
      addServerScannerLog('error', `❌ تست معامله در صرافی با خطا مواجه شد: ${errDetail}`, xtSymbol);
    }

    serverScannerState.executionLogs = [execRecord, ...serverScannerState.executionLogs].slice(0, 100);
    saveLiveConfigToDisk();

    const realOrderId = orderRes?.result?.orderId || (typeof orderRes?.result === 'string' || typeof orderRes?.result === 'number' ? String(orderRes.result) : null);

    return res.json({
      success: orderRes && orderRes.returnCode === 0,
      orderId: realOrderId,
      orderPayload,
      exchangeResponse: orderRes,
      details: {
        symbol: xtSymbol,
        posSide,
        side,
        curPrice,
        stopLoss,
        takeProfit,
        contractQty,
        contractSize: xtSizing.contractSize,
        coinQty: xtSizing.effectiveCoinQty,
        nominalUsdt: xtSizing.nominalUsdt,
        estimatedLossAtSL: parseFloat((xtSizing.effectiveCoinQty * slDistance).toFixed(3)),
      },
    });
  } catch (err: any) {
    addServerScannerLog('error', `❌ خطای سیستمی در اجرای تست معامله: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================================
// WEBSOCKET RELAY FOR REAL-TIME KLINES & CANDLES (Proxies upstream without client geoblocking)
// =========================================================================
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  try {
    const pathname = request.url ? new URL(request.url, 'http://localhost').pathname : '';
    if (pathname === '/ws/kline') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  } catch (err) {
    console.warn('WS upgrade error:', err);
  }
});

wss.on('connection', (clientWs, request) => {
  let isAlive = true;
  let upstreamWs: WebSocket | null = null;
  let pollInterval: NodeJS.Timeout | null = null;

  try {
    const urlObj = new URL(request.url || '', 'http://localhost');
    const rawSymbol = urlObj.searchParams.get('symbol') || 'BTCUSDT';
    const interval = urlObj.searchParams.get('interval') || '1h';
    const exchange = urlObj.searchParams.get('exchange') || 'binance';

    const cleanup = () => {
      isAlive = false;
      if (upstreamWs) {
        try {
          upstreamWs.close();
        } catch {}
        upstreamWs = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);

    if (exchange === 'xt') {
      const xtSym = toXtSymbol(rawSymbol);
      const pollXt = async () => {
        if (!isAlive || clientWs.readyState !== WebSocket.OPEN) return;
        try {
          const candles = await fetchXtServerKlines(xtSym, interval, 2);
          if (candles.length > 0) {
            const last = candles[candles.length - 1];
            clientWs.send(JSON.stringify({
              type: 'kline',
              candle: last,
              isFinal: false,
            }));
          }
        } catch {}
      };
      pollXt();
      pollInterval = setInterval(pollXt, 1500);
    } else {
      // Binance: Server connects upstream from cloud server (no client geo-block!)
      const cleanSym = rawSymbol.toLowerCase().replace(/[^a-z0-9]/g, '');
      const streamName = `${cleanSym}@kline_${interval}`;
      const upstreamUrl = `wss://fstream.binance.com/ws/${streamName}`;

      const startBinancePoll = () => {
        if (pollInterval || !isAlive) return;
        const poll = async () => {
          if (!isAlive || clientWs.readyState !== WebSocket.OPEN) return;
          try {
            const candles = await fetchServerKlines(rawSymbol.toUpperCase(), interval, 2, true);
            if (candles.length > 0) {
              const last = candles[candles.length - 1];
              clientWs.send(JSON.stringify({
                type: 'kline',
                candle: last,
                isFinal: false,
              }));
            }
          } catch {}
        };
        poll();
        pollInterval = setInterval(poll, 1500);
      };

      try {
        upstreamWs = new WebSocket(upstreamUrl);

        upstreamWs.on('message', (msg) => {
          if (!isAlive || clientWs.readyState !== WebSocket.OPEN) return;
          try {
            const parsed = JSON.parse(msg.toString());
            if (parsed?.k) {
              const k = parsed.k;
              const candle = {
                time: Math.floor(Number(k.t) / 1000),
                open: parseFloat(k.o),
                high: parseFloat(k.h),
                low: parseFloat(k.l),
                close: parseFloat(k.c),
                volume: parseFloat(k.v),
                quoteVolume: parseFloat(k.q),
                trades: Number(k.n),
                isClosed: Boolean(k.x),
              };
              clientWs.send(JSON.stringify({
                type: 'kline',
                candle,
                isFinal: Boolean(k.x),
              }));
            }
          } catch {}
        });

        upstreamWs.on('error', () => {
          startBinancePoll();
        });

        upstreamWs.on('close', () => {
          startBinancePoll();
        });
      } catch {
        startBinancePoll();
      }
    }
  } catch (err: any) {
    console.warn('WS client handler error:', err);
  }
});

// =========================================================================
// ZIGZAG MACHINE LEARNING (STRATEGY 4) — PERSISTENCE & TRAINING STUDIO API
// =========================================================================

interface MlTrainingJobState {
  isRunning: boolean;
  shouldStop: boolean;
  stage: string;
  progress: number;
  symbolsProcessed: number;
  totalSymbolsEstimate: number;
  eventsExtracted: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  logs: string[];
  lastTrainedModelId: string | null;
}

const mlTrainingState: MlTrainingJobState = {
  isRunning: false,
  shouldStop: false,
  stage: 'idle',
  progress: 0,
  symbolsProcessed: 0,
  totalSymbolsEstimate: 0,
  eventsExtracted: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  logs: [],
  lastTrainedModelId: null,
};

function pushMlLog(msg: string) {
  const ts = new Date().toLocaleTimeString('fa-IR', { hour12: false });
  mlTrainingState.logs.unshift(`[${ts}] ${msg}`);
  if (mlTrainingState.logs.length > 40) mlTrainingState.logs.length = 40;
}

async function hydrateActiveMlModelFromDatabase(): Promise<void> {
  try {
    const localStore = readLocalMlModelsStore();
    const initRes = await ensureDatabaseInitialized();
    const isLegacyPretrained = (id?: string | null) =>
      id === 'pretrained_xt_5m_zigzag_gbdt_v1' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v2' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v3' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v4' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v5' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v6' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v7' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v8' ||
      id === 'pretrained_xt_5m_zigzag_gbdt_v9';

    if (!initRes.success) {
      if (localStore.activeModelId && !isLegacyPretrained(localStore.activeModelId)) {
        const embeddedMatch = PRETRAINED_ML_MODELS.find((m) => m.id === localStore.activeModelId);
        if (embeddedMatch) {
          setActiveMlModel(embeddedMatch);
          console.log(`[ML ZigZag] Hydrated active embedded model "${embeddedMatch.name}" (${embeddedMatch.id}).`);
          return;
        }
        const found = localStore.models.find((m) => m.id === localStore.activeModelId);
        if (found && Array.isArray(found.trees) && found.trees.length > 0) {
          setActiveMlModel(found);
          console.log(`[ML ZigZag] Hydrated active model "${found.name}" from local store.`);
          return;
        }
      }
      setActiveMlModel(PRETRAINED_XT_5M_ML_MODEL);
      return;
    }
    const existing = await pool.query(
      `SELECT id, is_active, model_json FROM ml_zigzag_models ORDER BY is_active DESC, created_at DESC LIMIT 30`
    );

    // Always ensure both embedded champion models (v10 and v11) exist and are up-to-date in PostgreSQL
    for (const embeddedModel of PRETRAINED_ML_MODELS) {
      await pool.query(
        `INSERT INTO ml_zigzag_models (id, name, exchange, timeframe, dataset_id, is_active, model_json, metrics_json, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, NOW(), NOW())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           model_json = EXCLUDED.model_json,
           metrics_json = EXCLUDED.metrics_json,
           updated_at = NOW()`,
        [
          embeddedModel.id,
          embeddedModel.name,
          embeddedModel.exchange,
          embeddedModel.timeframe,
          embeddedModel.datasetId,
          JSON.stringify(embeddedModel),
          JSON.stringify(embeddedModel.metrics),
        ]
      );
    }

    const activeRow = existing.rows.find((r: any) => r.is_active) || existing.rows[0];
    const shouldPromoteDefault =
      existing.rows.length === 0 ||
      !activeRow ||
      isLegacyPretrained(activeRow.id) ||
      activeRow.id === PRETRAINED_XT_5M_ML_MODEL.id;

    if (shouldPromoteDefault) {
      await pool.query(`UPDATE ml_zigzag_models SET is_active = FALSE WHERE id <> $1`, [PRETRAINED_XT_5M_ML_MODEL.id]);
      await pool.query(`UPDATE ml_zigzag_models SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [PRETRAINED_XT_5M_ML_MODEL.id]);
      setActiveMlModel(PRETRAINED_XT_5M_ML_MODEL);
      console.log(`[ML ZigZag] Activated embedded v${PRETRAINED_XT_5M_ML_MODEL.version} XT.COM 5m GBDT model (${PRETRAINED_XT_5M_ML_MODEL.id}).`);
      return;
    }

    const matchedActiveEmbedded = PRETRAINED_ML_MODELS.find((m) => m.id === activeRow?.id);
    if (matchedActiveEmbedded) {
      await pool.query(`UPDATE ml_zigzag_models SET is_active = FALSE WHERE id <> $1`, [matchedActiveEmbedded.id]);
      await pool.query(`UPDATE ml_zigzag_models SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [matchedActiveEmbedded.id]);
      setActiveMlModel(matchedActiveEmbedded);
      console.log(`[ML ZigZag] Activated embedded v${matchedActiveEmbedded.version} XT.COM 5m GBDT model (${matchedActiveEmbedded.id}).`);
      return;
    }

    if (activeRow?.model_json) {
      const parsed = typeof activeRow.model_json === 'string' ? JSON.parse(activeRow.model_json) : activeRow.model_json;
      if (parsed && Array.isArray(parsed.trees) && parsed.trees.length > 0) {
        setActiveMlModel(parsed as ZigZagMlModel);
        console.log(`[ML ZigZag] Hydrated active model "${parsed.name}" (${parsed.id}) from PostgreSQL.`);
      }
    }
  } catch (err: any) {
    console.warn(`[ML ZigZag] Fallback to embedded pre-trained model:`, err?.message || err);
    setActiveMlModel(PRETRAINED_XT_5M_ML_MODEL);
  }
}

app.get('/api/ml/active-model', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const activeModel = getActiveMlModel();
    const savedMap = new Map<string, any>();
    const datasetsMap = new Map<string, any>();
    const activeScanId = serverBacktestState.datasetId || loadLastBacktestSnapshot()?.datasetId || '';

    try {
      const initRes = await ensureDatabaseInitialized();
      if (initRes.success) {
        const mRes = await pool.query(
          `SELECT id, name, exchange, timeframe, dataset_id, is_active, model_json, metrics_json, created_at
           FROM ml_zigzag_models
           ORDER BY is_active DESC, created_at DESC
           LIMIT 30`
        );
        for (const r of mRes.rows) {
          let useAce = false;
          try {
            const parsedM = r.model_json ? (typeof r.model_json === 'string' ? JSON.parse(r.model_json) : r.model_json) : null;
            useAce = Boolean(parsedM?.useAceLiquidityTarget);
          } catch {}
          savedMap.set(r.id, {
            id: r.id,
            name: r.name,
            exchange: r.exchange || 'xt',
            timeframe: r.timeframe || '5m',
            datasetId: r.dataset_id || '',
            isActive: r.id === activeModel.id,
            useAceLiquidityTarget: useAce,
            metrics: r.metrics_json ? (typeof r.metrics_json === 'string' ? JSON.parse(r.metrics_json) : r.metrics_json) : null,
            createdAt: r.created_at,
          });
        }

        const dRes = await pool.query(
          `SELECT cd.id, cd.name, cd.exchange, cd.timeframe, cd.start_time, cd.end_time, cd.symbol_count, cd.total_candles, cd.created_at, cd.updated_at,
                  (SELECT COUNT(DISTINCT chunk_index)::int FROM candle_chunks cc WHERE cc.dataset_id = cd.id) AS chunk_count
           FROM candle_datasets cd
           WHERE EXISTS (SELECT 1 FROM candle_chunks cc WHERE cc.dataset_id = cd.id)
           ORDER BY (CASE WHEN cd.id = $1 THEN 0 WHEN cd.exchange = 'xt' AND cd.timeframe = '5m' THEN 1 ELSE 2 END),
                    GREATEST(cd.updated_at, cd.created_at) DESC NULLS LAST,
                    cd.total_candles DESC
           LIMIT 60`,
          [activeScanId]
        );
        for (const row of dRes.rows) {
          const st = Number(row.start_time || 0);
          const en = Number(row.end_time || 0);
          const days = st > 0 && en > st ? Math.max(1, Math.round((en - st) / (24 * 60 * 60 * 1000))) : null;
          datasetsMap.set(row.id, { ...row, days, source: 'postgres' });
        }
      }
    } catch (dbErr: any) {
      console.warn('[ML API] DB list warning:', dbErr?.message);
    }

    // Merge local saved ML models + embedded pretrained models (v10 and v11)
    const localModelsStore = readLocalMlModelsStore();
    for (const lm of localModelsStore.models) {
      if (!savedMap.has(lm.id)) {
        savedMap.set(lm.id, {
          id: lm.id,
          name: lm.name,
          exchange: lm.exchange || 'xt',
          timeframe: lm.timeframe || '5m',
          datasetId: lm.datasetId || '',
          isActive: lm.id === activeModel.id,
          useAceLiquidityTarget: Boolean(lm.useAceLiquidityTarget),
          metrics: lm.metrics || null,
          createdAt: lm.createdAt,
        });
      }
    }
    for (const embeddedModel of PRETRAINED_ML_MODELS) {
      savedMap.set(embeddedModel.id, {
        id: embeddedModel.id,
        name: embeddedModel.name,
        exchange: embeddedModel.exchange,
        timeframe: embeddedModel.timeframe,
        datasetId: embeddedModel.datasetId,
        isActive: activeModel.id === embeddedModel.id,
        useAceLiquidityTarget: Boolean(embeddedModel.useAceLiquidityTarget),
        metrics: embeddedModel.metrics,
        createdAt: embeddedModel.createdAt,
      });
    }

    // Merge persistent local disk datasets (data/candle_chunks) so backtests ALWAYS appear across browsers even when PG is offline
    for (const ld of listLocalDatasets()) {
      if (!datasetsMap.has(ld.id) && Number(ld.total_candles || 0) > 0) {
        const st = Number(ld.start_time || 0);
        const en = Number(ld.end_time || 0);
        const days = st > 0 && en > st ? Math.max(1, Math.round((en - st) / (24 * 60 * 60 * 1000))) : null;
        datasetsMap.set(ld.id, {
          id: ld.id,
          name: ld.name,
          exchange: ld.exchange || 'xt',
          timeframe: ld.timeframe || '5m',
          start_time: ld.start_time || '0',
          end_time: ld.end_time || '0',
          days,
          symbol_count: Number(ld.symbol_count || 0),
          total_candles: Number(ld.total_candles || 0),
          chunk_count: Number(ld.chunk_count || 1),
          created_at: ld.created_at,
          updated_at: ld.updated_at,
          source: 'local',
        });
      }
    }

    // Expose in-memory SERVER_CANDLE_BUFFER if populated and not yet represented
    if (SERVER_CANDLE_BUFFER.size > 0 && datasetsMap.size === 0) {
      let bufCandles = 0;
      let bufTf = serverBufferMetadata.timeframe || '5m';
      for (const e of SERVER_CANDLE_BUFFER.values()) {
        bufCandles += e.candles?.length || 0;
        if (e.timeframe) bufTf = e.timeframe;
      }
      if (bufCandles > 0) {
        datasetsMap.set('server_buffer_active', {
          id: 'server_buffer_active',
          name: `حافظه اسکن اخیر (${bufTf})`,
          exchange: 'xt',
          timeframe: bufTf,
          symbol_count: SERVER_CANDLE_BUFFER.size,
          total_candles: bufCandles,
          chunk_count: Math.ceil(SERVER_CANDLE_BUFFER.size / 5),
          created_at: serverBufferMetadata.updatedAt || new Date().toISOString(),
          updated_at: serverBufferMetadata.updatedAt || new Date().toISOString(),
          source: 'buffer',
        });
      }
    }

    const savedModels = Array.from(savedMap.values()).sort(
      (a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0)
    );
    const datasets = Array.from(datasetsMap.values()).sort((a, b) => {
      if (activeScanId) {
        if (a.id === activeScanId) return -1;
        if (b.id === activeScanId) return 1;
      }
      const tA = new Date(a.updated_at || a.created_at || 0).getTime();
      const tB = new Date(b.updated_at || b.created_at || 0).getTime();
      if (Math.abs(tB - tA) > 60_000) return tB - tA;
      return Number(b.total_candles || 0) - Number(a.total_candles || 0);
    });

    res.json({
      success: true,
      activeModel,
      savedModels,
      datasets,
      activeBacktestDatasetId: activeScanId || null,
      trainingStatus: mlTrainingState,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load ML model' });
  }
});

app.get('/api/ml/train-status', (_req, res) => {
  res.json({ success: true, status: mlTrainingState });
});

app.post('/api/ml/train-stop', (_req, res) => {
  if (mlTrainingState.isRunning) {
    mlTrainingState.shouldStop = true;
    pushMlLog('درخواست توقف آموزش ثبت شد؛ در حال خروج ایمن...');
  }
  res.json({ success: true });
});

app.post('/api/ml/activate-model', async (req, res) => {
  try {
    const { modelId } = req.body || {};
    if (!modelId || typeof modelId !== 'string') {
      return res.status(400).json({ success: false, error: 'شناسه مدل نامعتبر است.' });
    }

    const initRes = await ensureDatabaseInitialized();

    const matchedEmbedded = PRETRAINED_ML_MODELS.find((m) => m.id === modelId);
    if (matchedEmbedded) {
      upsertLocalMlModel(matchedEmbedded, true);
      if (initRes.success) {
        try {
          await pool.query(`UPDATE ml_zigzag_models SET is_active = FALSE`);
          await pool.query(
            `INSERT INTO ml_zigzag_models (id, name, exchange, timeframe, dataset_id, is_active, model_json, metrics_json, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, NOW(), NOW())
             ON CONFLICT (id) DO UPDATE SET
               name = EXCLUDED.name,
               model_json = EXCLUDED.model_json,
               metrics_json = EXCLUDED.metrics_json,
               is_active = TRUE,
               updated_at = NOW()`,
            [
              matchedEmbedded.id,
              matchedEmbedded.name,
              matchedEmbedded.exchange,
              matchedEmbedded.timeframe,
              matchedEmbedded.datasetId,
              JSON.stringify(matchedEmbedded),
              JSON.stringify(matchedEmbedded.metrics),
            ]
          );
        } catch {}
      }
      setActiveMlModel(matchedEmbedded);
      serverScannerState.config.useAceLiquidityTarget = Boolean(matchedEmbedded.useAceLiquidityTarget);
      serverScannerState.config.acePivotLookbackCandles = matchedEmbedded.acePivotLookbackCandles ?? 300;
      serverScannerState.config.aceMinRR = matchedEmbedded.aceMinRR ?? 0.8;
      serverScannerState.config.aceMaxRR = matchedEmbedded.aceMaxRR ?? 2.2;
      if (matchedEmbedded.timeStopCandles && matchedEmbedded.timeStopCandles > 0) {
        serverScannerState.config.timeStopCandles = matchedEmbedded.timeStopCandles;
      }
      saveLiveConfigToDisk();
      if (serverScannerState.config.strategyId === 'strategy_4_ml_zigzag') {
        const guardTag = [
          matchedEmbedded.max3BarMovePct ? `حرکت۳کندل≤${matchedEmbedded.max3BarMovePct}%` : '',
          matchedEmbedded.maxAdverseVolDelta3 ? `جذب‌حجم≤${matchedEmbedded.maxAdverseVolDelta3}` : '',
        ].filter(Boolean).join(' • ');
        addServerScannerLog(
          'info',
          `🧠 مدل فعال استراتژی ۴ در ترید زنده بروزرسانی شد: ${matchedEmbedded.name} (v${matchedEmbedded.version} • ${matchedEmbedded.timeframe} • ${matchedEmbedded.useAceLiquidityTarget ? 'تارگت پیوت نقدینگی A/C/E' : 'تارگت ثابت R:R'}${guardTag ? ` • ${guardTag}` : ''})`
        );
      }
      return res.json({ success: true, activeModel: matchedEmbedded });
    }

    let parsed: ZigZagMlModel | null = null;
    if (initRes.success) {
      try {
        const rowRes = await pool.query(`SELECT model_json FROM ml_zigzag_models WHERE id = $1 LIMIT 1`, [modelId]);
        if (rowRes.rows.length > 0) {
          parsed = typeof rowRes.rows[0].model_json === 'string'
            ? JSON.parse(rowRes.rows[0].model_json)
            : rowRes.rows[0].model_json;
          await pool.query(`UPDATE ml_zigzag_models SET is_active = FALSE`);
          await pool.query(`UPDATE ml_zigzag_models SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [modelId]);
        }
      } catch {}
    }

    if (!parsed) {
      const localStore = readLocalMlModelsStore();
      parsed = localStore.models.find((m) => m.id === modelId) || null;
    }

    if (!parsed) {
      return res.status(404).json({ success: false, error: 'مدل مورد نظر در دیتابیس یا حافظه محلی یافت نشد.' });
    }

    upsertLocalMlModel(parsed, true);
    setActiveMlModel(parsed);
    serverScannerState.config.useAceLiquidityTarget = Boolean(parsed.useAceLiquidityTarget);
    serverScannerState.config.acePivotLookbackCandles = parsed.acePivotLookbackCandles ?? 300;
    serverScannerState.config.aceMinRR = parsed.aceMinRR ?? 0.8;
    serverScannerState.config.aceMaxRR = parsed.aceMaxRR ?? 2.2;
    if (parsed.timeStopCandles && parsed.timeStopCandles > 0) {
      serverScannerState.config.timeStopCandles = parsed.timeStopCandles;
    }
    saveLiveConfigToDisk();
    if (serverScannerState.config.strategyId === 'strategy_4_ml_zigzag') {
      const guardTag = [
        parsed.max3BarMovePct ? `حرکت۳کندل≤${parsed.max3BarMovePct}%` : '',
        parsed.maxAdverseVolDelta3 ? `جذب‌حجم≤${parsed.maxAdverseVolDelta3}` : '',
      ].filter(Boolean).join(' • ');
      addServerScannerLog(
        'info',
        `🧠 مدل فعال استراتژی ۴ در ترید زنده بروزرسانی شد: ${parsed.name} (v${parsed.version} • ${parsed.timeframe || '5m'} • ${parsed.useAceLiquidityTarget ? 'تارگت پیوت نقدینگی A/C/E' : 'تارگت ثابت R:R'}${guardTag ? ` • ${guardTag}` : ''})`
      );
    }
    res.json({ success: true, activeModel: parsed });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'خطا در فعال‌سازی مدل' });
  }
});

app.post('/api/ml/delete-model', async (req, res) => {
  try {
    const { modelId } = req.body || {};
    if (!modelId || PRETRAINED_ML_MODELS.some((m) => m.id === modelId)) {
      return res.status(400).json({ success: false, error: 'مدل‌های استاندارد سیستم (v10 و v11) قابل حذف نیستند.' });
    }
    const active = getActiveMlModel();
    const store = readLocalMlModelsStore();
    const filteredModels = store.models.filter((m) => m.id !== modelId);
    const nextActiveId = active.id === modelId ? PRETRAINED_XT_5M_ML_MODEL.id : store.activeModelId;
    writeLocalMlModelsStore({ activeModelId: nextActiveId, models: filteredModels });

    const initRes = await ensureDatabaseInitialized();
    if (initRes.success) {
      try {
        await pool.query(`DELETE FROM ml_zigzag_models WHERE id = $1`, [modelId]);
        if (active.id === modelId) {
          await pool.query(`UPDATE ml_zigzag_models SET is_active = TRUE WHERE id = $1`, [PRETRAINED_XT_5M_ML_MODEL.id]);
        }
      } catch {}
    }
    if (active.id === modelId) {
      setActiveMlModel(PRETRAINED_XT_5M_ML_MODEL);
    }
    res.json({ success: true, activeModel: getActiveMlModel() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'خطا در حذف مدل' });
  }
});

app.post('/api/ml/train-start', async (req, res) => {
  if (mlTrainingState.isRunning) {
    return res.status(409).json({ success: false, error: 'یک فرآیند آموزش مدل هم‌اکنون در حال اجرا است.' });
  }

  const body = req.body || {};
  const fallbackDs = serverBacktestState.datasetId || listLocalDatasets()[0]?.id || 'server_buffer_active';
  const datasetId: string = String(body.datasetId || fallbackDs);
  const modelName: string = String(body.modelName || `مدل XT ZigZag ML v13 دوجهته (سورتینو + جذب حجم) (${new Date().toLocaleDateString('fa-IR')})`).slice(0, 90);
  const maxChunksToScan = Math.max(20, Math.min(1000, Number(body.maxChunks ?? 1000)));
  const zigzagParams: ZigZagMlParams = {
    atrPeriod: Math.max(5, Math.min(50, Number(body.atrPeriod ?? 17))),
    minCandles: Math.max(2, Math.min(30, Number(body.minCandles ?? 4))),
    atrMultiplier: Math.max(0.5, Math.min(8.0, Number(body.atrMultiplier ?? 3.5))),
    minCandlesForLongLeg: Math.max(4, Math.min(40, Number(body.minCandlesForLongLeg ?? 12))),
    longLegAtrMultiplier: Math.max(4, Math.min(30, Number(body.longLegAtrMultiplier ?? 15))),
    minCandlesForBlueLeg: Math.max(2, Math.min(25, Number(body.minCandlesForBlueLeg ?? 7))),
    blueLegAtrMultiplier: Math.max(1.5, Math.min(15, Number(body.blueLegAtrMultiplier ?? 4.75))),
    maxBlueLegPercent: Math.max(50, Math.min(120, Number(body.maxBlueLegPercent ?? 95))),
    maxBreakoutAtrMultiplier: Math.max(1, Math.min(15, Number(body.maxBreakoutAtrMultiplier ?? 4))),
  };
  const slAtrMult = Math.max(1.5, Math.min(10, Number(body.slAtrMult ?? 5.5)));
  const minSlPct = Math.max(0.5, Math.min(12.0, Number(body.minSlPct ?? 4.5)));
  const hasExplicitRR = body.targetRR !== undefined && body.targetRR !== null && body.targetRR !== '' && !isNaN(Number(body.targetRR));
  const rawTpAtrMult = Math.max(2.0, Math.min(40, Number(body.tpAtrMult ?? 9.9)));
  const targetRR = hasExplicitRR
    ? Math.max(0.5, Math.min(10.0, Number(body.targetRR)))
    : (slAtrMult > 0 ? Math.max(0.5, Math.min(10.0, rawTpAtrMult / slAtrMult)) : 1.80);
  const tpAtrMult = hasExplicitRR ? Number((slAtrMult * targetRR).toFixed(2)) : rawTpAtrMult;
  const beTriggerR = Math.max(0, Math.min(2.0, Number(body.beTriggerR ?? 0.75)));
  const beLockR = Math.max(-0.5, Math.min(1.0, Number(body.beLockR ?? 0.25)));
  const timeStopCandles = Math.max(20, Math.min(400, Number(body.timeStopCandles ?? 150)));
  const minAtrPct = Math.max(0.1, Math.min(2.0, Number(body.minAtrPct ?? 0.30)));
  const minStretchPct = Math.max(0, Math.min(15.0, Number(body.minStretchPct ?? 4.0)));
  const max3BarMovePct = Math.max(0, Math.min(100, Number(body.max3BarMovePct ?? 14)));
  const maxAdverseVolDelta3 = Math.max(0, Math.min(1, Number(body.maxAdverseVolDelta3 ?? 0.72)));
  const numTrees = Math.max(20, Math.min(200, Number(body.numTrees ?? 120)));
  const learningRate = Math.max(0.01, Math.min(1.0, Number(body.learningRate ?? 1.0)));
  const maxDepth = Math.max(1, Math.min(4, Number(body.maxDepth ?? 1)));
  const l2Lambda = Math.max(60, Math.min(2000, Number(body.l2Lambda ?? 220)));
  const topPercent = Math.max(0.5, Math.min(25, Number(body.topPercent ?? 4.5)));
  const objective: 'blended' | 'expected_r' | 'win_prob' =
    body.objective === 'expected_r' || body.objective === 'blended' || body.objective === 'win_prob'
      ? body.objective
      : 'expected_r';
  const sideFilter = 'BOTH' as const;
  const useAceLiquidityTarget = body.useAceLiquidityTarget !== undefined ? Boolean(body.useAceLiquidityTarget) : true;
  const acePivotLookbackCandles = Math.max(20, Math.min(1000, Number(body.acePivotLookbackCandles ?? 360)));
  const aceMinRR = Math.max(0.4, Math.min(5.0, Number(body.aceMinRR ?? 1.3)));
  const aceMaxRR = Math.max(aceMinRR + 0.1, Math.min(10.0, Number(body.aceMaxRR ?? 2.8)));
  const activateAfterTrain = body.activateAfterTrain !== false;

  mlTrainingState.isRunning = true;
  mlTrainingState.shouldStop = false;
  mlTrainingState.stage = 'در حال بررسی دیتاست (PostgreSQL / کش سرور)...';
  mlTrainingState.progress = 2;
  mlTrainingState.symbolsProcessed = 0;
  mlTrainingState.totalSymbolsEstimate = 0;
  mlTrainingState.eventsExtracted = 0;
  mlTrainingState.startedAt = new Date().toISOString();
  mlTrainingState.finishedAt = null;
  mlTrainingState.error = null;
  mlTrainingState.logs = [];
  mlTrainingState.lastTrainedModelId = null;
  pushMlLog(
    `شروع آموزش مدل «${modelName}» روی دیتاست ${datasetId} (SL=max(${minSlPct}%, ${slAtrMult}A), R:R=${targetRR.toFixed(1)}${useAceLiquidityTarget ? ` + تارگت نقدینگی A/C/E [${aceMinRR}R..${aceMaxRR}R / ${acePivotLookbackCandles} کندل]` : ''}, Stretch≥${minStretchPct}%${max3BarMovePct > 0 ? `, Max3Bar≤${max3BarMovePct}%` : ''}${maxAdverseVolDelta3 > 0 ? `, VolDelta3≤${maxAdverseVolDelta3}` : ''}, Top ${topPercent}%)`
  );

  res.json({ success: true, message: 'آموزش مدل در پس‌زمینه آغاز شد.' });

  // Run memory-safe streaming training job in background (supports PostgreSQL, local disk chunks, or server buffer)
  (async () => {
    try {
      let exchange = 'xt';
      let timeframe = '5m';
      let symbolCountEst = 0;
      let useLocalChunks = false;
      let useBuffer = false;
      let allChunkIndices: number[] = [];

      const localMeta = listLocalDatasets().find((d) => d.id === datasetId);
      const localChunkIndices = listLocalDatasetChunkIndices(datasetId);
      const initRes = await ensureDatabaseInitialized();

      if (datasetId === 'server_buffer_active' && SERVER_CANDLE_BUFFER.size > 0) {
        useBuffer = true;
        exchange = 'xt';
        timeframe = serverBufferMetadata.timeframe || '5m';
        symbolCountEst = SERVER_CANDLE_BUFFER.size;
      } else if (initRes.success) {
        try {
          const metaRes = await withDbRetry(() =>
            pool.query(
              `SELECT exchange, timeframe, symbol_count FROM candle_datasets WHERE id = $1 LIMIT 1`,
              [datasetId]
            )
          );
          if (metaRes.rows.length > 0) {
            exchange = metaRes.rows[0].exchange || 'xt';
            timeframe = metaRes.rows[0].timeframe || '5m';
            symbolCountEst = Number(metaRes.rows[0].symbol_count || 0);
          }
          const idxRes = await withDbRetry(() =>
            pool.query(
              `SELECT DISTINCT chunk_index FROM candle_chunks WHERE dataset_id = $1 ORDER BY chunk_index ASC`,
              [datasetId]
            )
          );
          allChunkIndices = idxRes.rows.map((r: any) => Number(r.chunk_index));
        } catch (pgMetaErr: any) {
          pushMlLog(`هشدار خواندن متادیتای دیتابیس: ${pgMetaErr?.message || ''} — بررسی کش لوکال...`);
        }
      }

      if (!useBuffer && allChunkIndices.length === 0 && localChunkIndices.length > 0) {
        useLocalChunks = true;
        exchange = localMeta?.exchange || exchange;
        timeframe = localMeta?.timeframe || timeframe;
        symbolCountEst = Number(localMeta?.symbol_count || 0);
        allChunkIndices = localChunkIndices;
      }

      if (!useBuffer && allChunkIndices.length === 0) {
        throw new Error(`هیچ کندلی برای دیتاست ${datasetId} در PostgreSQL یا کش لوکال یافت نشد.`);
      }

      if (exchange === 'xt') {
        await getXtSymbolsOpenApiMap();
      }
      const samples: MlTrainingSample[] = [];
      const seenSymbols = new Set<string>();
      const MAX_SAMPLES = 120000;
      let smartLiqMatchedCount = 0;

      const processSymbolItems = async (items: any[]) => {
        for (let idx = 0; idx < items.length; idx++) {
          if (mlTrainingState.shouldStop) break;
          const item = items[idx];
          items[idx] = null;
          if (!Array.isArray(item?.tuples) || item.tuples.length < 110) continue;
          const symName = String(item.symbol || '').trim();
          if (!symName) continue;
          // Preserve full Unicode symbol names (e.g. non-ASCII meme coins) so all DB symbols are trained
          const symKey = symName.toLowerCase().replace(/[\s\-_\/]+/g, '');
          if (!symKey || seenSymbols.has(symKey)) continue;
          seenSymbols.add(symKey);

          const rawCandles = item.tuples
            .map((t: number[]) => ({
              time: Number(t[0]),
              open: Number(t[1]),
              high: Number(t[2]),
              low: Number(t[3]),
              close: Number(t[4]),
              volume: Number(t[5]),
            }))
            .filter((c: any) => Number.isFinite(c.time) && Number.isFinite(c.close) && c.close > 0);
          item.tuples = [];
          rawCandles.sort((a: any, b: any) => a.time - b.time);
          const candles: any[] = [];
          for (let ci = 0; ci < rawCandles.length; ci++) {
            if (ci === 0 || rawCandles[ci].time !== rawCandles[ci - 1].time) {
              candles.push(rawCandles[ci]);
            }
          }
          if (candles.length < 110) continue;
          mlTrainingState.symbolsProcessed++;

          // Adaptive tail exclusion ensures 1-month 1h/4h datasets never zero out events while preventing label truncation on 5m
          const excludeTail = Math.min(Math.floor(candles.length * 0.18), Math.min(225, timeStopCandles + 5));
          const evs = extractCausalZigZagEvents(
            candles,
            zigzagParams,
            minAtrPct,
            undefined,
            excludeTail,
            minStretchPct,
            timeframe,
            acePivotLookbackCandles,
            max3BarMovePct,
            maxAdverseVolDelta3
          );
          for (const ev of evs) {
            const side: 1 | -1 = ev.side === 'BUY' ? 1 : -1;
            const slDist = Math.max(ev.close * (minSlPct / 100), slAtrMult * ev.atr);
            let tpDist = slDist * targetRR;
            if (useAceLiquidityTarget && slDist > 0) {
              const smartLiq = resolveSmartLiquidityTarget(ev, slDist, acePivotLookbackCandles, aceMinRR, aceMaxRR);
              if (smartLiq) {
                tpDist = smartLiq.tpDist;
                smartLiqMatchedCount++;
              }
            }
            const sim = simulateCausalOutcome(
              candles,
              ev.candleIndex,
              side,
              slDist,
              tpDist,
              timeStopCandles,
              0.0006,
              0.0006,
              exchange === 'xt' ? 0.0004 : 0,
              beTriggerR,
              beLockR
            );
            samples.push({
              symbol: symName,
              time: ev.time,
              exitTime: sim.exitTime,
              side,
              rMultiple: sim.rMultiple,
              features: ev.features instanceof Float32Array ? ev.features : Float32Array.from(ev.features),
            });
            if (samples.length >= MAX_SAMPLES) break;
          }
          candles.length = 0;
          mlTrainingState.eventsExtracted = samples.length;
          if (samples.length >= MAX_SAMPLES) break;
          if (idx % 2 === 1) {
            await new Promise((r) => setImmediate(r));
          }
        }
      };

      if (useBuffer) {
        const entries = Array.from(SERVER_CANDLE_BUFFER.values()).sort((a, b) =>
          String(a.pair.symbol).localeCompare(String(b.pair.symbol))
        );
        mlTrainingState.totalSymbolsEstimate = entries.length;
        mlTrainingState.stage = 'در حال استخراج ویژگی‌های علّی زیگزاگ از حافظه اسکن...';
        pushMlLog(`شروع پردازش ${entries.length} نماد (${timeframe}) از حافظه اسکن...`);
        for (let i = 0; i < entries.length; i++) {
          if (mlTrainingState.shouldStop) throw new Error('آموزش توسط کاربر متوقف شد.');
          const e = entries[i];
          await processSymbolItems([{
            symbol: e.pair.symbol,
            tuples: e.candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]),
          }]);
          mlTrainingState.progress = Math.min(75, Math.round(5 + ((i + 1) / entries.length) * 70));
          if (i % 4 === 0) await new Promise((r) => setImmediate(r));
          if (samples.length >= MAX_SAMPLES) break;
        }
      } else {
        // Evenly sample chunks across the entire symbol universe, then interleave so MAX_SAMPLES covers A-Z evenly
        const sampledChunks: number[] = [];
        if (allChunkIndices.length <= maxChunksToScan) {
          sampledChunks.push(...allChunkIndices);
        } else {
          const stride = allChunkIndices.length / maxChunksToScan;
          for (let k = 0; k < maxChunksToScan; k++) {
            sampledChunks.push(allChunkIndices[Math.floor(k * stride)]);
          }
        }
        const selectedChunks: number[] = [];
        const stepInterleave = Math.max(1, Math.round(Math.sqrt(sampledChunks.length)));
        const usedIdx = new Set<number>();
        for (let offset = 0; offset < stepInterleave; offset++) {
          for (let j = offset; j < sampledChunks.length; j += stepInterleave) {
            if (!usedIdx.has(j)) {
              usedIdx.add(j);
              selectedChunks.push(sampledChunks[j]);
            }
          }
        }

        mlTrainingState.totalSymbolsEstimate = Math.max(
          selectedChunks.length,
          Math.round((symbolCountEst || selectedChunks.length) * (selectedChunks.length / allChunkIndices.length))
        );
        mlTrainingState.stage = 'در حال استخراج جریانی ویژگی‌های علّی زیگزاگ (تک‌به‌تک و بدون فشار حافظه)...';
        pushMlLog(
          `تعداد ${selectedChunks.length} بسته از ${allChunkIndices.length} بسته کندل ${exchange.toUpperCase()} (${timeframe}) [${useLocalChunks ? 'کش سرور' : 'PostgreSQL استریم تک‌چانک'}] انتخاب شد.`
        );

        const localCachedSet = new Set(localChunkIndices);
        let skippedBadChunks = 0;
        for (let c = 0; c < selectedChunks.length; c++) {
          if (mlTrainingState.shouldStop) {
            throw new Error('آموزش توسط کاربر متوقف شد.');
          }
          const chunkIdx = selectedChunks[c];
          let rawItems: any[] | null = null;

          // 1) Reuse local disk chunk if already present
          if (useLocalChunks || localCachedSet.has(chunkIdx)) {
            rawItems = readSingleLocalDatasetChunk(datasetId, chunkIdx);
          }

          // 2) Otherwise stream strictly ONE chunk from PostgreSQL with retry (do NOT write to /tmp tmpfs to avoid OOM!)
          if (!rawItems && !useLocalChunks) {
            try {
              const chunkRow = await withDbRetry(
                () =>
                  pool.query(
                    `SELECT items_json FROM candle_chunks WHERE dataset_id = $1 AND chunk_index = $2 ORDER BY id DESC LIMIT 1`,
                    [datasetId, chunkIdx]
                  ),
                2,
                900
              );
              if (chunkRow.rows.length > 0 && chunkRow.rows[0].items_json) {
                rawItems =
                  typeof chunkRow.rows[0].items_json === 'string'
                    ? JSON.parse(chunkRow.rows[0].items_json)
                    : chunkRow.rows[0].items_json;
              }
            } catch (chunkErr: any) {
              skippedBadChunks++;
              pushMlLog(`هشدار خواندن چانک #${chunkIdx}: ${chunkErr?.message || 'خطای موقت'} (رد شد)`);
            }
          }

          if (Array.isArray(rawItems) && rawItems.length > 0) {
            const items = [...rawItems].sort((a: any, b: any) =>
              String(a?.symbol || '').localeCompare(String(b?.symbol || ''))
            );
            rawItems = null;
            await processSymbolItems(items);
          }

          const pct = Math.min(75, Math.round(5 + ((c + 1) / selectedChunks.length) * 70));
          mlTrainingState.progress = pct;
          await new Promise((r) => setImmediate(r));
          if (samples.length >= MAX_SAMPLES) {
            pushMlLog(`سقف ایمن حافظه (${MAX_SAMPLES.toLocaleString('fa-IR')} رویداد علّی) تکمیل شد؛ ورود به مرحله آموزش درخت‌ها...`);
            break;
          }
        }
        if (samples.length === 0 && skippedBadChunks > 0) {
          throw new Error('خواندن بسته‌های کندل از دیتابیس با خطا مواجه شد. لطفاً اتصال PostgreSQL را بررسی کنید.');
        }
      }

      if (mlTrainingState.shouldStop) {
        throw new Error('آموزش توسط کاربر متوقف شد.');
      }

      mlTrainingState.stage = 'در حال آموزش مدل Gradient Boosted Trees (تقسیم ۴۵٪ آموزش / ۲۵٪ اعتبارسنجی / ۳۰٪ تست OOS)...';
      mlTrainingState.progress = 80;
      pushMlLog(`${samples.length.toLocaleString('fa-IR')} رویداد از ${mlTrainingState.symbolsProcessed} نماد استخراج شد. شروع آموزش ${numTrees} درخت تصمیم...`);
      await new Promise((r) => setImmediate(r));

      if (useAceLiquidityTarget && samples.length > 0) {
        const liqPct = ((smartLiqMatchedCount / samples.length) * 100).toFixed(1);
        pushMlLog(`تارگت هوشمند نقدینگی (A/C/E + پیوت ساختاری) روی ${smartLiqMatchedCount.toLocaleString('en-US')} از ${samples.length.toLocaleString('en-US')} رویداد (${liqPct}%) در ${mlTrainingState.symbolsProcessed} نماد اعمال شد.`);
      }
      const trained = trainZigZagMlModel(samples, {
        modelName,
        exchange,
        timeframe,
        datasetId,
        totalSymbols: mlTrainingState.symbolsProcessed,
        zigzagParams,
        slAtrMult,
        minSlPct,
        tpAtrMult,
        targetRR,
        beTriggerR,
        beLockR,
        timeStopCandles,
        minAtrPct,
        minStretchPct,
        max3BarMovePct,
        maxAdverseVolDelta3,
        numTrees,
        learningRate,
        maxDepth,
        l2Lambda,
        topPercent,
        objective,
        sideFilter,
        useAceLiquidityTarget,
        acePivotLookbackCandles,
        aceMinRR,
        aceMaxRR,
      });
      samples.length = 0;

      mlTrainingState.stage = 'در حال ذخیره‌سازی مدل...';
      mlTrainingState.progress = 94;

      upsertLocalMlModel(trained, activateAfterTrain);

      if (initRes.success) {
        try {
          if (activateAfterTrain) {
            await withDbRetry(() => pool.query(`UPDATE ml_zigzag_models SET is_active = FALSE`));
          }
          await withDbRetry(() =>
            pool.query(
              `INSERT INTO ml_zigzag_models (id, name, exchange, timeframe, dataset_id, is_active, model_json, metrics_json, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
               ON CONFLICT (id) DO UPDATE SET
                 name = EXCLUDED.name,
                 is_active = EXCLUDED.is_active,
                 model_json = EXCLUDED.model_json,
                 metrics_json = EXCLUDED.metrics_json,
                 updated_at = NOW()`,
              [
                trained.id,
                trained.name,
                trained.exchange,
                trained.timeframe,
                trained.datasetId,
                activateAfterTrain,
                JSON.stringify(trained),
                JSON.stringify(trained.metrics),
              ]
            )
          );
        } catch (pgSaveErr: any) {
          pushMlLog(`مدل در حافظه محلی ذخیره شد (PostgreSQL در دسترس نبود: ${pgSaveErr?.message || ''}).`);
        }
      }

      if (activateAfterTrain) {
        setActiveMlModel(trained);
        serverScannerState.config.useAceLiquidityTarget = Boolean(trained.useAceLiquidityTarget);
        serverScannerState.config.acePivotLookbackCandles = trained.acePivotLookbackCandles ?? 300;
        serverScannerState.config.aceMinRR = trained.aceMinRR ?? 0.8;
        serverScannerState.config.aceMaxRR = trained.aceMaxRR ?? 2.2;
        saveLiveConfigToDisk();
        if (serverScannerState.config.strategyId === 'strategy_4_ml_zigzag') {
          addServerScannerLog(
            'info',
            `🧠 مدل جدید استراتژی ۴ پس از آموزش فعال شد: ${trained.name} (v${trained.version} • ${trained.timeframe || '5m'} • ${trained.useAceLiquidityTarget ? 'تارگت پیوت نقدینگی A/C/E' : 'تارگت ثابت R:R'})`
          );
        }
      }

      mlTrainingState.lastTrainedModelId = trained.id;
      mlTrainingState.progress = 100;
      mlTrainingState.stage = 'تکمیل شد';
      mlTrainingState.finishedAt = new Date().toISOString();
      pushMlLog(
        `آموزش با موفقیت پایان یافت! تست OOS: ${trained.metrics.oos.totalSignals} سیگنال | وین‌ریت ${trained.metrics.oos.winRate}% | PF=${trained.metrics.oos.profitFactor} | میانگین ${trained.metrics.oos.avgR >= 0 ? '+' : ''}${trained.metrics.oos.avgR}R`
      );
    } catch (err: any) {
      mlTrainingState.error = err?.message || 'خطای نامشخص در آموزش مدل';
      mlTrainingState.stage = 'خطا';
      mlTrainingState.finishedAt = new Date().toISOString();
      pushMlLog(`خطا: ${mlTrainingState.error}`);
    } finally {
      mlTrainingState.isRunning = false;
      mlTrainingState.shouldStop = false;
    }
  })();
});

// =========================================================================
// POSTGRESQL DATABASE HEALTH & AUTO-INIT
// =========================================================================
app.get('/api/db-test', async (_req, res) => {
  try {
    const testResult = await testDatabaseConnection();
    res.json(testResult);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      status: 'INTERNAL_ERROR',
      error: err.message,
    });
  }
});

// =========================================================================
// VITE DEV MIDDLEWARE & STATIC ASSETS
// =========================================================================
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        port: 3000,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`⚡ Server-side crypto trading platform running on http://0.0.0.0:${PORT}`);

    // Run PostgreSQL database table verification asynchronously in background so port 3000 opens instantly
    ensureDatabaseInitialized()
      .then(async (dbInitResult) => {
        if (dbInitResult.success) {
          console.log(`[PostgreSQL] 🚀 Auto-initialized ${dbInitResult.tablesCreated.length} tables on remote database.`);
        } else {
          console.warn(`[PostgreSQL] ⚠️ Database auto-init warning:`, dbInitResult.error);
        }
        // Authoritatively hydrate live scanner state and active ML model directly from PostgreSQL
        await loadLiveConfigFromDatabase();
        await hydrateActiveMlModelFromDatabase();
      })
      .catch((dbErr: any) => {
        console.warn(`[PostgreSQL] ⚠️ Database startup warning:`, dbErr.message);
      })
      .finally(() => {
        setTimeout(() => {
          void runXtTimeStopGuardian('startup');
        }, 4000);
      });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
});

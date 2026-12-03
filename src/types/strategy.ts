import { CandleData, CryptoPair, Leg, ZigZagPoint, ZigZagSettings as CryptoZigZagSettings } from './crypto';

export type ZigZagSettings = CryptoZigZagSettings;

export interface StrategyParams {
  capital: number;
  selectedStrategyId: string;
  riskMode?: 'percent' | 'fixed'; // 'percent' (درصد از کل سرمایه) | 'fixed' (مبلغ ثابت دلاری/تتر)
  riskAmountFixed?: number; // مقدار ریسک ثابت بر حسب USDT
  riskPercent: number;
  entryCommissionPercent: number;
  exitCommissionPercent: number;
  commissionPercent: number;
  maxRiskReward: number;
  maxCandlesToEnter: number;
  maxTradesPerLeg: number;
  showOnChart: boolean;
  noConcurrentPositions?: boolean; // عدم ورود به معامله جدید در صورت وجود پوزیشن باز
  symbol?: string; // نماد جفت‌ارز اختیاری برای اعمال گام اعشار و استپ‌سایز صرافی
  timeStopEnabled?: boolean; // فعال‌بودن خروج زمانی (Time-Stop)
  timeStopCandles?: number; // حداکثر تعداد کندل مجاز برای ماندن در معامله (مثلاً ۸۰ کندل)
  atrPeriod?: number;
  optAtrPeriod?: number;
  atrMultiplier?: number;
  optAtrMultiplier?: number;
  minCandles?: number;
  optMinCandles?: number;
  minCandlesForLongLeg?: number;
  optMinCandlesLong?: number;
  minCandlesForBlueLeg?: number;
  optMinCandlesBlue?: number;
  longLegAtrMultiplier?: number;
  optLongLegAtrMult?: number;
  blueLegAtrMultiplier?: number;
  optBlueLegAtrMult?: number;
  maxBlueLegPercent?: number;
  optMaxBlueLegPercent?: number;
  maxBreakoutAtrMultiplier?: number;
  optMaxBreakoutAtr?: number;
  optMaxCandlesToEnter?: number;
  optMaxRiskReward?: number;
  optTimeStopEnabled?: boolean;
  optTimeStopCandles?: number;
  maxPositionToRiskRatio?: number; // حداکثر نسبت ارزش پوزیشن به ریسک (پیش‌فرض 300)
  optMaxPositionToRiskRatio?: number;
  exchange?: 'xt' | 'binance';
  xtContractSize?: number;
  xtMinNotional?: number;
  slSlippagePercent?: number; // درصد اسلیپیج احتمالی استاپ مارکت در صرافی (پیش‌فرض ۰.۰۴٪ برای XT)
  minAtrPercent?: number; // فیلتر حداقل نوسان ATR نسبت به قیمت ورود به درصد برای همه استراتژی‌ها (پیش‌فرض ۰.۲۵٪، صفر=غیرفعال)
  optMinAtrPercent?: number;
  s2RsiThreshold?: number; // فیلتر آستانه RSI(14) روی پیوت مبنا برای همه استراتژی‌ها: لانگ <= آستانه، شورت >= 100 - آستانه (پیش‌فرض ۳۸، صفر=غیرفعال)
  optS2RsiThreshold?: number;
  minEntryPivotAtr?: number; // حداقل فاصله ورود با پیوت قبلش بر حسب ATR برای همه استراتژی‌ها (صفر=غیرفعال)
  optMinEntryPivotAtr?: number;
  disableCapitalCompounding?: boolean; // در ارزیابی لایو، تغییر سرمایه شبیه‌سازی‌شده گذشته روی بالانس لحظه‌ای فعلی اثر نگذارد
  timeframe?: string; // تایم‌فریم فعال (5m, 15m, 1h, 4h) برای تطبیق خودکار مقیاس تایم‌بالاتر در استراتژی ML
  useAceLiquidityTarget?: boolean; // تارگت‌گذاری هوشمند روی نزدیک‌ترین پیوت نقدینگی A/C/E در کندل‌های گذشته (نسخه v11)
  acePivotLookbackCandles?: number; // تعداد کندل‌های گذشته برای جستجوی پیوت A/C/E (پیش‌فرض ۳۰۰)
  aceMinRR?: number; // حداقل نسبت R:R مجاز برای تارگت پیوت A/C/E (پیش‌فرض ۰.۸)
  aceMaxRR?: number; // حداکثر نسبت R:R مجاز برای تارگت پیوت A/C/E (پیش‌فرض ۲.۲)
  onBlockedTrade?: (info: { candleIdx: number; reason: 'risk_budget' | 'pos_ratio'; detail?: string }) => void;
}

export type StrategyConfig = StrategyParams;

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  capital: 10000,
  selectedStrategyId: 'strategy_2_next_pivot',
  riskMode: 'percent',
  riskAmountFixed: 10,
  riskPercent: 1.0,
  maxCandlesToEnter: 35,
  maxRiskReward: 2,
  maxTradesPerLeg: 3,
  showOnChart: true,
  noConcurrentPositions: false,
  commissionPercent: 0.12, // مجموع ورود و خروج: 0.06% + 0.06% = 0.12%
  entryCommissionPercent: 0.06, // 0.06% ورود
  exitCommissionPercent: 0.06, // 0.06% خروج
  timeStopEnabled: true,
  timeStopCandles: 80,
  maxPositionToRiskRatio: 300,
  exchange: 'xt',
  slSlippagePercent: 0.04,
  minAtrPercent: 0.25,
  s2RsiThreshold: 38,
  minEntryPivotAtr: 0,
};

export type TradeStatus = 'PENDING' | 'ACTIVE' | 'WIN' | 'LOSS' | 'BREAKEVEN' | 'EXPIRED' | 'OPEN';

export interface Trade {
  id: string;
  symbol: string;
  type: 'BUY' | 'SELL';
  entryPrice: number;
  entryTime: number;
  entryIndex: number;
  stopLoss: number;
  takeProfit: number;
  exitPrice?: number;
  exitTime?: number;
  exitIndex?: number;
  status: 'OPEN' | 'WIN' | 'LOSS' | 'ACTIVE' | TradeStatus;
  pnl: number;
  pnlPercent: number;
  commission: number;
  riskReward: number;
  reason?: string;
  // Strategy extended properties
  strategyId?: string;
  strategyName?: string;
  cycleIndex?: number;
  attemptNumber?: number;
  direction?: 'BUY' | 'SELL';
  cycleType?: 'bullish' | 'bearish';
  priceA?: number;
  priceE?: number;
  priceF?: number;
  riskAmount?: number;
  positionSize?: number;
  positionValue?: number;
  timeF?: number;
  candleIdxF?: number;
  entryCandleIdx?: number;
  exitCandleIdx?: number;
  candlesElapsedToEntry?: number;
  candlesRemainingToEnter?: number;
  waitingForPostLeg?: boolean;
  hasPostLeg?: boolean;
  grossPnl?: number;
  entryFee?: number;
  exitFee?: number;
  fee?: number;
  returnR?: number;
  targetRiskAmount?: number;
  realizedRisk?: number;
  stepSize?: number;
  qtyPrecision?: number;
  capitalBeforeTrade?: number;
  capitalAfterTrade?: number;
  slSlippageApplied?: number;
}

export interface StrategyTrade {
  id: string;
  symbol?: string;
  type?: 'BUY' | 'SELL';
  strategyId?: string;
  strategyName?: string;
  cycleIndex: number;
  attemptNumber?: number;
  direction: 'BUY' | 'SELL';
  cycleType: 'bullish' | 'bearish';
  // Pivot key levels
  priceA: number; // Target price
  priceE: number; // Entry price level
  priceF: number; // Stop Loss price level
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskAmount: number;
  targetRiskAmount?: number; // بودجه ریسک هدف کاربر (مثلاً ۱۰۰ دلار یا ۱٪)
  realizedRisk?: number; // ریسک واقعی دلاری پس از کوانتیزه‌کردن به استپ سایز صرافی (مثلاً ۹۸.۵$)
  stepSize?: number; // حداقل گام حجم معامله در صرافی
  qtyPrecision?: number; // تعداد ارقام اعشار مجاز حجم در صرافی
  positionSize: number;
  quantity?: number;
  positionValue: number;
  positionToRiskRatio?: number; // نسبت ارزش پوزیشن دلاری به ریسک (positionValue / riskAmount)
  riskReward: number;
  // Timestamps & Candle Indexes
  timeF: number; // Formation time of point F
  candleIdxF: number;
  entryTime?: number;
  entryCandleIdx?: number;
  entryIndex?: number;
  exitTime?: number;
  exitCandleIdx?: number;
  exitIndex?: number;
  exitPrice?: number;
  candlesElapsedToEntry?: number;
  candlesRemainingToEnter?: number;
  waitingForPostLeg?: boolean;
  hasPostLeg?: boolean;
  status: TradeStatus;
  grossPnl?: number; // سود/زیان ناخالص قبل از کارمزد
  entryFee?: number; // کارمزد ورود
  exitFee?: number; // کارمزد خروج
  fee?: number; // مجموع کارمزد ورود و خروج
  commission?: number;
  pnl: number; // سود/زیان خالص پس از کسر کارمزد
  pnlPercent: number;
  returnR?: number; // بازدهی بر حسب R (نسبت سود/زیان خالص به ریسک)
  capitalBeforeTrade?: number; // موجودی قبل از ورود به معامله
  capitalAfterTrade?: number; // موجودی شناور حساب پس از این معامله
  slSlippageApplied?: number;
  entryNotional?: number;
  exitNotional?: number;
  fundingCashFlow?: number;
  netPnlAfterFunding?: number;
  concurrencyDecision?: 'ACCEPTED' | 'REJECTED';
  rejectionReason?: string;
  stage?: 'RAW' | 'FINAL';
  competingSymbol?: string;
  score?: number;
  confidence?: number;
  reason?: string;
  aceTargetPrice?: number;
  aceTargetLabel?: 'A' | 'C' | 'E' | 'S';
}

export interface BacktestMetrics {
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  activeTrades: number;
  winRate: number;
  netProfit: number;
  netProfitPercent: number;
  totalProfit: number;
  totalLoss: number;
  totalFee: number;
  profitFactor: number;
  avgRiskReward: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
}

export interface StrategyMetrics {
  totalTrades: number; // Closed trades count
  winTrades: number;
  lossTrades: number;
  breakevenTrades?: number;
  activeTrades: number;
  pendingTrades: number;
  expiredTrades: number;
  winRate: number; // In percent (0 - 100)
  grossProfit?: number;
  grossLoss?: number;
  grossPnl?: number;
  totalProfit: number;
  totalLoss: number;
  totalFee?: number; // مجموع کارمزدهای پرداخت‌شده
  netProfit: number;
  netProfitPercent: number;
  profitFactor: number;
  profitFactorLabel?: string;
  avgRiskReward: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  finalEquity: number;
  openPositionsCount?: number;
  openPositionsUnrealizedPnl?: number;
  openPositionsFee?: number;
}

export interface BacktestResult {
  pair: CryptoPair;
  candlesCount: number;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  activeTrades: number;
  winRate: number;
  netProfit: number;
  netProfitPercent: number;
  totalProfit: number;
  totalLoss: number;
  totalFee: number;
  profitFactor: number;
  avgRiskReward: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  optimalRiskForDD20: number;
  lastTradeStatus?: 'WIN' | 'LOSS' | 'ACTIVE';
  trades: Trade[];
}

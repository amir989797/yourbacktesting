import type { CandleData } from '../types/crypto';
import {
  calculateATR,
  calculateRSI,
  analyzeZigZagLegs,
  type ZigZagPoint,
} from './indicators';

export interface MlTreeNode {
  isLeaf: boolean;
  v: number;
  f?: number;
  th?: number;
  l?: MlTreeNode;
  r?: MlTreeNode;
}

export type MlFeatureCategory = 'legs' | 'harmonic' | 'volume' | 'structure';

export interface MlFeatureMeta {
  index: number;
  key: string;
  labelFa: string;
  category: MlFeatureCategory;
  descriptionFa: string;
}

export const ML_FEATURES_META: MlFeatureMeta[] = [
  { index: 0, key: 'atrPct', labelFa: 'نوسان نسبی ATR (%) — سپر کارمزد', category: 'structure', descriptionFa: 'نسبت ATR به قیمت برای حذف بازارهای مرده و کاهش سهم کارمزد صرافی XT' },
  { index: 1, key: 'confirmDistAtr', labelFa: 'فاصله ورود تا پیوت P1 (ATR)', category: 'structure', descriptionFa: 'فاصله قیمت بسته شدن کندل تایید تا پیوت؛ ورود بدون تعقیب قیمت' },
  { index: 2, key: 'confirmBody', labelFa: 'بدنه کندل تایید (جهت ورود)', category: 'structure', descriptionFa: 'نسبت بدنه کندل تایید در جهت بازگشت برای کیفیت نقطه ورود' },
  { index: 3, key: 'l1_type', labelFa: 'نوع لگ آخر L1 (۴ رنگ زیگزاگ)', category: 'legs', descriptionFa: '۰=سفید، ۱=غول‌پیکر سبز/قرمز، ۲=آبی کم‌رنگ CD، ۳=آبی پررنگ EF' },
  { index: 4, key: 'l2_type', labelFa: 'نوع لگ قبلی L2 (۴ رنگ زیگزاگ)', category: 'legs', descriptionFa: 'رنگ لگ پیش از L1 برای تشخیص توالی‌های چندلگی زیگزاگ' },
  { index: 5, key: 'giantCnt4', labelFa: 'تعداد لگ سبز/قرمز (۴ لگ آخر)', category: 'legs', descriptionFa: 'تعداد لگ‌های غول‌پیکر در ۴ لگ اخیر زیگزاگ' },
  { index: 6, key: 'blueCnt4', labelFa: 'تعداد لگ آبی CD/EF (۴ لگ آخر)', category: 'legs', descriptionFa: 'تعداد لگ‌های آبی کم‌رنگ و پررنگ استراتژی ۲ در ۴ لگ اخیر' },
  { index: 7, key: 'whiteStreak', labelFa: 'توالی لگ‌های سفید پیاپی', category: 'legs', descriptionFa: 'تعداد لگ‌های سفید متوالی منتهی به پیوت فعلی' },
  { index: 8, key: 'l1_atr', labelFa: 'قدرت لگ آخر L1 (واحد ATR)', category: 'legs', descriptionFa: 'طول لگ آخر برحسب مضرب ATR' },
  { index: 9, key: 'l1_pct', labelFa: 'درصد حرکت لگ آخر L1 (%)', category: 'legs', descriptionFa: 'درصد تغییر قیمت از پیوت P2 تا پیوت P1' },
  { index: 10, key: 'l1_speed', labelFa: 'سرعت لگ آخر (ATR/کندل)', category: 'legs', descriptionFa: 'شدت شتاب قیمتی لگ آخر در هر کندل ۵ دقیقه‌ای' },
  { index: 11, key: 'r12', labelFa: 'نسبت فیبوناچی L1 / L2', category: 'harmonic', descriptionFa: 'نسبت اصلاحی یا امتدادی لگ آخر نسبت به لگ مخالف قبلی' },
  { index: 12, key: 'r13', labelFa: 'نسبت هارمونیک AB=CD (L1/L3)', category: 'harmonic', descriptionFa: 'مقایسه اندازه لگ آخر با لگ هم‌جهت قبلی' },
  { index: 13, key: 'imp_vs_corr', labelFa: 'نسبت شتاب به اصلاح (L1+L3)/(L2+L4)', category: 'harmonic', descriptionFa: 'توازن کلی بین دو لگ هم‌جهت و دو لگ اصلاحی' },
  { index: 14, key: 'harm_XD', labelFa: 'نسبت هارمونیک XD / XA', category: 'harmonic', descriptionFa: 'نسبت کلیدی الگوهای Gartley (0.786)، Bat (0.886)، Butterfly (1.272) و Crab (1.618)' },
  { index: 15, key: 'harm_XB', labelFa: 'نسبت هارمونیک XB / XA', category: 'harmonic', descriptionFa: 'نسبت اصلاح موج اول در ساختارهای ۵ پیوتی هارمونیک' },
  { index: 16, key: 'harm_BestErr', labelFa: 'خطای تطابق الگوی هارمونیک', category: 'harmonic', descriptionFa: 'فاصله تا نزدیک‌ترین الگوی کلاسیک Gartley / Bat / Butterfly / Crab / AB=CD' },
  { index: 17, key: 'vol_1v2', labelFa: 'مقایسه حجم L1 به L2', category: 'volume', descriptionFa: 'میانگین حجم کندل‌های لگ آخر تقسیم بر لگ مخالف قبلی' },
  { index: 18, key: 'vol_1v3', labelFa: 'تخلیه حجم لگ هم‌جهت L1 / L3', category: 'volume', descriptionFa: 'کاهش میانگین حجم در لگ دوم هم‌جهت نشانه تخلیه قدرت روند قبلی است' },
  { index: 19, key: 'volTot_1v3', labelFa: 'نسبت کل حجم L1 به L3', category: 'volume', descriptionFa: 'مقایسه مجموع حجم معاملات کل لگ آخر نسبت به لگ هم‌جهت قبلی' },
  { index: 20, key: 'volGr_1', labelFa: 'رشد حجم درونی لگ L1', category: 'volume', descriptionFa: 'تغییر حجم نیمه دوم لگ نسبت به نیمه اول آن' },
  { index: 21, key: 'vol_p1_climax', labelFa: 'اوج حجم کلایمکس در پیوت P1', category: 'volume', descriptionFa: 'حجم کندل تشکیل پیوت P1 نسبت به میانگین حجم کل لگ L1' },
  { index: 22, key: 'p1_brk_p3', labelFa: 'شکست پیوت قبلی (Sweep P3)', category: 'structure', descriptionFa: 'آیا پیوت P1 نقدینگی پشت پیوت هم‌نوع قبلی P3 را جمع کرده است' },
  { index: 23, key: 'brk_depth_p3', labelFa: 'عمق شکست پیوت P3 (ATR)', category: 'structure', descriptionFa: 'میزان نفوذ قیمت فراتر از پیوت P3 برحسب ATR' },
  { index: 24, key: 'rsi_conf', labelFa: 'اشباع RSI(14) در کندل تایید', category: 'structure', descriptionFa: 'شدت اشباع خرید یا فروش در کندل تایید ورود' },
  { index: 25, key: 'rsi_p1', labelFa: 'اشباع RSI(14) در نقطه پیوت P1', category: 'structure', descriptionFa: 'شدت اشباع RSI دقیقاً روی پیوت بازگشتی (مشابه فیلتر RSI استراتژی ۲)' },
  { index: 26, key: 'rsi_div', labelFa: 'واگرایی RSI بین P1 و P3', category: 'structure', descriptionFa: 'اختلاف مومنتوم RSI بین پیوت جدید و پیوت هم‌نوع قبلی' },
  { index: 27, key: 'ema50_ext_pct', labelFa: 'کشیدگی درصدی از EMA50 (%)', category: 'structure', descriptionFa: 'درصد فاصله قیمت از میانگین متحرک ۵۰ در جهت اشباع' },
  { index: 28, key: 'ema200_ext_pct', labelFa: 'کشیدگی درصدی از EMA200 (%)', category: 'structure', descriptionFa: 'درصد فاصله قیمت از میانگین متحرک ۲۰۰ (فیلتر کشیدگی میان‌مدت)' },
  { index: 29, key: 'ema600_ext_pct', labelFa: 'کشیدگی درصدی از EMA600 (روند کلان ۶۰۰×TF)', category: 'structure', descriptionFa: 'درصد فاصله قیمت از میانگین متحرک ۶۰۰ کندلی (۵۰h در ۵m، ۶.۲۵d در ۱۵m، ۲۵d در ۱h، ۱۰۰d در ۴h)' },
  { index: 30, key: 'ema600_slope_dir', labelFa: 'شیب روند کلان EMA600 (ضد سقوط آزاد)', category: 'structure', descriptionFa: 'هم‌راستایی شیب EMA600 در ۴۸ کندل اخیر با جهت معامله در تایم‌فریم فعال' },
  { index: 31, key: 'ret4h_stretch', labelFa: 'کشیدگی تایم‌بالاتر ۴۸×TF (۴h در ۵m)', category: 'structure', descriptionFa: 'درصد پامپ یا دامپ ۴۸ کندل اخیر (۴h در ۵m، ۱۲h در ۱۵m، ۲d در ۱h، ۸d در ۴h)' },
  { index: 32, key: 'ret24h_stretch', labelFa: 'کشیدگی تایم‌بالاتر ۲۸۸×TF (۲۴h در ۵m)', category: 'structure', descriptionFa: 'درصد حرکت ۲۸۸ کندل اخیر (۲۴h در ۵m، ۳d در ۱۵m، ۱۲d در ۱h، ۴۸d در ۴h)' },
  { index: 33, key: 'atr_expansion', labelFa: 'انبساط نوسان (ATR17 / ATR100)', category: 'structure', descriptionFa: 'نسبت نوسان کوتاه‌مدت به بلندمدت جهت تشخیص شکست رژیم نوسانی' },
  // v3/v4 Causal Extensions (indices 34..45; 100% backward-compatible with v1/v2 34-feature models)
  { index: 34, key: 'isLong', labelFa: 'جهت معامله (لانگ / شورت)', category: 'structure', descriptionFa: 'تمایز الگوی بازگشت شورت پس از پامپ (۰) از بازگشت لانگ پس از ریزش (۱)' },
  { index: 35, key: 'ret15m_stretch', labelFa: 'کشیدگی تایم‌بالاتر ۳×TF (۱۵m در ۵m)', category: 'structure', descriptionFa: 'شتاب قیمتی ۳ کندل اخیر (۱۵m در ۵m، ۴۵m در ۱۵m، ۳h در ۱h، ۱۲h در ۴h)' },
  { index: 36, key: 'ret1h_stretch', labelFa: 'کشیدگی تایم‌بالاتر ۱۲×TF (۱h در ۵m)', category: 'structure', descriptionFa: 'شتاب قیمتی ۱۲ کندل اخیر (۱h در ۵m، ۳h در ۱۵m، ۱۲h در ۱h، ۲d در ۴h)' },
  { index: 37, key: 'wick_for', labelFa: 'شدو بازگشتی موافق (Rejection Wick)', category: 'structure', descriptionFa: 'نسبت سایه کندل تایید در جهت رد قیمت و حمایت از بازگشت' },
  { index: 38, key: 'wick_against', labelFa: 'شدو مخالف جهت ورود', category: 'structure', descriptionFa: 'نسبت سایه مخالف روی کندل تایید جهت تشخیص ضعف مومنتوم' },
  { index: 39, key: 'confirm_vol_ratio', labelFa: 'نسبت حجم کندل تایید به میانگین ۲۰', category: 'volume', descriptionFa: 'قدرت حجم لحظه تایید پیوت نسبت به میانگین حجم ۲۰ کندل اخیر' },
  { index: 40, key: 'range_pos_24h', labelFa: 'موقعیت در رنج ۲۸۸×TF', category: 'structure', descriptionFa: 'جایگاه قیمت در محدوده سقف و کف ۲۸۸ کندل اخیر در جهت اشباع' },
  { index: 41, key: 'range_width_24h_pct', labelFa: 'عرض نوسان ۲۸۸×TF (%)', category: 'structure', descriptionFa: 'درصد دامنه کل نوسان ۲۸۸ کندل گذشته نماد' },
  { index: 42, key: 'dollar_vol_log', labelFa: 'لگاریتم نقدشوندگی دلاری ۲۸۸×TF', category: 'volume', descriptionFa: 'شاخص عمق بازار و نقدشوندگی ۲۸۸ کندل اخیر برای جلوگیری از اسلیپیج' },
  { index: 43, key: 'bb_z_signed', labelFa: 'انحراف معیار بولینگر (BB Z-Score)', category: 'structure', descriptionFa: 'فاصله قیمت از میانگین ۲۰ کندل برحسب انحراف معیار در جهت اشباع' },
  { index: 44, key: 'rebound_ratio', labelFa: 'نسبت بازگشت انجام‌شده از پیوت', category: 'structure', descriptionFa: 'درصد حرکت انجام‌شده از P1 تا کندل تایید نسبت به کل کشیدگی' },
  { index: 45, key: 'rsi_cool', labelFa: 'تخلیه RSI از پیوت تا کندل تایید', category: 'structure', descriptionFa: 'میزان خروج RSI از ناحیه اشباع بین کندل پیوت P1 و کندل تایید' },
  // v4 Scale-Invariant & ContractSize-Free Causal Extensions (indices 46..51; backward-compatible with v1..v3)
  { index: 46, key: 'ema200_ext_atr', labelFa: 'کشیدگی نرمال‌شده از EMA200 (واحد ATR)', category: 'structure', descriptionFa: 'فاصله قیمت از EMA200 برحسب مضرب ATR (مستقل از درصد نوسان ارز و تایم‌فریم)' },
  { index: 47, key: 'ema600_ext_atr', labelFa: 'کشیدگی نرمال‌شده از EMA600 (واحد ATR)', category: 'structure', descriptionFa: 'فاصله قیمت از روند کلان EMA600 برحسب مضرب ATR برای تشخیص اشباع واقعی' },
  { index: 48, key: 'vol_surge_4h_24h', labelFa: 'جهش حجم ۴۸×TF نسبت به ۲۸۸×TF', category: 'volume', descriptionFa: 'نسبت میانگین حجم ۴۸ کندل اخیر به ۲۸۸ کندل اخیر (مستقل از contractSize صرافی)' },
  { index: 49, key: 'active_bar_ratio_48', labelFa: 'شاخص سلامت و نقدشوندگی بازار (۴۸ کندل)', category: 'volume', descriptionFa: 'درصد کندل‌های فعال و باحجم در ۴۸ کندل اخیر برای حذف بازارهای مرده و نیمه‌تعطیل' },
  { index: 50, key: 'ema50_200_spread_atr', labelFa: 'فاصله EMA50 از EMA200 (واحد ATR)', category: 'structure', descriptionFa: 'شدت واگرایی روند میان‌مدت از بلندمدت در جهت اشباع برای تشخیص پامپ‌های فرسوده' },
  { index: 51, key: 'p1_to_ema50_atr', labelFa: 'کشیدگی پیوت P1 از EMA50 (واحد ATR)', category: 'structure', descriptionFa: 'اوج کشیدگی نقطه پیوت P1 نسبت به EMA50 برحسب ATR در لحظه سقف/کف' },
  // v4.5 Causal Market-Regime & Trend-vs-Chop Extensions (indices 52..57; 100% backward-compatible)
  { index: 52, key: 'er_48', labelFa: 'کارایی روند کافمن ۴۸×TF (روند یا رنج)', category: 'structure', descriptionFa: 'نسبت حرکت خالص به کل نوسان ۴۸ کندل اخیر (۰=بازار رنج و نوسانی، ۱=روند قدرتمند و یک‌طرفه)' },
  { index: 53, key: 'er_288', labelFa: 'کارایی روند کلان ۲۸۸×TF (۲۴h در ۵m)', category: 'structure', descriptionFa: 'تشخیص رژیم کلان ۲۴ ساعته: روند پایدار در مقابل بازار رنج جهت جلوگیری از معامله خلاف روند قوی' },
  { index: 54, key: 'ema200_slope_dir', labelFa: 'شیب روند میان‌مدت EMA200 هم‌جهت ورود', category: 'structure', descriptionFa: 'درصد شیب EMA200 در ۴۸ کندل اخیر در جهت معامله (مثبت=پولبک هم‌جهت روند، منفی=خلاف روند)' },
  { index: 55, key: 'trend_bar_ratio_48', labelFa: 'پایداری کندل‌های هم‌جهت (۴۸ کندل)', category: 'structure', descriptionFa: 'توازن تعداد کندل‌های صعودی و نزولی ۴۸ کندل اخیر در جهت ورود برای تشخیص مومنتوم واقعی' },
  { index: 56, key: 'pullback_vs_stretch', labelFa: 'امتیاز رژیم پولبک هم‌روند در برابر اشباع', category: 'structure', descriptionFa: 'ترکیب فاصله از EMA200 و کارایی روند برای تفکیک پولبک رونددار از فید کردن روند پرقدرت' },
  { index: 57, key: 'dist_from_ema50_signed_atr', labelFa: 'موقعیت ورود نسبت به EMA50 (واحد ATR)', category: 'structure', descriptionFa: 'فاصله جهت‌دار قیمت ورود تا EMA50 برحسب ATR جهت ورود نزدیک به ناحیه ارزش' },
  // v7 Causal Microstructure Extension (index 58; 100% scale-invariant & backward-compatible)
  { index: 58, key: 'dist_to_24h_extreme_atr', labelFa: 'فاصله پیوت P1 تا سقف/کف ۲۸۸×TF (ATR)', category: 'structure', descriptionFa: 'فاصله نقطه پیوت بازگشتی P1 تا اکسترمم ۲۴ ساعته برحسب ATR برای ورود دقیق در قله/دره ساختاری پیش از تخلیه کامل حرکت' },
  // v12.5 Causal Exhaustion, Advanced RSI & Volume-Climax Absorption Extensions (indices 59..63; 100% backward-compatible)
  { index: 59, key: 'effort_vs_result', labelFa: 'جذب حجم وایکاف (Effort vs Result)', category: 'volume', descriptionFa: 'نسبت حجم کندل به پیشرفت خالص بدنه جهت تشخیص جذب سفارش‌ها (Stopping Volume) در برابر شروع پامپ' },
  { index: 60, key: 'vol_delta_3_adverse', labelFa: 'دلتای حجم ۳ کندلی خلاف جهت (Chaikin)', category: 'volume', descriptionFa: 'میانگین وزنی فشار خرید/فروش ۳ کندل اخیر؛ مقادیر بالای 0.72 نشانه فشار یک‌طرفه بدون جذب و خطر ادامه پامپ است' },
  { index: 61, key: 'rsi_overext_bars_24', labelFa: 'ماندگاری اشباع RSI در ۲۴ کندل اخیر', category: 'structure', descriptionFa: 'نسبت کندل‌های ۲ ساعت اخیر که RSI در ناحیه اشباع بوده برای تفکیک روند پرقدرت از اسپایک مقطعی' },
  { index: 62, key: 'connors_rsi_signed', labelFa: 'کانرز RSI ترکیبی (RSI3 + Streak + صدک)', category: 'structure', descriptionFa: 'شاخص اشباع کوتاه‌مدت ترکیبی از RSI(3)، توالی کندل‌های یک‌جهته و صدک بازده ۴۸ کندل اخیر' },
  { index: 63, key: 'vwap48_ext_atr', labelFa: 'کشیدگی از VWAP چرخشی ۴۸ کندلی (ATR)', category: 'volume', descriptionFa: 'فاصله قیمت از میانگین وزنی حجم ۴ ساعته برحسب ATR برای سنجش کشیدگی واقعی نسبت به میانگین خریداران/فروشندگان' },
];

export const ML_FEATURE_NAMES = ML_FEATURES_META.map(m => m.key);
export const ML_NUM_FEATURES = ML_FEATURES_META.length;

export interface MlSplitMetrics {
  totalSignals: number;
  winRate: number;
  avgR: number;
  sumR: number;
  profitFactor: number;
  longCount: number;
  longAvgR: number;
  shortCount: number;
  shortAvgR: number;
  portfolioTrades: number;
  portfolioWinRate: number;
  portfolioSumR: number;
  portfolioProfitFactor: number;
  portfolioMaxDdR: number;
}

export interface MlDiscoveredPattern {
  name: string;
  rule: string;
  category: MlFeatureCategory;
  trainCount: number;
  trainWinRate: number;
  trainAvgR: number;
  trainPf: number;
  oosCount: number;
  oosWinRate: number;
  oosAvgR: number;
  oosPf: number;
}

export interface ZigZagMlParams {
  atrPeriod: number;
  minCandles: number;
  atrMultiplier: number;
  minCandlesForLongLeg: number;
  longLegAtrMultiplier: number;
  minCandlesForBlueLeg: number;
  blueLegAtrMultiplier: number;
  maxBlueLegPercent: number;
  maxBreakoutAtrMultiplier: number;
}

export interface ZigZagMlModel {
  id: string;
  name: string;
  version: number;
  exchange: string;
  timeframe: string;
  datasetId: string;
  createdAt: string;
  isDefault?: boolean;
  zigzagParams: ZigZagMlParams;
  slAtrMult: number;
  minSlPct?: number;
  tpAtrMult: number;
  targetRR?: number;
  useAceLiquidityTarget?: boolean;
  acePivotLookbackCandles?: number;
  aceMinRR?: number;
  aceMaxRR?: number;
  beTriggerR?: number;
  beLockR?: number;
  timeStopCandles: number;
  minAtrPct: number;
  minStretchPct?: number;
  max3BarMovePct?: number;
  maxAdverseVolDelta3?: number;
  baseScore: number;
  learningRate: number;
  maxDepth?: number;
  l2Lambda?: number;
  objective?: 'expected_r' | 'win_prob' | 'blended';
  sideFilter?: 'BOTH' | 'BUY' | 'SELL';
  scoreThreshold: number;
  topPercent: number;
  featureNames: string[];
  trees: MlTreeNode[];
  featureImportance: { name: string; gain: number; weightPct?: number }[];
  metrics: {
    totalSymbols: number;
    totalEvents: number;
    train: MlSplitMetrics;
    validation: MlSplitMetrics;
    oos: MlSplitMetrics;
    unseenSymbolsOos?: MlSplitMetrics;
  };
  discoveredPatterns: MlDiscoveredPattern[];
}

export type AceLiquidityLabel = 'A' | 'C' | 'E' | 'S';

export interface AceLiquidityCandidate {
  price: number;
  label: AceLiquidityLabel;
  barsAgo: number;
}

export interface CausalZigZagEvent {
  candleIndex: number;
  time: number;
  close: number;
  atr: number;
  side: 'BUY' | 'SELL';
  pivotPrice: number;
  pivotTime: number;
  l1Color: 'green' | 'red' | 'blue' | 'dark_blue' | 'white';
  features: Float32Array;
  patternLabelFa: string;
  aceTargetPrice?: number;
  aceTargetLabel?: AceLiquidityLabel;
  aceTargetBarsAgo?: number;
  aceCandidates?: AceLiquidityCandidate[];
}

export const SMART_LIQUIDITY_FRONT_RUN = 0.96;

/**
 * Shared deterministic Smart Liquidity Pivot target resolver (used identically by
 * ML Training, Manual Backtest, Chart preview, and Live Trading).
 * Priority 1: Closest causal A / C / E pivot within [aceMinRR, aceMaxRR] after front-run buffer.
 * Priority 2: Closest causal opposite-side structural ZigZag swing pivot ('S') within [aceMinRR, aceMaxRR].
 */
export function resolveSmartLiquidityTarget(
  ev: Pick<CausalZigZagEvent, 'side' | 'close' | 'aceCandidates' | 'aceTargetPrice' | 'aceTargetLabel' | 'aceTargetBarsAgo'>,
  slDist: number,
  aceLookbackCandles: number,
  aceMinRR: number,
  aceMaxRR: number,
  frontRunFactor = SMART_LIQUIDITY_FRONT_RUN
): { tpDist: number; rr: number; rawPrice: number; label: AceLiquidityLabel; barsAgo: number } | null {
  if (!(slDist > 0) || !(ev.close > 0)) return null;
  const candidates: AceLiquidityCandidate[] =
    ev.aceCandidates && ev.aceCandidates.length > 0
      ? ev.aceCandidates
      : ev.aceTargetPrice && ev.aceTargetPrice > 0
      ? [{ price: ev.aceTargetPrice, label: ev.aceTargetLabel || 'A', barsAgo: ev.aceTargetBarsAgo ?? 1 }]
      : [];
  if (candidates.length === 0) return null;

  const isBuy = ev.side === 'BUY';
  const fr = frontRunFactor > 0 && frontRunFactor <= 1 ? frontRunFactor : 1;

  let bestAce: { tpDist: number; rr: number; rawPrice: number; label: AceLiquidityLabel; barsAgo: number } | null = null;
  let bestSwing: { tpDist: number; rr: number; rawPrice: number; label: AceLiquidityLabel; barsAgo: number } | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!(cand.price > 0) || cand.barsAgo <= 0 || cand.barsAgo > aceLookbackCandles) continue;
    const rawDist = isBuy ? cand.price - ev.close : ev.close - cand.price;
    if (!(rawDist > 0)) continue;
    const tpDist = rawDist * fr;
    const rr = tpDist / slDist;
    if (rr < aceMinRR || rr > aceMaxRR) continue;

    if (cand.label === 'A' || cand.label === 'C' || cand.label === 'E') {
      if (!bestAce || tpDist < bestAce.tpDist) {
        bestAce = { tpDist, rr, rawPrice: cand.price, label: cand.label, barsAgo: cand.barsAgo };
      }
    } else if (!bestSwing || tpDist < bestSwing.tpDist) {
      bestSwing = { tpDist, rr, rawPrice: cand.price, label: 'S', barsAgo: cand.barsAgo };
    }
  }

  return bestAce ?? bestSwing;
}

function calcEma(candles: CandleData[], period: number): Float64Array {
  const out = new Float64Array(candles.length);
  if (!candles.length) return out;
  const k = 2 / (period + 1);
  out[0] = candles[0].close;
  for (let i = 1; i < candles.length; i++) {
    out[i] = candles[i].close * k + out[i - 1] * (1 - k);
  }
  return out;
}

function legVolStats(candles: CandleData[], sIdx: number, eIdx: number) {
  const s = Math.max(0, Math.min(sIdx, eIdx));
  const e = Math.min(candles.length - 1, Math.max(sIdx, eIdx));
  let v = 0;
  let s1 = 0;
  let s2 = 0;
  const n = Math.max(1, e - s + 1);
  const mid = Math.max(1, Math.floor(n / 2));
  for (let i = s; i <= e; i++) {
    const vol = candles[i].volume || 0;
    v += vol;
    if (i < s + mid) s1 += vol;
    else s2 += vol;
  }
  const a1 = s1 / mid;
  const a2 = n > mid ? s2 / (n - mid) : a1;
  return {
    avg: v / n,
    total: v,
    growth: a1 > 0 ? Math.max(-2, Math.min(5, (a2 - a1) / a1)) : 0,
  };
}

function colorNum(c: string): number {
  if (c === 'green' || c === 'red') return 1;
  if (c === 'blue') return 2;
  if (c === 'dark_blue') return 3;
  return 0;
}

export function describeMatchedPattern(f: Float32Array, l1Color: string): string {
  if (f[29] >= 8) return 'کشیدگی شدید EMA600 + تایید پیوت';
  if ((l1Color === 'blue' || l1Color === 'dark_blue')) return 'بازگشت لگ آبی CD/EF + استاپ ضداسویپ';
  if (l1Color === 'green' || l1Color === 'red') return 'بازگشت لگ غول‌پیکر + هم‌راستایی کلان';
  if (f[16] < 0.40) return 'ساختار هارمونیک در ناحیه اشباع';
  if ((f[18] < 0.75 || f[21] > 1.8) && f[22] === 1) return 'تخلیه/کلایمکس حجم + شکست P3';
  if (f[7] >= 3 && f[26] > 0) return 'توالی سفید + واگرایی RSI';
  return 'ترکیب چندعاملی ZigZag ML v10 دوجهته';
}

export function parseTimeframeMinutes(timeframe?: string): number {
  if (!timeframe) return 5;
  const tf = String(timeframe).trim().toLowerCase();
  const m = tf.match(/^(\d+)([mhdw])$/);
  if (!m) return 5;
  const val = Number(m[1]);
  const unit = m[2];
  if (unit === 'm') return val;
  if (unit === 'h') return val * 60;
  if (unit === 'd') return val * 1440;
  if (unit === 'w') return val * 10080;
  return 5;
}

export function getTimeframeVolatilityScale(activeTimeframe?: string, modelTimeframe?: string): number {
  const activeMin = parseTimeframeMinutes(activeTimeframe);
  const modelMin = parseTimeframeMinutes(modelTimeframe);
  if (activeMin <= 0 || modelMin <= 0 || activeMin === modelMin) return 1.0;
  const ratio = activeMin / modelMin;
  return Math.max(0.4, Math.min(4.5, Math.sqrt(ratio)));
}

const PCT_SCALED_FEATURE_INDICES = [0, 9, 27, 28, 29, 30, 31, 32, 35, 36, 41, 54];

export function normalizeMlFeaturesForTimeframe(
  features: Float32Array,
  activeTimeframe?: string,
  modelTimeframe?: string
): Float32Array {
  const activeMin = parseTimeframeMinutes(activeTimeframe);
  const modelMin = parseTimeframeMinutes(modelTimeframe);
  if (!activeTimeframe || !modelTimeframe || activeMin === modelMin) {
    return features;
  }
  const volScale = getTimeframeVolatilityScale(activeTimeframe, modelTimeframe);
  const logVolShift = Math.log10(Math.max(0.05, activeMin / modelMin));
  const out = new Float32Array(features);
  for (let idx = 0; idx < PCT_SCALED_FEATURE_INDICES.length; idx++) {
    const f = PCT_SCALED_FEATURE_INDICES[idx];
    if (f < out.length) out[f] = out[f] / volScale;
  }
  if (42 < out.length) {
    out[42] = Math.max(0, out[42] - logVolShift);
  }
  return out;
}

/**
 * Strictly causal bar-by-bar ZigZag pivot confirmation and 46-feature extractor.
 * Identical logic is used during ML training, Backtesting, Chart visualization, and Live Trading.
 * Higher-timeframe features scale proportionally with the active timeframe (3×TF, 12×TF, 48×TF, 288×TF, EMA600).
 * Zero lookahead: features at bar `i` depend ONLY on candles `0..i`.
 */
export function extractCausalZigZagEvents(
  candles: CandleData[],
  params: ZigZagMlParams,
  minAtrPct = 0.25,
  precomputedAtr?: number[],
  excludeTailBars = 0,
  minStretchPct = 4.0,
  _timeframe?: string,
  aceLookbackBars = 600,
  max3BarMovePct = 0,
  maxAdverseVolDelta3 = 0
): CausalZigZagEvent[] {
  const n = candles.length;
  const events: CausalZigZagEvent[] = [];
  const tfMin = parseTimeframeMinutes(_timeframe);
  const rawBaseWarmup = minStretchPct > 0 ? 610 : 210;
  // Keep full 610-bar warmup on 5m (matches live 1000-candle & pre-trained v4 parity),
  // and scale cleanly for higher timeframes (15m/30m/1h/4h) so 1-month HTF backtests never starve.
  const baseWarmup =
    tfMin >= 240 ? Math.min(rawBaseWarmup, 65) :
    tfMin >= 60 ? Math.min(rawBaseWarmup, 160) :
    tfMin >= 30 ? Math.min(rawBaseWarmup, 210) :
    tfMin >= 15 ? Math.min(rawBaseWarmup, 300) :
    rawBaseWarmup;
  const minWarmup = n >= baseWarmup + 40
    ? baseWarmup
    : Math.max(55, Math.min(baseWarmup, Math.floor(n * 0.25)));
  if (n < minWarmup + 5) return events;

  const atrValues =
    precomputedAtr && precomputedAtr.length === n
      ? precomputedAtr
      : calculateATR(candles, params.atrPeriod).atrValues;
  const atr100 = calculateATR(candles, 100).atrValues;
  const rsiValues = calculateRSI(candles, 14);
  const rsi3Values = calculateRSI(candles, 3);
  const ema50 = calcEma(candles, 50);
  const ema200 = calcEma(candles, 200);
  const ema600 = calcEma(candles, 600);

  const mult = params.atrMultiplier;
  const minC = params.minCandles;

  let trend = 0;
  let startIdx = 0;
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const atr = atrValues[i] > 0 ? atrValues[i] : Math.max(1e-8, c.high - c.low);
    const th = atr * mult;
    if (i >= minC) {
      if (c.high - candles[0].low >= th) {
        trend = 1;
        startIdx = i;
        break;
      }
      if (candles[0].high - c.low >= th) {
        trend = -1;
        startIdx = i;
        break;
      }
    }
  }
  if (trend === 0) return events;

  const rawPivots: ZigZagPoint[] = [
    {
      time: candles[0].time,
      value: trend === 1 ? candles[0].low : candles[0].high,
      type: trend === 1 ? 'low' : 'high',
      atrAtPoint: atrValues[0] || 1e-8,
      legPoints: 0,
      legAtrRatio: 0,
      candleIndex: 0,
    },
  ];

  let curVal = trend === 1 ? candles[startIdx].high : candles[startIdx].low;
  let curIdx = startIdx;
  const maxBar = Math.max(startIdx, n - excludeTailBars);

  for (let i = startIdx; i < maxBar; i++) {
    const c = candles[i];
    const atr = atrValues[i] > 0 ? atrValues[i] : Math.max(1e-8, c.high - c.low);
    const th = atr * mult;
    const lastP = rawPivots[rawPivots.length - 1];
    let emitted = false;

    if (trend === 1) {
      if (c.low < lastP.value) {
        lastP.value = c.low;
        lastP.time = c.time;
        lastP.candleIndex = i;
        if (rawPivots.length >= 2) {
          const prev = rawPivots[rawPivots.length - 2];
          lastP.legPoints = Math.abs(lastP.value - prev.value);
          lastP.atrAtPoint = atr;
          lastP.legAtrRatio = lastP.legPoints / atr;
        }
        curVal = c.high;
        curIdx = i;
        continue;
      }
      if (c.high > curVal) {
        curVal = c.high;
        curIdx = i;
      }
      const cDist = curIdx - (lastP.candleIndex ?? 0);
      const pDist = curVal - lastP.value;
      const pAtr = atrValues[curIdx] > 0 ? atrValues[curIdx] : atr;
      if (cDist >= minC && pDist >= mult * pAtr && curVal - c.low >= th) {
        const pk = curIdx;
        rawPivots.push({
          time: candles[pk].time,
          value: curVal,
          type: 'high',
          candleIndex: pk,
          atrAtPoint: pAtr,
          legPoints: pDist,
          legAtrRatio: pDist / pAtr,
        });
        trend = -1;
        curVal = c.low;
        curIdx = i;
        for (let k = pk + 1; k <= i; k++) {
          if (candles[k].low < curVal) {
            curVal = candles[k].low;
            curIdx = k;
          }
        }
        emitted = true;
      }
    } else {
      if (c.high > lastP.value) {
        lastP.value = c.high;
        lastP.time = c.time;
        lastP.candleIndex = i;
        if (rawPivots.length >= 2) {
          const prev = rawPivots[rawPivots.length - 2];
          lastP.legPoints = Math.abs(lastP.value - prev.value);
          lastP.atrAtPoint = atr;
          lastP.legAtrRatio = lastP.legPoints / atr;
        }
        curVal = c.low;
        curIdx = i;
        continue;
      }
      if (c.low < curVal) {
        curVal = c.low;
        curIdx = i;
      }
      const cDist = curIdx - (lastP.candleIndex ?? 0);
      const pDist = lastP.value - curVal;
      const tAtr = atrValues[curIdx] > 0 ? atrValues[curIdx] : atr;
      if (cDist >= minC && pDist >= mult * tAtr && c.high - curVal >= th) {
        const tr = curIdx;
        rawPivots.push({
          time: candles[tr].time,
          value: curVal,
          type: 'low',
          candleIndex: tr,
          atrAtPoint: tAtr,
          legPoints: pDist,
          legAtrRatio: pDist / tAtr,
        });
        trend = 1;
        curVal = c.high;
        curIdx = i;
        for (let k = tr + 1; k <= i; k++) {
          if (candles[k].high > curVal) {
            curVal = candles[k].high;
            curIdx = k;
          }
        }
        emitted = true;
      }
    }

    if (!emitted || rawPivots.length < 7 || i < minWarmup) continue;
    const entry = c.close;
    if (entry <= 0 || atr <= 0) continue;
    const atrPct = (atr / entry) * 100;
    if (atrPct < minAtrPct) continue;

    // 3-candle explosion guard: reject extreme short-term pump/dump spikes (e.g., > 14% move over 3 bars)
    const ref3Bar = candles[Math.max(0, i - 3)].close;
    const move3BarPct = ref3Bar > 0 ? Math.abs(((entry - ref3Bar) / ref3Bar) * 100) : 0;
    if (max3BarMovePct > 0 && move3BarPct > max3BarMovePct) continue;

    // Strictly causal dead-market / off-hours tokenized-stock filter (past 48 bars only)
    let flatBars48 = 0;
    const fbStart = Math.max(0, i - 47);
    const fbLen = i - fbStart + 1;
    for (let k = fbStart; k <= i; k++) {
      const ck = candles[k];
      if (ck.high <= ck.low || !(ck.volume > 0)) flatBars48++;
    }
    if (fbLen >= 20 && flatBars48 / fbLen > 0.25) continue;

    const latestP = rawPivots[rawPivots.length - 1];
    const isBuy = latestP.type === 'low';
    const revSide: 1 | -1 = isBuy ? 1 : -1;

    const ema200ExtPct = ema200[i] > 0 ? ((entry - ema200[i]) / ema200[i]) * 100 * (-revSide) : 0;
    const ref4h = candles[Math.max(0, i - 48)].close;
    const ret4hStretch = ref4h > 0 ? ((entry - ref4h) / ref4h) * 100 * (-revSide) : 0;

    if (minStretchPct > 0 && ema200ExtPct < minStretchPct && ret4hStretch < minStretchPct) {
      continue;
    }

    // Chaikin 3-bar Volume Delta / Absorption Guard:
    // Rejects pure one-sided ignition pressure (no stopping/absorption volume yet, e.g. > 0.72 over last 3 bars)
    let deltaSum3 = 0;
    let volSum3 = 0;
    for (let k = Math.max(0, i - 2); k <= i; k++) {
      const ck = candles[k];
      const rk = Math.max(1e-9, ck.high - ck.low);
      const clv = ((ck.close - ck.low) - (ck.high - ck.close)) / rk;
      const vk = ck.volume || 0;
      deltaSum3 += clv * vk * (-revSide);
      volSum3 += vk;
    }
    const volDelta3Adverse = volSum3 > 0 ? Math.max(-1, Math.min(1, deltaSum3 / volSum3)) : 0;
    if (maxAdverseVolDelta3 > 0 && volDelta3Adverse > maxAdverseVolDelta3) {
      continue;
    }

    const snap = rawPivots.slice(-24).map(p => ({ ...p }));
    const legs = analyzeZigZagLegs(
      snap,
      params.minCandlesForLongLeg,
      params.longLegAtrMultiplier,
      params.maxBlueLegPercent,
      params.maxBreakoutAtrMultiplier,
      undefined,
      params.minCandlesForBlueLeg,
      params.blueLegAtrMultiplier
    );
    if (legs.length < 4) continue;

    const L1 = legs[legs.length - 1];
    const L2 = legs[legs.length - 2];
    const L3 = legs[legs.length - 3];
    const L4 = legs[legs.length - 4];
    const P1 = snap[snap.length - 1];
    const P2 = snap[snap.length - 2];
    const P3 = snap[snap.length - 3];
    const P4 = snap[snap.length - 4];
    const P5 = snap[snap.length - 5];

    const p1i = P1.candleIndex ?? i;
    const p2i = P2.candleIndex ?? Math.max(0, p1i - 5);
    const p3i = P3.candleIndex ?? Math.max(0, p2i - 5);
    const p4i = P4.candleIndex ?? Math.max(0, p3i - 5);

    const v1 = legVolStats(candles, p2i, p1i);
    const v2 = legVolStats(candles, p3i, p2i);
    const v3 = legVolStats(candles, p4i, p3i);

    const eps = 1e-9;
    const r12 = Math.min(5, L1.legPoints / Math.max(eps, L2.legPoints));
    const r13 = Math.min(5, L1.legPoints / Math.max(eps, L3.legPoints));
    const xa = Math.max(eps, Math.abs(P4.value - P5.value));
    const xb = Math.abs(P3.value - P4.value) / xa;
    const xd = Math.abs(P1.value - P4.value) / xa;
    const harmErr = Math.min(
      Math.abs(xb - 0.618) + Math.abs(xd - 0.786),
      Math.abs(xb - 0.45) + Math.abs(xd - 0.886),
      Math.abs(xb - 0.786) + Math.abs(xd - 1.272),
      Math.abs(xb - 0.50) + Math.abs(xd - 1.618),
      Math.abs(r13 - 1.0)
    );

    const c1 = colorNum(L1.color);
    const c2 = colorNum(L2.color);
    const c3 = colorNum(L3.color);
    const c4 = colorNum(L4.color);
    let ws = 0;
    for (let k = legs.length - 1; k >= Math.max(0, legs.length - 6); k--) {
      if (legs[k].color === 'white') ws++;
      else break;
    }

    const cr = Math.max(eps, c.high - c.low);
    const p1c = candles[p1i];
    const rsiC = rsiValues[i] ?? 50;
    const rsiP1 = rsiValues[p1i] ?? 50;
    const rsiP3 = rsiValues[p3i] ?? 50;

    const ema50ExtPct = ema50[i] > 0 ? ((entry - ema50[i]) / ema50[i]) * 100 * (-revSide) : 0;
    const ema600ExtPct = ema600[i] > 0 ? ((entry - ema600[i]) / ema600[i]) * 100 * (-revSide) : 0;
    const ema600Prev = ema600[Math.max(0, i - 48)];
    const ema600SlopeDir = ema600Prev > 0 ? ((ema600[i] - ema600Prev) / ema600Prev) * 100 * revSide : 0;
    const ref24h = candles[Math.max(0, i - 288)].close;
    const ret24hStretch = ref24h > 0 ? ((entry - ref24h) / ref24h) * 100 * (-revSide) : 0;
    const atrExpansion = atr100[i] > 0 ? Math.min(5, atr / atr100[i]) : 1;

    // v3 Causal Extensions (indices 34..45, strictly using candles 0..i)
    const isLongVal = isBuy ? 1 : 0;
    const ref15m = candles[Math.max(0, i - 3)].close;
    const ret15mStretch = ref15m > 0 ? Math.max(-25, Math.min(40, ((entry - ref15m) / ref15m) * 100 * (-revSide))) : 0;
    const ref1h = candles[Math.max(0, i - 12)].close;
    const ret1hStretch = ref1h > 0 ? Math.max(-35, Math.min(50, ((entry - ref1h) / ref1h) * 100 * (-revSide))) : 0;

    const upperWick = (c.high - Math.max(c.open, c.close)) / cr;
    const lowerWick = (Math.min(c.open, c.close) - c.low) / cr;
    const wickFor = isBuy ? lowerWick : upperWick;
    const wickAgainst = isBuy ? upperWick : lowerWick;

    let vol20Sum = 0;
    const v20Start = Math.max(0, i - 20);
    for (let k = v20Start; k < i; k++) vol20Sum += candles[k].volume || 0;
    const avgVol20 = Math.max(eps, vol20Sum / Math.max(1, i - v20Start));
    const confirmVolRatio = Math.min(10, (c.volume || 0) / avgVol20);

    let hi24 = -Infinity;
    let lo24 = Infinity;
    let dollarVol24 = 0;
    const d24Start = Math.max(0, i - 288);
    for (let k = d24Start; k <= i; k++) {
      const ck = candles[k];
      if (ck.high > hi24) hi24 = ck.high;
      if (ck.low < lo24) lo24 = ck.low;
      dollarVol24 += (ck.volume || 0) * ck.close;
    }
    const span24 = Math.max(eps, hi24 - lo24);
    const rangePos24hRaw = (entry - lo24) / span24;
    const rangePos24hSigned = isBuy ? 1 - rangePos24hRaw : rangePos24hRaw;
    const rangeWidth24hPct = Math.min(100, (span24 / entry) * 100);
    const dollarVolLog = Math.log10(Math.max(1, dollarVol24));

    let mean20 = 0;
    const bbStart = Math.max(0, i - 19);
    const bbLen = i - bbStart + 1;
    for (let k = bbStart; k <= i; k++) mean20 += candles[k].close;
    mean20 /= bbLen;
    let var20 = 0;
    for (let k = bbStart; k <= i; k++) {
      const d = candles[k].close - mean20;
      var20 += d * d;
    }
    const std20 = Math.max(eps, Math.sqrt(var20 / bbLen));
    const bbZSigned = Math.max(-6, Math.min(6, ((entry - mean20) / std20) * (-revSide)));

    const distFromP1Pct = (Math.abs(entry - P1.value) / entry) * 100;
    const maxStretchRef = Math.max(ema200ExtPct, ema600ExtPct, 0.5);
    const reboundRatio = Math.min(5, distFromP1Pct / maxStretchRef);
    const rsiSignedConf = isBuy ? 100 - rsiC : rsiC;
    const rsiSignedP1 = isBuy ? 100 - rsiP1 : rsiP1;
    const rsiCool = rsiSignedP1 - rsiSignedConf;

    // v4 Scale-Invariant & ContractSize-Free Causal Features (indices 46..51)
    const ema200ExtAtr = Math.max(-30, Math.min(50, ((entry - ema200[i]) / atr) * (-revSide)));
    const ema600ExtAtr = Math.max(-40, Math.min(60, ((entry - ema600[i]) / atr) * (-revSide)));
    let vol48Sum = 0;
    for (let k = fbStart; k <= i; k++) vol48Sum += candles[k].volume || 0;
    let vol288Sum = 0;
    for (let k = d24Start; k <= i; k++) vol288Sum += candles[k].volume || 0;
    const avgVol48 = vol48Sum / Math.max(1, fbLen);
    const avgVol288 = Math.max(eps, vol288Sum / Math.max(1, i - d24Start + 1));
    const volSurge4h24h = Math.min(10, avgVol48 / avgVol288);
    const activeBarRatio48 = 1 - flatBars48 / Math.max(1, fbLen);
    const ema50200SpreadAtr = Math.max(-25, Math.min(40, ((ema50[i] - ema200[i]) / atr) * (-revSide)));
    const p1ToEma50Atr = Math.max(-25, Math.min(40, ((P1.value - ema50[p1i]) / atr) * (-revSide)));

    // v4.5 Causal Market-Regime & Trend-vs-Chop Features (indices 52..57, strictly candles 0..i)
    let path48 = 0;
    let dirBars48 = 0;
    const er48Start = Math.max(1, i - 48);
    for (let k = er48Start; k <= i; k++) {
      const diff = candles[k].close - candles[k - 1].close;
      path48 += Math.abs(diff);
      if (diff * revSide > 0) dirBars48++;
      else if (diff * revSide < 0) dirBars48--;
    }
    const er48 = path48 > eps ? Math.min(1, Math.abs(entry - candles[er48Start - 1].close) / path48) : 0;
    let path288 = 0;
    const er288Start = Math.max(1, i - 288);
    for (let k = er288Start; k <= i; k++) {
      path288 += Math.abs(candles[k].close - candles[k - 1].close);
    }
    const er288 = path288 > eps ? Math.min(1, Math.abs(entry - candles[er288Start - 1].close) / path288) : 0;
    const ema200Prev = ema200[Math.max(0, i - 48)];
    const ema200SlopeDir = ema200Prev > 0 ? Math.max(-20, Math.min(20, ((ema200[i] - ema200Prev) / ema200Prev) * 100 * revSide)) : 0;
    const trendBarRatio48 = dirBars48 / Math.max(1, i - er48Start + 1);
    const pullbackVsStretch = Math.max(-25, Math.min(25, (-ema200ExtAtr) * er48));
    const distFromEma50SignedAtr = Math.max(-25, Math.min(25, ((entry - ema50[i]) / atr) * revSide));
    const distTo24hExtremeAtr = Math.min(20, (isBuy ? Math.abs(P1.value - lo24) : Math.abs(hi24 - P1.value)) / atr);

    // v12.5 Causal Exhaustion, Advanced RSI & Volume-Climax Absorption Features (indices 59..63)
    const adverseBodyRatio = ((c.close - c.open) / cr) * (-revSide);
    const progressAtr = Math.max(0.2, Math.abs(c.close - c.open) / Math.max(eps, atr));
    const effortVsResult = Math.max(-5, Math.min(10, (confirmVolRatio / progressAtr) * (1 - Math.max(0, adverseBodyRatio))));

    let rsiOverBars24 = 0;
    const r24Start = Math.max(0, i - 24);
    for (let k = r24Start; k < i; k++) {
      const rk = rsiValues[k] ?? 50;
      if (isBuy ? rk < 35 : rk > 65) rsiOverBars24++;
    }
    const rsiOverextBars24 = rsiOverBars24 / 24;

    const r3Val = rsi3Values[i] ?? 50;
    const r3Signed = isBuy ? 100 - r3Val : r3Val;
    let consecStreak = 0;
    for (let k = i; k >= Math.max(1, i - 12); k--) {
      const chg = (candles[k].close - candles[k - 1].close) * (-revSide);
      if (chg > 0) consecStreak++;
      else break;
    }
    const curBarRet = i > 0 && candles[i - 1].close > 0 ? ((c.close - candles[i - 1].close) / candles[i - 1].close) * (-revSide) : 0;
    let retRankCnt = 0;
    const pctRankStart = Math.max(1, i - 48);
    for (let k = pctRankStart; k < i; k++) {
      const rk = candles[k - 1].close > 0 ? ((candles[k].close - candles[k - 1].close) / candles[k - 1].close) * (-revSide) : 0;
      if (curBarRet > rk) retRankCnt++;
    }
    const connorsRsiSigned = (r3Signed + Math.min(100, consecStreak * 15) + (retRankCnt / Math.max(1, i - pctRankStart)) * 100) / 3;

    let pvSum48 = 0;
    let vwVolSum48 = 0;
    for (let k = fbStart; k <= i; k++) {
      const ck = candles[k];
      const tp = (ck.high + ck.low + ck.close) / 3;
      const vk = Math.max(eps, ck.volume || 0);
      pvSum48 += tp * vk;
      vwVolSum48 += vk;
    }
    const vwap48 = vwVolSum48 > 0 ? pvSum48 / vwVolSum48 : entry;
    const vwap48ExtAtr = Math.max(-25, Math.min(40, ((entry - vwap48) / Math.max(eps, atr)) * (-revSide)));

    const features = new Float32Array([
      atrPct,
      Math.abs(entry - P1.value) / atr,
      ((c.close - c.open) / cr) * revSide,
      c1,
      c2,
      (c1 === 1 ? 1 : 0) + (c2 === 1 ? 1 : 0) + (c3 === 1 ? 1 : 0) + (c4 === 1 ? 1 : 0),
      (c1 >= 2 ? 1 : 0) + (c2 >= 2 ? 1 : 0) + (c3 >= 2 ? 1 : 0) + (c4 >= 2 ? 1 : 0),
      ws,
      Math.min(40, L1.legAtrRatio),
      Math.min(40, (L1.legPoints / entry) * 100),
      L1.legAtrRatio / Math.max(1, L1.candleCount),
      r12,
      r13,
      Math.min(5, (L1.legPoints + L3.legPoints) / Math.max(eps, L2.legPoints + L4.legPoints)),
      Math.min(5, xd),
      Math.min(5, xb),
      Math.min(5, harmErr),
      Math.min(10, v1.avg / Math.max(eps, v2.avg)),
      Math.min(10, v1.avg / Math.max(eps, v3.avg)),
      Math.min(10, v1.total / Math.max(eps, v3.total)),
      v1.growth,
      Math.min(15, (p1c.volume || 0) / Math.max(eps, v1.avg)),
      (isBuy ? P1.value < P3.value : P1.value > P3.value) ? 1 : 0,
      Math.max(-10, Math.min(10, (isBuy ? P3.value - P1.value : P1.value - P3.value) / atr)),
      rsiSignedConf,
      rsiSignedP1,
      isBuy ? rsiP1 - rsiP3 : rsiP3 - rsiP1,
      Math.max(-30, Math.min(50, ema50ExtPct)),
      Math.max(-30, Math.min(60, ema200ExtPct)),
      Math.max(-40, Math.min(80, ema600ExtPct)),
      Math.max(-15, Math.min(15, ema600SlopeDir)),
      Math.max(-30, Math.min(60, ret4hStretch)),
      Math.max(-50, Math.min(100, ret24hStretch)),
      atrExpansion,
      isLongVal,
      ret15mStretch,
      ret1hStretch,
      wickFor,
      wickAgainst,
      confirmVolRatio,
      rangePos24hSigned,
      rangeWidth24hPct,
      dollarVolLog,
      bbZSigned,
      reboundRatio,
      rsiCool,
      ema200ExtAtr,
      ema600ExtAtr,
      volSurge4h24h,
      activeBarRatio48,
      ema50200SpreadAtr,
      p1ToEma50Atr,
      er48,
      er288,
      ema200SlopeDir,
      trendBarRatio48,
      pullbackVsStretch,
      distFromEma50SignedAtr,
      distTo24hExtremeAtr,
      effortVsResult,
      volDelta3Adverse,
      rsiOverextBars24,
      connorsRsiSigned,
      vwap48ExtAtr,
    ]);

    // Causal Smart Liquidity Pivot candidates within past lookback candles (default 300):
    // Priority 1: A / C / E pivots (start of bullish/bearish AB/CD/EF cycles) on the target side of entry
    // Priority 2: Opposite-side causal structural ZigZag swing pivots ('S') on the target side of entry
    // Raises genuine structural liquidity targeting coverage from ~15% (A/C/E-only) to ~90%+ while staying 100% causal.
    const aceCandidates: AceLiquidityCandidate[] = [];
    const seenPivotIdx = new Set<number>();
    const aceSnap = rawPivots.length > 120 ? rawPivots.slice(-120).map((p) => ({ ...p })) : rawPivots.map((p) => ({ ...p }));
    const aceLegs = analyzeZigZagLegs(
      aceSnap,
      params.minCandlesForLongLeg,
      params.longLegAtrMultiplier,
      params.maxBlueLegPercent,
      params.maxBreakoutAtrMultiplier,
      undefined,
      params.minCandlesForBlueLeg,
      params.blueLegAtrMultiplier
    );
    for (let li = 0; li < aceLegs.length; li++) {
      const leg = aceLegs[li];
      const lbl = leg.startLabel;
      if (lbl === 'A' || lbl === 'C' || lbl === 'E') {
        const pt = aceSnap[leg.startIndex];
        const pIdx = pt?.candleIndex ?? -1;
        const barsAgo = i - pIdx;
        if (pIdx >= 0 && barsAgo > 0 && barsAgo <= aceLookbackBars) {
          const validDir = isBuy ? (!leg.isUp && pt.value > entry) : (leg.isUp && pt.value < entry);
          if (validDir && !seenPivotIdx.has(pIdx)) {
            seenPivotIdx.add(pIdx);
            aceCandidates.push({ price: pt.value, label: lbl, barsAgo });
          }
        }
      }
    }
    // Priority 2: Causal opposite-side structural ZigZag swing pivots (excluding current P1)
    for (let pi = rawPivots.length - 2; pi >= 0; pi--) {
      const pt = rawPivots[pi];
      const pIdx = pt?.candleIndex ?? -1;
      const barsAgo = i - pIdx;
      if (barsAgo <= 0) continue;
      if (barsAgo > aceLookbackBars) break;
      const validSwing = isBuy
        ? pt.type === 'high' && pt.value > entry
        : pt.type === 'low' && pt.value < entry;
      if (validSwing && !seenPivotIdx.has(pIdx)) {
        seenPivotIdx.add(pIdx);
        aceCandidates.push({ price: pt.value, label: 'S', barsAgo });
      }
    }
    aceCandidates.sort((a, b) => {
      const pa = a.label === 'S' ? 1 : 0;
      const pb = b.label === 'S' ? 1 : 0;
      return pa - pb || a.barsAgo - b.barsAgo;
    });
    const nearestAce = aceCandidates.length > 0 ? aceCandidates[0] : undefined;
    const aceTargetPrice = nearestAce?.price;
    const aceTargetLabel = nearestAce?.label;
    const aceTargetBarsAgo = nearestAce?.barsAgo;

    events.push({
      candleIndex: i,
      time: c.time,
      close: entry,
      atr,
      side: isBuy ? 'BUY' : 'SELL',
      pivotPrice: P1.value,
      pivotTime: P1.time,
      l1Color: L1.color,
      features,
      patternLabelFa: describeMatchedPattern(features, L1.color),
      aceTargetPrice,
      aceTargetLabel,
      aceTargetBarsAgo,
      aceCandidates: aceCandidates.length > 0 ? aceCandidates : undefined,
    });
  }

  return events;
}

export function predictTreeScore(node: MlTreeNode, x: Float32Array): number {
  let cur = node;
  while (!cur.isLeaf) {
    const fIdx = cur.f!;
    const val = fIdx < x.length ? x[fIdx] : 0;
    cur = val <= cur.th! ? cur.l! : cur.r!;
  }
  return cur.v;
}

export function predictZigZagMlScore(model: ZigZagMlModel, x: Float32Array): number {
  let score = model.baseScore;
  const lr = model.learningRate;
  const trees = model.trees;
  for (let i = 0; i < trees.length; i++) {
    score += lr * predictTreeScore(trees[i], x);
  }
  if (model.objective === 'win_prob') {
    const clamped = Math.max(-15, Math.min(15, score));
    return 1 / (1 + Math.exp(-clamped));
  }
  return score;
}

// ============================================================================
// Pure-TypeScript Deterministic Histogram GBDT Trainer (v3)
// ============================================================================

export interface MlTrainingSample {
  symbol?: string;
  time: number;
  exitTime: number;
  side: 1 | -1;
  rMultiple: number;
  features: Float32Array;
  score?: number;
}

export interface MlTrainOptions {
  modelName: string;
  exchange: string;
  timeframe: string;
  datasetId: string;
  totalSymbols: number;
  zigzagParams: ZigZagMlParams;
  slAtrMult: number;
  minSlPct?: number;
  tpAtrMult: number;
  targetRR?: number;
  useAceLiquidityTarget?: boolean;
  acePivotLookbackCandles?: number;
  aceMinRR?: number;
  aceMaxRR?: number;
  beTriggerR?: number;
  beLockR?: number;
  timeStopCandles: number;
  minAtrPct: number;
  minStretchPct?: number;
  max3BarMovePct?: number;
  maxAdverseVolDelta3?: number;
  numTrees?: number;
  learningRate?: number;
  maxDepth?: number;
  minLeafSamples?: number;
  l2Lambda?: number;
  topPercent?: number;
  objective?: 'expected_r' | 'win_prob' | 'blended';
  sideFilter?: 'BOTH' | 'BUY' | 'SELL';
  colSample?: number;
}

const QUANTILE_STUMP_BINS = 8;

function evaluateSplitSamples(arr: MlTrainingSample[]): MlSplitMetrics {
  const n = arr.length;
  let w = 0;
  let sum = 0;
  let pos = 0;
  let neg = 0;
  let ln = 0;
  let lsum = 0;
  let sn = 0;
  let ssum = 0;

  for (let i = 0; i < n; i++) {
    const e = arr[i];
    sum += e.rMultiple;
    if (e.rMultiple > 0) {
      w++;
      pos += e.rMultiple;
    } else {
      neg += Math.abs(e.rMultiple);
    }
    if (e.side === 1) {
      ln++;
      lsum += e.rMultiple;
    } else {
      sn++;
      ssum += e.rMultiple;
    }
  }

  // Causal 1-position portfolio with ML score & symbol deterministic tie-breaking (identical to BacktestScannerModal)
  const sorted = [...arr].sort(
    (a, b) =>
      a.time - b.time ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (a.symbol || '').localeCompare(b.symbol || '')
  );
  let busy = 0;
  let pn = 0;
  let pw = 0;
  let psum = 0;
  let ppos = 0;
  let pneg = 0;
  let eq = 0;
  let pk = 0;
  let dd = 0;

  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    if (e.time <= busy) continue;
    busy = e.exitTime;
    pn++;
    psum += e.rMultiple;
    if (e.rMultiple > 0) {
      pw++;
      ppos += e.rMultiple;
    } else {
      pneg += Math.abs(e.rMultiple);
    }
    eq += e.rMultiple;
    if (eq > pk) pk = eq;
    if (pk - eq > dd) dd = pk - eq;
  }

  return {
    totalSignals: n,
    winRate: n ? Number(((w / n) * 100).toFixed(2)) : 0,
    avgR: n ? Number((sum / n).toFixed(4)) : 0,
    sumR: Number(sum.toFixed(2)),
    profitFactor: neg > 0 ? Number((pos / neg).toFixed(2)) : n > 0 ? 99 : 0,
    longCount: ln,
    longAvgR: ln ? Number((lsum / ln).toFixed(4)) : 0,
    shortCount: sn,
    shortAvgR: sn ? Number((ssum / sn).toFixed(4)) : 0,
    portfolioTrades: pn,
    portfolioWinRate: pn ? Number(((pw / pn) * 100).toFixed(2)) : 0,
    portfolioSumR: Number(psum.toFixed(2)),
    portfolioProfitFactor: pneg > 0 ? Number((ppos / pneg).toFixed(2)) : pn > 0 ? 99 : 0,
    portfolioMaxDdR: Number(dd.toFixed(2)),
  };
}

export function simulateCausalOutcome(
  candles: CandleData[],
  entryIdx: number,
  side: 1 | -1,
  slDist: number,
  tpDist: number,
  maxBars: number,
  feeEntry = 0.0006,
  feeExit = 0.0006,
  slSlip = 0.0004,
  beTriggerR = 0,
  beLockR = 0
): { rMultiple: number; exitTime: number } {
  const entry = candles[entryIdx].close;
  if (entry <= 0 || slDist <= 0 || tpDist <= 0) {
    return { rMultiple: 0, exitTime: candles[entryIdx].time };
  }
  let sl = side === 1 ? entry - slDist : entry + slDist;
  const tp = side === 1 ? entry + tpDist : entry - tpDist;
  const endIdx = Math.min(candles.length - 1, entryIdx + maxBars);
  let exitPrice = candles[endIdx].close;
  let exitTime = candles[endIdx].time;
  let beMoved = false;

  for (let k = entryIdx + 1; k <= endIdx; k++) {
    const c = candles[k];
    if (side === 1) {
      if (c.low <= sl) {
        exitPrice = sl * (1 - slSlip);
        exitTime = c.time;
        break;
      }
      if (c.high >= tp) {
        exitPrice = tp;
        exitTime = c.time;
        break;
      }
      if (beTriggerR > 0 && !beMoved && c.high >= entry + slDist * beTriggerR) {
        beMoved = true;
        sl = entry + slDist * beLockR;
      }
    } else {
      if (c.high >= sl) {
        exitPrice = sl * (1 + slSlip);
        exitTime = c.time;
        break;
      }
      if (c.low <= tp) {
        exitPrice = tp;
        exitTime = c.time;
        break;
      }
      if (beTriggerR > 0 && !beMoved && c.low <= entry - slDist * beTriggerR) {
        beMoved = true;
        sl = entry - slDist * beLockR;
      }
    }
  }
  const rawPnl = side === 1 ? exitPrice - entry : entry - exitPrice;
  const fees = entry * feeEntry + exitPrice * feeExit;
  return { rMultiple: (rawPnl - fees) / slDist, exitTime };
}

interface SingleSideCoreResult {
  baseScore: number;
  trees: MlTreeNode[];
  featGain: Float64Array;
}

/**
 * v12 Zero-Overfit Downside-Sortino & 4-Block Regime-Consistent Trainer:
 * - Applies exact 1 / hourCount cluster de-weighting so simultaneous market-wide dumps/pumps
 *   never dominate feature importance over single-position trade quality.
 * - Optimizes Bayesian-shrunken Weighted Downside-Sortino (μ_w / sqrt(E_w[min(0, r)^2] + prior)),
 *   quadratically penalizing full stop-outs to simultaneously improve Annualized & Per-Trade Sharpe/SNR,
 *   Annualized & Per-Trade Sortino, Positive Trade/Daily Skewness, Low Excess Kurtosis, R-Squared,
 *   and Ulcer Index.
 * - Enforces 4-sub-block chronological consistency inside Train (>=3/4 positive blocks),
 *   strict NO-INVERSION guard (extreme tail MUST beat middle Q35..Q65), Validation agreement,
 *   and greedy collinearity pruning (|r| <= 0.55, max 10 independent features per side).
 */
function buildHourClusterWeights(arr: MlTrainingSample[]): Float64Array {
  const n = arr.length;
  const wArr = new Float64Array(n);
  if (n === 0) return wArr;
  const isMs = arr[0].time > 1e12;
  const hourDiv = isMs ? 3600000 : 3600;
  const counts = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const h = Math.floor(arr[i].time / hourDiv);
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  let sw = 0;
  for (let i = 0; i < n; i++) {
    const h = Math.floor(arr[i].time / hourDiv);
    const wi = 1 / (counts.get(h) || 1);
    wArr[i] = wi;
    sw += wi;
  }
  const sc = n / Math.max(1e-9, sw);
  for (let i = 0; i < n; i++) wArr[i] *= sc;
  return wArr;
}

function weightedSortinoMetric(
  arr: MlTrainingSample[],
  w: Float64Array,
  mask: (s: MlTrainingSample) => boolean,
  priorN: number,
  objective: 'expected_r' | 'win_prob' | 'blended'
): number {
  if (objective === 'win_prob') {
    let pos = priorN * 0.5;
    let neg = priorN * 0.5;
    for (let i = 0; i < arr.length; i++) {
      if (!mask(arr[i])) continue;
      if (arr[i].rMultiple >= 0.08) pos += w[i];
      else neg += w[i];
    }
    return Math.log(pos / Math.max(1e-9, neg));
  }

  let sw = 0;
  let swr = 0;
  let swDownSq = 0;
  for (let i = 0; i < arr.length; i++) {
    if (!mask(arr[i])) continue;
    const wi = w[i];
    const r = arr[i].rMultiple;
    const val =
      objective === 'blended'
        ? (r >= 0.08 ? 0.30 : -0.30) + 0.70 * Math.max(-1.2, Math.min(2.5, r))
        : r;
    sw += wi;
    swr += wi * val;
    if (val < 0) {
      swDownSq += wi * val * val;
    }
  }
  const denom = sw + priorN;
  const mean = swr / Math.max(1e-9, denom);
  const downDev = Math.sqrt((swDownSq + 0.16 * priorN) / Math.max(1e-9, denom));
  return downDev > 1e-6 ? mean / downDev : 0;
}

function trainSortinoSideCore(
  train: MlTrainingSample[],
  val: MlTrainingSample[],
  opts: {
    lr: number;
    lambda: number;
    objective: 'expected_r' | 'win_prob' | 'blended';
    maxFeatures?: number;
    corrCap?: number;
    tailFrac?: number;
  }
): SingleSideCoreResult {
  const { lr, lambda, objective } = opts;
  const maxFeatures = opts.maxFeatures ?? 10;
  const corrCap = opts.corrCap ?? 0.55;
  const tailFrac = opts.tailFrac ?? 0.15;
  const n = train.length;
  const featGain = new Float64Array(ML_NUM_FEATURES);
  const trees: MlTreeNode[] = [];

  if (n < 20) {
    return { baseScore: 0, trees, featGain };
  }

  const calcFeatCorr = (arr: MlTrainingSample[], f1: number, f2: number): number => {
    const len = arr.length;
    if (len < 10) return 0;
    let m1 = 0, m2 = 0;
    for (let i = 0; i < len; i++) {
      m1 += f1 < arr[i].features.length ? arr[i].features[f1] : 0;
      m2 += f2 < arr[i].features.length ? arr[i].features[f2] : 0;
    }
    m1 /= len;
    m2 /= len;
    let cov = 0, v1 = 0, v2 = 0;
    for (let i = 0; i < len; i++) {
      const d1 = (f1 < arr[i].features.length ? arr[i].features[f1] : 0) - m1;
      const d2 = (f2 < arr[i].features.length ? arr[i].features[f2] : 0) - m2;
      cov += d1 * d2;
      v1 += d1 * d1;
      v2 += d2 * d2;
    }
    return v1 > 1e-12 && v2 > 1e-12 ? cov / Math.sqrt(v1 * v2) : 0;
  };

  const wTr = buildHourClusterWeights(train);
  const wVa = buildHourClusterWeights(val);
  const q1 = Math.floor(n * 0.25);
  const q2 = Math.floor(n * 0.50);
  const q3 = Math.floor(n * 0.75);
  const blocks = [
    train.slice(0, q1),
    train.slice(q1, q2),
    train.slice(q2, q3),
    train.slice(q3),
  ];
  const wBlocks = blocks.map(buildHourClusterWeights);

  const baseTr = weightedSortinoMetric(train, wTr, () => true, 8, objective);
  const baseVa = weightedSortinoMetric(val, wVa, () => true, 8, objective);

  const strictCands: { fi: number; dir: 1 | -1; score: number }[] = [];
  const relaxedCands: { fi: number; dir: 1 | -1; score: number }[] = [];

  for (let fi = 0; fi < ML_NUM_FEATURES; fi++) {
    // Exclude f=42 (raw dollar_vol_log: XT contractSize varies 100,000x) and f=34 (isLong direction router)
    if (fi === 42 || fi === 34) continue;
    const vals = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      vals[i] = fi < train[i].features.length ? train[i].features[fi] : 0;
    }
    vals.sort();
    const qLo = vals[Math.floor(n * tailFrac)];
    const qHi = vals[Math.floor(n * (1 - tailFrac))];
    const q35 = vals[Math.floor(n * 0.35)];
    const q65 = vals[Math.floor(n * 0.65)];
    if (qHi <= qLo + 1e-7) continue;

    const trHi = weightedSortinoMetric(train, wTr, (s) => (fi < s.features.length ? s.features[fi] : 0) >= qHi, 10, objective);
    const trLo = weightedSortinoMetric(train, wTr, (s) => (fi < s.features.length ? s.features[fi] : 0) <= qLo, 10, objective);
    const trMid = weightedSortinoMetric(train, wTr, (s) => {
      const xv = fi < s.features.length ? s.features[fi] : 0;
      return xv >= q35 && xv <= q65;
    }, 10, objective);
    const vaHi = weightedSortinoMetric(val, wVa, (s) => (fi < s.features.length ? s.features[fi] : 0) >= qHi, 8, objective);
    const vaLo = weightedSortinoMetric(val, wVa, (s) => (fi < s.features.length ? s.features[fi] : 0) <= qLo, 8, objective);

    for (const dir of [1, -1] as const) {
      const trTail = dir === 1 ? trHi : trLo;
      const trOpp = dir === 1 ? trLo : trHi;
      const vaTail = dir === 1 ? vaHi : vaLo;
      const vaOpp = dir === 1 ? vaLo : vaHi;

      const trLift = trTail - baseTr;
      const trSpread = trTail - trOpp;
      const trNoInvert = trTail - trMid;
      const vaLift = vaTail - baseVa;
      const vaSpread = vaTail - vaOpp;

      if (trLift > 0.025 && trSpread > 0.05 && trNoInvert > 0.01 && vaLift > 0.01 && vaSpread > 0.02) {
        let posBlocks = 0;
        let minBlockSp = Infinity;
        for (let bi = 0; bi < 4; bi++) {
          const sp =
            weightedSortinoMetric(blocks[bi], wBlocks[bi], (s) => (dir === 1 ? s.features[fi] >= qHi : s.features[fi] <= qLo), 6, objective) -
            weightedSortinoMetric(blocks[bi], wBlocks[bi], (s) => (dir === 1 ? s.features[fi] <= qLo : s.features[fi] >= qHi), 6, objective);
          if (sp > 0.01) posBlocks++;
          if (sp < minBlockSp) minBlockSp = sp;
        }
        if (posBlocks >= 3 && minBlockSp > -0.15) {
          const sc = Math.sqrt(trLift * vaLift) + 0.45 * Math.sqrt(trSpread * vaSpread);
          strictCands.push({ fi, dir, score: sc });
        } else if (posBlocks >= 2 && minBlockSp > -0.18) {
          const sc = (Math.sqrt(trLift * vaLift) + 0.40 * Math.sqrt(trSpread * vaSpread)) * 0.70;
          relaxedCands.push({ fi, dir, score: sc });
        }
      } else if (trLift > 0.005 && trSpread > 0.015 && vaSpread > 0) {
        const sc =
          (Math.sqrt(Math.max(0.00001, trLift * Math.max(0.001, vaLift))) +
            0.25 * Math.sqrt(Math.max(0.00001, trSpread * vaSpread))) *
          0.50;
        relaxedCands.push({ fi, dir, score: sc });
      }
    }
  }

  strictCands.sort((a, b) => b.score - a.score);
  relaxedCands.sort((a, b) => b.score - a.score);

  const chosen: { fi: number; dir: 1 | -1; score: number }[] = [];
  for (const c of strictCands) {
    if (chosen.length >= maxFeatures) break;
    if (chosen.some((ch) => ch.fi === c.fi)) continue;
    if (!chosen.some((ch) => Math.abs(calcFeatCorr(train, c.fi, ch.fi)) > corrCap)) {
      chosen.push(c);
    }
  }
  // Small-dataset graceful fallback so 1h/4h or short datasets never end up empty
  if (chosen.length < 5) {
    for (const c of [...strictCands, ...relaxedCands]) {
      if (chosen.length >= 7) break;
      if (chosen.some((ch) => ch.fi === c.fi)) continue;
      if (!chosen.some((ch) => Math.abs(calcFeatCorr(train, c.fi, ch.fi)) > corrCap + 0.08)) {
        chosen.push(c);
      }
    }
  }

  const sumScore = chosen.reduce((a, b) => a + b.score, 0) || 1;
  const leafPrior = Math.max(10, Math.min(45, lambda / 10));
  const safeLr = lr > 1e-6 ? lr : 1.0;
  const quantiles = [0.12, 0.25, 0.40, 0.55, 0.70, 0.85, 0.92];

  for (let ci = 0; ci < chosen.length; ci++) {
    const ch = chosen[ci];
    const fi = ch.fi;
    const vals = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      vals[i] = fi < train[i].features.length ? train[i].features[fi] : 0;
    }
    vals.sort();
    const thrs: number[] = [];
    for (let qi = 0; qi < quantiles.length; qi++) {
      const v = vals[Math.floor(quantiles[qi] * n)];
      if (!thrs.length || v > thrs[thrs.length - 1] + 1e-7) thrs.push(v);
    }
    if (thrs.length === 0) continue;

    const fw = ((ch.score / sumScore) * (chosen.length / 6)) / thrs.length;
    let featSpread = 0;

    for (let ti = 0; ti < thrs.length; ti++) {
      const thr = thrs[ti];
      const lvRaw =
        weightedSortinoMetric(train, wTr, (s) => (fi < s.features.length ? s.features[fi] : 0) <= thr, leafPrior, objective) -
        baseTr;
      const rvRaw =
        weightedSortinoMetric(train, wTr, (s) => (fi < s.features.length ? s.features[fi] : 0) > thr, leafPrior, objective) -
        baseTr;
      const lv = lvRaw * fw;
      const rv = rvRaw * fw;
      if ((rv - lv) * ch.dir > 0) {
        featSpread += Math.abs(rv - lv);
        trees.push({
          isLeaf: false,
          v: 0,
          f: fi,
          th: Number(thr.toFixed(5)),
          l: { isLeaf: true, v: Number((lv / safeLr).toFixed(5)) },
          r: { isLeaf: true, v: Number((rv / safeLr).toFixed(5)) },
        });
      }
    }
    featGain[fi] += Number((ch.score * 100 + featSpread * 400).toFixed(4));
  }

  return {
    baseScore: baseTr,
    trees,
    featGain,
  };
}

export function trainZigZagMlModel(
  rawSamples: MlTrainingSample[],
  options: MlTrainOptions
): ZigZagMlModel {
  // 100% deterministic canonical sort on the full market event stream FIRST so
  // Train / Validation / OOS time boundaries stay aligned with overall market activity
  // regardless of whether sideFilter is SELL, BUY, or BOTH.
  const allCanonical = [...rawSamples].sort(
    (a, b) =>
      a.time - b.time ||
      (a.symbol || '').localeCompare(b.symbol || '') ||
      a.side - b.side
  );

  const sideFilter = options.sideFilter ?? 'BOTH';
  const samples = sideFilter === 'BOTH'
    ? allCanonical
    : allCanonical.filter((s) => (sideFilter === 'BUY' ? s.side === 1 : s.side === -1));

  if (samples.length < 200) {
    throw new Error(`تعداد نمونه‌های زیگزاگ کافی نیست (${samples.length} نمونه). حداقل ۲۰۰ رویداد لازم است.`);
  }

  // Automatic 20% deterministic Unseen-Symbol holdout when enough symbols & samples exist
  const uniqueSymbols = Array.from(new Set(allCanonical.map((s) => s.symbol).filter(Boolean) as string[])).sort();
  const unseenSymbolSet = new Set<string>();
  if (uniqueSymbols.length >= 20 && samples.length >= 1200) {
    for (let i = 0; i < uniqueSymbols.length; i++) {
      if (i % 5 === 0) unseenSymbolSet.add(uniqueSymbols[i]);
    }
  }

  // Strict chronological 45% Train / 25% Validation / 30% Untouched OOS Test split
  const i45All = Math.floor(allCanonical.length * 0.45);
  const i70All = Math.floor(allCanonical.length * 0.70);
  const t45 = allCanonical[i45All].time;
  const t70 = allCanonical[i70All].time;

  let train = samples.filter((s) => s.time < t45 && (!s.symbol || !unseenSymbolSet.has(s.symbol)));
  let val = samples.filter((s) => s.time >= t45 && s.time < t70 && (!s.symbol || !unseenSymbolSet.has(s.symbol)));
  let oos = samples.filter((s) => s.time >= t70);

  // Guard against boundary timestamp ties on higher-timeframe / 1-month datasets
  if (train.length < 100 || val.length < 40 || oos.length < 25) {
    const i45 = Math.floor(samples.length * 0.45);
    const i70 = Math.floor(samples.length * 0.70);
    train = samples.slice(0, i45).filter((s) => !s.symbol || !unseenSymbolSet.has(s.symbol));
    val = samples.slice(i45, i70).filter((s) => !s.symbol || !unseenSymbolSet.has(s.symbol));
    oos = samples.slice(i70);
  }

  const unseenOos = unseenSymbolSet.size > 0
    ? samples.filter((s) => s.time >= t70 && !!s.symbol && unseenSymbolSet.has(s.symbol))
    : [];

  if (train.length < 80 || val.length < 25) {
    throw new Error(`تعداد نمونه‌های آموزش (${train.length}) یا اعتبارسنجی (${val.length}) کافی نیست.`);
  }

  const lr = 1.0;
  const maxDepth = 1;
  const lambda = options.l2Lambda ?? 220;
  const topPercent = options.topPercent ?? 4.5;
  const objective = options.objective ?? 'expected_r';
  const targetRR = options.targetRR ?? (options.slAtrMult > 0 ? options.tpAtrMult / options.slAtrMult : 1.80);
  const beTriggerR = options.beTriggerR ?? 0.75;
  const beLockR = options.beLockR ?? 0.25;
  const isLogLoss = objective === 'win_prob';

  // v12 Dual-Side Downside-Sortino Architecture with Adaptive Validation-Sortino Side Balance:
  // Longs (capitulation dumps) and Shorts (exhausted rally rejections) exhibit asymmetric volatility
  // & trend-slope physics (e.g., atr_expansion helps Long V-bottoms while ema200_slope_dir protects
  // Shorts from parabolic pumps). Fitting dedicated monotonic Sortino cores routed cleanly via f[34]
  // with Validation-Sortino side calibration maximizes Sharpe, Sortino, R-Squared, Skewness & Ulcer.
  const trainL = train.filter((s) => s.side === 1);
  const valL = val.filter((s) => s.side === 1);
  const trainS = train.filter((s) => s.side === -1);
  const valS = val.filter((s) => s.side === -1);

  let finalBaseScore = 0;
  let finalTrees: MlTreeNode[] = [];
  const finalFeatGain = new Float64Array(ML_NUM_FEATURES);
  let scoreThreshold = 0;

  const evalCore = (core: SingleSideCoreResult, x: Float32Array): number => {
    let s = core.baseScore;
    for (let i = 0; i < core.trees.length; i++) s += lr * predictTreeScore(core.trees[i], x);
    return s;
  };

  if (sideFilter === 'BOTH' && trainL.length >= 50 && valL.length >= 15 && trainS.length >= 50 && valS.length >= 15) {
    const longCore = trainSortinoSideCore(trainL, valL, {
      lr,
      lambda,
      objective,
      maxFeatures: 10,
      corrCap: 0.55,
      tailFrac: 0.15,
    });
    const shortCore = trainSortinoSideCore(trainS, valS, {
      lr,
      lambda,
      objective,
      maxFeatures: 10,
      corrCap: 0.55,
      tailFrac: 0.15,
    });

    // Adaptive Validation-Sortino Side Balance (strictly zero OOS leakage):
    // Tightens the weaker side's top-quantile smoothly within [0.55x .. 1.0x] of topPercent
    const wVaL = buildHourClusterWeights(valL);
    const wVaS = buildHourClusterWeights(valS);
    const rawVaL = valL.map((s) => evalCore(longCore, s.features));
    const rawVaS = valS.map((s) => evalCore(shortCore, s.features));
    const sortedVaL = [...rawVaL].sort((a, b) => b - a);
    const sortedVaS = [...rawVaS].sort((a, b) => b - a);

    const baseCutL = sortedVaL[Math.max(0, Math.min(sortedVaL.length - 1, Math.floor((sortedVaL.length * topPercent) / 100)))] ?? 0;
    const baseCutS = sortedVaS[Math.max(0, Math.min(sortedVaS.length - 1, Math.floor((sortedVaS.length * topPercent) / 100)))] ?? 0;
    const vsL = weightedSortinoMetric(valL, wVaL, (s) => evalCore(longCore, s.features) >= baseCutL, 5, objective);
    const vsS = weightedSortinoMetric(valS, wVaS, (s) => evalCore(shortCore, s.features) >= baseCutS, 5, objective);

    const bestVs = Math.max(vsL, vsS, 0.1);
    const ratioL = Math.max(0.55, Math.min(1.0, (vsL + 0.15) / (bestVs + 0.15)));
    const ratioS = Math.max(0.55, Math.min(1.0, (vsS + 0.15) / (bestVs + 0.15)));

    const pctL = topPercent * ratioL;
    const pctS = topPercent * ratioS;
    const thL = sortedVaL[Math.max(0, Math.min(sortedVaL.length - 1, Math.floor((sortedVaL.length * pctL) / 100)))] ?? 0;
    const thS = sortedVaS[Math.max(0, Math.min(sortedVaS.length - 1, Math.floor((sortedVaS.length * pctS) / 100)))] ?? 0;

    // Align Long and Short ensembles onto one unified margin scale where score >= 0 triggers entry
    finalBaseScore = 0;
    const zeroLeaf: MlTreeNode = { isLeaf: true, v: 0 };
    finalTrees.push({
      isLeaf: false,
      v: 0,
      f: 34,
      th: 0.5,
      l: { isLeaf: true, v: Number((shortCore.baseScore - thS).toFixed(5)) },
      r: { isLeaf: true, v: Number((longCore.baseScore - thL).toFixed(5)) },
    });

    const maxLen = Math.max(longCore.trees.length, shortCore.trees.length);
    for (let i = 0; i < maxLen; i++) {
      finalTrees.push({
        isLeaf: false,
        v: 0,
        f: 34,
        th: 0.5,
        l: shortCore.trees[i] ?? zeroLeaf,
        r: longCore.trees[i] ?? zeroLeaf,
      });
    }

    for (let fi = 0; fi < ML_NUM_FEATURES; fi++) {
      finalFeatGain[fi] = Number((longCore.featGain[fi] + shortCore.featGain[fi]).toFixed(4));
    }
    scoreThreshold = isLogLoss ? 0.5 : 0;
  } else {
    const coreRes = trainSortinoSideCore(train, val, {
      lr,
      lambda,
      objective,
      maxFeatures: 10,
      corrCap: 0.55,
      tailFrac: 0.15,
    });
    finalBaseScore = coreRes.baseScore;
    finalTrees = coreRes.trees;
    for (let fi = 0; fi < ML_NUM_FEATURES; fi++) finalFeatGain[fi] = coreRes.featGain[fi];

    const predictSingle = (x: Float32Array) => {
      let s = finalBaseScore;
      for (let i = 0; i < finalTrees.length; i++) s += lr * predictTreeScore(finalTrees[i], x);
      return isLogLoss ? 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, s)))) : s;
    };
    const valScores = val.map((s) => predictSingle(s.features)).sort((a, b) => b - a);
    const cutIdx = Math.max(0, Math.min(valScores.length - 1, Math.floor((valScores.length * topPercent) / 100)));
    scoreThreshold = Math.floor((valScores[cutIdx] ?? 0.05) * 1e5) / 1e5;
  }

  const predictLocal = (x: Float32Array) => {
    let s = finalBaseScore;
    for (let i = 0; i < finalTrees.length; i++) s += lr * predictTreeScore(finalTrees[i], x);
    if (isLogLoss) {
      return 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, s))));
    }
    return s;
  };

  const valScored = val.map((s) => ({ ...s, score: predictLocal(s.features) }));
  const selTr = train.map((s) => ({ ...s, score: predictLocal(s.features) })).filter((s) => s.score >= scoreThreshold);
  const selVa = valScored.filter((s) => s.score >= scoreThreshold);
  const selOos = oos.map((s) => ({ ...s, score: predictLocal(s.features) })).filter((s) => s.score >= scoreThreshold);
  const selUnseenOos = unseenOos
    .map((s) => ({ ...s, score: predictLocal(s.features) }))
    .filter((s) => s.score >= scoreThreshold);

  const totalGain = Array.from(finalFeatGain).reduce((a, b) => a + b, 0) || 1;
  const featureImportance = ML_FEATURE_NAMES.map((name, idx) => ({
    name,
    gain: Number(finalFeatGain[idx].toFixed(2)),
    weightPct: Number(((finalFeatGain[idx] / totalGain) * 100).toFixed(2)),
  })).sort((a, b) => b.gain - a.gain);

  const patDefs: { name: string; rule: string; category: MlFeatureCategory; test: (f: Float32Array) => boolean }[] = [
    { name: 'کشیدگی شدید از EMA200 و EMA600 (لانگ و شورت)', rule: 'EMA200 Ext ≥ 6% or EMA600 Ext ≥ 8%', category: 'structure', test: f => f[28] >= 6 || f[29] >= 8 },
    { name: 'کلایمکس حجم در پیوت P1 و کندل تایید', rule: 'Confirm Vol ≥ 1.3x or P1 Climax ≥ 1.6x', category: 'volume', test: f => (f[39] ?? 0) >= 1.3 || f[21] >= 1.6 },
    { name: 'ورود دقیق نزدیک پیوت (عدم تعقیب قیمت)', rule: 'Confirm Dist ≤ 2.5 ATR & Range 24h ≥ 12%', category: 'structure', test: f => f[1] <= 2.5 && (f[41] ?? 0) >= 12 },
    { name: 'ساختار هارمونیک و تخلیه موج (L1/L2 و L1/L3)', rule: 'r12 < 1.0 or r13 < 1.0 & Harmonic Error < 0.45', category: 'harmonic', test: f => f[11] < 1.0 || f[12] < 1.0 || f[16] < 0.45 },
    { name: 'بازگشت لگ غول‌پیکر (سبز/قرمز) با استاپ ضداسویپ', rule: 'L1 = Giant (Green/Red) & ML Score ≥ Threshold', category: 'legs', test: f => f[3] === 1 },
    { name: 'بازگشت لگ آبی استراتژی ۲ (CD/EF) با محافظ سر‌به‌سر', rule: 'L1 = Blue/Dark-Blue (CD/EF) & Anti-Sweep SL', category: 'legs', test: f => f[3] === 2 || f[3] === 3 },
  ];

  const discoveredPatterns: MlDiscoveredPattern[] = patDefs.map(pd => {
    const trP = selTr.filter(s => pd.test(s.features));
    const oosP = selOos.filter(s => pd.test(s.features));
    const trM = evaluateSplitSamples(trP);
    const oosM = evaluateSplitSamples(oosP);
    return {
      name: pd.name,
      rule: pd.rule,
      category: pd.category,
      trainCount: trM.totalSignals,
      trainWinRate: Number(trM.winRate.toFixed(1)),
      trainAvgR: Number(trM.avgR.toFixed(3)),
      trainPf: trM.profitFactor,
      oosCount: oosM.totalSignals,
      oosWinRate: Number(oosM.winRate.toFixed(1)),
      oosAvgR: Number(oosM.avgR.toFixed(3)),
      oosPf: oosM.profitFactor,
    };
  });

  return {
    id: `ml_zz_${Date.now()}`,
    name: options.modelName,
    version: 12,
    exchange: options.exchange,
    timeframe: options.timeframe,
    datasetId: options.datasetId,
    createdAt: new Date().toISOString(),
    zigzagParams: options.zigzagParams,
    slAtrMult: options.slAtrMult,
    minSlPct: options.minSlPct ?? 4.5,
    tpAtrMult: options.tpAtrMult,
    targetRR: Number(targetRR.toFixed(2)),
    useAceLiquidityTarget: Boolean(options.useAceLiquidityTarget),
    acePivotLookbackCandles: options.acePivotLookbackCandles ?? 360,
    aceMinRR: options.aceMinRR ?? 1.3,
    aceMaxRR: options.aceMaxRR ?? 2.8,
    beTriggerR: Number(beTriggerR.toFixed(2)),
    beLockR: Number(beLockR.toFixed(2)),
    timeStopCandles: options.timeStopCandles,
    minAtrPct: options.minAtrPct,
    minStretchPct: options.minStretchPct ?? 4.0,
    max3BarMovePct: options.max3BarMovePct ?? 14,
    maxAdverseVolDelta3: options.maxAdverseVolDelta3 ?? 0.72,
    baseScore: Number(finalBaseScore.toFixed(5)),
    learningRate: lr,
    maxDepth,
    l2Lambda: lambda,
    objective,
    sideFilter,
    scoreThreshold,
    topPercent,
    featureNames: ML_FEATURE_NAMES,
    trees: finalTrees,
    featureImportance,
    metrics: {
      totalSymbols: options.totalSymbols,
      totalEvents: samples.length,
      train: evaluateSplitSamples(selTr),
      validation: evaluateSplitSamples(selVa),
      oos: evaluateSplitSamples(selOos),
      ...(selUnseenOos.length > 0 ? { unseenSymbolsOos: evaluateSplitSamples(selUnseenOos) } : {}),
    },
    discoveredPatterns,
  };
}

// ============================================================================
// Runtime Active Model Registry (Shared by Backtest, Chart, and Live Trading)
// ============================================================================

let activeMlModel: ZigZagMlModel | null = null;
let defaultModelFactory: (() => ZigZagMlModel) | null = null;

export function registerDefaultMlModelFactory(factory: () => ZigZagMlModel): void {
  defaultModelFactory = factory;
}

export function getActiveMlModel(): ZigZagMlModel {
  if (!activeMlModel && defaultModelFactory) {
    activeMlModel = defaultModelFactory();
  }
  if (!activeMlModel) {
    throw new Error('ZigZag ML model not initialized yet.');
  }
  return activeMlModel;
}

export function setActiveMlModel(model: ZigZagMlModel): void {
  activeMlModel = model;
}

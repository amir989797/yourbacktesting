import { registerDefaultMlModelFactory, type ZigZagMlModel } from './zigzagMlEngine';

// Verified v10 Bidirectional Dual-Side Monotonic Additive Quantile-Stump Champion Model:
// - Trained on ALL 497 active pure-crypto XT.COM USDT perpetuals over 90 days (ZERO coin filtering; TradFi/Stocks excluded)
// - Bidirectional (sideFilter='BOTH'): Separate Long & Short monotonic quantile-stump ensembles routed by f[34] with Val quantile alignment
// - minStretchPct=4.75%, SL=max(4.5%, 5.5*ATR), R:R=1.60, BE Trigger 0.45R -> Lock +0.15R, Time-Stop 168 bars (14h), L2=220, Top 4.0%
// - Full 90D 1-Pos: 184tr (66L/118S) WR:69.0% PF:1.57 Net:+28.8R DD:5.4R | Multi-Pos: 408tr WR:72.8% PF:1.83
// - Live 1M Backtest (497 coins): Multi 97tr (39L/58S) WR:73.2% PF:1.78 | 1-Pos 57tr (22L/35S) WR:73.7% PF:1.66
// - Strict zero-leakage 45% Train / 25% Validation / 30% Untouched OOS + 20% Unseen-Coins holdout
export const PRETRAINED_XT_5M_ML_MODEL: ZigZagMlModel = {
  "id": "pretrained_xt_5m_zigzag_gbdt_v10",
  "name": "XT.COM 5m ZigZag ML v10 دوجهته (تمام ارزها)",
  "version": 10,
  "exchange": "xt",
  "timeframe": "5m",
  "datasetId": "xt_5m_pure_crypto_90d_all_497c",
  "createdAt": "2026-11-28T23:44:28.315Z",
  "zigzagParams": {
    "atrPeriod": 17,
    "minCandles": 4,
    "atrMultiplier": 3.5,
    "minCandlesForLongLeg": 12,
    "longLegAtrMultiplier": 15,
    "minCandlesForBlueLeg": 7,
    "blueLegAtrMultiplier": 4.75,
    "maxBlueLegPercent": 95,
    "maxBreakoutAtrMultiplier": 4
  },
  "slAtrMult": 5.5,
  "minSlPct": 4.5,
  "tpAtrMult": 8.8,
  "targetRR": 1.6,
  "beTriggerR": 0.45,
  "beLockR": 0.15,
  "timeStopCandles": 168,
  "minAtrPct": 0.3,
  "minStretchPct": 4.75,
  "baseScore": 0,
  "learningRate": 1,
  "maxDepth": 1,
  "l2Lambda": 220,
  "objective": "expected_r",
  "sideFilter": "BOTH",
  "scoreThreshold": 0.0459,
  "topPercent": 4,
  "featureNames": [
    "atrPct",
    "confirmDistAtr",
    "confirmBody",
    "l1_type",
    "l2_type",
    "giantCnt4",
    "blueCnt4",
    "whiteStreak",
    "l1_atr",
    "l1_pct",
    "l1_speed",
    "r12",
    "r13",
    "imp_vs_corr",
    "harm_XD",
    "harm_XB",
    "harm_BestErr",
    "vol_1v2",
    "vol_1v3",
    "volTot_1v3",
    "volGr_1",
    "vol_p1_climax",
    "p1_brk_p3",
    "brk_depth_p3",
    "rsi_conf",
    "rsi_p1",
    "rsi_div",
    "ema50_ext_pct",
    "ema200_ext_pct",
    "ema600_ext_pct",
    "ema600_slope_dir",
    "ret4h_stretch",
    "ret24h_stretch",
    "atr_expansion",
    "isLong",
    "ret15m_stretch",
    "ret1h_stretch",
    "wick_for",
    "wick_against",
    "confirm_vol_ratio",
    "range_pos_24h",
    "range_width_24h_pct",
    "dollar_vol_log",
    "bb_z_signed",
    "rebound_ratio",
    "rsi_cool",
    "ema200_ext_atr",
    "ema600_ext_atr",
    "vol_surge_4h_24h",
    "active_bar_ratio_48",
    "ema50_200_spread_atr",
    "p1_to_ema50_atr",
    "er_48",
    "er_288",
    "ema200_slope_dir",
    "trend_bar_ratio_48",
    "pullback_vs_stretch",
    "dist_from_ema50_signed_atr",
    "dist_to_24h_extreme_atr"
  ],
  "trees": [
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": true,
        "v": 0.01136
      },
      "r": {
        "isLeaf": true,
        "v": 0.00867
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 0.67359,
        "l": {
          "isLeaf": true,
          "v": -0.00027
        },
        "r": {
          "isLeaf": true,
          "v": 0.00006
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 39,
        "th": 0.7432,
        "l": {
          "isLeaf": true,
          "v": -0.0006
        },
        "r": {
          "isLeaf": true,
          "v": 0.00018
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 0.90903,
        "l": {
          "isLeaf": true,
          "v": -0.00029
        },
        "r": {
          "isLeaf": true,
          "v": 0.00012
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 39,
        "th": 1.25049,
        "l": {
          "isLeaf": true,
          "v": -0.00065
        },
        "r": {
          "isLeaf": true,
          "v": 0.00039
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 1.49095,
        "l": {
          "isLeaf": true,
          "v": -0.00037
        },
        "r": {
          "isLeaf": true,
          "v": 0.00035
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 39,
        "th": 2.39426,
        "l": {
          "isLeaf": true,
          "v": -0.0019
        },
        "r": {
          "isLeaf": true,
          "v": 0.00212
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 1.89327,
        "l": {
          "isLeaf": true,
          "v": -0.00048
        },
        "r": {
          "isLeaf": true,
          "v": 0.00068
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 39,
        "th": 6.02373,
        "l": {
          "isLeaf": true,
          "v": -0.00095
        },
        "r": {
          "isLeaf": true,
          "v": 0.00191
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 2.56045,
        "l": {
          "isLeaf": true,
          "v": -0.00035
        },
        "r": {
          "isLeaf": true,
          "v": 0.0008
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 39,
        "th": 10,
        "l": {
          "isLeaf": true,
          "v": 0
        },
        "r": {
          "isLeaf": true,
          "v": 0
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 18,
        "th": 3.8722,
        "l": {
          "isLeaf": true,
          "v": -0.00079
        },
        "r": {
          "isLeaf": true,
          "v": 0.00313
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.54191,
        "l": {
          "isLeaf": true,
          "v": -0.00189
        },
        "r": {
          "isLeaf": true,
          "v": 0.00044
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 3.48389,
        "l": {
          "isLeaf": true,
          "v": -0.00053
        },
        "r": {
          "isLeaf": true,
          "v": 0.00012
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.63734,
        "l": {
          "isLeaf": true,
          "v": -0.00038
        },
        "r": {
          "isLeaf": true,
          "v": 0.00014
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 4.81447,
        "l": {
          "isLeaf": true,
          "v": -0.00033
        },
        "r": {
          "isLeaf": true,
          "v": 0.00013
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.72772,
        "l": {
          "isLeaf": true,
          "v": -0.00096
        },
        "r": {
          "isLeaf": true,
          "v": 0.00049
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 5.23666,
        "l": {
          "isLeaf": true,
          "v": -0.00072
        },
        "r": {
          "isLeaf": true,
          "v": 0.00045
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.81415,
        "l": {
          "isLeaf": true,
          "v": -0.00087
        },
        "r": {
          "isLeaf": true,
          "v": 0.00063
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 5.79694,
        "l": {
          "isLeaf": true,
          "v": -0.0011
        },
        "r": {
          "isLeaf": true,
          "v": 0.00104
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.94818,
        "l": {
          "isLeaf": true,
          "v": -0.00115
        },
        "r": {
          "isLeaf": true,
          "v": 0.00121
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 6.65687,
        "l": {
          "isLeaf": true,
          "v": -0.00091
        },
        "r": {
          "isLeaf": true,
          "v": 0.00129
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 1.15272,
        "l": {
          "isLeaf": true,
          "v": -0.00071
        },
        "r": {
          "isLeaf": true,
          "v": 0.00111
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 8.10569,
        "l": {
          "isLeaf": true,
          "v": -0.00093
        },
        "r": {
          "isLeaf": true,
          "v": 0.00202
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 1.62682,
        "l": {
          "isLeaf": true,
          "v": -0.00037
        },
        "r": {
          "isLeaf": true,
          "v": 0.00108
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 28,
        "th": 11.68521,
        "l": {
          "isLeaf": true,
          "v": -0.00065
        },
        "r": {
          "isLeaf": true,
          "v": 0.00264
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 0.09527,
        "l": {
          "isLeaf": true,
          "v": -0.00016
        },
        "r": {
          "isLeaf": true,
          "v": 0.00006
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -5.14439,
        "l": {
          "isLeaf": true,
          "v": 0.00181
        },
        "r": {
          "isLeaf": true,
          "v": -0.00045
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 1.04754,
        "l": {
          "isLeaf": true,
          "v": -0.00064
        },
        "r": {
          "isLeaf": true,
          "v": 0.00047
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -3.54402,
        "l": {
          "isLeaf": true,
          "v": 0.00139
        },
        "r": {
          "isLeaf": true,
          "v": -0.0006
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 2.14636,
        "l": {
          "isLeaf": true,
          "v": -0.00089
        },
        "r": {
          "isLeaf": true,
          "v": 0.00109
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -2.62274,
        "l": {
          "isLeaf": true,
          "v": 0.00046
        },
        "r": {
          "isLeaf": true,
          "v": -0.00031
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 3.45896,
        "l": {
          "isLeaf": true,
          "v": -0.00061
        },
        "r": {
          "isLeaf": true,
          "v": 0.00116
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -1.92785,
        "l": {
          "isLeaf": true,
          "v": 0.00055
        },
        "r": {
          "isLeaf": true,
          "v": -0.00057
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 4.14618,
        "l": {
          "isLeaf": true,
          "v": -0.00065
        },
        "r": {
          "isLeaf": true,
          "v": 0.00155
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -1.28558,
        "l": {
          "isLeaf": true,
          "v": 0.0003
        },
        "r": {
          "isLeaf": true,
          "v": -0.00046
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 4.77655,
        "l": {
          "isLeaf": true,
          "v": -0.00061
        },
        "r": {
          "isLeaf": true,
          "v": 0.00179
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 54,
        "th": -0.71555,
        "l": {
          "isLeaf": true,
          "v": 0.00016
        },
        "r": {
          "isLeaf": true,
          "v": -0.00037
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 5.95356,
        "l": {
          "isLeaf": true,
          "v": -0.0005
        },
        "r": {
          "isLeaf": true,
          "v": 0.00193
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.56886,
        "l": {
          "isLeaf": true,
          "v": -0.00106
        },
        "r": {
          "isLeaf": true,
          "v": 0.00023
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 0.26612,
        "l": {
          "isLeaf": true,
          "v": 0.00115
        },
        "r": {
          "isLeaf": true,
          "v": -0.00027
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.68827,
        "l": {
          "isLeaf": true,
          "v": -0.00102
        },
        "r": {
          "isLeaf": true,
          "v": 0.00037
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 0.95331,
        "l": {
          "isLeaf": true,
          "v": 0.00112
        },
        "r": {
          "isLeaf": true,
          "v": -0.00041
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.81622,
        "l": {
          "isLeaf": true,
          "v": -0.00101
        },
        "r": {
          "isLeaf": true,
          "v": 0.00057
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 1.72849,
        "l": {
          "isLeaf": true,
          "v": 0.00077
        },
        "r": {
          "isLeaf": true,
          "v": -0.00037
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 0.96387,
        "l": {
          "isLeaf": true,
          "v": -0.00111
        },
        "r": {
          "isLeaf": true,
          "v": 0.00098
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 2.63898,
        "l": {
          "isLeaf": true,
          "v": 0.00088
        },
        "r": {
          "isLeaf": true,
          "v": -0.00057
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 1.15088,
        "l": {
          "isLeaf": true,
          "v": -0.00089
        },
        "r": {
          "isLeaf": true,
          "v": 0.00122
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 3.18352,
        "l": {
          "isLeaf": true,
          "v": 0.0005
        },
        "r": {
          "isLeaf": true,
          "v": -0.00052
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 1.45036,
        "l": {
          "isLeaf": true,
          "v": -0.00065
        },
        "r": {
          "isLeaf": true,
          "v": 0.00141
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.07449,
        "l": {
          "isLeaf": true,
          "v": -0.00051
        },
        "r": {
          "isLeaf": true,
          "v": 0.00066
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 0,
        "th": 1.9484,
        "l": {
          "isLeaf": true,
          "v": -0.00012
        },
        "r": {
          "isLeaf": true,
          "v": 0.00049
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.20749,
        "l": {
          "isLeaf": true,
          "v": -0.00048
        },
        "r": {
          "isLeaf": true,
          "v": 0.00102
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 9.68743,
        "l": {
          "isLeaf": true,
          "v": -0.00178
        },
        "r": {
          "isLeaf": true,
          "v": 0.0004
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.34416,
        "l": {
          "isLeaf": true,
          "v": -0.00029
        },
        "r": {
          "isLeaf": true,
          "v": 0.00093
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 12.01467,
        "l": {
          "isLeaf": true,
          "v": -0.00083
        },
        "r": {
          "isLeaf": true,
          "v": 0.00032
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.48635,
        "l": {
          "isLeaf": true,
          "v": -0.00011
        },
        "r": {
          "isLeaf": true,
          "v": 0.00045
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 14.53373,
        "l": {
          "isLeaf": true,
          "v": -0.00062
        },
        "r": {
          "isLeaf": true,
          "v": 0.00037
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 44.11182,
        "l": {
          "isLeaf": true,
          "v": -0.00059
        },
        "r": {
          "isLeaf": true,
          "v": 0.00022
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 17.45103,
        "l": {
          "isLeaf": true,
          "v": -0.00077
        },
        "r": {
          "isLeaf": true,
          "v": 0.00069
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 48.7932,
        "l": {
          "isLeaf": true,
          "v": -0.00043
        },
        "r": {
          "isLeaf": true,
          "v": 0.0003
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 20.85707,
        "l": {
          "isLeaf": true,
          "v": -0.00088
        },
        "r": {
          "isLeaf": true,
          "v": 0.0012
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 55.10904,
        "l": {
          "isLeaf": true,
          "v": -0.00047
        },
        "r": {
          "isLeaf": true,
          "v": 0.0006
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 26.758,
        "l": {
          "isLeaf": true,
          "v": -0.00067
        },
        "r": {
          "isLeaf": true,
          "v": 0.00146
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 73.32887,
        "l": {
          "isLeaf": true,
          "v": -0.0004
        },
        "r": {
          "isLeaf": true,
          "v": 0.00085
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 41,
        "th": 35.61265,
        "l": {
          "isLeaf": true,
          "v": -0.00016
        },
        "r": {
          "isLeaf": true,
          "v": 0.00064
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 79.27662,
        "l": {
          "isLeaf": true,
          "v": -0.0002
        },
        "r": {
          "isLeaf": true,
          "v": 0.00065
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.04052,
        "l": {
          "isLeaf": true,
          "v": -0.00081
        },
        "r": {
          "isLeaf": true,
          "v": 0.00019
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 24,
        "th": 83.01056,
        "l": {
          "isLeaf": true,
          "v": -0.00014
        },
        "r": {
          "isLeaf": true,
          "v": 0.0006
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.06946,
        "l": {
          "isLeaf": true,
          "v": -0.00098
        },
        "r": {
          "isLeaf": true,
          "v": 0.0004
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -25.84855,
        "l": {
          "isLeaf": true,
          "v": 0.00071
        },
        "r": {
          "isLeaf": true,
          "v": -0.00014
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.09266,
        "l": {
          "isLeaf": true,
          "v": -0.00062
        },
        "r": {
          "isLeaf": true,
          "v": 0.00041
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -20.52617,
        "l": {
          "isLeaf": true,
          "v": 0.00081
        },
        "r": {
          "isLeaf": true,
          "v": -0.00024
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.11283,
        "l": {
          "isLeaf": true,
          "v": -0.00045
        },
        "r": {
          "isLeaf": true,
          "v": 0.00047
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -16.1687,
        "l": {
          "isLeaf": true,
          "v": 0.00145
        },
        "r": {
          "isLeaf": true,
          "v": -0.00064
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.13087,
        "l": {
          "isLeaf": true,
          "v": -0.00023
        },
        "r": {
          "isLeaf": true,
          "v": 0.00037
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -12.12363,
        "l": {
          "isLeaf": true,
          "v": 0.00123
        },
        "r": {
          "isLeaf": true,
          "v": -0.0008
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.15281,
        "l": {
          "isLeaf": true,
          "v": -0.00035
        },
        "r": {
          "isLeaf": true,
          "v": 0.00086
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -7.75354,
        "l": {
          "isLeaf": true,
          "v": 0.00052
        },
        "r": {
          "isLeaf": true,
          "v": -0.00051
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 53,
        "th": 0.17942,
        "l": {
          "isLeaf": true,
          "v": -0.00032
        },
        "r": {
          "isLeaf": true,
          "v": 0.00144
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": -1.57499,
        "l": {
          "isLeaf": true,
          "v": 0.00022
        },
        "r": {
          "isLeaf": true,
          "v": -0.00035
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 5,
        "th": 0,
        "l": {
          "isLeaf": true,
          "v": -0.00155
        },
        "r": {
          "isLeaf": true,
          "v": 0.00354
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 26,
        "th": 6.1038,
        "l": {
          "isLeaf": true,
          "v": 0.00011
        },
        "r": {
          "isLeaf": true,
          "v": -0.00032
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 5,
        "th": 1,
        "l": {
          "isLeaf": true,
          "v": -0.00057
        },
        "r": {
          "isLeaf": true,
          "v": 0.00427
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": -0.84666,
        "l": {
          "isLeaf": true,
          "v": 0.00117
        },
        "r": {
          "isLeaf": true,
          "v": -0.0004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 6.17026,
        "l": {
          "isLeaf": true,
          "v": -0.0001
        },
        "r": {
          "isLeaf": true,
          "v": 0.00004
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 0.44914,
        "l": {
          "isLeaf": true,
          "v": 0.00118
        },
        "r": {
          "isLeaf": true,
          "v": -0.00055
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 8.60534,
        "l": {
          "isLeaf": true,
          "v": -0.00057
        },
        "r": {
          "isLeaf": true,
          "v": 0.00037
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 1.16852,
        "l": {
          "isLeaf": true,
          "v": 0.00116
        },
        "r": {
          "isLeaf": true,
          "v": -0.0007
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 11.38713,
        "l": {
          "isLeaf": true,
          "v": -0.00066
        },
        "r": {
          "isLeaf": true,
          "v": 0.00065
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 2.04035,
        "l": {
          "isLeaf": true,
          "v": 0.00073
        },
        "r": {
          "isLeaf": true,
          "v": -0.00056
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 14.71565,
        "l": {
          "isLeaf": true,
          "v": -0.00059
        },
        "r": {
          "isLeaf": true,
          "v": 0.00087
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 3.16944,
        "l": {
          "isLeaf": true,
          "v": 0.00039
        },
        "r": {
          "isLeaf": true,
          "v": -0.0004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 19.2721,
        "l": {
          "isLeaf": true,
          "v": -0.00082
        },
        "r": {
          "isLeaf": true,
          "v": 0.00181
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 4.72762,
        "l": {
          "isLeaf": true,
          "v": 0.00043
        },
        "r": {
          "isLeaf": true,
          "v": -0.00069
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 31.05023,
        "l": {
          "isLeaf": true,
          "v": -0.00035
        },
        "r": {
          "isLeaf": true,
          "v": 0.00137
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 50,
        "th": 6.94057,
        "l": {
          "isLeaf": true,
          "v": 0.0004
        },
        "r": {
          "isLeaf": true,
          "v": -0.00119
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": -0.6513,
        "l": {
          "isLeaf": true,
          "v": -0.00025
        },
        "r": {
          "isLeaf": true,
          "v": 0.00026
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": -4.86111,
        "l": {
          "isLeaf": true,
          "v": 0.00025
        },
        "r": {
          "isLeaf": true,
          "v": -0.00009
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 1.06391,
        "l": {
          "isLeaf": true,
          "v": -0.00036
        },
        "r": {
          "isLeaf": true,
          "v": 0.00053
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 1.75999,
        "l": {
          "isLeaf": true,
          "v": 0.00066
        },
        "r": {
          "isLeaf": true,
          "v": -0.00036
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 3.01313,
        "l": {
          "isLeaf": true,
          "v": -0.00033
        },
        "r": {
          "isLeaf": true,
          "v": 0.00073
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 3.99813,
        "l": {
          "isLeaf": true,
          "v": 0.00067
        },
        "r": {
          "isLeaf": true,
          "v": -0.00045
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 4.80072,
        "l": {
          "isLeaf": true,
          "v": -0.00021
        },
        "r": {
          "isLeaf": true,
          "v": 0.00083
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 5.78343,
        "l": {
          "isLeaf": true,
          "v": 0.00025
        },
        "r": {
          "isLeaf": true,
          "v": -0.00022
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 0.77549,
        "l": {
          "isLeaf": true,
          "v": -0.00017
        },
        "r": {
          "isLeaf": true,
          "v": 0.00004
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 32,
        "th": 17.97608,
        "l": {
          "isLeaf": true,
          "v": 0.00009
        },
        "r": {
          "isLeaf": true,
          "v": -0.00027
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 1.04296,
        "l": {
          "isLeaf": true,
          "v": -0.00072
        },
        "r": {
          "isLeaf": true,
          "v": 0.00032
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 9,
        "th": 7.31505,
        "l": {
          "isLeaf": true,
          "v": -0.00036
        },
        "r": {
          "isLeaf": true,
          "v": 0.00014
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 1.26649,
        "l": {
          "isLeaf": true,
          "v": -0.00111
        },
        "r": {
          "isLeaf": true,
          "v": 0.00075
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 9,
        "th": 8.3779,
        "l": {
          "isLeaf": true,
          "v": -0.00081
        },
        "r": {
          "isLeaf": true,
          "v": 0.0004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 1.51638,
        "l": {
          "isLeaf": true,
          "v": -0.0009
        },
        "r": {
          "isLeaf": true,
          "v": 0.00089
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 9,
        "th": 9.70948,
        "l": {
          "isLeaf": true,
          "v": -0.00041
        },
        "r": {
          "isLeaf": true,
          "v": 0.00029
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 1.80983,
        "l": {
          "isLeaf": true,
          "v": -0.00097
        },
        "r": {
          "isLeaf": true,
          "v": 0.0014
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 9,
        "th": 11.24141,
        "l": {
          "isLeaf": true,
          "v": -0.00039
        },
        "r": {
          "isLeaf": true,
          "v": 0.00041
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 2.22874,
        "l": {
          "isLeaf": true,
          "v": -0.00079
        },
        "r": {
          "isLeaf": true,
          "v": 0.00181
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 9,
        "th": 19.53277,
        "l": {
          "isLeaf": true,
          "v": -0.00033
        },
        "r": {
          "isLeaf": true,
          "v": 0.00099
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 48,
        "th": 2.89509,
        "l": {
          "isLeaf": true,
          "v": -0.00028
        },
        "r": {
          "isLeaf": true,
          "v": 0.00111
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -7.88611,
        "l": {
          "isLeaf": true,
          "v": 0.00025
        },
        "r": {
          "isLeaf": true,
          "v": -0.00004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 5.73237,
        "l": {
          "isLeaf": true,
          "v": -0.00059
        },
        "r": {
          "isLeaf": true,
          "v": 0.00024
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -6.60767,
        "l": {
          "isLeaf": true,
          "v": 0.00017
        },
        "r": {
          "isLeaf": true,
          "v": -0.00004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 7.51821,
        "l": {
          "isLeaf": true,
          "v": -0.00036
        },
        "r": {
          "isLeaf": true,
          "v": 0.00023
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -5.67226,
        "l": {
          "isLeaf": true,
          "v": 0.00067
        },
        "r": {
          "isLeaf": true,
          "v": -0.00022
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 9.23901,
        "l": {
          "isLeaf": true,
          "v": -0.00034
        },
        "r": {
          "isLeaf": true,
          "v": 0.00033
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -4.35254,
        "l": {
          "isLeaf": true,
          "v": 0.00067
        },
        "r": {
          "isLeaf": true,
          "v": -0.00032
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 11.36394,
        "l": {
          "isLeaf": true,
          "v": -0.00031
        },
        "r": {
          "isLeaf": true,
          "v": 0.00045
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -2.36421,
        "l": {
          "isLeaf": true,
          "v": 0.00041
        },
        "r": {
          "isLeaf": true,
          "v": -0.00032
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 14.42235,
        "l": {
          "isLeaf": true,
          "v": -0.00066
        },
        "r": {
          "isLeaf": true,
          "v": 0.00147
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -1.17453,
        "l": {
          "isLeaf": true,
          "v": 0.00037
        },
        "r": {
          "isLeaf": true,
          "v": -0.0005
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 29,
        "th": 20.82916,
        "l": {
          "isLeaf": true,
          "v": -0.00028
        },
        "r": {
          "isLeaf": true,
          "v": 0.00113
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 57,
        "th": -0.10441,
        "l": {
          "isLeaf": true,
          "v": 0.00002
        },
        "r": {
          "isLeaf": true,
          "v": -0.00005
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": -0.91603,
        "l": {
          "isLeaf": true,
          "v": 0.00074
        },
        "r": {
          "isLeaf": true,
          "v": -0.00017
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 16,
        "th": 0.13185,
        "l": {
          "isLeaf": true,
          "v": -0.0005
        },
        "r": {
          "isLeaf": true,
          "v": 0.00015
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": -0.76378,
        "l": {
          "isLeaf": true,
          "v": 0.0007
        },
        "r": {
          "isLeaf": true,
          "v": -0.00029
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 16,
        "th": 0.25789,
        "l": {
          "isLeaf": true,
          "v": -0.00008
        },
        "r": {
          "isLeaf": true,
          "v": 0.00004
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": -0.44019,
        "l": {
          "isLeaf": true,
          "v": 0.00069
        },
        "r": {
          "isLeaf": true,
          "v": -0.00045
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 16,
        "th": 0.38889,
        "l": {
          "isLeaf": true,
          "v": -0.00002
        },
        "r": {
          "isLeaf": true,
          "v": 0.00001
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": 0.13534,
        "l": {
          "isLeaf": true,
          "v": 0.00036
        },
        "r": {
          "isLeaf": true,
          "v": -0.00035
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 16,
        "th": 0.80095,
        "l": {
          "isLeaf": true,
          "v": -0.00022
        },
        "r": {
          "isLeaf": true,
          "v": 0.00051
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": 0.67901,
        "l": {
          "isLeaf": true,
          "v": 0.00016
        },
        "r": {
          "isLeaf": true,
          "v": -0.00039
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 16,
        "th": 1.96771,
        "l": {
          "isLeaf": true,
          "v": -0.00001
        },
        "r": {
          "isLeaf": true,
          "v": 0.00003
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 2,
        "th": 0.84029,
        "l": {
          "isLeaf": true,
          "v": 0.00004
        },
        "r": {
          "isLeaf": true,
          "v": -0.00017
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 43,
        "th": -0.96407,
        "l": {
          "isLeaf": true,
          "v": -0.00003
        },
        "r": {
          "isLeaf": true,
          "v": 0.00002
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 30,
        "th": -3.14072,
        "l": {
          "isLeaf": true,
          "v": 0.00116
        },
        "r": {
          "isLeaf": true,
          "v": -0.0003
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 43,
        "th": 0.04653,
        "l": {
          "isLeaf": true,
          "v": -0.00041
        },
        "r": {
          "isLeaf": true,
          "v": 0.00052
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 30,
        "th": -2.00544,
        "l": {
          "isLeaf": true,
          "v": 0.00031
        },
        "r": {
          "isLeaf": true,
          "v": -0.00014
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 43,
        "th": 2.71744,
        "l": {
          "isLeaf": true,
          "v": -0.00011
        },
        "r": {
          "isLeaf": true,
          "v": 0.00022
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 30,
        "th": -0.99262,
        "l": {
          "isLeaf": true,
          "v": 0.00011
        },
        "r": {
          "isLeaf": true,
          "v": -0.00011
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 43,
        "th": 3.21865,
        "l": {
          "isLeaf": true,
          "v": -0.00005
        },
        "r": {
          "isLeaf": true,
          "v": 0.00013
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 30,
        "th": -0.64102,
        "l": {
          "isLeaf": true,
          "v": 0.00033
        },
        "r": {
          "isLeaf": true,
          "v": -0.00051
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 43,
        "th": 3.46231,
        "l": {
          "isLeaf": true,
          "v": -0.00003
        },
        "r": {
          "isLeaf": true,
          "v": 0.0001
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 30,
        "th": -0.31602,
        "l": {
          "isLeaf": true,
          "v": 0.00015
        },
        "r": {
          "isLeaf": true,
          "v": -0.00035
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 45,
        "th": 0,
        "l": {
          "isLeaf": true,
          "v": 0.00079
        },
        "r": {
          "isLeaf": true,
          "v": -0.00047
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 17,
        "th": 2.96096,
        "l": {
          "isLeaf": true,
          "v": -0.00013
        },
        "r": {
          "isLeaf": true,
          "v": 0.00052
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 45,
        "th": 15.51557,
        "l": {
          "isLeaf": true,
          "v": 0.00043
        },
        "r": {
          "isLeaf": true,
          "v": -0.00037
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 22,
        "th": 0,
        "l": {
          "isLeaf": true,
          "v": 0.00169
        },
        "r": {
          "isLeaf": true,
          "v": -0.00047
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 45,
        "th": 25.63737,
        "l": {
          "isLeaf": true,
          "v": 0.0001
        },
        "r": {
          "isLeaf": true,
          "v": -0.0003
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.15463,
        "l": {
          "isLeaf": true,
          "v": -0.00027
        },
        "r": {
          "isLeaf": true,
          "v": 0.00011
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": -2.17075,
        "l": {
          "isLeaf": true,
          "v": -0.00003
        },
        "r": {
          "isLeaf": true,
          "v": 0.00001
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.26292,
        "l": {
          "isLeaf": true,
          "v": -0.00016
        },
        "r": {
          "isLeaf": true,
          "v": 0.0001
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": -1.25392,
        "l": {
          "isLeaf": true,
          "v": -0.00021
        },
        "r": {
          "isLeaf": true,
          "v": 0.00014
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.36045,
        "l": {
          "isLeaf": true,
          "v": -0.00025
        },
        "r": {
          "isLeaf": true,
          "v": 0.00025
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": -0.47043,
        "l": {
          "isLeaf": true,
          "v": -0.00052
        },
        "r": {
          "isLeaf": true,
          "v": 0.00064
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.46392,
        "l": {
          "isLeaf": true,
          "v": -0.00033
        },
        "r": {
          "isLeaf": true,
          "v": 0.0005
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 2.03071,
        "l": {
          "isLeaf": true,
          "v": -0.00024
        },
        "r": {
          "isLeaf": true,
          "v": 0.00048
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.60129,
        "l": {
          "isLeaf": true,
          "v": -0.0001
        },
        "r": {
          "isLeaf": true,
          "v": 0.00023
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 2.9712,
        "l": {
          "isLeaf": true,
          "v": -0.00025
        },
        "r": {
          "isLeaf": true,
          "v": 0.00063
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 33,
        "th": 1.79447,
        "l": {
          "isLeaf": true,
          "v": -0.00011
        },
        "r": {
          "isLeaf": true,
          "v": 0.00047
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 3.73609,
        "l": {
          "isLeaf": true,
          "v": -0.00031
        },
        "r": {
          "isLeaf": true,
          "v": 0.001
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 0.24559,
        "l": {
          "isLeaf": true,
          "v": 0.00006
        },
        "r": {
          "isLeaf": true,
          "v": -0.00001
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 35,
        "th": 4.97362,
        "l": {
          "isLeaf": true,
          "v": -0.00027
        },
        "r": {
          "isLeaf": true,
          "v": 0.0011
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 0.94715,
        "l": {
          "isLeaf": true,
          "v": 0.00032
        },
        "r": {
          "isLeaf": true,
          "v": -0.00013
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 20,
        "th": -0.40689,
        "l": {
          "isLeaf": true,
          "v": -0.00001
        },
        "r": {
          "isLeaf": true,
          "v": 0
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 2.49702,
        "l": {
          "isLeaf": true,
          "v": 0.00031
        },
        "r": {
          "isLeaf": true,
          "v": -0.0002
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 20,
        "th": 0.45031,
        "l": {
          "isLeaf": true,
          "v": -0.00024
        },
        "r": {
          "isLeaf": true,
          "v": 0.00037
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 3.08508,
        "l": {
          "isLeaf": true,
          "v": 0.00033
        },
        "r": {
          "isLeaf": true,
          "v": -0.00033
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 20,
        "th": 0.91488,
        "l": {
          "isLeaf": true,
          "v": -0.00023
        },
        "r": {
          "isLeaf": true,
          "v": 0.00055
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 3.39436,
        "l": {
          "isLeaf": true,
          "v": 0.00025
        },
        "r": {
          "isLeaf": true,
          "v": -0.00039
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 20,
        "th": 1.75632,
        "l": {
          "isLeaf": true,
          "v": -0.00013
        },
        "r": {
          "isLeaf": true,
          "v": 0.0005
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 1,
        "th": 3.58654,
        "l": {
          "isLeaf": true,
          "v": 0.0001
        },
        "r": {
          "isLeaf": true,
          "v": -0.00024
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 8,
        "th": 11.2918,
        "l": {
          "isLeaf": true,
          "v": 0.00007
        },
        "r": {
          "isLeaf": true,
          "v": -0.00009
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": -0.58153,
        "l": {
          "isLeaf": true,
          "v": 0.00055
        },
        "r": {
          "isLeaf": true,
          "v": -0.00013
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 8,
        "th": 12.48612,
        "l": {
          "isLeaf": true,
          "v": 0.00013
        },
        "r": {
          "isLeaf": true,
          "v": -0.00021
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 1.68339,
        "l": {
          "isLeaf": true,
          "v": 0.00021
        },
        "r": {
          "isLeaf": true,
          "v": -0.00009
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 8,
        "th": 14.05351,
        "l": {
          "isLeaf": true,
          "v": 0.00018
        },
        "r": {
          "isLeaf": true,
          "v": -0.00042
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 3.14809,
        "l": {
          "isLeaf": true,
          "v": 0.00022
        },
        "r": {
          "isLeaf": true,
          "v": -0.00015
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 8,
        "th": 16.40651,
        "l": {
          "isLeaf": true,
          "v": 0.00028
        },
        "r": {
          "isLeaf": true,
          "v": -0.00092
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 4.59803,
        "l": {
          "isLeaf": true,
          "v": 0.00028
        },
        "r": {
          "isLeaf": true,
          "v": -0.00031
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 17,
        "th": 1.06263,
        "l": {
          "isLeaf": true,
          "v": -0.00006
        },
        "r": {
          "isLeaf": true,
          "v": 0.00005
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 6.02872,
        "l": {
          "isLeaf": true,
          "v": 0.00011
        },
        "r": {
          "isLeaf": true,
          "v": -0.00018
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 17,
        "th": 1.62642,
        "l": {
          "isLeaf": true,
          "v": -0.00003
        },
        "r": {
          "isLeaf": true,
          "v": 0.00005
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 7.5611,
        "l": {
          "isLeaf": true,
          "v": 0.00008
        },
        "r": {
          "isLeaf": true,
          "v": -0.00021
        }
      },
      "r": {
        "isLeaf": false,
        "v": 0,
        "f": 17,
        "th": 2.12733,
        "l": {
          "isLeaf": true,
          "v": -0.00005
        },
        "r": {
          "isLeaf": true,
          "v": 0.00016
        }
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 23,
        "th": 9.54377,
        "l": {
          "isLeaf": true,
          "v": 0.00008
        },
        "r": {
          "isLeaf": true,
          "v": -0.00036
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 1.67292,
        "l": {
          "isLeaf": true,
          "v": 0
        },
        "r": {
          "isLeaf": true,
          "v": 0
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 2.47659,
        "l": {
          "isLeaf": true,
          "v": -0.00015
        },
        "r": {
          "isLeaf": true,
          "v": 0.00015
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 3.40548,
        "l": {
          "isLeaf": true,
          "v": -0.00018
        },
        "r": {
          "isLeaf": true,
          "v": 0.00026
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 4.4627,
        "l": {
          "isLeaf": true,
          "v": -0.00025
        },
        "r": {
          "isLeaf": true,
          "v": 0.00056
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 27,
        "th": 6.40248,
        "l": {
          "isLeaf": true,
          "v": -0.00006
        },
        "r": {
          "isLeaf": true,
          "v": 0.00026
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 7,
        "th": 0,
        "l": {
          "isLeaf": true,
          "v": 0.00074
        },
        "r": {
          "isLeaf": true,
          "v": -0.00019
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 7,
        "th": 2,
        "l": {
          "isLeaf": true,
          "v": 0.00058
        },
        "r": {
          "isLeaf": true,
          "v": -0.00026
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 7,
        "th": 5,
        "l": {
          "isLeaf": true,
          "v": 0.00042
        },
        "r": {
          "isLeaf": true,
          "v": -0.0003
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 58,
        "th": 0,
        "l": {
          "isLeaf": true,
          "v": -0.00035
        },
        "r": {
          "isLeaf": true,
          "v": 0.00072
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 58,
        "th": 0.45143,
        "l": {
          "isLeaf": true,
          "v": -0.00044
        },
        "r": {
          "isLeaf": true,
          "v": 0.001
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 58,
        "th": 4.28765,
        "l": {
          "isLeaf": true,
          "v": -0.00018
        },
        "r": {
          "isLeaf": true,
          "v": 0.00073
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 0.9269,
        "l": {
          "isLeaf": true,
          "v": 0.00031
        },
        "r": {
          "isLeaf": true,
          "v": -0.00007
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 1.26706,
        "l": {
          "isLeaf": true,
          "v": 0.00002
        },
        "r": {
          "isLeaf": true,
          "v": -0.00001
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 1.56731,
        "l": {
          "isLeaf": true,
          "v": 0.00012
        },
        "r": {
          "isLeaf": true,
          "v": -0.00009
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 1.97053,
        "l": {
          "isLeaf": true,
          "v": 0.00027
        },
        "r": {
          "isLeaf": true,
          "v": -0.00028
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 2.41071,
        "l": {
          "isLeaf": true,
          "v": 0.00025
        },
        "r": {
          "isLeaf": true,
          "v": -0.00039
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    },
    {
      "isLeaf": false,
      "v": 0,
      "f": 34,
      "th": 0.5,
      "l": {
        "isLeaf": false,
        "v": 0,
        "f": 11,
        "th": 3.0289,
        "l": {
          "isLeaf": true,
          "v": 0.00011
        },
        "r": {
          "isLeaf": true,
          "v": -0.00027
        }
      },
      "r": {
        "isLeaf": true,
        "v": 0
      }
    }
  ],
  "featureImportance": [
    {
      "name": "atrPct",
      "gain": 20.23,
      "weightPct": 8.37
    },
    {
      "name": "ema50_ext_pct",
      "gain": 12.97,
      "weightPct": 5.37
    },
    {
      "name": "ret24h_stretch",
      "gain": 12.41,
      "weightPct": 5.14
    },
    {
      "name": "ema200_ext_pct",
      "gain": 11.21,
      "weightPct": 4.64
    },
    {
      "name": "confirmDistAtr",
      "gain": 10.95,
      "weightPct": 4.53
    },
    {
      "name": "ret15m_stretch",
      "gain": 10.87,
      "weightPct": 4.5
    },
    {
      "name": "vol_1v3",
      "gain": 10.67,
      "weightPct": 4.42
    },
    {
      "name": "atr_expansion",
      "gain": 9.61,
      "weightPct": 3.98
    },
    {
      "name": "range_width_24h_pct",
      "gain": 9.49,
      "weightPct": 3.93
    },
    {
      "name": "confirm_vol_ratio",
      "gain": 9.46,
      "weightPct": 3.91
    },
    {
      "name": "giantCnt4",
      "gain": 8.95,
      "weightPct": 3.71
    },
    {
      "name": "vol_surge_4h_24h",
      "gain": 8.9,
      "weightPct": 3.68
    },
    {
      "name": "ema200_slope_dir",
      "gain": 8.7,
      "weightPct": 3.6
    },
    {
      "name": "er_288",
      "gain": 8.34,
      "weightPct": 3.45
    },
    {
      "name": "ema50_200_spread_atr",
      "gain": 7.32,
      "weightPct": 3.03
    },
    {
      "name": "ema600_ext_pct",
      "gain": 6.9,
      "weightPct": 2.85
    },
    {
      "name": "rsi_div",
      "gain": 6.63,
      "weightPct": 2.75
    },
    {
      "name": "confirmBody",
      "gain": 6.12,
      "weightPct": 2.53
    },
    {
      "name": "rsi_conf",
      "gain": 5.83,
      "weightPct": 2.42
    },
    {
      "name": "vol_1v2",
      "gain": 5.73,
      "weightPct": 2.37
    },
    {
      "name": "ema600_slope_dir",
      "gain": 5.22,
      "weightPct": 2.16
    },
    {
      "name": "l1_pct",
      "gain": 4.8,
      "weightPct": 1.99
    },
    {
      "name": "dist_from_ema50_signed_atr",
      "gain": 4.6,
      "weightPct": 1.9
    },
    {
      "name": "brk_depth_p3",
      "gain": 4.11,
      "weightPct": 1.7
    },
    {
      "name": "p1_brk_p3",
      "gain": 3.9,
      "weightPct": 1.62
    },
    {
      "name": "rsi_cool",
      "gain": 3.71,
      "weightPct": 1.53
    },
    {
      "name": "dist_to_24h_extreme_atr",
      "gain": 3.7,
      "weightPct": 1.53
    },
    {
      "name": "whiteStreak",
      "gain": 3.62,
      "weightPct": 1.5
    },
    {
      "name": "bb_z_signed",
      "gain": 3.5,
      "weightPct": 1.45
    },
    {
      "name": "harm_BestErr",
      "gain": 3.49,
      "weightPct": 1.44
    },
    {
      "name": "l1_atr",
      "gain": 3.35,
      "weightPct": 1.39
    },
    {
      "name": "volGr_1",
      "gain": 3.34,
      "weightPct": 1.38
    },
    {
      "name": "r12",
      "gain": 2.99,
      "weightPct": 1.24
    },
    {
      "name": "l1_type",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "l2_type",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "blueCnt4",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "l1_speed",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "r13",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "imp_vs_corr",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "harm_XD",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "harm_XB",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "volTot_1v3",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "vol_p1_climax",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "rsi_p1",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "ret4h_stretch",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "isLong",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "ret1h_stretch",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "wick_for",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "wick_against",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "range_pos_24h",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "dollar_vol_log",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "rebound_ratio",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "ema200_ext_atr",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "ema600_ext_atr",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "active_bar_ratio_48",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "p1_to_ema50_atr",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "er_48",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "trend_bar_ratio_48",
      "gain": 0,
      "weightPct": 0
    },
    {
      "name": "pullback_vs_stretch",
      "gain": 0,
      "weightPct": 0
    }
  ],
  "metrics": {
    "totalSymbols": 497,
    "totalEvents": 10367,
    "train": {
      "totalSignals": 185,
      "winRate": 72.97,
      "avgR": 0.2384,
      "sumR": 44.11,
      "profitFactor": 1.98,
      "longCount": 81,
      "longAvgR": 0.2761,
      "shortCount": 104,
      "shortAvgR": 0.2091,
      "portfolioTrades": 86,
      "portfolioWinRate": 73.26,
      "portfolioSumR": 22.93,
      "portfolioProfitFactor": 2.14,
      "portfolioMaxDdR": 3.65
    },
    "validation": {
      "totalSignals": 87,
      "winRate": 79.31,
      "avgR": 0.3133,
      "sumR": 27.25,
      "profitFactor": 2.66,
      "longCount": 51,
      "longAvgR": 0.2838,
      "shortCount": 36,
      "shortAvgR": 0.3551,
      "portfolioTrades": 39,
      "portfolioWinRate": 69.23,
      "portfolioSumR": 7.78,
      "portfolioProfitFactor": 1.7,
      "portfolioMaxDdR": 3.6
    },
    "oos": {
      "totalSignals": 77,
      "winRate": 70.13,
      "avgR": 0.0973,
      "sumR": 7.49,
      "profitFactor": 1.36,
      "longCount": 29,
      "longAvgR": 0.165,
      "shortCount": 48,
      "shortAvgR": 0.0564,
      "portfolioTrades": 43,
      "portfolioWinRate": 72.09,
      "portfolioSumR": 4.43,
      "portfolioProfitFactor": 1.43,
      "portfolioMaxDdR": 4.27
    },
    "unseenSymbolsOos": {
      "totalSignals": 19,
      "winRate": 57.89,
      "avgR": -0.0986,
      "sumR": -1.87,
      "profitFactor": 0.74,
      "longCount": 8,
      "longAvgR": 0.1143,
      "shortCount": 11,
      "shortAvgR": -0.2535,
      "portfolioTrades": 17,
      "portfolioWinRate": 64.71,
      "portfolioSumR": 0.16,
      "portfolioProfitFactor": 1.03,
      "portfolioMaxDdR": 2.76
    }
  },
  "discoveredPatterns": [
    {
      "name": "کشیدگی شدید از EMA200 و EMA600 (لانگ و شورت)",
      "rule": "EMA200 Ext ≥ 6% or EMA600 Ext ≥ 8%",
      "category": "structure",
      "trainCount": 162,
      "trainWinRate": 72.8,
      "trainAvgR": 0.218,
      "trainPf": 1.87,
      "oosCount": 61,
      "oosWinRate": 70.5,
      "oosAvgR": 0.108,
      "oosPf": 1.4
    },
    {
      "name": "کلایمکس حجم در پیوت P1 و کندل تایید",
      "rule": "Confirm Vol ≥ 1.3x or P1 Climax ≥ 1.6x",
      "category": "volume",
      "trainCount": 179,
      "trainWinRate": 72.6,
      "trainAvgR": 0.248,
      "trainPf": 2.01,
      "oosCount": 70,
      "oosWinRate": 72.9,
      "oosAvgR": 0.159,
      "oosPf": 1.66
    },
    {
      "name": "ورود دقیق نزدیک پیوت (عدم تعقیب قیمت)",
      "rule": "Confirm Dist ≤ 2.5 ATR & Range 24h ≥ 12%",
      "category": "structure",
      "trainCount": 111,
      "trainWinRate": 70.3,
      "trainAvgR": 0.263,
      "trainPf": 1.99,
      "oosCount": 42,
      "oosWinRate": 66.7,
      "oosAvgR": 0.062,
      "oosPf": 1.22
    },
    {
      "name": "ساختار هارمونیک و تخلیه موج (L1/L2 و L1/L3)",
      "rule": "r12 < 1.0 or r13 < 1.0 & Harmonic Error < 0.45",
      "category": "harmonic",
      "trainCount": 103,
      "trainWinRate": 72.8,
      "trainAvgR": 0.222,
      "trainPf": 1.91,
      "oosCount": 52,
      "oosWinRate": 71.2,
      "oosAvgR": 0.124,
      "oosPf": 1.47
    },
    {
      "name": "بازگشت لگ غول‌پیکر (سبز/قرمز) با استاپ ضداسویپ",
      "rule": "L1 = Giant (Green/Red) & ML Score ≥ Threshold",
      "category": "legs",
      "trainCount": 24,
      "trainWinRate": 70.8,
      "trainAvgR": 0.189,
      "trainPf": 1.72,
      "oosCount": 6,
      "oosWinRate": 66.7,
      "oosAvgR": 0.479,
      "oosPf": 2.42
    },
    {
      "name": "بازگشت لگ آبی استراتژی ۲ (CD/EF) با محافظ سر‌به‌سر",
      "rule": "L1 = Blue/Dark-Blue (CD/EF) & Anti-Sweep SL",
      "category": "legs",
      "trainCount": 15,
      "trainWinRate": 60,
      "trainAvgR": 0.071,
      "trainPf": 1.19,
      "oosCount": 10,
      "oosWinRate": 40,
      "oosAvgR": -0.407,
      "oosPf": 0.33
    }
  ],
  "isDefault": true
};

// Verified v11 Bidirectional Champion Model (All 498 XT.COM 5m Symbols • Smart Structural Liquidity Target):
// - Tail-LogPF Joint No-Inversion Monotonic Trainer (3-fold chronological train stability + Val agreement + |r|<=0.60 collinearity pruning)
// - Smart Structural Liquidity Target: Priority 1 A/C/E pivots, Priority 2 opposite-side causal ZigZag swing pivots (S),
//   bounded [1.10R..2.50R] with 96% front-run buffer (~95.9% executed trade coverage vs ~14.6% A/C/E-only), fallback 1.60R
// - Anti-Sweep SL=max(5.5%, 6.5*ATR), Breathing BE +0.75R -> +0.25R, Time-Stop 200 candles
// - Untouched 30% OOS (All 498 coins): Raw PF 2.20 (144 trades, 72.2% WR, +41.79R) | 1-Pos Portfolio PF 1.98 (40 trades, 67.5% WR)
export const PRETRAINED_XT_5M_ML_MODEL_V11: ZigZagMlModel = {
  id: "pretrained_xt_5m_zigzag_gbdt_v11",
  name: "XT.COM 5m ZigZag ML v11 دوجهته (تارگت هوشمند نقدینگی A/C/E + پیوت ساختاری)",
  version: 11,
  exchange: "xt",
  timeframe: "5m",
  datasetId: "range_xt_5m_1788464280000_1796240280000",
  createdAt: "2026-12-03T02:41:40.073Z",
  isDefault: false,
  zigzagParams: {"atrPeriod":17,"minCandles":4,"atrMultiplier":3.5,"minCandlesForLongLeg":12,"longLegAtrMultiplier":15,"minCandlesForBlueLeg":7,"blueLegAtrMultiplier":4.75,"maxBlueLegPercent":95,"maxBreakoutAtrMultiplier":4},
  slAtrMult: 6.5,
  minSlPct: 5.5,
  tpAtrMult: 10.4,
  targetRR: 1.6,
  useAceLiquidityTarget: true,
  acePivotLookbackCandles: 300,
  aceMinRR: 1.1,
  aceMaxRR: 2.5,
  beTriggerR: 0.75,
  beLockR: 0.25,
  timeStopCandles: 200,
  minAtrPct: 0.3,
  minStretchPct: 4.75,
  baseScore: -0.03227,
  learningRate: 1,
  maxDepth: 1,
  l2Lambda: 210,
  objective: "expected_r",
  sideFilter: "BOTH",
  scoreThreshold: 0.01296,
  topPercent: 5,
  featureNames: PRETRAINED_XT_5M_ML_MODEL.featureNames,
  trees: [
    {"isLeaf":false,"v":0,"f":24,"th":49.54052,"l":{"isLeaf":true,"v":-0.00054},"r":{"isLeaf":true,"v":0.00032}},
    {"isLeaf":false,"v":0,"f":24,"th":55.91434,"l":{"isLeaf":true,"v":-0.00241},"r":{"isLeaf":true,"v":0.00268}},
    {"isLeaf":false,"v":0,"f":24,"th":72.91889,"l":{"isLeaf":true,"v":-0.00167},"r":{"isLeaf":true,"v":0.00357}},
    {"isLeaf":false,"v":0,"f":24,"th":81.06697,"l":{"isLeaf":true,"v":-0.0012},"r":{"isLeaf":true,"v":0.0053}},
    {"isLeaf":false,"v":0,"f":24,"th":85.74783,"l":{"isLeaf":true,"v":-0.00116},"r":{"isLeaf":true,"v":0.01055}},
    {"isLeaf":false,"v":0,"f":24,"th":87.83667,"l":{"isLeaf":true,"v":-0.00051},"r":{"isLeaf":true,"v":0.0077}},
    {"isLeaf":false,"v":0,"f":26,"th":-26.47651,"l":{"isLeaf":true,"v":0.00482},"r":{"isLeaf":true,"v":-0.00039}},
    {"isLeaf":false,"v":0,"f":26,"th":-20.45327,"l":{"isLeaf":true,"v":0.00298},"r":{"isLeaf":true,"v":-0.00063}},
    {"isLeaf":false,"v":0,"f":26,"th":-14.452,"l":{"isLeaf":true,"v":0.00507},"r":{"isLeaf":true,"v":-0.00223}},
    {"isLeaf":false,"v":0,"f":26,"th":-8.78338,"l":{"isLeaf":true,"v":0.00225},"r":{"isLeaf":true,"v":-0.00179}},
    {"isLeaf":false,"v":0,"f":26,"th":-2.01008,"l":{"isLeaf":true,"v":0.00117},"r":{"isLeaf":true,"v":-0.00181}},
    {"isLeaf":false,"v":0,"f":26,"th":6.60233,"l":{"isLeaf":true,"v":0.00043},"r":{"isLeaf":true,"v":-0.00158}},
    {"isLeaf":false,"v":0,"f":33,"th":0.91466,"l":{"isLeaf":true,"v":-0.00254},"r":{"isLeaf":true,"v":0.00055}},
    {"isLeaf":false,"v":0,"f":33,"th":1.10108,"l":{"isLeaf":true,"v":-0.00352},"r":{"isLeaf":true,"v":0.00184}},
    {"isLeaf":false,"v":0,"f":33,"th":1.25383,"l":{"isLeaf":true,"v":-0.00169},"r":{"isLeaf":true,"v":0.00175}},
    {"isLeaf":false,"v":0,"f":33,"th":1.39256,"l":{"isLeaf":true,"v":-0.002},"r":{"isLeaf":true,"v":0.00376}},
    {"isLeaf":false,"v":0,"f":33,"th":1.53725,"l":{"isLeaf":true,"v":-0.00169},"r":{"isLeaf":true,"v":0.00557}},
    {"isLeaf":false,"v":0,"f":33,"th":1.72868,"l":{"isLeaf":true,"v":-0.0007},"r":{"isLeaf":true,"v":0.00493}},
    {"isLeaf":false,"v":0,"f":33,"th":1.88781,"l":{"isLeaf":true,"v":-0.0003},"r":{"isLeaf":true,"v":0.00387}},
    {"isLeaf":false,"v":0,"f":20,"th":-0.27415,"l":{"isLeaf":true,"v":-0.00251},"r":{"isLeaf":true,"v":0.00048}},
    {"isLeaf":false,"v":0,"f":20,"th":0.06415,"l":{"isLeaf":true,"v":-0.00166},"r":{"isLeaf":true,"v":0.00075}},
    {"isLeaf":false,"v":0,"f":20,"th":0.44834,"l":{"isLeaf":true,"v":-0.00147},"r":{"isLeaf":true,"v":0.00134}},
    {"isLeaf":false,"v":0,"f":20,"th":0.97353,"l":{"isLeaf":true,"v":-0.00119},"r":{"isLeaf":true,"v":0.00202}},
    {"isLeaf":false,"v":0,"f":20,"th":1.78539,"l":{"isLeaf":true,"v":-0.00143},"r":{"isLeaf":true,"v":0.00433}},
    {"isLeaf":false,"v":0,"f":20,"th":3.61251,"l":{"isLeaf":true,"v":-0.00098},"r":{"isLeaf":true,"v":0.00801}},
    {"isLeaf":false,"v":0,"f":20,"th":5,"l":{"isLeaf":true,"v":0.00001},"r":{"isLeaf":true,"v":0.00077}},
    {"isLeaf":false,"v":0,"f":32,"th":-0.2371,"l":{"isLeaf":true,"v":-0.00212},"r":{"isLeaf":true,"v":0.00036}},
    {"isLeaf":false,"v":0,"f":32,"th":4.0201,"l":{"isLeaf":true,"v":-0.00045},"r":{"isLeaf":true,"v":0.00015}},
    {"isLeaf":false,"v":0,"f":32,"th":6.87919,"l":{"isLeaf":true,"v":-0.00104},"r":{"isLeaf":true,"v":0.00053}},
    {"isLeaf":false,"v":0,"f":32,"th":9.47783,"l":{"isLeaf":true,"v":-0.00089},"r":{"isLeaf":true,"v":0.00075}},
    {"isLeaf":false,"v":0,"f":32,"th":13.17941,"l":{"isLeaf":true,"v":-0.00043},"r":{"isLeaf":true,"v":0.00066}},
    {"isLeaf":false,"v":0,"f":32,"th":19.52558,"l":{"isLeaf":true,"v":-0.00069},"r":{"isLeaf":true,"v":0.00245}},
    {"isLeaf":false,"v":0,"f":23,"th":-0.15662,"l":{"isLeaf":true,"v":0.00188},"r":{"isLeaf":true,"v":-0.00037}},
    {"isLeaf":false,"v":0,"f":23,"th":2.33187,"l":{"isLeaf":true,"v":0.00144},"r":{"isLeaf":true,"v":-0.00068}},
    {"isLeaf":false,"v":0,"f":23,"th":4.36632,"l":{"isLeaf":true,"v":0.00036},"r":{"isLeaf":true,"v":-0.00035}},
    {"isLeaf":false,"v":0,"f":23,"th":6.16967,"l":{"isLeaf":true,"v":0.00006},"r":{"isLeaf":true,"v":-0.00008}},
    {"isLeaf":false,"v":0,"f":23,"th":9.63242,"l":{"isLeaf":true,"v":0.00048},"r":{"isLeaf":true,"v":-0.0033}}
  ],
  featureImportance: [
    {"name":"rsi_conf","gain":54.58,"weightPct":21.37},
    {"name":"atr_expansion","gain":48.54,"weightPct":19},
    {"name":"rsi_div","gain":47.87,"weightPct":18.74},
    {"name":"volGr_1","gain":43.66,"weightPct":17.09},
    {"name":"ret24h_stretch","gain":34.6,"weightPct":13.55},
    {"name":"brk_depth_p3","gain":26.17,"weightPct":10.25},
    {"name":"atrPct","gain":0,"weightPct":0},
    {"name":"confirmDistAtr","gain":0,"weightPct":0},
    {"name":"confirmBody","gain":0,"weightPct":0},
    {"name":"l1_type","gain":0,"weightPct":0},
    {"name":"l2_type","gain":0,"weightPct":0},
    {"name":"giantCnt4","gain":0,"weightPct":0},
    {"name":"blueCnt4","gain":0,"weightPct":0},
    {"name":"whiteStreak","gain":0,"weightPct":0},
    {"name":"l1_atr","gain":0,"weightPct":0},
    {"name":"l1_pct","gain":0,"weightPct":0},
    {"name":"l1_speed","gain":0,"weightPct":0},
    {"name":"r12","gain":0,"weightPct":0},
    {"name":"r13","gain":0,"weightPct":0},
    {"name":"imp_vs_corr","gain":0,"weightPct":0},
    {"name":"harm_XD","gain":0,"weightPct":0},
    {"name":"harm_XB","gain":0,"weightPct":0},
    {"name":"harm_BestErr","gain":0,"weightPct":0},
    {"name":"vol_1v2","gain":0,"weightPct":0},
    {"name":"vol_1v3","gain":0,"weightPct":0},
    {"name":"volTot_1v3","gain":0,"weightPct":0},
    {"name":"vol_p1_climax","gain":0,"weightPct":0},
    {"name":"p1_brk_p3","gain":0,"weightPct":0},
    {"name":"rsi_p1","gain":0,"weightPct":0},
    {"name":"ema50_ext_pct","gain":0,"weightPct":0},
    {"name":"ema200_ext_pct","gain":0,"weightPct":0},
    {"name":"ema600_ext_pct","gain":0,"weightPct":0},
    {"name":"ema600_slope_dir","gain":0,"weightPct":0},
    {"name":"ret4h_stretch","gain":0,"weightPct":0},
    {"name":"isLong","gain":0,"weightPct":0},
    {"name":"ret15m_stretch","gain":0,"weightPct":0},
    {"name":"ret1h_stretch","gain":0,"weightPct":0},
    {"name":"wick_for","gain":0,"weightPct":0},
    {"name":"wick_against","gain":0,"weightPct":0},
    {"name":"confirm_vol_ratio","gain":0,"weightPct":0},
    {"name":"range_pos_24h","gain":0,"weightPct":0},
    {"name":"range_width_24h_pct","gain":0,"weightPct":0},
    {"name":"dollar_vol_log","gain":0,"weightPct":0},
    {"name":"bb_z_signed","gain":0,"weightPct":0},
    {"name":"rebound_ratio","gain":0,"weightPct":0},
    {"name":"rsi_cool","gain":0,"weightPct":0},
    {"name":"ema200_ext_atr","gain":0,"weightPct":0},
    {"name":"ema600_ext_atr","gain":0,"weightPct":0},
    {"name":"vol_surge_4h_24h","gain":0,"weightPct":0},
    {"name":"active_bar_ratio_48","gain":0,"weightPct":0},
    {"name":"ema50_200_spread_atr","gain":0,"weightPct":0},
    {"name":"p1_to_ema50_atr","gain":0,"weightPct":0},
    {"name":"er_48","gain":0,"weightPct":0},
    {"name":"er_288","gain":0,"weightPct":0},
    {"name":"ema200_slope_dir","gain":0,"weightPct":0},
    {"name":"trend_bar_ratio_48","gain":0,"weightPct":0},
    {"name":"pullback_vs_stretch","gain":0,"weightPct":0},
    {"name":"dist_from_ema50_signed_atr","gain":0,"weightPct":0},
    {"name":"dist_to_24h_extreme_atr","gain":0,"weightPct":0}
  ],
  metrics: {
    "totalSymbols": 498,
    "totalEvents": 10417,
    "train": {
      "totalSignals": 481,
      "winRate": 74.01,
      "avgR": 0.4078,
      "sumR": 196.14,
      "profitFactor": 3.19,
      "longCount": 326,
      "longAvgR": 0.5363,
      "shortCount": 155,
      "shortAvgR": 0.1374,
      "portfolioTrades": 69,
      "portfolioWinRate": 59.42,
      "portfolioSumR": 7.57,
      "portfolioProfitFactor": 1.33,
      "portfolioMaxDdR": 7.59
    },
    "validation": {
      "totalSignals": 103,
      "winRate": 66.99,
      "avgR": 0.1325,
      "sumR": 13.65,
      "profitFactor": 1.46,
      "longCount": 52,
      "longAvgR": 0.1,
      "shortCount": 51,
      "shortAvgR": 0.1657,
      "portfolioTrades": 38,
      "portfolioWinRate": 71.05,
      "portfolioSumR": 11.85,
      "portfolioProfitFactor": 2.15,
      "portfolioMaxDdR": 2.9
    },
    "oos": {
      "totalSignals": 144,
      "winRate": 72.22,
      "avgR": 0.2902,
      "sumR": 41.79,
      "profitFactor": 2.2,
      "longCount": 57,
      "longAvgR": 0.3939,
      "shortCount": 87,
      "shortAvgR": 0.2222,
      "portfolioTrades": 40,
      "portfolioWinRate": 67.5,
      "portfolioSumR": 10.21,
      "portfolioProfitFactor": 1.98,
      "portfolioMaxDdR": 6.3
    },
    "unseenSymbolsOos": {
      "totalSignals": 30,
      "winRate": 63.33,
      "avgR": 0.0746,
      "sumR": 2.24,
      "profitFactor": 1.21,
      "longCount": 10,
      "longAvgR": 0.5487,
      "shortCount": 20,
      "shortAvgR": -0.1624,
      "portfolioTrades": 20,
      "portfolioWinRate": 45,
      "portfolioSumR": -5.29,
      "portfolioProfitFactor": 0.5,
      "portfolioMaxDdR": 7.2
    }
  },
  discoveredPatterns: [
    {"name":"کشیدگی شدید از EMA200 و EMA600 (لانگ و شورت)","rule":"EMA200 Ext ≥ 6% or EMA600 Ext ≥ 8%","category":"structure","trainCount":311,"trainWinRate":77.5,"trainAvgR":0.495,"trainPf":3.89,"oosCount":90,"oosWinRate":66.7,"oosAvgR":0.228,"oosPf":1.78},
    {"name":"کلایمکس حجم در پیوت P1 و کندل تایید","rule":"Confirm Vol ≥ 1.3x or P1 Climax ≥ 1.6x","category":"volume","trainCount":481,"trainWinRate":74,"trainAvgR":0.408,"trainPf":3.19,"oosCount":143,"oosWinRate":72,"oosAvgR":0.281,"oosPf":2.16},
    {"name":"ورود دقیق نزدیک پیوت (عدم تعقیب قیمت)","rule":"Confirm Dist ≤ 2.5 ATR & Range 24h ≥ 12%","category":"structure","trainCount":177,"trainWinRate":83,"trainAvgR":0.586,"trainPf":4.86,"oosCount":61,"oosWinRate":68.8,"oosAvgR":0.24,"oosPf":1.82},
    {"name":"ساختار هارمونیک و تخلیه موج (L1/L2 و L1/L3)","rule":"r12 < 1.0 or r13 < 1.0 & Harmonic Error < 0.45","category":"harmonic","trainCount":54,"trainWinRate":64.8,"trainAvgR":0.134,"trainPf":1.42,"oosCount":34,"oosWinRate":76.5,"oosAvgR":0.366,"oosPf":3.37},
    {"name":"بازگشت لگ غول‌پیکر (سبز/قرمز) با استاپ ضداسویپ","rule":"L1 = Giant (Green/Red) & ML Score ≥ Threshold","category":"legs","trainCount":26,"trainWinRate":46.1,"trainAvgR":0.015,"trainPf":1.04,"oosCount":10,"oosWinRate":70,"oosAvgR":0.348,"oosPf":2.49},
    {"name":"بازگشت لگ آبی استراتژی ۲ (CD/EF) با محافظ سر‌به‌سر","rule":"L1 = Blue/Dark-Blue (CD/EF) & Anti-Sweep SL","category":"legs","trainCount":0,"trainWinRate":0,"trainAvgR":0,"trainPf":0,"oosCount":2,"oosWinRate":50,"oosAvgR":0.19,"oosPf":1.37}
  ],
};

// v12 Pre-trained Institutional Risk-Adjusted Model (Dual-Side Downside-Sortino + 4-Block Regime Consistency + Smart Liquidity Target)
// - Separate Long & Short monotonic Sortino cores routed via f[34] (isLong), eliminating runaway-pump short traps while keeping capitulation-dump longs
// - Tighter Anti-Sweep SL=max(4.5%, 5.5*ATR), Smart Liquidity Pivot Target [1.3R..2.8R / 360b] (fallback 1.8R), BE +0.75R->+0.25R, Time-Stop 150 bars
// - 3-Fold Chronological Walk-Forward OOS PF: [2.81 / 1.63 / 1.28] (Avg 1.91) | Untouched 30% OOS Portfolio PF 2.81 (44t, 72.7% WR, R^2 0.879, Ulcer 1.25%)
// - 20% Unseen-Coins OOS Portfolio PF 3.75 (19t, 73.7% WR, +11.83R, MaxDD 2.07R)
export const PRETRAINED_XT_5M_ML_MODEL_V12: ZigZagMlModel = {
  id: "pretrained_xt_5m_zigzag_gbdt_v12",
  name: "XT.COM 5m ZigZag ML v12 دوجهته (سورتینو-تعدیل‌شده + تارگت هوشمند نقدینگی)",
  version: 12,
  exchange: "xt",
  timeframe: "5m",
  datasetId: "range_xt_5m_1788464280000_1796240280000",
  createdAt: "2026-12-03T20:45:02.759Z",
  isDefault: false,
  zigzagParams: {"atrPeriod":17,"minCandles":4,"atrMultiplier":3.5,"minCandlesForLongLeg":12,"longLegAtrMultiplier":15,"minCandlesForBlueLeg":7,"blueLegAtrMultiplier":4.75,"maxBlueLegPercent":95,"maxBreakoutAtrMultiplier":4},
  slAtrMult: 5.5,
  minSlPct: 4.5,
  tpAtrMult: 9.9,
  targetRR: 1.8,
  useAceLiquidityTarget: true,
  acePivotLookbackCandles: 360,
  aceMinRR: 1.3,
  aceMaxRR: 2.8,
  beTriggerR: 0.75,
  beLockR: 0.25,
  timeStopCandles: 150,
  minAtrPct: 0.3,
  minStretchPct: 4,
  max3BarMovePct: 14,
  maxAdverseVolDelta3: 0,
  baseScore: 0,
  learningRate: 1,
  maxDepth: 1,
  l2Lambda: 220,
  objective: "expected_r",
  sideFilter: "BOTH",
  scoreThreshold: 0,
  topPercent: 4.5,
  featureNames: PRETRAINED_XT_5M_ML_MODEL.featureNames,
  trees: [
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":true,"v":-0.05581},"r":{"isLeaf":true,"v":-0.05196}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":62.6314,"l":{"isLeaf":true,"v":-0.00495},"r":{"isLeaf":true,"v":0.00082}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.0271,"l":{"isLeaf":true,"v":0.01007},"r":{"isLeaf":true,"v":-0.00106}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":67.3561,"l":{"isLeaf":true,"v":-0.00466},"r":{"isLeaf":true,"v":0.00182}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.0819,"l":{"isLeaf":true,"v":0.00731},"r":{"isLeaf":true,"v":-0.00169}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":71.5748,"l":{"isLeaf":true,"v":-0.00087},"r":{"isLeaf":true,"v":0.00062}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.1672,"l":{"isLeaf":true,"v":0.00255},"r":{"isLeaf":true,"v":-0.00134}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":75.2587,"l":{"isLeaf":true,"v":-0.00061},"r":{"isLeaf":true,"v":0.00077}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.2741,"l":{"isLeaf":true,"v":0.00061},"r":{"isLeaf":true,"v":-0.00069}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":79.1793,"l":{"isLeaf":true,"v":-0.00041},"r":{"isLeaf":true,"v":0.00101}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.4281,"l":{"isLeaf":true,"v":0.00085},"r":{"isLeaf":true,"v":-0.00162}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":83.3335,"l":{"isLeaf":true,"v":-0.00145},"r":{"isLeaf":true,"v":0.00962}},"r":{"isLeaf":false,"v":0,"f":44,"th":0.9688,"l":{"isLeaf":true,"v":0.0005},"r":{"isLeaf":true,"v":-0.00194}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":25,"th":86.4491,"l":{"isLeaf":true,"v":-0.00082},"r":{"isLeaf":true,"v":0.0098}},"r":{"isLeaf":false,"v":0,"f":20,"th":0.9174,"l":{"isLeaf":true,"v":-0.00051},"r":{"isLeaf":true,"v":0.0018}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":-4.8711,"l":{"isLeaf":true,"v":-0.00445},"r":{"isLeaf":true,"v":0.00072}},"r":{"isLeaf":false,"v":0,"f":20,"th":1.9472,"l":{"isLeaf":true,"v":-0.00061},"r":{"isLeaf":true,"v":0.00604}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":-3.0756,"l":{"isLeaf":true,"v":-0.00234},"r":{"isLeaf":true,"v":0.00094}},"r":{"isLeaf":false,"v":0,"f":20,"th":2.93,"l":{"isLeaf":true,"v":-0.00017},"r":{"isLeaf":true,"v":0.00286}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":-1.9001,"l":{"isLeaf":true,"v":-0.00225},"r":{"isLeaf":true,"v":0.00179}},"r":{"isLeaf":false,"v":0,"f":24,"th":46.2768,"l":{"isLeaf":true,"v":-0.00067},"r":{"isLeaf":true,"v":0.00032}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":-1.1538,"l":{"isLeaf":true,"v":-0.00161},"r":{"isLeaf":true,"v":0.00227}},"r":{"isLeaf":false,"v":0,"f":24,"th":50.7361,"l":{"isLeaf":true,"v":-0.00217},"r":{"isLeaf":true,"v":0.0022}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":-0.5107,"l":{"isLeaf":true,"v":-0.00109},"r":{"isLeaf":true,"v":0.00289}},"r":{"isLeaf":false,"v":0,"f":24,"th":60.7093,"l":{"isLeaf":true,"v":-0.00149},"r":{"isLeaf":true,"v":0.00265}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":0.2399,"l":{"isLeaf":true,"v":-0.00041},"r":{"isLeaf":true,"v":0.00247}},"r":{"isLeaf":false,"v":0,"f":24,"th":76.7687,"l":{"isLeaf":true,"v":-0.0013},"r":{"isLeaf":true,"v":0.00466}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":54,"th":0.9858,"l":{"isLeaf":true,"v":-0.00059},"r":{"isLeaf":true,"v":0.00699}},"r":{"isLeaf":false,"v":0,"f":24,"th":82.2537,"l":{"isLeaf":true,"v":-0.00043},"r":{"isLeaf":true,"v":0.00413}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":0.5457,"l":{"isLeaf":true,"v":0.00232},"r":{"isLeaf":true,"v":-0.00029}},"r":{"isLeaf":false,"v":0,"f":24,"th":85.266,"l":{"isLeaf":true,"v":-0.00016},"r":{"isLeaf":true,"v":0.00303}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":0.7768,"l":{"isLeaf":true,"v":0.0006},"r":{"isLeaf":true,"v":-0.00018}},"r":{"isLeaf":false,"v":0,"f":26,"th":-23.0236,"l":{"isLeaf":true,"v":0.00959},"r":{"isLeaf":true,"v":-0.00095}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":1.0169,"l":{"isLeaf":true,"v":0.00099},"r":{"isLeaf":true,"v":-0.00059}},"r":{"isLeaf":false,"v":0,"f":26,"th":-17.3295,"l":{"isLeaf":true,"v":0.00273},"r":{"isLeaf":true,"v":-0.00069}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":1.4357,"l":{"isLeaf":true,"v":0.00071},"r":{"isLeaf":true,"v":-0.00077}},"r":{"isLeaf":false,"v":0,"f":26,"th":-12.0528,"l":{"isLeaf":true,"v":0.00099},"r":{"isLeaf":true,"v":-0.00052}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":2.0704,"l":{"isLeaf":true,"v":0.00057},"r":{"isLeaf":true,"v":-0.00118}},"r":{"isLeaf":false,"v":0,"f":26,"th":-7.3496,"l":{"isLeaf":true,"v":0.00196},"r":{"isLeaf":true,"v":-0.00195}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":3.6286,"l":{"isLeaf":true,"v":0.00047},"r":{"isLeaf":true,"v":-0.00232}},"r":{"isLeaf":false,"v":0,"f":26,"th":-2.1943,"l":{"isLeaf":true,"v":0.00134},"r":{"isLeaf":true,"v":-0.00233}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":15,"th":5,"l":{"isLeaf":true,"v":0},"r":{"isLeaf":true,"v":-0.00027}},"r":{"isLeaf":false,"v":0,"f":26,"th":6.1673,"l":{"isLeaf":true,"v":0.00155},"r":{"isLeaf":true,"v":-0.00598}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":39,"th":0.7495,"l":{"isLeaf":true,"v":-0.00246},"r":{"isLeaf":true,"v":0.00031}},"r":{"isLeaf":false,"v":0,"f":26,"th":12.2978,"l":{"isLeaf":true,"v":0.00098},"r":{"isLeaf":true,"v":-0.00773}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":39,"th":1.6982,"l":{"isLeaf":true,"v":-0.00156},"r":{"isLeaf":true,"v":0.001}},"r":{"isLeaf":false,"v":0,"f":51,"th":3.8279,"l":{"isLeaf":true,"v":-0.00029},"r":{"isLeaf":true,"v":0.00006}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":39,"th":2.8785,"l":{"isLeaf":true,"v":-0.00179},"r":{"isLeaf":true,"v":0.00219}},"r":{"isLeaf":false,"v":0,"f":51,"th":4.8099,"l":{"isLeaf":true,"v":-0.0005},"r":{"isLeaf":true,"v":0.00027}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":39,"th":5.6367,"l":{"isLeaf":true,"v":-0.00179},"r":{"isLeaf":true,"v":0.00435}},"r":{"isLeaf":false,"v":0,"f":51,"th":5.6025,"l":{"isLeaf":true,"v":-0.00021},"r":{"isLeaf":true,"v":0.00022}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.0251,"l":{"isLeaf":true,"v":0.00321},"r":{"isLeaf":true,"v":-0.00043}},"r":{"isLeaf":false,"v":0,"f":51,"th":6.2714,"l":{"isLeaf":true,"v":-0.00051},"r":{"isLeaf":true,"v":0.00097}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.1153,"l":{"isLeaf":true,"v":0.00088},"r":{"isLeaf":true,"v":-0.00029}},"r":{"isLeaf":false,"v":0,"f":51,"th":7.0803,"l":{"isLeaf":true,"v":-0.00038},"r":{"isLeaf":true,"v":0.00136}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.2411,"l":{"isLeaf":true,"v":0.00001},"r":{"isLeaf":true,"v":-0.00001}},"r":{"isLeaf":false,"v":0,"f":51,"th":7.9783,"l":{"isLeaf":true,"v":-0.0001},"r":{"isLeaf":true,"v":0.00066}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.3425,"l":{"isLeaf":true,"v":0.00069},"r":{"isLeaf":true,"v":-0.00085}},"r":{"isLeaf":false,"v":0,"f":51,"th":8.5769,"l":{"isLeaf":true,"v":-0.00012},"r":{"isLeaf":true,"v":0.00154}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.5002,"l":{"isLeaf":true,"v":0.00038},"r":{"isLeaf":true,"v":-0.00095}},"r":{"isLeaf":false,"v":0,"f":33,"th":0.7565,"l":{"isLeaf":true,"v":-0.00082},"r":{"isLeaf":true,"v":0.00017}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":44,"th":0.8722,"l":{"isLeaf":true,"v":0.00006},"r":{"isLeaf":true,"v":-0.00038}},"r":{"isLeaf":false,"v":0,"f":33,"th":0.8812,"l":{"isLeaf":true,"v":-0.00015},"r":{"isLeaf":true,"v":0.00008}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":0.88,"l":{"isLeaf":true,"v":-0.00248},"r":{"isLeaf":true,"v":0.00039}},"r":{"isLeaf":false,"v":0,"f":33,"th":1.4217,"l":{"isLeaf":true,"v":-0.00002},"r":{"isLeaf":true,"v":0.00023}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":1.1915,"l":{"isLeaf":true,"v":-0.00068},"r":{"isLeaf":true,"v":0.00022}},"r":{"isLeaf":false,"v":0,"f":33,"th":1.5501,"l":{"isLeaf":true,"v":-0.00004},"r":{"isLeaf":true,"v":0.0011}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":1.562,"l":{"isLeaf":true,"v":-0.00148},"r":{"isLeaf":true,"v":0.00103}},"r":{"isLeaf":false,"v":0,"f":19,"th":0.3068,"l":{"isLeaf":true,"v":-0.00019},"r":{"isLeaf":true,"v":0.00003}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":1.9474,"l":{"isLeaf":true,"v":-0.00084},"r":{"isLeaf":true,"v":0.00107}},"r":{"isLeaf":false,"v":0,"f":19,"th":0.6,"l":{"isLeaf":true,"v":-0.00053},"r":{"isLeaf":true,"v":0.00023}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":2.4123,"l":{"isLeaf":true,"v":-0.00064},"r":{"isLeaf":true,"v":0.00152}},"r":{"isLeaf":false,"v":0,"f":19,"th":1.0678,"l":{"isLeaf":true,"v":-0.00037},"r":{"isLeaf":true,"v":0.00032}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":3.3846,"l":{"isLeaf":true,"v":-0.00053},"r":{"isLeaf":true,"v":0.003}},"r":{"isLeaf":false,"v":0,"f":19,"th":1.7381,"l":{"isLeaf":true,"v":-0.00027},"r":{"isLeaf":true,"v":0.00044}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":11,"th":4.2581,"l":{"isLeaf":true,"v":-0.00016},"r":{"isLeaf":true,"v":0.00168}},"r":{"isLeaf":false,"v":0,"f":19,"th":5.0635,"l":{"isLeaf":true,"v":-0.00006},"r":{"isLeaf":true,"v":0.00036}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":0.5051,"l":{"isLeaf":true,"v":-0.00178},"r":{"isLeaf":true,"v":0.00029}},"r":{"isLeaf":false,"v":0,"f":19,"th":7.7393,"l":{"isLeaf":true,"v":-0.00003},"r":{"isLeaf":true,"v":0.00029}}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":0.6998,"l":{"isLeaf":true,"v":-0.0002},"r":{"isLeaf":true,"v":0.00007}},"r":{"isLeaf":true,"v":0}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":0.9202,"l":{"isLeaf":true,"v":-0.00087},"r":{"isLeaf":true,"v":0.0006}},"r":{"isLeaf":true,"v":0}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":1.1662,"l":{"isLeaf":true,"v":-0.00055},"r":{"isLeaf":true,"v":0.00068}},"r":{"isLeaf":true,"v":0}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":1.5524,"l":{"isLeaf":true,"v":-0.00082},"r":{"isLeaf":true,"v":0.00192}},"r":{"isLeaf":true,"v":0}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":2.3519,"l":{"isLeaf":true,"v":-0.00072},"r":{"isLeaf":true,"v":0.00406}},"r":{"isLeaf":true,"v":0}},
    {"isLeaf":false,"v":0,"f":34,"th":0.5,"l":{"isLeaf":false,"v":0,"f":17,"th":3.3573,"l":{"isLeaf":true,"v":-0.0005},"r":{"isLeaf":true,"v":0.00546}},"r":{"isLeaf":true,"v":0}}
  ],
  featureImportance: [
    {"name":"rebound_ratio","gain":70.12,"weightPct":17.87},
    {"name":"rsi_p1","gain":48.73,"weightPct":12.42},
    {"name":"rsi_div","gain":43.84,"weightPct":11.17},
    {"name":"rsi_conf","gain":38.27,"weightPct":9.75},
    {"name":"ema200_slope_dir","gain":34.61,"weightPct":8.82},
    {"name":"volGr_1","gain":34.33,"weightPct":8.75},
    {"name":"confirm_vol_ratio","gain":26.16,"weightPct":6.67},
    {"name":"harm_XB","gain":25.24,"weightPct":6.43},
    {"name":"r12","gain":23.99,"weightPct":6.11},
    {"name":"vol_1v2","gain":20.89,"weightPct":5.32},
    {"name":"p1_to_ema50_atr","gain":11.53,"weightPct":2.94},
    {"name":"atr_expansion","gain":8.15,"weightPct":2.08},
    {"name":"volTot_1v3","gain":6.52,"weightPct":1.66},
    {"name":"atrPct","gain":0,"weightPct":0},
    {"name":"confirmDistAtr","gain":0,"weightPct":0},
    {"name":"confirmBody","gain":0,"weightPct":0},
    {"name":"l1_type","gain":0,"weightPct":0},
    {"name":"l2_type","gain":0,"weightPct":0},
    {"name":"giantCnt4","gain":0,"weightPct":0},
    {"name":"blueCnt4","gain":0,"weightPct":0},
    {"name":"whiteStreak","gain":0,"weightPct":0},
    {"name":"l1_atr","gain":0,"weightPct":0},
    {"name":"l1_pct","gain":0,"weightPct":0},
    {"name":"l1_speed","gain":0,"weightPct":0},
    {"name":"r13","gain":0,"weightPct":0},
    {"name":"imp_vs_corr","gain":0,"weightPct":0},
    {"name":"harm_XD","gain":0,"weightPct":0},
    {"name":"harm_BestErr","gain":0,"weightPct":0},
    {"name":"vol_1v3","gain":0,"weightPct":0},
    {"name":"vol_p1_climax","gain":0,"weightPct":0},
    {"name":"p1_brk_p3","gain":0,"weightPct":0},
    {"name":"brk_depth_p3","gain":0,"weightPct":0},
    {"name":"ema50_ext_pct","gain":0,"weightPct":0},
    {"name":"ema200_ext_pct","gain":0,"weightPct":0},
    {"name":"ema600_ext_pct","gain":0,"weightPct":0},
    {"name":"ema600_slope_dir","gain":0,"weightPct":0},
    {"name":"ret4h_stretch","gain":0,"weightPct":0},
    {"name":"ret24h_stretch","gain":0,"weightPct":0},
    {"name":"isLong","gain":0,"weightPct":0},
    {"name":"ret15m_stretch","gain":0,"weightPct":0},
    {"name":"ret1h_stretch","gain":0,"weightPct":0},
    {"name":"wick_for","gain":0,"weightPct":0},
    {"name":"wick_against","gain":0,"weightPct":0},
    {"name":"range_pos_24h","gain":0,"weightPct":0},
    {"name":"range_width_24h_pct","gain":0,"weightPct":0},
    {"name":"dollar_vol_log","gain":0,"weightPct":0},
    {"name":"bb_z_signed","gain":0,"weightPct":0},
    {"name":"rsi_cool","gain":0,"weightPct":0},
    {"name":"ema200_ext_atr","gain":0,"weightPct":0},
    {"name":"ema600_ext_atr","gain":0,"weightPct":0},
    {"name":"vol_surge_4h_24h","gain":0,"weightPct":0},
    {"name":"active_bar_ratio_48","gain":0,"weightPct":0},
    {"name":"ema50_200_spread_atr","gain":0,"weightPct":0},
    {"name":"er_48","gain":0,"weightPct":0},
    {"name":"er_288","gain":0,"weightPct":0},
    {"name":"trend_bar_ratio_48","gain":0,"weightPct":0},
    {"name":"pullback_vs_stretch","gain":0,"weightPct":0},
    {"name":"dist_from_ema50_signed_atr","gain":0,"weightPct":0},
    {"name":"dist_to_24h_extreme_atr","gain":0,"weightPct":0}
  ],
  metrics: {
    "totalSymbols": 471,
    "totalEvents": 13283,
    "train": {
      "totalSignals": 161,
      "winRate": 70.19,
      "avgR": 0.3011,
      "sumR": 48.47,
      "profitFactor": 2.51,
      "longCount": 114,
      "longAvgR": 0.239,
      "shortCount": 47,
      "shortAvgR": 0.4516,
      "portfolioTrades": 58,
      "portfolioWinRate": 79.31,
      "portfolioSumR": 27.15,
      "portfolioProfitFactor": 4.44,
      "portfolioMaxDdR": 1.53
    },
    "validation": {
      "totalSignals": 96,
      "winRate": 56.25,
      "avgR": 0.0532,
      "sumR": 5.11,
      "profitFactor": 1.14,
      "longCount": 59,
      "longAvgR": 0.1717,
      "shortCount": 37,
      "shortAvgR": -0.1358,
      "portfolioTrades": 53,
      "portfolioWinRate": 50.94,
      "portfolioSumR": 0.21,
      "portfolioProfitFactor": 1.01,
      "portfolioMaxDdR": 7.66
    },
    "oos": {
      "totalSignals": 94,
      "winRate": 56.38,
      "avgR": 0.1794,
      "sumR": 16.86,
      "profitFactor": 1.57,
      "longCount": 47,
      "longAvgR": 0.4707,
      "shortCount": 47,
      "shortAvgR": -0.1119,
      "portfolioTrades": 44,
      "portfolioWinRate": 72.73,
      "portfolioSumR": 19.15,
      "portfolioProfitFactor": 2.81,
      "portfolioMaxDdR": 4.12
    },
    "unseenSymbolsOos": {
      "totalSignals": 20,
      "winRate": 70,
      "avgR": 0.5788,
      "sumR": 11.58,
      "profitFactor": 3.54,
      "longCount": 11,
      "longAvgR": 0.8881,
      "shortCount": 9,
      "shortAvgR": 0.2007,
      "portfolioTrades": 19,
      "portfolioWinRate": 73.68,
      "portfolioSumR": 11.83,
      "portfolioProfitFactor": 3.75,
      "portfolioMaxDdR": 2.07
    }
  },
  discoveredPatterns: [
    {"name":"کشیدگی شدید از EMA200 و EMA600 (لانگ و شورت)","rule":"EMA200 Ext ≥ 6% or EMA600 Ext ≥ 8%","category":"structure","trainCount":65,"trainWinRate":70.8,"trainAvgR":0.316,"trainPf":2.19,"oosCount":42,"oosWinRate":59.5,"oosAvgR":0.269,"oosPf":1.72},
    {"name":"کلایمکس حجم در پیوت P1 و کندل تایید","rule":"Confirm Vol ≥ 1.3x or P1 Climax ≥ 1.6x","category":"volume","trainCount":161,"trainWinRate":70.2,"trainAvgR":0.301,"trainPf":2.51,"oosCount":94,"oosWinRate":56.4,"oosAvgR":0.179,"oosPf":1.57},
    {"name":"ورود دقیق نزدیک پیوت (عدم تعقیب قیمت)","rule":"Confirm Dist ≤ 2.5 ATR & Range 24h ≥ 12%","category":"structure","trainCount":60,"trainWinRate":66.7,"trainAvgR":0.221,"trainPf":1.74,"oosCount":37,"oosWinRate":67.6,"oosAvgR":0.407,"oosPf":2.3},
    {"name":"ساختار هارمونیک و تخلیه موج (L1/L2 و L1/L3)","rule":"r12 < 1.0 or r13 < 1.0 & Harmonic Error < 0.45","category":"harmonic","trainCount":46,"trainWinRate":76.1,"trainAvgR":0.307,"trainPf":2.78,"oosCount":22,"oosWinRate":77.3,"oosAvgR":0.434,"oosPf":2.86},
    {"name":"بازگشت لگ غول‌پیکر (سبز/قرمز) با استاپ ضداسویپ","rule":"L1 = Giant (Green/Red) & ML Score ≥ Threshold","category":"legs","trainCount":26,"trainWinRate":69.2,"trainAvgR":0.1,"trainPf":1.36,"oosCount":17,"oosWinRate":52.9,"oosAvgR":0.246,"oosPf":1.65},
    {"name":"بازگشت لگ آبی استراتژی ۲ (CD/EF) با محافظ سر‌به‌سر","rule":"L1 = Blue/Dark-Blue (CD/EF) & Anti-Sweep SL","category":"legs","trainCount":0,"trainWinRate":0,"trainAvgR":0,"trainPf":0,"oosCount":0,"oosWinRate":0,"oosAvgR":0,"oosPf":0}
  ],
};

// v13 Pre-trained Institutional Model (v12 Dual-Side Downside-Sortino Core + Chaikin 3-Bar Volume-Delta Absorption Guard <= 0.72)
// - Adds strictly causal 3-bar adverse Volume Delta absorption filter (<= 0.72) alongside 3-bar move cap (<= 14%) to block one-sided pump/dump trains (e.g. ARX/USDT & STABLE/USDT)
// - Verified 471-symbol / 90-day XT 5m results: 309 signals, 88.03% WR, PF 6.24 (+167.20R) | 1-Pos Portfolio: 75t, 77.33% WR, +30.73R, PF 3.19, MaxDD 2.30R
// - Strictly Future 30% OOS: 75 signals, 94.67% WR, PF 21.77 | 1-Pos Portfolio: 14t, 78.57% WR, +9.22R, PF 5.72, MaxDD 1.03R
export const PRETRAINED_XT_5M_ML_MODEL_V13: ZigZagMlModel = {
  ...PRETRAINED_XT_5M_ML_MODEL_V12,
  id: "pretrained_xt_5m_zigzag_gbdt_v13",
  name: "XT.COM 5m ZigZag ML v13 دوجهته (سورتینو + جذب حجم Chaikin + نقدینگی)",
  version: 13,
  datasetId: "range_xt_5m_1788457200000_1796236200000",
  createdAt: "2026-12-06T06:00:00.000Z",
  isDefault: false,
  max3BarMovePct: 14,
  maxAdverseVolDelta3: 0.72,
  metrics: {
    "totalSymbols": 471,
    "totalEvents": 12103,
    "train": {
      "totalSignals": 150,
      "winRate": 90.67,
      "avgR": 0.5339,
      "sumR": 80.09,
      "profitFactor": 7.78,
      "longCount": 124,
      "longAvgR": 0.5006,
      "shortCount": 26,
      "shortAvgR": 0.6927,
      "portfolioTrades": 32,
      "portfolioWinRate": 87.5,
      "portfolioSumR": 19.55,
      "portfolioProfitFactor": 8.42,
      "portfolioMaxDdR": 1.37
    },
    "validation": {
      "totalSignals": 26,
      "winRate": 76.92,
      "avgR": 0.2279,
      "sumR": 5.93,
      "profitFactor": 2.06,
      "longCount": 21,
      "longAvgR": 0.1353,
      "shortCount": 5,
      "shortAvgR": 0.6171,
      "portfolioTrades": 12,
      "portfolioWinRate": 91.67,
      "portfolioSumR": 7.8,
      "portfolioProfitFactor": 8.53,
      "portfolioMaxDdR": 1.04
    },
    "oos": {
      "totalSignals": 75,
      "winRate": 94.67,
      "avgR": 0.8271,
      "sumR": 62.04,
      "profitFactor": 21.77,
      "longCount": 71,
      "longAvgR": 0.8108,
      "shortCount": 4,
      "shortAvgR": 1.1178,
      "portfolioTrades": 14,
      "portfolioWinRate": 78.57,
      "portfolioSumR": 9.22,
      "portfolioProfitFactor": 5.72,
      "portfolioMaxDdR": 1.03
    },
    "unseenSymbolsOos": {
      "totalSignals": 58,
      "winRate": 77.59,
      "avgR": 0.3303,
      "sumR": 19.16,
      "profitFactor": 2.66,
      "longCount": 41,
      "longAvgR": 0.4931,
      "shortCount": 17,
      "shortAvgR": -0.0624,
      "portfolioTrades": 26,
      "portfolioWinRate": 57.69,
      "portfolioSumR": -2.2,
      "portfolioProfitFactor": 0.79,
      "portfolioMaxDdR": 4.69
    }
  },
  discoveredPatterns: [
    {"name":"جذب حجم و توقف فشار یک‌طرفه (Chaikin 3-Bar Vol Delta ≤ 0.72)","rule":"VolDelta3 Adverse ≤ 0.72 & 3-Bar Move ≤ 14%","category":"volume","trainCount":150,"trainWinRate":90.7,"trainAvgR":0.534,"trainPf":7.78,"oosCount":75,"oosWinRate":94.7,"oosAvgR":0.827,"oosPf":21.77},
    ...PRETRAINED_XT_5M_ML_MODEL_V12.discoveredPatterns.slice(0, 5),
  ],
};

export const PRETRAINED_ML_MODELS: ZigZagMlModel[] = [
  PRETRAINED_XT_5M_ML_MODEL,
  PRETRAINED_XT_5M_ML_MODEL_V11,
  PRETRAINED_XT_5M_ML_MODEL_V12,
  PRETRAINED_XT_5M_ML_MODEL_V13,
];

registerDefaultMlModelFactory(() => PRETRAINED_XT_5M_ML_MODEL);

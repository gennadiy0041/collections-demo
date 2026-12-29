// Файл записан программой model/train.js. Руками не править.
export default {
  "version": "погашение-14д-f81a26d1",
  "horizonDays": 14,
  "admitted": true,
  "core": {
    "bias": -0.088998,
    "weights": [
      -0.931894,
      0.319917,
      -0.522287
    ],
    "mean": [
      2.767334,
      0.740983,
      1.193181
    ],
    "sd": [
      0.978871,
      0.206952,
      0.614891
    ],
    "ranges": {
      "days": [
        1,
        180
      ],
      "onTime": [
        0,
        1
      ],
      "episodes": [
        0,
        11
      ]
    },
    "rows": 2145,
    "skipped": 248,
    "repaid": 1047
  },
  "quality": {
    "train": {
      "from": "2026-01-05",
      "to": "2026-08-31",
      "rows": 2393,
      "used": 2145,
      "skipped": 248,
      "share": 0.4881
    },
    "test": {
      "from": "2026-09-15",
      "to": "2026-12-31",
      "rows": 1089,
      "used": 977,
      "skipped": 112,
      "share": 0.39
    },
    "model": {
      "auc": 0.8121,
      "error": 0.1765,
      "meanForecast": 0.4661,
      "bins": [
        {
          "from": 0,
          "to": 0.2,
          "n": 200,
          "forecast": 0.1147,
          "fact": 0.08
        },
        {
          "from": 0.2,
          "to": 0.4,
          "n": 227,
          "forecast": 0.3017,
          "fact": 0.1982
        },
        {
          "from": 0.4,
          "to": 0.6,
          "n": 221,
          "forecast": 0.4996,
          "fact": 0.4253
        },
        {
          "from": 0.6,
          "to": 0.8,
          "n": 186,
          "forecast": 0.6911,
          "fact": 0.543
        },
        {
          "from": 0.8,
          "to": 1,
          "n": 143,
          "forecast": 0.8742,
          "fact": 0.8741
        }
      ]
    },
    "rule": {
      "auc": 0.7544,
      "error": 0.1962,
      "shares": [
        0.8814,
        0.8593,
        0.6793,
        0.5208,
        0.488,
        0.4171,
        0.3903,
        0.3211,
        0.2759,
        0.1215,
        0.051
      ]
    },
    "gain": {
      "mean": 0.0197,
      "from": 0.0117,
      "to": 0.0277
    },
    "months": [
      {
        "month": "2026-09",
        "n": 147,
        "forecast": 0.4849,
        "fact": 0.4626,
        "error": 0.1839,
        "alarm": false
      },
      {
        "month": "2026-10",
        "n": 284,
        "forecast": 0.4704,
        "fact": 0.3803,
        "error": 0.1835,
        "alarm": false
      },
      {
        "month": "2026-11",
        "n": 273,
        "forecast": 0.4472,
        "fact": 0.3407,
        "error": 0.1739,
        "alarm": true
      },
      {
        "month": "2026-12",
        "n": 273,
        "forecast": 0.4704,
        "fact": 0.4103,
        "error": 0.1678,
        "alarm": false
      }
    ]
  }
};

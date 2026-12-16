// Машины icon ба өнгө — батлагдсан дизайн системээс хөрвүүлсэн. Шинэ icon/өнгийг эхлээд дизайн системд нэмж,
// дараа нь энд ижил түлхүүрээр оруулна (ui.test.ts ангилал ба ялгаралыг шалгана).
// Зураг: Tabler Icons 3.31.0 (MIT, (c) 2020-2024 Pawel Kuna), outline, 24×24.

export type SvgNode = readonly [tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline' | 'polygon' | 'ellipse', attrs: Readonly<Record<string, string>>];

export const UNIT_ICONS = {
  "car": {
    "label": "Суудлын",
    "nodes": [
      [
        "path",
        {
          "d": "M7 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 17h-2v-6l2 -5h9l4 5h1a2 2 0 0 1 2 2v4h-2m-4 0h-6m-6 -6h15m-6 0v-5"
        }
      ]
    ]
  },
  "suv": {
    "label": "Жийп",
    "nodes": [
      [
        "path",
        {
          "d": "M5 17a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M16 17a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 9l2 -4h7.438a2 2 0 0 1 1.94 1.515l.622 2.485h3a2 2 0 0 1 2 2v3"
        }
      ],
      [
        "path",
        {
          "d": "M10 9v-4"
        }
      ],
      [
        "path",
        {
          "d": "M2 7v4"
        }
      ],
      [
        "path",
        {
          "d": "M22.001 14.001a4.992 4.992 0 0 0 -4.001 -2.001a4.992 4.992 0 0 0 -4 2h-3a4.998 4.998 0 0 0 -8.003 .003"
        }
      ],
      [
        "path",
        {
          "d": "M5 12v-3h13"
        }
      ]
    ]
  },
  "offroad": {
    "label": "Бартаат замын",
    "nodes": [
      [
        "path",
        {
          "d": "M5 3m0 2a2 2 0 0 1 2 -2h0a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h0a2 2 0 0 1 -2 -2z"
        }
      ],
      [
        "path",
        {
          "d": "M5 15m0 2a2 2 0 0 1 2 -2h0a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h0a2 2 0 0 1 -2 -2z"
        }
      ],
      [
        "path",
        {
          "d": "M15 3m0 2a2 2 0 0 1 2 -2h0a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h0a2 2 0 0 1 -2 -2z"
        }
      ],
      [
        "path",
        {
          "d": "M15 15m0 2a2 2 0 0 1 2 -2h0a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h0a2 2 0 0 1 -2 -2z"
        }
      ],
      [
        "path",
        {
          "d": "M9 18h6"
        }
      ],
      [
        "path",
        {
          "d": "M9 6h6"
        }
      ],
      [
        "path",
        {
          "d": "M12 6.5v-.5v12"
        }
      ]
    ]
  },
  "minivan": {
    "label": "Микроавтобус",
    "nodes": [
      [
        "path",
        {
          "d": "M5 18a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M15 18a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 18h-1a1 1 0 0 1 -1 -1v-11a2 2 0 0 1 2 -2h12a4 4 0 0 1 4 4h-18"
        }
      ],
      [
        "path",
        {
          "d": "M9 18h6"
        }
      ],
      [
        "path",
        {
          "d": "M19 18h1a1 1 0 0 0 1 -1v-4l-3 -5"
        }
      ],
      [
        "path",
        {
          "d": "M21 13h-7"
        }
      ],
      [
        "path",
        {
          "d": "M14 8v10"
        }
      ]
    ]
  },
  "bus": {
    "label": "Автобус",
    "nodes": [
      [
        "path",
        {
          "d": "M6 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M18 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M4 17h-2v-11a1 1 0 0 1 1 -1h14a5 7 0 0 1 5 7v5h-2m-4 0h-8"
        }
      ],
      [
        "path",
        {
          "d": "M16 5l1.5 7l4.5 0"
        }
      ],
      [
        "path",
        {
          "d": "M2 10l15 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 5l0 5"
        }
      ],
      [
        "path",
        {
          "d": "M12 5l0 5"
        }
      ]
    ]
  },
  "truck": {
    "label": "Ачааны",
    "nodes": [
      [
        "path",
        {
          "d": "M7 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 17h-2v-11a1 1 0 0 1 1 -1h9v12m-4 0h6m4 0h2v-6h-8m0 -5h5l3 5"
        }
      ]
    ]
  },
  "delivery": {
    "label": "Хүргэлтийн",
    "nodes": [
      [
        "path",
        {
          "d": "M7 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 17h-2v-4m-1 -8h11v12m-4 0h6m4 0h2v-6h-8m0 -5h5l3 5"
        }
      ],
      [
        "path",
        {
          "d": "M3 9l4 0"
        }
      ]
    ]
  },
  "semi": {
    "label": "Чирэгч",
    "nodes": [
      [
        "path",
        {
          "d": "M5 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 18h8m4 0h2v-6a5 7 0 0 0 -5 -7h-1l1.5 7h4.5"
        }
      ],
      [
        "path",
        {
          "d": "M12 18v-13h3"
        }
      ],
      [
        "path",
        {
          "d": "M3 17l0 -5l9 0"
        }
      ]
    ]
  },
  "loading": {
    "label": "Ачилттай",
    "nodes": [
      [
        "path",
        {
          "d": "M2 3h1a2 2 0 0 1 2 2v10a2 2 0 0 0 2 2h15"
        }
      ],
      [
        "path",
        {
          "d": "M9 6m0 3a3 3 0 0 1 3 -3h4a3 3 0 0 1 3 3v2a3 3 0 0 1 -3 3h-4a3 3 0 0 1 -3 -3z"
        }
      ],
      [
        "path",
        {
          "d": "M9 19m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M18 19m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ]
    ]
  },
  "trailer": {
    "label": "Чиргүүл",
    "nodes": [
      [
        "path",
        {
          "d": "M7 18a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M11 18h7a2 2 0 0 0 2 -2v-7a2 2 0 0 0 -2 -2h-9.5a5.5 5.5 0 0 0 -5.5 5.5v3.5a2 2 0 0 0 2 2h2"
        }
      ],
      [
        "path",
        {
          "d": "M8 7l7 -3l1 3"
        }
      ],
      [
        "path",
        {
          "d": "M13 11m0 .5a.5 .5 0 0 1 .5 -.5h2a.5 .5 0 0 1 .5 .5v2a.5 .5 0 0 1 -.5 .5h-2a.5 .5 0 0 1 -.5 -.5z"
        }
      ],
      [
        "path",
        {
          "d": "M20 16h2"
        }
      ]
    ]
  },
  "container": {
    "label": "Чингэлэг",
    "nodes": [
      [
        "path",
        {
          "d": "M20 4v.01"
        }
      ],
      [
        "path",
        {
          "d": "M20 20v.01"
        }
      ],
      [
        "path",
        {
          "d": "M20 16v.01"
        }
      ],
      [
        "path",
        {
          "d": "M20 12v.01"
        }
      ],
      [
        "path",
        {
          "d": "M20 8v.01"
        }
      ],
      [
        "path",
        {
          "d": "M8 4m0 1a1 1 0 0 1 1 -1h6a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1z"
        }
      ],
      [
        "path",
        {
          "d": "M4 4v.01"
        }
      ],
      [
        "path",
        {
          "d": "M4 20v.01"
        }
      ],
      [
        "path",
        {
          "d": "M4 16v.01"
        }
      ],
      [
        "path",
        {
          "d": "M4 12v.01"
        }
      ],
      [
        "path",
        {
          "d": "M4 8v.01"
        }
      ]
    ]
  },
  "cargo": {
    "label": "Ачаа, бараа",
    "nodes": [
      [
        "path",
        {
          "d": "M12 3l8 4.5l0 9l-8 4.5l-8 -4.5l0 -9l8 -4.5"
        }
      ],
      [
        "path",
        {
          "d": "M12 12l8 -4.5"
        }
      ],
      [
        "path",
        {
          "d": "M12 12l0 9"
        }
      ],
      [
        "path",
        {
          "d": "M12 12l-8 -4.5"
        }
      ],
      [
        "path",
        {
          "d": "M16 5.25l-8 4.5"
        }
      ]
    ]
  },
  "excavator": {
    "label": "Экскаватор",
    "nodes": [
      [
        "path",
        {
          "d": "M4 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M13 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M13 19l-9 0"
        }
      ],
      [
        "path",
        {
          "d": "M4 15l9 0"
        }
      ],
      [
        "path",
        {
          "d": "M8 12v-5h2a3 3 0 0 1 3 3v5"
        }
      ],
      [
        "path",
        {
          "d": "M5 15v-2a1 1 0 0 1 1 -1h7"
        }
      ],
      [
        "path",
        {
          "d": "M21.12 9.88l-3.12 -4.88l-5 5"
        }
      ],
      [
        "path",
        {
          "d": "M21.12 9.88a3 3 0 0 1 -2.12 5.12a3 3 0 0 1 -2.12 -.88l4.24 -4.24z"
        }
      ]
    ]
  },
  "bulldozer": {
    "label": "Бульдозер",
    "nodes": [
      [
        "path",
        {
          "d": "M2 17a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M12 17a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M19 13v4a2 2 0 0 0 2 2h1"
        }
      ],
      [
        "path",
        {
          "d": "M14 19h-10"
        }
      ],
      [
        "path",
        {
          "d": "M4 15h10"
        }
      ],
      [
        "path",
        {
          "d": "M9 11v-5h2a3 3 0 0 1 3 3v6"
        }
      ],
      [
        "path",
        {
          "d": "M5 15v-3a1 1 0 0 1 1 -1h8"
        }
      ],
      [
        "path",
        {
          "d": "M19 17h-3"
        }
      ]
    ]
  },
  "tractor": {
    "label": "Трактор",
    "nodes": [
      [
        "path",
        {
          "d": "M7 15m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 15l0 .01"
        }
      ],
      [
        "path",
        {
          "d": "M19 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M10.5 17l6.5 0"
        }
      ],
      [
        "path",
        {
          "d": "M20 15.2v-4.2a1 1 0 0 0 -1 -1h-6l-2 -5h-6v6.5"
        }
      ],
      [
        "path",
        {
          "d": "M18 5h-1a1 1 0 0 0 -1 1v4"
        }
      ]
    ]
  },
  "forklift": {
    "label": "Сэрээт ачигч",
    "nodes": [
      [
        "path",
        {
          "d": "M5 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M14 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 17l5 0"
        }
      ],
      [
        "path",
        {
          "d": "M3 17v-6h13v6"
        }
      ],
      [
        "path",
        {
          "d": "M5 11v-4h4"
        }
      ],
      [
        "path",
        {
          "d": "M9 11v-6h4l3 6"
        }
      ],
      [
        "path",
        {
          "d": "M22 15h-3v-10"
        }
      ],
      [
        "path",
        {
          "d": "M16 13l3 0"
        }
      ]
    ]
  },
  "crane-truck": {
    "label": "Автокран",
    "nodes": [
      [
        "path",
        {
          "d": "M5 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 18h8m4 0h2v-6a5 5 0 0 0 -5 -5h-1l1.5 5h4.5"
        }
      ],
      [
        "path",
        {
          "d": "M12 18v-11h3"
        }
      ],
      [
        "path",
        {
          "d": "M3 17v-5h9"
        }
      ],
      [
        "path",
        {
          "d": "M4 12v-6l18 -3v2"
        }
      ],
      [
        "path",
        {
          "d": "M8 12v-4l-4 -2"
        }
      ]
    ]
  },
  "tower-crane": {
    "label": "Цамхаг кран",
    "nodes": [
      [
        "path",
        {
          "d": "M6 21h6"
        }
      ],
      [
        "path",
        {
          "d": "M9 21v-18l-6 6h18"
        }
      ],
      [
        "path",
        {
          "d": "M9 3l10 6"
        }
      ],
      [
        "path",
        {
          "d": "M17 9v4a2 2 0 1 1 -2 2"
        }
      ]
    ]
  },
  "fire-truck": {
    "label": "Гал команд",
    "nodes": [
      [
        "path",
        {
          "d": "M5 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 18h8m4 0h2v-6a5 5 0 0 0 -5 -5h-1l1.5 5h4.5"
        }
      ],
      [
        "path",
        {
          "d": "M12 18v-11h3"
        }
      ],
      [
        "path",
        {
          "d": "M3 17l0 -5l9 0"
        }
      ],
      [
        "path",
        {
          "d": "M3 9l18 -6"
        }
      ],
      [
        "path",
        {
          "d": "M6 12l0 -4"
        }
      ]
    ]
  },
  "ambulance": {
    "label": "Түргэн тусламж",
    "nodes": [
      [
        "path",
        {
          "d": "M7 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 17h-2v-11a1 1 0 0 1 1 -1h9v12m-4 0h6m4 0h2v-6h-8m0 -5h5l3 5"
        }
      ],
      [
        "path",
        {
          "d": "M6 10h4m-2 -2v4"
        }
      ]
    ]
  },
  "generator": {
    "label": "Генератор",
    "nodes": [
      [
        "path",
        {
          "d": "M3 10v6"
        }
      ],
      [
        "path",
        {
          "d": "M12 5v3"
        }
      ],
      [
        "path",
        {
          "d": "M10 5h4"
        }
      ],
      [
        "path",
        {
          "d": "M5 13h-2"
        }
      ],
      [
        "path",
        {
          "d": "M6 10h2l2 -2h3.382a1 1 0 0 1 .894 .553l1.448 2.894a1 1 0 0 0 .894 .553h1.382v-2h2a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-2v-2h-3v2a1 1 0 0 1 -1 1h-3.465a1 1 0 0 1 -.832 -.445l-1.703 -2.555h-2v-6z"
        }
      ]
    ]
  },
  "motorcycle": {
    "label": "Мотоцикл",
    "nodes": [
      [
        "path",
        {
          "d": "M5 16m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"
        }
      ],
      [
        "path",
        {
          "d": "M19 16m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"
        }
      ],
      [
        "path",
        {
          "d": "M7.5 14h5l4 -4h-10.5m1.5 4l4 -4"
        }
      ],
      [
        "path",
        {
          "d": "M13 6h2l1.5 3l2 4"
        }
      ]
    ]
  },
  "moped": {
    "label": "Мопед",
    "nodes": [
      [
        "path",
        {
          "d": "M18 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M5 16v1a2 2 0 0 0 4 0v-5h-3a3 3 0 0 0 -3 3v1h10a6 6 0 0 1 5 -4v-5a2 2 0 0 0 -2 -2h-1"
        }
      ],
      [
        "path",
        {
          "d": "M6 9l3 0"
        }
      ]
    ]
  },
  "e-scooter": {
    "label": "Цахилгаан скүүтер",
    "nodes": [
      [
        "path",
        {
          "d": "M18 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M6 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"
        }
      ],
      [
        "path",
        {
          "d": "M8 17h5a6 6 0 0 1 5 -5v-5a2 2 0 0 0 -2 -2h-1"
        }
      ],
      [
        "path",
        {
          "d": "M10 4l-2 4h3l-2 4"
        }
      ]
    ]
  },
  "bicycle": {
    "label": "Дугуй",
    "nodes": [
      [
        "path",
        {
          "d": "M5 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"
        }
      ],
      [
        "path",
        {
          "d": "M19 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"
        }
      ],
      [
        "path",
        {
          "d": "M12 19l0 -4l-3 -3l5 -4l2 3l3 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"
        }
      ]
    ]
  },
  "plane": {
    "label": "Онгоц",
    "nodes": [
      [
        "path",
        {
          "d": "M16 10h4a2 2 0 0 1 0 4h-4l-4 7h-3l2 -7h-4l-2 2h-3l2 -4l-2 -4h3l2 2h4l-2 -7h3z"
        }
      ]
    ]
  },
  "helicopter": {
    "label": "Нисдэг тэрэг",
    "nodes": [
      [
        "path",
        {
          "d": "M3 10l1 2h6"
        }
      ],
      [
        "path",
        {
          "d": "M12 9a2 2 0 0 0 -2 2v3c0 1.1 .9 2 2 2h7a2 2 0 0 0 2 -2c0 -3.31 -3.13 -5 -7 -5h-2z"
        }
      ],
      [
        "path",
        {
          "d": "M13 9l0 -3"
        }
      ],
      [
        "path",
        {
          "d": "M5 6l15 0"
        }
      ],
      [
        "path",
        {
          "d": "M15 9.1v3.9h5.5"
        }
      ],
      [
        "path",
        {
          "d": "M15 19l0 -3"
        }
      ],
      [
        "path",
        {
          "d": "M19 19l-8 0"
        }
      ]
    ]
  },
  "drone": {
    "label": "Дрон",
    "nodes": [
      [
        "path",
        {
          "d": "M10 10h4v4h-4z"
        }
      ],
      [
        "path",
        {
          "d": "M10 10l-3.5 -3.5"
        }
      ],
      [
        "path",
        {
          "d": "M9.96 6a3.5 3.5 0 1 0 -3.96 3.96"
        }
      ],
      [
        "path",
        {
          "d": "M14 10l3.5 -3.5"
        }
      ],
      [
        "path",
        {
          "d": "M18 9.96a3.5 3.5 0 1 0 -3.96 -3.96"
        }
      ],
      [
        "path",
        {
          "d": "M14 14l3.5 3.5"
        }
      ],
      [
        "path",
        {
          "d": "M14.04 18a3.5 3.5 0 1 0 3.96 -3.96"
        }
      ],
      [
        "path",
        {
          "d": "M10 14l-3.5 3.5"
        }
      ],
      [
        "path",
        {
          "d": "M6 14.04a3.5 3.5 0 1 0 3.96 3.96"
        }
      ]
    ]
  },
  "ship": {
    "label": "Усан онгоц",
    "nodes": [
      [
        "path",
        {
          "d": "M2 20a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1"
        }
      ],
      [
        "path",
        {
          "d": "M4 18l-1 -5h18l-2 4"
        }
      ],
      [
        "path",
        {
          "d": "M5 13v-6h8l4 6"
        }
      ],
      [
        "path",
        {
          "d": "M7 7v-4h-1"
        }
      ]
    ]
  },
  "ferry": {
    "label": "Гатлага",
    "nodes": [
      [
        "path",
        {
          "d": "M2 18h15.293c1.02 0 1.972 -.503 2.536 -1.34l2.171 -3.66h-18.479z"
        }
      ],
      [
        "path",
        {
          "d": "M14 8l-1 -2"
        }
      ],
      [
        "path",
        {
          "d": "M6.107 12.675l1.384 -4.675h8l2.675 4.598"
        }
      ]
    ]
  },
  "boat": {
    "label": "Моторт завь",
    "nodes": [
      [
        "path",
        {
          "d": "M2 17h14.4a3 3 0 0 0 2.5 -1.34l3.1 -4.66h-6.23a4 4 0 0 0 -1.49 .29l-3.56 1.42a4 4 0 0 1 -1.49 .29h-5.73z"
        }
      ],
      [
        "path",
        {
          "d": "M6 13l1.5 -5"
        }
      ],
      [
        "path",
        {
          "d": "M6 8h8l2 3"
        }
      ]
    ]
  },
  "sailboat": {
    "label": "Дарвуулт",
    "nodes": [
      [
        "path",
        {
          "d": "M2 20a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1"
        }
      ],
      [
        "path",
        {
          "d": "M4 18l-1 -3h18l-1 3"
        }
      ],
      [
        "path",
        {
          "d": "M11 12h7l-7 -9v9"
        }
      ],
      [
        "path",
        {
          "d": "M8 7l-2 5"
        }
      ]
    ]
  },
  "train": {
    "label": "Галт тэрэг",
    "nodes": [
      [
        "path",
        {
          "d": "M21 13c0 -3.87 -3.37 -7 -10 -7h-8"
        }
      ],
      [
        "path",
        {
          "d": "M3 15h16a2 2 0 0 0 2 -2"
        }
      ],
      [
        "path",
        {
          "d": "M3 6v5h17.5"
        }
      ],
      [
        "path",
        {
          "d": "M3 11v4"
        }
      ],
      [
        "path",
        {
          "d": "M8 11v-5"
        }
      ],
      [
        "path",
        {
          "d": "M13 11v-4.5"
        }
      ],
      [
        "path",
        {
          "d": "M3 19h18"
        }
      ]
    ]
  },
  "sleigh": {
    "label": "Чарга",
    "nodes": [
      [
        "path",
        {
          "d": "M3 19h15a4 4 0 0 0 4 -4"
        }
      ],
      [
        "path",
        {
          "d": "M16 15h-9a4 4 0 0 1 -4 -4v-6l1.243 1.243a6 6 0 0 0 4.242 1.757h3.515v2a2 2 0 0 0 2 2h.5a1.5 1.5 0 0 0 1.5 -1.5a1.5 1.5 0 0 1 3 0v1.5a3 3 0 0 1 -3 3z"
        }
      ],
      [
        "path",
        {
          "d": "M15 15v4"
        }
      ],
      [
        "path",
        {
          "d": "M7 15v4"
        }
      ]
    ]
  },
  "person": {
    "label": "Ажилтан",
    "nodes": [
      [
        "path",
        {
          "d": "M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0"
        }
      ],
      [
        "path",
        {
          "d": "M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"
        }
      ]
    ]
  },
  "pedestrian": {
    "label": "Явган",
    "nodes": [
      [
        "path",
        {
          "d": "M13 4m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"
        }
      ],
      [
        "path",
        {
          "d": "M7 21l3 -4"
        }
      ],
      [
        "path",
        {
          "d": "M16 21l-2 -4l-3 -3l1 -6"
        }
      ],
      [
        "path",
        {
          "d": "M6 12l2 -3l4 -1l3 3l3 1"
        }
      ]
    ]
  },
  "horse": {
    "label": "Морь",
    "nodes": [
      [
        "path",
        {
          "d": "M7 10l-.85 8.507a1.357 1.357 0 0 0 1.35 1.493h.146a2 2 0 0 0 1.857 -1.257l.994 -2.486a2 2 0 0 1 1.857 -1.257h1.292a2 2 0 0 1 1.857 1.257l.994 2.486a2 2 0 0 0 1.857 1.257h.146a1.37 1.37 0 0 0 1.364 -1.494l-.864 -9.506h-8c0 -3 -3 -5 -6 -5l-3 6l2 2l3 -2z"
        }
      ],
      [
        "path",
        {
          "d": "M22 14v-2a3 3 0 0 0 -3 -3"
        }
      ]
    ]
  },
  "reindeer": {
    "label": "Цаа буга",
    "nodes": [
      [
        "path",
        {
          "d": "M3 3c0 2 1 3 4 3c2 0 3 1 3 3"
        }
      ],
      [
        "path",
        {
          "d": "M21 3c0 2 -1 3 -4 3c-2 0 -3 .333 -3 3"
        }
      ],
      [
        "path",
        {
          "d": "M12 18c-1 0 -4 -3 -4 -6c0 -2 1.333 -3 4 -3s4 1 4 3c0 3 -3 6 -4 6"
        }
      ],
      [
        "path",
        {
          "d": "M15.185 14.889l.095 -.18a4 4 0 1 1 -6.56 0"
        }
      ],
      [
        "path",
        {
          "d": "M17 3c0 1.333 -.333 2.333 -1 3"
        }
      ],
      [
        "path",
        {
          "d": "M7 3c0 1.333 .333 2.333 1 3"
        }
      ],
      [
        "path",
        {
          "d": "M7 6c-2.667 .667 -4.333 1.667 -5 3"
        }
      ],
      [
        "path",
        {
          "d": "M17 6c2.667 .667 4.333 1.667 5 3"
        }
      ],
      [
        "path",
        {
          "d": "M8.5 10l-1.5 -1"
        }
      ],
      [
        "path",
        {
          "d": "M15.5 10l1.5 -1"
        }
      ],
      [
        "path",
        {
          "d": "M12 15h.01"
        }
      ]
    ]
  },
  "dog": {
    "label": "Нохой",
    "nodes": [
      [
        "path",
        {
          "d": "M11 5h2"
        }
      ],
      [
        "path",
        {
          "d": "M19 12c-.667 5.333 -2.333 8 -5 8h-4c-2.667 0 -4.333 -2.667 -5 -8"
        }
      ],
      [
        "path",
        {
          "d": "M11 16c0 .667 .333 1 1 1s1 -.333 1 -1h-2z"
        }
      ],
      [
        "path",
        {
          "d": "M12 18v2"
        }
      ],
      [
        "path",
        {
          "d": "M10 11v.01"
        }
      ],
      [
        "path",
        {
          "d": "M14 11v.01"
        }
      ],
      [
        "path",
        {
          "d": "M5 4l6 .97l-6.238 6.688a1.021 1.021 0 0 1 -1.41 .111a.953 .953 0 0 1 -.327 -.954l1.975 -6.815z"
        }
      ],
      [
        "path",
        {
          "d": "M19 4l-6 .97l6.238 6.688c.358 .408 .989 .458 1.41 .111a.953 .953 0 0 0 .327 -.954l-1.975 -6.815z"
        }
      ]
    ]
  },
  "phone": {
    "label": "Утас",
    "nodes": [
      [
        "path",
        {
          "d": "M6 5a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-14z"
        }
      ],
      [
        "path",
        {
          "d": "M11 4h2"
        }
      ],
      [
        "path",
        {
          "d": "M12 17v.01"
        }
      ]
    ]
  },
  "pin": {
    "label": "Ерөнхий",
    "nodes": [
      [
        "path",
        {
          "d": "M9 11a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"
        }
      ],
      [
        "path",
        {
          "d": "M17.657 16.657l-4.243 4.243a2 2 0 0 1 -2.827 0l-4.244 -4.243a8 8 0 1 1 11.314 0z"
        }
      ]
    ]
  }
} as const satisfies Record<string, { label: string; nodes: readonly SvgNode[] }>;

export type UnitIconKey = keyof typeof UNIT_ICONS;

export const UNIT_ICON_CATEGORIES = [
  {
    "key": "passenger",
    "label": "Суудлын",
    "icons": [
      "car",
      "suv",
      "offroad",
      "minivan",
      "bus"
    ]
  },
  {
    "key": "cargo",
    "label": "Ачаа тээвэр",
    "icons": [
      "truck",
      "delivery",
      "semi",
      "loading",
      "trailer",
      "container",
      "cargo"
    ]
  },
  {
    "key": "special",
    "label": "Тусгай техник",
    "icons": [
      "excavator",
      "bulldozer",
      "tractor",
      "forklift",
      "crane-truck",
      "tower-crane",
      "fire-truck",
      "ambulance",
      "generator"
    ]
  },
  {
    "key": "two-wheel",
    "label": "Хоёр дугуйт",
    "icons": [
      "motorcycle",
      "moped",
      "e-scooter",
      "bicycle"
    ]
  },
  {
    "key": "air-water",
    "label": "Агаар, ус, төмөр зам",
    "icons": [
      "plane",
      "helicopter",
      "drone",
      "ship",
      "ferry",
      "boat",
      "sailboat",
      "train",
      "sleigh"
    ]
  },
  {
    "key": "living",
    "label": "Хүн, амьтан",
    "icons": [
      "person",
      "pedestrian",
      "horse",
      "reindeer",
      "dog"
    ]
  },
  {
    "key": "other",
    "label": "Бусад",
    "icons": [
      "phone",
      "pin"
    ]
  }
] as const satisfies readonly { key: string; label: string; icons: readonly UnitIconKey[] }[];

/** Машины өнгө. ink — icon-ы өнгө; хос бүр 4.5:1-ээс дээш ялгаралтай (unit-visuals.test.ts шалгана). */
export const UNIT_COLORS = [
  {
    "key": "white",
    "label": "Цагаан",
    "hex": "#f4f5f2",
    "ink": "#1a1f1c"
  },
  {
    "key": "silver",
    "label": "Мөнгөлөг",
    "hex": "#b9bfba",
    "ink": "#1a1f1c"
  },
  {
    "key": "black",
    "label": "Хар",
    "hex": "#22272a",
    "ink": "#ffffff"
  },
  {
    "key": "red",
    "label": "Улаан",
    "hex": "#c62828",
    "ink": "#ffffff"
  },
  {
    "key": "orange",
    "label": "Улбар шар",
    "hex": "#e8590c",
    "ink": "#1a1f1c"
  },
  {
    "key": "yellow",
    "label": "Шар",
    "hex": "#f2c230",
    "ink": "#1a1f1c"
  },
  {
    "key": "green",
    "label": "Ногоон",
    "hex": "#28803a",
    "ink": "#ffffff"
  },
  {
    "key": "teal",
    "label": "Оюу",
    "hex": "#0a7a8c",
    "ink": "#ffffff"
  },
  {
    "key": "blue",
    "label": "Цэнхэр",
    "hex": "#1c56c4",
    "ink": "#ffffff"
  },
  {
    "key": "navy",
    "label": "Хар хөх",
    "hex": "#1e3a6e",
    "ink": "#ffffff"
  },
  {
    "key": "purple",
    "label": "Нил ягаан",
    "hex": "#7048c6",
    "ink": "#ffffff"
  },
  {
    "key": "pink",
    "label": "Ягаан",
    "hex": "#c2255c",
    "ink": "#ffffff"
  },
  {
    "key": "brown",
    "label": "Хүрэн",
    "hex": "#7a4a22",
    "ink": "#ffffff"
  },
  {
    "key": "beige",
    "label": "Шаргал",
    "hex": "#d8c3a0",
    "ink": "#1a1f1c"
  }
] as const;

export type UnitColorKey = (typeof UNIT_COLORS)[number]['key'];

export const UNIT_STATUS_LABEL = {
  "moving": "Явж буй",
  "idle": "Асаалттай зогссон",
  "stopped": "Зогссон",
  "offline": "Холболтгүй",
  "never": "Огт холбогдоогүй"
} as const;

export type UnitStatus = keyof typeof UNIT_STATUS_LABEL;

export function isUnitIconKey(k: string): k is UnitIconKey {
  return Object.hasOwn(UNIT_ICONS, k);
}

export function unitColor(key: string | null | undefined): (typeof UNIT_COLORS)[number] {
  return UNIT_COLORS.find((c) => c.key === key) ?? UNIT_COLORS[1];
}

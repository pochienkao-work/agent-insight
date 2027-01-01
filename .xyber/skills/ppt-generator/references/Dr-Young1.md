# Dr-Young1 (溫潤智慧健康風)

**適用場景:**
- 智慧家庭健康中控系統 (Smart Home Health Console / OS)
- 居家醫療科技、預防醫學、長壽健康 (HealthTech / Preventive Medicine / Longevity)
- 軟硬體整合生態系與重型健康設備矩陣展示 (Health Appliances Ecosystem)
- 醫療級體驗 (Medical-grade UX) 與消費級高階產品設計介紹
- 智慧診斷、今日處方、即時監控、成效評估之閉環流程展示 (Closed-Loop Workflow)
- 健康物聯網 (Health IoT)、個人化健康檔案 (Personal Health Profile) 架構說明
- 結合生活美學與專業科技架構的商業提案、產品發布會或專題簡報

**圖片生成風格 Brief:**
```json
{
  "type": "16:9 full-slide PowerPoint image",
  "style_name": "Dr-Young1",
  "best_for": "智慧家庭健康、醫療科技、長壽醫學、居家健康中控、物聯網設備生態系、醫療級使用者體驗與資料閉環架構等兼具溫暖生活美學與嚴謹科技感的專業簡報場景",
  "visual_direction": "warm organic health-tech aesthetic, Nordic cozy lifestyle meets medical-grade precision, Bento-grid modular console layout, warm ivory paper background (#FAF7F2 / #FDFBF7), deep forest green primary accents (#1B382B, #2D4A3E), sage green secondary line art (#4E7A66, #5B8C73), soft rounded container cards with subtle elevation, refined bilingual typography (English + Traditional Chinese), minimalist line-art health icons, delicate natural lifestyle accents (potted plant, ceramic mug, candle, botanical sprigs) in quiet corners",
  "canvas": {
    "aspect_ratio": "16:9",
    "background": "warm ivory paper #FAF7F2 or #FDFBF7 with subtle organic warmth; clean and non-yellowing, breathable margins",
    "composition": "Bento-style modular cards with strong hierarchical alignment; clean header zone with botanical/tech icon badge, multi-column equipment/layer/workflow panels, structured question cards, and full-width bottom value chain banner",
    "density": "medium to high structured information density; neatly balanced cards, clear white space, and zero visual chaos"
  },
  "color_palette": {
    "primary": "deep forest green #1B382B / #244234 / #2D4A3E for main titles, primary numeric badges (① ② ③), and key emphasis",
    "secondary": "calm sage green #4E7A66 / #5B8C73 / #7D9D8B for subtitles, process arrows, secondary tags, and icon accents",
    "accent": "warm terracotta or soft amber #D97736 / #E08A52 used very sparingly for alerts or key milestones",
    "card_background": "pure white #FFFFFF or soft milky warm white #FBF9F5 with subtle 1px border (#E5ECE7) and soft ambient shadow",
    "neutral": "deep charcoal slate #1E2923 for primary body text, muted slate gray #5A6860 for secondary labels and descriptions",
    "rule": "harmonious blend of natural botanical warmth and clinical precision; strictly avoid cold harsh blues, dark cyber neon, heavy black backgrounds, or oversaturated rainbow palettes"
  },
  "typography": {
    "title": "modern high-end geometric sans-serif (e.g. Inter / Noto Sans TC), bold and authoritative, paired with bilingual English & Traditional Chinese subtitles",
    "body": "crisp clean sans-serif, well-spaced line-height, structured bullet points, bilingual term pairs (e.g. Term | 中文解釋)",
    "labels": "caps/small-caps English category markers (e.g. Layer 1, UX, OS) paired with clear Traditional Chinese micro-labels",
    "numbers": "large elegant numerals for numbered steps (1, 2, 3) or key question cards",
    "text_quality": "Traditional Chinese and English text must be exact, crystal-clear, and free of typos or blurred artifacts"
  },
  "layout_patterns": [
    "Bento-grid overview console: header with plant badge, left equipment list (1-10 items with icons), middle 3-layer architecture cards, top-right process flow (9-step chain), bottom-right 3 core question cards, bottom value chain banner",
    "Layered system architecture: 3-4 stacked rounded cards (Hardware Layer -> Console/UI Layer -> OS/Cloud Intelligence Layer) with vertical connecting arrows and icon line art",
    "Step-by-step user journey & data loop: horizontal sequence of rounded pill boxes with icons, step labels, and directional arrows connecting input, processing, and output",
    "Three core pillars / questions matrix: three numbered vertical or horizontal cards (1 How am I today? 2 What should I do today? 3 Did it work?) with metric tags and icon badges",
    "Equipment & hardware matrix: 2-column or 3-column grid of rounded cards displaying hardware line art, English technical name, and Traditional Chinese function description"
  ],
  "layout_usage_rule": "Use layout_blueprints as candidate starting points. Choose the layout based on the slide's semantic role (system overview, architecture stack, user journey, hardware catalog, or clinical outcome matrix). Maintain uniform color palette, typography hierarchy, line icon style, and warm ivory background across the entire deck.",
  "layout_blueprints": [
    {
      "name": "Bento 全景智慧中控儀表板 (Bento Multi-Card Console)",
      "sections": [
        {"position": "top", "count": 1, "labels": ["主標題 (Smart Home Health Console | 家庭健康智慧中控系統)", "核心副標"]},
        {"position": "left-column", "count": 1, "labels": ["設備矩陣清單 (1-10 項設備 + 極簡線稿圖標 + 中英名稱)"]},
        {"position": "center-column", "count": 3, "labels": ["Layer 1 重型健康設備", "Layer 2 智慧觸控中控台", "Layer 3 家庭健康年作業系統"]},
        {"position": "top-right", "count": 1, "labels": ["核心流程鏈 (9 步驟橫向節點與流向箭頭)"]},
        {"position": "bottom-right", "count": 3, "labels": ["三大核心提問卡片 (1. 我今天狀態如何？ 2. 今天該做什麼？ 3. 做完有效嗎？)"]},
        {"position": "bottom-full", "count": 1, "labels": ["醫療級體驗橫幅 (Device -> User -> Prescription -> Data 閉環)"]}
      ]
    },
    {
      "name": "分層系統架構與作業系統詳解 (Layered Architecture & OS)",
      "sections": [
        {"position": "top", "count": 1, "labels": ["架構單元標題", "設計理念與定位副標"]},
        {"position": "center-stack", "count": 3, "labels": ["硬體設備層 (Appliance/Sensor)", "中控交互層 (Touch Console/UI)", "雲端數據與 AI 決策層 (Healthspan OS)"]},
        {"position": "right-rail", "count": 2, "labels": ["安全控制與醫療認證", "跨裝置資料同步標準"]},
        {"position": "bottom", "count": 1, "labels": ["一覽式架構優勢總結"]}
      ]
    },
    {
      "name": "使用者旅程與數據閉環流程 (User Journey & Data Closed-Loop)",
      "sections": [
        {"position": "top", "count": 1, "labels": ["流程名稱 (智慧大腦核心架構)", "使用者體驗願景"]},
        {"position": "main-flow", "count": 8, "labels": ["身分識別", "健康檔案", "裝置識別", "今日處方", "引導訓練", "即時監控", "安全防護", "成效記錄"]},
        {"position": "bottom-cards", "count": 3, "labels": ["日常檢測指標", "動態處方生成機制", "長期健康成效回饋"]}
      ]
    },
    {
      "name": "三大核心決策與成效問答矩陣 (Three Core Pillars & Outcomes)",
      "sections": [
        {"position": "top", "count": 1, "labels": ["核心主題 (最佳首頁只回答三件事)", "決策引導說明"]},
        {"position": "card-1", "count": 1, "labels": ["大數字 1 + How am I today? (我今天狀態如何？) + 監測維度 (HRV/睡眠/心血管)"]},
        {"position": "card-2", "count": 1, "labels": ["大數字 2 + What should I do today? (今天該做什麼？) + 處方建議 (訓練/氧艙/復健)"]},
        {"position": "card-3", "count": 1, "labels": ["大數字 3 + Did it work? (做完有效嗎？) + 成效比較 (介入前後對比/疲勞指數)"]}
      ]
    }
  ],
  "visual_elements": {
    "allowed": "refined minimalist line-art icons (medical pods, treadmill, touch console, heart rate ECG, spine/musculoskeletal, cloud OS, shields, badges), rounded white cards with soft drop shadows and thin borders, numbered circular badges (1, 2, 3), step arrows, horizontal process pill nodes, small subtle lifestyle decorative objects (botanical sprigs, ceramic vase, warm mug, candle) placed quietly in corners without obstructing content",
    "avoid": "cold cyberpunk glow, heavy dark backgrounds, 3D glossy skeuomorphic elements, messy cartoon doodles, generic stock photos, saturated primary colors, unreadable tiny tables, cluttered unaligned text"
  },
  "image_treatment": {
    "photos": "soft, warm, natural lighting, Nordic/Japanese minimalist interior vibe, subtle depth of field",
    "screenshots": "clean vector mockups or line-art outlines of screens/consoles placed inside rounded device frames",
    "charts": "minimalist line charts, progress gauges, sparklines in forest green and sage tones on clean white cards",
    "illustrations": "consistent single-weight contour line art (stroke-based) with forest green or sage green tint"
  },
  "rendering_constraints": [
    "The slide must feel like an ultra-premium, warm yet medical-grade smart home health console interface.",
    "Maintain perfect harmony between cozy lifestyle aesthetics (warm ivory tones, subtle corner plants) and rigorous medical/tech architecture.",
    "All visible Chinese text must be Traditional Chinese (繁體中文) and perfectly legible.",
    "Maintain clean card alignment and generous whitespace across all layout blocks.",
    "No watermark, no unrelated branding logos, no arbitrary slide numbers unless explicitly requested."
  ]
}
```

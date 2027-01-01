// 協作總覽（個人模式）各卡片的說明文案：用途、每個數值的意義與計算方式。
//
// 維護規則
// - 計算方式以後端程式碼為準：backend/app/coach/{scoring,profile,recommend,trends,snapshots,queries}.py（公式版本 s1／p1／r1）。
//   後端公式或規則集預設值變更時，必須同步修改本檔；USER-GUIDE §5.1 為使用者端說明，兩者應一致。
// - 門檻與目標皆為規則集「預設值」，管理者可能調整；畫面以實際資料為準。
// - 文案只描述「觀察到的行為比率」，不評價能力，也不得作為考核依據。

export interface CardHelpItem { name: string; meaning: string; calc?: string }
export interface CardHelp { title: string; purpose: string; items: CardHelpItem[]; notes?: string[] }

const COMMON_NOTE = '所有數值皆為暫行、尚未校準的指標，描述「從互動紀錄觀察到的行為比率」，不是能力高低，也不得單獨作為考核依據；資料沒有記錄，不等於沒有做。'
const INSUFFICIENT = '「資料不足」不是 0 分，也不是低分，而是資料不夠、不下結論。'

const DIMENSION_NOTES = [
  `${INSUFFICIENT}顯示分數須同時滿足：任務數 ≥ 5（預設）、有效覆蓋率 ≥ 50%（預設）、至少一個行為可納入計分；任一不符就只顯示原因、不給分數。`,
  '行為比率看的是「比例」而非次數；比率達目標即為該行為滿分，不會超過 100。分數低不一定是壞事（例如短而明確的任務本來就不需要拆解），請搭配行為表逐項閱讀。',
  COMMON_NOTE
]

const THINKING_WORKING_ITEMS: CardHelpItem[] = [
  { name: '分數（大數字）', meaning: '此維度的整體表現，0–100；資料不足時顯示「資料不足」。', calc: '「有納入計分」的行為子分數取平均（各行為等權）。單一行為的可靠評估任務權重需 ≥ 3 才納入。' },
  { name: '有效覆蓋率', meaning: '此維度的行為中，有多少比例的適用任務被「可靠評估」。越高代表資料越足以下判斷，與表現好壞無關。', calc: '各行為覆蓋率的平均；單一行為覆蓋率＝被可靠評估的適用任務 ÷ 適用任務。只有欄位事實與 LLM 實際判讀成功才算，退回粗略規則的結果不計。' },
  { name: '任務數', meaning: '資料期間內您的任務（session）數。', calc: '期間內的 session 總數。' },
  { name: '行為', meaning: '此維度評估的行為項目。', calc: '依行為各有不同的適用任務範圍（實質／多輪／所有任務），見下列各行為。' },
  { name: '比率', meaning: '在該行為的適用任務中，出現該行為的任務所占比例。', calc: '出現該行為的任務數 ÷ 適用任務數（皆為可靠評估者）。' },
  { name: '目標', meaning: '計分時拿來對照比率的參考比率（暫行、尚未校準）。', calc: '預設目標比率，見下列各行為；返工為「上限」。' },
  { name: '子分數', meaning: '該行為的得分，0–100。', calc: '一般行為：min(100, 100 × 比率 ÷ 目標)；返工（越低越好）：100 × (1 − min(1, 返工率 ÷ 50%))。' }
]

export const CARD_HELP: Record<string, CardHelp> = {
  collaboration_score: {
    title: 'AI 協作總覽',
    purpose: '整體呈現您與 AI Agent 協作的概況：整體分數、協作成熟度、工作模式，以及七種行為傾向。',
    items: [
      { name: '整體分數（大數字）', meaning: '思考、工作、Agent 協作三個維度合併後的整體表現，0–100。', calc: '有足夠資料的維度分數取平均（等權）。至少 2 個維度有足夠資料才產生；只有部分維度時會註明「僅含 N/3 個維度」並重新正規化。' },
      { name: '資料不足原因', meaning: '不給整體分數的原因，例如只有 1/3 個維度有足夠資料。', calc: '有足夠資料的維度少於 2 個，或全部維度資料不足。' },
      { name: '成熟度（L1–L4）', meaning: '依整體分數與必要行為證據評定的協作成熟度。資料不足時不評等；L5（AI Native Professional）需人工判定，系統不會自動給出。', calc: '整體分數 < 40 為 L1（Basic User）；40–<60 為 L2（Effective User）；60–<75 為 L3（Advanced User）；≥ 75 為 L4（AI Orchestrator）。L3 須有「任務規劃」「問題拆解」證據，L4 須有「Skill 運用」「委派」證據，缺少則降一級並註明原因。門檻為預設值。' },
      { name: '工作模式', meaning: '互動風格，沒有好壞：多半只對話、對話與工具並用，或由 Agent 自主執行大量工具。', calc: '每個使用者回合的工具呼叫「中位數」：< 1 為「對話為主」；1–5 為「對話與工具並用」；> 5 為「Agent 自主執行為主」。有使用者回合的任務少於 5 個時資料不足。' },
      { name: '行為傾向（七種）', meaning: '觀察到的行為傾向（Planner、Explorer、Problem Solver、Executor、Reviewer、Experimenter、Orchestrator）。一個人可同時有多種傾向；「低」只代表較少觀察到該風格，不是能力不足。等級為 高／中高／中／低，或資料不足。', calc: '每個傾向由數個組成加權：每個組成得分＝min(1, 實際比率 ÷ 目標)，再依權重平均得 0–1 的傾向分數。≥ 0.75 高；≥ 0.55 中高；≥ 0.35 中；其餘低。任務數 < 5，或可靠評估的組成不到一半（以權重計）時資料不足。' }
    ],
    notes: [
      '各傾向的組成（目標）：Planner＝任務規劃 50%（權重 2）、問題拆解 40%；Explorer＝決策 30%、任務類型為研究／架構設計／資料分析的占比 25%；Problem Solver＝任務類型為除錯／問題解決的占比 30%、問題定義 70%、批判檢視 30%；Executor＝工具呼叫 ≥ 10 次的實質任務占比 60%；Reviewer＝結果驗證 50%（權重 2）、審查 15%；Experimenter＝用過 ≥ 2 個模型的任務占比 15%、是否同時使用 ≥ 2 個 Agent（各 ≥ 3 個任務）；Orchestrator＝委派 20%、Skill 運用 40%（皆為複雜任務）。',
      INSUFFICIENT,
      COMMON_NOTE
    ]
  },

  thinking: {
    title: 'Thinking Capability（思考）',
    purpose: '呈現您在提出問題、建立背景、拆解與檢視問題上的行為比率，看您的思考過程中有多少比例出現這些良好做法。',
    items: [
      ...THINKING_WORKING_ITEMS,
      { name: '問題定義', meaning: '是否清楚說明要解決的問題。', calc: '適用：所有任務；目標 70%。' },
      { name: '背景建立', meaning: '是否提供足夠的背景與限制。', calc: '適用：所有任務；目標 70%。' },
      { name: '問題拆解', meaning: '是否把大任務拆成小步驟。', calc: '適用：實質任務；目標 40%。' },
      { name: '批判檢視', meaning: '是否質疑或檢視回應內容。', calc: '適用：實質任務；目標 30%。' },
      { name: '決策', meaning: '是否比較選項並做出決定。', calc: '適用：實質任務；目標 30%。' },
      { name: '需求修正', meaning: '是否在對話中釐清、修正需求。', calc: '適用：多輪任務（使用者回合 ≥ 2）；目標 40%。' }
    ],
    notes: [
      '實質任務＝使用者回合 ≥ 2，或工具呼叫 ≥ 5 次；多輪任務＝使用者回合 ≥ 2。',
      ...DIMENSION_NOTES
    ]
  },

  working: {
    title: 'Working Efficiency（工作）',
    purpose: '呈現您在規劃任務、驗證結果與減少返工上的行為比率，看您的工作流程是否穩健。',
    items: [
      ...THINKING_WORKING_ITEMS,
      { name: '任務規劃', meaning: '是否先規劃再執行。', calc: '適用：實質任務；目標 50%。' },
      { name: '結果驗證', meaning: '是否驗證結果（如執行測試、檢查輸出）。因無法判定測試是否通過，信心上限較低。', calc: '適用：實質任務；目標 50%。' },
      { name: '返工', meaning: '是否需要推翻重做；比率越低越好。', calc: '適用：實質任務；上限 50%（返工率達 50% 以上為 0 分）。' }
    ],
    notes: [
      '實質任務＝使用者回合 ≥ 2，或工具呼叫 ≥ 5 次。',
      ...DIMENSION_NOTES
    ]
  },

  agent_collaboration: {
    title: 'Agent Collaboration',
    purpose: '呈現您在複雜任務中運用 Skill 與委派 subagent 的程度，以及您的任務分散在哪些 Agent 上。',
    items: [
      { name: '分數（大數字）', meaning: '協作維度的表現，0–100；資料不足時顯示「資料不足」。', calc: '「Skill 運用」（目標 40%）與「委派」（目標 20%）兩個行為的子分數取平均；兩者都只看複雜任務（工具呼叫 ≥ 10 次，或使用者回合 ≥ 4）。子分數＝min(100, 100 × 比率 ÷ 目標)。' },
      { name: '有效覆蓋率', meaning: '複雜任務中被可靠評估的比例。', calc: '兩個行為覆蓋率的平均。' },
      { name: 'Agent 任務數與占比', meaning: '各 Agent（Claude Code、Codex、Gemini、Antigravity、Copilot）上的任務數與占比，只描述分布，不以用量評價。', calc: '占比＝該 Agent 的任務數 ÷ 全部任務數。' }
    ],
    notes: [
      '沒有複雜任務時，容易顯示資料不足。',
      INSUFFICIENT,
      COMMON_NOTE
    ]
  },

  improvement_coach: {
    title: 'AI Improvement Coach',
    purpose: '把比率偏低的行為轉成具體的改善建議，並追蹤您的改善計畫進度。',
    items: [
      { name: '改善計畫進度（已完成 / 總數）', meaning: '您的改善計畫中，已完成的項目數與總項目數。', calc: '已完成＝狀態為「完成」的計畫項目數；總數＝目前進行中（啟用）的項目數＋已完成的項目數。項目與狀態由您在改善教練頁管理。' },
      { name: '優先建議', meaning: '最值得先改善的領域（最多顯示前 3 項），含領域名稱、優先程度與觀察到的事實。領域包含任務規劃、問題拆解、結果驗證、Skill 運用、Agent 選擇、成本效率。', calc: '以比率為依據的領域：當行為比率 < 目標 × 0.6 才會建議；排序依優先程度，再依信心值高者優先。' },
      { name: '優先程度', meaning: '落差大小：優先處理、建議處理、可以留意。', calc: '依「比率 ÷ 目標」分級：< 0.3 為優先處理；0.3–<0.6 為建議處理；≥ 0.6 或無法計算為可以留意。' },
      { name: '尚未評估', meaning: '因資料不足而沒有評估的領域；沒有可靠評估資料就不產生建議。' }
    ],
    notes: [
      '建議皆附觀察事實，可到「行為證據」核對。',
      COMMON_NOTE
    ]
  },

  behavior_evolution: {
    title: 'Behavior Evolution（成長趨勢）',
    purpose: '以「月」為單位觀察您的協作指標變化，回答四個成長問題。需累積至少 2 個月、且為同一規則版本與公式版本的快照才會出現。',
    items: [
      { name: '成長問題與狀態', meaning: '四個問題：是否越來越懂得使用 Agent、是否減少返工、是否更善用 Skill、是否更常運用多個 Agent。狀態為「朝期望方向變化」「沒有明顯變化」「朝相反方向變化」或「資料不足」。', calc: '比較同一規則版本內最早與最新月份的數值：Agent Collaboration 分數變動 ≥ ±5 分；返工率與複雜任務 Skill 呼叫率變動 ≥ ±5 個百分點；同時使用的 Agent 數（各 ≥ 3 任務）變動 ≥ ±1 個，才算有變化。方向符合期望（分數／Skill 率／Agent 數越高越好，返工率越低越好）為「朝期望方向變化」，相反為「朝相反方向變化」，未達門檻為「沒有明顯變化」。' },
      { name: '指標表的月度數值', meaning: '縱軸為指標、橫軸為月份。Thinking＝思考維度分數；Planning＝任務規劃子分數；Execution＝工作維度分數；Verification＝結果驗證子分數；Collaboration＝協作維度分數。', calc: '各月批次所算出的同名分數（0–100）。' },
      { name: '括號內的 +／− 數字', meaning: '與上個月相比的變化量。', calc: '本月值 − 上月值（取小數 1 位）；僅在同規則與公式版本、且兩個月都有分數時計算。' },
      { name: '備註標籤', meaning: '說明該月數值為何不宜直接比較。', calc: '「規則或公式版本不同，不可直接比較」「其中一個月資料不足，無法比較」「覆蓋率變動較大，差異不能視為能力變化」。' }
    ],
    notes: [
      '兩端月份的有效覆蓋率相差 ≥ 20 個百分點時，系統不下結論（差異可能來自資料完整度，而非行為改變）。',
      INSUFFICIENT,
      COMMON_NOTE
    ]
  },

  evidence_explorer: {
    title: 'Evidence Explorer',
    purpose: '顯示系統為您累積的行為證據筆數，並提供前往「行為證據」頁瀏覽、核對每筆證據的入口。',
    items: [
      { name: '筆證據（大數字）', meaning: '系統從您的互動紀錄中觀察到的行為證據總筆數。筆數越多代表觀察到的跡象越多，但不代表分數越高。', calc: '本次分析批次中屬於您的證據筆數合計（所有行為偵測結果加總，不分信心高低）。' }
    ],
    notes: [
      '各行為的分數與建議都可追溯到這些證據；點「瀏覽所有證據」可查看每一筆。',
      COMMON_NOTE
    ]
  },

  observability_coverage: {
    title: 'Observability Coverage（資料完整度）',
    purpose: '呈現各維度與各 Agent 來源的資料完整度，說明分數為何顯示或為何「資料不足」，避免因不同 Agent 的資料採集完整度不同而造成不公平評分。',
    items: [
      { name: '各維度有效覆蓋率', meaning: 'Thinking、Working、Collaboration 各自可被可靠評估的比例。覆蓋率低不代表表現差，代表資料不夠判斷。', calc: '與各維度卡片的有效覆蓋率相同（維度內各行為覆蓋率的平均）。≥ 50%（預設門檻）才可能顯示分數。' },
      { name: '各來源任務數', meaning: '每個 Agent 來源（Claude Code、Codex、Gemini、Antigravity、Copilot）在期間內的任務數。', calc: '依來源統計的 session 數；任務總數 < 5（預設）時所有維度顯示資料不足。' },
      { name: '資料類別狀態（用量、回應文字等完整性類）', meaning: '該來源此類資料是否足以評估：資料充足、資料不足、來源不支援、沒有任務；有任務時另顯示覆蓋率百分比。', calc: '沒有任務＝沒有任務；來源不支援＝該來源本來就沒有這類資料；任務數 < 最少任務數或覆蓋率 < 門檻＝資料不足；其餘＝資料充足。' },
      { name: '資料類別狀態（Tool Call、檔案路徑、Skill、測試事件等能力類）', meaning: '視使用情境才會出現：來源不支援、本期有觀察到、本期未觀察到。未觀察到不代表沒有做，也不影響分數。', calc: '來源支援且本期有該資料＝本期有觀察到；來源支援但本期沒有＝本期未觀察到；絕不顯示「資料不足」。' },
      { name: '門檻', meaning: '資料不足的判定門檻：有效覆蓋率與最少任務數；低於門檻只顯示「資料不足」，不給分數。', calc: '預設覆蓋率 50%、最少 5 個任務；實際數值以畫面該行顯示為準（管理者可能調整）。' }
    ],
    notes: [INSUFFICIENT, COMMON_NOTE]
  },

  // ---- Skill 建議頁（/coach/skills）：計算方式以 backend/app/coach/{skills,skillscan}.py、routers/coach_skills.py 為準（公式版本 k1）----

  skill_roadmap_item: {
    title: 'Skill 建議（單項推薦）',
    purpose: '系統依您在資料期間內可觀察到的行為，挑出建議您導入的一項 Skill（可重複使用的工作指令範本），說明為什麼推薦、依據的證據，並可由此產生 SKILL.md 草稿供您審核。',
    items: [
      { name: '序號（圓形數字）', meaning: '推薦的先後順序，1 為最優先。', calc: '依優先度（優先處理 → 建議處理 → 可以留意）、信心由高到低、再依系統 Skill 目錄順序排序。' },
      { name: 'Skill 名稱與一句話說明', meaning: '建議導入的 Skill 與它的用途。Skill 只是範本，需要您審核後自行放到要使用的 Agent 的 skills 目錄。', calc: '系統內建的 Skill 目錄（例如 Task Planning、QA Reviewer、Requirement Analysis、Debugging Assistant、Documentation、Agent Orchestration、Technical Evaluation）。' },
      { name: '優先度（優先處理／建議處理／可以留意）', meaning: '建議導入的急迫程度，不代表您的能力高低。', calc: '由「改善建議」推得者沿用該建議的優先度；由行為比率推得：需求修正比率 ≥ 50% → 建議處理（Requirement Analysis）、決策比率 ≥ 40% → 可以留意（Technical Evaluation）；由任務分類推得：Debugging／Documentation 占可信分類任務 ≥ 25% → 可以留意，≥ 40% → 建議處理；跨 Agent 接續工作 ≥ 10 次 → 可以留意（Agent Orchestration）。' },
      { name: '信心', meaning: '這項推薦所依據的觀察有多可靠，0–100%。樣本越多越高，有上限。', calc: '由行為比率或任務分類推得：min(80%, 50% + 30% × min(1, 樣本任務數 ÷ 20))；由跨 Agent 流向（事實）推得：min(90%, 50% + 30% × min(1, 接續次數 ÷ 20))；由改善建議推得者沿用該建議的信心。' },
      { name: '為什麼推薦', meaning: '推薦的觀察依據，措辭為「觀察到…」，只描述事實與比例。', calc: '例如「在 N 個多輪任務中，M 個（X%）觀察到修正或補充先前需求的跡象」。' },
      { name: '對應改善領域', meaning: '若推薦來自某項改善建議，會標示對應領域，可到「改善教練」查看個人改善計畫。', calc: '任務規劃／問題拆解 → Task Planning；結果驗證 → QA Reviewer；Agent 選擇 → Agent Orchestration。' },
      { name: '證據', meaning: '連到「行為證據」頁，可核對推薦所依據的行為證據；沒有可瀏覽的證據時顯示證據類型。', calc: '證據只存來源參照與簡短觀察，不複製對話全文。' },
      { name: '產生草稿／查看草稿', meaning: '依這項推薦產生 SKILL.md 草稿，並在右側「草稿審核」審核。只有本人可產生；管理員只能看推薦清單。', calc: '草稿可由 LLM 依通用範本與觀察事實改寫，或直接用範本；LLM 不可用時退回範本。已核准或已拒絕後可再產生新版本。' }
    ],
    notes: [
      '只有期間內任務數達最少任務數（預設 5）才會推薦；已經在使用類似 Skill（名稱相符且有被呼叫）的不會再推薦，並說明原因。',
      '沒有推薦不代表不需要：資料沒有記錄，不等於沒有做；沒有足夠可靠的證據時系統寧可不推薦。',
      COMMON_NOTE
    ]
  },

  skill_effectiveness: {
    title: '已核准 Skill 的使用概況',
    purpose: '列出您已核准的 Skill 草稿目前的使用情形，供您自己觀察導入後有沒有真的被用到；僅並列數字，不評斷成效。',
    items: [
      { name: '目前被呼叫次數', meaning: '該 Skill 目前在資料期間內被實際呼叫的次數。', calc: '依分析批次的 Skill 統計；對非 Claude 來源是以「讀取 SKILL.md」推估，只是推估。' },
      { name: '相關行為比率', meaning: '與該 Skill 目的相關的行為（例如 QA Reviewer 對應結果驗證）目前的比率；資料不足時顯示「—」。', calc: '該行為在其適用任務中的比率，且須為可納入計分的可靠評估；否則不顯示。' },
      { name: '核准於', meaning: '您核准這份草稿的時間。', calc: '核准當下記錄的時間。' }
    ],
    notes: [
      '次數不是能力，也不能單獨證明 Skill 有效；要看導入前後的變化，需要月度快照（成長趨勢功能）累積足夠月份。',
      COMMON_NOTE
    ]
  },

  skill_draft: {
    title: '草稿審核',
    purpose: '審核由推薦產生的 SKILL.md 草稿：檢視安全掃描結果、必要時修改內容，再決定核准或拒絕。核准後只提供下載或複製，系統絕不會自動寫入或安裝到任何 Agent 的目錄。',
    items: [
      { name: '草稿名稱與版本', meaning: '草稿對應的 Skill 與版本號；每次重新產生就是新的版本。', calc: '同一 Skill 每次產生草稿版本加 1。' },
      { name: '狀態', meaning: '待審核、已修改（待審核）、已核准、已拒絕。', calc: '產生後為待審核；您儲存修改後為已修改；核准或拒絕後不可再編輯。' },
      { name: '產生方式（LLM／範本）', meaning: '這份草稿是 LLM 改寫的，還是系統範本直接產生的；兩者都必須由您審核。', calc: 'LLM 可用且輸出通過格式驗證時為 LLM；否則退回範本。送給 LLM 的只有通用範本與觀察事實（數字與 Skill 名稱），不含對話內容，也不含姓名與帳號。' },
      { name: '安全掃描', meaning: '檢查草稿格式與是否含機密或危險指令。「阻擋」項目未排除前不能核准；「提醒」項目請自行判斷。', calc: '掃描檔頭（name、description）、必要章節（Objective、Workflow、Output），以及金鑰／密碼／個資、刪除或強制推送、sudo、下載後執行、修改 Agent 設定或 skills 目錄、要求忽略指示、外部連結等；屬盡力而為，不能取代您的人工審閱。' },
      { name: '內容編輯框', meaning: '草稿全文（SKILL.md）。待審核或已修改時可編輯。', calc: '—' },
      { name: '儲存並重新掃描', meaning: '儲存您的修改並重新做安全掃描。', calc: '內容有改動才可按；儲存後狀態變為已修改。' },
      { name: '核准／拒絕', meaning: '核准＝同意這份內容可使用；拒絕＝不採用。', calc: '核准需先儲存修改、且安全掃描通過；拒絕隨時可按。' },
      { name: '下載 SKILL.md／複製內容', meaning: '核准後才出現，方便您自行放到要使用的 Agent 的 skills 目錄。', calc: '系統不會自動安裝。' }
    ],
    notes: [
      '草稿屬於個人：管理員只看得到推薦清單，不能檢視草稿內容或代為核准。',
      COMMON_NOTE
    ]
  }
}

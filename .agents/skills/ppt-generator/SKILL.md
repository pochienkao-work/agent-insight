---
name: ppt-generator
description: Generate visually unified image-based PPT/PPTX decks from articles, reports, papers, notes, or outlines. Supports `create`, `build`, `status`, `fix`, `assemble`, `notes`, `save-style`, and `help` commands (e.g. `/create`, `/build`, `/help`).
---

# PPT Generator

## Overview

This skill creates image-based PowerPoint decks from source material. Each slide is a complete 16:9 generated image. Final images are assembled into `.pptx` with `scripts/assemble_ppt.py`.

Use this when the user wants a visually unified presentation and accepts full-slide image pages.

### Render mode（`--mode`）

| 模式 | 內容 | 適用 |
|---|---|---|
| `image`（預設） | 每頁是一張完整生成的圖片（含文字），組裝成 `.pptx` | 視覺最統一、不需要改字 |
| `hybrid` | `.pptx` 使用原生可編輯文字框，只有插圖/背景由原生圖片工具生成（圖內不含文字） | 需要日後修改文字、備註、搜尋，或避免圖片中文字生成錯誤 |

用 `/create <來源/主題描述> --mode hybrid`（或自然語言「要可編輯文字的 PPT」）選擇；未指定時為 `image`。模式記錄在 `deck_spec.json` 的 `render_mode`，並在大綱核准時向使用者確認。`hybrid` 的所有規則見 `docs/hybrid-mode.md`；下方各 Hard Constraints 與流程在兩種模式皆適用，除非該文件另有說明。若每個圖表/形狀都必須能個別編輯（非僅文字），兩種模式都不適用。

Slide images are produced only by the host agent's own native image generation/editing capability (its built-in image tool, for example `image_gen` or `image_generate`). This skill does not call any external image API (OpenAI or otherwise) and has no CLI/API fallback. If the current agent has no native image-creation capability, drop image generation entirely rather than substituting another method — see `docs/backend-selection.md`.

## Commands

| 指令 | 處理範圍 | 產出/行為 |
|---|---|---|
| `/create <來源/主題描述> [--mode image\|hybrid]` | 新專案 | 理解來源、起草 `outline.md`，停在大綱核准前等待確認（Default Workflow 步驟 1-2）。無輸出目錄參數，一律依「輸出目錄規則」自動決定（`{base_dir}` = `.runtime/ppt-generator/`，專案資料夾 = `<TOPIC-NAME>-yyyymmdd`） |
| `/build` | 已核准大綱的專案 | 走完風格 → backend → 樣張 → 專案目錄/素材 → 全量生成 → QA → 講稿 → 組裝 → 回報（步驟 3-12），過程中仍在既有 gate 停下等確認 |
| `/status [deck_dir]` | 既有專案 | 回報目前卡在哪個 gate、各投影片生成狀態，不建立或修改任何檔案 |
| `/fix <slide_id> [說明]` | 既有專案（已生成投影片） | 用原生圖片工具的 edit 能力局部修正單一頁，驗證後取代該 `slide_XX.png` |
| `/assemble` | 既有專案（`origin_image/` 已備妥） | 只重跑組裝成 `.pptx`，不重新生成投影片圖片 |
| `/notes` | 既有專案 | （重新）撰寫 `speech.md` 講稿，不觸發投影片生成或組裝 |
| `/save-style [名稱]` | 已核准/已生成的風格 | 存入個人風格庫 `{runtime_home}/references/` 供未來重用 |
| `/help` | - | 顯示本 SKILL 的用法說明 |

呼叫方式：**參數式（建議）**如上表（例：`create 幫我把 docs/report.md 做成 10 頁 PPT`）；也可以直接用自然語言描述需求（例如「幫我把這篇文章做成 PPT」「繼續生成」「這頁文字被截斷了幫我修一下」），效果相同，不需要記住指令名稱。指令名稱不強制要加 `/` 前綴，文件中統一以 `` `/create` `` 這類形式標示。

### 輸出目錄規則

輸出目錄固定基於 `.runtime/<SKILL-NAME>/<TOPIC-NAME>-yyyymmdd` 規則（相對於目前工作區根目錄）：

- `{base_dir}` = `<workspace>/.runtime/ppt-generator/`（`<SKILL-NAME>` 即 `ppt-generator`）。
- `{deck_name}` = `<TOPIC-NAME>-yyyymmdd`：`<TOPIC-NAME>` 由簡報主題/來源標題精簡而成（建議英數字與 `-`，必要時可含中文，避免空白與檔名非法字元）；`yyyymmdd` 為建立當日日期。
- 實際專案資料夾 = `{base_dir}/{deck_name}/`，即 `.runtime/ppt-generator/<TOPIC-NAME>-yyyymmdd/`；其下結構（`origin_image/`、`outline.md`、`speech.md`、`deck_spec.json`、`slide_jobs.json`、`{deck_name}.pptx`）不變，所有 scripts 的 `{base_dir}` / `{deck_name}` 參數沿用此定義。
- 輸出目錄不可由使用者以參數指定（`/create` 無輸出目錄參數），一律套用上述規則，不需詢問輸出位置。
- 同名資料夾已存在（同主題同日）時，不覆寫，先告知使用者並詢問要沿用或加後綴（如 `-2`）。
- `{deck_name}` 於大綱階段決定，並在大綱核准時一併向使用者確認完整路徑。

## `/help`

Trigger: the user types `/help`, or asks how this skill works, what it can do, or what commands/parameters it takes (e.g. "ppt-generator 怎麼用", "這個 SKILL 有哪些指令").

When triggered, do not start the deck workflow. Reply directly in the user's language (Traditional Chinese for Traditional-Chinese-speaking users), covering every item below (condense wording as needed, but keep all points):

1. One-sentence purpose: this skill turns an article/report/paper/notes/outline into a visually unified, image-based `.pptx` deck — every slide is one generated image, not editable textboxes/shapes.
2. Prerequisite: it only works when the current agent has a native image generation/editing tool (e.g. `image_gen`, `image_generate`). It never calls an external image API; if no native image tool is available, it cannot produce slide images and should say so instead of substituting another method.
3. How to invoke: show the `Commands` table above (`/create`, `/build`, `/status`, `/fix`, `/assemble`, `/notes`, `/save-style`, `/help`). No special syntax is required — natural language works just as well (e.g. "幫我把這篇文章做成 PPT"), and either way must eventually supply source file/topic. There is no output directory parameter: output always goes to `.runtime/ppt-generator/<TOPIC-NAME>-yyyymmdd/` (see 輸出目錄規則), so `/create` never asks for it. Commands are a shortcut, not a requirement.
4. Condensed flow (mirrors `Default Workflow` below, and maps to `/create` then `/build`): understand source → draft and approve `outline.md` (`/create`) → confirm one unified visual style (offer 2-3 options, or reuse a saved/user-supplied style) → confirm the image backend is available → generate and approve one sample slide → prepare the project folder and any required source assets → generate the rest of the slides (via subagents when available) → QA and repair → write `speech.md` speaker notes → assemble the final `.pptx` → report results and offer to save the style for reuse (all of the above via `/build`). Use `/status`, `/fix`, `/assemble`, `/notes`, or `/save-style` afterward for point fixes without rerunning the whole pipeline.
5. Output layout: `.runtime/ppt-generator/<TOPIC-NAME>-yyyymmdd/` (= `{base_dir}/{deck_name}/`) containing `origin_image/slide_XX.png`, `outline.md`, `speech.md`, `deck_spec.json`, `slide_jobs.json`, and `{deck_name}.pptx`. See `docs/project-assembly-and-reporting.md` for the full structure.
44: 6. Built-in style references live in `references/*.md` (14 styles, e.g. 清爽專業風、創意雜誌風、麥肯錫風格、資料儀表盤風、Dr-Young1、Dr-Young-WhiteMedical — see `docs/outline-style-and-sample.md` for the full list); the user can also say "保存這個風格" to save the current/approved style for future reuse (`docs/style-library.md`), stored outside the skill install at `{runtime_home}/references/` so it survives skill updates.
45: 7. Point to `docs/` for deeper detail if the user asks about a specific phase (backend selection, subagent dispatch, asset handling, assembly).
46: 
47: Example reply template (adapt wording, keep the content):
48: 
49: ```text
50: 這個技能（ppt-generator）可以把文章、報告、論文、筆記或大綱，做成一份視覺風格統一的圖片版 PowerPoint（每一頁都是一張完整生成的圖片，不是可個別編輯的文字框/圖形）。
51: 
52: 使用前提：目前的 Agent 必須具備原生的圖片生成能力（例如 image_gen 或 image_generate）。這個技能不會呼叫任何外部圖片 API；如果目前 Agent 沒有原生圖片生成能力，就無法產生投影片圖片，會直接告知你，不會用其他方式湊合。
53: 
54: 怎麼用：可以用指令，也可以直接用自然語言描述需求，兩者效果相同：
55: 
56: - `/create <來源/主題描述> [--mode image|hybrid]`：開新專案，起草大綱 outline.md，等你確認。`--mode` 預設 image（整頁圖片），hybrid 為「可編輯文字 + 部分生成圖」。輸出目錄固定為 .runtime/ppt-generator/<主題>-yyyymmdd/，無需也無法另外指定。
57: - `/build`：大綱確認後，接著跑完風格、圖片能力確認、樣張、全量生成、品質檢查、講稿到組裝成 .pptx 的整段流程。
58: - `/status`：查目前卡在哪一步、哪些投影片還沒完成。
59: - `/fix <頁碼>`：局部修正某一頁。
60: - `/assemble`：圖片都準備好後，只重新打包成 .pptx。
61: - `/notes`：只（重新）寫 speech.md 講稿。
62: - `/save-style`：把目前的風格存進個人風格庫，之後直接複用。
63: 
64: 大致流程（`/create` + `/build`）：理解來源內容 → 擬定並確認 outline.md → 確認統一的視覺風格（會提供 2-3 個方向讓你選，也可以指定已存的風格）→ 確認圖片生成能力可用 → 產生並確認一張樣張 → 準備專案資料夾與所需的原始圖片素材 → 產生其餘所有投影片（有 subagent 時會平行分工）→ 品質檢查與修正 → 撰寫 speech.md 講稿 → 組裝成最終的 .pptx → 回報結果，並視情況詢問是否要把這次的風格存起來以後重複使用。
65: 
66: 輸出位置：`.runtime/ppt-generator/<主題>-yyyymmdd/`，內含 `origin_image/slide_XX.png`、`outline.md`、`speech.md`、`deck_spec.json`、`slide_jobs.json` 與最終的 `{deck_name}.pptx`。
67: 
68: 內建風格：`references/` 目錄下共 14 種風格（例如 清爽專業風、創意雜誌風、麥肯錫風格、資料儀表盤風、Dr-Young1、Dr-Young-WhiteMedical…），也可以說「保存這個風格」把目前的風格存起來，之後直接複用。
69: ```

## Hard Constraints

- Read the relevant `Reference Map` files before each phase. This file is the orchestration contract; detailed rules live in `docs/` and worker prompts in `prompts/`.
- Respect approval gates. Do not create final `deck_spec.json`, `speech.md`, prompt jobs, slide images, or `.pptx` before the approvals in `docs/workflow-gates-and-progress.md`.
- After the user approves the sample slide and authorizes full-deck generation, every remaining slide image job must be dispatched to a slide subagent whenever subagents are available.
- The main agent owns orchestration, prompt jobs, state recording, QA, speaker notes, and assembly. Do not silently replace available slide subagents with sequential production.
- Every final `origin_image/slide_XX.png` must be generated by the host agent's native image generation/editing tool.
- Local drawing, Pillow, SVG, HTML/CSS/canvas screenshots, python-pptx/PptxGenJS layouts, external image APIs, and manual overlays are failure modes, not fallbacks for generating slide images. (Exception: in `hybrid` mode `scripts/assemble_ppt.py` builds native text boxes by design; the generated visuals still must come from the native image tool. See `docs/hybrid-mode.md`.)
- If the current agent has no native image-creation capability, drop image generation entirely; do not substitute any other method.
- After sample approval, record how the approved sample was generated and pass that exact method to every slide subagent.
- Slide dispatch and result state must be recorded with the bundled scripts. Chat messages alone do not make a slide dispatched or complete.
- If a required subagent, the native image tool, or a required-image path is unavailable, stop and report a blocker with the slide id and evidence. Do not create a lower-quality replacement.

## Visible Progress

For non-trivial decks, keep a user-visible checklist with one active step. Canonical completion evidence is in `docs/workflow-gates-and-progress.md`.

Default visible steps:

1. Prepare source, outline, style, and backend decisions.
2. Generate and approve one sample slide.
3. Prepare slide jobs and slide state.
4. Dispatch slide subagents.
5. Record generated slide results.
6. QA, repair, notes, and PPT assembly.

Do not mark a step complete from chat alone; use real files or script-recorded state.

## Default Workflow

Steps 1-2 are triggered by `/create`; steps 3-12 are triggered by `/build` (each gate below still requires explicit user confirmation before continuing). `/status`, `/fix`, `/assemble`, `/notes`, and `/save-style` each re-enter a single step below without rerunning the rest — see `## Command Reference` for exactly which step and preconditions each one maps to.

1. Understand the source content.
   - Identify topic, audience, goal, page count, style/brand constraints, and sections to include or exclude.
   - If no page count is specified, choose a practical count. Typical decks are 8-12 slides.
   - Resolve `{base_dir}` and `{deck_name}` per `### 輸出目錄規則`: `{base_dir}` = `.runtime/ppt-generator/`, `{deck_name}` = `<TOPIC-NAME>-yyyymmdd`. Never ask for an output directory; only ask when the target folder already exists.

2. Plan the deck outline.
   - Before writing or updating `outline.md`, read `docs/workflow-gates-and-progress.md` and `docs/outline-style-and-sample.md`.
   - Draft slide roles and required source images. Ask for confirmation, then stop before style, backend, sample, or downstream artifacts until approved.

3. Confirm a unified visual style.
   - Before offering style options or using files from `references/`, read `docs/outline-style-and-sample.md`.
   - Offer 2-3 concrete style directions, recommend one, wait for confirmation, then keep one visual identity while varying layouts by page role.

4. Confirm the image backend.
   - Before generating any slide image, read `docs/backend-selection.md`.
   - Check whether the agent's native image tool is callable, state what you checked, and wait for confirmation.
   - If no native image tool is available, drop image generation entirely per `docs/backend-selection.md`; do not switch to an external API or local rendering.

5. Generate one sample slide for approval.
   - Before generating or approving the sample slide, read `docs/outline-style-and-sample.md`.
   - Generate exactly one representative sample after outline, style, and backend are confirmed. Do not generate the full deck until approved.
   - After approval, record `sample_generation_method` in `deck_spec.json` so jobs and subagents inherit the same path.

6. Create the project directory.
   - Before initializing folders or assembling files, read `docs/project-assembly-and-reporting.md`.
   - `{base_dir}` / `{deck_name}` should already be resolved from step 1 (per 輸出目錄規則); create `{base_dir}/{deck_name}/` there. Do not re-derive or change `{base_dir}` at this point.

7. Prepare user-supplied assets.
   - Before using paper figures, charts, screenshots, logos, or other required assets, read `docs/user-supplied-assets.md`.
   - Treat required assets as strict inputs and confirm slide-to-asset mapping before generation.

8. Generate all slide images.
   - Before full-deck image generation, read `docs/slide-generation-and-subagents.md`.
   - Create per-slide jobs with `scripts/prepare_slide_prompts.py` or saved `prompts/slide_XX.json` files.
   - Every final image must come from the selected backend and be recorded with bundled state scripts.

9. Dispatch slide subagents.
   - Before dispatching or replacing slide workers, read `docs/slide-generation-and-subagents.md` and `prompts/slide-worker.md`.
   - Use one subagent per remaining slide job whenever possible. If required subagents cannot be spawned, stop and report a blocker unless the user changes the workflow.

10. Quality check and repair.
    - Before QA or assembly, read `docs/project-assembly-and-reporting.md`.
    - Inspect every slide before assembly: text, outline match, truncation, style, unwanted page numbers, overlaps, and required assets.
    - Regenerate severe failures with a tighter prompt. Use the native image tool's edit capability for localized issues when available, and replace the final slide only after validating the edited output.

11. Write speaker notes and assemble the PPT.
    - Before writing `speech.md` or running assembly, read `docs/project-assembly-and-reporting.md`.
    - Make sure `outline.md` reflects the final confirmed deck outline. Use `speech.md` headings that map to `Slide N`.
    - Before assembly, ensure `slide_jobs.json` shows generated slides as `recorded` and approved samples as `accepted`. If any slide is `pending`, `dispatched`, or `blocked`, stop.

12. Report the result.
    - Use the final report checklist in `docs/project-assembly-and-reporting.md`.
    - Include paths, slide count, backend used, recorded-result status, and any limitations or blockers.

13. Save reusable styles.
    - If asked to save the current deck style or a supplied image/PDF/PPT/PPTX style, read `docs/style-library.md`.
    - If the final deck used a custom or adapted style, proactively offer to save it in the final report, per `docs/project-assembly-and-reporting.md`. User custom styles are stored in `{runtime_home}/references/`, outside the skill install.

## Command Reference

Each command below is a named entry point into the `Default Workflow` steps above; it does not replace or duplicate the rules in that section or in `docs/`. Natural language that expresses the same intent (e.g. "繼續生成", "幫我查一下進度") triggers the same command.

### `/create <來源/主題描述> [--mode image|hybrid]`

- **Trigger**: user runs `/create` (or `create <描述>`), or asks to turn some source material into a deck without an existing project directory yet.
- **Maps to**: Default Workflow steps 1-2.
- **Parameters**:
  - No output-directory parameter. The project folder is always determined by `### 輸出目錄規則`: `.runtime/ppt-generator/<TOPIC-NAME>-yyyymmdd/`. Never ask the user for an output location.
  - `<來源/主題描述>` — source content/topic, optionally target page count or style hint.
  - `--mode image|hybrid` — optional render mode, default `image`. `hybrid` = native editable text + generated visuals (see `docs/hybrid-mode.md`). Record it as `render_mode` and confirm it with the outline.
- **Stops at**: outline approval gate (`docs/workflow-gates-and-progress.md`). Do not proceed to style/backend/sample or any downstream artifact until the user approves `outline.md`.

### `/build`

- **Trigger**: user runs `/build`, or approves the outline and says to continue ("開始生成", "繼續").
- **Precondition**: an approved `outline.md` must already exist (from `/create` or a prior conversation). If not, guide the user through `/create` first instead of skipping the gate.
- **Maps to**: Default Workflow steps 3-12, in order. Every gate in those steps (style, backend, sample) still requires explicit confirmation; `/build` does not license skipping them.

### `/status [deck_dir]`

- **Trigger**: user runs `/status`, or asks what phase the deck is in or which slides are still pending.
- **Maps to**: a read-only check against `docs/workflow-gates-and-progress.md` and `slide_jobs.json`/`slide_run_state.json`. Run `scripts/slide_job_status.py {deck_dir}` (default: the deck directory already in context) and report `run_status` plus per-slide status.
- **Constraint**: never creates, edits, or regenerates anything; it only reports state.

### `/fix <slide_id> [說明]`

- **Trigger**: user runs `/fix slide_05 ...` or points out a specific slide's problem (garbled text, layout issue, wrong asset).
- **Precondition**: the target `origin_image/slide_XX.png` already exists (slide status `recorded` or `blocked`). Fixing the approved sample slide (status `accepted`) instead goes through `/build`'s sample step — regenerate and re-approve a new sample rather than patching it here.
- **Maps to**: the localized-edit path in Default Workflow step 10. Use the native image tool's edit capability to produce the fixed candidate, validate it, then:
  1. `record_slide_dispatch.py {deck_dir} --slide {slide_id} --agent-id <id> --reopen` to reopen the slide (`recorded`/`blocked` → `dispatched`).
  2. `record_slide_result.py {deck_dir} --slide {slide_id} --agent-id <id> --backend-used "..." --selected-source {fixed_image} --qa-note "..."` to record the fix and replace the final image.
  Do not hand-edit `slide_jobs.json` directly.

### `/assemble`

- **Trigger**: user runs `/assemble`, or says the images are ready and just wants the `.pptx` (re)built.
- **Precondition**: same as the assembly precondition in step 11 — `slide_jobs.json` must show every expected slide as `recorded` or `accepted`. If any slide is `pending`, `dispatched`, or `blocked`, stop and report that state instead of assembling.
- **Maps to**: only the assembly half of step 11 (`scripts/assemble_ppt.py`). Does not regenerate slide images or rewrite `speech.md`.

### `/notes`

- **Trigger**: user runs `/notes`, or asks to (re)write speaker notes / `speech.md`.
- **Maps to**: only the speaker-notes half of step 11, per `docs/project-assembly-and-reporting.md`. Does not regenerate slide images or run assembly.

### `/save-style [名稱]`

- **Trigger**: user runs `/save-style`, or says "保存這個風格" / "把這個風格存起來".
- **Maps to**: Default Workflow step 13 and `docs/style-library.md`. Extracts a reusable visual system (not the deck's private content) into `{runtime_home}/references/{style_name}.md`.

### `/help`

- See the dedicated `## \`/help\`` section above.

## Subagent Dispatch

Slide subagents are mandatory after sample approval whenever the runtime can spawn them. The main agent prepares jobs and records state; each worker handles exactly one `prompts/slide_XX.json` job and returns only selected image path, backend, and QA note.

Use `docs/slide-generation-and-subagents.md` for dispatch, commands, result recording, blockers, and backend provenance. Use `prompts/slide-worker.md` as the handoff template.

Subagents must not edit `outline.md`, `deck_spec.json`, other slide jobs, `origin_image/`, `speech.md`, or the final `.pptx`. The parent records outputs and assembles.

## Acceptance Criteria

- Output is a valid `.pptx`.
- Each expected final slide image exists under `origin_image/slide_XX.png`.
- Every final slide image was generated by the agent's native image tool and recorded through `record_slide_result.py`, except an approved sample marked accepted by run state.
- `outline.md` reflects the approved deck outline.
- `speech.md` exists when speaker notes are expected, and assembly writes those notes into the PPT.
- `slide_jobs.json` and `slide_run_state.json` reflect the final state.
- Required source images are visibly represented, or a blocker is reported.
- If blocked, the final response identifies phase, slide id, evidence path, and unfinished reason; do not call the deck complete.

## Reference Map

- `docs/workflow-gates-and-progress.md`: approval gates, progress, completion evidence.
- `docs/hybrid-mode.md`: `render_mode: hybrid` (editable text + generated visuals) layouts, spec fields, workflow differences.
- `docs/backend-selection.md`: backend decision rules and confirmation text.
- `docs/outline-style-and-sample.md`: outline, style, sample rules, prompt examples.
- `docs/user-supplied-assets.md`: strict handling for required source assets.
- `docs/slide-generation-and-subagents.md`: jobs, dispatch, result recording, blockers, provenance.
- `docs/project-assembly-and-reporting.md`: project directory, notes, assembly, final report, prompting principles.
- `prompts/slide-worker.md`: slide subagent handoff template.
- `references/*.md`: built-in visual style references. User custom styles live in `{runtime_home}/references/` and take priority over built-in styles with the same name.

## Documentation and Updates

This skill is a locally adapted fork of [ningzimu/codex-ppt-skill](https://github.com/ningzimu/codex-ppt-skill). It has been renamed to `ppt-generator` and modified to rely solely on the host agent's native image generation capability, with no OpenAI/CLI/API image fallback.

# Backend Selection

Read this before confirming the image backend or generating the first sample slide.

This skill uses exactly one image backend: the host agent model's own native image-creation capability (its built-in image generation/editing tool, for example `image_gen` or `image_generate`). It does not call any external image API (OpenAI or otherwise) and does not ship a CLI/API fallback.

## Decision Rules

- Before generating any image, actively check whether the current agent exposes a native image generation/editing tool. Do not infer availability only from the agent name, subscription context, or model name.
- If a native image tool is available, use it for every slide, including the sample and all full-deck slides. Resolution, quality, aspect ratio, or slide-edit requests do not change this decision.
- If no native image generation capability is available in the current agent, this skill cannot produce image-based slides. Stop before generating any slide image, tell the user plainly that the current agent has no image-creation capability, and drop image generation entirely — do not substitute local drawing, Pillow, SVG, HTML/CSS/canvas screenshots, python-pptx/PptxGenJS layouts, or manual overlays, and do not call an external image API to compensate. Offer to continue only with the parts of the workflow that do not require slide images (for example `outline.md` and `speech.md`), or stop and let the user decide how to proceed.
- Before generating the first image, tell the user which tool you checked for, whether it is available, and that you plan to use it for every slide. Wait for confirmation before generating the sample slide.
- Do not ask the user for an API key, base URL, or model name for image generation. This skill has no such configuration.

## Confirmation Text

Native tool available:

```text
我檢查到當前 Agent 具備原生的圖片生成能力（例如 image_gen 或 image_generate），將全程使用該能力生成每一頁幻燈片,不會呼叫任何外部圖片 API。可以開始生成 1 頁樣張嗎？
```

Native tool unavailable:

```text
我檢查後發現當前 Agent 沒有可用的原生圖片生成能力，因此無法生成圖片版幻燈片。這個技能不會切換到外部 API 或本地繪圖作為替代。你希望我只完成大綱/講稿等不需要生成圖片的部分，還是先在這裡停下？
```

Wait for confirmation before generating the sample slide. If the user questions the backend, resolve that before continuing.

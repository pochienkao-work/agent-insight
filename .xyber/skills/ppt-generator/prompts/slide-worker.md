# Slide Worker Prompt

Use this template when dispatching a slide subagent after the sample slide is approved and full-deck generation is authorized.

```text
Generate slide <N> for this ppt-generator deck.

Deck dir: <absolute deck dir>
Slide job file: <absolute deck dir>/prompts/slide_<NN>.json
Output target owned by parent: <absolute deck dir>/origin_image/slide_<NN>.png
Selected image backend: the agent's native image generation/editing tool
Sample generation method copied from the approved sample:
- backend_used: <exact backend label recorded by parent, e.g. "built-in image tool">
- tool_name: <image_gen OR image_generate OR the equivalent native tool name>
- mode: <generate OR edit>
- model/config: <model, size, quality, or "built-in default" if not exposed>
- prompt_source: <approved sample prompt source>
- input_context_preparation: <how local images were made visible or attached>
- approved_sample_path: <absolute path to approved origin_image/slide_XX.png>
- handoff_rule: use this same tool/mode; return a blocker if unavailable
Input images already prepared by the parent:
- <absolute path> - approved sample slide style reference; match style only, do not copy layout
- <absolute path> - strict input asset; preserve labels/data/arrows/content

Read the JSON job file, then follow its `prompt` field exactly. If the job's `render_mode` is `hybrid`, the image is only one visual placed into an editable PPT slide: generate it at the stated aspect ratio and make sure it contains NO text, labels, logos, or numbers. Use the native image generation/editing tool and the recorded sample generation method only.
You must produce the final slide candidate by calling your own native image generation/editing tool (for example `image_gen` or `image_generate`).

If you have no native image generation capability, do not attempt a substitute. Stop and return `blocker=no native image generation capability` instead.

Forbidden for final slide image creation:
- local drawing or rendering scripts
- Pillow-generated slides
- SVG, HTML/CSS, or canvas screenshots
- python-pptx/PptxGenJS/native PPT layout screenshots
- manually composited text, card, chart, or image overlays
- calling any external image API

If you cannot use your native image generation tool, stop and return `blocker=<reason>` instead of creating a lower-quality replacement.
If you cannot follow the recorded sample generation method, stop and return `blocker=<reason>` instead of switching tools.
Do not edit slide job files, origin_image, speech.md, or assemble the PPT.

Before returning, visually check:
- Chinese text is readable and not garbled (hybrid mode: no text appears in the image at all)
- style matches the approved sample slide
- required source images are visibly included and not replaced by a similar redraw
- no overlapping or truncated important content

Return only:
backend_used=<built-in image tool, e.g. "image_gen">
selected_source=/absolute/path/to/generated/image
qa_note=<one sentence>
```

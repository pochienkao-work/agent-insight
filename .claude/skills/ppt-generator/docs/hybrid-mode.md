# Hybrid Mode (`render_mode: hybrid`)

Read this when the deck's `render_mode` is `hybrid`. The default mode is `image` (every slide is one full generated image); nothing in this file applies to `image` mode.

## What it is

| | `image` (default) | `hybrid` |
|---|---|---|
| Slide content | one full-slide generated image | native editable PPT text boxes + generated visual (illustration/background) |
| Text editable in PPT | no | yes (title, bullets, speaker notes) |
| What the image tool generates | whole slide incl. text | one **text-free** visual per slide |
| Who lays out the slide | image tool | `scripts/assemble_ppt.py` using `scripts/hybrid_layouts.py` |
| Chinese text quality risk | depends on image model | none (real fonts) |

Choose it with `/create <來源/主題描述> --mode hybrid` (or natural language such as 「要可編輯文字的 PPT」). Default is `image`. State the chosen mode in the outline so the user can change it before approval; do not switch modes after the sample is approved without regenerating the sample.

## Hard rules that stay the same

- Every generated visual (`origin_image/slide_XX.png`) must come from the host agent's native image tool; no Pillow/SVG/HTML/local drawing, no external image API. If no native image tool exists, hybrid mode can still build text-only slides but must report that no visuals could be generated; never substitute another method.
- Subagent dispatch, `record_slide_dispatch.py` / `record_slide_result.py`, sample provenance, and QA gates are unchanged.
- The "python-pptx layouts are failure modes" rule applies to **image** mode only. In hybrid mode `assemble_ppt.py` text boxes are the intended mechanism; just never use them to fake a generated visual.

## deck_spec.json additions

```json
{
  "render_mode": "hybrid",
  "style": {
    "name": "清爽專業風",
    "hybrid_theme": {
      "bg_color": "FFFFFF", "title_color": "1F2937", "text_color": "374151",
      "accent_color": "2563EB", "cover_title_color": "FFFFFF", "cover_text_color": "F3F4F6",
      "font_title": "Microsoft JhengHei", "font_body": "Microsoft JhengHei"
    }
  },
  "slides": [
    {
      "number": 2,
      "title": "核心概念",
      "hybrid_layout": "text_left_image_right",
      "key_points": ["重點一", "重點二"],
      "visual": "flat illustration of a monitoring dashboard with gentle blue palette"
    }
  ]
}
```

Fill `hybrid_theme` from the approved style's palette (omitted keys use defaults). `visual` describes the picture only; the image prompt forbids any text inside it.

## Layouts (`scripts/hybrid_layouts.py`)

| `hybrid_layout` | Picture | Use for |
|---|---|---|
| `cover` | full-bleed background; title/subtitle overlaid in `cover_*` colors | cover, section divider, closing |
| `text_left_image_right` (default) | right, ~1:1 | explanation with one illustration |
| `image_left_text_right` | left, ~1:1 | alternate rhythm |
| `image_top_text_bottom` | wide banner on top | process / overview |
| `text_only` | none (no image job is created) | dense text, lists, quotes |

Vary layouts by page role; do not use one layout for every slide. If a slide needs a chart/figure supplied by the user, use `required_images` as in `docs/user-supplied-assets.md`; it will be placed as the visual for that slide's picture box.

## Workflow differences

1. **Outline**: list `hybrid_layout` and the visual (or "none") per slide.
2. **Style**: confirm style as usual, plus the `hybrid_theme` colors/fonts.
3. **Sample**: generate one representative **visual** with the native image tool, save it as `origin_image/slide_XX.png`, show it, then run `assemble_ppt.py {base_dir} {deck_name}.pptx --mode hybrid --only XX` to produce `preview_slide_XX.pptx` for the user to open. The approved visual is `accepted`.
4. **Jobs**: `prepare_slide_prompts.py` reads `render_mode`, skips `text_only` slides, and writes hybrid prompts (aspect ratio from the layout, "no text in image"). `slide_jobs.json` records `render_mode`.
5. **QA**: for each visual check no text/watermark leaked into the image, aspect/composition fits the box, style matches the sample. Then open the assembled PPT's layout: text fits its box (long bullets → split the slide or shorten), contrast on `cover` slides is readable.
6. **Assembly**: `assemble_ppt.py` in hybrid mode; speaker notes from `speech.md` are written as usual.

## Limits

- Layouts are fixed templates (no free-form positioning); long bullets can overflow the text box, so keep ~3-5 short points per slide.
- Preview requires opening the `.pptx` in PowerPoint/LibreOffice; the script does not render screenshots.

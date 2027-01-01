"""產生 AgentMonitor 圖示（可重現）。

概念：觀測之眼包覆 Agent 核心；眼形代表持續監控，六角核心與三個連線節點代表受管理的 AI Agent。
深藍底、白色輪廓與青色核心在亮暗背景皆清楚，且縮小至系統匣尺寸後仍可辨識。
同一份幾何同時輸出 SVG 原稿與各尺寸點陣圖，兩者外觀一致。

輸出：
  build/icon.svg        原稿
  build/icon.ico        Windows 安裝檔／執行檔圖示（16、24、32、48、64、128、256）
  resources/icon.png    視窗圖示（512x512）
  resources/tray.png    系統匣圖示（32x32，供縮成 16x16 使用）

執行（需 Pillow、numpy）：python scripts/make-icon.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent

# ---- 設計（座標系 256x256）----
SIZE = 256
RADIUS = 56
BG_FROM = (0x1D, 0x4E, 0xD8)  # 左上
BG_TO = (0x0F, 0x17, 0x3A)  # 右下
EYE_PATH = 'M 34 128 C 57 84, 88 62, 128 62 C 168 62, 199 84, 222 128 C 199 172, 168 194, 128 194 C 88 194, 57 172, 34 128 Z'
EYE_STROKE = 16
CORE_CENTER = (128, 128)
CORE_POINTS = [(128, 92), (159, 110), (159, 146), (128, 164), (97, 146), (97, 110)]
CORE_COLOR = (0x67, 0xE8, 0xF9)
INNER_R = 12
INNER_COLOR = (0x0F, 0x17, 0x3A)
AGENT_NODES = [(82, 91), (183, 91), (183, 165)]
NODE_R = 8
LINK_COLOR = (0xBF, 0xDB, 0xFE)
LINK_WIDTH = 8

SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}" width="{SIZE}" height="{SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#{BG_FROM[0]:02x}{BG_FROM[1]:02x}{BG_FROM[2]:02x}"/>
      <stop offset="1" stop-color="#{BG_TO[0]:02x}{BG_TO[1]:02x}{BG_TO[2]:02x}"/>
    </linearGradient>
  </defs>
  <rect width="{SIZE}" height="{SIZE}" rx="{RADIUS}" fill="url(#bg)"/>
  <path d="{EYE_PATH}" fill="none" stroke="#ffffff" stroke-width="{EYE_STROKE}" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 97 110 L 82 91 M 159 110 L 183 91 M 159 146 L 183 165" fill="none" stroke="#{LINK_COLOR[0]:02x}{LINK_COLOR[1]:02x}{LINK_COLOR[2]:02x}" stroke-width="{LINK_WIDTH}" stroke-linecap="round"/>
  <polygon points="{' '.join(f'{x},{y}' for x, y in CORE_POINTS)}" fill="#{CORE_COLOR[0]:02x}{CORE_COLOR[1]:02x}{CORE_COLOR[2]:02x}"/>
  <circle cx="{CORE_CENTER[0]}" cy="{CORE_CENTER[1]}" r="{INNER_R}" fill="#{INNER_COLOR[0]:02x}{INNER_COLOR[1]:02x}{INNER_COLOR[2]:02x}"/>
  {''.join(f'<circle cx="{x}" cy="{y}" r="{NODE_R}" fill="#ffffff"/>' for x, y in AGENT_NODES)}
</svg>
"""


def render(px: int) -> Image.Image:
    """以 4 倍超取樣繪製 px x px 的圖，再縮小（抗鋸齒）。"""
    ss = 4
    n = px * ss
    k = n / SIZE
    t = np.linspace(0.0, 1.0, n)
    # 對角漸層（左上 → 右下），與 SVG 的 objectBoundingBox 漸層一致
    d = (t[None, :] + t[:, None]) / 2.0
    rgb = np.stack([BG_FROM[i] + (BG_TO[i] - BG_FROM[i]) * d for i in range(3)], axis=-1)
    bg = Image.fromarray(rgb.astype(np.uint8), 'RGB').convert('RGBA')

    mask = Image.new('L', (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, n - 1, n - 1), radius=RADIUS * k, fill=255)
    img = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    img.paste(bg, (0, 0), mask)

    draw = ImageDraw.Draw(img)
    # 以 SVG 相同控制點逼近四段貝茲曲線，讓點陣圖與原稿的眼形一致。
    def cubic(start: tuple[int, int], control_1: tuple[int, int], control_2: tuple[int, int], end: tuple[int, int]) -> list[tuple[float, float]]:
        return [
            (
                (1 - t) ** 3 * start[0] + 3 * (1 - t) ** 2 * t * control_1[0] + 3 * (1 - t) * t ** 2 * control_2[0] + t ** 3 * end[0],
                (1 - t) ** 3 * start[1] + 3 * (1 - t) ** 2 * t * control_1[1] + 3 * (1 - t) * t ** 2 * control_2[1] + t ** 3 * end[1],
            )
            for t in np.linspace(0, 1, 33)
        ]

    eye_points = (
        cubic((34, 128), (57, 84), (88, 62), (128, 62))
        + cubic((128, 62), (168, 62), (199, 84), (222, 128))
        + cubic((222, 128), (199, 172), (168, 194), (128, 194))
        + cubic((128, 194), (88, 194), (57, 172), (34, 128))
    )
    eye = [(x * k, y * k) for x, y in eye_points]
    w = EYE_STROKE * k
    draw.line(eye, fill=(255, 255, 255), width=round(w), joint='curve')
    for x, y in (eye[0], eye[-1]):
        draw.ellipse((x - w / 2, y - w / 2, x + w / 2, y + w / 2), fill=(255, 255, 255))

    core = [(x * k, y * k) for x, y in CORE_POINTS]
    links = [(core[5], (82 * k, 91 * k)), (core[1], (183 * k, 91 * k)), (core[2], (183 * k, 165 * k))]
    link_w = LINK_WIDTH * k
    for start, end in links:
        draw.line((start, end), fill=LINK_COLOR, width=round(link_w))
        for x, y in (start, end):
            draw.ellipse((x - link_w / 2, y - link_w / 2, x + link_w / 2, y + link_w / 2), fill=LINK_COLOR)
    draw.polygon(core, fill=CORE_COLOR)
    cx, cy = CORE_CENTER[0] * k, CORE_CENTER[1] * k
    r = INNER_R * k
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=INNER_COLOR)
    for x, y in AGENT_NODES:
        x, y, r = x * k, y * k, NODE_R * k
        draw.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255))
    return img.resize((px, px), Image.LANCZOS)


def main() -> None:
    (ROOT / 'build').mkdir(exist_ok=True)
    (ROOT / 'build' / 'icon.svg').write_text(SVG, encoding='utf-8')
    render(512).save(ROOT / 'resources' / 'icon.png')
    render(32).save(ROOT / 'resources' / 'tray.png')
    sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [render(s) for s in sizes]
    frames[-1].save(ROOT / 'build' / 'icon.ico', format='ICO', sizes=[(s, s) for s in sizes], append_images=frames[:-1])
    print('done')


if __name__ == '__main__':
    main()

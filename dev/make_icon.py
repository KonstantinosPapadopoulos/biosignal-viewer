"""Draws the extension icon: three signal traces and one event marker.

Run:  uv run --with pillow dev/make_icon.py
Writes media/icon.png (256 x 256, the size the marketplaces ask for).
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 256
SCALE = 4  # draw large, then shrink, so edges come out smooth
S = SIZE * SCALE

BACKGROUND = (15, 23, 42)
TRACE_BRIGHT = (94, 234, 212)
TRACE_DIM = (45, 128, 122)
MARKER = (251, 146, 60)

LEFT, RIGHT = 0.15 * S, 0.85 * S


def trace(y_centre, amplitude, wave):
    """Points for one trace; `wave` maps 0..1 across the icon to -1..1."""
    steps = 400
    return [
        (LEFT + (RIGHT - LEFT) * i / steps, y_centre - amplitude * wave(i / steps))
        for i in range(steps + 1)
    ]


def burst(t):
    """A rhythm that swells and fades, like an alpha burst."""
    envelope = math.exp(-((t - 0.62) / 0.17) ** 2)
    return (0.12 + 0.88 * envelope) * math.sin(2 * math.pi * 7.5 * t)


def slow(t):
    return 0.7 * math.sin(2 * math.pi * 2.2 * t + 0.6) + 0.3 * math.sin(2 * math.pi * 5.3 * t)


def irregular(t):
    return 0.6 * math.sin(2 * math.pi * 3.1 * t + 2.0) + 0.4 * math.sin(2 * math.pi * 6.7 * t + 0.4)


def draw_line(draw, points, colour, width):
    draw.line(points, fill=colour, width=width, joint="curve")
    r = width / 2
    for x, y in (points[0], points[-1]):  # round the two ends
        draw.ellipse((x - r, y - r, x + r, y + r), fill=colour)


image = Image.new("RGBA", (S, S), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(0.22 * S), fill=BACKGROUND)

# Event marker: a vertical line with a small flag, as in the viewer.
marker_x = 0.34 * S
marker_w = int(0.022 * S)
draw.rounded_rectangle(
    (marker_x - marker_w / 2, 0.16 * S, marker_x + marker_w / 2, 0.84 * S),
    radius=marker_w // 2,
    fill=MARKER,
)
draw.polygon(
    [(marker_x, 0.16 * S), (marker_x + 0.10 * S, 0.205 * S), (marker_x, 0.25 * S)],
    fill=MARKER,
)

draw_line(draw, trace(0.33 * S, 0.045 * S, slow), TRACE_DIM, int(0.026 * S))
draw_line(draw, trace(0.71 * S, 0.045 * S, irregular), TRACE_DIM, int(0.026 * S))
draw_line(draw, trace(0.52 * S, 0.105 * S, burst), TRACE_BRIGHT, int(0.036 * S))

out = Path(__file__).resolve().parent.parent / "media" / "icon.png"
image.resize((SIZE, SIZE), Image.LANCZOS).save(out)
print(f"Wrote {out}")

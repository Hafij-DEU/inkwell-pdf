"""Draw the Inkwell PDF icon at the sizes Chrome wants (pycairo, no other deps)."""
import math, os, sys
import cairo

out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "icons")

def draw(n):
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, n, n)
    c = cairo.Context(s)
    c.scale(n / 128, n / 128)
    # rounded square, blue gradient
    r = 28
    c.new_sub_path()
    for cx, cy, a in ((128 - r, r, -90), (128 - r, 128 - r, 0), (r, 128 - r, 90), (r, r, 180)):
        c.arc(cx, cy, r, math.radians(a), math.radians(a + 90))
    c.close_path()
    g = cairo.LinearGradient(0, 0, 128, 128)
    g.add_color_stop_rgb(0, 0.27, 0.45, 0.93)
    g.add_color_stop_rgb(1, 0.16, 0.29, 0.72)
    c.set_source(g)
    c.fill()
    # page
    c.set_source_rgb(1, 1, 1)
    c.move_to(30, 22); c.line_to(76, 22); c.line_to(96, 42); c.line_to(96, 106); c.line_to(30, 106); c.close_path()
    c.fill()
    c.set_source_rgb(0.82, 0.86, 0.96)
    c.move_to(76, 22); c.line_to(76, 42); c.line_to(96, 42); c.close_path(); c.fill()
    # ink squiggle
    c.set_source_rgb(0.16, 0.29, 0.72)
    c.set_line_width(6); c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.move_to(40, 84); c.curve_to(48, 64, 54, 96, 62, 78); c.curve_to(68, 66, 72, 88, 80, 80)
    c.stroke()
    # sparkle
    c.set_source_rgb(1.0, 0.78, 0.18)
    cx, cy, R, rr = 98, 30, 20, 6
    c.move_to(cx, cy - R)
    for k in range(4):
        a1 = math.radians(-90 + 90 * k + 45); a2 = math.radians(-90 + 90 * (k + 1))
        c.line_to(cx + rr * math.cos(a1), cy + rr * math.sin(a1))
        c.line_to(cx + R * math.cos(a2), cy + R * math.sin(a2))
    c.close_path(); c.fill()
    s.write_to_png(os.path.join(out, f"icon{n}.png"))

for n in (16, 32, 48, 128):
    draw(n)

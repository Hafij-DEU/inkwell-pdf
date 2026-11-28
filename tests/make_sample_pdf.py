"""Make a 5-page text PDF for tests: python3 tests/make_sample_pdf.py out.pdf"""
import sys
import cairo

PAGES = [
    ("Plant Biology Notes", "A short guide used to test Inkwell PDF. It covers how plants make food."),
    ("Photosynthesis", "Photosynthesis converts light energy into chemical energy. Plants take in water and carbon dioxide and use light to make glucose."),
    ("Chlorophyll", "Chlorophyll absorbs mostly blue and red light and reflects green light. The light reactions happen in the thylakoid membranes."),
    ("Calvin Cycle", "The Calvin cycle runs in the stroma. It fixes carbon dioxide into sugar. Oxygen is released as a by-product of splitting water."),
    ("Summary", "Light, water and carbon dioxide go in; glucose and oxygen come out. Side effects of low light include slow growth."),
]
s = cairo.PDFSurface(sys.argv[1], 595, 842)
c = cairo.Context(s)
for title, body in PAGES:
    c.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    c.set_font_size(24); c.move_to(60, 90); c.show_text(title)
    c.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
    c.set_font_size(13)
    y, line = 140, ""
    for w in body.split():
        if len(line) + len(w) > 70:
            c.move_to(60, y); c.show_text(line); y += 20; line = ""
        line += w + " "
    c.move_to(60, y); c.show_text(line)
    c.show_page()
s.finish()

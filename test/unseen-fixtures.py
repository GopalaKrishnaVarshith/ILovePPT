"""Generate original slide layout fixtures and ground-truth object regions."""

import argparse
import json
import os
from io import BytesIO
from pathlib import Path

import fitz
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent.parent / "test-output" / "unseen-layouts"
ROOT.mkdir(parents=True, exist_ok=True)
SCALE = 2
MANIFEST = []


def channels(color):
    return tuple(int(color[index:index + 2], 16) for index in (0, 2, 4))


def pdf_color(color):
    return tuple(value / 255 for value in channels(color))


def label_font(size, bold):
    system = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    name = "arialbd.ttf" if bold else "arial.ttf"
    fallback = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    return ImageFont.truetype(str(system / name) if (system / name).exists() else fallback, size * SCALE)


class Slide:
    def __init__(self, identifier, dimensions, background, extension="png"):
        self.identifier = identifier
        self.width, self.height = dimensions
        self.extension = extension
        self.image = Image.new("RGB", (self.width * SCALE, self.height * SCALE), "#" + background)
        self.draw = ImageDraw.Draw(self.image)
        self.objects = []
        self.text = []
        self.text_geometry = []
        self.probes = []

    def expect(self, name, bounds, color=None, kind="shape"):
        self.objects.append(expectation(name, bounds, color, kind))

    def rectangle(self, bounds, color, radius=0, stroke=None, name=None):
        self.draw.rounded_rectangle(tuple(value * SCALE for value in bounds), radius * SCALE,
                                    fill="#" + color, outline="#" + stroke if stroke else None,
                                    width=2 * SCALE)
        if name:
            self.expect(name, bounds, color)

    def ellipse(self, bounds, color, name=None):
        self.draw.ellipse(tuple(value * SCALE for value in bounds), fill="#" + color)
        if name:
            self.expect(name, bounds, color)

    def polygon(self, vertices, color, name=None):
        self.draw.polygon([(x * SCALE, y * SCALE) for x, y in vertices], fill="#" + color)
        if name:
            xs, ys = zip(*vertices)
            self.expect(name, (min(xs), min(ys), max(xs), max(ys)), color)

    def line(self, vertices, color, width=2):
        self.draw.line([(x * SCALE, y * SCALE) for x, y in vertices], fill="#" + color, width=width * SCALE)

    def label(self, origin, words, font_size, color, bold=False, audit=False):
        self.draw.text(tuple(value * SCALE for value in origin), words, font=label_font(font_size, bold),
                       fill="#" + color, anchor="lt")
        if audit:
            self.text.append(words)

    def text_target(self, origin, words, size, color, bold=False, italic=False, family="Arial", separate=True):
        names = {"Arial": "arial", "Georgia": "georgia", "Courier New": "cour"}
        suffix = ("bi" if bold and italic else "bd" if bold else "i" if italic else "") if family != "Georgia" else ("z" if bold and italic else "b" if bold else "i" if italic else "")
        windows_font = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / (names[family] + suffix + ".ttf")
        font = ImageFont.truetype(str(windows_font), size * SCALE) if windows_font.exists() else label_font(size, bold)
        position = tuple(value * SCALE for value in origin)
        self.draw.text(position, words, font=font, fill="#" + color, anchor="lt")
        box = self.draw.textbbox(position, words, font=font, anchor="lt")
        self.text.append(words)
        self.text_geometry.append({"text": words, "bounds": [value / SCALE for value in box], "fill": color,
                                   "bold": bold, "italic": italic, "font": family, "separate": separate})
        return box[2] / SCALE

    def gradient(self, first, last, direction="vertical"):
        size = (self.height if direction == "vertical" else self.width) * SCALE
        start, end = channels(first), channels(last)
        for index in range(size):
            fraction = index / (size - 1)
            color = tuple(round(a + (b - a) * fraction) for a, b in zip(start, end))
            vertices = (0, index, self.width * SCALE, index) if direction == "vertical" else (index, 0, index, self.height * SCALE)
            self.draw.line(vertices, fill=color)

    def finish(self):
        image = self.image.resize((self.width, self.height), Image.Resampling.LANCZOS)
        filename = f"{self.identifier}.{self.extension}"
        if self.extension == "jpg":
            image.save(ROOT / filename, quality=83, subsampling=2)
        else:
            image.save(ROOT / filename)
        MANIFEST.append({"id": self.identifier, "file": filename, "pages": [{
            "reference": filename, "size": [self.width, self.height], "objects": self.objects,
            "text": self.text, "probes": self.probes,
            **({"textGeometry": self.text_geometry} if self.text_geometry else {}),
        }]})
        return image


def expectation(name, bounds, color=None, kind="shape"):
    return {"name": name, "bounds": bounds, "fill": color, "kind": kind}


def portrait():
    slide = Slide("portrait-nested", (768, 1024), "F7F4EA")
    slide.label((52, 48), "Habitat Survey", 49, "213934", True, True)
    slide.label((54, 119), "Field coverage by area", 21, "5E665F", audit=True)
    slide.rectangle((49, 201, 715, 923), "ECECE0", radius=45, stroke="9EA794", name="outer panel")
    slide.rectangle((84, 239, 680, 533), "FFFFFF", radius=28, name="upper card")
    slide.rectangle((84, 562, 680, 874), "FFFDF4", radius=28, name="lower card")
    slide.label((116, 283), "Northern marsh", 29, "26443E", True, True)
    slide.label((116, 611), "River corridor", 29, "26443E", True, True)
    slide.rectangle((115, 398, 643, 446), "D7E8D9", radius=24, name="upper bar track")
    slide.rectangle((115, 398, 469, 446), "448669", radius=24, name="upper bar fill")
    slide.rectangle((115, 730, 643, 778), "E8E4D2", radius=24, name="lower bar track")
    slide.rectangle((115, 730, 338, 778), "C0914D", radius=24, name="lower bar fill")
    slide.ellipse((583, 278, 623, 318), "42886B", "badge circle")
    slide.line([(592, 299), (600, 308), (616, 288)], "FFFFFF", 4)
    slide.probes = [
        {"target": "lower card", "sample": [102, 638], "underColor": "ECECE0", "shift": [0.83, 0]},
        {"target": "lower bar fill", "sample": [243, 758], "underColor": "E8E4D2", "shift": [0, -0.095]},
        {"target": "badge circle", "sample": [601, 287], "underColor": "FFFFFF", "shift": [0, 0.11]},
    ]
    slide.finish()


def flow():
    slide = Slide("wide-flow", (1200, 600), "FFFFFF")
    slide.gradient("FFF6E7", "EEF5ED")
    slide.label((59, 55), "Design review milestones", 43, "30344E", True, True)
    slide.rectangle((60, 209, 290, 369), "F9E1B6", radius=35, stroke="D8AA69", name="draft card")
    slide.rectangle((484, 192, 719, 383), "DCE8F4", radius=39, stroke="8DACCC", name="review card")
    slide.rectangle((899, 209, 1138, 369), "E4EFDB", radius=35, stroke="A4BA92", name="publish card")
    slide.polygon([(307, 282), (427, 282), (427, 267), (454, 289), (427, 311), (427, 296), (307, 296)],
                  "6D7192", "first arrow")
    slide.polygon([(736, 282), (858, 282), (858, 267), (885, 289), (858, 311), (858, 296), (736, 296)],
                  "6D7192", "second arrow")
    slide.label((112, 279), "Draft", 29, "383A4E", True, True)
    slide.label((548, 279), "Review", 29, "383A4E", True, True)
    slide.label((962, 279), "Publish", 29, "383A4E", True, True)
    slide.line([(606, 402), (606, 478), (258, 478)], "579087", 4)
    slide.polygon([(255, 478), (272, 465), (272, 491)], "579087")
    slide.rectangle((309, 446, 503, 514), "F1F6EE", radius=15, stroke="9DB5AB", name="overlapping feedback label")
    slide.label((331, 469), "Send feedback", 21, "355750", audit=True)
    slide.probes = [{"target": "review card", "sample": [530, 221], "underColor": "F9F6E9", "shift": [0, 0.31], "tolerance": 15}]
    slide.finish()


def brand_jpeg():
    slide = Slide("angled-brand", (1280, 720), "EEE5FC", "jpg")
    slide.gradient("E8D8FB", "FCF0E8", "horizontal")
    slide.label((70, 54), "RIDGELINE", 53, "271D43", True, True)
    slide.label((72, 134), "A weekend in the valley", 28, "514075", audit=True)
    slide.polygon([(635, 51), (1080, 51), (1175, 210), (711, 210)], "6846A6", "upper slanted ribbon")
    slide.polygon([(734, 565), (1168, 565), (1206, 654), (769, 654)], "987CCC", "lower slanted ribbon")
    slide.ellipse((74, 512, 215, 653), "FBF1FD", "brand disk")
    slide.polygon([(100, 608), (132, 548), (149, 580), (169, 551), (192, 608)], "6846A6", "brand mark")
    # Generated busy scenic illustration inside an irregular silhouette.
    bounds = (315, 215, 939, 548)
    vertices = [(0, 291), (113, 32), (191, 0), (570, 0), (624, 44), (559, 333), (33, 333)]
    width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
    scene = Slide("scene", (width, height), "A4BBC7")
    scene.gradient("545273", "F8D599")
    scene.ellipse((368, 29, 476, 137), "F8DEAA")
    scene.polygon([(0, 291), (119, 125), (201, 204), (287, 93), (401, 188), (510, 111), (624, 212), (624, 333), (0, 333)], "716C8B")
    scene.polygon([(0, 298), (88, 222), (154, 259), (251, 178), (308, 236), (432, 215), (546, 136), (624, 215), (624, 333), (0, 333)], "4B6265")
    scene.polygon([(0, 315), (149, 311), (241, 253), (361, 269), (445, 231), (529, 266), (624, 240), (624, 333), (0, 333)], "294D4D")
    for index in range(72):
        x = (index * 347 + 19) % 614
        y = 279 + (index * 79 + 5) % 49
        scene.polygon([(x, y), (x + 4, y - 11), (x + 9, y)], "426D64")
    alpha = Image.new("L", scene.image.size)
    ImageDraw.Draw(alpha).polygon([(x * SCALE, y * SCALE) for x, y in vertices], fill=255)
    slide.image.paste(scene.image, (bounds[0] * SCALE, bounds[1] * SCALE), alpha)
    slide.expect("irregular scenic image", bounds, kind="picture")
    slide.probes = [{"target": "irregular scenic image", "sample": [566, 369], "underColor": "F1E3F4",
                     "shift": [0.32, 0], "tolerance": 15}]
    slide.finish()


def dashboard():
    slide = Slide("square-muted", (840, 840), "FCFCF9")
    slide.label((55, 49), "Equipment inventory", 46, "202830", True, True)
    slide.rectangle((54, 132, 789, 197), "EDF0F4", radius=21, stroke="D1D8DD", name="muted callout")
    slide.label((79, 153), "Quarterly readiness snapshot", 23, "354551", audit=True)
    for index, color in enumerate(("DBE4EA", "F2F2F0", "E7EBE9", "F2F2F0")):
        y = 250 + 106 * index
        slide.rectangle((61, y, 357, y + 101), color, name=f"left cell {index + 1}")
        slide.rectangle((362, y, 541, y + 101), color, name=f"middle cell {index + 1}")
        slide.rectangle((546, y, 782, y + 101), color, name=f"right cell {index + 1}")
        slide.label((77, y + 37), ("Category", "Bench meters", "Field scanners", "Workstation kits")[index], 24, "283A44", index == 0, True)
        slide.label((386, y + 37), ("Count", "36", "19", "52")[index], 24, "283A44", index == 0)
        slide.label((570, y + 37), ("Readiness", "Ready", "Under review", "Ready")[index], 24, "283A44", index == 0)
    slide.rectangle((52, 737, 337, 782), "DFE4EA", radius=13, name="footer band")
    slide.label((72, 748), "Updated quarterly", 23, "384856", audit=True)
    slide.finish()


def overlap():
    slide = Slide("layered-diagram", (1140, 640), "192A39")
    slide.label((57, 46), "Signal architecture", 48, "F4F8F9", True, True)
    slide.polygon([(43, 244), (498, 166), (526, 326), (73, 411)], "496E92", "tilted base card")
    slide.rectangle((289, 210, 797, 453), "CFECDF", radius=45, name="front card")
    slide.label((343, 253), "Response network", 32, "1E383E", True, True)
    slide.ellipse((732, 371, 926, 565), "DBA74F", "overlapping ring")
    slide.ellipse((761, 400, 897, 536), "192A39")
    slide.rectangle((803, 173, 1091, 345), "253D4F", radius=18, stroke="517789", name="contrast outline card")
    slide.label((842, 211), "Monitoring", 25, "E5F5F2", True, True)
    slide.line([(847, 303), (883, 280), (910, 297), (940, 256), (968, 290), (1002, 269), (1042, 285)], "99DDCC", 5)
    slide.expect("trend line", (845, 253, 1045, 306), "99DDCC")
    slide.finish()


def render_pdf(identifier, pdf, pages):
    filename = f"{identifier}.pdf"
    pdf.save(ROOT / filename, garbage=4, deflate=True)
    for index, page in enumerate(pdf):
        reference = f"{identifier}-page-{index + 1}.png"
        page.get_pixmap(matrix=fitz.Matrix(1.0, 1.0), alpha=False).save(ROOT / reference)
        pages[index]["reference"] = reference
        pages[index]["size"] = [page.rect.width, page.rect.height]
    MANIFEST.append({"id": identifier, "file": filename, "pages": pages})
    pdf.close()


def native_pdf():
    pdf = fitz.open()
    page = pdf.new_page(width=840, height=560)
    page.draw_rect(page.rect, color=None, fill=pdf_color("F6F5EF"))
    page.insert_text((43, 69), "Station map", fontsize=42, color=pdf_color("213F4B"))
    page.draw_rect((44, 120, 360, 392), color=pdf_color("8BA6AB"), fill=pdf_color("DCEBE7"), width=2)
    page.draw_oval((116, 156, 284, 324), color=None, fill=pdf_color("75A7AB"))
    brand = Slide("pdf-symbol", (165, 98), "6B4C37")
    brand.gradient("76573E", "BB9572")
    brand.polygon([(0, 98), (0, 84), (55, 36), (80, 55), (119, 16), (165, 55), (165, 98)], "4F6D67")
    page.insert_image((488, 155, 760, 316), stream=png_bytes(brand.image))
    page.insert_text((486, 375), "Outpost photo", fontsize=26, color=pdf_color("213F4B"))
    page.draw_line((298, 253), (454, 253), color=pdf_color("B56C57"), width=4)
    page.draw_polyline([(446, 243), (457, 253), (446, 263)], color=pdf_color("B56C57"), width=4)
    second = pdf.new_page(width=620, height=440)
    second.draw_rect(second.rect, color=None, fill=pdf_color("F6F3FB"))
    second.insert_text((59, 68), "Rotated diagram", fontsize=33, color=pdf_color("35255B"))
    second.draw_rect((74, 113, 217, 162), fill=pdf_color("A786D2"), color=None)
    second.draw_oval((284, 136, 392, 244), fill=pdf_color("C28557"), color=None)
    second.insert_text((523, 321), "Dock access", fontsize=27, rotate=90, color=pdf_color("35255B"))
    second.set_rotation(90)
    render_pdf("vector-mixed", pdf, [
        {"objects": [expectation("map panel", (44, 120, 360, 392), "DCEBE7"),
                     expectation("map circle", (116, 156, 284, 324), "75A7AB"),
                     expectation("embedded image", (488, 155, 760, 316), kind="picture")],
         "text": ["Station map", "Outpost photo"]},
        {"objects": [expectation("rotated band", (278, 74, 327, 217), "A786D2"),
                     expectation("rotated circle", (196, 284, 304, 392), "C28557")],
         "text": ["Rotated diagram", "Dock access"]},
    ])


def png_bytes(image):
    output = BytesIO()
    image.save(output, "PNG")
    return output.getvalue()


def scanned_pdf():
    source = Slide("scan-source", (720, 930), "EEEEDF")
    source.gradient("ECEDE0", "F6F3E9")
    source.label((51, 62), "Orchard inspection", 48, "304738", True, True)
    source.rectangle((49, 176, 671, 805), "F5F6E9", radius=13, stroke="A1B2A0", name="outer form")
    for index, text in enumerate(("Walkways cleared", "Sprinklers tested", "Storage checked")):
        y = 239 + 159 * index
        source.rectangle((91, y, 618, y + 98), "E2E9D9", radius=12, name=f"form field {index + 1}")
        source.rectangle((111, y + 26, 150, y + 65), "F9FAF7", radius=3, stroke="8D9E87", name=f"checkbox {index + 1}")
        source.label((178, y + 32), text, 29, "304738", audit=True)
    pdf = fitz.open()
    page = pdf.new_page(width=720, height=930)
    page.insert_image(page.rect, stream=png_bytes(source.image.resize((720, 930), Image.Resampling.LANCZOS)))
    render_pdf("scanned-form", pdf, [{"objects": source.objects, "text": source.text}])


def radial_poster():
    slide = Slide("radial-poster", (1120, 810), "F2F0ED")
    slide.label((73, 66), "Materials profile", 48, "352C42", True, True)
    slide.label((75, 132), "Components by sector", 26, "504651", audit=True)
    # Contiguous arc segments share the same center and must remain discrete.
    bounds = (62, 224, 604, 767)
    outer = tuple(value * SCALE for value in bounds)
    slide.draw.pieslice(outer, 0, 96, fill="#8568A8")
    slide.draw.pieslice(outer, 96, 238, fill="#6C9389")
    slide.draw.pieslice(outer, 238, 360, fill="#BC936B")
    slide.ellipse((201, 363, 465, 627), "F2F0ED")
    slide.expect("lilac ring sector", (305, 494, 604, 767), "8568A8")
    slide.expect("green ring sector", (62, 265, 306, 765), "6C9389")
    slide.expect("tan ring sector", (189, 224, 604, 496), "BC936B")
    slide.label((262, 475), "1,200", 49, "454051", True, True)
    for index, (fill, words) in enumerate((("8568A8", "Glass"), ("6C9389", "Metals"), ("BC936B", "Ceramics"))):
        y = 294 + index * 118
        slide.rectangle((686, y, 1038, y + 72), "E9E6E2", radius=36, name=f"{words.lower()} legend surface")
        slide.ellipse((707, y + 10, 759, y + 62), fill, f"{words.lower()} marker")
        slide.label((780, y + 23), words, 30, "352C42", True, True)
    slide.finish()


def tile_cover():
    slide = Slide("tile-cover", (1360, 760), "F5F0EA")
    slide.gradient("F5F0EA", "E9DDE3", "horizontal")
    slide.polygon([(0, 0), (326, 0), (243, 164), (0, 178)], "6B455D", "upper edge-reaching corner")
    slide.polygon([(0, 592), (190, 614), (267, 760), (0, 760)], "5B7C83", "lower edge-reaching corner")
    slide.label((94, 245), "Clay and Kiln", 65, "432D3C", True, True)
    slide.label((99, 338), "Studio workshop guide", 29, "52434C", audit=True)
    large = [(712, 159), (1098, 159), (1144, 207), (1004, 448), (628, 448), (585, 401)]
    slide.polygon(large, "C98D7E", "large background tile")
    slide.polygon([(871, 381), (1359, 381), (1359, 589), (720, 589), (754, 490)], "A395AB", "wide foreground tile")
    slide.polygon([(1030, 114), (1293, 114), (1359, 180), (1359, 296), (1271, 321), (1041, 321), (988, 275)],
                  "5B7C83", "small foreground tile")
    slide.rectangle((1094, 648, 1299, 709), "F5F0EE", radius=29, stroke="9E7F91", name="brand backing")
    slide.polygon([(1112, 693), (1147, 656), (1183, 693), (1173, 693), (1147, 665), (1121, 693)],
                  "59344E", "angular brand mark")
    slide.label((1190, 668), "FORM", 26, "59344E", True, True)
    slide.finish()


def stacked_insets():
    slide = Slide("stacked-insets", (1140, 690), "F4F1EE")
    slide.label((56, 48), "Material review", 48, "382D3B", True, True)
    slide.label((59, 114), "Decisions and open questions", 23, "594B57", audit=True)
    slide.rectangle((54, 199, 873, 600), "ECE3E9", radius=39, stroke="C7B6C2", name="outer plum surface")
    slide.polygon([(122, 304), (519, 250), (595, 481), (187, 541)], "AEBFC7", "angled middle surface")
    slide.rectangle((321, 336, 687, 517), "C9DFD2", radius=26, name="green overlay card")
    slide.rectangle((614, 272, 1017, 410), "F6E1CA", radius=28, stroke="CEAD92", name="peach overlap card")
    slide.ellipse((806, 364, 949, 507), "657984", "blue disk overlay")
    slide.ellipse((851, 409, 904, 462), "DEE6E3", "small disk inset")
    slide.label((357, 371), "Review options", 30, "3C5F56", True, True)
    slide.label((646, 300), "Capacity plan", 25, "715345", True, True)
    slide.label((69, 633), "WORKSHOP NOTES", 23, "6F5E6A", True, True)
    slide.probes = [
        {"target": "green overlay card", "sample": [350, 469], "underColor": "AEBFC7", "shift": [0, -0.34]},
        {"target": "green overlay card", "sample": [652, 491], "underColor": "ECE3E9", "shift": [0, -0.34]},
        {"target": "peach overlap card", "sample": [654, 353], "underColor": "C9DFD2", "shift": [0.04, -0.25]},
        {"target": "peach overlap card", "sample": [933, 310], "underColor": "F4F1EE", "shift": [0.04, -0.25]},
        {"target": "blue disk overlay", "sample": [829, 397], "underColor": "F6E1CA", "shift": [0, 0.18]},
    ]
    slide.finish()


def split_clipping():
    slide = Slide("split-clipping", (1240, 720), "DCEAF0", "jpg")
    # Independent horizontal and vertical color variation makes a single fill an incorrect backing.
    base = Image.new("RGB", slide.image.size)
    base.putdata([(round(222 + 22 * x / slide.image.width - 18 * y / slide.image.height),
                   round(236 - 12 * x / slide.image.width + 7 * y / slide.image.height),
                   round(243 - 10 * x / slide.image.width - 6 * y / slide.image.height))
                  for y in range(slide.image.height) for x in range(slide.image.width)])
    slide.image.paste(base)
    slide.label((62, 62), "Field notes", 50, "284650", True, True)
    slide.label((66, 130), "A closer look at the estuary", 25, "475963", audit=True)
    # Colored, fine-textured scenery and a cutout with a bounded hole and concave edge.
    bounds = (168, 215, 1008, 620)
    w, h = bounds[2] - bounds[0], bounds[3] - bounds[1]
    scene = Slide("precision-scene", (w, h), "818778")
    scene.gradient("7B9297", "CEBA87")
    scene.ellipse((89, 44, 187, 142), "F4E1A4")
    scene.polygon([(0, 238), (136, 139), (201, 198), (307, 81), (423, 174), (512, 108),
                   (648, 181), (740, 103), (840, 168), (840, 405), (0, 405)], "577778")
    scene.polygon([(0, 293), (156, 249), (315, 273), (468, 220), (598, 256), (840, 202),
                   (840, 405), (0, 405)], "A59F77")
    scene.polygon([(0, 399), (191, 328), (302, 292), (426, 332), (548, 287), (840, 315),
                   (840, 405), (0, 405)], "4E755F")
    for index in range(370):
        x = (index * 379 + 19) % w
        y = 258 + (index * 79 + 5) % 147
        color = ("949575", "BAAA79", "6D8268", "D0B980", "3D6459")[index % 5]
        scene.line([(x, y), (x + 3 + index % 27, y - 1)], color, 1)
    outline = [(0, 284), (81, 112), (196, 35), (348, 0), (722, 0), (840, 118), (829, 234),
               (705, 275), (828, 335), (732, 405), (293, 405), (124, 356)]
    alpha = Image.new("L", scene.image.size)
    mask = ImageDraw.Draw(alpha)
    mask.polygon([(x * SCALE, y * SCALE) for x, y in outline], fill=255)
    mask.ellipse(tuple(value * SCALE for value in (497, 111, 619, 213)), fill=0)
    backdrop = slide.image.copy()
    slide.image.paste(scene.image, (bounds[0] * SCALE, bounds[1] * SCALE), alpha)
    slide.expect("scenic cutout with hole", bounds, kind="picture")
    slide.objects[-1]["alphaSamples"] = [
        {"point": [434, 423], "opacity": "opaque"},
        {"point": [738, 470], "opacity": "opaque"},
        {"point": [720, 370], "opacity": "transparent"},
        {"point": [952, 521], "opacity": "transparent"},
    ]
    slide.ellipse((955, 495, 1036, 576), "4F7E78", "overlapping seal")
    tick = [(976, 537), (990, 550), (1017, 520)]
    slide.line(tick, "F8F2DC", 5)
    backdrop_draw = ImageDraw.Draw(backdrop)
    backdrop_draw.ellipse(tuple(value * SCALE for value in (955, 495, 1036, 576)), fill="#4F7E78")
    backdrop_draw.line([(x * SCALE, y * SCALE) for x, y in tick], fill="#F8F2DC", width=5 * SCALE)
    backdrop_name = "split-clipping-backing.png"
    backdrop.resize((slide.width, slide.height), Image.Resampling.LANCZOS).save(ROOT / backdrop_name)
    slide.probes = [
        {"target": "scenic cutout with hole", "sample": [434, 423], "shift": [0, -0.33], "tolerance": 9},
        {"target": "scenic cutout with hole", "sample": [738, 470], "shift": [0, -0.33], "tolerance": 9},
    ]
    for probe in slide.probes:
        rgb = base.getpixel(tuple(value * SCALE for value in probe["sample"]))
        probe["underColor"] = "".join(f"{value:02X}" for value in rgb)
    slide.probes[0].update(underReference=backdrop_name,
                           underPolygon=[(x + bounds[0], y + bounds[1]) for x, y in outline])
    slide.finish()


def gauge_tracks():
    slide = Slide("gauge-tracks", (1080, 680), "F3F2ED")
    slide.label((62, 49), "Workshop capacity", 46, "30384C", True, True)
    slide.label((64, 112), "Directional utilization gauges", 23, "4D5264", audit=True)
    slide.rectangle((51, 171, 1028, 611), "FCFCF7", radius=34, name="gauge backing surface")
    samples = [
        ("left anchored", (100, 261, 614, 306), (100, 261, 403, 306), "D4E7E0", "4F8872", [266, 286], [0, -0.09]),
        ("right anchored", (101, 375, 615, 420), (362, 375, 615, 420), "E9E0EF", "8D6099", [498, 400], [0, -0.09]),
        ("centered", (102, 496, 614, 541), (260, 496, 461, 541), "E9E7D9", "AD7C4D", [385, 517], [0, -0.09]),
        ("bottom anchored", (740, 240, 786, 563), (740, 353, 786, 563), "DEE8F0", "5C7DA3", [761, 482], [0.09, 0]),
        ("top anchored", (876, 240, 922, 563), (876, 240, 922, 397), "E5EDD9", "799856", [902, 323], [0.09, 0]),
    ]
    for name, track, fill, track_color, fill_color, point, shift in samples:
        slide.rectangle(track, track_color, radius=23, name=name + " track")
        slide.rectangle(fill, fill_color, radius=23, name=name + " fill")
        slide.probes.append({"target": name + " fill", "sample": point, "underColor": track_color, "shift": shift})
    slide.label((106, 224), "Resources assigned", 23, "485366", audit=True)
    slide.label((107, 338), "Planned response", 23, "485366", audit=True)
    slide.label((108, 459), "Available studio time", 23, "485366", audit=True)
    slide.finish()


def compact_rules():
    slide = Slide("compact-rules", (854, 1024), "F9F8F4")
    slide.label((63, 56), "Calibration card", 41, "2E3B42", True, True)
    slide.label((65, 119), "Mark the observed readings", 22, "4B585D", audit=True)
    slide.rectangle((47, 187, 809, 893), "EBEDF0", radius=31, name="pale form surface")
    rows = [(234, "F7F5F1", "6F807A"), (417, "E3E9E7", "775F85"), (600, "FCF5EB", "A1775C")]
    for index, (y, fill, ink) in enumerate(rows, 1):
        slide.rectangle((82, y, 781, y + 135), fill, radius=19, name=f"field surface {index}")
        slide.label((107, y + 24), ("Offset", "Pressure", "Temperature")[index - 1], 24, "354549", True, True)
        for rule, (x, length, width) in enumerate(((112, 112, 4), (257, 71, 5), (372, 49, 6), (468, 23, 5)), 1):
            center = y + 91
            name = f"row {index} short rule {rule}"
            slide.line([(x, center), (x + length, center)], ink, width)
            slide.expect(name, (x, center - width / 2, x + length, center + width / 2), ink)
            if rule in (2, 4):
                slide.probes.append({"target": name, "sample": [x + length // 2, center], "underColor": fill, "shift": [0, 0.024]})
    slide.line([(579, 268), (579, 323)], "7E9290", 6)
    slide.expect("short vertical tick", (576, 268, 582, 323), "7E9290")
    slide.line([(574, 490), (623, 525)], "775F85", 6)
    slide.expect("short diagonal tick", (573, 488, 625, 527), "775F85")
    slide.probes.append({"target": "short vertical tick", "sample": [579, 301], "underColor": "F7F5F1", "shift": [0.068, 0]})
    slide.finish()


def badge_atlas():
    slide = Slide("badge-atlas", (1320, 740), "F8F7F1")
    slide.rectangle((59, 170, 1260, 610), "EDE9E1", radius=39, name="badge backing")
    slide.text_target((69, 49), "Dispatch status", 54, "26372E", True)
    slide.text_target((71, 112), "Workshop samples and live updates", 24, "53675C")
    labels = [
        (111, 240, "READY", "245744", "F6F1CF", 18),
        (389, 240, "QA-07", "203A69", "F9F9F6", 16),
        (658, 240, "On hold", "5F3442", "FFE8EF", 17),
        (941, 240, "R&D LIVE", "F2D7AE", "69400E", 18),
        (111, 418, "A/B TEST", "DAE5DD", "28453E", 16),
        (389, 418, "97.5%", "653574", "FFFFFF", 18),
        (658, 418, "+2.35 min", "173D4F", "D6F2EC", 16),
        (941, 418, "INTAKE #5", "DDE3F3", "2C4F91", 16),
    ]
    for x, y, words, fill, ink, size in labels:
        slide.rectangle((x, y, x + 207, y + 61), fill, radius=30, name=words + " badge")
        slide.text_target((x + 29, y + 21), words, size, ink, True)
    slide.ellipse((1137, 490, 1213, 566), "C17E59", "round seal")
    slide.line([(1155, 533), (1168, 546), (1194, 515)], "FFF2DC", 4)
    slide.probes = [{"target": "READY badge", "sample": [134, 278], "underColor": "EDE9E1", "shift": [0, .12]}]
    slide.finish()


def split_colors():
    slide = Slide("split-colors", (1250, 710), "F7F5F1")
    slide.text_target((71, 56), "Color changes within a line", 44, "333046", True)
    slide.rectangle((67, 163, 1184, 360), "E8E4F3", radius=20, name="light upper band")
    slide.rectangle((564, 163, 1184, 360), "322C58", radius=20, name="dark upper band")
    slide.text_target((103, 221), "Collect", 35, "344339", True, separate=False)
    slide.text_target((235, 221), "all signed", 35, "795626", italic=True, separate=False)
    slide.text_target((397, 221), "forms", 35, "633D65", True, separate=False)
    slide.text_target((609, 221), "before", 35, "A9E1E7", True, separate=False)
    slide.text_target((732, 221), "Thursday.", 35, "FFE7A8", True, separate=False)
    slide.text_target((109, 301), "Keep this copy.", 19, "594A72")
    slide.text_target((609, 301), "Never remove the footer.", 19, "F8F4FF")
    slide.rectangle((69, 440, 1184, 617), "EAF0E8", radius=21, name="lower wash")
    slide.rectangle((330, 468, 624, 526), "F5CD87", radius=14, name="highlight chip")
    slide.text_target((108, 484), "Next check:", 27, "223A30", True, separate=False)
    slide.text_target((353, 484), "Thu 16:30 UTC", 27, "4F3418", True, separate=False)
    slide.text_target((679, 484), "(west wing)", 27, "5E4167", italic=True, separate=False)
    slide.text_target((109, 558), "Use pencil only for notes.", 21, "3E564C")
    slide.probes = [{"target": "highlight chip", "sample": [575, 512], "underColor": "EAF0E8", "shift": [0, .12]}]
    slide.finish()


def micro_ledger():
    slide = Slide("micro-ledger", (1320, 750), "F8F7F3")
    slide.text_target((66, 50), "Quarterly calibration log", 49, "20373B", True)
    slide.text_target((68, 117), "Two independent stations share a page.", 23, "50616A")
    for x, name, shade in ((62, "west", "EAF1ED"), (674, "east", "F1ECE3")):
        slide.rectangle((x, 179, x + 562, 638), shade, radius=28, name=name + " station panel")
    slide.text_target((101, 221), "WEST BENCH", 28, "245847", True)
    slide.text_target((714, 221), "EAST BENCH", 28, "624935", True)
    west = ("Probe A-17", "12.04 ± 0.06 V", "$1,204.50", "(0.083%)", "Ref: 03/08/24", "Batch ID: #B-09")
    east = ("Probe B-27", "−2.75 / 16.0 V", "$3,081.07", "95.0% (n=18)", "Ref: 03/09/24", "Batch ID: #C-05")
    for row, (first, second) in enumerate(zip(west, east)):
        y = 297 + row * 49
        slide.text_target((106, y), first, 21 if row < 2 else 19, "314D44", row == 0, family="Courier New" if row in (1, 2, 3) else "Arial")
        slide.text_target((717, y), second, 21 if row < 2 else 19, "654A3A", row == 0, family="Courier New" if row in (1, 2, 3) else "Arial")
    slide.text_target((69, 673), "Tolerance requires review at > 2.0%.", 21, "46555D", italic=True)
    slide.probes = [{"target": "east station panel", "sample": [1173, 601], "underColor": "F8F7F3", "shift": [0.5, 0]}]
    slide.finish()


def editorial_window():
    slide = Slide("editorial-window", (1380, 780), "F2EEE9", "jpg")
    slide.gradient("F8F3EA", "ECE4E8")
    slide.text_target((65, 56), "A quiet season", 57, "2F3D38", True, family="Georgia")
    slide.text_target((70, 136), "An editor's field guide", 28, "506158", italic=True, family="Georgia")
    bounds = (666, 124, 1282, 540)
    w, h = bounds[2] - bounds[0], bounds[3] - bounds[1]
    scenery = Slide("editorial-scene", (w, h), "B3C3B6")
    scenery.gradient("71999C", "DAC89F")
    scenery.ellipse((343, 48, 465, 170), "F8D68F")
    scenery.polygon([(0, 327), (138, 167), (254, 241), (352, 188), (448, 251), (616, 128), (616, 416), (0, 416)], "536E70")
    scenery.polygon([(0, 316), (162, 281), (260, 327), (404, 268), (505, 302), (616, 241), (616, 416), (0, 416)], "687C63")
    for index in range(210):
        x = (index * 439 + 7) % w
        y = 300 + (index * 97 + 11) % 107
        scenery.line([(x, y), (x + 3 + index % 24, y - 1)], ("87A07F", "AAAB7C", "3F5558")[index % 3], 1)
    alpha = Image.new("L", scenery.image.size)
    ImageDraw.Draw(alpha).rounded_rectangle((0, 0, w * SCALE - 1, h * SCALE - 1), radius=68 * SCALE, fill=255)
    slide.image.paste(scenery.image, (bounds[0] * SCALE, bounds[1] * SCALE), alpha)
    slide.expect("rounded landscape photograph", bounds, kind="picture")
    slide.text_target((71, 231), "Dawn light frames the wetlands.", 25, "314642", family="Georgia")
    slide.text_target((72, 286), "The tide crosses the lower ridge.", 24, "314642", family="Georgia")
    slide.text_target((906, 555), "Fig. 2 | Ridge at 06:14", 17, "5C514F", italic=True)
    slide.rectangle((65, 413, 587, 559), "D8E6DF", radius=28, name="green quotation card")
    slide.text_target((95, 448), '"Travel with a lighter pack."', 28, "385B4D", True, family="Georgia")
    slide.text_target((96, 503), "— J. Reed, 2024", 19, "42665C", italic=True)
    slide.text_target((70, 657), "Season 04 / Volume II", 19, "6E5565", True)
    slide.probes = [{"target": "green quotation card", "sample": [533, 524], "underColor": "F0E9E9", "shift": [0.47, 0.17], "tolerance": 12}]
    slide.finish()


def instrument_signs():
    slide = Slide("instrument-signs", (1370, 771), "F8F6F1")
    slide.text_target((58, 43), "Sensor verification", 57, "294549", True)
    slide.text_target((61, 116), "Recorded signals and device identifiers", 25, "526969")
    slide.rectangle((61, 178, 652, 665), "E9F0EC", radius=30, name="readings card")
    slide.rectangle((700, 178, 1306, 665), "F2EBE2", radius=30, name="identifiers card")
    slide.text_target((93, 215), "CALIBRATION READINGS", 23, "294549", True)
    slide.text_target((734, 215), "STOCK IDENTIFIERS", 23, "5E4939", True)
    grid = (
        ("18.25 ± 0.04 N", "Series Vv"),
        ("18.25 + 0.04 N", "Model VV"),
        ("−7.40 / 23.0 V", "Line 6–8"),
        ("82.60 ± 2.10 µV", "Arm B-12"),
        ("−6.0 + 0.3 mV", "Tag K-09"),
        ("Reading +2.8 V", "Vendor Vv-04"),
    )
    for row, (reading, identifier) in enumerate(grid):
        y = 291 + row * 55
        slide.text_target((96, y), reading, 27 if row < 3 else 24, "294549", family="Courier New")
        slide.text_target((733, y), identifier, 26, "5E4939", family="Courier New")
        if row in (1, 5):
            # A detached node next to a true reading must not become a decimal or trailing letter.
            y_dot = y + 10
            slide.ellipse((569, y_dot, 588, y_dot + 19), "2F756C", f"reading marker {row}")
    slide.text_target((66, 697), "Check zero before use.", 24, "375250", italic=True)
    slide.probes = [{"target": "identifiers card", "sample": [1176, 591], "underColor": "F8F6F1", "shift": [0, -.25]}]
    slide.finish()


def editorial_endmarks():
    slide = Slide("editorial-endmarks", (1270, 714), "F6F1EB", "jpg")
    slide.text_target((59, 59), "Exhibit overview", 55, "3D3147", True, family="Georgia")
    slide.rectangle((53, 159, 1216, 574), "EBE4ED", radius=36, name="violet editorial card")
    slide.text_target((94, 187), "Featured room", 25, "493554", True)
    line_end = slide.text_target((94, 246), "Bring the sample on Tuesday.", 29, "493554", True)
    marker = round(line_end + 14)
    slide.ellipse((marker, 248, marker + 34, 282), "A56A87", "caption accent")
    slide.line([(marker + 7, 265), (marker + 14, 271), (marker + 27, 257)], "FBF4E7", 3)
    slide.text_target((95, 322), "Some exhibits close early…", 26, "615069", italic=True)
    slide.text_target((94, 399), "Foundry map", 26, "493554", True)
    for x in range(320, 751, 13):
        slide.ellipse((x, 412, x + 2.5, 414.5), "8A657D")
    slide.text_target((787, 399), "Room 12", 26, "493554", True)
    slide.text_target((94, 475), "River archive", 26, "493554", True)
    slide.line([(325, 489), (751, 489)], "92718B", 3)
    slide.expect("solid leader", (325, 487.5, 751, 490.5), "92718B")
    slide.text_target((787, 475), "Room 16", 26, "493554", True)
    slide.text_target((55, 623), "Doors open at 09:00", 24, "58465B", family="Georgia")
    slide.probes = [{"target": "violet editorial card", "sample": [1048, 535], "underColor": "F6F1EB", "shift": [0, -.55], "tolerance": 12}]
    slide.finish()


def quantitative_controls():
    slide = Slide("quantitative-controls", (1440, 810), "F8F6F0")
    slide.text_target((61, 45), "Bench transfer protocol", 60, "354447", True)
    slide.text_target((64, 118), "Read the two stations independently", 26, "536366")
    slide.rectangle((59, 187, 753, 732), "EAF0EC", radius=31, name="climate readings panel")
    slide.rectangle((772, 187, 1380, 732), "F3EAE1", radius=31, name="mechanical readings panel")
    slide.text_target((89, 222), "CLIMATE", 27, "385D54", True)
    slide.text_target((805, 222), "MECHANICAL", 27, "774F37", True)
    specs = [
        ("19.08 ± 0.12 °C", "48.0 + 0.4 mm"),
        ("−6.40 / 22.4 V", "33.90 ± 0.14 N"),
        ("45.80 + 1.15 Hz", "−73.6 / 25.0 kPa"),
        ("4.20–4.65 A", "Frame C-14"),
        ("Type VV-8", "Vv class"),
        ("0.095 ± 0.003 µF", "08:45 UTC"),
    ]
    for row, (first, second) in enumerate(specs):
        y = 298 + row * 58
        slide.text_target((97, y), first, 24 if row < 3 else 22, "294E48", family="Courier New")
        slide.text_target((809, y), second, 24 if row < 3 else 22, "684A39", family="Courier New")
        # Nearby decorative units/markers remain graphic, not part of any reading.
        if row in (1, 3):
            slide.ellipse((654, y + 3, 669, y + 18), "697991", f"climate status dot {row}")
    slide.line([(97, 686), (688, 686)], "BFCFC5", 3)
    slide.expect("climate bottom rule", (97, 684.5, 688, 687.5), "BFCFC5")
    slide.text_target((64, 764), "Calibrate before transfer.", 20, "465C56", italic=True)
    slide.probes = [{"target": "climate readings panel", "sample": [702, 700], "underColor": "F8F6F0", "shift": [0, -.40]}]
    slide.finish()


def boundary_register():
    slide = Slide("boundary-register", (1320, 740), "EFEEE9", "jpg")
    slide.text_target((55, 46), "Coastal sensor register", 50, "283B44", True)
    slide.text_target((57, 108), "Low-light inventory check", 23, "5A6065")
    slide.rectangle((62, 172, 749, 621), "274557", radius=27, name="navy console")
    slide.rectangle((762, 172, 1254, 621), "E7DDD6", radius=27, name="pale console")
    slide.text_target((101, 209), "Channel A", 30, "F0EADB", True)
    slide.text_target((797, 209), "Channel B", 30, "604430", True)
    values = [
        ("20.10 ± 0.04 mV", "ID Q-07"),
        ("18.5 + 2.2 MHz", "ID R-14"),
        ("−0.35 / 6.1 mA", "0.35 ± 0.2 mA"),
        ("Group Vv", "Group VV"),
        ("Ch A/B.", "Ch C/D"),
    ]
    for i, (left, right) in enumerate(values):
        y = 283 + i * 60
        slide.text_target((103, y), left, 25, "FAE8CC", family="Courier New")
        slide.text_target((799, y), right, 25, "654631", family="Courier New")
        if i in (1, 3):
            slide.line([(452, y + 15), (689, y + 15)], "7D96A0", 2)
            slide.expect(f"console leader {i}", (452, y + 14, 689, y + 16), "7D96A0")
    slide.text_target((64, 663), "Reading pairs must remain independent.", 23, "405561", italic=True)
    slide.probes = [{"target": "navy console", "sample": [714, 589], "underColor": "EFEEE9", "shift": [0.23, -.31], "tolerance": 12}]
    slide.finish()


def accent_watermarks():
    slide = Slide("accent-watermarks", (1260, 710), "F6F3ED")
    slide.text_target((58, 53), "Client research notes", 54, "383247", True)
    slide.rectangle((69, 177, 1193, 622), "E9E8ED", radius=31, name="lilac back card")
    slide.rectangle((110, 245, 686, 521), "EDEAF0", radius=23, stroke="C9BAC8", name="muted brand plate")
    slide.rectangle((672, 205, 1157, 466), "F1EDE3", radius=20, name="pearl overlay")
    slide.text_target((137, 282), "MATERIAL INDEX", 27, "3B405A", True)
    slide.text_target((698, 243), "Quarterly archive", 33, "544733", True)
    logo = [(96, 386), (129, 345), (166, 392), (177, 380), (197, 405), (180, 422), (154, 401), (130, 372), (107, 398)]
    slide.polygon(logo, "69748E", "edge crossing origami emblem")
    slide.ellipse((795, 412, 846, 463), "A17C90", "caption accent disk")
    slide.ellipse((807, 424, 834, 451), "F1EDE3")
    slide.line([(922, 405), (1069, 405)], "BDAC99", 3)
    slide.expect("thin pearl caption line", (922, 403.5, 1069, 406.5), "BDAC99")
    slide.text_target((215, 371), "Edition 06", 25, "5C5D76", italic=True)
    slide.text_target((697, 326), "Place the card near the window.", 22, "5C5142")
    slide.probes = [
        {"target": "pearl overlay", "sample": [695, 478 - 28], "underColor": "E9E8ED", "shift": [0, -.34]},
        {"target": "edge crossing origami emblem", "sample": [126, 357], "underColor": "EDEAF0", "shift": [0, .23]},
    ]
    slide.finish()


def ribbon_styles():
    slide = Slide("ribbon-styles", (1360, 765), "F6F4EF", "jpg")
    slide.text_target((63, 53), "Publication guide", 56, "38615D", True, family="Georgia")
    slide.polygon([(58, 176), (620, 176), (695, 226), (636, 326), (58, 326)], "E5EEE6", "angled editorial ribbon")
    slide.rectangle((638, 183, 1269, 315), "393D5B", radius=19, name="navy side ribbon")
    x = slide.text_target((91, 222), "Proof", 33, "314F4E", True, separate=False)
    x = slide.text_target((x + 10, 222), "in outline", 33, "765183", italic=True, separate=False)
    slide.text_target((x + 10, 222), "before printing.", 33, "7C4E37", True, separate=False)
    x = slide.text_target((678, 222), "Always", 34, "FCDFAD", True, separate=False)
    x = slide.text_target((x + 10, 222), "check", 34, "A5D7D4", separate=False)
    slide.text_target((x + 10, 222), "the footnotes.", 34, "F4EBF2", italic=True, separate=False)
    slide.rectangle((71, 398, 1285, 652), "EEE8E4", radius=29, name="serif quotation panel")
    x = slide.text_target((108, 443), "Compare", 41, "50424C", family="Georgia", separate=False)
    x = slide.text_target((x + 13, 443), "the source", 41, "54755D", True, family="Georgia", separate=False)
    slide.text_target((x + 13, 443), "with the proof.", 41, "6D496B", italic=True, family="Georgia", separate=False)
    slide.text_target((110, 522), "— Studio team", 26, "60546A", italic=True, family="Georgia")
    slide.probes = [{"target": "navy side ribbon", "sample": [1192, 270], "underColor": "F6F4EF", "shift": [0, .28], "tolerance": 12}]
    slide.finish()


def edge_notch_emblems():
    slide = Slide("edge-notch-emblems", (1280, 760), "F4F4F0")
    slide.text_target((68, 42), "Materials index", 55, "33454D", True)
    slide.text_target((68, 111), "Field documentation series", 24, "57636A")
    slide.rectangle((0, 174, 904, 583), "E8EDEB", radius=34, name="pale field surface")
    slide.rectangle((88, 207, 674, 508), "EEF0EB", radius=29, name="one-tone inset panel")
    slide.rectangle((634, 260, 1191, 602), "EFE6E8", radius=27, name="mauve overlap panel")
    slide.text_target((131, 253), "Reference symbols", 32, "435B56", True)
    slide.text_target((712, 297), "Publication notes", 31, "754F61", True)
    slide.text_target((744, 386), "Archive reference 6B.", 22, "6D5261")
    colors = ("6B7D7F", "5C7270", "8A9C94")
    backdrop_name = "edge-notch-emblems-backing.png"
    slide.image.resize((slide.width, slide.height), Image.Resampling.LANCZOS).save(ROOT / backdrop_name)
    cutout = [(-16, 421), (30, 364), (60, 382), (91, 348), (128, 367), (116, 420),
              (88, 438), (96, 474), (56, 489), (37, 451), (12, 470), (-16, 447)]
    slide.draw.polygon([(x * SCALE, y * SCALE) for x, y in cutout], fill="#" + colors[0])
    slide.expect("edge clipped enamel emblem", (0, 348, 128, 489), colors[0])
    slide.polygon([(12, 420), (31, 391), (53, 404), (84, 373), (102, 379), (92, 409), (57, 430), (65, 455), (49, 462), (30, 432)],
                  colors[2], "enamel highlight")
    slide.rectangle((313, 410, 448, 447), "DFE9E3", radius=15, name="faint chip")
    slide.ellipse((511, 417, 527, 433), "859B9E", "quiet blue marker")
    slide.line([(570, 426), (627, 426)], "9B9D8C", 3)
    slide.expect("short graphite rule", (570, 424.5, 627, 427.5), "9B9D8C")
    slide.ellipse((849, 451, 880, 482), "A89DAC", "small muted seal")
    slide.polygon([(855, 468), (865, 459), (874, 465), (866, 476)], "EEE3E9")
    slide.probes = [
        {"target": "edge clipped enamel emblem", "sample": [77, 386], "recolorSample": [89, 420],
         "underColor": "E8EDEB", "shift": [0.25, 0.19], "underReference": backdrop_name, "underPolygon": cutout},
        {"target": "mauve overlap panel", "sample": [651, 341], "underColor": "EEF0EB", "shift": [0, -.35]},
        {"target": "quiet blue marker", "sample": [519, 425], "underColor": "EEF0EB", "shift": [0, .06],
         "underPolygon": [(519, 417), (525, 419), (527, 425), (525, 431),
                          (519, 433), (513, 431), (511, 425), (513, 419)]},
    ]
    slide.finish()


def bridge_register():
    slide = Slide("bridge-register", (1320, 743), "EDEBE6", "jpg")
    slide.text_target((58, 42), "Bridge instrument register", 54, "263842", True)
    slide.text_target((60, 112), "Review columns as independent readings.", 24, "56646A")
    slide.rectangle((53, 181, 692, 626), "263E50", radius=35, name="deep inlet panel")
    slide.rectangle((708, 181, 1260, 626), "DEE9E4", radius=35, name="green return panel")
    slide.text_target((88, 220), "INLET ARRAY", 26, "F3EBDD", True)
    slide.text_target((748, 220), "RETURN ARRAY", 26, "4A5C51", True)
    readings = [
        ("17.04 ± 0.08 mV", "Ref H-11"),
        ("−3.14 / 22.0 mA", "5.08 + 0.14 mV"),
        ("90.30 + 0.45 Hz", "37.0 ± 0.2 kPa"),
        ("Pair Vv-04", "Pair VV-02"),
        ("3.05–6.15 V", "Tube K–12"),
        ("0.024 ± 0.001 µF", "20:05 UTC"),
    ]
    for j, (left, right) in enumerate(readings):
        y = 284 + j * 50
        slide.text_target((94, y), left, 24 if j < 4 else 22, "F6E5C8", family="Courier New")
        slide.text_target((751, y), right, 24 if j < 4 else 22, "425E4C", family="Courier New")
        if j in (0, 4):
            slide.line([(520, y + 14), (646, y + 14)], "637D87", 3)
            slide.expect(f"inlet rule {j}", (520, y + 12.5, 646, y + 15.5), "637D87")
    slide.text_target((64, 659), "No adjustment unless the range is exceeded.", 25, "405665", italic=True)
    slide.probes = [{"target": "deep inlet panel", "sample": [629, 565], "underColor": "EDEBE6", "shift": [0, -.39], "tolerance": 10}]
    slide.finish()


def dock_medallion():
    slide = Slide("dock-medallion", (1180, 680), "E9EFF0")
    slide.gradient("E5EFF0", "F6F2EB")
    backdrop = slide.image.copy()
    backdrop.resize((slide.width, slide.height), Image.Resampling.LANCZOS).save(ROOT / "dock-medallion-backing.png")
    slide.text_target((55, 40), "Dock equipment", 48, "31494A", True)
    # The artwork and raster panel sit near each other and touch the same edge.
    bounds = (0, 170, 445, 516)
    scene = Slide("dock-photo", (445, 346), "AABFC5")
    scene.gradient("789891", "D2BB91")
    scene.ellipse((71, 72, 153, 154), "E2CA8A")
    scene.polygon([(0, 218), (124, 161), (219, 187), (316, 139), (445, 196), (445, 346), (0, 346)], "607D79")
    scene.polygon([(0, 293), (93, 255), (254, 287), (362, 226), (445, 252), (445, 346), (0, 346)], "9DA673")
    for j in range(230):
        x, y = (j * 71) % 442, 204 + (j * 53) % 138
        scene.line([(x, y), (x + 8 + j % 11, y - 2)], ("91A98A", "747E5D", "C2B479")[j % 3], 1)
    mask = Image.new("L", scene.image.size)
    ImageDraw.Draw(mask).polygon([(x * SCALE, y * SCALE) for x, y in [(0, 0), (366, 8), (445, 70), (412, 282), (357, 346), (0, 324)]], fill=255)
    slide.image.paste(scene.image, (0, 170 * SCALE), mask)
    slide.expect("edge cropped scenic image", bounds, kind="picture")
    slide.objects[-1]["alphaSamples"] = [{"point": [82, 273], "opacity": "opaque"},
                                       {"point": [413, 364], "opacity": "opaque"},
                                       {"point": [434, 194], "opacity": "transparent"}]
    scene_sample = [100, 290]
    scene_backdrop = "".join(f"{value:02X}" for value in backdrop.getpixel(tuple(c * SCALE for c in scene_sample)))
    slide.probes = [{"target": "edge cropped scenic image", "sample": scene_sample, "underColor": scene_backdrop,
                     "shift": [0, .40], "tolerance": 12,
                     "underReference": "dock-medallion-backing.png", "underRegionMaxBadFraction": .02,
                     "underPolygon": [[0, 170], [366, 178], [445, 240], [412, 452], [357, 516], [0, 494]]}]
    slide.rectangle((540, 183, 1113, 552), "F3EFE5", radius=25, name="dock reading surface")
    slide.polygon([(528, 166), (567, 121), (618, 139), (621, 168), (650, 179), (612, 210), (558, 200)], "5D7888", "notched navy badge")
    slide.polygon([(550, 167), (574, 142), (599, 150), (602, 171), (628, 181), (608, 192), (565, 187)], "93ADB2", "navy badge highlight")
    slide.ellipse((586, 312, 600, 326), "8B9182", "small instrument indicator")
    slide.text_target((630, 302), "90.4 ± 0.5 µA", 25, "405D59", family="Courier New")
    slide.text_target((630, 362), "−5.70 / 34.0 mV", 25, "405D59", family="Courier New")
    slide.text_target((630, 422), "33.1 + 0.2 kPa", 25, "405D59", family="Courier New")
    slide.text_target((630, 480), "Ref B-09", 25, "405D59")
    slide.finish()


def graphics_batch():
    pdf = fitz.open()
    pages = []
    for index in range(30):
        width, height = (1200, 675) if index % 5 != 4 else (1000, 800)
        slide = Slide(f"batch-{index + 1:02d}", (width, height), "F6F3EE")
        fill, accent = (("E6EFEA", "558F75"), ("F3E7ED", "9D6077"), ("E8EAF6", "627DA9"))[index % 3]
        slide.rectangle((43, 129, width - 45, height - 56), fill, radius=31, name="main batch panel")
        slide.rectangle((78, 163, width - 82, 244), "FCFAF5", radius=21, name="header stripe")
        slide.ellipse((116, 298, 272, 454), accent, name="decorative disk")
        slide.line([(148, 364), (183, 397), (239, 336)], "F2EAE1", 8)
        for col in range(4):
            x = 311 + col * ((width - 408) // 4)
            bottom = height - 132
            y = 297 + (index * 19 + col * 41) % 97
            slide.rectangle((x, y, x + 35, bottom), accent, radius=9, name=f"bar {col + 1}")
        # Repeated layout but genuinely distinct raster bytes and colors on each page.
        slide.label((62, 46), f"Desk batch {index + 1:02d}", 38, "53444D", True)
        picture = slide.image.resize((width, height), Image.Resampling.LANCZOS)
        page = pdf.new_page(width=width, height=height)
        page.insert_image(page.rect, stream=png_bytes(picture))
        pages.append({"objects": slide.objects, "text": []})
    render_pdf("graphics-batch-30", pdf, pages)


def feedback_fixtures():
    for identifier, title, fill, accent in (
        ("river-first", "Valley survey", "CCEBDE", "30876A"),
        ("hill-last", "Ridge survey", "EED8BC", "AA7644"),
    ):
        slide = Slide(identifier, (880, 495), "F7F5EF")
        slide.label((58, 36), title, 42, "3F4A46", True)
        slide.rectangle((68, 139, 809, 416), fill, radius=27, name=identifier + " card")
        slide.ellipse((113, 200, 235, 322), accent, name=identifier + " emblem")
        slide.finish()
    pages = [entry["pages"][0] for entry in MANIFEST]
    MANIFEST[:] = [
        {"id": "feedback-partial", "file": "river-first.png", "files": ["river-first.png", "broken-middle.png", "hill-last.png"],
         "pages": pages, "feedback": "partial"},
        {"id": "feedback-unreadable", "file": "broken-middle.png", "files": ["broken-middle.png", "broken-last.png"],
         "pages": [], "feedback": "error"},
    ]
    # Signature-only PNG and a truncated IHDR are unreadable to Chrome's image decoder.
    (ROOT / "broken-middle.png").write_bytes(bytes.fromhex("89504e470d0a1a0a"))
    (ROOT / "broken-last.png").write_bytes(bytes.fromhex("89504e470d0a1a0a0000000d494844520000"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    groups = parser.add_mutually_exclusive_group()
    groups.add_argument("--holdback", action="store_true", help="Generate separate held-back evaluation layouts")
    groups.add_argument("--precision", action="store_true", help="Generate precision editability evaluation layouts")
    groups.add_argument("--text-precision", action="store_true", help="Generate offline text evaluation layouts")
    groups.add_argument("--signs", action="store_true", help="Generate held-back punctuation and numeric-sign layouts")
    groups.add_argument("--next-quality", action="store_true", help="Generate fresh numeric layout, style and small-artwork fixtures")
    groups.add_argument("--graphics-batch", action="store_true", help="Generate a 30-page raster PDF for browser capacity tests")
    groups.add_argument("--refinement", action="store_true", help="Generate held-back graphics and technical text layouts")
    groups.add_argument("--enamel-holdback", action="store_true", help="Generate a fresh photo and emblem separation fixture")
    groups.add_argument("--feedback", action="store_true", help="Generate valid and corrupt image batches for feedback checks")
    options = parser.parse_args()
    if options.enamel_holdback:
        dock_medallion()
        manifest_name = "manifest-enamel-holdback.json"
    elif options.feedback:
        feedback_fixtures()
        manifest_name = "manifest-feedback.json"
    elif options.refinement:
        edge_notch_emblems()
        bridge_register()
        manifest_name = "manifest-refinement.json"
    elif options.next_quality:
        quantitative_controls()
        boundary_register()
        accent_watermarks()
        ribbon_styles()
        manifest_name = "manifest-next-quality.json"
    elif options.graphics_batch:
        graphics_batch()
        manifest_name = "manifest-graphics-batch.json"
    elif options.signs:
        instrument_signs()
        editorial_endmarks()
        manifest_name = "manifest-signs.json"
    elif options.text_precision:
        badge_atlas()
        split_colors()
        micro_ledger()
        editorial_window()
        manifest_name = "manifest-text-precision.json"
    elif options.precision:
        stacked_insets()
        split_clipping()
        gauge_tracks()
        compact_rules()
        manifest_name = "manifest-precision.json"
    elif options.holdback:
        radial_poster()
        tile_cover()
        manifest_name = "manifest-holdback.json"
    else:
        portrait()
        flow()
        brand_jpeg()
        dashboard()
        overlap()
        native_pdf()
        scanned_pdf()
        manifest_name = "manifest.json"
    (ROOT / manifest_name).write_text(json.dumps(MANIFEST, indent=2), encoding="utf-8")
    print(f"Generated {len(MANIFEST)} fixtures at {ROOT}")

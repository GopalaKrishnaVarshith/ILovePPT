"""Check independent object recovery in actual browser-downloaded PPTX files.

Run after unseen-fixtures.py and unseen-run.mjs. Add --render on Windows to
compare source pixels against exports from desktop PowerPoint, or --ocr to
check exports made through the browser's optional text recovery flow.
"""

import argparse
import json
import math
import posixpath
import re
import subprocess
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from functools import lru_cache
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps, ImageStat


ROOT = Path(__file__).resolve().parent.parent / "test-output" / "unseen-layouts"
NS = {"p": "http://schemas.openxmlformats.org/presentationml/2006/main",
      "a": "http://schemas.openxmlformats.org/drawingml/2006/main"}


def find(element, path):
    return element.find(path, NS) if element is not None else None


def tag(element):
    return element.tag.split("}")[-1]


def numeric_pair(element, a, b):
    return int(element.get(a, 0)), int(element.get(b, 0))


def transform_bounds(transform, size):
    off, ext = find(transform, "a:off"), find(transform, "a:ext")
    if off is None or ext is None:
        return None
    x, y = numeric_pair(off, "x", "y")
    width, height = numeric_pair(ext, "cx", "cy")
    return tuple(value / (size[index % 2] or 1) for index, value in enumerate((x, y, x + width, y + height)))


def straight_stroke_bounds(props, line, transform, bounds, size):
    paths = props.findall("a:custGeom/a:pathLst/a:path", NS)
    if (len(paths) != 1 or [tag(command) for command in paths[0]] != ["moveTo", "lnTo"]
            or transform.get("rot", "0") != "0"):
        return None
    path = paths[0]
    path_size = numeric_pair(path, "w", "h")
    if min(path_size) <= 0:
        return None
    points = []
    for command in path:
        point = find(command, "a:pt")
        if point is None:
            return None
        x, y = (value / path_size[i] for i, value in enumerate(numeric_pair(point, "x", "y")))
        x = 1 - x if transform.get("flipH") in ("1", "true") else x
        y = 1 - y if transform.get("flipV") in ("1", "true") else y
        points.append(((bounds[0] + x * (bounds[2] - bounds[0])) * size[0],
                       (bounds[1] + y * (bounds[3] - bounds[1])) * size[1]))
    (x1, y1), (x2, y2) = points
    dx, dy = abs(x2 - x1), abs(y2 - y1)
    length = math.hypot(dx, dy)
    if not length:
        return None
    half = float(line.get("w", 12700)) / 2
    if line.get("cap") == "rnd":
        pad_x = pad_y = half
    elif line.get("cap") == "sq":
        pad_x = pad_y = half * (dx + dy) / length
    else:
        pad_x, pad_y = half * dy / length, half * dx / length
    return ((min(x1, x2) - pad_x) / size[0], (min(y1, y2) - pad_y) / size[1],
            (max(x1, x2) + pad_x) / size[0], (max(y1, y2) + pad_y) / size[1])


def solid(element):
    color = find(element, "a:solidFill/a:srgbClr")
    return color.get("val", "").upper() if color is not None else None


def candidate(name, kind, bounds, fill=None, independently_movable=True):
    return {"name": name, "kind": kind, "bounds": bounds, "fill": fill,
            "independentlyMovable": independently_movable}


def embedded_id(element):
    return next((value for key, value in element.attrib.items() if key.endswith("}embed")), None) if element is not None else None


def shape_name(item, kind):
    values = [node.get("name", "") for node in item.iter() if tag(node) == "cNvPr"]
    return values[0] if values else kind


def enamel_group(item, size):
    name = shape_name(item, "group")
    if name != "Recovered clipped emblem":
        return []
    group_transform = find(item, "p:grpSpPr/a:xfrm")
    bounds = transform_bounds(group_transform, size)
    child_offset = find(group_transform, "a:chOff")
    child_extent = find(group_transform, "a:chExt")
    if bounds is None or child_offset is None or child_extent is None:
        return []
    origin = numeric_pair(child_offset, "x", "y")
    extent = numeric_pair(child_extent, "cx", "cy")
    if min(extent) <= 0:
        return []
    parts = []
    for shape in item.findall("p:sp", NS):
        props = find(shape, "p:spPr")
        color = solid(props)
        local = transform_bounds(find(props, "a:xfrm"), (1, 1))
        if color is None or local is None or find(props, "a:custGeom/a:pathLst/a:path") is None:
            continue
        mapped = tuple(bounds[i % 2] + (value - origin[i % 2]) * (bounds[i % 2 + 2] - bounds[i % 2]) / extent[i % 2]
                       for i, value in enumerate(local))
        parts.append({"name": shape_name(shape, "group child"), "bounds": mapped, "fill": color})
    primary = next((part for part in parts if part["name"] == "Recovered enamel base"), None)
    if primary is None or len(parts) < 2:
        return []
    native = candidate(name, "shape", bounds, primary["fill"])
    native.update({"colorProperty": "group-fill", "editableChild": primary["name"], "groupParts": parts})
    children = [{**candidate(part["name"], "shape", part["bounds"], part["fill"], independently_movable=False),
                 "colorProperty": "fill", "parentGroup": name} for part in parts if part is not primary]
    return [native, *children]


def inspect_shapes(xml, size):
    candidates, text, text_objects = [], [], []
    shape_types = dict.fromkeys(("shape", "picture", "table", "textbox", "group"), 0)
    tree = find(xml, "p:cSld/p:spTree")
    for item in tree:
        kind = tag(item)
        if kind == "grpSp":
            shape_types["group"] += 1
            candidates.extend(enamel_group(item, size))
            continue
        if kind not in ("sp", "pic", "graphicFrame", "cxnSp"):
            continue
        name = shape_name(item, kind)
        paragraphs = ["".join(node.text or "" for node in para.findall(".//a:t", NS))
                      for para in item.findall(".//a:p", NS)]
        words = " ".join(part for part in paragraphs if part).strip()
        if words:
            text.append(words)
        transform = find(item, "p:spPr/a:xfrm")
        if transform is None:
            transform = find(item, "p:xfrm")
        bounds = transform_bounds(transform, size)
        if bounds is None:
            continue
        if kind in ("sp", "cxnSp") and words:
            text_objects.extend(text_geometry(item, name, bounds, size))
        if kind == "pic":
            shape_types["picture"] += 1
            pic = candidate(name, "picture", bounds)
            pic["embeddedId"] = embedded_id(find(item, "p:blipFill/a:blip"))
            candidates.append(pic)
        if kind in ("sp", "cxnSp"):
            props = find(item, "p:spPr")
            fill = solid(props)
            line = find(props, "a:ln")
            stroke = solid(line)
            if words and not fill and not stroke:
                shape_types["textbox"] += 1
                continue
            shape_types["shape"] += 1
            shape = candidate(name, "shape", bounds, fill or stroke)
            shape["colorProperty"] = "fill" if fill else "stroke" if stroke else None
            if stroke and not fill:
                ink = straight_stroke_bounds(props, line, transform, bounds, size)
                if ink is not None:
                    shape["inkBounds"] = ink
                elif bounds[0] == bounds[2] or bounds[1] == bounds[3]:
                    x1, y1, x2, y2 = bounds
                    half = float(line.get("w", 12700)) / 2
                    shape["inkBounds"] = (x1 - half / size[0], y1 - half / size[1],
                                          x2 + half / size[0], y2 + half / size[1])
            candidates.append(shape)
        if kind == "graphicFrame":
            table = find(item, "a:graphic/a:graphicData/a:tbl")
            if table is not None:
                shape_types["table"] += 1
                cells = inspect_table(table, bounds, name)
                for cell in cells:
                    source = cell.pop("cell")
                    text_objects.extend(text_geometry(source, cell["name"], cell["bounds"], size))
                candidates.extend(cells)
    background = find(xml, "p:cSld/p:bg/p:bgPr")
    fallback = not shape_types["shape"] and not shape_types["table"] and not shape_types["textbox"] and any(
        item["kind"] == "picture" and area(item["bounds"]) >= .97 for item in candidates)
    return {"candidates": candidates, "text": text, "textObjects": text_objects,
            "shapeCounts": shape_types, "fullSlideImageFallback": fallback,
            "background": ("image" if find(background, "a:blipFill") is not None else
                           "solid" if solid(background) else "inherited")}


def inspect_table(table, bounds, name):
    widths = [int(col.get("w")) for col in table.findall("a:tblGrid/a:gridCol", NS)]
    rows = table.findall("a:tr", NS)
    heights = [int(row.get("h")) for row in rows]
    if not sum(widths) or not sum(heights):
        return []
    left, top, right, bottom = bounds
    unit_x, unit_y = (right - left) / sum(widths), (bottom - top) / sum(heights)
    cells = []
    y = top
    for row_index, row in enumerate(rows):
        x = left
        for column_index, cell in enumerate(row.findall("a:tc", NS)):
            if column_index >= len(widths):
                break
            width = widths[column_index] * unit_x
            height = heights[row_index] * unit_y
            if cell.get("hMerge") != "1" and cell.get("vMerge") != "1":
                columns = int(cell.get("gridSpan", 1))
                cell_rows = int(cell.get("rowSpan", 1))
                x2 = x + sum(widths[column_index:column_index + columns]) * unit_x
                y2 = y + sum(heights[row_index:row_index + cell_rows]) * unit_y
                cells.append({**candidate(f"{name} [{row_index + 1},{column_index + 1}]", "shape", (x, y, x2, y2),
                                          solid(find(cell, "a:tcPr")), independently_movable=False), "cell": cell})
            x += width
        y += heights[row_index] * unit_y
    return cells


def area(bounds):
    return max(0, bounds[2] - bounds[0]) * max(0, bounds[3] - bounds[1])


def intersection_over_union(expected, actual):
    overlap = area((max(expected[0], actual[0]), max(expected[1], actual[1]),
                    min(expected[2], actual[2]), min(expected[3], actual[3])))
    return overlap / max(area(expected) + area(actual) - overlap, 1e-8)


def color_delta(expected, actual):
    if not expected or not actual or len(expected) != 6 or len(actual) != 6:
        return None
    return max(abs(int(expected[index:index + 2], 16) - int(actual[index:index + 2], 16)) for index in (0, 2, 4))


def alpha_evidence(target, item, normalize, load_media):
    samples = target.get("alphaSamples")
    if not samples or item["kind"] != "picture" or not item.get("embeddedId"):
        return None
    image = load_media(item["embeddedId"])
    if image is None:
        return None
    left, top, right, bottom = item["bounds"]
    evidence = []
    for sample in samples:
        x, y = normalize(sample["point"])
        position = (int((x - left) / (right - left) * image.width),
                    int((y - top) / (bottom - top) * image.height))
        within = all(0 <= pixel < edge for pixel, edge in zip(position, image.size))
        alpha = image.getpixel(position) if within else 0
        matched = alpha >= 240 if sample["opacity"] == "opaque" else alpha <= 15
        evidence.append({"point": sample["point"], "expected": sample["opacity"], "alpha": alpha, "matched": matched})
    return evidence


def match_targets(expected, actual, size, deck_size, load_media):
    scale = min(deck_size[0] / size[0], deck_size[1] / size[1])
    offsets = [(deck_size[axis] - size[axis] * scale) / 2 for axis in (0, 1)]

    def normalize(points):
        return tuple((offsets[axis % 2] + value * scale) / deck_size[axis % 2] for axis, value in enumerate(points))

    scores = []
    for index, target in enumerate(expected):
        normalized = normalize(target["bounds"])
        for candidate_index, item in enumerate(actual):
            overlap = intersection_over_union(normalized, item.get("inkBounds", item["bounds"]))
            delta = color_delta(target["fill"], item["fill"])
            native = target["kind"] == item["kind"] and (not target["fill"] or delta is not None and delta <= 30)
            if overlap >= .48:
                mask = alpha_evidence(target, item, normalize, load_media)
                cutout = not target.get("alphaSamples") or mask is not None and all(point["matched"] for point in mask)
                scores.append((native and cutout, overlap, index, candidate_index, delta, mask))
    matched, used = {}, set()
    for native, overlap, index, candidate_index, delta, mask in sorted(scores, key=lambda row: row[:4], reverse=True):
        if index not in matched and candidate_index not in used:
            item = actual[candidate_index]
            matched[index] = {"object": item["name"], "type": item["kind"], "fill": item["fill"], "bounds": item["bounds"],
                              "fillError": delta, "boundsIoU": round(overlap, 3), "meetsTarget": native,
                              "independentlyMovable": item["independentlyMovable"],
                              "colorProperty": item.get("colorProperty")}
            if mask is not None:
                matched[index]["alphaSamples"] = mask
            if "inkBounds" in item:
                matched[index]["inkBounds"] = item["inkBounds"]
            for metadata in ("editableChild", "groupParts", "parentGroup"):
                if metadata in item:
                    matched[index][metadata] = item[metadata]
            used.add(candidate_index)
    return [{"target": target["name"], "match": matched.get(index)} for index, target in enumerate(expected)]


def plain(text):
    return re.sub(r"\s+", " ", text).strip().lower()


def exact_text(text):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", text)).strip()


@lru_cache(maxsize=32)
def measurement_font(font_name, bold, italic):
    names = {"arial": "arial", "aptos": "aptos", "calibri": "calibri", "georgia": "georgia",
             "courier new": "cour", "times new roman": "times"}
    stem = names.get((font_name or "Arial").lower(), "arial")
    suffixes = ("z", "b", "i") if stem == "georgia" else ("bi", "bd", "i")
    suffix = suffixes[0] if bold and italic else suffixes[1] if bold else suffixes[2] if italic else ""
    try:
        return ImageFont.truetype(str(Path("C:/Windows/Fonts") / (stem + suffix + ".ttf")), 100)
    except OSError:
        return ImageFont.load_default(100)


def text_geometry(item, name, bounds, size):
    found = []
    left, top, right, bottom = bounds
    y = top
    for paragraph in item.findall(".//a:p", NS):
        runs = []
        for run in paragraph.findall("a:r", NS):
            letters = find(run, "a:t")
            if letters is None or not letters.text:
                continue
            props = find(run, "a:rPr")
            font = find(props, "a:latin")
            family = font.get("typeface") if font is not None else None
            bold = props is not None and props.get("b") in ("1", "true")
            italic = props is not None and props.get("i") in ("1", "true")
            emu = int(props.get("sz", 1200) if props is not None else 1200) * 127
            width = measurement_font(family, bold, italic).getlength(letters.text) / 100
            runs.append({"text": letters.text, "fill": solid(props), "bold": bold, "italic": italic, "font": family,
                         "height": emu / size[1], "width": width * emu / size[0], "emWidth": emu / size[0]})
        if not runs:
            continue
        height = max(run["height"] for run in runs)
        width = sum(run["width"] for run in runs)
        properties = find(paragraph, "a:pPr")
        alignment = properties.get("algn") if properties is not None else None
        x = left + max(0, right - left - width) * (1 if alignment == "r" else .5 if alignment == "ctr" else 0)
        for run in runs:
            run["bounds"] = (x, y, x + run["width"], y + height)
            x += run["width"]
        found.append({"object": name, "text": exact_text("".join(run["text"] for run in runs)),
                      "bounds": (left, y, right, min(bottom, y + height)), "runs": runs,
                      "cell": tag(item) == "tc"})
        y += height
    return found


def text_region_evidence(target, actual, source_size, deck_size):
    scale = min(deck_size[0] / source_size[0], deck_size[1] / source_size[1])
    offsets = [(deck_size[axis] - source_size[axis] * scale) / 2 for axis in (0, 1)]
    words = exact_text(target["text"])
    bounds = [(offsets[i % 2] + value * scale) / deck_size[i % 2] for i, value in enumerate(target["bounds"])]
    w, h = bounds[2] - bounds[0], bounds[3] - bounds[1]
    x_per_px, y_per_px = scale / deck_size[0], scale / deck_size[1]
    acceptable_x, acceptable_y = max(w * .27, 12 * x_per_px), max(h * .87, 14 * y_per_px)
    exact_pattern = re.compile(r"(?<!\w)" + re.escape(words) + r"(?!\w)")
    exact = any(exact_pattern.search(line["text"]) for line in actual)
    same_line = any(words == line["text"] for line in actual)
    hits = []
    for line in actual:
        for run in line["runs"]:
            normalized = re.sub(r"\s+", " ", unicodedata.normalize("NFC", run["text"]))
            font = measurement_font(run["font"], run["bold"], run["italic"])
            for found in exact_pattern.finditer(normalized):
                left = run["bounds"][0] + font.getlength(normalized[:found.start()]) * run["emWidth"] / 100
                right = run["bounds"][0] + font.getlength(normalized[:found.end()]) * run["emWidth"] / 100
                exported = (left, run["bounds"][1], right, run["bounds"][3])
                dx = abs(left - bounds[0])
                dy = abs(exported[1] - bounds[1])
                placed = dx <= acceptable_x and dy <= acceptable_y
                fill_delta = color_delta(target["fill"], run["fill"])
                hits.append({"object": line["object"], "sourceBounds": target["bounds"], "exportBounds": exported,
                             "offsetPx": [round(dx / x_per_px, 2), round(dy / y_per_px, 2)],
                             "sourceWidthPx": round(w / x_per_px, 2), "estimatedWidthPx": round((right - left) / x_per_px, 2),
                             "positionMatch": placed, "sameLine": line["text"] == words,
                             "fillError": fill_delta, "fillMatch": fill_delta is not None and fill_delta <= 36,
                             "boldMatch": target["bold"] == run["bold"], "italicMatch": target["italic"] == run["italic"],
                             "font": run["font"], "sourceFont": target["font"]})
    match = min(hits, key=lambda hit: (not hit["positionMatch"], not hit["sameLine"], sum(hit["offsetPx"])), default=None)
    near = [line["text"] for line in actual if abs(line["bounds"][1] - bounds[1]) <= acceptable_y
            and line["bounds"][0] < bounds[2] + acceptable_x and line["bounds"][2] > bounds[0] - acceptable_x]
    return {"text": target["text"], "expectedSeparateLine": target["separate"], "exact": exact,
            "separateLine": same_line, "bestMatch": match, "nearbyExportedText": near}


def slide_media(deck, part):
    directory, filename = posixpath.split(part)
    relationship_path = f"{directory}/_rels/{filename}.rels"
    relationships = ET.fromstring(deck.read(relationship_path)) if relationship_path in deck.namelist() else []
    paths = {node.get("Id"): node.get("Target") for node in relationships if node.get("Type", "").endswith("/image")}

    def load(asset_id):
        target = paths.get(asset_id)
        if not target:
            return None
        path = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(directory, target))
        try:
            with Image.open(BytesIO(deck.read(path))) as picture:
                return picture.convert("RGBA").getchannel("A")
        except (KeyError, OSError):
            return None

    return load


def inspect_pptx(path, fixture):
    with zipfile.ZipFile(path) as deck:
        ppt = ET.fromstring(deck.read("ppt/presentation.xml"))
        size = numeric_pair(find(ppt, "p:sldSz"), "cx", "cy")
        parts = sorted((name for name in deck.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)),
                       key=lambda name: int(re.search(r"(\d+)\.xml$", name)[1]))
        pages = []
        for part, targets in zip(parts, fixture["pages"]):
            page = inspect_shapes(ET.fromstring(deck.read(part)), size)
            page["objectTargets"] = match_targets(targets["objects"], page.pop("candidates"), targets["size"], size, slide_media(deck, part))
            all_text = plain(" ".join(page.pop("text")))
            page["textTargets"] = {label: plain(label) in all_text for label in targets["text"]}
            editable = page.pop("textObjects")
            if targets.get("textGeometry"):
                page["textGeometry"] = [text_region_evidence(target, editable, targets["size"], size)
                                        for target in targets["textGeometry"]]
            pages.append(page)
        return {"slideCount": len(parts), "expectedSlideCount": len(fixture["pages"]), "pages": pages}


def visual_diff(source, rendered):
    with Image.open(source) as original, Image.open(rendered) as exported:
        original = original.convert("RGB")
        # PowerPoint pads pages of different aspect ratios within one source PDF.
        expected_ratio = original.width / original.height
        rendered_ratio = exported.width / exported.height
        if rendered_ratio > expected_ratio + .005:
            width = int(exported.height * expected_ratio)
            x = (exported.width - width) // 2
            exported = exported.crop((x, 0, x + width, exported.height))
        elif rendered_ratio < expected_ratio - .005:
            height = int(exported.width / expected_ratio)
            y = (exported.height - height) // 2
            exported = exported.crop((0, y, exported.width, y + height))
        scaled = exported.convert("RGB").resize(original.size, Image.Resampling.LANCZOS)
        diff = ImageChops.difference(original, scaled)
        pixel_count = original.width * original.height
        return {"meanRgbError": round(sum(ImageStat.Stat(diff).mean) / 3, 3),
                "channelsWithin10": round(sum(sum(diff.getchannel(band).histogram()[:11]) for band in "RGB") / (3 * pixel_count), 4)}


def probe_backgrounds(job, directory):
    with zipfile.ZipFile(job["path"]) as deck:
        for index in {probe["page"] for probe in job["probes"]}:
            page = f"slide{index}.xml"
            xml = ET.fromstring(deck.read(f"ppt/slides/{page}"))
            background = find(xml, "p:cSld/p:bg/p:bgPr")
            fill = solid(background)
            blip = find(background, "a:blipFill/a:blip")
            media = None
            if blip is not None:
                relation = next((value for key, value in blip.attrib.items() if key.endswith("}embed")), None)
                rels = ET.fromstring(deck.read(f"ppt/slides/_rels/{page}.rels"))
                target = next((node.get("Target") for node in rels if node.get("Id") == relation), None)
                if target:
                    item = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("ppt/slides", target))
                    media = directory / f"{job['id']}-{index}-background{Path(item).suffix}"
                    media.write_bytes(deck.read(item))
            for probe in job["probes"]:
                if probe["page"] == index:
                    probe["backgroundFill"] = fill
                    probe["backgroundMedia"] = str(media) if media else None


def render_decks(jobs, directory):
    directory.mkdir(exist_ok=True)
    script = directory / "render-powerpoint.ps1"
    batch = directory / "render-jobs.json"
    for job in jobs:
        if job["probes"]:
            probe_backgrounds(job, directory)
        for probe in job["probes"]:
            # Ignore evidence from a prior run if the current export cannot be moved.
            for extension in (".png", ".json"):
                (directory / (probe["id"] + extension)).unlink(missing_ok=True)
    script.write_text(r'''
param([string]$JobPath,[string]$OutputDir)
$ErrorActionPreference='Stop'
$jobs=Get-Content -LiteralPath $JobPath -Raw | ConvertFrom-Json
$app=New-Object -ComObject PowerPoint.Application
foreach($job in $jobs){
  $deck=$app.Presentations.Open($job.path,-1,0,0)
  try {
    $width=$deck.PageSetup.SlideWidth
    $height=$deck.PageSetup.SlideHeight
    $scale=1600.0/[Math]::Max($width,$height)
    foreach($slide in $deck.Slides){
      $target=Join-Path $OutputDir ($job.id+'-'+$slide.SlideIndex+'.png')
      $slide.Export($target,'PNG',[int]($width*$scale),[int]($height*$scale))
    }
  } finally {$deck.Close()}
  foreach($probe in $job.probes){
    $deck=$app.Presentations.Add(0)
    try {
      $deck.PageSetup.SlideWidth=$width
      $deck.PageSetup.SlideHeight=$height
      [void]$deck.Slides.InsertFromFile($job.path,0,$probe.page,$probe.page)
      $slide=$deck.Slides.Item(1)
      if($probe.backgroundFill){
        $n=[Convert]::ToInt32($probe.backgroundFill,16)
        $slide.FollowMasterBackground=0
        $slide.Background.Fill.Solid()
        $slide.Background.Fill.ForeColor.RGB=(($n -band 255)*65536)+($n -band 65280)+(($n -shr 16) -band 255)
      } elseif($probe.backgroundMedia){
        $slide.FollowMasterBackground=0
        $slide.Background.Fill.UserPicture($probe.backgroundMedia)
      }
      $nearest=$null
      $best=[double]::PositiveInfinity
      foreach($shape in $slide.Shapes){
        if($shape.Name -ne $probe.object){continue}
        $errorScore=[Math]::Abs(($shape.Left/$width)-$probe.bounds[0]) +
          [Math]::Abs(($shape.Top/$height)-$probe.bounds[1]) +
          [Math]::Abs((($shape.Left+$shape.Width)/$width)-$probe.bounds[2]) +
          [Math]::Abs((($shape.Top+$shape.Height)/$height)-$probe.bounds[3])
        if($errorScore -lt $best){$nearest=$shape;$best=$errorScore}
      }
      if($nearest -and $best -lt 0.06){
        $x=$nearest.Left + $width*$probe.shift[0]
        $y=$nearest.Top + $height*$probe.shift[1]
        $nearest.Left=[single]$x
        $nearest.Top=[single]$y
        $moved=([Math]::Abs($nearest.Left-$x) -lt 0.1) -and ([Math]::Abs($nearest.Top-$y) -lt 0.1)
        $recolored=$null
        $childName=$null
        $highlightName=$null
        $highlightRecolored=$null
        if($probe.recolor -eq 'stroke'){
          $nearest.Line.ForeColor.RGB=65535
          $recolored=($nearest.Line.ForeColor.RGB -eq 65535)
        } elseif($probe.recolor -eq 'fill'){
          $nearest.Fill.Solid()
          $nearest.Fill.ForeColor.RGB=65535
          $recolored=($nearest.Fill.ForeColor.RGB -eq 65535)
        } elseif($probe.recolor -eq 'group-fill' -and $nearest.Type -eq 6){
          foreach($child in $nearest.GroupItems){
            if($child.Name -eq $probe.editableChild){
              $child.Fill.Solid()
              $child.Fill.ForeColor.RGB=65535
              $recolored=($child.Fill.ForeColor.RGB -eq 65535)
              $childName=$child.Name
            } elseif($child.Name -eq $probe.editableHighlight){
              $child.Fill.Solid()
              $child.Fill.ForeColor.RGB=16711935
              $highlightRecolored=($child.Fill.ForeColor.RGB -eq 16711935)
              $highlightName=$child.Name
            }
          }
        }
        $target=Join-Path $OutputDir ($probe.id+'.png')
        $slide.Export($target,'PNG',[int]($width*$scale),[int]($height*$scale))
        @{moved=$moved;recolored=$recolored;officeShapeType=[int]$nearest.Type;recoloredChild=$childName;
          recoloredHighlight=$highlightName;highlightRecolored=$highlightRecolored} | ConvertTo-Json -Compress |
          Set-Content -LiteralPath (Join-Path $OutputDir ($probe.id+'.json')) -Encoding UTF8
      }
    } finally {$deck.Saved=-1; $deck.Close()}
  }
}
[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
''', encoding="utf-8")
    batch.write_text(json.dumps(jobs), encoding="utf-8")
    subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
                    str(batch), str(directory)], check=True)


def build_probes(page, expected, page_index, fixture_id):
    by_target = {row["target"]: row["match"] for row in page["objectTargets"]}
    probes = []
    for index, probe in enumerate(expected.get("probes", []), 1):
        matched = by_target[probe["target"]]
        if not matched or not matched["independentlyMovable"]:
            continue
        size = expected["size"]
        highlight = next((part["name"] for part in matched.get("groupParts", []) if part["name"] == "Recovered enamel highlight"), None)
        probes.append({**probe, "id": f"{fixture_id}-{page_index}-probe-{index}", "page": page_index,
                       "object": matched["object"], "bounds": matched["bounds"], "sourceSize": size,
                       "sample": [value / edge for value, edge in zip(probe["sample"], size)],
                       "recolorSample": [value / edge for value, edge in zip(probe.get("recolorSample", probe["sample"]), size)],
                       "editableChild": matched.get("editableChild"),
                       "editableHighlight": highlight,
                       "recolor": matched["colorProperty"] if matched["type"] == "shape" and matched["meetsTarget"] else None})
    return probes


def vacated_region(image, probe, reference=None):
    """Compare the entire exposed mask and its 2-pixel fringe with known backing."""
    width, height = image.size
    source_width, source_height = probe["sourceSize"]
    scale = min(width / source_width, height / source_height)
    x_offset = (width - source_width * scale) / 2
    y_offset = (height - source_height * scale) / 2
    x0, y0, x1, y1 = probe["bounds"]
    pixels = (round(x0 * width), round(y0 * height), round(x1 * width) - 1, round(y1 * height) - 1)
    footprint = Image.new("L", image.size)
    if probe.get("underPolygon"):
        points = [(round(x_offset + x * scale), round(y_offset + y * scale)) for x, y in probe["underPolygon"]]
        ImageDraw.Draw(footprint).polygon(points, fill=255)
    else:
        ImageDraw.Draw(footprint).rectangle(pixels, fill=255)
    original_pixels = footprint.histogram()[255]
    dx, dy = (round(offset * edge) for offset, edge in zip(probe["shift"], image.size))
    # A move can overlap the original footprint. Exclude the destination
    # bounds and fringe so genuine moved pixels cannot count as old residue.
    destination = Image.new("L", image.size)
    ImageDraw.Draw(destination).rectangle((pixels[0] + dx, pixels[1] + dy, pixels[2] + dx, pixels[3] + dy), fill=255)
    destination = destination.filter(ImageFilter.MaxFilter(5))
    vacated = ImageChops.subtract(footprint, destination)
    coverage = vacated.histogram()[255] / max(1, original_pixels)
    region = ImageChops.subtract(footprint.filter(ImageFilter.MaxFilter(5)), destination)
    pixel_count = region.histogram()[255]
    if not pixel_count:
        return {"testedPixels": 0, "coverage": round(coverage, 4), "clean": False}

    backing = Image.new("RGB", image.size, "#" + probe["underColor"])
    if reference is not None:
        content = ImageOps.contain(reference.convert("RGB"), image.size, Image.Resampling.LANCZOS)
        backing.paste(content, (round(x_offset), round(y_offset)))
    difference = ImageChops.difference(image, backing)
    maximum = ImageChops.lighter(ImageChops.lighter(*difference.split()[:2]), difference.getchannel("B"))
    tolerance = probe.get("tolerance", 7)
    over = maximum.point([255 if value > tolerance else 0 for value in range(256)])
    bad = ImageChops.multiply(over, region).histogram()[255]
    return {"testedPixels": pixel_count, "coverage": round(coverage, 4),
            "meanRgbError": round(sum(ImageStat.Stat(difference, mask=region).mean) / 3, 3),
            "badFraction": round(bad / pixel_count, 4),
            "clean": coverage >= probe.get("underRegionMinCoverage", .30)
                     and bad / pixel_count <= probe.get("underRegionMaxBadFraction", .05)}


def read_probe(probe, renders):
    metadata = renders / (probe["id"] + ".json")
    if not metadata.exists():
        return {"target": probe["target"], "powerPointMatch": False}
    status = json.loads(metadata.read_text(encoding="utf-8-sig"))
    with Image.open(renders / (probe["id"] + ".png")) as image:
        def sample_color(coordinates):
            if any(not 0 <= point < 1 for point in coordinates):
                return None
            pixel = image.getpixel(tuple(round(value * edge) for value, edge in zip(coordinates, image.size)))
            return "".join(f"{value:02X}" for value in pixel[:3])

        image = image.convert("RGB")
        fill = sample_color(probe["sample"])
        delta = color_delta(probe["underColor"], fill)
        relocated = sample_color([a + b for a, b in zip(probe["recolorSample"], probe["shift"])]) if probe["recolor"] else None
        recolor_delta = color_delta("FFFF00", relocated)
        result = {"target": probe["target"], **status, "powerPointMatch": True, "revealedColor": fill,
                "expectedUnderColor": probe["underColor"], "underColorError": delta,
                "cleanUnderneath": delta is not None and delta <= probe.get("tolerance", 7),
                "relocatedColor": relocated, "visibleRecolor": recolor_delta is not None and recolor_delta <= 7}
        if probe.get("underReference"):
            with Image.open(ROOT / probe["underReference"]) as reference:
                result["backingRegion"] = vacated_region(image, probe, reference)
        elif probe.get("underPolygon"):
            result["backingRegion"] = vacated_region(image, probe)
        if "backingRegion" in result:
            result["cleanUnderneath"] = result["cleanUnderneath"] and result["backingRegion"]["clean"]
        if probe.get("editableHighlight"):
            highlight = sample_color([a + b for a, b in zip(probe["sample"], probe["shift"])])
            error = color_delta("FF00FF", highlight)
            result.update({"relocatedHighlightColor": highlight, "visibleHighlightRecolor": error is not None and error <= 7})
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ocr", action="store_true")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--holdback", action="store_true")
    group.add_argument("--precision", action="store_true")
    group.add_argument("--text-precision", action="store_true")
    group.add_argument("--signs", action="store_true")
    group.add_argument("--next-quality", action="store_true")
    group.add_argument("--graphics-batch", action="store_true")
    group.add_argument("--refinement", action="store_true")
    group.add_argument("--feedback", action="store_true")
    group.add_argument("--enamel-holdback", action="store_true")
    parser.add_argument("--render", action="store_true")
    parser.add_argument("--probe", action="store_true", help="Move or recolor matched objects in desktop PowerPoint")
    parser.add_argument("--require-clean-moves", action="store_true", help="Fail when a requested PowerPoint move leaves residue")
    parser.add_argument("--exports", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--renders", type=Path)
    options = parser.parse_args()
    if options.require_clean_moves and not options.probe:
        parser.error("--require-clean-moves requires --probe")
    suite = next(("-" + name.replace("_", "-") for name in ("enamel_holdback", "feedback", "refinement", "graphics_batch", "next_quality", "signs", "text_precision", "precision", "holdback")
                  if getattr(options, name)), "")
    label = suite + ("-ocr" if options.ocr or options.text_precision or options.signs or options.next_quality or options.refinement or options.enamel_holdback else "")
    downloads = options.exports or ROOT / ("exports" + label)
    renders = options.renders or downloads.with_name(downloads.name.replace("exports", "renders", 1))
    if renders == downloads:
        renders = downloads.with_name(downloads.name + "-renders")
    fixtures = json.loads((ROOT / f"manifest{suite}.json").read_text(encoding="utf-8"))
    paths = {fixture["id"]: (downloads / (fixture["id"] + ".pptx")).resolve() for fixture in fixtures}
    results, jobs = {}, []
    for fixture in fixtures:
        fixture_id = fixture["id"]
        if not paths[fixture_id].is_file():
            print(f"{fixture_id}: no export")
            results[fixture_id] = {"missing": str(paths[fixture_id])}
            continue
        try:
            result = results[fixture_id] = inspect_pptx(paths[fixture_id], fixture)
        except (KeyError, OSError, ValueError, zipfile.BadZipFile, ET.ParseError) as error:
            print(f"{fixture_id}: invalid PowerPoint export ({error})")
            results[fixture_id] = {"invalid": str(error)}
            continue
        probes = []
        for index, (page, expected) in enumerate(zip(result["pages"], fixture["pages"]), 1):
            if options.probe:
                probes.extend(build_probes(page, expected, index, fixture_id))
        jobs.append({"id": fixture_id, "path": str(paths[fixture_id]), "probes": probes})
    if options.render or options.probe:
        render_decks(jobs, renders.resolve())
    probes_by_id = {job["id"]: job["probes"] for job in jobs}
    for fixture in fixtures:
        fixture_id = fixture["id"]
        for index, (page, expected) in enumerate(zip(results[fixture_id].get("pages", []), fixture["pages"]), 1):
            if options.render or options.probe:
                page["visual"] = visual_diff(ROOT / expected["reference"], renders / f"{fixture_id}-{index}.png")
            if options.probe:
                attempts = [read_probe(probe, renders) for probe in probes_by_id[fixture_id] if probe["page"] == index]
                attempted_targets = {probe["target"] for probe in attempts}
                attempts.extend({"target": probe["target"], "powerPointMatch": False}
                                for probe in expected.get("probes", []) if probe["target"] not in attempted_targets)
                if attempts:
                    page["editProbes"] = attempts
            exact = sum(bool(item["match"] and item["match"]["meetsTarget"]) for item in page["objectTargets"])
            movable = sum(bool(item["match"] and item["match"]["meetsTarget"] and item["match"]["independentlyMovable"])
                          for item in page["objectTargets"])
            text = sum(page["textTargets"].values())
            print(f"{fixture_id} page {index}: {exact}/{len(page['objectTargets'])} object targets, "
                  f"{movable} independently movable, {text}/{len(page['textTargets'])} text targets, {page['shapeCounts']} "
                  f"{page.get('visual', '')}")
            if page.get("textGeometry"):
                targets = page["textGeometry"]
                exact = sum(item["exact"] for item in targets)
                placed = sum(bool(item["bestMatch"] and item["bestMatch"]["positionMatch"]) for item in targets)
                independent = sum(bool(item["expectedSeparateLine"] and item["bestMatch"] and item["bestMatch"]["sameLine"]
                                       and item["bestMatch"]["positionMatch"]) for item in targets)
                print(f"  strict text: {exact}/{len(targets)} exact, {placed} positioned, {independent} separate lines")
    report = options.report or ROOT / ("quality-report" + label + ".json")
    report.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"Report saved at {report}")
    if options.require_clean_moves:
        expected = sum(len(page.get("probes", [])) for fixture in fixtures for page in fixture["pages"])
        moves = [probe for result in results.values() for page in result.get("pages", [])
                 for probe in page.get("editProbes", [])]
        clean = sum(bool(probe.get("moved") and probe.get("cleanUnderneath")) for probe in moves)
        print(f"PowerPoint clean movement gate: {clean}/{expected}")
        if not expected or clean != expected or len(moves) != expected:
            raise SystemExit(1)


if __name__ == "__main__":
    main()

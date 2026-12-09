"""Numbered vector PDF annotations for review, without rendering the source."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
    RectangleObject,
    TextStringObject,
)


@dataclass(frozen=True)
class ReviewMark:
    candidate_id: str
    x: float
    y: float
    colour: tuple[float, float, float]
    description: str


@dataclass(frozen=True)
class ReviewGeometryMark:
    candidate_id: str
    number: int
    points: tuple[tuple[float, float], ...]
    colour: tuple[float, float, float]
    description: str


def annotate_page_with_panel(
    source: Path,
    page_number: int,
    output: Path,
    marks: list[ReviewGeometryMark],
    boundary: tuple[float, float, float, float],
) -> dict[str, object]:
    """Draw full candidate geometry and put numbered labels outside the review rectangle."""
    if source.resolve() == output.resolve():
        raise ValueError("output_must_not_be_source")
    reader = PdfReader(source)
    writer = PdfWriter()
    page = writer.add_page(reader.pages[page_number - 1])
    page.pop(NameObject("/Annots"), None)
    crop = page.cropbox
    left, bottom, right, top = (float(v) for v in crop)
    width, height = right - left, top - bottom
    rotation = page.rotation % 360
    if rotation not in {0, 90, 180, 270}:
        raise ValueError("unsupported_rotation")

    def pdf_point(point: tuple[float, float]) -> tuple[float, float]:
        x, y = point
        if not (0 <= x <= 1 and 0 <= y <= 1):
            raise ValueError("point_outside_page")
        if rotation == 90:
            x, y = y, 1 - x
        elif rotation == 180:
            x, y = 1 - x, 1 - y
        elif rotation == 270:
            x, y = 1 - y, x
        return left + x * width, bottom + (1 - y) * height

    font = DictionaryObject(
        {
            NameObject("/F1"): DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica-Bold"),
                }
            )
        }
    )
    resources = DictionaryObject({NameObject("/Font"): font})
    anchors: dict[str, tuple[float, float]] = {}
    for mark in marks:
        if not mark.points:
            raise ValueError("candidate_without_geometry")
        pdf_points = [pdf_point(point) for point in mark.points]
        middle = (len(pdf_points) - 1) // 2
        anchors[mark.candidate_id] = (
            (pdf_points[middle][0] + pdf_points[middle + 1][0]) / 2
            if len(pdf_points) > 1
            else pdf_points[0][0],
            (pdf_points[middle][1] + pdf_points[middle + 1][1]) / 2
            if len(pdf_points) > 1
            else pdf_points[0][1],
        )
        xs = [point[0] for point in pdf_points]
        ys = [point[1] for point in pdf_points]
        margin = 4.0
        ax, ay = min(xs) - margin, min(ys) - margin
        bx, by = max(xs) + margin, max(ys) + margin
        rgb = " ".join(f"{value:.5f}" for value in mark.colour)
        if len(pdf_points) == 1:
            x, y = pdf_points[0]
            geometry = (
                f"q 1 1 1 RG 4 w {x - ax - 3:.4f} {y - ay:.4f} m {x - ax + 3:.4f} {y - ay:.4f} l S "
                f"{x - ax:.4f} {y - ay - 3:.4f} m {x - ax:.4f} {y - ay + 3:.4f} l S "
                f"{rgb} RG 1.2 w {x - ax - 3:.4f} {y - ay:.4f} m {x - ax + 3:.4f} {y - ay:.4f} l S "
                f"{x - ax:.4f} {y - ay - 3:.4f} m {x - ax:.4f} {y - ay + 3:.4f} l S Q"
            )
        else:
            path = " ".join(
                f"{x - ax:.4f} {y - ay:.4f} {'m' if index == 0 else 'l'}"
                for index, (x, y) in enumerate(pdf_points)
            )
            geometry = f"q 1 1 1 RG 3.6 w {path} S {rgb} RG 1.4 w [4 2] 0 d {path} S Q"
        appearance = DecodedStreamObject()
        appearance.set_data(geometry.encode("ascii"))
        appearance.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Form"),
                NameObject("/BBox"): RectangleObject([0, 0, bx - ax, by - ay]),
                NameObject("/Resources"): DictionaryObject(),
            }
        )
        writer.add_annotation(
            0,
            DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Annot"),
                    NameObject("/Subtype"): NameObject("/FreeText"),
                    NameObject("/Rect"): RectangleObject([ax, ay, bx, by]),
                    NameObject("/NM"): TextStringObject(f"{mark.candidate_id}:geometry"),
                    NameObject("/Contents"): TextStringObject(mark.description),
                    NameObject("/F"): NumberObject(4),
                    NameObject("/AP"): DictionaryObject({NameObject("/N"): appearance}),
                }
            ),
        )

    x0, y0, x1, y1 = boundary
    frame_left, frame_top = pdf_point((x0, y0))
    frame_right, frame_bottom = pdf_point((x1, y1))
    panel_x = frame_right + 18
    label_width = 34.0
    slot = (frame_top - frame_bottom) / len(marks)
    label_height = min(10.0, slot - 1.5)
    if panel_x + label_width > right or label_height < 5:
        raise ValueError("review_panel_does_not_fit")
    ordered = sorted(marks, key=lambda mark: (-anchors[mark.candidate_id][1], mark.number))
    label_rectangles: list[list[float]] = []
    for index, mark in enumerate(ordered):
        anchor_x, anchor_y = anchors[mark.candidate_id]
        label_y = frame_top - (index + 0.5) * slot - label_height / 2
        rect = [panel_x, label_y, panel_x + label_width, label_y + label_height]
        label_rectangles.append(rect)
        ax, ay = min(anchor_x, rect[0]), min(anchor_y, rect[1])
        bx, by = max(anchor_x, rect[2]), max(anchor_y, rect[3])
        rgb = " ".join(f"{value:.5f}" for value in mark.colour)
        label_left, label_bottom = rect[0] - ax, rect[1] - ay
        appearance = DecodedStreamObject()
        white_box = (
            f"1 1 1 rg {label_left:.4f} {label_bottom:.4f} "
            f"{label_width:.4f} {label_height:.4f} re f "
        )
        coloured_box = (
            f"{rgb} RG 0.8 w {label_left:.4f} {label_bottom:.4f} "
            f"{label_width:.4f} {label_height:.4f} re S "
        )
        appearance.set_data(
            (
                f"q {rgb} RG 0.55 w {anchor_x - ax:.4f} {anchor_y - ay:.4f} m "
                f"{label_left:.4f} {label_bottom + label_height / 2:.4f} l S "
                f"{white_box}{coloured_box}"
                f"0 0 0 rg BT /F1 {max(4.5, label_height - 3):.2f} Tf "
                f"{label_left + 2:.4f} {label_bottom + 1.5:.4f} Td ({mark.number:04d}) Tj ET Q"
            ).encode("ascii")
        )
        appearance.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Form"),
                NameObject("/BBox"): RectangleObject([0, 0, bx - ax, by - ay]),
                NameObject("/Resources"): resources,
            }
        )
        writer.add_annotation(
            0,
            DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Annot"),
                    NameObject("/Subtype"): NameObject("/FreeText"),
                    NameObject("/Rect"): RectangleObject([ax, ay, bx, by]),
                    NameObject("/NM"): TextStringObject(mark.candidate_id),
                    NameObject("/Contents"): TextStringObject(
                        f"{mark.number:04d} | {mark.candidate_id}\n{mark.description}"
                    ),
                    NameObject("/F"): NumberObject(4),
                    NameObject("/AP"): DictionaryObject({NameObject("/N"): appearance}),
                }
            ),
        )

    frame = DecodedStreamObject()
    frame.set_data(
        f"q 0.15 0.15 0.15 RG 1.5 w 0.75 0.75 {frame_right - frame_left - 1.5:.4f} "
        f"{frame_top - frame_bottom - 1.5:.4f} re S Q".encode("ascii")
    )
    frame.update(
        {
            NameObject("/Type"): NameObject("/XObject"),
            NameObject("/Subtype"): NameObject("/Form"),
            NameObject("/BBox"): RectangleObject(
                [0, 0, frame_right - frame_left, frame_top - frame_bottom]
            ),
            NameObject("/Resources"): DictionaryObject(),
        }
    )
    writer.add_annotation(
        0,
        DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Annot"),
                NameObject("/Subtype"): NameObject("/Square"),
                NameObject("/Rect"): RectangleObject(
                    [frame_left, frame_bottom, frame_right, frame_top]
                ),
                NameObject("/NM"): TextStringObject("fragment-boundary"),
                NameObject("/Contents"): TextStringObject(""),
                NameObject("/F"): NumberObject(4),
                NameObject("/AP"): DictionaryObject({NameObject("/N"): frame}),
            }
        ),
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    writer.write(output)
    check = PdfReader(output)
    annotations = [item.get_object() for item in check.pages[0].get("/Annots", [])]
    if len(annotations) != len(marks) * 2 + 1:
        raise ValueError("annotation_count_mismatch")
    if any(not item["/AP"]["/N"].get_object().get_data() for item in annotations):
        raise ValueError("annotation_appearance_missing")
    return {
        "marks": len(marks),
        "annotations": len(annotations),
        "label_rectangles": label_rectangles,
        "panel_x_pdf": panel_x,
        "validation": "structure_and_appearance_streams_only_no_raster",
    }


def annotate_page(
    source: Path,
    page_number: int,
    output: Path,
    marks: list[ReviewMark],
) -> dict[str, object]:
    """Copy one page, add unique numbered marks and leaders; never modify source."""
    if source.resolve() == output.resolve():
        raise ValueError("output_must_not_be_source")
    reader = PdfReader(source)
    writer = PdfWriter()
    page = writer.add_page(reader.pages[page_number - 1])
    crop = page.cropbox
    left, bottom, right, top = (float(v) for v in crop)
    width, height = right - left, top - bottom
    rotation = page.rotation % 360
    if rotation not in {0, 90, 180, 270}:
        raise ValueError("unsupported_rotation")
    labels: list[tuple[float, float, float, float]] = []
    index: list[dict[str, object]] = []
    offsets = [
        (dx, dy)
        for radius in range(0, 241, 8)
        for dx, dy in (
            (radius + 4, 4),
            (-radius - 29, 4),
            (4, radius + 4),
            (4, -radius - 11),
            (radius + 4, radius + 4),
            (-radius - 29, -radius - 11),
        )
    ]
    for number, mark in enumerate(marks, 1):
        if not (0 <= mark.x <= 1 and 0 <= mark.y <= 1):
            raise ValueError("anchor_outside_page")
        x, y = mark.x, mark.y
        if rotation == 90:
            x, y = y, 1 - x
        elif rotation == 180:
            x, y = 1 - x, 1 - y
        elif rotation == 270:
            x, y = 1 - y, x
        x, y = left + x * width, bottom + (1 - y) * height
        position = None
        for dx, dy in offsets:
            candidate = (x + dx, y + dy, x + dx + 25, y + dy + 7)
            a, b, c, d = candidate
            if not (left <= a < c <= right and bottom <= b < d <= top):
                continue
            if not any(a < r and c > start and b < t and d > z for start, z, r, t in labels):
                position = candidate
                break
        if position is None:
            raise ValueError("no_nonoverlapping_label_position")
        labels.append(position)
        lx, ly, rx, ty = position
        ax, ay = min(x - 2, lx), min(y - 2, ly)
        bx, by = max(x + 2, rx), max(y + 2, ty)
        rgb = " ".join(f"{v:.5f}" for v in mark.colour)
        appearance = DecodedStreamObject()
        commands = (
            f"q {rgb} RG 0.4 w {x - ax:.4f} {y - ay:.4f} m "
            f"{lx - ax:.4f} {ly - ay + 3:.4f} l S "
            f"{rgb} rg {x - ax - 1.5:.4f} {y - ay - 1.5:.4f} 3 3 re f "
            f"1 1 1 rg {lx - ax:.4f} {ly - ay:.4f} 25 7 re f "
            f"{rgb} rg BT /F1 5 Tf {lx - ax + 1:.4f} {ly - ay + 1:.4f} Td ({number:04d}) Tj ET Q"
        )
        appearance.set_data(commands.encode("ascii"))
        appearance.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Form"),
                NameObject("/BBox"): RectangleObject([0, 0, bx - ax, by - ay]),
                NameObject("/Resources"): DictionaryObject(
                    {
                        NameObject("/Font"): DictionaryObject(
                            {
                                NameObject("/F1"): DictionaryObject(
                                    {
                                        NameObject("/Type"): NameObject("/Font"),
                                        NameObject("/Subtype"): NameObject("/Type1"),
                                        NameObject("/BaseFont"): NameObject("/Helvetica"),
                                    }
                                ),
                            }
                        )
                    }
                ),
            }
        )
        writer.add_annotation(
            0,
            DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Annot"),
                    NameObject("/Subtype"): NameObject("/FreeText"),
                    NameObject("/Rect"): RectangleObject([ax, ay, bx, by]),
                    NameObject("/NM"): TextStringObject(mark.candidate_id),
                    NameObject("/Contents"): TextStringObject(
                        f"{number:04d} | {mark.candidate_id}\n{mark.description}"
                    ),
                    NameObject("/DA"): TextStringObject(f"/F1 5 Tf {rgb} rg"),
                    NameObject("/C"): ArrayObject([FloatObject(v) for v in mark.colour]),
                    NameObject("/F"): NumberObject(4),
                    NameObject("/AP"): DictionaryObject({NameObject("/N"): appearance}),
                }
            ),
        )
        index.append(
            {
                "number": number,
                "id": mark.candidate_id,
                "anchor_pdf": [x, y],
                "label_rect_pdf": position,
            }
        )
    output.parent.mkdir(parents=True, exist_ok=True)
    writer.write(output)
    check = PdfReader(output)
    annotations = [a.get_object() for a in check.pages[0].get("/Annots", [])]
    named = {str(a.get("/NM")): a for a in annotations if a.get("/NM")}
    for mark in marks:
        annotation = named[mark.candidate_id]
        if not annotation["/AP"]["/N"].get_object().get_data():
            raise ValueError("annotation_appearance_missing")
    return {
        "marks": len(marks),
        "index": index,
        "label_overlap_count": 0,
        "validation": "structure_and_appearance_streams_only_no_raster",
    }

"""Read PDF painted paths as audit candidates, never as calibrated measurements.

Clipping, transparency and unsupported colour spaces remain explicit review limitations.
No rendering, image decoding, curve flattening or semantic class assignment is performed.
"""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import cast

from pypdf import PdfReader
from pypdf.generic import ContentStream, DictionaryObject, StreamObject

from .discovery.pdf import IDENTITY, Matrix, matrix, multiply


@dataclass
class _State:
    ctm: Matrix = IDENTITY
    colour_space: str = "DeviceGray"
    colour: tuple[float, ...] = (0,)
    width: float = 1
    dash: str = "[] 0"
    clipped: bool = False
    extended_state: bool = False


def painted_paths(path: Path, page_number: int) -> dict[str, object]:
    """Return transformed paths, including curves, with stable operator references."""
    reader = PdfReader(path)
    page = reader.pages[page_number - 1]
    box = page.cropbox
    rotation = page.rotation % 360
    if rotation not in (0, 90, 180, 270):
        raise ValueError("unsupported_page_rotation")
    records: list[dict[str, object]] = []
    skipped: Counter[str] = Counter()

    def point(x: float, y: float, ctm: Matrix) -> list[float]:
        a, b, c, d, e, f = ctm
        px = (a * x + c * y + e - float(box.left)) / float(box.width)
        py = 1 - (b * x + d * y + f - float(box.bottom)) / float(box.height)
        if rotation == 90:
            px, py = 1 - py, px
        elif rotation == 180:
            px, py = 1 - px, 1 - py
        elif rotation == 270:
            px, py = py, 1 - px
        return [px, py]

    def walk(
        stream: StreamObject,
        resources: DictionaryObject,
        initial: _State,
        scope: str,
        ancestors: frozenset[int],
    ) -> None:
        if id(stream) in ancestors or len(ancestors) > 20:
            raise ValueError("cyclic_or_deep_form")
        ancestors = ancestors | {id(stream)}
        state = deepcopy(initial)
        stack: list[_State] = []
        commands: list[dict[str, object]] = []
        pending_clip = False
        for index, (args, op) in enumerate(ContentStream(stream, reader).operations):
            ref = f"{scope}:op{index}"
            if op == b"q":
                stack.append(deepcopy(state))
            elif op == b"Q":
                if not stack:
                    raise ValueError("unbalanced_graphics_state")
                state = stack.pop()
            elif op == b"cm":
                state.ctm = multiply(matrix(args), state.ctm)
            elif op == b"w":
                state.width = float(args[0])
            elif op == b"d":
                state.dash = str(args)
            elif op in (b"G", b"RG", b"K"):
                state.colour_space = {b"G": "DeviceGray", b"RG": "DeviceRGB", b"K": "DeviceCMYK"}[
                    op
                ]
                state.colour = tuple(float(v) for v in args)
            elif op == b"CS":
                state.colour_space = str(args[0])
                state.colour = ()
            elif op in (b"SC", b"SCN"):
                try:
                    state.colour = tuple(float(v) for v in args)
                except (ValueError, TypeError):
                    state.colour = ()
                    skipped["pattern_colour"] += 1
            elif op == b"gs":
                state.extended_state = True
                ext = resources.get("/ExtGState", DictionaryObject()).get_object()
                settings = ext[args[0]].get_object()
                if "/LW" in settings:
                    state.width = float(settings["/LW"])
                if "/D" in settings:
                    state.dash = str(settings["/D"])
                skipped["extended_graphics_state_not_resolved"] += 1
            elif op == b"Tr" and int(args[0]) >= 4:
                state.clipped = True
            elif op in (b"m", b"l", b"c", b"v", b"y"):
                coords = [float(v) for v in args]
                commands.append(
                    {
                        "op": op.decode(),
                        "points": [
                            point(coords[i], coords[i + 1], state.ctm)
                            for i in range(0, len(coords), 2)
                        ],
                    }
                )
            elif op == b"re":
                x, y, w, h = [float(v) for v in args]
                corners = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
                commands.extend(
                    {"op": "m" if i == 0 else "l", "points": [point(px, py, state.ctm)]}
                    for i, (px, py) in enumerate(corners)
                )
                commands.append({"op": "h", "points": []})
            elif op == b"h":
                commands.append({"op": "h", "points": []})
            elif op in (b"W", b"W*"):
                pending_clip = True
            elif op in (b"S", b"s", b"B", b"B*", b"b", b"b*", b"f", b"F", b"f*", b"n"):
                if op != b"n" and commands:
                    records.append(
                        {
                            "id": ref,
                            "commands": commands,
                            "paint": op.decode(),
                            "stroked": op in (b"S", b"s", b"B", b"B*", b"b", b"b*"),
                            "stroke_colour_space": state.colour_space,
                            "stroke_colour": state.colour,
                            "stroke_width_user_units": state.width,
                            "paint_ctm": state.ctm,
                            "dash": state.dash,
                            "clipping_unresolved": state.clipped or pending_clip,
                            "extended_state_unresolved": state.extended_state,
                        }
                    )
                if pending_clip:
                    state.clipped = True
                pending_clip = False
                commands = []
            elif op == b"Do":
                objects = resources.get("/XObject", DictionaryObject()).get_object()
                form = objects[args[0]].get_object()
                if form.get("/Subtype") != "/Form":
                    skipped["non_form_xobject"] += 1
                    continue
                child = deepcopy(state)
                child.ctm = multiply(matrix(form.get("/Matrix", list(IDENTITY))), child.ctm)
                child.clipped = True  # Form BBox clips; do not claim visible extents.
                child_resources = cast(
                    DictionaryObject, form.get("/Resources", resources).get_object()
                )
                walk(form, child_resources, child, ref, ancestors)
            elif op in (b"sh", b"INLINE IMAGE"):
                skipped[op.decode()] += 1

    contents = page.get_contents()
    if contents is not None:
        walk(
            contents,
            cast(DictionaryObject, page["/Resources"]),
            _State(),
            f"p{page_number}",
            frozenset(),
        )
    return {
        "page_number": page_number,
        "rotation": rotation,
        "cropbox": list(box),
        "coordinate_system": "normalized_rotated_cropbox_top_left",
        "paths": records,
        "skipped": dict(skipped),
        "limitations": [
            "clipping_not_applied",
            "transparency_not_resolved",
            "fill_colours_not_extracted",
            "no_semantic_assignment",
        ],
    }

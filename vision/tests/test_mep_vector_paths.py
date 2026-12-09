"""Synthetic coordinate and graphics-state tests; no customer drawings."""

from pathlib import Path

import pytest
from pypdf import PdfWriter
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
)

from quantor_vision.mep.vector_paths import painted_paths


@pytest.mark.parametrize(
    "rotation,expected", [(0, [0.2, 0.8]), (90, [0.2, 0.2]), (180, [0.8, 0.2]), (270, [0.8, 0.8])]
)
def test_form_transform_colour_restore_and_source_unchanged(
    tmp_path: Path, rotation: int, expected: list[float]
) -> None:
    writer = PdfWriter()
    page = writer.add_blank_page(100, 100)
    page[NameObject("/Rotate")] = NumberObject(rotation)
    form = DecodedStreamObject()
    form.set_data(b"0 0 m 10 0 l S")
    form[NameObject("/Subtype")] = NameObject("/Form")
    form[NameObject("/BBox")] = ArrayObject([NumberObject(v) for v in [0, 0, 20, 20]])
    form[NameObject("/Matrix")] = ArrayObject([FloatObject(v) for v in [1, 0, 0, 1, 5, 5]])
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/XObject"): DictionaryObject({NameObject("/F"): form}),
        }
    )
    stream = DecodedStreamObject()
    stream.set_data(b"q 2 0 0 2 10 10 cm 1 0 0 RG /F Do Q 0 0 m 1 1 l S")
    page[NameObject("/Contents")] = stream
    path = tmp_path / "synthetic.pdf"
    writer.write(path)
    before = path.read_bytes()
    result = painted_paths(path, 1)
    paths = result["paths"]
    assert isinstance(paths, list)
    assert paths[0]["commands"][0]["points"][0] == pytest.approx(expected)
    assert paths[0]["stroke_colour"] == (1, 0, 0)
    assert paths[0]["clipping_unresolved"]
    assert paths[1]["stroke_colour"] == (0,)
    assert not paths[1]["clipping_unresolved"]
    assert path.read_bytes() == before


def test_clip_curves_and_fill_are_not_silently_routes(tmp_path: Path) -> None:
    writer = PdfWriter()
    page = writer.add_blank_page(100, 100)
    page[NameObject("/Resources")] = DictionaryObject()
    stream = DecodedStreamObject()
    stream.set_data(b"0 0 50 50 re W n 1 2 m 3 4 5 6 7 8 c S 10 10 5 5 re f")
    page[NameObject("/Contents")] = stream
    path = tmp_path / "curves.pdf"
    writer.write(path)
    result = painted_paths(path, 1)
    paths = result["paths"]
    assert isinstance(paths, list)
    assert len(paths) == 2
    assert paths[0]["commands"][1]["op"] == "c"
    assert paths[0]["clipping_unresolved"]
    assert not paths[1]["stroked"]

"""Review decisions and vector annotation checks on synthetic inputs only."""

import csv
import io
from copy import deepcopy
from pathlib import Path

import pytest
from pypdf import PdfReader, PdfWriter

from quantor_vision.mep.review_decisions import (
    decisions_csv,
    import_decisions,
    import_scope_decisions,
    records,
)
from quantor_vision.mep.review_pdf import (
    ReviewGeometryMark,
    ReviewMark,
    annotate_page,
    annotate_page_with_panel,
)


def baseline() -> dict[str, object]:
    return {
        "input_mode": "MODEL_EXTRACTED",
        "graph_id": "synthetic",
        "source_availability": [],
        "elements": [
            {
                "id": "e1",
                "kind": "text",
                "class_key": "label_mark",
                "system_key": None,
                "text": "synthetic",
                "geometry": {"kind": "point", "point": [0.1, 0.2]},
                "attributes": [],
                "confidence": None,
                "sheet_id": "s1",
                "provenance": "deterministic_extracted",
                "status": "extraction_inferred",
                "review": "unreviewed",
                "sources": [
                    {"source_type": "pdf_text_layer", "ref_id": "span-1", "tool_id": "extractor"}
                ],
            }
        ],
    }


def filled(graph: dict[str, object], decision: str, correction: str = "") -> str:
    reader = csv.DictReader(io.StringIO(decisions_csv(graph)))
    rows = list(reader)
    rows[0].update(decision=decision, corrected_value=correction, note="synthetic review")
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=reader.fieldnames or [])
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


@pytest.mark.parametrize(
    "decision,review", [("ok", "confirmed"), ("reject", "rejected"), ("ambiguous", "ambiguous")]
)
def test_explicit_decisions_preserve_original(decision: str, review: str) -> None:
    graph = baseline()
    before = deepcopy(graph)
    result = import_decisions(
        graph, filled(graph, decision), reviewer_id="synthetic", reviewed_at="2000-01-01T00:00:00Z"
    )
    e = records(result["elements"])[0]
    assert e["review"] == review
    assert e["original"]
    assert e["review_history"]
    assert result["input_mode"] == "HYBRID_REVIEWED"
    assert graph == before


def test_correction_is_auditable() -> None:
    graph = baseline()
    result = import_decisions(
        graph,
        filled(graph, "fix", '{"geometry":{"kind":"point","point":[0.3,0.4]}}'),
        reviewer_id="synthetic",
        reviewed_at="2000-01-01T00:00:00Z",
    )
    e = records(result["elements"])[0]
    assert [r["action"] for r in records(e["review_history"])] == ["correct_geometry", "confirm"]


def test_blank_duplicate_and_modified_proposals_rejected() -> None:
    graph = baseline()
    for data in [
        decisions_csv(graph),
        filled(graph, "ok").replace("synthetic,", "tampered,"),
        filled(graph, "ok") + filled(graph, "ok").splitlines()[1] + "\n",
    ]:
        with pytest.raises(ValueError):
            import_decisions(
                graph, data, reviewer_id="synthetic", reviewed_at="2000-01-01T00:00:00Z"
            )


def test_system_correction_updates_attribute_and_history() -> None:
    graph = baseline()
    e = records(graph["elements"])[0]
    e["system_key"] = "s1"
    e["attributes"] = [{"key": "system", "value": "s1", "status": "observed"}]
    result = import_decisions(
        graph,
        filled(graph, "fix", '{"system_key":"s2"}'),
        reviewer_id="synthetic",
        reviewed_at="2000-01-01T00:00:00Z",
    )
    changed = records(result["elements"])[0]
    assert records(changed["attributes"])[0]["value"] == "s2"
    assert "correct_attributes" in [r["action"] for r in records(changed["review_history"])]


def test_pdf_annotations_leave_original_contents_intact(tmp_path: Path) -> None:
    writer = PdfWriter()
    writer.add_blank_page(200, 200)
    source = tmp_path / "input.pdf"
    writer.write(source)
    before = source.read_bytes()
    output = tmp_path / "review.pdf"
    marks = [ReviewMark(f"c{i}", 0.5, 0.5, (0, 0, 1), "synthetic") for i in range(5)]
    result = annotate_page(source, 1, output, marks)
    assert source.read_bytes() == before
    annotations = PdfReader(output).pages[0]["/Annots"]
    assert isinstance(annotations, list)
    assert len(annotations) == 5
    assert result["label_overlap_count"] == 0
    rectangles = []
    for row in records(result["index"]):
        rect = row["label_rect_pdf"]
        assert isinstance(rect, tuple)
        rectangles.append(rect)
    assert len(set(rectangles)) == 5
    for a in annotations:
        ap = a.get_object()["/AP"]["/N"].get_object()
        assert ap["/Subtype"] == "/Form"
        assert b" Tj" in ap.get_data()


def test_scope_preserves_every_outside_candidate() -> None:
    graph = baseline()
    outside = deepcopy(records(graph["elements"])[0])
    outside["id"] = "outside"
    graph["elements"] = [*records(graph["elements"]), outside]
    scope = baseline()
    result = import_scope_decisions(
        graph,
        filled(scope, "ok"),
        candidate_ids=["e1"],
        reviewer_id="synthetic",
        reviewed_at="2000-01-01T00:00:00Z",
    )
    assert records(result["elements"])[1] == outside
    assert records(result["elements"])[0]["review"] == "confirmed"


def test_panel_labels_are_outside_boundary_and_geometry_is_highlighted(tmp_path: Path) -> None:
    writer = PdfWriter()
    writer.add_blank_page(600, 800)
    source = tmp_path / "input.pdf"
    writer.write(source)
    output = tmp_path / "review.pdf"
    marks = [
        ReviewGeometryMark("text", 1, ((0.2, 0.3),), (0.2, 0.1, 0.7), "text"),
        ReviewGeometryMark("route", 2, ((0.2, 0.4), (0.3, 0.45), (0.4, 0.5)), (0, 0, 1), "route"),
    ]
    result = annotate_page_with_panel(source, 1, output, marks, (0.1, 0.2, 0.45, 0.7))
    assert result["marks"] == 2
    assert result["annotations"] == 5
    rectangles = result["label_rectangles"]
    assert isinstance(rectangles, list)
    assert all(isinstance(rect, list) and rect[0] > 0.45 * 600 for rect in rectangles)
    assert rectangles[0][3] <= rectangles[1][1] or rectangles[1][3] <= rectangles[0][1]
    raw_annotations = PdfReader(output).pages[0]["/Annots"]
    assert isinstance(raw_annotations, list)
    annotations = [item.get_object() for item in raw_annotations]
    route = next(item for item in annotations if item["/NM"] == "route:geometry")
    stream = route["/AP"]["/N"].get_object().get_data()
    assert b"[4 2] 0 d" in stream
    assert stream.count(b" l") >= 4

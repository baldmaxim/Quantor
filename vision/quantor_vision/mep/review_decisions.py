"""Explicit human CSV decisions, with immutable automatic predictions.

The caller validates the returned payload with the frozen MEP contract validators.
No reviewer identity, timestamp or decision is inferred by this adapter.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from copy import deepcopy
from datetime import datetime
from typing import cast

COLUMNS = (
    "id",
    "class_id",
    "proposed_system",
    "proposed_value",
    "decision",
    "corrected_value",
    "note",
)
CORRECTIONS = {
    "class_key": "correct_class",
    "system_key": "correct_system",
    "geometry": "correct_geometry",
    "attributes": "correct_attributes",
    "text": "confirm",
}


def record(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ValueError("expected_object")
    return cast(dict[str, object], value)


def records(value: object) -> list[dict[str, object]]:
    if not isinstance(value, list):
        raise ValueError("expected_array")
    return [record(item) for item in value]


def proposed_value(element: dict[str, object]) -> str:
    if element.get("kind") == "text":
        return str(element.get("text") or "")
    return json.dumps(element.get("attributes", []), ensure_ascii=False, sort_keys=True)


def decisions_csv(graph: dict[str, object]) -> str:
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=COLUMNS)
    writer.writeheader()
    for element in records(graph["elements"]):
        writer.writerow(
            {
                "id": element["id"],
                "class_id": element.get("class_key") or "",
                "proposed_system": element.get("system_key") or "",
                "proposed_value": proposed_value(element),
                "decision": "",
                "corrected_value": "",
                "note": "",
            }
        )
    return output.getvalue()


def import_decisions(
    graph: dict[str, object],
    csv_text: str,
    *,
    reviewer_id: str,
    reviewed_at: str,
) -> dict[str, object]:
    """Import once from a MODEL_EXTRACTED baseline; blank rows remain unreviewed.

    fix uses a JSON object in corrected_value, with explicit contract field names.
    Incomplete, duplicate, unknown and modified proposal rows fail closed.
    """
    if graph.get("input_mode") != "MODEL_EXTRACTED":
        raise ValueError("requires_immutable_model_extracted_baseline")
    if not re.fullmatch(r"[A-Za-z0-9._:\-]{1,128}", reviewer_id):
        raise ValueError("invalid_reviewer_id")
    if datetime.fromisoformat(reviewed_at.replace("Z", "+00:00")).utcoffset() is None:
        raise ValueError("review_time_requires_timezone")
    result = deepcopy(graph)
    elements = {str(e["id"]): e for e in records(result["elements"])}
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff"), newline=""))
    if tuple(reader.fieldnames or ()) != COLUMNS:
        raise ValueError("unexpected_csv_columns")
    digest = hashlib.sha256(csv_text.encode("utf-8")).hexdigest()
    seen: set[str] = set()
    touched_sheets: set[str] = set()
    for row in reader:
        if None in row or any(v is None for v in row.values()):
            raise ValueError("malformed_csv_row")
        key = row["id"]
        if key in seen or key not in elements:
            raise ValueError("duplicate_or_unknown_id")
        seen.add(key)
        e = elements[key]
        if (
            row["class_id"] != (e.get("class_key") or "")
            or row["proposed_system"] != (e.get("system_key") or "")
            or row["proposed_value"] != proposed_value(e)
        ):
            raise ValueError("proposal_was_modified")
        decision = row["decision"].strip()
        if not decision:
            if row["corrected_value"].strip() or row["note"].strip():
                raise ValueError("decision_missing")
            continue
        if decision not in {"ok", "fix", "reject", "ambiguous"}:
            raise ValueError("invalid_decision")
        if decision != "fix" and row["corrected_value"].strip():
            raise ValueError("correction_without_fix")
        if decision in {"fix", "ambiguous"} and not row["note"].strip():
            raise ValueError("reason_required")
        if len(row["note"]) > 900:
            raise ValueError("note_too_long")
        sources = records(e["sources"])
        tool_id = next((s.get("tool_id") for s in sources if s.get("tool_id")), None)
        if tool_id is None or e.get("original") or e.get("review_history"):
            raise ValueError("invalid_automatic_baseline")
        e["original"] = {
            k: deepcopy(e.get(k))
            for k in (
                "provenance",
                "class_key",
                "system_key",
                "geometry",
                "attributes",
                "confidence",
                "sources",
            )
        }
        record(e["original"])["tool_id"] = tool_id
        actions: list[str] = []
        if decision == "fix":
            edits = record(json.loads(row["corrected_value"]))
            if not edits or set(edits) - CORRECTIONS.keys():
                raise ValueError("invalid_correction_fields")
            for field, value in edits.items():
                if value != e.get(field):
                    actions.append(CORRECTIONS[field])
                    e[field] = value
            for attribute in records(e.get("attributes", [])):
                if attribute.get("key") != "system":
                    continue
                if "attributes" in edits and attribute.get("value") != e.get("system_key"):
                    raise ValueError("system_attribute_conflicts_with_system_key")
                if "system_key" in edits and attribute.get("value") != e.get("system_key"):
                    attribute.update(
                        value=e.get("system_key"), status="human_confirmed", source_element_ids=[]
                    )
                    actions.append("correct_attributes")
            if not actions:
                raise ValueError("fix_did_not_change_anything")
        if decision in {"ok", "fix"}:
            e.update(provenance="human_ground_truth", status="human_confirmed", review="confirmed")
            sources.append(
                {
                    "source_type": "human_annotation",
                    "ref_id": f"csv-{digest[:12]}-{key}",
                    "sha256": digest,
                }
            )
            e["sources"] = sources
            actions.append("confirm")
        else:
            e["review"] = "rejected" if decision == "reject" else "ambiguous"
            actions.append("reject" if decision == "reject" else "mark_ambiguous")
        e["review_history"] = [
            {
                "event_id": f"review-{digest[:12]}-{key}-{i}",
                "action": action,
                "reviewer_id": reviewer_id,
                "reviewed_at": reviewed_at,
                "note": row["note"] or None,
            }
            for i, action in enumerate(dict.fromkeys(actions))
        ]
        touched_sheets.add(str(e["sheet_id"]))
    if seen != set(elements):
        raise ValueError("missing_candidate_rows")
    if not touched_sheets:
        raise ValueError("no_human_decisions")
    availability = records(result.get("source_availability", []))
    availability = [
        a
        for a in availability
        if not (a.get("source_type") == "human_annotation" and a.get("sheet_id") in touched_sheets)
    ]
    availability.extend(
        {"source_type": "human_annotation", "sheet_id": sheet, "availability": "available"}
        for sheet in sorted(touched_sheets)
    )
    result["source_availability"] = availability
    result["input_mode"] = "HYBRID_REVIEWED"
    result["graph_id"] = f"hybrid-{digest[:24]}"
    return result


def import_scope_decisions(
    graph: dict[str, object],
    csv_text: str,
    *,
    candidate_ids: list[str],
    reviewer_id: str,
    reviewed_at: str,
) -> dict[str, object]:
    """Review an explicitly selected scope, retaining all other candidates unchanged."""
    elements = records(graph["elements"])
    wanted = set(candidate_ids)
    if not wanted or len(wanted) != len(candidate_ids):
        raise ValueError("empty_or_duplicate_scope")
    if wanted - {str(e["id"]) for e in elements}:
        raise ValueError("unknown_scope_candidate")
    scoped = deepcopy(graph)
    scoped["elements"] = [e for e in records(scoped["elements"]) if e["id"] in wanted]
    reviewed = import_decisions(
        scoped,
        csv_text,
        reviewer_id=reviewer_id,
        reviewed_at=reviewed_at,
    )
    updates = {str(e["id"]): e for e in records(reviewed["elements"])}
    reviewed["elements"] = [updates.get(str(e["id"]), deepcopy(e)) for e in elements]
    return reviewed

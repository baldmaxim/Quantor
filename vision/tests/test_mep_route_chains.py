"""Exact topology checks on synthetic paths, including ambiguous junctions."""

from quantor_vision.mep.route_chains import RoutePiece, join_endpoints


def test_reversed_piece_joins_with_lineage() -> None:
    pieces = [
        RoutePiece("a", (1, 0, 0), ((0, 0), (1, 0))),
        RoutePiece("b", (1, 0, 0), ((1, 1), (1, 0))),
    ]
    result = join_endpoints(pieces)
    assert len(result) == 1
    assert result[0].points == ((0, 0), (1, 0), (1, 1))
    assert result[0].source_ids == ("a", "b")


def test_gap_colour_and_junction_are_not_bridged() -> None:
    pieces = [
        RoutePiece("a", (1,), ((0, 0), (1, 0))),
        RoutePiece("b", (1,), ((1, 0), (2, 0))),
        RoutePiece("c", (1,), ((1, 0), (1, 1))),
        RoutePiece("d", (1,), ((2.00000000001, 0), (3, 0))),
        RoutePiece("e", (0,), ((3, 0), (4, 0))),
    ]
    assert len(join_endpoints(pieces)) == 5


def test_cycle_retains_every_edge_once_and_duplicates_stay_separate() -> None:
    pieces = [
        RoutePiece("a", (1,), ((0, 0), (1, 0))),
        RoutePiece("b", (1,), ((1, 0), (1, 1))),
        RoutePiece("c", (1,), ((1, 1), (0, 0))),
    ]
    result = join_endpoints(pieces)
    assert len(result) == 1
    assert len(result[0].source_ids) == 3
    assert result[0].points[0] == result[0].points[-1]
    assert len(join_endpoints([pieces[0], RoutePiece("duplicate", (1,), pieces[0].points)])) == 2

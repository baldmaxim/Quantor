"""Join equal-colour paths only at exactly equal endpoints, never through gaps."""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass

Point = tuple[float, float]
Colour = tuple[float, ...]


@dataclass(frozen=True)
class RoutePiece:
    source_id: str
    colour: Colour
    points: tuple[Point, ...]


@dataclass(frozen=True)
class RouteChain:
    colour: Colour
    points: tuple[Point, ...]
    source_ids: tuple[str, ...]


def join_endpoints(pieces: list[RoutePiece]) -> list[RouteChain]:
    """Stop at junctions, duplicate edges and closed input paths.

    Equality uses the original floating-point coordinates, without rounding,
    snapping or tolerance. Interior crossings and near endpoints are not joined.
    Every input piece is retained once in the returned source lineage.
    """
    if len({p.source_id for p in pieces}) != len(pieces):
        raise ValueError("duplicate_source_id")
    grouped: dict[Colour, list[RoutePiece]] = defaultdict(list)
    for piece in pieces:
        if len(piece.points) < 2:
            raise ValueError("path_needs_two_points")
        grouped[piece.colour].append(piece)
    output: list[RouteChain] = []
    for colour, group in sorted(grouped.items()):
        adjacent: dict[Point, list[int]] = defaultdict(list)
        pairs = Counter(tuple(sorted((p.points[0], p.points[-1]))) for p in group)
        blocked: set[Point] = set()
        for i, piece in enumerate(group):
            start, end = piece.points[0], piece.points[-1]
            adjacent[start].append(i)
            adjacent[end].append(i)
            if start == end or pairs[tuple(sorted((start, end)))] > 1:
                blocked.update((start, end))
        visited: set[int] = set()

        def extend(
            index: int,
            start: Point,
            *,
            visited: set[int] = visited,
            group: list[RoutePiece] = group,
            blocked: set[Point] = blocked,
            adjacent: dict[Point, list[int]] = adjacent,
            colour: Colour = colour,
        ) -> RouteChain:
            points: list[Point] = []
            sources: list[str] = []
            while index not in visited:
                piece = group[index]
                part = piece.points if piece.points[0] == start else tuple(reversed(piece.points))
                points.extend(part if not points else part[1:])
                sources.append(piece.source_id)
                visited.add(index)
                end = part[-1]
                if end in blocked or len(adjacent[end]) != 2:
                    break
                remaining = [i for i in adjacent[end] if i not in visited]
                if not remaining:
                    break
                index, start = remaining[0], end
            return RouteChain(colour, tuple(points), tuple(sources))

        for point, indices in sorted(adjacent.items()):
            if point not in blocked and len(indices) == 2:
                continue
            for index in indices:
                if index not in visited:
                    output.append(extend(index, point))
        for index, piece in enumerate(group):
            if index not in visited:
                output.append(extend(index, piece.points[0]))
    return output

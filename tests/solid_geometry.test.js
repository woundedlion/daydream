import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  faceNormal,
  isConvexFace,
  fanTriangulateFace,
  uniqueEdges,
  geodesicSegments,
  geodesicTriangleVertices,
  GEODESIC_SEGMENT_ARC,
  GEODESIC_TRIANGLE_BUDGET,
  GEODESIC_MAX_SEGMENTS,
} from '../src/workbench/solids/solid_geometry.js';

/** Verifies the Newell normal of a triangle off every coordinate plane is its edge cross product. */
test('faceNormal of a tilted triangle is its edge cross product', () => {
  const vertices = [{ x: 1, y: 2, z: 3 }, { x: 4, y: 0, z: 5 }, { x: 2, y: 6, z: 1 }];
  const [a, b, c] = vertices;
  const u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
  assert.deepEqual(faceNormal(vertices, [0, 1, 2]), {
    x: u.y * v.z - u.z * v.y,
    y: u.z * v.x - u.x * v.z,
    z: u.x * v.y - u.y * v.x,
  });
});

const SQUARE = [
  { x: 0, y: 0, z: 0 },
  { x: 2, y: 0, z: 0 },
  { x: 2, y: 2, z: 0 },
  { x: 0, y: 2, z: 0 },
];

/** A ten-point star alternating radius 2 and 0.8 in the z = 0 plane. */
const STAR = Array.from({ length: 10 }, (_, i) => {
  const angle = i * Math.PI / 5;
  const radius = i % 2 === 0 ? 2 : 0.8;
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle), z: 0 };
});

test('isConvexFace accepts a convex face', () => {
  assert.equal(isConvexFace(SQUARE, [0, 1, 2, 3]), true);
});

test('isConvexFace rejects an octagram with three windings', () => {
  const vertices = Array.from({ length: 8 }, (_, i) => {
    const angle = i * Math.PI / 4;
    return { x: Math.cos(angle), y: Math.sin(angle), z: 0 };
  });
  assert.equal(isConvexFace(vertices, [0, 3, 6, 1, 4, 7, 2, 5]), false);
});

test('isConvexFace rejects a concave star face', () => {
  assert.equal(isConvexFace(STAR, STAR.map((_, i) => i)), false);
});

/** Collects fanTriangulateFace's emitted corners as flat x/y/z triples. */
const fanCorners = (vertices, face, forceCentroid) => {
  const out = [];
  fanTriangulateFace(vertices, face, (a, b, c) => {
    out.push([a.x, a.y, a.z], [b.x, b.y, b.z], [c.x, c.y, c.z]);
  }, forceCentroid);
  return out;
};

test('fanTriangulateFace fans a convex face from its first corner', () => {
  assert.deepEqual(fanCorners(SQUARE, [0, 1, 2, 3]), [
    [0, 0, 0], [2, 0, 0], [2, 2, 0],
    [0, 0, 0], [2, 2, 0], [0, 2, 0],
  ]);
});

test('fanTriangulateFace fans a non-convex face from its centroid', () => {
  const face = STAR.map((_, i) => i);
  const corners = fanCorners(STAR, face);
  // One triangle per edge, apex first, and no apex is a face vertex.
  assert.equal(corners.length, face.length * 3);
  for (let i = 0; i < corners.length; i += 3) {
    assert.deepEqual(corners[i], corners[0]);
    assert.deepEqual(corners[i + 1], [STAR[i / 3].x, STAR[i / 3].y, STAR[i / 3].z]);
    assert.deepEqual(corners[i + 2],
      [STAR[(i / 3 + 1) % face.length].x, STAR[(i / 3 + 1) % face.length].y, 0]);
  }
  assert.ok(Math.hypot(corners[0][0], corners[0][1]) < 1e-9);
});

test('fanTriangulateFace forceCentroid takes the centroid fan on a convex face', () => {
  const corners = fanCorners(SQUARE, [0, 1, 2, 3], true);
  assert.equal(corners.length, 12);
  assert.deepEqual(corners[0], [1, 1, 0]);
});

test('uniqueEdges deduplicates shared edges across faces', () => {
  // Two triangles sharing edge 1-2: 5 distinct undirected edges.
  const edges = uniqueEdges([[0, 1, 2], [2, 1, 3]], 4);
  assert.deepEqual(edges, [[0, 1], [1, 2], [0, 2], [1, 3], [2, 3]]);
});

/** Verifies the lo*vertexCount+hi edge key never aliases two distinct edges. */
test('uniqueEdges keys stay unique at the vertex-count radix', () => {
  for (const vertexCount of [6, 1004]) {
    const faces = [[0, vertexCount - 1], [1, 3]];
    assert.deepEqual(uniqueEdges(faces, vertexCount), faces);
  }
});

/** Verifies a degenerate 2-gon face yields one edge rather than a self-pair. */
test('uniqueEdges collapses the two half-edges of a 2-gon', () => {
  assert.deepEqual(uniqueEdges([[0, 1]], 2), [[0, 1]]);
});

test('geodesicSegments rounds the arc up to whole target segments', () => {
  const seg = GEODESIC_SEGMENT_ARC;
  assert.equal(geodesicSegments(3.2 * seg, 4), 4);
  assert.equal(geodesicSegments(4.5 * seg, 4), 5);
});

/** Verifies the total-triangle budget caps the level on dense meshes at the largest level that fits. */
test('geodesicSegments caps dense meshes on the triangle budget', () => {
  let previous = Infinity;
  for (const triCount of [GEODESIC_TRIANGLE_BUDGET / 9, GEODESIC_TRIANGLE_BUDGET / 5, GEODESIC_TRIANGLE_BUDGET]) {
    const level = geodesicSegments(Math.PI / 2, triCount);
    assert.ok(level >= 1 && level <= previous, 'denser meshes never subdivide more');
    assert.ok(level * level * triCount <= GEODESIC_TRIANGLE_BUDGET, 'the level fits the budget');
    assert.ok((level + 1) ** 2 * triCount > GEODESIC_TRIANGLE_BUDGET, 'the next level would not fit');
    previous = level;
  }
  assert.equal(geodesicSegments(Math.PI / 2, GEODESIC_TRIANGLE_BUDGET), 1, 'a full budget leaves no headroom');
});

test('geodesicSegments clamps to its level range', () => {
  assert.equal(geodesicSegments(0, 1), 1);
  assert.equal(geodesicSegments(Math.PI, 1), GEODESIC_MAX_SEGMENTS);
});

/** Corners of a spherical octant, the fan triangle the tessellation tests subdivide. */
const OCTANT = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];

/** Reads the flat tessellation output back as {x, y, z} points. */
function points(flat) {
  const out = [];
  for (let i = 0; i < flat.length; i += 3) out.push({ x: flat[i], y: flat[i + 1], z: flat[i + 2] });
  return out;
}

test('geodesicTriangleVertices at n=1 projects the single triangle onto the unit sphere', () => {
  const corners = [{ x: 2, y: 0, z: 0 }, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: 4 }];
  const flat = geodesicTriangleVertices(...corners, 1);
  assert.equal(flat.length, 9);
  assert.deepEqual(points(flat), OCTANT);
});

/** Verifies the emitted triangle count is n squared, the watertight subdivision of one fan triangle. */
test('geodesicTriangleVertices emits n^2 triangles', () => {
  for (const n of [1, 2, 3, 7]) {
    assert.equal(geodesicTriangleVertices(...OCTANT, n).length, 9 * n * n);
  }
});

test('geodesicTriangleVertices preserves winding and the solid angle of the octant', () => {
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  for (const n of [1, 2, 3, 7]) {
    const vertices = points(geodesicTriangleVertices(...OCTANT, n));
    let total = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      const [a, b, c] = vertices.slice(i, i + 3);
      const triple = a.x * (b.y * c.z - b.z * c.y)
        + a.y * (b.z * c.x - b.x * c.z)
        + a.z * (b.x * c.y - b.y * c.x);
      const angle = 2 * Math.atan2(triple, 1 + dot(a, b) + dot(b, c) + dot(c, a));
      assert.ok(angle > 0, `n=${n}, triangle ${i / 3} has solid angle ${angle}`);
      total += angle;
    }
    assert.ok(Math.abs(total - Math.PI / 2) < 1e-12, `n=${n}, total solid angle ${total}`);
  }
});

/** Verifies every emitted vertex is projected onto the unit sphere, which is what curves the face. */
test('geodesicTriangleVertices projects every vertex onto the unit sphere', () => {
  for (const p of points(geodesicTriangleVertices(...OCTANT, 4))) {
    assert.ok(Math.abs(Math.hypot(p.x, p.y, p.z) - 1) < 1e-12);
  }
});

/**
 * Verifies the subdivision is watertight: the points along a triangle side are
 * shared by the sub-triangles either side of them, so no crack opens. Each
 * interior grid point must therefore appear in more than one emitted triangle,
 * and the three corners must each appear exactly once.
 */
test('geodesicTriangleVertices reuses grid points across sub-triangles', () => {
  const counts = new Map();
  for (const p of points(geodesicTriangleVertices(...OCTANT, 3))) {
    const key = `${p.x},${p.y},${p.z}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  // A grid of n=3 has 10 distinct points; the 3 corners belong to one triangle each.
  assert.equal(counts.size, 10);
  const once = [...counts.values()].filter(c => c === 1);
  assert.equal(once.length, 3);
});

/** Verifies a degenerate (zero-length) mix keeps its coordinates instead of dividing by zero. */
test('geodesicTriangleVertices survives a triangle collapsed on the origin', () => {
  const origin = { x: 0, y: 0, z: 0 };
  const flat = geodesicTriangleVertices(origin, origin, origin, 2);
  assert.equal(flat.length, 9 * 2 * 2, 'every cell of the n=2 subdivision is still emitted');
  assert.ok(flat.every((v) => v === 0), 'the collapsed vertices keep the origin');
});

test('faceNormal includes every corner of a reflex-first pentagon', () => {
  const vertices = [
    {x: 1, y: 0.8, z: 0}, {x: 0, y: 0, z: 0}, {x: 2, y: 0, z: 0},
    {x: 2, y: 2, z: 0}, {x: 0, y: 2, z: 0},
  ];
  assert.ok(Math.abs(faceNormal(vertices, [0, 1, 2, 3, 4]).z - 6) < 1e-12);
});

test('isConvexFace accepts clockwise faces', () => {
  assert.equal(isConvexFace(SQUARE, [3, 2, 1, 0]), true);
});

test('isConvexFace ignores collinear corners in either winding', () => {
  const vertices = [...SQUARE, {x: 1, y: 0, z: 0}];
  assert.equal(isConvexFace(vertices, [0, 4, 1, 2, 3]), true);
  assert.equal(isConvexFace(vertices, [3, 2, 1, 4, 0]), true);
});

test('reversed shared edges produce matching geodesic side points', () => {
  const [a, b, c] = OCTANT;
  const d = {x: 0, y: 0, z: -1};
  for (const level of [2, 3, 7, 24]) {
    const first = points(geodesicTriangleVertices(c, a, b, level)).filter(p => p.z === 0);
    const second = points(geodesicTriangleVertices(d, b, a, level)).filter(p => p.z === 0);
    assert.ok(first.length > level);
    for (const point of first) {
      assert.ok(second.some(other => Math.hypot(point.x - other.x,
        point.y - other.y, point.z - other.z) < 1e-12));
    }
  }
});

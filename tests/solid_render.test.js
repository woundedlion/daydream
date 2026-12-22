import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeshRenderer, meshStatsLine, meshCanvasLabel, MAX_INDEX_LABELS } from '../src/workbench/solids/solid_render.js';
import { GEODESIC_TRIANGLE_BUDGET } from '../src/workbench/solids/solid_geometry.js';
import { fakeElement } from './helpers/fake_dom.js';
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  LineSegments,
  Mesh,
  Points,
  Scene,
  Vector3,
} from './helpers/fake_three.js';

const THREE = {
  Vector3, Color, BufferGeometry, Float32BufferAttribute, Mesh, Points, LineSegments,
};

/** @returns {Object} The five shared materials, each tagged by role. */
const fakeMaterials = () => ({
  face: { role: 'face', flatShading: true, needsUpdate: false },
  faceColorize: { role: 'faceColorize', flatShading: true, needsUpdate: false },
  vert: { role: 'vert' },
  edge: { role: 'edge' },
  normal: { role: 'normal' },
});

/**
 * A labels overlay that flattens an inserted fragment, as the DOM does.
 * @returns {Object} The container element.
 */
function fakeLabels() {
  const host = fakeElement('div');
  const appendChild = host.appendChild.bind(host);
  host.appendChild = (node) => {
    if (!node.isFragment) return appendChild(node);
    host.append(...node.children);
    return node;
  };
  return host;
}

/**
 * Document double: label divs plus the fragment they are staged in.
 * @returns {{createElement: Function, createDocumentFragment: Function}} The document.
 */
function fakeDoc() {
  return {
    createElement: (tag) => fakeElement(tag),
    createDocumentFragment: () => {
      const frag = fakeElement('div');
      frag.isFragment = true;
      return frag;
    },
  };
}

const VIEW = {
  showGeodesics: false,
  showFaces: true,
  colorizeFaces: false,
  showVertices: false,
  showNormals: false,
  showIndices: false,
};

/** @param {Object} [overrides] @returns {Object} The page's presentation flags. */
const view = (overrides = {}) => ({ ...VIEW, ...overrides });

// A unit tetrahedron: four triangles, six edges, twelve indices.
const TETRA_VERTICES = [
  [1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1],
];
const TETRA_FACES = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];

/** @returns {{vertices: Array<Vector3>, faces: Array<Array<number>>}} A fresh mesh readback. */
const tetrahedron = () => ({
  vertices: TETRA_VERTICES.map(([x, y, z]) => new Vector3(x, y, z).normalize()),
  faces: TETRA_FACES.map((f) => [...f]),
});

/**
 * A renderer over fresh doubles.
 * @returns {Object} The renderer plus the scene, materials and labels it draws into.
 */
function setup() {
  const scene = new Scene();
  const materials = fakeMaterials();
  const labelsContainer = fakeLabels();
  const renderer = createMeshRenderer({
    THREE, scene, materials, labelsContainer, doc: fakeDoc(),
  });
  return { renderer, scene, materials, labelsContainer };
}

const kinds = (scene) => scene.children.map((o) => o.constructor.name).sort();
const find = (scene, kind) => scene.children.find((o) => o.constructor.name === kind);

test('a faces-only render builds exactly the mesh and its edge lines', () => {
  const { renderer, scene, materials } = setup();
  const mesh = tetrahedron();
  const result = renderer.render(mesh, view(), null);

  assert.deepEqual(kinds(scene), ['LineSegments', 'Mesh']);
  assert.equal(find(scene, 'Mesh').material, materials.face);
  assert.equal(find(scene, 'LineSegments').material, materials.edge);
  assert.equal(result.edgeCount, 6);
  assert.equal(result.labelsBuilt, false);
  // Four triangles, three vertices each, three floats per vertex.
  assert.equal(find(scene, 'Mesh').geometry.attributes.position.array.length, 4 * 3 * 3);
  assert.equal(find(scene, 'Mesh').geometry.attributes.color, undefined);
});

test('the render leaves the caller\'s mesh untouched', () => {
  for (const showGeodesics of [false, true]) {
    const { renderer } = setup();
    const mesh = tetrahedron();
    mesh.vertices.forEach((vertex) => vertex.multiplyScalar(2));
    const before = structuredClone(mesh);
    const result = renderer.render(mesh, view({
      showGeodesics, showNormals: true, showVertices: true, showIndices: true,
    }), null);
    assert.equal(result.edgeCount, 6);
    assert.deepEqual(structuredClone(mesh), before);
  }
});

test('the stats line reports vertices, edges, faces and indices', () => {
  assert.equal(meshStatsLine(tetrahedron(), 6), '4V / 6E / 4F / 12I');
  const quads = { vertices: new Array(8), faces: [[0, 1, 2, 3], [4, 5, 6, 7]] };
  assert.equal(meshStatsLine(quads, 12), '8V / 12E / 2F / 8I');
});

test('the canvas name says which solid is on screen', () => {
  assert.equal(meshCanvasLabel('Tetrahedron', [], tetrahedron(), 6),
    'Real-time 3D preview of Tetrahedron: 4 vertices, 6 edges, 4 faces. '
      + 'Use arrow keys to pan, Shift plus arrow keys to orbit, and plus or minus to zoom.');
  assert.equal(meshCanvasLabel('Cube', ['kis', 'dual'], tetrahedron(), 6),
    'Real-time 3D preview of Cube after kis, dual: 4 vertices, 6 edges, 4 faces. '
      + 'Use arrow keys to pan, Shift plus arrow keys to orbit, and plus or minus to zoom.');
});

test('hiding faces drops the mesh but keeps the edge cage', () => {
  const { renderer, scene } = setup();
  const result = renderer.render(tetrahedron(), view({ showFaces: false }), null);
  assert.deepEqual(kinds(scene), ['LineSegments']);
  assert.equal(result.edgeCount, 6, 'the stats line still needs the edge count');
});

test('the vertex and normal toggles add their own objects with their own materials', () => {
  const { renderer, scene, materials } = setup();
  renderer.render(tetrahedron(), view({ showVertices: true, showNormals: true }), null);

  assert.deepEqual(kinds(scene), ['LineSegments', 'LineSegments', 'Mesh', 'Points']);
  assert.equal(find(scene, 'Points').material, materials.vert);
  assert.equal(find(scene, 'Points').geometry.points.length, 4);

  const normals = scene.children.find((o) => o.material === materials.normal);
  assert.equal(normals.constructor.name, 'LineSegments');
  // One two-point segment per face, colored green at both ends.
  assert.equal(normals.geometry.points.length, 8);
  assert.equal(normals.geometry.attributes.color.array.length, 4 * 6);
});

test('geodesic mode starts each normal on the unit sphere the faces are drawn on', () => {
  const { renderer, scene } = setup();
  renderer.render(tetrahedron(), view({ showGeodesics: true, showNormals: true }), null);
  const normals = scene.children.filter((o) => o.constructor.name === 'LineSegments')[1];
  for (let i = 0; i < normals.geometry.points.length; i += 2) {
    assert.ok(Math.abs(normals.geometry.points[i].length() - 1) < 1e-12);
  }
});

test('geodesic mode tessellates the faces and supplies its own smooth normals', () => {
  const flat = setup();
  flat.renderer.render(tetrahedron(), view(), null);
  const flatPositions = find(flat.scene, 'Mesh').geometry.attributes.position.array;

  const curved = setup();
  curved.renderer.render(tetrahedron(), view({ showGeodesics: true }), null);
  const geometry = find(curved.scene, 'Mesh').geometry;

  assert.ok(geometry.attributes.position.array.length > flatPositions.length,
    'the geodesic pass must subdivide each fan triangle');
  assert.deepEqual(geometry.attributes.normal.array, geometry.attributes.position.array,
    'every emitted vertex is on the unit sphere, so its normal is its position');
  assert.notEqual(geometry.attributes.normal.array, geometry.attributes.position.array,
    'the normal attribute must own its copy');
  assert.equal(geometry.normalPasses, 0,
    'computeVertexNormals would facet the tessellation');
});

test('the geodesic budget counts the centroid-fan triangles the mesh emits', () => {
  const { renderer, scene } = setup();
  // Four vertices and 4000 repeated faces: the fan count grows, the edge and
  // vertex work does not.
  const dense = tetrahedron();
  dense.faces = Array.from({ length: 1000 }, () => TETRA_FACES.map((f) => [...f])).flat();

  renderer.render(dense, view({ showGeodesics: true }), null);
  const triangles = find(scene, 'Mesh').geometry.attributes.position.array.length / 9;

  // 4000 faces * 3 centroid-fan triangles, each subdivided alike.
  assert.equal(triangles % (4000 * 3), 0);
  assert.ok(triangles > 4000 * 3, 'the fan triangles are subdivided');
  assert.ok(triangles <= GEODESIC_TRIANGLE_BUDGET, 'the tessellation must stay inside its triangle budget');
});

test('flat shading is switched with the geodesic toggle, and only when it changes', () => {
  const { renderer, materials } = setup();
  renderer.render(tetrahedron(), view(), null);
  assert.equal(materials.face.flatShading, true);
  assert.equal(materials.face.needsUpdate, false, 'an unchanged material must not be recompiled');

  renderer.render(tetrahedron(), view({ showGeodesics: true }), null);
  for (const m of [materials.face, materials.faceColorize]) {
    assert.equal(m.flatShading, false, 'flat shading would facet the sphere');
    assert.equal(m.needsUpdate, true);
  }

  materials.face.needsUpdate = false;
  materials.faceColorize.needsUpdate = false;
  renderer.render(tetrahedron(), view({ showGeodesics: true }), null);
  assert.equal(materials.face.needsUpdate, false, 'a repeat render must not recompile');
  assert.equal(materials.faceColorize.needsUpdate, false);

  renderer.render(tetrahedron(), view(), null);
  for (const material of [materials.face, materials.faceColorize]) {
    assert.equal(material.flatShading, true);
    assert.equal(material.needsUpdate, true);
  }
});

test('colorizing emits one class color per emitted vertex and swaps the material', () => {
  const { renderer, scene, materials } = setup();
  const classes = Int32Array.from([0, 1, 1, 2]);
  renderer.render(tetrahedron(), view({ colorizeFaces: true }), classes);

  const geometry = find(scene, 'Mesh').geometry;
  assert.equal(find(scene, 'Mesh').material, materials.faceColorize);
  assert.equal(geometry.attributes.color.array.length, geometry.attributes.position.array.length);

  // The two faces sharing class 1 share a colour, the three distinct classes
  // take three distinct colours, and only the hue varies.
  const colors = geometry.attributes.color.array;
  const vertexColors = Array.from({ length: colors.length / 3 }, (_, v) => colors.slice(3 * v, 3 * v + 3).join());
  const perFace = [0, 1, 2, 3].map((face) => {
    const corners = vertexColors.slice(3 * face, 3 * face + 3);
    assert.equal(new Set(corners).size, 1, `face ${face} carries one colour`);
    return corners[0];
  });
  assert.equal(perFace[1], perFace[2]);
  assert.equal(new Set([perFace[0], perFace[1], perFace[3]]).size, 3);
  assert.equal(new Set(colors.filter((_, i) => i % 3 === 1)).size, 1);
  assert.equal(new Set(colors.filter((_, i) => i % 3 === 2)).size, 1);
});

test('colorize is ignored while faces are hidden', () => {
  const { renderer, scene } = setup();
  renderer.render(tetrahedron(), view({ colorizeFaces: true, showFaces: false }),
    Int32Array.from([0, 1, 2, 3]));
  assert.deepEqual(kinds(scene), ['LineSegments'],
    'a color attribute for hidden geometry is wasted work');
});

test('a re-render disposes the previous objects and leaves one set in the scene', () => {
  const { renderer, scene } = setup();
  renderer.render(tetrahedron(), view({ showVertices: true, showNormals: true }), null);
  const first = [...scene.children];
  assert.deepEqual(kinds(scene), ['LineSegments', 'LineSegments', 'Mesh', 'Points']);

  renderer.render(tetrahedron(), view(), null);
  for (const object of first) {
    assert.equal(object.geometry.disposals, 1, `${object.constructor.name} leaked its geometry`);
  }
  assert.deepEqual(kinds(scene), ['LineSegments', 'Mesh']);

  // The toggles that went off left nothing to dispose a second time.
  renderer.render(tetrahedron(), view(), null);
  for (const object of first) {
    assert.equal(object.geometry.disposals, 1, `${object.constructor.name} was disposed twice`);
  }
});

test('index labels are built under the limit, carry their index, and are cleared each render', () => {
  const { renderer, labelsContainer } = setup();
  const result = renderer.render(tetrahedron(), view({ showIndices: true }), null);

  assert.equal(result.labelsBuilt, true, 'the caller re-projects only labels it is told about');
  assert.equal(labelsContainer.children.length, 4);
  // data-index arrives as the string a browser stores, on an attribute a
  // selector finds.
  assert.deepEqual(labelsContainer.children.map((el) => el.textContent),
    ['0', '1', '2', '3']);
  assert.deepEqual(labelsContainer.children.map((el) => el.dataset.index),
    ['0', '1', '2', '3']);
  assert.deepEqual(labelsContainer.querySelectorAll('[data-index]'),
    labelsContainer.children);

  const again = renderer.render(tetrahedron(), view(), null);
  assert.equal(again.labelsBuilt, false);
  assert.equal(labelsContainer.children.length, 0, 'stale labels would float over the new mesh');
});

test('index labels stop exactly at the label ceiling', () => {
  const { renderer, labelsContainer } = setup();
  const big = {
    vertices: Array.from({ length: MAX_INDEX_LABELS - 1 }, (_, i) => new Vector3(i + 1, 0, 0)),
    faces: [[0, 1, 2]],
  };
  const below = renderer.render(big, view({ showIndices: true }), null);
  assert.equal(below.labelsBuilt, true);
  assert.equal(labelsContainer.children.length, MAX_INDEX_LABELS - 1);
  big.vertices.push(new Vector3(MAX_INDEX_LABELS, 0, 0));
  const result = renderer.render(big, view({ showIndices: true }), null);
  assert.equal(result.labelsBuilt, false);
  assert.equal(labelsContainer.children.length, 0, 'the label ceiling exceeds the projection budget');
});

test('a renderer built without a labels overlay still renders with indices on', () => {
  const renderer = createMeshRenderer({
    THREE, scene: new Scene(), materials: fakeMaterials(), doc: fakeDoc(),
  });
  const result = renderer.render(tetrahedron(), view({ showIndices: true }), null);
  assert.equal(result.labelsBuilt, false);
});

test('teardown disposes whatever is currently built', () => {
  const { renderer, scene } = setup();
  renderer.render(tetrahedron(), view({ showVertices: true }), null);
  const built = [...scene.children];
  renderer.disposeGeometry();
  for (const object of built) {
    assert.equal(object.geometry.disposals, 1, `${object.constructor.name} survived teardown`);
  }
});


function renderedFaceNormal(xy) {
  const { renderer, scene, materials } = setup();
  const mesh = { vertices: xy.map(([x, y]) => new Vector3(x, y, 1)),
    faces: [xy.map((_, i) => i)] };
  renderer.render(mesh, view({ showFaces: false, showNormals: true }), null);
  const [center, end] = scene.children.find((o) => o.material === materials.normal).geometry.points;
  const outward = (end.x - center.x) * center.x + (end.y - center.y) * center.y
    + (end.z - center.z) * center.z;
  return {outward, end};
}

test('a reflex-first face normal points outwards', () => {
  const {outward, end} = renderedFaceNormal([[0.2, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]]);
  assert.ok(outward > 0);
  assert.ok([end.x, end.y, end.z].every(Number.isFinite));
});

test('degenerate rendered face normals remain finite', () => {
  const {outward, end} = renderedFaceNormal([[0, 0], [0, 0], [0, 0]]);
  assert.equal(outward, 0);
  assert.ok([end.x, end.y, end.z].every(Number.isFinite));
});

test('geodesic face colouring emits one colour per tessellated position', () => {
  const { renderer, scene, materials } = setup();
  renderer.render(tetrahedron(), view({ showGeodesics: true, colorizeFaces: true, showFaces: true }),
    Int32Array.from([0, 1, 1, 2]));
  const mesh = find(scene, 'Mesh');
  assert.equal(mesh.material, materials.faceColorize);
  assert.ok(mesh.geometry.attributes.position.count > 12);
  assert.equal(mesh.geometry.attributes.color.count, mesh.geometry.attributes.position.count);
});


test('coarse-seed geodesic wire chords stay above the sphere at one overlay radius', () => {
  for (const mesh of [tetrahedron(), {vertices: [[1,0,0], [0,1,0], [0,0,1]].map(v => new Vector3(...v)), faces: [[0,1,2]]}]) {
    const {renderer, scene} = setup();
    renderer.render(mesh, view({showGeodesics: true, showFaces: false}), null);
    const positions = find(scene, 'LineSegments').geometry.attributes.position.array;
    assert.ok(positions.length > 3 * 12 * 6);
    const radius = Math.hypot(...positions.slice(0, 3));
    assert.ok(radius > 1, 'the overlay sits above the sphere');
    for (let i = 0; i < positions.length; i += 6) {
      const a = positions.slice(i, i + 3);
      const b = positions.slice(i + 3, i + 6);
      for (const end of [a, b]) assert.ok(Math.abs(Math.hypot(...end) - radius) < 1e-6, 'every endpoint shares the radius');
      assert.ok(Math.hypot(...a.map((v, axis) => (v + b[axis]) / 2)) > 1);
    }
  }
});

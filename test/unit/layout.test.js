'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { layout, bringOnScreen } = require('../../src/main/layout');

const FULL_HD = { x: 0, y: 0, width: 1920, height: 1040 };
const ULTRAWIDE = { x: 1920, y: -200, width: 3440, height: 1400 };
const PORTRAIT = { x: -1080, y: 0, width: 1080, height: 1880 };
const SMALL = { x: 0, y: 0, width: 400, height: 300 };
const AREAS = { FULL_HD, ULTRAWIDE, PORTRAIT, SMALL };

const inside = (b, a) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const rows = (tiles) => [...Map.groupBy(tiles, (t) => t.y).values()].map((row) => row.length);

test('every layout returns n whole-pixel windows inside the monitor', () => {
  for (const [name, area] of Object.entries(AREAS)) {
    for (const kind of ['stack', 'grid', 'cascade']) {
      for (let n = 0; n <= 100; n++) {
        const windows = layout(kind, n, area);
        assert.equal(windows.length, n);
        for (const w of windows) {
          assert.ok(inside(w, area), `${kind} ${n} on ${name}: ${JSON.stringify(w)}`);
          assert.ok([w.x, w.y, w.width, w.height].every(Number.isInteger));
          assert.equal(w.maximized, kind === 'stack');
        }
      }
    }
  }
});

test('grid picks browser-shaped tiles for the monitor', () => {
  const shapes = (area) => [1, 2, 3, 4, 5, 6].map((n) => rows(layout('grid', n, area)).join('+'));
  assert.deepEqual(shapes(FULL_HD), ['1', '2', '2+1', '2+2', '3+2', '3+3']);
  assert.deepEqual(shapes(PORTRAIT), ['1', '1+1', '1+1+1', '1+1+1+1', '2+2+1', '2+2+2']);
  assert.equal(shapes(ULTRAWIDE)[1], '2');
  assert.equal(shapes(ULTRAWIDE)[2], '3');
});

test('grid covers the monitor exactly while tiles reach the minimum, then overlaps at the minimum size', () => {
  for (const area of [FULL_HD, ULTRAWIDE, PORTRAIT]) {
    let overlapped = false;
    for (let n = 1; n <= 100; n++) {
      const tiles = layout('grid', n, area);
      assert.ok(tiles.every((t) => t.width >= 480 && t.height >= 360));
      const overlaps = tiles.some((a, i) => tiles.slice(i + 1).some((b) => overlap(a, b)));
      if (overlaps) overlapped = true;
      else assert.equal(tiles.reduce((sum, t) => sum + t.width * t.height, 0), area.width * area.height);
      assert.ok(!overlapped || overlaps);
      assert.equal(new Set(tiles.map((t) => `${t.x},${t.y}`)).size, n);
    }
    assert.ok(overlapped);
  }
  const eight = layout('grid', 8, FULL_HD);
  assert.ok(!eight.some((a, i) => eight.slice(i + 1).some((b) => overlap(a, b))), '8 tiles of 480 fit on full HD');
});

test('cascade steps down and right and never hides one window exactly behind another', () => {
  const [a, b] = layout('cascade', 2, FULL_HD);
  assert.ok(b.x > a.x && b.y - a.y === 40);
  for (const area of [FULL_HD, ULTRAWIDE, PORTRAIT]) {
    assert.equal(new Set(layout('cascade', 100, area).map((w) => `${w.x},${w.y}`)).size, 100);
  }
});

test('bringOnScreen leaves reachable windows alone', () => {
  const list = [
    { x: 100, y: 100, width: 800, height: 600 },
    { x: -8, y: -8, width: 1936, height: 1056 },
    { x: 1700, y: 10, width: 800, height: 600 },
  ];
  assert.deepEqual(bringOnScreen(list, [FULL_HD], FULL_HD), list);
});

test('bringOnScreen moves a lost monitor over as a group', () => {
  const grid = layout('grid', 4, { ...FULL_HD, x: 1920 }).map(({ maximized, ...b }) => b);
  const kept = { x: 5, y: 5, width: 700, height: 500 };
  const result = bringOnScreen([kept, ...grid], [FULL_HD], FULL_HD);
  assert.deepEqual(result, [kept, ...layout('grid', 4, FULL_HD).map(({ maximized, ...b }) => b)]);
  const big = layout('grid', 6, ULTRAWIDE);
  for (const b of bringOnScreen(big, [PORTRAIT], PORTRAIT)) assert.ok(inside(b, PORTRAIT));
});

test('bringOnScreen rescues a window whose title bar is above or below the monitor', () => {
  for (const y of [-300, 1030]) {
    const [b] = bringOnScreen([{ x: 10, y, width: 800, height: 600 }], [FULL_HD], FULL_HD);
    assert.ok(inside(b, FULL_HD));
  }
});

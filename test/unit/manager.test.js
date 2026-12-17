'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isAllowedUrl, isAllowedFromPage, errorPageUrl, realUrl, nextZoom, shortcutFor, fitBounds, restoredBounds,
} = require('../../src/main/browser/window');

// Windows keys; the Mac's have their own test below. Passed explicitly, so the tests read the same on a Mac.
const key = (k, mods = {}) => shortcutFor({ type: 'keyDown', key: k, ...mods }, false)?.[0] ?? null;
const ctrl = { control: true };

test('only web, file, blank and internal addresses load', () => {
  for (const url of ['https://a.com/', 'http://localhost:3000/', 'file:///C:/x.html', 'about:blank', 'pokepings://newtab/']) {
    assert.equal(isAllowedUrl(url), true, url);
  }
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'chrome://settings', 'mailto:a@b.c', 'about:srcdoc', 'nonsense', '', undefined]) {
    assert.equal(isAllowedUrl(url), false, url);
  }
});

test('pages reach internal addresses only from internal pages', () => {
  assert.equal(isAllowedFromPage('pokepings://newtab/', 'https://a.com/'), false);
  assert.equal(isAllowedFromPage('pokepings://newtab/', 'pokepings://error/?code=1'), true);
  assert.equal(isAllowedFromPage('blob:https://a.com/123', 'https://a.com/'), true);
  assert.equal(isAllowedFromPage('javascript:alert(1)', 'https://a.com/'), false);
});

test('error page address round-trips its target', () => {
  const target = 'https://a.com/x?b=1&url=https://c.com/#d e';
  assert.equal(realUrl(errorPageUrl('ERR_FAILED', target)), target);
  assert.equal(realUrl('https://a.com/'), 'https://a.com/');
  assert.equal(realUrl('pokepings://error/'), 'pokepings://newtab/');
});

test('zoom steps up and down and stops at the ends', () => {
  assert.equal(nextZoom(1, 1), 1.1);
  assert.equal(nextZoom(1.1, -1), 1);
  assert.equal(nextZoom(1.0999999, 1), 1.25);
  assert.equal(nextZoom(5, 1), 5);
  assert.equal(nextZoom(0.25, -1), 0.25);
});

test('shortcuts', () => {
  assert.equal(key('t', ctrl), 'newTab');
  assert.equal(key('T', { control: true, shift: true }), 'reopenTab');
  assert.equal(key('w', ctrl), 'closeTab');
  assert.equal(key('W', { control: true, shift: true }), 'closeWindow');
  assert.equal(key('Tab', ctrl), 'nextTab');
  assert.equal(key('Tab', { control: true, shift: true }), 'previousTab');
  assert.equal(key('F11'), 'fullscreen');
  assert.equal(key('ArrowLeft', { alt: true }), 'back');
  assert.deepEqual(shortcutFor({ type: 'keyDown', key: 'F5', ...ctrl }, false), ['reload', { hard: true }]);
  assert.deepEqual(shortcutFor({ type: 'keyDown', key: '3', code: 'Digit3', ...ctrl }, false), ['tabNumber', { number: 3 }]);
  assert.equal(key('+', { control: true, shift: true }), 'zoomIn');
  assert.equal(key('0', ctrl), 'zoomReset');
});

test('typing, AltGr and key releases are left to the page', () => {
  assert.equal(key('t'), null);
  assert.equal(key('t', { shift: true }), null);
  assert.equal(key('w', { control: true, alt: true }), null);
  assert.equal(key('ArrowLeft'), null);
  assert.equal(key('c', ctrl), null);
  assert.equal(shortcutFor({ type: 'keyUp', key: 't', ...ctrl }), null);
});

test('windows keep their place while a title bar can be grabbed, otherwise move on screen', () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: -1280, y: 100, width: 1280, height: 984 }];
  const left = { x: -1200, y: 150, width: 800, height: 600 };
  assert.deepEqual(fitBounds(left, areas), left);
  assert.deepEqual(fitBounds({ x: 5000, y: 0, width: 800, height: 600 }, areas), { x: 560, y: 220, width: 800, height: 600 });
  assert.deepEqual(fitBounds({ x: 0, y: -900, width: 4000, height: 3000 }, areas), { x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(fitBounds({ x: undefined, y: NaN, width: 10, height: 10 }, areas), { x: 760, y: 370, width: 400, height: 300 });
});

test('a maximized window restores to something smaller than the screen', () => {
  const area = { x: 100, y: 0, width: 1000, height: 1000 };
  assert.deepEqual(restoredBounds(area, area), { x: 225, y: 100, width: 750, height: 800 });
  const small = { x: 0, y: 0, width: 500, height: 500 };
  assert.deepEqual(restoredBounds(small, area), small);
});

test('on a Mac, Cmd does what Ctrl does, and Ctrl+Tab still switches tabs', () => {
  const mac = (k, mods = {}) => shortcutFor({ type: 'keyDown', key: k, ...mods }, true)?.[0] ?? null;
  assert.equal(mac('w', { meta: true }), 'closeTab');
  assert.equal(mac('t', { meta: true, shift: true }), 'reopenTab');
  assert.equal(mac('r', { meta: true }), 'reload');
  assert.equal(mac('tab', { control: true }), 'nextTab');
  assert.equal(mac('w', { control: true }), null, 'Ctrl+W goes to the page on a Mac');
  assert.equal(mac('ArrowLeft', { alt: true }), 'back');
  // Windows is unchanged.
  assert.equal(shortcutFor({ type: 'keyDown', key: 'w', meta: true }, false), null);
  assert.equal(shortcutFor({ type: 'keyDown', key: 'w', control: true }, false)?.[0], 'closeTab');
});

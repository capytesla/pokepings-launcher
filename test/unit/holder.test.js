'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('far back in the line means the page may run slower', () => {
  const { QueueHolder } = require('../../src/main/holder');
  assert.equal(QueueHolder.farBack({ kind: 'wait', text: 'more than an hour', progress: 8 }), true);
  assert.equal(QueueHolder.farBack({ kind: 'wait', text: '10 minutes', progress: 85 }), false);
  assert.equal(QueueHolder.farBack({ kind: 'wait', text: 'more than an hour' }), true);
  assert.equal(QueueHolder.farBack({ kind: 'wait', text: '12 minutes' }), false);
  assert.equal(QueueHolder.farBack({ kind: 'early', endsAt: 1 }), false);
});

test('almost through means 90% along the bar or 5 minutes or less', () => {
  const { QueueHolder } = require('../../src/main/holder');
  assert.equal(QueueHolder.near({ kind: 'wait', text: 'more than an hour', progress: 91 }), true);
  assert.equal(QueueHolder.near({ kind: 'wait', text: '20 minutes', progress: 60 }), false);
  assert.equal(QueueHolder.near({ kind: 'wait', text: '4 minutes' }), true);
  assert.equal(QueueHolder.near({ kind: 'wait', text: 'less than a minute' }), true);
  assert.equal(QueueHolder.near({ kind: 'check' }), false);
});

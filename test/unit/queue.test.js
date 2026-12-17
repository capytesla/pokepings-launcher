'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isWatched, parseQueue } = require('../../src/main/queue');

test('only Costco sites and local test pages are read', () => {
  for (const url of ['https://www.costco.com/x', 'https://wr.costco.com/?c=costco&e=x', 'https://costco.com/', 'https://www.costco.co.uk/', 'http://localhost:8899/', 'http://127.0.0.1:5/q']) {
    assert.equal(isWatched(url), true, url);
  }
  for (const url of ['https://notcostco.com/', 'https://costco.com.evil.example/', 'https://example.com/costco.com', 'file:///C:/costco.com', 'pokepings://newtab/', 'nonsense']) {
    assert.equal(isWatched(url), false, url);
  }
});

test('reads the estimated time to enter, as the site words it', () => {
  const page = 'Welcome! You Are Now in The Virtual Queue\nYou are now in line...\nThanks for your patience\nEstimated time to enter: 20 minutes\nQueue last updated: 3:29:45PM PST';
  assert.deepEqual(parseQueue(page), { kind: 'wait', text: '20 minutes' });
  assert.deepEqual(parseQueue('Estimated time to enter: more than an hour\n'), { kind: 'wait', text: 'more than an hour' });
  assert.deepEqual(parseQueue('Estimated time to enter:\n  less than a minute\n'), { kind: 'wait', text: 'less than a minute' });
  assert.deepEqual(parseQueue('Your estimated wait time is: 1 hour and 5 minutes.'), { kind: 'wait', text: '1 hour and 5 minutes' });
});

test('reads the countdown of a queue that has not started', () => {
  const page = "You're early!\nThe queue for this product will begin soon.\nThe event will begin at: 3:24 PM PST\n09 Minutes 14 Seconds\nStatus last updated: 3:14:26PM PST";
  assert.deepEqual(parseQueue(page), { kind: 'early', seconds: 554, starts: '3:24 PM PST' });
  assert.equal(parseQueue("You\u2019re early!\n01 Hours 02 Minutes 03 Seconds").seconds, 3723);
  assert.deepEqual(parseQueue("You're early!\nThe event will begin at: 9:00 AM PST"), { kind: 'early', seconds: null, starts: '9:00 AM PST' });
});

test('anything else is not a queue', () => {
  for (const page of ['', null, 42, 'Costco Wholesale - Shop online', 'Estimated time to enter: ' + 'x'.repeat(80)]) {
    assert.equal(parseQueue(page), null);
  }
});

test("the waiting room's robot check is told apart from the queue", () => {
  assert.deepEqual(parseQueue("I'm not a robot"), { kind: 'check' });
  assert.deepEqual(parseQueue('Please verify you are human'), { kind: 'check' });
  assert.deepEqual(parseQueue("I'm not a robot\nEstimated time to enter: 5 minutes"), { kind: 'wait', text: '5 minutes' });
});

test('a waiting room that lets the browser in says so', () => {
  assert.deepEqual(parseQueue("It's your turn!\nYou have 10 minutes to complete your purchase."), { kind: 'turn' });
  assert.deepEqual(parseQueue('It’s your turn'), { kind: 'turn' });
  // Still waiting: the queue page talks about the turn that is coming.
  const waiting = "You are now in line. When it's your turn, you'll have 10 minutes to complete your purchase.\nEstimated time to enter: 20 minutes";
  assert.deepEqual(parseQueue(waiting), { kind: 'wait', text: '20 minutes' });
});

test("the waiting room's progress bar comes with the wait", () => {
  const { readQueue } = require('../../src/main/queue');
  assert.deepEqual(readQueue({ text: 'Estimated time to enter: 20 minutes', progress: 9 }), { kind: 'wait', text: '20 minutes', progress: 9 });
  assert.deepEqual(readQueue({ text: 'Estimated time to enter: 20 minutes', progress: 140 }).progress, 100);
  assert.deepEqual(readQueue({ text: 'Estimated time to enter: 20 minutes', progress: null }), { kind: 'wait', text: '20 minutes' });
  assert.deepEqual(readQueue({ text: "I'm not a robot", progress: 5 }), { kind: 'check' });
  assert.deepEqual(readQueue('Estimated time to enter: 3 minutes'), { kind: 'wait', text: '3 minutes' });
  assert.equal(readQueue(null), null);
});

test("Costco's early page is read as early, unless its robot check is still on screen", () => {
  const early = 'You’re early! The queue for this product will begin soon. The event will begin at: 6:52 PM PST\n24 Minutes 58 Seconds\nQueue ID: 4d3d68fe-e301-4e50-a573-e7908d83d6f3';
  assert.equal(parseQueue(early + "\nI'm not a robot").kind, 'check');
  assert.equal(parseQueue(early).kind, 'early');
  assert.equal(parseQueue(early).seconds, 1498);
  assert.equal(parseQueue("I'm not a robot").kind, 'check');
});

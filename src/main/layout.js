'use strict';

const MIN_WIDTH = 480;
const MIN_HEIGHT = 360;
const BROWSER_SHAPE = 1.4; // width / height a page is comfortable in
const CASCADE_STEP = 40; // height of our tab strip, so every window behind stays readable and clickable
const GRAB_WIDTH = 120;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Where n windows go on one monitor. workArea is in screen coordinates and may start anywhere, also below zero. */
function layout(kind, n, workArea) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (!count) return [];
  if (kind === 'grid') return grid(count, workArea);
  if (kind === 'cascade') return cascade(count, workArea);
  const { x, y, width, height } = workArea;
  return Array.from({ length: count }, () => ({ x, y, width, height, maximized: true }));
}

function grid(n, area) {
  let best = null;
  for (let columns = 1; columns <= n; columns++) {
    const rows = Math.ceil(n / columns);
    const inLastRow = n - columns * (rows - 1);
    const width = area.width / columns;
    const height = area.height / rows;
    const misfit = (w) => Math.abs(Math.log(w / height / BROWSER_SHAPE));
    const shape = (misfit(width) * (n - inLastRow) + misfit(area.width / inLastRow) * inLastRow) / n;
    const fits = width >= MIN_WIDTH && height >= MIN_HEIGHT;
    if (!best || (fits && !best.fits) || (fits === best.fits && shape < best.shape)) {
      best = { columns, rows, inLastRow, fits, shape };
    }
  }

  const vertical = spans(best.rows, area.y, area.height, MIN_HEIGHT);
  const full = spans(best.columns, area.x, area.width, MIN_WIDTH);
  const last = spans(best.inLastRow, area.x, area.width, MIN_WIDTH);
  return Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / best.columns);
    const [x, width] = (row === best.rows - 1 ? last : full)[i % best.columns];
    const [y, height] = vertical[row];
    return { x, y, width, height, maximized: false };
  });
}

/** Cuts a length into [start, size] parts without gaps. Parts below the minimum keep it and overlap evenly instead. */
function spans(parts, start, length, minimum) {
  const size = Math.min(minimum, length);
  if (length / parts >= size) {
    const edge = (i) => start + Math.round((length * i) / parts);
    return Array.from({ length: parts }, (_, i) => [edge(i), edge(i + 1) - edge(i)]);
  }
  return Array.from({ length: parts }, (_, i) => [start + Math.round(((length - size) * i) / (parts - 1)), size]);
}

function cascade(n, area) {
  let width = area.width * 0.65;
  let height = area.height * 0.65;
  width = Math.min(width, height * 1.6);
  height = Math.min(height, width * 1.2);
  width = Math.round(clamp(width, Math.min(MIN_WIDTH, area.width), area.width));
  height = Math.round(clamp(height, Math.min(MIN_HEIGHT, area.height), area.height));

  const roomX = area.width - width;
  const roomY = area.height - height;
  const perRun = Math.min(n, Math.floor(roomY / CASCADE_STEP) + 1);
  const runs = Math.ceil(n / perRun);
  // Each run starts again at the top, one step further right; the step shrinks so the last one still fits.
  const stepX = Math.min(CASCADE_STEP, roomX / Math.max(1, perRun - 1 + runs - 1));
  return Array.from({ length: n }, (_, i) => {
    const step = i % perRun;
    const run = Math.floor(i / perRun);
    return {
      x: area.x + Math.floor((step + run) * stepX), y: area.y + step * CASCADE_STEP, width, height, maximized: false,
    };
  });
}

/**
 * Saved window positions, made safe for the monitors connected now. Windows whose top edge can still be seen and
 * grabbed stay where they are; the rest move to fallbackArea as a group, so a grid from a lost monitor stays a grid.
 */
function bringOnScreen(boundsList, workAreas, fallbackArea) {
  const reachable = (b) => workAreas.some((area) => {
    const visible = Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x);
    // Maximized windows report an edge a few pixels above the monitor.
    return visible >= Math.min(GRAB_WIDTH, b.width) && b.y >= area.y - 16 && b.y <= area.y + area.height - CASCADE_STEP;
  });
  const lost = boundsList.filter((b) => !reachable(b));
  if (!lost.length) return boundsList.map((b) => ({ ...b }));

  const left = Math.min(...lost.map((b) => b.x));
  const top = Math.min(...lost.map((b) => b.y));
  const scaleX = Math.min(1, fallbackArea.width / (Math.max(...lost.map((b) => b.x + b.width)) - left));
  const scaleY = Math.min(1, fallbackArea.height / (Math.max(...lost.map((b) => b.y + b.height)) - top));
  return boundsList.map((b) => {
    if (!lost.includes(b)) return { ...b };
    const width = Math.round(clamp(b.width * scaleX, Math.min(MIN_WIDTH, fallbackArea.width), fallbackArea.width));
    const height = Math.round(clamp(b.height * scaleY, Math.min(MIN_HEIGHT, fallbackArea.height), fallbackArea.height));
    return {
      x: Math.min(fallbackArea.x + Math.round((b.x - left) * scaleX), fallbackArea.x + fallbackArea.width - width),
      y: Math.min(fallbackArea.y + Math.round((b.y - top) * scaleY), fallbackArea.y + fallbackArea.height - height),
      width, height,
    };
  });
}

module.exports = { layout, bringOnScreen };

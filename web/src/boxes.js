/** Find lines of text in the reading model's probability map. Follows RapidOCR's settings. */
const SURE = 0.3, BOX_SURE = 0.5, GROW = 1.6;

/** Tightest rotated rectangle around points: { x, y, w, h, ux, uy }, where (ux, uy) points along the text. */
export function tightRect(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => {
    const out = [];
    for (const p of list) {
      while (out.length > 1 && cross(out.at(-2), out.at(-1), p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  let best = null;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) return;
    let ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    if (Math.abs(ux) < Math.abs(uy)) [ux, uy] = [-uy, ux];
    if (ux < 0) { ux = -ux; uy = -uy; }
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * ux + y * uy, v = y * ux - x * uy;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    if (best && (u1 - u0) * (v1 - v0) >= best.w * best.h) return;
    const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
    best = { x: u * ux - v * uy, y: u * uy + v * ux, w: u1 - u0, h: v1 - v0, ux, uy };
  });
  return best;
}

function average(map, width, height, { x, y, w, h, ux, uy }) {
  const rx = (w * Math.abs(ux) + h * Math.abs(uy)) / 2, ry = (w * Math.abs(uy) + h * Math.abs(ux)) / 2;
  let sum = 0, n = 0;
  for (let j = Math.max(0, Math.floor(y - ry)); j <= Math.min(height - 1, Math.ceil(y + ry)); j++) {
    for (let i = Math.max(0, Math.floor(x - rx)); i <= Math.min(width - 1, Math.ceil(x + rx)); i++) {
      const dx = i - x, dy = j - y;
      if (Math.abs(dx * ux + dy * uy) <= w / 2 + 0.5 && Math.abs(dy * ux - dx * uy) <= h / 2 + 0.5) { sum += map[j * width + i]; n++; }
    }
  }
  return n ? sum / n : 0;
}

export function findBoxes(map, width, height) {
  const ink = new Uint8Array(map.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (map[y * width + x] <= SURE) continue;
      // Thicken by a pixel so broken strokes join up.
      for (const [i, j] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) if (i < width && j < height) ink[j * width + i] = 1;
    }
  }
  const boxes = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start]) continue;
    const rows = new Map(), stack = [start];
    ink[start] = 0;
    while (stack.length) {
      const at = stack.pop(), x = at % width, y = (at - x) / width;
      const row = rows.get(y);
      if (row) { row[0] = Math.min(row[0], x); row[1] = Math.max(row[1], x); } else rows.set(y, [x, x]);
      for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) {
          if (ink[j * width + i]) { ink[j * width + i] = 0; stack.push(j * width + i); }
        }
      }
    }
    const box = tightRect([...rows].flatMap(([y, [a, b]]) => [[a, y], [b, y]]));
    if (!box || Math.min(box.w, box.h) < 3 || average(map, width, height, box) < BOX_SURE) continue;
    const grow = box.w * box.h * GROW / (2 * (box.w + box.h));
    boxes.push({ ...box, w: box.w + 2 * grow, h: box.h + 2 * grow });
  }
  return readingOrder(boxes);
}

/** Top to bottom, then left to right among boxes on the same line. */
export function readingOrder(boxes) {
  const lines = [];
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    const line = lines.at(-1);
    if (line && box.y - line[0].y < Math.min(box.h, line[0].h) / 2) line.push(box);
    else lines.push([box]);
  }
  return lines.flatMap(line => line.sort((a, b) => a.x - b.x));
}

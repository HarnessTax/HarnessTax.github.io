// Shared two-line endpoint labels (model over harness) for the Part I cards.
//
// placeLabels() works in pixel space so the same boxes serve the animated SVG
// frontier and the plotly figures: a label first tries the near positions
// around its marker, and when every one of them collides it is pushed
// outwards and tied back with a leader. labelAnnotation() turns a placed box
// into a plotly annotation; the SVG renderer draws the box directly.

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
export const LABEL = {
  modelFont: `600 12px ${FONT}`,
  harnessFont: `400 11px ${FONT}`,
  pad: 4,
  baseline1: 11,   // first baseline below the box top (after padding)
  lineGap: 15,     // second baseline below the first
  height: 4 + 11 + 15 + 3 + 4,
};
export const NEAR_ORDER = {
  // frontier points are monotone and the staircase arrives from below and
  // leaves to the right, so the quadrant above-left of a frontier point is
  // free: labels go above or left of their badge, never below-right; a label
  // that fits nowhere near is pushed out upward with a leader (bias)
  frontier: ['above-left', 'above-center', 'middle-left', 'above-right', 'below-left', 'below-center'],
  // curve endpoints read best with the label trailing to the right
  endpoint: ['middle-right', 'above-right', 'below-right', 'above-left', 'below-left', 'above-center', 'below-center', 'middle-left'],
};

let measureCtx = null;
export function textWidth(text, font) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export function intersects(a, b, pad = 0) {
  return !(a.x1 + pad <= b.x0 || b.x1 + pad <= a.x0 || a.y1 + pad <= b.y0 || b.y1 + pad <= a.y0);
}

// Does the segment (x1, y1) → (x2, y2) cross the box (padded by `pad`)?
// Liang–Barsky clipping; used so leader lines never run through labels.
export function segmentHitsBox(x1, y1, x2, y2, box, pad = 0) {
  const xmin = box.x0 - pad;
  const xmax = box.x1 + pad;
  const ymin = box.y0 - pad;
  const ymax = box.y1 + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, x1 - xmin) && clip(dx, xmax - x1) && clip(-dy, y1 - ymin) && clip(dy, ymax - y1);
}

export function labelSize(model, harness) {
  const w = Math.max(textWidth(model, LABEL.modelFont), textWidth(harness, LABEL.harnessFont));
  // home: each line's width in the label's type and in the phone's smaller one, and the text, for placeNarrow
  const lw = [[model, LABEL.modelFont], [harness, LABEL.harnessFont], [model, SMALL.modelFont], [harness, SMALL.harnessFont]].map(([t, f]) => Math.ceil(textWidth(t, f)));
  return { w: Math.ceil(w) + LABEL.pad * 2, h: LABEL.height, lw, text: [model, harness] };
}

export function escapeHTML(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Do the segments a and b ({ x1, y1, x2, y2 }) cross each other (properly,
// at an interior point of both)? Two leaders must not.
export function segmentsCross(a, b) {
  const side = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = side(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d2 = side(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const d3 = side(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d4 = side(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

// The placer's prices. Words are the one thing a label may never cover, so a
// label on another label, a leader through a label or two leaders crossing
// cost WORDS; a leader itself costs LEADER plus a step per ring travelled, so
// a label sits beside its marker over a curve, a staircase or a dimmed badge
// rather than take a leader, and takes a leader only where every seat beside
// the marker would block words or pile up several such things. Callers price
// their own obstacles on the same scale: tick text and captions at WORDS, a
// highlighted badge about 12, a staircase about 10, a highlighted curve about
// 6, a dimmed badge 4 to 6, a faint curve about 2, a whisker about 4.
export const COST = { words: 40, bounds: 100, leader: 16, ring: 1.5, anchor: 0.5, slide: 0.6, spare: 2 };
const RING = 14; // px a pushed-out label travels per ring
const DIRS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// items: [{ px, py, w, h, r? }] in pixel space (r = marker radius, default 7);
// geo: { W, H, l, b } plot bounds.
// opts.order: near-position preference (a NEAR_ORDER entry; the other
// anchors follow it at a small extra price);
// opts.sequence: 'given' (settle in item order) or 'x-desc' (rightmost first);
// opts.obstacles: [{ x0, y0, x1, y1, weight, group? }] extra boxes to avoid
// (boxes sharing a `group`, the segments of one curve, charge a label once);
// opts.markers: extra marker boxes ({ ..., weight }) besides the labelled ones;
// opts.gap: px between the marker's edge and the label (default 2);
// opts.bias: { right, down } surcharges on a pushed-out seat in those
// directions, or 'top-left' for { right: 6, down: 12 } (a frontier label stays
// above or left of its point, where it is expected; endpoint labels take less);
// opts.reach: rings a pushed-out label may travel (default 8).
// Returns one { x0, y0, x1, y1, cx, cy, leader } per item.
//
// Every label gets a candidate seat list: the eight anchors beside its marker,
// the four cardinal ones also slid a third of the label along the marker or a
// third of its height away from it (so two labels stacked marker over marker
// need no leader), and pushed-out seats on rings around it, each tied back
// with a leader. A seat's
// own price is what it covers (bounds, markers, obstacles) plus the leader's
// price and what the leader runs over; pairs of labels price each other for
// covering, leaders through the other's words and crossing leaders. The
// assignment is settled by coordinate descent from each label's cheapest own
// seat, then any pair still in conflict is re-seated jointly over both lists.
// The search is deterministic, so the SVG story and the plotly figure, which
// place the same items, agree.
export function placeLabels(items, geo, opts = {}) {
  if (geo.W < NARROW) return placeNarrow(items, geo, opts); // home: a phone's plot (below)
  const gap = opts.gap == null ? 2 : opts.gap;
  const reach = opts.reach == null ? 8 : opts.reach;
  // clearance from the marker's centre: its radius plus the gap, so a label
  // keeps the same visual distance from a marker of any size
  const off = (p) => (p.r || 7) + gap;
  const order = (opts.order || NEAR_ORDER.endpoint).slice();
  for (const name of Object.keys(ANCHORS)) if (!order.includes(name)) order.push(name);
  const spare = (opts.order || NEAR_ORDER.endpoint).length; // anchors past the caller's list cost a little more
  // a pushed-out label goes up or left when it can: below costs most, right less
  const bias = opts.bias === 'top-left' ? { right: 6, down: 12 } : { right: 0, down: 0, ...(opts.bias || {}) };
  const biasPenalty = (ux, uy) => (ux > 0 ? bias.right : 0) + (uy > 0 ? bias.down : 0);
  const own = items.map((p) => { const r = p.r || 7; return { x0: p.px - r, x1: p.px + r, y0: p.py - r, y1: p.py + r, weight: 12 }; });
  const markers = own.concat(opts.markers || []);
  const obstacles = opts.obstacles || [];
  const n = items.length;
  const outOfBounds = (bx) => bx.x0 < geo.l - 2 || bx.x1 > geo.W - 2 || bx.y0 < 0 || bx.y1 > geo.H - geo.b + 2;

  const cands = items.map((p, i) => {
    // only the markers and obstacles within this label's furthest seat matter
    const span = off(p) + RING * reach + Math.max(p.w, p.h) + 4;
    const env = { x0: p.px - span, x1: p.px + span, y0: p.py - span, y1: p.py + span };
    const near = (list) => list.map((q, j) => [q, j]).filter(([q]) => intersects(env, q, 2));
    const ms = near(markers).filter(([, j]) => j !== i);
    const obs = near(obstacles);
    const list = [];
    const add = (x0, y0, leader, how, price) => {
      const box = { x0, y0, x1: x0 + p.w, y1: y0 + p.h };
      let s = price;
      if (outOfBounds(box)) s += COST.bounds;
      for (const [m] of ms) if (intersects(box, m, 1)) s += m.weight;
      const charged = new Set();
      for (const [q] of obs) {
        if (!intersects(box, q, 2)) continue;
        if (q.group != null) { if (charged.has(q.group)) continue; charged.add(q.group); }
        s += q.weight;
      }
      let seg = null;
      if (leader) {
        const e = edgePoint(box, p.px, p.py);
        seg = { x1: p.px, y1: p.py, x2: e.x, y2: e.y };
        for (const [m] of ms) if (segmentHitsBox(seg.x1, seg.y1, seg.x2, seg.y2, m, 0)) s += m.weight;
        // a leader keeps off word obstacles (tick text, captions) like a label does
        for (const [q] of obs) if (q.weight >= COST.words && segmentHitsBox(seg.x1, seg.y1, seg.x2, seg.y2, q, 1)) s += q.weight;
      }
      list.push({ box, s, leader, seg, how });
    };
    order.forEach((name, a) => {
      const base = ANCHORS[name](p, off(p));
      const price = a * COST.anchor + (a >= spare ? COST.spare : 0);
      add(base.x0, base.y0, false, `near:${name}`, price);
      for (const [dx, dy] of SLIDES[name] || []) {
        add(base.x0 + dx * (p.w / 3), base.y0 + dy * (p.h / 3), false, `near:${name}${dx > 0 || dy > 0 ? '+' : '-'}`, price + COST.slide);
      }
      const away = AWAY[name];
      if (away) add(base.x0 + away[0] * (p.h / 3), base.y0 + away[1] * (p.h / 3), false, `near:${name}>`, price + COST.slide);
    });
    for (let k = 1; k <= reach; k++) {
      const r = off(p) + RING * k;
      for (const [ux, uy] of DIRS) {
        const cx = p.px + ux * (r + (p.w / 2) * Math.abs(ux));
        const cy = p.py + uy * (r * 0.8 + (p.h / 2) * Math.abs(uy));
        add(cx - p.w / 2, cy - p.h / 2, true, `pushed:${ux},${uy}:k${k}`, COST.leader + COST.ring * k + biasPenalty(ux, uy));
      }
    }
    return list;
  });

  // what two seated labels cost each other
  const pair = (a, b) => {
    let s = 0;
    if (intersects(a.box, b.box, 2)) s += COST.words;
    if (a.seg && segmentHitsBox(a.seg.x1, a.seg.y1, a.seg.x2, a.seg.y2, b.box, 1)) s += COST.words;
    if (b.seg && segmentHitsBox(b.seg.x1, b.seg.y1, b.seg.x2, b.seg.y2, a.box, 1)) s += COST.words;
    if (a.seg && b.seg && segmentsCross(a.seg, b.seg)) s += COST.words;
    return s;
  };

  const sequence = items.map((_, i) => i);
  if (opts.sequence === 'x-desc') sequence.sort((a, b) => items[b].px - items[a].px);
  const choice = cands.map((list) => list.reduce((best, c, k) => (c.s < list[best].s ? k : best), 0));
  const seated = (i) => cands[i][choice[i]];
  const priceOf = (i, c) => {
    let s = c.s;
    for (let j = 0; j < n; j++) if (j !== i) s += pair(c, seated(j));
    return s;
  };
  const sweep = () => {
    let changed = false;
    for (const i of sequence) {
      let best = choice[i];
      let bestS = priceOf(i, seated(i));
      cands[i].forEach((c, k) => { const s = priceOf(i, c); if (s < bestS - 1e-9) { bestS = s; best = k; } });
      if (best !== choice[i]) { choice[i] = best; changed = true; }
    }
    return changed;
  };
  for (let round = 0; round < 8 && sweep(); round++);
  // Pairs are then re-seated together: every seat of one against every seat
  // of the other, the rest of the labels held where they are. In a small set
  // every pair gets this (two labels that both want the same spot settle
  // with one stepping down to a poor seat, when a half-step by each would
  // seat both well); in a large set only pairs still in conflict do.
  const jointPass = n <= 8;
  let moved = true;
  for (let round = 0; round < 3 && moved; round++) {
    moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = seated(i);
        const b = seated(j);
        if (!jointPass && pair(a, b) === 0) continue;
        const others = sequence.filter((k) => k !== i && k !== j).map(seated);
        const rest = (c) => others.reduce((s, o) => s + pair(c, o), 0);
        const costI = cands[i].map((c) => c.s + rest(c));
        const costJ = cands[j].map((c) => c.s + rest(c));
        let best = { s: costI[choice[i]] + costJ[choice[j]] + pair(a, b), ci: choice[i], cj: choice[j] };
        cands[i].forEach((ci, x) => {
          if (costI[x] >= best.s) return;
          cands[j].forEach((cj, y) => {
            const s = costI[x] + costJ[y] + pair(ci, cj);
            if (s < best.s - 1e-9) best = { s, ci: x, cj: y };
          });
        });
        if (best.ci !== choice[i] || best.cj !== choice[j]) { choice[i] = best.ci; choice[j] = best.cj; sweep(); moved = true; }
      }
    }
  }
  return items.map((p, i) => {
    const c = seated(i);
    return { ...c.box, cx: (c.box.x0 + c.box.x1) / 2, cy: (c.box.y0 + c.box.y1) / 2, leader: c.leader, how: `${c.how}:${priceOf(i, c).toFixed(1)}` };
  });
}

// home: a phone's plot is 190 to 260 px wide inside its axes, two or three labels across. There the blog's prices
// print labels over each other (covering a label's words costs less than a long leader) and over badges (a
// labelled badge costs less than any leader). Under NARROW px of figure width placeNarrow seats the labels instead:
// - a label never covers another label, tick text or a labelled badge; a leader never runs through a label or a
//   labelled badge, and two leaders never cross. A label stays clear of the other labelled badges, so it never
//   reads as theirs. It covers an unlabelled badge only where a leader would cost more, and in the overview (the
//   frontier labelled; the dominated badges, smaller, drawn at full strength) such a badge costs more still;
// - besides the seats beside its badge (also slid along it, and moved back inside the plot at an edge), a label
//   may sit anywhere on a lattice over the plot within a leader's reach;
// - when every label repeats a line (one harness or one model picked, which its pill already says), that line is
//   left out. When the labels still do not fit, they take a smaller type (SMALL); a label that fits nowhere is left
//   out (box.hidden), a dominated system's before a frontier system's.
// The seats are chosen by a search for the cheapest seating in which nothing is covered that must not be (the
// label with the fewest seats left goes next, and each seat it takes strikes out the seats it would clash with),
// within a fixed budget. It is deterministic, so the story and the plotly figure still agree. Wider figures
// (desktop, tablet) keep the blog's placer, unchanged. The story (frontier.js) draws the overview's labels in the
// label's own type whatever the box says; on every benchmark those fit in it from a 360 px phone up. (On a 320 px
// phone Terminal-Bench 4.0's overview takes the smaller type, and for the story's six seconds its words run up to
// 5 px past their boxes.)
const NARROW = 520;
const N_COST = { words: 400, own: 120, bounds: 1000, near: 14, lit: 20, small: 40 };
const N_GRID = 14; // px between the lattice's seats
const N_STEPS = 50000; // seat comparisons per seating, at most
const N_SLIDES = {
  'above-center': [[-1, 0], [-0.5, 0], [0.5, 0], [1, 0]],
  'below-center': [[-1, 0], [-0.5, 0], [0.5, 0], [1, 0]],
  'middle-left': [[0, -1], [0, -0.5], [0, 0.5], [0, 1]],
  'middle-right': [[0, -1], [0, -0.5], [0, 0.5], [0, 1]],
};
// the smaller type: an 11 px model name over a 10 px harness
export const SMALL = { modelFont: `600 11px ${FONT}`, harnessFont: `400 10px ${FONT}`, pad: 3, height: 34, one: 21 };
const ONE = 24; // a one-line label's height in the label's own type
// a label's size with `lines` ('both', 'model': harness left out, 'harness': model left out), in its own type or
// the small one (p.lw: labelSize's line widths)
function formSize(p, lines, small) {
  const m = p.lw[small ? 2 : 0];
  const hn = p.lw[small ? 3 : 1];
  const pad = small ? SMALL.pad : LABEL.pad;
  const w = lines === 'model' ? m : lines === 'harness' ? hn : Math.max(m, hn);
  const h = lines === 'both' ? (small ? SMALL.height : LABEL.height) : small ? SMALL.one : ONE;
  return { w: w + pad * 2, h };
}

function placeNarrow(items, geo, opts) {
  const n = items.length;
  const measured = items.every((p) => p.lw && p.text);
  // the line every label repeats, if any, is left out
  let lines = 'both';
  if (measured && n > 1) {
    if (items.every((p) => p.text[1] === items[0].text[1])) lines = 'model';
    else if (items.every((p) => p.text[0] === items[0].text[0])) lines = 'harness';
  }
  // the overview: every labelled badge larger than every other badge (the caller's boxes are a badge's radius + 1)
  const smallest = Math.min(...items.map((p) => p.r || 7));
  const overview = (opts.markers || []).every((m) => (m.x1 - m.x0) / 2 - 1 < smallest);
  const run = (small, hidden) => {
    const sized = measured ? items.map((p) => ({ ...p, ...formSize(p, lines, small) })) : items;
    const res = seatNarrow(sized, geo, opts, hidden, overview ? N_COST.lit : 0);
    return { ...res, small, cost: res.cost + (small ? N_COST.small * n : 0) };
  };
  let best = run(false, null);
  if (!best.clean && measured) {
    const r = run(true, null);
    if (r.clean || r.cost < best.cost) best = r;
  }
  // labels that fit nowhere are left out one at a time: a dominated system's (a small badge) before a frontier
  // system's, the one in the most trouble first
  const hidden = new Set();
  while (!best.clean && hidden.size < n - 1) {
    const out = items.map((_, i) => i).filter((i) => !hidden.has(i) && best.trouble[i] > 0)
      .sort((a, b) => (items[a].r || 7) - (items[b].r || 7) || best.trouble[b] - best.trouble[a] || a - b);
    if (!out.length) break;
    hidden.add(out[0]);
    best = run(best.small, hidden);
  }
  return best.boxes.map((b, i) => ({ ...b, lines, small: best.small, ...(hidden.has(i) ? { hidden: true } : {}) }));
}

// does the segment cross the box (padded)? a bounding-box test first, the exact one only when that passes
const segHits = (seg, b, pad) => !(Math.max(seg.x1, seg.x2) < b.x0 - pad || Math.min(seg.x1, seg.x2) > b.x1 + pad
  || Math.max(seg.y1, seg.y2) < b.y0 - pad || Math.min(seg.y1, seg.y2) > b.y1 + pad)
  && segmentHitsBox(seg.x1, seg.y1, seg.x2, seg.y2, b, pad);

// One seating of `items` (sized for their form) under the phone's prices; labels in `hidden` are left out, and an
// unlabelled badge costs at least `badge`. Returns { boxes, cost, trouble (per label: the price of what it covers
// that must not be covered), clean (no trouble anywhere) }.
function seatNarrow(items, geo, opts, hidden, badge) {
  const n = items.length;
  const gap = opts.gap == null ? 2 : opts.gap;
  const reach = RING * (opts.reach == null ? 8 : opts.reach); // px a leader may run
  const own = items.map((p) => { const r = p.r || 7; return { x0: p.px - r, x1: p.px + r, y0: p.py - r, y1: p.py + r, weight: N_COST.own }; });
  // badges drawn over each other (the same cost and rate) make one stack: each label of the stack sits beside the
  // whole stack and covers none of it
  const stack = items.map((p) => items.map((q, j) => [q, j])
    .filter(([q]) => Math.hypot(q.px - p.px, q.py - p.py) < Math.max(p.r || 7, q.r || 7)).map(([, j]) => j));
  const hulls = stack.map((js) => ({
    x0: Math.min(...js.map((j) => own[j].x0)), y0: Math.min(...js.map((j) => own[j].y0)),
    x1: Math.max(...js.map((j) => own[j].x1)), y1: Math.max(...js.map((j) => own[j].y1)),
  }));
  const off = items.map((p, i) => gap + Math.max(p.r || 7, p.px - hulls[i].x0, hulls[i].x1 - p.px, p.py - hulls[i].y0, hulls[i].y1 - p.py));
  const order = (opts.order || NEAR_ORDER.endpoint).slice();
  for (const name of Object.keys(ANCHORS)) if (!order.includes(name)) order.push(name);
  const spare = (opts.order || NEAR_ORDER.endpoint).length;
  const bias = opts.bias === 'top-left' ? { right: 6, down: 12 } : { right: 0, down: 0, ...(opts.bias || {}) };
  const biasPenalty = (ux, uy) => (ux > 0 ? bias.right : 0) + (uy > 0 ? bias.down : 0);
  const markers = own.concat((opts.markers || []).map((m) => ({ ...m, weight: Math.max(m.weight, badge) })));
  const obstacles = (opts.obstacles || []).map((q) => (q.weight >= COST.words ? { ...q, weight: N_COST.words } : q));
  const live = items.map((_, i) => !(hidden && hidden.has(i)));
  const lo = { x: geo.l - 2, y: 0 };
  const hi = { x: geo.W - 2, y: geo.H - geo.b + 2 };

  const cands = items.map((p, i) => {
    if (!live[i]) return [];
    // only what lies within this label's furthest seat matters
    const span = off[i] + reach + Math.max(p.w, p.h) + 4;
    const env = { x0: p.px - span, x1: p.px + span, y0: p.py - span, y1: p.py + span };
    const ms = markers.map((m, j) => [m, j]).filter(([m, j]) => !stack[i].includes(j) && intersects(env, m, 8));
    const obs = obstacles.filter((q) => intersects(env, q, 2));
    const mine = hulls[i];
    const list = [];
    const add = (x0, y0, leader, how, price) => {
      const box = { x0, y0, x1: x0 + p.w, y1: y0 + p.h };
      let s = price;
      let hard = box.x0 < lo.x || box.x1 > hi.x || box.y0 < lo.y || box.y1 > hi.y || intersects(box, mine, 1);
      if (hard) s += N_COST.bounds;
      for (const [m, j] of ms) {
        if (intersects(box, m, 1)) { s += m.weight; if (j < n) hard = true; } else if (j < n && intersects(box, m, 7)) s += N_COST.near;
      }
      const charged = new Set();
      for (const q of obs) {
        if (!intersects(box, q, 2)) continue;
        if (q.weight >= N_COST.words) hard = true;
        if (q.group != null) { if (charged.has(q.group)) continue; charged.add(q.group); }
        s += q.weight;
      }
      let seg = null;
      if (leader) {
        const e = edgePoint(box, p.px, p.py);
        seg = { x1: p.px, y1: p.py, x2: e.x, y2: e.y };
        for (const [m, j] of ms) if (segHits(seg, m, 0)) { s += m.weight; if (j < n) hard = true; }
        // a leader keeps off words, and crossing a line (the staircase, a whisker) costs what covering it does
        const crossed = new Set();
        for (const q of obs) {
          const words = q.weight >= N_COST.words;
          if (!segHits(seg, q, words ? 1 : 0)) continue;
          if (words) { s += q.weight; hard = true; continue; }
          if (q.group != null) { if (crossed.has(q.group)) continue; crossed.add(q.group); }
          s += q.weight;
        }
      }
      const hull = seg ? { x0: Math.min(box.x0, seg.x1), y0: Math.min(box.y0, seg.y1), x1: Math.max(box.x1, seg.x1), y1: Math.max(box.y1, seg.y1) } : box;
      list.push({ box, s, leader, seg, how, hull, hard });
    };
    // a seat beside the badge, and the same seat moved back inside the plot where it runs past an edge (still
    // beside the badge, it needs no leader)
    const beside = (x0, y0, how, price) => {
      add(x0, y0, false, how, price);
      const cx0 = Math.min(Math.max(x0, lo.x), hi.x - p.w);
      const cy0 = Math.min(Math.max(y0, lo.y), hi.y - p.h);
      if (cx0 === x0 && cy0 === y0) return;
      const far = Math.max(cx0 - p.px, p.px - cx0 - p.w, cy0 - p.py, p.py - cy0 - p.h) > off[i] + 2;
      add(cx0, cy0, far, `${how}|in`, price + (far ? COST.leader : COST.slide));
    };
    order.forEach((name, a) => {
      const base = ANCHORS[name](p, off[i]);
      const price = a * COST.anchor + (a >= spare ? COST.spare : 0);
      beside(base.x0, base.y0, `near:${name}`, price);
      for (const [dx, dy] of N_SLIDES[name] || []) {
        beside(base.x0 + dx * (p.w / 3), base.y0 + dy * (p.h / 3), `near:${name}${dx + dy > 0 ? '+' : '-'}${Math.abs(dx + dy)}`, price + COST.slide * Math.abs(dx + dy));
      }
      const away = AWAY[name];
      if (away) beside(base.x0 + away[0] * (p.h / 3), base.y0 + away[1] * (p.h / 3), `near:${name}>`, price + COST.slide);
    });
    // the lattice: a leader's price grows with its length, as on the blog's rings
    for (let cy = lo.y + p.h / 2; cy <= hi.y - p.h / 2; cy += N_GRID) {
      for (let cx = lo.x + p.w / 2; cx <= hi.x - p.w / 2; cx += N_GRID) {
        const gx = Math.max(Math.abs(cx - p.px) - p.w / 2, 0);
        const gy = Math.max(Math.abs(cy - p.py) - p.h / 2, 0);
        const d = Math.hypot(gx, gy); // from the badge's centre to the box
        if (d < off[i] + RING / 2 || d > off[i] + reach) continue;
        const ux = gx > 0 ? Math.sign(cx - p.px) : 0;
        const uy = gy > 0 ? Math.sign(cy - p.py) : 0;
        add(cx - p.w / 2, cy - p.h / 2, true, `grid:${Math.round(cx)},${Math.round(cy)}`, COST.leader + (COST.ring * (d - off[i])) / RING + biasPenalty(ux, uy));
      }
    }
    // cheapest first (the sort is stable: generation order among equals)
    return list.sort((a, b) => a.s - b.s);
  });

  // what two seated labels cost each other
  const pair = (a, b) => {
    if (!intersects(a.hull, b.hull, 3)) return 0;
    let s = 0;
    if (intersects(a.box, b.box, 2)) s += N_COST.words;
    if (a.seg && segHits(a.seg, b.box, 1)) s += N_COST.words;
    if (b.seg && segHits(b.seg, a.box, 1)) s += N_COST.words;
    if (a.seg && b.seg && segmentsCross(a.seg, b.seg)) s += N_COST.words;
    return s;
  };

  const seq = items.map((_, i) => i).filter((i) => live[i]);
  const choice = items.map(() => 0);
  // the cheapest seating with no trouble: the label with the fewest seats left goes next, trying its seats
  // cheapest first, and each seat strikes out the other labels' seats it would clash with
  let bound = Infinity;
  let found = null;
  let steps = 0;
  const pick = items.map(() => -1);
  const search = (doms, cost) => {
    let next = -1;
    let lb = cost;
    for (const i of seq) {
      if (pick[i] >= 0) continue;
      if (!doms[i].length) return;
      lb += cands[i][doms[i][0]].s;
      if (next < 0 || doms[i].length < doms[next].length) next = i;
    }
    if (next < 0) { bound = cost; found = pick.slice(); return; }
    if (lb >= bound - 1e-9) return;
    const floor = lb - cands[next][doms[next][0]].s;
    for (const x of doms[next]) {
      const c = cands[next][x];
      if (floor + c.s >= bound - 1e-9 || steps > N_STEPS) break;
      const narrowed = doms.slice();
      let dead = false;
      for (const j of seq) {
        if (pick[j] >= 0 || j === next) continue;
        steps += doms[j].length;
        narrowed[j] = doms[j].filter((y) => pair(c, cands[j][y]) === 0);
        if (!narrowed[j].length) { dead = true; break; }
      }
      if (dead) continue;
      pick[next] = x;
      search(narrowed, cost + c.s);
      pick[next] = -1;
    }
  };
  const dom = items.map((_, i) => cands[i].map((c, x) => (c.hard ? -1 : x)).filter((x) => x >= 0));
  if (seq.every((i) => dom[i].length)) search(dom, 0);
  if (found) seq.forEach((i) => { choice[i] = found[i]; });
  else {
    // no clean seating: each label in turn takes its cheapest seat given the others, a few rounds
    for (let round = 0; round < 4; round++) {
      let changed = false;
      for (const i of seq) {
        let best = choice[i];
        let bestS = Infinity;
        cands[i].forEach((c, x) => {
          if (c.s >= bestS) return;
          let s = c.s;
          for (const j of seq) if (j !== i && (round > 0 || j < i)) s += pair(c, cands[j][choice[j]]);
          if (s < bestS - 1e-9) { bestS = s; best = x; }
        });
        if (best !== choice[i]) { choice[i] = best; changed = true; }
      }
      if (!changed) break;
    }
  }

  let cost = 0;
  const trouble = items.map(() => 0);
  seq.forEach((i, t) => {
    const c = cands[i][choice[i]];
    cost += c.s;
    if (c.hard) trouble[i] += c.s;
    for (let u = 0; u < t; u++) {
      const j = seq[u];
      const q = pair(c, cands[j][choice[j]]);
      cost += q;
      trouble[i] += q;
      trouble[j] += q;
    }
  });
  const boxes = items.map((p, i) => {
    if (!live[i]) return { x0: p.px, y0: p.py, x1: p.px, y1: p.py, cx: p.px, cy: p.py, leader: false, how: 'left out' };
    const c = cands[i][choice[i]];
    return { ...c.box, cx: (c.box.x0 + c.box.x1) / 2, cy: (c.box.y0 + c.box.y1) / 2, leader: c.leader, how: `${c.how}:${c.s.toFixed(1)}` };
  });
  return { boxes, cost, trouble, clean: trouble.every((t) => t === 0) };
}

// the eight seats beside a marker, given the label's size and the clearance
// `d` from the marker's centre
const ANCHORS = {
  'above-left': (p, d) => ({ x0: p.px - d - p.w, y0: p.py - d - p.h }),
  'above-right': (p, d) => ({ x0: p.px + d, y0: p.py - d - p.h }),
  'below-right': (p, d) => ({ x0: p.px + d, y0: p.py + d }),
  'below-left': (p, d) => ({ x0: p.px - d - p.w, y0: p.py + d }),
  'above-center': (p, d) => ({ x0: p.px - p.w / 2, y0: p.py - d - p.h }),
  'below-center': (p, d) => ({ x0: p.px - p.w / 2, y0: p.py + d }),
  'middle-right': (p, d) => ({ x0: p.px + d, y0: p.py - p.h / 2 }),
  'middle-left': (p, d) => ({ x0: p.px - d - p.w, y0: p.py - p.h / 2 }),
};
// the cardinal seats also slide a third of the label along the marker's edge
const SLIDES = {
  'above-center': [[-1, 0], [1, 0]],
  'below-center': [[-1, 0], [1, 0]],
  'middle-left': [[0, -1], [0, 1]],
  'middle-right': [[0, -1], [0, 1]],
};
// and a third of the label's height further from the marker
const AWAY = {
  'above-center': [0, -1],
  'below-center': [0, 1],
  'middle-left': [-1, 0],
  'middle-right': [1, 0],
};

// Point where the segment (px, py) → box centre crosses the box edge. Plotly
// clips an annotation arrow there, so SVG leaders drawn to it coincide.
export function edgePoint(box, px, py) {
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const dx = px - cx;
  const dy = py - cy;
  let t = 1;
  if (dx) t = Math.min(t, ((dx > 0 ? box.x1 : box.x0) - cx) / dx);
  if (dy) t = Math.min(t, ((dy > 0 ? box.y1 : box.y0) - cy) / dy);
  return { x: cx + dx * t, y: cy + dy * t };
}

// How the two lines sit inside their box: ragged toward the point, so a
// label left of its point ends beside it and one right of it starts beside it.
export function labelAlign(box, px) {
  if (box.x1 <= px + 2) return 'right';
  if (box.x0 >= px - 2) return 'left';
  return 'center';
}
// the SVG x and text-anchor for that alignment
export function labelTextAnchor(box, px) {
  const align = labelAlign(box, px);
  if (align === 'right') return { x: box.x1 - LABEL.pad, anchor: 'end' };
  if (align === 'center') return { x: (box.x0 + box.x1) / 2, anchor: 'middle' };
  return { x: box.x0 + LABEL.pad, anchor: 'start' };
}

// Plotly annotation for a two-line label in `box` (pixel space) attached to
// the data point (x, y) whose pixel position is (px, py).
export function labelAnnotation({ x, y, px, py, model, harness, box, colors }) {
  // home: on a phone a label may keep one line, take the smaller type or be left out (placeNarrow)
  const lines = box.lines || 'both';
  const pad = box.small ? SMALL.pad : LABEL.pad;
  const size = box.small ? 11 : 12;
  const text = lines === 'model' ? `<b>${escapeHTML(model)}</b>`
    : lines === 'harness' ? escapeHTML(harness)
      : `<b>${escapeHTML(model)}</b><br><span style="font-size:${size - 1}px;color:${colors.ink2}">${escapeHTML(harness)}</span>`;
  const font = lines === 'harness' ? { color: colors.ink2, size: size - 1, family: FONT } : { color: colors.ink, size, family: FONT };
  const base = { x, y, text, align: labelAlign(box, px), font, captureevents: false, ...(box.hidden ? { visible: false } : {}) };
  if (box.leader) {
    return {
      ...base, showarrow: true, ax: box.cx - px, ay: box.cy - py,
      arrowhead: 0, arrowwidth: 1, arrowcolor: colors.muted, standoff: 7,
      xanchor: 'center', yanchor: 'middle',
    };
  }
  return {
    ...base, showarrow: false, xanchor: 'left', yanchor: 'top',
    xshift: box.x0 + pad - px - 1, yshift: py - box.y0 - pad + 2, // home: pad
  };
}

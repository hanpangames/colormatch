// Target-pixel selection rule, shared by the game (index.html) and the test view (regiontest/).
//
// A pixel is "eligible" when all of these hold:
//  - it lies inside the edge margin;
//  - it is locally flat: over the diamond of pixels within Manhattan distance FLAT_RADIUS, the mean
//    CIE94 colour difference (ΔE94) to the centre is below FLAT_THRESHOLD and no single neighbour
//    reaches FLAT_MAX. ΔE94 is computed from a
//    per-photo Lab cache (each pixel converted once, sRGB linearisation via a 256-entry table), so it
//    costs only a few multiplications per neighbour yet tracks perception (unlike raw RGB sums,
//    which under-rate greys and greens). With a server that bakes picks offline this could move to
//    full ΔE2000 (see DESIGN.md);
//  - its colour is not near-black (V < BLACK_MAX_V) and not near-white (V > WHITE_MIN_V and S < WHITE_MAX_S).
//
// Among eligible candidates, colours far from both black and white are favoured. In CIELAB
// (L 0..100, chroma C = sqrt(a^2+b^2)) the "dullness distance" is
//   d = min( distance to black (0,0,0), distance to white (100,0,0) ) = min( sqrt(L^2+C^2), sqrt((100-L)^2+C^2) )
// and the weight ramps linearly from MIN_WEIGHT at d <= DULL_DIST to MAX_WEIGHT at d >= FULL_DIST.
// Near-black, near-white and pale whitish-blue sky stay low; mid-tone greens, browns, blue-greys
// and vivid colours all rank high. Needs rgb2lab from js/color.js.
//
// Position: the colour weight is multiplied by a position factor. Inside the central third of the
// photo (middle 1/3 of width AND height) it is 1; outside it falls linearly to EDGE_FACTOR at the
// photo edge, by whichever axis is further out. Targets therefore drift toward the middle.
const Picker = (() => {
  const MARGIN = 0.06;          // fraction of width/height excluded at each edge
  const FLAT_RADIUS = 2;        // Manhattan radius of the flatness diamond (12 neighbours)
  const FLAT_THRESHOLD = 2;     // mean ΔE94 to the diamond neighbours that still counts as flat
  const FLAT_MAX = 4;           // ... and no single neighbour may differ by this much or more
  const BLACK_MAX_V = 0.12;     // HSV value below this = too dark
  const WHITE_MIN_V = 0.90;     // HSV value above this ...
  const WHITE_MAX_S = 0.10;     // ... with saturation below this = too white
  const DULL_DIST = 15;         // Lab distance to black/white at or below which weight = MIN_WEIGHT
  const FULL_DIST = 60;         // Lab distance at or above which weight = MAX_WEIGHT
  const MIN_WEIGHT = 1 / 3;     // colour weight of dull colours (3x rarer than the old floor of 1)
  const MAX_WEIGHT = 16;
  const EDGE_FACTOR = 0.2;      // position factor at the photo edge (1 inside the central third)
  const MAX_TRIES = 200;        // random candidates per pick
  const POOL_SIZE = 20;         // eligible candidates gathered before the weighted draw

  // Diamond offsets, centre excluded.
  const DIAMOND = [];
  for (let dy = -FLAT_RADIUS; dy <= FLAT_RADIUS; dy++)
    for (let dx = -FLAT_RADIUS; dx <= FLAT_RADIUS; dx++)
      if ((dx || dy) && Math.abs(dx) + Math.abs(dy) <= FLAT_RADIUS) DIAMOND.push([dx, dy]);

  function bounds(w, h) {
    const mx = Math.max(FLAT_RADIUS, Math.floor(w * MARGIN)), my = Math.max(FLAT_RADIUS, Math.floor(h * MARGIN));
    return { x0: mx, y0: my, x1: w - mx, y1: h - my };   // x in [x0, x1), y in [y0, y1)
  }

  function colorOk(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const v = max / 255, s = max ? (max - min) / max : 0;
    if (v < BLACK_MAX_V) return false;
    if (v > WHITE_MIN_V && s < WHITE_MAX_S) return false;
    return true;
  }

  // ---- per-photo Lab cache (one entry per ImageData; dropped with it) ----
  const LIN = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  const labCache = new WeakMap();
  function labOf(data) {
    let lab = labCache.get(data);
    if (lab) return lab;
    const n = data.length / 4, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), C = new Float32Array(n);
    const f = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      const r = LIN[data[o]], g = LIN[data[o + 1]], b = LIN[data[o + 2]];
      const fx = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047);
      const fy = f(r * 0.2126729 + g * 0.7151522 + b * 0.0721750);
      const fz = f((r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883);
      L[i] = 116 * fy - 16; A[i] = 500 * (fx - fy); B[i] = 200 * (fy - fz);
      C[i] = Math.sqrt(A[i] * A[i] + B[i] * B[i]);
    }
    lab = { L, A, B, C };
    labCache.set(data, lab);
    return lab;
  }

  // Mean ΔE94 (graphic arts weights, the centre pixel as reference) to the diamond neighbours.
  // Neighbour index offsets for a given row width (cached; photos share one width).
  let offW = -1, OFF = null;
  const offsets = w => {
    if (w !== offW) { OFF = Int32Array.from(DIAMOND, ([dx, dy]) => dy * w + dx); offW = w; }
    return OFF;
  };
  // Sum of ΔE94 to the diamond neighbours, stopping early once it reaches `limit`, or returning
  // Infinity as soon as one neighbour reaches `maxOne`.
  function devSum(lab, w, i, limit, maxOne = Infinity) {
    const { L, A, B, C } = lab, off = offsets(w);
    const L1 = L[i], A1 = A[i], B1 = B[i], C1 = C[i];
    const iSC = 1 / (1 + 0.045 * C1), iSH2 = 1 / ((1 + 0.015 * C1) ** 2);
    let sum = 0;
    for (let k = 0; k < off.length; k++) {
      const j = i + off[k];
      const dL = L1 - L[j], dA = A1 - A[j], dB = B1 - B[j], dC = (C1 - C[j]);
      const dH2 = dA * dA + dB * dB - dC * dC;
      const dCs = dC * iSC;
      const e = Math.sqrt(dL * dL + dCs * dCs + (dH2 > 0 ? dH2 * iSH2 : 0));
      if (e >= maxOne) return Infinity;
      sum += e;
      if (sum >= limit) return sum;
    }
    return sum;
  }
  const FLAT_LIMIT = FLAT_THRESHOLD * DIAMOND.length;
  function deviation(data, w, x, y) {
    return devSum(labOf(data), w, y * w + x, Infinity) / DIAMOND.length;
  }
  // { mean, max } ΔE94 to the diamond neighbours (for the test view's pixel info).
  function flatStats(data, w, x, y) {
    const { L, A, B, C } = labOf(data), off = offsets(w), i = y * w + x;
    const iSC = 1 / (1 + 0.045 * C[i]), iSH2 = 1 / ((1 + 0.015 * C[i]) ** 2);
    let sum = 0, max = 0;
    for (let k = 0; k < off.length; k++) {
      const j = i + off[k];
      const dL = L[i] - L[j], dA = A[i] - A[j], dB = B[i] - B[j], dC = C[i] - C[j];
      const dH2 = dA * dA + dB * dB - dC * dC, dCs = dC * iSC;
      const e = Math.sqrt(dL * dL + dCs * dCs + (dH2 > 0 ? dH2 * iSH2 : 0));
      sum += e; if (e > max) max = e;
    }
    return { mean: sum / off.length, max };
  }
  const isFlat = (data, w, x, y) => devSum(labOf(data), w, y * w + x, FLAT_LIMIT, FLAT_MAX) < FLAT_LIMIT;

  const dullFromLC = (L, C) => Math.sqrt(Math.min(L * L, (100 - L) * (100 - L)) + C * C);
  function dullDistance(r, g, b) {
    const [L, A, B] = rgb2lab(r, g, b);
    return dullFromLC(L, Math.hypot(A, B));
  }
  const weightFromDull = d => {
    const t = (d - DULL_DIST) / (FULL_DIST - DULL_DIST);
    return MIN_WEIGHT + (MAX_WEIGHT - MIN_WEIGHT) * Math.max(0, Math.min(1, t));
  };
  const weightOf = (r, g, b) => weightFromDull(dullDistance(r, g, b));

  // 0 inside the central third along one axis, rising linearly to 1 at that axis' edge.
  function edgeDistance(v, size) {
    const lo = size / 3, hi = size * 2 / 3;
    if (v < lo) return (lo - v) / lo;
    if (v > hi) return (v - hi) / (size - hi);
    return 0;
  }
  function positionFactor(x, y, w, h) {
    return 1 - (1 - EDGE_FACTOR) * Math.max(edgeDistance(x + .5, w), edgeDistance(y + .5, h));
  }
  // Final pick weight = colour weight x position factor (MIN_WEIGHT * EDGE_FACTOR .. MAX_WEIGHT).
  const weightAt = (data, w, h, x, y) => {
    const { L, C } = labOf(data), i = y * w + x;
    return weightFromDull(dullFromLC(L[i], C[i])) * positionFactor(x, y, w, h);
  };

  function isEligible(data, w, x, y) {
    const o = (y * w + x) * 4;
    return colorOk(data[o], data[o + 1], data[o + 2]) && isFlat(data, w, x, y);
  }

  // The real pick: gather up to POOL_SIZE eligible random candidates and draw one weighted by
  // colour and position. If none is eligible, fall back to the flattest colour-ok candidate, then to the
  // flattest candidate of all (photo almost entirely black/white).
  function pick(data, w, h) {
    const { x0, y0, x1, y1 } = bounds(w, h);
    const pool = [];
    let bestOk = null, bestAny = null, sum = 0;
    for (let t = 0; t < MAX_TRIES && pool.length < POOL_SIZE; t++) {
      const x = x0 + Math.floor(Math.random() * (x1 - x0));
      const y = y0 + Math.floor(Math.random() * (y1 - y0));
      const o = (y * w + x) * 4, rgb = [data[o], data[o + 1], data[o + 2]];
      const c = { x, y, dev: deviation(data, w, x, y), rgb, weight: weightAt(data, w, h, x, y) };
      if (!bestAny || c.dev < bestAny.dev) bestAny = c;
      if (!colorOk(...rgb)) continue;
      if (!bestOk || c.dev < bestOk.dev) bestOk = c;
      if (isFlat(data, w, x, y)) { pool.push(c); sum += c.weight; }
    }
    if (!pool.length) return bestOk || bestAny;
    let r = Math.random() * sum;
    for (const c of pool) { r -= c.weight; if (r <= 0) return c; }
    return pool[pool.length - 1];
  }

  // Float32Array(w*h) for the test view: 0 = not eligible, otherwise the pick weight (MIN_WEIGHT*EDGE_FACTOR..MAX_WEIGHT).
  function weightMap(data, w, h) {
    const map = new Float32Array(w * h), lab = labOf(data);
    const { x0, y0, x1, y1 } = bounds(w, h);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * w + x, o = i * 4;
      if (colorOk(data[o], data[o + 1], data[o + 2]) && devSum(lab, w, i, FLAT_LIMIT, FLAT_MAX) < FLAT_LIMIT)
        map[i] = weightAt(data, w, h, x, y);
    }
    return map;
  }

  // Fraction (0..1) of the pixels inside the margin that are eligible.
  function eligibleFraction(data, w, h) {
    const { x0, y0, x1, y1 } = bounds(w, h);
    const lab = labOf(data);
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * w + x, o = i * 4;
      if (colorOk(data[o], data[o + 1], data[o + 2]) && devSum(lab, w, i, FLAT_LIMIT, FLAT_MAX) < FLAT_LIMIT) n++;
    }
    return n / ((x1 - x0) * (y1 - y0));
  }

  // Auto blur: draw the photo at baseBlur; while MIN_ELIGIBLE or less of the area inside the
  // margin is eligible, raise the blur by BLUR_STEP and redraw (up to Photo.BLUR_MAX).
  // Busy photos get just enough blur to have a usable pickable area. Needs js/photo.js.
  const MIN_ELIGIBLE = 0.15, BLUR_STEP = 0.5;
  // Returns the ImageData, the blur actually applied, `steps` = how many BLUR_STEP raises it took,
  // the final eligible fraction and `history` = [{ blur, fraction }] for every blur tried.
  function drawAutoBlur(img, ctx, baseBlur = Photo.BLUR_DEFAULT) {
    let blur = baseBlur, steps = 0, imageData, fraction;
    const history = [];
    for (;;) {
      imageData = Photo.draw(img, ctx, blur);
      fraction = eligibleFraction(imageData.data, imageData.width, imageData.height);
      history.push({ blur, fraction });
      if (fraction > MIN_ELIGIBLE || blur + BLUR_STEP > Photo.BLUR_MAX) break;
      blur += BLUR_STEP; steps++;
    }
    return { imageData, blur, baseBlur, steps, fraction, history };
  }

  return { MARGIN, FLAT_RADIUS, FLAT_THRESHOLD, FLAT_MAX, BLACK_MAX_V, WHITE_MIN_V, WHITE_MAX_S, DULL_DIST, FULL_DIST,
           MIN_WEIGHT, MAX_WEIGHT, EDGE_FACTOR, MIN_ELIGIBLE, positionFactor, weightAt, BLUR_STEP, bounds, colorOk, deviation, dullDistance, weightOf, isEligible, labOf,
           pick, weightMap, eligibleFraction, drawAutoBlur, flatStats };
})();

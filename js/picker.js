// Target-pixel selection rule, shared by the game (index.html) and the test view (regiontest/).
//
// A pixel is "eligible" when all of these hold:
//  - it lies inside the edge margin;
//  - it is locally flat: over the diamond of pixels within Manhattan distance FLAT_RADIUS,
//    the mean |ΔR|+|ΔG|+|ΔB| to the centre is below FLAT_THRESHOLD;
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
  const FLAT_THRESHOLD = 12;    // mean channel-sum deviation that still counts as flat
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

  function deviation(data, w, x, y) {
    const o = (y * w + x) * 4, r = data[o], g = data[o + 1], b = data[o + 2];
    let dev = 0;
    for (const [dx, dy] of DIAMOND) {
      const n = ((y + dy) * w + x + dx) * 4;
      dev += Math.abs(data[n] - r) + Math.abs(data[n + 1] - g) + Math.abs(data[n + 2] - b);
    }
    return dev / DIAMOND.length;
  }

  function dullDistance(r, g, b) {
    const [L, A, B] = rgb2lab(r, g, b), C2 = A * A + B * B;
    return Math.sqrt(Math.min(L * L, (100 - L) * (100 - L)) + C2);
  }
  function weightOf(r, g, b) {
    const t = (dullDistance(r, g, b) - DULL_DIST) / (FULL_DIST - DULL_DIST);
    return MIN_WEIGHT + (MAX_WEIGHT - MIN_WEIGHT) * Math.max(0, Math.min(1, t));
  }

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
    const o = (y * w + x) * 4;
    return weightOf(data[o], data[o + 1], data[o + 2]) * positionFactor(x, y, w, h);
  };

  function isEligible(data, w, x, y) {
    const o = (y * w + x) * 4;
    return colorOk(data[o], data[o + 1], data[o + 2]) && deviation(data, w, x, y) < FLAT_THRESHOLD;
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
      if (c.dev < FLAT_THRESHOLD) { pool.push(c); sum += c.weight; }
    }
    if (!pool.length) return bestOk || bestAny;
    let r = Math.random() * sum;
    for (const c of pool) { r -= c.weight; if (r <= 0) return c; }
    return pool[pool.length - 1];
  }

  // Float32Array(w*h) for the test view: 0 = not eligible, otherwise the pick weight (MIN_WEIGHT*EDGE_FACTOR..MAX_WEIGHT).
  function weightMap(data, w, h) {
    const map = new Float32Array(w * h);
    const { x0, y0, x1, y1 } = bounds(w, h);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++)
      if (isEligible(data, w, x, y)) map[y * w + x] = weightAt(data, w, h, x, y);
    return map;
  }

  // Fraction (0..1) of the pixels inside the margin that are eligible.
  function eligibleFraction(data, w, h) {
    const { x0, y0, x1, y1 } = bounds(w, h);
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (isEligible(data, w, x, y)) n++;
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

  return { MARGIN, FLAT_RADIUS, FLAT_THRESHOLD, BLACK_MAX_V, WHITE_MIN_V, WHITE_MAX_S, DULL_DIST, FULL_DIST,
           MIN_WEIGHT, MAX_WEIGHT, EDGE_FACTOR, MIN_ELIGIBLE, positionFactor, weightAt, BLUR_STEP, bounds, colorOk, deviation, dullDistance, weightOf, isEligible,
           pick, weightMap, eligibleFraction, drawAutoBlur };
})();

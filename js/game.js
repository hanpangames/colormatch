// Color Match game, shared by the game page (/) and developer mode (/devmode/).
//
// The page sets two globals before loading this file:
//   window.COLORMATCH_DEV  = true  -> developer mode: adds the [DEV] tools (skip, blur slider,
//                                     region viewer link, lens toggle, photo info on results)
//   window.COLORMATCH_BASE = "../" -> path from the page to the project root (for links)
// The screen markup is created here so both pages always show the same game.
// Needs js/color.js, js/photo.js and js/picker.js loaded first.
(() => {
const DEV = !!window.COLORMATCH_DEV;
const BASE = window.COLORMATCH_BASE || "";

// ================= screen =================
document.body.insertAdjacentHTML("afterbegin", `
<aside id="left">
  <div id="hud">
    <span>라운드 <b id="round">1</b></span>
    <span>평균 <b id="avg">–</b></span>
    <span>합계 <b id="total">0.0</b></span>
  </div>
  <div id="swatch"></div>
  <div id="modeToggle">
    <button data-mode="hsv" class="on">HSV</button>
    <button data-mode="rgb">RGB</button>
  </div>
  <div id="sliders"></div>
  <button id="confirm" disabled>Confirm</button>
  <div id="devPanel"></div>
  <div class="hint">↑↓ 키로 미세조정 · Enter 확인</div>
</aside>
<main id="right">
  <div id="status">사진 불러오는 중…</div>
  <div id="photoWrap" hidden>
    <canvas id="photo"></canvas>
    <div id="marker"></div>
    <canvas id="lens" hidden></canvas>
  </div>
  <div id="result">
    <div class="card">
      <div class="score" id="scoreVal">0.0<small> / 10</small></div>
      <div class="verdict" id="verdict"></div>
      <div class="compare">
        <canvas id="zoom" width="220" height="220"></canvas>
        <div class="pair">
          <div class="chip"><i id="chipTarget"></i><span><b>정답</b><em id="txtTarget"></em></span></div>
          <div class="chip"><i id="chipGuess"></i><span><b>내 색</b><em id="txtGuess"></em></span></div>
          <div class="chip"><span>ΔE2000 <b id="txtDE"></b></span></div>
        </div>
      </div>
      <div class="hint" id="devPhotoInfo" hidden></div>
      <button id="next">다음 판 →</button>
    </div>
  </div>
</main>
<div id="startScreen">
  <div class="startCard">
    <h1 class="title">Color Match</h1>
    <p class="tagline">사진 속 한 점의 색, 맞힐 수 있나요?</p>
    <ol class="howto">
      <li>사진에 표시된 <b>고리 한가운데 픽셀</b>의 색을 봅니다.</li>
      <li>왼쪽 슬라이더(HSV 또는 RGB)로 같은 색을 만듭니다.</li>
      <li><b>Confirm</b>을 누르면 색 차이에 따라 10점 만점으로 채점됩니다.</li>
    </ol>
    <button id="startBtn">시작하기</button>
    <div class="hint">Enter로도 시작할 수 있어요</div>
  </div>
</div>`);

const $ = id => document.getElementById(id);
if (!DEV) { $("devPanel").remove(); $("devPhotoInfo").remove(); }
const photo = $("photo"), pctx = photo.getContext("2d", { willReadFrequently: true });

// ================= scoring =================
// Score = two steps.
// 1) Base score from ΔE (0..10): 10 * exp(-(ΔE/18)^1.2).
// 2) Remap the base score through a smooth monotone curve (PCHIP through SCORE_CURVE points):
//    good guesses get a big boost, poor guesses stay low. Edit the points to tune.
// ΔE is measured between the guess and the target pixel (read from the blurred photo).
const SCORE_CURVE = [[0, 0], [4, 5], [6, 9], [10, 10]];   // [base, final]
const baseScore = dE => 10 * Math.exp(-Math.pow(dE / 18, 1.2));
const remapScore = (() => {
  const xs = SCORE_CURVE.map(p => p[0]), ys = SCORE_CURVE.map(p => p[1]), n = xs.length;
  const h = [], d = [];
  for (let i = 0; i < n - 1; i++) { h[i] = xs[i + 1] - xs[i]; d[i] = (ys[i + 1] - ys[i]) / h[i]; }
  const m = [d[0]];                                           // tangents (Fritsch–Carlson)
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) { m[i] = 0; continue; }
    const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  }
  m[n - 1] = d[n - 2];
  return x => {
    x = Math.max(xs[0], Math.min(xs[n - 1], x));
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i], t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
         + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
})();
const scoreFromDE = dE => remapScore(baseScore(dE));

// Verdict mostly follows perceived difference (ΔE) so the text stays honest when the score curve is
// tuned. Exception: "꽤 가까워요" is defined by score (CLOSE_SCORE and up); its ΔE limit is found by
// inverting the score curve (score falls monotonically with ΔE).
const CLOSE_SCORE = 8;
const CLOSE_DE = (() => {
  // the score is shown rounded to 0.1, so "8.0" on screen (>= 7.95) already counts
  const limit = CLOSE_SCORE - 0.05;
  let lo = 0, hi = 100;
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (scoreFromDE(mid) >= limit) lo = mid; else hi = mid; }
  return lo;
})();
function verdictFor(dE) {
  if (dE < 2) return "완벽해요! 눈으로는 구분이 안 돼요";   // ~1 is the just-noticeable difference; 2 allows for swatch-vs-photo viewing
  if (dE < 5) return "거의 완벽해요";
  if (dE < 10) return "아주 비슷해요";
  if (dE <= CLOSE_DE) return "꽤 가까워요";
  if (dE <= 15) return "방향은 맞아요";
  if (dE < 35) return "차이가 꽤 나요";
  return "전혀 다른 색이에요";
}

// ================= state =================
const CH = {
  hsv: [{ k: "H", max: 360 }, { k: "S", max: 100 }, { k: "V", max: 100 }],
  rgb: [{ k: "R", max: 255 }, { k: "G", max: 255 }, { k: "B", max: 255 }],
};
let mode = "hsv";
let guess = [128, 128, 128];         // always stored as float RGB
let hsvCache = [0, 0, 50];           // keeps hue/sat stable when V or S hits 0
let target = null;                   // {x, y, rgb, photoId}
let round = 1, total = 0, played = 0;
let phase = "start";                 // start | loading | guessing | result
let imgW = 0, imgH = 0, loadSeq = 0, lastImg = null;
let appliedBlur = 0, autoSteps = 0;  // blur on the current photo and how many auto raises it took

// Switchable features. The game always uses the defaults; developer mode can change them
// (saved in this browser).
const FEATURES_KEY = "colormatch.features";
const features = { lens: true };
if (DEV) {
  const saved = JSON.parse(localStorage.getItem(FEATURES_KEY) || "{}");
  if (typeof saved.lens === "boolean") features.lens = saved.lens;
}
const saveFeatures = () => localStorage.setItem(FEATURES_KEY, JSON.stringify({ lens: features.lens }));

// Developer-mode hooks (no-ops in the game)
let devSync = () => {}, devResult = () => {}, devNewPhoto = () => {};

// ================= sliders =================
function buildSliders() {
  const box = $("sliders");
  box.innerHTML = "";
  CH[mode].forEach((c, i) => {
    const el = document.createElement("div");
    el.className = "ch";
    el.innerHTML = `<label>${c.k}</label>
      <div class="track"><input type="range" class="v" min="0" max="${c.max}" step="1"></div>
      <input class="val" type="number" min="0" max="${c.max}">`;
    const range = el.querySelector("input[type=range]"), num = el.querySelector(".val");
    const set = v => { setChannel(i, Math.max(0, Math.min(c.max, +v || 0))); };
    range.addEventListener("input", () => set(range.value));
    num.addEventListener("input", () => set(num.value));
    box.appendChild(el);
  });
  syncUI();
}
function channelValues() {
  return mode === "hsv" ? hsvCache.slice() : guess.slice();
}
function setChannel(i, v) {
  if (mode === "hsv") {
    hsvCache[i] = v;
    guess = hsv2rgb(hsvCache[0], hsvCache[1] / 100, hsvCache[2] / 100);
  } else {
    guess[i] = v;
    const [h, s, vv] = rgb2hsv(...guess);
    hsvCache = [s ? h : hsvCache[0], vv ? s * 100 : hsvCache[1], vv * 100];
  }
  syncUI();
}
// Slider track colors:
//  - H: fixed full-saturation rainbow, never changes with the current color.
//  - S, V: live preview of what moving that channel does at the current color.
//  - R, G, B: fixed black -> pure channel, never changes with the current color.
const FIXED_TRACK = {
  H: (() => { const s = []; for (let h = 0; h <= 360; h += 30) s.push(css(hsv2rgb(h, 1, 1))); return s; })(),
  R: ["#000", "#f00"], G: ["#000", "#0f0"], B: ["#000", "#00f"],
};
function gradientFor(i) {
  const key = CH[mode][i].k;
  let stops = FIXED_TRACK[key];
  if (!stops) {
    stops = [];
    for (let t = 0; t <= 1.0001; t += 1 / 12) {
      const hsv = hsvCache.slice(); hsv[i] = t * CH.hsv[i].max;
      stops.push(css(hsv2rgb(hsv[0], hsv[1] / 100, hsv[2] / 100)));
    }
  }
  return `linear-gradient(to top, ${stops.join(",")})`;
}
function syncUI() {
  const vals = channelValues();
  document.querySelectorAll("#sliders .ch").forEach((el, i) => {
    const r = el.querySelector("input[type=range]"), n = el.querySelector(".val");
    const v = Math.round(vals[i]);
    if (+r.value !== v) r.value = v;
    if (document.activeElement !== n) n.value = v;
    r.style.background = gradientFor(i);
  });
  $("swatch").style.background = css(guess);
}
document.querySelectorAll("#modeToggle button").forEach(b => b.addEventListener("click", () => {
  mode = b.dataset.mode;
  document.querySelectorAll("#modeToggle button").forEach(x => x.classList.toggle("on", x === b));
  buildSliders();
}));

// ================= photo + target =================
function layoutPhoto() {
  if (!imgW) return;
  const r = $("right").getBoundingClientRect();
  const s = Math.min((r.width - 40) / imgW, (r.height - 40) / imgH);
  $("photoWrap").style.width = imgW * s + "px";
  $("photoWrap").style.height = imgH * s + "px";
}
window.addEventListener("resize", layoutPhoto);

// Prefetch: while a round is being played the next one is prepared in the background (download,
// auto blur and target pick on an off-screen canvas), so "다음 판" only has to copy it on screen.
// The heavy step (Lab cache + flatness scan) waits for an idle moment so it does not stall sliders.
let nextPrepared = null;             // Promise of the next round's prepared photo
const idle = () => new Promise(r => (window.requestIdleCallback || setTimeout)(r, { timeout: 1500 }));
async function prepareRound() {
  const img = await Photo.load();
  await idle();
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const drawn = Picker.drawAutoBlur(img, ctx);   // blur raised automatically for busy photos
  const w = ctx.canvas.width, h = ctx.canvas.height;
  const t = Picker.pick(drawn.imageData.data, w, h);
  t.photoId = img.photoId;
  return { img, canvas: ctx.canvas, blur: drawn.blur, steps: drawn.steps, target: t };
}
function prefetchNext() { nextPrepared = prepareRound(); }

async function newRound() {
  phase = "loading";
  $("confirm").disabled = true;
  $("result").classList.remove("show");
  $("photoWrap").hidden = true;
  $("status").hidden = false;
  $("status").textContent = "사진 불러오는 중…";

  const seq = ++loadSeq;
  const pending = nextPrepared || prepareRound();
  nextPrepared = null;
  const prep = await pending;
  if (seq !== loadSeq) return;       // a newer round started while this photo was loading
  lastImg = prep.img;
  photo.width = prep.canvas.width; photo.height = prep.canvas.height;
  pctx.drawImage(prep.canvas, 0, 0);
  appliedBlur = prep.blur; autoSteps = prep.steps;
  devNewPhoto();
  imgW = photo.width; imgH = photo.height;
  target = prep.target;
  $("marker").style.left = (target.x + .5) / imgW * 100 + "%";
  $("marker").style.top = (target.y + .5) / imgH * 100 + "%";
  $("status").hidden = true;
  $("photoWrap").hidden = false;
  layoutPhoto();
  $("round").textContent = round;
  phase = "guessing";
  $("confirm").disabled = false;
  devSync();
  prefetchNext();                    // start preparing the round after this one
}
function nextRound() { round++; newRound(); }

// ================= hover magnifier =================
// A round lens follows the mouse over the photo and shows the photo LENS_ZOOM times larger than it is
// drawn on screen, centred on the pointer (read from the blurred photo canvas = the scored colours).
// A small crosshair marks the exact pixel under the pointer. Hidden outside the guessing phase.
const LENS_ZOOM = 4, LENS_CSS = 150;
function updateLens(e) {
  const lens = $("lens");
  $("photoWrap").style.cursor = "";   // the lens crosshair replaces the cursor only while the lens shows
  if (!features.lens || phase !== "guessing" || !imgW) { lens.hidden = true; return; }
  const r = $("photoWrap").getBoundingClientRect();
  const cx = e.clientX - r.left, cy = e.clientY - r.top;
  if (cx < 0 || cy < 0 || cx > r.width || cy > r.height) { lens.hidden = true; return; }
  lens.hidden = false;
  $("photoWrap").style.cursor = "none";
  lens.style.left = cx + "px"; lens.style.top = cy + "px";
  const dpr = window.devicePixelRatio || 1, size = Math.round(LENS_CSS * dpr);
  if (lens.width !== size) { lens.width = size; lens.height = size; }
  const shown = r.width / imgW;                       // screen px per photo px
  const src = LENS_CSS / (shown * LENS_ZOOM);          // photo px visible across the lens
  const px = cx / shown, py = cy / shown;              // pointer in photo px
  const g = lens.getContext("2d");
  g.imageSmoothingEnabled = false;
  g.fillStyle = "#000"; g.fillRect(0, 0, size, size);
  g.drawImage(photo, px - src / 2, py - src / 2, src, src, 0, 0, size, size);

  // target marker inside the lens, drawn like the marker on the photo: a hollow ring (the pixel
  // itself is left untouched) with short ticks above and to the left, enlarged with the lens
  if (target) {
    const k = size / src;                                   // lens px per photo px
    const mx = (target.x + .5 - (px - src / 2)) * k, my = (target.y + .5 - (py - src / 2)) * k;
    const ring = Math.max(17 * dpr, k * 2.5), gap = 5 * dpr, tick = 9 * dpr;
    if (mx > -ring - gap - tick && my > -ring - gap - tick && mx < size + ring && my < size + ring) {
      const path = () => {
        g.beginPath();
        g.arc(mx, my, ring, 0, Math.PI * 2);
        g.moveTo(mx, my - ring - gap - tick); g.lineTo(mx, my - ring - gap);   // tick above
        g.moveTo(mx - ring - gap - tick, my); g.lineTo(mx - ring - gap, my);   // tick left
      };
      g.lineWidth = 5 * dpr; g.strokeStyle = "#000"; path(); g.stroke();
      g.lineWidth = 2.5 * dpr; g.strokeStyle = "#fff"; path(); g.stroke();
    }
  }

  const c = size / 2, arm = 8 * dpr;
  g.lineWidth = 3 * dpr; g.strokeStyle = "#000";
  g.beginPath(); g.moveTo(c - arm, c); g.lineTo(c + arm, c); g.moveTo(c, c - arm); g.lineTo(c, c + arm); g.stroke();
  g.lineWidth = 1 * dpr; g.strokeStyle = "#fff";
  g.beginPath(); g.moveTo(c - arm, c); g.lineTo(c + arm, c); g.moveTo(c, c - arm); g.lineTo(c, c + arm); g.stroke();
}
$("photoWrap").addEventListener("mousemove", updateLens);
$("photoWrap").addEventListener("mouseleave", () => { $("lens").hidden = true; });

// ================= confirm / result =================
function fmt(rgb) {
  const [h, s, v] = rgb2hsv(...rgb);
  return `${hex(rgb)}<br>RGB ${rgb.map(Math.round).join(", ")}<br>HSV ${Math.round(h)}°, ${Math.round(s * 100)}%, ${Math.round(v * 100)}%`;
}
function confirmGuess() {
  if (phase !== "guessing") return;
  phase = "result";
  $("lens").hidden = true;
  $("confirm").disabled = true;
  const dE = deltaE2000(rgb2lab(...target.rgb), rgb2lab(...guess));
  const sc = Math.round(scoreFromDE(dE) * 10) / 10;
  total += sc; played++;
  $("total").textContent = total.toFixed(1);
  $("avg").textContent = (total / played).toFixed(1);

  $("scoreVal").innerHTML = `${sc.toFixed(1)}<small> / 10</small>`;
  $("verdict").textContent = verdictFor(dE);
  $("txtDE").textContent = dE.toFixed(1);
  $("chipTarget").style.background = css(target.rgb);
  $("chipGuess").style.background = css(guess);
  $("txtTarget").innerHTML = "<br>" + fmt(target.rgb);
  $("txtGuess").innerHTML = "<br>" + fmt(guess);

  // zoom: 11x11 pixels around the target, target pixel outlined
  const z = $("zoom").getContext("2d"), N = 11, cell = 220 / N, half = (N - 1) / 2;
  z.imageSmoothingEnabled = false;
  z.clearRect(0, 0, 220, 220);
  z.drawImage(photo, target.x - half, target.y - half, N, N, 0, 0, 220, 220);
  z.lineWidth = 3; z.strokeStyle = "#000"; z.strokeRect(half * cell, half * cell, cell, cell);
  z.lineWidth = 1.5; z.strokeStyle = "#fff"; z.strokeRect(half * cell + 1.5, half * cell + 1.5, cell - 3, cell - 3);

  devResult();
  $("result").classList.add("show");
  $("next").focus();
}
$("confirm").addEventListener("click", confirmGuess);
$("next").addEventListener("click", nextRound);
document.addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  if (phase === "start") { e.preventDefault(); startGame(); }
  else if (phase === "guessing") { e.preventDefault(); confirmGuess(); }
  else if (phase === "result" && document.activeElement !== $("next")) nextRound();
});

// ================= developer mode =================
// Only on /devmode/. Tools: skip to the next photo at any time, blur slider for the current photo,
// region viewer (/regiontest/) on the current photo, lens on/off, photo info on the result card.
if (DEV) {
  let blurManual = false;            // true once the blur slider overrode this photo's blur
  const regiontestUrl = () => {
    if (!target) return BASE + "regiontest/";
    const p = [];
    if (target.photoId != null) p.push(`id=${target.photoId}`);
    p.push(`px=${target.x},${target.y}`);
    if (blurManual) p.push(`blur=${appliedBlur}`);   // auto blur is recomputed identically from the photo
    return BASE + "regiontest/?" + p.join("&");
  };

  document.title = "[DEV] " + document.title;
  document.body.insertAdjacentHTML("beforeend", `<div id="devBadge">DEV MODE</div>`);
  $("devPanel").outerHTML = `
    <button id="devSkip" class="dev">[DEV] 다음 사진으로 넘기기 →</button>
    <label id="devBlur" class="dev">[DEV] 블러
      <input id="blur" type="range" min="0" max="${Photo.BLUR_MAX}" step="0.5"> <span id="blurVal"></span></label>
    <a id="devRegion" class="dev" href="${BASE}regiontest/" target="_blank">[DEV] 선택 가능 픽셀 보기</a>
    <div id="devToggles" class="dev">
      <label><input type="checkbox" id="tgLens"> [DEV] 마우스 돋보기 (4배)</label>
    </div>`;

  devSync = () => {
    $("devRegion").href = regiontestUrl();
    $("blur").value = appliedBlur;
    $("blurVal").textContent = `${appliedBlur}px` + (blurManual ? " (수동)" : autoSteps ? ` (자동 +${autoSteps}회)` : "");
  };
  devResult = () => {
    $("devPhotoInfo").innerHTML = `[DEV] 사진 #${target.photoId ?? "대체 이미지"} · 픽셀 (${target.x}, ${target.y}) · ` +
      `블러 ${appliedBlur}px · <a href="${regiontestUrl()}" target="_blank" style="color:inherit">regiontest에서 보기</a>`;
    $("devPhotoInfo").hidden = false;
  };

  $("devSkip").addEventListener("click", nextRound);

  // Blur slider = the blur on the current photo (after auto raises). Dragging it redraws this photo
  // at exactly that blur (no auto raise); the target stays at the same pixel and its colour is
  // re-read so the answer matches what is shown. The next photo starts again with auto blur.
  $("blur").addEventListener("input", () => {
    if (!lastImg || !target || phase !== "guessing") { devSync(); return; }
    appliedBlur = +$("blur").value; autoSteps = 0; blurManual = true;
    const d = Photo.draw(lastImg, pctx, appliedBlur).data, o = (target.y * imgW + target.x) * 4;
    target.rgb = [d[o], d[o + 1], d[o + 2]];
    devSync();
  });
  devNewPhoto = () => { blurManual = false; };   // a new photo is auto-blurred again

  $("tgLens").checked = features.lens;
  $("tgLens").addEventListener("change", () => {
    features.lens = $("tgLens").checked; saveFeatures();
    if (!features.lens) $("lens").hidden = true;
  });
}

// ================= start screen =================
// The first round is prepared in the background while the start screen is up, so by the time the
// player presses "시작하기" the photo is usually ready and the game starts at once.
function startGame() {
  if (phase !== "start") return;
  $("startScreen").classList.add("hide");
  setTimeout(() => $("startScreen").remove(), 400);
  newRound();
}
$("startBtn").addEventListener("click", startGame);
$("startBtn").focus();

buildSliders();
prefetchNext();
})();

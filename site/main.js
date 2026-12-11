// Homepage: the pressable 変えキー pad, and a note for browsers without WebHID.

if (!("hid" in navigator)) {
  document.getElementById("nohid").hidden = false;
  document.getElementById("browser-note").hidden = true;
}

// ---- the pad ----------------------------------------------------------------
// Each key has a depth in mm that moves towards where the finger is. From that depth we work out
// when a plain key and a rapid-trigger key would count as pressed, and draw both.

const MAX = 3.4; // mm of travel
const DOWN = 30, UP = 12; // mm per second
const SENSITIVITY = 0.2; // mm a rapid-trigger key must turn back by
const WINDOW = 3.2; // seconds of history on screen
const MIN_PRESS = 0.12; // a quick click still reaches the bottom
const STEP = 1 / 120;

const canvas = document.getElementById("scope");
const ctx = canvas.getContext("2d");
const slider = document.getElementById("actuation");
const readout = document.getElementById("actuation-out");
const counts = { fixed: document.getElementById("n-fixed"), rapid: document.getElementById("n-rapid") };

const newKey = (el = null) => ({ el, held: false, until: 0, target: 0, depth: 0, fixed: false, rapid: false, armed: true, turn: 0 });
const keys = [...document.querySelectorAll(".key")].map(newKey);
let active = keys[0];
let history = []; // { t, depth, fixed, rapid }
let now = 0;

function move(key) {
  const goal = key.held || now < key.until ? key.target : 0;
  key.depth = goal > key.depth ? Math.min(goal, key.depth + DOWN * STEP) : Math.max(goal, key.depth - UP * STEP);
}

// Does this depth count as pressed, for a plain key and for a rapid-trigger one?
function judge(key, depth = key.depth) {
  const actuation = +slider.value;
  key.fixed = depth >= actuation;
  if (!key.fixed) {
    key.rapid = false;
    key.armed = true;
  } else if (key.armed) { // first time past the actuation point
    key.rapid = true;
    key.armed = false;
    key.turn = depth;
  } else if (key.rapid) { // pressed: follow the deepest point, let go once it comes back up
    key.turn = Math.max(key.turn, depth);
    if (depth <= key.turn - SENSITIVITY) { key.rapid = false; key.turn = depth; }
  } else { // let go: follow the highest point, press again once it goes back down
    key.turn = Math.min(key.turn, depth);
    if (depth >= key.turn + SENSITIVITY) { key.rapid = true; key.turn = depth; }
  }
}

function advance(seconds, moving = keys) {
  for (let n = Math.round(seconds / STEP); n > 0; n--) {
    now += STEP;
    for (const key of moving) { move(key); judge(key); }
    history.push({ t: now, depth: active.depth, fixed: active.fixed, rapid: active.rapid });
  }
  while (history.length && history[0].t < now - WINDOW) history.shift();
}

function draw() {
  for (const key of keys) {
    key.el.style.setProperty("--d", (key.depth / MAX).toFixed(3));
    key.el.classList.toggle("on", key.rapid);
  }

  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!w) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const left = 56, right = w - 2, top = 8, bottom = h - 48;
  const x = (t) => right - ((now - t) / WINDOW) * (right - left);
  const y = (mm) => top + (mm / MAX) * (bottom - top);
  ctx.font = "12px ui-monospace, Menlo, monospace";
  ctx.textBaseline = "middle";

  // Travel: top of the chart is an untouched key, bottom is all the way down.
  ctx.fillStyle = "#15171d";
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.fillStyle = "#8b92a5";
  ctx.fillText("0 mm", 2, top + 5);
  ctx.fillText("3.4", 2, bottom - 4);

  const actuation = +slider.value;
  if (history.length > 1) {
    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, "#8b6cff");
    fill.addColorStop(1, "#2fd5b5");
    ctx.beginPath();
    ctx.moveTo(x(history[0].t), y(0));
    for (const p of history) ctx.lineTo(x(p.t), y(p.depth));
    ctx.lineTo(x(now), y(0));
    ctx.globalAlpha = .25;
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    for (const p of history) ctx.lineTo(x(p.t), y(p.depth));
    ctx.strokeStyle = fill;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = "#c9bcff";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(left, y(actuation));
  ctx.lineTo(right, y(actuation));
  ctx.stroke();
  ctx.setLineDash([]);

  // Below it, when each kind of key counts as pressed.
  lane("fixed", bottom + 10, "#8b92a5", "off");
  lane("rapid", bottom + 30, "#2fd5b5", "on");

  function lane(kind, top, colour, label) {
    ctx.fillStyle = colour;
    ctx.fillText(`RT ${label}`, 2, top + 7);
    ctx.fillStyle = "#15171d";
    ctx.fillRect(left, top, right - left, 13);
    ctx.fillStyle = colour;
    let presses = 0, start = null;
    const close = (end) => { ctx.beginPath(); ctx.roundRect(start, top, Math.max(2, end - start - 1), 13, 2); ctx.fill(); start = null; };
    for (const p of history) {
      if (p[kind] && start === null) { start = Math.max(left, x(p.t)); presses++; }
      if (!p[kind] && start !== null) close(x(p.t));
    }
    if (start !== null) close(right);
    if (counts[kind].textContent !== String(presses)) counts[kind].textContent = presses;
  }
}

// Runs only while something moves, so an idle page costs nothing.
let frame = 0, last = 0, quiet = 0, owed = 0;
function tick(ms) {
  owed += Math.min(.1, (ms - last) / 1000);
  last = ms;
  const whole = Math.floor(owed / STEP) * STEP;
  owed -= whole;
  advance(whole);
  draw();
  const moving = keys.some((k) => k.held || k.depth > 0 || now < k.until);
  quiet = moving ? 0 : quiet + whole;
  frame = quiet < .6 ? requestAnimationFrame(tick) : 0;
}
function wake() {
  quiet = 0;
  if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
}

function press(key) {
  active = key;
  key.held = true;
  key.target = MAX;
  key.until = now + MIN_PRESS;
  wake();
}
function release(key) {
  key.held = false;
  key.target = MAX;
}

for (const key of keys) {
  let startY = 0;
  key.el.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    startY = e.clientY;
    key.el.setPointerCapture(e.pointerId);
    press(key);
  });
  // With a mouse, sliding up while holding eases the key back up.
  key.el.addEventListener("pointermove", (e) => {
    if (key.held && e.pointerType === "mouse") key.target = Math.max(0, Math.min(MAX, MAX + (e.clientY - startY) * .03));
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) key.el.addEventListener(type, () => release(key));
  key.el.addEventListener("contextmenu", (e) => { if (key.held) e.preventDefault(); });
  key.el.addEventListener("blur", () => release(key));
}

const keyFor = (e) => keys.find((k) => k.el.dataset.code === e.code
  || (k.el === document.activeElement && (e.code === "Space" || e.code === "Enter")));
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = keyFor(e);
  if (!key) return;
  if (e.code === "Space" || e.code === "Enter") e.preventDefault();
  if (!e.repeat) press(key);
});
document.addEventListener("keyup", (e) => {
  const key = keyFor(e);
  if (key) release(key);
});
const releaseAll = () => keys.forEach(release);
window.addEventListener("blur", releaseAll);
document.addEventListener("visibilitychange", releaseAll);

// Moving the slider re-counts what is on screen.
function setActuation() {
  slider.style.setProperty("--pct", `${((slider.value - slider.min) / (slider.max - slider.min)) * 100}%`);
  readout.textContent = `${(+slider.value).toFixed(2)} mm`;
  const key = newKey();
  for (const p of history) {
    judge(key, p.depth);
    p.fixed = key.fixed;
    p.rapid = key.rapid;
  }
  draw();
}

// Start with an example on screen: a fast run of taps, then a slow one.
active = newKey();
for (const [held, seconds] of [[false, .4], [true, .16], [false, .1], [true, .12], [false, .12], [true, .12], [false, .1],
  [true, .14], [false, .6], [true, .5], [false, .7]]) {
  Object.assign(active, { held, target: MAX });
  advance(seconds, [active]);
}
active = keys[0];

slider.addEventListener("input", setActuation);
new ResizeObserver(draw).observe(canvas);
setActuation();

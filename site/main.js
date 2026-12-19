// Landing page behaviour: the keys, the film and its strip, copy buttons and the footer logo.

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Opening: the keys go down, then the notes slide out. A real Ctrl+V does the same as a click.
const press = document.querySelector(".press");
const openPaper = () => press.classList.add("out");

function pressKeys() {
  const wait = press.classList.contains("out") ? 420 : 90;   // let the old page go back in first
  press.classList.add("down");
  press.classList.remove("out");
  setTimeout(openPaper, wait);
  setTimeout(() => press.classList.remove("down"), 190);
}
press.querySelector(".keys").addEventListener("click", pressKeys);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && !e.repeat) pressKeys();
});
if (reduceMotion) openPaper();
else setTimeout(pressKeys, 900);

// Film: plays silently the first time it's in view. The strip under it follows the video's clock
// and moves it too. The host can't send part of a file, which Safari needs to play a video and
// every browser needs to skip around in one, so the whole film (under 400 KB) is fetched first.
const film = document.querySelector(".screen video");
const strip = document.querySelector(".strip");
const slider = strip.querySelector("input");
const cards = [...strip.querySelectorAll("[data-at]")];
const soundButton = document.querySelector(".sound");
const pauseButton = document.querySelector(".pause");
const phone = matchMedia("(max-width: 620px)").matches;
let loading = null;

function load() {
  return loading ??= fetch(`media/demo${phone ? "-phone" : ""}.mp4`).then((r) => {
    if (!r.ok) throw new Error(`film: ${r.status}`);
    return r.blob();
  }).then((blob) => {
    film.src = URL.createObjectURL(blob);
    return new Promise((done) => film.addEventListener("loadeddata", done, { once: true }));
  }).catch((error) => { loading = null; throw error; });     // so the buttons can try again
}

function follow() {
  const t = film.currentTime;
  strip.style.setProperty("--t", t / slider.max);
  slider.value = t;
  slider.setAttribute("aria-valuetext", `${Math.round(t)} seconds`);
  for (const card of cards) card.classList.toggle("on", t >= card.dataset.at);
}

function tick() {
  follow();
  if (!film.paused) requestAnimationFrame(tick);
}

function label() {
  pauseButton.textContent = film.ended ? "Play again" : film.paused ? "Play" : "Pause";
  soundButton.textContent = film.muted ? "Play with sound" : "Mute";
}

async function play() {
  await load();
  strip.classList.add("live");     // until now every card shows, for anyone who never plays it
  await film.play();
}

film.addEventListener("play", tick);
film.addEventListener("seeked", follow);
for (const name of ["play", "pause", "ended", "volumechange"]) film.addEventListener(name, label);

const toggle = () => (film.paused ? play().catch(() => {}) : film.pause());
pauseButton.addEventListener("click", toggle);
film.addEventListener("click", toggle);
soundButton.addEventListener("click", async () => {
  if (!film.muted) return void (film.muted = true);
  await load().catch(() => {});
  film.muted = false;
  film.currentTime = 0;             // the voice starts in the first seconds, so begin again
  play().catch(() => {});
});
slider.addEventListener("input", async () => {
  const t = slider.value;
  await load().catch(() => {});
  strip.classList.add("live");
  film.currentTime = t;
});

if (!reduceMotion) {
  new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    play().catch(() => {});         // blocked autoplay just leaves the Play button
  }, { threshold: 0.5 }).observe(film);
}

// Copy buttons copy the command next to them.
for (const box of document.querySelectorAll(".cmd")) {
  const button = box.querySelector("button");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(box.querySelector("code").textContent);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select it";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 1800);
  });
}

// Footer logo: a pen line follows the loop's centreline the way a hand would draw it,
// then the exact logo shape replaces it. A click draws it, with a pencil sound.
const DRAW_MS = 480;
const DRAW_EASE = "cubic-bezier(0.4, 0, 0.25, 1)";
const mark = document.querySelector(".mark");
const pen = mark.querySelector(".pen");
let audio = null;
let swipe = null;     // the sound playing now, stopped if the logo is redrawn

function drawLogo() {
  if (reduceMotion) return;
  pen.getAnimations().forEach((a) => a.cancel());
  mark.classList.add("drawing");
  const draw = pen.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
    { duration: DRAW_MS, easing: DRAW_EASE, fill: "both" });
  draw.finished.then(() => mark.classList.remove("drawing"), () => {});  // cancelled: a redraw took over
  pencilSound();
}

// Pencil on paper: one quick swipe of band-passed noise, a fast rise and a fade, with random
// grain so it doesn't sound like hiss.
const SOUND_S = 0.4;
function pencilSound() {
  audio ??= new AudioContext();
  if (audio.state === "suspended") audio.resume().catch(() => {});
  try { swipe?.stop(); } catch {}     // a second stop() throws in some browsers
  const t0 = audio.currentTime + 0.02;
  const length = Math.ceil(audio.sampleRate * SOUND_S);
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

  const noise = audio.createBufferSource();
  noise.buffer = buffer;
  const band = new BiquadFilterNode(audio, { type: "bandpass", frequency: 3200, Q: 0.8 });
  const low = new BiquadFilterNode(audio, { type: "highpass", frequency: 900 });
  const gain = new GainNode(audio, { gain: 0 });
  noise.connect(band).connect(low).connect(gain).connect(audio.destination);

  const steps = 60;
  for (let i = 0; i <= steps; i++) {
    const p = i / steps;
    const level = p < 0.12 ? p / 0.12 : (1 - p) ** 1.6;   // fast attack, then fade
    const grain = 0.55 + 0.45 * Math.random();
    gain.gain.linearRampToValueAtTime(0.32 * level * grain, t0 + p * SOUND_S);
  }
  swipe = noise;
  noise.start(t0);
  noise.stop(t0 + SOUND_S + 0.05);
}

mark.addEventListener("click", drawLogo);

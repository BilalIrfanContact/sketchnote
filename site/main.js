// Landing page behaviour: the keys, the film and its strip, and copy buttons.

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Opening: three bubbles pop up, the keys swallow them, and the notes slide out. A click or a
// real Ctrl+V slides the notes out again.
const press = document.querySelector(".press");
const openPaper = () => press.classList.add("out");

function pressKeys() {
  const wait = press.classList.contains("out") ? 420 : 90;   // let the old page go back in first
  press.classList.add("heard", "down");
  press.classList.remove("out");
  setTimeout(openPaper, wait);
  setTimeout(() => press.classList.remove("down"), 190);
}
press.querySelector(".keys").addEventListener("click", pressKeys);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && !e.repeat) pressKeys();
});

// Run `start` once, when at least this share of `el` is on screen.
function whenSeen(el, share, start) {
  new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    start();
  }, { threshold: share }).observe(el);
}

if (reduceMotion) openPaper();
else whenSeen(press, 0.4, () => {
  press.classList.add("talking");
  setTimeout(() => {
    if (press.classList.contains("heard")) return;          // already pressed by hand
    press.classList.add("heard");
    setTimeout(pressKeys, 420);
  }, 3100);
});

// Film: plays the first time it's in view. The strip under it follows the video's clock
// and moves it too. The host can't send part of a file, which Safari needs to play a video and
// every browser needs to skip around in one, so the whole film (under 400 KB) is fetched first.
const section = document.querySelector(".film");
const film = section.querySelector("video");
const strip = document.querySelector(".strip");
const slider = strip.querySelector("input");
const timed = document.querySelectorAll("[data-at]");   // cards, speech bubbles and their words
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
  for (const el of timed) el.classList.toggle("on", t >= el.dataset.at && t < (el.dataset.until ?? Infinity));
}

function tick() {
  follow();
  if (!film.paused) requestAnimationFrame(tick);
}

function showState() {
  pauseButton.setAttribute("aria-label", film.paused ? "Play" : "Pause");
  section.classList.toggle("playing", !film.paused);
}

async function play() {
  await load();
  section.classList.add("live");     // until now every card shows, for anyone who never plays it
  await film.play();
}

film.addEventListener("play", tick);
film.addEventListener("seeked", follow);
for (const name of ["play", "pause", "ended"]) film.addEventListener(name, showState);

const toggle = () => (film.paused ? play().catch(() => {}) : film.pause());
pauseButton.addEventListener("click", toggle);
film.addEventListener("click", toggle);
slider.addEventListener("input", async () => {
  const t = slider.value;
  await load().catch(() => {});
  section.classList.add("live");
  film.currentTime = t;
});

if (!reduceMotion) whenSeen(film, 0.5, () => play().catch(() => {}));   // if blocked, there's the button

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

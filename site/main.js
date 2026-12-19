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

// Landing page behaviour: the keys, the film and its strip, and copy buttons.

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Run `enter` when at least this share of `el` is on screen, and `leave` once none of it is.
function whileSeen(el, share, enter, leave) {
  let seen = false;
  new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    if (!seen && entry.intersectionRatio >= share) { seen = true; enter(); }
    else if (seen && !entry.isIntersecting) { seen = false; leave(); }
  }, { threshold: [0, share] }).observe(el);
}

// Opening: three bubbles pop up, the keys swallow them, and the notes slide out. It goes round
// for as long as it's on screen. A click or a real Ctrl+V skips straight to the notes.
const press = document.querySelector(".press");
let looping = false;
let timer;
function next(ms, step) {            // one step waits at a time, so a click can't start a second round
  clearTimeout(timer);
  timer = setTimeout(step, ms);
}

function putAway() {
  const wait = press.classList.contains("out") ? 700 : 0;    // let the page go back in first
  press.classList.remove("out", "heard", "talking");
  next(wait, talk);
}

function talk() {
  press.classList.add("talking");
  next(3100, () => {
    press.classList.add("heard");
    next(420, pressKeys);
  });
}

function pressKeys() {
  const wait = press.classList.contains("out") ? 420 : 90;   // let the old page go back in first
  press.classList.add("heard", "down");
  press.classList.remove("out");
  setTimeout(() => press.classList.remove("down"), 190);
  next(wait, () => {
    press.classList.add("out");
    if (looping) next(5000, putAway);                        // long enough to read it
  });
}
press.querySelector(".keys").addEventListener("click", pressKeys);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && !e.repeat) pressKeys();
});

if (reduceMotion) press.classList.add("out");
else whileSeen(press, 0.4,
  () => { looping = true; putAway(); },
  () => { looping = false; clearTimeout(timer); });

// Film: goes round while it's in view. A click, or Space on the strip, pauses it. The strip
// follows the video's clock and moves it too. The host can't send part of a file, which Safari
// needs to play a video and every browser needs to skip around in one, so the whole film (under
// 400 KB) is fetched first.
const section = document.querySelector(".film");
const film = section.querySelector("video");
const strip = document.querySelector(".strip");
const slider = strip.querySelector("input");
const timed = document.querySelectorAll("[data-at]");   // cards, speech bubbles and their words
const phone = matchMedia("(max-width: 620px)").matches;
let loading = null;
film.loop = !reduceMotion;

function load() {
  return loading ??= fetch(`media/demo${phone ? "-phone" : ""}.mp4`).then((r) => {
    if (!r.ok) throw new Error(`film: ${r.status}`);
    return r.blob();
  }).then((blob) => {
    film.src = URL.createObjectURL(blob);
    return new Promise((done) => film.addEventListener("loadeddata", done, { once: true }));
  }).catch((error) => { loading = null; throw error; });     // so a click can try again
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

const showState = () => section.classList.toggle("playing", !film.paused);
const stopped = (on) => section.classList.toggle("stopped", on);     // shows the play sign

async function play() {
  try {
    await load();
    section.classList.add("live");   // until now every card shows, for anyone who never plays it
    await film.play();
    stopped(false);
  } catch (error) {
    if (error.name !== "AbortError") stopped(true);      // blocked or offline, not just paused again
  }
}

film.addEventListener("play", tick);
film.addEventListener("seeked", follow);
for (const name of ["play", "pause"]) film.addEventListener(name, showState);
film.addEventListener("ended", () => stopped(true));

function toggle() {
  if (film.paused) return play();
  film.pause();
  stopped(true);
}
film.addEventListener("click", toggle);
slider.addEventListener("keydown", (e) => {
  if (e.key !== " ") return;
  e.preventDefault();
  if (!e.repeat) toggle();
});
slider.addEventListener("input", async () => {
  const t = slider.value;
  await load().catch(() => {});
  section.classList.add("live");
  film.currentTime = t;
});

if (reduceMotion) stopped(true);
else whileSeen(film, 0.5,
  () => { if (!section.classList.contains("stopped")) play(); },
  () => film.pause());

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

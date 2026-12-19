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

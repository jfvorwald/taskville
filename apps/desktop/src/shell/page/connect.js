// The window that connects a project: it shows what the app says, and asks for three things.
const element = (id) => document.getElementById(id);
const main = document.querySelector("main");
const say = element("say");
const wrong = element("wrong");
const start = element("start");
const change = element("change");
const question = element("question");
const close = element("close");
const pick = element("pick");
const yes = element("yes");

/** Shows `view`, and returns what the keyboard goes to. */
function show(view) {
  say.textContent = view.failed ? "" : view.say;
  wrong.textContent = view.failed ? view.say : "";
  start.textContent = view.start ?? "";
  start.hidden = view.start === undefined;
  change.textContent = view.change ?? "";
  change.hidden = view.change === undefined;
  question.textContent = view.question ?? "";
  question.hidden = view.question === undefined;
  yes.hidden = view.question === undefined;
  pick.hidden = view.pick !== true;
  close.textContent = view.close;
  main.scrollTop = 0;
  // Never a button that writes: what is to be read, or the way on.
  if (view.question !== undefined) return change;
  return pick.hidden || view.close === "Close" ? close : pick;
}

async function ask(call, doing) {
  const before = say.textContent;
  say.textContent = doing;
  wrong.textContent = "";
  pick.disabled = true;
  yes.disabled = true;
  let next;
  try {
    const view = await call();
    // Nothing new: a dialog that was cancelled, or a run that is no longer this page's.
    if (view) next = show(view);
    else say.textContent = before;
  } catch {
    const view = { say: "Something went wrong in the app. Try again.", failed: true, pick: true };
    next = show({ ...view, close: "Close" });
  }
  pick.disabled = false;
  yes.disabled = false;
  // Only now: a button that is disabled takes no focus.
  // Where it is: the change is read from the top of the page.
  next?.focus({ preventScroll: true });
}

pick.addEventListener("click", () => ask(window.taskville.pick, "Looking at the folder..."));
yes.addEventListener("click", () => ask(window.taskville.yes, "Connecting..."));
close.addEventListener("click", () => window.taskville.close());
addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.taskville.close();
});
void ask(window.taskville.view, "");

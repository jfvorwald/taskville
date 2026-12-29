// What the app's own page says, by the state the app gives it in the address.
const query = new URLSearchParams(location.search);

// The p key is named only where the engine is known to listen for keys.
const WHERE = {
  yes: "To get a link, press p in the terminal where Taskville runs.",
  no: "Restart Taskville in its terminal: it prints a link when it starts.",
  unknown: "The link is printed in the terminal where Taskville runs, when it starts.",
}[query.get("keys") ?? "unknown"];

const STATES = {
  starting: { title: "Starting Taskville", body: "Starting an engine on this computer." },
  looking: { title: "Taskville", body: "Looking for Taskville on this computer." },
  ask: {
    title: "Connect to Taskville",
    body: "Taskville is running already. Paste its pairing link.",
    form: true,
  },
  revoked: {
    title: "Pair again",
    body: "This window's pairing was ended. Paste a new pairing link.",
    form: true,
  },
  failed: {
    title: "Taskville did not start",
    body: query.get("message"),
    form: true,
    retry: "Try to start it again",
  },
  problem: {
    title: "Taskville could not be shown",
    body: query.get("message"),
    retry: "Try again",
  },
  stopped: {
    title: "Taskville stopped",
    body: "The engine this app started has stopped.",
    retry: "Start it again",
  },
};

const state = STATES[query.get("state")] ?? STATES.starting;
const element = (id) => document.getElementById(id);
const form = element("form");
const input = element("link");
const error = element("error");
const connect = element("connect");
const retry = element("retry");

element("title").textContent = state.title;
element("body").textContent = state.body;
element("where").textContent = WHERE;
form.hidden = state.form !== true;
retry.hidden = state.retry === undefined;
retry.textContent = state.retry ?? "";
if (!form.hidden) input.focus();
else if (!retry.hidden) retry.focus();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.textContent = "";
  connect.disabled = true;
  let wrong;
  try {
    wrong = await window.taskville.link(input.value);
  } catch {
    wrong = "Something went wrong in the app. Try again.";
  } finally {
    connect.disabled = false;
  }
  if (wrong === undefined || wrong === null) return;
  error.textContent = wrong;
  input.select();
  input.focus();
});

retry.addEventListener("click", () => {
  retry.disabled = true;
  window.taskville.retry();
});

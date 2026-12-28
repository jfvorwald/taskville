const rigs = document.getElementById("rigs");
const stream = document.getElementById("stream");
const element = (tag, text) => {
  const node = document.createElement(tag);
  // Every name is set apart in its own text direction.
  const own = document.createElement("bdi");
  own.textContent = text;
  node.append(own);
  return node;
};
const source = new EventSource("/v1/view");
source.onopen = () => (stream.textContent = "Live.");
source.onerror = () => (stream.textContent = "No stream: trying again.");
source.addEventListener("view", (event) => {
  const view = JSON.parse(event.data);
  rigs.replaceChildren(
    ...view.rigs.map((rig) => {
      const box = element("section", "");
      box.append(element("h2", rig.name));
      if (!rig.online) {
        box.className = "offline";
        box.append(element("p", `Offline, last heard ${rig.lastHeard ?? "never"}`));
        return box;
      }
      for (const project of rig.state.projects) {
        box.append(element("h3", project.name));
        const list = document.createElement("ul");
        for (const agent of project.agents) {
          const who = agent.kind === "helper" ? "Helper" : rig.state.sessionName;
          list.append(element("li", `${who}: ${agent.activity.replace("_", " ")}`));
        }
        box.append(list);
      }
      return box;
    }),
  );
});

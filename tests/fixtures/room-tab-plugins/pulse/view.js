const root = document.createElement("main");
document.body.append(root);

let latest = { room: "", agents: [], runs: [] };

function draw() {
  root.replaceChildren();
  const mode = document.createElement("p");
  mode.id = "mode";
  mode.textContent = window.mirador.readOnly ? "read-only" : "editable";
  root.append(mode);

  const agentsLine = document.createElement("p");
  agentsLine.id = "agents";
  agentsLine.textContent = (latest.agents || []).map((a) => a.name).join(", ");
  root.append(agentsLine);

  if (!window.mirador.readOnly) {
    const postBtn = document.createElement("button");
    postBtn.id = "post-agent";
    postBtn.type = "button";
    postBtn.textContent = "Run check";
    postBtn.addEventListener("click", () => {
      const first = (latest.agents || [])[0];
      window.mirador.send({ kind: "post", text: "SAY Pulse check complete", agentId: first?.id }).catch((err) => {
        const p = document.createElement("p");
        p.id = "error";
        p.textContent = err.message;
        root.append(p);
      });
    });
    root.append(postBtn);
  }

  const list = document.createElement("ul");
  list.id = "runs";
  for (const run of latest.runs || []) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "jump-run";
    btn.textContent = `${run.status}: ${run.text}`;
    btn.addEventListener("click", () => {
      window.mirador.openRoomMessage(run.messageId);
    });
    li.append(btn);
    list.append(li);
  }
  root.append(list);
}

window.mirador.onState((state) => {
  latest = state || { room: "", agents: [], runs: [] };
  draw();
});

const page = document.createElement("main");
page.innerHTML = `<h1>Keeper</h1><label>Profile <select id="profile"></select></label><button id="start">Start a run</button><button id="bring-up">Bring up the latest</button><p id="said"></p>`;
document.body.append(page);
const picker = document.getElementById("profile");
const said = document.getElementById("said");
window.mirador.onState(({ profiles }) => picker.replaceChildren(...profiles.map(({ id, name }) => new Option(name, id))));
const send = (action, done) => window.mirador.send(action).then(done, (error) => (said.textContent = error.message));
document.getElementById("start").addEventListener("click", () => send({ kind: "start", profileId: picker.value }, ({ profile }) => (said.textContent = `Started on ${profile}`)));
document.getElementById("bring-up").addEventListener("click", () => send({ kind: "bringUp" }, () => (said.textContent = "Brought up")));

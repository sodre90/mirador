const page = document.createElement("main");
page.innerHTML = '<p>File: <output id="file"></output></p><pre id="text"></pre>';
document.body.append(page);
window.mirador.onState((state) => {
  document.getElementById("file").textContent = state.file;
  document.getElementById("text").textContent = state.document.text;
});

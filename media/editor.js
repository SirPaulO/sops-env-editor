// Do not use vscode.setState(): VS Code persists it to disk in plaintext.
const vscode = acquireVsCodeApi();
const container = document.getElementById("rows");
const revealed = new Set();
let lines = [];

const send = () => vscode.postMessage({ type: "edit", lines: [...lines] });

function input(value, label, onInput) {
  const element = document.createElement("input");
  Object.assign(element, { value, spellcheck: false, autocomplete: "off", ariaLabel: label });
  element.addEventListener("input", () => { onInput(element.value); send(); });
  return element;
}

function button(text, label, onClick) {
  const element = document.createElement("button");
  Object.assign(element, { textContent: text, ariaLabel: label });
  element.addEventListener("click", onClick);
  return element;
}

function variableRow(line, i) {
  const at = line.indexOf("=");
  let key = line.slice(0, at);
  let value = line.slice(at + 1);
  const update = () => { lines[i] = `${key}=${value}`; };

  const name = input(key, "Name", (text) => { key = text; update(); });
  const secret = input(value, `Value of ${key}`, (text) => { value = text; update(); });
  secret.type = revealed.has(key) ? "text" : "password";
  // An <input> drops line breaks; in dotenv, SOPS represents them as \n.
  secret.addEventListener("paste", (event) => {
    const text = event.clipboardData.getData("text").replace(/\r?\n$/, "");
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    secret.setRangeText(text.replace(/\r?\n/g, "\\n"), secret.selectionStart, secret.selectionEnd, "end");
    secret.dispatchEvent(new Event("input"));
  });
  const toggle = button(revealed.has(key) ? "Hide" : "Show", `Show or hide ${key}`, () => {
    const show = secret.type === "password";
    secret.type = show ? "text" : "password";
    toggle.textContent = show ? "Hide" : "Show";
    show ? revealed.add(key) : revealed.delete(key);
  });
  return [name, secret, toggle];
}

function render() {
  const focused = [...container.querySelectorAll("input")].indexOf(document.activeElement);
  container.replaceChildren(...lines.map((line, i) => {
    const row = document.createElement("div");
    row.className = "row";
    if (line === "") return row;
    const cells = line.startsWith("#")
      ? [input(line, "Comment", (text) => { lines[i] = text.startsWith("#") ? text : `#${text}`; })]
      : variableRow(line, i);
    row.append(...cells, button("Delete", `Delete ${line.split("=")[0]}`, () => {
      lines.splice(i, 1);
      send();
      render();
    }));
    return row;
  }));
  container.querySelectorAll("input")[focused]?.focus();
}

document.getElementById("add").addEventListener("click", () => {
  lines.push("=");
  send();
  render();
  container.lastElementChild.querySelector("input").focus();
});

window.addEventListener("message", ({ data }) => {
  lines = [...data.lines];
  render();
});
vscode.postMessage({ type: "ready" });

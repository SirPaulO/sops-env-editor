// Do not use vscode.setState(): VS Code persists it to disk in plaintext.
const vscode = acquireVsCodeApi();
const area = document.querySelector("textarea");
const toggle = document.getElementById("toggle");

const send = () => vscode.postMessage({ type: "edit", lines: area.value.split("\n") });
area.addEventListener("input", send);

// Shift+Tab still leaves the field, for keyboard users.
area.addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || event.shiftKey || area.readOnly) return;
  event.preventDefault();
  area.setRangeText("  ", area.selectionStart, area.selectionEnd, "end");
  send();
});

toggle.addEventListener("click", () => {
  area.readOnly = area.classList.toggle("masked");
  toggle.textContent = area.readOnly ? "Show" : "Hide";
  if (!area.readOnly) area.focus();
});

window.addEventListener("message", ({ data }) => {
  const before = area.value;
  const after = data.lines.join("\n");
  if (before === after) return;
  // On undo, the cursor stays where the change ends instead of jumping to the end of the file.
  let same = 0;
  while (same < Math.min(before.length, after.length) && before.at(-1 - same) === after.at(-1 - same)) same++;
  area.value = after;
  area.setSelectionRange(after.length - same, after.length - same);
});
vscode.postMessage({ type: "ready" });

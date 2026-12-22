// Edits a YAML and a JSON file with real keyboard input and searches the whole profile for the secret.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const envfile = require("../envfile");
const { COMMAND, filesWith, finish, until, withVSCode } = require("./driver");

const { dir, file: yaml } = require("./fixture")("db:\n    pass: initial\nend: 1\n", "yaml");
const json = path.join(dir, "demo.enc.json");
const AREA = "textarea";

async function scenario({ webview, cli, screenshot }) {
  cli("--reuse-window", yaml);
  const view = await webview();
  const content = () => view.evaluate(`document.querySelector("textarea").value`, AREA);
  const initial = "db:\n    pass: initial\nend: 1";
  await until(async () => await content() === initial, "render");

  // Masked and read-only until shown.
  const state = `JSON.stringify([getComputedStyle(document.querySelector("textarea")).webkitTextSecurity, document.querySelector("textarea").readOnly])`;
  assert.deepEqual(JSON.parse(await view.evaluate(state, AREA)), ["disc", true]);
  await screenshot("yaml-masked");
  await view.evaluate(`document.getElementById("toggle").click() ?? true`, AREA);
  assert.deepEqual(JSON.parse(await view.evaluate(state, AREA)), ["none", false]);
  await screenshot("yaml-visible");

  const select = (text) => view.evaluate(`(() => {
    const area = document.querySelector("textarea");
    const at = area.value.indexOf(${JSON.stringify(text)});
    area.focus();
    area.setSelectionRange(at, at + ${text.length});
    return true;
  })()`, AREA);
  await select("initial");
  await view.type("TEXT_CANARY");
  const backup = await until(() => filesWith(dir, "ENC[AES256_GCM").find((name) => name.startsWith(`${dir}/profile/`)), "encrypted backup");
  assert.equal((await envfile.readBackup(yaml, backup)).lines[1], "    pass: TEXT_CANARY");
  assert.deepEqual(filesWith(dir, "TEXT_CANARY"), []);

  await view.press("z", COMMAND);
  await until(async () => await content() === initial, "undo");
  assert.equal(await view.evaluate(`document.querySelector("textarea").selectionEnd`, AREA), initial.indexOf("\nend"));

  await select("initial");
  await view.type("TEXT_CANARY\n");
  await view.press("Tab");
  await view.type("other: 2");
  await view.press("s", COMMAND);
  // The indentation does not match: SOPS rejects it and the file is left unchanged.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.deepEqual((await envfile.read(yaml)).lines, initial.split("\n"));
  await screenshot("yaml-error");
  await select("  other");
  await view.type("    other");
  await view.press("s", COMMAND);
  await until(async () => (await envfile.read(yaml)).lines.join("\n") === "db:\n    pass: TEXT_CANARY\n    other: 2\nend: 1", "save YAML");
}

async function jsonScenario({ webview, cli }) {
  await envfile.write(json, ['{"a": "initial"}']);
  cli("--reuse-window", json);
  const view = await webview();
  await until(() => view.evaluate(`document.querySelector("textarea").value.includes("initial")`, AREA), "render JSON");
  await view.evaluate(`(() => { document.getElementById("toggle").click(); document.querySelector("textarea").select(); return true; })()`, AREA);
  await view.type('{"a": {"b": "TEXT_CANARY"}}');
  await view.press("s", COMMAND);
  await until(async () => JSON.parse((await envfile.read(json)).lines.join("\n")).a.b === "TEXT_CANARY", "save JSON");
}

finish(withVSCode(dir, process.env, scenario)
  .then(() => assert.deepEqual(filesWith(dir, "TEXT_CANARY"), []))
  .then(() => fs.rmSync(`${dir}/profile`, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }))
  .then(() => withVSCode(dir, process.env, jsonScenario))
  .then(() => {
    assert.deepEqual(filesWith(dir, "TEXT_CANARY"), []);
    console.log("OK: YAML and JSON edited and saved with no plaintext on disk");
  }), dir);

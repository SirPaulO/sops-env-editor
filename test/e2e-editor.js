// Edits with real keyboard input and searches the whole profile for the secret.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const envfile = require("../envfile");
const { COMMAND, filesWith, finish, sleep, until, withVSCode } = require("./driver");

const { dir, file } = require("./fixture")("# note\nHOST=db.example.local\nPASS=initial\n");
const inBackups = (text) => filesWith(dir, text).find((name) => name.includes("/Backups/"));

async function scenario({ page, webview, cli, screenshot }) {
  // Control: the native editor does leave plaintext in Backups. If this fails, the search proves nothing.
  fs.writeFileSync(`${dir}/control.txt`, "");
  cli("--reuse-window", `${dir}/control.txt`);
  await sleep(2000);
  await page.type("CONTROL_CANARY");
  await until(() => inBackups("CONTROL_CANARY"), "plaintext backup of the control file");
  await page.press("s", COMMAND);
  await until(() => !inBackups("CONTROL_CANARY"), "control backup cleanup");

  cli("--reuse-window", file);
  const view = await webview();
  const rows = () => view.evaluate(`JSON.stringify([...document.querySelectorAll("#rows input")].map((i) => [i.type, i.value]))`);
  const before = await until(rows, "render");
  assert.deepEqual(JSON.parse(before), [
    ["text", "# note"], ["text", "HOST"], ["password", "db.example.local"], ["text", "PASS"], ["password", "initial"],
  ]);

  const selectLast = `(() => { const i = [...document.querySelectorAll("#rows input")].at(-1); i.focus(); i.select(); return true; })()`;
  await view.evaluate(selectLast);
  await view.type("SECRET_CANARY");
  // Custom editor backups go to the extension storage, not to Backups.
  const backup = await until(() => filesWith(dir, "ENC[AES256_GCM").find((name) => name.startsWith(`${dir}/profile/`)), "encrypted backup");
  console.log("Encrypted backup:", path.relative(dir, backup));
  assert.equal((await envfile.readBackup(file, backup)).lines[2], "PASS=SECRET_CANARY");
  assert.deepEqual(filesWith(dir, "SECRET_CANARY"), []);

  await view.press("z", COMMAND);
  await until(async () => (await rows()) === before, "undo");
  await view.evaluate(selectLast);
  await view.type("SECRET_CANARY");
  await view.press("s", COMMAND);
  await until(async () => (await envfile.read(file)).lines[2] === "PASS=SECRET_CANARY", "save");

  await view.evaluate(selectLast);
  await view.evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", "SECRET_CANARY\\nend\\n");
    return document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true })) || true;
  })()`);
  await view.press("s", COMMAND);
  await until(async () => (await envfile.read(file)).lines[2] === "PASS=SECRET_CANARY\\nend", "multi-line paste");
  await screenshot("editor");

  // Encrypted for someone else: the text editor shows it as it is on disk.
  const theirs = path.join(dir, "theirs.enc.env");
  const recipient = execFileSync("age-keygen", ["-y"], { input: execFileSync("age-keygen", { stdio: ["ignore", "pipe", "ignore"] }) }).toString().trim();
  fs.writeFileSync(theirs, execFileSync("sops", ["encrypt", "--age", recipient, "--filename-override", theirs], { input: "A=1\n", cwd: dir }));
  const ciphertext = fs.readFileSync(theirs, "utf8");
  cli("--reuse-window", theirs);
  await until(() => page.evaluate(`document.querySelector(".monaco-editor .view-lines")?.innerText.includes("A=ENC[AES256_GCM")`, ".monaco-workbench"), "ciphertext in the text editor");
  await until(() => page.evaluate(`document.body.innerText.replaceAll("\\u00a0", " ").includes("SOPS could not decrypt")`, ".monaco-workbench"), "reason");
  await sleep(1000);
  assert.equal(await page.evaluate(`[...document.querySelectorAll(".tab")].filter((e) => e.innerText.includes("theirs.enc.env")).length`, ".monaco-workbench"), 1);
  assert.equal(fs.readFileSync(theirs, "utf8"), ciphertext);
  await screenshot("fallback");
}

finish(withVSCode(dir, process.env, scenario).then(() => {
  // Local History and workspace state only reach disk on close.
  assert.deepEqual(filesWith(dir, "SECRET_CANARY"), []);
  console.log("OK: edited and saved with no plaintext on disk");
}), dir);

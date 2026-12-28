// Adds configurations to launch.json and runs them with the real Node and Python debuggers.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { COMMAND, filesWith, finish, sleep, until, withVSCode } = require("./driver");

const realExtensions = path.join(os.homedir(), ".vscode", "extensions");
const { home, env } = require("./fake-home")();
const SECRET = "DEBUG_CANARY";
const secrets = path.join(home, ".envs");
const root = path.join(home, "repos"); // open folder, which contains the project
const project = path.join(root, "back", "api");
const write = (name, content) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), content);
};

// The programs only write a hash of what they received, to keep the secret off disk.
write("package.json", '{"scripts":{"dev":"node app.js"}}');
write("app.js", `const h = require("crypto").createHash("sha256").update(process.env.PASS ?? "").digest("hex");
require("fs").writeFileSync("node.out", h + " " + ("SOPS_ENV_FILE" in process.env));`);
write("app.py", `import hashlib, os
open("python.out", "w").write(hashlib.sha256(os.environ.get("PASS", "").encode()).hexdigest() + " " + str("SOPS_ENV_FILE" in os.environ or "FALLBACK" in os.environ).lower())`);
write(".env", "PASS=local\n"); // the Python extension loads it by itself: the encrypted value must win
write(".vscode/launch.json", `{
    "configurations": [
        // project comment
        { "name": "App", "type": "debugpy", "request": "launch", "program": "\${workspaceFolder}/app.py", "envFile": "\${workspaceFolder}/.env", "console": "integratedTerminal" }
    ]
}
`);

fs.mkdirSync(path.join(root, ".vscode"));
// Loaded by the Python extension when a configuration has no envFile.
fs.writeFileSync(path.join(root, ".vscode", "settings.json"), '{ "python.envFile": "${workspaceFolder}/.env.tests" }');
fs.writeFileSync(path.join(root, ".env.tests"), "FALLBACK=1\n");
fs.writeFileSync(path.join(root, ".vscode", "launch.json"), JSON.stringify({
  configurations: [{ name: "Broken", type: "node", request: "launch", program: "${workspaceFolder}/back/api/app.js", env: { SOPS_ENV_FILE: "/does/not/exist.enc.env" } }],
}));

// Key, rules and encrypted file ready: that path is covered by e2e-guide.js.
const tool = (command, args, input) => execFileSync(command, args, { env, input, cwd: home }).toString();
const key = tool("age-keygen", []).match(/^AGE-SECRET-KEY-\S+$/m)[0];
const keyFile = process.platform === "darwin" ? path.join(home, "fake-keychain") : path.join(home, ".config", "sops", "age", "keys.txt");
fs.mkdirSync(path.dirname(keyFile), { recursive: true });
fs.writeFileSync(keyFile, `${key}\n`);
fs.mkdirSync(secrets);
fs.writeFileSync(path.join(secrets, "demo.enc.env"), tool("sops",
  ["encrypt", "--age", tool("age-keygen", ["-y"], key).trim(), "--input-type", "dotenv", "--output-type", "dotenv", "--filename-override", "demo.enc.env"], `PASS=${SECRET}\n`));

const python = fs.readdirSync(realExtensions).filter((name) => /^ms-python\.(python|debugpy|vscode-python-envs)-/.test(name));
fs.mkdirSync(path.join(home, "extensions"));
for (const name of python) fs.cpSync(path.join(realExtensions, name), path.join(home, "extensions", name), { recursive: true });
if (!python.length) console.log("WARNING: no Python extension, only Node is tested");

async function scenario({ page, screenshot }) {
  const ROOT = ".monaco-workbench";
  const input = `document.querySelector(".quick-input-widget input[type=text]")`;
  const visible = `[...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((e) => e.innerText.replaceAll("\\u00a0", " ")).join("\\n")`;
  // Types into the open picker, waits for the option and accepts it.
  const choose = async (text, option) => {
    await until(() => page.evaluate(`(() => { const i = ${input}; if (!i?.offsetParent) return false; i.focus(); i.select(); return true; })()`, ROOT), "picker");
    await page.type(text);
    await until(async () => (await page.evaluate(visible, ROOT))?.includes(option), `option "${option}"`);
    await sleep(300);
    await page.press("Enter");
    await sleep(700);
  };
  const command = async (title) => {
    await page.press("p", COMMAND);
    await choose(`>SOPS Env: ${title}`, title);
  };
  const pickFile = async () => {
    await until(() => page.evaluate(`document.body.innerText.includes("Choose the encrypted .env file")`, ROOT), "file prompt");
    await page.evaluate(`(() => { const i = ${input}; i.focus(); i.select(); return true; })()`, ROOT);
    await page.type(path.join(secrets, "demo.enc.env"));
    await sleep(1000);
    await page.press("Enter");
    await sleep(700);
  };
  // The open folder is not a project: it must ask which one to use.
  const add = async (option, destination) => {
    await command("Add to launch.json");
    await until(() => page.evaluate(`document.body.innerText.includes("Choose the project folder")`, ROOT), "folder prompt");
    await page.evaluate(`(() => { const i = ${input}; i.focus(); i.select(); return true; })()`, ROOT);
    await page.type(project);
    await sleep(1000);
    await page.press("Enter");
    await sleep(700);
    await pickFile();
    await choose(option, option);
    await choose(destination, destination);
  };
  const debug = async (name) => {
    await page.press("p", COMMAND);
    await choose(`debug ${name}`, name);
  };
  const expected = `${createHash("sha256").update(SECRET).digest("hex")} false`;
  const output = (file) => until(() => {
    const target = path.join(project, file);
    return fs.existsSync(target) && fs.readFileSync(target, "utf8");
  }, file);

  const launchFile = (folder) => path.join(folder, ".vscode", "launch.json");
  const saved = (folder, name) => until(
    () => fs.existsSync(launchFile(folder)) && fs.readFileSync(launchFile(folder), "utf8").includes(name), `"${name}" in ${folder}`);

  await add("npm run dev", "Use it from this window");
  await saved(root, "api: npm run dev (demo)");
  await screenshot("launch");
  await debug("api: npm run dev (demo)");
  assert.equal(await output("node.out"), expected);

  if (python.length) {
    await add("App", "Use it from this window");
    await saved(root, "api: App (demo)");
    await debug("api: App (demo)");
    assert.equal(await output("python.out"), expected);
  }
  await add("npm run dev", "Use it when opening the project on its own");
  await saved(project, "npm run dev (demo)");
  assert.ok(fs.readFileSync(launchFile(project), "utf8").includes("// project comment"));

  await command("Show Configuration");
  await pickFile();
  await until(() => page.evaluate(`document.querySelector(".tab.active")?.innerText.includes("Configuration.md")`, ROOT), "tab with the configuration");
  await screenshot("show");

  fs.rmSync(path.join(project, "node.out"));
  await debug("Broken");
  await until(() => page.evaluate(`document.body.innerText.replaceAll("\\u00a0", " ").includes('"Broken" was not started')`, ROOT), "error message");
  assert.ok(!fs.existsSync(path.join(project, "node.out")));
  await screenshot("debug");
}

finish(withVSCode(home, env, scenario, root).then(() => {
  assert.deepEqual(filesWith(home, SECRET), []);
  console.log(`OK: debugging with secrets in memory (Node${python.length ? " and Python" : ""})`);
}), home);

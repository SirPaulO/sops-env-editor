// Installs the .vsix in a real VS Code with an isolated profile and drives it over CDP.
// Does not use --extensionDevelopmentPath: in that mode VS Code writes no backups and the test would detect nothing.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const isMac = process.platform === "darwin";
const APP = process.env.VSCODE_APP ?? (isMac ? "/Applications/Visual Studio Code.app" : "/usr/share/code");
const [CLI, BINARY] = (isMac ? ["Contents/Resources/app/bin/code", "Contents/MacOS/Code"] : ["bin/code", "code"]).map((name) => path.join(APP, name));
const SANDBOX = process.getuid() === 0 ? ["--no-sandbox"] : []; // containers run as root
const PORT = 20000 + (process.pid % 20000); // lets tests run in parallel
async function until(check, what) {
  for (let i = 0; i < 80; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`Timeout: ${what}`);
}

const filesWith = (dir, text) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name))
  .filter((name) => {
    try {
      return fs.readFileSync(name).includes(text);
    } catch (error) {
      if (error.code === "ENOENT") return false; // VS Code deleted it between listing and reading
      throw error;
    }
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const targets = () => fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json(), () => []);

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });
  const pending = new Map();
  const contexts = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.executionContextCreated") contexts.push(message.params.context.id);
    pending.get(message.id)?.(message.result);
    pending.delete(message.id);
  };
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // do not depend on which window is in front
  return {
    send,
    type: (text) => send("Input.insertText", { text }),
    async press(key, modifiers = 0) {
      const special = { Enter: 13, Tab: 9 }[key];
      const params = special
        ? { key, code: key, windowsVirtualKeyCode: special, modifiers }
        : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers };
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    },
    // Webview content lives in an inner iframe: evaluate in the context where `root` exists.
    async evaluate(expression, root = "#rows .row") {
      for (const contextId of contexts) {
        const reply = await send("Runtime.evaluate", {
          contextId, returnByValue: true, expression: `document.querySelector("${root}") ? (${expression}) : undefined`,
        });
        if (reply?.result?.value !== undefined) return reply.result.value;
      }
    },
  };
}

// Opens VS Code with `dir` as the profile root, runs `scenario` and waits for it to close.
async function withVSCode(dir, baseEnv, scenario, folder) {
  const env = { ...baseEnv };
  // When launched from a VS Code terminal, these variables break the new instance.
  for (const key of Object.keys(env)) if (/^(VSCODE_|ELECTRON_)/.test(key)) delete env[key];
  // Keeps VS Code from resolving the environment with a login shell, which would ignore the test PATH.
  env.VSCODE_CLI = "1";
  const profile = [`--user-data-dir=${dir}/profile`, `--extensions-dir=${dir}/extensions`];
  const cli = (...args) => execFileSync(CLI, [...profile, ...SANDBOX, ...args], { env, stdio: "ignore" });

  const { version } = require("../package.json");
  cli("--install-extension", path.join(__dirname, `../sops-dotenv-editor-${process.platform}-${process.arch}-${version}.vsix`));
  fs.mkdirSync(`${dir}/profile/User`, { recursive: true });
  fs.writeFileSync(`${dir}/profile/User/settings.json`,
    JSON.stringify({ "window.dialogStyle": "custom", "files.simpleDialog.enable": true }));
  const app = spawn(BINARY, [
    ...profile, `--remote-debugging-port=${PORT}`,
    "--use-mock-keychain", // with a fake HOME, macOS would show a keychain-not-found dialog
    ...SANDBOX,
    "--disable-workspace-trust", "--skip-welcome",
    "--skip-release-notes", "--disable-updates", "--disable-telemetry",
    ...(folder ? [folder] : []),
  ], { env, stdio: "ignore" });
  const closed = new Promise((resolve) => app.on("exit", resolve));
  let page;
  const screenshot = async (name) => {
    if (!process.env.SCREENSHOTS || !page) return;
    const { data } = await page.send("Page.captureScreenshot");
    fs.writeFileSync(path.join(process.env.SCREENSHOTS, `${name}.png`), Buffer.from(data, "base64"));
  };
  try {
    page = await connect(await until(async () => (await targets()).find((t) => t.type === "page"), "window"));
    await sleep(5000); // extension loading
    const webview = async () => connect(await until(
      async () => (await targets()).find((t) => /^vscode-webview:.*extensionId=sirpaulo\./i.test(t.url)), "webview"));
    await scenario({ page, webview, cli, screenshot });
  } catch (error) {
    await screenshot("error");
    throw error;
  } finally {
    app.kill();
    await closed;
  }
}

function finish(promise, dir) {
  promise
    .catch((error) => { console.error(error); process.exitCode = 1; })
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      process.exit();
    });
}

module.exports = { COMMAND: isMac ? 4 : 2, filesWith, finish, sleep, until, withVSCode };

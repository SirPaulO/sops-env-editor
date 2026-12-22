// Instala el .vsix en un VS Code real con perfil aislado y lo maneja por CDP.
// No usa --extensionDevelopmentPath: en ese modo VS Code no escribe backups y la prueba no detectaría nada.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const APP = process.env.VSCODE_APP ?? "/Applications/Visual Studio Code.app";
const PORT = 20000 + (process.pid % 20000); // permite correr pruebas en paralelo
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
      if (error.code === "ENOENT") return false; // VS Code lo borró entre el listado y la lectura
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
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // no depender de qué ventana está al frente
  return {
    send,
    type: (text) => send("Input.insertText", { text }),
    async press(key, modifiers = 0) {
      const params = key === "Enter"
        ? { key, code: key, windowsVirtualKeyCode: 13 }
        : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers };
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    },
    // El contenido de un webview vive en un iframe interno: se evalúa en el contexto donde exista `root`.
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

// Abre VS Code con `dir` como raíz del perfil, corre `scenario` y espera a que cierre.
async function withVSCode(dir, baseEnv, scenario, folder) {
  const env = { ...baseEnv };
  // Si se lanza desde una terminal de VS Code, estas variables rompen la instancia nueva.
  for (const key of Object.keys(env)) if (/^(VSCODE_|ELECTRON_)/.test(key)) delete env[key];
  // Evita que VS Code recalcule el entorno con un shell de login, que ignoraría el PATH de la prueba.
  env.VSCODE_CLI = "1";
  const profile = [`--user-data-dir=${dir}/profile`, `--extensions-dir=${dir}/extensions`];
  const cli = (...args) => execFileSync(`${APP}/Contents/Resources/app/bin/code`, [...profile, ...args], { env, stdio: "ignore" });

  const { version } = require("../package.json");
  cli("--install-extension", path.join(__dirname, `../sops-dotenv-editor-${version}.vsix`));
  fs.mkdirSync(`${dir}/profile/User`, { recursive: true });
  fs.writeFileSync(`${dir}/profile/User/settings.json`,
    JSON.stringify({ "window.dialogStyle": "custom", "files.simpleDialog.enable": true }));
  const app = spawn(`${APP}/Contents/MacOS/Code`, [
    ...profile, `--remote-debugging-port=${PORT}`,
    "--use-mock-keychain", // con un HOME falso, macOS mostraría un cartel de llavero no encontrado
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
    page = await connect(await until(async () => (await targets()).find((t) => t.type === "page"), "ventana"));
    await sleep(5000); // carga de extensiones
    const webview = async () => connect(await until(
      async () => (await targets()).find((t) => t.url.startsWith("vscode-webview://")), "webview"));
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

module.exports = { COMMAND: 4, filesWith, finish, sleep, until, withVSCode };

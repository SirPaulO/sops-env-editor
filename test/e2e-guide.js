// Recorre la guía como alguien que recién instala la extensión, con HOME y Keychain falsos.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { filesWith, finish, sleep, until, withVSCode } = require("./driver");

const { home, env } = require("./fake-home")();
const secrets = path.join(home, ".secrets");
const plain = path.join(home, ".env.demo.prod");
fs.writeFileSync(plain, 'HOST="db.ejemplo.local" # nota\nPASS=CANARIO_GUIA\n');

async function scenario({ page, webview, screenshot }) {
  const ROOT = ".monaco-workbench";
  // Hace clic en el elemento visible cuyo texto coincide.
  const click = (selector, text) => until(() => page.evaluate(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(text)});
    element?.click();
    return Boolean(element);
  })()`, ROOT), `clic en "${text}"`);
  const sees = (text) => until(() => page.evaluate(
    `document.body.innerText.replaceAll("\\u00a0", " ").includes(${JSON.stringify(text)})`, ROOT), `ver "${text}"`);
  const BUTTON = ".monaco-button, .monaco-text-button";
  const step = async (title, button) => {
    const open = await page.evaluate(`[...document.querySelectorAll("${BUTTON}")].some((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(button)})`, ROOT);
    if (!open) await click(".step-title", title);
    await click(BUTTON, button);
  };
  const enter = () => page.press("Enter");
  const focusInput = () => page.evaluate(
    `(() => { const i = document.querySelector(".quick-input-widget input[type=text]"); i.focus(); i.select(); return true; })()`, ROOT);

  // Seguridad: si no se está usando el Keychain falso, no seguir.
  await until(() => fs.existsSync(path.join(home, "security.log")), "uso del Keychain falso");

  await sees("SOPS Env: Falta la clave de age.");
  await click(BUTTON, "Configurar");
  await sees("Instalar sops y age");
  await screenshot("guia");

  await step("Crear tu clave", "Crear clave");
  await sees("Guardá una copia en tu gestor de contraseñas.");
  await sleep(300);
  await screenshot("clave");
  await click(BUTTON, "Cancel"); // no se copia: usaría el portapapeles real
  await step("Configurar la terminal", "Configurar terminal");
  await until(() => fs.existsSync(path.join(home, ".zshrc")), ".zshrc");
  await step("Definir quién puede desencriptar", "Crear reglas");
  await until(() => fs.existsSync(path.join(secrets, ".sops.yaml")), ".sops.yaml");
  await step("Verificar todo", "Verificar");
  await sees("Encriptar y desencriptar funciona");
  await screenshot("verificado");
  await click(BUTTON, "OK");
  const done = `new Set([...document.querySelectorAll("[data-done-step-id].complete")].map((e) => e.dataset.doneStepId)).size`;
  await until(async () => await page.evaluate(done, ROOT) === 5, "cinco pasos tildados");

  await step("Encriptar tu primer .env", "Elegir archivo");
  await sees("Elegí el .env en texto plano");
  await focusInput();
  await page.type(plain);
  await sleep(1000);
  await screenshot("dialogo");
  await enter();
  await sees("Nombre del archivo encriptado");
  await sleep(500);
  await focusInput();
  await enter();
  await sees("Encriptado y verificado: demo.prod.enc.env");
  await screenshot("encriptado");
  assert.ok(fs.existsSync(plain));
  await click(BUTTON, "Borrar original");
  await until(() => !fs.existsSync(plain), "borrado del original");

  const view = await webview();
  const values = await until(() => view.evaluate(`JSON.stringify([...document.querySelectorAll("#rows input")].map((i) => i.value))`), "editor");
  assert.deepEqual(JSON.parse(values), ["HOST", "db.ejemplo.local", "PASS", "CANARIO_GUIA"]);
}

finish(withVSCode(home, env, scenario).then(() => {
  assert.deepEqual(filesWith(home, "CANARIO_GUIA"), []);
  const key = fs.readFileSync(path.join(home, "keychain-falso"), "utf8").trim();
  assert.deepEqual(filesWith(home, key), [path.join(home, "keychain-falso")]);
  console.log("OK: guía completa, sin secretos ni clave en disco");
}), home);

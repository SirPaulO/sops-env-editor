// Edita con teclado real y busca el secreto en todo el perfil.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const envfile = require("../envfile");
const { COMMAND, filesWith, finish, sleep, until, withVSCode } = require("./driver");

const { dir, file } = require("./fixture")("# nota\nHOST=db.ejemplo.local\nPASS=inicial\n");
const inBackups = (text) => filesWith(dir, text).find((name) => name.includes("/Backups/"));

async function scenario({ page, webview, cli, screenshot }) {
  // Control: el editor nativo sí deja texto plano en Backups. Si esto falla, la búsqueda no sirve.
  fs.writeFileSync(`${dir}/control.txt`, "");
  cli("--reuse-window", `${dir}/control.txt`);
  await sleep(2000);
  await page.type("CANARIO_CONTROL");
  await until(() => inBackups("CANARIO_CONTROL"), "backup en texto plano del control");
  await page.press("s", COMMAND);
  await until(() => !inBackups("CANARIO_CONTROL"), "limpieza del backup de control");

  cli("--reuse-window", file);
  const view = await webview();
  const rows = () => view.evaluate(`JSON.stringify([...document.querySelectorAll("#rows input")].map((i) => [i.type, i.value]))`);
  const before = await until(rows, "render");
  assert.deepEqual(JSON.parse(before), [
    ["text", "# nota"], ["text", "HOST"], ["password", "db.ejemplo.local"], ["text", "PASS"], ["password", "inicial"],
  ]);

  const selectLast = `(() => { const i = [...document.querySelectorAll("#rows input")].at(-1); i.focus(); i.select(); return true; })()`;
  await view.evaluate(selectLast);
  await view.type("CANARIO_SECRETO");
  // Los backups de editores personalizados van al storage de la extensión, no a Backups.
  const backup = await until(() => filesWith(dir, "ENC[AES256_GCM").find((name) => name.startsWith(`${dir}/profile/`)), "backup encriptado");
  console.log("Backup encriptado:", path.relative(dir, backup));
  assert.equal((await envfile.readBackup(file, backup)).lines[2], "PASS=CANARIO_SECRETO");
  assert.deepEqual(filesWith(dir, "CANARIO_SECRETO"), []);

  await view.press("z", COMMAND);
  await until(async () => (await rows()) === before, "deshacer");
  await view.evaluate(selectLast);
  await view.type("CANARIO_SECRETO");
  await view.press("s", COMMAND);
  await until(async () => (await envfile.read(file)).lines[2] === "PASS=CANARIO_SECRETO", "guardar");

  await view.evaluate(selectLast);
  await view.evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", "CANARIO_SECRETO\\nfin\\n");
    return document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true })) || true;
  })()`);
  await view.press("s", COMMAND);
  await until(async () => (await envfile.read(file)).lines[2] === "PASS=CANARIO_SECRETO\\nfin", "pegar multilínea");
  await screenshot("editor");
}

finish(withVSCode(dir, process.env, scenario).then(() => {
  // Recién al cerrar están en disco Local History y el estado del workspace.
  assert.deepEqual(filesWith(dir, "CANARIO_SECRETO"), []);
  console.log("OK: editado y guardado sin texto plano en disco");
}), dir);

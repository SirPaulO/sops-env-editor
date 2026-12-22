// Comandos de la guía de configuración (walkthrough "Configurar SOPS Env").
const fs = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");
const envfile = require("./envfile");
const launch = require("./launch");
const setup = require("./setup");

const CLIPBOARD_SECONDS = 60;
const EXAMPLES = "sops-env-examples";
// El shell que usa la terminal de VS Code, que puede no ser el del sistema.
const currentShell = () => vscode.env.shell || process.env.SHELL || "";
const { showErrorMessage, showInformationMessage, showWarningMessage } = vscode.window;

let extensionId;

const openGuide = () =>
  vscode.commands.executeCommand("workbench.action.openWalkthrough", `${extensionId}#setup`, false);

async function warn(message) {
  if (await showWarningMessage(message, "Configurar") === "Configurar") await vscode.commands.executeCommand("sopsEnv.openGuide");
}

// Actualiza los tildes de la guía.
async function refresh() {
  const status = await setup.diagnose(currentShell());
  for (const [name, { ok }] of Object.entries(status)) {
    await vscode.commands.executeCommand("setContext", `sopsEnv.${name}`, ok);
  }
  return status;
}

function installTools() {
  if (process.platform !== "darwin") return vscode.env.openExternal(vscode.Uri.parse("https://getsops.io/docs/#download"));
  const terminal = vscode.window.createTerminal("Instalar sops y age");
  terminal.show();
  terminal.sendText("brew install sops age && brew upgrade sops age");
}

async function createKey() {
  if (process.platform !== "darwin") {
    throw new Error("La creación automática usa el Keychain de macOS. En otro sistema, configurá SOPS_AGE_KEY_CMD con tu gestor de secretos.");
  }
  const key = await setup.createKey();
  await refresh();
  const copy = "Copiar clave privada";
  const choice = await showWarningMessage("Clave creada en el Keychain. Guardá una copia en tu gestor de contraseñas.", {
    modal: true,
    detail: `Si la perdés, no vas a poder desencriptar tus archivos. No la compartas ni la pegues en un chat. El portapapeles se limpia en ${CLIPBOARD_SECONDS} segundos.`,
  }, copy);
  if (choice !== copy) return;
  await vscode.env.clipboard.writeText(key);
  setTimeout(async () => {
    if (await vscode.env.clipboard.readText() === key) await vscode.env.clipboard.writeText("");
  }, CLIPBOARD_SECONDS * 1000);
}

async function configureShell() {
  if (process.platform !== "darwin") {
    throw new Error("La configuración automática usa el Keychain de macOS. En otro sistema, definí SOPS_AGE_KEY_CMD con tu gestor de secretos.");
  }
  const file = await setup.configureShell(currentShell());
  if (file) {
    showInformationMessage(`Listo: ${file}. Abrí una terminal nueva para que tome el cambio.`);
    return;
  }
  await vscode.env.clipboard.writeText(setup.KEYCHAIN_CMD);
  showWarningMessage(`No conozco el shell "${currentShell()}". Copié el comando: definí con él la variable SOPS_AGE_KEY_CMD en su archivo de inicio.`);
}

async function copyPublicKey() {
  await vscode.env.clipboard.writeText(await setup.publicKey());
  showInformationMessage("Clave pública copiada. Esta sí se puede compartir.");
}

async function createConfig() {
  const recipient = await setup.publicKey();
  if (await setup.createConfig(recipient)) {
    showInformationMessage(`Reglas listas en ${setup.configFile()}`);
    return;
  }
  await vscode.env.clipboard.writeText(recipient);
  await vscode.window.showTextDocument(vscode.Uri.file(setup.configFile()));
  showWarningMessage("Este .sops.yaml ya existía y no incluye tu clave. Copié tu clave pública: agregala en \"age\", separada por coma.");
}

async function encryptFile() {
  const [source] = await vscode.window.showOpenDialog({
    title: "Elegí el .env en texto plano", openLabel: "Encriptar", defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!source) return;
  const name = await vscode.window.showInputBox({
    title: "Nombre del archivo encriptado",
    ignoreFocusOut: true,
    prompt: `Se guarda como <nombre>.enc.env en ${setup.secretsDir()}`,
    value: path.basename(source.fsPath).replace(/^\.env\.?/, "").replace(/\.env$/, ""),
    validateInput: (value) => (/^[\w-][\w.-]*$/.test(value) ? undefined : "Usá letras, números, puntos y guiones."),
  });
  if (!name) return;
  const target = path.join(setup.secretsDir(), `${name}.enc.env`);
  if (await setup.exists(target)) throw new Error(`Ya existe ${target}. Elegí otro nombre.`);

  const lines = setup.normalizeDotenv(await fs.readFile(source.fsPath, "utf8"));
  await envfile.write(target, lines);
  // Se lee de vuelta antes de ofrecer borrar el original.
  const saved = await envfile.read(target);
  const variables = (list) => JSON.stringify(list.filter((line) => line && !line.startsWith("#")));
  if (variables(saved.lines) !== variables(lines)) throw new Error("El archivo encriptado no coincide con el original. No borres el original.");
  await vscode.commands.executeCommand("setContext", "sopsEnv.encrypted", true);
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(target));

  const remove = "Borrar original";
  const choice = await showWarningMessage(`Encriptado y verificado: ${path.basename(target)}`, {
    modal: true,
    detail: `¿Borrar el original en texto plano?\n${source.fsPath}\n\nEl borrado es definitivo: no pasa por la papelera.`,
  }, remove);
  if (choice === remove) await fs.rm(source.fsPath);

  const add = "Agregar a launch.json";
  const show = "Mostrar configuración";
  const next = await showInformationMessage("¿Querés usarlo para correr y debuggear un proyecto?", add, show);
  if (next) await vscode.commands.executeCommand(next === add ? "sopsEnv.addLaunch" : "sopsEnv.showLaunch");
}

async function pickSecrets() {
  const files = (await fs.readdir(setup.secretsDir()).catch(() => [])).filter((name) => name.endsWith(".enc.env"));
  if (!files.length) throw new Error(`No hay archivos encriptados en ${setup.secretsDir()}. Encriptá uno primero.`);
  return vscode.window.showQuickPick(files, { title: "¿Qué variables usar?", ignoreFocusOut: true });
}

// VS Code solo lee el launch.json de las carpetas abiertas, no el de los proyectos que estén adentro.
async function pickDestination(project) {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project))?.uri.fsPath;
  if (!folder || folder === project) return project;
  const picked = await vscode.window.showQuickPick([
    { label: "Usarla desde esta ventana", detail: path.join(folder, ".vscode", "launch.json"), folder },
    { label: "Usarla al abrir el proyecto solo", detail: path.join(project, ".vscode", "launch.json"), folder: project },
  ], { title: "¿Desde dónde la vas a usar?", ignoreFocusOut: true });
  return picked?.folder;
}

async function writeLaunch(folder, config) {
  const uri = vscode.Uri.file(path.join(folder, ".vscode", "launch.json"));
  const current = await fs.readFile(uri.fsPath, "utf8").catch(() => "");
  if (!current) await vscode.workspace.fs.writeFile(uri, new Uint8Array());
  const document = await vscode.workspace.openTextDocument(uri);
  const wasDirty = document.isDirty;
  const text = document.getText();
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(text.length)), launch.insert(text, config));
  await vscode.workspace.applyEdit(edit);
  if (!wasDirty) await document.save();
  await vscode.window.showTextDocument(document);
}

// `resource`: la carpeta elegida con clic derecho. Sin ella, usa la carpeta abierta si es un proyecto; si no, la pide.
async function addLaunch(resource) {
  const folders = vscode.workspace.workspaceFolders ?? [];
  let project = resource?.fsPath ?? (folders.length === 1 ? folders[0].uri.fsPath : undefined);
  let choices = project ? await launch.options(project) : [];
  if (!choices.length && !resource) {
    const [folder] = await vscode.window.showOpenDialog({
      title: "Elegí la carpeta del proyecto", canSelectFolders: true, canSelectFiles: false, defaultUri: folders[0]?.uri,
    }) ?? [];
    if (!folder) return;
    project = folder.fsPath;
    choices = await launch.options(project);
  }
  if (!choices.length) throw new Error(`No encontré un proyecto de Python o JavaScript/TypeScript en ${project}. Probá con "SOPS Env: Mostrar configuración".`);

  const file = await pickSecrets();
  if (!file) return;
  const picked = await vscode.window.showQuickPick(
    choices.map(({ config, isClone }) => ({ label: config.name, description: isClone ? "copiar de launch.json" : "nueva", config })),
    { title: "¿Qué querés correr con esas variables?", ignoreFocusOut: true },
  );
  if (!picked) return;
  const folder = await pickDestination(project);
  if (!folder) return;

  const config = launch.withSecrets(picked.config, `\${userHome}/.secrets/${file}`);
  await writeLaunch(folder, launch.relocate(config, folder, project));
  await vscode.commands.executeCommand("setContext", "sopsEnv.launch", true);
  showInformationMessage("Listo: elegila en \"Run and Debug\" y dale F5. Revisá en launch.json que el módulo y los argumentos sean los correctos.");
}

async function showLaunch() {
  const file = await pickSecrets();
  if (!file) return;
  await vscode.window.showTextDocument(vscode.Uri.from({ scheme: EXAMPLES, path: "/Configuración.md", query: file }), { preview: false });
  await vscode.commands.executeCommand("setContext", "sopsEnv.launch", true);
}

// Prueba real: encripta y desencripta un valor ficticio con la configuración de esta persona.
async function check() {
  const status = await refresh();
  const report = Object.values(status).map(({ ok, detail }) => `${ok ? "✓" : "✗"} ${detail}`);
  let ok = Object.values(status).every((item) => item.ok);
  if (ok) {
    try {
      await envfile.selfTest(path.join(setup.secretsDir(), "prueba.enc.env"));
      report.push("✓ Encriptar y desencriptar funciona");
    } catch (error) {
      ok = false;
      report.push(`✗ ${error.message}`);
    }
  }
  await vscode.commands.executeCommand("setContext", "sopsEnv.verified", ok);
  const detail = report.join("\n");
  if (ok) await showInformationMessage("SOPS Env está listo", { modal: true, detail });
  else if (await showWarningMessage("Falta configurar SOPS Env", { modal: true, detail }, "Abrir guía")) await openGuide();
}

exports.warn = warn;

exports.register = (context) => {
  extensionId = context.extension.id;
  // Documento de solo lectura: uno sin título quedaría como "sin guardar" y VS Code pediría guardarlo al debuggear.
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(EXAMPLES, {
    provideTextDocumentContent: (uri) => launch.snippet(uri.query),
  }));
  const commands = { openGuide, installTools, createKey, configureShell, copyPublicKey, createConfig, encryptFile, addLaunch, showLaunch, check };
  for (const [name, command] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`sopsEnv.${name}`, async (resource) => {
      try {
        await command(resource);
        await refresh();
      } catch (error) {
        showErrorMessage(error.message);
      }
    }));
  }
  // Sin refresh(): VS Code atiende cada cambio una vez por sesión, y si llega antes de registrar la guía no tilda el paso.
  setup.diagnose(currentShell()).then((status) => {
    const pending = Object.values(status).find(({ ok }) => !ok);
    // Al iniciar se avisa una sola vez; después, solo si falla al abrir un archivo.
    if (!pending || context.globalState.get("warned")) return;
    context.globalState.update("warned", true);
    warn(`SOPS Env: ${pending.detail}`);
  });
};

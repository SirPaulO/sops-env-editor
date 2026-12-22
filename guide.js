// Commands for the setup guide (the "Set Up SOPS Env" walkthrough).
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");
const envfile = require("./envfile");
const launch = require("./launch");
const setup = require("./setup");

const CLIPBOARD_SECONDS = 60;
const EXAMPLES = "sops-env-examples";
// The shell used by the VS Code terminal, which may differ from the system one.
const currentShell = () => vscode.env.shell || process.env.SHELL || "";
const { showErrorMessage, showInformationMessage, showWarningMessage } = vscode.window;

const LAST_FOLDER = "lastFolder";
let extensionId;
let memory;

const openGuide = () =>
  vscode.commands.executeCommand("workbench.action.openWalkthrough", `${extensionId}#setup`, false);

async function warn(message) {
  if (await showWarningMessage(message, "Set Up") === "Set Up") await vscode.commands.executeCommand("sopsEnv.openGuide");
}

// Updates the checkmarks in the guide.
async function refresh() {
  const status = await setup.diagnose(currentShell());
  for (const [name, { ok }] of Object.entries(status)) {
    await vscode.commands.executeCommand("setContext", `sopsEnv.${name}`, ok);
  }
  await vscode.commands.executeCommand("setContext", "sopsEnv.touchId", Boolean(await setup.touchIdRecipient()));
  return status;
}

function installTools() {
  if (process.platform !== "darwin") throw new Error("Install sops and age with your distribution's package manager or from their release pages.");
  const terminal = vscode.window.createTerminal("Install sops and age");
  terminal.show();
  terminal.sendText("brew install sops age && brew upgrade sops age; brew install age-plugin-se");
}

async function createKey() {
  if (process.platform !== "darwin") {
    throw new Error("Automatic creation uses the macOS Keychain. On other systems, set SOPS_AGE_KEY_CMD using your secrets manager.");
  }
  const key = await setup.createKey();
  await refresh();
  const copy = "Copy Private Key";
  const choice = await showWarningMessage("Key created in the Keychain. Save a copy in your password manager.", {
    modal: true,
    detail: `If you lose it, you will not be able to decrypt your files. Do not share it or paste it into a chat. The clipboard is cleared after ${CLIPBOARD_SECONDS} seconds.`,
  }, copy);
  if (choice !== copy) return;
  await vscode.env.clipboard.writeText(key);
  setTimeout(async () => {
    if (await vscode.env.clipboard.readText() === key) await vscode.env.clipboard.writeText("");
  }, CLIPBOARD_SECONDS * 1000);
}

async function configureShell() {
  if (process.platform !== "darwin") {
    throw new Error("Automatic setup uses the macOS Keychain. On other systems, set SOPS_AGE_KEY_CMD using your secrets manager.");
  }
  const file = await setup.configureShell(currentShell());
  if (file) {
    showInformationMessage(`Done: ${file}. Open a new terminal for the change to take effect.`);
    return;
  }
  await vscode.env.clipboard.writeText(setup.KEYCHAIN_CMD);
  showWarningMessage(`Unknown shell "${currentShell()}". The command was copied: use it to set SOPS_AGE_KEY_CMD in your shell's startup file.`);
}

async function enableTouchId() {
  if (process.platform !== "darwin") throw new Error("Touch ID is only available on macOS.");
  if (!await setup.hasTouchIdPlugin()) {
    const terminal = vscode.window.createTerminal("Install age-plugin-se");
    terminal.show();
    terminal.sendText("brew install age-plugin-se");
    showInformationMessage("When the installation finishes, run \"SOPS Env: Enable Touch ID\" again.");
    return;
  }
  await setup.enableTouchId(currentShell());
  showInformationMessage("Touch ID enabled. Restart VS Code so its terminals use it too. For files you already had, run \"SOPS Env: Use Touch ID for a File\".");
}

// `resource`: the right-clicked file.
async function useTouchId(resource) {
  const touchId = await setup.touchIdRecipient();
  if (!touchId) throw new Error("Enable Touch ID first.");
  const [file] = resource ? [resource] : await vscode.window.showOpenDialog({
    title: "Choose the encrypted file", defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!file) return;
  await envfile.addRecipients(file.fsPath, [touchId]);
  showInformationMessage(`${path.basename(file.fsPath)} now opens with Touch ID.`);
}

async function copyPublicKey() {
  await vscode.env.clipboard.writeText(await setup.publicKey());
  showInformationMessage("Public key copied. This one is safe to share.");
}

async function createConfig() {
  const recipient = await setup.publicKey();
  if (await setup.createConfig(recipient)) {
    showInformationMessage(`Rules ready in ${setup.configFile()}`);
    return;
  }
  await vscode.env.clipboard.writeText(recipient);
  await vscode.window.showTextDocument(vscode.Uri.file(setup.configFile()));
  showWarningMessage("These rules already existed and do not include your key. Your public key was copied: add it to \"age\", separated by a comma.");
}

async function encryptFile() {
  const [source] = await vscode.window.showOpenDialog({
    title: "Choose the plaintext file (.env, YAML or JSON)", openLabel: "Encrypt", defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!source) return;
  const format = envfile.formatOf(source.fsPath);
  const isDotenv = format === "dotenv";
  const extension = isDotenv ? ".env" : path.extname(source.fsPath).toLowerCase();
  const base = isDotenv ? path.basename(source.fsPath).replace(/^\.env\.?/, "").replace(/\.env$/, "") : path.parse(source.fsPath).name;
  const chosen = await vscode.window.showSaveDialog({
    title: "Save the encrypted file", saveLabel: "Save Encrypted",
    defaultUri: vscode.Uri.file(path.join(path.dirname(source.fsPath), `${base || "secrets"}.enc${extension}`)),
  });
  if (!chosen) return;
  // The editor and the rules recognize the files by this suffix.
  const suffix = `.enc${extension}`;
  const target = chosen.fsPath.endsWith(suffix) ? chosen.fsPath : `${chosen.fsPath.replace(/(\.enc)?(\.(env|ya?ml|json))?$/i, "")}${suffix}`;
  if (await setup.exists(target)) throw new Error(`${target} already exists. Choose another name.`);

  const text = await fs.readFile(source.fsPath, "utf8");
  const lines = isDotenv ? setup.normalizeDotenv(text) : text.replace(/^\uFEFF/, "").replace(/\r?\n$/, "").split(/\r?\n/);
  await envfile.write(target, lines);
  // Read it back before offering to delete the original.
  const saved = await envfile.read(target);
  const comparable = {
    dotenv: (list) => JSON.stringify(list.filter((line) => line && !line.startsWith("#"))),
    json: (list) => JSON.stringify(JSON.parse(list.join("\n"))),
    yaml: () => "", // SOPS changes the formatting: the user is asked to review it
  }[format];
  if (comparable(saved.lines) !== comparable(lines)) throw new Error("The encrypted file does not match the original. Do not delete the original.");
  await memory.update(LAST_FOLDER, path.dirname(target));
  await vscode.commands.executeCommand("setContext", "sopsEnv.encrypted", true);
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(target));

  const remove = "Delete Original";
  const choice = await showWarningMessage(`${format === "yaml" ? "Encrypted" : "Encrypted and verified"}: ${path.basename(target)}`, {
    modal: true,
    detail: `${format === "yaml" ? "SOPS may change the YAML formatting. To review it first, cancel and delete the original yourself.\n\n" : ""}Delete the plaintext original?\n${source.fsPath}\n\nThis is permanent: it does not go to the Trash.`,
  }, remove);
  if (choice === remove) await fs.rm(source.fsPath);
  if (!isDotenv) return;

  const add = "Add to launch.json";
  const show = "Show Configuration";
  const next = await showInformationMessage("Do you want to use it to run and debug a project?", add, show);
  if (next) await vscode.commands.executeCommand(next === add ? "sopsEnv.addLaunch" : "sopsEnv.showLaunch");
}

function checkPublicKeys(text) {
  if (/AGE-(SECRET-KEY|PLUGIN)/i.test(text)) return "This is a private key. Ask for the public one, which starts with age1, and tell its owner to replace this one.";
  const keys = text.split(/[\s,]+/).filter(Boolean);
  return keys.length && keys.every((key) => /^age1[a-z0-9]+$/.test(key)) ? undefined : "Paste one or more public keys, separated by commas. They start with age1.";
}

// `resource`: the right-clicked file.
async function shareFile(resource) {
  const last = memory.get(LAST_FOLDER);
  const [source] = resource ? [resource] : await vscode.window.showOpenDialog({
    title: "Choose the encrypted file to share",
    defaultUri: last ? vscode.Uri.file(last) : vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!source) return;
  const keys = await vscode.window.showInputBox({
    title: "Public key of the person you are sharing with",
    prompt: "They get it with \"SOPS Env: Copy My Public Key\"",
    ignoreFocusOut: true, validateInput: checkPublicKeys,
  });
  if (!keys) return;
  const target = await vscode.window.showSaveDialog({
    title: "Save the shared copy", saveLabel: "Save Encrypted",
    defaultUri: vscode.Uri.file(source.fsPath.replace(/(\.enc\.[^.]+)$/, ".shared$1")),
  });
  if (!target) return;
  if (await setup.exists(target.fsPath)) throw new Error(`${target.fsPath} already exists. Choose another name.`);
  if (envfile.formatOf(target.fsPath) !== envfile.formatOf(source.fsPath)) throw new Error("The copy must keep the extension of the original.");
  await envfile.addRecipients(source.fsPath, keys.split(/[\s,]+/).filter(Boolean), target.fsPath);
  const show = "Reveal File";
  if (await showInformationMessage(`Encrypted for both of you: ${target.fsPath}. It is safe to send.`, show) === show) {
    await vscode.commands.executeCommand("revealFileInOS", target);
  }
}

// `resource`: the right-clicked file.
async function decryptFile(resource) {
  const last = memory.get(LAST_FOLDER);
  const [source] = resource ? [resource] : await vscode.window.showOpenDialog({
    title: "Choose the encrypted file", openLabel: "Decrypt",
    defaultUri: last ? vscode.Uri.file(last) : vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!source) return;
  const confirm = "Decrypt";
  if (await showWarningMessage("Save the secrets in plaintext?", {
    modal: true,
    detail: `Any program or person with access to the file will be able to read them. Do not commit it, and delete it when you are done.\n\n${source.fsPath}`,
  }, confirm) !== confirm) return;
  const target = await vscode.window.showSaveDialog({
    title: "Save the decrypted file", saveLabel: "Save in Plaintext",
    defaultUri: vscode.Uri.file(source.fsPath.replace(/\.enc(\.[^.]+)$/, "$1")),
  });
  if (!target) return;
  if (await setup.exists(target.fsPath)) throw new Error(`${target.fsPath} already exists. Choose another name.`);
  const { lines } = await envfile.read(source.fsPath);
  const text = envfile.formatOf(source.fsPath) === "dotenv" ? setup.quoteDotenv(lines) : lines;
  await fs.writeFile(target.fsPath, `${text.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  // Not opened: VS Code would keep more plaintext copies in Local History and Backups.
  showWarningMessage(`Saved in plaintext: ${target.fsPath}. Delete it when you are done.`);
}

// Opens in the folder used last: it may be a hidden one, which is hard to reach from the dialog.
async function pickSecrets() {
  const last = memory.get(LAST_FOLDER);
  const [file] = await vscode.window.showOpenDialog({
    title: "Choose the encrypted .env file",
    defaultUri: last ? vscode.Uri.file(last) : vscode.workspace.workspaceFolders?.[0]?.uri,
  }) ?? [];
  if (!file) return;
  if (envfile.formatOf(file.fsPath) !== "dotenv") throw new Error("Only encrypted .env files can be used to run and debug.");
  await memory.update(LAST_FOLDER, path.dirname(file.fsPath));
  return file.fsPath;
}

// VS Code only reads launch.json from the open folders, not from projects nested inside them.
async function pickDestination(project) {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project))?.uri.fsPath;
  if (!folder || folder === project) return project;
  const picked = await vscode.window.showQuickPick([
    { label: "Use it from this window", detail: path.join(folder, ".vscode", "launch.json"), folder },
    { label: "Use it when opening the project on its own", detail: path.join(project, ".vscode", "launch.json"), folder: project },
  ], { title: "Where will you use it from?", ignoreFocusOut: true });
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

// `resource`: the right-clicked folder. Without it, uses the open folder if it is a project; otherwise asks for one.
async function addLaunch(resource) {
  const folders = vscode.workspace.workspaceFolders ?? [];
  let project = resource?.fsPath ?? (folders.length === 1 ? folders[0].uri.fsPath : undefined);
  let choices = project ? await launch.options(project) : [];
  if (!choices.length && !resource) {
    const [folder] = await vscode.window.showOpenDialog({
      title: "Choose the project folder", canSelectFolders: true, canSelectFiles: false, defaultUri: folders[0]?.uri,
    }) ?? [];
    if (!folder) return;
    project = folder.fsPath;
    choices = await launch.options(project);
  }
  if (!choices.length) throw new Error(`No Python or JavaScript/TypeScript project found in ${project}. Try "SOPS Env: Show Configuration".`);

  const file = await pickSecrets();
  if (!file) return;
  const picked = await vscode.window.showQuickPick(
    choices.map(({ config, isClone }) => ({ label: config.name, description: isClone ? "copy from launch.json" : "new", config })),
    { title: "What do you want to run with those variables?", ignoreFocusOut: true },
  );
  if (!picked) return;
  const folder = await pickDestination(project);
  if (!folder) return;

  const config = launch.withSecrets(picked.config, launch.reference(file));
  await writeLaunch(folder, launch.relocate(config, folder, project));
  await vscode.commands.executeCommand("setContext", "sopsEnv.launch", true);
  showInformationMessage("Done: select it in \"Run and Debug\" and press F5. Check in launch.json that the module and arguments are correct.");
}

async function showLaunch() {
  const file = await pickSecrets();
  if (!file) return;
  await vscode.window.showTextDocument(vscode.Uri.from({ scheme: EXAMPLES, path: "/Configuration.md", query: file }), { preview: false });
  await vscode.commands.executeCommand("setContext", "sopsEnv.launch", true);
}

// Real check: encrypts and decrypts a dummy value with the user's own setup.
async function check() {
  const status = await refresh();
  const report = Object.values(status).map(({ ok, detail }) => `${ok ? "✓" : "✗"} ${detail}`);
  let ok = Object.values(status).every((item) => item.ok);
  if (ok) {
    try {
      await envfile.selfTest(path.join(os.homedir(), "test.enc.env"));
      report.push("✓ Encryption and decryption work");
      if (!await envfile.coversText(os.homedir())) {
        report.push(`– Optional: your rules do not cover YAML and JSON. To use them, change path_regex to: ${setup.PATH_REGEX}`);
      }
    } catch (error) {
      ok = false;
      report.push(`✗ ${error.message}`);
    }
  }
  await vscode.commands.executeCommand("setContext", "sopsEnv.verified", ok);
  const detail = report.join("\n");
  if (ok) await showInformationMessage("SOPS Env is ready", { modal: true, detail });
  else if (await showWarningMessage("SOPS Env setup is incomplete", { modal: true, detail }, "Open Guide")) await openGuide();
}

exports.warn = warn;

exports.register = (context) => {
  extensionId = context.extension.id;
  memory = context.globalState;
  // Read-only document: an untitled one would count as unsaved and VS Code would ask to save it when debugging.
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(EXAMPLES, {
    provideTextDocumentContent: (uri) => launch.snippet(uri.query),
  }));
  const commands = { openGuide, installTools, createKey, configureShell, enableTouchId, useTouchId, copyPublicKey, createConfig, encryptFile, shareFile, decryptFile, addLaunch, showLaunch, check };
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
  // No refresh(): VS Code handles each change once per session, and if it arrives before the guide is registered the step is never ticked.
  setup.diagnose(currentShell()).then((status) => {
    const pending = Object.values(status).find(({ ok }) => !ok);
    // Only warn once at startup; after that, only when opening a file fails.
    if (!pending || context.globalState.get("warned")) return;
    context.globalState.update("warned", true);
    warn(`SOPS Env: ${pending.detail}`);
  });
};

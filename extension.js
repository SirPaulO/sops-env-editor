const fs = require("node:fs/promises");
const vscode = require("vscode");
const envfile = require("./envfile");
const guide = require("./guide");
const launch = require("./launch");

class SopsEnvProvider {
  constructor(extensionUri) {
    this.media = vscode.Uri.joinPath(extensionUri, "media");
    this.changes = new vscode.EventEmitter();
    this.onDidChangeCustomDocument = this.changes.event;
  }

  async openCustomDocument(uri, { backupId }) {
    if (uri.scheme !== "file") throw new Error("Solo se pueden editar archivos locales.");
    let state;
    try {
      state = backupId
        ? await envfile.readBackup(uri.fsPath, vscode.Uri.parse(backupId).fsPath)
        : await envfile.read(uri.fsPath);
    } catch (error) {
      guide.warn(error.message);
      throw error;
    }
    return { uri, ...state, dispose() { this.lines = []; } };
  }

  resolveCustomEditor(document, panel) {
    const { webview } = panel;
    document.webview = webview;
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    webview.onDidReceiveMessage((message) => {
      if (message.type === "ready") this.render(document);
      if (message.type === "edit") this.edit(document, message.lines);
    });
    const asset = (name) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
    webview.html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource}">
  <link rel="stylesheet" href="${asset("editor.css")}">
</head>
<body>
  <div id="rows"></div>
  <button id="add">Agregar variable</button>
  <script src="${asset("editor.js")}"></script>
</body>
</html>`;
  }

  render(document) {
    document.webview?.postMessage({ lines: document.lines });
  }

  edit(document, lines) {
    const before = document.lines;
    const apply = (value) => {
      document.lines = value;
      this.render(document);
    };
    document.lines = lines;
    this.changes.fire({ document, label: "Editar", undo: () => apply(before), redo: () => apply(lines) });
  }

  async saveCustomDocument(document) {
    document.hash = await envfile.write(document.uri.fsPath, document.lines, document.hash);
  }

  async saveCustomDocumentAs(document, destination) {
    await envfile.write(destination.fsPath, document.lines);
  }

  async revertCustomDocument(document) {
    Object.assign(document, await envfile.read(document.uri.fsPath));
    this.render(document);
  }

  async backupCustomDocument(document, { destination }) {
    const { lines, hash } = document;
    await envfile.writeBackup(document.uri.fsPath, destination.fsPath, { lines, hash });
    return { id: destination.toString(), delete: () => fs.rm(destination.fsPath, { force: true }) };
  }
}

exports.activate = (context) => {
  guide.register(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider("sopsEnv.editor", new SopsEnvProvider(context.extensionUri)),
    vscode.debug.registerDebugConfigurationProvider("*", {
      async resolveDebugConfigurationWithSubstitutedVariables(folder, config) {
        try {
          return await launch.resolve(config, envfile.readVariables);
        } catch (error) {
          // undefined cancela el inicio: sin los secretos, la app tomaría el .env local.
          guide.warn(`No se inició "${config.name}": ${error.code === "ENOENT" ? "no existe el archivo encriptado." : error.message}`);
        }
      },
    }),
  );
};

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
    if (uri.scheme !== "file") throw new Error("Only local files can be edited.");
    let state;
    try {
      state = backupId
        ? await envfile.readBackup(uri.fsPath, vscode.Uri.parse(backupId).fsPath)
        : await envfile.read(uri.fsPath);
    } catch (error) {
      guide.warn(error.message);
      if (backupId) throw error; // the backup has unsaved changes: closing the editor would discard it
      state = { failed: true, lines: [] };
    }
    return { uri, ...state, dispose() { this.lines = []; } };
  }

  async resolveCustomEditor(document, panel) {
    if (document.failed) {
      // Show the file as it is on disk, still encrypted.
      const { viewColumn } = panel;
      panel.dispose();
      await vscode.commands.executeCommand("vscode.openWith", document.uri, "default", viewColumn);
      return;
    }
    const { webview } = panel;
    document.webview = webview;
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    webview.onDidReceiveMessage((message) => {
      if (message.type === "ready") this.render(document);
      if (message.type === "edit") this.edit(document, message.lines);
    });
    const isTable = envfile.formatOf(document.uri.fsPath) === "dotenv";
    const asset = (name) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
    webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource}">
  <link rel="stylesheet" href="${asset("editor.css")}">
</head>
<body>
  ${isTable
    ? '<div id="rows"></div>\n  <button id="add">Add variable</button>'
    : '<button id="toggle">Show</button>\n  <textarea class="masked" aria-label="Content" spellcheck="false" autocomplete="off" wrap="off" readonly></textarea>'}
  <script src="${asset(isTable ? "editor.js" : "text.js")}"></script>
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
    this.changes.fire({ document, label: "Edit", undo: () => apply(before), redo: () => apply(lines) });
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
          // undefined cancels the launch: without the secrets, the app would fall back to the local .env.
          guide.warn(`"${config.name}" was not started: ${error.code === "ENOENT" ? "the encrypted file does not exist." : error.message}`);
        }
      },
    }),
  );
};

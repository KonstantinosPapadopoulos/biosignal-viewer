'use strict';

const crypto = require('crypto');
const fs = require('fs');
const vscode = require('vscode');
const { EdfFile } = require('./edf');
const { buildHtml } = require('./html');

const VIEW_TYPE = 'biosignalViewer.viewer';

/** Local files are read piece by piece; anything else is loaded whole. */
async function createReader(uri) {
  if (uri.scheme === 'file') {
    const handle = await fs.promises.open(uri.fsPath, 'r');
    const { size } = await handle.stat();
    return {
      size,
      async read(offset, length) {
        const want = Math.max(0, Math.min(length, size - offset));
        const buf = Buffer.allocUnsafe(want);
        const { bytesRead } = await handle.read(buf, 0, want, offset);
        return buf.subarray(0, bytesRead);
      },
      close: () => handle.close(),
    };
  }
  const bytes = Buffer.from(await vscode.workspace.fs.readFile(uri));
  return {
    size: bytes.length,
    read: async (offset, length) => bytes.subarray(offset, offset + length),
    close: async () => {},
  };
}

class EdfDocument {
  constructor(uri, reader, edf, error) {
    this.uri = uri;
    this.reader = reader;
    this.edf = edf;
    this.error = error;
  }

  dispose() {
    if (this.reader) this.reader.close().catch(() => {});
  }
}

class EdfEditorProvider {
  constructor(context) {
    this.context = context;
  }

  async openCustomDocument(uri) {
    let reader;
    try {
      reader = await createReader(uri);
      return new EdfDocument(uri, reader, await EdfFile.open(reader), null);
    } catch (err) {
      return new EdfDocument(uri, reader, null, err instanceof Error ? err.message : String(err));
    }
  }

  async resolveCustomEditor(document, panel) {
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const webview = panel.webview;
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    webview.html = buildHtml({
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'viewer.js')),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'viewer.css')),
      cspSource: webview.cspSource,
      nonce: crypto.randomBytes(16).toString('hex'),
    });

    webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'ready') {
          if (document.error) {
            webview.postMessage({ type: 'error', message: document.error });
            return;
          }
          webview.postMessage({
            type: 'init',
            header: document.edf.summary(),
            annotations: await document.edf.readAnnotations(),
          });
        } else if (msg.type === 'window' && document.edf) {
          const data = await document.edf.readWindow(msg.start, msg.duration, msg.points, msg.channels);
          webview.postMessage({ type: 'data', id: msg.id, ...data });
        }
      } catch (err) {
        webview.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  }
}

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, new EdfEditorProvider(context), {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };

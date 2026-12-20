'use strict';

/** Page shell shared by the editor webview and the browser preview. */
function buildHtml({ scriptUri, styleUri, cspSource, nonce }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${styleUri}" rel="stylesheet">
<title>Biosignal Viewer</title>
</head>
<body>
<div id="toolbar" role="toolbar" aria-label="Viewer controls">
  <button id="prev" title="Earlier (Left arrow)" aria-label="Earlier">&#9664;</button>
  <button id="next" title="Later (Right arrow)" aria-label="Later">&#9654;</button>
  <label>Window
    <select id="window" title="Seconds shown across the screen"></select>
  </label>
  <span class="group">
    <button id="smaller" title="Smaller traces (Down arrow)" aria-label="Smaller traces">&minus;</button>
    <span id="scale" title="Signal range that fits in one row"></span>
    <button id="larger" title="Larger traces (Up arrow)" aria-label="Larger traces">+</button>
  </span>
  <input id="filter" type="search" placeholder="Filter channels, e.g. C3 C4 Cz" aria-label="Filter channels" spellcheck="false">
  <span id="status" aria-live="polite"></span>
</div>
<div id="info"></div>
<div id="error" role="alert" hidden></div>
<canvas id="axis" aria-hidden="true"></canvas>
<div id="scroller" tabindex="0">
  <canvas id="plot" role="img" aria-label="Signal traces"></canvas>
</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

module.exports = { buildHtml };

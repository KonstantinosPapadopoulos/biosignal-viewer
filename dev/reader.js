'use strict';

const fs = require('fs');

/** File reader for the test and preview scripts (the extension has its own). */
async function openFile(path) {
  const handle = await fs.promises.open(path, 'r');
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

module.exports = { openFile };

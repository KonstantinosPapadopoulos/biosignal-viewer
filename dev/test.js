'use strict';

// Checks the reader against small files built in memory:
//   node dev/test.js

const assert = require('assert');
const { EdfFile } = require('../src/edf');

const pad = (value, width) => String(value).padEnd(width, ' ');

/** Build an EDF+ or BDF file: two data signals plus an annotation track. */
function build({ bdf, records }) {
  const bytes = bdf ? 3 : 2;
  const digMax = bdf ? 8388607 : 32767;
  const signals = [
    { label: 'Fast', unit: 'uV', spr: 8, physMax: 1000 },
    { label: 'Slow', unit: 'mV', spr: 2, physMax: 10 },
    { label: bdf ? 'BDF Annotations' : 'EDF Annotations', unit: '', spr: 20, physMax: 1 },
  ];
  const ns = signals.length;
  const col = (fn, width) => signals.map((s) => pad(fn(s), width)).join('');
  const header =
    (bdf ? '\xffBIOSEMI' : pad('0', 8)) +
    pad('X X X X', 80) +
    pad('Startdate X X X X', 80) +
    '02.03.24' +
    '10.20.30' +
    pad(256 + ns * 256, 8) +
    pad(bdf ? '24BIT' : 'EDF+C', 44) +
    pad(records, 8) +
    pad(1, 8) +
    pad(ns, 4) +
    col((s) => s.label, 16) +
    col(() => '', 80) +
    col((s) => s.unit, 8) +
    col((s) => -s.physMax, 8) +
    col((s) => s.physMax, 8) +
    col(() => -digMax - 1, 8) +
    col(() => digMax, 8) +
    col(() => '', 80) +
    col((s) => s.spr, 8) +
    col(() => '', 32);

  const recordBytes = signals.reduce((sum, s) => sum + s.spr * bytes, 0);
  const data = Buffer.alloc(records * recordBytes);
  let pos = 0;
  const write = (value) => {
    if (bdf) data.writeIntLE(value, pos, 3);
    else data.writeInt16LE(value, pos);
    pos += bytes;
  };
  for (let r = 0; r < records; r++) {
    for (let k = 0; k < 8; k++) write(r * 8 + k); // Fast: a ramp, one step per sample
    for (let k = 0; k < 2; k++) write(-(r * 2 + k)); // Slow: a falling ramp
    let tal = `+${r}\x14\x14\x00`;
    if (r === 1) tal += '+1.5\x150.25\x14cue left\x14\x00';
    if (r === 3) tal += '+3\x14blink\x14\x00';
    data.write(tal, pos, 'latin1');
    pos += 20 * bytes;
  }
  return Buffer.concat([Buffer.from(header, 'latin1'), data]);
}

const readerFor = (buf) => ({ size: buf.length, read: async (offset, length) => buf.subarray(offset, offset + length) });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-3, `${a} is not close to ${b}`);

async function check(bdf) {
  const edf = await EdfFile.open(readerFor(build({ bdf, records: 5 })));
  const info = edf.summary();
  assert.strictEqual(info.format, bdf ? 'BDF' : 'EDF+');
  assert.strictEqual(info.duration, 5);
  assert.strictEqual(info.startTime, '2024-03-02 10:20:30');
  assert.deepStrictEqual(info.signals.map((s) => [s.label, s.unit, s.sampleRate]), [['Fast', 'uV', 8], ['Slow', 'mV', 2]]);

  // One digital step is physMax / (digMax + 0.5) physical units.
  const fastStep = 2000 / (bdf ? 16777215 : 65535);
  const fastZero = -1000 + (bdf ? 8388608 : 32768) * fastStep;

  // A window that starts mid-record and crosses a record boundary.
  const win = await edf.readWindow(1.5, 1.0, 1000, [0, 1]);
  const [fast, slow] = win.channels;
  assert.strictEqual(fast.mode, 'raw');
  assert.strictEqual(fast.t0, 1.5);
  assert.strictEqual(fast.y.length, 8);
  fast.y.forEach((v, k) => close(v, fastZero + (12 + k) * fastStep));
  assert.strictEqual(slow.t0, 1.5);
  assert.strictEqual(slow.y.length, 2);

  // Asking for few points switches to min/max pairs that still cover the range.
  const coarse = (await edf.readWindow(0, 5, 16, [0])).channels[0];
  assert.strictEqual(coarse.mode, 'minmax');
  assert.strictEqual(coarse.min.length, 16);
  close(coarse.min[0], fastZero);
  close(coarse.max[15], fastZero + 39 * fastStep);

  // Windows past the end are clipped, not an error.
  const tail = await edf.readWindow(4.5, 10, 1000, [0]);
  assert.strictEqual(tail.channels[0].y.length, 4);
  assert.deepStrictEqual((await edf.readWindow(99, 1, 1000, [0])).channels, []);

  assert.deepStrictEqual(await edf.readAnnotations(), [
    { onset: 1.5, duration: 0.25, text: 'cue left' },
    { onset: 3, duration: 0, text: 'blink' },
  ]);
}

async function main() {
  await check(false);
  await check(true);

  // A truncated file reports only the records that are really there.
  const whole = build({ bdf: false, records: 5 });
  const cut = whole.subarray(0, whole.length - 50);
  assert.strictEqual((await EdfFile.open(readerFor(cut))).header.numRecords, 4);

  await assert.rejects(EdfFile.open(readerFor(Buffer.from('not an edf file'.repeat(40)))), /does not look like/);
  console.log('All reader checks passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

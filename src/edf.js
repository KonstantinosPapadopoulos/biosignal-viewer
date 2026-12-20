'use strict';

// Reader for EDF, EDF+ and BDF files. No dependencies, so it runs both inside
// the editor extension and in the stand-alone browser preview.
//
// File layout:
//   256 bytes            fixed header (patient, start time, record count ...)
//   256 bytes x signals  one header block per signal (label, units, scaling ...)
//   data records         each record holds a fixed slice of every signal in turn,
//                        as little-endian integers (16-bit for EDF, 24-bit for BDF)

const MAX_SIGNALS = 4096;
const WHOLE_FILE_ANNOTATION_LIMIT = 128 * 1024 * 1024;

function text(buf, start, length) {
  return buf.toString('latin1', start, start + length).trim();
}

function number(buf, start, length) {
  return Number(text(buf, start, length));
}

function parseStart(dateText, timeText) {
  const d = dateText.split('.').map(Number);
  const t = timeText.split('.').map(Number);
  if (d.length !== 3 || t.length !== 3 || [...d, ...t].some(Number.isNaN)) return null;
  const year = d[2] >= 85 ? 1900 + d[2] : 2000 + d[2];
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(d[1])}-${pad(d[0])} ${pad(t[0])}:${pad(t[1])}:${pad(t[2])}`;
}

class EdfFile {
  constructor(reader, header) {
    this.reader = reader;
    this.header = header;
  }

  /** reader: { size: number, read(offset, length): Promise<Buffer> } */
  static async open(reader) {
    const fixed = await reader.read(0, 256);
    if (fixed.length < 256) throw new Error('File is too short to be an EDF or BDF file.');

    const isBdf = fixed[0] === 0xff && fixed.toString('latin1', 1, 8) === 'BIOSEMI';
    if (!isBdf && text(fixed, 0, 8) !== '0') {
      throw new Error('This does not look like an EDF or BDF file (unrecognised header).');
    }

    const numSignals = number(fixed, 252, 4);
    if (!Number.isInteger(numSignals) || numSignals < 1 || numSignals > MAX_SIGNALS) {
      throw new Error(`Header reports an invalid number of signals (${text(fixed, 252, 4)}).`);
    }

    const sig = await reader.read(256, numSignals * 256);
    if (sig.length < numSignals * 256) throw new Error('File ends inside the signal headers.');

    const bytesPerSample = isBdf ? 3 : 2;
    const headerBytes = 256 + numSignals * 256;
    let recordDuration = number(fixed, 244, 8);
    if (!(recordDuration > 0)) recordDuration = 1;

    const field = (blockOffset, width, i) => text(sig, blockOffset * numSignals + i * width, width);
    const signals = [];
    let byteOffset = 0;
    for (let i = 0; i < numSignals; i++) {
      const label = field(0, 16, i);
      const physMin = Number(field(104, 8, i));
      const physMax = Number(field(112, 8, i));
      const digMin = Number(field(120, 8, i));
      const digMax = Number(field(128, 8, i));
      const samplesPerRecord = Number(field(216, 8, i));
      if (!Number.isInteger(samplesPerRecord) || samplesPerRecord < 0) {
        throw new Error(`Signal "${label}" has an invalid sample count.`);
      }
      const digRange = digMax - digMin;
      const gain = digRange !== 0 && Number.isFinite(digRange) ? (physMax - physMin) / digRange : 1;
      signals.push({
        index: i,
        label,
        unit: field(96, 8, i),
        transducer: field(16, 80, i),
        prefilter: field(136, 80, i),
        physMin,
        physMax,
        digMin,
        digMax,
        gain: Number.isFinite(gain) && gain !== 0 ? gain : 1,
        samplesPerRecord,
        sampleRate: samplesPerRecord / recordDuration,
        byteOffset,
        isAnnotation: label === 'EDF Annotations' || label === 'BDF Annotations',
      });
      byteOffset += samplesPerRecord * bytesPerSample;
    }

    const recordBytes = byteOffset;
    if (recordBytes === 0) throw new Error('File declares no samples.');

    // The record count can be -1 while a recording is in progress, and some
    // writers get it wrong, so never trust it beyond what the file holds.
    const available = Math.floor(Math.max(0, reader.size - headerBytes) / recordBytes);
    const declared = number(fixed, 236, 8);
    const numRecords = Number.isInteger(declared) && declared >= 0 ? Math.min(declared, available) : available;

    return new EdfFile(reader, {
      format: isBdf ? 'BDF' : text(fixed, 192, 44).startsWith('EDF+') ? 'EDF+' : 'EDF',
      discontinuous: text(fixed, 192, 44).startsWith('EDF+D'),
      patient: text(fixed, 8, 80),
      recording: text(fixed, 88, 80),
      startTime: parseStart(text(fixed, 168, 8), text(fixed, 176, 8)),
      numRecords,
      recordDuration,
      duration: numRecords * recordDuration,
      headerBytes,
      recordBytes,
      bytesPerSample,
      signals,
    });
  }

  /** Header fields the viewer needs, safe to send as JSON. */
  summary() {
    const h = this.header;
    return {
      format: h.format,
      discontinuous: h.discontinuous,
      patient: h.patient,
      recording: h.recording,
      startTime: h.startTime,
      duration: h.duration,
      numRecords: h.numRecords,
      recordDuration: h.recordDuration,
      signals: h.signals
        .filter((s) => !s.isAnnotation && s.samplesPerRecord > 0)
        .map((s) => ({
          index: s.index,
          label: s.label,
          unit: s.unit,
          sampleRate: s.sampleRate,
          prefilter: s.prefilter,
        })),
    };
  }

  /**
   * Read `duration` seconds starting at `start` for the given signal indices.
   * When a signal has far more samples than `maxPoints`, each returned point
   * becomes a (min, max) pair so that short spikes stay visible.
   */
  async readWindow(start, duration, maxPoints, indices) {
    const h = this.header;
    const begin = Math.max(0, Math.min(start, h.duration));
    const end = Math.max(begin, Math.min(begin + duration, h.duration));
    const first = Math.floor(begin / h.recordDuration);
    const last = Math.min(h.numRecords - 1, Math.floor((end - 1e-9) / h.recordDuration));
    if (!(end > begin) || last < first) return { start: begin, duration: end - begin, channels: [] };

    const buf = await this.reader.read(h.headerBytes + first * h.recordBytes, (last - first + 1) * h.recordBytes);
    const records = Math.floor(buf.length / h.recordBytes);
    const points = Math.max(16, Math.floor(maxPoints));
    const bdf = h.bytesPerSample === 3;
    const round = (v) => Math.round(v * 1000) / 1000;
    const channels = [];

    for (const index of indices) {
      const s = h.signals[index];
      if (!s || s.isAnnotation || s.samplesPerRecord === 0) continue;
      const spr = s.samplesPerRecord;
      const rate = s.sampleRate;
      const g0 = Math.max(first * spr, Math.ceil(begin * rate - 1e-9));
      const g1 = Math.min((first + records) * spr, Math.ceil(end * rate - 1e-9));
      const n = g1 - g0;
      if (n <= 0) continue;

      const sample = (g) => {
        const pos = (Math.floor(g / spr) - first) * h.recordBytes + s.byteOffset + (g % spr) * h.bytesPerSample;
        const dig = bdf ? buf.readIntLE(pos, 3) : buf.readInt16LE(pos);
        return (dig - s.digMin) * s.gain + s.physMin;
      };

      if (n <= points * 2) {
        const y = new Array(n);
        for (let k = 0; k < n; k++) y[k] = round(sample(g0 + k));
        channels.push({ index, mode: 'raw', t0: g0 / rate, dt: 1 / rate, y });
      } else {
        const min = new Array(points);
        const max = new Array(points);
        for (let b = 0; b < points; b++) {
          const from = g0 + Math.floor((b * n) / points);
          const to = g0 + Math.floor(((b + 1) * n) / points);
          let lo = Infinity;
          let hi = -Infinity;
          for (let g = from; g < to; g++) {
            const v = sample(g);
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
          min[b] = round(lo);
          max[b] = round(hi);
        }
        channels.push({ index, mode: 'minmax', t0: g0 / rate, dt: n / points / rate, min, max });
      }
    }
    return { start: begin, duration: end - begin, channels };
  }

  /** Event markers stored in EDF+/BDF+ annotation signals: [{ onset, duration, text }]. */
  async readAnnotations(limit = 20000) {
    const h = this.header;
    const tracks = h.signals.filter((s) => s.isAnnotation && s.samplesPerRecord > 0);
    if (tracks.length === 0) return [];

    const total = h.numRecords * h.recordBytes;
    const whole = total <= WHOLE_FILE_ANNOTATION_LIMIT ? await this.reader.read(h.headerBytes, total) : null;
    const out = [];

    for (let r = 0; r < h.numRecords && out.length < limit; r++) {
      for (const s of tracks) {
        const length = s.samplesPerRecord * h.bytesPerSample;
        const offset = r * h.recordBytes + s.byteOffset;
        const chunk = whole
          ? whole.subarray(offset, offset + length)
          : await this.reader.read(h.headerBytes + offset, length);
        parseAnnotations(chunk, out);
      }
    }
    out.sort((a, b) => a.onset - b.onset);
    return out.slice(0, limit);
  }
}

// Annotations are stored as "+onset[\x15duration]\x14text\x14...\x14\x00" lists.
// The first entry of every record has no text: it only timestamps the record.
function parseAnnotations(chunk, out) {
  let i = 0;
  while (i < chunk.length) {
    let end = chunk.indexOf(0, i);
    if (end === -1) end = chunk.length;
    if (end > i) {
      const parts = chunk.toString('utf8', i, end).split('\x14');
      const [onsetText, durationText] = parts[0].split('\x15');
      const onset = Number.parseFloat(onsetText);
      const duration = Number.parseFloat(durationText);
      if (Number.isFinite(onset)) {
        for (const label of parts.slice(1)) {
          if (label.trim()) {
            out.push({ onset, duration: Number.isFinite(duration) ? duration : 0, text: label.trim() });
          }
        }
      }
    }
    i = end + 1;
  }
}

module.exports = { EdfFile };

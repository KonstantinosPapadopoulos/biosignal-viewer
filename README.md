# Biosignal Viewer

Open EDF, EDF+ and BDF recordings directly in VS Code or Cursor. These are the
common file formats for EEG, sleep studies, ECG and other biosignals. Click a
`.edf` or `.bdf` file and it opens as stacked, scrollable signal traces instead
of unreadable binary.

## Features

- One row per signal, with channel names and a time axis
- Event markers from EDF+/BDF+ annotations, drawn as coloured lines and shaded spans
- Channel filter: type `C3 C4 Cz` to show only matching channels
- Adjustable time window (1 s up to the whole recording) and trace size
- Reads only the part of the file on screen, so long recordings open quickly
- Follows your editor colour theme

## Controls

| Action | Mouse / trackpad | Keyboard |
|---|---|---|
| Move through time | Drag, or scroll sideways (Shift + wheel) | Left / Right (Shift for a full window), Home / End |
| Show more or fewer seconds | Ctrl/Cmd + wheel | `-` / `+` |
| Make traces larger or smaller | Toolbar buttons | Up / Down |
| Scroll through channels | Scroll vertically | |

Hover over a trace to read the time and value under the pointer.

## Limits

- View only: no filtering, re-referencing or editing.
- EDF+ files with gaps between records (EDF+D) are shown as if continuous.
- Each trace is centred on its own average for the visible window, so absolute
  offsets are not shown.

## Development

```
npm test                         # check the file reader
npm run preview -- file.edf      # open the viewer in a web browser
npm run package                  # build the .vsix installer
```

Press F5 in VS Code with this folder open to try the extension in a test window.

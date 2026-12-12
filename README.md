<h1 align="center">🎧 Spotify Panel Controls</h1>

<p align="center">
  Spotify in your GNOME top bar — now playing, album art, progress and controls, with smooth animations.
</p>

<p align="center">
  <img alt="GNOME Shell 49 | 50" src="https://img.shields.io/badge/GNOME%20Shell-49%20%7C%2050-4a86cf?logo=gnome&logoColor=white">
  <img alt="License GPL-2.0-or-later" src="https://img.shields.io/badge/license-GPL--2.0--or--later-blue">
  <img alt="Spotify via MPRIS" src="https://img.shields.io/badge/Spotify-MPRIS-1ed760?logo=spotify&logoColor=white">
</p>

<p align="center">
  <img src="docs/screenshots/overview.png" alt="Panel item and popup card" width="720">
</p>

## Screenshots

| Panel | Playing | Paused |
|:--:|:--:|:--:|
| ![Panel item](docs/screenshots/panel.png) | ![Popup card while playing](docs/screenshots/card.png) | ![Popup card while paused](docs/screenshots/paused.png) |

*Screenshots use a demo player with placeholder artwork.*

## Features

- **Panel item** — play/pause icon plus "Artist – Title", centred in the top bar; hides itself when Spotify isn't running.
- **Popup card** — large album cover, title / artist / album, a **seekable progress bar** with elapsed and total time, and previous / play-pause / next buttons.
- **Shuffle and repeat** — toggle shuffle, cycle repeat off → all → one track; active state shown in green.
- **Animations** — text slides and the cover cross-fades on track change, the play button pops between ▶ and ⏸, the cover settles slightly when paused, buttons squash when pressed, and the card's rows fade in when the menu opens. All of it switches off when GNOME's *enable animations* setting is off.
- **Quick actions** — middle-click the panel item to play/pause; scroll over it to skip tracks.
- **Works with any Spotify build** — Flatpak, apt/deb and snap, because it uses the standard MPRIS D-Bus interface.

## Requirements

- GNOME Shell **49 or 50**
- Spotify desktop client (any packaging)

## Installation

### From source
```bash
git clone https://github.com/Raghavan2005/spotify-panel-controls.git
cd spotify-panel-controls
D=~/.local/share/gnome-shell/extensions/spotify-panel-controls@raghavan2005.github.io
mkdir -p "$D"
cp extension.js util.js stylesheet.css metadata.json "$D"/
```
**Log out and back in** — on Wayland GNOME only discovers new extensions at login — then enable it:
```bash
gnome-extensions enable spotify-panel-controls@raghavan2005.github.io
```

### From extensions.gnome.org
Not published yet.

## Usage

| Action | Result |
|---|---|
| Click the panel item | Open / close the card |
| Middle-click the panel item | Play / pause |
| Scroll up / down over the panel item | Previous / next track |
| Click or drag the progress bar | Seek |
| Shuffle / repeat buttons | Toggle shuffle · cycle repeat mode |

## How it works

The extension talks to `org.mpris.MediaPlayer2.spotify` on the session bus: it reads `PlaybackStatus`, `Metadata`, `Shuffle` and `LoopStatus` from a cached `Gio.DBusProxy` and reacts to property-change signals. The progress bar is extrapolated locally four times a second and re-synced with the real `Position` every ~5 s, so it stays smooth without constant D-Bus traffic. Covers are downloaded once and cached in `~/.cache/spotify-panel-controls/` (entries older than 14 days are pruned on start).

## Troubleshooting

- **`Extension does not exist` after copying files** — you haven't logged out and back in yet (Wayland).
- **Nothing in the top bar** — start playing something; the item only appears while Spotify is running. Extensions that rearrange the panel (e.g. Just Perfection, multi-monitor bars) can hide or move it.
- **Look at the logs:**
  ```bash
  journalctl -f -o cat /usr/bin/gnome-shell
  ```
- **Check MPRIS is exposed:** `busctl --user list | grep mpris`

## Development

Test changes without logging out using a nested shell (Ubuntu: `sudo apt install mutter-dev-bin`):
```bash
dbus-run-session -- gnome-shell --devkit --wayland
```
Code layout:

| File | Purpose |
|---|---|
| `extension.js` | Panel indicator, popup card, animations, MPRIS handling |
| `util.js` | Shared constants, animation helpers, cover download/cache |
| `stylesheet.css` | Styling |
| `metadata.json` | Extension metadata |

## Roadmap

- [ ] Preferences window (label length, hide when paused, scroll behaviour)
- [ ] Volume control
- [ ] Support other MPRIS players
- [ ] Translations
- [ ] Publish on extensions.gnome.org

## Contributing

Issues and pull requests are welcome. Please include your GNOME Shell version (`gnome-shell --version`) and relevant log lines when reporting a bug.

## License

GPL-2.0-or-later — see [LICENSE](LICENSE). Not affiliated with or endorsed by Spotify; "Spotify" is a trademark of Spotify AB.

# Spotify Panel Controls

A GNOME Shell extension that puts Spotify in the top bar: the current track as a panel label, and a popup card with album art, progress bar, and playback controls. It talks to Spotify over MPRIS, so it works with the Flatpak, apt and snap builds.

## Features
- Panel item with play/pause state and "Artist – Title"
- Popup card: cover art, seekable progress bar, previous / play-pause / next, shuffle and repeat
- Animations on track change, play/pause and menu open (respects GNOME's "enable animations" setting)
- Middle-click toggles play/pause; scroll over the panel item to skip tracks
- Hides itself when Spotify is not running

## Requirements
GNOME Shell 49 or 50.

## Install from source
```bash
git clone https://github.com/Raghavan2005/spotify-panel-controls.git
cd spotify-panel-controls
mkdir -p ~/.local/share/gnome-shell/extensions/spotify-panel-controls@local
cp extension.js util.js stylesheet.css metadata.json ~/.local/share/gnome-shell/extensions/spotify-panel-controls@local/
```
Log out and back in (required on Wayland), then:
```bash
gnome-extensions enable spotify-panel-controls@local
```

## Development
Test without logging out using a nested shell (needs `mutter-dev-bin` on Ubuntu):
```bash
dbus-run-session -- gnome-shell --devkit --wayland
```

## License
GPL-2.0-or-later. See [LICENSE](LICENSE).

import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    BUS_NAME, PATH, PLAYER_IFACE, PROPS_IFACE,
    EASE_OUT_CUBIC, EASE_OUT_QUAD, EASE_IN_QUAD,
    fmt, ellipsize, centerPivot, cssUrl, bounce, popIcon, fetchCover,
} from './util.js';

const MAX_PANEL_CHARS = 34;
const TICK_MS = 250;            // progress-bar refresh while the menu is open
const RESYNC_TICKS = 20;        // re-read the real position every ~5 s
const ART_CACHE_MAX_AGE_S = 14 * 24 * 3600;
const SKIP_THROTTLE_MS = 350;   // scroll-to-skip rate limit

const Indicator = GObject.registerClass(
class SpotifyIndicator extends PanelMenu.Button {
    _init(cacheDir) {
        super._init(0.5, 'Spotify Controls', false);

        this._cacheDir = cacheDir;
        this._session = new Soup.Session();
        this._cancellable = new Gio.Cancellable();
        this._uiSettings = St.Settings.get();

        this._proxy = null;
        this._timer = 0;
        this._dragging = false;
        this._swapping = new Set();
        this._lastSkip = 0;
        this._appeared = false;

        // Current track / playback model
        this._view = {title: '', artist: '', album: '', panelText: ''};
        this._trackKey = null;
        this._artUrl = null;
        this._hasArt = false;
        this._trackId = null;
        this._length = 0;
        this._playing = false;
        this._basePos = 0;
        this._baseTs = GLib.get_monotonic_time();
        this._tick = 0;

        this._buildPanel();
        this._buildCard();
        this._connectInput();

        this.visible = false;
        this._connectPlayer();
    }

    // ------------------------------------------------------------------ UI --

    _buildPanel() {
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._panelIcon = centerPivot(new St.Icon({
            icon_name: 'media-playback-start-symbolic', style_class: 'system-status-icon'}));
        this._panelLabel = ellipsize(new St.Label({
            style_class: 'spc-panel-label', y_align: Clutter.ActorAlign.CENTER}));
        box.add_child(this._panelIcon);
        box.add_child(this._panelLabel);
        this.add_child(box);
    }

    _buildCard() {
        this.menu.box.add_style_class_name('spc-menu');
        const card = new St.BoxLayout({vertical: true, style_class: 'spc-card', x_expand: true});
        this._card = card;

        // Album art: two stacked layers so a new cover can cross-fade over the old one.
        this._art = centerPivot(new St.Widget({
            style_class: 'spc-art', x_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout()}));
        this._artBase = new St.Widget({style_class: 'spc-art-layer', x_expand: true, y_expand: true});
        this._artTop = new St.Widget({style_class: 'spc-art-layer', x_expand: true, y_expand: true, opacity: 0});
        this._artPlaceholder = new St.Icon({
            icon_name: 'audio-x-generic-symbolic', icon_size: 72, style_class: 'spc-art-placeholder',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            x_expand: true, y_expand: true});
        this._art.add_child(this._artPlaceholder);
        this._art.add_child(this._artBase);
        this._art.add_child(this._artTop);
        card.add_child(this._art);

        this._info = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER});
        this._title = ellipsize(new St.Label({style_class: 'spc-title', x_align: Clutter.ActorAlign.CENTER}));
        this._artist = ellipsize(new St.Label({style_class: 'spc-artist', x_align: Clutter.ActorAlign.CENTER}));
        this._album = ellipsize(new St.Label({style_class: 'spc-album', x_align: Clutter.ActorAlign.CENTER}));
        this._info.add_child(this._title);
        this._info.add_child(this._artist);
        this._info.add_child(this._album);
        card.add_child(this._info);

        this._slider = new Slider(0);
        this._slider.add_style_class_name('spc-slider');
        this._slider.connect('drag-begin', () => {
            this._dragging = true;
            return Clutter.EVENT_PROPAGATE;
        });
        this._slider.connect('drag-end', () => {
            this._dragging = false;
            this._seek();
            return Clutter.EVENT_PROPAGATE;
        });
        this._slider.connect('notify::value', () => {
            if (this._dragging)
                this._posLabel.text = fmt(this._slider.value * this._length);
        });
        card.add_child(this._slider);

        this._times = new St.BoxLayout({x_expand: true});
        this._posLabel = new St.Label({style_class: 'spc-time', text: '0:00', x_expand: true});
        this._lenLabel = new St.Label({style_class: 'spc-time', text: '0:00', x_align: Clutter.ActorAlign.END});
        this._times.add_child(this._posLabel);
        this._times.add_child(this._lenLabel);
        card.add_child(this._times);

        this._controls = new St.BoxLayout({
            style_class: 'spc-controls', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._shuffleBtn = this._btn('media-playlist-shuffle-symbolic', 18, 'spc-btn-small', () => this._toggleShuffle());
        this._prevBtn = this._btn('media-skip-backward-symbolic', 22, '', () => this._call('Previous'));
        this._playBtn = this._btn('media-playback-start-symbolic', 26, 'spc-play', () => this._call('PlayPause'));
        this._nextBtn = this._btn('media-skip-forward-symbolic', 22, '', () => this._call('Next'));
        this._loopBtn = this._btn('media-playlist-repeat-symbolic', 18, 'spc-btn-small', () => this._cycleLoop());
        for (const b of [this._shuffleBtn, this._prevBtn, this._playBtn, this._nextBtn, this._loopBtn])
            this._controls.add_child(b);
        card.add_child(this._controls);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_child(card);
        this.menu.addMenuItem(item);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._pollPosition();
                this._startTimer();
                this._animateIn();
            } else {
                this._stopTimer();
            }
        });
    }

    _btn(icon, size, extraClass, cb) {
        const b = centerPivot(new St.Button({
            style_class: `spc-btn ${extraClass}`.trim(), can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            child: centerPivot(new St.Icon({icon_name: icon, icon_size: size}))}));
        b.connect('clicked', () => {
            if (this._animOn()) bounce(b);
            cb();
        });
        return b;
    }

    _connectInput() {
        // Middle-click toggles play/pause; scroll skips tracks.
        this.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === Clutter.BUTTON_MIDDLE) {
                this._call('PlayPause');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('scroll-event', (_a, ev) => {
            let dir = ev.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.SMOOTH) {
                const [, dy] = ev.get_scroll_delta();
                if (dy === 0)
                    return Clutter.EVENT_PROPAGATE;
                dir = dy < 0 ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN;
            }
            if (dir !== Clutter.ScrollDirection.UP && dir !== Clutter.ScrollDirection.DOWN)
                return Clutter.EVENT_PROPAGATE;

            const now = GLib.get_monotonic_time() / 1000;
            if (now - this._lastSkip > SKIP_THROTTLE_MS) {
                this._lastSkip = now;
                this._call(dir === Clutter.ScrollDirection.UP ? 'Previous' : 'Next');
            }
            return Clutter.EVENT_STOP;
        });
    }

    // ----------------------------------------------------------- animation --

    _animOn() { return this._uiSettings.enable_animations; }

    /** Fade+slide the card's rows in, one after another, whenever the menu opens. */
    _animateIn() {
        if (!this._animOn()) return;
        const rows = [this._art, this._info, this._slider, this._times, this._controls];
        rows.forEach((row, i) => {
            row.remove_all_transitions();
            row.set({opacity: 0, translation_y: 14});
            row.ease({
                opacity: 255, translation_y: 0, duration: 300, delay: 40 + i * 45, mode: EASE_OUT_CUBIC,
            });
        });
        // The art keeps its own pause-scale, so restore it after the row animation.
        this._applyArtScale(false);
    }

    /** Cover shrinks slightly while paused, like a record settling. */
    _applyArtScale(animate = true) {
        const s = this._playing ? 1 : 0.93;
        if (animate && this._animOn()) {
            this._art.ease({scale_x: s, scale_y: s, duration: 350, mode: EASE_OUT_CUBIC});
        } else {
            this._art.set({scale_x: s, scale_y: s});
        }
    }

    /**
     * Slide the old text up/out, render the *latest* text, slide it in from below.
     * `render` reads current state, so rapid track changes never show stale text.
     */
    _swap(actor, render) {
        if (!this._animOn() || !actor.mapped) {
            render();
            return;
        }
        if (this._swapping.has(actor)) return;   // the running swap renders the latest state
        this._swapping.add(actor);
        actor.ease({
            opacity: 0, translation_y: -8, duration: 130, mode: EASE_IN_QUAD,
            onComplete: () => {
                this._swapping.delete(actor);
                render();
                actor.translation_y = 8;
                actor.ease({opacity: 255, translation_y: 0, duration: 280, mode: EASE_OUT_CUBIC});
            },
        });
    }

    _renderInfo() {
        const v = this._view;
        this._title.text = v.title;
        this._artist.text = v.artist;
        this._artist.visible = v.artist !== '';
        this._album.text = v.album;
        this._album.visible = v.album !== '';
    }

    _renderPanelText() {
        this._panelLabel.text = this._view.panelText;
    }

    // ------------------------------------------------------------- D-Bus ----

    _connectPlayer() {
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            null, BUS_NAME, PATH, PLAYER_IFACE, this._cancellable, (_s, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(`spotify-panel-controls: ${e.message}`);
                    return;
                }
                this._handlerIds = [
                    this._proxy.connect('notify::g-name-owner', () => this._sync()),
                    this._proxy.connect('g-properties-changed', () => this._sync()),
                    this._proxy.connect('g-signal', (_p, _sender, name) => {
                        if (name === 'Seeked') this._pollPosition();
                    }),
                ];
                this._sync();
            });
    }

    _alive() {
        return this._proxy !== null && this._proxy.g_name_owner !== null;
    }

    _call(method, params = null) {
        if (!this._alive()) return;
        this._proxy.call(method, params, Gio.DBusCallFlags.NONE, -1, this._cancellable, (p, res) => {
            try { p.call_finish(res); } catch (_e) { /* player refused or went away */ }
        });
    }

    _setProp(name, variant) {
        if (!this._alive()) return;
        Gio.DBus.session.call(BUS_NAME, PATH, PROPS_IFACE, 'Set',
            new GLib.Variant('(ssv)', [PLAYER_IFACE, name, variant]),
            null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (c, res) => {
                try { c.call_finish(res); } catch (_e) { /* ignore */ }
            });
    }

    _toggleShuffle() {
        const cur = this._proxy?.get_cached_property('Shuffle')?.unpack() ?? false;
        this._setProp('Shuffle', new GLib.Variant('b', !cur));
    }

    _cycleLoop() {
        const cur = this._proxy?.get_cached_property('LoopStatus')?.unpack() ?? 'None';
        const next = {None: 'Playlist', Playlist: 'Track', Track: 'None'}[cur] ?? 'None';
        this._setProp('LoopStatus', new GLib.Variant('s', next));
    }

    _seek() {
        if (!this._alive() || !this._trackId || this._length <= 0) return;
        const pos = Math.floor(this._slider.value * this._length);
        this._rebase(pos);
        this._call('SetPosition', new GLib.Variant('(ox)', [this._trackId, pos]));
    }

    // ---------------------------------------------------------- position ----

    _rebase(pos) {
        this._basePos = pos;
        this._baseTs = GLib.get_monotonic_time();
    }

    _currentPos() {
        let pos = this._basePos;
        if (this._playing) pos += GLib.get_monotonic_time() - this._baseTs;
        return Math.max(0, this._length > 0 ? Math.min(pos, this._length) : pos);
    }

    _renderProgress() {
        if (this._dragging) return;
        const pos = this._currentPos();
        this._posLabel.text = fmt(pos);
        this._slider.value = this._length > 0 ? pos / this._length : 0;
    }

    _startTimer() {
        this._stopTimer();
        this._tick = 0;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            // The bar is extrapolated locally every tick (smooth) and re-synced now and then.
            if (++this._tick % RESYNC_TICKS === 0) this._pollPosition();
            this._renderProgress();
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this._timer, '[spotify-panel-controls] progress');
    }

    _stopTimer() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    _pollPosition() {
        if (!this._alive()) return;
        Gio.DBus.session.call(BUS_NAME, PATH, PROPS_IFACE, 'Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']), new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (conn, res) => {
                try {
                    const [pos] = conn.call_finish(res).recursiveUnpack();
                    this._rebase(Number(pos));
                    this._renderProgress();
                } catch (_e) { /* player gone, or call cancelled during teardown */ }
            });
    }

    // -------------------------------------------------------------- art -----

    _setArtImmediate(path) {
        this._artTop.remove_all_transitions();
        this._artTop.opacity = 0;
        this._artBase.style = path ? `background-image: ${cssUrl(path)};` : null;
        this._artPlaceholder.visible = !path;
        this._hasArt = !!path;
    }

    _showArt(path) {
        if (!path || !this._hasArt || !this._animOn() || !this._art.mapped) {
            this._setArtImmediate(path);
            return;
        }
        // Commit a half-finished cross-fade first so the next one starts from what is on screen.
        if (this._artTop.opacity > 0)
            this._artBase.style = this._artTop.style;
        this._artTop.remove_all_transitions();
        this._artTop.style = `background-image: ${cssUrl(path)};`;
        this._artTop.opacity = 0;
        this._artTop.ease({
            opacity: 255, duration: 450, mode: EASE_OUT_QUAD,
            onComplete: () => {
                this._artBase.style = this._artTop.style;
                this._artTop.opacity = 0;
            },
        });
    }

    _loadArt(url) {
        if (!url) {
            this._setArtImmediate(null);
            return;
        }
        fetchCover(this._session, this._cancellable, this._cacheDir, url, path => {
            if (this._artUrl === url)   // ignore covers for tracks we already moved past
                this._showArt(path);
        });
    }

    // ----------------------------------------------------- state -> UI ------

    _sync() {
        const p = this._proxy;
        if (!this._alive()) {
            this._appeared = false;
            this.visible = false;
            this.menu.close();
            this._stopTimer();
            return;
        }

        const status = p.get_cached_property('PlaybackStatus')?.unpack();
        const meta = p.get_cached_property('Metadata')?.recursiveUnpack() ?? {};
        const title = meta['xesam:title'] || 'Spotify';
        const artists = meta['xesam:artist'];
        const artist = Array.isArray(artists) ? artists.join(', ') : (artists ?? '');
        const album = meta['xesam:album'] ?? '';
        const playing = status === 'Playing';

        // --- track identity ---
        const trackId = meta['mpris:trackid'] ?? null;
        const key = `${trackId}|${title}|${artist}`;
        const trackChanged = this._trackKey !== null && key !== this._trackKey;
        const firstTrack = this._trackKey === null;
        this._trackKey = key;
        this._trackId = trackId;
        this._length = Number(meta['mpris:length'] ?? 0);
        this._lenLabel.text = fmt(this._length);

        // --- text model ---
        let text = artist ? `${artist} – ${title}` : title;
        if (text.length > MAX_PANEL_CHARS) text = `${text.slice(0, MAX_PANEL_CHARS - 1)}…`;
        this._view = {title, artist, album, panelText: text};

        if (trackChanged) {
            this._swap(this._info, () => this._renderInfo());
            this._swap(this._panelLabel, () => this._renderPanelText());
            this._rebase(0);
            this._renderProgress();
            this._pollPosition();
        } else if (firstTrack || (!this._swapping.has(this._info) && !this._swapping.has(this._panelLabel))) {
            this._renderInfo();
            this._renderPanelText();
        }

        // --- play state ---
        if (playing !== this._playing || firstTrack) {
            this._rebase(this._currentPos());     // fold elapsed time into the base before the rate changes
            this._playing = playing;
            const icon = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            if (this._playBtn.child.icon_name !== icon) {
                this._playBtn.child.icon_name = icon;
                if (this._animOn() && !firstTrack) popIcon(this._playBtn.child);
            }
            this._panelIcon.icon_name = playing ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
            if (this._animOn() && !firstTrack) popIcon(this._panelIcon);
            this._applyArtScale(!firstTrack);
            this._pollPosition();
        }

        // --- shuffle / loop ---
        const shuffle = p.get_cached_property('Shuffle')?.unpack() ?? false;
        const loop = p.get_cached_property('LoopStatus')?.unpack() ?? 'None';
        shuffle ? this._shuffleBtn.add_style_class_name('spc-active') : this._shuffleBtn.remove_style_class_name('spc-active');
        loop !== 'None' ? this._loopBtn.add_style_class_name('spc-active') : this._loopBtn.remove_style_class_name('spc-active');
        this._loopBtn.child.icon_name = loop === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';

        // --- cover ---
        const artUrl = meta['mpris:artUrl'] ?? null;
        if (artUrl !== this._artUrl) {
            this._artUrl = artUrl;
            this._loadArt(artUrl);
        }

        // --- appear ---
        if (!this._appeared) {
            this._appeared = true;
            this.visible = true;
            if (this._animOn()) {
                this.opacity = 0;
                this.ease({opacity: 255, duration: 400, mode: EASE_OUT_QUAD});
            }
        }
        this._renderProgress();
    }

    destroy() {
        this._stopTimer();
        this._cancellable.cancel();
        this._session.abort();
        if (this._proxy) {
            for (const id of this._handlerIds ?? [])
                this._proxy.disconnect(id);
            this._proxy = null;
        }
        super.destroy();
    }
});

/** Drop cached covers that have not been touched for two weeks. */
function pruneArtCache(dir) {
    try {
        const folder = Gio.File.new_for_path(dir);
        if (!folder.query_exists(null)) return;
        const now = GLib.get_real_time() / 1e6;
        const en = folder.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = en.next_file(null)) !== null) {
            if (now - info.get_modification_date_time().to_unix() > ART_CACHE_MAX_AGE_S)
                folder.get_child(info.get_name()).delete(null);
        }
    } catch (e) {
        console.error(`spotify-panel-controls: cache prune failed: ${e.message}`);
    }
}

export default class SpotifyPanelControls extends Extension {
    enable() {
        const cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'spotify-panel-controls']);
        pruneArtCache(cacheDir);
        this._indicator = new Indicator(cacheDir);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'center');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}

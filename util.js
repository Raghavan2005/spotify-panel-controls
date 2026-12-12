// Helpers for the panel indicator.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Soup from 'gi://Soup?version=3.0';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';

export const BUS_NAME = 'org.mpris.MediaPlayer2.spotify';
export const PATH = '/org/mpris/MediaPlayer2';
export const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
export const PROPS_IFACE = 'org.freedesktop.DBus.Properties';

export const {
    EASE_OUT_CUBIC, EASE_OUT_QUAD, EASE_IN_QUAD, EASE_OUT_BACK, EASE_IN_OUT_QUAD, LINEAR,
} = Clutter.AnimationMode;

export const fmt = us => {
    const s = Math.max(0, Math.floor(us / 1e6));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const ellipsize = label => {
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
};

export const centerPivot = actor => {
    actor.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
    return actor;
};

export const bottomPivot = actor => {
    actor.pivot_point = new Graphene.Point({x: 0.5, y: 1});
    return actor;
};

// Keep a user-supplied path from breaking out of the CSS url("...") literal.
export const cssUrl = path => `url("${path.replace(/[\\"\n]/g, c => `\\${c}`)}")`;

/** Squash an actor and spring it back (button press feedback). */
export function bounce(actor) {
    actor.remove_all_transitions();
    actor.ease({
        scale_x: 0.82, scale_y: 0.82, duration: 90, mode: EASE_OUT_QUAD,
        onComplete: () => actor.ease({scale_x: 1, scale_y: 1, duration: 280, mode: EASE_OUT_BACK}),
    });
}

/** Pop an icon in after its image changed. */
export function popIcon(icon) {
    icon.remove_all_transitions();
    icon.set({scale_x: 0.5, scale_y: 0.5, opacity: 0});
    icon.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: 240, mode: EASE_OUT_BACK});
}

/**
 * Resolve a cover URL (file://, http(s)://) to a local file, downloading into
 * `cacheDir` when needed, and hand the path to `onPath`. Never calls back after
 * `cancellable` is cancelled. Callers must ignore results for stale tracks.
 */
export function fetchCover(session, cancellable, cacheDir, url, onPath) {
    if (url.startsWith('file://')) {
        const path = Gio.File.new_for_uri(url).get_path();
        if (path) onPath(path);
        return;
    }
    if (!url.startsWith('https://') && !url.startsWith('http://'))
        return;

    const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, url, -1);
    const file = Gio.File.new_for_path(GLib.build_filenamev([cacheDir, name]));
    if (file.query_exists(null)) {
        onPath(file.get_path());
        return;
    }

    const msg = Soup.Message.new('GET', url);
    if (!msg) return;
    session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
        let bytes;
        try {
            bytes = s.send_and_read_finish(res);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`spotify-panel-controls: cover download failed: ${e.message}`);
            return;
        }
        if (msg.get_status() !== Soup.Status.OK) return;
        GLib.mkdir_with_parents(cacheDir, 0o755);
        file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE,
            cancellable, (f, wres) => {
                try {
                    f.replace_contents_finish(wres);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(`spotify-panel-controls: cover cache write failed: ${e.message}`);
                    return;
                }
                onPath(f.get_path());
            });
    });
}

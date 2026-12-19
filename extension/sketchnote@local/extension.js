// Sketchnote: talk, draw on screen, click to mark — snapshots taken at each mark.
//
// Start/finish with the configured start shortcut (default Alt+Shift+S). Screen snapshots
// are taken directly inside GNOME Shell with Shell.Screenshot (no portal prompt and no
// screen video recording overhead). The microphone and everything after Finish live in
// the Rust service (org.sketchnote.Service) on the session bus.
//
// While capturing:  Draw mode (default on, toggle with Alt+D or the pill's Draw button):
//                     drag = red stroke, tap/click = numbered pin (one-handed on touchpads)
//                     scroll = scrolls the app underneath, and clears the marks on screen
//                   Interact mode (Draw off):
//                     plain click = passes through to apps and logs a click event
//                     hold Shift + drag/click = draw stroke / drop pin
//                   Ctrl+Z = undo last stroke/pin,  Esc = cancel
//
// When a capture is ready its notes go on the clipboard, and the next Ctrl+V pastes the
// notes and then the contact sheet (two ordinary pastes, so any app accepts them).
// Alt+Shift+V does the same for the latest capture at any time.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {formatTime} from 'resource:///org/gnome/shell/misc/dateUtils.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const DEFAULT_SETTINGS = {
    start: '<Alt><Shift>s',
    paste: '<Alt><Shift>v',
    draw: '<Alt>d',
    start_in_draw_mode: true,
};
const PASTE_KEY = '<Control>v';
const PASTE_SETTLE_MS = 400;   // time an app gets to read the clipboard before it changes
const CLICK_SNAP_MS = 100;     // wait after a plain click so menus/dialogs paint before snapshotting
const TEXT_MIME = 'text/plain;charset=utf-8';
const CAPTURES = GLib.build_filenamev([GLib.get_user_data_dir(), 'sketchnote', 'captures']);
const CONFIG_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'sketchnote', 'config.toml']);
const FADE_HOLD = 0.5;         // seconds a finished stroke stays fully visible
const FADE_TIME = 1.0;         // ...then fades down to a faint ghost over this long
const GHOST_ALPHA = 0.25;      // faint trail kept on the current view until Finish or view change
const PIN_MAX_MOVE = 5;        // a Shift+press that moves less than this is a pin
const POLL_MS = 10;
const SCROLL_STEP = 10;        // scroll events report tenths of what virtual devices take
const SCROLL_PASS_MS = 500;    // Draw mode lets scrolls through for this long at a time
const GLOW_WIDTH = 28;         // px of red fade along each screen edge
const STATUS_MS = 6000;        // a "Ready" or "Failed" status hides itself after this
const DOT_STATES = ['starting', 'recording', 'busy', 'ready', 'failed'];
const METER_MS = 100;
const RECENT_CAPTURES = 5;     // how many the top-bar icon's menu lists
const LABEL_CHARS = 40;        // how much of what was said each of them shows

const now = () => GLib.get_monotonic_time();   // µs, same clock as Python's time.monotonic
const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

async function call(dest, path, iface, method, params = null, replyType = null) {
    const reply = await Gio.DBus.session.call(dest, path, iface, method, params,
        replyType ? new GLib.VariantType(replyType) : null, Gio.DBusCallFlags.NONE, -1, null);
    return reply?.deepUnpack();
}

const service = (method, params, replyType) => call('org.sketchnote.Service',
    '/org/sketchnote/Service', 'org.sketchnote.Service', method, params, replyType);

// A notification that stays in the message tray until dismissed. `actions` are
// [label, callback] pairs, shown as buttons.
function notifyProblem(title, body, actions = []) {
    const source = MessageTray.getSystemSource();
    const notification = new MessageTray.Notification({source, title, body});
    for (const [label, callback] of actions)
        notification.addAction(label, callback);
    source.addNotification(notification);
}

// What to tell the user about a failed call: the service's own sentence, or what to do
// when D-Bus can't start the service at all.
function describe(e) {
    const name = e instanceof GLib.Error ? Gio.DBusError.get_remote_error(e) : null;
    if (name === 'org.freedesktop.DBus.Error.ServiceUnknown' ||
        name?.startsWith('org.freedesktop.DBus.Error.Spawn'))
        return "Sketchnote's background service isn't installed or won't start. Run install.sh, then try again.";
    if (name)
        Gio.DBusError.strip_remote_error(e);
    return e.message;
}

// Bundles that have finished building (they have a summary.md), newest first.
function finishedBundles() {
    const names = [];
    try {
        const files = Gio.File.new_for_path(CAPTURES).enumerate_children('standard::name',
            Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = files.next_file(null));)
            names.push(info.get_name());
    } catch {
        return [];
    }
    return names.sort().reverse().map(n => GLib.build_filenamev([CAPTURES, n]))
        .filter(dir => GLib.file_test(`${dir}/summary.md`, GLib.FileTest.EXISTS));
}

// "5:00 PM · This button is misaligned… · 3 marks". The time comes from the bundle's name
// (2026-12-19_17-00-23.bundle), the rest from its notes.
function captureLabel(dir) {
    const [y, mo, d, h, mi, sec] = GLib.path_get_basename(dir).match(/\d+/g).map(Number);
    const time = formatTime(new Date(y, mo - 1, d, h, mi, sec)).trim();
    const notes = new TextDecoder().decode(readFile(`${dir}/summary.md`) ?? '');
    const marks = notes.match(/^- #/gm)?.length ?? 0;
    let said = notes.match(/“[\s,]*(.*?)[\s,]*”$/m)?.[1] || 'No speech';
    if (said.length > LABEL_CHARS)
        said = `${said.slice(0, LABEL_CHARS).trimEnd()}…`;
    return `${time} · ${said} · ${marks} ${marks === 1 ? 'mark' : 'marks'}`;
}

function readFile(path) {
    try {
        return GLib.file_get_contents(path)[1];
    } catch {
        return null;
    }
}

// App name, title and frame rect of the topmost ordinary window under (x, y).
function windowAt(x, y) {
    for (const actor of global.get_window_actors().slice().reverse()) {
        const w = actor.meta_window;
        if (!w || w.minimized || w.skip_taskbar || !w.showing_on_its_workspace())
            continue;
        const r = w.get_frame_rect();
        if (x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)
            return windowInfo(w);
    }
    return null;
}

function inside(actor, x, y) {
    const [ax, ay] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return x >= ax && y >= ay && x < ax + w && y < ay + h;
}

function windowInfo(w) {
    if (!w)
        return null;
    const r = w.get_frame_rect();
    const app = Shell.WindowTracker.get_default().get_window_app(w);
    return {
        app: app?.get_name() ?? w.get_wm_class() ?? '',
        title: w.get_title() ?? '',
        rect: [r.x, r.y, r.width, r.height],
    };
}

// Panel icon: brush always, plus a stop square while capturing. Click starts or finishes a
// capture, right-click lists the recent ones.
const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(onClick, onPick) {
        super._init(0.0, 'Sketchnote');
        // GNOME opens the menu on any click; here only a right-click does, see vfunc_event.
        this._clickGesture.set_enabled(false);
        this._onClick = onClick;
        this._onPick = onPick;
        this._pressed = false;
        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this._stop = new St.Icon({icon_name: 'media-playback-stop-symbolic',
            style_class: 'system-status-icon', visible: false});
        box.add_child(this._stop);
        box.add_child(new St.Icon({icon_name: 'document-edit-symbolic',
            style_class: 'system-status-icon'}));
        this.add_child(box);
    }

    setRecording(on) {
        this._stop.visible = on;
    }

    _openMenu() {
        this.menu.removeAll();
        const dirs = finishedBundles().slice(0, RECENT_CAPTURES);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(
            dirs.length ? 'Recent captures' : 'No captures in the last day'));
        for (const dir of dirs)
            this.menu.addAction(captureLabel(dir), () => this._onPick(dir));
        this.menu.open();
    }

    vfunc_event(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            if (event.get_button() !== Clutter.BUTTON_SECONDARY)
                this._pressed = true;
            else if (!this._stop.visible)       // the menu would cover what's being captured
                this._openMenu();
            return Clutter.EVENT_STOP;
        }
        // The click that closes an open menu is released here too; it has no press.
        if ((type === Clutter.EventType.BUTTON_RELEASE && this._pressed) ||
            type === Clutter.EventType.TOUCH_END) {
            this._pressed = false;
            this._onClick();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

// Live strokes and pins, drawn above all windows. Finished ones fade out, or down to a
// faint trail in Draw mode.
class Ink {
    constructor() {
        this.items = [];
        this.keepTrail = false;     // finished marks stay faintly visible (Draw mode)
        this.actor = new St.DrawingArea({reactive: false, x: 0, y: 0,
            width: global.stage.width, height: global.stage.height});
        this.actor.connect('repaint', area => this._paint(area));
        this._tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
            this.actor.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    remove(item) {
        this.items = this.items.filter(it => it !== item);
        this.actor.queue_repaint();
    }

    // Calls `fn` with the ink invisible and returns its result. Nothing blinks as long as
    // `fn` does its work before returning: the screen only repaints afterwards.
    hiddenDuring(fn) {
        this.actor.opacity = 0;
        try {
            return fn();
        } finally {
            this.actor.opacity = 255;
        }
    }

    // Drops finished marks when the view changes (window switch, scroll, mode switch or
    // Interact click), so marks from an earlier screen don't float over a new page.
    clearFinished() {
        this.items = this.items.filter(it => it.doneAt === null);
        this.actor.queue_repaint();
    }

    _paint(area) {
        const cr = area.get_context();
        const t = now() / 1e6;
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineWidth(3);
        for (const it of this.items) {
            const fade = it.doneAt === null ? 0 : Math.min(1, Math.max(0, (t - it.doneAt - FADE_HOLD) / FADE_TIME));
            const alpha = 1 - fade * (1 - (this.keepTrail ? GHOST_ALPHA : 0));
            cr.setSourceRGBA(1, 0.19, 0.19, alpha);
            if (it.points) {
                if (it.points.length < 2)
                    continue;
                const [[x0, y0], ...rest] = it.points;
                cr.moveTo(x0, y0);
                for (const [x, y] of rest)
                    cr.lineTo(x, y);
                cr.stroke();
            } else {
                // No number yet: it's only final once the notes are built (a click
                // nobody spoke about loses its number). Keyframes get the real one.
                cr.arc(it.x, it.y, 13, 0, 2 * Math.PI);
                cr.fill();
            }
        }
        cr.$dispose();
    }

    destroy() {
        GLib.source_remove(this._tick);
        this.actor.destroy();
    }
}

// The top-centre pill. During a capture: a state dot, "Starting…" or the timer, then
// Undo / Cancel / Finish. After one: a status line (Saving… / Transcribing… / Ready)
// with no buttons.
class Pill {
    constructor({onDraw, onUndo, onCancel, onFinish} = {}) {
        this.actor = new St.BoxLayout({style_class: 'sketchnote-pill', reactive: true});
        this._dot = new St.Widget({style_class: 'sketchnote-dot', y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this._dot);
        this._timer = new St.Label({style_class: 'sketchnote-timer', text: '',
            y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this._timer);
        // Mic level: a bar that follows your voice while recording.
        this._meter = new St.Widget({style_class: 'sketchnote-meter', y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        // Full track width, scaled down to the level (so HiDPI scaling just works).
        this._meterFill = new St.Widget({style_class: 'sketchnote-meter-fill', scale_x: 0});
        this._level = 0;
        this._meter.add_child(this._meterFill);
        this.actor.add_child(this._meter);
        this._micWarning = new St.Label({style_class: 'sketchnote-mic-warning', text: 'Mic is silent',
            y_align: Clutter.ActorAlign.CENTER, visible: false});
        this.actor.add_child(this._micWarning);
        this._sep = new St.Widget({style_class: 'sketchnote-sep'});
        this.actor.add_child(this._sep);

        this.draw = this._button('Draw', onDraw);
        this.undo = this._button('Undo', onUndo);
        this._cancel = this._button('Cancel', onCancel);
        this._finish = this._button('Finish', onFinish, 'sketchnote-finish');

        this.actor.connect('notify::width', () => this._place());
        Main.layoutManager.addTopChrome(this.actor);
    }

    _button(label, onClick, extraClass = '') {
        const b = new St.Button({label, style_class: `sketchnote-btn ${extraClass}`,
            y_align: Clutter.ActorAlign.CENTER});
        if (onClick)
            b.connect('clicked', onClick);
        this.actor.add_child(b);
        return b;
    }

    _place() {
        if (!this.actor.get_stage())
            return;
        const m = Main.layoutManager.primaryMonitor;
        this.actor.set_position(m.x + Math.floor((m.width - this.actor.width) / 2),
            m.y + Main.panel.height + 8);
    }

    // One of DOT_STATES colours the dot; `text` replaces the timer (null keeps it).
    setState(state, text = null) {
        DOT_STATES.forEach(st => this._dot.remove_style_class_name(st));
        this._dot.add_style_class_name(state);
        if (text !== null)
            this._timer.text = text;
    }

    // Status-only pill: no separator, no buttons.
    showStatus(state, text) {
        this._sep.visible = false;
        for (const b of [this.draw, this.undo, this._cancel, this._finish])
            b.visible = false;
        this.setState(state, text);
    }

    setDrawMode(on) {
        if (on)
            this.draw.add_style_class_name('sketchnote-draw-active');
        else
            this.draw.remove_style_class_name('sketchnote-draw-active');
    }

    // `level` 0..1; jumps up at once, falls back smoothly so speech doesn't flicker.
    setMicLevel(level) {
        this._meter.visible = true;
        this._level = Math.max(level, this._level * 0.75);
        this._meterFill.scale_x = this._level;
    }

    setMicSilent(silent) {
        this._micWarning.visible = silent;
    }

    setTime(seconds) {
        const s = Math.floor(seconds);
        this._timer.text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    destroy() {
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

export default class Sketchnote extends Extension {
    enable() {
        this._session = null;
        this._stopping = Promise.resolve();     // the previous session's teardown
        this._ui = null;
        this._stroke = null;
        this._drawMode = false;
        this._scroll = null;        // while Draw mode lets scrolling through, see _passScroll
        this._keys = new Map();     // action id -> handler
        this._indicator = new Indicator(() => this._toggle(), dir => this._pickCapture(dir));
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._accelId = global.display.connect('accelerator-activated', (_d, action) => {
            this._keys.get(action)?.();
        });
        this._settings = {...DEFAULT_SETTINGS};
        this._startKey = null;
        this._pasteLatestKey = null;
        this._reloadTimer = 0;
        this._configMonitor = null;
        this._applyGlobalKeys();

        this._armed = null;         // the capture on the clipboard, while Ctrl+V is ours
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._pointer = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._selection = global.display.get_selection();
        this._ownerId = this._selection.connect('owner-changed', (_s, type, source) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD && source !== this._armed?.source)
                this._disarm();     // something else was copied: Ctrl+V is normal again
        });
        this._readyId = Gio.DBus.session.signal_subscribe(null, 'org.sketchnote.Service',
            'BundleReady', '/org/sketchnote/Service', null, Gio.DBusSignalFlags.NONE,
            (_c, _sender, _path, _iface, _signal, params) => this._onBundleReady(...params.deepUnpack()));
        this._failedId = Gio.DBus.session.signal_subscribe(null, 'org.sketchnote.Service',
            'BundleFailed', '/org/sketchnote/Service', null, Gio.DBusSignalFlags.NONE,
            (_c, _sender, _path, _iface, _signal, params) => this._onBundleFailed(...params.deepUnpack()));
        // If the service dies mid-build (say, whisper crashes), no signal ever comes.
        this._serviceWatch = Gio.bus_watch_name(Gio.BusType.SESSION, 'org.sketchnote.Service',
            Gio.BusNameWatcherFlags.NONE, null, () => this._onServiceGone());
        this._status = null;        // the after-capture status pill
        this._owner = null;         // the finished capture the status pill is about
        this._watchConfig();
        this._reloadSettings(false);
    }

    disable() {
        if (this._session)
            this._cancel();
        this._disarm();
        this._owner = null;         // in-flight saves must not bring the pill back
        this._hideStatus();
        if (this._reloadTimer) {
            GLib.source_remove(this._reloadTimer);
            this._reloadTimer = 0;
        }
        this._configMonitor?.cancel();
        this._configMonitor = null;
        Gio.DBus.session.signal_unsubscribe(this._readyId);
        Gio.DBus.session.signal_unsubscribe(this._failedId);
        Gio.bus_unwatch_name(this._serviceWatch);
        this._selection.disconnect(this._ownerId);
        this._selection = null;
        this._keyboard = null;
        this._pointer = null;
        this._ungrabKey(this._pasteLatestKey);
        this._ungrabKey(this._startKey);
        global.display.disconnect(this._accelId);
        this._indicator.destroy();
        this._indicator = null;
    }

    // Watches config.toml so shortcut edits apply live without logging out.
    _watchConfig() {
        try {
            const file = Gio.File.new_for_path(CONFIG_FILE);
            this._configMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._configMonitor.connect('changed', (_m, _f, _o, eventType) => {
                if ([Gio.FileMonitorEvent.CHANGED, Gio.FileMonitorEvent.CHANGES_DONE_HINT,
                    Gio.FileMonitorEvent.CREATED, Gio.FileMonitorEvent.DELETED,
                    Gio.FileMonitorEvent.MOVED_IN].includes(eventType))
                    this._scheduleReloadSettings();
            });
        } catch (e) {
            console.warn(`sketchnote: could not watch config.toml: ${e.message}`);
        }
    }

    _scheduleReloadSettings() {
        if (this._reloadTimer)
            GLib.source_remove(this._reloadTimer);
        this._reloadTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._reloadTimer = 0;
            this._reloadSettings(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _reloadSettings(notifyOnError) {
        try {
            const [raw] = await service('Settings', null, '(s)');
            if (!this._indicator)
                return;             // disabled while waiting
            this._settings = {...DEFAULT_SETTINGS, ...JSON.parse(raw)};
            this._applyGlobalKeys();
        } catch (e) {
            console.warn(`sketchnote: could not load settings: ${e.message}`);
            if (notifyOnError && this._indicator)
                notifyProblem("Couldn't reload shortcuts", describe(e));
        }
    }

    _applyGlobalKeys() {
        this._ungrabKey(this._startKey);
        this._startKey = this._settings.start
            ? this._grabKey(this._settings.start, () => this._toggle()) : null;
        this._ungrabKey(this._pasteLatestKey);
        this._pasteLatestKey = this._settings.paste
            ? this._grabKey(this._settings.paste, () => this._pasteLatest()) : null;
    }

    _grabKey(accel, handler) {
        const action = global.display.grab_accelerator(accel, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (action === Meta.KeyBindingAction.NONE) {
            console.warn(`sketchnote: could not grab ${accel}`);
            return null;
        }
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.ALL);
        this._keys.set(action, handler);
        return action;
    }

    _ungrabKey(action) {
        if (action === null || action === undefined)
            return;
        global.display.ungrab_accelerator(action);
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
        this._keys.delete(action);
    }

    _toggle() {
        if (this._session)
            this._finish();
        else
            this._start();
    }

    // --- after Finish: Saving… -> Transcribing… -> Ready / Failed ----------------

    // Shows the status pill, unless a new capture's pill is up. `ms` > 0 hides it after.
    _showStatus(state, text, ms = 0) {
        if (this._session)
            return;
        if (!this._status)
            this._status = {pill: new Pill(), timeout: 0};
        const st = this._status;
        st.pill.showStatus(state, text);
        if (st.timeout)
            GLib.source_remove(st.timeout);
        st.timeout = ms ? GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            st.timeout = 0;
            this._hideStatus();
            return GLib.SOURCE_REMOVE;
        }) : 0;
    }

    _hideStatus() {
        const st = this._status;
        if (!st)
            return;
        this._status = null;
        if (st.timeout)
            GLib.source_remove(st.timeout);
        st.pill.destroy();
    }

    // Status updates only apply to the latest finished capture, so an older capture
    // finishing late can't overwrite a newer one's status.
    _ownStatus(s, state, text, ms = 0) {
        if (this._owner !== s)
            return;
        if (ms)
            this._owner = null;     // terminal: nothing else may change it
        this._showStatus(state, text, ms);
    }

    // `warning` is the service's sentence if the notes were made another way than set
    // up (the local model stood in for a failed API); Retry tries the usual way again.
    _onBundleReady(dir, warning = '') {
        this._arm(dir);
        const s = this._owner;
        if (s?.dir === dir) {
            this._ownStatus(s, 'ready', warning ? 'Ready (local model) · Ctrl+V to paste'
                : 'Ready · Ctrl+V to paste', STATUS_MS);
        }
        if (warning)
            notifyProblem('Transcribed with the local model', warning, [['Retry', () => this._retry(dir)]]);
    }

    // `reason` is the service's sentence for the user; the recordings are kept, so the
    // notification offers to build them again.
    _onBundleFailed(dir, reason = 'Something unexpected went wrong.') {
        const s = this._owner;
        if (s?.dir === dir)
            this._ownStatus(s, 'failed', "Couldn't build the notes", STATUS_MS);
        notifyProblem("Couldn't build the notes", reason, [['Retry', () => this._retry(dir)]]);
    }

    _onServiceGone() {
        const s = this._owner;
        if (s?.building) {
            this._onBundleFailed(s.dir,
                "Sketchnote's background service stopped while building the notes. Retry to build them again.");
        }
    }

    // Builds a failed capture again; the pill follows it as it did after Finish.
    async _retry(dir) {
        const s = {dir, building: false};
        this._owner = s;
        this._showStatus('busy', 'Retrying…');
        try {
            await service('Retry', new GLib.Variant('(s)', [dir]));
            s.building = true;
        } catch (e) {
            notifyProblem("Couldn't retry", describe(e), [['Retry', () => this._retry(dir)]]);
            this._ownStatus(s, 'failed', "Couldn't retry", STATUS_MS);
        }
    }

    // --- clipboard: one Ctrl+V pastes the notes and the contact sheet ---------

    _arm(dir) {
        this._disarm();
        const text = readFile(`${dir}/summary.md`);
        if (!text)
            return;
        this._armed = {text, image: readFile(`${dir}/contact-sheet.png`), source: null};
        this._setClipboard(TEXT_MIME, text);
        this._armed.key = this._grabKey(PASTE_KEY, () => this._pasteAll());
    }

    _disarm() {
        if (this._armed)
            this._ungrabKey(this._armed.key);
        this._armed = null;
    }

    _setClipboard(mime, bytes) {
        this._armed.source = Meta.SelectionSourceMemory.new(mime, new GLib.Bytes(bytes));
        this._selection.set_owner(Meta.SelectionType.SELECTION_CLIPBOARD, this._armed.source);
    }

    // Types Ctrl+V for the app twice: once with the notes on the clipboard, once with
    // the contact sheet. Then the notes go back, ready for another Ctrl+V.
    async _pasteAll() {
        const a = this._armed;
        if (!a?.key)
            return;                 // a paste is already running
        this._ungrabKey(a.key);     // so the Ctrl+V typed below reaches the app
        a.key = null;
        this._hideStatus();
        await this._waitForKeysUp();
        if (this._armed === a)
            await this._typeCtrlV();
        if (a.image && this._armed === a) {
            this._setClipboard('image/png', a.image);
            await this._typeCtrlV();
        }
        if (this._armed === a) {
            this._setClipboard(TEXT_MIME, a.text);
            a.key = this._grabKey(PASTE_KEY, () => this._pasteAll());
        }
    }

    _pasteLatest() {
        const [dir] = finishedBundles();
        if (dir) {
            this._arm(dir);
            this._pasteAll();
        } else {
            Main.notify('Sketchnote', 'No finished capture yet');
        }
    }

    // Puts a capture from the top-bar menu on the clipboard, as if it had just finished.
    _pickCapture(dir) {
        this._arm(dir);
        this._owner = null;     // an older capture still building leaves this pill alone
        this._showStatus('ready', 'Ready · Ctrl+V to paste', STATUS_MS);
    }

    // The hotkey that triggered a paste is still down. Mutter drops a V press from our
    // virtual keyboard while the real V is held, and the app must not see Alt or Shift,
    // so wait for V to come up (a short stage grab catches its release) and for Alt/Shift.
    async _waitForKeysUp() {
        const catcher = new Clutter.Actor({reactive: true});
        Main.uiGroup.add_child(catcher);
        const grab = global.stage.grab(catcher);
        await new Promise(resolve => {
            catcher.connect('event', (_a, event) => {
                if (event.type() === Clutter.EventType.KEY_RELEASE &&
                    [Clutter.KEY_v, Clutter.KEY_V].includes(event.get_key_symbol()))
                    resolve();
                return Clutter.EVENT_STOP;
            });
            sleep(1000).then(resolve);      // V was already up before the grab
        });
        grab.dismiss();
        catcher.destroy();
        const held = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.MOD1_MASK;
        for (let ms = 0; ms < 3000 && (global.get_pointer()[2] & held); ms += 10)
            await sleep(10);
    }

    async _typeCtrlV() {
        const {PRESSED, RELEASED} = Clutter.KeyState;
        for (const [key, state] of [[Clutter.KEY_Control_L, PRESSED], [Clutter.KEY_v, PRESSED],
            [Clutter.KEY_v, RELEASED], [Clutter.KEY_Control_L, RELEASED]])
            this._keyboard.notify_keyval(now(), key, state);
        await sleep(PASTE_SETTLE_MS);
    }

    // --- capture lifecycle --------------------------------------------------

    // Takes full-stage snapshots at each mark; the contact sheet crops to the marks.
    _start() {
        const focus = windowInfo(global.display.focus_window);
        this._hideStatus();
        this._showUi();
        const s = {
            t0: now(), focus, events: [],
            area: [0, 0, global.stage.width, global.stage.height],
            dir: null, cancelled: false, shotSeq: 0, shots: [], timers: new Set(),
        };
        this._session = s;
        this._lastInk = [];
        s.ready = this._record(s);
    }

    // The service handles one mic recording at a time, so a new session waits until
    // the previous one has finished tearing down.
    async _record(s) {
        try {
            await this._stopping;
            if (s.cancelled)
                return;
            const [dir] = await service('Start', null, '(s)');
            s.dir = dir;
            if (s === this._session)
                this._showRecording();
        } catch (e) {
            console.error(`sketchnote: start failed: ${e.message}`);
            notifyProblem("Couldn't start recording", describe(e));
            if (s === this._session)
                this._cancel();
        }
    }

    // Captures one full-stage PNG into `s.dir/shots/` and returns its relative path, or null
    // if that failed (say, the disk is full). Never throws, so Finish always gets to stop the mic.
    async _takeShot(s) {
        await s.ready;
        if (!s.dir || s.cancelled)
            return null;
        const seq = String(++s.shotSeq).padStart(3, '0');
        const rel = `shots/shot-${seq}.png`;
        let stream = null;
        try {
            GLib.mkdir_with_parents(GLib.build_filenamev([s.dir, 'shots']), 0o755);
            stream = Gio.File.new_for_path(GLib.build_filenamev([s.dir, rel]))
                .replace(null, false, Gio.FileCreateFlags.NONE, null);
            const shoot = () => new Shell.Screenshot().screenshot(true, stream);
            // Earlier marks are only a guide for the user; each picture gets just its own
            // mark, drawn by the service. The Shell grabs the pixels during the call and
            // only writes the file later, so hiding the ink for the call is enough.
            const ink = this._ui?.ink;
            await (ink ? ink.hiddenDuring(shoot) : shoot());
            return rel;
        } catch (e) {
            console.error(`sketchnote: snapshot failed: ${e.message}`);
            return null;
        } finally {
            try {
                stream?.close(null);
            } catch {
                // ignore close errors on an already-failed stream
            }
        }
    }

    // Schedules a snapshot (immediately or after `delayMs` so a click's UI change lands).
    // Tracked in `s.shots` so Finish waits for it and Cancel drops pending timers.
    _snap(s, delayMs, onFrame) {
        const p = (async () => {
            if (delayMs > 0) {
                const ok = await new Promise(resolve => {
                    const entry = {id: 0, cancel: () => resolve(false)};
                    entry.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
                        s.timers.delete(entry);
                        resolve(!s.cancelled);
                        return GLib.SOURCE_REMOVE;
                    });
                    s.timers.add(entry);
                });
                if (!ok)
                    return;
            }
            const rel = await this._takeShot(s);
            if (rel && !s.cancelled)
                onFrame(rel);
        })();
        s.shots.push(p);
        return p;
    }

    _finish() {
        const s = this._session;
        const end = now();
        // Where the pill sat, so the service can crop it out of keyframes.
        const p = this._ui?.pill.actor;
        s.pill = p ? [p.x, p.y, p.width, p.height] : null;
        this._session = null;
        this._hideUi();
        this._owner = s;
        this._showStatus('busy', 'Saving…');
        this._stopping = this._save(s, end).catch(logError);
        return this._stopping;
    }

    async _save(s, end) {
        await s.ready;
        if (!s.dir) {     // recording never started (already reported)
            if (this._owner === s) {
                this._owner = null;
                this._hideStatus();
            }
            return;
        }
        await Promise.allSettled(s.shots);
        let finalFrame = null;
        if (s.events.length === 0 || s.events.some(e => !e.frame))
            finalFrame = await this._takeShot(s);
        const capture = {
            t0: s.t0, end, area: s.area, pill: s.pill, window: s.focus,
            final_frame: finalFrame, events: s.events,
        };
        try {
            await service('Finish', new GLib.Variant('(s)', [JSON.stringify(capture)]), '(s)');
            s.building = true;
            this._ownStatus(s, 'busy', 'Transcribing…');    // no-op if it's already Ready
        } catch (e) {
            notifyProblem("Couldn't save the capture", describe(e));
            this._ownStatus(s, 'failed', "Couldn't save the capture", STATUS_MS);
        }
    }

    _cancel() {
        const s = this._session;
        this._session = null;
        this._hideUi();
        if (!s)
            return this._stopping;
        s.cancelled = true;
        for (const t of s.timers) {
            GLib.source_remove(t.id);
            t.cancel();
        }
        s.timers.clear();
        this._stopping = s.ready
            .then(() => Promise.allSettled(s.shots))
            .then(() => s.dir && service('Cancel'))
            .catch(logError);
        return this._stopping;
    }

    // --- UI -------------------------------------------------------------------

    _showUi() {
        const ui = {glows: []};
        ui.ink = new Ink();
        Main.uiGroup.add_child(ui.ink.actor);
        // Sits below panelBox and the pill so top-bar and pill clicks work natively in
        // Draw mode, while clicks over apps hit the catcher with a crosshair cursor.
        ui.catcher = new St.Widget({
            reactive: false, x: 0, y: 0,
            width: global.stage.width, height: global.stage.height,
            cursor_type: Clutter.CursorType.CROSSHAIR,
        });
        ui.catcher.connect('event', (_a, event) => this._onDrawEvent(event));
        Main.uiGroup.insert_child_below(ui.catcher, Main.layoutManager.panelBox);

        ui.pill = new Pill({
            onDraw: () => this._setDrawMode(!this._drawMode),
            onUndo: () => this._undo(),
            onCancel: () => this._cancel(),
            onFinish: () => this._finish(),
        });
        ui.pill.undo.reactive = false;
        ui.pill.setState('starting', 'Starting…');
        ui.clock = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            if (this._session?.dir)
                ui.pill.setTime((now() - this._session.t0) / 1e6);
            return GLib.SOURCE_CONTINUE;
        });
        ui.poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
        // Shortcuts only match their exact modifiers, so the Shift variants cover Esc and
        // Ctrl+Z pressed while Shift is still held after drawing.
        ui.keys = [this._grabKey('Escape', () => this._cancel()),
            this._grabKey('<Shift>Escape', () => this._cancel()),
            this._grabKey('<Control>z', () => this._undo()),
            this._grabKey('<Control><Shift>z', () => this._undo())];
        if (this._settings.draw)
            ui.keys.push(this._grabKey(this._settings.draw, () => this._setDrawMode(!this._drawMode)));
        ui.focusId = global.display.connect('notify::focus-window', () => {
            this._ui?.ink.clearFinished();
        });
        this._indicator.setRecording(true);
        this._ui = ui;
        this._setDrawMode(Boolean(this._settings.start_in_draw_mode));
    }

    _setDrawMode(on) {
        this._drawMode = on;
        this._scroll = null;
        if (!this._ui)
            return;
        this._ui.pill.setDrawMode(on);
        // Interact mode can't see scrolling, so marks made there fade out completely.
        this._ui.ink.clearFinished();
        this._ui.ink.keepTrail = on;
        // In Draw mode the catcher stays reactive without a modal stage grab, so the pill,
        // top bar, and Alt+Tab all keep working while clicks/drags over apps draw directly.
        if (!this._grab)
            this._setCatching(on);
    }

    // Puts the catcher between the pointer and the apps, or takes it away. The Shell only
    // looks again at what is under a resting pointer after a relayout, so ask for one.
    _setCatching(on) {
        this._ui.catcher.reactive = on;
        this._ui.catcher.queue_relayout();
    }

    // The microphone is recording: red dot, timer, and the red glow around each monitor.
    _showRecording() {
        const ui = this._ui;
        ui.pill.setState('recording');
        ui.pill.setTime((now() - this._session.t0) / 1e6);
        ui.pill.setMicLevel(0);
        // Mic level bar, about 10 updates a second (skipped while a call is still out).
        let asking = false;
        ui.meter = GLib.timeout_add(GLib.PRIORITY_DEFAULT, METER_MS, () => {
            if (!asking) {
                asking = true;
                service('MicLevel', null, '(d)')
                    .then(([level]) => this._ui === ui && ui.pill.setMicLevel(level))
                    .catch(logError)
                    .finally(() => (asking = false));
            }
            return GLib.SOURCE_CONTINUE;
        });
        // Warn while the mic hears only silence (muted, wrong device), so the capture
        // isn't wasted. The service checks the last few seconds of the recording.
        ui.micCheck = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            service('MicSilent', null, '(b)')
                .then(([silent]) => this._ui === ui && ui.pill.setMicSilent(silent))
                .catch(logError);
            return GLib.SOURCE_CONTINUE;
        });
        ui.glows = Main.layoutManager.monitors.map(m => {
            const g = new St.Widget({style_class: 'sketchnote-glow', reactive: false,
                x: m.x, y: m.y, width: m.width, height: m.height});
            const e = GLOW_WIDTH;
            for (const [side, x, y, w, h] of [['top', 0, 0, m.width, e],
                ['bottom', 0, m.height - e, m.width, e], ['left', 0, 0, e, m.height],
                ['right', m.width - e, 0, e, m.height]]) {
                g.add_child(new St.Widget({style_class: `sketchnote-glow-${side}`,
                    x, y, width: w, height: h}));
            }
            Main.uiGroup.insert_child_below(g, ui.ink.actor);
            return g;
        });
    }

    _hideUi() {
        const ui = this._ui;
        if (!ui)
            return;
        this._ui = null;
        this._stroke = null;
        this._drawMode = false;
        this._scroll = null;
        this._releaseGrab();
        for (const id of [ui.clock, ui.poll, ui.meter, ui.micCheck])
            if (id)
                GLib.source_remove(id);
        if (ui.focusId)
            global.display.disconnect(ui.focusId);
        ui.keys.forEach(k => this._ungrabKey(k));
        ui.glows.forEach(g => g.destroy());
        ui.ink.destroy();
        ui.catcher.destroy();
        ui.pill.destroy();
        this._indicator.setRecording(false);
    }

    // --- input ---------------------------------------------------------------

    // Manages temporary stage grabs (holding Shift in Interact mode, or completing an
    // active stroke) and logs plain clicks in Interact mode.
    _poll() {
        const [x, y, mods] = global.get_pointer();
        if (this._scroll)
            this._pollScroll(x, y);
        const down = (mods & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        const shift = (mods & Clutter.ModifierType.SHIFT_MASK) !== 0;
        // Stage grab only while holding Shift in Interact mode or mid-stroke (so a drag
        // that crosses onto the pill still receives BUTTON_RELEASE cleanly).
        const wantGrab = this._stroke !== null || (!this._drawMode && shift);
        if (wantGrab && !this._grab) {
            this._ui.catcher.reactive = true;
            this._grab = global.stage.grab(this._ui.catcher);
        } else if (!wantGrab && this._grab) {
            this._releaseGrab();
        }
        if (down && !this._wasDown && !this._drawMode && !shift && !this._stroke &&
            !inside(this._ui.pill.actor, x, y) && !inside(Main.panel, x, y)) {
            this._ui.ink.clearFinished();
            const e = this._addEvent({type: 'click', x, y, frame: null});
            this._snap(this._session, CLICK_SNAP_MS, rel => {
                e.frame = rel;
            });
        }
        this._wasDown = down;
    }

    // Draw mode's catcher covers the apps, so it gets their scrolls too. On a scroll it
    // steps aside, and the app underneath gets the rest directly. Scrolls that arrive
    // before the app is under the pointer are held and replayed once it is.
    _passScroll(event) {
        if (!this._scroll) {
            const [x, y] = global.get_pointer();
            this._scroll = {x, y, until: now() + SCROLL_PASS_MS * 1000, held: []};
            this._ui.ink.clearFinished();
        }
        // Every scroll comes twice, as a wheel notch and as a smooth scroll; one is made up.
        if (event.is_pointer_emulated())
            return;
        const time = event.get_time_us();
        const source = event.get_scroll_source();
        const direction = event.get_scroll_direction();
        if (direction !== Clutter.ScrollDirection.SMOOTH) {
            this._scroll.held.push(p => p.notify_discrete_scroll(time, direction, source));
        } else {
            const [dx, dy] = event.get_scroll_delta();
            const finish = event.get_scroll_finish_flags();
            this._scroll.held.push(p => p.notify_scroll_continuous(time,
                dx * SCROLL_STEP, dy * SCROLL_STEP, source, finish));
        }
    }

    // The catcher comes back as soon as the pointer moves (to draw), or after a moment.
    // It can't see scrolls meanwhile; if one is still going, the next event reopens it.
    _pollScroll(x, y) {
        const s = this._scroll;
        if (s.held.length) {
            // Not in _passScroll: the real event of a pair can come second, and would be lost.
            if (this._ui.catcher.reactive)
                this._setCatching(false);
            // In between, the pointer is over nothing at all.
            const under = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            if (under?.has_pointer || now() > s.until)
                s.held.splice(0).forEach(replay => replay(this._pointer));
        } else if (now() > s.until || Math.hypot(x - s.x, y - s.y) >= 1) {
            this._scroll = null;
            this._setCatching(this._drawMode);
        }
    }

    _onDrawEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE)
            return Clutter.EVENT_STOP;      // keys typed with Shift held: keep them from apps
        if (type === Clutter.EventType.SCROLL && this._drawMode && !this._stroke) {
            this._passScroll(event);
            return Clutter.EVENT_STOP;
        }
        const [x, y] = event.get_coords();
        if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) {
            // Snapshot right as drawing starts, before any live ink is painted on screen.
            const item = {points: [[x, y]], doneAt: null, t: this._elapsed(), frame: null, event: null};
            this._stroke = item;
            this._snap(this._session, 0, rel => {
                item.frame = rel;
                if (item.event)
                    item.event.frame = rel;
            });
            this._ui.ink.items.push(item);
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.MOTION && this._stroke) {
            const [lx, ly] = this._stroke.points.at(-1);
            if (Math.hypot(x - lx, y - ly) >= 1)
                this._stroke.points.push([x, y]);
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_RELEASE && this._stroke) {
            this._endStroke();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _endStroke() {
        const item = this._stroke;
        this._stroke = null;
        const [x0, y0] = item.points[0];
        const moved = Math.max(...item.points.map(([x, y]) => Math.hypot(x - x0, y - y0)));
        item.doneAt = now() / 1e6;
        if (moved < PIN_MAX_MOVE) {
            // Shift+click: turn it into a pin.
            item.points = null;
            Object.assign(item, {x: x0, y: y0});
            item.event = this._addEvent({type: 'pin', x: x0, y: y0, t: item.t, frame: item.frame});
        } else {
            item.event = this._addEvent({type: 'stroke', t: item.t, t_end: this._elapsed(),
                points: item.points.map(([x, y]) => [Math.round(x), Math.round(y)]),
                frame: item.frame}, x0, y0);
        }
        this._lastInk.push(item);
        this._ui.pill.undo.reactive = true;
    }

    _releaseGrab() {
        this._grab?.dismiss();
        this._grab = null;
        if (this._ui)
            this._setCatching(this._drawMode);
    }

    _addEvent(event, wx = event.x, wy = event.y) {
        const e = {t: this._elapsed(), ...event, window: windowAt(wx, wy)};
        this._session.events.push(e);
        return e;
    }

    // Undo removes the most recent stroke or pin (clicks are not undoable).
    _undo() {
        const item = this._lastInk.pop();
        if (!item || !this._session)
            return;
        this._session.events = this._session.events.filter(e => e !== item.event);
        this._ui.ink.remove(item);
        this._ui.pill.undo.reactive = this._lastInk.length > 0;
    }

    _elapsed() {
        return Math.round((now() - this._session.t0) / 1000) / 1000;
    }
}

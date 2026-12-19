#!/usr/bin/env python3
"""Film the real app for the website, in a throwaway headless GNOME Shell.

    docs/demo-video/film.py OUT_DIR

Plays voice.wav into a virtual microphone and drives the mouse and keyboard (tests/e2e.py's
Input), so the recording, the marks, the notes and the paste all come from the app itself.
Uses its own home, so no real captures, windows or settings can appear. Writes raw.mkv (screen
plus the virtual microphone), events.json (when each thing happened), stills and the bundle.
Needs build-from-source.sh's release binary and the base.en-q8_0 model.
"""
import json, os, pathlib, shutil, subprocess, sys, time

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = pathlib.Path(sys.argv[1]).resolve()
W, H = 1600, 900

if os.environ.get('SKETCHNOTE_E2E') != 'inner':
    home = OUT / 'home'
    shutil.rmtree(home, ignore_errors=True)
    share = home / '.local/share'
    for d in (share / 'gnome-shell/extensions', share / 'dbus-1/services', share / 'sketchnote', home / '.config/sketchnote'):
        d.mkdir(parents=True)
    (share / 'gnome-shell/extensions/sketchnote@local').symlink_to(ROOT / 'extension/sketchnote@local')
    # GNOME shows an orange "sharing" badge while something drives or films the screen. That's
    # this script, not Sketchnote, so a throwaway extension keeps it out of the picture.
    crew = share / 'gnome-shell/extensions/film-crew@local'
    crew.mkdir()
    (crew / 'metadata.json').write_text('{"uuid":"film-crew@local","name":"Film","description":"Filming only","shell-version":["50"]}')
    (crew / 'extension.js').write_text('''import * as Main from 'resource:///org/gnome/shell/ui/main.js';
export default class {
    enable() {
        for (const name of ['screenSharing', 'screenRecording']) {
            const badge = Main.panel.statusArea[name];
            badge?.connect('notify::visible', () => { if (badge.visible) badge.hide(); });
            badge?.hide();
        }
    }
    disable() {}
}
''')
    (share / 'sketchnote/models').symlink_to(pathlib.Path.home() / '.local/share/sketchnote/models')
    (share / 'dbus-1/services/org.sketchnote.Service.service').write_text(
        f'[D-BUS Service]\nName=org.sketchnote.Service\nExec={ROOT}/target/release/sketchnote service\n')
    (home / '.config/sketchnote/config.toml').write_text('transcriber = "local"\n[local]\nmodel = "base.en-q8_0"\n')
    env = dict(os.environ, SKETCHNOTE_E2E='inner', SKETCHNOTE_MIC_TARGET='sketchnote-e2e-mic', HOME=str(home),
               XDG_CONFIG_HOME=str(home / '.config'), XDG_DATA_HOME=str(share), XDG_CACHE_HOME=str(home / '.cache'),
               XDG_STATE_HOME=str(home / '.local/state'))
    for k in ('DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY'):
        env.pop(k, None)
    sys.exit(subprocess.call(['dbus-run-session', '--', sys.executable, *sys.argv], env=env))

sys.path.insert(0, str(ROOT / 'tests'))
import e2e  # noqa: E402
from gi.repository import Gio, GLib  # noqa: E402

e2e.KEY.update({'super': 0xffeb, 'left': 0xff51, 'right': 0xff53})
e2e.DISPLAY = 'sketchnote-film'
call, bus = e2e.call, e2e.bus
procs, events, t0 = [], {}, 0


def spawn(*cmd, **kw):
    procs.append(subprocess.Popen([str(c) for c in cmd], **kw))
    return procs[-1]


def mark(name):
    events[name] = round(time.time() - t0, 3)


def screen_stream():
    """A second view of the monitor with the pointer drawn in, for filming."""
    (sc,) = call('org.gnome.Mutter.ScreenCast', '/org/gnome/Mutter/ScreenCast', 'org.gnome.Mutter.ScreenCast',
                 'CreateSession', GLib.Variant('(a{sv})', ({},)), '(o)')
    connector = call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
                     'org.gnome.Mutter.DisplayConfig', 'GetCurrentState')[1][0][0][0]
    (stream,) = call('org.gnome.Mutter.ScreenCast', sc, 'org.gnome.Mutter.ScreenCast.Session', 'RecordMonitor',
                     GLib.Variant('(sa{sv})', (connector, {'cursor-mode': GLib.Variant('u', 1)})), '(o)')
    node = []
    bus.signal_subscribe(None, 'org.gnome.Mutter.ScreenCast.Stream', 'PipeWireStreamAdded', stream, None,
                         Gio.DBusSignalFlags.NONE, lambda *a: node.append(a[5].unpack()[0]))
    call('org.gnome.Mutter.ScreenCast', sc, 'org.gnome.Mutter.ScreenCast.Session', 'Start')
    while not node:
        GLib.MainContext.default().iteration(True)
    return node[0]


def turn(a, b, c):
    """Whether the path a-b-c turns by more than a right angle at b."""
    return (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0


class Hand:
    """Moves the pointer like a person: eased, slightly curved, never jumping."""

    def __init__(self, inp, x, y):
        self.inp, self.x, self.y = inp, x, y
        inp.move(x, y)

    def path(self, points, seconds):
        start, frame = time.time(), 0
        while True:
            u = min(1, (time.time() - start) / seconds)
            e = u * u * (3 - 2 * u) * (len(points) - 1)
            i = min(int(e), len(points) - 2)
            (ax, ay), (bx, by) = points[i], points[i + 1]
            self.x, self.y = ax + (bx - ax) * (e - i), ay + (by - ay) * (e - i)
            self.inp._rd('NotifyPointerMotionAbsolute', GLib.Variant('(sdd)', (self.inp.stream, self.x, self.y)))
            if u == 1:
                return
            frame += 1                             # on a fixed 60 Hz beat, so the film moves evenly
            time.sleep(max(0, start + frame / 60 - time.time()))

    def to(self, x, y, seconds):
        ax, ay, bend = self.x, self.y, 0.07
        mx, my = (ax + x) / 2 - (y - ay) * bend, (ay + y) / 2 + (x - ax) * bend
        self.path([((1-t)**2*ax + 2*(1-t)*t*mx + t*t*x, (1-t)**2*ay + 2*(1-t)*t*my + t*t*y)
                   for t in (i / 24 for i in range(25))], seconds)

    def draw(self, points, seconds):
        # A curve through the points (Catmull-Rom) that stays sharp where the hand turns back,
        # in even steps so the pen keeps a steady speed.
        sharp = [i in (0, len(points) - 1) or turn(*points[i - 1:i + 2]) for i in range(len(points))]
        steps = []
        for i, ((ax, ay), (bx, by)) in enumerate(zip(points, points[1:])):
            (px, py), (qx, qy) = points[i if sharp[i] else i - 1], points[i + 1 if sharp[i + 1] else i + 2]
            n = max(1, round(((bx - ax) ** 2 + (by - ay) ** 2) ** .5 / 4))
            for t in (k / n for k in range(n)):
                steps.append(tuple(.5 * (2 * a + (b - p) * t + (2 * p - 5 * a + 4 * b - q) * t * t + (3 * a - p - 3 * b + q) * t ** 3)
                                   for p, a, b, q in ((px, ax, bx, qx), (py, ay, by, qy))))
        self.inp.button(True)
        self.path([*steps, points[-1]], seconds)
        self.inp.button(False)


def pencil(path):
    """Centre of Sketchnote's top-bar icon: the first bright thing right of the clock."""
    from PIL import Image
    img = Image.open(path).convert('RGB')
    return next(x for x in range(1000, W) if any(sum(img.getpixel((x, y))) > 500 for y in range(6, 28))) + 7, 16


def main():
    global t0
    chrome = os.environ.get('CHROME_PATH', 'google-chrome')
    for key, value in {('org.gnome.shell', 'enabled-extensions'): "['sketchnote@local', 'film-crew@local']",
                       ('org.gnome.shell', 'welcome-dialog-last-shown-version'): "'999'",
                       ('org.gnome.desktop.background', 'picture-uri'): "''",
                       ('org.gnome.desktop.background', 'picture-options'): "'none'",
                       ('org.gnome.desktop.background', 'primary-color'): "'#5b7c8d'",
                       ('org.gnome.desktop.interface', 'cursor-size'): '32'}.items():
        subprocess.run(['gsettings', 'set', *key, value], check=True)
    log = open(OUT / 'shell.log', 'w')
    spawn('gnome-shell', '--headless', '--wayland', '--no-x11', '--virtual-monitor', f'{W}x{H}@60',
          '--wayland-display', e2e.DISPLAY, stdout=log, stderr=log)
    e2e.wait_for(lambda: call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Extensions', 'GetExtensionInfo',
                              GLib.Variant('(s)', ('sketchnote@local',)))[0].get('state') == 1, 'the extension')
    spawn('pw-loopback', '--capture-props=media.class=Audio/Sink node.name=sketchnote-e2e-sink audio.channels=1',
          '--playback-props=media.class=Audio/Source node.name=sketchnote-e2e-mic audio.channels=1')
    inp = e2e.Input()
    inp.combo('esc')
    env = dict(os.environ, WAYLAND_DISPLAY=e2e.DISPLAY)
    for page, side in (('shop', 'left'), ('agent', 'right')):
        spawn(chrome, f'--app=file://{HERE}/{page}.html', f'--user-data-dir={OUT}/home/chrome-{page}', '--ozone-platform=wayland',
              '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--password-store=basic', env=env, stdout=log, stderr=log)
        time.sleep(4)
        inp.combo('super', side)
        time.sleep(1)
    inp.screenshot(OUT / 'ready.png')
    if os.environ.get('LAYOUT_ONLY'):
        return
    hand = Hand(inp, 560, 400)
    film = spawn('gst-launch-1.0', '-e', '-q', 'matroskamux', 'name=m', '!', 'filesink', f'location={OUT}/raw.mkv',
                 'pipewiresrc', f'path={screen_stream()}', 'do-timestamp=true', 'keepalive-time=16', '!', 'queue', '!',
                 'videorate', '!', 'video/x-raw,framerate=60/1', '!', 'videoconvert', '!', 'video/x-raw,format=Y444,colorimetry=bt709', '!', 'x264enc', 'speed-preset=ultrafast',
                 'pass=quant', 'quantizer=10', '!', 'h264parse', '!', 'queue', '!', 'm.',
                 'pipewiresrc', 'target-object=sketchnote-e2e-mic', 'do-timestamp=true',
                 # GNOME's mic light ignores this name, so it shows only while Sketchnote itself listens.
                 'stream-properties=props,application.id=org.PulseAudio.pavucontrol', '!', 'queue', '!', 'audioconvert', '!',
                 'audioresample', '!', 'audio/x-raw,rate=48000,channels=1', '!', 'm.', stdout=log, stderr=log)
    time.sleep(1.5)
    t0 = time.time()
    shots = json.loads((HERE / 'marks.json').read_text())

    e2e.at(t0, 1.0); mark('start'); inp.combo('alt', 'shift', 's')
    e2e.at(t0, 2.2); mark('voice'); spawn('pw-play', '--target', 'sketchnote-e2e-sink', HERE / 'voice.wav')
    for m in shots:
        e2e.at(t0, m['at'] - m['reach']); hand.to(*m['points'][0], m['reach'])
        mark(m['name']); hand.draw(m['points'], m['seconds'])
        if m['name'] == 'labels':
            inp.screenshot(OUT / 'recording.png')
    e2e.at(t0, 13.3); mark('finish'); inp.combo('alt', 'shift', 's')
    captures = pathlib.Path(os.environ['XDG_DATA_HOME'], 'sketchnote/captures')
    hand.to(1180, 832, 1.2)
    e2e.wait_for(lambda: list(captures.glob('*/summary.md')), 'the notes')
    mark('ready'); time.sleep(1.0)
    inp.screenshot(OUT / 'done.png')
    inp.click(1180, 832); time.sleep(0.5)
    mark('paste'); inp.combo('ctrl', 'v'); time.sleep(2.0)
    inp.screenshot(OUT / 'pasted.png')
    mark('send'); inp.combo('enter'); time.sleep(3.2)
    mark('end')
    film.send_signal(2); film.wait(15)
    shutil.copytree(next(captures.iterdir()), OUT / 'bundle', dirs_exist_ok=True)
    (OUT / 'events.json').write_text(json.dumps(events, indent=1))
    # Two more captures, one sentence each, so the recent captures menu has something to choose from.
    for k, (m, begin, length) in enumerate(((shots[1], 4.2, 2.6), (shots[2], 7.5, 2.8)), start=2):
        clip = OUT / f'sentence-{k}.wav'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(begin), '-t', str(length), '-i', HERE / 'voice.wav', clip], check=True)
        inp.combo('alt', 'shift', 's'); time.sleep(1)
        spawn('pw-play', '--target', 'sketchnote-e2e-sink', clip)
        hand.to(*m['points'][0], 0.5); hand.draw(m['points'], m['seconds']); time.sleep(max(0.5, length - m['seconds'] - 0.3))
        inp.combo('alt', 'shift', 's')
        e2e.wait_for(lambda: len(list(captures.glob('*/summary.md'))) == k, 'another capture')
    time.sleep(7)                                 # until the "Ready" message has gone
    inp.screenshot(OUT / 'panel.png')
    inp.click(*pencil(OUT / 'panel.png'), e2e.BTN_RIGHT); time.sleep(0.8)
    inp.screenshot(OUT / 'menu.png')
    print(json.dumps(events)); print((OUT / 'bundle/summary.md').read_text())


try:
    main()
finally:
    for p in reversed(procs):
        p.terminate()
    for p in procs:
        try: p.wait(4)
        except subprocess.TimeoutExpired: p.kill()

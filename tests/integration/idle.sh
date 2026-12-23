#!/bin/sh
# Runs the real idle helper against mock GNOME services on a private bus. Never touches the user's session.
set -u

here=$(cd "$(dirname "$0")" && pwd)

if [ "${1:-}" != --inner ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM
  # No service directories: nothing on this bus can activate a real desktop service.
  cat >"$tmp/bus.conf" <<'EOF'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF
  MU_TEST_TMP=$tmp MU_TEST_OUTER_BUS=${DBUS_SESSION_BUS_ADDRESS:-none} \
    dbus-run-session --config-file="$tmp/bus.conf" -- sh "$here/idle.sh" --inner
  exit $?
fi

tmp=$MU_TEST_TMP
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] || [ "$DBUS_SESSION_BUS_ADDRESS" = "$MU_TEST_OUTER_BUS" ]; then
  echo 'refusing to run on the real session bus' >&2
  exit 1
fi

# The helper's UPower lookup uses the system bus, which GLib finds through this address.
export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
export XDG_CONFIG_HOME="$tmp/config" GSETTINGS_BACKEND=keyfile
export MU_TEST_LOG="$tmp/events" MU_TEST_MODE="$tmp/mode"
export MU_IDLE_COMMAND="sh '$tmp/app.sh'"
config=$XDG_CONFIG_HOME/molecular-universe/idle.json
mkdir -p "$XDG_CONFIG_HOME/molecular-universe" "$XDG_CONFIG_HOME/glib-2.0/settings"
: >"$MU_TEST_LOG"

cat >"$tmp/app.sh" <<'EOF'
say() { echo "$(date +%s%3N) $*" >>"$MU_TEST_LOG"; }
say "app-start $*"
case $(cat "$MU_TEST_MODE") in
  exits) say app-exit; exit 0 ;;
  stubborn) trap 'say app-term-ignored' TERM ;;
  *) trap 'say app-term; exit 0' TERM ;;
esac
# A child that outlives the launcher unless the helper ends the whole process group.
sh -c 'trap "" TERM; while :; do sleep 0.1; done' &
child=$!
echo "$child" >"$MU_TEST_MODE.child"
while :; do wait "$child"; done
EOF

cat >"$tmp/mock.js" <<'EOF'
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MUTTER = 'org.gnome.Mutter.IdleMonitor';
const SAVER = 'org.gnome.ScreenSaver';
const UPOWER = 'org.freedesktop.UPower';
const bus = Gio.DBus.session;
const v = (type, value) => new GLib.Variant(type, value);
const log = (text) => {
  const line = `${Math.floor(GLib.get_real_time() / 1000)} ${text}\n`;
  const out = Gio.File.new_for_path(GLib.getenv('MU_TEST_LOG')).append_to(Gio.FileCreateFlags.NONE, null);
  out.write_all(new TextEncoder().encode(line), null);
  out.close(null);
};

let nextId = 1;
let idleWatches = new Map();
let activeWatches = new Set();
let idletime = 0;
let locked = false;
let lockWorks = true;
let onBattery = false;
const owned = new Map();

const own = (name) => owned.set(name, Gio.bus_own_name_on_connection(bus, name, 0, null, null));
const emit = (path, iface, signal, args) => bus.emit_signal(null, path, iface, signal, args);
const fire = (id) => emit('/org/gnome/Mutter/IdleMonitor/Core', MUTTER, 'WatchFired', v('(u)', [id]));
const setLocked = (value) => {
  locked = value;
  log(`active-changed ${value}`);
  emit('/org/gnome/ScreenSaver', SAVER, 'ActiveChanged', v('(b)', [value]));
};

// Held here because an exported object that is garbage collected disappears from the bus.
const served = [];
const serve = (path, xml, impl) => {
  const object = Gio.DBusExportedObject.wrapJSObject(xml, impl);
  object.export(bus, path);
  served.push(object);
};

serve(
  '/org/gnome/Mutter/IdleMonitor/Core',
  `<node><interface name="${MUTTER}">
    <method name="GetIdletime"><arg type="t" direction="out"/></method>
    <method name="AddIdleWatch"><arg type="t" direction="in"/><arg type="u" direction="out"/></method>
    <method name="AddUserActiveWatch"><arg type="u" direction="out"/></method>
    <method name="RemoveWatch"><arg type="u" direction="in"/></method>
    <signal name="WatchFired"><arg type="u"/></signal>
  </interface></node>`,
  {
    GetIdletime: () => idletime,
    AddIdleWatch(ms) {
      idleWatches.set(nextId, ms);
      log(`idle-watch ${ms}`);
      return nextId++;
    },
    AddUserActiveWatch() {
      activeWatches.add(nextId);
      return nextId++;
    },
    RemoveWatch(id) {
      if (idleWatches.has(id)) log(`remove-watch ${idleWatches.get(id)}`);
      idleWatches.delete(id);
      activeWatches.delete(id);
    },
  },
);

serve(
  '/org/gnome/ScreenSaver',
  `<node><interface name="${SAVER}">
    <method name="Lock"/>
    <method name="GetActive"><arg type="b" direction="out"/></method>
    <signal name="ActiveChanged"><arg type="b"/></signal>
  </interface></node>`,
  {
    GetActive: () => locked,
    Lock() {
      log('lock');
      if (!lockWorks) return;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
        setLocked(true);
        return GLib.SOURCE_REMOVE;
      });
    },
  },
);

serve(
  '/org/freedesktop/UPower',
  `<node><interface name="${UPOWER}"><property name="OnBattery" type="b" access="read"/></interface></node>`,
  {
    get OnBattery() {
      return onBattery;
    },
  },
);

serve(
  '/mock',
  `<node><interface name="mu.Mock">
    <method name="Reset"/>
    <method name="Idle"><arg type="u" direction="in"/></method>
    <method name="LateIdle"/>
    <method name="Active"/>
    <method name="Battery"><arg type="b" direction="in"/></method>
    <method name="Locked"><arg type="b" direction="in"/></method>
    <method name="LockWorks"><arg type="b" direction="in"/></method>
    <method name="Own"><arg type="s" direction="in"/><arg type="b" direction="in"/></method>
  </interface></node>`,
  {
    Reset() {
      idleWatches.clear();
      activeWatches.clear();
      locked = false;
      lockWorks = true;
      onBattery = false;
      for (const name of [MUTTER, SAVER, UPOWER]) if (!owned.has(name)) own(name);
    },
    // Fires the idle watches; `reported` is what GetIdletime then answers, so long absences need no waiting.
    Idle(reported) {
      idletime = reported;
      for (const [id, ms] of idleWatches) if (ms <= reported) fire(id);
    },
    // The watch fired, but input arrived before the helper could react.
    LateIdle() {
      idletime = 0;
      for (const id of idleWatches.keys()) fire(id);
    },
    Active() {
      idletime = 0;
      const ids = [...activeWatches];
      activeWatches.clear();
      ids.forEach(fire);
    },
    Battery(value) {
      onBattery = value;
      emit(
        '/org/freedesktop/UPower',
        'org.freedesktop.DBus.Properties',
        'PropertiesChanged',
        v('(sa{sv}as)', [UPOWER, { OnBattery: v('b', value) }, []]),
      );
    },
    Locked: setLocked,
    LockWorks(value) {
      lockWorks = value;
    },
    Own(name, on) {
      if (on) return own(name);
      Gio.bus_unown_name(owned.get(name));
      owned.delete(name);
      if (name !== MUTTER) return;
      idleWatches.clear();
      activeWatches.clear();
    },
  },
);

own('mu.Mock');
new GLib.MainLoop(null, false).run();
EOF

helper=
mock=
failed=0
cleanup() {
  [ -n "$helper" ] && kill "$helper" 2>/dev/null
  [ -n "$mock" ] && kill "$mock" 2>/dev/null
  [ -f "$MU_TEST_MODE.child" ] && kill -KILL "$(cat "$MU_TEST_MODE.child")" 2>/dev/null
  :
}
trap cleanup EXIT

mock() {
  method=$1
  shift
  gdbus call --session -d mu.Mock -o /mock -m "mu.Mock.$method" "$@" >/dev/null
}

settings() {
  printf '[org/gnome/desktop/session]\nidle-delay=uint32 %s\n[org/gnome/desktop/screensaver]\nlock-enabled=%s\nlock-delay=uint32 0\n' \
    "$1" "$2" >"$XDG_CONFIG_HOME/glib-2.0/settings/keyfile"
}

fail() {
  echo "  FAIL: $*"
  sed 's/^/    /' "$MU_TEST_LOG" "$tmp/helper.log"
  failed=1
}

# Waits up to 5 s for a line whose text (after the timestamp) starts with $1.
expect() {
  n=0
  until grep -q "^[0-9]* $1" "$MU_TEST_LOG"; do
    n=$((n + 1))
    if [ $n -gt 100 ]; then
      fail "expected '$1'"
      return 1
    fi
    sleep 0.05
  done
}

never() {
  sleep "${2:-0.7}"
  if grep -q "^[0-9]* $1" "$MU_TEST_LOG"; then fail "unexpected '$1'"; fi
}

at() { awk -v text="$1" 'index($0, $1 " " text) == 1 { print $1; exit }' "$MU_TEST_LOG"; }

# between FROM TO MIN MAX: milliseconds from the first FROM line to the first TO line.
between() {
  a=$(at "$1")
  b=$(at "$2")
  if [ -z "$a" ] || [ -z "$b" ]; then
    fail "missing '$1' or '$2'"
  elif [ $((b - a)) -lt "$3" ] || [ $((b - a)) -gt "$4" ]; then
    fail "'$1' to '$2' took $((b - a)) ms, wanted $3 to $4"
  fi
}

app_gone() {
  pid=$(cat "$MU_TEST_MODE.child")
  n=0
  while kill -0 "$pid" 2>/dev/null; do
    n=$((n + 1))
    if [ $n -gt "${1:-20}" ]; then
      fail 'the app is still running'
      return
    fi
    sleep 0.05
  done
}

helper_alive() { kill -0 "$helper" 2>/dev/null || fail 'the helper died'; }

start_helper() {
  gjs -m "$here/../../desktop/idle/molecular-universe-idle.js" >"$tmp/helper.log" 2>&1 &
  helper=$!
}

stop_helper() {
  [ -n "$helper" ] || return 0
  kill "$helper" 2>/dev/null
  wait "$helper" 2>/dev/null
  helper=
}

# begin NAME [APP_MODE]: a fresh helper, armed at 1 s, with today's GNOME settings.
begin() {
  echo "- $1"
  stop_helper
  mock Reset
  settings 300 true
  echo '{ "startAfterSeconds": 1 }' >"$config"
  echo "${2:-normal}" >"$MU_TEST_MODE"
  rm -f "$MU_TEST_MODE.child"
  : >"$MU_TEST_LOG"
  start_helper
  expect 'idle-watch 1000'
}

running() {
  mock Idle "${1:-1000}"
  expect 'app-start --screensaver'
  n=0
  until [ -s "$MU_TEST_MODE.child" ] || [ $n -gt 50 ]; do
    n=$((n + 1))
    sleep 0.05
  done
}

gjs -m "$tmp/mock.js" &
mock=$!
gdbus wait --session --timeout 5 mu.Mock || exit 1

begin 'starts on idle, and a short absence ends it at once without Lock'
running
mock Active
expect app-term
app_gone
never lock 0.3
mock Idle 1000
sleep 0.5
[ "$(grep -c app-start "$MU_TEST_LOG")" = 2 ] || fail 'did not start in the next idle period'

begin 'does not start on battery'
mock Battery true
mock Idle 1000
never app-start

begin 'starts on battery when configured, and stays on when unplugged'
echo '{ "startAfterSeconds": 2, "runOnBattery": true }' >"$config"
expect 'idle-watch 2000'
running 2000
mock Battery true
never app-term

begin 'does not start when already locked'
mock Locked true
mock Idle 1000
never app-start

begin 'does not start when the user returned before the checks finished'
mock LateIdle
never app-start

begin 'a long absence locks before the app ends'
running 300000
mock Active
expect app-term
between lock 'active-changed true' 450 900
between 'active-changed true' app-term 0 400
app_gone

begin 'a lock that never reports active still ends after 1.5 s'
mock LockWorks false
running 300000
mock Active
expect app-term
between lock app-term 1400 1900

begin 'a long absence does not lock when locking is disabled'
settings 300 false
sleep 0.3
running 300000
mock Active
expect app-term
never lock 0.3

begin 'unplugging ends it'
running
mock Battery true
expect app-term
app_gone

begin 'returning after unplugging past the lock time still locks'
running 300000
mock Battery true
expect app-term
app_gone
mock Active
expect lock
expect 'active-changed true'

begin 'stops after the configured time, stays off, and still locks on return'
echo '{ "startAfterSeconds": 1, "stopAfterMinutes": 0.02 }' >"$config"
sleep 0.3
running 300000
expect app-term
between 'app-start' app-term 1000 1900
app_gone
mock Idle 400000
sleep 0.5
[ "$(grep -c app-start "$MU_TEST_LOG")" = 1 ] || fail 'restarted in the same idle period'
mock Active
expect lock
expect 'active-changed true'

begin 'runs without a limit when stopAfterMinutes is 0'
echo '{ "startAfterSeconds": 1, "stopAfterMinutes": 0 }' >"$config"
sleep 0.3
running
never app-term 1

begin 'locking by other means ends it, without a second lock on return'
running 300000
mock Locked true
expect app-term
app_gone
mock Active
never lock 0.4

begin 'an app that exits by itself waits for the next idle period' exits
mock Idle 1000
expect app-exit
sleep 0.3
mock Idle 2000
sleep 0.5
[ "$(grep -c app-start "$MU_TEST_LOG")" = 1 ] || fail 'restarted in the same idle period'
mock Active
mock Idle 1000
sleep 0.5
[ "$(grep -c app-start "$MU_TEST_LOG")" = 2 ] || fail 'did not start in the next idle period'

begin 'kills the whole app 3 s after an ignored TERM' stubborn
running
mock Active
expect app-term-ignored
sleep 2.2
kill -0 "$(cat "$MU_TEST_MODE.child")" 2>/dev/null || fail 'killed too early'
app_gone 30

begin 're-arms when idle-delay or the config file changes'
echo '{ "startAfterSeconds": 200 }' >"$config"
expect 'idle-watch 200000'
expect 'remove-watch 1000'
settings 60 true
expect 'idle-watch 50000'
echo 'not json' >"$config"
settings 300 true
expect 'idle-watch 120000'

begin 'survives Mutter restarting, and ends an app it can no longer watch'
running
mock Own org.gnome.Mutter.IdleMonitor false
expect app-term
app_gone
: >"$MU_TEST_LOG"
mock Own org.gnome.Mutter.IdleMonitor true
expect 'idle-watch 1000'
running

begin 'without UPower it counts as plugged in'
mock Own org.freedesktop.UPower false
stop_helper
: >"$MU_TEST_LOG"
start_helper
expect 'idle-watch 1000'
running
mock Active
expect app-term
helper_alive

begin 'without a ScreenSaver service it does not start'
mock Own org.gnome.ScreenSaver false
mock Idle 1000
never app-start
helper_alive

begin 'ends the app if the ScreenSaver service disappears before the lock'
running 300000
mock Own org.gnome.ScreenSaver false
sleep 0.2
mock Active
expect app-term
helper_alive

begin 'TERM to the helper ends the app, then the helper'
running
kill "$helper"
wait "$helper"
code=$?
helper=
[ "$code" = 0 ] || fail "the helper exited with $code"
expect app-term
app_gone 0

[ "$failed" = 0 ] && echo 'idle helper: all passed'
exit "$failed"

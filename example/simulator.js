const config = require("../lib/config");
const blessed = require("blessed");
const parseArgs = require("minimist");
const args = parseArgs(process.argv.slice(2));

// Presets: shorthand for common service combinations
const presets = {
  bike: ["ftms-bike", "ftms-control", "csp", "power", "cadence", "speed", "heartrate"],
  treadmill: ["ftms-treadmill", "ftms-control", "rsc", "metric", "heartrate"],
  rower: ["ftms-row", "ftms-control", "heartrate"],
  // A Wahoo KICKR RUN: FTMS treadmill + Wahoo's run service (paddle-confirmed speed) + device information
  kickrrun: ["kickr-run"],
  // An OpenBikeControl controller (buttons and haptics, https://openbikecontrol.org). On its own it's a
  // controller; added to another preset (--preset bike,controller) the trainer gets the buttons too
  controller: ["obc"],
  // Adds to another preset: publish the FTMS Supported Inclination Range on a bike or rower too
  // (a treadmill always does), e.g. --preset bike,limit
  limit: ["inclination-range"],
};

// Resolve enabled services from --enabled, --variable (legacy), --preset, or positional args
function resolveEnabled() {
  let services = [];

  // --preset=bike, --preset bike, or several: --preset bike,limit (or --preset bike --preset limit)
  if (args.preset) {
    const presetNames = (Array.isArray(args.preset) ? args.preset : [args.preset])
      .flatMap((p) => String(p).split(","))
      .map((p) => p.trim())
      .filter(Boolean);
    for (const presetName of presetNames) {
      if (presets[presetName]) {
        services = services.concat(presets[presetName]);
      } else {
        console.error(`Unknown preset: ${presetName}. Available: ${Object.keys(presets).join(", ")}`);
        process.exit(1);
      }
    }
  }

  // --enabled ftms-bike ftms-control heartrate (or --enabled=ftms-bike)
  if (args.enabled) {
    const enabled = Array.isArray(args.enabled) ? args.enabled : [args.enabled];
    services = services.concat(enabled);
  }

  // --variable (legacy, still supported)
  if (args.variable) {
    const variable = Array.isArray(args.variable) ? args.variable : [args.variable];
    services = services.concat(variable);
  }

  // Also grab any remaining positional args after --enabled
  if (args._ && args._.length > 0) {
    services = services.concat(args._.map(String));
  }

  return [...new Set(services)];
}

// --incline-min=-15 --incline-max=25: the Supported Inclination Range to publish, in percent. Use the
// = form for a negative value, or minimist reads it as another flag.
function inclineOption(name) {
  if (args[name] === undefined) return null;
  const value = Number(args[name]);
  if (!Number.isFinite(value)) {
    console.error(`--${name} must be a number of percent, e.g. --${name}=-10`);
    process.exit(1);
  }
  return value;
}

// KICKR RUN options: --kickr-ftms-speed (accept FTMS Set Target Speed), --kickr-advertise-ftms-speed (claim it
// in the FTMS features), --kickr-auto-paddle=<ms> (push the paddle this long after each speed command; 0 waits
// for the p key)
function kickrRunOptions() {
  const options = {
    ftmsSpeed: !!args["kickr-ftms-speed"],
    advertiseFtmsSpeed: !!args["kickr-advertise-ftms-speed"],
  };
  if (args["kickr-auto-paddle"] !== undefined) {
    const ms = Number(args["kickr-auto-paddle"]);
    if (!Number.isFinite(ms) || ms < 0) {
      console.error("--kickr-auto-paddle must be a number of milliseconds (0 waits for the p key), e.g. --kickr-auto-paddle=2000");
      process.exit(1);
    }
    options.autoPaddleMs = ms > 0 ? ms : null;
  }
  return options;
}

const enabledServices = resolveEnabled();

if (enabledServices.length === 0) {
  console.error(
    "Error: No services specified.\n\n" +
    "Usage:\n" +
    "  npm run simulator -- --enabled ftms-bike ftms-control heartrate\n" +
    "  npm run simulator -- --preset bike\n" +
    "  npm run simulator -- --preset bike,limit  (a bike that publishes its grade range)\n" +
    "  npm run simulator -- --preset kickrrun  (a Wahoo KICKR RUN treadmill)\n" +
    "  npm run simulator -- --preset controller  (an OpenBikeControl controller)\n" +
    "  npm run simulator -- --preset bike,controller  (a trainer with controller buttons)\n" +
    "  npm run simulator -- --variable=ftms-bike --variable=heartrate  (legacy)\n\n" +
    "Presets: " + Object.keys(presets).join(", ") + "\n" +
    "Services: ftms-bike, ftms-treadmill, ftms-row, ftms-control, csp, csc, rsc,\n" +
    "          power, cadence, speed, heartrate, metric, inclination-range, kickr-run\n" +
    "Options:  --incline-min=<pct> --incline-max=<pct>  (the Supported Inclination Range)\n" +
    "          --kickr-ftms-speed --kickr-advertise-ftms-speed --kickr-auto-paddle=<ms>  (KICKR RUN)"
  );
  process.exit(1);
}

// The KICKR RUN publishes its own Fitness Machine service, so it can't be combined with another FTMS machine
if (enabledServices.includes("kickr-run")) {
  const ftms = enabledServices.filter((s) => ["ftms-bike", "ftms-treadmill", "ftms-row", "ftms-control"].includes(s));
  if (ftms.length > 0) {
    console.error(`kickr-run publishes its own FTMS service: remove ${ftms.join(", ")}`);
    process.exit(1);
  }
}

// Initialise shared config for lib modules (must be before requiring ZwackBLE)
config.init(enabledServices, {
  inclineMin: inclineOption("incline-min"),
  inclineMax: inclineOption("incline-max"),
  kickrRun: kickrRunOptions(),
});

// Require ZwackBLE after config is initialised so lib modules see the enabled services
var ZwackBLE = require("../lib/zwack-ble-sensor");

let containsFTMSBike = enabledServices.includes("ftms-bike");
let containsFTMSTreadmill = enabledServices.includes("ftms-treadmill");
let containsFTMSRow = enabledServices.includes("ftms-row");
let containsFTMSControl = enabledServices.includes("ftms-control");
let containsRSC = enabledServices.includes("rsc");
let containsCSP = enabledServices.includes("csp");
let containsCSC = enabledServices.includes("csc");
let containsSPD = enabledServices.includes("speed");
let containsPWR = enabledServices.includes("power");
let containsCAD = enabledServices.includes("cadence");
let containsHR = enabledServices.includes("heartrate");
let containsKickrRun = enabledServices.includes("kickr-run");
let containsObc = enabledServices.includes("obc");
let obcOnly = containsObc && enabledServices.every((s) => s === "obc");
let metric = enabledServices.includes("metric");

// default parameters
let hr = 130;
let cadence = 90;
let power = 130;
let powerMeterSpeed = 18; // kmh
let powerMeterSpeedUnit = 2048; // Last Event time expressed in Unit of 1/2048 second
let runningCadence = 180;
let runningSpeed = 0;
//According to Strava, the average running pace for a logged run is 9:53 per mile. This works out to an average running speed of just over 6 miles per hour.
if (!metric) {
  runningSpeed = 6; // 6 miles/hour or 9:53/mile
} else {
  runningSpeed = 10; // 10 km/hour or 6:00/km
}
let rowStrokeRate = 24; //average is 24-30
// Noise: each reading is its target plus Gaussian noise with this spread (~68% of readings within
// ± the spread, centred on the target). z toggles all of it off for steady values.
let randomness = 5;
let cadRandomness = 5;
let hrRandomness = 5;
let noise = true;
let sensorName = "Zwack";

let incr = 5;
let runningIncr = 0.5;
let runningInclineIncr = 0.5;
let runningIncline = 0;
let stroke_count = 0;
let wheel_count = 0;
let wheel_circumference = 2096; // millimeter
let notificationInterval = 1000;
let hrUpdateInterval = 5000;
let watts = power;
let hrNoise = 0;
// The grade an app last set through Indoor Bike Simulation Parameters (null until one does)
let simulationGrade = null;

// KICKR RUN runner controls: the belt's start speed, the console's speed and incline steps, and the
// auto-paddle delay the a key turns back on
let kickrStartKmh = 5;
let kickrSpeedIncr = 0.5;
let kickrInclineIncr = 0.5;
let kickrAutoPaddleMs = config.kickrRun.autoPaddleMs || 2000;

let prevCadTime = 0;
let prevCadInt = 0;

let paused = false;
let pausedCadence = 0;
let pausedPower = 0;
let pausedHr = 0;
let pausedRunningSpeed = 0;
let pausedPowerMeterSpeed = 0;
let pausedRunningCadence = 0;
let pausedRowStrokeRate = 0;

// ─── Blessed TUI ───────────────────────────────────────────────────────────

const screen = blessed.screen({
  smartCSR: true,
  title: "Zwack BLE Simulator",
});

// Services panel - top left
const servicesBox = blessed.box({
  top: 0,
  left: 0,
  width: "35%",
  height: 12,
  label: " Services ",
  border: { type: "line" },
  style: {
    border: { fg: "cyan" },
    label: { fg: "cyan", bold: true },
  },
  tags: true,
});

// Shortcuts panel - top right
const shortcutsBox = blessed.box({
  top: 0,
  left: "35%",
  width: "65%",
  height: 12,
  label: " Keyboard Shortcuts ",
  border: { type: "line" },
  style: {
    border: { fg: "yellow" },
    label: { fg: "yellow", bold: true },
  },
  tags: true,
});

// Values panel - middle
const valuesBox = blessed.box({
  top: 12,
  left: 0,
  width: "100%",
  height: 7,
  label: " Current Values ",
  border: { type: "line" },
  style: {
    border: { fg: "green" },
    label: { fg: "green", bold: true },
  },
  tags: true,
});

// Log panel - bottom, fills remaining space
const logBox = blessed.log({
  top: 19,
  left: 0,
  width: "100%",
  height: "100%-19",
  label: " Log ",
  border: { type: "line" },
  style: {
    border: { fg: "white" },
    label: { fg: "white", bold: true },
  },
  tags: true,
  scrollable: true,
  alwaysScroll: true,
  scrollbar: {
    style: { bg: "blue" },
  },
  mouse: true,
});

screen.append(servicesBox);
screen.append(shortcutsBox);
screen.append(valuesBox);
screen.append(logBox);

// Exit keys
// x and q don't exit while the controller's button menu is open (its keys mustn't close Zwack); Ctrl-C always does
screen.key(["x", "q", "C-c"], (ch, key) => {
  if (obcMenuOpen && !(key && key.ctrl)) return;
  process.exit(0);
});

// ─── Rendering functions ───────────────────────────────────────────────────

function renderServices() {
  const svc = (name, enabled) =>
    enabled
      ? `  {green-fg}●{/green-fg} {bold}${name}{/bold}`
      : `  {red-fg}○{/red-fg} ${name}`;

  servicesBox.setContent(
    [
      svc("FTMS Bike", containsFTMSBike),
      containsKickrRun ? svc("KICKR RUN (FTMS + Wahoo)", true) : svc("FTMS Treadmill", containsFTMSTreadmill),
      svc("FTMS Rower", containsFTMSRow),
      svc("FTMS Control", containsFTMSControl),
      svc("CSP (Cycling Power)", containsCSP),
      svc("CSC (Speed/Cadence)", containsCSC),
      svc("RSC (Run Speed/Cadence)", containsRSC),
      svc("Heart Rate", containsHR),
      svc("OpenBikeControl", containsObc),
      `  Sensor: {bold}${sensorName}{/bold}`,
    ].join("\n")
  );
}

// OpenBikeControl: one key per button (none of them the trainer keys, so a trainer with a controller keeps both)
const OBC_KEYS = {
  up: [0x01],
  down: [0x02],
  "]": [0x30],
  "[": [0x31],
  enter: [0x14],
  return: [0x14],
  backspace: [0x15],
  ".": [0x33],
  ",": [0x34],
  l: [0x35],
  m: [0x38],
  k: [0x32],
  j: [0x36],
  u: [0x44],
  g: [0x45],
  // One press that sends several buttons (the spec's example: shift up, increase difficulty, select)
  f: [0x01, 0x30, 0x14],
  // An app-specific custom button, which an app that doesn't use it must ignore
  y: [0x80],
};
// With a trainer, two lines: the menu key and the quick keys
const OBC_SHORTCUTS = [
  "  {bold}o{/bold}    Controller: every button (a menu)   {bold}↑/↓{/bold} Shift   {bold}]/[{/bold} Difficulty",
  "  {bold}Enter{/bold} Select  {bold}Bksp{/bold} Back  {bold}./,{/bold} Pause/Resume  {bold}l{/bold} Lap  {bold}m{/bold} Mode  {bold}u{/bold} HUD  {bold}g{/bold} Map",
];

function renderShortcuts() {
  if (containsKickrRun) {
    renderKickrRunShortcuts();
    return;
  }
  if (obcOnly) {
    renderObcShortcuts();
    return;
  }
  const runMode = containsRSC || containsFTMSTreadmill;
  const cadenceLabel = runMode
    ? "Run cadence ±" + runningIncr
    : "Cadence ±" + incr;
  shortcutsBox.setContent(
    [
      "  {bold}c/C{/bold}  " + cadenceLabel +
        "      {bold}p/P{/bold}  Power ±" + incr +
        "       {bold}h/H{/bold}  Heart rate ±" + incr,
      "  {bold}s/S{/bold}  Speed ±" + runningIncr +
        "  {bold}e/E{/bold}  Incline ±" + runningInclineIncr,
      "  {bold}w/W{/bold}  Stroke rate ±" + incr +
        "  {bold}i/I{/bold}  Increment ±1",
      containsObc ? OBC_SHORTCUTS[0] : "",
      "  {bold}r/R{/bold}  Power randomness   {bold}t/T{/bold}  Cadence randomness  {bold}n/N{/bold}  HR randomness",
      "  {bold}z{/bold}    Noise on/off",
      containsObc ? OBC_SHORTCUTS[1] : "",
      "  {bold}0{/bold}  Stop   {bold}1{/bold}  Easy   {bold}2{/bold}  Tempo   {bold}3{/bold}  Threshold   {bold}a{/bold}  Pause/Resume",
      "",
      "  {bold}x/q{/bold}  Exit",
    ].join("\n")
  );
}

function renderObcShortcuts() {
  shortcutsBox.setContent(
    [
      "  {bold}↑/↓{/bold}  Shift up/down          {bold}]/[{/bold}  Increase/decrease difficulty",
      "  {bold}Enter{/bold} Select                {bold}Bksp{/bold} Back",
      "  {bold}.{/bold}    Pause                  {bold},{/bold}    Resume",
      "  {bold}l{/bold}    Lap                    {bold}m{/bold}    Change mode",
      "  {bold}k{/bold}    Skip interval          {bold}j{/bold}    Previous interval",
      "  {bold}u{/bold}    HUD toggle             {bold}g{/bold}    Map toggle",
      "  {bold}f{/bold}    Shift up + difficulty + select in one press",
      "  {bold}y{/bold}    An app custom button (0x80)",
      "  {bold}o{/bold}    Every button, in a menu (and Drop the connection)",
      "  {bold}x/q{/bold}  Exit",
    ].join("\n")
  );
}

function renderObcValues(lines) {
  const s = zwackBLE.obc.state();
  const yn = (value) => (value ? "{green-fg}yes{/green-fg}" : "no");
  const app = s.appInfo
    ? `{yellow-fg}${blessed.escape(s.appInfo.appId)}{/yellow-fg} ${blessed.escape(s.appInfo.appVersion)}, ` +
      (s.appInfo.buttons.length === 0 ? "all buttons" : `${s.appInfo.buttons.length} buttons`)
    : "none yet";
  lines.push(
    `  {bold}Controller:{/bold} Subscribed: ${yn(s.subscribed)}   App: ${app}   Presses: ${s.presses}` +
      `   Last: ${s.lastPress ? `{yellow-fg}${s.lastPress}{/yellow-fg}` : "none"}`
  );
  const h = s.lastHaptic;
  lines.push(
    `  {bold}Haptic:{/bold}     ${h ? `{yellow-fg}${h.pattern}{/yellow-fg}, ${h.durationMs == null ? "default length" : h.durationMs + " ms"}, ${h.intensity === 0 ? "default intensity" : "intensity " + h.intensity} at ${h.at.toTimeString().slice(0, 8)}` : "none yet"}` +
      (s.errors.length === 0
        ? "   Protocol errors: {green-fg}none{/green-fg}"
        : `   Protocol errors: {red-fg}${s.errors.length}{/red-fg}`)
  );
}

// A controller key: o opens the button menu, the quick keys press their button(s); false when it isn't one
function handleObcKey(keyName, ch) {
  if (keyName === "o" || ch === "o") {
    openObcMenu();
    return true;
  }
  const ids = OBC_KEYS[keyName] || OBC_KEYS[ch];
  if (ids) {
    log(`{magenta-fg}Controller:{/magenta-fg} ${zwackBLE.obc.press(ids)}`);
    return true;
  }
  return false;
}

// ─── OpenBikeControl button menu ───────────────────────────────────────────
// Every v1 standard button (the spec's 41, as the Implementation tester's coverage grid lists them), and the
// custom ranges. o opens it over the screen; it stays open for as many presses as you like; o or Esc closes it.
// Analog buttons send a value and then rest again: a gear position, a full brake, a 20° steering angle, a full
// look to one side, cruise control at 200 W. (A terminal can't tell a held key from repeats, so no holds.)

let obcMenuOpen = false;
let obcChainring = 1;
let obcCassette = 1;
const CASSETTE_GEARS = 11;

const obcPress = (ids) => () => zwackBLE.obc.press(ids);
const obcValue = (id, value, options) => () => zwackBLE.obc.pressValue(id, value, options);

const OBC_MENU = [
  ["u", "Shift up", "01", obcPress([0x01])],
  ["d", "Shift down", "02", obcPress([0x02])],
  ["1-9", "Gear set: gear 1-9", "03", null],
  ["c", "Chainring set: 1 ↔ 2", "04", () => {
    obcChainring = obcChainring === 1 ? 2 : 1;
    return zwackBLE.obc.pressValue(0x04, obcChainring + 1, { label: `chainring ${obcChainring}` });
  }],
  ["v", "Cassette set: next cog", "05", () => {
    obcCassette = (obcCassette % CASSETTE_GEARS) + 1;
    return zwackBLE.obc.pressValue(0x05, obcCassette + 1, { label: `cog ${obcCassette}` });
  }],
  ["↑ ↓", "Up / Down", "10 11", null],
  ["← →", "Left / Right", "12 13", null],
  ["Enter", "Select", "14", obcPress([0x14])],
  ["Bksp", "Back", "15", obcPress([0x15])],
  ["m", "Menu", "16", obcPress([0x16])],
  ["h", "Home", "17", obcPress([0x17])],
  ["[ ]", "Steer left / right", "18 19", null],
  ["b", "Brake: full", "1A", obcValue(0x1a, 0x01, { label: "100%" })],
  ["< >", "Steering angle: ∓20°", "1B", null],
  ["( )", "Look around: left / right", "1C", null],
  ["e", "Emote", "20", obcPress([0x20])],
  ["t", "Push to talk", "21", obcPress([0x21])],
  ["s", "Screenshot", "24", obcPress([0x24])],
  ["+ -", "Increase / Decrease difficulty", "30 31", null],
  ["k", "Skip interval", "32", obcPress([0x32])],
  ["p", "Pause", "33", obcPress([0x33])],
  ["r", "Resume", "34", obcPress([0x34])],
  ["l", "Lap", "35", obcPress([0x35])],
  ["j", "Previous interval", "36", obcPress([0x36])],
  ["y", "U-turn", "37", obcPress([0x37])],
  ["a", "Change mode", "38", obcPress([0x38])],
  ["w", "Take a break", "39", obcPress([0x39])],
  ["f", "Join another rider", "3A", obcPress([0x3a])],
  ["R", "Change route", "3B", obcPress([0x3b])],
  ["z", "Cruise control: toggle", "3C", obcValue(0x3c, 0x01, { label: "toggle" })],
  ["Z", "Cruise control: 200 W", "3C", obcValue(0x3c, 40, { label: "200 W" })],
  ["C", "Camera view", "40", obcPress([0x40])],
  ["H", "HUD toggle", "44", obcPress([0x44])],
  ["M", "Map toggle", "45", obcPress([0x45])],
  ["S", "Spectate rider", "46", obcPress([0x46])],
  ["! @ #", "Power-up 1 / 2 / 3", "50-52", null],
  ["A", "App custom button", "80", obcPress([0x80])],
  ["B", "Manufacturer custom button", "A0", obcPress([0xa0])],
  ["F", "Shift up + difficulty + select", "01 30 14", obcPress([0x01, 0x30, 0x14])],
  ["D", "Drop the connection", "", () => {
    zwackBLE.disconnect();
    return "Dropping the connection";
  }],
];

// The keys the menu's combined rows stand for (arrows, pairs and digits)
const OBC_MENU_EXTRA = {
  up: obcPress([0x10]),
  down: obcPress([0x11]),
  left: obcPress([0x12]),
  right: obcPress([0x13]),
  enter: obcPress([0x14]),
  return: obcPress([0x14]),
  backspace: obcPress([0x15]),
  "[": obcPress([0x18]),
  "]": obcPress([0x19]),
  "<": obcValue(0x1b, 0x80 - 40, { rest: 0x80, label: "20° left" }),
  ">": obcValue(0x1b, 0x80 + 40, { rest: 0x80, label: "20° right" }),
  "(": obcValue(0x1c, 0x02, { label: "full left" }),
  ")": obcValue(0x1c, 0xfe, { label: "full right" }),
  "+": obcPress([0x30]),
  "=": obcPress([0x30]),
  "-": obcPress([0x31]),
  "!": obcPress([0x50]),
  "@": obcPress([0x51]),
  "#": obcPress([0x52]),
};
for (let gear = 1; gear <= 9; gear++) {
  OBC_MENU_EXTRA[String(gear)] = obcValue(0x03, gear + 1, { label: `gear ${gear}` });
}
const OBC_MENU_KEYS = {};
OBC_MENU.forEach(([key, , , run]) => {
  if (run) OBC_MENU_KEYS[key] = run;
});

const OBC_MENU_COLUMNS = 4;
const obcMenuRows = Math.ceil(OBC_MENU.length / OBC_MENU_COLUMNS);

const obcMenuBox = blessed.box({
  top: "center",
  left: "center",
  width: "96%",
  height: obcMenuRows + 4,
  label: " Controller buttons: press a key (o or Esc closes) ",
  border: { type: "line" },
  style: {
    border: { fg: "magenta" },
    label: { fg: "magenta", bold: true },
    bg: "black",
  },
  tags: true,
  hidden: true,
});
screen.append(obcMenuBox);

function renderObcMenu() {
  const width = Math.max(30, Math.floor(((screen.width || 160) * 0.96 - 4) / OBC_MENU_COLUMNS));
  const cell = ([key, name, ids]) => {
    const text = `${key.padEnd(6)}${name}${ids ? ` (${ids})` : ""}`;
    const shown = text.length > width - 1 ? text.slice(0, width - 2) + "…" : text;
    const pad = " ".repeat(Math.max(0, width - shown.length));
    return `{bold}${blessed.escape(shown.slice(0, 6))}{/bold}${blessed.escape(shown.slice(6))}${pad}`;
  };
  const lines = [];
  for (let row = 0; row < obcMenuRows; row++) {
    let line = " ";
    for (let col = 0; col < OBC_MENU_COLUMNS; col++) {
      const entry = OBC_MENU[col * obcMenuRows + row];
      if (entry) line += cell(entry);
    }
    lines.push(line);
  }
  const last = zwackBLE.obc.state().lastPress;
  lines.push("");
  lines.push(` Last: ${last ? `{yellow-fg}${blessed.escape(last)}{/yellow-fg}` : "none"}`);
  obcMenuBox.setContent(lines.join("\n"));
}

function openObcMenu() {
  obcMenuOpen = true;
  renderObcMenu();
  obcMenuBox.show();
  obcMenuBox.setFront();
}

function closeObcMenu() {
  obcMenuOpen = false;
  obcMenuBox.hide();
}

// A key while the menu is open: its button, or close; every other key is swallowed
function handleObcMenuKey(key, ch) {
  const name = key.name;
  if (name === "escape" || (name === "o" && !key.shift)) {
    closeObcMenu();
    return;
  }
  const run =
    (["up", "down", "left", "right", "enter", "return", "backspace"].includes(name) && OBC_MENU_EXTRA[name]) ||
    (ch && (OBC_MENU_KEYS[ch] || OBC_MENU_EXTRA[ch])) ||
    null;
  if (run) {
    log(`{magenta-fg}Controller:{/magenta-fg} ${run()}`);
    renderObcMenu();
  }
}

// KICKR RUN: the runner's controls on the treadmill (the app never starts the belt; speed changes it sends
// wait for the paddle)
function renderKickrRunShortcuts() {
  shortcutsBox.setContent(
    [
      "  {bold}b{/bold}    Start the belt at " + kickrStartKmh + " km/h" +
        "      {bold}0{/bold}  Stop the belt",
      "  {bold}s/S{/bold}  Console speed ±" + kickrSpeedIncr + " km/h (no paddle, drops a pending change)",
      "  {bold}e/E{/bold}  Console incline ±" + kickrInclineIncr + "%",
      "  {bold}p{/bold}    Push the paddle      {bold}a{/bold}  Auto-paddle on/off (" + kickrAutoPaddleMs / 1000 + " s)",
      "  {bold}d{/bold}    Drop the connection  {bold}v{/bold}  Show the full state and protocol errors",
      "",
      containsHR
        ? "  {bold}h/H{/bold}  Heart rate ±" + incr + "   {bold}n/N{/bold}  HR randomness   {bold}z{/bold}  Noise on/off"
        : "",
      "",
      "  {bold}x/q{/bold}  Exit",
    ].join("\n")
  );
}

function renderKickrRunValues(lines) {
  const s = zwackBLE.kickrRun.state();
  const yn = (value) => (value ? "{green-fg}yes{/green-fg}" : "no");
  let pending = "none";
  if (s.pendingKmh !== null) {
    pending = `{yellow-fg}${s.pendingKmh}{/yellow-fg} km/h (${s.challengeOutstanding ? "paddle pushed, awaiting the reply" : "waiting for the paddle"})`;
  }
  lines.push(
    `  {bold}KICKR RUN:{/bold} Belt: {yellow-fg}${s.beltKmh.toFixed(1)}{/yellow-fg} km/h` +
      `   Target: {yellow-fg}${s.targetKmh}{/yellow-fg} km/h   Pending: ${pending}` +
      `   Incline: {yellow-fg}${s.incline.toFixed(1)}{/yellow-fg}% → ${s.targetIncline}%   Distance: ${s.distanceM} m`
  );
  lines.push(
    `  {bold}Session:{/bold}   Connected: ${yn(s.connected)}   Unlocked: ${yn(s.unlocked)}` +
      `   Device ID acked: ${yn(s.deviceIdAcked)}   FTMS control: ${yn(s.ftmsControl)}` +
      `   Speed commands: ${s.speedCommands}` +
      `   Auto-paddle: ${s.autoPaddleMs != null ? s.autoPaddleMs / 1000 + " s" : "off"}`
  );
  lines.push(
    s.errors.length === 0
      ? "  {bold}Protocol errors:{/bold} {green-fg}none{/green-fg}"
      : `  {bold}Protocol errors:{/bold} {red-fg}${s.errors.length}{/red-fg}   last: {red-fg}${blessed.escape(s.errors[s.errors.length - 1])}{/red-fg}`
  );
}

function renderValues() {
  const lines = [];

  if (containsKickrRun) {
    renderKickrRunValues(lines);
  }

  if (containsObc) {
    renderObcValues(lines);
  }

  if (containsFTMSBike || containsCSP || containsCSC) {
    lines.push(
      `  {bold}Cycling:{/bold}   Power: {yellow-fg}${power}{/yellow-fg} W` +
        `   Cadence: {yellow-fg}${cadence}{/yellow-fg} rpm` +
        `   Speed: {yellow-fg}${powerMeterSpeed}{/yellow-fg} km/h` +
        (simulationGrade !== null ? `   Grade: {yellow-fg}${simulationGrade}{/yellow-fg}%` : "") +
        (paused ? "  {red-fg}[PAUSED]{/red-fg}" : "")
    );
  }

  if (containsFTMSTreadmill || containsRSC) {
    const paceStr = speedToPace(runningSpeed);
    const unit = metric ? "km/h" : "m/h";
    const paceUnit = metric ? "min/km" : "min/mi";
    lines.push(
      `  {bold}Running:{/bold}  Speed: {yellow-fg}${runningSpeed}{/yellow-fg} ${unit} (${paceStr} ${paceUnit})` +
        `   Cadence: {yellow-fg}${Math.floor(runningCadence)}{/yellow-fg} spm` +
        `   Incline: {yellow-fg}${runningIncline}{/yellow-fg}%`
    );
  }

  if (containsFTMSRow) {
    lines.push(
      `  {bold}Rowing:{/bold}   Stroke rate: {yellow-fg}${rowStrokeRate}{/yellow-fg} spm`
    );
  }

  if (containsHR) {
    lines.push(
      `  {bold}HR:{/bold}       {yellow-fg}${hr}{/yellow-fg} bpm` +
        `   (randomness: ${hrRandomness})`
    );
  }

  lines.push(
    `  {bold}Settings:{/bold} Noise: ${noise ? "{green-fg}on{/green-fg}" : "{red-fg}off{/red-fg}"}` +
      `  Randomness: ${randomness}  Cad randomness: ${cadRandomness}  Increment: ${incr}`
  );

  valuesBox.setContent(lines.join("\n"));
}

function log(msg) {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  logBox.log(`{gray-fg}${ts}{/gray-fg} ${msg}`);
}

function refreshScreen() {
  renderValues();
  screen.render();
}

// ─── Keyboard handling ─────────────────────────────────────────────────────

screen.on("keypress", (ch, key) => {
  // The controller's button menu takes every key while it's open
  if (obcMenuOpen) {
    if (!(key.ctrl && key.name === "c")) handleObcMenuKey(key, ch);
    refreshScreen();
    return;
  }
  if (key.name === "x" || key.name === "q" || (key.ctrl && key.name === "c")) {
    return; // handled by screen.key above
  }

  // OpenBikeControl: its keys come first (none of them is a trainer key)
  if (containsObc && handleObcKey(key.name, ch)) {
    refreshScreen();
    return;
  }

  // KICKR RUN: the runner's controls, and heart rate / noise; the other machines' keys don't apply
  if (containsKickrRun) {
    const kickrKey = key.name || ch;
    if (!["h", "n", "z", "i"].includes(kickrKey)) {
      handleKickrRunKey(kickrKey, key.shift);
      refreshScreen();
      return;
    }
  }

  let factor, runFactor, runInclineFactor, rowFactor;

  if (key.shift) {
    factor = incr;
    runFactor = runningIncr;
    runInclineFactor = runningInclineIncr;
    rowFactor = incr;
  } else {
    factor = -incr;
    runFactor = -runningIncr;
    runInclineFactor = -runningInclineIncr;
    rowFactor = -incr;
  }

  const keyName = key.name || ch;
  switch (keyName) {
    case "c":
      if (containsRSC || containsFTMSTreadmill) {
        runningCadence = Math.max(0, runningCadence + runFactor);
        log(`Run cadence → ${runningCadence} spm`);
      } else {
        cadence = Math.max(0, Math.min(200, cadence + factor));
        log(`Cadence → ${cadence} rpm`);
      }
      break;
    case "p":
      power = Math.max(0, Math.min(2500, power + factor));
      log(`Power → ${power} W`);
      break;
    case "h":
      hr = Math.max(80, Math.min(190, hr + factor));
      log(`Heart rate → ${hr} bpm`);
      break;
    case "r":
      randomness = Math.max(0, randomness + factor);
      log(`Power randomness → ${randomness}`);
      break;
    case "t":
      cadRandomness = Math.max(0, cadRandomness + factor);
      log(`Cadence randomness → ${cadRandomness}`);
      break;
    case "n":
      hrRandomness = Math.max(0, hrRandomness + factor);
      log(`HR randomness → ${hrRandomness}`);
      break;
    case "z":
      noise = !noise;
      log(`Noise → ${noise ? "on" : "off"}`);
      break;
    case "e":
      runningIncline = Math.max(0, Math.min(12, runningIncline + runInclineFactor));
      log(`Incline → ${runningIncline}%`);
      break;
    case "s":
      if (containsRSC || containsFTMSTreadmill) {
        runningSpeed = Math.max(0, runningSpeed + runFactor);
        const unit = metric ? "km/h" : "m/h";
        const paceUnit = metric ? "min/km" : "min/mi";
        log(`Speed → ${runningSpeed} ${unit} (${speedToPace(runningSpeed)} ${paceUnit})`);
      } else {
        powerMeterSpeed = Math.max(0, powerMeterSpeed + factor);
        log(`Speed → ${powerMeterSpeed} km/h`);
      }
      break;
    case "w":
      rowStrokeRate = Math.max(0, rowStrokeRate + rowFactor);
      log(`Stroke rate → ${rowStrokeRate} spm`);
      break;
    case "i":
      incr = Math.max(1, incr + Math.abs(factor) / factor);
      log(`Increment → ${incr}`);
      renderShortcuts();
      break;
    case "a":
      if (!paused) {
        paused = true;
        pausedCadence = cadence;
        pausedPower = power;
        pausedHr = hr;
        pausedRunningSpeed = runningSpeed;
        pausedPowerMeterSpeed = powerMeterSpeed;
        pausedRunningCadence = runningCadence;
        pausedRowStrokeRate = rowStrokeRate;
        cadence = 0;
        power = 0;
        hr = 75;
        runningSpeed = 0;
        powerMeterSpeed = 0;
        runningCadence = 0;
        rowStrokeRate = 0;
        log("{yellow-fg}Paused{/yellow-fg} — all values zeroed");
      } else {
        paused = false;
        cadence = pausedCadence;
        power = pausedPower;
        hr = pausedHr;
        runningSpeed = pausedRunningSpeed;
        powerMeterSpeed = pausedPowerMeterSpeed;
        runningCadence = pausedRunningCadence;
        rowStrokeRate = pausedRowStrokeRate;
        log("{green-fg}Resumed{/green-fg} — values restored");
      }
      break;
    case "0":
      power = 0; cadence = 0; runningCadence = 0; runningSpeed = 0; hr = 55; rowStrokeRate = 0;
      log("Quick stop — all values zeroed");
      break;
    case "1":
      power = 130; cadence = 80; runningCadence = 170; runningSpeed = 10; hr = 130; rowStrokeRate = 18;
      log("Preset: Easy");
      break;
    case "2":
      power = 190; cadence = 90; hr = 130; runningCadence = 170; runningSpeed = 11; rowStrokeRate = 22;
      log("Preset: Tempo");
      break;
    case "3":
      power = 250; cadence = 98; runningCadence = 180; runningSpeed = 12; hr = 160; rowStrokeRate = 28;
      log("Preset: Threshold");
      break;
  }
  refreshScreen();
});

function handleKickrRunKey(keyName, shift) {
  const treadmill = zwackBLE.kickrRun;
  const range = treadmill.constructor.SPEED_RANGE;
  switch (keyName) {
    case "b":
      treadmill.start(kickrStartKmh);
      break;
    case "0":
      treadmill.stop();
      break;
    case "s": {
      // The treadmill's own speed buttons: from the target, within its range (stopped below the minimum)
      const s = treadmill.state();
      let kmh = Math.round((s.targetKmh + (shift ? kickrSpeedIncr : -kickrSpeedIncr)) * 10) / 10;
      kmh = kmh < range.min ? (shift ? range.min : 0) : Math.min(range.max, kmh);
      treadmill.consoleSpeed(kmh);
      break;
    }
    case "e": {
      const s = treadmill.state();
      treadmill.consoleIncline(s.targetIncline + (shift ? kickrInclineIncr : -kickrInclineIncr));
      break;
    }
    case "p":
      log(`{cyan-fg}KICKR RUN:{/cyan-fg} ${treadmill.pushPaddle()}`);
      break;
    case "a":
      if (treadmill.config.autoPaddleMs != null) {
        treadmill.autoPaddle(null);
        log("{cyan-fg}KICKR RUN:{/cyan-fg} Auto-paddle off: push the paddle with p");
      } else {
        treadmill.autoPaddle(kickrAutoPaddleMs);
        log(`{cyan-fg}KICKR RUN:{/cyan-fg} Auto-paddle on: ${kickrAutoPaddleMs / 1000} s after each speed command`);
      }
      break;
    case "d":
      log("{cyan-fg}KICKR RUN:{/cyan-fg} Dropping the connection");
      zwackBLE.disconnect();
      break;
    case "v": {
      const s = treadmill.state();
      const { errors, ...rest } = s;
      const fields = Object.entries(rest).map(([name, value]) => `${name}=${value}`);
      log(`{cyan-fg}KICKR RUN state:{/cyan-fg} ${fields.join("  ")}`);
      if (errors.length === 0) {
        log("{cyan-fg}KICKR RUN:{/cyan-fg} no protocol errors");
      }
      errors.forEach((e, i) => log(`{red-fg}Protocol error ${i + 1}: ${blessed.escape(e)}{/red-fg}`));
      break;
    }
  }
}

// ─── BLE Sensor ────────────────────────────────────────────────────────────

const zwackBLE = new ZwackBLE({
  name: sensorName,
  modelNumber: "ZW-38BC",
  serialNumber: "06-C8673287492DE",
});

// ─── KICKR RUN ─────────────────────────────────────────────────────────────

if (containsKickrRun) {
  // "KICKR RUN 5C1A": the name vRRR matches
  sensorName = zwackBLE.name;

  zwackBLE.kickrRun.on("event", (message) => {
    log(`{cyan-fg}KICKR RUN:{/cyan-fg} ${message}`);
    refreshScreen();
  });
  zwackBLE.kickrRun.on("protocol-error", (message) => {
    log(`{red-fg}KICKR RUN protocol error: ${blessed.escape(message)}{/red-fg}`);
    refreshScreen();
  });
  // The Wahoo session (unlock, first speed flag, device ID ack) starts again on each connection
  zwackBLE.on("accept", (clientAddress) => {
    log(`{green-fg}Connected:{/green-fg} ${clientAddress}`);
    refreshScreen();
  });
  zwackBLE.on("disconnect", (clientAddress) => {
    log(`{yellow-fg}Disconnected:{/yellow-fg} ${clientAddress}`);
    refreshScreen();
  });
}

// ─── OpenBikeControl ───────────────────────────────────────────────────────

if (containsObc) {
  sensorName = zwackBLE.name;
  zwackBLE.obc.on("event", (message) => {
    log(`{magenta-fg}Controller:{/magenta-fg} ${message}`);
    refreshScreen();
  });
  zwackBLE.obc.on("protocol-error", (message) => {
    log(`{red-fg}Controller protocol error: ${blessed.escape(message)}{/red-fg}`);
    refreshScreen();
  });
  if (!containsKickrRun) {
    zwackBLE.on("accept", (clientAddress) => {
      log(`{green-fg}Connected:{/green-fg} ${clientAddress}`);
      refreshScreen();
    });
    zwackBLE.on("disconnect", (clientAddress) => {
      log(`{yellow-fg}Disconnected:{/yellow-fg} ${clientAddress}`);
      refreshScreen();
    });
  }
}

// ─── FTMS Control Target Handling ──────────────────────────────────────────

let ftmsControlActive = false;

zwackBLE.on('ftms-target', (target) => {
  ftmsControlActive = true;
  switch (target.type) {
    case 'power':
      power = Math.round(target.value);
      log(`{cyan-fg}FTMS Control:{/cyan-fg} Target Power set to {bold}${power}W{/bold}`);
      break;
    case 'resistance':
      // Simulate power from resistance and cadence: P = resistance * cadence * 0.1
      const computedPower = Math.round(target.value * cadence * 0.1);
      power = computedPower;
      log(`{cyan-fg}FTMS Control:{/cyan-fg} Target Resistance set to {bold}${target.value}{/bold} → computed power {bold}${computedPower}W{/bold}`);
      break;
    case 'speed':
      runningSpeed = target.value;
      log(`{cyan-fg}FTMS Control:{/cyan-fg} Target Speed set to {bold}${target.value} km/h{/bold}`);
      break;
    case 'inclination':
      runningIncline = target.value;
      log(`{cyan-fg}FTMS Control:{/cyan-fg} Target Inclination set to {bold}${target.value}%{/bold}`);
      break;
    case 'simulation':
      simulationGrade = target.value;
      log(
        `{cyan-fg}FTMS Control:{/cyan-fg} Simulation grade set to {bold}${target.value}%{/bold}` +
          ` (wind ${target.windSpeed} m/s, crr ${target.crr}, cw ${target.cw} kg/m)`
      );
      break;
  }
  refreshScreen();
});

zwackBLE.on('stateChange', (state) => {
  if (state === 'poweredOn') {
    log('{green-fg}Bluetooth adapter powered on{/green-fg}');
  } else if (state === 'poweredOff') {
    log('{red-fg}Bluetooth adapter is powered off — waiting for it to come up (polling every 1s){/red-fg}');
    log('{yellow-fg}If this persists, run: sudo hciconfig hci0 up{/yellow-fg}');
  } else if (state === 'unauthorized') {
    log('{red-fg}Bluetooth access unauthorized — try: sudo setcap cap_net_raw+eip $(which node){/red-fg}');
  }
});

// ─── Notification functions ────────────────────────────────────────────────

let notifyPowerCSP = function () {
  watts = withNoise(power, randomness);
  try {
    zwackBLE.notifyCSP({ watts: watts });
  } catch (e) {
    log(`{red-fg}CSP error: ${e}{/red-fg}`);
  }
  setTimeout(notifyPowerCSP, notificationInterval);
};

let notifyBikeFTMS = function () {
  watts = withNoise(power, randomness);
  rpm = power > 0 ? withNoise(cadence, cadRandomness) : 0;
  const heartRate = containsHR && hr > 89 ? hr + hrNoise : undefined;
  try {
    // The noisy cadence (it was sending the target, so FTMS cadence never varied)
    zwackBLE.notifyFTMS({ watts: watts, cadence: rpm, heart_rate: heartRate });
  } catch (e) {
    log(`{red-fg}FTMS Bike error: ${e}{/red-fg}`);
  }
  setTimeout(notifyBikeFTMS, notificationInterval);
};

let notifyTreadmillFTMS = function () {
  prepareRunningData();
  const heartRate = containsHR && hr > 89 ? hr + hrNoise : undefined;
  try {
    zwackBLE.notifyFTMS({ speed: notifyRunningSpeed, inclination: notifyRunningIncline, heart_rate: heartRate });
  } catch (e) {
    log(`{red-fg}FTMS Treadmill error: ${e}{/red-fg}`);
  }
  setTimeout(notifyTreadmillFTMS, notificationInterval);
};

let notifyRowFTMS = function () {
  const heartRate = containsHR && hr > 89 ? hr + hrNoise : undefined;
  try {
    zwackBLE.notifyFTMS({ stroke_rate: rowStrokeRate, heart_rate: heartRate });
  } catch (e) {
    log(`{red-fg}FTMS Row error: ${e}{/red-fg}`);
  }
  setTimeout(notifyRowFTMS, notificationInterval);
};

let updateHeartRate = function () {
  hrNoise = Math.round(gaussianNoise(hrRandomness / 2));
  setTimeout(updateHeartRate, hrUpdateInterval);
};

let notifyCadenceCSP = function () {
  stroke_count += 1;
  if (cadence <= 0) {
    cadence = 0;
    setTimeout(notifyCadenceCSP, notificationInterval);
    return;
  }
  try {
    zwackBLE.notifyCSP({ watts: watts, rev_count: stroke_count });
  } catch (e) {
    log(`{red-fg}CSP Cadence error: ${e}{/red-fg}`);
  }
  // The next crank revolution: the cadence with its own noise (it was using the power randomness)
  setTimeout(notifyCadenceCSP, (60 * 1000) / Math.max(1, cadence + gaussianNoise(cadRandomness)));
};

// Simulate Cycling Power - Broadcasting Power and Cadence & Speed
// This setup is NOT ideal. Cadence and Speed changes will be erratic
//   - takes ~2 sec to stabilize and be reflected in output
//   - will be unable to inject randomness into the output
//   - will need help on how to improve it
var notifyCPCS = function () {
  // https://www.hackster.io/neal_markham/ble-bicycle-speed-sensor-f60b80
  var spd_int = Math.round(
    (wheel_circumference * powerMeterSpeedUnit * 60 * 60) / (1000 * 1000 * powerMeterSpeed)
  );
  watts = withNoise(power, randomness);
  var cad_int = Math.round((60 * 1024) / cadence);
  var cad_time = 0;

  wheel_count += 1;
  if (powerMeterSpeed <= 0) {
    powerMeterSpeed = 0;
    setTimeout(notifyCPCS, notificationInterval);
    return;
  }

  if (cad_int != prevCadInt) {
    cad_time = (stroke_count * cad_int) % 65536;
    var deltaCadTime = cad_time - prevCadTime;
    var ratioCadTime = deltaCadTime / cad_int;
    if (ratioCadTime > 1) {
      stroke_count = stroke_count + Math.round(ratioCadTime);
      cad_time = (cad_time + cad_int) % 65536;
      prevCadTime = cad_time;
    }
  } else {
    stroke_count += 1;
    cad_time = (stroke_count * cad_int) % 65536;
  }

  prevCadTime = cad_time;
  prevCadInt = cad_int;

  if (cadence <= 0) {
    cadence = 0;
    setTimeout(notifyCPCS, notificationInterval);
    return;
  }

  try {
    zwackBLE.notifyCSP({
      watts: watts,
      rev_count: stroke_count,
      wheel_count: wheel_count,
      spd_int: spd_int,
      cad_int: cad_int,
      cad_time: cad_time,
      cadence: cadence,
      powerMeterSpeed: powerMeterSpeed,
    });
  } catch (e) {
    log(`{red-fg}CPCS error: ${e}{/red-fg}`);
  }
  setTimeout(notifyCPCS, notificationInterval);
};

// Cycling Speed and Cadence: cumulative wheel and crank revolutions and the time of the last of each,
// counted from the speed and cadence (the cadence with its noise) the way a sensor counts them. Speed
// unless only cadence is listed, cadence unless only speed is.
const cscWheel = containsSPD || !containsCAD;
const cscCrank = containsCAD || !containsSPD;
const cscStart = Date.now();
let cscLast = cscStart;
const cscWheelCounter = { revs: 0, fraction: 0, eventTime: 0 };
const cscCrankCounter = { revs: 0, fraction: 0, eventTime: 0 };

// Adds the revolutions turned in dt seconds; the event time moves to the last whole one. Stopped, the
// count and the event time hold, as a sensor's do.
function countRevolutions(counter, revsPerSecond, dt, now) {
  if (revsPerSecond <= 0) return;
  counter.fraction += revsPerSecond * dt;
  const whole = Math.floor(counter.fraction);
  if (whole > 0) {
    counter.revs += whole;
    counter.fraction -= whole;
    counter.eventTime = now - counter.fraction / revsPerSecond;
  }
}

let notifyCSC = function () {
  const nowMs = Date.now();
  const dt = (nowMs - cscLast) / 1000;
  const now = (nowMs - cscStart) / 1000;
  cscLast = nowMs;

  const event = {};
  if (cscWheel) {
    // km/h to wheel revolutions a second
    countRevolutions(cscWheelCounter, powerMeterSpeed / 3.6 / (wheel_circumference / 1000), dt, now);
    event.wheel_revs = cscWheelCounter.revs;
    event.wheel_event_time = cscWheelCounter.eventTime;
  }
  if (cscCrank) {
    countRevolutions(cscCrankCounter, withNoise(cadence, cadRandomness) / 60, dt, now);
    event.crank_revs = cscCrankCounter.revs;
    event.crank_event_time = cscCrankCounter.eventTime;
  }

  try {
    zwackBLE.notifyCSC(event);
  } catch (e) {
    log(`{red-fg}CSC error: ${e}{/red-fg}`);
  }
  setTimeout(notifyCSC, notificationInterval);
};

let prepareRunningData = function () {
  this.notifyRunningSpeed = toMetersPerSecond(runningSpeed);
  this.notifyRunningCadence =
    // uint8 in RSC and FTMS
    runningCadence > 0 ? Math.min(255, withNoise(runningCadence, 1.5)) : 0;
  this.notifyRunningIncline = runningIncline;
};

let notifyRSC = function () {
  prepareRunningData();
  try {
    zwackBLE.notifyRSC({ speed: notifyRunningSpeed, cadence: notifyRunningCadence });
  } catch (e) {
    log(`{red-fg}RSC error: ${e}{/red-fg}`);
  }
  setTimeout(notifyRSC, notificationInterval);
};

let notifyHeartRate = function () {
  const heartRate = hr > 0 ? Math.floor(hr + hrNoise) : undefined;
  try {
    zwackBLE.notifyHeartRate({ heart_rate: heartRate });
  } catch (e) {
    log(`{red-fg}HR error: ${e}{/red-fg}`);
  }
  setTimeout(notifyHeartRate, notificationInterval);
};

// ─── Helpers ───────────────────────────────────────────────────────────────

// Gaussian noise with the given spread (standard deviation), via the Box-Muller transform: centred on
// 0, unlike Math.random(), which only ever added. 0 while noise is off.
function gaussianNoise(spread) {
  if (!noise || spread <= 0) return 0;
  const u = 1 - Math.random(); // (0, 1], so the log is finite
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * spread;
}

// A reading: the target plus noise, rounded, never below 0 (and 0 when the target is)
function withNoise(target, spread) {
  return target > 0 ? Math.max(0, Math.round(target + gaussianNoise(spread))) : 0;
}

function speedToPace(speed) {
  if (speed === 0) return "00:00";
  let t = 60 / speed;
  let minutes = Math.floor(t);
  let seconds = Math.floor((t - minutes) * 60);
  return minutes.toString().padStart(2, "0") + ":" + seconds.toString().padStart(2, "0");
}

function toMetersPerSecond(speed) {
  return (speed * (metric ? 1 : 1.60934)) / 3.6;
}

// ─── Intercept debug output and route to log panel ─────────────────────────

// Override debug's log function to route to our blessed log panel
const debugLib = require("debug");
debugLib.log = function (...args) {
  const msg = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
  log(msg);
};

// ─── Main ──────────────────────────────────────────────────────────────────

renderServices();
renderShortcuts();
renderValues();

// Replay any buffered startup messages from BLE initialisation
ZwackBLE.startupMessages.forEach((msg) => log(msg));

log(`Sensor: {bold}${sensorName}{/bold}`);
log(`Services: ${enabledServices.join(", ")}`);

if (containsCSP && containsPWR && !containsCAD && !containsSPD) {
  log("Starting CSP — power only");
  notifyPowerCSP();
}
if (containsCSP && containsPWR && containsCAD && !containsSPD) {
  log("Starting CSP — power + cadence");
  notifyCadenceCSP();
}
if (containsCSP && containsPWR && containsCAD && containsSPD) {
  log("Starting CSP — power + cadence + speed");
  notifyCPCS();
}
if (containsFTMSBike) {
  log("Starting FTMS Bike — power + speed");
  notifyBikeFTMS();
}
if (containsCSC) {
  log(`Starting CSC — ${[cscWheel && "speed", cscCrank && "cadence"].filter(Boolean).join(" + ")}`);
  notifyCSC();
}
if (containsFTMSTreadmill || containsRSC) {
  prepareRunningData();
}
if (containsFTMSBike || containsFTMSTreadmill || containsHR) {
  updateHeartRate();
}
if (containsFTMSTreadmill) {
  log("Starting FTMS Treadmill — speed + incline");
  notifyTreadmillFTMS();
}
if (containsFTMSRow) {
  log("Starting FTMS Rower — stroke rate");
  notifyRowFTMS();
}
if (containsRSC) {
  log("Starting RSC — speed + cadence");
  notifyRSC();
}
if (containsHR) {
  log("Starting Heart Rate");
  notifyHeartRate();
}
if (containsFTMSControl) {
  log("FTMS Control Point {green-fg}enabled{/green-fg}");
}
if (containsKickrRun) {
  const kickr = zwackBLE.kickrRun.config;
  log(
    "Starting KICKR RUN — FTMS treadmill data + incline control, Wahoo run service speed control" +
      ` (FTMS speed: ${kickr.ftmsSpeed ? "accepted" : "not supported"}` +
      `${kickr.advertiseFtmsSpeed ? ", advertised" : ""}` +
      `, auto-paddle: ${kickr.autoPaddleMs != null ? kickr.autoPaddleMs / 1000 + " s" : "off"})`
  );
  log("Speed range {bold}0.8 to 19.3 km/h{/bold}, incline {bold}-3% to 15%{/bold}. Frames: run with DEBUG=kickr");
}
if (containsFTMSTreadmill || enabledServices.includes("inclination-range")) {
  const range = config.inclineRange();
  log(`FTMS Supported Inclination Range: {bold}${range.min}% to ${range.max}%{/bold}`);
}

// Periodic refresh of values display
setInterval(refreshScreen, 1000);

screen.render();

// Wahoo KICKR RUN: the treadmill behind the kickr-run service flag. Speed is controlled over Wahoo's own run
// service, and every speed change waits for the runner to push the paddle; incline and the treadmill data go
// over standard FTMS. This is the treadmill's state and protocol, with no bleno in it: the services in
// kickr-run-ftms-service.js and wahoo-run-service.js carry its frames, and the simulator drives the runner's
// side (start, stop, paddle, console speed).
//
// Protocol from qdomyos-zwift's wahookickruntreadmill driver (reverse-engineered from HCI traces of the Wahoo
// app). The behaviour mirrors vRRR's in-browser simulator (ClientApp/src/composables/devKickrRunSimulator.ts),
// so the same app code can be tested against both: same replies, same paddle model, same error detection.
//
// Frames, both ways, are logged on the debug namespace "kickr" (the 2 Hz telemetry and 1 Hz treadmill data
// on "kickr:telemetry"). Protocol mistakes the app makes are collected in `errors` and emitted as
// "protocol-error".
const EventEmitter = require("events");
const debugKickr = require("debug")("kickr");
const debugTelemetry = require("debug")("kickr:telemetry");

const WAHOO_BASE = "-0a7d-4ab3-97fa-f1500f9feb8b";
const UUIDS = {
  // Wahoo run service
  service: `a026ee0e${WAHOO_BASE}`,
  // Commands in, replies out (write without response + notify)
  command: `a026e03e${WAHOO_BASE}`,
  // Telemetry (notify)
  telemetry: `a026e03d${WAHOO_BASE}`,
  // Wahoo's debug stream, with the same properties as the command characteristic: QZ's first version wrote
  // its commands here by mistake, so a write to it is a protocol error
  debug: `a026e002${WAHOO_BASE}`,
};

// Wahoo's published limits: 0.8 to 19.3 km/h, -3% to 15%
const SPEED_RANGE = { min: 0.8, max: 19.3, increment: 0.1 };
const INCLINE_RANGE = { min: -3, max: 15, increment: 0.5 };

const TICK_MS = 100;
const TELEMETRY_MS = 500;
const TREADMILL_DATA_MS = 1000;
// The Wahoo app waits about 6 s for the challenge reply
const CHALLENGE_REPLY_MS = 6000;

// FTMS control point
const FTMS_RESPONSE = 0x80;
const FTMS_SUCCESS = 0x01;
const FTMS_OP_NOT_SUPPORTED = 0x02;
const FTMS_INVALID_PARAMETER = 0x03;
const FTMS_CONTROL_NOT_PERMITTED = 0x05;

// km/h → the uint24 µm/s the treadmill uses
function kmhToUmPerSec(kmh) {
  return Math.max(0, Math.round((kmh / 3.6) * 1e6));
}

function umPerSecToKmh(umPerSec) {
  return (umPerSec / 1e6) * 3.6;
}

function writeUInt24LE(buffer, value, offset) {
  buffer.writeUInt8(value & 0xff, offset);
  buffer.writeUInt8((value >> 8) & 0xff, offset + 1);
  buffer.writeUInt8((value >> 16) & 0xff, offset + 2);
}

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

class KickrRunTreadmill extends EventEmitter {
  constructor(options = {}) {
    super();
    this.config = {
      // Accept FTMS Set Target Speed (the working assumption is that the real one doesn't)
      ftmsSpeed: options.ftmsSpeed ?? false,
      // Claim FTMS speed target support in the feature flags
      advertiseFtmsSpeed: options.advertiseFtmsSpeed ?? false,
      // Belt acceleration (km/h per second)
      accelKmhPerSec: options.accelKmhPerSec ?? 1.5,
      // Incline change rate (% per second)
      inclinePerSec: options.inclinePerSec ?? 1,
      // Push the paddle this long after each speed command; null waits for pushPaddle()
      autoPaddleMs: options.autoPaddleMs === undefined ? 2000 : options.autoPaddleMs,
      challengeReplyMs: options.challengeReplyMs ?? CHALLENGE_REPLY_MS,
    };
    this.deviceId = Buffer.from(options.deviceId ?? [0x5c, 0x1a, 0x07, 0x42]);
    // "KICKR RUN 5C1A": vRRR matches the prefix "KICKR RUN"
    this.name = `KICKR RUN ${this.deviceId.subarray(0, 2).toString("hex").toUpperCase()}`;

    // Protocol mistakes the app made (speed before unlock, wrong flag or challenge reply, Start/Resume on a
    // stopped belt, writes to the debug characteristic, ...)
    this.errors = [];
    this.connected = false;

    this.beltKmh = 0;
    this.targetKmh = 0;
    this.incline = 0;
    this.targetIncline = 0;
    this.distanceM = 0;
    this.pendingKmh = null;
    this.challenge = null;
    this.challengeTimer = null;
    this.paddleTimer = null;
    this.unlocked = false;
    this.speedCommands = 0;
    this.deviceIdAcked = false;
    this.ftmsControl = false;
    this.clock = null;
    this.sinceTelemetry = 0;
    this.sinceData = 0;
  }

  // ─── The runner's side ─────────────────────────────────────────────────

  // The runner starts the belt on the treadmill (vRRR never does)
  start(kmh = 5) {
    this.targetKmh = kmh;
    this.pendingKmh = null;
    this.event(`Runner starts the belt at ${kmh} km/h`);
  }

  stop() {
    this.targetKmh = 0;
    this.pendingKmh = null;
    this.event("Runner stops the belt");
  }

  // The runner changes speed on the treadmill's own controls: no paddle, and any pending change is dropped
  consoleSpeed(kmh) {
    this.targetKmh = Math.max(0, kmh);
    this.pendingKmh = null;
    this.challenge = null;
    this.event(`Runner sets ${this.targetKmh} km/h on the treadmill`);
  }

  // The runner changes incline on the treadmill's own controls
  consoleIncline(percent) {
    this.targetIncline = Math.max(INCLINE_RANGE.min, Math.min(INCLINE_RANGE.max, percent));
    this.event(`Runner sets ${this.targetIncline}% on the treadmill`);
  }

  autoPaddle(ms) {
    this.config.autoPaddleMs = ms;
  }

  // The runner pushes the paddle: the treadmill issues the challenge, and changes speed once it's answered
  pushPaddle() {
    if (this.pendingKmh === null) return "nothing waiting for the paddle";
    const code = [Math.floor(Math.random() * 256), Math.floor(Math.random() * 256)];
    this.challenge = code;
    this.sendCommand(Buffer.from([0xfd, 0xe0, 0x01, code[0], code[1]]));
    if (this.challengeTimer) clearTimeout(this.challengeTimer);
    this.challengeTimer = setTimeout(() => {
      if (this.challenge !== code) return;
      this.error(`challenge not answered within ${this.config.challengeReplyMs / 1000} s`);
      this.challenge = null;
      this.pendingKmh = null;
    }, this.config.challengeReplyMs);
    return `paddle pushed for ${this.pendingKmh} km/h`;
  }

  state() {
    return {
      connected: this.connected,
      beltKmh: Math.round(this.beltKmh * 100) / 100,
      targetKmh: Math.round(this.targetKmh * 100) / 100,
      pendingKmh: this.pendingKmh,
      challengeOutstanding: this.challenge !== null,
      incline: Math.round(this.incline * 10) / 10,
      targetIncline: this.targetIncline,
      distanceM: Math.round(this.distanceM),
      unlocked: this.unlocked,
      deviceIdAcked: this.deviceIdAcked,
      ftmsControl: this.ftmsControl,
      speedCommands: this.speedCommands,
      autoPaddleMs: this.config.autoPaddleMs,
      errors: [...this.errors],
    };
  }

  // ─── Connection ────────────────────────────────────────────────────────

  // A new connection starts the Wahoo session again
  onConnected() {
    this.connected = true;
    this.unlocked = false;
    this.deviceIdAcked = false;
    this.ftmsControl = false;
    this.speedCommands = 0;
    this.pendingKmh = null;
    this.challenge = null;
  }

  onDisconnected() {
    this.connected = false;
    this.pendingKmh = null;
    this.challenge = null;
    this.ftmsControl = false;
  }

  // ─── Physics + notifications ───────────────────────────────────────────

  startClock() {
    if (this.clock) return;
    this.clock = setInterval(() => this.tick(TICK_MS), TICK_MS);
  }

  stopClock() {
    if (this.clock) clearInterval(this.clock);
    this.clock = null;
  }

  tick(ms) {
    const dt = ms / 1000;
    const dv = this.config.accelKmhPerSec * dt;
    const diff = this.targetKmh - this.beltKmh;
    this.beltKmh = Math.abs(diff) <= dv ? this.targetKmh : this.beltKmh + Math.sign(diff) * dv;
    const di = this.config.inclinePerSec * dt;
    const idiff = this.targetIncline - this.incline;
    this.incline = Math.abs(idiff) <= di ? this.targetIncline : this.incline + Math.sign(idiff) * di;
    this.distanceM += (this.beltKmh / 3.6) * dt;

    this.sinceTelemetry += ms;
    this.sinceData += ms;
    if (this.sinceTelemetry >= TELEMETRY_MS) {
      this.sinceTelemetry = 0;
      this.sendTelemetry();
    }
    if (this.sinceData >= TREADMILL_DATA_MS) {
      this.sinceData = 0;
      this.sendTreadmillData();
    }
  }

  // FF 01 [target µm/s LE24] 00 [belt µm/s LE24] 00, about 2 Hz
  telemetryFrame() {
    const out = Buffer.alloc(10);
    out.writeUInt8(0xff, 0);
    out.writeUInt8(0x01, 1);
    writeUInt24LE(out, kmhToUmPerSec(this.targetKmh), 2);
    writeUInt24LE(out, kmhToUmPerSec(this.beltKmh), 6);
    return out;
  }

  sendTelemetry() {
    const frame = this.telemetryFrame();
    debugTelemetry(`dev→ telemetry ${toHex(frame)}`);
    this.emit("telemetry", frame);
  }

  // FTMS Treadmill Data: flags total distance + inclination (and ramp angle). Speed is the belt's.
  treadmillDataFrame() {
    const out = Buffer.alloc(11);
    out.writeUInt16LE((1 << 2) | (1 << 3), 0);
    out.writeUInt16LE(Math.round(this.beltKmh * 100), 2);
    writeUInt24LE(out, Math.round(this.distanceM), 4);
    out.writeInt16LE(Math.round(this.incline * 10), 7);
    // Ramp angle not available
    out.writeInt16LE(0x7fff, 9);
    return out;
  }

  sendTreadmillData() {
    const frame = this.treadmillDataFrame();
    debugTelemetry(`dev→ treadmill data ${toHex(frame)}`);
    this.emit("treadmill-data", frame);
  }

  // ─── FTMS reads ────────────────────────────────────────────────────────

  // Machine: total distance (bit 2) + inclination (bit 3). Targets: inclination, speed only if configured.
  featureFrame() {
    const out = Buffer.alloc(8);
    out.writeUInt32LE((1 << 2) | (1 << 3), 0);
    out.writeUInt32LE((1 << 1) | (this.config.advertiseFtmsSpeed ? 1 : 0), 4);
    return out;
  }

  // Supported Speed Range (0.01 km/h) or Inclination Range (0.1%): min, max, increment
  static rangeFrame(min, max, increment) {
    const out = Buffer.alloc(6);
    out.writeInt16LE(min, 0);
    out.writeInt16LE(max, 2);
    out.writeUInt16LE(increment, 4);
    return out;
  }

  speedRangeFrame() {
    return KickrRunTreadmill.rangeFrame(
      Math.round(SPEED_RANGE.min * 100),
      Math.round(SPEED_RANGE.max * 100),
      Math.round(SPEED_RANGE.increment * 100)
    );
  }

  inclineRangeFrame() {
    return KickrRunTreadmill.rangeFrame(
      Math.round(INCLINE_RANGE.min * 10),
      Math.round(INCLINE_RANGE.max * 10),
      Math.round(INCLINE_RANGE.increment * 10)
    );
  }

  // ─── FTMS control point ────────────────────────────────────────────────

  // A write to the control point; the response (80 [op] [result]) is emitted as "control-point"
  onControlPoint(bytes) {
    debugKickr(`app→ ftms ${toHex(bytes)}`);
    if (bytes.length === 0) return;
    const op = bytes[0];
    const reply = (result) => {
      const response = Buffer.from([FTMS_RESPONSE, op, result]);
      debugKickr(`dev→ ftms ${toHex(response)}`);
      this.emit("control-point", response);
    };
    switch (op) {
      case 0x00:
        this.ftmsControl = true;
        this.event("FTMS control granted");
        return reply(FTMS_SUCCESS);
      case 0x01:
        this.ftmsControl = false;
        this.event("FTMS reset");
        return reply(FTMS_SUCCESS);
      case 0x07:
        if (this.beltKmh < 0.3) this.error("FTMS Start/Resume sent while the belt was stopped");
        return reply(this.ftmsControl ? FTMS_SUCCESS : FTMS_CONTROL_NOT_PERMITTED);
      case 0x03: {
        if (!this.ftmsControl) return reply(FTMS_CONTROL_NOT_PERMITTED);
        if (bytes.length < 3) return reply(FTMS_INVALID_PARAMETER);
        const pct = bytes.readInt16LE(1) / 10;
        this.targetIncline = Math.max(INCLINE_RANGE.min, Math.min(INCLINE_RANGE.max, pct));
        this.event(`Incline → ${this.targetIncline}%`);
        return reply(FTMS_SUCCESS);
      }
      case 0x02: {
        if (!this.config.ftmsSpeed) return reply(FTMS_OP_NOT_SUPPORTED);
        if (!this.ftmsControl) return reply(FTMS_CONTROL_NOT_PERMITTED);
        if (bytes.length < 3) return reply(FTMS_INVALID_PARAMETER);
        this.targetKmh = bytes.readUInt16LE(1) / 100;
        this.event(`FTMS speed → ${this.targetKmh} km/h`);
        return reply(FTMS_SUCCESS);
      }
      default:
        // Includes Stop/Pause (0x08): the runner stops the belt
        return reply(FTMS_OP_NOT_SUPPORTED);
    }
  }

  // ─── Wahoo command channel ─────────────────────────────────────────────

  onCommand(bytes) {
    debugKickr(`app→ ${toHex(bytes)}`);
    if (bytes.length === 0) return;
    const op = bytes[0];
    if (bytes.length === 1) {
      // Init capability queries: FE [op] 01, and the device ID for 0x86
      if (op === 0x86) {
        this.sendCommand(Buffer.from([0xfe, 0x86, 0x01, ...this.deviceId, 0x00]));
      } else {
        this.sendCommand(Buffer.from([0xfe, op, 0x01]));
      }
      return;
    }
    switch (op) {
      case 0x87: {
        const id = toHex(bytes.subarray(1));
        if (id !== toHex(this.deviceId)) this.error(`device ID ack ${id}, expected ${toHex(this.deviceId)}`);
        this.deviceIdAcked = true;
        this.sendCommand(Buffer.from([0xfe, 0x87, 0x01]));
        return;
      }
      case 0x19:
        this.unlocked = true;
        this.event("Workout unlocked");
        this.sendCommand(Buffer.from([0xfe, 0x19, 0x01]));
        return;
      case 0x02: {
        if (bytes.length < 6) return this.error(`short speed command ${toHex(bytes)}`);
        if (!this.unlocked) return this.error("speed command before the workout unlock (19 00): ignored");
        const flag = bytes[5];
        const expected = this.speedCommands === 0 ? 0xff : 0x0a;
        if (flag !== expected) {
          this.error(`speed flag ${flag.toString(16)}, expected ${expected.toString(16)}`);
        }
        this.speedCommands++;
        const kmh = Math.round(umPerSecToKmh(bytes[1] | (bytes[2] << 8) | (bytes[3] << 16)) * 100) / 100;
        this.pendingKmh = kmh;
        this.challenge = null;
        this.event(`Speed command ${kmh} km/h: waiting for the paddle`);
        this.sendCommand(Buffer.from([0xfd, 0xe0, 0x02, 0x00, 0x00]));
        if (this.paddleTimer) clearTimeout(this.paddleTimer);
        if (this.config.autoPaddleMs != null) {
          this.paddleTimer = setTimeout(() => this.pushPaddle(), this.config.autoPaddleMs);
        }
        return;
      }
      case 0xe0: {
        const code = this.challenge;
        if (!code) return this.error(`challenge reply ${toHex(bytes)} with no challenge outstanding`);
        if (bytes[1] !== code[0] || bytes[2] !== code[1]) {
          return this.error(`challenge reply ${toHex(bytes)}, expected e0 ${toHex(code)}`);
        }
        this.challenge = null;
        if (this.challengeTimer) clearTimeout(this.challengeTimer);
        if (this.pendingKmh !== null) {
          this.event(`Paddle confirmed: ${this.pendingKmh} km/h`);
          this.targetKmh = this.pendingKmh;
          this.pendingKmh = null;
        }
        return;
      }
      default:
        this.error(`unknown command ${toHex(bytes)}`);
    }
  }

  // A write to Wahoo's debug characteristic: the app picked the wrong one
  onDebugWrite(bytes) {
    debugKickr(`app→ debug ${toHex(bytes)}`);
    this.error(`write to the debug characteristic a026e002: ${toHex(bytes)}`);
  }

  // Device → app, on the command characteristic
  sendCommand(bytes) {
    debugKickr(`dev→ ${toHex(bytes)}`);
    this.emit("command", bytes);
  }

  // Something worth showing in the simulator's log
  event(message) {
    debugKickr(message);
    this.emit("event", message);
  }

  error(message) {
    this.errors.push(message);
    debugKickr(`protocol error: ${message}`);
    this.emit("protocol-error", message);
  }
}

KickrRunTreadmill.UUIDS = UUIDS;
KickrRunTreadmill.SPEED_RANGE = SPEED_RANGE;
KickrRunTreadmill.INCLINE_RANGE = INCLINE_RANGE;
KickrRunTreadmill.kmhToUmPerSec = kmhToUmPerSec;
KickrRunTreadmill.umPerSecToKmh = umPerSecToKmh;
KickrRunTreadmill.toHex = toHex;

module.exports = KickrRunTreadmill;

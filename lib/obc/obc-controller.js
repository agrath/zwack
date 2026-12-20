// An OpenBikeControl controller (https://openbikecontrol.org, protocol v1): buttons in, haptics and the app's
// information out. The model is here; obc-service.js publishes it over BLE.
//
// Button State notifications go out only when a button changes, every button that changed together in one
// message ([0x01, id, state, id, state, ...], at most 9 pairs). A press is a pressed transition then a released
// one, as a real button's; the hold time is pressMs.
const EventEmitter = require("events");
const debugObc = require("debug")("obc");

const UUIDS = {
  service: "d273f680d548419db9d1fa0472345229",
  buttonState: "d273f681d548419db9d1fa0472345229",
  haptic: "d273f682d548419db9d1fa0472345229",
  appInfo: "d273f683d548419db9d1fa0472345229",
};

// The v1 standard buttons (PROTOCOL.md), for the log and the app's button list
const BUTTONS = {
  0x01: "Shift up",
  0x02: "Shift down",
  0x03: "Gear set",
  0x04: "Chainring set",
  0x05: "Cassette set",
  0x10: "Up",
  0x11: "Down",
  0x12: "Left",
  0x13: "Right",
  0x14: "Select",
  0x15: "Back",
  0x16: "Menu",
  0x17: "Home",
  0x18: "Steer left",
  0x19: "Steer right",
  0x1a: "Brake",
  0x1b: "Steering angle",
  0x1c: "Look around",
  0x20: "Emote",
  0x21: "Push to talk",
  0x24: "Screenshot",
  0x30: "Increase difficulty",
  0x31: "Decrease difficulty",
  0x32: "Skip interval",
  0x33: "Pause",
  0x34: "Resume",
  0x35: "Lap",
  0x36: "Previous interval",
  0x37: "U-turn",
  0x38: "Change mode",
  0x39: "Take a break",
  0x3a: "Join another rider",
  0x3b: "Change route",
  0x3c: "Cruise control",
  0x40: "Camera view",
  0x44: "HUD toggle",
  0x45: "Map toggle",
  0x46: "Spectate rider",
  0x50: "Power-up 1",
  0x51: "Power-up 2",
  0x52: "Power-up 3",
};

const HAPTIC_PATTERNS = {
  0x00: "stop",
  0x01: "single short",
  0x02: "double pulse",
  0x03: "triple pulse",
  0x04: "long",
  0x05: "success",
  0x06: "warning",
  0x07: "error",
};

const MAX_PAIRS = 9;

function hex(id) {
  return "0x" + id.toString(16).padStart(2, "0");
}

function buttonName(id) {
  return BUTTONS[id] || (id >= 0x80 && id <= 0x9f ? "app custom" : id >= 0xa0 ? "manufacturer custom" : "unknown");
}

class ObcController extends EventEmitter {
  constructor({ pressMs = 120 } = {}) {
    super();
    this.pressMs = pressMs;
    // The last Button State message, for a read (the spec gives no initial value: no pairs until a press)
    this.lastState = Buffer.from([0x01]);
    this.subscribed = false;
    this.appInfo = null;
    this.lastHaptic = null;
    this.lastPress = null;
    this.presses = 0;
    this.errors = [];
  }

  // Press one or more buttons together (one message), and release them together pressMs later
  press(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).slice(0, MAX_PAIRS);
    this.presses++;
    this.lastPress = list.map((id) => `${buttonName(id)} (${hex(id)})`).join(" + ");
    this.send(list.map((id) => [id, 0x01]));
    setTimeout(() => this.send(list.map((id) => [id, 0x00])), this.pressMs);
    return this.lastPress;
  }

  // An analog value (state 0x01-0xFF: a gear position, a brake, a steering angle, a cruise control power),
  // then back to its resting value pressMs later (0x00 released, or straight ahead for a steering angle).
  // label describes the value for the log.
  pressValue(id, value, { rest = 0x00, label = null } = {}) {
    this.presses++;
    this.lastPress = `${buttonName(id)} (${hex(id)}) = ${hex(value)}${label ? ` (${label})` : ""}`;
    this.send([[id, value]]);
    setTimeout(() => this.send([[id, rest]]), this.pressMs);
    return this.lastPress;
  }

  send(pairs) {
    const bytes = [0x01];
    pairs.forEach(([id, state]) => bytes.push(id, state));
    this.lastState = Buffer.from(bytes);
    debugObc(`[Button State] ${[...this.lastState].map(hex).join(" ")}${this.subscribed ? "" : " (no subscriber)"}`);
    this.emit("button-state", this.lastState);
  }

  // App → device: haptic feedback ([0x03, pattern, duration, intensity])
  onHapticWrite(data) {
    const bytes = [...data];
    if (bytes[0] !== 0x03 || bytes.length < 4) {
      this.protocolError(`haptic write isn't [0x03, pattern, duration, intensity]: ${bytes.map(hex).join(" ")}`);
      return;
    }
    const [, pattern, duration, intensity] = bytes;
    this.lastHaptic = {
      pattern: HAPTIC_PATTERNS[pattern] || `reserved ${hex(pattern)}`,
      durationMs: duration === 0 ? null : duration * 10,
      intensity,
      at: new Date(),
    };
    if (pattern > 0x07) {
      this.protocolError(`haptic pattern ${hex(pattern)} is reserved`);
    }
    if (duration > 0x64) {
      this.protocolError(`haptic duration ${duration * 10} ms is over the recommended 1000 ms`);
    }
    const d = this.lastHaptic.durationMs == null ? "default length" : `${this.lastHaptic.durationMs} ms`;
    const i = intensity === 0 ? "default intensity" : `intensity ${intensity}`;
    this.emit("event", `Haptic: {bold}${this.lastHaptic.pattern}{/bold}, ${d}, ${i}`);
  }

  // App → device: the app's information ([0x04, version, idLen, id..., verLen, ver..., count, ids...])
  onAppInfoWrite(data) {
    const b = [...data];
    try {
      if (b[0] !== 0x04) throw new Error(`message type ${hex(b[0])}, expected 0x04`);
      if (b[1] !== 0x01) throw new Error(`version ${hex(b[1])}, expected 0x01`);
      let i = 2;
      const idLen = b[i++];
      if (idLen > 32) throw new Error(`app ID length ${idLen} is over 32`);
      const appId = Buffer.from(b.slice(i, i + idLen)).toString("utf8");
      i += idLen;
      const verLen = b[i++];
      if (verLen > 32) throw new Error(`app version length ${verLen} is over 32`);
      const appVersion = Buffer.from(b.slice(i, i + verLen)).toString("utf8");
      i += verLen;
      const count = b[i++];
      if (count === undefined) throw new Error("no button count");
      const buttons = b.slice(i, i + count);
      if (buttons.length !== count) throw new Error(`button count ${count}, but ${buttons.length} IDs follow`);
      if (i + count !== b.length) throw new Error(`${b.length - i - count} bytes after the button IDs`);
      if (appId !== appId.toLowerCase() || !/^[a-z0-9_-]*$/.test(appId)) {
        this.protocolError(`app ID "${appId}" should be lowercase alphanumeric, hyphens or underscores`);
      }
      this.appInfo = { appId, appVersion, buttons };
      const list = count === 0 ? "all buttons" : buttons.map((id) => `${buttonName(id)} ${hex(id)}`).join(", ");
      this.emit("event", `App info: {bold}${appId}{/bold} ${appVersion}, ${list}`);
    } catch (e) {
      this.protocolError(`app info ${b.map(hex).join(" ")}: ${e.message}`);
    }
  }

  onSubscribe() {
    this.subscribed = true;
    this.emit("event", "Button State subscribed");
  }

  onUnsubscribe() {
    this.subscribed = false;
    this.emit("event", "Button State unsubscribed");
  }

  // The app's information is cleared on every disconnect
  onDisconnected() {
    this.subscribed = false;
    this.appInfo = null;
  }

  protocolError(message) {
    this.errors.push(message);
    this.emit("protocol-error", message);
  }

  state() {
    return {
      subscribed: this.subscribed,
      appInfo: this.appInfo,
      lastPress: this.lastPress,
      lastHaptic: this.lastHaptic,
      presses: this.presses,
      errors: this.errors,
    };
  }
}

ObcController.UUIDS = UUIDS;
ObcController.BUTTONS = BUTTONS;
ObcController.buttonName = buttonName;

module.exports = ObcController;

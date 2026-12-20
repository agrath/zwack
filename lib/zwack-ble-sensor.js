const os = require("os");
const { execSync } = require("child_process");
const EventEmitter = require("events");

const debugBLE = require("debug")("ble");
const debugRSC = require("debug")("rsc");
const debugCSP = require("debug")("csp");
const debugCSC = require("debug")("csc");
const debugFTMS = require("debug")("ftms");
const debugHeartRate = require("debug")("hr");
const config = require("./config");

// On Linux, ensure the HCI Bluetooth device is up before bleno initialises.
// Without this, a freshly-booted Raspberry Pi (with bluetoothd disabled) will
// silently fail to advertise because hci0 starts in a "down" state.
// Messages are buffered because this runs before the TUI is ready.
const startupMessages = [];

function ensureHciUp() {
  if (os.platform() !== "linux") return;

  const deviceId = process.env.BLENO_HCI_DEVICE_ID || "0";
  const device = `hci${deviceId}`;

  try {
    const info = execSync(`hciconfig ${device}`, { encoding: "utf8", timeout: 5000 });
    if (/UP RUNNING/i.test(info)) {
      startupMessages.push(`${device} is already up`);
      return;
    }
    startupMessages.push(`${device} is down, attempting to bring it up...`);
  } catch {
    startupMessages.push(`Could not query ${device} — hciconfig may not be installed`);
    return;
  }

  try {
    execSync(`hciconfig ${device} up`, { encoding: "utf8", timeout: 5000 });
    startupMessages.push(`${device} brought up successfully`);
  } catch (e) {
    startupMessages.push(`Failed to bring up ${device}: ${e.message}`);
    startupMessages.push(`Run manually: sudo hciconfig ${device} up`);
  }
}

ensureHciUp();

const bleno = require("@stoprocent/bleno");

var containsFTMSBike = config.has("ftms-bike");
var containsFTMSTreadmill = config.has("ftms-treadmill");
var containsFTMSRow = config.has("ftms-row");
var containsRSC = config.has("rsc");
var containsCSP = config.has("csp");
var containsCSC = config.has("csc");
var containsHR = config.has("heartrate");
// Wahoo KICKR RUN: its own FTMS service and Wahoo's run service (see kickr-run/kickr-run-treadmill.js)
var containsKickrRun = config.has("kickr-run");
// An OpenBikeControl controller (buttons, haptics; see obc/obc-controller.js)
var containsObc = config.has("obc");

// Selectively build the array of Services which we offer/broadcast
var servicesOfferedArray = ["180A"]; // Device Information Service is offered by default
if (containsFTMSBike || containsFTMSTreadmill || containsFTMSRow || containsKickrRun) {
  servicesOfferedArray.push("1826");
}
if (containsCSP) {
  servicesOfferedArray.push("1818");
}
if (containsRSC) {
  servicesOfferedArray.push("1814");
}
if (containsCSC) {
  servicesOfferedArray.push("1816");
}
if (containsHR) {
  servicesOfferedArray.push("180D"); //heart rate
  servicesOfferedArray.push("180F"); //battery
}
if (containsObc) {
  // The spec: advertise the service's 128-bit UUID. An advert is 31 bytes, and the 128-bit UUID takes 18 of
  // them, so Device Information and Battery (served, but not needed in the advert) make room for it beside a
  // trainer's own services
  servicesOfferedArray = servicesOfferedArray.filter((uuid) => uuid !== "180A" && uuid !== "180F");
  servicesOfferedArray.push(require("./obc/obc-controller").UUIDS.service);
}

const DeviceInformationService = require("./dis/device-information-service");
const CyclingPowerService = require("./cps/cycling-power-service");
const RSCService = require("./rsc/rsc-service");
const CSCService = require("./csc/csc-service");
const FTMSService = require("./ftms/fitness-machine-service");
const HeartRateService = require("./heartrate/heartrate-service");
const BatteryService = require("./battery/battery-service");
const KickrRunTreadmill = require("./kickr-run/kickr-run-treadmill");
const KickrRunFtmsService = require("./kickr-run/kickr-run-ftms-service");
const WahooRunService = require("./kickr-run/wahoo-run-service");
const ObcController = require("./obc/obc-controller");
const ObcService = require("./obc/obc-service");

class ZwackBLE extends EventEmitter {
  constructor(options) {
    super();

    this.name = options.name || "Zwack";

    // The KICKR RUN names itself ("KICKR RUN 5C1A", the prefix vRRR matches) and reports Wahoo's device
    // information
    if (containsKickrRun) {
      this.kickrRun = new KickrRunTreadmill(config.kickrRun);
      this.name = this.kickrRun.name;
      options = {
        ...options,
        name: this.name,
        manufacturerName: "Wahoo Fitness",
        modelNumber: "KICKR RUN",
        firmwareRevision: "1.0.0-zwack",
      };
      this.kickrRunFtms = new KickrRunFtmsService(this.kickrRun);
      this.wahooRun = new WahooRunService(this.kickrRun);
      this.kickrRun.startClock();
    }

    // An OpenBikeControl controller on its own names itself as one (with a trainer, the trainer's name stays)
    if (containsObc) {
      this.obc = new ObcController();
      this.obcService = new ObcService(this.obc);
      if (config.services.every((s) => s === "obc")) {
        this.name = options.name === "Zwack" || !options.name ? "Zwack OBC" : options.name;
        options = { ...options, name: this.name, modelNumber: "ZW-OBC" };
      }
    }

    process.env["BLENO_DEVICE_NAME"] = this.name;

    this.csp = new CyclingPowerService();
    this.dis = new DeviceInformationService(options);
    this.rsc = new RSCService();
    this.csc = new CSCService();
    this.ftms = new FTMSService([], (target) => {
      this.emit('ftms-target', target);
    });
    this.hr = new HeartRateService();
    this.batt = new BatteryService();

    this.last_timestamp = 0;
    this.rev_count = 0;

    let self = this;

    bleno.on("stateChange", (state) => {
      debugBLE(`[${this.name} stateChange] new state: ${state}`);

      self.emit("stateChange", state);

      if (state === "poweredOn") {
        bleno.startAdvertising(self.name, servicesOfferedArray);
      } else {
        debugBLE("Stopping...");
        bleno.stopAdvertising();
      }
    });

    // The adapter can reach poweredOn while bleno is being required, before the listener above is
    // attached: that stateChange is missed and nothing would ever advertise, so start now instead
    if (bleno.state === "poweredOn") {
      debugBLE(`[${this.name}] bleno already poweredOn, starting advertising`);
      bleno.startAdvertising(self.name, servicesOfferedArray);
    }

    bleno.on("advertisingStart", (error) => {
      debugBLE(
        `[${this.name} advertisingStart] ${
          error ? "error " + error : "success"
        }`
      );
      self.emit("advertisingStart", error);

      if (!error) {
        var services = [];
        services.push(self.dis);
        if (containsFTMSBike || containsFTMSTreadmill || containsFTMSRow) {
          services.push(self.ftms);
        }
        if (containsCSP) {
          services.push(self.csp);
        }
        if (containsRSC) {
          services.push(self.rsc);
        }
        if (containsCSC) {
          services.push(self.csc);
        }
        if (containsKickrRun) {
          services.push(self.kickrRunFtms);
          services.push(self.wahooRun);
        }
        if (containsHR) {
          services.push(self.hr);
        }
        if (containsObc) {
          services.push(self.obcService);
        }
        // Battery: the heart rate strap's, and a controller's (the spec requires it on a battery device)
        if (containsHR || containsObc) {
          services.push(self.batt);
        }
        bleno.setServices(services, (error) => {
          debugBLE(
            `[${this.name} setServices] ${error ? "error " + error : "success"}`
          );
        });
      }
    });

    bleno.on("advertisingStartError", () => {
      debugBLE(`[${this.name} advertisingStartError] advertising stopped`);
      self.emit("advertisingStartError");
    });

    bleno.on("advertisingStop", (error) => {
      debugBLE(
        `[${this.name} advertisingStop] ${error ? "error " + error : "success"}`
      );
      self.emit("advertisingStop");
    });

    bleno.on("servicesSet", (error) => {
      debugBLE(
        `[${this.name} servicesSet] ${error ? "error " + error : "success"}`
      );
    });

    bleno.on("accept", (clientAddress) => {
      debugBLE(`[${this.name} accept] Client: ${clientAddress}`);
      self.emit("accept", clientAddress);
      // A new connection starts the KICKR RUN's Wahoo session again (unlock, first flag, device ID)
      if (self.kickrRun) {
        self.kickrRun.onConnected();
      }
      bleno.updateRssi();
    });

    bleno.on("disconnect", (clientAddress) => {
      debugBLE(`[${this.name} disconnect] Client: ${clientAddress}`);
      self.emit("disconnect", clientAddress);
      if (self.kickrRun) {
        self.kickrRun.onDisconnected();
      }
      if (self.obc) {
        self.obc.onDisconnected();
      }
    });

    bleno.on("rssiUpdate", (rssi) => {
      debugBLE(`[${this.name} rssiUpdate]: ${rssi}`);
    });

    // start the ping
    //this.ping();
  }

  notifyCSP(event) {
    debugCSP(`[${this.name} notifyCSP] ${JSON.stringify(event)}`);

    this.csp.notify(event);

    if (!("watts" in event) && !("heart_rate" in event)) {
      debugCSP("[" + this.name + " notify] unrecognized event: %j", event);
    } else {
      if ("rev_count" in event) {
        this.rev_count = event.rev_count;
        // debugCSP('zwack_ble_sensor.js - rev_count');
      }

      // 			if ('wheel_count' in event) {
      // 				this.wheel_count = event.wheel_count;
      // debugCSP('zwack_ble_sensor.js - wheel_count');
      // 			}
      this.last_timestamp = Date.now();
    }
  }

  notifyFTMS(event) {
    debugFTMS(`[${this.name} notifyFTMS] ${JSON.stringify(event)}`);

    this.ftms.notify(event);

    if (
      !("watts" in event) &&
      !("speed" in event) &&
      !("stroke_rate" in event) && 
      !("heart_rate" in event)
    ) {
      debugFTMS("[" + this.name + " notify] unrecognized event: %j", event);
    } else {
      if ("rev_count" in event) {
        this.rev_count = event.rev_count;
      }
      this.last_timestamp = Date.now();
    }
  }

  notifyRSC(event) {
    debugRSC(`[${this.name} notifyRSC] ${JSON.stringify(event)}`);

    this.rsc.notify(event);

    if (!("speed" in event) && !("cadence" in event)) {
      debugRSC("[" + this.name + " notifyRSC] unrecognized event: %j", event);
    }
  }

  notifyCSC(event) {
    debugCSC(`[${this.name} notifyCSC] ${JSON.stringify(event)}`);

    this.csc.notify(event);

    if (!("wheel_revs" in event) && !("crank_revs" in event)) {
      debugCSC("[" + this.name + " notifyCSC] unrecognized event: %j", event);
    }
  }

  notifyHeartRate(event) {
    debugHeartRate(`[${this.name} notifyHeartRate] ${JSON.stringify(event)}`);

    this.hr.notify(event);

    if (!("heart_rate" in event)) {
      debugHeartRate(
        "[" + this.name + " notifyHeartRate] unrecognized event: %j",
        event
      );
    }
  }

  // Drop the connection (the app's auto-reconnect should connect again)
  disconnect() {
    bleno.disconnect();
  }

  ping() {
    const TIMEOUT = 4000;
    let self = this;

    setTimeout(() => {
      // send a zero event if we don't hear for 4 seconds (15 rpm)
      if (Date.now() - self.last_timestamp > TIMEOUT) {
        self.notifyCSP({
          heart_rate: 0,
          watts: 0,
          rev_count: self.rev_count,
        });
      }
      this.ping();
    }, TIMEOUT);
  }
}

ZwackBLE.startupMessages = startupMessages;

module.exports = ZwackBLE;

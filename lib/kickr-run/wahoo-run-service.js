// Wahoo's run service on the KICKR RUN: the command characteristic (commands in, replies out), telemetry, and
// the debug stream an app mustn't write to. The protocol is in kickr-run-treadmill.js.
const bleno = require("@stoprocent/bleno");
const KickrRunCharacteristic = require("./kickr-run-characteristic");
const KickrRunTreadmill = require("./kickr-run-treadmill");

const UUIDS = KickrRunTreadmill.UUIDS;

class WahooRunService extends bleno.PrimaryService {
  constructor(treadmill) {
    const command = new KickrRunCharacteristic({
      uuid: UUIDS.command,
      description: "Wahoo Run Command",
      properties: ["writeWithoutResponse", "notify"],
      onWrite: (bytes) => treadmill.onCommand(bytes),
    });
    const telemetry = new KickrRunCharacteristic({
      uuid: UUIDS.telemetry,
      description: "Wahoo Run Telemetry",
      properties: ["notify"],
    });
    const debug = new KickrRunCharacteristic({
      uuid: UUIDS.debug,
      description: "Wahoo Debug",
      properties: ["writeWithoutResponse", "notify"],
      onWrite: (bytes) => treadmill.onDebugWrite(bytes),
    });

    super({
      uuid: UUIDS.service,
      characteristics: [debug, command, telemetry],
    });

    treadmill.on("command", (frame) => command.send(frame));
    treadmill.on("telemetry", (frame) => telemetry.send(frame));
  }
}

module.exports = WahooRunService;

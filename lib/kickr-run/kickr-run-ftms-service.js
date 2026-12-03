// The KICKR RUN's Fitness Machine service: treadmill data (belt speed, distance, incline), features, Wahoo's
// speed and incline ranges, and the control point for incline. Separate from the ftms-treadmill service
// because it answers as the KICKR RUN does (see kickr-run-treadmill.js), not as a generic treadmill.
const bleno = require("@stoprocent/bleno");
const StaticReadCharacteristic = require("../read-characteristic");
const KickrRunCharacteristic = require("./kickr-run-characteristic");

const FitnessMachine = "1826";

class KickrRunFtmsService extends bleno.PrimaryService {
  constructor(treadmill) {
    const treadmillData = new KickrRunCharacteristic({
      uuid: "2ACD",
      description: "Treadmill Data",
      properties: ["notify"],
    });
    const controlPoint = new KickrRunCharacteristic({
      uuid: "2AD9",
      description: "Fitness Machine Control Point",
      properties: ["write", "indicate"],
      onWrite: (bytes) => treadmill.onControlPoint(bytes),
    });
    // Subscribable, but the KICKR RUN model sends nothing on it (nor does vRRR's simulator)
    const machineStatus = new KickrRunCharacteristic({
      uuid: "2ADA",
      description: "Fitness Machine Status",
      properties: ["notify"],
    });

    super({
      uuid: FitnessMachine,
      characteristics: [
        new StaticReadCharacteristic("2ACC", "Fitness Machine Feature", treadmill.featureFrame()),
        treadmillData,
        new StaticReadCharacteristic("2AD4", "Supported Speed Range", treadmill.speedRangeFrame()),
        new StaticReadCharacteristic("2AD5", "Supported Inclination Range", treadmill.inclineRangeFrame()),
        controlPoint,
        machineStatus,
      ],
    });

    treadmill.on("treadmill-data", (frame) => treadmillData.send(frame));
    treadmill.on("control-point", (frame) => controlPoint.send(frame));
  }
}

module.exports = KickrRunFtmsService;

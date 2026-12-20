// The OpenBikeControl service (protocol v1): Button State (read, notify), Haptic Feedback and App Information
// (write, write without response). The controller model is obc-controller.js.
const bleno = require("@stoprocent/bleno");
const debugObc = require("debug")("obc");
const ObcController = require("./obc-controller");

const UUIDS = ObcController.UUIDS;
const CharacteristicUserDescription = "2901";

class ButtonStateCharacteristic extends bleno.Characteristic {
  constructor(controller) {
    super({
      uuid: UUIDS.buttonState,
      properties: ["read", "notify"],
      descriptors: [new bleno.Descriptor({ uuid: CharacteristicUserDescription, value: "Button State" })],
    });
    this.controller = controller;
    this.updateValueCallback = null;
    controller.on("button-state", (message) => {
      if (!this.updateValueCallback) return;
      try {
        this.updateValueCallback(message);
      } catch (e) {
        debugObc(`[Button State] notify failed: ${e}`);
      }
    });
  }

  onReadRequest(connection, offset, callback) {
    callback(this.RESULT_SUCCESS, this.controller.lastState.subarray(offset));
  }

  onSubscribe(connection, maxValueSize, updateValueCallback) {
    this.updateValueCallback = updateValueCallback;
    this.controller.onSubscribe();
    return this.RESULT_SUCCESS;
  }

  onUnsubscribe(connection) {
    this.updateValueCallback = null;
    this.controller.onUnsubscribe();
  }
}

class WriteCharacteristic extends bleno.Characteristic {
  constructor(uuid, description, onWrite) {
    super({
      uuid: uuid,
      properties: ["write", "writeWithoutResponse"],
      descriptors: [new bleno.Descriptor({ uuid: CharacteristicUserDescription, value: description })],
    });
    this.onWrite = onWrite;
  }

  onWriteRequest(connection, data, offset, withoutResponse, callback) {
    callback(this.RESULT_SUCCESS);
    this.onWrite(Buffer.from(data));
  }
}

class ObcService extends bleno.PrimaryService {
  constructor(controller) {
    super({
      uuid: UUIDS.service,
      characteristics: [
        new ButtonStateCharacteristic(controller),
        new WriteCharacteristic(UUIDS.haptic, "Haptic Feedback", (data) => controller.onHapticWrite(data)),
        new WriteCharacteristic(UUIDS.appInfo, "App Information", (data) => controller.onAppInfoWrite(data)),
      ],
    });
  }
}

module.exports = ObcService;

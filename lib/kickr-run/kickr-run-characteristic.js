// A KICKR RUN characteristic: the treadmill model (kickr-run-treadmill.js) sends its frames through send(),
// and writes go to onWrite. One class for the notify, indicate and write characteristics of both services.
const bleno = require("@stoprocent/bleno");
const debugKickr = require("debug")("kickr");

const CharacteristicUserDescription = "2901";

class KickrRunCharacteristic extends bleno.Characteristic {
  constructor({ uuid, description, properties, onWrite }) {
    super({
      uuid: uuid,
      properties: properties,
      descriptors: [
        new bleno.Descriptor({
          uuid: CharacteristicUserDescription,
          value: description,
        }),
      ],
    });
    this.description = description;
    this.onWrite = onWrite || null;
    this.updateValueCallback = null;
  }

  onSubscribe(connection, maxValueSize, updateValueCallback) {
    debugKickr(`[${this.description}] subscribed`);
    this.updateValueCallback = updateValueCallback;
    return this.RESULT_SUCCESS;
  }

  onUnsubscribe(connection) {
    debugKickr(`[${this.description}] unsubscribed`);
    this.updateValueCallback = null;
  }

  onWriteRequest(connection, data, offset, withoutResponse, callback) {
    callback(this.RESULT_SUCCESS);
    if (this.onWrite) {
      this.onWrite(Buffer.from(data));
    }
  }

  // Device → app, when the app is subscribed (a frame with no subscriber is dropped, as on a real device)
  send(buffer) {
    if (!this.updateValueCallback) return;
    try {
      this.updateValueCallback(buffer);
    } catch (e) {
      debugKickr(`[${this.description}] send failed: ${e}`);
    }
  }
}

module.exports = KickrRunCharacteristic;

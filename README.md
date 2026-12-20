# Zwack BLE

Simulate/Implement a Bluetooth Low Energy sensor that can send:

  * Cycling Power and Cadence (CSP Bluetooth profile)
  * Cycling Speed and Cadence (CSC Bluetooth profile)
  * Running Speed and Cadence (RSC Bluetooth profile)
  * Cycling Power and Cadence (FTMS Bluetooth profile - partial support)
  * Running Speed (FTMS Bluetooth profile - partial support)
  * Rowing Data (FTMS Bluetooth profile - partial support)
  * A Wahoo KICKR RUN treadmill (FTMS plus Wahoo's run service, with paddle-confirmed speed changes)
  * An OpenBikeControl controller (shift, difficulty, select and other buttons, with haptics), on its own or on a trainer
  * Heart rate (HR Bluetooth profile - and static battery)

Zwack has many possible uses, here are some examples:

  * Simulate an indoor bike trainer (turbo) generating cyclist power,cadence & speed data to test virtual indoor bike apps. 
  * Simulate a bike's speed and/or cadence sensor to test apps that pair a separate speed or cadence sensor.
  * Simulate a runner's speed and pace to test virtual indoor run apps.
  * Simulate a rower's stroke rate (and computed metrics) to test virtual indoor row apps 
  * Integrate a common treadmill with Zwift, sending data from the treadmill to the Zwift game via bluetooth
  * Simulate an indoor bike trainer (turbo) that is able to receive SetTarget (wattage) commands from test bike fitness apps (eg: BreakAway: Indoor Training) for testing. (This method is currently using the Cycling Power Profile with the addition of Wahoo's extension)
  
# Supports

At this time Zwack runs succesfuly on Mac OSX (Please check Requirements below) and Raspberry PI. Should run on Windows but it hasn't been tested. If it works let me know.

If running on a RPI, I've (@agrath) successfully used a model 4B in 2025. Check the nodeBLE docs regarding stopping the built in services, restarting hci0 and granting permission to node. Commands below copied with no context :)

```
sudo apt-get install bluetooth bluez libbluetooth-dev libudev-dev
sudo setcap cap_net_raw+eip $(eval readlink -f `which node`)
sudo service bluetooth status
sudo systemctl status bluetooth
sudo service bluetooth stop
sudo systemctl stop bluetooth
sudo update-rc.d bluetooth remove
sudo systemctl disable bluetooth
sudo hciconfig hci0 up
```

You must run `hciconfig hci0 up` after each reboot or the service will not advertise

# Installation

clone this repo and run `npm install`

You may need to install Xcode on Mac to compile the `bleno` Bluetooth module. 

# Debug Flags

You can see a lot of debug information if you run the simulator or your app with the DEBUG environment variable set to 

  * csp  - Cycling Power and Cadence messages
  * rsc  - Running Speed and Cadence messages
  * ftms - Fitness Machine Messages
  * ble  - Bluetooth low energy messages
  * hr - HR messages
  * kickr - KICKR RUN frames both ways (commands, replies, FTMS control point) and protocol errors
  * kickr:telemetry - KICKR RUN telemetry (2 Hz) and treadmill data (1 Hz)
  * obc - OpenBikeControl controller Button State messages

Example:

    DEBUG=rsc npm run simulator
    DEBUG=* npm run simulator

You'll see something similar to this

```
rsc [Zwack notifyRSC] {"speed":4.4703888888888885,"cadence":180} +0ms
rsc Running Speed: 4.4703888888888885 +2ms
rsc Running Cadence: 180 +0ms
rsc [Zwack notifyRSC] {"speed":4.4703888888888885,"cadence":180} +1s
rsc Running Speed: 4.4703888888888885 +0ms
```

# Using the simulator

Start the simulator using a preset:

    npm run bike
    npm run treadmill
    npm run rower
    npm run kickrrun
    npm run controller

Or with individual services:

    npm run simulator -- --enabled ftms-bike ftms-control csp power cadence speed heartrate

The legacy `--variable=` syntax is still supported for backward compatibility.

On a different machine start your fitness app, bike computer or indoor virtual bike simulation software, like Zwift, and pair up the Zwack BLE sensor. The sensor name should be `Zwack`, it may have some numbers added to the name or you may see the host name of the computer running zwack. It all depends on the operating system you're uing to run Zwack.

If your indoor biking software does not detect the BLE sensor, disable, then enable, the Bluetooth on the machine where Zwack is running and retry to discover and connect to the sensor again.

The ZwackBLE sensor may show up as `Zwack` or has the host name of the machine running Zwack. This is normal.

Updating simulation parameters

    List of Available Keys
      c/C - Decrease/Increase cadence (cycling rpm or running spm — whichever is active)
      p/P - Decrease/Increase power
      s/S - Decrease/Increase running/cycling speed

      r/R - Decrease/Increase power randomness
      t/T - Decrease/Increase cadence randomness
      n/N - Decrease/Increase heart rate randomness
      z   - Noise on/off
      i/I - Decrease/Increase parameter increment
      x/q - Exit

Pressing `c` on your keyboard will decrease the cadence, conversly pressing `C` (upper case) will increase simulated cadence. Same thing for power by pressing `p` or `P`.
 
The randomness settings add noise to the power, cadence and heart rate values, so they don't remain constant all the time. The noise is Gaussian and centred on the value you set: the randomness is its spread, so about two thirds of readings fall within ± that much. Lower a randomness to `0`, or press `z` to turn all noise off, and the values stay constant.

There are more keybindings reported in the output log

Press `x` or `q` to exit Zwack.

# Command Line Arguments

  ## Presets

  Presets provide a quick way to start common configurations:

  | Preset | Command | Services |
  |--------|---------|----------|
  | Bike | `npm run bike` | ftms-bike, ftms-control, csp, power, cadence, speed, heartrate |
  | Treadmill | `npm run treadmill` | ftms-treadmill, ftms-control, rsc, metric, heartrate |
  | Rower | `npm run rower` | ftms-row, ftms-control, heartrate |
  | KICKR RUN | `npm run kickrrun` | kickr-run (see [Wahoo KICKR RUN](#wahoo-kickr-run)) |
  | Controller | `npm run controller` | obc (see [OpenBikeControl controller](#openbikecontrol-controller)); adds to another preset: `--preset bike,controller` |
  | Limit | `--preset bike,limit` | inclination-range (adds to another preset) |

  Presets can be combined with a comma (or by repeating `--preset`):

  ```
  npm run simulator -- --preset bike,limit
  ```

  ## Custom Configuration

  Use `--enabled` to specify individual services:

  ```
  npm run simulator -- --enabled ftms-bike ftms-control csp power cadence heartrate
  ```

  Or use `--preset` with additional services:

  ```
  npm run simulator -- --preset bike --enabled metric
  ```

  ## Available Services

  | Service | Description |
  |---------|-------------|
  | ftms-bike | FTMS Indoor Bike Data (0x2AD2) |
  | ftms-treadmill | FTMS Treadmill Data (0x2ACD) |
  | ftms-row | FTMS Rower Data (0x2AD1) |
  | ftms-control | FTMS Control Point (0x2AD9) and Machine Status (0x2ADA) |
  | csp | Cycling Power Service |
  | csc | Cycling Speed and Cadence Service (0x1816): speed and cadence, or only one with `speed` or `cadence` |
  | rsc | Running Speed and Cadence Service |
  | power | CSP with Power data |
  | cadence | CSP with Cadence data (combine with `power`) |
  | speed | CSP with Speed data (combine with `power` and `cadence`) |
  | heartrate | Heart Rate service with BPM data (and battery at 75%) |
  | metric | Use metric units for running speed (km/h instead of mph) |
  | inclination-range | Publish the FTMS Supported Inclination Range (0x2AD5) on a bike or rower too (a treadmill always does) |
  | kickr-run | A Wahoo KICKR RUN treadmill: its own FTMS service and Wahoo's run service (can't be combined with the other `ftms-*` services) |
  | obc | An OpenBikeControl controller: the OpenBikeControl service (buttons, haptics, app information) and a battery; on its own, or added to a trainer (see [OpenBikeControl controller](#openbikecontrol-controller)) |

  ## Cycling Speed and Cadence

  `csc` simulates a speed and cadence sensor (0x1816): cumulative wheel and crank revolutions with the
  time of the last of each, counted from the cycling speed (`s`/`S`) and cadence (`c`/`C`) the way a real
  sensor counts them, on a 2096 mm wheel. List only `speed` or only `cadence` with it for a speed-only or
  cadence-only sensor:

  ```
  npm run simulator -- --enabled csc heartrate
  npm run simulator -- --enabled csc cadence
  ```

  The SC Control Point (setting the cumulative wheel revolutions) isn't simulated.

  ## Supported Inclination Range

  The FTMS spec (v1.0, Table 4.1, C.2) makes Supported Inclination Range mandatory when a machine supports
  the Inclination Target Setting feature (treadmills) and optional otherwise. A bike trainer driven by
  Indoor Bike Simulation Parameters doesn't have to publish it, but may, to tell an app what grades it can
  simulate. By default Zwack's bike doesn't, like many real trainers; `inclination-range` (or the `limit`
  preset) makes it publish one.

  | Machine | Default range |
  |---------|---------------|
  | Treadmill | 0% to 12% |
  | Bike or rower with `inclination-range` | -10% to 20% |

  Override either end with `--incline-min` / `--incline-max` (percent, 0.1% resolution). Use the `=` form
  for a negative value:

  ```
  npm run simulator -- --preset bike,limit --incline-min=-15 --incline-max=25
  ```

  The published range is shown in the log at startup.

  ## Wahoo KICKR RUN

  `kickr-run` (the `kickrrun` preset) simulates a Wahoo KICKR RUN, so an app's KICKR RUN support can be tested
  over real Bluetooth. Speed is controlled over Wahoo's own run service, and every speed change the app sends
  waits for the runner to push the paddle on the treadmill; incline and the treadmill data go over standard
  FTMS. The protocol is from qdomyos-zwift's `wahookickruntreadmill` driver (reverse-engineered from HCI traces
  of the Wahoo app); the behaviour mirrors vRRR's in-browser simulator of the same treadmill.

  ```
  npm run kickrrun
  DEBUG=kickr npm run kickrrun                          # and log every frame
  npm run simulator -- --preset kickrrun --enabled heartrate
  ```

  It advertises as `KICKR RUN 5C1A` and publishes:

  * Device Information: manufacturer `Wahoo Fitness`, model `KICKR RUN`
  * Fitness Machine (0x1826):
    * Treadmill Data (0x2ACD), 1 Hz: the belt's speed, total distance and inclination
    * Feature (0x2ACC): inclination target, and speed target only with `--kickr-advertise-ftms-speed`
    * Supported Speed Range (0x2AD4) 0.8 to 19.3 km/h, Supported Inclination Range (0x2AD5) -3% to 15%
    * Control Point (0x2AD9): Request Control, Reset, Start/Resume, Set Target Inclination (clamped to -3% to
      15%, the incline moves at about 1%/s), and Set Target Speed only with `--kickr-ftms-speed` (otherwise
      "op code not supported")
    * Machine Status (0x2ADA): subscribable, nothing is sent on it
  * Wahoo run service (`a026ee0e-0a7d-4ab3-97fa-f1500f9feb8b`):
    * Command (`a026e03e-…`, write without response + notify), replies notified on it:
      * single-byte init queries `01 10 12 18 80 86 f0` reply `FE [op] 01`; `86` replies
        `FE 86 01 [4-byte device ID] 00`
      * `87 [device ID]`: device ID ack (`FE 87 01`), checked against the ID
      * `19 00`: unlocks remote speed control (`FE 19 01`)
      * `02 [uint24 LE µm/s] 00 [flag]`: a speed command. Flag `FF` on the first one of a connection, `0A` after.
        It becomes the pending speed and the treadmill sends `FD E0 02 00 00`. When the paddle is pushed it sends
        `FD E0 01 [hi] [lo]` with a random code; the app must reply `E0 [hi] [lo]` within 6 s, and the belt then
        goes to the pending speed. Unanswered, the change is dropped.
    * Telemetry (`a026e03d-…`, notify), 2 Hz: `FF 01 [target µm/s LE24] 00 [belt µm/s LE24] 00`
    * Debug (`a026e002-…`, write without response + notify): an app shouldn't write here

  The belt accelerates towards its target at about 1.5 km/h a second. A new connection starts the Wahoo
  session again (unlock, first-speed flag, device ID ack, pending change); the belt keeps running.

  Protocol mistakes the app makes are logged in red and counted on the values panel: a speed command before the
  unlock (ignored), a wrong speed flag, a wrong or missing challenge reply, a challenge not answered within 6 s,
  a wrong device ID ack, FTMS Start/Resume while the belt is stopped, a write to the debug characteristic, an
  unknown command. `v` lists them all.

  ### Runner controls

  The app never starts the belt: the runner does, on the treadmill.

  | Key | Action |
  |-----|--------|
  | `b` | Start the belt at 5 km/h |
  | `0` | Stop the belt |
  | `s`/`S` | Console speed down/up 0.5 km/h: the treadmill's own buttons, no paddle, and any pending change is dropped |
  | `e`/`E` | Console incline down/up 0.5% |
  | `p` | Push the paddle (confirms the pending speed change) |
  | `a` | Auto-paddle on/off: on by default, pushing the paddle 2 s after each speed command |
  | `d` | Drop the connection (the app's auto-reconnect should connect again) |
  | `v` | Show the full state and every protocol error in the log |
  | `h`/`H`, `n`/`N`, `z` | Heart rate, its randomness and noise, with `heartrate` enabled |

  The values panel shows the belt and target speed, the pending change, the incline, the distance, the session
  (connected, unlocked, device ID acked, FTMS control, speed commands, auto-paddle) and the protocol errors.

  ### Options

  | Option | Effect |
  |--------|--------|
  | `--kickr-auto-paddle=<ms>` | Auto-paddle delay (default 2000); `0` starts with auto-paddle off, waiting for `p` |
  | `--kickr-ftms-speed` | Accept FTMS Set Target Speed (sets the belt's target straight away, no paddle) |
  | `--kickr-advertise-ftms-speed` | Claim FTMS speed target support in the Feature characteristic |

  ```
  npm run simulator -- --preset kickrrun --kickr-auto-paddle=0
  ```

  ## OpenBikeControl controller

  `obc` (the `controller` preset) is an [OpenBikeControl](https://openbikecontrol.org) v1 controller, the open
  protocol shifters, buttons and remotes use to drive training apps (BikeControl passes Zwift Click and Play and
  others through it). It publishes the OpenBikeControl service (`d273f680-d548-419d-b9d1-fa0472345229`): Button
  State (read, notify), Haptic Feedback and App Information (write), with Device Information and a battery. Each
  key presses its button and releases it 120 ms later, one Button State notification each, as a real button
  does. What the app writes is shown and logged: its information (app ID, version, the buttons it handles) and
  each haptic (pattern, length, intensity), with any protocol error.

  On its own it advertises as `Zwack OBC`. Added to a trainer (`--preset bike,controller`) the trainer gets the
  buttons too, so one Zwack is both the trainer and the controller; the controller's keys aren't trainer keys.

  | Key | Button |
  |-----|--------|
  | ↑ / ↓ | Shift up (0x01) / Shift down (0x02) |
  | ] / [ | Increase (0x30) / Decrease difficulty (0x31) |
  | o | Open the button menu: every button (below) |
  | Enter / Backspace | Select (0x14) / Back (0x15) |
  | . / , | Pause (0x33) / Resume (0x34) |
  | l / m | Lap (0x35) / Change mode (0x38) |
  | k / j | Skip interval (0x32) / Previous interval (0x36) |
  | u / g | HUD toggle (0x44) / Map toggle (0x45) |
  | f | Shift up, Increase difficulty and Select in one press (several buttons in one message) |
  | y | An app custom button (0x80), which an app that doesn't use it must ignore |

  ### The button menu

  `o` opens a menu over the screen with every v1 standard button (all 41 the spec's Implementation tester
  checks), the custom ranges and a multi-button press. It stays open for as many presses as you like; `o` or
  Esc closes it, and while it's open `x` and `q` don't exit (Ctrl-C still does). Analog buttons send a value and
  then rest again. A terminal can't tell a held key from repeats, so every press is a short one.

  | Key | Button |
  |-----|--------|
  | u / d | Shift up (0x01) / Shift down (0x02) |
  | 1-9 | Gear set (0x03): gear 1 to 9 |
  | c / v | Chainring set (0x04): 1 and 2 in turn / Cassette set (0x05): the next of 11 cogs |
  | ↑ ↓ ← → | Up, Down, Left, Right (0x10-0x13) |
  | Enter / Backspace | Select (0x14) / Back (0x15) |
  | m / h | Menu (0x16) / Home (0x17) |
  | [ / ] | Steer left (0x18) / Steer right (0x19) |
  | b | Brake (0x1A): full |
  | < / > | Steering angle (0x1B): 20° left / right, then straight |
  | ( / ) | Look around (0x1C): full left / right, then straight |
  | e / t / s | Emote (0x20) / Push to talk (0x21) / Screenshot (0x24) |
  | + / - | Increase (0x30) / Decrease difficulty (0x31) |
  | k / j | Skip interval (0x32) / Previous interval (0x36) |
  | p / r | Pause (0x33) / Resume (0x34) |
  | l | Lap (0x35) |
  | y / a | U-turn (0x37) / Change mode (0x38) |
  | w / f / R | Take a break (0x39) / Join another rider (0x3A) / Change route (0x3B) |
  | z / Z | Cruise control (0x3C): toggle / at 200 W |
  | C / H / M / S | Camera view (0x40) / HUD toggle (0x44) / Map toggle (0x45) / Spectate rider (0x46) |
  | ! @ # | Power-up 1, 2, 3 (0x50-0x52) |
  | A / B | An app custom button (0x80) / a manufacturer custom button (0xA0) |
  | F | Shift up, Increase difficulty and Select in one message |
  | D | Drop the connection |

  ```
  npm run controller
  DEBUG=obc npm run controller                  # and log every Button State message
  npm run simulator -- --preset bike,controller
  ```

  The spec's Implementation tester (https://openbikecontrol.org/simulator) connects to a controller and checks
  every button it reports, so it can check this one too.
    
# Requirements

Requires NodeJS (14 or later). BLE comes from [@stoprocent/bleno](https://github.com/stoprocent/bleno), which ships prebuilt bindings for Linux (including the Raspberry Pi), macOS and Windows (WinRT), so there's nothing to compile. It replaced `@abandonware/bleno`, whose HCI socket bindings fail with EINVAL on Node 20 and later.

Zwack cannot run on the same computer as the fitness or virtual indoor bike app, you'll need to run them on different systems.

If BLE doesn't start, run with `DEBUG=ble` to see bleno's state changes, and on Linux check the adapter is up (`hciconfig hci0`) and node has the `cap_net_raw` capability (see above).

## Help Needed

Currently this version of zwack is able to broadcast and simulate a FTMS (indoor bike specifically) profile as well as Cycling Power (which also broadcasts Speed). 
The current implementation of Cycling Power (with Speed & Cadence) is NOT ideal. Cadence and Speed changes will be erratic 
  * takes ~2 sec to stabilize and be reflected in output
  * will be unable to inject randomness into the output
  * will need help on how to improve it

## Bugs / Feature Enhancement needed

I'm sure there are many bugs but as of now, it works and suits the purpose which is for testing as there are no simulators available for bluetooth (similar in form to simulANT). 

## Credits

Initial prototype based on [ble-cycling-power](https://github.com/olympum/ble-cycling-power) code from olympum.

Codes for FTMS support is taken from the [FortuisANT project ](https://github.com/WouterJD/FortiusANT) and edited to fit usage as a simulator

Original zwack developed by @paixaop
Upstream changes integrated from @sirfergy, @johnnybui and @ciclozone

@agrath (the maintained fork) added, alongside the upstream merge and tidy-up:

  * FTMS treadmill data with running incline, FTMS rower data, and the heart rate service
  * FTMS control: Set Target Speed, Inclination and Resistance, target setting features per discipline, and the Supported Speed, Inclination (on a bike too: the `limit` preset, `--incline-min`/`--incline-max`) and Resistance Level ranges; targets update the simulated values
  * The Cycling Speed and Cadence service (`csc`)
  * A Wahoo KICKR RUN emulation (`kickr-run`): Wahoo's run service with paddle-confirmed speed changes and protocol error checks
  * An OpenBikeControl controller (`obc`): buttons, haptics and app information, on its own or on a trainer
  * The blessed TUI (services, shortcuts, values and a scrolling log), `--preset`/`--enabled` and the npm presets, Gaussian noise with a toggle
  * Raspberry Pi support: bringing hci0 up at startup, advertising when the adapter is already on, and the move to @stoprocent/bleno
  * FTMS fixes: the flags bitmask, cadence and metabolic equivalent flag bits, 0.1% inclination and 0.01 km/h speed range resolution

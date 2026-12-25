# RedMatic Matter

[![NPM version](https://badge.fury.io/js/redmatic-matter.svg)](http://badge.fury.io/js/redmatic-matter)
[![CI](https://github.com/rdmtc/RedMatic-Matter/actions/workflows/ci.yml/badge.svg)](https://github.com/rdmtc/RedMatic-Matter/actions/workflows/ci.yml)

> Node-RED nodes that expose Homematic devices and arbitrary Node-RED data
> as a **Matter bridge**, built on
> [matter.js](https://github.com/matter-js/matter.js). The Matter sibling of
> [RedMatic-HomeKit](https://github.com/rdmtc/RedMatic-HomeKit), made for
> [RedMatic](https://github.com/rdmtc/RedMatic) on the CCU3 / OpenCCU, works
> in any Node-RED installation.

_[Deutsche Version](README.md) — the German README is the primary one._

> **Version 1.0.0** (September 2026) is the first release for RedMatic 9,
> verified with Apple Home and a matter.js controller on an OpenCCU. See
> the [changelog](CHANGELOG.md) for details.

## Features

- **Homematic devices in Matter** — through a
  [node-red-contrib-ccu](https://github.com/rdmtc/node-red-contrib-ccu)
  connection: switches, dimmers, colour lights, blinds, shutters and
  jalousies, thermostats, door/window contacts, rotary handles, motion and
  presence sensors, smoke, water and rain detectors,
  temperature/humidity/light sensors, CO₂ sensors, push buttons and
  remotes, door locks (HmIP-DLD, KeyMatic) and battery levels become Matter
  endpoints. Devices are selected in the editor (opt-in); per channel you
  choose whether and as what (plug-in unit or light, blind with or without
  tilt) it appears.
- **Universal node** for any Matter device driven by Node-RED messages —
  lights, sensors, thermostats, window coverings, door locks, buttons — for
  system variables, MQTT, zigbee2mqtt, Hue, anything that arrives in
  Node-RED.
- **Switch**, **pseudobutton** (auto-resetting plug that emits a message)
  and **event** (Generic Switch buttons with single, double and long press
  from messages).
- **Bridge node** with QR code, manual pairing code, list of paired
  controllers (removable one by one), a commissioning window for a second
  controller and a factory reset.

Garage doors, irrigation and the TV node stay on RedMatic-HomeKit: Matter
has no device types for them that Apple Home, Alexa or Google Home render.
Both packages run side by side in one Node-RED.

## Installation

**RedMatic 9 (CCU3 / OpenCCU):** in the Node-RED editor open _Manage
palette → Install_, search for `redmatic-matter` and install. No native
modules, no binaries. matter.js weighs about 140 MB in 27,000 files — the
install takes a while on a CCU3.

**Other Node-RED installations:** `npm install redmatic-matter` in the
Node-RED user directory (`~/.node-red`). Requirements: Node.js ≥ 22.13,
Node-RED ≥ 4.

### Network requirements

- **IPv6** on the LAN (link-local is enough). Matter controllers reach the
  bridge over IPv6; without an IPv6 address on the host the node status
  shows an error. RedMatic 9 creates the link-local address on the CCU3.
- **UDP 5540** (default bridge port) and **UDP 5353** (mDNS, shared with
  RedMatic-HomeKit).
- A Matter controller on the same network segment: HomePod / Apple TV
  (Apple Home), Echo (Alexa), Nest Hub (Google Home) or Home Assistant. The
  phone app is enough for pairing; a hub is needed for automations and
  remote access.

### Quick start

1. Create a **matter bridge** config node (bridge id, passcode and
   discriminator are suggested; keep port 5540 if Alexa should find the
   bridge).
2. Wire the **homematic** node to the CCU connection and the bridge, tick
   the devices you want, deploy. The node status shows the pairing code
   once the bridge is online.
3. In the Home app choose _Add accessory_ and scan the QR code from the
   bridge dialog (or enter the pairing code). For a second controller use
   _Open commissioning window_ in the bridge dialog.

Apple Home copes with about 150 endpoints per bridge, Alexa with 50 and only
one bridge per host (port 5540). For more devices add a second bridge node
(own id, own port).

## Device support

For every channel the node derives the role from the CCU's device
description (the `CONTROL` hints, the channel type and the datapoint names)
and from it the Matter device type — the same role detection as
RedMatic-HomeKit 4. This also covers devices that did not exist when this
version was released, as well as homebrew and CUxD devices whose channels
match a known role. Devices without a Matter equivalent are listed greyed
out with their channel types — please open an issue, ideally with an
excerpt of the device description (`getParamsetDescription`).

The classic RGBW controller **HM-LC-RGBW-WM** (and its homebrew twin
HB-UNI-RGB-LED-CTRL) appears as one colour light: channel 1 gives on/off and
brightness, channel 2 the colour. The device knows a hue or white, no
saturation: a saturation below 10 % and any colour temperature switch to
white, anything else to the hue chosen last. The colour programs of channel 3
are left out.

What each controller renders (Apple Home for example shows no pressure and
flow sensors and no valves) will be recorded in `device-support.md` after
the hardware verification.

### openccu-lite: alarm system, system variables and programs

On openccu-lite only: the alarm system (the "Alarm" addon) and the logic
(the "Logic" addon) offer their alarm areas, system variables and programs as
devices of interfaces of their own. node-red-contrib-ccu 4.14 or later passes
them on, and they are listed like any other device – nothing appears before
it is ticked.

- **Alarm area:** Matter has no alarm panel. An area becomes a **door lock
  "<area> Vollschutz"** (full protection): locking arms the area at full
  protection, unlocking disarms it. A second lock **"<area> Hüllschutz"**
  (perimeter) can be added in the list. A lock is locked only while its area
  is armed at that level (entry delay and alarm included). During the exit
  delay it reports "not fully locked" – Matter has no "locking" state. A
  **contact sensor "<area> Alarm"** is open while the alarm is triggered; use
  it for automations and notifications. The controllers treat locks as
  security devices: Apple Home asks for an unlocked iPhone to unlock, Google
  and Alexa ask for a PIN, and "turn everything off" leaves locks alone.
- **Refused:** the alarm system takes arming and disarming over lite-rpc only
  when the area's switch **"Allow arming and disarming over lite-rpc"**
  ("Scharf/Unscharf über lite-rpc erlauben"; alarm addon: areas → the area)
  is on. When it is off, the sensors are not ready, or the area is armed at
  the other level, the controller gets an error back and the lock stays as it
  was. A level change goes through disarmed. The node shows the reason in its
  status (e.g. `refused: lite-rpc switch off`), and the log names the switch
  and where to find it. Panic, silence and acknowledge are not offered over
  Matter.
- **System variables:** a boolean → a plug (switchable) or, chosen in the
  list, a contact or occupancy sensor; a read-only variable can only be a
  sensor. A number becomes a sensor when its unit fits (°C, %, lux, hPa);
  otherwise it has no equivalent. A value list gets one plug per entry:
  switching one on selects that entry, and the selected one stays on. Strings
  are not mapped.
- **Programs:** a plug "<program>" that starts the program when switched on
  (like the CCU's "Start": the first _then_ without the conditions) and turns
  off again after about a second. A second plug "<program> aktiv" switches the
  program active or inactive; it can be added in the list.

## Universal node: message format

`msg.topic = <index>/<cluster>/<attribute>` with matter.js' names,
`msg.payload` the value in Matter units: `0/onOff/onOff` (boolean),
`0/levelControl/currentLevel` (1–254), `1/temperatureMeasurement/measuredValue`
(hundredths of a degree), `2/windowCovering/currentPositionLiftPercent100ths`
(0 = open, 10000 = closed). Controller writes and commands arrive on the
output with the same topic scheme (`0/doorLock/lockDoor`,
`0/windowCovering/stopMotion`). The editor help carries recipes.

## Development

```
npm ci
npm test               # lint + unit tests (real matter.js nodes on scratch ports) + native scan
npm run format
tools/smoke-local.sh   # packs, installs shallowly into a fresh Node-RED 5, brings a bridge online
```

Notes for contributors and agents are in [AGENTS.md](AGENTS.md); the plan
with every decision is kept outside this repository.

## Credits

This project stands on [matter.js](https://github.com/matter-js/matter.js)
by Ingo Fischer ([Apollon77](https://github.com/Apollon77)) and the
project's contributors — the complete Matter implementation in JavaScript
without which a Matter bridge on the CCU through the palette manager would
not exist. The device fixtures for the tests come from Daniel Perna's
[pydevccu](https://github.com/danielperna84/pydevccu) catalogue, the role
detection and the editor concepts from RedMatic-HomeKit.

## Trademark and certification notice

> [!IMPORTANT]
> This project implements the Matter protocol. Matter™ is a trademark of the
> Connectivity Standards Alliance. This project is **not** certified by,
> endorsed by, supported by, or affiliated with the Connectivity Standards
> Alliance.

## License

© 2026 Sebastian Raff, licensed under the Apache License 2.0.

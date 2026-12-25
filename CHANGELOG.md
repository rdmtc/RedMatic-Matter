# Changelog

Notable changes to redmatic-matter. Format follows
[Keep a Changelog](https://keepachangelog.com/); entries describe the
user-visible change and the reason, not the commit list (the release notes
append commits automatically).

## 1.3.0 — 2026-12-25

**Release-Notes (Deutsch).** Der RGBW-Controller HM-LC-RGBW-WM (und das
Homebrew-Gerät HB-UNI-RGB-LED-CTRL) erscheint jetzt als Farblampe statt als
Dimmer: Helligkeit von Kanal 1, Farbe von Kanal 2. Das Gerät hat einen
einzigen Farbwert, 0 bis 199 für den Farbkreis und 200 für Weiß. Eine
Sättigung unter 10 % oder eine Farbtemperatur aus dem Controller schaltet auf
Weiß; der zuletzt gewählte Farbton bleibt dabei erhalten, so dass die nächste
Farbe wieder als Farbe ankommt und nicht als Weiß (die Lehre aus
rdmtc/RedMatic-HomeKit#163). Farbton und Sättigung eines Befehls werden zu einem
einzigen Schreibvorgang zusammengefasst.

**Wichtig:** Weil sich der Gerätetyp ändert, erscheint ein bereits
gekoppelter HM-LC-RGBW-WM oder HB-UNI-RGB-LED-CTRL nach dem Update als neues
Gerät. Raum und Automationen müssen im Controller neu zugeordnet werden.

**Release notes (English summary).** The RGBW controller HM-LC-RGBW-WM (and
the homebrew HB-UNI-RGB-LED-CTRL) now appears as a colour light instead of a
dimmer: brightness from channel 1, colour from channel 2. The device has a
single colour value, 0 to 199 for the colour wheel and 200 for white. A
saturation below 10 % or a colour temperature from the controller switches to
white; the hue chosen last is kept, so the next colour arrives as a colour and
not as white (the lesson of rdmtc/RedMatic-HomeKit#163). Hue and saturation of one
command are written as one value.

**Important:** because the device type changes, an HM-LC-RGBW-WM or
HB-UNI-RGB-LED-CTRL that is already paired appears as a new device after the
update. Room and automations have to be assigned again in the controller.

## 1.2.2 — 2026-12-02

**Release-Notes (Deutsch).** Der Homematic-Node liest beim Start keine Werte
mehr aus der CCU. 1.2.1 hatte dafür jeden Kanal mit `getParamset` abgefragt;
eine solche Abfrage kann bei Funkgeräten Funkverkehr auslösen, bei jedem
Start und für jedes Gerät. 1.2.1 wurde deshalb zurückgezogen. Die Startwerte
kommen jetzt wieder ausschließlich aus dem Werte-Cache der CCU-Verbindung,
wie bei RedMatic-HomeKit: auf einer CCU3/OpenCCU aus dem, was die CCU selbst
gespeichert hat, auf openccu-lite aus dem Zustandsspeicher des Systems. Der
Node selbst fragt kein Gerät ab. Erhalten bleibt aus 1.2.1, dass Werte, die
die CCU als Text liefert (`"false"`, `"20.0"`), nach ihrem Typ gelesen werden
– die virtuellen Heizungsgruppen melden also keine leere Batterie mehr. Die
veraltete Solltemperatur der Heizungsgruppen auf openccu-lite wird im System
selbst behoben und kommt mit einer seiner nächsten Versionen.

**Release notes (English summary).** The homematic node no longer reads
values from the CCU at start. 1.2.1 asked every channel with `getParamset`
for that; such a read can cause radio traffic for radio devices, at every
start and for every device. 1.2.1 was withdrawn for that reason. The start
values come from the CCU connection's value cache alone again, as in
RedMatic-HomeKit: on a CCU3/OpenCCU from what the CCU itself has stored, on
openccu-lite from the system's state store. The node itself asks no device.
What stays from 1.2.1: values the CCU sends as text (`"false"`, `"20.0"`) are
read by their type, so the virtual heating groups no longer report an empty
battery. The heating groups' stale setpoint on openccu-lite is fixed in the
system itself and comes with one of its next versions.

### Fixed

- **homematic** node: the read of every bridged channel at start
  (`getParamset VALUES`, added in 1.2.1) is removed. A `getParamset` on a
  radio device can make the CCU talk to the device; the node must not cause
  that at every start. Start values are the cached ones the
  `ccu-connection` delivers on subscribing, and the picture it delivers once
  it has it (ReGa's values on a CCU3/OpenCCU, the state store on
  openccu-lite). A value an event brought is only replaced by a cached one
  that is newer than the event.

### Unchanged from 1.2.1

- **homematic** node: values the CCU sends as strings are cast to their
  paramset type (BOOL, ACTION, FLOAT, INTEGER, ENUM) before they reach the
  mapping, cached values and events alike.

## 1.2.1 — 2026-12-01 (withdrawn)

**Release-Notes (Deutsch).** Der Homematic-Node liest beim Start die
aktuellen Werte der Geräte aus der CCU, statt sich allein auf den Werte-Cache
der CCU-Verbindung zu verlassen. Bei den virtuellen Heizungsgruppen
(`INT000000N`) auf openccu-lite war dieser Cache veraltet: die Gruppe zeigte
im Controller eine alte Solltemperatur (20 °C statt der 19 °C der CCU). Außerdem
meldeten die Heizungsgruppen eine leere Batterie, weil die CCU ihre Werte
dort teils als Text liefert (`"false"`); solche Werte werden jetzt nach ihrem
Typ gelesen.

**Release notes (English summary).** The homematic node reads the devices'
current values from the CCU at start instead of relying on the CCU
connection's value cache alone. For the virtual heating groups (`INT000000N`)
on openccu-lite that cache was stale: the group showed an old setpoint in the
controller (20 °C instead of the CCU's 19 °C). The heating groups also
reported an empty battery because the CCU sends some of their values as text
there (`"false"`); such values are now read by their type.

### Fixed

- **homematic** node: at start every bridged channel's values are read from
  the CCU (`getParamset VALUES`, at most two calls at a time over all
  devices) and applied like an event; a value an event brought in the
  meantime is kept, and a cached value older than the read no longer
  overwrites it. The endpoints are not persisted since 1.2.0, so the start's
  value has to be the CCU's.
- **homematic** node: values the CCU sends as strings (hmipserver's virtual
  groups interface answers untyped XML-RPC values such as `false` or `20.0`)
  are cast to their paramset type (BOOL, ACTION, FLOAT, INTEGER, ENUM) before
  they reach the mapping. `LOWBAT "false"` made the heating groups' endpoints
  report a battery that needs replacing.

## 1.2.0 — 2026-12-01

**Release-Notes (Deutsch).** Die Bridge schreibt noch seltener auf die
SD-Karte: matter.js speicherte den Betriebsstundenzähler alle fünf Minuten,
die Sitzungsdaten der Controller bei jeder neuen Verbindung (Alexa mit
mehreren Echos baut viele davon pro Stunde auf) und jeden Zustand der
Homematic-Geräte bei jeder Änderung. Jetzt werden Zähler und Sitzungsdaten
einmal pro Stunde und beim Beenden gespeichert, die Zustände der
Homematic-Geräte gar nicht mehr – sie kommen bei jedem Start aus der CCU.
Bestehende Kopplungen bleiben erhalten.

Nach einem Neustart zeigt ein Homematic-Gerät im Controller gleich den Wert,
den der Homematic-Node aus der CCU hat; bisher konnte der zuletzt von
matter.js gespeicherte Wert stehen bleiben, bis sich das Gerät wieder meldete.

**Release notes (English summary).** The bridge writes to the SD card even
less often: matter.js stored its operational-hours counter every five
minutes, the controllers' session data on every new connection (Alexa with
several Echo devices opens many an hour) and every state of the Homematic
devices on each change. Now the counter and the session data are stored once
an hour and when it stops, and the Homematic devices' states not at all -
they come from the CCU at every start. Existing pairings are kept.

After a restart a Homematic device shows the value the homematic node has from
the CCU right away; before, the value matter.js had stored last could stay
until the device reported again.

### Fixed

- **homematic** node: after a restart an endpoint showed the value matter.js
  had stored for it instead of the CCU's value the node handed over, until the
  next change - stored values win over an endpoint's initial state.

### Changed

- **bridge**: the operational-hours counter (Matter's General Diagnostics
  cluster) is stored hourly instead of every five minutes. The attribute a
  controller reads is computed from it and the time since, so it is as exact
  as before; a crash loses at most an hour of the counter.
- **bridge**: the CASE resumption records are kept in memory and stored
  hourly and when the bridge stops, instead of on every new session. A record
  lost in a crash only means that controller's first connection afterwards is
  a full handshake instead of a resumption; pairings are not affected.
  When Node-RED stops or redeploys, the bridge node stores both first:
  Node-RED often exited before matter.js had finished its own shutdown.
- **homematic** node: the bridged states (on/off, level, setpoint, position
  and the rest) are no longer persisted - one file write per state change.
  The node sets them from the CCU at every start. The generic nodes, whose
  values come from the flow, keep theirs across a restart as before.

## 1.1.0 — 2026-11-30

**Release-Notes (Deutsch).** Auf openccu-lite bringt der Homematic-Node die
Alarmbereiche der Alarmanlage und die Systemvariablen und Programme der Logik
nach Matter, wenn sie in der Liste angehakt sind. Ein Alarmbereich wird zum
Türschloss „Vollschutz“ (Abschließen = scharf, Aufschließen = unscharf),
optional „Hüllschutz“, und zu einem Kontaktsensor „Alarm“, der offen ist,
solange der Alarm ausgelöst ist. Lehnt die Alarmanlage ab – der Schalter
„Scharf/Unscharf über lite-rpc erlauben“ ist aus, die Sensoren sind nicht
bereit, oder der Bereich ist auf der anderen Stufe scharf –, bekommt der
Controller einen Fehler, das Schloss bleibt, und der Status des Nodes nennt
den Grund. Systemvariablen werden zu Steckdosen oder Sensoren (Logikwert,
Zahl mit °C, %, lux oder hPa, eine Steckdose je Eintrag einer Werteliste),
Programme zu einer Steckdose, die das Programm startet und wieder ausgeht,
optional zu einer Steckdose „aktiv“.

**Release notes (English summary).** On openccu-lite the homematic node
brings the alarm system's areas and the logic's system variables and programs
to Matter when they are ticked in the list. An alarm area becomes a door lock
"Vollschutz" (lock = arm, unlock = disarm), optionally "Hüllschutz", and a
contact sensor "Alarm" that is open while the alarm is triggered. When the
alarm system refuses – the switch "Allow arming and disarming over lite-rpc"
is off, the sensors are not ready, or the area is armed at the other level –
the controller gets an error, the lock stays, and the node's status names the
reason. System variables become plugs or sensors (boolean, a number in °C, %,
lux or hPa, a plug per entry of a value list), programs a plug that starts
the program and turns off again, optionally an "active" plug.

## 1.0.3 — 2026-11-27

**Release-Notes (Deutsch).** Bei den Homematic-Thermostaten HM-CC-RT-DN,
HM-CC-RT-DN-BoM, HM-TC-IT-WM-W-EU und HM-CC-VG-1 kommt die in Matter
eingestellte Solltemperatur wieder am Gerät an, und die Solltemperatur der
CCU erscheint im Controller. Diese Geräte nennen den Datenpunkt
`SET_TEMPERATURE`, den die Zuordnung nicht kannte (#2, gemeldet von
@BeNoBee10 – danke!).

Die Bridge schreibt seltener auf die SD-Karte: matter.js speichert die
Abonnements der Controller nicht mehr. Alexa mit mehreren Echos erneuert sie
mehrmals pro Stunde, und jedes Mal wurde die ganze Datei neu geschrieben. Nach
einem Neustart melden sich die Controller von selbst wieder an; das kann bis
zu einigen Minuten dauern.

Auf openccu-lite ging die Bridge erst nach 90 Sekunden online, ohne die
Homematic-Geräte (Meldung „starting without homematic … (timeout)“): Der
Homematic-Node zählte den Metadaten-Kanal von openccu-lite als zusätzliche
Schnittstelle und wartete deshalb immer weiter. Jetzt erscheinen die Geräte
wieder gleich beim Start.

**Release notes (English summary).** The set temperature chosen in a Matter
controller reaches the Homematic thermostats HM-CC-RT-DN, HM-CC-RT-DN-BoM,
HM-TC-IT-WM-W-EU and HM-CC-VG-1 again, and the CCU's set temperature shows in
the controller. These devices call the datapoint `SET_TEMPERATURE`, which the
mapping did not know (#2, reported by @BeNoBee10 - thank you!).

The bridge writes to the SD card less often: matter.js no longer stores the
controllers' subscriptions. Alexa with several Echo devices renews them many
times an hour, and each time the whole file was rewritten. After a restart the
controllers subscribe again by themselves, which can take up to a few minutes.

On openccu-lite the bridge went online only after 90 seconds and without the
Homematic devices ("starting without homematic … (timeout)"): the homematic
node counted openccu-lite's metadata stream as an extra interface and kept
waiting. The devices are there right at the start again.

### Fixed

- **homematic** node: the BidCos thermostats' setpoint `SET_TEMPERATURE` is
  read and written; before, a setpoint change from a controller went out as
  `setValue` with a null datapoint and failed at the CCU
  ([#2](https://github.com/rdmtc/RedMatic-Matter/issues/2), reported by
  @BeNoBee10 — thank you!).
- **homematic** node on openccu-lite: it never saw the CCU as fully connected
  because it counted the metadata stream, which is no interface, so the
  bridge started after its 90 s timeout without the Homematic devices.
- A controller write whose datapoint the channel does not have is skipped
  with one warning per channel instead of being sent to the CCU.
- **bridge** help: corrected the note on IPv4 mDNS beside an avahi-daemon.

### Changed

- **bridge**: matter.js no longer stores the controllers' subscriptions. It
  rewrote that file on every new or ended subscription - many times an hour
  with Alexa's Echo devices - only to re-establish them after a restart; the
  controllers subscribe again by themselves after their subscription timeout.

## 1.0.2 — 2026-10-29

**Release-Notes (Deutsch).** Homematic-Geräte melden jetzt eQ-3 als
Hersteller; die Home-App zeigte bisher „Unbekannt“. Geräte der übrigen Nodes
(Schalter, Taster, Universal) melden RedMatic. Ob ein bereits gekoppelter
Controller den Hersteller nachträglich übernimmt, hängt vom Controller ab.

„Kopplungsfenster öffnen“ im Bridge-Dialog funktioniert wieder: das Fenster
geht auf, und Kopplungscode und QR-Code der Bridge werden angezeigt, solange
es offen ist – auch wenn die Bridge schon gekoppelt ist. So lässt sich ein
weiterer Controller hinzufügen (#1, gemeldet von @tsscharli – danke!).

**Release notes (English summary).** Homematic devices now report eQ-3 as
their vendor; Apple Home showed "Unknown" before. Devices of the other nodes
(switch, button, universal) report RedMatic. Whether a controller that paired
the bridge earlier takes the vendor over depends on the controller.

"Kopplungsfenster öffnen" (open pairing window) in the bridge dialog works
again: it opens the window and shows the bridge's pairing code and QR code
while it is open, also when the bridge is already paired (#1, reported by
@tsscharli - thank you!).

### Fixed

- Bridged devices carry a `VendorName` in BridgedDeviceBasicInformation:
  `eQ-3` for the **homematic** node's devices, `RedMatic` for the others.
- **bridge** dialog: "Kopplungsfenster öffnen" failed with a TypeError
  (`Cannot read properties of undefined (reading 'length')`) and showed
  nothing — the dialog did not read the answer as JSON. It now opens the
  window and shows the bridge's pairing code and QR code while the window is
  open, also when the bridge is already paired; the status line says
  "pairing window open" ([#1](https://github.com/rdmtc/RedMatic-Matter/issues/1),
  reported by @tsscharli — thank you!).

## 1.0.1 — 2026-10-29

**Release-Notes (Deutsch).** Ist bei einem Gerät nur ein Kanal für Matter
ausgewählt, erscheint er jetzt mit dem Namen des Kanals statt mit dem des
Geräts – ein Schaltaktor, von dem nur ein Kanal verwendet wird, meldet sich
also als „Gartenlicht“ und nicht mehr als „Aktor Werkstatt“. Hat der Kanal
keinen eigenen Namen (leer, seine Adresse oder einer der Vorgabenamen der
CCU wie „Aktor Werkstatt:3“), bleibt es beim Gerätenamen. Die Identität der
Geräte ändert sich nicht: Kopplungen, Räume und Automationen bleiben
erhalten. Die Bridge meldet den neuen Namen nach dem Update an die
gekoppelten Controller; ob ein Controller ihn übernimmt oder bei dem Namen
bleibt, den er beim Hinzufügen gespeichert hat, hängt vom Controller ab –
wer dort noch den alten Namen sieht, benennt das Gerät einmal von Hand um.

**Release notes (English summary).** A device with only one channel
selected for Matter is now announced with that channel's name instead of
the device's - a switch actuator with one channel in use shows up as the
light it switches. Without a name of its own (empty, its address or one of
the CCU's default names such as "Switch actuator 1:3") the channel keeps
the device's name. The endpoints' identity is unchanged, so pairings, rooms
and automations stay. The bridge reports the new name to paired controllers
after the update; whether a controller takes it over or keeps the name it
stored when the device was added depends on the controller - where the old
name stays, rename the device there once.

### Fixed

- **homematic** node: a device with a single enabled endpoint is labelled
  with its channel's name (BridgedDeviceBasicInformation `NodeLabel`); the
  device name only when the channel carries none of its own.

### Changed

- Release workflow: after the npm publish the Node-RED flow library is
  asked to pick up the new version, and it waits while the library's npm
  cache still shows the previous one.

## 1.0.0 — 2026-09-04

**Release-Notes (Deutsch).** RedMatic-Matter ist das Matter-Gegenstück zu
RedMatic-HomeKit: Homematic-Geräte einer CCU und beliebige Node-RED-Daten
erscheinen als Matter-Bridge in Apple Home, Alexa, Google Home oder Home
Assistant – ohne Cloud, ohne zusätzliche Hardware, installiert über den
Palettenmanager von RedMatic 9 (Suche nach `redmatic-matter`). Beide Pakete
laufen nebeneinander im selben Node-RED; Garagentor, Bewässerung und TV
bleiben bei RedMatic-HomeKit, weil Matter dafür keine Gerätetypen hat, die
die großen Controller darstellen. Geprüft wurde mit Apple Home und dem
matter.js-Controller des Autors auf einer OpenCCU: Koppeln per QR-Code und
über das Kopplungsfenster für einen zweiten Controller, Schalten und Dimmen
in beide Richtungen, Tasterdrücke, Batteriestand, Neustart mit erhaltenen
Kopplungen, Hinzufügen und Entfernen von Geräten ohne Neustart. Matter
braucht IPv6 im LAN und einen Controller im selben Netzsegment; RedMatic
sorgt auf der CCU3 für die nötige Link-local-Adresse. Wer ein Gerät
vermisst oder falsch abgebildet sieht: Issue mit Gerätetyp öffnen, die
generische Zuordnung lässt sich meist ohne Code erweitern.

**Release notes (English summary).** RedMatic-Matter is the Matter sibling
of RedMatic-HomeKit: Homematic devices of a CCU and arbitrary Node-RED
data appear as a Matter bridge in Apple Home, Alexa, Google Home or Home
Assistant, installed through the palette manager of RedMatic 9, running
side by side with RedMatic-HomeKit in one Node-RED. Verified with Apple
Home and the author's matter.js controller on an OpenCCU: pairing by QR
code and through the commissioning window for a second controller,
switching and dimming both ways, key presses, battery level, restart with
pairings kept, adding and removing devices without a restart. Matter needs
IPv6 on the LAN and a controller on the same segment.

Built on [matter.js](https://github.com/matter-js/matter.js) by Ingo
Fischer (Apollon77) and contributors.

### Added

- **Bridge config node** (`redmatic-matter-bridge`): one matter.js
  ServerNode with an aggregator per node, storage under
  `<userDir>/matter/<bridge id>`, QR code and manual pairing code in the
  dialog, list of paired controllers (fabrics) with per-controller removal,
  "open commissioning window" and "factory reset" buttons, IPv6 and port
  pre-flight with a plain-language error. The Matter node survives deploys;
  it starts only after every feeding node has added its endpoints.
- **switch**, **pseudobutton**, **programmable switch** (one Generic Switch
  endpoint per button with single, double and long press) and **universal**
  node (a list of Matter device types per node, `msg.topic =
<index>/<cluster>/<attribute>`, output for controller writes and
  commands).
- **homematic** node: opt-in device list with per-channel choices, Matter
  endpoints for switches, dimmers, colour lights, blinds/shutters/jalousies,
  contacts and rotary handles, motion and presence sensors (with
  illuminance), smoke, water and rain detectors, temperature/humidity/light
  sensors, CO₂ sensors, thermostats (heating; 4.5 °C = off; boost as an
  opt-in plug), door locks (HmIP-DLD/DLS, KeyMatic), keys and remotes
  (Generic Switch), battery (PowerSource, on every endpoint of the device) and reachability from the
  maintenance channel. HmIP actuators read their state from the transmitter
  channel and write to the virtual receiver; HmIP keys are declared "in
  use" so the CCU forwards their presses; HmIP multi-mode inputs follow
  their operating mode.
- Endpoint identity: `<address or node id>~<device type key>`, so the
  same channel with the same type always gets the same endpoint number and
  a changed shape gets a new identity instead of confusing the controller.
- A bare "on" sent to a dimmer is deferred 500 ms and superseded by a level
  write in that window (voice assistants send both), off and explicit
  values are immediate; only controller-originated changes are written to
  the CCU (actor context), never our own updates.
- Tests against real matter.js ServerNodes (every device type initialises,
  persistence of endpoint numbers, identity rotation, two bridges per
  process, factory reset, commands, presses), 385 device fixtures with role
  and mapping snapshots, node tests with a fake Node-RED, CI with the
  native-dependency scan.

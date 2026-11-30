/* openccu-lite's addon interfaces (task 19): alarm areas as a door lock per
   level plus an "Alarm" contact sensor, Logic variables and programs as
   plugs and sensors - the pure mapping, and the runtime against real
   ServerNodes with a fake lite-rpc that refuses like lite-addon-alarm. */

const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/matter-harness');
const {FakeCcu} = require('./helpers/fake-ccu');
const addons = require('../nodes/lib/addons');
const mapping = require('../nodes/lib/mapping');
const catalogue = require('../nodes/lib/catalogue');
const {HomematicDevice} = require('../nodes/lib/hm-device');

const {createBridge, stopAll, tick} = harness;

after(async () => {
    await stopAll();
    harness.cleanup();
});

const STATE = {DISARMED: 0, ARMING: 1, ARMED_PERIMETER: 2, ARMED_FULL: 3, ENTRY_DELAY: 4, TRIGGERED: 5};
const {locked: L, unlocked: U, notFullyLocked: N} = addons.LOCK;

/** a device of an addon interface as lite-rpc lists it: the device, :0 MAINTENANCE, :1 with the values */
function addonDevice(address, type, channelType) {
    return {
        [address]: {
            ADDRESS: address,
            TYPE: type,
            FIRMWARE: '1.1',
            VERSION: 1,
            CHILDREN: [address + ':0', address + ':1'],
        },
        [address + ':0']: {ADDRESS: address + ':0', TYPE: 'MAINTENANCE', PARENT: address, INDEX: 0},
        [address + ':1']: {ADDRESS: address + ':1', TYPE: channelType, PARENT: address, INDEX: 1},
    };
}

const AREA_VALUES = {
    STATE: {TYPE: 'ENUM', OPERATIONS: 5, VALUE_LIST: Object.keys(STATE)},
    ARM_LEVEL: {TYPE: 'INTEGER', OPERATIONS: 5, MIN: 0, MAX: 2},
    ARM: {TYPE: 'ENUM', OPERATIONS: 2, VALUE_LIST: ['DISARMED', 'PERIMETER', 'FULL']},
    ALARM: {TYPE: 'BOOL', OPERATIONS: 5},
};

/** a FakeCcu with an Alarm and a Logic interface */
function liteCcu() {
    const alarm = addonDevice('area-haus', 'ALARM-AREA', 'ALARM_AREA');
    const logic = {
        ...addonDevice('var-anwesend', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('var-urlaub', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('var-temp', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('var-zaehler', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('var-modus', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('var-text', 'LOGIC-VARIABLE', 'VARIABLE'),
        ...addonDevice('prg-abend', 'LOGIC-PROGRAM', 'PROGRAM'),
        ...addonDevice('prg-fix', 'LOGIC-PROGRAM', 'PROGRAM'),
    };
    const ccu = new FakeCcu({
        iface: 'Alarm',
        devices: alarm,
        channelNames: {
            'area-haus': 'Haus',
            'area-haus:1': 'Haus',
            'var-anwesend:1': 'Anwesenheit',
            'var-urlaub:1': 'Urlaub',
            'var-temp:1': 'Außentemperatur',
            'var-zaehler:1': 'Zähler',
            'var-modus:1': 'Modus',
            'prg-abend:1': 'Abendlicht',
            'prg-fix:1': 'Fix',
        },
        paramsets: {
            'area-haus:1': AREA_VALUES,
            'var-anwesend:1': {VALUE: {TYPE: 'BOOL', OPERATIONS: 7}},
            'var-urlaub:1': {VALUE: {TYPE: 'BOOL', OPERATIONS: 5}},
            'var-temp:1': {VALUE: {TYPE: 'FLOAT', OPERATIONS: 7, UNIT: '°C'}},
            'var-zaehler:1': {VALUE: {TYPE: 'FLOAT', OPERATIONS: 7, UNIT: 'kWh'}},
            'var-modus:1': {VALUE: {TYPE: 'ENUM', OPERATIONS: 7, VALUE_LIST: ['Normal', 'Party', 'Nacht']}},
            'var-text:1': {VALUE: {TYPE: 'STRING', OPERATIONS: 7}},
            'prg-abend:1': {
                ACTIVE: {TYPE: 'BOOL', OPERATIONS: 7},
                RUN: {TYPE: 'ACTION', OPERATIONS: 2},
                RUN_THEN: {TYPE: 'ACTION', OPERATIONS: 2},
            },
            'prg-fix:1': {
                ACTIVE: {TYPE: 'BOOL', OPERATIONS: 7},
                RUN: {TYPE: 'ACTION', OPERATIONS: 0},
                RUN_THEN: {TYPE: 'ACTION', OPERATIONS: 0},
            },
        },
    });
    ccu.metadata.devices.Logic = logic;
    ccu.enabledIfaces.push('Logic');
    ccu.ifaceStatus.Logic = true;
    return ccu;
}

const planOf = (ccu, address, options = {}) =>
    mapping.plan(ccu.metadata.devices[ccu.findIface(address)][address], ccu, ccu.findIface(address), {
        [address]: {enabled: true},
        ...options,
    });

test('lockState: locked only at its own armed level, "not fully locked" while that level is armed', () => {
    const cases = [
        // state, ARM_LEVEL, full lock, perimeter lock
        [STATE.DISARMED, 0, U, U],
        [STATE.ARMING, 2, N, U],
        [STATE.ARMING, 1, U, N],
        [STATE.ARMED_FULL, 2, L, U],
        [STATE.ARMED_PERIMETER, 1, U, L],
        [STATE.ENTRY_DELAY, 2, L, U],
        [STATE.TRIGGERED, 1, U, L],
        // without ARM_LEVEL (an alarm addon before it had one): the armed states tell
        [STATE.ARMED_FULL, undefined, L, U],
        [STATE.ARMED_PERIMETER, undefined, U, L],
        [STATE.ARMING, undefined, U, U],
        // the names are taken as well
        ['ARMING', 'FULL', N, U],
        ['DISARMED', 'FULL', U, U],
    ];
    for (const [state, level, full, perimeter] of cases) {
        assert.equal(addons.lockState(state, level, 2), full, `full ${state}/${level}`);
        assert.equal(addons.lockState(state, level, 1), perimeter, `perimeter ${state}/${level}`);
    }

    assert.equal(addons.lockState(undefined, 2, 2), null, 'nothing known yet');
    assert.equal(addons.lockState(STATE.ARMING, undefined, 2, 2), N, 'the level this bridge asked for');
    assert.equal(addons.lockState(STATE.ENTRY_DELAY, undefined, 1, 1), L, 'the last armed level');
});

test('refusal: the addon faults by reason, with the Matter status and the node status', () => {
    const fault = (faultString, faultCode = -6) => Object.assign(new Error(faultString), {faultString, faultCode});
    const sw = addons.refusal(fault('ARM of area-haus: not allowed for this source'));
    assert.equal(sw.reason, 'switch');
    assert.equal(sw.status, 'refused: lite-rpc switch off');
    assert.equal(sw.matterStatus, addons.STATUS.failure);
    const message = addons.refusalMessage(sw, 'arm (Vollschutz)', 'Haus');
    assert.match(message, /Bereiche → Haus → Scharf\/Unscharf über lite-rpc erlauben/);
    assert.match(message, /Allow arming and disarming over lite-rpc/);

    const notReady = addons.refusal(fault('ARM of area-haus: not ready: Fenster Küche (open)'));
    assert.equal(notReady.reason, 'not-ready');
    assert.equal(notReady.text, 'not ready: Fenster Küche (open)');
    assert.equal(notReady.matterStatus, addons.STATUS.invalidInState);
    assert.match(addons.refusalMessage(notReady, 'arm', 'Haus'), /Fenster Küche/);

    const armed = addons.refusal(fault('ARM of area-haus: armed at another level: disarm first'));
    assert.equal(armed.reason, 'armed');
    assert.equal(armed.status, 'refused: armed at the other level');
    assert.equal(armed.matterStatus, addons.STATUS.invalidInState);

    assert.equal(addons.refusal(fault('unknown', -2)).reason, 'unknown-area');
    assert.equal(addons.refusal(new Error('socket hang up')).reason, 'other');
});

test('matterSensorType: only units with a fitting sensor', () => {
    assert.equal(addons.matterSensorType('°C'), 'temperatureSensor');
    assert.equal(addons.matterSensorType('%'), 'humiditySensor');
    assert.equal(addons.matterSensorType('Lux'), 'lightSensor');
    assert.equal(addons.matterSensorType('hPa'), 'pressureSensor');
    assert.equal(addons.matterSensorType('kWh'), null);
    assert.equal(addons.matterSensorType(''), null);
});

test('plan: an alarm area is a Vollschutz lock, an opt-in Hüllschutz lock and an Alarm contact sensor', () => {
    const ccu = liteCcu();
    const p = planOf(ccu, 'area-haus');
    assert.equal(p.supported, true);
    assert.deepEqual(
        p.endpoints.map((e) => [e.address, e.type, e.name, e.optIn, e.enabled]),
        [
            ['area-haus:1:Full', 'doorLock', 'Haus Vollschutz', false, true],
            ['area-haus:1:Perimeter', 'doorLock', 'Haus Hüllschutz', true, false],
            ['area-haus:1:Alarm', 'contactSensor', 'Haus Alarm', false, true],
        ],
    );
    const withPerimeter = planOf(ccu, 'area-haus', {'area-haus:1:Perimeter': {enabled: true}});
    assert.equal(withPerimeter.endpoints[1].enabled, true);
    const subscribed = p.endpoints[0].subscriptions.map((s) => s.datapoint);
    assert.deepEqual(subscribed, ['Alarm.area-haus:1.STATE', 'Alarm.area-haus:1.' + addons.ARM_LEVEL]);

    // the editor lists the three rows
    const listed = catalogue.describeDevices(ccu).find((d) => d.address === 'area-haus');
    assert.deepEqual(
        listed.channels.map((c) => c.matterType),
        ['doorLock', 'doorLock', 'contactSensor'],
    );
});

test('plan: Logic variables by type and unit, programs as a run plug and an active plug', () => {
    const ccu = liteCcu();
    const only = (address, options) => planOf(ccu, address, options);

    const bool = only('var-anwesend');
    assert.deepEqual(
        bool.endpoints.map((e) => [e.address, e.type, e.name]),
        [['var-anwesend:1', 'onOffPlugInUnit', 'Anwesenheit']],
    );
    assert.deepEqual(bool.endpoints[0].dropdowns, {type: addons.BOOL_TYPES});
    assert.equal(only('var-anwesend', {'var-anwesend:1': {type: 'Contact sensor'}}).endpoints[0].type, 'contactSensor');
    assert.equal(
        only('var-anwesend', {'var-anwesend:1': {type: 'Occupancy sensor'}}).endpoints[0].type,
        'occupancySensor',
    );

    // read-only: a sensor only, a stale plug choice falls back to the contact
    const readOnly = only('var-urlaub', {'var-urlaub:1': {type: 'Plug-in unit'}});
    assert.equal(readOnly.endpoints[0].type, 'contactSensor');
    assert.deepEqual(readOnly.endpoints[0].dropdowns, {type: ['Contact sensor', 'Occupancy sensor']});

    assert.equal(only('var-temp').endpoints[0].type, 'temperatureSensor');
    const kwh = only('var-zaehler');
    assert.equal(kwh.supported, false);
    assert.match(kwh.unsupported[0].reason, /kWh/);

    const list = only('var-modus', {'var-modus:1:2': {disabled: true}});
    assert.deepEqual(
        list.endpoints.map((e) => [e.address, e.name, e.enabled]),
        [
            ['var-modus:1:0', 'Modus Normal', true],
            ['var-modus:1:1', 'Modus Party', true],
            ['var-modus:1:2', 'Modus Nacht', false],
        ],
    );

    const text = only('var-text');
    assert.equal(text.supported, false);
    assert.match(text.unsupported[0].reason, /string/);

    const prg = only('prg-abend');
    assert.deepEqual(
        prg.endpoints.map((e) => [e.address, e.name, e.optIn, e.enabled]),
        [
            ['prg-abend:1', 'Abendlicht', false, true],
            ['prg-abend:1:Active', 'Abendlicht aktiv', true, false],
        ],
    );

    // a program that takes no run: only its active plug, by default
    const fix = only('prg-fix');
    assert.deepEqual(
        fix.endpoints.map((e) => [e.address, e.enabled]),
        [['prg-fix:1:Active', true]],
    );
});

/** a bridge with one addon device of liteCcu(); methodCall answers through `answer` */
async function setup(address, {options = {}, values = {}, answer} = {}) {
    const ccu = liteCcu();
    Object.assign(ccu.values, values);
    const calls = [];
    ccu.methodCall = (iface, method, params) => {
        calls.push({iface, method, params});
        return answer ? answer(params) : Promise.resolve('');
    };

    const p = planOf(ccu, address, options);
    const bridge = createBridge();
    const notices = [];
    const logs = [];
    const hm = new HomematicDevice(p, {
        ccu,
        bridge,
        log: (level, m) => logs.push(level + ' ' + m),
        notice: (endpoint, text) => notices.push([endpoint, text]),
    });
    hm.start();
    await bridge.start();
    await tick(150);
    return {ccu, bridge, hm, calls, notices, logs, device: (id) => hm.devices.find((d) => d.spec.ownerId === id)};
}

function remoteWrite(device, cluster, attribute, value) {
    const entry = device.listeners.find((l) => l.cluster === cluster && l.attribute === attribute);
    assert.ok(entry, 'listener ' + cluster + '/' + attribute);
    entry.fn(value, {remote: true, local: false, old: undefined, context: {}});
}

test('alarm area: the locks follow STATE and ARM_LEVEL, the contact opens while triggered', async () => {
    const s = await setup('area-haus', {
        options: {'area-haus:1:Perimeter': {enabled: true}},
        values: {'Alarm.area-haus:1.STATE': {value: STATE.DISARMED}, 'Alarm.area-haus:1.ARM_LEVEL': {value: 0}},
    });
    const full = s.device('area-haus:1:Full');
    const perimeter = s.device('area-haus:1:Perimeter');
    const alarm = s.device('area-haus:1:Alarm');
    assert.equal(full.state.doorLock.lockState, U);
    assert.equal(perimeter.state.doorLock.lockState, U);
    assert.equal(alarm.state.booleanState.stateValue, true);

    // armed from elsewhere (keypad, Logic): ARMING with the level being armed
    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.ARMING);
    s.ccu.emitValue('Alarm.area-haus:1.ARM_LEVEL', 2);
    await tick(100);
    assert.equal(full.state.doorLock.lockState, N);
    assert.equal(perimeter.state.doorLock.lockState, U);

    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.ARMED_FULL);
    await tick(100);
    assert.equal(full.state.doorLock.lockState, L);

    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.TRIGGERED);
    await tick(100);
    assert.equal(full.state.doorLock.lockState, L, 'still armed while the alarm runs');
    assert.equal(alarm.state.booleanState.stateValue, false, 'open while triggered');

    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.DISARMED);
    s.ccu.emitValue('Alarm.area-haus:1.ARM_LEVEL', 0);
    await tick(100);
    assert.equal(full.state.doorLock.lockState, U);
    assert.equal(alarm.state.booleanState.stateValue, true);
    assert.equal(s.calls.length, 0, 'events never write back');
});

test('alarm area: lock arms at its level, unlock disarms, the other level is left alone', async () => {
    const s = await setup('area-haus', {
        options: {'area-haus:1:Perimeter': {enabled: true}},
        values: {'Alarm.area-haus:1.STATE': {value: STATE.DISARMED}, 'Alarm.area-haus:1.ARM_LEVEL': {value: 0}},
    });
    const full = s.device('area-haus:1:Full');
    const perimeter = s.device('area-haus:1:Perimeter');

    await full.endpoint.act((agent) => agent.doorLock.lockDoor({}));
    assert.deepEqual(s.calls, [{iface: 'Alarm', method: 'setValue', params: ['area-haus:1', 'ARM', 2]}]);
    assert.equal(full.state.doorLock.lockState, U, 'the state follows the area, not the command');

    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.ARMED_FULL);
    s.ccu.emitValue('Alarm.area-haus:1.ARM_LEVEL', 2);
    await tick(100);
    // the perimeter lock is open already: unlocking it must not disarm the full protection
    await perimeter.endpoint.act((agent) => agent.doorLock.unlockDoor({}));
    assert.equal(s.calls.length, 1);

    await full.endpoint.act((agent) => agent.doorLock.unlockDoor({}));
    assert.deepEqual(s.calls[1].params, ['area-haus:1', 'ARM', 0]);
    assert.deepEqual(s.notices.at(-1), ['area-haus:1:Full', null]);
});

test('alarm area: a refusal fails the command with a Matter status, the lock stays, the status names it', async () => {
    const {StatusResponseError} = require('@matter/main/types');
    let fault = 'ARM of area-haus: not allowed for this source';
    const s = await setup('area-haus', {
        values: {'Alarm.area-haus:1.STATE': {value: STATE.DISARMED}, 'Alarm.area-haus:1.ARM_LEVEL': {value: 0}},
        answer: () => Promise.reject(Object.assign(new Error(fault), {faultCode: -6, faultString: fault})),
    });
    const full = s.device('area-haus:1:Full');

    await assert.rejects(
        full.endpoint.act((agent) => agent.doorLock.lockDoor({})),
        (error) => error instanceof StatusResponseError && error.code === addons.STATUS.failure,
    );
    assert.equal(full.state.doorLock.lockState, U, 'attribute unchanged');
    assert.deepEqual(s.notices.at(-1), ['area-haus:1:Full', 'refused: lite-rpc switch off']);
    assert.ok(s.logs.some((l) => /^warn .*Bereiche → Haus → Scharf\/Unscharf über lite-rpc erlauben/.test(l)));

    // armed at the other level: a level change is refused, not a disarm and re-arm
    fault = 'ARM of area-haus: armed at another level: disarm first';
    s.ccu.emitValue('Alarm.area-haus:1.STATE', STATE.ARMED_PERIMETER);
    s.ccu.emitValue('Alarm.area-haus:1.ARM_LEVEL', 1);
    await tick(100);
    await assert.rejects(
        full.endpoint.act((agent) => agent.doorLock.lockDoor({})),
        (error) => error instanceof StatusResponseError && error.code === addons.STATUS.invalidInState,
    );
    assert.equal(full.state.doorLock.lockState, U);
    assert.deepEqual(s.notices.at(-1), ['area-haus:1:Full', 'refused: armed at the other level']);
    assert.deepEqual(
        s.calls.map((c) => c.params),
        [
            ['area-haus:1', 'ARM', 2],
            ['area-haus:1', 'ARM', 2],
        ],
    );
});

test('Logic: a bool plug writes VALUE, a list entry plug selects its entry and stays on', async () => {
    const bool = await setup('var-anwesend', {values: {'Logic.var-anwesend:1.VALUE': {value: true}}});
    const plug = bool.device('var-anwesend:1');
    assert.equal(plug.state.onOff.onOff, true);
    remoteWrite(plug, 'onOff', 'onOff', false);
    await tick(50);
    assert.deepEqual(bool.ccu.setCalls.at(-1), {
        iface: 'Logic',
        channel: 'var-anwesend:1',
        datapoint: 'VALUE',
        value: false,
        burst: false,
        force: false,
    });

    const list = await setup('var-modus', {values: {'Logic.var-modus:1.VALUE': {value: 1}}});
    const party = list.device('var-modus:1:1');
    const nacht = list.device('var-modus:1:2');
    assert.equal(party.state.onOff.onOff, true);
    assert.equal(nacht.state.onOff.onOff, false);
    remoteWrite(nacht, 'onOff', 'onOff', true);
    await tick(50);
    assert.equal(list.ccu.setCalls.at(-1).value, 2);
    list.ccu.emitValue('Logic.var-modus:1.VALUE', 2);
    await tick(50);
    assert.equal(nacht.state.onOff.onOff, true);
    assert.equal(party.state.onOff.onOff, false);

    // switching the selected entry off: nothing is written, the plug comes back on
    await nacht.set({onOff: {onOff: false}});
    remoteWrite(nacht, 'onOff', 'onOff', false);
    await tick(250);
    assert.equal(list.ccu.setCalls.length, 1);
    assert.equal(nacht.state.onOff.onOff, true);

    const temp = await setup('var-temp', {values: {'Logic.var-temp:1.VALUE': {value: 21.5}}});
    assert.equal(temp.device('var-temp:1').state.temperatureMeasurement.measuredValue, 2150);
});

test('Logic: a program plug runs RUN_THEN and goes off after a second; the active plug follows ACTIVE', async () => {
    const s = await setup('prg-abend', {
        options: {'prg-abend:1:Active': {enabled: true}},
        values: {'Logic.prg-abend:1.ACTIVE': {value: true}},
    });
    const run = s.device('prg-abend:1');
    const active = s.device('prg-abend:1:Active');
    assert.equal(active.state.onOff.onOff, true);

    await run.set({onOff: {onOff: true}});
    remoteWrite(run, 'onOff', 'onOff', true);
    await tick(50);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.channel, c.datapoint, c.value]),
        [['prg-abend:1', 'RUN_THEN', true]],
    );
    await tick(addons.RUN_PULSE_MS + 200);
    assert.equal(run.state.onOff.onOff, false);

    remoteWrite(active, 'onOff', 'onOff', false);
    await tick(50);
    assert.deepEqual(s.ccu.setCalls.at(-1).datapoint, 'ACTIVE');
    assert.equal(s.ccu.setCalls.at(-1).value, false);
});

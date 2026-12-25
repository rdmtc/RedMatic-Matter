/* The bridge loop against real ServerNodes: CCU events reach the endpoints,
   controller writes and commands reach the CCU with the field rules
   (deferred bare on, echo suppression, one long press per PRESS_LONG
   stream, battery and reachability). */

const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/matter-harness');
const fixtures = require('./helpers/fixtures');
const mapping = require('../nodes/lib/mapping');
const {HomematicDevice, castValue} = require('../nodes/lib/hm-device');

const {createBridge, stopAll, tick} = harness;

after(async () => {
    await stopAll();
    harness.cleanup();
});

/** a bridge with one Homematic device (all channels enabled) */
async function setup(type, {options = {}, values = {}, timing = {}, channelNames, iface} = {}) {
    const ccu = fixtures.ccuFor(type, {channelNames, values, iface});
    const address = ccu.address;
    const config = {[address]: {enabled: true}, ...options};
    const p = mapping.plan(ccu.device, ccu, ccu.enabledIfaces[0], config);
    const bridge = createBridge();
    const logs = [];
    const hm = new HomematicDevice(p, {
        ccu,
        bridge,
        log: (level, m) => logs.push(level + ' ' + m),
        // generous margins for slow CI runners; the PDT test checks the deferral window against deferOn
        timing: {deferOn: 300, longPressGap: 600, ...timing},
    });
    hm.start();
    await bridge.start();
    await tick(150);
    return {
        ccu,
        bridge,
        hm,
        plan: p,
        address,
        logs,
        device: (index) => hm.devices.find((d) => d.spec.ownerId === address + ':' + index),
    };
}

/** simulate a controller write: run the change listener with a remote context */
function remoteWrite(device, cluster, attribute, value) {
    const entry = device.listeners.find((l) => l.cluster === cluster && l.attribute === attribute);
    assert.ok(entry, 'listener ' + cluster + '/' + attribute);
    entry.fn(value, {remote: true, local: false, old: undefined, context: {}});
}

test('HmIP-PSM: transmitter state feeds the plug, controller writes go to the receiver', async () => {
    const s = await setup('HmIP-PSM');
    const plug = s.device(3);
    assert.equal(plug.typeKey, 'onOffPlugInUnit');
    assert.equal(s.hm.devices.length, 1, 'keys on actuators and virtual receivers are opt-in');
    assert.equal(plug.state.bridgedDeviceBasicInformation.nodeLabel, s.ccu.device.TYPE + ' 3', 'the channel name');
    assert.equal(plug.state.bridgedDeviceBasicInformation.productName, s.ccu.device.TYPE);
    assert.equal(plug.state.bridgedDeviceBasicInformation.vendorName, 'eQ-3');
    assert.equal(plug.spec.volatile, true, 'the CCU values are not persisted');

    s.ccu.emitValue(`HmIP-RF.${s.address}:2.STATE`, true);
    await tick(150);
    assert.equal(plug.state.onOff.onOff, true);
    assert.equal(s.ccu.setCalls.length, 0, 'CCU events never write back');

    remoteWrite(plug, 'onOff', 'onOff', false);
    await tick(150);
    assert.deepEqual(s.ccu.setCalls, [
        {iface: 'HmIP-RF', channel: s.address + ':3', datapoint: 'STATE', value: false, burst: false, force: false},
    ]);

    s.ccu.emitValue(`HmIP-RF.${s.address}:0.UNREACH`, true);
    await tick(150);
    assert.equal(plug.state.bridgedDeviceBasicInformation.reachable, false);
});

test('HmIP-PDT: a bare on is deferred and cancelled by a level write; off is immediate', async () => {
    const s = await setup('HmIP-PDT');
    const dimmer = s.hm.devices.find((d) => d.typeKey === 'dimmableLight');
    assert.ok(dimmer);
    // the PDT's transmitter is channel 2, its receivers 3..5 (real fixture)
    const levelDp = `HmIP-RF.${s.address}:2.LEVEL`;
    assert.ok(
        s.ccu.subscriptions.some((x) => x.filter.datapointName === levelDp),
        'state is read from the transmitter',
    );
    s.ccu.emitValue(levelDp, 0.4);
    await tick(150);
    assert.equal(dimmer.state.onOff.onOff, true);
    assert.equal(dimmer.state.levelControl.currentLevel, 102);
    s.ccu.emitValue(levelDp, 0);
    await tick(150);
    assert.equal(dimmer.state.onOff.onOff, false);

    // on + level within the window: one LEVEL write
    remoteWrite(dimmer, 'onOff', 'onOff', true);
    remoteWrite(dimmer, 'levelControl', 'currentLevel', 254);
    await tick(500);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.channel, c.datapoint, c.value]),
        [[s.address + ':3', 'LEVEL', 1]],
        'written to the first virtual receiver',
    );

    // bare on: the last level is restored after the window
    s.ccu.setCalls.length = 0;
    remoteWrite(dimmer, 'onOff', 'onOff', true);
    await tick(50);
    assert.equal(s.ccu.setCalls.length, 0, 'not yet');
    await tick(500);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.datapoint, c.value]),
        [['LEVEL', 1]],
    );

    // off is immediate
    s.ccu.setCalls.length = 0;
    remoteWrite(dimmer, 'onOff', 'onOff', false);
    await tick(20);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.datapoint, c.value]),
        [['LEVEL', 0]],
    );
});

test('HmIP-BROLL: positions are mirrored, stop and go-to commands reach the CCU', async () => {
    const s = await setup('HmIP-BROLL');
    const cover = s.hm.devices.find((d) => d.typeKey === 'windowCovering');
    s.ccu.emitValue(`HmIP-RF.${s.address}:3.LEVEL`, 0.2);
    await tick(150);
    assert.equal(cover.state.windowCovering.currentPositionLiftPercent100ths, 8000);

    await cover.endpoint.act((agent) => agent.windowCovering.goToLiftPercentage({liftPercent100thsValue: 5000}));
    await cover.endpoint.act((agent) => agent.windowCovering.stopMotion());
    await tick(150);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.channel, c.datapoint, c.value]),
        [
            [s.address + ':4', 'LEVEL', 0.5],
            [s.address + ':4', 'STOP', true],
        ],
    );
});

test('HmIP-SWDO: contact with battery and voltage', async () => {
    const s = await setup('HmIP-SWDO', {channelNames: {}});
    const contact = s.hm.devices[0];
    assert.equal(contact.typeKey, 'contactSensor+battery');
    s.ccu.emitValue(`HmIP-RF.${s.address}:1.STATE`, 1);
    s.ccu.emitValue(`HmIP-RF.${s.address}:0.LOW_BAT`, false);
    s.ccu.emitValue(`HmIP-RF.${s.address}:0.OPERATING_VOLTAGE`, 1.4);
    await tick(150);
    assert.equal(contact.state.booleanState.stateValue, false, 'open');
    assert.equal(contact.state.powerSource.batChargeLevel, 0);
    assert.equal(contact.state.powerSource.batPercentRemaining, 160);
    s.ccu.emitValue(`HmIP-RF.${s.address}:0.LOW_BAT`, true);
    await tick(150);
    assert.equal(contact.state.powerSource.batChargeLevel, 2);
});

test('HmIP-WRC2: a PRESS_LONG stream is one long press, PRESS_SHORT a short press, usage is reported', async () => {
    const s = await setup('HmIP-WRC2', {timing: {pressTime: 20}});
    assert.equal(s.hm.devices.length, 2);
    const button = s.device(1);
    const events = [];
    for (const name of ['initialPress', 'shortRelease', 'longPress', 'longRelease', 'multiPressComplete']) {
        button.endpoint.events.switch[name].on(() => events.push(name));
    }

    const fire = (dp) => {
        for (const sub of s.ccu.subscriptions.filter((x) => x.filter.datapointName === dp)) {
            sub.callback({datapointName: dp, value: true});
        }
    };

    fire(`HmIP-RF.${s.address}:1.PRESS_SHORT`);
    await tick(1200);
    assert.deepEqual(events.splice(0), ['initialPress', 'shortRelease', 'multiPressComplete']);

    // a held key: PRESS_LONG every ~200 ms, then PRESS_LONG_RELEASE (longPressDelay of the endpoint is 300 ms)
    fire(`HmIP-RF.${s.address}:1.PRESS_LONG`);
    await tick(200);
    fire(`HmIP-RF.${s.address}:1.PRESS_LONG`);
    await tick(200);
    fire(`HmIP-RF.${s.address}:1.PRESS_LONG`);
    await tick(400);
    fire(`HmIP-RF.${s.address}:1.PRESS_LONG_RELEASE`);
    await tick(400);
    assert.deepEqual(events.splice(0), ['initialPress', 'longPress', 'longRelease']);

    const usage = s.ccu.setCalls.filter((c) => c.method === 'reportValueUsage').map((c) => c.params.join(' '));
    assert.deepEqual(usage, [
        `${s.address}:1 PRESS_SHORT 1`,
        `${s.address}:1 PRESS_LONG 1`,
        `${s.address}:2 PRESS_SHORT 1`,
        `${s.address}:2 PRESS_LONG 1`,
    ]);
});

test('HmIP-eTRV-2: thermostat with battery, setpoint writes', async () => {
    const s = await setup('HmIP-eTRV-2');
    const thermostat = s.hm.devices[0];
    s.ccu.emitValue(`HmIP-RF.${s.address}:1.ACTUAL_TEMPERATURE`, 20.3);
    s.ccu.emitValue(`HmIP-RF.${s.address}:1.SET_POINT_TEMPERATURE`, 22);
    await tick(150);
    assert.equal(thermostat.state.thermostat.localTemperature, 2030);
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2200);
    assert.equal(thermostat.state.thermostat.systemMode, 4);
    remoteWrite(thermostat, 'thermostat', 'occupiedHeatingSetpoint', 1950);
    remoteWrite(thermostat, 'thermostat', 'systemMode', 0);
    await tick(150);
    assert.deepEqual(
        s.ccu.setCalls.map((c) => [c.datapoint, c.value]),
        [
            ['SET_POINT_TEMPERATURE', 19.5],
            ['SET_POINT_TEMPERATURE', 4.5],
        ],
    );
});

test('HM-CC-VG-1 (virtual heating group): start values come from the cache, nothing is read from the CCU', async () => {
    const dp = (channel, datapoint) => `VirtualDevices.INT0000001:${channel}.${datapoint}`;
    const s = await setup('HM-CC-VG-1', {
        iface: 'VirtualDevices',
        // the connection's cache, with the groups interface's untyped strings
        values: {
            [dp(1, 'SET_TEMPERATURE')]: {value: '22.0', ts: 1000},
            [dp(1, 'ACTUAL_TEMPERATURE')]: {value: '19.5', ts: 1000},
            [dp(1, 'ACTUAL_HUMIDITY')]: {value: '45.0', ts: 1000},
            [dp(0, 'LOWBAT')]: {value: 'false', ts: 1000},
            [dp(0, 'UNREACH')]: {value: 'false', ts: 1000},
            [dp(2, 'STATE')]: {value: 'false', ts: 1000},
        },
    });
    const thermostat = s.device(1);
    const contact = s.device(2);
    assert.deepEqual(s.ccu.reads, [], 'no getParamset, no getValue: a read can cost radio traffic');
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2200, 'the cached setpoint');
    assert.equal(thermostat.state.thermostat.localTemperature, 1950);
    assert.equal(thermostat.state.powerSource.batReplacementNeeded, false, '"false" is not a low battery');
    assert.equal(thermostat.state.bridgedDeviceBasicInformation.reachable, true);
    assert.equal(contact.state.booleanState.stateValue, true, '"false" = closed');

    // events with the same strings are cast as well
    s.ccu.emitValue(dp(0, 'LOWBAT'), 'true');
    s.ccu.emitValue(dp(1, 'SET_TEMPERATURE'), '19.0');
    await tick(150);
    assert.equal(thermostat.state.powerSource.batReplacementNeeded, true);
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 1900);
    assert.deepEqual(s.ccu.reads, []);
});

test('no device type reads the CCU at start: the values are the cached ones', async () => {
    for (const type of ['HmIP-PSM', 'HmIP-PDT', 'HmIP-BROLL', 'HmIP-SWDO', 'HmIP-WRC2', 'HmIP-eTRV-2']) {
        const s = await setup(type);
        assert.deepEqual(s.ccu.reads, [], type);
        assert.deepEqual(
            s.ccu.setCalls.filter((c) => c.method && c.method !== 'reportValueUsage'),
            [],
            type + ': no other call to the interface either',
        );
        await s.hm.remove();
    }

    const address = fixtures.load('HmIP-eTRV-2').device[0].ADDRESS;
    const s = await setup('HmIP-eTRV-2', {
        values: {
            [`HmIP-RF.${address}:1.SET_POINT_TEMPERATURE`]: {value: 18, ts: 1000},
            [`HmIP-RF.${address}:1.ACTUAL_TEMPERATURE`]: {value: 19, ts: 1000},
        },
    });
    assert.equal(s.hm.devices[0].state.thermostat.occupiedHeatingSetpoint, 1800);
    assert.equal(s.hm.devices[0].state.thermostat.localTemperature, 1900);
    assert.deepEqual(s.ccu.reads, []);
});

test('a cached value does not overwrite what an event brought, unless it is newer than the event', async () => {
    const s = await setup('HmIP-eTRV-2');
    const thermostat = s.hm.devices[0];
    const setpoint = `HmIP-RF.${s.address}:1.SET_POINT_TEMPERATURE`;
    const actual = `HmIP-RF.${s.address}:1.ACTUAL_TEMPERATURE`;
    s.ccu.emitValue(setpoint, 23);
    // the connection's picture arrives after the event (ReGa getValues, the state store at connect)
    s.ccu.deliverCached(setpoint, {value: 18, ts: Date.now() - 60000});
    s.ccu.deliverCached(actual, {value: 19, ts: Date.now() - 60000});
    await tick(150);
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2300, 'the event is newer than the picture');
    assert.equal(thermostat.state.thermostat.localTemperature, 1900, 'the picture fills what no event brought');

    // a picture after a reconnect, with a value newer than the event
    s.ccu.deliverCached(setpoint, {value: 21, ts: Date.now() + 60000});
    await tick(150);
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2100);
    assert.deepEqual(s.ccu.reads, []);
});

test('castValue: strings by paramset type, everything else untouched', () => {
    assert.equal(castValue('BOOL', 'false'), false);
    assert.equal(castValue('BOOL', 'true'), true);
    assert.equal(castValue('ACTION', '1'), true);
    assert.equal(castValue('FLOAT', '20.5'), 20.5);
    assert.equal(castValue('INTEGER', ' 3 '), 3);
    assert.equal(castValue('ENUM', '2'), 2);
    assert.equal(castValue('FLOAT', 'abc'), 'abc');
    assert.equal(castValue('STRING', '1'), '1');
    assert.equal(castValue(null, 'false'), 'false');
    assert.equal(castValue('BOOL', false), false);
    assert.equal(castValue('FLOAT', 21), 21);
});

test('stop() unsubscribes and detaches, remove() deletes the endpoints', async () => {
    const s = await setup('HmIP-SWDO');
    assert.ok(s.ccu.subscriptions.length > 0);
    s.hm.stop();
    assert.equal(s.ccu.subscriptions.length, 0);
    assert.equal(s.bridge.devices.size, 1, 'endpoint stays for a redeploy');
    await s.hm.remove({erase: true});
    assert.equal(s.bridge.devices.size, 0);
});

test('one enabled channel of a multi-channel actor is announced with the channel name', async () => {
    const address = fixtures.ccuFor('HM-LC-Sw2-FM').address;
    const s = await setup('HM-LC-Sw2-FM', {
        options: {[address + ':2']: {disabled: true}},
        channelNames: {[address]: 'Aktor Werkstatt', [address + ':1']: 'Gartenlicht'},
    });
    assert.equal(s.hm.devices.length, 1);
    const plug = s.device(1);
    assert.equal(plug.state.bridgedDeviceBasicInformation.nodeLabel, 'Gartenlicht');
    assert.equal(plug.state.bridgedDeviceBasicInformation.serialNumber, address + ':1', 'identity unchanged');

    const unnamed = await setup('HM-LC-Sw2-FM', {
        options: {[address + ':2']: {disabled: true}},
        channelNames: {[address]: 'Aktor Werkstatt', [address + ':1']: 'Aktor Werkstatt:1'},
    });
    assert.equal(unnamed.device(1).state.bridgedDeviceBasicInformation.nodeLabel, 'Aktor Werkstatt');
});

for (const [type, index] of [
    ['HM-CC-RT-DN', 4],
    ['HM-CC-RT-DN-BoM', 4],
    ['HM-TC-IT-WM-W-EU', 2],
    ['HM-CC-VG-1', 1],
]) {
    test(`${type}: the setpoint is SET_TEMPERATURE, read and written`, async () => {
        const s = await setup(type);
        const thermostat = s.device(index);
        assert.equal(thermostat.typeKey.split('+')[0], 'thermostat');
        const prefix = `${s.plan.iface}.${s.address}:${index}.`;
        const watched = s.ccu.subscriptions.map((sub) => sub.filter.datapointName);
        assert.ok(watched.includes(prefix + 'SET_TEMPERATURE'), 'subscribed to SET_TEMPERATURE');
        assert.ok(!watched.some((name) => /\.(undefined|null)$/.test(name)), 'no unresolved subscriptions');
        s.ccu.emitValue(prefix + 'ACTUAL_TEMPERATURE', 20.5);
        s.ccu.emitValue(prefix + 'SET_TEMPERATURE', 21);
        await tick(150);
        assert.equal(thermostat.state.thermostat.localTemperature, 2050);
        assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2100);
        assert.equal(thermostat.state.thermostat.systemMode, 4);
        remoteWrite(thermostat, 'thermostat', 'occupiedHeatingSetpoint', 2200);
        remoteWrite(thermostat, 'thermostat', 'systemMode', 0);
        await tick(150);
        assert.deepEqual(
            s.ccu.setCalls.filter((c) => c.method !== 'reportValueUsage').map((c) => [c.channel, c.datapoint, c.value]),
            [
                [`${s.address}:${index}`, 'SET_TEMPERATURE', 22],
                [`${s.address}:${index}`, 'SET_TEMPERATURE', 4.5],
            ],
        );
    });
}

test('a write without a resolved datapoint is skipped and logged once', async () => {
    const s = await setup('HmIP-eTRV-2');
    s.hm.writeAll([
        {address: s.address + ':1', datapoint: undefined, value: 21},
        {address: s.address + ':1', datapoint: null, value: 22},
    ]);
    await tick(50);
    assert.deepEqual(
        s.ccu.setCalls.filter((c) => c.method !== 'reportValueUsage'),
        [],
        'no setValue with a null datapoint',
    );
    assert.equal(s.logs.filter((l) => l.includes('no datapoint to write')).length, 1);
});

test('HM-LC-RGBW-WM: after white, a colour from the controller is written as one COLOR in either order (#163)', async () => {
    const s = await setup('HM-LC-RGBW-WM');
    const light = s.device(1);
    assert.equal(light.typeKey, 'extendedColorLight');
    assert.equal(s.hm.devices.length, 1);
    const colorDp = `BidCos-RF.${s.address}:2.COLOR`;
    const colors = () => s.ccu.setCalls.filter((c) => c.datapoint === 'COLOR').map((c) => [c.channel, c.value]);

    s.ccu.emitValue(`BidCos-RF.${s.address}:1.LEVEL`, 1);
    s.ccu.emitValue(colorDp, 30);
    await tick(150);
    assert.equal(light.state.colorControl.currentSaturation, 254);
    s.ccu.emitValue(colorDp, 200);
    await tick(150);
    assert.equal(light.state.colorControl.currentSaturation, 0, 'white');
    assert.equal(light.state.colorControl.currentHue, 38, 'the last real hue stays');
    assert.equal(s.ccu.setCalls.length, 0, 'CCU events never write back');

    // hue then saturation (green, 120°)
    remoteWrite(light, 'colorControl', 'currentHue', 85);
    remoteWrite(light, 'colorControl', 'currentSaturation', 254);
    await tick(500);
    assert.deepEqual(colors(), [[s.address + ':2', 67]], 'one write, the colour and not 200');

    // white again, then saturation then hue (blue, 240°)
    s.ccu.setCalls.length = 0;
    s.ccu.emitValue(colorDp, 200);
    await tick(150);
    remoteWrite(light, 'colorControl', 'currentSaturation', 254);
    remoteWrite(light, 'colorControl', 'currentHue', 169);
    await tick(500);
    assert.deepEqual(colors(), [[s.address + ':2', 132]]);

    // white from the controller
    s.ccu.setCalls.length = 0;
    remoteWrite(light, 'colorControl', 'currentSaturation', 0);
    await tick(500);
    assert.deepEqual(colors(), [[s.address + ':2', 200]]);
});

test('HM-LC-RGBW-WM: moveToHueAndSaturation after white is one COLOR write of that colour', async () => {
    const s = await setup('HM-LC-RGBW-WM');
    const light = s.device(1);
    // colour commands are ignored while the light is off (Matter's executeIfOff)
    s.ccu.emitValue(`BidCos-RF.${s.address}:1.LEVEL`, 1);
    s.ccu.emitValue(`BidCos-RF.${s.address}:2.COLOR`, 200);
    await tick(150);

    // the command runs on the real endpoint; its attribute changes are replayed
    // as a controller's (a test cannot open a remote session), in matter.js's order
    const changes = [];
    const events = light.endpoint.events.colorControl;
    const onHue = (value) => changes.push(['currentHue', value]);
    const onSaturation = (value) => changes.push(['currentSaturation', value]);
    events.currentHue$Changed.on(onHue);
    events.currentSaturation$Changed.on(onSaturation);
    await light.endpoint.act((agent) =>
        agent.colorControl.moveToHueAndSaturation({
            hue: 85,
            saturation: 254,
            transitionTime: 0,
            optionsMask: {},
            optionsOverride: {},
        }),
    );
    events.currentHue$Changed.off(onHue);
    events.currentSaturation$Changed.off(onSaturation);
    assert.deepEqual(changes.map(([attribute]) => attribute).sort(), ['currentHue', 'currentSaturation']);
    for (const [attribute, value] of changes) {
        remoteWrite(light, 'colorControl', attribute, value);
    }

    await tick(500);
    assert.deepEqual(
        s.ccu.setCalls.filter((c) => c.datapoint === 'COLOR').map((c) => [c.channel, c.value]),
        [[s.address + ':2', 67]],
    );
});

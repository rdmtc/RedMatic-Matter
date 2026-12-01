/* Fewer flash writes (ROADMAP task 20): the operational-hours counter is
   stored hourly, the CASE resumption records hourly and when the node goes
   offline, and the bridged states of volatile endpoints not at all. */

const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./helpers/matter-harness');
const persistence = require('../nodes/lib/persistence');

const {createBridge, stopAll, tick} = harness;

after(async () => {
    await stopAll();
    harness.cleanup();
});

/** the storage files of a bridge whose name contains `part` */
function stored(bridge, part) {
    const dir = path.join(harness.storageRoot, bridge.id);
    return fs.readdirSync(dir).filter((f) => f.includes(part) && !f.endsWith('.tmp'));
}

function read(bridge, file) {
    return fs.readFileSync(path.join(harness.storageRoot, bridge.id, file), 'utf8');
}

test('the operational-hours counter runs on an hourly timer and is stored when the node stops', async () => {
    const bridge = createBridge();
    bridge.device({ownerId: 'OPH0000001:1', type: 'onOffPlugInUnit', label: 'Plug'});
    await bridge.start();
    await tick(50);

    const internal = bridge.server.behaviors.internalsOf(persistence.OperationalHoursServer);
    assert.equal(internal.lastTotalOperationalHoursTimer.interval, 60 * 60 * 1000, 'hourly, not every 5 minutes');
    assert.equal(internal.lastTotalOperationalHoursTimer.isRunning, true);
    const attribute = bridge.server.state.generalDiagnostics.totalOperationalHours;
    assert.equal(typeof attribute, 'number', 'the attribute is still computed on read');

    await tick(30);
    await bridge.stop();
    assert.equal(internal.lastTotalOperationalHoursTimer.isRunning, false, 'the base class stops the timer');
    const counter = Number(JSON.parse(read(bridge, 'root.generalDiagnostics.totalOperationalHoursCounter')));
    assert.ok(counter > 0, 'the counter is stored when the node goes offline: ' + counter);
});

test('the hourly update adds the time since the last update to the counter', async () => {
    const bridge = createBridge();
    bridge.device({ownerId: 'OPH0000002:1', type: 'onOffPlugInUnit', label: 'Plug'});
    await bridge.start();
    const internal = bridge.server.behaviors.internalsOf(persistence.OperationalHoursServer);
    internal.lastTotalOperationalHoursCounterUpdateTime -= 2 * 60 * 60 * 1000;
    const before = bridge.server.state.generalDiagnostics.totalOperationalHoursCounter;
    internal.lastTotalOperationalHoursTimer.callback(); // the reaction runs asynchronously, under the lock
    await tick(100);
    const after = bridge.server.state.generalDiagnostics.totalOperationalHoursCounter;
    assert.ok(after - before >= 2 * 60 * 60 * 1000, 'two hours added: ' + (after - before));
    assert.equal(bridge.server.state.generalDiagnostics.totalOperationalHours, 2);
});

test('resumption records stay in memory until the node goes offline; other session keys are stored at once', async () => {
    const bridge = createBridge();
    bridge.device({ownerId: 'RES0000001:1', type: 'onOffPlugInUnit', label: 'Plug'});
    await bridge.start();
    const {SessionManager} = bridge.lib.protocol;
    const storage = bridge.server.env.get(SessionManager).context.storage;

    await storage.set('resumptionRecords', [{nodeId: 7}]);
    await storage.set('resumptionRecords', [{nodeId: 8}]);
    await tick(20);
    assert.deepEqual(stored(bridge, 'sessions.resumptionRecords'), [], 'not written yet');
    assert.equal(bridge.resumption.pending, true);

    await storage.set('groupDataCounter', 42);
    await tick(20);
    assert.equal(read(bridge, 'sessions.groupDataCounter'), '42', 'other keys pass through');

    await bridge.stop();
    assert.deepEqual(JSON.parse(read(bridge, 'sessions.resumptionRecords')), [{nodeId: 8}], 'the last value');
});

test('deferResumptionRecords stores on its timer and on going offline, once per change', async () => {
    const writes = [];
    const offline = [];
    const storage = {
        set: async (key, value) => {
            writes.push([key, value]);
        },
    };
    const SessionManager = class {};
    const server = {
        env: {get: (type) => (type === SessionManager ? {context: {storage}} : undefined)},
        lifecycle: {goingOffline: {on: (fn) => offline.push(fn)}},
    };
    const deferred = persistence.deferResumptionRecords(server, SessionManager, {interval: 30});
    await storage.set('resumptionRecords', ['a']);
    await storage.set('resumptionRecords', ['b']);
    await storage.set('fabrics', 1);
    assert.deepEqual(writes, [['fabrics', 1]]);

    await tick(80);
    assert.deepEqual(
        writes,
        [
            ['fabrics', 1],
            ['resumptionRecords', ['b']],
        ],
        'one write on the timer',
    );

    await storage.set('resumptionRecords', ['c']);
    await offline[0]();
    await offline[0]();
    assert.deepEqual(writes.at(-1), ['resumptionRecords', ['c']]);
    assert.equal(writes.length, 3, 'nothing pending, nothing written');
    deferred.stop();

    const errors = [];
    const failing = persistence.deferResumptionRecords(
        {
            env: {get: () => ({context: {storage: {set: () => Promise.reject(new Error('closed'))}}})},
            lifecycle: {goingOffline: {on: () => {}}},
        },
        SessionManager,
        {onError: (error) => errors.push(error.message)},
    );
    failing.stop();
    await failing.flush();
    assert.deepEqual(errors, [], 'nothing pending');
});

test('a volatile endpoint keeps its states in memory; a plain one stores them', async () => {
    const bridge = createBridge();
    const volatile = bridge.device({ownerId: 'VOL0000001:1', type: 'onOffPlugInUnit', label: 'CCU', volatile: true});
    const plain = bridge.device({ownerId: 'VOL0000002:1', type: 'onOffPlugInUnit', label: 'Flow'});
    const thermostat = bridge.device({ownerId: 'VOL0000003:1', type: 'thermostat', label: 'Heating', volatile: true});
    await bridge.start();

    await volatile.set({onOff: {onOff: true}});
    await plain.set({onOff: {onOff: true}});
    await thermostat.set({thermostat: {occupiedHeatingSetpoint: 2150}});
    await volatile.setLabel('CCU renamed');
    await tick(50);
    assert.equal(volatile.state.onOff.onOff, true);
    assert.equal(thermostat.state.thermostat.occupiedHeatingSetpoint, 2150);
    assert.deepEqual(
        stored(bridge, 'VOL0000001').filter((f) => f.includes('.onOff.')),
        [],
        'no onOff file',
    );
    assert.deepEqual(
        stored(bridge, 'VOL0000003').filter((f) => f.includes('.thermostat.')),
        [],
        'no thermostat file',
    );
    assert.equal(
        stored(bridge, 'VOL0000002').filter((f) => f.endsWith('.onOff.onOff')).length,
        1,
        'the plain one is stored',
    );
    assert.ok(
        stored(bridge, 'VOL0000001').some((f) => f.endsWith('.__number__')),
        'the endpoint number is stored as before',
    );
    assert.ok(
        stored(bridge, 'VOL0000001').some((f) => f.includes('.bridgedDeviceBasicInformation.')),
        'the basic information stays persistent',
    );
});

test('switching an endpoint to volatile keeps its number and the current state wins over a stored one', async () => {
    const id = 'vol-switch-' + harness.nextPort();
    const port = harness.nextPort();
    const first = createBridge({id, port});
    const plug = first.device({ownerId: 'VOL0000009:1', type: 'onOffPlugInUnit', label: 'Plug'});
    first.device({ownerId: 'VOL0000010:1', type: 'onOffPlugInUnit', label: 'Other'});
    await first.start();
    await plug.set({onOff: {onOff: true}});
    const number = plug.number;
    await first.stop();
    assert.equal(stored(first, 'VOL0000009').filter((f) => f.endsWith('.onOff.onOff')).length, 1, 'stored before');

    const second = createBridge({id, port});
    second.device({ownerId: 'VOL0000010:1', type: 'onOffPlugInUnit', label: 'Other'});
    const again = second.device({
        ownerId: 'VOL0000009:1',
        type: 'onOffPlugInUnit',
        label: 'Plug',
        volatile: true,
        state: {onOff: {onOff: false}},
    });
    await second.start();
    assert.equal(again.number, number, 'the same endpoint number');
    assert.equal(again.state.onOff.onOff, false, 'the source state, not the stored value');
    await again.set({onOff: {onOff: true}});
    await again.set({onOff: {onOff: false}});
    await tick(50);
    assert.equal(
        read(
            second,
            stored(second, 'VOL0000009').find((f) => f.endsWith('.onOff.onOff')),
        ),
        'true',
        'untouched',
    );
});

test('volatileType keeps the behaviour ids and caches its types', () => {
    harness.matter.load({});
    const devices = require('../nodes/lib/devices');
    const built = devices.build('thermostat', {battery: true});
    const type = persistence.volatileType(built.type);
    assert.equal(persistence.volatileType(built.type), type, 'cached');
    assert.deepEqual(Object.keys(type.behaviors).sort(), Object.keys(built.type.behaviors).sort());
    for (const [id, behavior] of Object.entries(type.behaviors)) {
        const persistent = behavior.supervisor.persistentKeys();
        if (persistence.PERSISTENT.has(id)) {
            assert.equal(behavior, built.type.behaviors[id], id + ' unchanged');
        } else {
            assert.equal(persistent.size, 0, id + ' has no persistent fields');
            assert.ok(behavior.prototype instanceof built.type.behaviors[id], id + ' derives from the original');
        }
    }

    assert.ok(built.type.behaviors.thermostat.supervisor.persistentKeys().size > 0, 'the original still persists');
});

test('persist() stores the pending resumption records and the counter, the node stays online', async () => {
    const bridge = createBridge();
    bridge.device({ownerId: 'PER0000001:1', type: 'onOffPlugInUnit', label: 'Plug'});
    await bridge.start();
    const storage = bridge.server.env.get(bridge.lib.protocol.SessionManager).context.storage;
    await storage.set('resumptionRecords', [{nodeId: 9}]);
    await tick(30);
    assert.deepEqual(stored(bridge, 'sessions.resumptionRecords'), []);
    assert.deepEqual(stored(bridge, 'totalOperationalHoursCounter'), []);

    await bridge.persist();
    await tick(30);
    assert.deepEqual(JSON.parse(read(bridge, 'sessions.resumptionRecords')), [{nodeId: 9}]);
    assert.ok(Number(read(bridge, 'root.generalDiagnostics.totalOperationalHoursCounter')) > 0, 'the counter');
    assert.equal(bridge.state, 'online');
    assert.equal(bridge.resumption.pending, false);
});

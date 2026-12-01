/* Fewer flash writes (ROADMAP task 20): the operational-hours counter is
   stored hourly, the CASE resumption records hourly and when the node goes
   offline. */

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

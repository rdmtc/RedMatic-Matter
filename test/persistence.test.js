/* Fewer flash writes (ROADMAP task 20): the operational-hours counter is
   stored hourly. */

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

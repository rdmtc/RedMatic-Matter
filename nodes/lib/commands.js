/* Command hooks (ROADMAP task 7, `commands.js`): the clusters Matter drives
   by command rather than by attribute write get behaviour subclasses whose
   command handlers notify the endpoint's handler before matter.js' default
   implementation runs. Attribute-driven clusters (OnOff, LevelControl,
   ColorControl, FanControl, Thermostat setpoints) need no hook: a remote
   command changes the attribute and the `$Changed` event carries the actor
   context.

   Handlers are registered per matter.js Endpoint (`setHandler(endpoint,
   fn)`); `fn(command, request)` where command is `<cluster>/<name>`, e.g.
   `doorLock/lockDoor`, `windowCovering/stopMotion`, `identify/identify`.

   Every override acquires the behaviour's state lock asynchronously first
   (the pattern matter.js' own behaviours use): the default command
   implementations write state synchronously and throw "Cannot lock ...
   synchronously" when a `set()` of ours — a CCU event a few milliseconds
   earlier — still holds the lock.

   A handler that returns a promise owns the command (an alarm area's lock,
   task 19): the override waits for it instead of running matter.js' default,
   which would set the lock state at once, and a rejection answers the
   controller with a Matter status error (the attribute stays as it was). */

const {DoorLockServer: BaseDoorLockServer} = require('@matter/main/behaviors/door-lock');
const {WindowCoveringServer: BaseWindowCoveringServer} = require('@matter/main/behaviors/window-covering');
const {ThermostatServer: BaseThermostatServer} = require('@matter/main/behaviors/thermostat');
const {IdentifyServer: BaseIdentifyServer} = require('@matter/main/behaviors/identify');
const {StatusResponseError, StatusCode} = require('@matter/main/types');

const handlers = new WeakMap();

function setHandler(endpoint, fn) {
    if (fn) {
        handlers.set(endpoint, fn);
    } else {
        handlers.delete(endpoint);
    }
}

function notify(behavior, command, request) {
    const fn = handlers.get(behavior.endpoint);
    if (fn) {
        try {
            return fn(command, request === undefined ? {} : request, behavior.context);
        } catch (error) {
            // a failing handler must not break the Matter transaction
            console.error('redmatic-matter command handler failed: ' + error.message);
        }
    }

    return undefined;
}

/**
 * Notify the handler; true when it took the command over (returned a
 * promise) and that promise resolved. A rejection becomes the controller's
 * answer: a StatusResponseError with the error's `matterStatus` (FAILURE
 * when it has none).
 */
async function handled(behavior, command, request) {
    const result = notify(behavior, command, request);
    if (!result || typeof result.then !== 'function') {
        return false;
    }

    try {
        await result;
    } catch (error) {
        throw new StatusResponseError(error.message, error.matterStatus || StatusCode.Failure);
    }

    return true;
}

/** wait for the state lock instead of letting the default implementation fail synchronously */
async function lock(behavior) {
    const {transaction} = behavior.context;
    await transaction.addResources(behavior);
    await transaction.begin();
}

class DoorLockServer extends BaseDoorLockServer.with() {
    async lockDoor(request) {
        if (await handled(this, 'doorLock/lockDoor', request)) {
            return undefined;
        }

        await lock(this);
        return super.lockDoor(request);
    }

    async unlockDoor(request) {
        if (await handled(this, 'doorLock/unlockDoor', request)) {
            return undefined;
        }

        await lock(this);
        return super.unlockDoor(request);
    }
}

function windowCoveringServer(...features) {
    return class WindowCoveringServer extends BaseWindowCoveringServer.with(...features) {
        async upOrOpen() {
            notify(this, 'windowCovering/upOrOpen');
            await lock(this);
            return super.upOrOpen();
        }

        async downOrClose() {
            notify(this, 'windowCovering/downOrClose');
            await lock(this);
            return super.downOrClose();
        }

        async stopMotion() {
            notify(this, 'windowCovering/stopMotion');
            await lock(this);
            return super.stopMotion();
        }

        async goToLiftPercentage(request) {
            notify(this, 'windowCovering/goToLiftPercentage', request);
            await lock(this);
            return super.goToLiftPercentage(request);
        }

        async goToTiltPercentage(request) {
            notify(this, 'windowCovering/goToTiltPercentage', request);
            await lock(this);
            return super.goToTiltPercentage(request);
        }

        /**
         * matter.js' default implementation moves the covering instantly
         * (current = target); a bridged device reports its real position
         * through the current* attributes instead, so nothing happens here.
         */
        handleMovement() {}
    };
}

const WindowCoveringLiftServer = windowCoveringServer('Lift', 'PositionAwareLift');
const WindowCoveringTiltServer = windowCoveringServer('Lift', 'PositionAwareLift', 'Tilt', 'PositionAwareTilt');

class ThermostatServer extends BaseThermostatServer.with('Heating') {
    async setpointRaiseLower(request) {
        notify(this, 'thermostat/setpointRaiseLower', request);
        await lock(this);
        return super.setpointRaiseLower(request);
    }
}

class IdentifyServer extends BaseIdentifyServer {
    async identify(request) {
        notify(this, 'identify/identify', request);
        await lock(this);
        return super.identify(request);
    }
}

module.exports = {
    setHandler,
    DoorLockServer,
    WindowCoveringLiftServer,
    WindowCoveringTiltServer,
    ThermostatServer,
    IdentifyServer,
};

/* Fewer writes to the flash (ROADMAP tasks 18 and 20). matter.js' file
   storage writes one file per key, each through a temp file, an fsync and a
   rename; on the ext4 userfs of a CCU every such write costs about 25 kB on
   the SD card, whatever its size. These are the writers that ran all day
   without need:

   - `OperationalHoursServer`: the root's GeneralDiagnostics cluster stores
     its operational-hours counter every 5 minutes. The attribute itself is
     computed on read (counter + time since the last update), so storing it
     hourly (and when the node goes offline) loses nothing a controller sees;
     a crash loses at most an hour of the counter.
   - `deferResumptionRecords`: matter.js stores the CASE resumption records
     (`sessions.resumptionRecords`) whenever a controller opens a session -
     every new session carries a new resumption id and secret, so the file
     really changes each time. Several Echos do this many times an hour. The
     records are kept in memory as before and stored hourly and when the node
     goes offline. A record that was not stored only means that this
     controller's first session after a crash is a full CASE handshake
     instead of a resumption; fabrics, certificates and ACLs are not touched.
   - `volatileType`: bridged attributes whose source re-reads them at every
     start (the homematic node: the CCU's values) are not persisted. Every
     cluster of such an endpoint except the bridged device's basic
     information keeps its state in memory only. */

const {GeneralDiagnosticsServer} = require('@matter/main/behaviors/general-diagnostics');
const {Time, Hours, Millis} = require('@matter/main');

const HOUR = 60 * 60 * 1000;

/** GeneralDiagnostics with the operational-hours counter stored hourly instead of every 5 minutes */
class OperationalHoursServer extends GeneralDiagnosticsServer {
    // matter.js derives a subclass' schema from the class itself, which loses the base class' extension
    // (the counter field) and with it the counter's persistence: keep the base class' schema
    static schema = GeneralDiagnosticsServer.schema;

    initialize() {
        const result = super.initialize();
        // registered after the base class' own online reaction; both take the
        // behaviour lock, so this one runs after the base class started its timer
        this.reactTo(this.endpoint.lifecycle.online, this.slowOperationalHours, {lock: true});
        return result;
    }

    slowOperationalHours() {
        const internal = this.internal;
        internal.lastTotalOperationalHoursTimer?.stop();
        // the base class stops this timer and stores the counter when the node goes offline
        internal.lastTotalOperationalHoursTimer = Time.getPeriodicTimer(
            'GeneralDiagnostics.operationalHours',
            Hours(1),
            this.callback(this.storeOperationalHours, {lock: true}),
        ).start();
    }

    /** store the counter now (Node-RED stopping); waits for the state lock, which matter.js' shutdown may hold */
    async storeOperationalHoursNow() {
        const {transaction} = this.context;
        await transaction.addResources(this);
        await transaction.begin();
        this.storeOperationalHours();
    }

    storeOperationalHours() {
        const internal = this.internal;
        const now = Time.nowMs;
        this.state.totalOperationalHoursCounter = Millis(
            this.state.totalOperationalHoursCounter + (now - internal.lastTotalOperationalHoursCounterUpdateTime),
        );
        internal.lastTotalOperationalHoursCounterUpdateTime = now;
    }
}

/**
 * Keep matter.js' CASE resumption records in memory and store them at most
 * hourly and when the node goes offline. `server` is a created ServerNode,
 * `SessionManager` the class from `@matter/main/protocol`. Returns
 * `{flush, stop, pending}`: `flush()` stores pending records now, `stop()`
 * ends the timer (the offline hook stores what is pending before the
 * storage closes).
 */
function deferResumptionRecords(server, SessionManager, {interval = HOUR, onError = () => {}} = {}) {
    const storage = server.env.get(SessionManager).context.storage;
    const set = storage.set.bind(storage);
    let pending;

    const flush = async () => {
        if (pending === undefined) {
            return;
        }

        const value = pending;
        pending = undefined;
        try {
            await set('resumptionRecords', value);
        } catch (error) {
            onError(error);
        }
    };

    storage.set = (keyOrValues, value) => {
        if (keyOrValues === 'resumptionRecords') {
            pending = value;
            return Promise.resolve();
        }

        return set(keyOrValues, value);
    };

    const timer = setInterval(() => {
        flush();
    }, interval);
    timer.unref();
    server.lifecycle.goingOffline.on(flush);

    return {
        flush,
        stop() {
            clearInterval(timer);
        },
        get pending() {
            return pending !== undefined;
        },
    };
}

// behaviours whose values come from the node config, not from the source of the bridged states
const PERSISTENT = new Set(['bridgedDeviceBasicInformation', 'descriptor']);
const volatileBehaviors = new WeakMap();
const volatileTypes = new WeakMap();

/** a supervisor that reports no persistent fields and otherwise is the original */
function withoutPersistence(supervisor) {
    return new Proxy(supervisor, {
        get(target, property) {
            if (property === 'persistentKeys') {
                return () => new Set();
            }

            // RootSupervisor keeps its data in private fields: call through to the target
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

/** the behaviour type with no persistent fields (its supervisor reports none) */
function volatileBehavior(Behavior) {
    let Volatile = volatileBehaviors.get(Behavior);
    if (!Volatile) {
        let cached;
        Volatile = class extends Behavior {
            static schema = Behavior.schema;

            static get supervisor() {
                if (this !== Volatile) {
                    return withoutPersistence(super.supervisor);
                }

                cached ??= withoutPersistence(super.supervisor);
                return cached;
            }
        };
        volatileBehaviors.set(Behavior, Volatile);
    }

    return Volatile;
}

/** the endpoint type with every behaviour but the basic information volatile */
function volatileType(type) {
    let result = volatileTypes.get(type);
    if (!result) {
        const behaviors = Object.values(type.behaviors).filter((b) => !PERSISTENT.has(b.id));
        result = type.with(...behaviors.map((b) => volatileBehavior(b)));
        volatileTypes.set(type, result);
    }

    return result;
}

module.exports = {OperationalHoursServer, deferResumptionRecords, volatileType, volatileBehavior, PERSISTENT};

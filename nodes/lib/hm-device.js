/* Runtime of one Homematic device on a Matter bridge (ROADMAP task 7
   "bridge loop" + task 10 step 5): executes the endpoint plans of
   lib/mapping.js against a ccu-connection node and a MatterBridge.

   - CCU events (`ccu.subscribe`) become attribute patches on the endpoints;
   - controller writes and commands become `ccu.setValueQueued` calls, with
     the write rules from the field: a bare "on" of a dimmer is deferred
     (voice assistants send "on" and the level up to ~400 ms apart, the
     level write cancels the deferred restore), explicit values are never
     delayed, echo is suppressed by the actor context (only remote changes
     write);
   - key channels drive GenericSwitch endpoints (a PRESS_LONG stream is one
     long press), and HmIP keys are declared "in use" via reportValueUsage so
     the CCU forwards their presses at all;
   - the maintenance channel feeds battery (PowerSource) and reachability;
   - a command whose handler asks for confirmation ({confirm, refusal}: an
     alarm area's lock) awaits its writes and answers the controller with
     the outcome; a refusal fails the Matter command and goes to `notice`;
   - at start the channels' current values are read from the CCU
     (getParamset VALUES): the endpoints are not persisted, and the
     connection's value cache can be stale (B-6: openccu-lite's state store
     does not carry the virtual heating groups' climate channel, so the
     cache held a setpoint from days before). Values arrive cast to their
     paramset type: hmipserver's groups interface answers many of them as
     untyped strings ("false", "20.0"). */

const mapping = require('./mapping');
const addons = require('./addons');

const DEFER_ON_MS = 500;
const LONG_PRESS_GAP_MS = 1500;
const CONFIRM_TIMEOUT_MS = 10000;
/** getParamset calls in flight at once, over all devices (a start reads every bridged channel) */
const READ_CONCURRENCY = 2;

const reads = {active: 0, queue: []};

/** run fn when fewer than READ_CONCURRENCY reads are in flight */
function limited(fn) {
    return new Promise((resolve, reject) => {
        const run = () => {
            reads.active++;
            Promise.resolve()
                .then(fn)
                .then(resolve, reject)
                .finally(() => {
                    reads.active--;
                    const next = reads.queue.shift();
                    if (next) {
                        next();
                    }
                });
        };

        if (reads.active < READ_CONCURRENCY) {
            run();
        } else {
            reads.queue.push(run);
        }
    });
}

/** a value the CCU sent as a string, as its paramset type (BOOL, ACTION, FLOAT, INTEGER, ENUM) */
function castValue(type, value) {
    if (typeof value !== 'string') {
        return value;
    }

    const text = value.trim();
    if (type === 'BOOL' || type === 'ACTION') {
        if (text === 'true' || text === '1') {
            return true;
        }

        if (text === 'false' || text === '0' || text === '') {
            return false;
        }

        return value;
    }

    if ((type === 'FLOAT' || type === 'INTEGER' || type === 'ENUM') && text !== '' && Number.isFinite(Number(text))) {
        return Number(text);
    }

    return value;
}

class HomematicDevice {
    /**
     * @param {object} p  plan from mapping.plan()
     * @param {object} deps  {ccu, bridge, log(level, message), notice(address, text|null), timing}
     */
    constructor(p, {ccu, bridge, log = () => {}, notice = () => {}, timing = {}}) {
        this.plan = p;
        this.ccu = ccu;
        this.bridge = bridge;
        this.log = log;
        this.notice = notice;
        this.timing = {
            deferOn: DEFER_ON_MS,
            longPressGap: LONG_PRESS_GAP_MS,
            reportValueUsageRetry: 30000,
            confirm: CONFIRM_TIMEOUT_MS,
            ...timing,
        };
        this.subscriptions = [];
        this.timers = new Map();
        this.memory = new Map();
        this.unresolved = new Set();
        this.devices = [];
        this.closed = false;
        /** datapointName -> callbacks of the value subscriptions (cache: true), for the start's read */
        this.valueSubscriptions = new Map();
        /** datapoints that had an event from the CCU: the start's read does not overwrite them */
        this.live = new Set();
        /** datapointName -> when the start's read delivered it: an older cached value does not overwrite it */
        this.readAt = new Map();
        this.types = new Map();
    }

    /** create the endpoints and wire them; returns the Device handles */
    start() {
        const p = this.plan;
        const enabled = p.endpoints.filter((e) => e.enabled);
        const single = enabled.length === 1;
        for (const e of enabled) {
            const device = this.bridge.device({
                ownerId: e.address,
                type: e.type,
                options: e.typeOptions,
                label: mapping.endpointLabel(p, e, single),
                vendorName: 'eQ-3',
                productName: p.type,
                serialNumber: e.address,
                hardwareVersion: p.firmware,
                state: e.state,
                // the CCU's values are read again at every start: not persisted (ROADMAP task 20)
                volatile: true,
            });
            device.on('error', (error) => this.log('error', e.address + ' (' + e.type + '): ' + error.message));
            this.devices.push(device);
            this.wire(e, device);
        }

        this.wireMaintenance();
        this.readCurrent();
        return this.devices;
    }

    /** the paramset TYPE of a datapoint `<iface>.<channel>.<datapoint>`, or null */
    typeOf(datapointName) {
        if (this.types.has(datapointName)) {
            return this.types.get(datapointName);
        }

        let type = null;
        const [iface, address, datapoint] = String(datapointName).split('.');
        const devices = this.ccu.metadata && this.ccu.metadata.devices && this.ccu.metadata.devices[iface];
        const channel = devices && devices[address];
        if (channel && datapoint && typeof this.ccu.getParamsetDescription === 'function') {
            const description = this.ccu.getParamsetDescription(iface, channel, 'VALUES');
            type = (description && description[datapoint] && description[datapoint].TYPE) || null;
        }

        this.types.set(datapointName, type);
        return type;
    }

    /** msg with its value cast to the datapoint's paramset type */
    typed(datapointName, msg) {
        const value = castValue(this.typeOf(datapointName), msg.value);
        return value === msg.value ? msg : {...msg, value};
    }

    /**
     * Read the current values of every subscribed channel from the CCU and hand them to the
     * subscriptions like an event: the cached values delivered at subscribe time may be stale.
     * A datapoint that had an event in the meantime keeps it; a cached value older than the read,
     * delivered after it, is dropped. Alarm areas and Logic values come
     * from the Logic addon's own state, which is current.
     */
    readCurrent() {
        if (typeof this.ccu.methodCall !== 'function' || addons.handles({TYPE: this.plan.type})) {
            return;
        }

        const channels = new Map();
        for (const datapointName of this.valueSubscriptions.keys()) {
            const [iface, address, datapoint] = datapointName.split('.');
            if (!iface || !address || !datapoint || datapoint.startsWith('PRESS_')) {
                continue;
            }

            const key = iface + '.' + address;
            if (!channels.has(key)) {
                channels.set(key, {iface, address, datapoints: []});
            }

            channels.get(key).datapoints.push(datapoint);
        }

        for (const {iface, address, datapoints} of channels.values()) {
            limited(() => (this.closed ? null : this.ccu.methodCall(iface, 'getParamset', [address, 'VALUES'])))
                .then((paramset) => {
                    if (this.closed || !paramset || typeof paramset !== 'object') {
                        return;
                    }

                    for (const datapoint of datapoints) {
                        const datapointName = iface + '.' + address + '.' + datapoint;
                        if (!(datapoint in paramset) || this.live.has(datapointName)) {
                            continue;
                        }

                        this.readAt.set(datapointName, Date.now());

                        const msg = {
                            datapointName,
                            value: paramset[datapoint],
                            cache: false,
                            change: false,
                            stable: true,
                            working: false,
                        };
                        for (const callback of this.valueSubscriptions.get(datapointName) || []) {
                            callback(msg);
                        }
                    }
                })
                .catch((error) => {
                    this.log('debug', 'getParamset ' + address + ' VALUES failed: ' + (error && error.message));
                });
        }
    }

    api(e, device) {
        const key = (name) => e.address + '/' + name;
        return {
            remember: (name, value) => this.memory.set(key(name), value),
            recall: (name) => this.memory.get(key(name)),
            current: (datapointName) => this.ccu.values && this.ccu.values[datapointName],
            cancel: (name) => this.clearTimer(key(name)),
            later: (ms, fn) => this.setTimer(key('later-' + Math.random()), ms, fn),
            set: (patch) => device.set(patch),
            state: () => device.state,
        };
    }

    wire(e, device) {
        const api = this.api(e, device);

        for (const sub of e.subscriptions) {
            this.subscribe(
                {cache: true, change: true, stable: sub.stable !== false, datapointName: sub.datapoint},
                (msg) => {
                    let patch;
                    try {
                        patch = sub.handler(msg.value, msg, api);
                    } catch (error) {
                        this.log('error', sub.datapoint + ' handler failed: ' + error.message);
                        return;
                    }

                    if (patch) {
                        this.log(
                            'trace',
                            sub.datapoint + ' = ' + JSON.stringify(msg.value) + ' -> ' + JSON.stringify(patch),
                        );
                        device.set(patch);
                    }
                },
            );
        }

        for (const write of e.writes) {
            device.onChange(write.cluster, write.attribute, (value, meta) => {
                if (!meta.remote) {
                    return;
                }

                this.log(
                    'debug',
                    e.address +
                        ' controller wrote ' +
                        write.cluster +
                        '/' +
                        write.attribute +
                        ' = ' +
                        JSON.stringify(value),
                );
                let result;
                try {
                    result = write.handler(value, {...meta, state: device.state}, api);
                } catch (error) {
                    this.log('error', e.address + ' write handler failed: ' + error.message);
                    return;
                }

                this.execute(e, result);
            });
        }

        if (e.commands.length > 0) {
            const handlers = new Map(e.commands.map((c) => [c.command, c.handler]));
            device.onCommand((command, request) => {
                const handler = handlers.get(command);
                if (!handler) {
                    return;
                }

                this.log('debug', e.address + ' controller command ' + command + ' ' + JSON.stringify(request));
                let result;
                try {
                    result = handler(request || {}, api);
                } catch (error) {
                    this.log('error', e.address + ' command handler failed: ' + error.message);
                    return;
                }

                if (result && result.confirm) {
                    // the returned promise is what the controller's command waits for (commands.js)
                    return this.confirm(e, command, result);
                }

                this.execute(e, result);
            });
        }

        if (e.keys) {
            this.wireKeys(e, device);
        }
    }

    /** write results: null, an array of writes, or {defer, writes} */
    execute(e, result) {
        if (!result) {
            return;
        }

        if (result.defer) {
            const key = e.address + '/' + result.defer;
            this.setTimer(key, this.timing.deferOn, () => this.writeAll(result.writes));
            return;
        }

        this.writeAll(result);
    }

    /**
     * Writes a controller waits for: each a setValue whose fault comes back.
     * A refusal is logged, shown through `notice` and rethrown with the Matter
     * status the endpoint's `refusal(error)` chose.
     */
    async confirm(e, command, {confirm: writes, refusal}) {
        for (const w of writes) {
            const datapointName = this.plan.iface + '.' + w.address + '.' + w.datapoint;
            this.log('debug', 'setValue ' + datapointName + ' ' + JSON.stringify(w.value) + ' (confirmed)');
            try {
                await this.withTimeout(
                    this.ccu.methodCall(this.plan.iface, 'setValue', [w.address, w.datapoint, w.value]),
                    this.timing.confirm,
                );
            } catch (error) {
                const refused = refusal
                    ? refusal(error)
                    : {status: 'error', text: error.message, log: command + ' failed: ' + error.message};
                this.log('warn', refused.log || refused.text);
                this.notice(e.address, refused.status);
                const failure = new Error(refused.text);
                failure.matterStatus = refused.matterStatus;
                throw failure;
            }
        }

        this.notice(e.address, null);
    }

    withTimeout(promise, ms) {
        let timer;
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('no answer within ' + ms / 1000 + ' s')), ms);
        });
        return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
    }

    writeAll(writes) {
        for (const w of writes || []) {
            if (w.value === undefined) {
                continue;
            }

            if (!w.datapoint) {
                // the channel lacks the datapoint the mapping expected: a setValue
                // with a null name only fails at the CCU, so say it once and skip
                if (!this.unresolved.has(w.address)) {
                    this.unresolved.add(w.address);
                    this.log('warn', w.address + ': no datapoint to write ' + JSON.stringify(w.value) + ' to, skipped');
                }

                continue;
            }

            const datapointName = this.plan.iface + '.' + w.address + '.' + w.datapoint;
            const cached = this.ccu.values && this.ccu.values[datapointName];
            const force = Boolean(cached && cached.stable === false);
            this.log('debug', 'setValue ' + datapointName + ' ' + JSON.stringify(w.value));
            Promise.resolve(
                this.ccu.setValueQueued(this.plan.iface, w.address, w.datapoint, w.value, false, force),
            ).catch((error) => this.log('warn', 'setValue ' + datapointName + ' failed: ' + error.message));
        }
    }

    wireKeys(e, device) {
        const {short, long, release, reportUsage} = e.keys;
        const press = (kind) => {
            const {press: doPress} = require('./press');
            this.log('debug', e.address + ' key ' + kind + ' press');
            doPress(device, kind, this.timing).catch((error) =>
                this.log('warn', e.address + ' press failed: ' + error.message),
            );
        };

        if (short) {
            this.subscribe({cache: false, change: false, datapointName: short}, () => press('short'));
        }

        if (long) {
            // a held key is a PRESS_LONG every few hundred ms until PRESS_LONG_RELEASE: one Matter long press
            let holding = false;
            const gapKey = e.address + '/long-gap';
            const end = () => {
                if (holding) {
                    holding = false;
                    this.log('debug', e.address + ' key long press released');
                    device.set({switch: {currentPosition: 0}});
                }
            };

            this.subscribe({cache: false, change: false, datapointName: long}, () => {
                if (!holding) {
                    holding = true;
                    this.log('debug', e.address + ' key long press started');
                    device.set({switch: {currentPosition: 1}});
                }

                this.setTimer(gapKey, this.timing.longPressGap, end);
            });
            if (release) {
                this.subscribe({cache: false, change: false, datapointName: release}, () => {
                    this.clearTimer(gapKey);
                    end();
                });
            }
        }

        for (const datapoint of reportUsage) {
            this.reportValueUsage(e.address, datapoint);
        }
    }

    /**
     * HmIP key channels stay silent until the CCU knows somebody uses the
     * datapoint (a program, a link — or us). Battery devices apply it on
     * their next configuration wake-up, until then the CCU answers
     * "Transmission is pending"; retry a few times.
     */
    reportValueUsage(address, datapoint, attempt = 0) {
        if (!/^HmIP/i.test(this.plan.iface) || typeof this.ccu.methodCall !== 'function' || this.closed) {
            return;
        }

        Promise.resolve(this.ccu.methodCall(this.plan.iface, 'reportValueUsage', [address, datapoint, 1]))
            .then(() => this.log('debug', 'reportValueUsage ' + address + ' ' + datapoint))
            .catch((error) => {
                this.log(
                    'debug',
                    'reportValueUsage ' +
                        address +
                        ' ' +
                        datapoint +
                        ' failed: ' +
                        error.message +
                        ' (attempt ' +
                        (attempt + 1) +
                        ')',
                );
                if (attempt < 20) {
                    this.setTimer('rvu/' + address + '/' + datapoint, this.timing.reportValueUsageRetry, () =>
                        this.reportValueUsage(address, datapoint, attempt + 1),
                    );
                }
            });
    }

    wireMaintenance() {
        const m = mapping.maintenancePlan(this.plan);
        const carriers = this.devices.filter((d) => d.spec.options && d.spec.options.battery);
        for (const sub of m.subscriptions) {
            this.subscribe({cache: true, change: true, datapointName: sub.datapoint}, (msg) => {
                const patch = sub.handler(msg.value);
                if (!patch) {
                    return;
                }

                if (sub.target === 'all') {
                    for (const device of this.devices) {
                        device.setReachable(patch.reachable);
                    }
                } else {
                    for (const device of carriers) {
                        device.set(patch);
                    }
                }
            });
        }
    }

    subscribe(filter, callback) {
        const datapointName = filter.datapointName;
        const typedCallback = (msg) => callback(this.typed(datapointName, msg));
        const id = this.ccu.subscribe(filter, (msg) => {
            if (!msg.cache) {
                this.live.add(datapointName);
            } else if (this.readAt.has(datapointName) && !(msg.ts > this.readAt.get(datapointName))) {
                return;
            }

            typedCallback(msg);
        });
        if (id !== null && id !== undefined) {
            this.subscriptions.push(id);
        }

        if (filter.cache && datapointName) {
            if (!this.valueSubscriptions.has(datapointName)) {
                this.valueSubscriptions.set(datapointName, []);
            }

            this.valueSubscriptions.get(datapointName).push(typedCallback);
        }
    }

    setTimer(key, ms, fn) {
        this.clearTimer(key);
        const timer = setTimeout(() => {
            this.timers.delete(key);
            if (!this.closed) {
                fn();
            }
        }, ms);
        this.timers.set(key, timer);
    }

    clearTimer(key) {
        const timer = this.timers.get(key);
        if (timer) {
            clearTimeout(timer);
            this.timers.delete(key);
        }
    }

    /** unsubscribe, stop timers, detach from the endpoints (they stay on the bridge) */
    stop() {
        this.closed = true;
        for (const id of this.subscriptions.splice(0)) {
            this.ccu.unsubscribe(id);
        }

        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }

        this.timers.clear();
        for (const device of this.devices) {
            device.detach();
        }
    }

    /** remove the endpoints from the bridge (device unticked or node deleted) */
    remove({erase = true} = {}) {
        this.stop();
        return Promise.all(this.devices.map((device) => this.bridge.removeDevice(device.id, {erase})));
    }
}

module.exports = {HomematicDevice, castValue, DEFER_ON_MS, LONG_PRESS_GAP_MS, CONFIRM_TIMEOUT_MS};

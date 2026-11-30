/* openccu-lite's addon interfaces as Matter endpoints (task 19).

   On openccu-lite two addons offer their objects as devices of an interface
   of their own, which lite-rpc carries like the radio interfaces (and
   node-red-contrib-ccu >= 4.14 hands to this package like any other):

   - lite-addon-alarm (interface `Alarm`): one device `area-<key>` of type
     ALARM-AREA per alarm area, its values on channel `:1` - STATE (DISARMED,
     ARMING, ARMED_PERIMETER, ARMED_FULL, ENTRY_DELAY, TRIGGERED), ARM_LEVEL
     (0 none, 1 perimeter, 2 full: the level armed, or being armed during
     ARMING), write ARM (DISARMED, PERIMETER, FULL). The addon refuses ARM
     with fault -6 unless the area's switch "Scharf/Unscharf über lite-rpc
     erlauben" is on, over sensors not in order, and at the other level
     while armed.
   - lite-addon-logic (interface `Logic`): system variables `var-<key>`
     (LOGIC-VARIABLE, VALUE) and programs `prg-<key>` (LOGIC-PROGRAM, ACTIVE,
     RUN, RUN_THEN, LAST_RUN), values on `:1`.

   Matter has no alarm panel (1.4, 1.5): an area is one DoorLock per level
   (lock = arm at that level, unlock = disarm; the ecosystems treat locks as
   security devices) and a ContactSensor that opens while the alarm is
   triggered. Variables become plugs or sensors by their type and unit,
   programs a momentary plug that starts the program's first "then".

   Pure: endpoint plans in lib/mapping.js' shape, executed by lib/hm-device.js. */

const ALARM_AREA = 'ALARM-AREA';
const LOGIC_VARIABLE = 'LOGIC-VARIABLE';
const LOGIC_PROGRAM = 'LOGIC-PROGRAM';
const TYPES = new Set([ALARM_AREA, LOGIC_VARIABLE, LOGIC_PROGRAM]);

/** STATE of an alarm area, by index */
const STATES = ['DISARMED', 'ARMING', 'ARMED_PERIMETER', 'ARMED_FULL', 'ENTRY_DELAY', 'TRIGGERED'];
const [DISARMED, ARMING, ARMED_PERIMETER, ARMED_FULL, , TRIGGERED] = STATES.map((_, i) => i);

/**
 * The level datapoint lite-addon-alarm reads out (task 14 there): 0 none,
 * 1 perimeter (Hüllschutz), 2 full (Vollschutz); during ARMING the level
 * being armed. The one place this package names it.
 */
const ARM_LEVEL = 'ARM_LEVEL';
const LEVEL_NAMES = ['NONE', 'PERIMETER', 'FULL'];

/** the two levels, as endpoints: name suffix, ARM value, option key */
const LEVELS = [
    {level: 2, key: 'Full', label: 'Vollschutz', optIn: false},
    {level: 1, key: 'Perimeter', label: 'Hüllschutz', optIn: true},
];

/** the switch a refused command needs, as the addon names it (de, en) */
const SWITCH_DE = 'Scharf/Unscharf über lite-rpc erlauben';
const SWITCH_EN = 'Allow arming and disarming over lite-rpc';

/** Matter's DoorLock lockState */
const LOCK = {notFullyLocked: 0, locked: 1, unlocked: 2};

/** Matter status codes a refusal answers with */
const STATUS = {failure: 0x01, invalidInState: 0xcb};

/** editor choices (first = default) */
const BOOL_TYPES = ['Plug-in unit', 'Contact sensor', 'Occupancy sensor'];
const BOOL_SENSOR_TYPES = BOOL_TYPES.slice(1);

/** number units with a fitting Matter sensor */
const UNIT_SENSORS = [
    {units: ['°C', '° C', 'C', 'celsius'], type: 'temperatureSensor'},
    {units: ['%', '% rh', '%rh'], type: 'humiditySensor'},
    {units: ['lux', 'lx'], type: 'lightSensor'},
    {units: ['hpa', 'mbar'], type: 'pressureSensor'},
];

/** how long a program's "run" plug stays on */
const RUN_PULSE_MS = 1000;

function handles(device) {
    return Boolean(device && TYPES.has(String(device.TYPE)));
}

/** an ENUM-ish value as its index in list, or -1 */
function toIndex(value, list) {
    if (typeof value === 'number' && Number.isInteger(value)) {
        return value;
    }

    if (typeof value === 'string') {
        if (/^\d+$/.test(value.trim())) {
            return Number(value);
        }

        return list.indexOf(value.trim().toUpperCase());
    }

    return -1;
}

/**
 * The level an area is armed at, or is being armed at, from its STATE and
 * ARM_LEVEL; without ARM_LEVEL (an alarm addon before task 14) the armed
 * states tell it, `fallback` the rest (the last armed level, or the level
 * this bridge asked for).
 * @returns {number} 0 none, 1 perimeter, 2 full, -1 unknown
 */
function armedLevel(state, armLevel, fallback = -1) {
    const s = toIndex(state, STATES);
    if (s === DISARMED) {
        return 0;
    }

    const l = toIndex(armLevel, LEVEL_NAMES);
    if (l >= 0 && l <= 2 && !(l === 0 && s > DISARMED)) {
        return l;
    }

    if (s === ARMED_PERIMETER) {
        return 1;
    }

    if (s === ARMED_FULL) {
        return 2;
    }

    return fallback;
}

/**
 * Matter lockState of the lock for `level`: locked only while the area is
 * armed at that level (entry delay and triggered included), "not fully
 * locked" while that level is being armed (the cluster has no "locking"),
 * unlocked otherwise - also while armed at the other level.
 */
function lockState(state, armLevel, level, fallback = -1) {
    const s = toIndex(state, STATES);
    if (s < 0) {
        return null;
    }

    const current = armedLevel(s, armLevel, fallback);
    if (current !== level) {
        return LOCK.unlocked;
    }

    return s === ARMING ? LOCK.notFullyLocked : LOCK.locked;
}

/**
 * What a refused write means, from the interface's fault: the area's switch
 * is off, it is not ready, it is armed at the other level, or it is gone.
 * @returns {{reason: string, text: string, status: string, matterStatus: number}}
 */
function refusal(error) {
    const raw = String((error && (error.faultString || error.message)) || error || '');
    const text = raw.replace(/^[A-Z_]+ of area-\S+: /, '');
    if (/not allowed for this source/.test(raw)) {
        return {reason: 'switch', text, status: 'refused: lite-rpc switch off', matterStatus: STATUS.failure};
    }

    if (/not ready/.test(raw)) {
        return {reason: 'not-ready', text, status: 'refused: ' + text, matterStatus: STATUS.invalidInState};
    }

    if (/armed at (another|the other) level/.test(raw)) {
        return {
            reason: 'armed',
            text,
            status: 'refused: armed at the other level',
            matterStatus: STATUS.invalidInState,
        };
    }

    if ((error && error.faultCode === -2) || /no such area|unknown (device|channel)/.test(raw)) {
        return {reason: 'unknown-area', text, status: 'alarm area not found', matterStatus: STATUS.failure};
    }

    return {reason: 'other', text, status: 'refused: ' + text, matterStatus: STATUS.failure};
}

/** the log line for a refusal: for the switch, what to switch on and where */
function refusalMessage(refused, command, areaName) {
    if (refused.reason === 'switch') {
        return (
            command +
            ' refused: the alarm area "' +
            areaName +
            '" does not let lite-rpc clients arm or disarm. Switch on "' +
            SWITCH_DE +
            '" (' +
            SWITCH_EN +
            ') in the alarm addon: Bereiche → ' +
            areaName +
            ' → ' +
            SWITCH_DE +
            '.'
        );
    }

    return command + ' refused for the alarm area "' + areaName + '": ' + refused.text;
}

function matterSensorType(unit) {
    const u = String(unit || '')
        .trim()
        .toLowerCase();
    if (!u) {
        return null;
    }

    const found = UNIT_SENSORS.find((s) => s.units.some((x) => x.toLowerCase() === u));
    return found ? found.type : null;
}

/**
 * The endpoints of an addon device, pushed onto the plan (p.endpoints /
 * p.unsupported).
 * @param {object} p  the plan mapping.plan() is building
 * @param {object} ctx  {device, ccu, iface, options, base(fields, type, extra), convert}
 */
function endpoints(p, ctx) {
    const {device, iface, options} = ctx;
    const channel = (device.CHILDREN || []).find((a) => /:1$/.test(a)) || device.ADDRESS + ':1';
    const channelDescription =
        (ctx.ccu.metadata && ctx.ccu.metadata.devices && (ctx.ccu.metadata.devices[iface] || {})[channel]) || null;
    const values = (channelDescription && ctx.ccu.getParamsetDescription(iface, channelDescription, 'VALUES')) || {};
    const name =
        (ctx.ccu.channelNames && ctx.ccu.channelNames[channel]) ||
        (p.name !== device.ADDRESS ? p.name : device.ADDRESS.replace(/^(area|var|prg)-/, ''));
    const dp = (datapoint) => iface + '.' + channel + '.' + datapoint;
    const opt = (address) => (options && options[address]) || {};
    const c = {address: channel, index: 1, type: channelDescription ? channelDescription.TYPE : '', role: ''};
    const add = (e, optIn) => {
        e.optIn = optIn;
        e.enabled = optIn ? Boolean(opt(e.address).enabled) : !opt(e.address).disabled;
        p.endpoints.push(e);
    };

    const unsupported = (reason) => p.unsupported.push({address: channel, name, type: c.type, role: c.role, reason});

    switch (String(device.TYPE)) {
        case ALARM_AREA:
            return alarmArea({...ctx, p, c, name, dp, add});
        case LOGIC_VARIABLE:
            return variable({...ctx, p, c, name, dp, add, opt, values, unsupported});
        case LOGIC_PROGRAM:
            return program({...ctx, p, c, name, dp, add, values});
        default:
            return undefined;
    }
}

function alarmArea({c, name, dp, add, base}) {
    c.role = 'alarm_area';
    for (const l of LEVELS) {
        const e = base({...c, name: name + ' ' + l.label}, 'doorLock', {address: c.address + ':' + l.key});
        e.channelName = e.name;
        e.role = 'alarm_level';
        e.state = {doorLock: {lockState: LOCK.unlocked}};
        const update = (api) => {
            const state = lockState(api.recall('state'), api.recall('level'), l.level, api.recall('fallback'));
            return state === null ? null : {doorLock: {lockState: state}};
        };

        e.subscriptions.push({
            datapoint: dp('STATE'),
            handler: (value, msg, api) => {
                api.remember('state', value);
                const s = toIndex(value, STATES);
                // without ARM_LEVEL: the armed states name the level, DISARMED clears it
                if (s === ARMED_PERIMETER || s === ARMED_FULL) {
                    api.remember('fallback', s === ARMED_FULL ? 2 : 1);
                } else if (s === DISARMED) {
                    api.remember('fallback', 0);
                }

                return update(api);
            },
        });
        e.subscriptions.push({
            datapoint: dp(ARM_LEVEL),
            handler: (value, msg, api) => {
                api.remember('level', value);
                return update(api);
            },
        });
        const refused = (command) => (error) => {
            const r = refusal(error);
            return {...r, log: refusalMessage(r, command, name)};
        };

        e.commands.push({
            command: 'doorLock/lockDoor',
            handler: (request, api) => {
                // without ARM_LEVEL, ARMING is shown as this level once this bridge asked for it
                api.remember('fallback', l.level);
                return {
                    confirm: [{address: c.address, datapoint: 'ARM', value: l.level}],
                    refusal: refused('arm (' + l.label + ')'),
                };
            },
        });
        e.commands.push({
            command: 'doorLock/unlockDoor',
            handler: (request, api) => {
                // this level's lock is open already while the other level is armed: never disarm that one
                const current = armedLevel(api.recall('state'), api.recall('level'), api.recall('fallback'));
                if (current > 0 && current !== l.level) {
                    return {confirm: []};
                }

                return {
                    confirm: [{address: c.address, datapoint: 'ARM', value: 0}],
                    refusal: refused('disarm'),
                };
            },
        });
        add(e, l.optIn);
    }

    const alarm = base({...c, name: name + ' Alarm'}, 'contactSensor', {address: c.address + ':Alarm'});
    alarm.channelName = alarm.name;
    alarm.role = 'alarm_triggered';
    alarm.state = {booleanState: {stateValue: true}};
    alarm.subscriptions.push({
        datapoint: dp('STATE'),
        // Matter: true = closed; open while the alarm is triggered
        handler: (value) => ({booleanState: {stateValue: toIndex(value, STATES) !== TRIGGERED}}),
    });
    add(alarm, false);
}

const writable = (description) => Boolean(description && Number(description.OPERATIONS) & 2);

function variable({c, name, dp, add, opt, values, unsupported, base, convert}) {
    const description = values.VALUE;
    const type = description ? String(description.TYPE) : '';
    const config = opt(c.address);
    c.role = 'logic_variable';
    switch (type) {
        case 'BOOL': {
            const choices = writable(description) ? BOOL_TYPES : BOOL_SENSOR_TYPES;
            const choice = choices.includes(config.type) ? config.type : choices[0];
            const matterType =
                choice === 'Plug-in unit'
                    ? 'onOffPlugInUnit'
                    : choice === 'Occupancy sensor'
                      ? 'occupancySensor'
                      : 'contactSensor';
            const e = base({...c, name}, matterType, {dropdowns: {type: choices}});
            if (matterType === 'onOffPlugInUnit') {
                e.subscriptions.push({datapoint: dp('VALUE'), handler: (value) => ({onOff: {onOff: Boolean(value)}})});
                e.writes.push({
                    cluster: 'onOff',
                    attribute: 'onOff',
                    handler: (value) => [{address: c.address, datapoint: 'VALUE', value: Boolean(value)}],
                });
            } else if (matterType === 'occupancySensor') {
                e.subscriptions.push({
                    datapoint: dp('VALUE'),
                    handler: (value) => ({occupancySensing: {occupancy: {occupied: Boolean(value)}}}),
                });
            } else {
                // a true variable is an open contact (Matter: true = closed)
                e.subscriptions.push({
                    datapoint: dp('VALUE'),
                    handler: (value) => ({booleanState: {stateValue: !value}}),
                });
            }

            add(e, false);
            return;
        }

        case 'FLOAT':
        case 'INTEGER': {
            const sensor = matterSensorType(description.UNIT);
            if (!sensor) {
                unsupported(
                    'a number ' +
                        (description.UNIT ? 'in "' + description.UNIT + '"' : 'without a unit') +
                        ' has no Matter sensor (°C, %, lux, hPa)',
                );
                return;
            }

            const patch = {
                temperatureSensor: (v) => ({temperatureMeasurement: {measuredValue: convert.temperature(v)}}),
                humiditySensor: (v) => ({relativeHumidityMeasurement: {measuredValue: convert.humidity(v)}}),
                lightSensor: (v) => ({illuminanceMeasurement: {measuredValue: convert.illuminance(v)}}),
                pressureSensor: (v) => ({
                    pressureMeasurement: {measuredValue: v === null || v === undefined ? null : Math.round(Number(v))},
                }),
            }[sensor];
            const e = base({...c, name}, sensor);
            e.subscriptions.push({datapoint: dp('VALUE'), handler: (value) => patch(value)});
            add(e, false);
            return;
        }

        case 'ENUM': {
            const entries = Array.isArray(description.VALUE_LIST) ? description.VALUE_LIST : [];
            if (entries.length === 0) {
                unsupported('a list without entries');
                return;
            }

            entries.forEach((entry, index) => {
                const e = base({...c, name: name + ' ' + entry}, 'onOffPlugInUnit', {
                    address: c.address + ':' + index,
                });
                e.channelName = e.name;
                e.role = 'logic_list_entry';
                const valueDp = dp('VALUE');
                e.subscriptions.push({
                    datapoint: valueDp,
                    handler: (value) => ({onOff: {onOff: toIndex(value, entries) === index}}),
                });
                if (writable(description)) {
                    e.writes.push({
                        cluster: 'onOff',
                        attribute: 'onOff',
                        handler: (value, meta, api) => {
                            if (value) {
                                return [{address: c.address, datapoint: 'VALUE', value: index}];
                            }

                            // a list always has one entry: switching it off puts the plug back on
                            api.later(100, () => {
                                const current = api.current(valueDp);
                                if (current && toIndex(current.value, entries) === index) {
                                    api.set({onOff: {onOff: true}});
                                }
                            });
                            return null;
                        },
                    });
                }

                add(e, false);
            });
            return;
        }

        default:
            unsupported(type === 'STRING' ? 'a string has no Matter equivalent' : 'no Matter equivalent');
    }
}

function program({c, name, dp, add, values, base}) {
    c.role = 'logic_program';
    const runnable = !values.RUN_THEN || writable(values.RUN_THEN);
    if (runnable) {
        const run = base({...c, name}, 'onOffPlugInUnit');
        run.role = 'logic_program_run';
        run.writes.push({
            cluster: 'onOff',
            attribute: 'onOff',
            handler: (value, meta, api) => {
                if (!value) {
                    return null;
                }

                // momentary: the program's first "then" (the CCU's "Start"), then the plug goes off again
                api.later(RUN_PULSE_MS, () => api.set({onOff: {onOff: false}}));
                return [{address: c.address, datapoint: 'RUN_THEN', value: true}];
            },
        });
        add(run, false);
    }

    const active = base({...c, name: name + ' aktiv'}, 'onOffPlugInUnit', {address: c.address + ':Active'});
    active.channelName = active.name;
    active.role = 'logic_program_active';
    active.subscriptions.push({datapoint: dp('ACTIVE'), handler: (value) => ({onOff: {onOff: Boolean(value)}})});
    active.writes.push({
        cluster: 'onOff',
        attribute: 'onOff',
        handler: (value) => [{address: c.address, datapoint: 'ACTIVE', value: Boolean(value)}],
    });
    add(active, runnable);
}

module.exports = {
    ALARM_AREA,
    LOGIC_VARIABLE,
    LOGIC_PROGRAM,
    STATES,
    ARM_LEVEL,
    LEVELS,
    LOCK,
    STATUS,
    SWITCH_DE,
    SWITCH_EN,
    BOOL_TYPES,
    RUN_PULSE_MS,
    handles,
    armedLevel,
    lockState,
    refusal,
    refusalMessage,
    matterSensorType,
    endpoints,
};

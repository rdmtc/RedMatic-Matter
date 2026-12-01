/* Fewer writes to the flash (ROADMAP tasks 18 and 20). matter.js' file
   storage writes one file per key, each through a temp file, an fsync and a
   rename; on the ext4 userfs of a CCU every such write costs about 25 kB on
   the SD card, whatever its size. These are the writers that ran all day
   without need:

   - `OperationalHoursServer`: the root's GeneralDiagnostics cluster stores
     its operational-hours counter every 5 minutes. The attribute itself is
     computed on read (counter + time since the last update), so storing it
     hourly (and when the node goes offline) loses nothing a controller sees;
     a crash loses at most an hour of the counter. */

const {GeneralDiagnosticsServer} = require('@matter/main/behaviors/general-diagnostics');
const {Time, Hours, Millis} = require('@matter/main');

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

    storeOperationalHours() {
        const internal = this.internal;
        const now = Time.nowMs;
        this.state.totalOperationalHoursCounter = Millis(
            this.state.totalOperationalHoursCounter + (now - internal.lastTotalOperationalHoursCounterUpdateTime),
        );
        internal.lastTotalOperationalHoursCounterUpdateTime = now;
    }
}

module.exports = {OperationalHoursServer};

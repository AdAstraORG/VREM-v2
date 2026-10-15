#!/usr/bin/env python3
r"""Self-characterisation: when is a citizen phone's data worth using?

    python node/noise/calibrate.py --db <archive.db> --node VREM-S
    python node/noise/calibrate.py --csv node/noise/data/live-probe.csv

**Runtime tier — stdlib only.** This runs on the node, so it may not import
numpy. It reuses `detect.py`'s filters rather than reimplementing them, so the
band the calibration measures is the band the detector uses.

The question this answers
-------------------------

A node must be able to say **"I cannot tell"**, and saying so must be cheap.
A protocol that offers only *confident* or *silent* pushes every device toward
false confidence — a phone in a lift lobby would report a gain, a noise floor
and a clean bill of health, because it has no vocabulary for "I do not know".
So the output of this module is not a number. It is a number **plus a
confidence plus a list of refusals**, and `confidence == "none"` is a normal,
expected result rather than an error.

What it measures, and what it refuses to conclude
-------------------------------------------------

| measured | of the | valid until |
|---|---|---|
| `accel_gain` = G0 / mean(\|accel\|) at rest | **device** | the hardware changes |
| `gyro_state` (quiet / loud) | **device** | it changes state, which it does |
| `site_floor_mg` | **site** | the phone moves |
| `clock_offset_s` | **device** | the clock is corrected |

The distinction is load-bearing. `accel_gain` is orientation-independent — a
phone at rest must read `|accel| == G0` however it is lying — so it survives the
phone being picked up and put down, and it is the one number that makes the
90 mg phantom offset go away (`docs/noise-characterisation.md` §1). The site
floor is the opposite: it is a property of the *building*, and it is worthless
the moment the phone is carried to another room.

**It never reports a magnitude**, and it never reports the site floor as if it
were a device property. Those are the two ways this protocol could lie.

It also does not decide anything about the network. Whether a node's magnitudes
may be treated as calibrated is a human act recorded in `config/nodes.json`
(`net/src/node.ts` refuses a node's own claim to the contrary). This module
produces the *evidence* for that act; it cannot perform it.

**Schema gap.** What this module produces has nowhere to go in the current
data model — `config/nodes.json` carries `calibrated` as a bare boolean and has
no JSON Schema at all. That is reported, not worked around: see
`docs/device-calibration.md` §5 and `schema_gap()` below.
"""

from __future__ import annotations

import json
import math
import time
from collections import deque
from dataclasses import asdict, dataclass, field

from detect import Biquad, Envelope

G0 = 9.80665

#: How many qualifying rest windows are retained. Bounds the daemon's memory:
#: 512 windows is far more than the confidence ladder needs (it tops out at 5).
WINDOW_MAX = 512


def _unit(v) -> list | None:
    """Normalise a 3-vector, or None if it has no length."""
    m = math.sqrt(sum(c * c for c in v))
    if m <= 0.0:
        return None
    return [c / m for c in v]

#: A phone at rest must read |accel| == G0. A gain outside this range is not a
#: calibration, it is a broken or mis-scaled sensor, and reporting it would
#: propagate a wrong number into every amplitude downstream.
GAIN_PLAUSIBLE = (0.80, 1.20)

#: The gain is a device constant, so the per-window means of |accel| should
#: agree tightly. Measured spread on this device was ~0.6% between quiet
#: periods; 1% is the point at which "constant" stops being a fair description.
GAIN_STABLE_FRAC = 0.01

#: Sustained deviation of |accel| from the calibrated value that means the
#: device changed under us rather than the ground moving.
DRIFT_ALERT_FRAC = 0.01
DRIFT_ALERT_S = 30.0

#: Gyro magnitudes on this device, dps. From noise-characterisation.md §3: the
#: distribution is bimodal, 0.287 dps quiet against 3.832 dps loud, and nothing
#: in the data announces which state it is in. 1.0 dps sits in the gap.
GYRO_QUIET_DPS = 1.0

#: How much of the time the gyro must spend in its quiet state before the
#: device may be *called* quiet. A clear majority, not a bare one: a gyro quiet
#: 51% of the time is not a quiet gyro, it is a gyro that alternates, and
#: rounding that to "quiet" is exactly the false confidence this module exists
#: to refuse. The measured device sits at 19%, squarely in the dead band.
GYRO_QUIET_FRAC = 0.75
#: Below this it is fair to call it loud -- it is essentially never quiet.
GYRO_LOUD_FRAC = 0.10

#: The whole protocol rests on one claim: a phone at rest reads
#: `|accel| == G0` **however it is lying**, so the gain survives being picked up
#: and put down. That claim can only be *demonstrated* by measuring at more than
#: one attitude. If every rest window shares an attitude, the protocol has
#: measured a gain for that attitude and nothing more -- and it must say so
#: rather than inherit the claim for free.
#:
#: This is not hypothetical: it is the difference between a scale error (the
#: offset lies along gravity, so it rotates with the phone and `|accel|` is
#: invariant) and a bias (the offset is fixed in the device frame, so
#: `|accel|` changes by up to `|bias|` when the phone is turned over). Both
#: produce an identical reading at a single attitude. Only a second attitude
#: separates them, so a single-attitude calibration must not assert the
#: invariant.
ORIENTATION_MIN_SPREAD_DEG = 5.0

#: The shortest span over which a slope may be REPORTED as mg per day.
#:
#: The drift rate is not a property of a calibration session. It is a property
#: of the sensor over time, and accelerometer bias drift is driven mostly by
#: ambient temperature -- the archive measured 3.25 mg/day over 94 h of a
#: phone whose surroundings actually changed. A guided calibration session is
#: about six minutes in one room: it contains no thermal excursion and so
#: carries no daily-drift information, whatever its slope looks like.
#:
#: The failure is not that a short fit is noisier. It is that the least-squares
#: slope is `(offset change) / (time change)`, so a session measured in minutes
#: divides by a denominator ~1/240th of the intended one and then MULTIPLIES the
#: answer back out by 240 when it is labelled per day. The result is not a
#: noisy version of the right number, it is a different quantity wearing the
#: right unit -- and extrapolating it to an expiry turns a day's error into
#: "recalibrate 23 seconds from now". That was measured, not hypothesised: a
#: real A9 Pro on 2026-10-14 reported -8624 mg/day and a 0.00027 day expiry
#: from three rest windows in one sitting. Two runs the same day published an
#: empty expiry instead, because their slope happened to land under the
#: 0.05 mg/day significance gate -- the same input, silently disagreeing with
#: itself depending on how long the operator sat there.
#:
#: One day is the floor and it is not tuned: it is the shortest span for which
#: "per day" is not an extrapolation beyond the end of the data. A longer span
#: would be defensible too, but a day is the interval the rate is quoted over,
#: so it is the one claim that cannot be wrong by construction.
DRIFT_MIN_SPAN_DAYS = 1.0


#: D6 routing: the stable code each refusal/caveat message carries, matched
#: by message prefix. The Kotlin port and the golden generator map the same
#: prefixes; this table is the reference side of that contract. Codes match
#: $defs/calibrationRecord in schemas/node-frame.schema.json.
_CODE_BY_PREFIX = [
    ("no rest window", "no-rest-window"),
    ("implied gain", "gain-implausible"),
    ("|accel| varied", "gain-unstable"),
    ("orientation-independence was NOT", "single-attitude"),
    ("the gain differs by", "fixed-bias-signature"),
    ("gyro spent", "gyro-indeterminate"),
    ("a mg/day drift rate was NOT measured", "drift-span-too-short"),
]


def _iso_utc(epoch_seconds):
    """Epoch seconds -> 'YYYY-MM-DDTHH:MM:SSZ' (the schema's date-time)."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch_seconds))


def _coded(entries):
    """Attach each entry's stable D6 code: "code: message". Unmapped prose
    keeps its text -- it is never silenced, and a new message without a code
    is a generator-mapping bug that surfaces loudly downstream."""
    out = []
    for msg in entries:
        for prefix, code in _CODE_BY_PREFIX:
            if msg.startswith(prefix) or prefix in msg:
                out.append(f"{code}: {msg}")
                break
        else:
            out.append(msg)
    return out


@dataclass
class Calibration:
    """The result. A number, a confidence, and the reasons it might be wrong."""

    node_id: str
    measured_at: float | None = None

    # -- device ----------------------------------------------------------
    accel_gain: float | None = None
    accel_magnitude_mean: float | None = None
    accel_gain_spread_frac: float | None = None
    gyro_state: str = "unknown"            # quiet | loud | unknown
    gyro_floor_dps: float | None = None

    # -- site ------------------------------------------------------------
    site_floor_mg: float | None = None

    # -- expiry ----------------------------------------------------------
    #: How fast the offset moves, mg per day. A single static correction is
    #: sufficient at any instant; what it cannot do is stay sufficient, so the
    #: protocol measures its own expiry rather than implying it never has one.
    #: `None` unless the windows span at least `DRIFT_MIN_SPAN_DAYS` -- a rate
    #: in mg/day cannot be fitted to a session measured in minutes.
    drift_mg_per_day: float | None = None
    #: Days until the drift has moved the offset by the site floor, i.e. until
    #: the correction stops being better than the noise it is removing.
    recalibrate_after_days: float | None = None

    # -- clock -----------------------------------------------------------
    clock_offset_s: float | None = None

    # -- evidence --------------------------------------------------------
    rest_seconds: float = 0.0
    rest_windows: int = 0
    #: Every candidate rest window the run SAW, including the ones discarded for
    #: being shorter than `min_rest_s`. `rest_windows` counts only the RETAINED
    #: ones, so on its own it cannot say whether a run produced 2 windows because
    #: it was still twice, or because jitter fragmented one long stillness into
    #: five sub-30 s pieces that were dropped without comment. Measured on the
    #: same phone, same procedure: run 4 retained 4 windows, run 5 retained 2 --
    #: and until this field existed, nothing in the record could tell those
    #: apart. A dropped window is DATA, not a refusal, so it is published as a
    #: number rather than as a new caveat code: `seen > retained` is arithmetic
    #: a reader can do, and a new reason would have to travel through four
    #: tables (the routing table, the schema pattern, `ReasonLabels`, and the
    #: "exactly seven codes" assertion) to say the same thing.
    windows_seen: int = 0
    #: How far apart the attitudes of the rest windows were. The gain is only
    #: demonstrably orientation-independent if this is not ~0.
    orientation_spread_deg: float | None = None
    confidence: str = "none"               # none | low | medium | high
    refused: list = field(default_factory=list)
    #: D6 (docs/phase1-decisions.md): reasons that QUALIFY a usable calibration
    #: without invalidating it -- the gain stands, its scope is stated. Distinct
    #: from `refused`, the reasons a calibration was NOT taken; a usable record
    #: never carries one.
    caveats: list = field(default_factory=list)
    #: Unit gravity direction of the FIRST rest window -- the attitude the
    #: gain was fitted at ($defs/calibrationRecord.attitude.reference_g).
    reference_g: list | None = None
    provenance: dict = field(default_factory=dict)

    @property
    def usable(self) -> bool:
        """True only when a gain was actually measured and trusted."""
        return self.accel_gain is not None and self.confidence != "none"

    @property
    def cannot_tell(self) -> bool:
        """The first-class 'I do not know'. Not an error state."""
        return not self.usable

    def to_record(self) -> dict:
        """The registry record, EXACTLY `$defs/calibrationRecord`
        (schemas/node-frame.schema.json) -- same keys, same names, nothing
        extra. That was claimed in this docstring once without being measured
        and the dump differed from the schema in nine places; the claim is now
        enforced mechanically by `test_calibrate.py`, which loads the schema
        file and asserts the key sets against it.

        Unmeasured objects are OMITTED, never null: absence is the one honest
        encoding of "not measured". The fuller diagnostic dump -- node_id,
        usable, cannot_tell, the evidence block, the module's own field
        names -- is `to_diagnostic()`.

        N22 -- and an object that measured NOTHING produces NO RECORD at all,
        which is the empty dict. `measured_at is None` is the discriminator, and
        it must be `is None` and not truthiness: the first observation lands at
        `measured_at == 0.0`, which is falsy and is a real measurement.

        Why this is not "a record missing one key". Measured: at zero
        observations this used to emit `{status, measured_by, confidence,
        refused}` -- an object that LOOKS like a record, and that the schema
        REFUSES, because `measured_at_utc` is required. So the degenerate case
        produced exactly the shape D6 exists to prevent: something that asserts
        a measurement happened when none did, caught only later and by someone
        else. The schema already states the right encoding in `status`'s own
        description -- "Distinct from this object's ABSENCE, which means never
        measured" -- so absence is what this returns. `tool/check/
        schema_records.py` pins it: the empty record must exist, and must NOT
        validate, so it can never be pasted into a registry as one.
        """
        if self.measured_at is None:
            return {}
        record = {"status": "calibrated" if self.usable else "refused"}
        record["measured_at_utc"] = _iso_utc(self.measured_at)
        record["measured_by"] = (
            "node/noise/calibrate.py (offline reference; human transcription pending)"
        )
        record["confidence"] = self.confidence
        if self.accel_gain is not None:
            record["device"] = {
                "accel_gain": self.accel_gain,
                "accel_gain_spread_frac": self.accel_gain_spread_frac,
                "gyro_state": self.gyro_state,
                "gyro_floor_dps": self.gyro_floor_dps,
            }
        if self.site_floor_mg is not None:
            record["site"] = {
                "noise_floor_mg": self.site_floor_mg,
                "site_floor_band": "1-8",
            }
        if self.reference_g is not None and self.orientation_spread_deg is not None:
            record["attitude"] = {
                "reference_g": self.reference_g,
                "orientation_spread_deg": self.orientation_spread_deg,
            }
        if self.drift_mg_per_day is not None or self.recalibrate_after_days is not None:
            expiry = {}
            if self.drift_mg_per_day is not None:
                expiry["drift_mg_per_day"] = self.drift_mg_per_day
            if self.recalibrate_after_days is not None:
                expiry["recalibrate_after_days"] = self.recalibrate_after_days
            record["expiry"] = expiry
        # D6: status is binary and derived; `refused[]` belongs to refused
        # records ONLY -- a usable record's scoping reasons travel in
        # `caveats[]` instead, so `status` and the reason lists can never
        # contradict each other.
        if not self.usable:
            record["refused"] = _coded(self.refused)
        if self.caveats:
            record["caveats"] = _coded(self.caveats)
        return record

    def to_diagnostic(self) -> dict:
        """The full operator dump: the module's own field names, the evidence
        block, the derived booleans. Deliberately NOT the registry record --
        it carries keys `$defs/calibrationRecord` forbids (node_id, usable,
        cannot_tell, clock_offset_s, evidence) and predates it. Read
        `to_record()` for what a registry transcribes; read this for
        everything an operator asks next."""
        return {
            "node_id": self.node_id,
            "measured_at": self.measured_at,
            "device": {
                "accel_gain": self.accel_gain,
                "accel_magnitude_mean": self.accel_magnitude_mean,
                "gain_spread_frac": self.accel_gain_spread_frac,
                "gyro_state": self.gyro_state,
                "gyro_floor_dps": self.gyro_floor_dps,
            },
            "site": {"noise_floor_mg": self.site_floor_mg},
            "expiry": {
                "drift_mg_per_day": self.drift_mg_per_day,
                "recalibrate_after_days": self.recalibrate_after_days,
            },
            "clock_offset_s": self.clock_offset_s,
            "confidence": self.confidence,
            "usable": self.usable,
            "cannot_tell": self.cannot_tell,
            "status": "calibrated" if self.usable else "refused",
            "refused": _coded(self.refused),
            "caveats": _coded(self.caveats),
            "evidence": {
                "rest_seconds": self.rest_seconds,
                "rest_windows": self.rest_windows,
                "windows_seen": self.windows_seen,
                "orientation_spread_deg": self.orientation_spread_deg,
                **self.provenance,
            },
        }

    def to_json(self) -> str:
        return json.dumps(self.to_record(), indent=2, sort_keys=True)


def schema_gap() -> list:
    """What the data model could not express, and what happened to each item.

    Found by this module on 2026-10-13 and reported rather than patched --
    `schemas/` was not this module's to edit, so the finding was recorded here
    for the next wave to inherit. It was patched on main the same day (schemas/
    node-registry.schema.json + `$defs/calibrationRecord`); the history stays
    so the next reader knows the gap was real and is not a strawman. Every
    entry below was checked against the files, not remembered.
    """
    return [
        "CLOSED (schemas/node-registry.schema.json): config/nodes.json now has"
        " a schema of its own -- the envelope is validated, underscore keys are"
        " commentary by rule, and the per-entry shape still $refs"
        " $defs.nodeDescriptor of schemas/node-frame.schema.json so the"
        " registry and the frame cannot drift. (A node IS a legitimate"
        " `waveform` source under source-descriptor.schema.json, so the"
        " missing `kind` member was never the gap: the entry was.)",
        "CLOSED ($defs/calibrationRecord): `calibrated` was a bare boolean"
        " (net/src/types.ts, schemas/node-frame.schema.json) whose description"
        " already said 'Set by a recorded offline calibration, never inferred'"
        " -- the intent was right and the type was too small. A boolean cannot"
        " BE the record: it asserted 'calibrated' with nowhere for the gain,"
        " the noise floor, the date, the confidence or who measured it. The"
        " boolean is replaced by a calibration object the human transcribes"
        " into the registry; the wire frame is unchanged.",
        "CLOSED (calibration.device.accel_gain): the per-device gain -- the"
        " single number that removes the 90 mg phantom offset -- has a field.",
        "CLOSED (calibration.attitude): the ATTITUDE at which a gain was"
        " measured is recorded (reference gravity vector + spread), so a gain"
        " valid at only one attitude can say so. The registry had latitude,"
        " longitude and elevation_m -- position on the planet -- and nothing"
        " about position in gravity.",
        "CLOSED (calibration.device | calibration.site): a DEVICE property"
        " (gain, gyro) and a SITE property (noise floor) are separate objects."
        " They expire for different reasons -- the gain when the hardware"
        " changes, the floor when the phone moves -- and one field cannot"
        " carry both.",
        "CLOSED (calibration.status + refused[]): a REFUSAL is first-class."
        " status 'refused' with the protocol's reasons is distinct from the"
        " object's ABSENCE ('not measured yet') -- `calibrated: false` could"
        " not distinguish the two, which are different states with different"
        " next actions.",
        "CLOSED (calibration.expiry): drift_mg_per_day and"
        " recalibrate_after_days have a home. A calibration had a date but no"
        " duration, so nothing could go stale visibly -- the same failure as"
        " the bare boolean, one level further out.",
        "REOPENED AND RE-CLOSED (2026-10-14, measured): to_record()'s claim"
        " of schema acceptance was closed over a claim that was never"
        " measured -- the dump differed from $defs/calibrationRecord in"
        " NINE measured places (six keys the schema forbids: node_id,"
        " usable, cannot_tell, clock_offset_s, evidence, measured_at; two"
        " required keys missing: measured_at_utc, measured_by; one wrong"
        " name: gain_spread_frac vs accel_gain_spread_frac; plus a missing"
        " attitude block). to_record() now emits exactly the schema's shape"
        " and test_calibrate.py enforces it mechanically by loading the"
        " schema file and asserting the key sets -- the measurement"
        " replaces the prose.",
        "CLOSED (alert-record v3, N12): the alert record magnitude now carries"
        " `uncalibrated` as a required boolean, visible without drilling into"
        " the provenance stamp. Authoritative sources: false. Community"
        " detections: the node's own claim, verified by the NET (a node may"
        " never self-declare calibrated). schema_version bumped 2→3; v2"
        " readers reject v3 by design.",
    ]


class Calibrator:
    """Feed it frames; it decides when the phone is at rest and measures it.

    O(1) per sample, bounded memory. Rest is judged the same way the detector
    judges quiet -- the band-passed envelope against the measured floor, plus
    the gyro -- so the two modules cannot disagree about what "still" means.
    """

    def __init__(self, node_id: str = "unknown", rate_hz: float = 20.0,
                 min_rest_s: float = 30.0, band=(1.0, 8.0),
                 floor_gate_g: float = 0.00766,
                 gyro_quiet_dps: float = GYRO_QUIET_DPS):
        self.node_id = node_id
        self.min_rest_s = min_rest_s
        self.floor_gate_g = floor_gate_g
        self.gyro_quiet_dps = gyro_quiet_dps
        fs = max(rate_hz, 1.0)
        self._hp = [Biquad("highpass", band[0], fs) for _ in range(3)]
        self._lp = [Biquad("lowpass", band[1], fs) for _ in range(3)]
        self._env = [Envelope(0.25, fs) for _ in range(3)]

        self._t0: float | None = None
        self._last_t: float | None = None
        self._still_since: float | None = None
        self._drift_since: float | None = None

        # per-window accumulators. The accel and linear **vectors** are summed
        # as well as the |accel| scalar, because the gravity direction
        # `accel - linear` is what tells the protocol whether it ever saw a
        # second attitude -- see ORIENTATION_MIN_SPREAD_DEG.
        self._w_n = 0
        self._w_accel = 0.0
        self._w_gyro2 = 0.0
        self._w_env2 = 0.0
        self._w_avec = [0.0, 0.0, 0.0]
        self._w_lvec = [0.0, 0.0, 0.0]

        # committed windows: (t_start, t_end, seconds, n, |accel|, gyro_rms,
        # env_rms, accel_vector, linear_vector). A deque with maxlen, and only
        # windows that already qualify, because a node daemon runs for months
        # and a plain list would grow forever. The OLDEST windows are the ones
        # evicted, which is the right end: if a device's gain drifts over a
        # year, recent windows describe it better.
        self._windows: deque = deque(maxlen=WINDOW_MAX)
        #: Every rest period seen, including the ones too short to qualify --
        #: kept as counters so the refusal message can still be specific.
        self.windows_seen = 0
        self.rest_seconds_seen = 0.0
        self.samples = 0
        self._gyro_quiet_s = 0.0
        self._gyro_loud_s = 0.0

    # -- internals ---------------------------------------------------------

    def _commit_window(self, t_start: float, t_end: float) -> None:
        if self._w_n <= 0:
            return
        seconds = t_end - t_start
        self.windows_seen += 1
        self.rest_seconds_seen += seconds
        if seconds >= self.min_rest_s:
            n = self._w_n
            self._windows.append((
                t_start, t_end, seconds, n,
                self._w_accel / n,                                # |accel| mean
                math.sqrt(self._w_gyro2 / n),                     # gyro rms
                math.sqrt(self._w_env2 / n),                      # env rms
                [v / n for v in self._w_avec],                    # accel vector
                [v / n for v in self._w_lvec],                    # linear vector
            ))
        self._w_n = 0
        self._w_accel = self._w_gyro2 = self._w_env2 = 0.0
        self._w_avec = [0.0, 0.0, 0.0]
        self._w_lvec = [0.0, 0.0, 0.0]

    # -- public ------------------------------------------------------------

    def observe(self, t: float, ax: float, ay: float, az: float,
                lx: float, ly: float, lz: float,
                gx: float = 0.0, gy: float = 0.0, gz: float = 0.0) -> None:
        self.samples += 1
        if self._t0 is None:
            self._t0 = t
        dt = 1.0 / 20.0
        if self._last_t is not None:
            d = t - self._last_t
            if 0.0 < d < 1.0:
                dt = d
        self._last_t = t

        accel_mag = math.sqrt(ax * ax + ay * ay + az * az)
        gyro_dps = math.degrees(math.sqrt(gx * gx + gy * gy + gz * gz))
        env = math.sqrt(sum(
            self._env[i].step(self._lp[i].step(self._hp[i].step(v))) ** 2
            for i, v in enumerate((lx, ly, lz))))

        if gyro_dps <= self.gyro_quiet_dps:
            self._gyro_quiet_s += dt
        else:
            self._gyro_loud_s += dt

        still = env / G0 < self.floor_gate_g
        if still:
            if self._still_since is None:
                self._still_since = t
            self._w_n += 1
            self._w_accel += accel_mag
            self._w_gyro2 += gyro_dps * gyro_dps
            self._w_env2 += (env / G0) ** 2
            for i, v in enumerate((ax, ay, az)):
                self._w_avec[i] += v
            for i, v in enumerate((lx, ly, lz)):
                self._w_lvec[i] += v
        else:
            if self._still_since is not None:
                self._commit_window(self._still_since, t)
            self._still_since = None

    def windows(self) -> list:
        """The retained rest windows, for an operator asking "did it rest?".

        The verdict is a summary; when it is *not* what was expected, the next
        question is always which window spoiled it. Returning the windows is
        cheaper than asking someone to re-run with a debugger.

        `tilt_deg` is the angle between this window's gravity direction and the
        first window's. It is what shows whether the device was ever at a
        second attitude -- see `ORIENTATION_MIN_SPREAD_DEG`.
        """
        out = []
        ref = None
        for w in self._windows:
            up = _unit([w[7][i] - w[8][i] for i in range(3)])
            if up is None:
                tilt = None
            else:
                if ref is None:
                    ref = up
                tilt = math.degrees(math.acos(max(-1.0, min(1.0,
                    sum(up[i] * ref[i] for i in range(3))))))
            out.append({
                "t_start": w[0],
                "t_end": w[1],
                "seconds": w[2],
                "accel_mean": w[4],
                "implied_gain": G0 / w[4] if w[4] else None,
                "gyro_rms_dps": w[5],
                "env_rms_mg": w[6] * 1000.0,
                "tilt_deg": tilt,
                "samples": w[3],
            })
        return out

    def orientation_spread_deg(self) -> float | None:
        """How far apart the attitudes of the rest windows were, in degrees.

        Uses the mean resultant length of the per-window gravity unit vectors:
        identical attitudes give 0 deg, a spread of attitudes gives more. `None`
        when there are no usable windows. See `ORIENTATION_MIN_SPREAD_DEG` for
        why this is measured at all.

        Note the resultant is `|mean(u_i)|` and must NOT be normalised: its
        length is the whole measurement. An earlier revision normalised it and
        then took `acos` of a unit vector, which is 0 by construction -- the
        check read "0.0 deg" for three deliberately different attitudes and the
        refusal below it could never fire. A test that only asserted "the
        refusal appears when I expect it" would have passed, because the
        refusal is supposed to appear; the bug was that it also appeared when
        the claim WAS earned.
        """
        ups = []
        for w in self._windows:
            up = _unit([w[7][i] - w[8][i] for i in range(3)])
            if up is not None:
                ups.append(up)
        if len(ups) < 2:
            return 0.0 if ups else None
        resultant = [sum(u[i] for u in ups) / len(ups) for i in range(3)]
        r = math.sqrt(sum(c * c for c in resultant))
        return math.degrees(math.acos(max(-1.0, min(1.0, r))))

    def result(self) -> Calibration:
        """Close the last window and produce the verdict."""
        if self._still_since is not None and self._last_t is not None:
            self._commit_window(self._still_since, self._last_t)
            self._still_since = None

        cal = Calibration(node_id=self.node_id, measured_at=self._last_t)
        good = list(self._windows)
        cal.rest_windows = len(good)
        # N26: publish what was SEEN next to what was kept. Set before the
        # `if not good` early return so the all-rejected case reports it too.
        cal.windows_seen = self.windows_seen
        cal.rest_seconds = sum(w[2] for w in good)

        if not good:
            cal.refused.append(
                f"no rest window of at least {self.min_rest_s:.0f}s was observed "
                f"({self.windows_seen} shorter windows seen, "
                f"{self.rest_seconds_seen:.0f}s total) -- the phone was never "
                f"demonstrably still, so nothing can be said about it")
            cal.confidence = "none"
            return cal

        means = [w[4] for w in good]
        mean = sum(means) / len(means)
        spread = (math.sqrt(sum((m - mean) ** 2 for m in means) / len(means))
                  / mean) if mean else 1.0
        cal.accel_magnitude_mean = mean
        cal.accel_gain_spread_frac = spread
        cal.accel_gain = G0 / mean if mean else None
        cal.orientation_spread_deg = self.orientation_spread_deg()
        cal.reference_g = _unit([good[0][7][i] - good[0][8][i] for i in range(3)])

        # gyro state: a device property, and it has two of them
        total_g = self._gyro_quiet_s + self._gyro_loud_s
        if total_g > 0:
            quiet_frac = self._gyro_quiet_s / total_g
            cal.gyro_floor_dps = sum(w[5] for w in good) / len(good)
            if quiet_frac >= GYRO_QUIET_FRAC:
                cal.gyro_state = "quiet"
            elif quiet_frac <= GYRO_LOUD_FRAC:
                cal.gyro_state = "loud"
            else:
                cal.gyro_state = "unknown"
                cal.caveats.append(
                    f"gyro spent {quiet_frac*100:.0f}% of the time in its quiet "
                    f"state -- that is neither quiet (needs "
                    f"{GYRO_QUIET_FRAC*100:.0f}%) nor loud (needs "
                    f"{GYRO_LOUD_FRAC*100:.0f}% or less), so no gyro-based "
                    f"conclusion is offered")

        # site floor: the in-band envelope RMS over the rest windows, in mg.
        # Combined as a true RMS (sqrt of the pooled mean square), not as a mean
        # of per-window RMSes -- averaging RMSes across windows of unequal
        # length weights a short window as heavily as a long one.
        n_tot = sum(w[3] for w in good)
        env_ms = sum((w[6] ** 2) * w[3] for w in good) / n_tot if n_tot else 0.0
        cal.site_floor_mg = math.sqrt(env_ms) * 1000.0

        # -- expiry --------------------------------------------------------
        # A static correction is sufficient at any instant and does not stay
        # sufficient: the residual it leaves is the drift of the offset since
        # the fit, so the drift rate IS the expiry date. Measured independently
        # over the archive at 3.25 mg/day, which puts the correction out of
        # date in about a day -- worth saying, and invisible without this.
        #
        # But a per-day rate is only a measurement over a per-day span, and the
        # span is the thing this has to earn. Three rest windows inside one
        # guided session span minutes; the slope fitted to them is divided by
        # minutes and *reported* per day, which is an extrapolation past the
        # end of the data wearing a rate's units. See `DRIFT_MIN_SPAN_DAYS`.
        # Below the floor the answer is NO expiry, and the caveat below says
        # why -- absence with a stated reason, which is what this protocol does
        # everywhere else it cannot tell.
        #
        # N25: and "everywhere" has to include the case this guard SKIPS.
        # Before N25, `len(good) < 3` fell through to nothing: a two-window run
        # -- an ordinary outcome, not a corner case, and the shape run 5 of the
        # A9 Pro actually landed on -- carried a bare omission of the expiry,
        # while a three-window run carried the reason above. That is the defect
        # this round kept killing, one level deeper: a reason that is never
        # generated at all. So the guard now states why it skipped the fit. The
        # code is the same cause-agnostic one (docs/phase1-decisions.md defines
        # `drift-span-too-short` as "no expiry was measurable"), and the message
        # names the specific cause: too few windows to fit, not a span too short
        # to divide by.
        if len(good) >= 3:
            t_days = [(w[0] - good[0][0]) / 86400.0 for w in good]
            span = t_days[-1]
            if span < DRIFT_MIN_SPAN_DAYS:
                # Report the span in the unit that makes it legible: a guided
                # session is ~6 min and "0.0 h" would read as a broken
                # measurement rather than as the reason for the refusal.
                hrs = span * 24.0
                span_s = (f"{hrs:.1f} h" if hrs >= 1.0
                          else f"{hrs*60:.0f} min")
                cal.caveats.append(
                    f"a mg/day drift rate was NOT measured: the {len(good)} "
                    f"rest windows span {span_s}, less than the "
                    f"{DRIFT_MIN_SPAN_DAYS:.0f} day that 'per day' needs. A "
                    f"slope fitted over minutes and reported per day is an "
                    f"extrapolation, not a measurement, so no expiry date is "
                    f"offered -- a phone left in place overnight is what "
                    f"measures this, not a guided session")
            else:
                offs = [(w[4] - G0) / G0 * 1000.0 for w in good]
                mt, mo = sum(t_days) / len(t_days), sum(offs) / len(offs)
                den = sum((t - mt) ** 2 for t in t_days)
                if den > 0.0:
                    slope = sum((t - mt) * (o - mo)
                                for t, o in zip(t_days, offs)) / den
                    cal.drift_mg_per_day = slope
                    if abs(slope) > 0.05 and cal.site_floor_mg:
                        cal.recalibrate_after_days = cal.site_floor_mg / abs(slope)
        else:
            # N25: 1 or 2 rest windows -- one point is not a trend, and two
            # give a line with no residual to check -- so no per-day rate can
            # be fitted. The absence is STATED, not silent.
            plural = "s" if len(good) != 1 else ""
            cal.caveats.append(
                f"a mg/day drift rate was NOT measured: only {len(good)} "
                f"rest window{plural} {'were' if plural else 'was'} retained, "
                f"fewer than the 3 a per-day rate needs. A slope fitted to so "
                f"few points is an extrapolation, not a measurement, so no "
                f"expiry date is offered -- a phone left in place overnight is "
                f"what measures this, not a guided session")

        # -- refusals ------------------------------------------------------
        if cal.accel_gain is not None and not (
                GAIN_PLAUSIBLE[0] <= cal.accel_gain <= GAIN_PLAUSIBLE[1]):
            cal.refused.append(
                f"implied gain {cal.accel_gain:.4f} is outside the plausible "
                f"range {GAIN_PLAUSIBLE} -- this is a broken or mis-scaled "
                f"sensor, not a calibration")
            cal.accel_gain = None
        if spread > GAIN_STABLE_FRAC:
            cal.refused.append(
                f"|accel| varied by {spread*100:.2f}% across rest windows, over "
                f"the {GAIN_STABLE_FRAC*100:.0f}% that makes it a constant -- "
                f"the device was not demonstrably still")

        # The orientation claim is the one that is easiest to inherit for free
        # and hardest to earn, so it is refused explicitly rather than assumed.
        same_attitude = (cal.orientation_spread_deg is not None
                         and cal.orientation_spread_deg
                         < ORIENTATION_MIN_SPREAD_DEG)
        if same_attitude:
            if len(good) == 1:
                why = ("every rest window was the same window, so there was "
                       "never a second attitude to compare against")
            else:
                why = (f"all {len(good)} rest windows were within "
                       f"{cal.orientation_spread_deg:.1f} deg of one attitude")
            cal.caveats.append(
                f"orientation-independence was NOT demonstrated: {why}. The "
                f"gain is known for THIS attitude only. A scale error and a "
                f"fixed bias read identically at one attitude -- picking the "
                f"phone up and putting it down differently is what separates "
                f"them, and that did not happen here")
        elif spread > GAIN_STABLE_FRAC:
            # Large attitude spread AND large |accel| spread is not noise, it is
            # a signature. An offset that rotates with the device (a scale
            # error) yields ONE gain at every attitude. An offset fixed in the
            # device frame (a bias) yields a different gain at each, because
            # only its projection onto gravity shows up in |accel|. Naming the
            # signature is worth more than reporting the spread, because the
            # two look identical in the numbers and need different responses.
            cal.refused.append(
                f"the gain differs by {spread*100:.2f}% between attitudes that "
                f"differ by {cal.orientation_spread_deg:.0f} deg -- the "
                f"signature of an offset that does NOT rotate with the device "
                f"(a fixed bias), not a scale error. A scale error gives one "
                f"gain at every attitude. This gain is therefore "
                f"attitude-dependent: re-measure it whenever the phone is "
                f"moved, and do not use it to compare amplitudes across "
                f"attitudes")

        # -- confidence ----------------------------------------------------
        # The ladder is computed first, then the orientation cap is applied as
        # a CAP and never as a floor: a single attitude means "no better than
        # low", it does not mean "at least low". An earlier revision assigned
        # `low` directly and so *raised* a verdict the spread had already sent
        # to `none`.
        if cal.accel_gain is None:
            conf = "none"
        elif (len(good) >= 5 and spread <= 0.001 and cal.rest_seconds >= 300):
            conf = "high"
        elif len(good) >= 3 and spread <= 0.003 and cal.rest_seconds >= 120:
            conf = "medium"
        elif spread <= GAIN_STABLE_FRAC:
            conf = "low"
        else:
            conf = "none"
        if same_attitude and conf != "none":
            conf = "low"
        cal.confidence = conf

        cal.provenance = {
            "band_hz": "1-8",
            "floor_gate_g": self.floor_gate_g,
            "min_rest_s": self.min_rest_s,
            "samples_seen": self.samples,
            "method": "accel_gain = G0 / mean(|accel|) over rest windows",
            "orientation_claim": "a phone at rest must read |accel| == G0 at "
                                 "any attitude, so the gain survives the phone "
                                 "being picked up and put down. Demonstrated "
                                 "only when orientation_spread_deg exceeds "
                                 f"{ORIENTATION_MIN_SPREAD_DEG} deg; otherwise "
                                 "the gain is known for one attitude.",
            "site_floor_is": "in-band (1-8 Hz) 3-axis envelope RMS, the same "
                             "quantity detect.py's floor gate compares against. "
                             "Not the broadband RMS in "
                             "docs/noise-characterisation.md (3.83 mg), which "
                             "includes sub-1 Hz tilt the detector discards.",
        }
        return cal

    def check(self, t: float, ax: float, ay: float, az: float,
              calibrated_mean: float | None = None) -> str | None:
        """Has the device changed under us since it was calibrated?

        Returns a reason string when the calibration is no longer valid, else
        None. This is the cheap half of the protocol: a node that cannot detect
        its own invalidation will keep reporting a stale gain forever, and a
        stale gain is worse than no gain because it carries the authority of
        having been measured.

        Two decisions worth stating:

        * It watches `|accel|`, not the band-passed signal. A genuine ground
          motion does *not* change `|accel|` at rest -- the phone is still
          lying there, gravity is still 1 g -- so an earthquake cannot trip
          this alarm. What trips it is the sensor's own scale changing.
        * The alarm re-arms after firing rather than repeating every sample.
          A per-sample repeat would be a log flood, and a node that cries wolf
          at 20 Hz gets muted.
        """
        if calibrated_mean is None or calibrated_mean <= 0:
            return None
        mag = math.sqrt(ax * ax + ay * ay + az * az)
        off = abs(mag - calibrated_mean) / calibrated_mean
        if off <= DRIFT_ALERT_FRAC:
            self._drift_since = None
            return None
        if self._drift_since is None:
            self._drift_since = t
            return None
        held = t - self._drift_since
        if held >= DRIFT_ALERT_S:
            # re-arm: one alert per DRIFT_ALERT_S while the deviation persists
            self._drift_since = t
            return (f"|accel| has been {off*100:.2f}% from the calibrated "
                    f"{calibrated_mean:.4f} m/s^2 for {held:.0f}s "
                    f"-- recalibrate")
        return None


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def run_stream(stream, node_id="VREM-S", rate_hz=20.0, min_rest_s=30.0):
    cal = Calibrator(node_id=node_id, rate_hz=rate_hz, min_rest_s=min_rest_s)
    for f in stream:
        cal.observe(*f)
    return cal.result()


def main(argv=None) -> int:
    import argparse
    from detect import iter_csv, iter_db
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--csv")
    src.add_argument("--db")
    ap.add_argument("--immutable", action="store_true")
    ap.add_argument("--node", default="VREM-S")
    ap.add_argument("--min-rest-s", type=float, default=30.0)
    ap.add_argument("--windows", action="store_true",
                    help="list the rest windows the verdict is built from")
    ap.add_argument("--gap", action="store_true",
                    help="also print what the schema cannot express")
    args = ap.parse_args(argv)

    stream = (iter_csv(args.csv) if args.csv
              else iter_db(args.db, immutable=args.immutable))
    cal = Calibrator(node_id=args.node, min_rest_s=args.min_rest_s)
    for f in stream:
        cal.observe(*f)
    result = cal.result()

    print(result.to_json())
    if result.cannot_tell:
        print("\nverdict: CANNOT TELL — this is a valid answer, not a failure.")
        for r in result.refused:
            print(f"  refused: {r}")
    else:
        print(f"\nverdict: gain {result.accel_gain:.5f} at confidence "
              f"{result.confidence.upper()}")
        for r in result.refused:
            print(f"  caveat: {r}")

    if args.windows:
        wins = cal.windows()
        spread = result.orientation_spread_deg
        print(f"\nrest windows ({len(wins)} retained of "
              f"{cal.windows_seen} periods seen; attitudes spread "
              f"{spread:.1f} deg)" if spread is not None else
              f"\nrest windows ({len(wins)} retained of "
              f"{cal.windows_seen} periods seen):")
        print(f"  {'#':>3}  {'seconds':>9}  {'|accel| m/s2':>13}  "
              f"{'gain':>8}  {'gyro dps':>9}  {'env mg':>7}  {'tilt deg':>8}")
        for i, w in enumerate(wins, 1):
            tilt = "-" if w["tilt_deg"] is None else f"{w['tilt_deg']:.1f}"
            print(f"  {i:>3}  {w['seconds']:>9.1f}  {w['accel_mean']:>13.6f}  "
                  f"{w['implied_gain']:>8.5f}  {w['gyro_rms_dps']:>9.3f}  "
                  f"{w['env_rms_mg']:>7.3f}  {tilt:>8}")

    if args.gap:
        print("\nwhat the current data model cannot store:")
        for i, g in enumerate(schema_gap(), 1):
            print(f"  {i}. {g}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Schema validation for the records and schemas that live in this repository.

WHY THIS EXISTS
---------------
"Accepted by $defs/calibrationRecord" was asserted in three places --
calibrate.py's to_record() docstring, Calibration.kt's toRecord(), and
net/src/types.ts's NodeCalibration -- and measured in none. On main @ bdce83d
the repository was ALL GREEN while docs/node-app-calibration.md shipped three
records its own schema rejects, and while the reference's own serialiser failed
the schema in eight ways. The suites could not see it because no suite had ever
validated an instance: net/test/node.test.ts asserts the schema's STRUCTURE,
and node/noise/test_calibrate.py's schema-gap test asserts that the string
"schemas/" appears in the module source.

There was a second, structural reason. Every schema here carries a URN $id and
$refs its neighbours by URN, so validating anything requires a registry that
maps those URNs to the local files. Nothing had one, so nothing could resolve --
a $ref that reaches for urn:vrem:schema:provenance:2 over the network is not a
schema you can check. This suite builds that registry.

So this suite is the arbiter. A record this repository ships, the output of the
reference that produces it, and the schemas themselves are all validated. After
this suite lands, a record its own schema rejects turns the gate RED instead of
leaving prose to explain it.

WHAT IT VALIDATES (all fatal)
-----------------------------
  * every schemas/*.schema.json parses, carries an $id, and every $ref in it
    resolves inside the registry
  * the calibration records in docs/node-app-calibration.md section 7 against
    $defs/calibrationRecord
  * node/fixtures/daemon-frame.json against the frame schema root
  * a FRESH, live to_record() out of node/noise/calibrate.py against
    $defs/calibrationRecord -- live, so the pin below cannot go stale against a
    reference that changed under it
  * the caveats contract: the producer's "code: message" form is accepted and a
    bare or invented code is not

WHAT IT REPORTS WITHOUT FAILING
-------------------------------
  measured_at_utc values that are not RFC 3339 instants. The schema annotates
  format: date-time, and JSON Schema does NOT assert format unless a validator
  opts in -- so these records satisfy every constraint the schema enforces. The
  mismatch is printed by name on every run anyway, because a gap that is named
  every run cannot hide behind the word "stated". Fix is N21's export timestamp.

STRICT, NOT PINNED -- and how the pin came down
----------------------------------------------
This suite was first written while to_record()'s docstring claimed schema
acceptance without measuring it: the dump carried node_id, usable, cannot_tell,
clock_offset_s, measured_at and an evidence block, named the gain spread
`gain_spread_frac` where the schema says `accel_gain_spread_frac`, and omitted
attitude entirely. Eight divergences were pinned with a named shrink condition,
because the claim fix belonged to another lane.

The fix landed (`50b1b81`) and the pin did its job: seven divergences vanished
and the suite said so out loud instead of staying quietly green. The dump is now
`to_diagnostic()`, `to_record()` is schema-true, and the pin is gone. The live
check below is STRICT -- the reference's own output must BE a valid
calibrationRecord, with no allowance list.

One artefact, stated so it is not mistaken for a defect: a hand-built
Calibration with measured_at=None omits measured_at_utc and is therefore not a
valid record. That is correct -- an object that never measured has no instant to
report, and D6's rule is that unmeasured things are omitted rather than nulled.
The probe below sets measured_at, so it exercises the shape the Calibrator
actually produces.

Read-only. Never edits a file. Exit 0 = every fatal check passed.
"""
import json
import re
import sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True

from jsonschema import Draft202012Validator  # noqa: E402
from referencing import Registry, Resource  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SCHEMAS = ROOT / "schemas"
FRAME_URN = "urn:vrem:schema:node-frame:1"
DOC_PATH = ROOT / "docs" / "node-app-calibration.md"
FIXTURE_PATH = ROOT / "node" / "fixtures" / "daemon-frame.json"

#: The three codes D6's routing table assigns to caveats, and the form the
#: producer emits them in (node/noise/calibrate.py _coded()).
CAVEAT_CODES = ("single-attitude", "gyro-indeterminate", "drift-span-too-short")

passed = 0
failed = 0


def ok(label, detail=""):
    global passed
    passed += 1
    print(f"  ok    {label}{(' -- ' + detail) if detail else ''}")


def bad(label, detail=""):
    global failed
    failed += 1
    print(f"  FAIL  {label}{(' -- ' + detail) if detail else ''}")


class Unresolvable:
    """Stands in for a validator whose $ref cannot be resolved.

    A ``None`` would crash callers on ``None.iter_errors()`` -- an
    ``AttributeError`` with the same ambiguity as a traceback: the caller
    does not know whether the schema was missing or the suite is broken.
    Instead, every dependent check reports its own FAIL with its own label,
    and this shim yields the one synthetic error that makes ``not
    list(iter_errors(x))`` evaluate to ``False``.
    """
    def __init__(self, reason): self.reason = reason
    def iter_errors(self, instance):
        class _E:
            path = ()
            validator = "unresolvable"
            message = ""
        yield _E()


def validator_at(registry, pointer, label):
    """Build a validator for a JSON pointer into the frame schema.

    A broken pointer is a finding to REPORT, never an exception for the gate to
    die of: a suite that crashes leaves an ambiguous exit code, and an
    ambiguous gate is the thing this suite exists to replace. Measured: removing
    ``caveats`` from ``calibrationRecord`` once crashed the suite with
    ``PointerToNowhere`` instead of reporting the six checks that then failed.

    The fix: resolve the pointer EAGERLY (``Draft202012Validator`` resolves
    ``$ref`` lazily at ``iter_errors()`` time, so a ``try`` around construction
    never catches anything).  The sentinel keeps the suite running so every
    dependent check reports its own failure in its own words.
    """
    try:
        registry.resolver().lookup(f"{FRAME_URN}#{pointer}")
    except Exception as exc:
        bad(label, f"the schema has no {pointer} ({type(exc).__name__})")
        return Unresolvable(str(exc))
    return Draft202012Validator({"$ref": f"{FRAME_URN}#{pointer}"},
                                registry=registry)


def load_registry():
    """Every schema in schemas/, keyed by its URN $id, so a $ref to a neighbour
    resolves to the file on disk instead of to the network."""
    resources, docs = [], {}
    for path in sorted(SCHEMAS.glob("*.schema.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        docs[path.name] = doc
        uid = doc.get("$id")
        if uid:
            resources.append((uid, Resource.from_contents(doc)))
    return Registry().with_resources(resources), docs


def walk_refs(node, found=None):
    if found is None:
        found = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref" and isinstance(value, str):
                found.append(value)
            else:
                walk_refs(value, found)
    elif isinstance(node, list):
        for item in node:
            walk_refs(item, found)
    return found


def extract_doc_records(text):
    m = re.search(r"^## 7\. The on-device runs.*?^```json\n(.*?)^```",
                  text, re.S | re.M)
    if not m:
        raise SystemExit(f"could not find the section-7 json fence in {DOC_PATH}")
    return json.loads(m.group(1))


def is_rfc3339(value):
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def main():
    registry, docs = load_registry()
    print(f"registry {len(docs)} schema(s) from {SCHEMAS.relative_to(ROOT)}/")

    # -- 0. the schemas themselves resolve --------------------------------
    print("\nschemas/ -- parse, $id, and every $ref resolvable offline")
    broken, checked = [], 0
    for name, doc in docs.items():
        uid = doc.get("$id")
        if not uid:
            broken.append(f"{name}: no $id")
            continue
        # A bare fragment (#/$defs/x) resolves only against a base URI, so each
        # document is resolved against its own $id -- which is also what a
        # consumer holding the URN would do.
        resolver = registry.resolver(uid)
        for ref in walk_refs(doc):
            checked += 1
            try:
                resolver.lookup(ref)
            except Exception as exc:
                broken.append(f"{name}: {ref} -> {type(exc).__name__}")
    if broken:
        bad("every $ref resolves", f"{len(broken)} broken")
        for b in broken:
            print(f"          {b}")
    else:
        ok("every $ref resolves", f"{checked} ref(s) across {len(docs)} schema(s)")

    frame = docs.get("node-frame.schema.json")
    if frame is None:
        bad("the frame schema is present in schemas/", "node-frame.schema.json missing")
        print(f"\n{passed} passed, {failed} failed")
        return 1 if failed else 0
    cal_validator = validator_at(registry, "/$defs/calibrationRecord",
                                 "calibrationRecord is addressable")
    if cal_validator is None:
        # Everything below reads calibrationRecord. Without an addressable one
        # there is nothing to measure, and that is itself the finding.
        print(f"\n{passed} passed, {failed} failed")
        return 1 if failed else 0

    # -- 1. the calibration records this repository ships -----------------
    records = extract_doc_records(DOC_PATH.read_text(encoding="utf-8"))
    print(f"\n{DOC_PATH.relative_to(ROOT)} section 7 -- "
          f"{len(records)} calibrationRecord instance(s)")
    annotation_gaps = []
    for i, rec in enumerate(records, 1):
        errs = sorted(cal_validator.iter_errors(rec), key=lambda e: list(e.path))
        if errs:
            bad(f"record {i} is a valid $defs/calibrationRecord",
                f"{len(errs)} violation(s)")
            for e in errs:
                path = "/".join(str(p) for p in e.path) or "(root)"
                print(f"          {path}: {e.message}")
        else:
            ok(f"record {i} is a valid $defs/calibrationRecord",
               f"status={rec.get('status')}")
        ts = rec.get("measured_at_utc")
        if ts is not None and not is_rfc3339(ts):
            annotation_gaps.append((f"record {i}", ts))

    # -- 2. the node daemon's committed fixture ---------------------------
    print(f"\n{FIXTURE_PATH.relative_to(ROOT)} -- the frame the daemon POSTs")
    frame_validator = Draft202012Validator(frame, registry=registry)
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    errs = sorted(frame_validator.iter_errors(fixture), key=lambda e: list(e.path))
    if errs:
        bad("the daemon fixture is a valid frame", f"{len(errs)} violation(s)")
        for e in errs[:10]:
            path = "/".join(str(p) for p in e.path) or "(root)"
            print(f"          {path}: {e.message}")
    else:
        ok("the daemon fixture is a valid frame",
           f"{len(fixture.get('detections', []))} detection(s)")

    # -- 3. a fresh, live to_record() out of the reference ----------------
    print("\nnode/noise/calibrate.py -> Calibration.to_record() (live)")
    sys.path.insert(0, str(ROOT / "node" / "noise"))
    try:
        import calibrate as C
    except Exception as exc:  # an import break is itself the finding
        bad("the reference imports", repr(exc))
        C = None
    if C is not None:
        cal = C.Calibration(node_id="gate-probe")
        # measured_at is set on purpose. It used to be commented as "correct for
        # an object that never measured and is not a defect" -- which N22
        # overturned: an object that never measured emits NO RECORD, so there is
        # no measured_at_utc to be missing. That case is checked below, on its
        # own, with a real Calibrator that observed nothing.
        cal.measured_at = 1791932400.0
        cal.accel_gain = None
        cal.confidence = "none"
        cal.refused.append("|accel| varied 2.98% across rest windows, over "
                           "the 1% that makes it a constant")
        cal.caveats.append("gyro spent 19% of the time in its quiet state -- "
                           "that is neither quiet nor loud")
        record = cal.to_record()
        errs = sorted(cal_validator.iter_errors(record), key=lambda e: list(e.path))
        if errs:
            bad("the reference's own to_record() is a valid calibrationRecord",
                f"{len(errs)} violation(s)")
            for e in errs:
                path = "/".join(str(p) for p in e.path) or "(root)"
                print(f"          {path}: {e.message}")
        else:
            ok("the reference's own to_record() is a valid calibrationRecord",
               f"keys={sorted(record)}")
        # The dump it used to be must survive as its own thing, or the
        # separation was a deletion.
        if hasattr(C.Calibration, "to_diagnostic"):
            ok("the diagnostic dump survives as to_diagnostic()")
        else:
            bad("the diagnostic dump survives as to_diagnostic()",
                "the dump was dropped rather than separated")

        # -- N22: an object that measured nothing has NO record ---------------
        #
        # This suite is where the full validation belongs, because it is the
        # only one with `jsonschema`. The claim has two halves and both are
        # asserted: the degenerate case produces an empty record, AND that empty
        # record does not validate. The second half is the load-bearing one --
        # if {} ever became valid, "no record" would read as "a record".
        empty = C.Calibrator(node_id="gate-zero").result().to_record()
        if empty == {}:
            ok("a calibrator that observed nothing produces no record (N22)")
        else:
            bad("a calibrator that observed nothing produces no record (N22)",
                f"it emitted {sorted(empty)} -- an object that looks like a "
                f"record while missing the required measured_at_utc")
        if empty == {} and not list(cal_validator.iter_errors({})):
            bad("the empty record is refused by the schema",
                "{} validates as a calibrationRecord, so 'no record' and 'a "
                "record' have become the same shape")
        else:
            ok("the empty record is refused by the schema, so it can never be "
               "pasted into a registry as one")
        # The discriminator must be `is None`, not truthiness: the first
        # observation lands at 0.0.
        probe = C.Calibrator(node_id="gate-first")
        probe.observe(0.0, 0.0, 0.0, 9.80665, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
        first = probe.result().to_record()
        if first and first.get("measured_at_utc"):
            ok("a single observation at t=0 is a measurement, not an absence",
               f"({first['measured_at_utc']})")
        else:
            bad("a single observation at t=0 is a measurement, not an absence",
                f"measured_at_utc={first.get('measured_at_utc')!r} -- a falsy "
                f"0.0 discriminator would lose the first sample of every run")

    # -- 4. the caveats contract (the family-2 pin) ------------------------
    print("\nthe caveats contract -- D6's routing table, in the producer's form")
    caveat_validator = validator_at(
        registry, "/$defs/calibrationRecord/properties/caveats", "caveats is addressable")
    if caveat_validator is None:
        print("        cannot check the contract without an addressable caveats")
    else:

        def caveats_ok(items):
            return not list(caveat_validator.iter_errors(items))

        if all(caveats_ok([f"{code}: a reason"]) for code in CAVEAT_CODES):
            ok('"code: message" is accepted for every D6 caveat code')
        else:
            bad('"code: message" is accepted for every D6 caveat code',
                "the producer's own form is rejected")

        if not caveats_ok(["drift-span-too-short"]):
            ok("a bare code is rejected (the vocabulary stays closed)")
        else:
            bad("a bare code is rejected", "the enum's job was lost, not moved")

        if not caveats_ok(["made-up-code: x"]):
            ok("an invented code is rejected")
        else:
            bad("an invented code is rejected", "the vocabulary is open")

    # -- 5. the NET's registry contract (N21) ------------------------------
    # The NET never takes a calibration off a node's own POST: the frame root's
    # `node` object carries `additionalProperties: false` and no `calibration`
    # member, by design ("The node judges itself here; the NET judges it
    # separately"). The NET's calibration shape is the REGISTRY descriptor --
    # NodeDescriptor -> calibrationRecord -- which is where a caveat has to
    # survive from measurement to the NET.
    print("\nNodeDescriptor -> calibrationRecord (the NET's registry shape)")
    desc_validator = validator_at(registry, "/$defs/nodeDescriptor",
                                  "nodeDescriptor is addressable")
    descriptor = {
        "node_id": "hxy-a9pro-caracas-01",
        "token_sha256": "0" * 64,
        "trust": "observed",
        "role": "verify",
        "latitude": 10.4775,
        "longitude": -66.8276,
        "registered_at_utc": "2026-10-10T14:30:00Z",
    }
    calibrated = {
        "status": "calibrated",
        "measured_at_utc": "2026-10-10T14:30:00Z",
        "measured_by": "the owner, guided flow",
        "confidence": "medium",
        "device": {"accel_gain": 0.918, "accel_gain_spread_frac": 0.004},
        "site": {"noise_floor_mg": 2.15, "site_floor_band": "1-8"},
        "attitude": {"reference_g": [0.0, 0.0, 0.99886],
                     "orientation_spread_deg": 9.0},
        "expiry": {"drift_mg_per_day": 2.17, "recalibrate_after_days": 1.5},
    }
    caveated = {**descriptor, "calibration": {
        **calibrated,
        "caveats": ["drift-span-too-short: rest windows spanned under a day; "
                    "no mg/day rate published"],
    }}
    contradictory = {**descriptor, "calibration": {
        **calibrated, "refused": ["gain-unstable: |accel| varied"]}}

    def descriptor_ok(doc):
        if desc_validator is None:
            return False
        return not list(desc_validator.iter_errors(doc))

    if desc_validator is not None:
        if descriptor_ok(caveated):
            ok("a caveated, calibrated descriptor validates to the NET")
        else:
            bad("a caveated, calibrated descriptor validates to the NET",
                "the caveat has no path to the registry shape")

        if not descriptor_ok(contradictory):
            ok("the D6 contradiction is refused (calibrated must carry no refusal)")
        else:
            bad("the D6 contradiction is refused",
                "a calibrated record carrying refused[] reaches the NET")

    # -- annotation gaps, reported every run, never fatal ------------------
    print("\nannotations the schema states but does not enforce")
    if annotation_gaps:
        for where, value in annotation_gaps:
            print(f"  gap   {where} measured_at_utc is not an RFC 3339 instant")
            print(f"        {value!r}")
        print(f"        {len(annotation_gaps)} record(s); the schema annotates "
              "format: date-time and JSON Schema does not assert format by")
        print("        default, so these records satisfy every constraint the "
              "schema ENFORCES. Fix is N21's export timestamp.")
    else:
        print("  none -- every measured_at_utc is an instant")

    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

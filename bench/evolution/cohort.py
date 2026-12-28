#!/usr/bin/env python3
"""Runs and compares the frozen evolution cohorts in protocol.json (Issue #4493).

    cohort.py prepare DIR
        Download the public data, check it, and write the records to DIR.
    cohort.py run COHORT --data DIR --out FILE --revision REV --jobs N -- COMMAND...
        Run every seed of one cohort with COMMAND and record every result.
    cohort.py compare BASELINE CANDIDATE
        Apply the protocol's no-worse rule. Exits 1 when the candidate is worse.

COMMAND is any program that takes the flags of bench/score_per_hour_harness.ts
and writes that harness's result as JSON to --out. It need not be JavaScript.
"""

import argparse
import concurrent.futures
import gzip
import hashlib
import json
import os
import platform
import queue
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROTOCOL = HERE / "protocol.json"
# How much the best score has to rise for a recorded run to show it.
STEP = 0.001


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_protocol():
    raw = PROTOCOL.read_bytes()
    return json.loads(raw), sha256(raw)


def checked(name, data, expected):
    if sha256(data) != expected:
        raise SystemExit(f"{name}: SHA-256 is {sha256(data)}, expected {expected}")
    return data


def pooled_records(images, labels, count):
    """The first `count` digits, each 28x28 image averaged down to 7x7."""
    images, labels = images[16:], labels[8:]
    records = []
    for i in range(count):
        pixels = images[i * 784 : (i + 1) * 784]
        records.append(
            {
                "input": [
                    sum(
                        pixels[(row * 4 + y) * 28 + column * 4 + x]
                        for y in range(4)
                        for x in range(4)
                    )
                    / (16 * 255)
                    for row in range(7)
                    for column in range(7)
                ],
                "output": [int(digit == labels[i]) for digit in range(10)],
            }
        )
    return records


def download(url):
    """`url` over HTTPS and nothing else: a file:// address would read this disk."""
    if not url.startswith("https://"):
        raise SystemExit(f"{url}: only https:// can be downloaded")
    opener = urllib.request.OpenerDirector()
    for handler in (
        urllib.request.ProxyHandler(),
        urllib.request.HTTPSHandler(),
        urllib.request.HTTPDefaultErrorHandler(),
        urllib.request.HTTPErrorProcessor(),
    ):
        opener.add_handler(handler)
    with opener.open(url, timeout=60) as response:
        return response.read()


def prepare(directory):
    dataset = load_protocol()[0]["dataset"]
    parts = []
    for source in dataset["sources"]:
        data = checked(source["url"], download(source["url"]), source["sha256"])
        parts.append(gzip.decompress(data))
    records = pooled_records(*parts, dataset["records"])
    text = json.dumps(records, separators=(",", ":")).encode()
    checked("prepared records", text, dataset["preparedSha256"])
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "records.json").write_bytes(text)


def host():
    cpu = platform.processor()
    memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    info = Path("/proc/cpuinfo")
    if info.exists():
        models = [x for x in info.read_text().splitlines() if x.startswith("model name")]
        cpu = models[0].split(":", 1)[1].strip() if models else cpu
    return {
        "cpu": cpu,
        "cores": os.cpu_count(),
        "memoryGiB": round(memory / 2**30, 1),
        "system": f"{platform.system()} {platform.machine()}",
    }


def usable_cores(jobs):
    """One core per job, or None for each where the system has no say in it."""
    if not hasattr(os, "sched_getaffinity"):
        return [None] * jobs
    cores = sorted(os.sched_getaffinity(0))
    if jobs > len(cores):
        raise SystemExit(f"--jobs {jobs} needs more than the {len(cores)} cores here")
    return cores[:jobs]


def improvements(trajectory):
    """The curve of the best score: each point that is STEP above the last one
    kept, and the last rise of all."""
    points, best = [], None
    for sample in trajectory:
        if best is None or sample["bestFitness"] > best:
            best = sample["bestFitness"]
            points.append([sample["generation"], round(sample["elapsedMs"]), best])
    kept = points[:1]
    for point in points[1:]:
        if point[2] - kept[-1][2] >= STEP:
            kept.append(point)
    return kept if kept[-1:] == points[-1:] else [*kept, points[-1]]


def run_seed(command, flags, seed, core):
    """One run on one core. A run that goes wrong is returned, never dropped."""
    with tempfile.TemporaryDirectory(prefix="cohort-") as scratch:
        out, log = Path(scratch, "result.json"), Path(scratch, "log")
        arguments = [f"--{k}={v}" for k, v in {**flags, "seed": seed, "out": out}.items()]
        started = time.monotonic()
        with log.open("wb") as sink:
            if core is not None:
                # This thread's, which the child and all its threads inherit.
                os.sched_setaffinity(0, {core})
            child = subprocess.Popen(
                [*command, *arguments], stdout=sink, stderr=subprocess.STDOUT
            )
            _, status, usage = os.wait4(child.pid, 0)
        child.returncode = os.waitstatus_to_exitcode(status)
        # ru_maxrss is in KiB on Linux and in bytes on macOS.
        kib = usage.ru_maxrss // (1024 if sys.platform == "darwin" else 1)
        run = {
            "seed": seed,
            "status": "failed",
            "wallMs": round((time.monotonic() - started) * 1000),
            "peakMemoryMiB": round(kib / 1024, 1),
        }
        try:
            if child.returncode != 0:
                raise ValueError(f"exit code {child.returncode}")
            result = json.loads(out.read_text())
            generations = len(result["scoreTrajectory"])
            if generations < max(flags["max-generations"], 1):
                raise ValueError(f"stopped after {generations} generations")
            # A run that gives up early would show a better rate than it has.
            if result["totalElapsedMs"] < 0.99 * flags["time-budget-ms"]:
                raise ValueError(f"stopped after {result['totalElapsedMs']:.0f} ms")
            run.update(
                generations=generations,
                elapsedMs=round(result["totalElapsedMs"]),
                initialScore=result["initialBestFitness"],
                finalScore=result["finalBestFitness"],
                scorePerHour=result["scorePerHour"],
                improvements=improvements(result["scoreTrajectory"]),
                status="ok",
            )
        except (OSError, ValueError, KeyError, TypeError) as problem:
            run["problem"] = f"{type(problem).__name__}: {problem}"
            run["log"] = log.read_text(errors="replace")[-2000:]
        return run


def spread(values):
    low, middle, high = statistics.quantiles(values, n=4, method="inclusive")
    return {
        "median": middle,
        "lowerQuartile": low,
        "upperQuartile": high,
        "min": min(values),
        "max": max(values),
    }


def summary(runs):
    ok = [run for run in runs if run["status"] == "ok"]
    totals = {"runs": len(runs), "failed": len(runs) - len(ok)}
    if len(ok) == len(runs):
        for field in (
            "finalScore",
            "scorePerHour",
            "generations",
            "elapsedMs",
            "peakMemoryMiB",
        ):
            totals[field] = spread([run[field] for run in ok])
    return totals


def run_cohort(options):
    protocol, digest = load_protocol()
    cohort = protocol["cohorts"][options.cohort]
    records = options.data / "records.json"
    checked(records, records.read_bytes(), protocol["dataset"]["preparedSha256"])
    creature = HERE / protocol["startingCreature"]["file"]
    checked(creature, creature.read_bytes(), protocol["startingCreature"]["sha256"])
    flags = {
        **protocol["flags"],
        **cohort["flags"],
        "creature": creature,
        "train-data": records.resolve(),
    }

    cores = queue.SimpleQueue()
    for core in usable_cores(options.jobs):
        cores.put(core)
    record = {
        "schemaVersion": 1,
        "protocolSha256": digest,
        "cohort": options.cohort,
        "command": options.command,
        "revision": options.revision,
        "host": host(),
        "jobs": options.jobs,
        "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "runs": [],
    }

    def one(seed):
        core = cores.get()
        try:
            return run_seed(options.command, flags, seed, core)
        finally:
            cores.put(core)

    with concurrent.futures.ThreadPoolExecutor(options.jobs) as pool:
        for run in pool.map(one, protocol["seeds"]):
            record["runs"].append(run)
            record["summary"] = summary(record["runs"])
            options.out.write_text(json.dumps(record, indent=2) + "\n")
            print(run["seed"], run["status"], run.get("finalScore", run.get("problem")))
    return 1 if record["summary"]["failed"] else 0


def compare(baseline, candidate):
    """The reasons the candidate does not pass, and the per-seed report."""
    protocol, digest = load_protocol()
    reasons = []
    for name, record in (("baseline", baseline), ("candidate", candidate)):
        if record["protocolSha256"] != digest:
            reasons.append(f"the {name} was not run under this protocol.json")
        if [run["seed"] for run in record["runs"]] != protocol["seeds"]:
            reasons.append(f"the {name} does not hold every seed once, in order")
        for run in record["runs"]:
            if run["status"] != "ok":
                reasons.append(f"the {name} failed on seed {run['seed']}: {run['problem']}")
    if baseline["cohort"] != candidate["cohort"]:
        reasons.append("the two files hold different cohorts")
    if reasons:
        return reasons, []

    rule = protocol["cohorts"][baseline["cohort"]]
    if rule["sameHost"]:
        for field in ("host", "jobs"):
            if baseline[field] != candidate[field]:
                reasons.append(
                    f"{field} differs, so measure the baseline again beside the candidate"
                )
    field = rule["measure"]
    report = []
    for old, new in zip(baseline["runs"], candidate["runs"]):
        verdict = "worse" if new[field] < old[field] else "no worse"
        report.append(f"seed {old['seed']}: {old[field]} -> {new[field]} ({verdict})")
    medians = [
        statistics.median(run[field] for run in record["runs"])
        for record in (baseline, candidate)
    ]
    report.append(f"median {field}: {medians[0]} -> {medians[1]}")
    if not medians[1] >= medians[0]:
        reasons.append(f"median {field} fell from {medians[0]} to {medians[1]}")
    return reasons, report


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    actions = parser.add_subparsers(dest="action", required=True)
    action = actions.add_parser("prepare")
    action.add_argument("directory", type=Path)
    action = actions.add_parser("run")
    action.add_argument("cohort")
    action.add_argument("--data", type=Path, required=True)
    action.add_argument("--out", type=Path, required=True)
    action.add_argument("--revision", required=True)
    action.add_argument("--jobs", type=int, default=1)
    action.add_argument("command", nargs="+")
    action = actions.add_parser("compare")
    action.add_argument("baseline", type=Path)
    action.add_argument("candidate", type=Path)
    options = parser.parse_args()

    if options.action == "prepare":
        prepare(options.directory)
        return 0
    if options.action == "run":
        return run_cohort(options)
    reasons, report = compare(
        json.loads(options.baseline.read_text()), json.loads(options.candidate.read_text())
    )
    print("\n".join(report))
    for reason in reasons:
        print(f"FAIL: {reason}", file=sys.stderr)
    return 1 if reasons else 0


if __name__ == "__main__":
    sys.exit(main())

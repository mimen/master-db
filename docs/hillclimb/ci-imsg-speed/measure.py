#!/usr/bin/env python3
"""Measure Validate imsg GitHub Actions wall-clock timings, queue wait, and work counts.

Usage:
  python3 docs/hillclimb/ci-imsg-speed/measure.py --runs 48432630808,48426630251,...
  python3 docs/hillclimb/ci-imsg-speed/measure.py --branch ci-imsg/01-ubuntu-runner --limit 5
  python3 docs/hillclimb/ci-imsg-speed/measure.py --baseline

Prints per-attempt details, error count, work summary, median/range summary, and the
primary metric (median single-attempt wall-clock seconds, or end-to-end when --e2e)
as the final line of stdout so hillclimb/scripts/ab.py can consume it.
"""
import argparse
import json
import statistics
import subprocess
import sys
from datetime import datetime
from typing import Any


REPO = "mimen/master-db"
WORKFLOW = "validate-imsg.yml"


def gh_json(args: list[str]) -> Any:
    out = subprocess.check_output(["gh", *args], text=True)
    return json.loads(out)


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def seconds_between(start: str | None, end: str | None) -> float | None:
    a, b = parse_ts(start), parse_ts(end)
    if a is None or b is None:
        return None
    return max(0.0, (b - a).total_seconds())


def measure_attempt(run_id: int, attempt: int) -> dict[str, Any]:
    run = gh_json(["api", f"repos/{REPO}/actions/runs/{run_id}/attempts/{attempt}"])
    jobs_resp = gh_json(["api", f"repos/{REPO}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100"])
    jobs = jobs_resp.get("jobs", [])

    run_start = parse_ts(run.get("run_started_at") or run.get("created_at"))
    started_times = [parse_ts(j.get("started_at")) for j in jobs if j.get("started_at")]
    completed_times = [parse_ts(j.get("completed_at")) for j in jobs if j.get("completed_at")]

    earliest_start = min(started_times) if started_times else None
    latest_end = max(completed_times) if completed_times else None

    queue_s = (earliest_start - run_start).total_seconds() if (run_start and earliest_start) else None
    if queue_s is not None and queue_s < 0:
        queue_s = 0.0
    exec_s = (latest_end - earliest_start).total_seconds() if (earliest_start and latest_end) else None
    wall_s = (latest_end - run_start).total_seconds() if (run_start and latest_end) else None

    job_rows = []
    for j in jobs:
        jq = seconds_between(j.get("created_at"), j.get("started_at"))
        jd = seconds_between(j.get("started_at"), j.get("completed_at"))
        steps = []
        for s in j.get("steps", []):
            sd = seconds_between(s.get("started_at"), s.get("completed_at"))
            steps.append({
                "name": s.get("name"),
                "conclusion": s.get("conclusion"),
                "seconds": round(sd, 1) if sd is not None else None,
            })
        job_rows.append({
            "name": j.get("name"),
            "conclusion": j.get("conclusion"),
            "runner": j.get("runner_name"),
            "queue_s": round(jq, 1) if jq is not None else None,
            "exec_s": round(jd, 1) if jd is not None else None,
            "steps": steps,
        })

    return {
        "run_id": run_id,
        "attempt": attempt,
        "head_branch": run.get("head_branch"),
        "head_sha": (run.get("head_sha") or "")[:8],
        "event": run.get("event"),
        "status": run.get("status"),
        "conclusion": run.get("conclusion"),
        "created_at": run.get("created_at"),
        "run_started_at": run.get("run_started_at"),
        "queue_s": round(queue_s, 1) if queue_s is not None else None,
        "exec_s": round(exec_s, 1) if exec_s is not None else None,
        "wall_s": round(wall_s, 1) if wall_s is not None else None,
        "jobs": job_rows,
    }


def collect_runs(run_ids: list[int], all_attempts: bool) -> list[dict[str, Any]]:
    rows = []
    for rid in run_ids:
        info = gh_json(["api", f"repos/{REPO}/actions/runs/{rid}"])
        max_att = int(info.get("run_attempt", 1))
        att_range = range(1, max_att + 1) if all_attempts else [max_att]
        for att in att_range:
            rows.append(measure_attempt(rid, att))
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", help="Comma-separated workflow run IDs")
    parser.add_argument("--branch", help="Filter runs by headBranch")
    parser.add_argument("--limit", type=int, default=15, help="Max non-cancelled runs to inspect")
    parser.add_argument("--all-attempts", action="store_true", help="Include every attempt of each run")
    parser.add_argument("--baseline", action="store_true", help="Inspect the 15 pre-climb baseline runs")
    parser.add_argument("--json", action="store_true", help="Emit JSON summary before final metric line")
    args = parser.parse_args()

    if args.runs:
        run_ids = [int(x.strip()) for x in args.runs.split(",") if x.strip()]
    elif args.baseline:
        # Fixed 10 non-cancelled runs immediately preceding the climb (2026-12-09).
        run_ids = [
            48432630808,
            48426630251,
            48366222024,
            48363352779,
            48359368832,
            48351063105,
            48350894733,
            48350553039,
            48345249720,
            48344526699,
        ]
        args.all_attempts = True
    else:
        cmd = [
            "run", "list", "--repo", REPO, "--workflow", WORKFLOW,
            "--limit", str(max(args.limit * 3, 30)),
            "--json", "databaseId,conclusion,headBranch,event,status",
        ]
        if args.branch:
            cmd.extend(["--branch", args.branch])
        raw = gh_json(cmd)
        filtered = [
            r for r in raw
            if r.get("status") == "completed" and r.get("conclusion") not in ("cancelled", None, "")
        ][:args.limit]
        run_ids = [int(r["databaseId"]) for r in filtered]

    if not run_ids:
        print("errors=1 work=0 (no matching completed runs)", file=sys.stderr)
        return 1

    attempts = collect_runs(run_ids, args.all_attempts)
    succeeded = [a for a in attempts if a["conclusion"] == "success" and a["wall_s"] is not None]
    failed = [a for a in attempts if a["conclusion"] != "success"]

    if args.json:
        print(json.dumps(attempts, indent=2))
    else:
        for a in attempts:
            job_summary = ", ".join(
                f"{j['name']}={j['exec_s']}s(q={j['queue_s']}s,{j['conclusion']})"
                for j in a["jobs"]
            )
            print(
                f"run={a['run_id']} att={a['attempt']} sha={a['head_sha']} "
                f"conclusion={a['conclusion']} wall={a['wall_s']}s "
                f"(queue={a['queue_s']}s exec={a['exec_s']}s) jobs=[{job_summary}]"
            )

    print(f"attempts={len(attempts)} passed={len(succeeded)} errors={len(failed)}")
    if not succeeded:
        return 1

    walls = [a["wall_s"] for a in succeeded]
    queues = [a["queue_s"] for a in succeeded if a["queue_s"] is not None]
    execs = [a["exec_s"] for a in succeeded if a["exec_s"] is not None]
    med_wall = statistics.median(walls)
    med_q = statistics.median(queues) if queues else 0.0
    med_e = statistics.median(execs) if execs else 0.0
    print(
        f"wall_s: median={med_wall:.1f} min={min(walls):.1f} max={max(walls):.1f} "
        f"| queue_s: median={med_q:.1f} | exec_s: median={med_e:.1f}"
    )
    print(f"{med_wall:.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

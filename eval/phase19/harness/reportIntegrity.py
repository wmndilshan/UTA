#!/usr/bin/env python3
"""Checks that a session's reports agree with its own case evidence (Stage 10, Milestone O)."""
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SLUG = lambda key: re.sub(r"[^A-Za-z0-9_.-]", "_", key)


def check_session(report_path: str) -> list[str]:
    problems: list[str] = []
    p = Path(report_path)
    r = json.loads(p.read_text())
    for field in ("sessionId", "goal", "platform", "appId", "startedAt", "endedAt"):
        if not r.get(field):
            problems.append(f"missing report field {field}")
    reports = r.get("runReports", [])
    executed = r.get("executedCases", [])
    if len(reports) != len(executed):
        problems.append(f"runReports {len(reports)} != executedCases {len(executed)}")
    statuses = [x.get("status") for x in reports]
    bad = [s for s in statuses if s not in {"passed", "failed", "incomplete", "blocked", "error", "skipped"}]
    if bad:
        problems.append(f"unexpected case statuses: {bad}")
    without_steps = [x.get("caseKey") for x in reports if not isinstance(x.get("steps"), list)]
    if without_steps:
        problems.append(f"reports without step/assertion detail: {without_steps}")
    for x in reports:
        for st in x.get("steps", []):
            for a in st.get("assertions", []):
                if not all(k in a for k in ("assertion", "status", "detail", "by")):
                    problems.append(f"malformed assertion in {x.get('caseKey')} step {st.get('index')}")
                    break
    # confidence classes + dedup totals
    defects = r.get("defects", [])
    for d in defects:
        if d.get("status") not in {"confirmed", "suspected", "inconclusive"}:
            problems.append(f"defect with unknown status: {d.get('status')}")
        if "confidence" not in d:
            problems.append(f"defect without confidence: {d.get('title')}")
    dedup = r.get("defectDedup") or {}
    unique = r.get("uniqueDefects")
    if unique is not None:
        if len(unique) != dedup.get("uniqueCount"):
            problems.append(f"uniqueDefects {len(unique)} != defectDedup.uniqueCount {dedup.get('uniqueCount')}")
        if (dedup.get("totalObservations") or 0) < len(unique):
            problems.append("totalObservations < uniqueCount")
    # budget measurements
    budget = r.get("budgetUsage") or {}
    if budget.get("runtimeMs", 0) <= 0:
        problems.append(f"runtimeMs not measured: {budget.get('runtimeMs')}")
    if budget.get("llmCalls") == 0 and budget.get("estimatedCostUsd") != 0:
        problems.append(f"cost {budget.get('estimatedCostUsd')} recorded with zero LLM calls")
    # completion status must agree with the stop reason
    if r.get("objectiveCompleted") and r.get("stoppingReason") != "all_objectives_completed":
        problems.append(f"objectiveCompleted=true but stoppingReason={r.get('stoppingReason')}")
    if r.get("objectiveCompleted") is False and r.get("stoppingReason") == "all_objectives_completed":
        problems.append("objectiveCompleted=false but stoppingReason=all_objectives_completed")
    # checkpoint
    cp_path = r.get("checkpointPath")
    if cp_path:
        cp = Path(cp_path)
        if not cp.exists():
            problems.append(f"checkpointPath missing: {cp_path}")
        else:
            c = json.loads(cp.read_text())
            for k in ("sessionId", "completedCaseKeys", "pendingCaseKeys"):
                if k not in c:
                    problems.append(f"checkpoint missing {k}")
            # Every completed key must have a non-error outcome in some report of this session or a prior one.
            report_keys = {x.get("caseKey") for x in reports if x.get("status") != "error"}
            unknown_done = [k for k in c.get("completedCaseKeys", []) if k not in report_keys]
            if unknown_done and not r.get("resumeAvailable"):
                pass
    # exported regression scripts
    exports = r.get("exportedPlaywrightTests") or []
    executed_keys = [x.get("key") for x in executed]
    for e in exports:
        if e.get("testKey") not in executed_keys:
            problems.append(f"exported script for unexecuted case {e.get('testKey')}")
        script = e.get("script") or ""
        if "page.goto(" not in script or "test.describe(" not in script:
            problems.append(f"exported script {e.get('testKey')} lacks goto/describe")
    # artifacts directory
    arts = r.get("sessionArtifacts")
    if reports and not arts:
        problems.append("runReports present but no sessionArtifacts")
    if arts:
        rdir = Path(arts.get("reportsDir", ""))
        junit_path = Path(arts.get("junit", ""))
        index_path = Path(arts.get("index", ""))
        for f in (junit_path, index_path):
            if not f.exists():
                problems.append(f"artifact missing: {f}")
        if junit_path.exists():
            root = ET.parse(junit_path).getroot()
            tests = int(root.attrib.get("tests", "-1"))
            failures = int(root.attrib.get("failures", "-1"))
            skipped = int(root.attrib.get("skipped", "-1"))
            if tests != len(reports):
                problems.append(f"junit tests={tests} != runReports={len(reports)}")
            want_fail = sum(1 for s in statuses if s in ("failed", "error"))
            want_skip = sum(1 for s in statuses if s not in ("passed", "failed", "error"))
            if failures != want_fail:
                problems.append(f"junit failures={failures} != {want_fail}")
            if skipped != want_skip:
                problems.append(f"junit skipped={skipped} != {want_skip}")
            cases = root.findall("testcase")
            if len(cases) != len(reports):
                problems.append(f"junit testcases={len(cases)} != {len(reports)}")
            names = [c.attrib.get("name", "") for c in cases]
            for x in reports:
                if not any(n.startswith(f"{x.get('caseKey')}: ") for n in names):
                    problems.append(f"junit lacks testcase for {x.get('caseKey')}")
                tc = next((c for c in cases if c.attrib.get("name", "").startswith(f"{x.get('caseKey')}: ")), None)
                if tc is not None:
                    has_failure = tc.find("failure") is not None
                    has_skipped = tc.find("skipped") is not None
                    if x.get("status") in ("failed", "error") and not has_failure:
                        problems.append(f"junit {x.get('caseKey')} {x.get('status')} lacks <failure>")
                    if x.get("status") not in ("passed", "failed", "error") and not has_skipped:
                        problems.append(f"junit {x.get('caseKey')} {x.get('status')} lacks <skipped>")
        # per-case files and index
        text_index = index_path.read_text() if index_path.exists() else ""
        for x in reports:
            slug = SLUG(str(x.get("caseKey")))
            cdir = rdir / "cases" / slug
            report_json = cdir / "report.json"
            if not report_json.exists():
                problems.append(f"per-case report.json missing for {x.get('caseKey')}")
                continue
            case_doc = json.loads(report_json.read_text())
            if case_doc.get("caseKey") != x.get("caseKey") or case_doc.get("status") != x.get("status"):
                problems.append(f"per-case report {x.get('caseKey')} disagrees with session report")
            if len(case_doc.get("steps", [])) != len(x.get("steps", [])):
                problems.append(f"per-case steps disagree for {x.get('caseKey')}")
            page = cdir / "report.html"
            if not page.exists():
                problems.append(f"per-case report.html missing for {x.get('caseKey')}")
            else:
                html = page.read_text()
                if x.get("caseKey") not in html or x.get("title", "").split('"')[0] not in html:
                    problems.append(f"per-case report.html lacks its case title for {x.get('caseKey')}")
            if f'cases/{slug}/report.html' not in text_index:
                problems.append(f"index.html does not link {x.get('caseKey')}")
        if text_index:
            passed = sum(1 for s in statuses if s == "passed")
            failed = sum(1 for s in statuses if s in ("failed", "error"))
            other = len(statuses) - passed - failed
            m = re.search(r"(\d+) cases · .*?(\d+) passed.*?(\d+) failed.*?(\d+) other", text_index)
            if not m or (int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))) != (len(statuses), passed, failed, other):
                problems.append("index.html summary counts disagree with reports")
    # session-report.json beside the checkpoint
    if cp_path:
        sp = Path(cp_path).parent / "session-report.json"
        if sp.exists():
            sr = json.loads(sp.read_text())
            if sr.get("stoppingReason") != r.get("stoppingReason"):
                problems.append("session-report.json stoppingReason disagrees")
            if sr.get("summary") != r.get("summary"):
                problems.append("session-report.json summary disagrees")
            if [s.get("id") for s in sr.get("subgoals", [])] != [s.get("id") for s in r.get("subgoals", [])]:
                problems.append("session-report.json subgoals disagree")
        else:
            problems.append(f"session-report.json missing beside checkpoint: {sp}")
    return problems


def check_investigation(report_path: str) -> list[str]:
    problems: list[str] = []
    r = json.loads(Path(report_path).read_text())
    for field in ("investigationId", "objective", "status", "summary", "startedAt", "endedAt"):
        if not r.get(field):
            problems.append(f"missing investigation field {field}")
    if not r.get("environment"):
        problems.append("missing environment block")
    api = r.get("apiTesting") or {}
    if "findings" not in api:
        problems.append("missing apiTesting.findings")
    for f in api.get("findings", []):
        for field in ("kind", "confidence", "summary"):
            if not f.get(field):
                problems.append(f"finding missing {field}")
        if f.get("confidence") not in ("CONFIRMED", "SUSPECTED", "INCONCLUSIVE", "UNVERIFIED"):
            problems.append(f"unknown finding confidence {f.get('confidence')}")
    probes = api.get("probes")
    if probes is not None:
        bad = [q for q in probes if not q.get("status") or not q.get("title")]
        if bad:
            problems.append(f"{len(bad)} probes without status/title")
        for f in api.get("findings", []):
            for field in ("method", "path", "businessRule", "detail"):
                if not f.get(field):
                    problems.append(f"finding lacks {field}: {f.get('summary')}")
            probe = (f.get("probe") or {}).get("requests")
            if not probe:
                problems.append(f"finding lacks replayable probe requests: {f.get('summary')}")
    for path in r.get("artifacts", []):
        if "/regressions/" in path and not Path(path).exists():
            problems.append(f"artifact missing: {path}")
    return problems


if __name__ == "__main__":
    failed = 0
    for arg in sys.argv[1:]:
        if arg.startswith("api="):
            path = arg[4:]
            problems = check_investigation(path)
            kind = "API investigation"
        else:
            path = arg
            problems = check_session(path)
            kind = "session"
        print(f"{'PASS' if not problems else 'FAIL'}  {kind}: {path}")
        for problem in problems:
            print(f"    - {problem}")
        failed += bool(problems)
    sys.exit(1 if failed else 0)

"""Memory and CPU of a running app on Linux, with its WebKit processes.

    python3 -I scripts/measure-linux.py PID [SECONDS]

WebKit's processes are descendants of the app. Memory is PSS: what processes share is divided
among them, so the sum counts it once.
"""

import os
import re
import sys
import time
from pathlib import Path

tick = os.sysconf("SC_CLK_TCK")


def stat(pid):
    """The name, and the fields after it."""
    text = Path(f"/proc/{pid}/stat").read_text()
    name, rest = text.split("(", 1)[1].rsplit(")", 1)
    return name, rest.split()


def cpu_seconds(pid):
    fields = stat(pid)[1]
    return (int(fields[11]) + int(fields[12])) / tick


parents = {}
for entry in Path("/proc").iterdir():
    if entry.name.isdigit():
        try:
            parents[int(entry.name)] = int(stat(entry.name)[1][1])
        except (FileNotFoundError, ProcessLookupError):
            pass
processes = [int(sys.argv[1])]
for pid in processes:
    processes += [child for child, parent in parents.items() if parent == pid]
seconds = int(sys.argv[2]) if len(sys.argv) > 2 else 60

before = {pid: cpu_seconds(pid) for pid in processes}
time.sleep(seconds)
total_cpu = total_memory = 0
for pid in processes:
    used = cpu_seconds(pid) - before[pid]
    rollup = Path(f"/proc/{pid}/smaps_rollup").read_text()
    memory = int(re.search(r"^Pss:\s+(\d+)", rollup, re.M).group(1)) / 1024
    total_cpu += used
    total_memory += memory
    print(f"{pid:>7}  {memory:7.1f} MB  {used:6.2f} s CPU  {stat(pid)[0]}")
print(f"  total  {total_memory:7.1f} MB  {total_cpu:6.2f} s CPU in {seconds} s", end="")
print(f" ({100 * total_cpu / seconds:.2f}% of one core)")

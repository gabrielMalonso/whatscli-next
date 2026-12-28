"""Memory and CPU of a running app on Linux, with its WebKit processes.

    python3 -I scripts/measure-linux.py PID [SECONDS]

WebKit's processes descend from the app. Memory is PSS: what is private to each process,
plus its part of what it shares, so the total counts nothing twice.
"""

import os
import re
import sys
import time

ticks = os.sysconf("SC_CLK_TCK")


def fields(pid):
    # The name, in parentheses, can have spaces.
    with open(f"/proc/{pid}/stat") as file:
        return file.read().rsplit(")", 1)[1].split()


def cpu_seconds(pid):
    values = fields(pid)
    return (int(values[11]) + int(values[12])) / ticks


def memory(pid):
    with open(f"/proc/{pid}/smaps_rollup") as file:
        return int(re.search(r"^Pss:\s+(\d+) kB", file.read(), re.M).group(1)) / 1024


app = int(sys.argv[1])
seconds = int(sys.argv[2]) if len(sys.argv) > 2 else 60
parents = {}
for name in os.listdir("/proc"):
    if name.isdigit():
        try:
            parents[int(name)] = int(fields(name)[1])
        except OSError:
            pass  # It ended meanwhile.
processes = [app]
for pid in processes:
    processes += [child for child, parent in parents.items() if parent == pid]

before = {pid: cpu_seconds(pid) for pid in processes}
time.sleep(seconds)
total_cpu = total_memory = 0
for pid in processes:
    used = cpu_seconds(pid) - before[pid]
    size = memory(pid)
    total_cpu += used
    total_memory += size
    with open(f"/proc/{pid}/comm") as file:
        print(f"{pid:>7}  {size:7.1f} MB  {used:6.2f} s CPU  {file.read().strip()}")
print(f"  total  {total_memory:7.1f} MB  {total_cpu:6.2f} s CPU in {seconds} s", end="")
print(f" ({100 * total_cpu / seconds:.2f}% of one core)")

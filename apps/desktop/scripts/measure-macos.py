"""Memory and CPU of a running app on macOS, with its WebKit processes.

    python3 -I scripts/measure-macos.py PID [SECONDS]

WebKit's processes are children of launchd, not of the app. macOS records which app each one
works for, its "responsible" process, which Activity Monitor also uses to group them. For an
app opened from a terminal that is the terminal's own app, shared with everything else there,
so open the app through `open` or launchd, as this script requires.
"""

import ctypes
import re
import subprocess
import sys
import time

libc = ctypes.CDLL(None)
responsible = libc.responsibility_get_pid_responsible_for_pid


def run(*command):
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout


def cpu_seconds(pid):
    parts = re.split("[:-]", run("ps", "-o", "time=", "-p", str(pid)).strip())
    return sum(float(part) * 60**index for index, part in enumerate(reversed(parts)))


app = int(sys.argv[1])
seconds = int(sys.argv[2]) if len(sys.argv) > 2 else 60
if responsible(app) != app:
    sys.exit("The app was opened from another one, such as a terminal. Use `open`.")
processes = {}
for line in run("ps", "-axo", "pid=,comm=").splitlines():
    pid, name = line.split(None, 1)
    if responsible(int(pid)) == app:
        processes[int(pid)] = name.rsplit("/", 1)[-1]

before = {pid: cpu_seconds(pid) for pid in processes}
time.sleep(seconds)
total_cpu = total_memory = 0
for pid, name in processes.items():
    used = cpu_seconds(pid) - before[pid]
    text = run("footprint", "-p", str(pid))
    size, unit = re.search(r"Footprint: ([\d.]+) (KB|MB|GB)", text).groups()
    memory = float(size) * {"KB": 1 / 1024, "MB": 1, "GB": 1024}[unit]
    total_cpu += used
    total_memory += memory
    print(f"{pid:>7}  {memory:7.1f} MB  {used:6.2f} s CPU  {name}")
print(f"  total  {total_memory:7.1f} MB  {total_cpu:6.2f} s CPU in {seconds} s", end="")
print(f" ({100 * total_cpu / seconds:.2f}% of one core)")

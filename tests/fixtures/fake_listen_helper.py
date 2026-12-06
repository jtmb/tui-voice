"""Windows stand-in for ``voice_helper.py listen`` that opens no microphone.

argv: <pidFile> [mode]. Its "recorder" is a harmless sleeper started with the
real ``voice_helper.start_recorder`` (which contains this process in a
kill-on-close job first, as the real helper does), so on a crash the operating
system, not the test, has to end it.
  mode "normal"       waits until it is killed.
  mode "crash"        after "listening", exits at once (os._exit) like a crash.
  mode "crash-early"  exits right after starting the recorder, before it reports
                      anything about it to its owner (the recorder's pid goes
                      only to <pidFile>.early so the test can check it).
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import voice_helper  # noqa: E402

pid_file = sys.argv[1]
mode = sys.argv[2] if len(sys.argv) > 2 else "normal"
recorder, contained = voice_helper.start_recorder(
    [
        sys.executable,
        "-c",
        f"import time; open({pid_file!r}, 'w').write(str(__import__('os').getpid())); time.sleep(120)",
        # The run's marker as a whole argument (the unique temp folder name), so
        # test cleanup can prove identity exactly.
        Path(pid_file).parent.name,
    ],
    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
)
if mode == "crash-early":
    Path(pid_file + ".early").write_text(str(recorder.pid))
    os._exit(4)


def out(value):
    sys.stdout.write(json.dumps(value) + "\n")
    sys.stdout.flush()


out({"event": "starting"})
out({"event": "capture", "pid": recorder.pid, "bound": bool(contained)})
deadline = time.monotonic() + 10
while not os.path.exists(pid_file) and time.monotonic() < deadline:
    time.sleep(0.02)
out({"event": "listening", "device": "fixture"})
if mode == "crash":
    time.sleep(0.2)
    os._exit(3)
time.sleep(120)

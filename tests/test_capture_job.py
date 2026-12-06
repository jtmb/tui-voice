"""The microphone recorder can never outlive a crashed helper (Windows job object).

Real processes, no microphone. A stand-in helper contains itself with
``voice_helper.contain_this_process`` (as the real helper does before it starts
the recorder), starts a harmless sleeper as its "recorder", and then dies — by a
forced kill of the helper alone (``taskkill /F`` without ``/T``) or by exiting on
its own straight after starting the recorder, before it can report anything.
The sleeper must end with it; the test never kills it. The control run without
containment shows the sleeper would otherwise survive.
"""

import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent / "fixtures"))
from stop_exact import windows_argv  # noqa: E402  (whole-argument identity, shared with the Node tests)

FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

HELPER = r"""
import os, subprocess, sys, time
sys.path.insert(0, sys.argv[1])
import voice_helper
contained = voice_helper.contain_this_process() if sys.argv[2] != "none" else False
sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)", sys.argv[3]],
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
print(sleeper.pid, contained, flush=True)
if sys.argv[2] == "crash-early":
    os._exit(4)  # straight after starting the recorder: nothing else happens
time.sleep(120)
"""


class QueryFailed(AssertionError):
    """A process could not be checked: the test fails instead of guessing."""


def _kernel32():
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.GetExitCodeProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    return kernel32


def query_command_line(handle):
    """The command line of the process behind `handle`, read natively.

    `NtQueryInformationProcess(ProcessCommandLineInformation)` needs only
    PROCESS_QUERY_LIMITED_INFORMATION and runs no other program, so it cannot
    time out. Any failure raises `QueryFailed`; it never reads as "no token".
    """
    import ctypes
    from ctypes import wintypes

    ntdll = ctypes.WinDLL("ntdll")
    ntdll.NtQueryInformationProcess.restype = ctypes.c_long
    ntdll.NtQueryInformationProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.ULONG,
        ctypes.POINTER(wintypes.ULONG),
    ]

    class UnicodeString(ctypes.Structure):
        _fields_ = [
            ("Length", wintypes.USHORT),
            ("MaximumLength", wintypes.USHORT),
            ("Buffer", ctypes.c_void_p),
        ]

    size = 65536
    buffer = ctypes.create_string_buffer(size)
    needed = wintypes.ULONG()
    status = ntdll.NtQueryInformationProcess(
        handle,
        60,
        buffer,
        size,
        ctypes.byref(needed),  # ProcessCommandLineInformation
    )
    if status != 0:
        raise QueryFailed(
            f"command line query failed: NTSTATUS {status & 0xFFFFFFFF:#x}"
        )
    text = UnicodeString.from_buffer(buffer)
    if not text.Buffer:
        raise QueryFailed("command line query returned no command line")
    return ctypes.wstring_at(text.Buffer, text.Length // 2)


def _exit_code(kernel32, handle):
    import ctypes

    code = ctypes.c_ulong()
    if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
        raise QueryFailed(f"GetExitCodeProcess failed: {ctypes.get_last_error()}")
    return code.value


class Held:
    """A handle to one of this test's own processes, or to nothing.

    Cleanup must never `taskkill` a bare PID: once a process ends, Windows can
    give its PID to an unrelated process. The handle is opened first; while it
    is open Windows cannot reuse the PID, so the command line read next belongs
    to the held process. Only three outcomes are possible:

    - ours: the process runs and one of its arguments is exactly this run's
      `token` (a whole-argument match, never a substring);
    - gone: no such PID, the process opened has already exited, or a running
      process without the token now holds the PID (our process has then ended,
      since a PID is never reused while its process runs). Nothing is held.
    - unknown: anything else (open refused, a failed query) raises
      `QueryFailed`, which fails the test instead of reading as "ended".

    `terminate()` ends the held process only if it is still running.
    """

    def __init__(self, pid, token):
        import ctypes

        self.ctypes = ctypes
        self.kernel32 = kernel32 = _kernel32()
        # PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
        self.handle = kernel32.OpenProcess(0x0001 | 0x1000, False, pid)
        if not self.handle:
            error = ctypes.get_last_error()
            if error == 87:  # ERROR_INVALID_PARAMETER: no process has this PID
                return
            raise QueryFailed(f"OpenProcess({pid}) failed: {error}")
        try:
            if _exit_code(kernel32, self.handle) != 259:  # not STILL_ACTIVE
                self._drop()  # ours already ended, or a stranger that ended
                return
            if token not in windows_argv(query_command_line(self.handle)):
                self._drop()  # a running stranger: ours has ended
        except BaseException:
            self._drop()
            raise

    def _drop(self):
        if self.handle:
            self.kernel32.CloseHandle(self.handle)
            self.handle = None

    def alive(self):
        if not self.handle:
            return False
        return _exit_code(self.kernel32, self.handle) == 259  # STILL_ACTIVE

    def terminate(self):
        if not self.handle:
            return
        try:
            if self.alive():
                self.kernel32.TerminateProcess(self.handle, 1)
        finally:
            self._drop()


@unittest.skipUnless(os.name == "nt", "process handles are the Windows mechanism")
class HeldIdentityTest(unittest.TestCase):
    """`Held` acts only on proven identity, and an unproven check fails loudly."""

    def fixture(self, mark):
        process = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(60)", mark],
            creationflags=FLAGS,
        )
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)  # through its own Popen, never a bare PID
        return process

    def test_its_own_process_is_held_and_ended(self):
        mark = token()
        process = self.fixture(mark)
        held = Held(process.pid, mark)
        self.assertTrue(held.alive())
        held.terminate()
        self.assertEqual(process.wait(timeout=10), 1)

    def test_a_process_without_the_token_is_never_held_or_ended(self):
        process = self.fixture(token())
        held = Held(process.pid, token())
        self.assertFalse(held.alive())
        held.terminate()
        self.assertIsNone(process.poll(), "the stranger keeps running")

    def test_a_partial_token_match_is_never_held(self):
        mark = token()
        process = self.fixture(f"{mark}-other")  # contains the token, but is not it
        held = Held(process.pid, mark)
        self.assertFalse(held.alive())
        held.terminate()
        self.assertIsNone(
            process.poll(), "a partial match is never treated as identity"
        )

    def test_a_failed_query_fails_instead_of_reading_as_ended(self):
        mark = token()
        process = self.fixture(mark)
        module = sys.modules[__name__]

        def failing(handle):
            raise QueryFailed("simulated query failure")

        with patch.object(module, "query_command_line", side_effect=failing):
            with self.assertRaises(QueryFailed):
                Held(process.pid, mark)
        self.assertIsNone(process.poll(), "an unverified process is never ended")

    def test_a_pid_with_no_process_holds_nothing(self):
        held = Held(0xFFFFFFF0, token())  # never a valid PID (multiples of 4)
        self.assertFalse(held.alive())


def token():
    """A unique marker this run puts on its stand-ins' command lines."""
    import uuid

    return f"voice-test-{uuid.uuid4().hex}"


def run(mode):
    mark = token()
    helper = subprocess.Popen(
        [sys.executable, "-c", HELPER, str(ROOT), mode, mark],
        stdout=subprocess.PIPE,
        text=True,
        creationflags=FLAGS,
    )
    line = helper.stdout.readline().split()
    sleeper, contained = int(line[0]), line[1] == "True"
    # In crash-early the sleeper may already be gone: Held then holds nothing.
    held = Held(sleeper, mark)
    if mode != "crash-early":
        assert held.alive()
        subprocess.run(
            ["taskkill", "/PID", str(helper.pid), "/F"],
            capture_output=True,
            creationflags=FLAGS,
        )
    helper.wait(timeout=10)
    helper.stdout.close()
    deadline = time.monotonic() + 5
    while held.alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    survived = held.alive()
    held.terminate()  # only the control run may leave it running
    return contained, survived


@unittest.skipUnless(
    os.name == "nt", "job objects are the Windows mechanism; POSIX uses a process group"
)
class CaptureJobTest(unittest.TestCase):
    def test_recorder_ends_when_the_contained_helper_is_killed_alone(self):
        contained, survived = run("contain")
        self.assertTrue(contained)
        self.assertFalse(survived, "the recorder ended with the killed helper")

    def test_recorder_ends_when_the_helper_crashes_right_after_starting_it(self):
        contained, survived = run("crash-early")
        self.assertTrue(contained)
        self.assertFalse(
            survived, "no window between starting the recorder and containing it"
        )

    def test_control_without_containment_the_recorder_survives(self):
        contained, survived = run("none")
        self.assertFalse(contained)
        self.assertTrue(
            survived, "without containment a crashed helper leaves the recorder running"
        )


WORKER_HELPER = r"""
import os, subprocess, sys, time
sys.path.insert(0, sys.argv[1])
import voice_helper, host_platform
assert voice_helper.contain_this_process() is True
# A worker "--start" launcher: starts a detached long-lived worker and exits,
# exactly as asr_worker.py / tts_worker.py --start do.
launcher = ("import os, subprocess, sys, host_platform; "
            "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)', "
            "os.environ['VOICE_TEST_TOKEN']], "
            "stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, "
            "**host_platform.detached_subprocess_kwargs()); print(p.pid)")
done = voice_helper.run_worker_launcher(
    [sys.executable, "-c", launcher], capture_output=True, text=True, timeout=30,
    cwd=sys.argv[1], **host_platform.hidden_subprocess_kwargs())
worker = int(done.stdout.strip())
recorder, _ = voice_helper.start_recorder(
    [sys.executable, "-c", "import time; time.sleep(120)", os.environ["VOICE_TEST_TOKEN"]],
    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
print(worker, recorder.pid, flush=True)
if sys.argv[2] == "off":
    recorder.kill(); recorder.wait(); sys.exit(0)  # a normal OFF: the helper ends itself
time.sleep(120)
"""


@unittest.skipUnless(os.name == "nt", "job objects are the Windows mechanism")
class WorkerOutlivesCaptureTest(unittest.TestCase):
    """The warm speech workers are reused across turns: the capture job must not end them."""

    def run_helper(self, mode):
        mark = token()
        helper = subprocess.Popen(
            [sys.executable, "-c", WORKER_HELPER, str(ROOT), mode],
            stdout=subprocess.PIPE,
            text=True,
            creationflags=FLAGS,
            env={**os.environ, "VOICE_TEST_TOKEN": mark},
        )
        worker, recorder = (int(value) for value in helper.stdout.readline().split())
        # Both are held by identity: a recorder already gone (normal OFF) holds
        # nothing and reads as ended, never as a reused PID's process.
        worker, recorder = Held(worker, mark), Held(recorder, mark)
        self.addCleanup(worker.terminate)
        self.addCleanup(recorder.terminate)
        if mode == "crash":
            subprocess.run(
                ["taskkill", "/PID", str(helper.pid), "/F"],
                capture_output=True,
                creationflags=FLAGS,
            )
        helper.wait(timeout=15)
        helper.stdout.close()
        deadline = time.monotonic() + 5
        while recorder.alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        time.sleep(0.3)  # give the job time to end a member it wrongly held
        return worker.alive(), recorder.alive()

    def test_the_worker_survives_a_normal_off(self):
        worker, recorder = self.run_helper("off")
        self.assertFalse(recorder)
        self.assertTrue(worker, "the warm worker is still loaded for the next turn")

    def test_a_crash_ends_the_recorder_but_not_the_worker(self):
        worker, recorder = self.run_helper("crash")
        self.assertFalse(recorder, "the recorder ended with the crashed helper")
        self.assertTrue(worker, "the warm worker is not part of the capture")


LAUNCHER = r"""
import os, subprocess, sys, time
root, pid_file, mode = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, root)
import voice_helper, host_platform
if os.environ.get(voice_helper.REEXEC_ENV):
    # The stack child of `voice_helper.py say` / `warm`.
    if mode == "worker":
        launcher = ("import os, subprocess, sys, host_platform; "
                    "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)', "
                    "os.environ['VOICE_TEST_TOKEN']], "
                    "stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, "
                    "**host_platform.detached_subprocess_kwargs()); print(p.pid)")
        done = voice_helper.run_worker_launcher([sys.executable, "-c", launcher], capture_output=True,
                                                text=True, timeout=30, cwd=root,
                                                **host_platform.hidden_subprocess_kwargs())
        open(pid_file, "w").write(done.stdout.strip())
        sys.exit(0)  # `warm --start` ends; its worker must keep running
    open(pid_file, "w").write(str(os.getpid()))
    time.sleep(120)
else:
    voice_helper.stack_interpreter = lambda: sys.executable
    if mode == "refused":
        voice_helper.contain_this_process = lambda: False
    # The run's marker rides along as a whole argument of the stack child.
    sys.argv = [sys.argv[0], root, pid_file, mode, os.environ.get("VOICE_TEST_TOKEN", "")]
    voice_helper.reexec_into_stack("warm" if mode == "worker" else "say")
"""

# An owner process (like OpenCode) that runs Voice inside its own kill-on-close
# job, which allows breakaway: closing it must still end a warm worker that
# Voice started, as it did before Voice contained anything.
OUTER = r"""
import os, subprocess, sys, time, ctypes
from ctypes import wintypes
root, script, pid_file = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, root)
import voice_helper
job = voice_helper._kill_on_close_job()
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.GetCurrentProcess.restype = wintypes.HANDLE
kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
assert kernel32.AssignProcessToJobObject(job, kernel32.GetCurrentProcess())
env = {k: v for k, v in os.environ.items() if k != voice_helper.REEXEC_ENV}
subprocess.run([sys.executable, script, root, pid_file, "worker"], env=env,
               creationflags=subprocess.CREATE_NO_WINDOW, timeout=60)
print("launcher done", flush=True)
"""


@unittest.skipUnless(os.name == "nt", "job objects are the Windows mechanism")
class LauncherContainmentTest(unittest.TestCase):
    """`say`: the stack child never outlives its launcher; `warm`: unchanged."""

    def launch(self, mode, wait=True):
        directory = Path(tempfile.mkdtemp())
        self.addCleanup(
            lambda: __import__("shutil").rmtree(directory, ignore_errors=True)
        )
        script, pid_file = directory / "launcher.py", directory / "pid"
        script.write_text(LAUNCHER, encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k != "TUI_VOICE_REEXEC"}
        # The temp directory is unique to this run; the stack child's own command
        # line carries it (pid_file), and worker stand-ins carry it as a token.
        env["VOICE_TEST_TOKEN"] = str(directory)
        launcher = subprocess.Popen(
            [sys.executable, str(script), str(ROOT), str(pid_file), mode],
            stdout=subprocess.PIPE,
            text=True,
            creationflags=FLAGS,
            env=env,
        )
        self.addCleanup(launcher.stdout.close)
        deadline = time.monotonic() + 20
        while (
            wait
            and not (pid_file.exists() and pid_file.read_text().strip())
            and time.monotonic() < deadline
        ):
            time.sleep(0.05)
        return launcher, pid_file, directory

    def test_a_killed_say_launcher_takes_its_stack_child_with_it(self):
        launcher, pid_file, directory = self.launch("say")
        child = int(pid_file.read_text().strip())
        # Cleanup runs after the assertions, so a regression is still reported,
        # but the stand-in never keeps running for its two minutes.
        held = Held(child, str(directory))
        self.addCleanup(held.terminate)
        self.assertTrue(held.alive())
        subprocess.run(
            ["taskkill", "/PID", str(launcher.pid), "/F"],
            capture_output=True,
            creationflags=FLAGS,
        )
        launcher.wait(timeout=10)
        deadline = time.monotonic() + 5
        while held.alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(
            held.alive(),
            "the stack child ended with its launcher (no tree snapshot needed)",
        )

    def test_say_is_not_started_when_containment_is_refused(self):
        launcher, pid_file, _ = self.launch("refused", wait=False)
        output = launcher.stdout.read()
        self.assertEqual(launcher.wait(timeout=20), 1)
        self.assertIn("not started", output)
        self.assertFalse(pid_file.exists(), "no stack child was created")

    def test_a_worker_started_by_warm_survives_its_launcher(self):
        launcher, pid_file, directory = self.launch("worker")
        worker = int(pid_file.read_text().strip())
        held = Held(worker, str(directory))
        self.addCleanup(held.terminate)
        launcher.wait(timeout=20)
        time.sleep(0.5)
        self.assertTrue(
            held.alive(), "the warm worker is still loaded after `warm --start` ends"
        )

    def test_a_warm_worker_stays_in_its_owners_job(self):
        directory = Path(tempfile.mkdtemp())
        self.addCleanup(
            lambda: __import__("shutil").rmtree(directory, ignore_errors=True)
        )
        script, pid_file = directory / "launcher.py", directory / "pid"
        script.write_text(LAUNCHER, encoding="utf-8")
        mark = token()
        outer = subprocess.run(
            [sys.executable, "-c", OUTER, str(ROOT), str(script), str(pid_file)],
            capture_output=True,
            text=True,
            creationflags=FLAGS,
            timeout=90,
            env={**os.environ, "VOICE_TEST_TOKEN": mark},
        )
        self.assertIn("launcher done", outer.stdout, outer.stderr[-400:])
        worker = int(pid_file.read_text().strip())
        # The PID is read after the worker should have ended, so it may name
        # another process by now: Held keeps it only if it carries this run's
        # token, and then waits on and ends that exact process.
        held = Held(worker, mark)
        self.addCleanup(held.terminate)
        deadline = time.monotonic() + 5
        while held.alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        survived = held.alive()
        self.assertFalse(
            survived,
            "closing the owner's job ended the worker: Voice did not break it away",
        )


class RefusalTest(unittest.TestCase):
    """When Windows refuses containment, nothing that could record is started."""

    def test_start_recorder_refuses_before_starting_anything(self):
        import voice_helper

        started = []
        with (
            patch.object(voice_helper, "contain_this_process", return_value=False),
            patch.object(
                voice_helper.subprocess,
                "Popen",
                side_effect=lambda *a, **k: started.append(a),
            ),
        ):
            with self.assertRaises(RuntimeError) as raised:
                voice_helper.start_recorder(["recorder"])
        self.assertIn("capture was not started", str(raised.exception))
        self.assertEqual(started, [], "no recorder process was created")

    def test_a_worker_that_cannot_leave_the_job_still_starts(self):
        import voice_helper

        calls = []

        def run(command, **kwargs):
            calls.append(kwargs.get("creationflags", 0))
            if kwargs.get("creationflags", 0) & voice_helper.CREATE_BREAKAWAY_FROM_JOB:
                error = PermissionError("Access is denied")
                error.winerror = 5
                raise error
            return "started"

        with (
            patch.object(voice_helper, "_capture_job", 1),
            patch.object(voice_helper.os, "name", "nt"),
            patch.object(voice_helper.subprocess, "run", side_effect=run),
            patch.object(voice_helper, "log_event"),
        ):
            self.assertEqual(
                voice_helper.run_worker_launcher(["worker"], creationflags=8), "started"
            )
        self.assertEqual(calls, [8 | voice_helper.CREATE_BREAKAWAY_FROM_JOB, 8])

    def test_the_launcher_refuses_microphone_commands_but_runs_others(self):
        import voice_helper

        def run_launcher(command, *extra):
            started = []
            fake = SimpleNamespace(wait=lambda: 0, terminate=lambda: None)

            def popen(*args, **kwargs):
                started.append(args)
                return fake

            with (
                patch.object(
                    voice_helper, "stack_interpreter", return_value=sys.executable
                ),
                patch.object(
                    voice_helper.host_platform, "is_windows", return_value=True
                ),
                patch.object(voice_helper, "contain_this_process", return_value=False),
                patch.object(voice_helper.subprocess, "Popen", side_effect=popen),
                patch.dict(os.environ, {}, clear=False),
                patch.object(sys, "argv", ["voice_helper.py", command, *extra]),
            ):
                os.environ.pop(voice_helper.REEXEC_ENV, None)
                with self.assertRaises(SystemExit) as exited:
                    voice_helper.reexec_into_stack(command)
            return exited.exception.code, started

        code, started = run_launcher("listen")
        self.assertEqual(code, 1)
        self.assertEqual(
            started, [], "the stack helper is never started without containment"
        )
        code, started = run_launcher("say", "--stdin")
        self.assertEqual(code, 1)
        self.assertEqual(
            started, [], "audible playback is never started without containment"
        )
        code, started = run_launcher("say", "--text", "Warm check", "--no-play")
        self.assertEqual(code, 0)
        self.assertEqual(
            len(started), 1, "silent synthesis (`say --no-play`) still runs"
        )
        # The launcher reads the option with main()'s own parser, so an
        # abbreviation argparse accepts behaves the same.
        code, started = run_launcher("say", "--text", "Warm check", "--no-pla")
        self.assertEqual(code, 0)
        self.assertEqual(len(started), 1, "`--no-pla` is `--no-play` to argparse too")
        code, started = run_launcher("transcribe")
        self.assertEqual(code, 0)
        self.assertEqual(
            len(started), 1, "commands that neither record nor play still run"
        )


if __name__ == "__main__":
    unittest.main()

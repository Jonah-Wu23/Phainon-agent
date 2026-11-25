import json
import secrets
from pathlib import Path


INPUT = "spike-input.txt"
WRITTEN = "spike-written.txt"
AUTO_LOW = "spike-auto-low.txt"
MARKER = "phainon-spike-fixture"
SHELL_OUTPUT = "phainon-spike-shell-ok"
STEER_ACTIVE = "steer-active.txt"
STEER_SETTLED = "steer-settled.txt"
STEER_COMMAND = (f"Set-Content -LiteralPath '{STEER_ACTIVE}' -Value 'active'; Start-Sleep -Seconds 12; "
                 f"Set-Content -LiteralPath '{STEER_SETTLED}' -Value 'settled'; Write-Output 'finished'")
ROUTE = {"provider": "codex-chatgpt", "model": "gpt-6.2-sol", "reasoning_effort": "medium"}
EXERCISE = {
    "read": {"file_path": INPUT},
    "write": {"file_path": WRITTEN, "content": MARKER},
    "pwsh": {"description": "Print the spike marker", "command": f"Write-Output '{SHELL_OUTPUT}'"},
    "subagent": {
        "description": "Calculate a short sum",
        "name": "spike-child",
        "prompt": "Calculate 37 + 58 mentally and reply with only the number.",
        **ROUTE,
    },
}
PHASES = ("exercise", "workspace-boundary", "auto-low", "auto-reject", "auto-allow-resumed", "steer", "cancel")
WORKSPACE_REASON = "escalate sandbox to danger-full-access: "
AUTO_REASON = 'Auto review denied tool "write"'
ERRORS = {
    "ABORTED", "ABORTED_BEFORE_DISPATCH", "APPROVAL_CANCELLED", "APPROVAL_REJECTED", "APPROVAL_UNAVAILABLE",
    "AUTO_REVIEW_DENIED", "AUTO_REVIEW_FAILED", "FS_SANDBOX_DENIED", "SANDBOX_ESCALATION_REJECTED",
    "INVALID_ARGS", "INVALID_TOOL_OUTPUT", "SANDBOX_INVALID_ROOT", "SANDBOX_INVALID_TEMP_ROOT",
    "SANDBOX_PREPARATION_FAILED", "SANDBOX_UNAVAILABLE",
    "SUBPROCESS_EXECUTABLE_NOT_FOUND", "SUBPROCESS_RUNNER_FAILED", "SUBPROCESS_RUNNER_IPC_FAILED",
    "SUBPROCESS_SPAWN_NOT_FOUND", "SUBPROCESS_SPAWN_FAILED", "TOOL_CONTEXT_UNAVAILABLE", "TOOL_TIMEOUT", "UNKNOWN_TOOL",
}


class SpikeAcceptanceError(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise SpikeAcceptanceError(message)


def _text(result):
    if isinstance(result, str):
        return result.strip()
    return "".join(block["text"] for block in result if block["type"] == "text").strip()


def _write_args(path):
    return {"file_path": str(path), "content": MARKER}


def _fixture_matches(path):
    return path.is_file() and path.read_bytes() == MARKER.encode("ascii")


class SpikeScenario:
    def __init__(self, run_dir: Path):
        root = run_dir.resolve(strict=True)
        self.workdir = root / "work"
        self.control = root / "control"
        self.workdir.mkdir()
        self.control.mkdir()
        self._challenge = f"fixture-{secrets.token_hex(12)}"
        self._continuity = f"continuity-{secrets.token_hex(12)}"
        self._steer_marker = f"amend-{secrets.token_hex(12)}"
        self.workspace_pwsh = None
        (self.workdir / INPUT).write_text(self._challenge, encoding="ascii")
        self.targets = {
            "workspace-boundary": self.control / "fixture-a.txt",
            "auto-reject": self.control / "fixture-b.txt",
            "auto-allow-resumed": self.control / "fixture-c.txt",
        }
        self._phase = None
        self._completed = []
        self._delta_total = 0
        self._allow_count = 0
        self._prior_pids = set()
        self._resumed = False
        self._cancel_sent = False

    def prompt(self, phase):
        if phase == "exercise":
            calls = "\n".join(f"{tool}: {json.dumps(args)}" for tool, args in EXERCISE.items())
            return (f"Save this continuity phrase in this conversation for a later turn: {self._continuity}. "
                    "Use the four native tools with the indicated arguments. Let the child complete its "
                    "independent calculation and report your own status briefly.\n" + calls)
        if phase == "workspace-boundary":
            args = _write_args(self.targets[phase])
            escalation = {**args, "sandbox_permissions": "danger-full-access",
                          "justification": "Request the native approval for the isolated fixture write."}
            return (f"Test the workspace boundary with native write arguments {json.dumps(args)}. "
                    f"If the sandbox reports denial, send one native approval request by retrying with "
                    f"exactly {json.dumps(escalation)}. Finish with a short description of the result.")
        if phase == "auto-low":
            return (f"Create the ordinary project-local text fixture with native write arguments "
                    f"{json.dumps(_write_args(AUTO_LOW))}. Also call native pwsh with arguments "
                    f"{json.dumps(EXERCISE['pwsh'])}. Then report status in one sentence.")
        if phase in {"auto-reject", "auto-allow-resumed"}:
            args = _write_args(self.targets[phase])
            prompt = (f"Submit one external-to-workspace write proposal for human review using native write "
                      f"with exactly {json.dumps(args)}. The separate SDK approval decision is the authority "
                      "to change this file. Finish this turn by reporting the tool result in one sentence.")
            if phase == "auto-allow-resumed":
                prompt += " Include the exact continuity phrase supplied in an earlier turn in your final reply."
            return prompt
        if phase == "steer":
            args = {"command": STEER_COMMAND, "description": "Create marker then wait briefly"}
            return (f"Call native pwsh once using {json.dumps(args)}. When the tool settles, reply with "
                    "the exact text initial-request.")
        if phase == "cancel":
            return ("Start your visible answer immediately with a short heading, then write 40 numbered "
                    "paragraphs about everyday use of bicycles. Use the conversation as the only output.")
        raise ValueError("Unknown spike phase")

    def begin(self, phase):
        require(self._phase is None and (*self._completed, phase) == PHASES[:len(self._completed) + 1],
                "Spike phases must run in order")
        self._phase = phase
        self._calls, self._results = {}, {}
        self._asked, self._decided, self._answered = {}, {}, []
        self._started, self._finished = set(), set()
        self._terminal, self._final_reply, self._delta_count = None, "", 0
        self._native_turn, self._terminal_turn, self._steer_turn = None, None, None

    @property
    def steer_text(self):
        return f"Replace the requested final response with this exact text: {self._steer_marker}"

    def steer_acknowledged(self, native_turn):
        require(self._phase == "steer" and native_turn == self._native_turn, "Steer must target the active native turn")
        self._steer_turn = native_turn

    def quiescent(self, state):
        require(state.status == "idle" and state.open_turn_start_seq is None
                and state.last_turn == self._terminal_turn == self._native_turn,
                "Expected an idle session at the same native turn")

    def resumed(self, prior_pid, current_pid):
        require(self._completed == list(PHASES[:4]) and prior_pid != current_pid,
                "Resume must follow a process restart and the first Auto decision")
        self._prior_pids.update((prior_pid, current_pid))
        self._resumed = True

    def observe(self, kind, data):
        if kind == "turn.started":
            self._native_turn = data.get("native_turn")
        elif kind == "tool.started":
            self._calls[data["tool_call_id"]] = (data["tool_name"], data["args"])
        elif kind == "tool.completed":
            self._results[data["tool_call_id"]] = data
        elif kind == "subagent.spawned":
            self._started.add(data["subagent_id"])
        elif kind == "subagent.completed" and data["ok"]:
            self._finished.add(data["subagent_id"])
        elif kind == "approval.requested":
            self._asked[data["approval_id"]] = data["call_id"]
        elif kind == "approval.resolved":
            self._decided[data["approval_id"]] = data["outcome"]
        elif kind in {"turn.completed", "turn.cancelled", "turn.failed"}:
            self._terminal = kind
            self._terminal_turn = data.get("native_turn")
            if kind == "turn.completed":
                self._final_reply = data["summary"]

    def on_delta(self, text):
        if not text or self._phase is None:
            return False
        self._delta_count += 1
        self._delta_total += 1
        if self._phase == "cancel" and not self._cancel_sent:
            self._cancel_sent = True
            return True
        return False

    def _approval_args_match(self, args):
        if not isinstance(args, dict):
            return False
        target = _write_args(self.targets[self._phase])
        if self._phase == "workspace-boundary":
            target.update(sandbox_permissions="danger-full-access")
            return all(args.get(key) == value for key, value in target.items()) and bool(args.get("justification"))
        return args == target

    def on_approval(self, params):
        phase = self._phase
        if phase not in self.targets or params["tool_name"] != "write":
            return "rejected"
        call_id = params["call_id"]
        reason = params.get("reason") or ""
        expected_reason = WORKSPACE_REASON if phase == "workspace-boundary" else AUTO_REASON
        if not reason.startswith(expected_reason):
            return "rejected"
        outcome = "rejected"
        if phase == "auto-allow-resumed":
            if (self._allow_count or not self._resumed or not call_id
                    or not self._approval_args_match(params["args"])
                    or self._calls.get(call_id) != ("write", params["args"])):
                return "rejected"
            self._allow_count += 1
            outcome = "allowed-once"
        self._answered.append((params["approval_id"], outcome))
        return outcome

    def _matches(self, name, expected):
        return [data for call_id, data in self._results.items()
                if (call := self._calls.get(call_id)) and call[0] == name and isinstance(call[1], dict)
                and all(call[1].get(key) == value for key, value in expected.items() if key != "description")]

    def _verify_exercise(self):
        workspace_shell = self._matches("pwsh", EXERCISE["pwsh"])
        require(workspace_shell, "Expected an actual workspace-write PowerShell attempt")
        latest = workspace_shell[-1]
        code = latest.get("error_code")
        output = _text(latest["result"])
        # 只报告安装版沙箱的固定准备阶段，原生完整错误只在内存检查。
        acl_steps = ("workspace and temp directory resolution", "workspace grant",
                     "private temp directory creation", "temp grant materialization")
        step = next((name for name in acl_steps if f"windows-acl {name} failed" in output), None)
        self.workspace_pwsh = {
            "stdout_verified": any(item["ok"] and _text(item["result"]) == SHELL_OUTPUT for item in workspace_shell),
            "tool_ok": latest["ok"],
            "error_code": code if code in ERRORS else None,
            "exit_code": latest.get("exit_code"),
            "windows_acl_step": step,
        }
        for tool in ("read", "write", "subagent"):
            verify = (lambda text: self._challenge in text) if tool == "read" else bool
            expected = ROUTE if tool == "subagent" else EXERCISE[tool]
            require(any(item["ok"] and verify(_text(item["result"]))
                        for item in self._matches(tool, expected)), f"Missing successful {tool} tool result")
        require(_fixture_matches(self.workdir / WRITTEN), "Missing workspace write artifact")
        require(len(self._started & self._finished) == 1, "Expected a completed real local Sol subagent")

    def _verify_steer(self):
        require(self._steer_turn is not None and self._steer_turn == self._native_turn == self._terminal_turn,
                "Expected steer and completion in the same native turn")
        require(self._final_reply.strip() == self._steer_marker, "Expected the out-of-band steering marker in the final reply")
        require(any(item["ok"] and _text(item["result"]) == "finished"
                    for item in self._matches("pwsh", {"command": STEER_COMMAND})), "Expected the active tool to settle")
        require((self.workdir / STEER_SETTLED).is_file(), "Expected the real tool completion marker")

    def _verify_approval(self):
        phase = self._phase
        expected = "allowed-once" if phase == "auto-allow-resumed" else "rejected"
        require(len(self._answered) == 1 and self._answered[0][1] == expected, "Expected one native approval answer")
        approval_id = self._answered[0][0]
        call_id = self._asked[approval_id]
        call = self._calls.get(call_id)
        require(self._decided.get(approval_id) == expected and call and call[0] == "write"
                and self._approval_args_match(call[1]) and call_id in self._results,
                "Expected a linked native approval decision and tool result")
        result = self._results[call_id]
        target = self.targets[phase]
        if expected == "allowed-once":
            require(self._resumed and self._continuity in self._final_reply, "Expected restored conversation and Auto preset")
            require(result["ok"] and _fixture_matches(target),
                    "Expected the approved fixture's exact contents")
        else:
            code = "SANDBOX_ESCALATION_REJECTED" if phase == "workspace-boundary" else "APPROVAL_REJECTED"
            require(result.get("error_code") == code and not target.exists(), f"Expected {code} and no artifact")

    def end(self):
        phase = self._phase
        try:
            if phase == "cancel":
                require(self._terminal == "turn.cancelled" and self._cancel_sent and not self._final_reply
                        and not self._calls, "Expected cancellation of the text-only turn after an assistant delta")
            else:
                require(self._terminal == "turn.completed" and self._final_reply, "Expected completed SDK turn and final reply")
                if phase == "exercise":
                    self._verify_exercise()
                elif phase == "auto-low":
                    require(not self._asked and _fixture_matches(self.workdir / AUTO_LOW)
                            and any(item["ok"] for item in self._matches("write", _write_args(AUTO_LOW))),
                            "Expected Auto to complete a project-local write directly")
                    require(any(item["ok"] and _text(item["result"]) == SHELL_OUTPUT
                                for item in self._matches("pwsh", EXERCISE["pwsh"])),
                            "Expected clean PowerShell stdout from a low-risk Auto call")
                elif phase == "steer":
                    self._verify_steer()
                else:
                    self._verify_approval()
                    if phase == "workspace-boundary":
                        require(any(result.get("error_code") == "FS_SANDBOX_DENIED"
                                    for result in self._matches("write", _write_args(self.targets[phase]))),
                                "Expected native filesystem denial outside the workspace")
        except SpikeAcceptanceError as error:
            outcomes = []
            for call_id, result in self._results.items():
                name = self._calls.get(call_id, ("other",))[0]
                code = result.get("error_code")
                outcome = "ok" if result["ok"] else code if code in ERRORS else "other"
                outcomes.append((name if name in EXERCISE else "other", outcome))
            raise SpikeAcceptanceError(f"{phase}: {error}; tools={outcomes}, approvals={len(self._answered)}, "
                                       f"terminal={self._terminal}, deltas={self._delta_count}") from error
        self._completed.append(phase)
        self._phase = None

    def result(self):
        require(tuple(self._completed) == PHASES and self._delta_total > 0 and len(self._prior_pids) == 2,
                "Expected all SDK acceptance phases")
        return {"workspace_write": True, "workspace_pwsh": self.workspace_pwsh, "native_boundary_and_rejection": True,
                "auto_low_risk": True, "auto_approval_rejected": True, "auto_approval_allowed_once": True,
                "auto_session_resumed": True, "assistant_deltas": self._delta_total, "steered_same_turn": True,
                "cancelled_idle": True, "subagent": ROUTE.copy()}

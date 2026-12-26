"""Runs the real court code once for the EVM end-to-end test. Reads the guardian's answers from stdin."""
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from court_env import court_module, gl, reader, reset  # noqa: E402

job = json.load(sys.stdin)
reset()
gl.world.pages = job["pages"]
gl.world.llm = reader({k: tuple(v) for k, v in job["model"].items()})


class Guardian:
    def __getattr__(self, name):
        return lambda case_id: job["views"][name] if isinstance(job["views"][name], str) else int(job["views"][name]["n"])


address = "0x" + "ab" * 20
gl.world.contracts[address] = Guardian()
court = court_module.CapWardenCourt(address)
try:
    ruling = json.loads(court.decide(job["case_id"]))
    out = {"ruling": ruling, "sent": [str(a) for a in gl.world.sent[0][2]]}
except gl.vm.UserError as e:
    out = {"error": str(e)}
print(json.dumps(out))

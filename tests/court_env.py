"""Loads the court on the offline SDK stand-in. Shared by the unit tests and by the EVM end-to-end test."""
import importlib.util
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests" / "stub"))
import genlayer as gl  # noqa: E402
from genlayer.types import Address  # noqa: E402

COURT_FILE = pathlib.Path(os.environ.get("COURT_FILE", ROOT / "contracts" / "capwarden_court.py"))
spec = importlib.util.spec_from_file_location("capwarden_court", COURT_FILE)
court_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(court_module)


def reset():
    w = gl.world
    w.pages, w.validator_pages, w.validator_llm, w.tamper = {}, None, None, None
    w.contracts, w.sent, w.fetched, w.prompts, w.role = {}, [], [], [], "leader"
    w.llm = lambda prompt: {"verdict": "UNCLEAR", "quote": ""}
    gl.message.sender_address = Address("0x" + "11" * 20)


def page_of(prompt):
    return prompt.rsplit("<<<PAGE\n", 1)[1].rsplit("\nPAGE>>>", 1)[0]


def reader(rules):
    """A model stand-in: the first rule whose key is on the page decides."""
    def run(prompt):
        if "<<<QUOTE\n" in prompt:
            quote = prompt.split("<<<QUOTE\n", 1)[1].split("\nQUOTE>>>", 1)[0]
            return {"supports": any(quote == q for _, q in rules.values())}
        page = page_of(prompt)
        for key, (verdict, quote) in rules.items():
            if key in page:
                return {"verdict": verdict, "quote": quote}
        return {"verdict": "UNCLEAR", "quote": ""}
    return run

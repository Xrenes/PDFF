"""Builds os324.py by embedding the CSE 324 knowledge base from the PDFF extension."""
import pathlib
import re

here = pathlib.Path(__file__).parent
js = (here.parent / "extension" / "core" / "knowledge" / "cse324.js").read_text(encoding="utf-8")
knowledge = re.search(r"String\.raw`(.*)`\.trim\(\)", js, re.S).group(1).strip()
template = (here / "os324_template.py").read_text(encoding="utf-8")
out = template.replace("__KNOWLEDGE__", knowledge.replace("'''", "' ' '"))
(here / "os324.py").write_text(out, encoding="utf-8", newline="\n")
print("built os324.py")

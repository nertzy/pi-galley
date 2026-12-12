"""Capture the README layouts from the real Pi terminal. Run with npm run screenshots."""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from run import Pi, column_of, editor_border_rows, make_agent_dir, make_session, start_col

DEST = Path(__file__).resolve().parents[1] / "docs" / "screenshots"
COLS, ROWS, MEASURE = 94, 15, 54
PROMPT = "What is a measure in typography?"
REPLY = ("In typesetting, the **measure** is the length of a line. A shorter measure makes it "
         "easier to find the start of the next line without losing your place.")
DRAFT = "Show me a paragraph set to that measure."


def capture(root, align, placement):
    agent = make_agent_dir(root, "inline", "off")
    session = make_session(root, prompt=PROMPT, reply=REPLY)
    env = {"PI_GALLEY_MEASURE": str(MEASURE), "PI_GALLEY_ALIGN": align,
           "PI_GALLEY_INPUT": placement, "COLORTERM": "truecolor", "FORCE_COLOR": "3"}
    pi = Pi(root, agent, session, COLS, ROWS, env)
    try:
        left, right = column_of(COLS, MEASURE, align)
        if not pi.wait_for(lambda lines: start_col(lines, PROMPT) == left + 1):
            raise RuntimeError(f"Pi did not show the {align} transcript")
        pi.send(DRAFT)
        if not pi.wait_for(lambda lines: any(DRAFT in line for line in lines)):
            raise RuntimeError("Pi did not show the draft")
        borders = editor_border_rows(pi.lines(), COLS)
        expected = (0, COLS - 2) if placement == "full" else (left, min(right - 1, COLS - 2))
        if len(borders) != 2 or any((first, last) != expected for _, first, last in borders):
            raise RuntimeError(f"Unexpected {placement} editor borders: {borders}")
        # Erase the footer, including its local path, before rasterizing the frame.
        visible = borders[-1][0] + 1
        frame = pi.output.decode() + f"\x1b[{visible + 1};1H\x1b[J\x1b[?25l"
    finally:
        pi.close()

    cast = root / "frame.cast"
    cast.write_text(json.dumps({"version": 2, "width": COLS, "height": ROWS}) + "\n" +
                    json.dumps([0.1, "o", frame]) + "\n")
    gif = root / "frame.gif"
    subprocess.run(["agg", "--quiet", "--font-size", "18", "--line-height", "1.2", "--theme",
                    "github-dark", cast, gif], check=True)
    subprocess.run(["magick", gif, "-coalesce", "-delete", "0--2", "-crop",
                    f"100x{100 * visible / ROWS:.2f}%+0+0", "+repage", "-strip",
                    DEST / f"{align}-{placement}.png"], check=True)


if __name__ == "__main__":
    for tool in ("agg", "magick"):
        if not shutil.which(tool):
            raise SystemExit(f"Install {tool} to regenerate the README screenshots.")
    os.environ.pop("NO_COLOR", None)
    DEST.mkdir(parents=True, exist_ok=True)
    for layout in [("left", "column"), ("right", "column"), ("center", "column"), ("center", "full")]:
        with tempfile.TemporaryDirectory() as root:
            capture(Path(root), *layout)

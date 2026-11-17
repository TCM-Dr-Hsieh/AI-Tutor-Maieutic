"""化學格式（docs/chem.md）的共用程式：```reaction 語法、化學文字排版。

與 App 的 src/chem/reaction.ts、src/chem/textFormat.ts 規則與訊息一致（不需要 RDKit）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# 看起來像 SMILES 的字元（不含空白）
SMILES_CHARS = re.compile(r"^[A-Za-z0-9@+\-\[\]()=#$:/\\.%*]+$")


def strip_maps(smiles: str) -> str:
    """去掉原子對應編號（[CH3:1] → [CH3]），原子順序不變。"""
    return re.sub(r"\[([^\]]*?):\d+\]", r"[\1]", smiles)


_ORGANIC = re.compile(r"^(Cl|Br|B|C|N|O|P|S|F|I|b|c|n|o|p|s|\*)")


def map_to_index(smiles: str) -> dict[int, int]:
    """原子對應編號 → 原子索引（RDKit 讀 SMILES 時原子的順序就是字串中的順序）。"""
    out: dict[int, int] = {}
    idx = 0
    i = 0
    while i < len(smiles):
        ch = smiles[i]
        if ch == "[":
            j = smiles.find("]", i)
            if j < 0:
                break
            m = re.search(r":(\d+)$", smiles[i + 1 : j])
            if m and int(m.group(1)) not in out:
                out[int(m.group(1))] = idx
            idx += 1
            i = j + 1
            continue
        if ch == "%":
            i += 3
            continue
        m = _ORGANIC.match(smiles[i:])
        if m:
            idx += 1
            i += len(m.group(1))
            continue
        i += 1
    return out


# ---------------------------------------------------------------------------
# 化學文字：數字接在元素符號或「)」後面變下標，結尾的電荷變上標，「;」分行
# ---------------------------------------------------------------------------


def chem_runs(line: str) -> list[tuple[str, str]]:
    """一行文字 → [(文字, normal|sub|sup)]。"""
    runs: list[list[str]] = []

    def push(text: str, kind: str) -> None:
        if not text:
            return
        if runs and runs[-1][1] == kind:
            runs[-1][0] += text
        else:
            runs.append([text, kind])

    i = 0
    while i < len(line):
        rest = line[i:]
        prev = line[i - 1] if i > 0 else ""
        after_symbol = bool(re.match(r"[A-Za-z)\]]", prev))
        charge = re.match(r"^(\d*)([+-])(?=$|[\s,;)/])", rest)
        if after_symbol and charge:
            push(charge.group(1) + ("−" if charge.group(2) == "-" else "+"), "sup")
            i += len(charge.group(0))
            continue
        digits = re.match(r"^\d+", rest)
        if after_symbol and digits:
            push(digits.group(0), "sub")
            i += len(digits.group(0))
            continue
        push(line[i], "normal")
        i += 1
    return [(t, k) for t, k in runs]


def chem_lines(text: str) -> list[list[tuple[str, str]]]:
    return [chem_runs(s.strip()) for s in text.split(";") if s.strip()]


# ---------------------------------------------------------------------------
# ```reaction 區塊
# ---------------------------------------------------------------------------


@dataclass
class Species:
    species: str  # smiles | text
    value: str
    coef: str | None = None
    label: str | None = None
    kind: str = "species"


@dataclass
class Plus:
    kind: str = "plus"


@dataclass
class Arrow:
    arrow: str  # forward | equilibrium | resonance | retro
    above: str = ""
    below: str = ""
    kind: str = "arrow"


@dataclass
class ReactionRow:
    line: int
    tokens: list
    continues: bool


@dataclass
class ReactionError:
    line: int
    message: str


@dataclass
class ReactionParse:
    rows: list[ReactionRow] = field(default_factory=list)
    errors: list[ReactionError] = field(default_factory=list)


def split_tokens(line: str) -> list[str]:
    """以空白分開，但方括號與雙引號裡的空白不分開。"""
    out: list[str] = []
    cur = ""
    depth = 0
    quote = False
    for ch in line:
        if ch == '"':
            quote = not quote
        elif not quote and ch == "[":
            depth += 1
        elif not quote and ch == "]":
            depth = max(0, depth - 1)
        if ch.isspace() and depth == 0 and not quote:
            if cur:
                out.append(cur)
            cur = ""
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def _conditions(s: str) -> tuple[str, str]:
    parts = [m.strip() for m in re.findall(r"\[([^\]]*)\]", s)]
    return (parts[0] if parts else "", parts[1] if len(parts) > 1 else "")


def parse_arrow(tok: str) -> Arrow | None:
    simple = {"-->": "forward", "<=>": "equilibrium", "<->": "resonance", "==>": "retro"}
    if tok in simple:
        return Arrow(simple[tok])
    m = re.match(r"^--((?:\[[^\]]*\]){1,2})-->$", tok)
    if m:
        return Arrow("forward", *_conditions(m.group(1)))
    m = re.match(r"^<=((?:\[[^\]]*\]){1,2})=>$", tok)
    if m:
        return Arrow("equilibrium", *_conditions(m.group(1)))
    return None


def _parse_line(line: str, line_no: int, has_rows: bool) -> tuple[ReactionRow | None, str | None]:
    tokens: list = []
    coef: str | None = None
    for tok in split_tokens(line):
        arrow = parse_arrow(tok)
        prev = tokens[-1] if tokens else None
        if arrow:
            if coef:
                return None, f"係數「{coef}」後面少了物種"
            if prev is not None and prev.kind != "species":
                return None, "箭頭前面少了物種"
            tokens.append(arrow)
            continue
        if tok == "+":
            if coef or prev is None or prev.kind != "species":
                return None, "「+」前面少了物種"
            tokens.append(Plus())
            continue
        label = re.match(r"^\{([^{}\s]+)\}$", tok)
        if label:
            if prev is None or prev.kind != "species" or coef:
                return None, f"化合物編號「{tok}」要接在物種後面"
            prev.label = label.group(1)
            continue
        if re.match(r"^\d+$", tok):
            coef = tok
            continue
        species: Species | None = None
        if len(tok) >= 2 and tok.startswith('"') and tok.endswith('"'):
            species = Species("text", tok[1:-1])
        elif SMILES_CHARS.match(tok) and not re.match(r"^[-=<>]+$", tok):
            species = Species("smiles", tok)
        if species is None:
            return None, f"看不懂「{tok}」：物種要寫 SMILES 或 \"文字\"，箭頭要寫 -->、<=>、<->、==> 或 --[條件]-->"
        if prev is not None and prev.kind == "species":
            return None, "兩個物種之間要有「 + 」或箭頭"
        if coef:
            species.coef = coef
        coef = None
        tokens.append(species)
    if coef:
        return None, f"係數「{coef}」後面少了物種"
    if not tokens:
        return None, None
    if tokens[-1].kind == "plus":
        return None, "「+」後面少了物種"
    if tokens[-1].kind == "arrow":
        return None, "箭頭後面少了物種"
    continues = tokens[0].kind == "arrow"
    if continues and not has_rows:
        return None, "第一列不能以箭頭開頭"
    return ReactionRow(line_no, tokens, continues), None


def parse_reaction(text: str) -> ReactionParse:
    out = ReactionParse()
    for i, raw in enumerate(re.split(r"\r?\n", text)):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        row, err = _parse_line(line, i + 1, bool(out.rows))
        if err:
            out.errors.append(ReactionError(i + 1, err))
        elif row:
            out.rows.append(row)
    return out


def reaction_to_spec(parse: ReactionParse) -> dict:
    """轉成化學圖 JSON（docs/chem.md §2）：每一列一行。"""
    items: list[dict] = []
    for r, row in enumerate(parse.rows):
        if r > 0:
            items.append({"type": "break"})
        for k, t in enumerate(row.tokens):
            if t.kind == "plus":
                items.append({"type": "plus"})
            elif t.kind == "arrow":
                it = {"type": "arrow", "kind": t.arrow}
                if t.above:
                    it["above"] = t.above
                if t.below:
                    it["below"] = t.below
                items.append(it)
            else:
                if t.coef:
                    items.append({"type": "text", "text": t.coef})
                if t.species == "text":
                    items.append({"type": "text", "text": t.value})
                else:
                    it = {"type": "mol", "id": f"r{r + 1}s{k + 1}", "smiles": t.value}
                    if t.label:
                        it["label"] = t.label
                    items.append(it)
    return {"items": items}

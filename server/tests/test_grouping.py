"""서버의 묶기(grouping.py)가 앱(tracker.ts)과 같은 결과를 내는지 확인"""

import json
from pathlib import Path

import numpy as np

from mirrorstep_server.grouping import Piece, group_by_members

FIX = Path(__file__).parent / "fixtures" / "pieces.json"


def test_same_grouping_as_app():
    data = json.loads(FIX.read_text(encoding="utf-8"))
    for sc in data:
        pieces = [Piece(samples=[list(s) for s in p["samples"]], feat=np.array(p["feat"]) if p["feat"] else None, seg=p["seg"], contact=p["contact"]) for p in sc["pieces"]]
        groups = group_by_members(pieces, sc["n"])
        group_of = [next(gi for gi, g in enumerate(groups) if any(q is p for q in g)) if any(any(q is p for q in g) for g in groups) else -1 for p in pieces]
        # 묶음 번호는 달라도 되고, "같은 묶음끼리" 관계가 같아야 한다
        app = sc["groupOf"]
        same = 0
        total = 0
        idx = [i for i, p in enumerate(pieces) if p.length >= 5]
        for a in idx:
            for b in idx:
                if a < b:
                    total += 1
                    same += (app[a] == app[b]) == (group_of[a] == group_of[b])
        agreement = same / total
        print(sc["name"], f"일치 {agreement:.4f}")
        assert agreement > 0.995, sc["name"]


def test_same_audience_split_as_app():
    from mirrorstep_server.audience import split_audience

    data = json.loads(FIX.read_text(encoding="utf-8"))
    for sc in data:
        pieces = [Piece(samples=[list(s) for s in p["samples"]], feat=None, seg=p["seg"], contact=p["contact"]) for p in sc["pieces"]]
        _, aud = split_audience(pieces, 1080)
        ids = {id(p) for p in aud}
        mine = [id(p) in ids for p in pieces]
        assert mine == sc["audienceOf"], sc["name"]
        print(sc["name"], "관객 조각", sum(mine))

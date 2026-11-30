"""관객 거르기가 앱(src/detect/audience.ts)과 같은 규칙으로 동작하는지"""

from mirrorstep_server.audience import audience_mask

H = 1080


def test_front_row_heads_and_near_camera_are_audience():
    members = [[300 + i * 300, 300, 150, 380] for i in range(5)]
    heads = [[200, 790, 180, 290], [900, 820, 200, 260]]  # 화면 아래로 잘린 앞줄 머리
    near = [[60, 238, 287, 820]]  # 카메라 바로 앞, 발이 화면 끝
    boxes = members + heads + near
    mask = audience_mask(boxes, [0.9] * len(boxes), H)
    assert mask == [False] * 5 + [True, True, True]


def test_zoomed_shot_keeps_everyone():
    # 확대 화면: 모두 아래가 잘림 → 기준이 없으니 아무도 빼지 않는다
    boxes = [[100, 200, 400, 880], [700, 150, 420, 930]]
    assert audience_mask(boxes, [0.9, 0.9], H) == [False, False]


def test_front_row_member_kept():
    # 무대 앞쪽으로 나온 멤버: 조금 더 크지만 머리 위치가 높다
    boxes = [[300, 300, 150, 380], [700, 310, 150, 380], [1000, 260, 190, 500]]
    assert audience_mask(boxes, [0.9] * 3, H) == [False, False, False]

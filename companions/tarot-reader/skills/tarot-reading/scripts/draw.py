#!/usr/bin/env python3
"""Draw tarot cards at random for a reading and print them as JSON.

Usage:
  draw.py 3                    draw three cards with no named positions
  draw.py three                draw for a spread (see --list)
  draw.py celtic-cross --upright-only
  draw.py --list               list the spreads and their positions
"""

import argparse
import json
import secrets
import sys

MAJOR_ARCANA = [
    ("愚人", "The Fool"),
    ("魔术师", "The Magician"),
    ("女祭司", "The High Priestess"),
    ("皇后", "The Empress"),
    ("皇帝", "The Emperor"),
    ("教皇", "The Hierophant"),
    ("恋人", "The Lovers"),
    ("战车", "The Chariot"),
    ("力量", "Strength"),
    ("隐士", "The Hermit"),
    ("命运之轮", "Wheel of Fortune"),
    ("正义", "Justice"),
    ("倒吊人", "The Hanged Man"),
    ("死神", "Death"),
    ("节制", "Temperance"),
    ("恶魔", "The Devil"),
    ("高塔", "The Tower"),
    ("星星", "The Star"),
    ("月亮", "The Moon"),
    ("太阳", "The Sun"),
    ("审判", "Judgement"),
    ("世界", "The World"),
]

SUITS = [
    ("权杖", "Wands"),
    ("圣杯", "Cups"),
    ("宝剑", "Swords"),
    ("星币", "Pentacles"),
]

RANKS = [
    ("王牌", "Ace"),
    ("二", "Two"),
    ("三", "Three"),
    ("四", "Four"),
    ("五", "Five"),
    ("六", "Six"),
    ("七", "Seven"),
    ("八", "Eight"),
    ("九", "Nine"),
    ("十", "Ten"),
    ("侍从", "Page"),
    ("骑士", "Knight"),
    ("王后", "Queen"),
    ("国王", "King"),
]

SPREADS = {
    "single": {
        "name": "单张牌",
        "aliases": ["one", "daily", "单张", "单张牌", "一张", "單張"],
        "positions": ["核心指引"],
    },
    "three": {
        "name": "三张牌（过去 / 现在 / 未来）",
        "aliases": ["past-present-future", "三张", "三张牌", "三張"],
        "positions": ["过去", "现在", "未来"],
    },
    "relationship": {
        "name": "关系牌阵",
        "aliases": ["love", "关系", "关系牌阵", "感情", "關係"],
        "positions": [
            "你在这段关系中的状态",
            "对方在这段关系中的状态",
            "你们之间的连接",
            "当前的课题或阻碍",
            "可以努力的方向",
        ],
    },
    "choice": {
        "name": "选择牌阵",
        "aliases": ["decision", "选择", "选择牌阵", "二选一", "選擇"],
        "positions": [
            "你此刻的处境与真实需要",
            "选项 A 可能带来的",
            "选项 A 需要留意的",
            "选项 B 可能带来的",
            "选项 B 需要留意的",
        ],
    },
    "celtic-cross": {
        "name": "凯尔特十字",
        "aliases": ["celtic", "celtic_cross", "凯尔特十字", "凯尔特", "凱爾特十字"],
        "positions": [
            "现状核心",
            "交叉的挑战",
            "深层根源",
            "正在过去的影响",
            "意识中的目标",
            "接下来的发展",
            "你的态度",
            "外部环境",
            "期待与担忧",
            "可能的走向",
        ],
    },
}


def build_deck():
    deck = []
    for number, (name, english) in enumerate(MAJOR_ARCANA):
        deck.append({"card": name, "name_en": english, "arcana": "major", "suit": None, "number": number})
    for suit, suit_en in SUITS:
        for index, (rank, rank_en) in enumerate(RANKS, start=1):
            deck.append({
                "card": f"{suit}{rank}",
                "name_en": f"{rank_en} of {suit_en}",
                "arcana": "minor",
                "suit": suit,
                "number": index,
            })
    return deck


def find_spread(name):
    key = name.strip().lower()
    for spread_key, spread in SPREADS.items():
        if key == spread_key or key in [alias.lower() for alias in spread["aliases"]]:
            return spread_key, spread
    return None, None


def draw(count, allow_reversed=True):
    deck = build_deck()
    picked = []
    for _ in range(count):
        card = deck.pop(secrets.randbelow(len(deck)))
        reversed_card = allow_reversed and secrets.randbelow(2) == 1
        card["orientation"] = "逆位" if reversed_card else "正位"
        card["reversed"] = reversed_card
        picked.append(card)
    return picked


def list_spreads():
    return {
        key: {"name": spread["name"], "cards": len(spread["positions"]), "aliases": spread["aliases"], "positions": spread["positions"]}
        for key, spread in SPREADS.items()
    }


def main(argv):
    parser = argparse.ArgumentParser(description="随机抽取塔罗牌并以 JSON 输出")
    parser.add_argument("target", nargs="?", help="张数（1-78）或牌阵名称，例如 3、three、celtic-cross、三张")
    parser.add_argument("--upright-only", action="store_true", help="只用正位，不抽逆位")
    parser.add_argument("--list", action="store_true", help="列出所有牌阵及其位置")
    args = parser.parse_args(argv)

    if args.list:
        print(json.dumps(list_spreads(), ensure_ascii=False, indent=2))
        return 0
    if not args.target:
        parser.error("请给出张数或牌阵名称，或使用 --list 查看牌阵")

    spread_key, spread = None, None
    if args.target.isdigit():
        count = int(args.target)
        if not 1 <= count <= 78:
            parser.error("张数必须在 1 到 78 之间")
        positions = [None] * count
    else:
        spread_key, spread = find_spread(args.target)
        if spread is None:
            parser.error(f"不认识的牌阵：{args.target}。可用：{', '.join(SPREADS)}（--list 查看详情）")
        positions = spread["positions"]
        count = len(positions)

    cards = draw(count, allow_reversed=not args.upright_only)
    result = {
        "spread": spread_key,
        "spread_name": spread["name"] if spread else None,
        "count": count,
        "reversals": not args.upright_only,
        "cards": [
            {
                "position": index,
                "position_name": position,
                "card": card["card"],
                "name_en": card["name_en"],
                "arcana": card["arcana"],
                "suit": card["suit"],
                "orientation": card["orientation"],
                "reversed": card["reversed"],
            }
            for index, (position, card) in enumerate(zip(positions, cards), start=1)
        ],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
